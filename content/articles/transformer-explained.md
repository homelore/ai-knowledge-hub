---
title: "Transformer 架构入门：Attention is All You Need"
slug: transformer-explained
summary: "拆解 Transformer 的自注意力、多头机制、位置编码与残差归一化，用 numpy 手写注意力验证权重归一化和因果掩码，并纠正原论文使用 Pre-LN 的常见误传。"
difficulty: beginner
read_time: 14
tags: ["transformer", "llm"]
published: true
---

## 学习目标

读完本文并完成实践任务后，你应该能够：

1. 用 Q、K、V 三个矩阵解释自注意力的计算过程，并说明缩放因子 1/√d_k 的作用。
2. 用 numpy 手写 scaled dot-product attention，验证注意力权重按行归一化、因果掩码后看不到未来 token。
3. 区分 Post-LN（原论文）与 Pre-LN（现代 LLM 常用）在残差结构上的位置差异。
4. 说明位置编码为什么必需，以及正弦编码、可学习嵌入、RoPE 三者的取舍。
5. 判断一个模型属于 Encoder-only、Decoder-only 还是 Encoder-Decoder，并说明它适合什么任务。

## 前置知识

- 需要理解向量和矩阵乘法的含义，能看懂"形状为 (n, d) 的矩阵乘以 (d, m) 的矩阵"。
- 需要能跑 Python 脚本；本文示例依赖 numpy。
- 建议先读 [大语言模型（LLM）入门](/articles/llm-explained)，了解"下一 token 预测"的整体位置。
- 不需要事先了解卷积或循环网络，本文会在对比时简单说明。

## 为什么需要 Transformer

2017 年之前，序列建模的主流是循环网络（RNN / LSTM）和卷积网络（CNN），两者都有结构性限制：

| 架构 | 计算方式 | 主要限制 |
|---|---|---|
| RNN / LSTM | 按时间步递推，第 t 步依赖第 t-1 步 | 无法在时间维并行；长距离依赖要靠隐状态一路传递，信息会衰减 |
| CNN | 固定窗口卷积，叠层扩大感受野 | 要覆盖长距离需要很多层；每层的"视野"仍是局部的 |
| Transformer | 每个位置直接与所有位置交互 | 计算量随序列长度平方增长；需要显式注入位置信息 |

Transformer 的选择是：**放弃逐步递推，让每个位置一次性看到整个序列**。这带来两个直接后果：

- **训练可并行**：整段序列的注意力可以写成矩阵乘法，一次算完。
- **路径短**：任意两个位置之间只有一层注意力的距离，长距离依赖不需要逐级传递。

代价是注意力对序列长度的复杂度是平方级，这也是长上下文场景要做稀疏注意力、分块、KV Cache 优化的原因。

## 核心概念

### 自注意力（Self-Attention）

每个 token 的表示会被线性变换成三个向量：

| 向量 | 含义 | 直观解释 |
|---|---|---|
| Query（Q） | 这个位置想找什么信息 | "我在理解当前词时需要什么" |
| Key（K） | 这个位置能提供什么信息 | "我是什么类型的信息" |
| Value（V） | 这个位置实际携带的内容 | "被选中后我贡献什么" |

注意力权重由 Q 与 K 的点积决定，加权求和的对象是 V。写成公式：

```text
Attention(Q, K, V) = softmax(Q · Kᵀ / sqrt(d_k)) · V
```

为什么除以 √d_k：点积的方差随维度 d_k 线性增长，维度大时 softmax 输入过大会让分布极端尖锐、梯度接近消失。缩放让方差回到可控范围。

### 多头注意力（Multi-Head Attention）

一组 Q/K/V 只能学到一种"关注模式"。多头注意力把 d_model 维拆成 h 份，每份独立计算注意力再拼接：

```text
d_model = 512, h = 8  →  每个头 d_k = d_v = 512 / 8 = 64
8 个头各自算 Attention(head_i)  →  拼接成 512 维  →  再过一个线性层
```

不同头可以学到不同类型的关系（局部搭配、指代、句法依赖等），但"每个头具体学到了什么"需要可解释性实验来确认，不能凭直觉断言。

