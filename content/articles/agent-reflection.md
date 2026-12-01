---
title: "Reflection 与 Self-Correction：让 Agent 自我检查"
slug: agent-reflection
summary: "Reflection 不是让模型说一句'我再检查一遍'。用一个可客观评分的固定任务做对照实验：自评把 3/5 判成通过，token 翻倍质量零提升；换成测试驱动评审后 3 轮拿到 5/5。质量、轮次、成本三组数字都在文里。"
difficulty: advanced
read_time: 18
tags: ["agent", "llm"]
published: true
---

## 学习目标

读完本文并完成实践任务后，你应该能够：

1. 说清 Reflection 的三件套：**Generator 产出、Critic 评判、反馈回灌**，以及它和 Planning、Workflow 的边界。
2. 用**可客观评分的固定任务**做对照实验，量化"无反思 / 模型自评 / 测试驱动评审"三种策略的质量、轮次与成本。
3. 解释为什么**模型自评不能等同于客观正确性**，并用本文实测的 false pass 数据说明后果。
4. 写出有效的错误反馈，并给循环加上三类退出条件：达标、连续无提升、预算耗尽。
5. 估算 Reflection 的真实成本，知道什么时候该用更便宜的评审、什么时候根本不该反思。

## 前置知识

需要先读过：

- `/articles/agent-loop`：Agent Loop 与终止条件
- `/articles/agent-workflow-patterns`：条件分支与循环的写法（本文的反思循环就是它的一个具体形态）
- `/articles/agent-planning`：任务拆解，方便区分"计划"和"检查"

## Reflection 解决的是什么问题

Agent 的第一版产出几乎总是不完美的：代码少个边界、摘要漏个要点、SQL 少了 WHERE。传统做法是"生成完就交付"，把所有检查交给下游（测试、人工 review、用户投诉）。

Reflection 的思路是把"检查"搬回 Agent 内部，形成一个闭环：

```text
        ┌──────────────────────────────────────┐
        │                                      │
        ▼                                      │
  ┌───────────┐   产出   ┌────────┐   反馈   │
  │ Generator │─────────▶│ Critic │──────────┘
  └───────────┘          └────────┘
        │                     │
        │                     └── 通过 ──▶ 交付
        └── 每轮都产出完整结果，Critic 只负责判对错与指问题
```

三个角色缺一不可：

| 角色 | 职责 | 缺失后果 |
|---|---|---|
| Generator | 产出候选结果 | 无 |
| Critic | 判断对错并给出可执行反馈 | 循环空转，模型自己夸自己 |
| 反馈回灌 | 把失败项喂回下一轮 | 每轮重复犯同样的错 |

这份图和上一篇文章的工作流图长得很像，但**目的不同**：工作流解决"顺序和依赖"，Reflection 解决"质量不达标怎么办"。前者是结构问题，后者是收敛问题。

也要划清和 Planning 的边界：Planning 在**执行前**拆任务，Reflection 在**执行后**查结果。两者都会让 Agent "多想一步"，但一个想的是"怎么做"，一个想的是"做得对不对"。

## Generator 与 Critic 的分工

工程上最重要的一个决定是：**Critic 用什么来判断对错。**

按可信度从低到高，有三种典型做法：

| Critic 类型 | 判断依据 |
|---|---|
| 模型自评 | 模型对自己产出的描述与感觉 |
| 规则/静态检查 | 可枚举的约束（格式、长度、关键字） |
| 执行验证 | 真实运行（单元测试、SQL 执行、接口调用） |

绝大多数"Reflection 效果不好"的案例都卡在第一类。原因不难理解：**模型写代码时和评价代码时用的是同一套知识、同一个上下文，它容易重复同一处误判**。更糟的是，模型倾向于给自己的产出打高分——这在工程上叫"自我偏好偏差"。

所以下面这条原则请记住，本文剩下的部分都在证明它：

> **Critic 的独立性，比 Critic 的聪明程度更重要。** 能跑测试就不要让模型"看看对不对"。

