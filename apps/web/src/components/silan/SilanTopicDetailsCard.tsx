import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { SilanCompanionAvatarInput } from "@t3tools/client-runtime/state/silan";
import { CommandId, type EnvironmentId, type ScopedThreadRef } from "@t3tools/contracts";
import type {
  SilanBotGroup,
  SilanBotId,
  SilanBotRosterEntry,
  SilanBotRunner,
  SilanBotRunnerOverride,
  SilanBotRunnerScope,
} from "@t3tools/contracts/silan/bots";
import {
  SilanRevision,
  type SilanConversationId,
  type SilanConversationMessage,
  type SilanMemory,
  type SilanMessageId,
  type SilanSpaceId,
  type SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import { SilanCommandId, type SilanRunSummary } from "@t3tools/contracts/silan/protocol";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import { Link, useNavigate } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import {
  ArrowUpRightIcon,
  BookOpenIcon,
  ChevronDownIcon,
  FileTextIcon,
  GitBranchIcon,
  PencilIcon,
  PlusIcon,
  UsersIcon,
} from "lucide-react";
import { useState, type MouseEvent, type RefObject } from "react";

import { useDiffPanelStore } from "../../diffPanelStore";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { randomUUID } from "../../lib/utils";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { useRightPanelStore } from "../../rightPanelStore";
import {
  extractBotCommandErrorMessage,
  isBotProviderUnavailableFailure,
  silanBots,
} from "../../silan/bots/botOperations";
import { resolveEffectiveBotRunner } from "../../silan/bots/botState.logic";
import {
  BotProviderUnavailableAlert,
  BotRunnerOverrideControl,
  describeBotRunnerUnavailable,
  type BotRunnerUnavailableNotice,
} from "../../silan/bots/SilanBotAvatar";
import { CreateGroupDialog } from "../../silan/bots/SilanGroupPage";
import {
  formatSilanCacheHitRate,
  formatSilanCompactTokens,
  formatSilanCostUsd,
} from "../../silan/settings/silanUsage.logic";
import {
  rememberSilanRouteSelection,
  setSilanActivePanel,
} from "../../silan/shell/silanShellState";
import { SilanCompanionAvatar } from "../../silan/silanAvatars";
import { SilanCreateSpaceDialog, SilanSpaceSeal, useSilanSpacesState } from "../../silan/spaces";
import { useEnvironmentQuery } from "../../state/query";
import {
  primaryServerKeybindingsAtom,
  providersIgnoringCheckedAtAtom,
  serverEnvironment,
} from "../../state/server";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { vcsEnvironment } from "../../state/vcs";
import { OpenInPicker } from "../chat/OpenInPicker";
import { ThreadDetailsCard } from "../chat/ThreadDetailsCard";
import { ThreadDetailsControl } from "../chat/ThreadDetailsControl";
import { ThreadDetailsSection } from "../chat/ThreadDetailsSection";
import { ThreadDetailsContext } from "../chat/ThreadDetailsUsage";
import GitActionsControl from "../GitActionsControl";
import { resolveChangesTotals } from "../GitActionsControl.logic";
import { Button, InlineButton } from "../ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { PopoverCreateHandle } from "../ui/popover";
import { Textarea } from "../ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { formatShortSilanMonthDay, shortenSilanMemoryLabel } from "./SilanConversation.logic";
import { SilanPaperQuote } from "./SilanPaper";
import {
  DEFAULT_SILAN_TOPIC_DETAILS_VISIBILITY,
  SILAN_TOPIC_DETAILS_ITEMS_STORAGE_KEY,
  resolveSilanTopicMemories,
  summarizeSilanTopicUsage,
  toggleSilanTopicDetailsItem,
  type SilanTopicDetailsItem,
} from "./SilanRightPanel.logic";
import type { WorkAvatarState } from "../../silan/chat/thinking/WorkApproval.logic";
import { silanEnvironmentSearch } from "../../silan/shell/silanSearch";

const TopicDetailsVisibilitySchema = Schema.Struct({
  workspace: Schema.Boolean,
  understanding: Schema.Boolean,
  memoriesAndNotes: Schema.Boolean,
  bots: Schema.Boolean,
  usage: Schema.Boolean,
});

const emptyRuns = Atom.make<ReadonlyMap<SilanMessageId, SilanRunSummary>>(new Map());

const topicRunTextsAtomFamily = Atom.family((key: string) => {
  const [environmentId, conversationId] = JSON.parse(key) as [EnvironmentId, SilanConversationId];
  return Atom.make((get) => {
    const runsAtom = silan.runs(environmentId)(conversationId);
    const runsMap = runsAtom ? get(runsAtom) : new Map<SilanMessageId, SilanRunSummary>();
    const texts: string[] = [];
    for (const run of runsMap.values()) {
      const text = get(silan.runText(environmentId)(conversationId)(run.id));
      if (text) texts.push(text);
    }
    return texts.join("\n");
  });
});

export interface TopicBotSummary {
  readonly botId: SilanBotId;
  readonly name: string;
  readonly headline: string;
  readonly state: WorkAvatarState;
  readonly avatar: SilanCompanionAvatarInput;
}

export function SilanTopicDetailsCard({
  hostRef,
  anchor,
  handle,
  forcePopover = false,
  environmentId,
  explicitEnvironmentId,
  conversationId,
  conversationSpaceId,
  conversationTitle,
  editable,
  messages,
  works,
  notes,
  memories,
  pinnedNoteId,
  topicBots,
  allBots,
  runnerOverrides,
  activeGroup,
  understandingSupported,
  onOpenNoteInPanel,
  onOpenWorkInPanel,
}: {
  readonly hostRef: ScopedThreadRef;
  readonly anchor: RefObject<Element | null>;
  readonly handle: ReturnType<typeof PopoverCreateHandle>;
  readonly forcePopover?: boolean | undefined;
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly conversationId: SilanConversationId;
  readonly conversationSpaceId: SilanSpaceId | null;
  readonly conversationTitle?: string | null | undefined;
  readonly editable: boolean;
  readonly messages: ReadonlyArray<SilanConversationMessage>;
  readonly works: ReadonlyArray<SilanWork>;
  readonly notes: ReadonlyArray<SilanNotePage>;
  readonly memories: ReadonlyArray<SilanMemory>;
  readonly pinnedNoteId: SilanWorkObjectId | null;
  readonly topicBots: ReadonlyArray<TopicBotSummary>;
  readonly allBots: ReadonlyArray<SilanBotRosterEntry>;
  readonly runnerOverrides?: ReadonlyArray<SilanBotRunnerOverride> | undefined;
  readonly activeGroup: SilanBotGroup | null;
  readonly understandingSupported: boolean;
  readonly onOpenNoteInPanel: (pageId: SilanWorkObjectId, title?: string) => void;
  readonly onOpenWorkInPanel: (work: SilanWork) => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const rawProviders = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const providerEntries = deriveProviderInstanceEntries(rawProviders);
  const setBotRunnerOverride = useAtomCommand(silanBots.setBotRunnerOverride, {
    reportFailure: false,
  });
  const [updatingBotRunnerId, setUpdatingBotRunnerId] = useState<SilanBotId | null>(null);
  const [botRunnerError, setBotRunnerError] = useState<string | null>(null);
  const [botRunnerUnavailableError, setBotRunnerUnavailableError] =
    useState<BotRunnerUnavailableNotice | null>(null);
  const availableEditors = serverConfig?.availableEditors ?? [];
  const { spaces, mountableProjects, mountSharingMap, assignConversationToSpace, createSpace } =
    useSilanSpacesState(environmentId);

  const [visibility, setVisibility] = useLocalStorage(
    SILAN_TOPIC_DETAILS_ITEMS_STORAGE_KEY,
    DEFAULT_SILAN_TOPIC_DETAILS_VISIBILITY,
    TopicDetailsVisibilitySchema,
  );
  const [contextMenuPoint, setContextMenuPoint] = useState<{ x: number; y: number } | null>(null);
  const [createGroupOpen, setCreateGroupOpen] = useState(false);
  const [createSpaceOpen, setCreateSpaceOpen] = useState(false);

  const topicSpace = conversationSpaceId
    ? (spaces.find((sp) => sp.id === conversationSpaceId) ?? null)
    : null;
  const candidateSpaces = spaces.filter(
    (sp) =>
      (sp.status === "active" || sp.status === "paused") && sp.id !== (conversationSpaceId ?? null),
  );
  const defaultMount = topicSpace?.mounts.find((m) => m.isDefault) ?? topicSpace?.mounts[0] ?? null;

  // Git branch & worktree status from active delegated work or Space default mount
  const workWithThread = works.find((work) => work.delegation?.threadId !== undefined) ?? null;
  const gitThreadRef = workWithThread?.delegation?.threadId
    ? scopeThreadRef(environmentId, workWithThread.delegation.threadId)
    : null;
  const worktreeCwd =
    workWithThread?.resource.kind === "projectWorktree" ? workWithThread.resource.directory : null;
  const gitCwd = worktreeCwd ?? defaultMount?.workspaceRoot ?? null;
  const gitStatusQuery = useEnvironmentQuery(
    gitCwd !== null
      ? vcsEnvironment.status({
          environmentId,
          input: { cwd: gitCwd },
        })
      : null,
  );
  const isGitRepo = gitStatusQuery.data?.isRepo === true;
  const branchName =
    gitStatusQuery.data?.refName ??
    (workWithThread?.resource.kind === "projectWorktree" ? workWithThread.resource.branch : null);
  const mountDisplayTitle = defaultMount
    ? (defaultMount.label ?? defaultMount.repoTitle ?? null)
    : null;

  // Understanding query & inline editor
  const understandingQuery = useEnvironmentQuery(
    understandingSupported ? silan.understandingAtom(environmentId, conversationId, null) : null,
  );
  const canMutateUnderstanding = useAtomValue(
    silan.mutateUnderstanding.permissionAtom(environmentId),
  );
  const canMutateMemory = useAtomValue(silan.mutateMemory.permissionAtom(environmentId));
  const mutateUnderstanding = useAtomCommand(silan.mutateUnderstanding, { reportFailure: false });
  const mutateMemory = useAtomCommand(silan.mutateMemory, { reportFailure: false });

  const activeUnderstandings = (understandingQuery.data?.entries ?? []).filter(
    (entry) =>
      !entry.blocked &&
      !entry.expired &&
      entry.understanding.status === "active" &&
      !entry.understanding.ruleKey,
  );
  const primaryUnderstanding = activeUnderstandings[0]?.understanding ?? null;

  const [editingUnderstanding, setEditingUnderstanding] = useState(false);
  const [understandingDraft, setUnderstandingDraft] = useState("");
  const [savingUnderstanding, setSavingUnderstanding] = useState(false);
  const [understandingError, setUnderstandingError] = useState<string | null>(null);
  const [gitActionsOpen, setGitActionsOpen] = useState(false);
  const gitChanges = resolveChangesTotals(gitStatusQuery.data);

  const latestActiveMessageId =
    messages.findLast((message) => message.lifecycle === "active")?.id ?? null;

  const handleSaveUnderstanding = async () => {
    const trimmed = understandingDraft.trim();
    if (!trimmed || savingUnderstanding || !latestActiveMessageId) return;
    setSavingUnderstanding(true);
    setUnderstandingError(null);
    const result = await mutateUnderstanding({
      environmentId,
      input: {
        conversationId,
        commandId: CommandId.make(randomUUID()),
        change: primaryUnderstanding
          ? {
              action: "revise",
              understandingId: primaryUnderstanding.id,
              expectedRevision: primaryUnderstanding.revision,
              text: trimmed,
              scope: primaryUnderstanding.scope,
              sourceMessageId: latestActiveMessageId,
              origin: "userStated",
            }
          : {
              action: "record",
              text: trimmed,
              scope: "conversation",
              sourceMessageId: latestActiveMessageId,
              origin: "userStated",
            },
      },
    });
    setSavingUnderstanding(false);
    if (result._tag === "Failure") {
      setUnderstandingError(gt("Could not update understanding."));
      return;
    }
    setEditingUnderstanding(false);
    understandingQuery.refresh();
  };

  // Memories & Notes used in this topic
  const runsMap = useAtomValue(silan.runs(environmentId)(conversationId) ?? emptyRuns);
  const runs = [...runsMap.values()];
  const runTextsJoined = useAtomValue(
    topicRunTextsAtomFamily(JSON.stringify([environmentId, conversationId])),
  );

  const [memoryPauseMap, setMemoryPauseMap] = useState<
    ReadonlyMap<
      SilanMemory["id"],
      { readonly paused: boolean; readonly pending: boolean; readonly revision: SilanRevision }
    >
  >(() => new Map());

  const combinedText = [...messages.map((msg) => msg.content), runTextsJoined].join("\n");
  const topicMemories = resolveSilanTopicMemories({
    runs,
    memories,
    conversationId,
    retainedPausedMemoryIds: new Set(memoryPauseMap.keys()),
  });

  const referencedNoteIds = new Set<SilanWorkObjectId>();
  if (pinnedNoteId) referencedNoteIds.add(pinnedNoteId);
  for (const msg of messages) {
    if (msg.clientMetadata?.noteReference?.objectId) {
      referencedNoteIds.add(msg.clientMetadata.noteReference.objectId);
    }
  }
  for (const run of runs) {
    for (const act of run.activity ?? []) {
      if (act.kind === "note") referencedNoteIds.add(act.objectId);
    }
    for (const use of run.memoryUses ?? []) {
      if (use.noteObjectId !== undefined) referencedNoteIds.add(use.noteObjectId);
    }
  }
  for (const page of notes) {
    const title = page.title.trim();
    if (title && (combinedText.includes(`《${title}》`) || combinedText.includes(`@${title}`))) {
      referencedNoteIds.add(page.id);
    }
  }
  const topicNotes = notes.filter((page) => referencedNoteIds.has(page.id)).slice(0, 4);

  // Usage & Context summary
  const botNameById = new Map(allBots.map((bot) => [bot.id, bot.name] as const));
  const usageSummary = summarizeSilanTopicUsage({
    runs,
    works,
    botNameById,
  });

  const handlePauseMemory = async (memory: SilanMemory) => {
    if (!canMutateMemory) return;
    const existing = memoryPauseMap.get(memory.id);
    if (existing?.pending) return;
    const isPaused = existing?.paused ?? memory.status === "paused";
    const action = isPaused ? "resume" : "pause";
    const expectedRevision = SilanRevision.make(Math.max(memory.revision, existing?.revision ?? 0));
    setMemoryPauseMap((prev) =>
      new Map(prev).set(memory.id, {
        paused: isPaused,
        pending: true,
        revision: expectedRevision,
      }),
    );
    const result = await mutateMemory({
      environmentId,
      input: {
        conversationId,
        commandId: CommandId.make(randomUUID()),
        change: {
          action,
          memoryId: memory.id,
          expectedRevision,
        },
      },
    });
    if (result._tag === "Success") {
      setMemoryPauseMap((prev) =>
        new Map(prev).set(memory.id, {
          paused: action === "pause",
          pending: false,
          revision: result.value.revision,
        }),
      );
      return;
    }
    setMemoryPauseMap((prev) =>
      new Map(prev).set(memory.id, {
        paused: isPaused,
        pending: false,
        revision: expectedRevision,
      }),
    );
  };

  const handleOpenGitChanges = () => {
    if (workWithThread) {
      onOpenWorkInPanel(workWithThread);
      return;
    }
    if (gitThreadRef) {
      useDiffPanelStore.getState().selectGitScope(gitThreadRef, "branch");
      useRightPanelStore.getState().open(hostRef, "diff");
    }
  };

  const rememberSelection = () => {
    rememberSilanRouteSelection({
      explicitEnvironmentId,
      resolvedEnvironmentId: environmentId,
      conversationId,
    });
  };

  const handleCardContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    if (
      event.target instanceof Element &&
      event.target.closest("input, textarea, [contenteditable='true']")
    ) {
      return;
    }
    event.preventDefault();
    setContextMenuPoint({ x: event.clientX, y: event.clientY });
  };

  const itemLabels: Record<SilanTopicDetailsItem, string> = {
    workspace: gt("Space & Git"),
    understanding: gt("Her understanding"),
    memoriesAndNotes: gt("Memories & notes"),
    bots: gt("Bots in this topic"),
    usage: gt("Context & usage"),
  };

  const handleSetTopicBotRunnerOverride = async (
    botId: SilanBotId,
    scope: SilanBotRunnerScope,
    nextRunner: SilanBotRunner | null,
  ) => {
    if (updatingBotRunnerId !== null) return;
    setUpdatingBotRunnerId(botId);
    setBotRunnerError(null);
    setBotRunnerUnavailableError(null);
    const result = await setBotRunnerOverride({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        scope,
        botId,
        runner: nextRunner,
      },
    });
    setUpdatingBotRunnerId(null);
    if (nextRunner !== null && isBotProviderUnavailableFailure(result)) {
      setBotRunnerUnavailableError(describeBotRunnerUnavailable(nextRunner, providerEntries, gt));
      return;
    }
    const err = extractBotCommandErrorMessage(result, gt);
    if (err !== null) {
      setBotRunnerError(err);
    }
  };

  const allBotsById = new Map(allBots.map((bot) => [bot.id, bot] as const));
  const topicOverrideSignature = (runnerOverrides ?? [])
    .filter(
      (item) =>
        (item.scope.kind === "conversation" && item.scope.conversationId === conversationId) ||
        (activeGroup !== null &&
          item.scope.kind === "group" &&
          item.scope.groupId === activeGroup.id),
    )
    .map((item) => `${item.botId}:${item.runner.instanceId}:${item.runner.model}`)
    .join(",");

  const contentKey = [
    conversationId,
    topicSpace?.id ?? "loose",
    branchName ?? "no-branch",
    editingUnderstanding ? "edit-u" : (primaryUnderstanding?.id ?? "no-u"),
    topicMemories.length,
    topicNotes.length,
    topicBots.length,
    usageSummary.totalRuns,
    topicOverrideSignature,
    Object.values(visibility).map(Number).join(""),
  ].join(":");

  const activeBotsForGroup = allBots.filter((bot) => bot.lifecycle === "active");

  return (
    <>
      <ThreadDetailsCard
        threadRef={hostRef}
        anchor={anchor}
        handle={handle}
        forcePopover={forcePopover}
        contentKey={contentKey}
        onContextMenu={handleCardContextMenu}
      >
        {() => (
          <div data-testid="silan-topic-details-card">
            {/* ① Space & Git (`ui-right-panel-nested`) */}
            {visibility.workspace ? (
              <ThreadDetailsSection
                headingId="silan-topic-space-heading"
                title={gt("Space")}
                separated={false}
                actions={
                  topicSpace ? (
                    editable ? (
                      <button
                        type="button"
                        onClick={() => void assignConversationToSpace(conversationId, null)}
                        className="cursor-pointer rounded-md px-1.5 py-0.5 text-2xs text-muted-foreground hover:bg-silan-row hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                      >
                        {gt("Remove from space")}
                      </button>
                    ) : null
                  ) : (
                    <span className="text-2xs text-muted-foreground">
                      {gt("In “Other topics”")}
                    </span>
                  )
                }
              >
                <div className="flex flex-col gap-0.5">
                  {topicSpace ? (
                    <div className="flex min-h-8 items-center gap-2 rounded-lg px-2.5 py-1 text-xs hover:bg-silan-row">
                      <button
                        type="button"
                        onClick={() => {
                          rememberSelection();
                          void navigate({
                            to: "/spaces/$spaceId",
                            params: { spaceId: topicSpace.id },
                            ...(explicitEnvironmentId
                              ? { search: { environmentId: explicitEnvironmentId } }
                              : {}),
                          });
                        }}
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset rounded-md"
                      >
                        <SilanSpaceSeal space={topicSpace} size="sm" />
                        <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                          {topicSpace.title}
                        </span>
                      </button>
                      {editable ? (
                        <Menu>
                          <MenuTrigger
                            render={
                              <button
                                type="button"
                                className="inline-flex h-5.5 shrink-0 cursor-pointer items-center gap-0.5 rounded-md bg-silan-mist px-2 text-2xs text-muted-foreground hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                              />
                            }
                          >
                            <span>{gt("Switch space")}</span>
                            <ChevronDownIcon aria-hidden="true" className="size-3" />
                          </MenuTrigger>
                          <MenuPopup align="end">
                            {candidateSpaces.map((sp) => (
                              <MenuItem
                                key={sp.id}
                                onClick={() =>
                                  void assignConversationToSpace(conversationId, sp.id)
                                }
                              >
                                <SilanSpaceSeal space={sp} size="xs" />
                                <span className="truncate">{sp.title}</span>
                              </MenuItem>
                            ))}
                            {candidateSpaces.length > 0 ? <MenuSeparator /> : null}
                            <MenuItem onClick={() => setCreateSpaceOpen(true)}>
                              <PlusIcon className="size-3.5 text-primary" />
                              <span>{gt("Create a space…")}</span>
                            </MenuItem>
                          </MenuPopup>
                        </Menu>
                      ) : null}
                    </div>
                  ) : (
                    <div className="flex min-h-8 items-center justify-between gap-2 rounded-lg px-2.5 py-1 text-xs hover:bg-silan-row">
                      <span className="min-w-0 truncate text-muted-foreground">
                        {gt("Not in any space")}
                      </span>
                      {editable ? (
                        candidateSpaces.length > 0 ? (
                          <Menu>
                            <MenuTrigger
                              render={
                                <button
                                  type="button"
                                  className="inline-flex h-5.5 shrink-0 cursor-pointer items-center gap-0.5 rounded-md bg-silan-accent-surface px-2 text-2xs font-medium text-primary outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                                />
                              }
                            >
                              <span>{gt("Move to space…")}</span>
                            </MenuTrigger>
                            <MenuPopup align="end">
                              {candidateSpaces.map((sp) => (
                                <MenuItem
                                  key={sp.id}
                                  onClick={() =>
                                    void assignConversationToSpace(conversationId, sp.id)
                                  }
                                >
                                  <SilanSpaceSeal space={sp} size="xs" />
                                  <span className="truncate">{sp.title}</span>
                                </MenuItem>
                              ))}
                              <MenuSeparator />
                              <MenuItem onClick={() => setCreateSpaceOpen(true)}>
                                <PlusIcon className="size-3.5 text-primary" />
                                <span>{gt("Create a space…")}</span>
                              </MenuItem>
                            </MenuPopup>
                          </Menu>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setCreateSpaceOpen(true)}
                            className="inline-flex h-5.5 shrink-0 cursor-pointer items-center gap-0.5 rounded-md bg-silan-accent-surface px-2 text-2xs font-medium text-primary outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                          >
                            <span>{gt("Move to space…")}</span>
                          </button>
                        )
                      ) : null}
                    </div>
                  )}

                  {mountDisplayTitle || branchName ? (
                    <button
                      type="button"
                      aria-expanded={gitCwd ? gitActionsOpen : undefined}
                      onClick={() => {
                        if (gitCwd) setGitActionsOpen((prev) => !prev);
                      }}
                      className="flex min-h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2.5 text-start text-xs text-muted-foreground hover:bg-silan-row hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                    >
                      <GitBranchIcon aria-hidden="true" className="size-3.5 shrink-0" />
                      <Tooltip>
                        <TooltipTrigger
                          render={<span data-silan-mono="" className="min-w-0 flex-1 truncate" />}
                        >
                          {mountDisplayTitle && branchName
                            ? `${mountDisplayTitle} · ${branchName}`
                            : (branchName ?? mountDisplayTitle)}
                        </TooltipTrigger>
                        <TooltipPopup side="top">
                          {mountDisplayTitle && branchName
                            ? `${mountDisplayTitle} · ${branchName}`
                            : (branchName ?? mountDisplayTitle)}
                        </TooltipPopup>
                      </Tooltip>
                      {gitChanges && (gitChanges.insertions > 0 || gitChanges.deletions > 0) ? (
                        <span
                          data-silan-mono=""
                          className="ms-auto inline-flex shrink-0 items-center gap-1 text-2xs tabular-nums"
                        >
                          <span className="text-silan-ok">{`+${gitChanges.insertions}`}</span>
                          <span className="text-silan-danger">{`-${gitChanges.deletions}`}</span>
                        </span>
                      ) : null}
                    </button>
                  ) : null}

                  {gitActionsOpen && gitCwd ? (
                    <div className="mt-0.5 flex flex-col gap-0.5">
                      <OpenInPicker
                        environmentId={environmentId}
                        keybindings={keybindings}
                        availableEditors={availableEditors}
                        openInCwd={gitCwd}
                        enableShortcut={false}
                        displayMode="panel"
                      />
                      {isGitRepo ? (
                        <GitActionsControl
                          gitCwd={gitCwd}
                          activeThreadRef={gitThreadRef}
                          showActions
                          showChanges
                          onOpenChanges={handleOpenGitChanges}
                        />
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </ThreadDetailsSection>
            ) : null}

            {/* ② Her understanding (single unboxed paragraph + pencil inline edit) */}
            {visibility.understanding && understandingSupported ? (
              <ThreadDetailsSection
                headingId="silan-topic-understanding-heading"
                title={gt("Her understanding")}
                actions={
                  <div className="flex items-center gap-0.5">
                    {activeUnderstandings.length > 1 ? (
                      <button
                        type="button"
                        onClick={() => setSilanActivePanel("understanding")}
                        className="cursor-pointer rounded-md px-1.5 py-0.5 text-2xs text-muted-foreground hover:bg-silan-row hover:text-foreground"
                      >
                        {gt("All")}
                      </button>
                    ) : null}
                    {editable &&
                    canMutateUnderstanding &&
                    latestActiveMessageId &&
                    !editingUnderstanding ? (
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <Button
                              size="icon-xs"
                              variant="ghost"
                              aria-label={gt("Edit understanding")}
                              onClick={() => {
                                setUnderstandingDraft(primaryUnderstanding?.text ?? "");
                                setUnderstandingError(null);
                                setEditingUnderstanding(true);
                              }}
                            >
                              <PencilIcon className="size-3" />
                            </Button>
                          }
                        />
                        <TooltipPopup side="left">{gt("Edit understanding")}</TooltipPopup>
                      </Tooltip>
                    ) : null}
                  </div>
                }
              >
                {editingUnderstanding ? (
                  <div className="flex flex-col gap-2 px-2.5 py-1">
                    <Textarea
                      rows={3}
                      autoFocus
                      maxLength={400}
                      value={understandingDraft}
                      aria-label={gt("Her understanding")}
                      onChange={(event) => setUnderstandingDraft(event.target.value)}
                    />
                    {understandingError ? (
                      <p role="alert" className="text-2xs text-destructive">
                        {understandingError}
                      </p>
                    ) : null}
                    <div className="flex items-center justify-end gap-1.5">
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={savingUnderstanding}
                        onClick={() => setEditingUnderstanding(false)}
                      >
                        {gt("Cancel")}
                      </Button>
                      <Button
                        size="xs"
                        variant="default"
                        disabled={savingUnderstanding || understandingDraft.trim().length === 0}
                        onClick={() => void handleSaveUnderstanding()}
                      >
                        {gt("Save")}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <p className="px-2.5 py-0.5 text-xs leading-5 text-foreground/90 wrap-anywhere">
                    {primaryUnderstanding ? (
                      primaryUnderstanding.text
                    ) : (
                      <span className="text-muted-foreground">
                        <T>No topic understanding recorded yet.</T>
                      </span>
                    )}
                  </p>
                )}
              </ThreadDetailsSection>
            ) : null}

            {/* ③ Memories & notes used */}
            {visibility.memoriesAndNotes && (topicMemories.length > 0 || topicNotes.length > 0) ? (
              <ThreadDetailsSection
                headingId="silan-topic-memories-notes-heading"
                title={gt("Memories & notes")}
              >
                <div className="flex flex-col gap-0.5">
                  {topicMemories.map((item) => {
                    const memory = item.memory;
                    const dateLabel = item.createdAt
                      ? formatShortSilanMonthDay(item.createdAt)
                      : "";
                    const shortLabel = shortenSilanMemoryLabel(item.text);
                    return (
                      <div
                        key={item.id}
                        className="group/mem-row flex min-h-8 items-center gap-2 rounded-lg px-2.5 text-xs hover:bg-silan-row"
                      >
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <button
                                type="button"
                                onClick={() =>
                                  void navigate({
                                    to: "/her",
                                    search: {
                                      ...silanEnvironmentSearch(explicitEnvironmentId),
                                      focus: `memory:${item.id}`,
                                    },
                                  })
                                }
                                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-start outline-none"
                              />
                            }
                          >
                            <BookOpenIcon
                              aria-hidden="true"
                              className="size-3.5 shrink-0 text-muted-foreground"
                            />
                            <span className="min-w-0 truncate text-foreground">{shortLabel}</span>
                          </TooltipTrigger>
                          <TooltipPopup side="top" className="max-w-64">
                            <SilanPaperQuote tone="ochre" className="text-xs leading-5">
                              {item.text}
                            </SilanPaperQuote>
                          </TooltipPopup>
                        </Tooltip>
                        {(() => {
                          const pauseState = memory ? memoryPauseMap.get(memory.id) : undefined;
                          const isPaused =
                            pauseState?.paused ?? (memory ? memory.status === "paused" : false);
                          const isPending = pauseState?.pending ?? false;
                          const keepActionVisible = isPaused || isPending;
                          const canPauseRow = canMutateMemory && memory !== undefined;
                          return (
                            <>
                              {!keepActionVisible && dateLabel ? (
                                <span
                                  data-silan-mono=""
                                  className={
                                    canPauseRow
                                      ? "shrink-0 text-2xs text-muted-foreground group-hover/mem-row:hidden group-focus-within/mem-row:hidden"
                                      : "shrink-0 text-2xs text-muted-foreground"
                                  }
                                >
                                  {dateLabel}
                                </span>
                              ) : null}
                              {canPauseRow ? (
                                <span
                                  className={
                                    keepActionVisible
                                      ? "inline-flex shrink-0 items-center gap-2 text-2xs text-muted-foreground"
                                      : "hidden shrink-0 items-center gap-2 text-2xs text-muted-foreground group-hover/mem-row:inline-flex group-focus-within/mem-row:inline-flex"
                                  }
                                >
                                  {isPaused ? <span>{gt("Paused")}</span> : null}
                                  <InlineButton
                                    tone="default"
                                    disabled={isPending}
                                    onClick={() => void handlePauseMemory(memory)}
                                  >
                                    {isPending
                                      ? isPaused
                                        ? gt("Resuming…")
                                        : gt("Pausing…")
                                      : isPaused
                                        ? gt("Resume")
                                        : gt("Pause this memory")}
                                  </InlineButton>
                                </span>
                              ) : null}
                            </>
                          );
                        })()}
                      </div>
                    );
                  })}

                  {topicNotes.map((note) => {
                    const noteTitle = note.title.trim() || gt("Untitled note");
                    return (
                      <div
                        key={note.id}
                        className="flex min-h-8 items-center gap-2 rounded-lg px-2.5 text-xs hover:bg-silan-row"
                      >
                        <button
                          type="button"
                          onClick={() => onOpenNoteInPanel(note.id, noteTitle)}
                          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-start outline-none"
                        >
                          <FileTextIcon
                            aria-hidden="true"
                            className="size-3.5 shrink-0 text-muted-foreground"
                          />
                          <span className="min-w-0 truncate text-foreground">{noteTitle}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenNoteInPanel(note.id, noteTitle)}
                          className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded-full bg-silan-accent-surface px-2 py-0.5 text-2xs font-medium text-primary"
                        >
                          <span>{gt("Panel")}</span>
                          <ArrowUpRightIcon aria-hidden="true" className="size-2.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </ThreadDetailsSection>
            ) : null}

            {/* ④ Participating Bots & Group link */}
            {visibility.bots ? (
              <ThreadDetailsSection
                headingId="silan-topic-bots-heading"
                title={gt("Bots in this topic")}
                actions={
                  activeBotsForGroup.length > 0 ? (
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            aria-label={gt("Start a Group")}
                            onClick={() => setCreateGroupOpen(true)}
                          >
                            <PlusIcon className="size-3.5" />
                          </Button>
                        }
                      />
                      <TooltipPopup side="left">{gt("Start a Group")}</TooltipPopup>
                    </Tooltip>
                  ) : null
                }
              >
                <div className="flex flex-col gap-0.5">
                  {activeGroup ? (
                    <ThreadDetailsControl
                      render={
                        <Link
                          to="/groups/$groupId"
                          params={{ groupId: activeGroup.id }}
                          search={{ environmentId }}
                          onClick={rememberSelection}
                        />
                      }
                    >
                      <UsersIcon className="size-3.5 text-primary" />
                      <span className="min-w-0 flex-1 truncate text-xs font-medium">
                        {activeGroup.title}
                      </span>
                      <ArrowUpRightIcon className="size-3 text-muted-foreground" />
                    </ThreadDetailsControl>
                  ) : null}

                  {topicBots.length > 0 ? (
                    topicBots.map((bot) => {
                      const botEntry = allBotsById.get(bot.botId);
                      const effective = botEntry
                        ? resolveEffectiveBotRunner({
                            bot: botEntry,
                            runnerOverrides,
                            groupId: activeGroup?.id ?? null,
                            conversationId,
                          })
                        : null;
                      const writeScope: SilanBotRunnerScope = activeGroup
                        ? { kind: "group", groupId: activeGroup.id }
                        : { kind: "conversation", conversationId };

                      return (
                        <div
                          key={bot.botId}
                          data-testid={`topic-bot-row-${bot.botId}`}
                          className="flex flex-col gap-0.5 rounded-lg px-2.5 py-1.5 text-xs hover:bg-silan-row"
                        >
                          <Link
                            to="/bots/$botId"
                            params={{ botId: bot.botId }}
                            search={{ environmentId }}
                            onClick={rememberSelection}
                            className="flex min-w-0 items-center gap-2 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                          >
                            <SilanCompanionAvatar
                              avatar={bot.avatar}
                              state={bot.state}
                              diameterPx={18}
                            />
                            <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                              {bot.name}
                            </span>
                            <span className="max-w-24 shrink-0 truncate text-2xs text-muted-foreground">
                              {bot.headline}
                            </span>
                          </Link>

                          {botEntry && effective ? (
                            <div className="ps-6.5">
                              <BotRunnerOverrideControl
                                bot={botEntry}
                                effectiveRunner={effective.runner}
                                isOverride={effective.isOverride}
                                entries={providerEntries}
                                disabled={updatingBotRunnerId !== null}
                                scopeLabel={
                                  activeGroup ? gt("Use for this Group") : gt("Use for this topic")
                                }
                                onSelectRunner={(nextRunner) =>
                                  void handleSetTopicBotRunnerOverride(
                                    botEntry.id,
                                    writeScope,
                                    nextRunner,
                                  )
                                }
                                onResetDefault={() =>
                                  void handleSetTopicBotRunnerOverride(
                                    botEntry.id,
                                    effective.overrideScope ?? writeScope,
                                    null,
                                  )
                                }
                              />
                            </div>
                          ) : null}
                        </div>
                      );
                    })
                  ) : !activeGroup ? (
                    <p className="px-2.5 py-0.5 text-xs text-muted-foreground">
                      <T>Just Silan right now.</T>
                    </p>
                  ) : null}
                  {botRunnerUnavailableError ? (
                    <BotProviderUnavailableAlert
                      notice={botRunnerUnavailableError}
                      className="px-2.5 pt-1"
                    />
                  ) : botRunnerError ? (
                    <p role="alert" className="px-2.5 pt-1 text-xs text-destructive">
                      {botRunnerError}
                    </p>
                  ) : null}
                </div>
              </ThreadDetailsSection>
            ) : null}

            {/* ⑤ Context window & Topic spend/usage */}
            {visibility.usage ? (
              <>
                {usageSummary.contextWindow ? (
                  <ThreadDetailsContext usage={usageSummary.contextWindow} />
                ) : null}
                {usageSummary.totalRuns > 0 ? (
                  <ThreadDetailsSection
                    headingId="silan-topic-usage-heading"
                    title={gt("Usage")}
                    showHeading={false}
                  >
                    <div className="flex flex-col gap-0.5">
                      {usageSummary.actors.map((actor) => (
                        <Link
                          key={actor.actorId}
                          to="/settings/usage"
                          onClick={rememberSelection}
                          className="flex h-6 items-center justify-between gap-2 rounded-lg px-2.5 text-xs hover:bg-silan-row outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                        >
                          <span className="flex min-w-0 items-baseline gap-1.5 truncate text-muted-foreground">
                            <span className="truncate">{actor.label}</span>
                            {actor.costUsd !== null ? (
                              <span
                                data-silan-mono=""
                                className="shrink-0 text-2xs text-muted-foreground/75"
                              >
                                {formatSilanCompactTokens(actor.totalTokens)}
                              </span>
                            ) : null}
                          </span>
                          <span data-silan-mono="" className="shrink-0 text-foreground/85">
                            {actor.costUsd !== null
                              ? formatSilanCostUsd(actor.costUsd)
                              : `${formatSilanCompactTokens(actor.totalTokens)} tok`}
                          </span>
                        </Link>
                      ))}
                      <Link
                        to="/settings/usage"
                        onClick={rememberSelection}
                        className="mt-0.5 flex h-6 items-center justify-between gap-2 border-t border-border/60 px-2.5 pt-1 text-xs font-medium hover:bg-silan-row outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      >
                        <span className="flex min-w-0 items-baseline gap-1.5 truncate text-muted-foreground">
                          <span className="truncate">{gt("Topic total")}</span>
                          {usageSummary.cacheHitRate !== null ? (
                            <span className="shrink-0 text-2xs font-normal text-muted-foreground/80">
                              {gt("· Cache {rate}", {
                                rate: formatSilanCacheHitRate(usageSummary.cacheHitRate),
                              })}
                            </span>
                          ) : null}
                        </span>
                        <span data-silan-mono="" className="shrink-0 text-foreground">
                          {usageSummary.totalCostUsd !== null
                            ? formatSilanCostUsd(usageSummary.totalCostUsd)
                            : `${formatSilanCompactTokens(usageSummary.totalTokens)} tok`}
                        </span>
                      </Link>
                      {usageSummary.unpricedRunCount > 0 ? (
                        <p className="px-2.5 pt-0.5 text-2xs text-muted-foreground">
                          <T>Unreported costs show token usage only.</T>
                        </p>
                      ) : null}
                      <Link
                        to="/settings/usage"
                        onClick={rememberSelection}
                        className="mt-0.5 flex h-6 items-center justify-between gap-2 rounded-lg px-2.5 text-2xs text-primary hover:bg-silan-row outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      >
                        <span>
                          <T>View all usage</T>
                        </span>
                        <ArrowUpRightIcon className="size-3 shrink-0" aria-hidden />
                      </Link>
                    </div>
                  </ThreadDetailsSection>
                ) : null}
              </>
            ) : null}
          </div>
        )}
      </ThreadDetailsCard>

      {/* Right-click section visibility menu */}
      <Menu
        open={contextMenuPoint !== null}
        onOpenChange={(open) => {
          if (!open) setContextMenuPoint(null);
        }}
      >
        <MenuPopup
          align="start"
          side="bottom"
          sideOffset={2}
          anchor={
            contextMenuPoint === null
              ? undefined
              : {
                  getBoundingClientRect: () =>
                    new DOMRect(contextMenuPoint.x, contextMenuPoint.y, 0, 0),
                }
          }
        >
          <MenuGroup>
            <MenuGroupLabel>{gt("Show in This topic")}</MenuGroupLabel>
            {(Object.keys(itemLabels) as SilanTopicDetailsItem[]).map((item) => {
              const checked = visibility[item];
              const isOnlyVisible =
                checked && Object.values(visibility).filter(Boolean).length === 1;
              return (
                <MenuCheckboxItem
                  key={item}
                  checked={checked}
                  closeOnClick={false}
                  disabled={isOnlyVisible}
                  onCheckedChange={() =>
                    setVisibility((curr) => toggleSilanTopicDetailsItem(curr, item))
                  }
                >
                  {itemLabels[item]}
                </MenuCheckboxItem>
              );
            })}
          </MenuGroup>
        </MenuPopup>
      </Menu>

      {createGroupOpen ? (
        <CreateGroupDialog
          open={createGroupOpen}
          onOpenChange={setCreateGroupOpen}
          environmentId={environmentId}
          bots={activeBotsForGroup}
          initialSpaceId={topicSpace?.id ?? null}
          initialProjectId={defaultMount?.projectId ?? null}
        />
      ) : null}

      {createSpaceOpen ? (
        <SilanCreateSpaceDialog
          open={createSpaceOpen}
          onOpenChange={setCreateSpaceOpen}
          initialTitle={conversationTitle ?? ""}
          mountableProjects={mountableProjects}
          mountSharingMap={mountSharingMap}
          onSubmit={(values) =>
            createSpace({
              title: values.title,
              goal: values.goal,
              conversationIds: [conversationId],
              mountProjectIds: values.mountProjectIds,
              localMounts: values.localMounts,
            })
          }
        />
      ) : null}
    </>
  );
}
