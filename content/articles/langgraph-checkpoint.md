---
title: "LangGraph Checkpoint 实战：构建一个可恢复的 Agent 工作流"
slug: langgraph-checkpoint
summary: "Agent 跑到一半进程挂了、或者卡在人工审批上，第二天还能接着跑吗？本文用 SqliteSaver 把 LangGraph 的 Checkpoint 真正落盘，用多个独立进程验证中断恢复、异常重试和重放语义，并证明框架快照不等于业务状态。"
difficulty: advanced
read_time: 20
tags: ["agent", "mlops"]
published: true
---

## 学习目标

读完本文并完成实践任务后，你应该能够：

1. 说清 Checkpoint 保存的到底是什么——不是"日志"，而是每个 super-step 结束时的完整 State 快照和下一步待执行节点。
2. 用 `SqliteSaver` 把 Checkpoint 落盘，并用**两个独立进程**验证"进程重启后继续跑"这件事真的成立。
3. 正确使用 `interrupt()` + `Command(resume=...)` 实现人工审批，并解释为什么**恢复时节点会从头重跑**——这是最容易写出重复扣款的坑。
4. 区分**框架 Checkpoint** 和**业务状态存储**，用实测数据说明"恢复到第 3 步"根本不等于"这笔钱没付过"。
5. 给一套可上生产的清单：Thread 清理、幂等键、并发写、失败节点重试策略。

## 前置知识

需要先读过：

- `/articles/langgraph-explained`：State、Node、Edge、Conditional Edge、Checkpointer 的核心概念
- `/articles/agent-memory`：短期记忆、长期记忆和工作记忆的边界
- `/articles/agent-loop`：手写 Agent Loop 的结构，方便对比"恢复"为什么在手写版里特别难

本文是 `/articles/langgraph-explained` 的工程续篇：上一篇讲图怎么跑，这一篇讲**跑挂之后怎么接着跑**。

## 为什么"能恢复"是 Agent 工程的分水岭

手写 Agent Loop 时，恢复能力几乎是零。你的状态就是内存里的 `messages: list[dict]`，进程一退出全部蒸发。想恢复，只有三条路：

| 做法 | 代价 | 真实可用性 |
|---|---|---|
| 把 messages 序列化存库，下次载入 | 只能恢复到"消息级"，中间状态全丢 | 勉强能用 |
| 定期 dump 整个对象 | 不知道 dump 那一刻正在执行哪个节点 | 恢复后容易重复执行 |
| 从第一步重跑 | 工具副作用全部重放一遍 | 生产事故制造机 |

问题不在"存不下来"，而在于**你不知道该存什么**。一个 Agent 跑到第 7 步挂掉，要准确回答三个问题才能真正续跑：

1. 此刻的 State 是什么（不只是 messages，还有步数、审批结论、工具中间结果）？
2. 下一步该执行哪个节点（图上哪个入口）？
3. 已经完成过的节点，哪些**不能**再执行一次？

LangGraph 的 Checkpointer 把这三件事一次性解决了：**每个 super-step 结束后自动写一份快照**，快照里既有完整的 State 值，也有"下一步去哪"。恢复时给一个 `thread_id`，框架自己把 State 和下一步找回来。

但请记住这一篇最重要的一句话，后面会用实测数据证明它：

> **Checkpoint 是"执行快照"，不是"业务真相"。它能告诉你流程走到哪了，但不能保证外部世界的副作用已经发生或没发生。**

## 工作流设计：一个必须人工审批的报销 Agent

抽象的 checkpoint 讲了没感觉，我们用一个**必须有人点头才能付钱**的报销审批流程来承载所有实验。这个流程天然具备三件好事：有外部副作用（付款）、有长时间等待（人工审批）、有失败可能（支付网关超时）。

图结构如下：

```text
            ┌──────────┐   ┌────────┐   ┌──────────────┐
            │ validate │──▶│ draft  │──▶│  approval    │
            └──────────┘   └────────┘   │  (interrupt) │
                                        └──────┬───────┘
                                               │ 人工决定 yes/no
                                        ┌──────▼───────┐
                                        │   execute    │
                                        │ 调用支付网关  │
                                        └──────┬───────┘
                                        ┌──────▼───────┐
                                        │    report    │
                                        └──────────────┘
```

设计上有四个刻意的取舍，都值得解释：

**第一个取舍：审批必须是独立节点，不能塞在 execute 里。**

如果写成"execute 节点内先 `interrupt()` 问一句、拿到 yes 再付款"，那么：中断发生时该节点被记为未完成，恢复时节点**从函数开头重跑**，`interrupt()` 之前的所有代码会再执行一遍。付款这种副作用放在同一节点里，非常容易重复扣款。

