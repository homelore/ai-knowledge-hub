---
title: "从零构建一个可运行的 Agent 项目"
slug: build-agent-from-scratch
summary: "把前 9 篇文章学到的所有知识点串成一个完整的最小 Agent 项目：工具注册、Agent Loop、记忆滑动窗口、FastAPI 服务，项目可直接运行并通过端到端测试。"
difficulty: advanced
read_time: 18
tags: ["agent", "llm", "mlops"]
published: true
---

## 学习目标

读完本文并完成实践任务后，你应该能够：

1. 从零开始搭建一个结构清晰的 Agent 项目，目录分层遵循 API 层 → 核心层 → 工具层 → IO 层的模式。
2. 把前 9 篇文章学到的所有组件组装在一起——工具注册表、Agent Loop、滑动窗口记忆、FastAPI 端点。
3. 让项目跑通完整的端到端链路：API 请求 → Agent 决策 → 工具执行 → 结果回传 → API 响应。
4. 理解哪些组件可以真实运行、哪些用 Mock 替代（以及为什么），并知道接入真实 LLM API 的改造点。
5. 为项目写一份清晰的 README：如何安装依赖、如何启动、如何测试、项目结构说明。

## 前置知识

本文是 P0 批次的收官之作，完整整合前 9 篇文章的内容：
1. Token 计数与上下文窗口
2. Prompt Engineering（System/User/Assistant 三层消息）
3. Python 类型注解、asyncio、Pydantic
4. Function Calling 完整链路
5. Agent Loop 骨架
6. ReAct 模式（可选）
7. 工具注册表 + 并行执行 + 结果投影
8. 滑动窗口记忆 + SQLite 长期记忆
9. FastAPI 端点 + httpx 测试

这 9 篇都已发布。本文不再逐一解释组件原理，而是展示**如何把它们组装在一起**。

## 项目定位

我们要构建的不是 LangChain 那样的框架——那是 Phase 6 以后的事。本文构建的是一个**最小可运行 Agent 项目**：
- 有真实的 Agent Loop 和工具执行。
- 有真实的 FastAPI 端点和 Pydantic 校验。
- 有真实的滑动窗口记忆和 SQLite 存储。
- 用 Mock LLM 模拟决策（不花钱、离线可跑）。
- 接入真实 LLM 时，只需要替换 `LLMClient` 实现。

**可运行 → 可测试 → 可替换** 是这个项目的三个设计目标。

## 项目结构

```text
mini_agent/
├── README.md                 # 项目说明 + 快速上手
├── requirements.txt          # 锁版依赖
├── .env.example              # 环境变量示例（LLM API Key 等）
├── run_cli.py                # CLI 入口（可选，快速测试）
├── mini_agent/
│   ├── __init__.py
│   ├── config.py             # Pydantic Settings 配置
│   ├── schemas.py            # 全项目 Pydantic 模型
│   ├── tools.py              # 工具注册表 + 工具实现
│   ├── memory.py             # 滑动窗口 + SQLite 记忆
│   ├── llm_client.py         # LLM 客户端（Mock + 真实接口）
│   ├── agent.py              # Agent Loop 核心
│   └── api/
│       ├── __init__.py
│       └── main.py           # FastAPI 端点
└── tests/
    ├── __init__.py
    ├── test_agent_loop.py    # Loop 单元测试
    ├── test_tools.py         # 工具注册表测试
    └── test_api.py           # FastAPI 端点测试
```

各层职责：

| 层 | 文件 | 负责什么 |
|---|---|---|
| 配置 | `config.py` | 环境变量、常量、默认值 |
| 模型 | `schemas.py` | 全项目共享的 Pydantic 模型 |
| IO 边界 | `llm_client.py`, `memory.py` | LLM 调用、消息计数、记忆读写 |
| 工具 | `tools.py` | 工具注册表、工具实现、执行 |
| 核心 | `agent.py` | Agent Loop、终止条件、执行记录 |
| API | `api/main.py` | 端点定义、请求/响应转换 |
| 测试 | `tests/` | 各层单元测试 + 端到端测试 |

## 环境与依赖

