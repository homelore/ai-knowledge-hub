---
title: "多 Agent 平台实战：隔离、计费、回收与续跑"
slug: multi-agent-platform
summary: "把 Supervisor、通信契约、Checkpoint 拼成一个能跑多租户的平台，并用三个场景实测四件事：会话怎么隔离、成本怎么按 Agent 分账、失败任务怎么进死信队列、预算耗尽后怎么挂起再续跑。附一个我自己踩的坑——用 update_state 改预算后续跑，什么都没发生。"
difficulty: advanced
read_time: 18
tags: ["agent", "mlops"]
published: true
---

## 学习目标

读完本文并完成实践任务后，你应该能够：

1. 说清"多 Agent 平台"比"多 Agent 脚本"多出来的四个工程问题：**会话隔离、成本归集、失败回收、断点续跑**。
2. 用一份可运行的代码实现这四件事，并看到三个场景的实测输出。
3. 说明为什么隔离必须靠 `thread_id` + checkpointer，而不是靠"给 Agent 加个前缀"。
4. 按 Agent 维度做成本分账，并知道为什么只算总账是不够的。
5. 用 `interrupt()` + `Command(resume=...)` 实现"挂起等人决策"，避开 `update_state` 续跑不生效的坑。

## 前置知识

需要先读过：

- `/articles/langgraph-checkpoint`：Checkpoint、thread、中断与恢复的语义
- `/articles/supervisor-agent`：中央调度的分发与重派
- `/articles/multi-agent-communication`：消息契约与冲突裁决
- `/articles/mcp-client-server`：工具如何以 MCP 形式接入

本文是这四篇的**集成**：把它们拼成一台能同时服务多个会话、能算账、能收拾残局的机器。

## 从脚本到平台：多出来的四个问题

单机脚本跑通之后，一旦要给别人用，会立刻遇到四个问题，而且它们都不是"模型能力"问题：

| 问题 | 典型症状 |
|---|---|
| 会话隔离 | 两个用户的任务互相串台 |
| 成本归集 | 月底只知道总花费，不知道谁烧的 |
| 失败回收 | 坏任务无限重试，或静默消失 |
| 断点续跑 | 服务重启，跑到一半的流程全丢 |

前三个在脚本阶段根本不存在——因为脚本只有一个人用、没人看账单、挂了就重跑。第四个更隐蔽：脚本重跑一次的成本可以接受，一个有 20 个 Worker 调用的长流程重跑一次，就是真金白银。

## 总体架构

```text
              ┌──────────────────────────────────────┐
  请求 ──────▶│  平台入口：分配 thread_id（= 会话 ID）│
              └───────────────┬──────────────────────┘
                              ▼
                    ┌──────────────────┐
                    │  Checkpointer    │  每个 thread 一份状态快照
                    └────────┬─────────┘
                             ▼
                  ┌────────────────────┐
                  │     Supervisor     │  分发 / 计费 / 判定终止
                  └─────┬────────┬─────┘
                        ▼        ▼
                 ┌──────────┐ ┌──────────┐
                 │ analyze  │ │  write   │  Worker 只干活
                 └────┬─────┘ └────┬─────┘
                      └─────┬──────┘
                ┌───────────┼───────────┐
                ▼           ▼           ▼
            收尾(END)   挂起(等预算)  失败回收
```

分层职责很清楚：**入口管隔离、Checkpointer 管持久化、Supervisor 管调度与计费、Worker 管产出、三个出口管终止**。

## 核心实现

