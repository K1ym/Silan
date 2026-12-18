# Silan Workstreams, Lightweight Roles & Memory Evolution Spec

> **Status**: Settled Architectural Contract (approved by Lev, 2026-12-18; falsification-vetted by independent Claude Opus 5.5 High & GPT-6.3 Astra Max reviews).
> **Ring-0 / Ring-1 Guarantee**: Zero changes to frozen `packages/kernel/src/*` or `packages/vm/src/*`.
> **Core Verifiable Promise**:
> *"A valid ruling made in one window is known by peer windows on their next turn without human copy-paste. Once a ruling is overturned or material is shredded, stale work can never re-enter as current basis."*

---

## 1. Anti-Fantasy Cut List (What We Explicitly Reject)

To prevent building an imaginary ideal model that fails under real LLMs, real SQLite, and real human attention:

1. **No LLM auto-classification of freeform chat into rulings or dependency edges**: Chat is ~90% exploratory. Valid rulings enter via explicit submission (`Deliberation` / `Mandate` with `flipConditions >= 1` + `evidenceQuotes`); contract drift enters via deterministic file hash / path glob checks.
2. **No dual-window autonomous chat alignment loop**: Two LLMs talking back and forth lack an external stopping truth and burn tokens agreeing on wrong compromises. Alignment uses deterministic `contract.changed` stale markers + runnable verification commands (`tsc` / tests) + human steering.
3. **No separate `InfoField` storage rewrite or speculative global knowledge graph**: Do not introduce a parallel `H0/H1/H2` naming layer on top of `L0/L1/L2`, and do not extract unverified LLM entity triples. Only add deterministic provenance/lineage edges when ablated recall proves real gain (`>= +10pp` Recall@10 over fixed CJK FTS5).
4. **No `/bots` admin console, no AI group-chat theater, and no per-bot private memory silos**: Freeze new `bot`/`botInSpace` writes immediately while preserving read-only compatibility for legacy schemas/exports. World facts belong to the Space; reusable working methods belong to human-curated Role Templates.
5. **No `InputLens`-only fake blind review**: Shared FTS5 BM25 corpus stats, global event cursors, `SituationFrame`, and file paths all leak author bias. True blind review uses an isolated **`SealedReviewInput`** with zero shared index/context until findings are sealed.
6. **No arbitrary cross-compartment derived plaintext persistence**: Cross-compartment reads remain ephemeral until full provenance lineage & revocation closure are enforced; shredding any source compartment must leave zero resurrectable plaintext across late checkpoints, caches, and projections.

---

## 2. User-Facing Concept Budget (Calm, Zero-Clutter UX)

Users only ever hold **two** first-class mental concepts:
1. **Space** — the single shared truth boundary for an ongoing endeavor.
2. **Window (`Workstream`)** — a focused working context inside a Space, optionally created from a lightweight **Role Template** (e.g., *Backend · Codex*, *UI · Prototype*, *Red-Team Reviewer*).

**Role Visibility Rule (3 quiet moments only)**:
- **Create**: Picking an optional Role Template when opening a window (sets name/label, editable method checklist, default executor/model, and Ring-0 attenuated `CapToken` preset).
- **Attribution**: Compact attribution chip on rulings, artifacts, or reviews (*who produced/checked this*).
- **Cross-Window Notice**: Source label on incoming stale/change notices (*"Contract changed · from Backend Window"*).
- **Cooperating Windows (Zero Manual Pairing)**: Two windows in the same Space whose declared `contractGlobs` / `watchGlobs` overlap are automatically surfaced as a cooperating pair—no manual `CoopLink` wizard required.

---

## 3. Three Falsification-Gated Increments

### Increment 1 — `v0.3.1-backend`: Ground-Truth Hardening + Cross-Window Relay MVP (Zero New Tables)
**Goal**: Close all 7 live-reproduced `v0.3` memory/concurrency/erasure defects and eliminate manual copy-paste across concurrent windows (including external T3 / Codex / Claude threads) using existing daemon routes.

1. **Fix Chinese & Mixed CJK/Latin Retrieval (P0)**:
   - Upgrade FTS5 indexes in `packages/memory/src/schema.ts`, `packages/notes/src/schema.ts`, and `packages/cognition/src/global-search.ts` to `trigram` (with clean 2-char CJK fallback so queries like `"信息场"`, `"配对协议"`, `"DPoP"` inside Chinese text, and 2-char terms all recall accurately).
   - Eliminate the `O(N*M)` suppression reload loop in `packages/memory/src/query.ts` (`assembleL1` on 10k rows from ~319ms down to `<50ms` median) and fix the `"global"` Space sentinel collision in `packages/cognition/src/global-search.ts`.