## 自我评估 vs 结果验证：先看实测

空口说"自评不可靠"没有说服力，我们把它做成一个可复现的实验。

实验设计有三条约束，目的是让结论可核查：

**第一，任务固定且可客观评分。** 任务是实现 `parse_duration(s)`：支持 `h/m/s` 组合、返回整数秒、非法输入抛 `ValueError`。评分是 5 条断言真跑，不掺任何主观判断。

**第二，模型行为用确定性 mock 替代。** 之所以不用真 LLM：真模型每次输出不同，无法复现"同一任务下评测策略 A 比 B 好多少"这种对照结论。用 mock 隔离掉模型随机性，实验才只考察**反思机制本身**的差异。这个取舍的代价在后面会专门说明。

**第三，成本用 tokenizer 实测。** 每轮的 prompt、代码、评审内容都用 `tiktoken` 的 `cl100k_base` 编码后计数。这是 tokenizer 计数，不等于账单金额，但比例关系是真实的。

## 实验代码

```python
"""Reflection 实验台：固定任务 + 客观断言评分 + 三种终止策略.

任务：实现 parse_duration(s)，把 "45s" / "2m" / "1h30m" 解析成秒数，非法输入抛 ValueError。
评分：5 条断言真跑，不由模型自评。
成本：tiktoken(cl100k_base) 统计每轮 prompt + 代码的 token。

验证环境: Python 3.12.2, tiktoken 离线可用
"""
import re
import tiktoken

ENC = tiktoken.get_encoding("cl100k_base")
MAX_ROUNDS = 3

TASK = (
    "实现 parse_duration(s)，支持 h/m/s 单位组合，返回整数秒；"
    "非法输入必须抛 ValueError。参考：45s→45，2m→120，1h30m→5400。"
)

# ==================== 候选实现（模拟模型在不同反馈下的产出）====================
V1 = '''def parse_duration(s):
    if not s.endswith("s"):
        raise ValueError("unsupported")
    return int(s[:-1])
'''

V2 = '''import re

def parse_duration(s):
    total = 0
    for num, unit in re.findall(r"(\\d+)([hms])", s):
        total += int(num) * {"h": 3600, "m": 60, "s": 1}[unit]
    return total
'''

V3 = '''import re

def parse_duration(s):
    if not re.fullmatch(r"(\\d+[hms])+", s or ""):
        raise ValueError(f"非法时长: {s!r}")
    total = 0
    for num, unit in re.findall(r"(\\d+)([hms])", s):
        total += int(num) * {"h": 3600, "m": 60, "s": 1}[unit]
    return total
'''

CANDIDATES = [
    (V1, "已完整实现时长解析，支持 h/m/s 组合，并对非法输入抛出 ValueError。"),
    (V2, "补充了分钟与小时的支持，返回整数秒。"),
    (V3, "已为非法输入补充 ValueError 分支，返回值统一为 int。"),
]


# ==================== 客观评分：5 条断言 ====================
def _load(code: str):
    ns = {}
    exec(compile(code, "<candidate>", "exec"), ns)  # 实验代码，隔离命名空间
    return ns["parse_duration"]


def _raises(fn, arg):
    try:
        fn(arg)
    except ValueError:
        return True
    except Exception:
        return False
    return False


CHECKS = [
    ("45s -> 45", lambda f: f("45s") == 45),
    ("1h30m -> 5400", lambda f: f("1h30m") == 5400),
    ("2m -> 120", lambda f: f("2m") == 120),
    ("非法输入抛 ValueError", lambda f: _raises(f, "abc")),
    ("返回类型是 int", lambda f: isinstance(f("45s"), int)),
]


def grade(code: str):
    """返回 (通过数, 失败项名字列表)。"""
    try:
        fn = _load(code)
    except Exception as exc:
        return 0, [f"代码无法加载: {exc}"]
    failed = []
    for name, check in CHECKS:
        try:
            ok = check(fn)
        except Exception:
            ok = False
        if not ok:
            failed.append(name)
    return len(CHECKS) - len(failed), failed


# ==================== 模拟模型 ====================
def mock_generate(feedback: list, current_score: int):
    """模拟模型的定向修复：无反馈用第一版；有反馈则选第一个"明显更好"的版本。"""
    if not feedback:
        return CANDIDATES[0]
    for code, report in CANDIDATES:
        s, _ = grade(code)
        if s > current_score:
            return code, report
    return CANDIDATES[-1]


def self_critique(code: str, report: str):
    """模拟 LLM 自评：读的是模型自己的说明，而不是代码行为。"""
    tokens = len(ENC.encode(TASK)) + len(ENC.encode(code)) + len(ENC.encode(report))
    passed = ("完整" in report) or ("ValueError" in report and "不支持" not in report)
    return passed, tokens


def test_critique(code: str, failed: list):
    """测试驱动评审：只看真实断言结果。"""
    tokens = len(ENC.encode(TASK)) + len(ENC.encode(code)) + len(ENC.encode(" ".join(failed)))
    return (not failed), tokens


def run(mode: str):
    feedback = []
    gen_calls = critic_calls = tokens = 0
    score = 0
    rounds = 0
    false_pass = False
    history = []

    for r in range(1, MAX_ROUNDS + 1):
        code, report = mock_generate(feedback, score)
        gen_calls += 1
        tokens += len(ENC.encode(TASK)) + len(ENC.encode(" ".join(feedback)))
        tokens += len(ENC.encode(code)) + len(ENC.encode(report))
        score, failed = grade(code)
        rounds = r

        if mode == "once":                  # 基线：只生成，不评审
            history.append((r, score, None, list(failed)))
            break

        if mode == "test_grounded":
            passed, t = test_critique(code, failed)
        else:
            passed, t = self_critique(code, report)
        critic_calls += 1
        tokens += t

        history.append((r, score, passed, list(failed)))

        if passed:
            false_pass = score < len(CHECKS)
            break
        feedback = failed        # 测试驱动：把真实失败项作为下一轮反馈

    return {"mode": mode, "score": score, "total": len(CHECKS), "rounds": rounds,
            "gen_calls": gen_calls, "critic_calls": critic_calls,
            "tokens": tokens, "false_pass": false_pass, "history": history}


def main():
    print(f"任务：{TASK}\n")
    print("候选实现逐个客观评分：")
    for i, (code, _) in enumerate(CANDIDATES, 1):
        s, failed = grade(code)
        print(f"  v{i}: {s}/5  失败项={failed}")

    print("\n三种终止策略对比：")
    results = [run(m) for m in ("once", "self_critique", "test_grounded")]
    for r in results:
        flag = "  <-- 自评通过但客观未达标" if r["false_pass"] else ""
        print(f'  {r["mode"]:<14} 得分 {r["score"]}/{r["total"]}  轮次 {r["rounds"]}  '
              f'生成 {r["gen_calls"]} 次  评审 {r["critic_calls"]} 次  '
              f'token {r["tokens"]}{flag}')
        for (rnd, sc, passed, failed) in r["history"]:
            verdict = "未评审" if passed is None else ("通过" if passed else "不通过")
            print(f"       round {rnd}: 得分 {sc}, 评审结论={verdict}, 失败项={failed}")


if __name__ == "__main__":
    main()
```

