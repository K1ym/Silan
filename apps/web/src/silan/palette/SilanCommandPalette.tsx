import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { applySilanMutation } from "@t3tools/client-runtime/state/silan";
import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanConversation, SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { decodeMsg, T, useGT, useLocale, useMessages } from "gt-react";
import {
  ArrowRightIcon,
  BookIcon,
  BotIcon,
  ChevronRightIcon,
  FileTextIcon,
  InboxIcon,
  MessageCircleIcon,
  MessageSquareIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  SquarePenIcon,
  UsersIcon,
} from "lucide-react";
import { useContext, useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";

import type { CommandPaletteOpenIntent } from "../../components/CommandPalette.logic";
import {
  SETTINGS_SECTION_LABELS,
  settingsForThisPlatform,
} from "../../components/settings/settingsSearch";
import { useAvailableSettingsSearchItems } from "../../components/settings/useAvailableSettingsSearchItems";
import { toastManager } from "../../components/ui/toast";
import { cn, randomUUID } from "../../lib/utils";
import { silanTopicPanelRef, useRightPanelStore } from "../../rightPanelStore";
import { useEnvironmentQuery } from "../../state/query";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSilanBotWorkspace } from "../bots/botOperations";
import { openFeedbackDialog } from "../feedback/feedbackDialogStore";
import { SilanBotAvatar } from "../bots/SilanBotAvatar";
import { silanOwnerUnderstandingQueryAtom } from "../her/silanHerQueries";
import { GlideMenu } from "../settings/GlideMenu";
import { parseActiveSilanSpaceId } from "../shell/silanCompanionNavigation";
import {
  focusSilanComposer,
  rememberSilanRouteSelection,
  setSilanActivePanel,
  useSilanShellEnvironmentState,
} from "../shell/silanShellState";
import { SilanSpaceSeal } from "../spaces/SilanSpaceSeal";
import { useSilanSpaces } from "../spaces/silanSpacesQuery";
import {
  buildSilanPaletteMoveGroups,
  buildSilanPaletteSearchGroups,
  cycleSilanPaletteScope,
  SILAN_PALETTE_SCOPES,
  splitSearchHighlightSegments,
  type SilanPaletteGroup,
  type SilanPaletteRow,
  type SilanPaletteScope,
  type SilanPaletteSettingsCandidate,
} from "./silanPalette.logic";
import { mutateSilanSpaceCommand, setSilanConversationSpaceCommand } from "./silanPaletteCommands";
import "./silanPalette.css";
import { openSilanNote, silanEnvironmentSearch, silanHomeSearch } from "../shell/silanNavigation";

type PaletteSubmode = "search" | "move" | "create-space" | "create-and-move";

const noPermissionAtom = Atom.make(false);
const emptySilanConversationsStateAtom = Atom.make<{
  readonly conversations: ReadonlyArray<SilanConversation>;
}>({
  conversations: [],
});

function HighlightedText({ text, query }: { readonly text: string; readonly query: string }) {
  const segments = splitSearchHighlightSegments(text, query);
  return (
    <>
      {segments.map((segment) =>
        segment.matched ? (
          <mark
            key={`${segment.offset}:m`}
            data-silan-palette-mark=""
            className="bg-transparent font-medium text-primary"
          >
            {segment.text}
          </mark>
        ) : (
          <span key={`${segment.offset}:t`}>{segment.text}</span>
        ),
      )}
    </>
  );
}

