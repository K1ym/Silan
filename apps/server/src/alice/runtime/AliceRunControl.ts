import type { CommandId } from "@t3tools/contracts";
import type { AliceConversationId, AliceRunId } from "@t3tools/contracts/alice/domain";
import {
  AliceAccessDeniedError,
  type AliceRunEvent,
  type AliceRunFailure,
  type AliceRunProjection,
  type AliceStopRunInput,
} from "@t3tools/contracts/alice/protocol";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Semaphore from "effect/Semaphore";

import * as AliceActionGate from "../execution/AliceActionGate.ts";
import * as AliceOutbox from "../foundation/AliceOutbox.ts";
import * as AliceRunStore from "../foundation/AliceRunStore.ts";
import * as AliceStore from "../foundation/AliceStore.ts";

const FLUSH_MILLIS = 75;
const FLUSH_BYTES = 4_096;

type TextDelta = Extract<AliceRunEvent, { type: "textDelta" }>;
type Run = AliceActionGate.AliceRunAuthority & { readonly id: AliceRunId };

interface RunText {
  readonly job: AliceOutbox.AliceJob;
  readonly run: Run;
  readonly ready: Queue.Queue<void>;
  readonly deltas: TextDelta[];
  sequence: number;
  pendingBytes: number;
  deadline: number;
}

