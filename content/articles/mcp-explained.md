---
title: "什么是 MCP？让 Agent 用统一协议接入工具"
slug: mcp-explained
summary: "MCP 不是又一个 Agent 框架，而是把「工具怎么接」标准化的一层协议。用真实 mcp 2.3.0 跑通一个 Server 与 Client，看清 Host/Client/Server 三个角色、Tools/Resources/Prompts 三种能力的分工，以及它与 Function Calling、REST API 的边界。"
difficulty: intermediate
read_time: 14
tags: ["agent"]
published: true
---

## 学习目标

读完本文并完成实践任务后，你应该能够：

1. 说清 MCP 想解决的那个具体问题：为什么每接一个新工具都要重写一遍胶水代码。
2. 画出 Host、Client、Server 三个角色，并说明一次工具调用中各方的职责。
3. 区分 Tools、Resources、Prompts 三种能力，知道**谁来决定是否使用**它们。
4. 跑通一个最小 MCP 服务端与客户端，看到能力协商、工具列表、资源读取、提示模板的真实返回。
5. 准确回答"MCP 和 Function Calling、REST API、Agent 框架到底什么关系"——这是面试和选型时最容易答错的一题。

## 前置知识

需要先读过：

- `/articles/function-calling`：模型如何输出结构化工具调用请求
- `/articles/agent-tool-calling`：工具注册、参数校验与执行器

本文不重复工具调用的实现细节，只回答"**工具从哪里来、怎么标准化地接进来**"。

## 为什么要专门发明一个协议

先说一个你可能经历过的场景。你的 Agent 需要接三个能力：查数据库、读公司文档、发飞书消息。

每接一个，你要做的事情几乎一样：

1. 写一个函数（真正干活的逻辑）。
2. 写一份工具描述（名字、说明、参数 schema）。
3. 把它塞进某个框架的工具注册表。
4. 处理鉴权、超时、错误。

第一遍还好，第二遍开始就有味道了：**这些工具本身跟你的 Agent 毫无关系**，查数据库的能力应该是通用的，凭什么要在每个 Agent 项目里重写一遍？

于是现实变成：同一个"查询订单"的工具，在 A 项目写成 LangChain Tool，在 B 项目写成 OpenAI function，在 C 项目写成 Dify 插件。功能一样，代码三份，谁也不敢删。

MCP（Model Context Protocol）就是想终结这件事：**把"工具/资源/提示"的暴露方式标准化，让一个工具实现能被所有支持该协议的宿主复用。**

类比一下：它不想规定你的 Agent 怎么思考，它只是给"工具插座"定了个统一形状。

## 三个角色：Host、Client、Server

MCP 把一次交互拆成三方：

```text
┌──────────────────────────────────────────────┐
│ Host（宿主应用，如 IDE、桌面客户端、Agent 服务）│
│  ┌────────────────┐   ┌──────────────────┐  │
│  │ MCP Client A   │   │ MCP Client B     │  │
│  └───────┬────────┘   └────────┬─────────┘  │
└──────────┼─────────────────────┼────────────┘
           │ 1:1 连接              │ 1:1 连接
    ┌──────▼──────┐        ┌──────▼──────┐
    │ MCP Server  │        │ MCP Server  │
    │ （文件系统） │        │ （数据库）   │
    └─────────────┘        └─────────────┘
```

三个角色的职责边界：

| 角色 | 负责什么 |
|---|---|
| Host | 拥有用户界面与权限决策，管理多个 Client |
| Client | 与**一个** Server 保持一对一连接，转协议消息 |
| Server | 暴露能力（工具/资源/提示），执行实际操作 |

三条容易搞混的规则：

**第一，Client 和 Server 是一对一的。** 连三个 Server 就需要三个 Client，而不是一个 Client 连三个。这个设计让"某个 Server 挂了"不会影响其他连接。

**第二，Host 才是决策者。** 模型想调工具、用户点确认、权限够不够，这些判断都在 Host 侧。Server 只管"你要什么我给什么"。

