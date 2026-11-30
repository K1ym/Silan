import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE silan_runs ADD COLUMN steering_run_id TEXT`;
  yield* sql`DROP INDEX silan_runs_active_idx`;
  yield* sql`
    CREATE UNIQUE INDEX silan_runs_active_idx ON silan_runs (environment_id, owner_scope, conversation_id)
    WHERE status = 'running'
  `;
  yield* sql`
    CREATE INDEX silan_runs_queued_idx ON silan_runs (environment_id, owner_scope, conversation_id)
    WHERE status = 'queued'
  `;
  yield* sql`
    CREATE INDEX silan_runs_steering_idx ON silan_runs (steering_run_id, status)
    WHERE steering_run_id IS NOT NULL
  `;
});
