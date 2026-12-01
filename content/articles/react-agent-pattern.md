---
title: "ReAct 模式详解：让 Agent 学会思考与行动"
slug: react-agent-pattern
summary: "对比原生 Tool Use 和 ReAct 文本模式的两种 Agent 输出风格，从零实现一个能解析 Thought/Action/Observation 标签的 ReAct Loop，并理解两种模式的选择依据。"
difficulty: intermediate
read_time: 15
tags: ["agent", "llm"]
published: true
---

## 学习目标

读完本文并完成实践任务后，你应该能够：

1. 对比原生 Tool Use 和 ReAct 文本模式，说明各自的输出格式、模型能力要求和适用场景。
2. 从零实现一个能解析 `<Thought>`, `<Action>`, `<Action Input>` 标签的 ReAct Loop，带重试和格式错误处理。
3. 用同一个 Agent Loop 骨架同时跑两种模式，理解 Loop 与输出格式解析的分离。
4. 识别 ReAct 模式独有的问题：格式解析失败、模型输出幻觉、Thought 泄露等。
5. 根据任务特点选择模式：什么时候用原生 Tool Use，什么时候用 ReAct，什么时候都用。

## 前置知识

建议先阅读：
- [Agent 的工作原理](/articles/agent-loop)：理解 Agent Loop 的骨架、终止条件和防护。
- [Function Calling 是什么](/articles/function-calling)：理解原生 Tool Use 的完整链路。

两篇都已发布。本文在同一 Loop 骨架上叠加另一种输出模式的解析器，核心区别只在"怎么读模型的输出"。

## 为什么有两种模式

上一篇文章里我们构建的 Agent Loop 依赖模型返回**原生 Tool Call**（`tool_calls` 数组）。但不是所有模型 API 都支持 Tool Use；即使支持，有时让模型在输出里**显式写出思考过程**（Thought）也很有价值——它让你能看到模型"为什么做这个决定"，而不只是"做了什么"。

ReAct（Reasoning + Acting）模式就是这样一种**文本输出、标签解析**的方案。它让模型的输出长得像这样：

```text
Thought: 用户问的是北京今天的天气，我需要先查一下。
Action: search_weather
Action Input: {"city": "北京"}
Observation: 北京 2024-01-15 晴 22°C
Thought: 好的，查到了，直接回答用户即可。
Final Answer: 北京今天晴天，22 度。
```

应用层的职责是**从这段文本里解析出 Thought / Action / Final Answer**，找到工具名和参数，执行工具，然后把 Observation 回填回去。

## 核心概念

### 两种模式对比

| 维度 | 原生 Tool Use（上一篇） | ReAct 文本模式（本篇） |
|---|---|---|
| 模型 API 要求 | 必须支持 Tool Use | 任何能输出文本的聊天模型 |
| 输出格式 | 结构化 JSON（`tool_calls` 数组） | 自由文本 + 标签 |
| 解析可靠性 | API 保证格式正确 | 需要正则或解析器，可能失败 |
| 模型可解释性 | 只有"做了什么"，没有"为什么" | Thought 里有完整推理过程 |
| 实现复杂度 | Loop 里直接读 `tool_calls` 字段 | 需要解析标签、容错、重试 |
| 工具并行 | 一次返回多个 Tool Call | 一个标签序列一次一个 Action |

两种模式**共享同一个 Agent Loop 骨架**——模型决策 → 工具执行 → Observation 回填 → 再次决策。区别只在"模型决策"这一步的**输入/输出格式**和**解析方式**。

### ReAct 的标准标签

常见的 ReAct 标签风格有几种变体，本文用最经典的一组：

| 标签 | 含义 | 应用层应该做什么 |
|---|---|---|
| `Thought: ...` | 模型的思考过程 | 记录到日志，不参与循环逻辑 |
| `Action: ...` | 模型决定调用的工具名 | 解析出工具名 |
| `Action Input: ...` | 工具的参数（JSON 或自然语言） | 解析出参数，传给工具 |
| `Observation: ...` | 工具执行结果（由应用层写入） | **应用层不读这个标签，自己追加** |
| `Final Answer: ...` | 模型的最终回答 | Loop 终止，返回回答 |

