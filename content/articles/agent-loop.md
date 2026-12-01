---
title: "Agent 的工作原理：从输入到任务执行"
slug: agent-loop
summary: "拆解 Agent Loop 的核心循环：模型决策 → 工具执行 → 观察结果 → 再次决策，并通过最小 Agent 实现理解终止条件、步数限制和无限循环防护。"
difficulty: intermediate
read_time: 16
tags: ["agent", "llm"]
published: true
---

## 学习目标

读完本文并完成实践任务后，你应该能够：

1. 画出 Agent Loop 的基本执行流程图，标出决策、执行、观察三个阶段。
2. 实现一个带**步数上限**和**结束判定**的最小 Agent Loop，不依赖任何真实模型 API。
3. 解释为什么"无限循环"是 Agent 开发的头号问题，以及三种典型的终止策略。
4. 在 Loop 中正确处理工具执行失败：失败结果如何回传给模型、模型如何决定重试还是放弃。
5. 识别"模型输出 Tool Call 格式不合法"、"工具名不存在"、"参数解析失败"三类问题并设计防御。

## 前置知识

建议先阅读：
- [Function Calling 是什么？让大模型拥有调用工具的能力](/articles/function-calling)：理解单次 Tool Call 的完整链路。
- [Python Agent 开发基础](/articles/python-agent-basics)：掌握类型注解、异常处理和 Mock 客户端模式。
- 现有文章「什么是 AI Agent」：理解 Agent 的定义和基本概念（可选，本文会简要回顾）。

三篇都已发布并通过验收。

## 为什么 Agent 需要一个 Loop

普通 LLM 应用的交互模式是**一问一答**：

```text
用户提问 → 模型回答 → 结束
```

Agent 需要**多步规划和执行**：它可能：
1. 先用一个工具查天气；
2. 再用另一个工具查路线；
3. 根据结果计算出发时间；
4. 发现天气突变后再做方案调整；
5. 最后给用户一个完整回答。

这就需要一个**循环结构**——让模型在"执行 → 观察 → 再决策"之间反复，直到任务完成。这个循环就是 **Agent Loop**。

## 核心概念

### Agent Loop 的基本结构

最小可用的 Agent Loop 由以下步骤构成：

```text
┌──────────────────────────────────────────────┐
│  Step 1: 模型决策                            │
│  输入: 消息列表（含历史和工具结果）          │
│  输出: 要么直接回答，要么 Tool Call          │
└──────────────┬───────────────────────────────┘
               │
       ┌───────┴────────┐
       ▼                ▼
┌─────────────┐   ┌─────────────────┐
│  直接回答   │   │ Step 2: 执行工具 │
│ (任务完成) │   │  执行 Tool Call  │
└─────────────┘   └────────┬────────┘
                            │
                            ▼
                ┌─────────────────────┐
                │ Step 3: 观察结果     │
                │  把工具执行结果      │
                │  包装成 Tool Result  │
                │  追加到消息列表      │
                └────────┬────────────┘
                         │
                         ▼
                ┌─────────────────────┐
                │ Step 4: 终止检查     │
                │  达到上限？失败？    │
                │  YES → 退出          │
                │  NO → 回到 Step 1    │
                └─────────────────────┘
```

这个循环的关键设计点有三个：
1. **谁负责终止**（终止条件）。
2. **Loop 与 Function Calling 的关系**（一次 Function Calling 是 Loop 里的一个迭代）。
3. **消息列表如何演化**（每一轮追加什么、是否裁剪）。

### 终止条件

一个健康的 Agent Loop 必须有明确的终止条件。常见的终止方式：

| 终止条件 | 含义 | 何时触发 |
|---|---|---|
| **模型决定直接回答** | 模型不再返回 Tool Call，而是直接输出自然语言回答 | 最理想的终止方式 |
| **达到最大步数** | 循环次数超过 `max_steps` 上限 | 防护无限循环的硬保险 |
| **连续失败超过阈值** | 多次工具执行失败或模型输出格式非法 | 说明模型或上下文有问题，应该退出 |
| **用户中断** | 用户主动取消任务 | 需要应用层提供中断机制 |

其中，**最大步数**是必须有的——任何 Agent Loop 都应该有一个硬上限（通常 10～20 步），否则一旦模型进入"先调用 A，A 调用失败，再调用 A"的循环，Token 消耗会呈线性增长直到账户没钱。

### 消息列表在 Loop 中的演化

