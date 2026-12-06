import {
  formatSilanChineseCount,
  type SilanSidebarGroupRow,
  type SilanSidebarProjectChild,
} from "@t3tools/client-runtime/state/silan";
import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanConversation, SilanConversationId } from "@t3tools/contracts/silan/domain";
import { useGT } from "gt-react";
import { ChevronRightIcon, EllipsisIcon, GitForkIcon, PlusIcon } from "lucide-react";
import type { ReactElement } from "react";

import type {
  ArchivedSpaceRow,
  summarizeQuietSetAsideSpaces,
} from "../../components/settings/archivedItems.logic";
import { Button, InlineButton } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "../../lib/utils";
import { SilanCompanionAvatar, SilanGroupAvatar } from "../silanAvatars";
import { SilanSpaceSeal } from "../spaces";
import {
  resolveSilanTopicDisplayTitle,
  type SilanSidebarLooseTopicRow,
  type SilanSidebarSpaceRow,
} from "../spaces/silanSpaces.logic";
import type { parseActiveSilanCompanionRoute } from "./silanCompanionNavigation";

const rowHoverRevealClass =
  "inline-flex opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:opacity-100";

const projHoverRevealClass =
  "inline-flex opacity-0 group-focus-within/proj:opacity-100 group-hover/proj:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:opacity-100";

function IconBtnTooltip({
  label,
  side = "top",
  children,
}: {
  readonly label: string;
  readonly side?: "top" | "right" | "bottom";
  readonly children: ReactElement;
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipPopup side={side}>{label}</TooltipPopup>
    </Tooltip>
  );
}

function formatSpaceHoverSummary(
  row: SilanSidebarSpaceRow,
  isChinese: boolean,
  gt: ReturnType<typeof useGT>,
): string | null {
  const countStr = (n: number) => (isChinese ? formatSilanChineseCount(n) : String(n));
  const parts: string[] = [];

  if (row.status === "paused") {
    parts.push(gt("Paused", { $context: "silan space status" }));
  }

  if (row.leadBot) {
    parts.push(
      gt("{bot} leads", {
        bot: row.leadBot.name,
        $context: "silan sidebar project hover lead",
      }),
    );
  }

  const urgentTotal = row.waitingCount + row.failedCount;
  if (urgentTotal > 0) {
    parts.push(
      gt("{count, plural, one {# waiting} other {{countText} waiting}}", {
        count: urgentTotal,
        countText: countStr(urgentTotal),
        $context: "silan sidebar project hover waiting count",
      }),
    );
  }

  if (row.workingCount > 0) {
    parts.push(
      gt("{count, plural, one {# working} other {{countText} working}}", {
        count: row.workingCount,
        countText: countStr(row.workingCount),
        $context: "silan sidebar project hover working count",
      }),
    );
  }

  if (parts.length === 0) return null;
  return parts.join(isChinese ? "，" : ", ");
}

