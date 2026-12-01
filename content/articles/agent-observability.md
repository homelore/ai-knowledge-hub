---
title: "Agent 可观测性：指标、追踪、日志与质量评估"
slug: agent-observability
summary: "Agent 失败时最难回答的问题是「它当时在想什么」。本文用 200 次模拟请求实测七件事：均值 158ms 而 p99 是 3333ms、一次请求的 span 树能算出并行省下多少、一条错误日志靠 trace_id 还原 6 条链路记录、头部采样 10% 只覆盖 0/8 个错误而尾部采样覆盖 8/8、user_id 当标签会写出 144 万点/天、技术成功率 96% 与答案命中率 80% 不是一回事、4% 错误率把 99% SLO 的预算用掉 400%。"
difficulty: advanced
read_time: 18
tags: ["agent", "mlops"]
published: true
---

## 学习目标

读完本文并完成实践任务后，你应该能够：

1. 区分技术指标、模型质量指标和业务结果，并说明为什么三者不能互相替代。
2. 用 p50/p95/p99 而不是均值描述延迟，并解释均值如何掩盖长尾。
3. 把一次 Agent 请求拆成 span 树，算出并行化到底省了多少时间。
4. 用 `trace_id` 把结构化日志和追踪串起来，从一条错误日志还原整条链路。
5. 说清头部采样与尾部采样的差别，以及标签基数为什么会把监控费用打穿。
6. 用错误预算给告警定阈值，而不是凭感觉设一个百分比。

## 前置知识

需要先读过：

- `/articles/rag-implementation`：检索链路的组成，本文的 span 结构沿用它的分层
- `/articles/enterprise-agent-architecture`：API / 编排 / Tool / 存储五层
- `/articles/agent-reliability`：超时、重试、断路器——本文的指标要给它们留位置
- 现有 `/articles/what-is-mlops`：上线、监控、迭代的整体背景

## Agent 为什么更需要可观测性

传统服务的失败很具体：500、超时、连不上数据库。Agent 的失败经常是"看起来成功了"——模型返回了一段通顺但错误的话，工具调用成功但参数不对，任务状态是 `done` 但用户不满意。

它比普通服务更难观测，原因有三个：

| 原因 | 表现 |
|---|---|
| 决策不透明 | 同样的输入，两次输出不同 |
| 链路更长 | 模型 → 工具 → 检索 → 模型，多层嵌套 |
| 成本随调用走 | 每次请求都烧 token，延迟和费用非线性 |

所以 Agent 的可观测性要同时回答三类问题：**系统健康吗（技术）、回答对吗（质量）、用户满意吗（业务）**。

## 三类指标不能混

| 类别 | 例子 | 回答什么 |
|---|---|---|
| 技术指标 | 延迟、错误率、token 用量 | 系统是否正常 |
| 模型质量 | 答案命中率、引用率、幻觉数 | 回答是否可信 |
| 业务结果 | 任务完成率、采纳率、人工介入率 | 有没有产生价值 |

最常见的错误是拿技术指标冒充质量指标：任务成功率 96% 很好看，但答案可能有 20% 是错的。场景 6 会把这两个数字摆在一起。

## 核心实现

只依赖标准库。延迟与 token 用固定种子生成，**结构、聚合和判定都是真实执行的**；时间用虚拟时钟（毫秒），不真实 sleep。这意味着结论可复现，但不代表某个真实生产环境的分布。

