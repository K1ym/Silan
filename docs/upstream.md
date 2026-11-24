# T3 上游基线与同步

Silan 基于 T3 Code 源码发展，保留上游历史，不以维持 T3 原有产品形态为目标。

## 初始基线

- 仓库：`https://github.com/pingdotgg/t3code.git`
- 分支：`main`
- 提交：`ecb295516fb1a7a606e31778b14bf2c58dd4cc41`
- 引入日期：2026-11-17（UTC）
- 本地标记：`t3-baseline-2026-11-17`
- 许可证：根目录 `LICENSE`，保留 T3 Tools Inc. 的 MIT 版权及许可声明。
- 原版 README 快照：[upstream-t3-readme.md](upstream-t3-readme.md)。其中相对链接仍按原根目录语境理解。

`origin` 指向私有独立仓库 `K1ym/Alice`，`upstream` 指向 T3。
GitHub 不支持把公开仓库的正式 Fork 设为私有，因此这里不是平台 Fork，但保留共同 Git 祖先以支持比较和合并。
不要镜像推送所有本地引用；只推送 Silan 分支及明确需要的标记。

## 选择性跟进

1. `git fetch upstream`，比较变更；不要直接在 Silan 主线执行 `git pull upstream main`。
2. 为每次更新建立独立分支，检查目标变更及其协议、依赖、迁移和客户端影响。
3. 独立修复可以 cherry-pick；有依赖的变更引入必要提交组；差异过大的能力在 Silan 中适配实现。
4. 执行相关能力测试与 Silan 回归后合入，适配提交正文记录上游来源和差异。
5. 阶段性评估整体合并是否比逐项移植划算，不承诺无冲突升级。
6. Silan 1 发布前暂停合并上游（2026-11-24 起），只看不合；遇到安全修复或严重 bug，单独评估后再 cherry-pick，发布后再定节奏。

模型与 Agent 兼容、传输、取消、Diff、Preview、远程能力和安全修复值得关注；
导航、项目与会话语义、Silan 自研核心则按产品需要判断，不自动跟随。
避免无收益的全仓重命名、搬目录与格式化，降低后续差异噪声。

## 初始化边界

本次保留全仓基线，尚未裁剪应用或 SDK；S0 安装与验证结果见下方记录。
上游声明的工具链是 Node `26.13.1` 与 pnpm `12.14.0`，后续按实际基线验证，不擅自改版本规避错误。
新仓库 GitHub Actions 已关闭；上游发布、部署与外部服务配置必须经审查后再启用。
不导入当前运行中的 T3 私人数据库、凭证或会话。

## 迁移与表边界

- 上游迁移只登记在 `apps/server/src/persistence/Migrations.ts`，沿用上游 id，记录到 `effect_sql_migrations`；Silan 迁移只登记在同目录的 `silanMigrations.ts`，记录到独立的 `silan_migrations` 台账，编号从 118 起。两条轨道不共享高水位，上游新加 99 及以上的 id 不再与 Silan 冲突。改名前构建把 Silan 行记在 `effect_sql_migrations` 的数据库不迁移、不兼容，开发数据库直接重建。
- Silan 迁移只允许 `CREATE`/`ALTER`/`INDEX`/`REFERENCES`/`INSERT`/`UPDATE`/`DELETE`/`DROP` 作用于 `silan_*` 表，不得读写 T3 表。
- `apps/server/src/silan/` 的运行时代码不直接以 SQL 读写 T3 表；需要 T3 数据时经由 T3 服务层访问。
- 每次合并上游时，人工核查新增功能里只读 `effect_sql_migrations` 的代码（备份、回滚、防降级、维护工具等），把相应处理同步扩展到 `silan_migrations`。

## 前端改动边界

上游迭代很快，合并成本主要取决于 Silan 改了多少上游已有文件。Silan 自有代码集中在新文件和新目录时，与上游的重叠很少；前端最容易破坏这一点，因为改界面往往就是直接改 T3 组件。

2026-11-23 起，零件库 `apps/web/src/components/ui/` 归我们（见 [UI/UX 方向](silan/uiux-direction.md) 第 2 节）：只换主题不够，Tailwind 4 把阴影、圆角和动效编译成固定值，主题变量换不掉，所以零件的外观直接在零件文件里按[《Silan 零件规范》](silan/parts-spec.md)重做。其余 T3 文件照旧按最小差异的原则改。