const make = Effect.gen(function* () {
  const store = yield* AliceStore.AliceStore;
  const runs = yield* AliceRunStore.AliceRunStore;
  const outbox = yield* AliceOutbox.AliceOutbox;
  const gate = yield* AliceActionGate.AliceActionGate;
  const digest = yield* Digest.Digest;
  const encoder = new TextEncoder();
  const active = new Map<AliceRunId, Set<AbortController>>();
  const textByConversation = new Map<AliceConversationId, RunText>();
  const textGate = yield* Semaphore.make(1);

  const signal = Effect.fn("AliceRunControl.signal")(function* (runId: AliceRunId) {
    const controller = yield* Effect.acquireRelease(
      Effect.sync(() => {
        const controller = new AbortController();
        const existing = active.get(runId);
        if (existing) existing.add(controller);
        else active.set(runId, new Set([controller]));
        return controller;
      }),
      (controller) =>
        Effect.sync(() => {
          const controllers = active.get(runId);
          controllers?.delete(controller);
          if (controllers?.size === 0) active.delete(runId);
          controller.abort();
        }),
    );
    return controller.signal;
  });

  const stopSignal = (signal: AbortSignal) =>
    Effect.callback<void>((resume) => {
      const abort = () => resume(Effect.void);
      if (signal.aborted) {
        abort();
        return;
      }
      signal.addEventListener("abort", abort, { once: true });
      return Effect.sync(() => signal.removeEventListener("abort", abort));
    });

  const untilStopped = <A, E, R>(effect: Effect.Effect<A, E, R>, signal: AbortSignal) =>
    Effect.suspend(() =>
      signal.aborted
        ? Effect.interrupt
        : Effect.raceFirst(effect, stopSignal(signal).pipe(Effect.andThen(Effect.interrupt))),
    );

  const fence = Effect.fn("AliceRunControl.fence")(function* (
    job: AliceOutbox.AliceJob,
    run: AliceActionGate.AliceRunAuthority & { readonly id: AliceRunId },
  ) {
    if (job.runId !== run.id || !(yield* outbox.owns(job))) {
      return yield* new AliceAccessDeniedError({});
    }
    return yield* gate.authorizeRun(run);
  });

  const fenceRunning = Effect.fn("AliceRunControl.fenceRunning")(function* (
    job: AliceOutbox.AliceJob,
    run: AliceActionGate.AliceRunAuthority & { readonly id: AliceRunId },
  ) {
    const owner = yield* fence(job, run);
    if (job.channel !== "foreground" || !(yield* runs.isRunning(run, job.lease))) {
      return yield* new AliceAccessDeniedError({});
    }
    return owner;
  });

  const prepareAction = Effect.fn("AliceRunControl.prepareAction")(function* (
    job: AliceOutbox.AliceJob,
    run: Run,
    input: Pick<AliceOutbox.AliceActionIntent, "commandId" | "tool" | "expectedRevision"> & {
      readonly arguments: Readonly<Record<string, unknown>>;
      readonly target: ReadonlyArray<unknown>;
    },
  ) {
    const { expectedRevision: _revision, ...action } = input.arguments;
    const hash = (value: unknown) =>
      digest.digestHex(Digest.sha256, encoder.encode(stableStringify(value)));
    const argumentsDigest = yield* hash(input.arguments);
    const actionDigest = yield* "expectedRevision" in input.arguments
      ? hash(action)
      : Effect.succeed(argumentsDigest);
    return yield* outbox.transaction(
      Effect.gen(function* () {
        const owner = yield* fenceRunning(job, run);
        return yield* outbox.prepareAction(job, owner.principalId, {
          commandId: input.commandId,
          tool: input.tool,
          argumentsDigest,
          actionDigest,
          target: stableStringify(input.target),
          expectedRevision: input.expectedRevision,
        });
      }),
    );
  });

  const startAction = Effect.fn("AliceRunControl.startAction")(function* (
    job: AliceOutbox.AliceJob,
    run: Run,
    commandId: CommandId,
  ) {
    const published = yield* outbox.transaction(
      Effect.gen(function* () {
        yield* fenceRunning(job, run);
        const started = yield* outbox.startAction(job, commandId);
        if (!started) return yield* new AliceAccessDeniedError({});
        if (!started.retryOf) return false;
        const recovered = yield* runs.recoveryForRun(job.runId);
        return recovered
          ? yield* runs.recordActivity(job.runId, job.lease, { kind: "recovery", recovered })
          : false;
      }),
    );
    if (published) yield* runs.publish(run.conversationId);
  });

  const openText = Effect.fn("AliceRunControl.openText")(function* (
    job: AliceOutbox.AliceJob,
    run: Run,
    sequence: number,
  ) {
    const ready = yield* Queue.sliding<void>(1);
    const text: RunText = { job, run, ready, deltas: [], sequence, pendingBytes: 0, deadline: 0 };
    textByConversation.set(run.conversationId, text);
    return text;
  });

  function clearText(text: RunText) {
    text.deltas.length = 0;
    text.pendingBytes = 0;
  }

  function closeText(text: RunText) {
    if (textByConversation.get(text.run.conversationId) === text) {
      clearText(text);
      textByConversation.delete(text.run.conversationId);
    }
  }

  const writeText = Effect.fn("AliceRunControl.writeText")(function* (text: RunText) {
    if (!text.deltas.length) return true;
    let combined = "";
    const offsets: number[] = [];
    for (const delta of text.deltas) {
      if (combined.length) offsets.push(combined.length);
      combined += delta.text;
    }
    return yield* runs.append(text.run.id, text.job.lease, combined, offsets);
  });

  const flushLocked = Effect.fn("AliceRunControl.flushText")(function* (text: RunText) {
    if (!text.deltas.length) return;
    yield* outbox
      .transaction(
        Effect.gen(function* () {
          yield* fence(text.job, text.run);
          if (!(yield* writeText(text))) return yield* new AliceAccessDeniedError({});
        }),
      )
      .pipe(
        Effect.mapError((error): AliceRunFailure =>
          error._tag === "AliceAccessDeniedError" ? "accessChanged" : "modelFailed",
        ),
      );
    clearText(text);
    yield* runs.publish(text.run.conversationId);
  });

  const flushText = Effect.fn("AliceRunControl.flushPendingText")(function* (text: RunText) {
    if (text.deltas.length) yield* textGate.withPermit(Effect.uninterruptible(flushLocked(text)));
  });

  // Model chunks share the generation span and only enter SQLite when the batch is ready.
  const pushText = Effect.fnUntraced(
    function* (text: RunText, delta: string, byteLength: number) {
      if (!delta) return;
      if (textByConversation.get(text.run.conversationId) !== text) {
        return yield* Effect.fail("accessChanged" as const);
      }
      if (!text.deltas.length) {
        text.deadline = (yield* Clock.currentTimeMillis) + FLUSH_MILLIS;
        Queue.offerUnsafe(text.ready, undefined);
      }
      const { environmentId, ownerScope, conversationId, id } = text.run;
      text.deltas.push({
        environmentId,
        ownerScope,
        conversationId,
        runId: id,
        type: "textDelta",
        sequence: ++text.sequence,
        text: delta,
      });
      text.pendingBytes += byteLength;
      runs.notifyText(conversationId);
      if (text.pendingBytes >= FLUSH_BYTES) yield* flushLocked(text);
    },
    (effect) => textGate.withPermit(Effect.uninterruptible(effect)),
  );

  const flushOnTimer = Effect.fn("AliceRunControl.flushOnTimer")(function* (text: RunText) {
    return yield* Effect.forever(
      Effect.gen(function* () {
        yield* Queue.take(text.ready);
        while (text.deltas.length) {
          const now = yield* Clock.currentTimeMillis;
          const deadline = text.deadline;
          if (deadline > now) yield* Effect.sleep(deadline - now);
          yield* textGate.withPermit(
            Effect.uninterruptible(
              Effect.suspend(() => (text.deadline === deadline ? flushLocked(text) : Effect.void)),
            ),
          );
        }
      }),
    );
  });

  function liveText(conversationId: AliceConversationId, after: number) {
    const deltas = textByConversation.get(conversationId)?.deltas;
    if (!deltas?.length) return [];
    return deltas.slice(Math.max(0, after - deltas[0]!.sequence + 1));
  }

  function livePosition(conversationId: AliceConversationId, durablePosition: number) {
    return Math.max(
      durablePosition,
      textByConversation.get(conversationId)?.deltas.at(-1)?.sequence ?? 0,
    );
  }

  function overlayText<
    P extends {
      readonly runs?: readonly AliceRunProjection[];
      readonly runSequence?: number;
    },
  >(page: P, conversationId: AliceConversationId): P {
    const text = textByConversation.get(conversationId);
    if (
      !text?.deltas.length ||
      page.runSequence === undefined ||
      page.runSequence >= text.sequence
    ) {
      return page;
    }
    const tail = liveText(conversationId, page.runSequence)
      .map((delta) => delta.text)
      .join("");
    return {
      ...page,
      runSequence: text.sequence,
      runs: page.runs?.map((run) =>
        run.id === text.run.id ? { ...run, sequence: text.sequence, text: run.text + tail } : run,
      ),
    };
  }

  const persistPendingText = Effect.fn("AliceRunControl.persistPendingText")(function* (
    text: RunText,
  ) {
    if (!text.deltas.length) return;
    const authorized = yield* fence(text.job, text.run).pipe(
      Effect.as(true),
      Effect.catchTags({ AliceAccessDeniedError: () => Effect.succeed(false) }),
    );
    if (!authorized || !(yield* writeText(text))) {
      yield* runs.skipText(text.run, text.sequence + 1);
    }
  });

  const synchronizeAppend = Effect.fn("AliceRunControl.synchronizeAppend")(
    function* <A, E>(conversationId: AliceConversationId, commit: Effect.Effect<A, E>) {
      const text = textByConversation.get(conversationId);
      if (!text) return yield* commit;
      if (text.deltas.length) {
        yield* outbox.transaction(persistPendingText(text)).pipe(Effect.orDie);
        clearText(text);
        yield* runs.publish(conversationId);
      }
      const result = yield* commit;
      text.sequence = yield* runs.position(text.run).pipe(Effect.orDie);
      return result;
    },
    (effect) => textGate.withPermit(Effect.uninterruptible(effect)),
  );

  const stopRun = Effect.fn("AliceRunControl.stopRun")(
    function* (caller: AliceStore.AliceCaller, input: AliceStopRunInput) {
      const candidate = textByConversation.get(input.conversationId);
      const { result, replayed } = yield* store.stopRun(
        caller,
        input,
        candidate ? persistPendingText(candidate) : Effect.void,
      );
      if (!replayed) {
        if (candidate) {
          if (candidate.run.id === input.runId && result.run.status === "interrupted") {
            closeText(candidate);
          } else {
            clearText(candidate);
            candidate.sequence = yield* runs.position(candidate.run).pipe(Effect.orDie);
          }
        }
        if (result.run.status === "interrupted") {
          for (const controller of active.get(input.runId) ?? []) controller.abort();
        }
      }
      yield* runs.publish(input.conversationId);
      return result;
    },
    (effect) => textGate.withPermit(Effect.uninterruptible(effect)),
  );

  return {
    authorizeRun: gate.authorizeRun,
    fence,
    fenceRunning,
    prepareAction,
    startAction,
    signal,
    untilStopped,
    stopRun,
    synchronizeText: textGate.withPermit,
    synchronizeAppend,
    openText,
    pushText,
    flushText,
    flushOnTimer,
    liveText,
    livePosition,
    overlayText,
    writeText,
    closeText,
  };
});

export class AliceRunControl extends Context.Service<
  AliceRunControl,
  Effect.Success<typeof make>
>()("t3/alice/runtime/AliceRunControl") {}

export const layer = Layer.effect(AliceRunControl, make);
