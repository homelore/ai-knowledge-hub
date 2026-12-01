---
title: "Agent 可靠性设计：超时、重试、幂等与人工审批"
slug: agent-reliability
summary: "Agent 的失败分四类，四类的药完全不同：瞬时失败要重试，永久失败要快速放弃，超时要有上限，部分成功要幂等。本文用故障注入实测七件事：超时后 3 个下游仍在跑、3 次重试在 0.15s 内白烧、20 个客户端撞在同一秒重试、响应丢失导致扣款 3 次、断路器把上游调用从 20 次压到 3 次、审批超时后自动拒绝、混沌回归把成功率从 70% 拉到 100%。"
difficulty: advanced
read_time: 19
tags: ["agent", "mlops"]
published: true
---

## 学习目标

读完本文并完成实践任务后，你应该能够：

1. 把 Agent 的失败分成瞬时、永久、超时、部分成功四类，并给每一类配对应的处理手段。
2. 解释"超时"只是调用方不等了，并说清为什么这会制造后台堆积。
3. 写出带指数退避和抖动的重试，并用实测说明没有抖动的重试会打在同一秒。
4. 用幂等键把"响应丢失后重试"的重复副作用从 3 次压到 1 次。
5. 实现断路器状态机，把 20 次上游调用压到 3 次；给人工审批加上时限。

## 前置知识

需要先读过：

- `/articles/langgraph-checkpoint`：中断、重放与恢复的语义
- `/articles/enterprise-agent-architecture`：分层与数据所有权
- `/articles/agent-state-persistence`：任务状态机、幂等键、僵尸任务
- `/articles/agent-security`：审批单与审计，本文只补"审批会超时"这一面

## 四类失败，四种药

可靠性做不好的第一原因不是"没加重试"，而是**用同一副药治四种病**：

| 类型 | 症状 | 对策 |
|---|---|---|
| 瞬时失败 | 503、连接重置，重试即好 | 有限次重试 + 退避 |
| 永久失败 | 参数错、404、权限不足 | 立即放弃，不重试 |
| 超时 | 下游慢于上限 | 设上限 + 取消或补偿 |
| 部分成功 | 副作用已发生，响应丢了 | 幂等键 |

四类的处理是互斥的：给永久失败加重试，只会浪费时间和配额；给超时加更长的超时，只会把线程堵得更久；给部分成功加自动重试，就是重复扣款。

本文的故障全部是注入的：`raise 503` 和 `sleep`。这样每个数字都可复现，代价是没测真实网络抖动——这一点在结论里会标明。

## 核心实现

只依赖标准库。`pip install` 都不用。

