import { describe, expect, it } from "@effect/vitest";
import * as NodeV8 from "node:v8";
import * as NodeVM from "node:vm";
import { vi } from "vite-plus/test";
import {
  CommandId,
  DEFAULT_MAX_TERMINAL_BUFFER_BYTES,
  DEFAULT_SERVER_SETTINGS,
  type AuthSessionState,
  type ServerConfig,
  EnvironmentId,
  type FilesystemBrowseEntry,
  type IssueListInput,
  type IssueListResult,
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ArchivedShellSnapshot,
  ThreadId,
  ProjectId,
  type ReviewDiffPreviewInput,
  type PreviewEvent,
  type TerminalAttachInput,
  type TerminalAttachStreamEvent,
  type TerminalMetadataStreamEvent,
  type TerminalSummary,
  WS_METHODS,
} from "@t3tools/contracts";
import {
  SilanCredentialId,
  SilanCredentialRequestId,
  type SilanAnswerCredentialRequestInput,
  type SilanCreateCredentialInput,
  type SilanCredentialRequestRecord,
  type SilanCredentialSummary,
  type SilanReissueCredentialRequestInput,
} from "@t3tools/contracts/silan/credentials";
import {
  SilanConversationId,
  SilanMessageId,
  SilanPrincipalId,
  SilanRevision,
  SilanRunId,
  SilanScopeId,
  type SilanConversation,
  type SilanConversationMessage,
} from "@t3tools/contracts/silan/domain";
import {
  SILAN_OWNER_CLIENT_SCOPES,
  type SilanListMessagesInput,
  type SilanRunEvent,
  type SilanStreamEvent,
  type SilanSubscribeInput,
  type SilanSubscribeRunsInput,
} from "@t3tools/contracts/silan/protocol";
import { SilanWorkId, type SilanWork } from "@t3tools/contracts/silan/work";
import { detectHighConfidenceSecrets } from "@t3tools/shared/secretDetector";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Latch from "effect/Latch";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import type { HttpClient } from "effect/http";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import {
  AVAILABLE_CONNECTION_STATE,
  ConnectionBlockedError,
  ConnectionTransientError,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { EnvironmentRpcUnavailableError } from "../rpc/client.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import type * as RpcSession from "../rpc/session.ts";
import { createSilanOperations } from "../operations/silan.ts";
import * as RpcHttp from "../rpc/http.ts";
import { createOrchestrationEnvironmentAtoms } from "./orchestration.ts";
import { createReviewEnvironmentAtoms } from "./review.ts";
import { createPreviewEnvironmentAtoms } from "./preview.ts";
import { createFilesystemEnvironmentAtoms } from "./filesystem.ts";
import { createIssueEnvironmentAtoms, createMergedIssueListAtoms } from "./issues.ts";
import type { QueryPersistence } from "./queryPersistence.ts";
import type { EnvironmentShellState } from "./shell.ts";
import { v2Now, v2Project, v2ThreadId, v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import { createTerminalEnvironmentAtoms } from "./terminal.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
  selectEnvironmentQueryData,
  createEnvironmentSubscriptionAtomFamily,
  createRuntimeCommand,
  environmentSessionGenerationAtom,
  executeAtomQuery,
  type QueryAnswerHandler,
} from "./runtime.ts";

const fakeSecret = (prefix: string, body: string): string => prefix + body;

const QUERY_ENVIRONMENT = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("query-environment"),
  label: "Query environment",
  httpBaseUrl: "https://query.example.test",
  wsBaseUrl: "wss://query.example.test",
});

const decodeNumber = Schema.decodeUnknownEffect(Schema.Number);

const QUERY_RPC_SESSION = {} as RpcSession.RpcSession;

class TestQueryError extends Schema.TaggedError<TestQueryError>()("TestQueryError", {
  message: Schema.String,
}) {}

const OFFLINE_QUERY_FAILURE = new ConnectionTransientError({
  reason: "transport",
  detail: "Relay is unavailable.",
});

const BLOCKED_QUERY_FAILURE = new ConnectionBlockedError({
  reason: "permission",
  detail: "Access denied.",
});

function queryConnectionState(
  overrides: Partial<SupervisorConnectionState> = {},
): SupervisorConnectionState {
  return {
    ...AVAILABLE_CONNECTION_STATE,
    desired: true,
    network: "online",
    phase: "connected",
    attempt: 1,
    generation: 1,
    ...overrides,
  };
}

const makeEnvironmentQueryHarness = Effect.fn("TestEnvironmentQuery.makeHarness")(function* <A, E>(
  execute: Effect.Effect<A, E>,
  {
    refreshTrigger,
    idleTtlMs,
    persistence,
    initialState,
    prepared,
    sessionReply,
    rpcSession,
    isFinal,
    onAnswer,
  }: {
    readonly refreshTrigger?: Atom.Atom<unknown>;
    readonly onAnswer?: QueryAnswerHandler<undefined, A>;
    readonly isFinal?: (value: A) => boolean;
    readonly idleTtlMs?: number;
    readonly persistence?: QueryPersistence<A>;
    readonly initialState?: SupervisorConnectionState;
    readonly prepared?: PreparedConnection;
    readonly sessionReply?: AuthSessionState;
    readonly rpcSession?: RpcSession.RpcSession;
  } = {},
) {
  const supervisorState = yield* SubscriptionRef.make(initialState ?? queryConnectionState());
  const supervisorSession = yield* SubscriptionRef.make(
    Option.some(rpcSession ?? QUERY_RPC_SESSION),
  );
  const streamGeneration = yield* SubscriptionRef.make(0);
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: QUERY_ENVIRONMENT,
    state: supervisorState,
    session: supervisorSession,
    prepared: yield* SubscriptionRef.make(Option.fromNullishOr(prepared)),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
  const run: EnvironmentRegistry.EnvironmentRegistry["Service"]["run"] = (_environmentId, effect) =>
    Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
  const followStream: EnvironmentRegistry.EnvironmentRegistry["Service"]["followStream"] = (
    _environmentId,
    stream,
  ) =>
    SubscriptionRef.changes(streamGeneration).pipe(
      Stream.switchMap(() =>
        Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      ),
    );
  const environmentRegistry = EnvironmentRegistry.EnvironmentRegistry.of({
    run,
    followStream,
    stateChanges: () => SubscriptionRef.changes(supervisorState),
  } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
  const runtime = Atom.runtime(
    Layer.mergeAll(
      Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environmentRegistry),
      sessionReply === undefined
        ? Layer.empty
        : RpcHttp.layerRemoteHttpClient(async () => Response.json(sessionReply)),
    ),
  );
  const family = createEnvironmentQueryAtomFamily(runtime, {
    label: "test.environment-query",
    staleTimeMs: 60_000,
    ...(persistence === undefined ? {} : { persistence }),
    execute: () => execute,
    ...(refreshTrigger === undefined ? {} : { refreshTrigger: () => refreshTrigger }),
    ...(idleTtlMs === undefined ? {} : { idleTtlMs }),
    ...(isFinal === undefined ? {} : { isFinal }),
    ...(onAnswer === undefined ? {} : { onAnswer }),
  });

  return {
    runtime,
    family,
    atom: family({ environmentId: QUERY_ENVIRONMENT.environmentId, input: undefined }),
    supervisorSession,
    supervisorState,
    streamGeneration,
  };
});

/**
 * `getResult` resumes from inside the query's listener, so it only unsubscribes
 * once the reader yields.
 */
const readEnvironmentQuery = <A, E>(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<AsyncResult.AsyncResult<A, E>>,
) =>
  AtomRegistry.getResult(registry, atom, { suspendOnWaiting: true }).pipe(
    Effect.tap(() => Effect.yieldNow),
  );

const mountEnvironmentQuery = Effect.fn("TestEnvironmentQuery.mount")(function* <A>(
  atom: Atom.Atom<A>,
) {
  const registry = AtomRegistry.make();
  const unmount = registry.mount(atom);
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      unmount();
      registry.dispose();
    }),
  );
  return registry;
});

it.effect("keeps complete review metadata visible while a refresh is held", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    let fullReads = 0;
    const rpcSession = {
      client: {
        [WS_METHODS.reviewGetDiffPreview]: (input: ReviewDiffPreviewInput) =>
          Effect.gen(function* () {
            if (!input.trackedOnly && ++fullReads > 1) {
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(release);
            }
            return {
              cwd: input.cwd,
              generatedAt: DateTime.makeUnsafe(0),
              ...(input.trackedOnly ? { incomplete: true } : {}),
              sources: [
                {
                  id: "working-tree",
                  kind: "working-tree" as const,
                  title: "Uncommitted",
                  baseRef: "HEAD",
                  headRef: null,
                  diff: "",
                  diffHash: String(fullReads),
                  truncated: false,
                  patchesDeferred: true,
                  files: (input.trackedOnly ? ["tracked"] : ["tracked", "untracked"]).map(
                    (path) => ({ path, previousPath: null, additions: 1, deletions: 0 }),
                  ),
                },
              ],
            };
          }),
      },
    } as unknown as RpcSession.RpcSession;
    const harness = yield* makeEnvironmentQueryHarness(Effect.void, { rpcSession });
    const atom = createReviewEnvironmentAtoms(harness.runtime).diffPreview({
      environmentId: QUERY_ENVIRONMENT.environmentId,
      input: { cwd: "/project", sourceKind: "working-tree", metadataOnly: true },
    });
    const registry = yield* mountEnvironmentQuery(atom);
    expect((yield* readEnvironmentQuery(registry, atom)).sources[0]!.files).toHaveLength(2);
    registry.refresh(atom);
    yield* Deferred.await(started);
    yield* Effect.sync(() => {
      const value = AsyncResult.getOrElse(registry.get(atom), () => null);
      expect(value?.incomplete).not.toBe(true);
      expect(value?.sources[0]!.files).toHaveLength(2);
    }).pipe(Effect.ensuring(Deferred.succeed(release, undefined)));
    expect((yield* readEnvironmentQuery(registry, atom)).sources[0]!.diffHash).toBe("2");
  }),
);

