import { useAuth, useUser } from "@clerk/react";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  AlertCircleIcon,
  ChevronRightIcon,
  EllipsisIcon,
  SettingsIcon,
  UserIcon,
} from "lucide-react";

import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { useEnvironments } from "../../state/environments";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { retryClerkLoad, useClerkLoadFailed } from "./clerkLoadFailure";
import { useT3ConnectAccountPage } from "./T3ConnectAccountPages";
import { useT3ConnectAuthPrompt } from "./useT3ConnectAuthPrompt";

function userInitial(emailOrName: string | null): string {
  if (!emailOrName) return "S";
  const trimmed = emailOrName.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 1).toUpperCase() : "S";
}

export function T3ConnectSidebarSignIn() {
  if (!hasCloudPublicConfig()) return null;

  return <ConfiguredT3ConnectSidebarSignIn />;
}

export function T3ConnectSidebarAvatar() {
  if (!hasCloudPublicConfig()) return null;

  return <ConfiguredT3ConnectSidebarAvatar />;
}

/** Compact bottom account strip for the <640px narrow navigation drawer. */
export function SilanMobileDrawerAccountBar({
  onNavigateSettings,
}: {
  readonly onNavigateSettings?: (() => void) | undefined;
}) {
  if (!hasCloudPublicConfig()) return null;
  return <ConfiguredSilanMobileDrawerAccountBar onNavigateSettings={onNavigateSettings} />;
}

/** Quiet bottom strip in the unconnected sidebar: signed-in email + pairing code entry. */
export function SilanUnconnectedSidebarFooter({
  onNavigatePairing,
}: {
  readonly onNavigatePairing?: (() => void) | undefined;
}) {
  if (!hasCloudPublicConfig()) {
    return (
      <div
        data-silan-unconnected-footer=""
        className="mt-auto flex items-center justify-end gap-2 px-4.5 py-3.5 text-xs text-muted-foreground"
      >
        <Link
          to="/settings/connections"
          onClick={onNavigatePairing}
          className="font-medium whitespace-nowrap text-primary transition-colors hover:underline focus-visible:outline-2 focus-visible:outline-ring"
        >
          <T>Pairing code</T>
        </Link>
      </div>
    );
  }
  return <ConfiguredSilanUnconnectedSidebarFooter onNavigatePairing={onNavigatePairing} />;
}

function ConfiguredSilanUnconnectedSidebarFooter({
  onNavigatePairing,
}: {
  readonly onNavigatePairing?: (() => void) | undefined;
}) {
  const gt = useGT();
  const { isLoaded, isSignedIn } = useAuth({ treatPendingAsSignedOut: false });
  const { user } = useUser();
  const accountLabel =
    isLoaded && isSignedIn
      ? (user?.primaryEmailAddress?.emailAddress ?? user?.fullName ?? user?.username ?? null)
      : null;

  return (
    <div
      data-silan-unconnected-footer=""
      className="mt-auto flex items-center justify-between gap-2 px-4.5 py-3.5 text-xs text-muted-foreground"
    >
      {accountLabel ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <span className="inline-flex min-w-0 items-center gap-2">
                <span className="inline-grid size-5.5 shrink-0 place-items-center rounded-full bg-silan-accent-surface text-2xs font-medium text-primary">
                  {userInitial(accountLabel)}
                </span>
                <span className="min-w-0 truncate text-xs font-normal leading-4 text-sidebar-foreground">
                  {accountLabel}
                </span>
              </span>
            }
          />
          <TooltipPopup side="top">{accountLabel}</TooltipPopup>
        </Tooltip>
      ) : (
        <span className="leading-snug wrap-break-word text-muted-foreground">
          {gt("Not signed in", { $context: "silan unconnected sidebar footer" })}
        </span>
      )}
      <Link
        to="/settings/connections"
        onClick={onNavigatePairing}
        className="shrink-0 font-medium whitespace-nowrap text-primary transition-colors hover:underline focus-visible:outline-2 focus-visible:outline-ring"
      >
        <T>Pairing code</T>
      </Link>
    </div>
  );
}