### 位置编码（Positional Encoding）

自注意力本身是**置换等变**的：把输入序列打乱，输出只是跟着打乱，模型无法从内容本身知道顺序。所以必须额外注入位置信息。

| 方案 | 做法 | 特点 |
|---|---|---|
| 正弦位置编码 | 用不同频率的 sin/cos 函数生成固定向量，加到词嵌入上 | 原论文方案，无需训练，可外推到比训练更长的序列（效果有限） |
| 可学习位置嵌入 | 为每个位置索引训练一个向量 | 实现简单，但超出训练长度就没有对应参数 |
| RoPE（旋转位置编码） | 对 Q/K 施加与位置相关的旋转，使点积携带相对位置信息 | 现代 LLM 常用，便于表达相对位置 |

### 残差与归一化：Post-LN 与 Pre-LN

这是最容易记错的一处。原论文《Attention Is All You Need》用的是 **Post-LN**：

```text
Post-LN（原论文）:  x = LayerNorm(x + Sublayer(x))
Pre-LN（现代常用）: x = x + Sublayer(LayerNorm(x))
```

两者差别在于 LayerNorm 放在残差相加之前还是之后：

- **Post-LN**：归一化在残差之后，深层网络训练时需要学习率预热（warmup）才稳定。
- **Pre-LN**：归一化在子层输入侧，残差主干是"干净"的直连路径，深层训练更稳定，因此被后续多数 LLM 采用。

Xiong 等（2020）从理论和实验上分析了 Post-LN 需要 warmup、Pre-LN 更稳定的原因。此外，很多现代模型用 **RMSNorm** 替代 LayerNorm，去掉了均值中心化，只做均方根缩放。

所以"原论文用了 Pre-LN"是一个常见误传，实际相反：**原论文是 Post-LN，Pre-LN 是后来的改进路线**。

### 前馈网络（FFN）

每个位置的向量独立过一个两层全连接网络：

```text
d_model(512) → d_ff(2048) → d_model(512)，中间激活为 ReLU（原论文）
```

FFN 不跨位置交互，参数却占单层的一大部分。现代模型常把激活换成 GELU 或 SwiGLU，并把 d_ff 调大。

## 工作原理

一个 Transformer Block 的数据流：

```text
输入 x (n × d_model)
   │
   ├──────────────┐
   ▼              │
[多头自注意力]     │  残差
   │              │
   ▼              │
[Add & LayerNorm] ◀┘
   │
   ├──────────────┐
   ▼              │
[FFN: Linear→激活→Linear]  残差
   │              │
   ▼              │
[Add & LayerNorm] ◀┘
   │
   ▼
输出 (n × d_model)  ──▶ 送入下一层，重复 N 次
```

原论文的 Encoder 与 Decoder 配置（base 模型）：

| 超参数 | 取值 |
|---|---|
| 层数 N | 6 |
| d_model | 512 |
| 注意力头数 h | 8 |
| 每头维度 d_k = d_v | 64 |
| FFN 中间维度 d_ff | 2048 |
| FFN 激活 | ReLU |
| Dropout | 0.1 |
| 位置编码 | 正弦编码，与词嵌入相加 |

注意力的核心是三次矩阵乘法，形状变化如下：

```text
X: (n, d_model)
Q = X·W_Q, K = X·W_K, V = X·W_V        → 各 (n, d_k)
S = Q·Kᵀ / sqrt(d_k)                   → (n, n) 每个位置对所有位置的相关性
A = softmax(S, 按行)                    → (n, n) 每行和为 1
O = A·V                                → (n, d_k)
```

`A` 的每一行就是"这个位置把注意力分配给了谁"。

## 执行流程

以一次 Decoder 前向（生成下一个 token）为例：

1. 输入 token 序列经过嵌入层与位置编码，得到 `(n, d_model)` 的矩阵。
2. 进入第 1 层：多头自注意力计算，得到每个位置的新表示。
3. 残差相加并归一化。
4. 过 FFN，再做一次残差相加与归一化。
5. 重复第 2～4 步共 N 层。
6. 最后一层输出经过输出投影与 softmax，得到词表上的概率分布。
7. 采样出一个 token，追加到输入序列，重复整个过程。

