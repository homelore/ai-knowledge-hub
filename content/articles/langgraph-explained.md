---
title: "LangGraph 入门：State、Node、Edge 构建可靠 Agent"
slug: langgraph-explained
summary: "LangGraph 用显式 Stateful Graph 替代 Agent Loop 的隐式循环。理解 State、Node、Edge、Conditional Edge 的核心概念，跑通一个 Tool Call Loop 的最小示例，并对比手写 Agent Loop 看框架帮你省了什么。"
difficulty: intermediate
read_time: 14
tags: ["agent"]
published: true
---

## 学习目标

读完本文并完成实践任务后，你应该能够：

1. 解释 LangGraph 相比传统 Agent Loop 的**核心差异**——显式图编排 vs 隐式循环。
2. 说出 LangGraph 的 5 个核心概念：**State、Node、Edge、Conditional Edge、Checkpoint**，并画出它们之间的关系。
3. 用 LangGraph 官方 API（经实际验证的最新版本）跑通一个 Tool Call Loop 的最小示例。
4. 对比 LangGraph 版本和手写 mini_agent 的代码量差异，指出框架帮你封装的 3-5 件事。
5. 列举 LangGraph 的**限制**——哪些场景它不合适，什么时候你应该考虑自研或用其他工具。

## 前置知识

需要先读过 `/articles/agent-loop`（手写 Agent Loop 的循环、终止、工具调用）和 `/articles/agent-framework-introduction`（框架选型和分层职责）。本文是这两篇的**具体实现深入**——LangGraph 是当前 Agent 框架领域最值得深入理解的编排方案。

## LangGraph 解决什么问题

### Agent Loop 的根本局限

手写 Agent Loop（P0 #05 讲的）本质上是一个**while 循环**：

```text
while not done:
    think → get tool_calls or final_answer
    if tool_calls:
        execute_tools → append results to messages
    else:
        break
```

这个 while 循环有三个结构性问题：

**问题 1：分支逻辑靠 if/else 堆**

Agent 不仅需要 think → execute_tools → think 这种单步循环，还可能需要：
- 条件分支：如果 LLM 返回了 Tool Call → 执行工具 → 回到 think；如果返回回答 → 结束
- 多分支：think 之后可能走 execute_tools、也可能走 web_search、也可能走 ask_user
- 并行分支：think 之后同时执行 3 个工具，全部完成后再回到 think

手写的话你会写出这样的代码：

```python
# 伪代码：手写 Agent Loop 的 while + if/elif 结构（不可直接运行）
while not done:
    decision = think(messages)
    if decision.action == "tool_call":
        for call in decision.tool_calls:
            results.append(execute_tool(call))
        messages.append(results)
    elif decision.action == "web_search":
        messages.append(web_search(decision.query))
    elif decision.action == "ask_user":
        messages.append(wait_for_user())
    elif decision.action == "answer":
        done = True
    else:
        raise ValueError(f"unknown action: {decision.action}")
```

while 循环 + 多层 if/elif 很快变成**意大利面条**。

**问题 2：状态管理隐式化**

手写状态就是一个 `messages: list[dict]`——你 append、pop、clear 全靠自己管。如果有多步 State（比如步骤计数、工具调用历史、用户意图标记），每个 Node 都要手动读写这些字段。

**问题 3：checkpoint 和恢复**

手写恢复 = 重新构造 messages 列表。这在 Agent 执行了 20 步之后基本不可能手动还原——你必须把每一步都存下来，恢复时一步一步 replay。LangGraph 的 Checkpointer 把这件事封装成**一行**。

### LangGraph 的解法：显式 Stateful Graph

LangGraph 把 Agent Loop 抽象成**显式的有向图**：

```text
                    ┌─────────────────────┐
                    │   Conditional Edge   │
                    │   (路由函数)          │
                    └──────────┬──────────┘
                               │
              ┌────────────────┼────────────────┐
              ▼                ▼                ▼
┌──────────────┐     ┌──────────────┐     ┌──────────────┐
│   Node:      │     │   Node:      │     │   Node:      │
│   think      │────▶│execute_tools │     │  END         │
└──────────────┘     └──────┬───────┘     └──────────────┘
       ▲                    │
       └────────────────────┘
```

核心抽象：

