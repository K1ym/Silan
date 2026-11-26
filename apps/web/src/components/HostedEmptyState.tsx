import { useAuth, useClerk, useUser } from "@clerk/react";
import type { EnvironmentId } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { msg, T, useGT, Var } from "gt-react";
import {
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  HelpCircleIcon,
  Link2Icon,
  RefreshCwIcon,
} from "lucide-react";
import { useState } from "react";

import { DESKTOP_DOWNLOAD_URL } from "~/branding";
import { hasCloudPublicConfig } from "~/cloud/publicConfig";
import { isElectron } from "../env";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { isLocalEnvironmentDisabled } from "../localEnvironment";
import { SilanEmptyIllustration } from "../silan/silanEmptyIllustration";
import { useRelayEnvironmentDiscovery } from "../state/environments";
import { relayEnvironmentDiscovery } from "../state/relay";
import { useAtomCommand } from "../state/use-atom-command";
import { CloudEnvironmentConnectRows } from "./cloud/CloudEnvironmentConnectList";
import { SILAN_CONNECT_HELP_URL, SilanCornerWatermark } from "./cloud/hostedBrandMarks";
import { AddEnvironmentDialog } from "./settings/AddEnvironmentDialog";
import { Button } from "./ui/button";
import { SidebarInset } from "./ui/sidebar";
import { WorkspacePageHeader } from "./WorkspacePageHeader";
import "./cloud/hostedFourStates.css";

/** Home screen for the hosted app before any computer is added. */
export function HostedEmptyState() {
  const cloudEnabled = hasCloudPublicConfig();
  const localEnvironmentOff = isLocalEnvironmentDisabled();

  if (localEnvironmentOff) {
    return <LocalEnvironmentOffState />;
  }

  return cloudEnabled ? <CloudHostedEmptyState /> : <StandaloneHostedEmptyState />;
}

function LocalEnvironmentOffState() {
  const isPhone = useMediaQuery("(max-width: 639px)");

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-(--silan-paper)">
        <WorkspacePageHeader electron={isElectron} className="border-b border-border md:border-b-0">
          <span className="inline-flex h-6 items-center gap-1.5 rounded-full bg-silan-row px-2.5 text-2xs font-medium text-muted-foreground md:hidden">
            <span
              aria-hidden="true"
              className="size-1.5 shrink-0 rounded-full border border-muted-foreground/80"
            />
            <T>This computer is off</T>
          </span>
        </WorkspacePageHeader>

        <div className="scrollbar-gutter-both relative flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-5 py-8">
          <SilanCornerWatermark className="size-30 md:size-75" />
          <div className="relative z-10 flex w-full max-w-md flex-col items-center text-center">
            <SilanEmptyIllustration id="offline" maxWidthPx={isPhone ? 150 : 180} />
            <h1
              data-silan-wordmark=""
              className="mt-2.5 text-xl font-medium tracking-tight text-foreground sm:text-2xl"
            >
              <T>This computer is off</T>
            </h1>
            <p className="mt-2 max-w-md text-xs leading-relaxed text-muted-foreground sm:text-sm">
              <T>Turn it back on, or connect a different computer.</T>
            </p>
            <div className="mt-5">
              <Button render={<Link to="/settings/connections" />} size="sm">
                <T>Open Environments</T>
              </Button>
            </div>
          </div>
        </div>
      </div>
    </SidebarInset>
  );
}

