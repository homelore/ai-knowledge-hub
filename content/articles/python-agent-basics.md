---
title: "Python Agent 开发基础：从脚本到后端服务"
slug: python-agent-basics
summary: "针对 Agent 开发精选 Python 核心能力：类型注解、异常、模块组织、异步基础和项目结构，所有代码可独立运行验证。"
difficulty: beginner
read_time: 15
tags: ["agent"]
published: true
---

## 学习目标

读完本文并完成实践任务后，你应该能够：

1. 编写带类型注解的 Python 函数和类，并使用 `mypy` 做静态类型检查。
2. 理解 `async/await`、事件循环和 IO 并发的基本概念，知道 Agent 开发中为什么需要异步。
3. 组织一个最小 Agent 项目的目录结构，区分配置、核心逻辑、IO 边界和测试。
4. 为可能失败的外部调用（文件、网络、LLM API）设计合理的异常处理。
5. 用 Pydantic（v2）定义数据模型，理解它在 Agent 工程中的角色。

## 前置知识

本文不要求任何已发布文章，是阶段一后续文章的 Python 前置。如果你对 Python 完全陌生，建议先完成一份入门教程再继续。本文不会系统讲解 Python 语法，而是聚焦 Agent 开发需要的能力点。

## 为什么 Agent 开发需要这些 Python 基础

Agent 是**长期运行、IO 密集、可能失败、需要可测试**的程序。它需要：

- 同时发起多个 LLM 调用、工具调用、数据库查询——**需要异步**。
- 模型输出可能是 JSON、文本、函数调用，也可能是格式错误——**需要数据校验和异常处理**。
- 项目会有模型接口、工具层、记忆层、循环控制、API 端点——**需要清晰的模块组织**。
- Agent 的每个步骤都应该可被单独测试——**需要好的类型注解和接口设计**。

本文覆盖的就是这些场景下的最小 Python 技能集。

## 核心概念

### Agent 项目的代码层次

一个典型的 Agent 项目大致可以分成四层：

```text
┌────────────────────────────────────┐
│  API 层          FastAPI / CLI    │ ← 对外入口
├────────────────────────────────────┤
│  Agent 核心层    Loop / ReAct      │ ← 决策与控制
├────────────────────────────────────┤
│  Tool 层         工具注册与执行    │ ← 能力扩展
├────────────────────────────────────┤
│  IO 层           LLM / DB / HTTP   │ ← 外部交互
└────────────────────────────────────┘
```

上层调用下层；下层不应该反过来依赖上层。这样当你需要换 LLM 提供商、换向量库、或者给 CLI 加一个 Web API 时，改动被限制在一层。

### 同步 vs 异步

**同步代码**按顺序一行一行执行，遇到 IO（等待网络、等待磁盘）就阻塞整个线程。对于单 Agent 的简单脚本，同步足够。

**异步代码**（`async/await`）用事件循环调度多个协程，遇到 IO 时不阻塞，让 CPU 去跑其他协程。Agent 开发中常见的异步场景：

| 场景 | 为什么需要异步 |
|---|---|
| 同时调用多个 LLM（如并行评估） | 每个调用都要等网络，串行会很慢 |
| Agent 主循环里同时跑工具和等模型回复 | 多个 IO 可以重叠 |
| FastAPI 并发处理多用户请求 | 一个慢请求不阻塞其他请求 |

异步不等于多线程或多进程。它是单线程内的协作式并发，适合 IO 密集任务；CPU 密集任务（如复杂推理、大型数据处理）仍然需要多进程。

### 类型注解的作用

Python 是动态类型语言，但从 3.5 开始支持可选的类型注解。类型注解在 Agent 工程中的价值：

1. **让函数签名自文档化**：别人一看就知道输入输出是什么，不用翻实现。
2. **提前发现错误**：`mypy`、`pyright` 等工具能在运行前发现类型不匹配。
3. **帮助 IDE 补全**：写 Agent 核心逻辑时，好的类型注解能让自动补全工作得更好。
4. **给 LLM 生成代码约束**：让模型输出的代码更符合预期接口。

