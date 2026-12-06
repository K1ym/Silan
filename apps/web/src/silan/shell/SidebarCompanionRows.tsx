import {
  formatSilanChineseCount,
  type SilanSidebarBotRow,
  type SilanSidebarBotSubtitle,
  type SilanSidebarGroupRow,
} from "@t3tools/client-runtime/state/silan";
import type { SilanBotCategoryId, SilanBotId } from "@t3tools/contracts/silan/bots";
import { useGT } from "gt-react";
import { EllipsisIcon } from "lucide-react";
import type { ReactElement } from "react";

import { Button, InlineButton } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "../../lib/utils";
import { SilanCompanionAvatar, SilanGroupAvatar } from "../silanAvatars";
import type { parseActiveSilanCompanionRoute } from "./silanCompanionNavigation";

const rowHoverRevealClass =
  "inline-flex opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:opacity-100";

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

function formatBotSubtitle(
  subtitle: SilanSidebarBotSubtitle,
  gt: ReturnType<typeof useGT>,
): { readonly text: string; readonly tone: "muted" | "ochre" | "brick" } {
  switch (subtitle.kind) {
    case "activity": {
      const text =
        subtitle.projectTitle && !subtitle.headline.includes(subtitle.projectTitle)
          ? gt("{headline} in {project}", {
              headline: subtitle.headline,
              project: subtitle.projectTitle,
              $context: "silan sidebar bot live activity in project",
            })
          : subtitle.headline;
      return { text, tone: subtitle.tone };
    }
    case "hold":
      switch (subtitle.reason) {
        case "manual":
          return {
            text: gt("Paused", { $context: "silan bot hold badge" }),
            tone: "muted",
          };
        case "consecutiveFailures":
          return {
            text: gt("Paused after failures", { $context: "silan bot hold badge" }),
            tone: "brick",
          };
        case "budgetExceeded":
          return {
            text: gt("Paused at daily limit", { $context: "silan bot hold badge" }),
            tone: "ochre",
          };
        case "boundaryViolation":
          return {
            text: gt("Paused on boundary check", { $context: "silan bot hold badge" }),
            tone: "ochre",
          };
      }
      break;
    case "temporaryOrigin":
      if (subtitle.retiringSoon) {
        return {
          text: gt("Task finished, retires tomorrow", {
            $context: "silan temporary bot retiring subtitle",
          }),
          tone: "muted",
        };
      }
      if (subtitle.text) {
        return { text: subtitle.text, tone: "muted" };
      }
      return {
        text:
          subtitle.source === "ownerCreated"
            ? gt("Created by you", { $context: "silan bot source" })
            : gt("Drafted by Silan", { $context: "silan bot source" }),
        tone: "muted",
      };
  }
}

function formatGroupSubtitle(
  group: SilanSidebarGroupRow,
  isChinese: boolean,
  gt: ReturnType<typeof useGT>,
): { readonly text: string; readonly tone: "muted" | "ochre" | "brick" } {
  if (group.subtitle.kind === "activity") {
    return { text: group.subtitle.headline, tone: group.subtitle.tone };
  }
  const { leadKind, leadBotName, memberCount, goal } = group.subtitle;
  if (leadKind === "bot" && leadBotName) {
    return {
      text: gt("{lead} leads · {count} members", {
        lead: leadBotName,
        count: memberCount,
        $context: "silan sidebar group lead summary",
      }),
      tone: "muted",
    };
  }
  if (goal) {
    return { text: goal, tone: "muted" };
  }
  const countText = isChinese ? formatSilanChineseCount(memberCount) : String(memberCount);
  return {
    text: gt("{count, plural, one {# member} other {{countText} members}}", {
      count: memberCount,
      countText,
      $context: "silan sidebar group member count",
    }),
    tone: "muted",
  };
}

export type SidebarBotMutationKind =
  | { readonly type: "stop" }
  | { readonly type: "pin" }
  | { readonly type: "pauseResume" }
  | { readonly type: "moveCategory"; readonly categoryId: SilanBotCategoryId | null }
  | { readonly type: "remove" };

