import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE silan_work_verification_experiences (
      experience_id TEXT PRIMARY KEY,
      work_id TEXT NOT NULL,
      attempt INTEGER NOT NULL,
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      matter_id TEXT,
      occurred_at TEXT NOT NULL,
      verification_json TEXT NOT NULL,
      FOREIGN KEY (work_id, attempt) REFERENCES silan_work_delegations (work_id, attempt) ON DELETE CASCADE
    )
  `;
  yield* sql`
    CREATE INDEX silan_work_verification_experiences_attempt
      ON silan_work_verification_experiences (work_id, attempt)
  `;
});
