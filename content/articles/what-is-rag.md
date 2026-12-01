---
title: "什么是 RAG？检索增强生成完全指南"
slug: what-is-rag
summary: "从索引与检索两个阶段讲清 RAG 的完整链路，用一个不依赖 API 的玩具实现观察相似度检索的局限，并对比 RAG、微调与长上下文三种接入知识的方式。"
difficulty: intermediate
read_time: 13
tags: ["rag", "llm"]
published: true
---

## 学习目标

读完本文并完成实践任务后，你应该能够：

1. 画出 RAG 的离线索引与在线查询两条链路，说明每一步的输入输出。
2. 解释切分（chunking）、向量化、相似度检索、上下文拼接四个环节各自可能失败在哪里。
3. 运行一个只用标准库的 RAG 玩具实现，观察字符级哈希向量为什么分不清语义。
4. 在 RAG、微调、长上下文直塞三种方案之间，根据知识更新频率、数据规模和成本做出选择。
5. 列出上线 RAG 前必须补齐的三件事：权限过滤、评测集、引用溯源。

## 前置知识

- 需要理解 LLM 的输入输出与 token 概念，见 [大语言模型（LLM）入门](/articles/llm-explained)。
- 建议先读 [Embedding 是什么](/articles/embedding-explained)，理解"文本变成向量、相似度用余弦或点积衡量"。
- 需要能跑 Python 脚本；本文主示例只用标准库。

## 为什么需要 RAG

大语言模型有三个与知识有关的固有局限：

| 局限 | 具体表现 | 后果 |
|---|---|---|
| 知识截止 | 训练数据有截止时间 | 问最新政策、新版本 API 就答错 |
| 幻觉 | 不知道时也会生成看似合理的内容 | 事实性问答不可直接采信 |
| 领域盲区 | 没见过企业内部文档、私有代码库 | 对业务细节答不出或答错 |

RAG（Retrieval-Augmented Generation，检索增强生成）的思路是：**回答前先查资料，把查到的片段放进提示词，让模型基于资料作答**。它不改变模型权重，因此：

- 知识更新只需要更新索引，不需要重新训练；
- 回答可以引用来源，便于核对；
- 相比把所有文档塞进上下文，只注入相关片段，token 成本更低。

不适用的场景：

- 需要模型改变**说话风格**或固定输出格式 → 微调更直接。
- 检索源本身不可靠、文档质量差 → RAG 只会把错误内容包装得更可信。
- 需要跨文档做复杂推理与计算 → 单纯检索不够，需要 Agent 或工具配合。

## 核心概念

### 两个阶段

| 阶段 | 何时执行 | 主要工作 |
|---|---|---|
| 索引（Indexing） | 离线，文档变更时 | 切分文档 → 向量化 → 写入向量库 |
| 检索与生成（Retrieval + Generation） | 在线，每次提问 | 问题向量化 → 相似度检索 → 拼接提示词 → 生成回答 |

### 切分（Chunking）

文档必须切成片段才能被单独检索。切分粒度直接决定效果：

- **太小**：一个片段缺上下文，模型读到"该参数默认 30"却不知道是哪个参数。
- **太大**：一个片段混入多个主题，向量被平均掉，检索精度下降，并且浪费 token。

### 向量化与相似度

Embedding 模型把文本映射成固定维度向量，语义相近的文本在向量空间中距离更近。检索就是找"距离最近"的若干片段。这里有两个容易忽略的点：

- **不同 Embedding 模型的向量不可混用**，换模型必须重建索引。
- **相似度高不等于有用**。向量捕捉的是语义接近，不是"能回答这个问题"。

### 上下文拼接

检索到的片段要拼进提示词，通常包含三部分：角色与约束（只依据资料回答）、资料正文（带来源标记）、用户问题。拼接策略决定了模型会不会真的用资料。

### 引用与溯源

每个片段携带来源元数据（文档 ID、标题、章节、更新时间），生成时要求模型标注引用。这既是可信度手段，也是排错手段——回答错了可以回溯到具体片段。

## 工作原理

```text
【离线索引】
原始文档 ──▶ 解析（PDF/HTML/Markdown）
              │
              ▼
         切分为 chunk ──▶ Embedding 模型 ──▶ 向量 + 元数据 ──▶ 向量库

【在线查询】
用户问题 ──▶ 问题向量化 ──▶ 向量库检索 top-k
                                │
                                ▼
                        取回片段 + 来源元数据
                                │
                                ▼
                  拼接提示词（约束 + 资料 + 问题）
                                │
                                ▼
                          LLM 生成回答（带引用）
```

