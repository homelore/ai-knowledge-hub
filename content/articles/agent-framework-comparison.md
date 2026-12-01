---
title: "Agent 框架对比：LangGraph 与 OpenAI Agents SDK 实测"
slug: agent-framework-comparison
summary: "把同一个任务在三种实现里各写一遍：手写 55 行、LangGraph 54 行、OpenAI Agents SDK 55 行。代码量几乎一样，但形状完全不同。附版本、原始输出、报错原文和行数度量，不做凭印象的结论。"
difficulty: advanced
read_time: 18
tags: ["agent"]
published: true
---

## 学习目标

读完本文后，你应该能够：

1. 说出一次**可信的**框架对比需要哪四个要素：固定任务、固定模型、可量化指标、原始输出。
2. 用同一任务分别写出**手写 / LangGraph / OpenAI Agents SDK** 三个实现，并解释三者抽象的根本差别。
3. 读懂实测数据背后的反直觉结论：**框架几乎不减少代码量，它改变的是代码形状和约束**。
4. 区分"执行快照"（checkpointer）和"会话记忆"（session）——这是选型时最容易搞混的一对概念。
5. 按需求（恢复、多 Agent、可观测性、模型自由度）而不是按热度做选型决策。

## 前置知识

需要先读过：

- `/articles/build-agent-from-scratch`：手写 Agent Loop 的完整结构（本文的对照组）
- `/articles/langgraph-explained`：State / Node / Edge 的基本概念
- `/articles/langgraph-checkpoint`：Checkpoint 与恢复语义
- `/articles/agent-workflow-patterns`：条件分支与循环

## 为什么大多数"框架对比"不能当决策依据

网上常见的对比长这样：

```text
LangGraph：适合复杂工作流，生态成熟，学习曲线陡。
OpenAI Agents SDK：官方出品，轻量，上手快。
```

这类结论没法用来做决策，因为它没说清三件事：**在什么任务上、用什么版本、按什么标准衡量**。换个任务，"学习曲线陡"可能变成"表达能力刚好够用"。

更隐蔽的问题是**对比口径不对等**。常见的不对等有四种：

| 不对等 | 表现 |
|---|---|
| 任务不同 | A 框架演示 RAG，B 框架演示计算器 |
| 模型不同 | A 用 GPT-4，B 用本地小模型 |
| 只算增量不算改造 | A 只贴新增代码，B 贴完整项目 |
| 无原始输出 | 只给结论，不给运行结果 |

本文按四条规矩做对比：**同任务、同 Mock 模型、同行数口径、附原始输出**。凡是没测的，文中会明确标"未验证"。

## 实验口径

先把环境钉死，否则所有数字都不可复现：

| 组件 | 版本 |
|---|---|
| Python | 3.12.2 |
| langgraph | 1.2.24 |
| openai-agents | 0.26.1 |

`openai-agents` 依赖 `openai==3.61.0`。日期是 2026-12-01，两个框架都在快速迭代，隔几个月 API 就可能变，所以**版本号必须和自己的结论一起记录**。

四条口径具体是：

**第一，任务固定。** 用户问"item-7 打 8 折多少钱？"，Agent 需要调 `get_price` 拿到 250，再调 `apply_discount(250, 20)` 拿到 200，最后回答"折后价 200 元"。这个任务足够小，能一次看完全部代码；又包含两步工具调用，能体现"循环 + 工具"的基本结构。

**第二，模型固定且确定。** 三个实现用**完全相同**的三步决策脚本代替真实 LLM。原因很实际：真模型每次输出不同，测出来的差异可能只是随机性。代价是本文无法证明"某个真实模型上的效果差异"，只能证明**编排结构的差异**。

**第三，行数口径固定。** 统计三个指标：总行数、有效代码行（去掉空行与纯注释）、**编排层行数**（框架相关的组装与调度代码）。三者用同一套规则算。

**第四，输出必须贴原文。** 三个实现都打印最终答案和调用次数，下面会原样贴出来。

## 统一任务：三种实现

### 手写版：while 循环 + 工具注册表