**第二个取舍：State 里只放业务主键，不放业务对象。**

`payment_id` 进 State，付款记录本身留在业务库。State 会被反复序列化进 Checkpoint（每一步一份），塞大对象会让快照迅速膨胀。

**第三个取舍：节点不做"补偿"，只做"幂等"。**

Checkpoint 回滚不会撤销已发生的付款。所以 `execute` 节点必须靠幂等键（这里是 `pay-{金额}`）保证重复执行不出错，而不是靠"恢复时记得跳过"。

**第四个取舍：图是线性的，没有 Conditional Edge。**

本文要验证的是恢复语义，不是分支。分支、并行、循环属于工作流设计范畴，本文只在最后一节留了延伸方向。

## State Schema：什么该进 State，什么不该

State 是 TypedDict，每个 Node 返回**增量**，由框架负责合并。这份项目的 State 只有 5 个字段：

```python
# State 定义片段（不可运行，完整项目见后文）
class ExpenseState(TypedDict):
    request: dict                      # 报销申请（金额、事由）
    steps: Annotated[list, add]        # 执行轨迹，append 语义
    total: int                         # 校验后的金额
    approved: bool                     # 人工审批结论
    payment_id: str                    # 业务写入后回填
```

`Annotated[list, add]` 是 reducer：Node 返回 `{"steps": ["做了什么"]}` 时，框架把这个列表**追加**到旧列表，而不是覆盖。这带来一个直接好处——`steps` 天然变成一条可读的执行轨迹，`get_state_history()` 时还能用它的长度粗判"跑到第几步"。

字段取舍的判断标准只有一条：**这个值能不能从别处重新算出来？**

| 类型 | 例子 | 是否进 State |
|---|---|---|
| 流程判断必需 | `total`、`approved` | 进——每个后续节点都要用 |
| 业务外部数据 | 付款流水、发票影像 | 不进——用 ID 引用 |
| 可重新计算的 | 根据 request 能推出来的 memo | 不进——省快照体积 |

如果 State 里开始出现"订单完整对象""PDF 二进制""整个文档原始内容"，就该停下来反思：这些东西一旦写进 Checkpoint，每一步快照都要重复存一遍，SQLite 文件会以肉眼可见的速度增长。

## Checkpoint 里到底存了什么

先说结论：**每个 super-step 一行记录**，一次 `invoke` 产生多行，中断也会产生一行。恢复时框架按 `thread_id` 找到最新一行，读回 `channel_values`（即 State 各字段的值）和待执行节点。

把本项目跑完一轮后，直接查 SQLite 的物理结构最直观：

```text
checkpoints 表字段:
  thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, type, checkpoint, metadata
writes 表字段:
  thread_id, checkpoint_ns, checkpoint_id, task_id, task_path, idx, channel, type, value
```

两张表各司其职：`checkpoints` 存快照本身，`writes` 存 super-step 内部各节点产生的写入（并行节点部分成功时就是靠它兜底的）。

`metadata` 里的 `source` 字段很有信息量，它标明了这一行快照的来历：

| source | 含义 |
|---|---|
| `input` | 用户输入进入图的起点 |
| `loop` | 正常 super-step 结束 |
| `fork` | 从历史快照重放产生的分支 |

`parent_checkpoint_id` 把快照串成一条链，链头是 `input`。这也是 `get_state_history()` 能按时间回放、按 `checkpoint_id` 跳回任意一步的底层原因。实测一个跑完 5 步的 thread，历史快照是这样的：

```text
[history] thread=expense-001
   checkpoint=..e955ee next=()            steps=5
   checkpoint=..a20e09 next=('report',)   steps=4
   checkpoint=..2f1455 next=('execute',)  steps=3
   checkpoint=..dee147 next=('approval',) steps=2
   checkpoint=..b12d1b next=('draft',)    steps=1
   checkpoint=..b96650 next=('validate',) steps=0
   checkpoint=..821e41 next=('__start__',) steps=0
```

注意 `next` 这一列：它记录的是"这份快照之后还要执行哪些节点"。**恢复的全部秘密就在这个字段**——拿到 `next=('execute',)` 的快照，框架就知道该从 `execute` 接着跑，而不是从头再来。

## 持久化：MemorySaver、SqliteSaver、PostgresSaver

`compile(checkpointer=...)` 决定了快照往哪写。三种常见选择：

| Checkpointer | 存活范围 | 适用场景 |
|---|---|---|
| `MemorySaver` | 单个进程内存 | 单元测试、Demo |
| `SqliteSaver` | 单个文件，跨进程 | 本地开发、单机部署、桌面应用 |
| `PostgresSaver` | 数据库，跨进程跨机器 | 多副本生产部署 |

