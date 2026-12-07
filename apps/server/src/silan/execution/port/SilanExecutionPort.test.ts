import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  ChatAttachmentId,
  CheckpointRef,
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type ChatAttachment,
  type OrchestrationV2ProviderCapabilities,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2ThreadProjection,
  type Project,
  type ServerProvider,
  type VcsStatusLocalResult,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { ChildProcessSpawner } from "effect/process";
import { assert, expect } from "vite-plus/test";

import { createPendingAttachmentId, resolveAttachmentPath } from "../../../attachmentStore.ts";
import * as CheckpointDiffQuery from "../../../checkpointing/CheckpointDiffQuery.ts";
import * as CheckpointStore from "../../../checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../../../config.ts";
import * as GitWorkflowService from "../../../git/GitWorkflowService.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import { emptyProjection } from "../../../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadLaunchService from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as DocumentText from "../../../provider/DocumentText.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import { GitCommandError } from "@t3tools/contracts";
import * as SilanExecutionPort from "./SilanExecutionPort.ts";
import * as T3ExecutionPortLive from "./T3ExecutionPortLive.ts";

const makeCapabilities = (): OrchestrationV2ProviderCapabilities => ({
  sessions: {
    supportsMultipleProviderThreadsPerSession: true,
    supportsModelSwitchInSession: true,
    supportsProviderSwitchingViaHandoff: false,
    supportsRuntimeModeSwitchInSession: true,
    pendingRequestsSurviveRestart: false,
  },
  threads: {
    canCreateEmptyThread: true,
    canReadThreadSnapshot: true,
    canRollbackThread: false,
    canForkThread: false,
    canForkFromTurn: false,
    canForkFromSubagentThread: false,
    exposesNativeThreadId: true,
  },
  turns: {
    exposesNativeTurnId: true,
    emitsTurnStarted: true,
    emitsTurnCompleted: true,
    supportsInterrupt: true,
    supportsActiveSteering: true,
    supportsSteeringByInterruptRestart: false,
    supportsQueuedMessages: false,
    terminalStatusQuality: "strong",
  },
  streaming: {
    streamsAssistantText: true,
    streamsReasoning: true,
    streamsToolOutput: true,
    streamsPlanText: true,
    emitsMessageCompleted: true,
  },
  tools: {
    exposesToolItemIds: true,
    emitsToolStarted: true,
    emitsToolCompleted: true,
    emitsToolOutput: true,
    supportsMcpTools: true,
    supportsDynamicToolCallbacks: false,
  },
  approvals: {
    supportsCommandApproval: true,
    supportsFileReadApproval: false,
    supportsFileChangeApproval: true,
    supportsApplyPatchApproval: false,
    approvalsHaveNativeRequestIds: true,
    approvalCallbacksAreLiveOnly: true,
    approvalsCanOriginateFromSubagents: false,
  },
  planning: {
    emitsPlanUpdated: true,
    emitsTodoList: false,
    emitsProposedPlan: true,
    supportsStructuredQuestions: true,
    planDeltasHaveItemIds: false,
  },
  subagents: {
    supportsSubagents: false,
    exposesSubagentThreadIds: false,
    emitsSubagentLifecycle: false,
    canWaitForSubagents: false,
    canCloseSubagents: false,
    canForkSubagentThread: false,
  },
  context: {
    acceptsSystemContext: true,
    acceptsDeveloperContext: false,
    acceptsSyntheticUserContext: true,
    canGenerateSummaries: false,
    canConsumeHandoffSummaries: false,
    supportsDeltaHandoff: false,
    supportsFullThreadHandoff: false,
    maxRecommendedHandoffChars: null,
  },
  checkpointing: {
    appCanCheckpointFilesystem: true,
    supportsNestedCheckpointScopes: false,
    providerCanRollbackConversation: false,
    providerRollbackReturnsSnapshot: false,
    providerCanReadConversationSnapshot: false,
  },
  identity: {
    nativeThreadIds: "strong",
    nativeTurnIds: "strong",
    nativeItemIds: "strong",
    nativeRequestIds: "strong",
  },
  runtimePolicy: {
    enforcement: "client-boundary",
  },
});

const makeProject = (id: ProjectId, title: string, workspaceRoot: string): Project => ({
  id,
  title,
  workspaceRoot,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  deletedAt: null,
});

