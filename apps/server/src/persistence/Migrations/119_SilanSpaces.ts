import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`DROP TABLE IF EXISTS silan_understanding_recall_links`;
  yield* sql`DROP TABLE IF EXISTS silan_matter_recall_links`;
  yield* sql`DROP TABLE IF EXISTS silan_matter_fts`;
  yield* sql`DROP TABLE IF EXISTS silan_matters`;

  // Widen silan_memories.reference_kind so memories can reference spaces directly.
  yield* sql`ALTER TABLE silan_memories RENAME TO silan_memories_pre_spaces`;
  yield* sql`DROP INDEX IF EXISTS silan_memories_scope_idx`;
  yield* sql`DROP INDEX IF EXISTS silan_memories_lineage_idx`;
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
      reference_kind TEXT CHECK (reference_kind IN ('space', 'matter', 'object')),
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
    FROM silan_memories_pre_spaces
  `;
  yield* sql`
    UPDATE silan_memories
    SET superseded_by = (
      SELECT o.superseded_by FROM silan_memories_pre_spaces o
      WHERE o.position = silan_memories.position
    )
    WHERE EXISTS (
      SELECT 1 FROM silan_memories_pre_spaces o
      WHERE o.position = silan_memories.position AND o.superseded_by IS NOT NULL
    )
  `;
  yield* sql`DROP TABLE silan_memories_pre_spaces`;
  yield* sql`
    CREATE INDEX silan_memories_scope_idx ON silan_memories (environment_id, owner_scope, position DESC)
  `;
  yield* sql`
    CREATE INDEX silan_memories_lineage_idx ON silan_memories (environment_id, owner_scope, lineage_id)
  `;

  yield* sql`
    CREATE TABLE silan_spaces (
      position INTEGER PRIMARY KEY AUTOINCREMENT,
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      space_id TEXT NOT NULL,
      author_principal_id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision > 0),
      title TEXT NOT NULL,
      goal TEXT NOT NULL,
      progress_summary TEXT,
      blocker TEXT,
      next_step TEXT,
      origin TEXT NOT NULL CHECK (origin IN ('userStated', 'silanInferred')),
      status TEXT NOT NULL CHECK (status IN ('candidate', 'active', 'paused', 'completed', 'abandoned')),
      adopted INTEGER NOT NULL DEFAULT 0 CHECK (adopted IN (0, 1)),
      origin_conversation_id TEXT,
      origin_experience_id TEXT,
      origin_experience_revision INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (environment_id, owner_scope, space_id),
      CHECK (
        (origin_experience_id IS NULL AND origin_experience_revision IS NULL)
        OR (origin_experience_id IS NOT NULL AND origin_experience_revision IS NOT NULL)
      ),
      FOREIGN KEY (environment_id, owner_scope)
        REFERENCES silan_scope_states (environment_id, owner_scope),
      FOREIGN KEY (environment_id, owner_scope, origin_experience_id, origin_experience_revision)
        REFERENCES silan_experiences (environment_id, owner_scope, experience_id, revision)
    )
  `;
  yield* sql`
    CREATE INDEX silan_spaces_scope_idx
      ON silan_spaces (environment_id, owner_scope, position DESC)
  `;
  yield* sql`
    CREATE INDEX silan_spaces_status_idx
      ON silan_spaces (environment_id, owner_scope, status, updated_at DESC, position DESC)
  `;
  yield* sql`
    CREATE INDEX silan_spaces_origin_conversation_idx
      ON silan_spaces (environment_id, owner_scope, origin_conversation_id, position DESC)
  `;

  yield* sql`
    CREATE VIRTUAL TABLE silan_space_fts USING fts5(
      tokens, environment_id UNINDEXED, owner_scope UNINDEXED,
      origin UNINDEXED, updated_at UNINDEXED,
      tokenize = 'unicode61 tokenchars ''_-./:#@'''
    )
  `;
  yield* sql`INSERT INTO silan_space_fts(silan_space_fts, rank) VALUES ('secure-delete', 1)`;

  yield* sql`
    CREATE TABLE silan_space_recall_links (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      space_id TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, space_id)
    ) WITHOUT ROWID
  `;

  yield* sql`
    CREATE TABLE silan_understanding_space_links (
      position INTEGER PRIMARY KEY,
      space_id TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE TABLE silan_space_mounts (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      mount_id TEXT NOT NULL,
      space_id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision > 0),
      kind TEXT NOT NULL CHECK (kind IN ('project')),
      project_id TEXT NOT NULL,
      label TEXT,
      is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
      sort_order REAL NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, mount_id),
      UNIQUE (environment_id, owner_scope, space_id, kind, project_id),
      FOREIGN KEY (environment_id, owner_scope, space_id)
        REFERENCES silan_spaces (environment_id, owner_scope, space_id) ON DELETE CASCADE
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE INDEX silan_space_mounts_space_idx
      ON silan_space_mounts (environment_id, owner_scope, space_id, sort_order ASC, mount_id ASC)
  `;
  yield* sql`
    CREATE INDEX silan_space_mounts_project_idx
      ON silan_space_mounts (environment_id, owner_scope, project_id)
  `;

  yield* sql`ALTER TABLE silan_conversations ADD COLUMN space_id TEXT`;
  yield* sql`
    CREATE INDEX silan_conversations_space_idx
      ON silan_conversations (environment_id, owner_scope, space_id, lifecycle, updated_at DESC, conversation_id DESC)
  `;

  yield* sql`ALTER TABLE silan_work_objects ADD COLUMN space_id TEXT`;
  yield* sql`
    CREATE INDEX silan_work_objects_space_idx
      ON silan_work_objects (environment_id, owner_scope, space_id, kind, lifecycle, object_id)
  `;

  yield* sql`ALTER TABLE silan_understandings ADD COLUMN space_id TEXT`;
});
