# AI Agent 工程学习文章体系规划

> 阶段：Phase 1 — 内容体系规划  
> 日期：2026-12-01  
> 上游依据：[AGENT_CONTENT_ROADMAP.md](../../../AGENT_CONTENT_ROADMAP.md)、[PROJECT_AUDIT.md](PROJECT_AUDIT.md)  
> 本文状态：仅规划 36 篇核心新文章及其依赖，不创建文章，不修改现有文章、业务代码或数据库。

## 1. 规划口径

### 1.1 新旧文章关系

- 36 篇核心文章使用任务书指定的 36 个新 slug，全部保留。
- 现有 8 篇文章继续保留原 slug 和 URL，作为前置基础、补充阅读或独立主题内容。
- 不把现有 8 篇折算进 36 篇，不在本阶段重写、合并或删除旧文章。
- 存在内容重叠时，以“新概念文章负责系统讲解，旧文章负责入门或专题补充”为原则划分边界。

### 1.2 编号、前置与顺序

- `01`～`36` 是稳定的内容体系编号，不代表所有文章必须按编号机械写作。
- “前置文章”表示阅读或实现当前文章前应具备的**硬依赖**；旧文章用“现有”标识。
- “直接下游”表示直接依赖当前文章的核心新文章，不包含传递依赖。
- 推荐背景不冒充硬依赖，避免把第一批文章阻塞在未建设的非必要内容上。
- 所有依赖必须构成有向无环图；每个优先级分组内另给出满足依赖的写作顺序。

### 1.3 难度、主题和优先级

难度只使用三档：

- `beginner`：建立直觉、基本概念和最小实践。
- `intermediate`：要求编程基础，包含独立模块、方案比较和较完整实现。
- `advanced`：强调系统工程、完整项目、安全、可靠性、测试和生产取舍。

`tags` 继续使用六个既有主题标识，不新增 `python`、`fastapi`、`mcp` 等技术标签，避免改变主题筛选和项目推荐的现有语义。

优先级只表示建设顺序，不表示文章价值：

| 优先级 | 范围 | 含义 |
|---|---|---|
| P0 | 任务书指定的第一批 10 篇 | 首先逐篇建设和验收 |
| P1 | 10 篇后续核心基础 | 补齐 Agent Planning、RAG 和 LangGraph 入门主链 |
| P2 | 10 篇进阶工程内容 | 工作流、框架比较、MCP 和 Multi-Agent |
| P3 | 6 篇企业级内容 | 架构、持久化、安全、可靠性、可观测性和总实战 |

任何后续批次都必须在上一批质量验收通过并经确认后开始，不因列入本文而自动创建。

## 2. 六阶段总览

| 阶段 | 编号 | 数量 | 阶段目标 | 阶段出口能力 |
|---|---|---:|---|---|
| 一、AI 与 Agent 开发基础 | 01～06 | 6 | 建立 LLM、Prompt、工具调用和 Python 服务基础 | 能写一个由 Python 调用模型和工具的基础程序，并提供 FastAPI 接口 |
| 二、单 Agent 核心原理与实现 | 07～12 | 6 | 理解并实现 Agent Loop、ReAct、工具、记忆和规划 | 能从零实现、测试并运行一个单 Agent 项目 |
| 三、RAG 与 Agent 知识系统 | 13～18 | 6 | 建立向量检索、完整 RAG、检索优化和自主检索能力 | 能构建、评估并优化可被 Agent 使用的知识库 |
| 四、Agent 框架与工作流编排 | 19～24 | 6 | 从手写 Agent 过渡到显式状态图和复杂工作流 | 能实现可恢复、可分支、可自我检查的工作流，并有依据地选择框架 |
| 五、MCP 与 Multi-Agent | 25～30 | 6 | 建立标准化工具连接和多 Agent 协作能力 | 能实现 MCP Client/Server 和有监督、可恢复的多 Agent 系统 |
| 六、企业级架构与生产落地 | 31～36 | 6 | 建立安全、可靠、可维护、可观测的生产系统 | 能完成企业级 Multi-Agent 平台设计、测试和 Docker 部署 |

## 3. 总体依赖图