it.effect("resumes Silan from its applied sequence and refreshes paged reads after a reset", () =>
  Effect.gen(function* () {
    const environmentId = QUERY_ENVIRONMENT.environmentId;
    const ownerScope = SilanScopeId.make("local-owner");
    const conversationId = SilanConversationId.make("conversation");
    const config = {
      silanConversations: true,
      silanUnderstanding: true,
      silanMemory: true,
      silanSpaces: true,
      settings: DEFAULT_SERVER_SETTINGS,
      providers: [],
    } as unknown as ServerConfig;
    const access = {
      authenticated: true,
      scopes: SILAN_OWNER_CLIENT_SCOPES,
      auth: {
        policy: "remote-reachable",
        bootstrapMethods: [],
        sessionMethods: [],
        sessionCookieName: "t3_session",
      },
    } satisfies AuthSessionState;
    const conversation = (revision: number, title: string): SilanConversation => ({
      id: conversationId,
      environmentId,
      ownerScope,
      title,
      lifecycle: "active",
      revision: SilanRevision.make(revision),
      createdAt: DateTime.formatIso(v2Now),
      updatedAt: DateTime.formatIso(v2Now),
      messageCount: 0,
      lastMessageAt: null,
      createdByPrincipalId: SilanPrincipalId.make("local-owner"),
    });
    const subscribeInput = yield* Queue.unbounded<SilanSubscribeInput>();
    const includePanels = {
      includeUnderstanding: true,
      includeMemory: true,
      includeSpaces: true,
    };
    const emptyPage = { entries: [], nextCursor: null };
    const rpcSession = (
      sequence: number,
      reset: boolean,
      current: SilanConversation,
      replay?: SilanConversation,
    ): RpcSession.RpcSession =>
      ({
        initialConfig: Effect.succeed(config),
        client: {
          [WS_METHODS.silanSubscribe]: (input: SilanSubscribeInput) => {
            const events: SilanStreamEvent[] = [
              { type: "snapshot", environmentId, ownerScope, sequence, reset },
            ];
            if (replay) {
              events.push({
                type: "conversationCreated",
                environmentId,
                ownerScope,
                sequence,
                conversation: replay,
              });
            }
            return Stream.fromEffect(Queue.offer(subscribeInput, input)).pipe(
              Stream.drain,
              Stream.concat(Stream.fromIterable(events)),
              Stream.concat(Stream.never),
            );
          },
          [WS_METHODS.silanListConversations]: () =>
            Effect.succeed({ conversations: [current], nextCursor: null, sequence }),
          [WS_METHODS.silanGetConversation]: () =>
            Effect.succeed({ conversation: current, messages: [], nextCursor: null, sequence }),
          [WS_METHODS.silanListMemoryEntries]: () => Effect.succeed(emptyPage),
          [WS_METHODS.silanListSpaces]: () => Effect.succeed(emptyPage),
        },
      }) as unknown as RpcSession.RpcSession;

    const initial = conversation(1, "First page");
    const { runtime, supervisorSession } = yield* makeEnvironmentQueryHarness(Effect.void, {
      rpcSession: rpcSession(4, true, initial),
      sessionReply: access,
      prepared: {
        target: QUERY_ENVIRONMENT,
        environmentId,
        label: QUERY_ENVIRONMENT.label,
        httpBaseUrl: QUERY_ENVIRONMENT.httpBaseUrl,
        socketUrl: QUERY_ENVIRONMENT.wsBaseUrl,
        httpAuthorization: { _tag: "Bearer", token: "owner-session" },
      },
    });
    const registry = AtomRegistry.make();
    yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
    const phase = Atom.make<"connected" | "offline">("connected");
    const operations = createSilanOperations(runtime, {
      configAtom: () => Atom.make(config),
      phaseAtom: () => phase,
    });
    registry.mount(operations.streamErrorAtom(environmentId));
    registry.mount(operations.listAtom(environmentId));
    registry.mount(operations.detailAtom(environmentId, conversationId));
    const state = operations.stateAtom(environmentId);
    const states = AtomRegistry.toStream(registry, state);
    expect(yield* Queue.take(subscribeInput)).toEqual(includePanels);
    yield* states.pipe(
      Stream.filter(
        (value) =>
          value.conversationCursor === null && value.details.get(conversationId)?.cursor === null,
      ),
      Stream.runHead,
    );
    expect(registry.get(state).details.get(conversationId)?.conversation).toEqual(initial);

    expect(registry.get(operations.readinessAtom(environmentId))).toEqual({
      status: "ready",
      modelConfigured: false,
    });
    expect(
      yield* Effect.all(
        {
          memoryEntries: readEnvironmentQuery(
            registry,
            operations.memoryEntriesAtom(environmentId, {}),
          ),
          spaces: readEnvironmentQuery(registry, operations.spacesAtom(environmentId, null)),
        },
        { mode: "result" },
      ),
    ).toEqual({
      memoryEntries: Result.succeed(emptyPage),
      spaces: Result.succeed(emptyPage),
    });

    const replay = conversation(2, "Replayed");
    registry.set(phase, "offline");
    yield* SubscriptionRef.set(
      supervisorSession,
      Option.some(rpcSession(5, false, initial, replay)),
    );
    registry.set(phase, "connected");
    expect(yield* Queue.take(subscribeInput)).toEqual({ ...includePanels, afterSequence: 4 });
    yield* states.pipe(
      Stream.filter((value) => value.afterSequence === 5),
      Stream.runHead,
    );
    expect(registry.get(state).generation).toBe(1);
    expect(registry.get(state).details.get(conversationId)?.conversation).toEqual(replay);

    const fromRestart = conversation(1, "Restored history");
    registry.set(phase, "offline");
    yield* SubscriptionRef.set(supervisorSession, Option.some(rpcSession(1, true, fromRestart)));
    registry.set(phase, "connected");
    expect(yield* Queue.take(subscribeInput)).toEqual({ ...includePanels, afterSequence: 5 });
    yield* states.pipe(
      Stream.filter(
        (value) =>
          value.conversations[0]?.title === fromRestart.title &&
          value.details.get(conversationId)?.conversation?.title === fromRestart.title,
      ),
      Stream.runHead,
    );
    expect(registry.get(state)).toMatchObject({ generation: 2, afterSequence: 1 });
  }),
);

