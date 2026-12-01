---
title: "MCP Client/Server 实战：可部署的工具服务"
slug: mcp-client-server
summary: "从零写一个能独立部署的 MCP 工具服务：5 个工具、1 个资源、stdio 与 Streamable HTTP 双传输，客户端覆盖错误、超时、重连三个场景。所有输出都是真跑出来的，包括握手要 7.9 秒、超时设小会连不上这类只在实际运行中才会暴露的问题。"
difficulty: advanced
read_time: 17
tags: ["agent", "mlops"]
published: true
---

## 学习目标

读完本文并完成实践任务后，你应该能够：

1. 写出一个**能独立部署**的 MCP Server：工具、资源、结构化入参、两种传输方式。
2. 写出与之配套的 Client，覆盖**成功、工具报错、超时、断连重建**四类场景。
3. 说清 MCP 的"连接"到底由什么构成：transport + session + initialize 握手，以及三者各自的生命周期。
4. 处理三个生产必答题：错误怎么分类、超时设在哪一层、重连由谁负责。
5. 给 MCP 服务写端到端测试，并知道 stdio 与 HTTP 两种部署方式各自的坑。

## 前置知识

需要先读过：

- `/articles/mcp-explained`：Host / Client / Server 三角色，Tools / Resources / Prompts 三种能力
- `/articles/fastapi-pydantic`：Pydantic 模型与异步服务的基础

本文不重复协议概念，直接进工程实现。所有代码在 Python 3.12.2 + `mcp 2.3.0` 下实测通过。

## 项目结构

一个可独立部署的 MCP 服务，最小结构只有两个文件：

```text
mcp_proj/
├── server.py       # 服务端：工具 + 资源 + 两种传输
└── client.py       # 客户端：五种场景的子命令
```

依赖只有一条（`mcp` 会带上 `anyio`、`pydantic`、`uvicorn` 等）：

```text
# requirements.txt（片段，不可运行）
mcp>=2.3,<3
```

把版本上限写死很重要——`mcp` 2.x 相对 1.x 有改名（`FastMCP` → `MCPServer`），跨大版本升级会直接报错。

## Server 实现

服务端要解决四件事：工具怎么定义、结构化参数怎么声明、资源怎么暴露、传输怎么选。

```python
"""MCP Server：4 个工具 + 1 个资源，支持 stdio 与 streamable HTTP 两种传输.

启动方式:
  python server.py stdio          # 由宿主以子进程方式拉起
  python server.py http 8931      # 监听 http://127.0.0.1:8931/mcp
验证环境: Python 3.12.2, mcp 2.3.0
"""
import sys

import anyio
from mcp.server.mcpserver import MCPServer
from pydantic import BaseModel

server = MCPServer("ops-server", version="1.0.0",
                   instructions="运维工具集：算术、回显、耗时任务、必失败任务")


class Order(BaseModel):
    order_id: str
    amount: int


@server.tool()
def add(a: int, b: int) -> int:
    """两数相加。"""
    return a + b


@server.tool()
def echo(text: str) -> str:
    """原样返回输入，用于连通性检查。"""
    return text


@server.tool()
def describe_order(order: Order) -> str:
    """接收结构化对象，验证嵌套 schema 生成。"""
    return f"订单 {order.order_id} 金额 {order.amount}"


@server.tool()
async def slow_task(seconds: float) -> str:
    """故意慢的任务，用于验证客户端超时。"""
    await anyio.sleep(seconds)
    return f"slept {seconds}s"


@server.tool()
def fail_task(reason: str) -> str:
    """必定失败的任务，用于验证错误如何跨协议回传。"""
    raise ValueError(f"拒绝执行: {reason}")


@server.resource("info://server")
def server_info() -> str:
    """服务端自述信息（只读资源）。"""
    return '{"name": "ops-server", "version": "1.0.0", "transport": ["stdio", "http"]}'


async def serve_http(port: int) -> None:
    await server.run_streamable_http_async(host="127.0.0.1", port=port)


def main() -> None:
    mode = sys.argv[1] if len(sys.argv) > 1 else "stdio"
    if mode == "stdio":
        anyio.run(server.run_stdio_async)
    elif mode == "http":
        port = int(sys.argv[2]) if len(sys.argv) > 2 else 8931
        anyio.run(serve_http, port)
    else:
        raise SystemExit(f"未知模式: {mode}")


if __name__ == "__main__":
    main()
```