两条链路共享同一个 Embedding 模型，这是最容易出错的一致性约束：索引和查询用的模型、维度、归一化方式必须完全一致，否则相似度没有意义。

## 执行流程

### 离线部分

1. 采集文档，记录来源与版本。
2. 解析成纯文本，保留章节结构（标题层级通常要保留到元数据里）。
3. 按语义边界切分，控制每块长度并设置重叠。
4. 批量调用 Embedding 模型，得到向量。
5. 写入向量库，同时写入元数据（来源、章节、更新时间、权限标签）。

### 在线部分

1. 接收用户问题，做必要的改写（多轮对话时尤其需要）。
2. 用同一 Embedding 模型把问题转向量。
3. 按相似度检索 top-k，并叠加元数据过滤（如按文档权限、时间范围）。
4. 取出片段正文与来源，按相关度排序后拼接。
5. 调用 LLM 生成回答，要求标注引用；资料里没有就说"资料中未提及"。
6. 记录检索结果、token 用量、引用来源，供后续评估。

### 失败路径

| 失败点 | 表现 | 排查方向 |
|---|---|---|
| 解析丢内容 | 表格、扫描件文字整段丢失 | 换解析器，检查页数与字符数 |
| 切分破坏语义 | 检索命中但回答缺上下文 | 调整切分粒度、加父子块 |
| 检索不到 | top-k 全是无关片段 | 检查 Embedding 模型、是否要混合检索 |
| 检索到但没用上 | 回答忽略资料 | 提示词约束、片段位置、长度截断 |
| 权限越界 | 检索到用户无权看的文档 | 元数据过滤必须在检索阶段做，不能只在展示层做 |
| 索引过期 | 文档已更新但回答仍是旧内容 | 增量更新 + 版本校验 |

## 环境与依赖

| 项目 | 内容 |
|---|---|
| 验证日期 | 2026-12-01 |
| 操作系统 | Windows 11 |
| Python | 3.12.2 |
| 主示例依赖 | 无第三方依赖（`hashlib`、`math`、`re`） |
| LangChain 片段 | 未安装、未运行，仅给出结构示意 |
| 模型 / SDK | 未调用 Embedding 模型与 LLM，主示例用字符哈希代替 |
| 硬件 | 无特殊要求 |

## 代码实战

### 不依赖 API 的最小实现

**完整可运行示例**。这里的向量是字符 bigram 哈希，属于**玩具级实现**，只验证"切分 → 向量化 → 检索"的流程，不代表检索质量。

```python
"""字符 bigram 哈希向量的检索演示：只验证流程，不代表语义检索质量。"""

import hashlib
import math
import re

DOCS = {
    "d1": "Transformer 的自注意力机制让每个 token 关注序列中的所有位置。",
    "d2": "RAG 通过检索外部文档，把相关片段拼进提示词再让模型回答。",
    "d3": "LoRA 用低秩矩阵近似权重增量，只训练少量参数。",
}


def embed(text: str, dim: int = 512) -> list[float]:
    """演示用向量：字符 bigram 哈希到固定维度，再做 L2 归一化。"""
    vec = [0.0] * dim
    clean = re.sub(r"\s", "", text)
    for i in range(len(clean) - 1):
        gram = clean[i:i + 2]
        idx = int(hashlib.md5(gram.encode()).hexdigest(), 16) % dim
        vec[idx] += 1.0
    norm = math.sqrt(sum(v * v for v in vec)) or 1.0
    return [v / norm for v in vec]


def cosine(a, b):
    return sum(x * y for x, y in zip(a, b))


def retrieve(query: str, k: int = 2):
    qv = embed(query)
    scored = [(did, cosine(qv, embed(text))) for did, text in DOCS.items()]
    return sorted(scored, key=lambda x: -x[1])[:k]


query = "检索增强生成怎么工作？"
print(f"query={query}")
for did, score in retrieve(query):
    print(f"  {did} score={score:.3f} {DOCS[did][:14]}...")
```

运行命令（PowerShell）：

```powershell
python rag_toy.py
```

**真实运行输出**：

```text
query=检索增强生成怎么工作？
  d1 score=0.098 Transformer 的自...
  d2 score=0.056 RAG 通过检索外部文档，把...
```