失败与异常路径：

| 情况 | 原因 | 表现 |
|---|---|---|
| 掩码写错 | 因果掩码方向反了或漏了 | 训练 loss 异常低，但推理时输出崩坏（模型"看过答案"） |
| 位置越界 | 输入长度超过位置编码表长度 | 直接报索引错误，或静默复用错误位置 |
| 数值溢出 | 未做缩放或使用 fp16 且未用稳定 softmax | 出现 `NaN`，loss 变 `nan` |
| 注意力全被屏蔽 | 某一行全被 mask | softmax 除以 0，输出 `NaN` |
| 显存不足 | 序列长度增加导致 `(n, n)` 注意力矩阵膨胀 | OOM，且随长度平方恶化 |

## 环境与依赖

| 项目 | 内容 |
|---|---|
| 验证日期 | 2026-12-01 |
| 操作系统 | Windows 11 |
| Python | 3.12.2 |
| numpy | 1.26.4 |
| 深度学习框架 | 未使用（示例只用 numpy 演示注意力计算） |
| 硬件 | 无 GPU 需求 |

本文不包含训练或推理真实模型的代码，因此不提供 loss、吞吐等性能结论。

## 代码实战：用 numpy 手写注意力

**完整可运行示例**。目标不是性能，而是把"权重按行归一化"和"因果掩码"这两件事变成可观察的数字。

```python
"""numpy 手写 scaled dot-product attention，验证权重归一化与因果掩码。"""

import numpy as np

np.set_printoptions(precision=3, suppress=True)

rng = np.random.default_rng(7)
n, d_k = 4, 8  # 4 个 token，每个 Q/K 向量 8 维

Q = rng.normal(size=(n, d_k))
K = rng.normal(size=(n, d_k))
V = rng.normal(size=(n, d_k))


def attention(q, k, v, causal: bool = False):
    scores = q @ k.T / np.sqrt(k.shape[-1])
    if causal:
        mask = np.triu(np.ones_like(scores, dtype=bool), k=1)
        scores = np.where(mask, -np.inf, scores)
    shifted = scores - scores.max(axis=-1, keepdims=True)
    weights = np.exp(shifted)
    weights = weights / weights.sum(axis=-1, keepdims=True)
    return weights, weights @ v


plain_weights, _ = attention(Q, K, V)
causal_weights, _ = attention(Q, K, V, causal=True)

print("每行权重和 =", plain_weights.sum(axis=1))
print("第一行权重 =", plain_weights[0])
print("因果掩码后第一行权重 =", causal_weights[0])
print("因果掩码后第四行权重 =", causal_weights[3])
print("因果掩码后每行权重和 =", causal_weights.sum(axis=1))
```

运行命令（PowerShell）：

```powershell
python -m pip install numpy==1.26.4
python attention_demo.py
```

**真实运行输出**：

```text
每行权重和 = [1. 1. 1. 1.]
第一行权重 = [0.148 0.33  0.372 0.15 ]
因果掩码后第一行权重 = [1. 0. 0. 0.]
因果掩码后第四行权重 = [0.205 0.519 0.17  0.105]
因果掩码后每行权重和 = [1. 1. 1. 1.]
```

### 输出解读

1. **每行和为 1**：`softmax` 在最后一维（key 维度）上归一化，所以每个 query 对所有 key 的注意力是一个概率分布。
2. **第一行在掩码后变成 `[1, 0, 0, 0]`**：第 0 个 token 只能看自己，这是自回归生成的硬约束——它不能提前看到后面要预测的内容。
3. **第四行仍是分布的形态**：第 3 个 token 可以看到前 4 个位置，权重分散在 4 个 key 上，且和为 1。
4. **`-inf` 掩码必须配合数值稳定的 softmax**：示例先减去行最大值再取指数，避免 `exp` 溢出；如果整行都被掩码，会出现除 0，这是实际实现中要专门处理的边界情况。

代码里还有几处刻意简化，真实实现需要补上：

