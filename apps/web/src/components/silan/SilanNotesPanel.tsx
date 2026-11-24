import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import { SilanObjectRef } from "@t3tools/contracts/silan/notes";
import { UiProvider } from "@t3tools/notes/app/ui-context";
import { WorkspaceProvider, useWorkspace } from "@t3tools/notes/app/workspace-context";
import { DocumentEditor } from "@t3tools/notes/editor/DocumentEditor";
import { createReadingFolds } from "@t3tools/notes/editor/folds";
import { LAND_EVENT, requestLanding } from "@t3tools/notes/editor/landing";
import { pageName } from "@t3tools/notes/core/block-tree";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { PlusIcon, RefreshCwIcon } from "lucide-react";
import { useContext, useEffect, useSyncExternalStore } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { useRightPanelStore } from "../../rightPanelStore";
import { SilanEmptyIllustration } from "../../silan/silanEmptyIllustration";
import { silan } from "../../state/silan";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { NotesSurface } from "./NotesSurface";
import { SilanPaper, SilanPaperCallout } from "./SilanPaper";
import { SilanWorkspacePanel } from "./SilanWorkspacePanel";

const validRef = Schema.is(SilanObjectRef);
const validId = Schema.is(SilanWorkObjectId);
const unloadGuards = new WeakSet<object>();

const foldsByEditor = new WeakMap<object, ReturnType<typeof createReadingFolds>>();

function loadReadingFolds(environmentId: EnvironmentId) {
  const key = (pageId: string) => `t3code:silan-note-folds:${environmentId}:${pageId}`;
  return createReadingFolds({
    read(pageId) {
      try {
        const stored: unknown = JSON.parse(localStorage.getItem(key(pageId)) ?? "[]");
        return Array.isArray(stored)
          ? stored.filter((id): id is string => typeof id === "string")
          : [];
      } catch {
        return [];
      }
    },
    write(pageId, ids) {
      try {
        if (ids.size) localStorage.setItem(key(pageId), JSON.stringify([...ids]));
        else localStorage.removeItem(key(pageId));
      } catch {
        // The view keeps its reading state when browser storage is unavailable.
      }
    },
  });
}

