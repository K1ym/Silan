import type { SilanSpaceId, SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import { pageName } from "@t3tools/notes/core/block-tree";
import type { NotePage } from "@t3tools/notes/core/types";
import { useGT } from "gt-react";
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, EllipsisIcon, PlusIcon } from "lucide-react";
import type { DragEvent, MouseEvent } from "react";

import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../../components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "../../lib/utils";
import { SilanSpaceSeal } from "../spaces/SilanSpaceSeal";
import type {
  SilanNotesSection,
  SilanNotesSpaceDescriptor,
  SilanNotesTreeNode,
} from "./silanNotes.logic";

const rowHoverRevealClass =
  "inline-flex opacity-0 group-focus-within/nrow:opacity-100 group-hover/nrow:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:opacity-100";

const secHoverRevealClass =
  "hidden group-focus-within/nsec:inline-flex group-hover/nsec:inline-flex has-data-popup-open:inline-flex";

function focusInputOnMount(element: HTMLInputElement | null) {
  if (element) {
    element.focus();
    element.select();
  }
}

function isImeComposing(event: {
  readonly nativeEvent: KeyboardEvent;
  readonly keyCode?: number;
}): boolean {
  return event.nativeEvent.isComposing || event.keyCode === 229;
}

export type SilanNotesDropIndicator =
  | {
      readonly kind: "row";
      readonly targetId: SilanWorkObjectId;
      readonly zone: "before" | "inside" | "after";
    }
  | {
      readonly kind: "space";
      readonly sectionId: string;
      readonly spaceId: SilanSpaceId | null;
    };

