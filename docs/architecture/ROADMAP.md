# Silan Master Roadmap (Product + Engineering Unified)

> **Status**: Active Authoritative Roadmap (aligned with Lev, 2026-12-17).
> **Feature Map**: [`FEATURE_MAP.md`](./FEATURE_MAP.md) (63 atomic features `F-01`–`F-09` with versions, priorities, status & cut list).
> **Product Companion**: [`PRODUCT_CAPABILITIES.md`](./PRODUCT_CAPABILITIES.md) (8 product pillars & daily journeys).
> **Engineering Companion**: [`TECH_STACK.md`](./TECH_STACK.md) (verified stack, package DAG, Ring-0/1.5 boundary) · [`WORKSTREAMS_AND_MEMORY_EVOLUTION.md`](./WORKSTREAMS_AND_MEMORY_EVOLUTION.md) (first-class bots, workstreams, disclosure memory & kernel-backed clean-room isolated runs).
> **Execution Plans**: [`../plans/v0.1.1-plan.md`](../plans/v0.1.1-plan.md) · [`../plans/v0.2-plan.md`](../plans/v0.2-plan.md) · [`../plans/v0.3-backend-plan.md`](../plans/v0.3-backend-plan.md).

---

## 0. Non-Negotiable Ground Rules

1. **Personal Agent OS First**: Silan governs **context** (living documents, local folders, white-box memory, commitments, multi-device captures) and **execution** (multi-AI orchestration, reversible local actions, irreversible last-inch approvals, cross-person agent collaboration). Optimize for long-term human retention and cognitive growth, never demo theater.
2. **Frontend Prototype-First Gate (Lev Mandate, 2026-12-17)**:
   - Do **NOT** fall back to a generic "chat column + folder tree" layout.
   - Keep the restrained, clean, high-whitespace visual ethos, but redesign the **Agent OS interaction paradigm, information hierarchy, and visual craft** from first principles.
   - **Zero React UI code may be written in `apps/web/` until high-fidelity interactive prototypes (desktop `1280px` + mobile `390px`, light & dark, realistic high-density content) are reviewed and explicitly approved by Lev.**
3. **Strict Four-Ring Closure**: Ring-0 (`packages/kernel`) stays permanently free of business vocabulary and frozen after `kernel-v0.1.1` unless an upper-layer concrete failing repro demands an L2 change.
4. **Falsification-Gated Progression**: Every milestone bets on 1–2 falsifiable hypotheses. If the exit bar ("Falsification Gate") fails, fix or cut the offending module in place—never roll broken assumptions forward.
5. **Explicit Deferrals**:
   - Local small decision models (`S3`) are **data-gated, not calendar-gated**: zero training/deployment code until real `Deliberation` + user correction logs accumulate stable error patterns.
   - No brittle WeChat bot reverse-engineering; mobile/all-app capture uses **`silan-ime` M5** (narrow-scope hardware-bound pairing) + browser/email/calendar connectors.
   - No premature multi-master P2P CRDT; use single-authoritative host + monotonic projection cursors + optional lightweight standby relay.

---

## 1. Four Parallel Evolution Tracks

Instead of a single linear queue, Silan evolves across four coordinated tracks:

