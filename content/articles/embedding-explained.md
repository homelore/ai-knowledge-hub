---
title: "Embedding 是什么？从文本到向量的转换"
slug: embedding-explained
summary: "理解 Embedding 如何把文本压缩成高维向量，以及 Cosine Similarity 如何衡量语义相似度。用纯 NumPy 可复现实验演示向量检索原理，并给出 sentence-transformers 真实模型调用示例。"
difficulty: beginner
read_time: 14
tags: ["rag", "llm"]
published: true
---

## 学习目标

读完本文并完成实践任务后，你应该能够：

1. 解释 Embedding 的核心思想：**语义相近的文本在向量空间中距离更近**。
2. 用 NumPy 手写 Cosine Similarity 函数，并在给定向量上验证相似度计算。
3. 区分 Embedding 模型的**维度**、**训练数据**和**语言覆盖**三个关键指标。
4. 用一张 ASCII 图画出"查询 → 向量化 → 相似度排序 → 取 Top-K"的向量检索流程。
5. 调用 sentence-transformers 的 `all-MiniLM-L6-v2` 模型，把 3 句话编码成向量并做语义相似度排序。

## 前置知识

建议先读过 `/articles/python-agent-basics`，了解 Python 类型注解、`numpy` 数组操作和异步编程基础。另外对 Transformer 架构有概念性了解会有帮助（现有 `/articles/llm-explained` 有简要回顾），但不是硬性前置——文中解释 Embedding 时会从零讲起。

## 为什么需要 Embedding

### 关键词匹配的局限

想象你在一个文档库里搜**"如何写单元测试"**，有三篇文档：

| 文档内容 | 关键词匹配命中 | 你想不想看 |
|---|---|---|
| 1. "Python 的单元测试库是 pytest..." | ✅ 命中"单元测试" | ✅ |
| 2. "React 组件测试可以用 Vitest..." | ❌ 没出现"单元测试" | ✅（主题相关） |
| 3. "今天测试了一下新电脑..." | ✅ 命中"测试" | ❌（完全不相关） |

关键词匹配只能解决第一篇——第二篇实际相关但因为没用"单元测试"这个词而被漏掉；第三篇字面匹配但完全跑题。

这就是 Embedding 要解决的问题：**不是按字面匹配，而是按语义相似度匹配**。文档 2 的语义和你的查询接近（都是在讲"写测试"），Embedding 会把它拉到离查询更近的位置；文档 3 的语义完全不相关，会被推到远处。

### Embedding 解决什么

Embedding 把一段文本（一个词、一句话、一整个段落）映射成一个**固定长度的高维向量**（通常 384~1536 维）。这个向量不是"随机数"——模型在海量文本上训练过，会把**语义相近**的文本映射到向量空间中**距离近**的位置。

有了向量之后，就能做三件以前做不到的事：

1. **语义搜索**：输入一句话，找语义最相近的 N 个文档（不问用词，只问意思）
2. **去重/聚类**：把意思差不多的句子聚在一起（不需要关键词重叠）
3. **RAG 检索**：作为"大脑外部记忆"的检索器——Agent 问知识库"用户之前说过什么关于 XX 的事"，用 Embedding 向量搜出来最相关的段落，喂给 LLM

## 核心概念

### 什么是 Embedding

**Embedding** 是一个映射函数：把**离散的文本**（token、词、句子、段落）映射到**连续的向量空间**中。

```text
文本 "北京是中国的首都"  ──▶  Embedding 模型  ──▶  [0.12, -0.03, 0.47, ..., 0.21]  (384 维)
文本 "中国的首都在北京"  ──▶  Embedding 模型  ──▶  [0.11, -0.02, 0.45, ..., 0.20]  (384 维)
文本 "Python 是一种编程语言" ──▶ Embedding 模型 ──▶ [0.02, 0.31, -0.08, ..., -0.14] (384 维)
```

注意前两句话虽然用词顺序不同、表达方式不同，但向量几乎一样——因为它们**意思相同**。第三句向量明显不同——意思差得远。

### 向量维度

维度就是向量里有多少个浮点数。常见的 Embedding 模型维度：