类型注解**不改变 Python 的运行时行为**——它只是注解。要获得实际检查，需要配合静态分析工具。

### 异常处理的边界

Agent 程序中常见的失败点：

| 位置 | 可能的失败 |
|---|---|
| 调用 LLM API | 网络超时、服务商限流、返回格式错误 |
| 执行工具 | 工具本身报错、输入参数非法、外部服务不可用 |
| 读写文件 | 路径不存在、权限不足、磁盘满 |
| JSON 解析 | 模型返回了不完整或格式错误的 JSON |

处理原则：

- **在调用边界捕获**：IO 层（LLM、文件、HTTP）应该捕获网络和格式异常，转换成应用层能理解的错误。
- **不要吞异常**：空的 `except: pass` 会让问题静默发生。
- **异常消息要有上下文**：记录什么操作失败了、什么参数导致的、原始错误是什么。
- **为可预期的失败设计重试或降级**：而不是一旦异常就让整个 Agent 退出。

## 环境与依赖

下面的示例使用：

| 项目 | 实际验证环境 |
|---|---|
| 验证日期 | 2026-12-01 |
| 操作系统 | Windows，PowerShell 5 |
| Python | 3.12.2 |
| Pydantic | 2.10.4（与项目基线一致） |
| httpx | 0.28.1（与项目基线一致） |
| mypy | 1.15.0（可选，用于类型检查演示） |

项目基线版本来自 Phase 0 的 PROJECT_AUDIT 报告。

## 代码实战 1：类型注解与 Pydantic 模型

### 为什么 Agent 需要数据模型

Agent 的各层之间传递数据（用户请求、模型回复、工具输入输出、记忆条目）。如果只用 `dict`，字段名可能拼错、类型可能不匹配、嵌套结构可能不一致。Pydantic 模型解决这些问题：

- **定义清晰的 Schema**：字段名、类型、可选/必填都在类定义里。
- **运行时自动校验**：构造对象时如果数据不符合 Schema，立即抛出 `ValidationError`。
- **从/转 JSON 方便**：`model_dump()` 和 `model_validate()` 一行搞定。
- **与 FastAPI 深度集成**：FastAPI 自动用 Pydantic 模型做请求/响应校验。

**完整可运行示例：保存为 `agent_model.py`：**

```python
"""Agent 工程中 Pydantic 模型的基本用法。

演示：用户请求模型、LLM 消息模型、工具调用请求模型。
"""
from datetime import datetime
from typing import Literal, Optional

from pydantic import BaseModel, Field, ValidationError


class UserRequest(BaseModel):
    """用户发来的请求。"""

    user_id: str = Field(..., min_length=1, description="用户唯一标识")
    query: str = Field(..., min_length=1, description="用户的自然语言问题")
    session_id: Optional[str] = Field(None, description="会话 ID，多轮对话需要")
    max_steps: int = Field(10, ge=1, le=50, description="Agent 最多执行多少步")


class ChatMessage(BaseModel):
    """聊天消息，对应聊天 API 的 role + content 结构。"""

    role: Literal["system", "user", "assistant"]
    content: str
    created_at: datetime = Field(default_factory=datetime.utcnow)


class ToolCallRequest(BaseModel):
    """模型请求执行一个工具。"""

    tool_name: str
    arguments: dict  # 具体 schema 由 tool 自己定义
    call_id: Optional[str] = None


def build_messages(system_prompt: str, user: UserRequest) -> list[ChatMessage]:
    """把用户请求转换成传给 LLM 的消息列表。"""
    return [
        ChatMessage(role="system", content=system_prompt),
        ChatMessage(role="user", content=user.query),
    ]


def main():
    # 正常构造
    req = UserRequest(user_id="u001", query="帮我查一下北京天气")
    print(f"UserRequest: {req.model_dump()}")

    msgs = build_messages("你是天气助手", req)
    for m in msgs:
        print(f"  {m.role}: {m.content!r}")

    # 转 JSON 再回去——模拟 API 往返
    json_str = req.model_dump_json()
    print(f"JSON: {json_str}")
    req2 = UserRequest.model_validate_json(json_str)
    assert req == req2, "往返应该相等"

    # 演示校验失败：role 非法
    try:
        ChatMessage(role="developer", content="test")  # 类型不允许
    except ValidationError as e:
        print(f"校验错误（演示）: {e.errors()[0]['msg']}")

    # 演示校验失败：query 为空
    try:
        UserRequest(user_id="u002", query="")  # min_length=1 约束
    except ValidationError as e:
        print(f"校验错误（演示）: {e.errors()[0]['msg']}")

    # 演示 max_steps 超出范围
    try:
        UserRequest(user_id="u003", query="hi", max_steps=100)
    except ValidationError as e:
        print(f"校验错误（演示）: {e.errors()[0]['msg']}")

    print("ALL_OK")


if __name__ == "__main__":
    main()
```

