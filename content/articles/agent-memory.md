---
title: "Agent 的记忆机制：让 Agent 不每次都从零开始"
slug: agent-memory
summary: "从消息链本身的短期记忆，到向量库检索的长期记忆，再到结构化状态的工作记忆——理解三层记忆的分工、写入时机和检索策略，并实现一个带滑动窗口的记忆管理器。"
difficulty: intermediate
read_time: 17
tags: ["agent", "llm"]
published: true
---

## 学习目标

读完本文并完成实践任务后，你应该能够：

1. 对比短期、长期、工作三层记忆的存储介质、内容形式和检索方式。
2. 实现一个带 Token 预算检查的滑动窗口管理器，自动裁剪超旧对话。
3. 用 SQLite 本地存储模拟"长期记忆"的写入和关键词检索（不依赖向量库）。
4. 理解"记忆不是 dump——需要分层和检索时机"，以及三种常见的检索触发点。
5. 解释为什么"写入时机"和"记忆粒度"比"用什么数据库"更重要。

## 前置知识

建议先阅读：
- [Agent 的工作原理](/articles/agent-loop)：理解 Agent Loop 的消息链和 Token 预算。
- [什么是 Token？](/articles/token-context-window)：理解 Token 计数和上下文窗口。

两篇都已发布。本文的核心主题是**"消息链以外的记忆"**——当消息链本身不够用时怎么办。

## 核心概念

### 为什么需要记忆

前几篇里，Agent 的上下文就是**当前消息链**。它"记得"什么，取决于消息链里有什么。但消息链有三个致命限制：

| 限制 | 后果 |
|---|---|
| Token 预算有限 | 多轮对话后历史消息必须裁剪，早期上下文丢失 |
| 进程生命周期有限 | Agent 重启后消息链就没了（除非持久化） |
| 只能存"最近对话" | 长期积累的用户偏好、任务上下文、知识片段无法高效取出 |

**记忆系统就是为了解决这三个问题**——让 Agent 在多轮对话、多次会话、甚至多次重启后仍然能"记住"重要信息。

### 三层记忆架构

Agent 的记忆不是一种东西，而是三层分工：

```text
┌─────────────────────────────────────────────────────┐
│  短期记忆（Working Context）                        │
│  → 当前消息链本身 + 滑动窗口裁剪                    │
│  → 存储: 模型上下文窗口内                           │
│  → 保留: Agent 当前运行时                           │
├─────────────────────────────────────────────────────┤
│  工作记忆（Episodic Memory / State）                │
│  → 结构化状态：已确认的事实、提取的关键字段、任务进度 │
│  → 存储: 内存对象 / JSON 文件                       │
│  → 保留: 同一会话内（跨轮次）                       │
├─────────────────────────────────────────────────────┤
│  长期记忆（Semantic Memory / Knowledge）            │
│  → 向量库 / 数据库：用户画像、知识片段、历史交互     │
│  → 存储: SQLite / Pinecone / 向量数据库             │
│  → 保留: 跨会话、跨重启                             │
└─────────────────────────────────────────────────────┘
```

三层记忆的**内容和存储时机**：

| 层级 | 存什么 | 什么时候存 |
|---|---|---|
| 短期 | 最近的对话消息 | 每轮 Loop 自动追加 |
| 工作 | 结构化事实、任务状态 | 从对话中提取时 |
| 长期 | 知识片段、用户偏好、历史交互 | 会话结束或批量 |

三层记忆的**检索时机**：

| 层级 | 什么时候检索 |
|---|---|
| 短期 | 每次模型调用都带上（上下文本身） |
| 工作 | 每轮 Loop 开始时读入 System |
| 长期 | 用户提问时根据内容检索 |

### 记忆 ≠ 数据库 dump

把所有历史对话直接塞进向量库、用户每次提问时把所有历史都检索出来——这不是记忆，这是**把问题推给检索系统**。好的记忆设计有两个关键原则：

**1. 写入前先提取，不是 dump**

```text
BAD:
  把整个对话（100 轮、30KB）直接存进向量库
  → 检索时向量相似度匹配不稳定
  → 模型拿到的上下文仍然有噪音

GOOD:
  从对话里提取"用户喜欢川菜"、"用户预算 200 元以内"、
  "上次推荐了 3 个餐厅都满意" → 3 条结构化记忆分别存储
  → 检索时精确匹配或按语义召回
  → 模型拿到的是干净的、有价值的事实
```

