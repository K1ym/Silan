# Silan delegation

Silan can run bounded Work through a provider you pick. By default she approves that Work herself when it stays inside the delegation scope you configured, and starts it without asking. Anything outside the scope — or anything she decides should be yours to decide — waits for your approval instead, with a one-line reason attached to the Work.

Every proposal records who approved it and why, so you can always see what Silan signed off on. You can stop a running attempt or revoke an approved Work at any time.

You can also write `askBefore` rules: a Work that matches one always waits for you, even when Silan would approve it herself. Path rules use glob patterns where `**` crosses directories and `*` stays inside one path segment; paths are normalized to forward slashes before matching, and a relative pattern anchors at any path boundary. An MCP rule names a configured server, optionally narrowed to one tool, and gates external MCP writes to it.

Codex and Cursor keep a filesystem sandbox confined to the Work directory. Other executors get the Work directory as their working directory and a prompt that states the boundary, but nothing stops them technically. Overreach — a write outside the directory, an outward command such as `git push` — is detected only after the attempt finishes, from the events the provider reported, and the result is flagged instead of verified. Detection is best-effort and cannot catch indirect writes the provider did not report.

## Bots

A Bot is a persistent collaborator with its own identity, specialty, project memberships, budget limits, and reusable skill notes. By default each Bot reports to Silan, who routes routine work and escalates sensitive decisions to you; you can also assign a Bot to lead a project or join a temporary group for a multi-part job.

You can add a Bot in two ways: ask Silan to draft one for the job at hand (either as a temporary helper that retires after the task finishes, or as a permanent collaborator), or create one yourself with a one-line specialty, default provider and model, and project access rules. Temporary helpers can be kept permanently at any point.

A Bot is distinct from an executor (provider). Providers such as Codex, Claude, Cursor, or OpenCode are interchangeable runtime engines that execute a single run, without durable identity or project governance of their own. A Bot keeps its role, project permissions, and accumulated notes across tasks, and can switch to a different provider or model without changing who owns the work.
