import { useRouter } from "@tanstack/react-router";
import { RegistryContext } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import type {
  SilanConversation as Conversation,
  SilanConversationId,
  SilanObjectRef,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import type { SilanMemoryEntry } from "@t3tools/contracts/silan/memory";
import type { SilanFindNotePagesResult, SilanNotePage } from "@t3tools/contracts/silan/notes";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react";
import { useContext, useEffect, useState, type RefObject } from "react";

import { useRightPanelStore } from "../../../rightPanelStore";
import { navigateToSilanCompanion } from "../../shell/silanCompanionNavigation";
import { silanEnvironmentSearch } from "../../shell/silanSearch";
import { rememberSilanRouteSelection } from "../../shell/silanShellState";
import { silan, silanDrafts } from "../../../state/silan";
import {
  clearAttachedNoteMention,
  detectSilanComposerTrigger,
  reconcileComposerMentionsOnTextChange,
  removeComposerMention,
} from "../../../components/silan/SilanConversation.logic";
import type { SilanComposerPopoverKind } from "../../../components/silan/SilanComposerPillControls";
import type { ComposerMenuOption, ComposerSelectedMention } from "../types";
import {
  buildComposerMentionMenuData,
  extractMentionedBotIds,
  type ComposerMentionGroup,
} from "./composerMentions.logic";

export function useComposerMentions({
  environmentId,
  conversationId,
  explicitEnvironmentId,
  draft,
  noteReference,
  openPopover,
  notes,
  bots,
  memories,
  conversation,
  draftSpaceId,
  textareaRef,
  onNewTopic,
  onDraftBot,
  onOpenNotes,
}: {
  readonly environmentId: EnvironmentId;
  readonly conversationId: SilanConversationId | null;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly draft: { readonly text: string };
  readonly noteReference: SilanObjectRef | null;
  readonly openPopover: SilanComposerPopoverKind;
  readonly notes: ReadonlyArray<SilanNotePage>;
  readonly bots: ReadonlyArray<import("@t3tools/contracts/silan/bots").SilanBotRosterEntry>;
  readonly memories: ReadonlyArray<SilanMemoryEntry>;
  readonly conversation: Conversation | null;
  readonly draftSpaceId: SilanSpaceId | null;
  readonly textareaRef: RefObject<HTMLTextAreaElement | null>;
  readonly onNewTopic: () => void;
  readonly onDraftBot?: (() => void) | undefined;
  readonly onOpenNotes: () => void;
}) {
  const gt = useGT();
  const router = useRouter();
  const registry = useContext(RegistryContext);
  const [caretOffset, setCaretOffset] = useState(0);
  const [dismissedTriggerKey, setDismissedTriggerKey] = useState<string | null>(null);
  const [activeOptionIndex, setActiveOptionIndex] = useState(0);
  const [selectedMentions, setSelectedMentions] = useState<ReadonlyArray<ComposerSelectedMention>>(
    [],
  );

  const rawTrigger = detectSilanComposerTrigger(draft.text, caretOffset);
  const triggerKey = rawTrigger
    ? `${rawTrigger.mode}:${rawTrigger.replaceStart}:${rawTrigger.query}`
    : null;
  const activeTrigger =
    openPopover === null && rawTrigger && triggerKey !== dismissedTriggerKey ? rawTrigger : null;

  const findPagesCommand = silan.notes?.findPages;
  const mentionQuery = activeTrigger?.mode === "mention" ? activeTrigger.query.trim() : "";
  const ftsMentionKey =
    findPagesCommand !== undefined && mentionQuery.length > 0
      ? `${environmentId}\0${mentionQuery}`
      : "";
  const [ftsMentionState, setFtsMentionState] = useState<{
    readonly key: string;
    readonly pages: ReadonlyArray<SilanFindNotePagesResult["pages"][number]>;
  }>({ key: "", pages: [] });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Debounces server FTS5 note search for @ mention completion beyond locally loaded pages.
  useEffect(() => {
    if (!ftsMentionKey || !findPagesCommand) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void runAtomCommand(
        registry,
        findPagesCommand,
        {
          environmentId,
          input: { query: mentionQuery, limit: 12 },
        },
        { reportFailure: false },
      )
        .then((res) => {
          if (cancelled) return;
          setFtsMentionState({
            key: ftsMentionKey,
            pages: AsyncResult.isSuccess(res) ? res.value.pages : [],
          });
        })
        .catch(() => {
          if (cancelled) return;
          setFtsMentionState({ key: ftsMentionKey, pages: [] });
        });
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [environmentId, findPagesCommand, ftsMentionKey, mentionQuery, registry]);

  const ftsMentionNotes = ftsMentionState.key === ftsMentionKey ? ftsMentionState.pages : [];

  const replaceTriggerToken = (replacement: string) => {
    if (!activeTrigger) return;
    const before = draft.text.slice(0, activeTrigger.replaceStart);
    const after = draft.text.slice(activeTrigger.replaceEnd);
    const nextText = `${before}${replacement}${after}`;
    silanDrafts.setText(registry, environmentId, conversationId, nextText);
    const nextCaret = before.length + replacement.length;
    setCaretOffset(nextCaret);
    setDismissedTriggerKey(null);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextCaret, nextCaret);
      }
    });
  };

  const menuData: {
    readonly groups: ReadonlyArray<ComposerMentionGroup>;
    readonly options: ReadonlyArray<ComposerMenuOption>;
  } = (() => {
    if (!activeTrigger) return { groups: [], options: [] };
    const q = activeTrigger.query.trim().toLowerCase();
    if (activeTrigger.mode === "slash") {
      const actions: ComposerMenuOption[] = [
        {
          kind: "slash",
          id: "slash:new",
          action: "new",
          label: gt("New topic"),
          kindLabel: "/new",
        },
        {
          kind: "slash",
          id: "slash:draft-bot",
          action: "draft-bot",
          label: gt("Draft a Bot…"),
          kindLabel: "/bot",
        },
        {
          kind: "slash",
          id: "slash:remembers",
          action: "remembers",
          label: gt("Memory", { $context: "silan slash command" }),
          kindLabel: "/remembers",
        },
        {
          kind: "slash",
          id: "slash:needs-you",
          action: "needs-you",
          label: gt("Pending"),
          kindLabel: "/inbox",
        },
        {
          kind: "slash",
          id: "slash:notes",
          action: "notes",
          label: gt("Open Notes panel"),
          kindLabel: "/notes",
        },
      ];
      return {
        groups: [],
        options: actions.filter(
          (item) =>
            !q || item.label.toLowerCase().includes(q) || item.kindLabel.toLowerCase().includes(q),
        ),
      };
    }

    return buildComposerMentionMenuData({
      query: activeTrigger.query,
      notes,
      ftsNotes: ftsMentionNotes,
      bots,
      memories,
      labels: {
        noteKind: gt("Note", { $context: "silan mention kind" }),
        botKind: gt("Bot"),
        memoryKind: gt("Memory", { $context: "silan mention kind" }),
        notesHeading: gt("Notes", { $context: "silan mention group heading" }),
        botsHeading: gt("Bots", { $context: "silan mention group heading" }),
        memoriesHeading: gt("Memories", { $context: "silan mention group heading" }),
      },
    });
  })();
  const menuOptions = menuData.options;
  const mentionGroups = menuData.groups;

  const clampedOptionIndex =
    menuOptions.length > 0 ? Math.min(activeOptionIndex, menuOptions.length - 1) : 0;

  function applyMenuOption(option: ComposerMenuOption) {
    if (option.kind === "slash") {
      replaceTriggerToken("");
      switch (option.action) {
        case "new":
          onNewTopic();
          return;
        case "draft-bot":
          if (onDraftBot) {
            onDraftBot();
            return;
          }
          rememberSilanRouteSelection({
            explicitEnvironmentId,
            resolvedEnvironmentId: environmentId,
            conversationId: conversationId ?? undefined,
          });
          const draftTargetSpaceId = conversation?.spaceId ?? draftSpaceId;
          navigateToSilanCompanion(
            router,
            {
              kind: "botHub",
              flow: "draft",
              ...(draftTargetSpaceId ? { spaceId: draftTargetSpaceId } : {}),
            },
            explicitEnvironmentId,
          );
          return;
        case "remembers":
          rememberSilanRouteSelection({
            explicitEnvironmentId,
            resolvedEnvironmentId: environmentId,
            conversationId: conversationId ?? undefined,
          });
          void router.navigate({
            to: "/her",
            search: silanEnvironmentSearch(explicitEnvironmentId),
          });
          return;
        case "needs-you":
          rememberSilanRouteSelection({
            explicitEnvironmentId,
            resolvedEnvironmentId: environmentId,
            conversationId: conversationId ?? undefined,
          });
          void router.navigate({
            to: "/inbox",
            search: silanEnvironmentSearch(explicitEnvironmentId),
          });
          return;
        case "notes":
          onOpenNotes();
          return;
      }
    }
    if (option.kind === "note") {
      const token = `《${option.label}》`;
      replaceTriggerToken(`${token} `);
      useRightPanelStore.getState().updateSilanNotesPanel(environmentId, {
        pageId: option.pageId,
        reference: { kind: "note", objectId: option.pageId },
      });
      setSelectedMentions((prev) =>
        prev.some((m) => m.key === option.id)
          ? prev
          : [...prev, { key: option.id, label: option.label, token, noteId: option.pageId }],
      );
      return;
    }
    if (option.kind === "bot") {
      const token = `@${option.label}`;
      replaceTriggerToken(`${token} `);
      setSelectedMentions((prev) =>
        prev.some((m) => m.key === option.id)
          ? prev
          : [...prev, { key: option.id, label: token, token, botId: option.botId }],
      );
      return;
    }
    replaceTriggerToken(`${option.label} `);
    setSelectedMentions((prev) =>
      prev.some((m) => m.key === option.id)
        ? prev
        : [...prev, { key: option.id, label: option.label, token: option.label }],
    );
  }

  const visibleMentions = selectedMentions.filter((mention) => draft.text.includes(mention.token));
  const mentionedBotIds = extractMentionedBotIds(draft.text, selectedMentions);
  const clearMentions = () => setSelectedMentions([]);
  const syncMentionsWithText = (nextText: string) => {
    if (selectedMentions.length === 0) return;
    const reconciled = reconcileComposerMentionsOnTextChange({
      nextText,
      selectedMentions,
      noteReference,
    });
    if (reconciled.nextMentions.length !== selectedMentions.length) {
      setSelectedMentions(reconciled.nextMentions);
    }
    if (reconciled.noteReferenceChanged) {
      useRightPanelStore
        .getState()
        .updateSilanNotesPanel(environmentId, { reference: reconciled.nextNoteReference });
    }
  };
  const removeMention = (mention: ComposerSelectedMention) => {
    const removed = removeComposerMention({
      text: draft.text,
      mention,
      selectedMentions,
      noteReference,
    });
    silanDrafts.setText(registry, environmentId, conversationId, removed.nextText);
    setSelectedMentions(removed.nextMentions);
    if (removed.noteReferenceChanged) {
      useRightPanelStore
        .getState()
        .updateSilanNotesPanel(environmentId, { reference: removed.nextNoteReference });
    }
  };
  const clearAttachedNote = (attachedNote: SilanObjectRef) => {
    const cleared = clearAttachedNoteMention({
      text: draft.text,
      attachedNote,
      selectedMentions,
    });
    if (cleared.nextText !== draft.text) {
      silanDrafts.setText(registry, environmentId, conversationId, cleared.nextText);
    }
    if (cleared.nextMentions.length !== selectedMentions.length) {
      setSelectedMentions(cleared.nextMentions);
    }
    useRightPanelStore
      .getState()
      .updateSilanNotesPanel(environmentId, { reference: cleared.nextNoteReference });
  };

  return {
    activeTrigger,
    triggerKey,
    menuOptions,
    mentionGroups,
    clampedOptionIndex,
    visibleMentions,
    mentionedBotIds,
    applyMenuOption,
    syncMentionsWithText,
    removeMention,
    clearAttachedNote,
    clearMentions,
    setActiveOptionIndex,
    setCaretOffset,
    setDismissedTriggerKey,
  };
}