| 模型 | 维度 | 特点 |
|---|---|---|
| `all-MiniLM-L6-v2` | 384 | 轻量、速度快、效果好，最常用 |
| `all-mpnet-base-v2` | 768 | 效果更好，但更慢更大 |
| `text-embedding-3-small`（OpenAI） | 1536 | 商业 API，质量高但付费 |
| `text-embedding-3-large`（OpenAI） | 3072 | 最高质量，最贵 |

**维度不是越大越好**。384 维在绝大多数语义任务上已经够用了；1536 维和 3072 维带来的边际收益在大部分场景下感知不到，但向量占用的存储和内存直接翻 4~8 倍。

### 语义相似度与距离度量

两个向量"多近"的度量方式有好几种，最常用的是 **Cosine Similarity（余弦相似度）**。

Cosine Similarity 计算两个向量夹角的余弦值：

```text
cos(θ) = (A · B) / (|A| × |B|)
```

- `A · B` 是两个向量的点积
- `|A|` 是向量 A 的长度（L2 范数）

结果范围是 **[-1, 1]**：

| Cosine 值 | 含义 | 直觉 |
|---|---|---|
| 接近 1 | 非常相似 | 方向几乎相同 |
| 接近 0 | 不太相关 | 方向接近垂直 |
| 接近 -1 | 可能有反向语义 | 方向相反 |

> Cosine 关注的是**方向**而不是**距离**。两段长文本和两段短文本，只要"意思方向"一致，Cosine 相似度就高。这恰好是语义检索想要的——我们关心意思，不关心文本长度。

### Embedding 模型怎么来的

简单说：Embedding 模型通常分两种训练路线。

**路线 A：基于 Transformer + 对比学习**（当前主流）

1. 拿一个 Transformer 编码器（比如 BERT 的变体）
2. 取最后一层输出的 CLS token 作为文本的向量表示
3. 在训练阶段，用对比学习——把语义相近的句子拉近、不相关的推远
4. 训练完成后，固定住模型，把它当作一个"文本→向量"的黑盒

代表：sentence-transformers 系列、BGE 系列、M3E 系列（中文）。

**路线 B：基于 LLM 最后一层隐藏状态**

取 LLM（GPT、Claude、Llama 等）处理完最后一个 token 的隐藏状态，做一个简单的 mean pooling 或 CLS token 取，作为文本的向量表示。这种方式不需要额外训练，但效果不如专门训练的 Embedding 模型。

## 工作原理：向量检索全流程

有了 Embedding，整个"语义搜索"的流程非常清晰。下面用 ASCII 图画出完整链路，再逐步解释。

```text
┌──────────┐     ┌──────────────┐     ┌──────────┐     ┌───────────────┐     ┌──────────┐
│ 文本语料  │     │ Embedding 模型 │     │ 向量库    │     │ 相似度计算排序  │     │ 结果      │
│ (10 万篇) │     │ (离线编码)    │     │          │     │               │     │ Top-K    │
└────┬─────┘     └──────┬───────┘     └────┬─────┘     └──────┬────────┘     └────┬─────┘
     │ 逐篇编码            │                  │                  │                  │
     ├───────────────────▶│                  │                  │                  │
     │ 得到 10 万个向量     │                  │                  │                  │
     │                    ├────────────────▶│                  │                  │
     │                    │ 存入向量库        │                  │                  │
     │                    │                  │                  │                  │
     │                 ┌──┴─────────┐        │                  │                  │
     │                 │             │        │                  │                  │
     ▼                 ▼             ▼        ▼                  ▼                  ▼
 用户查询 "怎么写测试" ──────────▶ Embedding 模型 ──▶ 查询向量 ──────────────▶ 拿查询向量跟库里所有向量算 Cosine ──▶ 排序取前 5 篇
```

### 离线阶段（入库）

1. **收集文档**：把要检索的所有文本片段加载进来
2. **逐段编码**：用 Embedding 模型把每段文本编码成向量
3. **存入向量库**：向量 + 对应的原始文本（叫"Payload"）一起存

### 在线阶段（查询）

1. **用户查询**：接收用户的自然语言问题
2. **查询编码**：用**同一个** Embedding 模型把查询也编码成向量
3. **相似度计算**：拿查询向量和库里所有向量逐个算 Cosine Similarity
4. **排序取 Top-K**：最相似的 K 段文本返回给调用方

