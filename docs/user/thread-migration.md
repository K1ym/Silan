# Migrating a legacy T3 Code V1 database

> **Not applicable in Silan 1:** Silan 1 starts directly on the V2 database format (`statev2.sqlite`) and has no earlier Silan V1 release. This page applies only if you are carrying over a legacy upstream **T3 Code V1** (`state.sqlite`) database.

On first V2 launch against a directory that has `state.sqlite` and no `statev2.sqlite`, the server copies `state.sqlite` into `statev2.sqlite` in the same data directory and migrates the copy automatically. You do not need to run an import command.

V1 continues using its original database while V2 uses the copy. The copy happens only once: later conversations and changes in either database do not sync to the other. Settings, attachments, and workspace files remain shared.

The migrated thread keeps its title, project, provider and model selection, permission and interaction modes, branch or worktree, archive state, settlement state, snooze and pin state, and linked pull request, along with user and assistant messages, timestamps, and supported attachments. Large histories may appear in stages while the server imports transcripts.

The migration does not recreate the old provider's live session, nor does it convert old run records, checkpoints and diffs, tool activity, approval history, or proposed plan history into the new format.

## Continuing a migrated thread

The first new message starts a fresh provider session using the same [handoff budget](./portable-handoffs.md) as a provider switch. Omitted text remains in the thread and can be retrieved by the agent.

Before continuing a long or important thread, review the recent transcript and include any older requirements the agent still needs in your next message.

## Keeping a recovery copy

Before upgrading a legacy V1 database, stop the server and copy its `userdata` directory to a safe location. You can inspect a recovery copy read-only without starting a server against it:

```sh
sqlite3 -readonly /path/to/recovery-copy/state.sqlite
```

```sql
.headers on
.mode tabs
SELECT thread_id, title, updated_at
FROM projection_threads
ORDER BY updated_at DESC;
```

```sql
SELECT role, text, created_at
FROM projection_thread_messages
WHERE thread_id = '<thread-id>'
  AND role IN ('user', 'assistant')
ORDER BY created_at, message_id;
```

Open only the copied database; do not edit it or point a live server at your recovery copy.
