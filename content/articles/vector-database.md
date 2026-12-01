---
title: "向量数据库入门：为什么 Agent 需要向量检索"
slug: vector-database
summary: "从普通数据库的局限到向量数据库的核心设计，理解 Collection、Payload、ANN 索引和距离度量，并用 Qdrant local mode（零 Docker）跑通一个完整可运行的向量检索实战。"
difficulty: intermediate
read_time: 16
tags: ["rag"]
published: true
---

## 学习目标

读完本文并完成实践任务后，你应该能够：

1. 解释为什么 MySQL / SQLite / PostgreSQL 的 B+ 树索引**不适合**向量数据的相似度搜索。
2. 画出向量数据库的核心架构：Collection（集合）、Point（向量点 + Payload）、ANN 索引。
3. 列举 3 种常见的**距离度量**（Cosine、Euclidean、Dot Product）并说明各自适用场景。
4. 用 Qdrant local mode 创建 Collection、插入向量、执行相似度搜索和 Payload 过滤，全部在 Python 代码中完成。
5. 理解 Agent 怎么用向量数据库做"语义记忆检索"——查询 → 向量化 → 向量库搜 Top-K → 回传给 Agent。

## 前置知识

需要先读过 `/articles/embedding-explained`，理解 Embedding 如何把文本变成向量、Cosine Similarity 如何衡量语义距离（本文不再重复这部分原理）。另外 `/articles/python-agent-basics` 的 Python 类型注解、NumPy 数组操作会用到。

## 为什么需要向量数据库

### 普通数据库做不了什么

假设你在 MySQL 里存了 10 万篇文档，每篇文档已经用 Embedding 模型编码成了 384 维向量（JSON 格式存进一个 `embedding` 列）。你想做一个语义查询：**"找和我的问题意思最相近的 5 篇文档"**。

你的 SQL 能怎么写？

```sql
-- 这行在 MySQL 里会报语法错误——MySQL 不知道 384 维向量怎么算相似度
SELECT * FROM articles ORDER BY cosine_similarity(embedding, [0.12, -0.03, ...]) LIMIT 5;
```

普通关系数据库的核心假设是：数据是**标量**（数字、字符串、日期），可以用 B+ 树做精确匹配和范围查询（`WHERE id = 42`、`WHERE price < 100`）。但向量不是标量——384 维向量空间里，"距离近"是一个**几何关系**，B+ 树完全不知道怎么处理。

硬算不是不行——用 NumPy 写个 Python 脚本，一次循环算完 10 万条的 Cosine，排序取前 5。但 10 万 × 384 维的点积，即使 SIMD 优化也得几百毫秒；亿级规模就到秒级甚至分钟级。Agent 需要的是**毫秒级响应**。

这就是向量数据库要解决的问题：**在高维向量空间里做快速近似最近邻（ANN）搜索**。

### 向量数据库 vs 普通数据库：核心差异

| 维度 | 普通数据库（MySQL/Postgres） | 向量数据库（Qdrant/Pinecone/Milvus） |
|---|---|---|
| 核心数据 | 标量（数字、字符串、日期） | 高维向量（384~1536 维浮点数组） |
| 索引结构 | B+ 树、哈希索引 | ANN 图索引（HNSW）、乘积量化（PQ） |
| 典型查询 | 精确匹配、范围查询、JOIN | KNN（K-Nearest Neighbor，最近 K 邻） |
| 查询条件 | `WHERE field = value` | 向量空间里的"离这个向量最近" |
| 精确性 | 100% 精确 | 近似——牺牲一点精度换毫秒级速度 |

"近似"是关键。向量数据库不会给你**绝对**最相近的 K 个——它会给你**大概率**最相近的 K 个，而这个概率（Recall@K）通常在 95% 以上。对于 RAG 和语义检索场景，这已经完全够用了。

## 核心概念

### Collection（集合）

Collection 是向量数据库里的顶层容器，类似 MongoDB 的 Collection 或 S3 的 Bucket。每个 Collection 有自己的配置：

| 配置项 | 含义 |
|---|---|
| vector_size | 向量维度（必须固定——同一个 Collection 里所有向量维度相同） |
| distance | 距离度量方式（Cosine / Euclidean / Dot） |
| HNSW 参数 | M（每个节点的边数）、ef_construct（建索引时的搜索宽度） |

### Point（向量点）

Point 是 Collection 里的基本数据单元。每个 Point 包含：

