---
title: "AI Agent 是什么？从概念到实践"
slug: what-is-ai-agent
summary: "从模型决策、工具执行、观察结果这一循环解释 AI Agent 的构成，用 LangGraph 跑通一个可运行的单轮骨架，并说明它在可靠性、成本和权限上的真实边界。"
difficulty: intermediate
read_time: 12
tags: ["agent", "llm"]
published: true
---

## 学习目标

读完本文并完成实践任务后，你应该能够：

1. 用"目标 → 决策 → 行动 → 观察"的结构说明 Agent 与普通 LLM 问答的区别。
2. 说清 Agent 的四个组成部分（模型、工具、记忆、规划）各自解决什么问题。
3. 运行一个 LangGraph 最小 Agent，观察 `think`（决策）与 `act`（执行）两个节点如何传递状态。
4. 识别这个骨架缺少什么：循环边、终止条件、工具错误回传、真实模型决策。
5. 判断一个业务场景该用 Agent、固定工作流，还是普通的一次性问答。

## 前置知识

- 需要了解 LLM 的基本调用方式与 token 概念，见 [大语言模型（LLM）入门](/articles/llm-explained)。
- 需要理解"工具调用"（Tool Call / Function Calling）的基本形式，见 [Function Calling 是什么](/articles/function-calling)。
- 需要能读写 Python 类型注解与字典；本文示例依赖 LangGraph，但不依赖任何模型 API Key。

## 为什么需要 AI Agent

普通 LLM 应用是**单次映射**：输入一段文本，输出一段文本。它无法：

- 查询实时数据（天气、库存、订单状态）；
- 执行带副作用的操作（发邮件、建工单、改数据库）；
- 在拿到中间结果后调整下一步动作。

把 LLM 包一层"可以调用工具、可以多轮决策"的结构，就得到了 Agent。它解决的问题是**让模型参与到一个可执行的多步流程中**，而不是一次性给出答案。

不适用 Agent 的场景同样明确：

| 场景特征 | 更合适的方案 |
|---|---|
| 步骤固定、每步输入输出清晰 | 固定工作流（代码编排），比让模型决定更可靠 |
| 只需要一次文本转换（摘要、分类、改写） | 单次提示词调用 |
| 结果必须严格可复现、可审计 | 规则引擎 + 数据库约束，模型只做辅助 |
| 涉及不可逆操作且无人工确认 | 不要交给自主 Agent，改为"模型建议 + 人工执行" |

## 核心概念

### Agent 的四个组成部分

| 组成 | 作用 | 缺失后的表现 |
|---|---|---|
| 模型（大脑） | 理解目标、决定下一步动作 | 只能执行固定脚本 |
| 工具 | 与外部世界交互（检索、计算、API） | 只能依赖训练时记住的知识 |
| 记忆 | 保存对话上下文与历史结果 | 多轮任务中丢失前面得到的信息 |
| 规划 | 把复杂目标拆成可执行步骤 | 面对多步任务时随机试探 |

四者中**工具和终止条件**是工程上最容易出问题的地方：工具决定能力边界，终止条件决定成本上限。

### ReAct 模式

ReAct（Reasoning + Acting，Yao 等，2022）是一种让模型在"推理"和"行动"之间交替的范式。模型输出中显式包含推理与动作，应用层解析后执行工具，再把结果作为观察追加回上下文：

```text
Thought: 用户问上海明天天气，我需要调用天气接口
Action: get_weather(city="上海", date="tomorrow")
Observation: 多云，25-32°C
Thought: 已拿到结果，可以直接回答
Answer: 上海明天多云，25-32°C，适合外出
```

早期实现靠正则从文本里抽 `Action:`，现在多数模型提供原生工具调用（返回结构化的 `tool_calls` 字段），解析更可靠。两种方式的对比见 [ReAct 模式详解](/articles/react-agent-pattern)。

### 单轮骨架与真正的 Agent Loop

本文示例只有一条固定路径：`think → act → 结束`。真正的 Agent 需要在 `act` 之后**回到 `think`**，根据观察结果决定下一步，直到满足终止条件。这个循环结构见 [Agent 的工作原理](/articles/agent-loop)。

## 工作原理

Agent 的一次任务执行可以抽象成三个角色：

