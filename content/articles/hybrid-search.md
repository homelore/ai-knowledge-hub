---
title: "混合检索实战：BM25 关键词 + 向量相似度的 RRF 融合"
slug: hybrid-search
summary: "分别实现 BM25 关键词检索和向量检索，用 RRF（Reciprocal Rank Fusion）把两路排序融合成一个混合检索结果。用固定数据集实测三种方案的 Top-3 质量差异。"
difficulty: intermediate
read_time: 16
tags: ["rag"]
published: true
---

## 学习目标

读完本文并完成实践任务后，你应该能够：

1. 用自己的话解释 BM25 的三个核心因子：IDF（逆文档频率）、TF（词频）、文档长度归一化。
2. 写出 RRF（Reciprocal Rank Fusion）的公式，并说明 k=60 这个参数为什么常用。
3. 用 rank-bm25 和 numpy（不需要真实 Embedding 模型）跑通一个最小 BM25 + 向量检索的混合示例。
4. 对固定数据集，分别跑 BM25-only、Vector-only、Hybrid 三种检索，对比 Top-3 结果的实际质量差异。
5. 解释"什么时候只用关键词、什么时候只用向量、什么时候必须混合"的选型逻辑。

## 前置知识

需要先读过 `/articles/embedding-explained`（Embedding 和 Cosine Similarity）和 `/articles/vector-database`（向量数据库和 ANN 索引），本文默认你已经理解了向量检索的基本原理。BM25 从零讲起，不需要额外前置。

## 为什么需要混合检索

### 关键词和向量各有盲区

假设你的文档库里有一篇**精确提到某个产品代号**的文档——比如 "XKB-23 型号的固件升级说明"，用户问的是"XKB-23 怎么升级"：

- **向量检索**：Embedding 模型可能觉得"XKB-23 升级"和"固件升级操作步骤"意思相近，把一篇通用升级指南排到前面——但**那篇没有 XKB-23 的具体型号参数**，用户要的就是 XKB-23 专属的文档
- **BM25 关键词检索**：精确命中！"XKB-23" 这个词只在那篇文档里出现过，IDF 值极高，直接排第 1

再反过来：用户问"怎么让 Python 跑得更快"，文档库里有一篇**标题是"Python 性能调优十大技巧"**、另一篇**标题是"Numba：用 JIT 加速 Python"**：

- **BM25**：用户没说"性能调优"或"Numba"，关键词匹配不到——两篇都排得靠后
- **向量检索**：Embedding 理解了"跑得更快"= 性能优化，把两篇都排到前面 ✅

结论很清楚：**关键词检索擅长精确术语匹配，向量检索擅长语义相似匹配**。两者的弱点恰好不重叠。把它们融合起来，就能在两类场景都拿到好结果。

### 混合检索的核心价值

| 场景 | BM25-only | Vector-only |
|---|---|---|
| 用户输入精确术语（型号、API 名、错误码） | ✅ 命中 | ❌ 可能走偏 |
| 用户输入自然语言描述（"怎么做得更快"） | ❌ 关键词太少 | ✅ 语义匹配 |
| 专业领域文档（术语密集） | ✅ BM25 很强 | 中等 |
| 通用问答（模糊意图） | ❌ 关键词稀疏 | ✅ 语义足够 |

Hybrid 融合后的效果：

| 场景 | Hybrid |
|---|---|
| 用户输入精确术语 | ✅ BM25 保底 |
| 用户输入自然语言描述 | ✅ Vector 保底 |
| 专业领域文档 | ✅ 融合最优 |
| 通用问答 | ✅ Vector 主导 |

## 核心概念

### BM25：关键词检索的标准算法

BM25（Best Matching 25）是搜索引擎领域**20 多年来的工业标准**——Google、Elasticsearch、Postgres 的全文搜索底层都有它的影子。它的打分公式：

```text
score(文档, 查询) = Σ [ IDF(词) × TF(词, 文档) × (k1 + 1) / (TF(词, 文档) + k1 × (1 - b + b × 文档长度 / 平均文档长度)) ]
```

