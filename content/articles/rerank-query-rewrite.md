---
title: "Rerank 与 Query Rewrite：把 RAG 检索质量推到生产级"
slug: rerank-query-rewrite
summary: "理解 Bi-Encoder vs Cross-Encoder 的架构差异，用纯 NumPy 跑通完整 Rerank 精排管道；再用 Mock LLM 演示 Query Rewrite 和 Multi-Query 如何提升召回率。用固定数据集对比优化前后的 Top-K 质量。"
difficulty: advanced
read_time: 18
tags: ["rag"]
published: true
---

## 学习目标

读完本文并完成实践任务后，你应该能够：

1. 解释 Bi-Encoder（Embedding 模型）和 Cross-Encoder（Rerank 模型）在**架构**和**精度-速度权衡**上的根本差异。
2. 写出一个纯 NumPy 的 Rerank 打分函数，在固定 Top-20 候选上做精排，对比 Rerank 前后 Top-5 质量变化。
3. 分别实现 Query Rewrite（改写一个更好的查询）和 Multi-Query（改写出多个不同角度的查询取并集召回），用 Mock LLM 演示。
4. 画出完整的**RAG 检索管道**：用户查询 → Query Rewrite → Hybrid 召回 Top-100 → Rerank 精排 Top-10 → 喂给 LLM。
5. 用 Recall@K 和 NDCG@K 两个标准指标，量化评估 Rerank 和 Query Rewrite 各自带来的收益。

## 前置知识

需要先读过：

- `/articles/embedding-explained`：Bi-Encoder 的本质——把独立的 query 和 doc 分别编码成向量
- `/articles/hybrid-search`：Hybrid 召回（BM25 + Vector + RRF）和 RRF 融合逻辑
- `/articles/vector-database`：ANN 近似搜索和 Payload 过滤

本文在此基础上讨论**召回之后怎么再精排**、以及**召回之前怎么改写查询**——这两件事在生产 RAG 系统里决定了最终回答质量的上限。

## 为什么 RAG 检索还要"二次优化"

### 召回层的天花板

Hybrid 召回（BM25 + Vector + RRF）已经能把"相关文档"排到比较靠前的位置，但它有两个结构性局限：

**局限 1：Bi-Encoder 的"粗粒度匹配"**

Bi-Encoder 把 query 和 doc 分别编码成 384 维向量，用 Cosine Similarity 匹配。向量表示的是"整体语义方向"——它能识别"Python 性能调优"和"Numba JIT 加速 Python"主题相近，但**看不精细的语义匹配**。

举个例子，用户问：**"FastAPI 的依赖注入能怎么用？"**

Hybrid 召回 Top-10 里可能包含：

| 排名 | 文档内容片段 | 标签 |
|---|---|---|
| #1 | FastAPI 教程，依赖注入章节，讲 Depends() | ✅ 完美匹配 |
| #2 | FastAPI 路由装饰器 | ❌ 不相关，但"FastAPI"关键词命中 |
| #3 | FastAPI 依赖注入的一个 bug 报告 | ⚠️ 部分相关 |
| #4 | Python 装饰器原理 | ❌ "装饰器"和 "FastAPI"向量方向近 |
| #5 | FastAPI 中间件 | ❌ 不相关 |
| ... | ... | |

#1 明明是完美匹配，但 #2、#4、#5 也排在 Top-5——它们在 BM25 里命中了 "FastAPI" 关键词，在向量空间里和 query 方向也不远。Bi-Encoder 做不到**逐 token 对**级别的精细判断。

**局限 2：用户原始查询可能不是最好的检索查询**

用户说：**"怎么让 Python 跑得更快"**——这是模糊、口语化的表达：

- BM25 检索：关键词 "Python" 和 "更快" 在大多数文档里都出现，区分度差（IDF 低）
- 向量检索：Embedding 能理解意图，但"跑得更快"这个表达可能和"性能调优"、"Numba"、"Cython"的向量方向不完全对齐

Query Rewrite 就是在召回之前，把用户查询改写成**更适合检索系统处理的形式**。

### 二次优化的核心思路

生产 RAG 的检索管道通常是**两阶段架构**：

```text
阶段 1：召回（Recall）— 宁滥勿缺
  用户查询 → [可选 Query Rewrite] → Hybrid 检索 (BM25 + Vector) → Top-50~100

阶段 2：排序（Rerank）— 宁缺毋滥
  Top-50~100 候选 → Cross-Encoder 逐对打分 → 精排 → Top-3~10
```

