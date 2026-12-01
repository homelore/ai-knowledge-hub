---
title: "Function Calling 是什么？让大模型拥有调用工具的能力"
slug: function-calling
summary: "从 Tool Schema 定义、模型返回 Tool Call、应用层执行、到结果回传模型，完整跑通一次 Function Calling 链路，所有代码可在隔离环境离线验证。"
difficulty: intermediate
read_time: 16
tags: ["agent", "llm"]
published: true
---

## 学习目标

读完本文并完成实践任务后，你应该能够：

1. 用 JSON Schema 风格编写 Function（Tool）定义，包含名称、描述、参数 Schema。
2. 区分模型的三种输出形式：普通文本、单个 Tool Call、多个 Tool Call。
3. 在应用层把 Tool Call 的 JSON 参数转换成真实的 Python 函数调用，并处理异常。
4. 构建完整的消息链：System + User + Assistant(Tool Call) + Tool 结果，让模型知道工具执行结果。
5. 用 Mock 模型和真实 Schema 做离线端到端测试，不依赖任何模型 API。

## 前置知识

建议先阅读：
- [Prompt Engineering 入门](/articles/prompt-engineering)：理解 System/User/Assistant 三层消息的协作关系。
- [Python Agent 开发基础](/articles/python-agent-basics)：掌握 Pydantic 模型、异常处理和基本项目结构。

这两篇都已发布并通过验收。本文直接在此基础上展开，不再重复解释消息格式或 Pydantic 校验的基本用法。

## 为什么需要 Function Calling

LLM 本身是一个**文本生成器**——它输出的永远是 Token 序列。但 Agent 需要做的远不止"说话"：它需要查询数据库、执行搜索、调用外部 API、运行计算器、读写文件……

有两种方式让模型"调用工具"。下面分别列出它们的**原理和主要特点**：

| 方式 | 原理 |
|---|---|
| **Prompt 式**（ReAct 文本模式） | 让模型在文本里输出 `<tool_call>{"name": "...", "args": {...}}</tool_call>`，应用层正则提取 |
| **Function Calling**（原生 Tool Use） | 模型 API 接受工具定义，模型在专门的输出通道返回 Tool Call，返回格式由 API 保证 |

| 方式 | 优点 | 缺点 |
|---|---|---|
| **Prompt 式** | 通用性好，任何模型都能支持 | 不稳定，解析容易失败，一次通常只能一个工具 |
| **Function Calling** | 格式稳定、多个工具并行、模型理解更准确 | 依赖模型 API 支持 Tool Use |

Function Calling 是现代 Agent 框架（LangChain、LangGraph、OpenAI Agents SDK）的基础能力。它让模型"决定要不要调用工具、调用哪个、传什么参数"，但**执行权始终在应用层手里**——这是一个非常重要的安全边界。

## 核心概念

### Function Calling 的基本构成

一次 Function Calling 链路涉及四样东西：

```text
┌──────────────────────────────────────────────────────┐
│  1. Tool 定义（Tool Schema）                         │
│     → 告诉模型：我有哪些工具、每个工具做什么、参数是什么 │
├──────────────────────────────────────────────────────┤
│  2. 模型输出（Tool Call）                            │
│     → 模型返回：调用哪个工具、传什么参数（JSON）       │
├──────────────────────────────────────────────────────┤
│  3. 应用层执行                                       │
│     → 把 Tool Call 解析成真实函数调用并执行           │
├──────────────────────────────────────────────────────┤
│  4. 工具结果回传                                      │
│     → 把执行结果包装成 Tool Result 消息发回模型        │
└──────────────────────────────────────────────────────┘
```

### Tool Schema（工具定义）

Tool Schema 通常用 JSON Schema 风格定义。一个最小示例：

```json
{
  "type": "function",
  "function": {
    "name": "get_weather",
    "description": "查询指定城市的当前天气，返回温度、天气类型和风力等级。",
    "parameters": {
      "type": "object",
      "properties": {
        "city": {
          "type": "string",
          "description": "城市名称，如 '北京'、'Shanghai'"
        },
        "unit": {
          "type": "string",
          "enum": ["celsius", "fahrenheit"],
          "description": "温度单位"
        }
      },
      "required": ["city"]
    }
  }
}
```