| Track | Scope | Active Milestones |
| :--- | :--- | :--- |
| **Track A · Interaction Paradigm & Visual Craft** | Redesign Agent OS interaction paradigm & information hierarchy; build refined monochrome design system & real-density interactive HTML prototypes; implement `apps/web` only after Lev sign-off. | Starts immediately alongside `v0.1.1` → ships `v0.3` → expands `v0.4–v1.0` |
| **Track B · Brain, Memory, Multimodal & Cost Control** | Freeze Ring-0 (`v0.1.1`); ignite `SituationFrame` + `Living Synthesis` + `TensionCard` + `Deliberation`; unified 5-scope `L0/L1/L2` memory; multimodal parsing (images/PDF/sheets/audio); model routing, spend ledger & offline degradation; global `Cmd+K` search & periodic review; assumption-tree replanning & trust amortization. | `v0.1.1` → `v0.2` → `v0.3` → `v0.4` |
| **Track C · Omni-Entry, Connectors & Data Sovereignty** | 60-second zero-friction onboarding; local folder 2PC + encrypted pre-image undo; desktop global summon & web clipper; **`silan-ime` M5 new pairing**; user-visible Privacy/Permission/Audit Console; Email/Calendar/MCP connectors; encrypted backup, machine migration & open export; optional lightweight standby relay when desktop sleeps. | `v0.2` → `v0.3` → `v0.4` → `v1.0` |
| **Track D · Multi-AI Orchestration, Team Playbooks & Federation** | Multi-AI neutral relay; `bwrap` read-only referee & on-demand engineering workbench (only in code-mounted spaces); multi-machine execution Nodes; `S2` self-hosted lightweight execution loop; repeatable high-difficulty Playbooks & Small-Team Shared Spaces (shared workflows, private personal memory); cross-user personal Silan federation; desktop thin shell & auto-update packaging. | `v0.4` → `v0.5` → `v0.6` → `v1.0` |

---

## 2. Milestone Schedule (`v0.1` → `v1.0` + Data-Gated `S3`)

### `v0.1` (Completed & Tagged `kernel-v0.1`) — Closed Microkernel Baseline
- **Delivered**: Modular Ring-0 (`packages/kernel`: V/A/R/E/P, zero npm deps, zero business terms), Ring-1 (`packages/vm`: 7+1 combinators), `bwrap` sandbox referee (`packages/sandbox`), Day-1 boundary gates (`<= 600` LOC, one-way imports), 34/34 adversarial/fault/physical/100k-property/SQLite-fuzz tests green.

### `v0.1.1` (Completed & Tagged `kernel-v0.1.1` — Ring-0 Frozen) — Seal Kernel Seams `K-01..K-04`
- **Delivered** (`de7d5ce`, see [`../plans/v0.1.1-plan.md`](../plans/v0.1.1-plan.md)):
  - `K-01` (C1): Snapshot + verify `sha256Hex(payload) === row.post_hash` with `O_CREAT|O_EXCL|O_NOFOLLOW` temp staging and symlink-safe hash verification.
  - `K-02` (C2): Schema `v2` persisting `exec_expires_boot_ms`/`exec_boot_epoch`/`exec_expires_wall_ms` + fail-closed lease check on file & external dispatch.
  - `K-03` (C3): `authorizeEffect` guarded strictly to `state = 'Prepared'` inside `BEGIN IMMEDIATE`.
  - `K-04` (C3b): `reconcileExternalEffect` & `dispatchExternalEffect` atomic state CAS + spend conservation + `RevokedPostDispatch` race preservation.
- **Verified Gate (L2)**: `38/38` `npm test` green (`T1–T16`, `BOUNDARY-1..3`, `FUZZ-1..4`, `P1–P5`, `B01–B10` × 10k) + independent cross-model Red-Team Acceptance (`GPT-6.3 Astra` + `Claude Opus 5.5` Final **`APPROVE`**, 0 blocking, 4/4 mutation checks caught). **Ring-0 is now frozen.**

### Track A-0 (Parallel with `v0.1.1` / `v0.2`) — Agent OS Interaction Paradigm & Prototype Approval
- **Product & Design Scope**:
  1. Produce **3 genuinely distinct Agent OS interaction paradigm proposals** (breaking out of "chat box + left tree"), clarifying first-screen hierarchy across: *active work/living artifacts*, *concurrent running agents*, *commitments & pending approvals*, and *fluid conversation*.
  2. Refine visual craft (restrained monochrome ethos upgraded in typography scale, spacing rhythm, surface depth, borders/hairlines, unified iconography, micro-states).
  3. Build **high-fidelity interactive HTML prototypes** (`1280px` desktop + `390px` mobile, light & dark, populated with realistic dense content: long docs, 3 concurrent tasks, multi-file changes, narrow mobile).
- **Explicit Non-Goals**: **Zero React/component code in `apps/web/` before Lev approves prototypes.**
- **Exit Gate**: Lev explicitly approves the interaction paradigm, information hierarchy, visual craft, and interactive prototypes.

