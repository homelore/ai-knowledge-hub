---
title: "Agent 工作流设计：串行、并行与条件分支"
slug: agent-workflow-patterns
summary: "工作流不是画流程图，而是先回答谁依赖谁。用 LangGraph 实现串行、并行 fan-out/fan-in、条件分支和修复循环，实测并行省下的 0.62 秒从哪来、无 reducer 的并发写为什么必然报错、循环的退出到底该由谁保证。"
difficulty: intermediate
read_time: 16
tags: ["agent"]
published: true
---

## 学习目标

读完本文并完成实践任务后，你应该能够：

1. 用"谁依赖谁"而不是"画起来好看"来判断一段流程该串行、并行、分支还是循环。
2. 用 `START` / `add_edge` / `add_conditional_edges` 写出四种结构，并解释 `add_edge(["a","b"], "c")` 的 fan-in 语义。
3. 用 `Annotated[..., add]` 解决并行分支写同一字段的冲突，并说明为什么 reducer 要选**可交换**的操作。
4. 为循环设计真正的业务退出条件，并知道 `recursion_limit` 只能兜底、不能当退出条件。
5. 用 `get_graph().draw_mermaid()` 把工作流导出成可评审的图，并说清它看不见什么。

## 前置知识

需要先读过：

- `/articles/langgraph-explained`：State、Node、Edge、Conditional Edge 的基本用法
- `/articles/langgraph-checkpoint`：Checkpoint、thread_id 与中断恢复（循环工作流一旦要恢复，就绕不开它）
- `/articles/agent-planning`：单 Agent 的任务拆解，本文负责把拆解结果落到图结构上

## 工作流不是流程图：先定"谁等谁"

大部分工作流文档的开头都是一张流程图。但流程图画得再漂亮，也回答不了一个实现层面的关键问题：**这两个节点能不能同时跑？**

真正的判据只有一个：**后一个节点的输入，是否依赖前一个节点的输出。**

| 依赖关系 | 结构 | 判断依据 |
|---|---|---|
| B 需要 A 的结果 | 串行 | 数据流是链式的 |
| B、C 互不相关 | 并行 | 各自只读公共输入 |
| 下一步取决于运行时判断 | 条件分支 | 路由由数据决定 |
| 同一段流程要重复直到达标 | 循环 | 有可检测的收敛条件 |

四种结构可以组合，而且组合顺序很重要：**先并行、再分支、最后循环**，因为并行决定了状态合并的复杂度，循环会把这种复杂度乘以轮次。

## 串行：最容易被过度使用

串行的写法就是一条边接一条边：

```python
# 串行片段（不可运行）
g.add_edge(START, "parse")
g.add_edge("parse", "security")
g.add_edge("security", "summarize")
```

它的好处是**每一步的输入都确定**，调试时只需要看一条线。坏处是延迟线性叠加：三个各 0.3 秒的节点串起来就是 0.9 秒。

过度使用串行的典型症状是"按代码书写顺序连边"——先写解析器就连解析器，再写检查器就连检查器，完全不考虑三个检查器之间根本没有数据依赖。把 LLM 调用、外部 API 调用这类**等 IO** 的节点串行，是最容易也最值得优化的一类延迟。

## 并行：真正并行的是什么

并行由两步组成：**fan-out**（一个节点连出多条边）和 **fan-in**（多个节点收进一个节点）。

```python
# fan-out + fan-in 片段（不可运行）
g.add_edge(START, "x")
g.add_edge(START, "y")
g.add_edge(START, "z")
g.add_edge(["x", "y", "z"], "join")    # 三者全部完成才进 join
```

`add_edge` 传一个列表是 fan-in 的关键写法，语义是"这些节点**全部**完成后再执行 join"，而不是任何一个完成就触发。

同一步启动的节点是真的并发执行的，这一点可以用耗时直接测出来。三个各 `sleep(0.3)` 的节点：

