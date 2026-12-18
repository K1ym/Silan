# Silan

Silan is a clean-room, local-first personal Agent OS built on a closed 5-mechanism microkernel (`V / A / R / E / P`) and a closed `7+1` orchestration calculus.

## Architecture Layers

1. **Ring-0 (`packages/kernel`)** — Closed microkernel with zero business vocabulary:
   - `V` Versioned Evidence DAG, AES-256-GCM envelope encryption, salted commitment chain, DEK-grouped Hold-vs-Shred, FTS5/WAL purge, ternary dependency closure (`lfp` + actual causal closure).
   - `A` Principals, compartments, monotonic full-descriptor capability attenuation, dual-clock HWM rollback defense, RAM KEK physical zeroing.
   - `R` Conserved multi-dimensional reservations (`Spent + Reserved <= Limit`, `Reserved >= Exposure`), source-bound disclosure meter, `fencing_token`.
   - `E` Mediated 2PC effect gate (POSIX file CAS + `fsync(tmp+dir)` + `fs_uuid` + `.silan-conflict-*`; non-idempotent external sink ABA guard + `OutcomeUnknown`; ballast `ENOSPC` self-rescue).
   - `P` Uniform `TransducerPort` ABI, port-derived effect ceilings, preemptive Control Ring vs bounded Telemetry Ring coalescer, `<30ms` synchronous hot bypass.
2. **Ring-1 (`packages/vm`)** — Closed `7+1` orchestration combinators (`pure`, `invoke`, `seq`, `branch`, `parReduce`, `awaitWake`, `loopBounded`, `handleTighten`) + non-blocking `runShadowTap` + projected `lowView`.
3. **Sandbox & Referee (`packages/sandbox`)** — Linux `bwrap --ro-bind --unshare-net` zero-ambient-authority runner, whitelist env, `node_modules` fingerprinting, and `HarnessClosureHash` referee verification.
4. **Ring-1.5 (`packages/{contracts,secrets,memory,notes,cognition}`)** — Silan cognitive core, unified memory projections (with legacy `bot`/`botInSpace` frozen on write), zero-plaintext credential vault, canonical block notes, and judgment/commitment engines (`v0.2+`).
5. **Ring-2 (`packages/ports`)** — Thin verified adapters (`@earendil-works/pi-ai`, plain-folder 2PC undo, multi-AI coding/browser/MCP executors, connectors) (`v0.2+`).
6. **Host & Clients (`apps/{daemon,cli,web,desktop}`)** — Single-authoritative daemon, headless CLI, responsive Agent OS UI (prototype-first gated by Lev approval), and thin desktop shell (`v0.2–v1.0`).

## Quick Verification

Requires Node.js >= 24 (tested on Node 26 with native TypeScript execution and built-in `node:sqlite`).

```bash
npm test
```

## Documentation

- [AGENTS.md](./AGENTS.md) — Fixed one-page operating rules & automated CI gates.
- [docs/DEV_WORKFLOW.md](./docs/DEV_WORKFLOW.md) — Roles, tiered verification gates, and Lev's Frontend Prototype-First mandate.
- [docs/architecture/FEATURE_MAP.md](./docs/architecture/FEATURE_MAP.md) — Canonical 9-domain / 63-feature map (`F-01`–`F-09`) with milestones, priorities, status, and anti-feature list.
- [docs/architecture/PRODUCT_CAPABILITIES.md](./docs/architecture/PRODUCT_CAPABILITIES.md) — 8 product pillars & daily user journeys.
- [docs/architecture/ROADMAP.md](./docs/architecture/ROADMAP.md) — Unified 4-track product + engineering roadmap (`v0.1.1 → v1.0`).
- [docs/architecture/WORKSTREAMS_AND_MEMORY_EVOLUTION.md](./docs/architecture/WORKSTREAMS_AND_MEMORY_EVOLUTION.md) — Falsification-vetted incremental contract for cross-window relay, lightweight Role Templates, memory evolution, and sealed blind review (`v0.3.1-backend` → `v0.4`).
- [docs/architecture/TECH_STACK.md](./docs/architecture/TECH_STACK.md) — Verified dependencies, package DAG, Ring-0/1.5 contract, and `silan-ime` M5 pairing.
- [docs/architecture/KERNEL_SPEC.md](./docs/architecture/KERNEL_SPEC.md) — Ring-0 / Ring-1 formal contract & closing axioms.
- [docs/architecture/KERNEL_LIMITS.md](./docs/architecture/KERNEL_LIMITS.md) — Explicit physical & mathematical boundaries.
- [docs/plans/](./docs/plans/) — Milestone execution plans (`v0.1.1` / `v0.2` / `v0.3-backend`).
