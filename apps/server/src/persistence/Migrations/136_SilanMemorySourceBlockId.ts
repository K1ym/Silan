import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE silan_memory_entries ADD COLUMN source_block_id TEXT`;
  yield* sql`ALTER TABLE silan_memory_entries ADD COLUMN reference_block_id TEXT`;
});
