import type {
  AliceAppendUserMessageInput,
  AliceAppendUserMessageResult,
  AliceCreateConversationInput,
  AliceCreateConversationResult,
  AliceAccessDeniedError,
  AliceMutationError,
  AliceStreamEvent,
  AliceSubscribeInput,
} from "@t3tools/contracts/alice/protocol";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as AliceStore from "../foundation/AliceStore.ts";

const REPLAY_BUFFER_CAPACITY = 256;

export class AliceService extends Context.Service<
  AliceService,
  Pick<
    AliceStore.AliceStore["Service"],
    "getConversation" | "listConversations" | "listMessages"
  > & {
    readonly createConversation: (
      caller: AliceStore.AliceCaller,
      input: AliceCreateConversationInput,
    ) => Effect.Effect<AliceCreateConversationResult, AliceMutationError>;
    readonly appendUserMessage: (
      caller: AliceStore.AliceCaller,
      input: AliceAppendUserMessageInput,
    ) => Effect.Effect<AliceAppendUserMessageResult, AliceMutationError>;
    readonly subscribe: (
      caller: AliceStore.AliceCaller,
      input?: AliceSubscribeInput,
    ) => Stream.Stream<AliceStreamEvent, AliceAccessDeniedError>;
  }
>()("t3/alice/runtime/AliceService") {}

type AliceLiveEvent = Exclude<AliceStreamEvent, { readonly type: "snapshot" }>;

const make = Effect.gen(function* () {
  const store = yield* AliceStore.AliceStore;
  // The store binds this service instance to one environment and its single owner scope.
  const events = yield* Effect.acquireRelease(
    PubSub.sliding<AliceLiveEvent>(REPLAY_BUFFER_CAPACITY),
    PubSub.shutdown,
  );
  const gate = yield* Semaphore.make(1);
  const replayBuffer: Array<AliceLiveEvent> = [];

  const publishLiveEvent = Effect.fn("AliceService.publishLiveEvent")(function* (
    event: AliceLiveEvent,
  ) {
    replayBuffer.push(event);
    if (replayBuffer.length > REPLAY_BUFFER_CAPACITY) {
      replayBuffer.shift();
    }
    yield* PubSub.publish<AliceLiveEvent>(events, event);
  });

  const createConversation = Effect.fn("AliceService.createConversation")(
    function* (caller: AliceStore.AliceCaller, input: AliceCreateConversationInput) {
      const { result, replayed, sequence } = yield* store.createConversation(caller, input);
      if (!replayed) {
        yield* publishLiveEvent({
          type: "conversationCreated",
          environmentId: result.conversation.environmentId,
          ownerScope: result.conversation.ownerScope,
          sequence,
          conversation: result.conversation,
          ...(result.message ? { message: result.message } : {}),
        });
      }
      return result;
    },
    // Keep commit and publication ordered even if the originating socket disconnects.
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const appendUserMessage = Effect.fn("AliceService.appendUserMessage")(
    function* (caller: AliceStore.AliceCaller, input: AliceAppendUserMessageInput) {
      const { result, replayed, sequence } = yield* store.appendUserMessage(caller, input);
      if (!replayed) {
        yield* publishLiveEvent({
          type: "messageAppended",
          environmentId: result.conversation.environmentId,
          ownerScope: result.conversation.ownerScope,
          sequence,
          conversation: result.conversation,
          message: result.message,
        });
      }
      return result;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const openSubscription = Effect.fn("AliceService.subscribe")(function* (
    caller: AliceStore.AliceCaller,
    input: AliceSubscribeInput = {},
  ) {
    return yield* gate.withPermit(
      Effect.gen(function* () {
        const { environmentId, ownerScope, sequence } =
          yield* store.readScopeStreamPosition(caller);
        const subscription = yield* PubSub.subscribe(events);
        const afterSequence = input.afterSequence;

        let reset = true;
        let replayedEvents: ReadonlyArray<AliceLiveEvent> = [];
        if (afterSequence !== undefined) {
          if (afterSequence === sequence) {
            reset = false;
          } else if (afterSequence < sequence) {
            const firstBuffered = replayBuffer[0]?.sequence;
            const lastBuffered = replayBuffer.at(-1)?.sequence;
            if (
              firstBuffered !== undefined &&
              lastBuffered === sequence &&
              afterSequence >= firstBuffered - 1
            ) {
              const candidates = replayBuffer.filter((event) => event.sequence > afterSequence);
              if (candidates.length === sequence - afterSequence) {
                reset = false;
                replayedEvents = candidates;
              }
            }
          }
        }

        const marker: AliceStreamEvent = {
          type: "snapshot",
          environmentId,
          ownerScope,
          sequence,
          reset,
        };
        const liveStream = Stream.fromSubscription(subscription).pipe(
          Stream.filter((event) => event.sequence > sequence),
          Stream.mapEffect((event) => store.resolveOwnerPrincipal(caller).pipe(Effect.as(event))),
        );
        return Stream.concat(Stream.fromIterable([marker, ...replayedEvents]), liveStream);
      }),
    );
  });

  return AliceService.of({
    createConversation,
    appendUserMessage,
    getConversation: Effect.fn("AliceService.getConversation")(store.getConversation),
    listConversations: Effect.fn("AliceService.listConversations")(store.listConversations),
    listMessages: Effect.fn("AliceService.listMessages")(store.listMessages),
    subscribe: (caller, input) => Stream.unwrap(openSubscription(caller, input)),
  });
});

export const layer = Layer.effect(AliceService, make);
