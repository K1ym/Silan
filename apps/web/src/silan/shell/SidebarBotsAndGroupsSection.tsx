import type {
  SilanSidebarBotRow,
  SilanSidebarCategorySection,
  SilanSidebarGroupRow,
} from "@t3tools/client-runtime/state/silan";
import type { SilanBotCategoryId, SilanBotId } from "@t3tools/contracts/silan/bots";
import type { SilanRevision } from "@t3tools/contracts/silan/domain";
import { useGT } from "gt-react";
import { ChevronRightIcon, EllipsisIcon, PlusIcon, SearchIcon, XIcon } from "lucide-react";
import type { ReactElement } from "react";

import { Button, InlineButton } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "../../lib/utils";
import { SilanCompanionAvatar } from "../silanAvatars";
import { SilanEmptyIllustration } from "../silanEmptyIllustration";
import type { parseActiveSilanCompanionRoute } from "./silanCompanionNavigation";
import {
  SidebarBotRow,
  SidebarGroupRow,
  type SidebarBotMutationKind,
} from "./SidebarCompanionRows";

const catHoverRevealClass =
  "inline-flex opacity-0 group-focus-within/cat:opacity-100 group-hover/cat:opacity-100 has-data-popup-open:opacity-100";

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

function focusOnMount(element: HTMLInputElement | null) {
  if (element) {
    element.focus();
    element.select();
  }
}

export interface SidebarBotsAndGroupsSectionProps {
  readonly isMobile: boolean;
  readonly isChinese: boolean;
  readonly activeCompanion: ReturnType<typeof parseActiveSilanCompanionRoute>;
  readonly featuredNowBotId: SilanBotId | null;
  readonly botRosterLoading: boolean;
  readonly showCompactMobileBotsBar: boolean;
  readonly allSidebarBots: ReadonlyArray<SilanSidebarBotRow>;
  readonly waitingBotCount: number;
  readonly standaloneGroups: ReadonlyArray<SilanSidebarGroupRow>;
  readonly temporaryBots: ReadonlyArray<SilanSidebarBotRow>;
  readonly groupMetaById: ReadonlyMap<
    string,
    { readonly spaceId: string | null; readonly participantCount: number }
  >;
  readonly botSections: {
    readonly showSearchToggle: boolean;
    readonly hasAnyRosterItems: boolean;
    readonly searchEmpty: boolean;
    readonly helpingOut: { readonly collapsed: boolean } | null;
    readonly categories: ReadonlyArray<SilanSidebarCategorySection>;
  };
  readonly firstCompanionSection: "groups" | "helpingOut" | "categories" | "empty";
  readonly namedCategories: ReadonlyArray<{
    readonly id: SilanBotCategoryId;
    readonly name: string;
  }>;
  readonly groupsCollapsed: boolean;
  readonly searchOpen: boolean;
  readonly searchQuery: string;
  readonly creatingCategory: boolean;
  readonly newCategoryName: string;
  readonly categoryError: string | null;
  readonly renamingCategoryId: SilanBotCategoryId | null;
  readonly renamingCategoryValue: string;
  readonly pendingActionKey: string | null;
  readonly canMutateBot: boolean;
  readonly canMutateCategory: boolean;
  readonly canMutateGroup: boolean;
  readonly canStopBot: boolean;
  readonly sidebarPinLabel: string;
  readonly sidebarUnpinLabel: string;
  readonly groupBadgeWord: string;
  readonly onExpandMobileBots: () => void;
  readonly onToggleGroupsCollapsed: () => void;
  readonly onToggleHelpingOutCollapsed: () => void;
  readonly onSetSearchOpen: (open: boolean) => void;
  readonly onSetSearchQuery: (query: string) => void;
  readonly onBeginCreateCategory: () => void;
  readonly onCancelCreateCategory: () => void;
  readonly onChangeNewCategoryName: (value: string) => void;
  readonly onSubmitNewCategory: () => Promise<void>;
  readonly onBeginRenameCategory: (categoryId: SilanBotCategoryId, currentName: string) => void;
  readonly onCancelRenameCategory: () => void;
  readonly onChangeRenamingCategoryValue: (value: string) => void;
  readonly onSubmitRenameCategory: (section: SilanSidebarCategorySection) => Promise<void>;
  readonly onToggleCategory: (
    categoryId: SilanBotCategoryId,
    expectedRevision: SilanRevision,
    nextCollapsed: boolean,
  ) => Promise<void>;
  readonly onDeleteCategory: (section: SilanSidebarCategorySection) => Promise<void>;
  readonly onGoToBotHub: (flow: "create" | "draft" | "group", withBotId?: SilanBotId) => void;
  readonly onGoToBot: (botId: SilanBotId, dialog?: "keep" | "rename" | "assign") => void;
  readonly onGoToGroup: (
    groupId: SilanSidebarGroupRow["id"],
    options?: {
      readonly panel?: "manage";
      readonly dialog?: "dissolve" | "addMember" | "rename" | "transferLead";
    },
  ) => void;
  readonly onBotMutation: (
    key: string,
    bot: SilanSidebarBotRow,
    kind: SidebarBotMutationKind,
  ) => Promise<void>;
  readonly onStopGroupTasks: (group: SilanSidebarGroupRow) => Promise<void>;
  readonly onArchiveGroup: (group: SilanSidebarGroupRow) => Promise<void>;
}

