// @effect-diagnostics globalDate:off -- Browser editor events use native dates and timers.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";

import { bodyPath, trashWrites } from "./page-rows.ts";
import { WorkspaceStoreContext, useWorkspaceState } from "./workspace-store.ts";
import {
  BLOCK_ORDER_STEP,
  linesFor,
  orderedBlocks,
  pageName,
  relinkContent,
} from "../core/block-tree.ts";
import { createId } from "../core/ids.ts";
import { canMovePage, canTrashPage, descendantPageIds } from "../core/page-tree.ts";
import { renamedTitle } from "../core/title.ts";
import type {
  BlockMutation,
  DatabaseConfig,
  NotePage,
  WorkspaceMutation,
  WorkspacePreferences,
} from "../core/types.ts";
import {
  historyInputFor,
  type HistoryFocus,
  type HistoryInput,
  type WorkspaceHistory,
} from "../core/workspace-history.ts";
import { imeComposing } from "../core/keyboard.ts";
import { reidentify } from "../features/editor/editor-commands.ts";
import {
  HISTORY_REPLAY_EVENT,
  keepsNativeUndo,
  readHistoryCursor,
  restoreHistoryCursor,
  revealBlocks,
} from "../features/editor/history-cursor.ts";
import { ReadingFoldsContext, type createReadingFolds } from "../features/editor/folds.ts";
import { blockWrites, newPageWrites, pagePatchWrites, type PagePatch } from "../model/actions.ts";
import { createPlatformClient, type NoteFileStore } from "../platform/client.ts";
import type { LocalPlane } from "../platform/plane.ts";
import { localPresence, localRosters, localSpaces } from "../platform/rosters.ts";
import { WorkspaceDocument } from "../platform/workspace-document.ts";

export interface WorkspaceEditor extends LocalPlane {
  readonly history: WorkspaceHistory;
  readonly setComposing?: (composing: boolean) => void;
  readonly canEdit: (pageId: string) => boolean;
  readonly commit: (writes: WorkspaceMutation[], record?: boolean) => void;
  readonly setPreference: <K extends keyof WorkspacePreferences>(
    key: K,
    value: WorkspacePreferences[K],
  ) => void;
}

export interface CreatePageOptions {
  block?: boolean | undefined;
  database?: DatabaseConfig | undefined;
  select?: boolean | undefined;
  title?: string | undefined;
}

