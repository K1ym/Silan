# Sandbox & Referee Local Rules

- Real OS isolation uses Linux `bwrap --ro-bind ... --unshare-net` with whitelist-only `env` and pre/post `node_modules` SHA-256 fingerprinting.
- If `bwrap` is unavailable on a host platform, return `isolationMode: "degraded-audit-only"` explicitly—never claim OS isolation when degraded.
- Keep `computeHarnessClosureHash` covering `*.test.*`, `*testkit*`, `__mocks__`, `tsconfig*`, `vitest.config*`, and `package.json` (`scripts` + dependencies).
