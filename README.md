# Silan

> For now, that's your name.

**Silan** is a local-first AI companion and coding workbench for Linux desktop. She holds ongoing conversations with you across projects and ideas, keeps durable notes and memory on your machine, delegates bounded engineering work to coding agents and specialist Bots, and lets you connect your other computers over encrypted channels when you choose to.

Silan works locally with your own model API keys and coding provider subscriptions—no account required.

## What Silan does

- **Conversations & memory:** Talk with Silan across topics and ongoing work. Review, correct, or pause everything in **What she remembers**, and see pending decisions and autonomous sign-offs in **Needs you**.
- **Spaces & mounts:** Organize ongoing work into **Spaces**—whether or not they involve code. Mount local folders or Git repositories only when a Space needs them, and unmount them anytime without touching files on disk.
- **Notes:** Write in a local block editor organized by Space. Silan and Bots can propose or write edits marked for review so you can keep or revert each section.
- **Bots & groups:** Create persistent specialist Bots (or ask Silan to draft one) with Space roles, worktree isolation, and budget/approval guardrails, and coordinate multi-Bot tasks in Groups.
- **Coding workbench:** Run bounded coding runs through external providers—Codex, Claude Code, Cursor, OpenCode, Antigravity, Kiro, Pi, Muse Code, fx, and ACP agents—with Git worktrees, diffs, checkpoints, terminal, and browser preview.
- **Optional Silan Connect:** Sign in on multiple computers to discover and connect to your own machines automatically over end-to-end encrypted Cloudflare Tunnels, or pair directly over LAN, Tailscale, or your own reverse proxy.

## Download & install

Silan 1 ships for **Linux desktop** (`x86_64` and `arm64`) as `.AppImage` and `.deb` packages, with **English** and **Simplified Chinese** interfaces.

1. Download the latest release from [GitHub Releases](https://github.com/K1ym/Silan/releases).
2. Install the `.deb` (`sudo apt install ./Silan-*.deb`) or run the `.AppImage` (`chmod +x ./Silan-*.AppImage && ./Silan-*.AppImage`).
3. On first launch, pick a language and connect **Her model** using any **OpenAI-compatible Chat Completions** or **OpenAI Responses** API (such as OpenAI, DeepSeek, OpenRouter, or a local Ollama / vLLM endpoint)—or choose **Browse first** to explore the app before adding a key.

See [Install & first launch](./docs/user/install.md) for full setup details.

## Documentation

Browse the full [documentation index](./docs/README.md):

- [Install & first launch](./docs/user/install.md)
- [Spaces & mounts](./docs/user/spaces.md)
- [Notes](./docs/user/notes.md)
- [Delegation, autonomy & Needs you](./docs/user/silan-delegation.md)
- [Bots & groups](./docs/user/bots-and-groups.md)
- [Silan Connect](./docs/user/silan-connect.md)
- [Remote access & direct pairing](./docs/user/remote-access.md)
- [Privacy & product usage data](./docs/user/telemetry.md)
- [FAQ](./docs/user/faq.md)

## Local development

```bash
vp i
vp run dev
```

See the [development runbook](./docs/operations/development.md) for architecture notes, environment setup, and verification commands.

## Built on T3 Code

Silan is built on top of [T3 Code](https://github.com/pingdotgg/t3code), originally created by Theo Browne, Julius Marminge, and contributors at Ping Labs under the MIT License. Upstream copyrights and license notices are preserved in [LICENSE](./LICENSE).

## License

MIT — see [LICENSE](./LICENSE).
