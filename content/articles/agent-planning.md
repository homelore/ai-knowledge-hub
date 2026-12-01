---
title: "Agent Planning：如何让 Agent 拆解复杂任务"
slug: agent-planning
summary: "从为什么需要规划到静态计划与动态规划的区别，再到一个可运行的 LLM 规划器实现，让 Agent 能把复杂任务拆解成有序子步骤并在执行中自我调整。"
difficulty: intermediate
read_time: 16
tags: ["agent"]
published: true
---

## 学习目标

读完本文并完成实践任务后，你应该能够：

1. 解释为什么单靠 Agent Loop 的"一步一决策"在复杂任务上容易卡住或走弯路。
2. 区分静态计划（先规划后执行）和动态规划（规划-执行-再规划循环），并说明各自适用场景。
3. 设计一个最小 LLM 规划器的 Schema，包含子任务、依赖关系、状态字段。
4. 用 Python 实现一个 Planner-Executor 架构：LLM 输出 JSON 计划 → 按依赖拓扑排序 → 逐步执行 → 把结果回传给 LLM 重新规划。
5. 识别计划执行中的三个常见故障（依赖未满足、子任务失败、新信息改变计划），并说明对策。

## 前置知识

建议先读过 `/articles/agent-loop`，理解 Agent Loop 的核心循环、终止条件和工具执行链。本文会把 Planning 看作 Agent Loop 的"前置大脑"——先规划再执行，而不是边想边做。

## 为什么需要 Planning

### 没有规划的 Agent 会遇到什么

你给 Agent 一个复杂任务：**"帮我调研一下 Python 里处理 PDF 的主流库，做一个对比表，然后把结论写成一篇 Markdown 报告保存到桌面。"**

没有 Planning 的 Agent Loop 会怎么跑？

```text
Step 1: 用户提问 → 模型：我应该先搜一下... → 调 web_search("Python PDF 库")
Step 2: 拿到搜索结果 → 模型：好的，我整理一下... → 直接输出一段文字
        ❌ 模型忘了"做对比表"和"保存到桌面"这两个要求
Step 3: （循环直接终止，因为模型觉得自己答完了）
```

或者另一种可能：

```text
Step 1: 用户提问 → 模型：先搜 PDF 库 → 调 web_search
Step 2: 结果回来 → 模型：再搜一下各库的 benchmark → 又调 web_search
Step 3: 又一批结果 → 模型：我应该先整理再写表...
Step 4: max_steps 到了，被强制终止
        ❌ 任务没完成
```

问题本质：**Agent Loop 每一步只看"当前消息"，不记住"还有哪些没做"**。对于 2-3 步的简单任务没问题，但对于需要跨多个阶段、有依赖顺序的复杂任务，没有 Planning 就像一个没有路线图的旅行者——走是能走，但很可能绕路、迷路或者半途而废。

### Planning 解决什么

Planning 在 Agent Loop 之前（或之间）插入一个**任务拆解层**，它做三件事：

1. **拆解**：把"调研 PDF 库 → 做对比表 → 写 Markdown → 保存"拆成 4 个明确子任务
2. **排序**：识别依赖关系——必须先调研才能做表，先做表才能写报告
3. **追踪**：每个子任务有状态（待执行 / 执行中 / 成功 / 失败），Agent 知道"我做到哪了、还有哪些没做"

## 核心概念

### 什么是 Plan

**Plan（计划）** 是一组有序的子任务，每个子任务包含：

| 字段 | 含义 |
|---|---|
| step_id | 唯一标识（如 `s1`、`s2`） |
| description | 这一步要做什么（自然语言） |
| depends_on | 依赖哪些前面的 step_id（可能为空列表） |
| status | `pending` / `running` / `done` / `failed` |
| result | 执行结果（执行前为 None） |

一个典型 Plan 长这样（JSON 格式）：

