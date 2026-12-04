import {
  createEnvironmentQueryAtomFamily,
  createEnvironmentRpcCommand,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS, type EnvironmentId } from "@t3tools/contracts";
import type { SilanAccessDeniedError } from "@t3tools/contracts/silan/protocol";
import type {
  SilanListAgendaInput,
  SilanListAgendaResult,
} from "@t3tools/contracts/silan/temporal";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import { connectionAtomRuntime } from "../../../connection/runtime";
import { silan } from "../../../state/silan";

const listAgendaRpcCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-list-agenda",
  tag: WS_METHODS.silanListAgenda,
});

export const setMemoryTemporalRpcCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-set-memory-temporal",
  tag: WS_METHODS.silanSetMemoryTemporal,
});

export const mutateMemoryTemporalRpcCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-mutate-memory-temporal",
  tag: WS_METHODS.silanMutateMemoryTemporal,
});

export const exportAgendaIcsRpcCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "silan-export-agenda-ics",
  tag: WS_METHODS.silanExportAgendaIcs,
});

export interface SilanAgendaQueryInput {
  readonly environmentId: EnvironmentId;
  readonly filterKey: string;
  readonly params: SilanListAgendaInput;
}

export const silanAgendaQueryAtom = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:silan:agenda",
  staleTimeMs: 10_000,
  idleTtlMs: 5 * 60_000,
  refreshTrigger: ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
    Atom.make((get) => get(silan.stateAtom(environmentId)).memorySequence),
  execute: Effect.fn("SilanHerClient.listAgenda")(function* (
    input: SilanAgendaQueryInput,
  ): Effect.fn.Return<
    SilanListAgendaResult,
    SilanAccessDeniedError | Error,
    AtomRegistry.AtomRegistry
  > {
    const registry = yield* AtomRegistry.AtomRegistry;
    const res = yield* Effect.promise(() =>
      runAtomCommand(
        registry,
        listAgendaRpcCommand,
        { environmentId: input.environmentId, input: input.params },
        { reportFailure: false },
      ),
    );
    if (AsyncResult.isSuccess(res)) {
      return res.value;
    }
    return yield* Effect.failCause(res.cause);
  }),
});

export const silanNowAgendaQueryAtom = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:silan:now-agenda",
  staleTimeMs: 15_000,
  idleTtlMs: 5 * 60_000,
  refreshTrigger: ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
    Atom.make((get) => get(silan.stateAtom(environmentId)).memorySequence),
  execute: Effect.fn("SilanNowClient.listAgenda")(function* (input: {
    readonly environmentId: EnvironmentId;
  }): Effect.fn.Return<
    SilanListAgendaResult,
    SilanAccessDeniedError | Error,
    AtomRegistry.AtomRegistry
  > {
    const registry = yield* AtomRegistry.AtomRegistry;
    const res = yield* Effect.promise(() =>
      runAtomCommand(
        registry,
        listAgendaRpcCommand,
        {
          environmentId: input.environmentId,
          input: {
            statuses: ["todo", "in_progress"],
            includeUndated: true,
            limit: 50,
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

export function downloadAgendaIcsFile(ics: string, filename = "silan-schedule.ics"): void {
  const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 0);
}