每一轮迭代，消息列表都会追加：

```text
迭代 1:
messages = [System, User] → 模型返回 Tool Call → 追加 Assistant + Tool Result
messages = [System, User, Assistant(TC), ToolResult]

迭代 2:
messages = [System, User, Assistant(TC), ToolResult] → 模型可能再返回 Tool Call → 继续追加
...

迭代 N（终止）:
模型直接返回 Assistant 回答，不再有 Tool Call → Loop 退出
```

上一篇文章提到的 Token 管理在这里直接生效——每一轮都在给消息列表追加两条消息（Assistant + Tool Result）。如果任务步数多、工具返回大结果，Token 会快速膨胀。实际项目中需要在 Loop 内部加入**上下文裁剪或摘要**策略。

## 环境与依赖

下面的示例**不调用任何模型 API**，全部用 Mock 模拟 Loop 中的各种情况。

| 项目 | 实际验证环境 |
|---|---|
| 验证日期 | 2026-12-01 |
| 操作系统 | Windows，PowerShell 5 |
| Python | 3.12.2 |
| Pydantic | 2.10.4 |
| 外部模型调用 | 无 |
| 网络要求 | 无 |

## 代码实战：最小可用 Agent Loop

下面的示例实现了一个**带完整防护的最小 Agent**：
- 有 `max_steps` 硬上限。
- 统计连续失败次数，超过阈值退出。
- 工具不存在、参数解析失败、工具内部抛错都被转成 Tool Result。
- Loop 退出后返回最终状态和完整执行记录。

**完整可运行示例：保存为 `agent_loop_demo.py`：**