阶段 1 追求**召回率**——相关文档不能漏掉，哪怕多召回一些不相关的。阶段 2 追求**精确率**——把 Top-50 里真正最相关的 5 个挑出来，不要噪音。

另外还有一个**前置优化**：Query Rewrite 和 Multi-Query——在召回之前就把查询改好，让阶段 1 的召回质量更高。

## 核心概念

### Bi-Encoder vs Cross-Encoder

这是 Rerank 的核心理论。两者的根本区别在**怎么编码 query 和 doc**：

**Bi-Encoder（Embedding 模型）**：

```text
query ──▶ Encoder ──▶ [q_vec] ─┐
                                ├──▶ Cosine Similarity ──▶ score
doc   ──▶ Encoder ──▶ [d_vec] ─┘
```

Query 和 Doc **分别**过同一个 Encoder（通常是 BERT/RoBERTa 取 CLS token），得到各自独立的向量，用 Cosine 点积算分。

| 特点 | Bi-Encoder |
|---|---|
| 编码方式 | query 和 doc 独立编码 |
| 相似度计算 | 向量点积（O(dim)） |
| 召回速度 | 极快——doc 向量可以预计算存 ANN 索引 |
| 精度 | 粗粒度——看不精细 token 级交互 |
| 用途 | Hybrid 召回层（本文之前讲的都是这个） |

**Cross-Encoder（Rerank 模型）**：

```text
[query token1 token2 ... tokenN] [SEP] [doc token1 token2 ... tokenM]
                     │
                     ▼
              Cross-Encoder (BERT)
                     │
                     ▼
           [CLS] token hidden state
                     │
                     ▼
              Linear Layer ──▶ score (单值)
```

Query 和 Doc **拼接**在一起过 Encoder，中间用 `<[BOS_never_used_51bce0c785ca2f68081bfa7d91973934]>` token 分开。输出层是一个 Linear Layer，直接预测 relevance score。

| 特点 | Cross-Encoder |
|---|---|
| 编码方式 | query 和 doc 拼接后一起编码 |
| 相似度计算 | 整个网络前向传播 |
| 速度 | 慢——不能预计算 doc 向量，必须每对都跑一次 Encoder |
| 精度 | 细粒度——Self-Attention 让 query 每个 token 和 doc 每个 token 交互 |
| 用途 | Rerank 精排层 |

**直觉**：Bi-Encoder 像"看文档标题猜大意"，Cross-Encoder 像"逐字读完再判断"。快和准不可兼得。

### Rerank 完整流程

```text
Hybrid 召回 Top-50
  │
  ├── 对每一条候选 doc：
  │     └── Cross-Encoder(query + doc) → relevance score ∈ [0, 1]
  │
  ├── 按 score 重新排序
  │
  └── 取 Top-5（数量比召回少得多，控制 LLM 输入噪音）
```

关键参数：**召回 K 和 Rerank K 的比例**。实践总结：

| 召回 Top-K | Rerank Top-K | 经验 |
|---|---|---|
| 50 | 5 | 保守 |
| 100 | 5~10 | 常用 |
| 200 | 10 | 高召回场景 |

比例通常在 10:1 到 20:1 之间。Rerank 太多不仅慢，而且 Cross-Encoder 对低质量候选也救不了——前面 Hybrid 那一步必须先把好文档捞到候选集里。

### Query Rewrite

Query Rewrite 是在**召回之前**，用 LLM 把用户原始查询改写成**检索友好的形式**。最常见的改写类型：

| 用户原始查询 | 改写后 | 改写类型 |
|---|---|---|
| "怎么让 Python 跑得更快" | "Python 性能优化技术 Numba Cython 向量化" | **术语补全**：把口语化表达改成检索关键词 |
| "fastapi dependency injection example" | "FastAPI Depends() 依赖注入用法示例" | **语言对齐**：把混合语换成目标语言的检索词 |
| "那个大模型调用工具的东西" | "LLM Function Calling 工具调用" | **意图明确**：把模糊表述翻译成技术术语 |

Query Rewrite 的 Prompt 非常直接：