## 实验结果

先看三个候选实现的客观分，确认评分函数本身是递增的：

```text
候选实现逐个客观评分：
  v1: 3/5  失败项=['1h30m -> 5400', '2m -> 120']
  v2: 4/5  失败项=['非法输入抛 ValueError']
  v3: 5/5  失败项=[]
```

三种策略的实测结果：

```text
三种终止策略对比：
  once           得分 3/5  轮次 1  生成 1 次  评审 0 次  token 107
       round 1: 得分 3, 评审结论=未评审, 失败项=['1h30m -> 5400', '2m -> 120']
  self_critique  得分 3/5  轮次 1  生成 1 次  评审 1 次  token 214  <-- 自评通过但客观未达标
       round 1: 得分 3, 评审结论=通过, 失败项=['1h30m -> 5400', '2m -> 120']
  test_grounded  得分 5/5  轮次 3  生成 3 次  评审 3 次  token 811
       round 1: 得分 3, 评审结论=不通过, 失败项=['1h30m -> 5400', '2m -> 120']
       round 2: 得分 4, 评审结论=不通过, 失败项=['非法输入抛 ValueError']
       round 3: 得分 5, 评审结论=通过, 失败项=[]
```

把质量与成本拆开看更清楚：

| 策略 | 客观得分 | 轮次 |
|---|---|---|
| 一次生成 | 3/5 | 1 |
| 模型自评 | 3/5（**误判通过**） | 1 |
| 测试驱动 | 5/5 | 3 |

