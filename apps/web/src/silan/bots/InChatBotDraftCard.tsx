import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  SilanBotCategoryId,
  silanBotRunnerEqual,
  type SilanBotProjectRole,
  type SilanBotProposalDraft,
  type SilanBotRosterEntry,
  type SilanBotRunner,
  type SilanBotSpaceMembershipPatch,
  type SilanBotTenancy,
} from "@t3tools/contracts/silan/bots";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import { Link } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { useGT, useLocale } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  RefreshCwIcon,
  SlidersHorizontalIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Textarea } from "../../components/ui/textarea";
import { cn, randomUUID } from "../../lib/utils";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { providersIgnoringCheckedAtAtom, serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SilanSpaceSeal } from "../spaces/SilanSpaceSeal";
import { useSilanSpaces } from "../spaces/silanSpacesQuery";
import {
  BUILTIN_BOT_AVATAR_PRESETS,
  normalizeBotAvatarSeed,
  shuffleBotPortraitSeed,
} from "./botAssets";
import { extractBotCommandErrorMessage, silanBots, useSilanBotWorkspace } from "./botOperations";
import { validateCreateBotDraft } from "./botState.logic";
import {
  findBotTemplateById,
  localizeBotTemplate,
  pickNextUnusedSpaceId,
  resolveAvailableSpacesForRow,
} from "./botTemplates.logic";
import { CodingProviderSetupCard } from "../../components/silan/CodingProviderSetupCard";
import {
  BotRunnerBadge,
  BotRunnerSelect,
  SilanBotAvatar,
  buildRunnerOptions,
} from "./SilanBotAvatar";

const UNCATEGORIZED_SENTINEL = "__uncategorized__";

interface DraftSpaceRow {
  readonly rowKey: string;
  readonly spaceId: SilanSpaceId;
  readonly role: SilanBotProjectRole;
}

/**
 * In-chat editable Bot draft card (prototype section 2).
 * Lets the user adjust avatar, name, specialty, joined spaces, and optional
 * advanced settings directly inside the conversation and enable in one click.
 */
