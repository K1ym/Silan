import { DownloadIcon } from "lucide-react";
import { msg, T, useGT, useMessages } from "gt-react";
import { useSyncExternalStore } from "react";
import type { RelayClientInstallProgressStage } from "@t3tools/contracts";

import {
  completeRelayClientInstallDialogClose,
  readRelayClientInstallDialogState,
  subscribeRelayClientInstallDialog,
} from "../../cloud/relayClientInstallDialog";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";

const installSteps: ReadonlyArray<{
  readonly stage: RelayClientInstallProgressStage;
  readonly label: string;
}> = [
  { stage: "checking", label: msg("Checking current installation") },
  { stage: "waiting_for_lock", label: msg("Waiting for installer") },
  { stage: "downloading", label: msg("Downloading secure connection component") },
  { stage: "verifying", label: msg("Verifying download") },
  { stage: "installing", label: msg("Installing secure connection component") },
  { stage: "validating", label: msg("Validating executable") },
  { stage: "activating", label: msg("Activating installation") },
];

export function RelayClientInstallDialog() {
  const state = useSyncExternalStore(
    subscribeRelayClientInstallDialog,
    readRelayClientInstallDialogState,
    readRelayClientInstallDialogState,
  );
  const gt = useGT();
  const m = useMessages();
  const view = state.status === "closing" ? state.view : state;
  const isInstalling = view.status === "installing";
  const activeStepIndex = isInstalling
    ? installSteps.findIndex(({ stage }) => stage === view.stage)
    : -1;
  const activeStep = installSteps[activeStepIndex];

  return (
    <Dialog
      open={state.status === "installing"}
      onOpenChangeComplete={(open) => {
        if (!open) {
          completeRelayClientInstallDialogClose();
        }
      }}
    >
      <DialogPopup className="max-w-md" showCloseButton={false}>
        <DialogHeader>
          <div className="flex size-9 items-center justify-center rounded-lg border border-border/70 bg-muted/60">
            <DownloadIcon aria-hidden className="size-4.5 text-muted-foreground" />
          </div>
          <DialogTitle>{gt("Preparing secure connection component…")}</DialogTitle>
          <DialogDescription>
            {gt("Silan is preparing this machine for secure access through Silan Connect.")}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel scrollFade={false}>
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-3 text-sm">
              <p aria-live="polite" className="font-medium text-foreground">
                {activeStep ? m(activeStep.label) : null}
              </p>
              <p className="shrink-0 tabular-nums text-muted-foreground">
                {gt("{step} of {total}", {
                  step: Math.max(activeStepIndex + 1, 1),
                  total: installSteps.length,
                })}
              </p>
            </div>
            <progress
              aria-label={gt("Secure connection component installation progress")}
              className="h-2 w-full appearance-none overflow-hidden rounded-full bg-muted [&::-moz-progress-bar]:rounded-full [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:rounded-full [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-primary"
              max={installSteps.length}
              value={Math.max(activeStepIndex + 1, 1)}
            />
            <p className="text-xs leading-relaxed text-muted-foreground">
              <T>Keep Silan open while the secure connection component is prepared.</T>
            </p>
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
