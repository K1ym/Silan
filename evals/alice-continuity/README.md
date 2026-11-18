# Alice continuity

The eval exercises Alice’s shipped context, tools, runtime, and OpenAI-compatible streaming driver in an in-memory database. It compares ordinary chat and venting with collaborative material inspection, corrections and a requested rename, independent remembrance, and pausing and reopening a matter across conversations. A separate case checks the attachment boundary.

Set `ALICE_EVAL_BASE_URL` and `ALICE_EVAL_API_KEY` in the environment or the gitignored repository `.env`. An empty key works for endpoints that accept unauthenticated requests. Run from `evals/`.

```sh
pnpm alice-continuity --model <model> --case read-a-saved-copy --samples 1 --out runs/alice-smoke
pnpm alice-continuity --model <model> --samples 3 --out runs/alice
pnpm alice-continuity --model <model> --samples 3 --out runs/alice-new --baseline runs/alice/results.json
```

The default run sends 39 foreground turns plus bounded tool continuations. Endpoint pricing determines cost. `results.json` records turn-level checks and saved evidence. `summary.json` reports pass rates, majority outcomes, and differences from the ordinary-chat control when it was run. Use `review.json` to grade the dialogue against the case rubrics before opening `answer-key.json`. A baseline should use the same model, cases, and sample count.