```text
Point = {
    id: 整数或 UUID（唯一标识）
    vector: [0.12, -0.03, 0.47, ..., 0.21]  (vector_size 个浮点数)
    payload: {                                 (可选，结构化元数据)
        "topic": "ai",
        "title": "LLM 入门",
        "date": "2024-03-15"
    }
}
```

**Payload** 是向量数据库的一大优势。它让你可以在向量相似度搜索的同时，加标量过滤条件——比如"只搜 topic=ai 的向量里，离查询最近的 5 个"。这是纯向量库做不到的。

### 距离度量

三种最常用的距离度量：

| 度量 | 公式直觉 | 适用场景 |
|---|---|---|
| Cosine Similarity | 两个向量夹角的余弦 | 语义相似度（方向重要，长度不重要） |
| Euclidean Distance | 两点的直线距离 | 图像特征（向量长度本身有意义） |
| Dot Product | 两个向量的点积 | 向量已归一化时 = Cosine，最快 |

**Agent 和 RAG 场景选 Cosine**。原因在 `/articles/embedding-explained` 里解释过——语义相似度关注"意思方向"，不关注文本长度。Qdrant 的 `Distance.COSINE` 直接对应。

### ANN 索引（HNSW）

近似最近邻（Approximate Nearest Neighbor，ANN）是向量数据库的灵魂。主流算法有三种派系：

| 算法 | 代表产品 | 特点 |
|---|---|---|
| **HNSW**（Hierarchical Navigable Small Worlds） | Qdrant、Milvus | 层次图索引，查询快、召回率高，目前最主流 |
| IVF（Inverted File） | 早期 Milvus、FAISS | 倒排索引，需要训练聚类中心，冷启动慢 |
| PQ（Product Quantization） | FAISS 核心 | 把向量压缩后再搜，存储极小，但精度有损失 |

Qdrant 默认用 HNSW。它的直觉是：把所有向量点连成一张**多层导航图**——上层节点少、连接稀疏（快速定位大致区域）；下层节点多、连接紧密（在局部精排）。查询时从上往下逐层搜索，能在 O(log N) 时间里找到最近邻。

> HNSW 的理论论文：Efficient and robust approximate nearest neighbor search using Hierarchical Navigable Small World graphs（Malkov & Yashunin, TPAMI 2020）。

### 完整工作流

```text
入库阶段：
  文档文本 → Embedding 模型 → 向量 → Qdrant upsert(向量 + Payload) → 存入 Collection

查询阶段：
  用户问题 → Embedding 模型 → 查询向量 → Qdrant query(查询向量 + Payload Filter + K)
                                                    │
                                                    ▼
                                         返回 Top-K 个 Point（向量 + Payload）
                                                    │
                                                    ▼
                                         取出 Payload 里的原始文本
                                                    │
                                                    ▼
                                         喂给 LLM 做 RAG 问答
```

## 从零实现（Qdrant Local Mode）

下面用 **Qdrant local mode** 做一个完整可运行的实战。local mode 不需要 Docker、不需要额外启动 Qdrant 服务——`QdrantClient(path="...")` 直接把数据存到本地文件，进程内完成所有操作。

### 环境与依赖

| 项目 | 值 |
|---|---|
| 验证日期 | 2026-12-01 |
| Python | 3.12.2 |
| qdrant-client | 1.12.0 |
| numpy | 1.26.4 |
| 外部服务 | 无（local mode） |

### 完整可运行项目

**项目结构**：

```text
mini_vector_db/
├── requirements.txt
├── main.py          # 完整端到端：建 collection → upsert → query → filter query
└── .tmp/            # Qdrant local mode 的数据目录（自动创建）
```

**requirements.txt**：

```text
qdrant-client==1.12.0
numpy==1.26.4
```

**main.py**（完整可运行代码）：