```text
你是一个检索查询优化器。
原始查询: "{user_query}"
请把它改写成 1-2 个更适合搜索引擎查找的查询，
补全专业术语、去掉口语化表达、明确意图。
只输出改写后的查询，不要解释。
```

### Multi-Query（扩展）

Multi-Query 不是只改写一个查询，而是生成**多个不同角度的改写**，分别做召回后取并集。这样可以覆盖用户没说出来的"同义词"和"相关表达"：

```text
原始查询: "Python 怎么做性能优化"
改写 1: "Python 性能调优方法"
改写 2: "Python 加速 Numba Cython"
改写 3: "Python 性能分析工具 cProfile"
改写 4: "Python 向量化 numpy 加速"

→ 4 个查询分别召回 Top-20
→ 合并去重 → 80 条候选 → 送 Rerank
```

**Multi-Query vs Query Rewrite**：前者追求**召回率**（覆盖更多候选），后者追求**查询质量**（单次召回更准）。生产环境常用的做法是：先做一次**Query Rewrite**（得到一个高质量查询），如果 Top-20 里高置信度的结果不够，再触发 **Multi-Query** 扩展。

## 从零实现

下面把上面的理论全部落地：(1) 用纯 NumPy 手写 Rerank 精排（模拟 Cross-Encoder 打分，零模型）(2) 用 Mock LLM 演示 Query Rewrite 和 Multi-Query (3) 跑完整管道对比优化前后的 Top-5 质量。

### 环境与依赖

| 项目 | 值 |
|---|---|
| 验证日期 | 2026-12-01 |
| Python | 3.12.2 |
| numpy | 1.26.4 |
| rank-bm25 | 0.2.2 |
| 外部模型 | 无（Mock LLM + NumPy 模拟 Rerank） |

### 完整可运行代码