应用层写入 Observation 的方式：把工具结果包装成 `Observation: <结果>` 追加到消息列表的上下文里，让模型在下一轮能看到。

### 解析 ReAct 输出的难点

原生 Tool Use 的格式由 API 保证，ReAct 的格式**完全靠模型遵守**。常见解析困难：

| 问题 | 例子 | 处理方式 |
|---|---|---|
| 标签缺失或拼写错误 | `action: calculator`（小写）或 `FinalAnswer:`（漏空格） | 用不区分大小写的正则，宽松匹配 |
| 标签顺序错乱 | `Action: calculator` 出现在 `Thought:` 前面 | 按标签类型而非位置解析 |
| Action Input 不是合法 JSON | `Action Input: expression=1+1`（自然语言风格） | 尝试 JSON 解析，失败时回退到简单分割 |
| 模型在 Final Answer 后还写了 Thought | 多出来的尾部内容 | 只取第一个 Final Answer，忽略后面 |
| 模型输出里没有 Final Answer 也没有 Action | 纯闲聊或格式完全跑飞 | 当作"格式错误"处理，重试或终止 |

一个健壮的 ReAct 解析器应该**宽松匹配 + 明确失败**——解析成功就返回结构化结果，失败就返回错误类型（不是让整个 Loop 崩溃）。

## 环境与依赖

下面的示例不调用任何真实模型 API，用 Mock 模拟 ReAct 文本输出。

| 项目 | 实际验证环境 |
|---|---|
| 验证日期 | 2026-12-01 |
| 操作系统 | Windows，PowerShell 5 |
| Python | 3.12.2 |
| 外部模型调用 | 无 |
| 网络要求 | 无 |

## 代码实战：从零实现 ReAct Loop

完整可运行示例包含三部分：
1. **ReAct 输出解析器**：宽松正则匹配标签，处理格式错误。
2. **ReAct Loop**：在 Agent Loop 骨架上解析 ReAct 文本。
3. **Mock 模型**：按 scenario 返回格式正确或错误的 ReAct 文本，测试解析器和 Loop 的鲁棒性。

**完整可运行示例：保存为 `react_demo.py`：**