it.effect(
  "stores a detected secret via storeDetectedSecret and syncs pendingCredentialRequestsAtom with answerCredentialRequest",
  () =>
    Effect.gen(function* () {
      const environmentId = QUERY_ENVIRONMENT.environmentId;
      const ownerScope = SilanScopeId.make("local-owner");
      const conversationId = SilanConversationId.make("conv-cred-ops");
      const nowIso = DateTime.formatIso(v2Now);
      const rawToken = fakeSecret("ghp_", "ClientRuntimeDetectedToken7qW2eR4tY6uI8oP1aS3d");
      const draft = `Please push with ${rawToken} now`;
      const matches = detectHighConfidenceSecrets(draft);
      expect(matches).toHaveLength(1);

      const createdInputs: Array<SilanCreateCredentialInput> = [];
      const answeredInputs: Array<SilanAnswerCredentialRequestInput> = [];
      const reissuedInputs: Array<SilanReissueCredentialRequestInput> = [];
      const reissuedRequestId = SilanCredentialRequestId.make("req-client-2");
      const pendingRequest: SilanCredentialRequestRecord = {
        id: SilanCredentialRequestId.make("req-client-1"),
        environmentId,
        ownerScope,
        conversationId,
        runId: SilanRunId.make("run-client-1"),
        spaceId: null,
        status: "pending",
        label: "GitHub Token",
        reason: "Push branch",
        serviceKind: "github",
        suggestedName: "GitHub Token",
        suggestedEnvVar: "GITHUB_TOKEN",
        suggestedScope: "global",
        saveMode: "vault",
        url: null,
        credentialId: null,
        autoContinue: true,
        expiresAt: null,
        createdAt: nowIso,
        resolvedAt: null,
      };
      const savedCredential: SilanCredentialSummary = {
        id: SilanCredentialId.make("cred-client-1"),
        environmentId,
        ownerScope,
        principalId: SilanPrincipalId.make("owner"),
        spaceId: null,
        name: "GitHub Token",
        slug: "github-token",
        serviceKind: "github",
        envVarName: "GITHUB_TOKEN",
        storageKind: "local",
        externalProviderId: null,
        externalReference: null,
        previewHint: "ghp_••••aS3d",
        allowedTargets: ["bot", "silanMcp", "work"],
        usagePolicy: "askBeforeUse",
        lastUsedAt: null,
        rotatedAt: null,
        revokedAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      const config = {
        silanConversations: true,
        settings: DEFAULT_SERVER_SETTINGS,
        providers: [],
      } as unknown as ServerConfig;
      const access = {
        authenticated: true,
        scopes: SILAN_OWNER_CLIENT_SCOPES,
        auth: {
          policy: "remote-reachable",
          bootstrapMethods: [],
          sessionMethods: [],
          sessionCookieName: "t3_session",
        },
      } satisfies AuthSessionState;

      const subscribeOpened = yield* Queue.unbounded<void>();
      const snapshotGate = yield* Deferred.make<void>();
      const liveEvents = yield* Queue.unbounded<SilanStreamEvent>();
      let listCalls = 0;
      let credentialListCalls = 0;
      let credentialAuditCalls = 0;
      let credentialLabel = savedCredential.name;
      const rpcSession = {
        initialConfig: Effect.succeed(config),
        client: {
          [WS_METHODS.silanSubscribe]: () =>
            Stream.fromEffect(
              Queue.offer(subscribeOpened, undefined).pipe(
                Effect.andThen(Deferred.await(snapshotGate)),
              ),
            ).pipe(
              Stream.drain,
              Stream.concat(
                Stream.fromIterable<SilanStreamEvent>([
                  { type: "snapshot", environmentId, ownerScope, sequence: 1, reset: true },
                ]),
              ),
              Stream.concat(Stream.fromQueue(liveEvents)),
            ),
          [WS_METHODS.silanListCredentials]: () =>
            Effect.sync(() => {
              credentialListCalls += 1;
              return { credentials: [{ ...savedCredential, name: credentialLabel }] };
            }),
          [WS_METHODS.silanListCredentialAudit]: () =>
            Effect.sync(() => {
              credentialAuditCalls += 1;
              return { entries: [] };
            }),
          [WS_METHODS.silanListCredentialRequests]: () =>
            Effect.sync(() => {
              listCalls += 1;
              return { requests: [pendingRequest] };
            }),
          [WS_METHODS.silanCreateCredential]: (input: SilanCreateCredentialInput) =>
            Effect.sync(() => {
              createdInputs.push(input);
              return { credential: savedCredential };
            }),
          [WS_METHODS.silanAnswerCredentialRequest]: (input: SilanAnswerCredentialRequestInput) =>
            Effect.sync(() => {
              answeredInputs.push(input);
              return {
                request: {
                  ...pendingRequest,
                  status: "saved" as const,
                  credentialId: savedCredential.id,
                  resolvedAt: nowIso,
                },
                outcome: "answered" as const,
                credential: savedCredential,
                resumedRunId: SilanRunId.make("run-client-2"),
              };
            }),
          [WS_METHODS.silanReissueCredentialRequest]: (input: SilanReissueCredentialRequestInput) =>
            Effect.sync(() => {
              reissuedInputs.push(input);
              return {
                request: {
                  ...pendingRequest,
                  id: reissuedRequestId,
                  status: "pending" as const,
                  credentialId: null,
                  resolvedAt: null,
                },
                deduplicated: false,
              };
            }),
        },
      } as unknown as RpcSession.RpcSession;

      const { runtime } = yield* makeEnvironmentQueryHarness(Effect.void, {
        rpcSession,
        sessionReply: access,
        prepared: {
          target: QUERY_ENVIRONMENT,
          environmentId,
          label: QUERY_ENVIRONMENT.label,
          httpBaseUrl: QUERY_ENVIRONMENT.httpBaseUrl,
          socketUrl: QUERY_ENVIRONMENT.wsBaseUrl,
          httpAuthorization: { _tag: "Bearer", token: "owner-session" },
        },
      });
      const registry = AtomRegistry.make();
      yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
      const operations = createSilanOperations(runtime, {
        configAtom: () => Atom.make(config),
        phaseAtom: () => Atom.make<"connected">("connected"),
      });

      const pendingAtom = operations.pendingCredentialRequestsAtom(environmentId);
      registry.mount(pendingAtom);
      const pendingStream = AtomRegistry.toStream(registry, pendingAtom);
      const stateStream = AtomRegistry.toStream(registry, operations.stateAtom(environmentId));
      yield* Queue.take(subscribeOpened);
      expect(listCalls).toBe(0);
      yield* Deferred.succeed(snapshotGate, undefined);
      yield* pendingStream.pipe(
        Stream.filter((items) => items.length === 1),
        Stream.runHead,
      );
      expect(listCalls).toBe(1);
      expect(registry.get(pendingAtom)[0]?.id).toBe(pendingRequest.id);

      yield* Queue.offer(liveEvents, {
        type: "snapshot",
        environmentId,
        ownerScope,
        sequence: 2,
        reset: true,
      });
      yield* stateStream.pipe(
        Stream.filter((state) => state.generation === 2 && state.credentialRequests.size === 1),
        Stream.runHead,
      );
      expect(listCalls).toBe(2);
      expect(registry.get(pendingAtom)[0]?.id).toBe(pendingRequest.id);

      const stored = yield* operations.storeDetectedSecret.run(registry, {
        environmentId,
        input: {
          draft,
          match: matches[0]!,
        },
      });
      expect(createdInputs).toHaveLength(1);
      expect(createdInputs[0]?.source).toEqual({ kind: "local", value: rawToken });
      expect(createdInputs[0]?.serviceKind).toBe("github");
      expect(createdInputs[0]?.envVarName).toBe("GITHUB_TOKEN");
      expect(stored.referenceText).toBe("[cred:github-token]");
      expect(stored.nextDraft).toBe("Please push with [cred:github-token] now");
      expect(JSON.stringify(stored)).not.toContain(rawToken);

      const answered = yield* operations.answerCredentialRequest.run(registry, {
        environmentId,
        input: {
          commandId: CommandId.make("cmd-answer-client"),
          requestId: pendingRequest.id,
          reply: { action: "useExisting", credentialId: savedCredential.id },
        },
      });
      expect(answeredInputs).toHaveLength(1);
      expect(answered.outcome).toBe("answered");
      expect(registry.get(pendingAtom)).toEqual([]);

      const reissued = yield* operations.reissueCredentialRequest.run(registry, {
        environmentId,
        input: { requestId: pendingRequest.id },
      });
      expect(reissuedInputs).toEqual([{ requestId: pendingRequest.id }]);
      expect(reissued.deduplicated).toBe(false);
      expect(registry.get(pendingAtom).map((item) => item.id)).toEqual([reissuedRequestId]);

      // Mounting credentialsAtom and credentialAuditAtom refreshes automatically on credentialsChanged WS events.
      const credsAtom = operations.credentialsAtom(environmentId);
      const auditAtom = operations.credentialAuditAtom(environmentId, savedCredential.id);
      registry.mount(credsAtom);
      registry.mount(auditAtom);
      const credsStream = AtomRegistry.toStream(registry, credsAtom);
      const auditStream = AtomRegistry.toStream(registry, auditAtom);

      yield* credsStream.pipe(
        Stream.filter((res) => AsyncResult.isSuccess(res)),
        Stream.runHead,
      );
      yield* auditStream.pipe(
        Stream.filter((res) => AsyncResult.isSuccess(res)),
        Stream.runHead,
      );
      const initialCredCalls = credentialListCalls;
      const initialAuditCalls = credentialAuditCalls;

      credentialLabel = "GitHub Token (Rotated)";
      yield* Queue.offer(liveEvents, {
        type: "credentialsChanged",
        environmentId,
        ownerScope,
        sequence: 3,
        credentialId: savedCredential.id,
        action: "rotated",
      });
      yield* credsStream.pipe(
        Stream.filter(
          (res) =>
            AsyncResult.isSuccess(res) &&
            res.value.credentials[0]?.name === "GitHub Token (Rotated)",
        ),
        Stream.runHead,
      );
      yield* auditStream.pipe(
        Stream.filter(
          (res) => AsyncResult.isSuccess(res) && credentialAuditCalls > initialAuditCalls,
        ),
        Stream.runHead,
      );
      expect(credentialListCalls).toBeGreaterThan(initialCredCalls);
      expect(credentialAuditCalls).toBeGreaterThan(initialAuditCalls);
    }),
);

it.effect(
  "loads environment works without re-entering listAtom or remounting streams on reset",
  () =>
    Effect.gen(function* () {
      const environmentId = QUERY_ENVIRONMENT.environmentId;
      const ownerScope = SilanScopeId.make("local-owner");
      const conversationId = SilanConversationId.make("conv-env-works");
      const workId = SilanWorkId.make("a".repeat(32));
      const nowIso = DateTime.formatIso(v2Now);
      const conversation: SilanConversation = {
        id: conversationId,
        environmentId,
        ownerScope,
        title: "Work conversation",
        lifecycle: "active",
        revision: SilanRevision.make(1),
        createdAt: nowIso,
        updatedAt: nowIso,
        messageCount: 1,
        lastMessageAt: nowIso,
        createdByPrincipalId: SilanPrincipalId.make("local-owner"),
      };
      const work = {
        id: workId,
        conversationId,
        environmentId,
        ownerScope,
      } as unknown as SilanWork;

      const config = {
        silanConversations: true,
        silanWork: true,
        settings: DEFAULT_SERVER_SETTINGS,
        providers: [],
      } as unknown as ServerConfig;
      const access = {
        authenticated: true,
        scopes: SILAN_OWNER_CLIENT_SCOPES,
        auth: {
          policy: "remote-reachable",
          bootstrapMethods: [],
          sessionMethods: [],
          sessionCookieName: "t3_session",
        },
      } satisfies AuthSessionState;

      const subscribeOpened = yield* Queue.unbounded<void>();
      const snapshotGate = yield* Deferred.make<void>();
      const liveEvents = yield* Queue.unbounded<SilanStreamEvent>();
      let listCalls = 0;
      let workCalls = 0;
      const rpcSession = {
        initialConfig: Effect.succeed(config),
        client: {
          [WS_METHODS.silanSubscribe]: () =>
            Stream.fromEffect(
              Queue.offer(subscribeOpened, undefined).pipe(
                Effect.andThen(Deferred.await(snapshotGate)),
              ),
            ).pipe(
              Stream.drain,
              Stream.concat(
                Stream.fromIterable<SilanStreamEvent>([
                  { type: "snapshot", environmentId, ownerScope, sequence: 1, reset: true },
                ]),
              ),
              Stream.concat(Stream.fromQueue(liveEvents)),
            ),
          [WS_METHODS.silanListConversations]: () =>
            Effect.sync(() => {
              listCalls += 1;
              return { conversations: [conversation], nextCursor: null, sequence: 1 };
            }),
          [WS_METHODS.silanListWork]: () =>
            Effect.sync(() => {
              workCalls += 1;
              return { works: [work] };
            }),
        },
      } as unknown as RpcSession.RpcSession;

      const { runtime } = yield* makeEnvironmentQueryHarness(Effect.void, {
        rpcSession,
        sessionReply: access,
        prepared: {
          target: QUERY_ENVIRONMENT,
          environmentId,
          label: QUERY_ENVIRONMENT.label,
          httpBaseUrl: QUERY_ENVIRONMENT.httpBaseUrl,
          socketUrl: QUERY_ENVIRONMENT.wsBaseUrl,
          httpAuthorization: { _tag: "Bearer", token: "owner-session" },
        },
      });
      const registry = AtomRegistry.make();
      yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
      const operations = createSilanOperations(runtime, {
        configAtom: () => Atom.make(config),
        phaseAtom: () => Atom.make<"connected">("connected"),
      });

      using mountSpy = vi.spyOn(registry, "mount");
      const worksAtom = operations.environmentWorksAtom(environmentId);
      const listAtom = operations.listAtom(environmentId);
      registry.mount(worksAtom);
      const worksStream = AtomRegistry.toStream(registry, worksAtom);
      const stateStream = AtomRegistry.toStream(registry, operations.stateAtom(environmentId));

      yield* Queue.take(subscribeOpened);
      expect(listCalls).toBe(0);
      expect(workCalls).toBe(0);

      const listMountIndex = mountSpy.mock.calls.findIndex(([atom]) => atom === listAtom);
      expect(listMountIndex).toBeGreaterThan(0);
      const streamAtom = mountSpy.mock.calls[listMountIndex - 1]?.[0];
      expect(streamAtom).toBeDefined();
      const listMounts = () => mountSpy.mock.calls.filter(([atom]) => atom === listAtom).length;
      const streamMounts = () => mountSpy.mock.calls.filter(([atom]) => atom === streamAtom).length;
      expect(listMounts()).toBe(1);
      expect(streamMounts()).toBe(1);

      yield* Deferred.succeed(snapshotGate, undefined);
      yield* worksStream.pipe(
        Stream.filter((items) => items.length === 1),
        Stream.runHead,
      );
      expect(listCalls).toBe(1);
      expect(workCalls).toBe(1);
      expect(listMounts()).toBe(1);
      expect(streamMounts()).toBe(1);
      expect(registry.get(worksAtom)[0]?.id).toBe(workId);

      yield* Queue.offer(liveEvents, {
        type: "snapshot",
        environmentId,
        ownerScope,
        sequence: 2,
        reset: true,
      });
      yield* stateStream.pipe(
        Stream.filter((state) => state.generation === 2 && state.conversations.length === 1),
        Stream.runHead,
      );
      expect(listCalls).toBe(2);
      expect(listMounts()).toBe(1);
      expect(streamMounts()).toBe(1);
      expect(registry.get(worksAtom)[0]?.id).toBe(workId);

      yield* Queue.offer(liveEvents, {
        type: "workChanged",
        environmentId,
        ownerScope,
        conversationId,
        sequence: 3,
      });
      yield* stateStream.pipe(
        Stream.filter((state) => state.workSequence === 3),
        Stream.runHead,
      );
      expect(listCalls).toBe(2);
      expect(listMounts()).toBe(1);
      expect(streamMounts()).toBe(1);
    }),
);

it.effect(
  "streams full Silan replies across GC and keeps older pages coherent across run resets",
  () =>
    Effect.gen(function* () {
      NodeV8.setFlagsFromString("--expose-gc");
      const gc = NodeVM.runInNewContext("gc") as () => void;
      const environmentId = QUERY_ENVIRONMENT.environmentId;
      const ownerScope = SilanScopeId.make("local-owner");
      const conversationId = SilanConversationId.make("conversation-gc");
      const newestMessageId = SilanMessageId.make("msg-2");
      const olderMessageId = SilanMessageId.make("msg-1");
      const newestRunId = SilanRunId.make("run-2");
      const olderRunId = SilanRunId.make("run-1");
      const nowIso = DateTime.formatIso(v2Now);
      const config = {
        silanConversations: true,
        silanRuns: { modelConfigured: true },
        settings: DEFAULT_SERVER_SETTINGS,
        providers: [],
      } as unknown as ServerConfig;
      const access = {
        authenticated: true,
        scopes: SILAN_OWNER_CLIENT_SCOPES,
        auth: {
          policy: "remote-reachable",
          bootstrapMethods: [],
          sessionMethods: [],
          sessionCookieName: "t3_session",
        },
      } satisfies AuthSessionState;
      const conversation: SilanConversation = {
        id: conversationId,
        environmentId,
        ownerScope,
        title: "GC stream test",
        lifecycle: "active",
        revision: SilanRevision.make(2),
        createdAt: nowIso,
        updatedAt: nowIso,
        messageCount: 2,
        lastMessageAt: nowIso,
        createdByPrincipalId: SilanPrincipalId.make("local-owner"),
      };
      const makeMsg = (id: SilanMessageId, ordinal: number): SilanConversationMessage => ({
        id,
        conversationId,
        environmentId,
        ownerScope,
        ordinal,
        revision: SilanRevision.make(1),
        kind: "user",
        content: `Prompt ${ordinal}`,
        createdAt: nowIso,
        updatedAt: nowIso,
        authorPrincipalId: SilanPrincipalId.make("local-owner"),
        lifecycle: "active",
      });
      const detailGate = yield* Deferred.make<void>();
      const olderPageStarted = yield* Deferred.make<void>();
      const releaseOlderPage = yield* Deferred.make<void>();
      const liveMainEvents = yield* Queue.unbounded<SilanStreamEvent>();
      const runSubInputs = yield* Queue.unbounded<SilanSubscribeRunsInput>();
      const liveRunEvents = yield* Queue.unbounded<SilanRunEvent>();

      const rpcSession = {
        initialConfig: Effect.succeed(config),
        client: {
          [WS_METHODS.silanSubscribe]: () =>
            Stream.succeed<SilanStreamEvent>({
              type: "snapshot",
              environmentId,
              ownerScope,
              sequence: 2,
              reset: true,
            }).pipe(Stream.concat(Stream.fromQueue(liveMainEvents))),
          [WS_METHODS.silanGetConversation]: () =>
            Deferred.await(detailGate).pipe(
              Effect.as({
                conversation,
                messages: [makeMsg(newestMessageId, 2)],
                nextCursor: { ordinal: 2, messageId: newestMessageId },
                sequence: 2,
                runSequence: 3,
                runs: [
                  {
                    id: newestRunId,
                    inputMessageId: newestMessageId,
                    status: "running" as const,
                    failure: null,
                    materialNames: [],
                    sequence: 3,
                    text: "1",
                  },
                ],
              }),
            ),
          [WS_METHODS.silanSubscribeRuns]: (input: SilanSubscribeRunsInput) =>
            Stream.fromEffect(Queue.offer(runSubInputs, input)).pipe(
              Stream.drain,
              Stream.concat(
                Stream.succeed<SilanRunEvent>({
                  type: "snapshot",
                  environmentId,
                  ownerScope,
                  conversationId,
                  sequence: input.afterSequence ?? 3,
                  reset: input.afterSequence === undefined,
                }),
              ),
              Stream.concat(Stream.fromQueue(liveRunEvents)),
            ),
          [WS_METHODS.silanListMessages]: (_input: SilanListMessagesInput) =>
            Deferred.succeed(olderPageStarted, undefined).pipe(
              Effect.andThen(Deferred.await(releaseOlderPage)),
              Effect.as({
                messages: [makeMsg(olderMessageId, 1)],
                nextCursor: null,
                runSequence: 3,
                runs: [
                  {
                    id: olderRunId,
                    inputMessageId: olderMessageId,
                    status: "completed" as const,
                    failure: null,
                    materialNames: [],
                    sequence: 1,
                    text: "Older reply",
                  },
                ],
              }),
            ),
        },
      } as unknown as RpcSession.RpcSession;

      const { runtime } = yield* makeEnvironmentQueryHarness(Effect.void, {
        rpcSession,
        sessionReply: access,
        prepared: {
          target: QUERY_ENVIRONMENT,
          environmentId,
          label: QUERY_ENVIRONMENT.label,
          httpBaseUrl: QUERY_ENVIRONMENT.httpBaseUrl,
          socketUrl: QUERY_ENVIRONMENT.wsBaseUrl,
          httpAuthorization: { _tag: "Bearer", token: "owner-session" },
        },
      });
      const registry = AtomRegistry.make();
      yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
      const operations = createSilanOperations(runtime, {
        configAtom: () => Atom.make(config),
        phaseAtom: () => Atom.make<"connected">("connected"),
      });

      const collect = Effect.yieldNow.pipe(Effect.andThen(Effect.sync(gc)));
      registry.mount(operations.streamErrorAtom(environmentId));
      registry.mount(operations.runStreamError(environmentId)(conversationId));
      registry.mount(operations.runBusy(environmentId)(conversationId));
      registry.mount(operations.runSummary(environmentId)(conversationId)(newestMessageId));
      registry.mount(operations.runText(environmentId)(conversationId)(newestRunId));
      yield* collect;
      using detailMountSpy = vi.spyOn(registry, "mount");
      const detailAtom = operations.detailAtom(environmentId, conversationId);
      registry.mount(detailAtom);
      const runUpdatesAtom = detailMountSpy.mock.calls.find(([atom]) => atom !== detailAtom)?.[0];
      expect(runUpdatesAtom).toBeDefined();
      const runUpdatesMounts = () =>
        detailMountSpy.mock.calls.filter(([atom]) => atom === runUpdatesAtom).length;
      expect(runUpdatesMounts()).toBe(1);
      yield* collect;
      yield* Deferred.succeed(detailGate, undefined);

      expect(yield* Queue.take(runSubInputs)).toEqual({ conversationId, afterSequence: 3 });
      for (const [sequence, piece] of [
        [4, "2"],
        [5, "3"],
        [6, "4"],
        [7, "5"],
      ] as const) {
        yield* Queue.offer(liveRunEvents, {
          type: "textDelta",
          environmentId,
          ownerScope,
          conversationId,
          sequence,
          runId: newestRunId,
          text: piece,
        });
      }
      yield* Queue.offer(liveRunEvents, {
        type: "runUpdated",
        environmentId,
        ownerScope,
        conversationId,
        sequence: 8,
        run: {
          id: newestRunId,
          inputMessageId: newestMessageId,
          status: "completed",
          failure: null,
          materialNames: [],
        },
      });

      const textAtom = operations.runText(environmentId)(conversationId)(newestRunId);
      yield* AtomRegistry.toStream(registry, textAtom).pipe(
        Stream.filter((value) => value === "12345"),
        Stream.runHead,
      );
      expect(registry.get(operations.runBusy(environmentId)(conversationId))).toBe(false);

      const loadOlderFiber = yield* Effect.forkScoped(
        operations.loadMoreMessages.run(registry, {
          environmentId,
          input: conversationId,
        }),
      );
      yield* Deferred.await(olderPageStarted);
      yield* Queue.offer(liveRunEvents, {
        type: "snapshot",
        environmentId,
        ownerScope,
        conversationId,
        sequence: 1,
        reset: true,
      });
      expect(yield* Queue.take(runSubInputs)).toEqual({ conversationId, afterSequence: 3 });
      yield* Deferred.succeed(releaseOlderPage, undefined);
      yield* Fiber.await(loadOlderFiber);
      expect(
        registry.get(operations.stateAtom(environmentId)).details.get(conversationId)?.cursor,
      ).toEqual({
        ordinal: 2,
        messageId: newestMessageId,
      });
      expect(runUpdatesMounts()).toBe(1);

      const stateStream = AtomRegistry.toStream(registry, operations.stateAtom(environmentId));
      yield* Queue.offer(liveMainEvents, {
        type: "snapshot",
        environmentId,
        ownerScope,
        sequence: 3,
        reset: true,
      });
      yield* stateStream.pipe(
        Stream.filter(
          (state) =>
            state.generation === 2 &&
            state.details.get(conversationId)?.conversation?.id === conversationId,
        ),
        Stream.runHead,
      );
      expect(runUpdatesMounts()).toBe(1);
    }),
);

it.effect("keeps manual Issues refresh intent through an overlapping write", () =>
  Effect.gen(function* () {
    const requests = yield* Queue.unbounded<IssueListInput>();
    const release = yield* Deferred.make<void>();
    const answer: IssueListResult = {
      viewers: {},
      trackers: [],
      entries: [],
      errors: [],
      nextCursors: {},
    };
    const rpcSession = {
      client: {
        [WS_METHODS.issuesList]: (input: IssueListInput) =>
          Queue.offer(requests, input).pipe(
            Effect.andThen(input.refresh ? Deferred.await(release) : Effect.void),
            Effect.as(answer),
          ),
      },
    } as unknown as RpcSession.RpcSession;
    const { runtime } = yield* makeEnvironmentQueryHarness(Effect.void, { rpcSession });
    const issues = createIssueEnvironmentAtoms(runtime);
    const listings = createMergedIssueListAtoms(issues, String);
    const target = {
      environmentId: QUERY_ENVIRONMENT.environmentId,
      input: { state: "all" },
    } as const;
    const registry = yield* mountEnvironmentQuery(listings.atom([target]));
    expect(yield* Queue.take(requests)).toEqual({ state: "all" });
    yield* readEnvironmentQuery(registry, issues.list(target));

    listings.refresh(registry, [target], "manual");
    expect(yield* Queue.take(requests)).toEqual({ state: "all", refresh: true });

    listings.refreshEnvironment(registry, target.environmentId);
    expect(yield* Queue.take(requests)).toEqual({ state: "all", refresh: true });

    yield* Deferred.succeed(release, undefined);
    yield* readEnvironmentQuery(registry, issues.list(target));
    listings.refreshEnvironment(registry, target.environmentId);
    expect(yield* Queue.take(requests)).toEqual({ state: "all" });
  }),
);

describe("preview event subscriptions", () => {
  it.effect("delivers every open and close when RPC events arrive in batches", () =>
    Effect.gen(function* () {
      const opened: PreviewEvent[] = ["thread-a", "thread-b"].map((threadId, index) => ({
        type: "opened",
        threadId,
        tabId: `tab-${index}`,
        serverEpoch: "epoch-1",
        revision: index + 1,
        createdAt: "2026-10-02T00:00:00.000Z",
        snapshot: {
          threadId,
          tabId: `tab-${index}`,
          navStatus: { _tag: "Idle" },
          canGoBack: false,
          canGoForward: false,
          updatedAt: "2026-10-02T00:00:00.000Z",
        },
      }));
      const closed: PreviewEvent[] = opened.map((event, index) => ({
        type: "closed",
        threadId: event.threadId,
        tabId: event.tabId,
        serverEpoch: event.serverEpoch,
        revision: opened.length + index + 1,
        createdAt: event.createdAt,
      }));
      const releaseEvents = yield* Deferred.make<void>();
      // Each iterable is one RPC chunk; separate emissions would hide lost events.
      const stream = Stream.fromEffect(Deferred.await(releaseEvents)).pipe(
        Stream.flatMap(() =>
          Stream.fromIterable(opened).pipe(
            Stream.concat(Stream.fromIterable(closed)),
            Stream.concat(Stream.never),
          ),
        ),
      );
      const harness = yield* makeEnvironmentQueryHarness(Effect.void, {
        rpcSession: {
          client: { [WS_METHODS.subscribePreviewEvents]: () => stream },
        } as unknown as RpcSession.RpcSession,
      });
      const atom = createPreviewEnvironmentAtoms(harness.runtime).events({
        environmentId: QUERY_ENVIRONMENT.environmentId,
        input: {},
      });
      const registry = AtomRegistry.make();
      const observed: PreviewEvent[] = [];
      const sawLast = yield* Deferred.make<void>();
      const unsubscribe = registry.subscribe(
        atom,
        (result) => {
          if (!AsyncResult.isSuccess(result)) return;
          observed.push(result.value);
          if (result.value === closed[closed.length - 1]) {
            Deferred.doneUnsafe(sawLast, Exit.void);
          }
        },
        { immediate: true },
      );
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          unsubscribe();
          registry.dispose();
        }),
      );

      yield* Deferred.succeed(releaseEvents, undefined);
      yield* Deferred.await(sawLast);
      expect(observed).toEqual([...opened, ...closed]);
    }),
  );
});

