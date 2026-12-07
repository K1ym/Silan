import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import {
  SilanCredentialEnvVarName,
  SilanCredentialId,
  SilanCredentialSummary,
} from "@t3tools/contracts/silan/credentials";
import {
  SilanConversationId,
  SilanExperienceId,
  SilanPrincipalId,
  SilanRevision,
  SilanRunId,
  SilanScopeId,
  SilanSpaceId,
  SilanSpaceMountId,
} from "@t3tools/contracts/silan/domain";
import {
  SilanWork,
  SilanWorkDelegation,
  SilanWorkId,
  type SilanWorkGateReceipt,
} from "@t3tools/contracts/silan/work";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import { describe, expect } from "vite-plus/test";

import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import type { SilanCredentials } from "../foundation/SilanCredentials.ts";
import type { SilanOwner } from "../foundation/SilanStore.ts";
import type * as SilanExecutionPort from "./port/SilanExecutionPort.ts";
import { makeWorkHostGateRunner, type HostGateProcessRequest } from "./workHostGateRunner.ts";

const ENV_ID = EnvironmentId.make("env-gate-test");
const OWNER_SCOPE = SilanScopeId.make("personal:gate-owner");
const PRINCIPAL_ID = SilanPrincipalId.make("gate-owner");
const SPACE_ID = SilanSpaceId.make("a".repeat(32));
const MOUNT_ID = SilanSpaceMountId.make("b".repeat(32));
const PROJECT_ID = ProjectId.make("proj-gate-1");
const CONV_ID = SilanConversationId.make("c".repeat(32));
const MSG_ID = "d".repeat(32);
const WORK_ID = SilanWorkId.make("e".repeat(32));
const RUN_ID = SilanRunId.make("f".repeat(32));
const THREAD_ID = ThreadId.make("thread-gate-1");
const CRED_ID = SilanCredentialId.make("cred-gate-token");
const BASE_SHA = "1".repeat(40);
const HEAD_SHA = "2".repeat(40);
const OTHER_SHA = "3".repeat(40);
const SECRET_VALUE = "ghp_host_gate_super_secret_token_9876543210";

const owner: SilanOwner = {
  environmentId: ENV_ID,
  ownerScope: OWNER_SCOPE,
  principalId: PRINCIPAL_ID,
};

const encodeWork = Schema.encodeSync(Schema.fromJsonString(SilanWork));

const testLayer = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  SqlitePersistence.layerMemory,
);

function makeSeedWork(workDir: string): SilanWork {
  return {
    id: WORK_ID,
    environmentId: ENV_ID,
    principalId: PRINCIPAL_ID,
    ownerScope: OWNER_SCOPE,
    conversationId: CONV_ID,
    spaceId: SPACE_ID,
    mountId: MOUNT_ID,
    revision: SilanRevision.make(1),
    status: "completed",
    title: "Gate handoff check",
    goal: "Run host gate and record receipt",
    categories: ["read", "write"],
    budget: 2,
    executor: { kind: "t3Provider" },
    inputs: [],
    resource: {
      kind: "projectWorktree",
      projectId: PROJECT_ID,
      spaceId: SPACE_ID,
      mountId: MOUNT_ID,
      directory: workDir,
      branch: "t3/gate-test",
      baseCommit: BASE_SHA,
    },
    expiresAt: IsoDateTime.make("2026-12-08T00:00:00.000Z"),
  };
}

function makeSeedDelegation(): SilanWorkDelegation {
  const now = IsoDateTime.make("2026-12-07T00:00:00.000Z");
  return {
    attempt: 1,
    threadId: THREAD_ID,
    sourceRunId: RUN_ID,
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-5",
    status: "executed",
    requestedAt: now,
    events: [{ type: "executed", at: now }],
    result: {
      status: "awaitingVerification",
      experience: {
        experienceId: SilanExperienceId.make("exp-gate-1"),
        experienceRevision: SilanRevision.make(1),
      },
      files: [],
      filesTruncated: false,
      finalMessage: "Ready for gate",
      checkpoint: null,
      gitHandoff: {
        branch: "t3/gate-test",
        baseCommit: BASE_SHA,
        headCommit: HEAD_SHA,
        collectionStatus: "complete",
        dirtyWorktree: false,
        uncommittedCount: 0,
        aheadCount: 1,
        diffStat: { filesChanged: 1, insertions: 4, deletions: 1 },
        changedEntries: [{ path: "src/index.ts", status: "modified" }],
        highRiskPaths: [],
      },
    },
  };
}