export function InChatBotDraftCard({
  environmentId,
  bot,
  draft,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot?: SilanBotRosterEntry | null;
  readonly draft?: SilanBotProposalDraft | null;
}) {
  const gt = useGT();
  const locale = useLocale();
  const isChinese = locale.toLowerCase().startsWith("zh");

  const spacesQuery = useSilanSpaces(environmentId);
  const spaces = spacesQuery.spaces;
  const botWorkspace = useSilanBotWorkspace(environmentId);
  const categories = botWorkspace.roster?.categories ?? [];
  const serverProviders = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const savedSilanModelName = serverConfig?.settings.silanModel?.model?.trim() || undefined;
  const silanModelConfig = {
    ready: Boolean(savedSilanModelName),
    modelLabel: savedSilanModelName,
    providerLabel: gt("Silan model (no CLI needed)"),
  };
  const providerEntries = deriveProviderInstanceEntries(serverProviders ?? []);
  const readyRunnerOptions = buildRunnerOptions(providerEntries, silanModelConfig);

  const mutateBot = useAtomCommand(silanBots.mutateBot, { reportFailure: false });

  const resolvedBotId = bot?.id ?? draft?.botId ?? null;
  const resolvedRevision = bot?.revision ?? draft?.revision ?? null;
  const initialName = bot?.name ?? draft?.name ?? "";
  const initialAvatarSeed = bot?.avatar.seed ?? draft?.avatar.seed ?? "eng";
  const initialSummary = bot?.summary ?? draft?.summary ?? "";
  const initialInstructions = bot?.instructions ?? draft?.instructions ?? "";
  const initialTenancy: SilanBotTenancy = bot?.tenancy ?? draft?.tenancy ?? "permanent";
  const initialSpaceId = bot?.spaceId ?? draft?.spaceId ?? null;
  const initialTemplateId = bot?.templateId ?? draft?.templateId ?? null;
  const initialDefaultRunner = bot?.defaultRunner ?? draft?.defaultRunner ?? null;
  const lifecycle = bot?.lifecycle ?? "proposed";

  const initialRunner: SilanBotRunner | null =
    initialDefaultRunner &&
    readyRunnerOptions.some((opt) => silanBotRunnerEqual(opt.runner, initialDefaultRunner))
      ? initialDefaultRunner
      : (readyRunnerOptions[0]?.runner ?? null);

  const [avatarSeed, setAvatarSeed] = useState<string>(initialAvatarSeed);
  const [name, setName] = useState<string>(initialName);
  const [summary, setSummary] = useState<string>(initialSummary);
  const [instructions, setInstructions] = useState<string>(initialInstructions);
  const [runner, setRunner] = useState<SilanBotRunner | null>(initialRunner);
  const [tenancy, setTenancy] = useState<SilanBotTenancy>(initialTenancy);
  const [categorySelection, setCategorySelection] = useState<string>(
    bot?.categoryId ?? UNCATEGORIZED_SENTINEL,
  );
  const [advancedOpen, setAdvancedOpen] = useState<boolean>(false);
  const [spaceRowsState, setSpaceRowsState] = useState<ReadonlyArray<DraftSpaceRow> | null>(null);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<boolean>(false);
  const [enabledLocally, setEnabledLocally] = useState<boolean>(false);

  const effectiveRunner: SilanBotRunner | null =
    runner === null && readyRunnerOptions[0] ? readyRunnerOptions[0].runner : runner;

  const suggestedRows: ReadonlyArray<DraftSpaceRow> = (() => {
    const suggested =
      bot?.proposal?.suggestedSpaceMemberships ?? draft?.suggestedSpaceMemberships ?? [];
    if (suggested.length > 0) {
      return suggested.map((item) => ({
        rowKey: `suggested:${item.spaceId}`,
        spaceId: item.spaceId,
        role: item.role,
      }));
    }
    if (initialSpaceId) {
      return [{ rowKey: `bound:${initialSpaceId}`, spaceId: initialSpaceId, role: "member" }];
    }
    return [];
  })();

  const allSpaceRows = spaceRowsState ?? suggestedRows;
  const visibleSpaceRows = tenancy === "temporary" ? allSpaceRows.slice(0, 1) : allSpaceRows;
  const isSpaceLocked = initialTenancy === "temporary" && Boolean(initialSpaceId);

  if (
    dismissed ||
    resolvedBotId === null ||
    resolvedRevision === null ||
    lifecycle === "archived"
  ) {
    return null;
  }

  if (lifecycle === "active" || enabledLocally) {
    const enabledName = bot?.name ?? (name.trim() || initialName);
    const enabledSummary = bot?.summary ?? (summary.trim() || initialSummary);
    const enabledSeed = bot?.avatar.seed ?? normalizeBotAvatarSeed(avatarSeed);
    return (
      <div
        data-testid={`in-chat-bot-draft-enabled-${resolvedBotId}`}
        data-silan-inline-draft-card=""
        className="flex flex-row items-center justify-between gap-3 py-3"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <SilanBotAvatar seed={enabledSeed} size={32} alt={enabledName} />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
              <span className="truncate">{enabledName}</span>
              <span data-silan-tpl-badge="accent">{gt("Enabled")}</span>
            </div>
            <p className="truncate text-xs text-muted-foreground">{enabledSummary}</p>
          </div>
        </div>
        <Link
          to="/bots/$botId"
          params={{ botId: resolvedBotId }}
          search={{ environmentId }}
          className="inline-flex h-7 shrink-0 items-center rounded-lg bg-(--silan-paper) px-2.5 text-xs font-medium text-primary ring-1 ring-inset ring-border transition-colors hover:bg-silan-row"
        >
          {gt("Open Bot")}
        </Link>
      </div>
    );
  }

  const nextUnusedSpaceId = pickNextUnusedSpaceId(
    spaces,
    visibleSpaceRows.map((row) => row.spaceId),
  );
  const canAddSpace =
    !isSpaceLocked &&
    nextUnusedSpaceId !== null &&
    !(tenancy === "temporary" && visibleSpaceRows.length >= 1);

  const handleAddSpace = () => {
    if (!canAddSpace || !nextUnusedSpaceId) return;
    setSpaceRowsState([
      ...visibleSpaceRows,
      { rowKey: randomUUID(), spaceId: nextUnusedSpaceId, role: "reviewer" },
    ]);
  };

  const handleEnable = async () => {
    if (submitting) return;
    if (readyRunnerOptions.length === 0 || !effectiveRunner) {
      setErrorMessage(gt("Install and sign in to a coding provider first."));
      return;
    }
    const validation = validateCreateBotDraft({
      name,
      summary,
      runner: effectiveRunner,
    });
    if (validation === "missingName") {
      setErrorMessage(gt("Enter a name for this Bot."));
      return;
    }
    if (validation === "missingSummary") {
      setErrorMessage(gt("Enter a specialty for this Bot."));
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);

    const dedupedBySpace = new Map<SilanSpaceId, SilanBotSpaceMembershipPatch>();
    for (const row of visibleSpaceRows) {
      dedupedBySpace.set(row.spaceId, {
        spaceId: row.spaceId,
        role: row.role,
        access: row.role === "reviewer" ? "readOnly" : "workspaceWrite",
      });
    }
    const spaceMembershipPatches = [...dedupedBySpace.values()];
    const boundSpaceId: SilanSpaceId | null =
      tenancy === "temporary" ? (spaceMembershipPatches[0]?.spaceId ?? null) : null;
    const resolvedCategoryId: SilanBotCategoryId | null =
      tenancy === "temporary" || categorySelection === UNCATEGORIZED_SENTINEL
        ? null
        : SilanBotCategoryId.make(categorySelection);

    const normalizedSeed = normalizeBotAvatarSeed(avatarSeed);
    const acceptRes = await mutateBot({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "acceptProposal",
          botId: resolvedBotId,
          expectedRevision: resolvedRevision,
          name: name.trim(),
          avatar: { seed: normalizedSeed },
          summary: summary.trim(),
          ...(instructions.trim().length > 0 ? { instructions: instructions.trim() } : {}),
          defaultRunner: effectiveRunner,
          tenancy,
          spaceId: boundSpaceId,
          categoryId: resolvedCategoryId,
          spaceMemberships: spaceMembershipPatches,
        },
      },
    });

    setSubmitting(false);
    const acceptErr = extractBotCommandErrorMessage(acceptRes, gt);
    if (acceptErr !== null) {
      setErrorMessage(acceptErr);
      return;
    }
    if (AsyncResult.isSuccess(acceptRes)) {
      setEnabledLocally(true);
    }
  };

  const handleDismiss = async () => {
    if (submitting) return;
    setSubmitting(true);
    setErrorMessage(null);
    const res = await mutateBot({
      environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "rejectProposal",
          botId: resolvedBotId,
          expectedRevision: resolvedRevision,
        },
      },
    });
    setSubmitting(false);
    const err = extractBotCommandErrorMessage(res, gt);
    if (err !== null) {
      setErrorMessage(err);
      return;
    }
    setDismissed(true);
  };

  const presetOptions = BUILTIN_BOT_AVATAR_PRESETS;
  const hasCustomInitialSeed =
    initialAvatarSeed.trim().length > 0 &&
    !presetOptions.some((preset) => preset.id === initialAvatarSeed);
  const templateOrigin = initialTemplateId ? findBotTemplateById(initialTemplateId) : null;
  const templateOriginLabel = templateOrigin
    ? localizeBotTemplate(templateOrigin, isChinese, gt).name
    : null;

  return (
    <section
      data-testid={`in-chat-bot-draft-${resolvedBotId}`}
      data-silan-inline-draft-card=""
      aria-label={name || initialName}
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-(--silan-bot-pro-div) pb-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <SilanBotAvatar seed={avatarSeed} size={40} alt={name || initialName} />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="truncate text-sm leading-5 font-medium text-foreground">
                {name.trim() || initialName}
              </span>
              <span data-silan-tpl-badge="accent">{gt("Draft")}</span>
              {templateOriginLabel ? (
                <span data-silan-tpl-badge="">
                  {gt("Template: {name}", { name: templateOriginLabel })}
                </span>
              ) : null}
            </div>
            <div className="text-xs leading-4.5 text-muted-foreground">
              {tenancy === "temporary"
                ? gt("Temporary", { $context: "silan bot tenancy" })
                : gt("Permanent bot", { $context: "silan bot tenancy" })}
            </div>
          </div>
        </div>
        {effectiveRunner ? (
          <BotRunnerBadge
            runner={effectiveRunner}
            entries={providerEntries}
            {...(savedSilanModelName ? { silanModelLabel: savedSilanModelName } : {})}
          />
        ) : null}
      </div>

      {/* Inline official woodblock avatar picker */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="me-1 text-xs text-muted-foreground">{gt("Avatar")}</span>
        {hasCustomInitialSeed ? (
          <button
            type="button"
            onClick={() => setAvatarSeed(initialAvatarSeed)}
            aria-label={initialName}
            aria-pressed={avatarSeed === initialAvatarSeed}
            className={cn(
              "cursor-pointer rounded-full p-0.5 outline-none transition-opacity focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
              avatarSeed === initialAvatarSeed
                ? "ring-2 ring-primary"
                : "opacity-75 hover:opacity-100",
            )}
          >
            <SilanBotAvatar seed={initialAvatarSeed} size={26} />
          </button>
        ) : null}
        {presetOptions.map((preset) => {
          const selected = avatarSeed === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              onClick={() => setAvatarSeed(preset.id)}
              aria-label={isChinese ? preset.labelZh : preset.labelEn}
              aria-pressed={selected}
              className={cn(
                "cursor-pointer rounded-full p-0.5 outline-none transition-opacity focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                selected ? "ring-2 ring-primary" : "opacity-75 hover:opacity-100",
              )}
            >
              <SilanBotAvatar seed={preset.id} size={26} />
            </button>
          );
        })}
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={() => setAvatarSeed((prev) => shuffleBotPortraitSeed(prev))}
        >
          <RefreshCwIcon className="size-3" aria-hidden="true" />
          <span>{gt("Shuffle")}</span>
        </Button>
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          <span>{gt("Name")}</span>
          <Input
            size="sm"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={80}
          />
        </label>

        <div className="flex flex-col gap-1 text-xs text-muted-foreground">
          <div className="flex items-center justify-between gap-2">
            <span>{gt("Spaces")}</span>
            {canAddSpace ? (
              <button
                type="button"
                onClick={handleAddSpace}
                className="cursor-pointer text-xs font-medium text-primary hover:underline"
              >
                {gt("+ Join space")}
              </button>
            ) : null}
          </div>
          {visibleSpaceRows.length === 0 ? (
            <div className="flex min-h-8 items-center rounded-lg border border-dashed border-border px-2.5 text-xs text-muted-foreground">
              {gt("None")}
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              {visibleSpaceRows.map((row) => {
                const rowSpaceOptions = resolveAvailableSpacesForRow(
                  spaces,
                  visibleSpaceRows,
                  row.rowKey,
                );
                const selectedSpace = spaces.find((s) => s.id === row.spaceId);
                const spaceTitle = selectedSpace?.title ?? row.spaceId;
                return (
                  <div key={row.rowKey} className="flex items-center gap-1.5">
                    <div className="min-w-0 flex-1">
                      <Select
                        value={row.spaceId}
                        disabled={isSpaceLocked}
                        onValueChange={(nextId) => {
                          if (!nextId) return;
                          setSpaceRowsState(
                            visibleSpaceRows.map((item) =>
                              item.rowKey === row.rowKey
                                ? { ...item, spaceId: nextId as SilanSpaceId }
                                : item,
                            ),
                          );
                        }}
                      >
                        <SelectTrigger size="sm" aria-label={gt("Space")}>
                          <SelectValue>
                            <span className="inline-flex items-center gap-1.5 truncate">
                              <SilanSpaceSeal
                                space={{ id: row.spaceId, title: spaceTitle }}
                                size="2xs"
                              />
                              <span className="truncate">{spaceTitle}</span>
                            </span>
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          {rowSpaceOptions.map((space) => (
                            <SelectItem key={space.id} value={space.id}>
                              <span className="inline-flex items-center gap-1.5">
                                <SilanSpaceSeal space={space} size="2xs" />
                                <span className="truncate">{space.title}</span>
                              </span>
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                    </div>
                    <div className="w-28 shrink-0">
                      <Select
                        value={row.role}
                        onValueChange={(nextRole) => {
                          if (
                            nextRole === "lead" ||
                            nextRole === "member" ||
                            nextRole === "reviewer"
                          ) {
                            setSpaceRowsState(
                              visibleSpaceRows.map((item) =>
                                item.rowKey === row.rowKey ? { ...item, role: nextRole } : item,
                              ),
                            );
                          }
                        }}
                      >
                        <SelectTrigger size="sm" aria-label={gt("Role")}>
                          <SelectValue>
                            {row.role === "lead"
                              ? gt("Lead")
                              : row.role === "reviewer"
                                ? gt("Read-only")
                                : gt("Read & write")}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          <SelectItem value="reviewer">{gt("Read-only")}</SelectItem>
                          <SelectItem value="member">{gt("Read & write")}</SelectItem>
                          <SelectItem value="lead">{gt("Lead")}</SelectItem>
                        </SelectPopup>
                      </Select>
                    </div>
                    {!isSpaceLocked ? (
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost-muted"
                        aria-label={gt("Remove space")}
                        onClick={() =>
                          setSpaceRowsState(
                            visibleSpaceRows.filter((item) => item.rowKey !== row.rowKey),
                          )
                        }
                      >
                        <XIcon className="size-3.5" aria-hidden="true" />
                      </Button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        <span>{gt("Specialty")}</span>
        <Input
          size="sm"
          value={summary}
          onChange={(event) => setSummary(event.target.value)}
          maxLength={240}
        />
      </label>

      {readyRunnerOptions.length === 0 ? (
        <CodingProviderSetupCard
          environmentId={environmentId}
          variant="modal"
          botName={name.trim() || initialName}
          onReady={() => setErrorMessage(null)}
        />
      ) : null}

      <button
        type="button"
        data-silan-tier-trigger=""
        aria-expanded={advancedOpen}
        onClick={() => setAdvancedOpen((prev) => !prev)}
      >
        <span className="inline-flex items-center gap-1.5">
          <SlidersHorizontalIcon className="size-3.5" aria-hidden="true" />
          <span>{gt("Executor, tenancy & instructions")}</span>
        </span>
        {advancedOpen ? (
          <ChevronDownIcon className="size-3.5" aria-hidden="true" />
        ) : (
          <ChevronRightIcon className="size-3.5" aria-hidden="true" />
        )}
      </button>

      {advancedOpen ? (
        <div data-silan-tier-box="">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div className="flex flex-col gap-1 text-xs text-muted-foreground">
              <span>{gt("Executor")}</span>
              <BotRunnerSelect
                value={effectiveRunner}
                entries={providerEntries}
                silanModel={silanModelConfig}
                ariaLabel={gt("Executor")}
                onChange={setRunner}
                wrapperClassName="w-full"
              />
            </div>

            <div className="flex flex-col gap-1 text-xs text-muted-foreground">
              <span>{tenancy === "temporary" ? gt("Tenancy") : gt("Tenancy & category")}</span>
              <div className="flex gap-1.5">
                <div className="min-w-0 flex-1">
                  <Select
                    value={tenancy}
                    onValueChange={(next) => {
                      if (next === "permanent" || next === "temporary") {
                        setTenancy(next);
                      }
                    }}
                  >
                    <SelectTrigger size="sm" aria-label={gt("Tenancy")}>
                      <SelectValue>
                        {tenancy === "permanent"
                          ? gt("Permanent bot", { $context: "silan bot tenancy" })
                          : gt("Temporary", { $context: "silan bot tenancy" })}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value="permanent">
                        {gt("Permanent bot", { $context: "silan bot tenancy" })}
                      </SelectItem>
                      <SelectItem value="temporary">
                        {gt("Temporary", { $context: "silan bot tenancy" })}
                      </SelectItem>
                    </SelectPopup>
                  </Select>
                </div>
                {tenancy === "permanent" ? (
                  <div className="min-w-0 flex-1">
                    <Select
                      value={categorySelection}
                      onValueChange={(next) => {
                        if (next) setCategorySelection(next);
                      }}
                    >
                      <SelectTrigger size="sm" aria-label={gt("Category")}>
                        <SelectValue>
                          {categorySelection === UNCATEGORIZED_SENTINEL
                            ? gt("Uncategorized")
                            : (categories.find((c) => c.id === categorySelection)?.name ??
                              gt("Uncategorized"))}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        <SelectItem value={UNCATEGORIZED_SENTINEL}>
                          {gt("Uncategorized")}
                        </SelectItem>
                        {categories.map((cat) => (
                          <SelectItem key={cat.id} value={cat.id}>
                            {cat.name}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  </div>
                ) : null}
              </div>
            </div>
          </div>

          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            <span>{gt("Working instructions")}</span>
            <Textarea
              rows={2}
              value={instructions}
              onChange={(event) => setInstructions(event.target.value)}
            />
          </label>
        </div>
      ) : null}

      {errorMessage ? (
        <p role="alert" className="text-xs text-destructive">
          {errorMessage}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-end gap-2 pt-0.5">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={submitting}
          onClick={() => void handleDismiss()}
        >
          {gt("Dismiss", { $context: "silan bot proposal dismiss" })}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="default"
          disabled={submitting}
          onClick={() => void handleEnable()}
        >
          <CheckIcon className="size-3.5" aria-hidden="true" />
          <span>{submitting ? gt("Enabling…") : gt("Enable this Bot")}</span>
        </Button>
      </div>
    </section>
  );
}
