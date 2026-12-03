import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import {
  SilanBotId,
  type SilanBotGroup,
  type SilanBotRosterEntry,
  type SilanBotRunner,
  type SilanBotRunnerOverride,
  type SilanBotRunnerScope,
  type SilanProjectLead,
} from "@t3tools/contracts/silan/bots";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  ArrowUpRightIcon,
  BotIcon,
  CheckIcon,
  ChevronDownIcon,
  PencilIcon,
  PlusIcon,
  XIcon,
} from "lucide-react";
import { useState, type RefObject } from "react";

import { randomUUID } from "../../lib/utils";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { useRightPanelStore } from "../../rightPanelStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import {
  extractBotCommandErrorMessage,
  isBotProviderUnavailableFailure,
  silanBots,
} from "../../silan/bots/botOperations";
import {
  deriveBotAvatarRingState,
  planGroupSpaceSwitch,
  resolveEffectiveBotRunner,
  type BotAvatarRingState,
  type GroupSpaceSwitchPlan,
} from "../../silan/bots/botState.logic";
import {
  BotProviderUnavailableAlert,
  BotRunnerOverrideControl,
  describeBotRunnerUnavailable,
  SilanBotAvatar,
  SilanMonogramAvatar,
  type BotRunnerUnavailableNotice,
} from "../../silan/bots/SilanBotAvatar";
import { silanEnvironmentSearch } from "../../silan/shell/silanSearch";
import { SilanSpaceSeal } from "../../silan/spaces/SilanSpaceSeal";

export type GroupSpaceTileState = "idle" | "working" | "needsYou";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { ThreadDetailsCard } from "../chat/ThreadDetailsCard";
import { ThreadDetailsSection } from "../chat/ThreadDetailsSection";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { PopoverCreateHandle } from "../ui/popover";
import { Textarea } from "../ui/textarea";
import { validateSilanSearch } from "./SilanConversation.logic";
import { showSilanUndoToast } from "./silanUndoToast";

export interface GroupBoundSpaceSummary {
  readonly id: SilanSpaceId;
  readonly title: string;
  readonly isPureResearch: boolean;
}

