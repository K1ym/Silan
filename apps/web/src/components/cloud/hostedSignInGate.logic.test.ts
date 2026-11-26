import { describe, expect, it } from "vite-plus/test";

import {
  isHostedSignInBypassPath,
  resolveHostedSignInGate,
  type HostedSignInGateInput,
} from "./hostedSignInGate.logic";

function baseInput(overrides: Partial<HostedSignInGateInput> = {}): HostedSignInGateInput {
  return {
    isHostedStatic: true,
    isElectron: false,
    cloudEnabled: true,
    pathname: "/",
    environmentsReady: true,
    environmentCount: 0,
    clerkLoaded: true,
    clerkSignedIn: false,
    clerkLoadFailed: false,
    ...overrides,
  };
}

describe("resolveHostedSignInGate", () => {
  it("shows full-page sign-in only on hosted static web when signed out with no computers", () => {
    expect(resolveHostedSignInGate(baseInput())).toBe("sign-in");
    expect(resolveHostedSignInGate(baseInput({ pathname: "/silan" }))).toBe("sign-in");
  });

  it("never shows a login wall on self-hosted web, local dev, desktop, or cloudless builds", () => {
    expect(resolveHostedSignInGate(baseInput({ isHostedStatic: false }))).toBe("app");
    expect(resolveHostedSignInGate(baseInput({ isElectron: true }))).toBe("app");
    expect(resolveHostedSignInGate(baseInput({ cloudEnabled: false }))).toBe("app");
  });

  it("enters the app once signed in or when a paired computer already exists", () => {
    expect(resolveHostedSignInGate(baseInput({ clerkSignedIn: true }))).toBe("app");
    expect(resolveHostedSignInGate(baseInput({ environmentCount: 1 }))).toBe("app");
  });

  it("waits in the quiet loading state while Clerk or environment catalog is still resolving", () => {
    expect(resolveHostedSignInGate(baseInput({ clerkLoaded: false }))).toBe("loading");
    expect(resolveHostedSignInGate(baseInput({ environmentsReady: false }))).toBe("loading");
  });

  it("falls through to the sign-in error state immediately when Clerk fails to load", () => {
    expect(
      resolveHostedSignInGate(
        baseInput({
          clerkLoaded: false,
          environmentsReady: false,
          clerkLoadFailed: true,
        }),
      ),
    ).toBe("sign-in");
  });

  it("bypasses the gate on guest, pairing, and CLI/agent approval routes", () => {
    for (const pathname of ["/guest", "/pair", "/connect", "/connect-agent", "/approve-agent"]) {
      expect(isHostedSignInBypassPath(pathname)).toBe(true);
      expect(resolveHostedSignInGate(baseInput({ pathname }))).toBe("app");
    }
    expect(isHostedSignInBypassPath("/settings/connections")).toBe(false);
  });
});