export default function SilanNotesPanel({
  environmentId,
  online,
  onClose,
}: {
  environmentId: EnvironmentId;
  online: boolean;
  /** Without it the notes fill the page instead of a closable side panel. */
  onClose?: () => void;
}) {
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const editor = silan.notes.editor(registry, environmentId);
  const canWrite = useAtomValue(silan.notes.mutate.permissionAtom(environmentId));
  const state = useSyncExternalStore(editor.subscribe, editor.getState, editor.getState);
  const snapshot = useSyncExternalStore(editor.subscribe, editor.getSnapshot, editor.getSnapshot);
  const panel = useRightPanelStore((store) => store.silanNotesByEnvironment[environmentId]);
  const updatePanel = useRightPanelStore((store) => store.updateSilanNotesPanel);
  const pages = Object.values(state.pages).filter((page) => !page.archived);
  const pageId = validId(panel?.pageId) ? panel.pageId : null;
  const page = pageId ? state.pages[pageId] : undefined;
  const reference = validRef(panel?.reference) ? panel.reference : null;
  const loadStatus = pageId ? editor.pageLoadStatus(pageId) : "idle";
  const choosePage = useStableCallback((id: string) => {
    if (validId(id)) updatePanel(environmentId, { pageId: id });
  });

  let folds = foldsByEditor.get(editor);
  if (!folds) {
    folds = loadReadingFolds(environmentId);
    foldsByEditor.set(editor, folds);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Warn before unloading an unconfirmed draft, including after the Notes panel closes.
  useEffect(() => {
    if (unloadGuards.has(editor)) return;
    unloadGuards.add(editor);
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    editor.subscribe(() => {
      if (editor.getSnapshot().status === "saved") window.removeEventListener("beforeunload", warn);
      else window.addEventListener("beforeunload", warn);
    });
  }, [editor]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Request the current list when a Notes connection becomes available.
  useEffect(() => {
    if (online) void editor.list();
  }, [editor, online]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Refresh the selected object on navigation, reconnect, and window focus.
  useEffect(() => {
    if (!pageId || !online) return;
    const refresh = () => {
      void editor.refresh(pageId);
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [editor, pageId, online]);

  const status = {
    saved: gt("All changes saved"),
    dirty: gt("Unsaved changes"),
    saving: gt("Saving changes…"),
    error: gt("Save failed. Your edits are still here."),
    conflict: gt("This note changed elsewhere. Your edits are still here."),
    invalid: gt("These changes could not be saved. Edit or undo changes and retry."),
  }[snapshot.status];

  const isSidePanel = Boolean(onClose);
  const hasBannerState =
    snapshot.status !== "saved" ||
    loadStatus === "error" ||
    Boolean(snapshot.listError) ||
    Boolean(snapshot.nextCursor);

  const body = (
    <WorkspaceProvider
      editor={editor}
      folds={folds}
      memberId={environmentId}
      pageId={pageId ?? ""}
      selectPage={choosePage}
    >
      <NotesPanelToolbar
        pageId={pageId}
        pages={pages.map((item) => ({
          id: item.id,
          label: pageName(item) || gt("Untitled note"),
        }))}
        choosePage={choosePage}
        canWrite={canWrite && online}
        onRefresh={() => {
          void editor.list();
          if (pageId) void editor.refresh(pageId);
        }}
        undoSilan={editor.history.undoActor() === "silan"}
        canUndo={editor.history.canUndo()}
        canRedo={editor.history.canRedo()}
      />

      {hasBannerState ? (
        <div className="mx-auto w-full max-w-(--silan-paper-note-width) px-6 pb-2">
          {snapshot.status === "conflict" ? (
            <SilanPaperCallout
              tone="ochre"
              role="status"
              actions={
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!online}
                  onClick={() => void editor.reconcile()}
                >
                  <T>Keep my edits and retry</T>
                </Button>
              }
            >
              <p className="font-medium">{status}</p>
              <p className="mt-0.5 text-xs opacity-90">
                <T>
                  Keep your edits on top of the latest version. Overlapping blocks will use your
                  version.
                </T>
              </p>
            </SilanPaperCallout>
          ) : snapshot.status === "error" ||
            snapshot.status === "invalid" ||
            loadStatus === "error" ||
            snapshot.listError ? (
            <SilanPaperCallout
              tone="danger"
              role="alert"
              actions={
                <>
                  {loadStatus === "error" ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!online}
                      onClick={() => pageId && void editor.refresh(pageId)}
                    >
                      <T>Retry loading note</T>
                    </Button>
                  ) : null}
                  {snapshot.status === "error" || snapshot.status === "invalid" ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!online}
                      onClick={() => void editor.save()}
                    >
                      <T>Retry save</T>
                    </Button>
                  ) : null}
                  {snapshot.listError ? (
                    <Button size="xs" variant="outline" onClick={() => void editor.list()}>
                      <T>Retry loading notes</T>
                    </Button>
                  ) : null}
                </>
              }
            >
              <span>{snapshot.status !== "saved" ? status : <T>Retry loading note</T>}</span>
            </SilanPaperCallout>
          ) : (
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              {snapshot.status !== "saved" ? <span role="status">{status}</span> : null}
              {snapshot.nextCursor ? (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={!online || snapshot.listing}
                  onClick={() => void editor.list(snapshot.nextCursor)}
                >
                  <T>More notes</T>
                </Button>
              ) : null}
            </div>
          )}
        </div>
      ) : null}

      {reference ? (
        <div className="mx-auto flex w-full max-w-(--silan-paper-note-width) items-center gap-1.5 px-6 pb-2">
          <Button
            size="xs"
            variant="secondary"
            onClick={() => {
              const block = reference.blockIds?.[0];
              if (block) requestLanding(reference.objectId, block);
              if (reference.objectId === pageId && block)
                window.dispatchEvent(new Event(LAND_EVENT));
              else choosePage(reference.objectId);
            }}
          >
            {reference.blockIds ? <T>Shared blocks</T> : <T>Shared note</T>}
            {state.pages[reference.objectId]?.title
              ? ` · ${state.pages[reference.objectId]?.title}`
              : null}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => updatePanel(environmentId, { reference: null })}
          >
            <T>Clear selection</T>
          </Button>
        </div>
      ) : null}

      <NotesSurface
        editorViewport
        mode={isSidePanel ? "panel" : "page"}
        className="min-h-0 flex-1 overflow-auto"
      >
        <UiProvider
          dismissLabel={gt("Dismiss")}
          fileUnavailable={gt("File uploads are unavailable in Notes.")}
        >
          {page && !page.body_unread && !page.archived ? (
            <DocumentEditor
              key={page.id}
              page={page}
              contents={!isSidePanel}
              readOnly={!editor.canEdit(page.id) || (online && !canWrite)}
              useSelectionLabel={gt("Use page or selected blocks")}
              onUseSelection={(id, blockIds) => {
                const selected = {
                  kind: "note",
                  objectId: id,
                  ...(blockIds.length ? { blockIds } : {}),
                };
                if (validRef(selected)) updatePanel(environmentId, { reference: selected });
              }}
            />
          ) : (
            <SilanPaper
              width={isSidePanel ? "panel" : "note"}
              className="flex flex-col items-center gap-3 py-12 text-center"
            >
              {loadStatus === "loading" || snapshot.listing ? (
                <p role="status" className="text-sm text-muted-foreground">
                  <T>Loading notes…</T>
                </p>
              ) : (
                <>
                  <SilanEmptyIllustration id="no-notes" maxWidthPx={164} />
                  <p className="text-sm text-muted-foreground">
                    <T>Choose or create a note.</T>
                  </p>
                </>
              )}
            </SilanPaper>
          )}
        </UiProvider>
      </NotesSurface>
    </WorkspaceProvider>
  );

  return !onClose ? (
    <div className="flex min-h-0 w-full flex-1 flex-col bg-background">{body}</div>
  ) : (
    <SilanWorkspacePanel title={gt("Notes")} onClose={onClose}>
      {body}
    </SilanWorkspacePanel>
  );
}

