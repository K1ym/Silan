import { CommandId, WS_METHODS, type EnvironmentId, type ServerConfig } from "@t3tools/contracts";
import {
  AliceConversationId,
  AliceMessageContent,
  type AliceRevision,
} from "@t3tools/contracts/alice/domain";
import {
  ALICE_OWNER_CLIENT_SCOPES,
  type AliceCreateConversationResult,
  type AliceListConversationsInput,
  type AliceListMessagesInput,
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
} from "../rpc/client.ts";
import {
  aliceModelConfigured,
  applyAliceEvent,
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
} from "../state/runtime.ts";
import { createEnvironmentSessionAtoms, sessionDeniesScope } from "../state/session.ts";

type AliceUnaryRpcTag =
  | typeof WS_METHODS.aliceCreateConversation
  | typeof WS_METHODS.aliceAppendUserMessage
  | typeof WS_METHODS.aliceListConversations
  | typeof WS_METHODS.aliceGetConversation
  | typeof WS_METHODS.aliceListMessages;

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
      message: "Alice is unavailable on this connection.",
    });
  }
  return yield* requestInSession(session, tag, input);
});

const isMessageContent = Schema.is(AliceMessageContent);

export function makeAlicePendingMessage(input: {
  readonly conversation: {
    readonly id: AliceConversationId;
    readonly revision: AliceRevision;
  } | null;
  readonly text: string;
  readonly surface: "web" | "desktop" | "mobile";
  readonly commandId: string;
}): AlicePendingMessage | null {
  if (!isMessageContent(input.text)) return null;
  const commandId = CommandId.make(input.commandId);
  const message = { content: input.text, clientMetadata: { surface: input.surface } };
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
  const stateAtom = Atom.family((_: EnvironmentId) =>
    Atom.make(emptyAliceState).pipe(Atom.setIdleTTL(5 * 60_000)),
  );
  const generationAtom = Atom.family((id: EnvironmentId) =>
    Atom.map(stateAtom(id), (state) => state.generation),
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

  const appendUserMessage = createEnvironmentRpcCommand(runtime, {
    label: "alice-append-user-message",
    tag: WS_METHODS.aliceAppendUserMessage,
    execute: (input, _registry, id) => requestAlice(id, WS_METHODS.aliceAppendUserMessage, input),
    onSuccess: onMutation,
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
              return afterSequence === undefined ? {} : { afterSequence };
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
            update(get.registry, id, (state) => applyAliceEvent(state, event, id));
            return null;
          }),
          Stream.catchCause((cause) => Stream.succeed(Cause.squash(cause))),
        ),
      );
    }),
  );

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

  const details = Atom.family((id: EnvironmentId) =>
    Atom.family((conversationId: AliceConversationId) =>
      runtime.atom((get) => {
        const generation = get(generationAtom(id));
        if (generation === 0 || get(accessAtom(id)) !== "ready") return Effect.never;
        return runInEnvironment(
          id,
          Effect.gen(function* () {
            update(get.registry, id, (state) => beginAliceDetail(state, conversationId));
            const result = yield* requestAlice(id, WS_METHODS.aliceGetConversation, {
              conversationId,
            });
            update(get.registry, id, (state) =>
              state.generation === generation ? mergeAliceDetail(state, result) : state,
            );
          }),
        );
      }),
    ),
  );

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
      const page = yield* requestAlice(id, WS_METHODS.aliceListMessages, {
        conversationId,
        cursor,
      });
      update(registry, id, (latest) =>
        latest.generation === state.generation &&
        latest.details.get(conversationId)?.cursor === cursor
          ? mergeAliceMessagePage(latest, conversationId, page)
          : latest,
      );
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
    stateAtom,
    readinessAtom,
    sessionAtom: sessions.sessionStateValueAtom,
    streamErrorAtom,
    listAtom,
    detailAtom: (id: EnvironmentId, conversationId: AliceConversationId) =>
      details(id)(conversationId),
    createConversation,
    appendUserMessage,
    loadMoreConversations,
    loadMoreMessages,
  };
}
