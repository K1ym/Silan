import { type EnvironmentId } from "@t3tools/contracts";
import {
  SilanBotCategoryId,
  type SilanBotAccessLevel,
  type SilanBotCategory,
  type SilanBotId,
  type SilanBotMembershipPatch,
  type SilanBotProjectRole,
  type SilanBotRosterEntry,
  type SilanBotSpaceMembershipPatch,
} from "@t3tools/contracts/silan/bots";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import { useGT } from "gt-react";
import { useState } from "react";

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
import { Input } from "../../components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { randomUUID } from "../../lib/utils";
import { type ProviderInstanceEntry } from "../../providerInstances";
import { useAtomCommand } from "../../state/use-atom-command";
import { SilanSpaceSeal } from "../spaces/SilanSpaceSeal";
import { getSilanSpaceMonogram } from "../spaces/silanSpacesQuery";
import { extractBotCommandErrorMessage, silanBots } from "./botOperations";
import { deriveBotAvatarRingState } from "./botState.logic";
import { BotRunnerBadge, SilanBotAvatar } from "./SilanBotAvatar";

export const UNCATEGORIZED_SENTINEL = "__uncategorized__";

export function formatBotRoleLabel(
  role: SilanBotProjectRole,
  gt: (text: string, vars?: Record<string, unknown>) => string,
  isPureResearch = false,
): string {
  switch (role) {
    case "lead":
      return gt("Lead");
    case "member":
      return isPureResearch ? gt("Member (notes & topics)") : gt("Member (can edit files)");
    case "reviewer":
      return gt("Reviewer (strictly read-only)");
  }
}

export function formatBotShortRoleBadge(
  role: SilanBotProjectRole,
  access: SilanBotAccessLevel,
  gt: (text: string, vars?: Record<string, unknown>) => string,
): string {
  if (role === "lead") {
    return gt("Lead");
  }
  if (access === "readOnly" || role === "reviewer") {
    return gt("Read-only", { $context: "silan bot space chip role" });
  }
  return gt("Member", { $context: "silan bot space chip role" });
}

export function formatBotSourceBadge(
  bot: Pick<SilanBotRosterEntry, "source" | "tenancy">,
  gt: (text: string, vars?: Record<string, unknown>) => string,
): string {
  if (bot.tenancy === "temporary") return gt("Temporary", { $context: "silan bot tenancy" });
  if (bot.source === "silanRecruited") return gt("Drafted by Silan");
  if (bot.source === "external") return gt("External companion");
  return gt("Created by you");
}

export function formatBotActivityShort(
  bot: SilanBotRosterEntry,
  gt: (text: string, vars?: Record<string, unknown>) => string,
): string {
  if (bot.holds.length > 0 || bot.lifecycle === "paused") {
    const first = bot.holds[0];
    if (first?.reason === "consecutiveFailures") {
      return gt("Paused after repeated failures");
    }
    if (first?.reason === "budgetExceeded") {
      return gt("Paused at daily limit");
    }
    if (first?.reason === "boundaryViolation") {
      return gt("Needs your review on boundary");
    }
    return gt("Paused", { $context: "silan status label" });
  }
  switch (bot.activity.state) {
    case "thinking":
      return bot.activity.headline
        ? gt("Thinking · {headline}", { headline: bot.activity.headline })
        : gt("Thinking…");
    case "working":
      return bot.activity.headline
        ? gt("Working · {headline}", { headline: bot.activity.headline })
        : gt("Working", { $context: "silan status label" });
    case "needsYou":
      return bot.activity.headline
        ? gt("Needs approval · {headline}", { headline: bot.activity.headline })
        : gt("Needs approval", { $context: "silan status label" });
    case "failed":
      return bot.activity.headline
        ? gt("Stopped · {headline}", { headline: bot.activity.headline })
        : gt("Failed", { $context: "silan status label" });
    case "idle":
      return gt("Idle", { $context: "silan status label" });
  }
}