describe("finite environment subscription lifecycle", () => {
  it.effect(
    "exposes early values and settles on the terminal value without waiting for a reconnect",
    () =>
      Effect.gen(function* () {
        const releaseFinal = yield* Deferred.make<void>();
        const sawEarly = yield* Deferred.make<void>();
        const sawFinal = yield* Deferred.make<void>();
        const closed = yield* Deferred.make<void>();
        const stream = Stream.concat(
          Stream.succeed({ complete: false, count: 1 }),
          Stream.fromEffect(
            Deferred.await(releaseFinal).pipe(Effect.as({ complete: true, count: 123 })),
          ),
        ).pipe(Stream.ensuring(Deferred.succeed(closed, undefined)));
        const environmentRegistry = EnvironmentRegistry.EnvironmentRegistry.of({
          followStream: (_environmentId: EnvironmentId, source: typeof stream) =>
            Stream.concat(source, Stream.never),
        } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
        const runtime = Atom.runtime(
          Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environmentRegistry),
        );
        const family = createEnvironmentSubscriptionAtomFamily(runtime, {
          label: "test.finite-subscription",
          subscribe: () => stream,
          completeWhen: (value) => value.complete,
          idleTtlMs: 0,
        });
        const atom = family({ environmentId: QUERY_ENVIRONMENT.environmentId, input: undefined });
        const registry = AtomRegistry.make();
        const observed: Array<
          AsyncResult.AsyncResult<{ complete: boolean; count: number }, unknown>
        > = [];
        const unsubscribe = registry.subscribe(
          atom,
          (result) => {
            observed.push(result);
            if (AsyncResult.isSuccess(result)) {
              if (!result.value.complete) Deferred.doneUnsafe(sawEarly, Exit.void);
              if (result.value.complete && !result.waiting)
                Deferred.doneUnsafe(sawFinal, Exit.void);
            }
          },
          { immediate: true },
        );
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            unsubscribe();
            registry.dispose();
          }),
        );
        yield* Deferred.await(sawEarly);
        const early = registry.get(atom);
        expect(AsyncResult.isSuccess(early) && early.value.count).toBe(1);
        expect(early.waiting).toBe(true);
        yield* Deferred.succeed(releaseFinal, undefined);
        yield* Deferred.await(sawFinal);
        yield* Deferred.await(closed);
        const final = registry.get(atom);
        expect(AsyncResult.isSuccess(final) && final.value.count).toBe(123);
        expect(final.waiting).toBe(false);
        expect(observed.some((result) => AsyncResult.isFailure(result))).toBe(false);
      }),
  );
  it.effect(
    "surfaces a decode defect from a finite RPC subscription instead of resubscribing",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const firstSubscribed = yield* Deferred.make<void>();
          const resubscribed = yield* Deferred.make<void>();
          const surfaced = yield* Deferred.make<Cause.Cause<unknown>>();
          let subscriptions = 0;
          // Mirrors RpcClient, which decodes each chunk with `Effect.orDie`.
          const decodeDefect = decodeNumber("not a number").pipe(Effect.orDie);
          const client = {
            [ORCHESTRATION_V2_WS_METHODS.searchThreadStream]: () => {
              subscriptions += 1;
              Deferred.doneUnsafe(subscriptions === 1 ? firstSubscribed : resubscribed, Exit.void);
              return Stream.fromEffect(decodeDefect).pipe(Stream.drain);
            },
          } as unknown as WsRpcProtocolClient;
          const rpcSession = {
            client,
            initialConfig: Effect.never,
            subscribeServerConfig: () => Stream.never,
            ready: Effect.void,
            probe: Effect.void,
            closed: Effect.never,
          } as unknown as RpcSession.RpcSession;
          const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
            target: QUERY_ENVIRONMENT,
            state: yield* SubscriptionRef.make(queryConnectionState()),
            session: yield* SubscriptionRef.make(Option.some(rpcSession)),
            prepared: yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(Option.none()),
            connect: Effect.void,
            disconnect: Effect.void,
            retryNow: Effect.void,
          } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
          const environmentRegistry = EnvironmentRegistry.EnvironmentRegistry.of({
            followStream: (_environmentId: EnvironmentId, stream: Stream.Stream<unknown>) =>
              Stream.provideService(
                stream,
                EnvironmentSupervisor.EnvironmentSupervisor,
                supervisor,
              ),
          } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
          // Atoms run their own fibers; share the test clock so a pending retry is driven by it.
          const runtime = Atom.runtime(
            Layer.mergeAll(
              Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environmentRegistry),
              Layer.succeed(Clock.Clock, yield* Clock.Clock),
            ),
          );
          // Same options as the progressive thread find in orchestration.ts.
          const family = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
            label: "test.finite-rpc-subscription",
            tag: ORCHESTRATION_V2_WS_METHODS.searchThreadStream,
            completeWhen: (result) => result.complete !== false,
            idleTtlMs: 0,
          });
          const atom = family({
            environmentId: QUERY_ENVIRONMENT.environmentId,
            input: {} as never,
          });
          const registry = AtomRegistry.make();
          const unsubscribe = registry.subscribe(
            atom,
            (result) => {
              if (AsyncResult.isFailure(result))
                Deferred.doneUnsafe(surfaced, Exit.succeed(result.cause));
            },
            { immediate: true },
          );
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              unsubscribe();
              registry.dispose();
            }),
          );
          yield* Deferred.await(firstSubscribed);
          // Lets any same-session retry run, so its resubscription can win the race below.
          yield* TestClock.adjust("1 minute");
          const outcome = yield* Effect.raceFirst(
            Deferred.await(surfaced).pipe(
              Effect.map((cause) => ({ _tag: "surfaced", cause }) as const),
            ),
            Deferred.await(resubscribed).pipe(Effect.as({ _tag: "resubscribed" } as const)),
          );

          expect(
            outcome._tag,
            "finite subscription resubscribed after a decode defect instead of failing its consumer",
          ).toBe("surfaced");
          if (outcome._tag === "surfaced") {
            expect(Cause.hasDies(outcome.cause)).toBe(true);
            expect(Schema.isSchemaError(Cause.squash(outcome.cause))).toBe(true);
          }
          expect(subscriptions).toBe(1);
        }),
      ),
  );
  it.effect.each([
    { completedTtlMs: undefined, subscriptions: 2 },
    { completedTtlMs: 60_000, subscriptions: 1 },
  ])(
    "reopening a completed subscription subscribes $subscriptions time(s) with completedTtlMs $completedTtlMs",
    ({ completedTtlMs, subscriptions }) =>
      Effect.gen(function* () {
        let subscribed = 0;
        const environmentRegistry = EnvironmentRegistry.EnvironmentRegistry.of({
          followStream: (_environmentId: EnvironmentId, source: Stream.Stream<unknown>) => source,
        } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
        const runtime = Atom.runtime(
          Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environmentRegistry),
        );
        const family = createEnvironmentSubscriptionAtomFamily(runtime, {
          label: "test.completed-subscription",
          subscribe: () =>
            Stream.suspend(() => {
              subscribed += 1;
              return Stream.make({ complete: false }, { complete: true });
            }),
          completeWhen: (value) => value.complete,
          idleTtlMs: 0,
          ...(completedTtlMs === undefined ? {} : { completedTtlMs }),
        });
        const atom = family({ environmentId: QUERY_ENVIRONMENT.environmentId, input: undefined });
        // Flushed after each close: idle removals have run by the time a user reopens a row.
        const scheduled: Array<() => void> = [];
        const registry = AtomRegistry.make({
          scheduleTask: (task) => {
            scheduled.push(task);
            return () => undefined;
          },
        });
        const open = Effect.gen(function* () {
          const settled = yield* Deferred.make<boolean>();
          const unsubscribe = registry.subscribe(
            atom,
            (result) => {
              if (AsyncResult.isSuccess(result) && !result.waiting) {
                Deferred.doneUnsafe(settled, Exit.succeed(result.value.complete));
              }
            },
            { immediate: true },
          );
          const complete = yield* Deferred.await(settled);
          unsubscribe();
          for (const task of scheduled.splice(0)) task();
          return complete;
        });

        expect(yield* open).toBe(true);
        expect(yield* open).toBe(true);
        expect(subscribed).toBe(subscriptions);
        registry.dispose();
      }),
  );
});

