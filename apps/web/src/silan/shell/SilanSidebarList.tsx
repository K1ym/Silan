import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  formatSilanChineseCount,
  resolveSilanNowFeaturedBotId,
  resolveSilanSidebarBots,
  resolveSilanSidebarProjects,
  type SilanSidebarBotRow,
  type SilanSidebarBotSubtitle,
  type SilanSidebarCategorySection,
  type SilanSidebarGroupRow,
  type SilanSidebarProjectChild,
} from "@t3tools/client-runtime/state/silan";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import type { SilanBotCategoryId, SilanBotId } from "@t3tools/contracts/silan/bots";
import type {
  SilanConversation,
  SilanConversationId,
  SilanRevision,
} from "@t3tools/contracts/silan/domain";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { useGT, useLocale } from "gt-react";
import {
  ChevronRightIcon,
  EllipsisIcon,
  GitForkIcon,
  MessageCircleIcon,
  PlusIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { useRef, useState, type ReactElement } from "react";

import {
  type ArchivedSpaceRow,
  selectSetAsideSpaces,
  summarizeQuietSetAsideSpaces,
} from "../../components/settings/archivedItems.logic";
import { SILAN_PINNED_TOPICS_STORAGE_KEY } from "../../components/silan/SilanRightPanel.logic";
import { showSilanUndoToast } from "../../components/silan/silanUndoToast";
import { Button, InlineButton } from "../../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../components/ui/menu";
import { useSidebar } from "../../components/ui/sidebar";
import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { m as resolveMessage } from "~/i18n/messages";
import { cn, randomUUID } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useEnvironmentQuery } from "../../state/query";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { resolveSilanForkSidebarHint } from "../chat/forkOrigin.logic";
import { SilanCompanionAvatar, SilanGroupAvatar } from "../silanAvatars";
import { SilanEmptyIllustration } from "../silanEmptyIllustration";
import { SilanCreateSpaceDialog, SilanSpaceSeal, useSilanSpacesState } from "../spaces";
import {
  partitionSilanSidebarSpacesAndTopics,
  resolveSilanSeedSpaceInitialTitle,
  resolveSilanTopicDisplayTitle,
  type SilanSidebarSpaceRow,
} from "../spaces/silanSpaces.logic";
import {
  navigateToSilanCompanion,
  parseActiveSilanCompanionRoute,
  parseActiveSilanSpaceId,
} from "./silanCompanionNavigation";
import { shouldRedirectAfterCompanionArchive } from "./silanNavigation";
import { silanEnvironmentSearch } from "./silanSearch";
import {
  partitionSilanSidebarCompanions,
  resolveFirstCompanionSection,
} from "./silanSidebarSections.logic";
import {
  rememberSilanRouteSelection,
  setSilanActivePanel,
  useSilanShellEnvironmentState,
} from "./silanShellState";
import { recordSilanExpandToThread } from "./silanThreadReturn";
import { startNewSilanTopic } from "../../shortcuts/silanShortcutNavigation";

const noPermissionAtom = Atom.make(false);
const PinnedTopicIdsSchema = Schema.Array(Schema.String);
const emptyConversationsStateAtom = Atom.make<{
  readonly conversations: ReadonlyArray<SilanConversation>;
  readonly details: ReadonlyMap<
    SilanConversationId,
    {
      readonly conversation: SilanConversation | null;
      readonly messages: ReadonlyArray<{ readonly content: string }>;
    }
  >;
}>({ conversations: [], details: new Map() });
const emptyBusyConversationsSetAtom = Atom.make<ReadonlySet<SilanConversationId>>(
  new Set<SilanConversationId>(),
);

const sidebarBusyConversationsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): ReadonlySet<SilanConversationId> => {
    const conversations = get(silan.stateAtom(environmentId)).conversations;
    const busy = new Set<SilanConversationId>();
    for (const conversation of conversations) {
      if (get(silan.runBusy(environmentId)(conversation.id))) {
        busy.add(conversation.id);
      }
    }
    return busy;
  }),
);

const rowHoverRevealClass =
  "inline-flex opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:opacity-100";

const projHoverRevealClass =
  "inline-flex opacity-0 group-focus-within/proj:opacity-100 group-hover/proj:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:opacity-100";

const catHoverRevealClass =
  "inline-flex opacity-0 group-focus-within/cat:opacity-100 group-hover/cat:opacity-100 has-data-popup-open:opacity-100";

function IconBtnTooltip({
  label,
  side = "top",
  children,
}: {
  readonly label: string;
  readonly side?: "top" | "right" | "bottom";
  readonly children: ReactElement;
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipPopup side={side}>{label}</TooltipPopup>
    </Tooltip>
  );
}

function formatBotSubtitle(
  subtitle: SilanSidebarBotSubtitle,
  gt: ReturnType<typeof useGT>,
): { readonly text: string; readonly tone: "muted" | "ochre" | "brick" } {
  switch (subtitle.kind) {
    case "activity": {
      const text =
        subtitle.projectTitle && !subtitle.headline.includes(subtitle.projectTitle)
          ? gt("{headline} in {project}", {
              headline: subtitle.headline,
              project: subtitle.projectTitle,
              $context: "silan sidebar bot live activity in project",
            })
          : subtitle.headline;
      return { text, tone: subtitle.tone };
    }
    case "hold":
      switch (subtitle.reason) {
        case "manual":
          return {
            text: gt("Paused", { $context: "silan bot hold badge" }),
            tone: "muted",
          };
        case "consecutiveFailures":
          return {
            text: gt("Paused after failures", { $context: "silan bot hold badge" }),
            tone: "brick",
          };
        case "budgetExceeded":
          return {
            text: gt("Paused at daily limit", { $context: "silan bot hold badge" }),
            tone: "ochre",
          };
        case "boundaryViolation":
          return {
            text: gt("Paused on boundary check", { $context: "silan bot hold badge" }),
            tone: "ochre",
          };
      }
      break;
    case "temporaryOrigin":
      if (subtitle.retiringSoon) {
        return {
          text: gt("Task finished, retires tomorrow", {
            $context: "silan temporary bot retiring subtitle",
          }),
          tone: "muted",
        };
      }
      if (subtitle.text) {
        return { text: subtitle.text, tone: "muted" };
      }
      return {
        text:
          subtitle.source === "ownerCreated"
            ? gt("Created by you", { $context: "silan bot source" })
            : gt("Drafted by Silan", { $context: "silan bot source" }),
        tone: "muted",
      };
  }
}

function formatSpaceHoverSummary(
  row: SilanSidebarSpaceRow,
  isChinese: boolean,
  gt: ReturnType<typeof useGT>,
): string | null {
  const countStr = (n: number) => (isChinese ? formatSilanChineseCount(n) : String(n));
  const parts: string[] = [];

  if (row.status === "paused") {
    parts.push(gt("Paused", { $context: "silan space status" }));
  }

  if (row.leadBot) {
    parts.push(
      gt("{bot} leads", {
        bot: row.leadBot.name,
        $context: "silan sidebar project hover lead",
      }),
    );
  }

  const urgentTotal = row.waitingCount + row.failedCount;
  if (urgentTotal > 0) {
    parts.push(
      gt("{count, plural, one {# waiting} other {{countText} waiting}}", {
        count: urgentTotal,
        countText: countStr(urgentTotal),
        $context: "silan sidebar project hover waiting count",
      }),
    );
  }

  if (row.workingCount > 0) {
    parts.push(
      gt("{count, plural, one {# working} other {{countText} working}}", {
        count: row.workingCount,
        countText: countStr(row.workingCount),
        $context: "silan sidebar project hover working count",
      }),
    );
  }

  if (parts.length === 0) return null;
  return parts.join(isChinese ? "，" : ", ");
}

function formatGroupSubtitle(
  group: SilanSidebarGroupRow,
  isChinese: boolean,
  gt: ReturnType<typeof useGT>,
): { readonly text: string; readonly tone: "muted" | "ochre" | "brick" } {
  if (group.subtitle.kind === "activity") {
    return { text: group.subtitle.headline, tone: group.subtitle.tone };
  }
  const { leadKind, leadBotName, memberCount, goal } = group.subtitle;
  if (leadKind === "bot" && leadBotName) {
    return {
      text: gt("{lead} leads · {count} members", {
        lead: leadBotName,
        count: memberCount,
        $context: "silan sidebar group lead summary",
      }),
      tone: "muted",
    };
  }
  if (goal) {
    return { text: goal, tone: "muted" };
  }
  const countText = isChinese ? formatSilanChineseCount(memberCount) : String(memberCount);
  return {
    text: gt("{count, plural, one {# member} other {{countText} members}}", {
      count: memberCount,
      countText,
      $context: "silan sidebar group member count",
    }),
    tone: "muted",
  };
}

function focusOnMount(element: HTMLInputElement | null) {
  if (element) {
    element.focus();
    element.select();
  }
}