```python
"""同一组 0.3s 节点：串行链 vs 并行 fan-out 的真实耗时对比。

验证环境: Python 3.12.2, langgraph 1.2.24
"""
import time
from typing import TypedDict

from langgraph.graph import END, START, StateGraph


class T(TypedDict):
    pass


def slow_node(state: T) -> dict:
    time.sleep(0.3)
    return {}


def build_parallel():
    g = StateGraph(T)
    for name in ("x", "y", "z"):
        g.add_node(name, slow_node)
        g.add_edge(START, name)          # 三个分支同一步启动
    g.add_edge(["x", "y", "z"], END)     # 等三者全部完成
    return g.compile()


def build_serial():
    g = StateGraph(T)
    for name in ("x", "y", "z"):
        g.add_node(name, slow_node)
    g.add_edge(START, "x")
    g.add_edge("x", "y")
    g.add_edge("y", "z")
    g.add_edge("z", END)
    return g.compile()


for label, app in (("串行链", build_serial()), ("并行 fan-out", build_parallel())):
    t0 = time.time()
    app.invoke({})
    print(f"{label}: {time.time() - t0:.2f}s")
```

实测输出：

```text
串行链: 0.93s
并行 fan-out: 0.31s
```

0.93 秒和 0.31 秒的差别说明三个节点确实重叠执行了。重复运行时串行那个数会在 0.9～1.0 秒之间波动，并行则稳定在 0.3 秒出头——**波动的是串行，说明多出来的时间确实是"等"出来的**。但这里有两个边界必须讲清楚：

**第一，并行不等于无限加速。** 同步节点在内部是用线程池跑的，所以 `time.sleep` 和网络 IO 这类**释放 GIL** 的等待能被真正重叠；如果是纯 CPU 计算的 Python 代码，GIL 会让并行退化成接近串行。真正的 CPU 并行要靠多进程或把计算外包给服务。

**第二，并行的收益来自"等"，不是来自"算"。** 三个 LLM 调用并行能省下两次往返延迟，三个 CPU 密集的解析器并行什么也省不下来。

## 状态合并：reducer 是并行写的前提

并行带来的第一个问题是：**两个分支同时写 State 的同一个字段，怎么合并？**

LangGraph 的答案是：必须由字段自己声明合并方式。没有 reducer 的字段，在同一个 super-step 里被写两次会直接报错。实测：

```python
"""并发写同一字段但缺少 reducer 会发生什么。

验证环境: Python 3.12.2, langgraph 1.2.24
"""
from typing import TypedDict

from langgraph.graph import END, START, StateGraph


class Bad(TypedDict):
    names: list          # 没有 Annotated，也就没有 reducer


def b(state: Bad) -> dict:
    return {"names": ["b"]}


def c(state: Bad) -> dict:
    return {"names": ["c"]}


def join(state: Bad) -> dict:
    return {"names": ["join"]}


g = StateGraph(Bad)
g.add_node("b", b)
g.add_node("c", c)
g.add_node("join", join)
g.add_edge(START, "b")
g.add_edge(START, "c")          # 同一步 fan-out，两个节点都写 names
g.add_edge(["b", "c"], "join")
g.add_edge("join", END)

try:
    out = g.compile().invoke({"names": []})
    print("未报错, names =", out["names"])
except Exception as exc:
    print(type(exc).__name__, "|", str(exc)[:200])
```

实测输出：

```text
InvalidUpdateError | At key 'names': Can receive only one value per step. Use an Annotated key to handle multiple values.
```

报错信息很直白：一个字段一个 super-step 只能收一个值。修复方式就是加 reducer：

```python
# 修复后的 State（片段，不可运行）
from operator import add
from typing import Annotated, TypedDict

class State(TypedDict):
    names: Annotated[list, add]        # 追加合并
    total: Annotated[int, lambda a, b: a + b]   # 求和合并
    hits: Annotated[set, lambda a, b: a | b]    # 集合并
```

选 reducer 的判据是**可交换性**（`a⊕b == b⊕a`）：追加列表、求和、集合并、按键合并字典都可以。反过来，`lambda a, b: b`（后写覆盖）在并行场景下等于让结果取决于"谁最后跑完"，属于定时炸弹。