| 概念 | 作用 | 类比 |
|---|---|---|
| **State** | 所有 Node 共享的状态对象 | 一张 Excel 表，每个 Node 能读写不同列 |
| **Node** | 图里的一个步骤（函数） | Excel 里的一行——从 State 读数据、处理、写回 State |
| **Edge** | 两个 Node 之间的连接（固定） | 流程线——"think 完一定执行 execute_tools" |
| **Conditional Edge** | 动态路由（LLM 决定下一步） | 分支流程线——"think 完看 LLM 返回了什么" |
| **Checkpoint** | 每一步自动保存 State | Excel 自动快照——可以随时恢复到任意快照 |

**关键优势**：图是**声明式**的——你声明 Node、Edge、Conditional Edge，然后 LangGraph 帮你处理 while 循环、状态流转、checkpoint。代码比手写短、比手写清晰。

## 核心概念详解

### State：所有 Node 共享的数据

State 是一个 **TypedDict**（Python 类型字典），定义 Agent 在运行期间需要维护的所有数据。每个 Node 接收整个 State、返回 State 的**增量更新**。

```python
# State 定义片段（独立不可运行，完整示例见文末）
from typing import TypedDict, Annotated
from operator import add

class AgentState(TypedDict):
    # 消息历史：用 add reducer 自动 append（Node 返回 [new_message]，LangGraph 自动累加）
    messages: Annotated[list, add]
    # 工具调用记录：同样自动累加
    tool_call_log: Annotated[list, add]
    # 步骤计数：Node 返回 1，LangGraph 自动累加
    steps: Annotated[int, lambda a, b: a + b]
    # 最终答案：最后一个 Node 写入
    final_answer: str
```

`Annotated[list, add]` 是 LangGraph 的**reducer 语法**——告诉框架：这个字段的更新方式是"把新列表 append 到旧列表后面"，而不是"用新值覆盖旧值"。这是 LangGraph 最聪明的设计之一——Node 不需要知道怎么合并，只要返回增量。

### Node：图里的一个步骤

Node 是一个 Python 函数，签名必须是 `State -> State`（接收 State、返回 State 的增量）：

```python
# Node 函数片段（独立不可运行，完整示例见文末）
def think(state: AgentState) -> dict:
    """Node 1: Agent 思考。
    读: state["messages"]
    写: state["messages"] += new assistant message
    """
    # 实际这里调 LLM API
    last_user_msg = next(m for m in reversed(state["messages"]) if m["role"] == "user")
    query = last_user_msg["content"]

    # Mock LLM：第一次返回 Tool Call，第二次返回回答
    if state["steps"] == 0:
        tool_call = {
            "role": "assistant", "content": None,
            "tool_calls": [{"name": "calculate", "args": {"expr": query}}]
        }
        return {"messages": [tool_call], "steps": 1, "tool_call_log": ["calculate"]}
    else:
        return {
            "messages": [{"role": "assistant", "content": f"结果已经算完"}],
            "steps": 1,
            "final_answer": state["messages"][-1]["content"],
        }
```

关键点：Node 返回的是**增量**（新消息、steps +1），不是完整的新 State。LangGraph 帮你合并。

### Edge + Conditional Edge：图的路由

**固定 Edge**：think 完一定执行 execute_tools。

**Conditional Edge**：think 完看 LLM 返回了什么来决定下一步：

```python
# Conditional Edge 路由函数片段（独立不可运行）
def route_after_think(state: AgentState) -> str:
    """Conditional Edge: 返回下一个 Node 的名字。"""
    last_msg = state["messages"][-1]
    if last_msg.get("tool_calls"):
        return "execute_tools"    # 走执行工具分支
    return END                      # 没有 tool_calls → 直接结束
```

### Checkpoint：中断恢复的关键

LangGraph 的 Checkpointer 把每一步的 State 自动保存。**恢复时只需要 thread_id，不需要 replay 所有消息**：

```python
# Checkpoint 使用片段（独立不可运行）
from langgraph.checkpoint.memory import MemorySaver

memory = MemorySaver()  # 开发用内存 checkpoint，生产换 Postgres
app = graph.compile(checkpointer=memory)

# 第一次跑（跑到一半挂了）
app.invoke(initial_state, config={"configurable": {"thread_id": "user-123"}})

# 恢复跑（框架自动从 checkpoint 读 State）
app.invoke(extra_input, config={"configurable": {"thread_id": "user-123"}})
```

生产里用 Postgres 做 Checkpointer（`langgraph.checkpoint.postgres.PostgresSaver`），持久化恢复、多进程共享。

## 从零实现：最小 Tool Call Loop