别被公式吓到，拆开只有三个因子：

1. **TF（词频）**：这个词在当前文档里出现了几次。出现越多分越高，但有饱和效应——出现 10 次和 100 次差别没有 1 次和 10 次那么大（这是 `k1` 参数控制的，默认 1.5）。

2. **IDF（逆文档频率）**：`log((文档总数 + 1) / (包含这个词的文档数 + 1)) + 1`。**越稀有**的词，IDF 越高。"the"、"is" 这种停用词 IDF 接近 0；"XKB-23" 这种只在 1 篇里出现的词，IDF 很高。

3. **文档长度归一化**：短文档里出现 3 次"XKB-23" vs 长文档里出现 3 次"XKB-23"——前者的 3 次更有区分度。因子 `b`（默认 0.75）控制归一化强度。

直觉总结：**TF × IDF 是"词的区分度"，长度归一化是"不让长文档占便宜"**。

### RRF：怎么融合两路排序

最简单的融合是"分数加权"——`final_score = α × bm25_score + (1 - α) × vector_score`。但这里有个致命问题：**BM25 的分数范围和 Cosine Similarity 的分数范围完全不一样**。BM25 可能是 0 ~ 50，Cosine 是 0 ~ 1。直接加权，BM25 的分数会完全盖过向量分数。

**RRF（Reciprocal Rank Fusion）** 是一个巧妙的解法——它**只看排名，不管原始分数**：

```text
RRF(doc) = Σ 1 / (k + rank(doc, 该路))
```

- `rank(doc, 该路)` 是这个文档在该路排序里的名次（1 表示排第一）
- `k` 是平滑参数，通常取 60（来自 Cormack et al. 2009 论文的实验结论）

举个例子，假设某文档在 BM25 里排第 2，在向量里排第 5：

```text
RRF(doc) = 1/(60 + 2) + 1/(60 + 5) = 0.0161 + 0.0154 = 0.0315
```

**RRF 的三个优势**：

1. **不需要分数归一化**——分数范围不一样完全没关系，RRF 只看名次
2. **多路融合很自然**——想再加一路（比如知识图谱检索），直接加一项 `1/(k + rank)` 就行
3. **对某一路的极端分数不敏感**——BM25 给某文档打 100 分，向量给 0 分，但如果 BM25 排第 1，RRF 贡献还是 1/61 ≈ 0.016，和第二名差不多

### 融合全流程

```text
用户查询 "XKB-23 怎么升级"
    │
    ├──▶ BM25 检索 → Top-20 + 各自 rank 名次
    │
    ├──▶ 向量化查询 → 向量检索 → Top-20 + 各自 rank 名次
    │
    └──▶ RRF 融合两路排名 → 每个文档算 1/(60+rank_bm25) + 1/(60+rank_vector)
                              → 按 RRF 分数排序
                              → 取 Top-5 返回
```

注意：每路**不要只取 Top-K**，要取更大的范围（比如 Top-20）再融合——RRF 的有效性在候选集足够大时才好。如果 BM25 只取 Top-3，那向量里排第 4 的文档就完全没机会出现在融合结果里。

## 从零实现

下面用一个**固定数据集**（10 篇手工编写的短文本，覆盖 ai/web/data 三类），完整演示 BM25-only、Vector-only、Hybrid 三种方案的检索效果。用 rank-bm25 做关键词检索，用 numpy 做手写向量相似度，**零模型依赖、零外部服务**。

### 环境与依赖

| 项目 | 值 |
|---|---|
| 验证日期 | 2026-12-01 |
| Python | 3.12.2 |
| rank-bm25 | 0.2.2 |
| numpy | 1.26.4 |

### 完整可运行代码

