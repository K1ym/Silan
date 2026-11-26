# Install & first launch

Silan 1 ships as a **Linux desktop** application for `x86_64` and `arm64`, with English and Simplified Chinese interfaces.

## Download

Download the latest release from [GitHub Releases](https://github.com/K1ym/Silan/releases):

- **`.AppImage`** (`Silan-<version>-x86_64.AppImage` or `arm64.AppImage`) — portable single-file executable.
- **`.deb`** (`Silan-<version>-amd64.deb` or `arm64.deb`) — system package for Debian, Ubuntu, and derivatives.

### AppImage

```bash
chmod +x ./Silan-*.AppImage
./Silan-*.AppImage
```

On Ubuntu 24.04+ and similar distributions where FUSE 2 is not preinstalled, you may need `libfuse2t64` (or `libfuse2`), or extract and run the AppImage with `--appimage-extract-and-run`.

### Debian / Ubuntu (`.deb`)

```bash
sudo apt install ./Silan-*.deb
```

Installing the `.deb` adds **Silan** to your desktop application menu and installs the `silan` desktop launcher in `/usr/bin/silan`.

## First-launch setup

When you open Silan for the first time, the onboarding flow walks through three optional setup steps:

1. **Choose a language:** English or Simplified Chinese (`中文`).
2. **Set up Her model:** Choose a model API so Silan can talk with you.
   - Silan's conversation model supports **OpenAI-compatible Chat Completions** and **OpenAI Responses** APIs—including OpenAI, DeepSeek, OpenRouter, Moonshot / Kimi, SiliconFlow, and local servers such as Ollama, vLLM, or LM Studio.
   - Enter the API base URL and key, select **Fetch models** to import available models (or enter a model ID manually), test the connection, and pick a default model.
   - Silan does not call the native Anthropic Messages API directly for her own conversation model. To use Claude models for coding work, configure the **Claude Code** provider under **Settings → Coding providers**; to use Claude as her conversation model, connect it through an OpenAI-compatible gateway.
   - You can choose **Browse first** if you do not have a key ready yet. You can still start Spaces, write Notes, and explore the app, then finish setup later in **Settings → Her model**.
3. **Optional tools & other computers:**
   - **Coding & task tools:** Enable local coding providers already installed on your machine (such as Codex, Claude Code, Cursor, or OpenCode), or configure them later in **Settings → Coding providers**.
   - **Connect your other computers:** Sign in to [Silan Connect](./silan-connect.md) or pair another computer directly. You can skip this completely—Silan works locally without an account.

After onboarding, start a conversation in **Other topics**, or create a [Space](./spaces.md) for ongoing work and optionally mount local folders or Git repositories to it.

## Data locations

Silan keeps your data local on your machine:

- **Application data, conversations, notes, memory, and logs:** `~/.silan` (override with `SILAN_HOME`)
- **Desktop window state and Chromium profile:** `~/.config/silan`

Only one Silan instance can own a given data directory at a time.

## Run from source

Developers and self-hosters can run Silan directly from a git checkout:

```bash
git clone https://github.com/K1ym/Silan.git
cd Silan
vp i
vp run dev
```

See the [development runbook](../operations/development.md) for prerequisites and configuration.