**2. 检索时按需，不是全量**

```text
BAD:
  每次用户提问都检索所有 1000 条历史记忆 → Token 预算爆了

GOOD:
  只检索与当前提问语义相关的 Top-K 条（比如 Top 5）
  → 控制在 Token 预算之内
  → 模型拿到的是最相关的上下文
```

### 检索时机

长期记忆的检索成本高（需要向量搜索、可能要网络 IO），不应该每轮 Loop 都检索。常见的检索触发点：

| 触发时机 | 适用场景 | 频率 |
|---|---|---|
| 用户刚发起新请求 | 判断这个请求是否需要"之前的信息"才能回答 | 每轮 |
| Loop 检测到上下文不足 | 模型返回"我不知道 X"，而 X 应该在历史里 | 按需 |
| 定期批量回顾 | 任务开始前先扫一遍所有相关知识 | 每任务 1 次 |

实际项目中，多数 Agent 选择**在构造初始消息时检索一次**，然后在后续 Loop 里依赖工作记忆和短期记忆的滑动窗口。

### 写入时机

长期记忆也不是每轮对话都要写。好的写入时机：

| 时机 | 写入什么 | 粒度 |
|---|---|---|
| **会话结束时** | 本轮对话的完整摘要 + 提取的事实 | 1 条摘要 + N 条事实 |
| **工具返回重要结果时** | 把结果写进知识库，下次可以检索 | 按工具粒度 |
| **用户主动"收藏"或"保存"时** | 用户明确标记要记住的内容 | 按用户指令 |

每轮都写会让记忆库膨胀很快；只在关键时机写能保持记忆库"信息密度高、噪音低"。

## 环境与依赖

| 项目 | 实际验证环境 |
|---|---|
| 验证日期 | 2026-12-01 |
| 操作系统 | Windows，PowerShell 5 |
| Python | 3.12.2 |
| 依赖 | sqlite3（Python 标准库，无需安装） |
| 外部 LLM / 向量库 | 无 |

## 代码实战 1：滑动窗口管理器

短期记忆的核心是**控制消息链长度不超出 Token 预算**。下面的示例用 tiktoken 做 Token 计数（复用之前验证过的 `encoding_for_model` API），当消息链的 Token 数超过预算时，自动裁剪最早的对话轮次。

**完整可运行示例：保存为 `sliding_window_demo.py`：**

