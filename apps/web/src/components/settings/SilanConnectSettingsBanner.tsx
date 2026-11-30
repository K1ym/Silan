import { useAuth } from "@clerk/react";
import { AuthRelayReadScope, AuthRelayWriteScope, type EnvironmentId } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";

import { hasCloudPublicConfig } from "~/cloud/publicConfig";
import { usePrimaryEnvironment } from "~/state/environments";
import { useEnvironmentCanConfigureRelay, useEnvironmentScope } from "~/state/session";
import { retryClerkLoad, useClerkLoadFailed } from "../clerk/clerkLoadFailure";
import { useT3ConnectAuthPrompt } from "../clerk/useT3ConnectAuthPrompt";
import { SignInServiceUnreachableCard } from "../cloud/SilanConnectErrorCard";
import { Button } from "../ui/button";
import { CloudLinkRow } from "./SavedEnvironmentRows";
import { SettingsGroup } from "./SettingsGroup";

export function SilanConnectSettingsBanner({
  onOpenManualPairing,
}: {
  readonly onOpenManualPairing: () => void;
}) {
  const primaryEnvironment = usePrimaryEnvironment();
  const machineName = primaryEnvironment?.label ?? "";

  if (!hasCloudPublicConfig()) {
    return (
      <div className="space-y-1">
        <h2
          data-silan-settings-display=""
          className="text-2xl leading-tight font-medium text-foreground"
        >
          <T>Devices, remote access &amp; account</T>
        </h2>
        <p className="text-sm text-muted-foreground">
          <T>Connect your other computers using a pairing link or pairing code.</T>
        </p>
      </div>
    );
  }

  return (
    <ConfiguredSilanConnectSettingsBanner
      primaryEnvironmentId={primaryEnvironment?.environmentId ?? null}
      machineName={machineName}
      onOpenManualPairing={onOpenManualPairing}
    />
  );
}

function ConfiguredSilanConnectSettingsBanner({
  primaryEnvironmentId,
  machineName,
  onOpenManualPairing,
}: {
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly machineName: string;
  readonly onOpenManualPairing: () => void;
}) {
  const gt = useGT();
  const { isLoaded, isSignedIn } = useAuth({ treatPendingAsSignedOut: false });
  const loadFailed = useClerkLoadFailed();
  const { openAuthPrompt } = useT3ConnectAuthPrompt();
  const primaryEnvironment = usePrimaryEnvironment();
  const canReadRelay = useEnvironmentScope(primaryEnvironmentId, AuthRelayReadScope);
  const canWriteRelay = useEnvironmentScope(primaryEnvironmentId, AuthRelayWriteScope);
  const canConfigureRelay = useEnvironmentCanConfigureRelay(primaryEnvironmentId);
  const canManageRelay = canReadRelay && canWriteRelay && canConfigureRelay;
  const resolvedName = machineName || gt("computer");

  return (
    <div className="flex flex-col gap-4">
      <div className="space-y-1">
        <h2
          data-silan-settings-display=""
          className="text-2xl leading-tight font-medium text-foreground"
        >
          <T>Devices, remote access &amp; account</T>
        </h2>
        <p className="text-sm leading-relaxed text-muted-foreground">
          {isSignedIn ? (
            <T>
              Manage whether this computer can be reached from your other devices, and view
              computers on your account.
            </T>
          ) : (
            <T>
              Currently only using this <Var>{resolvedName}</Var> locally. Sign in or use a pairing
              code whenever you want to continue on another computer.
            </T>
          )}
        </p>
      </div>

      {loadFailed ? (
        <SignInServiceUnreachableCard
          onUsePairingCode={onOpenManualPairing}
          onRetry={retryClerkLoad}
        />
      ) : isLoaded && !isSignedIn ? (
        <div
          data-silan-connect-signed-out-card=""
          className="divide-y divide-silan-line rounded-xl bg-silan-mist px-4.5 py-1"
        >
          <div className="flex min-h-14 flex-wrap items-center justify-between gap-3 py-3">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-foreground">
                <T>Sign in to connect across devices</T>
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                <T>
                  Optional. Local use works without signing in. Supports email code, GitHub, and
                  Google.
                </T>
              </p>
            </div>
            <Button size="sm" onClick={() => openAuthPrompt()}>
              <T>Sign in</T>
            </Button>
          </div>
          <div className="flex min-h-14 flex-wrap items-center justify-between gap-3 py-3">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-foreground">
                <T>Connect a computer manually</T>
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                <T>
                  Paste a pairing link, or enter another computer&apos;s address and pairing code.
                </T>
              </p>
            </div>
            <Button size="sm" variant="secondary" onClick={onOpenManualPairing}>
              <T>Enter pairing code…</T>
            </Button>
          </div>
        </div>
      ) : isSignedIn && primaryEnvironmentId !== null && (canReadRelay || canManageRelay) ? (
        <SettingsGroup>
          <CloudLinkRow
            environmentId={primaryEnvironmentId}
            machineLabel={resolvedName}
            canReadRelay={canReadRelay}
            canManageRelay={canManageRelay}
            connectDeviceApproval={
              primaryEnvironment?.serverConfig?.settings.requireConnectDeviceApproval === undefined
                ? null
                : {
                    required: primaryEnvironment.serverConfig.settings.requireConnectDeviceApproval,
                    canManage: canManageRelay,
                  }
            }
          />
        </SettingsGroup>
      ) : null}
    </div>
  );
}
