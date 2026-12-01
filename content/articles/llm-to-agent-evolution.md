---
title: "从大语言模型到 AI Agent：AI 应用开发的技术演进"
slug: llm-to-agent-evolution
summary: "梳理 AI 应用从传统程序到 LLM、再到 Agent 的演进路线，理解三者边界、Agent 能力组成和适用场景，建立后续 Agent 工程学习的全景视角。"
difficulty: beginner
read_time: 12
tags: ["agent", "llm"]
published: true
---

## 学习目标

读完本文后，你应该能够：

1. 清楚区分**传统程序**、**LLM 应用**和 **Agent** 三种不同范式的核心差异。
2. 画出 AI 应用从 2020 年至今的四阶段演进路径，并解释每一阶段解决了什么痛点。
3. 列出 Agent 的五种核心能力（感知、推理、行动、记忆、规划），并说明每种能力的作用。
4. 判断一个问题更适合用 LLM 直接回答、用 Function Calling、还是用完整 Agent 来解决。
5. 用 10 行 Python 代码对比一个传统程序和一个 Agent 风格程序的差异。

## 前置知识

建议先读过现有的 `/articles/llm-explained`，了解 LLM 的基本原理、下一个 token 预测机制和训练流程。如果你没读过也不要紧，文中必要处会做简短回顾。

## 为什么需要这项技术

传统计算机程序有三个**根本性局限**：

1. **输入必须精确**：函数 `calculate(3, 5, "+")` 接收的是三个严格类型参数——如果你说"帮我算三加五"，程序根本接不住。
2. **逻辑必须硬编码**：`if operator == "+" else ...` 把所有可能的分支写死了。遇到没考虑过的输入，要么报错要么输出"不符合预期"。
3. **不会主动探索**：程序只能被动接收输入、返回输出，不会自己查资料、调其他程序、也不会在失败时换一种策略再试。

大语言模型解决了第一个问题——**自然语言输入 → 结构化输出**。但 LLM 本身也有局限：

- 它是**无状态**的——对话窗口之外的事情它不记得。
- 它**没有行动能力**——只能"说"，不能真的去查天气、调用 API、写文件。
- 它**不会自我纠错**——如果第一次回答错了，除非你明确告诉它哪里错了，否则它不会知道。

Agent 就是为了补齐这三个短板而生的。它把 LLM 当作大脑，在外面套上一层**循环执行 + 工具调用 + 状态管理**的外壳，让模型从"只会说话的回答者"进化为"能完成任务的行动者"。

## 核心概念

在进一步讨论之前，先把三个关键概念的边界画清楚。

### 什么是 LLM

**大语言模型（Large Language Model, LLM）** 是一种在海量文本上训练的神经网络，核心能力是**下一个 token 预测**。给定一段文字前缀，它预测最可能跟着出现的下一个词或字符。

LLM 的输入输出都**在文本层面**——你说一句话，它回一句话。它本质上是一个"超强大的文本补全器"。

### 什么是 AI 应用

**AI 应用（AI Application）** 是把 LLM 当作一个**能力模块**嵌入到传统程序中，让原本需要硬编码逻辑的环节交给模型处理。常见的形态：

- 一个调用 `openai.chat.completions.create(prompt)` 的脚本
- 一个把用户问题发给模型、把结果展示给用户的聊天界面
- 一个用 LLM 做文本分类、摘要、翻译的后端服务

AI 应用的特点：**一次调用，一次回答**。它不循环，不调工具（除非应用代码自己写死了某个 API 调用逻辑），不维护跨对话状态（除非应用自己存了）。

### 什么是 Agent

**Agent（智能体）** 是一种架构：把 LLM 放进一个**循环**里，让它反复做三个动作——**思考 → 行动 → 观察结果**，直到任务完成或达到终止条件。

Agent 相比普通 AI 应用多出的不是某个单一功能，而是一种**模式**：

| 维度 | AI 应用 | Agent |
|---|---|---|
| 调用模式 | 一次调用一次回答 | 循环多步，直到完成 |
| 工具调用 | 应用代码硬编码 | 模型自主决定调哪个工具 |
| 状态管理 | 应用层按需存储 | 循环自动维护消息历史 |
| 失败处理 | 报错或重试 | 模型可以换一种策略再试 |

**一句话总结**：LLM 是大脑，AI 应用是大脑的单次使用，Agent 是大脑 + 手脚 + 循环执行机制的完整有机体。

## 技术演进路径

从 2020 年 GPT-3 发布到今天，AI 应用的开发范式经历了清晰的四阶段演进。

### 阶段一：传统脚本 + LLM API（2020-2022）