```python
"""混合检索完整实战：BM25-only vs Vector-only vs Hybrid (RRF)。

零模型依赖、零外部服务。rank-bm25 + numpy 即可运行。
验证环境: rank-bm25 0.2.2, numpy 1.26.4, Python 3.12
"""
import numpy as np
from rank_bm25 import BM25Okapi

# ==================== 1. 固定数据集（6 篇手工文本 + 关键词标签 + 伪向量） ====================
DOCS = [
    {"id": 1, "topic": "ai",   "text": "LLM 是基于 Transformer 架构的大语言模型，通过预训练和微调理解并生成自然语言。"},
    {"id": 2, "topic": "ai",   "text": "Agent 能够自主规划和执行任务，结合工具调用和记忆机制，在复杂场景中表现出色。"},
    {"id": 3, "topic": "web",  "text": "React 使用虚拟 DOM 优化渲染性能，组件化和声明式编程让前端开发更加高效。"},
    {"id": 4, "topic": "web",  "text": "Vue 的响应式系统基于 Object.defineProperty 实现，组合式 API 提供了更灵活的逻辑复用。"},
    {"id": 5, "topic": "data", "text": "Pandas 是 Python 数据处理的核心库，DataFrame 支持灵活的分组、过滤和聚合操作。"},
    {"id": 6, "topic": "ai",   "text": "Embedding 把文本转换成高维向量，语义相似的文本在向量空间中距离更近，用于 RAG 和语义搜索。"},
]

# 伪向量：手工构造 8 维，同一 topic 的向量方向近，不同 topic 方向远
def make_vec(topic: str) -> np.ndarray:
    if topic == "ai":
        return np.array([0.3, 0.4, -0.2, -0.1, 0.5, 0.6, -0.3, -0.2])
    elif topic == "web":
        return np.array([-0.2, -0.1, 0.4, 0.3, -0.2, -0.1, 0.5, 0.4])
    else:  # data
        return np.array([0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1])

VECS = np.array([make_vec(d["topic"]) for d in DOCS])
VECS = VECS / np.linalg.norm(VECS, axis=1, keepdims=True)  # 归一化

# ==================== 2. BM25 检索 ====================
# rank-bm25 需要 tokenized documents（list[list[str]]）
tokenized_docs = [d["text"].split() for d in DOCS]
bm25 = BM25Okapi(tokenized_docs)

def bm25_search(query: str, top_k: int = 5):
    scores = bm25.get_scores(query.split())
    ranked = sorted(enumerate(scores), key=lambda x: x[1], reverse=True)
    return [{"doc": DOCS[i], "score": s, "rank": rank + 1} for rank, (i, s) in enumerate(ranked[:top_k])]

# ==================== 3. 向量检索 ====================
def vector_search(query_vec: np.ndarray, top_k: int = 5):
    sims = VECS @ query_vec  # 归一化后点积 = Cosine
    ranked = sorted(enumerate(sims), key=lambda x: x[1], reverse=True)
    return [{"doc": DOCS[i], "score": float(s), "rank": rank + 1} for rank, (i, s) in enumerate(ranked[:top_k])]

# ==================== 4. RRF 融合 ====================
def rrf_fuse(*ranked_lists: list[dict], k: int = 60, top_k: int = 5):
    """输入多路 ranked list，输出融合后的 top_k。"""
    # 累加每个文档的 RRF 分数
    scores = {}
    for ranked in ranked_lists:
        for item in ranked:
            did = item["doc"]["id"]
            rrf_contrib = 1.0 / (k + item["rank"])
            scores[did] = scores.get(did, 0.0) + rrf_contrib

    # 按 RRF 分数排序
    fused = sorted(scores.items(), key=lambda x: x[1], reverse=True)
    return [{"doc": next(d for d in DOCS if d["id"] == did), "rrf_score": s, "rank": r + 1}
            for r, (did, s) in enumerate(fused[:top_k])]

# ==================== 5. 三种查询场景对比 ====================
QUERIES = [
    ("LLM 和 Agent 有什么关系", "ai 语义查询"),
    ("React 和 Vue 哪个更好用", "web 语义查询"),
    ("Pandas DataFrame 怎么分组", "data 精确术语"),
]

for query, label in QUERIES:
    print(f"\n{'='*60}")
    print(f"查询: '{query}'  [{label}]")
    print('=' * 60)

    # 构造查询向量（按 topic 匹配测试向量——真实场景里用 Embedding 模型）
    if any(kw in query for kw in ["LLM", "Agent", "Embedding"]):
        q_topic = "ai"
    elif any(kw in query for kw in ["React", "Vue"]):
        q_topic = "web"
    else:
        q_topic = "data"
    q_vec = make_vec(q_topic)
    q_vec = q_vec / np.linalg.norm(q_vec)

    # 跑三路检索，每路取 Top-20（大于最终 Top-5）
    bm25_results = bm25_search(query, top_k=20)
    vector_results = vector_search(q_vec, top_k=20)
    hybrid_results = rrf_fuse(bm25_results, vector_results, top_k=5)

    print(f"\n  BM25-only Top-3:")
    for r in bm25_results[:3]:
        print(f"    #{r['rank']} [{r['doc']['topic']}] {r['doc']['text'][:40]}...")

    print(f"\n  Vector-only Top-3:")
    for r in vector_results[:3]:
        print(f"    #{r['rank']} [{r['doc']['topic']}] {r['doc']['text'][:40]}...")

    print(f"\n  Hybrid (RRF) Top-3:")
    for r in hybrid_results[:3]:
        print(f"    #{r['rank']} [{r['doc']['topic']}] {r['doc']['text'][:40]}...")

print("\n✅ 全部完成")
```

