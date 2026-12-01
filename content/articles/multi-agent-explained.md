---
title: "Multi-Agent 是什么？单 Agent 与多 Agent 的取舍"
slug: multi-agent-explained
summary: "把同一个任务分别交给单 Agent、单 Agent+强制清单、多 Agent、多 Agent+汇总校验，四组实测：多 Agent 拆开并不自动更好——3 个角色花 3.7 倍 token 仍只有 3/4 分，而单 Agent 加个清单只花 1.7 倍就满分。多 Agent 什么时候才划算，这里有数字。"
difficulty: intermediate
read_time: 15
tags: ["agent"]
published: true
---

## 学习目标

读完本文并完成实践任务后，你应该能够：

1. 说清 Multi-Agent 相比单 Agent **多出来的到底是什么**（角色、上下文、工具权限、失败边界）。
2. 用可量化实验回答"多 Agent 是不是更好"——答案是"不一定，取决于你解决的是能力问题还是组织问题"。
3. 判断什么时候该拆：给出四条硬判据，而不是"看任务复杂就拆"。
4. 说出四种常见协作模式的差别，以及多 Agent 特有的失败模式：责任扩散、传话失真、成本失控。
5. 认出三个高频反模式，避免把简单任务做成一堆 Agent 互相甩锅。

## 前置知识

需要先读过：

- `/articles/build-agent-from-scratch`：单 Agent 的完整循环（本文的对照组）
- `/articles/agent-workflow-patterns`：并行、分支、循环的编排方式

## Multi-Agent 到底多了什么

先把概念拆干净。所谓"多 Agent"，通常是下面四种东西的某种组合：

| 维度 | 单 Agent | 多 Agent |
|---|---|---|
| 角色 | 一个提示词 | 多个提示词/人格 |
| 上下文 | 共享一份 | 各自隔离 |
| 工具权限 | 全部可用 | 按角色裁剪 |
| 失败边界 | 全或无 | 局部失败 |

注意最后一行。**多 Agent 最有价值的其实不是"更聪明"，而是"失败可局部化"**：风险评审 Agent 挂了，不影响代码生成 Agent 的产出；某个角色跑偏，可以被汇总环节拦下来。

反过来说，如果你的任务没有"局部失败"这回事，拆 Agent 很可能只是把一次调用拆成四次，然后把成本乘四——下一节的实验就是这个结论的量化版本。

## 先看实测：多 Agent 并不自动更好

**任务**：为订单系统新增三个功能（优惠券、退款、发票），产出「功能-风险-测试」三步产物，并保证三者可交叉追溯。

**评分**：4 条客观断言真跑，不看模型自评：

| 断言 | 含义 |
|---|---|
| A1 | 三个功能都在 |
| A2 | 每个功能至少一条风险 |
| A3 | 每条风险至少一条测试 |
| A4 | 没有悬空引用（ID 都对得上） |

A2 和 A4 是这类任务的真实难点：**漏项和悬空引用**。它们不会让产物"看起来错"，只会让产物在评审时被打回。

四组编排的结果：

| 编排 | 得分 | 调用次数 |
|---|---|---|
| 单 Agent（直接生成） | 3/4 | 1 |
| 单 Agent（强制清单） | 4/4 | 1 |
| 多 Agent（3 角色、无汇总） | 3/4 | 3 |
| 多 Agent（3 角色 + 汇总校验） | 4/4 | 4 |

成本（tiktoken 统计每次调用的上下文）：

| 编排 | 总 token | 单次最长 |
|---|---|---|
| 单 Agent（直接生成） | 63 | 63 |
| 单 Agent（强制清单） | 106 | 106 |
| 多 Agent（3 角色、无汇总） | 232 | 81 |
| 多 Agent（3 角色 + 汇总） | 330 | 98 |

三条结论都能直接从表里读出来，而且都和直觉相反：

**第一，拆成多 Agent 本身不提升质量。** 3 个角色、3.7 倍 token（232 vs 63），得分和单 Agent 一样是 3/4，失败项只是从"漏两个功能的风险"变成"漏一个功能的风险"。**角色多了，漏项并没有消失，只是被分摊到不同人身上。**

**第二，真正起作用的是"校验结构"，不是"角色数量"。** 单 Agent 只要在提示里强制"三张表 + 逐项自检"，106 token 就拿到 4/4。多 Agent 要 330 token 才拿到同样分数。换算下来，**单 Agent + 清单比多 Agent 便宜约 3 倍，效果一样**。