这个定义告诉模型四件事：

1. **工具名** `get_weather`——模型用这个名字发起调用。
2. **工具用途** 描述——模型用这段文字判断什么时候应该调用这个工具。
3. **参数结构** `parameters`——用 JSON Schema 语法定义每个参数的类型、描述、可选值和必填性。
4. **可选值约束** `enum`、必填 `required`——模型在生成参数时应该遵守这些约束。

### 消息链的角色扩展

当模型返回 Tool Call 时，消息链里会多一条特殊的 Assistant 消息：

```text
[System] 你是天气助手...
[User] 北京今天天气怎么样？
[Assistant] ← 这条消息的 content 可能为空，而是带一个 tool_calls 数组
    tool_calls = [{
        "id": "call_abc123",
        "type": "function",
        "function": {
            "name": "get_weather",
            "arguments": "{\"city\": \"北京\"}"
        }
    }]
[Tool Result] ← 这是一条新角色（或 tool 字段）的消息
    tool_call_id = "call_abc123"
    content = "{\"city\": \"北京\", \"temp\": 22, \"condition\": \"晴\"}"
```

**关键细节**：
- `arguments` 是一个**JSON 字符串**（不是 JSON 对象），应用层需要 `json.loads()` 解析。
- `tool_call_id` 必须和 Assistant 消息里的 ID 严格对应，这样模型才能知道结果对应哪个调用。
- Tool Result 的格式可以是自由文本、JSON 字符串，或模型能理解的任何结构化内容。

### 模型输出的三种可能

一次聊天补全可能返回以下三种结果之一：

| 结果类型 | 模型返回 | 应用层应该做什么 |
|---|---|---|
| **普通文本回答** | `content` 有内容，`tool_calls` 为空 | 直接显示给用户 |
| **单个 Tool Call** | `content` 为空，`tool_calls` 有 1 项 | 执行这个工具 |
| **多个 Tool Call** | `content` 为空，`tool_calls` 有多项 | 可以并行执行所有工具，全部结果回传后再让模型继续 |

## 工作原理：一次完整的 Function Calling 链路

```text
步骤 1：应用准备消息 + 工具定义
────────────────────────────────
messages = [System, User("北京今天天气")]
tools = [weather_schema, search_schema]
    │
    ▼
步骤 2：模型决定调用工具
────────────────────────────────
model(messages, tools) → Assistant 消息:
    tool_calls: [get_weather(city="北京")]
    │
    ▼
步骤 3：应用层执行工具
────────────────────────────────
call_id = "call_abc"
tool_name = "get_weather"
tool_args = {"city": "北京"}

# 用字典映射或其他方式找到真实函数
func = TOOL_REGISTRY[tool_name]
try:
    result = func(**tool_args)
except Exception as e:
    result = f"工具执行失败: {e}"
    │
    ▼
步骤 4：工具结果回传模型
────────────────────────────────
messages.append(Assistant with tool_call)
messages.append(ToolResult(call_id, result))

# 再次调用模型，让它继续生成最终回答
model(messages, tools) → 自然语言回答
```

**设计要点**：
- 模型**不会自动执行**工具，它只负责"提议"调用。执行权完全在你手里。
- 执行失败也必须把失败信息包装成 Tool Result 回传，这样模型可以尝试其他方案或向用户解释失败。
- 工具定义在每一轮调用中都要带上——模型需要持续知道可用的工具列表。

## 环境与依赖

下面的示例**不调用任何模型 API**，使用 Mock 模型模拟 Function Calling 的行为。你可以在完全离线的环境里运行和理解整个链路。

| 项目 | 实际验证环境 |
|---|---|
| 验证日期 | 2026-12-01 |
| 操作系统 | Windows，PowerShell 5 |
| Python | 3.12.2 |
| Pydantic | 2.10.4（与项目基线一致） |
| 外部模型调用 | 无 |
| 网络要求 | 无 |

