---
title: "RAG 深度优化：从能跑到好用的实战清单"
slug: rag-optimization
summary: "针对检索不准、排序不对、资料没用上三类故障，拆解混合检索、RRF 融合、交叉编码器重排、父子块切分、查询改写与离线评估的实现与取舍，并给出可运行的 RRF 验证代码。"
difficulty: advanced
read_time: 16
tags: ["rag", "mlops"]
published: true
---

## 学习目标

读完本文并完成实践任务后，你应该能够：

1. 定位 RAG 效果差的三个层次：检索层召回不足、排序层精度不够、生成层未使用资料。
2. 实现 BM25 + 向量双路检索，并用 RRF（Reciprocal Rank Fusion）融合两路结果。
3. 说明交叉编码器重排为什么比向量检索准、为什么只能用在 top-N 上。
4. 用父子块（Parent-Child）切分同时满足"检索精度"和"上下文完整"。
5. 设计一套离线评估方案，用固定数据集对比改动前后的检索命中率与引用准确率。

## 前置知识

- 需要先读 [什么是 RAG](/articles/what-is-rag)，理解索引与检索两条链路。
- 建议读 [Embedding 是什么](/articles/embedding-explained) 与 [向量数据库](/articles/vector-database)，理解相似度检索的实现。
- 需要能读写 Python；本文的可运行示例只用标准库，重排与评估部分需要额外依赖，已标注未运行。

## 为什么需要优化：四类典型故障

一个能跑通的最小 RAG（`embedding + 向量库 + k=3`）在演示时通常没问题，真实使用后会出现四类故障：

| 故障现象 | 根因层次 | 典型例子 |
|---|---|---|
| 文档明明在库里，就是搜不到 | 检索层 | 用户问"v2.1-beta 的错误码"，向量检索抓不住编号 |
| 搜到了但排名不对 | 排序层 | 真正能回答问题的片段被同主题的泛泛而谈挤下去 |
| 拼进提示词后模型答得很飘 | 生成层 | 资料没被约束使用，模型用自己的记忆作答 |
| token 用完了，资料被截断 | 预算层 | top-k 太大、片段太长，系统提示被挤掉 |

这四个层次要分开处理。把它们混在一起调参，会出现"改了提示词但其实是检索错了"的误判。

## 核心概念

### 稀疏检索与稠密检索

| 类型 | 代表 | 优势 | 劣势 |
|---|---|---|---|
| 稀疏检索 | BM25 | 精确词、编号、缩写命中好；可解释 | 同义改写抓不住，依赖分词质量 |
| 稠密检索 | Embedding + 向量库 | 语义相近、改写鲁棒 | 精确标识符差，模型与索引强绑定 |

两者互补，所以工程上常做**混合检索**：两路各取 top-50，再融合。

### 融合：RRF

RRF 只用排名、不用原始分数，避免"两路分数量纲不同无法相加"的问题。文档 d 的融合分数为：

```text
score(d) = Σ_i  1 / (k + rank_i(d))
```

其中 `k` 是平滑常数（RRF 原始论文取 60），`rank_i(d)` 是文档 d 在第 i 路结果中的名次（从 1 开始）。

### 重排：交叉编码器

向量检索属于**双塔**结构：查询和文档各自编码成向量，再算相似度。速度快，但两者在编码时互相看不到。

**交叉编码器**（Cross-Encoder）把"查询 + 文档"拼成一个输入送进模型，直接输出相关性分数。因为能看到两者的交互，精度通常更高，但每个候选都要跑一次前向，成本随候选数线性增长。所以只对 top-N 重排。

### 切分：从固定长度到父子块

| 策略 | 做法 | 适用 |
|---|---|---|
| 固定长度 | 按 token 数硬切，加重叠 | 结构混乱的纯文本 |
| 结构化切分 | 按 Markdown/HTML 标题层级切 | 有明确章节的文档 |
| 父子块 | 小 chunk 建索引，命中后取所属大块注入 | 需要上下文完整性的问答 |

### 查询改写

多轮对话里用户的问题经常不完整（"那它的缺点呢？"）。查询改写把它变成可独立检索的完整查询，属于**在检索前**做的优化，与重排（检索后）互补。

### 离线评估指标