### 输出解读

讲 RAG 的 `d2` 只排第二，且分数明显低于讲注意力的 `d1`。原因很具体：查询"检索增强生成怎么工作"和文档 `d2` 的字符 bigram 重叠很少（`d2` 里写的是"检索外部文档""拼进提示词"），而字符哈希向量**完全不具备语义能力**，抓不到"检索增强生成 = RAG"这层等价关系。

这个反例说明三件事：

1. **Embedding 模型决定检索上限**，用玩具向量调参没有意义。
2. **查询与文档的用词差异是真实问题**，需要语义 Embedding，必要时配合查询改写。
3. **top-k 排序不等于正确**，上线必须有评测集验证召回。

### 真实工程中的写法

**关键代码片段，依赖 LangChain 与 API Key，本机未运行**。这里只用来展示工程形态，不是可直接复制运行的验证代码：

```python
from langchain_chroma import Chroma
from langchain_openai import ChatOpenAI, OpenAIEmbeddings
from langchain_text_splitters import RecursiveCharacterTextSplitter

# documents 需要是 langchain_core.documents.Document 列表
splitter = RecursiveCharacterTextSplitter(chunk_size=500, chunk_overlap=50)
chunks = splitter.split_documents(documents)

embeddings = OpenAIEmbeddings(model="text-embedding-3-small")
vectorstore = Chroma.from_documents(chunks, embeddings, persist_directory="./chroma")

docs = vectorstore.as_retriever(search_kwargs={"k": 3}).invoke("什么是注意力机制？")
context = "\n\n".join(d.page_content for d in docs)
answer = ChatOpenAI(model="gpt-4o-mini", temperature=0).invoke(
    "仅根据以下资料回答，资料中没有就说明未提及：\n" + context
)
print(answer.content)
```

这段代码省略了生产必需的部分：错误处理、超时、批量向量化、元数据过滤、增量更新。完整实现见 [RAG 完整实现](/articles/rag-implementation)。

## 技术方案对比与取舍

### RAG、微调、长上下文直塞

| 维度 | RAG | 微调 | 长上下文直塞 |
|---|---|---|---|
| 知识更新 | 改索引即可 | 需重新训练 | 改输入即可 |
| 单次成本 | 检索 + 注入少量片段 | 推理成本不变，训练成本高 | 每次请求都付全文 token |
| 可溯源 | 可引用具体片段 | 知识内化在权重中，难溯源 | 可引用原文 |
| 适合规模 | 文档量大、需要按需取用 | 风格、格式、领域语言 | 文档量小、问题集中在少数文档 |
| 主要风险 | 检索不准 → 答非所问 | 过拟合、灾难性遗忘 | 成本高、长上下文中间信息被忽略 |

判断条件：

- 知识经常变、需要溯源 → 选 RAG。
- 需要改变输出风格或稳定格式 → 选微调；两者可以叠加。
- 语料只有几万字、且每次都要通读 → 长上下文可能更简单，但要先算清成本。

### 向量库选型

| 方案 | 适合条件 | 注意点 |
|---|---|---|
| 内存索引（如 faiss、numpy 暴力检索） | 原型验证、数据量小 | 无持久化与并发能力 |
| 单机向量库（如 Chroma） | 单服务、数据量中等 | 需要自己处理备份与扩容 |
| 托管向量服务 | 多租户、需要弹性 | 数据出网、按量计费、迁移成本 |

### 纯向量检索与混合检索

纯向量检索对精确标识符（产品编号、错误码、人名）表现差，因为它优化的是语义相似。工程上常用 BM25 + 向量混合检索，再用 RRF 融合，对应实现见 [混合检索](/articles/hybrid-search) 与 [RAG 深度优化](/articles/rag-optimization)。

## 生产环境中的常见问题

### 权限过滤必须发生在检索阶段

如果先检索再在展示层过滤，模型已经"看过"无权内容，可能通过措辞泄露。正确做法是把权限标签写进元数据，在检索请求里带上过滤条件。

### 增量更新与删除

文档会修改和下线，索引必须能同步。要按文档 ID 建立映射，支持"删除旧版本片段再写入新版本"，否则会出现新旧内容同时被检索到。

### token 预算被检索结果吃光

top-k 调大、片段变长，会让系统提示和历史对话被挤掉。必须在拼接前计算 token 总数，按预算动态调整 k 或做结果压缩。

