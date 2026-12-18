# Silan First-Class Bots, Workstreams, Disclosure Memory & Multi-Bot Evolution Spec

> **Status**: Settled Architectural Contract (revised & approved by Lev, 2026-12-18; supersedes earlier static-role-template-only cut).
> **Ring-0 / Ring-1 Guarantee**: Zero changes to frozen `packages/kernel/src/*` or `packages/vm/src/*`.
> **Execution Track**: Route A — Backend-first progression (`v0.4` Wave A → Wave B → Wave C) verified via Daemon + CLI + Automated Tests + Independent QA & Red-Team before frontend merge.
> **Core Verifiable Promises**:
> 1. *"Spaces and Bots are peer first-class citizens under one All-Knowing Silan Brain that governs disclosure, permissions, and context hygiene."*
> 2. *"Archived context stays out of active prompts cleanly (formalized forgetting), yet remains wakeable on demand; explicit physical shredding is reserved for irreversible secret/sensitive destruction."*
> 3. *"A valid ruling or contract change in one window propagates deterministically without copy-paste; multi-bot runs advance only on real external evidence under heterogeneous models/harnesses and Ring-0 budget ceilings; blind reviews run in kernel-attenuated sealed compartments with zero side-channel leakage."*

---

## 1. Anti-Fantasy Guardrails (What We Reject vs. What We Build)

1. **No LLM auto-classification of freeform chat into rulings**: Valid rulings enter via explicit submission (`Deliberation` / `Mandate` with `flipConditions >= 1` + `evidenceQuotes`); file contract drift enters via deterministic hash/glob checks.
2. **No ungrounded AI group-chat theater**: Two models complimenting each other in an empty room is rejected. Multi-bot collaboration is **grounded by a 3-part triad**: (a) **external ground truth** (real local files, browser captures, script/test outputs), (b) **heterogeneous models & harnesses** (different model families / executors), and (c) **engineering stop-gates** (evidence-increment requirement + Ring-0 compute/money/turn ceiling + folded progress bar surfacing only verified diffs, disagreements, and decisions).
3. **No separate `InfoField` storage rewrite or speculative global knowledge graph**: Keep `L0/L1/L2` over SQLite + CJK trigram FTS5; add deterministic provenance/lineage edges only when ablated recall proves real gain (`>= +10pp` Recall@10).
4. **No bloated ERP `/bots` marketplace — and no castrated static YAML templates**: Bots are first-class citizens with a calm dedicated **Bot Home** (1v1 direct chat, active Spaces, persona/model/harness/tools/Ring-0 ceiling, white-box memory & disclosure rules, routines), addressable via `@Bot` anywhere.
5. **No `InputLens`-only fake blind review**: True blind review pairs **Ring-0** (ephemeral `cmp_review_*` compartment + `attenuateCap` read-only `CapToken` + `evaluateTernaryClosure`) with **Ring-1.5** (isolated runner disabling `SituationFrame`, global FTS5, shared history, `WsHub`, and original file paths until findings are sealed).
6. **No destructive "forget = wipe everything" for daily hygiene**: Everyday forgetting is **formalized forgetting** (`archived` lifecycle + weight decay excluding dormant Spaces/Bots/Memories from active context while remaining searchable and wakeable on demand). Ring-0 cryptographic shredding remains intact strictly as an explicit irreversible physical-destruction valve in the Privacy Console (secrets/NDA cleanup).

---

## 2. Product Mental Model & Memory Disclosure Layering

- **Two Peer First-Class Citizens**:
  1. **Space (`cmp_space_*`)** — boundary of an endeavor (files, living notes, shared rulings, commitments). Zero-friction creation: starts with **Silan Brain only** (optional preset crew, never mandatory).
  2. **Bot (`cmp_bot_*`)** — a named collaborator with its own persona, discipline, preferred model/harness, tool whitelist, Ring-0 capability preset, and private long-term memory compartment. Can chat 1v1 directly OR be summoned into any Space via `@Bot` or Brain delegation cards.
- **One All-Knowing Silan Brain (`silan_brain`) Above Both**:
  - Silan Brain has full visibility across all active Spaces and Bots (except `CredentialVault` secret plaintexts, which never enter any LLM), keeps active prompts crisp via archive/decay weighting, and acts as the **central dispatcher & disclosure gatekeeper**.
  - Downward to any Bot, the Brain issues an explicit **Disclosure Grant** and Ring-0 attenuated `CapToken`: a Bot sees its own `bot` compartment + current Space shared truth (`space`) + its `botInSpace` local context + explicitly granted cross-compartment references (all cross-compartment reads logged in `memory_access_log` and tracked via Ring-0 taint/disclosure primitives).
