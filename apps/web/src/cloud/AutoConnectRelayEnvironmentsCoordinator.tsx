import { useAuth } from "@clerk/react";
import {
  RelayConnectionRegistration,
  RelayConnectionTarget,
} from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect, useEffectEvent, useRef } from "react";

import { environmentCatalog } from "~/connection/catalog";
import {
  useEnvironments,
  usePrimaryEnvironmentId,
  useRelayEnvironmentDiscovery,
} from "~/state/environments";
import { relayEnvironmentDiscovery } from "~/state/relay";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  readDismissedAutoConnectIds,
  selectAutoConnectRelayEnvironments,
} from "./autoConnectEnvironments.logic";
import { hasCloudPublicConfig } from "./publicConfig";

const AUTO_SYNC_REFRESH_INTERVAL_MS = 60_000;

export function AutoConnectRelayEnvironmentsCoordinator() {
  if (!hasCloudPublicConfig()) return null;

  return <ConfiguredAutoConnectRelayEnvironmentsCoordinator />;
}

function ConfiguredAutoConnectRelayEnvironmentsCoordinator() {
  const { isLoaded, isSignedIn, userId } = useAuth({ treatPendingAsSignedOut: false });
  const { environments, isReady: environmentsReady } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const discovery = useRelayEnvironmentDiscovery();
  const registerEnvironment = useAtomCommand(environmentCatalog.register, {
    reportFailure: false,
  });
  const refreshRelayEnvironments = useAtomCommand(relayEnvironmentDiscovery.refresh, {
    reportFailure: false,
  });

  const activeAccount = isLoaded && isSignedIn && userId ? userId : null;
  const attemptedByAccountRef = useRef<{
    accountId: string | null;
    ids: Set<EnvironmentId>;
  }>({ accountId: null, ids: new Set() });

  const refreshWhenVisible = useEffectEvent(() => {
    if (
      activeAccount === null ||
      discovery.refreshing ||
      discovery.offline ||
      document.visibilityState !== "visible"
    ) {
      return;
    }
    void refreshRelayEnvironments();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes relay discovery on sign-in and polls while visible so newly added account devices sync automatically
  useEffect(() => {
    if (activeAccount === null) return;
    if (!discovery.listed && !discovery.refreshing && !discovery.offline) {
      void refreshRelayEnvironments();
    }
    const interval = window.setInterval(() => refreshWhenVisible(), AUTO_SYNC_REFRESH_INTERVAL_MS);
    return () => window.clearInterval(interval);
  }, [
    activeAccount,
    discovery.listed,
    discovery.refreshing,
    discovery.offline,
    refreshRelayEnvironments,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers newly discovered compatible same-account environments into the local connection catalog
  useEffect(() => {
    if (attemptedByAccountRef.current.accountId !== activeAccount) {
      attemptedByAccountRef.current = { accountId: activeAccount, ids: new Set() };
    }
    if (activeAccount === null || !environmentsReady) return;
    const attempted = attemptedByAccountRef.current.ids;
    const savedEnvironmentIds = new Set(environments.map((env) => env.environmentId));
    const dismissedEnvironmentIds = readDismissedAutoConnectIds(activeAccount);
    const candidates = selectAutoConnectRelayEnvironments({
      discovered: discovery.environments,
      savedEnvironmentIds,
      primaryEnvironmentId,
      dismissedEnvironmentIds,
      attemptedEnvironmentIds: attempted,
    });
    for (const environment of candidates) {
      attempted.add(environment.environmentId);
      void registerEnvironment(
        new RelayConnectionRegistration({
          target: new RelayConnectionTarget({
            environmentId: environment.environmentId,
            label: environment.label,
          }),
        }),
      );
    }
  }, [
    activeAccount,
    environmentsReady,
    discovery.environments,
    environments,
    primaryEnvironmentId,
    registerEnvironment,
  ]);

  return null;
}