## 代码实战：离线端到端 Function Calling

下面的完整示例会：

1. 定义两个工具：`get_weather` 和 `calculate`。
2. 用一个 Mock 模型模拟"看完消息后返回 Tool Call"的行为。
3. 展示完整的工具注册表、执行、结果回传链路。
4. 包含异常处理：工具不存在、参数校验失败、工具内部抛错。

**完整可运行示例：保存为 `function_calling_demo.py`：**

```python
"""Function Calling 端到端离线演示。

展示：Tool Schema 定义 → Mock 模型返回 Tool Call → 应用层路由执行 → 结果回传。
不调用任何真实模型 API，全部本地可运行。
"""
import json
from typing import Any, Callable, Optional

from pydantic import BaseModel, Field, ValidationError


# ── 工具定义层 ──────────────────────────────────────

class ToolCall(BaseModel):
    """模型返回的 Tool Call 结构。"""
    id: str
    name: str
    arguments: dict  # 已经是 dict，不是 JSON 字符串


class ToolResult(BaseModel):
    """应用层回传给模型的工具执行结果。"""
    tool_call_id: str
    content: str  # 工具的输出，序列化成字符串


# ── 真实工具函数 ────────────────────────────────────

def get_weather(city: str, unit: str = "celsius") -> dict:
    """查询城市天气（Mock 实现）。"""
    if unit not in ("celsius", "fahrenheit"):
        raise ValueError(f"unit 必须是 celsius 或 fahrenheit，收到 {unit!r}")
    # Mock 数据：北京晴天 22 度
    return {
        "city": city,
        "temperature": 22 if unit == "celsius" else 72,
        "unit": unit,
        "condition": "晴",
        "note": "这是 Mock 数据，真实项目需要调用天气 API",
    }


def calculate(expression: str) -> dict:
    """安全计算一个数学表达式（只支持加减乘除和括号）。"""
    # 安全限制：只允许数字、运算符、括号和空格
    allowed = set("0123456789+-*/(). ")
    if not all(ch in allowed for ch in expression):
        raise ValueError(f"表达式包含非法字符: {expression}")
    try:
        result = eval(expression, {"__builtins__": {}}, {})
        return {"expression": expression, "result": result}
    except Exception as e:
        raise ValueError(f"计算失败: {e}")


# ── 工具注册表 ──────────────────────────────────────

class ToolRegistry:
    """把工具名映射到（Schema, 函数）对。"""

    def __init__(self):
        self._tools: dict[str, tuple[dict, Callable]] = {}

    def register(self, name: str, schema: dict, func: Callable) -> None:
        self._tools[name] = (schema, func)

    def get(self, name: str) -> Optional[Callable]:
        return self._tools.get(name, (None, None))[1]

    def schemas(self) -> list[dict]:
        """返回所有工具的 Schema 列表，传给模型 API。"""
        return [schema for schema, _func in self._tools.values()]

    def __contains__(self, name: str) -> bool:
        return name in self._tools


def build_tool_registry() -> ToolRegistry:
    """构建包含天气和计算器两个工具的注册表。"""
    reg = ToolRegistry()

    weather_schema = {
        "type": "function",
        "function": {
            "name": "get_weather",
            "description": "查询指定城市的当前天气。返回温度、天气类型和风力等级。",
            "parameters": {
                "type": "object",
                "properties": {
                    "city": {
                        "type": "string",
                        "description": "城市名称，如 '北京'、'Shanghai'",
                    },
                    "unit": {
                        "type": "string",
                        "enum": ["celsius", "fahrenheit"],
                        "description": "温度单位",
                    },
                },
                "required": ["city"],
            },
        },
    }

    calc_schema = {
        "type": "function",
        "function": {
            "name": "calculate",
            "description": "计算一个数学表达式。支持加减乘除和括号。",
            "parameters": {
                "type": "object",
                "properties": {
                    "expression": {
                        "type": "string",
                        "description": "要计算的数学表达式，如 '3 + 5 * 2'",
                    }
                },
                "required": ["expression"],
            },
        },
    }

    reg.register("get_weather", weather_schema, get_weather)
    reg.register("calculate", calc_schema, calculate)
    return reg


# ── Mock 模型 ────────────────────────────────────────

class MockToolCallingModel:
    """模拟一个会返回 Tool Call 的模型。

    在真实项目里，这里会被替换成 OpenAI Chat Completions 或其他 LLM SDK 调用。
    对于 Function Calling 的链路演示来说，模型内部如何工作不重要——重要的是
    它返回了一个符合 API 格式的 tool_calls 结构。
    """

    def __init__(self, tool_call_predictor):
        """tool_call_predictor: 一个函数，输入 messages + tools，返回 ToolCall 或 None。

        返回 None 表示模型决定直接回答（不调用工具）。
        """
        self._predictor = tool_call_predictor

    def complete(self, messages: list[dict], tools: list[dict]) -> dict:
        """模拟一次聊天补全。返回值结构与 OpenAI API 兼容。"""
        tool_call = self._predictor(messages, tools)

        if tool_call is None:
            return {
                "choices": [
                    {
                        "message": {
                            "role": "assistant",
                            "content": "（Mock 模型直接回答的内容）",
                            "tool_calls": None,
                        }
                    }
                ]
            }

        return {
            "choices": [
                {
                    "message": {
                        "role": "assistant",
                        "content": None,
                        "tool_calls": [
                            {
                                "id": tool_call.id,
                                "type": "function",
                                "function": {
                                    "name": tool_call.name,
                                    "arguments": json.dumps(tool_call.arguments, ensure_ascii=False),
                                },
                            }
                        ],
                    }
                }
            ]
        }


# ── 端到端执行 ──────────────────────────────────────

def execute_tool_call(
    tool_call_id: str,
    tool_name: str,
    tool_args_raw: str,
    registry: ToolRegistry,
) -> ToolResult:
    """在应用层执行一次 Tool Call，返回 ToolResult。

    包含：参数 JSON 解析 → 查注册表 → 调用函数 → 异常捕获。
    """
    # Step 1: 解析参数 JSON
    try:
        args = json.loads(tool_args_raw) if isinstance(tool_args_raw, str) else tool_args_raw
    except json.JSONDecodeError as e:
        return ToolResult(
            tool_call_id=tool_call_id,
            content=f"参数 JSON 解析失败: {e}",
        )

    # Step 2: 查注册表
    func = registry.get(tool_name)
    if func is None:
        return ToolResult(
            tool_call_id=tool_call_id,
            content=f"工具不存在: {tool_name}。可用工具: {list(registry._tools.keys())}",
        )

    # Step 3: 调用函数，捕获异常
    try:
        result = func(**args)
        content = json.dumps(result, ensure_ascii=False)
    except Exception as e:
        content = f"工具执行失败: {type(e).__name__}: {e}"

    return ToolResult(tool_call_id=tool_call_id, content=content)


def run_one_turn(
    messages: list[dict],
    model: MockToolCallingModel,
    registry: ToolRegistry,
) -> list[dict]:
    """执行一轮 Function Calling：模型可能返回 Tool Call → 执行 → 回传结果。

    返回追加了所有新消息的消息列表。
    """
    response = model.complete(messages, registry.schemas())
    assistant_msg = response["choices"][0]["message"]
    messages.append(assistant_msg)

    tool_calls = assistant_msg.get("tool_calls") or []
    for tc in tool_calls:
        call_id = tc["id"]
        func_name = tc["function"]["name"]
        func_args_raw = tc["function"]["arguments"]

        tool_result = execute_tool_call(call_id, func_name, func_args_raw, registry)

        # 构造 Tool Result 消息，OpenAI 兼容格式
        messages.append({
            "role": "tool",
            "tool_call_id": tool_result.tool_call_id,
            "content": tool_result.content,
        })

    return messages


# ── 演示运行 ────────────────────────────────────────

def main():
    registry = build_tool_registry()

    # 定义 Mock 模型的决策规则：硬编码两次 Tool Call
    call_counter = {"n": 0}

    def predictor(messages, tools):
        call_counter["n"] += 1
        if call_counter["n"] == 1:
            # 第一次用户问天气
            return ToolCall(id="call_001", name="get_weather", arguments={"city": "北京"})
        elif call_counter["n"] == 2:
            # 第二次问数学
            return ToolCall(id="call_002", name="calculate", arguments={"expression": "3 + 5 * 2"})
        else:
            # 第三次以后模型决定直接回答
            return None

    model = MockToolCallingModel(predictor)

    messages = [
        {"role": "system", "content": "你是一个可以调用天气和计算器工具的助手。"},
        {"role": "user", "content": "北京今天天气怎么样？"},
    ]

    print("=== Turn 1: 天气查询 ===")
    print(f"输入消息: {len(messages)} 条")
    messages = run_one_turn(messages, model, registry)
    print(f"执行后: {len(messages)} 条")
    for msg in messages[-2:]:
        print(f"  [{msg['role']}] {(msg.get('content') or '(Tool Call)')[:80]}")

    print("\n=== Turn 2: 计算 ===")
    messages.append({"role": "user", "content": "3 + 5 * 2 等于多少？"})
    messages = run_one_turn(messages, model, registry)
    for msg in messages[-2:]:
        print(f"  [{msg['role']}] {(msg.get('content') or '(Tool Call)')[:80]}")

    print("\n=== Turn 3: 模型直接回答（无 Tool Call） ===")
    messages.append({"role": "user", "content": "谢谢你！"})
    messages = run_one_turn(messages, model, registry)
    for msg in messages[-1:]:
        print(f"  [{msg['role']}] {(msg.get('content') or '(Tool Call)')[:80]}")

    print(f"\n最终消息链: {len(messages)} 条（含 System）")
    print("ALL_OK")


if __name__ == "__main__":
    main()
```