```python
"""统一任务的手写实现（无框架）：while 循环 + 工具注册表 + Mock 模型。

任务：用户问 "item-7 打 8 折多少钱？"
步骤：调 get_price(item-7) -> 调 apply_discount(price, 20) -> 输出最终答案。
验证环境: Python 3.12.2（仅标准库）
"""
import json

# ==================== 工具层 ====================
PRICES = {"item-7": 250}


def get_price(item_id: str) -> int:
    return PRICES[item_id]


def apply_discount(amount: int, pct: int) -> int:
    return int(amount * (100 - pct) / 100)


TOOLS = {"get_price": get_price, "apply_discount": apply_discount}

TOOL_SCHEMAS = [
    {"type": "function", "function": {"name": "get_price",
     "description": "查询商品单价", "parameters": {"type": "object",
     "properties": {"item_id": {"type": "string"}}, "required": ["item_id"]}}},
    {"type": "function", "function": {"name": "apply_discount",
     "description": "按百分比折扣计算折后价", "parameters": {"type": "object",
     "properties": {"amount": {"type": "integer"}, "pct": {"type": "integer"}},
     "required": ["amount", "pct"]}}},
]

# ==================== Mock 模型（确定性脚本，模拟 LLM 决策）====================
CALLS = []


def mock_llm(messages: list) -> dict:
    """第 1 轮要单价，第 2 轮要折扣，第 3 轮给结论。"""
    CALLS.append(1)
    step = sum(1 for m in messages if m["role"] == "tool")
    if step == 0:
        return {"role": "assistant", "content": None, "tool_calls": [
            {"id": "c1", "type": "function",
             "function": {"name": "get_price", "arguments": json.dumps({"item_id": "item-7"})}}]}
    if step == 1:
        price = int(messages[-1]["content"])
        return {"role": "assistant", "content": None, "tool_calls": [
            {"id": "c2", "type": "function",
             "function": {"name": "apply_discount",
                          "arguments": json.dumps({"amount": price, "pct": 20})}}]}
    return {"role": "assistant", "content": f"折后价 {messages[-1]['content']} 元"}


# ==================== 手写 Agent Loop ====================
def run_agent(question: str, max_steps: int = 6) -> str:
    messages = [{"role": "user", "content": question}]
    for _ in range(max_steps):
        reply = mock_llm(messages)
        messages.append(reply)
        if not reply.get("tool_calls"):
            return reply["content"]
        for call in reply["tool_calls"]:
            fn = TOOLS[call["function"]["name"]]
            args = json.loads(call["function"]["arguments"])
            result = fn(**args)
            messages.append({"role": "tool", "tool_call_id": call["id"],
                             "content": str(result)})
    raise RuntimeError("超过最大步数")


if __name__ == "__main__":
    answer = run_agent("item-7 打 8 折多少钱？")
    print(f"最终答案: {answer}")
    print(f"模型调用次数: {len(CALLS)}")
```

### LangGraph 版：State + 3 个节点 + 条件边

```python
"""统一任务的 LangGraph 实现：State + 3 个节点 + 条件边。

任务：用户问 "item-7 打 8 折多少钱？"
步骤：调 get_price(item-7) -> 调 apply_discount(price, 20) -> 输出最终答案。
验证环境: Python 3.12.2, langgraph 1.2.24
"""
import json
from typing import Annotated, TypedDict

from langgraph.graph import END, START, StateGraph

# ==================== 工具层（与手写版完全相同）====================
PRICES = {"item-7": 250}


def get_price(item_id: str) -> int:
    return PRICES[item_id]


def apply_discount(amount: int, pct: int) -> int:
    return int(amount * (100 - pct) / 100)


TOOLS = {"get_price": get_price, "apply_discount": apply_discount}

# ==================== Mock 模型（与手写版相同脚本）====================
CALLS = []


def mock_llm(messages: list) -> dict:
    CALLS.append(1)
    step = sum(1 for m in messages if m["role"] == "tool")
    if step == 0:
        return {"role": "assistant", "content": None, "tool_calls": [
            {"id": "c1", "type": "function",
             "function": {"name": "get_price", "arguments": json.dumps({"item_id": "item-7"})}}]}
    if step == 1:
        price = int(messages[-1]["content"])
        return {"role": "assistant", "content": None, "tool_calls": [
            {"id": "c2", "type": "function",
             "function": {"name": "apply_discount",
                          "arguments": json.dumps({"amount": price, "pct": 20})}}]}
    return {"role": "assistant", "content": f"折后价 {messages[-1]['content']} 元"}


# ==================== 编排层（框架相关部分）====================
class State(TypedDict):
    messages: Annotated[list, lambda a, b: a + b]


def think(state: State) -> dict:
    return {"messages": [mock_llm(state["messages"])]}


def tools(state: State) -> dict:
    out = []
    for call in state["messages"][-1]["tool_calls"]:
        fn = TOOLS[call["function"]["name"]]
        result = fn(**json.loads(call["function"]["arguments"]))
        out.append({"role": "tool", "tool_call_id": call["id"], "content": str(result)})
    return {"messages": out}


def route(state: State) -> str:
    return "tools" if state["messages"][-1].get("tool_calls") else END


def build():
    g = StateGraph(State)
    g.add_node("think", think)
    g.add_node("tools", tools)
    g.add_edge(START, "think")
    g.add_conditional_edges("think", route, ["tools", END])
    g.add_edge("tools", "think")
    return g.compile()


if __name__ == "__main__":
    out = build().invoke({"messages": [{"role": "user", "content": "item-7 打 8 折多少钱？"}]})
    print(f"最终答案: {out['messages'][-1]['content']}")
    print(f"模型调用次数: {len(CALLS)}")
```

