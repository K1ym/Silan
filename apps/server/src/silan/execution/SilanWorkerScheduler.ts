import { SilanWorkError } from "@t3tools/contracts/silan/work";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

const FOREGROUND_CONCURRENCY = 4;
const BACKGROUND_CONCURRENCY = 1;
const MAX_PAUSED_FOREGROUND = 4;
export const FOREGROUND_WORKERS = FOREGROUND_CONCURRENCY + MAX_PAUSED_FOREGROUND;

export type YieldForWork = <A, E, R>(
  work: Effect.Effect<A, E, R>,
) => Effect.Effect<A, E | SilanWorkError, R>;

const make = Effect.gen(function* () {
  const foreground = yield* Semaphore.make(FOREGROUND_CONCURRENCY);
  const background = yield* Semaphore.make(BACKGROUND_CONCURRENCY);
  const paused = yield* Semaphore.make(MAX_PAUSED_FOREGROUND);

  const withForeground = Effect.fn("SilanWorkerScheduler.withForeground")(
    <A, E, R>(
      run: (
        yieldForWork: YieldForWork,
        resumeForeground: Effect.Effect<void>,
      ) => Effect.Effect<A, E, R>,
    ) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          let permit: Scope.Closeable | undefined;
          const resumeForeground = Effect.uninterruptibleMask((resume) =>
            Effect.gen(function* () {
              if (permit) return;
              const next = yield* Scope.make();
              yield* resume(
                foreground.takeScoped(1).pipe(Effect.provideService(Scope.Scope, next)),
              ).pipe(Effect.onInterrupt(() => Scope.close(next, Exit.void)));
              permit = next;
            }),
          );
          const releaseForeground = Effect.suspend(() => {
            const held = permit;
            permit = undefined;
            return held ? Scope.close(held, Exit.void) : Effect.void;
          });
          const yieldForWork: YieldForWork = (work) =>
            paused
              .withPermitsIfAvailable(1)(
                Effect.uninterruptibleMask((resume) =>
                  Effect.gen(function* () {
                    yield* releaseForeground;
                    const result = yield* resume(work).pipe(Effect.result);
                    yield* resume(resumeForeground);
                    return yield* Effect.fromResult(result);
                  }),
                ),
              )
              .pipe(
                Effect.flatMap(
                  Option.match({
                    onNone: () => Effect.fail(new SilanWorkError({ reason: "failed" })),
                    onSome: Effect.succeed,
                  }),
                ),
              );
          return yield* restore(
            resumeForeground.pipe(Effect.andThen(run(yieldForWork, resumeForeground))),
          ).pipe(Effect.ensuring(releaseForeground));
        }),
      ),
  );

  return { withForeground, withBackground: background.withPermit };
});

export class SilanWorkerScheduler extends Context.Service<
  SilanWorkerScheduler,
  Effect.Success<typeof make>
>()("t3/silan/execution/SilanWorkerScheduler") {}

export const layer = Layer.effect(SilanWorkerScheduler, make);
