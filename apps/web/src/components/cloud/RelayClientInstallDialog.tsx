import { AlertCircleIcon, CheckIcon } from "lucide-react";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { useSyncExternalStore } from "react";
import type { RelayClientInstallProgressStage } from "@t3tools/contracts";

import {
  completeRelayClientInstallDialogClose,
  dismissRelayClientInstallDialog,
  hideRelayClientInstallInBackground,
  readRelayClientInstallDialogState,
  subscribeRelayClientInstallDialog,
} from "../../cloud/relayClientInstallDialog";
import { usePrimaryEnvironment } from "../../state/environments";
import { Button } from "../ui/button";
import { Dialog, DialogPanel, DialogPopup } from "../ui/dialog";
import { Spinner } from "../ui/spinner";

const installSteps: ReadonlyArray<{
  readonly stage: RelayClientInstallProgressStage;
  readonly label: string;
  readonly percent: number;
}> = [
  { stage: "checking", label: msg("Checking local components…"), percent: 12 },
  { stage: "waiting_for_lock", label: msg("Waiting for setup to start…"), percent: 20 },
  { stage: "downloading", label: msg("Downloading secure connection component…"), percent: 44 },
  { stage: "verifying", label: msg("Verifying component integrity…"), percent: 68 },
  { stage: "installing", label: msg("Setting up secure connection component…"), percent: 82 },
  { stage: "validating", label: msg("Checking component readiness…"), percent: 92 },
  { stage: "activating", label: msg("Starting secure connection…"), percent: 98 },
];

export function RelayClientInstallDialog() {
  const state = useSyncExternalStore(
    subscribeRelayClientInstallDialog,
    readRelayClientInstallDialogState,
    readRelayClientInstallDialogState,
  );
  const primaryEnvironment = usePrimaryEnvironment();
  const gt = useGT();
  const m = useMessages();
  const view = state.status === "closing" ? state.view : state;
  const open =
    (state.status === "installing" && !state.hiddenInBackground) ||
    state.status === "complete" ||
    state.status === "failed";

  const activeStep =
    view.status === "installing"
      ? (installSteps.find(({ stage }) => stage === view.stage) ?? installSteps[0]!)
      : installSteps[0]!;
  const machineName =
    (view.status !== "idle" ? view.machineLabel : null) ??
    primaryEnvironment?.label ??
    gt("computer");

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          if (state.status === "installing") {
            hideRelayClientInstallInBackground();
          } else {
            dismissRelayClientInstallDialog();
          }
        }
      }}
      onOpenChangeComplete={(nextOpen) => {
        if (!nextOpen) {
          completeRelayClientInstallDialogClose();
        }
      }}
    >
      <DialogPopup className="max-w-md" showCloseButton={false}>
        <DialogPanel scrollFade={false}>
          {view.status === "complete" ? (
            <div className="flex flex-col overflow-hidden rounded-xl ring-1 ring-inset ring-silan-line">
              <div className="flex items-center gap-2 border-b border-silan-line bg-success/10 px-4 py-3 text-sm font-medium text-silan-ok-foreground">
                <CheckIcon aria-hidden className="size-3.5 shrink-0" strokeWidth={2.2} />
                <span>
                  <T>Secure connection ready</T>
                </span>
              </div>
              <div className="flex flex-col gap-2 px-4 py-3.5 text-xs leading-relaxed text-muted-foreground">
                <p className="text-sm font-medium text-foreground">
                  <T>
                    This <Var>{machineName}</Var> is online
                  </T>
                </p>
                <p>
                  <T>
                    Sign in with the same account on your other computers and it will show up in
                    your device list automatically.
                  </T>
                </p>
              </div>
              <div className="flex items-center justify-between gap-2 border-t border-silan-line bg-silan-mist/60 px-4 py-2.5">
                <span className="inline-flex items-center gap-1.5 text-2xs text-silan-ok-foreground">
                  <span aria-hidden className="size-2 rounded-full bg-silan-ok" />
                  <T>Online</T>
                </span>
                <Button size="xs" onClick={dismissRelayClientInstallDialog}>
                  <T>Done</T>
                </Button>
              </div>
            </div>
          ) : view.status === "failed" ? (
            <div className="flex flex-col overflow-hidden rounded-xl ring-1 ring-inset ring-silan-line">
              <div className="flex items-center gap-2 border-b border-silan-line bg-error-surface px-4 py-3 text-sm font-medium text-error-foreground">
                <AlertCircleIcon aria-hidden className="size-4 shrink-0" />
                <span>
                  <T>Couldn't set up secure connection</T>
                </span>
              </div>
              <div className="flex flex-col gap-2 px-4 py-3.5 text-xs leading-relaxed text-muted-foreground">
                <p className="text-foreground">
                  {view.message || gt("Network interrupted while downloading the component.")}
                </p>
                <p>
                  <T>
                    Local chats with Silan are unaffected. Click Retry once your connection is back.
                  </T>
                </p>
              </div>
              <div className="flex items-center justify-between gap-2 border-t border-silan-line bg-silan-mist/60 px-4 py-2.5">
                <button
                  type="button"
                  onClick={dismissRelayClientInstallDialog}
                  className="cursor-pointer text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <T>Later</T>
                </button>
                {view.retry ? (
                  <Button
                    size="xs"
                    onClick={() => {
                      const retry = view.retry;
                      dismissRelayClientInstallDialog();
                      completeRelayClientInstallDialogClose();
                      retry?.();
                    }}
                  >
                    <T>Retry</T>
                  </Button>
                ) : (
                  <Button size="xs" onClick={dismissRelayClientInstallDialog}>
                    <T>Close</T>
                  </Button>
                )}
              </div>
            </div>
          ) : (
            <div className="flex flex-col overflow-hidden rounded-xl ring-1 ring-inset ring-silan-line">
              <div className="flex items-center gap-2 border-b border-silan-line bg-silan-mist px-4 py-3 text-sm font-medium text-foreground">
                <span className="inline-flex shrink-0 text-primary">
                  <Spinner size="sm" />
                </span>
                <span>
                  <T>Preparing secure connection…</T>
                </span>
              </div>
              <div className="flex flex-col gap-2.5 px-4 py-3.5 text-xs leading-relaxed text-muted-foreground">
                <p>
                  <T>One-time setup on this computer. Takes about 15 seconds.</T>
                </p>
                <div
                  role="progressbar"
                  aria-label={gt("Secure connection setup progress")}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={activeStep.percent}
                  className="h-1.5 w-full overflow-hidden rounded-full bg-silan-row"
                >
                  <div
                    className="h-full rounded-full bg-silan-action transition-[width] duration-200 ease-out motion-reduce:transition-none"
                    style={{ width: `${activeStep.percent}%` }}
                  />
                </div>
                <div className="flex items-center justify-between gap-3 text-2xs text-muted-foreground">
                  <span aria-live="polite" className="truncate">
                    {m(activeStep.label)}
                  </span>
                  <span data-silan-mono="" className="shrink-0 tabular-nums">
                    {`${activeStep.percent}%`}
                  </span>
                </div>
              </div>
              <div className="flex items-center justify-between gap-2 border-t border-silan-line bg-silan-mist/60 px-4 py-2.5">
                <span className="text-2xs text-muted-foreground">
                  <T>You can keep chatting while this runs</T>
                </span>
                <button
                  type="button"
                  onClick={hideRelayClientInstallInBackground}
                  className="cursor-pointer text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <T>Hide in background</T>
                </button>
              </div>
            </div>
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
