import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import { SilanObjectRef } from "@t3tools/contracts/silan/notes";
import { pageName } from "@t3tools/notes/core/block-tree";
import { createId } from "@t3tools/notes/core/ids";
import { markdownToBlockTree } from "@t3tools/notes/editor/adapters";
import { appendFragment } from "@t3tools/notes/editor/editor-commands";
import { blockWrites } from "@t3tools/notes/model/actions";
import { AsyncResult } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { FileTextIcon } from "lucide-react";
import { useContext, useRef, useState, useSyncExternalStore } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { type SilanChatSurface, useRightPanelStore } from "../../rightPanelStore";
import { silan } from "../../state/silan";
import { createChatCanvasStore } from "../chat/canvasStore";
import { PopoverCreateHandle } from "../ui/popover";
import { SilanEnvironmentView, silanEnvironmentSelectionAtom } from "./SilanConversation";

const validObjectRef = Schema.is(SilanObjectRef);
const validWorkObjectId = Schema.is(SilanWorkObjectId);

export default function SilanChatSurfacePanel({
  hostRef,
  environmentId,
  surface,
}: {
  readonly hostRef: ScopedThreadRef;
  readonly environmentId: EnvironmentId;
  readonly surface: SilanChatSurface;
}) {
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const selection = useAtomValue(silanEnvironmentSelectionAtom(environmentId));
  const mattersSupported = useAtomValue(silan.mattersCapability(environmentId));
  const memorySupported = useAtomValue(silan.memoryCapability(environmentId));
  const understandingSupported = useAtomValue(silan.understandingCapability(environmentId));
  const notesSupported = useAtomValue(silan.notesCapability(environmentId));
  const canWriteNotes = useAtomValue(silan.notes.mutate.permissionAtom(environmentId));
  const botRosterResult = useAtomValue(silan.botRosterAtom(environmentId));
  const allBots = AsyncResult.isSuccess(botRosterResult) ? botRosterResult.value.bots : [];

  const editor = silan.notes.editor(registry, environmentId);
  const workspace = useSyncExternalStore(editor.subscribe, editor.getState, editor.getState);
  const notesPanel = useRightPanelStore((store) => store.silanNotesByEnvironment[environmentId]);

  const [canvasStore] = useState(() => createChatCanvasStore());
  const [topicDetailsPopoverHandle] = useState(() => PopoverCreateHandle());
  const topicDetailsAnchorRef = useRef<Element | null>(null);

  const contextPageId =
    surface.notePageId && validWorkObjectId(surface.notePageId) ? surface.notePageId : null;
  const fallbackPageId =
    notesPanel?.pageId && validWorkObjectId(notesPanel.pageId) ? notesPanel.pageId : null;
  const targetWritePageId = contextPageId ?? fallbackPageId;
  const contextPage = contextPageId ? workspace.pages[contextPageId] : undefined;
  const contextTitle = (contextPage ? pageName(contextPage).trim() : "") || gt("Untitled");
  const hasBlockSelection = Boolean(surface.noteBlockIds && surface.noteBlockIds.length > 0);

  const noteReference: SilanObjectRef | null = (() => {
    if (!contextPageId) return null;
    const candidate = {
      kind: "note" as const,
      objectId: contextPageId,
      ...(hasBlockSelection ? { blockIds: surface.noteBlockIds } : {}),
    };
    return validObjectRef(candidate) ? candidate : null;
  })();

  const handleSelectConversation = useStableCallback(
    async (
      _envId: EnvironmentId,
      nextConversationId?: import("@t3tools/contracts/silan/domain").SilanConversationId,
    ) => {
      if (!nextConversationId) return;
      useRightPanelStore
        .getState()
        .bindSilanChatConversation(hostRef, surface.id, nextConversationId);
    },
  );

  const handleWriteReplyToNote = useStableCallback((markdown: string) => {
    if (!targetWritePageId || !canWriteNotes) return;
    const targetPage = editor.getState().pages[targetWritePageId];
    if (!targetPage || targetPage.archived || !editor.canEdit(targetWritePageId)) return;
    const fragment = markdownToBlockTree(markdown, () => createId("block"));
    if (Object.keys(fragment.by_id).length === 0) return;
    const blockMutations = appendFragment(targetPage.block_tree, fragment);
    if (blockMutations.length === 0) return;
    const author = { id: environmentId, name: environmentId };
    editor.commit(blockWrites(targetWritePageId, blockMutations, author));
    useRightPanelStore.getState().updateSilanNotesPanel(environmentId, {
      pageId: targetWritePageId,
    });
  });

  const targetWritePage = targetWritePageId ? workspace.pages[targetWritePageId] : undefined;
  const canWriteToActiveNote = Boolean(
    targetWritePageId &&
    targetWritePage &&
    !targetWritePage.archived &&
    canWriteNotes &&
    editor.canEdit(targetWritePageId),
  );

  return (
    <div
      data-testid="silan-chat-surface"
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background"
    >
      {contextPageId ? (
        <div
          data-testid="silan-chat-note-context-bar"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 px-3 py-1.5"
        >
          <button
            type="button"
            onClick={() => {
              useRightPanelStore.getState().updateSilanNotesPanel(environmentId, {
                pageId: contextPageId,
              });
            }}
            className="inline-flex h-6 max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md bg-silan-mist px-2 text-xs leading-4 text-foreground ring-1 ring-border/75 ring-inset outline-none hover:bg-silan-row focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            <FileTextIcon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
            <span className="truncate">
              {hasBlockSelection
                ? gt("{title} · Selected excerpt", {
                    title: contextTitle,
                    $context: "silan side chat note selection context chip",
                  })
                : contextTitle}
            </span>
          </button>
          <button
            type="button"
            onClick={() =>
              useRightPanelStore.getState().clearSilanChatNoteContext(hostRef, surface.id)
            }
            className="shrink-0 cursor-pointer rounded px-1.5 py-0.5 text-2xs leading-3.75 text-muted-foreground outline-none hover:bg-silan-row hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
          >
            {gt("Clear", { $context: "silan side chat clear note context" })}
          </button>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {selection.status !== "select-environment" ? (
          <SilanEnvironmentView
            selection={selection}
            environmentId={environmentId}
            conversationId={surface.conversationId ?? null}
            draftSpaceId={null}
            hostRef={hostRef}
            canvasStore={canvasStore}
            topicDetailsAnchorRef={topicDetailsAnchorRef}
            topicDetailsPopoverHandle={topicDetailsPopoverHandle}
            detailsCardMode="popover"
            forceDetailsPopover
            select={handleSelectConversation}
            panel={null}
            closePanel={() => {}}
            mattersSupported={mattersSupported}
            memorySupported={memorySupported}
            understandingSupported={understandingSupported}
            notesSupported={notesSupported}
            noteReference={noteReference}
            pinnedNoteId={null}
            onOpenNotes={(pageId) => {
              if (pageId) {
                useRightPanelStore.getState().updateSilanNotesPanel(environmentId, { pageId });
              }
            }}
            onOpenWorkInPanel={() => {}}
            topicBots={[]}
            allBots={allBots}
            activeGroup={null}
            embeddedInPanel
            onWriteReplyToNote={canWriteToActiveNote ? handleWriteReplyToNote : undefined}
          />
        ) : null}
      </div>
    </div>
  );
}
