import { useAtomValue } from "@effect/atom-react";
import {
  resolveSilanSidebarBots,
  type SilanHeaderFlowerKind,
} from "@t3tools/client-runtime/state/silan";
import { Link, useLocation, useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { MessageCircleIcon, NotebookPenIcon, PanelLeftIcon, SettingsIcon } from "lucide-react";
import { lazy, Suspense, useState, type ReactElement } from "react";

import type { AppSidebarShell } from "../../components/AppSidebarLayout";
import silanDoneIcon from "../../../../../assets/silan/status/silan-done.svg?url";
import silanErrorIcon from "../../../../../assets/silan/status/silan-error.svg?url";
import silanIdleIcon from "../../../../../assets/silan/status/silan-idle.svg?url";
import silanWaitingIcon from "../../../../../assets/silan/status/silan-waiting.svg?url";
import silanWorkingIcon from "../../../../../assets/silan/status/silan-working.svg?url";
import { SidebarProviderUpdatePill } from "../../components/sidebar/SidebarProviderUpdatePill";
import {
  SidebarUpdateArchitectureWarning,
  SidebarUpdatePill,
} from "../../components/sidebar/SidebarUpdatePill";
import { isSilanEntryPath } from "../../components/silan/SilanConversation.logic";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import { SidebarMenu, useSidebar } from "../../components/ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { isElectron } from "../../env";
import { shortcutLabelForCommand } from "../../keybindings";
import { cn, isMacPlatform } from "../../lib/utils";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { SilanCompanionAvatar } from "../silanAvatars";
import { SilanNotesSidebar } from "../notes/SilanNotesSidebar";
import {
  navigateToSilanCompanion,
  parseActiveSilanCompanionRoute,
} from "./silanCompanionNavigation";
import { SilanNow } from "./SilanNow";
import { SilanSidebarHeader } from "./SilanSidebarHeader";
import { SilanSidebarList } from "./SilanSidebarList";
import { rememberSilanRouteSelection, useSilanShellEnvironmentState } from "./silanShellState";

const SilanMobileDrawerAccountBar = lazy(() =>
  import("../../components/clerk/T3ConnectSidebarSignIn").then((module) => ({
    default: module.SilanMobileDrawerAccountBar,
  })),
);

const SILAN_SIDEBAR_WIDTH = 264;
const SILAN_SIDEBAR_WIDTH_STORAGE_KEY = "silan_sidebar_width";

const COLLAPSED_STATUS_ICON: Record<SilanHeaderFlowerKind, string> = {
  idle: silanIdleIcon,
  off: silanIdleIcon,
  work: silanWorkingIcon,
  wait: silanWaitingIcon,
  done: silanDoneIcon,
  err: silanErrorIcon,
};

const railItemClass =
  "relative grid size-10 shrink-0 place-items-center rounded-lg text-muted-foreground outline-hidden hover:bg-silan-rail-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-[current=page]:bg-silan-rail-on aria-[current=page]:text-foreground [&_svg]:size-[19px]";

function RailTooltip({ label, children }: { label: string; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipPopup side="right">{label}</TooltipPopup>
    </Tooltip>
  );
}

function isSettingsPath(pathname: string) {
  return pathname === "/settings" || pathname.startsWith("/settings/");
}

/** The icon rail: Silan and Notes on top; collapsing the panel and Settings at the bottom. */
function SilanRail() {
  const gt = useGT();
  const router = useRouter();
  const pathname = useLocation({ select: (location) => location.pathname });
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const { state, isMobile, toggleSidebar, setOpenMobile } = useSidebar();
  const {
    onSilanRoute,
    explicitEnvironmentId,
    environmentId,
    activeConversationId,
    offline,
    projects,
    botRoster,
    waitingCount,
    headerState,
  } = useSilanShellEnvironmentState();
  const collapsed = !isMobile && state === "collapsed";
  const [nowPopoverOpen, setNowPopoverOpen] = useState(false);
  const effectiveNowPopoverOpen = collapsed && nowPopoverOpen;
  const railBusyBots = collapsed
    ? resolveSilanSidebarBots({
        offline: Boolean(offline),
        ...(botRoster
          ? {
              bots: botRoster.bots,
              categories: botRoster.categories,
              groups: botRoster.groups,
              pendingDecisions: botRoster.pendingDecisions,
            }
          : {}),
        ...(projects ? { projects } : {}),
      }).railBusyBots
    : [];
  const activeCompanion = parseActiveSilanCompanionRoute(pathname);
  const toggleShortcut = shortcutLabelForCommand(keybindings, "sidebar.toggle");
  const toggleLabel = toggleShortcut
    ? gt("Toggle main sidebar ({shortcut})", { shortcut: toggleShortcut })
    : gt("Toggle main sidebar");
  const handleRailNavigate = () => {
    if (onSilanRoute || pathname === "/notes") {
      rememberSilanRouteSelection({
        explicitEnvironmentId,
        resolvedEnvironmentId: environmentId,
        conversationId: activeConversationId,
      });
    }
    if (isMobile) setOpenMobile(false);
  };
  const silanLabel = "Silan";
  const current = (active: boolean) => (active ? ("page" as const) : undefined);

  return (
    <nav
      aria-label={gt("Navigation")}
      data-silan-rail=""
      className={cn(
        "relative z-20 flex h-dvh w-15 shrink-0 flex-col items-center gap-1.5 bg-silan-rail py-3",
        isElectron && "drag-region",
        isElectron && isMacPlatform(navigator.platform) && "pt-(--workspace-topbar-height)",
      )}
    >
      {collapsed ? (
        <Popover open={effectiveNowPopoverOpen} onOpenChange={setNowPopoverOpen}>
          <RailTooltip label={silanLabel}>
            <PopoverTrigger
              render={
                <button
                  type="button"
                  aria-label={silanLabel}
                  aria-current={current(isSilanEntryPath(pathname))}
                  className={railItemClass}
                />
              }
            >
              <img
                alt=""
                src={COLLAPSED_STATUS_ICON[headerState.kind]}
                className="size-[26px] rounded-md"
              />
              {waitingCount > 0 ? (
                <span
                  data-silan-rail-badge=""
                  className="pointer-events-none absolute top-0 right-0 tabular-nums"
                >
                  {waitingCount}
                </span>
              ) : null}
            </PopoverTrigger>
          </RailTooltip>
          <PopoverPopup side="right" align="start" sideOffset={8} padding="none" width="sm">
            <SilanNow surface="popover" onAfterNavigate={() => setNowPopoverOpen(false)} />
          </PopoverPopup>
        </Popover>
      ) : (
        <RailTooltip label={silanLabel}>
          <Link
            to="/"
            aria-label={silanLabel}
            aria-current={current(isSilanEntryPath(pathname))}
            className={railItemClass}
            onClick={handleRailNavigate}
          >
            <MessageCircleIcon strokeWidth={1.5} />
          </Link>
        </RailTooltip>
      )}
      <span aria-hidden className="h-3.5 shrink-0" />
      <RailTooltip label={gt("Notes")}>
        <Link
          to="/notes"
          aria-label={gt("Notes")}
          aria-current={current(pathname === "/notes")}
          className={railItemClass}
          onClick={handleRailNavigate}
        >
          <NotebookPenIcon strokeWidth={1.5} />
        </Link>
      </RailTooltip>
      {railBusyBots.length > 0 ? (
        <>
          <span aria-hidden className="h-3.5 shrink-0" />
          {railBusyBots.map((bot) => {
            const isSelected = activeCompanion?.kind === "bot" && activeCompanion.botId === bot.id;
            const label =
              bot.subtitle?.kind === "activity"
                ? `${bot.name} · ${bot.subtitle.headline}`
                : bot.name;
            return (
              <RailTooltip key={bot.id} label={label}>
                <button
                  type="button"
                  data-silan-rail-bot={bot.id}
                  aria-label={label}
                  aria-current={current(isSelected)}
                  className="relative grid h-9 w-10 shrink-0 cursor-pointer place-items-center rounded-lg outline-hidden hover:bg-silan-rail-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-[current=page]:bg-silan-rail-on"
                  onClick={() => {
                    handleRailNavigate();
                    navigateToSilanCompanion(
                      router,
                      { kind: "bot", botId: bot.id },
                      explicitEnvironmentId,
                    );
                  }}
                >
                  <SilanCompanionAvatar avatar={bot.avatar} diameterPx={26} state={bot.ringState} />
                </button>
              </RailTooltip>
            );
          })}
        </>
      ) : null}
      <span aria-hidden className="flex-1" />
      <RailTooltip label={toggleLabel}>
        <button
          type="button"
          aria-label={gt("Toggle main sidebar")}
          aria-expanded={!collapsed}
          className={railItemClass}
          onClick={toggleSidebar}
        >
          <PanelLeftIcon strokeWidth={1.5} />
        </button>
      </RailTooltip>
      <RailTooltip label={gt("Settings")}>
        <Link
          to="/settings"
          aria-label={gt("Settings")}
          aria-current={current(isSettingsPath(pathname))}
          className={railItemClass}
          onClick={handleRailNavigate}
        >
          <SettingsIcon strokeWidth={1.5} />
        </Link>
      </RailTooltip>
    </nav>
  );
}

/** The panel beside the rail: Notes management on `/notes`, her letterhead + Now + lists elsewhere. */
function SilanSidebarPanel() {
  // On phones the sheet carries the rail; on wider screens it stays outside the panel.
  const { isMobile, setOpenMobile } = useSidebar();
  const isNotesRoute = useLocation({ select: (location) => location.pathname === "/notes" });
  return (
    <div className="flex h-full min-h-0">
      {isMobile ? <SilanRail /> : null}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-silan-mist">
        {isNotesRoute ? (
          <SilanNotesSidebar />
        ) : (
          <>
            <SilanSidebarHeader />
            <div className="mt-2.5 shrink-0 px-2">
              <SilanNow />
            </div>
            <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2 pb-3">
              <SilanSidebarList />
            </div>
            <div className="flex shrink-0 flex-col gap-2 px-2 pb-2">
              <SidebarProviderUpdatePill />
              <SidebarUpdateArchitectureWarning />
              <SidebarMenu className="flex-row items-center">
                <SidebarUpdatePill />
              </SidebarMenu>
            </div>
            {isMobile ? (
              <Suspense fallback={null}>
                <SilanMobileDrawerAccountBar onNavigateSettings={() => setOpenMobile(false)} />
              </Suspense>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

function SilanDesktopRail() {
  const { isMobile } = useSidebar();
  return isMobile ? null : <SilanRail />;
}

export const silanAppShell: AppSidebarShell = {
  label: "Silan",
  rail: <SilanDesktopRail />,
  sidebar: <SilanSidebarPanel />,
  defaultWidth: SILAN_SIDEBAR_WIDTH,
  widthStorageKey: SILAN_SIDEBAR_WIDTH_STORAGE_KEY,
};
