import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE alice_work_objects (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      object_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind = 'note'),
      revision INTEGER NOT NULL CHECK (revision > 0),
      lifecycle TEXT NOT NULL CHECK (lifecycle IN ('active', 'archived', 'trashed', 'deleted')),
      read_only INTEGER NOT NULL CHECK (read_only IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      created_actor TEXT NOT NULL CHECK (created_actor IN ('client', 'alice')),
      updated_actor TEXT NOT NULL CHECK (updated_actor IN ('client', 'alice')),
      has_other_actor INTEGER NOT NULL CHECK (has_other_actor IN (0, 1)),
      PRIMARY KEY (environment_id, owner_scope, object_id),
      FOREIGN KEY (environment_id, owner_scope) REFERENCES alice_scope_states
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE INDEX alice_work_objects_lifecycle_idx
      ON alice_work_objects (environment_id, owner_scope, kind, lifecycle, object_id)
  `;
  yield* sql`
    CREATE TABLE alice_note_pages (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      object_id TEXT NOT NULL,
      page_json TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, object_id),
      FOREIGN KEY (environment_id, owner_scope, object_id) REFERENCES alice_work_objects
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE TABLE alice_note_blocks (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      object_id TEXT NOT NULL,
      block_id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision > 0),
      parent_id TEXT,
      block_json TEXT,
      created_actor TEXT NOT NULL CHECK (created_actor IN ('client', 'alice')),
      updated_actor TEXT NOT NULL CHECK (updated_actor IN ('client', 'alice')),
      PRIMARY KEY (environment_id, owner_scope, object_id, block_id),
      FOREIGN KEY (environment_id, owner_scope, object_id) REFERENCES alice_note_pages ON DELETE CASCADE
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE INDEX alice_note_blocks_revision_idx
      ON alice_note_blocks (environment_id, owner_scope, object_id, revision, block_id)
  `;
  yield* sql`
    CREATE INDEX alice_note_blocks_live_revision_idx
      ON alice_note_blocks (environment_id, owner_scope, object_id, revision, block_id)
      WHERE block_json IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX alice_note_blocks_parent_idx
      ON alice_note_blocks (environment_id, owner_scope, object_id, parent_id)
      WHERE block_json IS NOT NULL
  `;
  yield* sql`
    CREATE TABLE alice_note_history (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      object_id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision > 0),
      entry_json TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, object_id, revision),
      FOREIGN KEY (environment_id, owner_scope, object_id) REFERENCES alice_note_pages ON DELETE CASCADE
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE TABLE alice_note_history_parts (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      object_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      part INTEGER NOT NULL CHECK (part >= 0),
      part_json TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, object_id, revision, part),
      FOREIGN KEY (environment_id, owner_scope, object_id, revision)
        REFERENCES alice_note_history ON DELETE CASCADE
    ) WITHOUT ROWID
  `;
});