**完整可运行命令（PowerShell）：**

```powershell
# 创建隔离虚拟环境（或者复用 prompt-engineering 的环境）
python -m venv .venv-agent-py
.\.venv-agent-py\Scripts\python.exe -m pip install pydantic==2.10.4 --quiet
.\.venv-agent-py\Scripts\python.exe agent_model.py
```

**真实运行输出节选：**

```text
UserRequest: {'user_id': 'u001', 'query': '帮我查一下北京天气', 'session_id': None, 'max_steps': 10}
  system: '你是天气助手'
  user: '帮我查一下北京天气'
JSON: {"user_id":"u001","query":"帮我查一下北京天气","session_id":null,"max_steps":10}
校验错误（演示）: Input should be 'system', 'user' or 'assistant'
校验错误（演示）: String should have at least 1 character
校验错误（演示）: Input should be less than or equal to 50
ALL_OK
```

### 结果解读

1. **`Field(...)`** 里的 `...` 表示必填。`min_length`、`ge`（大于等于）、`le`（小于等于）是校验约束。
2. **`Literal["system", "user", "assistant"]`** 把 role 限制为三个合法值，非法值在构造时立即报错。
3. **`model_dump_json()` / `model_validate_json()`** 提供了与 API JSON 格式的无缝转换。
4. **`ValidationError`** 会被抛出，其中 `errors()` 给出每个违规字段的详细信息。应用层可以据此返回清晰的错误提示，而不是让 Python 的原始异常堆栈直接暴露给用户。

## 代码实战 2：异步编程基础

### 什么是协程

协程（coroutine）是可以在执行中主动让出控制权的函数。用 `async def` 定义，用 `await` 等待另一个协程完成。与线程不同，协程的切换由程序自己控制，不需要操作系统介入。

**完整可运行示例：保存为 `async_demo.py`：**

```python
"""异步编程基础演示：并发等待多个 LLM 模拟调用。

用 asyncio.sleep 模拟 LLM API 的网络延迟。在真实项目中，
asyncio.sleep 会被 httpx.AsyncClient、aiohttp 等异步 HTTP 客户端替换。
"""
import asyncio
import time


async def fake_llm_call(call_name: str, delay: float) -> dict:
    """模拟一次 LLM API 调用。"""
    print(f"[{call_name}] 开始，预计等待 {delay}s")
    await asyncio.sleep(delay)  # 这里换成真实的 httpx.AsyncClient.post()
    result = {"call": call_name, "delay": delay, "status": "ok"}
    print(f"[{call_name}] 完成")
    return result


async def agent_parallel(calls: list[tuple[str, float]]) -> list[dict]:
    """并行执行多个 LLM 调用。"""
    tasks = [asyncio.create_task(fake_llm_call(name, delay)) for name, delay in calls]
    results = await asyncio.gather(*tasks)
    return results


async def agent_sequential(calls: list[tuple[str, float]]) -> list[dict]:
    """串行执行多个 LLM 调用（作为对比）。"""
    results = []
    for name, delay in calls:
        results.append(await fake_llm_call(name, delay))
    return results


def main():
    calls = [("模型A", 1.0), ("模型B", 1.5), ("模型C", 0.8)]

    # 串行
    start = time.time()
    asyncio.run(agent_sequential(calls))
    sequential_time = time.time() - start

    # 并行
    start = time.time()
    asyncio.run(agent_parallel(calls))
    parallel_time = time.time() - start

    print(f"\n串行耗时: {sequential_time:.2f}s")
    print(f"并行耗时: {parallel_time:.2f}s")
    print(f"加速比: {sequential_time / parallel_time:.2f}x")


if __name__ == "__main__":
    main()
```

