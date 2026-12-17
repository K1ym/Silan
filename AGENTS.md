# Silan Fixed Rules (One-Page Constitution)

> Single authoritative rule page. Only Lev may amend constitutional rulings (with date). Keep under one page; release/ops runbooks belong in `docs/`.

## 1. Identity & Standard

- **Positioning**: Local-first personal Agent OS governing **context** and **execution** — cognitive scaffolding + real action + natural conversation.
- **Bar**: Mature product for real humans, retention first. Never fabricate completion, capabilities, test coverage, or physical guarantees.

## 2. Four-Ring Boundaries (Mechanically Enforced in `tests/boundary.test.ts`)

1. **Ring-0 (`packages/kernel`)**: Zero business vocabulary. Owns storage, crypto-shredding, provenance/dependency truth, capability/IFC checks, resource conservation, mediated 2PC effects, and port ceilings.
2. **Ring-1 (`packages/vm`)**: Closed `7+1` combinators (`pure / invoke / seq / branch / parReduce / awaitWake / loopBounded / handleTighten`) + non-blocking `ShadowTap`. Imports only `packages/kernel`.
3. **Ring-1.5 (`packages/cognition`)**: Silan's mind — memory organization, mandates, deliberations & flip conditions, attention sovereignty. Never touches `fs`/`http`/`child_process` directly; all side effects pass through Ring-0 `E`.
4. **Ring-2 (`packages/ports`, `apps/*`)**: Pluggable executors, thin official-SDK adapters, and thin clients.
- **Closure Test**: If Ring-0 must learn a new business noun to enforce safety, the abstraction is not closed.
- **File Size Ratchet**: Every source file under `packages/*/src/**/*.ts` stays `<= 600` lines.

## 3. Growth Order & Scope Stop-Loss

- **Order**: Freeze microkernel (`v0.1`) -> pass 1 real end-to-end task -> build the right home stream -> grow branches. Never invert.
- **Parking Lot**: During an active milestone, new ideas go into `docs/architecture/ROADMAP.md` Parking Lot — never mid-flight scope creep.
- **Kernel Change Gate (post-v0.1)**: Ring-0 changes require a concrete failing repro from Ring-1.5/Ring-2, never speculative future features.

## 4. Clean External Adoption

- Prefer thin wrappers over official/clean SDKs (`@openai/codex-sdk`, `@anthropic-ai/claude-agent-sdk`, `@earendil-works/pi-coding-agent`, `@agentclientprotocol/sdk`, `@playwright/mcp`). Never copy-paste old `silanold` code wholesale; keep upstream version anchors documented.
- Do not replace direct coding-agent SDKs with a lowest-common-denominator protocol; preserve multi-agent orchestration, Git worktree isolation, and independent referee verification.

## 5. Execution & Verification Discipline

- **Schema-first**: Update contracts/schemas before implementation; explicit SQLite schema migrations only.
- **Every task brief states 3 lines**: (1) single goal, (2) explicit Non-Goals, (3) exact green command + real verification path.
- **Tiered Gates**:
  - Changes to Ring-0 / Ring-1 / security invariants: full `npm test` (boundary + fault injection + physical edges + 100k randomized properties + SQLite fuzzing) + adversarial review.
  - Changes to Ring-1.5 / Ring-2 / UI: layer unit tests + `npm run test:boundary` + 1 real end-to-end verification pass.
- **Anti-Fake-Green**: Never mock away the core invariant under test, skip failing tests without reason, or weaken test harnesses (`HarnessClosureHash`). If something cannot be tested (e.g. true power-loss), state the boundary plainly.
- **Done = Committed on clean branch + gates passing + real verification.** Do not silently switch models; start a fresh control thread per minor release.