**第三，Server 不需要知道你用的是什么模型。** 这是协议化最大的收益——同一个 Server 可以被 Claude Desktop、IDE、自研 Agent 同时使用。

## 三种能力：Tools、Resources、Prompts

MCP Server 能暴露三类东西，它们的区别不在技术实现，而在**谁发起、谁决定**：

| 能力 | 谁发起 | 典型用途 |
|---|---|---|
| Tools | 模型 | 查数据库、发消息、执行命令 |
| Resources | 应用/用户 | 文件内容、配置、日志片段 |
| Prompts | 用户 | 预置的提示模板、工作流入口 |

这个划分非常关键，因为它决定了**控制权在谁手里**：

- **Tools 是"模型可以主动做的事"。** 危险动作（删库、发邮件）必须由 Host 加确认。
- **Resources 是"上下文，由应用决定塞不塞给模型"。** 模型不应该自己"翻阅"资源列表——那会把控制权从应用手里拿走。
- **Prompts 是"用户主动选用的模板"。** 典型如斜杠命令：用户选 `/review`，Host 去 Server 取模板再填参数。

一个常见误区是把所有东西都做成 Tool。结果是：一份 200KB 的文档也被塞成"模型可以随时读的工具"，既浪费 Token 又失去控制。**该给应用决定的东西，就别交给模型。**

## 跑一遍：最小 Server 与 Client

下面这段代码同时包含服务端和客户端，用内存传输跑通，不依赖网络。它暴露 1 个工具、1 个资源、1 个提示模板，然后逐项访问。

```python
"""最小 MCP 演示：一个 Server 暴露 1 个工具、1 个资源、1 个提示模板，客户端逐项访问.

验证环境: Python 3.12.2, mcp 2.3.0（注意 2.x 把 FastMCP 改名为 MCPServer）
"""
import anyio
from mcp import ClientSession
from mcp.client._memory import InMemoryTransport
from mcp.server.mcpserver import MCPServer

# ==================== Server 端：声明能力 ====================
server = MCPServer("demo-server")


@server.tool()
def add(a: int, b: int) -> int:
    """两数相加。"""
    return a + b


@server.resource("config://app")
def app_config() -> str:
    """应用配置（只读，由应用控制内容）。"""
    return '{"env": "dev", "region": "cn"}'


@server.prompt()
def review(code: str) -> str:
    """代码评审提示模板（由用户主动选用）。"""
    return f"请评审这段 Python 代码并指出风险：\n{code}"


# ==================== Client 端：先协商，再逐项访问 ====================
async def main() -> None:
    async with InMemoryTransport(server) as (read, write):
        async with ClientSession(read, write) as session:
            init = await session.initialize()
            print("=== 能力协商 ===")
            print(f"  协议版本: {session.protocol_version}")
            print(f"  服务端信息: {session.server_info.name} v{session.server_info.version}")
            print(f"  服务端能力: tools={init.capabilities.tools is not None}, "
                  f"resources={init.capabilities.resources is not None}, "
                  f"prompts={init.capabilities.prompts is not None}")

            print("\n=== Tools（模型决定调用）===")
            for t in (await session.list_tools()).tools:
                print(f"  {t.name}: {t.description} | 入参 schema 键={list(t.input_schema['properties'])}")
            result = await session.call_tool("add", {"a": 2, "b": 3})
            print(f"  call_tool(add, 2, 3) -> {result.content[0].text} (is_error={result.is_error})")

            print("\n=== Resources（应用/用户决定读取）===")
            for r in (await session.list_resources()).resources:
                print(f"  {r.uri} | name={r.name}")
            content = await session.read_resource("config://app")
            print(f"  read_resource -> {content.contents[0].text}")

            print("\n=== Prompts（用户主动选用）===")
            for p in (await session.list_prompts()).prompts:
                print(f"  {p.name} | 参数={[a.name for a in (p.arguments or [])]}")
            prompt = await session.get_prompt("review", {"code": "eval(x)"})
            print(f"  get_prompt -> {prompt.messages[0].content.text[:40]}...")


if __name__ == "__main__":
    anyio.run(main)
```

