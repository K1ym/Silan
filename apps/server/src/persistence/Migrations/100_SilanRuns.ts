import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE silan_conversations ADD COLUMN run_sequence INTEGER NOT NULL DEFAULT 0`;
  yield* sql`
    CREATE TABLE silan_runs (
      run_id TEXT PRIMARY KEY NOT NULL,
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      input_message_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      scope_context_epoch INTEGER NOT NULL,
      binding_json TEXT NOT NULL,
      materials_json TEXT NOT NULL,
      material_names_json TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed', 'interrupted')),
      text TEXT NOT NULL DEFAULT '',
      failure TEXT,
      sequence INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      lease TEXT,
      UNIQUE(environment_id, conversation_id, input_message_id),
      FOREIGN KEY (environment_id, owner_scope, conversation_id)
        REFERENCES silan_conversations (environment_id, owner_scope, conversation_id),
      FOREIGN KEY (environment_id, conversation_id, input_message_id)
        REFERENCES silan_conversation_messages (environment_id, conversation_id, message_id)
    )
  `;
  yield* sql`
    CREATE UNIQUE INDEX silan_runs_active_idx
    ON silan_runs (environment_id, owner_scope, conversation_id)
    WHERE status IN ('queued', 'running')
  `;
  yield* sql`
    CREATE TABLE silan_run_events (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      event_json TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, conversation_id, sequence),
      FOREIGN KEY (environment_id, owner_scope, conversation_id)
        REFERENCES silan_conversations (environment_id, owner_scope, conversation_id)
    )
  `;
  yield* sql`
    CREATE TABLE silan_outbox (
      channel TEXT NOT NULL CHECK (channel IN ('foreground','summary')),
      job_key TEXT NOT NULL,
      run_id TEXT NOT NULL REFERENCES silan_runs (run_id),
      lease TEXT,
      PRIMARY KEY (channel, job_key)
    )
  `;
  yield* sql`
    CREATE INDEX silan_outbox_claim_idx ON silan_outbox (channel) WHERE lease IS NULL
  `;
  yield* sql`
    CREATE TABLE silan_context_checkpoints (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      scope_context_epoch INTEGER NOT NULL,
      through_ordinal INTEGER NOT NULL,
      anchors_json TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, conversation_id),
      FOREIGN KEY (environment_id, owner_scope, conversation_id)
        REFERENCES silan_conversations (environment_id, owner_scope, conversation_id)
    )
  `;
});