四个设计决定值得解释：

**第一，参数用类型注解声明，schema 自动生成。** `describe_order(order: Order)` 里的 `Order` 是 Pydantic 模型，客户端传嵌套 JSON 就能用。手写 schema 的时代过去了——但前提是**注解要准**，写错类型等于给模型错误提示。

**第二，慢任务必须是 `async`。** `slow_task` 用 `await anyio.sleep()` 而不是 `time.sleep()`。同步阻塞会让整个事件循环卡住，一个慢请求把其他请求全堵死——这在 stdio 单进程模型里尤其致命。

**第三，故意留一个必失败的 `fail_task`。** 这不是凑数：错误路径必须能被测试，否则上线后第一次遇到异常就是线上事故。

**第四，传输在入口处选择，不在工具里判断。** 工具代码完全不感知自己跑在 stdio 还是 HTTP 上，这就是协议分层带来的好处。

一个实测才发现的坑：`anyio.run(server.run_streamable_http_async, host=..., port=...)` 会直接报错：

```text
TypeError: run() got an unexpected keyword argument 'host'
```

因为 `run_streamable_http_async` 的 `host`/`port` 是 keyword-only 参数，而 `anyio.run` 不支持透传关键字参数，必须像上面那样包一层 `serve_http()` 协程。

## Client 实现

客户端要覆盖五种场景，所以做成子命令：

```python
"""MCP Client：连接 stdio / HTTP 两种 Server，并演示错误、超时、重连.

用法:
  python client.py stdio        # 子进程 stdio 连接，跑一次完整调用
  python client.py http <url>   # 连接 streamable HTTP 服务端
  python client.py errors       # 工具异常如何跨协议回传
  python client.py timeout      # 客户端读超时
  python client.py reconnect    # 会话关闭后重新建连
验证环境: Python 3.12.2, mcp 2.3.0
"""
import asyncio
import sys
from pathlib import Path

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client
from mcp.client.streamable_http import streamable_http_client

SERVER = str(Path(__file__).with_name("server.py"))
PYTHON = sys.executable


def stdio_params() -> StdioServerParameters:
    return StdioServerParameters(command=PYTHON, args=[SERVER, "stdio"])


async def smoke(session: ClientSession) -> None:
    """最小连通性检查：列出工具 + 调一个工具 + 读一个资源。"""
    init = await session.initialize()
    print(f"  已连接 {session.server_info.name} v{session.server_info.version}"
          f" | 协议 {session.protocol_version}")
    tools = (await session.list_tools()).tools
    print(f"  工具 {len(tools)} 个: {[t.name for t in tools]}")
    result = await session.call_tool("add", {"a": 7, "b": 35})
    print(f"  add(7,35) -> {result.content[0].text} (is_error={result.is_error})")
    order = await session.call_tool("describe_order", {"order": {"order_id": "A-1", "amount": 99}})
    print(f"  describe_order -> {order.content[0].text}")
    info = await session.read_resource("info://server")
    print(f"  info://server -> {info.contents[0].text}")


async def run_stdio() -> None:
    print("=== stdio 传输 ===")
    async with stdio_client(stdio_params()) as (read, write):
        async with ClientSession(read, write) as session:
            await smoke(session)


async def run_http(url: str) -> None:
    print(f"=== HTTP 传输（{url}）===")
    async with streamable_http_client(url) as (read, write):
        async with ClientSession(read, write) as session:
            await smoke(session)


async def run_errors() -> None:
    print("=== 工具异常 ===")
    async with stdio_client(stdio_params()) as (read, write):
        async with ClientSession(read, write) as session:
            await session.initialize()
            result = await session.call_tool("fail_task", {"reason": "缺少审批单"})
            print(f"  is_error={result.is_error}")
            print(f"  错误文本={result.content[0].text}")


async def run_timeout() -> None:
    print("=== 单次调用超时（2s 上限，工具睡 10s）===")
    async with stdio_client(stdio_params()) as (read, write):
        async with ClientSession(read, write) as session:
            await session.initialize()
            try:
                async with asyncio.timeout(2):
                    await session.call_tool("slow_task", {"seconds": 10})
                print("  未触发超时")
            except TimeoutError:
                print("  触发 TimeoutError：客户端停止等待，但服务端任务仍在继续跑")


async def run_reconnect() -> None:
    print("=== 断连重连 ===")
    for attempt in (1, 2):
        async with stdio_client(stdio_params()) as (read, write):
            async with ClientSession(read, write) as session:
                await session.initialize()
                result = await session.call_tool("echo", {"text": f"第 {attempt} 次连接"})
                print(f"  连接 #{attempt}: {result.content[0].text} | 新会话已重新 initialize")


def main() -> None:
    cmd = sys.argv[1]
    if cmd == "stdio":
        asyncio.run(run_stdio())
    elif cmd == "http":
        asyncio.run(run_http(sys.argv[2]))
    elif cmd == "errors":
        asyncio.run(run_errors())
    elif cmd == "timeout":
        asyncio.run(run_timeout())
    elif cmd == "reconnect":
        asyncio.run(run_reconnect())
    else:
        raise SystemExit(f"未知命令: {cmd}")


if __name__ == "__main__":
    main()
```

