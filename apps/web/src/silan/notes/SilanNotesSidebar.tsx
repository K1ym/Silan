import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { SilanNotesEditor } from "@t3tools/client-runtime/state/silanNotes";
import {
  SilanWorkObjectId,
  type SilanNoteBlockId,
  type SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import { newPageWrites, pagePatchWrites } from "@t3tools/notes/model/actions";
import { canMovePage, descendantPageIds } from "@t3tools/notes/core/page-tree";
import { pageName } from "@t3tools/notes/core/block-tree";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { PlusIcon } from "lucide-react";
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
import { InlineButton } from "../../components/ui/button";
import { useSidebar } from "../../components/ui/sidebar";
import { cn } from "../../lib/utils";
import { useRightPanelStore } from "../../rightPanelStore";
import { silan } from "../../state/silan";
import { GlideMenu } from "../settings/GlideMenu";
import { openSilanNote } from "../shell/silanNavigation";
import { useSilanShellEnvironmentState } from "../shell/silanShellState";
import { getSilanSpaceMonogram, useSilanSpaces } from "../spaces/silanSpacesQuery";
import { SilanNotesSpaceFilterBar } from "./SilanNotesSpaceFilterBar";
import {
  mergeSilanNotesSearchHits,
  SilanNotesSidebarBatchBar,
  SilanNotesSidebarHeader,
  SilanNotesSidebarLifecycleView,
  SilanNotesSidebarSearchBox,
  SilanNotesSidebarSearchResults,
  useSilanNotesFtsSearch,
  useSilanNotesRowCollapse,
} from "./SilanNotesSidebarSearch";
import { SilanNotesTree, type SilanNotesDropIndicator } from "./SilanNotesTree";
import {
  buildSilanNotesSidebarModel,
  computeSiblingDropOrder,
  isNotePinned,
  resolveNewNoteTargetSpaceId,
  resolveNoteEffectiveSpaceId,
  searchSilanNotePages,
  SILAN_NOTE_PINNED_PROP,
  withNotePropertyPatch,
  type SilanNoteLifecycleGuardPlan,
  type SilanNotesSection,
  type SilanNotesSpaceDescriptor,
  type SilanNotesTreeNode,
} from "./silanNotes.logic";
import { runSilanNoteSoftLifecycleAction } from "./silanNotesGuards";
import { requestSilanNoteTitleFocus, useSilanNotesSidebarPrefs } from "./silanNotesStorage";

const validId = Schema.is(SilanWorkObjectId);
const noPermissionAtom = Atom.make(false);
const localSpaces: Record<string, { role?: string }> = {};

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
  const [renamingPageId, setRenamingPageId] = useState<SilanWorkObjectId | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [selectedIds, setSelectedIds] = useState<SilanWorkObjectId[]>([]);
  const lastClickedIdRef = useRef<SilanWorkObjectId | null>(null);
  const [draggedId, setDraggedId] = useState<SilanWorkObjectId | null>(null);
  const [dropIndicator, setDropIndicator] = useState<SilanNotesDropIndicator | null>(null);
  const [confirmPermanentDelete, setConfirmPermanentDelete] =
    useState<SilanNoteLifecycleGuardPlan | null>(null);
  const { collapsingPageIds, startRowCollapse, cancelRowCollapse } = useSilanNotesRowCollapse();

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

  const localSearchHits = searchSilanNotePages({
    pages: workspace.pages,
    summaries: snapshot.summaries,
    pendingSpaces: snapshot.pendingSpaces,
    spacesById: spaceDescriptorsById,
    query,
    otherLabel: otherPathLabel,
    untitledLabel,
  });

  const { ftsPages, searching: ftsSearching } = useSilanNotesFtsSearch({
    environmentId,
    enabled: online && subview === "main",
    query,
  });

  const searchHits = mergeSilanNotesSearchHits({
    localHits: localSearchHits,
    ftsPages,
    query,
    summaries: snapshot.summaries,
    spacesById: spaceDescriptorsById,
    otherLabel: otherPathLabel,
    untitledLabel,
  });

  const author = { id: environmentId ?? "owner", name: environmentId ?? "owner" };

  const selectSinglePage = (id: SilanWorkObjectId, blockId?: SilanNoteBlockId) => {
    if (!environmentId) return;
    setSelectedIds([]);
    lastClickedIdRef.current = id;
    void openSilanNote(navigate, {
      environmentId,
      explicitEnvironmentId,
      pageId: id,
      ...(blockId === undefined ? {} : { blockId }),
      replace: urlPageId === id && blockId === undefined,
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
    return (
      <SilanNotesSidebarLifecycleView
        subview={subview}
        items={subview === "trash" ? trashedSummaries : archivedSummaries}
        pages={workspace.pages}
        summaries={snapshot.summaries}
        untitledLabel={untitledLabel}
        canWrite={canWrite}
        editor={editor}
        confirmPermanentDelete={confirmPermanentDelete}
        onConfirmPermanentDeleteChange={setConfirmPermanentDelete}
        onBack={() => setSubview("main")}
        onOpenNote={(pageId) => {
          if (environmentId) {
            void openSilanNote(navigate, {
              environmentId,
              explicitEnvironmentId,
              pageId,
              replace: urlPageId === pageId,
            });
          }
        }}
      />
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
      <SilanNotesSidebarHeader
        newNoteTooltip={newNoteTooltip}
        canWrite={canWrite}
        spaceDescriptors={spaceDescriptors}
        onCreateNote={handleCreateNote}
      />

      {/* Combined search + quick-create box */}
      <SilanNotesSidebarSearchBox
        query={query}
        searchHits={searchHits}
        activeSearchIndex={activeSearchIndex}
        canWrite={canWrite}
        searchListRef={searchListRef}
        onQueryChange={setQuery}
        onHighlightChange={setSearchHighlightIndex}
        onOpenHit={(pageId, blockId) => selectSinglePage(pageId, blockId)}
        onCreateNote={(title) => handleCreateNote({ title })}
      />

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
          <SilanNotesSidebarSearchResults
            trimmedQuery={trimmedQuery}
            searchHits={searchHits}
            activeSearchIndex={activeSearchIndex}
            searching={ftsSearching}
            canWrite={canWrite}
            searchListRef={searchListRef}
            onHighlightChange={setSearchHighlightIndex}
            onOpenHit={(pageId, blockId) => {
              selectSinglePage(pageId, blockId);
              setQuery("");
              setSearchHighlightIndex(0);
            }}
            onCreateNote={(title) => handleCreateNote({ title })}
          />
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
        <SilanNotesSidebarBatchBar
          selectedIds={selectedIds}
          spaceDescriptors={spaceDescriptors}
          otherSectionLabel={otherSectionLabel}
          canWrite={canWrite}
          onMoveToSpace={(spaceId) => moveNotesToSpace(selectedIds, spaceId)}
          onArchiveSelected={() => {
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
          onTrashSelected={() => {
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
        />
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