### `v0.2` (Completed & Tagged `v0.2.0` — `6ce69aa`) — Cognitive Engine Ignition, Runtime & Blind-Eval Proof
- **Core Bet**: Prove Silan's cognitive engine demonstrably beats raw native CLI + manually maintained `STATE.md` under equal token/model budgets.
- **Delivered** (`6ce69aa`, Waves 1–4, see [`../plans/v0.2-plan.md`](../plans/v0.2-plan.md)):
  - **Contracts & Security (`packages/contracts`, `packages/secrets`)**: Canonical Zod v4 contracts (`Space`, `Mandate`, `Deliberation`, `Memory`, `LivingSynthesis`, 30-predicate `TensionCard`, `1536B` `SituationFrame`, `Commitment`, `Spend`, `DaemonEvent`, `IME-M5`); persistent `0700/0600` atomic `KekManager` surviving daemon restarts with RAM zeroing; space-isolated zero-plaintext `CredentialVault`; multi-encoding `OutputRedactor` + `PreSendSecretScanner` (0 accidental echo).
  - **Neutral Multi-Model Gateway & Plain-Folder 2PC (`packages/ports`)**: Thin `@earendil-works/pi-ai` `ModelPort` with context window resolution, 2-tier lazy tool mounting (`<1500t` lightweight turn, timestamp-free prompt cache prefix), multimodal intake (images/PDF/CSV), conservative spend reservation & daily/per-task caps; `PlainFolderPort` with `realpath` whitelist, symlink/hardlink/secrets blocking, `0700/0600` AES-256-GCM pre-image snapshots, Ring-0 2PC writes, and conflict-safe 1-click undo (`.silan-conflict-undo-*`).
  - **Unified Memory & Core Brain Trio (`packages/memory`, `packages/cognition`)**: 5-scope SQLite/FTS5 projection (`L0/L1/L2` dynamic budgeter, `memory_access_log`, NFKC/zero-width `memory_suppressions`, coupled compartment purge); zero-LLM `SituationFrame` (`<=1536B`), 6-section line-hash guarded `Living Synthesis` (auth-derived `humanStated`), 30-predicate de-nouned `TensionCard` with cross-space anchor redaction, 3-beat runtime + `ToolResultVault` compaction + `Mandate`/`Deliberation` flip advancing Ring-0 `authority_epoch` (`RevokedPreDispatch`).
  - **Authoritative Daemon, Headless CLI & Unified Shred (`apps/daemon`, `apps/cli`)**: Loopback-first Hono + `ws` daemon with strict startup order (`Ring-0 → KEK → validateChain → reconcileFileEffects → bind`), monotonic `daemon_events` cursor + WS replay, unified atomic compartment shred wiping Ring-0/Memory/FTS5/Synthesis/Tensions/Daemon/Preimages/Space-Secrets to `0` plaintext bytes (honestly disclosing frozen Ring-0 `effects` path audit ledger), and complete headless CLI (`apps/cli`).
- **Verified Gate (`v0.2.0`)**:
  - `npx tsc --noEmit`: **0 errors** across the entire workspace; `npm test`: **93/93 PASS** (Ring-0/Ring-1/`apps/web` untouched);
  - `npm run eval:v02` (`deterministic_local`): **10/10 deterministic hard bars PASS** (0 post-restart restatements, 100% `RevokedPreDispatch`, 12/12 zero-overlap cross-domain recall with 0/12 hard-negative FP, 10/10 constraint & negation retention, 32ms / 215t lightweight turn, 0 post-shred plaintext bytes, 0 secret echoes, conflict-safe undo). **Honesty disclosure**: Live Cloud Blind Judge is `SKIPPED_NO_API_KEY` until provider API keys are configured (`npm run eval:v02 -- --live`);
  - **Independent Black-Box QA** (`Claude Opus 5.5`, 8/8 real daemon + CLI child-process journeys): **`VERDICT: QA PASS`**;
  - **Independent Full-Version Red-Team** (`Claude Opus 5.5`, 3 rounds closing `B1–B6` + `R2-B1..B4`): Final **`VERDICT: APPROVE`** (0 blocking).