开发者把 LLM 当作一个**智能函数**来调用：

```text
用户输入 → 应用代码（拼接 Prompt）→ LLM API → 解析结果 → 返回用户
```

应用代码控制一切：Prompt 怎么拼、传什么参数、结果怎么解析。LLM 只是其中一个调用节点，跟调一个天气 API 没有本质区别。

**痛点**：复杂任务需要多轮时，应用代码要自己维护"对话状态"和"下一步该做什么"的逻辑——很快就变成一堆 `if/else`。

### 阶段二：Prompt 工程 + 对话历史（2022-2023 初）

开发者开始把**对话历史**作为上下文传给模型，让模型自己维持"记忆"。同时用 System Prompt、Few-shot 等技巧让模型输出更稳定。

```text
System Prompt（角色设定）
    + 历史消息（对话上下文）
    + 当前用户消息
    → LLM → 回复
```

这阶段的代表是各种 Chatbot 和 Copilot 产品。但模型仍然**只会说、不会做**——它说"帮你查一下明天的天气"，但不会真的去调天气 API。

### 阶段三：Function Calling / Tool Use（2023 中）

OpenAI 在 GPT-4 上推出 **Function Calling** 后，模型第一次有了**请求执行外部动作**的能力：

```text
模型输出普通文本？
  └─ 是 → 直接回复用户
  └─ 否 → 返回 Tool Call（工具名 + JSON 参数）
           → 应用层执行真实函数
           → 把执行结果回传模型
           → 模型再决定下一步
```

关键变化：**工具调用的决策权从应用层转移到了模型**。应用层只需要注册工具和执行逻辑，模型自己判断什么时候需要调工具、调哪个、参数怎么拼。

> 这一阶段的实现细节在 `/articles/function-calling` 有完整讲解。

### 阶段四：Agent Loop（2023 末至今）

Function Calling 解决了"单次工具调用"的问题，但复杂任务往往需要**多步、多工具、带纠错**的执行。Agent Loop 就是把 Function Calling 的单次流程放进一个 **while 循环**里：

```text
while 未终止:
    模型看当前上下文 → 决定：直接回答 / 调工具
    如果调工具 → 执行 → 把结果加回上下文
    如果直接回答 → 结束循环
```

代表产品是 LangChain、AutoGPT、Devin、以及现在各种框架中的 "Agent" 模块。

> Loop 的终止条件、最大步数限制、滑动窗口等工程细节在 `/articles/agent-loop` 中有系统讲解。

### 演进总览

```text
传统脚本           LLM 对话          Function Calling         Agent Loop
(2020-)          (2022-2023初)      (2023中)               (2023末-)
┌────────┐      ┌──────────┐      ┌──────────────┐      ┌──────────────────┐
│ 用户输入 │      │ System    │      │ 工具注册表    │      │ while not done:  │
│ 应用逻辑 │      │ + 历史消息 │      │ 模型选工具    │      │   模型决策        │
│ LLM API │      │ + 用户消息 │      │ 应用执行      │      │   → 回答 or 工具  │
│ 解析结果 │      │ → LLM     │      │ 结果回传模型  │      │   工具执行        │
│ 返回    │      │ → 回复    │      │ → 模型再决定  │      │   结果回传        │
└────────┘      └──────────┘      └──────────────┘      └──────────────────┘
  ├─ 应用层全控制                  ├─ 模型决定何时调工具 ──┐
  ├─ LLM 是"工具"                  └─ 应用只负责注册/执行  │
  └─ 无对话记忆                                           ├─ 循环多步执行
                                                          └─ 模型决策中心
```

## Agent 的能力组成

一个完整的 Agent，通常具备五种核心能力。不同框架和实现侧重点不同，但基本绕不开这五件事。

### 感知（Perception）

Agent 获取输入的能力。输入来源包括：

- 用户的自然语言问题
- 工具执行返回的结果
- 系统预设的初始状态
- （某些场景下）文件、数据库、API 响应等外部数据

Agent 把所有输入转换成统一的**消息格式**（通常是 role + content 的对话历史），交给 LLM 处理。

### 推理（Reasoning）

这是 LLM 本身的能力——根据当前上下文生成下一步决策。Agent 不要求模型做链式思考（Chain-of-Thought），但要求模型能正确识别"当前状态下应该做什么"。

推理的产物是两种之一：

- 一条**直接回答**——任务完成，输出给用户
- 一个 **Tool Call 请求**——包含工具名和 JSON 格式参数

### 行动（Action）

Agent 执行外部动作的能力。**行动 = 工具注册表 + 执行器**：