it.effect("degrades cleanly when no T3 execution backend services are provided", () =>
  Effect.gen(function* () {
    const port = yield* SilanExecutionPort.SilanExecutionPort;
    expect(port.available).toEqual({
      providerAdapters: false,
      providerRegistry: false,
      attachments: false,
      projects: false,
      gitWorktrees: false,
      gitWorkflow: false,
      threadLaunch: false,
      orchestration: false,
    });

    assert.isUndefined(yield* port.listProviderAdapterIds());
    assert.isUndefined(yield* port.listProviders());
    assert.isUndefined(yield* port.extractDocumentText("/tmp/sample.docx"));
    yield* port.releaseAttachments(["/tmp/nonexistent"]);

    const check = <A>(
      operation: string,
      effect: Effect.Effect<
        A,
        | SilanExecutionPort.SilanExecutionError
        | SilanExecutionPort.SilanExecutionProjectConflictError
      >,
    ) => [operation, Effect.asVoid(effect)] as const;

    const unavailableChecks = [
      check("getProviderDriver", port.getProviderDriver(ProviderInstanceId.make("codex"))),
      check(
        "getProviderCapabilities",
        port.getProviderCapabilities(ProviderInstanceId.make("codex")),
      ),
      check("claimAttachments", port.claimAttachments({ threadId: "t1", attachments: [] })),
      check("getProject", port.getProject(ProjectId.make("p1"))),
      check(
        "bootstrapProject",
        port.bootstrapProject({
          commandId: CommandId.make("cmd-bootstrap"),
          projectId: ProjectId.make("p1"),
          title: "P1",
          workspaceRoot: "/repo",
        }),
      ),
      check(
        "updateProject",
        port.updateProject({
          commandId: CommandId.make("cmd-update"),
          projectId: ProjectId.make("p1"),
          title: "P1",
        }),
      ),
      check("listProjects", port.listProjects()),
      check("getRepositoryRoot", port.getRepositoryRoot("/repo")),
      check("getCurrentBranch", port.getCurrentBranch("/repo")),
      check("getGitStatus", port.getGitStatus("/repo")),
      check("initRepository", port.initRepository("/repo")),
      check("listChangedPaths", port.listChangedPaths("/repo", "HEAD")),
      check("createWorktree", port.createWorktree({ cwd: "/repo", directory: "/wt", branch: "b" })),
      check("removeWorktree", port.removeWorktree("/repo", "/wt")),
      check("readHeadCommit", port.readHeadCommit("/repo")),
      check("getGitExcludePath", port.getGitExcludePath("/repo")),
      check(
        "collectWorkGitHandoff",
        port.collectWorkGitHandoff({ cwd: "/wt", baseCommit: "1".repeat(40) }),
      ),
      check(
        "readWorkDiff",
        port.readWorkDiff({
          cwd: "/wt",
          baseCommit: "1".repeat(40),
          headCommit: "2".repeat(40),
          byteOffset: 0,
          maxBytes: 1024,
        }),
      ),
      check("inspectRepoTargetState", port.inspectRepoTargetState({ repoRoot: "/repo" })),
      check("rebaseWorktree", port.rebaseWorktree({ cwd: "/wt", targetCommit: "1".repeat(40) })),
      check(
        "mergeWorkFastForward",
        port.mergeWorkFastForward({
          repoRoot: "/repo",
          targetBranch: "main",
          expectedBaseCommit: "1".repeat(40),
          commitSha: "2".repeat(40),
        }),
      ),
      check(
        "launchThread",
        port.launchThread({
          commandId: CommandId.make("cmd-launch"),
          projectId: ProjectId.make("p1"),
          title: "Launch",
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
          runtimeMode: "auto-accept-edits",
          interactionMode: "default",
          workspaceStrategy: { type: "root" },
          createdBy: "agent",
          creationSource: "server",
        }),
      ),
      check(
        "interruptRun",
        port.interruptRun({
          commandId: CommandId.make("cmd-int"),
          threadId: ThreadId.make("t1"),
          runId: RunId.make("r1"),
        }),
      ),
      check("getThreadRecords", port.getThreadRecords(ThreadId.make("t1"), ["runs"])),
      check("getThreadSnapshot", port.getThreadSnapshot(ThreadId.make("t1"))),
      check(
        "streamStoredEventsFrom",
        Stream.runCollect(port.streamStoredEventsFrom({ threadId: ThreadId.make("t1") })),
      ),
      check(
        "hasCheckpointRef",
        port.hasCheckpointRef({ cwd: "/repo", checkpointRef: CheckpointRef.make("refs/cp/1") }),
      ),
      check(
        "diffCheckpoints",
        port.diffCheckpoints({
          cwd: "/repo",
          fromCheckpointRef: CheckpointRef.make("refs/cp/0"),
          toCheckpointRef: CheckpointRef.make("refs/cp/1"),
          ignoreWhitespace: false,
        }),
      ),
      check(
        "getTurnDiff",
        port.getTurnDiff({
          threadId: ThreadId.make("t1"),
          fromTurnCount: 0,
          toTurnCount: 1,
        }),
      ),
    ];

    for (const [operation, effect] of unavailableChecks) {
      const error = yield* Effect.flip(effect);
      assert.equal(error._tag, "SilanExecutionError");
      if (error._tag === "SilanExecutionError") {
        assert.equal(error.operation, operation);
        assert.equal(error.reason, "unavailable");
      }
    }
  }).pipe(Effect.provide(T3ExecutionPortLive.layer)),
);