export function resolveProposalSuggestedSpaces(
  bot: SilanBotRosterEntry,
  spaces: ReadonlyArray<SilanSpaceEntry>,
): ReadonlyArray<{
  readonly spaceId: SilanSpaceId;
  readonly title: string;
  readonly monogram: string;
  readonly isPureResearch: boolean;
  readonly role: SilanBotProjectRole;
  readonly access: SilanBotAccessLevel;
  readonly maxHelpers: number;
}> {
  const spacesById = new Map(spaces.map((s) => [s.id, s] as const));
  const explicit = bot.proposal?.suggestedSpaceMemberships ?? [];
  if (explicit.length > 0) {
    return explicit.map((item) => {
      const space = spacesById.get(item.spaceId);
      const title = space?.title ?? item.spaceId;
      return {
        spaceId: item.spaceId,
        title,
        monogram: getSilanSpaceMonogram(title),
        isPureResearch: (space?.mounts.length ?? 0) === 0,
        role: item.role,
        access: item.access,
        maxHelpers: item.maxHelpers,
      };
    });
  }
  const legacy = bot.proposal?.suggestedMemberships ?? [];
  const mapped: Array<{
    readonly spaceId: SilanSpaceId;
    readonly title: string;
    readonly monogram: string;
    readonly isPureResearch: boolean;
    readonly role: SilanBotProjectRole;
    readonly access: SilanBotAccessLevel;
    readonly maxHelpers: number;
  }> = [];
  const seen = new Set<SilanSpaceId>();
  for (const item of legacy) {
    const matched = spaces.find((s) => s.mounts.some((m) => m.projectId === item.projectId));
    if (!matched || seen.has(matched.id)) continue;
    seen.add(matched.id);
    mapped.push({
      spaceId: matched.id,
      title: matched.title,
      monogram: getSilanSpaceMonogram(matched.title),
      isPureResearch: matched.mounts.length === 0,
      role: item.role,
      access: item.access,
      maxHelpers: item.maxHelpers,
    });
  }
  return mapped;
}

