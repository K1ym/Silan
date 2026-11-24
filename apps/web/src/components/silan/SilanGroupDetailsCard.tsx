import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import {
  SilanBotId,
  type SilanBotGroup,
  type SilanBotRosterEntry,
  type SilanProjectLead,
} from "@t3tools/contracts/silan/bots";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import { Link, useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  ArchiveIcon,
  FolderClosedIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useState, type RefObject } from "react";

import { randomUUID } from "../../lib/utils";
import { extractBotCommandErrorMessage, silanBots } from "../../silan/bots/botOperations";
import { deriveBotAvatarRingState } from "../../silan/bots/botState.logic";
import { SilanBotAvatar, SilanMonogramAvatar } from "../../silan/bots/SilanBotAvatar";
import { useAtomCommand } from "../../state/use-atom-command";
import { ThreadDetailsCard } from "../chat/ThreadDetailsCard";
import { ThreadDetailsControl } from "../chat/ThreadDetailsControl";
import { ThreadDetailsSection } from "../chat/ThreadDetailsSection";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { PopoverCreateHandle } from "../ui/popover";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

const SILAN_LEAD_VALUE = "__silan_lead__";

export function SilanGroupDetailsCard({
  hostRef,
  anchor,
  handle,
  environmentId,
  group,
  bots,
  boundProjectTitle,
  onRequestDissolve,
}: {
  readonly hostRef: ScopedThreadRef;
  readonly anchor: RefObject<Element | null>;
  readonly handle: ReturnType<typeof PopoverCreateHandle>;
  readonly environmentId: EnvironmentId;
  readonly group: SilanBotGroup;
  readonly bots: ReadonlyArray<SilanBotRosterEntry>;
  readonly boundProjectTitle: string | null;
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

  const handleChangeLead = async (nextLeadKey: string) => {
    const nextLead: SilanProjectLead =
      nextLeadKey === SILAN_LEAD_VALUE
        ? { kind: "silan" }
        : { kind: "bot", botId: SilanBotId.make(nextLeadKey) };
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

  const handleToggleMemberRole = async (botId: SilanBotId) => {
    const nextMembers = group.members.map((member) =>
      member.botId === botId
        ? {
            ...member,
            role: member.role === "reviewer" ? ("helper" as const) : ("reviewer" as const),
          }
        : member,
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

  const contentKey = `${group.id}:${group.revision}:${editingMeta ? "edit" : "view"}:${group.members.length}`;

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
            <ThreadDetailsSection
              headingId="silan-group-goal-heading"
              title={gt("This Group")}
              separated={false}
              actions={
                group.lifecycle === "active" && !editingMeta ? (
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
                ) : null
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
                <div className="flex flex-col gap-1">
                  <div className="px-2.5 py-1">
                    <div className="text-xs font-medium text-foreground">{group.title}</div>
                    <p className="mt-0.5 text-xs leading-5 text-muted-foreground wrap-anywhere">
                      {group.goal ?? gt("No shared goal recorded yet.")}
                    </p>
                  </div>
                  <div className="flex h-8 items-center gap-2 px-2.5 text-xs text-muted-foreground">
                    <FolderClosedIcon className="size-3.5 shrink-0" />
                    <span className="min-w-0 truncate">
                      {boundProjectTitle ?? gt("No bound project")}
                    </span>
                  </div>
                </div>
              )}
            </ThreadDetailsSection>

            <ThreadDetailsSection
              headingId="silan-group-lead-heading"
              title={gt("Single accountable lead")}
            >
              <div className="px-1.5">
                <Select
                  value={group.lead.kind === "silan" ? SILAN_LEAD_VALUE : group.lead.botId}
                  disabled={busy || group.lifecycle !== "active"}
                  onValueChange={(next) => {
                    if (next) void handleChangeLead(next);
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt("Transfer lead")}>
                    <SelectValue>
                      <span className="inline-flex items-center gap-2">
                        {group.lead.kind === "silan" ? (
                          <SilanMonogramAvatar size={18} />
                        ) : (
                          <SilanBotAvatar
                            seed={botsById.get(group.lead.botId)?.avatar.seed ?? "eng"}
                            size={18}
                          />
                        )}
                        <span>{leadName}</span>
                      </span>
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value={SILAN_LEAD_VALUE}>
                      <span className="inline-flex items-center gap-2">
                        <SilanMonogramAvatar size={18} />
                        {/* oxlint-disable-next-line t3code/no-untranslated-copy -- product name */}
                        <span>Silan</span>
                      </span>
                    </SelectItem>
                    {bots
                      .filter((bot) => bot.lifecycle === "active")
                      .map((bot) => (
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
            </ThreadDetailsSection>

            <ThreadDetailsSection
              headingId="silan-group-members-heading"
              title={gt("Members & roles · {count}", { count: group.members.length })}
              actions={
                group.lifecycle === "active" && availableBotsToAdd.length > 0 ? (
                  <Menu>
                    <MenuTrigger
                      render={
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label={gt("Add Bot to Group")}
                        />
                      }
                    >
                      <PlusIcon className="size-3.5" />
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
                  return (
                    <div
                      key={member.botId}
                      className="group/member-row flex min-h-8 items-center gap-2 rounded-lg px-2.5 text-xs hover:bg-silan-row"
                    >
                      <Link
                        to="/bots/$botId"
                        params={{ botId: member.botId }}
                        search={{ environmentId }}
                        className="flex min-w-0 flex-1 items-center gap-2 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring rounded-sm"
                      >
                        <SilanBotAvatar
                          seed={bot?.avatar.seed ?? "eng"}
                          state={bot ? deriveBotAvatarRingState(bot) : "idle"}
                          size={20}
                          alt={botName}
                        />
                        <span className="min-w-0 truncate font-medium text-foreground">
                          {botName}
                        </span>
                      </Link>
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <button
                              type="button"
                              disabled={busy || group.lifecycle !== "active"}
                              onClick={() => void handleToggleMemberRole(member.botId)}
                              className="cursor-pointer rounded-full bg-silan-mist px-2 py-0.5 text-2xs text-muted-foreground hover:text-foreground disabled:pointer-events-none"
                            />
                          }
                        >
                          {member.role === "reviewer" ? gt("Reviewer") : gt("Helper")}
                        </TooltipTrigger>
                        <TooltipPopup side="top">{gt("Switch role")}</TooltipPopup>
                      </Tooltip>
                      {group.lifecycle === "active" && group.members.length > 1 ? (
                        <button
                          type="button"
                          disabled={busy}
                          aria-label={gt("Remove {name}", { name: botName })}
                          onClick={() => void handleRemoveMember(member.botId)}
                          className="inline-grid size-5 cursor-pointer place-items-center rounded-sm text-muted-foreground opacity-0 group-hover/member-row:opacity-100 hover:text-foreground focus-visible:opacity-100 outline-none"
                        >
                          <XIcon className="size-3" />
                        </button>
                      ) : null}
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

            {group.lifecycle === "active" ? (
              <ThreadDetailsSection
                headingId="silan-group-actions-heading"
                title={gt("Actions")}
                showHeading={false}
              >
                <div className="flex flex-col gap-0.5">
                  <ThreadDetailsControl disabled={busy} onClick={() => void handleArchiveGroup()}>
                    <ArchiveIcon className="size-3.5 text-muted-foreground" />
                    <span className="truncate text-xs">{gt("Archive Group")}</span>
                  </ThreadDetailsControl>
                  <ThreadDetailsControl
                    tone="destructive"
                    disabled={busy}
                    onClick={onRequestDissolve}
                  >
                    <Trash2Icon className="size-3.5" />
                    <span className="truncate text-xs">{gt("Dissolve Group")}</span>
                  </ThreadDetailsControl>
                </div>
              </ThreadDetailsSection>
            ) : null}
          </div>
        )}
      </ThreadDetailsCard>
    </>
  );
}