export function SidebarBotRow({
  bot,
  isMobile,
  activeCompanion,
  featuredNowBotId,
  namedCategories,
  pendingActionKey,
  canMutateBot,
  canStopBot,
  sidebarPinLabel,
  sidebarUnpinLabel,
  onGoToBotHub,
  onGoToBot,
  onBotMutation,
}: {
  readonly bot: SilanSidebarBotRow;
  readonly isMobile: boolean;
  readonly activeCompanion: ReturnType<typeof parseActiveSilanCompanionRoute>;
  readonly featuredNowBotId: SilanBotId | null;
  readonly namedCategories: ReadonlyArray<{
    readonly id: SilanBotCategoryId;
    readonly name: string;
  }>;
  readonly pendingActionKey: string | null;
  readonly canMutateBot: boolean;
  readonly canStopBot: boolean;
  readonly sidebarPinLabel: string;
  readonly sidebarUnpinLabel: string;
  readonly onGoToBotHub: (flow: "create" | "draft" | "group", withBotId?: SilanBotId) => void;
  readonly onGoToBot: (botId: SilanBotId, dialog?: "keep" | "rename" | "assign") => void;
  readonly onBotMutation: (
    key: string,
    bot: SilanSidebarBotRow,
    kind: SidebarBotMutationKind,
  ) => Promise<void>;
}) {
  const gt = useGT();
  const isSelected = activeCompanion?.kind === "bot" && activeCompanion.botId === bot.id;
  const isNowLinked = !isSelected && featuredNowBotId === bot.id;
  const formattedSubtitle = bot.subtitle ? formatBotSubtitle(bot.subtitle, gt) : null;
  const twoLine = formattedSubtitle !== null;
  const isTemporary = bot.tenancy === "temporary";

  const rowButton = (
    <button
      type="button"
      aria-current={isSelected ? "page" : undefined}
      onClick={() => onGoToBot(bot.id)}
      className={cn(
        "flex min-w-0 flex-1 cursor-pointer items-center rounded-lg text-start outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        isMobile ? "gap-2.5 py-1" : "gap-3 py-1.5",
      )}
    >
      <SilanCompanionAvatar
        avatar={bot.avatar}
        diameterPx={isMobile ? 22 : 28}
        state={bot.ringState}
      />
      <span className="flex min-w-0 flex-1 flex-col justify-center">
        <span
          className={cn(
            "truncate text-sm leading-5",
            isSelected
              ? "font-medium text-foreground"
              : twoLine || bot.ringState !== "idle"
                ? "text-foreground"
                : "text-muted-foreground group-hover/row:text-foreground",
          )}
        >
          {bot.name}
        </span>
        {formattedSubtitle ? (
          <span
            className={cn(
              "truncate text-xs leading-4",
              formattedSubtitle.tone === "ochre"
                ? "text-silan-ochre-foreground"
                : formattedSubtitle.tone === "brick"
                  ? "text-destructive"
                  : "text-muted-foreground",
            )}
          >
            {formattedSubtitle.text}
          </span>
        ) : null}
      </span>
    </button>
  );

  return (
    <div
      data-silan-row=""
      data-silan-bot-row={bot.id}
      data-selected={isSelected ? "" : undefined}
      data-now-linked={isNowLinked ? "" : undefined}
      className={cn(
        "group/row relative flex items-center gap-1 px-3 hover:bg-silan-row data-selected:bg-silan-row-on data-selected:hover:bg-silan-row-on",
        twoLine && !isMobile ? "min-h-13.5" : "min-h-(--silan-row-h)",
      )}
    >
      {!twoLine && bot.summary ? (
        <Tooltip>
          <TooltipTrigger render={rowButton} />
          <TooltipPopup side="right">{`${bot.runnerLabel} · ${bot.summary}`}</TooltipPopup>
        </Tooltip>
      ) : (
        rowButton
      )}
      <div className="flex shrink-0 items-center gap-1.5 text-xs">
        {!twoLine ? (
          <span className="hidden text-muted-foreground group-hover/row:inline">
            {bot.runnerLabel}
          </span>
        ) : null}
        {isTemporary ? (
          <InlineButton onClick={() => onGoToBot(bot.id, "keep")}>
            {gt("Keep", { $context: "silan keep temporary bot" })}
          </InlineButton>
        ) : null}
        <span className={rowHoverRevealClass}>
          <Menu>
            <IconBtnTooltip label={gt("More actions")}>
              <MenuTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt("More actions for {name}", { name: bot.name })}
                    disabled={pendingActionKey !== null}
                  />
                }
              >
                <EllipsisIcon strokeWidth={1.5} />
              </MenuTrigger>
            </IconBtnTooltip>
            <MenuPopup align="end">
              {bot.isBusy && canStopBot ? (
                <>
                  <MenuItem
                    onClick={() => void onBotMutation(`stop:${bot.id}`, bot, { type: "stop" })}
                  >
                    {gt("Stop")}
                  </MenuItem>
                  <MenuSeparator />
                </>
              ) : null}
              <MenuItem onClick={() => onGoToBotHub("group", bot.id)}>
                {gt("Add to group")}
              </MenuItem>
              {canMutateBot && bot.tenancy === "permanent" ? (
                <MenuItem onClick={() => void onBotMutation(`pin:${bot.id}`, bot, { type: "pin" })}>
                  {bot.pinned ? sidebarUnpinLabel : sidebarPinLabel}
                </MenuItem>
              ) : null}
              {canMutateBot ? (
                <MenuItem
                  onClick={() =>
                    void onBotMutation(`pause:${bot.id}`, bot, { type: "pauseResume" })
                  }
                >
                  {bot.lifecycle === "paused"
                    ? gt("Resume", { $context: "silan bot menu resume" })
                    : gt("Pause", { $context: "silan bot menu pause" })}
                </MenuItem>
              ) : null}
              {canMutateBot && bot.tenancy === "permanent" && namedCategories.length > 0 ? (
                <>
                  {namedCategories
                    .filter((cat) => cat.id !== bot.categoryId)
                    .map((cat) => (
                      <MenuItem
                        key={cat.id}
                        onClick={() =>
                          void onBotMutation(`move:${bot.id}:${cat.id}`, bot, {
                            type: "moveCategory",
                            categoryId: cat.id,
                          })
                        }
                      >
                        {gt("Move to {category}", { category: cat.name })}
                      </MenuItem>
                    ))}
                  {bot.categoryId !== null ? (
                    <MenuItem
                      onClick={() =>
                        void onBotMutation(`move:${bot.id}:none`, bot, {
                          type: "moveCategory",
                          categoryId: null,
                        })
                      }
                    >
                      {gt("Remove from category")}
                    </MenuItem>
                  ) : null}
                </>
              ) : null}
              <MenuItem onClick={() => onGoToBot(bot.id, "rename")}>{gt("Rename")}</MenuItem>
              {canMutateBot ? (
                <>
                  <MenuSeparator />
                  <MenuItem
                    variant="destructive"
                    onClick={() => void onBotMutation(`remove:${bot.id}`, bot, { type: "remove" })}
                  >
                    {gt("Remove")}
                  </MenuItem>
                </>
              ) : null}
            </MenuPopup>
          </Menu>
        </span>
      </div>
    </div>
  );
}