export function BotProposalCard({
  environmentId,
  bot,
  providerEntries,
  spaces,
  onCustomize,
  onAccepted,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: SilanBotRosterEntry;
  readonly providerEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly spaces: ReadonlyArray<SilanSpaceEntry>;
  readonly onCustomize: (bot: SilanBotRosterEntry) => void;
  readonly onAccepted?: (botId: SilanBotId) => void;
}) {
  const gt = useGT();
  const mutateBot = useAtomCommand(silanBots.mutateBot, { reportFailure: false });
  const [pendingAction, setPendingAction] = useState<"accept" | "reject" | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const suggestedSpaces = resolveProposalSuggestedSpaces(bot, spaces);

  const handleAccept = async () => {
    if (pendingAction !== null) return;
    setPendingAction("accept");
    setErrorMessage(null);
    const spaceMemberships: ReadonlyArray<SilanBotSpaceMembershipPatch> = suggestedSpaces.map(
      (item) => ({
        spaceId: item.spaceId,
        role: item.role,
        access: item.access,
        maxHelpers: item.maxHelpers,
      }),
    );
    const legacyMemberships: ReadonlyArray<SilanBotMembershipPatch> = (
      bot.proposal?.suggestedMemberships ?? []
    ).map((item) => ({
      projectId: item.projectId,
      role: item.role,
      access: item.access,
      maxHelpers: item.maxHelpers,
    }));
    const result = await mutateBot({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "acceptProposal",
          botId: bot.id,
          expectedRevision: bot.revision,
          ...(spaceMemberships.length > 0 ? { spaceMemberships } : {}),
          ...(spaceMemberships.length === 0 && legacyMemberships.length > 0
            ? { memberships: legacyMemberships }
            : {}),
        },
      },
    });
    setPendingAction(null);
    const err = extractBotCommandErrorMessage(result, gt);
    if (err !== null) {
      setErrorMessage(err);
      return;
    }
    onAccepted?.(bot.id);
  };

  const handleReject = async () => {
    if (pendingAction !== null) return;
    setPendingAction("reject");
    setErrorMessage(null);
    const result = await mutateBot({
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
    setPendingAction(null);
    const err = extractBotCommandErrorMessage(result, gt);
    if (err !== null) {
      setErrorMessage(err);
    }
  };

  return (
    <article
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
      data-testid={`bot-proposal-card-${bot.id}`}
    >
      <div className="flex items-start gap-3.5">
        <SilanBotAvatar seed={bot.avatar.seed} state="idle" size={46} alt={bot.name} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 data-silan-display="" className="text-base font-medium text-foreground">
              {bot.name}
            </h3>
            <span className="rounded-md bg-accent/12 px-2 py-0.5 text-2xs text-primary">
              {bot.tenancy === "temporary"
                ? gt("Silan draft · Temporary")
                : gt("Silan draft · Permanent")}
            </span>
          </div>
          <p className="mt-1 text-sm text-foreground/90">{bot.summary}</p>
          {bot.proposal?.rationale ? (
            <p className="mt-1.5 border-l-2 border-warning pl-2.5 text-xs text-muted-foreground">
              {bot.proposal.rationale}
            </p>
          ) : null}
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <BotRunnerBadge runner={bot.defaultRunner} entries={providerEntries} />
            {suggestedSpaces.map((item) => (
              <span
                key={item.spaceId}
                data-silan-bot-space-chip={item.access === "readOnly" ? "ro" : ""}
              >
                <SilanSpaceSeal space={item} size="xs" />
                <span>{item.title}</span>
                <span data-role="">{formatBotRoleLabel(item.role, gt, item.isPureResearch)}</span>
              </span>
            ))}
            {bot.skillNoteId ? (
              <span className="rounded-md border border-border/80 px-2 py-0.5 text-xs text-muted-foreground">
                {gt("Includes starter skill note")}
              </span>
            ) : null}
          </div>
        </div>
      </div>

      {errorMessage ? (
        <p role="alert" className="text-xs text-destructive">
          {errorMessage}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border/60 pt-3">
        <Button
          size="sm"
          variant="ghost"
          disabled={pendingAction !== null}
          onClick={() => void handleReject()}
        >
          {gt("Dismiss", { $context: "silan bot proposal dismiss" })}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={pendingAction !== null}
          onClick={() => onCustomize(bot)}
        >
          {gt("Customize…")}
        </Button>
        <Button
          size="sm"
          variant="default"
          disabled={pendingAction !== null}
          onClick={() => void handleAccept()}
        >
          {pendingAction === "accept" ? gt("Enabling…") : gt("Create & enable")}
        </Button>
      </div>
    </article>
  );
}

export function KeepTemporaryBotDialog({
  open,
  onOpenChange,
  environmentId,
  bot,
  categories,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly bot: SilanBotRosterEntry;
  readonly categories: ReadonlyArray<SilanBotCategory>;
}) {
  const gt = useGT();
  const mutateBot = useAtomCommand(silanBots.mutateBot, { reportFailure: false });
  const [name, setName] = useState(bot.name);
  const [summary, setSummary] = useState(bot.summary);
  const [categorySelection, setCategorySelection] = useState<string>(
    bot.categoryId ?? UNCATEGORIZED_SENTINEL,
  );
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleKeep = async () => {
    if (submitting) return;
    if (name.trim().length === 0) {
      setErrorMessage(gt("Enter a name for this Bot."));
      return;
    }
    setSubmitting(true);
    setErrorMessage(null);
    const result = await mutateBot({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "keepTemporary",
          botId: bot.id,
          expectedRevision: bot.revision,
          name: name.trim(),
          ...(summary.trim().length > 0 ? { summary: summary.trim() } : {}),
          categoryId:
            categorySelection === UNCATEGORIZED_SENTINEL
              ? null
              : SilanBotCategoryId.make(categorySelection),
        },
      },
    });
    setSubmitting(false);
    const err = extractBotCommandErrorMessage(result, gt);
    if (err !== null) {
      setErrorMessage(err);
      return;
    }
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-115">
        <DialogHeader>
          <DialogTitle>
            <span data-silan-display="">
              {gt('Keep "{name}" as permanent', { name: bot.name })}
            </span>
          </DialogTitle>
          <DialogDescription>
            {gt(
              "Keeping it moves it into your permanent roster with its skill notes and unlocks joining additional spaces; existing space permissions never expand automatically.",
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-3">
              <SilanBotAvatar
                seed={bot.avatar.seed}
                state={deriveBotAvatarRingState(bot)}
                size={46}
                alt={bot.name}
              />
              <div className="min-w-0 flex-1">
                <Input
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  aria-label={gt("Name")}
                  maxLength={80}
                />
              </div>
            </div>
            <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
              <span>{gt("Noticed specialty")}</span>
              <Input
                value={summary}
                onChange={(event) => setSummary(event.target.value)}
                maxLength={240}
              />
            </label>
            <div className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
              <span>{gt("Place in category")}</span>
              <Select
                value={categorySelection}
                onValueChange={(next) => {
                  if (next) setCategorySelection(next);
                }}
              >
                <SelectTrigger aria-label={gt("Place in category")}>
                  <SelectValue>
                    {categorySelection === UNCATEGORIZED_SENTINEL
                      ? gt("Uncategorized")
                      : (categories.find((c) => c.id === categorySelection)?.name ??
                        gt("Uncategorized"))}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value={UNCATEGORIZED_SENTINEL}>{gt("Uncategorized")}</SelectItem>
                  {categories.map((category) => (
                    <SelectItem key={category.id} value={category.id}>
                      {category.name}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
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
            {gt("Not now", { $context: "silan keep bot dialog" })}
          </Button>
          <Button
            type="button"
            variant="default"
            disabled={submitting}
            onClick={() => void handleKeep()}
          >
            {submitting ? gt("Keeping…") : gt("Keep", { $context: "silan keep bot button" })}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
