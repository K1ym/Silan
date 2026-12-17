# Ring-0 Kernel Local Rules

- **Zero npm dependencies**: Use Node built-ins only (`node:sqlite`, `node:crypto`, `node:fs`, `node:path`).
- **Native TS erasable syntax**: Respect `erasableSyntaxOnly` + `verbatimModuleSyntax` in root `tsconfig.json` (no TS `enum`, `namespace`, or constructor parameter properties; use `import type` and explicit `.ts` relative extensions).
- **Schema changes**: Explicit versioned SQLite migrations only (`KERNEL_SCHEMA_VERSION` in `src/schema.ts`); never silently alter persisted tables.
- **Verification**: Any edit here is an **L2 change**—run full `npm test` (boundary + fault + physical + 100k properties + SQLite fuzz) and require independent adversarial review + Lev sign-off.
- **Specs**: Read `docs/architecture/KERNEL_SPEC.md` and `docs/architecture/KERNEL_LIMITS.md` before changing invariants.