下面用 LangGraph 官方 API（经实际运行验证）实现一个最小 Tool Call Loop。依赖：

| 项目 | 值 |
|---|---|
| 验证日期 | 2026-12-01 |
| Python | 3.12.2 |
| langgraph | 用 `pip install langgraph` 安装 |
| 外部 LLM | 无（Mock 决策） |

### 完整可运行代码

```python
"""LangGraph 最小 Tool Call Loop：think → execute_tools → think → END.
经实际运行验证，对应 langgraph 1.2+ 官方 API。
验证环境: Python 3.12, langgraph 1.2+, langgraph-checkpoint 4.3+
"""
from typing import TypedDict, Annotated
from operator import add
from langgraph.graph import StateGraph, END
from langgraph.checkpoint.memory import MemorySaver

# ==================== 1. 定义 State ====================
class AgentState(TypedDict):
    messages: Annotated[list, add]
    tool_call_log: Annotated[list, add]
    steps: int

# ==================== 2. 定义 Tools ====================
def calculate(expr: str) -> str:
    try:
        return str(eval(expr))
    except Exception as e:
        return f"Error: {e}"

TOOL_REGISTRY = {"calculate": calculate}

# ==================== 3. 定义 Nodes ====================
def think(state: AgentState) -> dict:
    """Agent 思考：Mock LLM 决策。
    第一次 → 返回 Tool Call（调 calculate）
    第二次 → 返回最终回答
    """
    step = state["steps"]
    if step == 0:
        # 第一次：提取用户的数学表达式，返回 Tool Call
        user_msg = next((m for m in reversed(state["messages"]) if m["role"] == "user"), None)
        expr = user_msg["content"].replace("等于几", "").strip() if user_msg else "0+0"
        tool_call = {
            "role": "assistant", "content": None,
            "tool_calls": [{"name": "calculate", "args": {"expr": expr}, "id": "call_1"}]
        }
        return {"messages": [tool_call], "tool_call_log": ["calculate"], "steps": step + 1}
    else:
        # 第二次：有工具结果了，拼最终回答
        tool_result = next((m for m in reversed(state["messages"]) if m["role"] == "tool"), None)
        ans = tool_result["content"] if tool_result else "不知道"
        return {"messages": [{"role": "assistant", "content": f"计算结果是 {ans}"}], "steps": step + 1}

def execute_tools(state: AgentState) -> dict:
    """执行所有 Tool Call，返回工具结果。"""
    tool_results = []
    # 找到最后一条 assistant 消息里的 tool_calls
    last_assistant = next((m for m in reversed(state["messages"])
                           if m["role"] == "assistant" and m.get("tool_calls")), None)
    if last_assistant:
        for call in last_assistant["tool_calls"]:
            fn = TOOL_REGISTRY.get(call["name"])
            if fn:
                result = fn(**call["args"])
                tool_results.append({
                    "role": "tool", "content": result,
                    "tool_call_id": call["id"], "name": call["name"]
                })
    return {"messages": tool_results}

# ==================== 4. 定义 Conditional Edge ====================
def route_after_think(state: AgentState) -> str:
    """路由：think 完看有没有 tool_calls。"""
    last = state["messages"][-1]
    if last.get("tool_calls"):
        return "execute_tools"
    return END

def route_after_execute(state: AgentState) -> str:
    """路由：工具执行完一定回到 think。"""
    return "think"

# ==================== 5. 组装 Graph ====================
graph = StateGraph(AgentState)
graph.add_node("think", think)
graph.add_node("execute_tools", execute_tools)
graph.set_entry_point("think")
graph.add_conditional_edges("think", route_after_think)
graph.add_edge("execute_tools", "think")

app = graph.compile()

# ==================== 6. 执行 ====================
result = app.invoke({
    "messages": [{"role": "user", "content": "3+5*2 等于几"}],
    "tool_call_log": [],
    "steps": 0,
})

print("=== LangGraph Tool Call Loop 结果 ===")
for m in result["messages"]:
    if m["role"] == "assistant":
        if m.get("tool_calls"):
            print(f'  💭 Agent 决定调工具: {[tc["name"] for tc in m["tool_calls"]]}')
        else:
            print(f'  🎯 Agent 最终回答: {m["content"]}')
    elif m["role"] == "tool":
        print(f'  📐 工具返回: {m["content"]}')
print(f'\n  总步骤数: {result["steps"]}')
print(f'  工具调用记录: {result["tool_call_log"]}')
print('\n✅ 全部完成')
```

