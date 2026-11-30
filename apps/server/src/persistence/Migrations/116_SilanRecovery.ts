import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE silan_action_journal (
      command_id TEXT PRIMARY KEY NOT NULL,
      run_id TEXT NOT NULL REFERENCES silan_runs (run_id) ON UPDATE CASCADE ON DELETE CASCADE,
      origin_run_id TEXT NOT NULL,
      lease TEXT NOT NULL,
      principal_id TEXT NOT NULL,
      tool TEXT NOT NULL,
      arguments_digest TEXT NOT NULL,
      action_digest TEXT NOT NULL,
      target_json TEXT NOT NULL,
      expected_revision INTEGER,
      state TEXT NOT NULL CHECK (state IN ('pending', 'executing', 'committed', 'notStarted', 'unknown', 'finished', 'superseded')),
      recovered INTEGER NOT NULL DEFAULT 0,
      retry_of TEXT,
      retried INTEGER NOT NULL DEFAULT 0
    )
  `;
  yield* sql`CREATE INDEX silan_action_journal_run_idx ON silan_action_journal (run_id, tool, action_digest)`;
  yield* sql`ALTER TABLE silan_work_delegations ADD COLUMN start_command_id TEXT`;
  yield* sql`ALTER TABLE silan_work_delegations ADD COLUMN stop_command_id TEXT`;
  yield* sql`ALTER TABLE silan_work_delegations ADD COLUMN stop_pending INTEGER NOT NULL DEFAULT 0`;
  yield* sql`
    CREATE INDEX silan_work_recovery_idx ON silan_work_delegations (work_id)
    WHERE status IN ('starting', 'running', 'clarification') OR stop_pending = 1
  `;
});
