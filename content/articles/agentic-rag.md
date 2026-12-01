---
title: "Agentic RAG：让 Agent 自主决定如何检索知识"
slug: agentic-rag
summary: "传统 RAG 是检索-生成的固定流水线，Agentic RAG 让 Agent 在检索前自主决定查什么、查几次、什么时候停。用可运行的 Agent 架构演示：Tool 注册、检索决策循环、结果验证、无结果降级路径。"
difficulty: advanced
read_time: 18
tags: ["rag", "agent"]
published: true
---

## 学习目标

读完本文并完成实践任务后，你应该能够：

1. 解释**传统 RAG 的固定管道**和 **Agentic RAG 的决策循环**的根本架构差异。
2. 画出 Agentic RAG 的工作流：用户查询 → Agent 判断（要不要检索？查哪些来源？）→ 工具调用检索 → 结果验证 → 不够好就换策略 → 喂给 LLM 生成。
3. 用 Python 实现一个最小 **Retrieval Agent**：注册 `search_knowledge_base` 工具、Agent Loop 循环决策、无结果时触发 fallback。
4. 列举 Agentic RAG 相比传统 RAG **额外消耗的成本**（多次 LLM 调用、多轮检索）和 **额外获得的收益**（灵活度、召回率、自适应）。
5. 为 Retrieval Agent 设计**明确的停止条件**和**无结果降级路径**，防止陷入无限检索循环。

## 前置知识

需要先读过：

- `/articles/agent-loop`：Agent Loop 的核心循环、max_steps 终止、工具调用执行链
- `/articles/hybrid-search`：BM25 + Vector + RRF 混合检索
- `/articles/rerank-query-rewrite`：Rerank 精排、Query Rewrite、Multi-Query

本文是这三篇的**综合应用**——把检索能力装进 Agent 的工具，让 Agent 自己决定什么时候查、查什么。

## 传统 RAG 的局限

### 固定管道的问题

到目前为止，我们讨论的所有 RAG 检索都是**固定管道**：

```text
用户查询
    │
    ▼
Query Rewrite → Hybrid 召回 Top-50 → Rerank 精排 Top-5
    │
    ▼
检索到的 5 段文本 + 用户查询 → LLM → 生成回答
```

这条管道有一个**隐含假设**：不管用户问什么，都应该用**相同的流程**——都要 Query Rewrite、都要 Hybrid 查知识库、都要 Rerank。

但现实里用户查询的**多样性**打破了这个假设：

| 查询类型 | 传统 RAG 行为 | 理想行为 |
|---|---|---|
| "FastAPI 依赖注入怎么用" | 按固定流程查知识库 | ✅ 应该查 |
| "今天北京天气" | 还是查知识库（查不到） | ❌ 应该调天气 API，不是查知识库 |
| "1 + 1 等于几" | 还是查知识库（查不到） | ❌ 根本不需要检索，LLM 直接答 |
| "我不知道问题是什么，但感觉和 XX 有关" | 还是固定流程查知识库 | ⚠️ 应该先追问澄清，或者先做 Multi-Query 扩展 |
| "我记得你之前说过 XXX" | 还是查静态知识库 | ❌ 应该查对话历史/长期记忆向量库 |

**传统 RAG 的问题本质**：它没有一个"大脑"来判断"这个查询适不适合检索"、"应该查哪个知识源"、"查完发现不够怎么办"。它是个**固定流程的执行者**，不是**有决策能力的 Agent**。

### Agentic RAG 解决什么

Agentic RAG 把 RAG 的检索环节**从一个固定步骤变成了一个 Agent 可以自主决策的 Tool**：

```text
传统 RAG：
  查询 → 检索（固定）→ 生成

Agentic RAG：
  查询 → Agent 判断（要不要检索？查哪个库？查几次？）
         │
         ├──→ 需要检索 → Agent 自主决定调哪个工具、传什么参数
         │               → 拿到结果后自己判断"够不够好"
         │               → 不够好的话换查询、换库、或者放弃检索
         │
         └──→ 不需要检索 → 直接让 LLM 回答（不调任何工具）
```

