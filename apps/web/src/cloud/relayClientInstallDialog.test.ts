import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  RelayClientInstallConfirmationConflictError,
  beginRelayClientInstall,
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
});