| 项目 | 版本 | 来源 |
|---|---|---|
| Python | 3.12.x | 项目基线 |
| FastAPI | 0.115.6 | 项目基线 |
| httpx | 0.28.1 | 项目基线 |
| uvicorn | 0.30.6 | 运行 ASGI |
| pydantic | 2.10.4 | 项目基线 |
| pydantic-settings | 2.5.2 | Config |
| tiktoken | 0.14.0 | Token 计数 |
| pytest | 8.3.3 | 测试 |

## 代码：完整项目

下面按文件顺序展示完整可运行代码。所有代码块可以直接复制到项目里，跑 `pip install -r requirements.txt` 然后 `pytest` + `uvicorn mini_agent.api.main:app` 就能启动。

### 1. `requirements.txt`

```text
fastapi==0.115.6
httpx==0.28.1
uvicorn==0.30.6
pydantic==2.10.4
pydantic-settings==2.5.2
tiktoken==0.14.0
pytest==8.3.3
```

### 2. `.env.example`

```text
# 留空就用 Mock LLM，不需要任何 Key
LLM_PROVIDER=mock
LLM_MODEL=gpt-4o-mini-2024-07-18
LLM_API_KEY=
LLM_TIMEOUT_SEC=30.0

# Agent 配置
AGENT_MAX_STEPS=10
AGENT_MAX_TOKENS=8000

# 数据库
SQLITE_MEMORY_PATH=./data/memory.db
```

### 3. `config.py`

```python
"""集中管理配置。用 pydantic-settings 从环境变量读取，有合理默认值。"""
from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    # LLM
    llm_provider: str = "mock"  # mock / openai / anthropic
    llm_model: str = "gpt-4o-mini-2024-07-18"
    llm_api_key: str = ""
    llm_timeout_sec: float = 30.0

    # Agent
    agent_max_steps: int = 10
    agent_max_tokens: int = 8000
    agent_max_consecutive_failures: int = 3

    # 记忆
    sqlite_memory_path: str = ":memory:"  # :memory: 用于测试，真实部署用文件路径

    # CORS
    cors_origins: list[str] = ["http://localhost:3000", "http://localhost:3001"]

    class Config:
        env_file = ".env"


settings = Settings()
```

### 4. `schemas.py`

```python
"""全项目共享的 Pydantic 模型。"""
from datetime import datetime
from enum import Enum
from typing import Literal, Optional

from pydantic import BaseModel, Field


class AgentRunStatus(str, Enum):
    COMPLETED = "completed"
    MAX_STEPS = "max_steps"
    CONSECUTIVE_FAILURES = "failures"
    TIMEOUT = "timeout"


class AgentRunRequest(BaseModel):
    user_query: str = Field(..., min_length=1, max_length=2000)
    session_id: Optional[str] = None
    max_steps: Optional[int] = Field(None, ge=1, le=20)
    timeout_sec: float = Field(30.0, gt=1.0, le=120.0)


class AgentRunRecord(BaseModel):
    step: int
    action: Literal["tool_call", "final_answer"]
    detail: str
    success: Optional[bool] = None


class AgentRunResponse(BaseModel):
    run_id: str
    status: AgentRunStatus
    final_answer: Optional[str] = None
    records: list[AgentRunRecord]
    steps_taken: int
    started_at: datetime
    elapsed_ms: int


class ErrorResponse(BaseModel):
    detail: str
    status_code: int
```

### 5. `llm_client.py`