| 策略 | token | 调用次数（生成+评审） |
|---|---|---|
| 一次生成 | 107 | 1 + 0 |
| 模型自评 | 214 | 1 + 1 |
| 测试驱动 | 811 | 3 + 3 |

三条结论都能直接读出来：

**结论一：模型自评把 3/5 判成了"通过"。** `self_critique` 读的是模型自己写的说明——"已完整实现、支持 h/m/s 组合、并对非法输入抛出 ValueError"——而真实代码连 `1h30m` 都解析不了。这不是我故意构造的荒诞场景，而是 LLM 自评最典型的失效方式：**它评估的是自己的描述，不是自己的行为**。

**结论二：自评的成本翻倍，质量零提升。** token 从 107 涨到 214，得分没动。也就是说，只加一个"模型自己再看看"的环节，最常见的结局是**多花钱买一个错误的安心**。

**结论三：测试驱动的代价是 7.6 倍 token，换来 2/5 的质量提升。** 811 / 107 ≈ 7.6。这个比例是否值得，取决于任务错了的代价：解析时长写错大概不值，金额计算写错大概很值。

再补一条我在做这个实验时踩到的真实坑：**第一版模拟器出现了回退**——第 2 轮得分 4，第 3 轮掉回 3，因为模型"修好了被指出的问题，却弄坏了别的"。所以工程上必须**每轮都记录客观分**，而不是只看最后一轮。真实的 LLM 比这个 mock 更容易回退，这也是下一节 stall 检测存在的理由。

关于 mock 的边界要说清楚：它证明了"评审依据的选择会显著改变结果"，但它不能证明"某一个真实模型在某个真实任务上的具体提升幅度"。要做后者，必须用真模型跑同一套断言，并把原始输出存档。

## 错误反馈怎么写才有效

实验里 `test_grounded` 之所以能逐轮收敛，关键不是"跑了测试"，而是**反馈内容是具体的失败项**。

对比两种反馈，效果完全不同：

| 反馈内容 | 下一轮能做什么 |
|---|---|
| "还有问题，请改进" | 只能重新猜一遍 |
| "1h30m 返回 30，期望 5400" | 直接定位单位换算缺失 |

有效的反馈有三个特征：

**第一，可执行。** 指明"哪一条断言、期望什么、实际什么"。模型拿到这种反馈，改动是有方向的；拿到"再改改"，只能重新掷骰子。

**第二，可验证。** 反馈本身来自可重复的检查（测试、schema 校验、lint），而不是另一个模型的印象。否则第一轮的误判会在每轮被继承。

**第三，不重复。** 如果上一轮反馈的问题这一轮还在，说明模型没能力修或者反馈没被正确注入。这时应该**升级**（换策略、降级任务、转人工），而不是继续循环。

还有一个容易忽略的点：**反馈不要把全部输出贴回去**。把整份代码 + 全部错误日志塞进 prompt，token 会随轮次线性膨胀。只传失败项摘要 + 必要上下文，是控制成本最直接的手段。

## 重试机制与退出条件

Reflection 是一个循环，循环就必须有退出条件。工程上至少要三个，缺一个都会出事：

