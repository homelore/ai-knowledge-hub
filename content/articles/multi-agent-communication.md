---
title: "多 Agent 通信：消息、共享状态与冲突裁决"
slug: multi-agent-communication
summary: "多 Agent 最常见的塌方点不在模型能力，而在传话。实测：把上游结论转成自然语言摘要只花 41 token（省 63%），却让下游从 4/4 掉到 1/4——三个数值全错、两个边界丢失、ID 全丢。附三种传递方式对比和冲突裁决的实测结果。"
difficulty: advanced
read_time: 16
tags: ["agent"]
published: true
---

## 学习目标

读完本文并完成实践任务后，你应该能够：

1. 说清多 Agent 通信的三种形态：**消息传递、共享状态（黑板）、事件广播**，以及各自代价。
2. 用可量化实验回答"该传自然语言还是结构化数据"——本文实测：省 63% token，信息完整度从 4/4 掉到 1/4。
3. 定义一份最小可用的**消息契约**，让下游能对齐、能校验、能追溯。
4. 实现三种冲突裁决策略，并知道"最后写入者胜"为什么会静默丢数据。
5. 认出四个通信特有的失败模式：传话失真、丢更新、广播风暴、回音室。

## 前置知识

需要先读过：

- `/articles/multi-agent-explained`：拆不拆角色的判据
- `/articles/supervisor-agent`：中央调度下 Worker 的职责边界
- `/articles/agent-memory`：上下文、记忆与状态的区别

## 通信不是聊天，是接口契约

很多人第一次搭多 Agent，会把 Agent 之间的交互写成这样：

```text
A: 我分析完了，发现退款的限制大概是两千元以内。
B: 收到，我按两千来排计划。
```

看起来很像人类协作，工程上却是个陷阱。因为 B 拿到的不是数据，是**A 的一段叙述**，里面：

- 数值被四舍五入了（"大概两千"）
- 边界条件被省略了（含不含等号？）
- 引用关系丢了（哪条需求推出的这个限制？）
- 无法校验（B 没有任何办法验证 A 说的是否准确）

一旦这条链路变长（A → B → C → D），每一次转述都会掉一点精度，最后产物看起来完整、实际处处偏差。这类故障不会报错，只会让结果"不太对"。

所以第一条原则：**Agent 之间传结构化数据，不传自然语言总结。** 自然语言只用于最终对用户的输出，或者用于人看日志。

## 三种传递形态

| 形态 | 特点 | 典型代价 |
|---|---|---|
| 消息传递 | A 显式发给 B，内容自包含 | 每条消息都要序列化，容易重复注入 |
| 共享状态（黑板） | 大家读写同一份状态 | 传递零成本，但要解决并发写 |
| 事件广播 | 发布-订阅，多个消费者 | 消息数随订阅者增长 |

三者的差别不是"先进程度"，而是**耦合方向**：

- 消息传递是**点对点耦合**：A 必须知道发给谁。改拓扑要改代码。
- 黑板是**数据耦合**：大家只认字段名，不认人。加一个 Worker 不用改别人。
- 广播是**时间解耦**：发送方不关心谁在听，但也没法知道谁处理失败了。

实际的 Supervisor 架构通常是混用：Supervisor 与 Worker 之间用消息（明确派发），Worker 之间通过黑板共享中间产物（避免互相点名）。

## 实测：省 token 的代价

**任务**：上游 Worker A 产出 3 条带精确数值与边界条件的约束，下游 Worker B 需要据此排计划。

上游真相：

| 约束 | 精确值 | 边界 |
|---|---|---|
| C1 max_refund | 1980 元 | 含等号 |
| C2 timeout | 2.5 秒 | 不含等号 |
| C3 retry | 3 次 | 仅网络错误 |

三种传递方式的实测结果：

| 传递方式 | 得分 | token |
|---|---|---|
| 自然语言摘要 | 1/4 | 41 |
| 结构化 JSON | 4/4 | 110 |
| 共享黑板（直接读） | 4/4 | 0 |

自然语言那一行是灾难性的，失败项原文：

```text
B2 数值不精确: [('max_refund', 2000, 1980), ('timeout', 2.0, 2.5), ('retry', 2, 3)]
B3 边界丢失: ['timeout', 'retry']
B4 引用不可追溯: 收到 []
```

逐条看：

- **三个数值全错。** "大概两千"变成 2000（差 20 元），"两秒多"变成 2.0（差 0.5 秒，超时判定直接反了），"重试几次"变成 2 次。
- **两个边界条件丢失。** `timeout` 到底含不含等号、"仅网络错误"还是"任意错误"，这些是最容易出线上事故的地方，恰恰最先被摘要吃掉。
- **ID 全部丢失。** B 无法追溯某条约束来自哪条需求，评审时说不清依据。