describe("environment query lifecycle", () => {
  it.effect(
    "terminal metadata retains known sessions until a new snapshot and keeps the manager identity",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeEnvironmentQueryHarness(Effect.void);
        const started = yield* Queue.unbounded<void>();
        const events = yield* Queue.unbounded<TerminalMetadataStreamEvent>();
        const receivedCheckout = yield* Deferred.make<void>();
        const receivedEmpty = yield* Deferred.make<void>();
        const checkout: TerminalSummary = {
          threadId: "thread-1",
          terminalId: "terminal-1",
          cwd: "/repo/root/packages/app",
          worktreePath: null,
          status: "running",
          pid: 123,
          exitCode: null,
          exitSignal: null,
          hasRunningSubprocess: false,
          label: "Terminal 1",
          updatedAt: "2026-04-01T00:00:00.000Z",
        };
        const client = {
          [WS_METHODS.subscribeTerminalMetadata]: () =>
            Stream.fromEffect(Queue.offer(started, undefined)).pipe(
              Stream.drain,
              Stream.concat(Stream.fromQueue(events)),
            ),
        } as unknown as RpcSession.RpcSession["client"];
        const session = { ...QUERY_RPC_SESSION, client };
        yield* SubscriptionRef.set(harness.supervisorSession, Option.some(session));
        const atoms = createTerminalEnvironmentAtoms(harness.runtime);
        const target = { environmentId: QUERY_ENVIRONMENT.environmentId, input: null };
        const atom = atoms.metadata(target);
        const feed = atoms.metadataFeed(target);
        const registry = AtomRegistry.make();
        const observed: Array<ReadonlyArray<TerminalSummary>> = [];
        const unsubscribe = registry.subscribe(
          atom,
          (result) => {
            if (!AsyncResult.isSuccess(result)) return;
            observed.push(result.value);
            if (result.value.length > 0) Deferred.doneUnsafe(receivedCheckout, Exit.void);
            else Deferred.doneUnsafe(receivedEmpty, Exit.void);
          },
          { immediate: true },
        );
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            unsubscribe();
            registry.dispose();
          }),
        );

        yield* Queue.take(started);
        expect(selectEnvironmentQueryData(registry.get(atom))).toBeNull();
        expect(observed).toEqual([]);

        yield* Queue.offer(events, {
          type: "snapshot",
          terminals: [checkout],
          managerId: "manager-1",
        });
        yield* Deferred.await(receivedCheckout);
        expect(selectEnvironmentQueryData(registry.get(atom))).toEqual([checkout]);
        const initialSnapshotId = selectEnvironmentQueryData(registry.get(feed))?.snapshotId;
        expect(initialSnapshotId).toBe("manager-1");

        yield* SubscriptionRef.set(harness.supervisorSession, Option.some({ ...session }));
        yield* Queue.take(started);
        expect(selectEnvironmentQueryData(registry.get(atom))).toEqual([checkout]);

        yield* SubscriptionRef.update(harness.streamGeneration, (generation) => generation + 1);
        yield* Queue.take(started);
        expect(selectEnvironmentQueryData(registry.get(atom))).toEqual([checkout]);

        yield* Queue.offer(events, { type: "snapshot", terminals: [], managerId: "manager-1" });
        yield* Deferred.await(receivedEmpty);
        expect(selectEnvironmentQueryData(registry.get(atom))).toEqual([]);
        expect(selectEnvironmentQueryData(registry.get(feed))?.snapshotId).toBe(initialSnapshotId);
      }),
  );

  it.effect("terminal attach resubscribes with resume only after the stream replied", () =>
    Effect.gen(function* () {
      const harness = yield* makeEnvironmentQueryHarness(Effect.void);
      const inputs = yield* Queue.unbounded<TerminalAttachInput>();
      const events = yield* Queue.unbounded<TerminalAttachStreamEvent>();
      const received = yield* Deferred.make<void>();
      const client = {
        [WS_METHODS.terminalAttach]: (input: TerminalAttachInput) =>
          Stream.fromEffect(Queue.offer(inputs, input)).pipe(
            Stream.drain,
            Stream.concat(Stream.fromQueue(events)),
          ),
      } as unknown as RpcSession.RpcSession["client"];
      const firstSession = { ...QUERY_RPC_SESSION, client };
      yield* SubscriptionRef.set(harness.supervisorSession, Option.some(firstSession));
      const input = {
        threadId: "thread-1",
        terminalId: "terminal-1",
        cwd: "/tmp/project",
        restartIfNotRunning: true,
      };
      const sent = { ...input, maxHistoryBytes: DEFAULT_MAX_TERMINAL_BUFFER_BYTES };
      const atoms = createTerminalEnvironmentAtoms(harness.runtime);
      const registry = AtomRegistry.make();
      const atom = atoms.attach({ environmentId: QUERY_ENVIRONMENT.environmentId, input });
      const unmount = registry.subscribe(
        atom,
        (result) => {
          if (AsyncResult.isSuccess(result) && result.value.version > 0) {
            Deferred.doneUnsafe(received, Exit.void);
          }
        },
        { immediate: true },
      );
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          unmount();
          registry.dispose();
        }),
      );

      expect(yield* Queue.take(inputs)).toEqual(sent);
      yield* SubscriptionRef.set(harness.supervisorSession, Option.some({ ...firstSession }));
      expect(yield* Queue.take(inputs)).toEqual(sent);
      yield* Queue.offer(events, {
        type: "closed",
        threadId: input.threadId,
        terminalId: input.terminalId,
      });
      yield* Deferred.await(received);

      yield* SubscriptionRef.set(harness.supervisorSession, Option.some({ ...firstSession }));
      expect(yield* Queue.take(inputs)).toEqual({ ...sent, resume: true });
      // Catalog replacements rerun the same stream through followStream's switchMap.
      yield* SubscriptionRef.update(harness.streamGeneration, (generation) => generation + 1);
      expect(yield* Queue.take(inputs)).toEqual({ ...sent, resume: true });

      unmount();
      registry.dispose();
      const remountedRegistry = AtomRegistry.make();
      const remount = remountedRegistry.subscribe(atom, () => {}, { immediate: true });
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          remount();
          remountedRegistry.dispose();
        }),
      );
      expect(yield* Queue.take(inputs)).toEqual(sent);
    }),
  );

  // The server sizes a shared PTY to every attached viewer, so a lingering attach pins its grid.
  it.effect("terminal attach detaches as soon as its last viewer leaves", () =>
    Effect.gen(function* () {
      const harness = yield* makeEnvironmentQueryHarness(Effect.void);
      const attached = yield* Deferred.make<void>();
      const detached = yield* Deferred.make<void>();
      const client = {
        [WS_METHODS.terminalAttach]: () =>
          Stream.fromEffect(Deferred.succeed(attached, undefined)).pipe(
            Stream.drain,
            Stream.concat(Stream.never),
            Stream.ensuring(Deferred.succeed(detached, undefined)),
          ),
      } as unknown as RpcSession.RpcSession["client"];
      yield* SubscriptionRef.set(
        harness.supervisorSession,
        Option.some({ ...QUERY_RPC_SESSION, client }),
      );
      const atoms = createTerminalEnvironmentAtoms(harness.runtime);
      const registry = AtomRegistry.make();
      yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
      const unsubscribe = registry.subscribe(
        atoms.attach({
          environmentId: QUERY_ENVIRONMENT.environmentId,
          input: { threadId: "thread-1", terminalId: "terminal-1", cwd: "/tmp/project" },
        }),
        () => {},
        { immediate: true },
      );
      yield* Deferred.await(attached);

      unsubscribe();
      yield* Deferred.await(detached);
    }),
  );

  it.effect(
    "hides a session replacement, reports the relay backoff, and recovers on reconnect",
    () =>
      Effect.gen(function* () {
        const firstStarted = Latch.makeUnsafe();
        const failFirst = Latch.makeUnsafe();
        const firstSettled = Latch.makeUnsafe();
        const unavailable = new EnvironmentRpcUnavailableError({
          environmentId: QUERY_ENVIRONMENT.environmentId,
          message: "Query environment is not connected.",
        });
        let executions = 0;
        const execute = Effect.suspend(() => {
          executions += 1;
          if (executions > 1) {
            return Effect.succeed("recovered");
          }
          firstStarted.openUnsafe();
          return failFirst.await.pipe(
            Effect.andThen(Effect.fail(unavailable)),
            Effect.ensuring(
              Effect.sync(() => {
                firstSettled.openUnsafe();
              }),
            ),
          );
        });
        const harness = yield* makeEnvironmentQueryHarness(execute);
        const registry = AtomRegistry.make();
        const observed: Array<AsyncResult.AsyncResult<string, unknown>> = [];
        const unsubscribe = registry.subscribe(
          harness.atom,
          (result) => {
            observed.push(result);
          },
          { immediate: true },
        );
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            unsubscribe();
            registry.dispose();
          }),
        );

        yield* firstStarted.await;
        yield* SubscriptionRef.set(harness.supervisorSession, Option.none());
        yield* Effect.yieldNow;
        failFirst.openUnsafe();
        yield* firstSettled.await;
        yield* Effect.yieldNow;

        expect(observed.some(AsyncResult.isFailure)).toBe(false);

        yield* SubscriptionRef.set(
          harness.supervisorState,
          queryConnectionState({ phase: "connecting", stage: "preparing" }),
        );
        yield* Effect.yieldNow;
        const relayFailure = new ConnectionTransientError({
          reason: "transport",
          detail: "Relay session is reconnecting.",
        });
        yield* SubscriptionRef.set(
          harness.supervisorState,
          queryConnectionState({
            phase: "backoff",
            stage: null,
            lastFailure: relayFailure,
            retryAt: 1,
          }),
        );
        yield* Effect.yieldNow;
        // The query has never answered, so it reports why the environment is retrying.
        const backingOff = registry.get(harness.atom);
        expect(backingOff.waiting).toBe(false);
        expect(AsyncResult.isFailure(backingOff) && Cause.squash(backingOff.cause)).toBe(
          relayFailure,
        );

        yield* SubscriptionRef.set(harness.supervisorSession, Option.some(QUERY_RPC_SESSION));
        yield* SubscriptionRef.set(
          harness.supervisorState,
          queryConnectionState({ generation: 2 }),
        );
        yield* Effect.yieldNow;
        expect(
          yield* AtomRegistry.getResult(registry, harness.atom, {
            suspendOnWaiting: true,
          }),
        ).toBe("recovered");
      }),
  );

  it.effect("keeps a query pending when it loses its session before the atom sees the change", () =>
    Effect.gen(function* () {
      const firstStarted = Latch.makeUnsafe();
      const failFirst = Latch.makeUnsafe();
      const firstSettled = Latch.makeUnsafe();
      let executions = 0;
      const execute = Effect.suspend(() => {
        executions += 1;
        if (executions > 1) {
          return Effect.succeed("recovered");
        }
        firstStarted.openUnsafe();
        return failFirst.await.pipe(
          Effect.andThen(
            Effect.fail(
              new EnvironmentRpcUnavailableError({
                environmentId: QUERY_ENVIRONMENT.environmentId,
                message: "Query environment is not connected.",
              }),
            ),
          ),
          Effect.ensuring(
            Effect.sync(() => {
              firstSettled.openUnsafe();
            }),
          ),
        );
      });
      const harness = yield* makeEnvironmentQueryHarness(execute);
      const registry = AtomRegistry.make();
      const observed: Array<AsyncResult.AsyncResult<string, unknown>> = [];
      const unsubscribe = registry.subscribe(
        harness.atom,
        (result) => {
          observed.push(result);
        },
        { immediate: true },
      );
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          unsubscribe();
          registry.dispose();
        }),
      );

      yield* firstStarted.await;
      // No yield before the failure: the request finds its session gone
      // before the atom has processed the session change.
      yield* SubscriptionRef.set(harness.supervisorSession, Option.none());
      failFirst.openUnsafe();
      yield* firstSettled.await;
      yield* Effect.yieldNow;

      expect(observed.some(AsyncResult.isFailure)).toBe(false);

      yield* SubscriptionRef.set(harness.supervisorSession, Option.some(QUERY_RPC_SESSION));
      yield* SubscriptionRef.set(harness.supervisorState, queryConnectionState({ generation: 2 }));
      expect(
        yield* AtomRegistry.getResult(registry, harness.atom, {
          suspendOnWaiting: true,
        }),
      ).toBe("recovered");
      expect(observed.some(AsyncResult.isFailure)).toBe(false);
    }),
  );

  it.effect("fails a query that reports unavailable while its session is still live", () =>
    Effect.gen(function* () {
      const unavailable = new EnvironmentRpcUnavailableError({
        environmentId: QUERY_ENVIRONMENT.environmentId,
        message: "The environment did not respond to the request.",
      });
      const harness = yield* makeEnvironmentQueryHarness(Effect.fail(unavailable));
      const registry = yield* mountEnvironmentQuery(harness.atom);

      const exit = yield* AtomRegistry.getResult(registry, harness.atom, {
        suspendOnWaiting: true,
      }).pipe(Effect.exit);

      expect(exit).toStrictEqual(Exit.fail(unavailable));
    }),
  );

  it.effect.each([
    {
      condition: "after a manual disconnect",
      state: queryConnectionState({
        desired: false,
        phase: "available",
        stage: null,
        attempt: 0,
      }),
      expectedFailure: null,
    },
    {
      condition: "while the environment is offline",
      state: queryConnectionState({
        network: "offline",
        phase: "offline",
        stage: null,
        lastFailure: OFFLINE_QUERY_FAILURE,
      }),
      expectedFailure: OFFLINE_QUERY_FAILURE,
    },
    {
      condition: "when connection recovery is blocked",
      state: queryConnectionState({
        phase: "blocked",
        stage: null,
        lastFailure: BLOCKED_QUERY_FAILURE,
      }),
      expectedFailure: BLOCKED_QUERY_FAILURE,
    },
  ] as const)("settles as unavailable $condition", ({ state, expectedFailure }) =>
    Effect.gen(function* () {
      const harness = yield* makeEnvironmentQueryHarness(Effect.succeed("connected"));
      const registry = yield* mountEnvironmentQuery(harness.atom);

      expect(
        yield* AtomRegistry.getResult(registry, harness.atom, {
          suspendOnWaiting: true,
        }),
      ).toBe("connected");

      yield* SubscriptionRef.set(harness.supervisorState, state);
      yield* Effect.yieldNow;

      const result = registry.get(harness.atom);
      expect(AsyncResult.isFailure(result)).toBe(true);
      expect(result.waiting).toBe(false);
      if (AsyncResult.isFailure(result) && expectedFailure !== null) {
        expect(Cause.squash(result.cause)).toBe(expectedFailure);
      }
    }),
  );

  it.effect.each([
    { phase: "backoff", stage: null, retryAt: 1 },
    { phase: "connecting", stage: "opening", retryAt: null },
  ] as const)(
    "settles a query it never answered while its environment retries ($phase)",
    (retrying) =>
      Effect.gen(function* () {
        const harness = yield* makeEnvironmentQueryHarness(Effect.succeed("connected"), {
          initialState: queryConnectionState({ ...retrying, lastFailure: OFFLINE_QUERY_FAILURE }),
        });
        const registry = yield* mountEnvironmentQuery(harness.atom);
        yield* Effect.yieldNow;

        const result = registry.get(harness.atom);
        expect(result.waiting).toBe(false);
        expect(AsyncResult.isFailure(result) && Cause.squash(result.cause)).toBe(
          OFFLINE_QUERY_FAILURE,
        );

        yield* SubscriptionRef.set(harness.supervisorState, queryConnectionState());
        yield* Effect.yieldNow;
        expect(yield* readEnvironmentQuery(registry, harness.atom)).toBe("connected");
      }),
  );

  it.effect("a refresh started on a new session generation answers from that session", () =>
    Effect.gen(function* () {
      const harness = yield* makeEnvironmentQueryHarness(Effect.succeed("connected"), {
        initialState: queryConnectionState({
          phase: "backoff",
          stage: null,
          lastFailure: OFFLINE_QUERY_FAILURE,
          retryAt: 1,
        }),
      });
      const registry = yield* mountEnvironmentQuery(harness.atom);
      // Callers hold the failure a read got while the environment was retrying.
      const failed = yield* Effect.promise(() =>
        executeAtomQuery(registry, harness.atom, { reportFailure: false }),
      );
      expect(AsyncResult.isFailure(failed)).toBe(true);

      const answered = yield* Deferred.make<AsyncResult.AsyncResult<string, unknown>>();
      const sessionGeneration = environmentSessionGenerationAtom(
        harness.runtime,
        QUERY_ENVIRONMENT.environmentId,
      );
      const unmount = registry.mount(sessionGeneration);
      const unsubscribe = registry.subscribe(sessionGeneration, () => {
        void executeAtomQuery(registry, harness.atom, {
          refresh: true,
          reportFailure: false,
        }).then((result) => Deferred.doneUnsafe(answered, Effect.succeed(result)));
      });
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          unsubscribe();
          unmount();
        }),
      );
      yield* Effect.yieldNow;

      yield* SubscriptionRef.set(
        harness.supervisorSession,
        Option.some({} as RpcSession.RpcSession),
      );
      yield* SubscriptionRef.set(harness.supervisorState, queryConnectionState({ generation: 2 }));
      expect(yield* Deferred.await(answered)).toMatchObject({
        _tag: "Success",
        value: "connected",
      });
    }),
  );

  it.effect("keeps a genuine query failure settled while reconnecting", () =>
    Effect.gen(function* () {
      const expectedFailure = new TestQueryError({ message: "Query failed." });
      const firstStarted = Latch.makeUnsafe();
      const failFirst = Latch.makeUnsafe();
      const refreshStarted = Latch.makeUnsafe();
      const finishRefresh = Latch.makeUnsafe();
      let executions = 0;
      const execute = Effect.suspend(() => {
        executions += 1;
        if (executions === 1) {
          firstStarted.openUnsafe();
          return failFirst.await.pipe(Effect.andThen(Effect.fail(expectedFailure)));
        }
        refreshStarted.openUnsafe();
        return finishRefresh.await.pipe(Effect.as("recovered"));
      });
      const harness = yield* makeEnvironmentQueryHarness(execute);
      const registry = yield* mountEnvironmentQuery(harness.atom);

      yield* firstStarted.await;
      failFirst.openUnsafe();
      const initial = yield* AtomRegistry.getResult(registry, harness.atom, {
        suspendOnWaiting: true,
      }).pipe(Effect.exit);
      expect(Exit.isFailure(initial)).toBe(true);
      if (Exit.isFailure(initial)) {
        expect(Cause.squash(initial.cause)).toBe(expectedFailure);
      }

      yield* SubscriptionRef.set(
        harness.supervisorState,
        queryConnectionState({ phase: "connecting", stage: "opening" }),
      );
      yield* Effect.yieldNow;

      const refreshing = registry.get(harness.atom);
      expect(AsyncResult.isFailure(refreshing)).toBe(true);
      expect(refreshing.waiting).toBe(true);
      if (AsyncResult.isFailure(refreshing)) {
        expect(Cause.squash(refreshing.cause)).toBe(expectedFailure);
      }

      yield* SubscriptionRef.set(harness.supervisorState, queryConnectionState({ generation: 2 }));
      yield* refreshStarted.await;
      finishRefresh.openUnsafe();
      expect(
        yield* AtomRegistry.getResult(registry, harness.atom, {
          suspendOnWaiting: true,
        }),
      ).toBe("recovered");
    }),
  );

  it.effect("retains the last successful value while reconnecting", () =>
    Effect.gen(function* () {
      const refreshStarted = Latch.makeUnsafe();
      const finishRefresh = Latch.makeUnsafe();
      let executions = 0;
      const execute = Effect.suspend(() => {
        executions += 1;
        if (executions === 1) {
          return Effect.succeed("cached");
        }
        refreshStarted.openUnsafe();
        return finishRefresh.await.pipe(Effect.as("updated"));
      });
      const harness = yield* makeEnvironmentQueryHarness(execute);
      const registry = yield* mountEnvironmentQuery(harness.atom);

      expect(
        yield* AtomRegistry.getResult(registry, harness.atom, {
          suspendOnWaiting: true,
        }),
      ).toBe("cached");

      yield* SubscriptionRef.set(
        harness.supervisorState,
        queryConnectionState({ phase: "connecting", stage: "opening" }),
      );
      yield* Effect.yieldNow;
      expect(registry.get(harness.atom)).toMatchObject({
        _tag: "Success",
        value: "cached",
        waiting: true,
      });

      yield* SubscriptionRef.set(
        harness.supervisorState,
        queryConnectionState({
          phase: "backoff",
          stage: null,
          lastFailure: new ConnectionTransientError({
            reason: "transport",
            detail: "Retrying.",
          }),
          retryAt: 1,
        }),
      );
      yield* Effect.yieldNow;
      expect(registry.get(harness.atom)).toMatchObject({
        _tag: "Success",
        value: "cached",
        waiting: true,
      });

      yield* SubscriptionRef.set(harness.supervisorState, queryConnectionState({ generation: 2 }));
      yield* refreshStarted.await;
      expect(registry.get(harness.atom)).toMatchObject({
        _tag: "Success",
        value: "cached",
        waiting: true,
      });

      finishRefresh.openUnsafe();
      expect(
        yield* AtomRegistry.getResult(registry, harness.atom, {
          suspendOnWaiting: true,
        }),
      ).toBe("updated");
    }),
  );

  it.effect("filesystem browse lists the directory afresh when a picker reopens it", () =>
    Effect.gen(function* () {
      const harness = yield* makeEnvironmentQueryHarness(Effect.void);
      const entry = (name: string): FilesystemBrowseEntry => ({
        name,
        fullPath: `/tmp/t3-11476-repro/${name}`,
      });
      let onDisk = [entry("existing")];
      const client = {
        [WS_METHODS.filesystemBrowse]: () =>
          Effect.sync(() => ({ parentPath: "/tmp/t3-11476-repro/", entries: onDisk })),
      } as unknown as RpcSession.RpcSession["client"];
      yield* SubscriptionRef.set(
        harness.supervisorSession,
        Option.some({ ...QUERY_RPC_SESSION, client }),
      );
      const atom = createFilesystemEnvironmentAtoms(harness.runtime).browse({
        environmentId: QUERY_ENVIRONMENT.environmentId,
        input: { partialPath: "/tmp/t3-11476-repro/" },
      });
      const registry = AtomRegistry.make();
      yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
      // Stale-while-revalidate refreshes from a task on the registry scheduler;
      // queue behind it so the read sees the revalidation instead of racing it.
      const afterScheduledTasks = Effect.callback<void>((resume) => {
        registry.schedulerAsync.makeDispatcher().scheduleTask(() => resume(Effect.void), 0);
      });
      const listNames = afterScheduledTasks.pipe(
        Effect.andThen(readEnvironmentQuery(registry, atom)),
        Effect.map((result) => result.entries.map((browseEntry) => browseEntry.name)),
      );

      const closePicker = registry.mount(atom);
      expect(yield* listNames).toEqual(["existing"]);
      closePicker();
      // A closed picker stays closed past the registry's scheduled node
      // removal; a remount within the same tick keeps the live node.
      yield* afterScheduledTasks;

      onDisk = [entry("created-externally"), entry("existing")];
      registry.mount(atom);
      expect(yield* listNames).toEqual(["created-externally", "existing"]);
    }),
  );

  it.effect("refreshes on its trigger while read, and once on its next read when idle", () =>
    Effect.gen(function* () {
      let executions = 0;
      const trigger = Atom.make(0).pipe(Atom.keepAlive);
      const harness = yield* makeEnvironmentQueryHarness(
        Effect.sync(() => (executions += 1)),
        { refreshTrigger: trigger },
      );
      const registry = AtomRegistry.make();
      yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
      const read = readEnvironmentQuery(registry, harness.atom);

      const unmount = registry.mount(harness.atom);
      expect(yield* read).toBe(1);
      registry.set(trigger, 1);
      expect(yield* read).toBe(2);

      unmount();
      registry.set(trigger, 2);
      registry.set(trigger, 3);
      expect(executions).toBe(2);

      expect(yield* read).toBe(3);
    }),
  );

  it.effect("refetches a stale query on remount while another view keeps the cache live", () =>
    Effect.gen(function* () {
      let now = 0;
      using _now = vi.spyOn(Date, "now").mockImplementation(() => now);
      let contents = "before edit";
      let fetches = 0;
      const harness = yield* makeEnvironmentQueryHarness(
        Effect.sync(() => {
          fetches += 1;
          return contents;
        }),
      );
      const registry = AtomRegistry.make();
      yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
      const sidebar = harness.family(
        { environmentId: QUERY_ENVIRONMENT.environmentId, input: undefined },
        "sidebar",
      );
      registry.mount(sidebar);
      const read = readEnvironmentQuery(registry, harness.atom);
      const remount = Effect.gen(function* () {
        const unmount = registry.mount(harness.atom);
        yield* Effect.yieldNow;
        const value = yield* read;
        unmount();
        yield* Effect.yieldNow;
        return value;
      });

      expect(yield* remount).toBe("before edit");
      contents = "after edit";

      // Inside the harness's 60s stale time: the cached value stands.
      now = 30_000;
      expect(yield* remount).toBe("before edit");
      expect(fetches).toBe(1);

      // Past the stale time, well inside the default 5 minute idle TTL.
      now = 61_000;
      expect(yield* remount).toBe("after edit");
      expect(yield* readEnvironmentQuery(registry, sidebar)).toBe("after edit");
      expect(fetches).toBe(2);
    }),
  );

  it.effect("keeps its cache when collected while unmounted, inside its stale time", () =>
    Effect.gen(function* () {
      NodeV8.setFlagsFromString("--expose-gc");
      const gc = NodeVM.runInNewContext("gc") as () => void;
      using _now = vi.spyOn(Date, "now").mockReturnValue(0);
      let fetches = 0;
      const harness = yield* makeEnvironmentQueryHarness(
        Effect.sync(() => {
          fetches += 1;
          return fetches;
        }),
      );
      const registry = AtomRegistry.make();
      yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
      // `Atom.family` holds members weakly, so the test must hold none: another environment
      // than `harness.atom`'s, which the harness holds.
      const environmentId = EnvironmentId.make("unheld-environment");
      const query = () => harness.family({ environmentId, input: undefined });
      const first = new WeakRef(query());
      const remount = Effect.gen(function* () {
        const unmount = registry.mount(query());
        yield* Effect.yieldNow;
        const value = yield* readEnvironmentQuery(registry, query());
        unmount();
        return value;
      });
      // A WeakRef target survives until the current job ends, so collect after it.
      const collect = Effect.yieldNow.pipe(Effect.andThen(Effect.sync(gc)));

      expect(yield* remount).toBe(1);
      yield* collect;
      expect(yield* remount).toBe(1);
      yield* collect;
      expect(first.deref()).toBe(query());
      expect(fetches).toBe(1);
    }),
  );

  it.effect.each([true, false])("loads thread link metadata with server support %s", (supported) =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("project");
      const tag = supported
        ? ORCHESTRATION_V2_WS_METHODS.getThreadLinkMetadata
        : ORCHESTRATION_V2_WS_METHODS.getThreadTitles;
      const harness = yield* makeEnvironmentQueryHarness(Effect.void, {
        rpcSession: {
          initialConfig: Effect.succeed({ threadLinkMetadata: supported }),
          client: {
            [tag]: () =>
              Effect.succeed(supported ? { fork: { title: "Fork", projectId } } : { fork: "Fork" }),
          },
        } as unknown as RpcSession.RpcSession,
      });
      const runtime = harness.runtime as unknown as Atom.AtomRuntime<
        EnvironmentRegistry.EnvironmentRegistry | HttpClient.HttpClient
      >;
      const atom = createOrchestrationEnvironmentAtoms(runtime).threadLinkMetadata({
        environmentId: QUERY_ENVIRONMENT.environmentId,
        input: { threadIds: [ThreadId.make("fork")] },
      });
      const registry = yield* mountEnvironmentQuery(atom);
      expect(yield* readEnvironmentQuery(registry, atom)).toEqual({
        fork: { title: "Fork", projectId: supported ? projectId : null },
      });
    }),
  );

  it.effect("re-checks thread titles when one of their threads leaves the shell", () =>
    Effect.gen(function* () {
      const requests = yield* Queue.unbounded<Deferred.Deferred<Record<string, string>>>();
      const harness = yield* makeEnvironmentQueryHarness(Effect.void, {
        rpcSession: {
          client: {
            [ORCHESTRATION_V2_WS_METHODS.getThreadTitles]: () =>
              Effect.gen(function* () {
                const answer = yield* Deferred.make<Record<string, string>>();
                yield* Queue.offer(requests, answer);
                return yield* Deferred.await(answer);
              }),
          },
        } as unknown as RpcSession.RpcSession,
      });
      const shellState = Atom.make<Pick<EnvironmentShellState, "removedAt">>({
        removedAt: new Map(),
      }).pipe(Atom.keepAlive);
      const removed = (entries: ReadonlyArray<readonly [string, number]>) => ({
        removedAt: new Map(entries.map(([id, sequence]) => [ThreadId.make(id), sequence])),
      });
      // Thread titles never use the HTTP client.
      const runtime = harness.runtime as unknown as Atom.AtomRuntime<
        EnvironmentRegistry.EnvironmentRegistry | HttpClient.HttpClient
      >;
      const atom = createOrchestrationEnvironmentAtoms(runtime, {
        shellState: () => shellState,
      }).threadTitles({
        environmentId: QUERY_ENVIRONMENT.environmentId,
        input: { threadIds: [ThreadId.make("fork")] },
      });
      const registry = yield* mountEnvironmentQuery(atom);
      const settled: Array<Record<string, string>> = [];
      const unsubscribe = registry.subscribe(atom, (result) => {
        if (AsyncResult.isSuccess(result) && !result.waiting) settled.push(result.value);
      });
      yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));

      yield* Deferred.succeed(yield* Queue.take(requests), { fork: "Fork" });
      expect(yield* readEnvironmentQuery(registry, atom)).toEqual({ fork: "Fork" });

      registry.set(shellState, removed([["other", 5]]));
      expect(registry.get(atom).waiting).toBe(false);

      // Archiving and then deleting the fork both remove it from the shell.
      registry.set(shellState, removed([["fork", 6]]));
      const beforeDelete = yield* Queue.take(requests);
      registry.set(shellState, removed([["fork", 7]]));
      const afterDelete = yield* Queue.take(requests);
      yield* Deferred.succeed(beforeDelete, { fork: "Fork" });
      yield* Deferred.succeed(afterDelete, {});
      expect(yield* readEnvironmentQuery(registry, atom)).toEqual({});
      expect(settled).toEqual([{ fork: "Fork" }, {}]);
    }),
  );

  it.effect("re-reads an open archive when a thread leaves the shell", () =>
    Effect.gen(function* () {
      const requests =
        yield* Queue.unbounded<Deferred.Deferred<OrchestrationV2ArchivedShellSnapshot>>();
      const harness = yield* makeEnvironmentQueryHarness(Effect.void, {
        rpcSession: {
          client: {
            [ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot]: () =>
              Effect.gen(function* () {
                const answer = yield* Deferred.make<OrchestrationV2ArchivedShellSnapshot>();
                yield* Queue.offer(requests, answer);
                return yield* Deferred.await(answer);
              }),
          },
        } as unknown as RpcSession.RpcSession,
      });
      const shellState = Atom.make<Pick<EnvironmentShellState, "removedAt">>({
        removedAt: new Map(),
      }).pipe(Atom.keepAlive);
      const runtime = harness.runtime as unknown as Atom.AtomRuntime<
        EnvironmentRegistry.EnvironmentRegistry | HttpClient.HttpClient
      >;
      const atom = createOrchestrationEnvironmentAtoms(runtime, {
        shellState: () => shellState,
      }).archivedShellSnapshot({ environmentId: QUERY_ENVIRONMENT.environmentId, input: {} });
      const page = (threads: OrchestrationV2ArchivedShellSnapshot["threads"]) => ({
        schemaVersion: 1,
        snapshotSequence: 1,
        projects: [v2Project],
        threads,
      });
      const registry = yield* mountEnvironmentQuery(atom);
      const archivedIds = Effect.map(readEnvironmentQuery(registry, atom), (snapshot) =>
        snapshot.threads.map((thread) => thread.id),
      );
      yield* Deferred.succeed(yield* Queue.take(requests), page([]));
      expect(yield* archivedIds).toEqual([]);

      // Another client archives the thread, then deletes it from the archive.
      registry.set(shellState, { removedAt: new Map([[v2ThreadId, 2]]) });
      expect(registry.get(atom).waiting).toBe(true);
      yield* Deferred.succeed(
        yield* Queue.take(requests),
        page([{ ...v2ThreadShell, archivedAt: v2Now }]),
      );
      expect(yield* archivedIds).toEqual([v2ThreadId]);
      registry.set(shellState, { removedAt: new Map([[v2ThreadId, 3]]) });
      yield* Deferred.succeed(yield* Queue.take(requests), page([]));
      expect(yield* archivedIds).toEqual([]);
    }),
  );
});