function workspaceActions(
  editor: WorkspaceEditor,
  platform: ReturnType<typeof createPlatformClient>,
  document: WorkspaceDocument,
  selectPage: (id: string) => void,
  cursor: () => ReturnType<typeof readHistoryCursor>,
) {
  const author = { id: platform.bootstrap.user.id, name: platform.bootstrap.user.displayName };
  const commit = editor.commit;

  return {
    document,
    platform,
    selectPage,
    spaces: localSpaces,
    rosters: localRosters,
    spaceOf: (_id: string): string | undefined => undefined,
    canEdit: editor.canEdit,
    canMovePage: (pageId: string, targetId?: string | null) =>
      editor.canEdit(pageId) && canMovePage(document.state.pages, localSpaces, pageId, targetId),
    canTrashPage: (pageId: string) =>
      editor.canEdit(pageId) && canTrashPage(document.state.pages, localSpaces, pageId),
    createPage(
      parentId: string | null = null,
      kind: NotePage["kind"] = "document",
      options: CreatePageOptions = {},
    ) {
      if (parentId && !editor.canEdit(parentId)) return null;
      const { id, mutations } = newPageWrites(
        document.state,
        {
          kind,
          parentId,
          ...(options.title === undefined ? {} : { title: options.title }),
          ...(options.database === undefined ? {} : { database: options.database }),
          block: options.block ?? false,
        },
        author,
      );
      commit(mutations);
      if (options.select !== false) selectPage(id);
      return id;
    },
    duplicatePage(
      pageId: string,
      options: { block?: boolean | undefined; sameTitle?: boolean | undefined } = {},
    ) {
      const { pages } = document.state;
      const source = pages[pageId];
      const ids = [pageId, ...descendantPageIds(pages, pageId)];
      if (!source || ids.some((id) => pages[id]?.body_unread)) {
        for (const id of ids.filter((id) => pages[id]?.body_unread)) document.openBody(id);
        return null;
      }
      const copies = new Map(
        ids.map((id) => [id, createId(pages[id]?.kind === "database" ? "database" : "page")]),
      );
      const rootCopy = copies.get(pageId)!;
      const now = new Date().toISOString();
      const writes: WorkspaceMutation[] = ids.map((id) => {
        const original = pages[id]!;
        const copyId = copies.get(id)!;
        const tree = reidentify(original.block_tree, () => createId("block"));
        const title =
          id === pageId && !options.sameTitle ? `${pageName(original)} (copy)` : original.title;
        return {
          type: "set",
          path: ["pages", copyId],
          value: {
            ...original,
            ...renamedTitle(original, title),
            id: copyId,
            parent_id: original.parent_id
              ? (copies.get(original.parent_id) ?? original.parent_id)
              : null,
            created_at: now,
            updated_at: now,
            created_by: author.name,
            updated_by: author.name,
            block_tree: {
              by_id: Object.fromEntries(
                Object.values(tree.by_id).map((block) => [
                  block.id,
                  { ...block, content: relinkContent(block.content, copies) },
                ]),
              ),
            },
          },
        };
      });
      const parent = source.parent_id ? pages[source.parent_id] : undefined;
      const home =
        parent && options.block !== false ? linesFor(parent.block_tree, pageId)[0] : undefined;
      if (parent && home) {
        const siblings = orderedBlocks(parent.block_tree, home.parent_id);
        const next = siblings[siblings.findIndex((block) => block.id === home.id) + 1];
        const id = createId("block");
        writes.push({
          type: "set",
          path: bodyPath(parent.id, id),
          value: {
            ...home,
            id,
            content: relinkContent(home.content, copies),
            order: next ? (home.order + next.order) / 2 : home.order + BLOCK_ORDER_STEP,
          },
        });
      }
      commit(writes);
      return rootCopy;
    },
    movePage(pageId: string, parentId: string | null) {
      if (
        !editor.canEdit(pageId) ||
        !canMovePage(document.state.pages, localSpaces, pageId, parentId)
      )
        return;
      commit(pagePatchWrites(document.state, pageId, { parent_id: parentId }, author));
    },
    updatePage(pageId: string, patch: PagePatch) {
      if (editor.canEdit(pageId)) commit(pagePatchWrites(document.state, pageId, patch, author));
    },
    applyBlockMutations(pageId: string, mutations: BlockMutation[]) {
      if (editor.canEdit(pageId)) commit(blockWrites(pageId, mutations, author));
    },
    archivePage(pageId: string) {
      if (editor.canEdit(pageId)) commit(trashWrites(pageId));
    },
    commitWrites: commit,
    checkpointPage: (_pageId: string, _summary: string) => true,
    checkpointHistory(focus?: HistoryFocus | null) {
      editor.history.checkpoint(focus === undefined ? undefined : { view: cursor().view, focus });
    },
    annotateHistory: (input: HistoryInput) => editor.history.annotate(input),
    setPreference: editor.setPreference,
  };
}

const WorkspaceContext = createContext<
  | (ReturnType<typeof workspaceActions> & {
      preferences: WorkspacePreferences;
      undo: () => void;
      redo: () => void;
    })
  | null
>(null);

export type { PagePatch } from "../model/actions.ts";

const preferencesOf = (state: ReturnType<LocalPlane["getState"]>) => state.preferences;

