import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE silan_bot_categories (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      category_id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision > 0),
      name TEXT NOT NULL,
      sort_order REAL NOT NULL,
      collapsed INTEGER NOT NULL CHECK (collapsed IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, category_id),
      FOREIGN KEY (environment_id, owner_scope)
        REFERENCES silan_scope_states (environment_id, owner_scope)
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE INDEX silan_bot_categories_order_idx
      ON silan_bot_categories (environment_id, owner_scope, sort_order, category_id)
  `;

  yield* sql`
    CREATE TABLE silan_bots (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision > 0),
      lifecycle TEXT NOT NULL CHECK (lifecycle IN ('proposed', 'active', 'paused', 'archived')),
      tenancy TEXT NOT NULL CHECK (tenancy IN ('permanent', 'temporary')),
      category_id TEXT,
      leave_at_ms INTEGER,
      sort_order REAL NOT NULL,
      consecutive_failures INTEGER NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
      bot_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, bot_id),
      FOREIGN KEY (environment_id, owner_scope)
        REFERENCES silan_scope_states (environment_id, owner_scope)
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE INDEX silan_bots_roster_idx
      ON silan_bots (environment_id, owner_scope, lifecycle, tenancy, sort_order, bot_id)
  `;

  yield* sql`
    CREATE TABLE silan_project_governance (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      project_id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision > 0),
      lead_kind TEXT NOT NULL CHECK (lead_kind IN ('silan', 'bot')),
      lead_bot_id TEXT,
      rules_note_id TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, project_id),
      FOREIGN KEY (environment_id, owner_scope)
        REFERENCES silan_scope_states (environment_id, owner_scope)
    ) WITHOUT ROWID
  `;

  yield* sql`
    CREATE TABLE silan_bot_project_memberships (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      project_id TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision > 0),
      role TEXT NOT NULL CHECK (role IN ('lead', 'member', 'reviewer')),
      access TEXT NOT NULL CHECK (access IN ('readOnly', 'workspaceWrite', 'full')),
      who_can_assign TEXT NOT NULL CHECK (who_can_assign IN ('silanOnly', 'projectLead')),
      max_helpers INTEGER NOT NULL CHECK (max_helpers >= 0 AND max_helpers <= 8),
      membership_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, project_id, bot_id),
      FOREIGN KEY (environment_id, owner_scope, bot_id)
        REFERENCES silan_bots (environment_id, owner_scope, bot_id) ON DELETE CASCADE
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE INDEX silan_bot_memberships_bot_idx
      ON silan_bot_project_memberships (environment_id, owner_scope, bot_id, project_id)
  `;

  yield* sql`
    CREATE TABLE silan_bot_groups (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      group_id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision > 0),
      lifecycle TEXT NOT NULL CHECK (lifecycle IN ('active', 'archived')),
      project_id TEXT,
      conversation_id TEXT,
      group_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, group_id),
      FOREIGN KEY (environment_id, owner_scope)
        REFERENCES silan_scope_states (environment_id, owner_scope)
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE INDEX silan_bot_groups_lifecycle_idx
      ON silan_bot_groups (environment_id, owner_scope, lifecycle, updated_at DESC)
  `;

  yield* sql`
    CREATE TABLE silan_bot_threads (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      role_in_task TEXT NOT NULL CHECK (role_in_task IN ('lead', 'helper', 'reviewer')),
      parent_thread_id TEXT,
      delegation_depth INTEGER NOT NULL CHECK (delegation_depth >= 0 AND delegation_depth <= 2),
      effective_access TEXT NOT NULL CHECK (effective_access IN ('readOnly', 'workspaceWrite', 'full')),
      work_id TEXT,
      group_id TEXT,
      conversation_id TEXT,
      status TEXT NOT NULL CHECK (status IN ('starting', 'running', 'needsYou', 'completed', 'failed', 'cancelled')),
      provider_sequence INTEGER NOT NULL DEFAULT 0 CHECK (provider_sequence >= 0),
      run_id TEXT,
      headline TEXT,
      assignment_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, thread_id),
      FOREIGN KEY (environment_id, owner_scope, bot_id)
        REFERENCES silan_bots (environment_id, owner_scope, bot_id) ON DELETE CASCADE
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE INDEX silan_bot_threads_bot_idx
      ON silan_bot_threads (environment_id, owner_scope, bot_id, updated_at DESC)
  `;
  yield* sql`
    CREATE INDEX silan_bot_threads_project_idx
      ON silan_bot_threads (environment_id, owner_scope, project_id)
  `;
  yield* sql`
    CREATE INDEX silan_bot_threads_live_idx
      ON silan_bot_threads (status)
      WHERE work_id IS NULL AND status IN ('starting', 'running', 'needsYou')
  `;

  yield* sql`
    CREATE TABLE silan_bot_decisions (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      decision_id TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      project_id TEXT,
      thread_id TEXT NOT NULL,
      work_id TEXT,
      runtime_request_id TEXT,
      verdict TEXT NOT NULL CHECK (verdict IN ('pendingUser', 'silanApproved', 'silanDenied', 'userApproved', 'userDenied', 'undone')),
      decision_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      decided_at TEXT,
      PRIMARY KEY (environment_id, owner_scope, decision_id),
      FOREIGN KEY (environment_id, owner_scope, bot_id)
        REFERENCES silan_bots (environment_id, owner_scope, bot_id) ON DELETE CASCADE
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE INDEX silan_bot_decisions_verdict_idx
      ON silan_bot_decisions (environment_id, owner_scope, verdict, created_at DESC)
  `;
  yield* sql`
    CREATE INDEX silan_bot_decisions_thread_req_idx
      ON silan_bot_decisions (environment_id, owner_scope, thread_id, runtime_request_id)
  `;

  yield* sql`
    CREATE TABLE silan_note_block_authors (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      object_id TEXT NOT NULL,
      block_id TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision > 0),
      source_thread_id TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, object_id, block_id),
      FOREIGN KEY (environment_id, owner_scope, object_id, block_id)
        REFERENCES silan_note_blocks (environment_id, owner_scope, object_id, block_id) ON DELETE CASCADE,
      FOREIGN KEY (environment_id, owner_scope, bot_id)
        REFERENCES silan_bots (environment_id, owner_scope, bot_id) ON DELETE CASCADE
    ) WITHOUT ROWID
  `;
});