实线箭头表示主要硬依赖；同一阶段内的细粒度依赖以逐篇条目为准。

```text
现有：llm-explained ──▶ 01 演进认知
                  └──▶ 02 Token ──▶ 03 Prompt ─┐
现有：what-is-ai-agent ────────────────────────┤
                                             ▼
05 Python ──▶ 04 Function Calling ──▶ 07 Agent Loop
   │                                      ├──▶ 08 ReAct ─┐
   ├──▶ 06 FastAPI                        ├──▶ 09 Tools ──┤
   │                                      ├──▶ 10 Memory ─┤
   │                                      └──▶ 11 Planning│
   └──────────────────────────────────────────────────────┤
                                                         ▼
                                         12 从零实现单 Agent
                                                         │
                                                         ▼
13 Embedding ──▶ 14 Vector DB ──▶ 15 RAG ──▶ 16 Hybrid ──▶ 17 Rerank/Rewrite
                                   │                              │
                                   │                              ▼
                                   └────────────▶ 18 Agentic RAG ◀─┘
                                                         │
12 手写 Agent ──▶ 19 框架导论 ──▶ 20 LangGraph            │
                                      ├──▶ 21 Checkpoint  │
                                      └──▶ 22 Workflow ──▶ 23 Reflection
                                      └────────▶ 24 Framework Comparison
                                                         │
04/09 工具基础 ──▶ 25 MCP ──▶ 26 MCP Client/Server       │
12 单 Agent ──▶ 27 Multi-Agent ──▶ 28 Supervisor ──▶ 29 通信
                                                         │
       15/18 RAG + 21/22/23 工作流 + 26 MCP + 28/29 协作 │
                                                         ▼
                                            30 Multi-Agent 实战
                                                         ▼
                                            31 企业级总体架构
                                      ┌──────────┼──────────┐
                                      ▼          ▼          ▼
                                  32 持久化   33 安全    35 可观测性
                                      │          │          │
                                      ▼          │          │
                                  34 可靠性      │          │
                                      └──────────┴────▶ 36 企业级平台实战
```

---

## 4. 阶段一：AI 与 Agent 开发基础

### 01. 从大语言模型到 AI Agent：AI 应用开发的技术演进

- slug：`llm-to-agent-evolution`
- 难度 / 优先级：`beginner` / P1
- tags：`["agent", "llm"]`
- 前置文章：现有 `llm-explained`
- 直接下游：无
- 推荐衔接：`02`、`07`（仅为背景推荐，不是硬依赖）
- 章节大纲：AI 应用的发展过程；传统程序与大语言模型的区别；LLM、AI 应用、Agent 的关系；Agent 能力的组成；Agent 适用场景；Agent 的局限性。
- 内容边界：负责技术演进和概念边界，不重复讲解 Token、Prompt 或 Agent Loop 的实现细节。

### 02. 什么是 Token？理解上下文窗口与模型输入输出

- slug：`token-context-window`
- 难度 / 优先级：`beginner` / P0
- tags：`["llm"]`
- 前置文章：现有 `llm-explained`
- 直接下游：`03`、`10`
- 章节大纲：Token 的定义；Tokenization 的基本原理；Token 与文字、字符的关系；上下文窗口；输入与输出 Token；Token 计费机制；上下文超限问题；Token 优化方法。
- 内容边界：所有 Token 数量和费用示例必须绑定具体模型、tokenizer、版本或官方价格日期，不推广为通用常数。

### 03. Prompt Engineering 入门：如何让 AI 按要求工作

- slug：`prompt-engineering`
- 难度 / 优先级：`beginner` / P0
- tags：`["llm", "agent"]`
- 前置文章：`02`
- 直接下游：`04`、`15`
- 章节大纲：Prompt 的基本结构；System、User、Assistant 消息；Zero-shot 与 Few-shot；结构化输出；Prompt 模板；上下文管理；Prompt Injection 的初步认识；Prompt 实战。
- 内容边界：重点建立可复用的输入输出契约，安全攻击只作入门，完整体系由 `33` 承担。

### 04. Function Calling 是什么？让大模型拥有调用工具的能力

