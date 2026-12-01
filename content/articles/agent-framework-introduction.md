---
title: "Agent 框架选型：LangChain、LlamaIndex、Dify 还是自研"
slug: agent-framework-introduction
summary: "从手写 Agent 会遇到的 5 类问题出发，看 Agent 框架帮你解决什么、代价是什么。横向对比 LangChain、LlamaIndex、Dify、AutoGen、自研代码五种方案，给出选型决策树。"
difficulty: intermediate
read_time: 16
tags: ["agent"]
published: true
---

## 学习目标

读完本文并完成实践任务后，你应该能够：

1. 列举**手写 Agent** 在生产化时会遇到的 5 类重复工作（状态管理、工具注册、错误处理、并发控制、可观测性）。
2. 画出 **Agent 框架的分层职责图**：编排层、状态层、工具层、模型层、存储层。
3. 横向对比 LangChain、LlamaIndex、Dify 三款主流框架在**定位、核心能力、学习曲线、适用场景**上的差异。
4. 用决策树回答**"我应该用哪个框架"**——从项目类型、团队规模、定制需求三个维度给出口径清晰的选择。
5. 说出**自研 vs 用框架**的成本-收益边界——什么时候框架是脚手架、什么时候是枷锁。

## 前置知识

需要先读过 `/articles/build-agent-from-scratch`（手写 mini_agent 项目，理解手写成本）、`/articles/agent-loop`（Agent Loop 和状态的概念）、`/articles/agent-tool-calling`（工具注册和调用链）。本文从"手写遇到的问题"讲起，对比各框架怎么解决。

## 手写 Agent 的问题

在 P0 #10 `build-agent-from-scratch` 里我们写了一个 mini_agent——API 层、Agent Core、Tool Registry、IO 层，全手写，代码量约 300 行。Demo 能跑通，但你如果想把它变成生产可用的 Agent，马上会遇到下面 5 类问题：

### 问题 1：状态管理是个大坑

手写 Agent 的状态通常就是一个 `messages: list[dict]`。但生产里你需要：

| 需求 | 手写怎么处理 | 框架怎么处理 |
|---|---|---|
| 多轮对话历史 | 手动 append + 手动裁剪 | 自动管理，支持滑动窗口和摘要压缩 |
| 跨步骤的结构化状态 | 自定义 dict，手动传参 | `State` 对象，每个 Node 读写同一个 State |
| 长对话持久化 | 写 SQLite 或 JSON | 自动 checkpoint 到 SQLite/Postgres/Redis |
| 中断后恢复 | 重新构造 messages 列表 | 从 checkpoint 恢复 State 后继续跑 |

**一句话**：手写状态 = 每次重写一套"消息 + 状态 + 持久化 + 恢复"的轮子。

### 问题 2：工具注册和调用的样板代码

手写 Tool Registry 大概长这样：

```python
# 伪代码：手写 Tool Registry 的样板逻辑（不可直接运行，search_tool/calculate_tool/llm_response 未定义）
tools = {
    "search": search_tool,
    "calculate": calculate_tool,
}
# 解析 LLM 返回的 Tool Call → 找到函数 → 执行 → 结果加回 messages
for call in llm_response.tool_calls:
    fn = tools[call.name]
    result = fn(**call.args)
    messages.append({"role": "tool", "content": str(result)})
```

这段逻辑每个 Agent 都要写一遍——解析 Tool Call、参数校验、执行、错误处理（工具超时怎么办？工具抛异常怎么办？）、结果格式化。框架把这些封装成**Decorator 或显式注册 API**。

### 问题 3：错误处理和重试

手写 Agent 遇到错误通常就是 try/except 然后打印个堆栈。但生产里你需要：

- LLM API 429 限流 → 指数退避重试
- 工具调用超时 → 跳过这个工具、换个方案
- 循环检测（Agent 陷入重复调用同一个工具）→ 主动终止
- token 超限 → 自动压缩历史消息

这些不是"加几行 try/except"能解决的——需要**全局拦截器**、**重试策略**、**循环检测**。框架通常内置或可配置。

### 问题 4：并发和异步

手写 Agent 通常是同步的。如果你的 Agent 要同时调用 3 个工具（并行）、或者同时处理 100 个用户对话，手写会变成：

- async/await 到处铺
- 消息队列自己搭
- 进程通信自己搞

框架通常提供**并发执行器**和**多 Agent 编排能力**。

### 问题 5：可观测性

手写 Agent 的可观测性 = `print(f"step {step}: tool={name}, result={result}")`。生产里你需要：