而它省了多少？41 vs 110，**省了 63% 的 token，换来 3/4 的信息损失**。

这笔交易在什么情况下划算？只有一种：下游不需要精确值。比如"帮我写个概述"这类任务。一旦下游要**做判断或做计算**，精度就是硬要求——省下的 token 会在返工、评审打回、线上事故里加倍还回来。

黑板那一行 token 为 0，是因为下游直接读同一份对象，没有序列化开销。但它的代价不在 token 上，在**并发写**上——下一节就是。

## 实验代码

```python
"""多 Agent 通信保真度实验：同一份上游结论，三种传递方式，客观断言评分.

上游 Worker A 产出 3 条带精确数值与 ID 的约束。
下游 Worker B 只能基于"收到的内容"排计划，读不到的字段会用默认值（模拟 LLM 猜）。
评分 4 条断言：约束齐全 / 数值精确 / 边界保留 / 引用可追溯。
验证环境: Python 3.12.2, tiktoken 离线可用
"""
import copy
import json

import tiktoken

ENC = tiktoken.get_encoding("cl100k_base")

# ==================== 上游产出（真相）====================
CONSTRAINTS = [
    {"id": "C1", "field": "max_refund", "value": 1980, "unit": "元", "boundary": "含等号"},
    {"id": "C2", "field": "timeout", "value": 2.5, "unit": "秒", "boundary": "不含等号"},
    {"id": "C3", "field": "retry", "value": 3, "unit": "次", "boundary": "仅网络错误"},
]

# 模拟 LLM 写的自然语言摘要（真实场景里就是这么丢细节的）
NL_SUMMARY = ("退款上限大概两千元以内，超时两秒多，失败可以重试几次，"
              "具体边界按惯例处理即可。")


def to_structured() -> str:
    return json.dumps({"constraints": CONSTRAINTS}, ensure_ascii=False)


# ==================== 下游：从收到的内容还原参数 ====================
DEFAULTS = {"max_refund": 1000, "timeout": 3.0, "retry": 1}
BOUNDARY_DEFAULT = "含等号"          # 猜的边界，多数情况下猜错


def parse_structured(payload: str) -> tuple:
    data = json.loads(payload)
    return {c["field"]: c["value"] for c in data["constraints"]}, \
           {c["field"]: c["boundary"] for c in data["constraints"]}, \
           [c["id"] for c in data["constraints"]]


def parse_natural(payload: str) -> tuple:
    """自然语言里能捞到的只有模糊量级，精确值与 ID 全部丢失。"""
    values = dict(DEFAULTS)
    if "两千" in payload:
        values["max_refund"] = 2000          # 猜的整千
    if "两秒" in payload:
        values["timeout"] = 2.0              # 丢了 0.5
    if "重试几次" in payload:
        values["retry"] = 2                  # 猜的
    return values, {c["field"]: BOUNDARY_DEFAULT for c in CONSTRAINTS}, []


# ==================== 客观断言 ====================
def grade(values: dict, boundaries: dict, cited_ids: list) -> tuple:
    truth = {c["field"]: c for c in CONSTRAINTS}
    failed = []

    if set(truth) - set(values):
        failed.append(f"B1 约束缺失: {sorted(set(truth) - set(values))}")

    wrong = [f for f, c in truth.items() if values.get(f) != c["value"]]
    if wrong:
        failed.append(f"B2 数值不精确: {[(f, values.get(f), truth[f]['value']) for f in wrong]}")

    bad_bd = [f for f, c in truth.items() if boundaries.get(f) != c["boundary"]]
    if bad_bd:
        failed.append(f"B3 边界丢失: {bad_bd}")

    if set(cited_ids) != {c["id"] for c in CONSTRAINTS}:
        failed.append(f"B4 引用不可追溯: 收到 {cited_ids}")

    return 4 - len(failed), failed


def report(name: str, payload_len: int, result: tuple) -> None:
    score, failed = result
    print(f"{name:<24}{score:>5}/4{payload_len:>8}  {failed if failed else '无'}")


# ==================== 冲突裁决 ====================
def conflict_demo() -> None:
    print("\n=== 冲突裁决：两个 Worker 基于同一快照写同一字段 ===")
    proposals = [("A", 1980), ("B", 1500)]      # 两者都读到旧值再各自计算

    def last_write_wins() -> tuple:
        """没有版本号：后写覆盖先写，先写的更新静默丢失。"""
        board, lost = {"max_refund": 0, "version": 0}, 0
        written = 0
        for _, val in proposals:
            written += 1
            if written > 1:
                lost += 1
            board["max_refund"] = val
        return board["max_refund"], lost, 0

    def optimistic() -> tuple:
        """写入前校验版本号：冲突能被发现，但需要重读重算。"""
        board = {"max_refund": 0, "version": 0}
        snapshot = board["version"]          # 两个 Worker 都读到 0
        conflicts = 0
        for writer, val in proposals:
            if snapshot != board["version"]:
                conflicts += 1               # 检测到冲突，本次写入放弃
                continue
            board["max_refund"] = val
            board["version"] += 1
        return board["max_refund"], 0, conflicts

    def arbitration() -> tuple:
        """显式规则：金额上限取更保守（更小）的值，由仲裁者写一次。"""
        best = min(proposals, key=lambda p: (p[1], p[0]))
        return best[1], 0, 1

    print(f"  {'策略':<14}{'最终值':>8}{'丢失更新':>10}{'冲突发现':>10}")
    for name, fn in (("最后写入者胜", last_write_wins),
                     ("乐观锁（版本号）", optimistic),
                     ("仲裁者（显式规则）", arbitration)):
        val, lost, conflicts = fn()
        print(f"  {name:<14}{val:>8}{lost:>10}{conflicts:>10}")


def main() -> None:
    print("上游真相：")
    for c in CONSTRAINTS:
        print(f"  {c['id']} {c['field']}={c['value']}{c['unit']} 边界={c['boundary']}")
    print(f"\n{'传递方式':<24}{'得分':>6}{'token':>8}  失败项")

    nl = NL_SUMMARY
    report("自然语言摘要", len(ENC.encode(nl)), grade(*parse_natural(nl)))

    sj = to_structured()
    report("结构化 JSON", len(ENC.encode(sj)), grade(*parse_structured(sj)))

    # 黑板：不传内容，下游直接读同一份对象（开销为 0，但共享可变状态）
    board = copy.deepcopy(CONSTRAINTS)
    report("共享黑板（直接读）", 0,
           grade({c["field"]: c["value"] for c in board},
                 {c["field"]: c["boundary"] for c in board},
                 [c["id"] for c in board]))

    conflict_demo()


if __name__ == "__main__":
    main()
```

