# Thread titles

Generates thread or Silan topic titles for real conversation shapes with the server's title generator, then sets each new title against the old one for a blind review.

## Run

```sh
cd evals
pnpm thread-titles --model <codex model> --out runs/titles
pnpm thread-titles --model <codex model> --out runs/titles-new --baseline runs/titles/results.json
```

To run against a Silan model endpoint (`SILAN_EVAL_BASE_URL` and `SILAN_EVAL_API_KEY` in the environment or repo root `.env`) in Silan's post-first-reply flow:

```sh
cd evals
pnpm thread-titles --provider silan --first-reply --model <silan model> --out runs/silan-titles
```

- `--provider codex` (default) uses your local Codex login, like the server does. `--provider silan` uses `SILAN_EVAL_BASE_URL` and `SILAN_EVAL_API_KEY` (with optional `--protocol chatCompletions|responses`).
- `--case <id>` limits the run to one case. Repeat the flag for multiple cases.
- `--initial` titles from the first user message only, as a new T3 thread does.
- `--first-reply` titles from the formatted user + assistant exchange with no previous title, as Silan auto-titling does after her first reply.
- A run writes `results.json` (titles and latency), `review.json` (titles A and B in random order, with a rubric), and `answer-key.json`. Score `review.json` before you open `answer-key.json`.

## Add a case

Add an entry to `cases.ts` with an `id`, a `source`, the thread `messages`, the `previousTitle`, an optional `projectTitle`, optional `instructions` (the Thread title instructions setting), and a `rubric` that says what a good title names.