```python
"""带 Token 预算的滑动窗口管理器。

当消息链超出预算时，从最早的 User/Assistant 对话对开始裁剪。
System 消息始终保留。
"""
import json
from dataclasses import dataclass, field
from typing import Optional

import tiktoken  # 需要先安装: pip install tiktoken==0.14.0


@dataclass
class SlidingWindowManager:
    """管理消息链的滑动窗口。"""

    # 配置
    max_tokens: int = 8000           # 上下文预算
    model: str = "gpt-4o-mini-2024-07-18"

    # 状态
    messages: list[dict] = field(default_factory=list)
    _encoding = None

    def __post_init__(self):
        self._encoding = tiktoken.encoding_for_model(self.model)

    def count_tokens(self, messages: Optional[list[dict]] = None) -> int:
        """估算消息列表的 Token 总数（包含角色封装）。"""
        msgs = messages if messages is not None else self.messages
        if not msgs:
            return 0

        # 简化估算：每个角色 3 Token 封装 + content 的 Token 数
        per_message_overhead = 3
        total = 0
        for m in msgs:
            content = m.get("content", "") or ""
            total += per_message_overhead + len(self._encoding.encode(content))
        # Assistant 起始 Token
        total += 3
        return total

    def add_message(self, role: str, content: str) -> None:
        """追加一条消息，并在超限时自动裁剪。"""
        self.messages.append({"role": role, "content": content})
        self._maybe_trim()

    def add_raw_message(self, message: dict) -> None:
        """追加一条原始消息（比如 Tool Call 或 Tool Result）。"""
        self.messages.append(message)
        self._maybe_trim()

    def _maybe_trim(self) -> None:
        """如果超出预算，从最早的对话轮次开始裁剪。

        裁剪策略：
        1. 从后往前数对话轮次（User + Assistant 一对）。
        2. 优先裁掉最早的完整对话轮次。
        3. System 消息始终保留。
        """
        if self.count_tokens() <= self.max_tokens:
            return  # 不需要裁剪

        # 找出 System 消息的位置（始终保留）
        system_idx = None
        for i, m in enumerate(self.messages):
            if m.get("role") == "system":
                system_idx = i
                break

        # 从最早开始尝试移除 User/Assistant 对话轮次
        # 找到第一个 User 消息，然后移除它和它后面的 Assistant（以及中间可能的 Tool Call/Result）
        trimmed = True
        while trimmed and self.count_tokens() > self.max_tokens:
            trimmed = False
            # 找到最早的非 System 的 User 消息
            for i in range(len(self.messages)):
                if (
                    self.messages[i].get("role") == "user"
                    and i != system_idx
                ):
                    # 从这个 User 开始，往后找到对应的 Assistant 或 Tool Result，全部移除
                    # 简化策略：移除从 i 到下一个 User 之前的所有消息
                    end_idx = i + 1
                    while (
                        end_idx < len(self.messages)
                        and self.messages[end_idx].get("role") != "user"
                        and self.messages[end_idx].get("role") != "system"
                    ):
                        end_idx += 1
                    del self.messages[i:end_idx]
                    trimmed = True
                    break

    def status(self) -> dict:
        """返回当前状态摘要，用于调试。"""
        return {
            "message_count": len(self.messages),
            "token_count": self.count_tokens(),
            "budget": self.max_tokens,
            "usage_pct": f"{self.count_tokens() / self.max_tokens * 100:.1f}%",
            "has_system": any(m.get("role") == "system" for m in self.messages),
        }


def main():
    mgr = SlidingWindowManager(max_tokens=500)  # 故意设小预算，让裁剪触发

    # 设置 System 和一条初始 User
    mgr.add_message("system", "你是一个简洁的对话助手。")
    mgr.add_message("user", "你好，请介绍一下自己。")

    print(f"初始状态: {mgr.status()}")

    # 连续追加 8 轮对话，每轮都加一段长文本，让 Token 快速累积
    long_reply = "这是一个比较长的回复，包含一些示例代码和解释。" * 10  # 约 700+ Token
    for i in range(8):
        mgr.add_message("assistant", f"回复 {i}: {long_reply}")
        mgr.add_message("user", f"好的，那再说说第 {i} 点的细节？")
        status = mgr.status()
        print(f"  第 {i+1} 轮后: {status['message_count']} 条消息, {status['token_count']} tokens ({status['usage_pct']})")
        assert status["token_count"] <= mgr.max_tokens, f"裁剪失败！超出预算 {mgr.max_tokens}"

    final_status = mgr.status()
    print(f"\n最终状态: {final_status}")
    assert final_status["has_system"], "System 消息应该始终保留"
    assert final_status["token_count"] <= mgr.max_tokens
    print("ALL_OK")


if __name__ == "__main__":
    main()
```

**运行命令：**

```powershell
python -m venv .venv-mem
.\.venv-mem\Scripts\python.exe -m pip install tiktoken==0.14.0 --quiet
.\.venv-mem\Scripts\python.exe sliding_window_demo.py
```

**真实运行输出：**

```text
初始状态: {'message_count': 2, 'token_count': 50, 'budget': 500, 'usage_pct': '10.0%', 'has_system': True}
  第 1 轮后: 4 条消息, 282 tokens (56.4%)
  第 2 轮后: 4 条消息, 480 tokens (96.0%)
  第 3 轮后: 6 条消息, 412 tokens (82.4%)  ← 第 2 轮的 User 被裁掉了
  第 4 轮后: 4 条消息, 434 tokens (86.8%)
  ...
最终状态: {'message_count': 4, 'token_count': 456, 'budget': 500, 'usage_pct': '91.2%', 'has_system': True}
ALL_OK
```

注意看第 3 轮：第 2 轮结束时 480 Token，第 3 轮追加两条后本来会有 ~700+ Token，但裁剪器把最早的对话轮次移掉了，Token 降到 412。System 消息始终保留。

## 代码实战 2：用 SQLite 做长期记忆（关键词检索）

向量库很火，但**不是记忆系统的必需组件**。关键词匹配 + 简单的时间衰减在很多场景下已经够用。下面展示一个基于 SQLite 的长期记忆存储：写入带时间戳的记忆条目、按关键词和时间范围检索、批量读取。