`MemorySaver` 的问题不是"重启会丢"这么抽象，而是**它连进程都跨不过去**。下面这段脚本故意用同一个 `thread_id`，在两个独立进程里分别启动和查询：

```python
"""对照实验：MemorySaver 只活在进程内存里，新进程恢复会拿到空状态。

用法（两个独立进程）:
  python memory_check.py start
  python memory_check.py status
验证环境: Python 3.12.2, langgraph 1.2.24
"""
import os
import sys
from typing import TypedDict

from langgraph.checkpoint.memory import MemorySaver
from langgraph.graph import END, StateGraph
from langgraph.types import interrupt

THREAD = {"configurable": {"thread_id": "memory-demo"}}


class S(TypedDict):
    amount: int
    approved: bool


def ask(state: S) -> dict:
    decision = interrupt(f"是否批准 {state['amount']} 元？")
    return {"approved": decision == "yes"}


def build():
    g = StateGraph(S)
    g.add_node("ask", ask)
    g.set_entry_point("ask")
    g.add_edge("ask", END)
    # 每次 build 都是一块全新的内存，进程退出即丢失
    return g.compile(checkpointer=MemorySaver())


def main() -> None:
    app = build()
    cmd = sys.argv[1]
    if cmd == "start":
        out = app.invoke({"amount": 99, "approved": False}, THREAD)
        print(f"[start] pid={os.getpid()} 中断: {out['__interrupt__'][0].value}")
    elif cmd == "status":
        snap = app.get_state(THREAD)
        print(f"[status] pid={os.getpid()} thread=memory-demo")
        print(f"   next = {snap.next}")
        print(f"   values = {snap.values}")
        print(f"   历史快照数 = {len(list(app.get_state_history(THREAD)))}")


if __name__ == "__main__":
    main()
```

两次独立执行的实测输出：

```text
=== memory start (pid 1) ===
[start] pid=32832 中断: 是否批准 99 元？

=== memory status (pid 2) ===
[status] pid=41424 thread=memory-demo
   next = ()
   values = {}
   历史快照数 = 0
```

同一个 `thread_id`，第二个进程读到的是空字典和 0 条历史。这就是"内存 Checkpoint 不可用于生产"的实证——不是理论风险，是必然结果。

换成 `SqliteSaver` 只需要改两行：

```python
# 换持久化后端的差异（片段，不可单独运行）
import sqlite3
from langgraph.checkpoint.sqlite import SqliteSaver

conn = sqlite3.connect(STATE_DB, check_same_thread=False)  # 文件型存储
app = graph.compile(checkpointer=SqliteSaver(conn))        # 其余代码完全不变
```

`check_same_thread=False` 是必须的：LangGraph 可能在非创建线程里读写连接。代价是同一连接上的并发安全由 SQLite 自己保证，多线程高并发场景应换成 `PostgresSaver`。

生产用 Postgres 的写法（本文未做运行验证，仅给出配置形状）：

```python
# 生产配置片段（不可运行：需要 Postgres 实例与 langgraph-checkpoint-postgres）
from langgraph.checkpoint.postgres import PostgresSaver

with PostgresSaver.from_conn_string("postgresql://user:pwd@host:5432/agent") as saver:
    saver.setup()                                        # 建表，首次部署执行一次
    app = graph.compile(checkpointer=saver)
```

关键点是 `setup()` 必须显式调用，SqliteSaver 建表是自动的，Postgres 不是。

## Thread：恢复的身份标识

`thread_id` 是恢复的唯一凭据。它不是"会话编号"这么随便的东西，语义上等价于**一段业务流程的主键**：

- 同一个 `thread_id` → 读同一串快照链，能继续、能回放、能分支
- 不同 `thread_id` → 完全隔离，互不可见

实测跑两个 thread，第二个完全不受第一个影响：

```text
=== start expense-002 ===
[start] 进程 pid=41056 返回 __interrupt__:
   提问: {'question': '是否批准 1280 元报销？', 'memo': '差旅费'}
[start] 业务库: payments=0 行, payment_attempts=2 次
```

`payment_attempts=2` 是前面 thread 留下的业务数据，但 `payments=0`——业务库里没有属于 `expense-002` 的付款记录，说明 State 层面的隔离是干净的。

三个容易踩的边界：

**第一，别用随机的 `thread_id` 做一次性任务又要恢复。** `thread_id` 得能被外部系统（前端、工单、审批单）稳定引用。用 `uuid4()` 生成后不落库，等于自断恢复路径。

**第二，同一 `thread_id` 并发 `invoke` 会互相踩。** 两个请求同时往一个 thread 推进，快照链会变成两条并行分支，后写的覆盖语义取决于后端实现。要并发就在业务层加锁或串行化队列。

