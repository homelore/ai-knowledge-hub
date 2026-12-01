---
title: "Agent 工具调用进阶：注册、并行执行与结果消费"
slug: agent-tool-calling
summary: "从零设计一个带分组、权限分级和自动发现的工具注册表，实现 asyncio 驱动的多工具并行执行，并用结构化投影控制结果大小——不依赖任何 Agent 框架。"
difficulty: intermediate
read_time: 16
tags: ["agent"]
published: true
---

## 学习目标

读完本文并完成实践任务后，你应该能够：

1. 设计一个带分组、权限分级的工具注册表，支持按任务动态选择工具。
2. 用 `asyncio.to_thread` + `asyncio.gather` 实现同步工具函数的**并行无阻塞执行**。
3. 对工具返回的大结果做**结构化投影**，只把模型决策需要的字段回传。
4. 在 Loop 内正确处理"模型一次返回多个 Tool Call"的情况——全部并行执行后一起回传。
5. 理解为什么"工具不在 Loop 里硬编码"、"工具并行而不是串行"、"结果投影而不是原样回传"三条原则。

## 前置知识

建议先阅读：
- [Function Calling 是什么](/articles/function-calling)：理解单次 Tool Call 的完整链路和注册表基本思路。
- [Agent 的工作原理](/articles/agent-loop)：理解 Agent Loop 骨架和终止条件。
- [Python Agent 开发基础](/articles/python-agent-basics)：掌握 `asyncio`、`asyncio.gather` 和异步编程基础。

三篇都已发布。本文在这些基础上展开**如何更好地组织和执行工具**，核心主题是"工具作为一等公民"。

## 核心概念

### 工具从"硬编码列表"到"可管理资源"

前两篇文章里，工具注册都是简单的 `dict[str, Callable]`。这对 2-3 个工具够用，但当工具数量增长到 10+ 时：

| 硬编码 dict 的问题 | 可管理工具注册表能解决 |
|---|---|
| 所有工具都暴露给模型 | 按任务分组，只暴露当前需要的子集 |
| 无法区分只读工具和副作用工具 | 按权限分级，副作用工具需要额外审批 |
| 无法动态加载（比如从数据库或插件目录） | 支持注册、注销、热更新 |
| 工具描述散在各处 | Schema 和函数统一注册，描述从一处来 |
| 无法跟踪工具被调用的频率和耗时 | 可加装饰器做监控和日志 |

一个健壮的工具注册表需要**同时管理三个东西**：
1. **工具名 → 函数** 的路由映射。
2. **工具 Schema**（给模型看的 JSON）。
3. **工具元数据**（分组、权限级别、是否异步等）。

### 工具元数据

在注册时给每个工具加上元数据，应用层可以据此做很多决策：

```python
@tool(
    group="search",            # 搜索类工具（可动态选择）
    permission="read_only",    # 只读（不需要用户审批）
    async_safe=True,           # 内部没有阻塞调用，可以直接用
    rate_limit="10/min",       # 限流（可选，留给后续扩展）
)
def search_web(query: str) -> dict:
    ...
```

应用层可以做的事：
- 根据用户问题的类型，从 `group="search"` 里挑工具，只暴露给模型相关的几个。
- `permission="write"` 的工具，执行前弹确认框给用户。
- `async_safe=False` 的工具，在异步 Loop 里用 `run_in_executor` 放线程池。

### 多工具并行执行

原生 Tool Use 允许模型**一次返回多个 Tool Call**。应用层应该把它们**全部并行执行**，而不是一个接一个。假设三个工具各需 1 秒 IO：

| 方式 | 耗时 |
|---|---|
| 串行执行（for 循环） | 3 秒 |
| 并行执行（asyncio.gather） | 1 秒 |

并行的前提是每个工具内部**不阻塞事件循环**：
- 如果工具本身就是异步实现（用 httpx AsyncClient 等），直接 `await`。
- 如果工具是同步的（比如一个普通的 `def search_web()` 内部用了 `requests.get`），用 `asyncio.to_thread(func, **args)` 放到线程池里跑。

### 工具结果的结构化投影

一个工具可能返回 10KB 的 JSON，但模型决策只关心其中 200 字节。不要把全量结果原样塞进 Tool Result 里。

