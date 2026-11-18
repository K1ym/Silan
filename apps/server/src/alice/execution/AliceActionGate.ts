import type { AuthSessionId } from "@t3tools/contracts";
import { AliceAccessDeniedError } from "@t3tools/contracts/alice/protocol";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type { AliceRunScope } from "../foundation/AliceRunStore.ts";
import * as AliceStore from "../foundation/AliceStore.ts";

export type AliceRunAuthority = AliceRunScope & {
  readonly sessionId: AuthSessionId;
  readonly epoch: number;
};

const make = Effect.gen(function* () {
  const store = yield* AliceStore.AliceStore;

  const authorizeRun = Effect.fn("AliceActionGate.authorizeRun")(function* (
    run: AliceRunAuthority,
  ) {
    const owner = yield* store.resolveRunOwner(run.sessionId);
    if (
      owner.environmentId !== run.environmentId ||
      owner.ownerScope !== run.ownerScope ||
      !(yield* store.checkRunEpoch(owner, run.epoch))
    ) {
      return yield* new AliceAccessDeniedError({});
    }
    return owner;
  });

  return {
    authorizeRun,
    authorizeClient: Effect.fn("AliceActionGate.authorizeClient")(store.resolveOwnerPrincipal),
  };
});

export class AliceActionGate extends Context.Service<
  AliceActionGate,
  Effect.Success<typeof make>
>()("t3/alice/execution/AliceActionGate") {}

export const layer = Layer.effect(AliceActionGate, make);