describe("executeAtomQuery", () => {
  it("keeps concurrent query results correlated to their atoms", async () => {
    const firstLatch = Latch.makeUnsafe();
    const secondLatch = Latch.makeUnsafe();
    const firstAtom = Atom.make(firstLatch.await.pipe(Effect.as("first")));
    const secondAtom = Atom.make(secondLatch.await.pipe(Effect.as("second")));
    const registry = AtomRegistry.make();

    const firstResult = executeAtomQuery(registry, firstAtom);
    const secondResult = executeAtomQuery(registry, secondAtom);

    secondLatch.openUnsafe();
    firstLatch.openUnsafe();

    const [first, second] = await Promise.all([firstResult, secondResult]);
    expect(first._tag).toBe("Success");
    expect(second._tag).toBe("Success");
    if (first._tag === "Success" && second._tag === "Success") {
      expect(first.value).toBe("first");
      expect(second.value).toBe("second");
    }

    registry.dispose();
  });

  it("settles when its caller aborts a waiting query", async () => {
    const registry = AtomRegistry.make();
    const controller = new AbortController();
    const resultPromise = executeAtomQuery(registry, Atom.make(Effect.never), {
      reportDefect: false,
      signal: controller.signal,
    });

    controller.abort();

    const result = await resultPromise;
    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") {
      expect(Cause.hasInterruptsOnly(result.cause)).toBe(true);
    }
    registry.dispose();
  });
});