function EditorScope({
  editor,
  memberId,
  files,
  pageId,
  selectPage,
  children,
}: {
  editor: WorkspaceEditor;
  memberId: string;
  /** Where uploads and file reads go; null leaves media read-only. */
  files?: NoteFileStore | null | undefined;
  pageId: string;
  selectPage: (id: string) => void;
  children: ReactNode;
}) {
  const preferences = useWorkspaceState(preferencesOf);
  const scope = useRef<HTMLDivElement>(null);
  const cursor = useCallback(() => readHistoryCursor(pageId), [pageId]);
  const actions = useMemo(
    () =>
      workspaceActions(
        editor,
        createPlatformClient(memberId, files ?? null),
        new WorkspaceDocument(editor),
        selectPage,
        cursor,
      ),
    [editor, memberId, files, selectPage, cursor],
  );
  const replay = useCallback(
    (direction: "undo" | "redo") => {
      const step = editor.history[direction](editor.getState());
      if (!step) return;
      flushSync(() => {
        editor.commit(step.mutations, false);
        if (step.cursor?.view && editor.getState().pages[step.cursor.view])
          selectPage(step.cursor.view);
      });
      window.dispatchEvent(new Event(HISTORY_REPLAY_EVENT));
      if (!restoreHistoryCursor(step.cursor)) revealBlocks(step.blockIds);
    },
    [editor, selectPage],
  );
  const value = useMemo(
    () => ({
      ...actions,
      preferences,
      undo: () => replay("undo"),
      redo: () => replay("redo"),
    }),
    [actions, preferences, replay],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Native beforeinput exposes the undo and composition input types.
  useEffect(() => {
    const root = scope.current;
    if (!root) return;
    const beforeInput = (event: InputEvent) => {
      if (event.inputType === "historyUndo" || event.inputType === "historyRedo") {
        if (keepsNativeUndo(document.activeElement)) return;
        event.preventDefault();
        replay(event.inputType === "historyUndo" ? "undo" : "redo");
      } else {
        editor.history.boundary(cursor(), historyInputFor(event.inputType));
      }
    };
    root.addEventListener("beforeinput", beforeInput, true);
    return () => root.removeEventListener("beforeinput", beforeInput, true);
  }, [editor, replay, cursor]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release a native composition when the editor view unmounts.
  useEffect(() => () => editor.setComposing?.(false), [editor]);

  return (
    <WorkspaceContext value={value}>
      <div
        ref={scope}
        className="notes-editor-scope"
        onKeyDownCapture={(event) => {
          if (imeComposing(event.nativeEvent)) return;
          editor.history.boundary(cursor());
          if (event.defaultPrevented || event.altKey || !(event.metaKey || event.ctrlKey)) return;
          const key = event.key.toLowerCase();
          if (key !== "z" && !(key === "y" && event.ctrlKey && !event.metaKey && !event.shiftKey))
            return;
          if (keepsNativeUndo(document.activeElement)) return;
          event.preventDefault();
          replay(key === "y" || event.shiftKey ? "redo" : "undo");
        }}
        onCompositionStartCapture={() => editor.setComposing?.(true)}
        onCompositionEndCapture={() => editor.setComposing?.(false)}
        onPointerDownCapture={() => editor.history.boundary(cursor())}
        onPasteCapture={() => editor.history.boundary(cursor())}
        onDropCapture={() => editor.history.boundary(cursor())}
      >
        {children}
      </div>
    </WorkspaceContext>
  );
}

export function WorkspaceProvider({
  editor,
  folds,
  ...props
}: Parameters<typeof EditorScope>[0] & { folds: ReturnType<typeof createReadingFolds> }) {
  return (
    <WorkspaceStoreContext value={editor}>
      <ReadingFoldsContext value={folds}>
        <EditorScope editor={editor} {...props} />
      </ReadingFoldsContext>
    </WorkspaceStoreContext>
  );
}

export function useWorkspace() {
  const context = useContext(WorkspaceContext);
  if (!context) throw new Error("Notes editor requires WorkspaceProvider");
  return context;
}

export function useActivity() {
  return localPresence;
}
