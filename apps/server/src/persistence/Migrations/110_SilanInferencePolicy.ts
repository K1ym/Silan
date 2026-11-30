import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE silan_matters ADD COLUMN adopted INTEGER NOT NULL DEFAULT 0 CHECK (adopted IN (0, 1))`;
  yield* sql`
    WITH history AS MATERIALIZED (
      SELECT environment_id, target_scope, command_id,
        json_extract(result_json, '$.matter.id') AS matter_id,
        json_extract(result_json, '$.matter.revision') AS revision,
        json_extract(result_json, '$.matter.status') AS status
      FROM silan_command_receipts
      WHERE operation = 'mutateMatter' AND json_valid(result_json)
    ),
    adoptions AS (
      SELECT next.environment_id, next.target_scope, next.matter_id
      FROM history next
      JOIN history previous ON previous.environment_id = next.environment_id
        AND previous.target_scope = next.target_scope AND previous.matter_id = next.matter_id
        AND previous.revision + 1 = next.revision
      WHERE previous.status = 'candidate' AND next.status = 'active' AND next.command_id NOT LIKE 'silan:%'
    )
    UPDATE silan_matters SET adopted = 1
    WHERE origin = 'userStated' OR (environment_id, owner_scope, matter_id) IN (
      SELECT environment_id, target_scope, matter_id FROM adoptions
    )
  `;

  yield* sql`ALTER TABLE silan_understandings ADD COLUMN rule_key TEXT`;
  yield* sql`ALTER TABLE silan_understandings ADD COLUMN rule_value TEXT`;
  yield* sql`ALTER TABLE silan_understandings ADD COLUMN inference_category TEXT`;
  yield* sql`ALTER TABLE silan_understandings ADD COLUMN expires_at TEXT`;
  yield* sql`ALTER TABLE silan_understandings ADD COLUMN supporting_experience_id TEXT`;
  yield* sql`ALTER TABLE silan_understandings ADD COLUMN supporting_experience_revision INTEGER`;
  yield* sql`ALTER TABLE silan_understandings ADD COLUMN evidence_quote TEXT`;
  yield* sql`
    ALTER TABLE silan_understandings ADD COLUMN context_use TEXT NOT NULL DEFAULT 'onRequest'
      CHECK (context_use IN ('onRequest', 'privateDefault'))
  `;
  yield* sql`
    CREATE INDEX silan_understanding_rules_idx ON silan_understandings (
      environment_id, owner_scope, rule_key, scope, status, conversation_id, position DESC
    ) WHERE rule_key IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX silan_understanding_expirations_idx
    ON silan_understandings (environment_id, owner_scope, expires_at) WHERE status = 'active' AND expires_at IS NOT NULL
  `;
  yield* sql`
    CREATE TABLE silan_inference_context_epochs (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      scope_id TEXT NOT NULL,
      epoch INTEGER NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, scope_id)
    ) WITHOUT ROWID
  `;
  // Legacy active status could come from a model confirmation or an abandoned lead reopened without adoption.
  yield* sql`
    INSERT INTO silan_inference_context_epochs (environment_id, owner_scope, scope_id, epoch)
    SELECT s.environment_id, s.owner_scope, '', s.scope_context_epoch + 1 FROM silan_scope_states s
    WHERE EXISTS (
      SELECT 1 FROM silan_matters m
      WHERE m.environment_id = s.environment_id AND m.owner_scope = s.owner_scope
        AND m.adopted = 0 AND m.status IN ('active', 'paused', 'completed')
    )
  `;
  yield* sql`
    UPDATE silan_scope_states AS s SET scope_context_epoch = scope_context_epoch + 1
    WHERE (s.environment_id, s.owner_scope) IN (SELECT environment_id, owner_scope FROM silan_inference_context_epochs)
  `;
  yield* sql`
    DELETE FROM silan_matter_fts WHERE rowid IN (SELECT position FROM silan_matters WHERE adopted = 0)
  `;
  yield* sql`
    DELETE FROM silan_matter_recall_links WHERE (environment_id, owner_scope, matter_id) IN (
      SELECT environment_id, owner_scope, matter_id FROM silan_matters WHERE adopted = 0
    )
  `;
  yield* sql`
    UPDATE silan_matters SET status = 'candidate', revision = revision + 1
    WHERE adopted = 0 AND status IN ('active', 'paused', 'completed')
  `;
  yield* sql`
    CREATE TABLE silan_understanding_suppressions (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      scope_kind TEXT NOT NULL CHECK (scope_kind IN ('owner', 'conversation')),
      scope_id TEXT NOT NULL,
      rule_key TEXT NOT NULL,
      mode TEXT NOT NULL CHECK (mode IN ('ignoreEarlier', 'block')),
      evidence_cutoff_sequence INTEGER NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, scope_kind, scope_id, rule_key)
    ) WITHOUT ROWID
  `;
});