describe("runtime command runner", () => {
  const start = <A, E>(effect: Effect.Effect<A, E>) =>
    Effect.forkChild(Effect.exit(effect), { startImmediately: true });

  it.effect("fails the run with a defect when its lane key throws", () =>
    Effect.gen(function* () {
      const defect = new Error("invalid command key");
      const command = createRuntimeCommand(Atom.runtime(Layer.empty), {
        label: "test.invalid-key",
        concurrency: {
          mode: "serial",
          key: () => {
            throw defect;
          },
        },
        execute: () => Effect.void,
      });
      const registry = AtomRegistry.make();

      const exit = yield* Effect.exit(command.run(registry, undefined));
      expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toBe(defect);
      registry.dispose();
    }),
  );

  it.effect("stops a command when its caller is interrupted", () =>
    Effect.gen(function* () {
      const started = Latch.makeUnsafe();
      let stopped = false;
      const command = createRuntimeCommand(Atom.runtime(Layer.empty), {
        label: "test.interrupt",
        execute: () =>
          Effect.sync(() => started.openUnsafe()).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() =>
              Effect.sync(() => {
                stopped = true;
              }),
            ),
          ),
      });
      const registry = AtomRegistry.make();

      const run = yield* start(command.run(registry, undefined));
      yield* started.await;
      yield* Fiber.interrupt(run);

      expect(stopped).toBe(true);
      registry.dispose();
    }),
  );

  it.effect("serializes a lane, and skips a queued command its caller stopped waiting for", () =>
    Effect.gen(function* () {
      const firstStarted = Latch.makeUnsafe();
      const firstLatch = Latch.makeUnsafe();
      const events: string[] = [];
      const runtime = Atom.runtime(Layer.empty);
      const scheduler = createAtomCommandScheduler();
      const concurrency = { mode: "serial" as const, key: () => "shared" };
      const firstCommand = createRuntimeCommand(runtime, {
        label: "test.first",
        scheduler,
        concurrency,
        execute: () =>
          Effect.sync(() => {
            events.push("first:start");
            firstStarted.openUnsafe();
          }).pipe(
            Effect.andThen(firstLatch.await),
            Effect.tap(() => Effect.sync(() => events.push("first:end"))),
          ),
      });
      const queuedCommand = createRuntimeCommand(runtime, {
        label: "test.queued",
        scheduler,
        concurrency,
        execute: (name: string) => Effect.sync(() => events.push(`${name}:start`)),
      });
      const registry = AtomRegistry.make();

      const first = yield* start(firstCommand.run(registry, undefined));
      yield* firstStarted.await;
      const abandoned = yield* start(queuedCommand.run(registry, "abandoned"));
      const third = yield* start(queuedCommand.run(registry, "third"));
      yield* Fiber.interrupt(abandoned);
      expect(events).toEqual(["first:start"]);

      firstLatch.openUnsafe();
      yield* Fiber.join(first);
      yield* Fiber.join(third);
      expect(events).toEqual(["first:start", "first:end", "third:start"]);
      registry.dispose();
    }),
  );

  it.effect("releases a shared scheduler lane before the outer command finishes", () =>
    Effect.gen(function* () {
      const handoffStarted = Latch.makeUnsafe();
      const handoffComplete = Latch.makeUnsafe();
      const resumeComplete = Latch.makeUnsafe();
      const runtime = Atom.runtime(Layer.empty);
      const scheduler = createAtomCommandScheduler();
      const concurrency = { mode: "serial" as const, key: () => "shared" };
      const updateCommand = createRuntimeCommand(runtime, {
        label: "test.update",
        execute: (_input: void, registry) =>
          scheduler
            .schedule(
              registry,
              concurrency,
              undefined,
              Effect.sync(() => handoffStarted.openUnsafe()).pipe(
                Effect.andThen(handoffComplete.await),
              ),
            )
            .pipe(Effect.andThen(resumeComplete.await)),
      });
      const configCommand = createRuntimeCommand(runtime, {
        label: "test.config",
        scheduler,
        concurrency,
        execute: () => Effect.succeed("configured"),
      });
      const registry = AtomRegistry.make();

      const update = yield* start(updateCommand.run(registry, undefined));
      yield* handoffStarted.await;
      const config = yield* start(configCommand.run(registry, undefined));
      handoffComplete.openUnsafe();

      expect(yield* Fiber.join(config)).toEqual(Exit.succeed("configured"));
      resumeComplete.openUnsafe();
      expect(Exit.isSuccess(yield* Fiber.join(update))).toBe(true);
      registry.dispose();
    }),
  );

  it.effect("keeps an outer reconnect observer alive after a scheduled handoff returns", () =>
    Effect.gen(function* () {
      const commitStarting = yield* Deferred.make<void>();
      const observerArmed = yield* Deferred.make<void>();
      const reconnected = yield* Deferred.make<void>();
      const states = yield* Queue.unbounded<{ readonly phase: string }>();
      yield* Queue.offer(states, { phase: "connected" });
      const scheduler = createAtomCommandScheduler();
      const concurrency = { mode: "serial" as const, key: () => "shared" };
      const command = createRuntimeCommand(Atom.runtime(Layer.empty), {
        label: "test.desktop-update-handoff",
        execute: (_input: void, registry) =>
          Effect.gen(function* () {
            yield* Deferred.await(commitStarting).pipe(
              Effect.andThen(
                Stream.fromQueue(states).pipe(
                  Stream.tap(() => Deferred.succeed(observerArmed, undefined)),
                  Stream.dropWhile((state) => state.phase === "connected"),
                  Stream.filter((state) => state.phase === "connected"),
                  Stream.runHead,
                ),
              ),
              Effect.andThen(Deferred.succeed(reconnected, undefined)),
              Effect.forkChild,
            );
            yield* scheduler.schedule(
              registry,
              concurrency,
              undefined,
              Deferred.succeed(commitStarting, undefined).pipe(
                Effect.andThen(Deferred.await(observerArmed)),
              ),
            );
            yield* Queue.offer(states, { phase: "backoff" });
            yield* Queue.offer(states, { phase: "connected" });
            yield* Deferred.await(reconnected);
          }),
      });
      const registry = AtomRegistry.make();

      yield* command.run(registry, undefined);
      registry.dispose();
    }),
  );

  it.effect("shares a single-flight run, which stops once its last caller stops waiting", () =>
    Effect.gen(function* () {
      const started = Latch.makeUnsafe();
      let executions = 0;
      let stopped = false;
      const command = createRuntimeCommand(Atom.runtime(Layer.empty), {
        label: "test.single-flight",
        concurrency: { mode: "singleFlight", key: (key: string) => key },
        execute: () =>
          Effect.sync(() => {
            executions++;
            started.openUnsafe();
          }).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() =>
              Effect.sync(() => {
                stopped = true;
              }),
            ),
          ),
      });
      const registry = AtomRegistry.make();

      const first = yield* start(command.run(registry, "same"));
      const second = yield* start(command.run(registry, "same"));
      yield* started.await;
      yield* Fiber.interrupt(first);
      expect({ executions, stopped }).toEqual({ executions: 1, stopped: false });

      yield* Fiber.interrupt(second);
      expect(stopped).toBe(true);
      registry.dispose();
    }),
  );

  it.effect("gives every single-flight caller the shared result", () =>
    Effect.gen(function* () {
      const latch = Latch.makeUnsafe();
      let executions = 0;
      const command = createRuntimeCommand(Atom.runtime(Layer.empty), {
        label: "test.single-flight",
        concurrency: { mode: "singleFlight", key: (key: string) => key },
        execute: () =>
          Effect.sync(() => executions++).pipe(Effect.andThen(latch.await), Effect.as("done")),
      });
      const registry = AtomRegistry.make();

      const first = yield* start(command.run(registry, "same"));
      const second = yield* start(command.run(registry, "same"));
      latch.openUnsafe();

      expect(yield* Fiber.join(first)).toEqual(Exit.succeed("done"));
      expect(yield* Fiber.join(second)).toEqual(Exit.succeed("done"));
      expect(executions).toBe(1);
      registry.dispose();
    }),
  );

  it.effect("coalesces queued latest-value commands, and drops one nobody waits for", () =>
    Effect.gen(function* () {
      const firstStarted = Latch.makeUnsafe();
      const firstLatch = Latch.makeUnsafe();
      const executed: number[] = [];
      const command = createRuntimeCommand(Atom.runtime(Layer.empty), {
        label: "test.latest",
        concurrency: { mode: "latest", key: () => "shared" },
        execute: (value: number) =>
          Effect.sync(() => {
            executed.push(value);
            firstStarted.openUnsafe();
          }).pipe(Effect.andThen(value === 1 ? firstLatch.await : Effect.void), Effect.as(value)),
      });
      const registry = AtomRegistry.make();

      const first = yield* start(command.run(registry, 1));
      yield* firstStarted.await;
      const second = yield* start(command.run(registry, 2));
      const third = yield* start(command.run(registry, 3));
      firstLatch.openUnsafe();

      expect(yield* Fiber.join(first)).toEqual(Exit.succeed(1));
      expect(yield* Fiber.join(second)).toEqual(Exit.succeed(3));
      expect(yield* Fiber.join(third)).toEqual(Exit.succeed(3));
      expect(executed).toEqual([1, 3]);

      firstLatch.closeUnsafe();
      const running = yield* start(command.run(registry, 1));
      const abandoned = yield* start(command.run(registry, 4));
      yield* Fiber.interrupt(abandoned);
      firstLatch.openUnsafe();
      yield* Fiber.join(running);
      expect(executed).toEqual([1, 3, 1]);
      registry.dispose();
    }),
  );
});