有一个细节值得说明：实测同一个图连跑 20 次，`['a','b','c','join']` 的合并顺序**每次都一样**。但这只是当前实现的观察结果，不是文档承诺的契约。所以写 reducer 时不要假设顺序，需要顺序就显式带时间戳或轮次字段再排序。

## 条件分支：路由函数必须返回可穷举的值

条件分支用 `add_conditional_edges`：第一个参数是**从哪个节点之后**判断，第二个参数是一个**返回节点名的函数**。

```python
# 条件分支片段（不可运行）
def route_after_summary(state: ReviewState) -> str:
    if state["critical"] and state["rounds"] < MAX_ROUNDS:
        return "fix"
    return END

g.add_conditional_edges("summarize", route_after_summary, ["fix", END])
```

第三个参数是可选的 `path_map`，作用是把分支目标显式列出来。这个参数不是装饰——它让图可视化、静态检查和代码评审都能看到"这里可能有几条路"，而不是藏在一个函数体里。**建议永远显式传**。

路由函数有三条纪律：

1. **只能是纯函数**：只看 State，不调 LLM、不读库、不写日志。路由逻辑一旦有副作用，恢复和重放时会重复执行。
2. **返回值必须可穷举**：只能在已声明的节点名和 `END` 之间选，任何拼写错误都会在运行时炸掉。
3. **不要用异常表达"结束"**：结束就是返回 `END`，抛异常只留给真正的错误。

## 循环：必须自己写退出条件

LangGraph 没有 `while` 关键字，循环就是**一条回到前面节点的边**：

```python
# 循环片段（不可运行）
g.add_edge("fix", "security")     # 修完再查，形成循环
g.add_edge("fix", "perf")
g.add_edge("fix", "style")
```

这等价于 `while` 循环，也意味着 `while` 的全部风险都继承过来了：**忘了写退出条件就是死循环**。

框架有一层兜底：`recursion_limit`。实测把上限设成 7 后，一个永远回头的循环会这样终止：

```python
"""循环与退出保护：没有终止条件的循环靠 recursion_limit 兜底。

验证环境: Python 3.12.2, langgraph 1.2.24
"""
from typing import TypedDict

from langgraph.errors import GraphRecursionError
from langgraph.graph import START, StateGraph


class L(TypedDict):
    n: int


def step(state: L) -> dict:
    return {"n": state["n"] + 1}


g = StateGraph(L)
g.add_node("step", step)
g.add_edge(START, "step")
g.add_conditional_edges("step", lambda s: "step")    # 永远回头
app = g.compile()

try:
    out = app.invoke({"n": 0}, {"recursion_limit": 7})
    print("跑完了:", out)
except GraphRecursionError as exc:
    print("被兜住:", str(exc).splitlines()[0])
```

```text
被兜住: Recursion limit of 7 reached without hitting a stop condition. You can increase the limit by setting the `recursion_limit` config key.
```

注意这个默认值：langgraph 1.2.24 的默认上限是 **10007**（源码里 `DEFAULT_RECURSION_LIMIT = getenv("LANGGRAPH_DEFAULT_RECURSION_LIMIT", "10007")`），不是老版本常见的 25。默认值这么高意味着**指望它来防死循环是不现实的**——10007 步早就把 Token 和钱烧光了。

所以真正的退出条件必须写在业务层，通常有两种形态：

| 退出方式 | 写法 |
|---|---|
| 检测到目标达成 | 修复后重新检查，`findings` 为空 → 返回 `END` |
| 轮次用尽 | `rounds` 字段累加，超过 `MAX_ROUNDS` → 返回 `END` |

两者要**同时存在**。只有"目标达成"做得再漂亮，遇到永远修不好的问题时照样打转；只有"轮次上限"则会把本该继续修的流程提前掐死。

## 任务依赖：fan-in 表达"必须全做完"

依赖关系在工作流里只有三种表达方式，搞混就会出现"少等了一个分支"的隐蔽 bug：

