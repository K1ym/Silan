import type {
  SilanRunEvent,
  SilanStreamEvent,
  SilanSubscribeInput,
  SilanSubscribeRunsInput,
} from "@t3tools/contracts/silan/protocol";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

import type * as SilanStore from "../../foundation/SilanStore.ts";
import type { SilanLiveEvent, SilanServiceContext } from "./shared.ts";

export function makeSubscriptions(ctx: SilanServiceContext) {
  const { store, runs, outbox, control, events, gate, replayBuffer } = ctx;

  const openSubscription = Effect.fn("SilanService.subscribe")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanSubscribeInput = {},
  ) {
    return yield* gate.withPermit(
      Effect.gen(function* () {
        const { environmentId, ownerScope, sequence } =
          yield* store.readScopeStreamPosition(caller);
        const subscription = yield* PubSub.subscribe(events);
        const afterSequence = input.afterSequence;

        let reset = true;
        let replayedEvents: ReadonlyArray<SilanLiveEvent> = [];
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

        const marker: SilanStreamEvent = {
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
        return Stream.concat(Stream.fromIterable([marker, ...replayedEvents]), liveStream).pipe(
          Stream.map((event): SilanStreamEvent => {
            if (
              (event.type === "understandingChanged" && !input.includeUnderstanding) ||
              ((event.type === "memoryChanged" ||
                event.type === "memoryRestored" ||
                event.type === "memoryReminderFired" ||
                event.type === "memoryReminderResolved") &&
                !input.includeMemory) ||
              (event.type === "spacesChanged" && !input.includeSpaces) ||
              (event.type === "workChanged" && !input.includeWork) ||
              (event.type === "notesChanged" && !input.includeNotes) ||
              (event.type === "queueUpdated" && !input.includeQueue) ||
              ((event.type === "botsChanged" || event.type === "botActivityChanged") &&
                !input.includeBots)
            ) {
              return {
                type: "snapshot",
                environmentId: event.environmentId,
                ownerScope: event.ownerScope,
                sequence: event.sequence,
                reset: true,
              };
            }
            return event;
          }),
        );
      }),
    );
  });

  const openRunSubscription = Effect.fn("SilanService.subscribeRuns")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanSubscribeRunsInput,
  ) {
    const { conversationId } = input;
    const owner = yield* store.resolveOwnerPrincipal(caller);
    yield* store.readConversation(owner, conversationId);
    const subscription = yield* runs.subscribe(conversationId);
    const scope = {
      environmentId: owner.environmentId,
      ownerScope: owner.ownerScope,
      conversationId,
    };
    let after = input.afterSequence;
    let transientVersion = control.transientCursor();
    const read = Effect.fnUntraced(function* (first: boolean) {
      if (!first && !subscription.durable && after !== undefined) {
        const text = control.liveText(conversationId, after);
        after = text.at(-1)?.sequence ?? after;
        const transient = control.liveTransient(conversationId, transientVersion, after);
        transientVersion = transient.version;
        return [...text, ...transient.events];
      }
      subscription.durable = false;
      return yield* NodeSqliteClient.readOnly(
        outbox.transaction(
          Effect.gen(function* () {
            yield* store.resolveOwnerPrincipal(caller);
            const durablePosition = yield* runs.position(scope);
            const replay =
              after === undefined || after >= durablePosition
                ? []
                : yield* runs.replay(scope, after);
            const tail = control.liveText(conversationId, Math.max(durablePosition, after ?? 0));
            const events = [...replay, ...tail];
            const sequence = control.livePosition(conversationId, durablePosition);
            const previous = after;
            let position = previous ?? sequence;
            let reset = previous === undefined;
            for (const event of events) {
              const start =
                event.type === "textDelta"
                  ? (event.fromSequence ?? event.sequence)
                  : event.sequence;
              if (start !== position + 1) reset = true;
              position = event.sequence;
            }
            reset ||= position !== sequence;
            after = sequence;
            const marker: SilanRunEvent = {
              type: "snapshot",
              ...scope,
              sequence: reset ? sequence : (previous ?? sequence),
              reset,
            };
            if (reset) {
              transientVersion = control.transientCursor();
              return [marker];
            }
            if (first) {
              const snapshot = control.liveTransientSnapshot(conversationId, sequence);
              transientVersion = snapshot.version;
              return [marker, ...events, ...snapshot.events];
            }
            const transient = control.liveTransient(conversationId, transientVersion, sequence);
            transientVersion = transient.version;
            return [...events, ...transient.events];
          }),
        ),
      ).pipe(Effect.catchTags({ SqlError: Effect.die }));
    }, control.synchronizeText);

    return Stream.concat(
      Stream.fromEffect(read(true)),
      Stream.fromQueue(subscription.queue).pipe(Stream.mapEffect(() => read(false))),
    ).pipe(Stream.flattenIterable);
  });

  return {
    subscribe: (caller: SilanStore.SilanCaller, input?: SilanSubscribeInput) =>
      Stream.unwrap(openSubscription(caller, input)),
    subscribeRuns: (caller: SilanStore.SilanCaller, input: SilanSubscribeRunsInput) =>
      Stream.unwrap(openRunSubscription(caller, input)),
  };
}