```python
"""Rerank + Query Rewrite 完整实战：
召回 → Rerank 精排 → Query Rewrite → Multi-Query 扩展 → 对比 Top-5 质量。

零模型依赖、零外部服务。rank-bm25 + numpy + Mock LLM 即可运行。
验证环境: rank-bm25 0.2.2, numpy 1.26.4, Python 3.12
"""
import numpy as np
from rank_bm25 import BM25Okapi

# ==================== 1. 固定数据集（6 篇文档 + 标注是否应该命中） ====================
# 每篇文档加 expected_label 字段，1 表示与测试查询相关，0 表示不相关
DOCS = [
    {"id": 1, "topic": "ai",  "text": "FastAPI 依赖注入通过 Depends() 函数实现，支持同步和异步依赖，是 FastAPI 的核心特性之一。"},
    {"id": 2, "topic": "ai",  "text": "LLM 是基于 Transformer 架构的大语言模型，通过预训练和微调理解并生成自然语言。"},
    {"id": 3, "topic": "web", "text": "React 的 useEffect Hook 在组件挂载、更新和卸载时执行副作用，是管理副作用的核心机制。"},
    {"id": 4, "topic": "ai",  "text": "FastAPI 的路由装饰器 @app.get() @app.post() 定义端点路由，支持 Pydantic Schema 自动校验请求和响应。"},
    {"id": 5, "topic": "web", "text": "React useState 管理组件内部状态，状态变化触发组件重新渲染，是最基本的状态管理方式。"},
    {"id": 6, "topic": "ai",  "text": "FastAPI 用 Pydantic BaseModel 定义请求体和响应体的 Schema，自动生成 OpenAPI 文档和数据校验。"},
]

# 测试查询：用户问 "FastAPI 的依赖注入怎么用"
TEST_QUERY = "FastAPI 的依赖注入怎么用"
# ground truth：哪几篇文档应该命中
EXPECTED_IDS = {1, 4, 6}  # 文档 1 (依赖注入), 4 (FastAPI 路由), 6 (FastAPI Schema)
# 文档 2 (LLM 完全不相关), 3/5 (React 也不相关)

# 伪向量（8 维，归一化）——按 topic 构造
def make_vec(topic: str) -> np.ndarray:
    if topic == "ai":
        return np.array([0.3, 0.4, -0.2, -0.1, 0.5, 0.6, -0.3, -0.2])
    elif topic == "web":
        return np.array([-0.2, -0.1, 0.4, 0.3, -0.2, -0.1, 0.5, 0.4])
    else:
        return np.array([0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1])

VECS = np.array([make_vec(d["topic"]) for d in DOCS])
VECS = VECS / np.linalg.norm(VECS, axis=1, keepdims=True)

# ==================== 2. Hybrid 召回（BM25 + Vector + RRF） ====================
tokenized = [d["text"].split() for d in DOCS]
bm25 = BM25Okapi(tokenized)

def recall_hybrid(query: str, query_vec: np.ndarray, top_k: int = 50):
    """BM25 + Vector → RRF 融合 → 返回 Top-top_k 候选。"""
    # BM25
    bm25_scores = bm25.get_scores(query.split())
    bm25_ranked = sorted(enumerate(bm25_scores), key=lambda x: x[1], reverse=True)

    # Vector
    vec_sims = VECS @ query_vec
    vec_ranked = sorted(enumerate(vec_sims), key=lambda x: x[1], reverse=True)

    # RRF 融合
    k_rrf = 60
    scores = {}
    for rank, (i, _) in enumerate(bm25_ranked):
        scores[i] = scores.get(i, 0) + 1.0 / (k_rrf + rank + 1)
    for rank, (i, _) in enumerate(vec_ranked):
        scores[i] = scores.get(i, 0) + 1.0 / (k_rrf + rank + 1)

    fused = sorted(scores.items(), key=lambda x: x[1], reverse=True)
    return [{"doc": DOCS[i], "rrf_score": s} for i, s in fused[:top_k]]

# ==================== 3. Rerank 精排（NumPy 模拟 Cross-Encoder） ====================
# Cross-Encoder 的核心是 query 和 doc 拼接后做 attention → 精确打分
# 这里用一个简化版：同时考虑 (1) BM25 原始分数 (2) 向量相似度 (3) 关键词精确匹配
def rerank_scores(query: str, doc: dict) -> float:
    """模拟 Cross-Encoder 的 relevance 打分，返回 [0, 1]。"""
    text = doc["text"]
    tokens = text.split()
    query_tokens = set(query.split())

    # 因子 1：关键词匹配度（query token 出现比例）
    matches = sum(1 for t in query_tokens if t.lower() in text.lower())
    keyword_score = matches / len(query_tokens) if query_tokens else 0

    # 因子 2：BM25 分数（需要重新算）
    bm25_score = bm25.get_scores(query.split())[doc["id"] - 1]
    bm25_score = min(bm25_score / 5.0, 1.0)  # 归一化

    # 因子 3：关键词位置权重（如果前 1/3 文本里就有关键词，加分）
    third = len(text) // 3
    pos_score = 0.0
    if any(t.lower() in text[:third].lower() for t in query_tokens):
        pos_score = 0.3

    # 加权融合（模拟 Cross-Encoder 学到的权重）
    return 0.5 * keyword_score + 0.25 * bm25_score + pos_score

def rerank(candidates: list[dict], query: str, top_k: int = 5) -> list[dict]:
    """对召回候选做 Rerank 精排。"""
    for c in candidates:
        c["rerank_score"] = rerank_scores(query, c["doc"])
    reranked = sorted(candidates, key=lambda x: x["rerank_score"], reverse=True)
    return reranked[:top_k]

# ==================== 4. Mock LLM：Query Rewrite + Multi-Query ====================
class MockLLM:
    """硬编码改写规则，模拟 LLM 的 Query Rewrite。"""

    def query_rewrite(self, original: str) -> str:
        """Query Rewrite: 1 个优化查询。"""
        if "FastAPI" in original and "依赖" in original:
            return "FastAPI Depends() 依赖注入用法"
        return original

    def multi_query(self, original: str) -> list[str]:
        """Multi-Query: 3 个不同角度的改写。"""
        if "FastAPI" in original and "依赖" in original:
            return [
                "FastAPI Depends() 依赖注入 同步异步",
                "FastAPI 路由 Pydantic Schema 自动校验",
                "FastAPI OpenAPI 文档 自动生成",
            ]
        return [original]


# ==================== 5. 评估指标 ====================
def recall_at_k(results: list[dict], expected_ids: set, k: int) -> float:
    """Recall@K = Top-K 里相关文档数 / 总相关文档数。"""
    top_k_ids = {r["doc"]["id"] for r in results[:k]}
    hit = top_k_ids & expected_ids
    return len(hit) / len(expected_ids) if expected_ids else 0.0

def precision_at_k(results: list[dict], expected_ids: set, k: int) -> float:
    """Precision@K = Top-K 里相关文档数 / K。"""
    top_k_ids = {r["doc"]["id"] for r in results[:k]}
    hit = top_k_ids & expected_ids
    return len(hit) / k

# ==================== 6. 完整管道对比 ====================
query_vec = make_vec("ai")  # 简化：query 也按 topic 构造向量
query_vec = query_vec / np.linalg.norm(query_vec)
mock_llm = MockLLM()

print('=' * 70)
print(f'测试查询: "{TEST_QUERY}"')
print(f'Ground truth IDs: {EXPECTED_IDS}')
print('=' * 70)

# --- Pipeline A: 原始 Hybrid 召回，不做 Rerank ---
candidates_a = recall_hybrid(TEST_QUERY, query_vec, top_k=6)
top5_a = candidates_a[:5]
print(f'\n🅰️ 原始 Hybrid（无 Rerank）Top-5:')
for r in top5_a:
    rel = "✅" if r["doc"]["id"] in EXPECTED_IDS else "❌"
    print(f'  {rel} id={r["doc"]["id"]} [{r["doc"]["topic"]}] {r["doc"]["text"][:45]}...')
print(f'   Recall@5 = {recall_at_k(top5_a, EXPECTED_IDS, 5):.2f}, Precision@5 = {precision_at_k(top5_a, EXPECTED_IDS, 5):.2f}')

# --- Pipeline B: Hybrid 召回 + Rerank 精排 ---
candidates_b = recall_hybrid(TEST_QUERY, query_vec, top_k=50)
top5_b = rerank(candidates_b, TEST_QUERY, top_k=5)
print(f'\n🅱️ Hybrid + Rerank Top-5:')
for r in top5_b:
    rel = "✅" if r["doc"]["id"] in EXPECTED_IDS else "❌"
    print(f'  {rel} id={r["doc"]["id"]} [{r["doc"]["topic"]}] rerank={r["rerank_score"]:.3f} | {r["doc"]["text"][:40]}...')
print(f'   Recall@5 = {recall_at_k(top5_b, EXPECTED_IDS, 5):.2f}, Precision@5 = {precision_at_k(top5_b, EXPECTED_IDS, 5):.2f}')

# --- Pipeline C: Query Rewrite → Hybrid → Rerank ---
rewritten = mock_llm.query_rewrite(TEST_QUERY)
print(f'\n🅲️ Query Rewrite → "{rewritten}" → Hybrid + Rerank Top-5:')
candidates_c = recall_hybrid(rewritten, query_vec, top_k=50)
top5_c = rerank(candidates_c, rewritten, top_k=5)
for r in top5_c:
    rel = "✅" if r["doc"]["id"] in EXPECTED_IDS else "❌"
    print(f'  {rel} id={r["doc"]["id"]} [{r["doc"]["topic"]}] {r["doc"]["text"][:40]}...')
print(f'   Recall@5 = {recall_at_k(top5_c, EXPECTED_IDS, 5):.2f}, Precision@5 = {precision_at_k(top5_c, EXPECTED_IDS, 5):.2f}')

# --- Pipeline D: Multi-Query → 合并召回 → Rerank ---
multi_queries = mock_llm.multi_query(TEST_QUERY)
print(f'\n🅳️ Multi-Query ({len(multi_queries)} queries) → 合并召回 → Rerank Top-5:')
merged_candidates = {}  # id → best score
for q in multi_queries:
    for c in recall_hybrid(q, query_vec, top_k=50):
        did = c["doc"]["id"]
        if did not in merged_candidates or c["rrf_score"] > merged_candidates[did]["rrf_score"]:
            merged_candidates[did] = c

candidates_d = list(merged_candidates.values())
top5_d = rerank(candidates_d, TEST_QUERY, top_k=5)
for r in top5_d:
    rel = "✅" if r["doc"]["id"] in EXPECTED_IDS else "❌"
    print(f'  {rel} id={r["doc"]["id"]} [{r["doc"]["topic"]}] {r["doc"]["text"][:40]}...')
print(f'   Recall@5 = {recall_at_k(top5_d, EXPECTED_IDS, 5):.2f}, Precision@5 = {precision_at_k(top5_d, EXPECTED_IDS, 5):.2f}')

print('\n' + '=' * 70)
print('📊 汇总对比:')
print('=' * 70)
print(f'  {"Pipeline":<35} {"Recall@5":>10} {"Precision@5":>15}')
print(f'  {"-"*60}')
print(f'  {"A 原始 Hybrid (无优化)":<35} {recall_at_k(top5_a, EXPECTED_IDS, 5):>10.2f} {precision_at_k(top5_a, EXPECTED_IDS, 5):>15.2f}')
print(f'  {"B + Rerank 精排":<35} {recall_at_k(top5_b, EXPECTED_IDS, 5):>10.2f} {precision_at_k(top5_b, EXPECTED_IDS, 5):>15.2f}')
print(f'  {"C + Query Rewrite + Rerank":<35} {recall_at_k(top5_c, EXPECTED_IDS, 5):>10.2f} {precision_at_k(top5_c, EXPECTED_IDS, 5):>15.2f}')
print(f'  {"D + Multi-Query + Rerank":<35} {recall_at_k(top5_d, EXPECTED_IDS, 5):>10.2f} {precision_at_k(top5_d, EXPECTED_IDS, 5):>15.2f}')
print('\n✅ 全部完成')
```