| 依赖关系 | 写法 |
|---|---|
| 单节点依赖 | `add_edge("a", "b")` |
| 多节点全完成才继续 | `add_edge(["a","b"], "c")` |
| 满足其一即可 | 先汇入同一个聚合节点再分叉 |

第二种是新手最容易写错的地方：写成两条独立的 `add_edge("a","c")` 和 `add_edge("b","c")`，效果不是"等两个都完成"，而是"a 完成跑一次 c，b 完成再跑一次 c"——如果 `c` 有副作用，就会执行两次。

fan-in 的语义还会传导到 State：进入 `c` 时能读到 `a` 和 `b` 的全部写入，包括通过 reducer 合并后的结果。所以 `c` 可以放心地做"汇总判断"，这也是把汇总逻辑独立成节点的原因。

## 完整项目：代码评审工作流

把四种结构拼成一个真实可跑的流程：**串行解析 → 三个检查器并行 → fan-in 汇总 → 条件分支 → 修复循环**。

这类流程在工程里非常常见：静态检查、代码评审、多维度打分都可以套这个骨架。三个检查器都是纯规则实现（不需要 API Key），便于离线验证。

```python
"""代码评审 Agent 工作流：串行 → 并行 fan-out → fan-in → 条件分支 → 循环.

验证环境: Python 3.12.2, langgraph 1.2.24
"""
import re
import time
from operator import add
from typing import Annotated, TypedDict

from langgraph.graph import END, START, StateGraph

MAX_ROUNDS = 2

BAD_CODE = '''def load(user_input):
    data = eval(user_input)
    total = 0
    for i in range(len(data)):
        total += data[i]
    return total, "this_is_a_very_long_explanation_string_that_exceeds_sixty_chars_limit"
'''


# ==================== 1. State ====================
class ReviewState(TypedDict):
    code: str
    findings: Annotated[list, add]    # 并行分支各自追加，reducer 负责合并
    rounds: int
    critical: bool
    report: str


# ==================== 2. 串行入口 ====================
def parse(state: ReviewState) -> dict:
    lines = state["code"].strip().splitlines()
    return {"report": f"parse: 读到 {len(lines)} 行代码"}


# ==================== 3. 三个并行检查器 ====================
def security_check(state: ReviewState) -> dict:
    time.sleep(0.2)                    # 模拟检查耗时
    hits = []
    if re.search(r"(?<![\w.])eval\(", state["code"]):     # ast.literal_eval 不算命中
        hits.append({"round": state["rounds"], "severity": "critical",
                     "rule": "SEC-001", "detail": "使用 eval 执行动态代码"})
    return {"findings": hits}


def perf_check(state: ReviewState) -> dict:
    time.sleep(0.2)
    hits = []
    if "range(len(" in state["code"]:
        hits.append({"round": state["rounds"], "severity": "minor",
                     "rule": "PERF-001", "detail": "用 range(len()) 遍历"})
    return {"findings": hits}


def style_check(state: ReviewState) -> dict:
    time.sleep(0.2)
    hits = []
    if any(len(line) > 60 for line in state["code"].splitlines()):
        hits.append({"round": state["rounds"], "severity": "minor",
                     "rule": "STYLE-001", "detail": "存在超过 60 字符的行"})
    return {"findings": hits}


# ==================== 4. fan-in 汇总 ====================
def summarize(state: ReviewState) -> dict:
    current = [f for f in state["findings"] if f["round"] == state["rounds"]]
    critical = any(f["severity"] == "critical" for f in current)
    summary = "；".join(f'{f["rule"]}({f["severity"]})' for f in current) or "无问题"
    return {"critical": critical,
            "report": f'round {state["rounds"]}: {summary} | 累计 {len(state["findings"])} 条'}


# ==================== 5. 条件分支 + 循环 ====================
def route_after_summary(state: ReviewState) -> str:
    if state["critical"] and state["rounds"] < MAX_ROUNDS:
        return "fix"                  # 高危且有轮次余量 → 进入修复循环
    return END


def fix(state: ReviewState) -> dict:
    code = state["code"]
    code = code.replace("eval(user_input)", "ast.literal_eval(user_input)")
    code = code.replace("for i in range(len(data)):", "for item in data:")
    return {"code": code, "rounds": state["rounds"] + 1, "critical": False}


# ==================== 6. 组装 ====================
def build():
    g = StateGraph(ReviewState)
    g.add_node("parse", parse)
    g.add_node("security", security_check)
    g.add_node("perf", perf_check)
    g.add_node("style", style_check)
    g.add_node("summarize", summarize)
    g.add_node("fix", fix)

    g.add_edge(START, "parse")
    g.add_edge("parse", "security")       # fan-out：三个检查器同一步启动
    g.add_edge("parse", "perf")
    g.add_edge("parse", "style")
    g.add_edge(["security", "perf", "style"], "summarize")   # fan-in：等三者全部完成
    g.add_conditional_edges("summarize", route_after_summary, ["fix", END])
    g.add_edge("fix", "security")         # 循环：修完再查
    g.add_edge("fix", "perf")
    g.add_edge("fix", "style")
    return g.compile()


def main() -> None:
    app = build()
    t0 = time.time()
    out = app.invoke({"code": BAD_CODE, "findings": [], "rounds": 0,
                      "critical": False, "report": ""})
    elapsed = time.time() - t0

    print("=== 执行结果 ===")
    print(f"总轮次 rounds = {out['rounds']}（MAX_ROUNDS={MAX_ROUNDS}）")
    print(f"累计 findings = {len(out['findings'])} 条")
    for f in out["findings"]:
        print(f"   round {f['round']} {f['rule']} {f['severity']} {f['detail']}")
    print(f"最终报告 = {out['report']}")
    print(f"总耗时 = {elapsed:.2f}s（三个检查器各 sleep 0.2s，跑了两轮）")
    print("\n=== 图结构（mermaid）===")
    print(app.get_graph().draw_mermaid())


if __name__ == "__main__":
    main()
```

