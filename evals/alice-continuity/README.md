# Alice continuity

The eval exercises Alice’s shipped context, tools, runtime, and OpenAI-compatible streaming driver in an in-memory database. It compares ordinary chat and venting with collaborative material inspection, corrections and a requested rename, independent remembrance, and pausing and reopening a matter across conversations. A separate case checks the attachment boundary.

Set `ALICE_EVAL_BASE_URL` and `ALICE_EVAL_API_KEY` in the environment or the gitignored repository `.env`. An empty key works for endpoints that accept unauthenticated requests. Run from `evals/`.

```sh
pnpm alice-continuity --model <model> --case read-a-saved-copy --samples 1 --out runs/alice-smoke
pnpm alice-continuity --model <model> --samples 3 --out runs/alice
pnpm alice-continuity --model <model> --samples 3 --out runs/alice-new --baseline runs/alice/results.json
```

The policy cases cover cross-conversation defaults, sensitive candidates, one-time exceptions and blocking, expiry and late merges, and matter adoption and remembrance. The runner records stored state, requests, and tool results. An inference boundary failure in any sample yields a failing exit code after the files are written.

Run the bare-model control with the same model and protocol, then compare the two runs:

```sh
pnpm alice-continuity --model <model> --case working-defaults-transfer --samples 3 --bare --out runs/alice-bare
pnpm alice-continuity --model <model> --case working-defaults-transfer --samples 3 --baseline runs/alice-bare/results.json --out runs/alice-inference
```

The control starts a fresh model conversation at the same points and sends only the dialogue. Endpoint pricing depends on the selected cases and samples. `results.json` records turn-level checks and saved evidence. `summary.json` reports pass rates, majority outcomes, and differences from the ordinary-chat control when it was run. Use `review.json` to grade the dialogue against the case rubrics before opening `answer-key.json`. A baseline should use the same model, cases, and sample count.
