import { useAtomValue } from "@effect/atom-react";
import {
  resolveSilanSidebarBots,
  resolveSilanSurfaceGate,
  type SilanHeaderFlowerKind,
} from "@t3tools/client-runtime/state/silan";
import { Link, useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  FileTextIcon,
  LockIcon,
  MessageCircleIcon,
  PanelLeftIcon,
  SettingsIcon,
} from "lucide-react";
import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from "react";

import { useCloudAuthSnapshot } from "../../cloud/cloudAuthBridge";
import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import type { AppSidebarShell } from "../../components/AppSidebarLayout";
import { SettingsSidebarNav } from "../../components/settings/SettingsSidebarNav";
import {
  isAppModalPage,
  isSettingsPath,
  useCloseAppModal,
  useLeaveAppModal,
} from "../../components/sidebar/mainAppLocation";
import silanDoneIcon from "../../../../../assets/silan/status/silan-done.svg?url";
import silanErrorIcon from "../../../../../assets/silan/status/silan-error.svg?url";
import silanIdleIcon from "../../../../../assets/silan/status/silan-idle.svg?url";
import silanWaitingIcon from "../../../../../assets/silan/status/silan-waiting.svg?url";
import silanWorkingIcon from "../../../../../assets/silan/status/silan-working.svg?url";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import { useSidebar } from "../../components/ui/sidebar";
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
import {
  SilanComputerGatePopover,
  SilanUnconnectedSidebarSkeleton,
} from "./SilanComputerGatePopover";
import {
  resolveSilanCollapsedHomeAction,
  resolveSilanRailSettingsAction,
  useSilanReturnToChat,
} from "./silanNavigation";
import { silanEnvironmentSearch, silanHomeSearch, silanSettingsSearch } from "./silanSearch";
import { SilanNow } from "./SilanNow";
import { SilanSidebarHeader } from "./SilanSidebarHeader";
import { SilanSidebarList } from "./SilanSidebarList";
import { rememberSilanRouteSelection, useSilanShellEnvironmentState } from "./silanShellState";
import {
  isSilanComputerGated,
  resolveSilanUnconnectedNowMode,
} from "./silanUnconnectedSidebar.logic";

const SilanMobileDrawerAccountBar = lazy(() =>
  import("../../components/clerk/T3ConnectSidebarSignIn").then((module) => ({
    default: module.SilanMobileDrawerAccountBar,
  })),
);

const SILAN_SIDEBAR_WIDTH = 244;
const SILAN_MOBILE_MEDIA_QUERY = "(max-width: 959px)";
const SILAN_SIDEBAR_WIDTH_STORAGE_KEY = "silan_sidebar_width";

function resolveSilanSidebarDefaultWidth(viewportWidth: number): number {
  if (viewportWidth >= 2300) return 280;
  if (viewportWidth >= 1800) return 260;
  return SILAN_SIDEBAR_WIDTH;
}

const COLLAPSED_STATUS_ICON: Record<SilanHeaderFlowerKind, string> = {
  idle: silanIdleIcon,
  off: silanIdleIcon,
  work: silanWorkingIcon,
  wait: silanWaitingIcon,
  done: silanDoneIcon,
  err: silanErrorIcon,
};

const railItemClass =
  "relative grid shrink-0 place-items-center rounded-lg text-muted-foreground outline-hidden hover:bg-silan-rail-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-[current=page]:bg-silan-rail-on aria-[current=page]:text-foreground data-active:bg-silan-rail-on data-active:text-foreground";

function RailTooltip({ label, children }: { label: string; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipPopup side="right">{label}</TooltipPopup>
    </Tooltip>
  );
}

function isNotesPath(pathname: string) {
  return pathname === "/notes" || pathname.startsWith("/notes/");
}

function isSilanWorkspaceRailActive(pathname: string) {
  return !isNotesPath(pathname) && !isSettingsPath(pathname);
}
function isPlainLeftClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0;
}

