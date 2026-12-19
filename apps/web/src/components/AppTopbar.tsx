import type { RefObject } from "react";
import {
  ArrowsClockwise,
  BookOpen,
  List,
  SidebarSimple,
  WarningCircle,
} from "@/ui/icons";
import type { ActiveAppView, DaemonSyncState, Persona, SpaceItem } from "@/types/domain";
import { cn } from "@/lib/cn";

const VIEW_TITLES: Partial<Record<ActiveAppView, string>> = {
  now: "此刻",
  knowledge: "知识",
  bots: "Bot",
  settings: "设置",
};

export function AppTopbar({
  activeView,
  isFreshHome,
  persona,
  activeSpace,
  daemonState,
  citationCount,
  navSheetOpen,
  workbenchOpen,
  mobileMenuBtnRef,
  workbenchBtnRef,
  onOpenMobileMenu,
  onOpenSpaceStudio,
  onOpenCitations,
  onToggleWorkbench,
  onRetryDaemon,
}: {
  activeView: ActiveAppView;
  isFreshHome: boolean;
  persona: Persona;
  activeSpace: SpaceItem | null;
  daemonState: DaemonSyncState;
  citationCount: number;
  navSheetOpen: boolean;
  workbenchOpen: boolean;
  mobileMenuBtnRef: RefObject<HTMLButtonElement | null>;
  workbenchBtnRef: RefObject<HTMLButtonElement | null>;
  onOpenMobileMenu: () => void;
  onOpenSpaceStudio: () => void;
  onOpenCitations: () => void;
  onToggleWorkbench: () => void;
  onRetryDaemon: () => void;
}) {
  const showChatBreadcrumb = activeView === "home" && !isFreshHome;
  const showViewTitle = activeView !== "home" && activeView !== "space";
  const isUnhealthy = daemonState === "offline" || daemonState === "denied" || daemonState === "error";

  return (
    <header className="flex h-12 shrink-0 items-center justify-between gap-2 px-3.5 md:px-5">
      {/* Left: Mobile Nav Trigger + Clean Breadcrumb */}
      <div className="flex min-w-0 items-center gap-2">
        <button
          ref={mobileMenuBtnRef}
          type="button"
          aria-label="打开导航"
          aria-expanded={navSheetOpen}
          onClick={onOpenMobileMenu}
          className="flex size-10 items-center justify-center rounded-control text-ink-3 hover:bg-hover hover:text-ink sm:hidden"
        >
          <List size={18} />
        </button>

        {showChatBreadcrumb && (
          <div className="flex min-w-0 items-center gap-1.5 text-ui text-ink-3">
            {activeSpace && !persona.isRole ? (
              <button
                type="button"
                onClick={onOpenSpaceStudio}
                className="-ml-1.5 truncate rounded-control px-1.5 py-0.5 font-medium text-ink transition-colors hover:bg-hover"
              >
                {activeSpace.name}
              </button>
            ) : (
              <span className="truncate font-medium text-ink">
                {persona.isRole ? persona.name : "单次提问"}
              </span>
            )}
            {persona.blindReview && (
              <span className="shrink-0 text-meta text-ink-3">· 盲审舱</span>
            )}
            {persona.isRole && !persona.blindReview && activeSpace && (
              <span className="shrink-0 text-meta text-ink-3">· {activeSpace.name}</span>
            )}
          </div>
        )}

        {showViewTitle && (
          <span className="truncate text-ui font-medium text-ink sm:hidden">
            {VIEW_TITLES[activeView]}
          </span>
        )}
      </div>

      {/* Right: Honest Daemon Alert (only if unhealthy) + Real Citation Pill + Permanent PanelRight Workbench Toggle */}
      <div className="flex shrink-0 items-center gap-1.5">
        {isUnhealthy && (
          <button
            type="button"
            onClick={onRetryDaemon}
            className="mat-glass-chrome inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-meta font-medium text-red transition-opacity hover:opacity-90"
          >
            <WarningCircle size={13} />
            <span className="max-sm:hidden">
              {daemonState === "denied" ? "宿主鉴权未通过" : "本地宿主未连接"}
            </span>
            <ArrowsClockwise size={11.5} />
          </button>
        )}

        {citationCount > 0 && (
          <button
            type="button"
            onClick={onOpenCitations}
            className="inline-flex h-8 items-center gap-1.5 rounded-control px-2 text-meta font-medium text-ink-3 tabular-nums transition-colors hover:bg-hover hover:text-ink"
          >
            <BookOpen size={13.5} />
            <span>引用 {citationCount}</span>
          </button>
        )}

        <button
          ref={workbenchBtnRef}
          type="button"
          aria-label={workbenchOpen ? "收起右侧工作台" : "打开右侧工作台"}
          aria-expanded={workbenchOpen}
          title={workbenchOpen ? "收起右侧工作台 (⌘⇧\\)" : "打开右侧工作台 (⌘⇧\\)"}
          onClick={onToggleWorkbench}
          className={cn(
            "inline-flex size-9 items-center justify-center rounded-control transition-colors pointer-coarse:size-10",
            workbenchOpen
              ? "bg-hover-2 text-ink"
              : "text-ink-3 hover:bg-hover hover:text-ink",
          )}
        >
          <SidebarSimple
            size={17}
            weight={workbenchOpen ? "duotone" : "regular"}
            className="scale-x-[-1]"
          />
        </button>
      </div>
    </header>
  );
}