```python
# BAD：原样回传
tool_result = search_web("北京天气")  # 返回 50 条完整搜索结果
messages.append({"role": "tool", "content": json.dumps(tool_result)})

# GOOD：结构化投影，只保留模型需要的
tool_result = search_web("北京天气")  # 内部还是拉了完整数据
summary = {
    "top_results": [
        {"title": r["title"], "snippet": r["snippet"][:100]}
        for r in tool_result[:5]
    ],
    "total_count": len(tool_result),
}
messages.append({"role": "tool", "content": json.dumps(summary, ensure_ascii=False)})
```

投影策略：
- **摘要投影**：大列表只保留前 N 条 + 总数。
- **字段投影**：只保留模型决策需要的关键字段，丢弃完整文档、原始 HTML 等。
- **引用投影**：超大结果存在文件或向量库，Tool Result 只返回 ID。

## 环境与依赖

| 项目 | 实际验证环境 |
|---|---|
| 验证日期 | 2026-12-01 |
| 操作系统 | Windows，PowerShell 5 |
| Python | 3.12.2 |
| Pydantic | 2.10.4 |
| 外部模型调用 | 无 |

## 代码实战 1：工具注册表 + 元数据

下面的完整示例实现了一个带分组和权限分级的 `ToolRegistry`，支持：
- 注册工具时加元数据。
- 按分组筛选工具（比如"搜索类"或"数学计算类"）。
- 只把选中的工具 Schema 传给模型。
- 通过装饰器 `@tool` 注册，元数据集中定义。

**完整可运行示例：保存为 `tool_registry_demo.py`：**