it.effect(
  "resolves provider drivers and capabilities with and without getMetadata, and maps lookup failures",
  () => {
    const capabilities = makeCapabilities();
    const codexId = ProviderInstanceId.make("codex");
    const missingId = ProviderInstanceId.make("missing");
    const adapter: ProviderAdapter.ProviderAdapterV2["Service"] = {
      instanceId: codexId,
      driver: ProviderDriverKind.make("codex"),
      getCapabilities: () => Effect.succeed(capabilities),
      planSelectionTransition: () => Effect.die("unused"),
      openSession: () => Effect.die("unused"),
    };

    const providerSnapshot = {
      instanceId: codexId,
      driver: ProviderDriverKind.make("codex"),
    } as ServerProvider;

    const fallbackLayer = T3ExecutionPortLive.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          ProviderAdapterRegistry.layerFromAdapters([adapter]),
          Layer.mock(ProviderRegistry.ProviderRegistry)({
            getProviders: Effect.succeed([providerSnapshot]),
          }),
        ),
      ),
    );

    const metadataCapabilities: OrchestrationV2ProviderCapabilities = {
      ...capabilities,
      turns: { ...capabilities.turns, supportsQueuedMessages: true },
    };
    let getCalled = false;
    const metadataLayer = T3ExecutionPortLive.layer.pipe(
      Layer.provide(
        Layer.succeed(ProviderAdapterRegistry.ProviderAdapterRegistryV2, {
          get: (instanceId) => {
            getCalled = true;
            return instanceId === codexId
              ? Effect.succeed(adapter)
              : Effect.fail(
                  new ProviderAdapterRegistry.ProviderAdapterRegistryLookupError({ instanceId }),
                );
          },
          list: () => Effect.succeed([codexId]),
          getMetadata: (instanceId) =>
            instanceId === codexId
              ? Effect.succeed({
                  driver: ProviderDriverKind.make("codex"),
                  continuationKey: "codex",
                  enabled: true,
                  capabilities: metadataCapabilities,
                })
              : Effect.fail(
                  new ProviderAdapterRegistry.ProviderAdapterRegistryLookupError({ instanceId }),
                ),
        }),
      ),
    );

    return Effect.gen(function* () {
      yield* Effect.gen(function* () {
        const port = yield* SilanExecutionPort.SilanExecutionPort;
        assert.isTrue(port.available.providerAdapters);
        assert.isTrue(port.available.providerRegistry);
        assert.equal(yield* port.getProviderDriver(codexId), "codex");
        expect(yield* port.getProviderCapabilities(codexId)).toEqual(capabilities);
        expect(yield* port.listProviderAdapterIds()).toEqual([codexId]);
        expect(yield* port.listProviders()).toEqual([providerSnapshot]);

        const lookupError = yield* Effect.flip(port.getProviderDriver(missingId));
        assert.equal(lookupError._tag, "SilanExecutionError");
        assert.equal(lookupError.operation, "getProviderDriver");
        assert.equal(lookupError.reason, "failed");
      }).pipe(Effect.provide(fallbackLayer));

      yield* Effect.gen(function* () {
        const port = yield* SilanExecutionPort.SilanExecutionPort;
        expect(yield* port.getProviderCapabilities(codexId)).toEqual(metadataCapabilities);
        assert.isFalse(getCalled);
      }).pipe(Effect.provide(metadataLayer));
    });
  },
);