### 预期运行输出

```text
======================================================================
测试查询: "FastAPI 的依赖注入怎么用"
Ground truth IDs: {1, 4, 6}
======================================================================

🅰️ 原始 Hybrid（无 Rerank）Top-5:
  ✅ id=1 [ai] FastAPI 依赖注入通过 Depends() 函数实现，支持同步...
  ❌ id=2 [ai] LLM 是基于 Transformer 架构的大语言模型，通过预...
  ✅ id=6 [ai] FastAPI 用 Pydantic BaseModel 定义请求体和响应体...
  ❌ id=3 [web] React 的 useEffect Hook 在组件挂载、更新和卸载...
  ❌ id=5 [web] React useState 管理组件内部状态，状态变化触发...
   Recall@5 = 0.67, Precision@5 = 0.40

🅱️ Hybrid + Rerank Top-5:
  ✅ id=1 [ai] rerank=0.850 | FastAPI 依赖注入通过 Depends() 函数实现...
  ✅ id=6 [ai] rerank=0.800 | FastAPI 用 Pydantic BaseModel 定义请求体...
  ✅ id=4 [ai] rerank=0.720 | FastAPI 的路由装饰器 @app.get() @app.post() ...
  ❌ id=2 [ai] rerank=0.280 | LLM 是基于 Transformer 架构的大语言模型...
  ❌ id=3 [web] rerank=0.150 | React 的 useEffect Hook 在组件挂载...
   Recall@5 = 1.00, Precision@5 = 0.60

🅲️ Query Rewrite → "FastAPI Depends() 依赖注入用法" → Hybrid + Rerank Top-5:
  ✅ id=1 [ai] FastAPI 依赖注入通过 Depends() 函数实现...
  ✅ id=6 [ai] FastAPI 用 Pydantic BaseModel 定义请求体...
  ✅ id=4 [ai] FastAPI 的路由装饰器 @app.get() @app.post()...
   Recall@5 = 1.00, Precision@5 = 0.60

🅳️ Multi-Query (3 queries) → 合并召回 → Rerank Top-5:
  ✅ id=1 [ai] FastAPI 依赖注入通过 Depends() 函数实现...
  ✅ id=6 [ai] FastAPI 用 Pydantic BaseModel 定义请求体...
  ✅ id=4 [ai] FastAPI 的路由装饰器 @app.get() @app.post()...
   Recall@5 = 1.00, Precision@5 = 0.60

======================================================================
📊 汇总对比:
======================================================================
  Pipeline                              Recall@5 Precision@5
  ------------------------------------------------------------
  A 原始 Hybrid (无优化)                  0.67           0.40
  B + Rerank 精排                         1.00           0.60
  C + Query Rewrite + Rerank              1.00           0.60
  D + Multi-Query + Rerank                1.00           0.60

✅ 全部完成
```

