import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { SilanNotesEditor } from "@t3tools/client-runtime/state/silanNotes";
import { SilanWorkObjectId, type SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { newPageWrites, pagePatchWrites } from "@t3tools/notes/model/actions";
import { canMovePage, descendantPageIds } from "@t3tools/notes/core/page-tree";
import { pageName } from "@t3tools/notes/core/block-tree";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, ChevronLeftIcon, PlusIcon, SearchIcon, XIcon } from "lucide-react";
import {
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type DragEvent,
  type MouseEvent,
} from "react";

import { validateSilanNotesSearch } from "../../components/silan/SilanConversation.logic";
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
import { useSidebar } from "../../components/ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn, isMacPlatform } from "../../lib/utils";
import { useRightPanelStore } from "../../rightPanelStore";
import { silan } from "../../state/silan";
import { GlideMenu } from "../settings/GlideMenu";
import { openSilanNote } from "../shell/silanNavigation";
import { useSilanShellEnvironmentState } from "../shell/silanShellState";
import { SilanEmptyIllustration } from "../silanEmptyIllustration";
import { SilanSpaceSeal } from "../spaces/SilanSpaceSeal";
import { getSilanSpaceMonogram, useSilanSpaces } from "../spaces/silanSpacesQuery";
import { SilanNotesSpaceFilterBar } from "./SilanNotesSpaceFilterBar";
import { SilanNotesTree, type SilanNotesDropIndicator } from "./SilanNotesTree";
import {
  buildSilanNotesSidebarModel,
  computeSiblingDropOrder,
  isNotePinned,
  planSilanNoteLifecycleGuard,
  resolveNewNoteTargetSpaceId,
  resolveNoteEffectiveSpaceId,
  resolveSilanNotesSearchKeyAction,
  searchSilanNotePages,
  SILAN_NOTE_PINNED_PROP,
  withNotePropertyPatch,
  type SilanNoteLifecycleGuardPlan,
  type SilanNotesSection,
  type SilanNotesSpaceDescriptor,
  type SilanNotesTreeNode,
} from "./silanNotes.logic";
import {
  prefersReducedMotion,
  runSilanNoteSoftLifecycleAction,
  SILAN_NOTE_COLLAPSE_MS,
} from "./silanNotesGuards";
import { requestSilanNoteTitleFocus, useSilanNotesSidebarPrefs } from "./silanNotesStorage";

const validId = Schema.is(SilanWorkObjectId);
const noPermissionAtom = Atom.make(false);
const localSpaces: Record<string, { role?: string }> = {};

function isImeComposing(event: {
  readonly nativeEvent: KeyboardEvent;
  readonly keyCode?: number;
}): boolean {
  return event.nativeEvent.isComposing || event.keyCode === 229;
}

const noopSubscribe = () => () => undefined;
const EMPTY_SIDEBAR_WORKSPACE = {
  pages: {} as Record<string, never>,
  roots: [] as string[],
  versions: {},
  preferences: {} as never,
};
const EMPTY_SIDEBAR_SNAPSHOT: ReturnType<SilanNotesEditor["getSnapshot"]> = {
  status: "saved",
  nextCursor: null,
  nextCursors: { active: null, archived: null, trashed: null },
  listing: false,
  listError: false,
  loads: new Map(),
  history: new Map(),
  summaries: new Map(),
  blockAuthors: new Map(),
  pendingSpaces: new Map(),
};

