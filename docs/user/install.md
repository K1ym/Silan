# Install Silan

Silan 1 ships as a Linux desktop application (`x86_64` and `arm64`) that runs your local Silan workspace, notes, memory, and coding agents on your machine.

## Requirements

- Linux (`x86_64` or `aarch64` / `arm64`), such as Ubuntu 24.04+ or Debian 13+.
- For Silan's own conversation and understanding loop, configure a Responses or Anthropic-compatible model endpoint during onboarding or in **Settings**.
- For delegated coding threads, install and sign in to at least one [provider](#providers). You can launch Silan first and set up providers afterwards.

## Desktop app (Linux)

Download the latest `.AppImage` or `.deb` package for your architecture from [GitHub Releases](https://github.com/K1ym/Silan/releases).

Check your machine architecture with `uname -m`:

- `x86_64`: download `Silan-<version>-x86_64.AppImage` or `Silan-<version>-amd64.deb`.
- `aarch64`: download `Silan-<version>-arm64.AppImage` or `Silan-<version>-arm64.deb`.

### Install the `.deb` package (Debian / Ubuntu)

```bash
sudo apt install ./Silan-*.deb
```

Launch **Silan** from your desktop launcher or run `silan` in a terminal.

### Run the AppImage

Replace `Silan.AppImage` with the exact filename you downloaded:

```bash
chmod +x ./Silan.AppImage
./Silan.AppImage
```

### Data and configuration directories

Silan stores its workspace state under `~/.silan` by default (`~/.silan/userdata` for the database, logs, and server settings). Set `SILAN_HOME=/path/to/dir` before launching Silan to use a different data directory. Electron window state and desktop preferences live under `~/.config/silan`.

Silan does not read or modify any existing T3 installation directories on the same machine, and uninstalling the `silan` `.deb` package leaves `~/.silan` intact.

### Drop a folder on the sidebar

Drag one or more folders from your file manager onto the sidebar in the desktop app. Each folder opens as a project on this computer. Files dropped on a thread attach to that thread instead. In a browser client, use **Add project**.

## Providers

Open **Settings → Providers** in Silan, select the environment, and enable the provider you want. Installation, login, and configuration belong to that environment's machine, even when you connect from another browser or desktop client.

| Provider    | Install and authenticate                                                                                                                                  |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codex       | [Connect with ChatGPT](./providers-codex.md#connect-with-chatgpt), or install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`. |
| Claude      | Install [Claude Code](https://claude.com/product/claude-code), then run `claude auth login`.                                                              |
| Cursor      | Install [Cursor CLI](https://cursor.com/cli), then run `agent login`.                                                                                     |
| Grok Build  | Install [Grok Build CLI](https://x.ai/cli), then run `grok login`.                                                                                        |
| Kiro        | Install [Kiro CLI](https://kiro.dev/docs/cli/), then run `kiro-cli login`.                                                                                |
| OpenCode    | Install [OpenCode](https://opencode.ai), then run `opencode auth login`.                                                                                  |
| Antigravity | Install and sign in with Google from Silan's provider settings.                                                                                           |
| Pi          | Install [Pi](./providers-pi.md#set-up-pi) with Node.js 22.19 or newer, then run `pi` and `/login`.                                                        |
| Muse Code   | Install [Muse Code](https://dev.meta.ai/docs/muse-code) on the host, run `muse login`, then enable it in Settings → Providers.                            |
| fx          | Install [fx](https://fx.sh) with `curl -fsSL https://fx.sh/setup.sh \| bash`, then run `fx login`.                                                        |

Provider CLIs must be on the host's `PATH`. If Silan cannot find one, set its **Binary path** in provider settings, especially when using a version manager. Cursor's executable is `cursor-agent`, although its login command is `agent login`. Codex connected through ChatGPT and Antigravity can use their managed runtimes without a `PATH` entry.

Check **Settings → Providers** on that environment for recommended CLI versions or updates. **Update now** runs the package manager or installer that owns a supported CLI when Silan can detect it; otherwise update the CLI with the installer you used.

Add another provider instance for a separate account or configuration. Each instance can have its own environment variables, such as API keys or a custom base URL. Mark secret values as sensitive; after saving, Silan redacts their values.

For provider-specific setup and accounts, see [Codex](./providers-codex.md), [Claude](./providers-claude.md), [OpenCode](./providers-opencode.md), [Antigravity](./providers-antigravity.md), [Kiro](./providers-kiro.md), [Pi](./providers-pi.md), [Muse Code](./providers-muse.md), [fx](./providers-fx.md), and [ACP](./providers-acp.md).

### Provider check timeouts

If a provider works in its CLI but Silan reports a timeout while checking it, you can extend readiness-probe deadlines in **Settings → Providers** (via per-instance environment overrides) or in the host environment before launching Silan:

| Provider            | Environment variable                   |
| ------------------- | -------------------------------------- |
| Codex               | `T3CODE_CODEX_PROBE_TIMEOUT_MS`        |
| Claude              | `T3CODE_CLAUDE_PROBE_TIMEOUT_MS`       |
| Cursor              | `T3CODE_CURSOR_PROBE_TIMEOUT_MS`       |
| Antigravity         | `T3CODE_ANTIGRAVITY_PROBE_TIMEOUT_MS`  |
| Grok                | `T3CODE_GROK_PROBE_TIMEOUT_MS`         |
| Kiro                | `T3CODE_KIRO_PROBE_TIMEOUT_MS`         |
| fx                  | `T3CODE_FX_PROBE_TIMEOUT_MS`           |
| Pi                  | `T3CODE_PI_PROBE_TIMEOUT_MS`           |
| Muse Code           | `T3CODE_MUSE_PROBE_TIMEOUT_MS`         |
| OpenCode            | `T3CODE_OPENCODE_PROBE_TIMEOUT_MS`     |
| ACP Registry agents | `T3CODE_ACP_REGISTRY_PROBE_TIMEOUT_MS` |

Values must be whole milliseconds no greater than `2147483647`; unset or invalid values keep the defaults.

## Next steps

- [Silan delegation](./silan-delegation.md): collaborate with Silan and delegate tasks to coding agents.
- [Working with threads](./thread-sidebar.md): start tasks and organize parallel work.
- [Permission modes](./permission-modes.md): choose when agents ask before acting.
- [Remote access](./remote-access.md): connect from another browser or desktop over LAN or Tailscale.
- [Updating Silan](./updating.md): upgrade Silan and provider CLIs.
