# Silan product font subsets

Self-hosted Latin + numeric + punctuation `.woff2` subsets (SIL Open Font License 1.1, ~46 KB combined) used on Silan's own pages per `docs/silan/parts-spec.md` §2:

- `outfit-latin.woff2` (~31.5 KB, variable weight `400 500`): `--font-silan-display` (`"Outfit", var(--font-sans)`), used on Silan's own pages (Onboarding, Memory, Inbox, Bot, Group, Project, and unified Settings stats) for page headings, stat counts, and dates; CJK glyphs fall back to `--font-sans` via `unicode-range`, and standard component numbers keep system `tabular-nums`.
- `ibm-plex-mono-latin.woff2` (~14.3 KB, weight `400` only): `--font-silan-mono` (`"IBM Plex Mono", var(--font-mono)`), used on Silan's own pages for `12px` metadata tags, counts, and short branch/model codes. Never apply `font-weight: 500` or `600` (prevents synthetic faux-bold), and avoid decorative all-caps English badges on onboarding or feature cards.
- Body copy, all CJK glyphs, chat messages, notes body, and workbench views (editor, diff, terminal) stay strictly on the system font stack (`--font-sans`, `--font-mono`).