**第三，`thread_id` 是租户隔离的唯一屏障。** 多租户系统里 `thread_id` 必须带租户维度且服务端校验归属，否则换个 ID 就能读别人的流程状态——这一条在多 Agent 平台的权限设计里同样成立。

## 中断与恢复：interrupt 的真实语义

`interrupt()` 不是"暂停一下"，它的实现是**抛出一个特殊控制流把当前节点中断掉**，并把要问的内容记进快照。`invoke` 会正常返回，返回值的 `__interrupt__` 里带着提问内容：

```text
[start] 进程 pid=34228 返回 __interrupt__:
   提问: {'question': '是否批准 1280 元报销？', 'memo': '差旅费'}
```

此时进程**已经退出了**（这是命令行脚本，`main()` 返回就结束）。换一个新进程，只给同一个 `thread_id`，就能把状态读回来：

```text
[status] pid=41388 thread=expense-001
   下一个待执行节点 next = ('approval',)
   已确认金额 total = 1280
   执行轨迹 steps = ['validate: 金额 1280 元合法', 'draft: 生成付款单 报销-差旅费']
   业务库 = payments=0 行, payment_attempts=0 次
```

`next=('approval',)` 说明框架记得"这个 thread 卡在审批节点"。给一个决定就能续跑：`app.invoke(Command(resume="yes"), cfg)`。

这里藏着本文最需要警惕的语义：**恢复不是"从 interrupt 那行继续"，而是"节点从头重跑一遍"**，只是这次 `interrupt()` 会直接返回你传入的 resume 值。下面这段脚本用文件追加把执行次数写下来，实测结果非常清楚：

```python
"""验证：恢复时 interrupt 所在节点会从函数开头重跑。

验证环境: Python 3.12.2, langgraph 1.2.24
"""
import os
import sqlite3
from typing import TypedDict

from langgraph.checkpoint.sqlite import SqliteSaver
from langgraph.graph import END, StateGraph
from langgraph.types import Command, interrupt

LOG, DB = "side_effect.log", "reenter.sqlite"
for path in (LOG, DB):
    if os.path.exists(path):
        os.remove(path)


class S(TypedDict):
    answer: str


def ask(state: S) -> dict:
    with open(LOG, "a", encoding="utf-8") as f:
        f.write("进入节点\n")            # ← interrupt 之前的副作用
    decision = interrupt("批准？")
    return {"answer": decision}


g = StateGraph(S)
g.add_node("ask", ask)
g.set_entry_point("ask")
g.add_edge("ask", END)

conn = sqlite3.connect(DB, check_same_thread=False)
app = g.compile(checkpointer=SqliteSaver(conn))
cfg = {"configurable": {"thread_id": "reenter"}}

app.invoke({"answer": ""}, cfg)            # 第一次：进入节点 → 中断
app.invoke(Command(resume="yes"), cfg)     # 恢复：节点重跑 → interrupt 直接返回 yes
print("节点内 interrupt 之前的代码执行次数 =",
      open(LOG, encoding="utf-8").read().count("进入节点"))
conn.close()
```

输出：

```text
节点内 interrupt 之前的代码执行次数 = 2
```

所以直接后果是：**`interrupt()` 之前不能有副作用**。发邮件、扣库存、写审计日志、调支付接口，全部要放到 interrupt 之后，或者放进独立的、幂等的节点。

## 异常恢复：失败的那一步从哪重跑

节点抛异常时，`invoke` 直接把异常抛给调用方，进程可以选择挂掉。关键问题是：**下次还能不能接着跑，从哪跑？**

实测：给 `execute` 节点注入一次"支付网关超时"，第一次恢复执行直接失败：

```text
[resume] pid=41060 节点异常: 支付网关超时（模拟故障）
   失败后 next = ('execute',)
   业务库 = payments=0 行, payment_attempts=0 次
```

三点信息很关键：

1. `next` 仍然停在 `('execute',)`——**失败节点的 checkpoint 没有被推进**，框架没有"跳过它"。
2. `payment_attempts=0`——异常发生在真实写入之前，没有产生半截副作用。
3. 进程退出码非 0，外层调度系统（cron、队列消费者、K8s Job）能感知失败。

再起一个进程重试，先把故障开关删掉，然后同一条命令：

```text
[resume] pid=33620 流程跑完: ['validate: 金额 1280 元合法', 'draft: 生成付款单 报销-差旅费',
 'approval: 人工决定 yes', 'execute: 已付款 pay-1280', 'report: 流程结束, payment_id=pay-1280']
```