- 工具注册表：列出所有可用工具、它们的参数 Schema 和对应的 Python 函数
- 执行器：接收模型生成的 Tool Call 参数，调用真实函数，捕获异常，返回结果

> 工具的注册、Schema 定义、异常处理等工程实现见 `/articles/agent-tool-calling`。

### 记忆（Memory）

Agent 跨轮次保留信息的能力。主要分两类：

- **短期记忆**：消息历史本身就是短期记忆，但它有上限（上下文窗口），需要用滑动窗口或摘要压缩
- **长期记忆**：把重要信息写入外部存储（向量库、数据库、文件），需要时检索回来

> 记忆的分层设计、写入时机、检索策略见 `/articles/agent-memory`。

### 规划（Planning）

Agent 把复杂任务拆解成子任务、按顺序执行、失败时换策略的能力。这是比"行动"更高阶的能力——行动是"做一件事"，规划是"决定做哪几件事、按什么顺序、每件事之间依赖什么"。

**注意**：不是所有 Agent 都有显式规划能力。很多简单 Agent（包括 P0 收官项目里实现的那个）只有循环 + 行动，没有独立的"计划生成器"。显式 Planning 是 intermediate 难度的进阶话题，在 roadmap 中单独有一篇文章覆盖。

## AI 应用 vs Agent：什么时候用哪个

这是最实用的问题。下面给出三个判断维度，帮你快速选型。

### 任务复杂度

| 任务类型 | 特征 | 推荐方案 |
|---|---|---|
| 单次转换 | 翻译、摘要、分类、改文风 | 直接调 LLM API |
| 单步决策 | 问答、文本生成、简单 Prompt | AI 应用（Prompt 工程） |
| 多步执行 | 需要查资料、调多个工具、带纠错 | Agent |

### 工具需求

- **不需要工具** → 直接用 LLM 就够了
- **只需要一个工具、且调用条件固定** → Function Calling 够用（不一定需要完整 Agent Loop）
- **需要多个工具、且什么时候调哪个由问题内容决定** → Agent Loop

### 错误恢复

- **一次失败就终止** → 简单 AI 应用
- **失败后换策略重试** → Agent（循环本身就是容错机制）
- **需要记住中间结果、后续步骤依赖前面输出** → Agent（消息历史自动维护）

## Agent 的局限性

Agent 很强，但它不是万能的。在投入开发之前，先了解它做不好什么。

### 成本和延迟

Agent 的每一步循环都是一次 LLM 调用。一个完成的任务可能消耗：

- 2-10 次 LLM API 调用
- 每次调用带完整对话历史（token 成本随循环步数线性增长）
- 工具执行可能额外花费几秒到几十秒

对于只需要"给我一个答案"的场景，Agent 是**杀鸡用牛刀**——不仅贵，还慢。

### 终止条件难写对

Agent Loop 的"什么时候停下来"是个工程难题：

- 模型可能永远觉得自己还需要调工具（进入无限循环）
- 模型可能过早结束（没完成任务就返回了）
- 有些任务天然没有明确终点（"帮我调研一下 XX 方向的最新进展"）

常见对策：`max_steps` 硬限制、连续失败计数、模型自己说"我完成了"。但没有银弹。

> 这些终止保护的具体实现见 `/articles/agent-loop`。

### 模型质量决定边界

Agent 的核心决策（什么时候调工具、参数怎么拼、换什么策略）全靠 LLM。如果模型本身能力不足，Agent 只会把模型的弱点放大——更贵、更慢，但结果不一定比单次调用好。

### 安全风险

Agent 能执行工具调用，意味着它能触发真实操作：发邮件、删数据、付费 API 调用。如果 Prompt 被注入攻击，可能导致未授权操作。Agent 架构比普通 AI 应用**天然暴露更多攻击面**。

## 代码小示例

下面用两段极简 Python 代码，对比一个"传统程序"和一个"Agent 风格程序"处理同一个问题的差异。

问题：**用户说"帮我算一下 3+5*2"，程序需要返回计算结果。**

### 传统程序

**完整可运行示例**：

```python
def calculate(expression: str) -> float:
    # 硬编码：解析表达式 → 调 eval → 返回
    # 注意：生产中绝不要直接 eval 用户输入，这里只是演示
    return eval(expression)


# 应用层：解析自然语言 → 提取数字和运算符 → 调用 calculate
def handle_user_input(text: str) -> str:
    if "计算" in text or "算" in text:
        # 正则提取数学表达式
        import re
        exprs = re.findall(r"[\d+\-*/()]+", text)
        if exprs:
            try:
                result = calculate(exprs[0])
                return f"计算结果：{result}"
            except Exception as e:
                return f"计算出错：{e}"
    return "抱歉，我只能帮你计算数学表达式。"


print(handle_user_input("帮我算一下 3+5*2"))
# 输出：计算结果：13
```