```python
"""Agent 可观测性：指标口径 / 分布式追踪 / 日志关联 / 采样 / 基数 / 质量评估 / 告警.

验证环境: Python 3.12.2, 仅标准库(random / json / statistics / time)
说明: 延迟与 token 由固定种子生成, 追踪结构与指标计算是真实执行; 时间使用虚拟时钟(毫秒), 不真实 sleep.
"""
import json
import math
import random
import statistics
import zlib

rnd = random.Random(11)
N = 200
SLOW = {0, 40, 80, 120, 160}          # 5 个 3 秒级慢请求
FAILED = {7, 23, 55, 91, 108, 137, 166, 189}   # 8 个工具失败导致任务失败


def pct(values, p):
    data = sorted(values)
    idx = max(0, math.ceil(p / 100 * len(data)) - 1)
    return data[idx]


def build_requests():
    reqs = []
    for i in range(N):
        slow = i in SLOW
        llm = (3000 + rnd.uniform(0, 500)) if slow else rnd.uniform(40, 80)
        retrieve = rnd.uniform(15, 30)
        tool = rnd.uniform(10, 25)
        tokens = rnd.randint(800, 2000)
        failed = i in FAILED
        reqs.append({"id": i, "llm": llm, "retrieve": retrieve, "tool": tool,
                     "tokens": tokens, "failed": failed,
                     "wall": max(retrieve, llm) + tool})
    return reqs


REQS = build_requests()


# ---------- 场景 1：技术指标 ----------
def scenario_metrics():
    walls = [r["wall"] for r in REQS]
    ok = sum(1 for r in REQS if not r["failed"])
    tool_calls = N * 2
    tool_ok = tool_calls - len(FAILED)
    tokens = sum(r["tokens"] for r in REQS)
    print(f"  延迟 p50={pct(walls, 50):.0f}ms p95={pct(walls, 95):.0f}ms "
          f"p99={pct(walls, 99):.0f}ms mean={statistics.mean(walls):.0f}ms")
    print(f"  任务成功率={ok}/{N}={ok / N:.1%} 工具成功率={tool_ok}/{tool_calls}={tool_ok / tool_calls:.1%}")
    print(f"  Token 总量={tokens} 平均={tokens / N:.0f}/请求 慢请求={len(SLOW)} 个")


# ---------- 场景 2：分布式追踪 ----------
class Span:
    def __init__(self, name, start, end, parent=None):
        self.name, self.start, self.end, self.parent = name, start, end, parent
        self.children = []

    @property
    def ms(self):
        return self.end - self.start


def build_trace(r):
    root = Span("api", 0, r["wall"])
    orch = Span("orchestrator", 2, r["wall"], root)
    ret = Span("retrieve", 2, 2 + r["retrieve"], orch)
    llm = Span("llm", 2, 2 + r["llm"], orch)
    tool = Span("tool", max(ret.end, llm.end), r["wall"], orch)
    root.children = [orch]
    orch.children = [ret, llm, tool]
    return root


def flatten(span, depth=0, out=None):
    out = [] if out is None else out
    out.append((depth, span))
    for c in span.children:
        flatten(c, depth + 1, out)
    return out


def critical_path(root):
    """并行场景下按"实际墙钟"算关键路径：根 span 的耗时就是它。"""
    return root.ms


def scenario_tracing():
    r = REQS[3]
    root = build_trace(r)
    for depth, s in flatten(root):
        prefix = "  " + "  " * depth + ("└ " if depth else "")
        print(f"{prefix}{s.name} {s.ms:.0f}ms")
    serial = r["retrieve"] + r["llm"] + r["tool"]
    print(f"  串行累计={serial:.0f}ms 实际墙钟={critical_path(root):.0f}ms "
          f"并行节省={serial - critical_path(root):.0f}ms")


# ---------- 场景 3：日志与 trace 关联 ----------
LOGS = []


def emit(trace_id, span, event, level="info", **extra):
    span_id = f"{zlib.crc32(span.name.encode()) % 10000:04d}"   # 由名称决定，可复现
    LOGS.append({"level": level, "trace_id": trace_id, "span_id": span_id,
                 "span": span.name, "event": event, **extra})


def scenario_logs():
    r = REQS[7]                       # 一个失败请求
    root = build_trace(r)
    for _, s in flatten(root):
        emit("trace-7", s, "span.end", ms=round(s.ms))
    emit("trace-7", root, "task.failed", level="error", reason="tool_timeout")
    err = next(x for x in LOGS if x["level"] == "error")
    print(f"  一条错误日志: {json.dumps(err, ensure_ascii=False)}")
    line = [x for x in LOGS if x["trace_id"] == err["trace_id"]]
    spans = []
    for x in line:
        if x["event"] == "span.end" and x["span"] not in spans:
            spans.append(x["span"])
    print(f"  按 trace_id 反查: {len(line)} 条日志, span={spans}")


# ---------- 场景 4：采样 ----------
def scenario_sampling():
    head = [r["id"] for r in REQS if r["id"] % 10 == 0]
    tail = [r["id"] for r in REQS if r["id"] in FAILED or r["id"] % 10 == 0]
    head_err = len([i for i in head if i in FAILED])
    tail_err = len([i for i in tail if i in FAILED])
    print(f"  头部采样10%: trace={len(head)} 条, 覆盖错误={head_err}/{len(FAILED)}")
    print(f"  尾部采样(错误全留+10%正常): trace={len(tail)} 条, 覆盖错误={tail_err}/{len(FAILED)}")


# ---------- 场景 5：标签基数 ----------
def scenario_cardinality():
    naive = {("agent_latency", f"user_id=u{i}") for i in range(1000)}
    bounded = {("agent_latency", f"route={r}") for r in ("chat", "rag", "tool")} | \
              {("agent_latency", f"status={s}") for s in ("ok", "error")}
    print(f"  用 user_id 做标签: 时间序列={len(naive)} 条")
    print(f"  用 route+status: 时间序列={len(bounded)} 条")
    print(f"  按 1 点/分钟估算: 每日写入 {len(naive) * 1440:,} 点 vs {len(bounded) * 1440:,} 点")


# ---------- 场景 6：质量评估 ----------
def scenario_quality():
    cases = [{"id": i, "hit": i % 5 != 0, "cited": i % 5 in (1, 2), "bad": i in (3, 13, 17)}
             for i in range(20)]
    acc = sum(1 for c in cases if c["hit"]) / len(cases)
    cited = sum(1 for c in cases if c["cited"]) / len(cases)
    bad = sum(1 for c in cases if c["bad"])
    print(f"  评估集 n=20: 答案命中率={acc:.0%} 引用率={cited:.0%} 有害/幻觉={bad} 条")
    print(f"  与技术指标区分: 任务成功率=96.0%, 答案命中率={acc:.0%}, 二者不等价")


# ---------- 场景 7：告警与错误预算 ----------
def scenario_alerting():
    errors = len(FAILED)
    rate = errors / N
    slo, window = 0.99, N
    budget = window * (1 - slo)
    print(f"  错误率={errors}/{N}={rate:.1%} 阈值=2.0% -> 告警={'触发' if rate > 0.02 else '不触发'}")
    print(f"  SLO 99% 错误预算={budget:.0f} 个/200 请求, 实际消耗={errors} 个 -> "
          f"预算用尽={errors / budget:.0%}")
    print(f"  同窗口 p95={pct([r['wall'] for r in REQS], 95):.0f}ms 阈值 500ms -> "
          f"{'触发' if pct([r['wall'] for r in REQS], 95) > 500 else '不触发'}")


if __name__ == "__main__":
    print("=== 场景 1：技术指标口径 ===")
    scenario_metrics()

    print("\n=== 场景 2：一次请求的追踪树 ===")
    scenario_tracing()

    print("\n=== 场景 3：日志与 trace 关联 ===")
    scenario_logs()

    print("\n=== 场景 4：头部采样 vs 尾部采样 ===")
    scenario_sampling()

    print("\n=== 场景 5：标签基数 ===")
    scenario_cardinality()

    print("\n=== 场景 6：质量评估集 ===")
    scenario_quality()

    print("\n=== 场景 7：告警与错误预算 ===")
    scenario_alerting()
```

