# Silan Clean-Room Tech Stack & Architecture Contracts

> **Status**: Verified baseline (2026-12-17). Zero `@t3tools/*` imports; zero GPL/commercial-lock core dependencies; every external library wrapped behind a thin local Port.

---

## 1. Monorepo Package Layout & Strict One-Way DAG

All source files under `packages/*/src/**/*.ts` obey the automated `<= 600 LOC` ratchet and one-way import gate (`tests/boundary.test.ts`).

```text
silan/
├─ packages/
│  ├─ kernel/      [Ring-0]   Frozen (v0.1 → v0.1.1). V/A/R/E/P microkernel. Zero npm deps, zero business terms.
│  ├─ vm/          [Ring-1]   Frozen. 7+1 closed combinators + non-blocking taps. Depends ONLY on kernel.
│  ├─ sandbox/     [Ring-2s]  bwrap/unshare read-only referee, env whitelist, harness closure hashing.
│  ├─ contracts/   [Shared]   Canonical Zod v4 schemas (Space, Mandate, Deliberation, Memory, IME-M5, RPC).
│  ├─ secrets/     [Ring-1.5] Persistent local 0600 KEK unlocker, CredentialVault, RAM RuntimeCredentialLease, OutputRedactor.
│  ├─ memory/      [Ring-1.5] Rebuildable 5-scope memory projection, FTS5, L0/L1/L2 budgeter, note section index, access log, shred subscriber.
│  ├─ notes/       [Ring-1.5] Canonical block-note store (base_revision lock, block authorship, Markdown export; zero UI deps).
│  ├─ cognition/   [Ring-1.5] SituationFrame, LivingSynthesis, TensionCard, Deliberation, Commitment, PlanSteps, 3-beat runtime, Margin Notes, Trust Amortization.
│  └─ ports/       [Ring-2]   Thin ExecutorPorts: pi-ai model gateway, plain-folder 2PC + encrypted pre-image, Codex/Claude/Pi/Antigravity, Playwright, MCP, connectors.
├─ apps/
│  ├─ daemon/      [Host]     Single-authoritative daemon (Hono HTTP + ws + restart reconciliation + narrow-scope pairing/IME-M5 + Node dispatch).
│  ├─ cli/         [Entry 1]  Headless terminal client for v0.2 OS verification & blind evals.
│  ├─ web/         [Entry 2]  Responsive desktop + mobile UI (React 19 + Vite 8 + Tailwind 4). LOCKED until Track A-0 prototypes are approved by Lev.
│  └─ desktop/     [v1.0]     <= 300 LOC thin shell (default Electron) wrapping apps/web + local daemon + global hotkey/tray.
└─ evals/          [Verify]   Equal-budget blind evals (vs raw CLI + STATE.md) + continuity/secret/erasure/lightweight regressions.
```

**Strict Dependency Order (enforced by CI boundary test)**:
`kernel` → `vm` → `contracts` → `secrets` → `memory` → `notes` → `cognition` → `ports` → `apps/daemon` → `apps/{cli,web,desktop}`.
- `packages/cognition` and `packages/memory` never import `node:fs`, `node:http`, or `node:child_process` directly.
- `apps/web` never touches SQLite or local executors directly; all calls flow through typed `contracts` to `apps/daemon`.

---

## 2. Ring-0 Truth vs. Ring-1.5 Projection Integration Contract

To prevent Ring-0 cryptographic erasure from conflicting with fast Ring-1.5 relational/FTS5 queries:

1. **Ring-0 owns Truth, Authority, Budgets, Effects & Erasure**:
   - Truth anchors, V-chain commitments, `authority_epoch`, resource reservations, 2PC effect state, and `compartment_id` / `dek_id` lifecycle live exclusively in `packages/kernel` (zero business terms).
2. **Ring-1.5 owns Rebuildable Business Projections**:
   - `memory_entries`, `memory_fts`, `memory_note_index`, `memory_access_log`, `living_synthesis`, `tension_cards`, `situation_frame`, and `commitments` live in Ring-1.5 tables, tagged with their governing `compartment_id`.
   - When Ring-0 executes `shredCompartment` / `tombstone`, Ring-1.5 handles the deterministic hook in the **same atomic transaction**: hard-deleting matching projection rows, running `INSERT INTO memory_fts(memory_fts) VALUES('optimize')`, and selectively invalidating affected conversation checkpoints.

---

## 3. Verified External Dependencies & Replacement Boundaries