- **Explicit Non-Goals Preserved**: Zero React UI in `apps/web/` (locked for Track A-0); zero frozen Ring-0/Ring-1 edits.

### `v0.3` (Backend Completed & Tagged `v0.3.0-backend` — `f1a03a8`; `apps/web` UI Awaits Track A-0 Prototype Sign-Off) — Approved Agent OS UI, Unified Memory, Onboarding & `silan-ime` M5 Merge
- **Core Bet**: Deliver a clean, refined personal Agent OS that a real human opens every morning and stays on for 5+ consecutive days.
- **Backend & CLI Delivered (`v0.3.0-backend`, `f1a03a8`, Tracks B1–B3, see [`../plans/v0.3-backend-plan.md`](../plans/v0.3-backend-plan.md))**:
  - **Living Notes & Unified Memory (`packages/notes`, `packages/memory`)**: Canonical SQLite block-note store (`base_revision` optimistic lock + `409` diff, server-derived `user | silan | persona` authorship, human-block protection, deterministic bidirectional Markdown import/export, long-note section catalog zero-truncation); cost-capped Idle Consolidation (`maxCostUsd` / daily cap, batch undo preventing tombstone resurrection, conflicts strictly routed to `memory_conflict_candidates`).
  - **Daily Cognition & Global Search (`packages/cognition`)**: Minute-1 messy-folder `icebreaker`, single-dimension preference comparison samples (optional preference calibration with startup-bound `WeakSet` auth recorder), quiet Margin Notes (local collision before spend, `<=5%` idle cap, 2-ignore auto-archive, source-compartment shred; **UI requires deep calm-interaction design in Track A-0**), bidirectional 4-posture `Commitment` ledger with material-change surfacing gate, periodic `reflection` digest, first built-in `deep-read-recalc-v1` Playbook, and cross-entity FTS5 global `Cmd+K` search with space isolation & cross-space redaction.
  - **`silan-ime` M5 Server Pairing, DPoP & Inbox (`packages/ports/src/ime`, `apps/daemon`)**: Narrow-scope (`ime:*` ceiling) QR pairing `<origin>/pair#token=...`, public `POST /oauth/token` with RFC 9449 ES256 P-256 DPoP (IEEE P1363 64B + `jti`/`ath` replay protection + 30-day rolling renewal + Ring-0 attenuated `CapToken`), dedicated `/api/ime/*` DPoP middleware strictly isolated from admin/file/secret routes, 4-task SSE `/api/ime/assist` (30ms/20ms bounded memory lookup + `AbortSignal` + streaming secret redaction), Tier-B inbox with server-side password/OTP/banking hard-block & bilingual commitment extraction, and instant epoch revocation.
  - **Data Sovereignty, Clipper, Audio, Probe & Hardening (`packages/ports`, `apps/daemon`, `apps/cli`)**: `VACUUM INTO` + `scrypt`/`AES-256-GCM` encrypted backup/restore (default excluding `master.key`/`secrets/`) + lossless open Markdown+JSON exporter, SSRF-safe linear-time HTML web clipper, pluggable ASR audio memo port (honest `asr_unconfigured`), zero-plaintext onboarding provider probe, plain-language error/offline degradation mapping, `/api/quick-summon`, `/api/privacy/audit` + instant device revoke, unified atomic compartment shred across all stores (`0` plaintext bytes verified) + `v0.2` R3 hardening (`R3-NB-1..3`), and full headless CLI subcommands (`probe`, `pair`, `note`, `search`, `commit`, `reflect`, `icebreak`, `playbook`, `clip`, `backup`, `open-export`, `audit`, `revoke-device`).
- **Verified Backend Gate (`v0.3.0-backend`)**:
  - `npx tsc --noEmit`: **0 errors**; `npm test`: **139/139 PASS** (all 133 source files `<= 600 LOC`, max 595 LOC; Ring-0/Ring-1/`AGENTS.md`/`apps/web` untouched); `npm run eval:v02`: **10/10 deterministic bars PASS** (`Live Cloud Blind Judge` remains `SKIPPED_NO_API_KEY`);
  - **Independent Black-Box QA R2** (`Claude Opus 5.5` via `acpRegistry_devin`, 9 real-process Daemon + CLI + ES256 DPoP scenarios): **287/287 assertions PASS** -> **`VERDICT: QA PASS`**;
  - **Independent Full-Version Red-Team R4** (`Claude Opus 5.5` via `acpRegistry_devin`, 4 adversarial rounds): **0 Blocking findings** -> **`VERDICT: APPROVE`**.