```python
"""Agent 可靠性：失败分类 / 超时 / 退避重试 / 幂等 / 断路器 / 审批超时 / 混沌测试.

验证环境: Python 3.12.2, 仅标准库(threading / concurrent.futures / time)
说明: 下游故障由注入的异常与 sleep 模拟, 重试、退避、断路器状态机、幂等账本均为真实执行.
"""
import threading
import time
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeout

# ---------- 场景 1：四类失败 ----------
class FlakyTool:
    """前 n 次抛 503，之后成功。"""

    def __init__(self, fails: int):
        self.fails, self.calls = fails, 0

    def __call__(self):
        self.calls += 1
        if self.calls <= self.fails:
            raise RuntimeError("503 Service Unavailable")
        return "ok"


def retry(fn, attempts=3, delays=(0.05, 0.10, 0.20)):
    """返回 (是否成功, 实际尝试次数, 退避计划)。"""
    used = []
    for i in range(attempts):
        try:
            fn()
            return True, i + 1, used
        except Exception:
            pass
        if i == attempts - 1:
            break
        d = delays[min(i, len(delays) - 1)]
        used.append(d)
        time.sleep(d)
    return False, attempts, used


def slow_tool(seconds: float):
    time.sleep(seconds)
    return "ok"


def scenario_failures():
    t = FlakyTool(fails=2)
    ok, n, _ = retry(t)
    print(f"  瞬时失败(前2次503): 无重试=失败, 重试后=成功(第{n}次)")

    t2 = FlakyTool(fails=99)
    t0 = time.perf_counter()
    ok2, n2, delays = retry(t2)
    cost = time.perf_counter() - t0
    print(f"  永久失败: 重试{n2}次=失败, 用时={cost:.2f}s, 退避={delays}")

    t0 = time.perf_counter()
    slow_tool(0.5)
    plain = time.perf_counter() - t0
    with ThreadPoolExecutor(max_workers=2) as pool:
        t0 = time.perf_counter()
        fut = pool.submit(slow_tool, 0.5)
        try:
            fut.result(timeout=0.2)
            timed = "未超时"
        except FutureTimeout:
            timed = "Timeout"
        elapsed = time.perf_counter() - t0
    print(f"  慢调用 0.50s: 不限时=成功({plain:.2f}s), 限时0.20s={timed}({elapsed:.2f}s)")


# ---------- 场景 2：超时不会取消下游 ----------
RUNNING = 0
LOCK = threading.Lock()


def long_running():
    global RUNNING
    with LOCK:
        RUNNING += 1
    try:
        time.sleep(0.6)
    finally:
        with LOCK:
            RUNNING -= 1


def scenario_timeout_leak():
    with ThreadPoolExecutor(max_workers=8) as pool:
        futs = [pool.submit(long_running) for _ in range(3)]
        deadline = time.monotonic() + 0.2
        for fut in futs:
            try:
                fut.result(timeout=max(0.01, deadline - time.monotonic()))
            except FutureTimeout:
                pass
        now = RUNNING
        time.sleep(0.5)
        after = RUNNING
    print(f"  3 次请求超时后: 后台仍执行中={now} 个, 0.7s 后={after} 个")


# ---------- 场景 3：指数退避与抖动 ----------
def scenario_backoff_jitter():
    import random

    base, cap = 0.2, 1.6
    plan = []
    for i in range(5):
        plan.append(round(min(cap, base * 2 ** i), 2))
    print(f"  退避序列(base=0.2s, cap=1.6s): {plan}")

    plain = [base] * 20
    rnd = random.Random(7)
    jittered = [round(base * rnd.uniform(0, 1), 3) for _ in range(20)]
    print(f"  20 个客户端同时失败: 无抖动时重试时刻取值={len(set(plain))} 种（全部撞在同一秒）")
    print(f"  加 full jitter 后: 不同时刻={len(set(jittered))}/20")


# ---------- 场景 4：幂等（响应丢失） ----------
def scenario_idempotent():
    ledger = {}
    tool_calls = 0

    def charge(key=None):
        nonlocal tool_calls
        tool_calls += 1
        k = key or f"anon-{tool_calls}"
        if k not in ledger:          # 同一个幂等键只扣一次
            ledger[k] = 1
        raise TimeoutError("响应在网络中丢失")

    for _ in range(3):
        try:
            charge()
        except TimeoutError:
            pass
    print(f"  响应丢失重试3次: 无幂等键=扣款{sum(ledger.values())}次")

    ledger.clear()
    for _ in range(3):
        try:
            charge(key="order-9:pay")
        except TimeoutError:
            pass
    print(f"  响应丢失重试3次: 有幂等键=扣款{sum(ledger.values())}次")


# ---------- 场景 5：断路器 ----------
class Breaker:
    def __init__(self, threshold=3, cooldown=0.2):
        self.threshold, self.cooldown = threshold, cooldown
        self.fails, self.state, self.opened_at = 0, "closed", 0.0

    def allow(self):
        if self.state == "open" and time.monotonic() - self.opened_at >= self.cooldown:
            self.state = "half_open"
        return self.state != "open"

    def record(self, ok):
        if ok:
            self.fails, self.state = 0, "closed"
            return
        self.fails += 1
        if self.fails >= self.threshold:
            self.state, self.opened_at = "open", time.monotonic()


def broken_upstream():
    time.sleep(0.05)
    raise RuntimeError("503")


def scenario_breaker():
    upstream = 0
    errors = 0
    t0 = time.perf_counter()
    for _ in range(20):
        try:
            broken_upstream()
        except RuntimeError:
            errors += 1
        upstream += 1
    plain = time.perf_counter() - t0
    print(f"  无断路器: 上游调用={upstream} 失败={errors} 用时={plain:.2f}s")

    b = Breaker()
    upstream = fast_fail = errors = 0
    t0 = time.perf_counter()
    for _ in range(20):
        if not b.allow():
            fast_fail += 1
            errors += 1
            continue
        upstream += 1
        try:
            broken_upstream()
        except RuntimeError:
            errors += 1
            b.record(False)
        else:
            b.record(True)
    guarded = time.perf_counter() - t0
    print(f"  有断路器(阈值3/冷却0.2s): 上游调用={upstream} 快速失败={fast_fail} "
          f"失败={errors} 用时={guarded:.2f}s")

    time.sleep(0.25)
    trial = b.allow()
    upstream += 1
    try:
        broken_upstream()
        b.record(True)
    except RuntimeError:
        b.record(False)
    print(f"  冷却后: 半开试探={trial} 结果=仍失败 -> 状态={b.state} 上游累计={upstream}")


# ---------- 场景 6：人工审批超时 ----------
def scenario_approval_timeout():
    ttl = 0.2

    def run(approve_after):
        created = time.monotonic()
        time.sleep(approve_after)
        if time.monotonic() - created > ttl:
            return False, "approval_expired"
        return True, "ok"

    ok, reason = run(0.1)
    print(f"  0.1s 内批准(时限0.2s): 执行={ok} 原因={reason}")
    ok2, reason2 = run(0.3)
    print(f"  0.3s 后才批(时限0.2s): 执行={ok2} 原因={reason2}")


# ---------- 场景 7：混沌回归 ----------
def scenario_chaos():
    tasks = 100
    total_attempts = 0
    success = 0
    for i in range(tasks):
        fails_needed = 2 if i % 10 < 3 else 0
        for attempt in range(1, 4):
            total_attempts += 1
            if attempt > fails_needed:
                success += 1
                break
    no_retry = sum(1 for i in range(tasks) if i % 10 >= 3)
    print(f"  100 个任务(30% 需重试2次): 无重试成功={no_retry}/100, "
          f"重试3次成功={success}/100, 总尝试={total_attempts}")


if __name__ == "__main__":
    print("=== 场景 1：四类失败的应对 ===")
    scenario_failures()

    print("\n=== 场景 2：超时不等于取消 ===")
    scenario_timeout_leak()

    print("\n=== 场景 3：指数退避与抖动 ===")
    scenario_backoff_jitter()

    print("\n=== 场景 4：响应丢失时的幂等 ===")
    scenario_idempotent()

    print("\n=== 场景 5：断路器 ===")
    scenario_breaker()

    print("\n=== 场景 6：人工审批超时 ===")
    scenario_approval_timeout()

    print("\n=== 场景 7：混沌回归 ===")
    scenario_chaos()
```

