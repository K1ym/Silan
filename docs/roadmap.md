# Silan 研发 Roadmap：S0 → S4

> 2026-11-21 产品和她已由 Alice 改名为 Silan。本文是改名前的记录，文中的 Alice 即 Silan。

更新：2026-11-24。定位以 [讨论主线](direction.md) 为准；[历史讨论](references/levagent-product-discussion-2026-11-13.md) 保留确认、候选与放弃的区别。
已合入（以 `main` 合入记录为准）：S0–S2.2b、S2.3a、S3.1a/b、S3.2a–e、简化 S3.3b、S3.3a 简化版（见 S3.3a 节）、前端支撑 F2a（运行活动增量推送）、委派 Work 进度推送到对话（`e0052c33d2`）、全量改名 Silan（`bdacb43a87`）、Bot 治理后端/契约/线程监督（`905ff2bda5`）与 Bot 招募/分配工具（`fd9273a1ef`）、前端切片（S1 零件库 `d2b393389a`、S3 外壳与图标栏 `fd4d8052cb`/`2b6bf46328`、S4 侧栏信笺头部与生成式花 `850018b534`、对话面版面/话题菜单/输入框 `3370600545`、对话面任务行/审批/失败恢复 `1943086242`），以及木刻头像、空状态、托盘图标、字体子集等品牌视觉资产（`1d700ff14e`、`d4b045eeb7`、`a4fb00d559`、`fbef1a63a7`、`8605b4d879`）；S1.4 人工交互验收仍待补做。2026-11-20 第一条完整合作环在真实环境跑通：Silan 自批委派、执行者完成、核验通过，直到用户接受（`userAccepted`）。当前阶段见 §4 末段。

## 1. 交付单位与产品底线

仓库此前只有 [S0–S4 阶段表](direction.md#11-已确认的开发路径s0--s4)，没有初版 16 步正文。这里按 16 个工作包重建接续索引，并拆成 **40 个可分别委派、分别验收的切片**；带字母或 c1/c2/c3/c4 的编号才是该工作包的实际委派单位，不把整个工作包一次交给 Codex。Silan 专属模块、`packages/notes`、`evals/silan-continuity` 与 `scripts/scenarios/silan-*` 均为计划新增路径；后片的“扩展/复用/已有”指其前置切片交付后，不表示当前 S0 已存在。迁移编号在实施时取下一个可用编号，不修改历史迁移。

1. **S1 就要像 Silan。** 理解、行动、关系三条连续性贯穿同一身份。闲聊、玩笑、疲惫、分歧、学习和没有产出的交流均有效；不能先交付机械工具助手，最后才安装“人格层”。没有固定的情绪分类、角色切换、共情配比或润色流水线。
2. **能力可以小，结果必须真实。** 先完成一条自然讨论、真实读写、纠正、离开后接续的路径，再扩大 Notes、执行和协作范围。模型说完成、工具返回成功、任务进程退出和用户目标得到验证是不同事实。
3. **先有可靠边界，再扩大行动。** 最小授权、持久化、幂等、版本冲突与停止机制从第一条写路径就存在。三种 Work 审批在 S3 完整展开，不能让 S1/S2 先无约束执行。
4. **复用 T3 成熟层，Silan 掌握产品语义。** 不重写传输、密钥、Provider 进程与检查点，也不让代码 Project、Provider thread 或执行器会话定义 Silan 身份。首版沿用 Node/Effect、现有 SQLite 服务与文件存储；这是当前 T3 基线上的实施取舍，不把历史 Hermes/Python 候选恢复成已确认架构。
5. **单人起步，作用域不能后补。** 每个持久对象从 S1 即带环境、所有者/合作空间、作者和来源；团队成员管理、共享与外部 Bot 到 S4 再开放。

首条贯穿场景选为“共同准备一次分享”：先讨论一个尚模糊的想法（也允许只聊天），选材料写一页草稿，Silan 提出有依据的不同判断；用户直接改写并纠正一个偏好，Silan 接住变化；委托一个真实资料/数据试验，处理中断或失败，核验结果；重开后接续未完问题，并能保留一段与效率无关的纪念。S1 先用对话与明确交付的小对象验证，S2 换成真实 Notes，S3 扩大执行，S4 验证持续协作。它是验收载体，不把用户群限定为讲师或程序员。

## 2. 源码核查后的必要纠偏

| 真实约束与证据                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | 对顺序和范围的影响                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`OrchestrationV2AppThread`](../packages/contracts/src/orchestrationV2.ts) 必须有 `projectId`、`providerInstanceId`；[`_chat.index.tsx`](../apps/web/src/routes/_chat.index.tsx) 自动进入最近 Project 的 draft                                                                                                                                                                                                                                                                                                      | 先新增 Silan 会话契约与状态，再改首页。不要伪造代码仓库或放松所有 T3 thread 字段来容纳 Silan。                                                                                      |
| [`TextGenerators.ts`](../apps/server/src/textGeneration/TextGenerators.ts)、[`textGeneratorDrivers.ts`](../apps/server/src/textGeneration/textGeneratorDrivers.ts) 是单轮文本生成，不是完整流式 tool loop                                                                                                                                                                                                                                                                                                           | 复用配置、模型列表和 SecretResolver；另建流式模型驱动及 SilanRuntime。先协议适配，再工具循环，再取消/恢复，禁止把完整字符串切字伪装流式。                                           |
| 本机 Node `v26.13.1`：[`Sqlite.ts`](../apps/server/src/persistence/Sqlite.ts) 经 [`@t3tools/shared/nodeSqliteClient`](../packages/shared/src/nodeSqliteClient.ts) 使用内置 `node:sqlite`；内存探针确认 FTS5 已编入、默认连接禁用双引号字符串（DQS=0 行为，非编译标记）。`unicode61` 不切连续中文，`trigram` 查不到两字词 `"记忆"`；`Intl.Segmenter("zh", { granularity: "word" })` 会保留 `v2.10` 等带点词元，裸传入 `MATCH` 会触发语法错误或布尔操作符注入，且 FTS5 内置 `bm25()` 统计全表词频会受其他作用域行影响 | S1 预分词影子列检索必须将非空词元转义为双引号字面量词项、空查询直接短路，仅保留 `active` 行入索引并在已按 `environmentId`/`ownerScope` 过滤的候选集内计算排序分数。                 |
| [`EffectOutbox.ts`](../apps/server/src/orchestration-v2/EffectOutbox.ts) 绑定 T3 `ThreadId`/`OrchestrationEffectRequestV2` 并按 `threadId` 串行；[`ScheduledTaskService.ts`](../apps/server/src/scheduledTasks/ScheduledTaskService.ts) 要求 `projectId` 并派发到 T3 thread                                                                                                                                                                                                                                         | 复用其事务/唤醒/租约恢复模式与 [`Scheduler.ts`](../apps/server/src/scheduling/Scheduler.ts)，在 Silan 自有 outbox 表分设前台与后台 Worker 通道，不共用单个 T3 `threadId` 阻塞前台。 |
| [`ProjectionMaintenance.ts`](../apps/server/src/orchestration-v2/ProjectionMaintenance.ts) 清理约一天前的可裁剪事件；投影也不能由全量日志重建                                                                                                                                                                                                                                                                                                                                                                       | 共同经历与长期依据要有独立保留策略，不能直接引用一个随清理消失的 event sequence 作为唯一内容。                                                                                      |
| [`threadDetail.ts`](../packages/client-runtime/src/state/threadDetail.ts) 把流式文本和结构订阅分开；[`rightPanelStore.ts`](../apps/web/src/rightPanelStore.ts) 以 `byThreadKey` 管理面板                                                                                                                                                                                                                                                                                                                            | 保留增量订阅和虚拟化；共同对象身份/修订存服务端，面板只保存打开位置。换会话不复制正文。                                                                                             |
| Notes [`schema.ts`](../vendor/notes-upstream-2026-11-17/schema.ts) 声明 **32 个操作：5 个 server、27 个 window**；[`model/operations.ts`](../vendor/notes-upstream-2026-11-17/src/model/operations.ts) 只有部分公共操作与辅助逻辑，其他实现仍在 [`app/commands.ts`](../vendor/notes-upstream-2026-11-17/src/app/commands.ts)                                                                                                                                                                                        | 纠正“27 个操作都可直接注册”的假设。先迁入纯模型与最小 5 操作，再提取块、数据库、历史操作到无窗口服务；不让 Worker 依赖打开的浏览器。                                                |
| Notes 的 `core/colors.ts`、`core/versions.ts`、`features/database/database-model.ts` 引用根 schema；`features/editor/folds.ts` 直连集合；`model/operations.ts` 引用 SDK 类型                                                                                                                                                                                                                                                                                                                                        | 结构保持 1:1，但“只替换 platform”并不充分。允许在本地副本做必要的类型/常量解耦和 folds 适配；vendor 保持纯净。                                                                      |
| Notes [`styles/index.css`](../vendor/notes-upstream-2026-11-17/src/styles/index.css) 有 `:root`、`body`、`#root` 和 Terminus 字体变量；[`layer.ts`](../vendor/notes-upstream-2026-11-17/src/components/layer.ts) 的 portal 可进入 `document.body` 或原生 dialog                                                                                                                                                                                                                                                     | 样式、字体、portal 容器与 top-layer 要成组适配。不能只包一个 CSS 容器却漏掉 dialog/Toast，不能把全局 Notes CSS 倒进 T3。                                                            |
| Notes [`Model.commit`](../vendor/notes-upstream-2026-11-17/src/model/operations.ts) 同步更新内存；窗口命令另有保存/撤销处理                                                                                                                                                                                                                                                                                                                                                                                         | 服务端收集 mutation，再在事务中校验版本并落盘。内存出现内容不能当“保存成功”；人和 Agent 必须经过同一写入服务。                                                                      |