function CloudHostedEmptyState() {
  const { isSignedIn } = useAuth({ treatPendingAsSignedOut: false });
  const { user } = useUser();
  const clerk = useClerk();
  const discovery = useRelayEnvironmentDiscovery();
  const refreshRelayEnvironments = useAtomCommand(relayEnvironmentDiscovery.refresh, {
    reportFailure: false,
  });

  // Adding the first computer unmounts this screen. Wait for all health checks
  // so every compatible registration is queued before that happens.
  const [autoAddedComputers] = useState(() => new Set<EnvironmentId>());
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<EnvironmentId>>(() => new Set());
  const discovered = [...discovery.environments.values()];
  const discoverySettled =
    discovered.length > 0 && discovered.every(({ availability }) => availability !== "checking");

  const accountEmail = isSignedIn
    ? (user?.primaryEmailAddress?.emailAddress ?? user?.fullName ?? user?.username ?? null)
    : null;

  return (
    <HostedEmptyStateFrame
      accountEmail={accountEmail}
      command="silan connect"
      refreshing={discovery.refreshing}
      onRefresh={() => void refreshRelayEnvironments()}
      onSwitchAccount={isSignedIn ? () => void clerk.signOut() : undefined}
      discoveredSlot={
        isSignedIn ? (
          <div className="mt-4 w-full space-y-2 text-left empty:mt-0">
            <CloudEnvironmentConnectRows
              primaryEnvironmentId={null}
              savedEnvironments={[]}
              refreshWhileEmpty
              selection={{
                ...(discoverySettled ? { autoSelectedComputers: autoAddedComputers } : {}),
                selectedIds,
                onChange: (environmentId, selected) =>
                  setSelectedIds((current) => {
                    const next = new Set(current);
                    if (selected) next.add(environmentId);
                    else next.delete(environmentId);
                    return next;
                  }),
              }}
              empty={null}
            />
          </div>
        ) : null
      }
    />
  );
}

function StandaloneHostedEmptyState() {
  return (
    <HostedEmptyStateFrame
      accountEmail={null}
      command="silan connect"
      refreshing={false}
      onRefresh={() => window.location.reload()}
    />
  );
}

