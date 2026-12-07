import { RegistryContext } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { SilanNotesEditor } from "@t3tools/client-runtime/state/silanNotes";
import type { EnvironmentId } from "@t3tools/contracts";
import type {
  SilanNoteBlockId,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanFindNotePagesResult, SilanNotePage } from "@t3tools/contracts/silan/notes";
import { AsyncResult } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, ChevronLeftIcon, PlusIcon, SearchIcon, XIcon } from "lucide-react";
import { useContext, useEffect, useRef, useState, type RefObject } from "react";

import { SilanConfirmDialog } from "../../components/silan/SilanConfirmDialog";
import { showSilanUndoToast } from "../../components/silan/silanUndoToast";
import { Button, InlineButton } from "../../components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../../components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn, isMacPlatform } from "../../lib/utils";
import { silan } from "../../state/silan";
import { GlideMenu } from "../settings/GlideMenu";
import { SilanEmptyIllustration } from "../silanEmptyIllustration";
import { SilanSpaceSeal } from "../spaces/SilanSpaceSeal";
import {
  planSilanNoteLifecycleGuard,
  resolveSilanNotesSearchKeyAction,
  type SilanNoteLifecycleGuardPlan,
  type SilanNotesSearchHit,
  type SilanNotesSpaceDescriptor,
} from "./silanNotes.logic";
import { prefersReducedMotion, SILAN_NOTE_COLLAPSE_MS } from "./silanNotesGuards";

const FTS_SEARCH_DEBOUNCE_MS = 180;
const FTS_SEARCH_LIMIT = 24;

export interface SilanNoteMergedSearchHit extends SilanNotesSearchHit {
  readonly blockId?: SilanNoteBlockId | undefined;
  readonly snippet?: string | undefined;
}

type FtsNotePageHit = SilanFindNotePagesResult["pages"][number];

function isImeComposing(event: {
  readonly nativeEvent: KeyboardEvent;
  readonly keyCode?: number;
}): boolean {
  return event.nativeEvent.isComposing || event.keyCode === 229;
}

export function mergeSilanNotesSearchHits(input: {
  readonly localHits: ReadonlyArray<SilanNotesSearchHit>;
  readonly ftsPages: ReadonlyArray<FtsNotePageHit>;
  readonly query: string;
  readonly summaries: ReadonlyMap<string, SilanNotePage>;
  readonly spacesById: ReadonlyMap<SilanSpaceId, SilanNotesSpaceDescriptor>;
  readonly otherLabel: string;
  readonly untitledLabel: string;
}): ReadonlyArray<SilanNoteMergedSearchHit> {
  const ftsById = new Map<SilanWorkObjectId, FtsNotePageHit>();
  for (const page of input.ftsPages) {
    ftsById.set(page.objectId, page);
  }

  const merged: SilanNoteMergedSearchHit[] = [];
  const seen = new Set<SilanWorkObjectId>();

  for (const local of input.localHits) {
    seen.add(local.id);
    const fts = ftsById.get(local.id);
    merged.push({
      ...local,
      ...(fts?.match ? { blockId: fts.match.blockId, snippet: fts.match.snippet } : {}),
    });
  }

  const needle = input.query.trim().toLowerCase();
  for (const page of input.ftsPages) {
    if (seen.has(page.objectId)) continue;
    seen.add(page.objectId);
    const title = page.title.trim() || input.untitledLabel;
    const matchIndex = needle.length > 0 ? title.toLowerCase().indexOf(needle) : -1;
    const summary = input.summaries.get(page.objectId);
    const spaceTitle =
      summary?.spaceId !== undefined && summary.spaceId !== null
        ? input.spacesById.get(summary.spaceId)?.title
        : undefined;
    merged.push({
      id: page.objectId,
      title,
      matchStart: matchIndex >= 0 ? matchIndex : 0,
      matchEnd: matchIndex >= 0 ? matchIndex + needle.length : 0,
      spaceId: summary?.spaceId ?? null,
      pathLabel: spaceTitle ?? input.otherLabel,
      ...(page.match ? { blockId: page.match.blockId, snippet: page.match.snippet } : {}),
    });
  }

  return merged;
}

