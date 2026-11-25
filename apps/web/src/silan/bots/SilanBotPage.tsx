import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { CommandId, type EnvironmentId, type ProjectId, type ThreadId } from "@t3tools/contracts";
import type {
  SilanBotAssignAuthority,
  SilanBotDecision,
  SilanBotHold,
  SilanBotProjectRole,
  SilanBotRosterEntry,
  SilanBotRunner,
  SilanBotThreadAssignment,
} from "@t3tools/contracts/silan/bots";
import {
  SilanNoteBlockId,
  type SilanNoteBlock,
  type SilanNoteBlockData,
} from "@t3tools/contracts/silan/notes";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import { BLOCK_ORDER_STEP, createBlock } from "@t3tools/notes/core/block-tree";
import { Link, useNavigate } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import {
  ArrowUpRightIcon,
  EllipsisIcon,
  GitBranchIcon,
  NotebookPenIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  ShieldAlertIcon,
  SquareIcon,
  Trash2Icon,
  UsersIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import ChatMarkdown from "../../components/ChatMarkdown";
import { silanEnvironmentSelectionAtom } from "../shell/silanShellState";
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
import { Kbd } from "../../components/ui/kbd";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../components/ui/menu";
import { ScrollArea } from "../../components/ui/scroll-area";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { SidebarInset } from "../../components/ui/sidebar";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { isElectron } from "../../env";
import { cn, newMessageId, randomUUID } from "../../lib/utils";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { useRightPanelStore } from "../../rightPanelStore";
import { useProjects, useThreadShells, useThreadVisibleTurnItems } from "../../state/entities";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { silan } from "../../state/silan";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { buildThreadRouteParams } from "../../threadRoutes";
import {
  CreateBotDialog,
  KeepTemporaryBotDialog,
  formatBotActivityShort,
  formatBotRoleLabel,
  formatBotSourceBadge,
} from "./BotFlows";
import {
  extractBotCommandErrorMessage,
  silanBots,
  useBotSkillNote,
  useSilanBotWorkspace,
} from "./botOperations";
import {
  deriveBotAvatarRingState,
  stripBotGuidancePrefix,
  type BotDetailSearch,
  type BotDetailTab,
} from "./botState.logic";
import { SilanComposerBox, SilanProjectPickerChip } from "../../components/silan/SilanComposerBox";
import { BotRunnerSelect, SilanBotAvatar, SilanCornerCalmFlower } from "./SilanBotAvatar";
import { CreateGroupDialog, formatGroupMemberRoleBadge } from "./SilanGroupPage";

const emptyProvidersAtom = Atom.make<ReadonlyArray<never>>([]);
const NEW_THREAD_SENTINEL = "__new_bot_thread__";

function isThreadRunning(status: string): boolean {
  return (
    status === "preparing" || status === "queued" || status === "starting" || status === "running"
  );
}

function extractInlineSegmentText(node: unknown): string {
  if (typeof node === "string") return node;
  if (!node || typeof node !== "object") return "";
  const record = node as Record<string, unknown>;
  if (typeof record.text === "string") return record.text;
  if (typeof record.label === "string") return record.label;
  if (Array.isArray(record.content)) {
    return record.content.map(extractInlineSegmentText).join("");
  }
  return "";
}

function extractBlockPlainText(block: SilanNoteBlockData): string {
  return block.content.map(extractInlineSegmentText).join("").trim();
}

function formatHoldHeadline(
  hold: SilanBotHold,
  maxFailures: number,
  gt: (text: string, vars?: Record<string, unknown>) => string,
): string {
  switch (hold.reason) {
    case "manual":
      return gt("You paused incoming tasks");
    case "consecutiveFailures":
      return gt("Auto-paused after {count} consecutive failures", { count: maxFailures });
    case "budgetExceeded":
      return gt("Auto-paused at daily spending limit");
    case "boundaryViolation":
      return gt("Stopped at a permission boundary: waiting for your review");
  }
}

function BotDecisionStepUpCard({
  environmentId,
  botName,
  decision,
}: {
  readonly environmentId: EnvironmentId;
  readonly botName: string;
  readonly decision: SilanBotDecision;
}) {
  const gt = useGT();
  const decide = useAtomCommand(silanBots.decideBotRequest, { reportFailure: false });
  const [submitting, setSubmitting] = useState(false);

  const handleVerdict = async (verdict: "approve" | "deny") => {
    if (submitting) return;
    setSubmitting(true);
    await decide({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        decisionId: decision.id,
        decision: verdict,
      },
    });
    setSubmitting(false);
  };

  return (
    <div
      tabIndex={0}
      data-testid={`bot-decision-card-${decision.id}`}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          void handleVerdict("deny");
        } else if (event.key === "Enter") {
          event.preventDefault();
          void handleVerdict("approve");
        }
      }}
      className="flex flex-col gap-2.5 rounded-xl border border-warning/50 bg-warning/8 p-4 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-warning-foreground">
          <ShieldAlertIcon className="size-3.5" />
          {gt("Needs your OK · {name}", { name: botName })}
        </span>
        <span data-silan-mono="" className="text-2xs text-muted-foreground">
          {formatDayAwareTimestamp(decision.createdAt, "locale")}
        </span>
      </div>
      <p className="text-sm text-foreground">{decision.prompt}</p>
      {decision.reason ? <p className="text-xs text-muted-foreground">{decision.reason}</p> : null}
      <div className="flex items-center justify-end gap-2 pt-1">
        <Button
          size="xs"
          variant="outline"
          disabled={submitting}
          onClick={() => void handleVerdict("deny")}
        >
          {gt("Deny", { $context: "silan decision deny" })}
          <Kbd>Esc</Kbd>
        </Button>
        <Button
          size="xs"
          variant="default"
          disabled={submitting}
          onClick={() => void handleVerdict("approve")}
        >
          {gt("Allow")}
          <Kbd>⏎</Kbd>
        </Button>
      </div>
    </div>
  );
}

