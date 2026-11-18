import type { AliceRunId } from "@t3tools/contracts/alice/domain";
import { AliceAccessDeniedError, type AliceStopRunInput } from "@t3tools/contracts/alice/protocol";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as AliceActionGate from "../execution/AliceActionGate.ts";
import * as AliceOutbox from "../foundation/AliceOutbox.ts";
import * as AliceRunStore from "../foundation/AliceRunStore.ts";
import * as AliceStore from "../foundation/AliceStore.ts";

const make = Effect.gen(function* () {
  const store = yield* AliceStore.AliceStore;
  const runs = yield* AliceRunStore.AliceRunStore;
  const outbox = yield* AliceOutbox.AliceOutbox;
  const gate = yield* AliceActionGate.AliceActionGate;
  const active = new Map<AliceRunId, Set<AbortController>>();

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

  const stopRun = Effect.fn("AliceRunControl.stopRun")(function* (
    caller: AliceStore.AliceCaller,
    input: AliceStopRunInput,
  ) {
    const { result, replayed } = yield* store.stopRun(caller, input);
    if (!replayed && result.run.status === "interrupted") {
      yield* Effect.sync(() => {
        for (const controller of active.get(input.runId) ?? []) controller.abort();
      });
    }
    yield* runs.publish(input.conversationId);
    return result;
  }, Effect.uninterruptible);

  return { fence, fenceRunning, signal, stopRun };
});

export class AliceRunControl extends Context.Service<
  AliceRunControl,
  Effect.Success<typeof make>
>()("t3/alice/runtime/AliceRunControl") {}

export const layer = Layer.effect(AliceRunControl, make);
