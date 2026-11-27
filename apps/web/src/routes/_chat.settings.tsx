import { isElectron } from "../env";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import {
  Outlet,
  createFileRoute,
  redirect,
  useLocation,
  useNavigate,
} from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";
import { T, useGT, Var } from "gt-react";

import {
  SettingsMobileDetailHeader,
  SettingsMobileIndex,
} from "../components/settings/SettingsMobileIndex";
import {
  SettingsScopeProvider,
  useSettingsScope,
} from "../components/settings/SettingsScopeContext";
import { SETTINGS_DEVICE_ONLY_PATHS } from "../components/settings/SettingsScopeSentence";
import { SettingsPageContainer } from "../components/settings/settingsLayout";
import {
  hasSettingsComputerConnection,
  isNarrowSettingsViewport,
  resolveSettingsLanding,
} from "../components/settings/settingsLanding.logic";
import { validateSettingsRouteSearch } from "../components/settings/settingsScopeNavigation";
import { movedSettingsPath } from "../components/settings/settingsSearch";
import { useCloseAppModal } from "../components/sidebar/mainAppLocation";
import { SidebarInset, useSidebar } from "../components/ui/sidebar";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentPresentations } from "../state/presentation";

function SettingsScopeBoundary({ pathname, children }: { pathname: string; children: ReactNode }) {
  const { scope, connectedEnvironments } = useSettingsScope();
  if (SETTINGS_DEVICE_ONLY_PATHS.has(pathname) || pathname === "/settings/projects") {
    return children;
  }
  if (scope.kind === "unavailable")
    return (
      <SettingsPageContainer>
        <p className="text-sm text-muted-foreground">{scope.message}</p>
      </SettingsPageContainer>
    );
  if (scope.kind === "environment" && connectedEnvironments.length === 0) {
    return (
      <SettingsPageContainer>
        <p className="text-sm text-muted-foreground">
          <T>
            Reconnect <Var>{scope.label}</Var> to change its settings.
          </T>
        </p>
      </SettingsPageContainer>
    );
  }
  return children;
}

const SINGLE_ENVIRONMENT_SETTINGS_PATHS: ReadonlySet<string> = new Set([
  "/settings/silan-model",
  "/settings/providers",
  "/settings/delegation",
  "/settings/mcp",
  "/settings/usage",
  "/settings/secrets",
]);

function isSettingsIndexPath(pathname: string): boolean {
  return pathname === "/settings" || pathname === "/settings/";
}

function readHasConnectedEnvironment(primaryEnvironmentAuthenticated: boolean): boolean {
  const presentations = appAtomRegistry.get(environmentPresentations.presentationsAtom);
  const phases = [...presentations.values()].map((presentation) => presentation.connection.phase);
  return hasSettingsComputerConnection({
    phases,
    primaryEnvironmentAuthenticated,
  });
}

function SettingsContentLayout() {
  const gt = useGT();
  const contentArea = workspaceAreaProps("settings", 1, gt("Settings content"));
  const location = useLocation();
  const navigate = useNavigate();
  const closeAppModal = useCloseAppModal();
  const { isMobile } = useSidebar();
  const { search, environment, connectedEnvironments } = useSettingsScope();
  const isIndex = isSettingsIndexPath(location.pathname);
  const hasConnectedEnvironment = connectedEnvironments.length > 0;
  const contentScopeKey =
    location.pathname === "/settings/diagnostics" ||
    SINGLE_ENVIRONMENT_SETTINGS_PATHS.has(location.pathname)
      ? environment?.environmentId
      : JSON.stringify(search);

  // Widening from the narrow `/settings` index should land on a detail page for the 2-column layout.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- router redirect when viewport crosses from narrow index to wide 2-column layout
  useEffect(() => {
    if (!isIndex || isMobile) return;
    const decision = resolveSettingsLanding({
      isNarrow: false,
      hasConnectedEnvironment,
    });
    if (decision.kind === "redirect") {
      void navigate({ to: decision.to, search: true, replace: true });
    }
  }, [hasConnectedEnvironment, isIndex, isMobile, navigate]);

  // Escape closes full-page settings when no nested dialog, popup, or editable field claims it.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window Escape shortcut for returning to chat
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.key !== "Escape") {
        return;
      }
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable ||
          target.closest(
            '[role="dialog"], [aria-modal="true"], [data-slot$="popup"], [data-keybinding-capture]',
          ) !== null)
      ) {
        return;
      }
      event.preventDefault();
      void closeAppModal();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closeAppModal]);

  return (
    <SidebarInset
      data-silan-settings-shell=""
      data-app-modal=""
      className="h-svh min-h-0 min-w-0 overflow-hidden md:h-dvh"
    >
      <main
        {...contentArea}
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden text-foreground"
      >
        {isElectron ? (
          <div
            aria-hidden="true"
            className="drag-region hidden h-11 shrink-0 min-[960px]:flex wco:pr-(--workspace-native-controls-inset)"
          />
        ) : null}
        {isMobile && isIndex ? (
          <SettingsMobileIndex />
        ) : (
          <>
            {isMobile && !(location.pathname === "/settings/providers" && environment !== null) ? (
              <SettingsMobileDetailHeader pathname={location.pathname} />
            ) : null}
            <div key={String(contentScopeKey)} className="flex min-h-0 flex-1 flex-col">
              <SettingsScopeBoundary pathname={location.pathname}>
                <Outlet />
              </SettingsScopeBoundary>
            </div>
          </>
        )}
      </main>
    </SidebarInset>
  );
}

function SettingsRouteLayout() {
  const rawSearch = Route.useSearch();
  const navigate = Route.useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  return (
    <SettingsScopeProvider
      search={rawSearch}
      singleEnvironment={SINGLE_ENVIRONMENT_SETTINGS_PATHS.has(pathname)}
      deviceOnly={SETTINGS_DEVICE_ONLY_PATHS.has(pathname)}
      onChange={(next) => {
        void navigate({
          to: pathname,
          search: () => (next.machine ? { machine: next.machine } : {}),
          hash: "",
          resetScroll: false,
        });
      }}
    >
      <SettingsContentLayout />
    </SettingsScopeProvider>
  );
}

export const Route = createFileRoute("/_chat/settings")({
  validateSearch: validateSettingsRouteSearch,
  beforeLoad: async ({ location, context }) => {
    if (isSettingsIndexPath(location.pathname)) {
      const decision = resolveSettingsLanding({
        isNarrow: isNarrowSettingsViewport(),
        hasConnectedEnvironment: readHasConnectedEnvironment(
          context.authGateState.status === "authenticated",
        ),
      });
      if (decision.kind === "redirect") {
        throw redirect({ to: decision.to, search: true, replace: true });
      }
      return;
    }
    const moved = movedSettingsPath(location.pathname, location.hash);
    if (moved) throw redirect({ to: moved, search: true, hash: true, replace: true });
  },
  component: SettingsRouteLayout,
});
