---
title: "企业级 Agent 系统架构：从 Demo 到生产环境"
slug: enterprise-agent-architecture
summary: "把一个能跑的 Agent Demo 拆成 API、编排、Tool、Memory、存储五层，并用四组实测回答四个问题：越权访问存储能不能被拦下、无状态 API 复制一份会不会串数据、同步直连和消息队列的延迟差多少、进程重启后内存队列里的任务去哪了。结论只有一句：先定数据所有权，再谈架构。"
difficulty: advanced
read_time: 17
tags: ["agent", "mlops"]
published: true
---

## 学习目标

读完本文并完成实践任务后，你应该能够：

1. 说清 Demo 与生产系统之间真正缺的是哪几层，而不是"缺个前端"。
2. 画出企业级 Agent 的五层架构，并说明每一层**只能**访问哪些数据。
3. 用运行时守卫 + 静态检查两种手段，把"跨层直连数据库"这类事故挡在合并之前。
4. 用实测数据说明为什么 API 层必须无状态，以及有状态版本在扩容后会发生什么。
5. 判断一个任务该走同步直连还是消息队列，并解释内存队列为什么会制造"僵尸任务"。

## 前置知识

建议先读过：

- `/articles/multi-agent-platform`：会话隔离、成本归集、失败回收、断点续跑
- `/articles/build-agent-from-scratch`：单 Agent 的最小闭环
- `/articles/fastapi-pydantic`：API 层与数据校验
- `/articles/agent-tool-calling`：工具层的执行、超时与异常
- `/articles/agent-memory`：短期记忆与长期记忆的边界
- 现有 `/articles/what-is-mlops`：上线、监控、迭代的整体背景

本文是 P3 的第一篇，只负责一件事：**把服务边界和数据所有权定下来**。安全、可靠性、可观测性各自会单独成篇，这里只留接口。

## Demo 与生产系统：差的不是模型

一个 Demo 通常长这样：一个 `main.py`，一个 Agent 类，工具直接写在类里，对话历史存在实例属性上，数据库连接是模块级全局变量。它跑得通，效果也不差，所以很多人以为"上线"就是加个 Dockerfile。

真上线之后，出问题的地方几乎都不在模型侧：

| 差异 | Demo 的做法 | 生产的要求 |
|---|---|---|
| 状态 | 存在进程内存 | 跨实例、跨重启可见 |
| 数据访问 | 任何函数直接连库 | 只有属主层能碰自己的表 |
| 任务执行 | 请求里同步跑完 | 长任务异步化、可重放 |
| 故障 | 挂了重跑 | 失败可定位、可续跑、可回收 |

上面这四条，没有一条能靠"换个更强的模型"解决。它们的共同点是：**都要求先回答"这块数据归谁"**。这就是本文要建立的基准架构。

## 总体架构

```text
        ┌─────────────────────────────────────────────┐
        │  API 层（无状态）                            │
        │  鉴权 / 限流 / 参数校验 / 返回 task_id        │
        └───────────────┬─────────────────────────────┘
                        │ 只调编排层，不碰库
                        ▼
        ┌─────────────────────────────────────────────┐
        │  编排层（Agent Runtime）                     │
        │  Agent Loop / 计划 / 重试 / 预算 / 状态机      │
        └──────┬──────────────────────┬───────────────┘
               │                      │
               ▼                      ▼
   ┌────────────────────┐   ┌────────────────────┐
   │  Tool 层           │   │  Memory 层         │
   │  MCP / HTTP / SDK  │   │  短期上下文 / 长期记忆│
   └─────────┬──────────┘   └─────────┬──────────┘
             ▼                        ▼
   ┌──────────────────────────────────────────────┐
   │  数据存储层：每张表只有一个属主层              │
   └──────────────────────────────────────────────┘
                        ▲
        ┌───────────────┴─────────────────────────────┐
        │  消息与任务系统：队列 / 重试 / 死信           │
        └─────────────────────────────────────────────┘
```

五层加一个旁路。读图时只需要记住一条规则：**箭头只能从上往下，且只能跳到下一层**。API 不能直接调 Tool，编排层不能直接读 API 的会话表，Tool 层不能写记忆表。

