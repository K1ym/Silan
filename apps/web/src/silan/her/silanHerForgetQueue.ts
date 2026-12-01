import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import { msg } from "gt-react";
import { useSyncExternalStore } from "react";

import { showSilanUndoToast } from "../../components/silan/silanUndoToast";
import { m } from "../../i18n/messages";
import { randomUUID } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { silan } from "../../state/silan";
import { createSilanHerForgetQueue, type SilanHerForgetPayload } from "./silanHer.logic";
import { silanOwnerUnderstandingQueryAtom } from "./silanHerQueries";

async function commitSilanHerForget(
  environmentId: EnvironmentId,
  payload: SilanHerForgetPayload,
): Promise<void> {
  if (payload.kind === "memory") {
    const res = await runAtomCommand(
      appAtomRegistry,
      silan.mutateMemory,
      {
        environmentId,
        input: {
          commandId: CommandId.make(randomUUID()),
          change: payload.change,
        },
      },
      { reportFailure: false },
    );
    appAtomRegistry.refresh(silan.memoryAtom(environmentId, null));
    if (res._tag === "Failure") {
      throw new Error(m(msg("Could not forget memory.")));
    }
    return;
  }

  const res = await runAtomCommand(
    appAtomRegistry,
    silan.mutateUnderstanding,
    {
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        change: payload.change,
      },
    },
    { reportFailure: false },
  );
  appAtomRegistry.refresh(
    silanOwnerUnderstandingQueryAtom({ environmentId, input: { environmentId } }),
  );
  if (res._tag === "Failure") {
    throw new Error(m(msg("Could not forget understanding.")));
  }
}

export const silanHerForgetQueue = createSilanHerForgetQueue({
  commitForget: commitSilanHerForget,
  openUndoToast: ({ itemKind, onUndo, onCommit }) =>
    showSilanUndoToast({
      message:
        itemKind === "memory"
          ? m(msg("Memory forgotten", { $context: "silan her undo toast" }))
          : m(msg("Understanding forgotten", { $context: "silan her undo toast" })),
      commitErrorTitle:
        itemKind === "memory"
          ? m(msg("Could not forget memory."))
          : m(msg("Could not forget understanding.")),
      durationMs: 5_000,
      onUndo,
      onCommit,
    }),
  unloadTarget: typeof window === "undefined" ? null : window,
});

export function useSilanHerHiddenForgetKeys(environmentId: EnvironmentId): ReadonlySet<string> {
  const subscribe = (listener: () => void) =>
    silanHerForgetQueue.subscribe(environmentId, listener);
  const getSnapshot = () => silanHerForgetQueue.getHiddenKeys(environmentId);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