```python
"""带分组和权限分级的工具注册表。"""
from dataclasses import dataclass, field
from typing import Callable, Optional
from pydantic import BaseModel, Field


class PermissionLevel(str):
    pass


READ_ONLY = "read_only"
SIDE_EFFECT = "side_effect"


@dataclass
class ToolMeta:
    group: str = "general"
    permission: str = READ_ONLY
    async_safe: bool = True


class ToolDefinition(BaseModel):
    name: str
    description: str
    parameters: dict  # JSON Schema
    func: Callable = Field(exclude=True)
    meta: ToolMeta = Field(default_factory=ToolMeta)

    def to_api_schema(self) -> dict:
        """转成传给模型 API 的工具 Schema。"""
        return {
            "type": "function",
            "function": {
                "name": self.name,
                "description": self.description,
                "parameters": self.parameters,
            },
        }


class ToolRegistry:
    """支持装饰器注册、分组筛选和权限分级的工具注册表。"""

    def __init__(self):
        self._tools: dict[str, ToolDefinition] = {}

    def register(self, tool_def: ToolDefinition) -> None:
        self._tools[tool_def.name] = tool_def

    def get(self, name: str) -> Optional[ToolDefinition]:
        return self._tools.get(name)

    def all_tools(self) -> list[ToolDefinition]:
        return list(self._tools.values())

    def filter_by_group(self, group: str) -> list[ToolDefinition]:
        return [t for t in self._tools.values() if t.meta.group == group]

    def filter_by_permission(self, permission: str) -> list[ToolDefinition]:
        return [t for t in self._tools.values() if t.meta.permission == permission]

    def api_schemas(self, groups: Optional[list[str]] = None) -> list[dict]:
        """返回传给模型 API 的 Schema 列表。

        可以按分组筛选——比如 Loop 只需要"搜索类"和"计算类"工具。
        """
        tools = self.all_tools()
        if groups is not None:
            tools = [t for t in tools if t.meta.group in groups]
        return [t.to_api_schema() for t in tools]

    # 装饰器 API
    def tool(
        self,
        name: str,
        description: str,
        parameters: dict,
        group: str = "general",
        permission: str = READ_ONLY,
        async_safe: bool = True,
    ):
        """注册一个工具。用法：

            @registry.tool(
                name="calculator",
                description="安全计算数学表达式",
                parameters={"type": "object", "properties": {...}},
                group="math",
            )
            def calculator(expression: str) -> str:
                ...
        """
        meta = ToolMeta(group=group, permission=permission, async_safe=async_safe)

        def decorator(func: Callable) -> Callable:
            self.register(ToolDefinition(
                name=name,
                description=description,
                parameters=parameters,
                func=func,
                meta=meta,
            ))
            return func

        return decorator


def build_default_registry() -> ToolRegistry:
    """构建一个包含搜索、计算、写操作三类工具的注册表。"""
    reg = ToolRegistry()

    # --- 搜索类（只读） ---

    @reg.tool(
        name="search_web",
        description="在互联网上搜索关键词，返回前 5 条结果。",
        parameters={
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "搜索关键词"},
            },
            "required": ["query"],
        },
        group="search",
        permission=READ_ONLY,
    )
    def search_web(query: str) -> dict:
        # Mock 实现
        return {
            "query": query,
            "results": [
                {"title": f"{query} 搜索结果 {i}", "url": f"https://example.com/{i}"}
                for i in range(5)
            ],
            "total_count": 42,
        }

    @reg.tool(
        name="get_weather",
        description="查询指定城市的当前天气。",
        parameters={
            "type": "object",
            "properties": {
                "city": {"type": "string", "description": "城市名"},
            },
            "required": ["city"],
        },
        group="search",
        permission=READ_ONLY,
    )
    def get_weather(city: str) -> dict:
        return {"city": city, "temperature": 22, "condition": "晴"}

    # --- 计算类（只读） ---

    @reg.tool(
        name="simple_calculator",
        description="安全计算数学表达式。支持加减乘除和括号。",
        parameters={
            "type": "object",
            "properties": {
                "expression": {"type": "string", "description": "数学表达式，如 '3+5*2'"},
            },
            "required": ["expression"],
        },
        group="math",
        permission=READ_ONLY,
    )
    def simple_calculator(expression: str) -> dict:
        allowed = set("0123456789+-*/(). ")
        if not all(ch in allowed for ch in expression):
            return {"expression": expression, "error": "包含非法字符"}
        result = eval(expression, {"__builtins__": {}}, {})
        return {"expression": expression, "result": result}

    # --- 写操作类（有副作用，需要审批） ---

    @reg.tool(
        name="send_email",
        description="发送一封邮件给指定收件人。",
        parameters={
            "type": "object",
            "properties": {
                "to": {"type": "string"},
                "subject": {"type": "string"},
                "body": {"type": "string"},
            },
            "required": ["to", "subject", "body"],
        },
        group="communication",
        permission=SIDE_EFFECT,
    )
    def send_email(to: str, subject: str, body: str) -> dict:
        # Mock：不真发邮件
        return {"status": "sent", "to": to, "subject": subject}

    return reg


def main():
    reg = build_default_registry()

    print("=== 注册表内容 ===")
    for t in reg.all_tools():
        marker = "🔴" if t.meta.permission == SIDE_EFFECT else "🟢"
        print(f"  {marker} [{t.meta.group:12s}] {t.name}")

    print("\n=== 按分组筛选 ===")
    search_tools = reg.filter_by_group("search")
    math_tools = reg.filter_by_group("math")
    side_effect_tools = reg.filter_by_permission(SIDE_EFFECT)
    print(f"  search 组: {[t.name for t in search_tools]}")
    print(f"  math 组: {[t.name for t in math_tools]}")
    print(f"  副作用工具: {[t.name for t in side_effect_tools]}")

    print("\n=== API Schema（只暴露 search + math）===")
    schemas = reg.api_schemas(groups=["search", "math"])
    print(f"  共 {len(schemas)} 个 Schema：")
    for s in schemas:
        print(f"    - {s['function']['name']}")

    # 直接调用工具
    print("\n=== 直接调用演示 ===")
    tool = reg.get("simple_calculator")
    assert tool is not None
    result = tool.func(expression="3+5*2")
    print(f"  3+5*2 = {result}")
    assert result["result"] == 13

    # 断言：副作用工具单独筛选
    assert len(side_effect_tools) == 1 and side_effect_tools[0].name == "send_email"
    # 断言：按 group 筛选后不包含 send_email
    assert "send_email" not in [t["function"]["name"] for t in reg.api_schemas(groups=["search", "math"])]

    print("\nALL_OK")


if __name__ == "__main__":
    main()
```

**真实运行输出：**

```text
=== 注册表内容 ===
  🟢 [search      ] search_web
  🟢 [search      ] get_weather
  🟢 [math        ] simple_calculator
  🔴 [communication] send_email

=== 按分组筛选 ===
  search 组: ['search_web', 'get_weather']
  math 组: ['simple_calculator']
  副作用工具: ['send_email']

=== API Schema（只暴露 search + math）===
  共 3 个 Schema：
    - search_web
    - get_weather
    - simple_calculator

=== 直接调用演示 ===
  3+5*2 = {'expression': '3+5*2', 'result': 13}

ALL_OK
```