- 产品名走 [`apps/web/src/branding.ts`](../apps/web/src/branding.ts) 与 i18n 键，不在组件里全仓替换字面量。
- 颜色只从 `assets/silan/color/` 取：`silan-theme.json` 是 Web 和桌面端的默认主题，经 T3 原有的主题路径生效；主题角色里没有的颜色（苔绿、品牌钴蓝等）用 `tokens.css` 的色阶，由 `apps/web/src/silan/` 映射成 Silan 语义变量。零件、外壳和 T3 组件里都不写死颜色。移动端和 `packages/shared` 的主题不动。
- `components/ui/` 的规则：
  - 对外接口（导出名、variant、size、props、`data-slot`）与 T3 保持一致，只改外观；需要新的外观时加 variant，不在调用处用 className 改样式。
  - 合并上游时，双方都改过的零件文件以我们为准，由 `.gitattributes` 的 `merge=silan-ours` 完成。这是自定义驱动，要配合本地 git 配置才生效。每个要合并上游的克隆都配一次，同一克隆下的 worktree 共用这份配置：

    ```sh
    git config merge.silan-ours.name "Silan owns components/ui"
    git config merge.silan-ours.driver true
    ```

  - 没配的时候，git 会退回普通的三方合并，而且不报错：上游不重叠的改动被自动并进我们的零件，只有重叠处才冲突。所以每次合并上游之前，先确认驱动已经生效：

    ```sh
    git check-attr merge -- apps/web/src/components/ui/button.tsx   # 应输出 merge: silan-ours
    git config --get merge.silan-ours.driver                         # 应输出 true
    ```

  - 驱动管不到的几种情况：
    - 只有上游改了、我们没改的零件文件，照常合入；
    - 上游新加的零件文件，照常进来；
    - 上游删掉我们改过的文件，会报修改/删除冲突，人工处理。
  - 驱动生效时，上游对这些文件的改动会在合并时整份丢弃。所以每次合并上游以后，要逐个提交读一遍上游在这个目录里的改动，并分类处理：
    - 交互和可访问性修复，移植过来；
    - 新的 variant、props、零件，按零件规范实现；
    - 纯样式改动，忽略。

    下面三条命令里的 `<旧>`、`<新>` 是上次和这次合入的上游提交：

    ```sh
    # 上游在零件目录里的全部改动，按提交读
    git log -p <旧>..<新> -- apps/web/src/components/ui
    # 新增、删除、改名的零件文件（A/D/R）
    git diff --name-status --diff-filter=ADR <旧> <新> -- apps/web/src/components/ui
    # 导出名、variant、size、props 的变化
    git diff <旧> <新> -- apps/web/src/components/ui | rg '^[-+].*(export |variants?:|size:|Props\b|interface |type )'
    ```

  - 上游在调用处用到我们这里没有的 variant、size 或 props 时，`vp run --filter @t3tools/web typecheck` 会报错。上游新增的零件文件不会报错，要靠上面的 `--diff-filter=ADR` 和 theme:shots 截图来发现。
  - 验证：受影响包的 typecheck、`components/ui` 旁的浏览器测试、`vp run theme:shots` 深浅两套的前后对比。只有没有先例的新零件需要用户看截图拍板。
- 图标与启动画面替换资产文件或单一引用，不逐处改用法。
- Silan 特有界面（外壳、对话面、她的页面）放在新文件和新目录（如 `components/silan/`、`apps/web/src/silan/`、Silan 自己的路由），用 `components/ui` 搭，不在 T3 组件里加 Silan 分支。T3 的线程、diff、终端、设置不重写，零件换了它们就跟着换装；外观和版式可以按 Silan 改，功能不能坏。
- 布局确需改动 T3 组件时，只开最小接缝（插槽、参数、`components/ui` 的 variant），Silan 内容放在接缝之外；能通用的改进优先回馈上游，消除这份差异。
- 前端合入请求列出改动触及的上游已有文件，`components/ui/` 单独列一组；其余文件数量明显增加时先说明理由。与最近一次合入的上游提交比较（先 `git fetch upstream`），合并上游后数字依然只反映 Silan 自己的改动：

  ```sh
  git diff --name-only --diff-filter=M "$(git merge-base HEAD upstream/main)" HEAD -- apps packages
  ```

- 合并上游后，用真实组件截图对比主要界面，确认 Silan 外观没有被上游改动带偏。