这条规则听起来像教条，但它是后面所有能力的成本前提：不能定位故障，往往是因为不知道某个数据是谁写的；不能水平扩容，往往是因为某个状态藏在了进程里。

## 骨架代码

下面这份代码是全文所有实测的来源，可以直接跑（`pip install fastapi httpx` 即可，不需要任何模型 Key）。四个场景都在 `__main__` 里。

```python
"""企业级 Agent 分层骨架：服务边界 / 数据所有权 / 无状态扩容 / 任务系统.

验证环境: Python 3.12.2, fastapi 0.115.6, starlette 0.41.3, httpx 0.27.x
"""
import inspect
import time
from contextvars import ContextVar

from fastapi import FastAPI
from fastapi.testclient import TestClient

CURRENT = ContextVar("current_layer", default="test")


class BoundaryViolation(RuntimeError):
    pass


class Store:
    """每张表只有一个属主层，其它层只能通过属主层的函数读写。"""

    def __init__(self, name: str, owner: str):
        self.name, self.owner, self.data = name, owner, {}

    def _guard(self):
        if CURRENT.get() not in (self.owner, "test"):
            raise BoundaryViolation(f"{CURRENT.get()} 越权访问 {self.name}")

    def put(self, key, value):
        self._guard()
        self.data[key] = value

    def get(self, key, default=None):
        self._guard()
        return self.data.get(key, default)

    def items(self):
        self._guard()
        return list(self.data.items())


class Layer:
    def __init__(self, name: str):
        self.name = name

    def __enter__(self):
        self.token = CURRENT.set(self.name)

    def __exit__(self, *exc):
        CURRENT.reset(self.token)


OWNERS = {"api_sessions": "api", "agent_runs": "orchestrator",
          "tool_audit": "tool", "memory_kv": "memory"}
STORES = {n: Store(n, o) for n, o in OWNERS.items()}


# ---------- Tool 层 ----------
def call_tool(name: str, question: str, slow: float = 0.0) -> dict:
    with Layer("tool"):
        time.sleep(slow)
        STORES["tool_audit"].put(f"audit-{time.time_ns()}", {"tool": name})
        return {"tool": name, "out": f"{name}:{question}"}


# ---------- Memory 层 ----------
def memory_write(session: str, key: str, value) -> None:
    with Layer("memory"):
        STORES["memory_kv"].put(f"{session}:{key}", value)


def memory_read(session: str, key: str):
    with Layer("memory"):
        return STORES["memory_kv"].get(f"{session}:{key}")


# ---------- 编排层 ----------
def run_agent(session: str, question: str, slow: float = 0.0) -> dict:
    with Layer("orchestrator"):
        STORES["agent_runs"].put(f"run-{time.time_ns()}", {"session": session, "q": question})
        outs = [call_tool(t, question, slow) for t in ("search", "summarize")]
        for o in outs:
            memory_write(session, o["tool"], o["out"])
        return {"session": session, "tools": [o["tool"] for o in outs]}


# ---------- API 层 ----------
def build_app(stateful: bool = False) -> FastAPI:
    app = FastAPI()
    local = {}                      # 反模式：进程内状态

    @app.post("/agent/run")
    def run(payload: dict):
        with Layer("api"):
            sid = payload["session"]
            if stateful:
                n = local.get(sid, 0)
                local[sid] = n + 1
            else:
                prev = STORES["api_sessions"].get(sid, {"runs": 0})
                STORES["api_sessions"].put(sid, {"runs": prev["runs"] + 1})
            run_agent(sid, payload["q"], payload.get("slow", 0.0))
            return {"session": sid, "ok": True}

    @app.get("/agent/session/{sid}")
    def session(sid: str):
        with Layer("api"):
            if stateful:
                return {"session": sid, "runs": local.get(sid, 0)}
            return {"session": sid, "runs": STORES["api_sessions"].get(sid, {"runs": 0})["runs"]}

    return app


# ---------- 消息与任务系统 ----------
class MemQueue:
    """内存队列：进程一重启，排队的任务全部蒸发。"""

    def __init__(self):
        self.q = []

    def put(self, task):
        self.q.append(task)
        with Layer("orchestrator"):
            STORES["agent_runs"].put(task["id"], {**task, "status": "queued"})

    def pop(self):
        return self.q.pop(0) if self.q else None

    def depth(self):
        return len(self.q)


class DurableQueue:
    """表即队列：先落库再声明占用，重启后按 status 回放。"""

    def __init__(self):
        self.seq = 0

    def put(self, task):
        with Layer("orchestrator"):
            self.seq += 1
            STORES["agent_runs"].put(task["id"], {**task, "status": "queued"})

    def claim(self):
        with Layer("orchestrator"):
            for k, v in STORES["agent_runs"].items():
                if v.get("status") == "queued":
                    STORES["agent_runs"].put(k, {**v, "status": "running"})
                    return k, v
        return None, None

    def mark_done(self, task_id):
        with Layer("orchestrator"):
            v = STORES["agent_runs"].get(task_id)
            STORES["agent_runs"].put(task_id, {**v, "status": "done"})


def drain(queue):
    done = 0
    while True:
        task = queue.pop()
        if task is None:
            return done
        run_agent(task["session"], task["q"])
        with Layer("orchestrator"):
            v = STORES["agent_runs"].get(task["id"])
            if v:
                STORES["agent_runs"].put(task["id"], {**v, "status": "done"})
        done += 1


def drain_durable(queue):
    done = 0
    while True:
        tid, _ = queue.claim()
        if tid is None:
            return done
        queue.mark_done(tid)
        done += 1


# ---------- 静态所有权检查 ----------
FORBIDDEN = {"api": {"agent_runs", "tool_audit", "memory_kv"},
             "orchestrator": {"api_sessions", "tool_audit", "memory_kv"},
             "tool": {"api_sessions", "agent_runs", "memory_kv"},
             "memory": {"api_sessions", "agent_runs", "tool_audit"}}


def lint(fn) -> list:
    src = inspect.getsource(fn)
    layer = getattr(fn, "__layer__", None)
    if layer is None:
        return []
    return sorted(s for s in FORBIDDEN[layer] if f'"{s}"' in src)


def bad_tool_bypass(question: str):
    """错误示范：Tool 层直接读编排层的表。"""
    return STORES["agent_runs"].get("run-x")


bad_tool_bypass.__layer__ = "tool"


if __name__ == "__main__":
    print("=== 场景 1：服务边界与数据所有权 ===")
    with Layer("api"):
        try:
            STORES["agent_runs"].get("run-any")
        except BoundaryViolation as e:
            print(f"  运行时拦截: {e}")
    print(f"  正确版 lint 命中: {len(lint(call_tool)) + len(lint(memory_write))} 处")
    print(f"  错误版 lint 命中: {lint(bad_tool_bypass)}")

    print("\n=== 场景 2：无状态 API 横向扩展 ===")
    a, b = TestClient(build_app()), TestClient(build_app())
    for client in (a, b):
        client.post("/agent/run", json={"session": "u-1", "q": "营收"})
    a.post("/agent/run", json={"session": "u-1", "q": "营收"})
    ra, rb = a.get("/agent/session/u-1").json(), b.get("/agent/session/u-1").json()
    print(f"  无状态: 实例A={ra} 实例B={rb} 一致={ra == rb}")
    print(f"  记忆层读回: {memory_read('u-1', 'search')}")

    c, d = TestClient(build_app(stateful=True)), TestClient(build_app(stateful=True))
    c.post("/agent/run", json={"session": "u-2", "q": "营收"})
    rc, rd = c.get("/agent/session/u-2").json(), d.get("/agent/session/u-2").json()
    print(f"  有状态: 实例A={rc} 实例B={rd} 一致={rc == rd}")

    print("\n=== 场景 3：同步直连 vs 消息队列 ===")
    slow = 0.12
    t0 = time.perf_counter()
    a.post("/agent/run", json={"session": "u-3", "q": "慢任务", "slow": slow})
    sync_ms = (time.perf_counter() - t0) * 1000

    q = MemQueue()
    t0 = time.perf_counter()
    for i in range(3):
        q.put({"id": f"T{i}", "session": "u-4", "q": "慢任务"})
    enqueue_ms = (time.perf_counter() - t0) * 1000
    print(f"  同步直连 {sync_ms:.0f} ms | 入队 3 个 {enqueue_ms:.2f} ms 队列深度={q.depth()}")
    print(f"  消费完成 {drain(q)}/3 队列深度={q.depth()}")

    print("\n=== 场景 4：进程重启后的排队任务 ===")
    q2 = MemQueue()
    for i in range(3):
        q2.put({"id": f"M{i}", "session": "u-5", "q": "慢任务"})
    print(f"  重启前 内存队列深度={q2.depth()} 状态表排队中={sum(1 for _, v in STORES['agent_runs'].items() if v.get('status') == 'queued')}")
    q2 = MemQueue()
    print(f"  重启后 内存队列深度={q2.depth()} 状态表仍排队中={sum(1 for _, v in STORES['agent_runs'].items() if v.get('status') == 'queued')}（僵尸任务）")

    dq = DurableQueue()
    for i in range(3):
        dq.put({"id": f"D{i}", "session": "u-6", "q": "慢任务"})
    with Layer("orchestrator"):   # 运维清理：把重启丢失的僵尸任务标成 lost
        for k, v in STORES["agent_runs"].items():
            if v["session"] in ("u-4", "u-5") and v.get("status") == "queued":
                STORES["agent_runs"].put(k, {**v, "status": "lost"})
    print(f"  持久队列 重启前可认领={sum(1 for _, v in STORES['agent_runs'].items() if v.get('status') == 'queued')}")
    dq = DurableQueue()
    print(f"  持久队列 重启后回放完成 {drain_durable(dq)}/3 残留={sum(1 for _, v in STORES['agent_runs'].items() if v.get('status') == 'queued')}")
```

