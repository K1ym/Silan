import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE alice_work_delegations (
      work_id TEXT NOT NULL REFERENCES alice_work (id) ON DELETE CASCADE,
      attempt INTEGER NOT NULL,
      thread_id TEXT NOT NULL UNIQUE,
      claim_id TEXT NOT NULL,
      directory TEXT NOT NULL,
      status TEXT NOT NULL,
      provider_sequence INTEGER NOT NULL DEFAULT 0,
      delegation_json TEXT NOT NULL,
      PRIMARY KEY (work_id, attempt)
    )
  `;
  yield* sql`
    CREATE UNIQUE INDEX alice_work_delegations_active ON alice_work_delegations (work_id)
      WHERE status IN ('starting', 'running', 'clarification')
  `;
  yield* sql`
    CREATE TABLE alice_work_experiences (
      experience_id TEXT PRIMARY KEY,
      work_id TEXT NOT NULL,
      attempt INTEGER NOT NULL,
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      matter_id TEXT,
      occurred_at TEXT NOT NULL,
      result_json TEXT NOT NULL,
      UNIQUE (work_id, attempt),
      FOREIGN KEY (work_id, attempt) REFERENCES alice_work_delegations (work_id, attempt) ON DELETE CASCADE
    )
  `;
});
