import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`ALTER TABLE alice_runs ADD COLUMN context_text_offset INTEGER NOT NULL DEFAULT 0`;
  yield* sql`ALTER TABLE alice_conversations ADD COLUMN custom_title INTEGER NOT NULL DEFAULT 0`;
  // Model writes used run-derived command IDs before title provenance was persisted.
  yield* sql`
    UPDATE alice_conversations AS c SET custom_title = 1
    WHERE EXISTS (
      SELECT 1 FROM alice_command_receipts AS r
      WHERE r.environment_id = c.environment_id AND r.target_scope = c.owner_scope
        AND r.operation = 'setConversationTitle' AND r.command_id NOT LIKE 'alice:%'
        AND json_extract(r.result_json, '$.conversation.id') = c.conversation_id
    )
  `;
  yield* sql`
    CREATE TABLE alice_experiences (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      experience_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      conversation_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      message_revision INTEGER NOT NULL,
      author_principal_id TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      content TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, experience_id, revision),
      UNIQUE (environment_id, owner_scope, conversation_id, message_id, message_revision),
      FOREIGN KEY (environment_id, owner_scope, conversation_id)
        REFERENCES alice_conversations (environment_id, owner_scope, conversation_id)
    )
  `;
  yield* sql`
    CREATE TABLE alice_understandings (
      position INTEGER PRIMARY KEY AUTOINCREMENT,
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      understanding_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      author_principal_id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision > 0),
      text TEXT NOT NULL,
      scope TEXT NOT NULL CHECK (scope IN ('conversation', 'owner')),
      origin TEXT NOT NULL CHECK (origin IN ('userStated', 'aliceInferred', 'thirdPartyClaim')),
      status TEXT NOT NULL CHECK (status IN ('active', 'candidate', 'superseded', 'retracted', 'paused')),
      confirmed INTEGER NOT NULL CHECK (confirmed IN (0, 1)),
      experience_id TEXT NOT NULL,
      experience_revision INTEGER NOT NULL,
      superseded_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (environment_id, owner_scope, understanding_id),
      FOREIGN KEY (environment_id, owner_scope, conversation_id)
        REFERENCES alice_conversations (environment_id, owner_scope, conversation_id),
      FOREIGN KEY (environment_id, owner_scope, experience_id, experience_revision)
        REFERENCES alice_experiences (environment_id, owner_scope, experience_id, revision),
      FOREIGN KEY (environment_id, owner_scope, superseded_by)
        REFERENCES alice_understandings (environment_id, owner_scope, understanding_id)
    )
  `;
  yield* sql`
    CREATE INDEX alice_understandings_scope_idx
    ON alice_understandings (environment_id, owner_scope, position DESC)
  `;
  yield* sql`
    CREATE INDEX alice_understandings_candidates_idx
    ON alice_understandings (environment_id, owner_scope, scope, text, origin)
    WHERE status = 'candidate'
  `;
  yield* sql`
    CREATE VIRTUAL TABLE alice_understanding_fts USING fts5(
      tokens,
      environment_id UNINDEXED, owner_scope UNINDEXED, conversation_id UNINDEXED,
      understanding_id UNINDEXED, revision UNINDEXED, text UNINDEXED,
      scope UNINDEXED, origin UNINDEXED, confirmed UNINDEXED, updated_at UNINDEXED,
      experience_id UNINDEXED, experience_revision UNINDEXED
    )
  `;
});
