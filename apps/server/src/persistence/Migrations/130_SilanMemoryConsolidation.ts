import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE silan_memory_consolidation_watermarks (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      last_consolidated_ordinal INTEGER NOT NULL DEFAULT 0 CHECK (last_consolidated_ordinal >= 0),
      last_consolidated_at TEXT NOT NULL,
      last_fts_sync_at TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, conversation_id),
      FOREIGN KEY (environment_id, owner_scope)
        REFERENCES silan_scope_states (environment_id, owner_scope)
    ) WITHOUT ROWID
  `;

  yield* sql`
    CREATE TABLE silan_memory_consolidation_batches (
      position INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id TEXT NOT NULL,
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      trigger TEXT NOT NULL CHECK (trigger IN ('idle', 'manual')),
      mode TEXT NOT NULL CHECK (mode IN ('deterministic', 'llm')),
      status TEXT NOT NULL CHECK (status IN ('applied', 'undone', 'noop', 'budgetExceeded', 'failed')),
      scope_kind TEXT CHECK (scope_kind IS NULL OR scope_kind IN ('global', 'space')),
      space_id TEXT,
      conversation_id TEXT,
      summary TEXT NOT NULL,
      operations_json TEXT NOT NULL,
      snapshots_json TEXT NOT NULL,
      model TEXT,
      usage_day TEXT NOT NULL,
      input_tokens INTEGER NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
      output_tokens INTEGER NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
      cost_usd REAL NOT NULL DEFAULT 0 CHECK (cost_usd >= 0),
      created_at TEXT NOT NULL,
      undone_at TEXT,
      UNIQUE (environment_id, owner_scope, batch_id),
      CHECK (
        (scope_kind IS NULL AND space_id IS NULL)
        OR (scope_kind = 'global' AND space_id IS NULL)
        OR (scope_kind = 'space' AND space_id IS NOT NULL)
      ),
      FOREIGN KEY (environment_id, owner_scope)
        REFERENCES silan_scope_states (environment_id, owner_scope)
    )
  `;

  yield* sql`
    CREATE INDEX silan_memory_consolidation_batches_scope_idx
      ON silan_memory_consolidation_batches (environment_id, owner_scope, position DESC)
  `;
  yield* sql`
    CREATE INDEX silan_memory_consolidation_batches_budget_idx
      ON silan_memory_consolidation_batches (environment_id, owner_scope, mode, usage_day)
  `;

  yield* sql`
    CREATE INDEX silan_memory_entries_consolidation_batch_idx
      ON silan_memory_entries (environment_id, owner_scope, consolidation_batch_id)
      WHERE consolidation_batch_id IS NOT NULL
  `;

  yield* sql`
    CREATE INDEX silan_memory_entries_retracted_updated_idx
      ON silan_memory_entries (environment_id, owner_scope, updated_at)
      WHERE status IN ('retracted', 'superseded')
  `;

  yield* sql`
    CREATE INDEX silan_memory_suppressions_block_updated_idx
      ON silan_memory_suppressions (environment_id, owner_scope, updated_at)
      WHERE mode = 'block'
  `;

  yield* sql`
    CREATE TABLE silan_memory_restorations (
      position INTEGER PRIMARY KEY AUTOINCREMENT,
      restoration_id TEXT NOT NULL,
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      conversation_id TEXT,
      run_id TEXT,
      memory_id TEXT NOT NULL,
      lineage_id TEXT NOT NULL,
      restored_revision INTEGER NOT NULL CHECK (restored_revision > 0),
      previous_status TEXT NOT NULL CHECK (previous_status IN ('candidate', 'active', 'paused', 'superseded', 'retracted')),
      attempted_action TEXT NOT NULL CHECK (attempted_action IN ('retract', 'delete', 'block')),
      reason TEXT NOT NULL,
      memory_summary TEXT NOT NULL,
      memory_body TEXT NOT NULL,
      acknowledged_at TEXT,
      created_at TEXT NOT NULL,
      UNIQUE (environment_id, owner_scope, restoration_id),
      FOREIGN KEY (environment_id, owner_scope)
        REFERENCES silan_scope_states (environment_id, owner_scope)
    )
  `;

  yield* sql`
    CREATE INDEX silan_memory_restorations_scope_idx
      ON silan_memory_restorations (environment_id, owner_scope, position DESC)
  `;
  yield* sql`
    CREATE INDEX silan_memory_restorations_run_idx
      ON silan_memory_restorations (environment_id, owner_scope, run_id)
      WHERE run_id IS NOT NULL
  `;
});