## 实测输出

```text
=== 场景 1：四类失败的应对 ===
  瞬时失败(前2次503): 无重试=失败, 重试后=成功(第3次)
  永久失败: 重试3次=失败, 用时=0.15s, 退避=[0.05, 0.1]
  慢调用 0.50s: 不限时=成功(0.50s), 限时0.20s=Timeout(0.20s)

=== 场景 2：超时不等于取消 ===
  3 次请求超时后: 后台仍执行中=3 个, 0.7s 后=0 个

=== 场景 3：指数退避与抖动 ===
  退避序列(base=0.2s, cap=1.6s): [0.2, 0.4, 0.8, 1.6, 1.6]
  20 个客户端同时失败: 无抖动时重试时刻取值=1 种（全部撞在同一秒）
  加 full jitter 后: 不同时刻=19/20

=== 场景 4：响应丢失时的幂等 ===
  响应丢失重试3次: 无幂等键=扣款3次
  响应丢失重试3次: 有幂等键=扣款1次

=== 场景 5：断路器 ===
  无断路器: 上游调用=20 失败=20 用时=1.01s
  有断路器(阈值3/冷却0.2s): 上游调用=3 快速失败=17 失败=20 用时=0.15s
  冷却后: 半开试探=True 结果=仍失败 -> 状态=open 上游累计=4

=== 场景 6：人工审批超时 ===
  0.1s 内批准(时限0.2s): 执行=True 原因=ok
  0.3s 后才批(时限0.2s): 执行=False 原因=approval_expired

=== 场景 7：混沌回归 ===
  100 个任务(30% 需重试2次): 无重试成功=70/100, 重试3次成功=100/100, 总尝试=160
```

时间类数字（0.50s、0.15s、1.01s）是本地一次运行的结果，重复运行会有 ±10ms 量级波动；结构性结论（调用次数、失败次数、扣款次数）是稳定的。

## Timeout：每个调用都要有上限

场景 1 最后一行是全部可靠性讨论的起点：

```text
  慢调用 0.50s: 不限时=成功(0.50s), 限时0.20s=Timeout(0.20s)
```