describe("persisted environment queries", () => {
  it.effect("keeps an in-memory cached page pending until revalidation settles", () =>
    Effect.gen(function* () {
      const refreshStarted = Latch.makeUnsafe();
      const finishRefresh = Latch.makeUnsafe();
      let executions = 0;
      const harness = yield* makeEnvironmentQueryHarness(
        Effect.suspend(() => {
          if (++executions === 1) return Effect.succeed("cached");
          refreshStarted.openUnsafe();
          return finishRefresh.await.pipe(Effect.as("fresh"));
        }),
        { persistence: { load: () => Effect.succeedNone, save: () => Effect.void } },
      );
      const registry = yield* mountEnvironmentQuery(harness.atom);
      expect(yield* readEnvironmentQuery(registry, harness.atom)).toBe("cached");
      registry.refresh(harness.atom);
      yield* refreshStarted.await;
      expect(registry.get(harness.atom)).toMatchObject({
        _tag: "Success",
        value: "cached",
        waiting: true,
      });
      finishRefresh.openUnsafe();
      expect(yield* readEnvironmentQuery(registry, harness.atom)).toBe("fresh");
    }),
  );

  it.effect(
    "restores cached data in a new registry while offline, then refreshes on reconnect",
    () =>
      Effect.gen(function* () {
        let saved = Option.none<string>();
        const saves = yield* Queue.unbounded<string>();
        const persistence: QueryPersistence<string> = {
          load: () => Effect.sync(() => saved),
          save: (_environmentId, _key, value) =>
            Effect.sync(() => {
              saved = Option.some(value);
            }).pipe(Effect.andThen(Queue.offer(saves, value))),
        };
        const first = yield* makeEnvironmentQueryHarness(Effect.succeed("first"), {
          persistence,
        });
        const firstRegistry = yield* mountEnvironmentQuery(first.atom);
        expect(yield* readEnvironmentQuery(firstRegistry, first.atom)).toBe("first");
        expect(yield* Queue.take(saves)).toBe("first");

        const restarted = yield* makeEnvironmentQueryHarness(Effect.succeed("updated"), {
          persistence,
          initialState: queryConnectionState({ phase: "offline", network: "offline" }),
        });
        const registry = yield* mountEnvironmentQuery(restarted.atom);
        expect(yield* readEnvironmentQuery(registry, restarted.atom)).toBe("first");
        yield* SubscriptionRef.set(restarted.supervisorState, queryConnectionState());
        yield* Effect.yieldNow;
        expect(yield* readEnvironmentQuery(registry, restarted.atom)).toBe("updated");
        expect(yield* Queue.take(saves)).toBe("updated");
      }),
  );

  it.effect("answers readers while its save is pending, and ends the save with the query", () =>
    Effect.gen(function* () {
      const saveEnded = Latch.makeUnsafe();
      const harness = yield* makeEnvironmentQueryHarness(Effect.succeed("fresh"), {
        persistence: {
          load: () => Effect.succeedNone,
          // The registry's scheduler stops on dispose, so signal synchronously.
          save: () =>
            Effect.never.pipe(Effect.onInterrupt(() => Effect.sync(() => saveEnded.openUnsafe()))),
        },
      });
      yield* Effect.scoped(
        Effect.gen(function* () {
          const registry = yield* mountEnvironmentQuery(harness.atom);
          expect(yield* readEnvironmentQuery(registry, harness.atom)).toBe("fresh");
        }),
      );
      yield* saveEnded.await;
    }),
  );

  it.effect("hands each server answer to onAnswer before readers see it", () =>
    Effect.gen(function* () {
      const answers: Array<readonly [string, string | null]> = [];
      let served = 0;
      const recorded = Atom.make<string | null>(null).pipe(Atom.keepAlive);
      const harness = yield* makeEnvironmentQueryHarness(
        Effect.sync(() => `answer-${++served}`),
        {
          onAnswer: (_target, value, registry) =>
            Effect.sync(() => {
              answers.push([value, registry.get(recorded)]);
              registry.set(recorded, value);
            }),
        },
      );
      const registry = yield* mountEnvironmentQuery(harness.atom);
      expect(yield* readEnvironmentQuery(registry, harness.atom)).toBe("answer-1");
      expect(registry.get(recorded)).toBe("answer-1");
      registry.refresh(harness.atom);
      expect(yield* readEnvironmentQuery(registry, harness.atom)).toBe("answer-2");
      expect(answers).toEqual([
        ["answer-1", null],
        ["answer-2", "answer-1"],
      ]);
    }),
  );

  it.effect("does not hand a value restored from persistence to onAnswer", () =>
    Effect.gen(function* () {
      const answers: Array<string> = [];
      const harness = yield* makeEnvironmentQueryHarness(Effect.succeed("server"), {
        persistence: { load: () => Effect.succeedSome("cached"), save: () => Effect.void },
        initialState: queryConnectionState({ phase: "offline", network: "offline" }),
        onAnswer: (_target, value) => Effect.sync(() => answers.push(value)),
      });
      const registry = yield* mountEnvironmentQuery(harness.atom);
      expect(yield* readEnvironmentQuery(registry, harness.atom)).toBe("cached");
      expect(answers).toEqual([]);
      yield* SubscriptionRef.set(harness.supervisorState, queryConnectionState());
      yield* Effect.yieldNow;
      expect(yield* readEnvironmentQuery(registry, harness.atom)).toBe("server");
      expect(answers).toEqual(["server"]);
    }),
  );

  it.effect("keeps cached content available when revalidation fails", () =>
    Effect.gen(function* () {
      const harness = yield* makeEnvironmentQueryHarness(
        Effect.fail(new TestQueryError({ message: "failed" })),
        {
          persistence: { load: () => Effect.succeedSome("cached"), save: () => Effect.void },
        },
      );
      const registry = yield* mountEnvironmentQuery(harness.atom);
      yield* Effect.result(readEnvironmentQuery(registry, harness.atom));
      expect(AsyncResult.getOrElse(registry.get(harness.atom), () => null)).toBe("cached");
    }),
  );
});