注意 `smoke()` 里的 `init = await session.initialize()`——握手必须显式做，不做的话后续调用会直接失败。这是 MCP 与 REST 的一个显著差别：**它是有状态的会话协议，不是无状态请求**。

## 跑起来：五种场景

```text
# 1. stdio：客户端自己拉起服务端子进程
python client.py stdio

# 2. HTTP：先起服务端，再用 URL 连接
python server.py http 8931
python client.py http http://127.0.0.1:8931/mcp

# 3. 工具报错
python client.py errors

# 4. 调用超时
python client.py timeout

# 5. 断连后重建
python client.py reconnect
```

实测输出（stdio 与 HTTP 结果完全一致，这里贴 stdio）：

```text
=== stdio 传输 ===
  已连接 ops-server v1.0.0 | 协议 2025-11-25
  工具 5 个: ['add', 'echo', 'describe_order', 'slow_task', 'fail_task']
  add(7,35) -> 42 (is_error=False)
  describe_order -> 订单 A-1 金额 99
  info://server -> {"name": "ops-server", "version": "1.0.0", "transport": ["stdio", "http"]}
```

`describe_order` 这一行值得单独看一眼：客户端传的是嵌套 JSON `{"order": {"order_id": "A-1", "amount": 99}}`，服务端收到的是一个真正的 `Order` 实例。**Pydantic 模型直接参与协议边界校验**，非法结构在读入时就被拒绝，不用自己写一堆 if。

## 连接管理：一次连接由什么组成

MCP 的"连接"其实是三层叠起来的，任何一层出问题都会表现为"调不通"：

| 层 | 负责 | 生命周期 |
|---|---|---|
| transport | 字节怎么传（子进程 stdio / HTTP） | 连接的物理存活期 |
| session | 消息路由、请求-响应配对 | 一次会话，含 initialize |
| initialize | 协商版本与能力 | 会话开始时一次 |

实测最反直觉的一点是握手成本。我把会话读超时设成 6 秒，结果连接直接失败：

```text
mcp.shared.exceptions.MCPError: Request 'initialize' timed out
```

把超时放宽到 20 秒后打印出真实耗时：

```text
init ok 7.91
```

也就是说，**这台机器上首次握手要将近 8 秒**（含拉起 Python 子进程、导入依赖、协议协商）。由此得到两条工程结论：

**第一，`read_timeout_seconds` 是会话级设置，握手也受它约束。** 想防"某个工具太慢"，不要用它，用单次调用超时（下一节）。

**第二，握手超时不能设得太紧。** 客户端如果统一设 2 秒超时，冷启动环境里会 100% 连不上，而错误信息只说"initialize timed out"，看起来像服务端挂了。

## 错误处理：is_error 只是半个答案

调用必失败的工具，客户端拿到的结果非常克制：

```text
=== 工具异常 ===
  is_error=True
  错误文本=Error executing tool fail_task
```

三条关键信息：

