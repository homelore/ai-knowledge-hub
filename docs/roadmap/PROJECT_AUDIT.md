# AI Knowledge Hub — Phase 0 项目审查报告

> 审查日期：2026-12-01  
> 审查范围：当前工作区的前后端代码、本地 SQLite 数据库、文章同步机制、8 篇 Markdown 文章、部署配置和现有验证脚本。  
> 阶段约束：本报告只记录事实、风险与后续方案；未修改业务代码，未创建或修改文章，未进入 Phase 1。

## 0. 执行摘要

1. 当前项目是 **Nuxt 4 SSR 前端 + FastAPI 模块化单体后端 + SQLite + 文件型 Markdown 内容源**，生产环境由 Nginx 统一反向代理。现有架构足以承载规划中的 44 篇左右文章，不需要为第一批内容重做技术栈。
2. 文章采用“**Markdown 保存正文，SQLite 保存元数据，后端启动时同步，请求详情时实时渲染 HTML**”的混合模式。该模式简单、可版本化，但同步容错、删除语义、元数据校验和自动化测试不足。
3. **只新增第一批 10 篇文章并沿用现有字段时，不需要调整数据库，也不依赖前后端功能改造。** 若启用 `series`、`series_order`、`prerequisites`、`learning_path` 等字段，则必须同步修改解析、模型、迁移、API、前端类型和页面。
4. 当前最优先的问题不是文章数量，而是：
   - 部分现有代码示例不可运行或未声明为伪代码；
   - 技术结论、性能数字和框架 API 缺少版本与验证依据；
   - 没有独立文章列表页，新增内容的可发现性有限；
   - 没有文章同步、API、渲染和前端回归测试。
5. 推荐遵守“规划与规范 → 质量基线 → 逐篇写作与代码验证 → 功能增强 → 整体验收”的顺序，不在第一批文章中提前引入学习路径字段。

---

## 1. 审查方法与基线

### 1.1 已执行的检查

- 阅读 [AGENT_CONTENT_ROADMAP.md](../../../AGENT_CONTENT_ROADMAP.md) 全文及 Phase 0 要求。
- 阅读 [README.md](../../README.md)、[设计文档](../2026-08-22-ai-knowledge-hub-design.md)、[DEPLOY.md](../../DEPLOY.md) 和环境变量模板。
- 检查后端入口、配置、全部数据模型、文章服务、主要业务路由、推荐模块与 `verify_m1`～`verify_m3` 验证脚本。
- 检查前端页面、组件、API 封装、样式、Nuxt/Tailwind 配置和依赖锁文件。
- 以 SQLite 只读模式检查本地 [ai_hub.db](../../backend/data/ai_hub.db) 的表、文章字段、索引、数量和文章元数据。
- 对 8 篇 Markdown 做只读检查：YAML 解析、slug 唯一性、tags/难度合法性、代码围栏配对、Python 片段语法编译。
- 检查 Docker Compose、前后端 Dockerfile、Nginx 配置和 Git 工作区状态。

### 1.2 审查边界

- 数据库结论来自**当前本地工作区**，未访问生产服务器数据库。
- 未运行会触发外部 API、模型训练或数据库写入的脚本；未把 Python 语法编译通过描述为“代码已完整运行通过”。
- 本次未做浏览器端视觉回归；页面结论以实际 Vue/Nuxt 代码为依据。
- 当前分支为 `feat/knowledge-docs`。8 篇文章中，`diffusion-explained`、`transformer-explained`、`what-is-mlops`、`rag-optimization`、`llm-fine-tuning` 5 个文件仍是未跟踪状态；它们属于当前工作区内容，但尚未进入 Git 版本记录。

---

## 2. 当前实际技术架构

### 2.1 总体拓扑

```text
浏览器
  │
  ▼
Nginx :80 / :443
  ├── /api/* ──▶ FastAPI :8000 ──▶ SQLite
  │                    │               ├── 文章/仓库/主题等元数据
  │                    │               └── 推荐、标注、日志和 LLM 用量
  │                    │
  │                    ├── 启动时扫描 content/articles/*.md
  │                    ├── APScheduler 每周拉取 GitHub 数据
  │                    └── 推荐规则引擎 + 可选 LLM 编排
  │
  └── /* ───────▶ Nuxt 4 SSR :3000
```

依据：[docker-compose.yml](../../docker-compose.yml)、[nginx.conf](../../nginx/nginx.conf)、[backend/main.py](../../backend/main.py)。

### 2.2 技术栈事实

| 层 | 当前实现 |
|---|---|
| 前端 | Nuxt 4.5.2、Vue 3.5.41、Vue Router 5.2.0、TypeScript、Tailwind CSS 3 |
| 后端 | FastAPI 0.115.6、SQLAlchemy 2.0.36、Pydantic 2.10.4、Uvicorn |
| 内容 | python-markdown 3.7、Pygments 2.18.0、PyYAML 6.0.2 |
| 数据 | SQLite，启用 WAL、外键和 `synchronous=NORMAL` |
| 外部能力 | GitHub API、火山方舟/豆包可选推荐精排；LLM 默认关闭 |
| 调度 | APScheduler 进程内调度，默认每周一 09:00 |
| 部署 | backend、frontend、nginx 三容器；SQLite 使用命名卷；`content/` 只读挂载到后端 |