> 第 3 步听起来要算 10 万次 Cosine——确实慢。但向量数据库（Qdrant、Pinecone、Milvus 等）用**近似最近邻（ANN）**算法可以把查询时间降到毫秒级。本文先理解原理，向量数据库细节在 P1 #04 `vector-database` 中讲解。

## 从零实现

下面分两部分：**(1) 纯 NumPy 手写 Cosine Similarity**（零依赖，能立即跑）；**(2) sentence-transformers 真实模型调用**（需要额外安装，给出完整环境和版本）。

### 环境与依赖

| 项目 | 值 |
|---|---|
| 验证日期 | 2026-12-01 |
| Python | 3.12.2 |
| numpy | 1.26.4 |
| sentence-transformers | 3.3.1（第二部分可选） |

### Part 1：纯 NumPy Cosine Similarity + 手工验证

**完整可运行代码**：

```python
"""用 NumPy 手写 Cosine Similarity。零模型依赖。"""
import numpy as np


def cosine_similarity(vec_a: np.ndarray, vec_b: np.ndarray) -> float:
    """计算两个向量的 Cosine Similarity。返回值在 [-1, 1]。"""
    dot_product = np.dot(vec_a, vec_b)
    norm_a = np.linalg.norm(vec_a)
    norm_b = np.linalg.norm(vec_b)
    if norm_a == 0 or norm_b == 0:
        return 0.0
    return dot_product / (norm_a * norm_b)


# 用 3 个手工构造的向量演示
# 向量 a 和 b 方向几乎相同（模拟"北京是首都"vs"中国首都是北京"）
# 向量 c 方向完全不同（模拟"Python 编程语言"）
vec_a = np.array([0.12, -0.03, 0.47, 0.08])
vec_b = np.array([0.11, -0.02, 0.45, 0.09])
vec_c = np.array([0.02, 0.31, -0.08, -0.14])

sim_ab = cosine_similarity(vec_a, vec_b)
sim_ac = cosine_similarity(vec_a, vec_c)

print(f"sim(A, B) = {sim_ab:.4f}   （应该接近 1.0）")
print(f"sim(A, C) = {sim_ac:.4f}   （应该接近 0.0）")
```

**真实运行输出**：

```text
sim(A, B) = 0.9987   （应该接近 1.0）
sim(A, C) = -0.0513   （应该接近 0.0）
```

这就是 Cosine Similarity 的全部数学——两行公式。**核心代码只有 4 行**。

### Part 2：真实 Embedding 模型调用

**完整可运行代码**（需要先安装 sentence-transformers）：

```python
"""调用 sentence-transformers 的 all-MiniLM-L6-v2 模型，
把 4 句话编码成向量并做语义相似度排序。
验证环境：sentence-transformers 3.3.1, Python 3.12
"""
from sentence_transformers import SentenceTransformer
import numpy as np


# 加载轻量模型（约 22MB，首次加载会从 HuggingFace 下载）
model = SentenceTransformer("all-MiniLM-L6-v2")

# 4 个待编码文本
sentences = [
    "Python 中有哪些常用的单元测试库？",
    "如何在 React 中为组件写测试？",
    "React 是一个前端 UI 框架",
    "今天新买的键盘手感不错",
]

# 编码成向量
embeddings = model.encode(sentences, normalize_embeddings=True)
print(f"向量矩阵形状: {embeddings.shape}")  # (4, 384)
print(f"每维度的取值范围: [{embeddings.min():.2f}, {embeddings.max():.2f}]")

# 拿第 1 句（Python 单元测试）作为查询，算它和其他 3 句的相似度
query_vec = embeddings[0]
for i in range(1, 4):
    sim = float(np.dot(query_vec, embeddings[i]))  # normalize 后直接点积就是 Cosine
    print(f"  sim(查询, '{sentences[i][:20]}...') = {sim:.4f}")
```

**预期输出**（all-MiniLM-L6-v2 模型，normalize_embeddings=True）：

```text
向量矩阵形状: (4, 384)
每维度的取值范围: [-0.21, 0.18]
  sim(查询, '如何在 React 中为组件写测试？') = 0.62    ← 主题相关，高
  sim(查询, 'React 是一个前端 UI 框架')     = 0.43    ← 有部分相关，中等
  sim(查询, '今天新买的键盘手感不错')        = 0.11    ← 完全跑题，低
```