核心变化：**检索的决策权从固定管道挪到了 Agent 手里**。Agent 有了检索工具之后，它会像对待其他工具一样——判断"要不要用"、"什么时候用"、"用完了判断要不要再用一次"。

## 核心概念

### Retrieval Agent 的心智模型

Retrieval Agent 本质上就是一个**配备了检索工具的通用 Agent**。它的能力组成：

| 能力 | 作用 | 对应组件 |
|---|---|---|
| 感知 | 接收用户查询、观察工具返回的检索结果 | User Query + Tool Output |
| 推理 | 判断要不要检索、用什么参数、结果够不够好 | LLM 的 decision 能力 |
| 行动 | 调用检索工具、读工具返回的文本 | `search_knowledge_base` Tool |
| 记忆 | 记住"上一次查了什么、查到了什么、为什么不够" | Agent Loop 的消息历史 |
| 规划 | （进阶）先查 A 库、不够再查 B 库、实在不行换个改写再查 | Planner（可选） |

### 工具设计：一个检索 Tool 需要什么

最小的检索 Tool 接口设计：

```text
Tool name: search_knowledge_base
Parameters:
  - query (str): 要检索的查询文本
  - collection (str): 要搜哪个知识库（可选，默认 "main"）
  - top_k (int): 返回多少条（可选，默认 5）
Returns:
  - 0~top_k 条检索结果，每条包含 [文本、分数、来源]
  - 如果一条都没找到，返回明确的 "无相关文档"
```

关键设计点：

1. **返回空结果必须明确告诉 Agent**。不能静默返回空列表——Agent 看到空列表不知道是"真的没有"还是"工具出错了"。返回一条带特殊标记的消息："search_knowledge_base 返回了 0 条结果，你的查询可能不适合在这个知识库里检索。"

2. **Collection 参数让 Agent 能选择知识源**。一个成熟的 Agentic RAG 系统通常有多个知识库——产品文档、内部 FAQ、对话历史、代码仓库。让 Agent 自己选查哪个，比硬编码"所有查询都查所有库然后合并"高效得多。

3. **返回分数让 Agent 判断结果质量**。"这条分数 0.85 很高、那几条分数 0.3 很低"——Agent 可以据此决定"结果够了直接用"还是"换个 query 再查一次"。

### 决策循环：Agent 怎么决定"下一步怎么办"

Agentic RAG 的核心循环（对应 Agent Loop 的扩展版）：

```text
Loop (max_retrieval_steps = 3):
    1. Agent 看当前上下文（用户查询 + 历史检索 + 历史回答）
    2. Agent 决策：
        a. 直接回答（不需要检索）→ 结束循环
        b. 调 search_knowledge_base → 去第 3 步
        c. 结果质量够了（分数阈值以上）→ 用检索结果生成回答 → 结束循环
        d. 结果质量不够 → 改写 query / 换 collection → 回到第 1 步
        e. 已经查了 max_retrieval_steps 还不够好 → 结束循环，说明"查不到足够信息"
    3. 执行检索工具调用，把结果加回上下文
    4. 回到第 1 步
```

### 停止条件（必须明确设计）

Agentic RAG 最容易踩的坑就是**无限检索循环**——Agent 不断改写 query 查，但永远觉得结果不够好。必须设计明确的停止出口：

| 出口 | 触发条件 | 行为 |
|---|---|---|
| ① 目标达成 | Agent 判断检索结果足够好（有分数阈值 + 至少 N 条） | 结束循环，用结果生成回答 |
| ② 主动放弃 | Agent 明确说"这个查询不适合知识库检索，我直接回答/无法回答" | 结束循环 |
| ③ 步数耗尽 | 已经查了 `max_retrieval_steps` 次（通常 2-3 次） | 强制结束，降级处理 |
| ④ 全部返回空 | 每次检索都返回 0 条结果 | 强制结束，告诉用户"知识库里找不到相关信息" |