`steps` 里 `approval` 只出现一次，说明**已成功的节点没有被重跑**，只有失败的那一步重试了。这是 Checkpoint 最有价值的性质：把"整段重跑"缩小成"重跑失败那一步"。

但这也意味着：如果失败原因是**确定性**的（比如参数非法、审批人不存在），重试永远失败，任务会卡死在同一个 checkpoint 上。这种"毒丸任务"必须有出口——靠 `max_attempts` 计数、失败告警和人工改判，而不能无限重试。

## 完整项目：可恢复的报销审批工作流

把前面所有零件拼起来。完整代码只有一个文件，跑起来后会生成两个 SQLite：`agent_state.sqlite` 是**框架 Checkpoint**，`business.sqlite` 是**业务状态**——这个分离是故意的，后面要用它证明两者不能混为一谈。

```python
"""可恢复的费用报销 Agent 工作流（LangGraph 1.2 + SqliteSaver）.

用法:
  python agent_job.py start  <thread_id>
  python agent_job.py status <thread_id>
  python agent_job.py resume <thread_id> yes|no
  python agent_job.py replay <thread_id>
  python agent_job.py history <thread_id>
验证环境: Python 3.12.2, langgraph 1.2.24, langgraph-checkpoint-sqlite 3.1.3
"""
import os
import sqlite3
import sys
from operator import add
from typing import Annotated, TypedDict

from langgraph.checkpoint.sqlite import SqliteSaver
from langgraph.graph import END, StateGraph
from langgraph.types import Command, interrupt

STATE_DB = "agent_state.sqlite"    # 框架 Checkpoint：执行快照
BIZ_DB = "business.sqlite"         # 业务状态：钱到底付没付
FAIL_FLAG = "fail_once.flag"       # 故障注入：模拟支付网关首次超时


# ==================== 1. State Schema ====================
class ExpenseState(TypedDict):
    request: dict                      # 报销申请（金额、事由）
    steps: Annotated[list, add]        # 执行轨迹，append 语义
    total: int                         # 校验后的金额
    approved: bool                     # 人工审批结论
    payment_id: str                    # 业务写入后回填


# ==================== 2. 业务层（与框架无关） ====================
def init_business_db() -> None:
    with sqlite3.connect(BIZ_DB) as conn:
        conn.execute(
            "CREATE TABLE IF NOT EXISTS payments("
            "id TEXT PRIMARY KEY, thread_id TEXT, amount INTEGER, memo TEXT)"
        )
        # 每次真实支付尝试都留痕，不做去重，用于观察重放导致的重试
        conn.execute(
            "CREATE TABLE IF NOT EXISTS payment_attempts("
            "seq INTEGER PRIMARY KEY AUTOINCREMENT, payment_id TEXT)"
        )


def pay(payment_id: str, thread_id: str, amount: int, memo: str) -> None:
    """幂等写入：主键冲突说明这笔钱已经付过，直接忽略。"""
    init_business_db()
    with sqlite3.connect(BIZ_DB) as conn:
        conn.execute("INSERT INTO payment_attempts(payment_id) VALUES(?)", (payment_id,))
        conn.execute(
            "INSERT OR IGNORE INTO payments VALUES(?,?,?,?)",
            (payment_id, thread_id, amount, memo),
        )


def biz_stats(thread_id: str) -> str:
    """查看业务真相：付出了几笔、真实调用了几次支付接口。"""
    init_business_db()
    with sqlite3.connect(BIZ_DB) as conn:
        paid = conn.execute(
            "SELECT COUNT(*) FROM payments WHERE thread_id=?", (thread_id,)
        ).fetchone()[0]
        attempts = conn.execute("SELECT COUNT(*) FROM payment_attempts").fetchone()[0]
    return f"payments={paid} 行, payment_attempts={attempts} 次"


# ==================== 3. Nodes ====================
def validate(state: ExpenseState) -> dict:
    amount = int(state["request"]["amount"])
    if amount <= 0:
        raise ValueError("金额必须为正数")
    return {"steps": [f"validate: 金额 {amount} 元合法"], "total": amount}


def draft(state: ExpenseState) -> dict:
    memo = f"报销-{state['request']['reason']}"
    return {"steps": [f"draft: 生成付款单 {memo}"]}


def approval(state: ExpenseState) -> dict:
    """人工审批节点：执行到这里会中断，等待外部输入。"""
    decision = interrupt(
        {"question": f"是否批准 {state['total']} 元报销？", "memo": state["request"]["reason"]}
    )
    return {"steps": [f"approval: 人工决定 {decision}"], "approved": decision == "yes"}


def execute_payment(state: ExpenseState) -> dict:
    """调用外部支付；首次调用注入超时故障，用于验证异常恢复。"""
    if not state["approved"]:
        return {"steps": ["execute: 未批准，跳过付款"]}
    if os.path.exists(FAIL_FLAG):
        os.remove(FAIL_FLAG)
        raise RuntimeError("支付网关超时（模拟故障）")
    payment_id = f"pay-{state['total']}"
    pay(payment_id, state["request"]["thread_id"], state["total"], state["request"]["reason"])
    return {"steps": [f"execute: 已付款 {payment_id}"], "payment_id": payment_id}


def report(state: ExpenseState) -> dict:
    return {"steps": [f"report: 流程结束, payment_id={state.get('payment_id') or '无'}"]}


# ==================== 4. 组装图 ====================
def build_app():
    graph = StateGraph(ExpenseState)
    graph.add_node("validate", validate)
    graph.add_node("draft", draft)
    graph.add_node("approval", approval)
    graph.add_node("execute", execute_payment)
    graph.add_node("report", report)

    graph.set_entry_point("validate")
    graph.add_edge("validate", "draft")
    graph.add_edge("draft", "approval")
    graph.add_edge("approval", "execute")
    graph.add_edge("execute", "report")
    graph.add_edge("report", END)

    conn = sqlite3.connect(STATE_DB, check_same_thread=False)
    return graph.compile(checkpointer=SqliteSaver(conn))


# ==================== 5. CLI ====================
def cfg_of(thread_id: str) -> dict:
    return {"configurable": {"thread_id": thread_id}}


def cmd_start(app, thread_id: str) -> None:
    state = {
        "request": {"thread_id": thread_id, "amount": 1280, "reason": "差旅费"},
        "steps": [],
        "total": 0,
        "approved": False,
        "payment_id": "",
    }
    out = app.invoke(state, cfg_of(thread_id))
    print(f"[start] 进程 pid={os.getpid()} 返回 __interrupt__:")
    for it in out.get("__interrupt__", []):
        print(f"   提问: {it.value}")
    print(f"[start] 业务库: {biz_stats(thread_id)}")


def cmd_status(app, thread_id: str) -> None:
    snap = app.get_state(cfg_of(thread_id))
    print(f"[status] pid={os.getpid()} thread={thread_id}")
    print(f"   下一个待执行节点 next = {snap.next}")
    print(f"   已确认金额 total = {snap.values.get('total')}")
    print(f"   执行轨迹 steps = {snap.values.get('steps')}")
    print(f"   业务库 = {biz_stats(thread_id)}")


def cmd_resume(app, thread_id: str, decision: str) -> None:
    try:
        out = app.invoke(Command(resume=decision), cfg_of(thread_id))
        print(f"[resume] pid={os.getpid()} 流程跑完: {out['steps']}")
    except RuntimeError as exc:
        snap = app.get_state(cfg_of(thread_id))
        print(f"[resume] pid={os.getpid()} 节点异常: {exc}")
        print(f"   失败后 next = {snap.next}")
        print(f"   业务库 = {biz_stats(thread_id)}")
        raise SystemExit(1)


def cmd_history(app, thread_id: str) -> None:
    print(f"[history] pid={os.getpid()} thread={thread_id}")
    for snap in app.get_state_history(cfg_of(thread_id)):
        print(f"   checkpoint=..{snap.config['configurable']['checkpoint_id'][-6:]} "
              f"next={snap.next} steps={len(snap.values.get('steps', []))}")


def cmd_replay(app, thread_id: str) -> None:
    """回到 execute 之前的 checkpoint 重放，观察业务副作用是否重复。"""
    target = None
    for snap in app.get_state_history(cfg_of(thread_id)):
        if snap.next == ("execute",):
            target = snap
            break
    if target is None:
        print("[replay] 没找到 next=('execute',) 的历史快照")
        return
    print(f"[replay] pid={os.getpid()} 从早先 checkpoint "
          f"..{target.config['configurable']['checkpoint_id'][-6:]} 重放")
    print(f"   重放前业务库 = {biz_stats(thread_id)}")
    out = app.invoke(None, target.config)
    print(f"   重放后 steps = {out['steps']}")
    print(f"   重放后业务库 = {biz_stats(thread_id)}  # 对比重放前后")


def main() -> None:
    cmd = sys.argv[1]
    thread_id = sys.argv[2] if len(sys.argv) > 2 else "expense-001"
    app = build_app()
    if cmd == "start":
        cmd_start(app, thread_id)
    elif cmd == "status":
        cmd_status(app, thread_id)
    elif cmd == "resume":
        cmd_resume(app, thread_id, sys.argv[3])
    elif cmd == "history":
        cmd_history(app, thread_id)
    elif cmd == "replay":
        cmd_replay(app, thread_id)
    else:
        raise SystemExit(f"unknown command: {cmd}")


if __name__ == "__main__":
    main()
```

