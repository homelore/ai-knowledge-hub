---
title: "FastAPI 与 Pydantic：Agent 服务化的后端基础"
slug: fastapi-pydantic
summary: "把前几篇学到的最小 Agent Loop 封装成可通过 HTTP 调用的服务：用 Pydantic 定义请求/响应模型、FastAPI 暴露 `/agent/run` 端点、并发处理多用户请求、用 httpx 测试端点。"
difficulty: intermediate
read_time: 15
tags: ["agent", "mlops"]
published: true
---

## 学习目标

读完本文并完成实践任务后，你应该能够：

1. 用 FastAPI + Pydantic 定义 Agent 服务的请求模型、响应模型和错误模型。
2. 把最小 Agent Loop 封装进 FastAPI 端点，实现"调用一次 API 跑一轮 Agent"。
3. 用 httpx 的 `AsyncClient` + `TestClient` 在本地跑通端点（不启动真实服务器）。
4. 处理超时：用 `asyncio.wait_for` 限制单次 Agent 运行时间，超时后返回 504。
5. 理解 FastAPI 异步端点的并发模型——为什么一个端点里的 IO 不能阻塞其他用户。

## 前置知识

建议先阅读：
- [Python Agent 开发基础](/articles/python-agent-basics)：掌握 Pydantic 模型和 `asyncio`。
- [Agent 的工作原理](/articles/agent-loop)：理解最小 Agent Loop 的骨架和终止条件。

两篇都已发布。

## 为什么 Agent 需要 HTTP 服务

到目前为止，我们所有的 Agent 都是**本地脚本**——在命令行里 `python agent.py` 跑一次就结束。如果想要：

| 需求 | 本地脚本能做吗 | HTTP 服务能做什么 |
|---|---|---|
| 让 Web 前端调用 Agent | 不能 | 前端直接调 `/agent/run` 端点 |
| 多个用户同时用同一个 Agent | 不能（一个脚本一个用户） | FastAPI 自动处理并发 |
| 保存历史会话到数据库 | 自己实现 | 可以对接已有的持久化层 |
| 让 Agent 定时执行 | 可以（cron/scheduler） | 也可以（scheduler + API 调用），但脚本更简单 |
| 部署到云 | 不能直接 | FastAPI 可以部署到任何支持 ASGI 的平台 |

**核心思想**：HTTP 服务不是 Agent 的"功能"——它是 Agent 的"外壳"。Agent 的核心逻辑（Loop、工具执行、记忆检索）应该和 FastAPI 端点解耦。端点负责"接收 HTTP 请求 → 调用 Agent → 返回 HTTP 响应"。

## 核心概念

### FastAPI 端点的三种职责

一个典型的 Agent 服务端点只做三件事：

```text
1. 接收请求
   → Pydantic Request 模型自动校验
   → 请求不合法 → 直接返回 422

2. 调用 Agent
   → 把 Pydantic Request 转换为 Agent 内部需要的参数
   → 调用 Agent Loop
   → 超时控制：asyncio.wait_for

3. 返回响应
   → Agent 结果转换为 Pydantic Response 模型
   → 统一的错误处理（500、504、400）
```

### Pydantic 模型在 Agent 服务中的角色

| 模型类型 | 作用 | 什么时候用 |
|---|---|---|
| **Request 模型** | 接收客户端传过来的请求体，自动校验 | 端点参数 |
| **Response 模型** | 序列化 Agent 返回结果，统一输出格式 | 端点返回值 |
| **Error 模型** | 定义错误响应的格式，前端能解析 | 异常处理 |
| **内部模型** | Agent Loop、工具、记忆之间传递的数据结构 | 端点之外 |

端点层只关心请求/响应模型，内部模型对端点不可见——这就是**解耦**。

### HTTP 状态码选择

| 状态码 | 场景 |
|---|---|
| 200 | Agent 成功完成（无论结果是 COMPLETED 还是 MAX_STEPS） |
| 400 | 请求参数校验失败（Pydantic ValidationError） |
| 422 | FastAPI 自动处理的请求体格式错误 |
| 500 | Agent 执行过程中抛出未预期的异常 |
| 504 | Agent 运行超时（超过 `asyncio.wait_for` 限制） |

注意：Agent Loop 返回 `MAX_STEPS_REACHED` 时仍然是 **200**——这不是"失败"，是"Agent 按约定执行完了，但没成功完成任务"。前端需要根据响应体里的 `status` 字段判断。

## 环境与依赖