依赖依据：[backend/requirements.txt](../../backend/requirements.txt)、[frontend/package.json](../../frontend/package.json)、[frontend/package-lock.json](../../frontend/package-lock.json)。

### 2.3 后端模块

- [main.py](../../backend/main.py)：启动时初始化数据库、写入六个主题、同步文章，并按配置启动调度器。
- [api/routes](../../backend/api/routes)：提供 `repos`、`releases`、`topics`、`articles`、`stats`、`agent`、`recommend` 七组业务路由和健康检查。
- [models](../../backend/models)：SQLAlchemy 模型和会话管理。
- [agent](../../backend/agent)：GitHub 拉取、筛选与定时调度。
- [services/recommend](../../backend/services/recommend)：画像、规则打分、多样性约束、会话、缓存和 LLM 编排。
- [services/llm](../../backend/services/llm)：模型客户端、预算护栏及配置。
- [scripts](../../backend/scripts)：主题种子、仓库标注、推荐评测和 M1～M3 验证脚本。

### 2.4 数据库实况

本地数据库实际有 9 张物理表：

| 表 | 用途 |
|---|---|
| `articles` | 文章元数据 |
| `repos` | GitHub 仓库 |
| `repo_meta` | 推荐所需的人工/规则/LLM 标注 |
| `releases` | 仓库发布记录 |
| `topics` | 六个预定义主题 |
| `repo_topics` | 仓库与主题多对多关联 |
| `repo_star_history` | Star 周快照 |
| `fetch_logs` | 拉取日志 |
| `llm_usage` | LLM 每日调用与 Token 用量；由 [guard.py](../../backend/services/llm/guard.py) 懒创建，不是 SQLAlchemy 模型 |

[README.md](../../README.md) 仍写“8 张表”，与当前物理库存在文档漂移。

### 2.5 数据库初始化与迁移能力

[database.py](../../backend/models/database.py) 使用 `Base.metadata.create_all()` 建表，并只对 `repos` 的四个历史新增列做手工补列。结论：

- `create_all()` **不会给已存在的 `articles` 表新增列**。
- 当前没有 Alembic 或通用迁移版本表。
- 新增文章元数据列不能仅修改 SQLAlchemy 模型；必须有明确的旧库迁移方案、备份和回滚验证。

---

## 3. 现有文章系统实现方式

### 3.1 数据结构

[article.py](../../backend/models/article.py) 的 `articles` 表字段如下：

| 字段 | 类型/约束 | 当前语义与默认值 |
|---|---|---|
| `id` | Integer，主键 | 自增 |
| `slug` | String(200)，唯一，非空 | URL 标识 |
| `title` | String(500)，非空 | 标题 |
| `summary` | Text，可空 | 摘要 |
| `difficulty` | String(30)，可空 | 默认 `beginner`，无数据库枚举约束 |
| `read_time` | Integer，可空 | 默认 5，单位为分钟 |
| `tags` | JSON，可空 | 默认空数组，当前约定使用六个主题标识 |
| `file_path` | Text，可空 | Markdown 的实际文件路径 |
| `published` | Boolean，可空 | 默认 `True` |
| `created_at` | DateTime，可空 | 首次入库时间；同步时不更新 |

正文不存数据库；`file_path` 指向 Markdown 文件。当前本地记录的 `file_path` 是 Windows 绝对路径，Docker 启动同步后会改写为容器路径。

### 3.2 Front Matter 实际支持情况

[article_service.py](../../backend/services/article_service.py) 当前读取：

```yaml
title: 文章标题
slug: article-slug
summary: 一句话摘要
difficulty: beginner
read_time: 10
tags: ["agent", "llm"]
published: true
```

具体行为：

- 缺少 `slug` 时使用文件名；缺少 `title` 时也使用文件名。
- 缺少 `difficulty` 时使用 `beginner`；`read_time` 无法转整数时使用 5。
- `tags` 不是数组时会包装成单元素数组。
- 缺少 `published` 时默认发布。
- **未知字段会被 YAML 解析器读出，但随后被忽略，不入库、不出现在 API。**
- 没有 slug 字符规则、tags 白名单、difficulty 枚举、摘要必填或阅读时长范围校验。

因此，直接在 Markdown 中加入 `series` 等字段通常不会让旧同步逻辑报错，但这些字段不会生效，容易形成“文件里写了、系统却看不到”的假兼容。

### 3.3 同步流程

```text
FastAPI startup
  → 扫描 content/articles/ 顶层 *.md（不递归）
  → 正则剥离开头 --- ... --- Front Matter
  → yaml.safe_load
  → 填默认值
  → 按 slug 查询 articles
      ├── 已存在：更新元数据与 file_path
      └── 不存在：新增记录
  → 全部文件处理后一次 commit
```