实测输出（图结构部分见下一节）：

```text
=== 执行结果 ===
总轮次 rounds = 1（MAX_ROUNDS=2）
累计 findings = 4 条
   round 0 PERF-001 minor 用 range(len()) 遍历
   round 0 SEC-001 critical 使用 eval 执行动态代码
   round 0 STYLE-001 minor 存在超过 60 字符的行
   round 1 STYLE-001 minor 存在超过 60 字符的行
最终报告 = round 1: STYLE-001(minor) | 累计 4 条
总耗时 = 0.44s（三个检查器各 sleep 0.2s，跑了两轮）
```

这段输出验证了四件事，值得逐条读：

**第一，并行是真的。** 两轮各 3 个 0.2 秒的检查器，串行下限是 1.2 秒，实测 0.44 秒。

**第二，循环退出的判据是"不再有 critical"，不是"没问题"。** 第 0 轮有 1 个 critical，进入 `fix`；第 1 轮只剩 minor，路由函数返回 `END`。剩下那条 `STYLE-001` 留在了报告里——这是有意的：把边角问题交给人工看，比为了"全部清零"再多跑一轮 LLM 更划算。

**第三，`findings` 用 add reducer 累加，所以每轮都要带 `round` 字段。** 否则第 1 轮的汇总会把第 0 轮已修的 `SEC-001` 也算进去，永远判定"还有 critical"，变成死循环。这是本模板最容易踩的坑：**累加型 State 必须能区分"这一轮"和"历史全部"**。

**第四，`fix` 里顺手把 `critical` 置为 `False` 是多余的**，因为下一轮 `summarize` 会重新计算。这类"防御性冗余写入"会让读者误以为某个字段有多个写入方，反而降低可读性——能不写就不写。

## 工作流可视化

`compile()` 之后的图对象自带导出能力，不需要额外装渲染工具：

```python
# 导出调用片段（不可运行，需要已有的 app 对象）
print(app.get_graph().draw_mermaid())
```

实测输出：

