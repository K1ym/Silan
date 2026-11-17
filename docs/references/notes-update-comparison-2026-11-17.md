# Notes 新旧源码比较

日期：2026-11-17（Asia/Shanghai）

## 结论

**比较结论：新版更值得作为Alice UI基线。2026-11-17用户随后明确要求删除旧版，旧目录现已删除，仅保留新版。** 新版是在原有视觉与编辑架构上补能力、完善交互，不是换了一套UI系统；焦点/模态/键盘、长文目录、块引用和阅读状态分离尤其值得继承。

本报告的旧版源码引用是比较时的历史证据坐标；旧目录删除后不再能打开。统计与分析结论保留，新版链接仍有效。

这不是对新版稳定性的运行验收，也不构成自动切换Alice技术路线或开工授权。

## 1. 比较对象与保护措施

- 旧版：原 notes 目录，比较时有178个源码文件；后按用户明确要求删除。
- 新版：[notes-upstream-2026-11-17](<../../vendor/notes-upstream-2026-11-17/>)，本轮从关联远端草稿 @kyo-aspera-k1y2/notes 独立克隆，188个源码文件。
- 比较的是当前账号关联的草稿，不等于查验了Terminus官方原始模板的最新发布版。
- 未pull覆盖旧版。下载前后核对旧目录180个文件（含同步元数据），**0个变化**。
- 未安装依赖、未运行构建/应用/开发服务、未修改两份源码；仅额外执行了内存SQLite中的迁移fixture验证。

## 2. 精确差异统计

排除两份各自的同步元数据，按实际落盘文件SHA-256比较：

| 项目 | 数量 |
|---|---:|
| 旧版源码 | 178 |
| 新版源码 | 188 |
| 新增 | 10 |
| 修改 | 63 |
| 删除 | 0 |
| 保持相同 | 115 |

前次CLI报告74项远端/本地差异，其中包含远端manifest与克隆后本地manifest的差异。本次两份实际克隆的[旧manifest](<notes/terminus.json>)与[新manifest](<../../vendor/notes-upstream-2026-11-17/terminus.json>)一致，且两份同步记录的该文件draft/local哈希对相同。因此按两份快照实物统计为73项变化，不将该manifest项误计为本轮源码更新。

新增文件：

- [迁移SQL](<../../vendor/notes-upstream-2026-11-17/migrations/20261116182446_pages_forget_the_link_mark.sql>)与[迁移fixture](<../../vendor/notes-upstream-2026-11-17/tests/migrations/20261116182446_pages_forget_the_link_mark.json>)。
- [layer](<../../vendor/notes-upstream-2026-11-17/src/components/layer.ts>)。
- [file-pictures](<../../vendor/notes-upstream-2026-11-17/src/features/editor/file-pictures.ts>)。
- [folds](<../../vendor/notes-upstream-2026-11-17/src/features/editor/folds.ts>)。
- [GalleryBlock](<../../vendor/notes-upstream-2026-11-17/src/features/editor/GalleryBlock.tsx>)。
- [PageContents](<../../vendor/notes-upstream-2026-11-17/src/features/editor/PageContents.tsx>)。
- [useCaretListbox](<../../vendor/notes-upstream-2026-11-17/src/hooks/useCaretListbox.ts>)。
- [useReturnFocus](<../../vendor/notes-upstream-2026-11-17/src/hooks/useReturnFocus.ts>)。
- [useRovingFocus](<../../vendor/notes-upstream-2026-11-17/src/hooks/useRovingFocus.ts>)。

## 3. 编辑与内容能力

### 3.1 文档/组新增Gallery布局，不是数据库Gallery第一次出现

