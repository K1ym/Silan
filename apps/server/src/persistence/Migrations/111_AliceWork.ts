import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE alice_work (
      id TEXT PRIMARY KEY,
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      principal_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      source_run_id TEXT NOT NULL,
      expires_at_ms INTEGER NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('proposed', 'approved', 'revoked', 'completed')),
      work_json TEXT NOT NULL,
      approved_parameter_hash TEXT,
      sandbox_identity TEXT,
      budget_used INTEGER NOT NULL DEFAULT 0 CHECK (budget_used >= 0),
      FOREIGN KEY (environment_id, owner_scope, conversation_id)
        REFERENCES alice_conversations (environment_id, owner_scope, conversation_id),
      FOREIGN KEY (source_run_id) REFERENCES alice_runs (run_id)
    )
  `;
  yield* sql`
    CREATE INDEX alice_work_conversation_idx
      ON alice_work (environment_id, owner_scope, principal_id, conversation_id)
  `;
  yield* sql`
    CREATE TABLE alice_work_claims (
      id TEXT PRIMARY KEY,
      work_id TEXT NOT NULL REFERENCES alice_work (id) ON DELETE CASCADE,
      revision INTEGER NOT NULL,
      expires_at_ms INTEGER NOT NULL,
      directory TEXT NOT NULL
    )
  `;
});