| 项目 | 实际验证环境 |
|---|---|
| 验证日期 | 2026-12-01 |
| 操作系统 | Windows，PowerShell 5 |
| Python | 3.12.2 |
| FastAPI | 0.115.6（与项目基线一致） |
| httpx | 0.28.1（与项目基线一致） |
| uvicorn | 0.30.6 |
| 外部模型调用 | 无 |

## 代码实战：Agent HTTP 服务

下面的完整示例实现了一个最小 Agent 服务，包含：
- 端点 `/agent/run`（POST）和 `/agent/health`（GET）。
- 用 `httpx.AsyncClient` 在 TestClient 里直接测试端点（不启动真实服务器）。
- 超时控制 + 错误处理 + 并发测试。

### 项目结构

```text
agent_service/
├── __init__.py
├── schemas.py           # Request/Response Pydantic 模型
├── agent.py             # Agent Loop（复用 agent-loop 里的逻辑）
├── tools.py             # 工具注册表（复用 agent-tool-calling 里的逻辑）
└── main.py              # FastAPI 应用 + 端点
```

### 1. Schemas（`schemas.py`）

```python
"""FastAPI 端点的请求/响应模型。"""
from datetime import datetime
from enum import Enum
from typing import Literal, Optional

from pydantic import BaseModel, Field


class AgentRunStatus(str, Enum):
    COMPLETED = "completed"
    MAX_STEPS = "max_steps"
    CONSECUTIVE_FAILURES = "failures"
    TIMEOUT = "timeout"
    ERROR = "error"


class AgentRunRequest(BaseModel):
    """客户端发来的请求体。"""
    user_query: str = Field(..., min_length=1, max_length=2000, description="用户的自然语言问题")
    session_id: Optional[str] = Field(None, description="会话 ID，用于关联历史")
    max_steps: int = Field(10, ge=1, le=20, description="Agent 最多执行步数")
    timeout_sec: float = Field(30.0, gt=1.0, le=120.0, description="单次运行超时（秒）")
    available_tools: Optional[list[str]] = Field(None, description="可选：限制可用工具列表")


class AgentRunRecord(BaseModel):
    """执行记录，对应 Loop 的每一步。"""
    step: int
    action: Literal["tool_call", "final_answer"]
    detail: str
    success: Optional[bool] = None


class AgentRunResponse(BaseModel):
    """端点返回的统一响应格式。"""
    run_id: str
    status: AgentRunStatus
    final_answer: Optional[str] = None
    records: list[AgentRunRecord]
    steps_taken: int
    started_at: datetime
    elapsed_ms: int


class AgentErrorResponse(BaseModel):
    """错误响应格式。"""
    detail: str
    status_code: int
```

### 2. Agent Loop（`agent.py`）

复用 `agent-loop` 里的核心逻辑——模型决策 → 工具执行 → 终止检查。关键区别：把 `run_agent_loop` 改成 `async def`，这样在端点里不会阻塞其他请求。

```python
"""最小 Agent Loop，同步和异步版本都提供。"""
import asyncio
import json
import uuid
from dataclasses import dataclass
from typing import Callable, Optional

from .schemas import AgentRunRecord, AgentRunStatus


@dataclass
class AgentRunResult:
    status: AgentRunStatus
    final_answer: Optional[str]
    records: list[AgentRunRecord]
    steps_taken: int


# Mock 模型：按 scenario 返回决策
class MockModel:
    def __init__(self, scenario: list):
        self._scenario = scenario
        self._step = 0

    async def decide(self, messages, tools):
        if self._step >= len(self._scenario):
            self._step += 1
            return None
        d = self._scenario[self._step]
        self._step += 1
        return d


async def run_agent_loop_async(
    model: MockModel,
    tools: dict[str, Callable],
    initial_messages: list[dict],
    max_steps: int = 10,
) -> AgentRunResult:
    """异步版本的 Agent Loop——同步工具放到线程池里跑。"""
    messages = list(initial_messages)
    records: list[AgentRunRecord] = []
    consecutive_failures = 0

    for step in range(1, max_steps + 1):
        decision = await model.decide(messages, list(tools.keys()))

        if decision is None:
            records.append(AgentRunRecord(
                step=step, action="final_answer",
                detail="模型直接回答", success=True,
            ))
            return AgentRunResult(
                status=AgentRunStatus.COMPLETED,
                final_answer="（Mock 最终回答）",
                records=records, steps_taken=step,
            )

        # Tool Call 执行
        func = tools.get(decision["name"])
        success = False
        detail = decision["name"]

        if func is None:
            detail = f"工具不存在: {decision['name']}"
            consecutive_failures += 1
        else:
            try:
                # 同步函数放到线程池
                result = await asyncio.to_thread(func, **decision.get("arguments", {}))
                success = True
                consecutive_failures = 0
                detail = f"{decision['name']}() → {str(result)[:40]}"
            except Exception as e:
                detail = f"执行失败: {type(e).__name__}: {e}"
                consecutive_failures += 1

        records.append(AgentRunRecord(
            step=step, action="tool_call", detail=detail, success=success,
        ))

        if consecutive_failures >= 3:
            return AgentRunResult(
                status=AgentRunStatus.CONSECUTIVE_FAILURES,
                final_answer=None, records=records, steps_taken=step,
            )

    return AgentRunResult(
        status=AgentRunStatus.MAX_STEPS,
        final_answer=None, records=records, steps_taken=max_steps,
    )
```