### OpenAI Agents SDK 版：Agent + @function_tool + Runner

```python
"""统一任务的 OpenAI Agents SDK 实现：Agent + @function_tool + Runner（Mock 模型）.

任务：用户问 "item-7 打 8 折多少钱？"
验证环境: Python 3.12.2, openai-agents 0.26.1, openai 3.61.0
"""
import asyncio
import json

from agents import Agent, Model, ModelResponse, Runner, function_tool
from agents.usage import Usage
from openai.types.responses import ResponseFunctionToolCall, ResponseOutputMessage, ResponseOutputText

# ==================== 工具层（与其它实现相同的业务逻辑）====================
PRICES = {"item-7": 250}


@function_tool
def get_price(item_id: str) -> int:
    """查询商品单价。"""
    return PRICES[item_id]


@function_tool
def apply_discount(amount: int, pct: int) -> int:
    """按百分比折扣计算折后价。"""
    return int(amount * (100 - pct) / 100)


CALLS = []


# ==================== Mock 模型：实现框架的 Model 接口 ====================
class MockModel(Model):
    async def get_response(self, system_instructions, input, model_settings, tools,
                           output_schema, handoffs, tracing, *, previous_response_id=None,
                           conversation_id=None, prompt=None) -> ModelResponse:
        CALLS.append(1)
        outputs = [i for i in input if (i.get("type") if isinstance(i, dict) else getattr(i, "type", "")) == "function_call_output"]
        if not outputs:
            item = ResponseFunctionToolCall(call_id="c1", name="get_price",
                                            arguments=json.dumps({"item_id": "item-7"}),
                                            type="function_call")
            return ModelResponse(output=[item], usage=Usage(), response_id=None)
        price = int(outputs[-1]["output"] if isinstance(outputs[-1], dict) else outputs[-1].output)
        if len(outputs) == 1:
            item = ResponseFunctionToolCall(call_id="c2", name="apply_discount",
                                            arguments=json.dumps({"amount": price, "pct": 20}),
                                            type="function_call")
            return ModelResponse(output=[item], usage=Usage(), response_id=None)
        msg = ResponseOutputMessage(
            id="m1", type="message", role="assistant", status="completed",
            content=[ResponseOutputText(type="output_text", text=f"折后价 {price} 元", annotations=[])],
        )
        return ModelResponse(output=[msg], usage=Usage(), response_id=None)

    async def stream_response(self, system_instructions, input, model_settings, tools,
                              output_schema, handoffs, tracing, previous_response_id=None,
                              conversation_id=None, prompt=None):
        raise NotImplementedError("本实验只用 Runner.run，不走流式")


# ==================== 编排层（框架相关部分）====================
agent = Agent(name="price-bot", instructions="先查价再打折", tools=[get_price, apply_discount],
              model=MockModel())


async def main():
    result = await Runner.run(agent, input="item-7 打 8 折多少钱？")
    tool_calls = [i for i in result.new_items if type(i).__name__ == "ToolCallItem"]
    print(f"最终答案: {result.final_output}")
    print(f"模型调用次数: {len(CALLS)}")
    print(f"工具调用次数: {len(tool_calls)}")


if __name__ == "__main__":
    asyncio.run(main())
```

