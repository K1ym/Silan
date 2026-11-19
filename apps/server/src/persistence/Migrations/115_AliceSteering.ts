import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE alice_runs ADD COLUMN steering_run_id TEXT`;
  yield* sql`DROP INDEX alice_runs_active_idx`;
  yield* sql`
    CREATE UNIQUE INDEX alice_runs_active_idx ON alice_runs (environment_id, owner_scope, conversation_id)
    WHERE status = 'running'
  `;
  yield* sql`
    CREATE INDEX alice_runs_queued_idx ON alice_runs (environment_id, owner_scope, conversation_id)
    WHERE status = 'queued'
  `;
  yield* sql`
    CREATE INDEX alice_runs_steering_idx ON alice_runs (steering_run_id, status)
    WHERE steering_run_id IS NOT NULL
  `;
});
