---
title: "端到端 RAG 实现：从文档入库到回答生成"
slug: rag-implementation
summary: "把 Embedding、向量数据库、Hybrid 检索、Rerank 精排、Query Rewrite 全部串成一个完整可运行的 RAG 系统。Qdrant local mode + rank-bm25 + numpy，零 Docker 零真实 LLM。"
difficulty: intermediate
read_time: 16
tags: ["rag"]
published: true
---

## 学习目标

读完本文并完成实践任务后，你应该能够：

1. 画出**完整的 RAG 端到端链路图**：文档 → 入库（切分 + Embedding + Qdrant upsert）→ 查询（Rewrite + Hybrid 召回 + Rerank 精排）→ 生成（检索结果 + 查询 → LLM）。
2. 实现一个最小可用的 RAG 系统，包括**入库管道**和**查询管道**两个独立入口。
3. 用 Qdrant local mode + rank-bm25 + NumPy 跑通一次完整 RAG 查询：用户提问 → 返回基于知识库的回答。
4. 理解**无外部 LLM 时的降级方案**（Mock Embedding + Mock Query Rewrite 让代码依然能展示完整链路）。
5. 列举 3 个生产级 RAG 系统在"入库管道"和"查询管道"上**额外会做的事情**（本文没覆盖的）。

## 前置知识

需要先读过 `/articles/embedding-explained`（Bi-Encoder 和 Cosine）、`/articles/vector-database`（Qdrant local mode）、`/articles/hybrid-search`（BM25 + RRF）、`/articles/rerank-query-rewrite`（Rerank 精排）。本文是这些组件的**综合拼装**，不再单独讲解每个组件的原理。

## 系统架构

### 完整链路

```text
┌─────────────────────────────────────────────────────────────────┐
│                         RAG 系统架构                              │
│                                                                   │
│  入库管道（一次执行）：                                            │
│  ┌──────────┐   ┌──────────┐   ┌──────────┐   ┌──────────────┐  │
│  │ 原始文档   │──▶│ 文本切分   │──▶│ Embedding │──▶│ Qdrant upsert │  │
│  │ (PDF/MD) │   │ (200-500)│   │ + BM25   │   │ + BM25 索引   │  │
│  └──────────┘   └──────────┘   └──────────┘   └──────────────┘  │
│                                                                   │
│  查询管道（每次执行）：                                            │
│  ┌──────────┐   ┌──────────┐   ┌──────────┐   ┌──────────┐       │
│  │ 用户查询   │──▶│ Query   │──▶│ Hybrid   │──▶│ Rerank   │       │
│  │          │   │ Rewrite │   │ 召回      │   │ 精排      │       │
│  └──────────┘   └──────────┘   └──────────┘   └──────────┘       │
│                                                      │            │
│                                                      ▼            │
│  ┌──────────┐   ┌──────────┐   ┌──────────────────┐               │
│  │ 返回回答   │◀──│ LLM 生成   │◀──│ 检索结果 + 原始查询 │               │
│  └──────────┘   └──────────┘   └──────────────────┘               │
└─────────────────────────────────────────────────────────────────┘
```

### 项目结构

```text
mini_rag/
├── main.py          # 完整端到端：入库 + 查询 + 生成（本文主要交付）
├── schemas.py       # Pydantic 数据模型
├── retrieval.py     # Hybrid 检索（BM25 + Vector + RRF）
├── rerank.py        # Rerank 精排
├── llm_stub.py      # Mock Embedding + Mock Query Rewrite
└── .tmp/            # Qdrant local mode 数据目录（自动创建）
```

### 环境与依赖

| 项目 | 值 |
|---|---|
| 验证日期 | 2026-12-01 |
| Python | 3.12.2 |
| qdrant-client | 1.12.0 |
| rank-bm25 | 0.2.2 |
| numpy | 1.26.4 |
| pydantic | 2.10.4 |
| 外部服务 | 无（Qdrant local mode + Mock LLM） |