```python
"""多 Agent 平台核心：会话隔离 / 成本归集 / 失败回收 / 断点续跑.

验证环境: Python 3.12.2, langgraph 1.2.24, tiktoken
"""
from operator import add
from typing import Annotated, TypedDict

import tiktoken
from langgraph.checkpoint.memory import MemorySaver
from langgraph.graph import END, START, StateGraph
from langgraph.types import Command, interrupt

ENC = tiktoken.get_encoding("cl100k_base")


class PState(TypedDict):
    session: str
    tasks: list
    results: Annotated[list, add]
    logs: Annotated[list, add]
    ledger: dict              # {agent: [calls, tokens]}
    dead_letters: Annotated[list, add]
    calls: int
    max_calls: int
    max_retries: int
    fail_plan: dict
    stop_reason: str


def _next(state: PState):
    for t in state["tasks"]:
        if t["status"] == "pending":
            return t
    return None


def _bill(state: PState, agent: str, text: str) -> dict:
    """成本归集：按 agent 分账，累加调用次数与 token。"""
    ledger = {k: list(v) for k, v in state["ledger"].items()}
    c, t = ledger.get(agent, [0, 0])
    ledger[agent] = [c + 1, t + len(ENC.encode(text))]
    return ledger


def supervisor(state: PState) -> dict:
    task = _next(state)
    if task is None:
        return {"logs": [f"[{state['session']}] 队列已空"], "stop_reason": "all_done"}
    if state["calls"] >= state["max_calls"]:
        return {"logs": [f"[{state['session']}] 预算耗尽 {state['calls']}/{state['max_calls']}"],
                "stop_reason": "budget"}
    fails = sum(1 for t in state["tasks"] if t["attempt"] > 0 and t["status"] == "pending")
    if fails and all(t["attempt"] > state["max_retries"] for t in state["tasks"]
                     if t["status"] == "pending" and t["attempt"] > 0):
        return {"logs": [f"[{state['session']}] 重试超限"], "stop_reason": "retry_limit"}
    return {"calls": state["calls"] + 1,
            "ledger": _bill(state, "supervisor", task["id"]),
            "logs": [f"[{state['session']}] 派发 {task['id']} -> {task['kind']}"]}


def make_worker(kind: str):
    def worker(state: PState) -> dict:
        task = _next(state)
        attempt = task["attempt"] + 1
        will_fail = attempt <= state["fail_plan"].get(task["id"], 0)
        tasks = [dict(t) for t in state["tasks"]]
        for t in tasks:
            if t["id"] == task["id"]:
                t["attempt"] = attempt
                t["status"] = "pending" if will_fail else "done"
        base = {"tasks": tasks, "calls": state["calls"] + 1,
                "ledger": _bill(state, kind, f"{task['id']} 第 {attempt} 次"),
                "logs": [f"[{state['session']}] {kind}: {task['id']}#{attempt} "
                         f"{'失败' if will_fail else '成功'}"]}
        if will_fail:
            return base
        return {**base, "results": [{"task": task["id"], "by": kind}]}
    return worker


def route(state: PState) -> str:
    if state["stop_reason"] in ("all_done", "budget", "retry_limit"):
        return state["stop_reason"]
    task = _next(state)
    return task["kind"] if task else "all_done"


def collect_dead(state: PState) -> dict:
    dead = [t for t in state["tasks"] if t["status"] == "pending" and t["attempt"] > state["max_retries"]]
    return {"dead_letters": [{"task": t["id"], "attempts": t["attempt"]} for t in dead],
            "logs": [f"[{state['session']}] 失败回收 {len(dead)} 条"]}


def pause_for_budget(state: PState) -> dict:
    """预算耗尽时挂起：等人（或调度器）追加预算后继续。"""
    decision = interrupt({"reason": "budget_exhausted", "session": state["session"],
                          "calls": state["calls"], "done": len(state["results"])})
    return {"max_calls": decision.get("max_calls", state["max_calls"]),
            "stop_reason": "",
            "logs": [f"[{state['session']}] 追加预算至 {decision.get('max_calls')}，继续"]}


def build():
    g = StateGraph(PState)
    g.add_node("supervisor", supervisor)
    g.add_node("analyze", make_worker("analyze"))
    g.add_node("write", make_worker("write"))
    g.add_node("all_done", lambda s: {"logs": [f"[{s['session']}] 收尾"]})
    g.add_node("budget", pause_for_budget)
    g.add_node("retry_limit", collect_dead)
    g.add_edge(START, "supervisor")
    g.add_conditional_edges("supervisor", route,
                            {"analyze": "analyze", "write": "write", "all_done": "all_done",
                             "budget": "budget", "retry_limit": "retry_limit"})
    g.add_edge("analyze", "supervisor")
    g.add_edge("write", "supervisor")
    g.add_edge("budget", "supervisor")
    g.add_edge("all_done", END)
    g.add_edge("retry_limit", END)
    return g.compile(checkpointer=MemorySaver())


def make_tasks(spec: list) -> list:
    return [{"id": i, "kind": k, "attempt": 0, "status": "pending"} for i, k in spec]


def start(app, session: str, spec: list, max_calls: int = 10, max_retries: int = 2,
          fail_plan: dict = None):
    cfg = {"configurable": {"thread_id": session}}
    return app.invoke({"session": session, "tasks": make_tasks(spec), "results": [], "logs": [],
                       "ledger": {}, "dead_letters": [], "calls": 0, "max_calls": max_calls,
                       "max_retries": max_retries, "fail_plan": fail_plan or {},
                       "stop_reason": ""}, cfg), cfg


if __name__ == "__main__":
    app = build()

    print("=== 场景 1：会话隔离 ===")
    a, cfg_a = start(app, "sess-A", [("T1", "analyze"), ("T2", "write")])
    b, cfg_b = start(app, "sess-B", [("T9", "write")])
    print(f"  A: 完成 {len(a['results'])}/2 终止={a['stop_reason']} 成本={a['ledger']}")
    print(f"  B: 完成 {len(b['results'])}/1 终止={b['stop_reason']} 成本={b['ledger']}")
    ids_a = {r["task"] for r in a["results"]}
    ids_b = {r["task"] for r in b["results"]}
    print(f"  结果无交集={not (ids_a & ids_b)} | A 快照任务 {len(a['tasks'])} 条, B 快照任务 {len(b['tasks'])} 条")

    print("\n=== 场景 2：失败回收（T2 永远失败）===")
    c, _ = start(app, "sess-C", [("T1", "analyze"), ("T2", "write")],
                 max_calls=12, max_retries=2, fail_plan={"T2": 99})
    for line in c["logs"]:
        print(f"  {line}")
    print(f"  终止={c['stop_reason']} 完成 {len(c['results'])}/2 死信={c['dead_letters']}")
    print(f"  成本分账={c['ledger']}")

    print("\n=== 场景 3：预算耗尽后断点续跑 ===")
    d, cfg_d = start(app, "sess-D", [("T1", "analyze"), ("T2", "write"), ("T3", "analyze")],
                     max_calls=3)
    print(f"  第一次: 终止={d['stop_reason']} 完成 {len(d['results'])}/3 已用调用={d['calls']}")
    d2 = app.invoke(Command(resume={"max_calls": 12}), cfg_d)
    print(f"  提额后续跑: 终止={d2['stop_reason']} 完成 {len(d2['results'])}/3 已用调用={d2['calls']}")
    print(f"  累计成本={d2['ledger']}")
```