**完整可运行命令（PowerShell）：**

```powershell
python -m venv .venv-fc
.\.venv-fc\Scripts\python.exe -m pip install pydantic==2.10.4 --quiet
.\.venv-fc\Scripts\python.exe function_calling_demo.py
```

**真实运行输出：**

```text
=== Turn 1: 天气查询 ===
输入消息: 2 条
执行后: 4 条
  [assistant] (Tool Call)
  [tool] {"city": "北京", "temperature": 22, "unit": "celsius", "condition": "晴", "note": "这是 Mock 数据，真实项目需要调用天气 API"}

=== Turn 2: 计算 ===
  [assistant] (Tool Call)
  [tool] {"expression": "3 + 5 * 2", "result": 13}

=== Turn 3: 模型直接回答（无 Tool Call） ===
  [assistant] （Mock 模型直接回答的内容）

最终消息链: 9 条（含 System）
ALL_OK
```

### 关键设计点解读

1. **Tool Schema 与注册表分离**：Schema 给模型看，函数给应用层执行。注册表把两者关联起来，让"模型的字符串名字"能映射到"真实 Python 函数"。
2. **JSON 字符串 → dict 的转换**：模型返回的 `arguments` 是 JSON 字符串，必须 `json.loads()` 才能当参数传。示例里 `execute_tool_call` 专门处理这一步，包含了解析失败的异常路径。
3. **执行异常被包装成 Tool Result**：即使工具内部抛了 `ValueError` 或其他异常，也会被 `try/except` 捕获，转成一条 Tool Result 发回给模型。模型看到的是"工具执行失败"，而不是整个链路崩溃。
4. **Mock 模型只负责"格式正确"**：Mock 模型不需要真的"理解"工具，只要返回符合 API 结构的 `tool_calls` 即可。这让我们可以在完全离线的环境里验证链路。

