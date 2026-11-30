import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE silan_note_files (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      file_id TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      file_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      byte_length INTEGER NOT NULL CHECK (byte_length >= 0),
      width INTEGER CHECK (width IS NULL OR width > 0),
      height INTEGER CHECK (height IS NULL OR height > 0),
      storage_rel_path TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('staged', 'ready')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, file_id),
      FOREIGN KEY (environment_id, owner_scope) REFERENCES silan_scope_states
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE INDEX silan_note_files_status_idx
      ON silan_note_files (environment_id, owner_scope, status, created_at)
  `;
  yield* sql`
    CREATE TABLE silan_note_file_refs (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      object_id TEXT NOT NULL,
      source_kind TEXT NOT NULL CHECK (source_kind IN ('block', 'cover', 'property')),
      source_id TEXT NOT NULL,
      file_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, object_id, source_kind, source_id, file_id),
      FOREIGN KEY (environment_id, owner_scope, object_id)
        REFERENCES silan_note_pages ON DELETE CASCADE,
      FOREIGN KEY (environment_id, owner_scope, file_id)
        REFERENCES silan_note_files ON DELETE CASCADE
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE INDEX silan_note_file_refs_file_idx
      ON silan_note_file_refs (environment_id, owner_scope, file_id)
  `;
});
