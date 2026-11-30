# Running in the background

On **macOS**, **Windows**, and **Linux**, you can run the Silan desktop app directly or manage a headless background server with `silan service install`, `silan service status`, and `silan service uninstall` (via `@eremion/silan` or the CLI installed from **Settings → About Silan**). Workspace data and logs are stored under `~/.silan/userdata` (or `SILAN_HOME`).

## Reclaim database space

Silan prunes transient internal history automatically while keeping your conversations, notes, memory, and threads. When at least 1 GiB of SQLite space can be reclaimed from `~/.silan/userdata/statev2.sqlite`, **Settings → Maintenance & diagnostics** offers **Reclaim** to compact the database safely.
