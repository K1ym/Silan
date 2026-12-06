import { type EnvironmentId } from "@t3tools/contracts";
import type { SilanBotGroup, SilanBotId, SilanBotRosterEntry } from "@t3tools/contracts/silan/bots";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useState } from "react";

import { SilanConfirmDialog } from "../../../components/silan/SilanConfirmDialog";
import { Button } from "../../../components/ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../../components/ui/dialog";
import { Input } from "../../../components/ui/input";
import { Textarea } from "../../../components/ui/textarea";
import { randomUUID } from "../../../lib/utils";
import { useAtomCommand } from "../../../state/use-atom-command";
import { extractBotCommandErrorMessage, silanBots } from "../botOperations";
import { filterAddableGroupBots } from "../groupState.logic";
import { SilanBotAvatar } from "../SilanBotAvatar";

export { CreateGroupDialog } from "./CreateGroupDialog";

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

export function RenameGroupDialog({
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

export function AddGroupMemberDialog({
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
