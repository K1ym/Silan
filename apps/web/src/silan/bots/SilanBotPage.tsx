import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { CommandId, type EnvironmentId, type ProjectId, type ThreadId } from "@t3tools/contracts";
import type {
  SilanBotAssignAuthority,
  SilanBotHold,
  SilanBotMembershipPatch,
  SilanBotProjectRole,
  SilanBotRosterEntry,
  SilanBotRunner,
  SilanBotSpaceMembershipPatch,
  SilanBotThreadAssignment,
} from "@t3tools/contracts/silan/bots";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import {
  SilanNoteBlockId,
  type SilanNoteBlock,
  type SilanNoteBlockData,
} from "@t3tools/contracts/silan/notes";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import { BLOCK_ORDER_STEP, createBlock } from "@t3tools/notes/core/block-tree";
import { Link, useNavigate } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import {
  ArrowUpRightIcon,
  CheckIcon,
  EllipsisIcon,
  GitBranchIcon,
  NotebookPenIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  SquareIcon,
  Trash2Icon,
  UsersIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import ChatMarkdown from "../../components/ChatMarkdown";
import { SilanComposerBox } from "../../components/silan/SilanComposerBox";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { Empty, EmptyHeader, EmptyTitle } from "../../components/ui/empty";
import { Input } from "../../components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../components/ui/menu";
import { ScrollArea } from "../../components/ui/scroll-area";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { SidebarInset, useSidebarInsetBackground } from "../../components/ui/sidebar";
import { Textarea } from "../../components/ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { isElectron } from "../../env";
import { cn, newMessageId, randomUUID } from "../../lib/utils";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { useProjects, useThreadShells, useThreadVisibleTurnItems } from "../../state/entities";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { silan } from "../../state/silan";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { silanEnvironmentSelectionAtom } from "../shell/silanShellState";
import { SilanSpaceSeal } from "../spaces/SilanSpaceSeal";
import { useSilanSpaces } from "../spaces/silanSpacesQuery";
import {
  CreateBotDialog,
  KeepTemporaryBotDialog,
  formatBotActivityShort,
  formatBotRoleLabel,
  formatBotShortRoleBadge,
  formatBotSourceBadge,
} from "./BotFlows";
import {
  extractBotCommandErrorMessage,
  isBotProviderUnavailableFailure,
  silanBots,
  useBotSkillNote,
  useSilanBotWorkspace,
} from "./botOperations";
import {
  buildBotInstructionsUpdateChange,
  buildSkillNoteBlockDeleteMutation,
  buildSkillNoteBlockEditMutation,
  clearBotDetailDialogSearch,
  deriveBotAvatarRingState,
  extractSkillNoteBlockPlainText,
  isTemporaryBotSpaceLocked,
  resolveBotDetailDialogState,
  resolveBotDirectDispatchReadiness,
  resolveBotJoinedSpaces,
  resolveBotLaunchTarget,
  shouldSubmitBotSkillNoteKeyDown,
  stripBotGuidancePrefix,
  type BotDetailDialog,
  type BotDetailSearch,
  type BotDetailTab,
  type ResolvedBotJoinedSpace,
} from "./botState.logic";
import {
  BotProviderUnavailableAlert,
  BotRunnerSelect,
  describeBotRunnerUnavailable,
  formatBotRunnerLabel,
  SilanBotAvatar,
  type BotRunnerUnavailableNotice,
} from "./SilanBotAvatar";
import { BotDecisionCard } from "./BotDecisionCard";
import { CreateGroupDialog } from "./SilanGroupPage";
import { openSilanNote } from "../shell/silanNavigation";
import { silanEnvironmentSearch, silanHomeSearch } from "../shell/silanSearch";

const emptyProvidersAtom = Atom.make<ReadonlyArray<never>>([]);
const NEW_THREAD_SENTINEL = "__new_bot_thread__";

function isThreadRunning(status: string): boolean {
  return (
    status === "preparing" || status === "queued" || status === "starting" || status === "running"
  );
}

function formatHoldHeadline(
  hold: SilanBotHold,
  maxFailures: number,
  gt: (text: string, vars?: Record<string, unknown>) => string,
): string {
  switch (hold.reason) {
    case "manual":
      return gt("You paused delegation");
    case "consecutiveFailures":
      return gt("Auto-paused after {count} consecutive failures", { count: maxFailures });
    case "budgetExceeded":
      return gt("Auto-paused at daily spending limit");
    case "boundaryViolation":
      return gt("Stopped at a permission boundary: waiting for your review");
  }
}

function formatSpaceBoundarySubtitle(
  space: ResolvedBotJoinedSpace,
  gt: (text: string, vars?: Record<string, unknown>) => string,
): string {
  if (space.access === "readOnly" || space.role === "reviewer") {
    return gt(
      "Read-only isolation: file edits and write commands are blocked; outputs review findings only",
    );
  }
  if (space.isPureResearch) {
    return gt(
      "Reads and writes notes and joins topic discussions in this space, with no mount attached",
    );
  }
  if (space.role === "lead") {
    return gt("Coordinates work in this space in an isolated copy · up to {count} helpers", {
      count: space.maxHelpers,
    });
  }
  return gt(
    "Reads, writes, and runs checks in an isolated copy · up to {count} helpers · Silan handles merging changes back",
    { count: space.maxHelpers },
  );
}

function resolveAssignmentSpaceAndMount(
  assignment: SilanBotThreadAssignment,
  spaces: ReadonlyArray<SilanSpaceEntry>,
  projectNamesById: ReadonlyMap<ProjectId, string>,
): {
  readonly spaceTitle: string | null;
  readonly mountLabel: string | null;
} {
  const bySpace = assignment.spaceId ? spaces.find((s) => s.id === assignment.spaceId) : undefined;
  const matchedSpace =
    bySpace ?? spaces.find((s) => s.mounts.some((m) => m.projectId === assignment.projectId));
  const matchedMount =
    matchedSpace?.mounts.find(
      (m) =>
        (assignment.mountId !== undefined && m.id === assignment.mountId) ||
        m.projectId === assignment.projectId,
    ) ?? null;

  const mountLabel =
    matchedMount?.label?.trim() ||
    matchedMount?.repoTitle?.trim() ||
    (matchedMount?.workspaceRoot
      ? matchedMount.workspaceRoot.replace(/\/+$/u, "").split("/").at(-1)
      : undefined) ||
    projectNamesById.get(assignment.projectId) ||
    null;

  return {
    spaceTitle: matchedSpace?.title ?? null,
    mountLabel,
  };
}

function BotDirectThreadMessages({
  environmentId,
  threadId,
  bot,
  spaceTitle,
  mountLabel,
  branch,
  cwd,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly bot: SilanBotRosterEntry;
  readonly spaceTitle: string | null;
  readonly mountLabel: string | null;
  readonly branch: string | null;
  readonly cwd: string | undefined;
}) {
  const gt = useGT();
  const threadRef = scopeThreadRef(environmentId, threadId);
  const turnItems = useThreadVisibleTurnItems(threadRef);
  const threadParams = buildThreadRouteParams(threadRef);

  return (
    <div className="flex flex-col gap-4">
      {turnItems.length === 0 ? (
        <p className="py-6 text-center text-xs text-muted-foreground">
          {gt("Waiting for first turn output…")}
        </p>
      ) : (
        <div className="flex flex-col gap-5">
          {turnItems.map((projected) => {
            const item = projected.item;
            if (item.type === "user_message") {
              return (
                <div
                  key={item.id}
                  data-silan-bot-mist=""
                  data-silan-prose=""
                  className="ml-auto max-w-135 rounded-2xl rounded-br-xs px-4 py-2.5 text-foreground"
                >
                  <p className="whitespace-pre-wrap">{stripBotGuidancePrefix(item.text)}</p>
                </div>
              );
            }
            if (item.type === "assistant_message") {
              return (
                <div key={item.id} className="flex max-w-170 items-start gap-3">
                  <SilanBotAvatar
                    seed={bot.avatar.seed}
                    state={deriveBotAvatarRingState(bot)}
                    size={30}
                    alt={bot.name}
                  />
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div data-silan-prose="" className="text-foreground">
                      <ChatMarkdown text={item.text} cwd={cwd} />
                    </div>
                  </div>
                </div>
              );
            }
            if (item.type === "checkpoint" && item.files.length > 0) {
              return (
                <div key={item.id} className="flex flex-wrap items-center gap-2 ps-10">
                  {item.files.slice(0, 4).map((file) => {
                    const shortPath = file.path.split("/").at(-1) ?? file.path;
                    return (
                      <span
                        key={file.path}
                        data-silan-fchip=""
                        className="inline-flex h-6 items-center gap-1.5 rounded-md px-2.5 text-xs text-muted-foreground"
                      >
                        <CheckIcon className="size-3 text-silan-ok" />
                        <span data-silan-mono="" className="text-foreground">
                          {shortPath}
                        </span>
                        {file.additions > 0 ? (
                          <span data-silan-mono="" className="text-silan-ok">
                            +{file.additions}
                          </span>
                        ) : null}
                        {file.deletions > 0 ? (
                          <span data-silan-mono="" className="text-destructive">
                            −{file.deletions}
                          </span>
                        ) : null}
                      </span>
                    );
                  })}
                  {item.files.length > 4 ? (
                    <span data-silan-mono="" className="text-xs text-muted-foreground">
                      +{item.files.length - 4}
                    </span>
                  ) : null}
                </div>
              );
            }
            return null;
          })}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 ps-10 text-xs text-muted-foreground">
        <div className="flex flex-wrap items-center gap-1.5">
          {spaceTitle ? <span>{spaceTitle}</span> : null}
          {mountLabel ? (
            <span data-silan-mono="">
              {spaceTitle ? "· " : ""}
              {gt("Mount {repo}", { repo: mountLabel })}
            </span>
          ) : null}
          {branch ? (
            <span data-silan-mono="" className="inline-flex items-center gap-1">
              <span>·</span>
              <GitBranchIcon className="size-3" />
              {branch}
            </span>
          ) : null}
        </div>
        <Link
          to="/$environmentId/$threadId"
          params={threadParams}
          className="inline-flex items-center gap-1 text-primary hover:underline"
        >
          {gt("Open thread")}
          <ArrowUpRightIcon className="size-3" />
        </Link>
      </div>
    </div>
  );
}

function BotSkillsAndNotesTab({
  environmentId,
  explicitEnvironmentId,
  bot,
}: {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId: EnvironmentId | undefined;
  readonly bot: SilanBotRosterEntry;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const noteQuery = useBotSkillNote(environmentId, bot.skillNoteId);
  const mutateBot = useAtomCommand(silanBots.mutateBot, { reportFailure: false });
  const mutateNotes = useAtomCommand(silan.notes.mutate, { reportFailure: false });

  const [newRuleText, setNewRuleText] = useState("");
  const [editingInstructions, setEditingInstructions] = useState(false);
  const [instructionsDraft, setInstructionsDraft] = useState("");
  const [editingBlockId, setEditingBlockId] = useState<SilanNoteBlock["id"] | null>(null);
  const [editingBlockDraft, setEditingBlockDraft] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const blocks: ReadonlyArray<Extract<SilanNoteBlock, { data: SilanNoteBlockData }>> = (
    noteQuery.data?.blocks ?? []
  )
    .filter(
      (block): block is Extract<SilanNoteBlock, { data: SilanNoteBlockData }> =>
        block.data !== null,
    )
    .sort((left, right) => left.data.order - right.data.order);

  const handleEnsureNote = async () => {
    if (submitting) return;
    setSubmitting(true);
    setErrorMessage(null);
    const res = await mutateBot({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "update",
          botId: bot.id,
          expectedRevision: bot.revision,
          ensureSkillNote: true,
        },
      },
    });
    setSubmitting(false);
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) setErrorMessage(err);
  };

  const handleOpenInNotes = () => {
    if (!bot.skillNoteId) return;
    void openSilanNote(navigate, {
      environmentId,
      explicitEnvironmentId,
      pageId: bot.skillNoteId,
    });
  };

  const handleSaveInstructions = async (nextInstructions: string) => {
    if (submitting) return;
    const change = buildBotInstructionsUpdateChange({
      botId: bot.id,
      expectedRevision: bot.revision,
      currentInstructions: bot.instructions,
      nextInstructions,
    });
    if (change === null) {
      setEditingInstructions(false);
      return;
    }
    setSubmitting(true);
    setErrorMessage(null);
    const res = await mutateBot({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change,
      },
    });
    setSubmitting(false);
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) {
      setErrorMessage(err);
      return;
    }
    setEditingInstructions(false);
  };

  const handleSaveBlockEdit = async (
    block: Extract<SilanNoteBlock, { data: SilanNoteBlockData }>,
  ) => {
    if (submitting || !bot.skillNoteId || noteQuery.data === null) return;
    const mutation = buildSkillNoteBlockEditMutation({
      objectId: bot.skillNoteId,
      expectedRevision: noteQuery.data.page.revision,
      block,
      nextText: editingBlockDraft,
    });
    if (mutation === null) {
      setEditingBlockId(null);
      return;
    }
    setSubmitting(true);
    setErrorMessage(null);
    const noteRes = await mutateNotes({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        mutations: [mutation],
      },
    });
    setSubmitting(false);
    if (!AsyncResult.isSuccess(noteRes)) {
      setErrorMessage(gt("Could not save note entry. Refresh and try again."));
      return;
    }
    setEditingBlockId(null);
    noteQuery.refresh();
  };

  const handleDeleteBlock = async (blockId: SilanNoteBlock["id"]) => {
    if (submitting || !bot.skillNoteId || noteQuery.data === null) return;
    setSubmitting(true);
    setErrorMessage(null);
    const mutation = buildSkillNoteBlockDeleteMutation({
      objectId: bot.skillNoteId,
      expectedRevision: noteQuery.data.page.revision,
      blockId,
    });
    const noteRes = await mutateNotes({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        mutations: [mutation],
      },
    });
    setSubmitting(false);
    if (!AsyncResult.isSuccess(noteRes)) {
      setErrorMessage(gt("Could not delete note entry. Refresh and try again."));
      return;
    }
    if (editingBlockId === blockId) {
      setEditingBlockId(null);
    }
    noteQuery.refresh();
  };

  const handleAddRuleBlock = async () => {
    const trimmed = newRuleText.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    setErrorMessage(null);

    let targetNoteId = bot.skillNoteId;
    let expectedRevision = noteQuery.data?.page.revision ?? null;

    if (!targetNoteId) {
      const createdRes = await mutateBot({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          change: {
            action: "update",
            botId: bot.id,
            expectedRevision: bot.revision,
            ensureSkillNote: true,
          },
        },
      });
      const err = extractBotCommandErrorMessage(createdRes, gt);
      if (err !== null || !AsyncResult.isSuccess(createdRes)) {
        setSubmitting(false);
        setErrorMessage(err ?? gt("Could not create skill note."));
        return;
      }
      targetNoteId = createdRes.value.createdSkillNoteId ?? createdRes.value.bot.skillNoteId;
      expectedRevision = 1 as never;
    }

    if (!targetNoteId || expectedRevision === null) {
      setSubmitting(false);
      noteQuery.refresh();
      return;
    }

    const lastOrder = blocks.length > 0 ? blocks[blocks.length - 1]!.data.order : 0;
    const rawBlock = createBlock(randomUUID(), "bullet", {
      order: lastOrder + BLOCK_ORDER_STEP,
      content: [{ type: "text", text: trimmed }] as never,
    });

    const noteRes = await mutateNotes({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        mutations: [
          {
            action: "edit",
            objectId: targetNoteId,
            expectedRevision,
            blocks: [
              {
                action: "put",
                block: {
                  ...rawBlock,
                  id: SilanNoteBlockId.make(rawBlock.id),
                  parent_id: null,
                } as unknown as SilanNoteBlockData,
              },
            ],
          },
        ],
      },
    });
    setSubmitting(false);
    if (!AsyncResult.isSuccess(noteRes)) {
      setErrorMessage(gt("Could not save note entry. Refresh and try again."));
      return;
    }
    setNewRuleText("");
    noteQuery.refresh();
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>
          {gt("A real Silan Note embedded here · you, Silan, and this Bot can all append lessons")}
        </span>
        {bot.skillNoteId ? (
          <button
            type="button"
            onClick={handleOpenInNotes}
            className="inline-flex cursor-pointer items-center gap-1 font-medium text-primary hover:underline"
          >
            {gt("Open in Notes")}
            <ArrowUpRightIcon className="size-3.5" />
          </button>
        ) : (
          <Button
            size="xs"
            variant="outline"
            disabled={submitting}
            onClick={() => void handleEnsureNote()}
          >
            <PlusIcon className="size-3.5" />
            {gt("Create skill note")}
          </Button>
        )}
      </div>

      {editingInstructions ? (
        <div
          data-silan-bot-mist=""
          data-testid="bot-standing-instructions"
          className="flex flex-col gap-2.5 rounded-xl p-4"
        >
          <div className="text-xs font-medium text-muted-foreground">
            {gt("Standing instructions")}
          </div>
          <Textarea
            rows={3}
            value={instructionsDraft}
            aria-label={gt("Standing instructions")}
            disabled={submitting}
            onChange={(event) => setInstructionsDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                setEditingInstructions(false);
              }
            }}
          />
          <div className="flex items-center justify-end gap-2">
            <Button
              size="xs"
              variant="ghost"
              disabled={submitting}
              onClick={() => setEditingInstructions(false)}
            >
              {gt("Cancel")}
            </Button>
            <Button
              size="xs"
              variant="default"
              disabled={submitting}
              onClick={() => void handleSaveInstructions(instructionsDraft)}
            >
              {gt("Save")}
            </Button>
          </div>
        </div>
      ) : bot.instructions.trim().length > 0 ? (
        <div
          data-silan-bot-mist=""
          data-testid="bot-standing-instructions"
          className="group rounded-xl p-4"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-medium text-muted-foreground">
              {gt("Standing instructions")}
            </div>
            <div className="flex items-center gap-1 opacity-0 transition-opacity duration-(--silan-dur-press,120ms) ease-out group-focus-within:opacity-100 group-hover:opacity-100 motion-reduce:transition-none">
              <Button
                size="icon-xs"
                variant="ghost"
                disabled={submitting}
                aria-label={gt("Edit standing instructions")}
                onClick={() => {
                  setInstructionsDraft(bot.instructions);
                  setEditingInstructions(true);
                }}
              >
                <PencilIcon className="size-3.5" />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                disabled={submitting}
                aria-label={gt("Delete standing instructions")}
                onClick={() => void handleSaveInstructions("")}
              >
                <Trash2Icon className="size-3.5 text-muted-foreground" />
              </Button>
            </div>
          </div>
          <p className="mt-1.5 whitespace-pre-wrap text-sm text-foreground">{bot.instructions}</p>
        </div>
      ) : (
        <div className="flex justify-start">
          <Button
            size="xs"
            variant="ghost"
            disabled={submitting}
            onClick={() => {
              setInstructionsDraft("");
              setEditingInstructions(true);
            }}
          >
            <PlusIcon className="size-3.5" />
            {gt("Add standing instructions")}
          </Button>
        </div>
      )}

      {noteQuery.isPending && blocks.length === 0 ? (
        <p className="text-sm text-muted-foreground">{gt("Loading skill note…")}</p>
      ) : blocks.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
          {gt(
            "No skill entries recorded yet. Add working rules below, or let this Bot jot lessons down as it finishes tasks.",
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-3 rounded-xl border border-border bg-background p-5">
          {blocks.map((block) => {
            const text = extractSkillNoteBlockPlainText(block.data);
            if (!text && block.data.kind !== "divider") return null;
            if (block.data.kind === "divider") {
              return <hr key={block.id} className="border-border/60" />;
            }

            const isBotAuthored = block.botAuthorId !== undefined;
            const isSilanAuthored = !isBotAuthored && block.updatedBy.actor === "silan";
            const isEditingBlock = editingBlockId === block.id;

            const isHeading =
              block.data.kind === "heading1" ||
              block.data.kind === "heading2" ||
              block.data.kind === "heading3";
            return (
              <div
                key={block.id}
                data-testid={`bot-skill-block-${block.id}`}
                data-silan-note-origin={
                  isBotAuthored ? "bot" : isSilanAuthored ? "silan" : undefined
                }
                className="group flex items-start justify-between gap-2 py-0.5 text-sm leading-relaxed text-foreground"
              >
                <div className="min-w-0 flex-1">
                  {isEditingBlock ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="min-w-44 flex-1">
                        <Input
                          size="sm"
                          value={editingBlockDraft}
                          aria-label={gt("Edit rule")}
                          disabled={submitting}
                          onChange={(event) => setEditingBlockDraft(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === "Escape") {
                              event.preventDefault();
                              setEditingBlockId(null);
                              return;
                            }
                            if (
                              shouldSubmitBotSkillNoteKeyDown({
                                key: event.key,
                                shiftKey: event.shiftKey,
                                isComposing: event.nativeEvent.isComposing,
                                keyCode: event.keyCode,
                              })
                            ) {
                              event.preventDefault();
                              void handleSaveBlockEdit(block);
                            }
                          }}
                        />
                      </div>
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={submitting}
                        onClick={() => setEditingBlockId(null)}
                      >
                        {gt("Cancel")}
                      </Button>
                      <Button
                        size="xs"
                        variant="default"
                        disabled={submitting}
                        onClick={() => void handleSaveBlockEdit(block)}
                      >
                        {gt("Save")}
                      </Button>
                    </div>
                  ) : (
                    <p
                      data-silan-display={isHeading ? "" : undefined}
                      className={cn(isHeading ? "text-base font-medium" : "")}
                    >
                      {block.data.kind === "bullet" ? `· ${text}` : text}
                    </p>
                  )}
                  {isBotAuthored ? (
                    <p className="mt-0.5 text-2xs text-muted-foreground">
                      {gt("Learned by the Bot")}
                    </p>
                  ) : isSilanAuthored ? (
                    <p className="mt-0.5 text-2xs text-warning-foreground">
                      {gt("Added by Silan")}
                    </p>
                  ) : null}
                </div>

                {!isEditingBlock && noteQuery.data !== null ? (
                  <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity duration-(--silan-dur-press,120ms) ease-out group-focus-within:opacity-100 group-hover:opacity-100 motion-reduce:transition-none">
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      disabled={submitting}
                      aria-label={gt("Edit rule")}
                      onClick={() => {
                        setEditingBlockId(block.id);
                        setEditingBlockDraft(text);
                      }}
                    >
                      <PencilIcon className="size-3.5" />
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      disabled={submitting}
                      aria-label={gt("Delete rule")}
                      onClick={() => void handleDeleteBlock(block.id)}
                    >
                      <Trash2Icon className="size-3.5 text-muted-foreground" />
                    </Button>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      {errorMessage ? (
        <p role="alert" className="text-xs text-destructive">
          {errorMessage}
        </p>
      ) : null}

      <div className="flex items-center gap-2">
        <Input
          value={newRuleText}
          onChange={(event) => setNewRuleText(event.target.value)}
          onKeyDown={(event) => {
            if (
              shouldSubmitBotSkillNoteKeyDown({
                key: event.key,
                shiftKey: event.shiftKey,
                isComposing: event.nativeEvent.isComposing,
                keyCode: event.keyCode,
              })
            ) {
              event.preventDefault();
              void handleAddRuleBlock();
            }
          }}
          placeholder={gt("Add a rule, pitfall, or convention to its skill note…")}
        />
        <Button
          size="sm"
          variant="outline"
          disabled={submitting || newRuleText.trim().length === 0}
          onClick={() => void handleAddRuleBlock()}
        >
          <PlusIcon className="size-3.5" />
          {gt("Add note")}
        </Button>
      </div>
    </div>
  );
}

function BotSpacesAndPermissionsTab({
  environmentId,
  bot,
  spaces,
  joinedSpaces,
  providerEntries,
  updatingRunner,
  runnerNotice,
  runnerUnavailableError,
  onUpdateRunner,
  onResumeBot,
  onPauseBot,
  onOpenKeepDialog,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: SilanBotRosterEntry;
  readonly spaces: ReadonlyArray<SilanSpaceEntry>;
  readonly joinedSpaces: ReadonlyArray<ResolvedBotJoinedSpace>;
  readonly providerEntries: ReturnType<typeof deriveProviderInstanceEntries>;
  readonly updatingRunner: boolean;
  readonly runnerNotice: string | null;
  readonly runnerUnavailableError: BotRunnerUnavailableNotice | null;
  readonly onUpdateRunner: (runner: SilanBotRunner) => Promise<void>;
  readonly onResumeBot: () => Promise<void>;
  readonly onPauseBot: () => Promise<void>;
  readonly onOpenKeepDialog: () => void;
}) {
  const gt = useGT();
  const setSpaceGovernance = useAtomCommand(silanBots.setSpaceGovernance, {
    reportFailure: false,
  });
  const mutateBot = useAtomCommand(silanBots.mutateBot, { reportFailure: false });

  const [dailyLimitDraft, setDailyLimitDraft] = useState<string>(
    bot.budgetPolicy.dailyCostUsdLimit !== undefined
      ? String(bot.budgetPolicy.dailyCostUsdLimit)
      : "",
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const spaceLocked = isTemporaryBotSpaceLocked(bot);
  const joinedIds = new Set(joinedSpaces.map((s) => s.spaceId));
  const unjoinedSpaces = spaces.filter((space) => !joinedIds.has(space.id));

  const handleUpsertSpaceMembership = async (
    spaceId: SilanSpaceId,
    role: SilanBotProjectRole,
    whoCanAssign?: SilanBotAssignAuthority,
  ) => {
    setErrorMessage(null);
    const res = await setSpaceGovernance({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        spaceId,
        memberships: [
          {
            operation: "upsert",
            botId: bot.id,
            role,
            access: role === "reviewer" ? "readOnly" : "workspaceWrite",
            ...(whoCanAssign ? { whoCanAssign } : {}),
          },
        ],
      },
    });
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) setErrorMessage(err);
  };

  const handleRemoveSpaceMembership = async (spaceId: SilanSpaceId) => {
    setErrorMessage(null);
    const res = await setSpaceGovernance({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        spaceId,
        memberships: [
          {
            operation: "remove",
            botId: bot.id,
          },
        ],
      },
    });
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) setErrorMessage(err);
  };

  const handleSaveBudget = async (nextMaxFailures: number, nextDailyUsd: number | undefined) => {
    setErrorMessage(null);
    const res = await mutateBot({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "update",
          botId: bot.id,
          expectedRevision: bot.revision,
          budgetPolicy: {
            maxConsecutiveFailures: Math.min(10, Math.max(1, nextMaxFailures)),
            ...(bot.budgetPolicy.dailyRunLimit !== undefined
              ? { dailyRunLimit: bot.budgetPolicy.dailyRunLimit }
              : {}),
            ...(nextDailyUsd !== undefined && nextDailyUsd > 0
              ? { dailyCostUsdLimit: nextDailyUsd }
              : {}),
          },
        },
      },
    });
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) setErrorMessage(err);
  };

  return (
    <div className="flex flex-col gap-6" data-testid="bot-spaces-permissions-tab">
      <section className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h3 className="text-sm font-medium text-foreground">
            {gt("Joined spaces & access boundaries")}
          </h3>
          {spaceLocked ? (
            <button
              type="button"
              onClick={onOpenKeepDialog}
              className="cursor-pointer text-xs font-medium text-primary hover:underline"
            >
              {gt("Keep as permanent to join more spaces…")}
            </button>
          ) : unjoinedSpaces.length > 0 ? (
            <Menu>
              <MenuTrigger
                render={
                  <button
                    type="button"
                    className="cursor-pointer text-xs font-medium text-primary hover:underline"
                  />
                }
              >
                {gt("+ Join space…")}
              </MenuTrigger>
              <MenuPopup align="end">
                {unjoinedSpaces.map((space) => (
                  <MenuItem
                    key={space.id}
                    onClick={() => void handleUpsertSpaceMembership(space.id, "member")}
                  >
                    <SilanSpaceSeal space={space} size="xs" />
                    <span className="truncate">{space.title}</span>
                    {space.mounts.length === 0 ? (
                      <span className="ms-auto text-2xs text-muted-foreground">
                        {gt("0 mounts · Research")}
                      </span>
                    ) : null}
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
          ) : null}
        </div>

        {spaceLocked ? (
          <p data-silan-bot-mist="" className="rounded-lg px-3 py-2 text-xs text-muted-foreground">
            {gt(
              "This temporary Bot is locked to its bound space. Keep it as permanent to grant access to other spaces.",
            )}
          </p>
        ) : null}

        {joinedSpaces.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border px-4 py-4 text-xs text-muted-foreground">
            {spaces.length === 0
              ? gt("No spaces created yet. Create a space with Silan first.")
              : gt("Not assigned to any space yet. Click “+ Join space…” above to grant access.")}
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {joinedSpaces.map((space) => {
              const isLockedBoundSpace = spaceLocked && bot.spaceId === space.spaceId;
              return (
                <div
                  key={space.spaceId}
                  data-silan-bot-perm-card=""
                  data-testid={`bot-space-perm-card-${space.spaceId}`}
                >
                  <SilanSpaceSeal space={space} size="card" />

                  <div className="min-w-48 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-foreground">{space.title}</span>
                      {space.isPureResearch ? (
                        <span data-silan-bot-mount-pill="">
                          {gt("0 mounts · Pure research space")}
                        </span>
                      ) : (
                        <span data-silan-bot-mount-pill="" data-silan-mono="">
                          {space.mounts.length > 1
                            ? gt("Mount {repo} +{extra}", {
                                repo: space.primaryMountTitle ?? "",
                                extra: space.mounts.length - 1,
                              })
                            : gt("Mount {repo}", { repo: space.primaryMountTitle ?? "" })}
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-xs leading-snug text-muted-foreground">
                      {formatSpaceBoundarySubtitle(space, gt)}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="w-46">
                      <Select
                        value={space.role}
                        onValueChange={(nextRole) => {
                          if (
                            nextRole === "lead" ||
                            nextRole === "member" ||
                            nextRole === "reviewer"
                          ) {
                            void handleUpsertSpaceMembership(
                              space.spaceId,
                              nextRole,
                              space.whoCanAssign,
                            );
                          }
                        }}
                      >
                        <SelectTrigger
                          size="sm"
                          aria-label={gt("Role in {space}", { space: space.title })}
                        >
                          <SelectValue>
                            {formatBotRoleLabel(space.role, gt, space.isPureResearch)}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          <SelectItem value="lead">{gt("Lead")}</SelectItem>
                          <SelectItem value="member">
                            {space.isPureResearch
                              ? gt("Member (notes & topics)")
                              : gt("Member (can edit files)")}
                          </SelectItem>
                          <SelectItem value="reviewer">
                            {gt("Reviewer (strictly read-only)")}
                          </SelectItem>
                        </SelectPopup>
                      </Select>
                    </div>
                    {space.role === "reviewer" ? (
                      <span className="text-xs text-muted-foreground">
                        {gt("Read-only", { $context: "silan bot space chip role" })}
                      </span>
                    ) : null}

                    <div className="w-42">
                      <Select
                        value={space.whoCanAssign}
                        onValueChange={(nextAuth) => {
                          if (nextAuth === "silanOnly" || nextAuth === "spaceLead") {
                            void handleUpsertSpaceMembership(space.spaceId, space.role, nextAuth);
                          }
                        }}
                      >
                        <SelectTrigger
                          size="sm"
                          aria-label={gt("Who may assign in {space}", { space: space.title })}
                        >
                          <SelectValue>
                            {space.whoCanAssign === "spaceLead"
                              ? gt("Space lead may assign")
                              : gt("You & Silan may assign")}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          <SelectItem value="silanOnly">{gt("You & Silan may assign")}</SelectItem>
                          <SelectItem value="spaceLead">{gt("Space lead may assign")}</SelectItem>
                        </SelectPopup>
                      </Select>
                    </div>

                    {!isLockedBoundSpace ? (
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <Button
                              size="icon-xs"
                              variant="ghost"
                              aria-label={gt("Remove from {space}", { space: space.title })}
                              onClick={() => void handleRemoveSpaceMembership(space.spaceId)}
                            />
                          }
                        >
                          <Trash2Icon className="size-3.5 text-muted-foreground" />
                        </TooltipTrigger>
                        <TooltipPopup side="top">
                          {gt("Remove from {space}", { space: space.title })}
                        </TooltipPopup>
                      </Tooltip>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-medium text-foreground">{gt("Runner & auto-pause")}</h3>
          {bot.holds.length > 0 || bot.lifecycle === "paused" ? (
            <Button size="xs" variant="outline" onClick={() => void onResumeBot()}>
              <PlayIcon className="size-3.5" />
              {gt("Resume", { $context: "silan bot delegation" })}
            </Button>
          ) : (
            <Button size="xs" variant="ghost" onClick={() => void onPauseBot()}>
              <PauseIcon className="size-3.5" />
              {gt("Pause", { $context: "silan bot delegation" })}
            </Button>
          )}
        </div>

        <div data-silan-bot-hold-group="">
          <div className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium text-foreground">
                {gt("Default runner & model")}
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {gt("Switch anytime; its identity, joined spaces, and skill note all stay intact.")}
              </p>
            </div>
            <BotRunnerSelect
              value={bot.defaultRunner}
              entries={providerEntries}
              disabled={updatingRunner}
              ariaLabel={gt("Default provider & model")}
              onChange={(nextRunner) => {
                void onUpdateRunner(nextRunner);
              }}
            />
          </div>
          {runnerNotice ? (
            <p
              role="status"
              data-testid="bot-runner-switched-notice"
              className="pb-3 text-xs text-primary"
            >
              {runnerNotice}
            </p>
          ) : null}
          {runnerUnavailableError ? (
            <BotProviderUnavailableAlert notice={runnerUnavailableError} className="pb-3" />
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border py-3">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium text-foreground">
                {gt("Auto-pause on consecutive failures or boundary trips")}
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {gt(
                  "Moves this Bot to Paused and alerts you in the sidebar so stuck loops never burn quota.",
                )}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex h-7 items-center gap-1 rounded-lg bg-background px-2 text-xs ring-1 ring-border ring-inset">
                <button
                  type="button"
                  disabled={bot.budgetPolicy.maxConsecutiveFailures <= 1}
                  aria-label={gt("Decrease failure limit")}
                  onClick={() =>
                    void handleSaveBudget(
                      bot.budgetPolicy.maxConsecutiveFailures - 1,
                      bot.budgetPolicy.dailyCostUsdLimit,
                    )
                  }
                  className="cursor-pointer px-1 text-muted-foreground hover:text-foreground disabled:opacity-40"
                >
                  −
                </button>
                <span data-silan-mono="" className="px-1 text-foreground">
                  {gt("{count} failures", { count: bot.budgetPolicy.maxConsecutiveFailures })}
                </span>
                <button
                  type="button"
                  disabled={bot.budgetPolicy.maxConsecutiveFailures >= 10}
                  aria-label={gt("Increase failure limit")}
                  onClick={() =>
                    void handleSaveBudget(
                      bot.budgetPolicy.maxConsecutiveFailures + 1,
                      bot.budgetPolicy.dailyCostUsdLimit,
                    )
                  }
                  className="cursor-pointer px-1 text-muted-foreground hover:text-foreground disabled:opacity-40"
                >
                  +
                </button>
              </div>

              <div className="flex w-32 items-center">
                <Input
                  size="sm"
                  type="number"
                  min="1"
                  step="1"
                  value={dailyLimitDraft}
                  aria-label={gt("Daily spend cap (USD)")}
                  placeholder={gt("No USD/day cap")}
                  onChange={(event) => setDailyLimitDraft(event.target.value)}
                  onBlur={() => {
                    const trimmed = dailyLimitDraft.trim();
                    const parsed = trimmed.length === 0 ? undefined : Number(trimmed);
                    if (parsed === undefined || (Number.isFinite(parsed) && parsed > 0)) {
                      void handleSaveBudget(bot.budgetPolicy.maxConsecutiveFailures, parsed);
                    }
                  }}
                />
              </div>
            </div>
          </div>
        </div>

        {errorMessage ? (
          <p role="alert" className="text-xs text-destructive">
            {errorMessage}
          </p>
        ) : null}
      </section>
    </div>
  );
}

function BotRenameDialog({
  initialName,
  initialSummary,
  onOpenChange,
  onSubmit,
}: {
  readonly initialName: string;
  readonly initialSummary: string;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSubmit: (nextName: string, nextSummary: string) => Promise<string | null>;
}) {
  const gt = useGT();
  const [nameDraft, setNameDraft] = useState(initialName);
  const [summaryDraft, setSummaryDraft] = useState(initialSummary);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSave = async () => {
    if (saving || nameDraft.trim().length === 0) return;
    setSaving(true);
    setErrorMessage(null);
    const err = await onSubmit(nameDraft, summaryDraft);
    setSaving(false);
    if (err !== null) {
      setErrorMessage(err);
    }
  };

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-110">
        <DialogHeader>
          <DialogTitle>
            <span data-silan-display="">{gt("Rename Bot")}</span>
          </DialogTitle>
          <DialogDescription>
            {gt("Update how this Bot appears in your sidebar, threads, and Groups.")}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3">
            <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
              <span>{gt("Name")}</span>
              <Input
                value={nameDraft}
                onChange={(event) => setNameDraft(event.target.value)}
                maxLength={80}
              />
            </label>
            <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
              <span>{gt("One-line specialty")}</span>
              <Input
                value={summaryDraft}
                onChange={(event) => setSummaryDraft(event.target.value)}
                maxLength={240}
              />
            </label>
            {errorMessage ? (
              <p role="alert" className="text-xs text-destructive">
                {errorMessage}
              </p>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" disabled={saving} onClick={() => onOpenChange(false)}>
            {gt("Cancel")}
          </Button>
          <Button
            variant="default"
            disabled={saving || nameDraft.trim().length === 0}
            onClick={() => void handleSave()}
          >
            {gt("Save")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function SilanBotPage({
  botId,
  search,
}: {
  readonly botId: string;
  readonly search: BotDetailSearch;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const selection = useAtomValue(silanEnvironmentSelectionAtom(search.environmentId));
  const environmentId = selection.status === "select-environment" ? null : selection.environmentId;
  const workspace = useSilanBotWorkspace(environmentId);
  const spacesQuery = useSilanSpaces(environmentId);
  const spaces = spacesQuery.spaces;
  const rawProviders = useAtomValue(
    environmentId === null ? emptyProvidersAtom : providersIgnoringCheckedAtAtom(environmentId),
  );
  const providerEntries = deriveProviderInstanceEntries(rawProviders);
  const allProjects = useProjects();
  const threadShells = useThreadShells(environmentId !== null);

  const mutateBot = useAtomCommand(silanBots.mutateBot, { reportFailure: false });
  const setSpaceGovernance = useAtomCommand(silanBots.setSpaceGovernance, {
    reportFailure: false,
  });
  const launchBotThread = useAtomCommand(silanBots.launchBotThread, { reportFailure: false });
  const stopBot = useAtomCommand(silanBots.stopBot, { reportFailure: false });
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });

  const activeTab: BotDetailTab = search.tab ?? "chat";
  const [selectedThreadKey, setSelectedThreadKey] = useState<string>("");
  const [preferredSpaceId, setPreferredSpaceId] = useState<SilanSpaceId | null>(null);
  const [composerText, setComposerText] = useState<string>("");
  const [composerError, setComposerError] = useState<string | null>(null);
  const [sending, setSending] = useState<boolean>(false);
  const [updatingRunner, setUpdatingRunner] = useState<boolean>(false);
  const [runnerNotice, setRunnerNotice] = useState<string | null>(null);
  const [runnerUnavailableError, setRunnerUnavailableError] =
    useState<BotRunnerUnavailableNotice | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);
  const [groupDialogOpen, setGroupDialogOpen] = useState<boolean>(false);
  const [localDialog, setLocalDialog] = useState<BotDetailDialog | null>(null);
  const [removeDialogOpen, setRemoveDialogOpen] = useState<boolean>(false);
  const [removingBot, setRemovingBot] = useState<boolean>(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [customizeProposalOpen, setCustomizeProposalOpen] = useState<boolean>(false);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  // Kept alive behind Settings: URL-driven dialogs must not portal over it.
  const { background } = useSidebarInsetBackground();
  const activeDialog = background ? null : resolveBotDetailDialogState(search, localDialog);
  const keepDialogOpen = activeDialog === "keep";
  const renameDialogOpen = activeDialog === "rename";

  const handleDetailDialogOpenChange = (target: BotDetailDialog, nextOpen: boolean) => {
    setLocalDialog((prev) => (nextOpen ? target : prev === target ? null : prev));
    if (!nextOpen && search.dialog === target) {
      void navigate({
        to: "/bots/$botId",
        params: { botId },
        search: clearBotDetailDialogSearch(search),
        replace: true,
      });
    }
  };

  if (selection.status === "select-environment" || environmentId === null) {
    return (
      <SidebarInset role="main" className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
        <WorkspacePageHeader electron={isElectron}>
          <h1 data-silan-display="" className="text-sm font-medium">
            {gt("Bot")}
          </h1>
        </WorkspacePageHeader>
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>
              {selection.status === "select-environment"
                ? gt("Choose a connected computer for Silan.")
                : selection.status === "loading"
                  ? gt("Connecting to Silan…")
                  : gt("No computer connected", { $context: "silan unconnected capsule" })}
            </EmptyTitle>
          </EmptyHeader>
        </Empty>
      </SidebarInset>
    );
  }

  const roster = workspace.roster;
  const bot = roster?.bots.find((candidate) => candidate.id === botId) ?? null;

  if (workspace.isPending && bot === null) {
    return (
      <SidebarInset role="main" className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
        <WorkspacePageHeader electron={isElectron}>
          <h1 data-silan-display="" className="text-sm font-medium">
            {gt("Loading Bot…")}
          </h1>
        </WorkspacePageHeader>
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>{gt("Loading Bot…")}</EmptyTitle>
          </EmptyHeader>
        </Empty>
      </SidebarInset>
    );
  }

  if (!bot) {
    return (
      <SidebarInset role="main" className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
        <WorkspacePageHeader electron={isElectron}>
          <h1 data-silan-display="" className="text-sm font-medium">
            {gt("Bot not found")}
          </h1>
        </WorkspacePageHeader>
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>{gt("This Bot could not be found or has been archived.")}</EmptyTitle>
          </EmptyHeader>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void navigate({ to: "/bots", search: { environmentId } })}
          >
            {gt("Back to Bots")}
          </Button>
        </Empty>
      </SidebarInset>
    );
  }

  const botsById = new Map((roster?.bots ?? []).map((item) => [item.id, item] as const));
  const categories = roster?.categories ?? [];
  const groupsById = new Map((roster?.groups ?? []).map((item) => [item.id, item] as const));
  const envProjects = allProjects.filter((p) => p.environmentId === environmentId);
  const projectNamesById = new Map(envProjects.map((p) => [p.id, p.title] as const));

  const joinedSpaces = resolveBotJoinedSpaces(bot, spaces);
  const joinedSpaceIds = new Set(joinedSpaces.map((s) => s.spaceId));
  const unjoinedSpaces = spaces.filter((s) => !joinedSpaceIds.has(s.id));
  const spaceLocked = isTemporaryBotSpaceLocked(bot);
  const mountedJoinedSpaces = joinedSpaces.filter((s) => !s.isPureResearch);

  const launchTarget = resolveBotLaunchTarget({
    bot,
    spaces,
    preferredSpaceId,
    fallbackProjectId: envProjects[0]?.id ?? null,
  });

  const shellsByThreadId = new Map<ThreadId, (typeof threadShells)[number]>();
  for (const shell of threadShells) {
    if (shell.environmentId === environmentId) {
      shellsByThreadId.set(shell.id, shell);
    }
  }

  const botAssignments: ReadonlyArray<SilanBotThreadAssignment> = (roster?.threadAssignments ?? [])
    .filter((assignment) => assignment.botId === bot.id)
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));

  const directAssignments = botAssignments.filter((assignment) => assignment.groupId === null);
  const activeAssignments = botAssignments.filter((assignment) => {
    const shell = shellsByThreadId.get(assignment.threadId);
    if (shell?.latestRun && isThreadRunning(shell.latestRun.status)) return true;
    return (
      (bot.activity.state === "thinking" ||
        bot.activity.state === "working" ||
        bot.activity.state === "needsYou") &&
      bot.activity.threadId === assignment.threadId
    );
  });
  const recentAssignments = botAssignments.filter(
    (assignment) => !activeAssignments.some((active) => active.threadId === assignment.threadId),
  );

  const botDecisions = (roster?.pendingDecisions ?? []).filter(
    (decision) => decision.botId === bot.id && decision.verdict === "pendingUser",
  );

  const defaultDirectThreadId = directAssignments[0]?.threadId ?? NEW_THREAD_SENTINEL;
  const effectiveThreadKey =
    selectedThreadKey &&
    (selectedThreadKey === NEW_THREAD_SENTINEL ||
      directAssignments.some((a) => a.threadId === selectedThreadKey))
      ? selectedThreadKey
      : defaultDirectThreadId;

  const activeDirectAssignment =
    effectiveThreadKey === NEW_THREAD_SENTINEL
      ? null
      : (directAssignments.find((a) => a.threadId === effectiveThreadKey) ?? null);

  const dispatchReadiness = resolveBotDirectDispatchReadiness({
    hasActiveDirectAssignment: activeDirectAssignment !== null,
    launchTarget,
  });

  const setTab = (nextTab: BotDetailTab) => {
    void navigate({
      to: "/bots/$botId",
      params: { botId: bot.id },
      search: { environmentId, tab: nextTab },
      replace: true,
    });
  };

  const handleQuickJoinSpace = async (spaceId: SilanSpaceId) => {
    setPageError(null);
    const res = await setSpaceGovernance({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        spaceId,
        memberships: [
          {
            operation: "upsert",
            botId: bot.id,
            role: "member",
            access: "workspaceWrite",
          },
        ],
      },
    });
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) setPageError(err);
  };

  const handleUpdateRunner = async (nextRunner: SilanBotRunner) => {
    if (updatingRunner) return;
    if (
      nextRunner.instanceId === bot.defaultRunner.instanceId &&
      nextRunner.model === bot.defaultRunner.model
    ) {
      return;
    }
    setUpdatingRunner(true);
    setPageError(null);
    setRunnerNotice(null);
    setRunnerUnavailableError(null);
    const res = await mutateBot({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "update",
          botId: bot.id,
          expectedRevision: bot.revision,
          defaultRunner: nextRunner,
        },
      },
    });
    setUpdatingRunner(false);
    if (isBotProviderUnavailableFailure(res)) {
      setRunnerUnavailableError(describeBotRunnerUnavailable(nextRunner, providerEntries, gt));
      return;
    }
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) {
      setPageError(err);
      return;
    }
    const { fullLabel } = formatBotRunnerLabel(nextRunner, providerEntries);
    setRunnerNotice(
      gt("Switched to {runner}. Running tasks will finish this turn before switching.", {
        runner: fullLabel,
      }),
    );
  };

  const handlePauseBot = async () => {
    setPageError(null);
    const res = await mutateBot({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "pause",
          botId: bot.id,
          expectedRevision: bot.revision,
        },
      },
    });
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) setPageError(err);
  };

  const handleResumeBot = async () => {
    setPageError(null);
    const res = await mutateBot({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "resume",
          botId: bot.id,
          expectedRevision: bot.revision,
        },
      },
    });
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) setPageError(err);
  };

  const handleStopRunningWork = async () => {
    setPageError(null);
    const res = await stopBot({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        botId: bot.id,
        hold: false,
      },
    });
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) setPageError(err);
  };

  const handleAcceptProposal = async () => {
    setPageError(null);
    const spacePatches: ReadonlyArray<SilanBotSpaceMembershipPatch> = (
      bot.proposal?.suggestedSpaceMemberships ?? []
    ).map((m) => ({
      spaceId: m.spaceId,
      role: m.role,
      access: m.access,
      maxHelpers: m.maxHelpers,
    }));
    const legacyPatches: ReadonlyArray<SilanBotMembershipPatch> = (
      bot.proposal?.suggestedMemberships ?? []
    ).map((m) => ({
      projectId: m.projectId,
      role: m.role,
      access: m.access,
      maxHelpers: m.maxHelpers,
    }));
    const res = await mutateBot({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "acceptProposal",
          botId: bot.id,
          expectedRevision: bot.revision,
          ...(spacePatches.length > 0 ? { spaceMemberships: spacePatches } : {}),
          ...(spacePatches.length === 0 && legacyPatches.length > 0
            ? { memberships: legacyPatches }
            : {}),
        },
      },
    });
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) setPageError(err);
  };

  const handleRejectProposal = async () => {
    setPageError(null);
    const res = await mutateBot({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "rejectProposal",
          botId: bot.id,
          expectedRevision: bot.revision,
        },
      },
    });
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) {
      setPageError(err);
      return;
    }
    void navigate({ to: "/bots", search: { environmentId } });
  };

  const handleRenameSubmit = async (
    nextName: string,
    nextSummary: string,
  ): Promise<string | null> => {
    if (nextName.trim().length === 0) return null;
    const res = await mutateBot({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "update",
          botId: bot.id,
          expectedRevision: bot.revision,
          name: nextName.trim(),
          ...(nextSummary.trim().length > 0 ? { summary: nextSummary.trim() } : {}),
        },
      },
    });
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) {
      return err;
    }
    handleDetailDialogOpenChange("rename", false);
    return null;
  };

  const handleArchiveBot = async () => {
    if (removingBot) return;
    setRemovingBot(true);
    setRemoveError(null);
    const res = await mutateBot({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "archive",
          botId: bot.id,
          expectedRevision: bot.revision,
        },
      },
    });
    setRemovingBot(false);
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) {
      setRemoveError(err);
      return;
    }
    setRemoveDialogOpen(false);
    void navigate({ to: "/bots", search: { environmentId } });
  };

  const handleSendDirectMessage = async () => {
    const trimmed = composerText.trim();
    if (!trimmed || sending) return;

    setSending(true);
    setComposerError(null);

    if (activeDirectAssignment) {
      const turnRes = await startThreadTurn({
        environmentId,
        input: {
          threadId: activeDirectAssignment.threadId,
          message: {
            messageId: newMessageId(),
            role: "user",
            text: trimmed,
            attachments: [],
          },
          runtimeMode:
            activeDirectAssignment.effectiveAccess === "readOnly"
              ? "approval-required"
              : "auto-accept-edits",
          interactionMode: "default",
        },
      });
      setSending(false);
      const err = extractBotCommandErrorMessage(turnRes, gt);
      if (err !== null) {
        setComposerError(err);
        return;
      }
      setComposerText("");
      return;
    }

    if (launchTarget.kind === "pureResearchOnly") {
      setSending(false);
      setComposerError(
        gt(
          '"{space}" has no mount yet. Add a mount to assign direct tasks here, or chat together with Silan in the space.',
          { space: launchTarget.spaceTitle },
        ),
      );
      return;
    }

    if (launchTarget.kind === "none") {
      setSending(false);
      setComposerError(gt("Add this Bot to a space with a mount before assigning a direct task."));
      return;
    }

    const res = await launchBotThread({
      environmentId,
      input:
        launchTarget.kind === "spaceMount"
          ? {
              commandId: SilanCommandId.make(randomUUID()),
              botId: bot.id,
              spaceId: launchTarget.spaceId,
              mountId: launchTarget.mountId,
              projectId: launchTarget.projectId,
              title: trimmed.slice(0, 72),
              initialMessage: trimmed,
              ...(launchTarget.alreadyMember ? {} : { autoJoinRole: "member" }),
            }
          : {
              commandId: SilanCommandId.make(randomUUID()),
              botId: bot.id,
              projectId: launchTarget.projectId,
              title: trimmed.slice(0, 72),
              initialMessage: trimmed,
              autoJoinRole: "member",
            },
    });
    setSending(false);
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) {
      setComposerError(err);
      return;
    }
    if (AsyncResult.isSuccess(res)) {
      setSelectedThreadKey(res.value.threadId);
    }
    setComposerText("");
  };

  const categoryName = categories.find((c) => c.id === bot.categoryId)?.name ?? null;
  const sourceBadge = formatBotSourceBadge(bot, gt);
  const combinedSourcePill = categoryName ? `${sourceBadge} · ${categoryName}` : sourceBadge;
  const reportsToLabel =
    bot.reportsTo.kind === "silan" ? "Silan" : (botsById.get(bot.reportsTo.botId)?.name ?? "Silan");
  const isPausedOrHeld = bot.holds.length > 0 || bot.lifecycle === "paused";
  const isActivelyRunning = bot.activity.state === "thinking" || bot.activity.state === "working";
  const tasksBadgeCount =
    activeAssignments.length > 0 ? activeAssignments.length : botAssignments.length;

  const renderMoreMenu = () => (
    <Menu>
      <MenuTrigger
        render={<Button size="icon-sm" variant="ghost-muted" aria-label={gt("More Bot actions")} />}
      >
        <EllipsisIcon className="size-4" />
      </MenuTrigger>
      <MenuPopup align="end">
        {isPausedOrHeld ? (
          <MenuItem onClick={() => void handleResumeBot()}>
            <PlayIcon className="size-4" />
            {gt("Resume", { $context: "silan bot delegation" })}
          </MenuItem>
        ) : (
          <MenuItem onClick={() => void handlePauseBot()}>
            <PauseIcon className="size-4" />
            {gt("Pause", { $context: "silan bot delegation" })}
          </MenuItem>
        )}
        {bot.tenancy === "temporary" ? (
          <MenuItem onClick={() => handleDetailDialogOpenChange("keep", true)}>
            <PlusIcon className="size-4" />
            {gt("Keep as permanent…")}
          </MenuItem>
        ) : null}
        <MenuItem onClick={() => handleDetailDialogOpenChange("rename", true)}>
          <NotebookPenIcon className="size-4" />
          {gt("Rename…")}
        </MenuItem>
        <MenuSeparator />
        <MenuItem variant="destructive" onClick={() => setRemoveDialogOpen(true)}>
          <Trash2Icon className="size-4" />
          {gt("Remove Bot…")}
        </MenuItem>
      </MenuPopup>
    </Menu>
  );

  const activeDirectSpaceMeta = activeDirectAssignment
    ? resolveAssignmentSpaceAndMount(activeDirectAssignment, spaces, projectNamesById)
    : null;

  return (
    <SidebarInset
      role="main"
      data-testid="silan-bot-profile-page"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      {/* Clean Topbar: Bot / {name} + overflow menu, zero folder/project capsules */}
      <WorkspacePageHeader electron={isElectron}>
        <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
            <Link
              to="/bots"
              search={{ environmentId }}
              className="hover:text-foreground hover:underline"
            >
              {gt("Bot")}
            </Link>
            <span className="opacity-60">/</span>
            <span className="truncate font-medium text-foreground">{bot.name}</span>
          </div>
          {bot.lifecycle !== "proposed" ? renderMoreMenu() : null}
        </div>
      </WorkspacePageHeader>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <ScrollArea className="min-h-0 flex-1">
          <div className="relative flex flex-col pt-3 pb-6">
            {/* Masthead + Joined Spaces Summary Strip */}
            <div data-silan-bot-lane="">
              <header className="flex flex-col gap-3.5 pb-4.5">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="flex min-w-0 flex-1 items-start gap-4">
                    <SilanBotAvatar
                      seed={bot.avatar.seed}
                      state={deriveBotAvatarRingState(bot)}
                      size={64}
                      alt={bot.name}
                    />
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <h1 data-silan-bot-name="" className="text-foreground">
                          {bot.name}
                        </h1>
                        <span data-silan-bot-src-pill="">{combinedSourcePill}</span>
                        {bot.tenancy === "temporary" && bot.lifecycle !== "proposed" ? (
                          <button
                            type="button"
                            onClick={() => handleDetailDialogOpenChange("keep", true)}
                            className="cursor-pointer rounded-md border border-primary/30 bg-primary/10 px-2 py-0.5 text-xs text-primary outline-none hover:bg-primary/15 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                          >
                            {gt("Keep as permanent…")}
                          </button>
                        ) : null}
                      </div>

                      <p className="text-sm leading-relaxed text-muted-foreground">{bot.summary}</p>

                      <div className="flex flex-wrap items-center gap-2.5 pt-0.5 text-xs text-muted-foreground">
                        <BotRunnerSelect
                          value={bot.defaultRunner}
                          entries={providerEntries}
                          disabled={updatingRunner}
                          ariaLabel={gt("Switch Bot runner")}
                          onChange={(nextRunner) => {
                            void handleUpdateRunner(nextRunner);
                          }}
                        />
                        <span>{gt("Reports to {lead}", { lead: reportsToLabel })}</span>
                        <span>·</span>
                        <span
                          className={cn(
                            isActivelyRunning || bot.activity.state === "needsYou"
                              ? "font-medium text-primary"
                              : "text-muted-foreground",
                          )}
                        >
                          {formatBotActivityShort(bot, gt)}
                        </span>
                      </div>
                      {runnerNotice ? (
                        <p
                          role="status"
                          data-testid="bot-masthead-runner-notice"
                          className="text-xs text-primary"
                        >
                          {runnerNotice}
                        </p>
                      ) : null}
                      {runnerUnavailableError ? (
                        <BotProviderUnavailableAlert notice={runnerUnavailableError} />
                      ) : null}
                    </div>
                  </div>

                  {/* Right CTA cluster matching ui-bot-nested.html */}
                  <div className="flex shrink-0 items-center gap-2">
                    {bot.lifecycle === "proposed" ? (
                      <>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => void handleRejectProposal()}
                        >
                          {gt("Dismiss", { $context: "silan bot proposal dismiss" })}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setCustomizeProposalOpen(true)}
                        >
                          {gt("Customize…")}
                        </Button>
                        <Button
                          size="sm"
                          variant="default"
                          onClick={() => void handleAcceptProposal()}
                        >
                          {gt("Create & enable")}
                        </Button>
                      </>
                    ) : (
                      <>
                        {isActivelyRunning ? (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => void handleStopRunningWork()}
                          >
                            <SquareIcon className="size-3.5" />
                            {gt("Stop", { $context: "silan stop action" })}
                          </Button>
                        ) : null}
                        <Button
                          size="sm"
                          variant="default"
                          onClick={() => {
                            setSelectedThreadKey(NEW_THREAD_SENTINEL);
                            if (activeTab !== "chat") {
                              setTab("chat");
                            }
                            setTimeout(() => composerRef.current?.focus(), 0);
                          }}
                        >
                          {gt("Assign task")}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setGroupDialogOpen(true)}
                        >
                          <UsersIcon className="size-3.5" />
                          {gt("Add to Group")}
                        </Button>
                      </>
                    )}
                  </div>
                </div>

                {/* Joined Spaces Summary Strip in Masthead */}
                <div data-silan-bot-joined-strip="" data-testid="bot-joined-spaces-strip">
                  <span className="me-0.5 text-xs whitespace-nowrap text-muted-foreground">
                    {gt("Joined spaces · {count}", { count: joinedSpaces.length })}
                  </span>

                  {joinedSpaces.length === 0 ? (
                    <span className="text-xs text-muted-foreground">
                      {gt("Not in any space yet")}
                    </span>
                  ) : (
                    joinedSpaces.map((space) => (
                      <Link
                        key={space.spaceId}
                        to="/spaces/$spaceId"
                        params={{ spaceId: space.spaceId }}
                        search={silanEnvironmentSearch(search.environmentId)}
                        data-silan-bot-space-chip={space.access === "readOnly" ? "ro" : ""}
                        className="cursor-pointer outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                      >
                        <SilanSpaceSeal space={space} size="xs" />
                        <span className="max-w-44 truncate">{space.title}</span>
                        <span data-role="">
                          {formatBotShortRoleBadge(space.role, space.access, gt)}
                        </span>
                      </Link>
                    ))
                  )}

                  {spaceLocked ? (
                    <button
                      type="button"
                      onClick={() => handleDetailDialogOpenChange("keep", true)}
                      className="ms-auto cursor-pointer text-xs font-medium text-primary hover:underline"
                    >
                      {gt("Locked to space · Keep as permanent")}
                    </button>
                  ) : unjoinedSpaces.length > 0 ? (
                    <Menu>
                      <MenuTrigger
                        render={
                          <button
                            type="button"
                            className="ms-auto cursor-pointer text-xs font-medium text-primary hover:underline"
                          />
                        }
                      >
                        {gt("+ Join space")}
                      </MenuTrigger>
                      <MenuPopup align="end">
                        {unjoinedSpaces.map((space) => (
                          <MenuItem
                            key={space.id}
                            onClick={() => void handleQuickJoinSpace(space.id)}
                          >
                            <SilanSpaceSeal space={space} size="xs" />
                            <span className="truncate">{space.title}</span>
                            {space.mounts.length === 0 ? (
                              <span className="ms-auto text-2xs text-muted-foreground">
                                {gt("0 mounts")}
                              </span>
                            ) : null}
                          </MenuItem>
                        ))}
                        <MenuSeparator />
                        <MenuItem onClick={() => setTab("access")}>
                          {gt("Manage spaces & permissions…")}
                        </MenuItem>
                      </MenuPopup>
                    </Menu>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setTab("access")}
                      className="ms-auto cursor-pointer text-xs font-medium text-primary hover:underline"
                    >
                      {gt("Spaces & permissions")}
                    </button>
                  )}
                </div>

                {/* Active Hold Banner */}
                {isPausedOrHeld ? (
                  <div
                    role="status"
                    data-testid="bot-hold-banner"
                    data-silan-bot-mist=""
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border px-4 py-3"
                  >
                    <div className="space-y-0.5">
                      <div className="text-xs font-medium text-foreground">
                        {bot.holds[0]
                          ? formatHoldHeadline(
                              bot.holds[0],
                              bot.budgetPolicy.maxConsecutiveFailures,
                              gt,
                            )
                          : gt("Paused", { $context: "silan status label" })}
                      </div>
                      {bot.holds[0]?.detail ? (
                        <p className="text-xs text-muted-foreground">{bot.holds[0].detail}</p>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-2">
                      {bot.holds[0]?.reason === "consecutiveFailures" && bot.holds[0].threadId ? (
                        <Link
                          to="/$environmentId/$threadId"
                          params={buildThreadRouteParams(
                            scopeThreadRef(environmentId, bot.holds[0].threadId),
                          )}
                          className="text-xs text-primary hover:underline"
                        >
                          {gt("Inspect last failure")}
                        </Link>
                      ) : null}
                      {bot.holds[0]?.reason === "budgetExceeded" ? (
                        <Button size="xs" variant="ghost" onClick={() => setTab("access")}>
                          {gt("Raise limit")}
                        </Button>
                      ) : null}
                      {bot.holds[0]?.reason === "boundaryViolation" ? (
                        <Button size="xs" variant="ghost" onClick={() => setTab("access")}>
                          {gt("Check permissions")}
                        </Button>
                      ) : null}
                      <Button size="xs" variant="outline" onClick={() => void handleResumeBot()}>
                        {gt("Resume", { $context: "silan bot delegation" })}
                      </Button>
                    </div>
                  </div>
                ) : null}

                {/* Pending Step-Up Decisions */}
                {botDecisions.map((decision) => (
                  <BotDecisionCard
                    key={decision.id}
                    environmentId={environmentId}
                    botName={bot.name}
                    decision={decision}
                  />
                ))}

                {pageError ? (
                  <p role="alert" className="text-xs text-destructive">
                    {pageError}
                  </p>
                ) : null}
              </header>
            </div>

            {/* 4 Underline Tabs Bar (full-width hairline, aligned inside lane) */}
            <div className="border-b border-border">
              <div data-silan-bot-lane="">
                <nav
                  role="tablist"
                  aria-label={gt("Bot sections")}
                  data-h-scroll-fade=""
                  className="flex items-center gap-6 overflow-x-auto"
                >
                  {(
                    [
                      { id: "chat", label: gt("Chat", { $context: "silan bot tab label" }) },
                      {
                        id: "tasks",
                        label:
                          tasksBadgeCount > 0
                            ? gt("Active work · {count}", { count: tasksBadgeCount })
                            : gt("Active work", { $context: "silan bot tab label" }),
                      },
                      { id: "skills", label: gt("Skills & notes") },
                      { id: "access", label: gt("Spaces & access") },
                    ] as const
                  ).map((tab) => {
                    const selected = activeTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={selected}
                        data-silan-bot-tab=""
                        data-active={selected ? "true" : undefined}
                        onClick={() => setTab(tab.id)}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </nav>
              </div>
            </div>

            {/* Tab Pane */}
            <div data-silan-bot-lane="" className="pt-5">
              {activeTab === "chat" ? (
                <div className="flex flex-col gap-5">
                  <div data-silan-bot-guard-note="">
                    {gt(
                      "Direct messages here stay visible to Silan as well; sensitive or cross-space actions still pass through each joined space's permission boundary and escalate to Silan or you.",
                    )}
                  </div>

                  {directAssignments.length > 1 ||
                  (directAssignments.length > 0 && effectiveThreadKey === NEW_THREAD_SENTINEL) ||
                  (!activeDirectAssignment && mountedJoinedSpaces.length > 1) ? (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      {directAssignments.length > 1 ||
                      (directAssignments.length > 0 &&
                        effectiveThreadKey === NEW_THREAD_SENTINEL) ? (
                        <div className="min-w-56">
                          <Select
                            value={effectiveThreadKey}
                            onValueChange={(nextKey) => {
                              if (nextKey) setSelectedThreadKey(nextKey);
                            }}
                          >
                            <SelectTrigger size="sm" aria-label={gt("Select Bot thread")}>
                              <SelectValue>
                                {effectiveThreadKey === NEW_THREAD_SENTINEL
                                  ? gt("+ Start a new task")
                                  : (shellsByThreadId.get(effectiveThreadKey as ThreadId)?.title ??
                                    activeDirectAssignment?.headline ??
                                    effectiveThreadKey)}
                              </SelectValue>
                            </SelectTrigger>
                            <SelectPopup>
                              <SelectItem value={NEW_THREAD_SENTINEL}>
                                {gt("+ Start a new task")}
                              </SelectItem>
                              {directAssignments.map((assignment) => {
                                const shell = shellsByThreadId.get(assignment.threadId);
                                return (
                                  <SelectItem key={assignment.threadId} value={assignment.threadId}>
                                    {shell?.title ?? assignment.headline ?? assignment.threadId}
                                  </SelectItem>
                                );
                              })}
                            </SelectPopup>
                          </Select>
                        </div>
                      ) : null}

                      {!activeDirectAssignment &&
                      mountedJoinedSpaces.length > 1 &&
                      launchTarget.kind === "spaceMount" ? (
                        <div className="flex items-center gap-2 text-xs text-muted-foreground">
                          <span>{gt("Target space")}</span>
                          <Select
                            value={launchTarget.spaceId}
                            onValueChange={(nextSpaceId) => {
                              if (nextSpaceId) {
                                setPreferredSpaceId(nextSpaceId as SilanSpaceId);
                              }
                            }}
                          >
                            <SelectTrigger size="sm" aria-label={gt("Target space")}>
                              <SelectValue>{launchTarget.spaceTitle}</SelectValue>
                            </SelectTrigger>
                            <SelectPopup>
                              {mountedJoinedSpaces.map((sp) => (
                                <SelectItem key={sp.spaceId} value={sp.spaceId}>
                                  {sp.title}
                                </SelectItem>
                              ))}
                            </SelectPopup>
                          </Select>
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {activeDirectAssignment ? (
                    <BotDirectThreadMessages
                      environmentId={environmentId}
                      threadId={activeDirectAssignment.threadId}
                      bot={bot}
                      spaceTitle={activeDirectSpaceMeta?.spaceTitle ?? null}
                      mountLabel={activeDirectSpaceMeta?.mountLabel ?? null}
                      branch={shellsByThreadId.get(activeDirectAssignment.threadId)?.branch ?? null}
                      cwd={
                        envProjects.find((p) => p.id === activeDirectAssignment.projectId)
                          ?.workspaceRoot
                      }
                    />
                  ) : dispatchReadiness.kind === "ready" ? (
                    <div className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
                      {launchTarget.kind === "spaceMount"
                        ? gt(
                            'Send a message below to assign a direct task to {name} in "{space}".',
                            {
                              name: bot.name,
                              space: launchTarget.spaceTitle,
                            },
                          )
                        : gt("Send a message below to assign a direct task to {name}.", {
                            name: bot.name,
                          })}
                    </div>
                  ) : null}
                </div>
              ) : activeTab === "tasks" ? (
                <div className="flex flex-col gap-5">
                  <section className="flex flex-col gap-2">
                    <h2 className="text-xs text-muted-foreground">
                      {gt("Running now · {count}", { count: activeAssignments.length })}
                    </h2>
                    {activeAssignments.length === 0 ? (
                      <p className="rounded-xl border border-dashed border-border p-4 text-xs text-muted-foreground">
                        {gt("Nothing running right now.")}
                      </p>
                    ) : (
                      activeAssignments.map((assignment) => {
                        const shell = shellsByThreadId.get(assignment.threadId);
                        const group = assignment.groupId
                          ? groupsById.get(assignment.groupId)
                          : undefined;
                        const meta = resolveAssignmentSpaceAndMount(
                          assignment,
                          spaces,
                          projectNamesById,
                        );
                        const roleAttr =
                          assignment.roleInTask === "lead"
                            ? "lead"
                            : assignment.roleInTask === "reviewer"
                              ? "ro"
                              : "";
                        const roleText =
                          assignment.roleInTask === "lead"
                            ? gt("Lead")
                            : assignment.roleInTask === "reviewer"
                              ? gt("Review")
                              : gt("Helping");
                        return (
                          <div key={assignment.threadId} data-silan-bot-work-row="">
                            <span data-silan-bot-role-tag={roleAttr}>{roleText}</span>
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-sm font-medium text-foreground">
                                {shell?.title ?? assignment.headline ?? assignment.threadId}
                              </div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                                {meta.spaceTitle ? <span>{meta.spaceTitle}</span> : null}
                                {meta.mountLabel ? (
                                  <>
                                    {meta.spaceTitle ? <span>·</span> : null}
                                    <span>
                                      {gt("Mount")}{" "}
                                      <span data-silan-mono="">{meta.mountLabel}</span>
                                    </span>
                                  </>
                                ) : null}
                                {shell?.branch ? (
                                  <>
                                    <span>·</span>
                                    <span
                                      data-silan-mono=""
                                      className="inline-flex items-center gap-1"
                                    >
                                      <GitBranchIcon className="size-3" />
                                      {shell.branch}
                                    </span>
                                  </>
                                ) : null}
                              </div>
                            </div>
                            <div className="flex items-center gap-3">
                              {group ? (
                                <Link
                                  to="/groups/$groupId"
                                  params={{ groupId: group.id }}
                                  search={{ environmentId }}
                                  className="text-xs font-medium text-primary hover:underline"
                                >
                                  {gt("Open Group")}
                                </Link>
                              ) : null}
                              <Link
                                to="/$environmentId/$threadId"
                                params={buildThreadRouteParams(
                                  scopeThreadRef(environmentId, assignment.threadId),
                                )}
                                className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                              >
                                {gt("Open thread")}
                                <ArrowUpRightIcon className="size-3" />
                              </Link>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </section>

                  <section className="flex flex-col gap-2">
                    <h2 className="text-xs text-muted-foreground">
                      {gt("Recently finished · {count}", { count: recentAssignments.length })}
                    </h2>
                    {recentAssignments.length === 0 ? (
                      <p className="rounded-xl border border-dashed border-border p-4 text-xs text-muted-foreground">
                        {gt("No completed tasks yet.")}
                      </p>
                    ) : (
                      recentAssignments.map((assignment) => {
                        const shell = shellsByThreadId.get(assignment.threadId);
                        const group = assignment.groupId
                          ? groupsById.get(assignment.groupId)
                          : undefined;
                        const meta = resolveAssignmentSpaceAndMount(
                          assignment,
                          spaces,
                          projectNamesById,
                        );
                        const roleAttr =
                          assignment.roleInTask === "lead"
                            ? "lead"
                            : assignment.roleInTask === "reviewer"
                              ? "ro"
                              : "";
                        const roleText =
                          assignment.roleInTask === "lead"
                            ? gt("Lead")
                            : assignment.roleInTask === "reviewer"
                              ? gt("Review")
                              : gt("Helping");
                        return (
                          <div key={assignment.threadId} data-silan-bot-work-row="done">
                            <span data-silan-bot-role-tag={roleAttr}>{roleText}</span>
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-sm font-medium text-foreground">
                                {shell?.title ?? assignment.headline ?? assignment.threadId}
                              </div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                                {meta.spaceTitle ? <span>{meta.spaceTitle}</span> : null}
                                {meta.mountLabel ? (
                                  <>
                                    {meta.spaceTitle ? <span>·</span> : null}
                                    <span>
                                      {gt("Mount")}{" "}
                                      <span data-silan-mono="">{meta.mountLabel}</span>
                                    </span>
                                  </>
                                ) : null}
                                {shell?.branch ? (
                                  <>
                                    <span>·</span>
                                    <span
                                      data-silan-mono=""
                                      className="inline-flex items-center gap-1"
                                    >
                                      <GitBranchIcon className="size-3" />
                                      {shell.branch}
                                    </span>
                                  </>
                                ) : null}
                              </div>
                            </div>
                            <div className="flex items-center gap-3">
                              {group ? (
                                <Link
                                  to="/groups/$groupId"
                                  params={{ groupId: group.id }}
                                  search={{ environmentId }}
                                  className="text-xs text-muted-foreground hover:text-foreground hover:underline"
                                >
                                  {gt("Open Group")}
                                </Link>
                              ) : null}
                              <Link
                                to="/$environmentId/$threadId"
                                params={buildThreadRouteParams(
                                  scopeThreadRef(environmentId, assignment.threadId),
                                )}
                                className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                              >
                                {gt("Open thread")}
                                <ArrowUpRightIcon className="size-3" />
                              </Link>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </section>
                </div>
              ) : activeTab === "skills" ? (
                <BotSkillsAndNotesTab
                  environmentId={environmentId}
                  explicitEnvironmentId={search.environmentId}
                  bot={bot}
                />
              ) : (
                <BotSpacesAndPermissionsTab
                  environmentId={environmentId}
                  bot={bot}
                  spaces={spaces}
                  joinedSpaces={joinedSpaces}
                  providerEntries={providerEntries}
                  updatingRunner={updatingRunner}
                  runnerNotice={runnerNotice}
                  runnerUnavailableError={runnerUnavailableError}
                  onUpdateRunner={handleUpdateRunner}
                  onResumeBot={handleResumeBot}
                  onPauseBot={handlePauseBot}
                  onOpenKeepDialog={() => handleDetailDialogOpenChange("keep", true)}
                />
              )}
            </div>
          </div>
        </ScrollArea>

        {/* Direct 1:1 Pill Composer or Guidance Card on Chat Tab */}
        {activeTab === "chat" && bot.lifecycle !== "proposed" ? (
          <div className="shrink-0 bg-background pb-4 sm:pb-6">
            <div data-silan-bot-lane="">
              {dispatchReadiness.kind === "needsMount" ? (
                <div
                  data-silan-bot-mist=""
                  data-testid="bot-direct-dispatch-guidance"
                  className="flex flex-col gap-3 rounded-xl p-4"
                >
                  <p className="text-sm text-foreground">
                    {gt(
                      '"{space}" has no mount yet. Add a mount to assign direct tasks to {name} here, or chat together with Silan in the space.',
                      { space: dispatchReadiness.spaceTitle, name: bot.name },
                    )}
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      variant="default"
                      onClick={() =>
                        void navigate({
                          to: "/spaces/$spaceId",
                          params: { spaceId: dispatchReadiness.spaceId },
                          search: {
                            ...silanEnvironmentSearch(search.environmentId),
                            dialog: "mount",
                          },
                        })
                      }
                    >
                      {gt("Add a mount to this space")}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() =>
                        void navigate({
                          to: "/spaces/$spaceId",
                          params: { spaceId: dispatchReadiness.spaceId },
                          search: {
                            ...silanEnvironmentSearch(search.environmentId),
                            tab: "topics",
                          },
                        })
                      }
                    >
                      {gt("Chat with Silan in this space")}
                    </Button>
                  </div>
                </div>
              ) : dispatchReadiness.kind === "needsSpace" ? (
                <div
                  data-silan-bot-mist=""
                  data-testid="bot-direct-dispatch-guidance"
                  className="flex flex-col gap-3 rounded-xl p-4"
                >
                  <p className="text-sm text-foreground">
                    {gt(
                      '"{name}" is not in a mounted space yet. Add it to a space with a mount to assign direct tasks, or chat with Silan.',
                      { name: bot.name },
                    )}
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button size="sm" variant="default" onClick={() => setTab("access")}>
                      {gt("Spaces & permissions")}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() =>
                        void navigate({
                          to: "/",
                          search: silanHomeSearch({
                            explicitEnvironmentId: search.environmentId,
                          }),
                        })
                      }
                    >
                      {gt("Chat with Silan")}
                    </Button>
                  </div>
                </div>
              ) : (
                <>
                  {composerError ? (
                    <p role="alert" className="mb-2 text-xs text-destructive">
                      {composerError}
                    </p>
                  ) : null}
                  <SilanComposerBox
                    textareaRef={composerRef}
                    disabled={isPausedOrHeld}
                    value={composerText}
                    onChange={(next) => {
                      setComposerText(next);
                      if (composerError !== null) setComposerError(null);
                    }}
                    onSubmit={() => {
                      void handleSendDirectMessage();
                    }}
                    placeholder={
                      isPausedOrHeld
                        ? gt("Resume delegation before assigning new tasks…")
                        : gt("Send a task or message to {name}…", {
                            name: bot.name,
                          })
                    }
                    ariaLabel={gt("Send a task or message to {name}…", {
                      name: bot.name,
                    })}
                    submitLabel={gt("Send to Bot")}
                    busy={sending}
                    sendDisabled={sending || isPausedOrHeld || composerText.trim().length === 0}
                  />
                </>
              )}
            </div>
          </div>
        ) : null}
      </div>

      {/* Controlled Dialogs */}
      {groupDialogOpen ? (
        <CreateGroupDialog
          open
          onOpenChange={setGroupDialogOpen}
          environmentId={environmentId}
          bots={(roster?.bots ?? []).filter((candidate) => candidate.lifecycle === "active")}
          initialMemberBotId={bot.id}
          initialSpaceId={joinedSpaces[0]?.spaceId ?? null}
        />
      ) : null}

      {keepDialogOpen ? (
        <KeepTemporaryBotDialog
          open
          onOpenChange={(nextOpen) => handleDetailDialogOpenChange("keep", nextOpen)}
          environmentId={environmentId}
          bot={bot}
          categories={categories}
        />
      ) : null}

      {customizeProposalOpen && bot.lifecycle === "proposed" ? (
        <CreateBotDialog
          open
          onOpenChange={setCustomizeProposalOpen}
          environmentId={environmentId}
          categories={categories}
          providerEntries={providerEntries}
          proposalBot={bot}
        />
      ) : null}

      {renameDialogOpen ? (
        <BotRenameDialog
          key={`${bot.id}:${bot.revision}`}
          initialName={bot.name}
          initialSummary={bot.summary}
          onOpenChange={(nextOpen) => handleDetailDialogOpenChange("rename", nextOpen)}
          onSubmit={handleRenameSubmit}
        />
      ) : null}

      <Dialog
        open={removeDialogOpen}
        onOpenChange={(nextOpen) => {
          setRemoveDialogOpen(nextOpen);
          if (!nextOpen) setRemoveError(null);
        }}
      >
        <DialogPopup className="max-w-110">
          <DialogHeader>
            <DialogTitle>
              <span data-silan-display="">{gt('Remove "{name}"?', { name: bot.name })}</span>
            </DialogTitle>
            <DialogDescription>
              {gt(
                "Removing archives this Bot from your active roster. Its past threads, branches, and skill notes stay intact.",
              )}
            </DialogDescription>
          </DialogHeader>
          {removeError ? (
            <DialogPanel>
              <p role="alert" className="text-xs text-destructive">
                {removeError}
              </p>
            </DialogPanel>
          ) : null}
          <DialogFooter>
            <Button
              variant="ghost"
              disabled={removingBot}
              onClick={() => {
                setRemoveDialogOpen(false);
                setRemoveError(null);
              }}
            >
              {gt("Cancel")}
            </Button>
            <Button
              variant="destructive"
              disabled={removingBot}
              onClick={() => void handleArchiveBot()}
            >
              {gt("Remove Bot")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </SidebarInset>
  );
}
