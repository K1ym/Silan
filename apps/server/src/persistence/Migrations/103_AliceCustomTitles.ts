import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE alice_conversations ADD COLUMN custom_title INTEGER NOT NULL DEFAULT 0`;
  // Model writes used run-derived command IDs before title provenance was persisted.
  yield* sql`
    UPDATE alice_conversations AS c SET custom_title = 1
    WHERE EXISTS (
      SELECT 1 FROM alice_command_receipts AS r
      WHERE r.environment_id = c.environment_id AND r.target_scope = c.owner_scope
        AND r.operation = 'setConversationTitle' AND r.command_id NOT LIKE 'alice:%'
        AND json_extract(r.result_json, '$.conversation.id') = c.conversation_id
    )
  `;
});