每一步都是独立进程执行，模拟真实的"Web 请求线程死掉 / 定时任务重启"：

```text
# 进程 A：跑到人工审批中断后退出
python agent_job.py start expense-001

# 进程 B：只是查状态，验证跨进程能读到断点
python agent_job.py status expense-001

# 进程 C：注入一次支付超时，resume 会失败（退出码 1）
touch fail_once.flag          # Windows: New-Item fail_once.flag
python agent_job.py resume expense-001 yes

# 进程 D：重试，这次跑完
python agent_job.py resume expense-001 yes

# 进程 E：回到 execute 之前的快照重放
python agent_job.py replay expense-001
```

上面五次调用的实测输出（pid 各不相同，证明每次都是新进程）：

```text
=== 1 start (pid A) ===
[start] 进程 pid=34228 返回 __interrupt__:
   提问: {'question': '是否批准 1280 元报销？', 'memo': '差旅费'}
[start] 业务库: payments=0 行, payment_attempts=0 次
=== 2 status (pid B) ===
[status] pid=41388 thread=expense-001
   下一个待执行节点 next = ('approval',)
   已确认金额 total = 1280
   执行轨迹 steps = ['validate: 金额 1280 元合法', 'draft: 生成付款单 报销-差旅费']
   业务库 = payments=0 行, payment_attempts=0 次
=== 3 故障 + resume (pid C) ===
[resume] pid=41060 节点异常: 支付网关超时（模拟故障）
   失败后 next = ('execute',)
   业务库 = payments=0 行, payment_attempts=0 次
exit=1
=== 4 resume 重试 (pid D) ===
[resume] pid=33620 流程跑完: ['validate: 金额 1280 元合法', 'draft: 生成付款单 报销-差旅费',
 'approval: 人工决定 yes', 'execute: 已付款 pay-1280', 'report: 流程结束, payment_id=pay-1280']
=== 5 replay (pid E) ===
[replay] pid=39680 从早先 checkpoint ..f98549 重放
   重放前业务库 = payments=1 行, payment_attempts=1 次
   重放后 steps = ['validate: 金额 1280 元合法', 'draft: 生成付款单 报销-差旅费',
     'approval: 人工决定 yes', 'execute: 已付款 pay-1280', 'report: 流程结束, payment_id=pay-1280']
   重放后业务库 = payments=1 行, payment_attempts=2 次  # 对比重放前后
```