| 指标 | 衡量什么 | 需要的数据 |
|---|---|---|
| Context Recall | 回答问题所需的信息有多少被检索到 | 问题 + 标准答案或标注片段 |
| Context Precision | 检索到的片段里有多少真正有用 | 问题 + 相关片段标注 |
| Faithfulness | 回答是否只依据给定上下文 | 回答 + 上下文 |
| Answer Relevancy | 回答与问题的相关程度 | 回答 + 问题 |

## 工作原理

完整的检索管线：

```text
Query（可能先经改写）
  │
  ├── BM25        top-50 ──┐
  │                        ├──▶ RRF 融合 ──▶ top-20 ──▶ Cross-Encoder 重排 ──▶ top-5
  └── 向量检索    top-50 ──┘
                                                              │
                                                              ▼
                                            父子块还原：取命中 chunk 的父块
                                                              │
                                                              ▼
                                            拼接提示词（带来源标注）+ token 预算裁剪
                                                              │
                                                              ▼
                                                       LLM 生成 + 引用校验
```

关键点说明：

- **两路召回数量要一致**才能让 RRF 公平比较；只出现在一路的文档，另一路视为无名次。
- **融合后仍要截断**。RRF 只负责排序，top-20 是重排成本与召回的折中。
- **父块还原放在重排之后**。先按小块排序，再把胜出的小块替换成它所属的大块，避免大块互相竞争时互相稀释。

## 执行流程

1. 接收原始问题，判断是否需要改写（多轮、指代、缩写）。
2. 并行发起 BM25 与向量检索，各自返回 top-50。
3. RRF 融合，得到统一排名，截取 top-20。
4. 取 top-20 对应的 chunk 文本，构造"查询-文档"对，送交叉编码器打分。
5. 按分数排序取 top-5，并把每个 chunk 替换为其父块。
6. 元数据过滤（权限、时间、来源白名单）——**必须在注入前完成**。
7. 计算 token 总量，超出预算时按分数从低到高丢弃。
8. 拼接提示词，要求模型只依据资料作答并标注来源。
9. 生成回答，校验引用 ID 是否都在本次注入集合内。
10. 记录检索结果、融合排名、重排分数、token 用量，供离线评估。

失败路径：

| 失败点 | 表现 | 处理 |
|---|---|---|
| BM25 分词失败 | 中文被切成单字，召回质量下降 | 使用分词器而非按空格切分 |
| 某一路超时 | 单路结果为空却仍走融合 | 设超时，记录降级状态，不要静默 |
| 重排模型加载失败 | 服务启动即崩溃 | 启动时探活，失败则降级为不重排 |
| 父块过大 | 注入后超预算 | 对父块再做截断，保留命中句附近窗口 |
| 引用校验失败 | 回答引用了不存在的来源 | 标记该回答为"引用不可信"，进入人工复核队列 |

## 环境与依赖

| 项目 | 内容 |
|---|---|
| 验证日期 | 2026-12-01 |
| 操作系统 | Windows 11 |
| Python | 3.12.2 |
| 可运行示例依赖 | 无第三方依赖（仅标准库） |
| 重排 / 切分 / 评估片段 | 需要 `sentence-transformers`、`langchain-text-splitters`、`ragas`，本机未安装、未运行 |
| 模型 / SDK | 未调用任何模型，未做效果对比实验 |
| 硬件 | 若自行运行重排，需要能加载数百 MB 到数 GB 的模型 |

本文**不提供"提升 X%"这类结论**：没有在固定数据集上跑过的收益数字不可信，收益取决于你的语料和查询分布。

## 代码实战

### RRF 融合：完整可运行示例

这段代码只依赖标准库，用来验证融合公式与你对"单路独有文档得分更低"的直觉。