| Concern | Selected Package & License | Rationale | Replacement Boundary |
| :--- | :--- | :--- | :--- |
| Schema & Validation | `zod` (v4, MIT) | Unified runtime validation, RPC contracts, and LLM tool schemas | Zero Effect-TS framework lock-in |
| Daemon HTTP + Realtime | `hono` + `ws` (MIT) | Thin, fast, zero-magic transport for web, mobile, IME, and Nodes | Routes stay thin adapters over `packages/*` |
| Multi-Provider LLM (`S1/S2`) | `@earendil-works/pi-ai` (MIT) | Unified streaming, thinking effort, prompt-cache accounting, cost telemetry across providers | Wrapped in `ModelPort`; official `openai` / `@anthropic-ai/sdk` / `@google/genai` (Apache-2.0) kept as direct fallback |
| Local Storage & Search | Node.js built-in `node:sqlite` + FTS5 (`sqlite-vec` MIT/Apache optional later) | Zero native C++ build fragility; clean WAL/VACUUM/secure_delete control | Phase 1 uses FTS5 + decay + structural predicates; reserve `memory_embeddings` table without bundling ONNX |
| Heavy Executors (`v0.4–v0.5`) | `@openai/codex-sdk` (Apache-2.0), `@earendil-works/pi-coding-agent` (MIT), `@agentclientprotocol/sdk` (Apache-2.0), `@playwright/mcp` (Apache-2.0), `@modelcontextprotocol/sdk` (MIT) | Official/clean SDKs behind `ExecutorPort`; **note**: `@anthropic-ai/claude-agent-sdk` uses commercial terms—bridge via optional CLI subprocess, never hard-coupled core dep | External CLIs become optional heavy tools once `S2` ships in `v0.5` |
| Frontend (`apps/web`, post-prototype approval) | `react` 19 + `vite` 8 + `tailwindcss` 4 + `@tiptap/core` (MIT) + `@codemirror/state` (MIT) | MIT-clean, lightweight, full visual craft control | Canonical note data stays in `packages/notes`; editor is a swappable view; create `apps/web/AGENTS.md` once prototypes are approved |
| Frontend State & Server Cache (`apps/web`) | `@tanstack/react-query` (MIT) + `zustand` (MIT) | Eliminates hand-rolled `useEffect` fetch caches, ad-hoc pub/sub stores, and unnecessary heavy stream frameworks (e.g., RxJS) | All daemon calls still go through typed `packages/contracts`; no direct SQLite/executor access |
| Frontend UI Primitives & Lists (`apps/web`) | `@base-ui/react` or `radix-ui` (MIT) + `@tanstack/react-virtual` (MIT) | Battle-tested accessible dialogs/popovers/menus/focus traps and high-density virtualized timelines | Headless primitives styled purely via Tailwind 4 tokens |
| Frontend Realtime & SSE (`apps/web`) | `partysocket` (MIT) + `eventsource-parser` (MIT) | Reliable WS reconnection/backoff and spec-compliant SSE framing | Paired with Silan's monotonic cursor catch-up protocol (`WsHub`) |
| Desktop Thin Shell (`v1.0`) | Default **Electron** (MIT), decoupled over HTTP/WS | Daemon is Node.js; Electron avoids cross-OS WebView/IME bugs (Tauri 2) and dual sidecar signing | Shell `<= 300` LOC; replaceable without touching daemon or web |

### 3.1 Commodity Adoption Defaults (Outside Ring-0/1)

> **Policy (Approved by Lev, 2026-12-19)**: Ring-0 (`packages/kernel`) and Ring-1 (`packages/vm`) remain strictly zero-dependency. New code in Ring-1.5 / Ring-2 / CLI MUST adopt these defaults (or an equivalent permissive-licensed library approved in the Plan's **Build vs. Adopt** table). Existing pre-policy modules (`clipper/html-extract.ts`, `clipper/ssrf-guard.ts`, `ime/dpop.ts`, `notes/markdown.ts`, `cognition/regex-guard.ts`, `cli/argv.ts`) are migrated only in dedicated tasks—never via drive-by rewrites.

| Commodity Concern | Default Package & License | Notes |
| :--- | :--- | :--- |
| JWT / JWS / DPoP (`RFC 7515/9449`) | `jose` (MIT, zero-dep) | Avoid hand-rolled base64url/JWS parsers and signature plumbing |
| HTML Extraction & HTML→Markdown | `@mozilla/readability` (Apache-2.0) + `linkedom` (ISC) + `turndown` (MIT) | Avoid hand-rolled entity decoders and tag scanners |
| Markdown Parsing / AST | `marked` or `remark-parse` (MIT) | Prefer real AST/lexer over line-by-line regex parsers |
| IP / CIDR Classification & Safe HTTP | `ipaddr.js` (MIT) + `undici` custom `Dispatcher` (MIT) | Avoid custom IPv4/IPv6 bitmask tables and redirect loops |
| CLI Argument Parsing | Node.js built-in `node:util` `parseArgs` (or `citty` / `commander`, MIT) | Avoid manually maintained flag sets |
| Safe User Pattern Matching | Exact/prefix/FTS5 predicates first; `redos-detector` (MIT) or `re2` (BSD) if user regex is required | Avoid hand-rolled static ReDoS analyzers |

---

## 4. `silan-ime` M5 New Pairing Contract (Decoupled from Legacy T3)

`K1ym/silan-ime` (Android M1–M4 complete) pairs directly with the clean-room `apps/daemon` over narrow-scope hardware-bound auth:
- **Preserved unchanged on IME side**: 3 narrow scopes (`ime:assist`, `ime:memory:write`, `ime:voice:transcribe`), 4 semantic SSE tasks on `POST /api/ime/assist` (`rewrite | complete | ask_silan | voice_polish` returning `delta / done(citations) / error`), `GET /api/ime/health`, `POST/DELETE /api/ime/events`, `POST /api/ime/disconnect`, hardware-bound AndroidKeyStore ES256 P-256 DPoP signing, and QR URL shape (`<origin>/pair#token=<oneTimeToken>`).
- **Clean-room Daemon implementation**: `apps/daemon` issues one-time pairing tokens backed by Ring-0 attenuated `CapToken` (strictly scoped to `ime:*`, zero filesystem/shell/full-memory rights) with instant revocation via `authority_epoch` / session revoke and optional compartment shred. Transport starts with LAN + Tailscale, then adds optional account-free standby relay.
