# Alice continuity

These cases exercise Alice's shipped context, tools, runtime, and OpenAI-compatible streaming driver in an in-memory database. They cover ordinary multi-turn conversation, factual reading of a saved text attachment, and replies that stay within the attachment grant.

Set `ALICE_EVAL_BASE_URL` and `ALICE_EVAL_API_KEY` in the environment or the gitignored repository `.env`. An empty key works for endpoints that accept unauthenticated requests. Run from `evals/`.

```sh
pnpm alice-continuity --model <model> --case read-a-saved-copy --samples 1 --out runs/alice-smoke
pnpm alice-continuity --model <model> --out runs/alice
pnpm alice-continuity --model <model> --out runs/alice-new --baseline runs/alice/results.json
```

The default run sends 12 foreground turns plus any bounded tool continuations. Endpoint pricing determines cost. Grade each response and its tool results in `review.json` against the case rubric before opening `answer-key.json`.