**第一，客户端不会收到异常。** `is_error=True` 是一个正常返回的结果对象，不处理就当成成功继续往下走。**必须显式检查**。

**第二，跨协议只传通用错误文本。** 我抛的是 `ValueError("拒绝执行: 缺少审批单")`，客户端只看到 `Error executing tool fail_task`。原始异常留在服务端日志里：

```text
Tool 'fail_task' raised an unexpected exception
Traceback (most recent call last):
  ...
ValueError: 拒绝执行: 缺少审批单
```

**第三，这个设计是对的，但要求你补一层错误协议。** 直接把内部异常文本返回给模型，等于把堆栈、路径、SQL 片段送到模型上下文里，既泄漏信息又误导决策。推荐做法是工具内部先分类：

| 错误类型 | 返回策略 |
|---|---|
| 业务可解释（参数不合法、缺审批） | 结构化错误码 + 面向模型的说明 |
| 系统故障（DB 连不上、超时） | 通用文本 + 服务端告警，不暴露细节 |

实现上就是让工具返回一个带 `code`/`message` 的结构化结果，或者干脆返回成功结果里带 `"status": "rejected"`——**让"业务失败"走数据，让"系统失败"走 is_error**。这是把 `is_error` 用对的关键区分。

## 超时：设在哪一层

会话级超时不可控（会影响握手），所以单次调用自己包一层：

```python
# 超时片段（不可运行，需要已有 session）
async with asyncio.timeout(2):
    await session.call_tool("slow_task", {"seconds": 10})
```

实测输出：

```text
=== 单次调用超时（2s 上限，工具睡 10s）===
  触发 TimeoutError：客户端停止等待，但服务端任务仍在继续跑
```

这里有个必须写在文档里的语义：**客户端超时不等于服务端停止。** 你已经不再等结果，但服务端那个 `slow_task` 还会睡满 10 秒。后果是：

- 有副作用的工具（写库、发消息）超时后仍会完成，客户端重试就会**重复执行**。
- 所以带副作用的工具必须有幂等键（做法与 `/articles/langgraph-checkpoint` 里"重放会重复触发副作用"是同一个问题）。

超时值怎么定：用工具 P95 耗时的 2～3 倍，而不是拍一个整数。定得太紧会把正常的慢请求变成"系统故障"，反而制造误报。

## 重连：没有魔法，只有重建

MCP 没有"自动重连"这种能力，客户端能做的是**重建会话**：

```text
=== 断连重连 ===
  连接 #1: 第 1 次连接 | 新会话已重新 initialize
  连接 #2: 第 2 次连接 | 新会话已重新 initialize
```

两次连接各自 `initialize` 了一次，说明会话是全新的，前一次的状态（包括已协商的能力、session id）不会延续。

生产上的重连要包成有退避的重试函数，且必须区分两类失败：

| 失败类型 | 处理方式 |
|---|---|
| 连接层断开（进程死、网络断） | 重建 transport 与 session，指数退避重试 |
| 工具层失败（is_error=True） | 不要重连，按业务逻辑处理 |

最容易被忽略的是**幂等性**：重连后重试同一个有副作用的调用，必须有幂等键兜底。否则"断线重试"会变成"重复扣款"——这与第 21 篇的结论完全一致，只是触发路径从"checkpoint 重放"换成了"网络重连"。

## 日志：服务端才是唯一真相

HTTP 模式下的服务端日志很有信息量：

```text
INFO:     Uvicorn running on http://127.0.0.1:8931 (Press CTRL+C to quit)
Created new transport with session ID: 2d269badece9433bbf08fc0660e19691
Terminating session: 2d269badece9433bbf08fc0660e19691
```

`Created new transport with session ID` 与 `Terminating session` 成对出现，正好对应一次会话的生死。

建议在工具内部补三类日志，它们决定了线上排障速度：

- **调用日志**：工具名、参数摘要（脱敏）、耗时、是否 is_error
- **会话日志**：session id、客户端标识、连接来源（stdio/HTTP）
- **错误日志**：完整堆栈（只在服务端，不外传）

注意 Python 的 `print` 在 stdio 传输下会污染协议通道——**服务端日志必须走 stderr**，这是 stdio 模式最经典的翻车点。