export function SilanGroupDetailsCard({
  hostRef,
  anchor,
  handle,
  environmentId,
  explicitEnvironmentId,
  group,
  bots,
  spaces = [],
  boundSpace = null,
  spaceTileState = "idle",
  providerEntries = [],
  runnerOverrides,
  providerLabelsByInstanceId,
  runningBotIds,
  waitingBotIds,
  onRequestDissolve,
  onRequestCreateBot,
}: {
  readonly hostRef: ScopedThreadRef;
  readonly anchor: RefObject<Element | null>;
  readonly handle: ReturnType<typeof PopoverCreateHandle>;
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly group: SilanBotGroup;
  readonly bots: ReadonlyArray<SilanBotRosterEntry>;
  readonly spaces?: ReadonlyArray<GroupBoundSpaceSummary>;
  readonly boundSpace?: GroupBoundSpaceSummary | null;
  readonly spaceTileState?: GroupSpaceTileState;
  readonly providerEntries?: ReadonlyArray<ProviderInstanceEntry>;
  readonly runnerOverrides?: ReadonlyArray<SilanBotRunnerOverride> | undefined;
  readonly providerLabelsByInstanceId?: ReadonlyMap<string, string>;
  readonly runningBotIds?: ReadonlySet<SilanBotId>;
  readonly waitingBotIds?: ReadonlySet<SilanBotId>;
  readonly onRequestDissolve: () => void;
  readonly onRequestCreateBot?: (tab: "template" | "silan") => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const urlEnvironmentId = useLocation({
    select: (location) =>
      validateSilanSearch(location.search as Record<string, unknown>).environmentId,
  });
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const envSearch = silanEnvironmentSearch(
    explicitEnvironmentId ??
      urlEnvironmentId ??
      (primaryEnvironmentId !== null && environmentId !== primaryEnvironmentId
        ? environmentId
        : undefined),
  );
  const mutateBotGroup = useAtomCommand(silanBots.mutateBotGroup, { reportFailure: false });
  const mutateBot = useAtomCommand(silanBots.mutateBot, { reportFailure: false });
  const setBotRunnerOverride = useAtomCommand(silanBots.setBotRunnerOverride, {
    reportFailure: false,
  });

  const [editingMeta, setEditingMeta] = useState(false);
  const [draftTitle, setDraftTitle] = useState(group.title);
  const [draftGoal, setDraftGoal] = useState(group.goal ?? "");
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [unavailableError, setUnavailableError] = useState<BotRunnerUnavailableNotice | null>(null);
  const [spaceConflictPlan, setSpaceConflictPlan] = useState<Extract<
    GroupSpaceSwitchPlan,
    { readonly kind: "conflict" }
  > | null>(null);
  const [conflictPendingMode, setConflictPendingMode] = useState<"keep" | "remove" | null>(null);
  const [conflictErrorMessage, setConflictErrorMessage] = useState<string | null>(null);

  const botsById = new Map(bots.map((bot) => [bot.id, bot] as const));
  const spacesById = new Map(spaces.map((space) => [space.id, space] as const));
  const leadName =
    group.lead.kind === "silan"
      ? "Silan"
      : (botsById.get(group.lead.botId)?.name ?? group.lead.botId);

  const availableBotsToAdd = bots.filter(
    (bot) => bot.lifecycle === "active" && !group.members.some((member) => member.botId === bot.id),
  );

  const runUpdate = async (change: {
    readonly action: "update";
    readonly title?: string;
    readonly goal?: string | null;
    readonly spaceId?: SilanSpaceId | null;
    readonly lead?: SilanProjectLead;
    readonly members?: SilanBotGroup["members"];
  }): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    setErrorMessage(null);
    const result = await mutateBotGroup({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          ...change,
          groupId: group.id,
          expectedRevision: group.revision,
        },
      },
    });
    setBusy(false);
    const err = extractBotCommandErrorMessage(result, gt);
    if (err !== null) {
      setErrorMessage(err);
      return false;
    }
    return true;
  };

  const handleSaveMeta = async () => {
    const trimmedTitle = draftTitle.trim() || group.title;
    const trimmedGoal = draftGoal.trim();
    const ok = await runUpdate({
      action: "update",
      title: trimmedTitle,
      goal: trimmedGoal.length > 0 ? trimmedGoal : null,
    });
    if (ok) setEditingMeta(false);
  };

  const handleChangeLead = async (nextLead: SilanProjectLead) => {
    const nextMembers =
      nextLead.kind === "bot" && !group.members.some((member) => member.botId === nextLead.botId)
        ? [...group.members, { botId: nextLead.botId, role: "helper" as const }]
        : group.members;
    await runUpdate({
      action: "update",
      lead: nextLead,
      members: nextMembers,
    });
  };

  const handleSetMemberRole = async (botId: SilanBotId, nextRole: "helper" | "reviewer") => {
    const current = group.members.find((member) => member.botId === botId);
    if (!current || current.role === nextRole) return;
    const nextMembers = group.members.map((member) =>
      member.botId === botId ? { ...member, role: nextRole } : member,
    );
    await runUpdate({ action: "update", members: nextMembers });
  };

  const handleRemoveMember = async (botId: SilanBotId) => {
    if (group.members.length <= 1) return;
    const nextMembers = group.members.filter((member) => member.botId !== botId);
    const nextLead =
      group.lead.kind === "bot" && group.lead.botId === botId
        ? ({ kind: "silan" } as const)
        : group.lead;
    await runUpdate({ action: "update", lead: nextLead, members: nextMembers });
  };

  const handleInviteBot = async (botId: SilanBotId) => {
    await runUpdate({
      action: "update",
      members: [...group.members, { botId, role: "helper" as const }],
    });
  };

  const handleArchiveGroup = async () => {
    if (busy) return;
    const targetEnvironmentId = environmentId;
    const targetEnvSearch = envSearch;
    const targetGroupId = group.id;
    const targetGroupTitle = group.title;
    setBusy(true);
    setErrorMessage(null);

    const result = await mutateBotGroup({
      environmentId: targetEnvironmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "archive",
          groupId: targetGroupId,
          expectedRevision: group.revision,
        },
      },
    });
    setBusy(false);
    const err = extractBotCommandErrorMessage(result, gt);
    if (err !== null || result._tag !== "Success") {
      setErrorMessage(err ?? gt("Operation could not be completed. Please try again."));
      return;
    }

    const archivedRevision = result.value.group.revision;
    appAtomRegistry.refresh(silan.botRosterAtom(targetEnvironmentId));
    await navigate({ to: "/bots", search: targetEnvSearch });
    handleCloseCard();

    showSilanUndoToast({
      message: gt('Archived Group "{title}"', { title: targetGroupTitle }),
      undoErrorTitle: gt("Failed to restore Group"),
      onUndo: async () => {
        const undoResult = await mutateBotGroup({
          environmentId: targetEnvironmentId,
          input: {
            commandId: SilanCommandId.make(randomUUID()),
            change: {
              action: "unarchive",
              groupId: targetGroupId,
              expectedRevision: archivedRevision,
            },
          },
        });
        const undoErr = extractBotCommandErrorMessage(undoResult, gt);
        if (undoErr !== null) {
          throw new Error(undoErr);
        }
        appAtomRegistry.refresh(silan.botRosterAtom(targetEnvironmentId));
        void navigate({
          to: "/groups/$groupId",
          params: { groupId: targetGroupId },
          search: targetEnvSearch,
        });
      },
    });
  };

  const handleRequestSpaceSwitch = async (nextSpaceId: SilanSpaceId | null) => {
    const plan = planGroupSpaceSwitch({
      group,
      botsById,
      nextSpaceId,
    });
    if (plan.kind === "noop") return;
    if (plan.kind === "conflict") {
      setConflictErrorMessage(null);
      setSpaceConflictPlan(plan);
      return;
    }
    await runUpdate({
      action: "update",
      spaceId: plan.nextSpaceId,
    });
  };

  const handleKeepPermanentAndSwitch = async () => {
    if (!spaceConflictPlan || conflictPendingMode !== null) return;
    setConflictPendingMode("keep");
    setConflictErrorMessage(null);

    for (const item of spaceConflictPlan.conflictingBots) {
      const keepRes = await mutateBot({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          change: {
            action: "keepTemporary",
            botId: item.bot.id,
            expectedRevision: item.bot.revision,
          },
        },
      });
      const keepErr = extractBotCommandErrorMessage(keepRes, gt);
      if (keepErr !== null) {
        setConflictPendingMode(null);
        setConflictErrorMessage(keepErr);
        return;
      }
    }

    const updateRes = await mutateBotGroup({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "update",
          groupId: group.id,
          expectedRevision: group.revision,
          spaceId: spaceConflictPlan.nextSpaceId,
        },
      },
    });
    setConflictPendingMode(null);
    const updateErr = extractBotCommandErrorMessage(updateRes, gt);
    if (updateErr !== null) {
      setConflictErrorMessage(updateErr);
      return;
    }
    setSpaceConflictPlan(null);
  };

  const handleRemoveTemporaryAndSwitch = async () => {
    if (
      !spaceConflictPlan ||
      !spaceConflictPlan.canRemoveConflictingBots ||
      conflictPendingMode !== null
    ) {
      return;
    }
    setConflictPendingMode("remove");
    setConflictErrorMessage(null);

    const updateRes = await mutateBotGroup({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "update",
          groupId: group.id,
          expectedRevision: group.revision,
          spaceId: spaceConflictPlan.nextSpaceId,
          members: spaceConflictPlan.remainingMembers,
          ...(spaceConflictPlan.replacementLead ? { lead: spaceConflictPlan.replacementLead } : {}),
        },
      },
    });
    setConflictPendingMode(null);
    const updateErr = extractBotCommandErrorMessage(updateRes, gt);
    if (updateErr !== null) {
      setConflictErrorMessage(updateErr);
      return;
    }
    setSpaceConflictPlan(null);
  };

  const handleSetMemberRunnerOverride = async (
    botId: SilanBotId,
    scope: SilanBotRunnerScope,
    nextRunner: SilanBotRunner | null,
  ) => {
    if (busy) return;
    setBusy(true);
    setErrorMessage(null);
    setUnavailableError(null);
    const result = await setBotRunnerOverride({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        scope,
        botId,
        runner: nextRunner,
      },
    });
    setBusy(false);
    if (nextRunner !== null && isBotProviderUnavailableFailure(result)) {
      setUnavailableError(describeBotRunnerUnavailable(nextRunner, providerEntries, gt));
      return;
    }
    const err = extractBotCommandErrorMessage(result, gt);
    if (err !== null) {
      setErrorMessage(err);
    }
  };

  const handleCloseCard = () => {
    const store = useRightPanelStore.getState();
    store.setThreadPanelOpen(hostRef, "inline", false);
    store.setThreadPanelOpen(hostRef, "popover", false);
  };

  const resolveMemberRing = (
    botId: SilanBotId,
    bot: SilanBotRosterEntry | undefined,
  ): BotAvatarRingState => {
    if (waitingBotIds?.has(botId)) return "needsYou";
    if (runningBotIds?.has(botId)) return "working";
    return bot ? deriveBotAvatarRingState(bot) : "idle";
  };

  const resolveMemberStatusBadge = (
    ring: BotAvatarRingState,
  ): { readonly label: string; readonly className: string } | null => {
    const mk = (label: string, tone: string) => ({
      label,
      className: `text-2xs font-normal ${tone}`,
    });
    switch (ring) {
      case "working":
      case "thinking":
        return mk(gt("Working", { $context: "silan group member status" }), "text-primary");
      case "needsYou":
        return mk(
          gt("Needs approval", { $context: "silan status label" }),
          "text-silan-ochre-foreground",
        );
      case "failed":
        return mk(gt("Failed", { $context: "silan status label" }), "text-destructive");
      case "paused":
        return mk(gt("Paused", { $context: "silan status label" }), "text-muted-foreground");
      default:
        return null;
    }
  };

  const resolveRunnerShortName = (bot: SilanBotRosterEntry | undefined): string => {
    if (!bot) return gt("Bot");
    const instanceId = String(bot.defaultRunner.instanceId);
    const mapped = providerLabelsByInstanceId?.get(instanceId);
    if (mapped) return mapped;
    if (instanceId.toLowerCase().includes("claude")) return "Claude";
    if (instanceId.toLowerCase().includes("codex")) return "Codex";
    if (instanceId.toLowerCase().includes("cursor")) return "Cursor";
    return instanceId;
  };

  const groupOverrideSignature = (runnerOverrides ?? [])
    .filter(
      (item) =>
        (item.scope.kind === "group" && item.scope.groupId === group.id) ||
        (group.conversationId !== null &&
          item.scope.kind === "conversation" &&
          item.scope.conversationId === group.conversationId),
    )
    .map((item) => `${item.botId}:${item.runner.instanceId}:${item.runner.model}`)
    .join(",");

  const contentKey = [
    group.id,
    group.revision,
    editingMeta ? "edit" : "view",
    group.members.length,
    boundSpace?.id ?? "unbound",
    spaces.length,
    runningBotIds?.size ?? 0,
    waitingBotIds?.size ?? 0,
    groupOverrideSignature,
  ].join(":");

  const activeBotsForLead = bots.filter((bot) => bot.lifecycle === "active");
  const conflictTargetSpace =
    spaceConflictPlan && spaceConflictPlan.nextSpaceId !== null
      ? (spacesById.get(spaceConflictPlan.nextSpaceId) ?? null)
      : null;
  const firstConflictEntry = spaceConflictPlan?.conflictingBots[0] ?? null;
  const firstConflictLockedTitle = firstConflictEntry
    ? (spacesById.get(firstConflictEntry.lockedSpaceId)?.title ?? firstConflictEntry.lockedSpaceId)
    : "";

  return (
    <>
      <ThreadDetailsCard
        threadRef={hostRef}
        anchor={anchor}
        handle={handle}
        contentKey={contentKey}
      >
        {() => (
          <div data-testid="group-management-panel">
            {/* ① 这个群：标题与共同目标 */}
            <ThreadDetailsSection
              headingId="silan-group-goal-heading"
              title={gt("This group")}
              separated={false}
              actions={
                <div className="flex items-center gap-0.5">
                  {group.lifecycle === "active" && !editingMeta ? (
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={gt("Edit name and goal")}
                      onClick={() => {
                        setDraftTitle(group.title);
                        setDraftGoal(group.goal ?? "");
                        setEditingMeta(true);
                      }}
                    >
                      <PencilIcon className="size-3.5" />
                    </Button>
                  ) : null}
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={gt("Close This Group")}
                    onClick={handleCloseCard}
                  >
                    <XIcon className="size-3.5" />
                  </Button>
                </div>
              }
            >
              {editingMeta ? (
                <div className="flex flex-col gap-2 px-2.5 py-1">
                  <Input
                    size="sm"
                    value={draftTitle}
                    aria-label={gt("Group name")}
                    onChange={(event) => setDraftTitle(event.target.value)}
                  />
                  <Textarea
                    rows={2}
                    value={draftGoal}
                    aria-label={gt("Group goal")}
                    placeholder={gt("Add a clear Group goal…")}
                    onChange={(event) => setDraftGoal(event.target.value)}
                  />
                  <div className="flex items-center justify-end gap-1.5">
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => setEditingMeta(false)}
                    >
                      {gt("Cancel")}
                    </Button>
                    <Button
                      size="xs"
                      variant="default"
                      disabled={busy}
                      onClick={() => void handleSaveMeta()}
                    >
                      {gt("Save")}
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="px-2.5 py-0.5">
                  <div className="text-sm font-medium text-foreground">{group.title}</div>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground wrap-anywhere">
                    {group.goal ?? gt("No shared goal recorded yet.")}
                  </p>
                </div>
              )}
            </ThreadDetailsSection>

            {/* ② 所属空间 */}
            <ThreadDetailsSection
              headingId="silan-group-space-heading"
              title={gt("Bound space")}
              actions={
                boundSpace ? (
                  group.lifecycle === "active" ? (
                    <button
                      type="button"
                      disabled={busy}
                      data-silan-txt-act=""
                      data-testid="group-remove-space-btn"
                      onClick={() => void handleRequestSpaceSwitch(null)}
                      className="text-2xs disabled:opacity-50"
                    >
                      {gt("Remove from space")}
                    </button>
                  ) : (
                    <Link
                      to="/spaces/$spaceId"
                      params={{ spaceId: boundSpace.id }}
                      search={envSearch}
                      data-silan-txt-act=""
                      className="inline-flex items-center gap-0.5 text-2xs"
                    >
                      <span>{gt("Open space")}</span>
                      <ArrowUpRightIcon className="size-3" />
                    </Link>
                  )
                ) : null
              }
            >
              {boundSpace ? (
                <div className="flex min-h-9 items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs hover:bg-silan-row">
                  <Link
                    to="/spaces/$spaceId"
                    params={{ spaceId: boundSpace.id }}
                    search={envSearch}
                    className="flex min-w-0 flex-1 items-center gap-2 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  >
                    <SilanSpaceSeal
                      space={boundSpace}
                      state={
                        spaceTileState === "needsYou"
                          ? "wait"
                          : spaceTileState === "working"
                            ? "work"
                            : "idle"
                      }
                      size="sm"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium text-foreground">{boundSpace.title}</div>
                      <div className="truncate text-2xs text-muted-foreground">
                        {boundSpace.isPureResearch
                          ? gt("Shares notes and topics in this space")
                          : gt("Shares mounts and notes in this space")}
                      </div>
                    </div>
                  </Link>

                  {group.lifecycle === "active" && spaces.length > 0 ? (
                    <Menu>
                      <MenuTrigger
                        render={
                          <button
                            type="button"
                            disabled={busy}
                            aria-label={gt("Switch space")}
                            data-silan-grp-role-sel=""
                            data-testid="group-switch-space-trigger"
                          />
                        }
                      >
                        <span>{gt("Switch space")}</span>
                        <ChevronDownIcon className="size-3 opacity-75" strokeWidth={1.7} />
                      </MenuTrigger>
                      <MenuPopup align="end" data-testid="group-switch-space-menu">
                        {spaces.map((space) => {
                          const isCurrent = space.id === boundSpace.id;
                          return (
                            <MenuItem
                              key={space.id}
                              onClick={() => void handleRequestSpaceSwitch(space.id)}
                            >
                              <SilanSpaceSeal space={space} size="xs" />
                              <span className="flex-1 truncate">{space.title}</span>
                              {isCurrent ? <CheckIcon className="size-3.5 shrink-0" /> : null}
                            </MenuItem>
                          );
                        })}
                        <MenuSeparator />
                        <MenuItem onClick={() => void handleRequestSpaceSwitch(null)}>
                          <span>{gt("Remove from space (independent Group)")}</span>
                        </MenuItem>
                      </MenuPopup>
                    </Menu>
                  ) : null}
                </div>
              ) : (
                <div className="flex min-h-9 items-center justify-between gap-2 px-2.5 py-1 text-xs">
                  <span className="truncate text-muted-foreground">
                    {gt("Independent Group (not in a space)")}
                  </span>
                  {group.lifecycle === "active" && spaces.length > 0 ? (
                    <Menu>
                      <MenuTrigger
                        render={
                          <button
                            type="button"
                            disabled={busy}
                            aria-label={gt("Move to space")}
                            data-silan-grp-role-sel=""
                            data-testid="group-switch-space-trigger"
                          />
                        }
                      >
                        <span>{gt("Move to space")}</span>
                        <ChevronDownIcon className="size-3 opacity-75" strokeWidth={1.7} />
                      </MenuTrigger>
                      <MenuPopup align="end" data-testid="group-switch-space-menu">
                        {spaces.map((space) => (
                          <MenuItem
                            key={space.id}
                            onClick={() => void handleRequestSpaceSwitch(space.id)}
                          >
                            <SilanSpaceSeal space={space} size="xs" />
                            <span className="flex-1 truncate">{space.title}</span>
                          </MenuItem>
                        ))}
                      </MenuPopup>
                    </Menu>
                  ) : null}
                </div>
              )}
            </ThreadDetailsSection>

            {/* ③ 唯一负责 */}
            <ThreadDetailsSection
              headingId="silan-group-lead-heading"
              title={gt("Single accountable lead")}
              actions={
                group.lifecycle === "active" ? (
                  <Menu>
                    <MenuTrigger
                      render={
                        <button
                          type="button"
                          disabled={busy}
                          data-silan-txt-act=""
                          aria-label={gt("Transfer lead")}
                          className="text-2xs disabled:opacity-50"
                        />
                      }
                    >
                      {gt("Transfer lead…")}
                    </MenuTrigger>
                    <MenuPopup align="end">
                      <MenuItem onClick={() => void handleChangeLead({ kind: "silan" })}>
                        <SilanMonogramAvatar size={18} />
                        <span className="flex-1">Silan</span>
                        {group.lead.kind === "silan" ? <CheckIcon className="size-3.5" /> : null}
                      </MenuItem>
                      {activeBotsForLead.map((bot) => {
                        const isCurrent = group.lead.kind === "bot" && group.lead.botId === bot.id;
                        return (
                          <MenuItem
                            key={bot.id}
                            onClick={() => void handleChangeLead({ kind: "bot", botId: bot.id })}
                          >
                            <SilanBotAvatar seed={bot.avatar.seed} size={18} />
                            <span className="flex-1 truncate">{bot.name}</span>
                            {isCurrent ? <CheckIcon className="size-3.5" /> : null}
                          </MenuItem>
                        );
                      })}
                    </MenuPopup>
                  </Menu>
                ) : null
              }
            >
              <div className="flex min-h-8 items-center gap-2 px-2.5 py-1 text-xs">
                {group.lead.kind === "silan" ? (
                  <SilanMonogramAvatar size={22} />
                ) : (
                  <SilanBotAvatar
                    seed={botsById.get(group.lead.botId)?.avatar.seed ?? "eng"}
                    state={resolveMemberRing(group.lead.botId, botsById.get(group.lead.botId))}
                    size={22}
                  />
                )}
                <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                  {leadName}
                </span>
                <span className="shrink-0 text-2xs text-muted-foreground">
                  {gt("Coordinates tasks & merges")}
                </span>
              </div>
            </ThreadDetailsSection>

            {/* ④ 成员与工作状态 */}
            <ThreadDetailsSection
              headingId="silan-group-members-heading"
              title={gt("Members & status · {count}", { count: group.members.length })}
              actions={
                group.lifecycle === "active" &&
                (availableBotsToAdd.length > 0 || onRequestCreateBot !== undefined) ? (
                  <Menu>
                    <MenuTrigger
                      render={
                        <button
                          type="button"
                          disabled={busy}
                          data-silan-txt-act=""
                          aria-label={gt("Add member to group")}
                          className="text-2xs disabled:opacity-50"
                        />
                      }
                    >
                      {gt("+ Add member")}
                    </MenuTrigger>
                    <MenuPopup align="end">
                      {availableBotsToAdd.length > 0 ? (
                        <MenuGroup>
                          <MenuGroupLabel>{gt("Existing Bots")}</MenuGroupLabel>
                          {availableBotsToAdd.map((bot) => (
                            <MenuItem key={bot.id} onClick={() => void handleInviteBot(bot.id)}>
                              <SilanBotAvatar seed={bot.avatar.seed} size={18} />
                              <span className="truncate">{bot.name}</span>
                            </MenuItem>
                          ))}
                        </MenuGroup>
                      ) : null}
                      {onRequestCreateBot ? (
                        <>
                          {availableBotsToAdd.length > 0 ? <MenuSeparator /> : null}
                          <MenuItem onClick={() => onRequestCreateBot("template")}>
                            <PlusIcon className="size-3.5 text-primary" aria-hidden="true" />
                            <span className="font-medium text-primary">
                              {gt("New from template & invite…")}
                            </span>
                          </MenuItem>
                          <MenuItem onClick={() => onRequestCreateBot("silan")}>
                            <BotIcon
                              className="size-3.5 text-muted-foreground"
                              aria-hidden="true"
                            />
                            <span>{gt("Ask Silan to draft a member")}</span>
                          </MenuItem>
                        </>
                      ) : null}
                    </MenuPopup>
                  </Menu>
                ) : null
              }
            >
              <div className="flex flex-col gap-0.5">
                {group.members.map((member) => {
                  const bot = botsById.get(member.botId);
                  const botName = bot?.name ?? member.botId;
                  const ring = resolveMemberRing(member.botId, bot);
                  const statusBadge = resolveMemberStatusBadge(ring);
                  const effective = bot
                    ? resolveEffectiveBotRunner({
                        bot,
                        runnerOverrides,
                        groupId: group.id,
                        conversationId: group.conversationId,
                      })
                    : null;
                  const runnerName = resolveRunnerShortName(bot);
                  const boundaryShort =
                    member.role === "reviewer"
                      ? gt("Strictly read-only")
                      : gt("Worktree read & write");

                  return (
                    <div
                      key={member.botId}
                      data-testid={`group-member-row-${member.botId}`}
                      className="group/member-row flex flex-col gap-0.5 rounded-lg px-2.5 py-1.5 text-xs hover:bg-silan-row"
                    >
                      <div className="flex items-center gap-2">
                        <Link
                          to="/bots/$botId"
                          params={{ botId: member.botId }}
                          search={envSearch}
                          className="flex min-w-0 flex-1 items-center gap-2 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                        >
                          <SilanBotAvatar
                            seed={bot?.avatar.seed ?? "eng"}
                            state={ring}
                            size={24}
                            alt={botName}
                          />
                          <div className="flex min-w-0 flex-1 items-center gap-1.5">
                            <span className="truncate font-medium text-foreground">{botName}</span>
                            {statusBadge ? (
                              <span className={statusBadge.className}>{statusBadge.label}</span>
                            ) : null}
                          </div>
                        </Link>

                        {group.lifecycle === "active" ? (
                          <Menu>
                            <MenuTrigger
                              render={
                                <button
                                  type="button"
                                  disabled={busy}
                                  aria-label={gt("Role for {name}", { name: botName })}
                                  data-silan-grp-role-sel={member.role === "reviewer" ? "ro" : ""}
                                />
                              }
                            >
                              <span>
                                {member.role === "reviewer" ? gt("Reviewing") : gt("Helping")}
                              </span>
                              <ChevronDownIcon className="size-3 opacity-75" strokeWidth={1.7} />
                            </MenuTrigger>
                            <MenuPopup align="end">
                              <MenuItem
                                onClick={() => void handleSetMemberRole(member.botId, "helper")}
                              >
                                <span className="flex-1">{gt("Helping · Isolated worktree")}</span>
                                {member.role === "helper" ? (
                                  <CheckIcon className="size-3.5" />
                                ) : null}
                              </MenuItem>
                              <MenuItem
                                onClick={() => void handleSetMemberRole(member.botId, "reviewer")}
                              >
                                <span className="flex-1">
                                  {gt("Reviewing · Strictly read-only")}
                                </span>
                                {member.role === "reviewer" ? (
                                  <CheckIcon className="size-3.5" />
                                ) : null}
                              </MenuItem>
                              {group.members.length > 1 ? (
                                <>
                                  <MenuSeparator />
                                  <MenuItem
                                    variant="destructive"
                                    onClick={() => void handleRemoveMember(member.botId)}
                                  >
                                    {gt("Remove from Group")}
                                  </MenuItem>
                                </>
                              ) : null}
                            </MenuPopup>
                          </Menu>
                        ) : (
                          <span data-silan-grp-role-sel={member.role === "reviewer" ? "ro" : ""}>
                            {member.role === "reviewer" ? gt("Reviewing") : gt("Helping")}
                          </span>
                        )}
                      </div>

                      <div className="ps-8">
                        {bot && effective && group.lifecycle === "active" ? (
                          <BotRunnerOverrideControl
                            bot={bot}
                            effectiveRunner={effective.runner}
                            isOverride={effective.isOverride}
                            entries={providerEntries}
                            disabled={busy}
                            scopeLabel={gt("Use for this Group")}
                            subtitleSuffix={boundaryShort}
                            onSelectRunner={(nextRunner) =>
                              void handleSetMemberRunnerOverride(
                                bot.id,
                                { kind: "group", groupId: group.id },
                                nextRunner,
                              )
                            }
                            onResetDefault={() =>
                              void handleSetMemberRunnerOverride(
                                bot.id,
                                effective.overrideScope ?? { kind: "group", groupId: group.id },
                                null,
                              )
                            }
                          />
                        ) : (
                          <div className="truncate text-2xs text-muted-foreground">
                            {runnerName} · {boundaryShort}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </ThreadDetailsSection>

            {unavailableError ? (
              <BotProviderUnavailableAlert notice={unavailableError} className="px-4 pb-2" />
            ) : errorMessage ? (
              <p role="alert" className="px-4 pb-2 text-xs text-destructive">
                {errorMessage}
              </p>
            ) : null}

            {/* ⑤ 底栏：归档收尾 + 解散群 */}
            {group.lifecycle === "active" ? (
              <ThreadDetailsSection
                headingId="silan-group-actions-heading"
                title={gt("Actions")}
                showHeading={false}
              >
                <div className="flex items-center justify-between gap-2 px-1.5 pt-0.5">
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => void handleArchiveGroup()}
                  >
                    {gt("Archive Group")}
                  </Button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={onRequestDissolve}
                    className="cursor-pointer rounded-sm px-1.5 py-1 text-xs font-medium text-destructive hover:underline disabled:opacity-50 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  >
                    {gt("Dissolve Group")}
                  </button>
                </div>
              </ThreadDetailsSection>
            ) : null}
          </div>
        )}
      </ThreadDetailsCard>

      <Dialog
        open={spaceConflictPlan !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && conflictPendingMode === null) {
            setSpaceConflictPlan(null);
            setConflictErrorMessage(null);
          }
        }}
      >
        <DialogPopup
          data-silan-dialog-popup=""
          className="max-w-115"
          data-testid="group-temp-bot-space-dialog"
        >
          <DialogHeader>
            <DialogTitle>
              <span data-silan-display="">
                {conflictTargetSpace
                  ? gt('Move Group to "{space}"?', { space: conflictTargetSpace.title })
                  : gt('Remove Group from "{space}"?', {
                      space: boundSpace?.title ?? firstConflictLockedTitle,
                    })}
              </span>
            </DialogTitle>
            <DialogDescription>
              {spaceConflictPlan &&
              spaceConflictPlan.conflictingBots.length === 1 &&
              firstConflictEntry
                ? gt(
                    '{bot} is a temporary Bot locked to "{lockedSpace}" and cannot follow this Group while temporary.',
                    {
                      bot: firstConflictEntry.bot.name,
                      lockedSpace: firstConflictLockedTitle,
                    },
                  )
                : gt(
                    "{bots} are temporary Bots locked to their original space and cannot follow this Group while temporary.",
                    {
                      bots:
                        spaceConflictPlan?.conflictingBots
                          .map((entry) => entry.bot.name)
                          .join("、") ?? "",
                    },
                  )}
            </DialogDescription>
          </DialogHeader>

          <DialogPanel>
            <div className="flex flex-col gap-2.5">
              {spaceConflictPlan ? (
                <div
                  data-silan-bot-mist=""
                  className="flex flex-col gap-2 rounded-xl px-3.5 py-2.5 text-xs"
                >
                  {spaceConflictPlan.conflictingBots.map((entry) => {
                    const lockedSpace = spacesById.get(entry.lockedSpaceId);
                    const lockedTitle = lockedSpace?.title ?? entry.lockedSpaceId;
                    return (
                      <div key={entry.bot.id} className="flex items-center gap-2">
                        <SilanBotAvatar seed={entry.bot.avatar.seed} size={22} />
                        <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                          {entry.bot.name}
                        </span>
                        <span className="inline-flex shrink-0 items-center gap-1 text-2xs text-muted-foreground">
                          <SilanSpaceSeal
                            space={{ id: entry.lockedSpaceId, title: lockedTitle }}
                            size="2xs"
                          />
                          <span>{gt("Locked to {space}", { space: lockedTitle })}</span>
                        </span>
                      </div>
                    );
                  })}
                  <p className="leading-relaxed text-muted-foreground">
                    {spaceConflictPlan.canRemoveConflictingBots
                      ? gt(
                          "Keep it as permanent to bring it along, or remove it from this Group in one step.",
                        )
                      : gt(
                          "This Bot is the only member in the Group; keep it as permanent before switching spaces.",
                        )}
                    {spaceConflictPlan.replacementLead && spaceConflictPlan.canRemoveConflictingBots
                      ? ` ${gt("Removing it will also hand Group lead back to Silan.")}`
                      : ""}
                  </p>
                </div>
              ) : null}

              {conflictErrorMessage ? (
                <p role="alert" className="text-xs text-destructive">
                  {conflictErrorMessage}
                </p>
              ) : null}
            </div>
          </DialogPanel>

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              disabled={conflictPendingMode !== null}
              onClick={() => {
                setSpaceConflictPlan(null);
                setConflictErrorMessage(null);
              }}
            >
              {gt("Cancel")}
            </Button>
            <Button
              type="button"
              variant="secondary"
              data-testid="group-space-conflict-remove-bot"
              disabled={
                conflictPendingMode !== null || !spaceConflictPlan?.canRemoveConflictingBots
              }
              onClick={() => void handleRemoveTemporaryAndSwitch()}
            >
              {conflictPendingMode === "remove"
                ? gt("Removing & switching…")
                : gt("Remove from Group first")}
            </Button>
            <Button
              type="button"
              variant="default"
              data-testid="group-space-conflict-keep-permanent"
              disabled={conflictPendingMode !== null}
              onClick={() => void handleKeepPermanentAndSwitch()}
            >
              {conflictPendingMode === "keep"
                ? gt("Keeping & switching…")
                : gt("Keep as permanent")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}
