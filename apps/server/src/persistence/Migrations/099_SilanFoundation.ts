import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE silan_scope_states (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      owner_principal_id TEXT NOT NULL,
      scope_context_epoch INTEGER NOT NULL CHECK (scope_context_epoch >= 0),
      event_sequence INTEGER NOT NULL DEFAULT 0 CHECK (event_sequence >= 0),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope)
    )
  `;
  yield* sql`
    CREATE TABLE silan_conversations (
      environment_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      created_by_principal_id TEXT NOT NULL,
      title TEXT,
      lifecycle TEXT NOT NULL CHECK (lifecycle IN ('active', 'archived')),
      revision INTEGER NOT NULL CHECK (revision > 0),
      message_count INTEGER NOT NULL CHECK (message_count >= 0),
      last_message_at TEXT,
      created_sequence INTEGER NOT NULL CHECK (created_sequence > 0),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      provenance_json TEXT,
      PRIMARY KEY (environment_id, conversation_id),
      UNIQUE (environment_id, owner_scope, conversation_id),
      FOREIGN KEY (environment_id, owner_scope)
        REFERENCES silan_scope_states (environment_id, owner_scope)
    )
  `;
  yield* sql`
    CREATE INDEX silan_conversations_page_idx
    ON silan_conversations (environment_id, owner_scope, lifecycle, updated_at DESC, conversation_id DESC)
  `;
  yield* sql`
    CREATE TABLE silan_conversation_messages (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      author_principal_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind = 'user'),
      ordinal INTEGER NOT NULL CHECK (ordinal > 0),
      sequence INTEGER NOT NULL CHECK (sequence > 0),
      content TEXT NOT NULL,
      client_metadata_json TEXT,
      lifecycle TEXT NOT NULL CHECK (lifecycle IN ('active', 'archived')),
      revision INTEGER NOT NULL CHECK (revision > 0),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      provenance_json TEXT,
      PRIMARY KEY (environment_id, conversation_id, message_id),
      UNIQUE (environment_id, owner_scope, conversation_id, ordinal),
      FOREIGN KEY (environment_id, owner_scope, conversation_id)
        REFERENCES silan_conversations (environment_id, owner_scope, conversation_id)
    )
  `;
  yield* sql`
    CREATE INDEX silan_conversation_messages_page_idx
    ON silan_conversation_messages (environment_id, owner_scope, conversation_id, ordinal DESC, message_id DESC)
  `;
  yield* sql`
    CREATE TABLE silan_command_receipts (
      environment_id TEXT NOT NULL,
      principal_id TEXT NOT NULL,
      target_scope TEXT NOT NULL,
      command_id TEXT NOT NULL,
      operation TEXT NOT NULL,
      payload_digest TEXT NOT NULL,
      result_json TEXT NOT NULL,
      PRIMARY KEY (environment_id, principal_id, target_scope, command_id),
      FOREIGN KEY (environment_id, target_scope)
        REFERENCES silan_scope_states (environment_id, owner_scope)
    )
  `;
});
