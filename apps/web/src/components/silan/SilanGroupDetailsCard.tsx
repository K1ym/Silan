import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import {
  SilanBotId,
  type SilanBotGroup,
  type SilanBotRosterEntry,
  type SilanProjectLead,
} from "@t3tools/contracts/silan/bots";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import { Link, useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ArrowUpRightIcon, CheckIcon, ChevronDownIcon, PencilIcon, XIcon } from "lucide-react";
import { useState, type RefObject } from "react";

import { randomUUID } from "../../lib/utils";
import { useRightPanelStore } from "../../rightPanelStore";
import { extractBotCommandErrorMessage, silanBots } from "../../silan/bots/botOperations";
import { deriveBotAvatarRingState, type BotAvatarRingState } from "../../silan/bots/botState.logic";
import { SilanBotAvatar, SilanMonogramAvatar } from "../../silan/bots/SilanBotAvatar";
import { SilanSpaceSeal } from "../../silan/spaces/SilanSpaceSeal";

export type GroupSpaceTileState = "idle" | "working" | "needsYou";
import { useAtomCommand } from "../../state/use-atom-command";
import { ThreadDetailsCard } from "../chat/ThreadDetailsCard";
import { ThreadDetailsSection } from "../chat/ThreadDetailsSection";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { PopoverCreateHandle } from "../ui/popover";
import { Textarea } from "../ui/textarea";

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
  group,
  bots,
  boundSpace = null,
  boundProjectTitle = null,
  spaceTileState = "idle",
  providerLabelsByInstanceId,
  runningBotIds,
  waitingBotIds,
  onRequestDissolve,
}: {
  readonly hostRef: ScopedThreadRef;
  readonly anchor: RefObject<Element | null>;
  readonly handle: ReturnType<typeof PopoverCreateHandle>;
  readonly environmentId: EnvironmentId;
  readonly group: SilanBotGroup;
  readonly bots: ReadonlyArray<SilanBotRosterEntry>;
  readonly boundSpace?: GroupBoundSpaceSummary | null;
  readonly boundProjectTitle?: string | null;
  readonly spaceTileState?: GroupSpaceTileState;
  readonly providerLabelsByInstanceId?: ReadonlyMap<string, string>;
  readonly runningBotIds?: ReadonlySet<SilanBotId>;
  readonly waitingBotIds?: ReadonlySet<SilanBotId>;
  readonly onRequestDissolve: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const mutateBotGroup = useAtomCommand(silanBots.mutateBotGroup, { reportFailure: false });

  const [editingMeta, setEditingMeta] = useState(false);
  const [draftTitle, setDraftTitle] = useState(group.title);
  const [draftGoal, setDraftGoal] = useState(group.goal ?? "");
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const botsById = new Map(bots.map((bot) => [bot.id, bot] as const));
  const leadName =
    group.lead.kind === "silan"
      ? "Silan"
      : (botsById.get(group.lead.botId)?.name ?? group.lead.botId);

  const availableBotsToAdd = bots.filter(
    (bot) => bot.lifecycle === "active" && !group.members.some((member) => member.botId === bot.id),
  );

  const runUpdate = async (
    change:
      | {
          readonly action: "update";
          readonly title?: string;
          readonly goal?: string | null;
          readonly lead?: SilanProjectLead;
          readonly members?: SilanBotGroup["members"];
        }
      | { readonly action: "archive" },
  ): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    setErrorMessage(null);
    const result = await mutateBotGroup({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change:
          change.action === "archive"
            ? {
                action: "archive",
                groupId: group.id,
                expectedRevision: group.revision,
              }
            : {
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
    const ok = await runUpdate({ action: "archive" });
    if (ok) {
      void navigate({ to: "/bots", search: { environmentId } });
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
  ): {
    readonly label: string;
    readonly className: string;
  } | null => {
    if (ring === "working" || ring === "thinking") {
      return {
        label: gt("Working", { $context: "silan group member status" }),
        className: "text-2xs font-normal text-primary",
      };
    }
    if (ring === "needsYou") {
      return {
        label: gt("Waiting on you"),
        className: "text-2xs font-normal text-silan-ochre-foreground",
      };
    }
    if (ring === "failed") {
      return { label: gt("Didn't work"), className: "text-2xs font-normal text-destructive" };
    }
    if (ring === "paused") {
      return { label: gt("Paused"), className: "text-2xs font-normal text-muted-foreground" };
    }
    return null;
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

  const contentKey = [
    group.id,
    group.revision,
    editingMeta ? "edit" : "view",
    group.members.length,
    boundSpace?.id ?? boundProjectTitle ?? "unbound",
    runningBotIds?.size ?? 0,
    waitingBotIds?.size ?? 0,
  ].join(":");

  const activeBotsForLead = bots.filter((bot) => bot.lifecycle === "active");

  return (
    <ThreadDetailsCard threadRef={hostRef} anchor={anchor} handle={handle} contentKey={contentKey}>
      {() => (
        <div data-testid="group-management-panel">
          {/* ① 这个群：标题与共同目标 */}
          <ThreadDetailsSection
            headingId="silan-group-goal-heading"
            title={gt("This Group")}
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
                <Link
                  to="/spaces/$spaceId"
                  params={{ spaceId: boundSpace.id }}
                  search={{ environmentId }}
                  data-silan-txt-act=""
                  className="inline-flex items-center gap-0.5 text-2xs"
                >
                  <span>{gt("Open space")}</span>
                  <ArrowUpRightIcon className="size-3" />
                </Link>
              ) : null
            }
          >
            {boundSpace ? (
              <Link
                to="/spaces/$spaceId"
                params={{ spaceId: boundSpace.id }}
                search={{ environmentId }}
                className="flex min-h-9 items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs hover:bg-silan-row focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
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
            ) : boundProjectTitle ? (
              <div className="flex min-h-9 items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs">
                <SilanSpaceSeal
                  space={{ title: boundProjectTitle }}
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
                  <div className="truncate font-medium text-foreground">{boundProjectTitle}</div>
                  <div className="truncate text-2xs text-muted-foreground">
                    {gt("Shares mounts and notes in this space")}
                  </div>
                </div>
              </div>
            ) : (
              <div className="px-2.5 py-1 text-xs text-muted-foreground">
                {gt("Independent Group (not in a space)")}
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
              group.lifecycle === "active" && availableBotsToAdd.length > 0 ? (
                <Menu>
                  <MenuTrigger
                    render={
                      <button
                        type="button"
                        disabled={busy}
                        data-silan-txt-act=""
                        aria-label={gt("Add Bot to Group")}
                        className="text-2xs disabled:opacity-50"
                      />
                    }
                  >
                    {gt("+ Add Bot")}
                  </MenuTrigger>
                  <MenuPopup align="end">
                    {availableBotsToAdd.map((bot) => (
                      <MenuItem key={bot.id} onClick={() => void handleInviteBot(bot.id)}>
                        <SilanBotAvatar seed={bot.avatar.seed} size={18} />
                        <span className="truncate">{bot.name}</span>
                      </MenuItem>
                    ))}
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
                const runnerName = resolveRunnerShortName(bot);
                const boundaryShort =
                  member.role === "reviewer"
                    ? gt("Strictly read-only")
                    : gt("Worktree read & write");

                return (
                  <div
                    key={member.botId}
                    className="group/member-row flex min-h-9 items-center gap-2 rounded-lg px-2.5 py-1 text-xs hover:bg-silan-row"
                  >
                    <Link
                      to="/bots/$botId"
                      params={{ botId: member.botId }}
                      search={{ environmentId }}
                      className="flex min-w-0 flex-1 items-center gap-2 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                    >
                      <SilanBotAvatar
                        seed={bot?.avatar.seed ?? "eng"}
                        state={ring}
                        size={24}
                        alt={botName}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate font-medium text-foreground">{botName}</span>
                          {statusBadge ? (
                            <span className={statusBadge.className}>{statusBadge.label}</span>
                          ) : null}
                        </div>
                        <div className="truncate text-2xs text-muted-foreground">
                          {runnerName} · {boundaryShort}
                        </div>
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
                            {member.role === "helper" ? <CheckIcon className="size-3.5" /> : null}
                          </MenuItem>
                          <MenuItem
                            onClick={() => void handleSetMemberRole(member.botId, "reviewer")}
                          >
                            <span className="flex-1">{gt("Reviewing · Strictly read-only")}</span>
                            {member.role === "reviewer" ? <CheckIcon className="size-3.5" /> : null}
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
                );
              })}
            </div>
          </ThreadDetailsSection>

          {errorMessage ? (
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
  );
}