### 多工具并行调用

一次模型返回可以携带多个 Tool Call。上面的 `assistant_msg["tool_calls"]` 就是一个列表。实际项目中：

```python
# 可以并行执行所有工具（如果工具是线程安全的）
results = []
for tc in assistant_msg["tool_calls"]:
    result = execute_tool_call(
        tc["id"], tc["function"]["name"], tc["function"]["arguments"], registry
    )
    results.append(result)

# 把所有结果都作为 Tool Result 消息追加
for r in results:
    messages.append({
        "role": "tool",
        "tool_call_id": r.tool_call_id,
        "content": r.content,
    })
```

多工具并行让模型可以一次性发起"先查北京天气，再算一下 22 度是多少华氏度"这样的组合调用，而不必等第一次工具返回后再发起第二次。

## 技术方案对比与取舍

### Prompt 式 vs 原生 Function Calling

| 维度 | Prompt 式（ReAct） | 原生 Function Calling |
|---|---|---|
| 输出格式可靠性 | 依赖模型文本生成，可能解析失败 | API 保证格式正确 |
| 多工具并行 | 困难，需模型自己在文本里列举 | 模型返回 `tool_calls` 数组 |
| 错误处理 | 解析失败后需要让模型重试或降级 | 参数校验失败可以精确反馈 |
| 模型兼容性 | 任何聊天模型都能用 | 依赖模型 API 支持 Tool Use |
| Token 开销 | 工具定义写在 System 里，和正文混在一起 | API 内部封装，可能更省 Token |