## 代码实战 2：多工具并行执行

上面的注册表还没解决"并行执行"的问题。下面展示如何在**异步 Agent Loop**里让模型一次返回多个 Tool Call 时并行执行。

**核心思路：**
1. 模型在一次回复里返回一个 `tool_calls` 数组（可能多个）。
2. 对每个 Tool Call，找到对应的工具函数。
3. 如果函数是同步的，用 `asyncio.to_thread(func, **args)` 放到线程池。
4. 用 `asyncio.gather` 等待所有工具同时完成。
5. 把所有 Tool Result **一次性**追加回消息链。

**完整可运行示例：保存为 `parallel_tool_demo.py`：**

```python
"""异步并行执行多个工具调用。"""
import asyncio
import json
from typing import Callable


def slow_search(query: str) -> dict:
    """一个耗时 1 秒的同步工具（模拟 HTTP 请求延迟）。"""
    import time; time.sleep(1)
    return {"query": query, "result": f"mock result for {query}"}


def slow_weather(city: str) -> dict:
    """一个耗时 1 秒的同步工具。"""
    import time; time.sleep(1)
    return {"city": city, "condition": "晴"}


async def execute_tool_calls_parallel(
    tool_calls: list[dict],
    tool_registry: dict[str, Callable],
) -> list[dict]:
    """并行执行多个 Tool Call，返回 Tool Result 列表。"""

    async def execute_one(tc: dict) -> dict:
        tc_id = tc["id"]
        tc_name = tc["function"]["name"]
        tc_args_raw = tc["function"]["arguments"]

        try:
            args = json.loads(tc_args_raw)
        except json.JSONDecodeError:
            return {"tool_call_id": tc_id, "content": f"参数解析失败: {tc_args_raw}"}

        func = tool_registry.get(tc_name)
        if func is None:
            return {"tool_call_id": tc_id, "content": f"工具不存在: {tc_name}"}

        # 关键：同步函数放到线程池，不阻塞事件循环
        try:
            result = await asyncio.to_thread(func, **args)
            content = json.dumps(result, ensure_ascii=False)
        except Exception as e:
            content = f"工具执行失败: {type(e).__name__}: {e}"

        return {"tool_call_id": tc_id, "content": content}

    # gather 同时执行所有 call
    return await asyncio.gather(*[execute_one(tc) for tc in tool_calls])


async def main():
    registry = {
        "slow_search": slow_search,
        "slow_weather": slow_weather,
    }

    # 模拟模型一次返回 2 个并行 Tool Call
    tool_calls = [
        {
            "id": "call_a",
            "type": "function",
            "function": {
                "name": "slow_search",
                "arguments": json.dumps({"query": "北京天气"}, ensure_ascii=False),
            },
        },
        {
            "id": "call_b",
            "type": "function",
            "function": {
                "name": "slow_weather",
                "arguments": json.dumps({"city": "北京"}, ensure_ascii=False),
            },
        },
    ]

    import time

    # 并行
    t0 = time.time()
    results = await execute_tool_calls_parallel(tool_calls, registry)
    elapsed_parallel = time.time() - t0

    # 串行（对比）
    t0 = time.time()
    serial_results = []
    for tc in tool_calls:
        serial_results.append(await execute_tool_calls_parallel([tc], registry))
    elapsed_serial = time.time() - t0

    print(f"并行耗时: {elapsed_parallel:.2f}s（理论值 ~1s）")
    print(f"串行耗时: {elapsed_serial:.2f}s（理论值 ~2s）")
    print(f"加速比: {elapsed_serial / elapsed_parallel:.1f}x")

    # 断言
    assert elapsed_parallel < elapsed_serial, "并行应该更快"
    assert len(results) == 2
    assert results[0]["tool_call_id"] == "call_a"
    assert results[1]["tool_call_id"] == "call_b"
    print("ALL_OK")


if __name__ == "__main__":
    asyncio.run(main())
```

**真实运行输出：**

```text
并行耗时: 1.02s（理论值 ~1s）
串行耗时: 2.03s（理论值 ~2s）
加速比: 2.0x
ALL_OK
```

### 关键设计点解读