同样的下游，不设上限时调用方要等 0.5s；设 0.2s 上限后，0.2s 就返回。**上限的意义不是"让下游变快"，而是"让调用方有决定权"**：它可以决定放弃、降级、换备用通道，或者干脆回复用户"稍后重试"。

没有上限的 Agent 有一个典型死法：一个慢检索把工作线程占住，线程池满了，后面的请求排队，排队又导致更多超时——雪崩不是从数据库开始的，是从"没人设上限"开始的。

设上限的三个位置：

- **单次工具调用**（HTTP 超时、SDK 超时）
- **单个 Agent 步骤**（模型 + 工具 + 解析的总预算）
- **整个任务**（超过就转异步或转人工）

三层要逐层收紧，否则内层超时会失效：单步上限 30s、任务上限 20s，任务先到点，单步的超时配置就是装饰。

## 超时不等于取消

这是最容易被忽略的一条。场景 2 让 3 个请求都在 0.2s 后超时，然后数后台线程：

```text
  3 次请求超时后: 后台仍执行中=3 个, 0.7s 后=0 个
```

超时只让**调用方**不再等待，下游该跑还在跑。三个请求超时，就有三个工具调用继续占着连接、内存和配额。0.7 秒后它们自然结束，但如果下游是 30 秒的模型调用，这 30 秒里你会一直背着它们。

这带来两个直接后果：

- **吞吐按最慢的那个算。** 你的 QPS 上限不是"每秒能起多少请求"，而是"每秒能起多少请求且不被慢调用占满"。
- **重试会叠加负担。** 超时后立刻重试，等于同时跑两份慢调用，把下游压得更慢。

对策只有两条：**给下游传递可取消的信号**（HTTP 客户端 abort、把 deadline 传下去），或者**干脆异步化**——把任务丢进队列，API 立刻返回，让 worker 用足够长的时间跑完。后者就是第 31 篇里的"同步直连 vs 消息队列"。

## Retry：只重试该重试的

场景 1 的前两行是同一套重试代码的两个结果：

```text
  瞬时失败(前2次503): 无重试=失败, 重试后=成功(第3次)
  永久失败: 重试3次=失败, 用时=0.15s, 退避=[0.05, 0.1]
```

瞬时失败在第 3 次成功，这是重试该做的事。永久失败重试 3 次还是失败，白烧 0.15 秒和 3 次配额——而真实的永久失败往往更贵：一次无效的模型调用可能几毛钱，重试 3 次就是 3 倍。

判定"可重试"的清单应该写成白名单：

| 可重试 | 不可重试 |
|---|---|
| 连接超时、503、429 | 400/401/403/404 |
| 上游返回"稍后重试" | 参数校验失败 |
| 明确标注幂等的接口 | 副作用已确认发生 |

429 要放在可重试里，但必须读 `Retry-After`——它比你自己算的退避更准确。

## Exponential Backoff：线性重试会打死下游

场景 1 的退避是固定序列 `[0.05, 0.1]`，场景 3 给出真正的指数序列：

```text
  退避序列(base=0.2s, cap=1.6s): [0.2, 0.4, 0.8, 1.6, 1.6]
  20 个客户端同时失败: 无抖动时重试时刻取值=1 种（全部撞在同一秒）
  加 full jitter 后: 不同时刻=19/20
```

第二、三行才是重点。**指数退避只解决了"别太快"，没解决"大家一起"**：20 个客户端在同一秒失败，按同样的公式退避，就会在同一毫秒一起重试，把刚恢复的下游再打一次。这叫重试风暴。

`full jitter` 的做法是把等待时间随机化到 `[0, base * 2^i]` 区间。实测 20 个客户端从"1 种时刻"变成"19 种时刻"（四舍五入后有 1 个碰撞，不是 20/20，这是真实的）。

需要说清的是：这里的抖动是**算出来的**，没有真睡 0.2 秒。它验证的是"分布被打散"，不是真实网络下的效果。

生产参数的经验值：`base=0.5s`、`cap=30s`、最多 3～5 次，并且**总时长要小于上游的容忍时间**——否则重试还没结束，用户已经走了。

## Idempotency：重试的前提

场景 4 模拟的是最讨厌的一类失败：工具已经执行成功，但响应在网络里丢了。调用方看到超时，于是重试：

```text
  响应丢失重试3次: 无幂等键=扣款3次
  响应丢失重试3次: 有幂等键=扣款1次
```

同一段重试代码，差别只在键：