- **没有多头**：真实实现会 reshape 成 `(h, n, d_k)` 并行计算再拼接。
- **没有缩放 Q/K 的线性层**：示例直接把随机向量当 Q/K/V 用。
- **没有 dropout 与偏置**：训练阶段注意力权重上还有 dropout。

## 技术方案对比与取舍

### 三种主流结构

| 结构 | 代表模型 | 注意力方式 | 适合任务 |
|---|---|---|---|
| Encoder-only | BERT 类 | 双向，每个位置可看全序列 | 分类、抽取、句向量、检索编码 |
| Decoder-only | GPT、Llama、Qwen、DeepSeek | 因果掩码，只能看左侧 | 自回归生成、对话、代码生成 |
| Encoder-Decoder | 原论文、T5 类 | Encoder 双向 + Decoder 交叉注意力 | 翻译、摘要等输入输出都可长的序列转换 |

### 结构选择的判断条件

- 任务输出是"对整段输入的判断或向量" → Encoder-only 更直接、成本更低。
- 任务是开放式生成，且希望统一到一套模型和一套推理流程 → Decoder-only 是当前主流选择。
- 输入与输出都很长且需要显式对齐（如长文档翻译） → Encoder-Decoder 仍有优势。

### 归一化方案对比

| 方案 | 优点 | 代价 |
|---|---|---|
| Post-LN（原论文） | 表达能力强，是原始设计的基线 | 深层训练需要学习率 warmup，超参敏感 |
| Pre-LN | 训练更稳定，适合深层堆叠 | 最终层输出尺度偏大，常在最后加一次归一化 |
| RMSNorm | 计算更省，去掉均值项 | 与 LayerNorm 不完全等价，需按模型实现保持一致 |

### 位置编码对比

| 方案 | 长序列外推 | 实现复杂度 | 备注 |
|---|---|---|---|
| 正弦编码 | 理论可外推，实际效果有限 | 低 | 无需参数 |
| 可学习嵌入 | 不能外推，超出即无参数 | 低 | 长度上限写死 |
| RoPE | 配合位置插值可扩展 | 中 | 现代 LLM 主流，需注意基频设置 |

## 生产环境中的常见问题

### 训练 loss 很低，推理效果崩坏

最常见的原因是**因果掩码方向写反**。掩码写错时模型在训练中能看到"答案"，loss 会异常快速下降；推理时看不到未来，表现立刻恶化。检查方法：喂入一条固定输入，打印注意力矩阵，确认上三角（未来位置）权重为 0。

### Padding 与因果掩码混淆

padding mask 屏蔽的是"无意义的补位 token"，因果 mask 屏蔽的是"未来的 token"。两者需要组合使用，且 padding 位置在 softmax 前必须被置为极小值，否则短句会被补位 token 影响。批处理推理时这个问题最容易漏。

### 显存随序列长度平方增长

注意力矩阵的形状是 `(n, n)`，序列翻倍显存约四倍。长上下文场景需要分块注意力、FlashAttention 类实现或 KV Cache 压缩。上线前必须实测目标长度下的显存峰值，不能按短序列推算。

### 数值精度

`fp16` 下注意力分数容易溢出。常见做法是 softmax 前减行最大值（本文示例已做）、使用 `bf16`、或使用框架提供的 fused attention 实现。若出现 loss 变 `NaN`，优先排查这里。

### 位置编码长度上限

使用可学习位置嵌入的模型，输入超过训练长度会直接越界。对外服务时必须在入口处校验 token 数，并明确超限时的行为（拒绝、截断还是切换长上下文方案）。

## 工程实践建议

1. **先在小规模上验证掩码和归一化**：用本文这种 4×8 的随机矩阵检查形状与行和，比在真实训练里debug 便宜得多。
2. **不要照抄"现代改进"到原论文复现**：复现原论文就要用 Post-LN、ReLU、正弦编码、warmup，混用会得到无法对比的结果。
3. **注意力可视化只作为辅助**：注意力权重高不等于因果重要，二者不能互相替代。
4. **把结构差异写进配置**：Pre/Post-LN、归一化类型、位置编码方式都要显式记录，否则加载权重时会出现"能跑但效果差"的隐性错误。
5. **长上下文单独压测**：按目标长度的 1×、2×、4× 测显存和延迟，观察平方级增长是否在预算内。
6. **区分"论文结论"与"工程惯例"**：论文的超参设置是针对特定任务和算力的，迁移到你的场景必须重新调。