```python
"""RRF（Reciprocal Rank Fusion）融合多路检索结果，纯标准库。"""

from typing import Iterable


def reciprocal_rank_fusion(ranked_lists: Iterable[list[str]], k: int = 60) -> list[tuple[str, float]]:
    scores: dict[str, float] = {}
    for ranked in ranked_lists:
        for rank, doc_id in enumerate(ranked, start=1):
            scores[doc_id] = scores.get(doc_id, 0.0) + 1.0 / (k + rank)
    return sorted(scores.items(), key=lambda kv: kv[1], reverse=True)


def main() -> None:
    # 左：BM25 的排名（精确词命中靠前）；右：向量检索的排名（语义相近靠前）
    bm25 = ["doc-17", "doc-03", "doc-42", "doc-08"]
    vector = ["doc-42", "doc-08", "doc-17", "doc-99"]

    fused = reciprocal_rank_fusion([bm25, vector], k=60)
    print("doc_id     bm25_rank  vector_rank  rrf_score")
    for doc_id, score in fused:
        b = bm25.index(doc_id) + 1 if doc_id in bm25 else "-"
        v = vector.index(doc_id) + 1 if doc_id in vector else "-"
        print(f"{doc_id}      {str(b):>9}  {str(v):>11}  {score:.6f}")

    top1 = fused[0][0]
    print(f"融合后第一名={top1}（在 BM25 中第 {bm25.index(top1) + 1} 名，在向量中第 {vector.index(top1) + 1} 名）")
    print(f"只在单路出现的 doc-99 得分={dict(fused)['doc-99']:.6f}")


if __name__ == "__main__":
    main()
```

运行命令（PowerShell）：

```powershell
python rrf_demo.py
```

**真实运行输出**：

```text
doc_id     bm25_rank  vector_rank  rrf_score
doc-17              1            3  0.032266
doc-42              3            1  0.032266
doc-08              4            2  0.031754
doc-03              2            -  0.016129
doc-99              -            4  0.015625
融合后第一名=doc-17（在 BM25 中第 1 名，在向量中第 3 名）
只在单路出现的 doc-99 得分=0.015625
```

### RRF 输出的三个结论

1. **两路都靠前的文档胜出**：`doc-17` 与 `doc-42` 分数相同（0.032266），因为它们的排名组合都是 (1, 3) 与 (3, 1)，RRF 对这种对称组合给同一分数。融合排序时出现并列是正常现象，需要二级排序规则（例如按重排分数）。
2. **单路命中的文档分数明显更低**：`doc-03` 在 BM25 排第 2，但没有进向量结果，得分只有 0.016129。这说明 RRF 天然偏好"两路都认可"的文档。
3. **`k` 影响分数压缩程度**：`k=60` 时相邻名次的分数差很小，融合更"平缓"；`k` 取小值会放大头部文档的优势。

### 交叉编码器重排：关键片段，未运行

```python
# 关键代码片段：需要下载重排模型，本机未安装 sentence-transformers，未运行
from sentence_transformers import CrossEncoder

reranker = CrossEncoder("BAAI/bge-reranker-v2-m3")

pairs = [[query, doc.text] for doc in fused_top20]
scores = reranker.predict(pairs, convert_to_numpy=True)

reranked = sorted(zip(fused_top20, scores), key=lambda x: x[1], reverse=True)
final_docs = [doc for doc, _ in reranked[:5]]
```

工程注意：`predict` 一次传入 20 对会让显存峰值随长度和 batch 增长，需要设 batch size；模型首次加载慢，应在服务启动阶段预热。

### 父子块：数据模型

父子关系用外键保存，检索只查 child，注入时回表取 parent：

```sql
CREATE TABLE chunks (
    id          VARCHAR(64) PRIMARY KEY,
    parent_id   VARCHAR(64) NULL,      -- 父块为空表示自身就是父块
    doc_id      VARCHAR(64) NOT NULL,
    level       TINYINT NOT NULL,      -- 1=parent, 2=child
    content     TEXT NOT NULL,
    access      VARCHAR(16) NOT NULL   -- public / internal，检索阶段过滤
);

CREATE INDEX idx_chunks_parent ON chunks (parent_id);
CREATE INDEX idx_chunks_doc ON chunks (doc_id, level);
```

向量库侧只对 `level=2`（child）建索引，元数据里带上 `parent_id` 与 `access`。

### 查询改写：关键片段，未运行

```python
# 关键代码片段：依赖 llm 客户端与对话历史，未运行
REWRITE_PROMPT = """根据对话历史，把用户当前问题改写为一个独立、完整、可检索的查询。
只输出改写后的查询，不要解释。

历史：
{history}

当前问题：{question}
"""
rewritten = llm.invoke(REWRITE_PROMPT.format(history=history, question=question))
```

改写会引入新风险：改写错误会让检索偏离原意。建议保留原始查询与改写查询**两路检索**，融合后再截断。

### 离线评估：伪代码