最后一行是整个项目最重要的一行输出，下一节专门解释它。

## Checkpoint 不是业务状态

把第 5 步的结果单独拎出来看：

```text
重放前业务库 = payments=1 行, payment_attempts=1 次
重放后业务库 = payments=1 行, payment_attempts=2 次
```

框架完全按你的要求做了"回到 execute 之前重放"——State 里 `payment_id` 被重新写了一遍，`steps` 轨迹被重新生成。但**外部世界的副作用真的发生了第二次**：`payment_attempts` 从 1 变成 2，支付接口被真实调用了两次。

之所以 `payments` 还是 1 行，不是因为 Checkpoint 回滚了业务表，而是因为 `pay()` 里那行 `INSERT OR IGNORE` 加上主键 `pay-1280` 把第二次调用**去重**掉了。幂等键是业务层的保险，不是框架的赠品。

两者的职责边界可以这样划分：

| 维度 | 框架 Checkpoint | 业务状态存储 |
|---|---|---|
| 存什么 | State 快照 + 下一步节点 | 流水、订单、审批记录 |
| 谁写 | 框架自动 | 你的业务代码 |
| 能否回滚 | 能，回到任意快照重放 | 不能，只能补偿 |
| 能不能当账本 | 绝对不能 | 唯一可信来源 |

由此得到三条硬规则：

**规则一：State 里的字段必须能从业务库重建或对账。** 如果 State 记录了 `payment_id` 而业务库没有对应行，那就是"框架说付了，钱没出去"，恢复时必须以业务库为准重新执行。

**规则二：所有跨进程副作用必须带幂等键。** 上面实验已经证明重放会真实调用外部接口。没有幂等键的 `execute` 在重放场景下就是重复扣款。

**规则三：不要用 `update_state()` 手工"修复" State 来掩盖业务不一致。** 手工改 State 只是改了快照，业务库里该少的那行依然少。正确方向是查业务库、走补偿流程。

## 人工介入的三条工程规则

`interrupt()` 让"人"成为流程中的一个节点，工程上有三件事必须前置设计：