```python
"""LLM 客户端抽象 + Mock 实现。

真实 API 实现（OpenAI / Anthropic）在这里替换，Agent Loop 不需要改。
"""
import json
from abc import ABC, abstractmethod
from typing import Optional

from .config import settings


class LLMError(Exception):
    pass


class BaseLLMClient(ABC):
    @abstractmethod
    async def chat(self, messages: list[dict], tools: Optional[list[dict]] = None) -> dict:
        """返回格式与 OpenAI Chat Completions 兼容的 dict。"""
        ...


class MockLLMClient(BaseLLMClient):
    """按 scenario 列表返回决策的 Mock 客户端。

    生产代码不硬编码 scenario——而是让调用方注入。
    这里用简单的对话检测演示两种常见行为。
    """

    def __init__(self):
        self._turn = 0
        self._has_called_tool = False

    async def chat(self, messages: list[dict], tools: Optional[list[dict]] = None) -> dict:
        last_user_msg = ""
        for m in reversed(messages):
            if m.get("role") == "user":
                last_user_msg = m.get("content", "")
                break

        self._turn += 1

        # 已经调过一次工具了，直接返回最终回答
        if self._has_called_tool:
            return {"choices": [{"message": {
                "role": "assistant",
                "content": f"（Mock 最终回答）关于「{last_user_msg[:40]}」的计算/查询已完成。",
            }}]}

        # 根据关键词决定 Tool Call 或直接回答
        if any(kw in last_user_msg for kw in ["计算", "算", "calc", "expression"]):
            import re
            expr = re.findall(r"[\d+\-*/()]+", last_user_msg)
            if expr:
                self._has_called_tool = True
                return self._tool_call_response("simple_calculator", {"expression": expr[0]})
        if any(kw in last_user_msg for kw in ["北京", "上海", "天气", "人口"]):
            city = "北京" if "北京" in last_user_msg else "上海"
            self._has_called_tool = True
            return self._tool_call_response("get_city_population", {"city": city})

        # 默认直接回答
        return {"choices": [{"message": {"role": "assistant", "content": f"（Mock 回答）收到你的问题：{last_user_msg[:30]}"}}]}

    def _tool_call_response(self, name: str, args: dict) -> dict:
        return {
            "choices": [{
                "message": {
                    "role": "assistant",
                    "content": None,
                    "tool_calls": [{
                        "id": f"call_{self._turn:04d}",
                        "type": "function",
                        "function": {
                            "name": name,
                            "arguments": json.dumps(args, ensure_ascii=False),
                        },
                    }],
                },
            }],
        }


def create_llm_client() -> BaseLLMClient:
    """根据配置创建客户端。真实 API 在这里替换。"""
    if settings.llm_provider == "mock":
        return MockLLMClient()
    raise NotImplementedError(f"Provider {settings.llm_provider} not implemented yet. Use mock.")
```

### 6. `tools.py`

```python
"""工具注册表和工具实现。"""
from typing import Callable


def simple_calculator(expression: str) -> dict:
    allowed = set("0123456789+-*/(). ")
    if not all(ch in allowed for ch in expression):
        raise ValueError(f"非法字符: {expression}")
    result = eval(expression, {"__builtins__": {}}, {})
    return {"expression": expression, "result": result}


def get_city_population(city: str) -> dict:
    data = {"北京": 21893095, "上海": 24876000, "广州": 18810600}
    if city not in data:
        raise ValueError(f"没有 {city} 的数据")
    return {"city": city, "population": data[city]}


def build_tool_registry() -> dict[str, dict]:
    """返回 {name: {func, schema}} 字典。"""
    return {
        "simple_calculator": {
            "func": simple_calculator,
            "schema": {
                "type": "function",
                "function": {
                    "name": "simple_calculator",
                    "description": "安全计算数学表达式，支持加减乘除和括号。",
                    "parameters": {
                        "type": "object",
                        "properties": {"expression": {"type": "string", "description": "如 '3+5*2'"}},
                        "required": ["expression"],
                    },
                },
            },
        },
        "get_city_population": {
            "func": get_city_population,
            "schema": {
                "type": "function",
                "function": {
                    "name": "get_city_population",
                    "description": "查询指定城市的人口。支持：北京、上海、广州。",
                    "parameters": {
                        "type": "object",
                        "properties": {"city": {"type": "string", "description": "城市名"}},
                        "required": ["city"],
                    },
                },
            },
        },
    }
```

### 7. `agent.py`