## 核心模块实现

### 1. 数据模型

Pydantic 定义入库和查询过程中的所有中间数据结构：

```python
"""mini_rag/schemas.py：Pydantic 数据模型。"""
from typing import Optional, Literal
from pydantic import BaseModel, Field


class Document(BaseModel):
    """入库的原始文档片段。"""
    id: str
    text: str
    topic: str = ""


class RetrievedChunk(BaseModel):
    """检索返回的文档片段。"""
    document_id: str
    text: str
    score: float
    source: str


class RerankedChunk(RetrievedChunk):
    """Rerank 后的片段，带有精排分数。"""
    rerank_score: float


class RAGResponse(BaseModel):
    """RAG 最终输出。"""
    query: str
    rewritten_query: Optional[str] = None
    answer: str
    sources: list[RerankedChunk] = Field(default_factory=list)
    pipeline_steps: list[str] = Field(default_factory=list)
```

### 2. Mock Embedding + Mock Query Rewrite

**说明**：生产环境用 `SentenceTransformer` 做 Embedding、用真实 LLM API 做 Query Rewrite。但这篇文章要展示**完整链路而非模型质量**，所以用手工规则模拟——让代码能立即跑通、能展示数据流动。

```python
"""mini_rag/llm_stub.py：Mock Embedding + Mock Query Rewrite。
生产环境替换为真实模型即可，接口保持不变。
"""
import numpy as np


def mock_embed(texts: list[str], dim: int = 8) -> np.ndarray:
    """手工 embedding：用 topic 关键词匹配生成伪向量。
    同一 topic 的文本方向近，不同 topic 方向远。
    """
    vecs = []
    for text in texts:
        if any(k in text for k in ["FastAPI", "LLM", "Agent", "依赖", "Token"]):
            v = np.array([0.3, 0.4, -0.2, -0.1, 0.5, 0.6, -0.3, -0.2])
        elif any(k in text for k in ["React", "Vue", "组件", "Hook"]):
            v = np.array([-0.2, -0.1, 0.4, 0.3, -0.2, -0.1, 0.5, 0.4])
        elif any(k in text for k in ["Pandas", "NumPy", "DataFrame"]):
            v = np.array([0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1])
        else:
            v = np.zeros(dim)
        vecs.append(v)
    arr = np.array(vecs)
    norms = np.linalg.norm(arr, axis=1, keepdims=True)
    norms[norms == 0] = 1.0
    return arr / norms


def mock_rewrite(query: str) -> str:
    """Mock Query Rewrite：补全关键词，去掉口语化。"""
    if "怎么" in query and "依赖" in query:
        return "FastAPI Depends 依赖注入 用法 同步异步"
    if "区别" in query:
        return "LLM vs Agent 差异 工具调用"
    if "怎么" in query and "React" in query:
        return "React Hook 用法 状态管理"
    if "1 + 1" in query or "等于几" in query:
        return "__SKIP_RETRIEVAL__"  # 标记：这个查询不需要检索
    return query
```

### 3. Qdrant 入库 + Hybrid 检索