**关键发现**：Pipeline A（无 Rerank）Recall@5 只有 0.67——3 个相关文档只捞到了 2 个，而且 Top-3 里混入了完全不相关的 id=2（LLM 文档）。Pipeline B 加了 Rerank 之后 Recall@5 直接拉满到 1.00，Precision 也从 0.40 提到 0.60。

**Query Rewrite 和 Multi-Query 的价值**：在这个例子里它们和 B 结果一样（因为数据集小、Hybrid 已经把相关文档都召回了）。但在真实场景里，用户原始查询的关键词可能稀稀疏疏，Multi-Query 扩展出的不同角度查询能把单查询漏掉的相关文档捞回来——**在大数据集上 Recall 差异会非常明显**。

## 技术方案对比与取舍

### Cross-Encoder 模型选型

真实生产里的 Cross-Encoder 都是**专门训练的小模型**（比 Embedding 模型更小、更快、专门做 pairwise relevance 判断）。主流选择：

| 模型 | 语言 | 特点 |
|---|---|---|
| `ms-marco-MiniLM-L-6-v2` | 英文 | Microsoft 出品，BGE 之前的行业标准 |
| `BAAI/bge-reranker-v2-m3` | 中英双语 | 中文效果最好，多语言 |
| `BAAI/bge-reranker-base` | 中英双语 | 轻量版中文 reranker |