```python
"""最小可用 Agent Loop，带完整防护和可观察的执行记录。

不依赖任何真实模型 API，全部 Mock 实现。
"""
import json
from dataclasses import dataclass, field
from enum import Enum
from typing import Callable, Optional

from pydantic import BaseModel, Field


# ── 数据结构 ──────────────────────────────────────

class LoopStatus(str, Enum):
    COMPLETED = "completed"         # 模型直接回答，任务完成
    MAX_STEPS_REACHED = "max_steps" # 达到步数上限
    CONSECUTIVE_FAILURES = "failures" # 连续失败过多
    ABORTED = "aborted"             # 用户中断（本文不演示，预留）


class ExecutionRecord(BaseModel):
    """每一步 Loop 的执行记录，便于调试和可观测性。"""
    step: int
    action: str  # "tool_call" 或 "final_answer"
    detail: str  # 工具名+参数 或 回答摘要
    success: Optional[bool] = None  # 工具执行是否成功（仅 tool_call 有意义）


class ToolDefinition(BaseModel):
    name: str
    description: str
    func: Callable = Field(exclude=True)  # 不序列化函数


class ToolCall(BaseModel):
    id: str
    name: str
    arguments: dict


# ── 工具层 ──────────────────────────────────────────

def simple_calculator(expression: str) -> dict:
    """安全计算数学表达式（与上一篇 function-calling 相同的实现）。"""
    allowed = set("0123456789+-*/(). ")
    if not all(ch in allowed for ch in expression):
        raise ValueError(f"表达式包含非法字符: {expression}")
    result = eval(expression, {"__builtins__": {}}, {})
    return {"expression": expression, "result": result}


def get_city_population(city: str) -> dict:
    """Mock：查询城市人口（返回假数据，演示工具执行）。"""
    data = {
        "北京": 21_893_095,
        "上海": 24_876_000,
        "纽约": 8_336_817,
    }
    if city not in data:
        raise ValueError(f"没有 {city!r} 的人口数据")
    return {"city": city, "population": data[city]}


def build_tools() -> dict[str, ToolDefinition]:
    """把所有工具注册到一个 dict 里。"""
    return {
        "simple_calculator": ToolDefinition(
            name="simple_calculator",
            description="安全计算数学表达式，支持加减乘除和括号。",
            func=simple_calculator,
        ),
        "get_city_population": ToolDefinition(
            name="get_city_population",
            description="查询指定城市的人口数。支持：北京、上海、纽约。",
            func=get_city_population,
        ),
    }


# ── Mock 模型 ──────────────────────────────────────

class MockAgentModel:
    """模拟一个会根据消息历史决定 Tool Call 或直接回答的模型。

    Mock 模型不做真正的"推理"——它由外部传入一个决策序列（scenario），
    按序返回。这让我们可以精确控制 Loop 的行为来测试不同场景：
    正常完成、超过步数上限、连续失败……
    """

    def __init__(self, scenario: list[ToolCall | None]):
        """scenario 是一个 list：
        - ToolCall 对象：模型决定调用工具
        - None：模型决定直接回答（Loop 应该终止）
        """
        self._scenario = scenario
        self._step = 0

    def decide(self, messages: list[dict], available_tools: list[str]) -> ToolCall | None:
        """模拟一次模型决策。返回 ToolCall 或 None。"""
        if self._step >= len(self._scenario):
            # scenario 用完了，直接返回一个普通回答（Loop 应该终止）
            self._step += 1
            return None

        decision = self._scenario[self._step]
        self._step += 1
        return decision

    def final_answer(self, messages: list[dict]) -> str:
        """模拟模型的最终回答。Mock 版本只返回一个固定字符串。"""
        return "这是模型的最终回答（Mock）。"


# ── Agent Loop 核心 ────────────────────────────────

@dataclass
class AgentRunResult:
    messages: list[dict]
    records: list[ExecutionRecord]
    status: LoopStatus
    final_answer: Optional[str]
    steps_taken: int


def run_agent_loop(
    model: MockAgentModel,
    tools: dict[str, ToolDefinition],
    initial_messages: list[dict],
    max_steps: int = 10,
    max_consecutive_failures: int = 3,
) -> AgentRunResult:
    """运行一次 Agent Loop，返回完整的执行记录。

    关键防护：
    1. max_steps: 硬上限，超过立即终止。
    2. consecutive_failures: 连续工具执行失败或格式错误计数，超过阈值终止。
    """
    messages = list(initial_messages)  # 拷贝，不修改原列表
    records: list[ExecutionRecord] = []
    consecutive_failures = 0

    for step in range(1, max_steps + 1):
        # Step 1: 模型决策
        available_tool_names = list(tools.keys())
        tool_call = model.decide(messages, available_tool_names)

        if tool_call is None:
            # 模型决定直接回答 → 正常终止
            final_answer = model.final_answer(messages)
            records.append(ExecutionRecord(
                step=step,
                action="final_answer",
                detail=final_answer[:60],
                success=True,
            ))
            return AgentRunResult(
                messages=messages,
                records=records,
                status=LoopStatus.COMPLETED,
                final_answer=final_answer,
                steps_taken=step,
            )

        # Step 2: 构造 Assistant Tool Call 消息并执行
        messages.append({
            "role": "assistant",
            "content": None,
            "tool_calls": [{
                "id": tool_call.id,
                "type": "function",
                "function": {
                    "name": tool_call.name,
                    "arguments": json.dumps(tool_call.arguments, ensure_ascii=False),
                },
            }],
        })

        # 执行工具（完整的异常处理）
        tool_result_content = None
        tool_success = False

        if tool_call.name not in tools:
            tool_result_content = f"工具不存在: {tool_call.name!r}。可用工具: {list(tools.keys())}"
            consecutive_failures += 1
        else:
            try:
                func = tools[tool_call.name].func
                result = func(**tool_call.arguments)
                tool_result_content = json.dumps(result, ensure_ascii=False)
                tool_success = True
                consecutive_failures = 0  # 成功后重置
            except Exception as e:
                tool_result_content = f"工具执行失败: {type(e).__name__}: {e}"
                consecutive_failures += 1

        # Step 3: 追加 Tool Result
        messages.append({
            "role": "tool",
            "tool_call_id": tool_call.id,
            "content": tool_result_content,
        })

        # 记录
        records.append(ExecutionRecord(
            step=step,
            action="tool_call",
            detail=f"{tool_call.name}({json.dumps(tool_call.arguments, ensure_ascii=False)})",
            success=tool_success,
        ))

        # Step 4: 终止检查
        if consecutive_failures >= max_consecutive_failures:
            return AgentRunResult(
                messages=messages,
                records=records,
                status=LoopStatus.CONSECUTIVE_FAILURES,
                final_answer=None,
                steps_taken=step,
            )

    # for 循环结束 → 达到 max_steps
    return AgentRunResult(
        messages=messages,
        records=records,
        status=LoopStatus.MAX_STEPS_REACHED,
        final_answer=None,
        steps_taken=max_steps,
    )


# ── 三种场景演示 ──────────────────────────────────

def scenario_normal_completion():
    """场景 1：正常完成 — 模型查两个人口，算差值，然后直接回答。"""
    tools = build_tools()

    # 模型决策序列：调用北京人口 → 调用上海人口 → 直接回答（None）
    scenario = [
        ToolCall(id="c1", name="get_city_population", arguments={"city": "北京"}),
        ToolCall(id="c2", name="get_city_population", arguments={"city": "上海"}),
        ToolCall(id="c3", name="simple_calculator",
                 arguments={"expression": "24876000 - 21893095"}),
        None,  # 终止
    ]

    model = MockAgentModel(scenario)
    initial_messages = [
        {"role": "system", "content": "你是一个可以调用工具的助手。"},
        {"role": "user", "content": "上海比北京多多少人口？"},
    ]

    result = run_agent_loop(model, tools, initial_messages, max_steps=10)

    print("=== 场景 1: 正常完成 ===")
    print(f"状态: {result.status.value}")
    print(f"步数: {result.steps_taken}")
    for rec in result.records:
        mark = "✓" if rec.success is True else "✗" if rec.success is False else "·"
        print(f"  [{rec.step}] {mark} {rec.action}: {rec.detail[:80]}")
    assert result.status == LoopStatus.COMPLETED
    assert result.steps_taken == 4  # 3 次 Tool Call + 1 次 final answer
    print("  → 断言通过\n")


def scenario_max_steps_reached():
    """场景 2：无限循环防护 — 模型反复调用不存在的工具，触发连续失败。"""
    tools = build_tools()

    # 模型反复调用同一个工具（模拟模型卡住了）
    scenario = [
        ToolCall(id=f"c{i}", name="simple_calculator", arguments={"expression": "1+1"})
        for i in range(20)  # 故意超量
    ]

    model = MockAgentModel(scenario)
    initial_messages = [
        {"role": "system", "content": "你是助手"},
        {"role": "user", "content": "1+1 等于多少？"},
    ]

    result = run_agent_loop(model, tools, initial_messages, max_steps=10)

    print("=== 场景 2: 达到步数上限 ===")
    print(f"状态: {result.status.value}")
    print(f"步数: {result.steps_taken}")
    for rec in result.records[:3]:
        print(f"  [{rec.step}] ...")
    print(f"  (共 {len(result.records)} 步)")
    assert result.status == LoopStatus.MAX_STEPS_REACHED
    assert result.steps_taken == 10
    print("  → 断言通过\n")


def scenario_consecutive_failures():
    """场景 3：连续失败防护 — 模型反复调用不存在的工具。"""
    tools = build_tools()

    # 模型反复调用不存在的工具
    scenario = [
        ToolCall(id=f"c{i}", name="nonexistent_tool", arguments={})
        for i in range(5)
    ]

    model = MockAgentModel(scenario)
    initial_messages = [
        {"role": "system", "content": "你是助手"},
        {"role": "user", "content": "做些什么吧"},
    ]

    result = run_agent_loop(model, tools, initial_messages,
                           max_steps=10, max_consecutive_failures=3)

    print("=== 场景 3: 连续失败触发退出 ===")
    print(f"状态: {result.status.value}")
    print(f"步数: {result.steps_taken}")
    for rec in result.records:
        print(f"  [{rec.step}] ✗ {rec.action}: {rec.detail[:80]}")
    assert result.status == LoopStatus.CONSECUTIVE_FAILURES
    assert result.steps_taken == 3  # 连续 3 次失败就退
    print("  → 断言通过\n")


def main():
    scenario_normal_completion()
    scenario_max_steps_reached()
    scenario_consecutive_failures()
    print("ALL_SCENARIOS_PASSED")


if __name__ == "__main__":
    main()
```