2. **Close Overturn, Shred & History Defects (P0)**:
   - Fix `apps/daemon/src/store-ext.ts` recent-turn query ordering (return newest `N` turns in chronological order, not oldest `1..N`).
   - Assign independent `conversationId` per window instead of defaulting all windows in a Space to `conv_${space.id}`.
   - Reserve a non-truncatable `flipAlerts` / revocation slot inside `SituationFrame` (`<= 1536B`) so long Mandates can never evict overturn warnings while leaving stale choices visible.
   - Reorder `apps/daemon/src/routes-runtime.ts`: run reflection / epoch capture BEFORE assembling final model context, validate `RunBasis` (`authorityEpoch`, `compartmentGeneration`) before committing turn outputs/audit events, and prevent stale in-flight runs from being re-stamped with a newer epoch.
   - Restrict `matchesFlipCondition` loose text matching to `needs_review` (never letting non-human routes indirectly call `bumpAuthorityEpoch(true)`).
   - Harden compartment shred: record persistent `pending_shred_compartments` intent BEFORE the first irreversible Ring-0 shred step; reject late checkpoint re-activation (`valid=1`) and post-shred `upsertMemory` / `chat_turns` writes for erased compartments; accurately document multi-DB staged erasure with durable recovery.
   - Freeze `bot` / `botInSpace` creation at memory write routes while keeping schema/export backward-compatible.
3. **Deterministic Cross-Window Relay CLI (`apps/cli`)**:
   - `silan brief <space> [--since <cursor>]` — combines non-truncatable overturn/revocation slot + `SituationFrame` + delta pointers (`id + title` only) since cursor + pull hints; supports client-side cursor (`.silan/cursor` or flag).
   - `silan get <kind> <id>` — on-demand pull of exact `deliberation | memory | note-section | commitment`.
   - `silan decide` — explicit ruling submission (`POST /api/deliberations`, enforcing `flipConditions >= 1` + `evidenceQuotes`).
   - `silan remember` — explicit memory submission (`POST /api/memory`, enforcing `evidenceQuote`).
4. **Stop-Loss Bar (5-Day Real Multi-Window Dogfood)**:
   - Manual copy-paste of rulings across concurrent dev windows drops `>= 50%`;
   - 30 frozen Chinese/mixed queries achieve `Recall@10 >= 80%`;
   - Stale overturned ruling re-entry = `0`; post-shred late-checkpoint resurrection = `0`.
   - *Stop-loss*: If explicit `decide` adoption is low, fix 1-click capture UX before entering Increment 2.

---

### Increment 2 — `v0.4` Wave 1: First-Class Workstreams, Deterministic Contract Drift & Versioned Evidence Refs
*(Requires Lev sign-off on new schema tables after Increment 1 passes.)*

1. **First-Class Workstream Bindings (`workstream_bindings`)**:
   - Persists `{ id, principal, spaceId, compartmentId, conversationId, label, templateId?, executorHint?, watchGlobs[], contractGlobs[], generation, ackCursor }` (included in compartment shred purge).
   - Deterministic `contract.changed` daemon events (`sha256` + `diffstat` + suggested verify command) whenever files matching `contractGlobs` change; `silan brief` automatically banners overlapping downstream windows (`⚠ Contract changed from <Window>`) with zero manual pairing.
2. **Versioned Evidence Refs (`EntityRef`, `ref_doc`, `ref_edge`) & True Bitemporal Queries**:
   - Same-compartment deterministic lineage (`derived_from`, `supersedes`, explicit subscriptions) with reverse indexes cleaned on shred; fix bitemporal `(validAtMs, recordedAtMs)` queries without forcing `is_head=1`.
   - *Stop-loss*: Run 100-task equal-budget ablation vs CJK FTS5 — if bounded graph expansion fails to lift critical-evidence `Recall@10` by `>= +10pp`, cut graph expansion and keep plain `EntityRef` provenance.

---

### Increment 3 — `v0.4` Wave 2: Lightweight Role Templates & Orthogonal `SealedReviewInput`
*(Replaces legacy `F-05.04` / `F-05.05` and delivers `F-05.07`.)*

1. **Lightweight Role Templates (File-Based, Zero Private Memory)**:
   - Stored as editable human-readable templates (`name`, `discipline`, `checklist`, `defaultExecutor`, Ring-0 attenuated `CapToken` preset); method evolution is strictly human-approved ("Promote rule to template"), never silent auto-mutation.
   - *Stop-loss*: If template reuse across new windows stays `< 30%`, demote roles to pure window labels.
2. **Orthogonal Sealed Blind Review (`SealedReviewInput`)**:
   - Isolated session & tool whitelist receiving ONLY aliased source artifacts + public rubric; disables `SituationFrame`, space memory/synthesis auto-injection, shared FTS5, `WsHub`, and cross-window events until findings are sealed (two-phase: seal first, discuss second).
   - Non-interference verification: changing author identity, hidden chat, or filenames produces identical reviewer inputs and tool surfaces.