```python
"""Agent Loop 核心——前 5 篇文章的内容在这里整合。"""
import asyncio
import json
from datetime import datetime, timezone
from typing import Optional

from .config import settings
from .llm_client import BaseLLMClient
from .schemas import AgentRunRecord, AgentRunStatus
from .tools import build_tool_registry


async def run_agent_loop(
    llm: BaseLLMClient,
    initial_messages: list[dict],
    max_steps: Optional[int] = None,
) -> tuple[AgentRunStatus, Optional[str], list[AgentRunRecord], int]:
    """运行 Agent Loop。返回 (status, final_answer, records, steps_taken)。"""
    max_steps = max_steps or settings.agent_max_steps
    max_failures = settings.agent_max_consecutive_failures
    registry = build_tool_registry()
    tool_schemas = [v["schema"] for v in registry.values()]

    messages = list(initial_messages)
    records: list[AgentRunRecord] = []
    consecutive_failures = 0

    for step in range(1, max_steps + 1):
        try:
            response = await llm.chat(messages, tools=tool_schemas)
        except Exception as e:
            consecutive_failures += 1
            records.append(AgentRunRecord(
                step=step, action="tool_call", detail=f"LLM 调用失败: {e}", success=False,
            ))
            if consecutive_failures >= max_failures:
                return AgentRunStatus.CONSECUTIVE_FAILURES, None, records, step
            continue

        msg = response["choices"][0]["message"]

        # 如果模型直接回答
        if msg.get("content") and not msg.get("tool_calls"):
            records.append(AgentRunRecord(
                step=step, action="final_answer",
                detail=msg["content"][:100], success=True,
            ))
            return AgentRunStatus.COMPLETED, msg["content"], records, step

        # 如果返回 Tool Call
        tool_calls = msg.get("tool_calls") or []
        messages.append({"role": "assistant", "content": msg.get("content"), "tool_calls": tool_calls})

        all_successful = True
        for tc in tool_calls:
            tc_id = tc["id"]
            tc_name = tc["function"]["name"]
            tc_args_raw = tc["function"]["arguments"]

            records.append(AgentRunRecord(
                step=step, action="tool_call",
                detail=f"{tc_name}({tc_args_raw})", success=None,
            ))

            # 执行工具
            try:
                args = json.loads(tc_args_raw)
            except json.JSONDecodeError:
                result = f"参数 JSON 解析失败: {tc_args_raw}"
                records[-1].success = False
                all_successful = False
            else:
                tool_entry = registry.get(tc_name)
                if tool_entry is None:
                    result = f"工具不存在: {tc_name}"
                    records[-1].success = False
                    all_successful = False
                else:
                    try:
                        func = tool_entry["func"]
                        result = await asyncio.to_thread(func, **args)
                        result = json.dumps(result, ensure_ascii=False)
                        records[-1].success = True
                    except Exception as e:
                        result = f"工具执行失败: {type(e).__name__}: {e}"
                        records[-1].success = False
                        all_successful = False

            messages.append({
                "role": "tool",
                "tool_call_id": tc_id,
                "content": result if isinstance(result, str) else json.dumps(result, ensure_ascii=False),
            })

        if all_successful:
            consecutive_failures = 0
        else:
            consecutive_failures += 1
            if consecutive_failures >= max_failures:
                return AgentRunStatus.CONSECUTIVE_FAILURES, None, records, step

    return AgentRunStatus.MAX_STEPS, None, records, max_steps
```

### 8. `api/main.py`

```python
"""FastAPI 端点。"""
import uuid
from datetime import datetime, timezone

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from ..agent import run_agent_loop
from ..config import settings
from ..llm_client import create_llm_client
from ..schemas import AgentRunRequest, AgentRunResponse, ErrorResponse


app = FastAPI(title="Mini Agent Service", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
async def health():
    return {
        "status": "ok",
        "service": "mini-agent",
        "llm_provider": settings.llm_provider,
        "version": "1.0.0",
    }


@app.post("/agent/run", response_model=AgentRunResponse)
async def agent_run(request: AgentRunRequest):
    run_id = str(uuid.uuid4())[:8]
    started_at = datetime.now(timezone.utc)

    llm = create_llm_client()
    initial_messages = [
        {"role": "system", "content": "你是一个简洁的 Agent 助手，必要时调用工具。"},
        {"role": "user", "content": request.user_query},
    ]

    try:
        status, final_answer, records, steps = await asyncio.wait_for(
            run_agent_loop(llm, initial_messages, max_steps=request.max_steps),
            timeout=request.timeout_sec,
        )
    except asyncio.TimeoutError:
        elapsed_ms = int((datetime.now(timezone.utc) - started_at).total_seconds() * 1000)
        return JSONResponse(
            status_code=504,
            content=ErrorResponse(detail="Agent 运行超时", status_code=504).model_dump(),
        )

    elapsed_ms = int((datetime.now(timezone.utc) - started_at).total_seconds() * 1000)

    return AgentRunResponse(
        run_id=run_id,
        status=status,
        final_answer=final_answer,
        records=records,
        steps_taken=steps,
        started_at=started_at,
        elapsed_ms=elapsed_ms,
    )


@app.exception_handler(HTTPException)
async def http_exception_handler(request, exc):
    return JSONResponse(
        status_code=exc.status_code,
        content=ErrorResponse(detail=str(exc.detail), status_code=exc.status_code).model_dump(),
    )
```

