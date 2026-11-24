import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import { SilanObjectRef } from "@t3tools/contracts/silan/notes";
import { UiProvider } from "@t3tools/notes/app/ui-context";
import { WorkspaceProvider, useWorkspace } from "@t3tools/notes/app/workspace-context";
import { pageName } from "@t3tools/notes/core/block-tree";
import { DocumentEditor } from "@t3tools/notes/editor/DocumentEditor";
import { createReadingFolds } from "@t3tools/notes/editor/folds";
import { LAND_EVENT, requestLanding } from "@t3tools/notes/editor/landing";
import { Link } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { ArrowUpRightIcon, PlusIcon, RefreshCwIcon } from "lucide-react";
import { useContext, useEffect, useSyncExternalStore } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { type SilanNoteSurface, useRightPanelStore } from "../../rightPanelStore";
import { useEnvironment } from "../../state/environments";
import { SilanEmptyIllustration } from "../../silan/silanEmptyIllustration";
import { silan } from "../../state/silan";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { NotesSurface } from "./NotesSurface";
import { SilanPaper, SilanPaperCallout } from "./SilanPaper";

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
        // Ignore storage write failures in private/restricted browsers.
      }
    },
  });
}

export default function SilanNoteSurfacePanel({
  hostRef,
  environmentId,
  surface,
}: {
  readonly hostRef: ScopedThreadRef;
  readonly environmentId: EnvironmentId;
  readonly surface: SilanNoteSurface;
}) {
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const environment = useEnvironment(environmentId);
  const online = environment?.connection.phase === "connected";
  const editor = silan.notes.editor(registry, environmentId);
  const canWrite = useAtomValue(silan.notes.mutate.permissionAtom(environmentId));
  const state = useSyncExternalStore(editor.subscribe, editor.getState, editor.getState);
  const snapshot = useSyncExternalStore(editor.subscribe, editor.getSnapshot, editor.getSnapshot);
  const panel = useRightPanelStore((store) => store.silanNotesByEnvironment[environmentId]);
  const updatePanel = useRightPanelStore((store) => store.updateSilanNotesPanel);

  const pages = Object.values(state.pages).filter((item) => !item.archived);
  const pageId = validId(surface.pageId) ? surface.pageId : null;
  const page = pageId ? state.pages[pageId] : undefined;
  const resolvedTitle = page ? pageName(page) : "";
  const reference =
    validRef(panel?.reference) && panel.reference.objectId === pageId ? panel.reference : null;
  const loadStatus = pageId ? editor.pageLoadStatus(pageId) : "idle";

  const choosePage = useStableCallback((id: string) => {
    if (!validId(id)) return;
    const targetPage = state.pages[id];
    useRightPanelStore.getState().openSilanNote(hostRef, {
      pageId: id,
      ...(targetPage ? { title: pageName(targetPage) } : {}),
    });
  });

  let folds = foldsByEditor.get(editor);
  if (!folds) {
    folds = loadReadingFolds(environmentId);
    foldsByEditor.set(editor, folds);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Warn before unloading an unsaved note draft
  useEffect(() => {
    if (unloadGuards.has(editor)) return;
    unloadGuards.add(editor);
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    editor.subscribe(() => {
      if (editor.getSnapshot().status === "saved") window.removeEventListener("beforeunload", warn);
      else window.addEventListener("beforeunload", warn);
    });
  }, [editor]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Request current notes list when online
  useEffect(() => {
    if (online) void editor.list();
  }, [editor, online]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Refresh this tab's note page on mount, reconnect, and window focus
  useEffect(() => {
    if (!pageId || !online) return;
    const refresh = () => {
      void editor.refresh(pageId);
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [editor, pageId, online]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the right-panel tab label synced with the live note title
  useEffect(() => {
    if (!pageId || !page) return;
    useRightPanelStore.getState().renameSilanNote(hostRef, pageId, resolvedTitle);
  }, [hostRef, page, pageId, resolvedTitle]);

  const statusText = {
    saved: gt("Saved", { $context: "silan note save state" }),
    dirty: gt("Unsaved changes"),
    saving: gt("Saving changes…"),
    error: gt("Save failed. Your edits are still here."),
    conflict: gt("This note changed elsewhere. Your edits are still here."),
    invalid: gt("These changes could not be saved. Edit or undo changes and retry."),
  }[snapshot.status];

  return (
    <div
      data-testid="silan-note-surface"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
    >
      <WorkspaceProvider
        editor={editor}
        folds={folds}
        memberId={environmentId}
        pageId={pageId ?? ""}
        selectPage={choosePage}
      >
        <NoteTabSubbar
          environmentId={environmentId}
          pageId={pageId}
          pages={pages.map((item) => ({
            id: item.id,
            label: pageName(item) || gt("Untitled note"),
          }))}
          choosePage={choosePage}
          canWrite={canWrite && online}
          statusText={statusText}
          onOpenFullNotes={() => {
            if (pageId) updatePanel(environmentId, { pageId });
          }}
          onRefresh={() => {
            void editor.list();
            if (pageId) void editor.refresh(pageId);
          }}
          undoSilan={editor.history.undoActor() === "silan"}
          canUndo={editor.history.canUndo()}
          canRedo={editor.history.canRedo()}
        />

        {loadStatus === "error" ||
        snapshot.status === "error" ||
        snapshot.status === "invalid" ||
        snapshot.status === "conflict" ? (
          <div className="px-3.5 py-2">
            <SilanPaperCallout
              tone={snapshot.status === "conflict" ? "ochre" : "danger"}
              role={snapshot.status === "conflict" ? "status" : "alert"}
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
                  {snapshot.status === "conflict" ? (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!online}
                      onClick={() => void editor.reconcile()}
                    >
                      <T>Keep my edits and retry</T>
                    </Button>
                  ) : null}
                </>
              }
            >
              <span className="text-xs">{statusText}</span>
            </SilanPaperCallout>
          </div>
        ) : null}

        {reference ? (
          <div className="flex items-center gap-1.5 border-b border-border/60 px-3.5 py-1.5">
            <Button
              size="xs"
              variant="secondary"
              onClick={() => {
                const block = reference.blockIds?.[0];
                if (block) requestLanding(reference.objectId, block);
                if (reference.objectId === pageId && block) {
                  window.dispatchEvent(new Event(LAND_EVENT));
                } else {
                  choosePage(reference.objectId);
                }
              }}
            >
              {reference.blockIds ? <T>Shared blocks</T> : <T>Shared note</T>}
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

        <NotesSurface editorViewport mode="panel" className="min-h-0 flex-1 overflow-auto">
          <UiProvider
            dismissLabel={gt("Dismiss")}
            fileUnavailable={gt("File uploads are unavailable in Notes.")}
          >
            {page && !page.body_unread && !page.archived ? (
              <DocumentEditor
                key={page.id}
                page={page}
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
                width="panel"
                className="flex flex-col items-center gap-3 py-10 text-center"
              >
                {loadStatus === "loading" || snapshot.listing ? (
                  <p role="status" className="text-sm text-muted-foreground">
                    <T>Loading notes…</T>
                  </p>
                ) : (
                  <>
                    <SilanEmptyIllustration id="no-notes" maxWidthPx={148} />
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
    </div>
  );
}

function NoteTabSubbar({
  environmentId,
  pageId,
  pages,
  choosePage,
  canWrite,
  statusText,
  onOpenFullNotes,
  onRefresh,
  undoSilan,
  canUndo,
  canRedo,
}: {
  readonly environmentId: EnvironmentId;
  readonly pageId: SilanWorkObjectId | null;
  readonly pages: ReadonlyArray<{ readonly id: string; readonly label: string }>;
  readonly choosePage: (id: string) => void;
  readonly canWrite: boolean;
  readonly statusText: string;
  readonly onOpenFullNotes: () => void;
  readonly onRefresh: () => void;
  readonly undoSilan: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
}) {
  const gt = useGT();
  const { createPage, undo, redo } = useWorkspace();
  return (
    <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-1.5 border-b border-border/70 px-3 py-1 text-xs">
      <div className="w-44 min-w-0">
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
        size="icon-xs"
        variant="ghost"
        aria-label={gt("New note")}
        disabled={!canWrite}
        onClick={() => createPage()}
      >
        <PlusIcon className="size-3.5" />
      </Button>
      <Button size="icon-xs" variant="ghost" aria-label={gt("Refresh notes")} onClick={onRefresh}>
        <RefreshCwIcon className="size-3.5" />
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
      <span className="ms-auto inline-flex items-center gap-2.5 text-muted-foreground">
        <span role="status" className="truncate">
          {statusText}
        </span>
        <Link
          to="/notes"
          search={{ environmentId }}
          onClick={onOpenFullNotes}
          className="inline-flex shrink-0 items-center gap-1 font-medium text-primary hover:underline"
        >
          <span>{gt("Open in Notes")}</span>
          <ArrowUpRightIcon aria-hidden="true" className="size-3" />
        </Link>
      </span>
    </div>
  );
}