it.effect(
  "preserves ProjectConflictError on bootstrapProject and maps other project errors",
  () => {
    const existingId = ProjectId.make("existing-project");
    const conflictId = ProjectId.make("requested-project");
    const failId = ProjectId.make("broken-project");
    const existing = makeProject(existingId, "Existing", "/repo");

    const layer = T3ExecutionPortLive.layer.pipe(
      Layer.provide(
        Layer.mock(ProjectService.ProjectService)({
          getById: (id) =>
            Effect.succeed(id === existingId ? Option.some(existing) : Option.none()),
          snapshot: Effect.succeed({ projects: [existing], updatedAt: "2026-01-01T00:00:00.000Z" }),
          bootstrap: (input) =>
            input.projectId === conflictId
              ? Effect.fail(
                  new ProjectService.ProjectConflictError({
                    projectId: input.projectId,
                    workspaceRoot: input.workspaceRoot,
                    conflictingProjectId: existingId,
                  }),
                )
              : Effect.fail(
                  new ProjectService.ProjectOperationError({
                    operation: "dispatch-project-command",
                    projectId: input.projectId,
                    cause: new Error("boom"),
                  }),
                ),
          update: (input) => Effect.succeed({ ...existing, title: input.title ?? existing.title }),
        }),
      ),
    );

    return Effect.gen(function* () {
      const port = yield* SilanExecutionPort.SilanExecutionPort;
      assert.isTrue(port.available.projects);
      expect(Option.getOrUndefined(yield* port.getProject(existingId))).toEqual(existing);
      expect(yield* port.listProjects()).toEqual([existing]);

      const conflict = yield* Effect.flip(
        port.bootstrapProject({
          commandId: CommandId.make("cmd-conflict"),
          projectId: conflictId,
          title: "Conflict",
          workspaceRoot: "/repo",
        }),
      );
      assert.equal(conflict._tag, "SilanExecutionProjectConflictError");
      if (conflict._tag === "SilanExecutionProjectConflictError") {
        assert.equal(conflict.conflictingProjectId, existingId);
      }

      const generic = yield* Effect.flip(
        port.bootstrapProject({
          commandId: CommandId.make("cmd-fail"),
          projectId: failId,
          title: "Broken",
          workspaceRoot: "/broken",
        }),
      );
      assert.equal(generic._tag, "SilanExecutionError");
      if (generic._tag === "SilanExecutionError") {
        assert.equal(generic.operation, "bootstrapProject");
        assert.equal(generic.reason, "failed");
      }

      const updated = yield* port.updateProject({
        commandId: CommandId.make("cmd-rename"),
        projectId: existingId,
        title: "Renamed",
      });
      assert.equal(updated.title, "Renamed");
    }).pipe(Effect.provide(layer));
  },
);