## 实测：三个场景

```text
=== 场景 1：会话隔离 ===
  A: 完成 2/2 终止=all_done 成本={'supervisor': [2, 4], 'analyze': [1, 8], 'write': [1, 8]}
  B: 完成 1/1 终止=all_done 成本={'supervisor': [1, 2], 'write': [1, 8]}
  结果无交集=True | A 快照任务 2 条, B 快照任务 1 条

=== 场景 2：失败回收（T2 永远失败）===
  [sess-C] 派发 T1 -> analyze
  [sess-C] analyze: T1#1 成功
  [sess-C] 派发 T2 -> write
  [sess-C] write: T2#1 失败
  [sess-C] 派发 T2 -> write
  [sess-C] write: T2#2 失败
  [sess-C] 派发 T2 -> write
  [sess-C] write: T2#3 失败
  [sess-C] 重试超限
  [sess-C] 失败回收 1 条
  终止=retry_limit 完成 1/2 死信=[{'task': 'T2', 'attempts': 3}]
  成本分账={'supervisor': [4, 8], 'analyze': [1, 8], 'write': [3, 24]}

=== 场景 3：预算耗尽后断点续跑 ===
  第一次: 终止=budget 完成 2/3 已用调用=4
  提额后续跑: 终止=all_done 完成 3/3 已用调用=6
  累计成本={'supervisor': [3, 6], 'analyze': [2, 16], 'write': [1, 8]}
```