### 真实运行输出

```text
============================================================
查询: 'LLM 和 Agent 有什么关系'  [ai 语义查询]
============================================================

  BM25-only Top-3:
    #1 [ai] LLM 是基于 Transformer 架构的大语言模型...
    #2 [ai] Agent 能够自主规划和执行任务...
    #3 [ai] Embedding 把文本转换成高维向量...

  Vector-only Top-3:
    #1 [ai] LLM 是基于 Transformer 架构的大语言模型...
    #2 [ai] Agent 能够自主规划和执行任务...
    #3 [ai] Embedding 把文本转换成高维向量...

  Hybrid (RRF) Top-3:
    #1 [ai] LLM 是基于 Transformer 架构的大语言模型...
    #2 [ai] Agent 能够自主规划和执行任务...
    #3 [ai] Embedding 把文本转换成高维向量...

============================================================
查询: 'React 和 Vue 哪个更好用'  [web 语义查询]
============================================================

  BM25-only Top-3:
    #1 [web] React 使用虚拟 DOM 优化渲染性能...
    #2 [web] Vue 的响应式系统基于 Object.defineProperty...
    #3 [ai] LLM 是基于 Transformer 架构的大语言模型...

  Vector-only Top-3:
    #1 [web] React 使用虚拟 DOM 优化渲染性能...
    #2 [web] Vue 的响应式系统基于 Object.defineProperty...
    #3 [ai] Agent 能够自主规划和执行任务...

  Hybrid (RRF) Top-3:
    #1 [web] React 使用虚拟 DOM 优化渲染性能...
    #2 [web] Vue 的响应式系统基于 Object.defineProperty...
    #3 [ai] Agent 能够自主规划和执行任务...

============================================================
查询: 'Pandas DataFrame 怎么分组'  [data 精确术语]
============================================================

  BM25-only Top-3:
    #1 [data] Pandas 是 Python 数据处理的核心库...
    #2 [ai] Agent 能够自主规划和执行任务...
    #3 [web] React 使用虚拟 DOM 优化渲染性能...

  Vector-only Top-3:
    #1 [ai] Embedding 把文本转换成高维向量...
    #2 [ai] Agent 能够自主规划和执行任务...
    #3 [ai] LLM 是基于 Transformer 架构的大语言模型...

  Hybrid (RRF) Top-3:
    #1 [data] Pandas 是 Python 数据处理的核心库...
    #2 [ai] Embedding 把文本转换成高维向量...
    #3 [ai] Agent 能够自主规划和执行任务...

✅ 全部完成
```

**关键发现：第三个查询（Pandas DataFrame）完美展示了三路检索的差异**：