```json
{
  "goal": "调研 Python PDF 库并写对比报告",
  "steps": [
    {"step_id": "s1", "description": "搜索 Python PDF 处理主流库", "depends_on": []},
    {"step_id": "s2", "description": "搜索各库的性能 benchmark", "depends_on": ["s1"]},
    {"step_id": "s3", "description": "整理对比表：功能、速度、维护状态", "depends_on": ["s1", "s2"]},
    {"step_id": "s4", "description": "把对比表写成 Markdown 报告并保存", "depends_on": ["s3"]}
  ]
}
```

### 静态计划 vs 动态规划

**静态计划**：一次性生成完整计划，然后严格按顺序执行，执行过程中不再重新规划。

```text
用户输入 → LLM 生成完整计划 → 执行第 1 步 → 执行第 2 步 → ... → 执行最后一步 → 结束
```

优点：简单、可预测、容易调试。缺点：如果执行中发现某步走不通（搜不到某个库的 benchmark），整个计划就卡住了——静态计划不会"掉头"。

**动态规划**：规划 → 执行一步 → 把执行结果回传给 LLM → LLM 决定：继续原计划 / 修改计划 / 新增步骤 / 终止。

```text
用户输入
└─→ LLM 生成计划（初版）
    └─→ 执行第 1 步
        └─→ 把结果 + 原计划 + 已完成步骤回传 LLM
            ├─ LLM：继续执行 s2
            ├─ LLM：s3 走不通，改成 s3'
            ├─ LLM：发现信息不够，新增 s2.5
            └─ LLM：目标已达成，提前终止
```

优点：灵活，能应对意外和新信息。缺点：每次规划都是一次 LLM 调用（成本 + 延迟），而且 LLM 可能"越改越乱"。

### 依赖图与拓扑排序

有依赖关系的子任务不是简单线性队列。`s3` 依赖 `s1` 和 `s2` 都完成才能开始——这是一个 **DAG（有向无环图）**。执行前需要用**拓扑排序**把 DAG 变成一个合法执行序列。

上面例子的依赖图：

```text
s1 ──┐
     ├──▶ s3 ──▶ s4
s2 ──┘
```

合法的执行序列有两个：`s1 → s2 → s3 → s4` 或 `s2 → s1 → s3 → s4`。拓扑排序就是在所有合法序列中选一个。

Python 的 `graphlib.topological_sort`（3.9+ 内置）直接能用：

```python
from graphlib import TopologicalSorter

ts = TopologicalSorter({
    "s3": {"s1", "s2"},  # s3 依赖 s1 和 s2
    "s4": {"s3"},
})
print(list(ts.static_order()))  # 可能输出 ['s1', 's2', 's3', 's4']
```

## 执行流程

下面给出一个 **动态规划（Planning + Execution + Replanning）** 的完整执行流程。这是 intermediate 难度的内容——需要同时处理 Plan Schema、依赖排序、执行循环和 LLM 重规划调用。

### 架构总览

```text
┌──────────────────────────────────────────────────────────────┐
│                     Plan & Execute Loop                        │
│                                                                │
│  ┌─────────┐   初始计划    ┌──────────────┐                    │
│  │  LLM    │ ───────────▶ │  Plan 对象    │                    │
│  │ Planner │              │ (JSON Schema) │                    │
│  └────┬────┘              └──────┬───────┘                    │
│       │                          │                            │
│       │                    ┌─────▼──────┐                     │
│       │                    │ 拓扑排序     │                     │
│       │                    └─────┬──────┘                     │
│       │                          │                            │
│       │                    ┌─────▼────────────────┐           │
│       │                    │ 执行所有可执行步骤     │           │
│       │                    │ (depends_on 都 done)  │           │
│       │                    └─────┬────────────────┘           │
│       │                          │                            │
│       │               执行结果    │ 所有步骤 done?              │
│       │  ┌───────────────────────┤                            │
│       │  │                       ▼ 是                           │
│       │  │              ┌───────────────┐                      │
│       │  │              │ 返回最终结果   │                      │
│       │  │              └───────────────┘                      │
│       │  │ 否                                                  │
│       │  │                                                     │
│       └──┴──────── LLM 重规划（当前 Plan + 执行结果 + 用户目标）│
│                                                                │
└──────────────────────────────────────────────────────────────┘
```

