import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE silan_memory_transitions (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      memory_id TEXT NOT NULL,
      lineage_id TEXT NOT NULL,
      from_memory_id TEXT,
      from_summary TEXT NOT NULL,
      user_said TEXT,
      changed_at TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, memory_id),
      FOREIGN KEY (environment_id, owner_scope, memory_id)
        REFERENCES silan_memory_entries (environment_id, owner_scope, memory_id)
        ON DELETE CASCADE
    ) WITHOUT ROWID
  `;

  yield* sql`
    CREATE INDEX silan_memory_transitions_lineage_idx
      ON silan_memory_transitions (environment_id, owner_scope, lineage_id, changed_at DESC)
  `;
});