- slug：`function-calling`
- 难度 / 优先级：`intermediate` / P0
- tags：`["agent", "llm"]`
- 前置文章：`03`、`05`
- 直接下游：`07`、`09`、`25`
- 章节大纲：Function Calling 的概念；普通文本生成与工具调用的区别；Tool Schema；参数定义；模型生成工具调用请求；应用执行工具；工具结果回传模型；错误处理；Python 实战。
- 内容边界：讲清一次完整调用的消息与执行链，不在本文扩展成完整 Agent Loop。

### 05. Python Agent 开发基础：从脚本到后端服务

- slug：`python-agent-basics`
- 难度 / 优先级：`beginner` / P0
- tags：`["agent"]`
- 前置文章：无；现有 `llm-explained` 仅作应用背景
- 直接下游：`04`、`06`、`13`、`14`、`20`
- 章节大纲：Python 基础回顾；函数与类；模块与包；异常处理；文件处理；类型注解；面向对象设计；异步编程基础；Agent 项目代码组织方式。
- 内容边界：只覆盖后续 Agent 工程需要的 Python 能力，不编写通用 Python 百科全书。

### 06. FastAPI 与 Pydantic：构建 Agent 的后端基础

- slug：`fastapi-pydantic`
- 难度 / 优先级：`intermediate` / P0
- tags：`["agent", "mlops"]`
- 前置文章：`05`
- 直接下游：`12`、`15`、`26`
- 章节大纲：HTTP 与 REST API；FastAPI 基础；请求与响应；Pydantic 数据验证；异步接口；依赖注入；流式响应；Agent API 设计；项目实战。
- 内容边界：优先对齐项目现有 FastAPI/Pydantic 版本，聚焦 Agent API，不讲无关的后端框架全貌。

---

## 5. 阶段二：单 Agent 核心原理与实现

### 07. Agent 的工作原理：从输入到任务执行

- slug：`agent-loop`
- 难度 / 优先级：`intermediate` / P0
- tags：`["agent", "llm"]`
- 前置文章：现有 `what-is-ai-agent`、`04`
- 直接下游：`08`、`09`、`10`、`11`、`18`、`23`
- 章节大纲：Agent 的基本组成；用户输入；模型决策；工具执行；Observation；Agent Loop；终止条件；无限循环问题；最小 Agent 实现。
- 内容边界：本文提供最小闭环和终止保护，完整工程质量由 `12` 汇总。

### 08. ReAct 模式详解：让 Agent 学会思考与行动

- slug：`react-agent-pattern`
- 难度 / 优先级：`intermediate` / P0
- tags：`["agent", "llm"]`
- 前置文章：`07`
- 直接下游：`12`
- 章节大纲：ReAct 的背景；Reasoning 与 Acting；Thought、Action、Observation；执行流程；工具调用；ReAct 与普通 LLM 的区别；ReAct 的优势与局限；实战实现。
- 内容边界：比较文本 ReAct 与原生工具调用，不宣称单一模式适用于所有模型和任务。

### 09. Tool Calling 实战：为 Agent 接入外部工具

- slug：`agent-tool-calling`
- 难度 / 优先级：`intermediate` / P0
- tags：`["agent"]`
- 前置文章：`04`、`07`
- 直接下游：`12`、`18`、`33`
- 章节大纲：工具系统设计；Tool Registry；工具 Schema；参数验证；工具执行器；超时与异常处理；工具权限；多工具调用；完整代码实现。
- 内容边界：形成可复用工具层；企业级 RBAC、多租户和审批由 `33`、`34` 深入。

### 10. Agent Memory：短期记忆与长期记忆设计

- slug：`agent-memory`
- 难度 / 优先级：`intermediate` / P0
- tags：`["agent", "llm"]`
- 前置文章：`02`、`07`
- 直接下游：`12`、`21`
- 章节大纲：Agent 为什么需要 Memory；对话历史；短期记忆；长期记忆；工作记忆；上下文窗口管理；记忆存储方案；记忆检索；隐私与数据安全。
- 内容边界：区分上下文、记忆和 RAG；向量检索细节由 `13`～`15` 展开。

### 11. Agent Planning：如何让 Agent 拆解复杂任务

