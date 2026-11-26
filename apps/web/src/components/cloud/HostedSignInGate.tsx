import { useAuth } from "@clerk/react";
import { useLocation } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { isElectron } from "../../env";
import { isHostedStaticApp } from "../../hostedPairing";
import { useEnvironments } from "../../state/environments";
import { useClerkLoadFailed } from "../clerk/clerkLoadFailure";
import { HostedAuthLoadingScreen, HostedSignInPage } from "./HostedSignInPage";
import { resolveHostedSignInGate } from "./hostedSignInGate.logic";

/**
 * Full-page auth gate rendered only on the hosted static web channel (`app.silan.io`).
 * Lazy-loaded from `__root.tsx` so local, self-hosted, and desktop builds never bundle Clerk here.
 */
export default function HostedSignInGate({ children }: { readonly children: ReactNode }) {
  const pathname = useLocation({ select: (location) => location.pathname });
  const { isLoaded, isSignedIn } = useAuth({ treatPendingAsSignedOut: false });
  const loadFailed = useClerkLoadFailed();
  const { environments, isReady: environmentsReady } = useEnvironments();

  const mode = resolveHostedSignInGate({
    isHostedStatic: isHostedStaticApp(),
    isElectron,
    cloudEnabled: hasCloudPublicConfig(),
    pathname,
    environmentsReady,
    environmentCount: environments.length,
    clerkLoaded: isLoaded,
    clerkSignedIn: Boolean(isSignedIn),
    clerkLoadFailed: loadFailed,
  });

  if (mode === "loading") {
    return <HostedAuthLoadingScreen />;
  }

  if (mode === "sign-in") {
    return <HostedSignInPage loadFailed={loadFailed} />;
  }

  return <>{children}</>;
}