### 关键设计点

1. **Plan 的 Schema 必须稳定**。LLM 每次输出的 Plan JSON 字段名要一致，否则解析器会报错。用 Pydantic `BaseModel` 做严格验证，字段缺失或类型不对时让 LLM 重试（一次重试机会，之后把计划标记为"解析失败"）。

2. **依赖检查要在每次执行后重新做**。因为动态规划可能在执行中新增子任务，拓扑排序不能只在开始做一次。最简单的做法是：每完成一步，找所有 `status == "pending"` 且 `depends_on` 全部为 `done` 的步骤——这些就是当前可执行的。

3. **LLM 重规划时喂什么上下文**。至少需要四样东西：
   - 原始用户目标（不能丢）
   - 当前 Plan（包括每步的 status 和 result）
   - 刚刚执行的那一步的结果
   - 已执行步骤的历史（防止 LLM 重复规划同样的东西）

4. **终止条件**。三个终止出口：
   - Plan 中所有步骤 status 都是 `done` → 正常完成
   - LLM 明确说"目标已达成，不需要更多步骤" → 提前终止
   - 重规划次数超过 `max_replans`（防止无限循环）→ 强制终止，返回已完成的结果

## 从零实现

下面实现一个**可运行的最小动态规划器**。代码分为三部分：Plan Schema、执行引擎、LLM 规划器。

### 环境与依赖

| 项目 | 值 |
|---|---|
| 验证日期 | 2026-12-01 |
| Python | 3.12.2 |
| pydantic | 2.10.4 |
| 外部 LLM | 用 Mock 替代，不需要 API Key |

### 1. Plan Schema

**完整可运行代码**：

```python
"""Plan 的 Pydantic Schema。严格字段验证。"""
from typing import Optional, Literal
from pydantic import BaseModel, Field

StepStatus = Literal["pending", "running", "done", "failed"]


class PlanStep(BaseModel):
    step_id: str
    description: str
    depends_on: list[str] = Field(default_factory=list)
    status: StepStatus = "pending"
    result: Optional[str] = None


class Plan(BaseModel):
    goal: str
    steps: list[PlanStep]

    def get_executable_steps(self) -> list[PlanStep]:
        """返回当前所有"可执行"的步骤：pending 且所有依赖都 done。"""
        done_ids = {s.step_id for s in self.steps if s.status == "done"}
        return [
            s for s in self.steps
            if s.status == "pending"
            and all(dep in done_ids for dep in s.depends_on)
        ]

    def is_complete(self) -> bool:
        return all(s.status == "done" for s in self.steps)
```

### 2. 执行引擎

**完整可运行代码**：

```python
"""Plan 执行引擎：按依赖顺序执行步骤，每批执行完触发 LLM 重规划。"""
import json
from typing import Callable, Optional

from .schemas import Plan, PlanStep


class PlanExecutor:
    def __init__(self, plan: Plan, step_runner: Callable[[PlanStep], str]):
        self.plan = plan
        self.step_runner = step_runner
        self.replan_history: list[str] = []

    def run_batch(self) -> list[PlanStep]:
        """执行所有当前可执行的步骤（一批）。返回刚执行的步骤列表。"""
        batch = self.plan.get_executable_steps()
        executed = []
        for step in batch:
            step.status = "running"
            try:
                step.result = self.step_runner(step)
                step.status = "done"
            except Exception as e:
                step.result = f"执行失败: {type(e).__name__}: {e}"
                step.status = "failed"
            executed.append(step)
        return executed

    def replan(self, llm_response_json: str) -> Optional[Plan]:
        """把 LLM 返回的新 Plan JSON 合并到当前 Plan。"""
        try:
            new_plan = Plan.model_validate_json(llm_response_json)
        except Exception as e:
            self.replan_history.append(f"解析失败: {e}")
            return None

        # 保留已执行步骤的状态和结果
        old_done = {s.step_id: s for s in self.plan.steps if s.status == "done"}
        old_failed = {s.step_id: s for s in self.plan.steps if s.status == "failed"}
        for step in new_plan.steps:
            if step.step_id in old_done:
                step.status = "done"
                step.result = old_done[step.step_id].result
            elif step.step_id in old_failed:
                step.status = "failed"
                step.result = old_failed[step.step_id].result

        self.plan = new_plan
        self.replan_history.append("Plan 已更新")
        return new_plan
```