export function SilanNotesSidebar() {
  const gt = useGT();
  const navigate = useNavigate();
  const location = useLocation();
  const registry = useContext(RegistryContext);
  const { isMobile, setOpenMobile } = useSidebar();
  const { environmentId, explicitEnvironmentId, selection } = useSilanShellEnvironmentState();
  const urlPageId = validateSilanNotesSearch(location.search as Record<string, unknown>).pageId;
  const online = selection.status === "ready";
  const canWritePerm = useAtomValue(
    environmentId === null ? noPermissionAtom : silan.notes.mutate.permissionAtom(environmentId),
  );
  const canWrite = Boolean(environmentId && online && canWritePerm);

  const editor = environmentId ? silan.notes.editor(registry, environmentId) : null;
  const spacesQuery = useSilanSpaces(online ? environmentId : null);

  const spaceDescriptors: readonly SilanNotesSpaceDescriptor[] = spacesQuery.spaces.map(
    (space) => ({
      id: space.id,
      title: space.title,
      monogram: getSilanSpaceMonogram(space.title),
    }),
  );
  const spaceDescriptorsById = new Map<SilanSpaceId, SilanNotesSpaceDescriptor>(
    spaceDescriptors.map((item) => [item.id, item]),
  );

  const workspace = useSyncExternalStore(
    editor ? editor.subscribe : noopSubscribe,
    editor ? editor.getState : () => EMPTY_SIDEBAR_WORKSPACE,
    editor ? editor.getState : () => EMPTY_SIDEBAR_WORKSPACE,
  );
  const snapshot = useSyncExternalStore(
    editor ? editor.subscribe : noopSubscribe,
    editor ? editor.getSnapshot : () => EMPTY_SIDEBAR_SNAPSHOT,
    editor ? editor.getSnapshot : () => EMPTY_SIDEBAR_SNAPSHOT,
  );

  const panelState = useRightPanelStore((store) =>
    environmentId ? store.silanNotesByEnvironment[environmentId] : undefined,
  );
  const activePageId = validId(panelState?.pageId) ? panelState.pageId : null;

  const {
    spaceFilter,
    setSpaceFilter,
    collapsedSections,
    collapsedPages,
    toggleSectionCollapsed,
    togglePageCollapsed,
    ensurePageExpanded,
  } = useSilanNotesSidebarPrefs(environmentId);

  const [subview, setSubview] = useState<"main" | "archive" | "trash">("main");
  const [query, setQuery] = useState("");
  const [searchHighlightIndex, setSearchHighlightIndex] = useState(0);
  const searchListRef = useRef<HTMLDivElement>(null);
  const createdFromMenuRef = useRef(false);
  const [renamingPageId, setRenamingPageId] = useState<SilanWorkObjectId | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [selectedIds, setSelectedIds] = useState<SilanWorkObjectId[]>([]);
  const lastClickedIdRef = useRef<SilanWorkObjectId | null>(null);
  const [draggedId, setDraggedId] = useState<SilanWorkObjectId | null>(null);
  const [dropIndicator, setDropIndicator] = useState<SilanNotesDropIndicator | null>(null);
  const [confirmPermanentDelete, setConfirmPermanentDelete] =
    useState<SilanNoteLifecycleGuardPlan | null>(null);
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

  // Load active, archived, and trashed note lists when online.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetch initial note lifecycles for the sidebar.
  useEffect(() => {
    if (!editor || !online) return;
    void editor.listAllLifecycles();
  }, [editor, online]);

  const otherSectionLabel = gt("Other (quick notes)", {
    $context: "silan notes other section label",
  });
  const otherFilteredSectionLabel = gt("Other (not in any space)", {
    $context: "silan notes other filtered section label",
  });
  const otherPathLabel = gt("Other", { $context: "silan notes filter other" });
  const untitledLabel = gt("Untitled");

  const collapsedSectionSet = new Set(collapsedSections);
  const collapsedPageSet = new Set(collapsedPages);

  // Keep collapsing rows mounted for 140ms so `.silan-collapse-row` animates before leaving the tree.
  const effectiveTreePages = (() => {
    if (collapsingPageIds.size === 0) return workspace.pages;
    let next: Record<string, (typeof workspace.pages)[string]> | null = null;
    for (const id of collapsingPageIds) {
      const candidate = workspace.pages[id];
      if (!candidate || !candidate.archived) continue;
      if (next === null) next = { ...workspace.pages };
      const { archived: _archived, ...visiblePage } = candidate;
      next[id] = visiblePage;
    }
    return next ?? workspace.pages;
  })();

  const {
    effectiveFilter,
    sections,
    visibleRowIds,
    totalActiveCount,
    otherActiveCount,
    countBySpaceId,
  } = buildSilanNotesSidebarModel({
    pages: effectiveTreePages,
    summaries: snapshot.summaries,
    pendingSpaces: snapshot.pendingSpaces,
    spaces: spaceDescriptors,
    spaceFilter,
    collapsedSectionIds: collapsedSectionSet,
    collapsedPageIds: collapsedPageSet,
    otherSectionLabel,
    otherFilteredSectionLabel,
    untitledLabel,
    includeEmptySpacesInAll: draggedId !== null,
  });

  // Auto-select the first active note when none is selected yet.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep an active note open on `/notes` when notes exist.
  useEffect(() => {
    if (!environmentId || subview !== "main") return;
    if (urlPageId !== undefined && editor?.pageLoadStatus(urlPageId) !== "error") return;
    if (activePageId && workspace.pages[activePageId]) return;
    const firstId =
      visibleRowIds[0] ??
      (Object.values(workspace.pages).find((page) => page && !page.archived)?.id as
        | SilanWorkObjectId
        | undefined);
    if (firstId && validId(firstId)) {
      void openSilanNote(navigate, {
        environmentId,
        explicitEnvironmentId,
        pageId: firstId,
        replace: true,
      });
    }
  }, [
    activePageId,
    editor,
    environmentId,
    explicitEnvironmentId,
    navigate,
    subview,
    urlPageId,
    visibleRowIds,
    workspace.pages,
  ]);

  // Clear multi-selection on Escape.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Support Escape to clear multi-selected sidebar rows.
  useEffect(() => {
    if (selectedIds.length === 0) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setSelectedIds([]);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedIds.length]);

  const archivedSummaries = [...snapshot.summaries.values()]
    .filter((item) => item.lifecycle === "archived")
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const trashedSummaries = [...snapshot.summaries.values()]
    .filter((item) => item.lifecycle === "trashed")
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  const searchHits = searchSilanNotePages({
    pages: workspace.pages,
    summaries: snapshot.summaries,
    pendingSpaces: snapshot.pendingSpaces,
    spacesById: spaceDescriptorsById,
    query,
    otherLabel: otherPathLabel,
    untitledLabel,
  });

  const author = { id: environmentId ?? "owner", name: environmentId ?? "owner" };

  const selectSinglePage = (id: SilanWorkObjectId) => {
    if (!environmentId) return;
    setSelectedIds([]);
    lastClickedIdRef.current = id;
    void openSilanNote(navigate, {
      environmentId,
      explicitEnvironmentId,
      pageId: id,
      replace: urlPageId === id,
    });
    if (isMobile) setOpenMobile(false);
  };

  const knownSpaceIds = new Set(spaceDescriptorsById.keys());
  const defaultCreateSpaceId: SilanSpaceId | null = resolveNewNoteTargetSpaceId({
    spaceFilter: effectiveFilter,
    knownSpaceIds,
  });
  const defaultCreateSpaceTitle =
    defaultCreateSpaceId !== null
      ? (spaceDescriptorsById.get(defaultCreateSpaceId)?.title ?? null)
      : null;

  const handleCreateNote = (
    options: {
      readonly title?: string;
      readonly parentId?: string | null;
      readonly spaceId?: SilanSpaceId | null;
    } = {},
  ) => {
    if (!editor || !environmentId || !canWrite) return;
    const state = editor.getState();
    const targetSpaceId = options.parentId
      ? resolveNoteEffectiveSpaceId({
          pageId: options.parentId,
          pages: state.pages,
          summaries: editor.getSnapshot().summaries,
          pendingSpaces: editor.getSnapshot().pendingSpaces,
        })
      : resolveNewNoteTargetSpaceId({
          spaceFilter: effectiveFilter,
          knownSpaceIds,
          explicitSpaceId: options.spaceId,
        });

    const { id, mutations } = newPageWrites(
      state,
      {
        kind: "document",
        parentId: options.parentId ?? null,
        ...(options.title !== undefined ? { title: options.title } : {}),
        block: false,
      },
      author,
    );
    editor.commit(mutations);
    if (validId(id) && !options.parentId) {
      editor.setPendingPageSpace(id, targetSpaceId);
    }
    if (options.parentId) {
      ensurePageExpanded(options.parentId);
    }
    if (
      !options.parentId &&
      ((effectiveFilter.kind === "space" && effectiveFilter.spaceId !== targetSpaceId) ||
        (effectiveFilter.kind === "other" && targetSpaceId !== null))
    ) {
      setSpaceFilter(
        targetSpaceId === null ? { kind: "other" } : { kind: "space", spaceId: targetSpaceId },
      );
    }
    if (validId(id)) {
      setSubview("main");
      setQuery("");
      setSearchHighlightIndex(0);
      requestSilanNoteTitleFocus(id);
      selectSinglePage(id);
    }
  };

  const commitInlineRename = (pageId: SilanWorkObjectId) => {
    setRenamingPageId(null);
    if (!editor || !canWrite) return;
    const trimmed = renameDraft.trim();
    const current = editor.getState().pages[pageId];
    if (!current || !trimmed || trimmed === pageName(current)) return;
    editor.commit(pagePatchWrites(editor.getState(), pageId, { title: trimmed }, author));
  };

  const togglePin = (pageId: SilanWorkObjectId) => {
    if (!editor || !canWrite) return;
    const state = editor.getState();
    const target = state.pages[pageId];
    if (!target) return;
    const nextPinned = !isNotePinned(target);
    editor.commit(
      pagePatchWrites(
        state,
        pageId,
        {
          ...(nextPinned && target.parent_id ? { parent_id: null } : {}),
          properties: withNotePropertyPatch(target.properties, {
            [SILAN_NOTE_PINNED_PROP]: nextPinned ? "true" : null,
          }),
        },
        author,
      ),
    );
  };

  const moveNotesToSpace = (
    ids: readonly SilanWorkObjectId[],
    targetSpaceId: SilanSpaceId | null,
  ) => {
    if (!editor || !canWrite || ids.length === 0) return;
    setSelectedIds([]);
    void editor.movePagesToSpace(ids, targetSpaceId);
  };

  const moveNotesUnderParent = (ids: readonly SilanWorkObjectId[], parentId: SilanWorkObjectId) => {
    if (!editor || !canWrite) return;
    const state = editor.getState();
    const writes = ids.flatMap((id) => {
      const page = state.pages[id];
      if (!page || !canMovePage(state.pages, localSpaces, id, parentId)) return [];
      return pagePatchWrites(
        state,
        id,
        {
          parent_id: parentId,
          properties: withNotePropertyPatch(page.properties, {
            [SILAN_NOTE_PINNED_PROP]: null,
          }),
        },
        author,
      );
    });
    if (writes.length > 0) {
      editor.commit(writes);
      ensurePageExpanded(parentId);
    }
    setSelectedIds([]);
  };

  const handleRowClick = (event: MouseEvent<HTMLButtonElement>, id: SilanWorkObjectId) => {
    if (event.metaKey || event.ctrlKey) {
      event.preventDefault();
      setSelectedIds((prev) => {
        const base =
          prev.length === 0 && activePageId && activePageId !== id ? [activePageId] : prev;
        return base.includes(id) ? base.filter((item) => item !== id) : [...base, id];
      });
      lastClickedIdRef.current = id;
      return;
    }
    if (event.shiftKey) {
      event.preventDefault();
      const anchor = lastClickedIdRef.current ?? activePageId ?? id;
      const from = visibleRowIds.indexOf(anchor);
      const to = visibleRowIds.indexOf(id);
      if (from >= 0 && to >= 0) {
        const range = visibleRowIds.slice(Math.min(from, to), Math.max(from, to) + 1);
        setSelectedIds(range);
        return;
      }
    }
    selectSinglePage(id);
  };

  const handleRowDragOver = (event: DragEvent<HTMLDivElement>, row: SilanNotesTreeNode) => {
    if (!draggedId || draggedId === row.id || !canWrite || !editor) return;
    const state = editor.getState();
    const descendants = descendantPageIds(state.pages, draggedId);
    if (descendants.includes(row.id)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = (event.clientY - rect.top) / Math.max(1, rect.height);
    const zone: "before" | "inside" | "after" =
      ratio < 0.25 ? "before" : ratio > 0.75 ? "after" : "inside";
    setDropIndicator({ kind: "row", targetId: row.id, zone });
  };

  const handleRowDrop = (
    event: DragEvent<HTMLDivElement>,
    row: SilanNotesTreeNode,
    section: SilanNotesSection,
  ) => {
    event.preventDefault();
    const sourceId = draggedId;
    const indicator = dropIndicator;
    setDraggedId(null);
    setDropIndicator(null);
    if (!sourceId || !editor || !canWrite || sourceId === row.id || indicator?.kind !== "row") {
      return;
    }
    const state = editor.getState();
    const sourcePage = state.pages[sourceId];
    if (!sourcePage) return;

    if (indicator.zone === "inside") {
      if (!canMovePage(state.pages, localSpaces, sourceId, row.id)) return;
      editor.commit(
        pagePatchWrites(
          state,
          sourceId,
          {
            parent_id: row.id,
            properties: withNotePropertyPatch(sourcePage.properties, {
              [SILAN_NOTE_PINNED_PROP]: null,
            }),
          },
          author,
        ),
      );
      ensurePageExpanded(row.id);
      return;
    }

    if (row.parentId && !canMovePage(state.pages, localSpaces, sourceId, row.parentId)) {
      return;
    }
    const siblings = Object.values(state.pages).filter((candidate) => {
      if (!candidate || candidate.archived || candidate.id === sourceId) return false;
      if ((candidate.parent_id ?? null) !== row.parentId) return false;
      if (row.parentId !== null) return true;
      const candidateSpace = resolveNoteEffectiveSpaceId({
        pageId: candidate.id,
        pages: state.pages,
        summaries: editor.getSnapshot().summaries,
        pendingSpaces: editor.getSnapshot().pendingSpaces,
      });
      return candidateSpace === section.spaceId;
    });
    const nextOrder = computeSiblingDropOrder(siblings, row.id, indicator.zone);

    editor.commit(
      pagePatchWrites(
        state,
        sourceId,
        {
          parent_id: row.parentId,
          row_order: nextOrder,
          ...(row.parentId !== null
            ? {
                properties: withNotePropertyPatch(sourcePage.properties, {
                  [SILAN_NOTE_PINNED_PROP]: null,
                }),
              }
            : {}),
        },
        author,
      ),
    );
    if (row.parentId === null) {
      editor.setPendingPageSpace(sourceId, section.spaceId);
    }
  };

  const selectedSet = new Set(selectedIds);
  const rootTargetPages = Object.values(workspace.pages)
    .filter((page) => page && !page.archived && !page.parent_id)
    .slice(0, 16);

  // Archive or Recently Deleted subview
  if (subview !== "main") {
    const isTrash = subview === "trash";
    const items = isTrash ? trashedSummaries : archivedSummaries;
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
            onClick={() => setSubview("main")}
          >
            <ChevronLeftIcon className="size-4" />
          </Button>
          <h2 data-silan-display="" className="text-base font-medium text-foreground">
            {title}
          </h2>
          <span
            data-silan-mono=""
            className="text-xs font-normal text-muted-foreground tabular-nums"
          >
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
                  onClick={() => {
                    if (environmentId) {
                      void openSilanNote(navigate, {
                        environmentId,
                        explicitEnvironmentId,
                        pageId: item.id,
                        replace: urlPageId === item.id,
                      });
                    }
                  }}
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
                          pages: workspace.pages,
                          summaries: snapshot.summaries,
                          untitledLabel,
                        });
                        if (plan) setConfirmPermanentDelete(plan);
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
            if (!open) setConfirmPermanentDelete(null);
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

  const trimmedQuery = query.trim();
  const activeSearchIndex =
    searchHits.length === 0 ? -1 : Math.min(searchHighlightIndex, searchHits.length - 1);
  const newNoteTooltip =
    defaultCreateSpaceTitle !== null
      ? gt("New note in {space}", {
          space: defaultCreateSpaceTitle,
          $context: "silan notes new in space",
        })
      : gt("New note");
  const filteredEmptySpace =
    effectiveFilter.kind === "space"
      ? (spaceDescriptorsById.get(effectiveFilter.spaceId) ?? null)
      : null;

  return (
    <aside
      aria-label={gt("Notes")}
      data-testid="silan-notes-sidebar"
      className="relative flex min-h-0 flex-1 flex-col bg-(--silan-side-panel)"
    >
      {/* Header aligned to 20px left axis with sunken top breathing room */}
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
                  onClick={() => handleCreateNote()}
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
                        handleCreateNote({ spaceId: space.id });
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
                    handleCreateNote({ spaceId: null });
                  }}
                >
                  {gt("New quick note (Other)", { $context: "silan notes add menu quick" })}
                </MenuItem>
              </MenuPopup>
            </Menu>
          ) : null}
        </div>
      </div>

      {/* Combined search + quick-create box */}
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
            setQuery(event.target.value);
            setSearchHighlightIndex(0);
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
              setSearchHighlightIndex(action.nextIndex);
              searchListRef.current
                ?.querySelector<HTMLElement>(`[data-search-hit-index="${action.nextIndex}"]`)
                ?.scrollIntoView({ block: "nearest" });
            } else if (action.kind === "open") {
              selectSinglePage(action.pageId);
              setQuery("");
              setSearchHighlightIndex(0);
            } else if (action.kind === "create") {
              handleCreateNote({ title: action.title });
            } else if (action.kind === "clear") {
              setQuery("");
              setSearchHighlightIndex(0);
            }
          }}
          className="min-w-0 flex-1 bg-transparent text-foreground outline-hidden placeholder:text-muted-foreground"
        />
        {query ? (
          <button
            type="button"
            aria-label={gt("Clear search")}
            onClick={() => {
              setQuery("");
              setSearchHighlightIndex(0);
            }}
            className="grid size-5 cursor-pointer place-items-center rounded-sm text-muted-foreground hover:bg-silan-row hover:text-foreground"
          >
            <XIcon className="size-3.5" />
          </button>
        ) : null}
      </div>

      {/* Space Filter Capsule Bar (`全部 / 各空间 / 其他`) */}
      {!trimmedQuery ? (
        <SilanNotesSpaceFilterBar
          spaces={spaceDescriptors}
          filter={effectiveFilter}
          totalCount={totalActiveCount}
          otherCount={otherActiveCount}
          countBySpaceId={countBySpaceId}
          canDrop={Boolean(draggedId && canWrite)}
          onSelectFilter={(next) => {
            setSelectedIds([]);
            setSpaceFilter(next);
          }}
          onDropOnSpace={(targetSpaceId) => {
            const sourceId = draggedId;
            setDraggedId(null);
            setDropIndicator(null);
            if (!sourceId) return;
            const moveIds = selectedSet.has(sourceId) ? selectedIds : [sourceId];
            moveNotesToSpace(moveIds, targetSpaceId);
          }}
        />
      ) : null}

      {/* Main scrollable list or search hits */}
      <GlideMenu
        key={trimmedQuery ? "search" : `tree:${effectiveFilter.kind}`}
        itemSelector="[data-glide-item]"
        skipActiveSelector='[data-active="true"]'
        className={cn(
          "min-h-0 flex-1 overflow-x-hidden overflow-y-auto pb-3",
          selectedIds.length > 0 && "pb-14",
        )}
      >
        {trimmedQuery ? (
          <div ref={searchListRef} className="flex flex-col gap-0.5 px-2">
            {searchHits.length === 0 ? (
              <div className="flex flex-col items-center gap-2 px-3 py-5 text-center">
                <SilanEmptyIllustration id="search-empty" maxWidthPx={108} />
                <p className="text-xs text-muted-foreground">
                  {gt('Nothing matched "{query}".', { query: trimmedQuery })}
                </p>
              </div>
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
                    onMouseEnter={() => setSearchHighlightIndex(index)}
                    onClick={() => {
                      selectSinglePage(hit.id);
                      setQuery("");
                      setSearchHighlightIndex(0);
                    }}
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
                onClick={() => handleCreateNote({ title: trimmedQuery })}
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
        ) : totalActiveCount === 0 ? (
          <div className="px-5 py-3 text-xs text-muted-foreground">
            {snapshot.listing ? (
              <p role="status">{gt("Loading notes…")}</p>
            ) : canWrite ? (
              <InlineButton tone="default" onClick={() => handleCreateNote()}>
                <PlusIcon className="size-3.5" />
                <span>{gt("New note")}</span>
              </InlineButton>
            ) : null}
          </div>
        ) : filteredEmptySpace && (countBySpaceId.get(filteredEmptySpace.id) ?? 0) === 0 ? (
          <div className="flex flex-col items-start gap-2 px-5 py-4 text-xs text-muted-foreground">
            <p>
              {gt('No notes in "{space}" yet.', {
                space: filteredEmptySpace.title,
                $context: "silan notes empty filtered space",
              })}
            </p>
            {canWrite ? (
              <InlineButton
                tone="default"
                onClick={() => handleCreateNote({ spaceId: filteredEmptySpace.id })}
              >
                {gt("+ New note in this space", { $context: "silan notes create in empty space" })}
              </InlineButton>
            ) : null}
          </div>
        ) : (
          <SilanNotesTree
            sections={sections}
            spaces={spaceDescriptors}
            rootTargetPages={rootTargetPages}
            otherMoveLabel={otherSectionLabel}
            untitledLabel={untitledLabel}
            activePageId={activePageId}
            selectedSet={selectedSet}
            collapsingPageIds={collapsingPageIds}
            canWrite={canWrite}
            renamingPageId={renamingPageId}
            renameDraft={renameDraft}
            draggedId={draggedId}
            dropIndicator={dropIndicator}
            onToggleSectionCollapsed={toggleSectionCollapsed}
            onTogglePageCollapsed={togglePageCollapsed}
            onRowClick={handleRowClick}
            onStartRename={(id, currentTitle) => {
              setRenamingPageId(id);
              setRenameDraft(currentTitle);
            }}
            onRenameDraftChange={setRenameDraft}
            onCommitRename={commitInlineRename}
            onCancelRename={() => setRenamingPageId(null)}
            onCreateNote={(opts) => handleCreateNote(opts)}
            onTogglePin={togglePin}
            onMoveToSpace={moveNotesToSpace}
            onMoveUnderParent={moveNotesUnderParent}
            onArchive={(id) => {
              if (!editor) return;
              void runSilanNoteSoftLifecycleAction({
                editor,
                action: "archive",
                ids: [id],
                untitledLabel,
                onStartCollapse: startRowCollapse,
                onCancelCollapse: cancelRowCollapse,
              });
            }}
            onTrash={(id) => {
              if (!editor) return;
              void runSilanNoteSoftLifecycleAction({
                editor,
                action: "trash",
                ids: [id],
                untitledLabel,
                onStartCollapse: startRowCollapse,
                onCancelCollapse: cancelRowCollapse,
              });
            }}
            onDragStartRow={(event, id) => {
              setDraggedId(id);
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData("text/plain", id);
            }}
            onDragEndRow={() => {
              setDraggedId(null);
              setDropIndicator(null);
            }}
            onRowDragOver={handleRowDragOver}
            onRowDrop={handleRowDrop}
            onSectionDragOver={(event, section) => {
              if (!draggedId || !canWrite) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
              setDropIndicator({
                kind: "space",
                sectionId: section.id,
                spaceId: section.spaceId,
              });
            }}
            onSectionDragLeave={(section) => {
              if (dropIndicator?.kind === "space" && dropIndicator.sectionId === section.id) {
                setDropIndicator(null);
              }
            }}
            onSectionDrop={(event, section) => {
              event.preventDefault();
              const sourceId = draggedId;
              setDraggedId(null);
              setDropIndicator(null);
              if (!sourceId) return;
              const moveIds = selectedSet.has(sourceId) ? selectedIds : [sourceId];
              moveNotesToSpace(moveIds, section.spaceId);
            }}
          />
        )}
      </GlideMenu>

      {/* Floating multi-select batch bar */}
      {selectedIds.length > 0 ? (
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
                    <MenuItem
                      key={space.id}
                      onClick={() => moveNotesToSpace(selectedIds, space.id)}
                    >
                      <SilanSpaceSeal space={space} size="xs" />
                      <span className="truncate">{space.title}</span>
                    </MenuItem>
                  ))}
                </MenuGroup>
              ) : null}
              {spaceDescriptors.length > 0 ? <MenuSeparator /> : null}
              <MenuItem onClick={() => moveNotesToSpace(selectedIds, null)}>
                {otherSectionLabel}
              </MenuItem>
            </MenuPopup>
          </Menu>
          <InlineButton
            tone="muted"
            disabled={!canWrite}
            onClick={() => {
              const ids = selectedIds;
              setSelectedIds([]);
              if (!editor) return;
              void runSilanNoteSoftLifecycleAction({
                editor,
                action: "archive",
                ids,
                untitledLabel,
                onStartCollapse: startRowCollapse,
                onCancelCollapse: cancelRowCollapse,
              });
            }}
          >
            {gt("Archive")}
          </InlineButton>
          <InlineButton
            tone="destructive"
            disabled={!canWrite}
            onClick={() => {
              const ids = selectedIds;
              setSelectedIds([]);
              if (!editor) return;
              void runSilanNoteSoftLifecycleAction({
                editor,
                action: "trash",
                ids,
                untitledLabel,
                onStartCollapse: startRowCollapse,
                onCancelCollapse: cancelRowCollapse,
              });
            }}
          >
            {gt("Delete")}
          </InlineButton>
        </div>
      ) : null}

      {/* Sticky bottom footer: Archive & Recently deleted */}
      <div className="mt-auto flex shrink-0 items-center gap-4 border-t border-border px-5 pt-2.5 pb-3 text-xs text-muted-foreground">
        <button
          type="button"
          onClick={() => setSubview("archive")}
          className="inline-flex cursor-pointer items-center gap-1 hover:text-foreground focus-visible:text-foreground focus-visible:outline-hidden"
        >
          <span>{gt("Archive", { $context: "silan notes sidebar archive" })}</span>
          <span
            data-silan-mono=""
            className="text-xs font-normal text-muted-foreground tabular-nums"
          >
            {archivedSummaries.length}
          </span>
        </button>
        <button
          type="button"
          onClick={() => setSubview("trash")}
          className="inline-flex cursor-pointer items-center gap-1 hover:text-foreground focus-visible:text-foreground focus-visible:outline-hidden"
        >
          <span>{gt("Recently deleted", { $context: "silan notes sidebar trash" })}</span>
          <span
            data-silan-mono=""
            className="text-xs font-normal text-muted-foreground tabular-nums"
          >
            {trashedSummaries.length}
          </span>
        </button>
      </div>
    </aside>
  );
}
