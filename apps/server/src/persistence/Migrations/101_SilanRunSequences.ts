import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE silan_run_sequences (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, conversation_id),
      FOREIGN KEY (environment_id, owner_scope, conversation_id)
        REFERENCES silan_conversations (environment_id, owner_scope, conversation_id)
    )
  `;
  yield* sql`
    INSERT INTO silan_run_sequences (environment_id, owner_scope, conversation_id, sequence)
    SELECT environment_id, owner_scope, conversation_id, run_sequence
    FROM silan_conversations WHERE run_sequence > 0
  `;
  yield* sql`ALTER TABLE silan_conversations DROP COLUMN run_sequence`;
  yield* sql`CREATE INDEX silan_outbox_run_idx ON silan_outbox (run_id)`;
});