export function useSilanNotesFtsSearch(input: {
  readonly environmentId: EnvironmentId | null;
  readonly enabled: boolean;
  readonly query: string;
  readonly spaceId?: SilanSpaceId | null | undefined;
}): {
  readonly ftsPages: ReadonlyArray<FtsNotePageHit>;
  readonly searching: boolean;
} {
  const registry = useContext(RegistryContext);
  const findPagesCommand = silan.notes?.findPages;

  const trimmed = input.query.trim();
  const [state, setState] = useState<{
    readonly queryKey: string;
    readonly pages: ReadonlyArray<FtsNotePageHit>;
    readonly searching: boolean;
  }>({
    queryKey: "",
    pages: [],
    searching: false,
  });

  const queryKey =
    input.enabled &&
    input.environmentId !== null &&
    findPagesCommand !== undefined &&
    trimmed.length > 0
      ? `${input.environmentId}\0${input.spaceId ?? ""}\0${trimmed}`
      : "";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Debounced server FTS5 note search synchronized with query and space scope.
  useEffect(() => {
    if (!queryKey || input.environmentId === null || !findPagesCommand) {
      return;
    }
    let cancelled = false;
    const environmentId = input.environmentId;
    const timer = setTimeout(() => {
      setState((prev) =>
        prev.queryKey === queryKey
          ? { ...prev, searching: true }
          : { queryKey, pages: [], searching: true },
      );
      void runAtomCommand(
        registry,
        findPagesCommand,
        {
          environmentId,
          input: {
            query: trimmed,
            limit: FTS_SEARCH_LIMIT,
            ...(input.spaceId !== undefined ? { spaceId: input.spaceId } : {}),
          },
        },
        { reportFailure: false },
      )
        .then((result) => {
          if (cancelled) return;
          if (AsyncResult.isSuccess(result)) {
            setState({ queryKey, pages: result.value.pages, searching: false });
          } else {
            setState({ queryKey, pages: [], searching: false });
          }
        })
        .catch(() => {
          if (cancelled) return;
          setState({ queryKey, pages: [], searching: false });
        });
    }, FTS_SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [findPagesCommand, input.environmentId, input.spaceId, queryKey, registry, trimmed]);

  if (!queryKey || state.queryKey !== queryKey) {
    return { ftsPages: [], searching: queryKey.length > 0 };
  }
  return { ftsPages: state.pages, searching: state.searching };
}

export function SilanNotesSidebarSearchBox({
  query,
  searchHits,
  activeSearchIndex,
  canWrite,
  searchListRef,
  onQueryChange,
  onHighlightChange,
  onOpenHit,
  onCreateNote,
}: {
  readonly query: string;
  readonly searchHits: ReadonlyArray<SilanNoteMergedSearchHit>;
  readonly activeSearchIndex: number;
  readonly canWrite: boolean;
  readonly searchListRef: RefObject<HTMLDivElement | null>;
  readonly onQueryChange: (next: string) => void;
  readonly onHighlightChange: (nextIndex: number) => void;
  readonly onOpenHit: (pageId: SilanWorkObjectId, blockId?: SilanNoteBlockId) => void;
  readonly onCreateNote: (title: string) => void;
}) {
  const gt = useGT();
  return (
    <div
      data-silan-notes-search=""
      className="mx-3.5 mb-2.5 flex h-8.5 shrink-0 items-center gap-1.75 bg-background px-2.5"
    >
      <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />
      <input
        type="text"
        value={query}
        aria-label={gt("Search or create…", {
          $context: "silan notes sidebar search",
        })}
        placeholder={gt("Search or create…", {
          $context: "silan notes sidebar search",
        })}
        onChange={(event) => {
          onQueryChange(event.target.value);
          onHighlightChange(0);
        }}
        onKeyDown={(event) => {
          const action = resolveSilanNotesSearchKeyAction({
            key: event.key,
            metaKey: event.metaKey,
            ctrlKey: event.ctrlKey,
            isComposing: isImeComposing(event),
            query,
            hits: searchHits,
            activeIndex: activeSearchIndex,
            canWrite,
          });
          if (action.kind === "noop") return;
          event.preventDefault();
          if (action.kind === "move") {
            onHighlightChange(action.nextIndex);
            searchListRef.current
              ?.querySelector<HTMLElement>(`[data-search-hit-index="${action.nextIndex}"]`)
              ?.scrollIntoView({ block: "nearest" });
          } else if (action.kind === "open") {
            const matchedHit = searchHits.find((hit) => hit.id === action.pageId);
            onOpenHit(action.pageId, matchedHit?.blockId);
            onQueryChange("");
            onHighlightChange(0);
          } else if (action.kind === "create") {
            onCreateNote(action.title);
          } else if (action.kind === "clear") {
            onQueryChange("");
            onHighlightChange(0);
          }
        }}
        className="min-w-0 flex-1 bg-transparent text-foreground outline-hidden placeholder:text-muted-foreground"
      />
      {query ? (
        <button
          type="button"
          aria-label={gt("Clear search")}
          onClick={() => {
            onQueryChange("");
            onHighlightChange(0);
          }}
          className="grid size-5 cursor-pointer place-items-center rounded-sm text-muted-foreground hover:bg-silan-row hover:text-foreground"
        >
          <XIcon className="size-3.5" />
        </button>
      ) : null}
    </div>
  );
}

export function SilanNotesSidebarSearchResults({
  trimmedQuery,
  searchHits,
  activeSearchIndex,
  searching,
  canWrite,
  searchListRef,
  onHighlightChange,
  onOpenHit,
  onCreateNote,
}: {
  readonly trimmedQuery: string;
  readonly searchHits: ReadonlyArray<SilanNoteMergedSearchHit>;
  readonly activeSearchIndex: number;
  readonly searching: boolean;
  readonly canWrite: boolean;
  readonly searchListRef: RefObject<HTMLDivElement | null>;
  readonly onHighlightChange: (index: number) => void;
  readonly onOpenHit: (pageId: SilanWorkObjectId, blockId?: SilanNoteBlockId) => void;
  readonly onCreateNote: (title: string) => void;
}) {
  const gt = useGT();
  return (
    <div ref={searchListRef} className="flex flex-col gap-0.5 px-2">
      {searchHits.length === 0 ? (
        searching ? (
          <p role="status" className="px-3 py-5 text-center text-xs text-muted-foreground">
            {gt("Searching notes…", { $context: "silan notes sidebar search loading" })}
          </p>
        ) : (
          <div className="flex flex-col items-center gap-2 px-3 py-5 text-center">
            <SilanEmptyIllustration id="search-empty" maxWidthPx={108} />
            <p className="text-xs text-muted-foreground">
              {gt('Nothing matched "{query}".', { query: trimmedQuery })}
            </p>
          </div>
        )
      ) : (
        searchHits.map((hit, index) => {
          const before = hit.title.slice(0, hit.matchStart);
          const matched = hit.title.slice(hit.matchStart, hit.matchEnd);
          const after = hit.title.slice(hit.matchEnd);
          const isHighlighted = index === activeSearchIndex;
          return (
            <button
              key={hit.id}
              type="button"
              data-glide-item=""
              data-active={isHighlighted ? "true" : undefined}
              data-search-hit-index={index}
              onMouseEnter={() => onHighlightChange(index)}
              onClick={() => onOpenHit(hit.id, hit.blockId)}
              className={cn(
                "flex w-full cursor-pointer flex-col items-start rounded-lg px-3 py-1.5 text-start outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                isHighlighted && "bg-silan-row-on",
              )}
            >
              <span className="w-full truncate text-sm leading-5 text-foreground">
                {before}
                <span className="font-medium text-primary">{matched}</span>
                {after}
              </span>
              {hit.snippet ? (
                <span className="line-clamp-2 w-full text-xs leading-4 text-muted-foreground/90">
                  {hit.snippet}
                </span>
              ) : null}
              <span className="w-full truncate text-xs leading-4 text-muted-foreground">
                {hit.pathLabel}
              </span>
            </button>
          );
        })
      )}
      {canWrite ? (
        <button
          type="button"
          data-glide-item=""
          onClick={() => onCreateNote(trimmedQuery)}
          className="mt-1 flex h-8 w-full cursor-pointer items-center gap-2 border-t border-border px-3 pt-1 text-start text-xs font-medium text-primary outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <span className="min-w-0 flex-1 truncate">
            {gt('+ New "{query}"', {
              query: trimmedQuery,
              $context: "silan notes quick create from search",
            })}
          </span>
          <kbd
            aria-hidden="true"
            data-silan-mono=""
            className="shrink-0 text-2xs font-normal text-muted-foreground"
          >
            {isMacPlatform(navigator.platform) ? "⌘↵" : "Ctrl+↵"}
          </kbd>
        </button>
      ) : null}
    </div>
  );
}

export function SilanNotesSidebarLifecycleView({
  subview,
  items,
  pages,
  summaries,
  untitledLabel,
  canWrite,
  editor,
  confirmPermanentDelete,
  onConfirmPermanentDeleteChange,
  onBack,
  onOpenNote,
}: {
  readonly subview: "archive" | "trash";
  readonly items: ReadonlyArray<SilanNotePage>;
  readonly pages: ReturnType<SilanNotesEditor["getState"]>["pages"];
  readonly summaries: ReadonlyMap<SilanWorkObjectId, SilanNotePage>;
  readonly untitledLabel: string;
  readonly canWrite: boolean;
  readonly editor: SilanNotesEditor | null;
  readonly confirmPermanentDelete: SilanNoteLifecycleGuardPlan | null;
  readonly onConfirmPermanentDeleteChange: (next: SilanNoteLifecycleGuardPlan | null) => void;
  readonly onBack: () => void;
  readonly onOpenNote: (pageId: SilanWorkObjectId) => void;
}) {
  const gt = useGT();
  const isTrash = subview === "trash";
  const title = isTrash
    ? gt("Recently deleted", { $context: "silan notes sidebar trash" })
    : gt("Archive", { $context: "silan notes sidebar archive" });

  return (
    <aside
      aria-label={title}
      data-testid={`silan-notes-subview-${subview}`}
      className="relative flex min-h-0 flex-1 flex-col bg-(--silan-side-panel)"
    >
      <div className="flex items-center gap-1.5 pt-6 pr-3.5 pb-2 pl-3.5">
        <Button
          size="icon-sm"
          variant="ghost-muted"
          aria-label={gt("Back to notes")}
          onClick={onBack}
        >
          <ChevronLeftIcon className="size-4" />
        </Button>
        <h2 data-silan-display="" className="text-base font-medium text-foreground">
          {title}
        </h2>
        <span data-silan-mono="" className="text-xs font-normal text-muted-foreground tabular-nums">
          {items.length}
        </span>
      </div>

      <GlideMenu className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2 pb-3">
        {items.length === 0 ? (
          <div className="px-3 py-6 text-xs text-muted-foreground">
            {isTrash ? <T>No recently deleted notes.</T> : <T>No archived notes.</T>}
          </div>
        ) : (
          items.map((item) => (
            <div
              key={item.id}
              data-glide-item=""
              className="group/arow relative flex h-9 items-center gap-2 rounded-lg px-3 text-sm text-foreground"
            >
              <button
                type="button"
                onClick={() => onOpenNote(item.id)}
                className="min-w-0 flex-1 cursor-pointer truncate text-start outline-hidden"
              >
                {item.title.trim() || untitledLabel}
              </button>
              <span className="inline-flex shrink-0 items-center gap-2.5 opacity-0 group-focus-within/arow:opacity-100 group-hover/arow:opacity-100 pointer-coarse:opacity-100">
                <InlineButton
                  tone="default"
                  disabled={!canWrite}
                  onClick={() => {
                    if (!editor) return;
                    void editor.restorePages([item.id]);
                  }}
                >
                  {gt("Restore", { $context: "silan notes restore" })}
                </InlineButton>
                {isTrash ? (
                  <InlineButton
                    tone="destructive"
                    disabled={!canWrite}
                    onClick={() => {
                      const plan = planSilanNoteLifecycleGuard({
                        action: "permanentlyDelete",
                        ids: [item.id],
                        pages,
                        summaries,
                        untitledLabel,
                      });
                      if (plan) onConfirmPermanentDeleteChange(plan);
                    }}
                  >
                    {gt("Delete permanently", { $context: "silan notes delete permanently" })}
                  </InlineButton>
                ) : null}
              </span>
            </div>
          ))
        )}
      </GlideMenu>

      <SilanConfirmDialog
        open={confirmPermanentDelete !== null}
        onOpenChange={(open) => {
          if (!open) onConfirmPermanentDeleteChange(null);
        }}
        title={
          confirmPermanentDelete && confirmPermanentDelete.ids.length === 1
            ? gt('Delete "{title}" permanently?', {
                title: confirmPermanentDelete.titles[0]!,
                $context: "silan notes permanent delete title",
              })
            : gt("Delete {count} notes permanently?", {
                count: confirmPermanentDelete?.ids.length ?? 0,
                $context: "silan notes permanent delete title plural",
              })
        }
        consequence={
          confirmPermanentDelete && confirmPermanentDelete.ids.length > 1
            ? gt(
                "This permanently removes these notes and their version histories. They cannot be restored.",
                { $context: "silan notes permanent delete consequence plural" },
              )
            : gt(
                "This permanently removes the note and its version history. It cannot be restored.",
                { $context: "silan notes permanent delete consequence" },
              )
        }
        confirmLabel={gt("Delete permanently", { $context: "silan notes delete permanently" })}
        pendingLabel={gt("Deleting…", { $context: "silan notes delete permanently pending" })}
        fallbackError={gt("Could not delete this note. Check the connection and try again.")}
        onConfirm={async () => {
          const target = confirmPermanentDelete;
          if (!target || !editor) return false;
          const ok = await editor.permanentlyDeletePages(target.ids);
          if (!ok) return false;
          showSilanUndoToast({
            message:
              target.ids.length === 1
                ? gt('Deleted "{title}" permanently', {
                    title: target.titles[0]!,
                    $context: "silan notes permanently deleted toast",
                  })
                : gt("Deleted {count} notes permanently", {
                    count: target.ids.length,
                    $context: "silan notes permanently deleted plural toast",
                  }),
            durationMs: 3_000,
          });
          return true;
        }}
      />
    </aside>
  );
}

export function SilanNotesSidebarBatchBar({
  selectedIds,
  spaceDescriptors,
  otherSectionLabel,
  canWrite,
  onMoveToSpace,
  onArchiveSelected,
  onTrashSelected,
}: {
  readonly selectedIds: ReadonlyArray<SilanWorkObjectId>;
  readonly spaceDescriptors: ReadonlyArray<SilanNotesSpaceDescriptor>;
  readonly otherSectionLabel: string;
  readonly canWrite: boolean;
  readonly onMoveToSpace: (spaceId: SilanSpaceId | null) => void;
  readonly onArchiveSelected: () => void;
  readonly onTrashSelected: () => void;
}) {
  const gt = useGT();
  return (
    <div
      role="toolbar"
      aria-label={gt("Selected notes actions")}
      data-testid="silan-notes-batch-bar"
      className="absolute right-2.5 bottom-2.5 left-2.5 z-20 flex h-10 items-center gap-3 rounded-xl bg-popover px-3 text-xs text-popover-foreground shadow-silan-overlay"
    >
      <span className="font-medium text-muted-foreground tabular-nums">
        {gt("{count} selected", {
          count: selectedIds.length,
          $context: "silan notes batch selected count",
        })}
      </span>
      <span className="flex-1" />
      <Menu>
        <MenuTrigger render={<InlineButton tone="default" disabled={!canWrite} />}>
          {gt("Move to space…", { $context: "silan notes move to space" })}
        </MenuTrigger>
        <MenuPopup align="end">
          {spaceDescriptors.length > 0 ? (
            <MenuGroup>
              <MenuGroupLabel>
                {gt("Spaces", { $context: "silan notes spaces group" })}
              </MenuGroupLabel>
              {spaceDescriptors.map((space) => (
                <MenuItem key={space.id} onClick={() => onMoveToSpace(space.id)}>
                  <SilanSpaceSeal space={space} size="xs" />
                  <span className="truncate">{space.title}</span>
                </MenuItem>
              ))}
            </MenuGroup>
          ) : null}
          {spaceDescriptors.length > 0 ? <MenuSeparator /> : null}
          <MenuItem onClick={() => onMoveToSpace(null)}>{otherSectionLabel}</MenuItem>
        </MenuPopup>
      </Menu>
      <InlineButton tone="muted" disabled={!canWrite} onClick={onArchiveSelected}>
        {gt("Archive")}
      </InlineButton>
      <InlineButton tone="destructive" disabled={!canWrite} onClick={onTrashSelected}>
        {gt("Delete")}
      </InlineButton>
    </div>
  );
}

export function useSilanNotesRowCollapse() {
  const [collapsingPageIds, setCollapsingPageIds] = useState<ReadonlySet<SilanWorkObjectId>>(
    () => new Set(),
  );
  const collapseTimersRef = useRef<Map<SilanWorkObjectId, ReturnType<typeof setTimeout>>>(
    new Map(),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Clear pending row-collapse timers on unmount.
  useEffect(
    () => () => {
      for (const timer of collapseTimersRef.current.values()) {
        clearTimeout(timer);
      }
      collapseTimersRef.current.clear();
    },
    [],
  );

  const startRowCollapse = (ids: readonly SilanWorkObjectId[]) => {
    if (prefersReducedMotion() || ids.length === 0) return;
    setCollapsingPageIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) next.add(id);
      return next;
    });
    for (const id of ids) {
      const existing = collapseTimersRef.current.get(id);
      if (existing !== undefined) clearTimeout(existing);
      collapseTimersRef.current.set(
        id,
        setTimeout(() => {
          collapseTimersRef.current.delete(id);
          setCollapsingPageIds((prev) => {
            if (!prev.has(id)) return prev;
            const next = new Set(prev);
            next.delete(id);
            return next;
          });
        }, SILAN_NOTE_COLLAPSE_MS),
      );
    }
  };

  const cancelRowCollapse = (ids: readonly SilanWorkObjectId[]) => {
    if (ids.length === 0) return;
    for (const id of ids) {
      const existing = collapseTimersRef.current.get(id);
      if (existing !== undefined) {
        clearTimeout(existing);
        collapseTimersRef.current.delete(id);
      }
    }
    setCollapsingPageIds((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const id of ids) {
        if (next.delete(id)) changed = true;
      }
      return changed ? next : prev;
    });
  };

  return { collapsingPageIds, startRowCollapse, cancelRowCollapse };
}