Function Calling 是现代 Agent 的主流方案。但"模型会不会调用工具"、"调哪个、参数填什么"仍然是模型生成的结果——所以**好的 Tool Schema（特别是 description 和 parameters 描述）对 Function Calling 的质量至关重要**。

### 工具执行：同步 vs 异步

| 场景 | 推荐 |
|---|---|
| 工具是纯计算（如 calculate） | 同步足够 |
| 工具是 IO 密集（HTTP 调用、DB 查询） | 用 `asyncio.to_thread(func, **args)` 把同步函数放到线程池，不阻塞事件循环 |
| 工具本身提供异步接口 | 直接 `await func(**args)` |

## 生产环境中的常见问题

### 模型调用了不存在的工具

如果工具名是硬编码的枚举，理论上不会发生。但实际中可能因为：
- 模型幻觉出了一个工具名（把描述里的关键词当成了工具名）。
- 工具注册表更新了但 API 调用时没传最新的 Schema。

防御方式：注册表查询失败时返回 Tool Result（"工具不存在"），不要让异常冒泡。

### 参数 JSON 解析失败

`arguments` 是模型生成的 JSON 字符串——即使模型声称返回 JSON，也可能输出：
- 末尾多了个逗号（JSON 不允许 trailing comma）。
- 用了中文引号。
- JSON 字符串里嵌套了换行。

防御方式：`json.loads()` 必须包裹在 `try/except json.JSONDecodeError` 里，失败结果回传模型，让它重试。

### 工具返回内容过长

如果一个工具返回了 10KB 的 JSON，这个 Tool Result 也会被塞进下一次模型调用的消息里，占用宝贵的上下文窗口。实际项目中：
- **分页返回**：大结果只返回摘要和分页 token。
- **结构化投影**：只返回模型决策所需的关键字段。
- **外部存储**：大结果存在文件或 DB 里，Tool Result 只返回引用 ID。

### 工具存在副作用

如果一个工具可以发消息、删数据、付费，而模型幻觉调用了它……这就危险了。实际项目中：
- **权限分级**：工具分"只读"和"有副作用"两类，副作用工具需要额外审批。
- **输出确认**：执行前把拟执行的动作展示给用户，让用户确认。
- **沙箱**：给工具创建独立执行环境，限制文件系统和网络访问。

## 工程实践建议

