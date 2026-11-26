# Bots & groups

A **Bot** is a persistent collaborator in Silan with its own identity, specialty, Space memberships, access boundaries, and reusable skill notes.

A Bot is distinct from a **coding provider** (runner). Providers such as Codex, Claude Code, Cursor, or OpenCode are interchangeable engines that execute a single coding run. A Bot keeps its role, Space rules, and accumulated notes across tasks, and you can switch its underlying provider or model without losing who owns the work.

## Create a Bot

Open the sidebar's `+` menu to add a Bot in either of two ways:

- **Ask Silan to draft a bot…** — Describe the job you need help with. Silan proposes a Bot (either a temporary helper under **Helping out** that retires after the task finishes, or a permanent Bot). Review the proposal to **Create and enable** or **Edit details…**.
- **Create a bot…** — Set its name, one-line specialty, default provider and model, and Space access yourself (or let Silan fill in a first draft).

Any temporary helper can be promoted to a **Permanent bot** later with **Keep**.

## Space roles, access & automatic holds

By default, every Bot reports to Silan, who routes routine work and escalates sensitive decisions to you. On each [Space](./spaces.md) a Bot joins, assign its role:

- **Space lead:** Coordinates work in that Space and can assign tasks when Space-lead assignment is enabled.
- **Member (isolated worktree):** Executes changes in its own Git worktree.
- **Reviewer:** Strictly read-only access for code review and verification.

You can set task limits and automatic hold rules per Bot or under **Settings → Delegation & external tools**. If a Bot hits a budget, scope, or failure guardrail, it pauses automatically with the exact hold reason and recovery actions so you can inspect, adjust, and **Resume** or **Pause** it anytime.

## Working directly with a Bot

Open a Bot's page to:

- **Chat** directly 1:1 with the Bot. Silan can see messages there too, and any sensitive or out-of-bounds action still passes through your delegation rules.
- Inspect **Active tasks**, edit its **Skills & notes** (backed by a live note that you, Silan, or the Bot can update), and manage **Spaces & access**.

## Groups

Use a **Group** when a multi-part job benefits from several Bots working together:

1. Select **Start a group…** from the sidebar's `+` menu (or **Add to group…** from an existing topic).
2. Describe the goal, optionally link a Space, pick **one Lead** (only the lead assigns tasks and merges results), and add the member Bots.
3. Message the whole group, or type `@` to address a specific Bot or Silan directly.

From the group's **This group** panel you can transfer the lead role, add or adjust members, change the linked Space, **Archive group** when finished, or **Dissolve group**. Dissolving a group stops any running tasks inside it while preserving conversation history and branch commits on disk.