function HostedEmptyStateFrame({
  accountEmail,
  command,
  refreshing,
  onRefresh,
  onSwitchAccount,
  discoveredSlot,
}: {
  readonly accountEmail: string | null;
  readonly command: string;
  readonly refreshing: boolean;
  readonly onRefresh: () => void;
  readonly onSwitchAccount?: (() => void) | undefined;
  readonly discoveredSlot?: React.ReactNode;
}) {
  const gt = useGT();
  const isPhone = useMediaQuery("(max-width: 639px)");
  const [pairingOpen, setPairingOpen] = useState(false);
  const [pairingError, setPairingError] = useState<string | null>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: {
      target: "connect-command",
      unavailableMessage: msg("Clipboard API is unavailable while copying command."),
      failureMessage: msg("Failed to copy command to the clipboard."),
    },
  });

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div
        data-silan-hosted-empty=""
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-(--silan-paper)"
      >
        <WorkspacePageHeader electron={isElectron} className="border-b border-border md:border-b-0">
          <div className="flex min-w-0 flex-1 items-center justify-between gap-3">
            <span className="inline-flex h-6 items-center gap-1.5 rounded-full bg-silan-row px-2.5 text-2xs font-medium text-muted-foreground md:hidden">
              <span
                aria-hidden="true"
                className="size-1.5 shrink-0 rounded-full border border-muted-foreground/80"
              />
              <span>{gt("No computer connected", { $context: "silan unconnected capsule" })}</span>
            </span>
            <span className="hidden md:block" />

            <div className="flex items-center gap-3">
              {accountEmail ? (
                <span className="hidden max-w-48 truncate text-xs text-muted-foreground sm:inline md:hidden">
                  {accountEmail}
                </span>
              ) : null}
              <a
                href={SILAN_CONNECT_HELP_URL}
                target="_blank"
                rel="noreferrer noopener"
                className="inline-flex items-center gap-1 text-xs text-primary transition-colors hover:text-foreground sm:text-muted-foreground"
              >
                <HelpCircleIcon
                  aria-hidden="true"
                  className="hidden size-3.5 sm:inline"
                  strokeWidth={1.55}
                />
                <span>
                  <T>Help</T>
                </span>
              </a>
            </div>
          </div>
        </WorkspacePageHeader>

        <div className="scrollbar-gutter-both relative flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-4.5 py-6 sm:px-10 sm:py-9">
          <SilanCornerWatermark className="size-30 md:size-75" />

          <div className="relative z-10 flex w-full max-w-lg flex-col items-center text-center">
            <SilanEmptyIllustration id="offline" maxWidthPx={isPhone ? 150 : 180} />

            <h1
              data-silan-wordmark=""
              className="mt-2.5 text-xl font-medium tracking-tight text-foreground sm:text-2xl"
            >
              <T>No computer connected yet</T>
            </h1>

            <p className="mt-2 max-w-md text-xs leading-relaxed text-muted-foreground sm:text-sm">
              {accountEmail ? (
                <T>
                  Open Silan on that computer and sign in to{" "}
                  <strong className="font-medium text-foreground">
                    <Var>{accountEmail}</Var>
                  </strong>
                  . It will appear here automatically.
                </T>
              ) : (
                <T>
                  Open Silan on your computer and sign in with your account. It will appear here
                  automatically.
                </T>
              )}
            </p>

            {discoveredSlot}

            <div className="mt-6" data-silan-hosted-checklist="">
              <div data-silan-hosted-checklist-row="">
                <span className="w-4.5 shrink-0 pt-px font-mono text-xs text-primary">01</span>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-foreground">
                    <T>Install and sign in to Silan on your computer</T>
                  </div>
                  <div className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                    <T>
                      Sign in directly in the desktop app, or run in a terminal for the server
                      edition:
                    </T>
                  </div>
                  <button
                    type="button"
                    data-silan-hosted-cmd-chip=""
                    onClick={() => copyToClipboard(command)}
                    aria-label={gt("Copy command: {command}", { command })}
                  >
                    <span>{command}</span>
                    {isCopied ? (
                      <CheckIcon aria-hidden="true" className="size-3 text-success" />
                    ) : (
                      <CopyIcon aria-hidden="true" className="size-3 text-muted-foreground" />
                    )}
                  </button>
                </div>
              </div>

              <div data-silan-hosted-checklist-row="">
                <span className="w-4.5 shrink-0 pt-px font-mono text-xs text-primary">02</span>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-foreground">
                    <T>Keep that computer awake and online</T>
                  </div>
                  <div className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                    <T>
                      When it shuts down, sleeps, or quits Silan, it will be temporarily unreachable
                      here.
                    </T>
                  </div>
                </div>
              </div>

              <div data-silan-hosted-checklist-row="">
                <span className="w-4.5 shrink-0 pt-px font-mono text-xs text-primary">03</span>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-foreground">
                    <T>Installed it, still not showing up?</T>
                  </div>
                  <div className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                    {onSwitchAccount ? (
                      <T>
                        Make sure both sides use the same account (
                        <button
                          type="button"
                          onClick={onSwitchAccount}
                          className="cursor-pointer font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                        >
                          Switch account
                        </button>
                        ), then click Refresh.
                      </T>
                    ) : (
                      <T>Make sure both sides use the same account, then click Refresh.</T>
                    )}
                  </div>
                </div>
              </div>
            </div>

            <div className="mt-5.5 flex flex-wrap items-center justify-center gap-2.5">
              <Button size="sm" disabled={refreshing} onClick={onRefresh}>
                <RefreshCwIcon aria-hidden="true" className="size-3.5" />
                {refreshing ? <T>Refreshing…</T> : <T>Refresh</T>}
              </Button>
              <Button
                size="sm"
                variant="outline"
                render={<a href={DESKTOP_DOWNLOAD_URL} target="_blank" rel="noreferrer noopener" />}
              >
                <DownloadIcon aria-hidden="true" className="size-3.5" />
                <T>Download desktop app</T>
              </Button>
            </div>

            <div className="mt-3.5 flex flex-wrap items-center justify-center gap-3.5 text-xs text-muted-foreground">
              <a
                href={SILAN_CONNECT_HELP_URL}
                target="_blank"
                rel="noreferrer noopener"
                className="inline-flex items-center gap-1 transition-colors hover:text-foreground"
              >
                <HelpCircleIcon aria-hidden="true" className="size-3.5" strokeWidth={1.55} />
                <T>View help</T>
              </a>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                onClick={() => setPairingOpen(true)}
                className="inline-flex cursor-pointer items-center gap-1 transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              >
                <Link2Icon aria-hidden="true" className="size-3.5" strokeWidth={1.55} />
                <T>Connect with pairing code</T>
              </button>
            </div>
          </div>
        </div>
      </div>

      <AddEnvironmentDialog
        open={pairingOpen}
        routeTarget={null}
        error={pairingError}
        savedEnvironments={[]}
        showTrigger={false}
        initialAdvancedOpen
        onOpenChange={setPairingOpen}
        onErrorChange={setPairingError}
      />
    </SidebarInset>
  );
}