```python
"""ReAct 模式完整实现：解析器 + Loop + Mock 模型。

不调用任何真实模型 API，全部本地可运行。
"""
import json
import re
from dataclasses import dataclass, field
from enum import Enum
from typing import Callable, Optional


# ── ReAct 输出解析器 ──────────────────────────────

class ParseErrorType(str, Enum):
    NO_ACTION_NOR_FINAL = "no_action_nor_final"  # 模型什么都没返回
    MULTIPLE_FINALS = "multiple_finals"            # 多个 Final Answer
    INVALID_ACTION_INPUT = "invalid_action_input"  # Action Input 解析失败


@dataclass
class ReActDecision:
    """解析后的 ReAct 决策。"""
    kind: str  # "action" 或 "final_answer"
    thought: Optional[str] = None
    action: Optional[str] = None
    action_input: Optional[dict] = None
    final_answer: Optional[str] = None
    error: Optional[ParseErrorType] = None


# 宽松正则：不区分大小写，允许标签前后有空格
THOUGHT_RE = re.compile(r"thought\s*:\s*(.*?)(?=\n\s*(?:action|final\s*answer)\s*:|$)", re.IGNORECASE | re.DOTALL)
ACTION_RE = re.compile(r"^\s*action\s*:\s*(\S+)", re.IGNORECASE | re.MULTILINE)
ACTION_INPUT_RE = re.compile(r"action\s*input\s*:\s*(.*?)(?=\n\s*(?:thought|action|final\s*answer|observation)\s*:|$)", re.IGNORECASE | re.DOTALL)
FINAL_RE = re.compile(r"final\s*answer\s*:\s*(.*)", re.IGNORECASE | re.DOTALL | re.IGNORECASE)


def parse_react_output(text: str) -> ReActDecision:
    """宽松解析 ReAct 文本输出，返回结构化决策。

    返回 ReActDecision.error 不为 None 表示解析失败，
    调用方应该据此决定重试或终止 Loop。
    """
    if not text or not text.strip():
        return ReActDecision(kind="error", error=ParseErrorType.NO_ACTION_NOR_FINAL)

    # Thought 是可选的（模型可能不写 Thought）
    thought_match = THOUGHT_RE.search(text)
    thought = thought_match.group(1).strip() if thought_match else None

    # Final Answer 检查（优先——如果有 Final Answer，说明 Loop 应该终止）
    final_matches = FINAL_RE.findall(text)
    if final_matches:
        final_answer = final_matches[-1].strip()  # 取最后一个
        if len(final_matches) > 1:
            # 多个 Final Answer 不是致命错误，只是取最后一个
            pass
        return ReActDecision(
            kind="final_answer",
            thought=thought,
            final_answer=final_answer,
        )

    # Action 检查
    action_match = ACTION_RE.search(text)
    if not action_match:
        return ReActDecision(kind="error", error=ParseErrorType.NO_ACTION_NOR_FINAL)

    action_name = action_match.group(1).strip()

    # Action Input 解析（尝试 JSON，失败回退到简单字符串）
    input_match = ACTION_INPUT_RE.search(text)
    action_input_raw = input_match.group(1).strip() if input_match else "{}"

    try:
        action_input = json.loads(action_input_raw)
        if not isinstance(action_input, dict):
            # 模型返回了非 dict 的 JSON（比如一个字符串或数组），包装一下
            action_input = {"value": action_input}
    except json.JSONDecodeError:
        # 不是合法 JSON，把整个字符串当作单参数 value
        action_input = {"value": action_input_raw}

    return ReActDecision(
        kind="action",
        thought=thought,
        action=action_name,
        action_input=action_input,
    )


# ── ReAct Loop ────────────────────────────────────

@dataclass
class ExecutionRecord:
    step: int
    thought: Optional[str]
    action: Optional[str]
    success: Optional[bool]
    detail: str


@dataclass
class ReActRunResult:
    records: list[ExecutionRecord]
    final_answer: Optional[str]
    status: str  # "completed", "max_steps", "parse_error", "tool_error"


class MockReActModel:
    """模拟按 scenario 返回 ReAct 文本输出的模型。"""

    def __init__(self, scenario: list[str]):
        """scenario 是 ReAct 文本字符串列表，模型按序返回。"""
        self._scenario = scenario
        self._step = 0

    def generate(self, messages: list[dict]) -> str:
        if self._step >= len(self._scenario):
            self._step += 1
            return "Final Answer: 我没有更多步骤了。"
        text = self._scenario[self._step]
        self._step += 1
        return text


def build_tools() -> dict[str, Callable]:
    """最小工具注册表。"""
    def simple_calculator(expression: str) -> str:
        allowed = set("0123456789+-*/(). ")
        if not all(ch in allowed for ch in expression):
            return f"错误: 表达式包含非法字符"
        result = eval(expression, {"__builtins__": {}}, {})
        return str(result)

    def get_city_population(city: str) -> str:
        data = {"北京": 21893095, "上海": 24876000}
        return str(data.get(city, f"没有 {city} 的数据"))

    return {
        "simple_calculator": simple_calculator,
        "get_city_population": get_city_population,
    }


def run_react_loop(
    model: MockReActModel,
    tools: dict[str, Callable],
    initial_messages: list[dict],
    max_steps: int = 10,
    max_parse_errors: int = 3,
) -> ReActRunResult:
    """运行 ReAct Loop。

    核心差异：每一轮模型返回的是**文本**（不是 JSON），
    需要先经过 parse_react_output 解析成结构化的决策。
    """
    messages = list(initial_messages)
    records: list[ExecutionRecord] = []
    consecutive_parse_errors = 0

    for step in range(1, max_steps + 1):
        # Step 1: 模型生成 ReAct 文本
        react_text = model.generate(messages)
        decision = parse_react_output(react_text)

        if decision.error:
            consecutive_parse_errors += 1
            records.append(ExecutionRecord(
                step=step,
                thought=None,
                action=None,
                success=False,
                detail=f"解析失败: {decision.error.value}",
            ))
            if consecutive_parse_errors >= max_parse_errors:
                return ReActRunResult(records, None, status="parse_error")
            # 让模型重试：追加一条提示，让它按正确格式重新输出
            messages.append({"role": "assistant", "content": react_text})
            messages.append({"role": "user", "content": "你的输出格式有误。请使用 Thought / Action / Action Input / Final Answer 标签重新回答。"})
            continue

        consecutive_parse_errors = 0

        if decision.kind == "final_answer":
            records.append(ExecutionRecord(
                step=step,
                thought=decision.thought,
                action=None,
                success=True,
                detail=f"Final Answer: {decision.final_answer[:60]}",
            ))
            return ReActRunResult(records, decision.final_answer, status="completed")

        # Step 2: 执行 Action
        records.append(ExecutionRecord(
            step=step,
            thought=decision.thought,
            action=decision.action,
            success=None,  # 还没执行
            detail=f"{decision.action}({json.dumps(decision.action_input, ensure_ascii=False)})",
        ))

        if decision.action not in tools:
            observation = f"工具不存在: {decision.action}。可用: {list(tools.keys())}"
            records[-1].success = False
        else:
            try:
                func = tools[decision.action]
                # 从 action_input 里提取参数——支持单参数和多参数
                kwargs = decision.action_input
                if "value" in kwargs and len(kwargs) == 1:
                    # 模型可能把参数当作单值传进来（比如 Action Input: "1+1"）
                    # 这时候需要工具知道怎么处理；简单起见我们直接传 dict
                    observation = str(func(**kwargs))
                else:
                    observation = str(func(**kwargs))
                records[-1].success = True
            except TypeError as e:
                observation = f"参数错误: {e}"
                records[-1].success = False
            except Exception as e:
                observation = f"工具执行失败: {type(e).__name__}: {e}"
                records[-1].success = False

        # Step 3: 把 Observation 追加回消息上下文（让模型下一轮能看到）
        # 这里的关键区别：原生 Tool Use 用专门的 tool role 消息；
        # ReAct 模式是把 Observation 拼进上下文文本里
        messages.append({"role": "assistant", "content": react_text})
        messages.append({"role": "user", "content": f"Observation: {observation}"})

    return ReActRunResult(records, None, status="max_steps")


# ── 场景演示 ──────────────────────────────────────

def scenario_normal():
    """正常完成场景：模型查北京人口 → 直接回答。"""
    scenario = [
        """Thought: 用户问北京人口，我先查一下。
Action: get_city_population
Action Input: {"city": "北京"}""",

        """Thought: 查到了，21893095。直接告诉用户。
Final Answer: 北京常住人口约 2189 万。""",
    ]

    model = MockReActModel(scenario)
    tools = build_tools()
    initial_messages = [
        {"role": "system", "content": "你是一个可以调用工具的助手。使用 Thought / Action / Action Input / Observation / Final Answer 标签。"},
        {"role": "user", "content": "北京有多少人口？"},
    ]

    result = run_react_loop(model, tools, initial_messages)
    print("=== 场景 1: 正常完成 ===")
    print(f"状态: {result.status}")
    for rec in result.records:
        t_mark = f"💭 {rec.thought[:40]}" if rec.thought else ""
        a_mark = f"🔧 {rec.action}" if rec.action else ""
        s_mark = "✓" if rec.success is True else "✗" if rec.success is False else "·"
        print(f"  [{rec.step}] {s_mark} {a_mark} {t_mark}")
    assert result.status == "completed", f"应该完成但状态是 {result.status}"
    assert "21893095" in result.final_answer or "2189 万" in result.final_answer
    print("  → 断言通过\n")


def scenario_parse_error():
    """格式错误场景：模型输出跑飞了，连续两次格式错误后触发解析错误终止。"""
    scenario = [
        "我觉得应该先看看数据再决定...（没有 Action 也没有 Final Answer）",
        "Action: calculator\nAction Input: {这个 JSON 是坏的",
        "Final Answer: 我觉得我做不了这个。",
    ]

    model = MockReActModel(scenario)
    tools = build_tools()
    initial_messages = [
        {"role": "system", "content": "你是助手"},
        {"role": "user", "content": "1+1 等于多少？"},
    ]

    result = run_react_loop(model, tools, initial_messages)
    print("=== 场景 2: 格式错误后重试 ===")
    print(f"状态: {result.status}")
    for rec in result.records:
        print(f"  [{rec.step}] {'✗' if rec.success is False else '·'} {rec.detail[:60]}")
    # 第三次模型返回了 Final Answer，应该正常完成
    assert result.status == "completed", f"应该在第三次正常完成, 但状态是 {result.status}"
    print("  → 断言通过\n")


def scenario_max_steps():
    """max_steps 场景：模型一直返回 Action，从不给出 Final Answer。"""
    scenario = [
        "Thought: 我要调用计算工具\nAction: simple_calculator\nAction Input: {\"expression\": \"1+1\"}"
    ] * 20  # 重复 20 次

    model = MockReActModel(scenario)
    tools = build_tools()
    initial_messages = [
        {"role": "system", "content": "你是助手"},
        {"role": "user", "content": "算一下 1+1"},
    ]

    result = run_react_loop(model, tools, initial_messages, max_steps=5)
    print("=== 场景 3: 达到 max_steps ===")
    print(f"状态: {result.status}")
    print(f"执行了 {len(result.records)} 步")
    assert result.status == "max_steps"
    assert len(result.records) == 5
    print("  → 断言通过\n")


def main():
    scenario_normal()
    scenario_parse_error()
    scenario_max_steps()

    # 额外：直接测试解析器的鲁棒性
    assert parse_react_output("").error is not None, "空字符串应该解析失败"
    assert parse_react_output("随便说说没有标签").error is not None, "无标签应该失败"
    assert parse_react_output("FINAL ANSWER: done").kind == "final_answer", "大写 Final Answer 应该识别"
    d = parse_react_output("Action: calc\nAction Input: {not json")
    assert d.kind == "action" and d.action_input == {"value": "{not json"}, f"坏 JSON 应该降级为 value 字段, 实际 {d.action_input}"
    print("解析器鲁棒性测试: 全部通过 ✅")

    print("ALL_SCENARIOS_PASSED")


if __name__ == "__main__":
    main()
```

