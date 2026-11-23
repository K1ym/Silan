import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE silan_mcp_servers (
      environment_id TEXT NOT NULL,
      server_id TEXT NOT NULL,
      config_json TEXT NOT NULL,
      PRIMARY KEY (environment_id, server_id)
    )
  `;
  yield* sql`
    CREATE TABLE silan_fork_understandings (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      understanding_id TEXT NOT NULL,
      source_ordinal INTEGER NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, conversation_id, understanding_id)
    )
  `;
});
