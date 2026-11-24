# Silan product font subsets

Self-hosted Latin + numeric + punctuation `.woff2` subsets (SIL Open Font License 1.1, ~46 KB combined) resolving the typography rule in `docs/silan/parts-spec.md` §2 without bundling CJK fonts or impacting workbench performance:

- `outfit-latin.woff2` (~31.5 KB, variable weight `400 500`): for Silan's own page headings, counts, dates, and Onboarding cover/headers (`--font-silan-display`).
- `ibm-plex-mono-latin.woff2` (~14.3 KB, weight `400`): for `12px` `+0.12em` uppercase/code metadata tags on Silan pages (`--font-silan-mono`).
- Body copy, all CJK glyphs, chat messages, workbench threads, diffs, and terminals stay strictly on the system font stack (`--font-sans`, `--font-mono`).
