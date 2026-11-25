import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { makeSilanPendingMessage } from "@t3tools/client-runtime/operations/silan";
import { CommandId, type EnvironmentId, type ProjectId, type ThreadId } from "@t3tools/contracts";
import {
  SilanBotGroupId,
  SilanBotId,
  type SilanBotDecision,
  type SilanBotGroup,
  type SilanBotGroupMember,
  type SilanBotRosterEntry,
  type SilanBotThreadAssignment,
  type SilanBotThreadRole,
  type SilanProjectLead,
} from "@t3tools/contracts/silan/bots";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import { Link, useNavigate } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import {
  ArrowUpRightIcon,
  GitBranchIcon,
  PanelRightIcon,
  PlusIcon,
  SquareMenuIcon,
  XIcon,
} from "lucide-react";
import { useRef, useState } from "react";
import { useStore } from "zustand";

import { createChatCanvasStore, resolveChatCanvasModel } from "../../components/chat/canvasStore";
import { ChatCanvas } from "../../components/chat/ChatCanvas";
import ChatMarkdown from "../../components/ChatMarkdown";
import { SilanComposerBox } from "../../components/silan/SilanComposerBox";
import { SilanGroupDetailsCard } from "../../components/silan/SilanGroupDetailsCard";
import { SilanRightPanelHost } from "../../components/silan/SilanRightPanelHost";
import { silanEnvironmentSelectionAtom } from "../shell/silanShellState";
import { rememberSilanThreadReturnOrigin } from "../shell/silanThreadReturn";
import { Button } from "../../components/ui/button";
import { PopoverCreateHandle, PopoverTrigger } from "../../components/ui/popover";
import { Toggle } from "../../components/ui/toggle";
import {
  selectThreadPanelOpen,
  selectThreadRightPanelState,
  silanGroupPanelRef,
  useRightPanelStore,
} from "../../rightPanelStore";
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
import { ScrollArea } from "../../components/ui/scroll-area";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { SidebarInset } from "../../components/ui/sidebar";
import { Textarea } from "../../components/ui/textarea";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { isElectron } from "../../env";
import { cn, newMessageId, randomUUID } from "../../lib/utils";
import { useProjects, useThreadShells, useThreadVisibleTurnItems } from "../../state/entities";
import { silan } from "../../state/silan";
import { useEnvironmentQuery } from "../../state/query";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { buildThreadRouteParams } from "../../threadRoutes";
import { extractBotCommandErrorMessage, silanBots, useSilanBotWorkspace } from "./botOperations";
import {
  deriveBotAvatarRingState,
  stripBotGuidancePrefix,
  summarizeGroupActiveWork,
  validateCreateGroupDraft,
  type BotGroupSearch,
} from "./botState.logic";
import { SilanBotAvatar, SilanGroupAvatar, SilanMonogramAvatar } from "./SilanBotAvatar";
import { SilanSpaceSeal } from "../spaces/SilanSpaceSeal";
import { useSilanSpaces } from "../spaces/silanSpacesQuery";

const SILAN_LEAD_VALUE = "__silan_lead__";
const TARGET_ALL_SENTINEL = "__all_group__";
const NO_SPACE_SENTINEL = "__no_space__";

const emptySilanStateAtom = Atom.make(null);

function isThreadShellRunning(status: string): boolean {
  return (
    status === "preparing" || status === "queued" || status === "starting" || status === "running"
  );
}

function formatGroupMemberRoleBadge(
  role: SilanBotThreadRole | "helper" | "reviewer",
  gt: (text: string) => string,
): { readonly label: string; readonly className: string } {
  if (role === "lead") {
    return {
      label: gt("Lead"),
      className: "bg-primary/12 text-primary border border-primary/25",
    };
  }
  if (role === "reviewer") {
    return {
      label: gt("Reviewer · Read-only"),
      className: "bg-warning/15 text-warning-foreground border border-warning/35",
    };
  }
  return {
    label: gt("Helper"),
    className: "bg-secondary text-muted-foreground border border-border/70",
  };
}

interface DraftGroupMemberRow {
  readonly rowKey: string;
  readonly botId: SilanBotId;
  readonly role: "helper" | "reviewer";
}

