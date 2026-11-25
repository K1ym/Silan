import { useAtomValue } from "@effect/atom-react";
import { makeSilanPendingMessage } from "@t3tools/client-runtime/operations/silan";
import { CommandId, type EnvironmentId, type ProjectId } from "@t3tools/contracts";
import {
  SilanBotCategoryId,
  type SilanBotCategory,
  type SilanBotId,
  type SilanBotMembershipPatch,
  type SilanBotProjectRole,
  type SilanBotRosterEntry,
  type SilanBotRunner,
  type SilanBotTenancy,
} from "@t3tools/contracts/silan/bots";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import { AsyncResult, Atom } from "effect/reactivity";
import { Link, useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ArrowUpRightIcon, BotIcon, PlusIcon, RefreshCwIcon, UsersIcon, XIcon } from "lucide-react";
import { useState } from "react";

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
import { cn, randomUUID } from "../../lib/utils";
import { deriveProviderInstanceEntries, type ProviderInstanceEntry } from "../../providerInstances";
import { useProjects } from "../../state/entities";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  BUILTIN_BOT_AVATAR_PRESETS,
  getSilanEmptyPlateSvg,
  normalizeBotAvatarSeed,
  shuffleBotPortraitSeed,
} from "./botAssets";
import { extractBotCommandErrorMessage, silanBots, useSilanBotWorkspace } from "./botOperations";
import {
  deriveBotAvatarRingState,
  validateCreateBotDraft,
  type BotsIndexSearch,
} from "./botState.logic";
import {
  BotRunnerBadge,
  BotRunnerSelect,
  SilanBotAvatar,
  SilanCornerCalmFlower,
  SilanGroupAvatar,
  buildRunnerOptions,
} from "./SilanBotAvatar";
import { CreateGroupDialog } from "./SilanGroupPage";

const NEW_CATEGORY_SENTINEL = "__new_category__";
const UNCATEGORIZED_SENTINEL = "__uncategorized__";

function pickDefaultRunner(entries: ReadonlyArray<ProviderInstanceEntry>): SilanBotRunner | null {
  const options = buildRunnerOptions(entries);
  const first = options[0];
  if (first) {
    return {
      instanceId: first.instanceId,
      model: first.model,
    };
  }
  return null;
}

export function formatBotRoleLabel(
  role: SilanBotProjectRole,
  gt: (text: string) => string,
): string {
  switch (role) {
    case "lead":
      return gt("Lead");
    case "member":
      return gt("Member (isolated worktree)");
    case "reviewer":
      return gt("Reviewer (read-only)");
  }
}

export function formatBotSourceBadge(
  bot: Pick<SilanBotRosterEntry, "source" | "tenancy">,
  gt: (text: string) => string,
): string {
  if (bot.tenancy === "temporary") {
    return gt("Helping out");
  }
  switch (bot.source) {
    case "silanRecruited":
      return gt("Drafted by Silan");
    case "external":
      return gt("External helper");
    case "ownerCreated":
      return gt("Created by you");
  }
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
        ? gt("Needs your OK · {headline}", { headline: bot.activity.headline })
        : gt("Needs your OK", { $context: "silan status label" });
    case "failed":
      return bot.activity.headline
        ? gt("Stopped · {headline}", { headline: bot.activity.headline })
        : gt("Didn't go through");
    case "idle":
      return gt("Idle", { $context: "silan status label" });
  }
}