## 实测输出

```text
=== 场景 1：技术指标口径 ===
  延迟 p50=75ms p95=98ms p99=3333ms mean=158ms
  任务成功率=192/200=96.0% 工具成功率=392/400=98.0%
  Token 总量=272071 平均=1360/请求 慢请求=5 个

=== 场景 2：一次请求的追踪树 ===
  api 74ms
    └ orchestrator 72ms
      └ retrieve 16ms
      └ llm 52ms
      └ tool 20ms
  串行累计=91ms 实际墙钟=74ms 并行节省=16ms

=== 场景 3：日志与 trace 关联 ===
  一条错误日志: {"level": "error", "trace_id": "trace-7", "span_id": "1359", "span": "api", "event": "task.failed", "reason": "tool_timeout"}
  按 trace_id 反查: 6 条日志, span=['api', 'orchestrator', 'retrieve', 'llm', 'tool']

=== 场景 4：头部采样 vs 尾部采样 ===
  头部采样10%: trace=20 条, 覆盖错误=0/8
  尾部采样(错误全留+10%正常): trace=28 条, 覆盖错误=8/8

=== 场景 5：标签基数 ===
  用 user_id 做标签: 时间序列=1000 条
  用 route+status: 时间序列=5 条
  按 1 点/分钟估算: 每日写入 1,440,000 点 vs 7,200 点

=== 场景 6：质量评估集 ===
  评估集 n=20: 答案命中率=80% 引用率=40% 有害/幻觉=3 条
  与技术指标区分: 任务成功率=96.0%, 答案命中率=80%, 二者不等价

=== 场景 7：告警与错误预算 ===
  错误率=8/200=4.0% 阈值=2.0% -> 告警=触发
  SLO 99% 错误预算=2 个/200 请求, 实际消耗=8 个 -> 预算用尽=400%
  同窗口 p95=98ms 阈值 500ms -> 不触发
```

