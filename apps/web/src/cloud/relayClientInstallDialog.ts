import {
  RelayClientInstallProgressStageSchema,
  type RelayClientInstallProgressEvent,
  type RelayClientInstallProgressStage,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

export class RelayClientInstallConfirmationConflictError extends Schema.TaggedError<RelayClientInstallConfirmationConflictError>()(
  "RelayClientInstallConfirmationConflictError",
  {
    requestedVersion: Schema.String,
    activeVersion: Schema.String,
    activeDialogStatus: Schema.Literals(["installing", "closing"]),
    activeInstallStage: Schema.optional(RelayClientInstallProgressStageSchema),
  },
) {
  override get message(): string {
    return `Cannot start relay client installation ${this.requestedVersion}; installation ${this.activeVersion} has dialog status ${this.activeDialogStatus}.`;
  }
}

export interface RelayClientInstallBeginOptions {
  readonly machineLabel?: string | undefined;
  readonly retry?: (() => void) | undefined;
}

export type RelayClientInstallDialogView =
  | {
      readonly status: "installing";
      readonly version: string;
      readonly stage: RelayClientInstallProgressStage;
      readonly machineLabel: string | null;
      readonly hiddenInBackground: boolean;
      readonly retry: (() => void) | null;
    }
  | {
      readonly status: "complete";
      readonly version: string;
      readonly machineLabel: string | null;
    }
  | {
      readonly status: "failed";
      readonly version: string;
      readonly machineLabel: string | null;
      readonly message: string;
      readonly retry: (() => void) | null;
    };

export type RelayClientInstallDialogState =
  | { readonly status: "idle" }
  | RelayClientInstallDialogView
  | {
      readonly status: "closing";
      readonly view: RelayClientInstallDialogView;
    };

const idleState: RelayClientInstallDialogState = { status: "idle" };
let state: RelayClientInstallDialogState = idleState;
const listeners = new Set<() => void>();

function publish(next: RelayClientInstallDialogState) {
  state = next;
  for (const listener of listeners) {
    listener();
  }
}

export function readRelayClientInstallDialogState(): RelayClientInstallDialogState {
  return state;
}

export function subscribeRelayClientInstallDialog(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function beginRelayClientInstall(
  version: string,
  options?: RelayClientInstallBeginOptions,
): void {
  if (state.status === "installing" || state.status === "closing") {
    const activeInstall = state.status === "closing" ? state.view : state;
    if (activeInstall.status === "installing") {
      throw new RelayClientInstallConfirmationConflictError({
        requestedVersion: version,
        activeVersion: activeInstall.version,
        activeDialogStatus: state.status,
        activeInstallStage: activeInstall.stage,
      });
    }
  }

  publish({
    status: "installing",
    version,
    stage: "checking",
    machineLabel: options?.machineLabel ?? null,
    hiddenInBackground: false,
    retry: options?.retry ?? pendingRetryHandler,
  });
}

export function reportRelayClientInstallProgress(event: RelayClientInstallProgressEvent): void {
  if (state.status !== "installing" || event.type !== "progress") {
    return;
  }
  publish({ ...state, stage: event.stage });
}

let pendingRetryHandler: (() => void) | null = null;

export function attachRelayClientInstallRetry(retry: (() => void) | null): void {
  pendingRetryHandler = retry;
  if (state.status === "installing" || state.status === "failed") {
    publish({ ...state, retry });
  }
}

export function hideRelayClientInstallInBackground(): void {
  if (state.status !== "installing") return;
  publish({ ...state, hiddenInBackground: true });
}

export function completeRelayClientInstall(machineLabel?: string | null): void {
  if (state.status !== "installing") return;
  publish({
    status: "complete",
    version: state.version,
    machineLabel: machineLabel ?? state.machineLabel,
  });
}

export function cancelRelayClientInstall(): void {
  if (state.status === "installing") {
    publish(idleState);
  }
}

export function failRelayClientInstall(message: string, retry?: (() => void) | null): void {
  if (state.status === "installing") {
    publish({
      status: "failed",
      version: state.version,
      machineLabel: state.machineLabel,
      message,
      retry: retry ?? state.retry,
    });
    return;
  }
  publish({
    status: "failed",
    version: "",
    machineLabel: null,
    message,
    retry: retry ?? null,
  });
}

export function dismissRelayClientInstallDialog(): void {
  if (state.status === "complete" || state.status === "failed") {
    publish({ status: "closing", view: state });
  }
}

export function completeRelayClientInstallDialogClose(): void {
  if (state.status === "closing") {
    publish(idleState);
  }
}

export function resetRelayClientInstallDialogForTests(): void {
  pendingRetryHandler = null;
  publish(idleState);
  listeners.clear();
}