function ConfiguredSilanMobileDrawerAccountBar({
  onNavigateSettings,
}: {
  readonly onNavigateSettings?: (() => void) | undefined;
}) {
  const gt = useGT();
  const { isLoaded, isSignedIn } = useAuth({ treatPendingAsSignedOut: false });
  const { user } = useUser();
  const loadFailed = useClerkLoadFailed();
  const { openAuthPrompt } = useT3ConnectAuthPrompt();

  if (!isLoaded && !loadFailed) return null;

  const accountLabel =
    user?.primaryEmailAddress?.emailAddress ?? user?.fullName ?? user?.username ?? null;

  return (
    <div
      data-silan-drawer-account-bar=""
      className="flex items-center justify-between gap-2 border-t border-silan-line px-3 py-2 text-xs"
    >
      {loadFailed ? (
        <button
          type="button"
          onClick={retryClerkLoad}
          className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 text-left text-error-foreground transition-colors hover:opacity-80"
        >
          <AlertCircleIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="leading-snug wrap-break-word">
            <T>Can't reach sign-in service</T>
          </span>
        </button>
      ) : isSignedIn ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <span className="inline-flex min-w-0 items-center gap-2">
                <span className="inline-grid size-6 shrink-0 place-items-center rounded-full bg-silan-accent-surface text-2xs font-medium text-primary ring-1 ring-inset ring-border">
                  {user?.imageUrl ? (
                    <img
                      src={user.imageUrl}
                      alt=""
                      className="size-full rounded-full object-cover"
                    />
                  ) : (
                    userInitial(accountLabel)
                  )}
                </span>
                <span className="min-w-0 truncate text-xs font-normal leading-4 text-sidebar-foreground">
                  {accountLabel ?? gt("Account")}
                </span>
              </span>
            }
          />
          <TooltipPopup side="top">{accountLabel ?? gt("Account")}</TooltipPopup>
        </Tooltip>
      ) : (
        <button
          type="button"
          onClick={() => openAuthPrompt()}
          className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 text-left text-muted-foreground transition-colors hover:text-foreground"
        >
          <UserIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="leading-snug wrap-break-word">
            <T>Sign in (use across devices)</T>
          </span>
        </button>
      )}
      <Link
        to="/settings/connections"
        aria-label={gt("Devices, remote access & account")}
        onClick={onNavigateSettings}
        className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-silan-row hover:text-foreground"
      >
        <SettingsIcon aria-hidden className="size-4" />
      </Link>
    </div>
  );
}

function ConfiguredT3ConnectSidebarAvatar() {
  const gt = useGT();
  const { isLoaded, isSignedIn } = useAuth({ treatPendingAsSignedOut: false });
  const { user } = useUser();
  const { environments } = useEnvironments();
  const accountPage = useT3ConnectAccountPage();

  if (!isLoaded || !isSignedIn) return null;

  const accountLabel =
    user?.primaryEmailAddress?.emailAddress ?? user?.fullName ?? user?.username ?? gt("Account");
  const deviceCount = Math.max(environments.length, 1);

  return (
    <>
      <div className="px-2 pb-2">
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                data-silan-settings-account-bar="signed-in"
                onClick={(event) => {
                  // Clear focus before Clerk's modal mounts so closing it does not leave a lingering ring.
                  event.currentTarget.blur();
                  accountPage.open?.("t3-connect");
                }}
                className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors outline-none hover:bg-silan-row focus-visible:bg-silan-row"
              >
                <span className="inline-grid size-7 shrink-0 place-items-center rounded-full bg-silan-accent-surface text-xs font-medium text-primary ring-1 ring-inset ring-border">
                  {user?.imageUrl ? (
                    <img
                      src={user.imageUrl}
                      alt=""
                      className="size-full rounded-full object-cover"
                    />
                  ) : (
                    userInitial(accountLabel)
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs leading-4 font-normal text-sidebar-foreground">
                    {accountLabel}
                  </span>
                  <span className="mt-0.5 flex items-center gap-1.5 text-2xs leading-3.75 text-sidebar-muted-foreground">
                    <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-silan-ok" />
                    <span className="truncate">
                      {gt("Online · {count} devices", {
                        count: deviceCount,
                        $context: "settings sidebar signed-in account status",
                      })}
                    </span>
                  </span>
                </span>
                <EllipsisIcon
                  aria-hidden
                  className="size-3.5 shrink-0 text-sidebar-muted-foreground"
                />
              </button>
            }
          />
          <TooltipPopup side="top">{accountLabel}</TooltipPopup>
        </Tooltip>
      </div>
      {accountPage.portals}
    </>
  );
}

function ConfiguredT3ConnectSidebarSignIn() {
  const { isLoaded, isSignedIn } = useAuth({ treatPendingAsSignedOut: false });
  const loadFailed = useClerkLoadFailed();
  const { openAuthPrompt } = useT3ConnectAuthPrompt();

  if (loadFailed) {
    return (
      <div className="px-2 pb-2">
        <button
          type="button"
          data-silan-settings-account-bar="error"
          onClick={retryClerkLoad}
          className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-error-foreground transition-colors outline-none hover:bg-error-surface/60 focus-visible:bg-error-surface/60"
        >
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <AlertCircleIcon aria-hidden className="size-3.5 shrink-0" />
            <span className="truncate leading-snug">
              <T>Can't reach sign-in service</T>
            </span>
          </span>
          <span className="shrink-0 font-medium text-primary">
            <T>Retry</T>
          </span>
        </button>
      </div>
    );
  }
  if (!isLoaded || isSignedIn) return null;

  return (
    <div className="px-2 pb-2">
      <button
        type="button"
        data-silan-settings-account-bar="signed-out"
        onClick={(event) => {
          event.currentTarget.blur();
          openAuthPrompt();
        }}
        className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-sidebar-muted-foreground transition-colors outline-none hover:bg-silan-row hover:text-sidebar-foreground focus-visible:bg-silan-row focus-visible:text-sidebar-foreground"
      >
        <span className="inline-flex min-w-0 items-center gap-2">
          <UserIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate leading-snug">
            <T>Sign in (use across devices)</T>
          </span>
        </span>
        <ChevronRightIcon aria-hidden className="size-3 shrink-0" />
      </button>
    </div>
  );
}
