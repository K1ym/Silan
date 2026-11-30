import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  isSilanComputerGated,
  resolveSilanUnconnectedNowMode,
  resolveSilanUnconnectedSkeletonCaption,
} from "./silanUnconnectedSidebar.logic";

describe("silanUnconnectedSidebar.logic", () => {
  it("gates computer-dependent entries only when resolveSilanSurfaceGate returns no-computer", () => {
    expect(isSilanComputerGated({ status: "offline", environmentId: null })).toBe(true);
    expect(isSilanComputerGated({ status: "loading", environmentId: null })).toBe(false);
    expect(isSilanComputerGated({ status: "select-environment" })).toBe(false);
    expect(
      isSilanComputerGated({
        status: "ready",
        modelConfigured: true,
        environmentId: EnvironmentId.make("env-1"),
      }),
    ).toBe(false);
    expect(
      isSilanComputerGated({
        status: "offline",
        environmentId: EnvironmentId.make("env-1"),
      }),
    ).toBe(false);
  });

  it("derives 3A sidebar Now mode from surface gate and Clerk auth state", () => {
    expect(
      resolveSilanUnconnectedNowMode({
        surfaceGate: "open",
        cloudEnabled: true,
        clerkLoaded: true,
        clerkSignedIn: false,
      }),
    ).toBe("connected");

    expect(
      resolveSilanUnconnectedNowMode({
        surfaceGate: "connecting",
        cloudEnabled: true,
        clerkLoaded: false,
        clerkSignedIn: false,
      }),
    ).toBe("connected");

    expect(
      resolveSilanUnconnectedNowMode({
        surfaceGate: "no-computer",
        cloudEnabled: true,
        clerkLoaded: true,
        clerkSignedIn: false,
      }),
    ).toBe("signed-out");

    expect(
      resolveSilanUnconnectedNowMode({
        surfaceGate: "no-computer",
        cloudEnabled: true,
        clerkLoaded: false,
        clerkSignedIn: false,
      }),
    ).toBe("signed-out");

    expect(
      resolveSilanUnconnectedNowMode({
        surfaceGate: "no-computer",
        cloudEnabled: true,
        clerkLoaded: true,
        clerkSignedIn: true,
      }),
    ).toBe("signed-in-no-computer");

    expect(
      resolveSilanUnconnectedNowMode({
        surfaceGate: "no-computer",
        cloudEnabled: false,
        clerkLoaded: false,
        clerkSignedIn: false,
      }),
    ).toBe("signed-in-no-computer");
  });

  it("picks the matching skeleton caption for signed-out vs signed-in offline sidebar", () => {
    expect(resolveSilanUnconnectedSkeletonCaption("signed-out")).toBe("connect-to-unlock");
    expect(resolveSilanUnconnectedSkeletonCaption("signed-in-no-computer")).toBe(
      "sync-when-online",
    );
  });
});
