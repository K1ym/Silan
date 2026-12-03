import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  makeSilanPendingMessage,
  resolveSilanClientTimeZone,
  resolveSilanClientUiLocale,
} from "@t3tools/client-runtime/operations/silan";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { hasSilanErrorTag } from "@t3tools/client-runtime/state/silan";
import { CommandId, type EnvironmentId, type ProjectId, type ThreadId } from "@t3tools/contracts";
import {
  SilanBotGroupId,
  SilanBotId,
  type SilanBotGroup,
  type SilanBotGroupMember,
  type SilanBotRosterEntry,
  type SilanBotThreadAssignment,
  type SilanBotThreadRole,
  type SilanProjectLead,
} from "@t3tools/contracts/silan/bots";
import {
  SilanQueuedMessageId,
  SilanRevision,
  type SilanConversationId,
  type SilanConversationMessage,
  type SilanMessageId,
  type SilanQueuedMessage as ContractSilanQueuedMessage,
  type SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import { SilanCommandId, type SilanRunSummary } from "@t3tools/contracts/silan/protocol";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import {
  ArrowUpIcon,
  ArrowUpRightIcon,
  ChevronDownIcon,
  GitBranchIcon,
  InfoIcon,
  PanelRightIcon,
  PlusIcon,
  SquareIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useStore } from "zustand";

import { createChatCanvasStore, resolveChatCanvasModel } from "../../components/chat/canvasStore";
import { ChatCanvas } from "../../components/chat/ChatCanvas";
import ChatMarkdown from "../../components/ChatMarkdown";
import { SILAN_COMPOSER_TEXTAREA_CLASS } from "../../components/silan/SilanComposerBox";
import {
  SilanComposerModelEffortPills,
  type SilanComposerPopoverKind,
} from "../../components/silan/SilanComposerPillControls";
import {
  INITIAL_SILAN_COMPOSER_OVERRIDE_STATE,
  applyComposerEffortSelection,
  applyComposerModelSelection,
  buildSilanComposerModelChoices,
  buildSilanModelSettingsWriteWithFavorites,
  buildSilanRunRequestOverrides,
  isSilanComposerExpanded,
  readRecentSilanModels,
  recordRecentSilanModel,
  resetOnceComposerOverrides,
  resolveEffectiveComposerSelection,
  shouldSubmitSilanComposerKeyDown,
  toggleFavoriteSilanModel,
  type SilanComposerOverrideState,
} from "../../components/silan/silanComposerPill.logic";
import { SilanConfirmDialog } from "../../components/silan/SilanConfirmDialog";
import { SilanGroupDetailsCard } from "../../components/silan/SilanGroupDetailsCard";
import { SilanQueueCloud } from "../../components/silan/SilanQueueCloud";
import {
  INITIAL_SILAN_QUEUE_CLOUD_STATE,
  SILAN_QUEUE_MAX_ITEMS,
  computeReorderBeforeQueuedMessageId,
  extractSilanQueueFailureMessage,
  formatSilanQueueErrorMessage,
  fromServerQueuedMessage,
  mergeWithdrawnQueueItemIntoDraft,
  type SilanQueueTargetMention,
  type SilanQueuedMessage,
} from "../../components/silan/silanQueueCloud.logic";
import { selectSilanQueueState, useSilanQueueStore } from "../../components/silan/silanQueueStore";
import { resolveSilanRightPanelOpenAction } from "../../components/silan/SilanRightPanel.logic";
import { SilanRightPanelHost } from "../../components/silan/SilanRightPanelHost";
import { Button, InlineButton } from "../../components/ui/button";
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
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { PopoverCreateHandle, PopoverTrigger } from "../../components/ui/popover";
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
import { Toggle } from "../../components/ui/toggle";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { WorkspacePageHeader } from "../../components/WorkspacePageHeader";
import { isElectron } from "../../env";
import { useClientSettings, useEnvironmentSettings } from "../../hooks/useSettings";
import { newMessageId, randomUUID } from "../../lib/utils";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import {
  selectThreadPanelOpen,
  selectThreadRightPanelState,
  silanGroupPanelRef,
  useRightPanelStore,
} from "../../rightPanelStore";
import { useProjects, useThreadShells, useThreadVisibleTurnItems } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { providersIgnoringCheckedAtAtom, serverEnvironment } from "../../state/server";
import { silan } from "../../state/silan";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { buildThreadRouteParams } from "../../threadRoutes";
import { silanEnvironmentSearch } from "../shell/silanSearch";
import { silanEnvironmentSelectionAtom } from "../shell/silanShellState";
import { rememberSilanThreadReturnOrigin } from "../shell/silanThreadReturn";
import { useSilanSpaces } from "../spaces/silanSpacesQuery";
import { CreateBotDialog } from "./BotFlows";
import { BotDecisionCard } from "./BotDecisionCard";
import { extractBotCommandErrorMessage, silanBots, useSilanBotWorkspace } from "./botOperations";
import {
  applyGroupAtMention,
  buildMixedMergedGroupQueuePayload,
  CREATE_GROUP_FORM_SECTION_ORDER,
  buildGroupSilanRunRequest,
  buildGroupSilanTimelineEntries,
  clearBotGroupSearchOverlay,
  deriveBotAvatarRingState,
  detectGroupAtTrigger,
  diagnoseBotRunnerAvailability,
  extractLeadingGroupMentionTarget,
  filterAddableGroupBots,
  filterCancelledServerQueueMessages,
  isBotCompatibleWithGroupSpace,
  planGroupQueueMerge,
  resolveBotGroupOverlayState,
  resolveCreateGroupDialogMode,
  resolveEffectiveBotRunner,
  resolveGroupBoundSpace,
  resolveGroupDispatchTarget,
  stripBotGuidancePrefix,
  summarizeGroupActiveWork,
  summarizeGroupMemberPresence,
  tokenizeGroupMentionText,
  validateCreateGroupDraft,
  type BotAvatarRingState,
  type BotGroupDialog,
  type BotGroupSearch,
  type GroupSilanTimelineEntry,
} from "./botState.logic";
import { SilanBotAvatar, SilanGroupAvatar, SilanMonogramAvatar } from "./SilanBotAvatar";
import { SilanSpaceSeal } from "../spaces/SilanSpaceSeal";

import "../../components/silan/silanComposer.css";

const SILAN_LEAD_VALUE = "__silan_lead__";
const NO_SPACE_SENTINEL = "__no_space__";

const emptySilanStateAtom = Atom.make(null);
const emptyRunsAtom = Atom.make<ReadonlyMap<SilanMessageId, SilanRunSummary>>(new Map());
const emptyConfigAtom = Atom.make(null);
const emptyPermissionAtom = Atom.make(false);
const emptyProvidersAtom = Atom.make<ReadonlyArray<never>>([]);
const emptyStreamErrorAtom = Atom.make<"access-denied" | "failed" | null>(null);
const emptyReadinessAtom = Atom.make<{ readonly status: "loading" }>({ status: "loading" });
const emptyBoolAtom = Atom.make(false);
const emptyQueuedMessagesAtom = Atom.make<ReadonlyArray<ContractSilanQueuedMessage>>([]);

function isThreadShellRunning(status: string): boolean {
  return (
    status === "preparing" || status === "queued" || status === "starting" || status === "running"
  );
}

function formatGroupRoleTag(
  role: SilanBotThreadRole | "helper" | "reviewer",
  gt: (text: string) => string,
): { readonly label: string; readonly variant: "" | "lead" | "rev" } {
  if (role === "lead") {
    return { label: gt("Lead"), variant: "lead" };
  }
  if (role === "reviewer") {
    return { label: gt("Reviewing · Strictly read-only"), variant: "rev" };
  }
  return { label: gt("Helping"), variant: "" };
}

function GroupUserBubble({
  text,
  knownNames,
  landed,
}: {
  readonly text: string;
  readonly knownNames: ReadonlyArray<string>;
  readonly landed?: boolean | undefined;
}) {
  const tokens = tokenizeGroupMentionText(text, knownNames);
  return (
    <div
      data-silan-grp-ubub=""
      data-silan-cloud-landed={landed ? "true" : undefined}
      className="whitespace-pre-wrap wrap-anywhere"
    >
      {tokens.map((token) =>
        token.kind === "mention" ? (
          <span key={token.offset} data-silan-mention-chip="" className="me-0.5">
            {token.value}
          </span>
        ) : (
          <span key={token.offset}>{token.value}</span>
        ),
      )}
    </div>
  );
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
  rosterPending = false,
  onCreated,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly bots: ReadonlyArray<SilanBotRosterEntry>;
  readonly initialMemberBotId?: string;
  readonly initialSpaceId?: SilanSpaceId | null;
  readonly initialProjectId?: ProjectId | null;
  readonly rosterPending?: boolean;
  readonly onCreated?: (groupId: SilanBotGroupId) => void;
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

  const initialSelectedSpaceId = initialSpaceId ?? matchedSpaceFromProject ?? null;
  const isBotCompatibleWithSpace = isBotCompatibleWithGroupSpace;

  const [title, setTitle] = useState("");
  const [goal, setGoal] = useState("");
  const [spaceSelection, setSpaceSelection] = useState<string>(
    initialSelectedSpaceId ?? NO_SPACE_SENTINEL,
  );
  const [leadSelection, setLeadSelection] = useState<string>(SILAN_LEAD_VALUE);
  const [draftMembers, setDraftMembers] = useState<ReadonlyArray<DraftGroupMemberRow> | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const effectiveSpaceSelection =
    spaceSelection === NO_SPACE_SENTINEL
      ? NO_SPACE_SENTINEL
      : spaces.some((s) => s.id === spaceSelection)
        ? spaceSelection
        : initialSelectedSpaceId && spaces.some((s) => s.id === initialSelectedSpaceId)
          ? initialSelectedSpaceId
          : NO_SPACE_SENTINEL;
  const targetSpaceIdForBots =
    effectiveSpaceSelection === NO_SPACE_SENTINEL ? null : effectiveSpaceSelection;
  const selectableBots = bots.filter((bot) => isBotCompatibleWithSpace(bot, targetSpaceIdForBots));

  const defaultPreselectedBot =
    (initialMemberBotId
      ? (selectableBots.find((bot) => bot.id === initialMemberBotId) ??
        bots.find((bot) => bot.id === initialMemberBotId))
      : undefined) ??
    selectableBots.find((bot) => bot.tenancy === "permanent") ??
    selectableBots[0] ??
    bots[0];
  const members: ReadonlyArray<DraftGroupMemberRow> =
    draftMembers ??
    (defaultPreselectedBot
      ? [{ rowKey: "default-0", botId: defaultPreselectedBot.id, role: "helper" }]
      : []);
  const updateMembers = (
    updater: (prev: ReadonlyArray<DraftGroupMemberRow>) => ReadonlyArray<DraftGroupMemberRow>,
  ) => {
    setDraftMembers((prev) => updater(prev ?? members));
  };

  const handleSpaceSelectionChange = (next: string) => {
    setSpaceSelection(next);
    const nextTargetSpaceId = next === NO_SPACE_SENTINEL ? null : next;
    const compatible = bots.filter((bot) => isBotCompatibleWithSpace(bot, nextTargetSpaceId));
    if (leadSelection !== SILAN_LEAD_VALUE) {
      const leadBot = bots.find((bot) => bot.id === leadSelection);
      if (leadBot && !isBotCompatibleWithSpace(leadBot, nextTargetSpaceId)) {
        setLeadSelection(SILAN_LEAD_VALUE);
      }
    }
    updateMembers((prev) => {
      const kept = prev.filter((row) => {
        const found = bots.find((bot) => bot.id === row.botId);
        return found ? isBotCompatibleWithSpace(found, nextTargetSpaceId) : false;
      });
      if (kept.length > 0 || compatible.length === 0) return kept;
      const fallback = compatible.find((bot) => bot.tenancy === "permanent") ?? compatible[0]!;
      return [{ rowKey: randomUUID(), botId: fallback.id, role: "helper" }];
    });
  };

  const handleAddMember = () => {
    const pool = selectableBots.length > 0 ? selectableBots : bots;
    const used = new Set(members.map((item) => item.botId));
    const candidate = pool.find((bot) => !used.has(bot.id)) ?? pool[0];
    if (!candidate) return;
    updateMembers((prev) => [
      ...prev,
      {
        rowKey: randomUUID(),
        botId: candidate.id,
        role: prev.length === 1 ? "reviewer" : "helper",
      },
    ]);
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

    const selectedSpace =
      effectiveSpaceSelection === NO_SPACE_SENTINEL
        ? null
        : (spaces.find((s) => s.id === effectiveSpaceSelection) ?? null);
    const defaultMount =
      selectedSpace?.mounts.find((m) => m.status === "ready" && !m.missing && m.isDefault) ??
      selectedSpace?.mounts.find((m) => m.status === "ready" && !m.missing) ??
      selectedSpace?.mounts[0] ??
      null;

    let conversationId = undefined;
    const convRes = await createSilanConversation({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        title: derivedTitle,
        ...(selectedSpace ? { spaceId: selectedSpace.id } : {}),
      },
    });
    if (AsyncResult.isSuccess(convRes)) {
      conversationId = convRes.value.conversation.id;
    }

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
          projectId: selectedSpace
            ? defaultMount
              ? defaultMount.projectId
              : null
            : (initialProjectId ?? null),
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
      if (onCreated) {
        onCreated(result.value.group.id);
        onOpenChange(false);
      } else {
        onOpenChange(false);
        void navigate({
          to: "/groups/$groupId",
          params: { groupId: result.value.group.id },
          search: { environmentId, panel: "manage" },
        });
      }
    }
  };

  const selectedSpaceEntry =
    effectiveSpaceSelection === NO_SPACE_SENTINEL
      ? null
      : (spaces.find((s) => s.id === effectiveSpaceSelection) ?? null);
  const hasBoundRepo = Boolean(
    (selectedSpaceEntry && selectedSpaceEntry.mounts.length > 0) ||
    (!selectedSpaceEntry && initialProjectId),
  );
  const selectedLeadBot =
    leadSelection === SILAN_LEAD_VALUE ? null : bots.find((b) => b.id === leadSelection);
  const dialogMode = resolveCreateGroupDialogMode({
    activeBotCount: bots.length,
    rosterPending,
  });

  const handleOpenCreateBotFirst = () => {
    onOpenChange(false);
    void navigate({
      to: "/bots",
      search: {
        environmentId,
        flow: "create",
        ...(selectedSpaceEntry ? { spaceId: selectedSpaceEntry.id } : {}),
      },
    });
  };

  const renderFormSection = (section: (typeof CREATE_GROUP_FORM_SECTION_ORDER)[number]) => {
    if (section === "goal") {
      return (
        <label
          key="goal"
          data-testid="create-group-section-goal"
          className="flex flex-col gap-1.5 text-xs font-medium text-foreground"
        >
          <span>{gt("What are you solving together?")}</span>
          <Textarea
            rows={2}
            value={goal}
            onChange={(event) => setGoal(event.target.value)}
            placeholder={gt(
              "e.g. Organize this week's release plan and double-check the launch checklist",
            )}
            maxLength={1000}
          />
        </label>
      );
    }

    if (section === "members") {
      return (
        <div
          key="members"
          data-testid="create-group-section-members"
          className="flex flex-col gap-2"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-foreground">
              {gt("Who to bring in & role split")}
            </span>
            <button type="button" data-silan-txt-act="" onClick={handleAddMember}>
              {gt("+ Add another Bot")}
            </button>
          </div>

          <div data-silan-bot-mist="" className="flex flex-col rounded-xl px-3 py-1">
            {/* Lead row */}
            <div className="flex items-center gap-2.5 py-2 text-xs">
              {selectedLeadBot ? (
                <SilanBotAvatar seed={selectedLeadBot.avatar.seed} size={24} />
              ) : (
                <SilanMonogramAvatar size={24} />
              )}
              <Menu>
                <MenuTrigger
                  render={
                    <button
                      type="button"
                      aria-label={gt("Single accountable lead")}
                      className="inline-flex cursor-pointer items-center gap-1 font-medium text-foreground outline-none hover:text-primary"
                    />
                  }
                >
                  <span>{selectedLeadBot ? selectedLeadBot.name : "Silan"}</span>
                  <ChevronDownIcon className="size-3 text-muted-foreground" />
                </MenuTrigger>
                <MenuPopup align="start">
                  <MenuItem onClick={() => setLeadSelection(SILAN_LEAD_VALUE)}>
                    <SilanMonogramAvatar size={18} />
                    <span>Silan</span>
                  </MenuItem>
                  {(selectableBots.length > 0 ? selectableBots : bots).map((bot) => (
                    <MenuItem key={bot.id} onClick={() => setLeadSelection(bot.id)}>
                      <SilanBotAvatar seed={bot.avatar.seed} size={18} />
                      <span>{bot.name}</span>
                    </MenuItem>
                  ))}
                </MenuPopup>
              </Menu>
              <span className="truncate text-2xs text-muted-foreground">
                {gt("Coordinates tasks & merges")}
              </span>
              <span data-silan-grp-role-tag="lead" className="ms-auto">
                {gt("Single lead")}
              </span>
            </div>

            {/* Member rows */}
            {members.map((row) => {
              const selectedBot = bots.find((b) => b.id === row.botId);
              return (
                <div
                  key={row.rowKey}
                  className="flex items-center gap-2.5 border-t border-border/70 py-2 text-xs"
                >
                  <SilanBotAvatar seed={selectedBot?.avatar.seed ?? "eng"} size={24} />
                  <Menu>
                    <MenuTrigger
                      render={
                        <button
                          type="button"
                          aria-label={gt("Member Bot")}
                          className="inline-flex cursor-pointer items-center gap-1 font-medium text-foreground outline-none hover:text-primary"
                        />
                      }
                    >
                      <span>{selectedBot?.name ?? row.botId}</span>
                      <ChevronDownIcon className="size-3 text-muted-foreground" />
                    </MenuTrigger>
                    <MenuPopup align="start">
                      {(selectableBots.length > 0 ? selectableBots : bots).map((bot) => (
                        <MenuItem
                          key={bot.id}
                          onClick={() =>
                            updateMembers((prev) =>
                              prev.map((item) =>
                                item.rowKey === row.rowKey ? { ...item, botId: bot.id } : item,
                              ),
                            )
                          }
                        >
                          <SilanBotAvatar seed={bot.avatar.seed} size={18} />
                          <span>{bot.name}</span>
                        </MenuItem>
                      ))}
                    </MenuPopup>
                  </Menu>

                  <span className="min-w-0 flex-1 truncate text-2xs text-muted-foreground">
                    {row.role === "reviewer"
                      ? gt("Strictly read-only, file edits blocked")
                      : hasBoundRepo
                        ? gt("Edits files in an isolated copy")
                        : gt("Member (notes & topics)")}
                  </span>

                  <Menu>
                    <MenuTrigger
                      render={
                        <button
                          type="button"
                          aria-label={gt("Member role")}
                          data-silan-grp-role-sel=""
                          data-surface="paper"
                          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap"
                        />
                      }
                    >
                      <span>{row.role === "reviewer" ? gt("Reviewing") : gt("Helping")}</span>
                      <ChevronDownIcon className="size-3 opacity-75" />
                    </MenuTrigger>
                    <MenuPopup align="end">
                      <MenuItem
                        onClick={() =>
                          updateMembers((prev) =>
                            prev.map((item) =>
                              item.rowKey === row.rowKey ? { ...item, role: "helper" } : item,
                            ),
                          )
                        }
                      >
                        {gt("Helping · Can edit files")}
                      </MenuItem>
                      <MenuItem
                        onClick={() =>
                          updateMembers((prev) =>
                            prev.map((item) =>
                              item.rowKey === row.rowKey ? { ...item, role: "reviewer" } : item,
                            ),
                          )
                        }
                      >
                        {gt("Reviewing · Strictly read-only")}
                      </MenuItem>
                    </MenuPopup>
                  </Menu>

                  {members.length > 1 ? (
                    <button
                      type="button"
                      aria-label={gt("Remove member")}
                      onClick={() =>
                        updateMembers((prev) => prev.filter((item) => item.rowKey !== row.rowKey))
                      }
                      className="inline-grid size-5 cursor-pointer place-items-center rounded-sm text-muted-foreground outline-none hover:text-foreground"
                    >
                      <XIcon className="size-3.5" />
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      );
    }

    return (
      <div
        key="details"
        data-testid="create-group-section-details"
        className="grid grid-cols-1 gap-3 sm:grid-cols-2"
      >
        <label className="flex flex-col gap-1.5 text-xs text-muted-foreground">
          <span className="flex items-center justify-between gap-2">
            <span className="font-medium text-foreground">{gt("Group name (optional)")}</span>
            <span>{gt("Leave blank to auto-name")}</span>
          </span>
          <Input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder={gt("Leave blank to name it after the goal")}
            maxLength={160}
          />
        </label>

        <div className="flex flex-col gap-1.5 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">{gt("Space (optional)")}</span>
          <Select
            value={effectiveSpaceSelection}
            onValueChange={(next) => {
              if (next) handleSpaceSelectionChange(next);
            }}
          >
            <SelectTrigger aria-label={gt("Space (optional)")}>
              <SelectValue>
                {selectedSpaceEntry ? (
                  <span className="inline-flex items-center gap-2">
                    <SilanSpaceSeal space={selectedSpaceEntry} size="xs" />
                    <span className="truncate">{selectedSpaceEntry.title}</span>
                  </span>
                ) : (
                  gt("No bound space (independent)")
                )}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value={NO_SPACE_SENTINEL}>
                {gt("No bound space (independent)")}
              </SelectItem>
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
      </div>
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup data-silan-dialog-popup="" className="max-w-135">
        <DialogHeader>
          <DialogTitle>
            <span data-silan-display="">{gt("New group")}</span>
          </DialogTitle>
          <DialogDescription>
            {gt(
              "Bring companions together for one concrete goal: one lead makes the call, while others help in isolated copies or review read-only.",
            )}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          {dialogMode === "loading" ? (
            <p className="text-sm text-muted-foreground" role="status">
              {gt("Loading Bot roster…")}
            </p>
          ) : dialogMode === "needsBot" ? (
            <div
              data-silan-bot-mist=""
              data-testid="create-group-zero-bots"
              className="flex flex-col gap-3 rounded-xl p-4"
            >
              <p className="text-sm text-foreground">
                {gt("Create your first Bot before starting a Group.")}
              </p>
              <p className="text-xs text-muted-foreground">
                {gt(
                  "Groups bring Silan and your Bots together on one shared goal. Start with a template or blank Bot, then invite it into a Group.",
                )}
              </p>
              <div className="pt-1">
                <Button type="button" variant="default" onClick={handleOpenCreateBotFirst}>
                  <PlusIcon className="size-3.5" aria-hidden="true" />
                  <span>{gt("Create a Bot first")}</span>
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-3.5">
              {CREATE_GROUP_FORM_SECTION_ORDER.map((section) => renderFormSection(section))}

              {errorMessage ? (
                <p role="alert" className="text-xs text-destructive">
                  {errorMessage}
                </p>
              ) : null}
            </div>
          )}
        </DialogPanel>

        <DialogFooter>
          <Button
            type="button"
            variant="secondary"
            disabled={submitting}
            onClick={() => onOpenChange(false)}
          >
            {gt("Cancel")}
          </Button>
          {dialogMode === "form" ? (
            <Button
              type="button"
              variant="default"
              disabled={submitting}
              onClick={() => void handleCreate()}
            >
              {submitting ? gt("Creating…") : gt("New group")}
            </Button>
          ) : null}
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
  activeBranch,
  onDissolved,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly group: SilanBotGroup;
  readonly activeBotIds: ReadonlyArray<SilanBotId>;
  readonly primaryBotName: string | null;
  readonly activeCount: number;
  readonly activeBranch?: string | null;
  readonly onDissolved?: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const stopBot = useAtomCommand(silanBots.stopBot, { reportFailure: false });
  const mutateBotGroup = useAtomCommand(silanBots.mutateBotGroup, { reportFailure: false });

  const finishExit = () => {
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
    const err = extractBotCommandErrorMessage(result, gt);
    if (err !== null) {
      throw new Error(err);
    }
    finishExit();
  };

  const handleStopAndDissolve = async () => {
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
        throw new Error(stopErr);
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
    const err = extractBotCommandErrorMessage(archiveRes, gt);
    if (err !== null) {
      throw new Error(err);
    }
    finishExit();
  };

  const hasActiveTasks = activeCount > 0;
  const consequence = hasActiveTasks
    ? activeBranch
      ? gt(
          "{bot} still has {count} active task(s) running in this Group ({branch}); dissolving will stop them first.",
          {
            bot: primaryBotName ?? gt("Bot"),
            count: activeCount,
            branch: activeBranch,
          },
        )
      : gt(
          "{bot} still has {count} active task(s) running in this Group; dissolving will stop them first.",
          {
            bot: primaryBotName ?? gt("Bot"),
            count: activeCount,
          },
        )
    : gt("Dissolving removes this Group from the active list.");

  return (
    <SilanConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={gt('Dissolve "{title}"?', { title: group.title })}
      consequence={consequence}
      detail={gt(
        "Group chat history, notes already written to the space, and committed branch changes stay intact: no code is lost.",
      )}
      confirmLabel={hasActiveTasks ? gt("Stop tasks & dissolve") : gt("Dissolve Group")}
      pendingLabel={gt("Dissolving…")}
      alternativeAction={
        hasActiveTasks
          ? {
              label: gt("Archive Group instead"),
              pendingLabel: gt("Archiving…"),
              onAction: handleArchiveOnly,
            }
          : undefined
      }
      onConfirm={handleStopAndDissolve}
    />
  );
}

function RenameGroupDialog({
  environmentId,
  group,
  onOpenChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly group: SilanBotGroup;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const mutateBotGroup = useAtomCommand(silanBots.mutateBotGroup, { reportFailure: false });
  const [titleDraft, setTitleDraft] = useState(group.title);
  const [goalDraft, setGoalDraft] = useState(group.goal ?? "");
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSave = async () => {
    const trimmedTitle = titleDraft.trim();
    if (saving || trimmedTitle.length === 0) return;
    setSaving(true);
    setErrorMessage(null);
    const trimmedGoal = goalDraft.trim();
    const res = await mutateBotGroup({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "update",
          groupId: group.id,
          expectedRevision: group.revision,
          title: trimmedTitle,
          goal: trimmedGoal.length > 0 ? trimmedGoal : null,
        },
      },
    });
    setSaving(false);
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) {
      setErrorMessage(err);
      return;
    }
    onOpenChange(false);
  };

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-110" data-testid="rename-group-dialog">
        <DialogHeader>
          <DialogTitle>
            <span data-silan-display="">{gt("Rename")}</span>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3">
            <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
              <span>{gt("Group name")}</span>
              <Input
                value={titleDraft}
                aria-label={gt("Group name")}
                onChange={(event) => setTitleDraft(event.target.value)}
                maxLength={120}
              />
            </label>
            <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
              <span>{gt("Group goal")}</span>
              <Textarea
                rows={2}
                value={goalDraft}
                aria-label={gt("Group goal")}
                placeholder={gt("Add a clear Group goal…")}
                onChange={(event) => setGoalDraft(event.target.value)}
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
            disabled={saving || titleDraft.trim().length === 0}
            onClick={() => void handleSave()}
          >
            {gt("Save")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function AddGroupMemberDialog({
  environmentId,
  group,
  bots,
  onOpenChange,
  onRequestCreateBot,
}: {
  readonly environmentId: EnvironmentId;
  readonly group: SilanBotGroup;
  readonly bots: ReadonlyArray<SilanBotRosterEntry>;
  readonly onOpenChange: (open: boolean) => void;
  readonly onRequestCreateBot: (tab: "template" | "silan") => void;
}) {
  const gt = useGT();
  const mutateBotGroup = useAtomCommand(silanBots.mutateBotGroup, { reportFailure: false });
  const [addingBotId, setAddingBotId] = useState<SilanBotId | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const availableBots = filterAddableGroupBots(bots, group);

  const handleInvite = async (botId: SilanBotId) => {
    if (addingBotId !== null) return;
    setAddingBotId(botId);
    setErrorMessage(null);
    const res = await mutateBotGroup({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "update",
          groupId: group.id,
          expectedRevision: group.revision,
          members: [...group.members, { botId, role: "helper" as const }],
        },
      },
    });
    setAddingBotId(null);
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) {
      setErrorMessage(err);
      return;
    }
    onOpenChange(false);
  };

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-115" data-testid="add-group-member-dialog">
        <DialogHeader>
          <DialogTitle>
            <span data-silan-display="">{gt("Add member")}</span>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3">
            {availableBots.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                <div className="text-xs text-muted-foreground">{gt("Existing Bots")}</div>
                <div className="flex flex-col gap-1">
                  {availableBots.map((bot) => (
                    <button
                      key={bot.id}
                      type="button"
                      disabled={addingBotId !== null}
                      onClick={() => void handleInvite(bot.id)}
                      className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-start text-sm hover:bg-silan-row disabled:opacity-50"
                    >
                      <SilanBotAvatar seed={bot.avatar.seed} size={24} alt={bot.name} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium text-foreground">
                          {bot.name}
                        </span>
                        {bot.summary ? (
                          <span className="block truncate text-xs text-muted-foreground">
                            {bot.summary}
                          </span>
                        ) : null}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={addingBotId !== null}
                onClick={() => {
                  onOpenChange(false);
                  onRequestCreateBot("template");
                }}
              >
                {gt("New from template & invite…")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={addingBotId !== null}
                onClick={() => {
                  onOpenChange(false);
                  onRequestCreateBot("silan");
                }}
              >
                {gt("Ask Silan to draft a member")}
              </Button>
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
            variant="ghost"
            disabled={addingBotId !== null}
            onClick={() => onOpenChange(false)}
          >
            {gt("Cancel")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

interface GroupInlineNotice {
  readonly id: string;
  readonly groupId: SilanBotGroupId;
  readonly createdAt: string;
  readonly sortMs: number;
  readonly userText: string;
  readonly speakerKind: "bot" | "silan";
  readonly botName?: string;
  readonly avatarSeed?: string;
  readonly role?: SilanBotThreadRole | "helper" | "reviewer";
  readonly reason:
    | "unauthenticated"
    | "notInstalled"
    | "disabled"
    | "unavailable"
    | "silanUnconfigured"
    | "failed";
  readonly providerLabel?: string;
  readonly detail?: string;
}

function createGroupInlineNotice(
  groupId: SilanBotGroupId,
  notice: Omit<GroupInlineNotice, "id" | "groupId" | "createdAt" | "sortMs">,
): GroupInlineNotice {
  const nowMs = Date.now();
  return {
    ...notice,
    id: randomUUID(),
    groupId,
    createdAt: new Date(nowMs).toISOString(),
    sortMs: nowMs,
  };
}

function GroupInlineNoticeRow({
  environmentId,
  notice,
  knownMentionNames,
}: {
  readonly environmentId: EnvironmentId;
  readonly notice: GroupInlineNotice;
  readonly knownMentionNames: ReadonlyArray<string>;
}) {
  const gt = useGT();
  const timestampFormat = useEnvironmentSettings(environmentId, (s) => s.timestampFormat);
  const roleTag = notice.role ? formatGroupRoleTag(notice.role, gt) : null;
  const speakerName = notice.speakerKind === "silan" ? "Silan" : (notice.botName ?? gt("Bot"));
  const provider = notice.providerLabel ?? gt("provider");

  const body = (() => {
    switch (notice.reason) {
      case "unauthenticated":
        return {
          text: gt("{bot} hasn't signed in to {provider} yet and can't reply.", {
            bot: speakerName,
            provider,
          }),
          linkLabel: gt("Sign in in Settings"),
        };
      case "notInstalled":
        return {
          text: gt("{bot} can't reply because {provider} isn't installed on this computer.", {
            bot: speakerName,
            provider,
          }),
          linkLabel: gt("Open Settings"),
        };
      case "disabled":
        return {
          text: gt("{bot} can't reply because {provider} is turned off in Settings.", {
            bot: speakerName,
            provider,
          }),
          linkLabel: gt("Open Settings"),
        };
      case "unavailable":
        return {
          text: gt("{bot} can't reply because {provider} is currently unavailable.", {
            bot: speakerName,
            provider,
          }),
          linkLabel: gt("Open Settings"),
        };
      case "silanUnconfigured":
        return {
          text: gt("Silan doesn't have a model configured yet and can't reply."),
          linkLabel: gt("Open Settings"),
        };
      case "failed":
        return {
          text: notice.detail ?? gt("Couldn't send this message. Please try again."),
          linkLabel: null,
        };
    }
  })();

  return (
    <div className="flex flex-col gap-4" data-testid="group-inline-notice">
      <GroupUserBubble text={notice.userText} knownNames={knownMentionNames} />
      <div data-silan-grp-msg="" role="alert">
        {notice.speakerKind === "silan" ? (
          <SilanMonogramAvatar size={28} label="Silan" />
        ) : (
          <SilanBotAvatar
            seed={notice.avatarSeed ?? "eng"}
            state="failed"
            size={28}
            alt={speakerName}
          />
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-medium text-foreground">{speakerName}</span>
            {roleTag ? (
              <span data-silan-grp-role-tag={roleTag.variant}>{roleTag.label}</span>
            ) : null}
            <span data-silan-grp-status="wait">{gt("Can't reply")}</span>
            <span data-silan-mono="" className="text-2xs text-muted-foreground">
              {formatDayAwareTimestamp(notice.createdAt, timestampFormat)}
            </span>
          </div>
          <div
            data-silan-grp-mtx=""
            className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm text-muted-foreground"
          >
            <span>{body.text}</span>
            {body.linkLabel ? (
              <Link
                to="/settings/providers"
                data-silan-txt-act=""
                className="inline-flex items-center gap-0.5 font-medium text-foreground underline underline-offset-4"
              >
                <span>{body.linkLabel}</span>
                <ArrowUpRightIcon aria-hidden="true" className="size-3" />
              </Link>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

function GroupSilanAssistantRow({
  environmentId,
  conversationId,
  run,
  createdAt,
  showLeadTag,
  cwd,
}: {
  readonly environmentId: EnvironmentId;
  readonly conversationId: SilanConversationId;
  readonly run: SilanRunSummary;
  readonly createdAt: string;
  readonly showLeadTag: boolean;
  readonly cwd: string | undefined;
}) {
  const gt = useGT();
  const timestampFormat = useEnvironmentSettings(environmentId, (s) => s.timestampFormat);
  const text = useAtomValue(silan.runText(environmentId)(conversationId)(run.id));
  const hasText = text.trim().length > 0;
  const isQueued = run.status === "queued";
  const isRunning = run.status === "running";
  const isInFlight = isQueued || isRunning;
  const isFailed = run.status === "failed";
  const isInterrupted = run.status === "interrupted";

  if (!hasText && !isInFlight && !isFailed && !isInterrupted) return null;

  const failureNote = (() => {
    if (isInterrupted) {
      return {
        text: gt("Silan stopped before finishing this reply."),
        showSettings: false,
      };
    }
    if (!isFailed) return null;
    switch (run.failure) {
      case "modelTimeout":
        return {
          text: gt(
            "Silan's model timed out before replying. Check your model settings or try again.",
          ),
          showSettings: true,
        };
      case "rateLimited":
        return {
          text: gt("Silan's model provider hit a rate limit or quota limit."),
          showSettings: true,
        };
      case "modelUnavailable":
        return {
          text: gt("Silan's selected model is currently unavailable."),
          showSettings: true,
        };
      case "visionUnsupported":
        return {
          text: gt("Silan's selected model doesn't support images. Switch models in Settings."),
          showSettings: true,
        };
      case "budgetExceeded":
        return {
          text: gt("Silan stopped after reaching the run limit."),
          showSettings: true,
        };
      case "invalidResponse":
        return {
          text: gt("Silan received an unreadable response from the model provider."),
          showSettings: false,
        };
      case "accessChanged":
        return {
          text: gt("Permissions or settings changed while Silan was replying."),
          showSettings: true,
        };
      default:
        return {
          text: gt("Silan's model provider returned an error and couldn't reply."),
          showSettings: true,
        };
    }
  })();
  const failedStatusLabel = gt("Failed", { $context: "silan status label" });
  return (
    <div data-silan-grp-msg="" data-testid={`group-silan-run-${run.id}`}>
      <SilanMonogramAvatar size={28} label="Silan" />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-medium text-foreground">Silan</span>
          {showLeadTag ? (
            <span data-silan-grp-role-tag="lead">
              {gt("Lead", { $context: "silan group lead badge" })}
            </span>
          ) : null}
          {isRunning ? <span data-silan-grp-status="">{gt("Replying…")}</span> : null}
          {isQueued ? <span data-silan-grp-status="">{gt("Queued")}</span> : null}
          {failureNote ? <span data-silan-grp-status="wait">{failedStatusLabel}</span> : null}
          <span data-silan-mono="" className="text-2xs text-muted-foreground">
            {formatDayAwareTimestamp(createdAt, timestampFormat)}
          </span>
        </div>
        {hasText ? (
          <div data-silan-grp-mtx="">
            <ChatMarkdown text={text} cwd={cwd} />
          </div>
        ) : isRunning ? (
          <p className="text-sm text-muted-foreground">{gt("Thinking…")}</p>
        ) : isQueued ? (
          <p className="text-sm text-muted-foreground">
            {gt("Waiting for the current reply to finish…")}
          </p>
        ) : null}
        {failureNote ? (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm text-muted-foreground"
          >
            <span>{failureNote.text}</span>
            {failureNote.showSettings ? (
              <Link
                to="/settings/providers"
                data-silan-txt-act=""
                className="inline-flex items-center gap-0.5 font-medium text-foreground underline underline-offset-4"
              >
                <span>{gt("Open Settings")}</span>
                <ArrowUpRightIcon aria-hidden="true" className="size-3" />
              </Link>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function GroupBotStreamEntry({
  environmentId,
  groupId,
  assignment,
  bot,
  ringState,
  branch,
  running,
  waiting,
  cwd,
  knownMentionNames,
  silanUserTexts,
  onOpenDiffInPanel,
}: {
  readonly environmentId: EnvironmentId;
  readonly groupId: SilanBotGroupId;
  readonly assignment: SilanBotThreadAssignment;
  readonly bot: SilanBotRosterEntry | undefined;
  readonly ringState: BotAvatarRingState;
  readonly branch: string | null;
  readonly running: boolean;
  readonly waiting: boolean;
  readonly cwd: string | undefined;
  readonly knownMentionNames: ReadonlyArray<string>;
  readonly silanUserTexts: ReadonlySet<string>;
  readonly onOpenDiffInPanel: () => void;
}) {
  const gt = useGT();
  const timestampFormat = useEnvironmentSettings(environmentId, (s) => s.timestampFormat);
  const threadRef = scopeThreadRef(environmentId, assignment.threadId);
  const turnItems = useThreadVisibleTurnItems(threadRef);
  const roleTag = formatGroupRoleTag(assignment.roleInTask, gt);
  const threadParams = buildThreadRouteParams(threadRef);
  const botName = bot?.name ?? assignment.botId;

  const assistantMessages = turnItems.flatMap((projected) =>
    projected.item.type === "assistant_message" ? [projected.item] : [],
  );
  const directUserMessages = turnItems.flatMap((projected) => {
    if (projected.item.type !== "user_message") return [];
    const cleaned = stripBotGuidancePrefix(projected.item.text).trim();
    if (!cleaned || silanUserTexts.has(cleaned)) return [];
    return [{ id: projected.item.id, text: cleaned }];
  });
  const latestCheckpoint = [...turnItems]
    .reverse()
    .find((projected) => projected.item.type === "checkpoint" && projected.item.files.length > 0);
  const checkpointFiles =
    latestCheckpoint && latestCheckpoint.item.type === "checkpoint"
      ? latestCheckpoint.item.files
      : [];

  const statusHeadline =
    bot?.activity.threadId === assignment.threadId ? bot.activity.headline?.trim() : undefined;
  const statusChip = waiting
    ? { label: statusHeadline || gt("Needs approval"), variant: "wait" as const }
    : running || ringState === "working" || ringState === "thinking"
      ? { label: statusHeadline || gt("Working…"), variant: "work" as const }
      : null;

  const showWorkTrack =
    assignment.effectiveAccess !== "readOnly" && (Boolean(branch) || checkpointFiles.length > 0);

  return (
    <div className="flex flex-col gap-4">
      {directUserMessages.length > 1
        ? directUserMessages
            .slice(1)
            .map((uMsg) => (
              <GroupUserBubble key={uMsg.id} text={uMsg.text} knownNames={knownMentionNames} />
            ))
        : null}

      <div data-silan-grp-msg="">
        <SilanBotAvatar
          seed={bot?.avatar.seed ?? "eng"}
          state={ringState}
          size={28}
          alt={botName}
        />
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-medium text-foreground">{botName}</span>
            <span data-silan-grp-role-tag={roleTag.variant}>{roleTag.label}</span>
            {statusChip ? (
              <span data-silan-grp-status={statusChip.variant === "wait" ? "wait" : ""}>
                {statusChip.label}
              </span>
            ) : null}
            <span data-silan-mono="" className="text-2xs text-muted-foreground">
              {formatDayAwareTimestamp(assignment.updatedAt, timestampFormat)}
            </span>
          </div>

          {assistantMessages.length > 0 ? (
            <div data-silan-grp-mtx="" className="flex flex-col gap-2">
              {assistantMessages.slice(-2).map((msgItem) => (
                <div key={msgItem.id}>
                  <ChatMarkdown text={msgItem.text} cwd={cwd} />
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              {assignment.headline ??
                (running
                  ? gt("Starting task…")
                  : gt("Task recorded. Expand to inspect full tool output."))}
            </p>
          )}

          {showWorkTrack ? (
            <div data-silan-work-track="">
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                {branch ? (
                  <span data-silan-grp-fchip="" data-silan-mono="">
                    <GitBranchIcon className="size-3 shrink-0" />
                    <span>{branch}</span>
                  </span>
                ) : null}
                {checkpointFiles.slice(0, 3).map((file) => {
                  const shortPath = file.path.split("/").at(-1) ?? file.path;
                  return (
                    <span key={file.path} data-silan-grp-fchip="" data-silan-mono="">
                      <span className="text-foreground">{shortPath}</span>
                      {file.additions > 0 ? (
                        <span className="text-silan-ok">+{file.additions}</span>
                      ) : null}
                      {file.deletions > 0 ? (
                        <span className="text-destructive">−{file.deletions}</span>
                      ) : null}
                    </span>
                  );
                })}
                <button type="button" data-silan-txt-act="" onClick={onOpenDiffInPanel}>
                  {gt("View diff in panel")}
                </button>
                <Link
                  to="/$environmentId/$threadId"
                  params={threadParams}
                  data-silan-txt-act=""
                  data-tone="muted"
                  onClick={() => {
                    rememberSilanThreadReturnOrigin(threadRef, {
                      kind: "group",
                      explicitEnvironmentId: environmentId,
                      groupId,
                    });
                  }}
                  className="inline-flex items-center gap-0.5"
                >
                  <span>{gt("Expand")}</span>
                  <ArrowUpRightIcon className="size-3" />
                </Link>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

interface GroupAtOption {
  readonly id: string;
  readonly name: string;
  readonly kind: "bot" | "silan";
  readonly avatarSeed?: string;
  readonly ringState?: BotAvatarRingState;
  readonly subtitle: string;
  readonly statusLabel: string | null;
  readonly statusTone: "work" | "wait" | null;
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
  const router = useRouter();
  const sendShortcut = useClientSettings((settings) => settings.sendShortcut);
  const selection = useAtomValue(silanEnvironmentSelectionAtom(search.environmentId));
  const environmentId = selection.status === "select-environment" ? null : selection.environmentId;
  const workspace = useSilanBotWorkspace(environmentId);
  const spacesView = useSilanSpaces(environmentId);
  const allProjects = useProjects();
  const threadShells = useThreadShells(environmentId !== null);
  const serverConfig = useAtomValue(
    environmentId !== null ? serverEnvironment.configValueAtom(environmentId) : emptyConfigAtom,
  );
  const rawProviders = useAtomValue(
    environmentId !== null ? providersIgnoringCheckedAtAtom(environmentId) : emptyProvidersAtom,
  );

  const launchBotThread = useAtomCommand(silanBots.launchBotThread, { reportFailure: false });
  const mutateBotGroup = useAtomCommand(silanBots.mutateBotGroup, { reportFailure: false });
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  const interruptThreadTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const createSilanConversation = useAtomCommand(silan.createConversation, {
    reportFailure: false,
  });
  const appendSilanMessage = useAtomCommand(silan.appendUserMessage, {
    reportFailure: false,
  });
  const stopSilanRun = useAtomCommand(silan.stopRun, { reportFailure: false });
  const mutateQueue = useAtomCommand(silan.mutateQueue, { reportFailure: false });
  const listQueue = useAtomCommand(silan.listQueue, { reportFailure: false });
  const [stoppingGroup, setStoppingGroup] = useState(false);

  const [composerOverlayElement, setComposerOverlayElement] = useState<HTMLDivElement | null>(null);
  const [canvasStore] = useState(() => createChatCanvasStore());
  const [groupDetailsPopoverHandle] = useState(() => PopoverCreateHandle());
  const groupDetailsAnchorRef = useRef<HTMLElement | null>(null);

  const [localDialog, setLocalDialog] = useState<BotGroupDialog | null>(null);
  const dissolveDismissedByCompletionRef = useRef(false);
  // Kept alive behind Settings: URL-driven dialogs and panels must not open over it.
  const { background } = useSidebarInsetBackground();
  const overlayState = resolveBotGroupOverlayState(search, localDialog);
  const activeDialog = background ? null : overlayState.activeDialog;
  const openManagePanel = background ? false : overlayState.openManagePanel;
  const dissolveDialogOpen = activeDialog === "dissolve";
  const renameDialogOpen = activeDialog === "rename";
  const addMemberDialogOpen = activeDialog === "addMember";

  const handleGroupDialogOpenChange = (target: BotGroupDialog, nextOpen: boolean) => {
    if (target === "dissolve" && nextOpen) {
      dissolveDismissedByCompletionRef.current = false;
    }
    setLocalDialog((prev) => (nextOpen ? target : prev === target ? null : prev));
    if (target === "dissolve" && !nextOpen && dissolveDismissedByCompletionRef.current) {
      dissolveDismissedByCompletionRef.current = false;
      return;
    }
    if (!nextOpen && search.dialog === target) {
      void navigate({
        to: "/groups/$groupId",
        params: { groupId },
        search: clearBotGroupSearchOverlay(search, "dialog"),
        replace: true,
      });
    }
  };
  const [createBotTab, setCreateBotTab] = useState<"template" | "silan" | null>(null);
  const [composerText, setComposerText] = useState<string>("");
  const [caretOffset, setCaretOffset] = useState<number>(0);
  const [activeAtIndex, setActiveAtIndex] = useState<number>(0);
  const [dismissedAtKey, setDismissedAtKey] = useState<string | null>(null);
  const [openPillPopover, setOpenPillPopover] = useState<SilanComposerPopoverKind>(null);
  const [composerOverrides, setComposerOverrides] = useState<SilanComposerOverrideState>(
    INITIAL_SILAN_COMPOSER_OVERRIDE_STATE,
  );
  const [sending, setSending] = useState<boolean>(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [groupNotices, setGroupNotices] = useState<ReadonlyArray<GroupInlineNotice>>([]);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const composerFormRef = useRef<HTMLFormElement | null>(null);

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

  const prevOpenManagePanelRef = useRef(false);
  const prevGroupDetailsOpenRef = useRef(groupDetailsOpen);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the external right-panel store when URL search requests panel=manage and clears the query param when the user closes the panel
  useEffect(() => {
    const wasOpenManage = prevOpenManagePanelRef.current;
    const wasDetailsOpen = prevGroupDetailsOpenRef.current;
    prevOpenManagePanelRef.current = openManagePanel;
    prevGroupDetailsOpenRef.current = groupDetailsOpen;

    if (!hostRef) return;
    if (openManagePanel && !wasOpenManage) {
      const store = useRightPanelStore.getState();
      store.setThreadPanelOpen(hostRef, "inline", true);
      if (detailsCardMode === "popover") {
        store.setThreadPanelOpen(hostRef, "popover", true);
      }
      return;
    }
    if (
      openManagePanel &&
      wasDetailsOpen &&
      !groupDetailsOpen &&
      router.state.location.pathname === `/groups/${groupId}`
    ) {
      void navigate({
        to: "/groups/$groupId",
        params: { groupId },
        search: clearBotGroupSearchOverlay(search, "panel"),
        replace: true,
      });
    }
  }, [
    detailsCardMode,
    groupDetailsOpen,
    groupId,
    hostRef,
    navigate,
    openManagePanel,
    router,
    search,
  ]);

  const roster = workspace.roster;
  const group = roster?.groups.find((candidate) => candidate.id === groupId) ?? null;

  // Keep the Silan scope stream & run stream active while viewing a Group so
  // detailAtom hydrates and Silan's replies stream live even on direct reload.
  useAtomValue(
    environmentId !== null ? silan.streamErrorAtom(environmentId) : emptyStreamErrorAtom,
  );
  useAtomValue(
    environmentId !== null && group?.conversationId
      ? silan.runStreamError(environmentId)(group.conversationId)
      : emptyStreamErrorAtom,
  );
  const silanReadiness = useAtomValue(
    environmentId !== null ? silan.readinessAtom(environmentId) : emptyReadinessAtom,
  );
  const silanState = useAtomValue(
    environmentId !== null ? silan.stateAtom(environmentId) : emptySilanStateAtom,
  );
  const detailQuery = useEnvironmentQuery(
    environmentId !== null && group?.conversationId
      ? silan.detailAtom(environmentId, group.conversationId)
      : null,
  );
  const runsState = useAtomValue(
    environmentId !== null && group?.conversationId
      ? silan.runs(environmentId)(group.conversationId)
      : emptyRunsAtom,
  );
  const groupServerQueueEnabled = useAtomValue(
    environmentId !== null ? silan.queueCapability(environmentId) : emptyBoolAtom,
  );
  const serverGroupQueuedMessages = useAtomValue(
    environmentId !== null && group?.conversationId
      ? silan.queuedMessages(environmentId)(group.conversationId)
      : emptyQueuedMessagesAtom,
  );
  const conversationDetail =
    group?.conversationId && silanState ? silanState.details.get(group.conversationId) : undefined;

  const groupQueueScopeKey = environmentId !== null ? `group:${environmentId}:${groupId}` : null;
  const groupQueueState = useSilanQueueStore((s) =>
    groupQueueScopeKey
      ? selectSilanQueueState(s.byScope, groupQueueScopeKey)
      : INITIAL_SILAN_QUEUE_CLOUD_STATE,
  );
  const lastLandedGroupContent = useSilanQueueStore((s) =>
    groupQueueScopeKey ? (s.lastLandedContentByScope[groupQueueScopeKey] ?? null) : null,
  );

  const activeSilanRunInGroup =
    Array.from(runsState.values()).find((run) => run.status === "running") ?? null;
  const earlyRunningThreadIds = new Set<ThreadId>();
  if (environmentId !== null) {
    for (const shell of threadShells) {
      if (
        shell.environmentId === environmentId &&
        shell.latestRun &&
        isThreadShellRunning(shell.latestRun.status)
      ) {
        earlyRunningThreadIds.add(shell.id);
      }
    }
  }
  const earlyBotsById = new Map((roster?.bots ?? []).map((bot) => [bot.id, bot] as const));
  const earlyActiveGroupAssignments = group
    ? summarizeGroupActiveWork({
        groupId: group.id,
        threadAssignments: roster?.threadAssignments ?? [],
        botsById: earlyBotsById,
        runningThreadIds: earlyRunningThreadIds,
      })
    : null;
  const groupReplying =
    Boolean(activeSilanRunInGroup) || (earlyActiveGroupAssignments?.activeCount ?? 0) > 0;

  const prevGroupReplyingRef = useRef<boolean>(groupReplying);
  const groupManualStoppedRef = useRef<boolean>(false);
  const groupDrainTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const groupDispatchRef = useRef<((text: string) => Promise<unknown>) | null>(null);
  const cancelledServerQueueIdsRef = useRef<Set<string>>(new Set());

  const savedModel = serverConfig?.settings.silanModel ?? null;
  const canUpdateSilanModel = useAtomValue(
    environmentId !== null
      ? serverEnvironment.updateSilanModelSettings.permissionAtom(environmentId)
      : emptyPermissionAtom,
  );
  const updateSilanModelSettings = useAtomCommand(serverEnvironment.updateSilanModelSettings, {
    reportFailure: false,
  });
  const savedFavorites = savedModel?.favoriteModels ?? [];
  const savedFavoritesKey = savedFavorites.join("\0");
  const [optimisticFavorites, setOptimisticFavorites] = useState<{
    readonly baseKey: string;
    readonly items: ReadonlyArray<string>;
  } | null>(null);
  const effectiveFavorites =
    optimisticFavorites && optimisticFavorites.baseKey === savedFavoritesKey
      ? optimisticFavorites.items
      : savedFavorites;
  const envKey = environmentId !== null ? String(environmentId) : "";
  const [recentState, setRecentState] = useState<{
    readonly envId: string;
    readonly items: ReadonlyArray<string>;
  }>(() => ({
    envId: envKey,
    items: envKey ? readRecentSilanModels(envKey) : [],
  }));
  const recentModelIds =
    recentState.envId === envKey ? recentState.items : envKey ? readRecentSilanModels(envKey) : [];
  const handleToggleFavoriteModel = (modelId: string) => {
    if (!environmentId || !savedModel || !canUpdateSilanModel) return;
    const nextFavorites = toggleFavoriteSilanModel(effectiveFavorites, modelId);
    const payload = buildSilanModelSettingsWriteWithFavorites(savedModel, nextFavorites);
    if (!payload) return;
    setOptimisticFavorites({ baseKey: savedFavoritesKey, items: nextFavorites });
    void updateSilanModelSettings({ environmentId, input: { model: payload } });
  };
  const modelChoices = buildSilanComposerModelChoices(savedModel);
  const resolvedComposerModel = resolveEffectiveComposerSelection({
    state: composerOverrides,
    savedModel,
    choices: modelChoices,
  });

  const appendGroupNotice = (
    notice: Omit<GroupInlineNotice, "id" | "groupId" | "createdAt" | "sortMs">,
  ) => {
    if (!group) return;
    setGroupNotices((prev) => [...prev, createGroupInlineNotice(group.id, notice)]);
  };

  const dispatchGroupMessage = async (trimmed: string): Promise<boolean> => {
    if (!group || !environmentId || trimmed.length === 0 || sending) return false;

    setSending(true);
    setActionError(null);

    const earlyProviderEntries = deriveProviderInstanceEntries(rawProviders);
    const earlyProviderLabelsByInstanceId = new Map(
      earlyProviderEntries.map((entry) => [String(entry.instanceId), entry.displayName] as const),
    );
    const target = extractLeadingGroupMentionTarget(trimmed, group, earlyBotsById);
    const currentGroupAssignments = (roster?.threadAssignments ?? []).filter(
      (assignment) => assignment.groupId === group.id,
    );

    if (target.kind === "bot") {
      const targetBotId = target.botId;
      const targetBot = earlyBotsById.get(targetBotId);
      const memberEntry = group.members.find((m) => m.botId === targetBotId);
      const roleInTask: SilanBotThreadRole =
        group.lead.kind === "bot" && group.lead.botId === targetBotId
          ? "lead"
          : memberEntry?.role === "reviewer"
            ? "reviewer"
            : "helper";
      const effectiveRunner = targetBot
        ? resolveEffectiveBotRunner({
            bot: targetBot,
            runnerOverrides: roster?.runnerOverrides,
            groupId: group.id,
            conversationId: group.conversationId,
          }).runner
        : undefined;
      const runnerAvailability = targetBot
        ? diagnoseBotRunnerAvailability(
            targetBot,
            rawProviders,
            earlyProviderLabelsByInstanceId,
            effectiveRunner,
          )
        : null;

      if (targetBot && runnerAvailability && runnerAvailability.kind !== "ready") {
        appendGroupNotice({
          userText: trimmed,
          speakerKind: "bot",
          botName: targetBot.name,
          avatarSeed: targetBot.avatar.seed,
          role: roleInTask,
          reason: runnerAvailability.kind,
          providerLabel: runnerAvailability.providerLabel,
        });
        setSending(false);
        return true;
      }

      const existingAssignment = currentGroupAssignments.find((a) => a.botId === targetBotId);
      if (existingAssignment) {
        const turnRes = await startThreadTurn({
          environmentId,
          input: {
            threadId: existingAssignment.threadId,
            message: {
              messageId: newMessageId(),
              role: "user",
              text: trimmed,
              attachments: [],
            },
            ...(effectiveRunner ? { modelSelection: effectiveRunner } : {}),
            runtimeMode:
              existingAssignment.effectiveAccess === "readOnly"
                ? "approval-required"
                : "auto-accept-edits",
            interactionMode: "default",
          },
        });
        setSending(false);
        const turnErr = extractBotCommandErrorMessage(turnRes, gt);
        if (turnErr !== null) {
          appendGroupNotice({
            userText: trimmed,
            speakerKind: "bot",
            botName: targetBot?.name ?? String(targetBotId),
            ...(targetBot ? { avatarSeed: targetBot.avatar.seed } : {}),
            role: roleInTask,
            reason: "failed",
            detail: turnErr,
          });
          return true;
        }
        return true;
      }

      const dispatchTarget = resolveGroupDispatchTarget({
        group,
        spaces: spacesView.spaces,
      });

      const launchRes = await launchBotThread({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          botId: targetBotId,
          ...(dispatchTarget.kind === "spaceMount"
            ? {
                spaceId: dispatchTarget.spaceId,
                mountId: dispatchTarget.mountId,
                projectId: dispatchTarget.projectId,
              }
            : dispatchTarget.kind === "pureResearchSpace" ||
                dispatchTarget.kind === "spaceMountMissing"
              ? {
                  spaceId: dispatchTarget.spaceId,
                }
              : dispatchTarget.kind === "legacyProject"
                ? {
                    projectId: dispatchTarget.projectId,
                  }
                : {}),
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
        if (targetBot) {
          const failure = AsyncResult.isFailure(launchRes)
            ? squashAtomCommandFailure(launchRes)
            : null;
          const isProviderErr =
            failure !== null &&
            typeof failure === "object" &&
            "_tag" in failure &&
            failure._tag === "SilanBotError" &&
            "reason" in failure &&
            failure.reason === "providerUnavailable";
          appendGroupNotice({
            userText: trimmed,
            speakerKind: "bot",
            botName: targetBot.name,
            avatarSeed: targetBot.avatar.seed,
            role: roleInTask,
            reason: isProviderErr ? "unavailable" : "failed",
            ...(isProviderErr
              ? {
                  providerLabel:
                    runnerAvailability?.providerLabel ??
                    earlyProviderLabelsByInstanceId.get(
                      String((effectiveRunner ?? targetBot.defaultRunner).instanceId),
                    ) ??
                    String((effectiveRunner ?? targetBot.defaultRunner).instanceId),
                }
              : { detail: err }),
          });
          return true;
        }
        setActionError(err);
        return false;
      }
      return true;
    }

    // Send to Silan in this Group's conversation
    const silanModelExplicitlyUnconfigured =
      (serverConfig !== null && serverConfig.silanRuns?.modelConfigured === false) ||
      (silanReadiness.status === "ready" && !silanReadiness.modelConfigured);
    if (silanModelExplicitlyUnconfigured) {
      appendGroupNotice({
        userText: trimmed,
        speakerKind: "silan",
        ...(group.lead.kind === "silan" ? { role: "lead" as const } : {}),
        reason: "silanUnconfigured",
      });
      setSending(false);
      return true;
    }

    const currentConv = conversationDetail?.conversation ?? null;
    if (group.conversationId !== null && currentConv === null) {
      setSending(false);
      setActionError(gt("Group conversation is still loading. Try again in a moment."));
      return false;
    }

    const runOverrides = buildSilanRunRequestOverrides({
      selection: resolvedComposerModel,
      savedModel,
    });
    const runRequest = buildGroupSilanRunRequest({
      modelConfigured: true,
      overrides: runOverrides,
    });
    const pending = makeSilanPendingMessage({
      conversation: currentConv ? { id: currentConv.id, revision: currentConv.revision } : null,
      text: trimmed,
      surface: isElectron ? "desktop" : "web",
      commandId: CommandId.make(randomUUID()),
      ...(currentConv === null && group.spaceId ? { spaceId: group.spaceId } : {}),
      ...(runRequest ? { runRequest } : {}),
    });
    if (!pending) {
      setSending(false);
      return false;
    }
    const sendResult =
      pending._tag === "Append"
        ? await appendSilanMessage({ environmentId, input: pending.input })
        : await createSilanConversation({ environmentId, input: pending.input });

    if (AsyncResult.isFailure(sendResult)) {
      const failure = squashAtomCommandFailure(sendResult);
      if (hasSilanErrorTag(failure, "SilanRevisionConflictError")) {
        detailQuery.refresh();
        setSending(false);
        setActionError(gt("The conversation changed. Try sending again."));
        return false;
      }
      const sendErr = extractBotCommandErrorMessage(sendResult, gt);
      setSending(false);
      setActionError(sendErr ?? gt("Couldn't send this message to Silan. Please try again."));
      return false;
    }

    if (pending._tag === "Create" && group.conversationId === null) {
      await mutateBotGroup({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          change: {
            action: "update",
            groupId: group.id,
            expectedRevision: group.revision,
            conversationId: sendResult.value.conversation.id,
          },
        },
      });
    }

    setComposerOverrides((prev) => resetOnceComposerOverrides(prev));
    setSending(false);
    return true;
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest group message dispatcher reachable from drain timer callbacks
  useEffect(() => {
    groupDispatchRef.current = dispatchGroupMessage;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hydrates local group queue and syncs server-backed @Silan queued messages into the unified cloud store
  useEffect(() => {
    if (!groupQueueScopeKey) return;
    useSilanQueueStore.getState().hydrateScope(groupQueueScopeKey);
    if (groupServerQueueEnabled && group) {
      const { visibleMessages, nextCancelledIds } = filterCancelledServerQueueMessages(
        serverGroupQueuedMessages,
        cancelledServerQueueIdsRef.current,
      );
      cancelledServerQueueIdsRef.current = nextCancelledIds;
      const botsMap = new Map((roster?.bots ?? []).map((bot) => [bot.id, bot] as const));
      const mapped = visibleMessages.map((msg) => {
        const target = extractLeadingGroupMentionTarget(msg.content, group, botsMap);
        const mention: SilanQueueTargetMention =
          target.kind === "bot"
            ? {
                kind: "bot",
                label: `@${botsMap.get(target.botId)?.name ?? target.botId}`,
                name: botsMap.get(target.botId)?.name ?? target.botId,
                botId: target.botId,
                avatarSeed: botsMap.get(target.botId)?.avatar.seed ?? "eng",
              }
            : { kind: "silan", label: "@Silan", name: "Silan" };
        return fromServerQueuedMessage(msg, mention);
      });
      useSilanQueueStore.getState().mergeServerItemsPreservingLocal(groupQueueScopeKey, mapped);
    }
    return () => {
      for (const timer of groupDrainTimersRef.current) clearTimeout(timer);
      groupDrainTimersRef.current = [];
    };
  }, [group, groupQueueScopeKey, groupServerQueueEnabled, roster?.bots, serverGroupQueuedMessages]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-drains the next group cloud once the current speaker finishes
  useEffect(() => {
    const prevReplying = prevGroupReplyingRef.current;
    prevGroupReplyingRef.current = groupReplying;
    if (groupReplying) {
      groupManualStoppedRef.current = false;
      return;
    }
    if (!groupQueueScopeKey || !prevReplying || groupManualStoppedRef.current) return;
    if (groupQueueState.items.length === 0 || groupQueueState.editingId !== null || sending) return;

    const head = groupQueueState.items[0];
    if (!head || head.status !== "queued" || head.source === "server") return;

    const dispatchHead = (id: string) => {
      const removed = useSilanQueueStore.getState().dequeue(groupQueueScopeKey, id);
      if (!removed) return;
      useSilanQueueStore.getState().markLandedContent(groupQueueScopeKey, removed.content);
      void groupDispatchRef.current?.(removed.content);
    };

    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

    if (reducedMotion) {
      dispatchHead(head.id);
      return;
    }

    useSilanQueueStore.getState().markStatus(groupQueueScopeKey, head.id, "sending");
    const t1 = setTimeout(() => {
      useSilanQueueStore.getState().markStatus(groupQueueScopeKey, head.id, "leaving");
    }, 150);
    const t2 = setTimeout(() => {
      dispatchHead(head.id);
    }, 300);
    groupDrainTimersRef.current = [t1, t2];
  }, [
    groupQueueScopeKey,
    groupQueueState.editingId,
    groupQueueState.items,
    groupReplying,
    sending,
  ]);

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
                ? gt("Choose a computer for Silan.")
                : selection.status === "loading"
                  ? gt("Connecting to Silan…")
                  : gt("No computer connected", { $context: "silan unconnected capsule" })}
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
            variant="secondary"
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
  const providerEntries = deriveProviderInstanceEntries(rawProviders);
  const providerLabelsByInstanceId = new Map(
    providerEntries.map((entry) => [String(entry.instanceId), entry.displayName] as const),
  );

  const envProjects = allProjects.filter((p) => p.environmentId === environmentId);
  const boundSpaceResolved = resolveGroupBoundSpace(group, spacesView.spaces);
  const boundProject = boundSpaceResolved?.primaryMount
    ? (envProjects.find((p) => p.id === boundSpaceResolved.primaryMount!.projectId) ?? null)
    : group.projectId
      ? (envProjects.find((p) => p.id === group.projectId) ?? null)
      : null;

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
  const activeBranch =
    activeWorkSummary.activeAssignments
      .map((a) => shellsByThreadId.get(a.threadId)?.branch ?? null)
      .find((b): b is string => Boolean(b)) ?? null;

  const groupDecisions = (roster?.pendingDecisions ?? []).filter(
    (decision) =>
      decision.verdict === "pendingUser" &&
      groupAssignments.some((assignment) => assignment.threadId === decision.threadId),
  );

  const presence = summarizeGroupMemberPresence({
    group,
    botsById,
    threadAssignments: groupAssignments,
    runningThreadIds,
    pendingDecisions: groupDecisions,
  });

  const leadName =
    group.lead.kind === "silan"
      ? "Silan"
      : (botsById.get(group.lead.botId)?.name ?? group.lead.botId);
  const participantCount = group.members.length + (group.lead.kind === "silan" ? 1 : 0);

  const presenceSummaryText =
    presence.workingCount > 0 && presence.waitingCount > 0
      ? gt("{working} working · {waiting} waiting on you", {
          working: presence.workingCount,
          waiting: presence.waitingCount,
        })
      : presence.workingCount > 0
        ? gt("{working} working", { working: presence.workingCount })
        : presence.waitingCount > 0
          ? gt("{waiting} waiting on you", { waiting: presence.waitingCount })
          : gt("{count} members", { count: participantCount });

  const openAssignmentInPanel = (
    assignment: SilanBotThreadAssignment,
    subtab?: "steps" | "diff" | "terminal",
  ) => {
    if (!hostRef) return;
    const bot = botsById.get(assignment.botId);
    useRightPanelStore.getState().openSilanWork(hostRef, {
      workKey: `thread:${assignment.threadId}`,
      threadId: assignment.threadId,
      botId: assignment.botId,
      avatarSeed: bot?.avatar.seed,
      title: assignment.headline ?? bot?.name ?? assignment.botId,
      ...(subtab ? { subtab } : {}),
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
    const action = resolveSilanRightPanelOpenAction({
      surfaceCount: rightPanelState.surfaces.length,
      hasAssociatedWork: Boolean(groupAssignments[0]),
    });
    if (action === "open-work" && groupAssignments[0]) {
      openAssignmentInPanel(groupAssignments[0], "diff");
      return;
    }
    store.show(hostRef);
  };

  // Direction B composer expanded state
  const composerExpanded = isSilanComposerExpanded({
    text: composerText,
    hasAttachments: false,
  });

  // `@` mention GlideMenu options
  const allAtOptions: ReadonlyArray<GroupAtOption> = [
    ...group.members.flatMap((member) => {
      const bot = botsById.get(member.botId);
      if (!bot) return [];
      const ring = presence.ringByBotId.get(member.botId) ?? deriveBotAvatarRingState(bot);
      const memberAssignment = groupAssignments.find((a) => a.botId === member.botId);
      const branch = memberAssignment
        ? (shellsByThreadId.get(memberAssignment.threadId)?.branch ?? null)
        : null;
      const roleWord = member.role === "reviewer" ? gt("Reviewing") : gt("Helping");
      const subtitle = branch
        ? `${gt("Running {branch}", { branch })} · ${roleWord}`
        : bot.activity.headline?.trim()
          ? `${member.role === "reviewer" ? gt("Read-only review") : roleWord} · ${bot.activity.headline.trim()}`
          : bot.summary || roleWord;
      const effectiveRunner = resolveEffectiveBotRunner({
        bot,
        runnerOverrides: roster?.runnerOverrides,
        groupId: group.id,
        conversationId: group.conversationId,
      }).runner;
      const runnerAvailability = diagnoseBotRunnerAvailability(
        bot,
        rawProviders,
        providerLabelsByInstanceId,
        effectiveRunner,
      );
      const statusTone: "work" | "wait" | null =
        ring === "needsYou" || runnerAvailability.kind === "unauthenticated"
          ? "wait"
          : ring === "working" || ring === "thinking"
            ? "work"
            : null;
      const statusLabel =
        ring === "needsYou"
          ? gt("Needs approval")
          : runnerAvailability.kind === "unauthenticated"
            ? gt("Not signed in")
            : statusTone === "work"
              ? gt("Working", { $context: "silan group member status" })
              : null;
      return [
        {
          id: `bot:${bot.id}`,
          name: bot.name,
          kind: "bot" as const,
          avatarSeed: bot.avatar.seed,
          ringState: ring,
          subtitle,
          statusLabel,
          statusTone,
        },
      ];
    }),
    {
      id: "silan",
      name: "Silan",
      kind: "silan" as const,
      subtitle:
        group.lead.kind === "silan"
          ? gt("Group lead · final call & merge to main")
          : gt("Coordinates context & notes"),
      statusLabel: null,
      statusTone: null,
    },
  ];

  const rawAtTrigger = detectGroupAtTrigger(composerText, caretOffset);
  const atTriggerKey = rawAtTrigger ? `${rawAtTrigger.startIndex}:${rawAtTrigger.query}` : null;
  const activeAtTrigger = rawAtTrigger && atTriggerKey !== dismissedAtKey ? rawAtTrigger : null;
  const filteredAtOptions = activeAtTrigger
    ? allAtOptions.filter((option) => {
        const q = activeAtTrigger.query.trim().toLowerCase();
        if (!q) return true;
        return option.name.toLowerCase().includes(q);
      })
    : [];
  const clampedAtIndex =
    filteredAtOptions.length === 0 ? 0 : Math.min(activeAtIndex, filteredAtOptions.length - 1);

  const selectAtOption = (option: GroupAtOption) => {
    if (!activeAtTrigger) return;
    const applied = applyGroupAtMention(composerText, activeAtTrigger, option.name);
    setComposerText(applied.nextText);
    setCaretOffset(applied.nextCaretOffset);
    setDismissedAtKey(null);
    requestAnimationFrame(() => {
      const el = composerRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(applied.nextCaretOffset, applied.nextCaretOffset);
      }
    });
  };

  const resolveGroupQueueTarget = (text: string): SilanQueueTargetMention => {
    const target = extractLeadingGroupMentionTarget(text, group, botsById);
    if (target.kind === "bot") {
      const targetBot = botsById.get(target.botId);
      const name = targetBot?.name ?? target.botId;
      return {
        kind: "bot",
        label: `@${name}`,
        name,
        botId: target.botId,
        avatarSeed: targetBot?.avatar.seed ?? "eng",
      };
    }
    return {
      kind: "silan",
      label: "@Silan",
      name: "Silan",
    };
  };

  const handleStopGroupActive = async () => {
    if (stoppingGroup) return;
    setStoppingGroup(true);
    groupManualStoppedRef.current = true;
    const tasks: Array<Promise<unknown>> = [];
    if (activeSilanRunInGroup && group.conversationId) {
      tasks.push(
        stopSilanRun({
          environmentId,
          input: {
            conversationId: group.conversationId,
            runId: activeSilanRunInGroup.id,
            commandId: CommandId.make(randomUUID()),
          },
        }),
      );
    }
    for (const assignment of activeWorkSummary.activeAssignments) {
      tasks.push(
        interruptThreadTurn({
          environmentId,
          input: { threadId: assignment.threadId },
        }),
      );
    }
    await Promise.allSettled(tasks);
    setStoppingGroup(false);
  };

  const serverSilanItemIds = new Set(serverGroupQueuedMessages.map((msg) => String(msg.id)));
  const serverSilanCloudItems = groupQueueState.items.filter((item) => item.source === "server");
  const displayGroupQueueItems = groupQueueState.items;

  const handleGroupQueueMutationFailure = (failure: unknown) => {
    if (hasSilanErrorTag(failure, "SilanRevisionConflictError") && group.conversationId) {
      void listQueue({ environmentId, input: { conversationId: group.conversationId } });
    }
    setActionError(
      extractSilanQueueFailureMessage(failure, gt) ?? gt("Could not update the queue. Try again."),
    );
  };

  const handleSendGroupQueuedNow = async (id: string) => {
    if (!groupQueueScopeKey) return;
    for (const timer of groupDrainTimersRef.current) clearTimeout(timer);
    groupDrainTimersRef.current = [];
    if (groupServerQueueEnabled && group.conversationId && serverSilanItemIds.has(id)) {
      const targetItem = serverSilanCloudItems.find((item) => item.id === id);
      if (targetItem) {
        useSilanQueueStore.getState().markLandedContent(groupQueueScopeKey, targetItem.content);
      }
      if (activeWorkSummary.activeAssignments.length > 0) {
        await Promise.allSettled(
          activeWorkSummary.activeAssignments.map((assignment) =>
            interruptThreadTurn({
              environmentId,
              input: { threadId: assignment.threadId },
            }),
          ),
        );
      }
      setActionError(null);
      const res = await mutateQueue({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          conversationId: group.conversationId,
          change: {
            action: "sendNow",
            queuedMessageId: SilanQueuedMessageId.make(id),
          },
        },
      });
      if (res._tag === "Failure") {
        handleGroupQueueMutationFailure(squashAtomCommandFailure(res));
      }
      return;
    }
    const removed = useSilanQueueStore.getState().dequeue(groupQueueScopeKey, id);
    if (!removed) return;
    if (groupReplying) {
      await handleStopGroupActive();
    }
    useSilanQueueStore.getState().markLandedContent(groupQueueScopeKey, removed.content);
    await dispatchGroupMessage(removed.content);
  };

  const handleSaveGroupQueuedEdit = async () => {
    if (!groupQueueScopeKey) return;
    const editingId = groupQueueState.editingId;
    const trimmed = groupQueueState.editDraft.trim();
    if (!editingId || trimmed.length === 0) return;
    if (groupServerQueueEnabled && group.conversationId && serverSilanItemIds.has(editingId)) {
      const targetItem = serverSilanCloudItems.find((item) => item.id === editingId);
      if (!targetItem) {
        useSilanQueueStore.getState().cancelEdit(groupQueueScopeKey);
        return;
      }
      setActionError(null);
      const res = await mutateQueue({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          conversationId: group.conversationId,
          change: {
            action: "edit",
            queuedMessageId: SilanQueuedMessageId.make(targetItem.id),
            expectedRevision: SilanRevision.make(targetItem.revision),
            content: trimmed,
          },
        },
      });
      if (res._tag === "Failure") {
        handleGroupQueueMutationFailure(squashAtomCommandFailure(res));
        return;
      }
      useSilanQueueStore.getState().cancelEdit(groupQueueScopeKey);
      return;
    }
    useSilanQueueStore.getState().saveEdit(groupQueueScopeKey, resolveGroupQueueTarget);
  };

  const restoreWithdrawnGroupItem = (item: SilanQueuedMessage) => {
    setComposerText(
      (prev) =>
        mergeWithdrawnQueueItemIntoDraft({
          draftText: prev,
          draftAttachments: [],
          draftMaterials: [],
          draftNoteReference: null,
          item,
        }).nextText,
    );
    composerRef.current?.focus();
  };

  const handleWithdrawGroupQueued = async (id: string) => {
    if (!groupQueueScopeKey) return;
    const targetItem = groupQueueState.items.find((item) => item.id === id) ?? null;
    if (groupServerQueueEnabled && group.conversationId && serverSilanItemIds.has(id)) {
      setActionError(null);
      const res = await mutateQueue({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          conversationId: group.conversationId,
          change: {
            action: "cancel",
            queuedMessageId: SilanQueuedMessageId.make(id),
          },
        },
      });
      if (res._tag === "Failure") {
        handleGroupQueueMutationFailure(squashAtomCommandFailure(res));
        return;
      }
      cancelledServerQueueIdsRef.current.add(id);
      useSilanQueueStore.getState().withdraw(groupQueueScopeKey, id);
      if (targetItem) restoreWithdrawnGroupItem(targetItem);
      return;
    }
    useSilanQueueStore.getState().withdraw(groupQueueScopeKey, id);
    if (targetItem) restoreWithdrawnGroupItem(targetItem);
  };

  const handleReorderGroupQueued = async (id: string, direction: "up" | "down") => {
    if (!groupQueueScopeKey) return;
    if (groupServerQueueEnabled && group.conversationId && serverSilanItemIds.has(id)) {
      const beforeId = computeReorderBeforeQueuedMessageId(serverSilanCloudItems, id, direction);
      if (beforeId === undefined) return;
      setActionError(null);
      const res = await mutateQueue({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          conversationId: group.conversationId,
          change: {
            action: "reorder",
            queuedMessageId: SilanQueuedMessageId.make(id),
            beforeQueuedMessageId: beforeId === null ? null : SilanQueuedMessageId.make(beforeId),
          },
        },
      });
      if (res._tag === "Failure") {
        handleGroupQueueMutationFailure(squashAtomCommandFailure(res));
      }
      return;
    }
    useSilanQueueStore.getState().reorder(groupQueueScopeKey, id, direction);
  };

  const handleMergeGroupQueued = async () => {
    if (!groupQueueScopeKey) return;
    const mergePlan = planGroupQueueMerge({
      items: groupQueueState.items,
      serverQueueEnabled: groupServerQueueEnabled,
      hasConversationId: Boolean(group.conversationId),
    });
    if (mergePlan.kind === "noop") return;
    if (mergePlan.kind === "server" && group.conversationId) {
      const snapshot = groupQueueState.items;
      setActionError(null);
      const res = await mutateQueue({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          conversationId: group.conversationId,
          change: { action: "merge" },
        },
      });
      if (res._tag === "Failure") {
        handleGroupQueueMutationFailure(squashAtomCommandFailure(res));
        return;
      }
      useSilanQueueStore.getState().setMergedUndoSnapshot(groupQueueScopeKey, snapshot);
      useSilanQueueStore.getState().toggleExpanded(groupQueueScopeKey, false);
      return;
    }
    if (mergePlan.kind === "mixed" && group.conversationId) {
      setActionError(null);
      const cancelledServerItems: Array<SilanQueuedMessage> = [];
      for (const item of mergePlan.serverItems) {
        const res = await mutateQueue({
          environmentId,
          input: {
            commandId: SilanCommandId.make(randomUUID()),
            conversationId: group.conversationId,
            change: {
              action: "cancel",
              queuedMessageId: SilanQueuedMessageId.make(item.id),
            },
          },
        });
        if (res._tag === "Failure") {
          const store = useSilanQueueStore.getState();
          for (const cancelled of cancelledServerItems) {
            store.withdraw(groupQueueScopeKey, cancelled.id);
            store.enqueue(groupQueueScopeKey, { ...cancelled, source: "local" });
          }
          handleGroupQueueMutationFailure(squashAtomCommandFailure(res));
          return;
        }
        cancelledServerQueueIdsRef.current.add(item.id);
        cancelledServerItems.push(item);
      }
      const payload = buildMixedMergedGroupQueuePayload(
        mergePlan.mergeable,
        randomUUID(),
        new Date().toISOString(),
      );
      if (!payload) return;
      const store = useSilanQueueStore.getState();
      for (const item of mergePlan.mergeable) {
        store.withdraw(groupQueueScopeKey, item.id);
      }
      store.enqueue(groupQueueScopeKey, payload.mergedItem);
      store.setMergedUndoSnapshot(groupQueueScopeKey, payload.undoSnapshot);
      store.toggleExpanded(groupQueueScopeKey, false);
      store.selectItem(groupQueueScopeKey, payload.mergedItem.id);
      return;
    }
    useSilanQueueStore
      .getState()
      .mergeAll(groupQueueScopeKey, randomUUID(), new Date().toISOString());
  };

  const handleUndoMergeGroupQueued = async () => {
    if (!groupQueueScopeKey) return;
    const snapshot = groupQueueState.mergedUndoSnapshot;
    const mergedHead = groupQueueState.items[0];
    if (!snapshot || snapshot.length < 2 || !mergedHead) return;
    if (!groupServerQueueEnabled || !group.conversationId || mergedHead.source !== "server") {
      useSilanQueueStore.getState().undoMerge(groupQueueScopeKey);
      return;
    }
    setActionError(null);
    const first = snapshot[0]!;
    const editRes = await mutateQueue({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        conversationId: group.conversationId,
        change: {
          action: "edit",
          queuedMessageId: SilanQueuedMessageId.make(mergedHead.id),
          expectedRevision: SilanRevision.make(mergedHead.revision),
          content: first.content,
        },
      },
    });
    if (editRes._tag === "Failure") {
      handleGroupQueueMutationFailure(squashAtomCommandFailure(editRes));
      return;
    }
    useSilanQueueStore.getState().setMergedUndoSnapshot(groupQueueScopeKey, null);
    const timeZone = resolveSilanClientTimeZone();
    const uiLocale = resolveSilanClientUiLocale();
    const runRequest = buildGroupSilanRunRequest({
      modelConfigured: true,
      overrides: buildSilanRunRequestOverrides({
        selection: resolvedComposerModel,
        savedModel,
      }),
    });
    for (const item of snapshot.slice(1)) {
      const enqRes = await mutateQueue({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          conversationId: group.conversationId,
          change: {
            action: "enqueue",
            content: item.content,
            clientMetadata: {
              surface: isElectron ? "desktop" : "web",
              ...(timeZone === undefined ? {} : { timeZone }),
              ...(uiLocale === undefined ? {} : { uiLocale }),
            },
            ...(runRequest ? { runRequest } : {}),
            mode: "queue",
          },
        },
      });
      if (enqRes._tag === "Failure") {
        handleGroupQueueMutationFailure(squashAtomCommandFailure(enqRes));
        return;
      }
    }
    useSilanQueueStore.getState().toggleExpanded(groupQueueScopeKey, true);
  };

  const handleSendGroupMessage = async () => {
    const trimmed = composerText.trim();
    if (trimmed.length === 0 || sending) return;

    if ((groupReplying || displayGroupQueueItems.length > 0) && groupQueueScopeKey) {
      if (displayGroupQueueItems.length >= SILAN_QUEUE_MAX_ITEMS) {
        setActionError(formatSilanQueueErrorMessage("queueFull", gt));
        return;
      }
      const targetMention = resolveGroupQueueTarget(trimmed);
      if (targetMention.kind === "silan" && groupServerQueueEnabled && group.conversationId) {
        const timeZone = resolveSilanClientTimeZone();
        const uiLocale = resolveSilanClientUiLocale();
        const runOverrides = buildSilanRunRequestOverrides({
          selection: resolvedComposerModel,
          savedModel,
        });
        const runRequest = buildGroupSilanRunRequest({
          modelConfigured: true,
          overrides: runOverrides,
        });
        setSending(true);
        setActionError(null);
        const res = await mutateQueue({
          environmentId,
          input: {
            commandId: SilanCommandId.make(randomUUID()),
            conversationId: group.conversationId,
            change: {
              action: "enqueue",
              content: trimmed,
              clientMetadata: {
                surface: isElectron ? "desktop" : "web",
                ...(timeZone === undefined ? {} : { timeZone }),
                ...(uiLocale === undefined ? {} : { uiLocale }),
              },
              ...(runRequest ? { runRequest } : {}),
              mode: "queue",
            },
          },
        });
        setSending(false);
        if (res._tag === "Failure") {
          handleGroupQueueMutationFailure(squashAtomCommandFailure(res));
          return;
        }
        setComposerOverrides((prev) => resetOnceComposerOverrides(prev));
        setComposerText("");
        return;
      }
      useSilanQueueStore.getState().enqueue(groupQueueScopeKey, {
        id: randomUUID(),
        content: trimmed,
        target: targetMention,
      });
      setComposerText("");
      setActionError(null);
      return;
    }

    const cleared = await dispatchGroupMessage(trimmed);
    if (cleared) {
      setComposerText("");
    }
  };

  const silanMessages: ReadonlyArray<SilanConversationMessage> = conversationDetail?.messages ?? [];
  const silanUserTexts = new Set(silanMessages.map((m) => m.content.trim()));
  const knownMentionNames = [
    "Silan",
    ...group.members
      .map((m) => botsById.get(m.botId)?.name)
      .filter((name): name is string => Boolean(name)),
  ];

  const composerPlaceholder = groupReplying ? gt("Send to chime in") : gt("@ to mention");

  // Build unified chronological stream across Silan conversation turns & Bot group threads
  type TimelineItem =
    | GroupSilanTimelineEntry
    | {
        readonly key: string;
        readonly sortMs: number;
        readonly kind: "botAssignment";
        readonly assignment: SilanBotThreadAssignment;
      }
    | {
        readonly key: string;
        readonly sortMs: number;
        readonly kind: "notice";
        readonly notice: GroupInlineNotice;
      };

  const timelineItems: Array<TimelineItem> = [
    ...buildGroupSilanTimelineEntries(silanMessages, runsState),
  ];
  for (const assignment of groupAssignments) {
    const sortMs = Date.parse(assignment.createdAt) || 0;
    timelineItems.push({
      key: `b:${assignment.threadId}`,
      sortMs,
      kind: "botAssignment",
      assignment,
    });
  }
  for (const notice of groupNotices) {
    if (notice.groupId !== group.id) continue;
    timelineItems.push({
      key: `n:${notice.id}`,
      sortMs: notice.sortMs,
      kind: "notice",
      notice,
    });
  }
  timelineItems.sort((a, b) => a.sortMs - b.sortMs);

  const silanReplying = [...runsState.values()].some(
    (run) => run.status === "running" || run.status === "queued",
  );

  const toggleGroupDetails = () => {
    if (!hostRef) return;
    useRightPanelStore
      .getState()
      .toggleThreadPanel(hostRef, detailsCardMode === "inline" ? "inline" : "popover");
  };

  const spaceSealState =
    presence.spaceTileState === "needsYou"
      ? "wait"
      : presence.spaceTileState === "working"
        ? "work"
        : "idle";

  return (
    <>
      <SidebarInset role="main" className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
        <WorkspacePageHeader ref={groupDetailsAnchorRef} electron={isElectron}>
          <div className="flex min-w-0 flex-1 items-center justify-between gap-3">
            {/* Left: Bound space seal + Space title + / + Group title + Lead tag */}
            <div className="flex min-w-0 items-center gap-2">
              {boundSpaceResolved ? (
                <>
                  <SilanSpaceSeal
                    space={boundSpaceResolved.space}
                    state={spaceSealState}
                    size="sm"
                  />
                  <Link
                    to="/spaces/$spaceId"
                    params={{ spaceId: boundSpaceResolved.space.id }}
                    search={{ environmentId }}
                    className="max-w-44 truncate rounded-sm text-sm text-muted-foreground hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  >
                    {boundSpaceResolved.space.title}
                  </Link>
                  <span className="text-muted-foreground/70" aria-hidden="true">
                    /
                  </span>
                </>
              ) : (
                <SilanGroupAvatar
                  lead={group.lead}
                  members={group.members}
                  botsById={botsById}
                  size={24}
                />
              )}
              <h1 data-silan-display="" className="truncate text-sm font-medium text-foreground">
                {group.title}
              </h1>
              <span data-silan-grp-role-tag="lead">
                {gt("{lead} leads · {count}", {
                  lead: leadName,
                  count: participantCount,
                })}
              </span>
              {group.lifecycle === "archived" ? (
                <span data-silan-grp-role-tag="">{gt("Archived")}</span>
              ) : null}
            </div>

            {/* Right: Member presence stack pill + 这个群 icon toggle + Right panel toggle */}
            <div className="[-webkit-app-region:no-drag] flex shrink-0 items-center gap-1.5">
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      data-silan-grp-ppl-pill=""
                      data-testid="group-presence-pill"
                      aria-label={gt("Live member status: {summary}", {
                        summary: presenceSummaryText,
                      })}
                      onClick={toggleGroupDetails}
                    />
                  }
                >
                  <span data-silan-grp-ppl-avs="" aria-hidden="true">
                    {group.lead.kind === "silan" ? <SilanMonogramAvatar size={21} /> : null}
                    {group.members.slice(0, 4).map((member) => {
                      const memberBot = botsById.get(member.botId);
                      const ring =
                        presence.ringByBotId.get(member.botId) ??
                        (memberBot ? deriveBotAvatarRingState(memberBot) : "idle");
                      return (
                        <SilanBotAvatar
                          key={member.botId}
                          seed={memberBot?.avatar.seed ?? "eng"}
                          state={ring}
                          size={21}
                        />
                      );
                    })}
                  </span>
                  <span>{presenceSummaryText}</span>
                </TooltipTrigger>
                <TooltipPopup side="bottom">{gt("Live member status")}</TooltipPopup>
              </Tooltip>

              <Tooltip>
                {detailsCardMode === "popover" ? (
                  <TooltipTrigger
                    render={
                      <PopoverTrigger
                        handle={groupDetailsPopoverHandle}
                        render={
                          <Toggle
                            size="sm"
                            variant="ghost"
                            pressed={groupDetailsOpen}
                            aria-label={gt("This group")}
                          >
                            <InfoIcon className="size-4" />
                          </Toggle>
                        }
                      />
                    }
                  />
                ) : (
                  <TooltipTrigger
                    render={
                      <Toggle
                        size="sm"
                        variant="ghost"
                        pressed={groupDetailsOpen}
                        onPressedChange={() => {
                          if (hostRef) {
                            useRightPanelStore.getState().toggleThreadPanel(hostRef, "inline");
                          }
                        }}
                        aria-label={gt("This group")}
                      >
                        <InfoIcon className="size-4" />
                      </Toggle>
                    }
                  />
                )}
                <TooltipPopup side="bottom">{gt("This group")}</TooltipPopup>
              </Tooltip>

              <Tooltip>
                <TooltipTrigger
                  render={
                    <Toggle
                      size="sm"
                      variant="ghost"
                      pressed={rightPanelState.isOpen}
                      onPressedChange={handleToggleRightPanel}
                      aria-label={gt("View changes or notes in side panel")}
                    >
                      <PanelRightIcon className="size-4" />
                    </Toggle>
                  }
                />
                <TooltipPopup side="bottom">
                  {gt("View changes or notes in side panel")}
                </TooltipPopup>
              </Tooltip>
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
                    paddingInlineStart: "var(--chat-lane-inset-start, 0px)",
                    paddingInlineEnd: "var(--chat-lane-inset-end, 0px)",
                  }}
                  className="py-5"
                >
                  <div data-silan-grp-lane="" className="flex flex-col gap-5">
                    {groupDecisions.map((decision) => (
                      <div key={decision.id} className="max-w-125">
                        <BotDecisionCard
                          environmentId={environmentId}
                          decision={decision}
                          botName={botsById.get(decision.botId)?.name ?? decision.botId}
                        />
                      </div>
                    ))}

                    {timelineItems.map((entry, entryIndex) => {
                      if (entry.kind === "silanUser") {
                        return (
                          <GroupUserBubble
                            key={entry.key}
                            text={entry.message.content}
                            knownNames={knownMentionNames}
                            landed={
                              entryIndex === timelineItems.length - 1 &&
                              lastLandedGroupContent === entry.message.content
                            }
                          />
                        );
                      }
                      if (entry.kind === "silanSteeringPending") {
                        return (
                          <p
                            key={entry.key}
                            role="status"
                            className="-mt-3 text-end text-xs text-muted-foreground"
                          >
                            {gt("Silan will read this next.")}
                          </p>
                        );
                      }
                      if (entry.kind === "silanAssistant") {
                        if (!group.conversationId) return null;
                        return (
                          <GroupSilanAssistantRow
                            key={entry.key}
                            environmentId={environmentId}
                            conversationId={group.conversationId}
                            run={entry.run}
                            createdAt={entry.createdAt}
                            showLeadTag={group.lead.kind === "silan"}
                            cwd={boundProject?.workspaceRoot}
                          />
                        );
                      }
                      if (entry.kind === "notice") {
                        return (
                          <GroupInlineNoticeRow
                            key={entry.key}
                            environmentId={environmentId}
                            notice={entry.notice}
                            knownMentionNames={knownMentionNames}
                          />
                        );
                      }
                      const assignment = entry.assignment;
                      const shell = shellsByThreadId.get(assignment.threadId);
                      const memberBot = botsById.get(assignment.botId);
                      const ring =
                        presence.ringByBotId.get(assignment.botId) ??
                        (memberBot ? deriveBotAvatarRingState(memberBot) : "idle");
                      const isRunning =
                        presence.runningBotIds.has(assignment.botId) ||
                        (shell?.latestRun ? isThreadShellRunning(shell.latestRun.status) : false);
                      const isWaiting = presence.waitingBotIds.has(assignment.botId);

                      return (
                        <GroupBotStreamEntry
                          key={entry.key}
                          environmentId={environmentId}
                          groupId={group.id}
                          assignment={assignment}
                          bot={memberBot}
                          ringState={ring}
                          branch={shell?.branch ?? null}
                          running={isRunning}
                          waiting={isWaiting}
                          cwd={boundProject?.workspaceRoot}
                          knownMentionNames={knownMentionNames}
                          silanUserTexts={silanUserTexts}
                          onOpenDiffInPanel={() => openAssignmentInPanel(assignment, "diff")}
                        />
                      );
                    })}

                    {timelineItems.length === 0 && group.goal ? (
                      <div className="flex flex-col gap-2 py-8">
                        <div data-silan-grp-msg="">
                          <SilanMonogramAvatar size={28} label="Silan" />
                          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                            <div className="flex items-center gap-2 text-xs">
                              <span className="font-medium text-foreground">Silan</span>
                              {group.lead.kind === "silan" ? (
                                <span data-silan-grp-role-tag="lead">
                                  {gt("Lead", { $context: "silan group lead badge" })}
                                </span>
                              ) : null}
                            </div>
                            <p data-silan-grp-mtx="" className="text-muted-foreground">
                              {group.goal}
                            </p>
                          </div>
                        </div>
                      </div>
                    ) : null}
                  </div>
                </div>
              </ScrollArea>

              {group.lifecycle === "active" ? (
                <div
                  ref={setComposerOverlayElement}
                  style={{
                    paddingInlineStart: "var(--chat-lane-inset-start, 0px)",
                    paddingInlineEnd: "var(--chat-lane-inset-end, 0px)",
                  }}
                  className="shrink-0 pb-4 pt-2 sm:pb-6"
                >
                  <div data-silan-grp-lane="" className="relative flex flex-col gap-2">
                    {actionError ? (
                      <p role="alert" className="px-2 text-xs text-destructive">
                        {actionError}
                      </p>
                    ) : null}

                    {/* `@` Mention Popover */}
                    {activeAtTrigger && filteredAtOptions.length > 0 ? (
                      <div
                        role="listbox"
                        aria-label={gt("@ Choose group member")}
                        data-silan-grp-at-pop=""
                        data-testid="group-at-popover"
                      >
                        <div data-silan-grp-at-hd="">
                          <span>{gt("@ a group member (only they respond)")}</span>
                          <span data-silan-mono="">↑↓ ⏎</span>
                        </div>
                        {filteredAtOptions.map((option, index) => {
                          const active = index === clampedAtIndex;
                          return (
                            <button
                              key={option.id}
                              type="button"
                              role="option"
                              aria-selected={active}
                              data-silan-grp-at-item=""
                              data-active={active ? "true" : undefined}
                              onMouseEnter={() => setActiveAtIndex(index)}
                              onMouseDown={(event) => {
                                event.preventDefault();
                                selectAtOption(option);
                              }}
                            >
                              {option.kind === "bot" ? (
                                <SilanBotAvatar
                                  seed={option.avatarSeed}
                                  state={option.ringState ?? "idle"}
                                  size={22}
                                />
                              ) : (
                                <SilanMonogramAvatar size={22} />
                              )}
                              <div className="min-w-0 flex-1">
                                <div className="truncate">{option.name}</div>
                                <div className="truncate text-2xs font-normal text-muted-foreground">
                                  {option.subtitle}
                                </div>
                              </div>
                              {option.statusLabel ? (
                                <span
                                  data-silan-grp-status={option.statusTone === "wait" ? "wait" : ""}
                                >
                                  {option.statusLabel}
                                </span>
                              ) : null}
                            </button>
                          );
                        })}
                      </div>
                    ) : null}

                    {/* Floating Cloud Queue above Direction B Sculpted Pill Composer */}
                    <div data-silan-composer-root="">
                      {groupQueueScopeKey && displayGroupQueueItems.length > 0 ? (
                        <SilanQueueCloud
                          mode="group"
                          items={displayGroupQueueItems}
                          expanded={groupQueueState.expanded}
                          selectedId={groupQueueState.selectedId}
                          editingId={groupQueueState.editingId}
                          editDraft={groupQueueState.editDraft}
                          replying={groupReplying}
                          canUndoMerge={groupQueueState.mergedUndoSnapshot !== null}
                          knownMentionNames={knownMentionNames}
                          renderTargetAvatar={(target) =>
                            target.kind === "bot" ? (
                              <SilanBotAvatar
                                seed={target.avatarSeed ?? "eng"}
                                state="idle"
                                size={16}
                              />
                            ) : (
                              <SilanMonogramAvatar size={16} />
                            )
                          }
                          onToggleExpanded={(next) =>
                            useSilanQueueStore.getState().toggleExpanded(groupQueueScopeKey, next)
                          }
                          onSelectItem={(id) =>
                            useSilanQueueStore.getState().selectItem(groupQueueScopeKey, id)
                          }
                          onSendNow={(id) => void handleSendGroupQueuedNow(id)}
                          onBeginEdit={(id) => {
                            const targetItem = displayGroupQueueItems.find(
                              (item) => item.id === id,
                            );
                            if (!targetItem) return;
                            useSilanQueueStore.getState().beginEdit(groupQueueScopeKey, id);
                            useSilanQueueStore
                              .getState()
                              .updateEditDraft(groupQueueScopeKey, targetItem.content);
                          }}
                          onChangeEditDraft={(nextDraft) =>
                            useSilanQueueStore
                              .getState()
                              .updateEditDraft(groupQueueScopeKey, nextDraft)
                          }
                          onCancelEdit={() =>
                            useSilanQueueStore.getState().cancelEdit(groupQueueScopeKey)
                          }
                          onSaveEdit={() => void handleSaveGroupQueuedEdit()}
                          onWithdraw={(id) => void handleWithdrawGroupQueued(id)}
                          onReorder={(id, direction) =>
                            void handleReorderGroupQueued(id, direction)
                          }
                          onMergeAll={() => void handleMergeGroupQueued()}
                          onUndoMerge={() => void handleUndoMergeGroupQueued()}
                        />
                      ) : null}
                      <form
                        ref={composerFormRef}
                        data-silan-composer=""
                        data-pill-layout={composerExpanded ? "expanded" : "idle"}
                        data-popover-open={openPillPopover !== null ? "true" : undefined}
                        data-steering={silanReplying ? "" : undefined}
                        onSubmit={(event) => {
                          event.preventDefault();
                          void handleSendGroupMessage();
                        }}
                      >
                        <div data-silan-pill-top="" />

                        <div data-silan-composer-input-wrap="">
                          <textarea
                            ref={composerRef}
                            data-silan-composer-input=""
                            aria-label={composerPlaceholder}
                            placeholder={composerPlaceholder}
                            value={composerText}
                            disabled={sending}
                            maxLength={32000}
                            rows={1}
                            spellCheck={false}
                            className={SILAN_COMPOSER_TEXTAREA_CLASS}
                            onChange={(event) => {
                              const nextValue = event.target.value;
                              setComposerText(nextValue);
                              setCaretOffset(event.target.selectionStart ?? nextValue.length);
                              setActiveAtIndex(0);
                              setDismissedAtKey(null);
                              if (openPillPopover !== null) setOpenPillPopover(null);
                            }}
                            onSelect={(event) => {
                              setCaretOffset(event.currentTarget.selectionStart ?? 0);
                            }}
                            onKeyDown={(event) => {
                              if (
                                activeAtTrigger &&
                                filteredAtOptions.length > 0 &&
                                !event.nativeEvent.isComposing &&
                                event.keyCode !== 229
                              ) {
                                if (event.key === "ArrowDown") {
                                  event.preventDefault();
                                  setActiveAtIndex((prev) => (prev + 1) % filteredAtOptions.length);
                                  return;
                                }
                                if (event.key === "ArrowUp") {
                                  event.preventDefault();
                                  setActiveAtIndex((prev) =>
                                    prev <= 0 ? filteredAtOptions.length - 1 : prev - 1,
                                  );
                                  return;
                                }
                                if (event.key === "Enter" || event.key === "Tab") {
                                  event.preventDefault();
                                  const chosen = filteredAtOptions[clampedAtIndex];
                                  if (chosen) selectAtOption(chosen);
                                  return;
                                }
                                if (event.key === "Escape") {
                                  event.preventDefault();
                                  setDismissedAtKey(atTriggerKey);
                                  return;
                                }
                              }
                              if (
                                shouldSubmitSilanComposerKeyDown({
                                  key: event.key,
                                  shiftKey: event.shiftKey,
                                  metaKey: event.metaKey,
                                  ctrlKey: event.ctrlKey,
                                  altKey: event.altKey,
                                  isComposing: event.nativeEvent.isComposing,
                                  keyCode: event.keyCode,
                                  sendShortcut,
                                  text: composerText,
                                  platform:
                                    typeof navigator === "undefined" ? "" : navigator.platform,
                                })
                              ) {
                                event.preventDefault();
                                composerFormRef.current?.requestSubmit();
                              }
                            }}
                          />
                        </div>

                        <div data-silan-composer-toolbar="">
                          <div data-silan-composer-toolbar-left="" />

                          <div data-silan-pill-trailing="">
                            <SilanComposerModelEffortPills
                              expanded={composerExpanded}
                              choices={modelChoices}
                              activeModelId={resolvedComposerModel.activeModelId}
                              activeModelLabel={resolvedComposerModel.activeModelLabel}
                              modelIsOnce={resolvedComposerModel.modelIsOnce}
                              supportedEfforts={resolvedComposerModel.supportedEfforts}
                              thinking={resolvedComposerModel.thinking}
                              activeEffort={resolvedComposerModel.activeEffort}
                              effortIsOnce={resolvedComposerModel.effortIsOnce}
                              defaultEffort={resolvedComposerModel.defaultEffort}
                              favoriteModelIds={effectiveFavorites}
                              recentModelIds={recentModelIds}
                              canToggleFavorite={Boolean(
                                environmentId && savedModel && canUpdateSilanModel,
                              )}
                              openPopover={openPillPopover}
                              onOpenPopoverChange={(next) => {
                                if (next !== null && atTriggerKey) setDismissedAtKey(atTriggerKey);
                                setOpenPillPopover(next);
                              }}
                              onSelectModel={(modelId, scope) => {
                                if (envKey) {
                                  const nextRecent = recordRecentSilanModel(envKey, modelId);
                                  setRecentState({ envId: envKey, items: nextRecent });
                                }
                                setComposerOverrides((prev) =>
                                  applyComposerModelSelection(prev, modelId, scope),
                                );
                              }}
                              onSelectEffort={(effort, scope) =>
                                setComposerOverrides((prev) =>
                                  applyComposerEffortSelection(prev, effort, scope),
                                )
                              }
                              onToggleFavorite={handleToggleFavoriteModel}
                            />
                            {groupReplying && composerText.trim().length > 0 ? (
                              <span className="me-1 text-xs">
                                <InlineButton
                                  tone="muted"
                                  disabled={stoppingGroup}
                                  onClick={() => void handleStopGroupActive()}
                                >
                                  {gt("Stop")}
                                </InlineButton>
                              </span>
                            ) : null}
                            {groupReplying && composerText.trim().length === 0 ? (
                              <button
                                type="button"
                                data-silan-pill-send=""
                                data-state="stop"
                                aria-label={gt("Stop")}
                                disabled={stoppingGroup}
                                onClick={() => void handleStopGroupActive()}
                              >
                                <SquareIcon aria-hidden="true" className="size-3 fill-current" />
                              </button>
                            ) : (
                              <button
                                type="submit"
                                data-silan-pill-send=""
                                data-state={
                                  sending || composerText.trim().length === 0 ? "disabled" : "ready"
                                }
                                aria-label={
                                  groupReplying ? gt("Add to queue") : gt("Send Group message")
                                }
                                aria-busy={sending}
                                disabled={sending || composerText.trim().length === 0}
                              >
                                <ArrowUpIcon
                                  aria-hidden="true"
                                  className="size-4"
                                  strokeWidth={2}
                                />
                              </button>
                            )}
                          </div>
                        </div>
                      </form>
                    </div>
                  </div>
                </div>
              ) : null}
            </div>

            {hostRef && !background ? (
              <SilanGroupDetailsCard
                hostRef={hostRef}
                anchor={groupDetailsAnchorRef}
                handle={groupDetailsPopoverHandle}
                environmentId={environmentId}
                group={group}
                bots={bots}
                spaces={spacesView.spaces.map((space) => ({
                  id: space.id,
                  title: space.title,
                  isPureResearch: space.mounts.length === 0,
                }))}
                boundSpace={
                  boundSpaceResolved
                    ? {
                        id: boundSpaceResolved.space.id,
                        title: boundSpaceResolved.space.title,
                        isPureResearch: boundSpaceResolved.space.mounts.length === 0,
                      }
                    : null
                }
                spaceTileState={presence.spaceTileState}
                providerEntries={providerEntries}
                runnerOverrides={roster?.runnerOverrides}
                providerLabelsByInstanceId={providerLabelsByInstanceId}
                runningBotIds={presence.runningBotIds}
                waitingBotIds={presence.waitingBotIds}
                onRequestDissolve={() => handleGroupDialogOpenChange("dissolve", true)}
                onRequestCreateBot={(tab) => setCreateBotTab(tab)}
              />
            ) : null}
          </ChatCanvas>
        </div>

        {createBotTab !== null ? (
          <CreateBotDialog
            key={`group-create-bot:${group.id}:${createBotTab}`}
            open
            onOpenChange={(nextOpen) => {
              if (!nextOpen) setCreateBotTab(null);
            }}
            environmentId={environmentId}
            categories={roster?.categories ?? []}
            providerEntries={providerEntries}
            initialTab={createBotTab}
            initialSpaceId={group.spaceId ?? null}
            autoJoinGroupId={group.id}
          />
        ) : null}

        {renameDialogOpen ? (
          <RenameGroupDialog
            key={`${group.id}:${group.revision}`}
            environmentId={environmentId}
            group={group}
            onOpenChange={(nextOpen) => handleGroupDialogOpenChange("rename", nextOpen)}
          />
        ) : null}

        {addMemberDialogOpen ? (
          <AddGroupMemberDialog
            key={`${group.id}:${group.revision}`}
            environmentId={environmentId}
            group={group}
            bots={bots}
            onOpenChange={(nextOpen) => handleGroupDialogOpenChange("addMember", nextOpen)}
            onRequestCreateBot={(tab) => setCreateBotTab(tab)}
          />
        ) : null}

        <DissolveGroupDialog
          open={dissolveDialogOpen}
          onOpenChange={(nextOpen) => handleGroupDialogOpenChange("dissolve", nextOpen)}
          environmentId={environmentId}
          group={group}
          activeBotIds={activeWorkSummary.activeBotIds}
          primaryBotName={activeWorkSummary.primaryBotName}
          activeCount={activeWorkSummary.activeCount}
          activeBranch={activeBranch}
          onDissolved={() => {
            dissolveDismissedByCompletionRef.current = true;
            void navigate({
              to: "/bots",
              search: silanEnvironmentSearch(search.environmentId),
            });
          }}
        />
      </SidebarInset>

      {hostRef ? (
        <SilanRightPanelHost
          hostRef={hostRef}
          environmentId={environmentId}
          project={boundProject}
          onAddSilanWork={
            groupAssignments[0]
              ? () => openAssignmentInPanel(groupAssignments[0]!, "diff")
              : () => {}
          }
          silanWorkAvailable={groupAssignments.length > 0}
        />
      ) : null}
    </>
  );
}