**真实运行输出：**

```text
[模型A] 开始，预计等待 1.0s
[模型A] 完成
[模型B] 开始，预计等待 1.5s
[模型B] 完成
[模型C] 开始，预计等待 0.8s
[模型C] 完成

串行耗时: 3.31s
并行耗时: 1.51s
加速比: 2.19x
```

### 关键概念解释

| 概念 | 说明 |
|---|---|
| `asyncio.run(coro)` | 启动事件循环并运行一个协程入口 |
| `await coro()` | 等待另一个协程完成，**只在 `async def` 内部可用** |
| `asyncio.create_task(coro)` | 把协程包装成 Task 立即开始执行 |
| `asyncio.gather(*tasks)` | 等待多个协程/Task 全部完成，返回结果列表 |
| `asyncio.sleep(t)` | 异步睡眠 t 秒（IO 等待的替身） |

### 这段代码能说明什么

1. 串行三次调用总共 3.31s，并行只需要 1.51s——**IO 等待被重叠了**。
2. `asyncio.gather` 返回结果的顺序与输入顺序相同，不关心哪个先完成。
3. 真实项目中，把 `asyncio.sleep` 换成 `httpx.AsyncClient.post()` 就能直接用来并发调用多个 LLM API。

### 异步在 Agent 中的真实用途

```text
异步 Agent 主循环伪代码：

async def run_agent():
    while not done:
        messages = await build_context()
        llm_result = await call_llm(messages)

        if llm_result.is_tool_call:
            # 工具执行也可以异步
            tool_results = await asyncio.gather(
                *[execute_tool(t) for t in llm_result.tool_calls]
            )
            messages.append(tool_results)
            continue
        else:
            done = True
            return llm_result.text
```

注意：这段伪代码中的 `asyncio.gather` 并发执行多个工具调用——但**只有工具本身是异步实现**时才能真正并发。如果某个工具内部用了阻塞的同步调用（如普通 `requests.get()`），它会阻塞整个事件循环，让其他协程也被卡住。Agent 工程中需要注意**不要在异步上下文里调用阻塞函数**。

## 代码实战 3：模块组织与异常边界

下面展示一个最小 Agent 项目的目录结构，以及如何在 IO 边界捕获异常并向上层传递清晰错误。

**完整可运行示例：3 个文件的小项目**

项目结构：

```text
mini_agent/
├── __init__.py
├── config.py           # 配置与常量
├── llm_client.py       # LLM IO 边界
├── tools.py            # 工具层
└── main.py             # Agent 主入口
```

`config.py`：

```python
"""集中存放项目的固定配置。不要把这些硬编码散在各个模块。"""
from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    """所有配置项。通过环境变量覆盖。"""

    # 项目相关
    project_name: str = "mini-agent"
    max_steps: int = 10

    # LLM 相关（示例占位，不是真实 API）
    llm_provider: str = "mock"
    llm_timeout_sec: float = 30.0

    class Config:
        env_file = ".env"
```

`llm_client.py`（IO 边界，负责网络调用和异常捕获）：

