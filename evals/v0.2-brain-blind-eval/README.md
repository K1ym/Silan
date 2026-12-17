# Silan `v0.2` Equal-Budget Blind Evaluation (`V-01`)

Reproducible 4-group comparative benchmark measuring **Silan `v0.2`** against an equal-token-budget baseline (**raw native CLI context + manually maintained `STATE.md`**).

## Quick Start

### 1. Local Deterministic Evaluation (Zero API Keys Required)
Runs all 4 groups end-to-end against real `apps/daemon`, Ring-0 `Microkernel`, `MemoryProjectionStore`, `LivingSynthesisStore`, `TensionCardStore`, `CognitiveRuntime`, `PlainFolderPort`, and `@earendil-works/pi-ai` `ModelPort`:

- **Transparency Note**: In offline `deterministic_local` mode (no cloud LLM API key present), Silan's side executes 100% live against real HTTP/SQLite/FTS5/Ring-0 storage using anonymized synthetic multi-domain corpora and `@earendil-works/pi-ai` `fauxProvider`, while the equal-budget `"Raw + STATE.md"` baseline is modeled by a deterministic simulator (`baseline.ts`). Live cloud model blind judging is explicitly reported as `SKIPPED_NO_API_KEY` (never fabricated).

```bash
npm run eval:v02
# Machine-readable JSON output:
npm run eval:v02 -- --json
```

### 2. Optional Live Cloud-Model Anonymized Blind Judge (`--live`)
Per `AGENTS.md` honesty rules, this suite **never fabricates live model judge scores** when API keys are absent. Once at least one provider key is configured (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, or `GEMINI_API_KEY`), run:

```bash
OPENAI_API_KEY=... ANTHROPIC_API_KEY=... npm run eval:v02 -- --live
```

Candidate outputs are cryptographically shuffled (`Candidate X` vs `Candidate Y`) before being evaluated by the judge model.

## The 4 Evaluation Groups & Hard Stop-Loss Bars

| Group | What Is Tested | Hard Bar |
| :--- | :--- | :--- |
| **G1** | 3 real consecutive Daemon restarts + out-of-band mounted folder edits + mid-course counter-evidence overturn | `0` background restatement turns; `100%` `RevokedPreDispatch` on stale pre-authorized effects; persistent KEK decrypts Ring-0 records |
| **G2** | 12 programmatically verified zero-shared-keyword cross-domain analogy pairs + 12 adversarial hard-negative distractors | Recall `>= 85%`; false-positive rate `<= 10%`; cross-space source anchors redacted by default |
| **G3** | 3-act window clear + Model A → Model B handoff (`Living Synthesis + L0` only) + counter-evidence partial overturn | `>= 90%` hard constraint & bilingual negation retention; Act 3 flip advances Ring-0 `authority_epoch` |
| **G4** | Full guardrail redlines | Lightweight turn `< 1500ms` & `< 1500t`; 0 volatile timestamps in static prefix; 0 plaintext bytes across Ring-0 records, SQLite/WAL/FTS5, preimages, Space metadata & space vault secrets post-shred (note: frozen Ring-0 `effects` 2PC audit journal retains historical filesystem paths for hash-chain integrity); 0 accidental secret echo; external file edit preserved + `.silan-conflict-undo-*` |
