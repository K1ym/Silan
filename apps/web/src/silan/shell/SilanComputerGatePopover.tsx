import { T, useGT } from "gt-react";
import { LockIcon } from "lucide-react";
import { useState, type ReactElement } from "react";

import { exitHostedPreview, useCloudAuthSnapshot } from "../../cloud/cloudAuthBridge";
import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { AddEnvironmentDialog } from "../../components/settings/AddEnvironmentDialog";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import { cn } from "../../lib/utils";
import { useRelayEnvironmentDiscovery } from "../../state/environments";
import { relayEnvironmentDiscovery } from "../../state/relay";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  resolveSilanUnconnectedSkeletonCaption,
  type SilanUnconnectedNowMode,
} from "./silanUnconnectedSidebar.logic";

// Official assets/silan/symbol/silan-quarter.svg geometry (viewBox -1 -1 1 1).
const SILAN_QUARTER_PATH =
  "M-0.4261 -0.5864C-0.4315 -0.6224 -0.4329 -0.6576 -0.4295 -0.6913C-0.4235 -0.7518 -0.4017 -0.8073 -0.3641 -0.8536C-0.3265 -0.8998 -0.2732 -0.9369 -0.2098 -0.9619C-0.1688 -0.9782 -0.1236 -0.9893 -0.0769 -0.9952C-0.0554 -0.9794 -0.0288 -0.97 0 -0.97L0 -0.2C-0.1105 -0.2 -0.2 -0.1105 -0.2 0L-0.9623 0C-0.9717 -0.0305 -0.9776 -0.0634 -0.9797 -0.0977C-0.9824 -0.1418 -0.9791 -0.1882 -0.9703 -0.2344C-0.9375 -0.258 -0.9162 -0.2964 -0.9162 -0.3399C-0.9162 -0.3542 -0.9185 -0.3679 -0.9227 -0.3807C-0.9027 -0.4233 -0.8781 -0.4628 -0.85 -0.4968C-0.8066 -0.5493 -0.7549 -0.5886 -0.6993 -0.61C-0.6436 -0.6315 -0.5842 -0.6351 -0.5248 -0.6222C-0.4917 -0.615 -0.4586 -0.6027 -0.4261 -0.5864Z";

export type SilanGatedFeatureKind = "notes" | "inbox" | "memories" | "spaces" | "topics" | "bots";

function featureTitle(kind: SilanGatedFeatureKind, gt: ReturnType<typeof useGT>): string {
  switch (kind) {
    case "notes":
      return gt("Notes need a computer", { $context: "silan computer gate popover" });
    case "inbox":
      return gt("Pending needs a computer", { $context: "silan computer gate popover" });
    case "memories":
      return gt("Memory needs a computer", { $context: "silan computer gate popover" });
    case "spaces":
      return gt("Spaces need a computer", { $context: "silan computer gate popover" });
    case "topics":
      return gt("Topics need a computer", { $context: "silan computer gate popover" });
    case "bots":
      return gt("Bots need a computer", { $context: "silan computer gate popover" });
  }
}