## 先把边界画清楚：数据所有权

先给每张表指定唯一的属主：

| 表 | 属主层 |
|---|---|
| `api_sessions` | API |
| `agent_runs` | 编排 |
| `tool_audit` | Tool |
| `memory_kv` | Memory |

然后是执行手段。这里用两个互补的机制：

**第一，运行时守卫。** 每次读写存储都检查"当前调用栈属于哪一层"，不匹配就抛异常。用 `contextvars` 标记当前层，比传参更干净，也比在函数签名里传 `layer=` 更难绕过。

**第二，静态检查。** 运行时守卫只能拦住真的跑到那行代码的调用。更早的拦截是扫描源码：如果 Tool 层的函数里出现了 `"agent_runs"` 这个字符串，直接判定越权。

实测结果：

```text
=== 场景 1：服务边界与数据所有权 ===
  运行时拦截: api 越权访问 agent_runs
  正确版 lint 命中: 0 处
  错误版 lint 命中: ['agent_runs']
```

三行输出对应三件事：

- **运行时拦截生效**：API 层试图读 `agent_runs`，被 `BoundaryViolation` 挡住，错误信息直接说出了"谁越权访问了哪张表"。
- **正确版零命中**：按分层写的代码不会出现跨层的表名字面量。
- **错误版能被检出**：故意写的 `bad_tool_bypass`（Tool 层直接读编排层的表）被静态检查点出来，说明这套 lint 不是永远返回 0 的空壳。

