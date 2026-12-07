import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`ALTER TABLE silan_bots ADD COLUMN direct_conversation_id TEXT`;
  yield* sql`
    CREATE INDEX silan_bots_direct_conversation_idx
      ON silan_bots (environment_id, owner_scope, direct_conversation_id)
      WHERE direct_conversation_id IS NOT NULL
  `;

  yield* sql`
    ALTER TABLE silan_conversations
      ADD COLUMN kind TEXT NOT NULL DEFAULT 'main'
      CHECK (kind IN ('main', 'botDirect', 'group'))
  `;
  yield* sql`ALTER TABLE silan_conversations ADD COLUMN bot_id TEXT`;
  yield* sql`
    CREATE INDEX silan_conversations_kind_bot_idx
      ON silan_conversations (environment_id, owner_scope, kind, bot_id)
  `;

  yield* sql`ALTER TABLE silan_conversation_messages ADD COLUMN actor_bot_id TEXT`;
  yield* sql`ALTER TABLE silan_conversation_messages ADD COLUMN actor_bot_name TEXT`;

  yield* sql`ALTER TABLE silan_runs ADD COLUMN actor_bot_id TEXT`;
  yield* sql`ALTER TABLE silan_runs ADD COLUMN actor_bot_name TEXT`;
  yield* sql`
    CREATE INDEX silan_runs_actor_bot_idx
      ON silan_runs (environment_id, owner_scope, actor_bot_id, status)
      WHERE actor_bot_id IS NOT NULL
  `;
});
