import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { SilanNotesEditor } from "@t3tools/client-runtime/state/silanNotes";
import { SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import { newPageWrites, pagePatchWrites } from "@t3tools/notes/model/actions";
import { canMovePage, descendantPageIds } from "@t3tools/notes/core/page-tree";
import { pageName } from "@t3tools/notes/core/block-tree";
import { Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  EllipsisIcon,
  PlusIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import {
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type DragEvent,
  type MouseEvent,
} from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../../components/ui/alert-dialog";
import { Button, InlineButton } from "../../components/ui/button";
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
import { useSidebar } from "../../components/ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "../../lib/utils";
import { useRightPanelStore } from "../../rightPanelStore";
import { silan } from "../../state/silan";
import { GlideMenu } from "../settings/GlideMenu";
import { useSilanShellEnvironmentState } from "../shell/silanShellState";
import { SilanEmptyIllustration } from "../silanEmptyIllustration";
import {
  buildSilanNotesSidebarModel,
  computeSiblingDropOrder,
  getNoteCategory,
  isNotePinned,
  searchSilanNotePages,
  SILAN_NOTE_CATEGORY_PROP,
  SILAN_NOTE_PINNED_PROP,
  withNotePropertyPatch,
  type SilanNotesSection,
  type SilanNotesTreeNode,
} from "./silanNotes.logic";
import { useSilanNotesSidebarPrefs } from "./silanNotesStorage";

const validId = Schema.is(SilanWorkObjectId);
const noPermissionAtom = Atom.make(false);
const localSpaces: Record<string, { role?: string }> = {};

const rowHoverRevealClass =
  "inline-flex opacity-0 group-focus-within/nrow:opacity-100 group-hover/nrow:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:opacity-100";

const secHoverRevealClass =
  "inline-flex opacity-0 group-focus-within/nsec:opacity-100 group-hover/nsec:opacity-100 has-data-popup-open:opacity-100";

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

type DropIndicator =
  | {
      readonly kind: "row";
      readonly targetId: SilanWorkObjectId;
      readonly zone: "before" | "inside" | "after";
    }
  | { readonly kind: "category"; readonly sectionId: string; readonly categoryName: string | null };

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
};

export function SilanNotesSidebar() {
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const { isMobile, setOpenMobile } = useSidebar();
  const { environmentId, selection } = useSilanShellEnvironmentState();
  const online = selection.status === "ready";
  const canWritePerm = useAtomValue(
    environmentId === null ? noPermissionAtom : silan.notes.mutate.permissionAtom(environmentId),
  );
  const canWrite = Boolean(environmentId && online && canWritePerm);

  const editor = environmentId ? silan.notes.editor(registry, environmentId) : null;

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
  const updatePanel = useRightPanelStore((store) => store.updateSilanNotesPanel);
  const activePageId = validId(panelState?.pageId) ? panelState.pageId : null;

  const {
    customCategories,
    collapsedSections,
    collapsedPages,
    toggleSectionCollapsed,
    togglePageCollapsed,
    ensurePageExpanded,
    addCustomCategory,
    renameCustomCategory,
    removeCustomCategory,
  } = useSilanNotesSidebarPrefs(environmentId);

  const [subview, setSubview] = useState<"main" | "archive" | "trash">("main");
  const [query, setQuery] = useState("");
  const [renamingPageId, setRenamingPageId] = useState<SilanWorkObjectId | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [editingCategory, setEditingCategory] = useState<
    | { readonly mode: "create"; readonly draft: string }
    | { readonly mode: "rename"; readonly oldName: string; readonly draft: string }
    | null
  >(null);
  const [selectedIds, setSelectedIds] = useState<SilanWorkObjectId[]>([]);
  const lastClickedIdRef = useRef<SilanWorkObjectId | null>(null);
  const [draggedId, setDraggedId] = useState<SilanWorkObjectId | null>(null);
  const [dropIndicator, setDropIndicator] = useState<DropIndicator | null>(null);
  const [confirmPermanentDeleteIds, setConfirmPermanentDeleteIds] = useState<
    readonly SilanWorkObjectId[] | null
  >(null);

  // Load active, archived, and trashed note lists when online.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetch initial note lifecycles for the sidebar.
  useEffect(() => {
    if (!editor || !online) return;
    void editor.listAllLifecycles();
  }, [editor, online]);

  const pinnedLabel = gt("Pinned", { $context: "silan notes sidebar section" });
  const defaultCategoryLabel = gt("Notes", { $context: "silan notes sidebar default category" });
  const untitledLabel = gt("Untitled note");

  const collapsedSectionSet = new Set(collapsedSections);
  const collapsedPageSet = new Set(collapsedPages);

  const { sections, visibleRowIds, categoryNames } = buildSilanNotesSidebarModel({
    pages: workspace.pages,
    customCategories,
    collapsedSectionIds: collapsedSectionSet,
    collapsedPageIds: collapsedPageSet,
    pinnedLabel,
    defaultCategoryLabel,
    untitledLabel,
  });

  // Auto-select the first active note when none is selected yet.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep an active note open on `/notes` when notes exist.
  useEffect(() => {
    if (!environmentId || subview !== "main") return;
    if (activePageId && workspace.pages[activePageId]) return;
    const firstId =
      visibleRowIds[0] ??
      (Object.values(workspace.pages).find((page) => page && !page.archived)?.id as
        | SilanWorkObjectId
        | undefined);
    if (firstId && validId(firstId)) {
      updatePanel(environmentId, { pageId: firstId });
    }
  }, [activePageId, environmentId, subview, updatePanel, visibleRowIds, workspace.pages]);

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
    query,
    pinnedLabel,
    defaultCategoryLabel,
    untitledLabel,
  });

  const author = { id: environmentId ?? "owner", name: environmentId ?? "owner" };

  const selectSinglePage = (id: SilanWorkObjectId) => {
    if (!environmentId) return;
    setSelectedIds([]);
    lastClickedIdRef.current = id;
    updatePanel(environmentId, { pageId: id });
    if (isMobile) setOpenMobile(false);
  };

  const handleCreateNote = (
    options: {
      readonly title?: string;
      readonly parentId?: string | null;
      readonly category?: string | null;
    } = {},
  ) => {
    if (!editor || !environmentId || !canWrite) return;
    const state = editor.getState();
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
    if (options.category && !options.parentId) {
      const nextState = editor.getState();
      const created = nextState.pages[id];
      if (created) {
        editor.commit(
          pagePatchWrites(
            nextState,
            id,
            {
              properties: withNotePropertyPatch(created.properties, {
                [SILAN_NOTE_CATEGORY_PROP]: options.category,
              }),
            },
            author,
          ),
        );
      }
    }
    if (options.parentId) {
      ensurePageExpanded(options.parentId);
    }
    if (validId(id)) {
      setSubview("main");
      setQuery("");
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

  const moveNotesToCategory = (ids: readonly SilanWorkObjectId[], categoryName: string | null) => {
    if (!editor || !canWrite) return;
    const writes = ids.flatMap((id) => {
      const state = editor.getState();
      const page = state.pages[id];
      if (!page) return [];
      return pagePatchWrites(
        state,
        id,
        {
          parent_id: null,
          properties: withNotePropertyPatch(page.properties, {
            [SILAN_NOTE_PINNED_PROP]: null,
            [SILAN_NOTE_CATEGORY_PROP]: categoryName,
          }),
        },
        author,
      );
    });
    if (writes.length > 0) {
      editor.commit(writes);
    }
    setSelectedIds([]);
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

  const commitCategoryEdit = () => {
    if (!editingCategory) return;
    const trimmed = editingCategory.draft.trim();
    if (editingCategory.mode === "create") {
      if (trimmed) addCustomCategory(trimmed);
    } else if (trimmed && trimmed !== editingCategory.oldName) {
      renameCustomCategory(editingCategory.oldName, trimmed);
      if (editor && canWrite) {
        const state = editor.getState();
        const writes = Object.values(state.pages)
          .filter((page) => !page.archived && getNoteCategory(page) === editingCategory.oldName)
          .flatMap((page) =>
            pagePatchWrites(
              state,
              page.id,
              {
                properties: withNotePropertyPatch(page.properties, {
                  [SILAN_NOTE_CATEGORY_PROP]: trimmed,
                }),
              },
              author,
            ),
          );
        if (writes.length > 0) editor.commit(writes);
      }
    }
    setEditingCategory(null);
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
    const siblings = Object.values(state.pages).filter(
      (candidate) =>
        !candidate.archived &&
        candidate.id !== sourceId &&
        (candidate.parent_id ?? null) === row.parentId &&
        (row.parentId !== null ||
          (section.kind === "pinned"
            ? isNotePinned(candidate)
            : !isNotePinned(candidate) &&
              (getNoteCategory(candidate) ?? null) === section.categoryName)),
    );
    const nextOrder = computeSiblingDropOrder(siblings, row.id, indicator.zone);
    const propUpdates: Record<string, string | null> =
      row.parentId !== null
        ? { [SILAN_NOTE_PINNED_PROP]: null }
        : section.kind === "pinned"
          ? { [SILAN_NOTE_PINNED_PROP]: "true" }
          : {
              [SILAN_NOTE_PINNED_PROP]: null,
              [SILAN_NOTE_CATEGORY_PROP]: section.categoryName,
            };

    editor.commit(
      pagePatchWrites(
        state,
        sourceId,
        {
          parent_id: row.parentId,
          row_order: nextOrder,
          properties: withNotePropertyPatch(sourcePage.properties, propUpdates),
        },
        author,
      ),
    );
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
        className="relative flex min-h-0 flex-1 flex-col bg-silan-mist"
      >
        <div className="flex items-center gap-1.5 pt-4 pr-3.5 pb-2 pl-3.5">
          <Button
            size="icon-sm"
            variant="ghost-muted"
            aria-label={gt("Back to notes")}
            onClick={() => setSubview("main")}
          >
            <ChevronLeftIcon className="size-4" />
          </Button>
          <h2 className="text-base font-medium text-foreground">{title}</h2>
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
                    if (environmentId) updatePanel(environmentId, { pageId: item.id });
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
                      onClick={() => setConfirmPermanentDeleteIds([item.id])}
                    >
                      {gt("Delete permanently", { $context: "silan notes delete permanently" })}
                    </InlineButton>
                  ) : null}
                </span>
              </div>
            ))
          )}
        </GlideMenu>

        <AlertDialog
          open={confirmPermanentDeleteIds !== null}
          onOpenChange={(open) => {
            if (!open) setConfirmPermanentDeleteIds(null);
          }}
        >
          <AlertDialogPopup>
            <AlertDialogHeader>
              <AlertDialogTitle>{gt("Delete permanently?")}</AlertDialogTitle>
              <AlertDialogDescription>
                {gt("This note and its history will be removed permanently and cannot be undone.")}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogClose render={<Button size="sm" variant="secondary" />}>
                {gt("Cancel")}
              </AlertDialogClose>
              <Button
                size="sm"
                variant="destructive"
                onClick={() => {
                  const targets = confirmPermanentDeleteIds;
                  setConfirmPermanentDeleteIds(null);
                  if (targets && editor) {
                    void editor.permanentlyDeletePages(targets);
                  }
                }}
              >
                {gt("Delete permanently", { $context: "silan notes delete permanently" })}
              </Button>
            </AlertDialogFooter>
          </AlertDialogPopup>
        </AlertDialog>
      </aside>
    );
  }

  const trimmedQuery = query.trim();
  const activeNoteCount = Object.values(workspace.pages).filter(
    (page) => page && !page.archived,
  ).length;

  return (
    <aside
      aria-label={gt("Notes")}
      data-testid="silan-notes-sidebar"
      className="relative flex min-h-0 flex-1 flex-col bg-silan-mist"
    >
      {/* Header aligned to 20px left axis */}
      <div className="flex shrink-0 items-center justify-between pt-4.5 pr-3.5 pb-2.5 pl-5">
        <span className="text-xl leading-6.5 font-medium text-foreground">{gt("Notes")}</span>
        <Menu>
          <Tooltip>
            <TooltipTrigger
              render={
                <MenuTrigger
                  render={
                    <Button
                      size="icon-sm"
                      variant="ghost-muted"
                      aria-label={gt("New note or category", {
                        $context: "silan notes sidebar add menu",
                      })}
                      disabled={!canWrite}
                    />
                  }
                />
              }
            >
              <PlusIcon strokeWidth={1.5} />
            </TooltipTrigger>
            <TooltipPopup side="bottom">{gt("New note")}</TooltipPopup>
          </Tooltip>
          <MenuPopup align="end">
            <MenuItem onClick={() => handleCreateNote()}>
              {gt("New note", { $context: "silan notes sidebar add menu" })}
            </MenuItem>
            <MenuItem
              onClick={() =>
                setEditingCategory({
                  mode: "create",
                  draft: "",
                })
              }
            >
              {gt("New category", { $context: "silan notes sidebar add menu" })}
            </MenuItem>
          </MenuPopup>
        </Menu>
      </div>

      {/* Combined search + quick-create box */}
      <div
        data-silan-notes-search=""
        className="mx-3.5 mb-2.5 flex h-8 shrink-0 items-center gap-2 rounded-lg bg-background px-2.5 text-xs"
      >
        <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <input
          type="text"
          value={query}
          aria-label={gt("Search or type a title to create…", {
            $context: "silan notes sidebar search",
          })}
          placeholder={gt("Search or type a title to create…", {
            $context: "silan notes sidebar search",
          })}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (isImeComposing(event)) return;
            if (event.key === "Enter" && trimmedQuery) {
              event.preventDefault();
              if (searchHits.length === 1 && searchHits[0]?.title === trimmedQuery) {
                selectSinglePage(searchHits[0].id);
                setQuery("");
              } else if (canWrite) {
                handleCreateNote({ title: trimmedQuery });
              }
            } else if (event.key === "Escape" && query) {
              event.preventDefault();
              setQuery("");
            }
          }}
          className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-hidden placeholder:text-muted-foreground"
        />
        {query ? (
          <button
            type="button"
            aria-label={gt("Clear search")}
            onClick={() => setQuery("")}
            className="grid size-5 cursor-pointer place-items-center rounded-sm text-muted-foreground hover:bg-silan-row hover:text-foreground"
          >
            <XIcon className="size-3.5" />
          </button>
        ) : null}
      </div>

      {/* Inline new category input */}
      {editingCategory?.mode === "create" ? (
        <div
          data-silan-notes-rename=""
          className="mx-2 mb-1.5 flex h-8 items-center rounded-lg bg-background px-3"
        >
          <input
            ref={focusInputOnMount}
            type="text"
            value={editingCategory.draft}
            aria-label={gt("Category name")}
            placeholder={gt("Category name…")}
            onChange={(event) => setEditingCategory({ mode: "create", draft: event.target.value })}
            onBlur={commitCategoryEdit}
            onKeyDown={(event) => {
              if (isImeComposing(event)) return;
              if (event.key === "Enter") {
                event.preventDefault();
                commitCategoryEdit();
              } else if (event.key === "Escape") {
                event.preventDefault();
                setEditingCategory(null);
              }
            }}
            className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-hidden"
          />
        </div>
      ) : null}

      {/* Main scrollable list or search hits */}
      <GlideMenu
        key={trimmedQuery ? "search" : "tree"}
        itemSelector="[data-glide-item]"
        skipActiveSelector='[data-active="true"]'
        className={cn(
          "min-h-0 flex-1 overflow-x-hidden overflow-y-auto pb-3",
          selectedIds.length > 0 && "pb-14",
        )}
      >
        {trimmedQuery ? (
          <div className="flex flex-col gap-0.5 px-2">
            {searchHits.length === 0 ? (
              <div className="flex flex-col items-center gap-2 px-3 py-5 text-center">
                <SilanEmptyIllustration id="search-empty" maxWidthPx={108} />
                <p className="text-xs text-muted-foreground">
                  {gt('Nothing matched "{query}".', { query: trimmedQuery })}
                </p>
              </div>
            ) : (
              searchHits.map((hit) => {
                const before = hit.title.slice(0, hit.matchStart);
                const matched = hit.title.slice(hit.matchStart, hit.matchEnd);
                const after = hit.title.slice(hit.matchEnd);
                return (
                  <button
                    key={hit.id}
                    type="button"
                    data-glide-item=""
                    onClick={() => {
                      selectSinglePage(hit.id);
                      setQuery("");
                    }}
                    className="flex w-full cursor-pointer flex-col items-start rounded-lg px-3 py-1.5 text-start outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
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
                className="mt-1 flex h-8 w-full cursor-pointer items-center border-t border-border px-3 pt-1 text-start text-xs font-medium text-primary outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              >
                {gt('+ Create "{query}"', {
                  query: trimmedQuery,
                  $context: "silan notes quick create from search",
                })}
              </button>
            ) : null}
          </div>
        ) : activeNoteCount === 0 && customCategories.length === 0 ? (
          <div className="px-5 py-4 text-sm leading-5.5 text-muted-foreground">
            {snapshot.listing ? (
              <p role="status">{gt("Loading notes…")}</p>
            ) : (
              <p>
                {gt(
                  "No notes yet. Type a title above to start one, or ask her to file notes from chat.",
                  { $context: "silan notes sidebar empty" },
                )}
              </p>
            )}
          </div>
        ) : (
          sections.map((section) => {
            const isDropCategory =
              dropIndicator?.kind === "category" && dropIndicator.sectionId === section.id;
            const isRenamingThisCategory =
              editingCategory?.mode === "rename" &&
              editingCategory.oldName === section.categoryName;

            return (
              <div key={section.id} className="mb-1">
                {isRenamingThisCategory ? (
                  <div
                    data-silan-notes-rename=""
                    className="mx-2 my-0.5 flex h-7 items-center rounded-md bg-background px-3"
                  >
                    <input
                      ref={focusInputOnMount}
                      type="text"
                      value={editingCategory.draft}
                      aria-label={gt("Rename category")}
                      onChange={(event) =>
                        setEditingCategory({
                          ...editingCategory,
                          draft: event.target.value,
                        })
                      }
                      onBlur={commitCategoryEdit}
                      onKeyDown={(event) => {
                        if (isImeComposing(event)) return;
                        if (event.key === "Enter") {
                          event.preventDefault();
                          commitCategoryEdit();
                        } else if (event.key === "Escape") {
                          event.preventDefault();
                          setEditingCategory(null);
                        }
                      }}
                      className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-hidden"
                    />
                  </div>
                ) : (
                  <div
                    data-silan-notes-drop={isDropCategory ? "category" : undefined}
                    onDragOver={(event) => {
                      if (!draggedId || !canWrite || section.kind === "pinned") return;
                      event.preventDefault();
                      event.dataTransfer.dropEffect = "move";
                      setDropIndicator({
                        kind: "category",
                        sectionId: section.id,
                        categoryName: section.categoryName,
                      });
                    }}
                    onDragLeave={() => {
                      if (isDropCategory) setDropIndicator(null);
                    }}
                    onDrop={(event) => {
                      event.preventDefault();
                      const sourceId = draggedId;
                      setDraggedId(null);
                      setDropIndicator(null);
                      if (!sourceId || section.kind === "pinned") return;
                      moveNotesToCategory([sourceId], section.categoryName);
                    }}
                    className={cn(
                      "group/nsec sticky top-0 z-10 flex h-7 items-center bg-silan-mist pr-3 pl-5 text-xs text-muted-foreground",
                      isDropCategory && "mx-2 rounded-md pl-3",
                    )}
                  >
                    <button
                      type="button"
                      aria-expanded={!section.collapsed}
                      onClick={() => toggleSectionCollapsed(section.id)}
                      className="flex min-w-0 flex-1 cursor-pointer items-center text-start outline-hidden focus-visible:text-foreground"
                    >
                      <span
                        aria-hidden="true"
                        className="absolute left-1.75 grid size-3 place-items-center text-muted-foreground"
                      >
                        {section.collapsed ? (
                          <ChevronRightIcon className="size-3" />
                        ) : (
                          <ChevronDownIcon className="size-3" />
                        )}
                      </span>
                      <span className="truncate">{section.label}</span>
                      {section.collapsed ? (
                        <span
                          data-silan-mono=""
                          className="ms-1.5 text-xs font-normal text-muted-foreground tabular-nums"
                        >
                          {section.totalNoteCount}
                        </span>
                      ) : null}
                    </button>

                    {canWrite && section.kind !== "pinned" ? (
                      <span className={cn("ms-auto items-center gap-0.5", secHoverRevealClass)}>
                        <button
                          type="button"
                          aria-label={gt("New note in {category}", { category: section.label })}
                          onClick={() => handleCreateNote({ category: section.categoryName })}
                          className="grid size-5.5 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-silan-row hover:text-foreground"
                        >
                          <PlusIcon className="size-3.5" />
                        </button>
                        {section.kind === "category" && section.categoryName ? (
                          <Menu>
                            <MenuTrigger
                              render={
                                <button
                                  type="button"
                                  aria-label={gt("Category options")}
                                  className="grid size-5.5 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-silan-row hover:text-foreground"
                                />
                              }
                            >
                              <EllipsisIcon className="size-3.5" />
                            </MenuTrigger>
                            <MenuPopup align="end">
                              <MenuItem
                                onClick={() =>
                                  setEditingCategory({
                                    mode: "rename",
                                    oldName: section.categoryName!,
                                    draft: section.categoryName!,
                                  })
                                }
                              >
                                {gt("Rename")}
                              </MenuItem>
                              <MenuItem
                                onClick={() => {
                                  if (section.totalNoteCount === 0) {
                                    removeCustomCategory(section.categoryName!);
                                  } else {
                                    const idsInCat = section.rows
                                      .filter((r) => r.depth === 0)
                                      .map((r) => r.id);
                                    moveNotesToCategory(idsInCat, null);
                                    removeCustomCategory(section.categoryName!);
                                  }
                                }}
                              >
                                {gt("Remove category")}
                              </MenuItem>
                            </MenuPopup>
                          </Menu>
                        ) : null}
                      </span>
                    ) : null}
                  </div>
                )}

                {!section.collapsed
                  ? section.rows.map((row) => {
                      const isActive = selectedSet.size === 0 && activePageId === row.id;
                      const isMultiSelected = selectedSet.has(row.id);
                      const isRenaming = renamingPageId === row.id;
                      const rowDrop =
                        dropIndicator?.kind === "row" && dropIndicator.targetId === row.id
                          ? dropIndicator.zone
                          : null;
                      // 8px outer margin + 12px base padding = exact 20px title axis!
                      const padLeftPx = 12 + row.depth * 16;
                      const chevronLeftPx = -1 + row.depth * 16;

                      if (isRenaming) {
                        return (
                          <div
                            key={row.id}
                            data-silan-notes-rename=""
                            style={{ paddingInlineStart: `${padLeftPx}px` }}
                            className="mx-2 my-px flex h-7.5 items-center rounded-lg bg-background pr-2"
                          >
                            <input
                              ref={focusInputOnMount}
                              type="text"
                              value={renameDraft}
                              aria-label={gt("Note title")}
                              onChange={(event) => setRenameDraft(event.target.value)}
                              onBlur={() => commitInlineRename(row.id)}
                              onKeyDown={(event) => {
                                if (isImeComposing(event)) return;
                                if (event.key === "Enter") {
                                  event.preventDefault();
                                  commitInlineRename(row.id);
                                } else if (event.key === "Escape") {
                                  event.preventDefault();
                                  setRenamingPageId(null);
                                }
                              }}
                              className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-hidden"
                            />
                          </div>
                        );
                      }

                      return (
                        <div key={row.id} className="relative">
                          {rowDrop === "before" ? (
                            <div
                              data-silan-notes-insert-line=""
                              style={{ marginInlineStart: `${20 + row.depth * 16}px` }}
                              className="mr-3"
                            />
                          ) : null}

                          <div
                            data-glide-item=""
                            data-active={isActive ? "true" : undefined}
                            data-silan-note-row={row.id}
                            data-silan-notes-drop={rowDrop === "inside" ? "subpage" : undefined}
                            draggable={canWrite}
                            onDragStart={(event) => {
                              setDraggedId(row.id);
                              event.dataTransfer.effectAllowed = "move";
                              event.dataTransfer.setData("text/plain", row.id);
                            }}
                            onDragEnd={() => {
                              setDraggedId(null);
                              setDropIndicator(null);
                            }}
                            onDragOver={(event) => handleRowDragOver(event, row)}
                            onDrop={(event) => handleRowDrop(event, row, section)}
                            style={{ paddingInlineStart: `${padLeftPx}px` }}
                            className={cn(
                              "group/nrow relative mx-2 flex h-8 items-center rounded-lg pr-2 text-sm text-foreground",
                              isActive && "bg-background font-medium dark:bg-muted",
                              isMultiSelected && "bg-silan-row",
                              draggedId === row.id && "opacity-35",
                            )}
                          >
                            {/* 2px cobalt active / multi-select left bar */}
                            {isActive || isMultiSelected ? (
                              <span
                                aria-hidden="true"
                                className="absolute top-1.75 bottom-1.75 left-0.5 w-0.5 rounded-xs bg-primary"
                              />
                            ) : null}

                            {/* Tree hierarchy vertical guide lines (1px per ancestor depth) */}
                            {Array.from({ length: row.depth }, (_, step) => 15 + step * 16).map(
                              (offsetPx) => (
                                <span
                                  key={offsetPx}
                                  aria-hidden="true"
                                  style={{ insetInlineStart: `${offsetPx}px` }}
                                  className="pointer-events-none absolute top-0 bottom-0 w-px bg-border"
                                />
                              ),
                            )}

                            {/* Out-hung expand/collapse chevron */}
                            {row.hasChildren ? (
                              <button
                                type="button"
                                aria-label={
                                  row.collapsed ? gt("Expand subpages") : gt("Collapse subpages")
                                }
                                aria-expanded={!row.collapsed}
                                style={{ insetInlineStart: `${chevronLeftPx}px` }}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  togglePageCollapsed(row.id);
                                }}
                                className="absolute z-10 grid size-3.5 cursor-pointer place-items-center rounded-xs text-muted-foreground hover:text-foreground"
                              >
                                {row.collapsed ? (
                                  <ChevronRightIcon className="size-3" />
                                ) : (
                                  <ChevronDownIcon className="size-3" />
                                )}
                              </button>
                            ) : null}

                            <button
                              type="button"
                              aria-current={isActive ? "page" : undefined}
                              onClick={(event) => handleRowClick(event, row.id)}
                              onDoubleClick={() => {
                                if (!canWrite) return;
                                setRenamingPageId(row.id);
                                setRenameDraft(row.title);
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
                                          handleCreateNote({ parentId: row.id });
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
                                    <MenuItem
                                      onClick={() => {
                                        setRenamingPageId(row.id);
                                        setRenameDraft(row.title);
                                      }}
                                    >
                                      {gt("Rename")}
                                    </MenuItem>
                                    <MenuItem
                                      onClick={() => handleCreateNote({ parentId: row.id })}
                                    >
                                      {gt("New subpage")}
                                    </MenuItem>
                                    <MenuItem onClick={() => togglePin(row.id)}>
                                      {row.pinned ? gt("Unpin") : gt("Pin")}
                                    </MenuItem>
                                    <MenuSub>
                                      <MenuSubTrigger>{gt("Move to…")}</MenuSubTrigger>
                                      <MenuSubPopup>
                                        <MenuGroup>
                                          <MenuGroupLabel>{gt("Categories")}</MenuGroupLabel>
                                          <MenuItem
                                            onClick={() => moveNotesToCategory([row.id], null)}
                                          >
                                            {defaultCategoryLabel}
                                          </MenuItem>
                                          {categoryNames.map((cat) => (
                                            <MenuItem
                                              key={cat}
                                              onClick={() => moveNotesToCategory([row.id], cat)}
                                            >
                                              {cat}
                                            </MenuItem>
                                          ))}
                                        </MenuGroup>
                                        {rootTargetPages.some((item) => item.id !== row.id) ? (
                                          <>
                                            <MenuSeparator />
                                            <MenuGroup>
                                              <MenuGroupLabel>{gt("As subpage of")}</MenuGroupLabel>
                                              {rootTargetPages
                                                .filter((item) => item.id !== row.id)
                                                .map((targetPage) => (
                                                  <MenuItem
                                                    key={targetPage.id}
                                                    onClick={() =>
                                                      moveNotesUnderParent(
                                                        [row.id],
                                                        targetPage.id as SilanWorkObjectId,
                                                      )
                                                    }
                                                  >
                                                    {pageName(targetPage) || untitledLabel}
                                                  </MenuItem>
                                                ))}
                                            </MenuGroup>
                                          </>
                                        ) : null}
                                      </MenuSubPopup>
                                    </MenuSub>
                                    <MenuSeparator />
                                    <MenuItem
                                      onClick={() => {
                                        if (editor) void editor.archivePages([row.id]);
                                      }}
                                    >
                                      {gt("Archive")}
                                    </MenuItem>
                                    <MenuItem
                                      variant="destructive"
                                      onClick={() => {
                                        if (editor) void editor.trashPages([row.id]);
                                      }}
                                    >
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
                              style={{ marginInlineStart: `${20 + row.depth * 16}px` }}
                              className="mr-3"
                            />
                          ) : null}
                        </div>
                      );
                    })
                  : null}
              </div>
            );
          })
        )}
      </GlideMenu>

      {/* Floating multi-select batch bar */}
      {selectedIds.length > 0 ? (
        <div
          role="toolbar"
          aria-label={gt("Selected notes actions")}
          data-testid="silan-notes-batch-bar"
          className="absolute right-2.5 bottom-2.5 left-2.5 z-20 flex h-10 items-center gap-3 rounded-xl bg-popover px-3 text-xs text-popover-foreground shadow-(--silan-float-shadow)"
        >
          <span className="font-medium tabular-nums">
            {gt("{count} selected", {
              count: selectedIds.length,
              $context: "silan notes batch selected count",
            })}
          </span>
          <span className="flex-1" />
          <Menu>
            <MenuTrigger render={<InlineButton tone="default" disabled={!canWrite} />}>
              {gt("Move to…")}
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem onClick={() => moveNotesToCategory(selectedIds, null)}>
                {defaultCategoryLabel}
              </MenuItem>
              {categoryNames.map((cat) => (
                <MenuItem key={cat} onClick={() => moveNotesToCategory(selectedIds, cat)}>
                  {cat}
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu>
          <InlineButton
            tone="muted"
            disabled={!canWrite}
            onClick={() => {
              const ids = selectedIds;
              setSelectedIds([]);
              if (editor) void editor.archivePages(ids);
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
              if (editor) void editor.trashPages(ids);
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