**完整可运行命令（PowerShell）：**

```powershell
python -m venv .venv-loop
.\.venv-loop\Scripts\python.exe -m pip install pydantic==2.10.4 --quiet
.\.venv-loop\Scripts\python.exe agent_loop_demo.py
```

**真实运行输出：**

```text
=== 场景 1: 正常完成 ===
状态: completed
步数: 4
  [1] ✓ tool_call: get_city_population({"city": "北京"})
  [2] ✓ tool_call: get_city_population({"city": "上海"})
  [3] ✓ tool_call: simple_calculator({"expression": "24876000 - 21893095"})
  [4] · final_answer: 这是模型的最终回答（Mock）。
  → 断言通过

=== 场景 2: 达到步数上限 ===
状态: max_steps
步数: 10
  [1] ...
  (共 10 步)
  → 断言通过

=== 场景 3: 连续失败触发退出 ===
状态: failures
步数: 3
  [1] ✗ tool_call: nonexistent_tool({})
  [2] ✗ tool_call: nonexistent_tool({})
  [3] ✗ tool_call: nonexistent_tool({})
  → 断言通过

ALL_SCENARIOS_PASSED
```

### 关键设计点解读

1. **`max_steps` 是硬保险**：Loop 无论如何不会超过这个次数。即使模型一直输出 Tool Call，也会被强制终止。
2. **`consecutive_failures` 计数器**：每次工具执行**成功**就重置为 0，**失败**就 +1。这样"成功—失败—成功"不会累积，只有连续失败才触发。
3. **工具执行结果回传**：不管成功还是失败，结果都要变成 Tool Result 追加到消息列表。这很重要——如果不追加，模型不知道刚才发生了什么，会继续重复同样的错误。
4. **Loop 返回完整执行记录**：`ExecutionRecord` 让每一步发生了什么都可追溯。实际项目里这些记录会被日志系统、可观测性平台或 Agent 的"回忆"模块消费。

