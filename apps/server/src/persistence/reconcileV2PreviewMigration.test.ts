import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

import { silanMigrationManifest } from "./silanMigrations.ts";
import { migrationManifest, runMigrations } from "./Migrations.ts";
import PullRequestFilesViewed from "./Migrations/053_PullRequestFilesViewed.ts";
import RemoveRedundantProjectionIndexes from "./Migrations/056_RemoveRedundantProjectionIndexes.ts";
import OrchestrationV2 from "./Migrations/055_OrchestrationV2.ts";

// Preview databases predate the Silan track, so its ledger stays out of these seeds.
const noSilanTrack = { silanToMigrationInclusive: 0 } as const;

const seedPreview = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* runMigrations({ toMigrationInclusive: 52, ...noSilanTrack });
  yield* Migrator.make({})({
    loader: Migrator.fromRecord({ "53_OrchestrationV2": OrchestrationV2 }),
  });
  yield* sql`
    INSERT INTO orchestration_v2_legacy_imports
      (thread_id, source_updated_at, shell_imported_at, transcript_imported_at, imported_message_count)
    VALUES ('preview-thread', '2026-09-15', '2026-09-15', '2026-09-16', 42)
  `;
  yield* sql`
    UPDATE effect_sql_migrations SET created_at = '2026-09-15 00:00:00' WHERE migration_id = 53
  `;
});