function BotDirectThreadMessages({
  environmentId,
  threadId,
  bot,
  branch,
  cwd,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly bot: SilanBotRosterEntry;
  readonly branch: string | null;
  readonly cwd: string | undefined;
}) {
  const gt = useGT();
  const threadRef = scopeThreadRef(environmentId, threadId);
  const turnItems = useThreadVisibleTurnItems(threadRef);
  const threadParams = buildThreadRouteParams(threadRef);

  return (
    <div className="flex flex-col gap-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-secondary/25 px-3 py-2 text-xs text-muted-foreground">
        <div className="flex items-center gap-2">
          {branch ? (
            <span data-silan-mono="" className="inline-flex items-center gap-1 text-foreground/85">
              <GitBranchIcon className="size-3.5" />
              {branch}
            </span>
          ) : (
            <span>{gt("Direct task thread")}</span>
          )}
        </div>
        <Link
          to="/$environmentId/$threadId"
          params={threadParams}
          className="inline-flex items-center gap-1 text-primary hover:underline"
        >
          {gt("Open full thread view")}
          <ArrowUpRightIcon className="size-3" />
        </Link>
      </div>

      {turnItems.length === 0 ? (
        <p className="py-6 text-center text-xs text-muted-foreground">
          {gt("Waiting for first turn output…")}
        </p>
      ) : (
        <div className="flex flex-col gap-4">
          {turnItems.map((projected) => {
            const item = projected.item;
            if (item.type === "user_message") {
              return (
                <div
                  key={item.id}
                  className="ml-auto max-w-[82%] rounded-2xl bg-accent/12 px-4 py-2.5 text-sm text-foreground"
                >
                  <p className="whitespace-pre-wrap">{stripBotGuidancePrefix(item.text)}</p>
                </div>
              );
            }
            if (item.type === "assistant_message") {
              return (
                <div key={item.id} className="flex items-start gap-3">
                  <SilanBotAvatar
                    seed={bot.avatar.seed}
                    state={deriveBotAvatarRingState(bot)}
                    size={28}
                    alt={bot.name}
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <span data-silan-display="" className="text-xs font-medium text-foreground">
                      {bot.name}
                    </span>
                    <div className="text-sm text-foreground">
                      <ChatMarkdown text={item.text} cwd={cwd} />
                    </div>
                  </div>
                </div>
              );
            }
            if (item.type === "checkpoint" && item.files.length > 0) {
              return (
                <div
                  key={item.id}
                  data-silan-mono=""
                  className="rounded-lg border border-border/70 bg-secondary/30 px-3 py-2 text-xs text-muted-foreground"
                >
                  {gt("Checkpoint · {count} file(s) changed", { count: item.files.length })}
                </div>
              );
            }
            return null;
          })}
        </div>
      )}
    </div>
  );
}

