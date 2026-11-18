import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE alice_run_sequences ADD COLUMN reserved_sequence INTEGER NOT NULL DEFAULT 0`;
  yield* sql`ALTER TABLE alice_run_events ADD COLUMN text_offsets TEXT`;
  yield* sql`CREATE INDEX alice_outbox_leased_idx ON alice_outbox (run_id)
    WHERE channel = 'foreground' AND lease IS NOT NULL`;
});
