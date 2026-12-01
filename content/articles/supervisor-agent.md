---
title: "Supervisor Agent：中央调度的多 Agent 编排"
slug: supervisor-agent
summary: "Supervisor 是「谁来决定下一步」的答案：一个中央节点负责分发、收集、裁决，Worker 只干活不决策。用 LangGraph 实现并用四个场景实跑验证分发、重派、收尾与中止，还附一个我自己写出来的真实 bug——重派逻辑写了但没生效。"
difficulty: advanced
read_time: 16
tags: ["agent"]
published: true
---

## 学习目标

读完本文并完成实践任务后，你应该能够：

1. 说清 Supervisor 的职责边界：它只做**分发、收集、裁决**，不干活。
2. 用 LangGraph 实现一个可运行的 Supervisor，覆盖正常分发、失败重派、重试超限、空队列四种场景。
3. 写出可靠的失败重派逻辑，并避开"标了失败却不再派发"这类静默故障。
4. 说清 Supervisor（中央调度）与 handoff（对等移交）的本质差别，以及什么时候根本不需要 Supervisor。
5. 给 Supervisor 加上三到四条终止条件，防止无界循环。

## 前置知识

需要先读过：

- `/articles/multi-agent-explained`：多 Agent 的质量与成本判据（本文默认你已经知道"拆角色不等于更好"）
- `/articles/agent-planning`：任务拆解与依赖
- `/articles/langgraph-explained`：State / Node / Conditional Edge

## Supervisor 是什么

第 27 篇说过：多 Agent 真正需要解决的是**组织问题**——谁决定下一步、谁负责汇总、失败了谁重派。Supervisor 就是这三件事的载体。

它的结构非常固定：

```text
              ┌─────────────┐
              │ Supervisor  │◀──────────┐
              │ 只决策不干活 │           │
              └──────┬──────┘           │
        ┌────────────┼────────────┐     │
        ▼            ▼            ▼     │
   ┌─────────┐ ┌─────────┐  ┌────────┐  │
   │ analyst │ │ writer  │  │ 收尾/   │ │
   │  worker │ │ worker  │  │ 中止    │ │
   └────┬────┘ └────┬────┘  └────────┘  │
        └───────────┴───────────────────┘
              （执行完都回到 Supervisor）
```

三个必须分清的角色边界：

| 角色 | 职责 | 不该做 |
|---|---|---|
| Supervisor | 选任务、派发、计数、裁决 | 亲自动手产出内容 |
| Worker | 只干被派的那件事 | 决定接下来做什么 |
| Finalize/Abort | 收尾汇总或交人工 | 继续改任务队列 |

第二条边界最容易破。一旦某个 Worker 开始"顺便决定下一步"，Supervisor 就失去控制权，失败重派也没法做了——因为没人知道任务到底走到哪了。

## 和 handoff 的区别

同样是多 Agent 协作，两种控制权的分配方向相反：

| 模式 | 控制权 |
|---|---|
| Supervisor | 集中在中央，Worker 无决策权 |
| handoff | 移交给下一个 Agent，控制权跟着走 |

`/articles/agent-framework-comparison` 里实测过 OpenAI Agents SDK 的 `Handoff` 原语——那是标准的对等移交：A 把对话交给 B，之后由 B 决定。

两者没有优劣，只有适用场景：

- **流程固定、要审计、要重试** → Supervisor，因为所有决策都在一处，能记日志、能重派。
- **对话式、角色切换自然** → handoff，因为不需要一个"总调度"来回跑。

本文实现的是前者，因为它更接近企业环境里的真实需求：任务可追溯、失败可重派、中止时有部分结果可用。

## 四条终止条件

Supervisor 的循环比普通 Agent Loop 更危险，因为每轮可能派发不同任务，很容易无限转下去。至少要有四条出口：

| 终止条件 | 触发时机 |
|---|---|
| 任务全部完成 | 队列无 pending |
| 重试超限 | 某任务累计失败超过上限 |
| 全局预算耗尽 | 派发总次数或 token 超限 |
| 人工中止 | 外部信号（审批拒绝、取消） |

本文实现前两条，第三、四条留作实践任务。**只实现"任务全部完成"这一条是最常见的漏洞**：只要有一个任务永远失败，循环就永远不停。

## 完整实现

下面是可运行的完整代码：LangGraph 图 + 三个 Worker + 四个场景。