export function SilanNotesTree({
  sections,
  spaces,
  rootTargetPages,
  otherMoveLabel,
  untitledLabel,
  activePageId,
  selectedSet,
  collapsingPageIds,
  canWrite,
  renamingPageId,
  renameDraft,
  draggedId,
  dropIndicator,
  onToggleSectionCollapsed,
  onTogglePageCollapsed,
  onRowClick,
  onStartRename,
  onRenameDraftChange,
  onCommitRename,
  onCancelRename,
  onCreateNote,
  onTogglePin,
  onMoveToSpace,
  onMoveUnderParent,
  onArchive,
  onTrash,
  onDragStartRow,
  onDragEndRow,
  onRowDragOver,
  onRowDrop,
  onSectionDragOver,
  onSectionDragLeave,
  onSectionDrop,
}: {
  readonly sections: readonly SilanNotesSection[];
  readonly spaces: readonly SilanNotesSpaceDescriptor[];
  readonly rootTargetPages: readonly NotePage[];
  readonly otherMoveLabel: string;
  readonly untitledLabel: string;
  readonly activePageId: SilanWorkObjectId | null;
  readonly selectedSet: ReadonlySet<SilanWorkObjectId>;
  readonly collapsingPageIds?: ReadonlySet<SilanWorkObjectId> | undefined;
  readonly canWrite: boolean;
  readonly renamingPageId: SilanWorkObjectId | null;
  readonly renameDraft: string;
  readonly draggedId: SilanWorkObjectId | null;
  readonly dropIndicator: SilanNotesDropIndicator | null;
  readonly onToggleSectionCollapsed: (sectionId: string) => void;
  readonly onTogglePageCollapsed: (pageId: string) => void;
  readonly onRowClick: (event: MouseEvent<HTMLButtonElement>, id: SilanWorkObjectId) => void;
  readonly onStartRename: (id: SilanWorkObjectId, currentTitle: string) => void;
  readonly onRenameDraftChange: (draft: string) => void;
  readonly onCommitRename: (id: SilanWorkObjectId) => void;
  readonly onCancelRename: () => void;
  readonly onCreateNote: (options: {
    readonly parentId?: string | null;
    readonly spaceId?: SilanSpaceId | null;
  }) => void;
  readonly onTogglePin: (id: SilanWorkObjectId) => void;
  readonly onMoveToSpace: (ids: readonly SilanWorkObjectId[], spaceId: SilanSpaceId | null) => void;
  readonly onMoveUnderParent: (
    ids: readonly SilanWorkObjectId[],
    parentId: SilanWorkObjectId,
  ) => void;
  readonly onArchive: (id: SilanWorkObjectId) => void;
  readonly onTrash: (id: SilanWorkObjectId) => void;
  readonly onDragStartRow: (event: DragEvent<HTMLDivElement>, id: SilanWorkObjectId) => void;
  readonly onDragEndRow: () => void;
  readonly onRowDragOver: (event: DragEvent<HTMLDivElement>, row: SilanNotesTreeNode) => void;
  readonly onRowDrop: (
    event: DragEvent<HTMLDivElement>,
    row: SilanNotesTreeNode,
    section: SilanNotesSection,
  ) => void;
  readonly onSectionDragOver: (
    event: DragEvent<HTMLDivElement>,
    section: SilanNotesSection,
  ) => void;
  readonly onSectionDragLeave: (section: SilanNotesSection) => void;
  readonly onSectionDrop: (event: DragEvent<HTMLDivElement>, section: SilanNotesSection) => void;
}) {
  const gt = useGT();

  return (
    <div data-testid="silan-notes-tree" className="flex flex-col pt-0.5">
      {sections.map((section, sectionIdx) => {
        const isDropSpace =
          dropIndicator?.kind === "space" && dropIndicator.sectionId === section.id;

        return (
          <div key={section.id} className={cn("flex flex-col", sectionIdx > 0 && "mt-2")}>
            <div
              data-silan-notes-sec-hd=""
              data-silan-notes-drop={isDropSpace ? "category" : undefined}
              onDragOver={(event) => onSectionDragOver(event, section)}
              onDragLeave={() => onSectionDragLeave(section)}
              onDrop={(event) => onSectionDrop(event, section)}
              className={cn(
                "group/nsec sticky top-0 z-10 flex h-6.5 items-center bg-(--silan-side-panel) pr-4.5 pl-7.5 text-xs",
                isDropSpace && "mx-2.5 rounded-md pr-2 pl-5",
              )}
            >
              <button
                type="button"
                aria-expanded={!section.collapsed}
                onClick={() => onToggleSectionCollapsed(section.id)}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-start text-current outline-hidden hover:text-foreground focus-visible:text-foreground"
              >
                <span
                  aria-hidden="true"
                  className="absolute left-1.5 grid size-3.5 place-items-center text-current"
                >
                  {section.collapsed ? (
                    <ChevronRightIcon className="size-3" />
                  ) : (
                    <ChevronDownIcon className="size-3" />
                  )}
                </span>
                {section.monogram ? (
                  <SilanSpaceSeal
                    space={{
                      id: section.spaceId,
                      title: section.label,
                      monogram: section.monogram,
                    }}
                    size="xs"
                  />
                ) : null}
                <span className="truncate">{section.label}</span>
              </button>

              <span
                data-silan-mono=""
                className={cn(
                  "ms-auto shrink-0 text-2xs font-normal text-current tabular-nums",
                  canWrite &&
                    "group-hover/nsec:hidden group-focus-within/nsec:hidden has-data-popup-open:hidden",
                )}
              >
                {section.totalNoteCount}
              </span>

              {canWrite ? (
                <span className={cn("ms-auto items-center gap-0.5", secHoverRevealClass)}>
                  <button
                    type="button"
                    aria-label={gt("New note in {space}", {
                      space: section.label,
                      $context: "silan notes new in space",
                    })}
                    onClick={() => onCreateNote({ spaceId: section.spaceId })}
                    className="grid size-5.5 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-silan-row hover:text-foreground"
                  >
                    <PlusIcon className="size-3.5" />
                  </button>
                </span>
              ) : null}
            </div>

            {!section.collapsed
              ? section.rows.map((row) => {
                  const isActive = selectedSet.size === 0 && activePageId === row.id;
                  const isMultiSelected = selectedSet.has(row.id);
                  const isRenaming = renamingPageId === row.id;
                  const rowDrop =
                    dropIndicator?.kind === "row" && dropIndicator.targetId === row.id
                      ? dropIndicator.zone
                      : null;
                  // Out-hung chevron sits outside the highlight box; root & section labels share the 30px axis.
                  const rowMarginStartPx =
                    row.depth === 0
                      ? 22
                      : row.hasChildren
                        ? 42 + (row.depth - 1) * 16
                        : 38 + (row.depth - 1) * 16;
                  const rowPadStartPx = row.depth > 0 && row.hasChildren ? 6 : 8;
                  const chevronStartPx = row.depth === 0 ? 6 : 28 + (row.depth - 1) * 16;

                  if (isRenaming) {
                    return (
                      <div key={row.id} className="relative py-px">
                        {Array.from({ length: row.depth }, (_, step) => 35 + step * 16).map(
                          (offsetPx) => (
                            <span
                              key={offsetPx}
                              aria-hidden="true"
                              style={{ insetInlineStart: `${offsetPx}px` }}
                              className="pointer-events-none absolute inset-y-0 w-px bg-border"
                            />
                          ),
                        )}
                        <div
                          data-silan-notes-rename=""
                          style={{
                            marginInlineStart: `${rowMarginStartPx}px`,
                            paddingInlineStart: `${rowPadStartPx}px`,
                          }}
                          className="mr-2.5 flex h-8 items-center rounded-lg bg-background pr-2"
                        >
                          <input
                            ref={focusInputOnMount}
                            type="text"
                            value={renameDraft}
                            aria-label={gt("Note title")}
                            onChange={(event) => onRenameDraftChange(event.target.value)}
                            onBlur={() => onCommitRename(row.id)}
                            onKeyDown={(event) => {
                              if (isImeComposing(event)) return;
                              if (event.key === "Enter") {
                                event.preventDefault();
                                onCommitRename(row.id);
                              } else if (event.key === "Escape") {
                                event.preventDefault();
                                onCancelRename();
                              }
                            }}
                            className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-hidden"
                          />
                        </div>
                      </div>
                    );
                  }

                  const subpageCandidates = rootTargetPages.filter((item) => item.id !== row.id);
                  const isCollapsing = collapsingPageIds?.has(row.id) ?? false;

                  return (
                    <div
                      key={row.id}
                      className="silan-collapse-row"
                      data-collapsed={isCollapsing ? "true" : undefined}
                    >
                      <div className="group/nrow relative py-px">
                        {rowDrop === "before" ? (
                          <div
                            data-silan-notes-insert-line=""
                            style={{ marginInlineStart: `${30 + row.depth * 16}px` }}
                            className="mr-2.5"
                          />
                        ) : null}

                        {/* 3px cobalt bar flush on the sidebar's left edge */}
                        {isActive ? (
                          <span aria-hidden="true" data-silan-note-active-bar="" />
                        ) : null}

                        {/* Continuous 1px vertical hierarchy guide lines outside subpage highlight cards */}
                        {Array.from({ length: row.depth }, (_, step) => 35 + step * 16).map(
                          (offsetPx) => (
                            <span
                              key={offsetPx}
                              aria-hidden="true"
                              style={{ insetInlineStart: `${offsetPx}px` }}
                              className="pointer-events-none absolute inset-y-0 w-px bg-border"
                            />
                          ),
                        )}

                        {/* Out-hung expand/collapse chevron strictly outside [data-silan-note-row] */}
                        {row.hasChildren ? (
                          <button
                            type="button"
                            aria-label={
                              row.collapsed ? gt("Expand subpages") : gt("Collapse subpages")
                            }
                            aria-expanded={!row.collapsed}
                            style={{ insetInlineStart: `${chevronStartPx}px` }}
                            onClick={(event) => {
                              event.stopPropagation();
                              onTogglePageCollapsed(row.id);
                            }}
                            className={cn(
                              "absolute top-1/2 z-10 grid size-3.5 -translate-y-1/2 cursor-pointer place-items-center rounded-xs text-muted-foreground hover:text-foreground",
                              row.depth > 0 && "bg-(--silan-side-panel)",
                            )}
                          >
                            {row.collapsed ? (
                              <ChevronRightIcon className="size-3" />
                            ) : (
                              <ChevronDownIcon className="size-3" />
                            )}
                          </button>
                        ) : null}

                        <div
                          data-glide-item=""
                          data-active={isActive ? "true" : undefined}
                          data-multi-selected={isMultiSelected ? "true" : undefined}
                          data-silan-note-row={row.id}
                          data-silan-notes-drop={rowDrop === "inside" ? "subpage" : undefined}
                          draggable={canWrite}
                          onDragStart={(event) => onDragStartRow(event, row.id)}
                          onDragEnd={onDragEndRow}
                          onDragOver={(event) => onRowDragOver(event, row)}
                          onDrop={(event) => onRowDrop(event, row, section)}
                          style={{
                            marginInlineStart: `${rowMarginStartPx}px`,
                            paddingInlineStart: `${rowPadStartPx}px`,
                          }}
                          className={cn(
                            "relative mr-2.5 flex h-8 items-center rounded-lg pr-2",
                            row.depth > 0 && !isActive && !isMultiSelected
                              ? "text-muted-foreground"
                              : "text-foreground",
                            (isActive || isMultiSelected) && "font-medium",
                            draggedId === row.id && "opacity-35",
                          )}
                        >
                          <button
                            type="button"
                            aria-current={isActive ? "page" : undefined}
                            onClick={(event) => onRowClick(event, row.id)}
                            onDoubleClick={() => {
                              if (!canWrite) return;
                              onStartRename(row.id, row.title);
                            }}
                            className="min-w-0 flex-1 cursor-pointer truncate text-start outline-hidden focus-visible:underline"
                          >
                            {row.title}
                          </button>

                          {rowDrop === "inside" ? (
                            <span className="ms-1.5 shrink-0 text-xs font-medium text-primary">
                              {gt("Drop as subpage", { $context: "silan notes drag subpage" })}
                            </span>
                          ) : row.collapsed && row.descendantCount > 0 ? (
                            <span
                              data-silan-mono=""
                              className="ms-1.5 shrink-0 text-xs font-normal text-muted-foreground tabular-nums group-hover/nrow:hidden"
                            >
                              {row.descendantCount}
                            </span>
                          ) : null}

                          {canWrite && rowDrop !== "inside" ? (
                            <span
                              className={cn(
                                "ms-1 shrink-0 items-center gap-0.5",
                                rowHoverRevealClass,
                              )}
                            >
                              <Tooltip>
                                <TooltipTrigger
                                  render={
                                    <button
                                      type="button"
                                      aria-label={gt("New subpage")}
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        onCreateNote({ parentId: row.id });
                                      }}
                                      className="grid size-5.5 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-silan-row-on hover:text-foreground"
                                    />
                                  }
                                >
                                  <PlusIcon className="size-3.5" />
                                </TooltipTrigger>
                                <TooltipPopup side="top">{gt("New subpage")}</TooltipPopup>
                              </Tooltip>

                              <Menu>
                                <MenuTrigger
                                  render={
                                    <button
                                      type="button"
                                      aria-label={gt("More options for {title}", {
                                        title: row.title,
                                      })}
                                      onClick={(event) => event.stopPropagation()}
                                      className="grid size-5.5 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-silan-row-on hover:text-foreground"
                                    />
                                  }
                                >
                                  <EllipsisIcon className="size-3.5" />
                                </MenuTrigger>
                                <MenuPopup align="start">
                                  <MenuItem onClick={() => onStartRename(row.id, row.title)}>
                                    {gt("Rename")}
                                  </MenuItem>
                                  <MenuItem onClick={() => onCreateNote({ parentId: row.id })}>
                                    {gt("New subpage")}
                                  </MenuItem>
                                  <MenuItem onClick={() => onTogglePin(row.id)}>
                                    {row.pinned
                                      ? gt("Unpin", { $context: "silan note pin" })
                                      : gt("Pin", { $context: "silan note pin" })}
                                  </MenuItem>

                                  <MenuSub>
                                    <MenuSubTrigger>
                                      {gt("Move to space…", {
                                        $context: "silan notes move to space",
                                      })}
                                    </MenuSubTrigger>
                                    <MenuSubPopup>
                                      {spaces.length > 0 ? (
                                        <MenuGroup>
                                          <MenuGroupLabel>
                                            {gt("Spaces", { $context: "silan notes spaces group" })}
                                          </MenuGroupLabel>
                                          {spaces.map((space) => {
                                            const current =
                                              row.spaceId === space.id && !row.parentId;
                                            return (
                                              <MenuItem
                                                key={space.id}
                                                onClick={() => onMoveToSpace([row.id], space.id)}
                                              >
                                                <SilanSpaceSeal space={space} size="xs" />
                                                <span className="truncate">{space.title}</span>
                                                {current ? (
                                                  <CheckIcon className="ms-auto size-3.5 text-primary" />
                                                ) : null}
                                              </MenuItem>
                                            );
                                          })}
                                        </MenuGroup>
                                      ) : null}
                                      {spaces.length > 0 ? <MenuSeparator /> : null}
                                      <MenuItem onClick={() => onMoveToSpace([row.id], null)}>
                                        <span className="truncate">{otherMoveLabel}</span>
                                        {row.spaceId === null && !row.parentId ? (
                                          <CheckIcon className="ms-auto size-3.5 text-primary" />
                                        ) : null}
                                      </MenuItem>
                                      {subpageCandidates.length > 0 ? (
                                        <>
                                          <MenuSeparator />
                                          <MenuGroup>
                                            <MenuGroupLabel>{gt("As subpage of")}</MenuGroupLabel>
                                            {subpageCandidates.map((targetPage) => (
                                              <MenuItem
                                                key={targetPage.id}
                                                onClick={() =>
                                                  onMoveUnderParent(
                                                    [row.id],
                                                    targetPage.id as SilanWorkObjectId,
                                                  )
                                                }
                                              >
                                                <span className="truncate">
                                                  {pageName(targetPage) || untitledLabel}
                                                </span>
                                              </MenuItem>
                                            ))}
                                          </MenuGroup>
                                        </>
                                      ) : null}
                                    </MenuSubPopup>
                                  </MenuSub>

                                  <MenuSeparator />
                                  <MenuItem onClick={() => onArchive(row.id)}>
                                    {gt("Archive")}
                                  </MenuItem>
                                  <MenuItem variant="destructive" onClick={() => onTrash(row.id)}>
                                    {gt("Delete")}
                                  </MenuItem>
                                </MenuPopup>
                              </Menu>
                            </span>
                          ) : null}
                        </div>

                        {rowDrop === "after" ? (
                          <div
                            data-silan-notes-insert-line=""
                            style={{ marginInlineStart: `${30 + row.depth * 16}px` }}
                            className="mr-2.5"
                          />
                        ) : null}
                      </div>
                    </div>
                  );
                })
              : null}
          </div>
        );
      })}
    </div>
  );
}
