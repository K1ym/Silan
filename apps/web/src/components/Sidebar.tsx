import { useState, type ReactNode } from "react";
import {
  ArrowsInSimple,
  ArrowsOutSimple,
  ChatText,
  Code,
  GearSix,
  MagnifyingGlass,
  Moon,
  NotePencil,
  Plus,
  SidebarSimple,
  Sun,
  Trash,
  X,
} from "@/ui/icons";
import { GlideMenu } from "@/ui/GlideMenu";
import { Input } from "@/ui/Input";
import { SilanLogo } from "@/ui/SilanLogo";
import { SilanUiIcon } from "@/ui/SilanUiIcon";
import type { ActiveAppView, SessionThreadSummary, SpaceItem } from "@/types/domain";
import { cn } from "@/lib/cn";

const IS_MAC =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform ?? "");

export type SidebarSharedProps = {
  activeView: ActiveAppView;
  spaces: SpaceItem[];
  activeSpaceId: string | null;
  sessionThreads: SessionThreadSummary[];
  activeSessionId: string | null;
  isFreshHome: boolean;
  pendingCount: number;
  dark: boolean;
  onToggleDark: () => void;
  onNewChat: () => void;
  onNavigateView: (view: ActiveAppView) => void;
  onSelectSpace: (spaceId: string) => void;
  onOpenAllSpaces: () => void;
  onSelectSessionThread: (thread: SessionThreadSummary) => void;
  onDeleteSessionThread?: (thread: SessionThreadSummary) => void;
  onOpenCommand: () => void;
};

function RailIconButton({
  icon,
  label,
  active = false,
  badge = false,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  active?: boolean;
  badge?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-current={active ? "page" : undefined}
      onClick={onClick}
      className={cn(
        "relative flex size-9 shrink-0 items-center justify-center rounded-full transition-[background-color,color,transform] duration-fast active:scale-[0.94] lg:size-10",
        active
          ? "bg-hover-2 text-ink shadow-rail-active"
          : "text-ink-3 hover:bg-hover hover:text-ink",
      )}
    >
      {active && (
        <span
          aria-hidden
          className="absolute -left-0.5 top-2.5 bottom-2.5 w-[2.5px] rounded-full bg-accent"
        />
      )}
      {icon}
      {badge && (
        <span
          aria-hidden
          className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-amber"
        />
      )}
    </button>
  );
}

/**
 * 3-Zone Adaptive Floating Liquid Glass Navigation Rail:
 * - Zone 1 (Top-Left): Standalone Silan Cobalt Brand Emblem (mirrors top-right Workbench toggle).
 * - Zone 2 (Vertical Center `my-auto`): Sleek Liquid Glass Action Capsule right in thumb reach
 *   on portrait tablets and balanced with the centered Hero on desktop.
 * - Zone 3 (Bottom-Left): Detached circular Liquid Glass Settings Orb.
 * - Multi-plane scale: 46px tablet portrait -> 52px landscape -> 56px desktop -> 60px wide.
 */