### 三个实现的运行结果

```text
# 手写
最终答案: 折后价 200 元
模型调用次数: 3

# LangGraph
最终答案: 折后价 200 元
模型调用次数: 3

# OpenAI Agents SDK
最终答案: 折后价 200 元
模型调用次数: 3
工具调用次数: 2
```

答案、模型调用次数完全一致，工具调用都是 2 次（`get_price` + `apply_discount`）。这一步确认了三个实现是**等价**的，后面的比较才有意义。

## 度量结果：框架改变的是形状，不是数量

用同一套规则统计（空行与纯注释剔除）：

| 实现 | 有效代码行 | 编排层行数 |
|---|---|---|
| 手写 | 55 | 19 |
| LangGraph | 54 | 26 |
| OpenAI Agents SDK | 55 | 11 |

这个表是整个实验里最反直觉的结果，值得逐条读：

**第一，有效代码量几乎完全一样（55 / 54 / 55）。** 说明框架**不减少你要写的代码**。它减少的是"你要自己想清楚且容易写错的逻辑"——比如状态合并、循环终止、并发调度。任务越复杂，这层价值才越明显；本文这种两步工具调用的任务，框架的收益接近于零。

**第二，手写的编排层其实最短（19 行）。** `while` 循环 + 字典派发，19 行就能跑。这是"框架不是必需品"最直接的证据——这也是 `/articles/agent-workflow-patterns` 里强调"单次、无分支、无恢复就干脆别上图"的原因。

**第三，Agents SDK 的编排层只有 11 行，但代价在别处。** 它把复杂度挪到了 `MockModel` 里——26 行，而且**必须**实现两个抽象方法。所以正确的读法是：

| 框架 | 复杂度放在哪 |
|---|---|
| 手写 | 全在编排循环里 |
| LangGraph | 显式声明（State/节点/边） |
| Agents SDK | 协议适配（Model 接口）+ 极简编排 |

换句话说：**Agents SDK 的"简单"建立在"模型遵守 OpenAI 协议"这个前提上**。一旦你要接自研模型或非 OpenAI 协议的模型，就得自己实现 `Model`，那部分成本不比 LangGraph 的显式声明便宜。

## 核心抽象对比

| 框架 | 核心单元 | 状态载体 |
|---|---|---|
| 手写 | 函数 + 字典派发 | 自己维护的 list |
| LangGraph | Node（函数）+ Edge | State（TypedDict + reducer） |
| Agents SDK | Agent + Runner | Run 里的 items + Session |

抽象数量的差别直接决定了**可检查性**：LangGraph 把状态、路由、循环都变成了类型和图上的边，所以能画出来、能静态检查（见 `/articles/agent-workflow-patterns` 的 mermaid 输出）；Agents SDK 把循环藏在 `Runner.run` 里，代码更短，但"循环怎么转的"要读框架源码或运行追踪。

## 工具调用：schema 谁生成

这是两个框架差异最明显的地方，而且可以直接测。

**LangGraph**：工具就是普通 Python 函数，schema 要自己写（手写版里的 `TOOL_SCHEMAS` 就是干这个的）。框架不关心工具长什么样，只在你调用 `bind_tools` 时才需要 schema。

**Agents SDK**：`@function_tool` 从类型注解和 docstring 自动生成 schema。实测一个带默认参数的工具：

```python
# 装饰器生成 schema 的片段（不可运行，需要 openai-agents 环境）
@function_tool
def demo_tool(item_id: str, qty: int = 1) -> int:
    """查询库存。"""
    return 10
```

实测输出：

```text
name = demo_tool
desc = 查询库存。
params = {'properties': {'item_id': {'title': 'Item Id', 'type': 'string'},
          'qty': {'default': 1, 'title': 'Qty', 'type': 'integer'}},
          'required': ['item_id', 'qty'], 'title': 'demo_tool_args',
          'type': 'object', 'additionalProperties': False}
```