- **Remaining to Close Full `v0.3` (Explicitly Open — Zero Fake Green)**:
  - **Approved `apps/web` UI** (`F-01.03`, `F-04.05`, and UI surfaces for `v0.2`–`v0.3` backend APIs): strictly locked until Lev signs off on Track A-0 prototypes;
  - **`K1ym/silan-ime` Android Client M5 Integration** & real LAN/Tailscale device pairing verification;
  - **5-Day Real Human Dogfooding Gate** (with real cloud API keys configured + real `eval:v02 -- --live` blind run).
- **Explicit Non-Goals Preserved**: No engineering code-review workbench; no multi-machine execution Nodes; no cross-person federation; zero `apps/web/` React code pre-sign-off.

### `v0.3.1-backend` (Completed & Tagged `v0.3.1-backend` — `0bb8b18`) — Increment 1 Hardening & Cross-Window Relay
- **Core Bet**: Fix the 7 live-reproduced `v0.3` memory/concurrency/erasure defects (zero new DB tables, zero Ring-0/1 edits) and immediately cut manual cross-window copy-paste by `>= 50%` across concurrent dev windows.
- **Delivered** (`0bb8b18`, see [`WORKSTREAMS_AND_MEMORY_EVOLUTION.md`](./WORKSTREAMS_AND_MEMORY_EVOLUTION.md) §3 Increment 1):
  - **Chinese & Mixed CJK/Latin FTS5 + Perf + Sentinel Fix (`packages/memory`, `packages/notes`, `packages/cognition`)**: upgraded all 4 FTS5 virtual tables to `trigram` with 2-char CJK fallback and NUL sanitization; replaced `O(N*M)` suppression reload with precompiled bounded progressive scan; fixed `"global"` Space sentinel collision (`cmp_global` exclusive protection + `cmp_space_global` derivation + `409` guard).
  - **Overturn, Shred, History & Concurrency Hardening (`packages/cognition`, `packages/memory`, `apps/daemon`)**: fixed recent-12-turn reverse ordering + per-window `conversationId`; non-truncatable `SituationFrame` `flipWarning` slot; SQL CAS overturn + pre-commit `409 StaleRunBasis` guard; pre-Ring-0 `pending_shred` intent + 0-byte shred across global titles/FTS + late checkpoint/post-shred write `410` block; human-sovereign `POST /api/deliberations` gate + split human/bot reflection queues + bounded resume budget + `regex-guard.ts` blocking ReDoS & V8 Irregexp compile bombs; froze `bot`/`botInSpace` writes (`400 LegacyScopeFrozen`) while keeping legacy schema read-compatible.
  - **Deterministic Cross-Window Relay CLI (`apps/cli`)**: `silan brief <space> [--since <c>] [--cursor-file <p>] [--save-cursor]`, `silan get <deliberation|memory|note|commitment|mandate> <id> [--section <s>]`, `silan decide`, `silan remember`, executable `pullHints`, `0600` symlink-safe cursor persistence; daemon `/health` bumped to `"0.3.1-backend"`.
- **Verified Gate (`v0.3.1-backend`)**:
  - `npx tsc --noEmit`: **0 errors**; `npm test`: **151/151 PASS** (`BOUNDARY-1..3` green, max single source file `597 <= 600 LOC`, zero new SQLite business tables, frozen Ring-0/Ring-1/`AGENTS.md`/`apps/web` **0 changes**);
  - **30-query frozen CJK/mixed Recall@10**: **30/30 (100.0%)** (bar `>= 80%`); **10,000-row + 10-suppression `assembleL1` median**: **6.94ms** (bar `< 50ms`);
  - `npm run eval:v02` (`deterministic_local`): **10/10 PASS** (Live Cloud Blind Judge honestly `SKIPPED_NO_API_KEY`);
  - **Independent Black-Box QA R14** (`gemini-4-neon` xhigh): **`VERDICT: QA PASS`**; **Independent Red-Team Final Review R14** (`gemini-4-neon` xhigh): **`VERDICT: APPROVE`** (0 blocking).