export function NavigationRail({
  activeView,
  spaces,
  activeSpaceId,
  activeSessionId,
  isFreshHome,
  pendingCount,
  expandBtnRef,
  onExpand,
  onNewChat,
  onNavigateView,
  onSelectSpace,
  onOpenCommand,
}: SidebarSharedProps & {
  expandBtnRef?: React.RefObject<HTMLButtonElement | null>;
  onExpand: () => void;
}) {
  const isSpaceView = activeView === "space";
  const currentSpace = spaces.find((s) => s.id === activeSpaceId) ?? null;

  return (
    <aside
      aria-label="Silan 窄轨导航"
      className="flex h-full w-[60px] shrink-0 flex-col items-center justify-between pt-3 pb-[calc(18px+env(safe-area-inset-bottom,0px))] select-none lg:w-[68px] lg:pt-3.5 xl:w-[76px] 2xl:w-[84px]"
    >
      {/* Zone 1: Top-Left Standalone Brand Anchor */}
      <button
        type="button"
        title="Silan 首页"
        aria-label="回到 Silan 首页"
        onClick={onNewChat}
        className="mat-glass-rail flex size-10 shrink-0 items-center justify-center rounded-drawer transition-transform duration-fast hover:scale-[1.04] active:scale-[0.95] lg:size-11"
      >
        <SilanLogo size={26} variant="cobalt" className="lg:hidden" />
        <SilanLogo size={28} variant="cobalt" className="hidden lg:block" />
      </button>

      {/* Zone 2: Vertically-Centered Floating Liquid Glass Action Capsule */}
      <div className="mat-glass-rail my-auto flex h-fit w-[46px] flex-col items-center rounded-full py-2 lg:w-[52px] lg:py-2.5 xl:w-[56px] 2xl:w-[60px]">
        {/* Expand Sidebar */}
        <button
          ref={expandBtnRef}
          type="button"
          title="展开导航栏"
          aria-label="展开导航栏"
          onClick={onExpand}
          className="flex size-9 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-hover hover:text-ink lg:size-10"
        >
          <SidebarSimple size={17} />
        </button>

        <div className="mx-auto my-1 h-px w-5 shrink-0 bg-line lg:w-6" />

        {/* Core High-Signal Anchors (5 Icons — Silan 1.5px + Cobalt Duotone Active) */}
        <div className="flex flex-col items-center gap-1 lg:gap-1.5">
          <RailIconButton
            icon={
              <NotePencil
                size={17}
                weight={activeView === "home" && isFreshHome && activeSessionId === null ? "duotone" : "regular"}
                className={activeView === "home" && isFreshHome && activeSessionId === null ? "text-accent" : undefined}
              />
            }
            label="新对话"
            active={activeView === "home" && isFreshHome && activeSessionId === null}
            onClick={onNewChat}
          />
          <RailIconButton
            icon={<MagnifyingGlass size={17} />}
            label="全局搜索"
            onClick={onOpenCommand}
          />
          <RailIconButton
            icon={<SilanUiIcon name="commitment" size={18} active={activeView === "now"} />}
            label="此刻"
            active={activeView === "now"}
            badge={pendingCount > 0}
            onClick={() => onNavigateView("now")}
          />
          <RailIconButton
            icon={<SilanUiIcon name="memory" size={18} active={activeView === "knowledge"} />}
            label="知识"
            active={activeView === "knowledge"}
            onClick={() => onNavigateView("knowledge")}
          />
          <RailIconButton
            icon={<SilanUiIcon name="agent" size={18} active={activeView === "bots"} />}
            label="Bot"
            active={activeView === "bots"}
            onClick={() => onNavigateView("bots")}
          />
        </div>

        {/* Single Active-Space Anchor */}
        {currentSpace && (
          <>
            <div className="mx-auto my-1.5 h-px w-5 shrink-0 bg-line lg:w-6" />
            <button
              type="button"
              title={`当前空间：${currentSpace.name}`}
              aria-label={`打开空间 ${currentSpace.name}`}
              aria-current={isSpaceView ? "page" : undefined}
              onClick={() => onSelectSpace(currentSpace.id)}
              className={cn(
                "relative flex size-9 shrink-0 items-center justify-center rounded-full transition-colors lg:size-10",
                isSpaceView ? "bg-hover-2" : "hover:bg-hover",
              )}
            >
              {isSpaceView && (
                <span
                  aria-hidden
                  className="absolute -left-0.5 top-2.5 bottom-2.5 w-[2.5px] rounded-full bg-accent"
                />
              )}
              <span className="flex size-6.5 items-center justify-center rounded-row bg-ink text-meta font-medium text-surface shadow-btn-primary lg:size-7">
                {currentSpace.isCode ? <Code size={13} /> : currentSpace.monogram}
              </span>
            </button>
          </>
        )}
      </div>

      {/* Zone 3: Detached Bottom-Left Settings Orb */}
      <button
        type="button"
        title="设置与主权控制台"
        aria-label="设置"
        aria-current={activeView === "settings" ? "page" : undefined}
        onClick={() => onNavigateView("settings")}
        className={cn(
          "mat-glass-rail flex size-10 shrink-0 items-center justify-center rounded-full transition-[background-color,color,transform] duration-fast active:scale-[0.94] lg:size-11",
          activeView === "settings" ? "text-accent ring-1 ring-ring-accent" : "text-ink-3 hover:text-ink",
        )}
      >
        <GearSix size={17} weight={activeView === "settings" ? "duotone" : "regular"} />
      </button>
    </aside>
  );
}

