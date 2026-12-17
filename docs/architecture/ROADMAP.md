# Silan Clean-Room Roadmap

## Phase 0 (Frozen — `kernel-v0.1`): Freeze Microkernel `v0.1`
- [x] Initialize clean-room repo & Day-1 boundary gates (`<= 600` LOC, zero Ring-0 business vocabulary, one-way imports)
- [x] Modularize verified Ring-0 (`packages/kernel`), Ring-1 (`packages/vm`), and `bwrap` referee (`packages/sandbox`)
- [x] Pass full adversarial test suite (T1–T12, P1–P5, B01–B10 x 10k, FUZZ-1..4, boundary gate)
- [x] Finalize 3-layer `AGENTS.md`, `CLAUDE.md`, `docs/DEV_WORKFLOW.md`, and tag `kernel-v0.1`

> **Note**: Phases 1–4 below are an initial placeholder draft. The detailed Roadmap & Milestone Execution Plan are currently being refined before Phase 1 kickoff.

## Phase 1 (1–2 Weeks): Ring-1.5 Silan Cognitive Core (`packages/cognition`)
- Mandate lifecycle (user intent & hard stop-lines; goal change invalidates stale workers)
- Entity index + Deliberation frames (chosen option, rejected options, explicit flip conditions)
- Spaces, world-scope separation (`real / venting / fictional`), attention sovereignty
- Block notes + FTS5 + `<30ms` hot bypass
- **Milestone**: 7-day daily CLI dogfooding with real decision memory & clean crypto-shredding.

## Phase 2 (1–2 Weeks): Ring-2 Thin Executor Ports (`packages/ports`)
- Official/clean SDK adapters: `@openai/codex-sdk`, `@anthropic-ai/claude-agent-sdk`, `@earendil-works/pi-coding-agent`, `@agentclientprotocol/sdk`, `@playwright/mcp`
- Git worktree orchestrator + read-only `bwrap` referee with `HarnessClosureHash`
- Non-Git local folder 2PC snapshots with CAS `.silan-conflict-*`
- **Milestone**: Use Silan to self-host coding tasks across Codex + Claude Code + Antigravity.

## Phase 3 (1–2 Weeks): Headless Daemon & V12 Monochrome UI (`apps/daemon`, `apps/web`)
- Thin RPC daemon + V12 monochrome 640px stream, 5 inline primitives, `/her`, `/notes`, approval/undo cards, `en/zh`
- **Milestone**: Daily personal + engineering workspace replacing archived `silanold`.

## Phase 4 (Post-Dogfooding): Scale Without Kernel Churn
- Small decision models (`0.5B/8B`) via `ShadowTap`
- `<30ms` IME & multi-device 64B relay witness stamp (`active_writer_bitmap + writer_lease_deadline`)
- Team workflows & cross-person Agent OS collaboration via `Commitment` ledgers

## Parking Lot (Do Not Pull Into Current Milestone)
- Multi-device real-time CRDT sync engine
- WASM Ring-2 policy plugin runtime
- Cross-person federated networking & relay protocol
- True power-loss `dm-flakey` VM test rig
