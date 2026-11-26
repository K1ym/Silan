import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE silan_queued_messages (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      queued_message_id TEXT NOT NULL,
      author_principal_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      position INTEGER NOT NULL CHECK (position > 0),
      revision INTEGER NOT NULL CHECK (revision > 0),
      content TEXT NOT NULL,
      attachments_json TEXT,
      client_metadata_json TEXT,
      prepared_run_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, conversation_id, queued_message_id),
      FOREIGN KEY (environment_id, owner_scope, conversation_id)
        REFERENCES silan_conversations (environment_id, owner_scope, conversation_id)
        ON DELETE CASCADE
    )
  `;

  yield* sql`
    CREATE INDEX silan_queued_messages_order_idx
      ON silan_queued_messages (
        environment_id,
        owner_scope,
        conversation_id,
        position ASC,
        queued_message_id ASC
      )
  `;
});