function BotProposalCard({
  environmentId,
  bot,
  providerEntries,
  projectNamesById,
  onCustomize,
  onAccepted,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: SilanBotRosterEntry;
  readonly providerEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly projectNamesById: ReadonlyMap<ProjectId, string>;
  readonly onCustomize: (bot: SilanBotRosterEntry) => void;
  readonly onAccepted?: (botId: SilanBotId) => void;
}) {
  const gt = useGT();
  const mutateBot = useAtomCommand(silanBots.mutateBot, { reportFailure: false });
  const [pendingAction, setPendingAction] = useState<"accept" | "reject" | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleAccept = async () => {
    if (pendingAction !== null) return;
    setPendingAction("accept");
    setErrorMessage(null);
    const memberships: ReadonlyArray<SilanBotMembershipPatch> = (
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
          ...(memberships.length > 0 ? { memberships } : {}),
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

  const suggestedMemberships = bot.proposal?.suggestedMemberships ?? [];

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
            {suggestedMemberships.map((item) => (
              <span
                key={item.projectId}
                className="rounded-md border border-border/80 bg-secondary/40 px-2 py-0.5 text-xs text-muted-foreground"
              >
                {projectNamesById.get(item.projectId) ?? item.projectId} ·{" "}
                {formatBotRoleLabel(item.role, gt)}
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

interface DraftMembershipRow {
  readonly rowKey: string;
  readonly projectId: ProjectId;
  readonly role: SilanBotProjectRole;
}

export function CreateBotDialog({
  open,
  onOpenChange,
  environmentId,
  categories,
  providerEntries,
  proposalBot,
  onCreated,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly categories: ReadonlyArray<SilanBotCategory>;
  readonly providerEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly proposalBot?: SilanBotRosterEntry | null;
  readonly onCreated?: (botId: SilanBotId) => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const allProjects = useProjects();
  const envProjects = allProjects.filter((project) => project.environmentId === environmentId);

  const mutateBot = useAtomCommand(silanBots.mutateBot, { reportFailure: false });
  const mutateCategory = useAtomCommand(silanBots.mutateBotCategory, { reportFailure: false });
  const createSilanConversation = useAtomCommand(silan.createConversation, {
    reportFailure: false,
  });

  const readyRunnerOptions = buildRunnerOptions(providerEntries);
  const initialRunner = proposalBot
    ? readyRunnerOptions.some(
        (opt) =>
          opt.instanceId === proposalBot.defaultRunner.instanceId &&
          opt.model === proposalBot.defaultRunner.model,
      )
      ? proposalBot.defaultRunner
      : pickDefaultRunner(providerEntries)
    : pickDefaultRunner(providerEntries);
  const [avatarSeed, setAvatarSeed] = useState<string>(proposalBot?.avatar.seed ?? "eng");
  const [name, setName] = useState<string>(proposalBot?.name ?? "");
  const [summary, setSummary] = useState<string>(proposalBot?.summary ?? "");
  const [instructions, setInstructions] = useState<string>(proposalBot?.instructions ?? "");
  const [runner, setRunner] = useState<SilanBotRunner | null>(initialRunner);
  const effectiveRunner: SilanBotRunner | null =
    runner === null && readyRunnerOptions[0]
      ? { instanceId: readyRunnerOptions[0].instanceId, model: readyRunnerOptions[0].model }
      : runner;
  const [tenancy, setTenancy] = useState<SilanBotTenancy>(proposalBot?.tenancy ?? "permanent");
  const [categorySelection, setCategorySelection] = useState<string>(
    proposalBot?.categoryId ?? UNCATEGORIZED_SENTINEL,
  );
  const [newCategoryName, setNewCategoryName] = useState<string>("");
  const [memberships, setMemberships] = useState<ReadonlyArray<DraftMembershipRow>>(() => {
    if (proposalBot?.proposal?.suggestedMemberships.length) {
      return proposalBot.proposal.suggestedMemberships.map((m) => ({
        rowKey: randomUUID(),
        projectId: m.projectId,
        role: m.role,
      }));
    }
    const firstProject = envProjects[0];
    return firstProject
      ? [{ rowKey: randomUUID(), projectId: firstProject.id, role: "member" }]
      : [];
  });
  const [silanAssistPrompt, setSilanAssistPrompt] = useState<string>("");
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [assisting, setAssisting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleAskSilanAssist = async () => {
    const trimmed = silanAssistPrompt.trim();
    const promptText =
      trimmed.length > 0
        ? gt("Please draft a Silan Bot proposal for this responsibility: {need}", { need: trimmed })
        : gt("Please help me draft a new Silan Bot proposal tailored to my current projects.");
    const pending = makeSilanPendingMessage({
      conversation: null,
      text: promptText,
      surface: isElectron ? "desktop" : "web",
      commandId: CommandId.make(randomUUID()),
    });
    if (!pending || pending._tag !== "Create") return;
    setAssisting(true);
    setErrorMessage(null);
    const result = await createSilanConversation({
      environmentId,
      input: pending.input,
    });
    setAssisting(false);
    if (AsyncResult.isSuccess(result)) {
      onOpenChange(false);
      void navigate({
        to: "/silan",
        search: {
          environmentId,
          conversationId: result.value.conversation.id,
        },
      });
    } else {
      setErrorMessage(gt("Could not send the draft request to Silan. Please try again."));
    }
  };

  const handleAddProjectRow = () => {
    const usedIds = new Set(memberships.map((m) => m.projectId));
    const available = envProjects.find((project) => !usedIds.has(project.id)) ?? envProjects[0];
    if (!available) return;
    setMemberships((prev) => [
      ...prev,
      { rowKey: randomUUID(), projectId: available.id, role: "member" },
    ]);
  };

  const handleSubmit = async () => {
    if (submitting) return;
    const validation = validateCreateBotDraft({
      name,
      summary,
      instanceId: effectiveRunner?.instanceId ?? "",
      model: effectiveRunner?.model ?? "",
    });
    if (validation === "missingName") {
      setErrorMessage(gt("Enter a name for this Bot."));
      return;
    }
    if (validation === "missingSummary") {
      setErrorMessage(gt("Enter a one-line specialty so you and Silan know what it owns."));
      return;
    }
    if (validation === "missingRunner" || !effectiveRunner) {
      setErrorMessage(gt("Select a default provider and model."));
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);

    let resolvedCategoryId: SilanBotCategoryId | null = null;
    if (categorySelection === NEW_CATEGORY_SENTINEL) {
      const trimmedCategory = newCategoryName.trim();
      if (trimmedCategory.length === 0) {
        setSubmitting(false);
        setErrorMessage(gt("Enter a name for the new category or choose Uncategorized."));
        return;
      }
      const createdCategoryId = SilanBotCategoryId.make(randomUUID());
      const categoryRes = await mutateCategory({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          change: {
            action: "create",
            categoryId: createdCategoryId,
            name: trimmedCategory,
          },
        },
      });
      const catErr = extractBotCommandErrorMessage(categoryRes, gt);
      if (catErr !== null) {
        setSubmitting(false);
        setErrorMessage(catErr);
        return;
      }
      resolvedCategoryId = createdCategoryId;
    } else if (categorySelection !== UNCATEGORIZED_SENTINEL) {
      resolvedCategoryId = SilanBotCategoryId.make(categorySelection);
    }

    const dedupedByProject = new Map<ProjectId, SilanBotMembershipPatch>();
    for (const row of memberships) {
      dedupedByProject.set(row.projectId, {
        projectId: row.projectId,
        role: row.role,
        access: row.role === "reviewer" ? "readOnly" : "workspaceWrite",
      });
    }
    const membershipPatches = [...dedupedByProject.values()];

    const normalizedSeed = normalizeBotAvatarSeed(avatarSeed);

    const result = await mutateBot({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: proposalBot
          ? {
              action: "acceptProposal",
              botId: proposalBot.id,
              expectedRevision: proposalBot.revision,
              name: name.trim(),
              summary: summary.trim(),
              ...(instructions.trim().length > 0 ? { instructions: instructions.trim() } : {}),
              defaultRunner: effectiveRunner,
              tenancy,
              categoryId: resolvedCategoryId,
              memberships: membershipPatches,
            }
          : {
              action: "create",
              name: name.trim(),
              avatar: { seed: normalizedSeed },
              summary: summary.trim(),
              ...(instructions.trim().length > 0 ? { instructions: instructions.trim() } : {}),
              defaultRunner: effectiveRunner,
              tenancy,
              categoryId: resolvedCategoryId,
              createSkillNote: true,
              memberships: membershipPatches,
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
      const createdId = result.value.bot.id;
      onOpenChange(false);
      if (onCreated) {
        onCreated(createdId);
      } else {
        void navigate({
          to: "/bots/$botId",
          params: { botId: createdId },
          search: { environmentId },
        });
      }
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup data-silan-dialog-popup="" className="max-w-[560px]">
        <DialogHeader>
          <DialogTitle>
            <span data-silan-display="">
              {proposalBot ? gt("Customize Bot draft") : gt("Create a Bot yourself")}
            </span>
          </DialogTitle>
          <DialogDescription>
            {proposalBot
              ? gt("Adjust name, model, or project roles before enabling this Bot.")
              : gt("Give it a clear specialty, default model, and bounded project roles.")}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel>
          <div className="flex flex-col gap-4">
            {!proposalBot ? (
              <div className="flex flex-col gap-2 rounded-lg border border-border/80 bg-secondary/35 p-3">
                <p className="text-xs text-muted-foreground">
                  {gt(
                    "Write one line on what it should own and let Silan draft the fields for you.",
                  )}
                </p>
                <div className="flex items-center gap-2">
                  <Input
                    size="sm"
                    value={silanAssistPrompt}
                    onChange={(event) => setSilanAssistPrompt(event.target.value)}
                    placeholder={gt("e.g. Watch desktop release smoke checks and changelog notes")}
                  />
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={assisting || submitting}
                    onClick={() => void handleAskSilanAssist()}
                  >
                    {assisting ? gt("Sending…") : gt("Ask Silan to draft")}
                    <ArrowUpRightIcon className="size-3.5" />
                  </Button>
                </div>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border/70 p-3">
              <SilanBotAvatar seed={avatarSeed} state="idle" size={58} alt={name || gt("Bot")} />
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {BUILTIN_BOT_AVATAR_PRESETS.map((preset) => {
                    const selected = avatarSeed === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => setAvatarSeed(preset.id)}
                        aria-label={preset.labelEn}
                        className={cn(
                          "rounded-full p-0.5 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                          selected ? "ring-2 ring-primary" : "opacity-80 hover:opacity-100",
                        )}
                      >
                        <SilanBotAvatar seed={preset.id} size={28} />
                      </button>
                    );
                  })}
                </div>
                <div>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => setAvatarSeed((prev) => shuffleBotPortraitSeed(prev))}
                  >
                    <RefreshCwIcon className="size-3" />
                    {gt("Shuffle portrait")}
                  </Button>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
                <span>{gt("Name")}</span>
                <Input
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder={gt("e.g. Release Warden")}
                  maxLength={80}
                />
              </label>

              <div className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
                <span>{gt("Sidebar category")}</span>
                <Select
                  value={categorySelection}
                  onValueChange={(next) => {
                    if (next) setCategorySelection(next);
                  }}
                >
                  <SelectTrigger aria-label={gt("Sidebar category")}>
                    <SelectValue>
                      {categorySelection === UNCATEGORIZED_SENTINEL
                        ? gt("Uncategorized")
                        : categorySelection === NEW_CATEGORY_SENTINEL
                          ? gt("+ New category…")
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
                    <SelectItem value={NEW_CATEGORY_SENTINEL}>{gt("+ New category…")}</SelectItem>
                  </SelectPopup>
                </Select>
                {categorySelection === NEW_CATEGORY_SENTINEL ? (
                  <Input
                    size="sm"
                    value={newCategoryName}
                    onChange={(event) => setNewCategoryName(event.target.value)}
                    placeholder={gt("Category name")}
                    maxLength={64}
                  />
                ) : null}
              </div>
            </div>

            <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
              <span>{gt("One-line specialty")}</span>
              <Input
                value={summary}
                onChange={(event) => setSummary(event.target.value)}
                placeholder={gt("What this Bot owns and checks first")}
                maxLength={240}
              />
            </label>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
                <span>{gt("Default provider & model")}</span>
                <BotRunnerSelect
                  value={effectiveRunner}
                  entries={providerEntries}
                  ariaLabel={gt("Default provider & model")}
                  onChange={setRunner}
                  wrapperClassName="w-full"
                />
              </div>

              <div className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
                <span>{gt("Tenancy")}</span>
                <Select
                  value={tenancy}
                  onValueChange={(next) => {
                    if (next === "permanent" || next === "temporary") {
                      setTenancy(next);
                    }
                  }}
                >
                  <SelectTrigger aria-label={gt("Tenancy")}>
                    <SelectValue>
                      {tenancy === "permanent"
                        ? gt("Permanent Bot")
                        : gt("Temporary helper (archive after task)")}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="permanent">{gt("Permanent Bot")}</SelectItem>
                    <SelectItem value="temporary">
                      {gt("Temporary helper (archive after task)")}
                    </SelectItem>
                  </SelectPopup>
                </Select>
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-foreground">
                  {gt("Project access & role")}
                </span>
                {envProjects.length > 0 ? (
                  <Button type="button" size="xs" variant="ghost" onClick={handleAddProjectRow}>
                    <PlusIcon className="size-3.5" />
                    {gt("Add project")}
                  </Button>
                ) : null}
              </div>

              {memberships.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
                  {envProjects.length === 0
                    ? gt("No projects in this environment yet. You can grant project access later.")
                    : gt(
                        "No project access granted yet. Add a project so this Bot can work inside it.",
                      )}
                </p>
              ) : (
                <div className="flex flex-col gap-2">
                  {memberships.map((row) => {
                    const selectedProject = envProjects.find((p) => p.id === row.projectId);
                    return (
                      <div
                        key={row.rowKey}
                        className="flex items-center gap-2 rounded-lg border border-border/70 p-2"
                      >
                        <div className="min-w-0 flex-1">
                          <Select
                            value={row.projectId}
                            onValueChange={(nextId) => {
                              if (!nextId) return;
                              setMemberships((prev) =>
                                prev.map((item) =>
                                  item.rowKey === row.rowKey
                                    ? { ...item, projectId: nextId as ProjectId }
                                    : item,
                                ),
                              );
                            }}
                          >
                            <SelectTrigger size="sm" aria-label={gt("Project")}>
                              <SelectValue>{selectedProject?.title ?? row.projectId}</SelectValue>
                            </SelectTrigger>
                            <SelectPopup>
                              {envProjects.map((project) => (
                                <SelectItem key={project.id} value={project.id}>
                                  {project.title}
                                </SelectItem>
                              ))}
                            </SelectPopup>
                          </Select>
                        </div>

                        <div className="w-48 shrink-0">
                          <Select
                            value={row.role}
                            onValueChange={(nextRole) => {
                              if (
                                nextRole === "lead" ||
                                nextRole === "member" ||
                                nextRole === "reviewer"
                              ) {
                                setMemberships((prev) =>
                                  prev.map((item) =>
                                    item.rowKey === row.rowKey ? { ...item, role: nextRole } : item,
                                  ),
                                );
                              }
                            }}
                          >
                            <SelectTrigger size="sm" aria-label={gt("Role")}>
                              <SelectValue>{formatBotRoleLabel(row.role, gt)}</SelectValue>
                            </SelectTrigger>
                            <SelectPopup>
                              <SelectItem value="lead">{gt("Lead")}</SelectItem>
                              <SelectItem value="member">
                                {gt("Member (isolated worktree)")}
                              </SelectItem>
                              <SelectItem value="reviewer">{gt("Reviewer (read-only)")}</SelectItem>
                            </SelectPopup>
                          </Select>
                        </div>

                        <Button
                          type="button"
                          size="icon-xs"
                          variant="ghost"
                          aria-label={gt("Remove project")}
                          onClick={() =>
                            setMemberships((prev) =>
                              prev.filter((item) => item.rowKey !== row.rowKey),
                            )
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

            <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
              <span>{gt("Working instructions (optional)")}</span>
              <Textarea
                rows={2}
                value={instructions}
                onChange={(event) => setInstructions(event.target.value)}
                placeholder={gt("Boundaries, preferred checks, or handoff expectations")}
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
            disabled={submitting || readyRunnerOptions.length === 0}
            onClick={() => void handleSubmit()}
          >
            {submitting ? gt("Saving…") : proposalBot ? gt("Create & enable") : gt("Create Bot")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function AskSilanDraftDialog({
  open,
  onOpenChange,
  environmentId,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const createSilanConversation = useAtomCommand(silan.createConversation, {
    reportFailure: false,
  });
  const [needText, setNeedText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSubmit = async () => {
    if (submitting) return;
    const trimmed = needText.trim();
    if (trimmed.length === 0) {
      setErrorMessage(gt("Describe in a sentence what help you want Silan to recruit."));
      return;
    }
    const pending = makeSilanPendingMessage({
      conversation: null,
      text: gt("Please draft a Silan Bot proposal for: {need}", { need: trimmed }),
      surface: isElectron ? "desktop" : "web",
      commandId: CommandId.make(randomUUID()),
    });
    if (!pending || pending._tag !== "Create") return;
    setSubmitting(true);
    setErrorMessage(null);
    const result = await createSilanConversation({
      environmentId,
      input: pending.input,
    });
    setSubmitting(false);
    if (AsyncResult.isSuccess(result)) {
      onOpenChange(false);
      void navigate({
        to: "/silan",
        search: {
          environmentId,
          conversationId: result.value.conversation.id,
        },
      });
    } else {
      setErrorMessage(gt("Could not start a recruitment chat with Silan."));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-[500px]">
        <DialogHeader>
          <DialogTitle>
            <span data-silan-display="">{gt("Ask Silan to draft a Bot")}</span>
          </DialogTitle>
          <DialogDescription>
            {gt(
              "Tell Silan what responsibility is missing. She will propose a Bot card with suggested model, skill note, and project roles for your review.",
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-3">
            <Textarea
              rows={3}
              value={needText}
              onChange={(event) => setNeedText(event.target.value)}
              placeholder={gt(
                "e.g. Help me guard database migrations, verify backward compatibility, and review schema diffs before merge.",
              )}
            />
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
            disabled={submitting}
            onClick={() => void handleSubmit()}
          >
            {submitting ? gt("Asking Silan…") : gt("Ask Silan to draft")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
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
      <DialogPopup className="max-w-[460px]">
        <DialogHeader>
          <DialogTitle>
            <span data-silan-display="">
              {gt('Keep "{name}" as permanent', { name: bot.name })}
            </span>
          </DialogTitle>
          <DialogDescription>
            {gt(
              "Keeping it moves it into your permanent roster along with the skill notes it gathered. Project permissions never expand automatically.",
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
            {submitting ? gt("Keeping…") : gt("Keep Bot")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

const emptyProviders = Atom.make<ReadonlyArray<never>>([]);

export function SilanBotsLandingPage({ search }: { readonly search: BotsIndexSearch }) {
  const gt = useGT();
  const navigate = useNavigate();
  const selection = useAtomValue(silanEnvironmentSelectionAtom(search.environmentId));
  const environmentId = selection.status === "select-environment" ? null : selection.environmentId;
  const workspace = useSilanBotWorkspace(environmentId);
  const rawProviders = useAtomValue(
    environmentId === null ? emptyProviders : providersIgnoringCheckedAtAtom(environmentId),
  );
  const providerEntries = deriveProviderInstanceEntries(rawProviders);
  const allProjects = useProjects();

  const projectNamesById = new Map<ProjectId, string>();
  for (const project of allProjects) {
    if (project.environmentId === environmentId) {
      projectNamesById.set(project.id, project.title);
    }
  }

  const clearFlowSearch = () => {
    void navigate({
      to: "/bots",
      search: environmentId ? { environmentId } : {},
      replace: true,
    });
  };

  if (selection.status === "select-environment" || environmentId === null) {
    return (
      <SidebarInset role="main" className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
        <WorkspacePageHeader electron={isElectron}>
          <h1 data-silan-display="" className="text-sm font-medium">
            {gt("Bots")}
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
  const bots = roster?.bots ?? [];
  const categories = roster?.categories ?? [];
  const groups = (roster?.groups ?? []).filter((group) => group.lifecycle === "active");
  const proposedBots = bots.filter((bot) => bot.lifecycle === "proposed");
  const permanentBots = bots.filter(
    (bot) =>
      (bot.lifecycle === "active" || bot.lifecycle === "paused") && bot.tenancy === "permanent",
  );
  const temporaryBots = bots.filter(
    (bot) =>
      (bot.lifecycle === "active" || bot.lifecycle === "paused") && bot.tenancy === "temporary",
  );
  const botsById = new Map(bots.map((bot) => [bot.id, bot] as const));

  const customizingProposal = search.proposalBotId
    ? (bots.find((bot) => bot.id === search.proposalBotId && bot.lifecycle === "proposed") ?? null)
    : null;
  const keepingBot = search.keepBotId
    ? (bots.find((bot) => bot.id === search.keepBotId && bot.tenancy === "temporary") ?? null)
    : null;

  const isEmptyDirectory =
    !workspace.isPending &&
    proposedBots.length === 0 &&
    permanentBots.length === 0 &&
    temporaryBots.length === 0 &&
    groups.length === 0;

  const noBotsSvg = getSilanEmptyPlateSvg("no-bots");

  return (
    <SidebarInset role="main" className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <WorkspacePageHeader electron={isElectron}>
        <div className="flex min-w-0 flex-1 items-center justify-between gap-3">
          <h1 data-silan-display="" className="truncate text-sm font-medium">
            {gt("Bots & Groups")}
          </h1>
          {!isEmptyDirectory ? (
            <div className="flex shrink-0 items-center gap-2">
              <Button
                size="xs"
                variant="ghost"
                onClick={() =>
                  void navigate({
                    to: "/bots",
                    search: { environmentId, flow: "group" },
                  })
                }
              >
                <UsersIcon className="size-3.5" />
                {gt("Start a Group")}
              </Button>
              <Button
                size="xs"
                variant="outline"
                onClick={() =>
                  void navigate({
                    to: "/bots",
                    search: { environmentId, flow: "create" },
                  })
                }
              >
                <PlusIcon className="size-3.5" />
                {gt("Create a Bot…")}
              </Button>
              <Button
                size="xs"
                variant="default"
                onClick={() =>
                  void navigate({
                    to: "/bots",
                    search: { environmentId, flow: "draft" },
                  })
                }
              >
                <BotIcon className="size-3.5" />
                {gt("Ask Silan to draft…")}
              </Button>
            </div>
          ) : null}
        </div>
      </WorkspacePageHeader>

      <ScrollArea className="min-h-0 flex-1">
        <div className="relative mx-auto flex max-w-[780px] flex-col gap-7 px-6 py-8">
          <SilanCornerCalmFlower />

          {workspace.isPending ? (
            <p className="text-sm text-muted-foreground" role="status">
              {gt("Loading Bot roster…")}
            </p>
          ) : workspace.error && roster === null ? (
            <div className="flex items-center gap-3 rounded-xl border border-border p-4 text-sm">
              <span className="text-muted-foreground">{workspace.error}</span>
              <Button size="xs" variant="outline" onClick={workspace.refresh}>
                {gt("Retry")}
              </Button>
            </div>
          ) : isEmptyDirectory ? (
            <div
              className="flex flex-col items-center justify-center gap-4 py-14 text-center"
              data-testid="bots-empty-state"
            >
              {noBotsSvg ? (
                <div
                  data-silan-empty-plate=""
                  aria-hidden="true"
                  dangerouslySetInnerHTML={{ __html: noBotsSvg }}
                />
              ) : null}
              <div className="max-w-md space-y-1.5">
                <h2 data-silan-display="" className="text-lg font-medium text-foreground">
                  {gt("No permanent Bots yet")}
                </h2>
                <p className="text-sm text-muted-foreground">
                  {gt(
                    "Tell Silan what extra hands you need and let her draft a proposal, or pick a model and project to create one yourself.",
                  )}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                <Button
                  variant="default"
                  onClick={() =>
                    void navigate({
                      to: "/bots",
                      search: { environmentId, flow: "draft" },
                    })
                  }
                >
                  {gt("Ask Silan to draft a Bot…")}
                </Button>
                <Button
                  variant="outline"
                  onClick={() =>
                    void navigate({
                      to: "/bots",
                      search: { environmentId, flow: "create" },
                    })
                  }
                >
                  {gt("Create a Bot yourself…")}
                </Button>
              </div>
            </div>
          ) : (
            <>
              {proposedBots.length > 0 ? (
                <section className="flex flex-col gap-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                      {gt("Draft proposals · {count}", { count: proposedBots.length })}
                    </h2>
                  </div>
                  <div className="flex flex-col gap-3">
                    {proposedBots.map((bot) => (
                      <BotProposalCard
                        key={bot.id}
                        environmentId={environmentId}
                        bot={bot}
                        providerEntries={providerEntries}
                        projectNamesById={projectNamesById}
                        onCustomize={(target) =>
                          void navigate({
                            to: "/bots",
                            search: { environmentId, flow: "create", proposalBotId: target.id },
                          })
                        }
                        onAccepted={(botId) =>
                          void navigate({
                            to: "/bots/$botId",
                            params: { botId },
                            search: { environmentId },
                          })
                        }
                      />
                    ))}
                  </div>
                </section>
              ) : null}

              {permanentBots.length > 0 ? (
                <section className="flex flex-col gap-3">
                  <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                    {gt("Permanent Bots · {count}", { count: permanentBots.length })}
                  </h2>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {permanentBots.map((bot) => {
                      const catName = categories.find((c) => c.id === bot.categoryId)?.name;
                      return (
                        <Link
                          key={bot.id}
                          to="/bots/$botId"
                          params={{ botId: bot.id }}
                          search={{ environmentId }}
                          className="flex items-start gap-3 rounded-xl border border-border bg-card p-3.5 transition-colors hover:bg-secondary/40"
                        >
                          <SilanBotAvatar
                            seed={bot.avatar.seed}
                            state={deriveBotAvatarRingState(bot)}
                            size={42}
                            alt={bot.name}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span
                                data-silan-display=""
                                className="truncate text-sm font-medium text-foreground"
                              >
                                {bot.name}
                              </span>
                              {catName ? (
                                <span className="rounded bg-secondary px-1.5 py-0.5 text-2xs text-muted-foreground">
                                  {catName}
                                </span>
                              ) : null}
                            </div>
                            <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">
                              {bot.summary}
                            </p>
                            <p className="mt-1.5 text-xs text-foreground/80">
                              {formatBotActivityShort(bot, gt)}
                            </p>
                          </div>
                        </Link>
                      );
                    })}
                  </div>
                </section>
              ) : null}

              {temporaryBots.length > 0 ? (
                <section className="flex flex-col gap-3">
                  <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                    {gt("Helping out · {count}", { count: temporaryBots.length })}
                  </h2>
                  <div className="flex flex-col gap-2">
                    {temporaryBots.map((bot) => (
                      <div
                        key={bot.id}
                        className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card p-3.5"
                      >
                        <Link
                          to="/bots/$botId"
                          params={{ botId: bot.id }}
                          search={{ environmentId }}
                          className="flex min-w-0 flex-1 items-center gap-3"
                        >
                          <SilanBotAvatar
                            seed={bot.avatar.seed}
                            state={deriveBotAvatarRingState(bot)}
                            size={38}
                            alt={bot.name}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span
                                data-silan-display=""
                                className="truncate text-sm font-medium text-foreground"
                              >
                                {bot.name}
                              </span>
                              <span className="rounded bg-secondary px-1.5 py-0.5 text-2xs text-muted-foreground">
                                {gt("Helping out")}
                              </span>
                            </div>
                            <p className="truncate text-xs text-muted-foreground">{bot.summary}</p>
                          </div>
                        </Link>
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() =>
                            void navigate({
                              to: "/bots",
                              search: { environmentId, keepBotId: bot.id },
                            })
                          }
                        >
                          {gt("Keep as permanent…")}
                        </Button>
                      </div>
                    ))}
                  </div>
                </section>
              ) : null}

              {groups.length > 0 ? (
                <section className="flex flex-col gap-3">
                  <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                    {gt("Active Groups · {count}", { count: groups.length })}
                  </h2>
                  <div className="flex flex-col gap-2">
                    {groups.map((group) => {
                      const leadLabel =
                        group.lead.kind === "silan"
                          ? gt("Silan")
                          : (botsById.get(group.lead.botId)?.name ?? gt("Bot"));
                      return (
                        <Link
                          key={group.id}
                          to="/groups/$groupId"
                          params={{ groupId: group.id }}
                          search={{ environmentId }}
                          className="flex items-center gap-3 rounded-xl border border-border bg-card p-3.5 transition-colors hover:bg-secondary/40"
                        >
                          <SilanGroupAvatar
                            lead={group.lead}
                            members={group.members}
                            botsById={botsById}
                            size={38}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span
                                data-silan-display=""
                                className="truncate text-sm font-medium text-foreground"
                              >
                                {group.title}
                              </span>
                              <span data-silan-mono="" className="text-xs text-muted-foreground">
                                {gt("{lead} leads · {count} members", {
                                  lead: leadLabel,
                                  count:
                                    group.members.length + (group.lead.kind === "silan" ? 1 : 0),
                                })}
                              </span>
                            </div>
                            {group.goal ? (
                              <p className="mt-0.5 truncate text-xs text-muted-foreground">
                                {group.goal}
                              </p>
                            ) : null}
                          </div>
                        </Link>
                      );
                    })}
                  </div>
                </section>
              ) : null}
            </>
          )}
        </div>
      </ScrollArea>

      {search.flow === "create" ? (
        <CreateBotDialog
          key={customizingProposal?.id ?? "new-bot"}
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen) clearFlowSearch();
          }}
          environmentId={environmentId}
          categories={categories}
          providerEntries={providerEntries}
          proposalBot={customizingProposal}
        />
      ) : null}

      {search.flow === "draft" ? (
        <AskSilanDraftDialog
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen) clearFlowSearch();
          }}
          environmentId={environmentId}
        />
      ) : null}

      {search.flow === "group" ? (
        <CreateGroupDialog
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen) clearFlowSearch();
          }}
          environmentId={environmentId}
          bots={bots.filter((bot) => bot.lifecycle === "active")}
          {...(search.withBotId === undefined ? {} : { initialMemberBotId: search.withBotId })}
        />
      ) : null}

      {keepingBot ? (
        <KeepTemporaryBotDialog
          key={keepingBot.id}
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen) clearFlowSearch();
          }}
          environmentId={environmentId}
          bot={keepingBot}
          categories={categories}
        />
      ) : null}
    </SidebarInset>
  );
}