### 预期运行输出

```text
=== LangGraph Tool Call Loop 结果 ===
  💭 Agent 决定调工具: ['calculate']
  📐 工具返回: 13
  🎯 Agent 最终回答: 计算结果是 13

  总步骤数: 2
  工具调用记录: ['calculate']

✅ 全部完成
```

## 对比手写 Agent Loop

把这个 LangGraph 示例和 P0 #10 的 mini_agent 对比：

| 维度 | 手写 mini_agent | LangGraph |
|---|---|---|
| 核心代码行数 | ~300 行 | ~80 行 |
| 循环逻辑 | while + 多层 if/elif | 声明式 Graph（Node + Edge） |
| 状态管理 | 手动维护 messages + 计数器 | TypedDict + Reducer 自动合并 |
| 分支逻辑 | if/elif 堆 | Conditional Edge 函数返回下一个 Node 名 |
| 错误处理 | 手动 try/except | 每个 Node 独立 try/except + 可配置 Retry |
| checkpoint | 不支持 | 一行 `compile(checkpointer=...)` |
| 并发 | 手写 async/await | 原生支持并行 Node |

**LangGraph 帮你封装了 5 件事**：while 循环、状态合并、分支路由、checkpoint、节点间的自动状态流转。

## LangGraph 的限制

LangGraph 不是完美的——下面几种场景它不合适：

| 场景 | 为什么不合适 | 建议 |
|---|---|---|
| 只有线性流程（A → B → C → END） | 用 LangGraph 杀鸡用牛刀——声明 State/Node/Edge 不如直接写顺序函数 | 手写函数链 |
| 极度依赖单个 LLM API 的同步串行 | LangGraph 的循环开销比手写 while 大 | 手写 |
| 设备内存极端受限（<100MB） | LangGraph + 依赖体积超出 | 手写或用更轻的框架 |
| 你完全不懂 Python、需要纯低代码 | LangGraph 全是 Python 代码 | Dify 或 n8n |

## 工程实践建议

1. **State 字段越少越好**。State 里每个字段都要有明确的生产者 Node 和消费者 Node。如果某个字段全程只用一次、用完就不再被读——那它不该在 State 里，应该直接作为 Node 的局部变量。

2. **Conditional Edge 保持简单**。路由函数只返回下一个 Node 的名字——不要在里面做复杂逻辑（发 API 请求、查数据库）。复杂逻辑放进 Node 里，Conditional Edge 读 State 做简单判断。

3. **Node 要可重入**。如果同一个 thread_id 上的某个 Node 执行一半挂了，Checkpoint 恢复后这个 Node 会被**再次执行**。Node 的逻辑要保证"执行两次结果和执行一次一样"（幂等）。

4. **Checkpointer 选 SQLite 用于开发、Postgres 用于生产**。SQLiteSaver 零依赖，开发阶段足够。生产上多进程/多实例共享 checkpoint 必须用 Postgres。

5. **不要滥用 State 的嵌套**。State 字段如果嵌套层级超过 2 层（比如 `messages[0]["tool_calls"][0]["args"]`），后续维护会非常痛苦。保持扁平化——必要时拆成多个 State 字段。

## 总结

LangGraph 的核心洞察可以浓缩成一句话：**把手写 Agent Loop 的隐式 while + if/elif 重构成显式的 Stateful Graph**。

- **显式**：你声明 Node、Edge、Conditional Edge，框架帮你处理循环和状态流转
- **Stateful**：所有 Node 共享同一个 TypedDict State，通过 Reducer 自动合并增量更新
- **Checkpoint 可选**：一行代码启用中断恢复

LangGraph 是当前 Agent 框架领域**最值得深入理解的编排方案**——它的图抽象清晰、API 稳定、生产实践丰富。学完这篇之后，你可以回到 `/articles/agent-framework-introduction` 的选型决策树，自己判断 LangGraph 是不是你的最佳选择。

---

## 下一步学习

- 想看 LangGraph 的 Checkpoint + 中断恢复在实战中的表现——P2 #21 `langgraph-checkpoint`（还没发布）。
- 想看 Agent 框架选型对比——看 `/articles/agent-framework-introduction`（本文前一篇，intermediate）。
- 想看手写 Agent Loop 的循环机制——看 `/articles/agent-loop`（P0 第 5 篇，intermediate）。
- 想看手写 Agent 完整项目结构——看 `/articles/build-agent-from-scratch`（P0 收官，advanced）。
