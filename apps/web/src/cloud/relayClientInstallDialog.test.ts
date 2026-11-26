import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  RelayClientInstallConfirmationConflictError,
  attachRelayClientInstallRetry,
  beginRelayClientInstall,
  cancelRelayClientInstall,
  completeRelayClientInstall,
  completeRelayClientInstallDialogClose,
  dismissRelayClientInstallDialog,
  failRelayClientInstall,
  hideRelayClientInstallInBackground,
  readRelayClientInstallDialogState,
  reportRelayClientInstallProgress,
  resetRelayClientInstallDialogForTests,
} from "./relayClientInstallDialog";

describe("relay client install dialog coordinator", () => {
  beforeEach(() => {
    resetRelayClientInstallDialogForTests();
  });

  it("rejects concurrent installation with the active install state", () => {
    beginRelayClientInstall("2026.10.0");
    reportRelayClientInstallProgress({ type: "progress", stage: "downloading" });

    let error: unknown;
    try {
      beginRelayClientInstall("2026.11.0");
    } catch (cause) {
      error = cause;
    }

    expect(error).toBeInstanceOf(RelayClientInstallConfirmationConflictError);
    expect(error).toMatchObject({
      requestedVersion: "2026.11.0",
      activeVersion: "2026.10.0",
      activeDialogStatus: "installing",
      activeInstallStage: "downloading",
    });
    expect(error).not.toHaveProperty("cause");
    expect((error as Error).message).toBe(
      "Cannot start relay client installation 2026.11.0; installation 2026.10.0 has dialog status installing.",
    );
  });

  it("transitions through background hide, completion, failure with retry, and dismissal", () => {
    const retry = vi.fn();
    attachRelayClientInstallRetry(retry);
    beginRelayClientInstall("2026.11.0", { machineLabel: "MacBook Pro" });
    hideRelayClientInstallInBackground();
    expect(readRelayClientInstallDialogState()).toMatchObject({
      status: "installing",
      hiddenInBackground: true,
      machineLabel: "MacBook Pro",
    });

    completeRelayClientInstall();
    expect(readRelayClientInstallDialogState()).toMatchObject({
      status: "complete",
      machineLabel: "MacBook Pro",
    });

    dismissRelayClientInstallDialog();
    completeRelayClientInstallDialogClose();
    expect(readRelayClientInstallDialogState()).toEqual({ status: "idle" });

    beginRelayClientInstall("2026.11.0");
    failRelayClientInstall("Network interrupted");
    const failed = readRelayClientInstallDialogState();
    expect(failed).toMatchObject({
      status: "failed",
      message: "Network interrupted",
    });
    if (failed.status === "failed") {
      failed.retry?.();
    }
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("resets an interrupted installation so a later retry can start cleanly", () => {
    beginRelayClientInstall("2026.10.4");
    reportRelayClientInstallProgress({ type: "progress", stage: "downloading" });

    cancelRelayClientInstall();
    expect(readRelayClientInstallDialogState()).toEqual({ status: "idle" });

    beginRelayClientInstall("2026.10.4");
    expect(readRelayClientInstallDialogState()).toMatchObject({
      status: "installing",
      stage: "checking",
    });
  });
});