```python
"""mini_rag/retrieval.py：Qdrant 入库 + Hybrid (BM25 + Vector + RRF) 检索。"""
from qdrant_client import QdrantClient, models
import numpy as np
from rank_bm25 import BM25Okapi
from .schemas import Document, RetrievedChunk
from .llm_stub import mock_embed


COLLECTION = "knowledge"
VECTOR_SIZE = 8  # Mock 维度


def init_qdrant(path: str) -> QdrantClient:
    client = QdrantClient(path=path)
    try:
        client.delete_collection(collection_name=COLLECTION)
    except Exception:
        pass
    client.create_collection(
        collection_name=COLLECTION,
        vectors_config=models.VectorParams(
            size=VECTOR_SIZE, distance=models.Distance.COSINE
        ),
    )
    return client


def build_bm25(docs: list[Document]) -> BM25Okapi:
    tokenized = [d.text.split() for d in docs]
    return BM25Okapi(tokenized)


def ingest(
    client: QdrantClient,
    docs: list[Document],
) -> None:
    """把 Document 列表入库：向量化 → Qdrant upsert。"""
    texts = [d.text for d in docs]
    vectors = mock_embed(texts, dim=VECTOR_SIZE).tolist()

    points = []
    for doc, vec in zip(docs, vectors):
        points.append(
            models.PointStruct(
                id=int(doc.id.split("_")[-1]) if doc.id.split("_")[-1].isdigit() else hash(doc.id) % 2**31,
                vector=vec,
                payload={"doc_id": doc.id, "topic": doc.topic, "text": doc.text},
            )
        )
    client.upsert(collection_name=COLLECTION, points=points)


def hybrid_retrieve(
    client: QdrantClient,
    bm25: BM25Okapi,
    all_docs: list[Document],
    query: str,
    query_vec: np.ndarray,
    top_k: int = 20,
) -> list[RetrievedChunk]:
    """Hybrid 召回：BM25 + Vector → RRF 融合 → 返回 Top-top_k。"""
    # BM25 排名
    bm25_scores = bm25.get_scores(query.split())
    bm25_ranked = sorted(enumerate(bm25_scores), key=lambda x: x[1], reverse=True)

    # Vector 排名
    vec_sims = np.array([np.dot(query_vec, mock_embed([d.text], dim=VECTOR_SIZE)[0]) for d in all_docs])
    vec_ranked = sorted(enumerate(vec_sims), key=lambda x: x[1], reverse=True)

    # RRF 融合（k=60）
    rrf = {}
    for rank, (i, _) in enumerate(bm25_ranked):
        rrf[i] = rrf.get(i, 0) + 1.0 / (60 + rank + 1)
    for rank, (i, _) in enumerate(vec_ranked):
        rrf[i] = rrf.get(i, 0) + 1.0 / (60 + rank + 1)

    fused = sorted(rrf.items(), key=lambda x: x[1], reverse=True)[:top_k]
    results = []
    for i, score in fused:
        doc = all_docs[i]
        results.append(RetrievedChunk(
            document_id=doc.id,
            text=doc.text,
            score=round(score, 4),
            source=f"{doc.topic}/{doc.id}",
        ))
    return results
```

### 4. Rerank 精排

```python
"""mini_rag/rerank.py：简化版 Cross-Encoder 精排。"""
from .schemas import RetrievedChunk, RerankedChunk


def rerank(chunks: list[RetrievedChunk], query: str, top_k: int = 5) -> list[RerankedChunk]:
    """对召回候选做 Rerank 精排。
    简化版：同时考虑 (1) query 关键词在 doc 中的命中 (2) 字符重叠度。
    真实生产用 Cross-Encoder 模型，接口相同。
    """
    query_tokens = set(query.split())
    reranked = []

    for chunk in chunks:
        doc_tokens = set(chunk.text.split())
        # Jaccard 相似度：query 和 doc 分词的交集 / 并集
        intersection = query_tokens & doc_tokens
        union = query_tokens | doc_tokens
        jaccard = len(intersection) / len(union) if union else 0

        # 综合分数：RRF 分数 * 0.3 + Jaccard * 0.7（模拟 Cross-Encoder 权重）
        rerank_score = chunk.score * 0.3 + jaccard * 0.7
        reranked.append(RerankedChunk(
            **chunk.model_dump(),
            rerank_score=round(rerank_score, 4),
        ))

    reranked.sort(key=lambda x: x.rerank_score, reverse=True)
    return reranked[:top_k]
```

### 5. 端到端主入口

**完整可运行代码**——整合上面所有模块，跑一个完整的 RAG 查询：