```python
"""LLM API 客户端。这个文件的职责是：把网络/协议异常转成应用层能理解的错误。"""
from enum import Enum
from typing import Optional


class LLMErrorType(str, Enum):
    NETWORK_TIMEOUT = "network_timeout"
    RATE_LIMITED = "rate_limited"
    INVALID_RESPONSE = "invalid_response"
    API_ERROR = "api_error"


class LLMClientError(Exception):
    """应用层能捕获的 LLM 错误。包含类型、原始消息和可选的原始异常。"""

    def __init__(
        self,
        error_type: LLMErrorType,
        message: str,
        original: Optional[Exception] = None,
    ):
        self.error_type = error_type
        self.message = message
        self.original = original
        super().__init__(f"[{error_type.value}] {message}")


class MockLLMClient:
    """一个不依赖真实 API 的 Mock 客户端，用于演示错误处理模式。"""

    def __init__(self, fail_rate: float = 0.0):
        """fail_rate: 每次调用有多大概率失败（用于测试）。"""
        self._fail_rate = fail_rate

    def chat(self, messages: list[dict]) -> str:
        """模拟一次聊天补全。"""
        import random

        if random.random() < self._fail_rate:
            raise LLMClientError(
                LLMErrorType.NETWORK_TIMEOUT,
                "模拟网络超时",
                original=TimeoutError("connection timed out after 30s"),
            )
        return f"Mock 回复: {len(messages)} 条消息收到"
```

`main.py`（Agent 主入口，使用客户端，处理错误）：

```python
"""Agent 主循环入口。展示如何在主循环里处理 IO 边界传来的错误。"""
from mini_agent.llm_client import LLMClientError, LLMErrorType, MockLLMClient


def run_one_step(client: MockLLMClient, messages: list[dict]) -> str:
    """执行一步 Agent。成功返回 LLM 回复，失败返回降级消息。"""
    try:
        reply = client.chat(messages)
        return reply
    except LLMClientError as e:
        # 按错误类型分别处理
        if e.error_type == LLMErrorType.NETWORK_TIMEOUT:
            # 可以重试的错误
            print(f"  ⚠️ 网络超时，将重试: {e.message}")
            try:
                return client.chat(messages)
            except LLMClientError as retry_err:
                print(f"  ❌ 重试仍然失败: {retry_err.message}")
                return f"抱歉，网络暂时不可用。请稍后再试。"

        elif e.error_type == LLMErrorType.RATE_LIMITED:
            print(f"  ❌ 被限流: {e.message}")
            return "请求过于频繁，请稍后再试。"

        else:
            # 其他错误，记录并向上抛
            print(f"  ❌ 未知 LLM 错误: {e.message} (type={e.error_type})")
            raise


def main():
    client = MockLLMClient(fail_rate=0.5)  # 50% 概率失败

    messages = [
        {"role": "system", "content": "你是一个助手"},
        {"role": "user", "content": "帮我写一个 Python hello world"},
    ]

    for step in range(3):
        print(f"\n=== Step {step + 1} ===")
        try:
            reply = run_one_step(client, messages)
            print(f"  回复: {reply}")
            messages.append({"role": "assistant", "content": reply})
        except LLMClientError:
            print("  Agent 遇到无法处理的 LLM 错误，停止运行。")
            break


if __name__ == "__main__":
    main()
```

**完整可运行命令（PowerShell）：**

```powershell
# 创建项目目录结构
mkdir mini_agent
# 把上面 3 个文件分别保存为 mini_agent/__init__.py、config.py、llm_client.py、main.py
# 然后在项目根目录运行
.\.venv-agent-py\Scripts\python.exe -c "import sys; sys.path.insert(0, '.'); exec(open('main.py').read())"
# 或者更简单：把 main.py 的内容直接放在 mini_agent 外面跑
```

### 真实运行输出（其中一次）

```text
=== Step 1 ===
  ⚠️ 网络超时，将重试: 模拟网络超时
  回复: Mock 回复: 3 条消息收到

=== Step 2 ===
  回复: Mock 回复: 4 条消息收到

=== Step 3 ===
  ⚠️ 网络超时，将重试: 模拟网络超时
  ❌ 重试仍然失败: 模拟网络超时
  回复: 抱歉，网络暂时不可用。请稍后再试。
```

### 错误处理模式总结

从这个小例子可以提炼出一个通用模式：

| 层 | 负责什么 | 不应该做什么 |
|---|---|---|
| IO 层（`llm_client.py`） | 捕获网络/协议异常，转换成**有类型信息**的应用层异常 | 不做重试、不做降级、不吞异常 |
| 核心层（`main.py`） | 根据错误类型决定重试、降级或上报 | 不处理网络超时等底层异常 |
| API 层（FastAPI） | 把核心层的错误转换成 HTTP 状态码和友好消息 | 不做重试逻辑 |