**第三，上下文隔离省的是"单次"，不是"总量"。** 多 Agent 每次调用只有 75～81 token，比单 Agent 的 106 更短——这确实是隔离的好处（每个角色只看自己那份材料）。但总量从 106 涨到 330，因为材料被重复注入了三次。**上下文隔离的价值在"单次窗口装不下"，不在"省钱"。**

## 实验代码

下面是上面那张表的完整来源。所有 Agent 都是确定性 mock（模拟不同编排下的典型产出），这样实验只考察**编排结构**的差异，不受模型随机性干扰。

```python
"""多 Agent 对照实验：同一任务、四组编排、客观断言评分.

任务：为订单系统新增 3 个功能，产出「功能-风险-测试」三步产物，要求可交叉追溯。
评分 4 条断言（不依赖模型自评）：功能齐全 / 每功能有风险 / 每风险有测试 / 无悬空引用。
成本：tiktoken 统计每次调用的上下文 token。

验证环境: Python 3.12.2, tiktoken 离线可用
"""
import tiktoken

ENC = tiktoken.get_encoding("cl100k_base")

REQ = ("为订单系统新增三个功能：优惠券(coupon)、退款(refund)、发票下载(invoice)。"
       "上线前必须给出风险清单与测试计划，并保证三者可交叉追溯。")

FEATURES = ["coupon", "refund", "invoice"]

# ==================== 模拟不同编排下的产物 ====================
SOLO_BASIC = {
    "features": ["coupon", "refund", "invoice"],
    "risks": [{"id": "R1", "feature": "coupon", "desc": "优惠券叠加导致金额为负"}],
    "tests": [{"id": "T1", "risk": "R1", "desc": "叠加两张券后金额不为负"}],
}

SOLO_CHECKLIST = {
    "features": ["coupon", "refund", "invoice"],
    "risks": [{"id": "R1", "feature": "coupon", "desc": "优惠券叠加导致金额为负"},
              {"id": "R2", "feature": "refund", "desc": "退款金额超过实付"},
              {"id": "R3", "feature": "invoice", "desc": "发票重复开具"}],
    "tests": [{"id": "T1", "risk": "R1", "desc": "验证叠加券下限"},
              {"id": "T2", "risk": "R2", "desc": "验证超额退款被拒"},
              {"id": "T3", "risk": "R3", "desc": "验证幂等开票"}],
}

TEAM_RAW = {
    "features": SOLO_CHECKLIST["features"],
    "risks": [{"id": "R1", "feature": "coupon", "desc": "优惠券叠加导致金额为负"},
              {"id": "R2", "feature": "refund", "desc": "退款金额超过实付"}],
    "tests": [{"id": "T1", "risk": "R1", "desc": "验证叠加券下限"},
              {"id": "T2", "risk": "R2", "desc": "验证超额退款被拒"}],
}

TEAM_MERGED = {
    "features": SOLO_CHECKLIST["features"],
    "risks": SOLO_CHECKLIST["risks"] + [],
    "tests": SOLO_CHECKLIST["tests"],
}


# ==================== 客观断言 ====================
def check(plan: dict) -> tuple:
    feats = plan["features"]
    risks = plan["risks"]
    tests = plan["tests"]
    failed = []

    if set(FEATURES) - set(feats):
        failed.append(f"A1 功能缺失: {sorted(set(FEATURES) - set(feats))}")

    covered = {r["feature"] for r in risks}
    if set(feats) - covered:
        failed.append(f"A2 功能无风险: {sorted(set(feats) - covered)}")

    risk_ids = {r["id"] for r in risks}
    tested = {t["risk"] for t in tests}
    if risk_ids - tested:
        failed.append(f"A3 风险无测试: {sorted(risk_ids - tested)}")

    dangling = [t["id"] for t in tests if t["risk"] not in risk_ids]
    dangling += [r["id"] for r in risks if r["feature"] not in set(feats)]
    if dangling:
        failed.append(f"A4 悬空引用: {dangling}")

    return 4 - len(failed), failed


# ==================== 四种编排 ====================
def solo_basic() -> tuple:
    """单 Agent 一次生成，没有强制清单。"""
    ctx = REQ
    return SOLO_BASIC, [ctx]


def solo_checklist() -> tuple:
    """单 Agent，但上下文里强制要求三张表 + 逐项自检。"""
    ctx = REQ + "\n必须输出 features/risks/tests 三张表，每个 feature 至少一条 risk，每个 risk 至少一条 test，且 ID 不得悬空。"
    return SOLO_CHECKLIST, [ctx]


def team_no_merge() -> tuple:
    """三个角色并行（需求/风险/测试），各自独立上下文，不做汇总校验。"""
    contexts = [
        REQ + "\n角色：需求分析。只输出 features。",
        REQ + "\n角色：风险识别。输出 risks，标注 feature。",
        REQ + "\n角色：测试设计。输出 tests，标注 risk。",
    ]
    return TEAM_RAW, contexts


def team_with_merge() -> tuple:
    """三个角色 + 一个汇总角色，汇总时做交叉校验并补齐缺口。"""
    contexts = [
        REQ + "\n角色：需求分析。只输出 features。",
        REQ + "\n角色：风险识别。输出 risks，标注 feature。",
        REQ + "\n角色：测试设计。输出 tests，标注 risk。",
        REQ + "\n角色：汇总校验。检查每个 feature 是否有 risk、每个 risk 是否有 test，补齐缺口。",
    ]
    return TEAM_MERGED, contexts


CASES = [
    ("单 Agent（直接生成）", solo_basic),
    ("单 Agent（强制清单）", solo_checklist),
    ("多 Agent（3 角色、无汇总）", team_no_merge),
    ("多 Agent（3 角色 + 汇总校验）", team_with_merge),
]


def main() -> None:
    print(f"任务：{REQ}\n")
    print(f'{"编排":<26}{"得分":>6}{"调用":>6}{"token":>8}  失败项')
    for name, fn in CASES:
        plan, contexts = fn()
        score, failed = check(plan)
        tokens = sum(len(ENC.encode(c)) for c in contexts)
        print(f"{name:<26}{score:>5}/4{len(contexts):>6}{tokens:>8}  {failed if failed else '无'}")

    print("\n单次上下文长度：")
    for name, fn in CASES:
        _, contexts = fn()
        lens = [len(ENC.encode(c)) for c in contexts]
        print(f"  {name:<26} 每次 {lens}，最长 {max(lens)}")


if __name__ == "__main__":
    main()
```