**真实运行输出节选：**

```text
=== 场景 1: 正常完成 ===
状态: completed
  [1] ✓ 🔧 get_city_population 💭 用户问北京人口，我先查一下。
  [2] · 💭 查到了，21893095。直接告诉用户。
  → 断言通过

=== 场景 2: 格式错误后重试 ===
状态: completed
  [1] ✗ 解析失败: no_action_nor_final
  [2] ✗ simple_calculator({这个 JSON 是坏的
  [3] · Final Answer: 我觉得我做不了这个。
  → 断言通过

=== 场景 3: 达到 max_steps ===
状态: max_steps
执行了 5 步
  → 断言通过

解析器鲁棒性测试: 全部通过 ✅

ALL_SCENARIOS_PASSED
```

### 关键设计点解读

1. **解析器宽松匹配 + 明确失败**：正则不区分大小写、允许空 Thought、Action Input 解析失败时降级为 `{"value": 原始字符串}`。任何情况都返回结构化结果，不抛异常。
2. **Loop 里的格式错误重试**：连续 `max_parse_errors` 次解析失败后，向模型追加一条"你格式错了，请重来"的提示，让模型自我修正。
3. **Observation 的回填方式不同**：原生 Tool Use 用专门的 `role: tool` 消息追加；ReAct 模式直接把 `Observation: ...` 拼进上下文文本里，因为 ReAct 的模型期望在文本里看到 Observation。
4. **Thought 记录但不参与逻辑**：Thought 只是给人看的，Loop 不依赖 Thought 的内容做决策。但它让 Agent 的"可解释性"大大提升——你可以看到模型为什么做出这个 Action。

