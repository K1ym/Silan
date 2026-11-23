import type { CommandId } from "@t3tools/contracts";
import type { SilanConversationId, SilanRunId } from "@t3tools/contracts/silan/domain";
import {
  SilanAccessDeniedError,
  type SilanRunEvent,
  type SilanRunFailure,
  type SilanRunProjection,
  type SilanStopRunInput,
} from "@t3tools/contracts/silan/protocol";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Semaphore from "effect/Semaphore";

import * as SilanActionGate from "../execution/SilanActionGate.ts";
import * as SilanOutbox from "../foundation/SilanOutbox.ts";
import * as SilanRunStore from "../foundation/SilanRunStore.ts";
import * as SilanStore from "../foundation/SilanStore.ts";

const FLUSH_MILLIS = 75;
const FLUSH_BYTES = 4_096;

type TextDelta = Extract<SilanRunEvent, { type: "textDelta" }>;
type Run = SilanActionGate.SilanRunAuthority & { readonly id: SilanRunId };

interface RunText {
  readonly job: SilanOutbox.SilanJob;
  readonly run: Run;
  readonly ready: Queue.Queue<void>;
  readonly deltas: TextDelta[];
  sequence: number;
  pendingBytes: number;
  deadline: number;
}

const make = Effect.gen(function* () {
  const store = yield* SilanStore.SilanStore;
  const runs = yield* SilanRunStore.SilanRunStore;
  const outbox = yield* SilanOutbox.SilanOutbox;
  const gate = yield* SilanActionGate.SilanActionGate;
  const digest = yield* Digest.Digest;
  const encoder = new TextEncoder();
  const active = new Map<SilanRunId, Set<AbortController>>();
  const textByConversation = new Map<SilanConversationId, RunText>();
  const textGate = yield* Semaphore.make(1);

  const signal = Effect.fn("SilanRunControl.signal")(function* (runId: SilanRunId) {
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

  const fence = Effect.fn("SilanRunControl.fence")(function* (
    job: SilanOutbox.SilanJob,
    run: SilanActionGate.SilanRunAuthority & { readonly id: SilanRunId },
  ) {
    if (job.runId !== run.id || !(yield* outbox.owns(job))) {
      return yield* new SilanAccessDeniedError({});
    }
    return yield* gate.authorizeRun(run);
  });

  const fenceRunning = Effect.fn("SilanRunControl.fenceRunning")(function* (
    job: SilanOutbox.SilanJob,
    run: SilanActionGate.SilanRunAuthority & { readonly id: SilanRunId },
  ) {
    const owner = yield* fence(job, run);
    if (job.channel !== "foreground" || !(yield* runs.isRunning(run, job.lease))) {
      return yield* new SilanAccessDeniedError({});
    }
    return owner;
  });

  const prepareAction = Effect.fn("SilanRunControl.prepareAction")(function* (
    job: SilanOutbox.SilanJob,
    run: Run,
    input: Pick<SilanOutbox.SilanActionIntent, "commandId" | "tool" | "expectedRevision"> & {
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

  const startAction = Effect.fn("SilanRunControl.startAction")(function* (
    job: SilanOutbox.SilanJob,
    run: Run,
    commandId: CommandId,
  ) {
    const published = yield* outbox.transaction(
      Effect.gen(function* () {
        yield* fenceRunning(job, run);
        const started = yield* outbox.startAction(job, commandId);
        if (!started) return yield* new SilanAccessDeniedError({});
        if (!started.retryOf) return false;
        const recovered = yield* runs.recoveryForRun(job.runId);
        return recovered
          ? yield* runs.recordActivity(job.runId, job.lease, { kind: "recovery", recovered })
          : false;
      }),
    );
    if (published) yield* runs.publish(run.conversationId);
  });

  const openText = Effect.fn("SilanRunControl.openText")(function* (
    job: SilanOutbox.SilanJob,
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

  const writeText = Effect.fn("SilanRunControl.writeText")(function* (text: RunText) {
    if (!text.deltas.length) return true;
    let combined = "";
    const offsets: number[] = [];
    for (const delta of text.deltas) {
      if (combined.length) offsets.push(combined.length);
      combined += delta.text;
    }
    return yield* runs.append(text.run.id, text.job.lease, combined, offsets);
  });

  const flushLocked = Effect.fn("SilanRunControl.flushText")(function* (text: RunText) {
    if (!text.deltas.length) return;
    yield* outbox
      .transaction(
        Effect.gen(function* () {
          yield* fence(text.job, text.run);
          if (!(yield* writeText(text))) return yield* new SilanAccessDeniedError({});
        }),
      )
      .pipe(
        Effect.mapError((error): SilanRunFailure =>
          error._tag === "SilanAccessDeniedError" ? "accessChanged" : "modelFailed",
        ),
      );
    clearText(text);
    yield* runs.publish(text.run.conversationId);
  });

  const flushText = Effect.fn("SilanRunControl.flushPendingText")(function* (text: RunText) {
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

  const flushOnTimer = Effect.fn("SilanRunControl.flushOnTimer")(function* (text: RunText) {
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

  function liveText(conversationId: SilanConversationId, after: number) {
    const deltas = textByConversation.get(conversationId)?.deltas;
    if (!deltas?.length) return [];
    return deltas.slice(Math.max(0, after - deltas[0]!.sequence + 1));
  }

  function livePosition(conversationId: SilanConversationId, durablePosition: number) {
    return Math.max(
      durablePosition,
      textByConversation.get(conversationId)?.deltas.at(-1)?.sequence ?? 0,
    );
  }

  function overlayText<
    P extends {
      readonly runs?: readonly SilanRunProjection[];
      readonly runSequence?: number;
    },
  >(page: P, conversationId: SilanConversationId): P {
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

  const persistPendingText = Effect.fn("SilanRunControl.persistPendingText")(function* (
    text: RunText,
  ) {
    if (!text.deltas.length) return;
    const authorized = yield* fence(text.job, text.run).pipe(
      Effect.as(true),
      Effect.catchTags({ SilanAccessDeniedError: () => Effect.succeed(false) }),
    );
    if (!authorized || !(yield* writeText(text))) {
      yield* runs.skipText(text.run, text.sequence + 1);
    }
  });

  const synchronizeAppend = Effect.fn("SilanRunControl.synchronizeAppend")(
    function* <A, E>(conversationId: SilanConversationId, commit: Effect.Effect<A, E>) {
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

  const stopRun = Effect.fn("SilanRunControl.stopRun")(
    function* (caller: SilanStore.SilanCaller, input: SilanStopRunInput) {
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

export class SilanRunControl extends Context.Service<
  SilanRunControl,
  Effect.Success<typeof make>
>()("t3/silan/runtime/SilanRunControl") {}

export const layer = Layer.effect(SilanRunControl, make);