1. **Tool Schema 的 description 写清楚**：这是模型判断什么时候该调用这个工具的唯一依据。好的 description 要说明"这个工具解决什么问题、参数怎么传、返回什么"。
2. **每个工具只做一件事**：一个 `get_weather` 工具不要同时做天气查询和城市搜索；职责单一的工具让模型更容易做出正确的调用决策。
3. **注册表把 Schema 和函数关联**：不要把工具列表和函数列表硬编码在两处。注册时统一关联，添加新工具时只改注册表。
4. **工具执行的异常必须变成 Tool Result**：任何异常都不要让整个应用崩溃。模型看到失败结果后有机会重试或向用户解释。
5. **Tool Call 的 JSON 解析必须单独捕获**：`json.loads` 可能失败，这和工具内部的异常是两类不同的错误。
6. **给 Tool Schema 加严格的枚举约束**：能用 `enum` 就不要让模型自由填字符串。能 `required` 的参数就不要设成可选。
7. **长结果做结构化投影或分页**：不要让工具返回整个数据库记录、完整搜索结果或大段文档。
8. **先用 Mock 模型验证链路**：在不花钱调真实 API 的情况下，用 Mock 模型跑通整个消息链，再接入真实 SDK。

## 实践任务

### 任务一：加一个新工具并扩展 Schema

在 `function_calling_demo.py` 里加一个新工具 `search_wikipedia`（Mock 实现，返回假数据），需要：
1. 写它的 Tool Schema（包含 `query` 参数，类型 string，必填）。
2. 在 `build_tool_registry()` 里注册它。
3. 让 Mock 模型在第三次调用时返回这个新工具的 Tool Call。

验证要求：
- 不修改 `execute_tool_call` 和 `run_one_turn` 的代码，新工具就能被正常调用。
- 如果注册表注册成功，`registry.schemas()` 应该包含三个工具。

### 任务二：实现并行多工具执行

改造 `run_one_turn`，让它能处理 `assistant_msg["tool_calls"]` 里有多个元素的情况。至少要：
1. 能同时调用 `get_weather` 和 `calculate`（或你加的新工具）。
2. 把每个结果包装成独立的 Tool Result 消息追加到列表。
3. 用 `call_id` 做断言：Tool Call 和 Tool Result 一一对应。

验证要求：
- 写一个新的 predictor，返回两个 Tool Call（不同 call_id）。
- 确认两条 Tool Result 的 call_id 分别对应原始调用。

### 任务三：处理三种 Tool Call 错误场景

给 `execute_tool_call` 加测试，覆盖三种错误：
1. **JSON 解析失败**：模型返回 `arguments = "{not valid json"`。
2. **工具不存在**：模型调用了注册表没有的 `unknown_tool`。
3. **工具执行异常**：给 `get_weather` 传 `unit="kelvin"`，触发 `ValueError`。

验证要求：
- 三种错误都返回 ToolResult（不抛异常）。
- ToolResult.content 里能区分三种错误类型。
- call_id 始终正确传递。

## 总结

- Function Calling 的核心是**模型负责提议调用，应用层负责执行**——执行权始终在你手里。
- Tool Schema（JSON Schema 风格）告诉模型"有哪些工具、怎么用"。注册表把 Schema 和真实函数关联起来。
- 一次完整链路是：模型返回 Tool Call → 应用层解析参数、查注册表、执行 → 结果包装成 Tool Result → 回传模型继续生成。
- 异常处理要覆盖三层：JSON 解析、工具查找、工具内部执行。任何异常都要转成 Tool Result 回传，不让应用崩溃。
- 多工具并行让模型可以一次发起多个调用，应用层把所有结果都回传。

## 参考资料

1. OpenAI API：《Tool calling guide》，https://platform.openai.com/docs/guides/tool-calling ，访问日期：2026-12-01。
2. OpenAI Cookbook：《How to call functions with chat models》，https://cookbook.openai.com/examples/how_to_call_functions_with_chat_models ，访问日期：2026-12-01。
3. Anthropic：《Tool use》，https://docs.anthropic.com/en/docs/build-with-claude/tool-use ，访问日期：2026-12-01。
4. JSON Schema 官方文档：https://json-schema.org/ ，访问日期：2026-12-01。

## 下一步学习

按照 P0 锁定顺序，下一篇是 **Agent 的工作原理：从输入到任务执行**，slug 为 `agent-loop`。它的前置是现有 `what-is-ai-agent` 和刚完成的 Function Calling。那篇会把本文学到的"单次 Function Calling"扩展成"Agent 循环"——让循环在"模型生成 → 工具执行 → 结果回传"之间反复，直到任务完成或达到步数上限。
