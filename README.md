# Silan

> Silan 是面向个人与团队的持续性 AI 合作者：在许多方面拥有超越用户的能力与效率，并随着合作越来越了解用户，将这些优势用于更适合用户的判断、创造与行动，主动承担复杂事情。

**体验锚点：《Her》与钢铁侠的贾维斯。**
不是复制电影人格或宣称 AI 拥有意识，而是让用户能够自然地与她交流，
也能信赖她与自己共同面对现实，不必每次从头建立合作关系。

Silan 本身是可以交流与委托的 AI 合作者；完整的软件环境支撑她与人、其他 Agent、资料和工具共同工作。
她不只执行明确任务，也支持理解、学习、探索与创作，主动发现遗漏、贡献判断并高效落实。
**默认投入合作、从容且有主见，而不是一味顺从、反复请示或防御性解释。**
可靠边界支撑她放心做事；人可以直接操作、随时接管并保留最终决定权。

我们要验证的体验是：

- **不必每次重新解释，她能跟得上。**
- **不必把一切拆好再交给她，她能一起想。**
- **事情交给她之后，不会只是多出一份需要人处理的输出。**
- **很多事情她比我做得更好、更高效，带来我没想到的有效判断。**
- **她知道什么适合我；合作越久，解释和管理负担越少。**

## 下载与安装

Silan 1 首发提供 **Linux 桌面版（`x86_64` 与 `arm64`，提供 `.AppImage` 与 `.deb` 安装包）**，前往 [GitHub Releases](https://github.com/K1ym/Silan/releases) 下载对应架构的安装包：

```bash
# Debian / Ubuntu（x86_64 选 amd64.deb，ARM64 选 arm64.deb）
sudo apt install ./Silan-*.deb

# 或直接运行 AppImage
chmod +x ./Silan-*.AppImage
./Silan-*.AppImage
```

- 默认数据目录为 `~/.silan`（可通过 `SILAN_HOME` 指定），桌面配置位于 `~/.config/silan`，与同一台机器上的其他工具完全隔离。
- 启动后在引导页或设置中配置本地模型与执行器即可开始合作，详见 [安装与 Provider 配置指南](docs/user/install.md#providers)。
- **隐私与使用数据**：Silan 绝不收集提示词、回复、代码、文件内容、笔记、记忆或密钥，也绝不向 T3 的遥测或中继服务发送任何数据。仅当官方发行构建显式配置了 Silan 自有遥测服务时，才会发送基础匿名运行事件，且可在应用 **设置（Settings）** 中随时一键关闭（或设置环境变量 `SILAN_TELEMETRY_ENABLED=false`）；未配置遥测端点的本地源码构建默认完全关闭。详见 [使用数据说明](docs/user/telemetry.md)。

## 当前状态

产品和她在 2026-11-21 由 Alice 改名为 Silan。2026-11-23 起界面文字、代码标识符和目录都用 `silan`，仓库已迁至 `K1ym/Silan`。

- 进度以 [Roadmap](docs/roadmap.md) 开头的合入记录为准：S0–S3 的主要切片已合入，2026-11-20 第一条完整合作环（她委派、执行者完成、核验、用户接受）在真实环境跑通。
- 当前阶段是 Web 与桌面端的 UI/UX 升级与 v1 独立桌面版发布准备，方向、零件规范和文案见 [`docs/silan/`](docs/silan/uiux-direction.md)。
- 品牌资产在 [`assets/silan/`](assets/silan/README.md)。
- 代码仓库：[K1ym/Silan](https://github.com/K1ym/Silan)
- 开源归属：基于 [T3 Code](https://github.com/pingdotgg/t3code)（MIT 许可证）构建，完整保留上游 MIT 许可证与版权声明。[上游基线与同步方式](docs/upstream.md)；[T3 原版 README](docs/upstream-t3-readme.md) 只作工程参考。

详细讨论记录：**[讨论主线](docs/direction.md)**。其中区分已确认的共识、待验证设想和未决问题，不视为完整规格或已实现能力。

## 参考资产

- [LevAgent 产品讨论（2026-11-13）](docs/references/levagent-product-discussion-2026-11-13.md)：历史讨论记录，当前共识以[讨论主线](docs/direction.md)为准。
- [Notes 新旧源码比较（2026-11-17）](docs/references/notes-update-comparison-2026-11-17.md)。
- [Terminus Notes 源码快照（2026-11-17）](vendor/notes-upstream-2026-11-17/)：188 个文件，包含源码、迁移与测试；原版纯净快照，接入版本在 `packages/notes`。

## 工作原则

- 先把产品价值想清楚，不以功能堆叠或宏大名词代替定位。
- 不把 Silan 缩成记忆工具、编码平台、任务调度器或数字员工。
- 不用全自动程度、Agent 数量或内容产出量衡量价值。
- 技术与界面服务于产品，不提前用某一种架构锁死产品形态。
- 对竞品的能力和不足以核验为准，不把此前讨论中的推测当成事实。

后续沿讨论主线增量更新；已确认的阶段顺序与待实施契约见 [Roadmap](docs/roadmap.md)，新的设计与实现文档随明确决定补充。
