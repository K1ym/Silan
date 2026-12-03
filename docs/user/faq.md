# Frequently asked questions

## Do I need an account to use Silan?

No. Silan works locally on your computer without signing in. You only need an optional [Silan Connect](./silan-connect.md) account (Email verification code, GitHub, or Google) if you want your own computers to discover and connect to each other automatically across networks.

## Which platforms and languages does Silan 1 support?

Silan 1 ships desktop apps for **macOS** (`arm64` and `x64`), **Windows** (`x64` and `arm64`), and **Linux** (`x86_64` and `arm64` `.AppImage` and `.deb`), along with the headless **`silan` server & CLI** (`@eremion/silan`) and the hosted web client (`https://app.silan.io`), with **English** and **Simplified Chinese** interfaces. Native iOS and Android apps are not included in Silan 1.

## Which model APIs can I use for Silan model?

Under **Settings → Silan model**, Silan supports **OpenAI-compatible Chat Completions** and **OpenAI Responses** endpoints—including OpenAI, DeepSeek, OpenRouter, Moonshot / Kimi, SiliconFlow, and local servers such as Ollama, vLLM, or LM Studio.

Silan's own conversation model does not call the native Anthropic Messages API directly. To use Claude for coding work, enable **Claude Code** under **Settings → Coding providers**; to use Claude as the conversation model, connect it via an OpenAI-compatible gateway.

## What is the difference between Silan model, Bots, and Coding providers?

- **Silan model** (`Settings → Silan model`) powers your direct conversations with Silan, memory, note drafting, and delegation decisions.
- **Coding providers** (`Settings → Coding providers`) are local agent CLIs such as Codex, Claude Code, Cursor, or OpenCode that execute bounded engineering runs in a workspace.
- **Bots** ([Bots & groups](./bots-and-groups.md)) are persistent collaborators with a specialty, Space roles, access rules, and accumulated notes. Each Bot runs tasks using whichever coding provider and model you assign to it.

## Does a Space need a Git repository or local folder?

No. A [Space](./spaces.md) can exist without any mounted folder—for research, writing, planning, or ongoing decisions. You can mount one or more local folders or Git repositories whenever a Space needs code access, and unmount them anytime without deleting files on disk.

## Where does Silan store my data?

- **Conversations, notes, memory, settings, and logs:** `~/.silan` (or `SILAN_HOME`)
- **Desktop window state and Chromium profile:** `~/Library/Application Support/Silan` on macOS, `%APPDATA%\Silan` on Windows, or `~/.config/silan` on Linux

To reclaim SQLite disk space after large deletions, open **Settings → Maintenance & diagnostics** and use **Reclaim** when offered.

## Does Silan send my chats or code to the cloud?

Only to the model APIs and coding providers you configure and use. When you use optional Silan Connect, chat messages, notes, code, diffs, and API keys flow directly over your computer's encrypted tunnel—never through the Silan Connect relay. See [Privacy & product usage data](./telemetry.md).

## Can I turn off telemetry completely?

Yes. Source and unconfigured builds have telemetry disabled by default. In official builds with telemetry configured, turn off **Anonymous usage telemetry** under **Settings → About Silan** (**Privacy & telemetry**), or set `SILAN_TELEMETRY_ENABLED=false`.