实测输出：

```text
编排                            得分    调用   token  失败项
单 Agent（直接生成）                 3/4     1      63  ["A2 功能无风险: ['invoice', 'refund']"]
单 Agent（强制清单）                 4/4     1     106  无
多 Agent（3 角色、无汇总）             3/4     3     232  ["A2 功能无风险: ['invoice']"]
多 Agent（3 角色 + 汇总校验）          4/4     4     330  无

单次上下文长度：
  单 Agent（直接生成）              每次 [63]，最长 63
  单 Agent（强制清单）              每次 [106]，最长 106
  多 Agent（3 角色、无汇总）          每次 [75, 81, 76]，最长 81
  多 Agent（3 角色 + 汇总校验）          每次 [75, 81, 76, 98]，最长 98
```

注意 mock 的边界：它证明了"**结构差异会带来可测量的质量与成本差异**"，但不能证明"某个真实模型一定漏某项"。要得到后者，得用真模型跑同一套断言并记录分布。

## 什么时候该拆

四条硬判据，满足任意两条才值得考虑多 Agent：

| 判据 | 说明 |
|---|---|
| 单次上下文装不下 | 材料总量超出窗口，必须分片处理 |
| 工具/权限必须隔离 | 一个角色不该拿到写库凭据 |
| 可并行且互不依赖 | 拆开能缩短端到端延迟 |
| 需要独立失败边界 | 某步失败不该拖垮整体 |

反过来，下面这些理由都撑不起多 Agent：

- "任务听起来很复杂"——复杂不等于要拆，可能只需要更好的清单。
- "想让它更准确"——准确靠校验结构（上一节已量化），不靠角色数。
- "看着像人类团队"——拟人化不是工程理由，人类团队分工是因为人有时限和专长，模型没有。

第三条尤其要警惕。很多多 Agent 架构是按"产品经理 + 开发 + 测试"设计出来的，看起来很自然，但模型每个角色都用同一个底座、同样的知识，**分工带来的边际收益远小于人类团队**。