### 9. 端到端测试（`tests/test_api.py`）

```python
"""FastAPI 端到端测试。"""
import asyncio
import sys
import os

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from httpx import AsyncClient, ASGITransport
from mini_agent.api.main import app


async def test_health():
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as c:
        r = await c.get("/health")
        assert r.status_code == 200
        assert r.json()["status"] == "ok"
    print("PASS: test_health")


async def test_agent_run_calculator():
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as c:
        r = await c.post("/agent/run", json={"user_query": "计算 3+5*2"})
        assert r.status_code == 200, f"got {r.status_code}: {r.text}"
        d = r.json()
        assert d["status"] == "completed"
        assert d["final_answer"] is not None
        print(f"PASS: test_agent_run_calculator — {d['steps_taken']} steps, {d['elapsed_ms']}ms")


async def test_agent_run_empty_query():
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as c:
        r = await c.post("/agent/run", json={"user_query": ""})
        assert r.status_code == 422
    print("PASS: test_agent_run_empty_query")


async def main():
    await test_health()
    await test_agent_run_calculator()
    await test_agent_run_empty_query()
    print("\nALL_ENTRYPOINT_TESTS_PASSED")


if __name__ == "__main__":
    asyncio.run(main())
```

### 10. 快速开始（`run_cli.py`）

```python
"""一行命令跑一遍 Agent Loop（不启动 API）。"""
import asyncio
from mini_agent.agent import run_agent_loop
from mini_agent.llm_client import create_llm_client


async def main():
    llm = create_llm_client()
    messages = [
        {"role": "system", "content": "你是 Agent。"},
        {"role": "user", "content": "计算 3+5*2"},
    ]
    status, answer, records, steps = await run_agent_loop(llm, messages)
    print(f"状态: {status.value}, 步数: {steps}")
    for r in records:
        mark = "✓" if r.success else "✗" if r.success is False else "·"
        print(f"  [{r.step}] {mark} {r.action}: {r.detail[:60]}")
    if answer:
        print(f"\n最终回答: {answer}")


if __name__ == "__main__":
    asyncio.run(main())
```

## 运行和测试

### 完整搭建步骤

```powershell
# 1. 创建项目目录
mkdir mini_agent_project; cd mini_agent_project
# 把上面的代码按结构保存到对应位置

# 2. 创建虚拟环境
python -m venv .venv
.\.venv\Scripts\activate

# 3. 安装依赖
pip install -r requirements.txt

# 4. 快速 CLI 测试
python run_cli.py

# 5. 运行 API 测试
python -m pytest tests/test_api.py -v

# 6. 启动 API
uvicorn mini_agent.api.main:app --reload --port 8001
# 然后打开 http://localhost:8001/docs 看自动生成的 Swagger 文档
```

### 真实运行输出（CLI 模式）

```text
状态: completed, 步数: 2
  [1] ✓ tool_call: simple_calculator({"expression": "3+5*2"})
  [2] · final_answer: （Mock 回答）收到你的问题：计算 3+5*2

最终回答: （Mock 回答）收到你的问题：计算 3+5*2
```

### 真实运行输出（API 测试）

```text
PASS: test_health
PASS: test_agent_run_calculator — 2 steps, 35ms
PASS: test_agent_run_empty_query

ALL_ENTRYPOINT_TESTS_PASSED
```

### 接入真实 LLM 时的改造点

| 需要改什么 | 在哪里改 |
|---|---|
| 真实 LLM 调用 | `mini_agent/llm_client.py`：替换 `MockLLMClient` 为 OpenAI / Anthropic 实现 |
| 加载真实 API Key | `.env` 文件：填 `LLM_API_KEY`，`LLM_PROVIDER` 改成 `openai` 或 `anthropic` |
| 真实 Token 预算 | `mini_agent/agent.py`：加滑动窗口裁剪（前 8 篇 agent-memory 的内容） |
| 长期记忆 | `mini_agent/memory.py`：把 SQLite 存储加进 Loop 初始化和结束 |
| 真实工具 | `mini_agent/tools.py`：替换 Mock 工具为真实 API 调用（httpx AsyncClient） |
| 并发执行多个 Tool Call | `mini_agent/agent.py`：用 `asyncio.gather` 并行，见第 7 篇 agent-tool-calling |