- slug：`agent-planning`
- 难度 / 优先级：`intermediate` / P1
- tags：`["agent"]`
- 前置文章：`07`
- 直接下游：`28`
- 章节大纲：为什么需要 Planning；任务分解；子任务设计；任务依赖；执行顺序；动态规划与静态计划；计划调整；任务执行失败；实战项目。
- 内容边界：负责单 Agent 计划生成与调整，多 Agent 任务分发由 `28` 承担。

### 12. 从零实现一个 Python Agent：完整代码实战

- slug：`build-agent-from-scratch`
- 难度 / 优先级：`advanced` / P0
- tags：`["agent", "llm", "mlops"]`
- 前置文章：`06`、`08`、`09`、`10`；`11` 为推荐拓展而非第一批硬依赖
- 直接下游：`19`、`24`、`27`
- 章节大纲：项目需求；系统架构；模型接口；Agent 核心循环；工具注册；工具执行；上下文管理；异常处理；日志；单元测试；完整运行示例。
- 实战要求：必须提供完整项目结构、独立运行说明、环境模板和可运行代码；核心测试不得依赖真实 API Key。

---

## 6. 阶段三：RAG 与 Agent 知识系统

### 13. Embedding 是什么？从文本到向量的转换

- slug：`embedding-explained`
- 难度 / 优先级：`beginner` / P1
- tags：`["rag", "llm"]`
- 前置文章：`05`；现有 `llm-explained` 为背景
- 直接下游：`14`、`15`
- 章节大纲：Embedding 的定义；文本向量化；向量维度；语义相似度；Cosine Similarity；Embedding 模型；向量检索；Python 实战。
- 内容边界：通过可复现实验解释相似度，不把单个样例的结果推广为模型排名。

### 14. 向量数据库入门：为什么 Agent 需要向量检索

- slug：`vector-database`
- 难度 / 优先级：`intermediate` / P1
- tags：`["rag"]`
- 前置文章：`13`、`05`
- 直接下游：`15`
- 章节大纲：向量数据库的概念；普通数据库与向量数据库；向量索引；相似度搜索；Qdrant 基础；Collection；Payload；查询过滤；Python 实战。
- 内容边界：以明确版本的 Qdrant 官方文档和本地实例为准，不泛化其他产品的 API。

### 15. RAG 完整实现：构建一个 AI 知识库

- slug：`rag-implementation`
- 难度 / 优先级：`intermediate` / P1
- tags：`["rag", "llm"]`
- 前置文章：现有 `what-is-rag`、`03`、`06`、`13`、`14`
- 直接下游：`16`、`18`、`30`、`35`
- 章节大纲：RAG 工作原理；文档加载；文档解析；Chunk 切分；Embedding；向量存储；检索；Prompt 构建；LLM 生成；引用来源；完整项目。
- 内容边界：形成可运行的基线项目和引用链；高级优化不在本文堆叠，分别交给 `16`、`17`。

### 16. Hybrid Search：如何提升知识检索准确率

- slug：`hybrid-search`
- 难度 / 优先级：`intermediate` / P1
- tags：`["rag"]`
- 前置文章：`15`
- 直接下游：`17`
- 章节大纲：关键词检索；BM25；向量检索；混合检索；RRF 融合；检索参数；实验对比；Python 实战。
- 内容边界：实验对比使用固定数据集和评价口径，不以未经实测的“显著提升”作为结论。

### 17. Rerank 与 Query Rewrite：优化 RAG 检索质量

- slug：`rerank-query-rewrite`
- 难度 / 优先级：`advanced` / P1
- tags：`["rag"]`
- 前置文章：`16`
- 直接下游：`18`
- 章节大纲：Rerank 原理；Cross Encoder；Query Rewrite；Multi-Query；检索召回；排序优化；RAG 评估；性能与成本取舍。
- 内容边界：现有 `rag-optimization` 作为补充阅读；本文必须用可复现比较区分召回、重排和改写的贡献。

### 18. Agentic RAG：让 Agent 自主决定如何检索知识

