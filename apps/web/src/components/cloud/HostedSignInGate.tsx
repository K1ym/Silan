import { useAuth } from "@clerk/react";
import { useLocation } from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";

import {
  enterHostedPreview,
  exitHostedPreview,
  useHostedPreviewDismissed,
} from "../../cloud/cloudAuthBridge";
import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { isElectron } from "../../env";
import { isHostedStaticApp } from "../../hostedPairing";
import { useEnvironments } from "../../state/environments";
import { useClerkLoadFailed } from "../clerk/clerkLoadFailure";
import { useT3ConnectAuthPrompt } from "../clerk/useT3ConnectAuthPrompt";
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
  const previewDismissed = useHostedPreviewDismissed();
  const { openAuthPrompt } = useT3ConnectAuthPrompt();

  // Clear stored browse-first choice once signed in so a future sign-out returns to the cover.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears localStorage preview flag when Clerk auth transitions to signed in
  useEffect(() => {
    if (isSignedIn && previewDismissed) {
      exitHostedPreview();
    }
  }, [isSignedIn, previewDismissed]);

  const onlineEnvironmentCount = environments.filter(
    (env) => env.connection.phase === "connected",
  ).length;
  const connectingEnvironmentCount = environments.filter(
    (env) => env.connection.phase === "connecting",
  ).length;

  const mode = resolveHostedSignInGate({
    isHostedStatic: isHostedStaticApp(),
    isElectron,
    cloudEnabled: hasCloudPublicConfig(),
    pathname,
    environmentsReady,
    onlineEnvironmentCount,
    connectingEnvironmentCount,
    clerkLoaded: isLoaded,
    clerkSignedIn: Boolean(isSignedIn),
    clerkLoadFailed: loadFailed,
    previewDismissed,
  });

  if (mode === "loading") {
    return <HostedAuthLoadingScreen />;
  }

  if (mode === "sign-in") {
    return (
      <HostedSignInPage
        loadFailed={loadFailed}
        onSignIn={openAuthPrompt}
        onBrowsePreview={enterHostedPreview}
      />
    );
  }

  return <>{children}</>;
}