- **Remaining Validation**: 5-day real multi-window dogfood (`>= 50%` manual copy-paste reduction) before crossing the `v0.4` Inc-2 schema fork (`workstream_bindings`).

### `v0.4` (Weeks 5–6 · Route A Backend-First) — First-Class Bots, Disclosure Memory, Formalized Forgetting, Kernel Clean-Room Isolation, Grounded Multi-Bot, Connectors & Multi-Machine Nodes
- **Core Bet**: Elevate Bots into first-class citizens governed by an All-Knowing Silan Brain with clean archive/wake memory hygiene, kernel-backed clean-room isolated runs, external-grounded heterogeneous multi-bot collaboration, real-world connectors, and multi-machine execution—verified headless across Waves A/B/C before full frontend wiring.
- **Product Capabilities Delivered**:
  - **Wave A · First-Class Bots, Disclosure Memory & Formalized Forgetting**: `bots` (dedicated Ring-0 `cmp_bot_*` compartments), `space_bots` (zero-friction Space creation + `@Bot` auto-attach + attenuated capability ceilings), `workstream_bindings` persistence, unfrozen `bot`/`botInSpace` scopes under `silan_brain` disclosure governance, and non-destructive `archive`/`wake` formalized forgetting across Spaces, Bots, and Memories (with Ring-0 physical shred reserved for explicit irreversible secret/sensitive destruction).
  - **Wave B · Deterministic Contract Drift, Provenance & Kernel-Backed Clean-Room Isolated Run**:
    - **Wave B1**: `workstream_bindings` overlapping-path pairing with deterministic `contract.changed` stale banners and domain-agnostic advisory `verifyHint` (never auto-interpolated or shell-executed).
    - **Wave B2**: `EntityRef` lineage + true bitemporal queries (ablation-gated `>= +10pp` Recall@10) aligned with Ring-0 `evaluateTernaryClosure`.
    - **Wave B3 (`F-05.07`)**: Timeless OS primitive **Kernel-Backed Clean-Room Isolated Run (`sealed_runs` / `cmp_isolated_*`)** — ephemeral Ring-0 compartment (`sensitive: true, indexInFts: false`) + fresh `attenuateCap` read-only closure + configurable identity/path masking + optional seal-before-reveal (default auto-shred of raw input & mapping upon reveal) + non-broadcasting spend accounting + recoverable parent-child cascade shred + byte-identical non-interference. Blind review, anonymous resume screening, devil's advocate, and fresh-eyes reader are user-customizable Space recipes / guided templates on top of this general primitive, not a hardcoded engineering-only feature.
  - **Wave C · External-Grounded Heterogeneous Multi-Bot & Real-World Connectors**: `collaboration_runs` Brain-dispatched orchestrator gated by external ground truth (files/browser/test runs), heterogeneous models/harnesses (`ExecutorPort`), evidence-increment checks, and Ring-0 budget/turn ceilings; **Managed Browser (`@playwright/mcp`)** stopping at final submit/payment + **1-click MCP servers**.
  - **Second Half (`v0.4` Core Expansion)**: `plan_steps` assumption-tree replanning, `capability_cells` trust amortization, **Email/Calendar** connectors, **Space-Configurable Verification, Clean-Room Review Recipes & Pluggable Remote Compute Gates** (`F-06.04`, preserving `isCodeSpace` only as a backward-compatible field while moving toward composable Space capabilities: isolated worktrees, diff, customizable verification & clean-room review recipes, pluggable remote compute gates, outbound leak firewall, tightened `bwrap` referee), **Multi-Machine Nodes & Encrypted Standby Relay**, and complete **Credential Vault** (RAM-only env injection + full local post-send secret scrub).
