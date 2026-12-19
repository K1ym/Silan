# Silan Product Capability Map

> **Audience**: Product owner (Lev), design/prototype threads, and control threads evaluating whether engineering work actually delivers user value.
> **Rule**: Plain factual language only—zero marketing hype, zero internal architecture jargon on user-facing surfaces.

---

## 1. Product Identity

Silan is a **local-first personal Agent OS for everyone**—built for writers, learners, shop owners, marketers, designers, illustrators, parents, product managers, and developers alike—that governs your **context** and **execution**:
- Calm, domain-neutral workspace for everyday thinking, writing, planning, and local folder work (specialized domain tools appear strictly on demand, never forced onto universal views);
- Compounding personal brain that remembers *why* you decided something, not merely what you said;
- Multi-AI neutral orchestrator that coordinates multiple models, devices, and specialized agents on real files;
- Sovereign personal representative that collaborates with teammates and other people's Silan instances without leaking private context.

---

## 2. Eight Core Product Pillars

### Pillar 1 — Unified Calm Workspace & Living Artifacts (New OS Interaction Paradigm)
- **Not a chat-window clone**: Redesign interaction paradigm and information hierarchy (Track A-0, prototypes approved by Lev before React code) so four first-class realities coexist cleanly: *living work/artifacts*, *concurrent running agents*, *commitments & pending approvals*, and *fluid dialogue*.
- **Co-editable living notes + plain local folders**: Work directly inside existing user folders (PDFs, spreadsheets, docs, images, code) and co-edit notes without overwriting human edits (`base_revision` locking).
- **Act-first reversible / 1-card irreversible**: Internal reversible edits execute immediately with 1-click conflict-safe undo; external/money/irreversible actions advance to the last inch and present one clean confirmation card.
- **Preference Calibration Samples** (optional preference feature): When intent is hard to verbalize ("feels off"), present 2–3 single-dimension contrast samples to choose from and persist the revealed tacit preference inside that specific space.

### Pillar 2 — Compounding Cross-Context Brain
- **Zero re-explaining**: Tracks active progress, recent file edits, open blockers, and per-space style across restarts, devices, and model switches.
- **Judgment lineage & flip alerts**: Records rejected alternatives, supporting evidence, and explicit flip conditions; when new facts break an earlier assumption, alerts you and auto-revokes stale undispatched approvals.
- **Zero-keyword cross-domain recall**: Recognizes structural analogies across unrelated spaces without shared keywords; stays silent when no genuine match exists.
- **Quiet Margin Notes**: Event-driven quiet margin annotations triggered on draft close, new folder material, or review date—never edits main drafts, never pops up, auto-archives after 2 ignores (UI interaction requires dedicated calm design in Track A-0).
- **White-box, governable, archive-and-wake memory**: Visible citations per turn, clear ownership across Spaces and Bots, instant edit/archive/de-weight to keep active context clean (formalized forgetting: dormant by default and wakeable on demand, never destructive data loss), with physical cryptographic shredding reserved strictly for explicit sensitive-data/secret destruction.

### Pillar 3 — Omni-Entry Capture & Multi-Device Continuity
- **60-second onboarding**: Auto-detect available models/keys; drop a messy folder in Minute 1 to get a usable living plan immediately.
- **Silan IME (`K1ym/silan-ime` M5)**: Standalone offline Rime + on-device streaming voice keyboard that comes alive when paired via narrow-scope hardware-bound QR pairing—app-aware voice polish, context-aware completion, select-to-rewrite, in-box "Ask Silan" with memory citations, and automatic capture of verbal/chat commitments (excluding password/banking fields; sync opt-in; instant revoke).
- **Desktop global summon & web clipper**: Call Silan from any desktop app (quick ask, rewrite selection, global voice-to-text, clip webpage/text directly into a space).
- **Mobile & sleep continuity**: Responsive mobile web connects to the same host; optional lightweight encrypted standby relay holds notifications/captures when the main desktop sleeps.

### Pillar 4 — Multimodal Understanding, Search & Cost Sovereignty
- **Native multimodal intake**: Screenshots/images, long PDFs, spreadsheets/CSVs, voice memos/meeting transcripts.
- **Global instant search (`Cmd+K`)** across conversations, living notes, local file summaries, memories, commitments, and past deliberations.
- **Periodic reflection review**: Weekly/project digest of key judgments, assumptions validated or overturned, and open commitments—turning daily work into human cognitive growth.
- **Transparent routing & spend guardrails**: Automatic light/heavy model routing, clear token/cost ledger per space/task, daily spend caps, and graceful offline/rate-limit degradation.