省掉了手写 schema 的重复劳动，但也带来一个隐藏契约：**docstring 就是给模型的说明**。写不清楚，模型就选不对工具——这个"文档即接口"的特点在工具数量多时会明显放大收益，也会放大"文档写歪了"的代价。

## 模型接入：框架对模型做了什么假设

这一步最能体现"设计理念"的差别，而且我有报错原文。

LangGraph 的假设是：**节点是函数**。所以本文的 mock 直接写在 `think()` 里，框架完全不知道"模型"这个概念。

Agents SDK 的假设是：**模型是一个遵守协议的客户端**。所以必须实现 `Model` 接口。第一次运行时直接报错：

```text
TypeError: Can't instantiate abstract class MockModel without an implementation for abstract method 'stream_response'
```

补上 `stream_response` 之后又是一个：

```text
ValidationError: 1 validation error for ModelResponse
response_id
  Field required
```

两次报错分别暴露了两件事：

1. **流式是必选能力，不是可选项**——`stream_response` 是抽象方法，必须实现。这对"要支持打字机效果"的产品是好事，对只想快速验证逻辑的人是负担。
2. **`ModelResponse` 是严格的数据契约**——连 `response_id` 都要显式给（可以为 `None`）。

对比之下，LangGraph 对"模型返回什么"几乎不做约束，它只要求节点返回 `dict`。**约束越少越灵活，也越容易写出结构不一致的代码**——这正好是选型时的核心权衡。

## 状态管理与恢复：最容易混淆的一对概念

两个框架都有"记住上下文"的能力，但记的**不是同一种东西**：

| 能力 | LangGraph | Agents SDK |
|---|---|---|
| 会话记忆（多轮对话） | 自己写进 State | `Session` 类 |
| 执行快照（可恢复） | Checkpointer | 不在同名 API 里 |
| 中断后从断点续跑 | 支持（见 `/articles/langgraph-checkpoint`） | 需自行实现 |

LangGraph 的 checkpointer 存的是"每一步的 State 快照 + 下一步待执行节点"，所以进程重启后能接着跑——这一点在第 21 篇用两个独立进程验证过。

Agents SDK 的 `Session` 是**对话历史**的载体（实测 `dir(agents)` 里有 `Session`、`OpenAIConversationsSession`、`OpenAIResponsesCompactionSession` 等）。会话历史能让模型"记得之前说过什么"，但它不承诺"进程挂了能从第 3 步继续"。

这个区分是选型的分水岭：

- 需求是"多轮对话有记忆" → 两者都行，SDK 更省事
- 需求是"长流程中断可恢复、支持人工审批" → 优先 LangGraph，或自己在 SDK 之上补一套快照

## 多 Agent 能力

**Agents SDK**：多 Agent 是一等公民。实测 `dir(agents)` 里与 handoff 相关的名字有一整组：`Handoff`、`HandoffCallItem`、`HandoffInputData`、`HandoffInputFilter`、`HandoffOutputItem`、`handoff`、`nest_handoff_history`。也就是说"把控制权移交给另一个 Agent"是框架内建的原语。

**LangGraph**：没有叫 handoff 的概念，但子图（subgraph）可以把一个图当节点塞进另一个图，第 22 篇的 fan-out / fan-in 也能表达"多个 Agent 并行 + 汇总"。代价是 **supervisor 的分发逻辑、终止条件、结果聚合都要自己写**。

一句话概括：**SDK 给你原语，LangGraph 给你积木。** 任务简单时原语更快，任务复杂时积木更自由。

## 可观测性

Agents SDK 内置 tracing，但实测会看到这条提示：

```text
OPENAI_API_KEY is not set, skipping trace export
```

含义很直接：**trace 机制在，但上报要平台凭据**。不想接平台就得自己挂 `TracingProcessor`（实测 `dir(agents)` 里有 `Trace`、`TracingProcessor`、`add_trace_processor`）。

LangGraph 没有内置 trace 上报，常见做法是挂回调或在自己的节点里打结构化日志——灵活，但要自己搭。

对"上线后要查每个请求怎么走的"这类需求，**两边都得自己做一层**，区别只是 SDK 提供了一套更完整的数据结构。

## 开发体验与适用场景