旧版数据库已经支持table/board/list/gallery/calendar，见[旧schema](<notes/schema.ts#L49-L51>)。这次新增的是文档或组把现有段落投影成卡片网格，不另造一份卡片内容，切回列表仍保留原段落。

卡片根据内容呈现图片、文件、网页、页面或文字；图片/视频可连续浏览，普通文件下载。文字卡片不是直接在卡片中编辑，子项也不会逐条展开，不能把这种显示差异误判为丢数据。

证据：[Gallery内容与边界](<../../vendor/notes-upstream-2026-11-17/src/features/editor/GalleryBlock.tsx#L14-L38>)、[内容识别](<../../vendor/notes-upstream-2026-11-17/src/features/editor/GalleryBlock.tsx#L44-L89>)、[schema布局字段](<../../vendor/notes-upstream-2026-11-17/schema.ts#L180-L188>)。

Alice价值：资料集合、附件与研究成果的可选展示。应按产品需要保留，不为追求完整Notes功能把它强制列为首版入口。

### 3.2 长文新增右侧标题目录

实际渲染的H1/H2/H3生成目录，至少两个标题才显示；可定位章节、指示当前阅读位置，尊重系统减少动效设置。窄容器隐藏目录，不能假定侧览或每个屏幕始终显示。

证据：[PageContents](<../../vendor/notes-upstream-2026-11-17/src/features/editor/PageContents.tsx#L9-L20>)、[定位与渲染](<../../vendor/notes-upstream-2026-11-17/src/features/editor/PageContents.tsx#L80-L108>)。

Alice价值：较高且边界相对清楚，适合长笔记、研究和生成文稿；需适配滚动容器、标题ID及CSS。

### 3.3 新增成员个人列表折叠

列表子项折叠作为阅读状态，存于成员自己的folds集合，不属于正文修订；只读读者也可以折叠。不能与既有group共享folded字段混淆。记录不可用时退回窗口内存状态。

证据：[folds状态与读写](<../../vendor/notes-upstream-2026-11-17/src/features/editor/folds.ts#L4-L44>)、[独立集合](<../../vendor/notes-upstream-2026-11-17/schema.ts#L426-L434>)。

Alice价值：高。“阅读方式”和“内容修改”分开值得继承；但源码直接使用Terminus集合，不能原样视为无平台依赖组件。

### 3.4 PDF首页、视频帧封面与媒体浏览

新增pdfjs-dist依赖。PDF懒加载PDF.js及worker，只渲染首页作缩略图；视频抽取帧作封面。图片编码优先WebP，失败回JPEG，最长边960px。原文件仍单独保存；解码失败可退回文件图标。

**这不是完整PDF阅读器、PDF正文提取/OCR或PDF编辑器。** Gallery媒体浏览器播放视频、浏览图片，普通PDF文件的首页封面不等于完整PDF内嵌阅读。

证据：[新依赖](<../../vendor/notes-upstream-2026-11-17/package.json#L14-L20>)、[封面生成](<../../vendor/notes-upstream-2026-11-17/src/features/editor/file-pictures.ts#L7-L26>)、[PDF路径](<../../vendor/notes-upstream-2026-11-17/src/features/editor/file-pictures.ts#L74-L98>)、[原文件/封面上传](<../../vendor/notes-upstream-2026-11-17/src/features/editor/file-store.ts#L339-L354>)、[视频查看器](<../../vendor/notes-upstream-2026-11-17/src/features/editor/MediaBlocks.tsx#L134-L149>)。

### 3.5 组/块引用、块级反链

双括号查询新增group候选，链接携带block_id；普通段落不是直接候选，粘贴块链接仍可指向段落。引用标签随目标变化，块找不到时回退页面名；块级与页面级反链分开。

证据：[候选与边界](<../../vendor/notes-upstream-2026-11-17/src/features/editor/mentions.ts#L9-L18>)、[块链接标签](<../../vendor/notes-upstream-2026-11-17/src/features/editor/mentions.ts#L64-L70>)、[group搜索](<../../vendor/notes-upstream-2026-11-17/src/features/editor/mentions.ts#L155-L201>)、[正文搜索接口](<../../vendor/notes-upstream-2026-11-17/src/platform/workspace-document.ts#L515-L524>)。

Alice价值：很高，便于精确引用笔记中的材料；但它只是链接/反链基础，不能当成Alice记忆、知识图谱或上下文授权已经完成。

### 3.6 列表键盘事务与中文输入

Enter、Backspace、Tab开始区分展开子项、可见阅读顺序和空行子树；例如在有展开子项的列表中拆行，不再始终只插一个兄弟节点。缩进到折叠项下时先展开。

中文输入增加原生beforeinput路径，在有选区时让反引号、中点和全角反引号切换代码格式。这不是全场景中点都转代码；需要非空选区等条件。

证据：[列表拆行事务](<../../vendor/notes-upstream-2026-11-17/src/features/editor/editor-commands.ts#L183-L250>)、[Tab处理](<../../vendor/notes-upstream-2026-11-17/src/features/editor/useBlockKeys.tsx#L287-L298>)、[beforeinput](<../../vendor/notes-upstream-2026-11-17/src/features/editor/InlineEditor.tsx#L54-L77>)、[格式条件](<../../vendor/notes-upstream-2026-11-17/src/features/editor/useBlockKeys.tsx#L482-L494>)。

Alice价值：编辑手感相关，但必须配合事务与撤销回归，不适合零散复制按键handler。

## 4. 公共UI与视觉系统

### 4.1 模态/浮层升级为配套机制

Modal由普通div改为原生dialog.showModal。新layer让Popover/Tooltip进入所属dialog，Toast跟随最顶层dialog，避免只靠body portal与z-index。不能只复制dialog而丢掉portal配套。

证据：[新Modal](<../../vendor/notes-upstream-2026-11-17/src/components/Modal.tsx#L32-L78>)、[layer](<../../vendor/notes-upstream-2026-11-17/src/components/layer.ts#L8-L38>)、[新Popover](<../../vendor/notes-upstream-2026-11-17/src/components/Popover.tsx#L61-L92>)。

### 4.2 焦点、输入候选与工具栏分开处理

普通菜单使用aria-activedescendant；文字候选列表保持输入光标；真正roving focus用于toolbar/tab等控件。新增关闭后回焦链，外部点击已经转移焦点时不强抢回来。

Menu的Tab从旧版“执行当前项”改为在Popover环境中请求关闭；Enter才执行。Sidebar与SidePeek补inert、可聚焦的键盘分隔条；左右键16px调整，Home/End到边界。

证据：[菜单键盘变化](<../../vendor/notes-upstream-2026-11-17/src/components/Menu.tsx#L53-L88>)、[焦点恢复](<../../vendor/notes-upstream-2026-11-17/src/hooks/useReturnFocus.ts#L14-L67>)、[roving focus](<../../vendor/notes-upstream-2026-11-17/src/hooks/useRovingFocus.ts#L31-L63>)、[键盘splitter](<../../vendor/notes-upstream-2026-11-17/src/core/keyboard.ts#L12-L32>)。

### 4.3 不是视觉系统重写，也没有变成shadcn项目

保留暖黑、纸白、灰侧栏、蓝色强调色和自定义CSS；增加控件对比度、主题匹配、安全区、标题排版变量及新功能布局。仍使用Terminus字体变量；Sidebar也沿用平台字体适配。

证据：[新视觉基础](<../../vendor/notes-upstream-2026-11-17/src/styles/index.css#L47-L83>)、[依赖列表](<../../vendor/notes-upstream-2026-11-17/package.json#L14-L29>)。

Alice价值：应优先吸收交互基础，不为这些更新重新选择设计系统。

## 5. 数据、平台与Agent接口变化

- 新增group/page layout与成员folds集合，见[新schema](<../../vendor/notes-upstream-2026-11-17/schema.ts#L353-L358>)、[folds集合](<../../vendor/notes-upstream-2026-11-17/schema.ts#L426-L434>)。
- 删除页面列表用的pages.linked标记，并移除旧版维护该标记的额外写入/重查逻辑；不是删除真实页面链接或全部反链。[旧维护逻辑](<notes/src/platform/workspace-document.ts#L488-L530>)、[迁移](<../../vendor/notes-upstream-2026-11-17/migrations/20261116182446_pages_forget_the_link_mark.sql#L1-L7>)。
- web服务引用由@terminus/web@0.0.1改为@terminus/web-access@0.0.1；cards服务未因此变成自托管能力。[旧服务](<notes/schema.ts#L423-L428>)、[新服务](<../../vendor/notes-upstream-2026-11-17/schema.ts#L435-L441>)。
- 页面/组布局通过Agent window操作暴露，例如updatePage可处理layout；这不是新增Alice/Hermes runtime。[操作实现](<../../vendor/notes-upstream-2026-11-17/src/app/commands.ts#L275-L294>)。
- 仍依赖本地生成的Terminus SDK、terminus dev、平台存储/身份/字体。独立改造成本没有因升级自动消失。[配置](<../../vendor/notes-upstream-2026-11-17/package.json#L7-L19>)。

## 6. 风险与验证边界

以下是静态检查发现或待验证风险，**不是已复现bug**：

1. native beforeinput effect只绑定初次DOM，依赖数组为空；块类型改变会使div/h1等Tag变化。若组件实例保留而DOM被替换，监听可能不重新绑定，需实际回归。[监听](<../../vendor/notes-upstream-2026-11-17/src/features/editor/InlineEditor.tsx#L64-L77>)、[动态Tag](<../../vendor/notes-upstream-2026-11-17/src/features/editor/InlineEditor.tsx#L113-L117>)、[Tag定义](<../../vendor/notes-upstream-2026-11-17/src/features/editor/block-registry.tsx#L46-L64>)。
2. folds打开/写入失败静默，首次打开失败未见重试；不能宣称每次折叠都已可靠同步。[folds](<../../vendor/notes-upstream-2026-11-17/src/features/editor/folds.ts#L23-L44>)。
3. PDF读取完整Blob并解析首页，没有显式超时；大文件/复杂文件可能增加内存和上传等待，尚未测量。预览与原文件上传并行，但完成路径仍等待预览。[PDF](<../../vendor/notes-upstream-2026-11-17/src/features/editor/file-pictures.ts#L74-L98>)、[上传](<../../vendor/notes-upstream-2026-11-17/src/features/editor/file-store.ts#L339-L354>)。
4. 原生dialog与嵌套Escape/焦点组合要在目标浏览器/WebView测试；Tooltip尚未建立完整trigger aria-describedby链，不能笼统声称无障碍已完成。
5. 列表事务改动较多，需要覆盖嵌套todo、折叠父项、空行带子项、divider前后、撤销重做以及中文IME。

已做的唯一运行测试：把新增迁移与其fixture放入隔离SQLite内存库，1个场景/2个页面的结果与预期相同；重复执行结果不变（幂等）。没有访问任何应用数据库。该测试不证明Terminus完整迁移流程或应用构建成功。

未做：依赖安装、typecheck/build、完整单元/E2E、浏览器截图/视觉验收、实际输入法/读屏/跨设备/性能验证。

## 7. 对Alice的建议

- 优先继承：模态/portal/焦点配套、键盘与输入法处理、长文目录、阅读状态与内容分离、精确引用基础。
- 按需求接入：Gallery、PDF/视频封面、媒体浏览；不要因此把首版变成完整资料管理器。
- 必须独立适配：Terminus数据/文件/身份/字体、folds存储、平台web服务以及Agent window注册。
- 不把Notes的折叠、反链、搜索或页面布局当作Alice记忆与认知模型；这些仍是UI/内容能力。
- 后续按用户要求已删除旧目录，仅保留新版快照；仍不应混拷其他旧版本文件。未来实施时成组迁移相关依赖，再做运行回归。

**比较与报告之后，已按用户要求删除旧版源码。新版源码未修改，未改动Alice架构决定，也未恢复开发目标。**
