import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE silan_space_governance (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      space_id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision > 0),
      lead_kind TEXT NOT NULL CHECK (lead_kind IN ('silan', 'bot')),
      lead_bot_id TEXT,
      rules_note_id TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, space_id),
      FOREIGN KEY (environment_id, owner_scope, space_id)
        REFERENCES silan_spaces (environment_id, owner_scope, space_id) ON DELETE CASCADE
    ) WITHOUT ROWID
  `;

  yield* sql`
    CREATE TABLE silan_space_bot_memberships (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      space_id TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision > 0),
      role TEXT NOT NULL CHECK (role IN ('lead', 'member', 'reviewer')),
      membership_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, space_id, bot_id),
      FOREIGN KEY (environment_id, owner_scope, space_id)
        REFERENCES silan_spaces (environment_id, owner_scope, space_id) ON DELETE CASCADE,
      FOREIGN KEY (environment_id, owner_scope, bot_id)
        REFERENCES silan_bots (environment_id, owner_scope, bot_id) ON DELETE CASCADE
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE INDEX silan_space_bot_memberships_bot_idx
      ON silan_space_bot_memberships (environment_id, owner_scope, bot_id, space_id)
  `;

  yield* sql`ALTER TABLE silan_bots ADD COLUMN space_id TEXT`;
  yield* sql`
    CREATE INDEX silan_bots_space_idx
      ON silan_bots (environment_id, owner_scope, space_id, lifecycle, bot_id)
  `;

  yield* sql`ALTER TABLE silan_bot_groups ADD COLUMN space_id TEXT`;
  yield* sql`ALTER TABLE silan_bot_threads ADD COLUMN space_id TEXT`;
  yield* sql`ALTER TABLE silan_bot_threads ADD COLUMN mount_id TEXT`;
  yield* sql`ALTER TABLE silan_bot_decisions ADD COLUMN space_id TEXT`;
  yield* sql`ALTER TABLE silan_work ADD COLUMN space_id TEXT`;
  yield* sql`ALTER TABLE silan_work ADD COLUMN mount_id TEXT`;
});
