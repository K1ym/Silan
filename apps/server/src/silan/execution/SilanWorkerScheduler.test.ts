import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";

import * as SilanWorkerScheduler from "./SilanWorkerScheduler.ts";

it.effect("reacquires foreground capacity before continuing after a Work timeout", () =>
  Effect.gen(function* () {
    const scheduler = yield* SilanWorkerScheduler.SilanWorkerScheduler;
    const reading = yield* Deferred.make<void>();
    const resumed = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const busy = yield* Queue.unbounded<void>();
    const running = yield* scheduler
      .withForeground((yieldForWork, resumeForeground) =>
        Effect.gen(function* () {
          const outcome = yield* yieldForWork(
            Deferred.succeed(reading, undefined).pipe(Effect.andThen(Effect.never)),
          ).pipe(Effect.timeoutOption("30 seconds"));
          expect(outcome._tag).toBe("None");
          yield* resumeForeground;
          yield* Deferred.succeed(resumed, undefined);
        }),
      )
      .pipe(Effect.forkScoped);
    yield* Deferred.await(reading);
    const otherRuns = yield* Effect.forEach([1, 2, 3, 4], () =>
      scheduler
        .withForeground(() =>
          Queue.offer(busy, undefined).pipe(Effect.andThen(Deferred.await(release))),
        )
        .pipe(Effect.forkScoped),
    );
    yield* Queue.takeBetween(busy, otherRuns.length, otherRuns.length);
    yield* TestClock.adjust("30 seconds");
    expect(yield* Deferred.isDone(resumed)).toBe(false);
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(running);
    expect(yield* Deferred.isDone(resumed)).toBe(true);
  }).pipe(Effect.provide(SilanWorkerScheduler.layer)),
);
