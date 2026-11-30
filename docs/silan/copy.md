# Silan 文案：术语、界面文案、空状态、失败与快捷键（2026-11-25 现行版）

## 1. 基本规则

规则来自品牌手册第 10 章，并对齐前端 `gt-react`（源码写英文原文、语言包配中文）的双语工作流：

- **界面只写事实句**，不出现“我建议”“你应该”“智能赋能”一类套话。
- **人称严格分开**：她自己说话用“我”，称用户“你”；界面控件、小标题和说明提到她时用“她”（英文用 `Silan` 或 `she / her`）。
- **每条失败与暂停都要写清卡在哪，紧跟能解决问题的动作**。不写“出错了，请稍后重试”这种空话。
- **标点与排版**：中文界面不用感叹号；省略号统一用 `…`（英文用 `…`）；不滥用装饰性全大写英文标牌（如 `STEP 01`、`MIND`）。

---

## 2. 核心术语表（中英对照）

| 中文                                                   | English                                                                 | 说明                                                                                             |
| ------------------------------------------------------ | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 暂且这么叫你                                           | For now, that's your name                                               | 标语；全称「Silan 暂且这么叫你」                                                                 |
| 空间 / 开个空间 / 挂载                                 | Space / Start a space / Mounts                                          | W-07 新概念（取代前端对用户的「项目」说法，T3 项目退到底层作挂载）                               |
| 空间状态：在做 / 暂停 / 做完 / 放下                    | Space status: Active / Paused / Done / Set aside                        | 空间页四态切换                                                                                   |
| Silan 记得的进展：到哪了 / 卡在哪 / 下一步             | Silan's notes on progress: Where it stands / What's stuck / Next        | 空间页进展块（用户可随时「补充或纠正」）                                                         |
| 其他话题                                               | Other topics                                                            | 侧栏里不属于任何空间的闲聊与临时话题                                                             |
| 话题 / 新话题                                          | Topic / New topic                                                       | 和她的一段对话（T3 的编码线程仍叫线程 Thread）                                                   |
| 此刻                                                   | Now                                                                     | 侧栏里随状态变化的那一块                                                                         |
| 要我的                                                 | Needs you                                                               | 头部第一个按钮和对应的页面                                                                       |
| 她记得                                                 | What she remembers                                                      | 她的页面；图标按钮提示文字用 `Remembers`                                                         |
| 关于你 / 你说过的 / 她看出来的                         | About you / You said / She noticed                                      | 跨话题记忆与会过期的推断                                                                         |
| 全局 / 按空间筛选 / 换空间…                            | Global / Filter by space / Move to space…                               | 「她记得」记忆与理解的归属范围（全局或指定空间）                                                 |
| 纠正 / 保存纠正 / 暂停 / 已暂停 · 暂不生效 / 恢复使用  | Correct / Save correction / Pause / Paused · inactive / Resume          | 「她记得」条目原地纠正与可逆暂停（含对话来源浮卡里的「暂停这条」）                               |
| 等你看 / 别再猜这类 / 不让她猜的                       | For you to check / Stop guessing this / Off limits                      | 敏感候选推断与类别阻断                                                                           |
| 她写给你的样子                                         | How she writes for you                                                  | 回复、文档、周报、代码说明的默认写法                                                             |
| 你让她记下的                                           | Kept for you                                                            | 纪念与见证                                                                                       |
| 长期的事 / 她留的线索 / 还没定                         | Ongoing / Leads / Still open                                            | 仅保留在「她记得」分页对应跨话题进展与线索（底层契约 `SilanMatter`；顶层产品容器统一为「空间」） |
| 替你定的                                               | Decided for you                                                         | 她自动代批的记录                                                                                 |
| 自主程度：多问我 / 照常 / 少问我                       | Autonomy: Ask me more / Usual / Ask me less                             |                                                                                                  |
| 做完的                                                 | Done                                                                    | 她页面上的分页                                                                                   |
| 一件事                                                 | A task                                                                  | `SilanWork`                                                                                      |
| 负责 / 帮忙 / 审查                                     | Lead / Helping / Reviewing                                              | 单件事或群里的分工（`SilanBotThreadRole`）                                                       |
| 空间负责 / 成员（独立 worktree）/ 审查（强制只读）     | Space lead / Member (isolated worktree) / Reviewer                      | 空间成员资格（底层契约 `SilanBotProjectRole`）                                                   |
| 你与 Silan 可派 / 空间负责也可派                       | You and Silan / Space lead too                                          | 派活权限（`SilanBotAssignAuthority`）                                                            |
| 来帮忙的 / 常驻 Bot                                    | Helping out / Permanent bot                                             | 临时搭档段与常驻身份（`SilanBotTenancy`）                                                        |
| 你创建的 / Silan 生成                                  | Created by you / Drafted by Silan                                       | Bot 来源胶囊（`SilanBotSource`）                                                                 |
| 让 Silan 生成 Bot… / 自己创建 Bot…                     | Ask Silan to draft a bot… / Create a bot…                               | 双主路创建入口（已去掉跨人外部邀请链接）                                                         |
| 留下                                                   | Keep                                                                    | 把临时来帮忙的 Bot 转为常驻                                                                      |
| 拉群 / 这个群                                          | Start a group / This group                                              | 群创建入口与右侧群管理栏                                                                         |
| 执行者                                                 | Runner                                                                  | Codex、Claude Code、Cursor、OpenCode 等驱动实例                                                  |
| 手上的事 / 它的本事 / 空间与权限                       | Active tasks / Skills & notes / Spaces & access                         | Bot 页的三个功能分页（第一个分页为 `对话` `Chat`）                                               |
| 用到了                                                 | Used                                                                    | 回复内记忆/笔记引用的统称                                                                        |
| 这个话题 / 话题列表 / 右栏                             | This topic / Topics / Side panel                                        | 对话顶栏右上角三枚图标按钮                                                                       |
| 在右栏看改动 / 放大进线程 / 回到对话                   | View diff in panel / Expand to thread / Back to chat                    | 对话流与编码线程页之间的往返动作                                                                 |
| 现场                                                   | Workspace                                                               | 分支、改动、提交（Git 现场）                                                                     |
| 用量                                                   | Usage                                                                   |                                                                                                  |
| 撤回 / 已经做了，撤不回                                | Undo / Already done                                                     |                                                                                                  |
| 委派与外部工具 / 等第一句话                            | Delegation & external tools / Wait for first words                      | 设置页名称与首个输出超时（秒）                                                                   |
| 闲着 / 在想 / 在做 / 等你确认 / 做完了 / 没做成 / 暂停 | Idle / Thinking / Working / Needs your OK / Done / Didn't work / Paused | 全站统一状态词                                                                                   |