it.effect("translates git worktree creation fallback, changed paths, and workflow queries", () => {
  const executedOps: Array<{ readonly operation: string; readonly args: ReadonlyArray<string> }> =
    [];
  let failBranchedAdd = false;
  let failTrackedDiff = false;
  const localStatus: VcsStatusLocalResult = {
    isRepo: true,
    hasPrimaryRemote: false,
    isDefaultRef: true,
    refName: "main",
    hasWorkingTreeChanges: false,
    workingTree: { files: [], insertions: 0, deletions: 0 },
  };

  const fullBaseSha = "1".repeat(40);
  const existingBranches = new Set<string>();
  const layer = T3ExecutionPortLive.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(GitVcsDriver.GitVcsDriver)({
          initRepo: () => Effect.void,
          execute: (input) => {
            executedOps.push({ operation: input.operation, args: input.args });
            if (input.operation === "silan.worktree.resolveBase") {
              return Effect.succeed({
                exitCode: ChildProcessSpawner.ExitCode(0),
                stdout: `${fullBaseSha}\n`,
                stderr: "",
                stdoutTruncated: false,
                stderrTruncated: false,
              });
            }
            if (input.operation === "silan.worktree.branchExists") {
              const ref = input.args.at(-1) ?? "";
              const name = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
              return Effect.succeed({
                exitCode: ChildProcessSpawner.ExitCode(existingBranches.has(name) ? 0 : 1),
                stdout: "",
                stderr: "",
                stdoutTruncated: false,
                stderrTruncated: false,
              });
            }
            if (input.operation === "silan.worktree.add") {
              return Effect.succeed({
                exitCode: ChildProcessSpawner.ExitCode(failBranchedAdd ? 128 : 0),
                stdout: "",
                stderr: failBranchedAdd ? "fatal: cannot add worktree" : "",
                stdoutTruncated: false,
                stderrTruncated: false,
              });
            }
            if (input.operation === "silan.worktree.addDetached") {
              return Effect.succeed({
                exitCode: ChildProcessSpawner.ExitCode(0),
                stdout: "",
                stderr: "",
                stdoutTruncated: false,
                stderrTruncated: false,
              });
            }
            if (input.operation === "silan.work.diff") {
              if (failTrackedDiff) {
                return Effect.fail(
                  new GitCommandError({
                    operation: input.operation,
                    command: "git diff",
                    cwd: input.cwd,
                    detail: "bad revision",
                  }),
                );
              }
              return Effect.succeed({
                exitCode: ChildProcessSpawner.ExitCode(0),
                stdout: "src/a.ts\0src/b.ts\0",
                stderr: "",
                stdoutTruncated: false,
                stderrTruncated: false,
              });
            }
            if (input.operation === "silan.work.untracked") {
              return Effect.succeed({
                exitCode: ChildProcessSpawner.ExitCode(0),
                stdout: "notes/new.md\0",
                stderr: "",
                stdoutTruncated: false,
                stderrTruncated: false,
              });
            }
            if (input.operation === "silan.worktree.head") {
              return Effect.succeed({
                exitCode: ChildProcessSpawner.ExitCode(0),
                stdout: "abc123def\n",
                stderr: "",
                stdoutTruncated: false,
                stderrTruncated: false,
              });
            }
            if (input.operation === "silan.worktree.exclude") {
              return Effect.succeed({
                exitCode: ChildProcessSpawner.ExitCode(0),
                stdout: " /repo/.git/info/exclude \n",
                stderr: "",
                stdoutTruncated: false,
                stderrTruncated: false,
              });
            }
            return Effect.succeed({
              exitCode: ChildProcessSpawner.ExitCode(0),
              stdout: "",
              stderr: "",
              stdoutTruncated: false,
              stderrTruncated: false,
            });
          },
        }),
        Layer.mock(GitWorkflowService.GitWorkflowService)({
          repositoryRoot: () => Effect.succeed("/repo"),
          currentBranch: () => Effect.succeed("main"),
          localStatus: () => Effect.succeed(localStatus),
        }),
      ),
    ),
  );

  return Effect.gen(function* () {
    const port = yield* SilanExecutionPort.SilanExecutionPort;
    assert.isTrue(port.available.gitWorktrees);
    assert.isTrue(port.available.gitWorkflow);

    expect(
      yield* port.createWorktree({ cwd: "/repo", directory: "/wt-1", branch: "feat/a" }),
    ).toEqual({ branch: "feat/a", baseCommit: fullBaseSha });

    existingBranches.add("feat/a");
    expect(
      yield* port.createWorktree({ cwd: "/repo", directory: "/wt-suffix", branch: "feat/a" }),
    ).toEqual({ branch: "feat/a-2", baseCommit: fullBaseSha });

    failBranchedAdd = true;
    const addError = yield* Effect.flip(
      port.createWorktree({ cwd: "/repo", directory: "/wt-2", branch: "feat/b" }),
    );
    assert.equal(addError._tag, "SilanExecutionError");
    assert.equal(addError.operation, "createWorktree");
    expect(executedOps.map(({ operation }) => operation)).not.toContain(
      "silan.worktree.addDetached",
    );

    expect(yield* port.listChangedPaths("/wt-1", "HEAD")).toEqual([
      "src/a.ts",
      "src/b.ts",
      "notes/new.md",
    ]);

    failTrackedDiff = true;
    const diffError = yield* Effect.flip(port.listChangedPaths("/wt-1", "MISSING"));
    assert.equal(diffError._tag, "SilanExecutionError");
    assert.equal(diffError.operation, "listChangedPaths");

    assert.equal(yield* port.readHeadCommit("/wt-1"), "abc123def");
    assert.equal(yield* port.getGitExcludePath("/wt-1"), "/repo/.git/info/exclude");
    assert.equal(yield* port.getRepositoryRoot("/repo"), "/repo");
    assert.equal(yield* port.getCurrentBranch("/repo"), "main");
    expect(yield* port.getGitStatus("/repo")).toEqual(localStatus);
    yield* port.initRepository("/wt-1");
    yield* port.removeWorktree("/repo", "/wt-1");
  }).pipe(Effect.provide(layer));
});

