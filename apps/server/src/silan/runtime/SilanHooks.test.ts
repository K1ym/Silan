import { assert, it } from "@effect/vitest";
import { SilanRunId } from "@t3tools/contracts/silan/domain";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import { SilanHooks, layer } from "./SilanHooks.ts";

it.effect("runs registered hooks in order and skips timed-out and failed hooks", () =>
  Effect.gen(function* () {
    const hooks = yield* SilanHooks;
    const seen: string[] = [];
    const ready = yield* Deferred.make<void>();
    const event = { phase: "preTool", runId: SilanRunId.make("run"), tool: "check" } as const;
    yield* hooks.register("preTool", "slow", () =>
      Effect.sync(() => seen.push("slow")).pipe(
        Effect.andThen(Deferred.succeed(ready, undefined)),
        Effect.andThen(Effect.never),
      ),
    );
    yield* hooks.register("preTool", "defect", () =>
      Effect.sync(() => {
        seen.push("defect");
        throw new Error("hook failed");
      }),
    );
    yield* hooks.register("postTool", "post", () => Effect.sync(() => void seen.push("post")));
    yield* hooks.register("preTool", "last", () => Effect.sync(() => void seen.push("last")));
    const running = yield* hooks.emit(event).pipe(Effect.forkScoped);
    yield* Deferred.await(ready);
    assert.deepEqual(seen, ["slow"]);
    yield* TestClock.adjust("1 second");
    yield* Fiber.join(running);
    yield* hooks.emit({ ...event, phase: "postTool" });
    assert.deepEqual(seen, ["slow", "defect", "last", "post"]);
  }).pipe(Effect.provide(layer)),
);