export function SilanComputerGatePopover({
  feature,
  side = "bottom",
  align = "start",
  trigger,
  onAfterAction,
}: {
  readonly feature: SilanGatedFeatureKind;
  readonly side?: "top" | "bottom" | "left" | "right";
  readonly align?: "start" | "center" | "end";
  readonly trigger: ReactElement;
  readonly onAfterAction?: (() => void) | undefined;
}) {
  const gt = useGT();
  const cloudEnabled = hasCloudPublicConfig();
  const cloudAuth = useCloudAuthSnapshot();
  const discovery = useRelayEnvironmentDiscovery();
  const refreshRelayEnvironments = useAtomCommand(relayEnvironmentDiscovery.refresh, {
    reportFailure: false,
  });
  const [open, setOpen] = useState(false);
  const [pairingOpen, setPairingOpen] = useState(false);
  const [pairingError, setPairingError] = useState<string | null>(null);

  const signedOut = cloudEnabled && !cloudAuth.signedIn;

  const handleSignIn = () => {
    setOpen(false);
    onAfterAction?.();
    if (cloudAuth.openSignIn) {
      cloudAuth.openSignIn();
    } else {
      exitHostedPreview();
    }
  };

  const handleRefresh = () => {
    setOpen(false);
    void refreshRelayEnvironments();
  };

  const handlePairing = () => {
    setOpen(false);
    setPairingError(null);
    setPairingOpen(true);
  };

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger render={trigger} />
        <PopoverPopup
          side={side}
          align={align}
          sideOffset={8}
          padding="none"
          data-silan-glass-popover=""
        >
          <div data-silan-glass-pop="" className="flex w-60 flex-col gap-2 px-3.5 py-3 text-start">
            <div className="flex items-center gap-1.5 text-xs leading-4 font-medium text-foreground">
              <svg
                width="14"
                height="14"
                viewBox="-1 -1 1 1"
                aria-hidden="true"
                className="shrink-0 text-primary"
              >
                <path d={SILAN_QUARTER_PATH} fill="currentColor" />
              </svg>
              <span>{featureTitle(feature, gt)}</span>
            </div>
            <p className="m-0 text-2xs leading-4 text-muted-foreground">
              {signedOut ? (
                <T context="silan computer gate popover signed out body">
                  Sign in to sync your computer and unlock this.
                </T>
              ) : (
                <T context="silan computer gate popover signed in body">
                  Open Silan on your computer to unlock this.
                </T>
              )}
            </p>
            <div className="flex items-center gap-3 pt-0.5">
              {signedOut ? (
                <button type="button" data-silan-ink-btn="sm" onClick={handleSignIn}>
                  <T context="silan computer gate popover sign in">Sign in</T>
                </button>
              ) : (
                <button
                  type="button"
                  data-silan-ink-btn="sm"
                  disabled={discovery.refreshing}
                  onClick={handleRefresh}
                >
                  {discovery.refreshing ? (
                    <T context="silan now refreshing">Refreshing…</T>
                  ) : (
                    <T context="silan now refresh">Refresh</T>
                  )}
                </button>
              )}
              <button
                type="button"
                onClick={handlePairing}
                className="cursor-pointer text-xs leading-4 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              >
                <T context="silan pairing code action">Pairing code</T>
              </button>
            </div>
          </div>
        </PopoverPopup>
      </Popover>

      {pairingOpen ? (
        <AddEnvironmentDialog
          open
          routeTarget={null}
          error={pairingError}
          savedEnvironments={[]}
          showTrigger={false}
          initialAdvancedOpen
          onOpenChange={setPairingOpen}
          onErrorChange={setPairingError}
        />
      ) : null}
    </>
  );
}

export function SilanUnconnectedSidebarSkeleton({
  mode,
  isMobile,
}: {
  readonly mode: Exclude<SilanUnconnectedNowMode, "connected">;
  readonly isMobile: boolean;
}) {
  const gt = useGT();
  const captionKind = resolveSilanUnconnectedSkeletonCaption(mode);
  const caption =
    captionKind === "connect-to-unlock"
      ? gt("Unlocks once a computer connects", { $context: "silan unconnected sidebar caption" })
      : gt("Syncs automatically when online", { $context: "silan unconnected sidebar caption" });

  const rows: ReadonlyArray<{
    readonly feature: SilanGatedFeatureKind;
    readonly label: string;
  }> = [
    { feature: "spaces", label: gt("Spaces", { $context: "silan sidebar skeleton section" }) },
    { feature: "topics", label: gt("Topics", { $context: "silan sidebar skeleton section" }) },
    { feature: "bots", label: gt("Bots", { $context: "silan sidebar skeleton section" }) },
  ];

  return (
    <div data-silan-sidebar-skeleton="" className="flex flex-col gap-1 pt-1">
      <div className="px-1.5 pb-0.5 text-2xs leading-3.75 text-muted-foreground">{caption}</div>
      {rows.map((row) => (
        <SilanComputerGatePopover
          key={row.feature}
          feature={row.feature}
          side={isMobile ? "bottom" : "right"}
          align="start"
          trigger={
            <button
              type="button"
              data-silan-gated="no-computer"
              className={cn(
                "flex w-full cursor-pointer items-center justify-between rounded-lg px-1.5 py-1.5 text-2xs leading-3.75 text-muted-foreground opacity-50 transition-opacity outline-none hover:opacity-75 focus-visible:opacity-100 focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset",
              )}
            >
              <span>{row.label}</span>
              <LockIcon aria-hidden="true" className="size-3 shrink-0" strokeWidth={1.5} />
            </button>
          }
        />
      ))}
    </div>
  );
}