- slug：`agentic-rag`
- 难度 / 优先级：`advanced` / P1
- tags：`["rag", "agent"]`
- 前置文章：`07`、`09`、`15`、`17`
- 直接下游：`30`
- 章节大纲：传统 RAG 的限制；Agentic RAG 概念；检索决策；查询改写；多轮检索；工具调用；检索结果验证；工作流设计；完整实现。
- 内容边界：比较固定 RAG 与自主检索的收益、延迟和成本，设置明确停止条件和无结果路径。

---

## 7. 阶段四：Agent 框架与工作流编排

### 19. 为什么需要 Agent 框架？从手写 Agent 到工作流编排

- slug：`agent-framework-introduction`
- 难度 / 优先级：`intermediate` / P1
- tags：`["agent"]`
- 前置文章：`12`
- 直接下游：`20`
- 章节大纲：手写 Agent 的问题；框架的职责；Agent 与 Workflow；状态管理；工具管理；工作流编排；框架选择原则。
- 内容边界：从已完成的手写项目提炼框架需求，不将框架描述为所有项目的必选项。

### 20. LangGraph 入门：State、Node、Edge 的工作原理

- slug：`langgraph-explained`
- 难度 / 优先级：`intermediate` / P1
- tags：`["agent"]`
- 前置文章：`19`、`05`
- 直接下游：`21`、`22`、`24`、`28`
- 章节大纲：LangGraph 的定位；State；Node；Edge；Conditional Edge；Graph；执行过程；最小代码示例。
- 内容边界：仅使用经官方文档确认和实际运行通过的版本 API，避免混入旧版 LangChain 概念。

### 21. LangGraph 实战：构建一个可恢复的 Agent 工作流

- slug：`langgraph-checkpoint`
- 难度 / 优先级：`advanced` / P2
- tags：`["agent", "mlops"]`
- 前置文章：`20`、`10`
- 直接下游：`24`、`30`、`32`、`34`
- 章节大纲：工作流设计；State Schema；Checkpoint；持久化；Thread；中断与恢复；人工介入；异常恢复；完整项目。
- 内容边界：必须实际验证进程重启后的恢复语义，区分框架 Checkpoint 与企业业务状态存储。

### 22. Agent 工作流设计：串行、并行与条件分支

- slug：`agent-workflow-patterns`
- 难度 / 优先级：`intermediate` / P2
- tags：`["agent"]`
- 前置文章：`20`
- 直接下游：`23`、`24`、`30`
- 章节大纲：Workflow 基本概念；串行执行；并行执行；条件分支；循环；状态传递；任务依赖；工作流可视化；方案取舍。
- 内容边界：验证并发状态合并和循环退出，避免把概念图当作已验证实现。

### 23. Reflection 与 Self-Correction：让 Agent 自我检查

- slug：`agent-reflection`
- 难度 / 优先级：`advanced` / P2
- tags：`["agent", "llm"]`
- 前置文章：`22`、`07`
- 直接下游：`30`
- 章节大纲：Reflection 的概念；Critic 与 Generator；自我评估；结果验证；错误反馈；重试机制；退出条件；成本控制。
- 内容边界：以固定任务比较修正前后质量、轮次和成本，不将模型自评等同于客观正确性。

### 24. Agent 框架对比：LangGraph、OpenAI Agents SDK 等

- slug：`agent-framework-comparison`
- 难度 / 优先级：`advanced` / P2
- tags：`["agent"]`
- 前置文章：`12`、`20`、`21`、`22`
- 直接下游：无；为后续框架选型提供依据
- 章节大纲：框架设计理念；核心抽象；工具调用；工作流；多 Agent 能力；状态管理；可观测性；开发体验；适用场景；迁移成本。
- 验证约束：必须记录官方文档、版本、测试任务和原始结果；统一实现同一任务后比较，不允许仅凭印象给出结论。

---

## 8. 阶段五：MCP 与 Multi-Agent

### 25. 什么是 MCP？为什么 Agent 需要标准化工具协议

- slug：`mcp-explained`
- 难度 / 优先级：`intermediate` / P2
- tags：`["agent"]`
- 前置文章：`04`
- 直接下游：`26`
- 章节大纲：MCP 的背景；MCP 解决的问题；Host、Client、Server；Tools；Resources；Prompts；通信机制；适用场景。
- 内容边界：区分 MCP 与 Function Calling、API、Agent 框架，协议事实以对应版本官方规范为准。