export interface SidebarSpacesSectionProps {
  readonly environmentId: EnvironmentId | null;
  readonly pathname: string;
  readonly onSilanRoute: boolean;
  readonly isMobile: boolean;
  readonly isChinese: boolean;
  readonly activeSpaceId: string | null;
  readonly activeConversationId: SilanConversationId | undefined;
  readonly activeCompanion: ReturnType<typeof parseActiveSilanCompanionRoute>;
  readonly visibleSpaceRows: ReadonlyArray<SilanSidebarSpaceRow>;
  readonly spaceGroupsBySpaceId: ReadonlyMap<string, ReadonlyArray<SilanSidebarGroupRow>>;
  readonly groupMetaById: ReadonlyMap<
    string,
    { readonly spaceId: string | null; readonly participantCount: number }
  >;
  readonly toggledSpaceIds: ReadonlySet<string>;
  readonly conversationById: ReadonlyMap<SilanConversationId, SilanConversation>;
  readonly conversationDetails: ReadonlyMap<
    SilanConversationId,
    {
      readonly conversation: SilanConversation | null;
      readonly messages: ReadonlyArray<{ readonly content: string }>;
    }
  >;
  readonly formatForkSidebarTooltip: (conv: SilanConversation) => string | undefined;
  readonly setAsideSummary: ReturnType<typeof summarizeQuietSetAsideSpaces>;
  readonly setAsideExpanded: boolean;
  readonly displayedSetAsideSpaces: ReadonlyArray<ArchivedSpaceRow>;
  readonly collapsedSpaceRestoreKeys: ReadonlySet<string>;
  readonly pendingSpaceRestoreKeys: ReadonlySet<string>;
  readonly canMutateSpace: boolean;
  readonly otherTopics: ReadonlyArray<SilanSidebarLooseTopicRow>;
  readonly shownOtherTopics: ReadonlyArray<SilanSidebarLooseTopicRow>;
  readonly defaultTopicLimit: number;
  readonly otherTopicsCollapsed: boolean;
  readonly showAllOtherTopics: boolean;
  readonly sidebarPinLabel: string;
  readonly sidebarUnpinLabel: string;
  readonly groupBadgeWord: string;
  readonly onOpenNewSpace: (seedConvId: SilanConversationId | null) => void;
  readonly onToggleSpaceExpand: (spaceId: string) => void;
  readonly onGoToSpace: (spaceId: string, dialog?: "mount" | "edit") => void;
  readonly onGoToGroup: (groupId: SilanSidebarGroupRow["id"]) => void;
  readonly onUpdateSpaceMeta: (
    spaceId: string,
    patch: { readonly pinned?: boolean },
  ) => Promise<unknown>;
  readonly onSetSpaceStatus: (spaceId: string, status: "active" | "paused") => Promise<unknown>;
  readonly onChildJump: (child: SilanSidebarProjectChild) => void;
  readonly onToggleSetAsideExpanded: () => void;
  readonly onRestoreSetAsideSpace: (row: ArchivedSpaceRow) => Promise<void>;
  readonly onToggleOtherTopicsCollapsed: () => void;
  readonly onToggleShowAllOtherTopics: () => void;
  readonly onStartLooseTopic: () => void;
  readonly onOpenTopicConversation: (conversationId: SilanConversationId) => void;
  readonly onAssignConversationToSpace: (
    conversationId: SilanConversationId,
    spaceId: string,
  ) => Promise<unknown>;
}

