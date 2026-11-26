# Delegation, autonomy & Needs you

Silan can run bounded tasks through a coding provider or specialist Bot you allow. Configure her autonomy, allowed providers, approval rules, and external MCP tools under **Settings → Delegation & external tools**.

## Autonomy & approval boundaries

Choose how often Silan checks in with you for routine actions (**Ask me more**, **Usual**, or **Ask me less**):

- Within your configured scope, Silan can approve routine tasks herself and start them without interrupting you. Every self-approved task is recorded under **Decided for you** with why she signed off on it.
- Anything outside your scope—or anything she judges should be your call—waits in **Needs you** with a short reason and files or diffs to inspect before you **Allow** or **Deny**.
- You can stop a running task or revoke an approved task at any time.

### Always ask first (`askBefore`) rules

Under **Settings → Delegation & external tools**, you can require explicit approval before tasks cross specific boundaries—such as sending externally, spending money or calling billed services, touching files outside the mounted workspace, or matching custom path or MCP rules:

- **Path rules** use glob patterns where `**` crosses directories and `*` stays inside one path segment; paths are normalized to forward slashes, and relative patterns anchor at any path boundary.
- **MCP rules** name a configured external tool server (optionally narrowed to one tool) to gate external writes.

### Sandbox boundaries

Codex and Cursor keep a filesystem sandbox confined to the task directory. Other providers receive the task directory as their working directory and a prompt describing the boundary, without hard OS sandboxing. Overreach—such as writing outside the directory or running an outward command like `git push`—is detected on a best-effort basis from provider-reported events after the run finishes and flagged for your review rather than marked verified.

## What she remembers

Open **What she remembers** from the sidebar to inspect, correct, or control everything Silan carries across topics:

- **About you** separates facts **You said** from inferences **She noticed** (which expire if unconfirmed), scoped either globally or to a specific [Space](./spaces.md).
- You can **Correct** any entry in place, **Pause** an entry so it stops taking effect without deleting it, or **Resume** it later.
- **For you to check** surfaces sensitive candidate inferences so you can confirm them or block entire categories under **Off limits**.
- **How she writes for you** stores default style preferences for replies, notes, and summaries; **Kept for you** holds moments or facts you explicitly asked her to keep.
- **Ongoing**, **Leads**, and **Still open** track cross-topic follow-ups and open questions alongside your Spaces.

When Silan uses a memory or note in a reply, click the citation chip to see where it came from, skip it for the current topic (**Don't use this time**), or pause it immediately.

## Bots & groups

For persistent specialist collaborators with Space roles, worktree isolation, budget limits, and multi-Bot group coordination, see [Bots & groups](./bots-and-groups.md).
