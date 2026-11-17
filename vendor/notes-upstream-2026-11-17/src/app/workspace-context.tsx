import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { createId } from "../core/ids";
import { BLOCK_ORDER_STEP, linesFor, orderedBlocks, pageLine, pageName, relinkContent } from "../core/block-tree";
import { emptyWorkspace } from "../core/workspace-state";
import { restoredPage, versionWrites } from "../core/versions";
import type {
  BlockMutation,
  BlockTree,
  CollaboratorPresence,
  DatabaseConfig,
  NotePage,
  PageVersion,
  SpaceMember,
  SpaceRoster,
  SpaceSummary,
  WorkspacePreferences,
  WorkspaceState,
} from "../core/types";
import { canMovePage as canMovePageIn, canTrashPage as canTrashPageIn, descendantPageIds, spaceOfPage } from "../core/page-tree";
import { renamedTitle } from "../core/title";
import {
  WorkspaceHistory,
  historyInputFor,
  type HistoryFocus,
  type HistoryInput,
} from "../core/workspace-history";
import {
  HISTORY_REPLAY_EVENT,
  keepsNativeUndo,
  readHistoryCursor,
  restoreHistoryCursor,
  revealBlocks,
} from "../features/editor/history-cursor";
import { databaseRows, rowKey, rowOrderAfter } from "../features/database/database-model";
import { bodyPath, linkIntoParent, trashWrites } from "./page-rows";
import { reidentify } from "../features/editor/editor-commands";
import { selectionPoints } from "../features/editor/selection";
import type { OpenPublication } from "@terminus-ai/sdk";
import { createPlatformClient, type PlatformClient } from "../platform/client";
import { readerPlatform } from "../platform/reader";
import { SpaceRosters } from "../platform/rosters";
import { WorkspaceDocument, type SyncStatus, type WorkspaceMutation } from "../platform/workspace-document";
import { WorkspaceStateStore, WorkspaceStoreContext } from "./workspace-store";
import { useWindowCommands } from "./window-commands";
import { windowHost } from "./commands";
import { blockWrites, newPageWrites, pagePatchWrites, pageVersion, type Author, type PagePatch } from "../model/actions";

/** What changes rarely — the actions, the selection, the member's spaces
 *  and preferences — so a view reading it is not redrawn by every keystroke.
 *  The pages themselves are read through the workspace store
 *  (`useWorkspaceState`, `usePage`, `usePages`), the save state and who is
 *  here through `useActivity`. */
export interface WorkspaceContextValue {
  document: WorkspaceDocument | null;
  platform: PlatformClient | null;
  selectedPageId: string;
  loading: boolean;
  error: string | null;
  preferences: WorkspacePreferences;
  selectPage(pageId: string): void;
  /** Whether the page pane shows the graph instead of the selected page —
   *  opened there as a note opens there. Choosing a page, even the one that
   *  was open, or making one, puts the page back. */
  graphOpen: boolean;
  openGraph(): void;
  closeGraph(): void;
  createPage(parentId?: string | null, kind?: NotePage["kind"], options?: CreatePageOptions): string | null;
  /** Changes some of a page's fields — only those named, however long ago
   *  the caller read the page, so nothing written since is put back. */
  updatePage(pageId: string, patch: PagePatch): void;
  /** Copies a page and everything under it. The copy's row goes right after
   *  the original's in their parent — unless `block` is false, for a caller
   *  (the editor) that places the row itself. `sameTitle` keeps the name as it
   *  is, as a block copied in its page does. */
  duplicatePage(pageId: string, options?: { block?: boolean; sameTitle?: boolean }): string | null;
  /** Moves a page to another folder: every link to it stays where it is. */
  movePage(pageId: string, parentId: string | null): void;
  /** `record: false` keeps a change out of undo — for bookkeeping the
   *  writer did not do themselves, like moving a file into a shared space. */
  applyBlockMutations(pageId: string, mutations: BlockMutation[]): void;
  /** Writes a change already worked out as writes — the editor's, sent to
   *  the pages holding what it touched. `record: false` keeps it out of undo. */
  commitWrites(mutations: WorkspaceMutation[], record?: boolean): void;
  /** Keeps a checkpoint of the page in its history. False when the page is
   *  too large for one: nothing is kept. */
  checkpointPage(pageId: string, summary: string): boolean;
  /** To the trash. The page's block leaves its parent's body with it and is
   *  kept for a restore — or, when the editor is deleting that block itself,
   *  it passes the block to be kept. */
  archivePage(pageId: string): void;
  /** Out of the trash, its row back where it was — and open, unless
   *  `select` is false (an agent's restore leaves the window where it is). */
  restorePage(pageId: string, options?: { select?: boolean }): void;
  deletePage(pageId: string): Promise<void>;
  restoreVersion(pageId: string, version: PageVersion): void;
  /** The space a shared page lives in — its own, or its shared parent's —
   *  created (and the page tree carried into it) the first time. */
  ensureShareSpace(pageId: string): Promise<string>;
  /** Brings a shared page tree back to this member's own pages, and removes
   *  everyone else from its space. The owner's to do. */
  stopSharing(pageId: string): Promise<void>;
  /** Leaves the space a page was shared through; its pages go with it. */
  leaveShare(pageId: string): Promise<void>;
  /** The spaces this member belongs to, by id: their role in each and what
   *  it lets them do. Kept current by Terminus's live membership feed. */
  spaces: Record<string, SpaceSummary>;
  /** Who is in each space and who has been asked in, by space — each kept
   *  current by its own live roster. */
  rosters: Record<string, SpaceRoster>;
  /** The space a page lives in, if it is shared — itself or through a parent. */
  spaceOf(pageId: string): string | undefined;
  /** False for a page in a space where this member can only view. */
  canEdit(pageId: string): boolean;
  /** Whether a page may move under a target (null: the top level; left out:
   *  anywhere) — the one rule behind dragging a page in the list and "Move
   *  to". */
  canMovePage(pageId: string, targetId?: string | null): boolean;
  /** Whether this member may move a page to the trash (`canTrashPage`). */
  canTrashPage(pageId: string): boolean;
  isFavorite(pageId: string): boolean;
  toggleFavorite(pageId: string): void;
  setPreference<K extends keyof WorkspacePreferences>(key: K, value: WorkspacePreferences[K]): void;
  /** ⌘Z and ⌘⇧Z: take back, or put back, this window's last change, and put
   *  the caret where it was. False when there is nothing to take back. */
  undo(): boolean;
  redo(): boolean;
  canUndo(): boolean;
  canRedo(): boolean;
  /** Ends the step in progress, so the editor's next write is a step of its
   *  own; `focus` is where that step leaves the caret. */
  checkpointHistory(focus?: HistoryFocus | null): void;
  /** Corrects what the history could not see for itself about the write just
   *  made: where the caret was before it, or that it was typing. */
  /** Marks the change being made as typing, so a run of it folds into one step. */
  annotateHistory(input: HistoryInput): void;
}