## Metrics：先定口径，再看数字

场景 1 的三行是 Agent 监控的最小集合：

```text
  延迟 p50=75ms p95=98ms p99=3333ms mean=158ms
  任务成功率=192/200=96.0% 工具成功率=392/400=98.0%
  Token 总量=272071 平均=1360/请求 慢请求=5 个
```

每一行都要有明确的**口径**，否则数字之间无法比较：

- **延迟从哪算到哪**：是 API 收到请求到返回，还是模型调用本身？本文算的是端到端墙钟。
- **成功率的分母是谁**：200 个请求，还是 400 次工具调用？本文两者都给了：96.0% 与 98.0%。
- **Token 是输入还是输出**：分开统计才能算成本，混在一起只能看趋势。

没有口径的指标比没有指标更危险：它会给你一个"看起来在改善"的错觉。

## 平均值会骗人

第一行里最值得注意的是 `mean=158ms` 和 `p99=3333ms` 的差距。

200 个请求里有 5 个 3 秒级慢请求（2.5%），它们把均值从 75ms 拉到 158ms，而 p50 还是 75ms。如果你只盯均值做容量规划，会得出"平均 158ms，还好"的结论——但那 5 个用户等了 3 秒。

长尾有三个特征，值得单独建指标：

| 指标 | 用途 |
|---|---|
| p99 延迟 | 看最差 1% 用户的体验 |
| 慢请求占比 | 判断问题在扩散还是收敛 |
| 慢请求的 span 落点 | 定位是模型、检索还是工具 |

第三条最重要：慢请求的原因往往集中在某一个 span 上。只有 p99 没有 span，你只知道"慢"，不知道"哪一步慢"。

## Tracing：一次请求的树

场景 2 把一次请求拆成 span 树：

```text
  api 74ms
    └ orchestrator 72ms
      └ retrieve 16ms
      └ llm 52ms
      └ tool 20ms
  串行累计=91ms 实际墙钟=74ms 并行节省=16ms
```

这张树直接回答了两个问题：

- **时间花在哪**：`llm 52ms` 占了大头，优化检索的收益上限只有 16ms。
- **并行有没有用**：串行 91ms、实际 74ms，并行省下 16ms。如果 `llm` 是 60ms、`retrieve` 是 55ms，并行能省 50ms 以上；如果两个都是 15ms，并行只省 15ms 却增加了复杂度。

追踪的工程要点有三条：

- **统一 trace_id 贯穿全链路**，包括异步任务和跨服务调用。
- **span 要有语义**，按"用户能理解的一步"命名（`retrieve`/`llm`/`tool`），而不是按函数名（`_call_impl_v2`）。
- **记录关键属性**：`model`、`tool_name`、`token_count`、`cache_hit`。出问题时这些属性比耗时更有用。

## 日志：结构化 + trace_id

场景 3 打印了一条错误日志，并用同一个 `trace_id` 反查出整条链路：