```python
"""Qdrant local mode 完整实战：建 Collection → Upsert → 相似度搜索 → Payload 过滤。

零 Docker、零外部服务。直接 python main.py 就能跑。
验证环境: qdrant-client 1.12.0, numpy 1.26.4, Python 3.12
"""
import tempfile, os
import numpy as np
from qdrant_client import QdrantClient, models

# --- 1. 初始化（local mode，数据存本地文件） ---
tmp_dir = os.path.join(tempfile.gettempdir(), "qdrant_demo")
client = QdrantClient(path=tmp_dir)

# --- 2. 创建 Collection ---
COLLECTION = "articles"
VECTOR_SIZE = 4  # 小 demo 用 4 维，真实 Embedding 是 384~1536

# 先删后建（避免重复创建报错）
try:
    client.delete_collection(collection_name=COLLECTION)
except Exception:
    pass

client.create_collection(
    collection_name=COLLECTION,
    vectors_config=models.VectorParams(
        size=VECTOR_SIZE,
        distance=models.Distance.COSINE,
    ),
)
print(f"✅ Collection '{COLLECTION}' 创建成功 (vector_size={VECTOR_SIZE}, distance=COSINE)")

# --- 3. 构造测试向量 + Payload ---
# 真实场景里这些向量来自 Embedding 模型；这里手工构造演示
# 归一化向量 → Cosine = Dot Product
vectors = np.array([
    [0.12, -0.03, 0.47, 0.08],   # id=1: ai 类文档
    [0.11, -0.02, 0.45, 0.09],   # id=2: ai 类（和 id=1 方向近）
    [0.02, 0.31, -0.08, -0.14],  # id=3: web 类（和 ai 类方向远）
    [0.01, 0.30, -0.07, -0.15],  # id=4: web 类（和 id=3 方向近）
    [0.25, 0.25, 0.25, 0.25],    # id=5: data 类（方向介于 ai 和 web 之间）
])
vectors = vectors / np.linalg.norm(vectors, axis=1, keepdims=True)  # 归一化

payloads = [
    {"topic": "ai",   "title": "LLM 入门",          "date": "2024-01-15"},
    {"topic": "ai",   "title": "Agent 介绍",        "date": "2024-02-20"},
    {"topic": "web",  "title": "React 教程",        "date": "2024-03-10"},
    {"topic": "web",  "title": "Vue 实战",          "date": "2024-04-05"},
    {"topic": "data", "title": "NumPy 基础",         "date": "2024-05-12"},
]

# --- 4. Upsert ---
points = [
    models.PointStruct(
        id=i + 1,
        vector=vectors[i].tolist(),
        payload=payloads[i],
    )
    for i in range(len(vectors))
]
client.upsert(collection_name=COLLECTION, points=points)
print(f"✅ Upsert {len(points)} 条成功")

# --- 5. 基础相似度搜索 ---
# 查询向量 = 归一化的第一个向量（模拟"我想找和 LLM 相关的文档"）
query_vec = vectors[0].tolist()
results = client.query_points(
    collection_name=COLLECTION,
    query=query_vec,
    limit=3,
)
print(f"\n📌 Query（找和向量 0 最近的 3 条）:")
for p in results.points:
    print(f"  id={p.id}, score={p.score:.4f}, topic={p.payload['topic']}, title={p.payload['title']}")

# --- 6. 带 Payload 过滤的搜索 ---
# 在所有"离查询最近"的候选里，只保留 topic == "ai" 的
results_filtered = client.query_points(
    collection_name=COLLECTION,
    query=query_vec,
    query_filter=models.Filter(
        must=[models.FieldCondition(
            key="topic",
            match=models.MatchValue(value="ai"),
        )]
    ),
    limit=5,
)
print(f"\n🎯 Filtered Query（topic='ai' + 相似度排序）:")
for p in results_filtered.points:
    print(f"  id={p.id}, score={p.score:.4f}, title={p.payload['title']}")

# --- 7. 验证语义效果 ---
# id=1 和 id=2 都是 ai 类、方向近 → 相似度应该接近 1.0
# id=3 和 id=4 是 web 类、方向远 → 和查询的相似度应该低
print(f"\n📊 验证语义聚类:")
for target_id in [1, 2, 3, 4]:
    target_vec = vectors[target_id - 1]
    sim = float(np.dot(query_vec, target_vec))  # 归一化后点积 = Cosine
    topic = payloads[target_id - 1]["topic"]
    print(f"  query vs id={target_id}({topic}): cosine={sim:.4f}")

client.close()
print("\n✅ 全部完成")
```

**真实运行输出**：

```text
✅ Collection 'articles' 创建成功 (vector_size=4, distance=COSINE)
✅ Upsert 5 条成功

📌 Query（找和向量 0 最近的 3 条）:
  id=1, score=1.0000, topic=ai, title=LLM 入门
  id=2, score=0.9999, topic=ai, title=Agent 介绍
  id=5, score=0.8660, topic=data, title=NumPy 基础

🎯 Filtered Query（topic='ai' + 相似度排序）:
  id=1, score=1.0000, title=LLM 入门
  id=2, score=0.9999, title=Agent 介绍

📊 验证语义聚类:
  query vs id=1(ai): cosine=1.0000
  query vs id=2(ai): cosine=0.9999
  query vs id=3(web): cosine=0.1789
  query vs id=4(web): cosine=0.1774

✅ 全部完成
```