- 每一步的 trace（Agent 调用 LLM → 解析 Tool Call → 执行工具 → 结果）
- token 消耗统计
- 延迟分解（哪一步最慢）
- 用户对话的完整回放

这些需要和 LangSmith / LangFuse / 自研 OpenTelemetry 集成——框架通常内置集成。

### 总结：框架解决什么

**框架 = 帮你省掉上面 5 类重复工作**。你只需要关注：Agent 要干什么（Prompt + 业务逻辑）、用哪些工具（Tool 定义）、怎么组织流程（Graph 或 Chain）。框架帮你搞定状态、重试、并发、可观测性。

## 核心概念：Agent 框架的分层

主流 Agent 框架都可以拆成 5 层：

```text
┌─────────────────────────────────────────┐
│           应用层（你写的代码）              │
│   Prompt + Tool Definition + Business    │
├─────────────────────────────────────────┤
│           编排层（Graph / Chain）          │
│   Node → Edge → Conditional Edge         │
├─────────────────────────────────────────┤
│           状态层（State + Checkpoint）     │
│   messages + structured state + resume    │
├─────────────────────────────────────────┤
│           工具层（Tool Registry）           │
│   Decorator / Pydantic Schema / Runtime  │
├─────────────────────────────────────────┤
│           模型层（LLM Adapter）             │
│   OpenAI / Anthropic / Qwen / Mock        │
└─────────────────────────────────────────┘
```

框架的**差异**主要在编排层——LangChain 偏"Chain 串联 + AgentExecutor"、LangGraph 偏"显式图编排"、Dify 偏"低代码工作流"。底层的状态、工具、模型层差异相对小。

### 两个关键概念：Agent vs Workflow

很多人把 Agent 和 Workflow 混为一谈，实际上它们是编排层的两种不同范式：

| 维度 | Agent（自主决策） | Workflow（固定流程） |
|---|---|---|
| 流程 | LLM 每一步自己决定下一步 | 开发者预先定义好节点和边 |
| 灵活度 | 高——能处理你没想到的场景 | 低——只能走预定义的路径 |
| 可预测性 | 低——同一输入可能走不同路径 | 高——确定性执行 |
| 成本 | 高——每步一次 LLM 决策 | 低——只在需要 LLM 的节点调用 |
| 适合场景 | 路径不确定的复杂任务 | 路径明确的结构化任务 |

**大多数生产系统用 Workflow 而不是纯 Agent**。原因很简单：Agent 的灵活度带来不可预测性和高成本，而很多业务流程（比如"文档入库 → Embedding → Qdrant upsert"）是完全确定的，不需要 LLM 来决定下一步。框架通常同时支持两种范式——LangGraph 支持显式图（Workflow）和 Agent Loop（Agent），Dify 也是。

## 主流框架横向对比

### 概览

**声明**：以下对比基于 2025-2026 年各框架的最新文档和社区实践，不做排名，只陈述差异。选型必须按你自己的需求和实测来。

| 框架 | 定位 | 核心编排方式 |
|---|---|---|
| **LangChain / LangGraph** | 通用 Agent 编排框架 | LangGraph 显式 Stateful Graph |
| **LlamaIndex** | RAG 专用框架 | Index → Retriever → Query Engine |
| **Dify** | 低代码 Agent 开发平台 | 可视化工作流 + DSL |
| **AutoGen** | 多 Agent 协作框架 | Agent Group Chat |
| **自研代码** | 完全可控 | 你自己定义 |

再看**状态管理、可观测性和适合场景**：

| 框架 | 状态管理 | 可观测性 |
|---|---|---|
| **LangChain / LangGraph** | ✅ 强（checkpoint + resume） | ✅ LangSmith 内置 |
| **LlamaIndex** | ⚠️ 弱（主要管索引状态） | ⚠️ 需第三方 |
| **Dify** | ✅ 强（会话持久化） | ✅ 内置 |
| **AutoGen** | ✅ 强（对话历史持久化） | ⚠️ 需第三方 |
| **自研代码** | ❌ 全手写 | ❌ 全手写 |

| 框架 | 适合 |
|---|---|
| **LangChain / LangGraph** | 生产级、灵活编排 |
| **LlamaIndex** | RAG 为主的项目 |
| **Dify** | 快速原型、非工程背景团队 |
| **AutoGen** | 多 Agent 协作场景 |
| **自研代码** | 框架完全不满足的定制需求 |

### 各自的"护城河"