关键事实与边界：

1. 同步只发生在后端启动时；没有单独的文章同步 API 或文件监听器。
2. 已有文章的正文在详情请求时重新读取，因此 Docker 中修改已挂载 Markdown 的正文可即时反映；**新增文件、slug、标题、标签等元数据仍需重新触发同步，当前通常是重启后端。**
3. 更新正文不会更新 `created_at`，也没有 `updated_at`。
4. 删除文件或将已有文章改成新 slug 时，旧数据库记录不会删除或取消发布。旧 URL 可能继续出现在列表中，而详情读取不存在的文件会失败。
5. 文件读取的 `OSError` 会跳过单篇；YAML 解析错误、数据库约束错误等没有逐篇隔离，可能中断整个启动同步并回滚本次事务。
6. 数据库唯一索引最终保护 slug 唯一，但同步前没有友好的重复 slug 检查。新记录处于 pending 状态且会话关闭 autoflush，同批次重复 slug 可能在提交时触发约束错误。
7. 仅扫描顶层 `.md`，以后若按阶段建立子目录，当前同步器不会发现其中的文章。

### 3.4 文章 API

[articles.py](../../backend/api/routes/articles.py) 提供两个接口。

#### `GET /api/articles`

查询参数：

| 参数 | 规则 |
|---|---|
| `topic` | 对 tags JSON 文本做 `LIKE '%"topic"%'` 包含匹配 |
| `difficulty` | 精确匹配，不校验枚举 |
| `page` | 默认 1，最小 1 |
| `page_size` | 默认 20，范围 1～100 |

响应：

```text
{
  items: ArticleMetadata[],
  total,
  page,
  page_size
}
```

`ArticleMetadata` 包含 `id/slug/title/summary/difficulty/read_time/tags/published/created_at`，不包含 `file_path` 和正文。

实现先取最多 100 条，再在 Python 内分页。这会导致文章超过 100 篇后 `total` 被封顶、后续页数据缺失。规划的 44 篇暂不触发，但属于明确扩展隐患。

#### `GET /api/articles/{slug}`

- 只返回已发布文章；不存在时返回 404。
- 响应在元数据基础上增加 `content`（已渲染 HTML）和 `related`（最多 3 篇）。
- 文件缺失或渲染异常没有转换为受控的内容错误响应。
- 两个接口都使用手工字典，没有 Pydantic 响应模型约束响应结构。

### 3.5 Markdown 渲染

[article_service.py](../../backend/services/article_service.py) 使用：

- `fenced_code`
- `codehilite`
- `tables`
- `toc`
- `sane_lists`
- `nl2br`
- HTML5 输出

[main.css](../../frontend/app/assets/css/main.css) 已提供 Pygments 高亮样式，[文章详情页](<../../frontend/app/pages/articles/[slug].vue>) 提供正文、表格、代码、引用等样式。

需要注意：

- `toc` 扩展会处理标题 ID，但页面没有实际目录组件，现有文章也没有 `[TOC]` 标记，因此“支持目录”不等于当前页面已展示目录。
- 没有 KaTeX/MathJax 或 Markdown 数学扩展；3 篇现有文章中的 `$...$`/`$$...$$` 不会按数学公式渲染。
- 没有 Mermaid 渲染器；现有 ASCII 流程图可通过代码块展示。
- Python-Markdown 不会自动把原始 HTML 变成安全内容，前端又直接使用 `v-html`。当前文件均为本地受信任内容时风险有限；若未来开放投稿或引入外部内容，会形成存储型 XSS 风险。

### 3.6 相关文章与项目推荐联动

- 文章详情的 `related` 按当前文章与其他文章的 tags 交集排序，同分时按 `created_at` 降序，与学习先后无关。
- [推荐引擎](../../backend/services/recommend/engine.py) 会加载所有已发布文章，按仓库主题与文章 tags/标题的匹配选择最多 2 篇相关文章。
- 因此新增文章可能自动改变“项目推荐”结果中的相关文章，但不会改变仓库打分和多样性硬约束。第一批内容验收应覆盖这一联动。

---

## 4. 前端展示方式与现有功能

### 4.1 页面和路由

| 页面 | 当前功能 |
|---|---|
| `/` | 热门仓库、六个主题、最新 3 篇入门文章、统计数字 |
| `/repos` | 仓库分页加载、主题筛选、排序、最近拉取状态 |
| `/repos/:id` | 仓库详情、Release、Star 趋势 |
| `/topics/:topic` | 主题信息、最多 50 个仓库、其他主题、最多 3 篇相关文章 |
| `/articles/:slug` | 文章头部、HTML 正文、3 篇相关文章 |
| `/recommend` | 三轮画像采集、项目推荐、换一批、不感兴趣、事件日志 |
| `/about` | 项目说明、更新机制、技术栈和统计 |

### 4.2 文章展示的真实限制