下面逐项拆解这四件事是怎么被验证的。

## 会话隔离：靠 thread_id，不靠命名约定

场景 1 里两个会话同时存在于同一个 checkpointer 上：

- A 拿到 2 个结果、B 拿到 1 个，**结果集无交集**
- 两个会话的 tasks 长度不同（2 条 vs 1 条），说明状态是各自独立的一份

机制很朴素：`config={"configurable": {"thread_id": "sess-A"}}` 让 checkpointer 按 thread 分桶，`invoke` 只读写当前桶。

反例是把状态存在实例属性或全局变量里：

```python
# 反模式（不可运行）
self.results = []        # 所有会话共享同一个列表
```

这种写法在单用户测试时完全正常，上线后第一个并发请求就会串台，而且症状很怪：用户 A 的报告里出现用户 B 的数据。

一条实用规则：**任何跨请求存活的东西，都必须是 thread-scoped 的**。包括状态、成本账本、死信队列、以及 MCP 会话。

## 成本归集：总账没用，要按 Agent 分账

场景 2 的分账结果：

| Agent | 调用次数 | token |
|---|---|---|
| supervisor | 4 | 8 |
| analyze | 1 | 8 |
| write | 3 | 24 |

三个信息点：

**第一，失败最贵的不是失败本身。** `write` 因为连挂三次，token 是 `analyze` 的 3 倍。如果只记总账，你只会看到"这个会话花了 40 token"，看不出是哪个 Agent 在烧钱。

**第二，supervisor 的开销被低估了。** 每次派发都算一次调用，4 次派发 = 4 次调用，占了总数的 44%。任务越多、粒度越细，这个比例越高——这也是第 28 篇说"任务拆太细反而更贵"的账单侧证据。

**第三，token 按真实 tokenizer 计数。** 这里用 `tiktoken` 的 `cl100k_base` 编码每段调用的输入文本，不是估算字符数。要做真实计费，把编码换成production模型对应的 tokenizer 即可。

成本归集的落点是"能不能按维度切"。至少要有三个维度：**会话（谁）、Agent（哪个角色）、任务（哪件事）**。缺任何一个，优化时都只能靠猜。

## 失败回收：死信队列 + 保留已完成

场景 2 的结果是 `retry_limit` 终止，但两件事同时成立：

- **死信有记录**：`[{'task': 'T2', 'attempts': 3}]`，不是一句"失败了"
- **已完成不丢**：`完成 1/2`，T1 的产出还在 `results` 里

死信队列的价值在**可运营**：运营同学能看到"哪个任务、试了几次、为什么失败"，然后决定人工补、改参数重跑、还是放弃。没有死信，失败就是黑洞。

另外要注意"三次数"的口径：`max_retries=2` 对应执行 3 次（1 次首发 + 2 次重派）。第 28 篇详细讲过这个 off-by-one，平台层尤其要在账单和日志里写清楚，否则对账时永远差一次。

## 断点续跑：interrupt 才是正解

场景 3 是这四件事里最容易做错的一个。

第一次运行，`max_calls=3`，跑到 `已用调用=4` 时预算耗尽：

```text
第一次: 终止=budget 完成 2/3 已用调用=4
```

此时通过 `interrupt()` 挂起，把"追加预算"这个决策交出去。外部补预算后续跑：

```python
app.invoke(Command(resume={"max_calls": 12}), cfg_d)
```

结果：

```text
提额后续跑: 终止=all_done 完成 3/3 已用调用=6
```

注意 `已用调用` 从 4 涨到 6，而不是从 0 重新开始——**续跑是接着花，不是重头花**。T1、T2 的产出也还在，没有重复执行。

### 我踩的坑：update_state 续跑不生效

第一版我用的是这个写法：

```python
# 错误示范（不可运行）：改了预算，但流程没有继续
app.update_state(cfg_d, {"max_calls": 12})
d2 = app.invoke(None, cfg_d)
```

实测输出是：

```text
第一次: 终止=budget 完成 2/3 已用调用=4
提额后续跑: 终止=budget 完成 2/3 已用调用=4
```

**什么都没发生。** 状态里的 `max_calls` 确实改成了 12，但流程没有继续跑。

