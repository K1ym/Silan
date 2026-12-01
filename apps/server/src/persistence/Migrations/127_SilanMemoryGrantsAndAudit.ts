import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE silan_memory_grants (
      grant_id TEXT NOT NULL,
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      memory_id TEXT NOT NULL,
      lineage_id TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      grant_scope TEXT NOT NULL CHECK (grant_scope IN ('work', 'standing')),
      work_id TEXT,
      thread_id TEXT,
      granted_by TEXT NOT NULL CHECK (granted_by IN ('silan', 'user')),
      source_run_id TEXT,
      reason TEXT NOT NULL,
      expires_at TEXT,
      revoked_at TEXT,
      revoked_by TEXT CHECK (revoked_by IS NULL OR revoked_by IN ('user', 'silan', 'system')),
      created_at TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, grant_id),
      CHECK (grant_scope <> 'work' OR work_id IS NOT NULL OR thread_id IS NOT NULL),
      FOREIGN KEY (environment_id, owner_scope)
        REFERENCES silan_scope_states (environment_id, owner_scope)
    ) WITHOUT ROWID
  `;

  yield* sql`
    CREATE INDEX silan_memory_grants_bot_idx
      ON silan_memory_grants (environment_id, owner_scope, bot_id, revoked_at, created_at DESC)
  `;
  yield* sql`
    CREATE INDEX silan_memory_grants_memory_idx
      ON silan_memory_grants (environment_id, owner_scope, memory_id, created_at DESC)
  `;
  yield* sql`
    CREATE INDEX silan_memory_grants_lineage_idx
      ON silan_memory_grants (environment_id, owner_scope, lineage_id, bot_id)
  `;
  yield* sql`
    CREATE INDEX silan_memory_grants_work_idx
      ON silan_memory_grants (environment_id, owner_scope, work_id)
      WHERE work_id IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX silan_memory_grants_thread_idx
      ON silan_memory_grants (environment_id, owner_scope, thread_id)
      WHERE thread_id IS NOT NULL
  `;

  yield* sql`
    CREATE TABLE silan_memory_access_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      actor_kind TEXT NOT NULL CHECK (actor_kind IN ('silan', 'bot')),
      bot_id TEXT,
      conversation_id TEXT,
      run_id TEXT,
      work_id TEXT,
      thread_id TEXT,
      memory_id TEXT,
      memory_revision INTEGER,
      note_object_id TEXT,
      note_section_id TEXT,
      layer TEXT NOT NULL CHECK (layer IN ('L0', 'L1', 'L2')),
      access_kind TEXT NOT NULL CHECK (access_kind IN ('injected', 'opened', 'searched', 'grantedToBot', 'written')),
      grant_id TEXT,
      cross_space INTEGER NOT NULL DEFAULT 0 CHECK (cross_space IN (0, 1)),
      source_space_id TEXT,
      target_space_id TEXT,
      created_at TEXT NOT NULL,
      CHECK (actor_kind <> 'bot' OR bot_id IS NOT NULL),
      CHECK (memory_id IS NOT NULL OR note_object_id IS NOT NULL),
      FOREIGN KEY (environment_id, owner_scope)
        REFERENCES silan_scope_states (environment_id, owner_scope)
    )
  `;

  yield* sql`
    CREATE INDEX silan_memory_access_log_run_idx
      ON silan_memory_access_log (environment_id, owner_scope, run_id)
      WHERE run_id IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX silan_memory_access_log_conv_idx
      ON silan_memory_access_log (environment_id, owner_scope, conversation_id, created_at DESC)
      WHERE conversation_id IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX silan_memory_access_log_memory_idx
      ON silan_memory_access_log (environment_id, owner_scope, memory_id, created_at DESC)
      WHERE memory_id IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX silan_memory_access_log_bot_idx
      ON silan_memory_access_log (environment_id, owner_scope, bot_id, created_at DESC)
      WHERE bot_id IS NOT NULL
  `;
});
