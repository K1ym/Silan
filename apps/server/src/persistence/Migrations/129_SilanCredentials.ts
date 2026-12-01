import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE silan_credentials (
      credential_id TEXT NOT NULL,
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      principal_id TEXT NOT NULL,
      space_id TEXT,
      name TEXT NOT NULL,
      slug TEXT NOT NULL,
      service_kind TEXT NOT NULL CHECK (
        service_kind IN ('github', 'cloudflare', 'aws', 'openai', 'anthropic', 'npm', 'generic')
      ),
      env_var_name TEXT,
      storage_kind TEXT NOT NULL CHECK (storage_kind IN ('local', 'external_ref')),
      external_provider_id TEXT,
      external_reference TEXT,
      preview_hint TEXT NOT NULL,
      allowed_targets_json TEXT NOT NULL,
      usage_policy TEXT NOT NULL DEFAULT 'askBeforeUse' CHECK (
        usage_policy IN ('askBeforeUse', 'autoInScope')
      ),
      last_used_at TEXT,
      rotated_at TEXT,
      revoked_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, credential_id),
      CHECK (
        (storage_kind = 'local' AND external_provider_id IS NULL AND external_reference IS NULL)
        OR (
          storage_kind = 'external_ref'
          AND external_provider_id IS NOT NULL
          AND external_reference IS NOT NULL
        )
      ),
      FOREIGN KEY (environment_id, owner_scope)
        REFERENCES silan_scope_states (environment_id, owner_scope)
    ) WITHOUT ROWID
  `;

  yield* sql`
    CREATE UNIQUE INDEX silan_credentials_active_slug_idx
      ON silan_credentials (environment_id, owner_scope, slug)
      WHERE revoked_at IS NULL
  `;
  yield* sql`
    CREATE INDEX silan_credentials_scope_idx
      ON silan_credentials (environment_id, owner_scope, space_id, revoked_at, updated_at DESC)
  `;
  yield* sql`
    CREATE INDEX silan_credentials_service_idx
      ON silan_credentials (environment_id, owner_scope, service_kind, revoked_at)
  `;

  yield* sql`
    CREATE TABLE silan_credential_requests (
      request_id TEXT NOT NULL,
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      run_id TEXT,
      space_id TEXT,
      status TEXT NOT NULL CHECK (status IN ('pending', 'saved', 'cancelled', 'expired')),
      label TEXT NOT NULL,
      reason TEXT NOT NULL,
      service_kind TEXT CHECK (
        service_kind IS NULL
        OR service_kind IN ('github', 'cloudflare', 'aws', 'openai', 'anthropic', 'npm', 'generic')
      ),
      suggested_name TEXT,
      suggested_env_var TEXT,
      suggested_scope TEXT NOT NULL DEFAULT 'space' CHECK (suggested_scope IN ('space', 'global')),
      save_mode TEXT NOT NULL DEFAULT 'vault' CHECK (save_mode IN ('vault', 'oneTime')),
      url TEXT,
      credential_id TEXT,
      auto_continue INTEGER NOT NULL DEFAULT 1 CHECK (auto_continue IN (0, 1)),
      expires_at TEXT,
      created_at TEXT NOT NULL,
      resolved_at TEXT,
      PRIMARY KEY (environment_id, owner_scope, request_id),
      FOREIGN KEY (environment_id, owner_scope)
        REFERENCES silan_scope_states (environment_id, owner_scope)
    ) WITHOUT ROWID
  `;

  yield* sql`
    CREATE INDEX silan_credential_requests_conv_idx
      ON silan_credential_requests (environment_id, owner_scope, conversation_id, created_at DESC)
  `;
  yield* sql`
    CREATE INDEX silan_credential_requests_status_idx
      ON silan_credential_requests (environment_id, owner_scope, status, expires_at)
  `;
  yield* sql`
    CREATE INDEX silan_credential_requests_cred_idx
      ON silan_credential_requests (environment_id, owner_scope, credential_id)
      WHERE credential_id IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX silan_credential_requests_run_idx
      ON silan_credential_requests (environment_id, owner_scope, run_id)
      WHERE run_id IS NOT NULL
  `;

  yield* sql`
    CREATE TABLE silan_credential_audit (
      audit_id TEXT NOT NULL,
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      credential_id TEXT NOT NULL,
      action TEXT NOT NULL CHECK (action IN ('created', 'used', 'rotated', 'revoked', 'scope_changed')),
      actor_kind TEXT NOT NULL CHECK (actor_kind IN ('user', 'silanMcp', 'work', 'bot')),
      actor_ref TEXT,
      at TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, audit_id),
      FOREIGN KEY (environment_id, owner_scope)
        REFERENCES silan_scope_states (environment_id, owner_scope)
    ) WITHOUT ROWID
  `;

  yield* sql`
    CREATE INDEX silan_credential_audit_cred_idx
      ON silan_credential_audit (environment_id, owner_scope, credential_id, at DESC)
  `;
  yield* sql`
    CREATE INDEX silan_credential_audit_at_idx
      ON silan_credential_audit (environment_id, owner_scope, at DESC)
  `;
});