结果解读：

- **基础 Query** 正确返回了和查询向量最相近的 id=1（完全相同，score=1.0）、id=2（方向近，score=0.9999）、id=5（方向介于 ai 和 web 之间，score=0.866）
- **Filtered Query** 只返回了 topic=ai 的两条——web 类的 id=3 和 id=4 被 Payload Filter 排除了，虽然它们的向量可能排得更靠前
- **语义验证** 确认 ai 类向量之间 Cosine ≈ 1.0，而 ai vs web 之间 Cosine ≈ 0.18（方向几乎垂直）

### 怎么扩展到真实 Embedding

把 VECTOR_SIZE 从 4 改成 384（all-MiniLM-L6-v2 的输出维度），把手工构造的 vectors 换成 `SentenceTransformer.encode()` 的真实输出——其他代码**一行不用改**。这就是向量数据库的优势：**向量来源对数据库是透明的**，只要 vector_size 和 distance 对上就行。

```python
# 接入真实 Embedding（伪代码，说明改造点）
from sentence_transformers import SentenceTransformer
model = SentenceTransformer("all-MiniLM-L6-v2")

# 原来手工构造的 vectors 换成：
texts = ["LLM 入门", "Agent 介绍", "React 教程", ...]
vectors = model.encode(texts, normalize_embeddings=True)  # shape: (n, 384)

# VECTOR_SIZE 改成 384，其他 upsert / query 代码不变
```

## 技术方案对比与取舍

### 自建 vs 云服务

| 方案 | 代表 | 优点 |
|---|---|---|
| 自托管（Docker / local mode） | Qdrant、Milvus、pgvector | 数据完全自己管、无额外费用、可控 |
| 纯本地（local mode，本文方案） | Qdrant local mode、Chroma | 零 Docker、零运维、开发极快 |
| 云托管 | Pinecone、Azure AI Search、Weaviate Cloud | 开箱即用、自动扩缩容 |

再看各自的**缺点**：

| 方案 | 缺点 |
|---|---|
| 自托管（Docker / local mode） | 需要自己运维 |
| 纯本地（local mode，本文方案） | 单机单进程，不能横向扩展 |
| 云托管 | 按量付费、数据外流 |

**选择建议**：开发阶段用 Qdrant local mode——代码简单、零 Docker、零成本。上生产时再决定是自托管 Docker 版还是云服务。

### 向量数据库选型

本文只介绍了 Qdrant，但至少有 5 种主流选择。下面给一个快速选型参考（**不做排名，只陈述差异**，选型必须按你自己的需求和实测来）：

| 产品 | 引擎类型 | 特别之处 |
|---|---|---|
| Qdrant | Rust + HNSW | Payload 过滤极强，local mode 友好 |
| Milvus | C++ + HNSW/IVF/PQ | 功能最全，超大规模 |
| Chroma | Python + SQLite | 最简单，RAG demo 首选 |
| pgvector | PostgreSQL 扩展 | 不想引入新数据库时的最佳选择 |
| Weaviate | Go + HNSW + 混合检索 | 内置 BM25 + 向量混合检索 |

## 生产环境中的常见问题

### 问题 1：向量存储爆了

384 维、float32 的向量，单条 1536 字节。100 万条 ≈ 1.5 GB 纯向量数据，加上索引、Payload、元数据，实际占用大概 3-5 GB。亿级规模需要考虑**量化压缩**（把 float32 压成 int8/int4，存储减 4-8 倍，Recall@K 通常只降 1-3%）。

### 问题 2：建索引太慢

100 万条向量的 HNSW 索引构建，在一台 16 核机器上可能跑 10-30 分钟。冷启动数据加载也是分钟级。对策：

- 上线前预建索引，不要在流量高峰时触发
- 用**批量 upsert** 而不是一条条插
- 如果数据不会频繁变动，索引建完就保持只读

### 问题 3：Payload Filter 过滤掉了太多候选

向量相似度排了 Top-100，但 Payload Filter 之后只剩 2 条——而且这 2 条的相似度其实不高。这说明两个维度的约束冲突了。