export function SilanNotesSidebarHeader({
  newNoteTooltip,
  canWrite,
  spaceDescriptors,
  onCreateNote,
}: {
  readonly newNoteTooltip: string;
  readonly canWrite: boolean;
  readonly spaceDescriptors: ReadonlyArray<SilanNotesSpaceDescriptor>;
  readonly onCreateNote: (options?: { readonly spaceId?: SilanSpaceId | null }) => void;
}) {
  const gt = useGT();
  const createdFromMenuRef = useRef(false);
  return (
    <div className="flex shrink-0 items-center justify-between pt-7.5 pr-4 pb-3 pl-5 2xl:pt-8.5">
      <span data-silan-notes-hd-title="" className="text-foreground">
        {gt("Notes")}
      </span>
      <div className="flex items-center gap-0.5">
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-sm"
                variant="ghost-muted"
                aria-label={gt("New note")}
                disabled={!canWrite}
                onClick={() => onCreateNote()}
              />
            }
          >
            <PlusIcon strokeWidth={1.5} />
          </TooltipTrigger>
          <TooltipPopup side="bottom">{newNoteTooltip}</TooltipPopup>
        </Tooltip>
        {spaceDescriptors.length > 0 ? (
          <Menu>
            <Tooltip>
              <TooltipTrigger
                render={
                  <MenuTrigger
                    render={
                      <Button
                        size="icon-xs"
                        variant="ghost-muted"
                        aria-label={gt("New note in space…", {
                          $context: "silan notes add menu trigger",
                        })}
                        disabled={!canWrite}
                      />
                    }
                  />
                }
              >
                <ChevronDownIcon strokeWidth={1.5} />
              </TooltipTrigger>
              <TooltipPopup side="bottom">
                {gt("New note in space…", { $context: "silan notes add menu trigger" })}
              </TooltipPopup>
            </Tooltip>
            <MenuPopup
              align="end"
              finalFocus={() => {
                if (createdFromMenuRef.current) {
                  createdFromMenuRef.current = false;
                  return false;
                }
                return true;
              }}
            >
              <MenuGroup>
                <MenuGroupLabel>
                  {gt("New in space", { $context: "silan notes add menu space group" })}
                </MenuGroupLabel>
                {spaceDescriptors.map((space) => (
                  <MenuItem
                    key={space.id}
                    onClick={() => {
                      createdFromMenuRef.current = true;
                      onCreateNote({ spaceId: space.id });
                    }}
                  >
                    <SilanSpaceSeal space={space} size="xs" />
                    <span className="truncate">{space.title}</span>
                  </MenuItem>
                ))}
              </MenuGroup>
              <MenuSeparator />
              <MenuItem
                onClick={() => {
                  createdFromMenuRef.current = true;
                  onCreateNote({ spaceId: null });
                }}
              >
                {gt("New quick note (Other)", { $context: "silan notes add menu quick" })}
              </MenuItem>
            </MenuPopup>
          </Menu>
        ) : null}
      </div>
    </div>
  );
}