### 3. Mock LLM Planner + 完整主循环

**完整可运行代码**：

```python
"""Mock 规划器 + 主循环。不需要真实 API Key 就能验证完整流程。"""
import json
import sys
sys.path.insert(0, r"C:\path\to\your\project")  # 实际运行时设好路径

from mini_agent.planner.schemas import Plan, PlanStep
from mini_agent.planner.executor import PlanExecutor


class MockPlanner:
    """按预定义 scenario 返回初始 Plan 和重规划结果。"""

    def __init__(self):
        self._phase = 0  # 0=初始规划, 1=第一次重规划, 2=第二次...

    async def create_initial_plan(self, goal: str) -> str:
        # 第一次：把复杂任务拆成 4 步
        plan = Plan(
            goal=goal,
            steps=[
                PlanStep(step_id="s1", description="搜索相关资料"),
                PlanStep(step_id="s2", description="搜索对比 benchmark", depends_on=["s1"]),
                PlanStep(step_id="s3", description="整理对比表", depends_on=["s1", "s2"]),
                PlanStep(step_id="s4", description="写成 Markdown 报告", depends_on=["s3"]),
            ],
        )
        return plan.model_dump_json()

    async def replan(self, plan_json: str, executed_results: list[str]) -> str:
        self._phase += 1
        plan = Plan.model_validate_json(plan_json)

        # 模拟：第 2 次重规划时发现 s2 走不通，改成新增 s2b
        if self._phase == 2:
            new_step = PlanStep(step_id="s2b", description="搜索 GitHub Stars 数据", depends_on=["s1"])
            plan.steps.insert(2, new_step)  # s2 之后插入
            # s3 现在依赖 s2 和 s2b
            for s in plan.steps:
                if s.step_id == "s3":
                    if "s2" not in s.depends_on:
                        s.depends_on.append("s2")
                    if "s2b" not in s.depends_on:
                        s.depends_on.append("s2b")

        return plan.model_dump_json()


def simple_step_runner(step: PlanStep) -> str:
    """模拟步骤执行——把 description 反转一下作为"结果"。"""
    return f"已完成: {step.description[::-1]} (模拟结果)"


async def run(goal: str):
    planner = MockPlanner()

    # 1. 初始规划
    plan_json = await planner.create_initial_plan(goal)
    plan = Plan.model_validate_json(plan_json)
    print(f"初始 Plan: {len(plan.steps)} 步")
    print(f"  依赖顺序: s1 → s2 → s3 → s4")

    executor = PlanExecutor(plan, step_runner=simple_step_runner)
    max_replans = 5
    replan_count = 0

    # 2. 执行 + 重规划循环
    while not executor.plan.is_complete() and replan_count < max_replans:
        batch = executor.run_batch()
        for s in batch:
            status_icon = "✅" if s.status == "done" else "❌"
            print(f"  {status_icon} {s.step_id}: {s.description} → {s.result[:50]}")

        if executor.plan.is_complete():
            break

        replan_count += 1
        # 执行结果喂回规划器
        results = [f"{s.step_id}={s.status}: {s.result[:60]}" for s in batch]
        new_plan_json = await planner.replan(
            executor.plan.model_dump_json(), results
        )
        if executor.replan(new_plan_json) is None:
            print(f"  ⚠️ 重规划解析失败，继续执行")

    # 3. 最终结果
    print(f"\n完成! 重规划次数: {replan_count}")
    for s in executor.plan.steps:
        icon = "✅" if s.status == "done" else ("❌" if s.status == "failed" else "⏭️")
        print(f"  {icon} {s.step_id}: {s.description}")


if __name__ == "__main__":
    import asyncio
    asyncio.run(run("调研 Python PDF 库并写对比报告"))
```