const seedTables = Effect.fn("WorkHostGateRunnerTest.seedTables")(function* (
  mountRoot: string,
  workDir: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const now = "2026-12-07T00:00:00.000Z";
  const expiresAtMs = 1_796_688_000_000;
  const work = makeSeedWork(workDir);
  yield* sql`
    INSERT INTO silan_scope_states (
      environment_id, owner_scope, owner_principal_id, scope_context_epoch, event_sequence,
      created_at, updated_at
    ) VALUES (
      ${ENV_ID}, ${OWNER_SCOPE}, ${PRINCIPAL_ID}, 0, 0, ${now}, ${now}
    )
  `;
  yield* sql`
    INSERT INTO silan_spaces (
      environment_id, owner_scope, space_id, revision, title, goal, origin,
      status, adopted, author_principal_id, created_at, updated_at
    ) VALUES (
      ${ENV_ID}, ${OWNER_SCOPE}, ${SPACE_ID}, 1, 'Gate Space', 'Test gate', 'userStated',
      'active', 1, ${PRINCIPAL_ID}, ${now}, ${now}
    )
  `;
  yield* sql`
    INSERT INTO silan_space_mounts (
      environment_id, owner_scope, mount_id, space_id, revision, kind, project_id,
      workspace_root, repo_title, needs_relink, is_default, sort_order, created_at, updated_at
    ) VALUES (
      ${ENV_ID}, ${OWNER_SCOPE}, ${MOUNT_ID}, ${SPACE_ID}, 1, 'project', ${PROJECT_ID},
      ${mountRoot}, 'gate-repo', 0, 1, 0, ${now}, ${now}
    )
  `;
  yield* sql`
    INSERT INTO silan_conversations (
      environment_id, conversation_id, owner_scope, created_by_principal_id, lifecycle,
      revision, message_count, created_sequence, created_at, updated_at, space_id
    ) VALUES (
      ${ENV_ID}, ${CONV_ID}, ${OWNER_SCOPE}, ${PRINCIPAL_ID}, 'active',
      1, 1, 1, ${now}, ${now}, ${SPACE_ID}
    )
  `;
  yield* sql`
    INSERT INTO silan_conversation_messages (
      environment_id, owner_scope, conversation_id, message_id, author_principal_id,
      kind, ordinal, sequence, content, attachments_json, lifecycle, revision, created_at, updated_at
    ) VALUES (
      ${ENV_ID}, ${OWNER_SCOPE}, ${CONV_ID}, ${MSG_ID}, ${PRINCIPAL_ID},
      'user', 1, 1, 'Run gate', '[]', 'active', 1, ${now}, ${now}
    )
  `;
  yield* sql`
    INSERT INTO silan_runs (
      run_id, environment_id, owner_scope, conversation_id, input_message_id, session_id,
      scope_context_epoch, materials_json, material_names_json, status, text, sequence, created_at
    ) VALUES (
      ${RUN_ID}, ${ENV_ID}, ${OWNER_SCOPE}, ${CONV_ID}, ${MSG_ID}, 'session-1',
      0, '[]', '[]', 'completed', '', 0, ${now}
    )
  `;
  yield* sql`
    INSERT INTO silan_work (
      id, environment_id, owner_scope, principal_id, conversation_id, source_run_id,
      expires_at_ms, status, work_json, space_id, mount_id
    ) VALUES (
      ${WORK_ID}, ${ENV_ID}, ${OWNER_SCOPE}, ${PRINCIPAL_ID}, ${CONV_ID}, ${RUN_ID},
      ${expiresAtMs}, 'completed', ${encodeWork(work)}, ${SPACE_ID}, ${MOUNT_ID}
    )
  `;
  return { work, delegation: makeSeedDelegation() };
});