### 26. MCP Client 与 Server：从协议到完整实现

- slug：`mcp-client-server`
- 难度 / 优先级：`advanced` / P2
- tags：`["agent", "mlops"]`
- 前置文章：`25`、`06`
- 直接下游：`30`、`33`
- 章节大纲：MCP 生命周期；初始化；能力协商；Tools；Resources；Prompts；Transport；Client 实现；Server 实现；错误处理；完整实战。
- 实战要求：至少验证初始化、能力协商、工具调用、资源读取、断开和错误响应，不只展示配置片段。

### 27. Multi-Agent 是什么？单 Agent 与多 Agent 的区别

- slug：`multi-agent-explained`
- 难度 / 优先级：`intermediate` / P2
- tags：`["agent"]`
- 前置文章：`12`
- 直接下游：`28`、`29`
- 章节大纲：单 Agent 的能力边界；Multi-Agent 概念；多 Agent 分工；协作模式；通信方式；优点与成本；适用场景；架构示例。
- 内容边界：先证明任务需要分工，再引入多 Agent；明确额外延迟、Token、状态和调试成本。

### 28. Supervisor 架构：如何让一个 Agent 管理多个 Agent

- slug：`supervisor-agent`
- 难度 / 优先级：`advanced` / P2
- tags：`["agent"]`
- 前置文章：`27`、`11`、`20`
- 直接下游：`29`、`30`
- 章节大纲：Supervisor 模式；主 Agent 与子 Agent；任务分发；Agent 注册；任务路由；结果汇总；异常处理；循环与终止；实战实现。
- 内容边界：覆盖无可用 Agent、重复路由、子任务失败和终止条件，不只演示顺利路径。

### 29. Multi-Agent 通信机制：Private、Group 与 Handoff

- slug：`multi-agent-communication`
- 难度 / 优先级：`advanced` / P2
- tags：`["agent"]`
- 前置文章：`27`、`28`
- 直接下游：`30`
- 章节大纲：Agent 消息模型；Private 通信；Group 通信；Supervisor 调度；Handoff；消息路由；消息历史；文件共享；人工介入；权限隔离。
- 内容边界：明确消息可见性、历史所有权、Handoff 状态和文件访问边界，为 `33` 的权限审计提供基础。

### 30. Multi-Agent 实战：构建一个多 Agent 协作系统

- slug：`multi-agent-platform`
- 难度 / 优先级：`advanced` / P2
- tags：`["agent", "mlops"]`
- 前置文章：`15`、`18`、`21`、`22`、`23`、`26`、`28`、`29`
- 直接下游：`31`、`36`
- 章节大纲：系统需求；总体架构；Planner Agent；Researcher Agent；Executor Agent；Reviewer Agent；Supervisor；消息通信；状态管理；人工介入；执行历史；文件共享；完整代码。
- 实战要求：提供完整项目和可重复验收任务，覆盖协作成功、检索失败、执行失败、人工介入、恢复和权限边界。

---

## 9. 阶段六：企业级 Agent 架构与生产环境落地

### 31. 企业级 Agent 系统架构：从 Demo 到生产环境

- slug：`enterprise-agent-architecture`
- 难度 / 优先级：`advanced` / P3
- tags：`["agent", "mlops"]`
- 前置文章：`30`；现有 `what-is-mlops` 为背景
- 直接下游：`32`、`33`、`34`、`35`
- 章节大纲：Demo 与生产系统区别；总体架构；API 层；Agent 编排层；Tool 层；Memory 层；数据存储层；消息与任务系统；服务边界；扩展性设计。
- 内容边界：先建立服务边界和数据所有权的基准架构，再分别深入安全、可靠性和可观测性。

### 32. Agent 状态管理与持久化：如何实现任务恢复

- slug：`agent-state-persistence`
- 难度 / 优先级：`advanced` / P3
- tags：`["agent", "mlops"]`
- 前置文章：`21`、`31`
- 直接下游：`34`、`36`
- 章节大纲：Agent 状态模型；对话状态；任务状态；MySQL；Redis；Checkpoint；状态生命周期；任务恢复；数据一致性；并发控制。
- 内容边界：明确各类状态的唯一数据源、过期策略和恢复语义，用故障测试验证并发与恢复。

