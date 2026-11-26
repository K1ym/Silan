import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE silan_bot_runner_overrides (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      scope_kind TEXT NOT NULL CHECK (scope_kind IN ('conversation', 'group')),
      scope_id TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      model TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, scope_kind, scope_id, bot_id),
      FOREIGN KEY (environment_id, owner_scope, bot_id)
        REFERENCES silan_bots (environment_id, owner_scope, bot_id) ON DELETE CASCADE
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE INDEX silan_bot_runner_overrides_bot_idx
      ON silan_bot_runner_overrides (environment_id, owner_scope, bot_id, scope_kind, scope_id)
  `;
});
