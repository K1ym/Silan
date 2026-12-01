import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`ALTER TABLE silan_space_mounts ADD COLUMN workspace_root TEXT`;
  yield* sql`ALTER TABLE silan_space_mounts ADD COLUMN repo_title TEXT`;
  yield* sql`ALTER TABLE silan_space_mounts ADD COLUMN repo_root TEXT`;
  yield* sql`ALTER TABLE silan_space_mounts ADD COLUMN current_branch TEXT`;
  yield* sql`ALTER TABLE silan_space_mounts ADD COLUMN default_branch TEXT`;
  yield* sql`
    ALTER TABLE silan_space_mounts
      ADD COLUMN needs_relink INTEGER NOT NULL DEFAULT 0 CHECK (needs_relink IN (0, 1))
  `;

  // One-time read-only backfill from T3 projection_projects so existing mounts own their paths.
  const [projectsTable] = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'projection_projects'
  `;
  if (projectsTable) {
    yield* sql`
      UPDATE silan_space_mounts
      SET
        workspace_root = (
          SELECT p.workspace_root FROM projection_projects p
          WHERE p.project_id = silan_space_mounts.project_id
            AND p.deleted_at IS NULL
        ),
        repo_title = (
          SELECT p.title FROM projection_projects p
          WHERE p.project_id = silan_space_mounts.project_id
            AND p.deleted_at IS NULL
        )
      WHERE workspace_root IS NULL
        AND project_id NOT LIKE 'silan-work:%'
        AND project_id NOT LIKE 'silan-group-discuss:%'
        AND project_id <> 'silan-work-sandbox'
    `;
  }

  yield* sql`
    UPDATE silan_space_mounts
    SET needs_relink = 1
    WHERE workspace_root IS NULL OR length(trim(workspace_root)) = 0
  `;

  yield* sql`ALTER TABLE silan_conversations ADD COLUMN mount_id TEXT`;
  yield* sql`ALTER TABLE silan_conversations ADD COLUMN forked_from_conversation_id TEXT`;
  yield* sql`ALTER TABLE silan_conversations ADD COLUMN forked_from_message_id TEXT`;
  yield* sql`ALTER TABLE silan_conversations ADD COLUMN forked_from_run_id TEXT`;

  yield* sql`
    CREATE INDEX silan_conversations_mount_idx
      ON silan_conversations (environment_id, owner_scope, mount_id)
      WHERE mount_id IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX silan_conversations_forked_from_idx
      ON silan_conversations (environment_id, owner_scope, forked_from_conversation_id)
      WHERE forked_from_conversation_id IS NOT NULL
  `;
});