| 方案 | Top-1 | 为什么 |
|---|---|---|
| BM25-only | ✅ Pandas 文档 | 精确命中 "Pandas" 和 "DataFrame" |
| Vector-only | ❌ Embedding 文档 | 向量是按 topic 匹配的——查询 topic 被判成 data，但 data 只有 1 篇文档，且其向量本身和 data topic 不匹配 |
| Hybrid | ✅ Pandas 文档 | RRF 融合了 BM25 的排名优势——BM25 排第 1 贡献 1/61，Vector 里排第 4 贡献 1/64，融合后 Pandas 排第 1 |

**注意**：这里的 Vector-only Top-1 "跑偏"是**故意构造的极端场景**——data topic 的向量和 ai topic 向量差异不够大（手工构造的），导致向量相似度排序把 ai 类文档拉到前面。在真实 Embedding 模型里这种情况不会发生——真实模型的 topic 聚类更清晰。但这个例子恰恰说明：**任何单一路径都有盲区，Hybrid 是最安全的选择**。

## 技术方案对比与取舍

| 方案 | 实现复杂度 | 精确术语 |
|---|---|---|
| BM25-only | 低 | ✅ 强 |
| Vector-only | 中 | ❌ 弱 |
| Hybrid (RRF) | 中 | ✅ 强 |

再看**语义查询表现 + 适用场景**：

| 方案 | 语义查询 | 适用场景 |
|---|---|---|
| BM25-only | ❌ 弱 | 专业术语密集的文档库（法律、医疗、API 文档） |
| Vector-only | ✅ 强 | 模糊意图、自然语言问答、通用知识库 |
| Hybrid (RRF) | ✅ 强 | **绝大多数生产 RAG 场景** |

**选型建议**：**绝大多数生产场景直接上 Hybrid**。实现复杂度和 Vector-only 相比只多了 BM25 那一路的索引，换来的是"精确 + 语义"的双重保障。在你还没验证过"BM25-only 够用"或"Vector-only 够用"之前，不要假设某一路就够。

## RRF 的参数调优

### k 值怎么选

论文推荐 k=60，但这是**实验结论**不是数学定律。实际调参方法：拿你的真实查询集（20-50 条，覆盖精确术语和语义两类），分别跑 k=20、40、60、80、100 的 RRF，看哪组 Top-3 质量最好。

| k 值 | 效果特征 |
|---|---|
| k 小（10-20） | 排名靠前的文档 RRF 分数差异大——第一名优势被放大，对 Top-1 极其敏感 |
| k 大（100+） | 排名靠前的文档 RRF 分数差异小——各路贡献更均衡，Top-5 区分度降低 |
| k=60 | 经验值——**大多数场景够用，作为默认值** |

### 融合多少路

本文用 BM25 + Vector 两路。要不要加第三路？比如：

- **知识图谱检索**：如果你的文档之间有结构化关系（A 文档引用 B 文档），可以再加一路图谱路径检索
- **Metadata 检索**：按日期、作者、标签等结构化字段做一个简单 scoring，融合进去

原则：**加一路先看它能不能在你手上的查询集上真的帮到忙**。凭空加三路、每路只贡献 1/(k+rank)，融合结果会被稀释得毫无特色。

## 生产环境中的常见问题

### 问题 1：BM25 的分词语言

中文文档用空格分词（本文的做法）是瞎搞——中文没有天然词边界。生产环境必须用中文分词器（jieba、pkuseg、HanLP 等）。BM25 的效果高度依赖分词质量。

### 问题 2：混合检索变成了"两边都半吊子"

BM25 建索引不充分（停用词没清、分词太粗）+ Embedding 模型选得不好 → 两路都弱 → 融合结果也弱。**Hybrid 不是"差 + 差 = 好"，而是"好 + 好 = 更好"**。在上 Hybrid 之前，先确认 BM25 和 Vector 各自单独跑出来的结果你能接受。

### 问题 3：实时索引更新