export function SilanCommandPaletteDialog(props: {
  readonly openIntent: CommandPaletteOpenIntent | null;
  readonly setOpen: (open: boolean) => void;
  readonly escapeHandlerRef?: RefObject<(() => boolean) | null>;
}) {
  const gt = useGT();
  const locale = useLocale();
  const messages = useMessages();
  const navigate = useNavigate();
  const location = useLocation();
  const registry = useContext(RegistryContext);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const shell = useSilanShellEnvironmentState();
  const environmentId: EnvironmentId | null = shell.environmentId;
  const activeConversationId = shell.activeConversationId;
  const explicitEnvParam = shell.explicitEnvironmentId;

  const [submode, setSubmode] = useState<PaletteSubmode>("search");
  const [scope, setScope] = useState<SilanPaletteScope>("all");
  const [query, setQuery] = useState(() =>
    props.openIntent?.kind === "search" ? props.openIntent.query : "",
  );
  const [activeIndex, setActiveIndex] = useState(0);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const canMutateSpace = useAtomValue(
    environmentId === null
      ? noPermissionAtom
      : mutateSilanSpaceCommand.permissionAtom(environmentId),
  );
  const canSetConversationSpace = useAtomValue(
    environmentId === null
      ? noPermissionAtom
      : setSilanConversationSpaceCommand.permissionAtom(environmentId),
  );
  const canViewMatters = useAtomValue(
    environmentId === null ? noPermissionAtom : silan.mattersCapability(environmentId),
  );
  const canViewWork = useAtomValue(
    environmentId === null
      ? noPermissionAtom
      : (silan.workCapability?.(environmentId) ?? noPermissionAtom),
  );
  const canViewInbox = canViewWork || canViewMatters;
  const canViewMemory = useAtomValue(
    environmentId === null ? noPermissionAtom : silan.memoryCapability(environmentId),
  );
  const notesSupported = useAtomValue(
    environmentId === null ? noPermissionAtom : silan.notesCapability(environmentId),
  );
  const understandingSupported = useAtomValue(
    environmentId === null ? noPermissionAtom : silan.understandingCapability(environmentId),
  );

  const mutateSpace = useAtomCommand(mutateSilanSpaceCommand, { reportFailure: false });
  const setConversationSpace = useAtomCommand(setSilanConversationSpaceCommand, {
    reportFailure: false,
  });

  // Subscribe to conversations list while open so fresh environments populate topics.
  useEnvironmentQuery(environmentId === null ? null : silan.listAtom(environmentId));

  const silanState = useAtomValue(
    environmentId === null ? emptySilanConversationsStateAtom : silan.stateAtom(environmentId),
  );
  const conversations = silanState.conversations;

  const { spaces, refresh: refreshSpaces } = useSilanSpaces(environmentId);

  const notesQuery = useEnvironmentQuery(
    environmentId !== null && notesSupported
      ? silan.notes.list({
          environmentId,
          input: { lifecycle: "active", limit: 32 },
        })
      : null,
  );
  const notes = notesQuery.data?.pages ?? [];

  const botWorkspace = useSilanBotWorkspace(environmentId);
  const bots = botWorkspace.roster?.bots ?? [];
  const botGroups = botWorkspace.roster?.groups ?? [];

  const understandingsQuery = useEnvironmentQuery(
    environmentId !== null && understandingSupported
      ? silanOwnerUnderstandingQueryAtom({
          environmentId,
          input: { environmentId },
        })
      : null,
  );

  const waitingBySpaceId = (() => {
    const counts = new Map<SilanSpaceId, number>();
    for (const work of shell.works) {
      if (work.spaceId && work.status === "proposed") {
        counts.set(work.spaceId, (counts.get(work.spaceId) ?? 0) + 1);
      }
    }
    for (const entry of understandingsQuery.data?.entries ?? []) {
      if (
        entry.understanding.spaceId &&
        entry.understanding.status === "candidate" &&
        !entry.blocked &&
        !entry.expired
      ) {
        const sid = entry.understanding.spaceId;
        counts.set(sid, (counts.get(sid) ?? 0) + 1);
      }
    }
    return counts;
  })();

  const availableSettingsSearchItems = useAvailableSettingsSearchItems();
  const settingsCandidates: ReadonlyArray<SilanPaletteSettingsCandidate> = settingsForThisPlatform(
    availableSettingsSearchItems,
  ).map((item) => ({
    id: item.id,
    to: item.to,
    ...(item.targetId ? { targetId: item.targetId } : {}),
    sectionTitle: messages(SETTINGS_SECTION_LABELS[item.to]),
    itemTitle: messages(item.title),
    searchTerms: [
      item.title,
      SETTINGS_SECTION_LABELS[item.to],
      ...(item.searchTerms ?? []),
    ].flatMap((term) => [messages(term), decodeMsg(term)]),
  }));

  const activeConversation =
    activeConversationId === undefined
      ? null
      : (conversations.find((conv) => conv.id === activeConversationId) ?? null);

  const hasMovableConversation = Boolean(activeConversation && canSetConversationSpace);

  const groups: ReadonlyArray<SilanPaletteGroup> = (() => {
    if (submode === "move") {
      return buildSilanPaletteMoveGroups({
        rawQuery: query,
        spaces,
        currentSpaceId: activeConversation?.spaceId ?? null,
      });
    }
    if (submode === "create-space" || submode === "create-and-move") {
      return [];
    }
    return buildSilanPaletteSearchGroups({
      scope,
      rawQuery: query,
      canMutateSpace,
      hasMovableConversation,
      hasEnvironment: environmentId !== null,
      canViewInbox,
      canViewMemory,
      spaces,
      conversations,
      notes,
      bots,
      botGroups,
      settings: settingsCandidates,
      waitingBySpaceId,
    });
  })();

  const flatRows: ReadonlyArray<SilanPaletteRow> = groups.flatMap((group) => group.rows);
  const clampedActiveIndex =
    flatRows.length === 0 ? -1 : Math.min(activeIndex, flatRows.length - 1);

  const scopeLabel = (item: SilanPaletteScope): string => {
    switch (item) {
      case "all":
        return gt("All", { $context: "silan command palette scope chip" });
      case "spaces":
        return gt("Spaces", { $context: "silan command palette scope chip" });
      case "topics":
        return gt("Topics", { $context: "silan command palette scope chip" });
      case "notes":
        return gt("Notes", { $context: "silan command palette scope chip" });
      case "bots":
        return gt("Bots", { $context: "silan command palette scope chip" });
      case "settings":
        return gt("Settings", { $context: "silan command palette scope chip" });
    }
  };

  const groupHeading = (groupId: SilanPaletteGroup["id"]): string => {
    switch (groupId) {
      case "quick-actions":
        return gt("Actions");
      case "space-actions":
        return gt("Space actions");
      case "bot-actions":
        return gt("Actions");
      case "bot-templates":
        return gt("Create from template");
      case "spaces":
        return gt("Spaces");
      case "topics-notes":
        return gt("Topics & notes");
      case "bots-settings":
        return gt("Bots & settings");
      case "existing-spaces":
        return gt("Existing spaces");
      case "create-new":
        return gt("Or create new");
    }
  };

  const botStatusLabel = (status: "idle" | "work" | "wait" | "err"): string => {
    switch (status) {
      case "wait":
        return gt("Waiting", { $context: "silan palette bot status" });
      case "work":
        return gt("Working", { $context: "silan palette bot status" });
      case "err":
        return gt("Attention", { $context: "silan palette bot status" });
      case "idle":
        return gt("Idle", { $context: "silan palette bot status" });
    }
  };

  const focusInput = () => {
    inputRef.current?.focus();
  };

  const handleCreateSpace = async (rawTitle: string, bindCurrentConversation: boolean) => {
    const trimmed = rawTitle.trim();
    if (!trimmed || !environmentId || isSubmitting) return;
    setIsSubmitting(true);
    const targetConversation = bindCurrentConversation ? activeConversation : null;
    const res = await mutateSpace({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        ...(targetConversation ? { conversationId: targetConversation.id } : {}),
        change: {
          action: "create",
          title: trimmed,
          goal: trimmed,
          origin: "userStated",
          ...(targetConversation ? { bindOriginConversation: true } : {}),
        },
      },
    });
    setIsSubmitting(false);
    if (AsyncResult.isSuccess(res)) {
      if (res.value.boundConversation) {
        const stateAtom = silan.stateAtom(environmentId);
        registry.set(
          stateAtom,
          applySilanMutation(registry.get(stateAtom), {
            conversation: res.value.boundConversation,
          }),
        );
      }
      refreshSpaces();
      props.setOpen(false);
      toastManager.add({
        type: "success",
        title: bindCurrentConversation
          ? gt('Created space "{space}" and moved topic', { space: res.value.space.title })
          : gt('Created space "{space}"', { space: res.value.space.title }),
      });
      if (!bindCurrentConversation) {
        setSilanActivePanel(null);
        await navigate({
          to: "/spaces/$spaceId",
          params: { spaceId: res.value.space.id },
          search: silanEnvironmentSearch(explicitEnvParam),
        });
      }
    } else {
      toastManager.add({
        type: "error",
        title: gt("Could not create space. Please try again."),
      });
    }
  };

  const handleMoveConversationToSpace = async (spaceId: SilanSpaceId, spaceTitle: string) => {
    if (!environmentId || !activeConversation || isSubmitting) return;
    if (activeConversation.spaceId === spaceId) {
      props.setOpen(false);
      return;
    }
    setIsSubmitting(true);
    const res = await setConversationSpace({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        conversationId: activeConversation.id,
        expectedRevision: activeConversation.revision,
        spaceId,
      },
    });
    setIsSubmitting(false);
    if (AsyncResult.isSuccess(res)) {
      const stateAtom = silan.stateAtom(environmentId);
      registry.set(
        stateAtom,
        applySilanMutation(registry.get(stateAtom), {
          conversation: res.value.conversation,
        }),
      );
      refreshSpaces();
      props.setOpen(false);
      toastManager.add({
        type: "success",
        title: gt('Moved topic to "{space}"', { space: spaceTitle }),
      });
    } else {
      toastManager.add({
        type: "error",
        title: gt("Could not move topic to space. Please try again."),
      });
    }
  };

  const executeRow = async (row: SilanPaletteRow, openInRightPanel: boolean) => {
    switch (row.kind) {
      case "create-space": {
        if (row.prefillTitle) {
          await handleCreateSpace(row.prefillTitle, false);
        } else {
          setSubmode("create-space");
          setQuery("");
          setActiveIndex(0);
          focusInput();
        }
        return;
      }
      case "enter-move-space": {
        if (row.disabled) return;
        setSubmode("move");
        setQuery("");
        setActiveIndex(0);
        focusInput();
        return;
      }
      case "space": {
        if (!environmentId) return;
        setSilanActivePanel(null);
        props.setOpen(false);
        await navigate({
          to: "/spaces/$spaceId",
          params: { spaceId: row.spaceId },
          search: silanEnvironmentSearch(explicitEnvParam),
        });
        return;
      }
      case "topic": {
        if (!environmentId) return;
        rememberSilanRouteSelection({
          explicitEnvironmentId: explicitEnvParam,
          resolvedEnvironmentId: environmentId,
          conversationId: row.conversationId,
        });
        setSilanActivePanel(null);
        props.setOpen(false);
        await navigate({
          to: "/",
          search: silanHomeSearch({
            explicitEnvironmentId: explicitEnvParam,
            conversationId: row.conversationId,
          }),
        });
        return;
      }
      case "note": {
        if (!environmentId) return;
        const isNarrowViewport =
          typeof window !== "undefined" && window.matchMedia("(max-width: 639px)").matches;
        if (openInRightPanel || isNarrowViewport) {
          const panelRef = silanTopicPanelRef(environmentId, activeConversationId ?? null);
          useRightPanelStore.getState().openSilanNote(panelRef, {
            pageId: row.noteId,
            ...(row.title ? { title: row.title } : {}),
          });
          props.setOpen(false);
          if (location.pathname !== "/" && location.pathname !== "/silan") {
            await navigate({
              to: "/",
              search: silanHomeSearch({
                explicitEnvironmentId: explicitEnvParam,
                conversationId: activeConversationId,
              }),
            });
          }
          return;
        }
        useRightPanelStore.getState().updateSilanNotesPanel(environmentId, { reference: null });
        props.setOpen(false);
        await openSilanNote(navigate, {
          environmentId,
          explicitEnvironmentId: explicitEnvParam,
          pageId: row.noteId,
        });
        return;
      }
      case "create-bot": {
        const currentSpaceId = parseActiveSilanSpaceId(location.pathname);
        props.setOpen(false);
        await navigate({
          to: "/bots",
          search: {
            ...silanEnvironmentSearch(explicitEnvParam),
            flow: "create",
            ...(currentSpaceId ? { spaceId: currentSpaceId } : {}),
          },
        });
        return;
      }
      case "draft-bot": {
        const currentSpaceId = parseActiveSilanSpaceId(location.pathname);
        props.setOpen(false);
        await navigate({
          to: "/bots",
          search: {
            ...silanEnvironmentSearch(explicitEnvParam),
            flow: "draft",
            ...(currentSpaceId ? { spaceId: currentSpaceId } : {}),
          },
        });
        return;
      }
      case "bot-template": {
        const currentSpaceId = parseActiveSilanSpaceId(location.pathname);
        props.setOpen(false);
        await navigate({
          to: "/bots",
          search: {
            ...silanEnvironmentSearch(explicitEnvParam),
            flow: "create",
            templateId: row.templateId,
            ...(currentSpaceId ? { spaceId: currentSpaceId } : {}),
          },
        });
        return;
      }
      case "bot": {
        props.setOpen(false);
        await navigate({
          to: "/bots/$botId",
          params: { botId: row.botId },
          search: silanEnvironmentSearch(explicitEnvParam),
        });
        return;
      }
      case "group": {
        props.setOpen(false);
        await navigate({
          to: "/groups/$groupId",
          params: { groupId: row.groupId },
          search: silanEnvironmentSearch(explicitEnvParam),
        });
        return;
      }
      case "new-topic": {
        setSilanActivePanel(null);
        rememberSilanRouteSelection({
          explicitEnvironmentId: explicitEnvParam,
          resolvedEnvironmentId: environmentId,
          conversationId: undefined,
        });
        props.setOpen(false);
        await navigate({
          to: "/",
          search: silanHomeSearch({ explicitEnvironmentId: explicitEnvParam }),
        });
        if (typeof requestAnimationFrame === "function") {
          focusSilanComposer();
        }
        return;
      }
      case "open-inbox": {
        setSilanActivePanel(null);
        props.setOpen(false);
        await navigate({
          to: "/inbox",
          search: silanEnvironmentSearch(explicitEnvParam),
        });
        return;
      }
      case "open-her": {
        setSilanActivePanel(null);
        props.setOpen(false);
        await navigate({
          to: "/her",
          search: silanEnvironmentSearch(explicitEnvParam),
        });
        return;
      }
      case "setting": {
        props.setOpen(false);
        await navigate({
          to: row.to,
          ...(explicitEnvParam ? { search: { machine: explicitEnvParam } } : {}),
          ...(row.targetId ? { hash: row.targetId, hashScrollIntoView: false } : {}),
          replace: location.pathname === row.to,
        });
        return;
      }
      case "send-feedback": {
        props.setOpen(false);
        openFeedbackDialog({ source: "palette", triggerElement: null });
        return;
      }
      case "move-target-space": {
        await handleMoveConversationToSpace(row.spaceId, row.title);
        return;
      }
      case "create-and-move-space": {
        if (row.prefillTitle) {
          await handleCreateSpace(row.prefillTitle, true);
        } else {
          setSubmode("create-and-move");
          setQuery("");
          setActiveIndex(0);
          focusInput();
        }
        return;
      }
    }
  };

  const handleBackToSearch = () => {
    setSubmode("search");
    setQuery("");
    setActiveIndex(0);
    focusInput();
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers Escape submode return with parent CommandDialog while mounted
  useEffect(() => {
    const ref = props.escapeHandlerRef;
    if (!ref) return;
    ref.current = () => {
      if (submode === "search") return false;
      setSubmode("search");
      setQuery("");
      setActiveIndex(0);
      inputRef.current?.focus();
      return true;
    };
    return () => {
      ref.current = null;
    };
  }, [props.escapeHandlerRef, submode]);

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;

    if (event.key === "Escape" && submode !== "search") {
      event.preventDefault();
      event.stopPropagation();
      handleBackToSearch();
      return;
    }

    if (event.key === "Tab" && submode === "search") {
      event.preventDefault();
      setScope((current) => cycleSilanPaletteScope(current, event.shiftKey));
      setActiveIndex(0);
      return;
    }

    if (event.key === "Backspace" && query.length === 0 && submode !== "search") {
      event.preventDefault();
      handleBackToSearch();
      return;
    }

    if (submode === "move" && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "n") {
      event.preventDefault();
      if (query.trim()) {
        void handleCreateSpace(query.trim(), true);
      } else {
        setSubmode("create-and-move");
        setActiveIndex(0);
      }
      return;
    }

    if (submode === "create-space" || submode === "create-and-move") {
      if (event.key === "Enter" && query.trim()) {
        event.preventDefault();
        void handleCreateSpace(query.trim(), submode === "create-and-move");
      }
      return;
    }

    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (flatRows.length > 0) {
        setActiveIndex((prev) => (Math.min(prev, flatRows.length - 1) + 1) % flatRows.length);
      }
      return;
    }

    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (flatRows.length > 0) {
        setActiveIndex(
          (prev) => (Math.min(prev, flatRows.length - 1) - 1 + flatRows.length) % flatRows.length,
        );
      }
      return;
    }

    if (event.key === "Enter") {
      event.preventDefault();
      const targetRow = clampedActiveIndex >= 0 ? flatRows[clampedActiveIndex] : undefined;
      if (targetRow) {
        void executeRow(targetRow, event.metaKey || event.ctrlKey);
      }
    }
  };

  const inputPlaceholder = (() => {
    if (submode === "move") {
      return gt("Choose or create a space…");
    }
    if (submode === "create-space" || submode === "create-and-move") {
      return gt("Space name");
    }
    return gt("Search…");
  })();

  let runningRowIndex = -1;

  return (
    <div data-silan-palette="" data-submode={submode} className="flex min-h-0 flex-col">
      {/* Top Query Bar */}
      <div className="flex h-11.5 items-center gap-2 border-b border-border px-3 sm:h-13 sm:gap-2.5 sm:px-4">
        {submode === "search" ? (
          <SearchIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        ) : submode === "move" ? (
          <span data-silan-palette-act-badge="">
            <ArrowRightIcon className="size-3.5" aria-hidden="true" />
            <T>Move to space</T>
          </span>
        ) : (
          <span data-silan-palette-act-badge="">
            <PlusIcon className="size-3.5" aria-hidden="true" />
            {submode === "create-and-move" ? <T>New space & move</T> : <T>New space</T>}
          </span>
        )}
        <input
          ref={inputRef}
          autoFocus
          type="text"
          value={query}
          disabled={isSubmitting}
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveIndex(0);
          }}
          onKeyDown={handleInputKeyDown}
          placeholder={inputPlaceholder}
          aria-label={inputPlaceholder}
          className="min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none sm:text-base"
        />
        <kbd data-silan-palette-kbd="" data-silan-palette-esc="">
          Esc
        </kbd>
        <button
          type="button"
          onClick={() => props.setOpen(false)}
          className="inline-flex cursor-pointer items-center text-xs font-medium text-primary sm:hidden"
        >
          <T>Cancel</T>
        </button>
      </div>

      {/* Scope Filter Chips (Search Mode Only) */}
      {submode === "search" ? (
        <div
          data-silan-palette-filters=""
          data-h-scroll-fade=""
          role="tablist"
          aria-label={gt("Search scope")}
          className="flex items-center gap-1.25 overflow-x-auto px-2.5 py-1.75 sm:px-3.5 sm:py-2"
        >
          {SILAN_PALETTE_SCOPES.map((item) => {
            const isActive = scope === item;
            return (
              <button
                key={item}
                type="button"
                role="tab"
                aria-selected={isActive}
                data-silan-palette-chip=""
                data-active={isActive ? "" : undefined}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  setScope(item);
                  setActiveIndex(0);
                  focusInput();
                }}
              >
                {scopeLabel(item)}
              </button>
            );
          })}
        </div>
      ) : null}

      {/* Inline Create Space Prompt Body */}
      {submode === "create-space" || submode === "create-and-move" ? (
        <div className="flex flex-col gap-2 px-3 py-3 sm:px-4">
          <button
            type="button"
            disabled={!query.trim() || isSubmitting}
            onClick={() => void handleCreateSpace(query, submode === "create-and-move")}
            data-silan-palette-row=""
            data-highlighted=""
            className="disabled:opacity-50"
          >
            <span
              data-silan-palette-act-icon="cobalt"
              className="grid size-5.5 shrink-0 place-items-center rounded-md"
            >
              <PlusIcon className="size-3.5" aria-hidden="true" />
            </span>
            <span className="min-w-0 truncate font-medium">
              {query.trim() ? (
                submode === "create-and-move" ? (
                  gt('Create space "{title}" and move current topic', { title: query.trim() })
                ) : (
                  gt('Create space "{title}"', { title: query.trim() })
                )
              ) : (
                <T>Space name</T>
              )}
            </span>
            <span className="ms-auto hidden items-center gap-1.5 text-xs text-muted-foreground sm:inline-flex">
              <kbd data-silan-palette-kbd="">↵</kbd>
            </span>
          </button>
        </div>
      ) : (
        /* Results List with Shared GlideMenu */
        <GlideMenu
          role="listbox"
          aria-label={gt("Command palette results")}
          itemSelector="[data-silan-palette-row]"
          skipActiveSelector="[data-highlighted]"
          className="min-h-0 flex-1 overflow-y-auto p-1.5 sm:px-2 sm:pt-2 sm:pb-2.5"
        >
          {groups.length === 0 ? (
            <div className="px-3 py-8 text-center text-xs text-muted-foreground sm:text-sm">
              <T>No matches</T>
            </div>
          ) : (
            groups.map((group) => (
              <div key={group.id} className="flex flex-col gap-0.5">
                <div className="px-2.5 pt-2 pb-1 text-xs text-muted-foreground">
                  {groupHeading(group.id)}
                </div>
                {group.rows.map((row) => {
                  runningRowIndex += 1;
                  const rowIndex = runningRowIndex;
                  const isHighlighted = rowIndex === clampedActiveIndex;

                  return (
                    <button
                      key={row.key}
                      type="button"
                      role="option"
                      aria-selected={isHighlighted}
                      data-silan-palette-row=""
                      data-highlighted={isHighlighted ? "" : undefined}
                      onMouseDown={(event) => event.preventDefault()}
                      onPointerEnter={() => setActiveIndex(rowIndex)}
                      onClick={(event) => void executeRow(row, event.metaKey || event.ctrlKey)}
                    >
                      <PaletteRowContent
                        row={row}
                        query={query}
                        isHighlighted={isHighlighted}
                        isChineseLocale={locale.toLowerCase().startsWith("zh")}
                        botStatusLabel={botStatusLabel}
                      />
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </GlideMenu>
      )}

      {/* Desktop Footer */}
      <div
        data-silan-palette-footer=""
        className="hidden items-center gap-4 px-4 text-xs text-muted-foreground sm:flex"
      >
        {submode === "search" ? (
          <>
            <span className="inline-flex items-center gap-1">
              <kbd data-silan-palette-kbd="">↑↓</kbd>
              <T>Select</T>
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd data-silan-palette-kbd="">↵</kbd>
              <T>Open</T>
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd data-silan-palette-kbd="">⌘↵</kbd>
              {gt("Open in right panel", { $context: "silan command palette footer" })}
            </span>
            <span className="ms-auto inline-flex items-center gap-1">
              <kbd data-silan-palette-kbd="">Tab</kbd>
              <T>Switch scope</T>
            </span>
          </>
        ) : (
          <>
            <span className="inline-flex items-center gap-1">
              <kbd data-silan-palette-kbd="">↵</kbd>
              {submode === "move" ? <T>Move</T> : <T>Create</T>}
            </span>
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={handleBackToSearch}
              className="ms-auto inline-flex shrink-0 cursor-pointer items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
            >
              <kbd data-silan-palette-kbd="">⌫</kbd>
              {gt("Back", { $context: "silan command palette footer" })}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function PaletteRowContent(input: {
  readonly row: SilanPaletteRow;
  readonly query: string;
  readonly isHighlighted: boolean;
  readonly isChineseLocale: boolean;
  readonly botStatusLabel: (status: "idle" | "work" | "wait" | "err") => string;
}) {
  const gt = useGT();
  const { row, query, isHighlighted, isChineseLocale, botStatusLabel } = input;

  switch (row.kind) {
    case "create-space":
      return (
        <>
          <span
            data-silan-palette-act-icon="cobalt"
            className="grid size-5.5 shrink-0 place-items-center rounded-md"
          >
            <PlusIcon className="size-3.5" aria-hidden="true" />
          </span>
          <span className="font-medium">
            <T>New space…</T>
          </span>
          {row.prefillTitle ? (
            <span className="hidden min-w-0 truncate text-xs text-muted-foreground sm:inline">
              {gt('Name it "{title}"', { title: row.prefillTitle })}
            </span>
          ) : null}
          <span className="ms-auto hidden items-center gap-1.5 text-xs text-muted-foreground sm:inline-flex">
            <kbd data-silan-palette-kbd="">↵</kbd>
          </span>
        </>
      );

    case "enter-move-space":
      return (
        <>
          <span className="grid size-5.5 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
            <ArrowRightIcon className="size-3.5" aria-hidden="true" />
          </span>
          <span className="hidden sm:inline">
            <T>Move current topic to space…</T>
          </span>
          <span className="sm:hidden">
            <T>Move to space…</T>
          </span>
          <span className="ms-auto inline-flex items-center gap-1 text-xs text-muted-foreground">
            <span className="hidden sm:inline">
              <T>Choose space</T>
            </span>
            <ChevronRightIcon className="size-3" aria-hidden="true" />
          </span>
        </>
      );

    case "space":
      return (
        <>
          <SilanSpaceSeal
            space={{ id: row.spaceId, title: row.title }}
            size="sm"
            state={row.waitingCount > 0 ? "wait" : "idle"}
          />
          <span className="min-w-0 truncate">
            <HighlightedText text={row.title} query={query} />
          </span>
          <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">
            {gt("{topicCount} topics · {noteCount} notes", {
              topicCount: row.topicCount,
              noteCount: row.noteCount,
            })}
          </span>
          <span className="ms-auto inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
            <span className="sm:hidden">
              <T>Space</T>
            </span>
            {row.waitingCount > 0 ? (
              <span data-silan-palette-ochre="" className="hidden font-medium sm:inline">
                {gt("{count} waiting", { count: row.waitingCount })}
              </span>
            ) : null}
          </span>
        </>
      );

    case "topic": {
      const topicTitle = row.title || gt("Untitled conversation");
      return (
        <>
          <MessageCircleIcon
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <span className="min-w-0 truncate">
            <HighlightedText text={topicTitle} query={query} />
          </span>
          <span className="ms-auto inline-flex max-w-44 shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
            <span className="sm:hidden">
              <T>Topic</T>
            </span>
            {row.spaceTitle ? (
              <span className="hidden min-w-0 items-center gap-1.5 sm:inline-flex">
                <SilanSpaceSeal space={{ id: row.spaceId, title: row.spaceTitle }} size="2xs" />
                <span className="truncate">{row.spaceTitle}</span>
              </span>
            ) : (
              <span className="hidden sm:inline">
                <T>Other topics</T>
              </span>
            )}
          </span>
        </>
      );
    }

    case "note": {
      const noteTitle = row.title || gt("Untitled");
      return (
        <>
          <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="min-w-0 truncate">
            {isChineseLocale ? (
              <>
                {"《"}
                <HighlightedText text={noteTitle} query={query} />
                {"》"}
              </>
            ) : (
              <HighlightedText text={noteTitle} query={query} />
            )}
          </span>
          <span className="ms-auto inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
            <span className="sm:hidden">
              <T>Note</T>
            </span>
            <span className="hidden items-center gap-1.5 sm:inline-flex">
              {row.spaceTitle ? (
                <>
                  <SilanSpaceSeal space={{ id: row.spaceId, title: row.spaceTitle }} size="2xs" />
                  <span className="max-w-28 truncate">{row.spaceTitle}</span>
                  <span>·</span>
                </>
              ) : null}
              <kbd data-silan-palette-kbd="">⌘↵</kbd>
              <T>Right panel</T>
            </span>
          </span>
        </>
      );
    }

    case "create-bot":
      return (
        <>
          <span
            data-silan-palette-act-icon="cobalt"
            className="grid size-5.5 shrink-0 place-items-center rounded-md"
          >
            <PlusIcon className="size-3.5" aria-hidden="true" />
          </span>
          <span className="font-medium">
            <T>New Bot</T>
          </span>
          <span className="ms-auto hidden items-center gap-1.5 text-xs text-muted-foreground sm:inline-flex">
            <kbd data-silan-palette-kbd="">↵</kbd>
          </span>
        </>
      );

    case "draft-bot":
      return (
        <>
          <span className="grid size-5.5 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
            <BotIcon className="size-3.5" aria-hidden="true" />
          </span>
          <span className="min-w-0 truncate">
            <T>Ask Silan to draft a Bot…</T>
          </span>
          <span className="ms-auto hidden shrink-0 text-xs text-muted-foreground sm:inline">
            <T>In-chat draft</T>
          </span>
        </>
      );

    case "bot-template": {
      const templateName = isChineseLocale ? row.nameZh : row.nameEn;
      const templateSummary = isChineseLocale ? row.summaryZh : row.summaryEn;
      return (
        <>
          <SilanBotAvatar seed={row.avatarSeed} size={21} />
          <span className="shrink-0 font-medium">
            <HighlightedText text={templateName} query={query} />
          </span>
          <span className="hidden min-w-0 truncate text-xs text-muted-foreground sm:inline">
            <HighlightedText text={templateSummary} query={query} />
          </span>
          <span className="ms-auto shrink-0 rounded bg-silan-mist px-1.5 py-0.5 text-2xs text-muted-foreground">
            <T>Template</T>
          </span>
        </>
      );
    }

    case "bot":
      return (
        <>
          <SilanBotAvatar
            seed={row.avatarSeed}
            state={
              row.status === "wait"
                ? "needsYou"
                : row.status === "work"
                  ? "working"
                  : row.status === "err"
                    ? "failed"
                    : "idle"
            }
            size={21}
          />
          <span className="shrink-0">
            <HighlightedText text={row.name} query={query} />
          </span>
          {row.summary ? (
            <span className="hidden min-w-0 truncate text-xs text-muted-foreground sm:inline">
              <HighlightedText text={row.summary} query={query} />
            </span>
          ) : null}
          <span className="ms-auto shrink-0 text-xs text-muted-foreground">
            <span className="sm:hidden">
              <T>Bot</T>
            </span>
            <span className="hidden sm:inline">{botStatusLabel(row.status)}</span>
          </span>
        </>
      );

    case "group":
      return (
        <>
          <UsersIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="shrink-0">
            <HighlightedText text={row.title} query={query} />
          </span>
          {row.goal ? (
            <span className="hidden min-w-0 truncate text-xs text-muted-foreground sm:inline">
              <HighlightedText text={row.goal} query={query} />
            </span>
          ) : null}
          <span className="ms-auto shrink-0 text-xs text-muted-foreground">
            {gt("Group", { $context: "silan group breadcrumb" })}
          </span>
        </>
      );

    case "new-topic":
      return (
        <>
          <span
            data-silan-palette-act-icon="cobalt"
            className="grid size-5.5 shrink-0 place-items-center rounded-md"
          >
            <SquarePenIcon className="size-3.5" aria-hidden="true" />
          </span>
          <span className="min-w-0 truncate font-medium">
            <HighlightedText text={gt("New topic")} query={query} />
          </span>
          <span className="ms-auto hidden items-center gap-1.5 text-xs text-muted-foreground sm:inline-flex">
            <kbd data-silan-palette-kbd="">↵</kbd>
          </span>
        </>
      );

    case "open-inbox":
      return (
        <>
          <InboxIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="min-w-0 truncate">
            <HighlightedText
              text={gt("Needs you", { $context: "silan sidebar header button" })}
              query={query}
            />
          </span>
          <span className="ms-auto hidden items-center gap-1.5 text-xs text-muted-foreground sm:inline-flex">
            <kbd data-silan-palette-kbd="">↵</kbd>
          </span>
        </>
      );

    case "open-her":
      return (
        <>
          <BookIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="min-w-0 truncate">
            <HighlightedText
              text={gt("Remembers", { $context: "silan sidebar header button" })}
              query={query}
            />
          </span>
          <span className="ms-auto hidden items-center gap-1.5 text-xs text-muted-foreground sm:inline-flex">
            <kbd data-silan-palette-kbd="">↵</kbd>
          </span>
        </>
      );

    case "send-feedback":
      return (
        <>
          <span
            data-silan-palette-act-icon="cobalt"
            className="grid size-5.5 shrink-0 place-items-center rounded-md"
          >
            <MessageSquareIcon className="size-3.5" aria-hidden="true" />
          </span>
          <span className="min-w-0 truncate font-medium">
            <HighlightedText text={gt("Send feedback")} query={query} />
          </span>
          <span className="hidden min-w-0 truncate text-xs text-muted-foreground sm:inline">
            <T>Report a bug or send a suggestion</T>
          </span>
          <span className="ms-auto hidden items-center gap-1.5 text-xs text-muted-foreground sm:inline-flex">
            <kbd data-silan-palette-kbd="">↵</kbd>
          </span>
        </>
      );

    case "setting":
      return (
        <>
          <SettingsIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="min-w-0 truncate">
            <T>Settings</T>
            {" · "}
            <HighlightedText text={row.label} query={query} />
          </span>
          <span className="ms-auto shrink-0 text-xs text-muted-foreground">
            <span className="sm:hidden">
              <T>Settings</T>
            </span>
            <span className="hidden sm:inline">
              <T>Open settings</T>
            </span>
          </span>
        </>
      );

    case "move-target-space":
      return (
        <>
          <SilanSpaceSeal space={{ id: row.spaceId, title: row.title }} size="sm" />
          <span className={cn("min-w-0 truncate", isHighlighted && "font-medium")}>
            <HighlightedText text={row.title} query={query} />
          </span>
          {row.goal ? (
            <span className="hidden min-w-0 truncate text-xs text-muted-foreground sm:inline">
              {row.goal}
            </span>
          ) : null}
          <span className="ms-auto inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
            {row.isCurrent ? (
              <T>Current space</T>
            ) : isHighlighted ? (
              <>
                <T>Move here</T>
                <kbd data-silan-palette-kbd="" className="hidden sm:inline-flex">
                  ↵
                </kbd>
              </>
            ) : (
              <T>Move</T>
            )}
          </span>
        </>
      );

    case "create-and-move-space":
      return (
        <>
          <span
            data-silan-palette-act-icon="cobalt"
            className="grid size-5.5 shrink-0 place-items-center rounded-md"
          >
            <PlusIcon className="size-3.5" aria-hidden="true" />
          </span>
          <span className="min-w-0 truncate font-medium text-primary">
            {row.prefillTitle ? (
              gt('Create new space "{title}" and move this topic…', { title: row.prefillTitle })
            ) : (
              <T>Create new space and move this topic…</T>
            )}
          </span>
          <span className="ms-auto hidden items-center gap-1.5 text-xs text-muted-foreground sm:inline-flex">
            <kbd data-silan-palette-kbd="">⌘N</kbd>
          </span>
        </>
      );
  }
}