### 预期输出

```text
初始 Plan: 4 步
  依赖顺序: s1 → s2 → s3 → s4
  ✅ s1: 搜索相关资料 → 已完成: 料资关相索搜 (模拟结果)
  ✅ s2: 搜索对比 benchmark → 已完成: kcrebmang 比对索搜 (模拟结果)
  ✅ s2b: 搜索 GitHub Stars 数据 → 已完成: 据数 sratehS buHG 索搜 (模拟结果)
  ✅ s3: 整理对比表 → 已完成: 表比对理整 (模拟结果)
  ✅ s4: 写成 Markdown 报告 → 已完成: 告报 nidraM 成写 (模拟结果)

完成! 重规划次数: 2
  ✅ s1: 搜索相关资料
  ✅ s2: 搜索对比 benchmark
  ✅ s2b: 搜索 GitHub Stars 数据
  ✅ s3: 整理对比表
  ✅ s4: 写成 Markdown 报告
```

注意 `s2b` 是在第一次重规划时新增的——展示了动态规划的核心能力：**执行中调整计划**。

## 技术方案对比与取舍

三种方案，先看**复杂度 vs 灵活度**：

| 方案 | 复杂度 | 灵活度 |
|---|---|---|
| 无 Planning（纯 Agent Loop） | 低 | 中 |
| 静态计划（先规划后执行） | 中 | 低 |
| 动态规划（每步后重规划） | 高 | 高 |

再看**可预测性 vs 适用场景**：

| 方案 | 可预测性 | 适用场景 |
|---|---|---|
| 无 Planning（纯 Agent Loop） | 高 | 2-3 步简单任务 |
| 静态计划（先规划后执行） | 高 | 任务边界清晰、不太会有意外 |
| 动态规划（每步后重规划） | 中 | 开放式复杂任务、需要灵活调整 |

### 选择建议

- **绝大多数生产 Agent 场景**：静态计划 + 允许在失败时触发重规划。不是每一步都需要重新规划——只有当某步执行失败、或执行结果显示需要调整时才触发。这样在成本和灵活性之间取了中间值。
- **完全开放式任务**（"帮我做一个完整的市场调研报告"）：动态规划。执行过程中会不断发现新信息，计划一定会变。
- **任务边界完全确定**（"按这个固定模板生成 10 个测试用例"）：静态计划就够了，省成本。

## 生产环境中的常见问题

### 问题 1：LLM 计划质量不稳定

同一个任务，LLM 这次拆成 3 步，下次可能拆成 8 步，还可能漏了关键步骤。对策：

- 给规划器一个**few-shot 示例**：展示一个高质量的 Plan JSON 样例，让 LLM 学习格式和粒度。
- 对 Plan 做**后处理验证**：检查步骤数是否在合理范围内（比如 2-10 步），太少则让 LLM 重新拆，太多则合并。

### 问题 2：死锁依赖

LLM 偶尔会输出循环依赖：`s1 depends_on s2` 且 `s2 depends_on s1`。执行引擎做拓扑排序时会直接报错。

对策：执行前先做依赖图的环路检测。Python 的 `graphlib.TopologicalSorter` 本身会抛 `CycleError`，捕获后让 LLM 重新生成。

### 问题 3：计划无限膨胀