```python
"""Supervisor 编排：中央调度把任务分发给 Worker，失败重派，三种终止.

场景：
  A. 全部成功
  B. 某任务失败一次 -> 重派后成功
  C. 某任务连续失败 -> 触发重试上限中止
  D. 队列为空 -> 直接收尾
验证环境: Python 3.12.2, langgraph 1.2.24
"""
from typing import Annotated, TypedDict
from operator import add

from langgraph.graph import END, START, StateGraph

WORKERS = {"analyze": "analyst", "write": "writer"}


class SupState(TypedDict):
    tasks: list               # [{id, kind, attempt, status}]
    results: Annotated[list, add]
    logs: Annotated[list, add]
    retries: int
    max_retries: int
    fail_plan: dict           # {task_id: 连续失败次数}
    stop_reason: str


def _next_task(state: SupState):
    for t in state["tasks"]:
        if t["status"] == "pending":
            return t
    return None


def supervisor(state: SupState) -> dict:
    """中央调度：只做决策，不干活。"""
    task = _next_task(state)
    if task is None:
        return {"logs": ["supervisor: 队列已空，准备收尾"], "stop_reason": "all_done"}
    if state["retries"] > state["max_retries"]:
        return {"logs": [f"supervisor: 累计失败 {state['retries']} 次，已达最大重派次数 "
                         f"{state['max_retries']}，停止重派"],
                "stop_reason": "retry_limit"}
    return {"logs": [f"supervisor: 派发 {task['id']}({task['kind']}) -> {WORKERS[task['kind']]}"]}


def make_worker(kind: str):
    def worker(state: SupState) -> dict:
        task = _next_task(state)
        attempt = task["attempt"] + 1
        will_fail = attempt <= state["fail_plan"].get(task["id"], 0)
        tasks = [dict(t) for t in state["tasks"]]
        for t in tasks:
            if t["id"] == task["id"]:
                t["attempt"] = attempt
                t["status"] = "pending" if will_fail else "done"   # 失败退回队列，等待重派
        logs = [f"{WORKERS[kind]}: {task['id']} 第 {attempt} 次 -> {'失败' if will_fail else '成功'}"]
        if will_fail:
            return {"tasks": tasks, "logs": logs, "retries": state["retries"] + 1}
        return {"tasks": tasks, "logs": logs,
                "results": [{"task": task["id"], "output": f"{task['id']} 的产出"}]}
    return worker


def route(state: SupState) -> str:
    if state["stop_reason"] == "all_done":
        return "finalize"
    if state["stop_reason"] == "retry_limit":
        return "abort"
    task = _next_task(state)
    return task["kind"] if task else "finalize"


def build():
    g = StateGraph(SupState)
    g.add_node("supervisor", supervisor)
    g.add_node("analyze", make_worker("analyze"))
    g.add_node("write", make_worker("write"))
    g.add_node("finalize", lambda s: {"logs": ["finalize: 汇总产出"]})
    g.add_node("abort", lambda s: {"logs": ["abort: 交人工处理，保留已完成结果"]})

    g.add_edge(START, "supervisor")
    g.add_conditional_edges("supervisor", route,
                            {"analyze": "analyze", "write": "write",
                             "finalize": "finalize", "abort": "abort"})
    g.add_edge("analyze", "supervisor")
    g.add_edge("write", "supervisor")
    g.add_edge("finalize", END)
    g.add_edge("abort", END)
    return g.compile()


def run(name: str, tasks: list, fail_plan: dict, max_retries: int = 2) -> None:
    out = build().invoke({
        "tasks": [dict(t) for t in tasks], "results": [], "logs": [],
        "retries": 0, "max_retries": max_retries, "fail_plan": fail_plan, "stop_reason": "",
    })
    print(f"\n=== 场景 {name} ===")
    for line in out["logs"]:
        print(f"  {line}")
    print(f"  终止原因={out['stop_reason']} 完成 {len(out['results'])}/{len(tasks)} "
          f"失败次数={out['retries']}")


if __name__ == "__main__":
    base = [{"id": "T1", "kind": "analyze", "attempt": 0, "status": "pending"},
            {"id": "T2", "kind": "write", "attempt": 0, "status": "pending"},
            {"id": "T3", "kind": "analyze", "attempt": 0, "status": "pending"}]

    run("A 全部成功", base, {})
    run("B 重派后成功", base, {"T2": 1})
    run("C 重试超限", base, {"T2": 5})
    run("D 队列为空", [], {})
```

几个设计点值得说明：

**第一，Worker 用工厂函数生成。** `make_worker("analyze")` 和 `make_worker("write")` 共享同一套执行与重派逻辑，只有 `kind` 不同。加第 5 个 Worker 不需要改任何调度代码。

