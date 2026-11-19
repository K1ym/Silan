import type { OrchestrationV2Run } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import type { AliceOutbox } from "../foundation/AliceOutbox.ts";
import type { AliceRunStore } from "../foundation/AliceRunStore.ts";

export const recoverRuns = Effect.fn("AliceRecovery.recoverRuns")(function* (
  runs: AliceRunStore["Service"],
  outbox: AliceOutbox["Service"],
) {
  yield* outbox.transaction(
    Effect.gen(function* () {
      const classified = yield* outbox.recoverActions();
      yield* runs.recover(classified);
      yield* outbox.recover();
    }),
  );
});

export function isLiveWorkRun(status: OrchestrationV2Run["status"]) {
  return (
    status === "preparing" ||
    status === "queued" ||
    status === "starting" ||
    status === "running" ||
    status === "waiting"
  );
}
