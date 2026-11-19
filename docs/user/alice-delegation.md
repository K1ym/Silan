# Alice delegation

Alice can run bounded Work through a provider you pick. By default she approves that Work herself when it stays inside the delegation scope you configured, and starts it without asking. Anything outside the scope — or anything she decides should be yours to decide — waits for your approval instead, with a one-line reason attached to the Work.

Every proposal records who approved it and why, so you can always see what Alice signed off on. You can stop a running attempt or revoke an approved Work at any time.

You can also write `askBefore` rules: a Work that matches one always waits for you, even when Alice would approve it herself. Path rules use glob patterns where `**` crosses directories and `*` stays inside one path segment; paths are normalized to forward slashes before matching, and a relative pattern anchors at any path boundary. An MCP rule names a configured server, optionally narrowed to one tool, and gates external MCP writes to it.

Codex and Cursor keep a filesystem sandbox confined to the Work directory. Other executors get the Work directory as their working directory and a prompt that states the boundary, but nothing stops them technically. Overreach — a write outside the directory, an outward command such as `git push` — is detected only after the attempt finishes, from the events the provider reported, and the result is flagged instead of verified. Detection is best-effort and cannot catch indirect writes the provider did not report.