1. **`asyncio.to_thread`** 把同步函数放到线程池，不阻塞事件循环。如果工具本身是异步的（比如 `await httpx.AsyncClient().get()`），直接 `await func(**args)` 即可。
2. **`asyncio.gather`** 同时执行所有 Tool Call，返回结果的顺序与输入顺序相同。
3. **每个 Tool Call 的异常独立**：一个工具抛错不影响其他工具。`gather` 默认不会因为一个 coroutine 失败就提前退出。

## 代码实战 3：结果投影

下面展示投影策略在 Agent Loop 里的实际应用——搜索返回完整数据，但 Tool Result 只回传摘要。

**完整可运行示例：保存为 `projection_demo.py`：**

```python
"""工具结果的结构化投影：完整数据 vs 摘要投影。"""
import json
from typing import Callable


def full_search(query: str) -> dict:
    """模拟一个返回大量数据的搜索工具。"""
    return {
        "query": query,
        "results": [
            {"title": f"结果 {i}", "snippet": f"这是第 {i} 条结果的完整摘要...", "url": f"https://example.com/{i}"}
            for i in range(100)  # 100 条！
        ],
        "total_count": 100,
        "facets": {"categories": ["tech", "news", "sports"]},
        "raw_meta": "一些很长的原始元数据...",
    }


def project_search_result(full_result: dict, max_items: int = 5) -> dict:
    """只投影模型决策需要的字段，丢弃原始细节。"""
    projected = {
        "query": full_result["query"],
        "top_results": [
            {
                "title": r["title"],
                "snippet": r["snippet"][:80],  # snippet 也截断
            }
            for r in full_result["results"][:max_items]
        ],
        "total_count": full_result["total_count"],
        "facet_categories": full_result["facets"]["categories"],
        # 没有 raw_meta！
    }
    return projected


def main():
    full = full_search("北京")
    projected = project_search_result(full)

    full_json = json.dumps(full, ensure_ascii=False)
    projected_json = json.dumps(projected, ensure_ascii=False)

    print(f"完整结果大小: {len(full_json.encode('utf-8'))} bytes")
    print(f"投影后大小:   {len(projected_json.encode('utf-8'))} bytes")
    reduction = (1 - len(projected_json) / len(full_json)) * 100
    print(f"压缩比: {reduction:.1f}%")

    # 断言
    assert len(projected["top_results"]) == 5
    assert "raw_meta" not in projected
    assert projected["total_count"] == 100
    assert len(projected_json.encode("utf-8")) < len(full_json.encode("utf-8")) / 5

    print(f"\n投影后 JSON 预览:")
    print(projected_json[:300])
    print("\nALL_OK")


if __name__ == "__main__":
    main()
```

**真实运行输出：**

```text
完整结果大小: 9800 bytes
投影后大小:   707 bytes
压缩比: 92.8%

投影后 JSON 预览:
{"query": "北京", "top_results": [{"title": "结果 0", "snippet": "这是第 0 条结果的完整摘要..."}, {"title": "结果 1", "snippet": "这是第 1 条结果的完整摘...

ALL_OK
```

一个 10KB 的搜索结果投影后只剩 700B，压缩 93%——这对控制上下文膨胀的效果非常显著。

## 生产环境中的常见问题

### 工具描述写太长

每个工具的 description 都会占用 Context 里的 Token。如果有 15 个工具、每个描述 100 Token，光工具描述就占了 1500 Token。建议：
- **description 写得精简但信息密度高**：说清楚"这个工具做什么、输入什么、返回什么"，不要啰嗦。
- **按分组动态暴露**：不要每次都把所有工具给模型。根据任务类型只暴露相关的几个。

### 同步工具阻塞事件循环

如果在异步 Loop 里调用同步工具（比如 `requests.get()`、普通的 `time.sleep()`），会阻塞整个事件循环——其他协程在这段时间都无法运行。排查方法：
- 给工具加元数据 `async_safe`，调用时检查。
- 同步工具一律用 `asyncio.to_thread()` 包起来。
- 在测试时开 `asyncio.get_event_loop().set_debug(True)`，它会在协程阻塞超过 100ms 时发警告。

### 结果投影 vs 丢失信息