- **Engine Layer (`Workstream`) Stays Under the Hood**:
  - `workstream_bindings` associates parallel Space execution threads with optional `botId`, `conversationId`, `watchGlobs`, and `contractGlobs` so contract changes deterministically notify downstream Bots without exposing engineering jargon on primary user surfaces.

---

## 3. Delivery Increments (`v0.3.1-backend` → `v0.4` Waves A / B / C)

### Completed — `v0.3.1-backend` (`0bb8b18`): Ground-Truth Hardening & Cross-Window Relay MVP
- Closed all 7 live-reproduced `v0.3` memory/concurrency/erasure defects (`30/30` 100% CJK Recall@10, `6.94ms` 10k-row `assembleL1`, `151/151` tests PASS, QA PASS + Red-Team APPROVE).
- Delivered deterministic cross-window CLI (`silan brief`, `silan get`, `silan decide`, `silan remember`).

### `v0.4` Wave A — First-Class Bots, Disclosure Memory & Formalized Forgetting (Schema Fork)
1. **First-Class Entities (`daemon.sqlite`)**:
   - `bots` (with dedicated Ring-0 `cmp_bot_*` compartment & persisted KEK), `space_bots` (Space ↔ Bot membership, model/harness overrides, Ring-0 attenuated cap ceiling, disclosure overrides), and `workstream_bindings` (base persistence with `botId` binding).
   - `lifecycle_state ('active' | 'archived')` + `archived_at_ms` on `spaces`, `bots`, and `memory_entries` (non-destructive idempotent migrations for existing `v0.3.1` DBs).
2. **Unfrozen `bot` / `botInSpace` & Disclosure Engine (`packages/memory`)**:
   - Unfreeze `bot` (bound to `bot.compartmentId`) and `botInSpace` (bound to `space.compartmentId`) writes with strict ownership validation.
   - Implement `disclosure.ts`: `silan_brain` full visibility vs. strictly attenuated Bot visibility + `memory_access_log` cross-compartment auditing.
   - Formalized Forgetting: `archive` / `wake` APIs across Spaces, Bots, and Memories; default retrieval suppresses archived weight (`decay_score` + `lifecycle_state`) while `includeArchived: true` or `wake` restores cleanly with zero data loss.
3. **Bot Direct Turns, Space `@Bot` Auto-Attach & CLI (`apps/daemon`, `apps/cli`)**:
   - `GET/POST/PATCH /api/bots`, `POST /api/bots/:id/archive|wake`, `POST /api/bots/:id/turn`;
   - `GET/POST/PATCH/DELETE /api/spaces/:id/bots`, `POST /api/spaces/:id/archive|wake`, `GET/POST/DELETE /api/spaces/:id/workstreams`;
   - `POST /api/memory/:id/archive|wake`;
   - `POST /api/runtime/turn` supports `targetBotId` + `@Bot` mention auto-attach into `space_bots` + structured `speaker` attribution (`silan | bot`, `botId`, `model`, `harness`);
   - Full headless CLI commands (`silan bot ...`, `silan space archive|wake`, `silan workstream ...`, `silan memory archive|wake`).

### `v0.4` Wave B — Deterministic Contract Drift, Lineage & Kernel-Backed Blind Review
1. **Contract Drift & Versioned Provenance**:
   - Deterministic `contract.changed` daemon events (`sha256` + `diffstat` + suggested verify command) on `workstream_bindings` overlap; automatic banners in `silan brief`.
   - Deterministic `EntityRef` lineage (`derived_from`, `supersedes`) + true bitemporal queries + Ring-0 `evaluateTernaryClosure` cross-compartment revocation alignment (graph expansion ablation-gated `>= +10pp` Recall@10).
2. **Kernel-Backed Sealed Blind Review (`SealedReviewInput`)**:
   - Ephemeral Ring-0 review compartment (`cmp_review_*`) + `attenuateCap` read-only `CapToken` + Ring-1.5 side-channel-sealed runner disabling `SituationFrame`, global FTS5, `WsHub`, and original paths until findings are sealed; verified by byte-identical non-interference tests.

### `v0.4` Wave C — External-Grounded Heterogeneous Multi-Bot Collaboration & Connectors
1. **Brain-Dispatched Multi-Bot Orchestrator (`collaboration_runs`)**:
   - Triggered by multi-`@Bot` mention or Brain delegation plan confirmation; enforces Ring-0 budget/turn ceiling, **evidence-increment gate** (new file diff, browser artifact, command/test output, or falsifiable counterexample required), and structured consensus/disagreement synthesis.
2. **Heterogeneous Harnesses & External Grounding (`packages/ports`)**:
   - Thin `ExecutorPort` (multi-model / multi-harness routing with zero commercial SDK lock-in), Managed Browser (`@playwright/mcp` stopping before irreversible submit/pay), and first-wave MCP connectors.