第 1、2、4 条来自本文的验证过程；第 3、5、6 条属于工程原则，具体阈值需要按你的硬件和模型实测。

## 实践任务

### 任务一：加多头并验证拼接

把示例改成 2 个头（`d_k=4`，两个头各 4 维），分别计算注意力后拼接，再过一层随机线性投影。要求：

- 打印两个头的注意力矩阵，确认它们不同。
- 验证拼接后的形状是 `(4, 8)`。

### 任务二：实现 padding mask

构造一个 batch：第 1 条 4 个 token，第 2 条 2 个 token + 2 个 padding。要求：

- 组合 padding mask 与因果 mask。
- 打印第 2 条序列注意力矩阵，确认 padding 列权重为 0。
- 说明如果不加 padding mask，补位位置会对结果产生什么影响。

### 任务三：对比 Post-LN 与 Pre-LN 的数值范围

用一个 6 层的简化 Block（只保留线性层 + 归一化 + 残差，随机初始化），分别按 Post-LN 和 Pre-LN 堆叠，输入同一组数据。要求：

- 打印每层输出的均值和标准差。
- 观察哪种结构下激活值增长更快。

提示：这个任务不训练，只看前向数值范围，因此只能作为结构差异的直观演示，不能据此得出"哪种更好"的结论。

## 总结

- 自注意力用 Q·Kᵀ 计算相关性、用 softmax 归一化成权重、再用权重加权 V，整个计算可写成矩阵乘法，因此训练可并行。
- 缩放因子 1/√d_k 控制点积方差；因果掩码保证自回归生成时看不到未来。
- 多头让模型在不同子空间学习不同的关注模式，头数增加会细分维度。
- 位置编码是必需的，因为自注意力本身不含顺序信息；正弦编码、可学习嵌入、RoPE 各有适用边界。
- **原论文使用 Post-LN**，Pre-LN 是后续为提升深层训练稳定性而普及的改进，两者不可混为一谈。
- Transformer 的代价是注意力复杂度随序列长度平方增长，长上下文必须配合工程优化。

## 参考资料

1. Vaswani 等：《Attention Is All You Need》，arXiv:1706.03762，2017，https://arxiv.org/abs/1706.03762 ，访问日期：2026-12-01。
2. Xiong 等：《On Layer Normalization in the Transformer Architecture》，arXiv:2002.04745，2020，https://arxiv.org/abs/2002.04745 ，访问日期：2026-12-01。
3. Zhang、Sennrich：《Root Mean Square Layer Normalization》，arXiv:1910.07467，2019，https://arxiv.org/abs/1910.07467 ，访问日期：2026-12-01。
4. Su 等：《RoFormer: Enhanced Transformer with Rotary Position Embedding》，arXiv:2104.09864，2021，https://arxiv.org/abs/2104.09864 ，访问日期：2026-12-01。
5. Vaswani 等论文官方实现参考：Tensor2Tensor，https://github.com/tensorflow/tensor2tensor ，访问日期：2026-12-01。
6. Rush 等：《The Annotated Transformer》，https://nlp.seas.harvard.edu/annotated-transformer/ ，访问日期：2026-12-01。

## 下一步学习

- 想把这些机制放回"生成一个 token"的完整链路里，读 [大语言模型（LLM）入门](/articles/llm-explained)。
- 想搞清楚推理时上下文怎么占用显存、怎么被截断，读 [Token 与上下文窗口](/articles/token-context-window)。
- 想把注意力用到检索上（句向量、相似度计算），读 [Embedding 是什么](/articles/embedding-explained)。
- 想理解"为什么结构不变、只是变大就能变强"，可继续阅读 LLM 入门中的 Scaling Laws 部分及相关论文。