评估框架的 API 在不同版本间变动较大，这里只给出流程，具体调用请按你安装的版本查阅官方文档：

```text
准备数据集：每条样本 = { question, reference_answer, gold_chunk_ids }
for sample in dataset:
    chunks = 检索(sample.question)              # 复用线上同一套管线
    answer = 生成(sample.question, chunks)
    记录：chunk_ids = [c.id for c in chunks]
    记录：answer_text = answer

计算检索指标：用 gold_chunk_ids 与 chunk_ids 算 recall / precision
计算生成指标：用 answer_text 与 chunks 算「是否只依据上下文」（faithfulness）
计算引用指标：answer 中引用的 ID 是否都在 chunk_ids 中
按日期与配置版本归档，用于改动前后对比
```

四条指标的含义见 [什么是 RAG](/articles/what-is-rag) 的同一小节，评估工具可选用 ragas 等框架，但指标定义要先对齐，否则跨工具的数字不可比。

## 技术方案对比与取舍

### 融合算法

| 方案 | 优点 | 缺点 | 适用 |
|---|---|---|---|
| RRF | 不需要归一化分数，鲁棒，实现简单 | 丢掉分数大小信息，只保留排名 | 两路分数量纲不同（最常见） |
| 加权分数融合 | 保留分数信息，可调权重 | 需要归一化，权重依赖数据集 | 两路分数已校准时 |
| 学习排序（LTR） | 能利用多特征 | 需要标注数据与训练流程 | 有稳定标注和较大流量时 |

### 重排方案

| 方案 | 精度 | 延迟 | 成本 |
|---|---|---|---|
| 不重排 | 低 | 最低 | 无 |
| 交叉编码器 | 较高 | 中（随候选数线性） | 需要 GPU 或托管服务 |
| LLM 打分重排 | 高（但受提示词影响大） | 高 | 每次候选都要一次 LLM 调用，最贵 |

选择条件：候选数在 20～50、延迟预算允许几十到几百毫秒，交叉编码器通常是性价比最高的选择；LLM 重排只适合候选极少且质量优先的场景。

### 切分策略

| 方案 | 检索精度 | 上下文完整性 | 实现复杂度 |
|---|---|---|---|
| 固定长度 | 中 | 低 | 低 |
| 结构化切分 | 中高 | 中 | 中（依赖解析质量） |
| 父子块 | 高 | 高 | 高（需要双写与回表） |

### 评估方式

| 方式 | 优点 | 局限 |
|---|---|---|
| 小规模人工盲评 | 判断最准 | 成本高，覆盖少，难以回归 |
| 自动指标（见上） | 可批量、可回归 | 指标与真实体验不完全一致 |
| 线上 A/B | 反映真实效果 | 需要流量与埋点，周期长 |

推荐顺序：先用小规模人工确认方向，再用自动指标做回归，最后用小流量 A/B 验证。

## 生产环境中的常见问题

### 改动没有基线，无法判断好坏

最常见的失控方式：同时改切分、top-k、提示词，然后"感觉变好了"。必须一次只改一个变量，并在固定数据集上对比指标。

### 重排模型的输入被截断

交叉编码器有最大长度限制，chunk 太长会被截断，评分基于残缺文本。要么控制 chunk 长度，要么在重排前裁剪到关键段落。

### 融合掩盖了单路故障

某一路返回空结果时不报错，融合照样给出排名，质量悄悄下降。必须记录每路召回数量并在监控里告警。

### 父块导致 token 爆炸

父块通常 800～1500 token，取 5 个父块就可能超出预算。需要按剩余预算动态决定取几个父块，而不是固定 5 个。

### 权限过滤位置错误

在重排之后才过滤，意味着无权文档参与了打分与排序，可能影响其他文档的名次（极端情况下越权内容进入引用列表）。过滤必须放在检索请求里。

### 改写引入意图漂移

查询改写模型可能改变用户原意，尤其是含否定、时间限定的问题。保留原查询、记录改写前后结果差异，是必要的兜底。

### 评估集与线上分布不一致

评估集全是"标准问法"，线上全是口语提问，指标会虚高。评估集应从真实日志采样，并持续补充新问题。

## 工程实践建议