实测输出：

```text
=== 能力协商 ===
  协议版本: 2025-11-25
  服务端信息: demo-server v
  服务端能力: tools=True, resources=True, prompts=True

=== Tools（模型决定调用）===
  add: 两数相加。 | 入参 schema 键=['a', 'b']
  call_tool(add, 2, 3) -> 5 (is_error=False)

=== Resources（应用/用户决定读取）===
  config://app | name=app_config
  read_resource -> {"env": "dev", "region": "cn"}

=== Prompts（用户主动选用）===
  review | 参数=['code']
  get_prompt -> 请评审这段 Python 代码并指出风险：
eval(x)...
```

这段输出里藏着四个值得注意的点：

**第一，工具 schema 是自动从类型注解生成的。** 我没写任何 JSON Schema，`a: int, b: int` 直接被翻译成了 `{'a': ..., 'b': ...}`。这与 `/articles/agent-tool-calling` 里手写 schema 的做法形成对比——协议化之后，这类重复劳动由 SDK 承担。

**第二，协议版本是显式的。** `2025-11-25` 这个字符串是真实协商出来的结果，不是文档抄来的。版本不匹配时，双方可以拒绝连接，而不是"跑到一半发现字段对不上"。

**第三，能力是"声明式"的。** `tools/resources/prompts` 三个布尔值来自服务端的 capabilities 声明。客户端应该在调用前检查，而不是盲目调用后处理错误。

**第四，资源用 URI 而不是 ID。** `config://app` 这种写法让资源可以被寻址、被引用、被权限系统规则匹配。

## 通信机制：JSON-RPC 上的能力协商

MCP 的消息层是 JSON-RPC 2.0，一次完整交互分为三步：

| 阶段 | 做什么 |
|---|---|
| 初始化 | 交换协议版本、各自 capabilities |
| 操作 | `tools/list`、`tools/call`、`resources/read` 等请求 |
| 通知 | 列表变更、进度、日志（单向，不需要回复） |

传输层与协议本身是分开的，常见三种：

- **stdio**：Server 作为子进程，通过标准输入输出通信，适合本地工具
- **Streamable HTTP**：远程 Server，适合多客户端共享
- **内存传输**：本文用的这种，适合测试

这个分层很重要：**换传输不用改业务代码**。本地开发用 stdio，上生产换 HTTP，Server 的逻辑一行不动。

## MCP 不是什么

这一节是本文最重要的部分。MCP 经常被误传成"又一个 Agent 框架"，实际上它和下面四样东西处在完全不同的层：

| 概念 | 与 MCP 的关系 |
|---|---|
| Function Calling | 互补：MCP 负责"工具从哪来"，FC 负责"模型怎么表达要调" |
| REST API | 不同层：API 面向程序，MCP 面向模型/Agent |
| Agent 框架 | 不同层：框架管编排，MCP 管工具接入 |

**MCP 与 Function Calling 是互补，不是替代。** 模型能调工具，是因为它在 Function Calling 里输出了 `{"name": "add", "arguments": {...}}` 这样的结构。MCP 则解决了"这个 `add` 工具的定义和行为由谁提供"。典型链路是：

```text
模型输出 tool_call
      │
      ▼
Host 里的 MCP Client ──JSON-RPC──▶ MCP Server 执行
      │
      ▼
结果回填 messages，模型继续
```

没有 Function Calling，模型没法表达"我要调工具"；没有 MCP，每个工具都要在每个宿主里重写一遍。两者解决的是不同环节的问题。

**MCP 与 REST API 的差别在"给谁用"。** REST API 的消费者是程序：你要读文档、拼 URL、处理状态码。MCP Server 的消费者是模型和宿主：它自带机器可读的能力描述（名称、说明、schema），宿主可以自动发现并注入给模型。

这不意味着要把所有 API 都包成 MCP。**给程序用的接口保持 REST，给 Agent 用的能力再包一层 MCP**，两套并存是最常见的架构。