export function SilanSidebarList() {
  const gt = useGT();
  const locale = useLocale();
  const isChinese = locale.toLowerCase().startsWith("zh");
  const navigate = useNavigate();
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebar();
  const isUltraNarrow = useMediaQuery("(max-width: 639px)");
  const [mobileBotsExpanded, setMobileBotsExpanded] = useState(false);
  const {
    now,
    pathname,
    onSilanRoute,
    explicitEnvironmentId,
    environmentId,
    activeConversationId,
    selection,
    offline,
    projects,
    envThreads,
    works,
    botRoster,
    botRosterLoading,
    delegatedUnderParentKeys,
    nowState,
  } = useSilanShellEnvironmentState();

  const canMutateSpace = useAtomValue(
    environmentId === null ? noPermissionAtom : silan.mutateSpace.permissionAtom(environmentId),
  );
  const canMutateBot = useAtomValue(
    environmentId === null ? noPermissionAtom : silan.mutateBot.permissionAtom(environmentId),
  );
  const canMutateCategory = useAtomValue(
    environmentId === null
      ? noPermissionAtom
      : silan.mutateBotCategory.permissionAtom(environmentId),
  );
  const canMutateGroup = useAtomValue(
    environmentId === null ? noPermissionAtom : silan.mutateBotGroup.permissionAtom(environmentId),
  );
  const canStopBot = useAtomValue(
    environmentId === null ? noPermissionAtom : silan.stopBot.permissionAtom(environmentId),
  );

  const mutateSpace = useAtomCommand(silan.mutateSpace, { reportFailure: false });
  const mutateBot = useAtomCommand(silan.mutateBot, { reportFailure: false });
  const mutateCategory = useAtomCommand(silan.mutateBotCategory, { reportFailure: false });
  const mutateGroup = useAtomCommand(silan.mutateBotGroup, { reportFailure: false });
  const stopBot = useAtomCommand(silan.stopBot, { reportFailure: false });

  const [toggledSpaceIds, setToggledSpaceIds] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );
  const [setAsideExpanded, setSetAsideExpanded] = useState(false);
  const pendingSpaceRestoreRef = useRef(new Set<string>());
  const [pendingSpaceRestoreKeys, setPendingSpaceRestoreKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [collapsedSpaceRestoreKeys, setCollapsedSpaceRestoreKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [retainedSetAsideSpaces, setRetainedSetAsideSpaces] = useState<
    ReadonlyMap<string, ArchivedSpaceRow>
  >(() => new Map());
  const [createSpaceOpen, setCreateSpaceOpen] = useState(false);
  const [createSpaceSeedConvId, setCreateSpaceSeedConvId] = useState<SilanConversationId | null>(
    null,
  );
  const [otherTopicsCollapsed, setOtherTopicsCollapsed] = useState(false);
  const [showAllOtherTopics, setShowAllOtherTopics] = useState(false);
  const [pinnedTopicIds] = useLocalStorage(
    SILAN_PINNED_TOPICS_STORAGE_KEY,
    [],
    PinnedTopicIdsSchema,
  );

  const {
    entries: spaceEntries,
    spaces,
    mountableProjects,
    mountSharingMap,
    createSpace,
    assignConversationToSpace,
    setSpaceStatus,
    updateSpaceMeta,
  } = useSilanSpacesState(environmentId);

  const envReady = environmentId !== null && selection.status === "ready";
  useEnvironmentQuery(envReady ? silan.listAtom(environmentId) : null);
  const silanConvState = useAtomValue(
    envReady ? silan.stateAtom(environmentId) : emptyConversationsStateAtom,
  );
  const busyConversationIds = useAtomValue(
    envReady ? sidebarBusyConversationsAtom(environmentId) : emptyBusyConversationsSetAtom,
  );
  const [groupsCollapsed, setGroupsCollapsed] = useState(false);
  const [helpingOutCollapsed, setHelpingOutCollapsed] = useState(false);
  const [optimisticCollapsed, setOptimisticCollapsed] = useState<
    ReadonlyMap<SilanBotCategoryId, boolean>
  >(() => new Map<SilanBotCategoryId, boolean>());
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [creatingCategory, setCreatingCategory] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState("");
  const [categoryError, setCategoryError] = useState<string | null>(null);
  const [renamingCategoryId, setRenamingCategoryId] = useState<SilanBotCategoryId | null>(null);
  const [renamingCategoryValue, setRenamingCategoryValue] = useState("");
  const [pendingActionKey, setPendingActionKey] = useState<string | null>(null);

  const closeMobile = () => {
    if (isMobile) setOpenMobile(false);
  };

  const rememberCurrentSelection = () => {
    if (onSilanRoute || pathname === "/notes") {
      rememberSilanRouteSelection({
        explicitEnvironmentId,
        resolvedEnvironmentId: environmentId,
        conversationId: activeConversationId,
      });
    }
  };

  const projectRows = resolveSilanSidebarProjects({
    now,
    offline,
    projects,
    threads: envThreads,
    works,
    ...(botRoster
      ? {
          bots: botRoster.bots,
          botDecisions: botRoster.pendingDecisions,
          projectGovernance: botRoster.projectGovernance,
          threadAssignments: botRoster.threadAssignments,
        }
      : {}),
    delegatedUnderParentKeys,
  });

  const { activeSpaces, settledSpaces, otherTopics } = partitionSilanSidebarSpacesAndTopics({
    spaces,
    conversations: silanConvState.conversations,
    pinnedTopicIds,
    busyConversationIds,
    projectRows,
    ...(botRoster ? { bots: botRoster.bots, groups: botRoster.groups } : {}),
  });

  const conversationById = new Map<SilanConversationId, SilanConversation>(
    silanConvState.conversations.map((conv) => [conv.id, conv] as const),
  );
  const formatForkSidebarTooltip = (conv: SilanConversation): string | undefined => {
    const sourceId = conv.forkedFrom?.conversationId;
    const cachedSource = sourceId
      ? (silanConvState.details.get(sourceId)?.conversation ??
        conversationById.get(sourceId) ??
        null)
      : null;
    const hint = resolveSilanForkSidebarHint(conv, cachedSource);
    if (!hint) return undefined;
    switch (hint.kind) {
      case "deleted":
        return gt("Forked from · Original topic deleted", {
          $context: "silan sidebar fork tooltip deleted",
        });
      case "inaccessible":
        return gt("Forked from · Original topic unavailable", {
          $context: "silan sidebar fork tooltip inaccessible",
        });
      case "title":
        return gt("Forked from · {title}", {
          title: hint.title ?? gt("Untitled topic"),
          $context: "silan sidebar fork tooltip",
        });
      case "fallback":
        return gt("Forked from · Original topic", {
          $context: "silan sidebar fork tooltip fallback",
        });
    }
  };

  const mergedCategories = botRoster?.categories.map((cat) =>
    optimisticCollapsed.has(cat.id) ? { ...cat, collapsed: optimisticCollapsed.get(cat.id)! } : cat,
  );

  const botSections = resolveSilanSidebarBots({
    offline,
    ...(botRoster
      ? {
          bots: botRoster.bots,
          ...(mergedCategories === undefined ? {} : { categories: mergedCategories }),
          groups: botRoster.groups,
          pendingDecisions: botRoster.pendingDecisions,
        }
      : {}),
    projects,
    helpingOutCollapsed,
    searchQuery: searchOpen ? searchQuery : "",
  });

  const activeCompanion = parseActiveSilanCompanionRoute(pathname);
  const activeSpaceId = parseActiveSilanSpaceId(pathname);
  const featuredNowBotId = resolveSilanNowFeaturedBotId(nowState);

  const toggleSpaceExpand = (spaceId: string) => {
    setToggledSpaceIds((prev) => {
      const next = new Set(prev);
      if (next.has(spaceId)) next.delete(spaceId);
      else next.add(spaceId);
      return next;
    });
  };

  const goToSpace = (spaceId: string, dialog?: "mount" | "edit") => {
    rememberCurrentSelection();
    closeMobile();
    void navigate({
      to: "/spaces/$spaceId",
      params: { spaceId },
      search: {
        ...(explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId }),
        ...(dialog === undefined ? {} : { dialog }),
      },
    });
  };

  const startLooseTopic = () => {
    closeMobile();
    startNewSilanTopic(router);
  };

  const openTopicConversation = (conversationId: SilanConversationId) => {
    closeMobile();
    setSilanActivePanel(null);
    rememberSilanRouteSelection({
      explicitEnvironmentId,
      resolvedEnvironmentId: environmentId,
      conversationId,
    });
    void navigate({
      to: "/silan",
      search: {
        ...(explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId }),
        conversationId,
      },
    });
  };

  const handleChildJump = (child: SilanSidebarProjectChild) => {
    rememberCurrentSelection();
    closeMobile();
    if (child.jump.kind === "thread") {
      if (environmentId === null) return;
      if (child.jump.conversationId !== undefined) {
        rememberSilanRouteSelection({
          explicitEnvironmentId,
          resolvedEnvironmentId: environmentId,
          conversationId: child.jump.conversationId,
        });
      }
      const originConversationId = child.jump.conversationId ?? activeConversationId;
      recordSilanExpandToThread({
        threadRef: scopeThreadRef(environmentId, child.jump.threadId),
        origin: {
          kind: "topic",
          explicitEnvironmentId,
          ...(originConversationId === undefined ? {} : { conversationId: originConversationId }),
        },
        scrollEnvironmentId: environmentId,
      });
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId: child.jump.threadId },
      });
      return;
    }
    if (child.jump.kind === "conversation") {
      setSilanActivePanel(null);
      rememberSilanRouteSelection({
        explicitEnvironmentId,
        resolvedEnvironmentId: environmentId,
        conversationId: child.jump.conversationId,
      });
      void navigate({
        to: "/silan",
        search: {
          ...(explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId }),
          conversationId: child.jump.conversationId,
        },
      });
      return;
    }
    navigateToSilanCompanion(
      router,
      { kind: "bot", botId: child.jump.botId },
      explicitEnvironmentId,
    );
  };

  const goToBotHub = (flow: "create" | "draft" | "group", withBotId?: SilanBotId) => {
    rememberCurrentSelection();
    closeMobile();
    navigateToSilanCompanion(
      router,
      {
        kind: "botHub",
        flow,
        ...(withBotId === undefined ? {} : { withBotId }),
      },
      explicitEnvironmentId,
    );
  };

  const goToBot = (botId: SilanBotId, dialog?: "keep" | "rename" | "assign") => {
    rememberCurrentSelection();
    closeMobile();
    navigateToSilanCompanion(
      router,
      {
        kind: "bot",
        botId,
        ...(dialog === undefined ? {} : { dialog }),
      },
      explicitEnvironmentId,
    );
  };

  const goToGroup = (
    groupId: SilanSidebarGroupRow["id"],
    options?: {
      readonly panel?: "manage";
      readonly dialog?: "dissolve" | "addMember" | "rename" | "transferLead";
    },
  ) => {
    rememberCurrentSelection();
    closeMobile();
    navigateToSilanCompanion(
      router,
      {
        kind: "group",
        groupId,
        ...(options?.panel === undefined ? {} : { panel: options.panel }),
        ...(options?.dialog === undefined ? {} : { dialog: options.dialog }),
      },
      explicitEnvironmentId,
    );
  };

  const handleToggleCategory = async (
    categoryId: SilanBotCategoryId,
    expectedRevision: SilanRevision,
    nextCollapsed: boolean,
  ) => {
    if (environmentId === null || !canMutateCategory) return;
    setOptimisticCollapsed((prev) => {
      const next = new Map(prev);
      next.set(categoryId, nextCollapsed);
      return next;
    });
    const outcome = await mutateCategory({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        change: {
          action: "setCollapsed",
          categoryId,
          expectedRevision,
          collapsed: nextCollapsed,
        },
      },
    });
    setOptimisticCollapsed((prev) => {
      if (!prev.has(categoryId)) return prev;
      const next = new Map(prev);
      next.delete(categoryId);
      return next;
    });
    if (outcome._tag === "Failure") {
      setCategoryError(gt("Couldn't save category state. Try again."));
    }
  };

  const submitNewCategory = async () => {
    const trimmed = newCategoryName.trim();
    if (!trimmed) {
      setCategoryError(gt("Enter a category name"));
      return;
    }
    if (environmentId === null || !canMutateCategory || pendingActionKey !== null) return;
    setPendingActionKey("create-category");
    setCategoryError(null);
    const nextSortOrder = (botRoster?.categories.length ?? 0) + 1;
    const outcome = await mutateCategory({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        change: {
          action: "create",
          name: trimmed,
          sortOrder: nextSortOrder,
        },
      },
    });
    setPendingActionKey(null);
    if (outcome._tag === "Success") {
      setCreatingCategory(false);
      setNewCategoryName("");
    } else {
      setCategoryError(gt("Couldn't create category. Try again."));
    }
  };

  const submitRenameCategory = async (section: SilanSidebarCategorySection) => {
    if (section.id === null || section.revision === null) return;
    const trimmed = renamingCategoryValue.trim();
    if (!trimmed || trimmed === section.name) {
      setRenamingCategoryId(null);
      return;
    }
    if (environmentId === null || !canMutateCategory || pendingActionKey !== null) return;
    setPendingActionKey(`rename-cat:${section.id}`);
    setCategoryError(null);
    const outcome = await mutateCategory({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        change: {
          action: "rename",
          categoryId: section.id,
          expectedRevision: section.revision,
          name: trimmed,
        },
      },
    });
    setPendingActionKey(null);
    if (outcome._tag === "Success") {
      setRenamingCategoryId(null);
    } else {
      setCategoryError(gt("Couldn't rename category. Try again."));
    }
  };

  const handleDeleteCategory = async (section: SilanSidebarCategorySection) => {
    if (
      section.id === null ||
      section.revision === null ||
      environmentId === null ||
      !canMutateCategory ||
      pendingActionKey !== null
    ) {
      return;
    }
    setPendingActionKey(`delete-cat:${section.id}`);
    await mutateCategory({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        change: {
          action: "delete",
          categoryId: section.id,
          expectedRevision: section.revision,
        },
      },
    });
    setPendingActionKey(null);
  };

  const handleBotMutation = async (
    key: string,
    bot: SilanSidebarBotRow,
    kind:
      | { readonly type: "stop" }
      | { readonly type: "pin" }
      | { readonly type: "pauseResume" }
      | { readonly type: "moveCategory"; readonly categoryId: SilanBotCategoryId | null }
      | { readonly type: "remove" },
  ) => {
    if (environmentId === null || pendingActionKey !== null) return;
    setPendingActionKey(key);
    const commandId = CommandId.make(randomUUID());
    if (kind.type === "stop") {
      await stopBot({
        environmentId,
        input: { commandId, botId: bot.id },
      });
    } else if (kind.type === "pin") {
      await mutateBot({
        environmentId,
        input: {
          commandId,
          change: {
            action: "update",
            botId: bot.id,
            expectedRevision: bot.revision,
            pinned: !bot.pinned,
          },
        },
      });
    } else if (kind.type === "pauseResume") {
      await mutateBot({
        environmentId,
        input: {
          commandId,
          change: {
            action: bot.lifecycle === "paused" ? "resume" : "pause",
            botId: bot.id,
            expectedRevision: bot.revision,
          },
        },
      });
    } else if (kind.type === "moveCategory") {
      await mutateBot({
        environmentId,
        input: {
          commandId,
          change: {
            action: "reorder",
            botId: bot.id,
            expectedRevision: bot.revision,
            categoryId: kind.categoryId,
            sortOrder: bot.sortOrder,
          },
        },
      });
    } else {
      const targetEnvironmentId = environmentId;
      const outcome = await mutateBot({
        environmentId: targetEnvironmentId,
        input: {
          commandId,
          change: {
            action: "archive",
            botId: bot.id,
            expectedRevision: bot.revision,
          },
        },
      });
      if (!AsyncResult.isSuccess(outcome)) {
        reportSidebarFailure(outcome, gt("Failed to archive Bot"));
      } else {
        const wasViewingArchived = shouldRedirectAfterCompanionArchive({
          pathname: router.state.location.pathname,
          archived: { kind: "bot", botId: bot.id },
        });
        if (wasViewingArchived) {
          closeMobile();
          void navigate({
            to: "/bots",
            search: silanEnvironmentSearch(explicitEnvironmentId),
            replace: true,
          });
        }
        const archivedRevision = outcome.value.bot.revision;
        showSilanUndoToast({
          message: gt('Archived Bot "{name}"', { name: bot.name }),
          undoErrorTitle: gt("Failed to restore Bot"),
          onUndo: async () => {
            const undoResult = await mutateBot({
              environmentId: targetEnvironmentId,
              input: {
                commandId: CommandId.make(randomUUID()),
                change: {
                  action: "unarchive",
                  botId: bot.id,
                  expectedRevision: archivedRevision,
                },
              },
            });
            if (!AsyncResult.isSuccess(undoResult)) {
              throw squashAtomCommandFailure(undoResult) ?? new Error("Failed to restore Bot");
            }
            if (wasViewingArchived) {
              void navigate({
                to: "/bots/$botId",
                params: { botId: bot.id },
                search: silanEnvironmentSearch(explicitEnvironmentId),
              });
            }
          },
        });
      }
    }
    setPendingActionKey(null);
  };

  const reportSidebarFailure = (
    result: AtomCommandResult<unknown, unknown> | null,
    title: string,
  ) => {
    if (result?._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
            : gt("An error occurred."),
      }),
    );
  };

  const setSpaceRestoreCollapsed = (key: string, collapsed: boolean) => {
    setCollapsedSpaceRestoreKeys((prev) => {
      const next = new Set(prev);
      if (collapsed) next.add(key);
      else next.delete(key);
      return next;
    });
  };

  const handleRestoreSetAsideSpace = async (row: ArchivedSpaceRow) => {
    const pending = pendingSpaceRestoreRef.current;
    if (!canMutateSpace || pending.has(row.key)) return;
    pending.add(row.key);
    setPendingSpaceRestoreKeys(new Set(pending));
    const result = await mutateSpace({
      environmentId: row.environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        change: {
          action: "reopen",
          spaceId: row.space.id,
          expectedRevision: row.space.revision,
        },
      },
    }).finally(() => {
      pending.delete(row.key);
      setPendingSpaceRestoreKeys(new Set(pending));
    });

    if (!AsyncResult.isSuccess(result)) {
      reportSidebarFailure(result, gt("Failed to restore space"));
      return;
    }

    const nextRevision = result.value.space.revision;
    setRetainedSetAsideSpaces((prev) => new Map(prev).set(row.key, row));
    setSpaceRestoreCollapsed(row.key, true);
    appAtomRegistry.refresh(silan.spacesAtom(row.environmentId, null));

    showSilanUndoToast({
      message: gt('Restored space "{title}"', { title: row.space.title }),
      undoErrorTitle: gt("Failed to set space aside again"),
      onUndo: async () => {
        const undoResult = await mutateSpace({
          environmentId: row.environmentId,
          input: {
            commandId: CommandId.make(randomUUID()),
            change: {
              action: "abandon",
              spaceId: row.space.id,
              expectedRevision: nextRevision,
            },
          },
        });
        if (!AsyncResult.isSuccess(undoResult)) {
          throw squashAtomCommandFailure(undoResult) ?? new Error("Failed to set space aside");
        }
        setSpaceRestoreCollapsed(row.key, false);
        setRetainedSetAsideSpaces((prev) => {
          const next = new Map(prev);
          next.delete(row.key);
          return next;
        });
        appAtomRegistry.refresh(silan.spacesAtom(row.environmentId, null));
      },
      onCommit: () => {
        setRetainedSetAsideSpaces((prev) => {
          const next = new Map(prev);
          next.delete(row.key);
          return next;
        });
        setSpaceRestoreCollapsed(row.key, false);
      },
    });
  };

  const handleStopGroupTasks = async (group: SilanSidebarGroupRow) => {
    if (environmentId === null || !canStopBot || pendingActionKey !== null) return;
    setPendingActionKey(`stop-group:${group.id}`);
    await Promise.all(
      group.runningBotIds.map((botId) =>
        stopBot({
          environmentId,
          input: { commandId: CommandId.make(randomUUID()), botId },
        }),
      ),
    );
    setPendingActionKey(null);
  };

  const handleArchiveGroup = async (group: SilanSidebarGroupRow) => {
    if (environmentId === null || !canMutateGroup || pendingActionKey !== null) return;
    const targetEnvironmentId = environmentId;
    setPendingActionKey(`archive-group:${group.id}`);
    const outcome = await mutateGroup({
      environmentId: targetEnvironmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        change: {
          action: "archive",
          groupId: group.id,
          expectedRevision: group.revision,
        },
      },
    });
    setPendingActionKey(null);
    if (!AsyncResult.isSuccess(outcome)) {
      reportSidebarFailure(outcome, gt("Failed to archive Group"));
      return;
    }
    const wasViewingArchived = shouldRedirectAfterCompanionArchive({
      pathname: router.state.location.pathname,
      archived: { kind: "group", groupId: group.id },
    });
    if (wasViewingArchived) {
      closeMobile();
      void navigate({
        to: "/bots",
        search: silanEnvironmentSearch(explicitEnvironmentId),
        replace: true,
      });
    }
    const archivedRevision = outcome.value.group.revision;
    showSilanUndoToast({
      message: gt('Archived Group "{title}"', { title: group.title }),
      undoErrorTitle: gt("Failed to restore Group"),
      onUndo: async () => {
        const undoResult = await mutateGroup({
          environmentId: targetEnvironmentId,
          input: {
            commandId: CommandId.make(randomUUID()),
            change: {
              action: "unarchive",
              groupId: group.id,
              expectedRevision: archivedRevision,
            },
          },
        });
        if (!AsyncResult.isSuccess(undoResult)) {
          throw squashAtomCommandFailure(undoResult) ?? new Error("Failed to restore Group");
        }
        if (wasViewingArchived) {
          void navigate({
            to: "/groups/$groupId",
            params: { groupId: group.id },
            search: silanEnvironmentSearch(explicitEnvironmentId),
          });
        }
      },
    });
  };

  const namedCategories = (botRoster?.categories ?? []).map(({ id, name }) => ({ id, name }));
  const sidebarPinLabel = gt("Pin", { $context: "silan sidebar pin" });
  const sidebarUnpinLabel = gt("Unpin", { $context: "silan sidebar pin" });
  const temporarySectionLabel = gt("Temporary", {
    $context: "silan sidebar temporary bots section",
  });
  const createBotMenuLabel = gt("Create a Bot…", { $context: "silan sidebar bot menu" });
  const draftBotMenuLabel = gt("Draft a Bot…", { $context: "silan sidebar bot menu" });
  const newGroupMenuLabel = gt("New group…", { $context: "silan sidebar bot menu" });
  const renderBotActionsControl = () => (
    <div className="flex shrink-0 items-center gap-0.5">
      {botSections.showSearchToggle || searchOpen ? (
        <IconBtnTooltip label={gt("Search bots")}>
          <Button
            size="icon-xs"
            variant={searchOpen ? "secondary" : "ghost-muted"}
            aria-label={gt("Search bots")}
            aria-pressed={searchOpen}
            onClick={() => {
              setSearchOpen(!searchOpen);
              if (searchOpen) setSearchQuery("");
            }}
          >
            <SearchIcon strokeWidth={1.5} />
          </Button>
        </IconBtnTooltip>
      ) : null}
      <Menu>
        <IconBtnTooltip label={gt("Add bot or group")}>
          <MenuTrigger
            render={
              <Button size="icon-xs" variant="ghost-muted" aria-label={gt("Add bot or group")} />
            }
          >
            <PlusIcon strokeWidth={1.5} />
          </MenuTrigger>
        </IconBtnTooltip>
        <MenuPopup align="end">
          <MenuItem onClick={() => goToBotHub("create")}>{createBotMenuLabel}</MenuItem>
          <MenuItem onClick={() => goToBotHub("draft")}>{draftBotMenuLabel}</MenuItem>
          <MenuItem onClick={() => goToBotHub("group")}>{newGroupMenuLabel}</MenuItem>
          {canMutateCategory ? (
            <>
              <MenuSeparator />
              <MenuItem
                onClick={() => {
                  setCategoryError(null);
                  setNewCategoryName("");
                  setCreatingCategory(true);
                }}
              >
                {gt("New category")}
              </MenuItem>
            </>
          ) : null}
        </MenuPopup>
      </Menu>
    </div>
  );

  const renderBotRowMenu = (bot: SilanSidebarBotRow) => (
    <span className={rowHoverRevealClass}>
      <Menu>
        <IconBtnTooltip label={gt("More actions")}>
          <MenuTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt("More actions for {name}", { name: bot.name })}
                disabled={pendingActionKey !== null}
              />
            }
          >
            <EllipsisIcon strokeWidth={1.5} />
          </MenuTrigger>
        </IconBtnTooltip>
        <MenuPopup align="end">
          {bot.isBusy && canStopBot ? (
            <>
              <MenuItem
                onClick={() => void handleBotMutation(`stop:${bot.id}`, bot, { type: "stop" })}
              >
                {gt("Stop")}
              </MenuItem>
              <MenuSeparator />
            </>
          ) : null}
          <MenuItem onClick={() => goToBotHub("group", bot.id)}>{gt("Add to group")}</MenuItem>
          {canMutateBot && bot.tenancy === "permanent" ? (
            <MenuItem onClick={() => void handleBotMutation(`pin:${bot.id}`, bot, { type: "pin" })}>
              {bot.pinned ? sidebarUnpinLabel : sidebarPinLabel}
            </MenuItem>
          ) : null}
          {canMutateBot ? (
            <MenuItem
              onClick={() =>
                void handleBotMutation(`pause:${bot.id}`, bot, { type: "pauseResume" })
              }
            >
              {bot.lifecycle === "paused"
                ? gt("Resume", { $context: "silan bot menu resume" })
                : gt("Pause", { $context: "silan bot menu pause" })}
            </MenuItem>
          ) : null}
          {canMutateBot && bot.tenancy === "permanent" && namedCategories.length > 0 ? (
            <>
              {namedCategories
                .filter((cat) => cat.id !== bot.categoryId)
                .map((cat) => (
                  <MenuItem
                    key={cat.id}
                    onClick={() =>
                      void handleBotMutation(`move:${bot.id}:${cat.id}`, bot, {
                        type: "moveCategory",
                        categoryId: cat.id,
                      })
                    }
                  >
                    {gt("Move to {category}", { category: cat.name })}
                  </MenuItem>
                ))}
              {bot.categoryId !== null ? (
                <MenuItem
                  onClick={() =>
                    void handleBotMutation(`move:${bot.id}:none`, bot, {
                      type: "moveCategory",
                      categoryId: null,
                    })
                  }
                >
                  {gt("Remove from category")}
                </MenuItem>
              ) : null}
            </>
          ) : null}
          <MenuItem onClick={() => goToBot(bot.id, "rename")}>{gt("Rename")}</MenuItem>
          {canMutateBot ? (
            <>
              <MenuSeparator />
              <MenuItem
                variant="destructive"
                onClick={() => void handleBotMutation(`remove:${bot.id}`, bot, { type: "remove" })}
              >
                {gt("Remove")}
              </MenuItem>
            </>
          ) : null}
        </MenuPopup>
      </Menu>
    </span>
  );

  const renderBotRow = (bot: SilanSidebarBotRow) => {
    const isSelected = activeCompanion?.kind === "bot" && activeCompanion.botId === bot.id;
    const isNowLinked = !isSelected && featuredNowBotId === bot.id;
    const formattedSubtitle = bot.subtitle ? formatBotSubtitle(bot.subtitle, gt) : null;
    const twoLine = formattedSubtitle !== null;
    const isTemporary = bot.tenancy === "temporary";

    const rowButton = (
      <button
        type="button"
        aria-current={isSelected ? "page" : undefined}
        onClick={() => goToBot(bot.id)}
        className={cn(
          "flex min-w-0 flex-1 cursor-pointer items-center rounded-lg text-start outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          isMobile ? "gap-2.5 py-1" : "gap-3 py-1.5",
        )}
      >
        <SilanCompanionAvatar
          avatar={bot.avatar}
          diameterPx={isMobile ? 22 : 28}
          state={bot.ringState}
        />
        <span className="flex min-w-0 flex-1 flex-col justify-center">
          <span
            className={cn(
              "truncate text-sm leading-5",
              isSelected
                ? "font-medium text-foreground"
                : twoLine || bot.ringState !== "idle"
                  ? "text-foreground"
                  : "text-muted-foreground group-hover/row:text-foreground",
            )}
          >
            {bot.name}
          </span>
          {formattedSubtitle ? (
            <span
              className={cn(
                "truncate text-xs leading-4",
                formattedSubtitle.tone === "ochre"
                  ? "text-silan-ochre-foreground"
                  : formattedSubtitle.tone === "brick"
                    ? "text-destructive"
                    : "text-muted-foreground",
              )}
            >
              {formattedSubtitle.text}
            </span>
          ) : null}
        </span>
      </button>
    );

    return (
      <div
        key={bot.id}
        data-silan-row=""
        data-silan-bot-row={bot.id}
        data-selected={isSelected ? "" : undefined}
        data-now-linked={isNowLinked ? "" : undefined}
        className={cn(
          "group/row relative flex items-center gap-1 px-2.5 hover:bg-silan-row data-selected:bg-silan-row-on data-selected:hover:bg-silan-row-on",
          twoLine && !isMobile ? "min-h-13.5" : "min-h-(--silan-row-h)",
        )}
      >
        {!twoLine && bot.summary ? (
          <Tooltip>
            <TooltipTrigger render={rowButton} />
            <TooltipPopup side="right">{`${bot.runnerLabel} · ${bot.summary}`}</TooltipPopup>
          </Tooltip>
        ) : (
          rowButton
        )}
        <div className="flex shrink-0 items-center gap-1.5 text-xs">
          {!twoLine ? (
            <span className="hidden text-muted-foreground group-hover/row:inline">
              {bot.runnerLabel}
            </span>
          ) : null}
          {isTemporary ? (
            <InlineButton onClick={() => goToBot(bot.id, "keep")}>
              {gt("Keep", { $context: "silan keep temporary bot" })}
            </InlineButton>
          ) : null}
          {renderBotRowMenu(bot)}
        </div>
      </div>
    );
  };

  const groupMetaById = new Map(
    (botRoster?.groups ?? []).map((grp) => [
      grp.id,
      {
        spaceId: grp.spaceId ?? null,
        participantCount: grp.members.length + (grp.lead.kind === "silan" ? 1 : 0),
      },
    ]),
  );
  const groupBadgeWord = gt("Group", { $context: "silan group breadcrumb" });

  const renderGroupRow = (group: SilanSidebarGroupRow) => {
    const isSelected = activeCompanion?.kind === "group" && activeCompanion.groupId === group.id;
    const sub = formatGroupSubtitle(group, isChinese, gt);
    const meta = groupMetaById.get(group.id);
    const count =
      meta?.participantCount ??
      (group.subtitle.kind === "leadSummary" ? group.subtitle.memberCount : undefined);

    return (
      <div
        key={group.id}
        data-silan-row=""
        data-silan-group-row={group.id}
        data-selected={isSelected ? "" : undefined}
        className="group/row relative flex min-h-14 items-center gap-1 px-3 hover:bg-silan-row data-selected:bg-silan-row-on data-selected:hover:bg-silan-row-on"
      >
        <button
          type="button"
          aria-current={isSelected ? "page" : undefined}
          onClick={() => goToGroup(group.id)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-lg py-1.5 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <SilanGroupAvatar
            front={group.frontAvatar}
            back={group.backAvatar}
            state={group.ringState}
          />
          <span className="flex min-w-0 flex-1 flex-col justify-center">
            <span className="flex min-w-0 items-center gap-1.5">
              <span
                className={cn(
                  "truncate text-sm leading-5 text-foreground",
                  isSelected && "font-medium",
                )}
              >
                {group.title}
              </span>
              <span className="shrink-0 text-2xs leading-4 text-muted-foreground tabular-nums">
                {count !== undefined ? `${groupBadgeWord} · ${count}` : groupBadgeWord}
              </span>
            </span>
            <span
              className={cn(
                "truncate text-xs leading-4",
                sub.tone === "ochre"
                  ? "text-silan-ochre-foreground"
                  : sub.tone === "brick"
                    ? "text-destructive"
                    : "text-muted-foreground",
              )}
            >
              {sub.text}
            </span>
          </span>
        </button>
        <span className={rowHoverRevealClass}>
          <Menu>
            <IconBtnTooltip label={gt("More actions")}>
              <MenuTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt("More actions for {name}", { name: group.title })}
                    disabled={pendingActionKey !== null}
                  />
                }
              >
                <EllipsisIcon strokeWidth={1.5} />
              </MenuTrigger>
            </IconBtnTooltip>
            <MenuPopup align="end">
              <MenuItem onClick={() => goToGroup(group.id, { panel: "manage" })}>
                {gt("Manage group…")}
              </MenuItem>
              <MenuItem
                onClick={() => goToGroup(group.id, { panel: "manage", dialog: "addMember" })}
              >
                {gt("Add member…", { $context: "silan group menu" })}
              </MenuItem>
              <MenuItem onClick={() => goToGroup(group.id, { panel: "manage", dialog: "rename" })}>
                {gt("Rename")}
              </MenuItem>
              {group.runningBotIds.length > 0 && canStopBot ? (
                <MenuItem onClick={() => void handleStopGroupTasks(group)}>
                  {gt("Stop running tasks")}
                </MenuItem>
              ) : null}
              {canMutateGroup ? (
                <MenuItem onClick={() => void handleArchiveGroup(group)}>
                  {gt("Archive group")}
                </MenuItem>
              ) : null}
              <MenuSeparator />
              <MenuItem
                variant="destructive"
                onClick={() => goToGroup(group.id, { dialog: "dissolve" })}
              >
                {gt("Dissolve group")}
              </MenuItem>
            </MenuPopup>
          </Menu>
        </span>
      </div>
    );
  };

  const renderSearchAndCategoryCreateBanner = () => (
    <>
      {searchOpen ? (
        <div className="mt-1.5 mb-1 flex h-8 items-center gap-1.5 rounded-lg border border-input bg-background px-2.5">
          <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.5} />
          <input
            ref={focusOnMount}
            type="text"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setSearchOpen(false);
                setSearchQuery("");
              }
            }}
            placeholder={gt("Search", { $context: "silan sidebar bots search" })}
            aria-label={gt("Search bots")}
            className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
          />
          {searchQuery ? (
            <button
              type="button"
              aria-label={gt("Clear search")}
              onClick={() => setSearchQuery("")}
              className="grid size-5 shrink-0 cursor-pointer place-items-center rounded text-muted-foreground hover:text-foreground"
            >
              <XIcon className="size-3.5" strokeWidth={1.5} />
            </button>
          ) : null}
        </div>
      ) : null}
      {creatingCategory ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void submitNewCategory();
          }}
          className="mt-1.5 mb-1 flex flex-col gap-1 px-1"
        >
          <div className="flex h-8 items-center gap-1.5 rounded-lg border border-input bg-background px-2.5 text-xs">
            <input
              ref={focusOnMount}
              type="text"
              maxLength={64}
              value={newCategoryName}
              onChange={(event) => {
                setNewCategoryName(event.target.value);
                if (categoryError) setCategoryError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  setCreatingCategory(false);
                  setCategoryError(null);
                }
              }}
              placeholder={gt("Category name", { $context: "silan sidebar bot category input" })}
              aria-label={gt("Category name")}
              className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
            />
            <InlineButton type="submit" disabled={pendingActionKey === "create-category"}>
              {gt("Add")}
            </InlineButton>
            <button
              type="button"
              aria-label={gt("Cancel")}
              onClick={() => {
                setCreatingCategory(false);
                setCategoryError(null);
              }}
              className="grid size-5 shrink-0 cursor-pointer place-items-center rounded text-muted-foreground hover:text-foreground"
            >
              <XIcon className="size-3.5" strokeWidth={1.5} />
            </button>
          </div>
          {categoryError ? (
            <p role="alert" className="px-1 text-xs text-destructive">
              {categoryError}
            </p>
          ) : null}
        </form>
      ) : categoryError ? (
        <p role="alert" className="px-3 py-1 text-xs text-destructive">
          {categoryError}
        </p>
      ) : null}
    </>
  );

  const visibleSpaceRows = [...activeSpaces, ...settledSpaces];
  const liveSetAsideSpaces =
    environmentId === null
      ? []
      : selectSetAsideSpaces([
          {
            environmentId,
            environmentLabel: "",
            entries: spaceEntries,
          },
        ]);
  const displayedSetAsideSpaces = (() => {
    const liveKeys = new Set(liveSetAsideSpaces.map((row) => row.key));
    const retained = [...retainedSetAsideSpaces.values()].filter((row) => !liveKeys.has(row.key));
    return [...liveSetAsideSpaces, ...retained].toSorted(
      (left, right) =>
        right.space.updatedAt.localeCompare(left.space.updatedAt) ||
        right.space.id.localeCompare(left.space.id),
    );
  })();
  const setAsideSummary = summarizeQuietSetAsideSpaces({
    spaceKeys: displayedSetAsideSpaces.map((row) => row.key),
    collapsedKeys: collapsedSpaceRestoreKeys,
    retainedCount: retainedSetAsideSpaces.size,
  });
  const validVisibleSpaceIds = new Set<string>(visibleSpaceRows.map((s) => s.id));
  const groupSpaceIdById = new Map<string, string | null>(
    (botRoster?.groups ?? []).map((grp) => [grp.id, grp.spaceId ?? null]),
  );
  const { spaceGroupsBySpaceId, standaloneGroups, temporaryBots } = partitionSilanSidebarCompanions(
    {
      helpingItems: botSections.helpingOut?.items ?? [],
      groupSpaceIdById,
      visibleSpaceIds: validVisibleSpaceIds,
    },
  );
  const hasAnyGroups = standaloneGroups.length > 0 || spaceGroupsBySpaceId.size > 0;
  const hasStandaloneGroups = standaloneGroups.length > 0;
  const hasHelpingOut = temporaryBots.length > 0;
  const firstCompanionSection = resolveFirstCompanionSection({
    hasStandaloneGroups,
    hasTemporaryBots: hasHelpingOut,
    hasCategories: botSections.categories.length > 0,
  });
  const defaultTopicLimit = isMobile ? 2 : 6;
  const shownOtherTopics = showAllOtherTopics
    ? otherTopics
    : otherTopics.slice(0, defaultTopicLimit);
  const allSidebarBots = [...temporaryBots, ...botSections.categories.flatMap((c) => c.bots)];
  const waitingBotCount = allSidebarBots.filter(
    (b) => b.ringState === "wait" || b.ringState === "err",
  ).length;
  const showCompactMobileBotsBar =
    isUltraNarrow &&
    !mobileBotsExpanded &&
    !searchOpen &&
    allSidebarBots.length > 0 &&
    !hasAnyGroups;

  const renderEmptyBotsHint = () => (
    <p data-silan-no-bots="" className="px-2.5 py-1 text-xs leading-relaxed text-muted-foreground">
      {gt("No other Bots yet. Ask Silan to draft one when needed.")}{" "}
      <InlineButton onClick={() => goToBotHub("draft")}>
        {gt("Draft a Bot…", { $context: "silan sidebar empty bot action" })}
      </InlineButton>
    </p>
  );

  return (
    <div data-silan-sidebar-list="" className={cn("flex flex-col", offline && "opacity-45")}>
      {/* 1. Spaces Section */}
      <section aria-label={gt("Spaces")} data-silan-sidebar-spaces="">
        <div className="flex h-6 items-center px-2 pt-1 pb-1 text-2xs leading-3.75 text-muted-foreground">
          <span>{gt("Spaces")}</span>
          <span className="flex-1" />
          <IconBtnTooltip label={gt("New space")}>
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt("New space")}
              onClick={() => {
                setCreateSpaceSeedConvId(null);
                setCreateSpaceOpen(true);
              }}
            >
              <PlusIcon strokeWidth={1.6} />
            </Button>
          </IconBtnTooltip>
        </div>

        {visibleSpaceRows.length === 0 ? (
          <p
            data-silan-no-spaces=""
            className="px-2.5 py-1 text-xs leading-relaxed text-muted-foreground"
          >
            {gt("No spaces yet. Create one whenever ongoing work takes shape.")}{" "}
            <InlineButton
              onClick={() => {
                setCreateSpaceSeedConvId(null);
                setCreateSpaceOpen(true);
              }}
            >
              {gt("New space", { $context: "silan sidebar empty space action" })}
            </InlineButton>
          </p>
        ) : (
          visibleSpaceRows.map((space) => {
            const spaceGroups = spaceGroupsBySpaceId.get(space.id) ?? [];
            const hasChildren = spaceGroups.length > 0 || space.activeChildren.length > 0;
            const defaultExpanded = spaceGroups.length > 0;
            const expanded = defaultExpanded
              ? !toggledSpaceIds.has(space.id)
              : toggledSpaceIds.has(space.id);
            const isSelected = activeSpaceId === space.id;
            const hoverSummary = formatSpaceHoverSummary(space, isChinese, gt);
            const youBadgeLabel = gt("You", {
              $context: "silan project child user badge",
            });

            const spacePrimaryButton = (
              <button
                type="button"
                aria-current={isSelected ? "page" : undefined}
                onClick={() => goToSpace(space.id)}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-lg py-1.5 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              >
                <span
                  className={cn("relative inline-block shrink-0", isMobile ? "size-5" : "size-6")}
                >
                  <SilanSpaceSeal
                    space={space}
                    state={space.ringState}
                    size={isMobile ? "sm" : "md"}
                    dimmed={space.status === "completed" || space.status === "abandoned"}
                  />
                  {space.leadBot ? (
                    <span
                      data-silan-cutout=""
                      className="absolute -end-1 -bottom-1 inline-flex rounded-full"
                    >
                      <SilanCompanionAvatar
                        avatar={space.leadBot.avatar}
                        diameterPx={14}
                        state="idle"
                      />
                    </span>
                  ) : null}
                </span>
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate text-sm leading-5",
                    isSelected ? "font-medium text-foreground" : "text-foreground",
                    (space.status === "completed" || space.status === "abandoned") &&
                      "text-muted-foreground",
                  )}
                >
                  {space.title}
                </span>
                {hoverSummary ? (
                  <span className="hidden max-w-28 truncate text-xs text-muted-foreground group-hover/proj:inline">
                    {hoverSummary}
                  </span>
                ) : null}
              </button>
            );

            return (
              <div key={space.id} data-silan-space-item={space.id}>
                <div
                  data-silan-row=""
                  data-selected={isSelected ? "" : undefined}
                  className="group/proj relative flex min-h-(--silan-row-h) items-center gap-1 ps-1.5 pe-2.5 hover:bg-silan-row data-selected:bg-silan-row-on data-selected:hover:bg-silan-row-on"
                >
                  {hasChildren ? (
                    <button
                      type="button"
                      aria-label={gt("Toggle items in {space}", { space: space.title })}
                      aria-expanded={expanded}
                      onClick={() => toggleSpaceExpand(space.id)}
                      className="grid size-5 shrink-0 cursor-pointer place-items-center rounded text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
                    >
                      <ChevronRightIcon
                        aria-hidden="true"
                        strokeWidth={1.75}
                        className={cn("size-3.5 transition-transform", expanded && "rotate-90")}
                      />
                    </button>
                  ) : (
                    <span aria-hidden="true" className="size-5 shrink-0" />
                  )}

                  {hoverSummary ? (
                    <Tooltip>
                      <TooltipTrigger render={spacePrimaryButton} />
                      <TooltipPopup side="right">{hoverSummary}</TooltipPopup>
                    </Tooltip>
                  ) : (
                    spacePrimaryButton
                  )}

                  <span className={projHoverRevealClass}>
                    <Menu>
                      <IconBtnTooltip label={gt("More actions")}>
                        <MenuTrigger
                          render={
                            <Button
                              size="icon-xs"
                              variant="ghost-muted"
                              aria-label={gt("More actions for {name}", {
                                name: space.title,
                              })}
                            />
                          }
                        >
                          <EllipsisIcon strokeWidth={1.5} />
                        </MenuTrigger>
                      </IconBtnTooltip>
                      <MenuPopup align="end">
                        <MenuItem onClick={() => goToSpace(space.id)}>{gt("Open space")}</MenuItem>
                        <MenuItem onClick={() => goToSpace(space.id, "mount")}>
                          {gt("Manage mounts…")}
                        </MenuItem>
                        <MenuItem
                          onClick={() => void updateSpaceMeta(space.id, { pinned: !space.pinned })}
                        >
                          {space.pinned ? sidebarUnpinLabel : sidebarPinLabel}
                        </MenuItem>
                        <MenuSeparator />
                        {space.status === "active" ? (
                          <MenuItem onClick={() => void setSpaceStatus(space.id, "paused")}>
                            {gt("Pause space")}
                          </MenuItem>
                        ) : (
                          <MenuItem onClick={() => void setSpaceStatus(space.id, "active")}>
                            {gt("Resume space")}
                          </MenuItem>
                        )}
                      </MenuPopup>
                    </Menu>
                  </span>
                </div>

                {expanded && hasChildren ? (
                  <div data-silan-space-children={space.id} className="flex flex-col pb-1">
                    {spaceGroups.map((spaceGroup) => {
                      const isGroupSelected =
                        activeCompanion?.kind === "group" &&
                        activeCompanion.groupId === spaceGroup.id;
                      const participantCount = groupMetaById.get(spaceGroup.id)?.participantCount;
                      return (
                        <div
                          key={spaceGroup.id}
                          data-silan-row=""
                          data-silan-group-row={spaceGroup.id}
                          data-selected={isGroupSelected ? "" : undefined}
                          className="group/row relative flex h-8.5 items-center rounded-lg ps-7 pe-2.5 hover:bg-silan-row data-selected:bg-silan-row-on data-selected:hover:bg-silan-row-on"
                        >
                          <button
                            type="button"
                            aria-current={isGroupSelected ? "page" : undefined}
                            onClick={() => goToGroup(spaceGroup.id)}
                            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg py-1 text-start text-xs leading-4.5 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                          >
                            <SilanGroupAvatar
                              front={spaceGroup.frontAvatar}
                              back={spaceGroup.backAvatar}
                              state={spaceGroup.ringState}
                            />
                            <span
                              className={cn(
                                "min-w-0 flex-1 truncate",
                                isGroupSelected
                                  ? "font-medium text-foreground"
                                  : "text-foreground/90 group-hover/row:text-foreground",
                              )}
                            >
                              {spaceGroup.title}
                            </span>
                            <span className="shrink-0 text-2xs leading-4 text-muted-foreground tabular-nums">
                              {participantCount !== undefined
                                ? `${groupBadgeWord} · ${participantCount}`
                                : groupBadgeWord}
                            </span>
                          </button>
                        </div>
                      );
                    })}
                    {space.activeChildren.map((child) => {
                      const childConv =
                        child.jump.kind === "conversation"
                          ? conversationById.get(child.jump.conversationId)
                          : undefined;
                      const isForkedChild = Boolean(childConv?.forkedFrom);
                      const forkTooltip = childConv
                        ? formatForkSidebarTooltip(childConv)
                        : undefined;
                      const isChildSelected =
                        child.jump.kind === "conversation"
                          ? onSilanRoute && activeConversationId === child.jump.conversationId
                          : child.jump.kind === "bot"
                            ? activeCompanion?.kind === "bot" &&
                              activeCompanion.botId === child.jump.botId
                            : environmentId !== null &&
                              (pathname === `/${environmentId}/${child.jump.threadId}` ||
                                pathname ===
                                  `/${encodeURIComponent(environmentId)}/${encodeURIComponent(child.jump.threadId)}`);
                      const rowButton = (
                        <button
                          key={child.key}
                          type="button"
                          data-silan-row=""
                          data-selected={isChildSelected ? "" : undefined}
                          aria-current={isChildSelected ? "page" : undefined}
                          onClick={() => handleChildJump(child)}
                          className={cn(
                            "flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-lg ps-8 pe-3 text-start text-xs leading-4.5 outline-none hover:bg-silan-row hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-selected:bg-silan-row-on data-selected:hover:bg-silan-row-on",
                            isChildSelected
                              ? "font-medium text-foreground"
                              : "text-muted-foreground",
                          )}
                        >
                          {child.actor.kind === "you" ? (
                            <span
                              aria-hidden="true"
                              data-silan-me-badge={child.ringState}
                              className="grid size-4.5 shrink-0 place-items-center rounded-full text-3xs leading-none text-foreground select-none"
                            >
                              {youBadgeLabel}
                            </span>
                          ) : (
                            <SilanCompanionAvatar
                              avatar={child.actor.avatar}
                              diameterPx={18}
                              state={child.ringState}
                            />
                          )}
                          <span className="min-w-0 flex-1 truncate">
                            {child.jump.kind === "conversation"
                              ? resolveSilanTopicDisplayTitle({
                                  title: child.title,
                                  messages: silanConvState.details.get(child.jump.conversationId)
                                    ?.messages,
                                  fallback: gt("New topic"),
                                })
                              : child.title || gt("New topic")}
                          </span>
                          {child.actor.kind === "you" || child.actor.kind === "work" ? (
                            child.actor.runnerLabel ? (
                              <span className="shrink-0 text-xs text-muted-foreground">
                                {child.actor.runnerLabel}
                              </span>
                            ) : null
                          ) : null}
                          {isForkedChild ? (
                            <GitForkIcon
                              aria-hidden="true"
                              strokeWidth={1.5}
                              data-silan-fork-cue=""
                              className="size-3 shrink-0 text-muted-foreground/70 transition-opacity duration-(--silan-dur-press,120ms) ease-out"
                            />
                          ) : null}
                        </button>
                      );
                      return forkTooltip ? (
                        <Tooltip key={child.key}>
                          <TooltipTrigger delay={400} render={rowButton} />
                          <TooltipPopup side="right">{forkTooltip}</TooltipPopup>
                        </Tooltip>
                      ) : (
                        rowButton
                      );
                    })}
                  </div>
                ) : null}
              </div>
            );
          })
        )}

        {setAsideSummary.showRow ? (
          <div data-silan-sidebar-set-aside="" className="mt-1 flex flex-col">
            <button
              type="button"
              aria-expanded={setAsideExpanded}
              onClick={() => setSetAsideExpanded((prev) => !prev)}
              className="flex h-8 w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2 text-xs text-muted-foreground transition-colors hover:bg-silan-row hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <ChevronRightIcon
                  aria-hidden="true"
                  strokeWidth={1.5}
                  className={cn(
                    "size-3.5 shrink-0 transition-transform",
                    setAsideExpanded && "rotate-90",
                  )}
                />
                <span className="truncate tabular-nums">
                  {setAsideSummary.visibleCount > 0
                    ? gt("Set aside · {count, plural, one {# space} other {# spaces}}", {
                        count: setAsideSummary.visibleCount,
                      })
                    : gt("Set aside")}
                </span>
              </span>
              <span className="shrink-0 text-muted-foreground">
                {setAsideExpanded
                  ? gt("Collapse", { $context: "silan archived disclosure" })
                  : gt("Expand", { $context: "silan archived disclosure" })}
              </span>
            </button>

            <div
              className="silan-collapse-row"
              data-collapsed={!setAsideExpanded ? "true" : undefined}
            >
              <div inert={!setAsideExpanded} className="flex flex-col ps-3 pt-0.5">
                {displayedSetAsideSpaces.map((row) => {
                  const isCollapsed = collapsedSpaceRestoreKeys.has(row.key);
                  return (
                    <div
                      key={row.key}
                      className="silan-collapse-row"
                      data-collapsed={isCollapsed ? "true" : undefined}
                    >
                      <div className="flex h-8.5 items-center justify-between gap-2 rounded-lg px-2 text-xs text-muted-foreground hover:bg-silan-row">
                        <span className="inline-flex min-w-0 items-center gap-2">
                          <SilanSpaceSeal space={row.space} size="sm" dimmed />
                          <span className="truncate">{row.space.title}</span>
                        </span>
                        <Button
                          type="button"
                          variant="primary-text"
                          size="xs"
                          disabled={
                            !canMutateSpace || pendingSpaceRestoreKeys.has(row.key) || isCollapsed
                          }
                          aria-label={gt("Restore {title}", { title: row.space.title })}
                          onClick={() => void handleRestoreSetAsideSpace(row)}
                        >
                          {gt("Restore")}
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        ) : null}
      </section>

      {/* 2. Other Topics Section */}
      <section aria-label={gt("Other topics")} data-silan-sidebar-other-topics="">
        <div
          className={cn(
            "flex items-center px-2 pb-1 text-2xs leading-3.75 text-muted-foreground",
            isMobile ? "pt-2.5" : "pt-3.5",
          )}
        >
          <button
            type="button"
            aria-expanded={!otherTopicsCollapsed}
            onClick={() => setOtherTopicsCollapsed((prev) => !prev)}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded py-0.5 text-start outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            <span>{gt("Other topics")}</span>
            {(isMobile || otherTopicsCollapsed) && otherTopics.length > 0 ? (
              <span className="tabular-nums text-muted-foreground">· {otherTopics.length}</span>
            ) : null}
          </button>
          <IconBtnTooltip label={gt("New topic")}>
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt("New topic")}
              onClick={startLooseTopic}
            >
              <PlusIcon strokeWidth={1.5} />
            </Button>
          </IconBtnTooltip>
        </div>

        {!otherTopicsCollapsed && otherTopics.length > 0 ? (
          <div className="flex flex-col">
            {shownOtherTopics.map((topic) => {
              const isSelectedTopic = onSilanRoute && activeConversationId === topic.id;
              const topicConv = conversationById.get(topic.id);
              const isForkedTopic = Boolean(topicConv?.forkedFrom);
              const forkTooltip = topicConv ? formatForkSidebarTooltip(topicConv) : undefined;
              const displayTitle = resolveSilanTopicDisplayTitle({
                title: topic.title,
                messages: silanConvState.details.get(topic.id)?.messages,
                fallback: gt("New topic"),
              });
              return (
                <div
                  key={topic.id}
                  data-silan-row=""
                  data-silan-loose-topic={topic.id}
                  data-selected={isSelectedTopic ? "" : undefined}
                  className={cn(
                    "group/row relative flex items-center gap-1 px-3 hover:bg-silan-row data-selected:bg-silan-row-on data-selected:hover:bg-silan-row-on",
                    isMobile ? "min-h-7.5" : "min-h-8.5",
                  )}
                >
                  {(() => {
                    const topicButton = (
                      <button
                        type="button"
                        aria-current={isSelectedTopic ? "page" : undefined}
                        onClick={() => openTopicConversation(topic.id)}
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-lg py-1 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                      >
                        {topic.busy ? (
                          <span
                            data-silan-spin-ring=""
                            aria-hidden="true"
                            className="size-3 shrink-0"
                          />
                        ) : isForkedTopic ? (
                          <GitForkIcon
                            aria-hidden="true"
                            strokeWidth={1.5}
                            data-silan-fork-cue=""
                            className="size-3.5 shrink-0 text-muted-foreground"
                          />
                        ) : (
                          <MessageCircleIcon
                            aria-hidden="true"
                            className="size-3.5 shrink-0 text-muted-foreground"
                          />
                        )}
                        <span
                          className={cn(
                            "min-w-0 flex-1 truncate text-xs leading-5",
                            isSelectedTopic
                              ? "font-medium text-foreground"
                              : "text-muted-foreground group-hover/row:text-foreground",
                          )}
                        >
                          {displayTitle}
                        </span>
                      </button>
                    );
                    return forkTooltip ? (
                      <Tooltip>
                        <TooltipTrigger delay={400} render={topicButton} />
                        <TooltipPopup side="right">{forkTooltip}</TooltipPopup>
                      </Tooltip>
                    ) : (
                      topicButton
                    );
                  })()}

                  <span className={rowHoverRevealClass}>
                    <Menu>
                      <IconBtnTooltip label={gt("More actions")}>
                        <MenuTrigger
                          render={
                            <Button
                              size="icon-xs"
                              variant="ghost-muted"
                              aria-label={gt("More actions for {name}", {
                                name: displayTitle,
                              })}
                            />
                          }
                        >
                          <EllipsisIcon strokeWidth={1.5} />
                        </MenuTrigger>
                      </IconBtnTooltip>
                      <MenuPopup align="end">
                        {visibleSpaceRows.map((sp) => (
                          <MenuItem
                            key={sp.id}
                            onClick={() => void assignConversationToSpace(topic.id, sp.id)}
                          >
                            {gt("Move to “{space}”", { space: sp.title })}
                          </MenuItem>
                        ))}
                        {visibleSpaceRows.length > 0 ? <MenuSeparator /> : null}
                        <MenuItem
                          onClick={() => {
                            setCreateSpaceSeedConvId(topic.id);
                            setCreateSpaceOpen(true);
                          }}
                        >
                          {gt("New space with this topic…")}
                        </MenuItem>
                      </MenuPopup>
                    </Menu>
                  </span>
                </div>
              );
            })}

            {otherTopics.length > defaultTopicLimit ? (
              <button
                type="button"
                onClick={() => setShowAllOtherTopics((prev) => !prev)}
                className="flex h-7 w-full cursor-pointer items-center rounded-lg px-3 text-start text-xs text-muted-foreground hover:bg-silan-row hover:text-foreground"
              >
                {showAllOtherTopics
                  ? gt("Show fewer topics")
                  : gt("Show all {count} topics", { count: otherTopics.length })}
              </button>
            ) : null}
          </div>
        ) : null}
      </section>

      {createSpaceOpen ? (
        <SilanCreateSpaceDialog
          open={createSpaceOpen}
          onOpenChange={(open) => {
            setCreateSpaceOpen(open);
            if (!open) setCreateSpaceSeedConvId(null);
          }}
          initialTitle={resolveSilanSeedSpaceInitialTitle(
            silanConvState.conversations,
            createSpaceSeedConvId,
          )}
          mountableProjects={mountableProjects}
          mountSharingMap={mountSharingMap}
          onSubmit={async (values) => {
            const result = await createSpace({
              title: values.title,
              goal: values.goal,
              mountProjectIds: values.mountProjectIds,
              localMounts: values.localMounts,
              ...(createSpaceSeedConvId ? { conversationIds: [createSpaceSeedConvId] } : {}),
            });
            if (!result.ok) return result;
            goToSpace(result.spaceId);
            return { ok: true };
          }}
        />
      ) : null}

      {/* 3. Bots & Groups Sections */}
      {showCompactMobileBotsBar ? (
        <section aria-label={gt("Bots")}>
          <div className="flex items-center px-2 pt-2.5 pb-1 text-xs leading-4 text-muted-foreground">
            <button
              type="button"
              aria-expanded={false}
              onClick={() => setMobileBotsExpanded(true)}
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded py-0.5 text-start outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              <span>{gt("Bots")}</span>
            </button>
            {renderBotActionsControl()}
          </div>
          <button
            type="button"
            data-silan-bots-compact-bar=""
            onClick={() => setMobileBotsExpanded(true)}
            className="flex min-h-9 w-full cursor-pointer items-center gap-2 rounded-lg bg-background px-2.5 py-1 text-start text-xs ring-1 ring-border ring-inset outline-none hover:bg-silan-row focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            <span className="inline-flex items-center">
              {allSidebarBots.slice(0, 3).map((bot, idx) => (
                <span
                  key={bot.id}
                  data-silan-cutout=""
                  className={cn("inline-flex rounded-full", idx > 0 && "-ms-1.5")}
                >
                  <SilanCompanionAvatar avatar={bot.avatar} diameterPx={19} state={bot.ringState} />
                </span>
              ))}
            </span>
            <span className="truncate text-muted-foreground">
              {gt("{count, plural, one {# Bot} other {# Bots}}", {
                count: allSidebarBots.length,
              })}
            </span>
            {waitingBotCount > 0 ? (
              <span className="shrink-0 font-medium text-silan-ochre-foreground">
                {gt("· {count} waiting", { count: waitingBotCount })}
              </span>
            ) : null}
            <ChevronRightIcon
              aria-hidden="true"
              className="ms-auto size-3.5 shrink-0 text-muted-foreground"
              strokeWidth={1.6}
            />
          </button>
        </section>
      ) : !botSections.hasAnyRosterItems && !botRosterLoading ? (
        <section aria-label={gt("Bots")}>
          <div className="flex items-center px-2 pt-3.5 pb-1 text-2xs leading-3.75 text-muted-foreground">
            <span>{gt("Bots")}</span>
            <span className="flex-1" />
            {renderBotActionsControl()}
          </div>
          {renderSearchAndCategoryCreateBanner()}
          {renderEmptyBotsHint()}
        </section>
      ) : (
        <>
          {hasStandaloneGroups ? (
            <section
              aria-label={gt("Groups", { $context: "silan sidebar groups section" })}
              data-silan-sidebar-groups=""
            >
              <div className="flex items-center px-2 pt-4 pb-1 text-xs leading-4 text-muted-foreground">
                <button
                  type="button"
                  aria-expanded={!groupsCollapsed}
                  onClick={() => setGroupsCollapsed((prev) => !prev)}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded py-0.5 text-start outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                >
                  <span className="truncate">
                    {gt("Groups", { $context: "silan sidebar groups section" })}
                  </span>
                  {groupsCollapsed ? (
                    <span className="tabular-nums text-muted-foreground">
                      {standaloneGroups.length}
                    </span>
                  ) : null}
                </button>
                {firstCompanionSection === "groups" ? renderBotActionsControl() : null}
                {groupsCollapsed ? (
                  <ChevronRightIcon
                    aria-hidden="true"
                    strokeWidth={1.5}
                    className="ms-1 size-3.5 shrink-0 text-muted-foreground"
                  />
                ) : null}
              </div>
              {firstCompanionSection === "groups" ? renderSearchAndCategoryCreateBanner() : null}
              {!groupsCollapsed ? (
                <div className="flex flex-col">{standaloneGroups.map(renderGroupRow)}</div>
              ) : null}
            </section>
          ) : null}

          {botSections.helpingOut && hasHelpingOut ? (
            <section aria-label={temporarySectionLabel}>
              <div className="flex items-center px-2 pt-4 pb-1 text-xs leading-4 text-muted-foreground">
                <button
                  type="button"
                  aria-expanded={!botSections.helpingOut.collapsed}
                  onClick={() => setHelpingOutCollapsed((prev) => !prev)}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded py-0.5 text-start outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                >
                  <span className="truncate">{temporarySectionLabel}</span>
                  {botSections.helpingOut.collapsed ? (
                    <span className="tabular-nums text-muted-foreground">
                      {temporaryBots.length}
                    </span>
                  ) : null}
                </button>
                {firstCompanionSection === "helpingOut" ? renderBotActionsControl() : null}
                {botSections.helpingOut.collapsed ? (
                  <ChevronRightIcon
                    aria-hidden="true"
                    strokeWidth={1.5}
                    className="ms-1 size-3.5 shrink-0 text-muted-foreground"
                  />
                ) : null}
              </div>
              {firstCompanionSection === "helpingOut"
                ? renderSearchAndCategoryCreateBanner()
                : null}
              {!botSections.helpingOut.collapsed ? (
                <div className="flex flex-col">{temporaryBots.map(renderBotRow)}</div>
              ) : null}
            </section>
          ) : null}

          {firstCompanionSection === "empty" ? (
            <section aria-label={gt("Bots")}>
              <div className="flex items-center px-2 pt-4 pb-1 text-xs leading-4 text-muted-foreground">
                <span>{gt("Bots")}</span>
                <span className="flex-1" />
                {renderBotActionsControl()}
              </div>
              {renderSearchAndCategoryCreateBanner()}
              {!botSections.searchEmpty && !botRosterLoading ? renderEmptyBotsHint() : null}
            </section>
          ) : null}

          {botSections.categories.map((section, index) => {
            const isFirstBotSection = firstCompanionSection === "categories" && index === 0;
            const sectionTitle =
              section.name ??
              (hasHelpingOut || namedCategories.length > 0 ? gt("Permanent bots") : gt("Bots"));
            const isRenaming = section.id !== null && renamingCategoryId === section.id;

            return (
              <section key={section.id ?? "__uncategorized__"} aria-label={sectionTitle}>
                <div className="group/cat flex items-center px-2 pt-4 pb-1 text-xs leading-4 text-muted-foreground">
                  {isRenaming ? (
                    <form
                      onSubmit={(event) => {
                        event.preventDefault();
                        void submitRenameCategory(section);
                      }}
                      className="flex min-w-0 flex-1 items-center gap-1"
                    >
                      <input
                        ref={focusOnMount}
                        type="text"
                        maxLength={64}
                        value={renamingCategoryValue}
                        onChange={(event) => setRenamingCategoryValue(event.target.value)}
                        onBlur={() => void submitRenameCategory(section)}
                        onKeyDown={(event) => {
                          if (event.key === "Escape") {
                            setRenamingCategoryId(null);
                          }
                        }}
                        aria-label={gt("Rename category")}
                        className="h-6 min-w-0 flex-1 rounded border border-input bg-background px-2 text-xs text-foreground outline-none"
                      />
                    </form>
                  ) : section.id !== null && section.revision !== null ? (
                    <button
                      type="button"
                      aria-expanded={!section.collapsed}
                      onClick={() =>
                        void handleToggleCategory(
                          section.id!,
                          section.revision!,
                          !section.collapsed,
                        )
                      }
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded py-0.5 text-start outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                    >
                      <span className="truncate">{sectionTitle}</span>
                      {section.collapsed ? (
                        <span className="tabular-nums text-muted-foreground">
                          {section.bots.length}
                        </span>
                      ) : null}
                    </button>
                  ) : (
                    <span className="min-w-0 flex-1 truncate py-0.5">{sectionTitle}</span>
                  )}

                  {section.id !== null && canMutateCategory && !isRenaming ? (
                    <span className={catHoverRevealClass}>
                      <Menu>
                        <IconBtnTooltip label={gt("Category options")}>
                          <MenuTrigger
                            render={
                              <Button
                                size="icon-xs"
                                variant="ghost-muted"
                                aria-label={gt("Options for {category}", {
                                  category: sectionTitle,
                                })}
                              />
                            }
                          >
                            <EllipsisIcon strokeWidth={1.5} />
                          </MenuTrigger>
                        </IconBtnTooltip>
                        <MenuPopup align="end">
                          <MenuItem
                            onClick={() => {
                              setRenamingCategoryId(section.id);
                              setRenamingCategoryValue(section.name ?? "");
                            }}
                          >
                            {gt("Rename")}
                          </MenuItem>
                          {section.bots.length === 0 ? (
                            <>
                              <MenuSeparator />
                              <MenuItem
                                variant="destructive"
                                onClick={() => void handleDeleteCategory(section)}
                              >
                                {gt("Delete category")}
                              </MenuItem>
                            </>
                          ) : null}
                        </MenuPopup>
                      </Menu>
                    </span>
                  ) : null}

                  {isFirstBotSection ? renderBotActionsControl() : null}

                  {section.collapsed && !isRenaming ? (
                    <ChevronRightIcon
                      aria-hidden="true"
                      strokeWidth={1.5}
                      className="ms-1 size-3.5 shrink-0 text-muted-foreground"
                    />
                  ) : null}
                </div>

                {isFirstBotSection ? renderSearchAndCategoryCreateBanner() : null}

                {!section.collapsed ? (
                  <div className="flex flex-col">{section.bots.map(renderBotRow)}</div>
                ) : null}
              </section>
            );
          })}

          {botSections.searchEmpty ? (
            <div data-silan-search-empty="" className="flex flex-col items-start gap-2.5 px-3 py-4">
              <SilanEmptyIllustration id="search-empty" maxWidthPx={156} />
              <p className="text-xs leading-relaxed text-muted-foreground">
                {gt('Nothing matched "{query}".', { query: searchQuery.trim() })}
              </p>
              <span className="text-xs">
                <InlineButton onClick={() => setSearchQuery("")}>{gt("Clear search")}</InlineButton>
              </span>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