1. **分层定位问题**：先看检索命中率，再看排序，最后才调提示词。顺序错了会浪费时间。
2. **一次只改一个变量**，并用固定数据集对比；改动记录到配置版本里。
3. **融合、重排、切分参数全部配置化**，不同业务线用不同组合。
4. **记录全链路中间结果**：两路召回、融合排名、重排分数、最终注入内容、token 数。
5. **重排与改写都要有降级开关**：任一环节故障时能退回"纯向量 + 原查询"。
6. **权限过滤前置且不可关闭**，这是安全边界，不是性能选项。
7. **先算成本再调 top-k**：注入 token 数与成本线性相关，效果提升往往远小于成本增长。

第 1、2、4 条直接对应本文示例与流程设计；第 5、6、7 条是工程原则，阈值需按你的业务实测。

## 实践任务

### 任务一：扩展 RRF 支持三路

给 `reciprocal_rank_fusion` 增加第三路（例如按文档更新时间排序的"新鲜度"路）。要求：

- 用 `k=60` 与 `k=10` 各跑一次，对比排序变化。
- 写一段说明：为什么 `k` 变小时头部文档优势更大。

### 任务二：实现父块还原

把 `chunks` 表结构落到 SQLite，插入 3 个父块、每个 3 个子块，实现"按子块 ID 查父块"的函数。要求：

- 检索结果先按子块排序，再替换为父块。
- 统计替换前后注入文本的 token 估算值，说明预算影响。

### 任务三：搭一个 30 条样本的评估集

从你的业务文档里挑 10 个问题，每个问题写 3 种问法（标准问法、口语问法、含缩写问法），共 30 条。要求：

- 标注每条对应的正确 chunk（gold ID）。
- 跑一遍 retrieval recall，记录数值。
- 改一个变量（例如把 `k` 从 60 改成 10，或加结构化切分），再跑一次并对比。

## 总结

- RAG 效果差要分四层看：检索、排序、生成、预算；混在一起调参会误判。
- 混合检索解决"精确词 vs 语义"的互补问题，RRF 用排名融合绕开分数量纲不一致。
- 交叉编码器精度更高但成本随候选数增长，只用于 top-N 重排。
- 父子块把"检索用小块、注入用大块"拆开，代价是需要双写与回表。
- 查询改写与重排一个在检索前、一个在检索后，不能相互替代。
- 没有固定评估集的优化不算优化；指标要与评估工具的定义对齐。
- 权限过滤必须在检索阶段完成。

## 参考资料

1. Cormack 等：《Reciprocal Rank Fusion outperforms Condorcet and individual Rank Learning Methods》，SIGIR 2009，https://dl.acm.org/doi/10.1145/1571941.1572114 ，访问日期：2026-12-01。
2. Robertson、Zaragoza：《The Probabilistic Relevance Framework: BM25 and Beyond》，2009，https://www.staff.city.ac.uk/~sbrp622/papers/foundations_bm25_review.pdf ，访问日期：2026-12-01。
3. Nogueira、Cho：《Passage Re-ranking with BERT》，arXiv:1901.04085，2019，https://arxiv.org/abs/1901.04085 ，访问日期：2026-12-01。
4. Es 等：《RAGAS: Automated Evaluation of Retrieval Augmented Generation》，arXiv:2309.15217，2023，https://arxiv.org/abs/2309.15217 ，访问日期：2026-12-01。
5. Gao 等：《Retrieval-Augmented Generation for Large Language Models: A Survey》，arXiv:2312.10997，2023，https://arxiv.org/abs/2312.10997 ，访问日期：2026-12-01。
6. BAAI 重排模型卡：https://huggingface.co/BAAI/bge-reranker-v2-m3 ，访问日期：2026-12-01。
7. LangChain 文档：《Text splitters》，https://python.langchain.com/docs/concepts/text_splitters/ ，访问日期：2026-12-01。

## 下一步学习

- 想先补齐基础链路，读 [RAG 完整实现](/articles/rag-implementation)，那篇覆盖解析、切分、写入、查询的完整代码结构。
- 想专门解决"精确编号搜不到"，读 [混合检索](/articles/hybrid-search)，对比 BM25 与向量的实测差异。
- 想深入重排与查询改写的具体调参，读 [重排与查询改写](/articles/rerank-query-rewrite)。
- 想让检索本身具备多步推理能力，读 [Agentic RAG](/articles/agentic-rag)。