原因：图已经走到 `END`，没有"下一个待执行节点"可续。`invoke(None, cfg)` 的语义是"从上次中断处继续"，而正常结束（到 END）不算中断。要想续跑，必须在图里留下一个**未完成的中断点**——这正是 `interrupt()` 的作用。

这个坑的教训很实用：**"暂停"和"结束"是两种不同的状态**。把"预算耗尽"设计成"结束"，就永远续不上；设计成 `interrupt`，才有续跑的可能。

## 与工具接入的衔接

平台层的第四块拼图是工具：Worker 实际干活时调的是 MCP Server 提供的工具（见 `/articles/mcp-client-server`）。

三层的关系是：

| 层 | 负责 |
|---|---|
| Worker | 决定调哪个工具、参数是什么 |
| MCP Client | 协议、超时、错误映射 |
| MCP Server | 真正的执行与鉴权 |

平台层要额外管两件事：**MCP 会话也是 thread-scoped 的**（不同会话不能共用同一个有状态的 Server 连接），以及**工具调用的成本要计入对应的 Agent 分账**，否则账单会漏掉最贵的那一部分。

## 部署与容量

三个必须显式设置的参数，缺一个就会在生产上出问题：

**第一，会话数上限。** `MemorySaver` 只适合开发；生产要换持久化 saver（如 Postgres），并限制单实例的活跃会话数，否则内存会随会话数线性增长。

**第二，单会话预算。** 本文用 `max_calls` 举例。真实系统应该同时限制调用次数、token、墙钟时间——三条中任意一条打满就挂起，交给人决定加不加。

**第三，挂起会话的存活期。** `interrupt` 挂起后，状态会一直留在 checkpointer 里。要有过期清理策略，否则挂起会话会慢慢把存储吃满。

还有一个容易漏的点：**续跑的幂等性**。如果 Worker 的任务带副作用（写库、发消息），续跑时不能重放已完成的任务。本文的实现靠 `status=done` 避免重跑，但真实的副作用还需要幂等键兜底——这与 `/articles/langgraph-checkpoint` 里"重放会重复触发副作用"是同一个问题。

## 常见坑

| 坑 | 后果 |
|---|---|
| 状态存在实例属性 | 并发会话互相串台 |
| 只记总成本 | 无法定位是哪个 Agent 在烧钱 |
| 预算耗尽当"结束"处理 | 永远续不上，只能重跑 |
| 死信只记失败不记次数 | 无法判断该重试还是该放弃 |
| 挂起会话不清理 | 存储缓慢增长直至告警 |
| 文件命名为 `platform.py` | 遮蔽标准库，`langgraph` 导入直接崩 |

## 自测与实践

**自测题**

1. 为什么"预算耗尽"必须设计成 `interrupt` 而不是 `return END`？请用本文两次实测的差异说明。
2. 场景 2 里 `write` 的 token 是 `analyze` 的 3 倍，如果只看总账会漏掉什么信息？
3. 会话隔离靠的是 `thread_id` 还是代码里的 `if session == ...` 判断？为什么？
4. 续跑时如果某个 Worker 的任务已经产生了副作用（比如发了通知），你怎么保证不重复发？

**实践任务**

1. 把 `MemorySaver` 换成 SQLite saver，重启进程后用同一个 `thread_id` 继续场景 3，验证跨进程续跑。
2. 给 `ledger` 增加"每次调用的时间戳与耗时"，输出一张按 Agent 聚合的耗时表，找出最慢的角色。
3. 把 `max_calls` 扩展成"三预算"（调用数 / token / 墙钟时间），任意一条打满就 `interrupt`，并在 resume 时分别支持追加不同类型。
4. 让一个 Worker 通过 MCP 工具执行任务（复用第 26 篇的 `server.py`），把工具调用成本计入该 Worker 的分账，观察账单结构变化。

到这里，P2 阶段的 10 篇全部完成：从 Checkpoint、工作流、反思、框架对比，到 MCP 的协议与实现，再到多 Agent 的判据、调度、通信与平台集成。下一阶段进入企业级：安全、可靠性、可观测性与最终的整体架构。