```text
                 ┌────────────────────────┐
用户目标 ──────▶ │ 决策：模型读上下文      │
                 │ 输出「回答」或「工具调用」│
                 └───────┬────────────────┘
                         │
          ┌──────────────┴───────────────┐
          ▼                              ▼
   ┌─────────────┐              ┌──────────────────┐
   │ 直接回答     │              │ 执行：调用工具    │
   │（任务结束）  │              │ 拿到返回值/异常   │
   └─────────────┘              └────────┬─────────┘
                                         │
                                         ▼
                                ┌──────────────────┐
                                │ 观察：结果写回上下文│
                                │ 再回到「决策」     │
                                └──────────────────┘
```

三个关键机制：

1. **上下文即状态**。Agent 的"记忆"在最小实现里就是消息列表；决策质量高度依赖这个列表里有什么。
2. **工具返回必须回传**。无论成功还是失败，结果都要写回上下文，否则模型会重复同一个错误动作。
3. **终止由外部控制**。模型可能一直想调用工具，所以必须有步数上限这类硬约束。

## 执行流程

以"用户提问 → 得到回答"为例，完整顺序是：

1. 应用收到用户输入，组装初始状态（问题、系统提示、可用工具列表）。
2. 进入决策节点：模型读取状态，输出"直接回答"或"调用某个工具及参数"。
3. 若是直接回答 → 结束，返回结果。
4. 若是工具调用 → 执行工具，捕获返回值或异常。
5. 把工具结果写入状态，回到第 2 步。
6. 触发终止条件（得到最终回答 / 达到步数上限 / 连续失败）→ 退出并返回状态。

失败与终止路径：

| 情况 | 触发位置 | 应有行为 |
|---|---|---|
| 工具名不存在 | 第 4 步 | 把"工具不存在 + 可用工具列表"回传，让模型改选 |
| 参数解析失败 | 第 4 步 | 回传错误信息，计数一次失败 |
| 工具超时 | 第 4 步 | 回传超时，按幂等性决定是否重试 |
| 达到最大步数 | 第 6 步 | 停止并返回"未完成"状态，不要伪造回答 |
| 模型输出格式非法 | 第 2 步 | 重试一次，仍失败则退出 |

## 环境与依赖

| 项目 | 内容 |
|---|---|
| 验证日期 | 2026-12-01 |
| 操作系统 | Windows 11 |
| Python | 3.12.2 |
| LangGraph | 1.2.24 |
| 模型 / SDK | 未调用真实模型，`think` 用规则代替 |
| 硬件 | 无 GPU 需求 |

安装与运行命令（PowerShell）：

```powershell
python -m pip install langgraph==1.2.24
python agent_demo.py
```

## 代码实战：最小 LangGraph Agent

**完整可运行示例**。为了让示例不依赖 API Key，`think` 节点用一条规则代替模型决策；真实项目里这里是一次 LLM 调用。算术求值使用 `ast` 白名单，而不是 `eval`，避免把用户输入当代码执行。

```python
"""LangGraph 单轮 Agent 骨架：think（决策）→ act（执行），用 ast 做安全算术求值。"""

import ast
import operator
import re
from typing import TypedDict

from langgraph.graph import START, END, StateGraph

_OPS = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
}


def safe_calc(expr: str) -> float:
    """只允许数字、括号和四则运算，禁止函数调用与属性访问。"""

    def _eval(node: ast.AST) -> float:
        if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)):
            return node.value
        if isinstance(node, ast.BinOp) and type(node.op) in _OPS:
            return _OPS[type(node.op)](_eval(node.left), _eval(node.right))
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.USub):
            return -_eval(node.operand)
        raise ValueError(f"不支持的表达式节点: {type(node).__name__}")

    return _eval(ast.parse(expr, mode="eval").body)


class State(TypedDict):
    question: str
    action: str
    answer: str


def think(state: State) -> dict:
    """演示用的"模型决策"：含数字和运算符就走计算，否则走检索。"""
    q = state["question"]
    is_math = bool(re.search(r"\d", q)) and bool(re.search(r"[+\-*/]", q))
    return {"action": "calculator" if is_math else "search"}


def act(state: State) -> dict:
    if state["action"] == "calculator":
        expr = re.sub(r"[^0-9+\-*/().]", "", state["question"])
        return {"answer": f"计算结果 {safe_calc(expr):g}"}
    return {"answer": "检索结果：上海明天多云，25-32°C"}


graph = StateGraph(State)
graph.add_node("think", think)
graph.add_node("act", act)
graph.add_edge(START, "think")
graph.add_edge("think", "act")
graph.add_edge("act", END)
app = graph.compile()

for q in ("12*3+4 等于多少", "上海明天天气"):
    out = app.invoke({"question": q})
    print(f"{q} -> action={out['action']} answer={out['answer']}")
```

