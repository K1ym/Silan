# Updating Silan

Silan 1 does not enable automatic background app updates and does not use a Nightly release track.

## Update the desktop app

Download the latest `.AppImage` or `.deb` release for your architecture (`x86_64` or `arm64`) from [GitHub Releases](https://github.com/K1ym/Silan/releases):

- **`.deb` install:** quit Silan, run `sudo apt install ./Silan-*.deb`, and launch Silan again.
- **AppImage:** quit Silan, make the new `.AppImage` executable (`chmod +x ./Silan-*.AppImage`), and launch it.

Your conversations, notes, memory, Spaces, threads, and settings in `~/.silan` (or `SILAN_HOME`) and `~/.config/silan` remain intact across upgrades.

Only one Silan instance can own a `~/.silan` data directory at a time. Quit the running app before launching the updated build against the same directory.

## Before you update

Restarting Silan stops active agent turns and open terminal commands, while saved conversations, notes, threads, settings, and workspace files remain.

**Continue threads after restarts** (under **Settings → Maintenance & diagnostics**) is on by default. It resumes supported active threads after an update, crash, or computer restart once Silan starts again. Terminal commands may still be interrupted, and threads without saved provider resume state wait for your next message. A thread is not resumed while waiting for your approval, answer, or secret, or while archived, snoozed, or settled. After three consecutive crash recoveries of an unfinished turn, the thread waits for your next message.

## When versions don't match

A client and a paired remote Silan computer must speak the same orchestration protocol. If they do not, the connection is refused rather than running half-upgraded:

- A client newer than the remote host asks you to update Silan on that host.
- A host newer than your client refuses the connection until you update your client.

Install the matching Silan release from [GitHub Releases](https://github.com/K1ym/Silan/releases) on the side named in the notice, then reconnect.

## If the desktop app does not start

If the embedded server fails repeatedly at startup, Silan opens a startup recovery window with error details. You can copy the diagnostic summary with **Copy details** or open [GitHub Releases](https://github.com/K1ym/Silan/releases) to reinstall a working release.

## Update coding providers

**Settings → Coding providers** shows available CLI updates for providers enabled on the selected computer. **Update all** updates supported outdated providers, and Silan refreshes model discovery afterwards. Running chats keep using their existing CLI process until the session ends.