## 测试：端到端比单元测试更值

对 MCP 服务来说，最值得写的是端到端测试：起一个真实的 Server 子进程，用真实 Client 连上去，验证协议行为。单元测试测不到"schema 生成对不对""is_error 传没传回来"。

```python
# 测试片段（不可运行，需要 pytest 与 pytest-asyncio）
async def test_call_tool_ok():
    async with stdio_client(stdio_params()) as (r, w):
        async with ClientSession(r, w) as s:
            await s.initialize()
            res = await s.call_tool("add", {"a": 1, "b": 2})
            assert res.is_error is False
            assert res.content[0].text == "3"


async def test_tool_error_sets_is_error():
    async with stdio_client(stdio_params()) as (r, w):
        async with ClientSession(r, w) as s:
            await s.initialize()
            res = await s.call_tool("fail_task", {"reason": "x"})
            assert res.is_error is True
```

至少覆盖六个用例：工具正常返回、工具报错、结构化参数、资源读取、握手能力断言、超时。数量不多，但每个都对着一条真实故障路径。

## 部署：stdio 与 HTTP 的取舍

| 部署方式 | 适用与注意 |
|---|---|
| stdio | 本地工具、单用户；注意日志走 stderr、工作目录与 PATH |
| Streamable HTTP | 多客户端共享；注意鉴权、会话上限、空闲回收 |

stdio 部署有三个具体注意点：

**第一，命令与路径必须绝对。** `StdioServerParameters(command=sys.executable, args=[str(SERVER)])` 用绝对路径，否则换个工作目录就找不到脚本。

**第二，子进程继承环境变量。** 数据库密码等敏感配置会一起继承，需要显式控制白名单，别把整个 `os.environ` 传下去。

**第三，一个客户端一个子进程。** 10 个用户就是 10 个进程，内存开销要按人数估。

HTTP 部署则是另一个方向的问题：

**第一，多客户端共享一个进程，工具必须线程/协程安全。** 共享连接、共享缓存都要加锁或用无状态设计。

**第二，要有鉴权和租户隔离。** HTTP 端点暴露在网络上，不能假设调用方可信。

**第三，会话会积累。** 框架提供了会话空闲超时、会话数上限这类参数（`session_idle_timeout`、`max_sessions`），上线前显式设置，别用默认值。

## 常见坑

| 坑 | 后果 |
|---|---|
| 用 print 打日志 | stdio 协议通道被污染，客户端解析失败 |
| 不检查 is_error | 失败被当成成功，脏数据入库 |
| 会话超时设太短 | 冷启动时 initialize 直接失败 |
| 超时后自动重试有副作用的工具 | 重复执行（重复扣款） |
| 服务端同步阻塞任务 | 单进程模式下全站卡死 |

## 自测与实践

**自测题**

1. 为什么 `read_timeout_seconds` 不适合用来防"单个工具太慢"？
2. `is_error=True` 时原始异常信息去哪了？为什么不应该把它直接返回给客户端？
3. 客户端超时后，服务端的任务还会继续执行——这对"写数据库"类工具有什么风险？怎么防？
4. 一次 MCP 连接由哪三层构成？断网重连时哪几层必须重建？

**实践任务**

1. 给 `fail_task` 加一个 `error_code` 参数，让业务错误以结构化结果返回（`is_error=False`，结果里带 `code`），系统错误仍走 `is_error`。对比两种错误对客户端处理逻辑的影响。
2. 写一个带退避的重连函数（最多 3 次，间隔 1/2/4 秒），中途手动 kill 服务端子进程，验证能不能恢复。
3. 把服务端日志改成结构化 JSON 输出到 stderr，加上工具名与耗时，然后用 `client.py stdio` 跑一轮，检查日志是否可直接被采集。
4. 用 HTTP 模式起两个客户端并发调用 `slow_task`，把 `slow_task` 改成同步 `time.sleep`，观察第二个请求是否被阻塞——这能直接验证"同步阻塞会拖垮整个服务"。

到这里，MCP 的"能连上、能调通、能部署"三件事就闭环了。下一步是把 MCP 接进 Agent：让模型自己决定调哪个工具、把结果写回上下文，也就是多 Agent 协作的前置条件。