```text
---
config:
  flowchart:
    curve: linear
---
graph TD;
	__start__([<p>__start__</p>]):::first
	parse(parse)
	security(security)
	perf(perf)
	style(style)
	summarize(summarize)
	fix(fix)
	__end__([<p>__end__</p>]):::last
	__start__ --> parse;
	fix --> perf;
	fix --> security;
	fix --> style;
	parse --> perf;
	parse --> security;
	parse --> style;
	perf --> summarize;
	security --> summarize;
	style --> summarize;
	summarize -.-> __end__;
	summarize -.-> fix;
	classDef default fill:#f2f0ff,line-height:1.2
	classDef first fill-opacity:0
	classDef last fill:#bfb6fc
```

读图时候注意两点：

- **实线是固定边，虚线是条件边**。`summarize -.-> fix` 和 `summarize -.-> __end__` 这两条虚线就是条件分支，一眼能看出"这里有两个出口"。
- **循环在图上表现为反向边**。`fix --> security` 这条线向上回指，是唯一能让人快速确认"这里会重复执行"的信号。

把它贴进 PR 描述或设计文档，比手画流程图可靠——手画的图会忘记更新，`draw_mermaid()` 不会。

但也要知道**它看不见什么**：路由函数内部的判断逻辑、节点里的副作用、`interrupt()` 的等待点、State 的合并规则。所以可视化是"结构检查"，不是"行为证明"，行为还得靠测试。

## 方案取舍

工作流框架不是所有场景的最优解。一个只有三步、没有分支、不用恢复的流程，用框架的迁移成本可能高于收益：

| 场景 | 建议 |
|---|---|
| 单次、无分支、无恢复需求 | 直接写函数调用，别上图 |
| 需要并行、分支、重试或恢复 | 用工作流框架 |
| 多人协作、需要评审流程结构 | 用工作流 + mermaid 导出 |

真正让框架值回票价的不是"画得清楚"，而是三件事：**并行的状态合并有明确规则**、**循环有统一的计数与兜底**、**每一步都能快照恢复**（后者见 `/articles/langgraph-checkpoint`）。

反过来说，如果你正在纠结"要不要为了并行上一个框架"，先问一句：这几个节点真的互不依赖吗？很多被认为需要并行的流程，实际是**假并行**——后一个节点其实要用前一个的结果，强行并行只会引入不一致。

## 常见坑

| 坑 | 后果 |
|---|---|
| fan-out 写同一字段没加 reducer | `InvalidUpdateError`，一跑就炸 |
| 累加型 State 不区分轮次 | 汇总把历史问题算进本轮，循环不退出 |
| 用两条单边代替 fan-in | 下游节点被重复执行 |
| 只靠 recursion_limit 防死循环 | 跑到 10007 步才停，Token 已烧完 |
| 路由函数里调 LLM 或有副作用 | 恢复/重放时重复执行 |

## 自测与实践

**自测题**

1. 三个检查器都只读 `code` 字段，为什么它们仍然需要 `findings` 上的 reducer？
2. 把 `add_edge(["security","perf","style"], "summarize")` 拆成三条独立边，会发生什么？
3. 如果 `critical` 一直消不掉，`MAX_ROUNDS=2` 限制的到底是"检查几轮"还是"修复几次"？流程一共会执行几轮检查？
4. 为什么说 `recursion_limit` 是"兜底"而不是"退出条件"？

**实践任务**

1. 给 `fix` 加一个"修复失败"分支：如果修复后 `critical` 仍然存在且 `rounds` 已用尽，走 `END` 前先把 `report` 标记为"需人工介入"，并观察报告差异。
2. 把 `summarize` 改成两个节点：`score`（并行计算各维度分数，fan-in 后再汇总）和 `decide`（条件分支），体会"汇总"和"决策"分离的好处。
3. 给三个检查器换成真实的 LLM 调用（可先用假响应），对比串行与并行的实际耗时差异，并记录 Token 成本变化。
4. 用 `draw_mermaid()` 导出本项目的图，自己手画一份，对比哪一份漏掉了循环边。

下一步的问题会更有意思：本文的 `fix` 节点只是"按规则改代码"，它不知道改得对不对。让 Agent 自己判断修复是否有效，是 Reflection 要解决的事。