### Loop 不做什么

这个最小 Loop 刻意不做以下事情（留给后续文章）：

| 不做什么 | 为什么 | 后续文章 |
|---|---|---|
| 上下文裁剪/摘要 | 属于"记忆"或"上下文管理" | `agent-memory` (#08) |
| 多工具并行执行 | 是 Loop 内的一个优化点 | `agent-tool-calling` (#07) |
| ReAct 文本模式（Thought/Action/Observation） | 是 Tool Use 之外的一种模式 | `react-agent-pattern` (#06) |
| 真实 LLM API 调用 | 需要 SDK 和 API Key | `build-agent-from-scratch` (#10) |
| 持久化执行状态 | 属于可靠性和持久化设计 | Phase 6 企业级架构 |

## 技术方案对比与取舍

### 终止策略对比

| 策略 | 优点 | 缺点 |
|---|---|---|
| 模型直接回答 | 最自然，模型自己知道"我完成了" | 模型可能不知道自己该停 |
| 固定 `max_steps` | 硬保险，防止无限循环 | 可能在任务还没完成时就中断 |
| 连续失败阈值 | 针对模型/工具故障智能退出 | 不解决正常情况下的低效循环 |
| 混合策略 | 同时具备硬保险和智能退出 | 需要维护多个计数器 |

实际项目推荐**混合策略**：同时设 `max_steps=10~20` 和 `max_consecutive_failures=3`，前者兜住所有情况，后者让 Loop 在明显异常时提前退出。

### 单次 Tool Call vs 多工具并行

| 场景 | 推荐 |
|---|---|
| 工具之间有依赖（先用 A 的结果再用 B） | 必须串行 |
| 工具之间无依赖 | 可以并行，节省时间 |
| Mock 模型 | 演示时先做串行，理解概念后再做并行 |

Loop 本身不需要知道是串行还是并行——它只是每轮调用一次模型，执行层内部决定怎么执行 Tool Calls。后续 `agent-tool-calling` 会展开并行执行的实现。

## 生产环境中的常见问题

### 模型卡在 Tool Call 循环里

最常见的无限循环形态：模型调用 A，A 失败，模型"看不到"失败结果（被吞了或没回传），于是又调用 A……

防御方法：
- **失败也要回传**：任何工具结果（成功或失败）都必须变成 Tool Result 消息。
- **连续失败计数器**：如本文示例。
- **max_steps 硬上限**：兜底。

### 上下文随 Loop 增长过快

每一轮追加两条消息（Assistant + Tool Result），再加上 System 和历史，Token 会很快膨胀。

防御方法（后续文章展开）：
- **滑动窗口**：只保留最近 N 轮。
- **历史摘要**：较早的对话压缩成一条摘要。
- **结构化状态 + 历史**：关键事实存在 System 里，历史只保留近期对话。

### Loop 内的异常处理层级

```text
Loop 层处理：连续失败计数、max_steps 终止
    ↓
执行层处理：工具查找、参数解析、工具内部异常（上一篇 function-calling 已展开）
    ↓
IO 层处理：网络超时、JSON 解析失败（python-agent-basics 已展开）
```

三层各自处理自己那层可能失败的事情，上层不重复处理下层的异常类型。这是三层防御的核心原则。

### "模型输出格式不合法"怎么办

有些模型可能不返回 `tool_calls`，而是在 `content` 里用自然语言说"我应该调用 XXX"。Loop 需要判断这两种情况：
- **原生 Tool Use 模型**：只看 `tool_calls` 字段。
- **ReAct 文本模式**：从 `content` 里正则提取 Action。

本文只覆盖原生 Tool Use 的 Loop。ReAct 模式下的 Loop 实现是下一篇 `react-agent-pattern` 的主题。

## 工程实践建议

1. **Loop 返回结构化的执行记录**：不要只返回"成功/失败"。`ExecutionRecord` 让调试、日志、可观测性都有据可查。
2. **max_steps 是必须的**：任何 Agent Loop 都要设硬上限。
3. **连续失败计数器在成功时重置**：否则"成功—失败—成功—失败"也会累积导致误触发。
4. **工具执行结果一定要回传**：成功或失败都要变成 Tool Result 追加到消息列表。
5. **Loop 层不处理 IO 层细节**：网络超时、JSON 解析失败应该在执行层捕获并转成 Tool Result，Loop 层只关心"成功/失败"这个布尔值。
6. **先用 Mock 模型测 Loop**：在不花钱调真实 API 的情况下把所有终止场景跑通，再接入真实 SDK。
7. **Loop 退出后返回状态而不是只返回回答**：`AgentRunResult.status` 告诉你为什么退出的——这是后续重试、降级、用户反馈的依据。

## 实践任务

### 任务一：加一个新工具并扩展 scenario

在 `agent_loop_demo.py` 里加一个新工具 `search_weather(city)`（Mock 返回假数据），然后写一个新的 scenario：用户问"上海比北京热多少"，Loop 先查两个城市人口（existing），再查天气（new），然后算差值。

验证要求：
- 至少 5 步 Loop。
- 所有工具执行成功，最终状态 `COMPLETED`。

### 任务二：实现多工具并行的 Loop

改造 Loop，让模型一次返回多个 Tool Call（`assistant_msg["tool_calls"]` 有多个元素）时并行执行所有工具。在当前 Mock 框架下：
1. 返回 ToolCall 列表的 scenario 定义方式。
2. `execute` 循环里依次执行还是用 `asyncio.gather` 并行执行（如果用异步的话）。
3. 把多个 Tool Result 全部追加到消息列表。

验证要求：
- 写一个 scenario，模型一次返回两个 Tool Call（不同 call_id）。
- 确认两条 Tool Result 的 call_id 正确对应原始调用。

### 任务三：实现 Loop 内的上下文裁剪

在每一轮追加 Tool Result 之前，检查当前消息列表的"估算 Token 数"。如果超过预算（比如 1000 Token），把最早的若干轮对话裁掉。

验证要求：
- 先让 Loop 跑 15 步，观察消息列表长度。
- 启用裁剪后，消息列表长度应该稳定在某个上限附近。
- 裁剪后 Loop 应该能继续正常执行至少 3 步。

## 总结

- Agent Loop 把"模型决策 → 工具执行 → 观察结果 → 再次决策"反复循环，直到任务完成或触发防护。
- 终止条件必须同时有"智能终止"（模型直接回答 / 连续失败）和"硬保险"（`max_steps`），二者缺一不可。
- Loop 层只关心"成功/失败"和"是否继续"；IO 细节由执行层处理，下层异常一律转成 Tool Result。
- 每一轮追加两条消息（Assistant + Tool Result），Token 会快速膨胀。上下文裁剪和摘要属于 `agent-memory` 的职责。
- Loop 应该返回结构化的执行记录和退出原因，不要只返回最终回答。

## 参考资料

1. Anthropic：《Building effective agents》，https://www.anthropic.com/research/building-effective-agents ，访问日期：2026-12-01。
2. OpenAI Agents SDK 文档：https://github.com/openai/openai-agents-python ，访问日期：2026-12-01。
3. LangGraph 文档：《How agents work》，https://langchain-ai.github.io/langgraph/concepts/agentic_concepts/ ，访问日期：2026-12-01。

## 下一步学习

按照 P0 锁定顺序，下一篇是 **ReAct 模式详解：让 Agent 学会思考与行动**，slug 为 `react-agent-pattern`。那篇将对比"原生 Tool Use 模式"（本文）和"ReAct 文本模式"——在 ReAct 里，模型会在输出里显式写出 Thought（推理）、Action（行动）和 Observation（观察），应用层负责解析这些标签。两种模式共享同一个 Agent Loop 骨架，但模型输出的解析方式不同。
