import { useRouter } from "@tanstack/react-router";
import { RegistryContext } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import type {
  SilanConversation as Conversation,
  SilanConversationId,
  SilanMemory,
  SilanObjectRef,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import { useGT } from "gt-react";
import { useContext, useState, type RefObject } from "react";

import { useRightPanelStore } from "../../../rightPanelStore";
import { navigateToSilanCompanion } from "../../shell/silanCompanionNavigation";
import { silanEnvironmentSearch } from "../../shell/silanNavigation";
import { rememberSilanRouteSelection } from "../../shell/silanShellState";
import { silanDrafts } from "../../../state/silan";
import {
  clearAttachedNoteMention,
  detectSilanComposerTrigger,
  formatShortSilanMonthDay,
  reconcileComposerMentionsOnTextChange,
  removeComposerMention,
  shortenSilanMemoryLabel,
} from "../../../components/silan/SilanConversation.logic";
import type { SilanComposerPopoverKind } from "../../../components/silan/SilanComposerPillControls";
import type { ComposerMenuOption, ComposerSelectedMention } from "../types";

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
  readonly memories: ReadonlyArray<SilanMemory>;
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

  const menuOptions: ReadonlyArray<ComposerMenuOption> = (() => {
    if (!activeTrigger) return [];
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
          label: gt("Ask Silan to draft a bot…"),
          kindLabel: "/bot",
        },
        {
          kind: "slash",
          id: "slash:remembers",
          action: "remembers",
          label: gt("What she remembers", { $context: "silan slash command" }),
          kindLabel: "/remembers",
        },
        {
          kind: "slash",
          id: "slash:needs-you",
          action: "needs-you",
          label: gt("Needs you"),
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
      return actions.filter(
        (item) =>
          !q || item.label.toLowerCase().includes(q) || item.kindLabel.toLowerCase().includes(q),
      );
    }

    const options: ComposerMenuOption[] = [];
    for (const page of notes) {
      const title = page.title.trim();
      if (!title) continue;
      if (q && !title.toLowerCase().includes(q)) continue;
      options.push({
        kind: "note",
        id: `note:${page.id}`,
        pageId: page.id,
        label: title,
        kindLabel: gt("Note", { $context: "silan mention kind" }),
      });
      if (options.length >= 4) break;
    }

    for (const bot of bots) {
      if (bot.lifecycle !== "active") continue;
      if (q && !bot.name.toLowerCase().includes(q) && !bot.summary.toLowerCase().includes(q)) {
        continue;
      }
      options.push({
        kind: "bot",
        id: `bot:${bot.id}`,
        botId: bot.id,
        label: bot.name,
        kindLabel: gt("Bot"),
        avatar: {
          seed: bot.avatar.seed,
          title: bot.name,
          summary: bot.summary,
          runnerInstanceId: bot.defaultRunner.instanceId,
        },
      });
      if (options.length >= 6) break;
    }

    for (const memory of memories) {
      if (memory.status !== "active") continue;
      if (q && !memory.text.toLowerCase().includes(q)) continue;
      const shortLabel = shortenSilanMemoryLabel(
        memory.text,
        formatShortSilanMonthDay(memory.createdAt),
      );
      options.push({
        kind: "memory",
        id: `memory:${memory.id}`,
        label: shortLabel,
        kindLabel: gt("Memory", { $context: "silan mention kind" }),
      });
      if (options.length >= 8) break;
    }

    return options.slice(0, 6);
  })();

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
          : [...prev, { key: option.id, label: token, token }],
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
    clampedOptionIndex,
    visibleMentions,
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