实测输出：

```text
上游真相：
  C1 max_refund=1980元 边界=含等号
  C2 timeout=2.5秒 边界=不含等号
  C3 retry=3次 边界=仅网络错误

传递方式                        得分   token  失败项
自然语言摘要                      1/4      41  [...]
结构化 JSON                    4/4     110  无
共享黑板（直接读）                   4/4       0  无

=== 冲突裁决：两个 Worker 基于同一快照写同一字段 ===
  策略                 最终值      丢失更新      冲突发现
  最后写入者胜            1500         1         0
  乐观锁（版本号）          1980         0         1
  仲裁者（显式规则）         1500         0         1
```

## 消息契约怎么定

要让"传结构化数据"落地，得先定义契约。一份最小可用的消息长这样：

```json
{
  "id": "C1",
  "field": "max_refund",
  "value": 1980,
  "unit": "元",
  "boundary": "含等号",
  "source": "REQ-17",
  "version": 3
}
```

六个字段各有不可替代的作用：

| 字段 | 缺了会怎样 |
|---|---|
| id / source | 评审说不清依据，无法追溯 |
| unit | 元/分/秒/毫秒混用，静默错 100 倍 |
| boundary | 边界条件靠猜，事故高发 |
| version | 并发写时无法检测冲突 |

`unit` 这一条尤其容易被忽视。上游说 1980（分），下游当 1980（元），产物看起来合理、金额差 100 倍——这类错误不会抛异常，只会被用户发现。

还有一个实践建议：**契约里不要有"自由文本"字段。** 一旦有 `note`、`comment`、`desc` 这类字段，模型就会把关键信息往里塞，然后下游解析不了。要么把信息结构化，要么明确标注该字段仅供人阅读、不参与判断。

## 冲突裁决的三种策略

黑板模式的真正难点不是"怎么共享"，而是"两个 Worker 同时写一个字段怎么办"。实测三策略：

**最后写入者胜（LWW）**：最终值 1500，**静默丢失 1 次更新**，冲突发现 0 次。

A 算出 1980，B 算出 1500，两人都基于旧快照。B 后写，覆盖了 A。整个过程没有任何报错，A 的结论就消失了。这在多 Agent 里特别常见：两个角色都"独立算了一遍"，你以为得到交叉验证，实际只是后者覆盖了前者。

**乐观锁（版本号）**：最终值 1980，丢失 0 次，冲突发现 1 次。

写入前比较版本号，发现快照过期就放弃本次写入。冲突被显式暴露出来——这是关键差别：**LWW 把冲突变成"没人知道"，乐观锁把冲突变成"一个可处理的错误"**。代价是要有重读重算的逻辑（否则数据就白算了）。

**仲裁者（显式规则）**：最终值 1500，丢失 0 次，冲突发现 1 次。

