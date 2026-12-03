import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { silanRunForStop, type SilanActiveTool } from "@t3tools/client-runtime/state/silan";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import {
  SilanBotId,
  SilanWorkObjectId,
  type SilanConversationId,
  type SilanMessageId,
  type SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import {
  SilanObjectRef,
  type SilanNoteHistoryEntry,
  type SilanNotePage,
} from "@t3tools/contracts/silan/notes";
import type { SilanRunSummary } from "@t3tools/contracts/silan/protocol";
import { UiProvider } from "@t3tools/notes/app/ui-context";
import { WorkspaceProvider, useWorkspace } from "@t3tools/notes/app/workspace-context";
import { pageName } from "@t3tools/notes/core/block-tree";
import type { NotePage } from "@t3tools/notes/core/types";
import { DocumentEditor } from "@t3tools/notes/editor/DocumentEditor";
import { createReadingFolds } from "@t3tools/notes/editor/folds";
import { LAND_EVENT, requestLanding } from "@t3tools/notes/editor/landing";
import { exportMarkdown } from "@t3tools/notes/model/operations";
import { newPageWrites, pagePatchWrites } from "@t3tools/notes/model/actions";
import { Link, useNavigate } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import {
  CheckIcon,
  ClockIcon,
  EllipsisIcon,
  PanelRightIcon,
  PlusIcon,
  RefreshCwIcon,
} from "lucide-react";
import {
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";

import { isElectron } from "../../env";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useStableCallback } from "../../hooks/useStableCallback";
import { cn, randomUUID } from "../../lib/utils";
import {
  selectThreadRightPanelState,
  silanNotesPanelRef,
  useRightPanelStore,
} from "../../rightPanelStore";
import { SilanNoteAuthorshipLayer } from "../../silan/notes/SilanNoteAuthorshipLayer";
import { SilanSelectionActions } from "../../silan/notes/SilanSelectionActions";
import {
  buildNoteBreadcrumbSegments,
  extractNoteTocEntries,
  isNotePinned,
  isSilanRunTargetingNote,
  mergeRestoredSilanBlockAuthors,
  resolveNoteEffectiveSpaceId,
  resolveSilanNoteAuthorship,
  SILAN_NOTE_PINNED_PROP,
  withNotePropertyPatch,
  type SilanNoteBlockAuthorRecord,
  type SilanNoteTocEntry,
  type SilanNotesSpaceDescriptor,
} from "../../silan/notes/silanNotes.logic";
import {
  deleteSilanAuthoredBlockWithUndo,
  runSilanNoteSoftLifecycleAction,
} from "../../silan/notes/silanNotesGuards";
import {
  requestSilanNoteTitleFocus,
  subscribeSilanNoteTitleFocus,
  takePendingSilanNoteTitleFocus,
  useSilanNotesRestoredAuthors,
  useSilanNotesReviewed,
} from "../../silan/notes/silanNotesStorage";
import { openSilanNote } from "../../silan/shell/silanNavigation";
import { silanEnvironmentSearch } from "../../silan/shell/silanSearch";
import {
  focusSilanComposer,
  useSilanRememberedConversationId,
} from "../../silan/shell/silanShellState";
import { SilanSpaceSeal } from "../../silan/spaces/SilanSpaceSeal";
import { getSilanSpaceMonogram, useSilanSpaces } from "../../silan/spaces/silanSpacesQuery";
import { useNoteFileStore } from "../../state/noteFiles";
import { silan, silanDrafts } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button, InlineButton } from "../ui/button";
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
} from "../ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { formatShortSilanMonthDay } from "./SilanConversation.logic";
import { NotesSurface } from "./NotesSurface";
import { SilanPaper, SilanPaperCallout } from "./SilanPaper";
import { SilanWorkspacePanel } from "./SilanWorkspacePanel";

const validRef = Schema.is(SilanObjectRef);
const validId = Schema.is(SilanWorkObjectId);
const unloadGuards = new WeakSet<object>();
const foldsByEditor = new WeakMap<object, ReturnType<typeof createReadingFolds>>();
const emptyRunsAtom = Atom.make<ReadonlyMap<SilanMessageId, SilanRunSummary>>(new Map());
const emptyActiveToolsAtom = Atom.make<ReadonlyArray<SilanActiveTool>>([]);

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

function formatUpdatedMeta(iso: string | undefined, gt: ReturnType<typeof useGT>): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  return sameDay
    ? gt("Updated today {time}", {
        time: `${hh}:${mm}`,
        $context: "silan note meta updated today",
      })
    : gt("Updated {date} {time}", {
        date: formatShortSilanMonthDay(iso),
        time: `${hh}:${mm}`,
        $context: "silan note meta updated date",
      });
}