/** The fields of a page a caller may change directly; its body is the
 *  editor's, written block by block. */
export type { PagePatch } from "../model/actions";

export interface CreatePageOptions {
  /** Open the page once it exists. On by default: creating a page is usually
   *  the start of writing in it. An inline database is the exception — it is
   *  made to be drawn where you already are, not to take you somewhere else. */
  select?: boolean;
  /** A database's starting shape, in place of the blank one-table default. */
  database?: DatabaseConfig;
  /** Leave the page's block at the end of its parent's body, as Notion does
   *  for a page made from the sidebar. The editor, which leaves its own block
   *  where the caret is, does not ask. */
  block?: boolean;
  /** Its name from the start — a page made from a mention is named by what
   *  was typed after the `@`. */
  title?: string;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

/** What this window is doing now: where its writes are — stored, on their
 *  way, or refused — and who else is on the page. Apart from the rest, as it
 *  changes with every save. */
interface ActivityValue {
  saveStatus: SyncStatus;
  presence: CollaboratorPresence[];
}
const ActivityContext = createContext<ActivityValue>({ saveStatus: "saved", presence: [] });

/** How often a window says where its caret is, at most: ten times a second,
 *  so a caret drawn elsewhere follows typing without a message a key. */
const SELECTION_MS = 100;

/* Presses that end a step of history, beside the key presses and typing the
   provider listens to on its own. */
const PRESS_EVENTS = ["pointerdown", "paste", "cut", "drop", "dragstart"] as const;

/** A copied page's body: every paragraph under a fresh id — so the copy and
 *  the original can be drawn side by side, a block beside its copy — and its
 *  links to the pages copied with it pointing at their copies. */
function remapPageBlocks(tree: BlockTree, copies: ReadonlyMap<string, string>): BlockTree {
  const fresh = reidentify(tree, () => createId("block"));
  return {
    by_id: Object.fromEntries(Object.values(fresh.by_id).map((block) => [block.id, { ...block, content: relinkContent(block.content, copies) }])),
  };
}

/** The page a window opens on: the member's first page not in the trash —
 *  or, for someone whose pages are all shared with them, the first of those —
 *  leaving out `except`. */
/** Who this window writes as. */
const authorOf = (platform: PlatformClient): Author => ({ id: platform.bootstrap.user.id, name: platform.bootstrap.user.displayName });

function firstOpenPage(state: WorkspaceState, except?: string): string {
  const open = (page: NotePage | undefined) => Boolean(page && page.id !== except && !page.archived);
  return state.roots.find((id) => open(state.pages[id]))
    ?? Object.values(state.pages).find((page) => open(page) && !page.parent_id)?.id
    ?? "";
}

/** The member's workspace — or, given a publication (`published`), the
 *  published page's alone, for whoever holds its link (spec/notes-publish):
 *  its records live through the publication, edited where it lets its
 *  visitor edit, with nothing else of a workspace — no spaces, no presence,
 *  no page history, no window commands. */
export function WorkspaceProvider({ children, published = null }: { children: ReactNode; published?: OpenPublication | null }) {
  const [state, setState] = useState<WorkspaceState>(() => emptyWorkspace());
  /* The views read the workspace from here, each the part it draws; this
     provider keeps its own copy only for the few things it decides itself. */
  const [store] = useState(() => new WorkspaceStateStore());
  const [document, setDocument] = useState<WorkspaceDocument | null>(null);
  const [platform, setPlatform] = useState<PlatformClient | null>(null);
  const [selectedPageId, setSelectedPageId] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<SyncStatus>("saved");
  const [presence, setPresence] = useState<CollaboratorPresence[]>([]);
  /* One history per window, as in Notion's: it holds only what this window
     did, and it lasts as long as the window does. */
  const [history] = useState(() => new WorkspaceHistory());
  const selectedRef = useRef(selectedPageId);
  // A page inside a shared page is as shared as its parent: its presence
  // lives in the same space.
  const presenceSpaceId = spaceOfPage(state.pages, selectedPageId);
  const [spaces, setSpaces] = useState<Record<string, SpaceSummary>>({});
  const [rosters, setRosters] = useState<Record<string, SpaceRoster>>({});

  useEffect(() => {
    let active = true;
    let opened: WorkspaceDocument | null = null;
    let unsubscribe = () => {};
    void (published ? readerPlatform(published) : createPlatformClient())
      .then(async (client) => {
        const next = await (published ? WorkspaceDocument.openPublication(client, published) : WorkspaceDocument.open(client));
        if (!active) {
          await next.close();
          return;
        }
        opened = next;
        setPlatform(client);
        setDocument(next);
        setState(next.state);
        const stopSync = next.onSyncStatus(setSaveStatus);
        // Hidden or closing, the window saves at once rather than after the
        // usual pause; a tab closed with writes still unsaved asks first.
        const saveNow = () => {
          if (next.unsaved) void next.flush().catch(() => undefined);
        };
        const onVisibility = () => {
          if (globalThis.document.visibilityState === "hidden") saveNow();
        };
        const onBeforeUnload = (event: BeforeUnloadEvent) => {
          if (!next.unsaved) return;
          saveNow();
          event.preventDefault();
        };
        window.addEventListener("pagehide", saveNow);
        window.addEventListener("beforeunload", onBeforeUnload);
        globalThis.document.addEventListener("visibilitychange", onVisibility);
        // The member's first page — or, for someone whose pages are all
        // shared with them, the first of those; a publication's one page.
        // The page the address names comes first, so a row's link never opens
        // its database on the way (App reads the address again as pages arrive).
        const named = new URLSearchParams(window.location.search).get("page");
        setSelectedPageId(published
          ? Object.values(next.state.pages).find((page) => !page.parent_id)?.id ?? ""
          : named && /^(page|database)_[0-9a-f]+$/u.test(named) ? named : firstOpenPage(next.state));
        // The views read it now — after the first page is chosen, so a link
        // to a page in the address, read as the pages arrive, is chosen last.
        store.set(next.state);
        const stopChanges = next.onChange((nextState) => {
          // Deliberately NOT a transition. An editor keystroke that inserts or
          // splits a block has to be on screen before the next keystroke
          // arrives, or the character lands in the block that is about to be
          // replaced.
          store.set(nextState);
          setState(nextState);
        });
        unsubscribe = () => {
          stopChanges();
          stopSync();
          window.removeEventListener("pagehide", saveNow);
          window.removeEventListener("beforeunload", onBeforeUnload);
          globalThis.document.removeEventListener("visibilitychange", onVisibility);
        };
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Notes could not open"))
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      if (opened) {
        unsubscribe();
        void opened.close().finally(() => opened?.platform.close());
      }
    };
  }, [published, store]);

  useEffect(() => {
    if (!platform || !selectedPageId || published) {
      setPresence([]);
      return;
    }
    const spaceId = presenceSpaceId;
    let active = true;
    let unsubscribe: (() => void) | undefined;
    /* The page, and where the caret is in its text and what is selected
       there, which the others on the page are drawn (RemoteCarets): said as
       it changes, at most every SELECTION_MS. Presence is best-effort: the
       space can be left between two looks. */
    let selection = spaceId ? selectionPoints() : null;
    let said = "";
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastSaid = 0;
    const say = () => {
      timer = null;
      lastSaid = Date.now();
      const state = selection ? { pageId: selectedPageId, status: "editing" as const, selection } : { pageId: selectedPageId, status: "viewing" as const };
      const text = JSON.stringify(state);
      if (text === said) return;
      said = text;
      void platform.presence.set(state, spaceId).catch(() => undefined);
    };
    const moved = () => {
      selection = selectionPoints();
      if (!timer) timer = setTimeout(say, Math.max(0, lastSaid + SELECTION_MS - Date.now()));
    };
    say();
    if (spaceId) window.document.addEventListener("selectionchange", moved);
    void platform.presence.watch((next) => {
      if (active) setPresence(next);
    }, spaceId).then((stop) => {
      if (active) unsubscribe = stop;
      else stop();
    }).catch(() => {
      if (active) setPresence([]);
    });
    return () => {
      active = false;
      window.document.removeEventListener("selectionchange", moved);
      if (timer) clearTimeout(timer);
      unsubscribe?.();
      void platform.presence.set(null, spaceId).catch(() => undefined);
    };
  }, [platform, presenceSpaceId, published, selectedPageId]);

  /* The graph in the page pane is open FOR the page that was selected when
     it opened: selecting any page (the same one too) closes it, and so does
     anything else that moves the selection, like a page just made. */
  const [graphFor, setGraphFor] = useState<string | null>(null);
  const graphOpen = graphFor !== null && graphFor === selectedPageId;

  const selectPage = useCallback((pageId: string) => {
    setSelectedPageId(pageId);
    setGraphFor(null);
  }, []);

  const openGraph = useCallback(() => setGraphFor(selectedRef.current), []);
  const closeGraph = useCallback(() => setGraphFor(null), []);

  /* The open page is read while it is open: a row, which the workspace
     holds only while its database is open, opened by its link. */
  const [selectedRead, setSelectedRead] = useState<string | null>(null);
  useEffect(() => {
    if (!document || !selectedPageId) return undefined;
    const reading = document.openPage(selectedPageId);
    let current = true;
    void reading.ready.then(() => {
      if (current) setSelectedRead(selectedPageId);
    });
    return () => {
      current = false;
      reading.release();
    };
  }, [document, selectedPageId]);

  /* The open page leaving the workspace — its space left, the member removed
     from it, someone else deleting it — gives way to the member's first page,
     before the empty pane is ever drawn; one still being read waits for it.
     (Deleting it for good here clears the selection instead: "No page
     open".) */
  useLayoutEffect(() => {
    if (!selectedPageId || state.pages[selectedPageId] || selectedRead !== selectedPageId) return;
    const openable = (id: string) => Boolean(state.pages[id] && !state.pages[id].archived);
    setSelectedPageId(
      state.roots.find(openable)
        ?? Object.values(state.pages).find((page) => !page.archived && !page.parent_id)?.id
        ?? "",
    );
  }, [selectedPageId, selectedRead, state.pages, state.roots]);

  useLayoutEffect(() => {
    selectedRef.current = selectedPageId;
  }, [selectedPageId]);

  /* Every write goes through here and into the history — except page-history
     checkpoints, the person's preferences and a permanent delete, which are
     not steps. (Nothing an older step would bring back survives a permanent
     delete: a replay only rewrites a path still holding what the step left.) */
  const commit = useCallback((mutations: WorkspaceMutation[], record = true) => {
    if (!document || !mutations.length) return;
    const before = document.state;
    document.transact(mutations);
    if (record) history.record(before, document.state, mutations);
  }, [document, history]);

  /* Leaving a page checkpoints it. Without this, page history only ever holds
     renames, and the panel has nothing worth restoring. `checkpointPage`
     discards a snapshot identical to the last one, so simply walking the tree
     records nothing. */
  const previousPageId = useRef("");

  /** Writes into a page's body what `write` makes of it: now, or once a body
   *  not yet read is. */
  const afterBody = useCallback((pageId: string, write: () => WorkspaceMutation[]) => {
    if (!document) return;
    if (!document.state.pages[pageId]?.body_unread) {
      commit(write());
      return;
    }
    const reading = document.openBody(pageId);
    void reading.ready.then(() => commit(write())).finally(() => reading.release());
  }, [commit, document]);

  const createPage = useCallback((
    parentId: string | null = null,
    kind: NotePage["kind"] = "document",
    options: CreatePageOptions = {},
  ) => {
    // A publication's visitor makes no pages: it covers its one page alone.
    if (!document || !platform || published) return null;
    const page = { kind, parentId, title: options.title, database: options.database };
    // Its line goes last in its parent's body, once that body is read.
    const unread = Boolean(options.block && parentId && document.state.pages[parentId]?.body_unread);
    const { id, mutations } = newPageWrites(document.state, { ...page, block: options.block && !unread }, authorOf(platform));
    commit(mutations);
    if (unread) afterBody(parentId!, () => linkIntoParent(document.state.pages[parentId!], pageLine(createId("block"), id)));
    if (options.select !== false) setSelectedPageId(id);
    return id;
  }, [afterBody, commit, document, platform, published]);

  const updatePage = useCallback((pageId: string, patch: PagePatch) => {
    if (!document || !platform) return;
    commit(pagePatchWrites(document.state, pageId, patch, authorOf(platform)));
  }, [commit, document, platform]);

  const duplicatePage = useCallback((pageId: string, options: { block?: boolean; sameTitle?: boolean } = {}) => {
    if (!document || !platform || published) return null;
    const source = document.state.pages[pageId];
    if (!source) return null;
    const now = new Date().toISOString();
    const author = platform.bootstrap.user.displayName;
    const idByOriginal = new Map<string, string>([[pageId, createId(source.kind === "database" ? "database" : "page")]]);
    for (const id of descendantPageIds(document.state.pages, pageId)) idByOriginal.set(id, createId(document.state.pages[id]?.kind === "database" ? "database" : "page"));

    /* The pages copied: those under it that are here now, at once; and once
       the rows of the databases under it are read (`loadSubtree`), the rest
       — a database's rows, the pages under them. */
    const unread = new Set<string>();
    const copies = (originals: readonly string[]): WorkspaceMutation[] => originals.flatMap((originalId): WorkspaceMutation[] => {
      const copyId = idByOriginal.get(originalId)!;
      const original = document.state.pages[originalId];
      if (!original) return [];
      if (original.body_unread) unread.add(originalId);
      const title = originalId === pageId && !options.sameTitle ? `${pageName(original)} (copy)` : original.title;
      const copy: NotePage = {
        ...structuredClone(original),
        block_tree: remapPageBlocks(structuredClone(original.block_tree), idByOriginal),
        id: copyId,
        // The copy's name keeps the original's links.
        ...renamedTitle(original, title),
        parent_id: original.parent_id && idByOriginal.has(original.parent_id)
          ? idByOriginal.get(original.parent_id)!
          : original.parent_id,
        created_at: now,
        updated_at: now,
        created_by: author,
        updated_by: author,
      };
      delete copy.share_space_id;
      // A row copied with its database keeps its place among the rows; the
      // row copied by itself goes right after the original.
      const database = original.parent_id ? document.state.pages[original.parent_id] : undefined;
      if (database?.kind === "database") {
        copy.row_order = originalId === pageId
          ? rowOrderAfter(databaseRows(document.state.pages, database.id), pageId, Date.now())
          : rowKey(original);
      }
      return [{ type: "set", path: ["pages", copyId], value: copy }];
    });
    const mutations = copies([...idByOriginal.keys()]);
    void document.loadSubtree(pageId).then((release) => {
      const rest = descendantPageIds(document.state.pages, pageId).filter((id) => !idByOriginal.has(id));
      for (const id of rest) idByOriginal.set(id, createId(document.state.pages[id]?.kind === "database" ? "database" : "page"));
      const more = copies(rest);
      // The paragraphs of the pages copied before they were read.
      for (const originalId of unread) {
        const original = document.state.pages[originalId];
        if (!original || original.body_unread) continue;
        const copyId = idByOriginal.get(originalId)!;
        more.push(
          { type: "set", path: ["pages", copyId, "block_tree"], value: remapPageBlocks(structuredClone(original.block_tree), idByOriginal) },
          { type: "delete", path: ["pages", copyId, "body_unread"] },
        );
      }
      if (more.length) commit(more, false);
      release();
    });

    const rootCopyId = idByOriginal.get(pageId)!;
    // The copy's line goes right after the original's, in their parent.
    const line = (): WorkspaceMutation[] => {
      const holder = source.parent_id ? document.state.pages[source.parent_id] : undefined;
      const home = holder?.kind === "document" ? linesFor(holder.block_tree, pageId)[0] : undefined;
      if (!holder || !home) return [];
      const siblings = orderedBlocks(holder.block_tree, home.parent_id);
      const next = siblings[siblings.findIndex((block) => block.id === home.id) + 1];
      const blockId = createId("block");
      return [{
        type: "set",
        path: bodyPath(holder.id, blockId),
        value: { ...home, id: blockId, content: relinkContent(home.content, new Map([[pageId, rootCopyId]])), order: next ? (home.order + next.order) / 2 : home.order + BLOCK_ORDER_STEP },
      }];
    };
    if (!source.parent_id) {
      const roots = [...document.state.roots];
      roots.splice(roots.indexOf(pageId) + 1, 0, rootCopyId);
      mutations.push({ type: "set", path: ["roots"], value: roots });
    }
    commit(mutations);
    if (options.block !== false && source.parent_id) afterBody(source.parent_id, line);
    return rootCopyId;
  }, [afterBody, commit, document, platform, published]);

  /** Re-parents a page. Refuses to drop a page inside its own subtree, which is
   *  the only move that could orphan a branch. */
  const movePage = useCallback((pageId: string, parentId: string | null, read = false) => {
    if (!document) return;
    const page = document.state.pages[pageId];
    if (!page || page.parent_id === parentId || pageId === parentId) return;
    if (parentId && descendantPageIds(document.state.pages, pageId).includes(parentId)) return;
    /* Into a shared tree or out of one, the page goes whole to where it now
       lives, rows and all: they are read first. Into a database or out of
       one, its paragraphs, which name the database a row is in. */
    const nextParent = parentId ? document.state.pages[parentId] : null;
    if (!read && spaceOfPage(document.state.pages, pageId) !== (parentId ? spaceOfPage(document.state.pages, parentId) : undefined)) {
      void document.loadSubtree(pageId).then((release) => {
        movePage(pageId, parentId, true);
        release();
      });
      return;
    }
    const row = (parent: NotePage | null | undefined) => parent?.kind === "database";
    if (!read && page.body_unread && row(page.parent_id ? document.state.pages[page.parent_id] : null) !== row(nextParent)) {
      const reading = document.openBody(pageId);
      void reading.ready.then(() => movePage(pageId, parentId, true)).finally(() => reading.release());
      return;
    }
    const mutations: WorkspaceMutation[] = [
      { type: "set", path: ["pages", pageId, "parent_id"], value: parentId },
    ];
    const roots = document.state.roots.filter((id) => id !== pageId);
    mutations.push({ type: "set", path: ["roots"], value: parentId ? roots : [...roots, pageId] });
    // Into a database, it is the newest of its rows.
    if (nextParent?.kind === "database") mutations.push({ type: "set", path: ["pages", pageId, "row_order"], value: Date.now() });
    commit(mutations);
  }, [commit, document]);

  const applyBlockMutations = useCallback((pageId: string, mutations: BlockMutation[]) => {
    if (!document || !platform || !mutations.length) return;
    commit(blockWrites(pageId, mutations, authorOf(platform)));
  }, [commit, document, platform]);

  const checkpointPage = useCallback((pageId: string, summary: string) => {
    // A publication's visitor writes no page history: its person's does.
    if (!document || !platform || published) return true;
    const page = document.state.pages[pageId];
    if (!page) return true;
    // A page this member may only read keeps the history its editors write:
    // a viewer's checkpoint would be turned away by the space.
    const spaceId = spaceOfPage(document.state.pages, pageId);
    if (spaceId && (!spaces[spaceId] || spaces[spaceId].role === "viewer")) return true;
    const writes = versionWrites(pageId, document.state.versions[pageId], pageVersion(page, authorOf(platform), summary));
    if (!writes) return false;
    commit(writes);
    return true;
  }, [commit, document, platform, published, spaces]);

  useEffect(() => {
    const leaving = previousPageId.current;
    previousPageId.current = selectedPageId;
    if (leaving && leaving !== selectedPageId) checkpointPage(leaving, "Edited page");
  }, [checkpointPage, selectedPageId]);

  const archivePage = useCallback((pageId: string) => {
    if (!document) return;
    const page = document.state.pages[pageId];
    if (!page) return;
    // Links to it stay where they are, and read as in the trash.
    commit(trashWrites(pageId));
    setSelectedPageId((current) => {
      if (current !== pageId) return current;
      return page.parent_id ?? firstOpenPage(document.state, pageId);
    });
  }, [commit, document]);

  const restorePage = useCallback((pageId: string, options: { select?: boolean } = {}) => {
    if (!document) return;
    const page = document.state.pages[pageId];
    if (!page) return;
    const mutations: WorkspaceMutation[] = [
      { type: "delete", path: ["pages", pageId, "archived"] },
      { type: "delete", path: ["pages", pageId, "archived_at"] },
    ];
    const parent = page.parent_id ? document.state.pages[page.parent_id] : undefined;
    // A restored page whose parent is gone comes back at the top level.
    if (page.parent_id && !parent) {
      mutations.push(
        { type: "set", path: ["pages", pageId, "parent_id"], value: null },
        { type: "set", path: ["roots"], value: [...document.state.roots.filter((id) => id !== pageId), pageId] },
      );
    }
    commit(mutations);
    if (options.select !== false) setSelectedPageId(pageId);
  }, [commit, document]);

  /** Permanent removal from the trash: the page, its whole subtree, and any
   *  root reference to them. */
  const deletePage = useCallback(async (pageId: string) => {
    if (!document) return;
    if (!document.state.pages[pageId]) return;
    // Every page under it goes too, a database's rows among them: read first.
    const release = await document.loadSubtree(pageId);
    release();
    if (!document.state.pages[pageId]) return;
    const ids = [pageId, ...descendantPageIds(document.state.pages, pageId)];
    const removed = new Set(ids);
    const mutations: WorkspaceMutation[] = ids.flatMap((id) => [
      { type: "delete" as const, path: ["pages", id] },
      { type: "delete" as const, path: ["versions", id] },
    ]);
    mutations.push({
      type: "set",
      path: ["roots"],
      value: document.state.roots.filter((id) => !removed.has(id)),
    });
    // Deleting for good is not a step: it cannot be undone.
    commit(mutations, false);
    setSelectedPageId((current) => (removed.has(current) ? "" : current));
  }, [commit, document]);

  const restoreVersion = useCallback((pageId: string, version: PageVersion) => {
    if (!document || !platform) return;
    const current = document.state.pages[pageId];
    const restored: NotePage = {
      ...(current ? restoredPage(version.snapshot, current) : structuredClone(version.snapshot)),
      updated_at: new Date().toISOString(),
      updated_by: platform.bootstrap.user.displayName,
    };
    commit([{ type: "set", path: ["pages", pageId], value: restored }]);
    const writes = versionWrites(
      pageId,
      document.state.versions[pageId],
      pageVersion(restored, authorOf(platform), `Restored from ${new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(version.created_at))}`, true),
    );
    if (writes) commit(writes);
  }, [commit, document, platform]);

  /* The spaces this member belongs to, kept current by Terminus's live
     membership feed — a page shared with them appears, a space they were
     removed from (or left) goes — and each space's roster by a feed of its
     own, read again only when that space says someone joined, left, was
     moved or was invited. The SDK catches up after a gap in the stream, so
     nothing is read again for a window coming back into focus. */
  useEffect(() => {
    if (!platform || !document || published) return;
    let active = true;
    let stop: (() => void) | null = null;
    const book = new SpaceRosters(platform.spaces.watchRoster, (next) => {
      if (active) setRosters(next);
    });
    const apply = (list: SpaceSummary[]) => {
      if (!active) return;
      setSpaces(Object.fromEntries(list.map((space) => [space.spaceId, space])));
      book.follow(list.map((space) => space.spaceId));
      // The spaces read, and — moved to Can view — the ones written to no more.
      void document.refreshSpaces(list);
    };
    void platform.spaces.watchInstallations(apply)
      .then((unsubscribe) => {
        if (active) stop = unsubscribe;
        else unsubscribe();
      })
      .catch(() => undefined);
    return () => {
      active = false;
      stop?.();
      book.close();
    };
  }, [document, platform, published]);

  const ensureShareSpace = useCallback(async (pageId: string) => {
    if (!document || !platform) throw new Error("Notes is still opening");
    const page = document.state.pages[pageId];
    if (!page) throw new Error("Page no longer exists");
    // Inside a shared tree, a page is shared through its root's space: one
    // page lives in one space.
    const inherited = spaceOfPage(document.state.pages, pageId);
    if (inherited) return inherited;
    const created = await platform.spaces.create(`Notes · ${pageName(page)}`);
    await document.sharePageTree(pageId, created.spaceId);
    // Nothing is read again: the platform tells a space's maker it opened,
    // in every window, so the live list — and the space's roster — follow.
    return created.spaceId;
  }, [document, platform]);

  const stopSharing = useCallback(async (pageId: string) => {
    if (!document || !platform) return;
    const spaceId = document.state.pages[pageId]?.share_space_id;
    if (!spaceId) return;
    const members = await platform.spaces.members(spaceId).catch(() => [] as SpaceMember[]);
    await document.stopSharing(pageId);
    /* Everyone else is removed, and the space is kept with only its owner in
       it — not deleted. The space owns the page's pictures and files
       (`page_files`), which the page, and the page history, still show; they
       are copied home only as each page is opened again (`useMedia`). Deleting
       the space would take them with it. */
    await Promise.all(members
      .filter((member) => member.id !== platform.bootstrap.user.id && member.role !== "owner")
      .map((member) => platform.spaces.removeMember(spaceId, member.id).catch(() => undefined)));
  }, [document, platform]);

  const leaveShare = useCallback(async (pageId: string) => {
    if (!document || !platform) return;
    const spaceId = spaceOfPage(document.state.pages, pageId);
    if (!spaceId) return;
    await platform.spaces.leave(spaceId);
    // Its pages go with it; the open one gives way to the member's first page.
    document.removeSpace(spaceId);
  }, [document, platform]);

  /* Asked of the workspace as it is at the moment of asking, so the answers
     keep one identity from one keystroke to the next. */
  const spaceOf = useCallback((pageId: string) => spaceOfPage(store.getState().pages, pageId), [store]);

  const canEdit = useCallback((pageId: string) => {
    if (published) return published.access === "write";
    const spaceId = spaceOfPage(store.getState().pages, pageId);
    return !spaceId || spaces[spaceId]?.role !== "viewer";
  }, [published, spaces, store]);

  const canMovePage = useCallback(
    (pageId: string, targetId?: string | null) => canMovePageIn(store.getState().pages, spaces, pageId, targetId),
    [spaces, store],
  );

  const canTrashPage = useCallback(
    (pageId: string) => canTrashPageIn(store.getState().pages, spaces, pageId),
    [spaces, store],
  );

  const setPreference = useCallback(<K extends keyof WorkspacePreferences>(key: K, value: WorkspacePreferences[K]) => {
    if (!document) return;
    commit([{ type: "set", path: ["preferences", key], value }]);
  }, [commit, document]);

  const isFavorite = useCallback((pageId: string) => state.preferences.favorites.includes(pageId), [state.preferences.favorites]);

  const toggleFavorite = useCallback((pageId: string) => {
    const current = document?.state.preferences.favorites ?? [];
    setPreference("favorites", current.includes(pageId) ? current.filter((id) => id !== pageId) : [...current, pageId]);
  }, [document, setPreference]);

  /* Undo and redo write to the document directly, since a replay is not a
     new step. It happens on the page the change was made on, and the caret
     goes back to where it was — or, for a change made from a menu or a
     handle, the change is brought into view. */
  const replayHistory = useCallback((direction: "undo" | "redo"): boolean => {
    if (!document || !platform) return false;
    history.boundary(readHistoryCursor(selectedRef.current));
    const replay = direction === "undo" ? history.undo(document.state) : history.redo(document.state);
    if (!replay) return false;
    const now = new Date().toISOString();
    const stamps: WorkspaceMutation[] = replay.pageIds.flatMap((pageId) => [
      { type: "set" as const, path: ["pages", pageId, "updated_at"], value: now },
      { type: "set" as const, path: ["pages", pageId, "updated_by"], value: platform.bootstrap.user.displayName },
    ]);
    // A block keeps its own text while it holds the caret (see InlineEditor),
    // so it lets go first and is redrawn from what the replay wrote.
    const active = globalThis.document.activeElement;
    if (active instanceof HTMLElement && active.closest(".block__editable")) active.blur();
    flushSync(() => {
      document.transact([...replay.mutations, ...stamps]);
      const { pages, roots } = document.state;
      const openable = (id: string) => Boolean(pages[id] && !pages[id].archived);
      const view = replay.cursor?.view;
      // Undone on another page, the change is shown there.
      if (view && openable(view)) {
        setSelectedPageId(view);
      } else if (!openable(selectedRef.current)) {
        setSelectedPageId(roots.find(openable) ?? "");
      }
    });
    window.dispatchEvent(new Event(HISTORY_REPLAY_EVENT));
    if (!restoreHistoryCursor(replay.cursor)) revealBlocks(replay.blockIds);
    return true;
  }, [document, history, platform]);

  /* The edges of a step. Anything the person does — a key, a press, a paste,
     a drop — ends the step in progress and starts the next from where the
     caret is now. ⌘Z, ⌘⇧Z (Ctrl+Y) and the browser's own Undo command are
     taken here, ahead of the browser's undo, which knows nothing of the
     document — except in a field whose text is not the document's yet. */
  useEffect(() => {
    const cursor = () => readHistoryCursor(selectedRef.current);
    const onKeyDown = (event: KeyboardEvent) => {
      history.boundary(cursor());
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (event.altKey || !(event.metaKey || event.ctrlKey)) return;
      const key = event.key.toLowerCase();
      const direction = key === "z"
        ? (event.shiftKey ? "redo" : "undo")
        : key === "y" && event.ctrlKey && !event.metaKey && !event.shiftKey ? "redo" : null;
      if (!direction || keepsNativeUndo(globalThis.document.activeElement)) return;
      event.preventDefault();
      replayHistory(direction);
    };
    const onBeforeInput = (event: InputEvent) => {
      if (event.inputType === "historyUndo" || event.inputType === "historyRedo") {
        if (keepsNativeUndo(event.target instanceof Element ? event.target : null)) return;
        event.preventDefault();
        replayHistory(event.inputType === "historyUndo" ? "undo" : "redo");
        return;
      }
      history.boundary(cursor(), historyInputFor(event.inputType));
    };
    const onPress = () => history.boundary(cursor());
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("beforeinput", onBeforeInput, true);
    for (const type of PRESS_EVENTS) window.addEventListener(type, onPress, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("beforeinput", onBeforeInput, true);
      for (const type of PRESS_EVENTS) window.removeEventListener(type, onPress, true);
    };
  }, [history, replayHistory]);

  const undo = useCallback(() => replayHistory("undo"), [replayHistory]);
  const redo = useCallback(() => replayHistory("redo"), [replayHistory]);
  const canUndo = useCallback(() => history.canUndo(), [history]);
  const canRedo = useCallback(() => history.canRedo(), [history]);
  const checkpointHistory = useCallback((focus?: HistoryFocus | null) => {
    history.checkpoint(focus === undefined ? undefined : { view: selectedRef.current, focus });
  }, [history]);
  const annotateHistory = useCallback((input: HistoryInput) => history.annotate(input), [history]);

  const value = useMemo<WorkspaceContextValue>(() => ({
    document,
    platform,
    selectedPageId,
    loading,
    error,
    preferences: state.preferences,
    selectPage,
    graphOpen,
    openGraph,
    closeGraph,
    createPage,
    updatePage,
    duplicatePage,
    movePage,
    applyBlockMutations,
    commitWrites: commit,
    checkpointPage,
    archivePage,
    restorePage,
    deletePage,
    restoreVersion,
    ensureShareSpace,
    stopSharing,
    leaveShare,
    spaces,
    rosters,
    spaceOf,
    canEdit,
    canMovePage,
    canTrashPage,
    isFavorite,
    toggleFavorite,
    setPreference,
    undo,
    redo,
    canUndo,
    canRedo,
    checkpointHistory,
    annotateHistory,
  }), [
    document,
    platform,
    selectedPageId,
    loading,
    error,
    state.preferences,
    selectPage,
    graphOpen,
    openGraph,
    closeGraph,
    createPage,
    updatePage,
    duplicatePage,
    movePage,
    applyBlockMutations,
    commit,
    checkpointPage,
    archivePage,
    restorePage,
    deletePage,
    restoreVersion,
    ensureShareSpace,
    stopSharing,
    leaveShare,
    spaces,
    rosters,
    spaceOf,
    canEdit,
    canMovePage,
    canTrashPage,
    isFavorite,
    toggleFavorite,
    setPreference,
    undo,
    redo,
    canUndo,
    canRedo,
    checkpointHistory,
    annotateHistory,
  ]);

  const activity = useMemo<ActivityValue>(() => ({ saveStatus, presence }), [presence, saveStatus]);

  /* What this window does for people, offered to the agents the person lets
     use Notes (schema.ts's window operations): the Terminus desktop runs them
     here, in the window as it is when the call comes. */
  useWindowCommands(document && platform && !published ? windowHost(value, document, authorOf(platform), selectedPageId) : null);

  return (
    <WorkspaceStoreContext.Provider value={store}>
      <WorkspaceContext.Provider value={value}>
        <ActivityContext.Provider value={activity}>{children}</ActivityContext.Provider>
      </WorkspaceContext.Provider>
    </WorkspaceStoreContext.Provider>
  );
}

/** Where this window's writes are, and who else is on the page. */
export function useActivity(): ActivityValue {
  return useContext(ActivityContext);
}

export function useWorkspace(): WorkspaceContextValue {
  const context = useContext(WorkspaceContext);
  if (!context) throw new Error("useWorkspace must be used inside WorkspaceProvider");
  return context;
}