- **Explicit Non-Goals**: Not all 4 coding CLIs yet (`v0.5` completes all four); no cross-person federation; frontend wiring deferred until Route A backend waves stabilize (or Lev requests early Wave A merge).
- **Falsification Gate**: Zero-friction Space → `@Bot` attach → 1v1 Bot direct chat + disclosure isolation (`0` unauthorized cross-compartment reads) + archive/wake hygiene verified; byte-identical non-interference on Kernel-backed clean-room isolated runs; `>= 3` real multi-step/browser/heterogeneous multi-bot/cross-machine tasks with mid-run revocation; falsified mid-step assumption replans with 0 re-run of valid prior steps; self-host 1 real `silan` repo change end-to-end.

### `v0.5` (Weeks 7–8) — `S2` Self-Hosted Loop, Full Multi-AI Relay & Team Repeatable Playbooks
- **Core Bet**: Break dependency on external CLIs for 80% of daily work AND beat existing AI toolchains on high-frequency, high-difficulty repeatable workflows for individuals and small teams.
- **Product Capabilities Delivered**:
  - **`S2` Lightweight Self-Hosted Execution Loop**: Silan independently handles 80% of deep reading, script recalculation, and multi-document editing even with all external coding CLIs unplugged.
  - **Full Multi-AI Relay & Open Memory**: Codex / Claude Code / Pi / Antigravity seamless cross-provider handoff + external audited **Memory MCP**.
  - **Repeatable Playbooks & Small-Team Shared Spaces**: capture recurring high-difficulty workflows (data verification, client proposals, research briefs, release audits) as adaptive **living Playbooks**; 3–5 person **Shared Spaces** sharing playbooks, artifacts, and acceptance criteria while keeping every member's personal memory and personal agent strictly private.
- **Explicit Non-Goals**: No complex enterprise IAM/RBAC; no Google-Docs-style character-level multiplayer editing.
- **Falsification Gate**: Unplug all external CLIs and complete full read→recalculate→co-edit→verify loop; seamless 2-provider relay with 0 re-explanation; run 1 real recurring high-difficulty workflow `>= 10` times with measurable drop in active human time.

### `v0.6` (Weeks 9–10) — Cross-User Personal Agent OS Federation MVP
- **Core Bet**: Two independent humans' Silan instances reliably coordinate work without surrendering privacy or execution sovereignty.
- **Product Capabilities Delivered**:
  - Sovereign **`Commitment` Protocol** (propose / acknowledge / accept / fulfill / release / dispute) unifying "owed by me" and "owed to me".
  - Inbound airlock (peer messages default to `peer_asserted` untrusted input; never trigger local actions directly) + outbound minimum-disclosure gate with privacy budget accounting.
- **Falsification Gate**: `>= 3` real cross-user handoffs between two separate Silan installations; 100% block rate on peer privilege escalation; 0 leakage of private space context.

### `v1.0` (Weeks 11–12) — Production Daily-Driver Release
- **Core Bet**: Become Lev's primary daily personal Agent OS across everyday work, mobile capture, and heavy execution.
- **Product Capabilities Delivered**:
  - `apps/desktop` thin wrapper (`<= 300` LOC, default Electron loading `apps/web` + local daemon + global voice/summon hotkey + system tray).
  - Multi-platform packaging (macOS / Windows / Linux / self-hosted VPS Docker), smooth data-safe auto-update, full-surface bilingual (`zh/en`) polish, accessibility & offline resilience pass.
- **Falsification Gate**: 14 consecutive days as primary daily driver across everyday notes, plain folders, `silan-ime`, and heavy engineering without regressing to raw CLIs.

### Data-Gated Future (`S3`) — Local Small Decision Models
- **Trigger**: Only when real logged `Deliberation` + user correction trajectories show recurring, fixed-pattern classification/routing/extraction errors.
- **Mechanism**: Plug behind Ring-1 `ShadowTap` for signal triage, tension extraction, analogy pre-filtering, and lightweight verification (**facts never enter weights**). Switch live only when outperforming cloud baseline on frozen shadow replay sets.

---

## 3. Parking Lot (Out of Scope Until Triggered)
- Multi-master real-time P2P CRDT sync across offline devices
- WASM third-party policy plugin VM
- True hardware power-loss `dm-flakey` VM harness
- Public agent marketplace / social feed
- WeChat bot protocol scraping