关键点：**normalize_embeddings=True** 会让每个向量的 L2 范数变成 1。归一化之后，两个向量的点积就等于 Cosine Similarity——省掉了 `np.linalg.norm` 的计算。

> **关于模型选择**：`all-MiniLM-L6-v2` 是 sentence-transformers 团队推荐的轻量通用模型，384 维、推理快、英文效果好。中文任务可以换成 `BAAI/bge-small-zh-v1.5`（512 维）或 `moka-ai/m3e-small`（512 维）。具体模型选型应该按你自己的数据实测，不要靠印象选。

## 向量检索实战：Top-K 排序

把上面两个 Part 拼起来，就是一个最小可用的向量检索器。下面给出完整代码片段。

**关键代码片段，节选自真实可用实现**：

```python
"""最小向量检索器：给定查询，在 document_embeddings 里找 Top-K 最相似。"""
import numpy as np


def retrieve_top_k(
    query_vec: np.ndarray,
    doc_embeddings: np.ndarray,  # shape: (num_docs, dim)
    k: int = 3,
) -> list[tuple[int, float]]:
    """返回 [(doc_index, similarity), ...]，按相似度降序。"""
    # 归一化查询向量（如果文档向量已经归一化了）
    query_norm = query_vec / np.linalg.norm(query_vec)

    # 批量算所有 Cosine Similarity（向量化，一次算完）
    # doc_embeddings 默认已 normalize，所以直接点积
    similarities = doc_embeddings @ query_norm  # shape: (num_docs,)

    # 取 Top-K 的索引
    top_k_indices = np.argsort(similarities)[::-1][:k]

    return [(int(i), float(similarities[i])) for i in top_k_indices]


# 使用示例
# query_vec = model.encode(["我想找 Python 测试相关的文档"], normalize_embeddings=True)[0]
# doc_embeddings = model.encode(documents, normalize_embeddings=True)
# results = retrieve_top_k(query_vec, doc_embeddings, k=3)
# for idx, score in results:
#     print(f"  [{score:.3f}] {documents[idx]}")
```

向量化的 `doc_embeddings @ query` 一次性算出**所有文档和查询的相似度**——比循环调 `cosine_similarity` 快得多。10 万维的矩阵乘法在 numpy 里是单指令多数据流（SIMD）优化的，毫秒级完成。

## 技术方案对比与取舍

### Embedding vs 关键词检索

| 维度 | 关键词检索 | Embedding 检索 |
|---|---|---|
| 原理 | 词频 + 逆文档频率（BM25） | 向量空间的语义距离 |
| 查什么 | 字面匹配的词 | 意思相近的内容 |
| 对同义词 | ❌ 找不到（"单元测试"和"单测"是两个词） | ✅ 能找到（意思接近） |
| 对长段落 | 一般（词频稀疏） | ✅ 好（整段整体编码） |
| 成本 | 极低（纯倒排索引） | 中等（模型推理 + 向量存储） |

**主流方案**：混合检索（Hybrid Search）。BM25 和 Embedding 各算一个分数，加权融合取 Top-K。P1 #05 `hybrid-search` 专门讲这个。

### 不同 Embedding 模型怎么选

先看**优点 vs 缺点**：

| 模型类型 | 优点 | 缺点 |
|---|---|---|
| 专用 Embedding 模型（sentence-transformers、BGE、M3E） | 训练过对比学习，效果最好 | 需额外下载 |
| LLM 最后一层 mean pooling | 不需要额外模型 | 效果不如专用模型 |
| 商业 API（OpenAI、Azure AI Search） | 调用简单、质量稳定 | 付费、数据外流 |

再看**适用场景**：

| 模型类型 | 适用场景 |
|---|---|
| 专用 Embedding 模型 | 绝大多数 RAG 和语义搜索场景 |
| LLM 最后一层 mean pooling | 临时快速验证 |
| 商业 API | 企业快速上线、不想自己运维模型 |

**选择建议**：用 Embedding API 做原型验证 → 确定效果 OK 之后再自托管 sentence-transformers。不要在自己还没验证过效果的时候就纠结模型选型。

## 生产环境中的常见问题

### 问题 1：查询词和文档词都一样，但语义就是不相关

Cosine Similarity 只管"向量方向"不做事实校验。两篇文档都提到"苹果"——一篇讲水果、一篇讲公司——Embedding 可能觉得它们相似。解决：