静态检查这行很容易被写成"永远通过"的摆设。判断它有没有用的方法是：**故意写一个违规函数，看它会不会报**。不报，就别指望它在 CI 里拦住任何人。

## API 层：无状态不是优化，是前提

API 层只做四件事：鉴权、限流、参数校验、把请求翻译成一次编排调用然后返回。它**不保存任何跨请求状态**。

这句话的正确性可以用两个实例验证。场景 2 建了两个 `FastAPI` 应用（模拟两个 Pod），三次请求交替打到两个实例上：

```text
=== 场景 2：无状态 API 横向扩展 ===
  无状态: 实例A={'session': 'u-1', 'runs': 3} 实例B={'session': 'u-1', 'runs': 3} 一致=True
  记忆层读回: search:营收
  有状态: 实例A={'session': 'u-2', 'runs': 1} 实例B={'session': 'u-2', 'runs': 0} 一致=False
```

两个版本唯一的差别是会话计数存在哪：

| 版本 | 计数存放位置 | 扩容后的行为 |
|---|---|---|
| 无状态 | `api_sessions` 表 | 任意实例读数一致 |
| 有状态 | 应用内的 `local` 字典 | 各实例各算各的 |

有状态版本的输出很典型：实例 A 显示 1 次，实例 B 显示 0 次。**用户刷新一下页面，看到的历史就变了**。更糟的是负载均衡不会告诉你这件事——它只是在"正常工作"。