export function SidebarSpacesSection({
  environmentId,
  pathname,
  onSilanRoute,
  isMobile,
  isChinese,
  activeSpaceId,
  activeConversationId,
  activeCompanion,
  visibleSpaceRows,
  spaceGroupsBySpaceId,
  groupMetaById,
  toggledSpaceIds,
  conversationById,
  conversationDetails,
  formatForkSidebarTooltip,
  setAsideSummary,
  setAsideExpanded,
  displayedSetAsideSpaces,
  collapsedSpaceRestoreKeys,
  pendingSpaceRestoreKeys,
  canMutateSpace,
  otherTopics,
  shownOtherTopics,
  defaultTopicLimit,
  otherTopicsCollapsed,
  showAllOtherTopics,
  sidebarPinLabel,
  sidebarUnpinLabel,
  groupBadgeWord,
  onOpenNewSpace,
  onToggleSpaceExpand,
  onGoToSpace,
  onGoToGroup,
  onUpdateSpaceMeta,
  onSetSpaceStatus,
  onChildJump,
  onToggleSetAsideExpanded,
  onRestoreSetAsideSpace,
  onToggleOtherTopicsCollapsed,
  onToggleShowAllOtherTopics,
  onStartLooseTopic,
  onOpenTopicConversation,
  onAssignConversationToSpace,
}: SidebarSpacesSectionProps) {
  const gt = useGT();
  const youBadgeLabel = gt("You", {
    $context: "silan project child user badge",
  });

  return (
    <>
      {/* 1. Spaces Section */}
      <section aria-label={gt("Spaces")} data-silan-sidebar-spaces="">
        <div className="flex h-6 items-center ps-3 pe-1 pt-1 pb-1 text-2xs leading-3.75 font-medium text-muted-foreground">
          <span>{gt("Spaces")}</span>
          <span className="flex-1" />
          <IconBtnTooltip label={gt("New space")}>
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt("New space")}
              onClick={() => onOpenNewSpace(null)}
            >
              <PlusIcon strokeWidth={1.6} />
            </Button>
          </IconBtnTooltip>
        </div>

        {visibleSpaceRows.length === 0 ? (
          <p
            data-silan-no-spaces=""
            className="px-3 py-1 text-xs leading-relaxed text-muted-foreground"
          >
            {gt("No spaces yet. Create one whenever ongoing work takes shape.")}{" "}
            <InlineButton onClick={() => onOpenNewSpace(null)}>
              {gt("New space", { $context: "silan sidebar empty space action" })}
            </InlineButton>
          </p>
        ) : (
          visibleSpaceRows.map((space) => {
            const spaceGroups = spaceGroupsBySpaceId.get(space.id) ?? [];
            const hasChildren = spaceGroups.length > 0 || space.activeChildren.length > 0;
            const defaultExpanded = spaceGroups.length > 0;
            const expanded = defaultExpanded
              ? !toggledSpaceIds.has(space.id)
              : toggledSpaceIds.has(space.id);
            const isSelected = activeSpaceId === space.id;
            const hoverSummary = formatSpaceHoverSummary(space, isChinese, gt);

            const spacePrimaryButton = (
              <button
                type="button"
                aria-current={isSelected ? "page" : undefined}
                onClick={() => onGoToSpace(space.id)}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-lg py-1.5 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              >
                <span
                  className={cn("relative inline-block shrink-0", isMobile ? "size-5" : "size-6")}
                >
                  <SilanSpaceSeal
                    space={space}
                    state={space.ringState}
                    size={isMobile ? "sm" : "md"}
                    dimmed={space.status === "completed" || space.status === "abandoned"}
                  />
                  {space.leadBot ? (
                    <span
                      data-silan-cutout=""
                      className="absolute -end-1 -bottom-1 inline-flex rounded-full"
                    >
                      <SilanCompanionAvatar
                        avatar={space.leadBot.avatar}
                        diameterPx={14}
                        state="idle"
                      />
                    </span>
                  ) : null}
                </span>
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate text-sm leading-5",
                    isSelected ? "font-medium text-foreground" : "text-foreground",
                    (space.status === "completed" || space.status === "abandoned") &&
                      "text-muted-foreground",
                  )}
                >
                  {space.title}
                </span>
                {hoverSummary ? (
                  <span className="hidden max-w-28 truncate text-xs text-muted-foreground group-hover/proj:inline">
                    {hoverSummary}
                  </span>
                ) : null}
              </button>
            );

            return (
              <div key={space.id} data-silan-space-item={space.id}>
                <div
                  data-silan-row=""
                  data-selected={isSelected ? "" : undefined}
                  className="group/proj relative flex min-h-(--silan-row-h) items-center gap-1 ps-1.5 pe-2.5 hover:bg-silan-row data-selected:bg-silan-row-on data-selected:hover:bg-silan-row-on"
                >
                  {hasChildren ? (
                    <button
                      type="button"
                      aria-label={gt("Toggle items in {space}", { space: space.title })}
                      aria-expanded={expanded}
                      onClick={() => onToggleSpaceExpand(space.id)}
                      className="grid size-5 shrink-0 cursor-pointer place-items-center rounded text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
                    >
                      <ChevronRightIcon
                        aria-hidden="true"
                        strokeWidth={1.75}
                        className={cn("size-3.5 transition-transform", expanded && "rotate-90")}
                      />
                    </button>
                  ) : (
                    <span aria-hidden="true" className="size-5 shrink-0" />
                  )}

                  {hoverSummary ? (
                    <Tooltip>
                      <TooltipTrigger render={spacePrimaryButton} />
                      <TooltipPopup side="right">{hoverSummary}</TooltipPopup>
                    </Tooltip>
                  ) : (
                    spacePrimaryButton
                  )}

                  <span className={projHoverRevealClass}>
                    <Menu>
                      <IconBtnTooltip label={gt("More actions")}>
                        <MenuTrigger
                          render={
                            <Button
                              size="icon-xs"
                              variant="ghost-muted"
                              aria-label={gt("More actions for {name}", {
                                name: space.title,
                              })}
                            />
                          }
                        >
                          <EllipsisIcon strokeWidth={1.5} />
                        </MenuTrigger>
                      </IconBtnTooltip>
                      <MenuPopup align="end">
                        <MenuItem onClick={() => onGoToSpace(space.id)}>
                          {gt("Open space")}
                        </MenuItem>
                        <MenuItem onClick={() => onGoToSpace(space.id, "mount")}>
                          {gt("Manage mounts…")}
                        </MenuItem>
                        <MenuItem
                          onClick={() =>
                            void onUpdateSpaceMeta(space.id, { pinned: !space.pinned })
                          }
                        >
                          {space.pinned ? sidebarUnpinLabel : sidebarPinLabel}
                        </MenuItem>
                        <MenuSeparator />
                        {space.status === "active" ? (
                          <MenuItem onClick={() => void onSetSpaceStatus(space.id, "paused")}>
                            {gt("Pause space")}
                          </MenuItem>
                        ) : (
                          <MenuItem onClick={() => void onSetSpaceStatus(space.id, "active")}>
                            {gt("Resume space")}
                          </MenuItem>
                        )}
                      </MenuPopup>
                    </Menu>
                  </span>
                </div>

                {expanded && hasChildren ? (
                  <div data-silan-space-children={space.id} className="flex flex-col pb-1">
                    {spaceGroups.map((spaceGroup) => {
                      const isGroupSelected =
                        activeCompanion?.kind === "group" &&
                        activeCompanion.groupId === spaceGroup.id;
                      const participantCount = groupMetaById.get(spaceGroup.id)?.participantCount;
                      return (
                        <div
                          key={spaceGroup.id}
                          data-silan-row=""
                          data-silan-group-row={spaceGroup.id}
                          data-selected={isGroupSelected ? "" : undefined}
                          className="group/row relative flex h-8.5 items-center rounded-lg ps-7 pe-2.5 hover:bg-silan-row data-selected:bg-silan-row-on data-selected:hover:bg-silan-row-on"
                        >
                          <button
                            type="button"
                            aria-current={isGroupSelected ? "page" : undefined}
                            onClick={() => onGoToGroup(spaceGroup.id)}
                            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg py-1 text-start text-xs leading-4.5 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                          >
                            <SilanGroupAvatar
                              front={spaceGroup.frontAvatar}
                              back={spaceGroup.backAvatar}
                              state={spaceGroup.ringState}
                            />
                            <span
                              className={cn(
                                "min-w-0 flex-1 truncate",
                                isGroupSelected
                                  ? "font-medium text-foreground"
                                  : "text-foreground/90 group-hover/row:text-foreground",
                              )}
                            >
                              {spaceGroup.title}
                            </span>
                            <span className="shrink-0 text-2xs leading-4 text-muted-foreground tabular-nums">
                              {participantCount !== undefined
                                ? `${groupBadgeWord} · ${participantCount}`
                                : groupBadgeWord}
                            </span>
                          </button>
                        </div>
                      );
                    })}
                    {space.activeChildren.map((child) => {
                      const childConv =
                        child.jump.kind === "conversation"
                          ? conversationById.get(child.jump.conversationId)
                          : undefined;
                      const isForkedChild = Boolean(childConv?.forkedFrom);
                      const forkTooltip = childConv
                        ? formatForkSidebarTooltip(childConv)
                        : undefined;
                      const isChildSelected =
                        child.jump.kind === "conversation"
                          ? onSilanRoute && activeConversationId === child.jump.conversationId
                          : child.jump.kind === "bot"
                            ? activeCompanion?.kind === "bot" &&
                              activeCompanion.botId === child.jump.botId
                            : environmentId !== null &&
                              (pathname === `/${environmentId}/${child.jump.threadId}` ||
                                pathname ===
                                  `/${encodeURIComponent(environmentId)}/${encodeURIComponent(child.jump.threadId)}`);
                      const rowButton = (
                        <button
                          key={child.key}
                          type="button"
                          data-silan-row=""
                          data-selected={isChildSelected ? "" : undefined}
                          aria-current={isChildSelected ? "page" : undefined}
                          onClick={() => onChildJump(child)}
                          className={cn(
                            "flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-lg ps-8 pe-3 text-start text-xs leading-4.5 outline-none hover:bg-silan-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-selected:bg-silan-row-on data-selected:hover:bg-silan-row-on",
                            isChildSelected
                              ? "font-medium text-foreground"
                              : "text-muted-foreground",
                          )}
                        >
                          {child.actor.kind === "you" ? (
                            <span
                              aria-hidden="true"
                              data-silan-me-badge={child.ringState}
                              className="grid size-4.5 shrink-0 place-items-center rounded-full text-3xs leading-none text-foreground select-none"
                            >
                              {youBadgeLabel}
                            </span>
                          ) : (
                            <SilanCompanionAvatar
                              avatar={child.actor.avatar}
                              diameterPx={18}
                              state={child.ringState}
                            />
                          )}
                          <span className="min-w-0 flex-1 truncate">
                            {child.jump.kind === "conversation"
                              ? resolveSilanTopicDisplayTitle({
                                  title: child.title,
                                  messages: conversationDetails.get(child.jump.conversationId)
                                    ?.messages,
                                  fallback: gt("New topic"),
                                })
                              : child.title || gt("New topic")}
                          </span>
                          {child.actor.kind === "you" || child.actor.kind === "work" ? (
                            child.actor.runnerLabel ? (
                              <span className="shrink-0 text-xs text-muted-foreground">
                                {child.actor.runnerLabel}
                              </span>
                            ) : null
                          ) : null}
                          {isForkedChild ? (
                            <GitForkIcon
                              aria-hidden="true"
                              strokeWidth={1.5}
                              data-silan-fork-cue=""
                              className="size-3 shrink-0 text-muted-foreground/70 transition-opacity duration-(--silan-dur-press,120ms) ease-out"
                            />
                          ) : null}
                        </button>
                      );
                      return forkTooltip ? (
                        <Tooltip key={child.key}>
                          <TooltipTrigger delay={400} render={rowButton} />
                          <TooltipPopup side="right">{forkTooltip}</TooltipPopup>
                        </Tooltip>
                      ) : (
                        rowButton
                      );
                    })}
                  </div>
                ) : null}
              </div>
            );
          })
        )}

        {setAsideSummary.showRow ? (
          <div data-silan-sidebar-set-aside="" className="mt-1 flex flex-col">
            <button
              type="button"
              aria-expanded={setAsideExpanded}
              onClick={onToggleSetAsideExpanded}
              className="flex h-8 w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-3 text-xs text-muted-foreground transition-colors hover:bg-silan-row hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <ChevronRightIcon
                  aria-hidden="true"
                  strokeWidth={1.5}
                  className={cn(
                    "size-3.5 shrink-0 transition-transform",
                    setAsideExpanded && "rotate-90",
                  )}
                />
                <span className="truncate tabular-nums">
                  {setAsideSummary.visibleCount > 0
                    ? gt("Set aside · {count, plural, one {# space} other {# spaces}}", {
                        count: setAsideSummary.visibleCount,
                      })
                    : gt("Set aside")}
                </span>
              </span>
              <span className="shrink-0 text-muted-foreground">
                {setAsideExpanded
                  ? gt("Collapse", { $context: "silan archived disclosure" })
                  : gt("Expand", { $context: "silan archived disclosure" })}
              </span>
            </button>

            <div
              className="silan-collapse-row"
              data-collapsed={!setAsideExpanded ? "true" : undefined}
            >
              <div inert={!setAsideExpanded} className="flex flex-col ps-3 pt-0.5">
                {displayedSetAsideSpaces.map((row) => {
                  const isCollapsed = collapsedSpaceRestoreKeys.has(row.key);
                  return (
                    <div
                      key={row.key}
                      className="silan-collapse-row"
                      data-collapsed={isCollapsed ? "true" : undefined}
                    >
                      <div className="flex h-8.5 items-center justify-between gap-2 rounded-lg px-2 text-xs text-muted-foreground hover:bg-silan-row">
                        <span className="inline-flex min-w-0 items-center gap-2">
                          <SilanSpaceSeal space={row.space} size="sm" dimmed />
                          <span className="truncate">{row.space.title}</span>
                        </span>
                        <Button
                          type="button"
                          variant="primary-text"
                          size="xs"
                          disabled={
                            !canMutateSpace || pendingSpaceRestoreKeys.has(row.key) || isCollapsed
                          }
                          aria-label={gt("Restore {title}", { title: row.space.title })}
                          onClick={() => void onRestoreSetAsideSpace(row)}
                        >
                          {gt("Restore")}
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        ) : null}
      </section>

      {/* 2. Other Topics Section */}
      <section aria-label={gt("Other topics")} data-silan-sidebar-other-topics="">
        <div
          className={cn(
            "flex items-center ps-3 pe-1 pb-1 text-2xs leading-3.75 font-medium text-muted-foreground",
            isMobile ? "pt-2.5" : "pt-3.5",
          )}
        >
          <button
            type="button"
            aria-expanded={!otherTopicsCollapsed}
            onClick={onToggleOtherTopicsCollapsed}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded py-0.5 text-start outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            <span>{gt("Other topics")}</span>
            {(isMobile || otherTopicsCollapsed) && otherTopics.length > 0 ? (
              <span className="tabular-nums text-muted-foreground">· {otherTopics.length}</span>
            ) : null}
          </button>
          <IconBtnTooltip label={gt("New topic")}>
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt("New topic")}
              onClick={onStartLooseTopic}
            >
              <PlusIcon strokeWidth={1.5} />
            </Button>
          </IconBtnTooltip>
        </div>

        {!otherTopicsCollapsed && otherTopics.length > 0 ? (
          <div className="flex flex-col">
            {shownOtherTopics.map((topic) => {
              const isSelectedTopic = onSilanRoute && activeConversationId === topic.id;
              const topicConv = conversationById.get(topic.id);
              const isForkedTopic = Boolean(topicConv?.forkedFrom);
              const forkTooltip = topicConv ? formatForkSidebarTooltip(topicConv) : undefined;
              const displayTitle = resolveSilanTopicDisplayTitle({
                title: topic.title,
                messages: conversationDetails.get(topic.id)?.messages,
                fallback: gt("New topic"),
              });
              const topicButton = (
                <button
                  type="button"
                  aria-current={isSelectedTopic ? "page" : undefined}
                  onClick={() => onOpenTopicConversation(topic.id)}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg py-1 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                >
                  {topic.busy ? (
                    <span data-silan-spin-ring="" aria-hidden="true" className="size-3 shrink-0" />
                  ) : null}
                  <span
                    className={cn(
                      "min-w-0 flex-1 truncate text-xs leading-5",
                      isSelectedTopic
                        ? "font-medium text-foreground"
                        : "text-muted-foreground group-hover/row:text-foreground",
                    )}
                  >
                    {displayTitle}
                  </span>
                  {isForkedTopic ? (
                    <GitForkIcon
                      aria-hidden="true"
                      strokeWidth={1.5}
                      data-silan-fork-cue=""
                      className="size-3 shrink-0 text-muted-foreground/70"
                    />
                  ) : null}
                </button>
              );

              return (
                <div
                  key={topic.id}
                  data-silan-row=""
                  data-silan-loose-topic={topic.id}
                  data-selected={isSelectedTopic ? "" : undefined}
                  className={cn(
                    "group/row relative flex items-center gap-1 px-3 hover:bg-silan-row data-selected:bg-silan-row-on data-selected:hover:bg-silan-row-on",
                    isMobile ? "min-h-7.5" : "min-h-8.5",
                  )}
                >
                  {forkTooltip ? (
                    <Tooltip>
                      <TooltipTrigger delay={400} render={topicButton} />
                      <TooltipPopup side="right">{forkTooltip}</TooltipPopup>
                    </Tooltip>
                  ) : (
                    topicButton
                  )}

                  <span className={rowHoverRevealClass}>
                    <Menu>
                      <IconBtnTooltip label={gt("More actions")}>
                        <MenuTrigger
                          render={
                            <Button
                              size="icon-xs"
                              variant="ghost-muted"
                              aria-label={gt("More actions for {name}", {
                                name: displayTitle,
                              })}
                            />
                          }
                        >
                          <EllipsisIcon strokeWidth={1.5} />
                        </MenuTrigger>
                      </IconBtnTooltip>
                      <MenuPopup align="end">
                        {visibleSpaceRows.map((sp) => (
                          <MenuItem
                            key={sp.id}
                            onClick={() => void onAssignConversationToSpace(topic.id, sp.id)}
                          >
                            {gt("Move to “{space}”", { space: sp.title })}
                          </MenuItem>
                        ))}
                        {visibleSpaceRows.length > 0 ? <MenuSeparator /> : null}
                        <MenuItem onClick={() => onOpenNewSpace(topic.id)}>
                          {gt("New space with this topic…")}
                        </MenuItem>
                      </MenuPopup>
                    </Menu>
                  </span>
                </div>
              );
            })}

            {otherTopics.length > defaultTopicLimit ? (
              <button
                type="button"
                onClick={onToggleShowAllOtherTopics}
                className="flex h-7 w-full cursor-pointer items-center rounded-lg px-3 text-start text-xs text-muted-foreground hover:bg-silan-row hover:text-foreground"
              >
                {showAllOtherTopics
                  ? gt("Show fewer topics")
                  : gt("Show all {count} topics", { count: otherTopics.length })}
              </button>
            ) : null}
          </div>
        ) : null}
      </section>
    </>
  );
}