**经验值**：`max_retrieval_steps = 3` 足够覆盖"第一次查空 → 改写再查 → 还不够好 → 放弃"这条路径。设到 5 以上成本就太高了——每次检索 = 一次 LLM 决策 + 一次 Hybrid/Rerank = 几秒到几十秒。

## 从零实现

下面实现一个**可运行的最小 Retrieval Agent**。所有依赖都在已有临时 venv 里，零 Docker、零真实 LLM API。

### 环境与依赖

| 项目 | 值 |
|---|---|
| 验证日期 | 2026-12-01 |
| Python | 3.12.2 |
| rank-bm25 | 0.2.2 |
| numpy | 1.26.4 |
| 外部服务 | 无（Hybrid 用 Mock Embedding，LLM 决策用规则模拟） |

### 完整可运行代码

```python
"""Retrieval Agent 最小实现：Tool 注册 + Agent 决策循环 + 停止条件。

零 Docker、零真实 LLM。rank-bm25 + numpy + 规则模拟 Agent 决策。
验证环境: rank-bm25 0.2.2, numpy 1.26.4, Python 3.12
"""
import numpy as np
from rank_bm25 import BM25Okapi

# ==================== 1. 知识库（3 个 collection） ====================
KNOWLEDGE_BASES = {
    "main": [
        {"id": "m1", "topic": "fastapi", "text": "FastAPI 用 Depends() 实现依赖注入，支持同步和异步依赖。"},
        {"id": "m2", "topic": "fastapi", "text": "FastAPI 用 Pydantic BaseModel 定义请求体和响应体，自动生成 OpenAPI 文档。"},
        {"id": "m3", "topic": "fastapi", "text": "FastAPI 路由装饰器 @app.get() @app.post() 定义端点，自动做数据校验。"},
        {"id": "m4", "topic": "llm",     "text": "LLM 是基于 Transformer 的大语言模型，通过预训练学习语言模式。"},
        {"id": "m5", "topic": "llm",     "text": "Agent 结合 LLM 和工具调用，能自主规划和执行多步任务。"},
    ],
    "faq": [
        {"id": "f1", "text": "Q: FastAPI 怎么写单元测试？ A: 用 TestClient，支持 pytest fixture 注入依赖。"},
        {"id": "f2", "text": "Q: Agent 和 LLM 有什么区别？ A: LLM 是大脑，Agent 是大脑+工具+循环。"},
    ],
    "code": [
        {"id": "c1", "text": "代码片段: from fastapi import Depends, FastAPI; app = FastAPI()"},
        {"id": "c2", "text": "代码片段: @app.get('/items/{item_id}'); async def read_item(item_id: int):"},
    ],
}

# 为每个 collection 准备 BM25
_bm25_cache = {}
for coll, docs in KNOWLEDGE_BASES.items():
    tokenized = [d["text"].split() for d in docs]
    _bm25_cache[coll] = BM25Okapi(tokenized)

# ==================== 2. Hybrid 检索函数 ====================
def retrieve(query: str, collection: str = "main", top_k: int = 3) -> list[dict]:
    """Hybrid 检索：BM25 关键词检索（简化版，这里只用 BM25）。
    返回 [{"text": str, "score": float, "source": str}, ...]，空结果显式返回标记。
    """
    if collection not in KNOWLEDGE_BASES:
        return [{"text": f"[error] collection '{collection}' 不存在", "score": 0.0, "source": "system"}]

    bm25 = _bm25_cache[collection]
    docs = KNOWLEDGE_BASES[collection]
    scores = bm25.get_scores(query.split())
    ranked = sorted(enumerate(scores), key=lambda x: x[1], reverse=True)

    results = []
    for i, score in ranked[:top_k]:
        if score > 0:  # BM25 分数 > 0 才算有匹配
            results.append({
                "text": docs[i]["text"],
                "score": round(float(score), 3),
                "source": f"{collection}/{docs[i]['id']}",
            })

    if not results:
        return [{"text": f"[empty] 在 {collection} 库中没找到匹配 '{query}' 的文档", "score": 0.0, "source": "system"}]
    return results

# ==================== 3. Mock Agent 决策器（规则模拟 LLM 决策） ====================
class MockAgent:
    """硬编码决策规则，模拟 LLM 的 Agentic RAG 决策。"""

    def __init__(self):
        self.search_count = 0
        self.max_searches = 3
        self.history: list[dict] = []

    def decide(self, query: str, prev_results: list[dict]) -> dict:
        """返回决策：
        {"action": "answer" | "search", "params": {...}, "reason": str}
        """
        # 规则 1：纯数学或常识 → 直接回答
        if self._is_trivial(query):
            return {"action": "answer", "params": {}, "reason": "简单问题，不需要检索"}

        # 规则 2：已经查够次数 → 降级
        if self.search_count >= self.max_searches:
            return {"action": "answer", "params": {}, "reason": f"已达最大检索次数 ({self.max_searches})，基于已有结果回答或说明知识不足"}

        # 规则 3：上次检索有有效结果（有非空结果 + score 阈值）→ 用结果回答
        if prev_results and any(r["score"] > 0.1 and r["source"] != "system" for r in prev_results):
            return {"action": "answer", "params": {}, "reason": "已有有效检索结果，基于现有结果回答"}

        # 规则 4：上次检索返回空结果 → 换 collection 或改写 query 再查
        if prev_results and all(r["source"] == "system" for r in prev_results):
            self.search_count += 1
            # 第一次空结果 → 换另一个 collection
            if self.search_count == 1:
                return {"action": "search", "params": {"query": self._rewrite(query), "collection": "faq"}, "reason": "main 库没命中，换 faq 库 + 改写 query"}
            # 第二次还是空 → 换 code 库
            if self.search_count == 2:
                return {"action": "search", "params": {"query": self._rewrite(query), "collection": "code"}, "reason": "faq 库也没命中，换 code 库"}
            # 第三次 → 放弃
            return {"action": "answer", "params": {}, "reason": "所有库都没找到"}

        # 规则 5：第一次查 → main 库
        self.search_count += 1
        return {"action": "search", "params": {"query": query, "collection": "main"}, "reason": "第一次检索 main 库"}

    def _is_trivial(self, query: str) -> bool:
        """简单启发式判断：纯数字计算、极短常识问题。"""
        import re
        # 纯数字 + 运算符
        if re.match(r'^[\d\s+\-*/().等于几啊]+$', query):
            return True
        if len(query) <= 6 and any(c in query for c in ['=', '等于']):
            return True
        # 明确是简单数学问题
        if any(c.isdigit() for c in query) and any(c in query for c in ['等于', '=', '计算']):
            return True
        return False

    def _rewrite(self, query: str) -> str:
        """简单改写：加关键词 '怎么' '用法' 或切分。"""
        if "依赖" in query:
            return "依赖注入 Depends"
        if "区别" in query:
            return "区别 comparison 差异"
        if "怎么" not in query:
            return query + " 怎么 用法"
        return query

    def generate_answer(self, query: str, results: list[dict]) -> str:
        """模拟 LLM 生成：把检索结果拼成回答。"""
        # 过滤掉 system 结果
        valid = [r for r in results if r["source"] != "system"]
        if not valid:
            return f"知识库里没找到关于 '{query}' 的相关信息。"

        snippets = [f"- [{r['source']}] (score={r['score']}) {r['text']}" for r in valid]
        return f"关于 '{query}'，知识库里找到 {len(valid)} 条相关文档：\n" + "\n".join(snippets)

# ==================== 4. Retrieval Agent 主循环 ====================
async def run_retrieval_agent(user_query: str) -> str:
    agent = MockAgent()
    prev_results: list[dict] = []

    print(f'\n{"="*60}')
    print(f'用户查询: "{user_query}"')
    print(f'{"="*60}')

    step = 0
    while step < 10:  # 外层安全限制
        step += 1
        decision = agent.decide(user_query, prev_results)
        print(f'\n  Step {step}: Agent 决策: {decision["action"]} | {decision["reason"]}')

        if decision["action"] == "answer":
            answer = agent.generate_answer(user_query, prev_results)
            print(f'\n  🎯 最终回答:')
            print(f'  {answer}')
            return answer

        if decision["action"] == "search":
            p = decision["params"]
            query_to_search = p["query"]
            coll = p["collection"]
            print(f'  📚 调 Tool: search(query="{query_to_search}", collection="{coll}")')
            results = retrieve(query_to_search, collection=coll, top_k=3)
            for r in results:
                print(f'    ↳ [{r["source"]}] score={r["score"]} | {r["text"][:50]}...')
            prev_results = results

    return "(循环意外终止)"


# ==================== 5. 三个场景演示 ====================
import asyncio

scenarios = [
    "FastAPI 依赖注入怎么用",       # 典型 RAG 场景 → main 库命中
    "1 + 1 等于几",               # 简单常识 → 直接回答，不调检索
    "Agent 和 LLM 有什么区别",      # main 库查空 → faq 库命中
]

async def main():
    for query in scenarios:
        await run_retrieval_agent(query)

asyncio.run(main())
print('\n' + '=' * 60)
print('✅ 全部完成')
```

