import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Allow owner-level userStated memories without a backing conversation or message experience.
  yield* sql`ALTER TABLE silan_memories RENAME TO silan_memories_pre_her`;
  yield* sql`DROP INDEX IF EXISTS silan_memories_scope_idx`;
  yield* sql`DROP INDEX IF EXISTS silan_memories_lineage_idx`;
  yield* sql`
    CREATE TABLE silan_memories (
      position INTEGER PRIMARY KEY AUTOINCREMENT,
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      memory_id TEXT NOT NULL,
      lineage_id TEXT NOT NULL,
      conversation_id TEXT,
      author_principal_id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision > 0),
      text TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('practical', 'commemorative', 'witness')),
      origin TEXT NOT NULL CHECK (origin IN ('userStated', 'silanInferred')),
      status TEXT NOT NULL CHECK (status IN ('active', 'candidate', 'paused', 'superseded')),
      experience_id TEXT,
      experience_revision INTEGER,
      reference_kind TEXT CHECK (reference_kind IN ('space', 'matter', 'object')),
      reference_id TEXT,
      reference_revision INTEGER,
      superseded_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (environment_id, owner_scope, memory_id),
      CHECK (
        (experience_id IS NULL AND experience_revision IS NULL)
        OR (experience_id IS NOT NULL AND experience_revision IS NOT NULL)
      ),
      FOREIGN KEY (environment_id, owner_scope)
        REFERENCES silan_scope_states (environment_id, owner_scope),
      FOREIGN KEY (environment_id, owner_scope, conversation_id)
        REFERENCES silan_conversations (environment_id, owner_scope, conversation_id),
      FOREIGN KEY (environment_id, owner_scope, experience_id, experience_revision)
        REFERENCES silan_experiences (environment_id, owner_scope, experience_id, revision),
      FOREIGN KEY (environment_id, owner_scope, superseded_by)
        REFERENCES silan_memories (environment_id, owner_scope, memory_id)
    )
  `;
  yield* sql`
    INSERT INTO silan_memories (
      position, environment_id, owner_scope, memory_id, lineage_id, conversation_id,
      author_principal_id, revision, text, kind, origin, status, experience_id,
      experience_revision, reference_kind, reference_id, reference_revision,
      superseded_by, created_at, updated_at
    )
    SELECT
      position, environment_id, owner_scope, memory_id, lineage_id, conversation_id,
      author_principal_id, revision, text, kind, origin, status, experience_id,
      experience_revision, reference_kind, reference_id, reference_revision,
      NULL, created_at, updated_at
    FROM silan_memories_pre_her
  `;
  yield* sql`
    UPDATE silan_memories
    SET superseded_by = (
      SELECT o.superseded_by FROM silan_memories_pre_her o
      WHERE o.position = silan_memories.position
    )
    WHERE EXISTS (
      SELECT 1 FROM silan_memories_pre_her o
      WHERE o.position = silan_memories.position AND o.superseded_by IS NOT NULL
    )
  `;
  yield* sql`DROP TABLE silan_memories_pre_her`;
  yield* sql`
    CREATE INDEX silan_memories_scope_idx
      ON silan_memories (environment_id, owner_scope, position DESC)
  `;
  yield* sql`
    CREATE INDEX silan_memories_lineage_idx
      ON silan_memories (environment_id, owner_scope, lineage_id)
  `;
  yield* sql`
    CREATE INDEX silan_understandings_space_idx
      ON silan_understandings (environment_id, owner_scope, space_id, position DESC)
  `;
  yield* sql`
    CREATE INDEX silan_work_space_status_idx
      ON silan_work (environment_id, owner_scope, principal_id, space_id, status)
  `;
});