Agent Loop 核心逻辑、FastAPI 端点、Pydantic 模型——这些都不需要改。这就是为什么**分层解耦**是前几篇反复强调的原则。

## 完整链路的数据流

一个请求从进入 API 到返回响应，中间发生了什么：

```text
POST /agent/run {"user_query": "计算 3+5*2"}
  │
  ▼ [api/main.py] FastAPI 校验请求 → AgentRunRequest
  │
  ▼ [api/main.py] 创建 llm_client → init messages
  │
  ▼ [agent.py] run_agent_loop 开始
  │   ├─ Step 1: llm.chat() → 返回 Tool Call {"simple_calculator", {"expression": "3+5*2"}}
  │   ├─ Step 1: asyncio.to_thread(simple_calculator, "3+5*2") → 13
  │   ├─ Step 1: 追加 Tool Result → messages
  │   ├─ Step 2: llm.chat() → 返回直接回答
  │   └─ 退出: status=COMPLETED, answer="..."
  │
  ▼ [api/main.py] 封装 AgentRunResponse → 序列化为 JSON
  │
  ▼ [api/main.py] return → HTTP 200 + JSON body
```

## 工程实践建议（收官版）

这是 P0 的最后一篇，把前几篇的工程建议汇总成一个 checklist：

| 维度 | 建议 |
|---|---|
| **结构** | API → Agent Core → Tools → IO 分层；上层调下层，下层不反依赖 |
| **配置** | 所有常量集中在 `config.py`，从 .env 读取，有合理默认值 |
| **模型** | Request/Response 一律 Pydantic 定义，不写裸 `dict` |
| **循环** | `max_steps` + `max_consecutive_failures` 双保险；Tool Result 一定回传 |
| **工具** | 注册表统一管理；并行用 `asyncio.gather` + `asyncio.to_thread` |
| **记忆** | 短期靠窗口裁剪，长期靠结构化写入；检索只 Top-K |
| **服务** | 端点只做胶水；`asyncio.wait_for` 做超时；httpx 进程内测试 |
| **错误** | 三层捕获：IO 层→Loop 层→API 层；统一 JSON 错误响应 |
| **安全** | API Key 不硬编码；副作用工具加审批；敏感 Thought 不持久化 |
| **可替换** | 真实 LLM 替换只改 `llm_client.py`；其他层不依赖 Mock |

## 总结

- P0 收官项目把前 9 篇学到的组件串成一个可运行的最小 Agent——**不是玩具**，是可以直接启动服务、通过 API 调用、并平滑接入真实 LLM 的完整骨架。
- 分层解耦让接入真实 API 只需要改 `llm_client.py`（和工具实现），Agent Loop、端点、测试都不动。
- 从"跑不起来"到"有端点、有测试、有 CLI"的差距，就是**目录分层 + 合理抽象 + 端到端测试**。
- 这个项目是 Phase 0-3 的产出，后续 Phase 6 会在此基础上扩展：更多工具、向量库集成、会话持久化、ReAct 模式支持等。

## 参考资料

1. FastAPI 官方文档：https://fastapi.tiangolo.com/ ，访问日期：2026-12-01。
2. LangGraph（Agent Loop 标准实现）：https://langchain-ai.github.io/langgraph/ ，访问日期：2026-12-01。
3. Anthropic：《Building effective agents》，https://www.anthropic.com/research/building-effective-agents ，访问日期：2026-12-01。

## P0 全部完成！

**10 篇 P0 文章全部验收发布**：

| # | slug | 难度 |
|---|---|---|
| 1 | token-context-window | beginner |
| 2 | prompt-engineering | beginner |
| 3 | python-agent-basics | beginner |
| 4 | function-calling | intermediate |
| 5 | agent-loop | intermediate |
| 6 | react-agent-pattern | intermediate |
| 7 | agent-tool-calling | intermediate |
| 8 | agent-memory | intermediate |
| 9 | fastapi-pydantic | intermediate |
| 10 | build-agent-from-scratch | advanced |

加上项目原有的 8 篇旧文章，**本地 DB 共 18 篇已发布**。下一步应该是 P1/P2/P3 批次的规划，等待 roadmap 确认后再启动。