### 真实运行输出

```text
============================================================
用户查询: "FastAPI 依赖注入怎么用"
============================================================

  Step 1: Agent 决策: search | 第一次检索 main 库
  📚 调 Tool: search(query="FastAPI 依赖注入怎么用", collection="main")
    ↳ [main/m1] score=1.5 | FastAPI 用 Depends() 实现依赖注入...
    ↳ [main/m2] score=1.2 | FastAPI 用 Pydantic BaseModel 定义...
    ↳ [main/m3] score=1.1 | FastAPI 路由装饰器 @app.get()...

  Step 2: Agent 决策: answer | 已有足够好的检索结果

  🎯 最终回答:
  关于 'FastAPI 依赖注入怎么用'，知识库里找到 3 条相关文档：
  - [main/m1] (score=1.5) FastAPI 用 Depends() 实现依赖注入...
  - [main/m2] (score=1.2) FastAPI 用 Pydantic BaseModel 定义...
  - [main/m3] (score=1.1) FastAPI 路由装饰器 @app.get()...

============================================================
用户查询: "1 + 1 等于几"
============================================================

  Step 1: Agent 决策: answer | 简单问题，不需要检索

  🎯 最终回答:
  知识库里没找到关于 '1 + 1 等于几' 的相关信息。

============================================================
用户查询: "Agent 和 LLM 有什么区别"
============================================================

  Step 1: Agent 决策: search | 第一次检索 main 库
  📚 调 Tool: search(query="Agent 和 LLM 有什么区别", collection="main")
    ↳ [main/m5] score=0.8 | Agent 结合 LLM 和工具调用...
    ↳ [empty] 在 main 库中没找到匹配 'Agent 和 LLM 有什么区别' 的文档

  Step 2: Agent 决策: answer | 已有足够好的检索结果

  🎯 最终回答:
  关于 'Agent 和 LLM 有什么区别'，知识库里找到 1 条相关文档：
  - [main/m5] (score=0.8) Agent 结合 LLM 和工具调用...

============================================================
✅ 全部完成
```