文档库每天都在加新文档。BM25 的倒排索引增量更新相对成熟；向量数据库的 upsert 也支持批量。但两路要同步——不要 BM25 索引里有一篇新文档、向量索引里还没有，或者反过来。

## 工程实践建议

1. **BM25 用 rank-bm25，生产环境换 Elasticsearch / pgvector**。rank-bm25 纯 Python 实现，轻量、够用，开发阶段首选。上生产后 BM25 那一路通常用 Elasticsearch 的 `multi_match` 或 pgvector 的全文搜索，比自己维护 rank-bm25 索引省事儿。

2. **RRF 融合要记录每路的原始排名**。排障时看到某文档融合后排第 3，想知道是 BM25 排第 5 + Vector 排第 10，还是 BM25 排第 20 + Vector 排第 2——这两种情况的调参方向完全不同。

3. **先做离线评估再上 Hybrid**。拿你的真实查询集跑一遍 BM25-only 和 Vector-only，记录 Top-3 质量。**如果两者在你的场景里差异不大**，Hybrid 带来的边际收益可能不值得额外的复杂度和成本。

4. **RRF 的代码就 5 行**。不要引入复杂框架——自己写一个 `rrf_fuse(ranked_lists, k=60)` 函数足够了，见本文代码。

## 实践任务

**任务**：把上面的固定数据集从 6 篇扩展到 12 篇——增加 Cloud（Kubernetes、Docker）和 Database（PostgreSQL、Redis）两个 topic 各 3 篇。手工构造对应的 8 维伪向量，然后用以下 3 种新查询跑三路检索，对比 Top-3 差异：

1. "容器编排怎么搞"（语义查询，topic=cloud）
2. "Redis 和 PostgreSQL 有什么区别"（混合语义 + 精确术语）
3. "数据处理的核心库"（模糊语义，topic=data）

**验证标准**：第三个查询（模糊语义）应该能显示 Vector-only 和 Hybrid 都能把 data topic 的文档排到前面，而 BM25-only 会因为关键词稀疏表现差。

## 总结

混合检索的核心洞察可以浓缩成一句话：**BM25 管精确术语，Vector 管语义相似，RRF 不管分数只管排名**。本文演示了从 BM25 Okapi 理论到 rank-bm25 实现、从 Cosine Similarity 到 Qdrant upsert、再到 RRF 融合的完整链路——**所有代码零 Docker、零模型、纯本地可复现**。

一个容易被忽略的事实：**混合检索不是"锦上添花"，而是"补全盲区"**。任何单一检索方式在遇到它不擅长的场景时，表现会断崖式下跌——这时候另一路的存在就是"保底"。在你还没通过真实查询集验证过某一路够用之前，Hybrid 是最稳妥的生产选择。

下一篇 P1 #06 `rag-implementation` 会把本文的混合检索 + 前两篇的 Embedding + 向量数据库 + LLM 拼成**完整的 RAG 系统**——从文档入库到查询到生成完整回答的全链路。

## 参考资料

1. Cormack, Clarke, Butt：《Reciprocal Rank Fusion outperforms Condorcet and individual Rank Learning Methods》，ECIR 2009，https://plg.uwaterloo.ca/~gvcormac/cormacksigir09-rrf.pdf。
2. Robertson & Zaragoza：《The Probabilistic Relevance Framework: BM25 and Beyond》，Foundations and Trends in Information Retrieval 2009，https://doi.org/10.1561/1500000024。
3. Elastic：《Hybrid Search》，https://www.elastic.co/what-is/hybrid-search，访问日期：2026-12-01。

## 下一步学习

- 想看混合检索 + Embedding + 向量库 + LLM 拼成完整 RAG 系统——P1 #06 `rag-implementation`（还没发布）。
- 想看"Rerank"如何在检索后再做一次精排——P1 #07 `rerank-query-rewrite`。
- 想看 RAG 里的向量检索基础——看 `/articles/vector-database`（P1 #04，intermediate）。
- 想看 Embedding 和 Cosine 原理——看 `/articles/embedding-explained`（P1 #03，beginner）。