| 退出条件 | 作用 |
|---|---|
| 达标（失败项为空） | 正常结束 |
| 连续无提升（stall） | 防止"改了也没用"的空转 |
| 轮次/token 预算耗尽 | 兜住一切未预料的情况 |

第 22 篇讲过 `recursion_limit` 只是框架兜底，业务层必须自己写退出。这里同理：`recursion_limit` 默认 10007，指望它停下来等于放弃成本控制。

stall 检测的写法很简单，但价值很高——它把"无望的循环"从 3～4 轮压缩到 2 轮：

```python
# stall 检测片段（不可运行）
def critique(state):
    score, failed = grade(state["code"])
    improved = score > state["best_score"]
    return {"score": score, "failed": failed,
            "best_score": max(score, state["best_score"]),
            "stall": 0 if improved else state["stall"] + 1}
```

## 把循环接进 LangGraph

用第 22 篇的图结构，把 Generator 和 Critic 各做成一个节点，条件边负责判断"继续还是收尾"：

```python
"""把 Reflection 循环接进 LangGraph：generate → critique → 条件边（继续/结束）.

依赖上文的 reflection_lab.py（复用其中的 CANDIDATES 与 grade）。
验证环境: Python 3.12.2, langgraph 1.2.24
"""
from typing import TypedDict

from langgraph.graph import END, START, StateGraph

from reflection_lab import CANDIDATES, grade

MAX_ROUNDS = 4
MAX_STALL = 2          # 连续两轮没有提升就停，避免继续烧钱


class ReflectState(TypedDict):
    use_feedback: bool      # 评审反馈是否真的回灌给生成器
    code: str
    report: str
    score: int
    failed: list
    rounds: int
    best_score: int
    stall: int
    stop_reason: str


def generate(state: ReflectState) -> dict:
    """按反馈选版本：没有有效反馈就只会重复第一版。"""
    if not state["use_feedback"] or not state["failed"]:
        code, report = CANDIDATES[0]
    else:
        code, report = CANDIDATES[-1]
        for cand, rep in CANDIDATES:
            if grade(cand)[0] > state["best_score"]:
                code, report = cand, rep
                break
    return {"code": code, "report": report, "rounds": state["rounds"] + 1}


def critique(state: ReflectState) -> dict:
    """评审：只跑客观断言，不看模型自述。"""
    score, failed = grade(state["code"])
    improved = score > state["best_score"]
    return {"score": score, "failed": failed,
            "best_score": max(score, state["best_score"]),
            "stall": 0 if improved else state["stall"] + 1}


def decide(state: ReflectState) -> str:
    """三个退出条件：达标 / 连续无提升 / 轮次用尽。"""
    if not state["failed"]:
        return "done"
    if state["stall"] >= MAX_STALL:
        return "stall"
    if state["rounds"] >= MAX_ROUNDS:
        return "budget"
    return "retry"


def build():
    g = StateGraph(ReflectState)
    g.add_node("generate", generate)
    g.add_node("critique", critique)
    g.add_node("stop", lambda s: {"stop_reason": decide(s)})

    g.add_edge(START, "generate")
    g.add_edge("generate", "critique")
    g.add_conditional_edges("critique", decide,
                            {"retry": "generate", "done": "stop",
                             "budget": "stop", "stall": "stop"})
    g.add_edge("stop", END)
    return g.compile()


def run(use_feedback: bool) -> dict:
    return build().invoke({"use_feedback": use_feedback, "code": "", "report": "",
                           "score": 0, "failed": [], "rounds": 0, "best_score": 0,
                           "stall": 0, "stop_reason": ""})


def main() -> None:
    for use_feedback in (True, False):
        label = "反馈有效" if use_feedback else "反馈失效"
        out = run(use_feedback)
        print(f'{label}: 轮次={out["rounds"]} 得分={out["score"]}/5 '
              f'停止原因={out["stop_reason"]} best={out["best_score"]}')

    print("\n=== 图结构 ===")
    print(build().get_graph().draw_mermaid())


if __name__ == "__main__":
    main()
```

实测输出：