---

## 3. 已确认原型界面文案（中英对照）

### 3.1 第一次打开（Onboarding v6，`ui-onboard.html`）

| 位置               | 中文                                                                                                                        | English                                                                                                                           |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| 封面动作与语言     | 中文 / EN · 开始 · 连到你的其他电脑 · 不登录也能在这台电脑直接用                                                            | 中文 / EN · Get started · Connect your other computers · Works locally without signing in                                         |
| 书脊汇总标题       | 她的模型 · 其他电脑（可选）· 语言 · 密钥和对话只留在你这台电脑上，不登录也能完整使用，进去后随时能在设置里改。 · ← 返回封面 | Her model · Other computers (optional) · Language · Keys and chats stay on this computer. Change anytime in Settings. · ← Back    |
| 配置页主标题       | 准备她的模型 · 挑一家常用接口拉取模型并设好默认；如果暂时没密钥，也可以先逛逛，稍后再配。                                   | Set up her model · Pick a provider to fetch models and choose a default — or browse first and configure later.                    |
| 模型拉取与默认     | 拉取模型列表 · 测试连通 · 已连通 · {t}s · 在 {n} 个模型里筛选… · 全部导入 · 默认模型 / 设为默认 · + 手填模型名              | Fetch models · Test connection · Connected · {t}s · Filter {n} models… · Import all · Default / Set as default · + Enter manually |
| 可选跨设备与工具   | 连到你的其他电脑（可选）· 登录或配对… / 写代码和跑任务的工具（可选）· 展开 6 个工具                                         | Connect your other computers (optional) · Sign in or pair… / Coding & task tools (optional) · Show 6 tools                        |
| 未配模型不卡死双路 | 先逛逛（或稍后再配） · 去配置模型 · 进入对话                                                                                | Browse first (or Configure later) · Set up model · Enter chat                                                                     |
| 未配模型承接条     | 还没配置模型，她暂时没法回复（你可以先输入保存想法、建空间或写笔记）。· 去配置                                              | No model set up yet — she can't reply until one is added (you can still draft ideas, start spaces, or write notes). · Set up      |
| 首屏侧栏空提示     | 还没有空间。聊到需要持续推进的事，我可以随时替你开一个。 · 还没有别的 Bot，需要时让我拟一个就行。                           | No spaces yet. Whenever something ongoing comes up, I can start one for you. · No other bots yet.                                 |
| 首屏三条起手式     | 帮我理一件正在做的事 · 记下我的习惯 · 拟一个帮手 Bot                                                                        | Sort out something I'm working on · Remember my habits · Draft a helper bot                                                       |

### 3.2 对话流、输入栏与右侧栏（`ui-shell-nested.html`、`ui-composer-pill.html`、`ui-right-panel-nested.html`、`ui-thinking-motion.html`、`ui-w28-entity-click.html`）