### Pillar 5 — Neutral Multi-AI Relay, First-Class Bots & Kernel-Backed Clean-Room Isolation
- **Zero vendor lock-in**: Mix API keys and pluggable agent harnesses (e.g., `Codex`, `Claude Code`, `Pi`, `Antigravity`, or custom harness slugs); switch providers mid-task without losing memory, judgment history, or file progress.
- **First-Class Bots under one All-Knowing Silan Brain**: Bots stand alongside Spaces as first-class citizens with dedicated Ring-0 compartments, distinct personas, preferred models/harnesses, private long-term memory, and a calm **Bot Home** (neither a bloated ERP console nor a cramped config sheet). Start every Space zero-friction with Silan Brain alone, summon any Bot via `@Bot` on demand, and let the All-Knowing Brain govern cross-boundary disclosure and attenuated permissions downward.
- **External-grounded heterogeneous multi-bot collaboration & Kernel-Backed Clean-Room Isolated Runs**: Multi-bot tasks stay grounded via real external evidence (files, browser captures, script/test runs, plus domain-agnostic advisory `verifyHint` drift alerts), heterogeneous models/harnesses, and Ring-0 turn/budget ceilings—never empty AI group-chat theater. The timeless OS primitive **Kernel-Backed Clean-Room Isolated Run (`sealed_runs` / `cmp_isolated_*`)** provides ephemeral Ring-0 compartments (`sensitive: true, indexInFts: false`), fresh `attenuateCap` read-only closures, configurable identity/path masking, optional seal-before-reveal (default auto-shred of raw input & mapping upon reveal), non-broadcasting spend accounting, recoverable parent-child cascade shred, and byte-identical non-interference. **Blind review, anonymous resume screening, devil's advocate, and fresh-eyes reader** sit cleanly as user-customizable Space recipes / guided templates on top of this general primitive—never a hardcoded engineering-only feature—with trust amortization over time.

### Pillar 6 — Real-World Execution, On-Demand Code Support & Team Repeatable Playbooks
- **Self-hosted 80% daily loop (`S2`)**: Deep reading, script recalculation, and multi-document updates work cleanly even with zero external CLIs installed.
- **Real-world connectors & browser delegation**: Email, Calendar, mainstream MCP tools, and managed Playwright browser (stopping before final submission/payment).
- **On-demand Code & Pluggable Remote Compute Support**: Appears **only** inside spaces with code/compute capabilities enabled (`isCodeSpace` preserved as a backward-compatible field while moving toward composable Space capabilities): syntax-highlighted Diff, Space-configurable verification & clean-room review recipes, pluggable remote compute gates, and leak-checked fast-forward merge—subservient to personal Agent OS calm, never turning Silan into a heavy multi-agent IDE console.
- **Multi-machine Nodes**: Route heavy runs from phone/laptop to desktop/VPS execution nodes.
- **High-difficulty repeatable Playbooks & Small-Team Shared Spaces**: Turn recurring complex workflows into adaptive reusable Playbooks; 3–5 person teams share a Space, Playbooks, and acceptance standards while every member's private memory stays strictly personal.

### Pillar 7 — Commitments, Privacy Console & Credential Vault
- **Bidirectional Commitment Ledger**: Unified tracking of "promised by me" and "owed to me" across 4 postures (*drive / watch / prep-to-last-inch / witness-only*); surfaces only on real change or deadline.
- **User-visible Privacy & Audit Console**: One clear view of every connected device, IME, persona, and external tool—what memories they accessed, what files they touched, one-click revoke, and one-click erase.
- **Zero-plaintext Credential Vault**: Dedicated secure cards or external secret refs; pre-send secret interception; honest rotation warning + full local scrub if pasted by mistake; local secrets never sync off-machine.
- **Data sovereignty**: One-click encrypted backup, lossless machine restore, and open Markdown+JSON export at any time.

### Pillar 8 — Cross-Person Agent OS Collaboration
- Sovereign agent-to-agent coordination between independent Silan users (proposals, material handoffs, acceptance receipts, obligation tracking, dispute resolution).
- Strict sovereignty firewall: peer messages enter as untrusted external claims (`peer_asserted`), private spaces remain invisible, and outbound sharing enforces minimum disclosure.

---

## 3. Product Promise ↔ Kernel Guarantee Alignment

| User-Visible Product Promise | Underlying Enforced Mechanism |
| :--- | :--- |
| "Archived or paused context stays out of my way, yet can be woken on demand (and explicit sensitive-data destruction truly purges)" | Archive/decay active-context governance for everyday hygiene; Ring-0 compartment crypto-shredding + atomic Ring-1.5 projection purge reserved for explicit irreversible secret/NDA destruction |
| "Reversible edits happen immediately and never clobber my manual edits" | Ring-0 2PC atomic staging + encrypted pre-image snapshot + CAS `.silan-conflict-*` |
| "If I change my mind, pending actions stop immediately" | Mandate flip advances Ring-0 `authority_epoch` + `v0.1.1` lease/hash/state checks |
| "My keyboard helps everywhere without seeing my PC files or private vault" | Narrow `ime:*` capabilities + hardware-bound ES256 DPoP + instant revocation |
| "Heavy agents and self-hosting won't leak private docs or corrupt main" | Isolated worktrees + `bwrap` read-only referee + outbound leak firewall + RAM-only credential leases |
| "The interface stays refined, calm, and coherent" | Track A-0 paradigm redesign + Lev prototype approval gate before React code |