describe("V2 preview upgrade", () => {
  it.effect("upgrades a published preview without replaying V2 or losing import progress", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedPreview;
      const imports = yield* sql`SELECT * FROM orchestration_v2_legacy_imports`;
      assert.deepStrictEqual(yield* runMigrations(), [
        [53, "PullRequestFilesViewed"],
        [54, "ProjectionThreadsAutoSettleDisabledAt"],
        [56, "RemoveRedundantProjectionIndexes"],
        [57, "ScheduledTaskWebhooks"],
        [58, "WebhookRelayDeliveries"],
        [59, "McpAppModelContext"],
        [60, "ThreadSnapshotWindowIndexes"],
        [61, "PullRequestReviewGuides"],
        [62, "ThreadFailureLookupIndex"],
        [63, "DropUnusedV1Projections"],
        [64, "CanonicalizeThreadPullRequestLinks"],
        [65, "CodexUsageNativeTurnIndex"],
        [66, "RepairClientSettlementTimestamps"],
        [67, "WebhookDedupe"],
        [68, "ShellStopRequestIndex"],
        [69, "ThreadMessageSearch"],
        [70, "PeerLinks"],
        [71, "PeerLinkFence"],
        [72, "WaitingLinkRequestIndex"],
        [73, "ActiveTurnItemIndexes"],
        [74, "ExcludeAttachmentPlaceholdersFromSearch"],
        [75, "SubagentDeliveryState"],
        [76, "ProjectionProjectsPinArchive"],
        [77, "RepairBooleanSettledOverride"],
        [78, "DropOrchestrationEventCorrelationIndex"],
        [79, "DelegatedRecoveryIndexes"],
        [80, "ScheduledTaskThreadMode"],
        [81, "ProjectionMessageSearchText"],
        [82, "TurnItemConversationIndex"],
        [83, "CommandReadIndexes"],
        [84, "LastExecutedRunIndex"],
        [85, "TurnItemCounts"],
        [86, "QueuedTurnInputIndex"],
        [87, "ProjectionProjectsCustomTitle"],
        [88, "TurnItemTypeStatusIndex"],
        [89, "ShellThreadReadIndexes"],
        [90, "AuthConnectDevices"],
        [91, "AuthConnectDeniedRequests"],
        [92, "QueuedTurnInputIndexJsonValid"],
        [93, "ProviderTurnAttemptIndex"],
        [94, "TurnItemMessageOrdinalIndex"],
        [95, "TurnItemInlineWorkOutput"],
        [96, "RepairStaleTitleRegeneration"],
        [97, "IssueTrackerBindings"],
        [98, "ActiveShellIndexIndexes"],
        [99, "BackgroundRecoveryIndexes"],
        [100, "TurnStartReadIndexes"],
        [99, "SilanFoundation"],
        [100, "SilanRuns"],
        [101, "SilanRunSequences"],
        [102, "SilanExperiencesAndUnderstanding"],
        [103, "SilanMemory"],
        [104, "SilanMatters"],
        [105, "SilanRunActivity"],
        [106, "SilanNotesWorkspace"],
        [107, "SilanRunTruncation"],
        [108, "SilanLiveText"],
        [109, "SilanRunModelBinding"],
        [110, "SilanInferencePolicy"],
        [111, "SilanWork"],
        [112, "SilanDelegation"],
        [113, "SilanWorkVerification"],
        [114, "SilanRunBudgetLimit"],
        [115, "SilanSteering"],
        [116, "SilanRecovery"],
        [117, "SilanExtensions"],
        [118, "SilanBots"],
        [119, "SilanSpaces"],
        [120, "SilanSpaceBots"],
        [121, "SilanMessageAttachments"],
        [122, "SilanHerMemoryAndUnderstanding"],
        [123, "SilanConversationQueue"],
        [124, "SilanBotRunnerOverrides"],
        [125, "SilanUnifiedMemory"],
        [126, "SilanNoteFiles"],
        [127, "SilanMemoryGrantsAndAudit"],
        [128, "SilanSpaceMountPathsAndConversations"],
        [129, "SilanCredentials"],
        [130, "SilanMemoryConsolidation"],
      ]);
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(yield* sql`SELECT * FROM orchestration_v2_legacy_imports`, imports);
      const history = yield* sql<{ readonly migration_id: number; readonly name: string }>`
        SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
      `;
      assert.deepStrictEqual(
        history.map((row) => [row.migration_id, row.name] as const),
        migrationManifest,
      );
      const silanHistory = yield* sql<{ readonly migration_id: number; readonly name: string }>`
        SELECT migration_id, name FROM silan_migrations ORDER BY migration_id
      `;
      assert.deepStrictEqual(
        silanHistory.map((row) => [row.migration_id, row.name] as const),
        silanMigrationManifest,
      );
      assert.deepStrictEqual(
        yield* sql`SELECT created_at FROM effect_sql_migrations WHERE migration_id = 55`,
        [{ created_at: "2026-09-15 00:00:00" }],
      );
      yield* sql`
        INSERT INTO pull_request_files_viewed
          (provider, host, repository, number, viewer, path, revision, viewed_at)
        VALUES ('github', 'github.com', 'owner/repo', 1, 'viewer', 'file.ts', 'revision', '2026-09-17')
      `;
      assert.strictEqual((yield* sql`SELECT * FROM pull_request_files_viewed`).length, 1);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect.each([false, true])(
    "upgrades preview migration 54 with index cleanup %s",
    (withIndexes) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: 52, ...noSilanTrack });
        yield* Migrator.make({})({
          loader: Migrator.fromRecord({
            "53_PullRequestFilesViewed": PullRequestFilesViewed,
            "54_OrchestrationV2": OrchestrationV2,
            ...(withIndexes
              ? { "55_RemoveRedundantProjectionIndexes": RemoveRedundantProjectionIndexes }
              : {}),
          }),
        });
        yield* runMigrations();
        assert.deepStrictEqual(yield* runMigrations(), []);
        const history = yield* sql<{
          readonly migration_id: number;
          readonly name: string;
        }>`SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id`;
        assert.deepStrictEqual(
          history.map((row) => [row.migration_id, row.name] as const),
          migrationManifest,
        );
        const silanHistory = yield* sql<{
          readonly migration_id: number;
          readonly name: string;
        }>`SELECT migration_id, name FROM silan_migrations ORDER BY migration_id`;
        assert.deepStrictEqual(
          silanHistory.map((row) => [row.migration_id, row.name] as const),
          silanMigrationManifest,
        );
        const columns = yield* sql<{
          readonly name: string;
        }>`PRAGMA table_info(projection_threads)`;
        assert.ok(columns.some((column) => column.name === "auto_settle_disabled_at"));
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("rolls back schema and ledger together on failure and can retry", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedPreview;
      yield* sql`
        CREATE TRIGGER fail_preview_upgrade BEFORE INSERT ON effect_sql_migrations
        WHEN NEW.name = 'PullRequestFilesViewed'
        BEGIN SELECT RAISE(ABORT, 'injected failure'); END
      `;
      assert.ok(Exit.isFailure(yield* Effect.exit(runMigrations())));
      assert.deepStrictEqual(
        yield* sql`SELECT migration_id, name FROM effect_sql_migrations WHERE migration_id >= 53`,
        [{ migration_id: 53, name: "OrchestrationV2" }],
      );
      assert.deepStrictEqual(
        yield* sql`SELECT name FROM sqlite_master WHERE name = 'pull_request_files_viewed'`,
        [],
      );
      assert.strictEqual((yield* sql`SELECT * FROM orchestration_v2_legacy_imports`).length, 1);
      yield* sql`DROP TRIGGER fail_preview_upgrade`;
      assert.deepStrictEqual(yield* runMigrations(), [
        [53, "PullRequestFilesViewed"],
        [54, "ProjectionThreadsAutoSettleDisabledAt"],
        [56, "RemoveRedundantProjectionIndexes"],
        [57, "ScheduledTaskWebhooks"],
        [58, "WebhookRelayDeliveries"],
        [59, "McpAppModelContext"],
        [60, "ThreadSnapshotWindowIndexes"],
        [61, "PullRequestReviewGuides"],
        [62, "ThreadFailureLookupIndex"],
        [63, "DropUnusedV1Projections"],
        [64, "CanonicalizeThreadPullRequestLinks"],
        [65, "CodexUsageNativeTurnIndex"],
        [66, "RepairClientSettlementTimestamps"],
        [67, "WebhookDedupe"],
        [68, "ShellStopRequestIndex"],
        [69, "ThreadMessageSearch"],
        [70, "PeerLinks"],
        [71, "PeerLinkFence"],
        [72, "WaitingLinkRequestIndex"],
        [73, "ActiveTurnItemIndexes"],
        [74, "ExcludeAttachmentPlaceholdersFromSearch"],
        [75, "SubagentDeliveryState"],
        [76, "ProjectionProjectsPinArchive"],
        [77, "RepairBooleanSettledOverride"],
        [78, "DropOrchestrationEventCorrelationIndex"],
        [79, "DelegatedRecoveryIndexes"],
        [80, "ScheduledTaskThreadMode"],
        [81, "ProjectionMessageSearchText"],
        [82, "TurnItemConversationIndex"],
        [83, "CommandReadIndexes"],
        [84, "LastExecutedRunIndex"],
        [85, "TurnItemCounts"],
        [86, "QueuedTurnInputIndex"],
        [87, "ProjectionProjectsCustomTitle"],
        [88, "TurnItemTypeStatusIndex"],
        [89, "ShellThreadReadIndexes"],
        [90, "AuthConnectDevices"],
        [91, "AuthConnectDeniedRequests"],
        [92, "QueuedTurnInputIndexJsonValid"],
        [93, "ProviderTurnAttemptIndex"],
        [94, "TurnItemMessageOrdinalIndex"],
        [95, "TurnItemInlineWorkOutput"],
        [96, "RepairStaleTitleRegeneration"],
        [97, "IssueTrackerBindings"],
        [98, "ActiveShellIndexIndexes"],
        [99, "BackgroundRecoveryIndexes"],
        [100, "TurnStartReadIndexes"],
        [99, "SilanFoundation"],
        [100, "SilanRuns"],
        [101, "SilanRunSequences"],
        [102, "SilanExperiencesAndUnderstanding"],
        [103, "SilanMemory"],
        [104, "SilanMatters"],
        [105, "SilanRunActivity"],
        [106, "SilanNotesWorkspace"],
        [107, "SilanRunTruncation"],
        [108, "SilanLiveText"],
        [109, "SilanRunModelBinding"],
        [110, "SilanInferencePolicy"],
        [111, "SilanWork"],
        [112, "SilanDelegation"],
        [113, "SilanWorkVerification"],
        [114, "SilanRunBudgetLimit"],
        [115, "SilanSteering"],
        [116, "SilanRecovery"],
        [117, "SilanExtensions"],
        [118, "SilanBots"],
        [119, "SilanSpaces"],
        [120, "SilanSpaceBots"],
        [121, "SilanMessageAttachments"],
        [122, "SilanHerMemoryAndUnderstanding"],
        [123, "SilanConversationQueue"],
        [124, "SilanBotRunnerOverrides"],
        [125, "SilanUnifiedMemory"],
        [126, "SilanNoteFiles"],
        [127, "SilanMemoryGrantsAndAudit"],
        [128, "SilanSpaceMountPathsAndConversations"],
        [129, "SilanCredentials"],
        [130, "SilanMemoryConsolidation"],
      ]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("refuses unexpected later migrations without modifying their history", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedPreview;
      yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (54, 'UnknownFork')`;
      const history = yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`;
      assert.ok(Exit.isFailure(yield* Effect.exit(runMigrations())));
      assert.deepStrictEqual(
        yield* sql`SELECT * FROM effect_sql_migrations ORDER BY migration_id`,
        history,
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});

it.effect(
  "preserves client matter adoptions while removing legacy model activations from recall",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ silanToMigrationInclusive: 109 });
      yield* sql`INSERT INTO silan_scope_states VALUES ('env', 'owner', 'owner', 3, 0, 'now', 'now')`;
      yield* sql`
      INSERT INTO silan_conversations (
        environment_id, conversation_id, owner_scope, created_by_principal_id, lifecycle,
        revision, message_count, created_sequence, created_at, updated_at
      ) VALUES ('env', 'chat', 'owner', 'owner', 'active', 1, 0, 1, 'now', 'now')
    `;
      yield* sql`
      INSERT INTO silan_experiences VALUES ('env', 'owner', 'experience', 1, 'chat', 'message', 1, 'owner', 'now', 'now', 'Source')
    `;
      yield* sql`
      INSERT INTO silan_matters (
        position, environment_id, owner_scope, matter_id, author_principal_id, revision,
        title, summary, origin, status, experience_id, experience_revision, created_at, updated_at
      ) VALUES
        (1, 'env', 'owner', 'client', 'silan', 2, 'Client', 'Client adoption', 'silanInferred', 'active', 'experience', 1, 'now', 'now'),
        (2, 'env', 'owner', 'model', 'silan', 2, 'Model', 'Model activation', 'silanInferred', 'active', 'experience', 1, 'now', 'now'),
        (3, 'env', 'owner', 'reopened', 'silan', 3, 'Reopened', 'Skipped adoption', 'silanInferred', 'active', 'experience', 1, 'now', 'now')
    `;
      for (const [matter, actions] of [
        [
          "client",
          [
            ["new-client", "candidate"],
            ["client-confirm", "active"],
          ],
        ],
        [
          "model",
          [
            ["new-model", "candidate"],
            ["silan:old-run:1:0:0", "active"],
          ],
        ],
        [
          "reopened",
          [
            ["new-lead", "candidate"],
            ["abandon", "abandoned"],
            ["reopen", "active"],
          ],
        ],
      ] as const) {
        for (const [index, [command, status]] of actions.entries()) {
          const receipt = JSON.stringify({ matter: { id: matter, revision: index + 1, status } });
          yield* sql`
          INSERT INTO silan_command_receipts VALUES ('env', 'owner', 'owner', ${command}, 'mutateMatter', 'digest', ${receipt})
        `;
        }
      }
      yield* sql`
      INSERT INTO silan_matter_fts (rowid, tokens)
      SELECT position, title FROM silan_matters
    `;
      yield* sql`
      INSERT INTO silan_matter_recall_links SELECT environment_id, owner_scope, matter_id FROM silan_matters
    `;
      assert.deepEqual(yield* runMigrations({ silanToMigrationInclusive: 118 }), [
        [110, "SilanInferencePolicy"],
        [111, "SilanWork"],
        [112, "SilanDelegation"],
        [113, "SilanWorkVerification"],
        [114, "SilanRunBudgetLimit"],
        [115, "SilanSteering"],
        [116, "SilanRecovery"],
        [117, "SilanExtensions"],
        [118, "SilanBots"],
      ]);
      assert.deepEqual(
        yield* sql`SELECT matter_id, adopted, revision, status FROM silan_matters ORDER BY position`,
        [
          { matter_id: "client", adopted: 1, revision: 2, status: "active" },
          { matter_id: "model", adopted: 0, revision: 3, status: "candidate" },
          { matter_id: "reopened", adopted: 0, revision: 4, status: "candidate" },
        ],
      );
      assert.deepEqual(yield* sql`SELECT rowid FROM silan_matter_fts`, [{ rowid: 1 }]);
      assert.deepEqual(yield* sql`SELECT matter_id FROM silan_matter_recall_links`, [
        { matter_id: "client" },
      ]);
      assert.deepEqual(yield* sql`SELECT scope_context_epoch FROM silan_scope_states`, [
        { scope_context_epoch: 4 },
      ]);
      assert.deepEqual(yield* runMigrations(), [
        [119, "SilanSpaces"],
        [120, "SilanSpaceBots"],
        [121, "SilanMessageAttachments"],
        [122, "SilanHerMemoryAndUnderstanding"],
        [123, "SilanConversationQueue"],
        [124, "SilanBotRunnerOverrides"],
        [125, "SilanUnifiedMemory"],
        [126, "SilanNoteFiles"],
        [127, "SilanMemoryGrantsAndAudit"],
        [128, "SilanSpaceMountPathsAndConversations"],
        [129, "SilanCredentials"],
        [130, "SilanMemoryConsolidation"],
      ]);
      assert.deepEqual(
        yield* sql`SELECT name FROM sqlite_master WHERE name IN ('silan_matters', 'silan_matter_fts')`,
        [],
      );
      assert.deepEqual(
        yield* sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('silan_spaces', 'silan_space_mounts') ORDER BY name`,
        [{ name: "silan_space_mounts" }, { name: "silan_spaces" }],
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect(
  "backfills SpaceMount paths from projection_projects in migration 128 and marks missing projects for relink",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ silanToMigrationInclusive: 127 });
      yield* sql`
        INSERT INTO silan_scope_states VALUES ('env', 'owner', 'owner', 1, 0, '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')
      `;
      yield* sql`
        INSERT INTO silan_spaces (
          environment_id, owner_scope, space_id, author_principal_id, revision,
          title, goal, origin, status, adopted, created_at, updated_at
        ) VALUES (
          'env', 'owner', 'space-1', 'owner', 1,
          'Work Space', 'Backfill mounts', 'userStated', 'active', 1,
          '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z'
        )
      `;
      yield* sql`
        INSERT INTO projection_projects (
          project_id, title, workspace_root, scripts_json, created_at, updated_at, deleted_at
        ) VALUES
          ('proj-alive', 'Alive Repo', '/repos/alive', '[]', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', NULL),
          ('proj-deleted', 'Deleted Repo', '/repos/deleted', '[]', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', '2026-11-02T00:00:00.000Z')
      `;
      yield* sql`
        INSERT INTO silan_space_mounts (
          environment_id, owner_scope, mount_id, space_id, revision, kind, project_id,
          label, is_default, sort_order, created_at, updated_at
        ) VALUES
          ('env', 'owner', 'mount-alive', 'space-1', 1, 'project', 'proj-alive', 'Main', 1, 10, '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z'),
          ('env', 'owner', 'mount-deleted', 'space-1', 1, 'project', 'proj-deleted', NULL, 0, 20, '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z'),
          ('env', 'owner', 'mount-gone', 'space-1', 1, 'project', 'proj-missing', NULL, 0, 30, '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')
      `;

      assert.deepEqual(yield* runMigrations(), [
        [128, "SilanSpaceMountPathsAndConversations"],
        [129, "SilanCredentials"],
        [130, "SilanMemoryConsolidation"],
      ]);

      assert.deepEqual(
        yield* sql`
          SELECT mount_id, workspace_root, repo_title, repo_root, current_branch, default_branch, needs_relink
          FROM silan_space_mounts
          ORDER BY sort_order ASC
        `,
        [
          {
            mount_id: "mount-alive",
            workspace_root: "/repos/alive",
            repo_title: "Alive Repo",
            repo_root: null,
            current_branch: null,
            default_branch: null,
            needs_relink: 0,
          },
          {
            mount_id: "mount-deleted",
            workspace_root: null,
            repo_title: null,
            repo_root: null,
            current_branch: null,
            default_branch: null,
            needs_relink: 1,
          },
          {
            mount_id: "mount-gone",
            workspace_root: null,
            repo_title: null,
            repo_root: null,
            current_branch: null,
            default_branch: null,
            needs_relink: 1,
          },
        ],
      );

      const convCols = yield* sql<{ readonly name: string }>`
        SELECT name FROM pragma_table_info('silan_conversations')
        WHERE name IN ('mount_id', 'forked_from_conversation_id', 'forked_from_message_id', 'forked_from_run_id')
        ORDER BY name
      `;
      assert.deepEqual(
        convCols.map((c) => c.name),
        ["forked_from_conversation_id", "forked_from_message_id", "forked_from_run_id", "mount_id"],
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect(
  "upgrades from migration 128 to 129 creating Silan credentials tables and constraints",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ silanToMigrationInclusive: 128 });
      yield* sql`
      INSERT INTO silan_scope_states VALUES ('env', 'owner', 'owner', 1, 0, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')
    `;

      assert.deepEqual(yield* runMigrations(), [
        [129, "SilanCredentials"],
        [130, "SilanMemoryConsolidation"],
      ]);
      assert.deepEqual(yield* runMigrations(), []);

      const tables = yield* sql<{ readonly name: string }>`
      SELECT name FROM sqlite_master
      WHERE type = 'table' AND name IN ('silan_credentials', 'silan_credential_requests', 'silan_credential_audit')
      ORDER BY name
    `;
      assert.deepEqual(
        tables.map((t) => t.name),
        ["silan_credential_audit", "silan_credential_requests", "silan_credentials"],
      );

      const credCols = yield* sql<{ readonly name: string }>`
      SELECT name FROM pragma_table_info('silan_credentials')
    `;
      assert.isFalse(
        credCols.some((c) => c.name === "value" || c.name === "secret" || c.name === "plaintext"),
      );

      // Reject external_ref without provider/reference pointer.
      const invalidExternal = yield* Effect.exit(
        sql`
        INSERT INTO silan_credentials (
          credential_id, environment_id, owner_scope, principal_id, space_id,
          name, slug, service_kind, env_var_name, storage_kind,
          external_provider_id, external_reference, preview_hint,
          allowed_targets_json, usage_policy, created_at, updated_at
        ) VALUES (
          'cred-bad', 'env', 'owner', 'owner', NULL,
          'Bad External', 'bad-external', 'github', 'GITHUB_TOKEN', 'external_ref',
          NULL, NULL, '••••', '["silanMcp"]', 'askBeforeUse',
          '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z'
        )
      `,
      );
      assert.isTrue(Exit.isFailure(invalidExternal));

      // Active slug uniqueness allows reusing a slug once the prior row is revoked.
      yield* sql`
      INSERT INTO silan_credentials (
        credential_id, environment_id, owner_scope, principal_id, space_id,
        name, slug, service_kind, env_var_name, storage_kind,
        external_provider_id, external_reference, preview_hint,
        allowed_targets_json, usage_policy, revoked_at, created_at, updated_at
      ) VALUES (
        'cred-1', 'env', 'owner', 'owner', NULL,
        'GitHub', 'github-main', 'github', 'GITHUB_TOKEN', 'local',
        NULL, NULL, 'ghp_••••9f2a', '["silanMcp"]', 'askBeforeUse',
        '2026-12-01T00:01:00.000Z', '2026-12-01T00:00:00.000Z', '2026-12-01T00:01:00.000Z'
      )
    `;
      yield* sql`
      INSERT INTO silan_credentials (
        credential_id, environment_id, owner_scope, principal_id, space_id,
        name, slug, service_kind, env_var_name, storage_kind,
        external_provider_id, external_reference, preview_hint,
        allowed_targets_json, usage_policy, revoked_at, created_at, updated_at
      ) VALUES (
        'cred-2', 'env', 'owner', 'owner', NULL,
        'GitHub', 'github-main', 'github', 'GITHUB_TOKEN', 'local',
        NULL, NULL, 'ghp_••••4b1c', '["silanMcp"]', 'askBeforeUse',
        NULL, '2026-12-01T00:02:00.000Z', '2026-12-01T00:02:00.000Z'
      )
    `;
      const dupActiveSlug = yield* Effect.exit(
        sql`
        INSERT INTO silan_credentials (
          credential_id, environment_id, owner_scope, principal_id, space_id,
          name, slug, service_kind, env_var_name, storage_kind,
          external_provider_id, external_reference, preview_hint,
          allowed_targets_json, usage_policy, revoked_at, created_at, updated_at
        ) VALUES (
          'cred-3', 'env', 'owner', 'owner', NULL,
          'GitHub', 'github-main', 'github', 'GITHUB_TOKEN', 'local',
          NULL, NULL, 'ghp_••••0000', '["silanMcp"]', 'askBeforeUse',
          NULL, '2026-12-01T00:03:00.000Z', '2026-12-01T00:03:00.000Z'
        )
      `,
      );
      assert.isTrue(Exit.isFailure(dupActiveSlug));
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.effect(
  "upgrades from migration 129 to 130 creating memory consolidation and restoration tables",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ silanToMigrationInclusive: 129 });
      yield* sql`
        INSERT INTO silan_scope_states VALUES ('env', 'owner', 'owner', 1, 0, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')
      `;

      assert.deepEqual(yield* runMigrations(), [[130, "SilanMemoryConsolidation"]]);
      assert.deepEqual(yield* runMigrations(), []);

      const tables = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master
        WHERE type = 'table' AND name IN (
          'silan_memory_consolidation_watermarks',
          'silan_memory_consolidation_batches',
          'silan_memory_restorations'
        )
        ORDER BY name
      `;
      assert.deepEqual(
        tables.map((t) => t.name),
        [
          "silan_memory_consolidation_batches",
          "silan_memory_consolidation_watermarks",
          "silan_memory_restorations",
        ],
      );

      const indexes = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master
        WHERE type = 'index' AND name IN (
          'silan_memory_entries_retracted_updated_idx',
          'silan_memory_suppressions_block_updated_idx'
        )
        ORDER BY name
      `;
      assert.deepEqual(
        indexes.map((idx) => idx.name),
        [
          "silan_memory_entries_retracted_updated_idx",
          "silan_memory_suppressions_block_updated_idx",
        ],
      );

      // Reject a space-scoped consolidation batch missing space_id.
      const invalidBatchScope = yield* Effect.exit(
        sql`
          INSERT INTO silan_memory_consolidation_batches (
            batch_id, environment_id, owner_scope, trigger, mode, status,
            scope_kind, space_id, conversation_id, summary, operations_json, snapshots_json,
            model, usage_day, input_tokens, output_tokens, cost_usd, created_at
          ) VALUES (
            'batch-bad', 'env', 'owner', 'manual', 'llm', 'applied',
            'space', NULL, NULL, 'bad', '[]', '[]',
            NULL, '2026-12-02', 0, 0, 0, '2026-12-02T00:00:00.000Z'
          )
        `,
      );
      assert.isTrue(Exit.isFailure(invalidBatchScope));

      // Valid watermark, batch, and restoration rows persist cleanly.
      yield* sql`
        INSERT INTO silan_memory_consolidation_watermarks VALUES (
          'env', 'owner', '', 3, '2026-12-02T00:00:00.000Z', '2026-12-02T00:00:00.000Z', '2026-12-02T00:00:00.000Z'
        )
      `;
      yield* sql`
        INSERT INTO silan_memory_consolidation_batches (
          batch_id, environment_id, owner_scope, trigger, mode, status,
          scope_kind, space_id, conversation_id, summary, operations_json, snapshots_json,
          model, usage_day, input_tokens, output_tokens, cost_usd, created_at
        ) VALUES (
          'batch-ok', 'env', 'owner', 'idle', 'deterministic', 'applied',
          'global', NULL, NULL, 'Merged 1 duplicate', '[]', '[]',
          NULL, '2026-12-02', 0, 0, 0, '2026-12-02T00:00:00.000Z'
        )
      `;
      yield* sql`
        INSERT INTO silan_memory_restorations (
          restoration_id, environment_id, owner_scope, conversation_id, run_id,
          memory_id, lineage_id, restored_revision, previous_status, attempted_action,
          reason, memory_summary, memory_body, acknowledged_at, created_at
        ) VALUES (
          'rest-1', 'env', 'owner', 'conv-1', 'run-1',
          'mem-1', 'mem-1', 2, 'active', 'retract',
          'Retracted without explicit user forget intent', 'Prefers dark mode', 'Prefers dark mode',
          NULL, '2026-12-02T00:00:00.000Z'
        )
      `;
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