### 33. Agent 安全体系：权限控制、Prompt Injection 与工具安全

- slug：`agent-security`
- 难度 / 优先级：`advanced` / P3
- tags：`["agent", "mlops"]`
- 前置文章：`09`、`26`、`31`
- 直接下游：`36`
- 章节大纲：Agent 安全威胁；Prompt Injection；数据泄露；工具权限；RBAC；用户身份；多租户隔离；输入输出校验；敏感操作审批；安全审计。
- 验证约束：使用安全、可控的攻击样例验证防线，不声称单一 Prompt 或过滤器能够彻底消除注入风险。

### 34. Agent 可靠性设计：超时、重试、幂等与人工审批

- slug：`agent-reliability`
- 难度 / 优先级：`advanced` / P3
- tags：`["agent", "mlops"]`
- 前置文章：`21`、`31`、`32`
- 直接下游：`36`
- 章节大纲：Agent 失败类型；Timeout；Retry；Exponential Backoff；Idempotency；Circuit Breaker；任务队列；Human-in-the-loop；异常恢复；可靠性测试。
- 验证约束：通过故障注入验证超时、重试、重复执行、断路、恢复和审批超时，不只给架构建议。

### 35. Agent 可观测性与评估：Tracing、Metrics、质量评估

- slug：`agent-observability`
- 难度 / 优先级：`advanced` / P3
- tags：`["agent", "mlops"]`
- 前置文章：`15`、`31`；现有 `what-is-mlops` 为背景
- 直接下游：`36`
- 章节大纲：Agent 为什么需要可观测性；日志；Tracing；Metrics；Token 消耗；延迟；工具成功率；Agent 任务成功率；RAG 评估；质量评估集；生产监控。
- 内容边界：定义可复现指标口径和最小评估集，区分技术指标、模型质量指标与业务结果。

### 36. 企业级 Multi-Agent 平台实战：架构设计与 Docker 部署

- slug：`enterprise-multi-agent-platform`
- 难度 / 优先级：`advanced` / P3
- tags：`["agent", "mlops"]`
- 前置文章：`30`、`32`、`33`、`34`、`35`
- 直接下游：无；为当前学习路径终点
- 章节大纲：项目需求；总体架构；FastAPI；LangGraph；MCP；Multi-Agent；MySQL；Redis；权限管理；任务持久化；人工审批；日志与 Tracing；Docker 部署；测试与验收；性能和成本分析。
- 实战要求：提供完整代码、环境模板、数据初始化、测试和部署说明；性能与成本只报告实际环境、数据和方法，不给出无依据的生产承诺。

---

## 10. 现有 8 篇文章的衔接安排

| 现有文章 | 在新体系中的角色 | 衔接文章 | 后续处理原则 |
|---|---|---|---|
| `llm-explained` | LLM 基础前置 | `01`、`02`、`13` | 保留入门定位；不承载 Agent 工程细节 |
| `transformer-explained` | 模型架构拓展 | `01`、`02` | 作为可选理论背景，不设为 Agent 主链硬前置 |
| `what-is-ai-agent` | Agent 概念前置 | `01`、`07` | 修正不完整示例后再承担代码引导；系统实现交给 `07`～`12` |
| `what-is-rag` | RAG 概念前置 | `15` | 修正现有语法错误；完整工程由 `15` 承担 |
| `rag-optimization` | RAG 优化专题补充 | `16`、`17` 之后 | 不替代分阶段实验；去除与新文章的无验证重复结论 |
| `llm-fine-tuning` | 模型适配专题拓展 | `15` 的 RAG/微调比较、`31` 的方案选型 | 不进入 Agent 主链硬依赖；先完成版本和代码核验 |
| `what-is-mlops` | 工程化背景 | `31`、`35`、`36` | 用作生产工程入门，不替代具体可靠性/可观测性实现 |
| `diffusion-explained` | 独立生成式 AI 主题 | 无硬关联 | 保留独立内容，不强行接入 Agent 学习路径 |