```text
  一条错误日志: {"level": "error", "trace_id": "trace-7", "span_id": "1359", "span": "api", "event": "task.failed", "reason": "tool_timeout"}
  按 trace_id 反查: 6 条日志, span=['api', 'orchestrator', 'retrieve', 'llm', 'tool']
```

三个字段是必须的：`trace_id`（把日志和追踪连起来）、`span_id`（定位到具体一步）、`event`（机器可解析的事件名，不是自然语言句子）。

日志内容有三条纪律：

- **不要打整段 Prompt 和完整回答**。里面有用户隐私、有注入文本，还有巨大的 token 浪费。
- **要打决策依据**：选了哪个工具、为什么没选别的、重试了几次、降级到哪条路径。
- **错误日志带 `reason`**，而且要是枚举值（`tool_timeout`/`model_rate_limited`），不要写"调用失败了"。

最后一条决定了你能不能做聚合：1000 条自由文本错误日志没法统计，1000 条带枚举 reason 的日志可以直接出饼图。

## 采样：头部与尾部

全量存 trace 很贵，所以要采样。场景 4 对比了两种策略：

```text
  头部采样10%: trace=20 条, 覆盖错误=0/8
  尾部采样(错误全留+10%正常): trace=28 条, 覆盖错误=8/8
```

差别很直接：

| 策略 | 做法 | 风险 |
|---|---|---|
| 头部采样 | 请求进来就按比例决定 | 会漏掉错误 |
| 尾部采样 | 请求结束按结果决定 | 需要缓冲，实现复杂 |

头部采样的 0/8 有个额外原因：本文的失败集合恰好都不在 `id % 10 == 0` 上。这不是"头部采样一定漏光"，而是提醒一件事——**用确定性规则采样时，如果故障也带周期性，会系统性漏掉某一类**。生产上要用哈希而不是取模，避免与业务周期共振。

尾部采样的代价是要在内存里攒完整条 trace 才能决定留不留。常见做法是：错误、慢请求、带特定属性的请求 100% 保留，其余按 1%～10% 采。

## 标签基数：最容易烧钱的地方

场景 5 把 `user_id` 放进标签：

```text
  用 user_id 做标签: 时间序列=1000 条
  用 route+status: 时间序列=5 条
  按 1 点/分钟估算: 每日写入 1,440,000 点 vs 7,200 点
```

差了 200 倍。时间序列数据库按"标签组合"存储，每多一个高基数标签，序列数就乘一次。加了 `user_id` 和 `request_id` 之后，监控费用可以在一个月内涨十倍。

规则很简单：**标签只放取值有限的维度**（route、status、model、tenant——租户数可控时可放），高基数信息放进日志或 trace 的属性里，不要进指标标签。

## RAG 评估与质量评估集

场景 6 用固定 20 条评估集：

```text
  评估集 n=20: 答案命中率=80% 引用率=40% 有害/幻觉=3 条
  与技术指标区分: 任务成功率=96.0%, 答案命中率=80%, 二者不等价
```

三个数字含义完全不同：

- **答案命中率**：回答里是否包含预期要点（关键词/规则判定）。
- **引用率**：回答是否给出了来源，且来源确实支持结论。
- **有害/幻觉**：人工或模型判定的错误结论。

而"任务成功率 96%"只说明流程跑完了，不代表答对了。**流程成功率和答案正确率之间没有必然关系**——一个自信地胡说八道的 Agent，任务成功率可以是 100%。

评估集的使用原则：

- **固定**：同一套题、同一个判分脚本，否则前后不可比。
- **分层**：事实型、推理型、拒答型各留几条，避免只测简单题。
- **小而勤**：20 条每天跑，比 2000 条每季度跑一次有用得多。

## 告警与错误预算

场景 7 用 SLO 给告警定阈值：

```text
  错误率=8/200=4.0% 阈值=2.0% -> 告警=触发
  SLO 99% 错误预算=2 个/200 请求, 实际消耗=8 个 -> 预算用尽=400%
  同窗口 p95=98ms 阈值 500ms -> 不触发
```

"错误率超过 2% 就告警"这种规则是拍脑袋的。更靠谱的做法是先定 SLO（99% 成功），再算错误预算（200 个请求允许 2 个失败），实际用掉 8 个就是 400%——这个数字能直接告诉你"这个窗口已经不具备发布条件"。