Notes 依赖清单和工具链实测统一见 [S0 记录](upstream.md#s0-本地工程基线2026-11-17)，不在这里维护第二份环境结果。

## 3. 最小数据与运行契约

五类认知对象是语义边界，**不是要求五套数据库、五个页面或完整知识图谱**。共享稳定 ID、范围、来源引用和修订机制，但不能用一个没有语义的 JSON 大袋子代替生命周期。

| 对象                  | 负责什么、如何变化                                                                                         | 首次交付与后续扩展                                                             |
| --------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Notes                 | 用户可直接编辑的内容/成果；页和块有稳定 ID、修订、作者及历史。正文改变不倒写过去                           | S2.2 真实编辑；S2.3 工具、数据库和双链。S1 的附加材料只是输入，不冒充 Notes    |
| Shared Experiences    | 发生过的交流、操作与核验，保留参与者、立场、发生时间与结果；后续可以更正解释，但不能把“建议”改写成“已执行” | S1.1a 持久交流/运行事实，S1.3a 可选择接续的经历；S3 纳入委派结果               |
| Current Understanding | 当前、可修订、带适用范围/依据的理解；区分用户明说、Silan 推断、第三方主张；过时、反驳、撤回有显式状态      | S1.3a 形成/纠正/不再使用；S2 依据可指向页/块修订；S4 才扩展方法学习            |
| Ongoing Matters       | 未结束的问题、兴趣、委托与承诺；可暂放、完成、放弃和重开，不是每句聊天都创建任务                           | S1.3c 人与 Silan 明确接续，S3 绑定可替换 Run，S4.2 才启用持续委托/触发         |
| Memory                | 独立表达及生命周期，可源于经历，也可关联笔记片段；含纪念与见证，不要求实用目的，不能只存摘要/指针          | S1.3b 可创建、回看、纠正、忘记；S2.3d 关联 Notes；S4.2b 逐步验证召回与经验应用 |

最低共同字段：对象 ID、`environmentId`、`ownerScope`（个人/团队，首版只开放个人）、作者/参与者、创建/发生时间、`revision`、来源对象及其修订、生命周期。`ConversationId`、`MatterId`、`RunId`、Worker ID、外部 Bot ID、Provider session ID 各司其职，不互相替代。这里约束语义与验收，不预先冻结每个 TypeScript 字段或全部 SQL 表。

- **主体解析与写入所有权**：T3 [`EnvironmentAuth.ts`](../apps/server/src/auth/EnvironmentAuth.ts) 暴露 `sessionId` 与 `subject`（普通配对默认为共享 `"one-time-token"`，MCP 为 `"mcp-client"`），不能直接拿 `sessionId`（会拆散同一人多设备）或裸 `subject`（会混淆调用方）充当 `ownerScope`。S1–S3 单用户环境下，`foundation/SilanStore.ts` 维护环境级稳定默认主体 `local-owner`：具备完整客户端权限的主人会话跨设备映射至该主体；guest 分享、`peerLink` 远端连接与受限/未授权外部会话不得映射为主人主体，访问私有 Silan 范围时直接拒绝（S4.3a 再由 `foundation/SilanScopes.ts` 扩展多成员与团队授权）。客户端、模型工具、Worker、MCP 和计划任务调用同一个 Silan 服务；命令回执绑定 `(environmentId, principalId, targetScope, operation, commandId)` 与 `expectedRevision`，防止复用 `commandId` 跨主体或跨操作重放。对象版本、命令回执、`scopeContextEpoch`、必要经历和 Silan 自有 Outbox 待执行副作用在同一事务提交，外部 I/O 在提交后执行，不在 `ws.ts` 或 MCP handler 复制流程。
- **上下文所有权与失效水位**：计划由 `runtime/SilanRuntime.ts` 控制直接模型请求的 messages/工具，`context/SilanContext.ts` 编译多源上下文并压缩会话；T3 Provider/Codex 作为外部执行者时只接收有界任务材料，它自己的压缩与内部 harness 不归 Silan 完全控制。`foundation` 维护单调递增的 `scopeContextEpoch`（理解撤回/替代/阻断、S2.3d 关联笔记修改触发 `pending_review`、S4.3a 成员/权限撤回均在同一事务推进该水位）；水位只作废**派生物**（压缩 checkpoint/摘要、已编译上下文缓存），不排除原始对话回合，也不是运行的准入或继续条件——在途与排队的回复在下一次编译时自然看到新状态。落盘 checkpoint 复核水位，防止在途编译把过期理解写回缓存。权限撤回由主体/会话/租约校验负责，不借用水位。严格排除旧材料时开启新执行会话，不能只发一句“别再使用”。
- **Prompt-Cache-Safe Prefix Separation**：稳定 system 指令与工具 schemas 在同一版本内保持不变前缀；逐轮 WorkObject/selection 元数据、召回的理解/Memory、活跃 Matter/Work 状态放入其后的动态情境块。动态召回不改写前缀，避免破坏 Provider prompt cache、增加首字延迟（TTFT）；权限/工具版本改变仍须重新编译。
- **Bounded Incremental Session Compaction**：输入预算 `B = 模型窗口 − 输出及工具结果预留`，到 `75% B` 触发增量压缩，目标降至 `50% B`，装配硬上限为 `B`。结构化 checkpoint 保留已确认决定、用户纠正及来源修订、活跃 Matters、未决问题，裁掉冗长中间工具/过程噪音；后台摘要有 token/时间上限，turn 不等待摘要。超时/abort 或无可用 checkpoint 时，按确定顺序保留结构化锚点，再填有界最近窗口（总量不超 `B`），不阻塞或失败本轮；过期来源/权限不得被压缩缓存带回。
- **检索与信念时间线**：S1 的 `memory/SilanMemoryIndex.ts` 实现 `MemoryRetriever` 接口，用同一 `Intl.Segmenter("zh", { granularity: "word" })` 规则处理写入影子列与查询词。查询仅保留非空 `isWordLike` 词元，将每个词元转义为双引号 FTS5 字面量（内部 `"` 加倍为 `""`）并按显式布尔规则组合，空词元列表直接短路返回空集，防止 `v2.10`、标点或 `OR/NOT` 触发语法错误与操作符注入。仅 `active` 状态进入 FTS 索引（转入 `superseded`/`retracted`/`paused` 即在同一事务移除索引行），并在已按 `environmentId`/`ownerScope` 与可见状态过滤的候选集内使用作用域内统计量计算词法相关性、结合对象/Matter 引用、时效和 provenance 稳定排序，杜绝跨作用域或暂停/撤回条目通过全表 `bm25()` IDF 影响可见排序。修正形成 active 新版本与 historical/retracted 旧版本，旧版 `supersededBy` 指向新版；来源固定到经历/块 revision。Silan 摘要与先前推断不能成为独立新证据来抬高置信度。
- **双通道摄取与推断生效**：当轮显式表达/纠正即时提交；会话边界做数量/token/耗时有界的增量归并，不引入常驻整理服务。推断能否生效取决于它能影响什么，而不是模型自报类别：
  - 自动跨会话学习只落到白名单类型化规则（产物 × 维度 × 取值，如 `statusDraft.format = bullets`），取值装不下敏感内容。默认只在当前对话生效；两个不同对话里有一致的用户直接选择，才成为 owner 级私有呈现默认，自最近合格证据起 30 天有效，读取时判定，使用不续期。用户明确的长期指示即时生效、不过期。规则只影响私有答复的呈现，不作为审批、委派、外发或主动介入的依据。
  - 身份、情绪、健康、关系、财务、信仰等推断与第三方说法**自动保存**为私有候选（附依据）；采纳前不进上下文、FTS、任何模型可读的工具结果或动作。
  - 不设逐条审批队列，也不强制“首次使用告知”；面板展示规则、依据、范围、到期与纠正入口。“这次例外”只改当轮；“我改主意了”替换为新版本；“撤回”作废并设旧证据截止线；“别再推断”按 rule_key + 范围持续阻断，换措辞或自动提级都不能重建，当轮明确要求仍照做。
  - 模型不能采纳候选；bulk owner 上下文、FTS、模型列表工具与 checkpoint 共用同一资格判定。闲聊、宣泄、反事实探索、暂时疲惫不固化为工作规则；Silan 摘要与先前推断不是证据。
- **恢复所有权**：Run 是尝试，Matter 是持续事情；停止先撤销提交资格，再取消模型/工具/子任务。失效 Run 的迟到结果不能落盘。不能确认远端停止时显示未知，不盲目重试外部副作用。
- **删除语义**：改笔记不改历史；删载体不静默删除独立 Memory，也不偷偷留下全文副本。删除前展示关联范围，可选择保留独立表达或一并忘记；“不再召回”与删除区分。删除要覆盖主行/正文、修订、FTS5 token 影子行、派生摘要/compaction 缓存、索引与附件/对象引用；`paused` 只抑制召回而不删除，已发第三方或备份的保留范围如实说明。

最小进程模型：一个 Silan/T3 server 负责持久状态、RPC 与调度，前台运行和后台 Worker 是不同逻辑队列，不先增加常驻微服务。Provider 子进程或远端 Bot 是执行边界。远端客户端只通过当前环境的鉴权地址访问，不能带入浏览器机器的文件路径或 `localhost`。

### 3.1 Workspace 包与服务端内部模块

源码事实：[`Sqlite.ts`](../apps/server/src/persistence/Sqlite.ts)、[`Migrations`](../apps/server/src/persistence/Migrations.ts)、[`EffectOutbox.ts`](../apps/server/src/orchestration-v2/EffectOutbox.ts)、[`SecretResolver.ts`](../apps/server/src/secrets/SecretResolver.ts)、[`ProviderAdapterRegistry`](../apps/server/src/orchestration-v2/ProviderAdapterRegistry.ts)、[`CheckpointStore`](../apps/server/src/checkpointing/CheckpointStore.ts)、[`ScheduledTaskService`](../apps/server/src/scheduledTasks/ScheduledTaskService.ts) 与 [`peer/`](../apps/server/src/peer/) 都在 `apps/server/src/` 内，不是独立 workspace 包。现在先拆五个顶层 `packages/silan-*`，会反向依赖 app，或被迫留下空壳 glue wrappers。

计划只在真正跨端或纯模型边界使用 workspace 包：`packages/contracts/src/silan/*` 放 wire schemas、RPC、领域 ID/revision 和规范化流事件；新增 `packages/notes` 从 vendor 解耦，以明确 subpath exports 隔离 server/client 共用纯模型与 Web React/DOM UI；`packages/client-runtime/src/{state,operations}/silan*` 放共享客户端状态与命令。客户端包不导入 server；纯 Notes 模型不导入 UI。

服务端领域留在计划新增的 `apps/server/src/silan/`，按下面顺序形成严格 DAG：模块只依赖序号更小的模块，借 Effect `Context.Service` / `Layer` 注入；禁止跨模块直接 SQL 查询绕过 owning service。以下均为最终计划路径，S1–S4 从首次新增就放到位，后片原地扩展，不先平铺再搬家。

| 顺序 / 子目录    | 计划文件与依赖边界                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. `foundation/` | `SilanStore.ts`、`SilanRunStore.ts`、`SilanOutbox.ts`：主体/ID/scope、command receipts、`expectedRevision`、`scopeContextEpoch`、Run/Attempt/Lease/Fence 持久状态与提交资格守卫、分通道（前台/Worker）事务 Outbox，以及级联删除与索引清理事务协调；S4.3a 在此新增 `SilanScopes.ts`。不依赖上层领域。                                                                                         |
| 2. `model/`      | `SilanModelDriver.ts`、`OpenAICompatibleDriver.ts`：流式模型 I/O 与路由放在领域之下，供 memory/execution/context/runtime 使用，防止循环 import。                                                                                                                                                                                                                                             |
| 3. `memory/`     | `SilanExperiences.ts`、`SilanUnderstanding.ts`、`SilanMemory.ts`、`SilanMatters.ts`、`SilanMemoryIndex.ts`（含 `MemoryRetriever` 接口）；S4.2b 必要时加 `SilanMethods.ts`。依赖 foundation/model，笔记来源使用 contracts 中的 ID/revision，不反向导入 workspace。                                                                                                                            |
| 4. `workspace/`  | `SilanWorkObjects.ts`、`SilanNotes.ts`、`SilanNoteFiles.ts`、`NotesOperationRegistry.ts`；只负责纯模型校验与带 revision 的持久写入，依赖 foundation 与 Notes 纯模型；S2.3d 按单向 `workspace → memory` 调用理解待复核更新，不导入 `execution/` 或 `runtime/`。                                                                                                                               |
| 5. `execution/`  | `SilanActionGate.ts`、`SilanWorkPolicy.ts`、`SilanDelegationService.ts`、`SilanWorkerScheduler.ts`、`SilanRecovery.ts`、`SilanApprovalService.ts`、`SilanResultVerifier.ts`、`SilanBotDirectory.ts`、`SilanBotCollaboration.ts`、`bots/{BotAdapter,LinkedEnvironmentBot}.ts`；依赖 foundation/model/memory/workspace 和 T3 execution/auth/peer 服务，**永不导入 `context/` 或 `runtime/`**。 |
| 6. `context/`    | `SilanContext.ts`：多源上下文编译与会话压缩；依赖 foundation/memory/workspace、execution 的有界状态摘要及 model，不读整份 Worker 日志。                                                                                                                                                                                                                                                      |
| 7. `runtime/`    | `SilanRuntime.ts`、`SilanRunControl.ts`、`SilanTools.ts`、`SilanService.ts`、`SilanPresentationActions.ts`、`SilanContinuations.ts`：组合下层服务（先经 `execution/SilanActionGate` 与 `foundation` 提交守卫，再在同一事务调用 `workspace`/`memory` owning services）并编排前台运行与 MCP/RPC 入口。                                                                                         |

同层模块内部同样保持单向无环文件依赖。组合根 `apps/server/src/silan/layer.ts` 在 DAG 外接线，供薄 `ws.ts` / HTTP / MCP transports 调用，领域模块不反向 import 它。Run/Attempt/Lease 持久状态与提交守卫归 `foundation/SilanRunStore.ts`，因此 `execution`（Worker 调度、恢复、核验）与 `runtime`（前台取消、工具编排）均向下依赖 `foundation`，无需互相回调。跨领域删除由上层组合各 owning service 的清理，在 `foundation` 同一事务提交，`foundation` 不反向 import 索引/领域模块；不能以 DAG 为由拆掉原子命令回执与 Outbox。

## 4. 16 个工作包与依赖索引

| 工作包                  | 可单独委派的切片                        | 依赖出口                                                                           |
| ----------------------- | --------------------------------------- | ---------------------------------------------------------------------------------- |
| S0.1 工具链             | S0.1                                    | Node/vp/pnpm 与系统工具                                                            |
| S0.2 工程验证           | S0.2                                    | 五包类型检查、构建及原生运行                                                       |
| S0.3 源码边界与交付契约 | S0.3                                    | 本文与 S0 记录；到此停工                                                           |
| S1.1 身份、持久化与入口 | S1.1a → S1.1b                           | 无代码 Project 也可进入 Silan                                                      |
| S1.2 自有流式运行核心   | S1.2a → S1.2b → S1.2c                   | 真流式、多轮工具、停止/重开                                                        |
| S1.3 最小连续性         | S1.3a → S1.3b → S1.3c                   | 理解、独立记忆、未完事项                                                           |
| S1.4 自然合作与可用样机 | S1.4                                    | 首条跨会话体验门槛                                                                 |
| S2.1 Notes 脱离平台     | S2.1a → S2.1b                           | 纯模型及样式/浮层兼容                                                              |
| S2.2 可直接操作的现场   | S2.2a → S2.2b → S2.2c                   | 真实保存、冲突、文件                                                               |
| S2.3 共同操作与扩展视图 | S2.3a → S2.3b → S2.3c1/c2/c3/c4 → S2.3d | Agent 写入、五视图、双链与记忆关联                                                 |
| S3.1 强执行委派         | S3.1a → S3.1b                           | 行动策略与一个真实 Provider                                                        |
| S3.2 Silan 原生 harness | S3.2a → S3.2b；S3.2a → S3.2c → S3.2d/e  | 插话、恢复、工具内核、扩展、评测                                                   |
| S3.3 三种审批与成果验收 | S3.3a → S3.3b                           | 完整审批、独立核验                                                                 |
| S4.1 OpenUI             | S4.1a → S4.1b                           | 白名单渲染及真实动作                                                               |
| S4.2 持续合作           | S4.2a → S4.2b                           | 有界触发与经验带来的改变                                                           |
| S4.3 团队与 Bot 招募    | S4.3a → S4.3b → S4.3c                   | 范围隔离、真实外部协作及整体验收（Bot 治理、招募与分配已先行交付，其余仍按原计划） |

**2026-11-18 修订顺序**（目的一致性审查后由产品负责人确认）：先修复连续性、并发、流式落库、Notes 推送与独立模型设置（含 OpenAI Chat Completions 与 Responses 两种协议），再落地推断生效策略、姿态提示与体验类 eval（含裸模型对照），然后 S2.3a → 最小 S3.1a → S3.1b → 简化 S3.3b 先闭合“讨论 → 改材料 → 委托 → 核验 → 接续”的完整合作环；接着把 S3.2 建成对齐 Codex 级的 Silan 原生 harness；随后是在场层（移动端 Silan 对话、介入通知）与对外 Silan MCP，最后才是 S2.2c、S2.3b–d 与 S4；界面精调与去 T3 品牌化（§10.5）在合作环与 harness 稳定后单独安排。S1.4 的人工真实交互验收在姿态提示定稿后补做。下文切片正文仍是各自的验收契约。

**2026-11-24 当前阶段**：Silan 1 即将**公开发布，只发 Linux，用新外壳**。前端按切片推进（品牌资产见 [`assets/silan/`](../assets/silan/README.md)，UI/UX 方向与零件、文案、头部规范见 [`docs/silan/`](silan/uiux-direction.md)，只做 Web 与桌面端、移动端暂不改动，遵守 [upstream.md 前端改动边界](upstream.md#前端改动边界)）；后端只做前端需要的部分，Bot 后端是这期间的特批例外且已合入；在场层、S2.2c、S2.3b–d 以及 S4 其余部分仍然暂停；上游合并暂停到 Silan 1 发布之后。发布前最后一步是「和 T3 分家」（数据目录、身份、自动更新与 T3 服务，方案见仓库外的 `.t3/handoff/silan-release-separation.md`）。

**全量改名（2026-11-23 完成）**：用户定在手上的切片合入后，单独做一刀，把仓库里剩下的 Alice 全部改成 Silan，包括代码标识符、文件和目录名、数据库表名、协议方法名和已存数据里的值。没有在用的旧客户端，主检出的实际数据库里也没有 Alice 的表，所以不做新旧协议兼容，也不做数据迁移；各 worktree 的开发数据库改名后重建即可。做的时候其他窗口暂停开新分支。`docs/references/` 下的历史记录和 `.repos/` 下的第三方代码不改。代码标识符、目录、表（`silan_*`、`silan_migrations`）、协议方法（`silan.*`）和已存数据里的值现都用 silan；`docs/references/`、`.repos/`、`vendor/`、Git 历史和仓库名 `K1ym/Alice` 保留；各 worktree 的开发数据库需重建。

原默认集成顺序如下，不是日历排期。S2.1 在 S1.4 后开始；S3.1a 可借用 S1.2c 的边界，但正式委派验收依赖 S2.3a；S4.1 与 S4.2 共享 S3 出口，彼此不互为前置。团队授权 S4.3a 必须先于外部 Bot 披露材料。每次只推进一个切片；不得因可并行就自动启动多组 Agent。S2.2c 是独立附件能力，核心文本工具 S2.3a 不依赖它，首条文本闭环无须等待媒体。

## 5. 每个切片共同适用的硬门槛

- 逻辑/状态/协议修改先写能暴露问题的 focused test；测试断言真实状态与副作用，不写 mock 调用镜像。服务端测试用隔离 SQLite/临时目录，等待 Deferred/Queue/持久事件或 drain；不用 sleep、轮询、重试掩盖竞态。
- 涉及 Silan 模块时核对第 3.1 节 DAG、纯模型/UI export 隔离和 owning-service SQL 边界。每个切片的“交互”均需执行。没有 UI 的切片给真实 RPC/CLI/模型请求的短运行记录；有 UI 时在同一集成版本用 [test-t3-app](../.agents/skills/test-t3-app/SKILL.md) 验证，真实 Provider 只用于模型/Provider 相关路径，失败注入可用 Replay 或协议 fixture。假流式和 Replay 不能替代真实模型出口验收。
- 每个切片执行受影响包类型检查、旁侧测试、`vp run check:changed` 和 `git diff --check`。阶段出口构建 Web/Server，用户可见 UI 提供前后截图；停止/时序变化提供短视频或带事件顺序的记录。证据不提交到仓库，交付记录附实际命令、结果与仍未通过的项。
- 新 RPC 在 `packages/contracts/src/rpc.ts` 注册，并补 `clientRpcPermissions.ts`；客户端通过 `createEnvironmentRpcCommand` 使用目标环境的 `permissionAtom`，服务端复核。新增能力需声明 server capability，旧客户端/旧环境不支持时正确降级，不能悄悄回落到别的环境。
- Web 主入口、Settings、命令面板、快捷键逐项核对；桌面 Web renderer 共享逻辑，另查 Electron shell 影响。移动端经 `client-runtime` 共享语义；尚无原生 Notes 编辑器时显示能力边界，不能承诺 DOM 编辑器原样运行于 React Native。协议新增要有移动端兼容检查；新增移动界面用 [test-t3-mobile](../.agents/skills/test-t3-mobile/SKILL.md) 真实验收。
- 实际验证本地、远程/relay 的同源路径、重连及两个环境 ID 相同的对象隔离；不设置 `VITE_HTTP_URL`/`VITE_WS_URL`。新文案同步各 locale；不在未实现功能上挂入口。文档只更新使用方法或跨模块约束。
- 模型可见指令、工具 schema/结果改变时遵守 [evals](../evals/README.md)。自然性用多轮样本及人工比较，不以固定句式、一次生成或“人格评分”冒充通过。
- 性能在同一机器/fixture 与基线比较：流式文本不触发无关结构订阅，隐藏图谱/浮层卸载后无持续任务，列表查询/订阅保持分页与输出上限。耗时/token/网络量记录中位数及尾部样本；明显恶化或无界增长必须解释并修正，不能只写“未发现问题”。

## 6. S0：环境与工程事实（本轮）

### S0.1 — 固定并激活开发工具链

- **前置**：完整阅读本轮指定的六份文档；确认 `main` 与宿主数据保护范围。
- **体验增量**：新终端直接使用 Node `v26.13.1`、`vp 1.4.0`、pnpm `12.14.0`，不再靠临时 PATH 才能构建。
- **路径**：复用根 `package.json`、`pnpm-workspace.yaml`；机器配置在 `~/.local/share/vite-plus`、`~/.config/vite-plus/env`、`~/.local/bin`、`~/.profile`、`~/.bashrc`，不提交机器文件。
- **不做**：升级主仓依赖/lockfile、替换宿主 `/usr/local/bin/node`、重启或清理宿主服务。
- **自动验收**：新 shell 的 `node -v`/`pnpm -v`、`vp env current`/`doctor`；frozen 安装退出 0，锁文件无变化。
- **真实交互**：直接调用三个 CLI；检查编译器、rg、unzip、sqlite3、bwrap 与用户命名空间实际可运行。结果见 S0 记录。

### S0.2 — 用目标 Node 验证工程与原生运行依赖

- **前置**：S0.1。
- **体验增量**：后续开发有可重复构建和隔离测试的基线。
- **路径**：执行现有 `apps/{web,server}/vite.config.ts`、`scripts/check-changed.ts`、`apps/server/src/persistence/Sqlite.test.ts`；产物仅进 gitignored 目录，日志进 `/tmp/alice-s0-*`。
- **不做**：全仓测试/全仓类型检查、业务改动、真实 Provider 付费调用、宿主数据库迁移、桌面/移动发行包。
- **自动验收**：五核心包无缓存 typecheck；Web 与 Server build；变更检查和空白检查退出 0；SQLite focused test 通过。
- **真实交互**：Node `node:sqlite` 内存读写、PTY 子进程、Chromium 启动/页面 DOM 读写/退出、bwrap 探针成功；不启动 Silan/T3 开发服务。

### S0.3 — 冻结当前边界，形成后续委派契约

- **前置**：S0.2、T3 与 Notes 真实源码审查。
- **体验增量**：每次委派能知道前置、用户增量、改动范围和拒绝验收的条件。
- **路径**：新增 `docs/roadmap.md`，更新 `README.md`、`docs/direction.md`、`docs/upstream.md`；只读 `vendor/notes-upstream-2026-11-17/`。
- **不做**：S1.1、恢复旧 Flow/Zen/Rust Host、导入 Hermes 整体 fork、公开发行 Notes。
- **自动验收**：四份文档格式、引用与源码路径核对；vendor 快照无改动且为 188 个文件，基线 tag/remotes 与上游记录一致；`vp run check:changed`、`git diff --check`。实施子代理保留未提交改动供主控最终复核。
- **真实交互**：交付本机工具链和实际检查记录；最终提交/推送由主控按授权处理，集成后以远端 commit 核对；不得把路线图中的未来验收写成已经通过。

## 7. S1：同一个 Silan，从最小真实相处开始

### S1.1a — 不依附代码 Project 的身份与持久会话

- **前置**：S0.3；后续明确开始 S1 的授权。
- **体验增量**：Silan 会话有独立身份和可重开的交流记录；无仓库也能开始合作。
- **路径**：新增 `packages/contracts/src/silan/{domain,protocol}.ts`（配置子路径 export）、`apps/server/src/silan/foundation/SilanStore.ts`、`apps/server/src/silan/runtime/SilanService.ts`、`apps/server/src/silan/layer.ts` 和一项 `persistence/Migrations/*_SilanFoundation.ts`；在 `persistence/Migrations.ts` 注册新迁移（校验 `persistence/databaseMigrationHead.ts` 自动派生的 `BUILD_MIGRATION_HEAD` 递增，无需手改该文件），修改 `rpc.ts`、`clientRpcPermissions.ts`、`apps/server/src/ws.ts` 与 server 组合层。复用 `Sqlite.ts`、`auth/RpcAuthorization.ts`、`auth/EnvironmentAuth.ts`；不改 T3 thread 必填字段。
- **不做**：模型循环、完整五对象表、团队成员系统、新数据库服务、首页视觉改造。
- **自动验收**：迁移/重开、默认主人主体解析（同环境多授权设备共享同一 `local-owner`，guest/`peerLink`/受限会话在同环境下的读、写、订阅与回执重放均被拒绝）、绑定 `(principalId, targetScope, operation, commandId)` 的幂等回执与跨操作冲突拒绝、分页；保存的交流不因 T3 日志清理失效，旧 T3 会话兼容。
- **真实交互**：隔离 home 下用 RPC 建会话/保存用户输入，重启后取回；验证同一环境内受限会话被拒绝，且两个环境的相同对象 ID 不串数据。此片先交服务能力，界面在下一片出现。

### S1.1b — Silan 默认入口与共享客户端状态

- **前置**：S1.1a。
- **体验增量**：打开应用进入 Silan，可输入并保存草稿/选择会话，无需创建代码项目；未接模型时如实呈现未配置状态。
- **路径**：新增 `packages/client-runtime/src/state/silan.ts`、`operations/silan.ts`、`apps/web/src/components/silan/SilanConversation.tsx`；修改 `_chat.index.tsx`、`_chat.tsx`、`hooks/useScratchProject.ts`、`shortcuts/commandPaletteCommands.ts`、`keybindings.ts`，必要时新增 Silan route。复用 `state/runtime.ts`、`rpc/client.ts`，在 T3 已有左右消息时间线、Composer、sidebar slots、右侧 panel/surface 容器上渐进接入 Silan；S2 再组合 `packages/notes`，不另建独立 app shell；保留代码工作入口。
- **不做**：借 scratch Project 冒充 Silan 身份、重画 Sidebar、模拟模型回复、删 T3 工作模式、移动端完整新导航。
- **自动验收**：状态增量/重连/分页/权限、空环境与多环境选择；原 scratch 行为的既有测试继续通过。
- **真实交互**：Web 新建/刷新/重开会话、无 Provider 和离线状态；从首页、命令面板、快捷键到相同入口；桌面 renderer 和旧移动客户端兼容性逐项记录。

### S1.2a — 一个原生流式模型驱动

- **前置**：S1.1a；选一个当前可配置的模型端点与最小成本模型，不把所有 Provider 同时接入。
- **体验增量**：后续交流能随网络增量出现，模型故障可以明确定位。
- **路径**：新增 `apps/server/src/silan/model/{SilanModelDriver,OpenAICompatibleDriver}.ts`；复用 `textGeneration/TextGenerators.ts` 的配置查找思路、`textGeneratorDrivers.ts` 的鉴权/错误处理、`secrets/SecretResolver.ts`，保留旧单轮生成行为；扩展 `silan/protocol.ts` 的规范化流事件。
- **不做**：完整 Runtime、工具执行、所有 API 方言、未验证的“兼容所有 OpenAI 接口”声明。
- **自动验收**：协议 fixture 覆盖跨包 UTF-8、文本 delta、交错 tool-call ID/参数片段、非法参数、EOF/限流/断线、AbortSignal；不完整工具参数绝不执行。
- **真实交互**：真实端点流式请求和中途 abort，记录首个 delta 在完成前到达及取消结果；不得用单轮字符串拆分替代。没有凭据时此出口未通过，不能自动选别的 Provider。

### S1.2b — 持久的多轮交流与只读工具循环

- **前置**：S1.1b、S1.2a。
- **体验增量**：可以与 Silan 自然连续交流，她能按需读明确给定的材料并纠正判断，无须每轮手动拼上下文。
- **路径**：新增 `apps/server/src/silan/foundation/{SilanRunStore,SilanOutbox}.ts`、`apps/server/src/silan/runtime/{SilanRuntime,SilanTools}.ts`、`apps/server/src/silan/context/SilanContext.ts`；扩展 `runtime/SilanService.ts`、`silan/protocol.ts` 与 `client-runtime/state/silan.ts`，连接 `SilanConversation.tsx`。复用 T3 事务/Outbox 设计模式（在 `foundation/SilanOutbox.ts` 建独立于 T3 `ThreadId` 的 Silan 运行效果表）和共享密钥解析；不让模型 I/O 进入纯决策或 SQLite 事务。
- **工程契约**：`runtime/SilanTools.ts` 提供有界、按 scope 鉴权的只读 inspection：读取附加/引用材料，以及明确授权的 workspace 文件/元数据；限制路径、分页、字节/token 与工具轮次，为 Notes/执行适配保留服务接口。S1–S2 即可先核实事实，任意 shell/外部写入仍到 S3 才经 gate 开放。`context/SilanContext.ts` 落实第 3 节的稳定前缀/动态块分离、`scopeContextEpoch` 水位校验与 `75% → 50% B` 增量压缩，结构化 checkpoint 带来源 revision。
- **不做**：任意 shell/文件写、后台长任务、每轮额外规划/裁判模型、全历史全记忆拼接、假后台思考。
- **自动验收**：运行事件顺序、多次工具往返、未知工具/工具失败回传、轮次/token/工具输出预算、重复输入去重；仅开放当前范围只读工具，越界文件/元数据拒绝，秘密不进入上下文；动态召回变化不改变同版本 prefix/tool schema；token 水位触发增量 checkpoint，决定/纠正及 provenance/Matters/未决问题保留；摘要超时/abort 按确定顺序退回锚点+最近窗口且不超 `B`，本轮照常继续；`scopeContextEpoch` 推进或权限撤回/删除后在途旧 checkpoint 不落盘且旧缓存不再召回。
- **真实交互**：同一 UI 用真实模型讨论/玩笑/提出异议/查一份明确材料；断网后显示失败和已有文本，重连不重复消息。记录上下文大小、组装耗时和首字延迟基线。

### S1.2c — 停止、恢复与首条受控写路径

- **前置**：S1.2b。
- **体验增量**：可以打断或改主意；小范围受控写入（如会话标题）真正生效并能核对，重开后不假装任务仍在运行。
- **路径**：新增 `apps/server/src/silan/runtime/SilanRunControl.ts`、`apps/server/src/silan/execution/SilanActionGate.ts`；扩展 `foundation/SilanRunStore.ts`、`runtime/SilanRuntime.ts`、客户端 commands 与停止 UI；沿用 `foundation` 命令回执/Outbox 与提交资格守卫，服务端在单事务内校验 Run fence、`expectedRevision` 与动作放行。
- **不做**：三种审批的完整产品、自动重放外部副作用、恢复原 TCP 流、执行任意系统命令。
- **自动验收**：停止先 fence 再取消；迟到 delta/工具结果、重复 stop、重启后的中断识别；写动作超时可核查，已提交命令重试不重复写，过期 revision 拒绝。
- **真实交互**：真实模型运行中停止，确认下游请求退出；重启隔离服务，查看已保存部分并明确选择继续。中断后旧 Run 不能改标题，新 Run 能基于持久状态接续。

### S1.3a — 共同经历与可纠正的当前理解

- **前置**：S1.2c。
- **体验增量**：“只适用于这次”“我改主意了”“别再这样理解我”实际改变下一轮与下一会话，而非只口头答应。
- **路径**：新增 `apps/server/src/silan/memory/{SilanExperiences,SilanUnderstanding,SilanMemoryIndex}.ts`、对应增量迁移与 contracts；索引内定义 `MemoryRetriever`，以 FTS5 + `Intl.Segmenter` token 影子列及范围/生命周期/来源/时效过滤做确定性检索；扩展 `context/SilanContext.ts`、`runtime/SilanTools.ts`；新增 `apps/web/src/components/silan/UnderstandingPanel.tsx`，共享状态进 `client-runtime/state/silan.ts`。
- **不做**：自动永久画像、情绪分类工作流、把每个 turn 都生成一份摘要、跨空间检索、把推断写成用户事实、S1 必须依赖外部 vector/reranker。
- **自动验收**：证据/主体/时间、范围与失效关系；三类纠正覆盖 active/historical/retracted 与旧版 `supersededBy` 链，固定来源 experience revision，更正不倒写经历；摘要/旧推断不能作为独立佐证。中英、数字与带点/操作符标识符（如 `"记忆"`、`v2.10`、`alpha OR beta`、纯标点空查询）字面量安全转义检索；作用域内相关性计算与结构过滤/稳定排序不受其他作用域或 `paused`/`retracted`/`superseded` 条目干扰，索引随事务更新；即时更新与有界空闲/会话边界候选归并，过滤闲聊/宣泄/反事实/疲惫，不确定推断不自动转事实；撤回同步推进 `scopeContextEpoch` 使检索和在途缓存均失效，T3 事件裁剪后依据仍可读。上下文快速路径不依赖额外 LLM 整理。
- **真实交互**：两会话先表达偏好再反转；展示依据与修正，真实模型后续采用新理解。闲聊/疲惫不会被自动登记为长期特征或新任务。

### S1.3b — 独立 Memory 与非功利纪念

- **前置**：S1.3a。
- **体验增量**：没有笔记也能“记住这次”，回看共同经历中的意义；可改正、取消召回或真正忘记。
- **路径**：新增 `apps/server/src/silan/memory/SilanMemory.ts`、独立 memory 迁移与 contracts、`apps/web/src/components/silan/MemoryPanel.tsx`；复用经历引用/修订，扩展 `memory/SilanMemoryIndex.ts` 的 `MemoryRetriever` 实现与 `context/SilanContext.ts`/`runtime/SilanTools.ts`；显式记忆即时写入，空闲/会话边界仅有界归并候选。
- **不做**：自动把所有聊天转记忆、只有 embedding/指针没有独立表达、所有记忆都要证明提升效率、宣称双方具有共同感受。
- **自动验收**：独立内容/来源/修订与信念时间线；字面量安全 FTS5 召回结合环境/scope 隔离统计、active 状态、对象/Matter 引用、recency/provenance，不能只按更新时间排序，且隐藏/暂停/其他 scope 条目不改变可见结果顺序；`superseded`/`retracted`/`paused` 移出活跃 FTS 索引因而不召回，暂停不删正文。真正删除覆盖主行、修订、FTS5 token 影子行、派生摘要/compaction 缓存与引用并推进 `scopeContextEpoch`，保留的非内容回执不泄露被删文本；无授权不跨范围召回，候选不被静默固化。
- **真实交互**：保存一次没有任务成果的纪念，重启后回看并纠正；删除后新会话真实请求不能再召回。说明正在进行的模型/外部会话及备份副本的删除边界。

### S1.3c — 未完事项，不把交流全部任务化

- **前置**：S1.3b。
- **体验增量**：留下一个问题或委托，下次接着想；允许暂放、放弃、完成、重开，状态对后续行为有效。
- **路径**：新增 `apps/server/src/silan/memory/SilanMatters.ts`、matter 迁移与 contracts、`apps/web/src/components/silan/MattersPanel.tsx`；扩展共享 commands/状态、`context/SilanContext.ts`、`runtime/SilanTools.ts` 与 `memory/SilanMemoryIndex.ts` 的 Matter 引用/活跃状态过滤。
- **不做**：自动定时触发、后台 Worker、每句话生成待办、从“可读取”推断“可执行”。
- **自动验收**：状态迁移/重开、重复操作、范围/来源、并发修订；暂放项不进入活跃事项召回，重开恢复资格；放弃项不被摘要或 compaction/检索缓存复活，事项与 Run ID 分离。
- **真实交互**：讨论未成形想法而不建任务；明确托付后创建事项，暂放/重开/放弃并跨会话核对。此次“稍后再说”不会自行变成日程或提醒。

### S1.4 — 时间线减噪与最小 Silan 整体验收

- **前置**：S1.3c。
- **体验增量**：交流能自然发生，判断、真实行动和必要控制清楚可见，工具日志按需展开。
- **路径**：修改 `apps/web/src/components/chat/ChatHeader.tsx`、`TimelineAssistantRows.tsx`、`MessagesTimeline.logic.ts`、`ThreadTimeline.tsx` 与 Silan 投影适配；复用 `state/threadDetail.ts` 的文本/结构分离方式，调整 `SilanConversation.tsx`，增强 T3 已可用的聊天骨架和面板插槽，为 S2 `packages/notes` 同屏接入留口；新增 `evals/silan-continuity/{cases,run}.ts` 及 eval script，按需新增 `scripts/scenarios/silan-*.e2e.ts`。
- **不做**：恢复历史 Flow/Zen 产品、用已有 `zen` 模式一刀切隐藏中间判断、固定人设模板、伪造感受/执行、改完整设计系统。
- **自动验收**：减噪逻辑保留错误/审批/实质判断/结果证据；长会话增量订阅不随每个 token 重建整份列表；连续性 eval 多样本比较并保留普通聊天对照。
- **真实交互**：真实模型完成“闲聊→共同思考→纠正理解→受控小动作→纪念→重开接续”；另验误解、断网、停止。人工比较自然性与管理负担，不以漂亮截图或 eval 总分代替体验接受。S1 出口未过不进入 S2。

## 8. S2：Notes 成为可以共同操作的现场

`N = vendor/notes-upstream-2026-11-17`（只读来源），`P = packages/notes`（计划新增的本地接入副本）。下文所有 `N → P` 保持相同相对路径，方便三方更新；新增 `P/package.json` 用明确子路径分别导出纯模型与 UI，防止服务端引入 React/DOM。

### S2.1a — Notes 依赖与纯模型解耦

- **前置**：S1.4；私有使用边界已核对，对外分发仍须核实 Notes 源码/字体/素材许可。
- **体验增量**：后续使用成熟 Notes 编辑器与模型，无需 Terminus 登录或生成 SDK。
- **路径**：从 N 迁入 P 的 `src/core/*`、`src/model/*` 及实际依赖闭包（编辑事务、Markdown/数据库纯规则、`app/page-rows.ts`）；后续切片再按需迁入 UI，保持相对路径；建立本地 `src/platform/*` 边界，提取根 `schema.ts` 的纯常量和输入类型，调整 `model/operations.ts` 的 SDK `InputOf`、`core/{colors,versions,publish}.ts`、`features/database/database-model.ts` 等真实跨界引用；接入 workspace catalog/lockfile仅在本片进行。
- **不做**：在 vendor 魔改、把 `.terminus/sdk` 加入主仓、复制 Terminus server/身份/发布服务、全量升级 React/Vite、重写编辑器。
- **自动验收**：从 N 迁移现有 `src/core/page-tree.test.ts`，并为解耦后的编辑/模型逻辑新增 focused tests（N 没有 `src/features/editor/*.test.ts`）；纯模型无 DOM/SDK/生成 schema 运行依赖；新增输入 contracts 可验证。新增包 typecheck/build 通过，无第二份 React 或 Vite 测试运行时。
- **真实交互**：Node 进程实际导入纯模型并进行 create/export/import 往返；从构建模块图确认未引入 Terminus 或 React 窗口。UI 在后续片挂载，不伪报原版 Notes 独立构建通过。

### S2.1b — 字体、样式与模态浮层整体适配

- **前置**：S2.1a。
- **体验增量**：Notes 与聊天同屏时文字、选择、菜单与焦点正常，打开对话框也能操作下拉项。
- **路径**：适配 P 的 `src/styles/index.css`、`src/platform/fonts.ts`、`src/components/{Modal,Popover,Tooltip,Toast}.tsx`、`layer.ts`、`src/hooks/{useReturnFocus,useCaretListbox,useRovingFocus}.ts`；新增 Web `components/silan/NotesSurface.tsx` 及独立样式挂载。复用 T3 字体/主题能力，不用类名重绘 `components/ui`。
- **不做**：复制 Terminus 字体、全局覆盖 T3 `:root/body/#root`、只迁 Modal 丢掉 layer、重做 Notes 视觉体系。
- **自动验收**：真实浏览器组件测试覆盖嵌套 dialog/menu、Escape/IME、关闭回焦、Toast 顶层、portal 生命周期；检测样式泄露与卸载后监听清理。
- **真实交互**：在真实客户端明暗主题、窄容器、中文输入、键盘选择、T3 面板与 Notes dialog 交错操作并截图；portal 在 body/dialog 时仍带 Notes 范围与主题，不能靠 z-index 猜测通过。

### S2.2a — Notes/WorkObject 的服务端存储与修订

- **前置**：S2.1a、S1.2c。
- **体验增量**：共同页面不随聊天切换消失；人和 Silan 面向同一个有版本的对象，冲突不丢内容。
- **路径**：新增 `apps/server/src/silan/workspace/{SilanWorkObjects,SilanNotes}.ts`、notes/object/history 迁移，contracts `silan/notes.ts`、共享 `state/silanNotes.ts`/`operations/silanNotes.ts`；复用 P 的 `core/workspace-state.ts`、`model/actions.ts` 与 `platform/history-record.ts` 的纯逻辑；薄 RPC/MCP 入口调用服务。
- **不做**：把整个 Workspace 每击键发回所有客户端、CRDT、完整团队同步、让前端 localStorage 成为正文事实源。
- **自动验收**：多对象 mutation 原子性、expectedRevision 冲突、重复命令、作者/历史、只读、软删/恢复/真正删除和重启；读写分页/增量有界。
- **真实交互**：通过 RPC 新建/修改/重开页；两个客户端以同一 revision 写入，一个成功一个得到可处理冲突；重启后内容和作者/修订一致。

### S2.2b — 编辑器真实保存与多会话共同对象

- **前置**：S2.1b、S2.2a。
- **体验增量**：真正编辑、撤销/重做、保存并重开 Notes；在对话中选页/块，切会话仍指向同一对象。
- **路径**：连接 P 的 `src/platform/{client,workspace-document,plane,records,rosters}.ts` 本地适配、`src/app/{workspace-context,workspace-store}.tsx/ts`、`src/features/editor/{DocumentEditor,InlineEditor,PageContents}.tsx` 及其静态依赖闭包（`file-store.ts`、`CoverImage.tsx`、`MediaBlocks.tsx`、`GalleryBlock.tsx` 在本片先以禁用上传/受控占位接入，真实文件存储到 S2.2c 启用）；修改 `folds.ts` 为独立成员阅读状态；扩展 Web `NotesSurface.tsx`、`rightPanelStore.ts` 和共享 object refs。
- **不做**：用 optimistic 内存写入冒充已保存、将阅读 folds 写进正文历史、一次恢复全部 Notes 分享/账户入口、全仓替换 Tiptap Composer。
- **自动验收**：本地 mutation→RPC 回执→服务端 revision→客户端确认；断网/冲突不覆盖未保存输入；模型编辑是可辨认的撤销步骤；未启用 S2.2c 时媒体上传明确拒绝（`refuseFiles`）且不破坏文本编辑；列表子树/折叠/Tab/Enter/中文 beforeinput 动态 Tag 回归。
- **真实交互**：中文编辑、嵌套 todo、标题目录、切页/切会话/重启；多面板/重开时成员阅读折叠状态保持一致（`SidePeek` 联动留到 S2.3b 验收）；保存失败明确可恢复，尚未提交不能显示已保存。

### S2.2c — 文件与媒体最小可用路径

- **前置**：S2.2b。
- **体验增量**：页面可放真实附件、图片及按需封面，远程客户端能读取，不依赖本机文件 URL。
- **路径**：接通 P 的 `src/features/editor/{file-store,file-pictures,MediaBlocks,GalleryBlock}.ts/tsx`、`src/platform/client.ts` 真实文件读写；新增 `apps/server/src/silan/workspace/SilanNoteFiles.ts` 和受鉴权 HTTP 路由/文件引用记录；复用 T3 环境鉴权及文件传输模式。
- **不做**：完整 PDF 阅读/OCR、任意外链抓取、把 Gallery 当第二份内容、直接接 Terminus cards/web-access 服务。
- **自动验收**：上传失败/取消、引用范围、删除与共享附件引用计数；PDF worker 资源同源且懒加载；大/损坏 PDF、封面失败能回退，不阻塞原附件保存，限制内存与处理规模。
- **真实交互**：本地和远程浏览器上传/重开/下载真实图片、PDF、视频，封面失败仍能获取原文件；取消后没有悬挂上传，旧链接无权访问时被拒绝。

### S2.3a — 最小 Notes 工具与 Markdown 往返闭环

- **前置**：S2.2b、S1.3b。
- **体验增量**：Silan 读明确选中的页/块，提出并按授权真实追加/创建结构化内容；用户直接编辑后 Silan 能看见新版本。
- **路径**：将 N `src/server/index.ts` 的 5 个操作（findPages/exportMarkdown/createPage/createBlock/importMarkdown，注意 `importMarkdown` 为追加导入，原位块修改 `updateBlocks` 在 S2.3c2 迁入）适配到 `workspace/SilanNotes.ts`，由 `runtime/SilanTools.ts` 与 MCP 入口经 `execution/SilanActionGate.ts` + `foundation` 事务守卫调用；复用 P `model/operations.ts`、`features/editor/{adapters,inline-markdown,composite}.ts`，contracts 校验参数；提供关闭 Notes 窗口也可用的 MCP 服务入口。
- **不做**：一次注册 32 操作、让 `workspace` 反向依赖 `execution`、让模型直接写 SQL/DOM、Markdown 可无损保存所有块类型/ID 的虚假保证、未经用户意图便覆盖整页。
- **自动验收**：中文、标题、嵌套列表、todo、代码、表格、链接/mention 的结构化往返；媒体/group/数据库/未知格式明确告知损失，ID/布局保留走结构化操作；expectedRevision/幂等/无权限/恶意输入拒绝，工具成功只在持久提交后返回。
- **真实交互**：真实模型读页→讨论→追加创建块或导入段落→读回核验；用户中途修改导致 revision 冲突，Silan 获取新版本重新判断而不盲目重复追加；拒绝修改、保存失败和停止各演示一次。

### S2.3b — 数据库五视图保持同一份数据

- **前置**：S2.3a。
- **体验增量**：需要结构化整理时可在 table/board/list/gallery/calendar 之间切换，资料仍是同一批页/属性。
- **路径**：接入 P `src/features/database/{DatabasePage,DatabaseView,DatabaseViews,InlineDatabase,SidePeek}.tsx`、`database-model.ts`、`properties.tsx` 和属性/视图配套；扩展 `workspace/SilanNotes.ts` 的属性/行/视图持久校验与 shared selectors。
- **不做**：新建第二套数据库引擎、强迫普通笔记数据库化、移动端完整复刻五视图、恢复未接入的用户邀请/发布菜单。
- **自动验收**：行页身份、属性类型/选项、视图 filter/sort、空/删除属性、日期边界、修订冲突；切视图不复制或丢数据，旁侧纯逻辑测试复用扩展。
- **真实交互**：同一数据在五视图编辑/切换/重开，SidePeek 改行反映到主视图；窄屏/键盘与大列表滚动可用，记录渲染/网络负载对比，不能仅有五个切换按钮。

### S2.3c1 — 页面生命周期操作脱离窗口

- **前置**：S2.3b。
- **体验增量**：关闭 Notes 窗口也能管理页面的位置、副本、收藏与生命周期，重开后仍可接管。
- **路径**：从 P `src/app/commands.ts` 提取页面规则到 `src/model/page-operations.ts`，复用 `model/actions.ts`、`core/page-tree.ts`；新增 `apps/server/src/silan/workspace/NotesOperationRegistry.ts`，接 `workspace/SilanNotes.ts`/`runtime/SilanTools.ts` 与 contracts。
- **不做**：块/组、数据库和历史恢复操作、Terminus 专属 setPreferences、复制窗口等待轮询、让服务依赖 `CommandHost`。
- **自动验收**：update/move/duplicate/archive/restore/deletePage、setFavorite 逐项有范围、参数、revision、幂等与原子提交测试；拒绝循环移动、越权复制，永久删除分类走 gate 且清理索引/引用。
- **真实交互**：关闭窗口，用真实模型/MCP 移动页面、软删恢复，重开核对作者及修订；拒绝越权、循环移动、并发冲突，不能把内存出现副本当已保存。

### S2.3c2 — 块与分组的无窗口编辑

- **前置**：S2.3c1。
- **体验增量**：Silan 能重组正文、分组及组转页面；人可以在同一内容上继续修改。
- **路径**：从 P `src/app/commands.ts` 提取块/组规则到 `src/model/block-operations.ts`，复用 `features/editor/{editor-commands,composite}.ts`；扩展 `workspace/NotesOperationRegistry.ts`、`workspace/SilanNotes.ts` 和 contracts。
- **不做**：重写编辑事务、后台调用 DOM/浏览器焦点、数据库属性/视图、由工具结果直接写成 Silan 当前理解。
- **自动验收**：update/delete/duplicate/move/groupBlocks、turnGroupIntoPage、ungroupBlock 共享 UI 纯规则；嵌套子树、跨页引用、重复块 ID、readonly、修订冲突与多页原子提交测试；保持一组 Agent 修改的撤销边界。
- **真实交互**：关闭窗口，通过真实模型/MCP 重组含子项的一组块并转成页，重开后结构、作者/历史一致；用户并发改写时返回冲突且原文不丢。

### S2.3c3 — 数据库操作服务与视图一致

- **前置**：S2.3c2。
- **体验增量**：Silan 可以在后台调整属性、行值与视图，界面与工具看到相同排序和筛选结果。
- **路径**：从 P `src/app/commands.ts` 提取 listRows、create/update/deleteProperty、setRowProperty、create/update/deleteView 到 `src/model/database-operations.ts`；复用 `features/database/database-model.ts`，扩展 `workspace/NotesOperationRegistry.ts`、`workspace/SilanNotes.ts` 与输入 contracts。
- **不做**：重写五视图、任意 SQL、自动把非结构化笔记改成数据库、复制窗口端第二套校验规则。
- **自动验收**：字段类型/选项、删列与视图引用、filter/sort、分页 cursor 失效、只读/修订冲突；工具与 UI 共享纯规则；一次多行操作原子落盘，失败不留下半份数据。
- **真实交互**：真实模型新增一列并填写少量行、改一个视图，五视图即时反映并在重启后保持；不合法选项得到结构化错误而非假成功。

### S2.3c4 — 历史与操作注册出口

- **前置**：S2.3c3。
- **体验增量**：Silan 能检查历史、创建/恢复 checkpoint，并解释恢复影响；操作可在 UI/MCP/Worker 同路使用。
- **路径**：迁入 P `features/history/HistoryWindow.tsx` 及配套；提取 N `app/commands.ts` 的 listVersions、checkpointPage、restoreVersion 到 P `src/model/history-operations.ts`，适配 getBacklinks；补齐 `workspace/NotesOperationRegistry.ts` 的支持矩阵和 `workspace/SilanNotes.ts` 历史服务。
- **不做**：盲目暴露全部 32 项、Terminus 设置/发布语义、恢复时覆盖用户较新的修订、把旧笔记恢复等同模型会话回滚。
- **自动验收**：32 项逐一标明服务实现或未支持原因，未支持项不注册；历史内容/作者/新修订、恢复冲突、删除历史与缓存生命周期测试；所有写工具只在持久提交后成功。
- **真实交互**：关闭编辑窗口，用真实模型/MCP 创建 checkpoint、修改、读历史并恢复到新 revision；重开与 UI 历史一致。恢复前用户另改内容时冲突路径可处理。

### S2.3d — 双链、图谱与认知对象关联

- **前置**：S2.3c4、S1.3a–c。
- **体验增量**：能精确回到页/块依据，看到认识怎样改变；图谱帮助导航，记忆也能独立存在。
- **路径**：接入 P `features/editor/mentions.ts`、`features/{quickfind,history}/*`、`features/sidebar/{graph,GraphView}.ts/tsx`；扩展 `workspace/SilanWorkObjects.ts`、`memory/SilanMemory.ts`、`memory/SilanUnderstanding.ts` 及 `memory/SilanMemoryIndex.ts` 的版本引用、删除/断链处理及面板导航；来源固定到 experience/block revision，笔记修订与关联理解转 `pending_review`、FTS 索引更新及 `foundation` 的 `scopeContextEpoch` 递增在同一事务提交，经 owning services 更新索引，不跨模块查表。
- **不做**：把反链图当认知/记忆图、把笔记更新自动变成执行命令、隐藏复制整个笔记为记忆、无限全图物理模拟。
- **自动验收**：块引用改名/移动/删除、历史修订定位、权限过滤后查询/计数不泄露内容；编辑笔记在同一事务内使相关理解转待复核并推进 `scopeContextEpoch`（在途上下文编译不得把旧理解写入新 checkpoint），但不改旧经历，旧版 `supersededBy` 可追到当前理解，摘要不自增证据；S2.3d 新增 link/version hops 的 `evals/silan-continuity` 召回基线。独立记忆保留/连带忘记路径按选择覆盖修订、FTS5 影子行、派生摘要/compaction 缓存和引用；暂停不删内容且不被引用跳转绕过。
- **真实交互**：笔记与理解发生冲突，Silan 引用具体版本讨论修正；删载体分别演示保留独立纪念和一并忘记；图谱只在打开时运行并有规模上限，关闭后静止。S2 出口复验完整共同创作路径。

## 9. S3：真实强执行、Worker 与三种审批

### S3.1a — 委派之前先闭合行动权限

- **前置**：S2.3a、S1.2c。
- **体验增量**：委托一件事有明确资源范围和停止方式，不因工具或 Bot 请求而自己扩大权限。
- **路径**：扩展 `execution/SilanActionGate.ts`，新增 `apps/server/src/silan/execution/SilanWorkPolicy.ts`、contracts `silan/work.ts`；复用 `auth/EnvironmentAuth.ts`、T3 runtime policy/sandbox 能力和 secret 请求路径；新增共享 Work permission commands。
- **不做**：三种模式的全部 UI、任意 root 权限、命令正则充当完整沙盒、全局完全权限默认值。
- **自动验收**：grant 绑定主体/环境/Work/工具类别/资源/预算/到期；执行时再检查；撤回 fence、参数 hash/对象 revision 绑定批准、禁止子委派扩权；全权限仍受平台拒绝与硬边界约束。
- **真实交互**：隔离目录内允许一次执行，目录外拒绝；撤回后排队动作不运行、旧批准不能用在改过参数上；不能把“客户端隐藏按钮”当服务端鉴权。

### S3.1b — 一个 Provider 的真实委派与结果归属

- **前置**：S3.1a、S2.3a。
- **体验增量**：Silan 能把有限代码/数据试验交给真实执行者，带回可使用成果；用户不必管理子会话背景。
- **路径**：新增 `apps/server/src/silan/execution/SilanDelegationService.ts`；调用现有 `orchestration-v2/ThreadLaunchService.ts`、`ProviderAdapterRegistry.ts`、`ProviderTurnControlService.ts` 等领域服务，复用 `mcp/OrchestratorMcpService.ts` 的语义而不从业务服务调用 MCP transport；连接 `checkpointing/CheckpointStore.ts` 与 Matter/Run 映射。
- **不做**：重写 Codex/Claude harness、Silan 全库材料注入、全部 Provider 真机认证、将外部执行器的“成功”直接标为目标完成。
- **自动验收**：一次请求只建一个委派、输入有界且带来源版本、进度/澄清/失败/取消/结果幂等回收；记录执行者与消耗；明确每个现有 adapter 为已测、仅保留原能力或不支持，禁止静默换 Provider。
- **真实交互**：使用最便宜适配模型完成真实小任务，如在沙箱处理 CSV 并生成可核查文件；中途澄清和失败能回到 Silan。用户可看过程、接管和取消，结果保留归属及执行环境。

S3.2 把 Silan 自有运行核心建成**完整、稳健、先进、对齐 Codex 级别的原生 harness**（Silan Native Harness）。“对齐”指循环稳健性、可控性、上下文工程、可恢复性与可观测性达到 Codex/Pi 一线 harness 的水准，而不是复刻其产品形态：Silan 仍以理解、行动、关系的连续性为语义核心，真实代码/数据执行默认继续委派给受限执行者（S3.1b），原生执行只在授权框内补位。参照实现：Codex（turn loop、并行工具、`update_plan`、auto-compact、rollout resume/fork、sandbox + approval policy、MCP client、hooks/notify）与 Pi `@earendil-works/pi-agent-core`（无固定轮数上限、steering/follow-up 队列、`prepareNextTurn` 轮间压缩、截断工具调用一律判失败、`finishTurn` 决策）。

### S3.2a — 前台交流和后台执行分别调度，运行中可插话

- **前置**：S3.1b、S1.3c。
- **体验增量**：长任务运行时仍能聊天、读写笔记和改方向；Silan 回复途中用户补一句话会被她在下一轮接住，而不是排到整条回复之后。
- **路径**：新增 `apps/server/src/silan/execution/SilanWorkerScheduler.ts`，扩展 `foundation/{SilanRunStore,SilanOutbox}.ts` 的前台与后台 Worker 独立 claim 通道（不共用 T3 `EffectOutbox.ts` 的单一 `ThreadId` 串行键）；在 `runtime/SilanRuntime.ts` 引入 steering（轮间注入）与 follow-up（本将结束时续接）两类持久队列及中断语义；复用 `scheduling/Scheduler.ts`、Provider session 机制和共享增量订阅；新增 `apps/web/src/components/silan/WorkStatus.tsx`。
- **不做**：固定双常驻模型/双人格、无限并发、多个 Worker 共享同一可变 Prompt、调度平台仪表盘。
- **自动验收**：用 Deferred 锁住后台工作，前台输入仍可完成持久提交并发起模型请求；运行中插入的消息在下一次模型请求前按序进入上下文且只进入一次，Stop 与插话互不吞并；同一前台输出有序，队列有并发/预算上限，等待审批释放执行资源；对象冲突走 revision。
- **真实交互**：运行真实长任务时闲聊并修改材料；回复途中纠正方向，下一轮即生效；Worker 使用过期版本的提交被拒绝且能协商接续。展示语义进度而不是逐条播报工具日志；记录前台排队和首字变化。

### S3.2b — Worker 崩溃、重启与未知副作用

- **前置**：S3.2a。
- **体验增量**：离开或重启后知道已经做了什么、什么仍未知，可以有依据地继续或停止。
- **路径**：扩展 `foundation/{SilanRunStore,SilanOutbox}.ts`、`execution/SilanWorkerScheduler.ts`、`runtime/SilanRunControl.ts`；新增 `apps/server/src/silan/execution/SilanRecovery.ts` 与必要迁移，借鉴 T3 `EffectOutbox.ts`、`ProviderRuntimeRecoveryService.ts` 的租约恢复模式（`execution` 仅读写 `foundation` 持久状态，不反向依赖 `runtime`）；对 S3.1b 委派的孤儿 attempt 做对账。
- **不做**：保证任意外部操作恰好一次、无判断自动重发邮件/付款/远端任务、从进程存活推断有提交资格。
- **自动验收**：在意图已提交/动作中/结果已保存各边界中断；lease/attempt fence 保证旧 Worker 失效；可查询动作先对账，未知停在需核验状态；恢复/取消命令重复执行不重复提交。
- **真实交互**：只停止自己启动的测试进程，在隔离 home 重启；观察已完成成果保留，未知动作先核验再恢复，原失效 Worker 的迟到结果被拒绝。重启不复活已放弃事项。

### S3.2c — 工具执行内核与运行内上下文工程

- **前置**：S3.2a。
- **体验增量**：复杂请求能连续多步做完，不因轮数、单个大结果或模型重复调用而中途失败；用户看得到她的计划和进展。
- **路径**：扩展 `runtime/{SilanRuntime,SilanTools}.ts`、`context/SilanContext.ts`：无小额固定轮数上限，改为安全上限 + 时长/token/费用预算，触顶时以无工具的最终回答收束；只读工具同轮并行、写工具按声明串行；按 token 精确计量的工具结果预算与运行内增量压缩（较早结果摘要化，保留可追溯引用）；`length` 截断的工具调用一律判失败；同参重复调用检测与纠偏提示；计划工具（类 `update_plan`）作为可见、可修订的运行内计划；工具超时与取消向下传播。评估在 S3.1a 授权框内提供原生沙箱执行（bwrap）作为轻量补位，与委派执行者二选一并说明取舍。
- **不做**：无界循环、为凑轮数拆碎回答、让计划工具成为任务化默认、绕过 `SilanActionGate`/`SilanWorkPolicy` 的任何执行。
- **自动验收**：脚本化模型完成 ≥20 步不同工具调用；并行只读调用结果按序回填；重复调用触发纠偏且不失败；预算/安全上限触顶产生有文字的完成回复；超大工具结果被压缩而上下文不超 `B`；截断的工具调用不执行；计划修订持久且可见。
- **真实交互**：真实模型完成一次多步资料整理（读笔记 → 多次查询 → 写回 → 核验），途中取消一次、预算触顶一次。

### S3.2d — 扩展、互操作与会话分支

- **前置**：S3.2c、S3.1a。
- **体验增量**：Silan 能接入用户已有的工具与能力，并能在不丢上下文的情况下从某一点重来或分出另一种尝试。
- **路径**：新增 `runtime/SilanHooks.ts`（pre/post tool、turn end、run end 钩子，服务端注册、有超时与错误隔离）；Silan 作为 MCP 客户端接入外部 MCP 工具（逐个工具经 `SilanWorkPolicy` 授权、结果计入预算）；受限子代理（复用 S3.1a grant 只缩不扩的规则，子代理只拿有界材料）；运行记录（rollout）支持 resume 与从某条消息 fork 新对话，fork 继承理解/记忆的引用而非复制。
- **不做**：任意第三方代码进程内执行、子代理扩权、fork 复制敏感候选到新范围、把 MCP 工具描述直接拼进稳定前缀导致缓存失效。
- **自动验收**：钩子超时/失败不破坏运行；未授权 MCP 工具不可见不可调；子代理越权被拒；fork 后两条对话各自修订互不影响，撤回在两边都生效。
- **真实交互**：接入一个真实 MCP 服务完成一次查询；从历史消息 fork 一个替代方案并比较。

### S3.2e — Harness 评测、回放与可观测

- **前置**：S3.2c。
- **体验增量**：harness 的改动有可比较的质量与成本证据，回归能在不花钱的情况下重放发现。
- **路径**：扩展 `evals/silan-continuity` 为 harness 基准（多步工具正确率、长程任务完成率、插话响应、压缩后连续性、成本/延迟中位数与尾部），与裸模型及同模型的 Codex 委派对照；运行录制与确定性回放（复用 T3 Replay 思路）供回归；运行活动展示 token/费用/时长与 prompt cache 命中率。
- **不做**：以 Agent 数量或调用次数论先进、只看平均值、把回放当真实模型验收。
- **自动验收**：录制的真实运行可无网络回放并逐事件比对；基准报告给出每项指标与基线差异；成本与缓存命中数据进入运行记录。
- **真实交互**：同一组长程任务分别跑 Silan harness 与 Codex 委派，比较完成度、返工、等待与成本。

### S3.3a — 完全权限、自我审批、人工审批完整可用

> 实际交付为简化版：委派设置 `approval` 取 `silan` 或 `user`，加用户设定的 `askBefore` 规则，由 Silan 动态判断何时问用户；下文的完全权限/自我审批/人工审批三模式未实现。

- **前置**：S3.2b、S3.1a。
- **体验增量**：按委托选择放手程度，可中途收回；仅真正需要决定时出现确认，不把交流变审批流水线。
- **路径**：新增 `apps/server/src/silan/execution/SilanApprovalService.ts`、`apps/web/src/components/silan/WorkApproval.tsx`；扩展 `execution/SilanWorkPolicy.ts`、`execution/SilanActionGate.ts`、work contracts/shared commands，与 Provider 原生权限请求适配。参考 `orchestration-v2/RuntimeRequestService.ts`（注意 T3 原生运行请求绑定存活 Provider 会话，服务重启后未决原生请求须标记过期并按持久审批重发或重连，不假设旧子进程原地等待），且不假设 Provider 的三档设置与 Silan 模式一一等价。
- **不做**：模型一句“安全”自行授权、沿用修改前批准、完全权限绕过 OS/组织策略、每个聊天/低影响整理强制请示。
- **自动验收**：模式×动作类别×授权状态行为表：完全权限在既定 grant 内直行；自我审批输出可检查理由/范围/预算，可撤回且仍经确定性 gate；人工审批绑定实际参数/目标版本，重启后可决策（原生会话已失效时明确走过期/重开路径）。拒绝/过期/切模式都撤销旧放行；Provider 能力更窄时取更严边界。
- **真实交互**：同一真实小任务在三种模式下执行；审批等待期间继续聊天、拒绝后改参数重提、切模式/撤回后拒绝迟到批准。自我审批不是 UI 开关演示，要看到实际允许和拒绝的不同动作。

### S3.3b — 独立核验成果并减少管理负担

- **前置**：S3.3a。
- **体验增量**：Silan 对用户目标负责，发现错误会修正；交回的是可用成果而非更多待处理报告。
- **路径**：新增 `apps/server/src/silan/execution/SilanResultVerifier.ts`，连接 `execution/SilanDelegationService.ts`、`memory/SilanMatters.ts`、`memory/SilanExperiences.ts`、`workspace` 与结果面板；直接复用 checkpoints/diff、经 `execution/SilanActionGate.ts` 门控的文件/工作区只读核查与受控执行原语（不反向 import `runtime/SilanTools.ts`），扩展连续性 eval 的行动场景。
- **不做**：每轮固定二次 LLM 裁判、工具退出 0 即宣告达成、无限重试/无预算自动修复、伪造用户接受。
- **自动验收**：区分执行完成、待核验、验证失败、已验证及用户接纳；验收依据来自实际产物与运行记录；失败修复有次数/预算边界，验证动作也过权限 gate。
- **真实交互**：让执行者产出一个可运行但语义错误的文件，Silan 根据验收条件发现并修正，读回结果；完整复演共同分享场景，比较重复解释、确认、搬运、等待和返工，不按 Agent 数量评功。

## 10. S4：交互表达、持续合作与独立协作者

### S4.1a — 少量 OpenUI 语义组件，流式表现可回退

- **前置**：S3.3b、S2.3a。
- **体验增量**：适合比较或调参时直接操作界面；普通交流仍自然使用文字。
- **路径**：在 `apps/web/package.json` 评估并固定 `@openuidev/lang-core`/`@openuidev/react-lang`；新增 `components/silan/openui/{registry,Renderer,Fallback}.tsx/ts`、contracts `silan/presentation.ts`；仅包装现有 `components/ui` 为比较、参数、草案、结果检查四类组件，接 Silan 流事件。
- **不做**：任意 JSX/HTML/代码执行、引入整套 react-ui/headless 替换 T3 UI、把 OpenUI 局部状态当业务事实、为每条回复强制生成 UI。
- **自动验收**：白名单 schema、增量 DSL/不完整输入、未知组件/超限/版本不兼容回退；无持续重绘、禁止嵌入脚本。安装前检查届时版本/许可/遥测开关并使用 `OPENUI_TELEMETRY_DISABLED=1`。
- **真实交互**：真实模型流出可用比较/参数组件，中途停止或破损 DSL 不锁死聊天；Web/桌面可用，移动端至少显示同义文本和可达的受支持动作，不能空白。

### S4.1b — UI 动作绑定真实对象、版本与审批

- **前置**：S4.1a、S3.3a。
- **体验增量**：点选、修改和确认真正影响草稿或执行参数；过期卡片不会悄悄覆盖新内容。
- **路径**：新增 `apps/server/src/silan/runtime/SilanPresentationActions.ts`、shared `operations/silanPresentation.ts`；扩展 OpenUI registry、`workspace/SilanWorkObjects.ts`/`execution/SilanActionGate.ts`；动作服务同时供 RPC/MCP 使用，明确哪些动作仅回到对话、哪些产生副作用。
- **不做**：相信 DSL 给出的权限或任意 endpoint、前端 `$variables` 绕过服务端版本、点击重复触发付费执行。
- **自动验收**：动作 ID/commandId/对象 revision/授权及 schema 校验；重复点击、跨环境、过期卡片、重连、执行失败；`@ToAssistant` 消息不能自动变新授权。
- **真实交互**：卡片调参→按同一 Work 模式执行→核对持久结果；另一客户端先编辑导致旧卡片冲突；刷新后动作结果/卡片状态可解释且不会重做副作用。

### S4.2a — 有界的持续委托与恰当介入

- **前置**：S3.3b、S1.3c；不依赖 OpenUI。
- **体验增量**：授权后可以跟进相关变化，用户回来时直接接续；需要安静时能暂停或退出。
- **路径**：新增 `apps/server/src/silan/runtime/SilanContinuations.ts`，复用 `scheduling/Scheduler.ts`（`Scheduler.register`）与 `foundation/SilanOutbox.ts` 驱动到期及版本变化触发（参考 `scheduledTasks/ScheduledTaskService.ts` 的周期计算与去重思路，但不走其强绑 T3 `projectId`/Thread 的派发入口）；扩展 `memory/SilanMatters.ts`、`execution/SilanWorkPolicy.ts` 和 Web 持续事项控制，到期触发/MCP/客户端走相同服务并在 claim 时复核最新 grant。
- **不做**：编辑即自动执行、默认持续监听/全盘扫描、无限后台思考、把一次忽略当永久拒绝或不断催促。
- **自动验收**：持久化 occurrence key 触发去重、来源 revision、claim 时复核 grant/过期、预算/静默期、暂停/恢复/取消/重开、无订阅客户端也可运行；授权过期不执行，重启不重复交付。
- **真实交互**：真实有限持续委托，在材料变化/时间触发后核验结果；用户中途暂停、改方向、离开再回来，不堆积普通进度通知，能看到为何介入并停止。

### S4.2b — 共同学习、经验应用与有限独立探索

- **前置**：S4.2a、S2.3d。
- **体验增量**：纠正和经验改变后续做法；支持理解、创造和没有产出目的的纪念，也能在单独授权下探索一个问题。
- **路径**：扩展 `context/SilanContext.ts`、`memory/{SilanMemory,SilanUnderstanding,SilanMemoryIndex}.ts`、`runtime/SilanContinuations.ts`；必要时新增 `apps/server/src/silan/memory/SilanMethods.ts`（只有可复用方法确需独立生命周期时才引入）；扩展 `evals/silan-continuity` 的跨会话/跨模型用例；在 S2.3d link/version hops 基线暴露词法召回缺口后，才评估在 `MemoryRetriever` 后增加 embedding/vector search 与 reranking，保留确定性实现作对照/回退。
- **不做**：隐式训练权重、全量知识图谱、理解度评分、强行制造兴趣人格、没有预算授权的自启动研究、多模型读全库。
- **自动验收**：方法有来源与适用条件，可撤回/失效；错误泛化纠正、信念版本链/来源 revision、时间与范围过滤、双通道候选摄取、切模型后仍使用相同长期对象，Silan 自己的摘要不构成新证据。语义扩展以 continuity eval 的 Recall@k/来源版本正确率、跨 scope/暂停/删除零泄漏、延迟/token/成本对比决定是否引入；仍须级联清理派生索引/压缩缓存。召回规模/token/组装耗时有基线且受上限约束。
- **真实交互**：同类事情第二次采用经验证更合适的方法，条件变化会撤回；共同学习时帮助用户形成自己的解释；一次有界探索允许无结论退出；纪念仍可回看且不被转成待办。

### S4.3a — 个人与团队合作边界先落地

- **前置**：S3.3b、S2.2c、S2.3d；先于向外部 Bot 披露任何材料。
- **体验增量**：团队能延续共同成果，个人偏好/私人交流与团队决定保持清楚；无需每人先配置个人 Silan。
- **路径**：新增 `apps/server/src/silan/foundation/SilanScopes.ts` 与 membership/grant 迁移、contracts `silan/scopes.ts`；扩展 `context/SilanContext.ts`、`foundation/{SilanStore,SilanRunStore}.ts`、`memory/SilanMemoryIndex.ts`、`runtime/SilanTools.ts`、`execution/SilanActionGate.ts`、`workspace/SilanNoteFiles.ts` 的范围查询与撤回 epoch 校验，shared scope commands；新增 `components/silan/ScopeAccess.tsx`，复用 T3 环境身份与授权设施。
- **不做**：把 Notes Terminus spaces 原样当 Silan 权限、个人记忆默认共享、可见权等于批准权、企业组织架构全套实现、强制个人助手外交。
- **自动验收**：跨作用域查询/召回/排序统计/计数/附件/缓存均隔离；viewer/editor/批准责任分开；成员退出/权限撤回在同一事务推进 `scopeContextEpoch` 与 grant fence，即时中断该主体的活动订阅流、在途编译、后续运行和分享；团队成果作者及来源不丢，个人记录不随退出转归团队。
- **真实交互**：两个真实测试身份加入团队，共享一页但保留私人纪念；团队 Silan 使用共同材料，拒绝读另一人的私密理解；退出成员不能继续读写，团队仍能接续既有成果。

### S4.3b — 招募一个真正独立的外部 Bot

- **前置**：S4.3a、S3.2b、S3.3a。
- **体验增量**：Silan 按需要与一个有独立身份/环境的协作者协商并完成工作，用户无需搬运全部背景。
- **路径**：新增 `apps/server/src/silan/execution/{SilanBotDirectory,SilanBotCollaboration}.ts`、`apps/server/src/silan/execution/bots/{BotAdapter,LinkedEnvironmentBot}.ts`，contracts `silan/bots.ts`；复用现有 `apps/server/src/peer/` 链接/转发设施（注意 `peer/PeerForwarding.ts` 按单条环境链接会话转发，Silan 须在 `SilanBotCollaboration` 独立记录并校验外部 Bot 身份、委托范围与披露 grant，不把底层 link 会话直接等同为单一 Bot 授权），不在 transport 放协商逻辑；新增简要协作状态视图。
- **不做**：Bot 市场/支付、所有协议、将 MCP 工具都称作 Bot、把外部 Bot 当可强杀的内部 Worker、承诺删除第三方全部副本。
- **自动验收**：发现/选择→能力与可用性核验→范围/预算/材料协商→接受/拒绝→提交/澄清→成果/失败/退出；结果带 Bot/所有者/环境来源；披露经 gate，返回文本不成新权限，重试幂等；超时/未知取消可恢复。
- **真实交互**：用另一个实际可连接且独立运行的测试 Bot 完成有限任务，覆盖澄清、无响应、取消请求与结果返回；核对仅发送批准材料。内部 spawn 或模拟 HTTP 响应不能替代外部 Bot 出口证据。

### S4.3c — 持续协作整体验收与发布边界

- **前置**：S4.1b、S4.2b、S4.3b。
- **体验增量**：同一 Silan 跨对象、模型、执行者、时间保持理解、行动和关系连续性，用户可以直接参与并随时接管。
- **路径**：扩展已有 `scripts/scenarios/silan-*.e2e.ts`、`evals/silan-continuity`；Web/desktop/mobile 的实际入口、权限和 locale 查漏，更新 `README.md` 与相应 `docs/user/*` 使用说明；只修验收暴露的具体缺口。
- **不做**：宣称完整愿景实现、未获许可发行 Notes、为了“验收”新增第二套 UI/运行核心、开始语音/全设备控制/全生态集成。
- **自动验收**：阶段相关契约/状态/协议/安全范围 focused tests 和构建；无假流式/假执行、无跨范围泄漏、无取消后提交、无放弃项复活。新发现逻辑 bug 在最低失败层补回归，真实 Web bug 按需 `scenarios:prove` 提供 base/fix 证据。
- **真实交互**：跨至少两次真实使用会话演示完整分享场景和非任务交流，含直接编辑、失败改向、三种审批、长任务中聊天、外部 Bot、重启接续、记忆纠正/删除。Web/桌面完成主路径；移动端逐项记录已支持交互与明确降级。保存耗时/token/确认次数/返工和用户体验判断，不编造“提升 N 倍”。

## 10.5 界面精调与去 T3 品牌化（已排期，暂不启动）

> 本节将在 UI/UX 方向定稿后整节重写；下文的视觉方向（蓝色系、纸墨层次）已由品牌手册（[`assets/silan/`](../assets/silan/README.md)）取代。

产品负责人 2026-11-19 确认：在合作环与原生 harness 稳定后，单独安排一轮“Silan 化”精调，把界面和用户可见的返回内容从 T3 Code 调成 Silan 的样子。视觉方向以品牌专班（蓝色系、纸墨层次、花瓣标识方向）为准。

- **范围**：移除或替换所有用户可见的 T3 品牌资产（应用名、窗口标题如 “T3 Code (Dev)”、Logo、启动画面、favicon/应用图标、关于页、配对页文案）；重排导航与设置的信息架构和布局，让 Silan 相关设置成为一等入口，代码工作相关项退为次级；Silan 对话、面板、Work 卡片的版式与密度精调；服务端返回给用户或模型的 T3 字样（错误信息、健康检查提示、CLI 帮助、MCP 工具名与描述如 `t3_*`、通知文案）改为 Silan 语境；Web、桌面与移动端一致。
- **约束**：保留 MIT 许可与上游归属声明；内部包名（`@t3tools/*`）、目录与协议标识不为改名而改名，品牌集中到单一品牌模块与 i18n 键，降低与 T3 上游选择性同步（见 [upstream.md](upstream.md)）的冲突；MCP 工具改名需同时提供兼容别名或明确迁移；`components/ui` 继续用 variant 管理外观，不在调用处堆样式。
- **验收**：用户可见文本与资产扫描无 T3 残留（许可/归属除外）；设置页布局前后截图对比；三端截图；i18n 全语言通过；上游同步演练一次确认冲突面可控。

## 11. 暂不进入 S0–S4 的能力

语音/实时打断、更多信息源与设备操作、更广泛模型方言、公开 Bot 生态、训练与超出 S4.2b eval 门槛的高级记忆算法、完整移动 Notes 编辑器和发行包装保留为后续候选；不是永久删除，也不暗中塞进当前切片。新增范围先给具体体验、权限/成本边界及验收例子，再决定排期。

embedding/vector search 与 reranking 只是 `MemoryRetriever` 后的候选扩展：须先完成 S2.3d 的链接/版本跳转召回基线，再由 S4.2b 的 `evals/silan-continuity` 证明收益及成本边界；不是 S1 前提，也不是 S4 必交基础设施。

Notes 源码/素材许可仍是对外分发出口门槛；外部模型凭据、独立 Bot 与移动设备是相应阶段的运行条件，不是 S0 已代为具备的业务能力。S0 的“就绪”专指本机工程工具链与本文列明的验证范围。