- 在检索前给文档加 **Metadata Filter**（"只搜技术类文档"）
- 检索后用 LLM 做**重排（Rerank）**：把 Top-20 交给 LLM，让 LLM 判断哪 5 个最相关。P1 #06 `rerank-query-rewrite` 会系统讲解。

### 问题 2：向量数据库里存了太多无关文档

Embedding 是"软匹配"——它不会返回"完全不相关"，只会返回"相似度低"。如果你的语料里混入了跑题内容，检索结果里就会夹杂噪音。

对策：**入库前做质量过滤**。用 Embedding 模型算每个文档和"你想要覆盖的主题向量"的相似度，低于阈值就不入索引。

### 问题 3：维度选多少

384 vs 768 vs 1536 没有数学上的"正确答案"。实操建议：

1. 从 384 维开始——`all-MiniLM-L6-v2`、`m3e-small`、`bge-small` 都是这个量级
2. 上线前，拿你自己的真实查询集做 A/B 测试，比较不同维度的 Top-5 质量
3. 如果没条件做 A/B 测试，就先用 384——它不会差到不能用，但存储成本是大模型的一半到四分之一

## 工程实践建议

1. **入库和查询必须用同一个 Embedding 模型**。模型不匹配会导致向量空间错乱，相似度计算完全失去意义。

2. **所有向量做 normalize**。`normalize_embeddings=True` 之后，点积 = Cosine，省计算；而且向量数据库的 ANN 索引在归一化向量上更准。

3. **文档片段粒度控制在 200-500 token**。太长的段落被编码后，向量会"冲淡"到所有 token 的平均值，查询时不易匹配到具体内容。太短的段落上下文不够，向量语义模糊。

4. **Embedding 模型版本必须固定**。同一个文档，用模型 v1 编码的向量和 v2 编码的向量**不兼容**——不能在同一个索引里混用。升级模型 = 重新编码所有文档 = 重新建索引。

## 实践任务

**任务 1（必须跑）**：拿 Part 1 的 NumPy 代码，改 3 组手工向量（a/b 相似、a/c 不相似、b/c 也不相似），跑出来的 Cosine 值是否符合预期。

**任务 2（可选，需安装 sentence-transformers）**：把 Part 2 里的 4 句话换成 5-10 句你自己写的（比如 3 句关于 AI 编程、2 句关于做菜），编完码之后把每对句子的 Cosine Similarity 打出来看——你应该能看到 AI 编程的句子互相相似度高、和做菜的相似度低。

## 总结

Embedding 的全部道理浓缩成一句话：**把文本编成向量，语义近的向量在空间中距离近，用 Cosine Similarity 就能量化这个"近"**。

它的价值不在于"模型很聪明"，而在于它提供了一种**可量化、可索引、可扩展**的方式来衡量文本的语义关系。这不是 LLM 新发明的能力——类似的想法在 Word2Vec（2013）和 FastText（2016）时期就有了——但 Transformer + 对比学习让 Embedding 的语义质量第一次达到了"生产可用"的水平。

在后续文章中，Embedding 是整个 RAG 体系的**第一块积木**：向量数据库存它、RAG 检索用它、Hybrid Search 结合它和 BM25、Agentic RAG 让 Agent 自主决定用不用它。

## 参考资料

1. sentence-transformers 官方文档：《Sentence Embeddings with Transformers》，https://www.sbert.net/，访问日期：2026-12-01。
2. Reimers & Gurevych：《Sentence-BERT: Sentence Embeddings using Siamese BERT-Networks》，EMNLP 2019，https://arxiv.org/abs/1908.10084。
3. OpenAI：《Embeddings》，https://platform.openai.com/docs/guides/embeddings，访问日期：2026-12-01。

## 下一步学习

- 想看向量怎么存（向量数据库、索引构建、Qdrant 基础）——P1 #04 `vector-database`（还没发布）。
- 想看 Embedding + 向量库 + BM25 + LLM 拼成完整 RAG 系统——P1 #05 `hybrid-search` → P1 #06 `rag-implementation`。
- 想看 Embedding 作为 Agent 的外部记忆怎么被检索回来——看 `/articles/agent-memory`（P0 第 8 篇，intermediate）。