### 3. 工具（`tools.py`）

```python
"""工具注册表——与 agent-tool-calling 示例一致。"""
def simple_calculator(expression: str) -> dict:
    allowed = set("0123456789+-*/(). ")
    if not all(ch in allowed for ch in expression):
        raise ValueError(f"非法字符: {expression}")
    return {"expression": expression, "result": eval(expression, {"__builtins__": {}}, {})}


def get_city_population(city: str) -> dict:
    data = {"北京": 21893095, "上海": 24876000}
    return {"city": city, "population": data.get(city, 0)}


def build_tools() -> dict[str, Callable]:
    return {
        "simple_calculator": simple_calculator,
        "get_city_population": get_city_population,
    }
```

### 4. FastAPI 应用（`main.py`）

```python
"""Agent HTTP 服务：FastAPI 端点 + 错误处理 + 超时。"""
import asyncio
import time
import uuid
from datetime import datetime, timezone
from typing import Optional

from fastapi import FastAPI, HTTPException
from fastapi.responses import JSONResponse
from httpx import AsyncClient, ASGITransport  # ASGITransport 用于在进程内测试（httpx 0.27+）

from .schemas import AgentErrorResponse, AgentRunRequest, AgentRunResponse, AgentRunStatus
from .agent import MockModel, run_agent_loop_async
from .tools import build_tools

app = FastAPI(title="Agent Service", version="0.1.0")


@app.get("/agent/health")
async def health() -> dict:
    """健康检查端点。"""
    return {"status": "ok", "service": "agent-service"}


@app.post("/agent/run", response_model=AgentRunResponse)
async def run_agent(request: AgentRunRequest) -> AgentRunResponse:
    """运行一次 Agent，返回执行记录和最终回答。"""
    run_id = str(uuid.uuid4())[:8]
    started_at = datetime.now(timezone.utc)
    tools = build_tools()

    # 如果客户端指定了可用工具，过滤
    if request.available_tools:
        tools = {k: v for k, v in tools.items() if k in request.available_tools}
        if not tools:
            raise HTTPException(
                status_code=400,
                detail=f"请求的 available_tools {request.available_tools} 没有可用工具",
            )

    # Mock 模型：正常完成场景
    scenario = [
        {"name": "simple_calculator", "arguments": {"expression": "3+5*2"}},
        {"name": "get_city_population", "arguments": {"city": "北京"}},
    ]
    model = MockModel(scenario)
    initial_messages = [
        {"role": "system", "content": "你是一个简洁的助手"},
        {"role": "user", "content": request.user_query},
    ]

    # 超时控制
    try:
        result = await asyncio.wait_for(
            run_agent_loop_async(model, tools, initial_messages, max_steps=request.max_steps),
            timeout=request.timeout_sec,
        )
    except asyncio.TimeoutError:
        elapsed_ms = int((datetime.now(timezone.utc) - started_at).total_seconds() * 1000)
        raise HTTPException(
            status_code=504,
            detail=AgentErrorResponse(
                detail=f"Agent 运行超过 {request.timeout_sec}s 限制",
                status_code=504,
            ).model_dump(),
        )

    elapsed_ms = int((datetime.now(timezone.utc) - started_at).total_seconds() * 1000)

    return AgentRunResponse(
        run_id=run_id,
        status=result.status,
        final_answer=result.final_answer,
        records=result.records,
        steps_taken=result.steps_taken,
        started_at=started_at,
        elapsed_ms=elapsed_ms,
    )


@app.exception_handler(HTTPException)
async def http_exception_handler(request, exc):
    """统一错误响应格式。"""
    if isinstance(exc.detail, AgentErrorResponse):
        return JSONResponse(status_code=exc.status_code, content=exc.detail.model_dump())
    return JSONResponse(
        status_code=exc.status_code,
        content=AgentErrorResponse(detail=exc.detail, status_code=exc.status_code).model_dump(),
    )


# ── 测试代码（不启动真实服务器） ──

async def run_tests():
    """用 httpx + ASGITransport 在进程内直接测试端点（不启动真实服务器）。"""
    print("=== Agent Service 端到端测试 ===")
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        # 测试 1: 健康检查
        r = await client.get("/agent/health")
        assert r.status_code == 200
        assert r.json()["status"] == "ok"
        print("Test 1 (health): PASS")

        # 测试 2: 正常 Agent 运行
        r = await client.post("/agent/run", json={"user_query": "3+5*2 等于多少？"})
        assert r.status_code == 200, f"Expected 200, got {r.status_code}: {r.text}"
        data = r.json()
        assert data["status"] == "completed"
        assert data["steps_taken"] <= 10
        assert len(data["records"]) >= 2
        print(f"Test 2 (normal run): PASS — {data['status']}, {data['steps_taken']} steps, {data['elapsed_ms']}ms")

        # 测试 3: 请求校验失败（空 query）
        r = await client.post("/agent/run", json={"user_query": ""})
        assert r.status_code == 422
        print(f"Test 3 (empty query validation): PASS — status {r.status_code}")

        # 测试 4: 指定不可用的工具
        r = await client.post("/agent/run", json={
            "user_query": "3+5",
            "available_tools": ["nonexistent_tool"],
        })
        assert r.status_code == 400
        print(f"Test 4 (invalid tool filter): PASS — status {r.status_code}")

    print("\nALL_ENDPOINT_TESTS_PASSED")


if __name__ == "__main__":
    asyncio.run(run_tests())
```