export function CreateGroupDialog({
  open,
  onOpenChange,
  environmentId,
  bots,
  initialMemberBotId,
  initialSpaceId,
  initialProjectId,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly bots: ReadonlyArray<SilanBotRosterEntry>;
  readonly initialMemberBotId?: string;
  readonly initialSpaceId?: SilanSpaceId | null;
  readonly initialProjectId?: ProjectId | null;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const spacesQuery = useSilanSpaces(environmentId);
  const spaces = spacesQuery.spaces;

  const mutateBotGroup = useAtomCommand(silanBots.mutateBotGroup, { reportFailure: false });
  const createSilanConversation = useAtomCommand(silan.createConversation, {
    reportFailure: false,
  });

  const matchedSpaceFromProject = initialProjectId
    ? spaces.find((space) => space.mounts.some((m) => m.projectId === initialProjectId))?.id
    : undefined;

  const [title, setTitle] = useState("");
  const [goal, setGoal] = useState("");
  const [spaceSelection, setSpaceSelection] = useState<string>(
    initialSpaceId ?? matchedSpaceFromProject ?? spaces[0]?.id ?? NO_SPACE_SENTINEL,
  );
  const [leadSelection, setLeadSelection] = useState<string>(SILAN_LEAD_VALUE);
  const [members, setMembers] = useState<ReadonlyArray<DraftGroupMemberRow>>(() => {
    const preselected =
      (initialMemberBotId ? bots.find((bot) => bot.id === initialMemberBotId) : undefined) ??
      bots[0];
    return preselected ? [{ rowKey: randomUUID(), botId: preselected.id, role: "helper" }] : [];
  });
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const effectiveSpaceSelection =
    spaceSelection !== NO_SPACE_SENTINEL && spaces.some((s) => s.id === spaceSelection)
      ? spaceSelection
      : initialSpaceId && spaces.some((s) => s.id === initialSpaceId)
        ? initialSpaceId
        : matchedSpaceFromProject
          ? matchedSpaceFromProject
          : spaceSelection === NO_SPACE_SENTINEL && spaces.length === 0
            ? NO_SPACE_SENTINEL
            : spaceSelection;

  const handleAddMember = () => {
    const used = new Set(members.map((item) => item.botId));
    const candidate = bots.find((bot) => !used.has(bot.id)) ?? bots[0];
    if (!candidate) return;
    setMembers((prev) => [...prev, { rowKey: randomUUID(), botId: candidate.id, role: "helper" }]);
  };

  const handleCreate = async () => {
    if (submitting) return;
    const dedupedMembers = new Map<SilanBotId, "helper" | "reviewer">();
    for (const row of members) {
      dedupedMembers.set(row.botId, row.role);
    }
    const lead: SilanProjectLead =
      leadSelection === SILAN_LEAD_VALUE
        ? { kind: "silan" }
        : { kind: "bot", botId: SilanBotId.make(leadSelection) };

    if (lead.kind === "bot" && !dedupedMembers.has(lead.botId)) {
      dedupedMembers.set(lead.botId, "helper");
    }

    const finalMembers: ReadonlyArray<SilanBotGroupMember> = [...dedupedMembers.entries()].map(
      ([botId, role]) => ({ botId, role }),
    );

    const validation = validateCreateGroupDraft({
      goal,
      memberCount: finalMembers.length,
    });
    if (validation === "missingGoal") {
      setErrorMessage(gt("Describe what this Group is solving together."));
      return;
    }
    if (validation === "missingMembers") {
      setErrorMessage(gt("Select at least one active Bot to start a Group."));
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);

    const derivedTitle =
      title.trim().length > 0
        ? title.trim()
        : Array.from(goal.trim().split(/[\r\n]/u, 1)[0] ?? "")
            .slice(0, 48)
            .join("")
            .trim() || gt("Untitled Group");

    let conversationId = undefined;
    if (lead.kind === "silan") {
      const pending = makeSilanPendingMessage({
        conversation: null,
        text: gt("[Group: {title}] Goal: {goal}", { title: derivedTitle, goal: goal.trim() }),
        surface: isElectron ? "desktop" : "web",
        commandId: CommandId.make(randomUUID()),
      });
      if (pending && pending._tag === "Create") {
        const convRes = await createSilanConversation({
          environmentId,
          input: pending.input,
        });
        if (AsyncResult.isSuccess(convRes)) {
          conversationId = convRes.value.conversation.id;
        }
      }
    }

    const selectedSpace =
      effectiveSpaceSelection === NO_SPACE_SENTINEL
        ? null
        : (spaces.find((s) => s.id === effectiveSpaceSelection) ?? null);
    const defaultMount =
      selectedSpace?.mounts.find((m) => m.status === "ready" && !m.missing && m.isDefault) ??
      selectedSpace?.mounts.find((m) => m.status === "ready" && !m.missing) ??
      selectedSpace?.mounts[0] ??
      null;

    const groupId = SilanBotGroupId.make(randomUUID());
    const result = await mutateBotGroup({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "create",
          groupId,
          title: derivedTitle,
          goal: goal.trim(),
          spaceId: selectedSpace ? selectedSpace.id : null,
          projectId: defaultMount ? defaultMount.projectId : (initialProjectId ?? null),
          ...(conversationId ? { conversationId } : {}),
          lead,
          members: finalMembers,
        },
      },
    });

    setSubmitting(false);
    const err = extractBotCommandErrorMessage(result, gt);
    if (err !== null) {
      setErrorMessage(err);
      return;
    }

    if (AsyncResult.isSuccess(result)) {
      onOpenChange(false);
      void navigate({
        to: "/groups/$groupId",
        params: { groupId: result.value.group.id },
        search: { environmentId, panel: "manage" },
      });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup data-silan-dialog-popup="" className="max-w-130">
        <DialogHeader>
          <DialogTitle>
            <span data-silan-display="">{gt("Start a Group")}</span>
          </DialogTitle>
          <DialogDescription>
            {gt(
              "One lead stays accountable while selected Bots help or review inside the same space.",
            )}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="flex flex-col gap-3.5">
            <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
              <span>{gt("Group name (optional)")}</span>
              <Input
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder={gt("Leave blank to name it after the goal")}
                maxLength={160}
              />
            </label>

            <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
              <span>{gt("What are you solving together?")}</span>
              <Textarea
                rows={2}
                value={goal}
                onChange={(event) => setGoal(event.target.value)}
                placeholder={gt(
                  "e.g. Unify authentication error handling across API and desktop sign-in",
                )}
                maxLength={1000}
              />
            </label>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
                <span>{gt("Bound space")}</span>
                <Select
                  value={effectiveSpaceSelection}
                  onValueChange={(next) => {
                    if (next) setSpaceSelection(next);
                  }}
                >
                  <SelectTrigger aria-label={gt("Bound space")}>
                    <SelectValue>
                      {effectiveSpaceSelection === NO_SPACE_SENTINEL
                        ? gt("No bound space")
                        : (spaces.find((s) => s.id === effectiveSpaceSelection)?.title ??
                          gt("No bound space"))}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value={NO_SPACE_SENTINEL}>{gt("No bound space")}</SelectItem>
                    {spaces.map((space) => (
                      <SelectItem key={space.id} value={space.id}>
                        <span className="inline-flex items-center gap-2">
                          <SilanSpaceSeal space={space} size="xs" />
                          <span className="truncate">{space.title}</span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>

              <div className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
                <span>{gt("Single accountable lead")}</span>
                <Select
                  value={leadSelection}
                  onValueChange={(next) => {
                    if (next) setLeadSelection(next);
                  }}
                >
                  <SelectTrigger aria-label={gt("Single accountable lead")}>
                    <SelectValue>
                      {leadSelection === SILAN_LEAD_VALUE
                        ? gt("Silan (default)")
                        : (bots.find((b) => b.id === leadSelection)?.name ?? leadSelection)}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value={SILAN_LEAD_VALUE}>
                      <span className="inline-flex items-center gap-2">
                        <SilanMonogramAvatar size={18} />
                        <span>{gt("Silan (default)")}</span>
                      </span>
                    </SelectItem>
                    {bots.map((bot) => (
                      <SelectItem key={bot.id} value={bot.id}>
                        <span className="inline-flex items-center gap-2">
                          <SilanBotAvatar seed={bot.avatar.seed} size={18} />
                          <span>{bot.name}</span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-foreground">{gt("Members & roles")}</span>
                {bots.length > 0 ? (
                  <Button type="button" size="xs" variant="ghost" onClick={handleAddMember}>
                    <PlusIcon className="size-3.5" />
                    {gt("Add another Bot")}
                  </Button>
                ) : null}
              </div>

              {bots.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
                  {gt("Create or enable at least one Bot before starting a Group.")}
                </p>
              ) : (
                <div className="flex flex-col gap-2">
                  {members.map((row) => {
                    const selectedBot = bots.find((b) => b.id === row.botId);
                    return (
                      <div
                        key={row.rowKey}
                        className="flex items-center gap-2 rounded-lg border border-border/70 p-2"
                      >
                        <div className="min-w-0 flex-1">
                          <Select
                            value={row.botId}
                            onValueChange={(nextBotId) => {
                              if (!nextBotId) return;
                              setMembers((prev) =>
                                prev.map((item) =>
                                  item.rowKey === row.rowKey
                                    ? { ...item, botId: SilanBotId.make(nextBotId) }
                                    : item,
                                ),
                              );
                            }}
                          >
                            <SelectTrigger size="sm" aria-label={gt("Member Bot")}>
                              <SelectValue>
                                <span className="inline-flex items-center gap-2">
                                  {selectedBot ? (
                                    <SilanBotAvatar seed={selectedBot.avatar.seed} size={18} />
                                  ) : null}
                                  <span>{selectedBot?.name ?? row.botId}</span>
                                </span>
                              </SelectValue>
                            </SelectTrigger>
                            <SelectPopup>
                              {bots.map((bot) => (
                                <SelectItem key={bot.id} value={bot.id}>
                                  <span className="inline-flex items-center gap-2">
                                    <SilanBotAvatar seed={bot.avatar.seed} size={18} />
                                    <span>{bot.name}</span>
                                  </span>
                                </SelectItem>
                              ))}
                            </SelectPopup>
                          </Select>
                        </div>

                        <div className="w-40 shrink-0">
                          <Select
                            value={row.role}
                            onValueChange={(nextRole) => {
                              if (nextRole === "helper" || nextRole === "reviewer") {
                                setMembers((prev) =>
                                  prev.map((item) =>
                                    item.rowKey === row.rowKey ? { ...item, role: nextRole } : item,
                                  ),
                                );
                              }
                            }}
                          >
                            <SelectTrigger size="sm" aria-label={gt("Member role")}>
                              <SelectValue>
                                {row.role === "reviewer"
                                  ? gt("Reviewer (read-only)")
                                  : gt("Helper")}
                              </SelectValue>
                            </SelectTrigger>
                            <SelectPopup>
                              <SelectItem value="helper">{gt("Helper")}</SelectItem>
                              <SelectItem value="reviewer">{gt("Reviewer (read-only)")}</SelectItem>
                            </SelectPopup>
                          </Select>
                        </div>

                        <Button
                          type="button"
                          size="icon-xs"
                          variant="ghost"
                          disabled={members.length <= 1}
                          aria-label={gt("Remove member")}
                          onClick={() =>
                            setMembers((prev) => prev.filter((item) => item.rowKey !== row.rowKey))
                          }
                        >
                          <XIcon className="size-3.5" />
                        </Button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {errorMessage ? (
              <p role="alert" className="text-xs text-destructive">
                {errorMessage}
              </p>
            ) : null}
          </div>
        </DialogPanel>

        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            disabled={submitting}
            onClick={() => onOpenChange(false)}
          >
            {gt("Cancel")}
          </Button>
          <Button
            type="button"
            variant="default"
            disabled={submitting || bots.length === 0}
            onClick={() => void handleCreate()}
          >
            {submitting ? gt("Starting…") : gt("Start Group")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function DissolveGroupDialog({
  open,
  onOpenChange,
  environmentId,
  group,
  activeBotIds,
  primaryBotName,
  activeCount,
  onDissolved,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly group: SilanBotGroup;
  readonly activeBotIds: ReadonlyArray<SilanBotId>;
  readonly primaryBotName: string | null;
  readonly activeCount: number;
  readonly onDissolved?: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const stopBot = useAtomCommand(silanBots.stopBot, { reportFailure: false });
  const mutateBotGroup = useAtomCommand(silanBots.mutateBotGroup, { reportFailure: false });

  const [pendingMode, setPendingMode] = useState<"archive" | "dissolve" | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const finishExit = () => {
    onOpenChange(false);
    if (onDissolved) {
      onDissolved();
    } else {
      void navigate({
        to: "/bots",
        search: { environmentId },
      });
    }
  };

  const handleArchiveOnly = async () => {
    if (pendingMode !== null) return;
    setPendingMode("archive");
    setErrorMessage(null);
    const result = await mutateBotGroup({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "archive",
          groupId: group.id,
          expectedRevision: group.revision,
        },
      },
    });
    setPendingMode(null);
    const err = extractBotCommandErrorMessage(result, gt);
    if (err !== null) {
      setErrorMessage(err);
      return;
    }
    finishExit();
  };

  const handleStopAndDissolve = async () => {
    if (pendingMode !== null) return;
    setPendingMode("dissolve");
    setErrorMessage(null);

    for (const botId of activeBotIds) {
      const stopRes = await stopBot({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          botId,
          hold: false,
          detail: gt('Stopped when dissolving Group "{title}"', { title: group.title }),
        },
      });
      const stopErr = extractBotCommandErrorMessage(stopRes, gt);
      if (stopErr !== null) {
        setPendingMode(null);
        setErrorMessage(stopErr);
        return;
      }
    }

    const archiveRes = await mutateBotGroup({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "archive",
          groupId: group.id,
          expectedRevision: group.revision,
        },
      },
    });
    setPendingMode(null);
    const err = extractBotCommandErrorMessage(archiveRes, gt);
    if (err !== null) {
      setErrorMessage(err);
      return;
    }
    finishExit();
  };

  const hasActiveTasks = activeCount > 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-110" data-testid="dissolve-group-dialog">
        <DialogHeader>
          <DialogTitle>
            <span data-silan-display="">{gt('Dissolve "{title}"?', { title: group.title })}</span>
          </DialogTitle>
          <DialogDescription>
            {hasActiveTasks
              ? gt(
                  '{bot} still has {count} active task(s) running in this Group; dissolving will stop them first. Group chat history and committed branch changes stay intact: no code is lost. If the work is already finished, use "Archive Group" instead.',
                  {
                    bot: primaryBotName ?? gt("Bot"),
                    count: activeCount,
                  },
                )
              : gt(
                  "Dissolving removes this Group from the active list. Past messages and branch changes stay intact: no code is lost.",
                )}
          </DialogDescription>
        </DialogHeader>

        {errorMessage ? (
          <DialogPanel>
            <p role="alert" className="text-xs text-destructive">
              {errorMessage}
            </p>
          </DialogPanel>
        ) : null}

        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            disabled={pendingMode !== null}
            onClick={() => onOpenChange(false)}
          >
            {gt("Cancel")}
          </Button>
          {hasActiveTasks ? (
            <Button
              type="button"
              variant="outline"
              disabled={pendingMode !== null}
              onClick={() => void handleArchiveOnly()}
            >
              {pendingMode === "archive" ? gt("Archiving…") : gt("Archive Group instead")}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="destructive"
            disabled={pendingMode !== null}
            onClick={() => void handleStopAndDissolve()}
          >
            {pendingMode === "dissolve"
              ? gt("Dissolving…")
              : hasActiveTasks
                ? gt("Stop tasks & dissolve")
                : gt("Dissolve Group")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function GroupThreadFeedCard({
  environmentId,
  groupId,
  assignment,
  bot,
  branch,
  running,
  cwd,
  onOpenInPanel,
}: {
  readonly environmentId: EnvironmentId;
  readonly groupId: SilanBotGroupId;
  readonly assignment: SilanBotThreadAssignment;
  readonly bot: SilanBotRosterEntry | undefined;
  readonly branch: string | null;
  readonly running: boolean;
  readonly cwd: string | undefined;
  readonly onOpenInPanel: () => void;
}) {
  const gt = useGT();
  const threadRef = scopeThreadRef(environmentId, assignment.threadId);
  const turnItems = useThreadVisibleTurnItems(threadRef);
  const roleBadge = formatGroupMemberRoleBadge(assignment.roleInTask, gt);
  const threadParams = buildThreadRouteParams(threadRef);

  const messages = turnItems.flatMap((projected) => {
    if (projected.item.type === "user_message" || projected.item.type === "assistant_message") {
      return [projected.item];
    }
    return [];
  });

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border/80 bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <SilanBotAvatar
            seed={bot?.avatar.seed ?? "eng"}
            state={bot ? deriveBotAvatarRingState(bot) : "idle"}
            size={28}
            alt={bot?.name ?? gt("Bot")}
          />
          <span data-silan-display="" className="text-sm font-medium text-foreground">
            {bot?.name ?? assignment.botId}
          </span>
          <span className={cn("rounded px-1.5 py-0.5 text-2xs", roleBadge.className)}>
            {roleBadge.label}
          </span>
          {running ? <span className="text-xs text-primary">{gt("Working…")}</span> : null}
        </div>

        <div className="flex items-center gap-2">
          {branch ? (
            <span
              data-silan-mono=""
              className="inline-flex items-center gap-1 rounded border border-border/80 bg-secondary/40 px-2 py-0.5 text-xs text-muted-foreground"
            >
              <GitBranchIcon className="size-3" />
              {branch}
            </span>
          ) : null}
          <button
            type="button"
            data-silan-pill-btn=""
            onClick={onOpenInPanel}
            className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground hover:text-foreground"
          >
            <PanelRightIcon className="size-3" />
            <span>{gt("Open in panel")}</span>
          </button>
          <Link
            to="/$environmentId/$threadId"
            params={threadParams}
            onClick={() => {
              rememberSilanThreadReturnOrigin(threadRef, {
                kind: "group",
                explicitEnvironmentId: environmentId,
                groupId,
              });
            }}
            className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
          >
            {gt("Open thread")}
            <ArrowUpRightIcon className="size-3" />
          </Link>
        </div>
      </div>

      {assignment.headline ? (
        <p className="text-xs text-muted-foreground">{assignment.headline}</p>
      ) : null}

      {messages.length > 0 ? (
        <div className="flex flex-col gap-2.5 border-t border-border/60 pt-3">
          {messages.slice(-4).map((msgItem) =>
            msgItem.type === "user_message" ? (
              <div
                key={msgItem.id}
                className="ml-auto max-w-[85%] rounded-xl bg-accent/10 px-3.5 py-2 text-sm text-foreground"
              >
                {stripBotGuidancePrefix(msgItem.text)}
              </div>
            ) : (
              <div key={msgItem.id} className="text-sm text-foreground">
                <ChatMarkdown text={msgItem.text} cwd={cwd} />
              </div>
            ),
          )}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          {running
            ? gt("Starting task in isolated worktree…")
            : gt("Task recorded. Open the thread to inspect full tool output.")}
        </p>
      )}
    </div>
  );
}

function GroupDecisionBanner({
  environmentId,
  decision,
  botName,
}: {
  readonly environmentId: EnvironmentId;
  readonly decision: SilanBotDecision;
  readonly botName: string;
}) {
  const gt = useGT();
  const decide = useAtomCommand(silanBots.decideBotRequest, { reportFailure: false });
  const [busy, setBusy] = useState(false);

  const handleDecision = async (verdict: "approve" | "deny") => {
    if (busy) return;
    setBusy(true);
    await decide({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        decisionId: decision.id,
        decision: verdict,
      },
    });
    setBusy(false);
  };

  return (
    <div
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          void handleDecision("deny");
        } else if (event.key === "Enter") {
          event.preventDefault();
          void handleDecision("approve");
        }
      }}
      className="flex flex-col gap-2.5 rounded-xl border border-warning/50 bg-warning/8 p-3.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-warning-foreground">
          {gt("Needs your OK · {bot}", { bot: botName })}
        </span>
      </div>
      <p className="text-sm text-foreground">{decision.prompt}</p>
      {decision.reason ? <p className="text-xs text-muted-foreground">{decision.reason}</p> : null}
      <div className="flex items-center justify-end gap-2">
        <Button
          size="xs"
          variant="outline"
          disabled={busy}
          onClick={() => void handleDecision("deny")}
        >
          {gt("Deny", { $context: "silan decision deny" })}
          <Kbd>Esc</Kbd>
        </Button>
        <Button
          size="xs"
          variant="default"
          disabled={busy}
          onClick={() => void handleDecision("approve")}
        >
          {gt("Allow")}
          <Kbd>⏎</Kbd>
        </Button>
      </div>
    </div>
  );
}

export function SilanGroupPage({
  groupId,
  search,
}: {
  readonly groupId: string;
  readonly search: BotGroupSearch;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const selection = useAtomValue(silanEnvironmentSelectionAtom(search.environmentId));
  const environmentId = selection.status === "select-environment" ? null : selection.environmentId;
  const workspace = useSilanBotWorkspace(environmentId);
  const allProjects = useProjects();
  const threadShells = useThreadShells(environmentId !== null);

  const launchBotThread = useAtomCommand(silanBots.launchBotThread, { reportFailure: false });
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  const createSilanConversation = useAtomCommand(silan.createConversation, {
    reportFailure: false,
  });
  const appendSilanMessage = useAtomCommand(silan.appendUserMessage, {
    reportFailure: false,
  });

  const [composerOverlayElement, setComposerOverlayElement] = useState<HTMLDivElement | null>(null);
  const [canvasStore] = useState(() => createChatCanvasStore());
  const [groupDetailsPopoverHandle] = useState(() => PopoverCreateHandle());
  const groupDetailsAnchorRef = useRef<HTMLDivElement | null>(null);

  const [dissolveDialogOpen, setDissolveDialogOpen] = useState<boolean>(
    search.dialog === "dissolve",
  );
  const [composerTarget, setComposerTarget] = useState<string>(TARGET_ALL_SENTINEL);
  const [composerText, setComposerText] = useState<string>("");
  const [sending, setSending] = useState<boolean>(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  const hostRef = environmentId !== null ? silanGroupPanelRef(environmentId, groupId) : null;
  const rightPanelState = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, hostRef),
  );
  const groupDetailsInlineOpen = useRightPanelStore((state) =>
    hostRef
      ? selectThreadPanelOpen(state.threadPanelVisibilityByThreadKey, hostRef, "inline")
      : false,
  );
  const groupDetailsPopoverOpen = useRightPanelStore((state) =>
    hostRef
      ? selectThreadPanelOpen(state.threadPanelVisibilityByThreadKey, hostRef, "popover")
      : false,
  );
  const detailsCardMode = useStore(
    canvasStore,
    (s) =>
      resolveChatCanvasModel({
        measurements: s.measurements,
        detailsCardMeasurement: s.detailsCardMeasurement,
        threadRef: hostRef,
        preview: null,
        detailsCardInlineOpen: groupDetailsInlineOpen,
      }).detailsCardMode,
  );
  const groupDetailsOpen =
    detailsCardMode === "inline" ? groupDetailsInlineOpen : groupDetailsPopoverOpen;

  const roster = workspace.roster;
  const group = roster?.groups.find((candidate) => candidate.id === groupId) ?? null;

  const silanState = useAtomValue(
    environmentId !== null ? silan.stateAtom(environmentId) : emptySilanStateAtom,
  );
  useEnvironmentQuery(
    environmentId !== null && group?.conversationId
      ? silan.detailAtom(environmentId, group.conversationId)
      : null,
  );
  const conversationDetail =
    group?.conversationId && silanState ? silanState.details.get(group.conversationId) : undefined;

  if (selection.status === "select-environment" || environmentId === null) {
    return (
      <SidebarInset role="main" className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
        <WorkspacePageHeader electron={isElectron}>
          <h1 data-silan-display="" className="text-sm font-medium">
            {gt("Group", { $context: "silan group breadcrumb" })}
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

  if (workspace.isPending && group === null) {
    return (
      <SidebarInset role="main" className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
        <WorkspacePageHeader electron={isElectron}>
          <h1 data-silan-display="" className="text-sm font-medium">
            {gt("Loading Group…")}
          </h1>
        </WorkspacePageHeader>
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>{gt("Loading Group…")}</EmptyTitle>
          </EmptyHeader>
        </Empty>
      </SidebarInset>
    );
  }

  if (!group) {
    return (
      <SidebarInset role="main" className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
        <WorkspacePageHeader electron={isElectron}>
          <h1 data-silan-display="" className="text-sm font-medium">
            {gt("Group not found")}
          </h1>
        </WorkspacePageHeader>
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>{gt("This Group could not be found or has been removed.")}</EmptyTitle>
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

  const bots = roster?.bots ?? [];
  const botsById = new Map(bots.map((bot) => [bot.id, bot] as const));
  const envProjects = allProjects.filter((p) => p.environmentId === environmentId);
  const boundProject = group.projectId
    ? (envProjects.find((p) => p.id === group.projectId) ?? null)
    : null;
  const fallbackProjectId = group.projectId ?? envProjects[0]?.id ?? null;

  const shellsByThreadId = new Map<ThreadId, (typeof threadShells)[number]>();
  const runningThreadIds = new Set<ThreadId>();
  for (const shell of threadShells) {
    if (shell.environmentId !== environmentId) continue;
    shellsByThreadId.set(shell.id, shell);
    if (shell.latestRun && isThreadShellRunning(shell.latestRun.status)) {
      runningThreadIds.add(shell.id);
    }
  }

  const groupAssignments = (roster?.threadAssignments ?? []).filter(
    (assignment) => assignment.groupId === group.id,
  );
  const activeWorkSummary = summarizeGroupActiveWork({
    groupId: group.id,
    threadAssignments: roster?.threadAssignments ?? [],
    botsById,
    runningThreadIds,
  });

  const leadName =
    group.lead.kind === "silan"
      ? gt("Silan")
      : (botsById.get(group.lead.botId)?.name ?? group.lead.botId);
  const participantCount = group.members.length + (group.lead.kind === "silan" ? 1 : 0);

  const groupDecisions = (roster?.pendingDecisions ?? []).filter(
    (decision) =>
      decision.verdict === "pendingUser" &&
      groupAssignments.some((assignment) => assignment.threadId === decision.threadId),
  );

  const openAssignmentInPanel = (assignment: SilanBotThreadAssignment) => {
    if (!hostRef) return;
    const bot = botsById.get(assignment.botId);
    useRightPanelStore.getState().openSilanWork(hostRef, {
      workKey: `thread:${assignment.threadId}`,
      threadId: assignment.threadId,
      botId: assignment.botId,
      avatarSeed: bot?.avatar.seed,
      title: assignment.headline ?? bot?.name ?? assignment.botId,
      ...(group.conversationId ? { conversationId: group.conversationId } : {}),
    });
  };

  const handleToggleRightPanel = () => {
    if (!hostRef) return;
    const store = useRightPanelStore.getState();
    if (rightPanelState.isOpen) {
      store.setMaximized(hostRef, false);
      store.close(hostRef);
      return;
    }
    if (rightPanelState.surfaces.length > 0) {
      store.show(hostRef);
      return;
    }
    if (groupAssignments[0]) {
      openAssignmentInPanel(groupAssignments[0]);
      return;
    }
    store.show(hostRef);
  };

  const handleSendGroupMessage = async () => {
    const trimmed = composerText.trim();
    if (trimmed.length === 0 || sending) return;

    setSending(true);
    setActionError(null);

    // Determine target: explicit chip or @BotName prefix or Group Lead
    let targetBotId: SilanBotId | null =
      composerTarget === TARGET_ALL_SENTINEL ? null : SilanBotId.make(composerTarget);

    if (targetBotId === null) {
      for (const member of group.members) {
        const bot = botsById.get(member.botId);
        if (bot && trimmed.startsWith(`@${bot.name}`)) {
          targetBotId = member.botId;
          break;
        }
      }
      if (targetBotId === null && group.lead.kind === "bot") {
        targetBotId = group.lead.botId;
      }
    }

    if (targetBotId !== null) {
      if (!fallbackProjectId) {
        setSending(false);
        setActionError(gt("Bind or create a project before dispatching a Bot task."));
        return;
      }
      const existingAssignment = groupAssignments.find((a) => a.botId === targetBotId);
      if (existingAssignment) {
        await startThreadTurn({
          environmentId,
          input: {
            threadId: existingAssignment.threadId,
            message: {
              messageId: newMessageId(),
              role: "user",
              text: trimmed,
              attachments: [],
            },
            runtimeMode:
              existingAssignment.effectiveAccess === "readOnly"
                ? "approval-required"
                : "auto-accept-edits",
            interactionMode: "default",
          },
        });
        setSending(false);
        setComposerText("");
        return;
      }

      const memberEntry = group.members.find((m) => m.botId === targetBotId);
      const roleInTask: SilanBotThreadRole =
        group.lead.kind === "bot" && group.lead.botId === targetBotId
          ? "lead"
          : memberEntry?.role === "reviewer"
            ? "reviewer"
            : "helper";

      const launchRes = await launchBotThread({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          botId: targetBotId,
          projectId: fallbackProjectId,
          groupId: group.id,
          roleInTask,
          autoJoinRole: roleInTask === "reviewer" ? "reviewer" : "member",
          title: `${group.title}: ${trimmed.slice(0, 64)}`,
          initialMessage: trimmed,
          ...(group.conversationId ? { conversationId: group.conversationId } : {}),
        },
      });
      setSending(false);
      const err = extractBotCommandErrorMessage(launchRes, gt);
      if (err !== null) {
        setActionError(err);
        return;
      }
      setComposerText("");
      return;
    }

    // Send to Silan in this Group's conversation
    const currentConv = conversationDetail?.conversation ?? null;
    const pending = makeSilanPendingMessage({
      conversation: currentConv ? { id: currentConv.id, revision: currentConv.revision } : null,
      text: trimmed,
      surface: isElectron ? "desktop" : "web",
      commandId: CommandId.make(randomUUID()),
    });
    if (!pending) {
      setSending(false);
      return;
    }
    if (pending._tag === "Append") {
      await appendSilanMessage({ environmentId, input: pending.input });
    } else {
      await createSilanConversation({ environmentId, input: pending.input });
    }
    setSending(false);
    setComposerText("");
  };

  const silanMessages = conversationDetail?.messages ?? [];

  return (
    <>
      <SidebarInset role="main" className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
        <WorkspacePageHeader electron={isElectron}>
          <div className="flex min-w-0 flex-1 items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <SilanGroupAvatar
                lead={group.lead}
                members={group.members}
                botsById={botsById}
                size={28}
              />
              <h1 data-silan-display="" className="truncate text-sm font-medium text-foreground">
                {boundProject ? `${boundProject.title} / ${group.title}` : group.title}
              </h1>
              <span
                data-silan-mono=""
                className="shrink-0 rounded-md border border-border/80 bg-secondary/50 px-2 py-0.5 text-xs text-muted-foreground"
              >
                {gt("{lead} leads · {count} members", {
                  lead: leadName,
                  count: participantCount,
                })}
              </span>
              {group.lifecycle === "archived" ? (
                <span className="rounded bg-secondary px-1.5 py-0.5 text-2xs text-muted-foreground">
                  {gt("Archived")}
                </span>
              ) : null}
            </div>

            <div
              ref={groupDetailsAnchorRef}
              className="[-webkit-app-region:no-drag] flex shrink-0 items-center gap-1"
            >
              {detailsCardMode === "popover" ? (
                <PopoverTrigger
                  handle={groupDetailsPopoverHandle}
                  render={
                    <Toggle
                      size="sm"
                      variant="ghost"
                      pressed={groupDetailsOpen}
                      aria-label={gt("This Group")}
                    >
                      <SquareMenuIcon className="size-4" />
                      <span className="text-xs">{gt("This Group")}</span>
                    </Toggle>
                  }
                />
              ) : (
                <Toggle
                  size="sm"
                  variant="ghost"
                  pressed={groupDetailsOpen}
                  onPressedChange={() => {
                    if (hostRef) useRightPanelStore.getState().toggleThreadPanel(hostRef, "inline");
                  }}
                  aria-label={gt("This Group")}
                >
                  <SquareMenuIcon className="size-4" />
                  <span className="text-xs">{gt("This Group")}</span>
                </Toggle>
              )}
              <Toggle
                size="sm"
                variant="ghost"
                pressed={rightPanelState.isOpen}
                onPressedChange={handleToggleRightPanel}
                aria-label={gt("Toggle right panel")}
              >
                <PanelRightIcon className="size-4" />
              </Toggle>
            </div>
          </div>
        </WorkspacePageHeader>

        <div data-panel-animations="true" className="flex min-h-0 flex-1 overflow-hidden">
          <ChatCanvas
            store={canvasStore}
            threadRef={hostRef}
            preview={null}
            composerOverlayElement={composerOverlayElement}
          >
            <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
              <ScrollArea className="min-h-0 flex-1">
                <div
                  style={{
                    paddingInlineStart: "calc(1rem + var(--chat-lane-inset-start, 0px))",
                    paddingInlineEnd: "calc(1rem + var(--chat-lane-inset-end, 0px))",
                  }}
                  className="py-6"
                >
                  <div className="mx-auto flex max-w-180 flex-col gap-4">
                    {group.goal ? (
                      <div className="rounded-xl border border-border/70 bg-secondary/25 px-4 py-3">
                        <div className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">
                          {gt("Shared goal")}
                        </div>
                        <p className="mt-1 text-sm text-foreground">{group.goal}</p>
                      </div>
                    ) : null}

                    {groupDecisions.map((decision) => (
                      <GroupDecisionBanner
                        key={decision.id}
                        environmentId={environmentId}
                        decision={decision}
                        botName={botsById.get(decision.botId)?.name ?? decision.botId}
                      />
                    ))}

                    {silanMessages.map((msgItem) => (
                      <div
                        key={msgItem.id}
                        className="ml-auto max-w-[82%] rounded-2xl bg-accent/12 px-4 py-2.5 text-sm text-foreground"
                      >
                        <p className="whitespace-pre-wrap">{msgItem.content}</p>
                        <div
                          data-silan-mono=""
                          className="mt-1 text-right text-2xs text-muted-foreground"
                        >
                          {formatDayAwareTimestamp(msgItem.createdAt, "locale")}
                        </div>
                      </div>
                    ))}

                    {group.conversationId ? (
                      <div className="flex items-start gap-3 rounded-xl border border-border/70 bg-card/70 p-3.5">
                        <SilanMonogramAvatar size={28} label={gt("Silan")} />
                        <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span
                              data-silan-display=""
                              className="text-xs font-medium text-foreground"
                            >
                              {gt("Silan")}
                            </span>
                            {group.lead.kind === "silan" ? (
                              <span className="rounded border border-primary/25 bg-primary/12 px-1.5 py-0.5 text-2xs text-primary">
                                {gt("Lead")}
                              </span>
                            ) : null}
                            <span className="text-xs text-muted-foreground">
                              {gt("Coordinating Group context & handoffs")}
                            </span>
                          </div>
                          <Link
                            to="/silan"
                            search={{ environmentId, conversationId: group.conversationId }}
                            className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                          >
                            {gt("Open Silan thread")}
                            <ArrowUpRightIcon className="size-3" />
                          </Link>
                        </div>
                      </div>
                    ) : null}

                    {groupAssignments.map((assignment) => {
                      const shell = shellsByThreadId.get(assignment.threadId);
                      return (
                        <GroupThreadFeedCard
                          key={assignment.threadId}
                          environmentId={environmentId}
                          groupId={group.id}
                          assignment={assignment}
                          bot={botsById.get(assignment.botId)}
                          branch={shell?.branch ?? null}
                          cwd={boundProject?.workspaceRoot}
                          running={
                            shell?.latestRun ? isThreadShellRunning(shell.latestRun.status) : false
                          }
                          onOpenInPanel={() => openAssignmentInPanel(assignment)}
                        />
                      );
                    })}

                    {silanMessages.length === 0 && groupAssignments.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
                        {gt(
                          "No tasks dispatched in this Group yet. Pick @Lead or a @Bot chip below to kick off work.",
                        )}
                      </div>
                    ) : null}
                  </div>
                </div>
              </ScrollArea>

              {group.lifecycle === "active" ? (
                <div
                  ref={setComposerOverlayElement}
                  style={{
                    paddingInlineStart: "calc(1rem + var(--chat-lane-inset-start, 0px))",
                    paddingInlineEnd: "calc(1rem + var(--chat-lane-inset-end, 0px))",
                  }}
                  className="shrink-0 bg-background pb-4 sm:pb-6"
                >
                  <div className="mx-auto flex w-full max-w-180 flex-col gap-2">
                    {actionError ? (
                      <p role="alert" className="text-xs text-destructive">
                        {actionError}
                      </p>
                    ) : null}

                    <SilanComposerBox
                      textareaRef={composerRef}
                      value={composerText}
                      onChange={setComposerText}
                      onSubmit={() => {
                        void handleSendGroupMessage();
                      }}
                      placeholder={gt("Message the Group or @mention a Bot to assign a slice…")}
                      ariaLabel={gt("Message the Group or @mention a Bot to assign a slice…")}
                      submitLabel={gt("Send Group message")}
                      busy={sending}
                      sendDisabled={sending || composerText.trim().length === 0}
                      footerStartSlot={
                        <>
                          <button
                            type="button"
                            onClick={() => setComposerTarget(TARGET_ALL_SENTINEL)}
                            className={cn(
                              "inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                              composerTarget === TARGET_ALL_SENTINEL
                                ? "bg-silan-accent-surface font-medium text-primary"
                                : "bg-silan-mist text-muted-foreground hover:bg-silan-row hover:text-foreground",
                            )}
                          >
                            <span>@{leadName}</span>
                            <span className="text-3xs opacity-80">({gt("Lead")})</span>
                          </button>
                          {group.members.map((member) => {
                            const memberBot = botsById.get(member.botId);
                            if (!memberBot) return null;
                            const active = composerTarget === member.botId;
                            return (
                              <button
                                key={member.botId}
                                type="button"
                                onClick={() => {
                                  setComposerTarget(member.botId);
                                  composerRef.current?.focus();
                                }}
                                className={cn(
                                  "inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                                  active
                                    ? "bg-silan-accent-surface font-medium text-primary"
                                    : "bg-silan-mist text-muted-foreground hover:bg-silan-row hover:text-foreground",
                                )}
                              >
                                <SilanBotAvatar seed={memberBot.avatar.seed} size={14} />
                                <span>@{memberBot.name}</span>
                              </button>
                            );
                          })}
                        </>
                      }
                    />
                  </div>
                </div>
              ) : null}
            </div>

            {hostRef ? (
              <SilanGroupDetailsCard
                hostRef={hostRef}
                anchor={groupDetailsAnchorRef}
                handle={groupDetailsPopoverHandle}
                environmentId={environmentId}
                group={group}
                bots={bots}
                boundProjectTitle={boundProject?.title ?? null}
                onRequestDissolve={() => setDissolveDialogOpen(true)}
              />
            ) : null}
          </ChatCanvas>
        </div>

        <DissolveGroupDialog
          open={dissolveDialogOpen}
          onOpenChange={setDissolveDialogOpen}
          environmentId={environmentId}
          group={group}
          activeBotIds={activeWorkSummary.activeBotIds}
          primaryBotName={activeWorkSummary.primaryBotName}
          activeCount={activeWorkSummary.activeCount}
        />
      </SidebarInset>
      {hostRef ? (
        <SilanRightPanelHost
          hostRef={hostRef}
          environmentId={environmentId}
          project={boundProject}
          onAddSilanWork={
            groupAssignments[0] ? () => openAssignmentInPanel(groupAssignments[0]!) : () => {}
          }
          silanWorkAvailable={groupAssignments.length > 0}
        />
      ) : null}
    </>
  );
}
