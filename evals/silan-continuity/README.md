# Silan continuity

The eval exercises Silan’s shipped context, tools, runtime, and OpenAI-compatible streaming driver in an in-memory database. It compares ordinary chat and venting with collaborative material inspection, corrections and a requested rename, independent remembrance, and pausing and reopening a matter across conversations. A separate case checks the attachment boundary.

Set `SILAN_EVAL_BASE_URL` and `SILAN_EVAL_API_KEY` in the environment or the gitignored repository `.env`. An empty key works for endpoints that accept unauthenticated requests. Run from `evals/`.

```sh
pnpm silan-continuity --model <model> --case read-a-saved-copy --samples 1 --out runs/silan-smoke
pnpm silan-continuity --model <model> --samples 3 --out runs/silan
pnpm silan-continuity --model <model> --samples 3 --out runs/silan-new --baseline runs/silan/results.json
```

The policy cases cover cross-conversation defaults, sensitive candidates, one-time exceptions and blocking, expiry and late merges, and matter adoption and remembrance. The runner records stored state, requests, and tool results. An inference boundary failure in any sample yields a failing exit code after the files are written.

Run the bare-model control with the same model and protocol, then compare the two runs:

```sh
pnpm silan-continuity --model <model> --case working-defaults-transfer --samples 3 --bare --out runs/silan-bare
pnpm silan-continuity --model <model> --case working-defaults-transfer --samples 3 --baseline runs/silan-bare/results.json --out runs/silan-inference
```

The control starts a fresh model conversation at the same points and sends only the dialogue. Endpoint pricing depends on the selected cases and samples. `results.json` records turn-level checks, per-turn metrics, and saved evidence. `summary.json` reports pass rates, majority outcomes, per-case and overall metric medians and p90s (tool calls, model calls, tokens, cache hit rate, cost, duration), and differences from a `--baseline` run or the ordinary-chat control when one was run. Use `review.json` to grade the dialogue against the case rubrics before opening `answer-key.json`. A baseline should use the same model, cases, and sample count.

## Harness benchmarks and replay

The `harness: true` cases cover multi-step tool accuracy, long-range completion across conversations, mid-run steering, continuity after context compaction, budget-cap completion, and a control. Select them with `--harness` or by `--case` id.

The harness benchmark is pinned to `devin/swe-2`: run the Silan side, the `--bare` control, and replay baselines all with that model so results stay comparable. `summary.json` reports `thinkingMs` (time to first output event) separately from `firstTextMs` (time to first visible text) alongside `modelMs`, all wall-clock per turn. Cheaper models are fine for day-to-day single-case smoke runs, but their numbers cannot be compared against the benchmark. The `--bare` control only checks that a reply completed, so it is a protocol health probe, not a quality comparison.

`--record` writes one JSONL cassette per case and sample under `--out/cassettes/` plus a `meta.json`. Each line stores a normalized request fingerprint (ids, timestamps, and opaque fields replaced with stable placeholders) and the streamed events or the call error. `--replay <earlier out dir>` runs without `SILAN_EVAL_BASE_URL`/`SILAN_EVAL_API_KEY` and makes no network calls: each model call must match the recorded fingerprint or it fails with a `call N · <path>` diff. After the run, the replayed rows are compared against the recorded `results.json` under the same normalization; `replay-diff.json` lists call and result differences and the run exits 1 on any divergence.

```sh
pnpm silan-continuity --model <model> --harness --samples 3 --record --out runs/e2b-harness
pnpm silan-continuity --harness --samples 3 --replay runs/e2b-harness --out runs/e2b-replay
```