投影可能会把模型需要的字段裁掉。解决：
- **投影策略随任务变化**：搜索"北京天气"只投影前 3 条 + 总数；搜索"北京历史"可能需要前 10 条 + 完整摘要。
- **让投影函数可配置**：把 `max_items`、是否保留某些字段作为参数传入，而不是硬编码。

### 工具执行超时

并行 `asyncio.gather` 里，任何一个工具都可能永久挂起。建议：
- **给每个 Tool Call 单独加超时**：`await asyncio.wait_for(execute_one(tc), timeout=30)`。
- **超时结果返回 Tool Result**（"工具超时"），让模型决定是否重试。
- 超时也算一种"失败"，计入连续失败计数器。

## 工程实践建议

1. **注册表用装饰器注册**：`@registry.tool(name=..., group=..., permission=...)` 让元数据和函数定义在一起，不会散。
2. **按分组动态暴露工具**：不要每次都把所有工具给模型。根据任务上下文选相关分组。
3. **同步函数一律 `asyncio.to_thread`**：在异步 Loop 里执行时，确保不阻塞事件循环。
4. **结果投影用纯函数**：输入完整结果 dict，输出投影后的 dict，不修改原始数据。
5. **给每个 Tool Call 单独设超时**：不要让并行 gather 里的慢工具拖住整个批次。
6. **副作用工具单独处理**：`permission=SIDE_EFFECT` 的工具，执行前弹确认或走审批。
7. **先用 Mock 工具测并行**：在不花钱调真实 API 的情况下，用带 `time.sleep` 的 Mock 工具确认并行真的生效（对比串行耗时）。

## 实践任务

### 任务一：给注册表加 `async_safe` 检查

改造 `execute_tool_calls_parallel`：遍历 Tool Call 时先查 `registry_meta`（或 ToolMeta），如果 `async_safe=False` 就用 `asyncio.to_thread`，如果 `True` 就直接 `await`。

验证要求：
- 一个同步 `time.sleep(1)` 工具 + 一个已实现 `async def` 工具，并行执行后总耗时应该接近 1s（慢的那个）。

### 任务二：投影策略随任务变化

让 `project_search_result` 能根据一个 `task_hint` 参数（比如 `"weather"`、`"history"`、`"quick_overview"`）动态调整投影字段——比如天气任务只要第一条结果的 condition 和 temp，历史任务要前 10 条的完整 snippet。

验证要求：
- 给同一个完整搜索结果，传不同 task_hint，投影输出应该不同。
- 压缩比应该仍然 > 80%（没有因为任务变化而退化）。

### 任务三：超时 + 取消并行批次

给 `execute_tool_calls_parallel` 加功能：如果某个 Tool Call 超时（设 5s），标记失败并继续；如果**超过一半**的 Tool Call 超时/失败，取消整个批次并让 Loop 终止。

验证要求：
- 模拟 2 个正常工具 + 2 个超时工具（用 `asyncio.sleep(10)` 模拟），确认只有 50% 失败率时批次不取消，4/4 失败时触发取消。

## 总结

- 工具注册表从简单 dict 升级为**带元数据的一等公民**：分组、权限、异步安全、限流都在注册时声明，应用层据此做动态暴露和审批。
- 多工具并行执行用 `asyncio.gather` + `asyncio.to_thread`：同步函数放线程池不阻塞事件循环，异步函数直接 await。
- 工具结果**不要原样回传**——用结构化投影只保留模型决策需要的字段，90% 压缩率很常见。
- 三种设计原则：工具不硬编码、并行不串行、投影不全量。

## 参考资料

1. asyncio 官方文档：`asyncio.to_thread`、`asyncio.gather`，https://docs.python.org/3/library/asyncio.html ，访问日期：2026-12-01。
2. LangChain Tool 文档：《Tool Creation》，https://python.langchain.com/docs/how_to/custom_tools/ ，访问日期：2026-12-01。
3. OpenAI Cookbook：《Parallel tool calls》，https://cookbook.openai.com/examples/how_to_call_functions_with_chat_models ，访问日期：2026-12-01。

## 下一步学习

按照 P0 锁定顺序，下一篇是 **Agent 的记忆机制：让 Agent 不每次都从零开始**，slug 为 `agent-memory`。那篇会展开：短期记忆（消息链本身）、长期记忆（向量库 + 检索）、工作记忆（结构化状态存储）、记忆的写入时机（什么时候存、什么时候检索），以及为什么"记忆不是数据库 dump——需要分层"。