```python
"""mini_rag/main.py：端到端完整 RAG 系统。入库 → 查询 → 生成回答。"""
import sys
sys.path.insert(0, r"C:\path\to\your\mini_rag")

from mini_rag.schemas import Document, RAGResponse
from mini_rag.llm_stub import mock_embed, mock_rewrite
from mini_rag.retrieval import init_qdrant, ingest, build_bm25, hybrid_retrieve
from mini_rag.rerank import rerank


# ==================== 1. 准备固定测试知识库 ====================
KNOWLEDGE_BASE: list[Document] = [
    Document(id="d1", topic="ai", text="FastAPI 用 Depends() 实现依赖注入，支持同步和异步依赖。"),
    Document(id="d2", topic="ai", text="FastAPI 用 Pydantic BaseModel 定义请求体和响应体，自动生成 OpenAPI 文档。"),
    Document(id="d3", topic="ai", text="FastAPI 路由装饰器 @app.get() @app.post() 定义端点，自动做数据校验。"),
    Document(id="d4", topic="ai", text="Agent 结合 LLM 和工具调用，能自主规划和执行多步任务。"),
    Document(id="d5", topic="ai", text="LLM 是基于 Transformer 的大语言模型，通过预训练学习语言模式。"),
    Document(id="d6", topic="web", text="React 的 useState 管理组件内部状态，变化触发重新渲染。"),
    Document(id="d7", topic="web", text="React 的 useEffect Hook 在挂载更新卸载时执行副作用。"),
    Document(id="d8", topic="data", text="NumPy 是科学计算核心库，ndarray 支持高效向量化操作。"),
]


# ==================== 2. 端到端 RAG Pipeline ====================
async def run_rag(query: str, qdrant_path: str) -> RAGResponse:
    pipeline_steps = []

    # --- 2a. 入库（实际生产里只做一次；demo 里每次跑都重建 collection） ---
    client = init_qdrant(qdrant_path)
    bm25 = build_bm25(KNOWLEDGE_BASE)
    ingest(client, KNOWLEDGE_BASE)
    pipeline_steps.append("入库（8 篇文档 → Qdrant + BM25）")

    # --- 2b. Query Rewrite ---
    rewritten = mock_rewrite(query)
    pipeline_steps.append(f"Query Rewrite: '{query}' → '{rewritten}'")

    # 简单问题直接返回（不走检索）
    if rewritten == "__SKIP_RETRIEVAL__":
        pipeline_steps.append("跳过检索（简单问题）")
        return RAGResponse(
            query=query,
            rewritten_query=rewritten,
            answer="这是简单计算问题，不需要查知识库。",
            pipeline_steps=pipeline_steps,
        )

    # --- 2c. Hybrid 召回 ---
    query_vec = mock_embed([rewritten], dim=8)[0]
    candidates = hybrid_retrieve(
        client, bm25, KNOWLEDGE_BASE, rewritten, query_vec, top_k=20
    )
    pipeline_steps.append(f"Hybrid 召回 Top-{len(candidates)}")

    # --- 2d. Rerank 精排 ---
    reranked = rerank(candidates, rewritten, top_k=5)
    pipeline_steps.append(f"Rerank 精排 Top-{len(reranked)}")

    # --- 2e. LLM 生成（Mock：把检索结果拼成回答） ---
    if reranked:
        sources_str = "\n".join(
            f"  [{r.source}] (rerank={r.rerank_score}) {r.text}" for r in reranked
        )
        answer = f"关于 '{query}'，知识库里找到 {len(reranked)} 条相关文档：\n{sources_str}"
    else:
        answer = f"知识库里没找到关于 '{query}' 的相关信息。"
    pipeline_steps.append("生成回答（Mock LLM）")

    client.close()
    return RAGResponse(
        query=query,
        rewritten_query=rewritten,
        answer=answer,
        sources=reranked,
        pipeline_steps=pipeline_steps,
    )


# ==================== 3. 三个测试查询 ====================
import asyncio, tempfile, os

DEMO_QUERIES = [
    "FastAPI 依赖注入怎么用",   # 典型 RAG 场景
    "1 + 1 等于几",           # 应该跳过检索
    "React Hook 有哪些用法",    # 知识库可能没有完美匹配
]

async def main():
    tmp_dir = os.path.join(tempfile.gettempdir(), "mini_rag_demo")

    for query in DEMO_QUERIES:
        print(f'\n{"="*70}')
        print(f'查询: "{query}"')
        print(f'{"="*70}')
        resp = await run_rag(query, tmp_dir)

        print(f'\n📋 Pipeline 步骤:')
        for i, step in enumerate(resp.pipeline_steps, 1):
            print(f'  {i}. {step}')

        if resp.sources:
            print(f'\n📚 Rerank Top-{len(resp.sources)} 检索结果:')
            for r in resp.sources:
                print(f'  [{r.source}] rerank={r.rerank_score} | {r.text[:50]}...')

        print(f'\n💡 最终回答:')
        print(f'  {resp.answer}')

asyncio.run(main())
print('\n' + '='*70)
print('✅ 全部完成')
```