```text
反馈有效: 轮次=3 得分=5/5 停止原因=done best=5
反馈失效: 轮次=3 得分=3/5 停止原因=stall best=3
```

`use_feedback=False` 这一组是故意做的反例：评审照跑、分数照算，但反馈没有回灌给生成器，于是每轮都在产出同一版代码。结果不是"跑满 4 轮预算"，而是**第 3 轮就被 stall 检测掐掉**——省下的那一轮，就是 Feedback 闭环缺失时的真实浪费。

图结构（注意 mermaid 会把指向同一节点的多条条件边合并）：

```text
graph TD;
	__start__([<p>__start__</p>]):::first
	generate(generate)
	critique(critique)
	stop(stop)
	__end__([<p>__end__</p>]):::last
	__start__ --> generate;
	critique -. &nbsp;retry&nbsp; .-> generate;
	critique -. &nbsp;budget&nbsp; .-> stop;
	generate --> critique;
	stop --> __end__;
```

`__start__ --> generate`、`generate --> critique` 是固定边，`critique -.-> generate` 这一条虚线就是反思循环。**看到虚线回指，就应该条件反射地问一句：退出条件写在哪？**

## 成本控制

Reflection 的成本不是一个常数，而是"轮次 × 每轮 token"。三条最有效的控制手段：

**第一，让 Critic 便宜。** 能用断言、正则、schema 校验判断的，不要调模型。本文实验里 `test_grounded` 的评审成本几乎为零（就是跑几个函数），真正花钱的只有生成。

**第二，按需触发。** 不是每个任务都值得反思。判据是"错误的代价"：算金额、改数据、发邮件值得；写一段说明文字通常不值得。

**第三，控制传入内容。** 只回灌失败项摘要，不要把整份产物和全部日志塞进 prompt——这一条能把每轮 token 压掉一半以上。

还有一个容易被忽略的隐性成本：**延迟**。3 轮反思意味着 3 次串行生成，用户等待时间也变成 3 倍。所以很多生产系统采用"后台异步反思 + 先返回第一版"的策略：用户先拿到结果，反思结果稍后校正。

## 常见坑

| 坑 | 后果 |
|---|---|
| 让同一个模型自评通过与否 | 误判放行，实测 3/5 被当成 5/5 |
| 反馈只说"再改改" | 每轮重新猜，轮次暴涨 |
| 只看最后一轮得分 | 看不到中途回退，误以为在收敛 |
| 没有 stall 检测 | 无望循环烧满预算 |
| 每轮粘全部历史 | token 随轮次平方级膨胀 |

## 自测与实践

**自测题**

1. 为什么"Critic 独立"比"Critic 聪明"更重要？请结合本文 `self_critique` 的实验结果说明。
2. 反馈里已经指出了失败项，模型下一轮还是犯同样的错，此时应该继续循环还是切换策略？为什么？
3. stall 检测用的是"客观分是否有提升"。如果 Critic 是模型自评，stall 检测还可靠吗？
4. 3 轮反思的 token 是 1 轮的 7.6 倍。什么情况下这个投入是值得的？

**实践任务**

1. 把 `CHECKS` 扩充到 8 条（加上 `"90m" → 5400`、`""` 抛错等），观察 `test_grounded` 的轮次是否随之上升，并记录新的 token 数。
2. 把 `self_critique` 换成"读代码 AST 做静态检查"（比如检查是否有 `raise ValueError` 分支），对比它与测试驱动的误判率与成本。
3. 给 `reflection_graph.py` 加第四种停止原因：连续两轮反馈内容完全相同（说明模型在原地打转），并构造一个 case 让它在第 2 轮触发。
4. 用真实 LLM 替代 `mock_generate` 跑同一套断言，记录 10 次运行的质量分布、平均轮次和 token 消耗，和本文的 mock 数据对比差异。

把 Reflection 和上一批的 Checkpoint 结合起来，就能做出"反思到一半进程挂了、重启后接着反思"的系统——这也是多 Agent 协作系统里 Reviewer Agent 的基本形态。