**真实运行输出**：

```text
12*3+4 等于多少 -> action=calculator answer=计算结果 40
上海明天天气 -> action=search answer=检索结果：上海明天多云，25-32°C
```

### 这个骨架做了什么，没做什么

`StateGraph` 用三个字段（`question`、`action`、`answer`）承载状态，节点返回的字典会合并进状态。`add_edge` 是**无条件边**，所以执行路径是写死的两条。

它没有做的事，恰恰是真实 Agent 的核心：

| 缺失能力 | 后果 | 后续文章 |
|---|---|---|
| `act` 之后回到 `think` 的循环边 | 无法处理需要多步的任务 | [Agent 的工作原理](/articles/agent-loop) |
| 步数上限与连续失败计数 | 模型卡住时会一直消耗 token | [Agent 的工作原理](/articles/agent-loop) |
| 真实模型决策 | 规则只能覆盖预先想到的分支 | [从零实现一个 Python Agent](/articles/build-agent-from-scratch) |
| 工具错误回传 | 模型不知道失败，会重复同一动作 | [Agent 工具调用](/articles/agent-tool-calling) |
| 状态持久化 | 进程重启后任务丢失 | [LangGraph Checkpoint](/articles/langgraph-checkpoint) |

## 技术方案对比与取舍

### 编排方式的三种选择

| 方案 | 特点 | 适合条件 |
|---|---|---|
| 自己写循环 | 完全可控，代码量小，调试直观 | 步骤少、团队想完全掌握行为 |
| 图编排库（如 LangGraph） | 显式状态与边，支持分支、循环、持久化 | 流程有分支、需要恢复与可观测 |
| 厂商托管 Agent（如 OpenAI Agents SDK、Assistants 类接口） | 接入快，托管方负责工具调度与会话 | 快速验证，且能接受供应商绑定 |

框架对比的完整维度（生态、可移植性、可观测性）见 [Agent 框架对比](/articles/agent-framework-comparison)。

### Agent 与固定工作流

| 维度 | 固定工作流 | Agent |
|---|---|---|
| 步骤确定性 | 完全确定 | 由模型决定，可能变化 |
| 可测试性 | 每个分支可写单测 | 需要构造模型输出来测 |
| 异常处理 | 每步显式处理 | 依赖模型对错误的理解 |
| 覆盖范围 | 只能处理设计过的路径 | 能处理未预见的组合 |
| 成本 | 可预测 | 随步数波动 |

工程上常用的折中是**"工作流骨架 + 局部 Agent"**：主流程用代码固定，只有需要判断的环节才交给模型决策。这样既保留确定性，又获得一定的灵活性。

## 生产环境中的常见问题

### 工具误调用与参数错误

模型可能给出不存在的工具名、缺参数、参数类型不对。防御手段是：工具 schema 严格校验、错误信息结构化回传（含可用工具列表）、连续失败达到阈值就退出。

### 无限循环与成本失控

Agent 反复调用同一个工具却没有进展，是最常见的故障形态。必须有 `max_steps` 硬上限，并对"同一工具 + 同一参数 + 相同结果"做重复检测。

### 副作用不可逆

发邮件、下订单、删数据这类工具一旦执行就无法撤销。生产建议：读写分离（读操作自动执行，写操作要求人工确认）、给写操作加幂等键、限制单次任务的写操作次数。

### 延迟与流式体验

多轮工具调用会让总耗时成倍增长。需要给每一步设超时，并把中间状态（"正在查询…"）推给前端，避免用户以为卡死。

### 提示词注入

工具返回的内容（网页、文档）可能包含指令，诱导模型执行非预期动作。工具返回值应被视为**不可信数据**，在提示词中明确标注来源边界，并对高风险工具做权限校验，不能只依赖提示词防御。