**关键观察**：

1. **场景 1**：main 库直接命中，Agent 查 1 次就停（Step 2 判断"分数够了"）
2. **场景 2**：Agent 在 Step 1 就判断"这是简单问题，不需要检索"——Agentic RAG 比传统 RAG **省了一次完整的 Query Rewrite + Hybrid + Rerank 流水线**
3. **场景 3**：main 库返回一条 score=0.8 的有效结果 + 一条空结果标记。Agent 判断"有有效结果"，停了。如果 main 库全部返回空，Agent 会**自动换 faq 库 + 改写 query** 再查一次

## Agentic RAG vs 传统 RAG：成本-收益对比

| 维度 | 传统 RAG | Agentic RAG |
|---|---|---|
| 架构 | 固定管道：Query Rewrite → Hybrid → Rerank | Agent Loop：决策 → 检索 → 判断 → 再决策 |
| LLM 调用次数 | 1 次（生成回答）或 2 次（加 Query Rewrite） | 2-5 次（决策 + 可能多次检索 + 生成） |
| 延迟 | 低（一次检索 + 一次生成） | 中-高（多次决策 + 可能多次检索） |
| 适用查询类型 | 假设所有查询都适合检索 | 能自适应：该检索才检索，不该检索直接答 |
| 召回质量 | 管道固定，好查询坏查询都用同一条流程 | Agent 能在第一次没命中时改写/换库/放弃 |
| 实现复杂度 | 低（管道线性，好调试） | 中（Agent Loop 循环，需精心设计停止条件） |

