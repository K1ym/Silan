import { isElectron } from "../env";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { Outlet, createFileRoute, redirect, useLocation } from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";
import { T, useGT, Var } from "gt-react";

import {
  SettingsScopeProvider,
  useSettingsScope,
} from "../components/settings/SettingsScopeContext";
import { SETTINGS_DEVICE_ONLY_PATHS } from "../components/settings/SettingsScopeSentence";
import { SettingsPageContainer } from "../components/settings/settingsLayout";
import { validateSettingsRouteSearch } from "../components/settings/settingsScopeNavigation";
import { movedSettingsPath } from "../components/settings/settingsSearch";
import { useCloseAppModal } from "../components/sidebar/mainAppLocation";
import { SidebarInset } from "../components/ui/sidebar";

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

function SettingsContentLayout() {
  const gt = useGT();
  const contentArea = workspaceAreaProps("settings", 1, gt("Settings content"));
  const location = useLocation();
  const closeAppModal = useCloseAppModal();
  const { search, environment } = useSettingsScope();
  const contentScopeKey =
    location.pathname === "/settings/diagnostics" ||
    SINGLE_ENVIRONMENT_SETTINGS_PATHS.has(location.pathname)
      ? environment?.environmentId
      : JSON.stringify(search);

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
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden text-foreground max-md:pt-11"
      >
        {isElectron ? (
          <div
            aria-hidden="true"
            className="drag-region hidden h-11 shrink-0 md:flex wco:pr-(--workspace-native-controls-inset)"
          />
        ) : null}
        <div key={String(contentScopeKey)} className="flex min-h-0 flex-1 flex-col">
          <SettingsScopeBoundary pathname={location.pathname}>
            <Outlet />
          </SettingsScopeBoundary>
        </div>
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
  beforeLoad: async ({ location }) => {
    if (location.pathname === "/settings") {
      throw redirect({ to: "/settings/silan-model", replace: true });
    }
    const moved = movedSettingsPath(location.pathname, location.hash);
    if (moved) throw redirect({ to: moved, search: true, hash: true, replace: true });
  },
  component: SettingsRouteLayout,
});