### 可观测性缺失

没有执行轨迹，Agent 出问题时无法复现。至少记录：每一步的输入摘要、模型决策、工具名与参数、执行结果、耗时与 token 用量。展开见 [Agent 可观测性](/articles/agent-observability)。

## 工程实践建议

1. **先跑通无模型的骨架**：用规则或 Mock 代替模型决策，把状态流转和终止条件测通，再接真实模型。
2. **工具返回值一律当不可信输入**：做 schema 校验、长度截断、来源标注。
3. **写操作默认需要确认**：这是权限设计问题，不要寄希望于提示词约束。
4. **给每一步设超时和预算**：单步超时、单任务步数上限、单任务 token 上限，三者都要有。
5. **返回状态而不只是结果**：调用方需要知道任务是否完成、为什么退出。
6. **优先缩小自主权**：能固定成工作流的步骤就别让模型决定，出问题的概率会显著下降。

第 1、4 条来自本文与 [Agent 的工作原理](/articles/agent-loop) 的验证；第 2、3 条是安全原则，具体实现取决于你的工具类型。

## 实践任务

### 任务一：把单轮骨架改成循环

在示例基础上加一条从 `act` 回到 `think` 的边，并在 `think` 里加入"已经拿到答案就直接回答"的判断，形成两轮闭环。要求：

- 打印每轮的状态变化。
- 用一个需要两次工具调用的场景验证（例如"先算 12*3，再把结果加 4"）。

### 任务二：加入终止条件

给循环加 `max_steps=5`，并统计连续失败次数。要求：

- 构造一个工具持续抛异常的场景，确认在第 3 次失败后退出。
- 输出退出原因（完成 / 超步数 / 连续失败）。

### 任务三：替换成真实模型决策

把 `think` 换成一次真实的 LLM 调用，输出结构化决策（`action` + `arguments`）。要求：

- 用环境变量读取 API Key，不写进代码。
- 为模型输出增加校验：工具名必须存在于工具表，参数必须通过类型检查。
- 记录每次调用的 token 用量。

如果暂时没有可用 Key，可以先实现校验与日志部分，用一个返回固定 JSON 的假客户端替代，并在文档中注明"未验证真实模型行为"。

## 总结

- Agent 的本质是"让模型参与多步执行"，由模型、工具、记忆、规划四部分组成。
- 最小骨架只需要"决策节点 + 执行节点"，但真实可用还需要循环边、终止条件、错误回传。
- ReAct 提供的是"推理与行动交替"的范式，具体可以用文本解析或原生工具调用实现。
- 固定工作流在确定性和可测试性上优于 Agent；优先用工作流，只在需要判断的环节引入模型。
- 生产风险集中在四个方面：误调用、无限循环、不可逆副作用、提示词注入。
- 没有执行轨迹和终止条件的 Agent 不能上线。

## 参考资料

1. Yao 等：《ReAct: Synergizing Reasoning and Acting in Language Models》，arXiv:2210.03629，2022，https://arxiv.org/abs/2210.03629 ，访问日期：2026-12-01。
2. Anthropic：《Building effective agents》，https://www.anthropic.com/research/building-effective-agents ，访问日期：2026-12-01。
3. LangGraph 官方文档：https://langchain-ai.github.io/langgraph/ ，访问日期：2026-12-01。
4. LangGraph 仓库（版本 1.2.24 为本文验证版本）：https://github.com/langchain-ai/langgraph ，访问日期：2026-12-01。
5. OpenAI：《Function calling 指南》，https://platform.openai.com/docs/guides/function-calling ，访问日期：2026-12-01。

## 下一步学习

- 想知道"循环"具体怎么加、怎么防止无限循环，读 [Agent 的工作原理](/articles/agent-loop)，那篇会给完整的 `max_steps` 与连续失败防护实现。
- 想从零写出一个带真实模型、真实工具的 Agent，读 [从零实现一个 Python Agent](/articles/build-agent-from-scratch)。
- 想比较不同框架再决定技术栈，读 [Agent 框架对比](/articles/agent-framework-comparison)。
- 想让 Agent 调用外部系统标准化，读 [MCP 是什么](/articles/mcp-explained)。