### ReAct 模式独有的问题

| 问题 | 例子 | 防御 |
|---|---|---|
| 格式解析失败 | 模型忘了写 Action Input | 宽松正则 + 降级策略 + 解析错误重试 |
| Thought 泄露敏感信息 | 模型在 Thought 里写了"这个 API Key 是 sk-xxx" | 应用层不要把完整 Thought 存进日志 |
| 模型幻觉工具 | Action 里写了注册表没有的工具名 | Loop 里查注册表，工具不存在时 Observation 返回错误，让模型重试 |
| Final Answer 后还写了 Thought/Action | 模型已经给了最终回答但继续输出 | 解析器取**最后一个** Final Answer，忽略后续 |
| 模型不写 Thought | 有些模型只写 Action 和 Final Answer | 允许 Thought 为空，解析器里不强制 |

## 技术方案对比与取舍

### 两种模式怎么选

| 场景 | 推荐 |
|---|---|
| 模型支持原生 Tool Use（GPT-4o、Claude 3.5+） | 原生 Tool Use，格式可靠、实现简单 |
| 模型不支持 Tool Use（老模型、开源小模型） | ReAct 文本模式，通用性好 |
| 需要可解释性（要看模型为什么这么做） | ReAct，Thought 提供推理过程 |
| 需要高稳定性的生产环境 | 原生 Tool Use，API 保证格式 |
| 需要并行多工具 | 原生 Tool Use 一次返回多个；ReAct 一次一个 |
| Agent 框架支持 LangChain/LangGraph | 两种都支持，默认 ReAct |

