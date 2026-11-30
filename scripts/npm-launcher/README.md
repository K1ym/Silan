# @eremion/silan

Self-contained CLI and headless server launcher for **[Silan](https://silan.io)** — a local-first AI companion and coding workbench for macOS, Windows, and Linux.

On first run, `@eremion/silan` downloads and verifies the standalone `silan` executable for your OS and architecture from [GitHub Releases](https://github.com/K1ym/Silan/releases).

## Quick start

```bash
# Run directly without global installation
npx @eremion/silan@latest

# Or install globally
npm install -g @eremion/silan
silan
```

## Common commands

- `silan` / `silan serve` — Start the local Silan server and web UI
- `silan connect` — Link this computer to your [Silan Connect](https://app.silan.io) account
- `silan pair` — Mint a one-time pairing URL for a browser or another Silan client
- `silan update` — Update the cached Silan runtime

## Links

- Website: <https://silan.io>
- Web app: <https://app.silan.io>
- Source & issues: <https://github.com/K1ym/Silan>
- License: MIT
