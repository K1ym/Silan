import { useAuth } from "@clerk/react";
import {
  RelayConnectionRegistration,
  RelayConnectionTarget,
} from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { XIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";

import { environmentCatalog } from "~/connection/catalog";
import { rememberSilanRouteSelection } from "~/silan/shell/silanShellState";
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
import {
  dismissDeviceDiscoveryToast,
  pushDeviceDiscoveryToast,
  readDeviceDiscoveryToast,
  subscribeDeviceDiscoveryToast,
} from "./deviceDiscoveryToast";
import { hasCloudPublicConfig } from "./publicConfig";

const AUTO_SYNC_REFRESH_INTERVAL_MS = 60_000;
const DISCOVERY_TOAST_AUTO_DISMISS_MS = 8_000;

export function AutoConnectRelayEnvironmentsCoordinator() {
  if (!hasCloudPublicConfig()) {
    return <SilanDeviceDiscoveryToast />;
  }

  return (
    <>
      <ConfiguredAutoConnectRelayEnvironmentsCoordinator />
      <SilanDeviceDiscoveryToast />
    </>
  );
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
      ).then((result) => {
        if (result._tag === "Success") {
          pushDeviceDiscoveryToast({
            environmentId: environment.environmentId,
            label: environment.label,
          });
        }
      });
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

/**
 * Subtle auto-discovery toast (parts-spec §6):
 * - Desktop (>=640px): 340px card at bottom-right of main paper, 8s auto-dismiss.
 * - Narrow (<640px): compact single-line pill centered at top so it never covers the composer pill.
 */
function SilanDeviceDiscoveryToast() {
  const gt = useGT();
  const navigate = useNavigate();
  const toast = useSyncExternalStore(
    subscribeDeviceDiscoveryToast,
    readDeviceDiscoveryToast,
    readDeviceDiscoveryToast,
  );
  const [paused, setPaused] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-dismisses the subtle discovery toast after 8s unless hovered/focused
  useEffect(() => {
    if (toast === null || paused) return;
    const timer = window.setTimeout(() => {
      dismissDeviceDiscoveryToast(toast.environmentId);
    }, DISCOVERY_TOAST_AUTO_DISMISS_MS);
    return () => window.clearTimeout(timer);
  }, [toast, paused]);

  if (toast === null) return null;

  const switchToDevice = () => {
    dismissDeviceDiscoveryToast(toast.environmentId);
    rememberSilanRouteSelection({
      explicitEnvironmentId: toast.environmentId,
      resolvedEnvironmentId: toast.environmentId,
      conversationId: undefined,
    });
    void navigate({
      to: "/silan",
      search: { environmentId: toast.environmentId },
    });
  };

  return (
    <div
      role="status"
      aria-live="polite"
      data-silan-device-discovery-toast=""
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className="fixed z-50 rounded-xl bg-popover text-popover-foreground shadow-silan-overlay max-sm:top-3 max-sm:left-1/2 max-sm:w-[calc(100vw-24px)] max-sm:max-w-sm max-sm:-translate-x-1/2 max-sm:px-3 max-sm:py-2.5 sm:right-5 sm:bottom-5 sm:w-85 sm:p-3.5"
    >
      {/* Compact single-line layout on <640px narrow viewports */}
      <div className="flex items-center justify-between gap-2 sm:hidden">
        <span className="inline-flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground">
          <span aria-hidden className="size-2 shrink-0 rounded-full bg-silan-ok" />
          <span className="truncate">
            <T>
              New device online: <Var>{toast.label}</Var>
            </T>
          </span>
        </span>
        <button
          type="button"
          onClick={switchToDevice}
          className="shrink-0 cursor-pointer text-2xs font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring"
        >
          <T>Switch</T>
        </button>
      </div>

      {/* Full desktop card layout */}
      <div className="hidden flex-col gap-2 sm:flex">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span aria-hidden className="size-2 shrink-0 rounded-full bg-silan-ok" />
            <span className="truncate text-sm font-medium text-foreground">
              <T>
                New device online: <Var>{toast.label}</Var>
              </T>
            </span>
          </div>
          <button
            type="button"
            aria-label={gt("Dismiss")}
            onClick={() => dismissDeviceDiscoveryToast(toast.environmentId)}
            className="grid size-5 shrink-0 cursor-pointer place-items-center rounded text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <XIcon aria-hidden className="size-3.5" />
          </button>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          <T>Signed into the same account and added to your devices.</T>
        </p>
        <div className="flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={() => dismissDeviceDiscoveryToast(toast.environmentId)}
            className="cursor-pointer text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <T>Got it</T>
          </button>
          <button
            type="button"
            onClick={switchToDevice}
            className="cursor-pointer text-xs font-medium text-primary transition-colors hover:underline focus-visible:outline-2 focus-visible:outline-ring"
          >
            <T>Switch to it</T>
          </button>
        </div>
      </div>
    </div>
  );
}
