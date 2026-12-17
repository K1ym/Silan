# Silan Master Roadmap (Product + Engineering Unified)

> **Status**: Active Authoritative Roadmap (aligned with Lev, 2026-12-17).
> **Feature Map**: [`FEATURE_MAP.md`](./FEATURE_MAP.md) (64 atomic features `F-01`–`F-09` with versions, priorities, status & cut list).
> **Product Companion**: [`PRODUCT_CAPABILITIES.md`](./PRODUCT_CAPABILITIES.md) (8 product pillars & daily journeys).
> **Engineering Companion**: [`TECH_STACK.md`](./TECH_STACK.md) (verified stack, package DAG, Ring-0/1.5 boundary).
> **Execution Plans**: [`../plans/v0.1.1-plan.md`](../plans/v0.1.1-plan.md) · [`../plans/v0.2-plan.md`](../plans/v0.2-plan.md).

---

## 0. Non-Negotiable Ground Rules

1. **Personal Agent OS First**: Silan governs **context** (living documents, local folders, white-box memory, commitments, multi-device captures) and **execution** (multi-AI orchestration, reversible local actions, irreversible last-inch approvals, cross-person agent collaboration). Optimize for long-term human retention and cognitive growth, never demo theater.
2. **Frontend Prototype-First Gate (Lev Mandate, 2026-12-17)**:
   - Do **NOT** inherit the legacy V11 "chat column + Notion sidebar" interaction paradigm.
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

### `v0.2` (Weeks 1–2) — Cognitive Engine Ignition, Runtime & Blind-Eval Proof
- **Core Bet**: Prove Silan's cognitive engine demonstrably beats raw native CLI + manually maintained `STATE.md` under equal token/model budgets.
- **Product Capabilities Delivered**:
  - Spaces + mounted plain local folders with restart continuity and zero re-explaining.
  - Neutral multi-model streaming (`@earendil-works/pi-ai`), fast lightweight turns (`<1.5s` first token, no tool bloat), visible token/cost tracking & per-task/daily spend cap.
  - Core Brain Trio: zero-LLM `SituationFrame` (`<= 1.5KB`), 6-section versioned `Living Synthesis`, de-nouned `TensionCard` cross-domain analogy, plus `Mandate` + `Deliberation` flip-condition invalidation (auto-revoking stale pending approvals).
  - Basic multimodal intake (images/screenshots, PDF text, CSV/tables) + reversible plain-folder writes with encrypted pre-image one-click undo (conflict-safe against external edits) + verifiable crypto-shredding forgetting + pre-send/no-echo secret safety.
  - Headless `apps/daemon` (restart reconciliation + persistent local KEK unlock) + full `apps/cli` + minimal debug view (strictly NOT final UI).
- **Explicit Non-Goals**: No formal `apps/web` React UI (waits for Track A-0 approval); no external coding CLIs/worktrees; no background LLM spending; no `silan-ime` pairing yet (contracts may reserve endpoints).
- **Falsification Gate ("算答错")**: Equal-budget blind evaluation on real anonymized `lev` + `silan-hq` corpora against raw CLI + `STATE.md`:
  1. Restart continuity & mid-course mandate flip (substantially less user re-explanation + 100% stale approval revocation);
  2. Zero-shared-keyword cross-domain analogy recall without forced/hallucinated matches;
  3. 3-act window-clear & model-switch relay (`>= 90%` key constraint retention);
  4. Guardrails (`<1.5s` lightweight turn, `<1,500t` lightweight tool schema, 0 plaintext bytes in SQLite/WAL/FTS5 after shred, 0 secret echo).
  - **Stop-loss**: If any blind-eval dimension loses to raw CLI, stop and repair the brain before opening `v0.3`.

