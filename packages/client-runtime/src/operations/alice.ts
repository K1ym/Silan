import { CommandId, WS_METHODS, type EnvironmentId, type ServerConfig } from "@t3tools/contracts";
import {
  AliceConversationId,
  AliceMessageContent,
  AliceObjectRef,
  type AliceRevision,
  type AliceMemoryId,
  type AliceMessageId,
  type AliceRunId,
} from "@t3tools/contracts/alice/domain";
import {
  ALICE_OWNER_CLIENT_SCOPES,
  type AliceCreateConversationResult,
  type AliceListConversationsInput,
  type AliceListMessagesInput,
  type AliceRunRequest,
} from "@t3tools/contracts/alice/protocol";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import type { EnvironmentConnectionPhase } from "../connection/presentation.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  currentSession,
  EnvironmentRpcUnavailableError,
  requestInSession,
  subscribeDynamic,
  type EnvironmentRpcInput,
  type AliceUnaryRpcTag,
} from "../rpc/client.ts";
import {
  aliceModelConfigured,
  aliceRunForStop,
  applyAliceEvent,
  applyAliceRunEvent,
  emptyAliceRuns,
  mergeAliceRunsPage,
  applyAliceMutation,
  beginAliceDetail,
  emptyAliceState,
  isAliceAccessDenied,
  mergeAliceConversationPage,
  mergeAliceDetail,
  mergeAliceMessagePage,
  resolveAliceReadiness,
  type AlicePendingMessage,
  type AliceState,
} from "../state/alice.ts";
import {
  createEnvironmentCommand,
  createEnvironmentRpcCommand,
  followStreamInEnvironment,
  runInEnvironment,
  withEnvironmentRpcPermissions,
} from "../state/runtime.ts";
import { createEnvironmentSessionAtoms, sessionDeniesScope } from "../state/session.ts";
import { createAliceNotesOperations } from "./aliceNotes.ts";

const hasCapability = (config: ServerConfig) => config.aliceConversations === true;

const requestAlice = Effect.fn("AliceClient.request")(function* <T extends AliceUnaryRpcTag>(
  environmentId: EnvironmentId,
  tag: T,
  input: EnvironmentRpcInput<T>,
) {
  const session = yield* currentSession();
  const capable = yield* session.initialConfig.pipe(
    Effect.map(hasCapability),
    Effect.orElseSucceed(() => false),
  );
  if (!capable) {
    return yield* new EnvironmentRpcUnavailableError({
      environmentId,
      message: "Silan is unavailable on this connection.",
    });
  }
  return yield* requestInSession(session, tag, input);
});

const isMessageContent = Schema.is(AliceMessageContent);
const isObjectRef = Schema.is(AliceObjectRef);

export function makeAlicePendingMessage(input: {
  readonly conversation: {
    readonly id: AliceConversationId;
    readonly revision: AliceRevision;
  } | null;
  readonly text: string;
  readonly surface: "web" | "desktop" | "mobile";
  readonly commandId: string;
  readonly runRequest?: AliceRunRequest;
  readonly noteReference?: AliceObjectRef;
}): AlicePendingMessage | null {
  if (!isMessageContent(input.text)) return null;
  const commandId = CommandId.make(input.commandId);
  const message = {
    content: input.text,
    clientMetadata: { surface: input.surface },
    ...(input.runRequest ? { runRequest: input.runRequest } : {}),
    ...(isObjectRef(input.noteReference) ? { noteReference: input.noteReference } : {}),
  };
  const title = Array.from(input.text.trim().split(/[\r\n]/u, 1)[0] ?? "")
    .slice(0, 64)
    .join("")
    .trimEnd();
  return input.conversation === null
    ? {
        _tag: "Create",
        input: {
          commandId,
          conversationId: AliceConversationId.make(input.commandId),
          title,
          initialMessage: message,
        },
      }
    : {
        _tag: "Append",
        input: {
          commandId,
          conversationId: input.conversation.id,
          expectedRevision: input.conversation.revision,
          ...message,
        },
      };
}