function BotSkillsAndNotesTab({
  environmentId,
  bot,
  botsById,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: SilanBotRosterEntry;
  readonly botsById: ReadonlyMap<string, SilanBotRosterEntry>;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const updateNotesPanel = useRightPanelStore((store) => store.updateSilanNotesPanel);
  const noteQuery = useBotSkillNote(environmentId, bot.skillNoteId);
  const mutateBot = useAtomCommand(silanBots.mutateBot, { reportFailure: false });
  const mutateNotes = useAtomCommand(silan.notes.mutate, { reportFailure: false });

  const [newRuleText, setNewRuleText] = useState("");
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
    updateNotesPanel(environmentId, { pageId: bot.skillNoteId });
    void navigate({
      to: "/notes",
      search: { environmentId },
    });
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
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/80 bg-card p-4">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <NotebookPenIcon className="size-4 text-primary" />
            <h3 data-silan-display="" className="text-sm font-medium text-foreground">
              {noteQuery.data?.page.title ||
                gt("{name} · Skills & field notes", { name: bot.name })}
            </h3>
          </div>
          <p className="text-xs text-muted-foreground">
            {gt(
              "A live Silan Note read before every task. Your entries stay plain; Bot self-notes carry a gray rule and Silan's additions carry an ochre rule.",
            )}
          </p>
        </div>

        {bot.skillNoteId ? (
          <Button size="xs" variant="outline" onClick={handleOpenInNotes}>
            {gt("Open in Notes")}
            <ArrowUpRightIcon className="size-3.5" />
          </Button>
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

      {bot.instructions.trim().length > 0 ? (
        <div className="rounded-xl border border-border/70 bg-secondary/20 p-4">
          <div className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">
            {gt("Standing instructions")}
          </div>
          <p className="mt-1.5 whitespace-pre-wrap text-sm text-foreground">{bot.instructions}</p>
        </div>
      ) : null}

      {noteQuery.isPending && blocks.length === 0 ? (
        <p className="text-sm text-muted-foreground">{gt("Loading skill note…")}</p>
      ) : blocks.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
          {gt(
            "No skill entries recorded yet. Add working rules below, or let this Bot jot lessons down as it finishes tasks.",
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-5">
          {blocks.map((block) => {
            const text = extractBlockPlainText(block.data);
            if (!text && block.data.kind !== "divider") return null;
            if (block.data.kind === "divider") {
              return <hr key={block.id} className="border-border/60" />;
            }

            const isBotAuthored = block.botAuthorId !== undefined;
            const isSilanAuthored = !isBotAuthored && block.updatedBy.actor === "silan";
            const authorBotName = block.botAuthorId
              ? (botsById.get(block.botAuthorId)?.name ?? bot.name)
              : bot.name;

            const isHeading =
              block.data.kind === "heading1" ||
              block.data.kind === "heading2" ||
              block.data.kind === "heading3";
            return (
              <div
                key={block.id}
                data-silan-note-origin={
                  isBotAuthored ? "bot" : isSilanAuthored ? "silan" : undefined
                }
                className="py-0.5 text-sm text-foreground"
              >
                <p
                  data-silan-display={isHeading ? "" : undefined}
                  className={cn(isHeading ? "font-medium" : "")}
                >
                  {block.data.kind === "bullet" ? `• ${text}` : text}
                </p>
                {isBotAuthored ? (
                  <p className="mt-0.5 text-2xs text-muted-foreground">
                    {gt("{bot} added from its own run", { bot: authorBotName })}
                  </p>
                ) : isSilanAuthored ? (
                  <p className="mt-0.5 text-2xs text-warning-foreground">{gt("Added by Silan")}</p>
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
            if (event.key === "Enter") {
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

function BotAccessAndHoldsTab({
  environmentId,
  bot,
  providerEntries,
  onUpdateRunner,
  onResumeBot,
  onPauseBot,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: SilanBotRosterEntry;
  readonly providerEntries: ReturnType<typeof deriveProviderInstanceEntries>;
  readonly onUpdateRunner: (runner: SilanBotRunner) => Promise<void>;
  readonly onResumeBot: () => Promise<void>;
  readonly onPauseBot: () => Promise<void>;
}) {
  const gt = useGT();
  const allProjects = useProjects();
  const envProjects = allProjects.filter((p) => p.environmentId === environmentId);

  const setProjectGovernance = useAtomCommand(silanBots.setProjectGovernance, {
    reportFailure: false,
  });
  const mutateBot = useAtomCommand(silanBots.mutateBot, { reportFailure: false });

  const [joinProjectId, setJoinProjectId] = useState<string>("");
  const [joinRole, setJoinRole] = useState<SilanBotProjectRole>("member");
  const [dailyLimitDraft, setDailyLimitDraft] = useState<string>(
    bot.budgetPolicy.dailyCostUsdLimit !== undefined
      ? String(bot.budgetPolicy.dailyCostUsdLimit)
      : "",
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const unjoinedProjects = envProjects.filter(
    (project) => !bot.memberships.some((m) => m.projectId === project.id),
  );

  const handleUpsertMembership = async (
    projectId: ProjectId,
    role: SilanBotProjectRole,
    whoCanAssign?: SilanBotAssignAuthority,
  ) => {
    setErrorMessage(null);
    const res = await setProjectGovernance({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        projectId,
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

  const handleRemoveMembership = async (projectId: ProjectId) => {
    setErrorMessage(null);
    const res = await setProjectGovernance({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        projectId,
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
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-5">
        <div>
          <h3 data-silan-display="" className="text-sm font-medium text-foreground">
            {gt("Project memberships & delegation bounds")}
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {gt(
              "A Bot can only touch projects listed here. Reviewers are strictly read-only, and helpers never exceed the parent task's permission ceiling.",
            )}
          </p>
        </div>

        {bot.memberships.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border px-3 py-3 text-xs text-muted-foreground">
            {gt("Not assigned to any project yet.")}
          </p>
        ) : (
          <div className="flex flex-col gap-2.5">
            {bot.memberships.map((membership) => {
              const project = envProjects.find((p) => p.id === membership.projectId);
              return (
                <div
                  key={membership.projectId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/75 bg-background p-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium text-foreground">
                        {project?.title ?? membership.projectId}
                      </span>
                      <span
                        data-silan-mono=""
                        className="rounded bg-secondary px-1.5 py-0.5 text-2xs text-muted-foreground"
                      >
                        {membership.access === "readOnly" ? gt("read-only") : gt("worktree-write")}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Select
                      value={membership.role}
                      onValueChange={(nextRole) => {
                        if (
                          nextRole === "lead" ||
                          nextRole === "member" ||
                          nextRole === "reviewer"
                        ) {
                          void handleUpsertMembership(
                            membership.projectId,
                            nextRole,
                            membership.whoCanAssign,
                          );
                        }
                      }}
                    >
                      <SelectTrigger size="sm" className="w-44">
                        <SelectValue>{formatBotRoleLabel(membership.role, gt)}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        <SelectItem value="lead">{gt("Lead")}</SelectItem>
                        <SelectItem value="member">{gt("Member (isolated worktree)")}</SelectItem>
                        <SelectItem value="reviewer">{gt("Reviewer (read-only)")}</SelectItem>
                      </SelectPopup>
                    </Select>

                    <Select
                      value={membership.whoCanAssign}
                      onValueChange={(nextAuth) => {
                        if (nextAuth === "silanOnly" || nextAuth === "projectLead") {
                          void handleUpsertMembership(
                            membership.projectId,
                            membership.role,
                            nextAuth,
                          );
                        }
                      }}
                    >
                      <SelectTrigger size="sm" className="w-44">
                        <SelectValue>
                          {membership.whoCanAssign === "projectLead"
                            ? gt("Project lead may assign")
                            : gt("You & Silan only")}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        <SelectItem value="silanOnly">{gt("You & Silan only")}</SelectItem>
                        <SelectItem value="projectLead">{gt("Project lead may assign")}</SelectItem>
                      </SelectPopup>
                    </Select>

                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => void handleRemoveMembership(membership.projectId)}
                    >
                      {gt("Remove")}
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {unjoinedProjects.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-3">
            <div className="min-w-44 flex-1">
              <Select value={joinProjectId} onValueChange={(val) => setJoinProjectId(val ?? "")}>
                <SelectTrigger size="sm" aria-label={gt("Add project access")}>
                  <SelectValue>
                    {joinProjectId
                      ? (unjoinedProjects.find((p) => p.id === joinProjectId)?.title ??
                        joinProjectId)
                      : gt("+ Add project access…")}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {unjoinedProjects.map((project) => (
                    <SelectItem key={project.id} value={project.id}>
                      {project.title}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
            <Select
              value={joinRole}
              onValueChange={(val) => {
                if (val === "lead" || val === "member" || val === "reviewer") {
                  setJoinRole(val);
                }
              }}
            >
              <SelectTrigger size="sm" className="w-44">
                <SelectValue>{formatBotRoleLabel(joinRole, gt)}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="lead">{gt("Lead")}</SelectItem>
                <SelectItem value="member">{gt("Member (isolated worktree)")}</SelectItem>
                <SelectItem value="reviewer">{gt("Reviewer (read-only)")}</SelectItem>
              </SelectPopup>
            </Select>
            <Button
              size="xs"
              variant="outline"
              disabled={!joinProjectId}
              onClick={() => {
                if (!joinProjectId) return;
                const pid = joinProjectId as ProjectId;
                setJoinProjectId("");
                void handleUpsertMembership(pid, joinRole);
              }}
            >
              {gt("Grant access")}
            </Button>
          </div>
        ) : null}
      </section>

      <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <h3 data-silan-display="" className="text-sm font-medium text-foreground">
              {gt("Runner & model")}
            </h3>
            <p className="text-xs text-muted-foreground">
              {gt(
                "Switching provider or model preserves this Bot's identity, skill note, and project roles.",
              )}
            </p>
          </div>
          <BotRunnerSelect
            value={bot.defaultRunner}
            entries={providerEntries}
            ariaLabel={gt("Default provider & model")}
            onChange={(nextRunner) => {
              void onUpdateRunner(nextRunner);
            }}
          />
        </div>
      </section>

      <section className="flex flex-col gap-4 rounded-xl border border-border bg-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 data-silan-display="" className="text-sm font-medium text-foreground">
              {gt("Auto-holds & safety brakes")}
            </h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {gt(
                "When a limit trips, the Bot stops taking new tasks until you review and resume it.",
              )}
            </p>
          </div>
          {bot.holds.length > 0 || bot.lifecycle === "paused" ? (
            <Button size="xs" variant="outline" onClick={() => void onResumeBot()}>
              <PlayIcon className="size-3.5" />
              {gt("Resume Bot")}
            </Button>
          ) : (
            <Button size="xs" variant="outline" onClick={() => void onPauseBot()}>
              <PauseIcon className="size-3.5" />
              {gt("Pause incoming tasks")}
            </Button>
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="flex items-center justify-between rounded-lg border border-border/70 p-3">
            <div>
              <div className="text-xs font-medium text-foreground">
                {gt("Consecutive failure brake")}
              </div>
              <div className="text-2xs text-muted-foreground">
                {gt("Pause after repeated failed runs")}
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <Button
                size="icon-xs"
                variant="outline"
                disabled={bot.budgetPolicy.maxConsecutiveFailures <= 1}
                aria-label={gt("Decrease failure limit")}
                onClick={() =>
                  void handleSaveBudget(
                    bot.budgetPolicy.maxConsecutiveFailures - 1,
                    bot.budgetPolicy.dailyCostUsdLimit,
                  )
                }
              >
                -
              </Button>
              <span data-silan-mono="" className="w-7 text-center text-xs">
                {bot.budgetPolicy.maxConsecutiveFailures}
              </span>
              <Button
                size="icon-xs"
                variant="outline"
                disabled={bot.budgetPolicy.maxConsecutiveFailures >= 10}
                aria-label={gt("Increase failure limit")}
                onClick={() =>
                  void handleSaveBudget(
                    bot.budgetPolicy.maxConsecutiveFailures + 1,
                    bot.budgetPolicy.dailyCostUsdLimit,
                  )
                }
              >
                +
              </Button>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 rounded-lg border border-border/70 p-3">
            <div>
              <div className="text-xs font-medium text-foreground">
                {gt("Daily spend cap (USD)")}
              </div>
              <div className="text-2xs text-muted-foreground">
                {gt("Leave blank for no daily cap")}
              </div>
            </div>
            <div className="flex w-28 items-center gap-1.5">
              <Input
                size="sm"
                type="number"
                min="1"
                step="1"
                value={dailyLimitDraft}
                aria-label={gt("Daily spend cap (USD)")}
                placeholder={gt("None")}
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

        {errorMessage ? (
          <p role="alert" className="text-xs text-destructive">
            {errorMessage}
          </p>
        ) : null}
      </section>
    </div>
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
  const rawProviders = useAtomValue(
    environmentId === null ? emptyProvidersAtom : providersIgnoringCheckedAtAtom(environmentId),
  );
  const providerEntries = deriveProviderInstanceEntries(rawProviders);
  const allProjects = useProjects();
  const threadShells = useThreadShells(environmentId !== null);

  const mutateBot = useAtomCommand(silanBots.mutateBot, { reportFailure: false });
  const launchBotThread = useAtomCommand(silanBots.launchBotThread, { reportFailure: false });
  const stopBot = useAtomCommand(silanBots.stopBot, { reportFailure: false });
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });

  const activeTab: BotDetailTab = search.tab ?? "chat";
  const [selectedThreadKey, setSelectedThreadKey] = useState<string>("");
  const [selectedProjectId, setSelectedProjectId] = useState<string>("");
  const [composerText, setComposerText] = useState<string>("");
  const [sending, setSending] = useState<boolean>(false);
  const [pageError, setPageError] = useState<string | null>(null);
  const [groupDialogOpen, setGroupDialogOpen] = useState<boolean>(false);
  const [keepDialogOpen, setKeepDialogOpen] = useState<boolean>(search.dialog === "keep");
  const [renameDialogOpen, setRenameDialogOpen] = useState<boolean>(search.dialog === "rename");
  const [removeDialogOpen, setRemoveDialogOpen] = useState<boolean>(false);
  const [customizeProposalOpen, setCustomizeProposalOpen] = useState<boolean>(false);
  const [renameDraft, setRenameDraft] = useState<string>("");
  const [renameSummaryDraft, setRenameSummaryDraft] = useState<string>("");
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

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
                ? gt("Choose an environment for Silan.")
                : gt("Connecting to Silan…")}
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

  const defaultProjectId = bot.memberships[0]?.projectId ?? envProjects[0]?.id ?? "";
  const effectiveProjectId = selectedProjectId || defaultProjectId;

  const setTab = (nextTab: BotDetailTab) => {
    void navigate({
      to: "/bots/$botId",
      params: { botId: bot.id },
      search: { environmentId, tab: nextTab },
      replace: true,
    });
  };

  const handleUpdateRunner = async (nextRunner: SilanBotRunner) => {
    setPageError(null);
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
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) setPageError(err);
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
    const res = await mutateBot({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "acceptProposal",
          botId: bot.id,
          expectedRevision: bot.revision,
          memberships: (bot.proposal?.suggestedMemberships ?? []).map((m) => ({
            projectId: m.projectId,
            role: m.role,
            access: m.access,
            maxHelpers: m.maxHelpers,
          })),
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

  const handleRenameSubmit = async () => {
    if (renameDraft.trim().length === 0) return;
    setPageError(null);
    const res = await mutateBot({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "update",
          botId: bot.id,
          expectedRevision: bot.revision,
          name: renameDraft.trim(),
          ...(renameSummaryDraft.trim().length > 0 ? { summary: renameSummaryDraft.trim() } : {}),
        },
      },
    });
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) {
      setPageError(err);
      return;
    }
    setRenameDialogOpen(false);
  };

  const handleArchiveBot = async () => {
    setPageError(null);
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
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) {
      setPageError(err);
      return;
    }
    setRemoveDialogOpen(false);
    void navigate({ to: "/bots", search: { environmentId } });
  };

  const handleSendDirectMessage = async () => {
    const trimmed = composerText.trim();
    if (!trimmed || sending) return;

    setSending(true);
    setPageError(null);

    if (activeDirectAssignment) {
      await startThreadTurn({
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
      setComposerText("");
      return;
    }

    if (!effectiveProjectId) {
      setSending(false);
      setPageError(gt("Create or select a project before assigning a task to this Bot."));
      return;
    }

    const targetPid = effectiveProjectId as ProjectId;
    const existingMembership = bot.memberships.find((m) => m.projectId === targetPid);
    const res = await launchBotThread({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        botId: bot.id,
        projectId: targetPid,
        title: trimmed.slice(0, 72),
        initialMessage: trimmed,
        ...(existingMembership ? {} : { autoJoinRole: "member" }),
      },
    });
    setSending(false);
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) {
      setPageError(err);
      return;
    }
    if (AsyncResult.isSuccess(res)) {
      setSelectedThreadKey(res.value.threadId);
    }
    setComposerText("");
  };

  const categoryName = categories.find((c) => c.id === bot.categoryId)?.name ?? null;
  const reportsToLabel =
    bot.reportsTo.kind === "silan" ? "Silan" : (botsById.get(bot.reportsTo.botId)?.name ?? "Silan");
  const isPausedOrHeld = bot.holds.length > 0 || bot.lifecycle === "paused";
  const isActivelyRunning = bot.activity.state === "thinking" || bot.activity.state === "working";

  return (
    <SidebarInset role="main" className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <WorkspacePageHeader electron={isElectron}>
        <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
            <Link
              to="/bots"
              search={{ environmentId }}
              className="hover:text-foreground hover:underline"
            >
              {gt("Bots")}
            </Link>
            <span>/</span>
            <span data-silan-display="" className="truncate text-sm font-medium text-foreground">
              {bot.name}
            </span>
          </div>
        </div>
      </WorkspacePageHeader>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <ScrollArea className="min-h-0 flex-1">
          <div className="px-4 py-7">
            <div className="relative mx-auto flex w-full max-w-180 flex-col gap-6">
              <SilanCornerCalmFlower />

              {/* Bot Header */}
              <header className="flex flex-col gap-4 border-b border-border/70 pb-5">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="flex min-w-0 flex-1 items-start gap-4">
                    <SilanBotAvatar
                      seed={bot.avatar.seed}
                      state={deriveBotAvatarRingState(bot)}
                      size={58}
                      alt={bot.name}
                    />
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <h1 data-silan-display="" className="text-xl font-medium text-foreground">
                          {bot.name}
                        </h1>
                        <span className="rounded-md bg-secondary px-2 py-0.5 text-xs text-muted-foreground">
                          {formatBotSourceBadge(bot, gt)}
                        </span>
                        {categoryName ? (
                          <span className="rounded-md border border-border/80 px-2 py-0.5 text-xs text-muted-foreground">
                            {categoryName}
                          </span>
                        ) : null}
                        {bot.tenancy === "temporary" && bot.lifecycle !== "proposed" ? (
                          <button
                            type="button"
                            onClick={() => setKeepDialogOpen(true)}
                            className="rounded-md border border-primary/30 bg-primary/10 px-2 py-0.5 text-xs text-primary outline-none hover:bg-primary/15 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                          >
                            {gt("Keep as permanent…")}
                          </button>
                        ) : null}
                      </div>

                      <p className="text-sm text-foreground/90">{bot.summary}</p>

                      <div className="flex flex-wrap items-center gap-2.5 pt-1 text-xs text-muted-foreground">
                        <BotRunnerSelect
                          value={bot.defaultRunner}
                          entries={providerEntries}
                          ariaLabel={gt("Switch Bot runner")}
                          onChange={(nextRunner) => {
                            void handleUpdateRunner(nextRunner);
                          }}
                        />
                        <span>·</span>
                        <span>{gt("Reports to {lead}", { lead: reportsToLabel })}</span>
                        <span>·</span>
                        <span className="text-foreground/85">
                          {formatBotActivityShort(bot, gt)}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Header CTA cluster */}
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
                          variant="outline"
                          onClick={() => setGroupDialogOpen(true)}
                        >
                          <UsersIcon className="size-3.5" />
                          {gt("Add to Group")}
                        </Button>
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
                          {gt("Assign a task")}
                        </Button>

                        <Menu>
                          <MenuTrigger
                            render={
                              <Button
                                size="icon-sm"
                                variant="ghost"
                                aria-label={gt("More Bot actions")}
                              />
                            }
                          >
                            <EllipsisIcon className="size-4" />
                          </MenuTrigger>
                          <MenuPopup align="end">
                            {isPausedOrHeld ? (
                              <MenuItem onClick={() => void handleResumeBot()}>
                                <PlayIcon className="size-4" />
                                {gt("Resume incoming tasks")}
                              </MenuItem>
                            ) : (
                              <MenuItem onClick={() => void handlePauseBot()}>
                                <PauseIcon className="size-4" />
                                {gt("Pause incoming tasks")}
                              </MenuItem>
                            )}
                            {bot.tenancy === "temporary" ? (
                              <MenuItem onClick={() => setKeepDialogOpen(true)}>
                                <PlusIcon className="size-4" />
                                {gt("Keep as permanent…")}
                              </MenuItem>
                            ) : null}
                            <MenuItem
                              onClick={() => {
                                setRenameDraft(bot.name);
                                setRenameSummaryDraft(bot.summary);
                                setRenameDialogOpen(true);
                              }}
                            >
                              <NotebookPenIcon className="size-4" />
                              {gt("Rename…")}
                            </MenuItem>
                            <MenuSeparator />
                            <MenuItem
                              variant="destructive"
                              onClick={() => setRemoveDialogOpen(true)}
                            >
                              <Trash2Icon className="size-4" />
                              {gt("Remove Bot…")}
                            </MenuItem>
                          </MenuPopup>
                        </Menu>
                      </>
                    )}
                  </div>
                </div>

                {/* Active Hold Banner */}
                {isPausedOrHeld ? (
                  <div
                    role="status"
                    data-testid="bot-hold-banner"
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-secondary/40 px-4 py-3"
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
                        {gt("Resume incoming tasks")}
                      </Button>
                    </div>
                  </div>
                ) : null}

                {/* Pending Step-Up Decisions */}
                {botDecisions.map((decision) => (
                  <BotDecisionStepUpCard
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

                {/* 4 Underline Tabs */}
                <nav
                  aria-label={gt("Bot sections")}
                  className="-mb-5 flex items-center gap-5 border-t border-border/50 pt-2"
                >
                  {(
                    [
                      { id: "chat", label: gt("Chat", { $context: "silan bot tab label" }) },
                      {
                        id: "tasks",
                        label:
                          activeAssignments.length > 0
                            ? gt("Active tasks · {count}", { count: activeAssignments.length })
                            : gt("Active tasks"),
                      },
                      { id: "skills", label: gt("Skills & notes") },
                      { id: "access", label: gt("Access & holds") },
                    ] as const
                  ).map((tab) => {
                    const selected = activeTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={selected}
                        onClick={() => setTab(tab.id)}
                        className={cn(
                          "border-b-2 py-2.5 text-xs font-medium transition-colors",
                          selected
                            ? "border-primary text-foreground"
                            : "border-transparent text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </nav>
              </header>

              {/* Tab Content */}
              {activeTab === "chat" ? (
                <div className="flex flex-col gap-4">
                  <div className="rounded-lg border border-border/70 bg-secondary/25 px-3.5 py-2.5 text-xs text-muted-foreground">
                    {gt(
                      "Direct messages here stay visible to Silan as well; sensitive or out-of-bounds actions still pass through delegation rules.",
                    )}
                  </div>

                  {directAssignments.length > 0 ? (
                    <div className="flex flex-wrap items-center justify-between gap-2">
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
                                ? gt("+ Start a new task thread")
                                : (shellsByThreadId.get(effectiveThreadKey as ThreadId)?.title ??
                                  activeDirectAssignment?.headline ??
                                  effectiveThreadKey)}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectPopup>
                            <SelectItem value={NEW_THREAD_SENTINEL}>
                              {gt("+ Start a new task thread")}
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
                    </div>
                  ) : null}

                  {activeDirectAssignment ? (
                    <BotDirectThreadMessages
                      environmentId={environmentId}
                      threadId={activeDirectAssignment.threadId}
                      bot={bot}
                      branch={shellsByThreadId.get(activeDirectAssignment.threadId)?.branch ?? null}
                      cwd={
                        envProjects.find((p) => p.id === activeDirectAssignment.projectId)
                          ?.workspaceRoot
                      }
                    />
                  ) : (
                    <div className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
                      {gt("Send a message below to spin up an isolated worktree task for {name}.", {
                        name: bot.name,
                      })}
                    </div>
                  )}
                </div>
              ) : activeTab === "tasks" ? (
                <div className="flex flex-col gap-6">
                  <section className="flex flex-col gap-2.5">
                    <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                      {gt("Running now · {count}", { count: activeAssignments.length })}
                    </h2>
                    {activeAssignments.length === 0 ? (
                      <p className="rounded-xl border border-dashed border-border p-4 text-xs text-muted-foreground">
                        {gt("Nothing running right now.")}
                      </p>
                    ) : (
                      activeAssignments.map((assignment) => {
                        const shell = shellsByThreadId.get(assignment.threadId);
                        const badge = formatGroupMemberRoleBadge(assignment.roleInTask, gt);
                        const group = assignment.groupId
                          ? groupsById.get(assignment.groupId)
                          : undefined;
                        return (
                          <div
                            key={assignment.threadId}
                            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-3.5"
                          >
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span
                                  className={cn("rounded px-1.5 py-0.5 text-2xs", badge.className)}
                                >
                                  {badge.label}
                                </span>
                                <span className="truncate text-sm font-medium text-foreground">
                                  {shell?.title ?? assignment.headline ?? assignment.threadId}
                                </span>
                              </div>
                              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                                <span>
                                  {projectNamesById.get(assignment.projectId) ??
                                    assignment.projectId}
                                </span>
                                {shell?.branch ? (
                                  <span data-silan-mono="">· {shell.branch}</span>
                                ) : null}
                              </div>
                            </div>
                            <div className="flex items-center gap-2">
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

                  <section className="flex flex-col gap-2.5">
                    <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                      {gt("Recently finished · {count}", { count: recentAssignments.length })}
                    </h2>
                    {recentAssignments.length === 0 ? (
                      <p className="rounded-xl border border-dashed border-border p-4 text-xs text-muted-foreground">
                        {gt("No completed tasks yet.")}
                      </p>
                    ) : (
                      recentAssignments.map((assignment) => {
                        const shell = shellsByThreadId.get(assignment.threadId);
                        const badge = formatGroupMemberRoleBadge(assignment.roleInTask, gt);
                        const group = assignment.groupId
                          ? groupsById.get(assignment.groupId)
                          : undefined;
                        return (
                          <div
                            key={assignment.threadId}
                            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/75 bg-card/70 p-3.5"
                          >
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span
                                  className={cn("rounded px-1.5 py-0.5 text-2xs", badge.className)}
                                >
                                  {badge.label}
                                </span>
                                <span className="truncate text-sm text-foreground">
                                  {shell?.title ?? assignment.headline ?? assignment.threadId}
                                </span>
                              </div>
                              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                                <span>
                                  {projectNamesById.get(assignment.projectId) ??
                                    assignment.projectId}
                                </span>
                                {shell?.branch ? (
                                  <span data-silan-mono="">· {shell.branch}</span>
                                ) : null}
                              </div>
                            </div>
                            <div className="flex items-center gap-2">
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
                <BotSkillsAndNotesTab environmentId={environmentId} bot={bot} botsById={botsById} />
              ) : (
                <BotAccessAndHoldsTab
                  environmentId={environmentId}
                  bot={bot}
                  providerEntries={providerEntries}
                  onUpdateRunner={handleUpdateRunner}
                  onResumeBot={handleResumeBot}
                  onPauseBot={handlePauseBot}
                />
              )}
            </div>
          </div>
        </ScrollArea>

        {/* Direct 1:1 Composer on Chat Tab */}
        {activeTab === "chat" && bot.lifecycle !== "proposed" ? (
          <div className="shrink-0 bg-background px-4 pb-4 sm:pb-6">
            <div className="mx-auto w-full max-w-180">
              <SilanComposerBox
                textareaRef={composerRef}
                disabled={isPausedOrHeld}
                value={composerText}
                onChange={setComposerText}
                onSubmit={() => {
                  void handleSendDirectMessage();
                }}
                placeholder={
                  isPausedOrHeld
                    ? gt("Resume this Bot before assigning new tasks…")
                    : gt("Tell {name} what to work on…", { name: bot.name })
                }
                ariaLabel={gt("Tell {name} what to work on…", { name: bot.name })}
                submitLabel={gt("Send to Bot")}
                busy={sending}
                sendDisabled={sending || isPausedOrHeld || composerText.trim().length === 0}
                footerStartSlot={
                  !activeDirectAssignment && envProjects.length > 0 ? (
                    <SilanProjectPickerChip
                      projects={envProjects}
                      selectedProject={envProjects.find((p) => p.id === effectiveProjectId) ?? null}
                      allowClear={false}
                      onSelectProject={(projectId) => {
                        if (projectId) setSelectedProjectId(projectId);
                      }}
                    />
                  ) : undefined
                }
              />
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
          initialProjectId={bot.memberships[0]?.projectId ?? null}
        />
      ) : null}

      {keepDialogOpen ? (
        <KeepTemporaryBotDialog
          open
          onOpenChange={setKeepDialogOpen}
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

      <Dialog open={renameDialogOpen} onOpenChange={setRenameDialogOpen}>
        <DialogPopup className="max-w-[440px]">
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
                  value={renameDraft}
                  onChange={(event) => setRenameDraft(event.target.value)}
                  maxLength={80}
                />
              </label>
              <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
                <span>{gt("One-line specialty")}</span>
                <Input
                  value={renameSummaryDraft}
                  onChange={(event) => setRenameSummaryDraft(event.target.value)}
                  maxLength={240}
                />
              </label>
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setRenameDialogOpen(false)}>
              {gt("Cancel")}
            </Button>
            <Button
              variant="default"
              disabled={renameDraft.trim().length === 0}
              onClick={() => void handleRenameSubmit()}
            >
              {gt("Save")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>

      <Dialog open={removeDialogOpen} onOpenChange={setRemoveDialogOpen}>
        <DialogPopup className="max-w-[440px]">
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
          <DialogFooter>
            <Button variant="ghost" onClick={() => setRemoveDialogOpen(false)}>
              {gt("Cancel")}
            </Button>
            <Button variant="destructive" onClick={() => void handleArchiveBot()}>
              {gt("Remove Bot")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </SidebarInset>
  );
}
