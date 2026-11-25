import {
  createEnvironmentQueryAtomFamily,
  createEnvironmentRpcCommand,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS, type EnvironmentId } from "@t3tools/contracts";
import type {
  SilanListUnderstandingResult,
  SilanReadError,
} from "@t3tools/contracts/silan/protocol";
import type { SilanListWorkResult } from "@t3tools/contracts/silan/work";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import { connectionAtomRuntime } from "../../connection/runtime";
import { silan } from "../../state/silan";

const listOwnerUnderstandingRpcCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-list-owner-understanding",
  tag: WS_METHODS.silanListUnderstanding,
});

const listOwnerWorkRpcCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-list-owner-work",
  tag: WS_METHODS.silanListWork,
});

export const silanOwnerUnderstandingQueryAtom = createEnvironmentQueryAtomFamily(
  connectionAtomRuntime,
  {
    label: "environment-data:silan:owner-understanding",
    staleTimeMs: 10_000,
    idleTtlMs: 5 * 60_000,
    refreshTrigger: ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
      Atom.make((get) => get(silan.stateAtom(environmentId)).understandingSequence),
    execute: Effect.fn("SilanHerClient.listOwnerUnderstanding")(function* (input: {
      readonly environmentId: EnvironmentId;
    }): Effect.fn.Return<
      SilanListUnderstandingResult,
      SilanReadError | Error,
      AtomRegistry.AtomRegistry
    > {
      const registry = yield* AtomRegistry.AtomRegistry;
      const res = yield* Effect.promise(() =>
        runAtomCommand(
          registry,
          listOwnerUnderstandingRpcCommand,
          { environmentId: input.environmentId, input: {} },
          { reportFailure: false },
        ),
      );
      if (AsyncResult.isSuccess(res)) {
        return res.value;
      }
      return yield* Effect.failCause(res.cause);
    }),
  },
);

export const silanOwnerWorkQueryAtom = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:silan:owner-work",
  staleTimeMs: 10_000,
  idleTtlMs: 5 * 60_000,
  refreshTrigger: ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
    Atom.make((get) => get(silan.stateAtom(environmentId)).workSequence),
  execute: Effect.fn("SilanHerClient.listOwnerWork")(function* (input: {
    readonly environmentId: EnvironmentId;
  }): Effect.fn.Return<
    typeof SilanListWorkResult.Type,
    SilanReadError | Error,
    AtomRegistry.AtomRegistry
  > {
    const registry = yield* AtomRegistry.AtomRegistry;
    const res = yield* Effect.promise(() =>
      runAtomCommand(
        registry,
        listOwnerWorkRpcCommand,
        { environmentId: input.environmentId, input: { limit: 100 } },
        { reportFailure: false },
      ),
    );
    if (AsyncResult.isSuccess(res)) {
      return res.value;
    }
    return yield* Effect.failCause(res.cause);
  }),
});
