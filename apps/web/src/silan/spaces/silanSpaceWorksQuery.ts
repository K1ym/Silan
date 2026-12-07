import {
  createEnvironmentQueryAtomFamily,
  createEnvironmentRpcCommand,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS, type EnvironmentId } from "@t3tools/contracts";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import type { SilanReadError } from "@t3tools/contracts/silan/protocol";
import type { SilanListWorkResult } from "@t3tools/contracts/silan/work";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import { connectionAtomRuntime } from "../../connection/runtime";
import { silan } from "../../state/silan";

const listSpaceWorkRpcCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-list-space-work",
  tag: WS_METHODS.silanListWork,
});

export const silanSpaceWorksQueryAtom = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:silan:space-works",
  staleTimeMs: 10_000,
  idleTtlMs: 5 * 60_000,
  refreshTrigger: ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
    Atom.make((get) => get(silan.stateAtom(environmentId)).workSequence),
  execute: Effect.fn("SilanSpacesClient.listSpaceWork")(function* (input: {
    readonly environmentId: EnvironmentId;
    readonly spaceId: SilanSpaceId;
    readonly limit?: number | undefined;
  }): Effect.fn.Return<
    typeof SilanListWorkResult.Type,
    SilanReadError | Error,
    AtomRegistry.AtomRegistry
  > {
    const registry = yield* AtomRegistry.AtomRegistry;
    const res = yield* Effect.promise(() =>
      runAtomCommand(
        registry,
        listSpaceWorkRpcCommand,
        {
          environmentId: input.environmentId,
          input: {
            spaceId: input.spaceId,
            limit: input.limit ?? 50,
          },
        },
        { reportFailure: false },
      ),
    );
    if (AsyncResult.isSuccess(res)) {
      return res.value;
    }
    return yield* Effect.failCause(res.cause);
  }),
});