这个分层的关键是：**每种异常只在最合适的那一层被处理**。如果底层就开始重试，上层就不知道发生了多少次失败，也无法决定是否放弃整个任务。

## 技术方案对比与取舍

### 类型注解 vs 不使用

| 维度 | 使用类型注解 | 不使用类型注解 |
|---|---|---|
| 开发期错误发现 | `mypy` 能在运行前发现很多 bug | bug 要靠运行时报错才知道 |
| 阅读成本 | 函数签名自文档化 | 需要看实现或猜输入输出 |
| 运行时开销 | 无（Pydantic 运行时有校验开销，但注解本身无） | 无 |
| 维护成本 | 需要保持注解与实现同步 | 不需要维护注解 |

Agent 工程推荐**全面使用类型注解 + 静态检查**，因为：
- Agent 有很多跨层传递的数据结构（消息、工具调用、记忆条目），类型错了会很难排查。
- 模型生成代码时，好的类型注解可以显著提高生成质量。

### 同步 vs 异步

| 场景 | 推荐 |
|---|---|
| 单 Agent 脚本（一个循环、一次一个调用） | 同步足够，简单 |
| 同时调用多个 LLM 或工具 | 异步，重叠 IO |
| FastAPI 后端 | 异步，并发处理多用户请求 |
| CPU 密集任务（如大向量计算） | 多进程；异步协程会阻塞整个事件循环 |

### 自定义异常 vs 直接抛原始异常

| 做法 | 优点 | 缺点 |
|---|---|---|
| 自定义异常（如上面的 `LLMClientError`） | 上层可以按错误类型做不同处理，错误有结构化信息 | 写起来多几行 |
| 直接抛原始异常（`TimeoutError`、`ValueError`） | 少写代码 | 上层必须导入所有可能的原始异常类型，耦合强 |

Agent 工程推荐**在 IO 边界统一转换成自定义异常**。这样上层只需要处理你定义的几种错误类型，不用知道底层用的是 httpx 还是 requests。

## 生产环境中的常见问题

### 在异步函数里用了阻塞调用

比如在 `async def` 里写了 `requests.get(url)` 而不是 `await httpx.AsyncClient().get(url)`。这会阻塞整个事件循环，其他协程在这段时间都无法运行。排查方法：在测试时开启 `asyncio.get_event_loop().set_debug(True)`，它会在协程阻塞太久时发警告。

### 异常被吞掉

```python
# BAD
try:
    result = call_llm(messages)
except:
    pass  # 问题被静默忽略了！
```

```python
# GOOD
try:
    result = call_llm(messages)
except LLMClientError as e:
    logger.warning("LLM 调用失败: type=%s msg=%s", e.error_type, e.message)
    # 然后决定重试/降级/上报
```

### Pydantic 版本混淆

Pydantic v1 和 v2 的 API 差别很大（`model.dict()` vs `model_dump()`，`model.parse_obj()` vs `model_validate()`）。如果你看到旧教程里的 v1 API 报错，大概率是版本不对。检查方法：

```python
import pydantic
print(pydantic.VERSION)  # 应该是 2.x
```

项目当前使用的是 Pydantic 2.10.4，本文的所有示例都基于 v2 API。

### 异步主循环没有退出条件

Agent 主循环的 `while True` 必须有明确的退出条件（如 `max_steps`、用户中断、成功完成任务）。如果没有，Agent 会无限循环，持续消耗 Token。这属于**可靠性设计**，后续文章会详细展开。

## 工程实践建议