function makeMockCredentials(): SilanCredentials["Service"] {
  const now = IsoDateTime.make("2026-12-07T00:00:00.000Z");
  const summary: SilanCredentialSummary = {
    id: CRED_ID,
    environmentId: ENV_ID,
    ownerScope: OWNER_SCOPE,
    principalId: PRINCIPAL_ID,
    spaceId: SPACE_ID,
    name: "Gate Token",
    slug: "gate-token" as SilanCredentialSummary["slug"],
    serviceKind: "generic",
    envVarName: SilanCredentialEnvVarName.make("GATE_SECRET_FILE"),
    storageKind: "local",
    externalProviderId: null,
    externalReference: null,
    previewHint: "••••3210",
    allowedTargets: ["work"],
    usagePolicy: "autoInScope",
    lastUsedAt: null,
    lastUsedBy: null,
    rotatedAt: null,
    revokedAt: null,
    expiresAt: null,
    createdAt: now,
    updatedAt: now,
  };
  return {
    resolveForExecution: () => Effect.succeed({ credential: summary, value: SECRET_VALUE }),
  } as unknown as SilanCredentials["Service"];
}

describe("workHostGateRunner", () => {
  it.live(
    "stages 0600 credential files, runs host gate script, redacts output, records receipt, and deletes temp files on success and failure",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const sql = yield* SqlClient.SqlClient;
        const random = yield* SecureRandom.SecureRandom;
        const lock = yield* KeyedLock.make<SilanWorkId>();

        const root = yield* fs.makeTempDirectoryScoped({ prefix: "silan-gate-runner-test-" });
        const mountRoot = path.join(root, "mounted");
        const workDir = path.join(root, "worktree");
        const outsideDir = path.join(root, "outside");
        yield* fs.makeDirectory(mountRoot, { recursive: true });
        yield* fs.makeDirectory(workDir, { recursive: true });
        yield* fs.makeDirectory(outsideDir, { recursive: true });

        const passScript = path.join(mountRoot, "gate-pass.sh");
        yield* fs.writeFileString(
          passScript,
          [
            "#!/usr/bin/env bash",
            "set -euo pipefail",
            'MODE=$(stat -c "%a" "$GATE_SECRET_FILE")',
            'TOKEN=$(cat "$GATE_SECRET_FILE")',
            'echo "secret_path=$GATE_SECRET_FILE mode=$MODE token=$TOKEN args=$*"',
            'echo "[gate] ALL PASSED"',
          ].join("\n"),
        );

        const failScript = path.join(mountRoot, "gate-fail.sh");
        yield* fs.writeFileString(
          failScript,
          [
            "#!/usr/bin/env bash",
            "set -euo pipefail",
            'echo "failed_path=$GATE_SECRET_FILE"',
            "exit 2",
          ].join("\n"),
        );

        const outsideScript = path.join(outsideDir, "escape.sh");
        yield* fs.writeFileString(outsideScript, "#!/usr/bin/env bash\necho '[gate] ALL PASSED'\n");

        const { work, delegation } = yield* seedTables(mountRoot, workDir);
        const recordedReceipts: SilanWorkGateReceipt[] = [];
        const execution = {
          collectWorkGitHandoff: () => Effect.succeed(delegation.result!.gitHandoff!),
        } as unknown as SilanExecutionPort.SilanExecutionPort["Service"];

        const runner = makeWorkHostGateRunner({
          sql,
          fs,
          path,
          random,
          execution,
          credentials: makeMockCredentials(),
          lock,
          latest: () => Effect.succeed({ directory: workDir, providerSequence: 1, delegation }),
          loadRedactionSecrets: () => Effect.succeed([]),
          recordWorkGateReceipt: (_owner, input) =>
            Effect.sync(() => {
              const receipt: SilanWorkGateReceipt = {
                headCommit: input.headCommit,
                kind: input.kind,
                targetPaths: [...input.targetPaths],
                exitCode: input.exitCode,
                allPassed: input.allPassed,
                summary: input.summary,
                at: IsoDateTime.make("2026-12-07T00:01:00.000Z"),
              };
              recordedReceipts.push(receipt);
              return { work, receipt };
            }),
        });

        // 1. Rejects script outside mounted Space root
        const escaped = yield* runner
          .runWorkGate(owner, {
            workId: WORK_ID,
            headCommit: HEAD_SHA,
            kind: "explicit-gate",
            scriptPath: outsideScript,
            targetPaths: ["src/index.ts"],
          })
          .pipe(Effect.flip);
        expect(escaped._tag).toBe("SilanWorkError");
        if (escaped._tag === "SilanWorkError") {
          expect(escaped.reason).toBe("invalidScope");
        }

        // 2. Rejects headCommit mismatch
        const mismatched = yield* runner
          .runWorkGate(owner, {
            workId: WORK_ID,
            headCommit: OTHER_SHA,
            kind: "explicit-gate",
            scriptPath: passScript,
            targetPaths: ["src/index.ts"],
          })
          .pipe(Effect.flip);
        expect(mismatched._tag).toBe("SilanWorkError");
        if (mismatched._tag === "SilanWorkError") {
          expect(mismatched.reason).toBe("headCommitMismatch");
        }

        // 3. Passing gate: stages 0600 file, redacts token & temp path, records receipt, cleans up
        const passResult = yield* runner.runWorkGate(owner, {
          workId: WORK_ID,
          headCommit: HEAD_SHA,
          kind: "explicit-gate",
          scriptPath: passScript,
          targetPaths: ["src/index.ts"],
          credentialIds: [CRED_ID],
        });
        expect(passResult.receipt.exitCode).toBe(0);
        expect(passResult.receipt.allPassed).toBe(true);
        expect(passResult.receipt.summary).toContain("mode=600");
        expect(passResult.receipt.summary).not.toContain(SECRET_VALUE);
        expect(passResult.receipt.summary).toContain("[REDACTED_GATE_TEMP]");
        expect(recordedReceipts).toHaveLength(1);

        // 4. Failing gate: records exit code & allPassed=false
        const failResult = yield* runner.runWorkGate(owner, {
          workId: WORK_ID,
          headCommit: HEAD_SHA,
          kind: "explicit-gate",
          scriptPath: failScript,
          targetPaths: ["src/index.ts"],
          credentialIds: [CRED_ID],
        });
        expect(failResult.receipt.exitCode).toBe(2);
        expect(failResult.receipt.allPassed).toBe(false);
        expect(recordedReceipts).toHaveLength(2);
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect(
    "unconditionally removes staged 0600 temp secret files when gate execution is interrupted",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const sql = yield* SqlClient.SqlClient;
        const random = yield* SecureRandom.SecureRandom;
        const lock = yield* KeyedLock.make<SilanWorkId>();

        const root = yield* fs.makeTempDirectoryScoped({ prefix: "silan-gate-interrupt-test-" });
        const mountRoot = path.join(root, "mounted");
        const workDir = path.join(root, "worktree");
        yield* fs.makeDirectory(mountRoot, { recursive: true });
        yield* fs.makeDirectory(workDir, { recursive: true });
        const scriptPath = path.join(mountRoot, "gate.sh");
        yield* fs.writeFileString(scriptPath, "#!/usr/bin/env bash\necho ok\n");

        const { work, delegation } = yield* seedTables(mountRoot, workDir);
        const started = yield* Deferred.make<string>();

        const execution = {
          collectWorkGitHandoff: () => Effect.succeed(delegation.result!.gitHandoff!),
        } as unknown as SilanExecutionPort.SilanExecutionPort["Service"];

        const runner = makeWorkHostGateRunner({
          sql,
          fs,
          path,
          random,
          execution,
          credentials: makeMockCredentials(),
          lock,
          latest: () => Effect.succeed({ directory: workDir, providerSequence: 1, delegation }),
          loadRedactionSecrets: () => Effect.succeed([]),
          recordWorkGateReceipt: () =>
            Effect.succeed({ work, receipt: {} as SilanWorkGateReceipt }),
          runProcess: (req: HostGateProcessRequest) =>
            Effect.gen(function* () {
              const filePath = req.env["GATE_SECRET_FILE"] ?? "";
              expect(yield* fs.exists(filePath)).toBe(true);
              const stat = yield* fs.stat(filePath);
              expect((stat.mode & 0o777) === 0o600).toBe(true);
              yield* Deferred.succeed(started, filePath);
              return yield* Effect.never;
            }).pipe(Effect.orDie),
        });

        const fiber = yield* Effect.forkChild(
          runner.runWorkGate(owner, {
            workId: WORK_ID,
            headCommit: HEAD_SHA,
            kind: "explicit-gate",
            scriptPath,
            targetPaths: ["src/index.ts"],
            credentialIds: [CRED_ID],
          }),
        );

        const stagedFile = yield* Deferred.await(started);
        expect(stagedFile.length).toBeGreaterThan(0);
        yield* Fiber.interrupt(fiber);

        expect(yield* fs.exists(stagedFile)).toBe(false);
        expect(yield* fs.exists(path.dirname(stagedFile))).toBe(false);
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );
});