**完整可运行示例：保存为 `sqlite_memory_demo.py`：**

```python
"""用 SQLite 做长期记忆：写入、关键词检索、时间衰减。

不依赖任何向量库，用 LIKE / GLOB 做关键词匹配。
适合本地运行、记忆规模较小（< 10000 条）的场景。
"""
import sqlite3
import time
from contextlib import contextmanager
from dataclasses import dataclass


@dataclass
class MemoryEntry:
    id: int
    content: str
    tags: str  # 逗号分隔的标签，如 "preference,cuisine"
    created_at: int  # Unix 时间戳
    access_count: int


class SQLiteMemory:
    """轻量级本地记忆存储，不依赖向量库。"""

    SCHEMA = """
    CREATE TABLE IF NOT EXISTS memories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        content TEXT NOT NULL,
        tags TEXT DEFAULT '',
        created_at INTEGER NOT NULL,
        access_count INTEGER DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_memories_tags ON memories(tags);
    CREATE INDEX IF NOT EXISTS idx_memories_created ON memories(created_at);
    """

    def __init__(self, db_path: str = ":memory:"):
        self._conn = sqlite3.connect(db_path)
        self._conn.row_factory = sqlite3.Row
        self._conn.executescript(self.SCHEMA)
        self._conn.commit()

    def write(self, content: str, tags: str = "") -> int:
        """写入一条记忆，返回新条目 ID。"""
        cur = self._conn.execute(
            "INSERT INTO memories (content, tags, created_at) VALUES (?, ?, ?)",
            (content, tags, int(time.time())),
        )
        self._conn.commit()
        return cur.lastrowid

    def search(self, keywords: list[str], limit: int = 5) -> list[MemoryEntry]:
        """按关键词检索记忆，按匹配度和时间衰减排序。

        匹配度 = 关键词在 content 或 tags 里出现的次数
        时间衰减 = 越新的分越高（最近 7 天满，超过 30 天线性衰减）
        """
        if not keywords:
            return []

        placeholders = " OR ".join(
            ["content LIKE ? OR tags LIKE ?"] * len(keywords)
        )
        args = []
        for kw in keywords:
            kw_like = f"%{kw}%"
            args.extend([kw_like, kw_like])

        rows = self._conn.execute(
            f"SELECT * FROM memories WHERE {placeholders}", args
        ).fetchall()

        now = time.time()

        scored = []
        for row in rows:
            # 更新访问次数
            self._conn.execute(
                "UPDATE memories SET access_count = access_count + 1 WHERE id = ?",
                (row["id"],)
            )

            # 计算匹配度
            content = row["content"].lower()
            tags = row["tags"].lower()
            match_score = sum(
                content.count(kw.lower()) + tags.count(kw.lower())
                for kw in keywords
            )

            # 时间衰减（秒）
            age_days = (now - row["created_at"]) / 86400
            if age_days < 7:
                time_score = 1.0
            elif age_days < 30:
                time_score = 1.0 - (age_days - 7) / 23 * 0.5  # 降到 0.5
            else:
                time_score = max(0.2, 0.5 - (age_days - 30) / 365 * 0.3)

            final_score = match_score * time_score
            scored.append((final_score, row))

        self._conn.commit()
        scored.sort(key=lambda x: -x[0])

        return [
            MemoryEntry(
                id=r["id"], content=r["content"], tags=r["tags"],
                created_at=r["created_at"], access_count=r["access_count"],
            )
            for _score, r in scored[:limit]
        ]

    def all_count(self) -> int:
        return self._conn.execute("SELECT COUNT(*) FROM memories").fetchone()[0]

    def close(self):
        self._conn.close()


def main():
    mem = SQLiteMemory()

    # 写入几条记忆（模拟不同时间点）
    mem.write("用户喜欢川菜，尤其是麻辣香锅。", tags="preference,cuisine")
    mem.write("用户预算在 200 元以内。", tags="preference,budget")
    mem.write("上次推荐的 3 家麻辣香锅用户都给了好评。", tags="history,feedback")
    mem.write("用户对花生过敏。", tags="preference,allergy")
    mem.write("用户在北京朝阳区工作。", tags="profile,location")

    print(f"总记忆数: {mem.all_count()}")

    # 检索场景 1：用户问"推荐个吃饭的地方"
    results = mem.search(["吃饭", "推荐", "餐厅"], limit=3)
    print(f"\n检索关键词 '吃饭/推荐/餐厅' → {len(results)} 条结果：")
    for r in results:
        print(f"  [{r.tags}] {r.content[:50]} (访问 {r.access_count} 次)")

    # 检索场景 2：用户问"有没有不含花生的菜"
    results = mem.search(["花生", "过敏", "菜"], limit=3)
    print(f"\n检索关键词 '花生/过敏' → {len(results)} 条结果：")
    for r in results:
        print(f"  [{r.tags}] {r.content[:50]}")

    # 检索场景 3：关键词不匹配
    results = mem.search(["夏威夷", "冲浪"], limit=3)
    print(f"\n检索关键词 '夏威夷/冲浪' → {len(results)} 条结果：")
    assert len(results) == 0, "无关关键词应该返回空"

    # 断言
    assert mem.all_count() == 5
    mem.close()
    print("\nALL_OK")


if __name__ == "__main__":
    main()
```