export function SidebarBotsAndGroupsSection({
  isMobile,
  isChinese,
  activeCompanion,
  featuredNowBotId,
  botRosterLoading,
  showCompactMobileBotsBar,
  allSidebarBots,
  waitingBotCount,
  standaloneGroups,
  temporaryBots,
  groupMetaById,
  botSections,
  firstCompanionSection,
  namedCategories,
  groupsCollapsed,
  searchOpen,
  searchQuery,
  creatingCategory,
  newCategoryName,
  categoryError,
  renamingCategoryId,
  renamingCategoryValue,
  pendingActionKey,
  canMutateBot,
  canMutateCategory,
  canMutateGroup,
  canStopBot,
  sidebarPinLabel,
  sidebarUnpinLabel,
  groupBadgeWord,
  onExpandMobileBots,
  onToggleGroupsCollapsed,
  onToggleHelpingOutCollapsed,
  onSetSearchOpen,
  onSetSearchQuery,
  onBeginCreateCategory,
  onCancelCreateCategory,
  onChangeNewCategoryName,
  onSubmitNewCategory,
  onBeginRenameCategory,
  onCancelRenameCategory,
  onChangeRenamingCategoryValue,
  onSubmitRenameCategory,
  onToggleCategory,
  onDeleteCategory,
  onGoToBotHub,
  onGoToBot,
  onGoToGroup,
  onBotMutation,
  onStopGroupTasks,
  onArchiveGroup,
}: SidebarBotsAndGroupsSectionProps) {
  const gt = useGT();
  const hasStandaloneGroups = standaloneGroups.length > 0;
  const hasHelpingOut = temporaryBots.length > 0;
  const temporarySectionLabel = gt("Temporary", {
    $context: "silan sidebar temporary bots section",
  });
  const createBotMenuLabel = gt("Create a Bot…", { $context: "silan sidebar bot menu" });
  const draftBotMenuLabel = gt("Draft a Bot…", { $context: "silan sidebar bot menu" });
  const newGroupMenuLabel = gt("New group…", { $context: "silan sidebar bot menu" });

  const renderBotActionsControl = () => (
    <div className="flex shrink-0 items-center gap-0.5">
      {botSections.showSearchToggle || searchOpen ? (
        <IconBtnTooltip label={gt("Search bots")}>
          <Button
            size="icon-xs"
            variant={searchOpen ? "secondary" : "ghost-muted"}
            aria-label={gt("Search bots")}
            aria-pressed={searchOpen}
            onClick={() => {
              onSetSearchOpen(!searchOpen);
              if (searchOpen) onSetSearchQuery("");
            }}
          >
            <SearchIcon strokeWidth={1.5} />
          </Button>
        </IconBtnTooltip>
      ) : null}
      <Menu>
        <IconBtnTooltip label={gt("Add bot or group")}>
          <MenuTrigger
            render={
              <Button size="icon-xs" variant="ghost-muted" aria-label={gt("Add bot or group")} />
            }
          >
            <PlusIcon strokeWidth={1.5} />
          </MenuTrigger>
        </IconBtnTooltip>
        <MenuPopup align="end">
          <MenuItem onClick={() => onGoToBotHub("create")}>{createBotMenuLabel}</MenuItem>
          <MenuItem onClick={() => onGoToBotHub("draft")}>{draftBotMenuLabel}</MenuItem>
          <MenuItem onClick={() => onGoToBotHub("group")}>{newGroupMenuLabel}</MenuItem>
          {canMutateCategory ? (
            <>
              <MenuSeparator />
              <MenuItem onClick={onBeginCreateCategory}>{gt("New category")}</MenuItem>
            </>
          ) : null}
        </MenuPopup>
      </Menu>
    </div>
  );

  const renderBotRow = (bot: SilanSidebarBotRow) => (
    <SidebarBotRow
      key={bot.id}
      bot={bot}
      isMobile={isMobile}
      activeCompanion={activeCompanion}
      featuredNowBotId={featuredNowBotId}
      namedCategories={namedCategories}
      pendingActionKey={pendingActionKey}
      canMutateBot={canMutateBot}
      canStopBot={canStopBot}
      sidebarPinLabel={sidebarPinLabel}
      sidebarUnpinLabel={sidebarUnpinLabel}
      onGoToBotHub={onGoToBotHub}
      onGoToBot={onGoToBot}
      onBotMutation={onBotMutation}
    />
  );

  const renderGroupRow = (group: SilanSidebarGroupRow) => (
    <SidebarGroupRow
      key={group.id}
      group={group}
      isChinese={isChinese}
      activeCompanion={activeCompanion}
      groupMetaById={groupMetaById}
      groupBadgeWord={groupBadgeWord}
      pendingActionKey={pendingActionKey}
      canStopBot={canStopBot}
      canMutateGroup={canMutateGroup}
      onGoToGroup={onGoToGroup}
      onStopGroupTasks={onStopGroupTasks}
      onArchiveGroup={onArchiveGroup}
    />
  );

  const renderSearchAndCategoryCreateBanner = () => (
    <>
      {searchOpen ? (
        <div className="mt-1.5 mb-1 flex h-8 items-center gap-1.5 rounded-lg border border-input bg-background px-2.5">
          <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.5} />
          <input
            ref={focusOnMount}
            type="text"
            value={searchQuery}
            onChange={(event) => onSetSearchQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                onSetSearchOpen(false);
                onSetSearchQuery("");
              }
            }}
            placeholder={gt("Search", { $context: "silan sidebar bots search" })}
            aria-label={gt("Search bots")}
            className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
          />
          {searchQuery ? (
            <button
              type="button"
              aria-label={gt("Clear search")}
              onClick={() => onSetSearchQuery("")}
              className="grid size-5 shrink-0 cursor-pointer place-items-center rounded text-muted-foreground hover:text-foreground"
            >
              <XIcon className="size-3.5" strokeWidth={1.5} />
            </button>
          ) : null}
        </div>
      ) : null}
      {creatingCategory ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void onSubmitNewCategory();
          }}
          className="mt-1.5 mb-1 flex flex-col gap-1 px-1"
        >
          <div className="flex h-8 items-center gap-1.5 rounded-lg border border-input bg-background px-2.5 text-xs">
            <input
              ref={focusOnMount}
              type="text"
              maxLength={64}
              value={newCategoryName}
              onChange={(event) => onChangeNewCategoryName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  onCancelCreateCategory();
                }
              }}
              placeholder={gt("Category name", { $context: "silan sidebar bot category input" })}
              aria-label={gt("Category name")}
              className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
            />
            <InlineButton type="submit" disabled={pendingActionKey === "create-category"}>
              {gt("Add")}
            </InlineButton>
            <button
              type="button"
              aria-label={gt("Cancel")}
              onClick={onCancelCreateCategory}
              className="grid size-5 shrink-0 cursor-pointer place-items-center rounded text-muted-foreground hover:text-foreground"
            >
              <XIcon className="size-3.5" strokeWidth={1.5} />
            </button>
          </div>
          {categoryError ? (
            <p role="alert" className="px-1 text-xs text-destructive">
              {categoryError}
            </p>
          ) : null}
        </form>
      ) : categoryError ? (
        <p role="alert" className="px-3 py-1 text-xs text-destructive">
          {categoryError}
        </p>
      ) : null}
    </>
  );

  const renderEmptyBotsHint = () => (
    <p data-silan-no-bots="" className="px-3 py-1 text-xs leading-relaxed text-muted-foreground">
      {gt("No other Bots yet. Ask Silan to draft one when needed.")}{" "}
      <InlineButton onClick={() => onGoToBotHub("draft")}>
        {gt("Draft a Bot…", { $context: "silan sidebar empty bot action" })}
      </InlineButton>
    </p>
  );

  if (showCompactMobileBotsBar) {
    return (
      <section aria-label={gt("Bots")}>
        <div className="flex items-center ps-3 pe-1 pt-2.5 pb-1 text-2xs leading-3.75 font-medium text-muted-foreground">
          <button
            type="button"
            aria-expanded={false}
            onClick={onExpandMobileBots}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded py-0.5 text-start outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            <span>{gt("Bots")}</span>
          </button>
          {renderBotActionsControl()}
        </div>
        <button
          type="button"
          data-silan-bots-compact-bar=""
          onClick={onExpandMobileBots}
          className="flex min-h-9 w-full cursor-pointer items-center gap-2 rounded-lg bg-background px-2.5 py-1 text-start text-xs ring-1 ring-border ring-inset outline-none hover:bg-silan-row focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <span className="inline-flex items-center">
            {allSidebarBots.slice(0, 3).map((bot, idx) => (
              <span
                key={bot.id}
                data-silan-cutout=""
                className={cn("inline-flex rounded-full", idx > 0 && "-ms-1.5")}
              >
                <SilanCompanionAvatar avatar={bot.avatar} diameterPx={19} state={bot.ringState} />
              </span>
            ))}
          </span>
          <span className="truncate text-muted-foreground">
            {gt("{count, plural, one {# Bot} other {# Bots}}", {
              count: allSidebarBots.length,
            })}
          </span>
          {waitingBotCount > 0 ? (
            <span className="shrink-0 font-medium text-silan-ochre-foreground">
              {gt("· {count} waiting", { count: waitingBotCount })}
            </span>
          ) : null}
          <ChevronRightIcon
            aria-hidden="true"
            className="ms-auto size-3.5 shrink-0 text-muted-foreground"
            strokeWidth={1.6}
          />
        </button>
      </section>
    );
  }

  if (!botSections.hasAnyRosterItems && !botRosterLoading) {
    return (
      <section aria-label={gt("Bots")}>
        <div className="flex items-center ps-3 pe-1 pt-3.5 pb-1 text-2xs leading-3.75 font-medium text-muted-foreground">
          <span>{gt("Bots")}</span>
          <span className="flex-1" />
          {renderBotActionsControl()}
        </div>
        {renderSearchAndCategoryCreateBanner()}
        {renderEmptyBotsHint()}
      </section>
    );
  }

  return (
    <>
      {hasStandaloneGroups ? (
        <section
          aria-label={gt("Groups", { $context: "silan sidebar groups section" })}
          data-silan-sidebar-groups=""
        >
          <div className="flex items-center ps-3 pe-1 pt-4 pb-1 text-2xs leading-3.75 font-medium text-muted-foreground">
            <button
              type="button"
              aria-expanded={!groupsCollapsed}
              onClick={onToggleGroupsCollapsed}
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded py-0.5 text-start outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              <span className="truncate">
                {gt("Groups", { $context: "silan sidebar groups section" })}
              </span>
              {groupsCollapsed ? (
                <span className="tabular-nums text-muted-foreground">
                  {standaloneGroups.length}
                </span>
              ) : null}
            </button>
            {firstCompanionSection === "groups" ? renderBotActionsControl() : null}
            {groupsCollapsed ? (
              <ChevronRightIcon
                aria-hidden="true"
                strokeWidth={1.5}
                className="ms-1 size-3.5 shrink-0 text-muted-foreground"
              />
            ) : null}
          </div>
          {firstCompanionSection === "groups" ? renderSearchAndCategoryCreateBanner() : null}
          {!groupsCollapsed ? (
            <div className="flex flex-col">{standaloneGroups.map(renderGroupRow)}</div>
          ) : null}
        </section>
      ) : null}

      {botSections.helpingOut && hasHelpingOut ? (
        <section aria-label={temporarySectionLabel}>
          <div className="flex items-center ps-3 pe-1 pt-4 pb-1 text-2xs leading-3.75 font-medium text-muted-foreground">
            <button
              type="button"
              aria-expanded={!botSections.helpingOut.collapsed}
              onClick={onToggleHelpingOutCollapsed}
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded py-0.5 text-start outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              <span className="truncate">{temporarySectionLabel}</span>
              {botSections.helpingOut.collapsed ? (
                <span className="tabular-nums text-muted-foreground">{temporaryBots.length}</span>
              ) : null}
            </button>
            {firstCompanionSection === "helpingOut" ? renderBotActionsControl() : null}
            {botSections.helpingOut.collapsed ? (
              <ChevronRightIcon
                aria-hidden="true"
                strokeWidth={1.5}
                className="ms-1 size-3.5 shrink-0 text-muted-foreground"
              />
            ) : null}
          </div>
          {firstCompanionSection === "helpingOut" ? renderSearchAndCategoryCreateBanner() : null}
          {!botSections.helpingOut.collapsed ? (
            <div className="flex flex-col">{temporaryBots.map(renderBotRow)}</div>
          ) : null}
        </section>
      ) : null}

      {firstCompanionSection === "empty" ? (
        <section aria-label={gt("Bots")}>
          <div className="flex items-center ps-3 pe-1 pt-4 pb-1 text-2xs leading-3.75 font-medium text-muted-foreground">
            <span>{gt("Bots")}</span>
            <span className="flex-1" />
            {renderBotActionsControl()}
          </div>
          {renderSearchAndCategoryCreateBanner()}
          {!botSections.searchEmpty && !botRosterLoading ? renderEmptyBotsHint() : null}
        </section>
      ) : null}

      {botSections.categories.map((section, index) => {
        const isFirstBotSection = firstCompanionSection === "categories" && index === 0;
        const sectionTitle =
          section.name ??
          (hasHelpingOut || namedCategories.length > 0 ? gt("Permanent bots") : gt("Bots"));
        const isRenaming = section.id !== null && renamingCategoryId === section.id;

        return (
          <section key={section.id ?? "__uncategorized__"} aria-label={sectionTitle}>
            <div className="group/cat flex items-center ps-3 pe-1 pt-4 pb-1 text-2xs leading-3.75 font-medium text-muted-foreground">
              {isRenaming ? (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void onSubmitRenameCategory(section);
                  }}
                  className="flex min-w-0 flex-1 items-center gap-1"
                >
                  <input
                    ref={focusOnMount}
                    type="text"
                    maxLength={64}
                    value={renamingCategoryValue}
                    onChange={(event) => onChangeRenamingCategoryValue(event.target.value)}
                    onBlur={() => void onSubmitRenameCategory(section)}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") {
                        onCancelRenameCategory();
                      }
                    }}
                    aria-label={gt("Rename category")}
                    className="h-6 min-w-0 flex-1 rounded border border-input bg-background px-2 text-xs text-foreground outline-none"
                  />
                </form>
              ) : section.id !== null && section.revision !== null ? (
                <button
                  type="button"
                  aria-expanded={!section.collapsed}
                  onClick={() =>
                    void onToggleCategory(section.id!, section.revision!, !section.collapsed)
                  }
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded py-0.5 text-start outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                >
                  <span className="truncate">{sectionTitle}</span>
                  {section.collapsed ? (
                    <span className="tabular-nums text-muted-foreground">
                      {section.bots.length}
                    </span>
                  ) : null}
                </button>
              ) : (
                <span className="min-w-0 flex-1 truncate py-0.5">{sectionTitle}</span>
              )}

              {section.id !== null && canMutateCategory && !isRenaming ? (
                <span className={catHoverRevealClass}>
                  <Menu>
                    <IconBtnTooltip label={gt("Category options")}>
                      <MenuTrigger
                        render={
                          <Button
                            size="icon-xs"
                            variant="ghost-muted"
                            aria-label={gt("Options for {category}", {
                              category: sectionTitle,
                            })}
                          />
                        }
                      >
                        <EllipsisIcon strokeWidth={1.5} />
                      </MenuTrigger>
                    </IconBtnTooltip>
                    <MenuPopup align="end">
                      <MenuItem
                        onClick={() => onBeginRenameCategory(section.id!, section.name ?? "")}
                      >
                        {gt("Rename")}
                      </MenuItem>
                      {section.bots.length === 0 ? (
                        <>
                          <MenuSeparator />
                          <MenuItem
                            variant="destructive"
                            onClick={() => void onDeleteCategory(section)}
                          >
                            {gt("Delete category")}
                          </MenuItem>
                        </>
                      ) : null}
                    </MenuPopup>
                  </Menu>
                </span>
              ) : null}

              {isFirstBotSection ? renderBotActionsControl() : null}

              {section.collapsed && !isRenaming ? (
                <ChevronRightIcon
                  aria-hidden="true"
                  strokeWidth={1.5}
                  className="ms-1 size-3.5 shrink-0 text-muted-foreground"
                />
              ) : null}
            </div>

            {isFirstBotSection ? renderSearchAndCategoryCreateBanner() : null}

            {!section.collapsed ? (
              <div className="flex flex-col">{section.bots.map(renderBotRow)}</div>
            ) : null}
          </section>
        );
      })}

      {botSections.searchEmpty ? (
        <div data-silan-search-empty="" className="flex flex-col items-start gap-2.5 px-3 py-4">
          <SilanEmptyIllustration id="search-empty" maxWidthPx={156} />
          <p className="text-xs leading-relaxed text-muted-foreground">
            {gt('Nothing matched "{query}".', { query: searchQuery.trim() })}
          </p>
          <span className="text-xs">
            <InlineButton onClick={() => onSetSearchQuery("")}>{gt("Clear search")}</InlineButton>
          </span>
        </div>
      ) : null}
    </>
  );
}