1. **没有 `/articles` 独立列表页。** 导航“科普文章”直接硬编码到 `/articles/llm-explained`；首页只展示 3 篇入门文章，主题页也只展示 3 篇。进阶、高级文章和后续新增文章可能只能通过相关推荐、推荐结果或直接 URL 到达。
2. 首页、主题页和文章详情都在 `onMounted` 中请求数据，正文不是服务端首屏直出；虽然使用 Nuxt SSR，但文章 SEO 和首屏数据能力没有真正实现设计文档所述的 `useAsyncData` 预取。
3. 文章详情没有逐篇 `useHead`/`useSeoMeta`，只有全站通用标题和描述。
4. 动态路由只依赖 `onMounted`，没有监听 `slug` 变化。从相关文章跳到另一个 `/articles/:slug` 时，需专门验证同组件复用是否会保留旧文章；实现上存在不重新请求的风险。
5. [useApi.ts](../../frontend/app/composables/useApi.ts) 把文章请求异常统一转换为空数组或 `null`，页面会把服务异常与“无文章/文章不存在”混在一起。
6. `runtimeConfig.public.apiBase` 已定义，但 API 封装实际始终使用相对 `/api` 路径。当前同源 Nginx 部署可用；未来改为 SSR 服务端预取或独立 API 域名时需重新设计。
7. 生产前端容器中的 Nuxt `/api/**` 代理目标仍是 `localhost:8000`。当前浏览器 API 请求由 Nginx 直接转发，不经过该规则；但若改为 Nuxt 服务端请求，容器内 `localhost` 并不指向 backend 容器，需要显式内部 API 地址。
8. 文章卡片、详情页和主题页各自维护六主题的名称/颜色映射，后续扩展标签体系时容易出现不一致。
9. `marked` 依赖和延迟加载函数存在，但当前文章渲染完全使用后端 HTML，未使用 marked。

### 4.3 与学习目标相关但尚不存在的功能

- 学习路径页、六阶段导航和系列排序；
- 前置文章、下一篇、显式文章依赖；
- 全站文章搜索、文章总目录和组合筛选；
- 学习目标、实践任务、技术版本、参考资料等结构化区块；
- 用户体系、登录和学习完成状态持久化；
- 独立实战代码与文章的关联展示。

当前没有用户系统，因此学习路径页不应默认承诺账号级完成状态。

### 4.4 现有测试与验收资产

- 当前没有根目录 `tests/`、`backend/tests/` 或 `frontend/tests/`，前端 `package.json` 也没有测试脚本。
- [verify_m1.py](../../backend/scripts/verify_m1.py) 检查仓库标注完整性、字段空值和 topics 覆盖率。
- [verify_m2.py](../../backend/scripts/verify_m2.py) 检查三轮推荐对话、画像组合的多样性硬约束和接口延迟。
- [verify_m3.py](../../backend/scripts/verify_m3.py) 检查 LLM 无 key、网络失败、非 JSON 响应和幻觉仓库 ID 拦截。
- [backend/eval](../../backend/eval) 保存推荐 golden set、标注表和评测报告。
- 上述资产均面向仓库/推荐系统，**不覆盖文章同步、front matter、文章 API、Markdown 渲染、旧 URL 或前端文章页面**。
- 本次只读检查中，8 篇文章的 YAML 均可解析、slug 无重复、tags/难度合法、围栏配对；Python 片段语法编译发现 `what-is-rag` 1 处失败。其他片段通过语法编译不代表依赖、API 或完整流程已运行通过。

---

## 5. 现有 Markdown 文章审查

### 5.1 内容清单

当前 8 个文件均可解析 YAML，slug 均唯一且与文件名一致，tags 均在六个既有主题内，代码围栏数量配对。8 篇都没有显式 `published`，由同步器默认设为已发布。

| slug | 难度 | 阅读时长 | tags |
|---|---|---:|---|
| [llm-explained](../../content/articles/llm-explained.md) | beginner | 6 | llm, transformer |
| [transformer-explained](../../content/articles/transformer-explained.md) | beginner | 8 | transformer, llm |
| [diffusion-explained](../../content/articles/diffusion-explained.md) | beginner | 7 | diffusion |
| [what-is-mlops](../../content/articles/what-is-mlops.md) | beginner | 8 | mlops, llm |
| [what-is-ai-agent](../../content/articles/what-is-ai-agent.md) | intermediate | 7 | agent, llm |
| [what-is-rag](../../content/articles/what-is-rag.md) | intermediate | 8 | rag, llm |
| [llm-fine-tuning](../../content/articles/llm-fine-tuning.md) | advanced | 12 | llm, mlops |
| [rag-optimization](../../content/articles/rag-optimization.md) | advanced | 11 | rag, mlops |

难度分布与任务书一致：beginner 4、intermediate 2、advanced 2。当前只使用三档难度，后端没有枚举约束，前端对未知难度会显示原值并使用兜底颜色；本报告不建议新增第四档。

### 5.2 面向 36 篇目标的内容缺口

#### 阶段一：AI 与 Agent 开发基础

缺少 Token/上下文窗口、Prompt Engineering、Function Calling、Python 工程基础、FastAPI/Pydantic。现有 `llm-explained` 和 `what-is-ai-agent` 可作背景阅读，但不能替代上述技术基础。