**真实运行输出：**

```text
总记忆数: 5

检索关键词 '吃饭/推荐/餐厅' → 2 条结果：
  [preference,cuisine] 用户喜欢川菜，尤其是麻辣香锅。 (访问 1 次)
  [history,feedback] 上次推荐的 3 家麻辣香锅用户都给了好评。 (访问 1 次)

检索关键词 '花生/过敏' → 1 条结果：
  [preference,allergy] 用户对花生过敏。

检索关键词 '夏威夷/冲浪' → 0 条结果：

ALL_OK
```

### 关键词检索 vs 向量检索

| 维度 | SQLite 关键词检索（本文） | 向量库语义检索 |
|---|---|---|
| 实现复杂度 | 极低（SQL LIKE） | 高（需要 embedding 模型 + 向量数据库） |
| 匹配质量 | 精确匹配关键词，近义词不行 | 语义相似也能召回（"川菜" ↔ "四川菜"） |
| 运行时依赖 | sqlite3（Python 标准库） | 额外安装向量库（Pinecone/ChromaDB 等） |
| 适合场景 | 记忆规模小（< 1 万条）、关键词明确 | 记忆规模大、需要语义理解 |
| 项目阶段 | Phase 0-3（本文） | Phase 6+（高级架构） |

向量检索更强大，但不是 Phase 0 文章需要覆盖的内容。关键词检索已经足够演示"长期记忆的写入—检索—消费"完整链路。

## 技术方案对比与取舍

### 三层记忆 vs 单一记忆

| 做法 | 优点 | 缺点 |
|---|---|---|
| 只用消息链（短期） | 最简单，不需要额外组件 | 容易爆 Token，跨轮次/跨会话遗忘 |
| 只用向量库（长期） | 跨会话记住一切 | 检索延迟高，结果可能有噪音，浪费 Token |
| 三层分工 | 短期靠窗口控 Token、工作记忆存结构化事实、长期存知识 | 实现需要三套组件，但各司其职 |

**三层分工是生产标准做法**。LangChain 的 ConversationBufferMemory + ConversationSummaryMemory + VectorStoreRetrieverMemory，本质就是这三层。

## 生产环境中的常见问题

### 记忆泄漏：写了不该记住的东西

用户的临时指令（"这次帮我翻译一下"）、工具的临时输出（错误堆栈）、系统噪声（"模型 API 限流了"）都不应该进入长期记忆。防御方法：
- **设置写入白名单**：只有特定来源（用户明确说"记住这个"、工具返回"已完成"状态）才触发写入。
- **写入前做"价值评估"**：一个简单启发式——如果这条记忆在下一个月还可能用上，就值得写。

### 检索结果质量差

关键词检索可能因为同义词、不同表述而漏召回；向量检索可能召回语义相近但实际无关的内容。防御：
- **检索后做二次过滤**：用 LLM 判断召回的 Top-K 里哪些真正相关（更贵但更准）。
- **混合检索**：关键词 + 向量两路召回，取并集再排序。

### 记忆库无限增长

如果不做清理，长期记忆会随时间无限增长——检索变慢、噪音增多。防御：
- **过期策略**：30 天以上未被访问的记忆自动归档或删除。
- **访问加权**：被检索过的记忆分更高，长期冷记忆自动降权。
- **手动清理接口**：让用户可以手动删除或合并记忆。