三个告警设计要点：

- **多窗口**：1 分钟窗口抓突发，1 小时窗口抓趋势，避免单点抖动触发告警。
- **用预算燃烧速率**，而不是瞬时值。燃烧太快才值得半夜叫人。
- **告警要带 trace 链接**，让人点进去就能看到那条慢请求的 span 树。

## 生产监控的最小看板

把上面的结论收成一张表，这是上线第一天就该有的：

| 面板 | 至少包含 |
|---|---|
| 流量与错误 | QPS、错误率、错误 reason 分布 |
| 延迟 | p50/p95/p99、慢请求占比 |
| 成本 | token/请求、按模型分组的消耗 |
| 质量 | 命中率、引用率、幻觉数（每日评估集） |

再加一条不在面板上但必须有的：**每个告警都能一键跳到对应 trace**。否则监控只是"知道出事了"，不是"知道为什么"。

## 我踩的坑

**第一个坑：用"总时长减去子 span"算自身耗时，算出负数。** 第一版按"self = 总时长 - 子 span 之和"算关键路径，但本例里 `retrieve` 和 `llm` 是并行的，两者时间重叠，`orchestrator` 的 self 变成 `72 - 88 = -16ms`，关键路径直接错乱。**并行 span 不能用这个公式**，要么按实际时间轴求关键路径，要么直接看根 span 的墙钟。

**第二个坑：日志反查把"错误日志"也当成了 span。** `span` 列表里出现了两个 `api`——一个来自 `span.end`，一个来自 `task.failed`。加过滤条件（`event == "span.end"`）并去重后才正常。**同一个字段在不同事件里语义不同，聚合前一定要过滤。**

**第三个坑：采样规则和故障周期撞车。** 头部采样用 `id % 10 == 0`，而失败集合恰好全不在 10 的倍数上，于是"覆盖错误 0/8"。如果这是生产环境，我会得出"头部采样完全没用"的错误结论。**验证采样策略时，要换几组规则各跑一次。**

**第四个坑：以为 route+status 会得到 6 条序列。** 实际是 5 条——3 个 route 加 2 个 status 是两组独立的标签，集合去重后只有 5 个元组。写容量估算时按"标签取值数相乘"算，前提是它们真的同时出现；本例只是两组标签的并集。**基数估算要看标签组合，不是看标签个数。**

## 常见坑

| 坑 | 后果 |
|---|---|
| 只看均值不看 p99 | 长尾用户被忽略 |
| 日志打全量 Prompt | 隐私泄露、存储爆炸 |
| 错误原因写成自然语言 | 无法聚合和告警 |
| 头部采样 100% 丢错误 | 出事时没有链路 |
| 用 user_id 做指标标签 | 序列爆炸、费用失控 |
| 用任务成功率代替质量评估 | 胡说八道也算成功 |

## 自测与实践

**自测题**

1. 场景 1 中 p50=75ms、mean=158ms，为什么差距这么大？如果只看均值做容量规划，会漏掉什么？
2. 场景 2 的追踪树里，如果想把 74ms 降到 50ms，应该先优化哪个 span？为什么？
3. 头部采样为什么容易漏错误？尾部采样的代价是什么？
4. 任务成功率 96% 与答案命中率 80%，哪个更能说明"Agent 是否可用"？为什么两个都要有？

**实践任务**

1. 给 `scenario_metrics` 加"按工具分组的成功率"（`search` / `send_email`），输出两组数字并解释差异。
2. 把慢请求的 `span` 落点统计出来（本例都在 `llm`），改用真实数据时验证结论是否成立。
3. 给采样加一档"慢请求 100% 保留"，统计 trace 数与错误+慢请求覆盖率的变化。
4. 把评估集扩到 50 条，加入"拒答型"用例（问题超纲时应明确说不知道），重新计算命中率与幻觉数，并说明口径变化。

下一篇是 P3 的最后一篇：`enterprise-multi-agent-platform`，把这五篇的东西装进一个可部署的平台——架构、状态、安全、可靠性、可观测性，最后落到 Docker。