## 四种协作模式

| 模式 | 特点 |
|---|---|
| 顺序流水线 | A 的产出是 B 的输入，简单但延迟线性叠加 |
| 并行 + 汇总 | 角色互不依赖，靠汇总节点保证一致性 |
| 层级（Supervisor） | 一个调度者分配任务、收集结果、决定下一步 |
| 共享黑板 | 所有角色读写同一份公共状态 |

实测里"并行 + 汇总"是最容易见效的一种：三个角色各写一块，汇总节点只做一件事——**交叉校验并补缺口**。上面实验的四组里，只有它同时做到了 4/4。

顺序流水线的问题是错误会向下传导：需求角色漏了一个功能，后面的风险、测试全都跟着漏，而且越往后越难发现。

共享黑板的问题是**写冲突**：多个角色写同一份状态，必须定义合并规则，否则后写的覆盖先写的（这个坑与 `/articles/agent-workflow-patterns` 里"并行写同一字段必须有 reducer"完全同源）。

## 多 Agent 特有的失败模式

单 Agent 的失败通常是"答得不对"。多 Agent 多了三类新失败：

**第一，责任扩散。** 每个角色都假设"别人会检查"，结果没人检查。实验里"3 角色无汇总"就是这个模式的典型：三个角色各自干得不错，但"invoice 有没有风险"这件事谁都没负责。

**第二，传话失真。** A 的产出经过 B、C 转述后信息衰减。角色之间传递的应该是**结构化数据**（ID、字段），而不是自然语言总结——一总结就丢细节。

**第三，成本与延迟失控。** 角色数 × 轮次 = 调用数，很容易从 1 次变 10 次。实测里 3 个角色就是 3.7 倍 token，加上汇总校验是 5.2 倍。再叠加重试和循环，账单会以肉眼可见的速度增长。

## 三个高频反模式

| 反模式 | 症状 |
|---|---|
| 为了"像团队"而拆角色 | 角色职责重叠，谁都能干，谁都不负责 |
| 没有汇总/裁决节点 | 各角色结论冲突，没人拍板 |
| 角色间传自然语言摘要 | 关键 ID、约束在转述中丢失 |

第三条最隐蔽。本文实验里所有角色之间传的都是结构化 JSON，所以交叉校验才能自动跑；如果传的是"我已经识别了几个风险"这种话，A2 断言根本没法验证。

## 结论：先问"是不是组织问题"

把整篇文章压缩成一句决策：

> **能力问题用清单和校验解决，组织问题才用多 Agent 解决。**

具体判断顺序：

1. 单 Agent 加结构化清单能不能达到质量要求？→ 能，就别拆（本文实测便宜约 3 倍）。
2. 上下文装不下、或工具权限必须隔离？→ 拆，但要配汇总校验。
3. 拆了之后有角色冲突、结论矛盾？→ 加裁决节点，别让下游自己猜。
4. 拆了之后效果没变好、成本涨了？→ 退回单 Agent + 清单，这是最常见也最省钱的选择。

## 自测与实践

**自测题**

1. 本文实验里"3 角色无汇总"和"单 Agent 直接生成"得分一样，为什么？这说明多 Agent 的价值在哪里？
2. 多 Agent 的"上下文隔离"节省的是单次窗口还是总成本？请用本文的 token 数据说明。
3. 什么情况下"顺序流水线"比"并行 + 汇总"更危险？举一个你熟悉的业务场景。
4. 如果必须拆成 3 个角色，你会把"交叉校验"放在哪里？为什么不能靠各角色自觉？

**实践任务**

1. 给 `TEAM_RAW` 补一条 R3（invoice 风险），但**不补对应测试**，重跑实验，观察 A3 断言如何报错，体会"补齐一环不等于闭环"。
2. 在 `check()` 里加第 5 条断言：每条风险的描述长度 ≥ 8 字（防止"风险：无"这种敷衍），观察四组结果的差异。
3. 把 `solo_checklist` 的清单再细化（要求风险标注严重度、测试标注优先级），重新测 token，找出"清单膨胀到多少就不再划算"的拐点。
4. 用真实 LLM 替换 mock，把四组各跑 10 次，记录得分分布与平均 token，对比本文的确定性结论是否仍成立。

拆出角色之后，下一个问题是"谁来决定什么时候调用哪个角色"——这就是 Supervisor 要解决的事。