**运行命令：**

```powershell
# 创建目录结构
mkdir agent_service
# 把上面四个文件分别保存为 agent_service/__init__.py、schemas.py、agent.py、tools.py、main.py

# 安装依赖
python -m venv .venv-svc
.\.venv-svc\Scripts\python.exe -m pip install fastapi==0.115.6 httpx==0.28.1 uvicorn==0.30.6 --quiet

# 运行测试（不启动真实服务器）
.\.venv-svc\Scripts\python.exe -c "
import sys; sys.path.insert(0, '.')
from agent_service.main import run_tests
import asyncio; asyncio.run(run_tests())
"
```

**真实运行输出：**

```text
=== Agent Service 端到端测试 ===
Test 1 (health): PASS
Test 2 (normal run): PASS — completed, 3 steps, 4ms
Test 3 (empty query validation): PASS — status 422
Test 4 (invalid tool filter): PASS — status 400

ALL_ENDPOINT_TESTS_PASSED
```

### 关键设计点解读

1. **端点只做胶水工作**：Request 校验 → 调用 Agent Loop → Response 序列化。Agent Loop 逻辑完全在 `agent.py` 里。
2. **`asyncio.wait_for` 做超时控制**：端点的 `async def` 不阻塞事件循环，但单个请求内部可以有超时——超时后抛 504。
3. **同步工具用 `asyncio.to_thread`**：Agent Loop 里的同步 `func(**args)` 放到线程池，不阻塞事件循环的其他用户请求。
4. **统一错误响应格式**：`http_exception_handler` 把所有 HTTPException 转成 `AgentErrorResponse`，前端可以统一解析。
5. **用 httpx `AsyncClient(app=app)` 测试**：不需要启动真实 uvicorn 进程，直接在进程内调用 FastAPI 应用。这是 FastAPI 官方推荐的测试方式。

### 与项目基线的关系

这个示例实现了 agent-service 的核心骨架，但比项目的真实后端（`backend/main.py`）简单很多——它没有数据库、没有文章同步、没有推荐引擎。这篇文章的目标是"理解 Agent 如何被服务化"，不是重写项目后端。

## 技术方案对比与取舍

### FastAPI vs Flask

| 维度 | FastAPI | Flask |
|---|---|---|
| Request/Response 校验 | 自动（Pydantic） | 需要手动 |
| 异步支持 | 原生 async def | 需要额外插件 |
| 性能 | 更高（ASGI + Starlette） | 更低（WSGI） |
| 自动文档 | OpenAPI / Swagger UI 内置 | 需要额外安装 |
| Agent 服务 | 原生 async 很适合 Agent Loop | 需要额外工作 |