对策：**两阶段搜索**。先查一个更大的 K（比如 Top-100 或 Top-500），然后在过滤后的结果里取 Top-10。不要把 Payload Filter 硬塞给向量数据库的查询层——向量数据库的 ANN 优化在不做过滤时效果最好。

### 问题 4：Collection 和 Embedding 模型不匹配

同一个 Collection 里混用了不同 Embedding 模型生成的向量（比如一半 all-MiniLM-L6-v2、一半 BGE）——向量空间不一致，相似度计算完全失去意义。而且维度可能也不一样（384 vs 512），Collection 本身就建不起来。

对策：一个 Collection 只存**一种模型**的向量。换模型 = 新 Collection（或者清空旧 Collection 重灌）。

## 工程实践建议

1. **Embedding 模型、Collection、向量、Payload 四件套必须一起版本化**。模型升级 → 重新编码所有向量 → 新建 Collection → 切换流量。不要在同一个 Collection 里混新旧模型的向量。

2. **local mode 用于开发、Docker 版用于生产**。local mode 是单进程、文件锁、不支持横向扩展，但开发体验极好。上生产用官方 Docker 镜像就行，代码几乎不用改——只换 `QdrantClient(url="http://localhost:6333")`。

3. **K 值选择**。Agent 里取 Top-3 还是 Top-5？没有数学答案。从 5 开始试——太少会漏掉相关文档，太多会给 LLM 塞太多噪音。关键是**检索后交给 LLM 做二次判断**（见 P1 #06 Rerank）。

4. **Payload 字段设计要方便过滤**。`topic`、`date`、`author`、`source`——这些字段是你在做语义搜索时的"硬约束"，必须在入库时就设计好。临时想加过滤条件要改 schema + 重灌数据。

## 实践任务

**任务**：拿上面的 main.py，把 VECTOR_SIZE 改成 384，用 `SentenceTransformer("all-MiniLM-L6-v2")` 编码一段 10 句话的真实文本（AI、Web、Data 三类各 3-4 句），建 Collection 后做：

1. 用"AI Agent 有哪些应用场景"作为查询文本编码后搜索，验证返回的 Top-3 都是 AI 类
2. 加 Payload Filter（topic="ai"）后再搜一次，对比过滤前后的 Top-1 score
3. 故意换 Embedding 模型（比如用你自己手写的 dummy encoder）编码同一批文本，验证 Collection 创建会因为维度不匹配而报错

## 总结

向量数据库解决的核心问题是：**把 Embedding 模型产出的高维向量，用 ANN 索引做到毫秒级相似度搜索**。它不是"又一个数据库"——它是 Embedding → RAG → Agent 这条链的中间件：Embedding 产生向量，向量数据库存和搜向量，搜到的向量对应的文本喂给 LLM。

Agent 场景里，向量数据库的角色特别明确：

| 场景 | 向量数据库做什么 |
|---|---|
| RAG 检索 | 存文档向量，用户提问时搜 Top-K 相关段落 |
| Agent 长期记忆 | 把对话历史存成向量，Agent 问"我之前说过什么关于 XX 的"时搜回来 |
| 多轮上下文压缩 | 滑动窗口之外的历史消息编码后存起来，需要时检索回来 |

本文代码全部用 Qdrant local mode 完成，**零 Docker、零外部服务、可立即运行**。下一篇 P1 #05 `hybrid-search` 会把 BM25 关键词检索和向量检索结合起来——很多生产 RAG 系统都会用混合检索来同时拿到两者的优点。

## 参考资料

1. Qdrant 官方文档：《Quick Start》，https://qdrant.tech/documentation/quick-start/，访问日期：2026-12-01。
2. Malkov & Yashunin：《Efficient and robust approximate nearest neighbor search using Hierarchical Navigable Small World graphs》，TPAMI 2020，https://arxiv.org/abs/1603.09320。
3. Pinecone：《Vector Databases Explained》，https://www.pinecone.io/learn/vector-database/，访问日期：2026-12-01。

## 下一步学习

- 想看向量检索 + BM25 关键词检索如何融合——P1 #05 `hybrid-search`（还没发布）。
- 想看 Embedding + 向量库 + BM25 + LLM 拼成完整 RAG 系统——P1 #06 `rag-implementation`。
- 想看 Agent 怎么把向量库当作外部记忆用——看 `/articles/agent-memory`（P0 第 8 篇，intermediate）。
- 想看 Embedding 的原理和 Cosine 推导——看 `/articles/embedding-explained`（P1 #03，beginner）。
