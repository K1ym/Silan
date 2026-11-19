import type { AliceRunId } from "@t3tools/contracts/alice/domain";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";

type HookEvent = { readonly runId: AliceRunId } & (
  | { readonly phase: "preTool" | "postTool"; readonly tool: string }
  | { readonly phase: "turnEnd"; readonly turn: number }
  | { readonly phase: "runEnd"; readonly status: "completed" | "failed" | "interrupted" }
);
type Hook = (event: HookEvent) => Effect.Effect<void, Error>;

const make = () => {
  const hooks = new Map<HookEvent["phase"], Map<string, Hook>>();
  const register = Effect.fn("AliceHooks.register")(function (
    phase: HookEvent["phase"],
    name: string,
    hook: Hook,
  ) {
    return Effect.sync(() => {
      const phaseHooks = hooks.get(phase) ?? new Map<string, Hook>();
      phaseHooks.set(name, hook);
      hooks.set(phase, phaseHooks);
    });
  });
  const emit = Effect.fn("AliceHooks.emit")(function* (event: HookEvent) {
    const entries = hooks.get(event.phase);
    if (!entries) return;
    for (const [name, hook] of Array.from(entries)) {
      const result = yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          // A timeout can leave a hook's cleanup running without delaying the run.
          const fiber = yield* Effect.suspend(() => hook(event)).pipe(
            Effect.interruptible,
            Effect.forkDetach({ startImmediately: true }),
          );
          return yield* restore(Fiber.await(fiber).pipe(Effect.timeoutOption("1 second"))).pipe(
            Effect.ensuring(Fiber.interrupt(fiber).pipe(Effect.forkDetach, Effect.asVoid)),
          );
        }),
      );
      if (result._tag === "None" || result.value._tag === "Failure") {
        yield* Effect.logWarning("Alice hook skipped", {
          name,
          phase: event.phase,
          reason: result._tag === "None" ? "timeout" : "failure",
        });
      }
    }
  });
  return { register, emit };
};

export class AliceHooks extends Context.Service<AliceHooks, ReturnType<typeof make>>()(
  "t3/alice/runtime/AliceHooks",
) {}

export const layer = Layer.sync(AliceHooks, make);