it.effect(
  "forwards orchestration commands, maps stored event stream failures, and delegates checkpoints",
  () => {
    const dispatched: OrchestrationV2ServerCommand[] = [];
    const threadId = ThreadId.make("thread-1");
    const runId = RunId.make("run-1");
    const projectId = ProjectId.make("project-1");

    return Effect.gen(function* () {
      const now = yield* DateTime.now;
      const createdEvent = {
        id: EventId.make("ev-created"),
        type: "thread.created" as const,
        threadId,
        occurredAt: now,
        payload: {
          id: threadId,
          projectId,
          title: "Test thread",
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
          providerInstanceId: ProviderInstanceId.make("codex"),
          runtimeMode: "auto-accept-edits" as const,
          interactionMode: "default" as const,
          activeProviderThreadId: null,
          branch: null,
          worktreePath: null,
          createdBy: "agent" as const,
          creationSource: "server" as const,
          createdAt: now,
          updatedAt: now,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          archivedAt: null,
          deletedAt: null,
          forkedFrom: null,
          lineage: {
            parentThreadId: null,
            relationshipToParent: null,
            rootThreadId: threadId,
          },
        },
      };
      const baseProjection: OrchestrationV2ThreadProjection = emptyProjection(createdEvent);
      const storedEvent: OrchestrationV2StoredEvent = {
        sequence: 7,
        commandId: null,
        event: createdEvent,
      };

      const layer = T3ExecutionPortLive.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(Orchestrator.OrchestratorV2)({
              dispatch: (command) => {
                dispatched.push(command);
                return Effect.succeed({ sequence: dispatched.length, storedEvents: [] });
              },
              getThreadRecords: () => Effect.succeed(baseProjection),
              getThreadSnapshot: () =>
                Effect.succeed({
                  schemaVersion: 1,
                  snapshotSequence: 7,
                  projection: baseProjection,
                }),
              streamStoredEventsFrom: (input) =>
                input?.afterSequence === 99
                  ? Stream.fail(
                      new Orchestrator.OrchestratorDomainEventStreamError({
                        cause: new Error("stream disconnected"),
                      }),
                    )
                  : Stream.make(storedEvent),
            }),
            Layer.mock(ThreadLaunchService.ThreadLaunchService)({
              launch: () =>
                Effect.succeed({
                  threadId,
                  projection: baseProjection,
                  resumed: false,
                  sequence: 1,
                }),
            }),
            Layer.mock(CheckpointStore.CheckpointStore)({
              hasCheckpointRef: () => Effect.succeed(true),
              diffCheckpoints: () => Effect.succeed("diff --git a/x b/x"),
            }),
            Layer.mock(CheckpointDiffQuery.CheckpointDiffQuery)({
              getTurnDiff: (input) =>
                Effect.succeed({
                  threadId: input.threadId,
                  fromTurnCount: input.fromTurnCount,
                  toTurnCount: input.toTurnCount,
                  diff: "turn-diff",
                }),
            }),
          ),
        ),
      );

      yield* Effect.gen(function* () {
        const port = yield* SilanExecutionPort.SilanExecutionPort;
        assert.isTrue(port.available.orchestration);
        assert.isTrue(port.available.threadLaunch);

        yield* port.interruptRun({
          commandId: CommandId.make("cmd-int"),
          threadId,
          runId,
        });
        yield* port.sendMessage({
          commandId: CommandId.make("cmd-msg"),
          threadId,
          messageId: MessageId.make("msg-1"),
          text: "hello",
          attachments: [],
          createdBy: "user",
          creationSource: "server",
          dispatchMode: { type: "start_immediately" },
        });
        expect(dispatched.map(({ type }) => type)).toEqual(["run.interrupt", "message.dispatch"]);

        const records = yield* port.getThreadRecords(threadId, ["runs"]);
        assert.equal(records.thread.id, threadId);
        const snapshot = yield* port.getThreadSnapshot(threadId);
        assert.equal(snapshot.snapshotSequence, 7);

        const streamed = yield* Stream.runCollect(
          port.streamStoredEventsFrom({ threadId, afterSequence: 0 }),
        );
        expect(streamed).toEqual([storedEvent]);

        const streamError = yield* Effect.flip(
          Stream.runCollect(port.streamStoredEventsFrom({ threadId, afterSequence: 99 })),
        );
        assert.equal(streamError._tag, "SilanExecutionError");
        assert.equal(streamError.operation, "streamStoredEventsFrom");
        assert.equal(streamError.reason, "failed");

        const launched = yield* port.launchThread({
          commandId: CommandId.make("cmd-launch"),
          projectId,
          threadId,
          title: "Launch",
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
          runtimeMode: "auto-accept-edits",
          interactionMode: "default",
          workspaceStrategy: { type: "root" },
          createdBy: "agent",
          creationSource: "server",
        });
        assert.equal(launched.threadId, threadId);

        assert.isTrue(
          yield* port.hasCheckpointRef({
            cwd: "/repo",
            checkpointRef: CheckpointRef.make("refs/cp/1"),
          }),
        );
        assert.equal(
          yield* port.diffCheckpoints({
            cwd: "/repo",
            fromCheckpointRef: CheckpointRef.make("refs/cp/0"),
            toCheckpointRef: CheckpointRef.make("refs/cp/1"),
            ignoreWhitespace: true,
          }),
          "diff --git a/x b/x",
        );
        const turnDiff = yield* port.getTurnDiff({
          threadId,
          fromTurnCount: 0,
          toTurnCount: 1,
        });
        assert.equal(turnDiff.diff, "turn-diff");
      }).pipe(Effect.provide(layer));
    });
  },
);