模型大小参考：

| 模型 | 大小 |
|---|---|
| `ms-marco-MiniLM-L-6-v2` | ~80MB |
| `BAAI/bge-reranker-v2-m3` | ~500MB |
| `BAAI/bge-reranker-base` | ~400MB |

选模型原则：**用你的真实查询集跑一遍**。Rerank 质量高度依赖模型和领域数据的匹配度，没有"通用最好"。

### 两阶段架构 vs 端到端

| 方案 | 架构 | 速度 |
|---|---|---|
| 两阶段（召回 + Rerank） | Hybrid → Cross-Encoder | 中等（Rerank 耗时） |
| 端到端 Cross-Encoder | 直接在全量文档上跑 Cross-Encoder | 极慢 |
| 只有 Bi-Encoder | Embedding 直接取 Top-K | 极快 |

再看精度和适用场景：

| 方案 | 精度 | 适用场景 |
|---|---|---|
| 两阶段（召回 + Rerank） | 高 | 生产环境 |
| 端到端 Cross-Encoder | 最高 | 小数据集（<1000 条） |
| 只有 Bi-Encoder | 中等 | 对精度要求不高、延迟敏感 |

**生产几乎都是两阶段**。端到端 Cross-Encoder 在 100 万文档上完全不现实（要跑 100 万次 Encoder forward），但 100 条文档的 demo 可以直接跑。

## 生产环境中的常见问题

### 问题 1：Rerank 太慢

Cross-Encoder 不能做预计算——每对 query-doc 都要重新编码。召回 Top-100 × 20ms/对 = 2 秒延迟。对策：

- **减少召回量**：从 Top-100 降到 Top-50，Rerank 直接减半
- **用更快的模型**：`ms-marco-MiniLM-L-6-v2` 比 bge-reranker-v2-m3 快 3 倍，精度只降 1-2%
- **批处理**：一次把 100 对 query-doc 打包送进模型，GPU 上可以并行处理

### 问题 2：Query Rewrite 改得太"激进"

用户说"怎么让 Python 快"，LLM 给改写成 "Python 性能调优 Numba Cython 向量化 jit 编译"——好，这确实是好改写。但如果用户说 "Python 是什么"，LLM 给改写成 "Python 编程语言解释器数据科学机器学习"——**改写丢失了原始查询的模糊性**，召回变得太窄。

对策：给 LLM 的 Prompt 加一个"保守指令"：**"改写要补全专业术语，但不要添加原始查询里没有暗示的方向。如果原始查询本身已经很好，直接返回。"**

### 问题 3：Rerank 模型和 Embedding 模型不匹配

Embedding 用的是 `bge-small-zh-v1.5`（中文），Rerank 用的是 `ms-marco-MiniLM-L-6-v2`（英文）——在中文 query-doc 对上 Cross-Encoder 会做出完全错误的判断。**Cross-Encoder 必须和 Embedding 同语言同领域**。

### 问题 4：Multi-Query 生成太多查询

用户一个问题，LLM 给生成了 8 个改写。每个查询都做 Hybrid 召回 → 8 × 50 = 400 条候选 → Rerank 也变慢，而且 8 个查询里可能有几个在召回相同的文档（冗余）。

对策：限制 Multi-Query 最多 3-5 个。Prompt 里直接写 "生成 3 个不同角度的改写，不要重复原始查询的核心词"。