冲突不交给写入者解决，而是上报给一个裁决方，按**显式规则**（本例是"金额上限取更保守的更小值"）一次性写入。

注意仲裁者的结果 1500 和 LWW 一样，但含义完全不同：LWW 是"碰巧 B 后写"，仲裁者是"按规则选了更保守的值"。前者换个执行顺序结果就变，后者是确定的。

选哪种：

| 场景 | 合适策略 |
|---|---|
| 字段可交换、无业务含义（计数、日志） | LWW 可接受 |
| 有业务含义、需要发现冲突 | 乐观锁 |
| 冲突需要业务规则判断 | 仲裁者 |

## 谁持有真相

多 Agent 系统里最常见的架构错误是：**每个 Worker 都存一份"最新状态"**。

结果是四份数据、四个版本，谁也不知道哪份是真的。对账时发现 A 认为上限 1980、B 认为 1500、Supervisor 记的是 2000。

原则只有一条：**单一真相源**。所有 Worker 只持有"自己那份产出的引用"，共享状态只有一份，由黑板或状态存储维护（如果放在 LangGraph 的 State 里，就是 `/articles/langgraph-checkpoint` 讲的那份可快照的状态）。

需要本地副本时必须带版本号，并且**写回时校验版本**——这就是上一节乐观锁的由来，不是学术概念，是架构约束的直接结果。

## 通信成本

消息传递的成本会随拓扑快速膨胀：

| 拓扑 | 消息数 |
|---|---|
| 星型（Supervisor） | 2n（每个任务一去一回） |
| 全互联 | n(n-1)/2 |
| 广播 | n × 订阅者数 |

星型是 n 的线性，全互联是平方。5 个 Agent 时差别还小（8 vs 10），20 个 Agent 时就是 38 vs 190。

这解释了一个常见现象：**Agent 数量加到某个点后，整体延迟不降反升**。不是模型变慢了，是通信的平方项开始主导。

## 四个通信特有失败模式

**第一，传话失真。** 已在实测里展示：每一跳损失精度，链路越长偏差越大。防线是结构化消息 + 契约校验。

**第二，丢更新。** 两个 Worker 基于同一快照写同一字段，后写覆盖先写且无人察觉。防线是版本号 + 写前校验。

**第三，广播风暴。** 一个事件触发所有订阅者，每个订阅者又发新事件，量级指数增长。防线是事件带上来源标记、设置传播深度上限。

**第四，回音室。** 多个 Agent 读同一份上下文，产出高度相似，你以为得到了"多方验证"，实际是同一个观点被复述了四遍。第 27 篇的实验已经量化过这一点：3 个角色并行、没有汇总校验时，质量和单 Agent 一样。

回音室的防线是**让角色持有不同信息**，而不是让它们用同一个提示词扮演不同身份。这一点如果不成立，多 Agent 就只是把一次调用拆成了四次。

## 常见坑

| 坑 | 后果 |
|---|---|
| 用自然语言摘要代替结构化消息 | 数值与边界在传递中失真 |
| 没有 unit 字段 | 元/分/秒混用，静默错百倍 |
| 依赖 LWW 且无版本号 | 更新被静默覆盖，交叉验证形同虚设 |
| 每个 Worker 各存一份状态 | 版本对不上，无法对账 |

## 自测与实践

**自测题**

1. 本文实测自然语言摘要省了 63% token，却让得分从 4/4 掉到 1/4。什么情况下这种交换是可以接受的？
2. 为什么"最后写入者胜"在多 Agent 里比在单线程程序里更危险？
3. 乐观锁和仲裁者都能"发现冲突"，它们的适用场景差别在哪？
4. 如果 3 个 Agent 用的是同一份上下文和相似的提示词，你得到的是交叉验证还是回音室？怎么验证？

**实践任务**

1. 把 `NL_SUMMARY` 改写得更详细（把数值都写进去），重跑实验，观察自然语言的得分能否追上结构化——并记录 token 涨到多少。这会告诉你"用自然语言也能传准，但更贵"。
2. 给 `CONSTRAINTS` 去掉 `unit` 字段，把 `max_refund` 改成以"分"为单位（198000），看下游误判成"元"时会差多少。
3. 实现一个真正的并发写：用 `asyncio` 让两个 Worker 同时读快照再写，观察 LWW、乐观锁、仲裁者三种策略的实际结果差异。
4. 给消息契约加一个 `confidence` 字段（0～1），让 Supervisor 在冲突时按置信度裁决，并构造一个"低置信但正确"的场景，看规则会不会选错。

下一篇把这一整套（Supervisor + 通信 + 冲突裁决 + MCP 工具）拼成一个完整的多 Agent 平台，并解决它暴露出来的新问题：会话隔离、成本归集与失败回收。