it.effect("claims and releases pending attachments through the port", () => {
  const platform = Layer.mergeAll(
    ServerConfig.layerTest(process.cwd(), { prefix: "silan-exec-port-attach-" }),
    Layer.succeed(DocumentText.DocumentText, {
      ensure: () => Effect.undefined,
    }),
  ).pipe(Layer.provideMerge(NodeServices.layer));
  const layer = T3ExecutionPortLive.layer.pipe(Layer.provideMerge(platform));

  return Effect.gen(function* () {
    const port = yield* SilanExecutionPort.SilanExecutionPort;
    const config = yield* ServerConfig.ServerConfig;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    assert.isTrue(port.available.attachments);

    yield* fs.makeDirectory(config.attachmentsDir, { recursive: true });
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const pendingId = ChatAttachmentId.make(createPendingAttachmentId());
    const pending: ChatAttachment = {
      type: "image",
      id: pendingId,
      name: "pic.png",
      mimeType: "image/png",
      sizeBytes: bytes.byteLength,
    };
    yield* fs.writeFile(path.join(config.attachmentsDir, `${pendingId}.png`), bytes);

    const claimed = yield* port.claimAttachments({
      threadId: "silan-port-test",
      attachments: [pending],
    });
    assert.equal(claimed.attachments.length, 1);
    assert.equal(claimed.claimedPaths.length, 1);
    const claimedPath = resolveAttachmentPath({
      attachmentsDir: config.attachmentsDir,
      attachment: claimed.attachments[0]!,
    });
    assert.ok(claimedPath);
    assert.isTrue(yield* fs.exists(claimedPath));

    yield* port.releaseAttachments(claimed.claimedPaths);
    assert.isFalse(yield* fs.exists(claimedPath));
  }).pipe(Effect.provide(layer));
});