| 场景 | 更合适的选项 |
|---|---|
| 快速做一个对话式助手 | Agents SDK |
| 复杂分支、并行、可恢复长流程 | LangGraph |
| 只用 OpenAI 模型、要现成 tracing | Agents SDK |
| 要接自研或多协议模型 | LangGraph（或自己实现 Model） |

再补充三条来自实测的观察：

**第一，调试体验差异明显。** LangGraph 每一步都能 `get_state()` 打印状态（第 21 篇的 `status` 命令就是干这个的）；SDK 更适合"看 trace 和最终 items"。

**第二，异步模型不同。** LangGraph 的同步节点可以直接 `invoke`；SDK 的 `Runner.run` 是 `async` 的，入口必须 `asyncio.run` 或放进 FastAPI 的异步路由（见 `/articles/fastapi-pydantic`）。

**第三，生态耦合度不同。** SDK 与 `openai` 包深度绑定（本文实测 `openai==3.61.0` 是硬依赖）；LangGraph 与 LangChain 生态绑定但松一些。

## 迁移成本：三条实测建议

**第一，先量"编排层"。** 迁移成本 ≈ 重写编排层 + 适配模型接口。本文的数据是：手写编排 19 行 → LangGraph 26 行，表面只涨 7 行，但**写法完全不同**（要拆 State、拆节点、写路由函数），实际是重写。

**第二，把模型接入方式当成一等公民。** 如果现在用的是 OpenAI 协议，迁到 SDK 几乎零成本；如果用的是自研或第三方协议，迁到 SDK 要写 `Model` 实现（本文 26 行，还是在"不需要流式"的简化前提下）。

**第三，恢复能力不能事后补。** 如果流程里有"等人工审批"、"跑几十分钟"的环节，选错框架的代价不是多写几行，而是**架构级返工**——快照、thread 标识、状态合并规则都要重新设计。

## 结论：按需求选，不按热度选

本文能支撑的结论只有这些，也只说这些：

1. 对**两步工具调用**这种简单任务，三个实现的代码量几乎一样（55/54/54），手写甚至更短。**上框架的理由是能力，不是省代码。**
2. LangGraph 的价值在**显式状态 + 可恢复 + 可画图**；Agents SDK 的价值在**工具 schema 自动生成 + handoff 原语 + 内置 tracing**。
3. 两者对"模型"的假设不同，决定了**接非 OpenAI 协议模型的成本差异**。
4. `Session`（会话记忆）≠ `checkpointer`（执行快照）。选型前先把需求翻译成这两个词中的一个。

没验证的也要说清楚：本文没有测真实 LLM 下的效果差异、没有测高并发下的性能、没有测多 Agent 的实际协作质量。这些都需要另一组实验，而不是从本文的数字外推。

## 常见坑

| 坑 | 后果 |
|---|---|
| 只看代码行数选框架 | 忽略恢复/observability 才是主要差别 |
| 拿 Session 当恢复能力 | 进程重启后流程从头开始 |
| 例外情况没写进对比结论 | 结论换任务就失效 |
| 忽略版本号 | 半年后代码跑不起来 |

## 自测与实践

**自测题**

1. 为什么本文要强调"同 Mock 模型"？如果换成真实 LLM，你会怎么设计对照实验？
2. 本文三个实现的"有效代码行"几乎相同，那框架到底省了什么？请举一个本文任务之外的例子。
3. 为什么 `stream_response` 被设计成抽象方法？这对产品形态有什么隐含要求？
4. 你的业务是"用户上传文档后异步生成报告，中途可人工打回"。按本文口径，该选哪个？理由是哪条实测结论？

**实践任务**

1. 把统一任务扩展成三步（加一个 `apply_coupon` 工具），重跑三个实现，比较行数变化斜率：谁的增长最快？
2. 给 LangGraph 版加 `MemorySaver`，把"跑到第二步中断"做成两个进程，验证恢复；再尝试在 Agents SDK 版上做到同样的事，记录你需要额外写多少代码。
3. 用 `Runner.run(..., stream=True)` 或 LangGraph 的流式接口，比较两者拿到中间事件的代码复杂度。
4. 把本文的行数度量脚本固化进 CI：任何框架升级后重跑，用行数变化做"升级破坏性"的粗筛。
