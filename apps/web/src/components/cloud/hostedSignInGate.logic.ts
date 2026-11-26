const HOSTED_SIGN_IN_BYPASS_PATHS = new Set([
  "/guest",
  "/pair",
  "/connect",
  "/connect-agent",
  "/approve-agent",
]);

export type HostedSignInGateMode = "app" | "loading" | "sign-in";

export interface HostedSignInGateInput {
  readonly isHostedStatic: boolean;
  readonly isElectron: boolean;
  readonly cloudEnabled: boolean;
  readonly pathname: string;
  readonly environmentsReady: boolean;
  readonly environmentCount: number;
  readonly clerkLoaded: boolean;
  readonly clerkSignedIn: boolean;
  readonly clerkLoadFailed: boolean;
}

export function isHostedSignInBypassPath(pathname: string): boolean {
  return HOSTED_SIGN_IN_BYPASS_PATHS.has(pathname);
}

/**
 * Only the hosted static web app (`app.silan.io` / `VITE_HOSTED_APP_CHANNEL`) gates
 * signed-out visitors with no paired computers behind the full-page sign-in screen.
 * Self-hosted web, local dev, and desktop builds never show a login wall.
 */
export function resolveHostedSignInGate(input: HostedSignInGateInput): HostedSignInGateMode {
  if (!input.isHostedStatic || input.isElectron || !input.cloudEnabled) {
    return "app";
  }

  if (isHostedSignInBypassPath(input.pathname)) {
    return "app";
  }

  if (input.environmentCount > 0 || input.clerkSignedIn) {
    return "app";
  }

  if (input.clerkLoadFailed) {
    return "sign-in";
  }

  if (!input.clerkLoaded || !input.environmentsReady) {
    return "loading";
  }

  return "sign-in";
}