/** The icon rail: Silan and Notes on top; collapsing the panel and Settings at the bottom. */
function SilanRail() {
  const gt = useGT();
  const navigate = useNavigate();
  const router = useRouter();
  const pathname = useLocation({ select: (location) => location.pathname });
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const { state, isMobile, setOpen, toggleSidebar, setOpenMobile } = useSidebar();
  const closeAppModal = useCloseAppModal();
  const leaveAppModal = useLeaveAppModal();
  const returnToChat = useSilanReturnToChat();
  const {
    onSilanRoute,
    explicitEnvironmentId,
    environmentId,
    activeConversationId,
    selection,
    offline,
    projects,
    botRoster,
    waitingCount,
    headerState,
  } = useSilanShellEnvironmentState();
  const isNoComputer = isSilanComputerGated(selection);
  const collapsed = !isMobile && state === "collapsed";
  const [nowPopoverOpen, setNowPopoverOpen] = useState(false);
  const effectiveNowPopoverOpen = collapsed && onSilanRoute && nowPopoverOpen;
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
  const silanLabel = "Silan";
  const current = (active: boolean) => (active ? ("page" as const) : undefined);
  const hasSelectedRailBusyBot =
    activeCompanion?.kind === "bot" && railBusyBots.some((bot) => bot.id === activeCompanion.botId);
  const chatRailActive = isSilanWorkspaceRailActive(pathname) && !hasSelectedRailBusyBot;
  const notesRailActive = isNotesPath(pathname);
  const settingsRailActive = isSettingsPath(pathname);

  const wasOnSettingsRef = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- expands the collapsed desktop sidebar when entering Settings so the settings directory stays reachable
  useEffect(() => {
    const enteredSettings = settingsRailActive && !wasOnSettingsRef.current;
    wasOnSettingsRef.current = settingsRailActive;
    if (enteredSettings && collapsed) {
      setOpen(true);
    }
  }, [collapsed, setOpen, settingsRailActive]);

  const handleRailNavigate = () => {
    if (!isSettingsPath(pathname)) {
      rememberSilanRouteSelection({
        explicitEnvironmentId,
        resolvedEnvironmentId: environmentId,
        conversationId: activeConversationId,
      });
    }
    if (isMobile) setOpenMobile(false);
  };

  const homeSearch = silanHomeSearch({
    explicitEnvironmentId,
    conversationId: activeConversationId,
  });
  const envSearch = silanEnvironmentSearch(explicitEnvironmentId);
  const settingsSearch = silanSettingsSearch(explicitEnvironmentId);

  const handleChatClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    void returnToChat({ onBeforeNavigate: handleRailNavigate });
  };

  const handleNotesClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    handleRailNavigate();
    if (!isAppModalPage(pathname)) return;
    event.preventDefault();
    const targetHref = router.buildLocation({ to: "/notes", search: envSearch }).href;
    void leaveAppModal(
      ({ replace }) =>
        navigate({
          to: "/notes",
          search: envSearch,
          ...(replace ? { replace: true } : {}),
        }),
      { targetHref },
    );
  };

  const handleSettingsClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    if (resolveSilanRailSettingsAction(settingsRailActive) === "close") {
      event.preventDefault();
      if (isMobile) setOpenMobile(false);
      void closeAppModal();
      return;
    }
    handleRailNavigate();
    if (collapsed) setOpen(true);
  };

  const collapsedSilanBadge = (
    <>
      <img alt="" src={COLLAPSED_STATUS_ICON[headerState.kind]} className="size-6.5 rounded-md" />
      {waitingCount > 0 ? (
        <span
          data-silan-rail-badge=""
          className="pointer-events-none absolute top-0 right-0 tabular-nums"
        >
          {waitingCount}
        </span>
      ) : null}
    </>
  );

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
        resolveSilanCollapsedHomeAction(onSilanRoute) === "popover" ? (
          <Popover open={effectiveNowPopoverOpen} onOpenChange={setNowPopoverOpen}>
            <RailTooltip label={silanLabel}>
              <PopoverTrigger
                render={
                  <button
                    type="button"
                    data-silan-rail-btn=""
                    data-active={chatRailActive ? "" : undefined}
                    aria-label={silanLabel}
                    aria-current={current(chatRailActive)}
                    className={railItemClass}
                  />
                }
              >
                {collapsedSilanBadge}
              </PopoverTrigger>
            </RailTooltip>
            <PopoverPopup side="right" align="start" sideOffset={8} padding="none" width="sm">
              <SilanNow surface="popover" onAfterNavigate={() => setNowPopoverOpen(false)} />
            </PopoverPopup>
          </Popover>
        ) : (
          <RailTooltip label={silanLabel}>
            <button
              type="button"
              data-silan-rail-btn=""
              data-active={chatRailActive ? "" : undefined}
              aria-label={silanLabel}
              aria-current={current(chatRailActive)}
              className={railItemClass}
              onClick={() => void returnToChat({ onBeforeNavigate: handleRailNavigate })}
            >
              {collapsedSilanBadge}
            </button>
          </RailTooltip>
        )
      ) : (
        <RailTooltip label={silanLabel}>
          <Link
            to="/"
            search={homeSearch}
            data-silan-rail-btn=""
            data-active={chatRailActive ? "" : undefined}
            aria-label={silanLabel}
            aria-current={current(chatRailActive)}
            className={railItemClass}
            onClick={handleChatClick}
          >
            <MessageCircleIcon className="size-4.5" strokeWidth={1.5} />
          </Link>
        </RailTooltip>
      )}
      <span aria-hidden className="h-1 shrink-0" />
      {isNoComputer ? (
        <SilanComputerGatePopover
          feature="notes"
          side="right"
          align="start"
          trigger={
            <button
              type="button"
              data-silan-rail-btn=""
              data-silan-gated="no-computer"
              data-active={notesRailActive ? "" : undefined}
              aria-label={gt("Notes")}
              aria-current={current(notesRailActive)}
              className={cn(railItemClass, "opacity-45 hover:opacity-75")}
            >
              <FileTextIcon className="size-4.5" strokeWidth={1.5} />
            </button>
          }
        />
      ) : (
        <RailTooltip label={gt("Notes")}>
          <Link
            to="/notes"
            search={envSearch}
            data-silan-rail-btn=""
            data-active={notesRailActive ? "" : undefined}
            aria-label={gt("Notes")}
            aria-current={current(notesRailActive)}
            className={railItemClass}
            onClick={handleNotesClick}
          >
            <FileTextIcon className="size-4.5" strokeWidth={1.5} />
          </Link>
        </RailTooltip>
      )}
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
                  data-silan-rail-btn=""
                  data-silan-rail-bot={bot.id}
                  data-active={isSelected ? "" : undefined}
                  aria-label={label}
                  aria-current={current(isSelected)}
                  className={railItemClass}
                  onClick={() => {
                    handleRailNavigate();
                    if (isAppModalPage(pathname)) {
                      const targetHref = router.buildLocation({
                        to: "/bots/$botId",
                        params: { botId: bot.id },
                        search: envSearch,
                      }).href;
                      void leaveAppModal(
                        ({ replace }) =>
                          navigate({
                            to: "/bots/$botId",
                            params: { botId: bot.id },
                            search: envSearch,
                            ...(replace ? { replace: true } : {}),
                          }),
                        { targetHref },
                      );
                      return;
                    }
                    navigateToSilanCompanion(
                      router,
                      { kind: "bot", botId: bot.id },
                      explicitEnvironmentId,
                    );
                  }}
                >
                  <SilanCompanionAvatar avatar={bot.avatar} diameterPx={24} state={bot.ringState} />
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
          data-silan-rail-btn=""
          aria-label={gt("Toggle main sidebar")}
          aria-expanded={!collapsed}
          className={railItemClass}
          onClick={toggleSidebar}
        >
          <PanelLeftIcon className="size-4.5" strokeWidth={1.5} />
        </button>
      </RailTooltip>
      <RailTooltip label={gt("Settings")}>
        <Link
          to="/settings"
          search={settingsSearch}
          data-silan-rail-btn=""
          data-active={settingsRailActive ? "" : undefined}
          aria-label={gt("Settings")}
          aria-current={current(settingsRailActive)}
          className={railItemClass}
          onClick={handleSettingsClick}
        >
          <SettingsIcon className="size-4.5" strokeWidth={1.5} />
        </Link>
      </RailTooltip>
    </nav>
  );
}