function NotesPanelToolbar({
  pageId,
  pages,
  choosePage,
  canWrite,
  onRefresh,
  undoSilan,
  canUndo,
  canRedo,
}: {
  pageId: SilanWorkObjectId | null;
  pages: { id: string; label: string }[];
  choosePage: (id: string) => void;
  canWrite: boolean;
  onRefresh: () => void;
  undoSilan: boolean;
  canUndo: boolean;
  canRedo: boolean;
}) {
  const gt = useGT();
  const { createPage, undo, redo } = useWorkspace();
  return (
    <div className="mx-auto flex w-full max-w-(--silan-paper-note-width) flex-wrap items-center gap-1.5 px-6 py-2">
      <div className="w-60 max-w-full">
        <Select
          items={pages.map(({ id, label }) => ({ value: id, label }))}
          value={pageId}
          onValueChange={(id) => {
            if (id) choosePage(id);
          }}
        >
          <SelectTrigger size="sm" aria-label={gt("Choose note")}>
            <SelectValue placeholder={gt("Choose note")} />
          </SelectTrigger>
          <SelectPopup>
            {pages.map(({ id, label }) => (
              <SelectItem key={id} value={id}>
                {label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={gt("New note")}
        disabled={!canWrite}
        onClick={() => createPage()}
      >
        <PlusIcon />
      </Button>
      <Button size="icon-sm" variant="ghost" aria-label={gt("Refresh notes")} onClick={onRefresh}>
        <RefreshCwIcon />
      </Button>
      {canUndo ? (
        <Button size="xs" variant="ghost" onClick={undo}>
          {undoSilan ? <T>Undo Silan’s edit</T> : <T>Undo</T>}
        </Button>
      ) : null}
      {canRedo ? (
        <Button size="xs" variant="ghost" onClick={redo}>
          <T>Redo</T>
        </Button>
      ) : null}
    </div>
  );
}
