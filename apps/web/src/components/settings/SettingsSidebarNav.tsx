import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent,
} from "react";
import {
  ArchiveIcon,
  ArrowLeftIcon,
  BarChart3Icon,
  BlocksIcon,
  BotIcon,
  CalendarClockIcon,
  createLucideIcon,
  FileDiffIcon,
  FlaskConicalIcon,
  FolderTreeIcon,
  GitBranchIcon,
  GlobeIcon,
  InfoIcon,
  KeyboardIcon,
  KeyRoundIcon,
  MessageSquareTextIcon,
  MessagesSquareIcon,
  MicIcon,
  PaletteIcon,
  PanelsTopLeftIcon,
  SearchIcon,
  ServerIcon,
  Settings2Icon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  SmartphoneIcon,
  WrenchIcon,
  XIcon,
} from "lucide-react";
import { useAtomValue } from "@effect/atom-react";
import { resolveEventKeys } from "@t3tools/shared/keybindings";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react";

import { cn } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { GlideMenu } from "../../silan/settings/GlideMenu";
import "../../silan/settings/silanSettings.css";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { silan } from "../../state/silan";
import { useCloseAppModal } from "../sidebar/mainAppLocation";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import {
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarInput,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "../ui/sidebar";
import { useOptionalSettingsScope } from "./SettingsScopeContext";
import { scrollToSettingsTarget } from "./settingsLayout";
import {
  revealSettingsSearchTarget,
  searchSettings,
  SETTINGS_NAV_GROUPS,
  SETTINGS_NAV_LABELS,
  SETTINGS_SECTION_LABELS,
  type SettingsPath,
  type SettingsSearchItem,
} from "./settingsSearch";
import { handleSettingsSectionKeyDown } from "./settingsSectionNavigation";
import { useAvailableSettingsSearchItems } from "./useAvailableSettingsSearchItems";

const SnapShotIcon = createLucideIcon("snap-shot", [
  [
    "path",
    {
      d: "M8 3H6a3 3 0 0 0-3 3v2M16 3h2a3 3 0 0 1 3 3v2M21 16v2a3 3 0 0 1-3 3h-2M8 21H6a3 3 0 0 1-3-3v-2",
      key: "capture-frame",
    },
  ],
  ["rect", { width: "10", height: "8", x: "7", y: "8", rx: "2", key: "window" }],
  ["circle", { cx: "12", cy: "12", r: "1.5", key: "lens" }],
]);

const T3ConnectSidebarSignIn = lazy(() =>
  import("../clerk/T3ConnectSidebarSignIn").then((module) => ({
    default: module.T3ConnectSidebarSignIn,
  })),
);
const T3ConnectSidebarAvatar = lazy(() =>
  import("../clerk/T3ConnectSidebarSignIn").then((module) => ({
    default: module.T3ConnectSidebarAvatar,
  })),
);

const SETTINGS_SECTION_ICONS: Readonly<
  Record<SettingsPath, ComponentType<{ className?: string }>>
> = {
  "/settings/general": Settings2Icon,
  "/settings/diagnostics": WrenchIcon,
  "/settings/voice": MicIcon,
  "/settings/appearance": PaletteIcon,
  "/settings/chat": MessageSquareTextIcon,
  "/settings/diffs": FileDiffIcon,
  "/settings/projects": PanelsTopLeftIcon,
  "/settings/keybindings": KeyboardIcon,
  "/settings/snap-shot": SnapShotIcon,
  "/settings/providers": BotIcon,
  "/settings/delegation": ShieldAlertIcon,
  "/settings/mcp": BlocksIcon,
  "/settings/usage": BarChart3Icon,
  "/settings/threads": MessagesSquareIcon,
  "/settings/browser": GlobeIcon,
  "/settings/devices": SmartphoneIcon,
  "/settings/scheduled-tasks": CalendarClockIcon,
  "/settings/source-control": GitBranchIcon,
  "/settings/worktrees": FolderTreeIcon,
  "/settings/connections": ServerIcon,
  "/settings/access": ShieldCheckIcon,
  "/settings/secrets": KeyRoundIcon,
  "/settings/maintenance": WrenchIcon,
  "/settings/labs": FlaskConicalIcon,
  "/settings/about": InfoIcon,
  "/settings/archived": ArchiveIcon,
};

// Detail or consolidated sub-routes highlight the Unified Settings v2 item that owns them.
const SETTINGS_DETAIL_PAGE_PARENTS: Readonly<Record<string, SettingsPath>> = {
  "/settings/threads": "/settings/chat",
  "/settings/scheduled-tasks": "/settings/chat",
  "/settings/snap-shot": "/settings/keybindings",
  "/settings/source-control": "/settings/diffs",
  "/settings/worktrees": "/settings/diffs",
  "/settings/devices": "/settings/browser",
  "/settings/archived": "/settings/maintenance",
  "/settings/diagnostics": "/settings/maintenance",
  "/settings/open-source-licenses": "/settings/about",
};

// Attached only to the highlighted result, so it runs whenever the highlight lands on a row.
function scrollResultIntoView(row: HTMLElement | null) {
  row?.scrollIntoView({ block: "nearest" });
}

function SettingsSectionIcon({ to }: { to: SettingsPath }) {
  const Icon = SETTINGS_SECTION_ICONS[to];
  return <Icon className="size-4 h-5 shrink-0 text-(--sidebar-icon-color)" />;
}

function McpCountBadge({ hidden }: { readonly hidden: boolean }) {
  const scope = useOptionalSettingsScope();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environmentId = scope?.environment?.environmentId ?? primaryEnvironmentId;
  if (hidden || !environmentId) return null;
  return <EnvironmentMcpCountBadge environmentId={environmentId} />;
}

function EnvironmentMcpCountBadge({
  environmentId,
}: {
  readonly environmentId: NonNullable<ReturnType<typeof usePrimaryEnvironmentId>>;
}) {
  const catalog = useAtomValue(silan.mcpSettingsAtom(environmentId));
  if (!AsyncResult.isSuccess(catalog) || catalog.value.servers.length === 0) return null;
  return (
    <span
      data-silan-settings-mono=""
      aria-hidden="true"
      className="pointer-events-none absolute end-2.5 top-1/2 -translate-y-1/2 text-2xs text-sidebar-muted-foreground tabular-nums"
    >
      {catalog.value.servers.length}
    </span>
  );
}

export function SettingsSidebarNav({ pathname }: { pathname: string }) {
  const gt = useGT();
  const m = useMessages();
  const navArea = workspaceAreaProps("settings-nav", 0, gt("Settings sections"));
  const navigate = useNavigate();
  const closeAppModal = useCloseAppModal();
  const scopeContext = useOptionalSettingsScope();
  const { environments } = useEnvironments();
  const currentHash = useLocation({ select: (location) => location.hash });
  const activePath = SETTINGS_DETAIL_PAGE_PARENTS[pathname] ?? pathname;
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  // Below md the nav is an icon rail; searching expands it over the page.
  const [compactSearchOpen, setCompactSearchOpen] = useState(false);
  const [activeResultIndex, setActiveResultIndex] = useState(0);
  const searchableItems = useAvailableSettingsSearchItems();
  const results = searchSettings(query, searchableItems, m);
  const isSearching = query.trim().length > 0;
  const hasResults = results.length > 0;
  const maxResultIndex = Math.max(results.length - 1, 0);
  // Persist the clamp so a shrink-then-recover of results keeps the clamped highlight.
  if (activeResultIndex > maxResultIndex) {
    setActiveResultIndex(maxResultIndex);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window keydown listener for the find and slash search shortcuts
  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const eventKeys = resolveEventKeys(event);
      const isFindShortcut =
        eventKeys.has("f") && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey;
      // Shift is allowed only when the layout types "/" with it (German Shift+7); Shift on
      // the physical Slash key types "?" or "," instead.
      const isSlashShortcut =
        eventKeys.has("/") &&
        (event.key === "/" || !event.shiftKey) &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey;
      if (!isFindShortcut && !isSlashShortcut) return;

      const target = event.target;
      if (
        target instanceof HTMLElement &&
        ((isSlashShortcut &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.isContentEditable)) ||
          target.closest(
            '[role="dialog"]:not([data-app-modal]), [aria-modal="true"]:not([data-app-modal]), [data-slot$="popup"]:not([data-app-modal]), [data-keybinding-capture]',
          ) !== null)
      ) {
        return;
      }

      event.preventDefault();
      setCompactSearchOpen(true);
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses the search input DOM node after the compact search opens
  useEffect(() => {
    if (compactSearchOpen) searchInputRef.current?.focus();
  }, [compactSearchOpen]);

  const handleSectionClick = (to: SettingsPath) => {
    void navigate({
      to,
      hash: "",
      replace: true,
      hashScrollIntoView: false,
    });
  };

  const clearSearch = () => {
    setQuery("");
    setActiveResultIndex(0);
  };
  const handleSearchResultClick = (item: SettingsSearchItem) => {
    clearSearch();
    setCompactSearchOpen(false);
    const targetId = item.targetId ?? item.id;
    revealSettingsSearchTarget(targetId);
    if (pathname === item.to && currentHash.replace(/^#/, "") === targetId) {
      scrollToSettingsTarget(targetId);
      return;
    }
    void navigate({
      to: item.to,
      hash: targetId,
      replace: true,
      hashScrollIntoView: false,
      state: { settingsTargetHighlight: true },
    });
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape" && isSearching) {
      event.preventDefault();
      event.stopPropagation();
      clearSearch();
      return;
    }
    if (results.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveResultIndex((activeResultIndex + 1) % results.length);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveResultIndex((activeResultIndex - 1 + results.length) % results.length);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const result = results[activeResultIndex];
      if (result) handleSearchResultClick(result);
    }
  };

  const projectCount = scopeContext?.groups.length ?? 0;
  const machineCount = environments.length > 1 ? environments.length : 0;

  const renderBadge = (to: SettingsPath) => {
    const compactCollapsed = !compactSearchOpen;
    if (to === "/settings/mcp") {
      return <McpCountBadge hidden={false} />;
    }
    const count =
      to === "/settings/projects"
        ? projectCount
        : to === "/settings/connections"
          ? machineCount
          : 0;
    if (count <= 0) return null;
    return (
      <span
        data-silan-settings-mono=""
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute end-2.5 top-1/2 -translate-y-1/2 text-2xs text-sidebar-muted-foreground tabular-nums",
          compactCollapsed && "max-md:hidden",
        )}
      >
        {count}
      </span>
    );
  };

  const renderNavGroup = (group: (typeof SETTINGS_NAV_GROUPS)[number], index: number) => (
    <div
      key={group.heading}
      className={cn(
        "flex flex-col gap-0.5",
        group.pinned
          ? "mt-auto border-t border-sidebar-border pt-2"
          : "max-md:border-t max-md:border-sidebar-border max-md:pt-3 max-md:first:border-t-0 max-md:first:pt-0",
      )}
    >
      <h3
        id={`settings-nav-group-${index}`}
        className={cn(
          "px-2.5 pt-2 pb-1 text-xs text-sidebar-muted-foreground/80",
          group.headingHidden ? "sr-only" : !compactSearchOpen && "max-md:sr-only",
        )}
      >
        {m(group.heading)}
      </h3>
      {/* The heading stays outside the group it names so NVDA does not read the name twice. */}
      <div role="group" aria-labelledby={`settings-nav-group-${index}`}>
        <SidebarMenu>
          {group.paths.map((to) => {
            const Icon = SETTINGS_SECTION_ICONS[to];
            const isActive = activePath === to || activePath.startsWith(`${to}/`);
            return (
              <SidebarMenuItem key={to} className="relative">
                <SidebarMenuButton
                  data-settings-section={to}
                  data-glide-item=""
                  aria-current={isActive ? "page" : undefined}
                  isActive={isActive}
                  onClick={() => handleSectionClick(to)}
                >
                  <Icon className={cn(!compactSearchOpen ? "md:hidden" : "hidden")} />
                  <span
                    className={cn(
                      "truncate",
                      isActive && "md:ps-1.5",
                      !compactSearchOpen && "max-md:sr-only",
                    )}
                  >
                    {m(SETTINGS_NAV_LABELS[to])}
                  </span>
                </SidebarMenuButton>
                {renderBadge(to)}
              </SidebarMenuItem>
            );
          })}
        </SidebarMenu>
      </div>
    </div>
  );

  return (
    <nav
      {...navArea}
      data-silan-settings-nav=""
      role="navigation"
      className={cn(
        "flex min-h-0 w-62 shrink-0 flex-col overflow-hidden bg-silan-mist text-sidebar-foreground max-md:w-14",
        compactSearchOpen &&
          "max-md:absolute max-md:inset-y-0 max-md:start-0 max-md:z-10 max-md:w-full",
      )}
    >
      <SidebarContent className="overflow-x-hidden">
        <SidebarGroup className="flex min-h-full flex-1 flex-col">
          <div className="flex min-h-0 flex-1 flex-col gap-2 pt-1">
            {/* Back to chat */}
            <button
              type="button"
              onClick={() => void closeAppModal()}
              className={cn(
                "inline-flex w-fit cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-xs text-sidebar-muted-foreground transition-colors hover:text-sidebar-foreground focus-visible:outline-2 focus-visible:outline-ring",
                !compactSearchOpen && "max-md:hidden",
              )}
            >
              <ArrowLeftIcon className="size-3.5 shrink-0" aria-hidden="true" />
              <span>
                <T>Back to chat</T>
              </span>
            </button>

            {/* Search settings */}
            <div
              className={cn(
                "flex h-8 items-center gap-2 rounded-lg bg-background px-2.5 py-1.5 text-sm text-sidebar-muted-foreground ring-1 ring-inset ring-sidebar-border focus-within:ring-ring",
                !compactSearchOpen && "max-md:hidden",
              )}
            >
              <SearchIcon className="size-3.5 shrink-0 text-sidebar-muted-foreground/80" />
              {/* Native search inputs clear on Escape even during IME composition. */}
              <SidebarInput
                ref={searchInputRef}
                nativeInput
                type="text"
                value={query}
                onChange={(event) => {
                  setQuery(event.currentTarget.value);
                  setActiveResultIndex(0);
                }}
                onKeyDown={handleSearchKeyDown}
                onFocus={() => setCompactSearchOpen(true)}
                onBlur={() => {
                  if (!isSearching) setCompactSearchOpen(false);
                }}
                placeholder={gt("Search settings…")}
                aria-label={gt("Search settings")}
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={isSearching && hasResults}
                aria-controls={isSearching && hasResults ? "settings-search-results" : undefined}
                aria-activedescendant={
                  isSearching && results[activeResultIndex]
                    ? `settings-search-result-${results[activeResultIndex].id}`
                    : undefined
                }
                className="min-w-0 flex-1"
              />
              {isSearching ? (
                <Button
                  type="button"
                  size="icon-micro"
                  variant="ghost-muted"
                  className="shrink-0"
                  aria-label={gt("Clear settings search")}
                  onClick={() => {
                    clearSearch();
                    searchInputRef.current?.focus();
                  }}
                >
                  <XIcon className="size-3" />
                </Button>
              ) : (
                <Kbd>/</Kbd>
              )}
            </div>

            {isSearching && results.length === 0 ? (
              <p
                role="status"
                className="px-2 py-6 text-center text-xs text-sidebar-muted-foreground"
              >
                <T>No settings found</T>
              </p>
            ) : null}

            {isSearching ? (
              <GlideMenu skipActiveSelector={null}>
                <SidebarMenu
                  id={hasResults ? "settings-search-results" : undefined}
                  role={hasResults ? "listbox" : undefined}
                  aria-label={hasResults ? gt("Settings search results") : undefined}
                >
                  {results.map((item, index) => (
                    <SidebarMenuItem
                      key={item.id}
                      role="presentation"
                      ref={index === activeResultIndex ? scrollResultIntoView : undefined}
                    >
                      <SidebarMenuButton
                        id={`settings-search-result-${item.id}`}
                        data-glide-item=""
                        role="option"
                        aria-selected={index === activeResultIndex}
                        tabIndex={-1}
                        size="sm"
                        isActive={index === activeResultIndex}
                        className="h-auto min-h-10 items-start"
                        onMouseMove={() => setActiveResultIndex(index)}
                        onClick={() => handleSearchResultClick(item)}
                      >
                        <SettingsSectionIcon to={item.to} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-sidebar-foreground">
                            {m(item.title)}
                          </span>
                          <span className="block truncate text-2xs text-sidebar-muted-foreground/75">
                            {m(SETTINGS_SECTION_LABELS[item.to])}
                          </span>
                        </span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  ))}
                </SidebarMenu>
              </GlideMenu>
            ) : (
              <GlideMenu className="flex min-h-0 flex-1 flex-col">
                {compactSearchOpen ? null : (
                  <SidebarMenu className="mb-2 md:hidden">
                    <SidebarMenuItem>
                      <SidebarMenuButton
                        aria-label={gt("Search settings")}
                        onClick={() => setCompactSearchOpen(true)}
                      >
                        <SearchIcon />
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  </SidebarMenu>
                )}
                <div
                  onKeyDown={handleSettingsSectionKeyDown}
                  className="flex min-h-0 flex-1 flex-col gap-2"
                >
                  {SETTINGS_NAV_GROUPS.map((group, index) => renderNavGroup(group, index))}
                </div>
              </GlideMenu>
            )}
          </div>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter className="shrink-0 empty:hidden max-md:hidden">
        <Suspense fallback={null}>
          <T3ConnectSidebarSignIn />
        </Suspense>
        <Suspense fallback={null}>
          <T3ConnectSidebarAvatar />
        </Suspense>
      </SidebarFooter>
    </nav>
  );
}