it.effect(
  "bridges ensureExecutionProject and inspectGitDirectory through T3ExecutionPortLive",
  () => {
    const existingId = ProjectId.make("proj-existing");
    const conflictId = ProjectId.make("proj-conflict");
    const now = DateTime.formatIso(DateTime.makeUnsafe("2026-11-30T00:00:00.000Z"));
    const existingProject: Project = {
      id: existingId,
      title: "Existing",
      workspaceRoot: "/repos/existing",
      repositoryIdentity: null,
      faviconPath: null,
      defaultModelSelection: null,
      defaultThreadEnvMode: "local",
      autoPull: false,
      projectIcon: null,
      scripts: [],
      pinnedAt: null,
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    let bootstrapCalls = 0;

    const layer = T3ExecutionPortLive.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ProjectService.ProjectService)({
            getById: (id) =>
              Effect.succeed(id === existingId ? Option.some(existingProject) : Option.none()),
            bootstrap: (input) => {
              bootstrapCalls += 1;
              if (input.workspaceRoot === "/repos/conflict") {
                return Effect.fail(
                  new ProjectService.ProjectConflictError({
                    projectId: input.projectId,
                    workspaceRoot: input.workspaceRoot,
                    conflictingProjectId: conflictId,
                  }),
                );
              }
              return Effect.succeed({
                project: {
                  ...existingProject,
                  id: input.projectId,
                  title: input.title,
                  workspaceRoot: input.workspaceRoot,
                },
                created: true,
              });
            },
          }),
          Layer.mock(GitWorkflowService.GitWorkflowService)({
            repositoryRoot: (cwd) =>
              Effect.succeed(cwd === "/repos/non-git" ? null : "/repos/git-root"),
            currentBranch: () => Effect.succeed("feat/branch"),
          }),
          Layer.mock(GitVcsDriver.GitVcsDriver)({
            execute: (input) => {
              if (input.args.includes("refs/remotes/origin/HEAD")) {
                return Effect.succeed({
                  exitCode: ChildProcessSpawner.ExitCode(0),
                  stdout: "origin/main\n",
                  stderr: "",
                  stdoutTruncated: false,
                  stderrTruncated: false,
                });
              }
              return Effect.succeed({
                exitCode: ChildProcessSpawner.ExitCode(1),
                stdout: "",
                stderr: "",
                stdoutTruncated: false,
                stderrTruncated: false,
              });
            },
          }),
        ),
      ),
    );

    return Effect.gen(function* () {
      const port = yield* SilanExecutionPort.SilanExecutionPort;
      assert.ok(port.ensureExecutionProject);
      assert.ok(port.inspectGitDirectory);

      // Existing project id is returned without bootstrapping.
      const reused = yield* port.ensureExecutionProject({
        commandId: CommandId.make("bridge-reuse"),
        projectId: existingId,
        workspaceRoot: "/repos/existing",
        title: "Existing",
      });
      assert.equal(reused, existingId);
      assert.equal(bootstrapCalls, 0);

      // Missing project id bootstraps a bridge project.
      const createdId = ProjectId.make("proj-new-bridge");
      const created = yield* port.ensureExecutionProject({
        commandId: CommandId.make("bridge-create"),
        projectId: createdId,
        workspaceRoot: "/repos/new",
        title: "New",
      });
      assert.equal(created, createdId);
      assert.equal(bootstrapCalls, 1);

      // Conflict resolves to the conflicting T3 project id.
      const conflicted = yield* port.ensureExecutionProject({
        commandId: CommandId.make("bridge-conflict"),
        projectId: ProjectId.make("proj-other"),
        workspaceRoot: "/repos/conflict",
        title: "Conflict",
      });
      assert.equal(conflicted, conflictId);

      // inspectGitDirectory returns repoRoot, currentBranch, defaultBranch (or nulls for non-git).
      assert.deepStrictEqual(yield* port.inspectGitDirectory("/repos/git-root/sub"), {
        repoRoot: "/repos/git-root",
        currentBranch: "feat/branch",
        defaultBranch: "main",
      });
      assert.deepStrictEqual(yield* port.inspectGitDirectory("/repos/non-git"), {
        repoRoot: null,
        currentBranch: null,
        defaultBranch: null,
      });
    }).pipe(Effect.provide(layer));
  },
);