旧文章的修正属于后续单独确认的内容质量工作，本阶段不修改旧文章。

## 11. 满足依赖的写作顺序

### 11.1 P0：第一批 10 篇

```text
02 token-context-window
→ 03 prompt-engineering
→ 05 python-agent-basics
→ 04 function-calling
→ 07 agent-loop
→ 08 react-agent-pattern
→ 09 agent-tool-calling
→ 10 agent-memory
→ 06 fastapi-pydantic
→ 12 build-agent-from-scratch
```

说明：该顺序与 Phase 0 的第一批计划一致。`01` 按任务书不属于第一批，因此第一批没有对它设置硬依赖；`11` 是 `12` 的推荐拓展而非硬依赖。

### 11.2 P1：后续核心基础 10 篇

```text
01 llm-to-agent-evolution
→ 11 agent-planning
→ 13 embedding-explained
→ 14 vector-database
→ 15 rag-implementation
→ 16 hybrid-search
→ 17 rerank-query-rewrite
→ 18 agentic-rag
→ 19 agent-framework-introduction
→ 20 langgraph-explained
```

说明：`01` 可提前编写，但不会阻塞 P0；`19` 和 `20` 也可在 RAG 之前完成，以上只是默认批次顺序。

### 11.3 P2：进阶工程 10 篇

```text
21 langgraph-checkpoint
→ 22 agent-workflow-patterns
→ 23 agent-reflection
→ 24 agent-framework-comparison
→ 25 mcp-explained
→ 26 mcp-client-server
→ 27 multi-agent-explained
→ 28 supervisor-agent
→ 29 multi-agent-communication
→ 30 multi-agent-platform
```

### 11.4 P3：企业级落地 6 篇

```text
31 enterprise-agent-architecture
→ 32 agent-state-persistence
→ 33 agent-security
→ 34 agent-reliability
→ 35 agent-observability
→ 36 enterprise-multi-agent-platform
```

## 12. 阶段与批次验收门

每个阶段除单篇验收外，还应完成以下衔接检查：

| 阶段 | 阶段级验收重点 |
|---|---|
| 一 | 从 Token/Prompt 到一次完整 Function Calling 的消息链一致；Python 与 FastAPI 示例可独立运行 |
| 二 | `12` 真实复用 Loop、工具、记忆和 API 概念；终止、异常和无密钥测试有效 |
| 三 | 使用固定小数据集贯穿 RAG 基线、Hybrid、Rerank/Rewrite 和 Agentic RAG；评价口径一致 |
| 四 | 同一工作流用于 State、分支、恢复和 Reflection；框架比较使用相同任务与实际版本 |
| 五 | MCP 工具能接入多 Agent 项目；任务路由、Handoff、恢复和人工介入形成闭环 |
| 六 | 最终平台真实整合持久化、安全、可靠性、Tracing 和评估；故障注入及 Docker 部署可复现 |

通用门禁：

- 所有前置链接指向已存在或已明确标记为待建设的文章，不伪造可访问链接。
- 每篇文章引用的代码、框架 API 和输出均有对应验证记录。
- 新文章不会改变旧 slug、既有 tags 语义或项目推荐的硬约束。
- 若正文需要前置文章尚未覆盖的知识，应先调整大纲或依赖，不在当前文章临时重复一大套教程。
- 若发现依赖循环，优先拆分职责或降低非必要硬依赖，不通过忽略前置关系解决。

## 13. 数量与一致性自检基线

| 维度 | 规划结果 |
|---|---:|
| 核心文章总数 | 36 |
| 六阶段文章数 | 6 / 6 / 6 / 6 / 6 / 6 |
| beginner | 5 |
| intermediate | 15 |
| advanced | 16 |
| P0 / P1 / P2 / P3 | 10 / 10 / 10 / 6 |
| 现有文章保留 | 8，slug 不变 |
| 新增技术主题 tags | 0，继续使用既有六主题 |

Phase 1 的交付以本文为准；Phase 2 将进一步把本规划转换为统一的 Front Matter、章节模板、代码与参考资料规范。在完成该规范前，不进入文章批量创建。
