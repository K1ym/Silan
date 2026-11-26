# Running in the background

> **Not applicable in Silan 1:** Standalone CLI background-service management is not provided in Silan 1. Run the Silan Linux desktop app directly; workspace data and logs are stored under `~/.silan/userdata` (or `SILAN_HOME`).

## Reclaim database space

Silan prunes transient internal history automatically while keeping your conversations, notes, memory, and threads. When at least 1 GiB of SQLite space can be reclaimed from `~/.silan/userdata/statev2.sqlite`, **Settings → Maintenance & diagnostics** offers **Reclaim** to compact the database safely.
