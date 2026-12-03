import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE silan_memory_temporal (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      lineage_id TEXT NOT NULL,
      time_status TEXT NOT NULL CHECK (time_status IN ('todo', 'in_progress', 'done', 'cancelled')),
      start_at TEXT,
      end_at TEXT,
      due_at TEXT,
      all_day INTEGER NOT NULL DEFAULT 0 CHECK (all_day IN (0, 1)),
      timezone TEXT NOT NULL,
      fuzzy_when TEXT,
      recurrence_json TEXT,
      next_step TEXT,
      remind_at TEXT,
      snoozed_until TEXT,
      next_remind_at TEXT,
      reminder_state TEXT NOT NULL DEFAULT 'none'
        CHECK (reminder_state IN ('none', 'armed', 'fired', 'snoozed', 'dismissed')),
      last_fired_at TEXT,
      completed_at TEXT,
      occurrence_index INTEGER NOT NULL DEFAULT 0 CHECK (occurrence_index >= 0),
      prev_snapshot_json TEXT,
      migrated_from_space_id TEXT,
      sort_at TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, lineage_id),
      FOREIGN KEY (environment_id, owner_scope)
        REFERENCES silan_scope_states (environment_id, owner_scope)
    ) WITHOUT ROWID
  `;

  yield* sql`
    CREATE INDEX silan_memory_temporal_agenda_idx
      ON silan_memory_temporal (environment_id, owner_scope, time_status, sort_at)
  `;

  yield* sql`
    CREATE INDEX silan_memory_temporal_remind_idx
      ON silan_memory_temporal (environment_id, owner_scope, reminder_state, next_remind_at)
      WHERE reminder_state IN ('armed', 'snoozed') AND next_remind_at IS NOT NULL
  `;
});