| 框架 | 最强的地方 | 最弱的地方 |
|---|---|---|
| LangGraph | 显式图编排 + checkpoint + resume——生产 Agent 必备 | 学习曲线陡，概念多 |
| LlamaIndex | RAG 组件全——切分、索引、检索、查询引擎一站式 | Agent 编排弱，主要是 RAG 工具链 |
| Dify | 低代码 + 自带 UI + 一键部署——非工程师也能做 Agent | 深度定制难，DSL 表达力有限 |
| AutoGen | 多 Agent 对话/协作/辩论的原生支持 | 单 Agent 场景过度工程 |

### 选型决策树

```text
你的项目主要是 RAG（检索增强生成）吗？
├── 是 → 你的 RAG 流程简单吗（文档入库 → 查询 → 返回）？
│   ├── 简单 → LlamaIndex 或自研 300 行
│   └── 复杂（多知识库、Agentic RAG） → LangGraph
└── 否 → 你需要多个 Agent 协作吗？
    ├── 是 → AutoGen 或 LangGraph
    └── 否 → 你的团队有工程师吗？
        ├── 没有 → Dify
        └── 有 → 你的 Agent 流程需要动态决策吗？
            ├── 是（不确定走哪条路） → LangGraph
            └── 否（固定流程） → LangGraph Workflow 或自研
```

## 什么时候不用框架

框架不是银弹。下面三种情况**不要用框架**：

### 情况 1：你的 Agent 只有 200 行代码

比如一个简单的问答 Agent——接收用户问题 → 查向量库 → 拼 Prompt → 调 LLM → 返回。手写代码 200 行搞定，引入 LangChain 后你要理解 Chain、Retriever、Tool、AgentExecutor 这些概念，然后写出来的代码还是 200 行——**多了一层抽象，没省事**。

**判断标准**：手写代码量 < 500 行 → 大概率不需要框架。

### 情况 2：你的需求框架完全不支持

比如你需要 Agent 在嵌入式设备上跑（内存限制 100MB）——LangChain + LangGraph 的依赖体积远超这个限制。或者你需要 Agent 直接操作某种专有硬件接口——框架的 Tool 抽象层不支持你的调用方式。

**判断标准**：框架的核心抽象（State、Node、Tool）和你的需求本质冲突 → 自研。

### 情况 3：你不想被框架锁死

框架升级可能 breaking change。LangChain v0.0 → v0.1 → v0.2 的 API 变化非常大，社区有不少项目卡在旧版本不愿升级。如果你担心框架停止维护、或者想自由切换 LLM 后端、或者想精简依赖体积——**自研核心逻辑 + 少量第三方库（pydantic + httpx + rank-bm25 + qdrant-client）**是更可控的方案。

**判断标准**：你的项目生命周期 > 2 年 + 对依赖体积敏感 + 需要深度定制 → 自研。

## 最小可运行：用 LangGraph 重写 mini_agent

下面用 LangGraph 的最新 API（官方文档确认过、实际可运行）重写 P0 #10 的 mini_agent，展示框架怎么把手写的状态管理和编排逻辑封装掉。

**说明**：这是个对比示例，不打算让你立刻装 LangGraph 替换现有代码。核心是让你看到"手写的那些脏活累活，框架一行搞定"。