### `v0.3` (Weeks 3–4) — Approved Agent OS UI, Unified Memory, Onboarding & `silan-ime` M5 Merge
- **Core Bet**: Deliver a clean, refined personal Agent OS that a real human opens every morning and stays on for 5+ consecutive days.
- **Product Capabilities Delivered**:
  - **Approved `apps/web` UI** (pixel-faithful to Lev-approved Track A-0 prototypes; desktop + mobile `<640px` responsive; single unified stream/workspace core; co-editing living notes with `base_revision` lock).
  - **60-Second Onboarding**: auto-detect local models/keys or 1-step key setup; drop any messy local folder to produce first living synthesis & action plan in Turn 1.
  - **Complete Unified Memory**: 5-scope isolation (`global / space / conversation / bot / botInSpace`), `L0/L1/L2` dynamic window scaling, long-note section catalog (zero silent truncation), anti-bloat triad (context pruning, archive evacuation, line-hash guarded revision), cost-capped idle consolidation, `memory_access_log` citations.
  - **Daily Cognitive Magic**: **D6** single-dimension comparison samples (capturing tacit space preferences), **"Half-Step Margin" (合页半步)** quiet event-driven margin notes (`<= 5%` idle budget, auto-archived after 2 ignores, zero popups), **Global `Cmd+K` Instant Search**, **Periodic Reflection View** (decisions made, validated/falsified assumptions, open commitments).
  - **`silan-ime` M5 New Pairing**: clean `apps/daemon` narrow-scope pairing (`ime:assist`, `ime:memory:write`, `ime:voice:transcribe`) + hardware-bound ES256 DPoP + Tier-B typing capture into memory/commitments over LAN & Tailscale (mobile browser also connects to same host).
  - **User-Visible Privacy/Permission/Audit Console** + **Encrypted Full Backup / Machine Restore / Open Markdown+JSON Export** + **Desktop Global Summon & Web Clipper** (prototype/extension).
- **Explicit Non-Goals**: No engineering code-review workbench; no multi-machine execution Nodes; no cross-person federation.
- **Falsification Gate**: 5 consecutive days of real dogfooding across desktop + mobile + `silan-ime`; full-surface entry walkthrough checklist 0 blockers; `>= 3` genuinely useful margin notes with 0 notification annoyance; WeChat/app commitments reliably captured & revocable; offline read/write degradation verified.

### `v0.4` (Weeks 5–6) — Deep Reasoning, Connectors, Multi-Machine Nodes & On-Demand Engineering Workbench
- **Core Bet**: Handle heavy multi-step research, real-world connectors, browser/coding delegation, and multi-machine execution without polluting the calm personal workspace.
- **Product Capabilities Delivered**:
  - **Deep Reasoning & Cost Amortization**: `plan_steps` assumption-tree replanning (auto-freeze invalidated downstream steps, keep valid prior work), unanchored heterogeneous blind review, `capability_cells` degradation-aware window rotation, error-terrain **verification budget amortization** (earn cheaper/faster checks via track record), shadow replay eval harness.
  - **Real-World Connectors**: **Email, Calendar, and 1-click mainstream MCP servers** (GitHub/Linear/Notion/etc.) + **Managed Browser (Playwright)** stopping at final submit/payment.
  - **Lightweight Personas & `@Mention`**: living skill-note personas + 3 intuitive authority tiers + cross-stream `@persona` with strict attention isolation and monotonic delegation (`depth <= 2`).
  - **On-Demand Engineering Workbench** (visible **ONLY** in code-repository-mounted spaces): reactive multi-wave coordinator wakeup, persistent work ledger outside history compaction, immutable `WorkCandidate`, live `steerWork` & same-branch rework, code-native 2-round sealed blind review, dual-repo fail-closed leak firewall, first coding SDK + tightened `bwrap` read-whitelist referee.
  - **Multi-Machine Nodes & Standby**: attach 2nd PC/VPS as execution Node; optional lightweight encrypted standby relay when main laptop sleeps; complete **Credential Vault** (`RuntimeCredentialLease` zero-disk env injection + 8-surface post-send secret scrub).
- **Explicit Non-Goals**: Not all 4 coding CLIs yet; no cross-person federation.
- **Falsification Gate**: `>= 3` real multi-step/browser/cross-machine tasks with mid-run revocation; falsified mid-step assumption replans with 0 re-run of valid prior steps; self-host 1 real `silan` repo change end-to-end; non-code spaces retain 0 engineering clutter.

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
- **Core Bet**: Replace raw CLIs and archived `silanold` permanently as Lev's primary daily OS.
- **Product Capabilities Delivered**:
  - `apps/desktop` thin wrapper (`<= 300` LOC, default Electron loading `apps/web` + local daemon + global voice/summon hotkey + system tray).
  - Read-only lossless importer from archived `silanold` (spaces, memories, notes only; zero legacy T3 state).
  - Multi-platform packaging (macOS / Windows / Linux / self-hosted VPS Docker), smooth data-safe auto-update, full-surface bilingual (`zh/en`) polish, accessibility & offline resilience pass.
- **Falsification Gate**: 14 consecutive days as primary daily driver across everyday notes, plain folders, `silan-ime`, and heavy engineering without regressing to raw CLI or `silanold`.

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
