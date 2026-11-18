import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE alice_matters (
      position INTEGER PRIMARY KEY AUTOINCREMENT,
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      matter_id TEXT NOT NULL,
      author_principal_id TEXT NOT NULL,
      conversation_id TEXT,
      revision INTEGER NOT NULL CHECK (revision > 0),
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      open_question TEXT,
      origin TEXT NOT NULL CHECK (origin IN ('userStated', 'aliceInferred')),
      status TEXT NOT NULL CHECK (status IN ('candidate', 'active', 'paused', 'completed', 'abandoned')),
      experience_id TEXT NOT NULL,
      experience_revision INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (environment_id, owner_scope, matter_id),
      FOREIGN KEY (environment_id, owner_scope, conversation_id)
        REFERENCES alice_conversations (environment_id, owner_scope, conversation_id),
      FOREIGN KEY (environment_id, owner_scope, experience_id, experience_revision)
        REFERENCES alice_experiences (environment_id, owner_scope, experience_id, revision)
    )
  `;
  yield* sql`
    CREATE INDEX alice_matters_scope_idx ON alice_matters (environment_id, owner_scope, position DESC)
  `;
  yield* sql`
    CREATE INDEX alice_matters_active_conversation_idx
      ON alice_matters (environment_id, owner_scope, conversation_id, updated_at DESC, position DESC)
      WHERE status = 'active'
  `;
  yield* sql`
    CREATE VIRTUAL TABLE alice_matter_fts USING fts5(
      tokens, environment_id UNINDEXED, owner_scope UNINDEXED, origin UNINDEXED, updated_at UNINDEXED
    )
  `;
  yield* sql`INSERT INTO alice_matter_fts(alice_matter_fts, rank) VALUES ('secure-delete', 1)`;
  yield* sql`ALTER TABLE alice_understandings ADD COLUMN matter_id TEXT`;
  yield* sql`
    CREATE TABLE alice_matter_recall_links (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      matter_id TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, matter_id)
    )
  `;
  yield* sql`
    CREATE TABLE alice_understanding_recall_links (
      position INTEGER PRIMARY KEY,
      matter_id TEXT NOT NULL
    )
  `;
});