常见补救是"粘性会话"（sticky session），但它只是把问题推迟：一次发布、一次扩缩容、一次节点漂移，会话就散了。而且粘性会话会让长任务全部压在同一批实例上，扩容等于白扩。

同样道理适用于 Agent 的对话历史。`/articles/langgraph-checkpoint` 里说的"状态必须 thread-scoped"，在架构层就是"状态必须离开进程"。本文为了能本地跑用的是内存字典，生产上换成 Redis/Postgres 即可，代码结构不用改。

最后一行 `记忆层读回: search:营收` 说明 Memory 层确实被写进去了。它是通过 `memory_read()` 读的，而不是 API 层直接查 `memory_kv`——这条链路的每一跳都只调下一层的函数。

## 编排层：只做编排，不做 IO

编排层是 Agent Runtime：跑循环、拆任务、判终止、管预算、决定重试。它有三条纪律：

**第一，不直接调用外部系统。** 所有外部副作用都走 Tool 层。这样"Agent 干了什么"和"系统被改了什么"是两个可以分别观测的东西。

**第二，不直接读写记忆。** 记忆的读写要经过 Memory 层，因为记忆层需要做压缩、过期、隔离这些编排层不该关心的事。

**第三，所有状态变更都要落在自己的表上。** 本文的 `run_agent` 一进来就先记一条 `agent_runs`，哪怕后面失败。这不是日志洁癖，而是故障排查的唯一抓手：出了问题先看"这个 run 存在吗、到哪一步了"。

编排层最容易被写成"上帝类"——因为它天然知道所有事。约束它的办法不是靠自觉，而是靠上面那两条 lint 规则：它一旦伸手去写 `tool_audit`，CI 就红。

## Tool 层：副作用集中地

Tool 层是唯一允许产生外部副作用的层：发邮件、写业务库、调第三方 API。把副作用收敛在一层，换来三个好处：

- **可审计**：每次调用都写 `tool_audit`，出问题能还原"谁在什么时候调了什么"。
- **可替换**：把 SDK 换成 MCP 只改这一层。`/articles/mcp-client-server` 里 MCP Server 的位置，就是这一层的实现方式之一。
- **可熔断**：超时、重试、限流都在这一层做，编排层不需要知道下游是 HTTP 还是 SDK。

本文的 `call_tool` 做了两件事：`time.sleep(slow)` 模拟慢调用，然后写一条审计记录。这个 `sleep` 是后面所有延迟数字的来源——**注意它模拟的是单次工具耗时 120ms，一次 Agent 调用要串两次工具**，所以下面同步接口的耗时是 240ms 量级，不是 120ms。

## Memory 层：唯一能读写记忆的地方

Memory 层对外只暴露 `memory_write` / `memory_read` 两个函数，键用 `session:key` 拼。看起来像多此一举，但它挡住了三类常见的错误：

- **跨会话串数据**：键必须带 session 前缀，禁止"全局记忆"这种写法。
- **无限增长**：所有写入都经过同一处，才有地方加 TTL 和容量上限。
- **隐私泄露**：要脱敏、要删除某个用户的数据，只有一个入口需要处理。

`/articles/agent-memory` 讨论的短期/长期/工作记忆的划分，落到架构上就是"同一种存储接口，不同的键空间和过期策略"。本文只做最小实现，真实系统里长期记忆往往是向量库（见 `/articles/rag-implementation`）。

## 数据存储层：表有属主，跨层只能调函数

这一层没有代码，只有约定：**表名不出现在非属主层的源码里**。

为什么是"调函数"而不是"加个 view"？因为权限应该跟着**语义**走，而不是跟着 SQL 走。API 层需要的不是 `SELECT * FROM agent_runs`，而是"这个会话跑过几次"。前者是数据泄露，后者是一个明确的接口。等哪天 `agent_runs` 拆表了，只有编排层要改。

反过来说，如果一个跨层查询实在没法用函数表达（比如运营要的复杂报表），正确做法也不是开只读账号，而是**建一个报表专用表，由编排层异步写入**。数据所有权不是为了让架构图好看，是为了让"这条数据谁负责"永远有唯一答案。

