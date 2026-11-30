<p align="center">
  <a href="https://silan.io">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="./assets/silan/readme/hero-dark-zh.webp" />
      <source media="(prefers-color-scheme: light)" srcset="./assets/silan/readme/hero-light-zh.webp" />
      <img src="./assets/silan/readme/hero-dark-zh.webp" alt="Silan by Eremion — 暂且这么叫你。" width="100%" />
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://silan.io">官网</a> &nbsp;&middot;&nbsp;
  <a href="https://silan.io/download">下载</a> &nbsp;&middot;&nbsp;
  <a href="./docs/README.md">文档</a> &nbsp;&middot;&nbsp;
  <a href="https://silan.io/privacy">隐私说明</a> &nbsp;&middot;&nbsp;
  <a href="./README.md">English</a>
</p>

<br />

**Silan** 是由人工智能基础研究实验室 [Eremion](https://eremion.com) 研发的本机优先 AI 合作者与编码工作台，提供 **macOS、Windows、Linux 桌面端**以及 **`silan`** 服务版 / CLI（`@eremion/silan`）。她承接跨周与跨项目的上下文脉络，与你共写结构化笔记，调度专长 Bot 与编码工具把交代的事真正落到实处，并将所有数据默认保存在你自己的机器 `~/.silan` 中——无需注册云账号即可使用。

## 核心特性

- **持续对话与透明记忆** — 不必每次从头交代背景。所有记下的理解都可在 **「她记得」** 中随时查看、修改或划除；待确认事项与自动签字记录统一汇集在 **「等你定」**。
- **空间与按需挂载** — 用 **空间（Spaces）** 组织长期进行的事项，无论是否涉及代码；仅在需要时挂载本地目录或 Git 仓库，随时卸载且不改动磁盘文件。
- **共写结构化笔记** — 按空间沉淀块级笔记。Silan 或 Bot 写入与修订的段落会在左侧立起一道赭色细线，你审阅保留、修改或回退一目了然。
- **常驻 Bot 与群组协作** — 创建具备独立角色、目录隔离与审批边界的常驻专长 Bot（或直接让 Silan 现拟一个），并在 **群组（Groups）** 中协同推进多线任务。
- **多工具编码工作台** — 统一调度本机 Codex、Claude Code、Cursor、OpenCode、Antigravity、Kiro、Pi、Muse Code、fx 与 ACP Agent，内置 Git worktree、diff 审查、检查点回溯、终端与内嵌浏览器预览。
- **可选 Silan Connect 与多种直连** — 支持完全离线的单机模式，也可通过局域网、Tailscale、EasyTier 或自建反代直连多台电脑；如需零配置跨网互联，可选用端到端加密的 [Silan Connect](./docs/user/silan-connect.md)。

<p align="center">
  <img src="./assets/silan/readme/meet-zh.webp" alt="不必每次，从头说起 — 她的记忆承接过去，判断回应当下，行动参与未来。" width="100%" />
</p>

## 下载与安装

Silan 1 内置简体中文与英文界面，提供 **macOS、Windows、Linux 桌面版**与 **`silan`** 服务版 / CLI：

- **桌面端（macOS / Windows / Linux）：** 前往 [GitHub Releases](https://github.com/K1ym/Silan/releases) 或 [silan.io/download](https://silan.io/download) 下载安装包。
  - **macOS（Universal 通用包，支持 Apple Silicon 与 Intel）：** 打开 `Silan-*-universal.dmg` 并拖入「应用程序」。首个版本采用 ad-hoc 签名、未做 Apple 公证；macOS 15 及以上首次打开被拦截后，前往 **系统设置 → 隐私与安全性 → 仍要打开** 即可放行。
  - **Windows（`x64` / `arm64`）：** 运行 `Silan-*-x64.exe`（或 `arm64.exe`）。在 SignPath Foundation 代码签名生效前，遇到 SmartScreen 提示时点击 **更多信息 → 仍要运行**。
  - **Linux（`x86_64` / `arm64`，要求 `glibc >= 2.39`）：** 安装 `.deb`（`sudo apt install ./Silan-*.deb && silan`）或直接运行 `.AppImage`（`chmod +x ./Silan-*.AppImage && ./Silan-*.AppImage`）。
- **服务版 / CLI（`@eremion/silan`，命令仍为 `silan`）：**

```bash
# macOS / Linux（独立二进制，无需 Node.js）
curl -fsSL https://github.com/K1ym/Silan/releases/latest/download/install.sh | sh

# Windows（PowerShell）
irm https://github.com/K1ym/Silan/releases/latest/download/install.ps1 | iex

# 或通过 npm 安装
npm install -g @eremion/silan
silan
```

首次启动选择语言后，接入任意 **OpenAI 兼容 Chat Completions** 或 **OpenAI Responses** 接口作为 **她的模型**（支持 OpenAI、DeepSeek、OpenRouter、Moonshot / Kimi、硅基流动，以及本地 Ollama / vLLM / LM Studio）；也可以先选择 **先随便看看**，稍后再在设置里配置密钥。

对话、笔记、记忆与日志默认全部存放在本机 `~/.silan`（可通过 `SILAN_HOME` 自定义路径）。完整说明见 [安装与首次启动指南](./docs/user/install.md)。

<p align="center">
  <img src="./assets/silan/readme/sovereignty-zh.webp" alt="长期的托付 — 留在你的机器里、模型可换默契不断、安静的证据" width="100%" />
</p>

## 文档索引

查看完整 [文档目录](./docs/README.md)：

| 文档                                                      | 内容说明                                     |
| --------------------------------------------------------- | -------------------------------------------- |
| [Install & first launch](./docs/user/install.md)          | 安装包、系统要求、首次配置与本机数据目录     |
| [Spaces & mounts](./docs/user/spaces.md)                  | 空间组织方式与按需挂载本地目录 / Git 仓库    |
| [Notes](./docs/user/notes.md)                             | 块级笔记编辑器、赭线审阅与接管机制           |
| [Delegation & Needs you](./docs/user/silan-delegation.md) | 授权边界、审批规则与操作留痕                 |
| [Bots & groups](./docs/user/bots-and-groups.md)           | 常驻专长 Bot 与多 Bot 群组协同               |
| [Silan Connect](./docs/user/silan-connect.md)             | 可选端到端加密跨机发现与互联                 |
| [Remote access](./docs/user/remote-access.md)             | 局域网、Tailscale、EasyTier 与反代直连配置   |
| [Privacy & usage data](./docs/user/telemetry.md)          | 本机主权、可选遥测关闭方式与自托管 OTLP 导出 |
| [FAQ](./docs/user/faq.md)                                 | 常见问题与排查                               |

## 本地开发与贡献

```bash
git clone https://github.com/K1ym/Silan.git
cd Silan
vp i
vp run dev
```

本仓库 **仅接收修复 Bug 的 Pull Request**；新功能建议请先在 [GitHub Discussions](https://github.com/K1ym/Silan/discussions) 中讨论确认。详见 [CONTRIBUTING.md](./CONTRIBUTING.md)、[开发手册](./docs/operations/development.md) 与 [SECURITY.md](./SECURITY.md)（`security@silan.io`）；日常联络可致信 `hello@silan.io`。

## 开源协议

MIT 协议 — 详见 [LICENSE](./LICENSE)。第三方许可与致谢见 [致谢](./docs/acknowledgements.md)。