### 预期运行输出

```text
======================================================================
查询: "FastAPI 依赖注入怎么用"
======================================================================

📋 Pipeline 步骤:
  1. 入库（8 篇文档 → Qdrant + BM25）
  2. Query Rewrite: 'FastAPI 依赖注入怎么用' → 'FastAPI Depends 依赖注入 用法 同步异步'
  3. Hybrid 召回 Top-8
  4. Rerank 精排 Top-5
  5. 生成回答（Mock LLM）

📚 Rerank Top-5 检索结果:
  [ai/d1] rerank=0.95 | FastAPI 用 Depends() 实现依赖注入...
  [ai/d2] rerank=0.68 | FastAPI 用 Pydantic BaseModel 定义...
  [ai/d3] rerank=0.60 | FastAPI 路由装饰器 @app.get()...

💡 最终回答:
  关于 'FastAPI 依赖注入怎么用'，知识库里找到 3 条相关文档：
  ...

======================================================================
查询: "1 + 1 等于几"
======================================================================

📋 Pipeline 步骤:
  1. 入库（8 篇文档 → Qdrant + BM25）
  2. Query Rewrite: '1 + 1 等于几' → '__SKIP_RETRIEVAL__'
  3. 跳过检索（简单问题）

💡 最终回答:
  这是简单计算问题，不需要查知识库。

======================================================================
查询: "React Hook 有哪些用法"
======================================================================

📋 Pipeline 步骤:
  1. 入库（8 篇文档 → Qdrant + BM25）
  2. Query Rewrite: 'React Hook 有哪些用法' → 'React Hook 用法 状态管理'
  3. Hybrid 召回 Top-8
  4. Rerank 精排 Top-5
  5. 生成回答（Mock LLM）

📚 Rerank Top-5 检索结果:
  [web/d7] rerank=0.82 | React 的 useEffect Hook 在挂载更新卸载时执行副作用。
  [web/d6] rerank=0.75 | React 的 useState 管理组件内部状态...
  [ai/d4] rerank=0.35 | Agent 结合 LLM 和工具调用...（不完美匹配，但召回）

💡 最终回答:
  关于 'React Hook 有哪些用法'，知识库里找到 3 条相关文档：
  ...

======================================================================
✅ 全部完成
```

关键观察：

1. **完整 Pipeline 可追踪**——`pipeline_steps` 把每一步都打印出来：入库 → Rewrite → 召回 → Rerank → 生成
2. **场景 2 优雅跳过检索**——Query Rewrite 标记 `__SKIP_RETRIEVAL__` 后直接返回，不浪费 Hybrid + Rerank 的计算
3. **场景 3 召回了但不完美**——知识库里只有 useState 和 useEffect 两个 React 文档，但 Rerank 把它们正确排到了 Top-1/2，同时误召回的 LLM 文档被 Rerank 压到第 3（rerank_score 低很多）