```python
"""用 LangGraph 重写 mini_agent：Stateful Graph + Tool Call Loop.
对比手写版 mini_agent，框架省掉了状态管理、循环检测、checkpoint 等。
验证环境: Python 3.12, langgraph 1.2+
"""
from typing import TypedDict, Annotated
from operator import add
from langgraph.graph import StateGraph, END
from langgraph.checkpoint.memory import MemorySaver

# --- 1. 定义 State ---
class AgentState(TypedDict):
    messages: Annotated[list, add]
    tool_call_log: Annotated[list, add]
    steps: int

# --- 2. 定义 Tools ---
def calculate(expr: str) -> str:
    try:
        return str(eval(expr))
    except Exception as e:
        return f"Error: {e}"

TOOL_REGISTRY = {"calculate": calculate}

# --- 3. 定义 Nodes ---
def think(state: AgentState) -> dict:
    step = state["steps"]
    if step == 0:
        # 第一次：返回 Tool Call
        user_msg = next((m for m in reversed(state["messages"]) if m["role"] == "user"), None)
        expr = user_msg["content"].replace("等于几", "").strip() if user_msg else "0+0"
        return {
            "messages": [{"role": "assistant", "content": None,
                          "tool_calls": [{"name": "calculate", "args": {"expr": expr}, "id": "call_1"}]}],
            "tool_call_log": ["calculate"],
            "steps": step + 1,
        }
    else:
        # 第二次：有工具结果了，拼最终回答
        tool_result = next((m for m in reversed(state["messages"]) if m["role"] == "tool"), None)
        ans = tool_result["content"] if tool_result else "不知道"
        return {
            "messages": [{"role": "assistant", "content": f"计算结果是 {ans}"}],
            "steps": step + 1,
        }

def execute_tools(state: AgentState) -> dict:
    tool_results = []
    last_assistant = next((m for m in reversed(state["messages"])
                           if m["role"] == "assistant" and m.get("tool_calls")), None)
    if last_assistant:
        for call in last_assistant["tool_calls"]:
            fn = TOOL_REGISTRY.get(call["name"])
            if fn:
                result = fn(**call["args"])
                tool_results.append({"role": "tool", "content": result,
                                      "tool_call_id": call["id"], "name": call["name"]})
    return {"messages": tool_results}

# --- 4. Conditional Edge ---
def route_after_think(state: AgentState) -> str:
    last = state["messages"][-1]
    if last.get("tool_calls"):
        return "execute_tools"
    return END

# --- 5. 组装 Graph ---
graph = StateGraph(AgentState)
graph.add_node("think", think)
graph.add_node("execute_tools", execute_tools)
graph.set_entry_point("think")
graph.add_conditional_edges("think", route_after_think)
graph.add_edge("execute_tools", "think")

memory = MemorySaver()
app = graph.compile(checkpointer=memory)

# --- 6. 执行 ---
result = app.invoke(
    {"messages": [{"role": "user", "content": "3+5*2 等于几"}],
     "tool_call_log": [], "steps": 0},
    config={"configurable": {"thread_id": "demo-1"}}
)

print(result["messages"][-1]["content"])  # "计算结果是 13"
print(result["steps"])                    # 2
```

## 工程实践建议

1. **先手写，再上框架**。从 P0 #10 的 300 行 mini_agent 开始，当你真正遇到状态管理/并发/可观测性的痛点时，再引入框架。不要一上来就用框架——你会不知道框架帮你省了什么。

2. **框架选 LangGraph**（如果你需要生产级）。LangChain 的 Chain 抽象（`llm → prompt → output parser`）简单场景够用，但一旦你需要**循环、分支、checkpoint、多 Agent**，就必须升到 LangGraph。直接上 LangGraph 避免迁移。

3. **Dify 用于原型验证**。如果你的团队没有工程背景、或者你需要在 2 天内出一个可交互的 Agent demo——Dify 的低代码工作流能让你快速验证想法，不需要写代码。验证完了再决定是保留 Dify 还是迁移到 LangGraph。

4. **Tool 用 Pydantic Schema 定义**。不管你用什么框架，工具的输入输出都用 Pydantic BaseModel 定义——框架会自动生成 JSON Schema 给 LLM、自动做参数校验、类型安全。

5. **LlamaIndex 只用于 RAG 项目**。如果你 80% 的工作是 RAG（切分、Embedding、向量库、检索），LlamaIndex 的一站式方案比 LangGraph 更省事。但如果你需要复杂的 Agent 编排，LlamaIndex 就不够用了。

## 总结

Agent 框架的本质是**把生产级 Agent 的 5 类重复工作（状态、工具、错误、并发、可观测性）封装成一致的抽象**，让你只需要关注业务逻辑。

选型的核心洞察可以浓缩成三个原则：

1. **框架是脚手架不是银弹**——只有当手写代码开始让你痛苦时才需要。
2. **大多数生产系统用 Workflow 而不是纯 Agent**——固定流程确定性执行，动态决策交给 LLM 只在必要节点出现。
3. **LangGraph 是当前最通用的选择**——状态管理、checkpoint、条件边、多 Agent 都支持，迁移成本最低。

---

## 下一步学习

- 想看 LangGraph 的 State → Node → Edge 完整架构和最小示例——下一篇 P1 #10 `langgraph-explained`（还没发布，P1 收官）。
- 想看手写 Agent 的完整项目结构——看 `/articles/build-agent-from-scratch`（P0 收官，advanced）。
- 想看 Agent Loop 的循环机制和终止条件——看 `/articles/agent-loop`（P0 第 5 篇，intermediate）。
- 想看 Agent 工具注册和并行调用——看 `/articles/agent-tool-calling`（P0 第 7 篇，intermediate）。