## Terminus Notes 上游快照同步规范

- `vendor/notes-upstream-2026-11-17/` 及后续 `vendor/notes-upstream*` 仅保存原版纯净快照，不在其中直接做业务魔改；既有快照的导入清理范围见 [讨论主线](direction.md#103-levagentzip-项目内容盘点与衔接要点)。
- 接入 Silan 时，在计划新增的 `packages/notes` 本地副本保持 `src/core/*`、`src/model/*`、`src/features/*`、`src/components/*`、`src/hooks/*` 结构 1:1 对应，逐组迁入。替换 `src/platform/*` 为 Silan 适配层，同时处理根 `schema.ts` 常量/类型、`folds.ts` 集合直连及窗口命令耦合；实际边界见 [Roadmap 源码纠偏](roadmap.md#2-源码核查后的必要纠偏)。Silan 的业务接入在快照之外进行。
- 后续更新按三步吸收：
  1. 更新 vendor 快照，对比新旧快照差异，保留旧版作为合并基准。
  2. 以旧快照、本地接入版本、新快照三方合并 `src/{core,features,model}`，同步检查 `src/{components,hooks}` 的关联变化。
  3. 补齐本地 `platform` 适配层，运行迁移与类型测试后再接入主线。

## S0 本地工程基线（2026-11-17）

本轮完成 [Roadmap S0.1–S0.3](roadmap.md#6-s0环境与工程事实本轮) 的环境与文档范围。此前 Node `v24.22.1` 的验证已由下面的 Node `v26.13.1` 实测取代。**本机工程工具链已就绪；Silan 业务尚未实现，也未启动开发服务。**

### 工具链安装与激活

本机是 Ubuntu 26.04.1 / Linux arm64。最初仅有仓库 `node_modules/.bin/vp` `1.4.0`，没有全局 `vp`；其 `env --help` 明确提示 Node 管理属于全局 CLI。
按 [Vite+ 官方安装方式](https://viteplus.dev/guide/) 安装同版全局 CLI，而非升级仓库工具链，再用其 [环境管理](https://viteplus.dev/guide/env) 安装并选择版本：

```bash
# 从官方地址下载后先检查安装脚本，再执行；固定与仓库相同的版本。
curl -fsSL https://vite.plus/install.sh -o /tmp/silan-vp-install.sh
VP_VERSION=1.4.0 VP_NODE_MANAGER=yes bash /tmp/silan-vp-install.sh
. "$HOME/.config/vite-plus/env"
vp env install node@26.13.1 pnpm@12.14.0
vp env on pnpm
vp env default node@26.13.1 pnpm@12.14.0
vp env current
vp env doctor
```

- 运行时：`~/.local/share/vite-plus/js_runtime/node/26.13.1/bin/node`，实测 `v26.13.1`，Node module ABI `147`。
- 包管理器：vp 管理的 pnpm `12.14.0`；全局和仓库 vite-plus 均为 `1.4.0`。根 `engines.node` / `packageManager` 已声明目标版本，不额外新增版本文件。
- 安装器已在 `~/.profile` 和 `~/.bashrc` 加载 `~/.config/vite-plus/env`。为让继承旧 PATH、不会读 profile 的当前非交互会话也直接可用，在 `~/.local/bin` 添加 `node`/`pnpm` 的 shim 链接与 `vp` 启动器；后者先加载 env 再 exec 官方 CLI。
- 普通命令行和新 `bash -lc` 均实测 `node -v` → `v26.13.1`、`pnpm -v` → `12.14.0`、`vp env doctor` → `All checks passed`。不替换 `/usr/local/bin/node`，不重启宿主进程。在登录 shell、以 `~/.local/share/vite-plus/bin` 优先的 shell 或通过 `vp` 调用时，其他项目仍按各自 `engines.node` / `.node-version` 动态选择版本；若宿主进程继承的旧非交互 PATH 将 `js_runtime/node/26.13.1/bin` 直接排在 shim 之前，则裸 `node` 固定解析为 `26.13.1`。

### 系统与后续工程依赖

执行 `sudo -n apt-get update`，再以 `NEEDRESTART_MODE=l` 安装 `ripgrep unzip sqlite3 build-essential pkg-config bubblewrap ca-certificates xz-utils`。仅补开发依赖，不运行系统整体升级或自动重启服务。

| 依赖                      | 实测结果                                                                                                                                                                                                                                      |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ripgrep                   | 系统 `/usr/bin/rg` `15.1.0`；不再依赖 Codex 私有目录里的临时 PATH（旧会话该路径仍可能优先）                                                                                                                                                   |
| unzip / tar / xz / TLS CA | unzip `6.00`；归档与下载工具已具备                                                                                                                                                                                                            |
| SQLite CLI / Node SQLite  | sqlite3 `3.46.1`；Node `node:sqlite` 内存库 `3.54.1`，含 FTS5；默认连接禁用双引号字符串（DQS=0 行为）；`unicode61` 不切连续中文、`trigram` 不命中两字词；`Intl.Segmenter("zh", { granularity: "word" })` 影子列 BM25 中英查询均命中，正常关闭 |
| 构建工具                  | GCC/G++ `15.2.0`、make、Python 3、pkg-config `2.5.1` 已具备；支持后续原生包构建                                                                                                                                                               |
| bubblewrap                | `bwrap 0.11.1` 已存在；实际执行只读 bind、user/PID namespace、proc/dev 的 `/bin/true` 探针，退出 0                                                                                                                                            |
| Git / SSH / forge 辅助    | git、ssh、ssh-keygen、curl、jq、gh 可调用；不改宿主凭据/Provider 配置                                                                                                                                                                         |
| PTY                       | Node 26 下实际 `node-pty` 启动 `/bin/sh` 输出 `silan-pty-ok` 并退出 0，无 ABI 装载错误                                                                                                                                                        |
| 浏览器                    | 用已锁定的 playwright-core `1.64.1` 安装 Chromium、headless shell `1248`、FFmpeg `1013` 和系统库；真实启动 Chromium `156.0.8078.4`，写入中文按钮、读取 DOM 并正常关闭                                                                         |

SQLite 补充探针（Node `v26.13.1`，`node -e`，仅 `:memory:`）：`PRAGMA compile_options` 含 `ENABLE_FTS5`，未列 `DQS=0`；默认连接执行 `SELECT "silan_probe"` 报 `no such column`，确认连接行为而非编译标记。原文 `Silan 的记忆支持中文与 English 检索` 经 `Intl.Segmenter` 的 `isWordLike` 过滤、空格拼接得到 `Silan 的 记忆 支持 中文 与 English 检索`；原文的 `unicode61` / `trigram` 对 `记忆`、`中文`、`English` 命中数均为 `0/0/1`，预分词影子列的同三项查询均为 `1`（单行库 `bm25 = -0.000001`）。另验对抗输入：`Intl.Segmenter` 会将 `v2.10`、`123.45` 等保留为带点词元，裸传入 `MATCH` 会报错，`alpha OR beta` 会改变布尔语义，纯标点 `!!!` 分词为空会报错，且全表 `bm25()` 的 IDF 会受同表其他作用域行影响；因此 S1 检索契约要求将非空词元转义为双引号字面量、空词元短路，并在已按作用域与 `active` 过滤的候选集内计算相关性分数。这不是任意子串检索，也不表示 Silan 索引已实现。

浏览器安装命令（从 `apps/server` 执行，`--no-remove` 保留其他现有浏览器）：

```bash
NEEDRESTART_MODE=l pnpm exec playwright-core install --with-deps --no-remove chromium
```

S1 的真实模型端点/凭据、S3 的特定 Provider CLI、S4 的独立 Bot/团队身份需在对应切片选择并验证，不为“100%”预先安装所有外部平台。Rust/Zig、Android SDK、Xcode/iOS 设备及桌面发行签名不是本轮 Web/Server S0 验证条件；在原生/发行阶段的目标主机补齐，不把本机 Linux 构建通过写成全平台验收。

### Notes 依赖审查：留到 S2 按切片引入

`vendor/notes-upstream-2026-11-17` 不匹配主 workspace；没有在其中执行 install，也未改 vendor、根清单或 lockfile。

| 快照声明                                                                | 主仓现状与 S2 处理                                                                                                                |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `@terminus-ai/sdk: file:.terminus/sdk`                                  | 生成 SDK 未随快照提供，无法靠 frozen install 得到；不将其带进主仓。替换平台、schema 类型/常量及窗口服务耦合                       |
| `highlight.js 11.12.0`                                                  | 主仓未声明/安装；S2.1 按需添加到 Notes 包，保留 `code-highlight.ts`/`code-grammars.ts` 的懒加载，不提前改 lockfile                |
| `lucide-react 1.31.0`                                                   | Web 已用 `0.564.0`；先检查 Notes 实际图标导出兼容性，评估统一版本或局部兼容，不能假定可直接替代                                   |
| `pdfjs-dist 6.5.438`                                                    | Web 已锁 `6.4.299`；S2.2c 核对 API/worker 同版本、懒加载与浏览器构建，再决定是否合并升级                                          |
| React / React DOM `19.2.8`、types `19.2.x`                              | 主仓 catalog 使用 React `19.3.0` 与 types `~19.3.0`；迁入副本沿用 catalog，避免第二份 React                                       |
| Vite `8.3.4`、plugin-react `6.0.5`、Vitest `4.1.10`、TypeScript `7.0.2` | 复用主仓 vite-plus `1.4.0`、内置 Vite `8.3.5` / Vitest `5.0.5` 和 effect-tsgo；不复制独立构建/测试工具链。适配既有 Notes 测试配置 |
| `terminus dev`、平台字体/身份/存储、cards/web-access                    | 当前环境不提供这些托管能力；S2 替换为 Silan 平台接口，未接通入口不展示；没有原字体文件可直接复制                                  |

原版 Notes 因缺生成 SDK/平台并未证明独立 typecheck/build 成功；这不阻挡本轮 T3 基线，也不能被掩盖为 Notes 已可运行。S2 的独立复用、Markdown 往返、CSS/字体与 dialog/layer 兼容均是明确验收项。

### Node 26 下的复现命令与结果

从仓库根执行，下列命令均使用激活后的 Node `v26.13.1`：

```bash
node -v
pnpm -v
vp env doctor
pnpm install --frozen-lockfile
vp run --no-cache --filter @t3tools/contracts --filter @t3tools/shared --filter @t3tools/client-runtime --filter t3 --filter @t3tools/web typecheck
vp run --filter @t3tools/web build
vp run --no-cache --filter t3 build
vp test run apps/server/src/persistence/Sqlite.test.ts
vp run check:changed
git diff --check
```

| 检查               | 结果                                                                                                                 |
| ------------------ | -------------------------------------------------------------------------------------------------------------------- |
| frozen 安装        | 通过，43 个 workspace，3 秒；根 prepare 的 `vp config --no-agent` 成功，lockfile/依赖清单无变化                      |
| 五核心包 typecheck | `5/5 successful`，显式 `--no-cache` 重跑；仍有上游 Effect suggestion 建议，无类型错误                                |
| Web build          | 通过，27.48 秒；保留上游超过 500 kB 的 chunk 提示，没有修改阈值来隐藏提示                                            |
| Server build       | `2/2 successful`，禁用缓存；其依赖链再次构建 Web（43.59 秒），完成 tsdown 打包、客户端复制与开发图标覆盖             |
| SQLite 定向测试    | 1 文件、6 测试全部通过；只使用测试自己的临时数据库                                                                   |
| 运行依赖探针       | node:sqlite、PTY、bwrap、Chromium 均实际运行成功，非仅检查 executable 存在                                           |
| 最终文档变更检查   | `vp run check:changed` 与 `git diff --check` 均通过；仅文档变更不会触发代码 lint/knip/test，五包检查与构建已单独完成 |

除首次基准记录（`/tmp/alice-s0-node26-*.log`）外，另在独立临时 worktree 对提交快照执行了全量无缓存复验（`/tmp/alice-s0-verify-*.log`：frozen install 31.34s、五核心包 `--no-cache` typecheck 28.70s、Web build 22.20s、Server `--no-cache` build 25.84s、`Sqlite.test.ts` 6/6 27.94s、四项原生探针 0.98s 全部退出 0），并在文档修订时单独执行 `check:changed` 格式化与空白检查。

pnpm 另报告一个依赖自带的 `e2e` agent skill 等待 approval；本轮没有批准或接入该 skill，不影响安装和指定验证。未为消除此提示扩大 agent 权限。

本次只改四份 Alice 文档，未改客户端行为、协议、Provider 或业务代码；未运行全仓测试，未启动开发服务或执行真实模型调用。没有访问、修改或清理 `/home/ubuntu/.t3/userdata`，没有终止宿主进程。构建产物留在 gitignored 目录；命令日志位于仓库外 `/tmp/alice-s0-*.log`，它们是本机证据而非随 Git 分发的永久文件。
