# T3 上游基线与同步

Alice 基于 T3 Code 源码发展，保留上游历史，不以维持 T3 原有产品形态为目标。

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
不要镜像推送所有本地引用；只推送 Alice 分支及明确需要的标记。

## 选择性跟进

1. `git fetch upstream`，比较变更；不要直接在 Alice 主线执行 `git pull upstream main`。
2. 为每次更新建立独立分支，检查目标变更及其协议、依赖、迁移和客户端影响。
3. 独立修复可以 cherry-pick；有依赖的变更引入必要提交组；差异过大的能力在 Alice 中适配实现。
4. 执行相关能力测试与 Alice 回归后合入，适配提交正文记录上游来源和差异。
5. 阶段性评估整体合并是否比逐项移植划算，不承诺无冲突升级。

模型与 Agent 兼容、传输、取消、Diff、Preview、远程能力和安全修复值得关注；
导航、项目与会话语义、Alice 自研核心则按产品需要判断，不自动跟随。
避免无收益的全仓重命名、搬目录与格式化，降低后续差异噪声。

## 初始化边界

本次保留全仓基线，尚未裁剪应用或 SDK；S0 安装与验证结果见下方记录。
上游声明的工具链是 Node `26.13.1` 与 pnpm `12.14.0`，后续按实际基线验证，不擅自改版本规避错误。
新仓库 GitHub Actions 已关闭；上游发布、部署与外部服务配置必须经审查后再启用。
不导入当前运行中的 T3 私人数据库、凭证或会话。

## Terminus Notes 上游快照同步规范

- `vendor/notes-upstream-2026-11-17/` 及后续 `vendor/notes-upstream*` 仅保存原版纯净快照，不在其中直接做业务魔改；既有快照的导入清理范围见 [讨论主线](direction.md#103-levagentzip-项目内容盘点与衔接要点)。
- 接入 Alice 时，保持 `src/core/*`、`src/model/*`、`src/features/*`、`src/components/*`、`src/hooks/*` 结构 1:1 对应，仅替换 `src/platform/*` 为对接 Alice 后端的本地适配层。Alice 的业务接入在快照之外进行。
- 后续更新按三步吸收：
  1. 更新 vendor 快照，对比新旧快照差异，保留旧版作为合并基准。
  2. 以旧快照、本地接入版本、新快照三方合并 `core/features/model`，同步检查 `components/hooks` 的关联变化。
  3. 补齐本地 `platform` 适配层，运行迁移与类型测试后再接入主线。

## S0 本地工程基线（2026-11-17）

### 工具链与复现方式

本机为 Linux arm64，实测 Node `v24.22.1`、Corepack `0.36.0`、pnpm `12.14.0`、本地 vite-plus / `vp` `1.4.0`。上游 `engines.node` 仍为 `26.13.1`，本次只证明下列命令在 Node 24 上的结果，不宣称完成 Node 26 验证或全部运行时兼容验证。

从仓库根目录执行：

```bash
pnpm install --frozen-lockfile
./node_modules/.bin/vp --version
./node_modules/.bin/vp run --filter @t3tools/contracts --filter @t3tools/shared --filter @t3tools/client-runtime --filter t3 --filter @t3tools/web typecheck
./node_modules/.bin/vp run --filter @t3tools/web build
./node_modules/.bin/vp run --filter t3 build
PATH="$PWD/node_modules/.bin:$PATH" node scripts/check-changed.ts
git diff --check
```

- 安装成功，耗时 36.6 秒；pnpm 的根 `prepare` 自动运行 `vp config --no-agent`，成功完成。
- 未遇到 engine-strict 拒绝，无需 `.npmrc`、关闭 engine 校验或改动版本声明；没有修改锁文件、依赖清单、上游脚本或全局工具链。
- 本机没有全局 `vp`；使用安装后的 `./node_modules/.bin/vp`。直接执行 `check-changed.ts` 时临时把仓库 `node_modules/.bin` 加到该命令的 `PATH`，供其子进程找到 `vp`；不修改持久环境。
- Web 的 `typecheck` 与 Server 的 `build` 是各自 `vite.config.ts` 中的任务，应通过 `vp run --filter …` 调用，不能仅依据 `package.json` 判断任务缺失。Server 构建会依赖 Web 构建，再打包服务端并复制客户端到 `apps/server/dist/client`。

### 验证结果

| 检查                                                                  | 结果                                                                                              |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `contracts` / `shared` / `client-runtime` / `server` / `web` 类型检查 | 五个包均通过，命令退出码 0；输出 Effect `suggestion` 建议诊断，无类型错误。                       |
| Web `build`                                                           | 通过，首次构建 45.10 秒；有超过 500 kB 的分块及插件耗时提示。                                     |
| Server `build`                                                        | 通过，原任务链 `2/2 successful`；包含 Web 构建、服务端打包、客户端复制及开发图标覆盖。            |
| `check-changed.ts`                                                    | 通过（退出码 0）；首次发现 README 与 direction 的 Markdown 格式问题，经 `vp fmt` 修正后重跑通过。 |
| `git diff --check`                                                    | 通过。                                                                                            |

这里只验证指定包和变更文件检查链。文档变更不会触发该检查链的代码 lint、knip、类型检查或测试步骤；五包类型检查已单独执行。

本次只改工程说明文档，未改变客户端行为、协议、Provider 或业务逻辑。未启动开发服务、执行数据库迁移或做浏览器 / 移动端验证；未运行全仓测试。所有构建产物留在 gitignored 目录，日志保存在仓库外的 `/tmp/alice-s0-*.log`。不读取或写入 `/home/ubuntu/.t3/userdata`，不导入私人状态，不终止宿主进程。