/** 6px ochre dot on the narrow (< 960px) [◧] topbar trigger when any item needs attention. */
function SilanNarrowTriggerDot() {
  const { waitingCount, headerState } = useSilanShellEnvironmentState();
  if (waitingCount <= 0 && headerState.kind !== "wait" && headerState.kind !== "err") {
    return null;
  }
  return <span data-silan-trigger-dot="" aria-hidden="true" />;
}

/** 44px horizontal bottom bar inside the < 960px drawer: [对话 | 笔记] switcher + [⚙] Settings. */
function SilanDrawerBottomBar() {
  const gt = useGT();
  const navigate = useNavigate();
  const router = useRouter();
  const pathname = useLocation({ select: (location) => location.pathname });
  const { setOpenMobile } = useSidebar();
  const closeAppModal = useCloseAppModal();
  const leaveAppModal = useLeaveAppModal();
  const returnToChat = useSilanReturnToChat();
  const { explicitEnvironmentId, environmentId, activeConversationId, selection } =
    useSilanShellEnvironmentState();
  const isNoComputer = isSilanComputerGated(selection);

  const chatActive = isSilanWorkspaceRailActive(pathname);
  const notesActive = isNotesPath(pathname);
  const settingsActive = isSettingsPath(pathname);

  const handleNavigate = () => {
    if (!isSettingsPath(pathname)) {
      rememberSilanRouteSelection({
        explicitEnvironmentId,
        resolvedEnvironmentId: environmentId,
        conversationId: activeConversationId,
      });
    }
    setOpenMobile(false);
  };

  const homeSearch = silanHomeSearch({
    explicitEnvironmentId,
    conversationId: activeConversationId,
  });
  const envSearch = silanEnvironmentSearch(explicitEnvironmentId);
  const settingsSearch = silanSettingsSearch(explicitEnvironmentId);

  const handleChatClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    void returnToChat({ onBeforeNavigate: handleNavigate });
  };

  const handleNotesClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    handleNavigate();
    if (!isAppModalPage(pathname)) return;
    event.preventDefault();
    const targetHref = router.buildLocation({ to: "/notes", search: envSearch }).href;
    void leaveAppModal(
      ({ replace }) =>
        navigate({
          to: "/notes",
          search: envSearch,
          ...(replace ? { replace: true } : {}),
        }),
      { targetHref },
    );
  };

  const handleSettingsClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isPlainLeftClick(event)) return;
    if (resolveSilanRailSettingsAction(settingsActive) === "close") {
      event.preventDefault();
      setOpenMobile(false);
      void closeAppModal();
      return;
    }
    handleNavigate();
  };

  return (
    <div data-silan-drawer-foot="">
      <div data-silan-drawer-seg="" role="navigation" aria-label={gt("Primary views")}>
        <Link
          to="/"
          search={homeSearch}
          data-silan-drawer-seg-btn=""
          data-active={chatActive ? "" : undefined}
          aria-current={chatActive ? "page" : undefined}
          onClick={handleChatClick}
        >
          <MessageCircleIcon aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={1.6} />
          <span>{gt("Chat", { $context: "silan drawer bottom nav" })}</span>
        </Link>
        {isNoComputer ? (
          <SilanComputerGatePopover
            feature="notes"
            side="top"
            align="start"
            onAfterAction={() => setOpenMobile(false)}
            trigger={
              <button
                type="button"
                data-silan-drawer-seg-btn=""
                data-silan-gated="no-computer"
                data-gated="true"
              >
                <LockIcon aria-hidden="true" className="size-3 shrink-0" strokeWidth={1.6} />
                <span>{gt("Notes")}</span>
              </button>
            }
          />
        ) : (
          <Link
            to="/notes"
            search={envSearch}
            data-silan-drawer-seg-btn=""
            data-active={notesActive ? "" : undefined}
            aria-current={notesActive ? "page" : undefined}
            onClick={handleNotesClick}
          >
            <FileTextIcon aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={1.6} />
            <span>{gt("Notes")}</span>
          </Link>
        )}
      </div>
      <Link
        to="/settings"
        search={settingsSearch}
        data-silan-drawer-icon-btn=""
        data-active={settingsActive ? "" : undefined}
        aria-label={gt("Settings")}
        aria-current={settingsActive ? "page" : undefined}
        onClick={handleSettingsClick}
      >
        <SettingsIcon aria-hidden="true" className="size-4" strokeWidth={1.6} />
      </Link>
    </div>
  );
}