**第二，`status` 只有两个值：`pending` 和 `done`。** 没有 `failed`——失败的任务**退回 `pending`**，这才是"重派"能发生的唯一前提。这个细节下面会展开，因为我第一版就是在这里写错的。

**第三，Supervisor 每次都从队列里重新取任务。** 它不记住"上一次派给了谁"，全部状态都在 `tasks` 里。这让整个流程无状态、可重放，也才接得上 `/articles/langgraph-checkpoint` 的恢复能力。

**第四，`logs` 用 `add` reducer 累加。** 如果直接返回一个新的 logs 列表，每轮都会覆盖上一轮，最后只剩一行——这是多节点图里最常见的状态丢失问题。

## 四个场景的实测输出

```text
=== 场景 A 全部成功 ===
  supervisor: 派发 T1(analyze) -> analyst
  analyst: T1 第 1 次 -> 成功
  supervisor: 派发 T2(write) -> writer
  writer: T2 第 1 次 -> 成功
  supervisor: 派发 T3(analyze) -> analyst
  analyst: T3 第 1 次 -> 成功
  supervisor: 队列已空，准备收尾
  finalize: 汇总产出
  终止原因=all_done 完成 3/3 失败次数=0

=== 场景 B 重派后成功 ===
  supervisor: 派发 T1(analyze) -> analyst
  analyst: T1 第 1 次 -> 成功
  supervisor: 派发 T2(write) -> writer
  writer: T2 第 1 次 -> 失败
  supervisor: 派发 T2(write) -> writer
  writer: T2 第 2 次 -> 成功
  supervisor: 派发 T3(analyze) -> analyst
  analyst: T3 第 1 次 -> 成功
  supervisor: 队列已空，准备收尾
  finalize: 汇总产出
  终止原因=all_done 完成 3/3 失败次数=1

=== 场景 C 重试超限 ===
  supervisor: 派发 T1(analyze) -> analyst
  analyst: T1 第 1 次 -> 成功
  supervisor: 派发 T2(write) -> writer
  writer: T2 第 1 次 -> 失败
  supervisor: 派发 T2(write) -> writer
  writer: T2 第 2 次 -> 失败
  supervisor: 派发 T2(write) -> writer
  writer: T2 第 3 次 -> 失败
  supervisor: 累计失败 3 次，已达最大重派次数 2，停止重派
  abort: 交人工处理，保留已完成结果
  终止原因=retry_limit 完成 1/3 失败次数=3

=== 场景 D 队列为空 ===
  supervisor: 队列已空，准备收尾
  finalize: 汇总产出
  终止原因=all_done 完成 0/0 失败次数=0
```

三个细节值得盯住：

**场景 B 里 T2 重派后并没有打乱顺序。** 它失败后立刻被重新派发，做完了才轮到 T3。这是因为 `_next_task` 按队列顺序取第一个 pending——**重派是"就地重试"，不是"排到队尾"**。两者语义不同：就地重试能保证同一任务尽早收敛，排到队尾会拉长整体时延，但能避免"一个坏任务堵住所有人"。

**场景 C 里 T2 一共执行了 3 次。** `max_retries=2` 指的是**最多重派 2 次**，加上首次尝试就是 3 次执行。这个 off-by-one 是重试逻辑最常见的错误，一定要在日志里把"执行次数"和"重派次数"分开打，否则排障时会一直算错。

**场景 C 的中止保留了已完成结果（1/3）。** 中止不等于丢弃——`abort` 节点只写日志，不动 `results`。这样人工接手时能看到 T1 的产出，不用从头再来。

## 我写出来的那个真实 bug

第一版 `make_worker` 里，失败的任务被标成了 `"failed"`：

```python
t["status"] = "failed" if will_fail else "done"
```

而 `_next_task` 只找 `status == "pending"` 的任务。结果：任务失败后被标记为 `failed`，**再也不会有任何节点取到它**，于是 Supervisor 直接宣布"队列已空"，走 `finalize` 收尾。

实测表现是这样的：

```text
  终止原因=all_done 完成 2/3 失败次数=1
```

注意它**没有报错**。终止原因是"全部完成"，只是完成数少了一个。如果没有 `完成 2/3` 这个计数，你会以为一切正常——这是最危险的一类故障：**流程跑完了、日志很干净、结果少一块**。

两条防线：

**第一，收尾前必须校验。** `finalize` 不能只写一句"汇总产出"，应该断言"已完成数 == 任务总数"，不等就转 abort 或告警。