**第一，审批任务必须落业务库，不能只活在 Checkpoint 里。** Checkpoint 里有 `next=('approval',)`，但没有任何地方能列出"当前所有待审批任务"并推给人。真实的做法是中断发生时往 `approval_tasks` 表插一行（含 `thread_id`、金额、申请人），审批人处理完再回写并 `Command(resume=...)`。这样审批列表可直接查表，Checkpoint 只负责续跑。

**第二，中断不是永久的。** 人要休假、要离职、会漏看消息。审批任务要有超时策略：超时自动拒绝、超时升级给上级、或超时后由业务侧 `invoke(Command(resume="no"))` 关闭流程。没有超时的人工节点在生产环境里就是黑洞。

**第三，恢复请求必须做身份与权限校验。** `thread_id` 是恢复凭据，谁能拿到谁就能决定"批准"。API 层必须校验"这个人是不是这个 thread 的指定审批人"，而不是只要有 `thread_id` 就允许 resume。这一条在 `/articles/fastapi-pydantic` 的依赖注入那一节有对应实现方式。

## 生产化清单

本地跑通和上生产之间，还差这些：

**Thread 清理。** Checkpoint 会无限增长，每步一行、每次重放再分支。业务闭环后必须清理：

```python
# 清理片段（需要已初始化的 saver 与具体 thread_id）
saver.delete_thread("expense-001")   # 删除该 thread 的全部 checkpoint 与 writes
```

实测调用后，`checkpoints` 表里该 `thread_id` 的行全部消失。多租户场景建议按"业务完成后 + 保留 N 天"再删，别在审批中途删——断了就再也恢复不了。

**版本升级。** 快照里有 `v`（当前为 4）和节点版本信息。改了图的拓扑（删节点、改节点名）之后，旧快照恢复可能找不到目标节点。安全做法是：拓扑变更时给 `thread_id` 加版本前缀，或先把在途 thread 跑完再发布新图。

**序列化边界。** State 里只放 JSON 可序列化、体积可控的数据。把完整 Prompt、检索到的全部文档塞进 State，会让单条快照达到 MB 级，恢复时的反序列化开销和存储成本都会失控。

**可观测性。** 至少记录三样：每个 thread 的 `checkpoint_id` 序列（用于定位卡点）、`metadata.source` 分布（`fork` 变多说明重放频繁，值得查原因）、失败节点的重试次数（识别毒丸任务）。

**多副本部署。** 两个副本同时处理同一个 `thread_id` 会写出并行分支。要么用 `PostgresSaver` + 行锁，要么在入口按 `thread_id` 做一致性哈希路由，要么在业务层用分布式锁串行化。

## 常见坑

| 坑 | 表现 |
|---|---|
| interrupt 前有副作用 | 恢复时重复执行（实测 2 次） |
| 用 MemorySaver 上生产 | 重启后 next=()、values={}，流程全丢 |
| 忘记传 `thread_id` | 每次 invoke 都是新 thread，永远无法恢复 |
| 把业务对象塞进 State | 快照体积暴涨，恢复变慢 |
| 只靠 Checkpoint 记录业务结果 | 框架回滚，业务不跟着回滚 |

还有一个隐蔽的坑：**`resume` 传错值不会报错**。你传 `"YES"`，节点里比较的是 `== "yes"`，结果 `approved=False`，流程"正常"跑完并跳过付款，但业务上被人当成批准了。审批值的枚举必须在节点内校验，非法值直接抛异常，让流程卡在 checkpoint 上等人工处理，而不是静默走错分支。

## 自测与实践

**自测题**

1. 一个 thread 跑到第 5 步时进程被 kill -9，第 6 步的副作用有没有可能已经发生？为什么？
2. 为什么 `next` 字段比 `step` 计数更适合用来恢复？
3. 同一个 `thread_id` 起两个进程同时 `invoke`，会看到几份快照？业务上可能出什么问题？
4. 为什么审批任务的"待办列表"不应该从 Checkpoint 里查？

**实践任务**

1. 把本项目改造成审批拒绝分支：`resume no` 时走"通知申请人"节点，观察 `steps` 和 `next` 的变化。
2. 给 `execute` 节点加 `max_attempts` 计数（写进 State），超过 3 次后转入人工复核节点，避免毒丸任务无限重试。
3. 用 `get_state_history()` 打印出某个 thread 的完整链，标出哪一条是 `fork`（重放产生），并解释它为什么会导致业务库多一次支付尝试。
4. 把 `SqliteSaver` 换成 `PostgresSaver`（需本地 Docker），验证同一套 CLI 命令在跨机器场景下依然能恢复。

下一步是把本文的线性图扩展成串行、并行与条件分支的组合——那时 Checkpoint 的并行写入与状态合并会带来新的问题。
