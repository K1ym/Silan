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
4. **Ring-1.5 (`packages/cognition`)** — Silan cognitive core (mandates, deliberation/flip conditions, attention sovereignty, notes) — *Phase 1*.
5. **Ring-2 (`packages/ports`)** — Thin official-SDK executor adapters (Codex, Claude Code, Pi, Antigravity ACP, Playwright) + Git worktree orchestration — *Phase 2*.
6. **Clients (`apps/daemon`, `apps/web`)** — Headless daemon & V12 monochrome UI — *Phase 3*.

## Quick Verification

Requires Node.js >= 24 (tested on Node 26 with native TypeScript execution and built-in `node:sqlite`).

```bash
npm test
```

## Documentation

- [AGENTS.md](./AGENTS.md) — Fixed one-page operating rules & automated CI gates.
- [docs/architecture/KERNEL_SPEC.md](./docs/architecture/KERNEL_SPEC.md) — Ring-0 / Ring-1 formal contract & closing axioms.
- [docs/architecture/KERNEL_LIMITS.md](./docs/architecture/KERNEL_LIMITS.md) — Explicit physical & mathematical boundaries.
- [docs/architecture/ROADMAP.md](./docs/architecture/ROADMAP.md) — Phase 0–4 growth sequence & parking lot.