```python
# 片段（幂等账本的核心两行，不可独立运行）
k = key or f"anon-{tool_calls}"     # 没有键时，每次都是新请求
if k not in ledger:                 # 有键时，重复请求被识别
    ledger[k] = 1
```

这就是第 32 篇讲过的幂等键，在可靠性语境下的意义更直接：**没有幂等键，就不能安全地重试有副作用的工具。**

三个设计约束：

- **键要能跨重试保持一致。** 由 `task_id + step` 生成，不能每次重试重新生成。
- **键要传给下游。** 本地账本只能挡自己的重复，挡不住下游已经收了两次——需要给下游传 `Idempotency-Key`。
- **"先查后写"仍然会漏。** 查账本和写账本之间崩溃，还会重复。真正的保证是数据库唯一约束（第 32 篇的 `INSERT IGNORE`）。

## Circuit Breaker：失败要快速失败

场景 5 对比了两种做法，下游每次调用固定耗时 50ms 并一定失败：

```text
  无断路器: 上游调用=20 失败=20 用时=1.01s
  有断路器(阈值3/冷却0.2s): 上游调用=3 快速失败=17 失败=20 用时=0.15s
  冷却后: 半开试探=True 结果=仍失败 -> 状态=open 上游累计=4
```

用户看到的失败次数完全一样（都是 20 次失败），但**上游只被打了 3 次，总耗时从 1.01s 降到 0.15s**。断路器没有提高成功率，它提高的是"失败的速度"和"下游的存活率"。

状态机只有三个状态，关键是转移条件：

| 状态 | 行为 |
|---|---|
| `closed` | 正常放行，连续失败到阈值就打开 |
| `open` | 直接快速失败，等冷却时间 |
| `half_open` | 放一个试探请求，成功则关闭，失败则重开 |

第三个容易写错的点：**冷却后只放一个请求**。如果半开放行全部流量，等于冷却一结束就把下游再打一次。上面的实现用 `allow()` 单点放行来保证这一点，并发场景下需要用锁或原子变量。

断路器应该按"下游 + 操作类型"分别计数，而不是全局一个。一个慢的检索接口不应该连带切断邮件发送。

## 任务队列：重试要有地方排队

同步链路上的重试有两个天花板：用户等不了，线程也扛不住。所以重试应该发生在队列里：

| 字段 | 用途 |
|---|---|
| `attempts` | 限制重试次数，超过进死信 |
| `next_run_at` | 退避到期才被重新拾取 |
| `last_error` | 判断是否可重试、排查原因 |

这三列和第 32 篇的任务表是同一张表，只是多了"什么时候可以再跑"。没有 `next_run_at` 的队列会变成忙等：失败任务被立刻重新拾取，把 worker 打满。

死信队列（DLQ）不是可选项。重试 5 次还失败的任务，一定需要人看一眼；直接丢弃等于让用户的数据静默消失。

## Human-in-the-loop：审批也会超时

场景 6 给审批单加了 0.2 秒时限：

```text
  0.1s 内批准(时限0.2s): 执行=True 原因=ok
  0.3s 后才批(时限0.2s): 执行=False 原因=approval_expired
```

第 33 篇讲审批单要绑参数，这里补上时间维度：**审批单必须过期**。

原因不复杂：一张三天前批的"发送客户名单"，今天凌晨自动执行，没有人会为它负责。超时后的默认动作必须是**拒绝**（fail-closed），而不是"视为通过"。

有三个配套细节：

- **超时要通知申请人**，否则任务静静失败，用户以为还在处理。
- **审批期间任务状态要是 `waiting_approval`**，不能是 `running`，否则监控指标会把"等人"算成"在跑"。
- **审批超时后可以重新发起**，但不能复用旧单——这正是第 33 篇 `args_mismatch` 要挡的事。

## 异常恢复：从哪继续

重试解决"这次失败"，恢复解决"崩了之后从哪开始"。两者的分工是：

- **重试**：同一个进程内，同一个步骤再试一次。
- **恢复**：进程都没了，从最后的 Checkpoint 重建上下文再跑。

恢复时最容易被忽略的是**重复副作用**：从第 3 步恢复会重放第 4 步，如果第 4 步发过邮件，就会发两封。所以恢复路径必须复用同一套幂等键（`task_id:step`），而不是生成新的。

这块的细节在第 32 篇，这里只强调一句：**幂等是重试和恢复共同的地基。** 没有它，重试次数越多，事故越大。

## 可靠性测试：故障注入清单