function ExpandedRow({
  icon,
  label,
  active = false,
  count,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  active?: boolean;
  count?: string;
  onClick: () => void;
}) {
  return (
    <button
      data-row
      type="button"
      aria-current={active ? "page" : undefined}
      onClick={onClick}
      className={cn(
        "relative z-10 mx-2 flex h-9 items-center gap-2.5 rounded-row px-2.5 text-left transition-colors duration-micro",
        active && "bg-hover-2 group-hover/glide:bg-transparent",
      )}
    >
      <span className={cn("flex size-4.5 shrink-0 items-center justify-center", active ? "text-ink" : "text-ink-3")}>
        {icon}
      </span>
      <span
        className={cn(
          "min-w-0 flex-1 truncate text-ui",
          active ? "font-medium text-ink" : "text-ink-2",
        )}
      >
        {label}
      </span>
      {count && (
        <span className="shrink-0 font-mono text-meta tabular-nums text-ink-3">{count}</span>
      )}
    </button>
  );
}

/**
 * Sculpted Floating Expanded Navigation (matching Right Workbench architectural sheet language):
 * - Tablet/Phone overlay sheet: opens compact (`228px`) with 1-tap expand toggle (`228px <-> 308px`).
 * - Desktop docked sheet: inset floating card (`236px <-> 292px`) with specular hairline & smooth width transition.
 * - Zero mock data: renders only real daemon Spaces and real current-session threads.
 */