| 位置                   | 中文                                                                                                                                                                                                                  | English                                                                                                                                                                                                                                                                     |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 顶栏话题菜单           | 改名 · 置顶 / 取消置顶 · 移入空间… / 换空间… / 移出空间 · 拉人进来… · 归档 · 删除                                                                                                                                     | Rename · Pin / Unpin · Move to space… / Change space… / Remove from space · Add to group… · Archive · Delete                                                                                                                                                                |
| 常态输入框占位         | 跟她说点什么…（展开态可继续敲 @ 引用人或笔记，或 / 调快捷动作）                                                                                                                                                       | Say something… (type @ to mention or / for actions when expanded)                                                                                                                                                                                                           |
| 回复中插话（Steer）    | 她在回复中，发出去会顺着听进去 · 停下                                                                                                                                                                                 | She's replying — send to steer · Stop                                                                                                                                                                                                                                       |
| `@` 浮层选单           | 引用对象 · ↑↓ 选择 · ⏎ 插入                                                                                                                                                                                           | Mention · ↑↓ Navigate · ⏎ Insert                                                                                                                                                                                                                                            |
| 上翻新消息浮条         | ↓ {n} 件等你确认 · {m} 条新进展                                                                                                                                                                                       | ↓ {n} waiting on you · {m} new updates                                                                                                                                                                                                                                      |
| 引用来源浮卡           | 你 {date} 说的话 · 来自《{topic}》 · 去「她记得」 · 这次不用 · 暂停这条                                                                                                                                               | What you said on {date} · From "{topic}" · Open in Remembers · Don't use this time · Pause this                                                                                                                                                                             |
| 等你确认卡动作         | 看看这 {n} 个文件 / 看看文件对比 · 不要 Esc · 允许 ⏎                                                                                                                                                                  | Inspect {n} files / View diff · Deny Esc · Allow ⏎                                                                                                                                                                                                                          |
| 没做成恢复卡动作       | 看日志 · 换 {runner} 重试 · 去重新登录 ↗                                                                                                                                                                              | View log · Retry with {runner} · Sign in again ↗                                                                                                                                                                                                                            |
| 右栏一件事子页         | 过程 · {n} 步 / 改动 · {n} 个文件 / 终端输出                                                                                                                                                                          | Steps · {n} / Changes · {n} files / Terminal                                                                                                                                                                                                                                |
| 右栏底部直聊占位       | 直接对{bot}补充一句（在当前 worktree 继续改）…                                                                                                                                                                        | Tell {bot} directly (continues in this worktree)…                                                                                                                                                                                                                           |
| 「这个话题」分组       | 所属空间与挂载现场（换空间 / 移出空间 / 移入空间…）· 她的理解（修改）· 用到的记忆与笔记（这次不用 / 右栏打开）· 参与的 Bot · 本话题用量                                                                               | Space & mounts (Change space / Remove from space / Move to space…) · Her understanding (Edit) · Memories & notes used (Don't use this time / Open in panel) · Bots · Topic usage                                                                                            |
| 「话题列表」抽屉       | 搜标题或聊过的话… · 置顶 · 最近                                                                                                                                                                                       | Search titles or messages… · Pinned · Recent                                                                                                                                                                                                                                |
| 空状态问候与承接台     | 下午好，先从哪件聊起？ / 帮我理一件正在做的事 · 记下我的习惯 · 拟一个帮手 Bot / 接着上次（顶栏无所属空间时左上留净，不放目录胶囊）                                                                                    | Good afternoon — where shall we start? / Sort out something I'm working on · Remember my habits · Draft a helper bot / Pick up from (clean top-left when unfiled; no folder pill)                                                                                           |
| 侧栏「此刻」空闲态     | 此刻 · 自主：照常 / 眼下没有急事 · {n} 个空间在推进（离开对话页时：此刻 · 正在聊的话题 / 回到和她的对话）                                                                                                             | Now · Autonomy: Usual / Nothing urgent · {n} active space(s) (When away: Now · Current topic / Back to chat with her)                                                                                                                                                       |
| 空间侧栏与空状态       | 空间 · + 开个空间 · 还没有空间 · 其他话题（去掉「还没有添加目录」）                                                                                                                                                   | Spaces · + Start a space · No spaces yet · Other topics                                                                                                                                                                                                                     |
| 「开个空间？」提案     | 开个空间？ · 收入当前话题 / 收入关联笔记 / 挂载仓库或目录（可先留空） · 先不用 Esc / 改一下再开… / 开这个空间 ⏎                                                                                                       | Start a space? · Move this topic in / Include linked note / Mount repo or folder (optional) · Not now Esc / Edit first… / Start space ⏎                                                                                                                                     |
| 挂载流程与委派追问     | 挂载仓库或目录 · 从已有目录选 / 添加本机目录或克隆仓库 · 同时挂在「{space}」 · 移出挂载只解绑，不删磁盘文件                                                                                                           | Mount repo or folder · Choose existing folder / Add local folder or clone repo · Also in "{space}" · Unmounting keeps files on disk                                                                                                                                         |
| 思考与工具披露栏       | 在想… · 正在回复 · 想了 {t} 秒 · 查了记忆 / 读了文件 / 读了笔记 / 调了工具 / 派了核查 / 拟了 Bot 草案 / 搜了记录（胶囊点击：在笔记页打开 ↗ · 定位 L{n} · 放大进线程 ↗ · 收起）                                        | Thinking… · Replying · Thought for {t}s · Checked memory / Read file / Read note / Called tool / Dispatched check / Drafted bot / Searched records (Peek actions: Open in Notes ↗ · Line {n} · Expand to thread ↗ · Collapse)                                               |
| 输入栏模型与思考档     | 她的对话模型 · 本话题后续 / 仅这一条（胶囊轻标：仅此条）· 去设置增删模型列表… / 思考深度：跟随默认 ·（仅列当前模型支持档位；不支持则隐藏）                                                                            | Her chat model · For this topic / Just this message (pill badge: Once) · Manage models in Settings… / Thinking effort: Follow default · (model-supported levels only; hidden if unsupported)                                                                                |
| 输入栏图片与附件       | 添加图片或文档 · 上传中 {p}% · 网络中断，上传失败 · 重试 · 超过单文件 {max} 上限 · 移除 · 可分页读 · 等待上传完成或移出异常附件后可发送 / {model} 不支持看图，发出时将忽略这 {n} 张图片 · 换 {visionModel} · 移除图片 | Attach image or document · Uploading {p}% · Upload failed · Retry · Over {max} limit · Remove · Readable by page · Wait for upload or remove failed files to send / {model} doesn't support images — {n} image(s) will be skipped · Switch to {visionModel} · Remove images |
| 窄屏抽屉与盖层（W-16） | 展开侧栏 · 收起侧栏 · 返回对话 · {n} 个 Bot · {m} 个等你                                                                                                                                                              | Open sidebar · Close sidebar · Back to chat · {n} bots · {m} waiting                                                                                                                                                                                                        |

### 3.3 Bot 页与双路创建（`ui-bot-nested.html`、`ui-inbox-nested.html`）

| 位置                 | 中文                                                                                             | English                                                                                                    |
| -------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| 侧栏 `+` 菜单        | 让 Silan 生成 Bot… · 自己创建 Bot… · 拉群… · 新建分类                                            | Ask Silan to draft a bot… · Create a bot… · Start a group… · New category                                  |
| Silan 生成提案卡动作 | 生成并启用 · 打开细改… · 不用                                                                    | Create and enable · Edit details… · Dismiss                                                                |
| 自建面板顶部帮填条   | 写一句想让它管什么，让 Silan 帮你填好下面各项初稿 · 让 Silan 帮填 ↗                              | Describe what it should handle and let Silan fill in a draft · Draft with Silan ↗                          |
| 自建面板字段与动作   | 换一组拼装 ↻ · 一句话专长 · 默认 Provider 与模型 · 加入哪些空间及权限边界 · 创建 Bot             | Shuffle portrait ↻ · One-line specialty · Default provider & model · Space access · Create bot             |
| 临时转常驻弹窗       | 把「{name}」留成常驻 · 她从这次任务总结出的专长 · 放进哪个分类 · 暂不留 · 留下                   | Keep "{name}" permanently · Specialty noticed from this task · Category · Not now · Keep                   |
| Bot 页首与菜单       | 汇报给 Silan · 已加入空间 · + 加入空间 · 派一件事 · 拉进群 · 暂停接活 / 恢复接活 / 重命名 / 移除 | Reports to Silan · Spaces · + Join space · Assign a task · Add to group · Pause / Resume / Rename / Remove |
| Bot 一对一对话提示   | 你在这里直接跟它说的话，Silan 也看得到；碰到敏感操作或越界请求，仍会先过委派规则。               | Silan can see messages here too. Sensitive or out-of-bounds actions still go through delegation rules.     |
| 本事笔记作者标注     | 嵌在这里的一页真笔记 · 在笔记页打开 ↗ · {bot} {date} 自己补的 · Silan {date} 加的                | Backed by a live note · Open in Notes ↗ · Added by {bot} on {date} · Added by Silan on {date}              |

### 3.4 群聊页与群的管理（`ui-group-nested.html`）

| 位置             | 中文                                                                                                                                                                                                    | English                                                                                                                                                                                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 拉群弹窗         | 拉个群 · 群名（留空则由她按目标起名）· 这次要一起解决什么 · 所属空间（可选） · 谁负责 · 拉谁进来 · + 再选一个 Bot · 拉群开始                                                                            | Start a group · Group name (optional — she'll name it from the goal) · What are they solving together? · Space (optional) · Lead · Members · + Add bot · Start group                                                                             |
| 群输入框占位     | 在群里说，或输入 @ 单点某个人…                                                                                                                                                                          | Message the group, or @ to address someone…                                                                                                                                                                                                      |
| 右侧「这个群」栏 | 群名与目标 · 所属空间（换空间 / 移出空间 / 移入空间…）· 唯一负责（只有负责的能派活与合入）· 移交负责… · 成员与分工 · + 拉人进来 · 归档收尾 · 解散群                                                     | Name & goal · Space (Change space / Remove from space / Move to space…) · Single lead (only the lead assigns and merges) · Transfer lead… · Members & roles · + Add bot · Archive group · Dissolve group                                         |
| 侧栏群右键菜单   | 群管理… · 拉人进来… · 重命名 · 停下群内正在跑的事 · 归档收尾 · 解散群                                                                                                                                   | Manage group… · Add bot… · Rename · Stop running tasks · Archive group · Dissolve group                                                                                                                                                          |
| 运行中解散保护   | 解散「{title}」？ / {bot} 在这个群里还有 {n} 件事正在跑，解散会先停下它。群里的历史对话和已经写出的分支改动都会保留，不会丢代码；如果事情已经做完，可以用「归档收尾」。 / 改为归档收尾 · 停下任务并解散 | Dissolve "{title}"? / {bot} still has {n} active task(s) here, which will be stopped first. Conversation history and branch commits stay intact. If the work is finished, archive the group instead. / Archive instead · Stop tasks and dissolve |

### 3.5 笔记侧栏与正文（`ui-notes-nested.html`）

| 位置             | 中文                                                                                                       | English                                                                                                                  |
| ---------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| 侧栏搜索与筛选   | 搜索或写标题新建… · + 新建《{query}》 · 空间筛选：全部 / {space} / 其他（随手笔记）                        | Search or type a title to create… · + Create "{query}" · Space filter: All / {space} / Other (loose notes)               |
| 侧栏行菜单与拖拽 | 重命名 · 新建子页 · 置顶 · 移入空间… · 归档 · 删除 · 放作子页                                              | Rename · New subpage · Pin · Move to space… · Archive · Delete · Drop as subpage                                         |
| 侧栏底栏与回收站 | 归档 · 最近删除 · 恢复 · 彻底删除 · 已选 {n} 篇                                                            | Archive · Recently deleted · Restore · Delete permanently · {n} selected                                                 |
| 正文顶栏审阅条   | Silan 改了 {n} 段 · 下一处 ↓ · 全部留下 · 她在写 · 停下 · 跟她聊这篇                                       | Silan edited {n} sections · Next ↓ · Keep all · She's writing · Stop · Discuss with her                                  |
| 赭线段落悬停卡   | Silan 写的 · {time} · 来自话题《{topic}》。你改过这一段后赭线会自动消失。 · 留下消线 · 撤回这段 · 回原话题 | Written by Silan · {time} · From "{topic}". Editing this section clears the marker. · Keep · Revert section · Open topic |
| 划词浮条与变形卡 | 问 Silan · 精简改写 · 改语气 · 转待办 / 替换 ⏎ · 再改改 · 撤回 Esc                                         | Ask Silan · Tighten · Adjust tone · Turn into to-do / Replace ⏎ · Refine · Discard Esc                                   |
| 正文空白行占位   | 输入 / 插入块，或直接打字…                                                                                 | Type / to insert, or start writing…                                                                                      |

### 3.6 统一设置整页与模型拉取导入（`ui-settings-nested.html`，W-03 / W-19 / W-27）

| 分组 / 区域                  | 中文                                                                                                                                                               | English                                                                                                                                                                                                                    |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 导航第 1 组：她与搭档        | 她的模型 · 编码 Provider（{n} 可更新）· 委派与外部工具 · 用量                                                                                                      | Her & companions: Her model · Coding providers ({n} updates) · Delegation & external tools · Usage                                                                                                                         |
| 导航第 2 组：界面与交互      | 外观与显示 · 对话、语音与通知 · 快捷键                                                                                                                             | Interface & interaction: Appearance & display · Chat, voice & notifications · Shortcuts                                                                                                                                    |
| 导航第 3 组：工作区与开发    | 空间、Git 与分支 · 浏览器与测试设备                                                                                                                                | Workspace & dev: Spaces, Git & branches · Browser & test devices                                                                                                                                                           |
| 导航第 4 组：机器与系统      | 机器、远程与密钥 · 系统、归档与实验（底栏：关于 Silan · v{version}）                                                                                               | Machines & system: Machines, remote & secrets · System, archive & labs (Footer: About Silan · v{version})                                                                                                                  |
| Silan API 模型拉取与导入     | 拉取模型列表 · 已拉取 {n} 个模型 · 筛选模型… · 已选 {m} / {n} · 全部导入 · 清空 · 默认模型 / 设成默认 · 导入所选 {m} 个模型 · + 手填模型名 · + 再接入一家 API 来源 | Fetch models · Fetched {n} models · Filter models… · {m} / {n} selected · Import all · Clear · Default / Set as default · Import {m} selected · + Enter model ID manually · + Add another API source                       |
| 标题与提交说明跟随           | 标题与提交说明：跟随她的模型                                                                                                                                       | Titles & commit messages: Follow her model                                                                                                                                                                                 |
| 顶栏与空间作用域条           | 回到对话 · 搜索设置… · 机器：{name} · 全部空间的默认值 · {n} 项单独覆盖 · 恢复默认                                                                                 | Back to chat · Search settings… · Machine: {name} · Default for all spaces · {n} overridden · Reset to default                                                                                                             |
| 委派与红线规则               | 谁来批日常操作（她来定 / 都问我）· 允许她调度的 Provider · 碰到这些事先问我（往外发东西 / 花钱或调用外部计费服务 / 动工作区以外的文件）· 单次上限与自动刹车        | Who approves routine actions (Silan decides / Ask me every time) · Allowed providers · Always ask first (Send externally / Spend money or call billed services / Touch files outside workspace) · Task limits & auto-holds |
| 数字拖拽提示（`ScrubField`） | 支持左右拖拽或 ↑↓ 微调（按住 ⇧ ×10）                                                                                                                               | Drag horizontally or press ↑↓ to adjust (hold ⇧ for ×10)                                                                                                                                                                   |
| MCP 权限与状态               | 只读 / 读写 / 不用 · 可用 / 连不上 · 展开权限 · 重启                                                                                                               | Read only / Read & write / Disabled · Available / Disconnected · Permissions · Restart                                                                                                                                     |
| 近 7 天用量                  | 近 7 天估算 · 总 Token · 缓存命中率 · 横向滑移柱体查看单日明细                                                                                                     | 7-day estimate · Total tokens · Cache hit rate · Scrub bars to inspect daily breakdown                                                                                                                                     |

### 3.7 登录与多设备连接（Silan Connect，`ui-connect.html`）

禁词规则：界面面向普通用户，**严禁出现「环境」「客户端」「后端」「中继」「回环」**；统一改用「电脑 / 设备 / 本机 / 账号 / 安全连接 / 配对链接 / 配对码 / 自有域名」。登录方式仅支持邮箱验证码、GitHub、Google（不开 Passkey）。

| 位置             | 中文                                                                                                                                                                                            | English                                                                                                                                                                                                                                |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 引导连接弹窗标题 | 连到你的其他电脑 · 不登录也能直接在这台电脑上用；登录只是为了跨设备自动找到彼此。                                                                                                               | Connect your other computers · Works locally without signing in — signing in just lets your devices find each other automatically.                                                                                                     |
| 主路径登录区     | 登录，自动连上你的其他电脑 · 同一账号下的电脑打开 Silan 后会自动出现，不用输地址和配对码。 · 发送验证码 · 验证码已发至邮箱 · {s} 秒后可重发 · 用 GitHub 登录 · 用 Google 登录                   | Sign in to connect your other computers · Computers signed into the same account show up automatically — no addresses or pairing codes. · Send code · Code sent · Resend in {s}s · Continue with GitHub · Continue with Google         |
| 隐私事实说明     | 对话、笔记与代码仍留在各自电脑上，仅通过端到端加密通道直连。                                                                                                                                    | Chats, notes, and files stay on each computer over an end-to-end encrypted link.                                                                                                                                                       |
| 折叠进阶连接区   | 其他连接方式（配对链接 / 配对码 / 自有域名） · 粘贴配对链接，或输入电脑地址 · 6 位配对码 · 连接这台电脑                                                                                         | Other ways to connect (pairing link, code, or custom domain) · Paste a pairing link or enter computer address · 6-digit pairing code · Connect this computer                                                                           |
| 侧栏机器菜单     | 这台电脑 · 未登录 · 仅本机 / 你的设备 · 本机 · 当前 · 在线 · 离线 · {time}前 · 连接其他设备… · 管理设备与账号…                                                                                  | This computer · Local only / Your devices · This computer · Online · Offline · {time} ago · Connect another device… · Manage devices & account…                                                                                        |
| 设置左下角账号栏 | 登录（跨设备使用） / 本机在线 · {n} 台设备                                                                                                                                                      | Sign in (use across devices) / Online · {n} devices                                                                                                                                                                                    |
| 设置远程与账号页 | 机器、远程与账号 · 允许你的其他设备连到这台 {name} · 复制配对链接 · 通过账号自动发现 · 你已手动移除，不再自动加入 · 重新添加                                                                    | Devices, remote access & account · Allow your other devices to reach this {name} · Copy pairing link · Found via your account · Removed — won't re-add automatically · Add back                                                        |
| 一步式准备三态   | 正在准备安全连接组件… · 首次连接需要自动准备本机安全通道组件，只需这一次 · 放到后台 / 安全连接已就绪 · 这台 {name} 已在线 / 安全连接组件没准备好 · 稍后再试 · 重试                              | Preparing secure connection… · One-time setup on this computer · Hide in background / Secure connection ready · This {name} is online / Couldn't set up secure connection · Later · Retry                                              |
| 新设备上线轻提示 | 发现新设备：{name} · 同一账号的这台电脑刚刚上线，已加入你的设备列表。 · 知道了 · 切过去看看                                                                                                     | New device online: {name} · Signed into the same account and added to your devices. · Got it · Switch to it                                                                                                                            |
| 手动移除确认卡   | 移除「{name}」？ · 移出后，它不会再出现在这台电脑的设备列表里，即使同一账号重新上线也不会自动加回来。这不会删掉那台电脑上的任何数据，日后想连回可在设置里点「重新添加」。 · 取消 · 移除这台设备 | Remove "{name}"? · It will stay hidden on this computer and won't be added back automatically even when it comes online again. Nothing on that computer is deleted — you can add it back anytime in Settings. · Cancel · Remove device |
| 报错 · 登录服务  | 连不上登录服务 · 当前网络暂时访问不到 Silan 账号服务。你可以继续在这台电脑本机使用，或改用配对码手动连接。 · 改用配对码 · 重试                                                                  | Can't reach sign-in service · Silan's account service is unreachable right now. Local use still works normally, or you can pair manually. · Use pairing code · Retry                                                                   |
| 报错 · 连接建立  | 安全连接未能建立 · 这台电脑暂时无法被其他设备远程访问，可能是防火墙或网络限制导致；本机使用一切正常。 · 排查说明 · 重新连接                                                                     | Couldn't establish secure connection · Other devices can't reach this computer right now (likely blocked by a firewall or network). Local use is unaffected. · Troubleshooting · Reconnect                                             |
| 报错 · 设备离线  | 设备已离线 · 连不上「{name}」，上次在线在 {time}。请确认那台电脑已开机并打开 Silan。 · 切回本机 · 现在重连                                                                                      | Device offline · Can't reach "{name}". Last seen {time}. Make sure it's awake with Silan open. · Back to this computer · Reconnect now                                                                                                 |

### 3.8 命令面板（`⌘K`，`ui-palette.html`）

| 位置             | 中文                                                                                | English                                                                                                   |
| ---------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| 顶栏搜索占位     | 搜空间、话题、笔记、Bot、设置项，或直接执行动作…                                    | Search spaces, topics, notes, bots, settings, or run an action…                                           |
| 范围筛选胶囊     | 全部 · 空间 · 话题 · 笔记 · Bot · 设置                                              | All · Spaces · Topics · Notes · Bots · Settings                                                           |
| 空间高频动作     | 开个空间… · 把当前话题移入空间… · 移入「{space}」 · + 用「{query}」开个新空间并移入 | Start a space… · Move current topic to a space… · Move to "{space}" · + Start "{query}" and move topic in |
| 移入空间二级顶栏 | ← 移入空间 · 把《{topic}》移入哪个空间？                                            | ← Move to space · Which space should "{topic}" move into?                                                 |
| 右栏打开提示     | ↵ 打开 · ⌘↵ 在右栏打开 · Esc 关闭                                                   | ↵ Open · ⌘↵ Open in side panel · Esc Close                                                                |

---

## 4. 全站空状态文案（对齐 `assets/silan/empty/manifest.json`）

| 插画 ID        | 中文                                                         | English                                                                                  | 附带动作                           |
| -------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------- | ---------------------------------- |
| `inbox-clear`  | 眼下没有要你拿主意的事。                                     | Nothing waiting on you right now.                                                        | 回到对话 · 去「她记得」            |
| `no-bots`      | 还没有别的 Bot。你可以让 Silan 按任务现拟一个，或者自己建。  | No bots yet. Ask Silan to draft one for a job, or create one yourself.                   | 让 Silan 生成 Bot… · 自己创建 Bot… |
| `no-notes`     | 还没有笔记。在左边写个标题就能新建，聊完的事也能让她记进来。 | No notes yet. Type a title on the left to start one, or ask her to file notes from chat. | 新建笔记                           |
| `no-memories`  | 我们刚认识，我还没记下什么。                                 | We just met — I haven't written anything down yet.                                       | 三条可直接说的起手式例子           |
| `offline`      | 连不上 {machine}，上次同步在 {time}。                        | Can't reach {machine}. Last synced {time}.                                               | 现在重连（`Reconnect now`）        |
| `search-empty` | 没找到和「{query}」有关的记录。                              | Nothing matched "{query}".                                                               | 清空搜索（笔记与她记得里提供新建） |

---

## 5. 她回话没成功（`run.failure`）

格式与对话流双层恢复小卡一致：上层写标题加具体原因，下层动作栏给一步恢复动作。

| failure          | 标题（中文 / English）                       | 原因（中文 / English）                                                                                                          | 动作（中文 / English）                          | 能重试吗                           |
| ---------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | ---------------------------------- |
| modelTimeout     | 模型思考超时 / Model timed out               | 等了 {n} 秒还没开口。可以在设置里把“等第一句话”调长 / No response after {n}s. You can raise "Wait for first words" in Settings. | 重试 · 去设置 / Retry · Open Settings           | 能                                 |
| rateLimited      | 模型额度或限流 / Rate limit or quota reached | 模型那边限流，或者账户余额、额度不够了。不是网络问题 / Rate-limited or out of quota on the provider side — not a network issue. | 稍后重试 · 查看账户 / Retry later · Check quota | 能，但只能你手动点                 |
| modelUnavailable | 模型用不了 / Model unavailable               | 设置里选的模型 {model} 现在不可用 / Selected model {model} is currently unavailable.                                            | 重试 · 换一个模型 / Retry · Switch model        | 能                                 |
| modelFailed      | 模型出错了 / Model error                     | 模型返回了错误：{message} / Provider returned an error: {message}                                                               | 重试 / Retry                                    | 能                                 |
| invalidResponse  | 模型的回复读不懂 / Unreadable model response | 回复的格式不对，已经丢掉 / Response format was malformed and discarded.                                                         | 重试 / Retry                                    | 能                                 |
| budgetExceeded   | 这次用到了上限 / Reached run limit           | 到了{时间/token/花费/工具次数/上下文}的上限，做到一半停下了 / Stopped halfway after hitting the {limit} limit.                  | 接着做 · 调上限 / Continue · Adjust limits      | 不能直接重试，“接着做”会开一轮新的 |
| accessChanged    | 权限在回话时变了 / Access changed mid-reply  | 她回话时你改了权限或者设置，这一轮停下了 / Permissions or settings changed while she was replying, so this turn stopped.        | 按新的再来 / Run again with new settings        | 不能                               |
| （interrupted）  | 停下了 / Stopped                             | 你点了停下，或者连接断了 / Stopped by you or interrupted by a disconnect.                                                       | 继续 / Continue                                 | 走原来的“继续”逻辑                 |

`budgetExceeded` 里的上限这样写：

| 类型       | 中文                | English         |
| ---------- | ------------------- | --------------- |
| wallClock  | 时间（约 {n} 分钟） | time (~{n} min) |
| tokens     | token               | token           |
| cost       | 花费                | cost            |
| toolRounds | 工具次数            | tool-call       |
| context    | 上下文              | context window  |

---

## 6. 一件事为什么在等你（`Work pendingReasons`）与 Bot 自动刹车（`SilanBotHoldReason`）

### 6.1 `Work pendingReasons`（写在「等你确认」卡与「替你定的」依据里）

| reason             | 中文                               | English                                          |
| ------------------ | ---------------------------------- | ------------------------------------------------ |
| approvalMode       | 你设了“都问我”                     | You set routine approvals to "Ask me every time" |
| userRequested      | 你说过这件要先问你                 | You asked to approve this one first              |
| askBefore          | 碰到了“先问我”的规则：{rule}       | Matched your "Always ask first" rule: {rule}     |
| attemptsExceeded   | 已经试了 {n} 次，到上限了          | Reached the retry limit ({n} attempts)           |
| minutesExceeded    | 做了 {n} 分钟，到上限了            | Reached the time limit ({n} min)                 |
| concurrencyLimit   | 同时在做的已经有 {n} 件，排着队    | {n} tasks already running — queued               |
| noEnabledExecutors | 没有能用的执行者，去设置里打开一个 | No enabled providers — enable one in Settings    |
| mcpWrite（旧记录） | 要用工具写东西                     | Needs write access on an external tool           |

越界证据（`boundary`）：结果停在“等她验”，等你确认卡里写 `它可能动了工作区外面的文件：{path}`（`It may have touched files outside the workspace: {path}`），动作是 `看看`（`Inspect`）。

### 6.2 `SilanBotHoldReason`（Bot 自动刹车暂停原因与恢复动作）

| reason                | 状态签（中文 / English）                  | 原因说明（中文 / English）                                                                                   | 动作（中文 / English）                          |
| --------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| `manual`              | 已手动暂停 / Paused                       | 你暂停了它的接活 / You paused new assignments for this bot.                                                  | 恢复接活 / Resume                               |
| `consecutiveFailures` | 连续失败已暂停 / Paused after failures    | 连续 {n} 次没做成，已自动挂起免得空烧额度 / Paused automatically after {n} consecutive failures.             | 看最后一次报错 · 恢复接活 / View error · Resume |
| `budgetExceeded`      | 到单日上限已暂停 / Paused at daily limit  | 今天已跑满上限，明天自动恢复 / Reached today's run or spend limit; resumes tomorrow.                         | 调高上限 · 立即恢复 / Raise limit · Resume now  |
| `boundaryViolation`   | 越界尝试已挂起 / Paused on boundary check | 尝试改动空间角色允许范围外的文件或动作：{detail} / Tried to act outside its space access boundary: {detail}. | 检查权限 · 恢复接活 / Review access · Resume    |

---

## 7. 快捷键（在 T3 原有基础上新增）

已经对照 `packages/shared/src/keybindings.ts` 查过冲突。T3 已占用：`⌘N`（新线程）、`⌘⇧M`（模型选择）、`⌘⇧E`（思考深度）、`⌘⌥B`（右栏）、`⌘⏎`（输入框另一种发送）。

| 键                                  | 中文说明                                              | English                            | 备注                                                           |
| ----------------------------------- | ----------------------------------------------------- | ---------------------------------- | -------------------------------------------------------------- |
| ⌘K                                  | 命令面板（搜空间、话题、笔记、Bot、设置项与空间动作） | Command palette                    | 扩展原有面板                                                   |
| ⌘⏎（在命令面板里）                  | 在右栏打开，不离开当前对话                            | Open in side panel                 | 只在命令面板打开时生效                                         |
| ⌘N（在她的页面里）                  | 新话题                                                | New topic                          | 用 `when` 区分：在她的页面里是新话题，在工作台里仍是 T3 新线程 |
| ⌘⌥E                                 | 回到她（沿用 `silan.open`）                           | Go to Silan                        | 沿用                                                           |
| ⌘⇧I                                 | 要我的                                                | Needs you                          | 空闲，无冲突                                                   |
| ⌘⌥M                                 | 她记得                                                | What she remembers                 | 空闲；`⌘⇧M` 已被模型选择占用                                   |
| ⌘.                                  | 停下她这一轮                                          | Stop current reply                 | 空闲                                                           |
| Enter / Esc（焦点在等你确认卡上时） | 允许 / 不要                                           | Allow / Deny                       | 不用 `⌘⏎`，避免和输入框发送冲突                                |
| ⌘B / ⌘⌥B                            | 收起侧栏 / 开关右栏                                   | Toggle sidebar / Toggle side panel | 原有                                                           |

---

## 8. 细项待定（实现时先按上表默认值走，不阻塞开发）

1. 英文里“执行者”在单独概念处用 `Runner`（设置与引导页直呼 `Provider` 已随引导页 v6 定稿）。
2. “她记得”的英文长标题用 `What she remembers`、短提示用 `Remembers`。
3. 新增快捷键 `⌘⇧I`（要我的）、`⌘⌥M`（她记得）、`⌘.`（停下），以及在她的页面里 `⌘N` 为新话题。
