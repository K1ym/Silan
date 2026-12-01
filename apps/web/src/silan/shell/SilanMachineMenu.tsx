import { useAuth, useUser } from "@clerk/react";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ChevronDownIcon, PlusIcon, SettingsIcon } from "lucide-react";
import { useState } from "react";

import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../components/ui/menu";
import { cn } from "../../lib/utils";
import type { EnvironmentPresentation } from "../../state/environments";
import { resolveSilanMachineDisplayLabel } from "./silanMachineLabel.logic";
import {
  resolveSilanMachineMenuMode,
  shouldShowManageDevicesAndAccount,
} from "./silanMachineMenu.logic";

interface SilanMachineMenuProps {
  readonly environments: ReadonlyArray<EnvironmentPresentation>;
  readonly environmentId: EnvironmentId | null;
  readonly selectedEnvironment: EnvironmentPresentation | undefined;
  readonly attentionByEnvironment: ReadonlyMap<EnvironmentId, number>;
  readonly otherMachineNeedsAttention: boolean;
  readonly isMobile: boolean;
  readonly onSwitchEnvironment: (environmentId: EnvironmentId) => void;
  readonly onConnectOtherDevices: () => void;
  readonly onManageDevicesAndAccount: () => void;
}

function statusDotClassName(phase: string): string {
  if (phase === "connected") return "bg-silan-ok";
  if (phase === "connecting" || phase === "reconnecting") return "bg-silan-ochre";
  return "bg-muted-foreground/55";
}

function isPrimaryLocalMachine(environment: EnvironmentPresentation): boolean {
  return environment.entry?.target?._tag === "PrimaryConnectionTarget";
}