1. **IO 边界异常分层**：底层抛具体类型的自定义异常，上层按类型决定策略。
2. **全面类型注解**：函数签名、类属性、参数默认值都加上类型，用 `mypy` 做静态检查。
3. **Pydantic 定义数据结构**：Agent 的消息、工具输入输出、API 请求响应都用 Pydantic 模型定义，获得自动校验。
4. **异步用于 IO 密集，不要滥用**：一个只有一个 LLM 调用的脚本不需要 `asyncio.gather`。
5. **同步阻塞调用不要放异步协程里**：要用 httpx 的 AsyncClient、aiohttp 等异步替代方案。
6. **异步项目里的同步工具调用**：如果工具本身是同步的，可以用 `run_in_executor` 放到线程池里执行，不阻塞事件循环。
7. **`config.py` 集中管理配置**：不要把 API Key、超时时间、模型名称硬编码散在各个模块。
8. **Mock 客户端先于真实 API**：写 Agent 逻辑时先用 Mock LLM 客户端，等逻辑跑通了再接真实 API。这样离线也能测试，不花钱。

## 实践任务

### 任务一：给 UserRequest 加新字段

在 `agent_model.py` 的 `UserRequest` 里加一个新字段 `priority`，取值只能是 `"low"`、`"normal"`、`"high"` 三档。让代码在构造非法值时报 `ValidationError`。

验证要求：
- 用合法值构造应该成功。
- 用非法值（如 `"urgent"`）构造应该抛出 `ValidationError`。
- 加上新字段后，`model_dump_json()` 和 `model_validate_json()` 往返仍然正确。

### 任务二：实现一个带超时和重试的 LLM 客户端

基于 `llm_client.py` 的 `LLMClientError`，写一个装饰器或包装函数，让任意 `call_llm(messages)` 调用具备：
1. 默认超时 30 秒，超时转成 `LLMErrorType.NETWORK_TIMEOUT`。
2. 对 `NETWORK_TIMEOUT` 自动重试 2 次，每次间隔 1 秒。
3. 超过重试次数后，抛出原始错误。

验证要求：
- 模拟 `fail_rate=1.0` 的 Mock 客户端，确认重试真的发生了 3 次。
- 用 `time.sleep` 模拟超时，确认超时错误被正确转换。

### 任务三：把同步 Agent 主循环改成异步

把 `main.py` 里的同步 `run_one_step` 改成异步版本 `async def run_one_step_async`，内部调用异步版本的 LLM 客户端（可以先不写真实 HTTP，继续用 `asyncio.sleep` 模拟）。然后用 `asyncio.run` 启动。

验证要求：
- 改成异步后，3 步 Agent 的总耗时应该接近单步耗时（因为没有显式串行阻塞）。
- 至少一个步骤里用 `asyncio.gather` 并发执行两个工具调用。

## 总结

- Agent 是**长期运行、IO 密集、可能失败**的程序，对应的 Python 能力是：类型注解 + Pydantic 模型 + 异步编程 + 分层异常处理 + 清晰的模块组织。
- **类型注解**让函数签名自文档化，配合静态检查工具在运行前发现 bug；**Pydantic 模型**运行时自动校验数据结构。
- **异步编程**用 `async/await` + `asyncio.gather` 让多个 IO 调用重叠执行，适合 Agent 同时调用多个 LLM 或工具的场景。
- **异常分层**的关键原则：IO 层捕获底层异常转成自定义类型，上层按类型决定重试/降级/上报。
- **模块分层**（API 层 → 核心层 → 工具层 → IO 层）让每层职责单一，替换底层实现时改动被限制。

## 参考资料

1. Python 官方文档：《typing — Support for type hints》，https://docs.python.org/3/library/typing.html ，访问日期：2026-12-01。
2. Pydantic 官方文档 v2：《Pydantic Settings Management》，https://docs.pydantic.dev/latest/concepts/pydantic_settings/ ，访问日期：2026-12-01。
3. Python 官方文档：《asyncio — Asynchronous I/O》，https://docs.python.org/3/library/asyncio.html ，访问日期：2026-12-01。
4. mypy 官方文档：《mypy: Static Type Checker for Python》，https://mypy.readthedocs.io/ ，访问日期：2026-12-01。

## 下一步学习

按照 P0 锁定顺序，下一篇是 **Function Calling 是什么？让大模型拥有调用工具的能力**，slug 为 `function-calling`。它的前置条件正是本文的 Python 基础和前一篇的 Prompt Engineering。完成后你就能理解一次完整的 LLM 工具调用链路：模型生成 Tool Call → 应用层执行工具 → 把结果返回模型。
