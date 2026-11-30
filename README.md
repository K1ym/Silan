<p align="center">
  <a href="https://silan.io/en">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="./assets/silan/readme/hero-dark-en.webp" />
      <source media="(prefers-color-scheme: light)" srcset="./assets/silan/readme/hero-light-en.webp" />
      <img src="./assets/silan/readme/hero-dark-en.webp" alt="Silan by Eremion — As I will call you for now." width="100%" />
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://silan.io/en">Website</a> &nbsp;&middot;&nbsp;
  <a href="https://silan.io/en/download">Download</a> &nbsp;&middot;&nbsp;
  <a href="./docs/README.md">Documentation</a> &nbsp;&middot;&nbsp;
  <a href="https://silan.io/en/privacy">Privacy</a> &nbsp;&middot;&nbsp;
  <a href="./README.zh-CN.md">简体中文</a>
</p>

<br />

**Silan** is a local-first AI companion and coding workbench built by [Eremion](https://eremion.com), shipping desktop apps for **macOS, Windows, and Linux** alongside the **`silan`** server & CLI (`@eremion/silan`). She carries ongoing context across projects and weeks, co-writes structured notes alongside you, coordinates specialist Bots and coding agents, and keeps everything locally on your machine in `~/.silan`—no account required.

## What Silan does

- **Conversations & transparent memory** — Talk with Silan across ongoing topics without starting over. Inspect, correct, or strike anything in **What she remembers**, and review pending decisions or autonomous sign-offs in **Needs you**.
- **Spaces & mounts** — Organize long-horizon work into **Spaces**, whether or not it involves code. Mount local folders or Git repositories only when a Space needs them, and unmount anytime without touching files on disk.
- **Living notes** — Co-write in a local block editor organized by Space. Passages drafted by Silan or Bots carry an ochre margin rule so you can keep, edit, or revert each section at a glance.
- **Persistent Bots & groups** — Create specialist Bots (or ask Silan to draft one) with Space roles, Git worktree isolation, and budget/approval guardrails, and coordinate multi-Bot runs in **Groups**.
- **Multi-provider coding workbench** — Run bounded engineering tasks through Codex, Claude Code, Cursor, OpenCode, Antigravity, Kiro, Pi, Muse Code, fx, and ACP agents—complete with worktrees, diffs, checkpoints, terminal, and embedded browser preview.
- **Optional Silan Connect & direct pairing** — Run completely offline on one computer, pair directly over LAN, Tailscale, EasyTier, or your own reverse proxy, or sign in to [Silan Connect](./docs/user/silan-connect.md) for automatic end-to-end encrypted multi-machine discovery.

<p align="center">
  <img src="./assets/silan/readme/meet-en.webp" alt="You don't have to start over — Her memory carries the past, her judgement answers the present, and her actions take part in the future." width="100%" />
</p>

## Download & install

Silan 1 ships with **English** and **Simplified Chinese** interfaces across **macOS, Windows, and Linux** desktop apps plus the **`silan`** server/CLI:

- **Desktop apps (macOS, Windows, Linux):** Download the latest release from [GitHub Releases](https://github.com/K1ym/Silan/releases) or [silan.io/en/download](https://silan.io/en/download).
  - **macOS (Universal — Apple Silicon & Intel):** Open `Silan-*-universal.dmg` and drag **Silan** to Applications. Builds are ad-hoc signed without Apple notarization—on macOS 15+, open **System Settings → Privacy & Security → Open Anyway** after the first launch prompt.
  - **Windows (`x64` & `arm64`):** Run `Silan-*-x64.exe` (or `arm64.exe`). Until SignPath Foundation code signing is enabled, click **More info → Run anyway** on the SmartScreen prompt.
  - **Linux (`x86_64` & `arm64`, `glibc >= 2.39`):** Install `.deb` (`sudo apt install ./Silan-*.deb && silan`) or run `.AppImage` (`chmod +x ./Silan-*.AppImage && ./Silan-*.AppImage`).
- **Server / CLI (`@eremion/silan`, command `silan`):**

```bash
# macOS / Linux (standalone binary, no Node.js required)
curl -fsSL https://github.com/K1ym/Silan/releases/latest/download/install.sh | sh

# Windows (PowerShell)
irm https://github.com/K1ym/Silan/releases/latest/download/install.ps1 | iex

# Or install via npm
npm install -g @eremion/silan
silan
```

On first launch, choose your language and connect **Her model** with any **OpenAI-compatible Chat Completions** or **OpenAI Responses** API (OpenAI, DeepSeek, OpenRouter, Moonshot / Kimi, SiliconFlow, or local Ollama / vLLM / LM Studio)—or choose **Browse first** to explore before adding a key.

All conversations, notes, memories, and logs live locally under `~/.silan` (configurable via `SILAN_HOME`). See [Install & first launch](./docs/user/install.md) for full details.

<p align="center">
  <img src="./assets/silan/readme/sovereignty-en.webp" alt="Local Sovereignty — On your machine, bring your own models, quiet evidence" width="100%" />
</p>

## Documentation

Browse the full [documentation index](./docs/README.md):

| Guide                                                     | What it covers                                              |
| --------------------------------------------------------- | ----------------------------------------------------------- |
| [Install & first launch](./docs/user/install.md)          | Packages, requirements, first-run setup, data directories   |
| [Spaces & mounts](./docs/user/spaces.md)                  | Organizing ongoing work and mounting local folders or repos |
| [Notes](./docs/user/notes.md)                             | Block editor, authorship margin rules, and review workflow  |
| [Delegation & Needs you](./docs/user/silan-delegation.md) | Autonomy boundaries, approval rules, and audit trail        |
| [Bots & groups](./docs/user/bots-and-groups.md)           | Persistent specialist Bots and multi-Bot coordination       |
| [Silan Connect](./docs/user/silan-connect.md)             | Optional encrypted multi-machine discovery and sync         |
| [Remote access](./docs/user/remote-access.md)             | Direct LAN, Tailscale, EasyTier, and reverse-proxy pairing  |
| [Privacy & usage data](./docs/user/telemetry.md)          | Local storage, optional telemetry opt-out, and OTLP export  |
| [FAQ](./docs/user/faq.md)                                 | Common questions and troubleshooting                        |

## Local development & contributing

```bash
git clone https://github.com/K1ym/Silan.git
cd Silan
vp i
vp run dev
```

We accept **bug-fix pull requests only**; new feature proposals should start in [GitHub Discussions](https://github.com/K1ym/Silan/discussions) before implementation. See [CONTRIBUTING.md](./CONTRIBUTING.md), the [development runbook](./docs/operations/development.md), and [SECURITY.md](./SECURITY.md) (`security@silan.io`). General inquiries: `hello@silan.io`.

## License

MIT — see [LICENSE](./LICENSE). For third-party notices and credits, see [Acknowledgements](./docs/acknowledgements.md).