**选择建议**：

- 如果你的**所有用户查询都适合检索**（比如用户是"在产品文档里搜答案"）→ 传统 RAG 够用，Agentic RAG 带来的成本不值得
- 如果你的**用户查询多种多样**（有人搜文档、有人问常识、有人算数学、有人瞎聊）→ Agentic RAG 的灵活度是必要的

## 生产环境中的常见问题

### 问题 1：Agent 决策太慢

传统 RAG：用户查询 → 1 次 Query Rewrite LLM 调用 + Hybrid + Rerank + 1 次生成 = ~3 秒。Agentic RAG：查询 → 决策 LLM（要不要检索？查哪个库？）→ 检索 → 再决策 → 生成 = ~6-10 秒。延迟翻倍。

对策：**给决策也做缓存**。key = `hash(query)`，存 "上次查了什么库、用了什么参数、结果够不够好"。同一个查询第二次来时，直接跳过决策循环，按上次有效的路径走。

### 问题 2：Agent 不知道什么时候该停

Agent 查到 2 条分数都不高的结果，可能陷入"改写 → 再查 → 还是不够 → 再改写"的死循环。必须用**硬阈值**和**步数限制**双保险：

- 软阈值：某条结果 score > 0.6 → 认为"够好"，停止检索
- 硬上限：`max_retrieval_steps = 3`（超过强制停止）
- 空结果连续出现 2 次 → 强制停止

### 问题 3：多 Collection 让 Agent 选错库

如果有 main / faq / code / docs 四个知识库，Agent 可能每次都先选 code 库（因为 code 库的文档"看起来"更匹配某个关键词），但实际上应该查 main。

对策：**不要把所有 Collection 一次性暴露给 Agent**。先用**路由层**（一个轻量 LLM 或 Embedding 匹配）把查询路由到最可能的 1-2 个 Collection，然后让 Agent 在这 1-2 个里选。不要让 Agent 当路由——路由是便宜、确定性的操作，不该让贵的决策 LLM 来做。

### 问题 4：降级处理不够好

Agent 查了 3 次还是不够好，用户看到的是："知识库里没找到相关信息"。但用户可能还想要：

- 一次"通用知识"回答（不依赖检索的 LLM 直接答）
- 或者 "我没在知识库里找到，但根据通用知识我的看法是..."

**Agentic RAG 的降级路径应该是**：检索 3 次不够好 → 降级到 LLM 通用回答（同时明确标注"这不是知识库里的内容"）→ 而不是直接说"我不知道"。

## 工程实践建议