export function SidebarGroupRow({
  group,
  isChinese,
  activeCompanion,
  groupMetaById,
  groupBadgeWord,
  pendingActionKey,
  canStopBot,
  canMutateGroup,
  onGoToGroup,
  onStopGroupTasks,
  onArchiveGroup,
}: {
  readonly group: SilanSidebarGroupRow;
  readonly isChinese: boolean;
  readonly activeCompanion: ReturnType<typeof parseActiveSilanCompanionRoute>;
  readonly groupMetaById: ReadonlyMap<
    string,
    { readonly spaceId: string | null; readonly participantCount: number }
  >;
  readonly groupBadgeWord: string;
  readonly pendingActionKey: string | null;
  readonly canStopBot: boolean;
  readonly canMutateGroup: boolean;
  readonly onGoToGroup: (
    groupId: SilanSidebarGroupRow["id"],
    options?: {
      readonly panel?: "manage";
      readonly dialog?: "dissolve" | "addMember" | "rename" | "transferLead";
    },
  ) => void;
  readonly onStopGroupTasks: (group: SilanSidebarGroupRow) => Promise<void>;
  readonly onArchiveGroup: (group: SilanSidebarGroupRow) => Promise<void>;
}) {
  const gt = useGT();
  const isSelected = activeCompanion?.kind === "group" && activeCompanion.groupId === group.id;
  const sub = formatGroupSubtitle(group, isChinese, gt);
  const meta = groupMetaById.get(group.id);
  const count =
    meta?.participantCount ??
    (group.subtitle.kind === "leadSummary" ? group.subtitle.memberCount : undefined);

  return (
    <div
      data-silan-row=""
      data-silan-group-row={group.id}
      data-selected={isSelected ? "" : undefined}
      className="group/row relative flex min-h-14 items-center gap-1 px-3 hover:bg-silan-row data-selected:bg-silan-row-on data-selected:hover:bg-silan-row-on"
    >
      <button
        type="button"
        aria-current={isSelected ? "page" : undefined}
        onClick={() => onGoToGroup(group.id)}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-lg py-1.5 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <SilanGroupAvatar
          front={group.frontAvatar}
          back={group.backAvatar}
          state={group.ringState}
        />
        <span className="flex min-w-0 flex-1 flex-col justify-center">
          <span className="flex min-w-0 items-center gap-1.5">
            <span
              className={cn(
                "truncate text-sm leading-5 text-foreground",
                isSelected && "font-medium",
              )}
            >
              {group.title}
            </span>
            <span className="shrink-0 text-2xs leading-4 text-muted-foreground tabular-nums">
              {count !== undefined ? `${groupBadgeWord} · ${count}` : groupBadgeWord}
            </span>
          </span>
          <span
            className={cn(
              "truncate text-xs leading-4",
              sub.tone === "ochre"
                ? "text-silan-ochre-foreground"
                : sub.tone === "brick"
                  ? "text-destructive"
                  : "text-muted-foreground",
            )}
          >
            {sub.text}
          </span>
        </span>
      </button>
      <span className={rowHoverRevealClass}>
        <Menu>
          <IconBtnTooltip label={gt("More actions")}>
            <MenuTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt("More actions for {name}", { name: group.title })}
                  disabled={pendingActionKey !== null}
                />
              }
            >
              <EllipsisIcon strokeWidth={1.5} />
            </MenuTrigger>
          </IconBtnTooltip>
          <MenuPopup align="end">
            <MenuItem onClick={() => onGoToGroup(group.id, { panel: "manage" })}>
              {gt("Manage group…")}
            </MenuItem>
            <MenuItem
              onClick={() => onGoToGroup(group.id, { panel: "manage", dialog: "addMember" })}
            >
              {gt("Add member…", { $context: "silan group menu" })}
            </MenuItem>
            <MenuItem onClick={() => onGoToGroup(group.id, { panel: "manage", dialog: "rename" })}>
              {gt("Rename")}
            </MenuItem>
            {group.runningBotIds.length > 0 && canStopBot ? (
              <MenuItem onClick={() => void onStopGroupTasks(group)}>
                {gt("Stop running tasks")}
              </MenuItem>
            ) : null}
            {canMutateGroup ? (
              <MenuItem onClick={() => void onArchiveGroup(group)}>{gt("Archive group")}</MenuItem>
            ) : null}
            <MenuSeparator />
            <MenuItem
              variant="destructive"
              onClick={() => onGoToGroup(group.id, { dialog: "dissolve" })}
            >
              {gt("Dissolve group")}
            </MenuItem>
          </MenuPopup>
        </Menu>
      </span>
    </div>
  );
}