export default function SilanNotesPanel({
  environmentId,
  explicitEnvironmentId,
  urlPageId,
  online,
  onClose,
}: {
  environmentId: EnvironmentId;
  explicitEnvironmentId?: EnvironmentId | undefined;
  urlPageId?: SilanWorkObjectId | undefined;
  online: boolean;
  /** Without it the notes fill the page instead of a closable side panel. */
  onClose?: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const registry = useContext(RegistryContext);
  const editor = silan.notes.editor(registry, environmentId);
  const canWrite = useAtomValue(silan.notes.mutate.permissionAtom(environmentId));
  const stopRun = useAtomCommand(silan.stopRun, { reportFailure: false });
  const state = useSyncExternalStore(editor.subscribe, editor.getState, editor.getState);
  const snapshot = useSyncExternalStore(editor.subscribe, editor.getSnapshot, editor.getSnapshot);
  const panel = useRightPanelStore((store) => store.silanNotesByEnvironment[environmentId]);
  const updatePanel = useRightPanelStore((store) => store.updateSilanNotesPanel);

  const spacesQuery = useSilanSpaces(online ? environmentId : null);
  const noteFileStore = useNoteFileStore(online ? environmentId : null);
  const spaceDescriptors: readonly SilanNotesSpaceDescriptor[] = spacesQuery.spaces.map(
    (space) => ({
      id: space.id,
      title: space.title,
      monogram: getSilanSpaceMonogram(space.title),
    }),
  );
  const spacesById = new Map<SilanSpaceId, SilanNotesSpaceDescriptor>(
    spaceDescriptors.map((item) => [item.id, item]),
  );

  const silanState = useAtomValue(silan.stateAtom(environmentId));
  const rememberedConvId = useSilanRememberedConversationId(environmentId);
  const activeConversation =
    (rememberedConvId
      ? silanState.conversations.find((item) => item.id === rememberedConvId)
      : undefined) ?? silanState.conversations[0];

  const botRosterResult = useAtomValue(silan.botRosterAtom(environmentId));
  const botRoster = AsyncResult.isSuccess(botRosterResult) ? botRosterResult.value : null;
  const botNamesById = new Map<SilanBotId, string>();
  for (const bot of botRoster?.bots ?? []) {
    botNamesById.set(bot.id, bot.name);
  }

  const { reviewed, markBlocksReviewed } = useSilanNotesReviewed(environmentId);
  const restoredAuthorsByPage = useSilanNotesRestoredAuthors(environmentId);
  const [collapsingBlockIds, setCollapsingBlockIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const { copyToClipboard: copyMarkdownToClipboard, isCopied: markdownCopied } = useCopyToClipboard(
    { timeout: 2000 },
  );

  const pages = Object.values(state.pages).filter((page) => !page.archived);
  const pageId = validId(panel?.pageId) ? panel.pageId : null;
  const page = pageId ? state.pages[pageId] : undefined;
  const pageSummary = pageId ? snapshot.summaries.get(pageId) : undefined;
  const reference = validRef(panel?.reference) ? panel.reference : null;
  const loadStatus = pageId ? editor.pageLoadStatus(pageId) : "idle";
  const viewportRef = useRef<HTMLDivElement>(null);
  const [activeReviewBlockId, setActiveReviewBlockId] = useState<string | null>(null);

  const notesPanelRef = silanNotesPanelRef(environmentId);
  const notesRightPanelState = useRightPanelStore((store) =>
    selectThreadRightPanelState(store.byThreadKey, notesPanelRef),
  );
  const sideChatConversationId: SilanConversationId | null = (() => {
    if (!pageId) return null;
    const activeSurface = notesRightPanelState.surfaces.find(
      (surface) => surface.id === notesRightPanelState.activeSurfaceId,
    );
    if (
      activeSurface?.kind === "silan-chat" &&
      activeSurface.conversationId &&
      activeSurface.notePageId === pageId
    ) {
      return activeSurface.conversationId;
    }
    const matching = notesRightPanelState.surfaces.find(
      (surface) =>
        surface.kind === "silan-chat" &&
        surface.conversationId != null &&
        surface.notePageId === pageId,
    );
    return matching?.kind === "silan-chat" ? (matching.conversationId ?? null) : null;
  })();

  const sideChatRunsMap = useAtomValue(
    sideChatConversationId ? silan.runs(environmentId)(sideChatConversationId) : emptyRunsAtom,
  );
  const mainRunsMap = useAtomValue(
    activeConversation ? silan.runs(environmentId)(activeConversation.id) : emptyRunsAtom,
  );
  const sideChatRunningRun = silanRunForStop(sideChatRunsMap);
  const mainRunningRun = silanRunForStop(mainRunsMap);
  const hasRunActiveTools = "runActiveTools" in silan && typeof silan.runActiveTools === "function";
  const sideChatActiveTools = useAtomValue(
    sideChatConversationId && sideChatRunningRun && hasRunActiveTools
      ? silan.runActiveTools(environmentId)(sideChatConversationId)(sideChatRunningRun.id)
      : emptyActiveToolsAtom,
  );
  const mainActiveTools = useAtomValue(
    activeConversation && mainRunningRun && hasRunActiveTools
      ? silan.runActiveTools(environmentId)(activeConversation.id)(mainRunningRun.id)
      : emptyActiveToolsAtom,
  );
  const inputNoteObjectIdFor = (
    conversationId: SilanConversationId | undefined,
    run: SilanRunSummary | undefined,
  ): SilanWorkObjectId | undefined => {
    if (!conversationId || !run) return undefined;
    const message = silanState.details
      .get(conversationId)
      ?.messages.find((item) => item.id === run.inputMessageId);
    return message?.clientMetadata?.noteReference?.objectId;
  };
  const writingTarget =
    sideChatConversationId &&
    sideChatRunningRun &&
    isSilanRunTargetingNote({
      pageId,
      run: sideChatRunningRun,
      inputMessageNoteObjectId: inputNoteObjectIdFor(sideChatConversationId, sideChatRunningRun),
      activeTools: sideChatActiveTools,
      boundToPage: true,
    })
      ? { conversationId: sideChatConversationId, run: sideChatRunningRun }
      : activeConversation &&
          mainRunningRun &&
          isSilanRunTargetingNote({
            pageId,
            run: mainRunningRun,
            inputMessageNoteObjectId: inputNoteObjectIdFor(activeConversation.id, mainRunningRun),
            activeTools: mainActiveTools,
          })
        ? { conversationId: activeConversation.id, run: mainRunningRun }
        : null;

  const choosePage = useStableCallback((id: string) => {
    setActiveReviewBlockId(null);
    if (!validId(id)) return;
    if (onClose) {
      updatePanel(environmentId, { pageId: id });
      return;
    }
    void openSilanNote(navigate, {
      environmentId,
      explicitEnvironmentId,
      pageId: id,
      replace: urlPageId === id,
    });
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

  const isSidePanel = Boolean(onClose);
  const untitledLabel = gt("Untitled");
  const otherBreadcrumbLabel = gt("Other (quick notes)", {
    $context: "silan notes other section label",
  });

  const activeNoteSpaceId = pageId
    ? resolveNoteEffectiveSpaceId({
        pageId,
        pages: state.pages,
        summaries: snapshot.summaries,
        pendingSpaces: snapshot.pendingSpaces,
      })
    : null;
  const activeSpace =
    activeNoteSpaceId !== null ? (spacesById.get(activeNoteSpaceId) ?? null) : null;

  const mergedBlockAuthors = mergeRestoredSilanBlockAuthors({
    page,
    blockAuthors: pageId ? snapshot.blockAuthors.get(pageId) : undefined,
    restoredAuthors: pageId ? restoredAuthorsByPage[pageId] : undefined,
  });

  const { byBlockId: rawAuthorshipByBlockId, unreviewedSilanBlockIds: rawUnreviewedBlockIds } =
    resolveSilanNoteAuthorship({
      page,
      summary: pageSummary,
      blockAuthors: mergedBlockAuthors,
      reviewedByBlockId: pageId ? reviewed[pageId] : undefined,
      botNamesById,
    });
  const authorshipByBlockId =
    collapsingBlockIds.size === 0
      ? rawAuthorshipByBlockId
      : new Map(
          [...rawAuthorshipByBlockId].filter(([blockId]) => !collapsingBlockIds.has(blockId)),
        );
  const unreviewedSilanBlockIds =
    collapsingBlockIds.size === 0
      ? rawUnreviewedBlockIds
      : rawUnreviewedBlockIds.filter((blockId) => !collapsingBlockIds.has(blockId));

  const handleBlockCollapseChange = (blockId: string, collapsing: boolean) => {
    setCollapsingBlockIds((prev) => {
      if (collapsing ? prev.has(blockId) : !prev.has(blockId)) return prev;
      const next = new Set(prev);
      if (collapsing) next.add(blockId);
      else next.delete(blockId);
      return next;
    });
  };

  const tocEntries = page && !isSidePanel ? extractNoteTocEntries(page, untitledLabel) : [];

  const openNoteInChat = useStableCallback(
    (targetPageId: SilanWorkObjectId, blockIds?: readonly string[], promptText?: string) => {
      const targetPage = state.pages[targetPageId];
      const nextRef = {
        kind: "note" as const,
        objectId: targetPageId,
        ...(blockIds && blockIds.length > 0 ? { blockIds } : {}),
      };
      if (isSidePanel) {
        if (validRef(nextRef)) {
          updatePanel(environmentId, { pageId: targetPageId, reference: nextRef });
        }
        if (promptText?.trim()) {
          silanDrafts.setText(registry, environmentId, activeConversation?.id ?? null, promptText);
        }
        queueMicrotask(() => {
          focusSilanComposer();
        });
        return;
      }
      const rawTitle = targetPage ? pageName(targetPage).trim() : "";
      const displayTitle = rawTitle || untitledLabel;
      const tabTitle = gt("Chat: {title}", {
        title: displayTitle,
        $context: "silan notes right panel chat tab title",
      });
      useRightPanelStore.getState().openSilanChat(notesPanelRef, {
        notePageId: targetPageId,
        ...(blockIds && blockIds.length > 0 ? { noteBlockIds: blockIds } : {}),
        title: tabTitle,
      });
      if (promptText?.trim()) {
        silanDrafts.setText(registry, environmentId, null, promptText);
      }
      queueMicrotask(() => {
        focusSilanComposer();
      });
    },
  );

  const toggleNotesRightPanel = useStableCallback(() => {
    const store = useRightPanelStore.getState();
    const current = selectThreadRightPanelState(store.byThreadKey, notesPanelRef);
    if (current.isOpen) {
      store.setMaximized(notesPanelRef, false);
      store.close(notesPanelRef);
      return;
    }
    if (current.surfaces.length > 0) {
      store.show(notesPanelRef);
      return;
    }
    if (pageId) {
      openNoteInChat(pageId);
      return;
    }
    store.openSilanChat(notesPanelRef, {});
  });

  const handleStepNextSilanEdit = () => {
    if (unreviewedSilanBlockIds.length === 0) return;
    const currentIndex = activeReviewBlockId
      ? unreviewedSilanBlockIds.indexOf(activeReviewBlockId)
      : -1;
    const nextId = unreviewedSilanBlockIds[(currentIndex + 1) % unreviewedSilanBlockIds.length]!;
    setActiveReviewBlockId(nextId);
    const el = viewportRef.current?.querySelector<HTMLElement>(
      `.block[data-block-id="${CSS.escape(nextId)}"]`,
    );
    if (el) {
      const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      el.scrollIntoView({ block: "center", behavior: still ? "auto" : "smooth" });
    }
  };

  const handleKeepAllSilanEdits = () => {
    if (!pageId || unreviewedSilanBlockIds.length === 0) return;
    const entries = unreviewedSilanBlockIds.flatMap((blockId) => {
      const info = authorshipByBlockId.get(blockId);
      return info ? [{ blockId, revision: info.revision }] : [];
    });
    markBlocksReviewed(pageId, entries);
    setActiveReviewBlockId(null);
  };

  const handleMoveActivePageToSpace = (targetSpaceId: SilanSpaceId | null) => {
    if (!pageId || !canWrite || !online) return;
    void editor.movePagesToSpace([pageId], targetSpaceId);
  };

  const status = {
    saved: gt("All changes saved"),
    dirty: gt("Unsaved changes"),
    saving: gt("Saving changes…"),
    error: gt("Save failed. Your edits are still here."),
    conflict: gt("This note changed elsewhere. Your edits are still here."),
    invalid: gt("These changes could not be saved. Edit or undo changes and retry."),
  }[snapshot.status];

  const isArchivedPreview = Boolean(pageId && pageSummary && pageSummary.lifecycle !== "active");
  const hasErrorOrConflict =
    snapshot.status === "conflict" ||
    snapshot.status === "error" ||
    snapshot.status === "invalid" ||
    loadStatus === "error" ||
    Boolean(snapshot.listError);

  const body = (
    <WorkspaceProvider
      editor={editor}
      folds={folds}
      memberId={environmentId}
      files={noteFileStore}
      pageId={pageId ?? ""}
      selectPage={choosePage}
    >
      {isSidePanel ? (
        <NotesPanelCompactToolbar
          pageId={pageId}
          pages={pages.map((item) => ({
            id: item.id,
            label: pageName(item) || untitledLabel,
          }))}
          choosePage={choosePage}
          canWrite={canWrite && online}
          onRefresh={() => {
            void editor.list();
            if (pageId) void editor.refresh(pageId);
          }}
        />
      ) : (
        <NotesMainTopBar
          environmentId={environmentId}
          explicitEnvironmentId={explicitEnvironmentId}
          pageId={pageId}
          page={page}
          pageSummary={pageSummary}
          pages={state.pages}
          summaries={snapshot.summaries}
          pendingSpaces={snapshot.pendingSpaces}
          spaces={spaceDescriptors}
          spacesById={spacesById}
          activeSpace={activeSpace}
          historyEntries={pageId ? (snapshot.history.get(pageId) ?? []) : []}
          otherLabel={otherBreadcrumbLabel}
          untitledLabel={untitledLabel}
          canWrite={canWrite && online}
          unreviewedCount={unreviewedSilanBlockIds.length}
          isSilanWriting={writingTarget !== null}
          onStopSilanWriting={() => {
            if (!writingTarget) return;
            void stopRun({
              environmentId,
              input: {
                commandId: CommandId.make(randomUUID()),
                conversationId: writingTarget.conversationId,
                runId: writingTarget.run.id,
              },
            });
          }}
          onNextSilanEdit={handleStepNextSilanEdit}
          onKeepAllSilanEdits={handleKeepAllSilanEdits}
          onDiscussWithHer={() => {
            if (pageId) openNoteInChat(pageId);
          }}
          sideChatOpen={notesRightPanelState.isOpen}
          onToggleSideChat={toggleNotesRightPanel}
          onMoveToSpace={handleMoveActivePageToSpace}
          onSelectAncestor={(ancestorId) => choosePage(ancestorId)}
          onFocusTitle={() => {
            const titleEl = viewportRef.current?.querySelector<HTMLElement>(".doc__title");
            titleEl?.focus();
          }}
          onCreateSubpage={() => {
            if (!pageId || !canWrite || !online) return;
            const author = { id: environmentId, name: environmentId };
            const { id, mutations } = newPageWrites(
              editor.getState(),
              { kind: "document", parentId: pageId, block: false },
              author,
            );
            editor.commit(mutations);
            requestSilanNoteTitleFocus(id);
            choosePage(id);
          }}
          onTogglePin={() => {
            if (!pageId || !page || !canWrite || !online) return;
            const nextPinned = !isNotePinned(page);
            editor.commit(
              pagePatchWrites(
                editor.getState(),
                pageId,
                {
                  ...(nextPinned && page.parent_id ? { parent_id: null } : {}),
                  properties: withNotePropertyPatch(page.properties, {
                    [SILAN_NOTE_PINNED_PROP]: nextPinned ? "true" : null,
                  }),
                },
                { id: environmentId, name: environmentId },
              ),
            );
          }}
          onToggleReadOnly={() => {
            if (!pageId || !pageSummary) return;
            void editor.setPageReadOnly(pageId, !pageSummary.readOnly);
          }}
          markdownCopied={markdownCopied}
          onCopyMarkdown={() => {
            if (!page) return;
            const md = exportMarkdown(
              {
                state: { ...editor.getState(), pages: { [page.id]: page } },
                selectedPageId: page.id,
                author: { id: environmentId, name: environmentId },
                canEdit: () => false,
                commit: () => undefined,
              },
              { page_id: page.id },
            );
            copyMarkdownToClipboard(md.markdown, undefined);
          }}
          onArchive={() => {
            if (!pageId) return;
            void runSilanNoteSoftLifecycleAction({
              editor,
              action: "archive",
              ids: [pageId],
              untitledLabel,
            });
          }}
          onTrash={() => {
            if (!pageId) return;
            void runSilanNoteSoftLifecycleAction({
              editor,
              action: "trash",
              ids: [pageId],
              untitledLabel,
            });
          }}
        />
      )}

      {isArchivedPreview && pageId ? (
        <div className="mx-auto w-full max-w-(--silan-paper-note-width) px-6 pb-2">
          <SilanPaperCallout
            role="status"
            actions={
              <Button
                size="xs"
                variant="secondary"
                disabled={!canWrite || !online}
                onClick={() => void editor.restorePages([pageId])}
              >
                {gt("Restore", { $context: "silan notes restore" })}
              </Button>
            }
          >
            <span className="text-xs text-muted-foreground">
              {pageSummary?.lifecycle === "trashed"
                ? gt("This note is in Recently deleted (read-only).")
                : gt("This note is archived (read-only).")}
            </span>
          </SilanPaperCallout>
        </div>
      ) : null}

      {hasErrorOrConflict ? (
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
          ) : (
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

      <div
        ref={viewportRef}
        data-notes-editor-scroller=""
        className="relative min-h-0 flex-1 touch-pan-y overflow-x-hidden overflow-y-auto overscroll-y-contain scrollbar-gutter-both"
      >
        <NotesSurface editorViewport mode={isSidePanel ? "panel" : "page"} className="min-h-full">
          <UiProvider
            dismissLabel={gt("Dismiss")}
            fileUnavailable={gt("File uploads are unavailable in Notes.")}
            pasteLinkPlaceholder={gt("Paste link", { $context: "notes link input placeholder" })}
            filterPlaceholder={gt("Filter", { $context: "notes icon filter placeholder" })}
          >
            {page && !page.body_unread ? (
              <div className="relative mx-auto flex w-full max-w-235 items-start justify-center">
                <div className="min-w-0 flex-1">
                  <NoteDocumentWithCoEditing
                    page={page}
                    pageSummary={pageSummary}
                    activeSpace={activeSpace}
                    spaces={spaceDescriptors}
                    otherLabel={otherBreadcrumbLabel}
                    canMoveSpace={canWrite && online && !isSidePanel && !isArchivedPreview}
                    readOnly={!editor.canEdit(page.id) || (online && !canWrite)}
                    viewportRef={viewportRef}
                    blockAuthors={mergedBlockAuthors}
                    authorshipByBlockId={authorshipByBlockId}
                    activeReviewBlockId={activeReviewBlockId}
                    sourceTopicTitle={activeConversation?.title ?? null}
                    activeConversationId={activeConversation?.id}
                    environmentId={environmentId}
                    canEditPage={editor.canEdit}
                    onBlockCollapseChange={handleBlockCollapseChange}
                    onMoveToSpace={handleMoveActivePageToSpace}
                    onClearActiveReviewBlock={() => setActiveReviewBlockId(null)}
                    onKeepBlock={(blockId, rev) => {
                      markBlocksReviewed(page.id, [{ blockId, revision: rev }]);
                    }}
                    onAskSilan={(blockIds, promptText) => {
                      if (validId(page.id)) openNoteInChat(page.id, blockIds, promptText);
                    }}
                  />
                </div>
                {tocEntries.length > 0 ? (
                  <SilanNoteToc entries={tocEntries} viewportRef={viewportRef} />
                ) : null}
              </div>
            ) : (
              <SilanPaper
                width={isSidePanel ? "panel" : "note"}
                className="flex flex-col items-center gap-3 py-12 text-center"
              >
                {loadStatus === "loading" || snapshot.listing ? (
                  <p role="status" className="text-sm text-muted-foreground">
                    <T>Loading notes…</T>
                  </p>
                ) : canWrite && online ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      const author = { id: environmentId, name: environmentId };
                      const { id, mutations } = newPageWrites(
                        editor.getState(),
                        { kind: "document", parentId: null, block: false },
                        author,
                      );
                      editor.commit(mutations);
                      requestSilanNoteTitleFocus(id);
                      choosePage(id);
                    }}
                  >
                    <PlusIcon className="size-3.5" />
                    <span>{gt("New note")}</span>
                  </Button>
                ) : null}
              </SilanPaper>
            )}
          </UiProvider>
        </NotesSurface>
      </div>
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

function NoteDocumentWithCoEditing({
  page,
  pageSummary,
  activeSpace,
  spaces,
  otherLabel,
  canMoveSpace,
  readOnly,
  viewportRef,
  blockAuthors,
  authorshipByBlockId,
  activeReviewBlockId,
  sourceTopicTitle,
  activeConversationId,
  environmentId,
  canEditPage,
  onBlockCollapseChange,
  onMoveToSpace,
  onClearActiveReviewBlock,
  onKeepBlock,
  onAskSilan,
}: {
  readonly page: NotePage;
  readonly pageSummary: SilanNotePage | undefined;
  readonly activeSpace: SilanNotesSpaceDescriptor | null;
  readonly spaces: readonly SilanNotesSpaceDescriptor[];
  readonly otherLabel: string;
  readonly canMoveSpace: boolean;
  readonly readOnly: boolean;
  readonly viewportRef: RefObject<HTMLDivElement | null>;
  readonly blockAuthors: ReadonlyMap<string, SilanNoteBlockAuthorRecord> | undefined;
  readonly authorshipByBlockId: ReturnType<typeof resolveSilanNoteAuthorship>["byBlockId"];
  readonly activeReviewBlockId: string | null;
  readonly sourceTopicTitle: string | null;
  readonly activeConversationId: SilanConversationId | undefined;
  readonly environmentId: EnvironmentId;
  readonly canEditPage: (pageId: string) => boolean;
  readonly onBlockCollapseChange: (blockId: string, collapsing: boolean) => void;
  readonly onMoveToSpace: (spaceId: SilanSpaceId | null) => void;
  readonly onClearActiveReviewBlock: () => void;
  readonly onKeepBlock: (blockId: string, revision: number) => void;
  readonly onAskSilan: (blockIds: readonly string[], promptText?: string) => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { applyBlockMutations } = useWorkspace();
  const updatedText = formatUpdatedMeta(pageSummary?.updatedAt ?? page.updated_at, gt);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Focus the title DOM node once when a newly created note opens.
  useEffect(() => {
    if (readOnly) return;
    const focusIfPending = () => {
      if (!takePendingSilanNoteTitleFocus(page.id)) return;
      const titleEl = viewportRef.current?.querySelector<HTMLElement>(".doc__title");
      titleEl?.focus();
    };
    focusIfPending();
    return subscribeSilanNoteTitleFocus(focusIfPending);
  }, [page.id, readOnly, viewportRef]);

  const handleRevertBlock = (blockId: string) => {
    if (readOnly) return;
    deleteSilanAuthoredBlockWithUndo({
      environmentId,
      page,
      blockId,
      blockAuthor: blockAuthors?.get(blockId),
      viewportElement: viewportRef.current,
      canEditPage,
      applyBlockMutations,
      onCollapseChange: onBlockCollapseChange,
    });
  };

  const spaceChipBody = activeSpace ? (
    <>
      <SilanSpaceSeal space={activeSpace} size="2xs" />
      <span className="truncate">
        {gt("Space · {space}", {
          space: activeSpace.title,
          $context: "silan note meta space badge",
        })}
      </span>
    </>
  ) : (
    <span>
      {gt("Other · Not in any space", {
        $context: "silan note meta unfiled badge",
      })}
    </span>
  );

  return (
    <>
      <DocumentEditor
        key={page.id}
        page={page}
        contents={false}
        readOnly={readOnly}
        properties={
          <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {updatedText ? (
              <>
                <span>{updatedText}</span>
                <span aria-hidden="true">·</span>
              </>
            ) : null}
            {canMoveSpace && spaces.length > 0 ? (
              <Menu>
                <MenuTrigger
                  render={
                    <button
                      type="button"
                      data-testid="silan-note-space-chip"
                      className="inline-flex h-6 max-w-64 cursor-pointer items-center gap-1.5 rounded-md bg-silan-mist px-2.25 text-xs text-muted-foreground outline-hidden hover:bg-silan-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                    />
                  }
                >
                  {spaceChipBody}
                </MenuTrigger>
                <MenuPopup align="start">
                  <MenuGroup>
                    <MenuGroupLabel>
                      {gt("Spaces", { $context: "silan notes spaces group" })}
                    </MenuGroupLabel>
                    {spaces.map((space) => (
                      <MenuItem key={space.id} onClick={() => onMoveToSpace(space.id)}>
                        <SilanSpaceSeal space={space} size="xs" />
                        <span className="truncate">{space.title}</span>
                        {activeSpace?.id === space.id ? (
                          <CheckIcon className="ms-auto size-3.5 text-primary" />
                        ) : null}
                      </MenuItem>
                    ))}
                  </MenuGroup>
                  <MenuSeparator />
                  <MenuItem onClick={() => onMoveToSpace(null)}>
                    <span className="truncate">{otherLabel}</span>
                    {activeSpace === null ? (
                      <CheckIcon className="ms-auto size-3.5 text-primary" />
                    ) : null}
                  </MenuItem>
                </MenuPopup>
              </Menu>
            ) : (
              <span
                data-testid="silan-note-space-chip"
                className="inline-flex h-6 max-w-64 items-center gap-1.5 rounded-md bg-silan-mist px-2.25 text-xs text-muted-foreground"
              >
                {spaceChipBody}
              </span>
            )}
            {pageSummary?.readOnly ? (
              <span className="rounded-sm bg-muted px-1.5 py-0.5 text-muted-foreground">
                {gt("Read only")}
              </span>
            ) : null}
          </div>
        }
        renderSelectionToolbar={(fmt, acts) => (
          <SilanSelectionActions
            page={page}
            state={fmt}
            actions={acts}
            environmentId={environmentId}
            objectId={page.id as SilanWorkObjectId}
            onAskSilan={(blockIds, promptText) => onAskSilan(blockIds, promptText)}
          />
        )}
      />
      <SilanNoteAuthorshipLayer
        viewportRef={viewportRef}
        authorshipByBlockId={authorshipByBlockId}
        activeReviewBlockId={activeReviewBlockId}
        sourceTopicTitle={sourceTopicTitle}
        onClearActiveReviewBlock={onClearActiveReviewBlock}
        onKeepBlock={onKeepBlock}
        onRevertBlock={handleRevertBlock}
        onOpenSourceTopic={
          activeConversationId
            ? () => {
                void navigate({
                  to: "/silan",
                  search: { environmentId, conversationId: activeConversationId },
                });
              }
            : undefined
        }
      />
    </>
  );
}

function NotesMainTopBar({
  explicitEnvironmentId,
  pageId,
  page,
  pageSummary,
  pages,
  summaries,
  pendingSpaces,
  spaces,
  spacesById,
  activeSpace,
  historyEntries,
  otherLabel,
  untitledLabel,
  canWrite,
  unreviewedCount,
  isSilanWriting,
  onStopSilanWriting,
  onNextSilanEdit,
  onKeepAllSilanEdits,
  onDiscussWithHer,
  sideChatOpen,
  onToggleSideChat,
  onMoveToSpace,
  onSelectAncestor,
  onFocusTitle,
  onCreateSubpage,
  onTogglePin,
  onToggleReadOnly,
  markdownCopied,
  onCopyMarkdown,
  onArchive,
  onTrash,
}: {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly pageId: SilanWorkObjectId | null;
  readonly page: NotePage | undefined;
  readonly pageSummary: SilanNotePage | undefined;
  readonly pages: Readonly<Record<string, NotePage>>;
  readonly summaries: ReadonlyMap<SilanWorkObjectId, SilanNotePage>;
  readonly pendingSpaces: ReadonlyMap<SilanWorkObjectId, SilanSpaceId | null>;
  readonly spaces: readonly SilanNotesSpaceDescriptor[];
  readonly spacesById: ReadonlyMap<SilanSpaceId, SilanNotesSpaceDescriptor>;
  readonly activeSpace: SilanNotesSpaceDescriptor | null;
  readonly historyEntries: readonly SilanNoteHistoryEntry[];
  readonly otherLabel: string;
  readonly untitledLabel: string;
  readonly canWrite: boolean;
  readonly unreviewedCount: number;
  readonly isSilanWriting: boolean;
  readonly onStopSilanWriting: () => void;
  readonly onNextSilanEdit: () => void;
  readonly onKeepAllSilanEdits: () => void;
  readonly onDiscussWithHer: () => void;
  readonly sideChatOpen: boolean;
  readonly onToggleSideChat: () => void;
  readonly onMoveToSpace: (spaceId: SilanSpaceId | null) => void;
  readonly onSelectAncestor: (id: string) => void;
  readonly onFocusTitle: () => void;
  readonly onCreateSubpage: () => void;
  readonly onTogglePin: () => void;
  readonly onToggleReadOnly: () => void;
  readonly markdownCopied: boolean;
  readonly onCopyMarkdown: () => void;
  readonly onArchive: () => void;
  readonly onTrash: () => void;
}) {
  const gt = useGT();
  const notePinLabel =
    page && isNotePinned(page)
      ? gt("Unpin", { $context: "silan note pin" })
      : gt("Pin", { $context: "silan note pin" });
  const crumbs = pageId
    ? buildNoteBreadcrumbSegments({
        pages,
        summaries,
        pendingSpaces,
        spacesById,
        pageId,
        otherLabel,
        untitledLabel,
      })
    : null;
  return (
    <header
      data-testid="silan-notes-topbar"
      className={cn(
        "relative z-10 flex h-13.5 shrink-0 items-center gap-2.5 border-b border-border/60 bg-background px-5 text-xs text-muted-foreground sm:pl-7 xl:h-15",
        isElectron && "drag-region",
      )}
    >
      <nav
        aria-label={gt("Note path")}
        className="[-webkit-app-region:no-drag] flex min-w-0 items-center gap-2 text-sm"
      >
        {crumbs ? (
          <>
            {crumbs.prefix.map((segment) => (
              <span
                key={
                  segment.id ??
                  (segment.spaceId ? `space:${segment.spaceId}` : `section:${segment.label}`)
                }
                className="inline-flex min-w-0 items-center gap-2"
              >
                {segment.spaceId ? (
                  <Link
                    to="/spaces/$spaceId"
                    params={{ spaceId: segment.spaceId }}
                    search={silanEnvironmentSearch(explicitEnvironmentId)}
                    className="inline-flex min-w-0 items-center gap-2 rounded-sm text-muted-foreground outline-hidden hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  >
                    {segment.monogram ? (
                      <SilanSpaceSeal
                        space={{
                          id: segment.spaceId,
                          title: segment.label,
                          monogram: segment.monogram,
                        }}
                        size="sm"
                      />
                    ) : null}
                    <span className="max-w-44 truncate">{segment.label}</span>
                  </Link>
                ) : segment.id ? (
                  <button
                    type="button"
                    onClick={() => onSelectAncestor(segment.id!)}
                    className="max-w-40 cursor-pointer truncate rounded-sm text-muted-foreground outline-hidden hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  >
                    {segment.label}
                  </button>
                ) : (
                  <span className="max-w-44 truncate text-muted-foreground">{segment.label}</span>
                )}
                <span aria-hidden="true" className="text-muted-foreground/60">
                  /
                </span>
              </span>
            ))}
            <span className="truncate font-medium text-foreground">{crumbs.currentTitle}</span>
          </>
        ) : (
          <span className="font-medium text-foreground">{gt("Notes")}</span>
        )}
      </nav>

      <span className="flex-1" />

      {page ? (
        <div className="[-webkit-app-region:no-drag] flex shrink-0 items-center gap-2.5">
          {isSilanWriting ? (
            <span
              data-testid="silan-notes-writing-status"
              className="inline-flex items-center gap-1.5 text-xs text-silan-ochre-foreground"
            >
              <span aria-hidden="true" className="size-1.5 rounded-full bg-silan-ochre" />
              <span>{gt("Silan is writing", { $context: "silan notes live writing" })}</span>
              <span aria-hidden="true">·</span>
              <InlineButton tone="default" onClick={onStopSilanWriting}>
                {gt("Stop")}
              </InlineButton>
            </span>
          ) : unreviewedCount > 0 ? (
            <div
              data-testid="silan-notes-review-pill"
              data-silan-notes-rev-pill=""
              className="inline-flex h-7.5 items-center gap-2 rounded-full px-3 text-xs"
            >
              <span>
                {gt("Silan edited {count} sections", {
                  count: unreviewedCount,
                  $context: "silan notes review pill count",
                })}
              </span>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                onClick={onNextSilanEdit}
                className="cursor-pointer font-medium hover:underline focus-visible:underline focus-visible:outline-hidden"
              >
                {gt("Next ↓", { $context: "silan notes review pill next" })}
              </button>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                onClick={onKeepAllSilanEdits}
                className="cursor-pointer font-medium hover:underline focus-visible:underline focus-visible:outline-hidden"
              >
                {gt("Keep all", { $context: "silan notes review pill keep all" })}
              </button>
            </div>
          ) : null}
          {activeSpace === null && canWrite && spaces.length > 0 ? (
            <Menu>
              <MenuTrigger
                render={<InlineButton tone="muted" data-testid="silan-notes-topbar-move-space" />}
              >
                {gt("Move to space…", { $context: "silan notes move to space" })}
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuGroup>
                  <MenuGroupLabel>
                    {gt("Spaces", { $context: "silan notes spaces group" })}
                  </MenuGroupLabel>
                  {spaces.map((space) => (
                    <MenuItem key={space.id} onClick={() => onMoveToSpace(space.id)}>
                      <SilanSpaceSeal space={space} size="xs" />
                      <span className="truncate">{space.title}</span>
                    </MenuItem>
                  ))}
                </MenuGroup>
              </MenuPopup>
            </Menu>
          ) : null}
          <InlineButton tone="default" onClick={onDiscussWithHer}>
            {gt("Discuss with Silan", { $context: "silan notes topbar discuss" })}
          </InlineButton>
          {/* Version History Popover */}
          <Popover>
            <Tooltip>
              <TooltipTrigger
                render={
                  <PopoverTrigger
                    render={
                      <Button
                        size="icon-sm"
                        variant="ghost-muted"
                        aria-label={gt("Version history")}
                      />
                    }
                  />
                }
              >
                <ClockIcon strokeWidth={1.5} />
              </TooltipTrigger>
              <TooltipPopup side="bottom">{gt("Version history")}</TooltipPopup>
            </Tooltip>
            <PopoverPopup align="end" width="sm">
              <div className="flex flex-col gap-2">
                <div className="text-xs font-medium text-foreground">{gt("Version history")}</div>
                {historyEntries.length === 0 ? (
                  <p className="text-xs text-muted-foreground">{gt("No version history")}</p>
                ) : (
                  <ul className="flex max-h-64 flex-col gap-1 overflow-y-auto">
                    {historyEntries.map((entry) => (
                      <li
                        key={entry.revision}
                        className="flex items-center justify-between gap-2 px-1 py-1.5 text-xs"
                      >
                        <div className="min-w-0">
                          <span className="font-medium text-foreground">
                            {entry.author.actor === "silan" ? "Silan" : gt("You")}
                          </span>
                          <span className="ms-1.5 text-muted-foreground">· v{entry.revision}</span>
                        </div>
                        <span
                          data-silan-mono=""
                          className="shrink-0 text-xs font-normal text-muted-foreground tabular-nums"
                        >
                          {formatShortSilanMonthDay(entry.createdAt)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </PopoverPopup>
          </Popover>

          {/* Right-panel Silan chat toggle */}
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-sm"
                  variant={sideChatOpen ? "secondary" : "ghost-muted"}
                  aria-label={gt("Side chat")}
                  aria-pressed={sideChatOpen}
                  onClick={onToggleSideChat}
                />
              }
            >
              <PanelRightIcon strokeWidth={1.5} />
            </TooltipTrigger>
            <TooltipPopup side="bottom">{gt("Side chat")}</TooltipPopup>
          </Tooltip>

          {markdownCopied ? (
            <span
              role="status"
              data-testid="silan-notes-copied-status"
              className="inline-flex items-center gap-1 text-xs font-medium text-silan-ok-foreground"
            >
              <CheckIcon aria-hidden="true" className="size-3.5" strokeWidth={1.5} />
              <span>{gt("Copied")}</span>
            </span>
          ) : null}

          {/* Page Actions Menu */}
          <Menu>
            <Tooltip>
              <TooltipTrigger
                render={
                  <MenuTrigger
                    render={
                      <Button
                        size="icon-sm"
                        variant="ghost-muted"
                        aria-label={gt("More note actions")}
                      />
                    }
                  />
                }
              >
                <EllipsisIcon strokeWidth={1.5} />
              </TooltipTrigger>
              <TooltipPopup side="bottom">{gt("More")}</TooltipPopup>
            </Tooltip>
            <MenuPopup align="end">
              <MenuItem disabled={!canWrite} onClick={onFocusTitle}>
                {gt("Rename")}
              </MenuItem>
              <MenuItem disabled={!canWrite} onClick={onCreateSubpage}>
                {gt("New subpage")}
              </MenuItem>
              <MenuItem disabled={!canWrite} onClick={onTogglePin}>
                {notePinLabel}
              </MenuItem>
              <MenuSub>
                <MenuSubTrigger disabled={!canWrite}>
                  {gt("Move to space…", { $context: "silan notes move to space" })}
                </MenuSubTrigger>
                <MenuSubPopup>
                  {spaces.length > 0 ? (
                    <MenuGroup>
                      <MenuGroupLabel>
                        {gt("Spaces", { $context: "silan notes spaces group" })}
                      </MenuGroupLabel>
                      {spaces.map((space) => (
                        <MenuItem key={space.id} onClick={() => onMoveToSpace(space.id)}>
                          <SilanSpaceSeal space={space} size="xs" />
                          <span className="truncate">{space.title}</span>
                          {activeSpace?.id === space.id ? (
                            <CheckIcon className="ms-auto size-3.5 text-primary" />
                          ) : null}
                        </MenuItem>
                      ))}
                    </MenuGroup>
                  ) : null}
                  {spaces.length > 0 ? <MenuSeparator /> : null}
                  <MenuItem onClick={() => onMoveToSpace(null)}>
                    <span className="truncate">{otherLabel}</span>
                    {activeSpace === null ? (
                      <CheckIcon className="ms-auto size-3.5 text-primary" />
                    ) : null}
                  </MenuItem>
                </MenuSubPopup>
              </MenuSub>
              <MenuItem disabled={!canWrite} onClick={onToggleReadOnly}>
                {pageSummary?.readOnly ? gt("Unlock note") : gt("Lock as read-only")}
              </MenuItem>
              <MenuItem onClick={onCopyMarkdown}>
                {markdownCopied ? (
                  <>
                    <CheckIcon
                      aria-hidden="true"
                      className="size-3.5 text-silan-ok-foreground"
                      strokeWidth={1.5}
                    />
                    <span>{gt("Copied")}</span>
                  </>
                ) : (
                  gt("Copy as Markdown")
                )}
              </MenuItem>
              <MenuSeparator />
              <MenuItem
                disabled={!canWrite || pageSummary?.lifecycle === "archived"}
                onClick={onArchive}
              >
                {gt("Archive")}
              </MenuItem>
              <MenuItem
                variant="destructive"
                disabled={!canWrite || pageSummary?.lifecycle === "trashed"}
                onClick={onTrash}
              >
                {gt("Delete")}
              </MenuItem>
            </MenuPopup>
          </Menu>
        </div>
      ) : null}
    </header>
  );
}

function SilanNoteToc({
  entries,
  viewportRef,
}: {
  readonly entries: readonly SilanNoteTocEntry[];
  readonly viewportRef: RefObject<HTMLDivElement | null>;
}) {
  const gt = useGT();
  const [activeId, setActiveId] = useState<string>(entries[0]?.id ?? "__title__");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Track active heading while scrolling the note viewport.
  useEffect(() => {
    const scroller = viewportRef.current;
    if (!scroller || entries.length === 0) return;

    let frame = 0;
    const measure = () => {
      frame = 0;
      const scrollerTop = scroller.getBoundingClientRect().top + 96;
      let current = entries[0]?.id ?? "__title__";
      for (const entry of entries) {
        if (entry.id === "__title__") continue;
        const el = scroller.querySelector<HTMLElement>(
          `.block[data-block-id="${CSS.escape(entry.id)}"]`,
        );
        if (el && el.getBoundingClientRect().top <= scrollerTop) {
          current = entry.id;
        }
      }
      setActiveId(current);
    };

    const onScroll = () => {
      if (!frame) frame = window.requestAnimationFrame(measure);
    };

    measure();
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [entries, viewportRef]);

  return (
    <aside
      aria-label={gt("On this page", { $context: "silan notes toc" })}
      data-testid="silan-note-toc"
      className="sticky top-11 hidden w-42 shrink-0 flex-col gap-1.5 bg-background pt-11 pr-4 text-xs text-muted-foreground xl:flex"
    >
      <div className="mb-0.5 text-xs text-muted-foreground/80">
        {gt("On this page", { $context: "silan notes toc" })}
      </div>
      {entries.map((entry) => {
        const isCurrent = entry.id === activeId;
        return (
          <button
            key={entry.id}
            type="button"
            aria-current={isCurrent ? "location" : undefined}
            style={{
              paddingInlineStart: `${10 + Math.max(0, entry.level - 1) * 8}px`,
            }}
            onClick={() => {
              const scroller = viewportRef.current;
              if (!scroller) return;
              const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
              if (entry.id === "__title__") {
                scroller.scrollTo({ top: 0, behavior: still ? "auto" : "smooth" });
              } else {
                const target = scroller.querySelector<HTMLElement>(
                  `.block[data-block-id="${CSS.escape(entry.id)}"]`,
                );
                target?.scrollIntoView({ block: "start", behavior: still ? "auto" : "smooth" });
              }
              setActiveId(entry.id);
            }}
            className={cn(
              "cursor-pointer truncate border-s-2 py-0.5 text-start transition-colors outline-hidden",
              isCurrent
                ? "border-primary font-medium text-foreground"
                : "border-border text-muted-foreground hover:text-foreground",
            )}
          >
            {entry.text}
          </button>
        );
      })}
    </aside>
  );
}

function NotesPanelCompactToolbar({
  pageId,
  pages,
  choosePage,
  canWrite,
  onRefresh,
}: {
  pageId: SilanWorkObjectId | null;
  pages: { id: string; label: string }[];
  choosePage: (id: string) => void;
  canWrite: boolean;
  onRefresh: () => void;
}) {
  const gt = useGT();
  const { createPage } = useWorkspace();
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
    </div>
  );
}
