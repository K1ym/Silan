# Silan docs

This directory holds Silan documentation, organized by audience:

- `docs/user/` — task-focused guides for people using Silan.
- `docs/operations/` — setup, deployment, release, and debugging runbooks for maintainers and self-hosters.
- `docs/internals/` — architecture notes, invariants, and design rationale for contributors.

## Using Silan

### Getting started

- [Install & first launch](./user/install.md)
- [Welcome & first-run setup](./user/welcome-page.md)
- [Updating Silan](./user/updating.md)
- [FAQ](./user/faq.md)

### Working with Silan

- [Spaces & mounts](./user/spaces.md)
- [Notes](./user/notes.md)
- [Delegation, autonomy & Needs you](./user/silan-delegation.md)
- [Bots & groups](./user/bots-and-groups.md)
- [Silan Connect](./user/silan-connect.md)

### Remote access, privacy & system

- [Remote access & direct pairing](./user/remote-access.md)
- [Silan Connect troubleshooting](./user/t3-connect-troubleshooting.md)
- [Privacy & product usage data](./user/telemetry.md)
- [Managed policy](./user/managed-policy.md)
- [Open-source licenses](./user/open-source-licenses.md)

### Coding workbench & providers

- [Messages and context](./user/composer.md)
- [Working with threads](./user/thread-sidebar.md)
- [Permission modes](./user/permission-modes.md)
- [Terminal history](./user/terminal.md)
- [Source control](./user/source-control.md)
- [Project settings](./user/project-settings.md)
- [Portable handoffs](./user/portable-handoffs.md)
- [Outside agents (MCP)](./user/outside-agents.md)
- [Usage and limits](./user/usage.md)
- [Text generation models](./user/text-generation.md)
- [Voice input](./user/voice-input.md)
- [Appearance and themes](./user/appearance.md)
- [Keyboard shortcuts](./user/keybindings.md)
- [Keyboard focus](./user/keyboard-focus.md)
- [SnapShots](./user/snap-shot.md)
- [Devices](./user/devices.md)
- [Visual replies](./user/html-renders.md)
- [Prompt links](./user/prompt-links.md)
- [Import browser sessions](./user/browser-import.md)
- [Activity log](./user/activity-log.md)
- [Question attachments](./user/question-attachments.md)
- Provider guides: [Codex](./user/providers-codex.md) · [Claude Code](./user/providers-claude.md) · [Cursor](./user/cursor.md) · [OpenCode](./user/providers-opencode.md) · [Antigravity](./user/providers-antigravity.md) · [Kiro](./user/providers-kiro.md) · [Pi](./user/providers-pi.md) · [Muse Code](./user/providers-muse.md) · [fx](./user/providers-fx.md) · [ACP](./user/providers-acp.md)

---

## Working on Silan

Start with the [development runbook](./operations/development.md) and
[upstream sync guide](./upstream.md).

Internal notes preserve architectural decisions, constraints, and implementation traps that the
source alone does not explain. Most code changes do not need an internal documentation update. Follow the
[documentation rules](../AGENTS.md#documentation) before adding one.

- [Architecture overview](./internals/overview.md)
- [Glossary](./internals/glossary.md)
- [Testing](./internals/testing.md)
- [Effect services](./internals/effect-services.md)
- [Connection runtime](./internals/connection-runtime.md)
- [Providers](./internals/providers.md)
- [Adding a provider](./internals/adding-a-provider.md)
- [Pull request file revisions](./internals/pull-request-file-revisions.md)
- [Model classification](./internals/model-manifest.md)
- [Remote environments](./internals/remote.md)
- [Server updates](./internals/server-updates.md)
- [Resource telemetry](./internals/resource-telemetry.md)
- [Product analytics](./internals/product-analytics.md)
- [Environment auth](./internals/environment-auth.md)
- [Assistant citations](./internals/assistant-citations.md)
- [Terminal runtime](./internals/terminal-runtime.md)
- [Devices](./internals/devices.md)
- [Voice input](./internals/voice-input.md)

### Runbooks

- [Development and local builds](./operations/development.md)
- [Silan Connect deployment & setup](./operations/connect-setup.md)
- [Scenarios: real-app proof for a fix](./operations/scenarios.md)
- [Release](./operations/release.md)
- [Observability](./operations/observability.md)