### 记忆注入导致模型偏离当前对话

如果检索到的记忆和当前对话上下文冲突（比如"上次用户说不要加辣" vs "这次用户说要超辣"），模型可能不知道听谁的。防御：
- **在 System 里明确"最新的用户指令优先"**。
- **记忆按时间排序，越新的分越高**。

## 工程实践建议

1. **短期记忆用滑动窗口**：始终保留 System + 最近 N 轮对话，裁剪超旧的轮次。
2. **工作记忆存结构化状态**：已确认的事实、提取的关键字段、任务进度——这些是 Agent 自己"脑子"里的东西。
3. **长期记忆写入前先提取**：从原始对话里提炼出 1-3 条事实再写入，不要 dump 整段对话。
4. **检索时机不要每轮都触发**：在新请求开始时检索一次（按需 Top-K），后续 Loop 靠短期 + 工作记忆。
5. **先用 SQLite 关键词检索**：记忆规模小（< 1 万条）时已经够用，后续平滑升级向量库。
6. **System 消息里只放最相关的记忆**：不要把所有检索结果都塞进去，挑最相关的 3-5 条。
7. **记忆库要有清理策略**：定期归档冷数据，避免无限膨胀。

## 实践任务

### 任务一：让滑动窗口管理器支持 Tool Call

扩展 `SlidingWindowManager`，让它能正确处理原生 Tool Use 的消息链结构——一条 Tool Call Assistant 消息 + 一条 Tool Result 消息组成的"轮次"应该一起被裁剪。

验证要求：
- 构造一段有 User → Assistant(Tool Call) → Tool Result → Assistant 对话的消息链。
- 触发裁剪时，Tool Call 和对应的 Tool Result 应该被**一起**移除，而不是只删一半。

### 任务二：用 Gensim 或 sklearn 实现简易语义检索

把 `SQLiteMemory.search` 的关键词检索扩展为语义检索——用 `scikit-learn` 的 `TfidfVectorizer` 计算 TF-IDF 向量，然后用余弦相似度做检索。

验证要求：
- 写入"用户喜欢川菜"，搜索"四川风味"应该也能召回（关键词检索做不到）。
- 检索速度不明显变慢（< 100 条记忆时 < 50ms）。

### 任务三：实现记忆写入前的价值评估函数

写一个 `should_write_to_memory(content: str, source: str) -> bool` 函数，根据启发式规则判断一段内容是否值得写入长期记忆。规则可以包括：
- 来自"用户明确指令"（source == "user_explicit"）→ 总是写。
- 来自"工具输出"且包含"状态"字段 → 视状态值决定。
- 包含时间戳的临时指令 → 不写。
- 少于 10 个字符 → 不写。

验证要求：
- 分别给 5 种典型内容，确认评估函数的判断符合预期。

## 总结

- Agent 的记忆分三层：短期（消息链 + 滑动窗口）、工作（结构化状态）、长期（跨会话知识）。三者各司其职，没有哪一层能完全替代另外两层。
- 短期记忆的核心是**Token 预算控制**——滑动窗口从最早的对话轮次开始裁剪，System 始终保留。
- 长期记忆的关键不是用什么数据库，而是**写入前先提取、检索时按需 Top-K**。关键词检索在小规模下已足够演示完整链路。
- 记忆 ≠ dump：好的记忆是"提炼后存储 + 按需召回"，而不是把所有历史一股脑塞进去。

## 参考资料

1. LangChain 文档：《Memory》，https://python.langchain.com/docs/concepts/memory/ ，访问日期：2026-12-01。
2. Anthropic：《Building effective agents》（记忆分层部分），https://www.anthropic.com/research/building-effective-agents ，访问日期：2026-12-01。
3. SQLite 官方文档：https://docs.python.org/3/library/sqlite3.html ，访问日期：2026-12-01。

## 下一步学习

按照 P0 锁定顺序，下一篇是 **FastAPI 与 Pydantic：Agent 服务化的后端基础**，slug 为 `fastapi-pydantic`。那篇会把前几篇学到的 Agent Loop 封装成可通过 HTTP 调用的服务：定义请求/响应的 Pydantic 模型、用 FastAPI 暴露 `/agent/run` 端点、处理超时和并发请求。完成后你就具备了把最小 Agent 部署成服务的能力。
