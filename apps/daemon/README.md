# `@silan/daemon` (Single-Authoritative Host — `v0.2+`)

Thin Hono HTTP + WebSocket single-authoritative daemon exposing Ring-1.5 cognition/memory and Ring-2 ports to CLI, Web/Mobile, Desktop shell, `silan-ime` M5 narrow-scope pairing, and remote execution Nodes.

Startup invariant: always open Ring-0 → unlock persistent KEK → `validateChain()` → `reconcileFileEffects()` before accepting requests.

## Operational Recovery Note (`NB-R4-5` — Hard-Link Backups)

Silan intentionally enforces `st.nlink === 1` and `0600` permissions on live secret files (`secrets/master.key`, `secrets/kek-envelopes.json`, `secrets/local-auth.token`, `secrets/vals/*.sec`) and fails closed on startup if a hard-linked secret file is detected (`InsecureSecretFile: hard-linked secret file rejected`).

- **Recommended backup method**: Always use `silan backup export` (uses SQLite `VACUUM INTO` + `scrypt`/`AES-256-GCM` and excludes live secret material by default), never `cp -al` or `rsync --link-dest` against a live `dataDir/secrets/` directory.
- **Recovery if an external tool hard-linked `dataDir/secrets/*`**: Stop the daemon, remove the external hard-link copy (or replace each affected file with an independent `0600` copy via `cp --remove-destination` and `chmod 0600`), verify `stat -c '%h %a %n' dataDir/secrets/*` reports link count `1` and mode `600`, then restart the daemon.