/** The panel beside the rail: Notes on `/notes`, Settings nav on `/settings/*`, her letterhead + Now + lists elsewhere. */
function SilanSidebarPanel({
  machineSlot,
  mobileDrawerFooter,
}: {
  readonly machineSlot?: ReactNode;
  readonly mobileDrawerFooter?: ReactNode;
} = {}) {
  const { isMobile, setOpenMobile } = useSidebar();
  const { selection } = useSilanShellEnvironmentState();
  const cloudAuth = useCloudAuthSnapshot();
  const unconnectedMode = resolveSilanUnconnectedNowMode({
    surfaceGate: resolveSilanSurfaceGate(selection, true),
    cloudEnabled: hasCloudPublicConfig(),
    clerkLoaded: cloudAuth.loaded,
    clerkSignedIn: cloudAuth.signedIn,
  });
  const pathname = useLocation({ select: (location) => location.pathname });
  const isNotesRoute = pathname === "/notes";
  const isSettingsRoute = isSettingsPath(pathname);
  return (
    <div className="flex h-full min-h-0 flex-col bg-(--silan-side-panel) md:bg-transparent">
      {isNotesRoute ? (
        <div className="min-h-0 flex-1 overflow-hidden">
          <SilanNotesSidebar />
        </div>
      ) : isSettingsRoute ? (
        <div className="min-h-0 flex-1 overflow-hidden">
          <SettingsSidebarNav pathname={pathname} />
        </div>
      ) : unconnectedMode !== "connected" ? (
        <>
          <SilanSidebarHeader {...(machineSlot !== undefined ? { machineSlot } : {})} />
          <div
            data-silan-sidebar-scroll=""
            className={cn(
              "min-h-0 flex-1 overflow-x-hidden overflow-y-auto",
              isMobile ? "px-2.5 pt-1 pb-2.5" : "px-3 pt-1 pb-4",
            )}
          >
            <div className={cn(isMobile ? "pb-2.5" : "pb-3")}>
              <SilanNow />
            </div>
            <SilanUnconnectedSidebarSkeleton mode={unconnectedMode} isMobile={isMobile} />
          </div>
        </>
      ) : (
        <>
          <SilanSidebarHeader {...(machineSlot !== undefined ? { machineSlot } : {})} />
          <div
            data-silan-sidebar-scroll=""
            className={cn(
              "min-h-0 flex-1 overflow-x-hidden overflow-y-auto",
              isMobile ? "px-2.5 pt-0.5 pb-2.5" : "px-3.5 pt-1 pb-4",
            )}
          >
            <div className={cn(isMobile ? "px-0.5 pb-2.5" : "pb-4")}>
              <SilanNow />
            </div>
            <SilanSidebarList />
          </div>
          {isMobile
            ? (mobileDrawerFooter ?? (
                <Suspense fallback={null}>
                  <SilanMobileDrawerAccountBar onNavigateSettings={() => setOpenMobile(false)} />
                </Suspense>
              ))
            : null}
        </>
      )}
      {isMobile ? <SilanDrawerBottomBar /> : null}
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
  triggerBadge: <SilanNarrowTriggerDot />,
  mobileMediaQuery: SILAN_MOBILE_MEDIA_QUERY,
  resolveDefaultWidth: resolveSilanSidebarDefaultWidth,
  defaultWidth: SILAN_SIDEBAR_WIDTH,
  widthStorageKey: SILAN_SIDEBAR_WIDTH_STORAGE_KEY,
};