**第二，状态机只保留必要状态。** 失败不是一种"终止状态"，而是"回到待办"。把 `failed` 从状态里删掉，这个 bug 在类型层面就不成立了。

## 分发策略与失败重派

分发逻辑决定了 Supervisor 的智能程度，常见三档：

| 策略 | 依据 |
|---|---|
| 按类型路由 | 任务自带 kind，静态映射到 worker |
| 按负载路由 | 选当前排队最少的 worker |
| 按能力路由 | 由模型判断"谁最合适" |

本文用的是第一档。它在任务类型固定时最可靠——**没有模型参与，就没有不确定性**。第三档看起来最智能，但代价是每次分发多一次模型调用，而且分错了很难察觉（因为决策本身不可解释）。

失败重派也要分档，别一律"重试"：

| 失败类型 | 正确动作 |
|---|---|
| 瞬时故障（超时、限流） | 原地重试，带退避 |
| 能力不足（输出不合格） | 换 worker 或降级，别死磕 |
| 输入错误（任务本身矛盾） | 直接中止，重试只会重复失败 |

把三类混在一起"统一重试 3 次"，是成本失控的主要来源：第三类失败重试一万次也不会成功。

## 什么时候不需要 Supervisor

Supervisor 会带来一个中央节点，也就带来三个成本：每次分发一跳、单点风险、状态集中。

下面这些情况，用普通 Workflow 就够了：

- **流程固定**：A→B→C 永远这个顺序，直接连边，不需要"决策者"。
- **只有两三个 Worker 且无重派需求**：并行 + 汇总即可（第 27 篇实测过，汇总节点才是质量的关键）。
- **任务类型单一**：一个 Worker 能全包，Supervisor 只是多一跳。

判断标准可以压成一句：**需要"根据中间结果决定下一步派给谁"才上 Supervisor，否则就是多余的间接层。**

## Supervisor 特有的风险

**第一，单点故障。** Supervisor 挂了整个流程停摆。生产上要么把它的状态全部外置（可恢复），要么让它本身无状态、只读队列。

**第二，循环推诿。** A 失败派给 B，B 失败派回 A，两个 Worker 互相甩锅，日志看起来一直在干活，实际没有任何进展。防线是"全局派发次数上限"，不只是单任务重试上限。

**第三，状态漂移。** Worker 直接改共享状态（而不是只返回自己的产出），会导致 Supervisor 的队列视图失真。本文的实现里 Worker 只能改 `tasks` 里自己那条记录，其余一律只追加。

**第四，成本放大。** 每个任务至少一跳 Supervisor，加上重派与汇总，实际调用数可能是任务数的 2～3 倍。做容量规划时要按这个倍数算。

## 常见坑

| 坑 | 后果 |
|---|---|
| 失败任务标记为终止状态 | 静默漏任务，收尾却报"全部完成" |
| 收尾不校验完成数 | 少产出也当成功 |
| 只设单任务重试上限 | 多任务互相甩锅时仍会无限循环 |
| Worker 直接改共享状态 | 队列视图失真，重派错乱 |

## 自测与实践

**自测题**

1. 为什么失败任务必须退回 `pending` 而不是标记为 `failed`？请结合本文那个"完成 2/3 却报 all_done"的 bug 说明。
2. `max_retries=2` 时，一个永远失败的任务会被执行几次？为什么要在日志里区分"执行次数"和"重派次数"？
3. Supervisor 与 handoff 的控制权方向有何不同？各举一个适合的业务场景。
4. 如果两个 Worker 互相重派同一任务，哪条终止条件能兜住？只设单任务上限为什么不够？

**实践任务**

1. 给 `finalize` 加断言：`len(results) != len(tasks)` 时转入 `abort`，并构造场景 C 验证它确实会触发。
2. 加第三条终止条件"全局派发次数上限"（比如最多 8 次派发），构造一个 A/B 互相甩锅的场景让它在第 8 次停下。
3. 把"按类型路由"改成"按负载路由"（选当前 pending 数最少的 worker），观察场景 B 的派发顺序变化。
4. 给 Supervisor 加上 `MemorySaver`，在场景 C 中止后从 checkpoint 恢复，看能否继续处理未完成任务——这直接把第 21 篇的恢复能力用在了多 Agent 上。

到这里，Supervisor 解决了"谁来决定下一步"。但 Worker 之间怎么交换信息、谁持有真相、冲突怎么裁决，是另一个问题——下一篇讲多 Agent 通信。