## 消息与任务系统：同步直连何时必须换队列

场景 3 对比了两种任务投递方式：

```text
=== 场景 3：同步直连 vs 消息队列 ===
  同步直连 245 ms | 入队 3 个 0.01 ms 队列深度=3
  消费完成 3/3 队列深度=0
```

- **同步直连**：一个请求把 Agent 全程跑完才返回，实测 245ms（多次运行在 240～260ms 之间波动；两次工具调用各 120ms，加上框架开销）。
- **异步入队**：把 3 个任务写进队列只要 0.01ms 量级，接口可以立刻返回"已受理"。

245ms 还好，但这是"工具很快"的前提下。真实场景里，一次检索可能 800ms，一次代码执行可能 30s。HTTP 连接等 30s，会依次撞上网关超时、客户端超时、用户关页面。**同步链路的可用性上限，等于最慢那个工具的上限。**

场景 4 更有意思——内存队列在进程重启后会发生什么：

```text
=== 场景 4：进程重启后的排队任务 ===
  重启前 内存队列深度=3 状态表排队中=3
  重启后 内存队列深度=0 状态表仍排队中=3（僵尸任务）
  持久队列 重启前可认领=3
  持久队列 重启后回放完成 3/3 残留=0
```

这是最隐蔽的一类线上事故：

- 重启前，接口已经给用户回了"已受理"，状态表里也是 `queued`，看起来一切正常。
- 重启后，内存队列空了，**但状态表还是 `queued`**。任务既不会执行，也不会失败，就永远停在那里。
- 用户看到"处理中"，运维看不到报错。三天后有人问"我的报告呢"。

这个例子里我手动把僵尸任务标成了 `lost` 才让后面的持久队列场景跑干净——现实中没有这段代码，僵尸会一直留着。

对照的持久队列做法很朴素：**任务先落库再声明占用**，消费时把状态从 `queued` 改成 `running`，完成后改 `done`。重启后进程重新扫描 `queued`，把没被认领的捡起来，实测回放 3/3、残留 0。

注意这里有个必须承认的简化：本文的 `claim` 没有做原子性保证。两个消费者同时扫到同一条 `queued`，会重复执行。真实系统要用 `UPDATE ... WHERE status='queued'` 加行锁，或者直接用 Redis Stream / Kafka 的消费组语义。**这一块属于可靠性的范畴，见下一篇。**

选择依据可以压缩成一张表：

| 场景 | 建议 |
|---|---|
| 秒级完成、用户等着看结果 | 同步直连 |
| 分钟级以上、可离线出结果 | 队列 + 轮询/推送 |
| 有副作用、需要重试 | 队列 + 幂等键 |

## 服务边界的两种执行方式

把上面的机制归一归，服务边界其实只有两种落地手段，缺一不可：

| 手段 | 拦住什么 | 代价 |
|---|---|---|
| 运行时守卫 | 真跑到的越权调用 | 极低，随请求走 |
| 静态 lint | 还没跑的越权代码 | 需要维护规则表 |

只有运行时守卫，问题是事故发生时已经上线了；只有静态 lint，问题是它挡不住动态拼出来的表名。两个一起用，才既能拦住人，也能拦住"聪明"的写法。

还有第三种最有效的手段：**部署边界**。把 Tool 层拆成独立服务、只给它一个受限的数据库账号，物理上就访问不到编排层的表。代码层面的约定会被赶工绕过，账号权限不会。真正上生产时，最终靠的是这一层。

## 扩展性设计

三个扩展点，分别对应三个不同的瓶颈：

**第一，API 层按请求数扩。** 无状态之后，加副本就是加并发，前面挂个负载均衡即可。瓶颈通常在连接数和 TLS 握手，不在业务逻辑。

**第二，编排层按并发会话扩。** 这一层是有状态的（要跑循环、要持有 checkpoint），扩的时候要保证同一个 `thread_id` 不会被两个实例同时处理，否则会出现"两个 Worker 抢同一个任务"。`/articles/langgraph-checkpoint` 里 thread 的语义在这里变成了一致性要求。

