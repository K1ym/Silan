import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { SilanCompanionAvatarInput } from "@t3tools/client-runtime/state/silan";
import {
  CommandId,
  type EnvironmentId,
  type ProjectId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import type { SilanBotGroup, SilanBotId, SilanBotRosterEntry } from "@t3tools/contracts/silan/bots";
import type {
  SilanConversationId,
  SilanConversationMessage,
  SilanMemory,
  SilanMessageId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import type { SilanRunSummary } from "@t3tools/contracts/silan/protocol";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import { Link } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import {
  ArrowUpRightIcon,
  BookOpenIcon,
  CheckIcon,
  FileTextIcon,
  FolderClosedIcon,
  GitBranchIcon,
  PencilIcon,
  PlusIcon,
  UsersIcon,
} from "lucide-react";
import { useState, type MouseEvent, type RefObject } from "react";

import { useDiffPanelStore } from "../../diffPanelStore";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { cn, randomUUID } from "../../lib/utils";
import { useRightPanelStore } from "../../rightPanelStore";
import { CreateGroupDialog } from "../../silan/bots/SilanGroupPage";
import {
  formatSilanCompactTokens,
  formatSilanCostUsd,
} from "../../silan/settings/silanUsage.logic";
import {
  rememberSilanRouteSelection,
  setSilanActivePanel,
} from "../../silan/shell/silanShellState";
import { SilanCompanionAvatar } from "../../silan/silanAvatars";
import { useEnvironment } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { primaryServerKeybindingsAtom, serverEnvironment } from "../../state/server";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { vcsEnvironment } from "../../state/vcs";
import { OpenInPicker } from "../chat/OpenInPicker";
import { ThreadDetailsCard } from "../chat/ThreadDetailsCard";
import { ThreadDetailsControl } from "../chat/ThreadDetailsControl";
import { ThreadDetailsSection } from "../chat/ThreadDetailsSection";
import { ThreadDetailsContext } from "../chat/ThreadDetailsUsage";
import GitActionsControl from "../GitActionsControl";
import { Button } from "../ui/button";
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
  summarizeSilanTopicUsage,
  toggleSilanTopicDetailsItem,
  type SilanTopicDetailsItem,
} from "./SilanRightPanel.logic";
import type { WorkAvatarState } from "./WorkApproval.logic";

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
  environmentId,
  explicitEnvironmentId,
  conversationId,
  editable,
  messages,
  works,
  notes,
  memories,
  pinnedNoteId,
  topicBots,
  allBots,
  activeGroup,
  projects,
  selectedProject,
  onSelectProject,
  understandingSupported,
  onOpenNoteInPanel,
  onOpenWorkInPanel,
}: {
  readonly hostRef: ScopedThreadRef;
  readonly anchor: RefObject<Element | null>;
  readonly handle: ReturnType<typeof PopoverCreateHandle>;
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly conversationId: SilanConversationId;
  readonly editable: boolean;
  readonly messages: ReadonlyArray<SilanConversationMessage>;
  readonly works: ReadonlyArray<SilanWork>;
  readonly notes: ReadonlyArray<SilanNotePage>;
  readonly memories: ReadonlyArray<SilanMemory>;
  readonly pinnedNoteId: SilanWorkObjectId | null;
  readonly topicBots: ReadonlyArray<TopicBotSummary>;
  readonly allBots: ReadonlyArray<SilanBotRosterEntry>;
  readonly activeGroup: SilanBotGroup | null;
  readonly projects: ReadonlyArray<{
    readonly id: ProjectId;
    readonly title: string;
    readonly workspaceRoot: string;
  }>;
  readonly selectedProject: {
    readonly id: ProjectId;
    readonly title: string;
    readonly workspaceRoot: string;
  } | null;
  readonly onSelectProject: (projectId: ProjectId | null) => void;
  readonly understandingSupported: boolean;
  readonly onOpenNoteInPanel: (pageId: SilanWorkObjectId, title?: string) => void;
  readonly onOpenWorkInPanel: (work: SilanWork) => void;
}) {
  const gt = useGT();
  const environment = useEnvironment(environmentId);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const availableEditors = serverConfig?.availableEditors ?? [];

  const [visibility, setVisibility] = useLocalStorage(
    SILAN_TOPIC_DETAILS_ITEMS_STORAGE_KEY,
    DEFAULT_SILAN_TOPIC_DETAILS_VISIBILITY,
    TopicDetailsVisibilitySchema,
  );
  const [contextMenuPoint, setContextMenuPoint] = useState<{ x: number; y: number } | null>(null);
  const [createGroupOpen, setCreateGroupOpen] = useState(false);

  // Workspace & Git status
  const workWithThread = works.find((work) => work.delegation?.threadId !== undefined) ?? null;
  const gitThreadRef = workWithThread?.delegation?.threadId
    ? scopeThreadRef(environmentId, workWithThread.delegation.threadId)
    : null;
  const worktreeCwd =
    workWithThread?.resource.kind === "projectWorktree" ? workWithThread.resource.directory : null;
  const gitCwd = worktreeCwd ?? selectedProject?.workspaceRoot ?? null;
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

  const combinedText = [...messages.map((msg) => msg.content), runTextsJoined].join("\n");
  const topicMemories = memories
    .filter((memory) => {
      if (memory.status !== "active") return false;
      if (memory.conversationId === conversationId) return true;
      const dateLabel = formatShortSilanMonthDay(memory.createdAt);
      const shortLabel = shortenSilanMemoryLabel(memory.text, dateLabel);
      return (
        combinedText.includes(memory.text) ||
        combinedText.includes(`@${memory.text}`) ||
        combinedText.includes(shortLabel)
      );
    })
    .slice(0, 4);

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
    await mutateMemory({
      environmentId,
      input: {
        conversationId,
        commandId: CommandId.make(randomUUID()),
        change: {
          action: "pause",
          memoryId: memory.id,
          expectedRevision: memory.revision,
        },
      },
    });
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
    workspace: gt("Workspace & Git"),
    understanding: gt("Her understanding"),
    memoriesAndNotes: gt("Memories & notes"),
    bots: gt("Bots in this topic"),
    usage: gt("Context & usage"),
  };

  const contentKey = [
    conversationId,
    selectedProject?.id ?? "no-proj",
    branchName ?? "no-branch",
    editingUnderstanding ? "edit-u" : (primaryUnderstanding?.id ?? "no-u"),
    topicMemories.length,
    topicNotes.length,
    topicBots.length,
    usageSummary.totalRuns,
    Object.values(visibility).map(Number).join(""),
  ].join(":");

  const machineOnline = environment?.connection.phase === "connected";
  const machineLabel = environment?.label ?? gt("This machine");
  const activeBotsForGroup = allBots.filter((bot) => bot.lifecycle === "active");

  return (
    <>
      <ThreadDetailsCard
        threadRef={hostRef}
        anchor={anchor}
        handle={handle}
        contentKey={contentKey}
        onContextMenu={handleCardContextMenu}
      >
        {() => (
          <div data-testid="silan-topic-details-card">
            {/* ① Workspace & Git */}
            {visibility.workspace ? (
              <ThreadDetailsSection
                headingId="silan-topic-workspace-heading"
                title={gt("Workspace")}
                showHeading={false}
                separated={false}
              >
                <div className="flex flex-col gap-0.5">
                  <div className="flex h-8 items-center justify-between gap-2 px-2.5 text-xs">
                    <span className="inline-flex min-w-0 items-center gap-2 text-muted-foreground">
                      <span
                        aria-hidden="true"
                        className={cn(
                          "size-2 shrink-0 rounded-full",
                          machineOnline ? "bg-silan-ok" : "bg-muted-foreground/50",
                        )}
                      />
                      <span className="truncate">{machineLabel}</span>
                    </span>
                    <Menu>
                      <MenuTrigger
                        render={
                          <button
                            type="button"
                            className="inline-flex max-w-36 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-foreground hover:bg-silan-row focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring outline-none"
                          />
                        }
                      >
                        <FolderClosedIcon className="size-3 shrink-0 text-muted-foreground" />
                        <span className="truncate">
                          {selectedProject?.title ?? gt("No project")}
                        </span>
                      </MenuTrigger>
                      <MenuPopup align="end">
                        <MenuItem onClick={() => onSelectProject(null)}>
                          <span className="flex-1">{gt("No bound project")}</span>
                          {selectedProject === null ? <CheckIcon className="size-3.5" /> : null}
                        </MenuItem>
                        {projects.map((project) => (
                          <MenuItem key={project.id} onClick={() => onSelectProject(project.id)}>
                            <span className="truncate">{project.title}</span>
                            {selectedProject?.id === project.id ? (
                              <CheckIcon className="ms-auto size-3.5" />
                            ) : null}
                          </MenuItem>
                        ))}
                      </MenuPopup>
                    </Menu>
                  </div>

                  {gitCwd ? (
                    <OpenInPicker
                      environmentId={environmentId}
                      keybindings={keybindings}
                      availableEditors={availableEditors}
                      openInCwd={gitCwd}
                      enableShortcut={false}
                      displayMode="panel"
                    />
                  ) : null}

                  {branchName ? (
                    <div className="flex h-8 items-center gap-2 px-2.5 text-xs text-foreground">
                      <GitBranchIcon
                        aria-hidden="true"
                        className="size-3.5 shrink-0 text-muted-foreground"
                      />
                      <Tooltip>
                        <TooltipTrigger
                          render={<span data-silan-mono="" className="min-w-0 truncate" />}
                        >
                          {branchName}
                        </TooltipTrigger>
                        <TooltipPopup side="top">{branchName}</TooltipPopup>
                      </Tooltip>
                    </div>
                  ) : null}

                  {gitCwd && isGitRepo ? (
                    <GitActionsControl
                      gitCwd={gitCwd}
                      activeThreadRef={gitThreadRef}
                      showActions
                      showChanges
                      onOpenChanges={handleOpenGitChanges}
                    />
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
                  {topicMemories.map((memory) => {
                    const dateLabel = formatShortSilanMonthDay(memory.createdAt);
                    const shortLabel = shortenSilanMemoryLabel(memory.text);
                    return (
                      <div
                        key={memory.id}
                        className="group/mem-row flex min-h-8 items-center gap-2 rounded-lg px-2.5 text-xs hover:bg-silan-row"
                      >
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <button
                                type="button"
                                onClick={() => setSilanActivePanel("memory")}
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
                              {memory.text}
                            </SilanPaperQuote>
                          </TooltipPopup>
                        </Tooltip>
                        <span
                          data-silan-mono=""
                          className="shrink-0 text-2xs text-muted-foreground group-hover/mem-row:hidden group-focus-within/mem-row:hidden"
                        >
                          {dateLabel}
                        </span>
                        {canMutateMemory ? (
                          <button
                            type="button"
                            onClick={() => void handlePauseMemory(memory)}
                            className="hidden shrink-0 cursor-pointer rounded-full bg-silan-mist px-2 py-0.5 text-2xs text-muted-foreground hover:text-foreground group-hover/mem-row:inline-flex group-focus-within/mem-row:inline-flex"
                          >
                            {gt("Skip this time")}
                          </button>
                        ) : null}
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
                          className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded-full bg-silan-mist px-2 py-0.5 text-2xs text-muted-foreground hover:text-foreground"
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
                    topicBots.map((bot) => (
                      <ThreadDetailsControl
                        key={bot.botId}
                        render={
                          <Link
                            to="/bots/$botId"
                            params={{ botId: bot.botId }}
                            search={{ environmentId }}
                            onClick={rememberSelection}
                          />
                        }
                      >
                        <SilanCompanionAvatar
                          avatar={bot.avatar}
                          state={bot.state}
                          diameterPx={18}
                        />
                        <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
                          {bot.name}
                        </span>
                        <span className="max-w-24 shrink-0 truncate text-2xs text-muted-foreground">
                          {bot.headline}
                        </span>
                      </ThreadDetailsControl>
                    ))
                  ) : !activeGroup ? (
                    <p className="px-2.5 py-0.5 text-xs text-muted-foreground">
                      <T>Just Silan right now.</T>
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
                    title={gt("Topic usage")}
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
                          <span className="min-w-0 truncate text-muted-foreground">
                            {actor.label}
                          </span>
                          <span data-silan-mono="" className="shrink-0 text-foreground/85">
                            {actor.costUsd !== null
                              ? formatSilanCostUsd(actor.costUsd)
                              : `${formatSilanCompactTokens(actor.totalTokens)} tok`}
                          </span>
                        </Link>
                      ))}
                      {usageSummary.actors.length > 1 ? (
                        <Link
                          to="/settings/usage"
                          onClick={rememberSelection}
                          className="flex h-6 items-center justify-between gap-2 rounded-lg px-2.5 text-xs font-medium hover:bg-silan-row outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                        >
                          <span className="text-muted-foreground">{gt("Topic total")}</span>
                          <span data-silan-mono="" className="text-foreground">
                            {usageSummary.totalCostUsd !== null
                              ? formatSilanCostUsd(usageSummary.totalCostUsd)
                              : `${formatSilanCompactTokens(usageSummary.totalTokens)} tok`}
                          </span>
                        </Link>
                      ) : null}
                    </div>
                  </ThreadDetailsSection>
                ) : null}
              </>
            ) : null}
          </div>
        )}
      </ThreadDetailsCard>

      {/* Right-click visibility customization menu */}
      <Menu
        open={contextMenuPoint !== null}
        onOpenChange={(open) => {
          if (!open) setContextMenuPoint(null);
        }}
      >
        <MenuPopup
          align="start"
          side="bottom"
          sideOffset={4}
          anchor={
            contextMenuPoint
              ? {
                  getBoundingClientRect: () =>
                    DOMRect.fromRect({
                      x: contextMenuPoint.x,
                      y: contextMenuPoint.y,
                      width: 0,
                      height: 0,
                    }),
                }
              : undefined
          }
        >
          <MenuGroup>
            <MenuGroupLabel>{gt("Visible sections")}</MenuGroupLabel>
            <MenuSeparator />
            {(Object.keys(itemLabels) as SilanTopicDetailsItem[]).map((item) => (
              <MenuCheckboxItem
                key={item}
                checked={visibility[item]}
                onCheckedChange={() =>
                  setVisibility((prev) => toggleSilanTopicDetailsItem(prev, item))
                }
              >
                {itemLabels[item]}
              </MenuCheckboxItem>
            ))}
          </MenuGroup>
        </MenuPopup>
      </Menu>

      <CreateGroupDialog
        open={createGroupOpen}
        onOpenChange={setCreateGroupOpen}
        environmentId={environmentId}
        bots={activeBotsForGroup}
        initialProjectId={selectedProject?.id ?? null}
        {...(topicBots[0] ? { initialMemberBotId: topicBots[0].botId } : {})}
      />
    </>
  );
}