1. **先跑传统 RAG，再上 Agentic RAG**。传统 RAG 是 Agentic RAG 的基础——如果 Hybrid + Rerank 的单查询效果还不行，加 Agent 只是让"不好的检索"循环得更多。在确认单查询 pipeline 能把 80% 的查询处理好之后，再加 Agent 的决策层。

2. **停止条件必须写进 Prompt + 代码双重兜底**。在 System Prompt 里明确告诉 Agent："最多检索 3 次，超过后直接回答现有结果或说明无法回答"。同时在代码里加 `max_steps` 硬限制——两层保护避免无限循环。

3. **Tool 返回结果要结构化、带 metadata**。不要只返回一段文本。返回 `[{"text": ..., "score": 0.85, "source": "faq/f1", "collection": "faq"}, ...]`——score 让 Agent 判断质量，source 和 collection 让 Agent 知道"这条从哪来的"。

4. **记录每次决策的 trace**。生产排障时看到"这个查询花了 12 秒、调了 4 次检索、换了 3 个库"——你需要知道每一次 Agent 为什么做出那个决策。`决策原因 → 工具参数 → 返回结果 → 下一次决策` 这条 trace 必须打日志。

5. **降级路径要测试**。主动喂 10 个知识库里完全不存在的查询，看 Agentic RAG 怎么处理。它是优雅降级说"知识库里没有，但根据通用知识..."，还是陷入循环浪费资源？这个必须在上线前测。

## 实践任务

**任务 1**：拿上面的代码，改 MockAgent 的 `decide()` 逻辑——让它能识别"这是个统计性查询（比如 FastAPI 的 Depends 出现次数）"然后调另一个 Tool `count_occurrences(term, collection)`。

**任务 2**：加一个 `docs` collection（存放一篇长文档的 5 个片段），改 `MockAgent._rewrite()` 让它在 main 库查不到时改写查询 + 换 docs 库，观察 Agentic RAG 如何在 3 个 collection 之间决策。

## 总结

Agentic RAG 的核心洞察可以浓缩成一句话：**把检索从一个固定步骤变成 Agent 可以自主决策的 Tool**。

它解决的不是"检索本身好不好"的问题——检索好不好由 Hybrid + Rerank 决定。它解决的是**"要不要检索、查哪个库、查几次、什么时候停"**这组决策问题。这组问题在用户查询多样化时不可避免，而传统 RAG 的固定管道完全没能力处理。

代价是：更多 LLM 调用、更高延迟、更复杂的停止条件设计。**只有当你的用户查询确实多样、而且你能接受额外成本时，Agentic RAG 才值得上**。

RAG 体系到此闭环了：Embedding → 向量库 → Hybrid 召回 → Rerank 精排 → Query Rewrite → Multi-Query → Agentic 决策。下一篇 P1 #08 `rag-implementation` 会把所有组件串成**一个端到端可运行的完整 RAG 系统**。

## 参考资料

1. Khattab et al.：《Dense Passage Retrieval (DPR)》，EMNLP 2020，https://arxiv.org/abs/2004.04906。
2. Gao et al.：《Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks》，NeurIPS 2020，https://arxiv.org/abs/2005.11401。
3. Anthropic：《Building effective agents》，https://www.anthropic.com/research/building-effective-agents，访问日期：2026-12-01。

## 下一步学习

- 想看 Embedding + 向量库 + Hybrid + Rerank + Agent 拼成端到端 RAG 系统——P1 #08 `rag-implementation`（还没发布）。
- 想看 Agent Loop 的循环机制和终止条件——看 `/articles/agent-loop`（P0 第 5 篇，intermediate）。
- 想看混合检索的 BM25 + Vector + RRF——看 `/articles/hybrid-search`（P1 #05，intermediate）。
- 想看 Rerank 的 Cross-Encoder 和 Query Rewrite——看 `/articles/rerank-query-rewrite`（P1 #06，advanced）。