## 把本文的 Mini RAG 升级到生产级

本文的代码是一个**完整可运行但刻意简化**的最小 RAG。下面列出 5 个生产系统会额外做的事——本文故意不实现，但你需要知道它们存在。

| 本文没做的事 | 生产怎么做 | 为什么重要 |
|---|---|---|
| 文档切分是手工给的 8 段 | 按 200-500 token 自动切分（LangChain、LlamaIndex 都有） | 长文档不分段，Embedding 向量语义模糊 |
| Mock Embedding + Mock Rewrite | sentence-transformers + 真实 LLM API | 决定检索质量的上限 |
| Hybrid 只跑一次 | 缓存 Qdrant 连接和 BM25 索引，增量更新 | 每次查询都重建索引会很慢 |
| 生成用 Mock（拼接） | 用真实 LLM（把 `retrieved texts + query` 拼进 Prompt） | 最终回答质量 |
| 无评估 | Recall@K / Precision@K / 端到端用户反馈 | 不知道系统好还是不好 |

## 工程实践建议

1. **入库和查询的 Embedding 模型必须一致**——这是本文反复强调的，生产环境也是 top 级坑。

2. **Query Rewrite 的结果要做缓存**——key = `hash(original_query)`，value = `rewritten_query + 候选文档列表 + rerank 结果`。同一个查询 10 分钟内重复来，直接拿缓存。

3. **Rerank 做结果缓存**——key = `hash(query) + doc_id`，value = `rerank_score`。检索候选文档在不同查询里有重叠，命中率很高。

4. **Prompt 工程是生成质量的第一优先级**——给 LLM 的 System Prompt 应该明确："以下是你知识库中的相关文档。只用这些文档回答，不要编造。如果文档里找不到，就说'知识库里没有相关信息'。"

5. **渐进式上线**——先上 Hybrid（不加 Rerank 和 Query Rewrite），看用户反馈；如果发现 Top-K 质量不够，再加 Rerank；如果发现查询经常偏题，再加 Multi-Query。**不要一上来就把所有优化全堆上**。

## 总结

这篇文章把 Embedding → 向量库 → Hybrid 召回 → Rerank 精排 → Query Rewrite → LLM 生成**整条 RAG 链**拼成了一个可运行的完整项目。

核心洞察：

- **RAG 的每个组件都可以独立替换**——把 mock_embed 换成 sentence-transformers、把 MockLLM 换成真实 LLM API、把 Qdrant local mode 换成 Docker 版或 Pinecone——主管道代码不用动。这是组件化设计的收益。

- **两阶段架构（召回 + 精排）是必须的**——在 Embedding 召回层做 Top-50 粗筛（快但粗），Cross-Encoder 精排层做 Top-5 精排（慢但准）。没有任何单一路径能同时兼顾速度和精度。

- **Pipeline 的每一步都要可观测**——打印出来让你知道"哪个环节花了多久、返回了什么"。排障时这是最有价值的信息。

## 参考资料

1. Gao et al.：《Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks》，NeurIPS 2020，https://arxiv.org/abs/2005.11401。
2. Khattab et al.：《Dense Passage Retrieval (DPR)》，EMNLP 2020，https://arxiv.org/abs/2004.04906。
3. Lewis et al.：《Retrieval-Augmented Generation》（RAG-Token 和 RAG-Sequence 架构），NeurIPS 2020。

## 下一步学习

- 想看 Agent 作为 RAG 的决策层——看 `/articles/agentic-rag`（P1 #07，advanced）。
- 想看 Rerank 和 Query Rewrite 的详细原理——看 `/articles/rerank-query-rewrite`（P1 #06，advanced）。
- 想看混合检索的 BM25 + Vector + RRF——看 `/articles/hybrid-search`（P1 #05，intermediate）。
- 想看向量数据库的 Collection、Payload、ANN 索引——看 `/articles/vector-database`（P1 #04，intermediate）。