function SilanMachineMenuInner({
  environments,
  environmentId,
  selectedEnvironment,
  attentionByEnvironment,
  otherMachineNeedsAttention,
  isMobile,
  accountEmail,
  onSwitchEnvironment,
  onConnectOtherDevices,
  onManageDevicesAndAccount,
}: SilanMachineMenuProps & { readonly accountEmail: string | null }) {
  const gt = useGT();
  const [desktopMenuOpen, setDesktopMenuOpen] = useState(false);
  const [mobileExpanded, setMobileExpanded] = useState(false);

  const selectedKnown = selectedEnvironment !== undefined;
  const fallbackMachineLabel = gt("This machine", { $context: "silan machine fallback label" });
  const machineLabel = resolveSilanMachineDisplayLabel(
    selectedEnvironment?.label,
    fallbackMachineLabel,
  );
  const selectedPhase = selectedEnvironment?.connection.phase ?? "offline";
  const isSignedInAccount = accountEmail !== null;
  const menuMode = resolveSilanMachineMenuMode({
    environments: environments.map((env) => ({
      isPrimaryLocal: env.entry === undefined || isPrimaryLocalMachine(env),
    })),
    isSignedInAccount,
  });
  const showManageRow = shouldShowManageDevicesAndAccount({
    environmentCount: environments.length,
    isSignedInAccount,
  });

  if (menuMode === "hidden") {
    return null;
  }

  if (menuMode === "connectEntry") {
    return (
      <button
        type="button"
        data-silan-machine-pill="connect"
        aria-label={gt("Connect other devices…", { $context: "silan machine switcher" })}
        onClick={onConnectOtherDevices}
        className={cn(
          "[-webkit-app-region:no-drag] inline-flex max-w-36 cursor-pointer items-center gap-1 rounded-full px-2 text-xs text-muted-foreground whitespace-nowrap transition-[background-color,color,transform] duration-120 ease-out hover:bg-silan-row hover:text-foreground active:scale-[0.97] motion-reduce:active:scale-100 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          isMobile ? "h-6 text-2xs" : "h-6.5",
        )}
      >
        <PlusIcon aria-hidden className="size-3 shrink-0" />
        <span className="truncate">
          {gt("Connect", { $context: "silan machine light connect entry" })}
        </span>
      </button>
    );
  }

  const resolveStatusNote = (env: EnvironmentPresentation) => {
    const attentionCount = attentionByEnvironment.get(env.environmentId) ?? 0;
    const isCurrent = env.environmentId === environmentId;
    const phase = env.connection.phase;
    const isLocal = isPrimaryLocalMachine(env);

    if (!isCurrent && attentionCount > 0) {
      return {
        text: gt("{count} waiting", {
          count: attentionCount,
          $context: "silan machine switcher attention count",
        }),
        tone: "ochre" as const,
      };
    }
    if (phase === "connecting" || phase === "reconnecting") {
      return { text: gt("Connecting…"), tone: "muted" as const };
    }
    if (phase !== "connected") {
      return {
        text: gt("Offline", { $context: "silan status label" }),
        tone: "muted" as const,
      };
    }
    if (isCurrent) {
      return {
        text: isLocal
          ? gt("This computer · Current", { $context: "silan machine switcher current" })
          : gt("Current", { $context: "silan machine switcher current" }),
        tone: "muted" as const,
      };
    }
    return {
      text: gt("Online", { $context: "silan machine switcher online" }),
      tone: "ok" as const,
    };
  };

  const pillClassName = (open: boolean) =>
    cn(
      "[-webkit-app-region:no-drag] inline-flex max-w-36 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-xs font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
      isMobile ? "h-6 text-2xs" : "h-6.5",
      open
        ? "bg-silan-accent-surface text-primary"
        : "bg-silan-row text-foreground hover:bg-silan-row-on",
    );

  // On <640px narrow drawers, expand an inline accordion so the device list never overflows sideways.
  if (isMobile) {
    return (
      <>
        <button
          type="button"
          data-silan-machine-pill=""
          aria-label={gt("Switch machine", { $context: "silan machine switcher" })}
          aria-expanded={mobileExpanded}
          onClick={() => setMobileExpanded((open) => !open)}
          className={pillClassName(mobileExpanded)}
        >
          <span
            aria-hidden
            className={cn("size-2 shrink-0 rounded-full", statusDotClassName(selectedPhase))}
          />
          <span className="truncate">{selectedKnown ? machineLabel : gt("Choose machine")}</span>
          {otherMachineNeedsAttention ? (
            <span
              aria-hidden
              data-silan-machine-attention=""
              className="size-1.5 shrink-0 rounded-full bg-silan-ochre"
            />
          ) : null}
          <ChevronDownIcon
            aria-hidden
            className={cn(
              "size-3 shrink-0 transition-transform duration-150 motion-reduce:transition-none",
              mobileExpanded && "rotate-180",
            )}
          />
        </button>

        {mobileExpanded ? (
          <div
            role="menu"
            data-silan-machine-accordion=""
            className="[-webkit-app-region:no-drag] mt-1.5 flex w-full basis-full flex-col gap-0.5 rounded-xl bg-background p-1.5 ring-1 ring-inset ring-silan-line"
          >
            {environments.map((env) => {
              const isCurrent = env.environmentId === environmentId;
              const isOffline =
                env.connection.phase !== "connected" &&
                env.connection.phase !== "connecting" &&
                env.connection.phase !== "reconnecting";
              const statusNote = resolveStatusNote(env);
              return (
                <button
                  key={env.environmentId}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMobileExpanded(false);
                    onSwitchEnvironment(env.environmentId);
                  }}
                  className={cn(
                    "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors",
                    isCurrent
                      ? "bg-silan-row font-medium text-foreground"
                      : isOffline
                        ? "text-muted-foreground hover:bg-silan-row/60"
                        : "text-foreground hover:bg-silan-row/60",
                  )}
                >
                  <span
                    aria-hidden
                    className={cn(
                      "size-2 shrink-0 rounded-full",
                      statusDotClassName(env.connection.phase),
                    )}
                  />
                  <span className="min-w-0 flex-1 truncate">
                    {resolveSilanMachineDisplayLabel(env.label, fallbackMachineLabel)}
                  </span>
                  <span
                    className={cn(
                      "shrink-0 text-3xs",
                      statusNote.tone === "ochre"
                        ? "font-medium text-silan-ochre-foreground"
                        : statusNote.tone === "ok"
                          ? "text-silan-ok-foreground"
                          : "text-muted-foreground",
                    )}
                  >
                    {statusNote.text}
                  </span>
                </button>
              );
            })}
            <div role="separator" className="my-1 h-px bg-silan-line" />
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMobileExpanded(false);
                onConnectOtherDevices();
              }}
              className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs font-medium text-primary transition-colors hover:bg-silan-row/60"
            >
              <PlusIcon aria-hidden className="size-3.5 shrink-0" />
              <span>{gt("Connect other devices…", { $context: "silan machine switcher" })}</span>
            </button>
            {showManageRow ? (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMobileExpanded(false);
                  onManageDevicesAndAccount();
                }}
                className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-silan-row/60"
              >
                <SettingsIcon aria-hidden className="size-3.5 shrink-0" />
                <span>
                  {gt("Manage devices & account…", { $context: "silan machine switcher" })}
                </span>
              </button>
            ) : null}
          </div>
        ) : null}
      </>
    );
  }

  return (
    <div className="[-webkit-app-region:no-drag] min-w-0">
      <Menu open={desktopMenuOpen} onOpenChange={setDesktopMenuOpen}>
        <MenuTrigger
          render={
            <button
              type="button"
              data-silan-machine-pill=""
              aria-label={gt("Switch machine", { $context: "silan machine switcher" })}
              className={pillClassName(desktopMenuOpen)}
            />
          }
        >
          <span
            aria-hidden
            className={cn("size-2 shrink-0 rounded-full", statusDotClassName(selectedPhase))}
          />
          <span className="truncate">{selectedKnown ? machineLabel : gt("Choose machine")}</span>
          {otherMachineNeedsAttention ? (
            <span
              aria-hidden
              data-silan-machine-attention=""
              className="size-1.5 shrink-0 rounded-full bg-silan-ochre"
            />
          ) : null}
          <ChevronDownIcon aria-hidden className="size-3 shrink-0" />
        </MenuTrigger>
        <MenuPopup align="start" sideOffset={6} className="w-68">
          <div className="flex items-center justify-between gap-2 px-2.5 pt-1.5 pb-1 text-2xs text-muted-foreground">
            <span>
              {isSignedInAccount
                ? gt("Your devices", { $context: "silan machine switcher heading" })
                : gt("This computer", { $context: "silan machine switcher heading" })}
            </span>
            <span className="max-w-38 truncate">
              {isSignedInAccount
                ? accountEmail
                : gt("Local only", { $context: "silan machine switcher signed out" })}
            </span>
          </div>
          {environments.map((env) => {
            const isCurrent = env.environmentId === environmentId;
            const isOffline =
              env.connection.phase !== "connected" &&
              env.connection.phase !== "connecting" &&
              env.connection.phase !== "reconnecting";
            const statusNote = resolveStatusNote(env);
            return (
              <MenuItem
                key={env.environmentId}
                onClick={() => onSwitchEnvironment(env.environmentId)}
              >
                <span
                  aria-hidden
                  className={cn(
                    "size-2 shrink-0 rounded-full",
                    statusDotClassName(env.connection.phase),
                  )}
                />
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate",
                    isCurrent && "font-medium",
                    isOffline && "text-muted-foreground",
                  )}
                >
                  {resolveSilanMachineDisplayLabel(env.label, fallbackMachineLabel)}
                </span>
                <span
                  className={cn(
                    "ms-auto shrink-0 ps-2 text-2xs",
                    statusNote.tone === "ochre"
                      ? "font-medium text-silan-ochre-foreground"
                      : statusNote.tone === "ok"
                        ? "text-silan-ok-foreground"
                        : "text-muted-foreground",
                  )}
                >
                  {statusNote.text}
                </span>
              </MenuItem>
            );
          })}
          <MenuSeparator />
          <MenuItem onClick={onConnectOtherDevices}>
            <PlusIcon aria-hidden className="size-3.5 shrink-0 text-primary" />
            <span className="font-medium text-primary">
              {gt("Connect other devices…", { $context: "silan machine switcher" })}
            </span>
          </MenuItem>
          {showManageRow ? (
            <MenuItem onClick={onManageDevicesAndAccount}>
              <SettingsIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="text-muted-foreground">
                {gt("Manage devices & account…", { $context: "silan machine switcher" })}
              </span>
            </MenuItem>
          ) : null}
        </MenuPopup>
      </Menu>
    </div>
  );
}

function ConfiguredCloudSilanMachineMenu(props: SilanMachineMenuProps) {
  const { isLoaded, isSignedIn } = useAuth({ treatPendingAsSignedOut: false });
  const { user } = useUser();
  const accountEmail =
    isLoaded && isSignedIn
      ? (user?.primaryEmailAddress?.emailAddress ?? user?.fullName ?? user?.username ?? null)
      : null;

  return <SilanMachineMenuInner {...props} accountEmail={accountEmail} />;
}

export function SilanMachineMenu(props: SilanMachineMenuProps) {
  if (props.environments.length === 0) return null;
  if (!hasCloudPublicConfig()) {
    return <SilanMachineMenuInner {...props} accountEmail={null} />;
  }
  return <ConfiguredCloudSilanMachineMenu {...props} />;
}
