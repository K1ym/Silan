import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE silan_memories (
      position INTEGER PRIMARY KEY AUTOINCREMENT,
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      memory_id TEXT NOT NULL,
      lineage_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      author_principal_id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision > 0),
      text TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('practical', 'commemorative', 'witness')),
      origin TEXT NOT NULL CHECK (origin IN ('userStated', 'silanInferred')),
      status TEXT NOT NULL CHECK (status IN ('active', 'candidate', 'paused', 'superseded')),
      experience_id TEXT NOT NULL,
      experience_revision INTEGER NOT NULL,
      reference_kind TEXT CHECK (reference_kind IN ('matter', 'object')),
      reference_id TEXT,
      reference_revision INTEGER,
      superseded_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (environment_id, owner_scope, memory_id),
      FOREIGN KEY (environment_id, owner_scope, conversation_id)
        REFERENCES silan_conversations (environment_id, owner_scope, conversation_id),
      FOREIGN KEY (environment_id, owner_scope, experience_id, experience_revision)
        REFERENCES silan_experiences (environment_id, owner_scope, experience_id, revision),
      FOREIGN KEY (environment_id, owner_scope, superseded_by)
        REFERENCES silan_memories (environment_id, owner_scope, memory_id)
    )
  `;
  yield* sql`
    CREATE INDEX silan_memories_scope_idx ON silan_memories (environment_id, owner_scope, position DESC)
  `;
  yield* sql`
    CREATE INDEX silan_memories_lineage_idx ON silan_memories (environment_id, owner_scope, lineage_id)
  `;
  yield* sql`
    CREATE VIRTUAL TABLE silan_memory_fts USING fts5(
      tokens, environment_id UNINDEXED, owner_scope UNINDEXED, conversation_id UNINDEXED,
      reference_kind UNINDEXED, reference_id UNINDEXED, origin UNINDEXED, updated_at UNINDEXED
    )
  `;
  yield* sql`INSERT INTO silan_memory_fts(silan_memory_fts, rank) VALUES ('secure-delete', 1)`;
});