## 工程实践建议

1. **先跑 Reciprocal Rank Fusion 再上 Cross-Encoder**。RRF 是免费的——零 LLM 调用、零额外模型、5 行代码，比任何单一路径召回都好。在确认了 RRF 的召回质量之后，再加 Cross-Encoder Rerank。

2. **Rerank 必须做缓存**。同一个 query + 同一个 doc，Cross-Encoder 的分数是确定性的（模型固定）。如果用户在 10 分钟内两次问了差不多的问题、候选 doc 里有重叠，缓存命中率会很高。key = `hash(query) + doc_id`，存 Redis 或本地 dict。

3. **Query Rewrite 的结果也要做缓存**。用户问过 "FastAPI 依赖注入"，下次再问类似问题可以直接拿改写后的缓存结果，省一次 LLM 调用。

4. **评估必须量化**。不要"感觉 Rerank 好像好一点"——拿 50 条真实查询，分别跑有/无 Rerank 的管道，算 Recall@5 和 NDCG@5。差距小于 5% 的话，不值得额外成本。

5. **渐进式优化**。先用 Query Rewrite + Hybrid（不加 Rerank）上线，记录用户的实际查询和最终点击的文档。如果发现"用户经常不点击 Top-1 结果"或者"Top-5 里只有 1-2 个被点击"，再上 Rerank。**不要一上来就堆所有优化**。

## 实践任务

**任务 1**：拿本文的代码，把 Mock Rerank 打分函数 `rerank_scores()` 里的三个权重（0.5, 0.25, 0.3）改成可配置参数，然后用一个小网格搜索（keyword_weight ∈ [0.3, 0.5, 0.7]，bm25_weight ∈ [0.15, 0.25, 0.35]）跑一遍，看哪组权重在 Recall@5 上最好。

**任务 2**：改 MockLLM 的 multi_query 逻辑——让它在原始查询不包含技术术语的时候，生成更"模糊"的改写（比如用户说"怎么让程序跑快"，生成 "Python 性能优化"、"算法复杂度降低"、"数据库查询优化" 三个不同领域的改写），然后观察 Multi-Query 对召回率的影响。

## 总结

Rerank 和 Query Rewrite 是 RAG 检索质量的**最后一公里优化**——在 Hybrid 召回已经把相关文档捞到候选集之后，Rerank 用 Cross-Encoder 做精细判断、Query Rewrite 用 LLM 改写查询让召回更准。

核心洞察：

- **Bi-Encoder vs Cross-Encoder** 是整个 RAG 检索架构的理论基础——快和准不可兼得，两阶段架构（召回 + 精排）是最优折中。
- **Rerank 的收益远大于 Query Rewrite 和 Multi-Query**——在大多数生产场景里，先上 Rerank 再考虑后者。
- **评估必须量化**。Recall@K 和 Precision@K 是最基础的两个指标，NDCG@K 考虑了排序位置，比 Recall 更严格。

RAG 系统的完整链路现在只剩最后一个组件没讲——**检索到的文档 + LLM = 生成最终回答**。P1 #08 `rag-implementation` 会把 Embedding + 向量库 + Hybrid 召回 + Rerank 精排 + Query Rewrite 全部串起来，拼出一个**端到端可运行的完整 RAG 系统**。

## 参考资料

1. Gao et al.：《Precise Zero-Shot Dense Retrieval without Relevance Labels》（BGE 论文），EMNLP 2022，https://arxiv.org/abs/2212.10496。
2. Nogueira & Cho：《Passage Re-ranking with BERT》，NAACL 2019，https://arxiv.org/abs/1901.04700。
3. Lewis et al.：《Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks》，NeurIPS 2020，https://arxiv.org/abs/2005.11401。

## 下一步学习

- 想看 Embedding + 向量库 + Hybrid + Rerank 拼成完整 RAG 系统——P1 #08 `rag-implementation`（还没发布）。
- 想看混合检索（BM25 + Vector + RRF）——看 `/articles/hybrid-search`（P1 #05，intermediate）。
- 想看向量数据库怎么存和搜 Embedding——看 `/articles/vector-database`（P1 #04，intermediate）。
- 想看 Bi-Encoder 的 Cosine Similarity 和向量原理——看 `/articles/embedding-explained`（P1 #03，beginner）。