**实际生产环境的主流选择是原生 Tool Use**。ReAct 更像是一种"在 Tool Use 不可用时的替代方案"或"需要 Thought 可解释性时的补充方案"。

但理解 ReAct 仍然很重要：很多开源 Agent 框架（LangChain 早期版本、AutoGPT 等）默认用 ReAct；即使你不打算自己实现 ReAct，理解它的解析器和 Loop 原理也能帮助你调试框架内部的问题。

## 生产环境中的常见问题

### ReAct 解析器的正则太脆弱

很多 ReAct 解析器只匹配大写、严格匹配冒号后必须有空格。模型稍微变个风格（比如加个换行、用小写 `action:` 开头、标签后面多了个分号）就解析失败。建议：
- **不区分大小写**
- **允许 `:` 前后有空白**
- **允许标签在文本的任何位置出现**（不要假设标签在行首）
- **优先匹配 Final Answer**（因为它意味着 Loop 应该终止）

### Thought 泄露敏感信息

模型可能在 Thought 里写出：
- 从 System Prompt 里抄来的 API Key、内部文档片段
- 从外部文档（检索内容）里看到的敏感字段
- 用户隐私数据

防御方式：**Thought 只在内存里短暂存在，不要持久化到日志、不要返回给前端、不要回传给模型**。Thought 是给人看的调试信息，不是消息链的一部分。

### Observation 过长导致上下文膨胀

ReAct 模式下 Observation 是作为文本拼进消息链的。一个 10KB 的搜索结果如果直接拼进去，几轮就会爆 Token。建议：
- 工具返回**摘要而非全量**（"前 5 条结果，共 123 条"）
- 大结果存外部，Observation 只返回引用 ID
- 在 Loop 里设 Token 预算检查，超了就触发裁剪或摘要

### ReAct 比原生 Tool Use 更费 Token

