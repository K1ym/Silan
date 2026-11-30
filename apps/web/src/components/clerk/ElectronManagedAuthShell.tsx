import { passkeys } from "@clerk/electron/passkeys";
import { ClerkProvider } from "@clerk/electron/react";
import type { ReactNode } from "react";

import { ManagedRelayAuthProvider } from "../../cloud/managedAuth";
import { isClerkPasskeysEnabled } from "../../cloud/publicConfig";
import { clerkAppearance } from "./clerkAppearance";
import { useClerkLocalization } from "./clerkLocalization";

/** Load only lazily inside desktop; clerk-js is statically bundled and would otherwise enter every
 * client's startup graph. */
export default function ElectronManagedAuthShell({
  publishableKey,
  children,
}: {
  readonly publishableKey: string;
  readonly children: ReactNode;
}) {
  const localization = useClerkLocalization();
  return (
    <ClerkProvider
      appearance={clerkAppearance}
      localization={localization}
      publishableKey={publishableKey}
      {...(isClerkPasskeysEnabled() ? { passkeys } : {})}
    >
      <ManagedRelayAuthProvider>{children}</ManagedRelayAuthProvider>
    </ClerkProvider>
  );
}
