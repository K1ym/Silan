# Ring-2 Ports Local Rules

- **Thin adapters over mature libraries**: Never hand-roll parsers (HTML/Markdown), protocols/crypto (JWT/JWS/DPoP), IP/CIDR classifiers, or streaming framers when a verified permissive-licensed package exists in `docs/architecture/TECH_STACK.md`.
- **Replaceable boundary**: Wrap every external SDK/library behind a typed local Port interface so callers in `packages/cognition` and `apps/daemon` never depend on vendor internals directly.
- **License & clean-room gate**: Only MIT / Apache-2.0 / ISC / BSD packages in core deps; never import `@t3tools/*` or commercial-locked SDKs (e.g., `@anthropic-ai/claude-agent-sdk`).
- **Exemption rule**: Any new `> 100 LOC` custom commodity utility here requires an explicit **Build vs. Adopt** exemption approved in the Plan before implementation.
- **No drive-by rewrites**: Existing pre-policy modules (`clipper/html-extract.ts`, `clipper/ssrf-guard.ts`, `ime/dpop.ts`) stay untouched unless scoped to a dedicated migration task.