**MCP 与 Agent 框架是不同层。** LangGraph 管的是"节点怎么连、状态怎么流转"（见 `/articles/agent-framework-comparison`），MCP 管的是"工具从哪个 Server 来"。一个 LangGraph 图里可以挂多个 MCP Client；一个 MCP Server 也可以被任何框架的宿主使用。

## 适用场景与不适用场景

值得上 MCP 的信号：

**第一，同一批工具要在多个宿主里复用。** 比如"查订单"既要给内部 Agent 用，又要给 IDE 插件用。

**第二，工具由别的团队或第三方提供。** 协议化之后，对方只需要保证 Server 可用，你不需要读他的代码。

**第三，工具数量会持续增长。** 手动维护 schema 的成本会随工具数线性上升，协议化能把增长成本摊平。

不值得上 MCP 的信号也很明确：

**第一，只有一个 Agent、三五个工具、永远不换。** 直接写函数最快，加一层协议只是多一跳。

**第二，工具需要极低延迟。** 协议与进程/网络跳转会带来开销，高频内部调用直接用函数更划算。

**第三，团队还没搞定基础的工具治理。** MCP 不解决权限、审计、限流——这些是宿主和 Server 各自的责任。协议化不会自动让工具变安全。

## 版本陷阱：本文踩到的三个坑

MCP 的 SDK 变化很快，下面三条都是实测踩到的，不是文档摘抄：

**第一，`FastMCP` 在 2.x 里改名了。** 按老教程写 `from mcp.server.fastmcp import FastMCP` 会直接报错，报错信息很友好：

```text
ModuleNotFoundError: No module named 'mcp.server.fastmcp'. This is mcp 2.x, where FastMCP was renamed to MCPServer (from mcp.server.mcpserver import MCPServer)
```

**第二，字段名从 camelCase 变成了 snake_case。** 协议上的 JSON 字段是 `inputSchema`，但 Python 对象的属性是 `input_schema`。我第一次运行就撞上了：

```text
AttributeError: 'Tool' object has no attribute 'inputSchema'. Did you mean: 'input_schema'?
```

**第三，返回结果的错误标记同样如此。** 是 `result.is_error` 而不是 `isError`。

结论很实用：**写 MCP 代码前先确认 SDK 版本，并把版本号写进依赖锁文件。** 协议本身稳定，但各语言 SDK 的 API 仍在演进。

## 常见坑

| 坑 | 后果 |
|---|---|
| 把所有能力都做成 Tool | 上下文失控，Token 浪费 |
| 不检查 capabilities 就调用 | 服务端不支持时才发现 |
| 用 Resource 承载需要模型主动查的数据 | 模型看不到，行为不符合预期 |
| 忽略协议版本协商 | 升级后字段对不上，静默出错 |

## 自测与实践

**自测题**

1. 为什么 MCP 的 Client 与 Server 是一对一？一对多会带来什么问题？
2. 一份团队内部规范文档，应该做成 Tool 还是 Resource？判断依据是什么？
3. 已经用了 Function Calling，为什么还需要 MCP？请用"工具定义由谁提供"来回答。
4. 把公司现有 REST API 全部转成 MCP Server，是不是好主意？为什么？

**实践任务**

1. 给示例 Server 增加第 2 个工具（比如 `multiply`），观察 `list_tools` 的输出变化，以及 schema 是否仍然自动生成。
2. 把资源改成带参数的模板（如 `logs://{date}`），体会"资源 URI"与"工具参数"在寻址上的差别。
3. 把内存传输换成 stdio：写一个 `server.py` 用 `run_stdio_async` 启动，再用 Client 连接子进程，对比两种传输的代码差异。
4. 给工具加一个会抛异常的分支，观察 `is_error` 与错误消息如何跨协议传回客户端。

下一篇会把这套东西做成**可独立部署的完整 Client/Server**：初始化握手、能力协商、错误响应、断连处理都会逐项验证。