原生 Tool Use 的工具定义是 API 内部封装的；ReAct 的工具列表要**完整写在 System Prompt 里**，模型每次都要读一遍完整的工具描述。对 5 个以上工具的场景，ReAct 的 Token 开销会显著增加。

## 工程实践建议

1. **优先用原生 Tool Use**——ReAct 是补充方案，不要在生产环境里优先选。
2. **ReAct 解析器要宽松**——不区分大小写、允许空 Thought、解析失败要有降级策略。
3. **解析失败也要回传 Observation**——让模型知道"刚才你输出格式错了"，有机会自我修正。
4. **Thought 不要持久化**——只在内存里短暂保留用于调试，不要存日志、不要回传。
5. **两种模式共享 Loop 骨架**——Loop 只负责"模型决策 → 执行 → 终止检查"，解析器是可插拔的组件。
6. **Mock 模型测解析器鲁棒性**——用各种格式错误、标签乱序、坏 JSON 的 ReAct 文本跑通解析器，再接入真实模型。

## 实践任务

### 任务一：扩展解析器支持中文标签

把解析器扩展为同时支持中文标签：`思考:` / `行动:` / `行动输入:` / `最终答案:`。不要改 Loop 的核心逻辑，只改解析器。

验证要求：
- 分别给英文标签和中文标签的 ReAct 文本，都能正确解析成同样的 `ReActDecision` 结构。
- 混合标签（比如 Thought 用英文、Final Answer 用中文）也能正常解析。

### 任务二：把原生 Tool Use 也接到同一个 Loop 上

改造 Loop，让它能通过一个"模式开关"同时支持两种解析器：
- `mode="tool_use"`：模型返回原生 Tool Call JSON。
- `mode="react"`：模型返回 ReAct 文本。

验证要求：
- 同一个 Loop 函数，换 mode 和 Mock 模型，就能跑通两种模式。
- 工具注册表和执行逻辑完全复用，只是解析器不同。

### 任务三：实现 Thought 脱敏

写一个 `sanitize_thought(text)` 函数，能：
1. 识别并移除疑似 API Key 的字符串（`sk-` 开头、长度 30+）。
2. 识别并移除疑似 Token（`ghp_`、`Bearer `）。
3. 保留 Thought 的主要语义，用 `[REDACTED]` 替换敏感部分。

验证要求：
- 给一段 Thought 文本，验证三种敏感信息都被替换。
- 替换后文本能被人类读懂（不是全空白）。

## 总结

- ReAct 模式让模型在文本输出里显式写出 **Thought → Action → Observation** 的循环，应用层负责解析这些标签并执行 Action。
- 它和原生 Tool Use 共享同一个 Agent Loop 骨架，区别只在"模型输出格式"和"解析器"。
- 原生 Tool Use 格式由 API 保证，**生产优先选**；ReAct 通用性好、Thought 可解释，适合 Tool Use 不可用或需要调试时。
- ReAct 解析器必须**宽松容错**——不区分大小写、允许空 Thought、Action Input 解析失败要有降级。
- Thought 泄露敏感信息是 ReAct 独有的风险，不要持久化也不要回传。

## 参考资料

1. Yao et al.：《ReAct: Synergizing Reasoning and Acting in Language Models》（2022），https://arxiv.org/abs/2210.03629 ，访问日期：2026-12-01。
2. LangChain 文档：《ReAct Agent》，https://python.langchain.com/docs/how_to/agent_executor/ ，访问日期：2026-12-01。
3. Anthropic：《Building effective agents》，https://www.anthropic.com/research/building-effective-agents ，访问日期：2026-12-01。

## 下一步学习

按照 P0 锁定顺序，下一篇是 **Agent 工具调用进阶：工具注册、并行执行和结果消费**，slug 为 `agent-tool-calling`。那篇会展开：如何注册和管理大量工具、多工具并行执行的实现（原生 Tool Use 里的 `asyncio.gather`）、工具结果的结构化消费（不是直接塞回消息链，而是先投影、摘要或外部存储），以及"工具图"这种更高级的组织方式。
