import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    ALTER TABLE silan_credential_requests
      ADD COLUMN origin_kind TEXT CHECK (
        origin_kind IS NULL OR origin_kind IN ('silan', 'botThread')
      )
  `;
  yield* sql`
    ALTER TABLE silan_credential_requests
      ADD COLUMN origin_thread_id TEXT
  `;
  yield* sql`
    ALTER TABLE silan_credential_requests
      ADD COLUMN origin_turn_item_id TEXT
  `;
  yield* sql`
    ALTER TABLE silan_credential_requests
      ADD COLUMN origin_bot_id TEXT
  `;
  yield* sql`
    ALTER TABLE silan_credential_requests
      ADD COLUMN origin_work_id TEXT
  `;

  yield* sql`
    UPDATE silan_credential_requests
    SET origin_kind = 'silan'
    WHERE origin_kind IS NULL
      AND conversation_id <> ''
  `;

  yield* sql`
    CREATE INDEX silan_credential_requests_origin_work_idx
      ON silan_credential_requests (environment_id, owner_scope, origin_work_id)
      WHERE origin_work_id IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX silan_credential_requests_origin_thread_idx
      ON silan_credential_requests (environment_id, owner_scope, origin_thread_id, origin_turn_item_id)
      WHERE origin_thread_id IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX silan_credential_requests_space_status_idx
      ON silan_credential_requests (environment_id, owner_scope, space_id, status, created_at DESC)
  `;
});