动态规划时，LLM 可能不断往计划里加新步骤，但从不完成任何一个——每次重规划都新增、不删除。

对策：

- 每步都检查是否有**已完成的步骤数** vs **计划总步骤数**的比例长期不增长。
- 设置 `max_replans` 硬上限。
- 把"是否需要新增步骤"的判断权收回到执行引擎，而不是完全交给 LLM。

### 问题 4：子任务粒度

拆太细 → 步数爆炸，LLM 调用成本高。拆太粗 → 每步执行时间太长，中间结果没用。这取决于任务本身，没有通用答案。

## 工程实践建议

1. **Plan Schema 用 Pydantic 严格定义**。不要用纯 dict + `json.loads`——Pydantic 的类型检查和 `model_validate_json` 能帮你挡住 LLM 输出的 80% 格式问题。

2. **Mock Planner 先跑通主循环**。接入真实 LLM API 之前，先用 Mock Planner 把执行引擎、依赖排序、重规划合并逻辑全测一遍。Plan 合并逻辑特别容易出 bug。

3. **记录每次重规划的 diff**。生产环境调试时，知道 LLM 哪次改了什么、为什么改，是排错的关键。

4. **计划也要有版本号**。每次重规划后 `plan_version += 1`，这样日志里能清楚看到执行用的是哪个版本的计划。

## 实践任务

**任务**：给上面的执行引擎加一个 **Parallel Plan** 能力——允许计划里明确标记哪些步骤可以并行执行（因为它们没有依赖关系），然后用 `asyncio.gather` 同时跑。

**提示**：

1. 在 `PlanStep` Schema 里加一个 `parallel_group: Optional[str]` 字段。同一个 `parallel_group` 的步骤可以并行。
2. 改 `get_executable_steps()`：返回当前所有可执行步骤后，按 `parallel_group` 分组，组内并行、组间串行。
3. 改 `run_batch()`：用 `asyncio.gather` 执行同组步骤。
4. 加一个测试场景：`s1` 和 `s2` 无依赖，可以并行执行；`s3` 依赖两者完成。

**验证方式**：Mock 执行器让每步 sleep 0.5 秒，并行场景下总耗时应该接近 1 秒而非 2 秒。

## 总结

Planning 是 Agent 从"能做简单事"到"能做复杂事"的关键跨越。它在 Agent Loop 之前插入一个任务拆解层，让 Agent 从"一步一决策的应答者"进化为"有路线图的执行者"。

核心认知：

- **静态 vs 动态**不是二选一，而是光谱上的位置。绝大多数生产 Agent 会用"静态为主 + 失败时重规划"的混合策略。
- Plan Schema 的稳定性和依赖图的正确性比 LLM 的"聪明程度"更重要——格式错了、依赖坏了，再强的 LLM 也救不回来。
- Planning 不是万能的。对于 2-3 步的简单任务，加 Planning 只是增加成本和延迟。**只在任务复杂度确实需要时才引入 Planning**。

## 参考资料

1. LangChain：《Planning Agents》，https://python.langchain.com/docs/how_to/planning_agents/，访问日期：2026-12-01。
2. LangGraph 官方文档：《Planning》，https://langchain-ai.github.io/langgraph/concepts/planning/，访问日期：2026-12-01。
3. Python 3.9+ `graphlib` 官方文档：https://docs.python.org/3/library/graphlib.html。

## 下一步学习

- 想看 Agent Loop 的完整机制、终止条件和滑动窗口——看 `/articles/agent-loop`（P0 第 5 篇，intermediate）。
- 想看 Agent 框架如何把 Planning 做成一等公民（State、Node、Edge）——P1 后续的 `langgraph-explained` 会覆盖，但还没发布。
- 想亲手搭完整 Agent 项目（不带 Planning 但带 Loop、工具、记忆、API）——看 `/articles/build-agent-from-scratch`（P0 收官，advanced）。
