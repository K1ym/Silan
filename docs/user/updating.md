# Updating Silan

Silan checks [GitHub Releases](https://github.com/K1ym/Silan/releases) (`latest` channel) for new desktop versions automatically shortly after launch and every four hours. You can also check manually from **Settings → About** or **Check for Updates...** in the application menu.

## Update the desktop app

How an available update installs depends on your platform:

- **Windows (NSIS) and Linux (`.AppImage`):** Click **Download** when an update is found, then **Install** (or **Restart**) to apply the update and relaunch Silan.
- **Linux (`.deb`):** Silan downloads the new `.deb` and installs it via `dpkg` (prompting for administrator authorization through polkit/`sudo`), then relaunches. You can also update manually with `sudo apt install ./Silan-*.deb`.
- **macOS:** Because macOS builds are currently ad-hoc signed rather than Apple-notarized, macOS cannot install updates in place. Silan notifies you when a newer version is available and opens the [GitHub Releases](https://github.com/K1ym/Silan/releases) page so you can download the new `.dmg` and drag **Silan.app** into Applications.

Your conversations, notes, memory, Spaces, threads, and settings in `~/.silan` (or `SILAN_HOME`) remain intact across upgrades.

Only one Silan instance can own a `~/.silan` data directory at a time. When updating manually, quit the running app before launching the new build against the same directory.

## Before you update

Restarting Silan stops active agent turns and open terminal commands, while saved conversations, notes, threads, settings, and workspace files remain.

**Continue threads after restarts** (under **Settings → Maintenance & diagnostics**) is on by default. It resumes supported active threads after an update, crash, or computer restart once Silan starts again. Terminal commands may still be interrupted, and threads without saved provider resume state wait for your next message. A thread is not resumed while waiting for your approval, answer, or secret, or while archived, snoozed, or settled. After three consecutive crash recoveries of an unfinished turn, the thread waits for your next message.

## When versions don't match

A client and a paired remote Silan computer must speak the same orchestration protocol. If they do not, the connection is refused rather than running half-upgraded:

- A client newer than the remote host asks you to update Silan on that host.
- A host newer than your client refuses the connection until you update your client.

Install the matching Silan release from [GitHub Releases](https://github.com/K1ym/Silan/releases) on the side named in the notice, then reconnect.

## If the desktop app does not start

If the embedded server fails repeatedly at startup, Silan opens a startup recovery window with error details. You can copy the diagnostic summary with **Copy details**, install an available update (or open [GitHub Releases](https://github.com/K1ym/Silan/releases) on macOS) to restore a working release.

## Update coding providers

**Settings → Coding providers** shows available CLI updates for providers enabled on the selected computer. **Update all** updates supported outdated providers, and Silan refreshes model discovery afterwards. Running chats keep using their existing CLI process until the session ends.