export function createAliceOperations<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
  options: {
    readonly configAtom: (id: EnvironmentId) => Atom.Atom<ServerConfig | null>;
    readonly phaseAtom: (id: EnvironmentId) => Atom.Atom<EnvironmentConnectionPhase | undefined>;
  },
) {
  const notes = createAliceNotesOperations(runtime);
  const stateAtom = Atom.family((_: EnvironmentId) =>
    Atom.make(emptyAliceState).pipe(Atom.setIdleTTL(5 * 60_000)),
  );
  const generationAtom = Atom.family((id: EnvironmentId) =>
    Atom.map(stateAtom(id), (state) => state.generation),
  );
  // Keep every multi-argument lookup on a flat string-keyed Atom.family so V8 GC
  // cannot collect intermediate WeakRef closures while leaf atoms stay mounted.
  const conversationKey = (id: EnvironmentId, conversationId: AliceConversationId) =>
    JSON.stringify([id, conversationId]);
  const scopedItemKey = (id: EnvironmentId, conversationId: AliceConversationId, itemId: string) =>
    JSON.stringify([id, conversationId, itemId]);

  const conversationTitleFamily = Atom.family((key: string) => {
    const [id, conversationId] = JSON.parse(key) as [EnvironmentId, AliceConversationId];
    return Atom.map(
      stateAtom(id),
      (state) => state.details.get(conversationId)?.conversation?.title ?? null,
    );
  });
  const conversationTitle = (id: EnvironmentId, conversationId: AliceConversationId) =>
    conversationTitleFamily(conversationKey(id, conversationId));

  const runsForFamily = Atom.family((_key: string) =>
    Atom.make(emptyAliceRuns).pipe(Atom.setIdleTTL(5 * 60_000)),
  );
  const runsFor = (id: EnvironmentId) => (conversationId: AliceConversationId) =>
    runsForFamily(conversationKey(id, conversationId));

  const runGenerationFamily = Atom.family((key: string) =>
    Atom.map(runsForFamily(key), (state) => state.generation),
  );
  const runGeneration = (id: EnvironmentId) => (conversationId: AliceConversationId) =>
    runGenerationFamily(conversationKey(id, conversationId));

  const runBaselineFamily = Atom.family((key: string) =>
    Atom.map(runsForFamily(key), (state) => state.afterSequence !== undefined),
  );
  const runBaseline = (id: EnvironmentId) => (conversationId: AliceConversationId) =>
    runBaselineFamily(conversationKey(id, conversationId));

  const runStructureFamily = Atom.family((key: string) =>
    Atom.map(runsForFamily(key), (state) => state.runs),
  );

  const runSummaryFamily = Atom.family((key: string) => {
    const [id, conversationId, messageId] = JSON.parse(key) as [
      EnvironmentId,
      AliceConversationId,
      AliceMessageId,
    ];
    return Atom.map(runStructureFamily(conversationKey(id, conversationId)), (runs) =>
      runs.get(messageId),
    );
  });
  const runSummary =
    (id: EnvironmentId) => (conversationId: AliceConversationId) => (messageId: AliceMessageId) =>
      runSummaryFamily(scopedItemKey(id, conversationId, messageId));

  const runTextFamily = Atom.family((key: string) => {
    const [id, conversationId, runId] = JSON.parse(key) as [
      EnvironmentId,
      AliceConversationId,
      AliceRunId,
    ];
    return Atom.map(
      runsForFamily(conversationKey(id, conversationId)),
      (state) => state.text.get(runId)?.text ?? "",
    );
  });
  const runText =
    (id: EnvironmentId) => (conversationId: AliceConversationId) => (runId: AliceRunId) =>
      runTextFamily(scopedItemKey(id, conversationId, runId));

  const activeRunFamily = Atom.family((key: string) =>
    Atom.map(runStructureFamily(key), aliceRunForStop),
  );
  const activeRun = (id: EnvironmentId) => (conversationId: AliceConversationId) =>
    activeRunFamily(conversationKey(id, conversationId));
  const runBusyFamily = Atom.family((key: string) =>
    Atom.map(runStructureFamily(key), (runs) =>
      [...runs.values()].some(({ status }) => status === "queued" || status === "running"),
    ),
  );
  const runBusy = (id: EnvironmentId) => (conversationId: AliceConversationId) =>
    runBusyFamily(conversationKey(id, conversationId));
  const latestRunFamily = Atom.family((key: string) => {
    const [id, conversationId] = JSON.parse(key) as [EnvironmentId, AliceConversationId];
    return Atom.make((get) => {
      const runs = get(runStructureFamily(key));
      const messages = get(stateAtom(id)).details.get(conversationId)?.messages;
      const latestInput = messages?.at(-1);
      return latestInput && runs.get(latestInput.id);
    });
  });
  const latestRun = (id: EnvironmentId) => (conversationId: AliceConversationId) =>
    latestRunFamily(conversationKey(id, conversationId));
  const runCapability = Atom.family((id: EnvironmentId) =>
    Atom.make((get) => get(options.configAtom(id))?.aliceRuns !== undefined),
  );
  const understandingCapability = Atom.family((id: EnvironmentId) =>
    Atom.make((get) => get(options.configAtom(id))?.aliceUnderstanding === true),
  );
  const workCapability = Atom.family((id: EnvironmentId) =>
    Atom.make((get) => get(options.configAtom(id))?.aliceWork === true),
  );
  const mattersCapability = Atom.family((id: EnvironmentId) =>
    Atom.make((get) => get(options.configAtom(id))?.aliceMatters === true),
  );
  const memoryCapability = Atom.family((id: EnvironmentId) =>
    Atom.make((get) => get(options.configAtom(id))?.aliceMemory === true),
  );
  const sessions = createEnvironmentSessionAtoms(runtime);
  function update(
    registry: AtomRegistry.AtomRegistry,
    id: EnvironmentId,
    change: (state: AliceState) => AliceState,
  ) {
    const atom = stateAtom(id);
    const state = registry.get(atom);
    const next = change(state);
    if (next !== state) registry.set(atom, next);
  }

  const onMutation = (
    target: { readonly environmentId: EnvironmentId },
    registry: AtomRegistry.AtomRegistry,
    result: AliceCreateConversationResult,
  ) =>
    Effect.sync(() =>
      update(registry, target.environmentId, (state) => applyAliceMutation(state, result)),
    );

  const createConversation = createEnvironmentRpcCommand(runtime, {
    label: "alice-create-conversation",
    tag: WS_METHODS.aliceCreateConversation,
    execute: (input, _registry, id) => requestAlice(id, WS_METHODS.aliceCreateConversation, input),
    onSuccess: onMutation,
  });

  const mcpSettingsAtom = Atom.family((id: EnvironmentId) =>
    runtime.atom((get) => {
      if (
        get(options.configAtom(id))?.aliceMcpSettings !== true ||
        !get(configureMcp.permissionAtom(id))
      )
        return Effect.never;
      get(sessions.sessionStateValueAtom(id));
      return runPanelQuery(get.registry, id, WS_METHODS.aliceConfigureMcp, { action: "list" });
    }),
  );

  const configureMcp = createEnvironmentRpcCommand(runtime, {
    label: "alice-configure-mcp",
    tag: WS_METHODS.aliceConfigureMcp,
    execute: (input, _registry, id) => requestAlice(id, WS_METHODS.aliceConfigureMcp, input),
    onSuccess: (target, registry) =>
      Effect.sync(() => {
        if (target.input.action !== "list") registry.refresh(mcpSettingsAtom(target.environmentId));
      }),
  });

  const forkConversation = createEnvironmentRpcCommand(runtime, {
    label: "alice-fork-conversation",
    tag: WS_METHODS.aliceForkConversation,
    execute: (input, _registry, id) => requestAlice(id, WS_METHODS.aliceForkConversation, input),
    onSuccess: onMutation,
  });

  const canFork = Atom.family((id: EnvironmentId) =>
    Atom.make(
      (get) =>
        get(options.configAtom(id))?.aliceConversationFork === true &&
        get(forkConversation.permissionAtom(id)),
    ),
  );

  const appendUserMessage = createEnvironmentRpcCommand(runtime, {
    label: "alice-append-user-message",
    tag: WS_METHODS.aliceAppendUserMessage,
    execute: (input, _registry, id) => requestAlice(id, WS_METHODS.aliceAppendUserMessage, input),
    onSuccess: onMutation,
  });

  const setConversationTitle = createEnvironmentRpcCommand(runtime, {
    label: "alice-set-conversation-title",
    tag: WS_METHODS.aliceSetConversationTitle,
    execute: (input, _registry, id) =>
      requestAlice(id, WS_METHODS.aliceSetConversationTitle, input),
    onSuccess: onMutation,
  });

  const approveWork = createEnvironmentRpcCommand(runtime, {
    label: "alice-approve-work",
    tag: WS_METHODS.aliceApproveWork,
    execute: (input, _registry, id) => requestAlice(id, WS_METHODS.aliceApproveWork, input),
  });

  const revokeWork = createEnvironmentRpcCommand(runtime, {
    label: "alice-revoke-work",
    tag: WS_METHODS.aliceRevokeWork,
    execute: (input, _registry, id) => requestAlice(id, WS_METHODS.aliceRevokeWork, input),
  });

  const startWork = createEnvironmentRpcCommand(runtime, {
    label: "alice-start-work",
    tag: WS_METHODS.aliceStartWork,
    execute: (input, _registry, id) => requestAlice(id, WS_METHODS.aliceStartWork, input),
  });

  const cancelWork = createEnvironmentRpcCommand(runtime, {
    label: "alice-cancel-work",
    tag: WS_METHODS.aliceCancelWork,
    execute: (input, _registry, id) => requestAlice(id, WS_METHODS.aliceCancelWork, input),
  });

  const acceptWork = createEnvironmentRpcCommand(runtime, {
    label: "alice-accept-work",
    tag: WS_METHODS.aliceAcceptWork,
    execute: (input, _registry, id) => requestAlice(id, WS_METHODS.aliceAcceptWork, input),
  });

  const rejectWork = createEnvironmentRpcCommand(runtime, {
    label: "alice-reject-work",
    tag: WS_METHODS.aliceRejectWork,
    execute: (input, _registry, id) => requestAlice(id, WS_METHODS.aliceRejectWork, input),
  });

  const mutateMatter = createEnvironmentRpcCommand(runtime, {
    label: "alice-mutate-matter",
    tag: WS_METHODS.aliceMutateMatter,
    execute: (input, _registry, id) => requestAlice(id, WS_METHODS.aliceMutateMatter, input),
  });

  const mutateMemory = createEnvironmentRpcCommand(runtime, {
    label: "alice-mutate-memory",
    tag: WS_METHODS.aliceMutateMemory,
    execute: (input, _registry, id) => requestAlice(id, WS_METHODS.aliceMutateMemory, input),
  });

  const mutateUnderstanding = createEnvironmentRpcCommand(runtime, {
    label: "alice-mutate-understanding",
    tag: WS_METHODS.aliceMutateUnderstanding,
    execute: (input, _registry, id) => requestAlice(id, WS_METHODS.aliceMutateUnderstanding, input),
  });

  const stopRun = createEnvironmentRpcCommand(runtime, {
    label: "alice-stop-run",
    tag: WS_METHODS.aliceStopRun,
    onStart: ({ environmentId, input }, registry) =>
      registry.get(runsFor(environmentId)(input.conversationId)).generation,
    execute: (input, _registry, id) => requestAlice(id, WS_METHODS.aliceStopRun, input),
    onSuccess: (target, registry, result, generation) =>
      Effect.sync(() => {
        update(registry, target.environmentId, (state) => applyAliceMutation(state, result));
        if (generation === undefined) return;
        const atom = runsFor(target.environmentId)(result.conversation.id);
        registry.update(atom, (state) =>
          mergeAliceRunsPage(
            state,
            { runs: [result.run], runSequence: result.run.sequence },
            generation,
            false,
          ),
        );
      }),
  });

  const accessAtom = Atom.family((id: EnvironmentId) =>
    Atom.make((get) => {
      const status = resolveAliceReadiness(
        get(options.phaseAtom(id)),
        get(options.configAtom(id)),
        "allowed",
      );
      if (status !== "ready") return status;
      const session = get(sessions.sessionStateAtom(id));
      if (session._tag === "Failure") {
        return sessionDeniesScope(session, ALICE_OWNER_CLIENT_SCOPES[0])
          ? "access-denied"
          : "offline";
      }
      if (session._tag === "Initial" || session.waiting) return "loading";
      return get(createConversation.permissionAtom(id)) && get(appendUserMessage.permissionAtom(id))
        ? "ready"
        : "access-denied";
    }),
  );

  const modelConfigured = Atom.family((id: EnvironmentId) =>
    Atom.make((get) => {
      const config = get(options.configAtom(id));
      return config !== null && aliceModelConfigured(config);
    }),
  );
  const readinessAtom = Atom.family((id: EnvironmentId) =>
    Atom.make((get) => {
      const status = get(accessAtom(id));
      return status === "ready"
        ? ({ status, modelConfigured: get(modelConfigured(id)) } as const)
        : { status };
    }),
  );

  const streamAtom = Atom.family((id: EnvironmentId) =>
    runtime.atom<unknown, never>((get) => {
      if (get(accessAtom(id)) !== "ready") return Stream.empty;
      const report = (cause: Cause.Cause<unknown>) =>
        Effect.sync(() => get.setSelf(AsyncResult.success(Cause.squash(cause))));
      return followStreamInEnvironment(
        id,
        subscribeDynamic(
          WS_METHODS.aliceSubscribe,
          () =>
            Effect.sync(() => {
              const afterSequence = get.registry.get(stateAtom(id)).afterSequence;
              return {
                ...(get.registry.get(understandingCapability(id))
                  ? { includeUnderstanding: true }
                  : {}),
                ...(get.registry.get(memoryCapability(id)) ? { includeMemory: true } : {}),
                ...(get.registry.get(workCapability(id)) ? { includeWork: true } : {}),
                ...(get.registry.get(mattersCapability(id)) ? { includeMatters: true } : {}),
                ...(get.registry.get(options.configAtom(id))?.aliceNotes === true
                  ? { includeNotes: true }
                  : {}),
                ...(afterSequence === undefined ? {} : { afterSequence }),
              };
            }),
          {
            whenSession: (session) =>
              session.initialConfig.pipe(
                Effect.map(hasCapability),
                Effect.orElseSucceed(() => false),
              ),
            onExpectedFailure: report,
            onDefect: report,
          },
        ).pipe(
          Stream.map((event) => {
            const after = get.registry.get(stateAtom(id)).afterSequence;
            if (
              event.type === "notesChanged" &&
              event.environmentId === id &&
              (after === undefined || event.sequence > after)
            ) {
              notes.observeChanges(get.registry, id, event.changes);
            }
            update(get.registry, id, (state) => applyAliceEvent(state, event, id));
            return null;
          }),
          Stream.catchCause((cause) => Stream.succeed(Cause.squash(cause))),
        ),
      );
    }),
  );

  const runUpdatesFamily = Atom.family((key: string) => {
    const [id, conversationId] = JSON.parse(key) as [EnvironmentId, AliceConversationId];
    return runtime.atom<unknown, never>((get) => {
      const generation = get(runGeneration(id)(conversationId));
      if (
        !get(runCapability(id)) ||
        get(accessAtom(id)) !== "ready" ||
        !get(runBaseline(id)(conversationId))
      )
        return Stream.empty;
      const atom = runsFor(id)(conversationId);
      const report = (cause: Cause.Cause<unknown>) =>
        Effect.sync(() => get.setSelf(AsyncResult.success(Cause.squash(cause))));
      return followStreamInEnvironment(
        id,
        subscribeDynamic(
          WS_METHODS.aliceSubscribeRuns,
          () =>
            Effect.sync(() => {
              const { afterSequence } = get.registry.get(atom);
              return {
                conversationId,
                ...(afterSequence === undefined ? {} : { afterSequence }),
              };
            }),
          {
            whenSession: (session) =>
              session.initialConfig.pipe(
                Effect.map((config) => config.aliceRuns !== undefined),
                Effect.orElseSucceed(() => false),
              ),
            onExpectedFailure: report,
            onDefect: report,
          },
        ).pipe(
          Stream.map((event) => {
            const state = get.registry.get(atom);
            if (state.generation === generation) {
              const next = applyAliceRunEvent(state, event, id, conversationId);
              if (next !== state) get.registry.set(atom, next);
            }
            return null;
          }),
          Stream.catchCause((cause) => Stream.succeed(Cause.squash(cause))),
        ),
      );
    });
  });

  const runStreamErrorFamily = Atom.family((key: string) =>
    Atom.readable(
      (get) => {
        const error = AsyncResult.getOrElse(get(runUpdatesFamily(key)), () => null);
        return isAliceAccessDenied(error) ? "access-denied" : error === null ? null : "failed";
      },
      (refresh) => refresh(runUpdatesFamily(key)),
    ),
  );
  const runStreamError = (id: EnvironmentId) => (conversationId: AliceConversationId) =>
    runStreamErrorFamily(conversationKey(id, conversationId));

  const list = Effect.fn("AliceClient.listConversations")(function* (
    id: EnvironmentId,
    generation: number,
    cursor?: AliceListConversationsInput["cursor"],
  ) {
    const registry = yield* AtomRegistry.AtomRegistry;
    const page = yield* requestAlice(
      id,
      WS_METHODS.aliceListConversations,
      cursor ? { cursor } : {},
    );
    update(registry, id, (state) =>
      state.generation === generation && (!cursor || state.conversationCursor === cursor)
        ? mergeAliceConversationPage(state, page, cursor === undefined)
        : state,
    );
  });

  const listAtom = Atom.family((id: EnvironmentId) =>
    runtime.atom((get) => {
      const generation = get(generationAtom(id));
      return generation === 0 || get(accessAtom(id)) !== "ready"
        ? Effect.never
        : runInEnvironment(id, list(id, generation));
    }),
  );

  const detailsFamily = Atom.family((key: string) => {
    const [id, conversationId] = JSON.parse(key) as [EnvironmentId, AliceConversationId];
    return runtime.atom((get) => {
      const generation = get(generationAtom(id));
      const includeRuns = get(runCapability(id));
      if (includeRuns) get.mount(runUpdatesFamily(key));
      const runAtom = runsFor(id)(conversationId);
      const runGen = get(runGeneration(id)(conversationId));
      if (generation === 0 || get(accessAtom(id)) !== "ready") return Effect.never;
      return runInEnvironment(
        id,
        Effect.gen(function* () {
          update(get.registry, id, (state) => beginAliceDetail(state, conversationId));
          const result = yield* requestAlice(id, WS_METHODS.aliceGetConversation, {
            conversationId,
            ...(includeRuns ? { includeRuns: true } : {}),
          });
          const current = get.registry.get(runAtom);
          if (get.registry.get(stateAtom(id)).generation !== generation) return;
          const resetMode = current.generation === runGen ? current.needsPageReset : undefined;
          const next = mergeAliceRunsPage(current, result, runGen, true);
          if (next !== current) get.registry.set(runAtom, next);
          update(get.registry, id, (state) =>
            state.generation === generation ? mergeAliceDetail(state, result, resetMode) : state,
          );
        }),
      );
    });
  });

  const runPanelQuery = <T extends AliceUnaryRpcTag>(
    registry: AtomRegistry.AtomRegistry,
    id: EnvironmentId,
    tag: T,
    input: EnvironmentRpcInput<T>,
  ) =>
    runInEnvironment(
      id,
      requestAlice(id, tag, input).pipe(withEnvironmentRpcPermissions(runtime, registry)),
    );

  const understandingSequence = Atom.family((id: EnvironmentId) =>
    Atom.map(stateAtom(id), (state) => state.understandingSequence),
  );
  const understandingFamily = Atom.family((key: string) => {
    const [id, conversationId, before] = JSON.parse(key) as [
      EnvironmentId,
      AliceConversationId,
      number | null,
    ];
    return runtime.atom((get) => {
      get(generationAtom(id));
      get(understandingSequence(id));
      if (!get(understandingCapability(id)) || get(accessAtom(id)) !== "ready") return Effect.never;
      return runPanelQuery(get.registry, id, WS_METHODS.aliceListUnderstanding, {
        conversationId,
        ...(before === null ? {} : { before }),
      });
    });
  });

  const workSequence = Atom.family((id: EnvironmentId) =>
    Atom.map(stateAtom(id), (state) => state.workSequence),
  );
  const workFamily = Atom.family((key: string) => {
    const [id, conversationId] = JSON.parse(key) as [EnvironmentId, AliceConversationId];
    return runtime.atom((get) => {
      get(generationAtom(id));
      get(workSequence(id));
      if (!get(workCapability(id)) || get(accessAtom(id)) !== "ready") return Effect.never;
      return runPanelQuery(get.registry, id, WS_METHODS.aliceListWork, { conversationId });
    });
  });

  const matterSequence = Atom.family((id: EnvironmentId) =>
    Atom.map(stateAtom(id), (state) => state.matterSequence),
  );
  const mattersFamily = Atom.family((key: string) => {
    const [id, before] = JSON.parse(key) as [EnvironmentId, number | null];
    return runtime.atom((get) => {
      get(generationAtom(id));
      get(matterSequence(id));
      if (!get(mattersCapability(id)) || get(accessAtom(id)) !== "ready") return Effect.never;
      return runPanelQuery(
        get.registry,
        id,
        WS_METHODS.aliceListMatters,
        before === null ? {} : { before },
      );
    });
  });

  const memorySequence = Atom.family((id: EnvironmentId) =>
    Atom.map(stateAtom(id), (state) => state.memorySequence),
  );
  const memoryFamily = Atom.family((key: string) => {
    const [id, before] = JSON.parse(key) as [EnvironmentId, number | null];
    return runtime.atom((get) => {
      get(generationAtom(id));
      get(memorySequence(id));
      if (!get(memoryCapability(id)) || get(accessAtom(id)) !== "ready") return Effect.never;
      return runPanelQuery(
        get.registry,
        id,
        WS_METHODS.aliceListMemories,
        before === null ? {} : { before },
      );
    });
  });
  const memoryReferencesFamily = Atom.family((key: string) => {
    const [id, memoryId, expectedRevision] = JSON.parse(key) as [
      EnvironmentId,
      AliceMemoryId,
      AliceRevision,
    ];
    return runtime.atom((get) => {
      get(generationAtom(id));
      get(memorySequence(id));
      if (!get(memoryCapability(id)) || get(accessAtom(id)) !== "ready") return Effect.never;
      return runPanelQuery(get.registry, id, WS_METHODS.aliceInspectMemory, {
        memoryId,
        expectedRevision,
      });
    });
  });

  const loadMoreConversations = createEnvironmentCommand(runtime, {
    label: "alice-load-more-conversations",
    execute: (_input: undefined, registry, id) =>
      Effect.suspend(() => {
        const { generation, conversationCursor } = registry.get(stateAtom(id));
        return conversationCursor ? list(id, generation, conversationCursor) : Effect.void;
      }).pipe(Effect.provideService(AtomRegistry.AtomRegistry, registry)),
  });

  const loadMoreMessages = createEnvironmentCommand(runtime, {
    label: "alice-load-more-messages",
    execute: Effect.fn("AliceClient.listMessages")(function* (
      conversationId: AliceListMessagesInput["conversationId"],
      registry,
      id,
    ) {
      const state = registry.get(stateAtom(id));
      const cursor = state.details.get(conversationId)?.cursor;
      if (!cursor) return;
      const includeRuns = registry.get(runCapability(id));
      const runAtom = runsFor(id)(conversationId);
      const runGen = registry.get(runAtom).generation;
      const page = yield* requestAlice(id, WS_METHODS.aliceListMessages, {
        conversationId,
        cursor,
        ...(includeRuns ? { includeRuns: true } : {}),
      });
      const currentState = registry.get(stateAtom(id));
      const currentRuns = registry.get(runAtom);
      if (
        currentState.generation !== state.generation ||
        currentState.details.get(conversationId)?.cursor !== cursor ||
        (includeRuns && currentRuns.generation !== runGen)
      ) {
        return;
      }
      const next = mergeAliceRunsPage(currentRuns, page, runGen, false);
      if (next !== currentRuns) registry.set(runAtom, next);
      update(registry, id, (latest) => mergeAliceMessagePage(latest, conversationId, page));
    }),
  });

  const streamErrorAtom = Atom.family((id: EnvironmentId) =>
    Atom.readable(
      (get) => {
        const error = AsyncResult.getOrElse(get(streamAtom(id)), () => null);
        return isAliceAccessDenied(error) ? "access-denied" : error === null ? null : "failed";
      },
      (refresh) => refresh(streamAtom(id)),
    ),
  );

  return {
    notes,
    notesCapability: Atom.family((id: EnvironmentId) =>
      Atom.make((get) => get(options.configAtom(id))?.aliceNotes === true),
    ),
    stateAtom,
    readinessAtom,
    activeRun,
    runBusy,
    latestRun,
    runSummary,
    runText,
    conversationTitle,
    runStreamError,
    sessionAtom: sessions.sessionStateValueAtom,
    streamErrorAtom,
    listAtom,
    detailAtom: (id: EnvironmentId, conversationId: AliceConversationId) =>
      detailsFamily(conversationKey(id, conversationId)),
    understandingCapability,
    understandingAtom: (
      id: EnvironmentId,
      conversationId: AliceConversationId,
      before: number | null,
    ) => understandingFamily(JSON.stringify([id, conversationId, before])),
    mutateUnderstanding,
    workCapability,
    workAtom: (id: EnvironmentId, conversationId: AliceConversationId) =>
      workFamily(conversationKey(id, conversationId)),
    approveWork,
    revokeWork,
    startWork,
    cancelWork,
    acceptWork,
    rejectWork,
    mattersCapability,
    mattersAtom: (id: EnvironmentId, before: number | null) =>
      mattersFamily(JSON.stringify([id, before])),
    mutateMatter,
    memoryCapability,
    memoryAtom: (id: EnvironmentId, before: number | null) =>
      memoryFamily(JSON.stringify([id, before])),
    memoryReferencesAtom: (id: EnvironmentId, memoryId: AliceMemoryId, revision: AliceRevision) =>
      memoryReferencesFamily(JSON.stringify([id, memoryId, revision])),
    mutateMemory,
    createConversation,
    forkConversation,
    configureMcp,
    mcpSettingsAtom,
    canFork,
    appendUserMessage,
    setConversationTitle,
    stopRun,
    loadMoreConversations,
    loadMoreMessages,
  };
}
