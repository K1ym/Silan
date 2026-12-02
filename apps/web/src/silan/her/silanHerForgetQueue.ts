import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import { msg } from "gt-react";
import { useSyncExternalStore } from "react";

import { showSilanUndoToast } from "../../components/silan/silanUndoToast";
import { m } from "../../i18n/messages";
import { randomUUID } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { createSilanHerForgetQueue, type SilanHerForgetPayload } from "./silanHer.logic";
import { mutateMemoryEntryRpcCommand } from "./silanHerQueries";

async function commitSilanHerForget(
  environmentId: EnvironmentId,
  payload: SilanHerForgetPayload,
): Promise<void> {
  const res = await runAtomCommand(
    appAtomRegistry,
    mutateMemoryEntryRpcCommand,
    {
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        change: {
          action: "forget",
          memoryId: payload.memoryId,
          expectedRevision: payload.expectedRevision,
        },
      },
    },
    { reportFailure: false },
  );
  if (res._tag === "Failure") {
    throw new Error(m(msg("Could not forget memory.")));
  }
}

export const silanHerForgetQueue = createSilanHerForgetQueue({
  commitForget: commitSilanHerForget,
  openUndoToast: ({ count, onUndo, onCommit }) =>
    showSilanUndoToast({
      message:
        count === 1
          ? m(msg("Memory forgotten", { $context: "silan her undo toast" }))
          : m(msg("Forgot {count} memories", { count, $context: "silan her undo toast" })),
      commitErrorTitle: m(msg("Could not forget memory.")),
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