export function ExpandedNavigation({
  isOverlaySheet = false,
  onCollapse,
  activeView,
  spaces,
  activeSpaceId,
  sessionThreads,
  activeSessionId,
  isFreshHome,
  pendingCount,
  dark,
  onToggleDark,
  onNewChat,
  onNavigateView,
  onSelectSpace,
  onOpenAllSpaces,
  onSelectSessionThread,
  onDeleteSessionThread,
  onOpenCommand,
}: SidebarSharedProps & {
  isOverlaySheet?: boolean;
  onCollapse: () => void;
}) {
  const [threadQuery, setThreadQuery] = useState("");
  const [expandedWide, setExpandedWide] = useState(false);
  const isSpaceView = activeView === "space";
  const filteredThreads = sessionThreads.filter((t) =>
    t.title.toLowerCase().includes(threadQuery.trim().toLowerCase()),
  );

  const widthClass = isOverlaySheet
    ? expandedWide
      ? "w-[308px] max-w-[86vw]"
      : "w-[228px] max-w-[78vw]"
    : expandedWide
      ? "w-[292px]"
      : "w-[236px]";

  const panelInner = (
    <div
      className={cn(
        "mat-sheet flex h-full flex-col overflow-hidden rounded-sheet transition-[width] duration-sheet ease-rail select-none",
        widthClass,
      )}
    >
      {/* Header: Canon C-B Logo + Outfit Wordmark + Width Toggle + Collapse/Close */}
      <div className="mat-sheet-header flex h-[52px] shrink-0 items-center justify-between px-3">
        <button
          type="button"
          onClick={onNewChat}
          className="flex h-8 min-w-0 items-center gap-2 rounded-full px-1.5 transition-colors hover:bg-hover"
        >
          <SilanLogo size={22} variant="cobalt" />
          <span className="truncate font-display text-subhead font-normal tracking-normal text-ink">
            Silan
          </span>
        </button>

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            aria-label={expandedWide ? "恢复紧凑侧栏宽度" : "加宽侧边栏"}
            title={expandedWide ? "恢复紧凑宽度" : "加宽侧边栏"}
            onClick={() => setExpandedWide((v) => !v)}
            className="flex size-7.5 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-hover hover:text-ink"
          >
            {expandedWide ? <ArrowsInSimple size={14} /> : <ArrowsOutSimple size={14} />}
          </button>
          <button
            type="button"
            aria-label={isOverlaySheet ? "关闭导航" : "收起侧栏为窄轨"}
            title={isOverlaySheet ? "关闭导航" : "收起侧栏为窄轨"}
            onClick={onCollapse}
            className="flex size-7.5 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-hover hover:text-ink"
          >
            {isOverlaySheet ? <X size={15} /> : <SidebarSimple size={15} />}
          </button>
        </div>
      </div>

      {/* Global Search Pill */}
      <div className="px-2.5 pt-2.5 pb-2">
        <button
          type="button"
          onClick={onOpenCommand}
          className="flex h-8.5 w-full items-center gap-2 rounded-full bg-surface px-3 text-ui text-ink-3 shadow-pill transition-[box-shadow,color] duration-fast hover:text-ink-2 hover:shadow-pill-hover"
        >
          <MagnifyingGlass size={13.5} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate text-left">
            {expandedWide ? "搜索空间、文档与记忆" : "搜索…"}
          </span>
          <kbd className="shrink-0 rounded-full bg-page px-1.5 py-0.5 font-mono text-micro leading-none text-ink-3 shadow-keycap">
            {IS_MAC ? "⌘K" : "Ctrl K"}
          </kbd>
        </button>
      </div>

      {/* Primary Views */}
      <GlideMenu
        rowSelector="[data-row]"
        highlightClassName="mx-2 rounded-row bg-hover-2"
        className="group/glide flex flex-col gap-0.5"
      >
        <ExpandedRow
          icon={
            <NotePencil
              size={16}
              weight={activeView === "home" && isFreshHome && activeSessionId === null ? "duotone" : "regular"}
              className={activeView === "home" && isFreshHome && activeSessionId === null ? "text-accent" : undefined}
            />
          }
          label="新对话"
          active={activeView === "home" && isFreshHome && activeSessionId === null}
          onClick={onNewChat}
        />
        <ExpandedRow
          icon={<SilanUiIcon name="commitment" size={16.5} active={activeView === "now"} />}
          label="此刻"
          active={activeView === "now"}
          count={pendingCount > 0 ? String(pendingCount) : undefined}
          onClick={() => onNavigateView("now")}
        />
        <ExpandedRow
          icon={<SilanUiIcon name="memory" size={16.5} active={activeView === "knowledge"} />}
          label="知识"
          active={activeView === "knowledge"}
          onClick={() => onNavigateView("knowledge")}
        />
        <ExpandedRow
          icon={<SilanUiIcon name="agent" size={16.5} active={activeView === "bots"} />}
          label="Bot"
          active={activeView === "bots"}
          onClick={() => onNavigateView("bots")}
        />
      </GlideMenu>

      {/* Scrollable Middle: Real Spaces + Real Current-Session Threads */}
      <div className="mt-4 min-h-0 flex-1 overflow-y-auto">
        <div className="mx-4 mb-1.5 flex items-center justify-between text-meta font-medium tracking-caps text-ink-3">
          <span>空间</span>
          <button
            type="button"
            onClick={onOpenAllSpaces}
            className="transition-colors hover:text-ink"
          >
            全部
          </button>
        </div>

        {spaces.length === 0 ? (
          <div className="mat-card-dashed mx-3 rounded-popover px-3 py-2.5">
            <p className="text-meta text-ink-3">当前尚未创建空间</p>
            <button
              type="button"
              onClick={onOpenAllSpaces}
              className="mt-1.5 inline-flex items-center gap-1 text-ui font-medium text-accent-ink hover:underline"
            >
              <Plus size={13} />
              <span>新建第一个空间</span>
            </button>
          </div>
        ) : (
          <GlideMenu
            rowSelector="[data-row]"
            highlightClassName="mx-2 rounded-row bg-hover-2"
            className="group/glide flex flex-col gap-0.5"
          >
            {spaces.map((space) => {
              const selected = activeSpaceId === space.id;
              const pageActive = isSpaceView && selected;
              return (
                <button
                  key={space.id}
                  data-row
                  type="button"
                  aria-current={pageActive ? "page" : undefined}
                  aria-pressed={selected}
                  onClick={() => onSelectSpace(space.id)}
                  className={cn(
                    "relative z-10 mx-2 flex h-9 items-center gap-2.5 rounded-row px-2.5 text-left transition-colors duration-micro",
                    pageActive && "bg-hover-2 group-hover/glide:bg-transparent",
                  )}
                >
                  <span
                    className={cn(
                      "flex size-5 shrink-0 items-center justify-center rounded-badge text-micro font-medium transition-colors",
                      selected ? "bg-ink text-surface" : "bg-inset text-ink-2 shadow-hairline",
                    )}
                  >
                    {space.isCode ? <Code size={12} /> : space.monogram}
                  </span>
                  <span
                    className={cn(
                      "min-w-0 flex-1 truncate text-ui",
                      pageActive ? "font-medium text-ink" : selected ? "text-ink" : "text-ink-2",
                    )}
                  >
                    {space.name}
                  </span>
                </button>
              );
            })}
          </GlideMenu>
        )}

        {/* Persisted Space & Bot 1v1 Conversation History */}
        {sessionThreads.length > 0 && (
          <div className="mt-5">
            <div className="mx-4 mb-1.5 flex items-center justify-between text-meta font-medium tracking-caps text-ink-3">
              <span>历史对话</span>
              {sessionThreads.length > 4 && (
                <Input
                  uiSize="xs"
                  tone="surface"
                  value={threadQuery}
                  onChange={(e) => setThreadQuery(e.target.value)}
                  placeholder="筛选"
                  aria-label="筛选历史对话"
                  className="h-6 w-16 rounded-badge px-1.5 text-micro"
                />
              )}
            </div>
            <div className="flex flex-col gap-0.5">
              {filteredThreads.map((item) => {
                const active = activeSessionId === item.id && activeView === "home";
                return (
                  <div
                    key={item.id}
                    className={cn(
                      "group/conv mx-2 flex h-8 items-center gap-1 rounded-row px-2 transition-colors",
                      active
                        ? "bg-hover-2 font-medium text-ink"
                        : "text-ink-2 hover:bg-hover hover:text-ink",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectSessionThread(item)}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left text-ui"
                    >
                      <ChatText size={13} className="shrink-0 text-ink-3" />
                      <span className="min-w-0 flex-1 truncate">{item.title}</span>
                    </button>
                    {onDeleteSessionThread && (
                      <button
                        type="button"
                        aria-label={`删除对话 ${item.title}`}
                        title="删除历史对话"
                        onClick={() => onDeleteSessionThread(item)}
                        className="flex size-5.5 shrink-0 items-center justify-center rounded-badge text-ink-4 opacity-0 transition-opacity hover:bg-hover-2 hover:text-red group-hover/conv:opacity-100 focus:opacity-100"
                      >
                        <Trash size={11.5} />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Bottom System Row */}
      <div className="mx-2 mt-2 flex items-center justify-between border-t border-line-soft py-2">
        <button
          type="button"
          aria-current={activeView === "settings" ? "page" : undefined}
          onClick={() => onNavigateView("settings")}
          className={cn(
            "flex h-8.5 min-w-0 flex-1 items-center gap-2.5 rounded-full px-2.5 text-ui transition-colors",
            activeView === "settings"
              ? "bg-hover-2 font-medium text-ink"
              : "text-ink-3 hover:bg-hover hover:text-ink",
          )}
        >
          <GearSix
            size={15.5}
            weight={activeView === "settings" ? "duotone" : "regular"}
            className={activeView === "settings" ? "text-accent" : undefined}
          />
          <span>设置</span>
        </button>

        <button
          type="button"
          title={dark ? "切换浅色模式" : "切换深色模式"}
          aria-label={dark ? "切换浅色模式" : "切换深色模式"}
          onClick={onToggleDark}
          className="flex size-8.5 shrink-0 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-hover hover:text-ink"
        >
          {dark ? <Sun size={15.5} /> : <Moon size={15.5} />}
        </button>
      </div>
    </div>
  );

  if (isOverlaySheet) {
    return (
      <aside aria-label="Silan 主导航" className="h-full">
        {panelInner}
      </aside>
    );
  }

  return (
    <aside aria-label="Silan 主导航" className="h-full shrink-0 py-2.5 pl-2.5 pr-1">
      {panelInner}
    </aside>
  );
}
