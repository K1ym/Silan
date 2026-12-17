# `@silan/daemon` (Single-Authoritative Host — `v0.2+`)

Thin Hono HTTP + WebSocket single-authoritative daemon exposing Ring-1.5 cognition/memory and Ring-2 ports to CLI, Web/Mobile, Desktop shell, `silan-ime` M5 narrow-scope pairing, and remote execution Nodes.

Startup invariant: always open Ring-0 → unlock persistent KEK → `validateChain()` → `reconcileFileEffects()` before accepting requests.