### 相似度阈值的陷阱

给相似度设阈值过滤"不相关结果"看起来合理，但不同 Embedding 模型的分数分布不同，同一个阈值不能跨模型复用。阈值应该在你自己评测集上标定。

### 评测缺失

只靠"感觉答得不错"无法判断改动是变好还是变坏。至少准备 50～100 条带标准答案的问题，分别统计检索命中率和回答正确率。评估指标与方法见 [RAG 深度优化](/articles/rag-optimization)。

### 引用错配

模型可能把 A 片段的内容标成 B 来源。要在应用层做引用校验（引用 ID 必须出现在本次注入的片段集合里），并在评测中统计引用准确率。

## 工程实践建议

1. **先固定 Embedding 模型，再谈调优**：换模型意味着重建索引，应尽早确定。
2. **保留章节结构与来源元数据**：切分时丢掉的信息，后面很难补回来。
3. **把 top-k 和 token 预算做成配置**：不同问题类型需要不同的注入量。
4. **权限与可见性写进元数据**：这是检索阶段的前置条件，不是展示层的装饰。
5. **建立最小评测集再上线**：没有基线的优化都是猜测。
6. **记录检索结果**：线上问题大部分是"检索错了"，而不是"模型不会答"，没有记录就无法定位。

第 1、2、4 条与本文示例直接对应；第 5、6 条是工程原则，规模取决于你的文档量和问题分布。

## 实践任务

### 任务一：扩充语料，观察检索失效

在 `DOCS` 里加入 3 条以上文档（其中一条要与 RAG 语义相关但用词完全不同，例如"先查资料再作答可以降低编造内容的概率"）。要求：

- 打印新的检索结果与分数。
- 说明为什么新加的语义相关文档仍然排不到第一。
- 结论写成一句话，说明这个玩具实现的能力边界。

### 任务二：加入一个真正的语义向量

安装 `sentence-transformers`，用一个小型多语言 Embedding 模型替换 `embed` 函数，重跑同样的查询。要求：

- 记录替换前后 `d2` 的排名变化。
- 观察不同模型下同一对文本的相似度分数差异，说明"阈值不能跨模型复用"。

### 任务三：实现元数据过滤

给每条文档加 `access` 字段（`public` / `internal`），在 `retrieve` 中加入过滤参数。要求：

- 用 `access="public"` 检索，确认 `internal` 文档不会出现在结果里。
- 说明为什么过滤要在相似度排序前后都考虑。

## 总结

- RAG 由离线索引和在线检索生成两条链路组成，两条链路必须使用同一个 Embedding 模型。
- 切分粒度决定检索精度与上下文完整性的平衡，是影响效果最大的可调项之一。
- 相似度高不等于能回答问题；检索质量必须用带标准答案的评测集衡量。
- RAG 适合知识频繁更新、需要溯源的场景；风格与格式需求应交给微调；语料很小时长上下文可能更简单。
- 权限过滤必须放在检索阶段，索引需要支持增量更新与删除。
- 玩具实现能验证流程，但不能验证质量——真实系统必须换成语义 Embedding 并做混合检索。

## 参考资料

1. Lewis 等：《Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks》，arXiv:2005.11401，2020，https://arxiv.org/abs/2005.11401 ，访问日期：2026-12-01。
2. Gao 等：《Retrieval-Augmented Generation for Large Language Models: A Survey》，arXiv:2312.10997，2023，https://arxiv.org/abs/2312.10997 ，访问日期：2026-12-01。
3. OpenAI Embeddings 指南：https://platform.openai.com/docs/guides/embeddings ，访问日期：2026-12-01。
4. LangChain 文档：《Text splitters》，https://python.langchain.com/docs/concepts/text_splitters/ ，访问日期：2026-12-01。
5. Chroma 文档：https://docs.trychroma.com/ ，访问日期：2026-12-01。

## 下一步学习

- 想弄清楚"文本怎么变成向量、相似度怎么算"，读 [Embedding 是什么](/articles/embedding-explained)。
- 想知道向量库怎么选、索引怎么建，读 [向量数据库](/articles/vector-database)。
- 想把流程真正工程化（切分策略、增量更新、检索接口），读 [RAG 完整实现](/articles/rag-implementation)。
- 想解决"精确编号搜不到"这类问题，读 [混合检索](/articles/hybrid-search)，再往下是 [重排与查询改写](/articles/rerank-query-rewrite)。