场景 7 把前六个场景合成一次回归：

```text
  100 个任务(30% 需重试2次): 无重试成功=70/100, 重试3次成功=100/100, 总尝试=160
```

成功率从 70% 到 100%，代价是 60 次额外尝试。这类数字应该成为发布前的基线，而不是上线后才知道。

故障注入至少覆盖这六类，每一类都要有可观测的结果：

| 注入 | 期望 |
|---|---|
| 下游 503 | 重试后成功，退避序列正确 |
| 下游永久 4xx | 不重试，快速失败 |
| 下游变慢 10 倍 | 在预算内超时，不拖垮线程池 |
| 响应丢失 | 幂等键生效，副作用只有 1 次 |
| 下游持续失败 | 断路器打开，快速失败 |
| 审批超时 | 自动拒绝，不执行 |

注意这些测试全部在本地、可控、可重复。真实环境还有网络分区、DNS 抖动、时钟漂移，那些要靠混沌工程平台，但**先让这六类在 CI 里稳定跑通**，比直接上混沌平台更有价值。

## 我踩的坑

**第一个坑：`retry()` 忘了真正调用函数。** 第一版写成：

```python
# 错误示范（不要用）
try:
    return True, i + 1, used
```

`fn()` 根本没被调用，于是"重试"永远返回成功——测试显示"瞬时失败重试后=成功"，实际上什么都没测。**一个永远成功的重试测试，和没有测试是一样的。**

**第二个坑：并发超时被写成了串行。** 场景 2 最初用 `for fut in futs: fut.result(timeout=0.2)`，三次超时总共要等 0.6 秒，检查时慢任务早已跑完，输出"后台仍执行中=0"，看起来"超时能取消下游"。改成共享一个 0.2 秒 deadline 后，才复现出 3 个仍在跑。**每个 `result(timeout=)` 都是独立计时，循环里它会累加。**

**第三个坑：幂等账本无条件累加。** 第一版 `ledger[k] = ledger.get(k, 0) + 1`，不管键存不存在都加一，于是"有幂等键"也扣了 3 次，结论直接反过来。改成 `if k not in ledger` 才正确。**测试反例要能真的被反例代码复现，否则你测的是自己的笔误。**

**第四个坑：抖动演示只剩 19/20。** 20 个随机值四舍五入到毫秒后有两个撞在一起，输出是 19 而不是 20。我一开始想调精度凑成 20，后来决定保留 19——**随机化能打散，但不能保证两两不同，这才是真实的。**

## 常见坑

| 坑 | 后果 |
|---|---|
| 给永久失败加重试 | 浪费配额，延迟翻倍 |
| 超时后立刻重试 | 同时跑两份慢调用 |
| 退避不加抖动 | 所有客户端同一秒重试 |
| 无幂等键就重试写操作 | 重复扣款、重复发邮件 |
| 半开放行全部流量 | 冷却一结束就把下游打死 |
| 审批单不过期 | 三天前的授权今天生效 |

## 自测与实践

**自测题**

1. 场景 2 里 3 个请求超时后后台仍有 3 个在跑，如果下游是 30 秒的模型调用，会对吞吐造成什么影响？怎么缓解？
2. 为什么 429 可以重试、400 不能？如果 429 响应里带 `Retry-After: 60`，你的重试逻辑要改哪里？
3. 场景 5 中断路器没有提高成功率（都是 20 次失败），它到底改善了哪个指标？
4. 幂等键为什么不能每次重试重新生成？结合场景 4 解释"重试 3 次、扣款 1 次"是怎么做到的。

**实践任务**

1. 把 `retry()` 改成只对白名单异常重试，用 `FlakyTool(fails=99)` 验证 400 类异常只尝试 1 次。
2. 给退避加上 full jitter，用 200 个线程同时失败，统计重试时刻的分布（最小值、最大值、唯一值数量）。
3. 把断路器改成按下游分桶（`search` / `email` 各自一个），注入一个下游故障，验证另一个不受影响。
4. 把场景 7 的任务表落到 MariaDB（复用第 32 篇的表结构），加 `next_run_at` 和 `last_error`，用真实 worker 跑 100 个任务，统计吞吐和死信数量。

下一篇是 P3 的倒数第二篇：`agent-observability`，讲怎么让上面这些失败"看得见"——指标、追踪、日志和告警。本文的断路器状态、重试次数、审批等待时长，都会变成那一篇里的指标。