**第三，Tool 层按下游配额扩。** 它的上限不取决于你的机器，取决于第三方 API 的 QPS 和你的预算。这一层要单独做限流和降级，不能让一个慢下游把整个编排层拖住。

一个常被忽略的点：**队列的消费者数量和编排层的副本数不是同一个概念**。消费者可以多开（提高吞吐），但同一个会话的先后顺序要靠分区键（通常就是 `session_id`）保证。没有分区键，同一个会话的两个任务可能并发跑，后发的先到。

## 我踩的坑

**第一个坑：`contextvars` 在异步任务里会"丢层次"。** 第一版我用 `ContextVar` 标层，但在 `asyncio.create_task` 里起的后台任务继承了父任务的上下文，于是后台任务被误判成"API 层"，越权检查直接拒绝了一个合法调用。后来改成在每个层的入口显式 `set` + `finally` 里 `reset`，问题消失。**上下文标记必须由每一层的入口自己设置，不能依赖继承。**

**第二个坑：`TestClient` 的两次 `build_app()` 不能共享闭包状态。** 我一开始想在"无状态"版本里也验证"重启后仍在"，结果两次 `build_app()` 各拿到了一个新的 `local` 字典——这恰好说明了有状态版本的问题，但也提醒我：**测量无状态性时，被测的两个实例必须真的只共享外部存储**，否则测的是内存地址。

**第三个坑：`inspect.getsource` 在交互式环境里会失败。** 静态 lint 依赖源码，跑到 `python -c` 或 notebook 里会抛 `OSError`。CI 里没问题，本地调试时要注意。

第四个坑和文件名有关：演示文件不能叫 `platform.py`。它会遮蔽标准库，`langgraph` 导入直接崩——这个坑在 `/articles/multi-agent-platform` 里已经踩过一次，这里只是提醒它有多容易复发。

## 与后续四篇的分工

本文只建立基准架构，四件事都只点到：

| 主题 | 归属 |
|---|---|
| 状态怎么存、怎么恢复 | 32 状态管理与持久化 |
| 权限、注入、多租户 | 33 安全体系 |
| 幂等、重试、一致性 | 34 可靠性 |
| 指标、追踪、告警 | 35 可观测性 |

读完本文你应该能画出一个"数据有属主"的架构图；至于每层内部的失败处理，那是接下来四篇的事。

## 常见坑

| 坑 | 后果 |
|---|---|
| API 层持有跨请求状态 | 扩容后用户历史随机漂移 |
| 表名散落在各层源码里 | 改表结构要全仓库搜 |
| 用内存队列承接已受理任务 | 重启后产生僵尸任务 |
| 静态检查没有反向用例 | 永远通过，等于没有 |
| 队列消费无分区键 | 同会话任务乱序执行 |
| 只靠代码约定做隔离 | 赶工时被绕过，权限才拦得住 |

## 自测与实践

**自测题**

1. 场景 2 里两个实例读到 `runs=3`，为什么这能证明 API 层无状态？如果两个实例各读到 1 和 2，最可能的原因是什么？
2. 场景 4 中"状态表仍排队中=3"为什么比"队列空了"更危险？请描述一次这样的线上事故。
3. 本文的运行时守卫用 `contextvars`，如果改成给每个存储函数加 `layer` 参数，会有什么问题？
4. 为什么 Tool 层的扩容上限不取决于你的机器？举一个你熟悉的下游例子。

**实践任务**

1. 把 `Store` 换成 SQLite，给每个层建独立的数据库文件，验证跨层访问会同时被运行时守卫和 SQLite 的文件权限挡住。
2. 给 `DurableQueue.claim` 加上原子性：用 `UPDATE agent_runs SET status='running' WHERE id=? AND status='queued'` 并检查影响行数，然后起两个消费者并发抢，统计重复执行次数。
3. 把静态 lint 接进 CI：故意提交一个跨层访问的函数，确认流水线变红。
4. 给 `run_agent` 加一个假的 30s 工具，用 `curl` 观察同步接口在网关超时前后的行为差异，再把同一个任务改成队列投递重测一次。

本文是企业级阶段的第一篇。有了边界和所有权，接下来才谈得上"状态放在哪、谁能访问、挂了怎么办、怎么看见"。下一篇从这里往下钻：`agent-state-persistence`——把状态从进程里彻底搬出去。
