# Install & first launch

Silan 1 ships desktop apps for **macOS**, **Windows**, and **Linux**, plus the headless **`silan`** server & CLI, with **English** and **Simplified Chinese** interfaces.

Download installers and archives from [GitHub Releases](https://github.com/K1ym/Silan/releases).

## Desktop apps

### macOS (Universal — Apple Silicon & Intel)

1. Download `Silan-<version>-universal.dmg` (or the architecture-specific `-arm64.dmg` / `-x64.dmg`) from [GitHub Releases](https://github.com/K1ym/Silan/releases).
2. Open the `.dmg` and drag **Silan.app** into **Applications**.
3. Because initial Silan 1 macOS builds are **ad-hoc signed** and not Apple-notarized, macOS Gatekeeper blocks the first launch. On **macOS 15 (Sequoia) and later**:
   1. Open **Silan** once from Applications and click **Done** (**完成**) on the warning dialog.
   2. Open **System Settings → Privacy & Security** (**系统设置 → 隐私与安全性**), scroll to the **Security** section, and click **Open Anyway** (**仍要打开**) beside `"Silan" was blocked`.
   3. Authenticate with Touch ID or your macOS password and click **Open Anyway**.

![Allow Silan in macOS 15+ System Settings -> Privacy & Security -> Open Anyway](./assets/macos-gatekeeper-allow.svg)

> On older macOS versions (macOS 14 and earlier), you can also right-click **Silan.app** in Applications, choose **Open**, and confirm **Open**.

### Windows (`x64` & `arm64`)

1. Download `Silan-<version>-x64.exe` (or `Silan-<version>-arm64.exe` for Windows on ARM) from [GitHub Releases](https://github.com/K1ym/Silan/releases).
2. Run the installer. While builds are unsigned (before SignPath Foundation code signing is active), Windows Defender SmartScreen displays a warning:
   1. Click **More info** (**更多信息**).
   2. Click **Run anyway** (**仍要运行**).

![Allow Silan in Windows Defender SmartScreen: More info -> Run anyway](./assets/windows-smartscreen-allow.svg)

### Linux (`x86_64` & `arm64`)

Download either format from [GitHub Releases](https://github.com/K1ym/Silan/releases) (requires `glibc >= 2.39`):

- **`.AppImage`** (`Silan-<version>-x86_64.AppImage` or `arm64.AppImage`) — portable single-file executable:

  ```bash
  chmod +x ./Silan-*.AppImage
  ./Silan-*.AppImage
  ```

  On distributions where FUSE 2 is not preinstalled, install `libfuse2t64` (or `libfuse2`), or run with `--appimage-extract-and-run`.

- **`.deb`** (`Silan-<version>-amd64.deb` or `arm64.deb`) — system package for Debian, Ubuntu, and derivatives:

  ```bash
  sudo apt install ./Silan-*.deb
  ```

  Installing the `.deb` adds **Silan** to your application menu and installs `/usr/bin/silan`.

## Server & CLI (`silan`, headless)

Use the headless server edition on remote Linux hosts, VMs, containers, or anywhere you want to run `silan` from a terminal without the desktop GUI.

### Standalone installer (recommended, no Node.js required)

**macOS (`arm64`) and Linux (`x64` / `arm64`):**

```bash
curl -fsSL https://github.com/K1ym/Silan/releases/latest/download/install.sh | sh
```

**Windows (`x64` / `arm64`, PowerShell):**

```powershell
irm https://github.com/K1ym/Silan/releases/latest/download/install.ps1 | iex
```

The installer downloads the matching `silan-<version>-<platform>` archive from GitHub Releases, verifies it against `SHA256SUMS`, installs it under `~/.silan/runtime/versions/<version>`, and links `silan` into `~/.local/bin`.

### Install via npm (`@eremion/silan`)

```bash
npm install -g @eremion/silan
silan
```

The npm package name is `@eremion/silan`; once installed, the CLI command is `silan`.

### Manual platform archives

Prebuilt self-contained archives (`silan-<version>-darwin-arm64.tar.gz`, `linux-x64.tar.gz`, `linux-arm64.tar.gz`, `win32-x64.zip`, `win32-arm64.zip`) and `SHA256SUMS` are published on every [GitHub Release](https://github.com/K1ym/Silan/releases).

## First-launch setup

When you open Silan for the first time, the onboarding flow walks through three optional setup steps:

1. **Choose a language:** English or Simplified Chinese (`中文`).
2. **Set up Silan model:** Choose a model API so Silan can talk with you.
   - Silan's conversation model supports **OpenAI-compatible Chat Completions** and **OpenAI Responses** APIs—including OpenAI, DeepSeek, OpenRouter, Moonshot / Kimi, SiliconFlow, and local servers such as Ollama, vLLM, or LM Studio.
   - Enter the API base URL and key, select **Fetch models** to import available models (or enter a model ID manually), test the connection, and pick a default model.
   - Silan does not call the native Anthropic Messages API directly for its conversation model. To use Claude models for coding work, configure the **Claude Code** provider under **Settings → Coding providers**; to use Claude as the conversation model, connect it through an OpenAI-compatible gateway.
   - You can choose **Explore first** if you do not have a key ready yet. You can still create Spaces, write Notes, and explore the app, then finish setup later in **Settings → Silan model**.
3. **Optional tools & other computers:**
   - **Coding & task tools:** Enable local coding providers already installed on your machine (such as Codex, Claude Code, Cursor, or OpenCode), or configure them later in **Settings → Coding providers**.
   - **Connect your other computers:** Sign in to [Silan Connect](./silan-connect.md) or pair another computer directly. You can skip this completely—Silan works locally without an account.

After onboarding, start a conversation in **Other topics**, or create a [Space](./spaces.md) for ongoing work and optionally mount local folders or Git repositories to it.

## Data locations

Silan keeps your data local on your machine:

- **Application data, conversations, notes, memory, and logs:** `~/.silan` (override with `SILAN_HOME`)
- **Desktop window state and Chromium profile:**
  - **macOS:** `~/Library/Application Support/Silan`
  - **Windows:** `%APPDATA%\Silan`
  - **Linux:** `~/.config/silan`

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