这段代码的特点：

- `handle_user_input` 里的 `if "计算" in text` 和正则提取都是**硬编码**
- 如果用户说"帮我查一下北京今天的天气"——**程序完全没考虑这个分支，只能返回默认拒绝**
- 没有循环，没有自我纠错的能力

### Agent 风格程序

**关键代码片段**（使用 P0 收官项目的 Mock LLM，完整项目见 `/articles/build-agent-from-scratch`）：

```python
import asyncio
from mini_agent.agent import run_agent_loop
from mini_agent.llm_client import create_llm_client

async def handle_with_agent(user_query: str) -> str:
    llm = create_llm_client()  # MockLLMClient，不需要真实 API Key

    status, answer, records, steps = await run_agent_loop(
        llm=llm,
        initial_messages=[
            {"role": "system", "content": "你是一个能调用工具解决问题的助手。"},
            {"role": "user", "content": user_query},
        ],
        max_steps=5,
    )

    print(f"状态: {status.value}, 步数: {steps}")
    for r in records:
        print(f"  [{r.step}] {r.action}: {r.detail[:50]}")

    return answer or "(任务未完成)"


asyncio.run(handle_with_agent("帮我算一下 3+5*2"))
# 输出（示意）：
# 状态: completed, 步数: 2
#   [1] tool_call: simple_calculator({"expression": "3+5*2"})
#   [2] final_answer: 计算完成，结果是 13
```

这段代码的特点：

- 应用层**不硬编码任何关键词匹配**——"计算"、"算"、"calc"、"expression" 都能被模型识别
- 如果改成"帮我查一下北京的人口"——**应用层代码一行不用改**，模型会自动选择 `get_city_population` 工具
- 循环 + 状态自动维护 → 模型可以在失败时换策略再试

### 对比结论

| 维度 | 传统程序 | Agent |
|---|---|---|
| 新增任务类型 | 改代码加 if/else | 注册新工具即可 |
| 自然语言理解 | 正则/关键词硬编码 | 模型自己理解 |
| 多步执行 | 手写状态机 | Agent Loop 自动处理 |
| 纠错能力 | 无 | 模型换策略重试 |

**什么时候选哪个**：如果你的需求在开发时就能枚举完所有可能输入，传统程序最快最省。如果需求不确定、或者输入是开放式的自然语言，Agent 的灵活性才值得额外的成本和复杂度。

## 总结

这篇文章带你建立了三个关键认知：

1. **范式差异**：LLM 是能力模块，AI 应用是单次调用，Agent 是循环执行架构。三者不是"谁替代谁"的关系，而是**同一套工具箱里的不同工具**。

2. **演进路径**：从传统脚本 → 对话历史 → Function Calling → Agent Loop，每一阶段解决的都是上一阶段暴露的具体痛点，不是为了"更炫"而炫。

3. **能力边界**：Agent 的五件事（感知/推理/行动/记忆/规划）决定了它能做什么；而它的成本、延迟、终止条件和安全风险决定了它**不该做什么**。

后面 9 篇 P0 文章已经把 Agent 工程所需的全套积木搭好了——从最小 Python 项目、LLM API、Function Calling，到 Agent Loop、工具注册、记忆管理和 FastAPI 服务。P0 收官的 `build-agent-from-scratch` 文章把所有积木拼成一个能跑的最小 Agent。

**接下来**，P1 批次会把 Agent 工程的深度拓展到：AI 应用的完整演进案例、Agent Planning、RAG 体系、Agent 框架选型等更进阶的话题。

## 参考资料

1. OpenAI：《Function Calling》官方文档，https://platform.openai.com/docs/guides/function-calling，访问日期：2026-12-01。
2. Anthropic：《Building effective agents》，https://www.anthropic.com/research/building-effective-agents，访问日期：2026-12-01。
3. Lewis et al.：《Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks》，NeurIPS 2020，https://arxiv.org/abs/2005.11401。

## 下一步学习

- 如果你想知道 Agent Loop 内部怎么跑、终止条件怎么写——看 `/articles/agent-loop`（P0 第 5 篇，intermediate）。
- 如果你想知道 Function Calling 到底怎么调、消息链长什么样——看 `/articles/function-calling`（P0 第 4 篇，intermediate）。
- 如果你想亲手搭一个完整能跑的 Agent 项目——看 `/articles/build-agent-from-scratch`（P0 收官，advanced）。