#### 阶段二：单 Agent 核心原理与实现

现有 Agent 文章只有概念和一段不完整示例，缺少完整 Agent Loop、终止条件、工具注册、参数验证、记忆、规划、测试及从零可运行项目。

#### 阶段三：RAG 与知识系统

缺少独立 Embedding、向量数据库、完整 RAG 工程、Hybrid Search、Rerank/Query Rewrite、Agentic RAG。`what-is-rag` 与 `rag-optimization` 涉及部分概念，但不能替代分阶段的完整实现和评估。

#### 阶段四：框架与工作流编排

缺少 LangGraph State/Node/Edge、Checkpoint、中断恢复、串并行/条件工作流、Reflection、Self-Correction 和基于实测的框架比较。

#### 阶段五：MCP 与 Multi-Agent

MCP、Client/Server、Supervisor、Handoff、消息模型和多 Agent 完整项目均为空白。

#### 阶段六：企业级落地

缺少企业架构、状态持久化、安全、可靠性、人工审批、Tracing/Metrics、质量评估和企业级部署实战。

### 5.3 内容质量基线问题

以下是审查中确认的代表性问题，不是对 8 篇文章的完整事实审校：

| 问题 | 已确认示例 | 影响 |
|---|---|---|
| 代码存在语法错误 | [what-is-rag.md L56-L59](../../content/articles/what-is-rag.md#L56-L59) 的 `RetrievalQA.from_chain_type` 调用括号未闭合；只读语法编译失败 | 不能标为可运行代码 |
| 示例依赖未定义或流程不完整 | [what-is-ai-agent.md L49-L73](../../content/articles/what-is-ai-agent.md#L49-L73) 使用未定义的 `call_llm`，未形成完整可执行工作流，并使用 `eval` | 读者无法直接运行，也缺乏安全说明 |
| 版本敏感 API 未锁版 | [llm-fine-tuning.md L69-L167](../../content/articles/llm-fine-tuning.md#L69-L167) 只给无版本安装命令，Trainer/量化参数随依赖版本变化 | 难以复现，后续依赖升级易失效 |
| 标题、代码和验证口径不一致 | 微调文章标题称“7B”，代码使用 8B；显存和训练时长数字没有附带实际测试记录 | 容易把估计值误当实测结论 |
| 代码片段被描述为可直接使用，但依赖上下文未提供 | `rag-optimization` 的检索、Query Rewrite、评估片段依赖外部变量或服务，没有独立运行环境 | 需要明确标注“关键片段”或补齐项目 |
| 数学语法超出渲染能力 | `transformer-explained`、`llm-fine-tuning`、`rag-optimization` 使用 TeX 公式 | 页面可能显示原始 `$`/LaTeX 文本 |
| 正文标题层级重复 | 8 篇正文都包含 H1，详情页头部也输出文章 H1 | 页面出现重复主标题，目录和可访问性不佳 |
| 参考资料不可直接核查 | 多数“下一步”只写书/论文/工具名称，没有官方链接、版本和访问日期 | 技术事实和延伸阅读难以复核 |
| 统一模板覆盖不足 | 多数文章缺少学习目标、实践任务、工程取舍、常见问题和明确的下一篇链接 | 文章之间难以形成连续学习路径 |

后续应把“现有文章纠错”和“新增文章”分开列任务，避免用新增数量掩盖旧内容问题。

---

## 6. 技术债务、风险与兼容性

### 6.1 优先级清单

| 优先级 | 项目 | 风险/影响 | 建议处理时点 |
|---|---|---|---|
| P0 | 现有示例的语法、完整性和事实核验 | 新体系建立在不可靠内容上，违反“可运行工程实践”目标 | 第一批写作前建立基线，逐项经确认修复 |
| P0 | 同步缺少元数据校验和逐篇错误隔离 | 一篇坏 YAML 或重复 slug 可影响整批同步和启动 | 批量扩文前 |
| P0 | 删除/改名无同步语义 | 旧 URL 残留、详情 500、推荐链接失效 | 扩文前定义策略；已有 slug 不改 |
| P1 | 无文章同步/API/渲染测试 | 新字段或渲染规则修改容易回归旧文章 | 第一批前建立最小测试，后续持续补充 |
| P1 | 无独立文章列表和难度筛选页面 | 文章越多越难发现，首页 3 篇无法承载学习体系 | 第一批后或与其验收配套实施 |
| P1 | `create_all` 不能迁移旧表 | 新字段在旧数据库不生效，可能导致运行时错误 | 新字段设计获批后、上线前 |
| P1 | 列表最多取 100 条后内存分页 | 超过 100 篇后总数和分页错误 | 内容规模增长前 |
| P1 | 原始 HTML + `v-html` 无净化 | 内容来源扩大后有存储型 XSS 风险 | 开放非受信任内容前必须处理 |
| P1 | 数学、目录能力与文章写法不一致 | 公式/目录展示不符合预期 | 写作规范中先约束，再决定渲染增强 |
| P1 | 动态 slug 请求和错误状态处理不足 | 相关文章导航可能不刷新，服务错误被误报为不存在 | 文章详情增强时 |
| P2 | 客户端才加载文章，缺少独立 SEO 元数据 | 首屏和搜索分享能力弱 | 学习路径与详情页优化阶段 |
| P2 | 相关文章每次全表扫描并计算交集 | 当前规模可接受，大型库性能较差 | 有实际规模/性能证据后再优化 |
| P2 | README/设计文档与实现有漂移 | 新执行者可能依据错误架构和页面假设改造 | 各阶段交付时同步修订 |

### 6.2 新元数据的兼容性要求

若后续增加 `series`、`series_order`、`prerequisites`、`learning_path`、`estimated_study_time`，改动面至少包括：

1. [article.py](../../backend/models/article.py)：模型字段、类型和默认值；
2. [database.py](../../backend/models/database.py) 或正式迁移工具：已有 SQLite 数据备份、加列和回滚；
3. [article_service.py](../../backend/services/article_service.py)：解析、类型校验、默认值、依赖 slug 是否存在的检查；
4. [articles.py](../../backend/api/routes/articles.py)：列表/详情响应及必要的新筛选参数；
5. [useApi.ts](../../frontend/app/composables/useApi.ts)：TypeScript 类型与请求参数；
6. 文章卡片、详情页、学习路径页：展示和排序；
7. 测试：老文章缺字段、新文章完整字段、错误依赖、重复系列序号、旧数据库迁移和旧 URL 回归。

建议采用可选字段和向后兼容默认值：老文章 `series/learning_path` 为 `null`，`series_order/estimated_study_time` 为 `null`，`prerequisites` 为 `[]`。默认文章列表仍按 `created_at` 排序，只有学习路径/系列视图使用显式顺序，避免改变现有首页和主题页行为。

### 6.3 tags 语义冲突

任务书一方面要求 tags 只使用 `llm/rag/agent/transformer/diffusion/mlops`，另一方面希望未来“按技术标签筛选”。当前 `tags` 实际同时被主题页和推荐引擎当作**主题分类**使用。

第一批应继续只用六个主题标识，不直接加入 `python`、`fastapi`、`langgraph` 等新 tags。若确需技术标签筛选，应在 Phase 1/2 明确是否另设 `tech_tags`，并评估主题页、推荐引擎和前端颜色映射的影响，避免悄悄改变现有筛选语义。

### 6.4 现有功能保护清单

后续任何改造至少应验证：

- 8 个旧 slug 和 `/articles/{slug}` URL 不变；
- 首页入门文章、主题页相关文章和统计数量正常；
- 项目推荐仍返回原有约束内的结果，相关文章链接有效；
- 已发布/未发布过滤一致；
- 代码高亮 CSS class、表格和内部文章链接在 HTML 净化后仍正常；
- Docker 新库与已有 SQLite 卷均可启动；
- 本地 Windows 路径和容器 `/app/content` 路径都能同步；
- 改为 SSR 预取时不使用前端容器内的错误 `localhost:8000`；
- 五个当前未跟踪文章是否纳入版本控制由用户单独确认，不在本阶段擅自提交。

---

## 7. 后端、前端和数据库是否需要修改

### 7.1 第一批纯内容建设的最小结论

| 范围 | 仅新增第一批 10 篇、沿用旧字段 | 启用学习路径与扩展元数据 |
|---|---|---|
| Markdown | 需要逐篇新增，但本阶段未执行 | 需要 |
| 后端 | 可不修改；建议先补质量保障和同步测试 | 必须修改解析、服务、API 和测试 |
| 前端 | 可不修改；必须做现有页面渲染验收 | 必须修改类型、列表/详情和学习路径页面 |
| 数据库 | 不需要结构调整 | 需要正式迁移，不能只改模型 |

### 7.2 建议的后端工作

按必要性排序：

1. 建立文章 front matter 校验、重复 slug 检查、单文件错误隔离和同步结果报告。
2. 明确删除、取消发布和 slug 改名策略；旧 slug 不随意修改。
3. 把文章列表改为数据库层 `count + offset + limit`，去除 100 条隐式上限。
4. 为文章列表、详情、相关文章、渲染和同步增加自动化测试。
5. 明确原始 HTML 信任边界；需要时采用保留代码高亮/表格所需标签与 class 的净化 allowlist。
6. 根据写作规范决定是否增加数学/目录支持，不为了形式引入不必要依赖。
7. 经方案确认后再实现扩展元数据、学习路径筛选和响应模型。

### 7.3 建议的前端工作

1. 增加 `/articles` 文章总目录，支持既有主题与三档难度筛选，提供完整分页或明确的全量列表。
2. 修正动态 slug 切换加载、请求错误与 404 的区分，并补齐每篇文章的页面标题和摘要。
3. 在详情页逐步增加前置文章、下一篇、学习目标、版本和参考资料；无扩展字段前可用正文约定承载，不提前伪造 API 数据。
4. 学习路径页按六阶段展示显式顺序；没有用户体系时不做账号级完成状态。
5. 若改 SSR 数据预取，同步设计开发、Nginx 和 Docker 内部 API 地址。
6. 为文章列表、详情渲染和导航增加前端/E2E 回归测试。

---

## 8. 推荐实施顺序

严格保持当前 Phase 0 的停止点。用户确认后建议按以下顺序推进：

1. **Phase 1：内容体系规划**  
   建立 36 篇的 slug、难度、前置关系、与现有 8 篇的复用/纠错关系，解决内容重叠和 tags 语义。
2. **Phase 2：文章写作规范**  
   固化 front matter、正文标题层级、图表、公式、代码片段与完整项目的区分、依赖版本、引用和验收模板。
3. **质量基线（经单独确认后实施）**  
   记录并修复现有文章的确定性错误；增加最小同步/API/渲染测试。此步只做保障内容质量所需的修改，不提前做学习路径等大型功能。
4. **Phase 3：第一批 10 篇逐篇建设**  
   沿用现有字段，一篇完成“大纲—事实核验—代码验证—写作—渲染—衔接验收”后再进入下一篇，不批量生成后补检查。
5. **Phase 4：实战代码沉淀**  
   将验证后的完整代码放入对应 `examples` 目录，提供环境模板、锁版信息和测试；文章中的代码与示例目录交叉核对。
6. **Phase 5：知识库功能增强**  
   先提交数据库/API/页面设计，再实现文章总目录、扩展元数据、学习路径和详情优化；完成旧库迁移与旧功能回归。
7. **Phase 6：整体验收**  
   汇总文章、代码、页面、兼容性、已知问题和下一批计划。

---

## 9. 第一批 10 篇文章详细创建计划

> 本节仅为计划，未创建任何文章。顺序按前置依赖调整；所有 slug 均使用任务书指定值，不修改已有文章 slug。难度继续使用 beginner / intermediate / advanced 三档，tags 继续只使用六个既有主题标识。

### 9.1 统一生产与验收流程

每篇文章独立执行：

1. 确认学习目标、读者前置知识和与相邻文章的边界，避免重复。
2. 查对应版本的官方文档；在文中记录 Python、框架和关键依赖版本。
3. 明确区分“概念示意图”“伪代码”“关键代码片段”“完整可运行项目”。
4. 以 Python 3.11 作为项目一致的基础验证环境；FastAPI/Pydantic 文章优先对齐项目当前锁定版本，其他依赖按写作时核实的兼容版本记录。
5. 无外部服务也可验证的核心逻辑使用 fake/mock 模型和本地测试；真实模型/API 只作可选冒烟测试，不提交密钥，不虚构响应。
6. 检查 front matter、slug 唯一性、合法 tags/难度、Markdown 围栏、内部链接、代码高亮、表格、移动端和旧文章回归。
7. 输出文件路径、标题、slug、难度、章节、依赖版本、实际代码验证结果、自检结果和后续推荐文章。
8. 未实际运行的代码必须明确说明，不能标记为“已验证”。

### 9.2 建议顺序与逐篇方案

#### 01. `token-context-window`

- 标题：什么是 Token？理解上下文窗口与模型输入输出
- 难度/tags：beginner；`["llm"]`
- 前置文章：`llm-explained`
- 核心内容：Tokenization、字符与 Token 的关系、输入/输出 Token、上下文窗口、计费、超限和优化。
- 实战与验证：用至少一种明确版本的真实 tokenizer 统计中英文样例，区分“观察结果”和“一般规律”；测试空文本、中英文、代码和长文本截断，不编造不同模型的统一 Token 数。
- 下一篇：`prompt-engineering`

#### 02. `prompt-engineering`

- 标题：Prompt Engineering 入门：如何让 AI 按要求工作
- 难度/tags：beginner；`["llm", "agent"]`
- 前置文章：`token-context-window`
- 核心内容：System/User/Assistant、Zero/Few-shot、结构化输出、模板、上下文管理、Prompt Injection 初步认识。
- 实战与验证：用固定模型响应构造可重复测试，验证模板渲染、结构化输出解析和注入场景；真实 API 示例注明提供方、SDK 与模型版本。
- 下一篇：`python-agent-basics` 或 `function-calling`

#### 03. `python-agent-basics`

- 标题：Python Agent 开发基础：从脚本到后端服务
- 难度/tags：beginner；`["agent"]`
- 前置文章：无强制前置；`llm-explained` 仅作应用背景
- 核心内容：函数/类、模块包、异常、文件、类型注解、面向对象、异步基础和 Agent 项目组织。
- 实战与验证：形成一个可导入的小包，覆盖同步/异步函数、异常和文件边界；用单元测试验证，不把 Python 教程扩成无关的全量语言手册。
- 下一篇：`function-calling`

#### 04. `function-calling`

- 标题：Function Calling 是什么？让大模型拥有调用工具的能力
- 难度/tags：intermediate；`["agent", "llm"]`
- 前置文章：`prompt-engineering`、`python-agent-basics`
- 核心内容：Tool Schema、参数定义、模型请求、应用执行、结果回传、错误处理和完整消息循环。
- 实战与验证：实现一个无副作用工具和一个会失败的工具；使用录制的模型工具调用响应验证参数解析、执行、异常和结果回传，另附可选真实 API 验证方法。
- 下一篇：`agent-loop`

#### 05. `agent-loop`

- 标题：Agent 的工作原理：从输入到任务执行
- 难度/tags：intermediate；`["agent", "llm"]`
- 前置文章：`what-is-ai-agent`、`function-calling`
- 核心内容：模型决策、工具执行、Observation、Agent Loop、终止条件、最大步数、重复调用和最小实现。
- 实战与验证：用 fake 模型依次返回工具调用和最终答案；测试正常结束、超过最大步数、工具异常、空输出和无工具场景。
- 下一篇：`react-agent-pattern`

#### 06. `react-agent-pattern`

- 标题：ReAct 模式详解：让 Agent 学会思考与行动
- 难度/tags：intermediate；`["agent", "llm"]`
- 前置文章：`agent-loop`
- 核心内容：Reasoning/Acting、Thought/Action/Observation、解析流程、与普通 LLM 的区别、优势和局限。
- 实战与验证：用固定响应序列测试 Action 解析、Observation 回填、最终回答和格式错误；说明现代原生工具调用与文本 ReAct 的差异，不宣称一种模式普遍优于另一种。
- 下一篇：`agent-tool-calling`

#### 07. `agent-tool-calling`

- 标题：Tool Calling 实战：为 Agent 接入外部工具
- 难度/tags：intermediate；`["agent"]`
- 前置文章：`function-calling`、`agent-loop`
- 核心内容：Tool Registry、Schema、参数验证、执行器、超时、异常、权限、多工具调用和完整实现。
- 实战与验证：本地工具集覆盖成功、非法参数、超时、异常和未授权调用；高风险工具只用安全模拟实现，提供权限与审计测试。
- 下一篇：`agent-memory`

#### 08. `agent-memory`

- 标题：Agent Memory：短期记忆与长期记忆设计
- 难度/tags：intermediate；`["agent", "llm"]`
- 前置文章：`token-context-window`、`agent-loop`
- 核心内容：对话历史、短期/长期/工作记忆、窗口管理、存储、检索、遗忘和隐私。
- 实战与验证：先实现可测试的对话记忆与截断，再用明确版本的本地存储演示长期记忆；测试容量边界、检索顺序、删除和会话隔离，不把所有记忆都等同于向量数据库。
- 下一篇：`fastapi-pydantic`

#### 09. `fastapi-pydantic`

- 标题：FastAPI 与 Pydantic：构建 Agent 的后端基础
- 难度/tags：intermediate；`["agent", "mlops"]`
- 前置文章：`python-agent-basics`
- 核心内容：HTTP/REST、请求响应、Pydantic 验证、异步接口、依赖注入、流式响应和 Agent API 设计。
- 实战与验证：优先对齐 FastAPI 0.115.6、Pydantic 2.10.4；用 TestClient 验证正常输入、校验失败、依赖注入和流式响应，不调用真实模型也能完成测试。
- 下一篇：`build-agent-from-scratch`

#### 10. `build-agent-from-scratch`

- 标题：从零实现一个 Python Agent：完整代码实战
- 难度/tags：advanced；`["agent", "llm", "mlops"]`
- 前置文章：`react-agent-pattern`、`agent-tool-calling`、`agent-memory`、`fastapi-pydantic`
- 核心内容：需求、架构、模型接口、核心循环、工具、上下文、异常、日志、单元测试和完整运行示例。
- 实战与验证：提供完整目录、环境模板、明确依赖版本、无密钥测试和启动说明；至少覆盖一次完整工具调用任务、失败恢复、最大步数、记忆边界和 API 测试。完整代码在 Phase 4 沉淀并复验，文章只引用实际存在且运行通过的代码。
- 下一篇：`embedding-explained`，随后进入 RAG 阶段

### 9.3 第一批完成门槛

第一批不是“10 个文件存在”即完成，而是同时满足：

- 10 篇均有清晰前置关系，无明显重复或跳跃；
- 所有标记为可运行的代码都有对应实际验证记录；
- 旧 8 篇文章 URL、首页、主题页、详情页和推荐关联无回归；
- 所有新增文章能在本地和 Docker 内容链路中同步、渲染；
- 每篇自检结果如实记录，未验证项不被隐藏；
- 完成逐篇验收后，才决定是否进入下一批或功能增强。

---

## 10. Phase 0 最终结论

- **可以保留现有总体架构，不需要重构技术栈。**
- **第一批 10 篇可以先沿用现有文章字段，数据库暂不改。**
- **扩容前必须正视内容正确性、代码可运行性、同步容错和测试缺口。**
- **学习路径元数据、数据库迁移和前端功能增强应单独设计并经确认后实施。**
- 当前阶段仅交付本报告；下一阶段等待用户确认。
