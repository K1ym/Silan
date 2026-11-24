# FAQ

## How does Silan work with coding harnesses?

Silan combines an ongoing AI collaborator (configured with your chosen model endpoint) with a shared workspace where she and your coding harnesses can work side by side. For delegated coding tasks and direct coding threads, Silan drives existing harnesses installed on your machine: Claude Code, Codex, Cursor, Grok Build, OpenCode, Google Antigravity, Kiro, Pi, Muse Code, or fx. [Provider setup](./install.md#providers)

## Can I use Silan with my Claude Code or Codex subscription?

Yes. Install and sign in to the provider CLI on your machine, then enable it under **Settings → Providers**.

## How much does Silan cost?

Silan is free and open source under the MIT License (built on T3 Code). You bring your own model API keys and coding provider subscriptions, paying your providers directly. [Install](./install.md)

## How do I access my Silan host from another machine?

Enable **Network access** or **Tailscale HTTPS** under **Settings → Sharing & access** on the Silan desktop host, then pair another browser or Silan desktop app on your LAN or tailnet using a one-time pairing link. [Remote access](./remote-access.md)

## Can I add a bunch of accounts for one provider?

Managing a large pool of rotating accounts inside the app is not recommended because automatic rotation risks provider terms-of-service enforcement.

Adding a second instance for a separate work account is supported: [Codex](./providers-codex.md#use-multiple-accounts) · [Claude](./providers-claude.md#separate-accounts-or-configurations). For a larger pool, manage it externally through a self-hosted proxy such as [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI) and connect its pooled usage limits under [Usage](./usage.md#connect-a-cliproxyapi-hub).

## Can I use an API key or OpenRouter instead of a subscription?

Yes. Add a provider instance in **Settings → Providers** with its own API key and base URL. [OpenRouter](./providers-claude.md#openrouter) · [Provider instances](./install.md#providers)

## Does my code or conversation history go to external telemetry servers?

No. Your conversations, prompts, notes, memory, and workspace files go only to the model and coding providers you configure, never to T3's telemetry servers or Silan telemetry.

Source builds without telemetry credentials send zero usage events. When an official Silan build configures Silan's own telemetry endpoint, it sends only basic anonymous operational events (such as provider, public model name, duration, and token totals) and you can turn it off anytime in **Settings** or by setting `SILAN_TELEMETRY_ENABLED=false`. [Product usage data](./telemetry.md)

## Worktrees are using disk space. How do I clean them up?

Open **Settings → Worktrees → Cleanup** to turn on automatic worktree cleanup or run cleanup immediately. [Storage cleanup](./project-settings.md#storage-cleanup)

## What platforms does Silan 1 support?

Silan 1 ships for **Linux desktop (`x86_64` and `arm64`, `.AppImage` and `.deb`)**. Download builds from [GitHub Releases](https://github.com/K1ym/Silan/releases). [Install](./install.md)

## Why is my provider not showing up?

Make sure the provider CLI is installed and on the `PATH` of the machine running Silan, and sign in there first (for example `codex login` or `claude auth login`). If you use a version manager, set **Binary path** explicitly in **Settings → Providers**. [Provider setup](./install.md#providers)