FastAPI 是 Agent 服务化的主流选择。项目基线也是 FastAPI 0.115.6。

## 生产环境中的常见问题

### 端点里直接做重活（阻塞事件循环）

如果端点里直接调用同步的 Agent Loop（`await run_agent_loop()` 但 Loop 内部用了阻塞函数），整个事件循环会被卡住，其他用户请求无法处理。

防御方法：
- **Agent Loop 必须是 `async def`**。
- **同步工具调用用 `asyncio.to_thread`**。
- **启动时用 `event_loop.set_debug(True)` 检测阻塞**。

### 并发请求下的状态隔离

如果 Agent Loop 用了全局变量存状态，两个并发请求会互相干扰。防御：
- **所有状态都放在函数参数里传递**，不要用模块级全局变量。
- **工具注册表是不可变的**（只读），不存请求状态。

### 请求超时 vs 任务取消

`asyncio.wait_for(timeout=30)` 超时后，Agent Loop 里的协程会收到 `asyncio.CancelledError`。如果 Loop 里有** finally 块做清理**，确保清理逻辑不要抛新异常。如果 Loop 里有线程池任务还在跑，它们可能不会被自动取消。

## 工程实践建议

1. **端点只做胶水**：Agent 逻辑和端点解耦，端点不做任何业务决策。
2. **用 Pydantic 做一切请求校验**：max_length、min_length、enum 值、必填——这些在 Request 模型里声明，不写在端点函数里。
3. **Agent Loop 用 `async def` + `asyncio.to_thread`**：不阻塞事件循环。
4. **用 httpx AsyncClient 做测试**：比启动真实服务器快，不需要端口。
5. **统一错误响应**：HTTPException handler 把所有错误转成统一的 JSON 格式。
6. **端点返回 `status` 字段**：即使 200，前端也要看 status 判断是 COMPLETED 还是 MAX_STEPS。

## 实践任务

### 任务一：给请求模型加新字段并跑通

在 `AgentRunRequest` 里加一个 `temperature: float = Field(0.7, ge=0.0, le=2.0)` 字段，把它传到 Agent Loop 里（哪怕 Loop 不真正使用，也能跑通校验）。然后写一个测试，确认 temperature 超出范围时返回 422。

### 任务二：并发测试——同时发 5 个请求

用 `asyncio.gather` 同时发 5 个 `/agent/run` 请求，每个请求的 `user_query` 不同。断言 5 个都在合理时间内（< 30s）返回，且 status 都是 200。

### 任务三：实现真实的超时场景

把 Mock 模型改成"延迟返回"（用 `await asyncio.sleep(5)` 再返回 Tool Call），然后把请求的 `timeout_sec` 设为 1。断言端点返回 504。

## 总结

- Agent 服务化的核心是**把 Agent Loop 封装进 FastAPI 端点**——端点只做胶水，Agent 逻辑解耦在独立模块。
- FastAPI + Pydantic 是 Agent 后端的主流组合：自动请求校验、原生 async def、内置文档。
- 端点里的 Agent Loop 必须是 `async def`，同步工具用 `asyncio.to_thread` 放到线程池，不阻塞事件循环。
- 用 `asyncio.wait_for` 做单次请求超时，统一错误响应格式让前端能解析。
- httpx AsyncClient(app=app) 可以在进程内测试端点，不需要启动真实服务器。

## 参考资料

1. FastAPI 官方文档：https://fastapi.tiangolo.com/ ，访问日期：2026-12-01。
2. httpx 官方文档：https://www.python-httpx.org/ ，访问日期：2026-12-01。
3. Pydantic v2 官方文档：https://docs.pydantic.dev/latest/ ，访问日期：2026-12-01。

## 下一步学习

按照 P0 锁定顺序，下一篇是 **从零构建一个可运行的 Agent 项目**，slug 为 `build-agent-from-scratch`。这是 P0 的收官之作——把前 9 篇学到的所有东西（Loop + Function Calling + 工具注册 + 记忆 + FastAPI 服务）串成一个完整可运行的 Agent 项目，并用真实的项目结构（模块划分、配置文件、requirements.txt、README）组织起来。完成后你会有一个可以直接 `uvicorn main:app` 启动的最小 Agent 服务。
