import { useAtomValue } from "@effect/atom-react";
import { makeSilanPendingMessage } from "@t3tools/client-runtime/operations/silan";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { hasSilanErrorTag } from "@t3tools/client-runtime/state/silan";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import {
  SilanBotCategoryId,
  type SilanBotAccessLevel,
  type SilanBotCategory,
  type SilanBotGroupId,
  type SilanBotId,
  type SilanBotMembershipPatch,
  type SilanBotProjectRole,
  type SilanBotRosterEntry,
  type SilanBotRunner,
  type SilanBotSpaceMembershipPatch,
  type SilanBotTemplate,
  type SilanBotTenancy,
} from "@t3tools/contracts/silan/bots";
import type {
  SilanConversation,
  SilanConversationId,
  SilanMessageId,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import { SilanCommandId, type SilanRunSummary } from "@t3tools/contracts/silan/protocol";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT, useLocale } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  BotIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  PlusIcon,
  RefreshCwIcon,
  SlidersHorizontalIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  type ArchivedCompanionRow,
  selectArchivedCompanions,
  summarizeQuietArchivedCompanions,
} from "../../components/settings/archivedItems.logic";
import { showSilanUndoToast } from "../../components/silan/silanUndoToast";
import { Button } from "../../components/ui/button";
import { stackedThreadToast, toastManager } from "../../components/ui/toast";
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
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { useEnvironmentQuery } from "../../state/query";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { silanEnvironmentSearch, silanHomeSearch } from "../shell/silanSearch";
import { silanEnvironmentSelectionAtom } from "../shell/silanShellState";
import { SilanCreateSpaceDialog, useSilanSpacesState } from "../spaces";
import { SilanSpaceSeal } from "../spaces/SilanSpaceSeal";
import { getSilanSpaceMonogram, useSilanSpaces } from "../spaces/silanSpacesQuery";
import {
  BUILTIN_BOT_AVATAR_PRESETS,
  getSilanEmptyPlateSvg,
  normalizeBotAvatarSeed,
  shuffleBotPortraitSeed,
} from "./botAssets";
import { extractBotCommandErrorMessage, silanBots, useSilanBotWorkspace } from "./botOperations";
import {
  SILAN_BOT_DRAFT_RUN_REQUEST,
  SILAN_BOT_DRAFT_TIMEOUT_MS,
  applyPrimaryBotSpaceSelection,
  deriveBotAvatarRingState,
  evaluateBotDraftRunOutcome,
  resolveBotJoinedSpaces,
  shouldGoBackOnBotsFlowCancel,
  shouldOpenCreateBotDialog,
  switchCreateBotTabDrafts,
  validateCreateBotDraft,
  type BotsCreateTab,
  type BotsIndexSearch,
  type CreateBotTabDraftMap,
} from "./botState.logic";
import {
  FALLBACK_SILAN_BOT_TEMPLATES,
  filterBotTemplatesByCategory,
  findBotTemplateById,
  formatBotTemplateCategoryLabel,
  localizeBotTemplate,
  pickNextUnusedSpaceId,
  pickPreferredRunnerForTemplate,
  resolveAvailableSpacesForRow,
  type SilanBotTemplateFilterCategory,
} from "./botTemplates.logic";
import { CodingProviderSetupCard } from "../../components/silan/CodingProviderSetupCard";
import { InChatBotDraftCard } from "./InChatBotDraftCard";
import {
  BotRunnerBadge,
  BotRunnerSelect,
  SilanBotAvatar,
  SilanGroupAvatar,
  buildRunnerOptions,
} from "./SilanBotAvatar";
import { CreateGroupDialog } from "./SilanGroupPage";

const NEW_CATEGORY_SENTINEL = "__new_category__";
const UNCATEGORIZED_SENTINEL = "__uncategorized__";
const NO_SPACE_SENTINEL = "__no_space__";
const NEW_SPACE_SENTINEL = "__new_space__";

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

function resolveProposalSuggestedSpaces(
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

function BotProposalCard({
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

interface DraftSpaceMembershipRow {
  readonly rowKey: string;
  readonly spaceId: SilanSpaceId;
  readonly role: SilanBotProjectRole;
}

const TEMPLATE_CATEGORIES: ReadonlyArray<SilanBotTemplateFilterCategory> = [
  "all",
  "engineeringAndProduct",
  "contentAndDesign",
  "dailyCollaboration",
];

function buildInitialSpaceRows(input: {
  readonly proposalBot: SilanBotRosterEntry | null | undefined;
  readonly spaces: ReadonlyArray<SilanSpaceEntry>;
  readonly initialSpaceId: SilanSpaceId | null | undefined;
  readonly defaultRole: SilanBotProjectRole;
}): ReadonlyArray<DraftSpaceMembershipRow> {
  if (input.proposalBot) {
    const resolved = resolveProposalSuggestedSpaces(input.proposalBot, input.spaces);
    if (resolved.length > 0) {
      return resolved.map((item) => ({
        rowKey: `suggested:${item.spaceId}`,
        spaceId: item.spaceId,
        role: item.role,
      }));
    }
    if (input.proposalBot.spaceId) {
      return [
        {
          rowKey: `bound:${input.proposalBot.spaceId}`,
          spaceId: input.proposalBot.spaceId,
          role: "member",
        },
      ];
    }
    return [];
  }
  if (input.initialSpaceId) {
    const matched = input.spaces.find((s) => s.id === input.initialSpaceId);
    if (matched) {
      return [
        {
          rowKey: `initial:${matched.id}`,
          spaceId: matched.id,
          role: input.defaultRole,
        },
      ];
    }
  }
  return [];
}

const emptyDraftRunsAtom = Atom.make<ReadonlyMap<SilanMessageId, SilanRunSummary>>(new Map());
const emptyDraftStreamErrorAtom = Atom.make<string | null>(null);

function CreateSpaceDialogForBot({
  environmentId,
  onOpenChange,
  onCreated,
}: {
  readonly environmentId: EnvironmentId;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreated: (created: { readonly spaceId: SilanSpaceId; readonly title: string }) => void;
}) {
  const { createSpace, mountableProjects, mountSharingMap } = useSilanSpacesState(environmentId);
  return (
    <SilanCreateSpaceDialog
      open
      onOpenChange={onOpenChange}
      mountableProjects={mountableProjects}
      mountSharingMap={mountSharingMap}
      onSubmit={async (values) => {
        const result = await createSpace({
          title: values.title,
          goal: values.goal,
          mountProjectIds: values.mountProjectIds,
          localMounts: values.localMounts,
        });
        if (!result.ok) return result;
        onCreated({
          spaceId: result.spaceId,
          title: values.title.trim() || result.spaceId,
        });
        return { ok: true };
      }}
    />
  );
}

export function CreateBotDialog({
  open,
  onOpenChange,
  environmentId,
  categories,
  providerEntries,
  proposalBot,
  initialTab,
  initialTemplateId,
  initialSpaceId,
  autoJoinGroupId,
  activeConversation,
  onCreated,
  onNavigateAway,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly categories: ReadonlyArray<SilanBotCategory>;
  readonly providerEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly proposalBot?: SilanBotRosterEntry | null;
  readonly initialTab?: BotsCreateTab;
  readonly initialTemplateId?: string | null;
  readonly initialSpaceId?: SilanSpaceId | null;
  readonly autoJoinGroupId?: SilanBotGroupId | null;
  readonly activeConversation?: SilanConversation | null;
  readonly onCreated?: (botId: SilanBotId) => void;
  readonly onNavigateAway?: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const isChinese = locale.toLowerCase().startsWith("zh");
  const navigate = useNavigate();
  const spacesQuery = useSilanSpaces(environmentId);
  const spaces = spacesQuery.spaces;
  const botWorkspace = useSilanBotWorkspace(environmentId);
  const templatesQuery = useEnvironmentQuery(
    silanBots.templatesQueryAtom({ environmentId, input: environmentId }),
  );
  const templates: ReadonlyArray<SilanBotTemplate> =
    templatesQuery.data?.templates && templatesQuery.data.templates.length > 0
      ? templatesQuery.data.templates
      : FALLBACK_SILAN_BOT_TEMPLATES;

  const createBotFromTemplate = useAtomCommand(silanBots.createBotFromTemplate, {
    reportFailure: false,
  });
  const mutateBot = useAtomCommand(silanBots.mutateBot, { reportFailure: false });
  const mutateCategory = useAtomCommand(silanBots.mutateBotCategory, { reportFailure: false });
  const mutateBotGroup = useAtomCommand(silanBots.mutateBotGroup, { reportFailure: false });
  const createSilanConversation = useAtomCommand(silan.createConversation, {
    reportFailure: false,
  });
  const appendUserMessage = useAtomCommand(silan.appendUserMessage, {
    reportFailure: false,
  });

  const readyRunnerOptions = buildRunnerOptions(providerEntries);
  const resolvedDefaultTemplate: SilanBotTemplate =
    findBotTemplateById(initialTemplateId, templates) ?? templates[0]!;
  const initialMode: BotsCreateTab = proposalBot
    ? "blank"
    : initialTemplateId
      ? "template"
      : (initialTab ?? "template");

  const [mode, setMode] = useState<BotsCreateTab>(initialMode);
  const [tabDrafts, setTabDrafts] = useState<CreateBotTabDraftMap>({});
  const [templateCategory, setTemplateCategory] = useState<SilanBotTemplateFilterCategory>("all");
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>(resolvedDefaultTemplate.id);
  const [tier2Open, setTier2Open] = useState<boolean>(Boolean(proposalBot));
  const [tier3Open, setTier3Open] = useState<boolean>(false);

  const selectedTemplateRaw = findBotTemplateById(selectedTemplateId, templates) ?? templates[0]!;
  const selectedTemplate = localizeBotTemplate(selectedTemplateRaw, isChinese, gt);

  const preferredTemplateRunner = (() => {
    const picked = pickPreferredRunnerForTemplate(resolvedDefaultTemplate, readyRunnerOptions);
    return picked
      ? { instanceId: picked.instanceId, model: picked.model }
      : pickDefaultRunner(providerEntries);
  })();

  const initialRunner = proposalBot
    ? readyRunnerOptions.some(
        (opt) =>
          opt.instanceId === proposalBot.defaultRunner.instanceId &&
          opt.model === proposalBot.defaultRunner.model,
      )
      ? proposalBot.defaultRunner
      : pickDefaultRunner(providerEntries)
    : initialMode === "template"
      ? preferredTemplateRunner
      : pickDefaultRunner(providerEntries);

  const [avatarSeed, setAvatarSeed] = useState<string>(
    proposalBot?.avatar.seed ??
      (initialMode === "template" ? resolvedDefaultTemplate.avatarPresetId : "eng"),
  );
  const [name, setName] = useState<string>(
    proposalBot?.name ??
      (initialMode === "template"
        ? isChinese
          ? resolvedDefaultTemplate.name.zh
          : resolvedDefaultTemplate.name.en
        : ""),
  );
  const [summary, setSummary] = useState<string>(
    proposalBot?.summary ??
      (initialMode === "template"
        ? isChinese
          ? resolvedDefaultTemplate.summary.zh
          : resolvedDefaultTemplate.summary.en
        : ""),
  );
  const [instructions, setInstructions] = useState<string>(
    proposalBot?.instructions ??
      (initialMode === "template"
        ? isChinese
          ? resolvedDefaultTemplate.instructions.zh
          : resolvedDefaultTemplate.instructions.en
        : ""),
  );
  const [runner, setRunner] = useState<SilanBotRunner | null>(initialRunner);
  const effectiveRunner: SilanBotRunner | null =
    runner === null && readyRunnerOptions[0]
      ? { instanceId: readyRunnerOptions[0].instanceId, model: readyRunnerOptions[0].model }
      : runner;
  const [tenancy, setTenancy] = useState<SilanBotTenancy>(
    proposalBot?.tenancy ??
      (initialMode === "template" ? resolvedDefaultTemplate.defaultTenancy : "permanent"),
  );
  const [categorySelection, setCategorySelection] = useState<string>(
    proposalBot?.categoryId ?? UNCATEGORIZED_SENTINEL,
  );
  const [newCategoryName, setNewCategoryName] = useState<string>("");
  const [spaceRowsState, setSpaceRowsState] =
    useState<ReadonlyArray<DraftSpaceMembershipRow> | null>(null);
  const [createSpaceOpen, setCreateSpaceOpen] = useState<boolean>(false);
  const [createdSpaceTitles, setCreatedSpaceTitles] = useState<Readonly<Record<string, string>>>(
    {},
  );
  const [silanDraftNeed, setSilanDraftNeed] = useState<string>("");
  const [pendingDraftConversationId, setPendingDraftConversationId] =
    useState<SilanConversationId | null>(null);
  const [draftTimedOutConversationId, setDraftTimedOutConversationId] =
    useState<SilanConversationId | null>(null);
  const [seenDraftProposal, setSeenDraftProposal] = useState<{
    readonly conversationId: SilanConversationId;
    readonly botId: SilanBotId;
  } | null>(null);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [drafting, setDrafting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const matchedDraftBot = pendingDraftConversationId
    ? ((botWorkspace.roster?.bots ?? []).find(
        (bot) => bot.proposal?.sourceConversationId === pendingDraftConversationId,
      ) ?? null)
    : null;
  const generatedProposalBot =
    matchedDraftBot && matchedDraftBot.lifecycle === "proposed" ? matchedDraftBot : null;

  if (pendingDraftConversationId !== null && generatedProposalBot !== null) {
    if (
      seenDraftProposal?.conversationId !== pendingDraftConversationId ||
      seenDraftProposal.botId !== generatedProposalBot.id
    ) {
      setSeenDraftProposal({
        conversationId: pendingDraftConversationId,
        botId: generatedProposalBot.id,
      });
    }
  } else if (
    pendingDraftConversationId !== null &&
    generatedProposalBot === null &&
    (seenDraftProposal?.conversationId === pendingDraftConversationId || matchedDraftBot !== null)
  ) {
    setPendingDraftConversationId(null);
    setDraftTimedOutConversationId(null);
    setSeenDraftProposal(null);
  }

  const draftRuns = useAtomValue(
    pendingDraftConversationId !== null
      ? silan.runs(environmentId)(pendingDraftConversationId)
      : emptyDraftRunsAtom,
  );
  const draftRunStreamError = useAtomValue(
    pendingDraftConversationId !== null
      ? silan.runStreamError(environmentId)(pendingDraftConversationId)
      : emptyDraftStreamErrorAtom,
  );
  const draftRunOutcome =
    pendingDraftConversationId !== null
      ? evaluateBotDraftRunOutcome(draftRuns)
      : ({ status: "pending" } as const);
  const draftFailed = draftRunOutcome.status === "failed" || Boolean(draftRunStreamError);
  const draftCompletedWithoutProposal =
    pendingDraftConversationId !== null &&
    generatedProposalBot === null &&
    draftRunOutcome.status === "completed" &&
    !draftRunStreamError;
  const draftTimedOut =
    pendingDraftConversationId !== null &&
    draftTimedOutConversationId === pendingDraftConversationId;
  const waitingForDraft =
    pendingDraftConversationId !== null &&
    generatedProposalBot === null &&
    !draftFailed &&
    !draftCompletedWithoutProposal &&
    !draftTimedOut;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bounds the waiting state for Silan's draft run with a timeout so the dialog never stays permanently disabled
  useEffect(() => {
    if (!waitingForDraft || pendingDraftConversationId === null) return;
    const targetConversationId = pendingDraftConversationId;
    const timer = setTimeout(() => {
      setDraftTimedOutConversationId(targetConversationId);
    }, SILAN_BOT_DRAFT_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [pendingDraftConversationId, waitingForDraft]);

  const draftOutcomeError = draftFailed
    ? draftRunOutcome.status === "failed" && draftRunOutcome.failure === "interrupted"
      ? gt("Silan stopped before finishing this reply.")
      : draftRunOutcome.status === "failed" && draftRunOutcome.failure === "modelTimeout"
        ? gt("Silan's model timed out before replying. Check your model settings or try again.")
        : gt("Could not start a draft request with Silan.")
    : draftTimedOut
      ? gt("Silan's model timed out before replying. Check your model settings or try again.")
      : null;
  const displayedErrorMessage = errorMessage ?? draftOutcomeError;

  const defaultSpaceRows = buildInitialSpaceRows({
    proposalBot,
    spaces,
    initialSpaceId,
    defaultRole: mode === "template" ? selectedTemplateRaw.defaultRole : "member",
  });

  const allSpaceRows = spaceRowsState ?? defaultSpaceRows;
  const visibleSpaceRows = tenancy === "temporary" ? allSpaceRows.slice(0, 1) : allSpaceRows;
  const isProposalSpaceLocked =
    proposalBot !== undefined &&
    proposalBot !== null &&
    proposalBot.tenancy === "temporary" &&
    proposalBot.spaceId !== undefined &&
    proposalBot.spaceId !== null;

  const applyTemplateToForm = (template: SilanBotTemplate) => {
    const localized = localizeBotTemplate(template, isChinese, gt);
    const preferred = pickPreferredRunnerForTemplate(template, readyRunnerOptions);
    setSelectedTemplateId(template.id);
    setAvatarSeed(template.avatarPresetId);
    setName(localized.name);
    setSummary(localized.summary);
    setInstructions(localized.instructions);
    setTenancy(template.defaultTenancy);
    if (preferred) {
      setRunner({ instanceId: preferred.instanceId, model: preferred.model });
    }
    setErrorMessage(null);
    if (spaceRowsState === null && initialSpaceId) {
      setSpaceRowsState(null);
    }
  };

  const handleModeChange = (nextMode: BotsCreateTab) => {
    if (nextMode === mode) return;
    const { nextSavedDrafts, restoredDraft } = switchCreateBotTabDrafts({
      currentMode: mode,
      nextMode,
      currentDraft: {
        avatarSeed,
        name,
        summary,
        instructions,
        runner,
        tenancy,
        tier2Open,
        tier3Open,
      },
      savedDrafts: tabDrafts,
    });
    setTabDrafts(nextSavedDrafts);
    setMode(nextMode);
    setErrorMessage(null);
    if (restoredDraft !== null) {
      setAvatarSeed(restoredDraft.avatarSeed);
      setName(restoredDraft.name);
      setSummary(restoredDraft.summary);
      setInstructions(restoredDraft.instructions);
      setRunner(restoredDraft.runner);
      setTenancy(restoredDraft.tenancy);
      setTier2Open(restoredDraft.tier2Open);
      setTier3Open(restoredDraft.tier3Open);
      return;
    }
    if (nextMode === "template") {
      applyTemplateToForm(selectedTemplateRaw);
      setTier2Open(false);
      setTier3Open(false);
    } else if (nextMode === "blank") {
      setAvatarSeed("eng");
      setName("");
      setSummary("");
      setInstructions("");
      setTenancy("permanent");
      setTier2Open(false);
      setTier3Open(false);
    } else if (nextMode === "silan") {
      if (!silanDraftNeed.trim() && (name.trim() || summary.trim())) {
        setSilanDraftNeed([name.trim(), summary.trim()].filter(Boolean).join(": "));
      }
    }
  };

  const nextUnusedSpaceId = pickNextUnusedSpaceId(
    spaces,
    visibleSpaceRows.map((row) => row.spaceId),
  );

  const handleAddSpaceRow = () => {
    if (isProposalSpaceLocked) return;
    if (tenancy === "temporary" && visibleSpaceRows.length >= 1) return;
    if (!nextUnusedSpaceId) return;
    setSpaceRowsState([
      ...visibleSpaceRows,
      {
        rowKey: randomUUID(),
        spaceId: nextUnusedSpaceId,
        role: mode === "template" ? selectedTemplateRaw.defaultRole : "member",
      },
    ]);
  };

  const handleAskSilanDraft = async () => {
    if (drafting || submitting) return;
    if (readyRunnerOptions.length === 0) {
      setErrorMessage(gt("Install and sign in to a coding provider first."));
      return;
    }
    const trimmed = silanDraftNeed.trim();
    if (trimmed.length === 0) {
      setErrorMessage(gt("Describe what you want this Bot to handle."));
      return;
    }

    const spaceHint = initialSpaceId
      ? (spaces.find((s) => s.id === initialSpaceId)?.title ?? null)
      : null;
    const promptText = spaceHint
      ? gt('Please draft a Silan Bot proposal for "{space}": {need}', {
          space: spaceHint,
          need: trimmed,
        })
      : gt("Please draft a Silan Bot proposal for: {need}", { need: trimmed });

    setDrafting(true);
    setErrorMessage(null);
    setPendingDraftConversationId(null);
    setDraftTimedOutConversationId(null);
    setSeenDraftProposal(null);

    if (activeConversation) {
      const pending = makeSilanPendingMessage({
        conversation: activeConversation,
        text: promptText,
        surface: isElectron ? "desktop" : "web",
        commandId: CommandId.make(randomUUID()),
        runRequest: SILAN_BOT_DRAFT_RUN_REQUEST,
      });
      if (!pending || pending._tag !== "Append") {
        setDrafting(false);
        return;
      }
      const res = await appendUserMessage({
        environmentId,
        input: pending.input,
      });
      setDrafting(false);
      if (AsyncResult.isSuccess(res)) {
        onOpenChange(false);
      } else {
        const failure = squashAtomCommandFailure(res);
        setErrorMessage(
          hasSilanErrorTag(failure, "SilanRunRequestError") &&
            typeof failure === "object" &&
            failure !== null &&
            "reason" in failure &&
            failure.reason === "unconfigured"
            ? gt("The selected model is unavailable.")
            : gt("Could not send the draft request to Silan."),
        );
      }
      return;
    }

    const pending = makeSilanPendingMessage({
      conversation: null,
      text: promptText,
      surface: isElectron ? "desktop" : "web",
      commandId: CommandId.make(randomUUID()),
      runRequest: SILAN_BOT_DRAFT_RUN_REQUEST,
    });
    if (!pending || pending._tag !== "Create") {
      setDrafting(false);
      return;
    }
    const result = await createSilanConversation({
      environmentId,
      input: pending.input,
    });
    setDrafting(false);
    if (AsyncResult.isSuccess(result)) {
      setPendingDraftConversationId(result.value.conversation.id);
    } else {
      const failure = squashAtomCommandFailure(result);
      setErrorMessage(
        hasSilanErrorTag(failure, "SilanRunRequestError") &&
          typeof failure === "object" &&
          failure !== null &&
          "reason" in failure &&
          failure.reason === "unconfigured"
          ? gt("The selected model is unavailable.")
          : gt("Could not start a draft request with Silan."),
      );
    }
  };

  const handleSubmit = async () => {
    if (submitting) return;
    if (readyRunnerOptions.length === 0 || !effectiveRunner) {
      setTier3Open(true);
      setErrorMessage(gt("Install and sign in to a coding provider first."));
      return;
    }
    const validation = validateCreateBotDraft({
      name,
      summary,
      instanceId: effectiveRunner.instanceId,
      model: effectiveRunner.model,
    });
    if (validation === "missingName") {
      if (mode === "template") setTier2Open(true);
      setErrorMessage(gt("Enter a name for this Bot."));
      return;
    }
    if (validation === "missingSummary") {
      if (mode === "template") setTier2Open(true);
      setErrorMessage(gt("Enter a one-line specialty."));
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);

    let resolvedCategoryId: SilanBotCategoryId | null = null;
    if (tenancy === "permanent") {
      if (categorySelection === NEW_CATEGORY_SENTINEL) {
        const trimmedCategory = newCategoryName.trim();
        if (trimmedCategory.length === 0) {
          setSubmitting(false);
          setTier3Open(true);
          setErrorMessage(gt("Enter a category name or choose Uncategorized."));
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
    }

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

    const normalizedSeed = normalizeBotAvatarSeed(avatarSeed);

    const result = proposalBot
      ? await mutateBot({
          environmentId,
          input: {
            commandId: SilanCommandId.make(randomUUID()),
            change: {
              action: "acceptProposal",
              botId: proposalBot.id,
              expectedRevision: proposalBot.revision,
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
        })
      : mode === "template"
        ? await createBotFromTemplate({
            environmentId,
            input: {
              commandId: SilanCommandId.make(randomUUID()),
              templateId: selectedTemplateRaw.id,
              locale: isChinese ? "zh" : "en",
              name: name.trim(),
              avatar: { seed: normalizedSeed },
              summary: summary.trim(),
              ...(instructions.trim().length > 0 ? { instructions: instructions.trim() } : {}),
              defaultRunner: effectiveRunner,
              tenancy,
              spaceId: boundSpaceId,
              categoryId: resolvedCategoryId,
              createSkillNote: true,
              spaceMemberships: spaceMembershipPatches,
            },
          })
        : await mutateBot({
            environmentId,
            input: {
              commandId: SilanCommandId.make(randomUUID()),
              change: {
                action: "create",
                name: name.trim(),
                avatar: { seed: normalizedSeed },
                summary: summary.trim(),
                ...(instructions.trim().length > 0 ? { instructions: instructions.trim() } : {}),
                defaultRunner: effectiveRunner,
                tenancy,
                spaceId: boundSpaceId,
                categoryId: resolvedCategoryId,
                createSkillNote: true,
                spaceMemberships: spaceMembershipPatches,
              },
            },
          });

    const err = extractBotCommandErrorMessage(result, gt);
    if (err !== null) {
      setSubmitting(false);
      setErrorMessage(err);
      return;
    }

    if (AsyncResult.isSuccess(result)) {
      const createdBot = result.value.bot;

      if (autoJoinGroupId) {
        const targetGroup = (botWorkspace.roster?.groups ?? []).find(
          (g) => g.id === autoJoinGroupId,
        );
        if (targetGroup && !targetGroup.members.some((m) => m.botId === createdBot.id)) {
          const groupMemberRole =
            mode === "template" && selectedTemplateRaw.defaultRole === "reviewer"
              ? ("reviewer" as const)
              : ("helper" as const);
          await mutateBotGroup({
            environmentId,
            input: {
              commandId: SilanCommandId.make(randomUUID()),
              change: {
                action: "update",
                groupId: targetGroup.id,
                expectedRevision: targetGroup.revision,
                members: [...targetGroup.members, { botId: createdBot.id, role: groupMemberRole }],
              },
            },
          });
        }
      }

      setSubmitting(false);
      if (onCreated) {
        onCreated(createdBot.id);
        onOpenChange(false);
      } else {
        onOpenChange(false);
        if (!autoJoinGroupId) {
          void navigate({
            to: "/bots/$botId",
            params: { botId: createdBot.id },
            search: { environmentId },
          });
        }
      }
      return;
    }

    setSubmitting(false);
  };

  const canAddAnotherSpace =
    spaces.length > 0 &&
    !isProposalSpaceLocked &&
    nextUnusedSpaceId !== null &&
    !(tenancy === "temporary" && visibleSpaceRows.length >= 1);

  const visibleTemplates = filterBotTemplatesByCategory(templateCategory, templates);
  const templateAvatarSeed = mode === "template" ? selectedTemplateRaw.avatarPresetId : null;
  const extraAvatarSeed =
    templateAvatarSeed && !BUILTIN_BOT_AVATAR_PRESETS.some((p) => p.id === templateAvatarSeed)
      ? templateAvatarSeed
      : proposalBot && !BUILTIN_BOT_AVATAR_PRESETS.some((p) => p.id === proposalBot.avatar.seed)
        ? proposalBot.avatar.seed
        : null;

  const renderAvatarPickerRow = () => (
    <div className="flex flex-wrap items-center gap-2">
      <SilanBotAvatar seed={avatarSeed} state="idle" size={34} alt={name || gt("Bot")} />
      <div className="flex flex-wrap items-center gap-1.5">
        {extraAvatarSeed ? (
          <button
            type="button"
            onClick={() => setAvatarSeed(extraAvatarSeed)}
            aria-label={
              mode === "template" ? selectedTemplate.name : (proposalBot?.name ?? gt("Bot"))
            }
            aria-pressed={avatarSeed === extraAvatarSeed}
            className={cn(
              "cursor-pointer rounded-full p-0.5 outline-none transition-opacity focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
              avatarSeed === extraAvatarSeed
                ? "ring-2 ring-primary"
                : "opacity-80 hover:opacity-100",
            )}
          >
            <SilanBotAvatar seed={extraAvatarSeed} size={28} />
          </button>
        ) : null}
        {BUILTIN_BOT_AVATAR_PRESETS.map((preset) => {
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
                selected ? "ring-2 ring-primary" : "opacity-80 hover:opacity-100",
              )}
            >
              <SilanBotAvatar seed={preset.id} size={28} />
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
    </div>
  );

  const resolveSpaceTitle = (spaceId: SilanSpaceId): string =>
    spaces.find((s) => s.id === spaceId)?.title ?? createdSpaceTitles[spaceId] ?? spaceId;

  const handlePrimarySpaceSelect = (nextValue: string) => {
    if (nextValue === NEW_SPACE_SENTINEL) {
      setCreateSpaceOpen(true);
      return;
    }
    const nextSpaceId = nextValue === NO_SPACE_SENTINEL ? null : (nextValue as SilanSpaceId);
    setSpaceRowsState(
      applyPrimaryBotSpaceSelection({
        rows: visibleSpaceRows,
        nextSpaceId,
        defaultRole: mode === "template" ? selectedTemplateRaw.defaultRole : "member",
        makeRowKey: randomUUID,
      }),
    );
  };

  const handleSpaceCreated = (created: {
    readonly spaceId: SilanSpaceId;
    readonly title: string;
  }) => {
    setCreatedSpaceTitles((prev) => ({ ...prev, [created.spaceId]: created.title }));
    spacesQuery.refresh();
    setSpaceRowsState(
      applyPrimaryBotSpaceSelection({
        rows: visibleSpaceRows,
        nextSpaceId: created.spaceId,
        defaultRole: mode === "template" ? selectedTemplateRaw.defaultRole : "member",
        makeRowKey: randomUUID,
      }),
    );
  };

  const renderSpacesSection = () => (
    <div className="flex flex-col gap-1.5" data-testid="create-bot-spaces-section">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">{gt("Spaces & permissions")}</span>
        <div className="flex items-center gap-1">
          {!isProposalSpaceLocked ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => setCreateSpaceOpen(true)}
            >
              {gt("+ New space")}
            </Button>
          ) : null}
          {canAddAnotherSpace ? (
            <Button type="button" size="xs" variant="ghost" onClick={handleAddSpaceRow}>
              {gt("+ Join space")}
            </Button>
          ) : null}
        </div>
      </div>

      {visibleSpaceRows.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
          {spaces.length === 0 ? gt("No spaces yet") : gt("None")}
        </div>
      ) : (
        <div data-silan-bot-mist="" className="flex flex-col gap-1.5 rounded-xl p-2">
          {visibleSpaceRows.map((row, rowIndex) => {
            const availableForRow = resolveAvailableSpacesForRow(
              spaces,
              visibleSpaceRows,
              row.rowKey,
            );
            const selectedSpace = spaces.find((s) => s.id === row.spaceId);
            const isPureResearch = selectedSpace ? selectedSpace.mounts.length === 0 : false;
            const spaceTitle = resolveSpaceTitle(row.spaceId);

            return (
              <div
                key={row.rowKey}
                className={cn(
                  "flex flex-wrap items-center gap-2 py-1",
                  rowIndex > 0 && "border-t border-border pt-2",
                )}
              >
                <SilanSpaceSeal space={{ id: row.spaceId, title: spaceTitle }} size="sm" />

                <div className="min-w-36 flex-1">
                  <Select
                    value={row.spaceId}
                    disabled={isProposalSpaceLocked}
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
                          <span className="truncate">{spaceTitle}</span>
                          {isPureResearch ? (
                            <span className="text-2xs text-muted-foreground">
                              {gt("· 0 mounts")}
                            </span>
                          ) : null}
                        </span>
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {availableForRow.map((space) => (
                        <SelectItem key={space.id} value={space.id}>
                          <span className="inline-flex items-center gap-2">
                            <SilanSpaceSeal space={space} size="xs" />
                            <span className="truncate">{space.title}</span>
                            {space.mounts.length === 0 ? (
                              <span className="text-2xs text-muted-foreground">
                                {gt("0 mounts · Research")}
                              </span>
                            ) : null}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>

                <div className="w-44 shrink-0">
                  <Select
                    value={row.role}
                    onValueChange={(nextRole) => {
                      if (nextRole === "lead" || nextRole === "member" || nextRole === "reviewer") {
                        setSpaceRowsState(
                          visibleSpaceRows.map((item) =>
                            item.rowKey === row.rowKey ? { ...item, role: nextRole } : item,
                          ),
                        );
                      }
                    }}
                  >
                    <SelectTrigger size="sm" aria-label={gt("Role")}>
                      <SelectValue>{formatBotRoleLabel(row.role, gt, isPureResearch)}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value="lead">{gt("Lead")}</SelectItem>
                      <SelectItem value="member">
                        {isPureResearch
                          ? gt("Member (notes & topics)")
                          : gt("Member (can edit files)")}
                      </SelectItem>
                      <SelectItem value="reviewer">
                        {gt("Reviewer (strictly read-only)")}
                      </SelectItem>
                    </SelectPopup>
                  </Select>
                </div>
                {row.role === "reviewer" ? (
                  <span className="text-xs text-muted-foreground">
                    {gt("Read-only", { $context: "silan bot space chip role" })}
                  </span>
                ) : null}

                {!isProposalSpaceLocked ? (
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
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
  );

  const temporaryLabel = gt("Temporary", { $context: "silan bot tenancy" });
  const renderTier3Fields = (includeExecutor: boolean) => (
    <div data-silan-tier-box="">
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        {includeExecutor ? (
          <div className="flex flex-col gap-1 text-xs text-muted-foreground">
            <span>{gt("Executor")}</span>
            {readyRunnerOptions.length > 0 ? (
              <BotRunnerSelect
                value={effectiveRunner}
                entries={providerEntries}
                ariaLabel={gt("Executor")}
                onChange={setRunner}
                wrapperClassName="w-full"
              />
            ) : (
              <div className="rounded-lg border border-dashed border-border px-2.5 py-1.5 text-xs text-muted-foreground">
                {gt("Waiting for coding provider")}
              </div>
            )}
          </div>
        ) : null}

        <div
          className={cn(
            "flex flex-col gap-1 text-xs text-muted-foreground",
            !includeExecutor && "sm:col-span-2",
          )}
        >
          <span>{tenancy === "temporary" ? gt("Tenancy") : gt("Tenancy & category")}</span>
          <div className="flex gap-2">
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
                    {tenancy === "permanent" ? gt("Permanent Bot") : temporaryLabel}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="permanent">{gt("Permanent Bot")}</SelectItem>
                  <SelectItem value="temporary">{temporaryLabel}</SelectItem>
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
              </div>
            ) : null}
          </div>

          {tenancy === "permanent" && categorySelection === NEW_CATEGORY_SENTINEL ? (
            <div className="mt-1">
              <Input
                size="sm"
                aria-label={gt("Category name")}
                value={newCategoryName}
                onChange={(event) => setNewCategoryName(event.target.value)}
                maxLength={64}
              />
            </div>
          ) : null}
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
  );

  const showTemplateGrid = mode === "template" && !proposalBot && !tier2Open && !tier3Open;
  const tier3SummaryLabel =
    tenancy === "temporary" ? temporaryLabel : gt("Permanent · Default executor");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup data-silan-dialog-popup="" className="max-w-185">
        <DialogHeader>
          <div className="flex flex-wrap items-center gap-3 pe-8">
            <DialogTitle>
              <span data-silan-display="">
                {proposalBot ? gt("Customize Bot draft") : gt("New Bot")}
              </span>
            </DialogTitle>
            {!proposalBot ? (
              <div role="tablist" aria-label={gt("Creation mode")} data-silan-create-mode-tabs="">
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === "template"}
                  data-silan-create-mode-tab=""
                  data-active={mode === "template" ? "true" : "false"}
                  onClick={() => handleModeChange("template")}
                >
                  {gt("From template")}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === "blank"}
                  data-silan-create-mode-tab=""
                  data-active={mode === "blank" ? "true" : "false"}
                  onClick={() => handleModeChange("blank")}
                >
                  {gt("Blank")}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === "silan"}
                  data-silan-create-mode-tab=""
                  data-active={mode === "silan" ? "true" : "false"}
                  onClick={() => handleModeChange("silan")}
                >
                  <BotIcon className="size-3.5" aria-hidden="true" />
                  <span>{gt("Ask Silan")}</span>
                </button>
              </div>
            ) : null}
          </div>
        </DialogHeader>

        <DialogPanel>
          <div className="flex flex-col gap-3.5">
            {mode === "template" && !proposalBot ? (
              <>
                {showTemplateGrid ? (
                  <>
                    <div
                      className="flex flex-wrap items-center gap-1.5"
                      role="tablist"
                      aria-label={gt("Template category")}
                    >
                      {TEMPLATE_CATEGORIES.map((cat) => (
                        <button
                          key={cat}
                          type="button"
                          role="tab"
                          aria-selected={templateCategory === cat}
                          data-silan-tpl-cat-pill=""
                          data-active={templateCategory === cat ? "true" : "false"}
                          onClick={() => setTemplateCategory(cat)}
                        >
                          {formatBotTemplateCategoryLabel(cat, templates.length, gt)}
                        </button>
                      ))}
                    </div>

                    <div
                      data-testid="bot-template-grid"
                      className="grid grid-cols-1 gap-2 sm:grid-cols-2"
                    >
                      {visibleTemplates.map((tpl) => {
                        const localized = localizeBotTemplate(tpl, isChinese, gt);
                        const isSelected = tpl.id === selectedTemplateRaw.id;
                        return (
                          <button
                            key={tpl.id}
                            type="button"
                            data-testid={`bot-template-card-${tpl.id}`}
                            data-silan-tpl-card=""
                            data-selected={isSelected ? "true" : "false"}
                            aria-pressed={isSelected}
                            onClick={() => applyTemplateToForm(tpl)}
                          >
                            <SilanBotAvatar
                              seed={tpl.avatarPresetId}
                              size={34}
                              alt={localized.name}
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 text-sm leading-5 font-medium text-foreground">
                                <span className="truncate">{localized.name}</span>
                                <span data-silan-tpl-badge="">{localized.accessLabel}</span>
                              </div>
                              <div className="truncate text-xs leading-4.5 text-muted-foreground">
                                {localized.summary}
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </>
                ) : null}

                <div data-silan-sel-bar="">
                  <div className="flex flex-wrap items-center justify-between gap-2.5 sm:flex-nowrap">
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      <SilanBotAvatar
                        seed={avatarSeed}
                        size={38}
                        alt={name || selectedTemplate.name}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm leading-5 font-medium text-foreground">
                          {name.trim() || selectedTemplate.name}
                        </div>
                        <div className="truncate text-xs leading-4.5 text-muted-foreground">
                          {summary.trim() || selectedTemplate.summary}
                        </div>
                      </div>
                    </div>

                    {!showTemplateGrid ? (
                      <button
                        type="button"
                        onClick={() => {
                          setTier2Open(false);
                          setTier3Open(false);
                        }}
                        className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-xs font-medium text-primary hover:underline"
                      >
                        <ArrowLeftIcon className="size-3.5" aria-hidden="true" />
                        <span>{gt("All {count} templates", { count: templates.length })}</span>
                      </button>
                    ) : effectiveRunner ? (
                      <BotRunnerBadge
                        runner={effectiveRunner}
                        entries={providerEntries}
                        className="shrink-0"
                      />
                    ) : null}
                  </div>

                  {readyRunnerOptions.length === 0 ? (
                    <CodingProviderSetupCard
                      environmentId={environmentId}
                      variant="modal"
                      botName={name.trim() || selectedTemplate.name}
                      onReady={() => setErrorMessage(null)}
                    />
                  ) : null}

                  {!tier2Open ? (
                    <div
                      data-testid="create-bot-quick-row"
                      className="grid grid-cols-1 gap-2.5 sm:grid-cols-2"
                    >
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
                        <span>{gt("Space")}</span>
                        <Select
                          value={visibleSpaceRows[0]?.spaceId ?? NO_SPACE_SENTINEL}
                          onValueChange={(next) => {
                            if (next) handlePrimarySpaceSelect(next);
                          }}
                        >
                          <SelectTrigger size="sm" aria-label={gt("Space")}>
                            <SelectValue>
                              {visibleSpaceRows[0] ? (
                                <span className="inline-flex items-center gap-1.5 truncate">
                                  <SilanSpaceSeal
                                    space={{
                                      id: visibleSpaceRows[0].spaceId,
                                      title: resolveSpaceTitle(visibleSpaceRows[0].spaceId),
                                    }}
                                    size="xs"
                                  />
                                  <span className="truncate">
                                    {resolveSpaceTitle(visibleSpaceRows[0].spaceId)}
                                  </span>
                                  {visibleSpaceRows.length > 1 ? (
                                    <span className="text-2xs text-muted-foreground">
                                      +{visibleSpaceRows.length - 1}
                                    </span>
                                  ) : null}
                                </span>
                              ) : (
                                gt("None")
                              )}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectPopup>
                            <SelectItem value={NO_SPACE_SENTINEL}>{gt("None")}</SelectItem>
                            {spaces.map((space) => (
                              <SelectItem key={space.id} value={space.id}>
                                <span className="inline-flex items-center gap-2">
                                  <SilanSpaceSeal space={space} size="xs" />
                                  <span className="truncate">{space.title}</span>
                                </span>
                              </SelectItem>
                            ))}
                            <SelectItem value={NEW_SPACE_SENTINEL}>{gt("+ New space…")}</SelectItem>
                          </SelectPopup>
                        </Select>
                      </div>
                    </div>
                  ) : null}

                  {/* Tier 2: Name, avatar & spaces */}
                  <button
                    type="button"
                    data-silan-tier-trigger=""
                    aria-expanded={tier2Open}
                    onClick={() => setTier2Open((prev) => !prev)}
                  >
                    <span className="font-medium text-foreground">
                      {gt("Adjust name, avatar & spaces")}
                    </span>
                    {tier2Open ? (
                      <ChevronDownIcon className="size-3.5" aria-hidden="true" />
                    ) : (
                      <ChevronRightIcon className="size-3.5" aria-hidden="true" />
                    )}
                  </button>

                  {tier2Open ? (
                    <div data-silan-tier-box="">
                      {renderAvatarPickerRow()}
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
                        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                          <span>{gt("Specialty")}</span>
                          <Input
                            size="sm"
                            value={summary}
                            onChange={(event) => setSummary(event.target.value)}
                            maxLength={240}
                          />
                        </label>
                      </div>
                      {renderSpacesSection()}
                    </div>
                  ) : null}

                  {/* Tier 3: Executor, tenancy & instructions */}
                  <button
                    type="button"
                    data-silan-tier-trigger=""
                    aria-expanded={tier3Open}
                    onClick={() => setTier3Open((prev) => !prev)}
                  >
                    <span className="inline-flex min-w-0 items-center gap-1.5">
                      <SlidersHorizontalIcon className="size-3.5 shrink-0" aria-hidden="true" />
                      <span className="font-medium text-foreground">
                        {gt("Executor, tenancy & instructions")}
                      </span>
                      {!tier3Open ? (
                        <span
                          data-silan-mono=""
                          className="hidden truncate text-xs text-muted-foreground sm:inline"
                        >
                          {tier3SummaryLabel}
                        </span>
                      ) : null}
                    </span>
                    {tier3Open ? (
                      <ChevronDownIcon className="size-3.5 shrink-0" aria-hidden="true" />
                    ) : (
                      <ChevronRightIcon className="size-3.5 shrink-0" aria-hidden="true" />
                    )}
                  </button>

                  {tier3Open ? renderTier3Fields(true) : null}
                </div>
              </>
            ) : mode === "silan" && !proposalBot ? (
              <div data-silan-sel-bar="">
                {generatedProposalBot ? (
                  <InChatBotDraftCard environmentId={environmentId} bot={generatedProposalBot} />
                ) : (
                  <>
                    <label className="flex flex-col gap-1.5 text-xs text-muted-foreground">
                      <span>{gt("What should this Bot handle?")}</span>
                      <Textarea
                        rows={3}
                        value={silanDraftNeed}
                        onChange={(event) => setSilanDraftNeed(event.target.value)}
                      />
                    </label>

                    {readyRunnerOptions.length === 0 ? (
                      <CodingProviderSetupCard
                        environmentId={environmentId}
                        variant="modal"
                        onReady={() => setErrorMessage(null)}
                      />
                    ) : null}

                    {pendingDraftConversationId ? (
                      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                        {waitingForDraft ? (
                          <span role="status">{gt("Drafting with Silan…")}</span>
                        ) : draftCompletedWithoutProposal ? (
                          <span role="status">
                            {gt("Silan replied without creating a Bot draft.")}
                          </span>
                        ) : (
                          <span />
                        )}
                        <Link
                          to="/"
                          search={silanHomeSearch({
                            explicitEnvironmentId: environmentId,
                            conversationId: pendingDraftConversationId,
                          })}
                          onClick={() => {
                            onNavigateAway?.();
                            onOpenChange(false);
                          }}
                          className="inline-flex items-center gap-0.5 font-medium text-primary hover:underline"
                        >
                          <span>{gt("View in chat")}</span>
                          <ArrowUpRightIcon className="size-3" aria-hidden="true" />
                        </Link>
                      </div>
                    ) : null}
                  </>
                )}
              </div>
            ) : (
              /* Blank creation & Proposal customization */
              <div data-silan-sel-bar="">
                {renderAvatarPickerRow()}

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
                    <span>{gt("Executor")}</span>
                    {readyRunnerOptions.length > 0 ? (
                      <BotRunnerSelect
                        value={effectiveRunner}
                        entries={providerEntries}
                        ariaLabel={gt("Executor")}
                        onChange={setRunner}
                        wrapperClassName="w-full"
                      />
                    ) : (
                      <div className="flex min-h-8 items-center rounded-lg border border-dashed border-border px-2.5 text-xs text-muted-foreground">
                        {gt("Waiting for coding provider")}
                      </div>
                    )}
                  </div>
                </div>

                {readyRunnerOptions.length === 0 ? (
                  <CodingProviderSetupCard
                    environmentId={environmentId}
                    variant="modal"
                    botName={name.trim() || undefined}
                    onReady={() => setErrorMessage(null)}
                  />
                ) : null}

                <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                  <span>{gt("Specialty")}</span>
                  <Input
                    size="sm"
                    value={summary}
                    onChange={(event) => setSummary(event.target.value)}
                    maxLength={240}
                  />
                </label>

                <button
                  type="button"
                  data-silan-tier-trigger=""
                  aria-expanded={tier2Open}
                  onClick={() => setTier2Open((prev) => !prev)}
                >
                  <span className="font-medium text-foreground">{gt("Spaces & permissions")}</span>
                  {tier2Open ? (
                    <ChevronDownIcon className="size-3.5" aria-hidden="true" />
                  ) : (
                    <ChevronRightIcon className="size-3.5" aria-hidden="true" />
                  )}
                </button>
                {tier2Open ? <div data-silan-tier-box="">{renderSpacesSection()}</div> : null}

                <button
                  type="button"
                  data-silan-tier-trigger=""
                  aria-expanded={tier3Open}
                  onClick={() => setTier3Open((prev) => !prev)}
                >
                  <span className="inline-flex items-center gap-1.5">
                    <SlidersHorizontalIcon className="size-3.5" aria-hidden="true" />
                    <span className="font-medium text-foreground">
                      {gt("Tenancy, category & instructions")}
                    </span>
                  </span>
                  {tier3Open ? (
                    <ChevronDownIcon className="size-3.5" aria-hidden="true" />
                  ) : (
                    <ChevronRightIcon className="size-3.5" aria-hidden="true" />
                  )}
                </button>
                {tier3Open ? renderTier3Fields(false) : null}
              </div>
            )}

            {displayedErrorMessage ? (
              <p role="alert" className="text-xs text-destructive">
                {displayedErrorMessage}
              </p>
            ) : null}
          </div>
        </DialogPanel>

        <DialogFooter>
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">
              {mode === "template" && !proposalBot
                ? gt("Template: {name}", { name: selectedTemplate.name })
                : autoJoinGroupId
                  ? gt("Joins this Group once enabled")
                  : null}
            </span>
            <div className="ms-auto flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                disabled={submitting || drafting}
                onClick={() => onOpenChange(false)}
              >
                {gt("Cancel")}
              </Button>
              {mode === "silan" && !proposalBot ? (
                generatedProposalBot ? null : (
                  <Button
                    type="button"
                    variant="default"
                    disabled={drafting || waitingForDraft}
                    onClick={() => void handleAskSilanDraft()}
                  >
                    <BotIcon className="size-3.5" aria-hidden="true" />
                    <span>
                      {drafting || waitingForDraft ? gt("Drafting…") : gt("Draft with Silan")}
                    </span>
                  </Button>
                )
              ) : (
                <Button
                  type="button"
                  variant="default"
                  disabled={submitting}
                  onClick={() => void handleSubmit()}
                >
                  {mode === "template" && !proposalBot ? (
                    <CheckIcon className="size-3.5" aria-hidden="true" />
                  ) : null}
                  <span>
                    {submitting
                      ? gt("Saving…")
                      : proposalBot
                        ? gt("Enable this Bot")
                        : mode === "template"
                          ? gt("Enable this Bot")
                          : gt("Create Bot")}
                  </span>
                </Button>
              )}
            </div>
          </div>
        </DialogFooter>
      </DialogPopup>
      {createSpaceOpen ? (
        <CreateSpaceDialogForBot
          environmentId={environmentId}
          onOpenChange={setCreateSpaceOpen}
          onCreated={handleSpaceCreated}
        />
      ) : null}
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

const emptyProviders = Atom.make<ReadonlyArray<never>>([]);
const noPermissionAtom = Atom.make(false);

export function SilanBotsLandingPage({ search }: { readonly search: BotsIndexSearch }) {
  const gt = useGT();
  const navigate = useNavigate();
  const router = useRouter();
  const selection = useAtomValue(silanEnvironmentSelectionAtom(search.environmentId));
  const environmentId = selection.status === "select-environment" ? null : selection.environmentId;
  const workspace = useSilanBotWorkspace(environmentId);
  const archivedRosterQuery = useEnvironmentQuery(
    environmentId === null
      ? null
      : silanBots.rosterQueryAtom({
          environmentId,
          input: { environmentId, params: { includeArchived: true } },
        }),
  );
  const canMutateBot = useAtomValue(
    environmentId === null ? noPermissionAtom : silanBots.mutateBot.permissionAtom(environmentId),
  );
  const canMutateGroup = useAtomValue(
    environmentId === null
      ? noPermissionAtom
      : silanBots.mutateBotGroup.permissionAtom(environmentId),
  );
  const mutateBot = useAtomCommand(silanBots.mutateBot, { reportFailure: false });
  const mutateBotGroup = useAtomCommand(silanBots.mutateBotGroup, { reportFailure: false });
  const spacesQuery = useSilanSpaces(environmentId);
  const spaces = spacesQuery.spaces;
  const rawProviders = useAtomValue(
    environmentId === null ? emptyProviders : providersIgnoringCheckedAtAtom(environmentId),
  );
  const providerEntries = deriveProviderInstanceEntries(rawProviders);

  const [mountedWithFlow] = useState<boolean>(() =>
    Boolean(search.flow || search.proposalBotId || search.keepBotId),
  );
  const dismissedByCompletionRef = useRef(false);
  const [archivedExpanded, setArchivedExpanded] = useState(false);
  const pendingRestoreKeysRef = useRef(new Set<string>());
  const [pendingRestoreKeys, setPendingRestoreKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [collapsedRestoreKeys, setCollapsedRestoreKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [retainedArchivedCompanions, setRetainedArchivedCompanions] = useState<
    ReadonlyMap<string, ArchivedCompanionRow>
  >(() => new Map());

  const clearFlowSearch = () => {
    void navigate({
      to: "/bots",
      search: silanEnvironmentSearch(search.environmentId),
      replace: true,
    });
  };

  const handleDismissFlowDialog = () => {
    const completed = dismissedByCompletionRef.current;
    dismissedByCompletionRef.current = false;
    if (completed) return;
    if (
      shouldGoBackOnBotsFlowCancel({
        mountedWithFlow,
        canGoBack: router.history.canGoBack(),
        dismissedByCompletion: false,
      })
    ) {
      router.history.back();
      return;
    }
    clearFlowSearch();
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
                ? gt("Choose a connected computer for Silan.")
                : selection.status === "loading"
                  ? gt("Connecting to Silan…")
                  : gt("No computer connected", { $context: "silan unconnected capsule" })}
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

  const archivedRoster = archivedRosterQuery.data ?? roster;
  const liveArchivedCompanions = selectArchivedCompanions(
    archivedRoster
      ? [
          {
            environmentId,
            environmentLabel: "",
            bots: archivedRoster.bots,
            groups: archivedRoster.groups,
          },
        ]
      : [],
  );
  const displayedArchivedCompanions = (() => {
    const liveKeys = new Set(liveArchivedCompanions.map((row) => row.key));
    const retained = [...retainedArchivedCompanions.values()].filter(
      (row) => !liveKeys.has(row.key),
    );
    return [...liveArchivedCompanions, ...retained].toSorted(
      (left, right) =>
        right.updatedAt.localeCompare(left.updatedAt) || right.id.localeCompare(left.id),
    );
  })();
  const archivedSummary = summarizeQuietArchivedCompanions({
    rows: displayedArchivedCompanions,
    collapsedKeys: collapsedRestoreKeys,
    retainedCount: retainedArchivedCompanions.size,
  });

  const setRestoreCollapsed = (key: string, collapsed: boolean) => {
    setCollapsedRestoreKeys((prev) => {
      const next = new Set(prev);
      if (collapsed) next.add(key);
      else next.delete(key);
      return next;
    });
  };

  const handleRestoreArchivedCompanion = async (row: ArchivedCompanionRow) => {
    const pending = pendingRestoreKeysRef.current;
    if (pending.has(row.key)) return;
    pending.add(row.key);
    setPendingRestoreKeys(new Set(pending));

    if (row.kind === "bot") {
      const result = await mutateBot({
        environmentId: row.environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          change: {
            action: "unarchive",
            botId: row.bot.id,
            expectedRevision: row.bot.revision,
          },
        },
      }).finally(() => {
        pending.delete(row.key);
        setPendingRestoreKeys(new Set(pending));
      });

      const err = extractBotCommandErrorMessage(result, gt);
      if (err !== null || result._tag !== "Success") {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Failed to restore Bot"),
            description: err ?? gt("Operation could not be completed. Please try again."),
          }),
        );
        return;
      }

      const nextRevision = result.value.bot.revision;
      setRetainedArchivedCompanions((prev) => new Map(prev).set(row.key, row));
      setRestoreCollapsed(row.key, true);
      archivedRosterQuery.refresh();
      workspace.refresh();
      appAtomRegistry.refresh(silan.botRosterAtom(row.environmentId));

      showSilanUndoToast({
        message: gt('Restored Bot "{name}"', { name: row.bot.name }),
        undoErrorTitle: gt("Failed to archive Bot again"),
        onUndo: async () => {
          const undoResult = await mutateBot({
            environmentId: row.environmentId,
            input: {
              commandId: SilanCommandId.make(randomUUID()),
              change: {
                action: "archive",
                botId: row.bot.id,
                expectedRevision: nextRevision,
              },
            },
          });
          const undoErr = extractBotCommandErrorMessage(undoResult, gt);
          if (undoErr !== null) {
            throw new Error(undoErr);
          }
          setRestoreCollapsed(row.key, false);
          setRetainedArchivedCompanions((prev) => {
            const next = new Map(prev);
            next.delete(row.key);
            return next;
          });
          archivedRosterQuery.refresh();
          workspace.refresh();
          appAtomRegistry.refresh(silan.botRosterAtom(row.environmentId));
        },
        onCommit: () => {
          setRetainedArchivedCompanions((prev) => {
            const next = new Map(prev);
            next.delete(row.key);
            return next;
          });
          setRestoreCollapsed(row.key, false);
        },
      });
      return;
    }

    const result = await mutateBotGroup({
      environmentId: row.environmentId,
      input: {
        commandId: SilanCommandId.make(randomUUID()),
        change: {
          action: "unarchive",
          groupId: row.group.id,
          expectedRevision: row.group.revision,
        },
      },
    }).finally(() => {
      pending.delete(row.key);
      setPendingRestoreKeys(new Set(pending));
    });

    const err = extractBotCommandErrorMessage(result, gt);
    if (err !== null || result._tag !== "Success") {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Failed to restore Group"),
          description: err ?? gt("Operation could not be completed. Please try again."),
        }),
      );
      return;
    }

    const nextRevision = result.value.group.revision;
    setRetainedArchivedCompanions((prev) => new Map(prev).set(row.key, row));
    setRestoreCollapsed(row.key, true);
    archivedRosterQuery.refresh();
    workspace.refresh();
    appAtomRegistry.refresh(silan.botRosterAtom(row.environmentId));

    showSilanUndoToast({
      message: gt('Restored Group "{title}"', { title: row.group.title }),
      undoErrorTitle: gt("Failed to archive Group again"),
      onUndo: async () => {
        const undoResult = await mutateBotGroup({
          environmentId: row.environmentId,
          input: {
            commandId: SilanCommandId.make(randomUUID()),
            change: {
              action: "archive",
              groupId: row.group.id,
              expectedRevision: nextRevision,
            },
          },
        });
        const undoErr = extractBotCommandErrorMessage(undoResult, gt);
        if (undoErr !== null) {
          throw new Error(undoErr);
        }
        setRestoreCollapsed(row.key, false);
        setRetainedArchivedCompanions((prev) => {
          const next = new Map(prev);
          next.delete(row.key);
          return next;
        });
        archivedRosterQuery.refresh();
        workspace.refresh();
        appAtomRegistry.refresh(silan.botRosterAtom(row.environmentId));
      },
      onCommit: () => {
        setRetainedArchivedCompanions((prev) => {
          const next = new Map(prev);
          next.delete(row.key);
          return next;
        });
        setRestoreCollapsed(row.key, false);
      },
    });
  };

  const temporaryBotLabel = gt("Temporary", { $context: "silan bot tenancy" });
  const archivedTriggerLabel =
    archivedSummary.visibleBotCount > 0 && archivedSummary.visibleGroupCount > 0
      ? gt(
          "Archived · {bots, plural, one {# Bot} other {# Bots}}, {groups, plural, one {# Group} other {# Groups}}",
          { bots: archivedSummary.visibleBotCount, groups: archivedSummary.visibleGroupCount },
        )
      : archivedSummary.visibleBotCount > 0
        ? gt("Archived · {count, plural, one {# Bot} other {# Bots}}", {
            count: archivedSummary.visibleBotCount,
          })
        : archivedSummary.visibleGroupCount > 0
          ? gt("Archived · {count, plural, one {# Group} other {# Groups}}", {
              count: archivedSummary.visibleGroupCount,
            })
          : gt("Archived");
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
                variant="outline"
                onClick={() =>
                  void navigate({
                    to: "/bots",
                    search: { environmentId, flow: "group" },
                  })
                }
              >
                <UsersIcon className="size-3.5" aria-hidden="true" />
                {gt("New group")}
              </Button>
              <Button
                size="xs"
                variant="default"
                onClick={() =>
                  void navigate({
                    to: "/bots",
                    search: { environmentId, flow: "create" },
                  })
                }
              >
                <PlusIcon className="size-3.5" aria-hidden="true" />
                {gt("Create a Bot")}
              </Button>
            </div>
          ) : null}
        </div>
      </WorkspacePageHeader>

      <ScrollArea className="min-h-0 flex-1">
        <div className="relative mx-auto flex max-w-195 flex-col gap-7 px-6 py-8">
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
                  {gt("No Bots yet")}
                </h2>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                <Button
                  variant="default"
                  onClick={() =>
                    void navigate({
                      to: "/bots",
                      search: { environmentId, flow: "create" },
                    })
                  }
                >
                  <PlusIcon className="size-4" aria-hidden="true" />
                  {gt("Create a Bot")}
                </Button>
                <Button
                  variant="outline"
                  onClick={() =>
                    void navigate({
                      to: "/bots",
                      search: { environmentId, flow: "draft" },
                    })
                  }
                >
                  <BotIcon className="size-4" aria-hidden="true" />
                  {gt("Draft a Bot")}
                </Button>
              </div>
            </div>
          ) : (
            <>
              {proposedBots.length > 0 ? (
                <section className="flex flex-col gap-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-xs font-medium text-muted-foreground">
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
                        spaces={spaces}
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
                  <h2 className="text-xs font-medium text-muted-foreground">
                    {gt("Permanent Bots · {count}", { count: permanentBots.length })}
                  </h2>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {permanentBots.map((bot) => {
                      const catName = categories.find((c) => c.id === bot.categoryId)?.name;
                      const joined = resolveBotJoinedSpaces(bot, spaces);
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
                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-foreground/80">
                              <span>{formatBotActivityShort(bot, gt)}</span>
                              {joined.length > 0 ? (
                                <>
                                  <span className="text-muted-foreground">·</span>
                                  <span className="text-muted-foreground">
                                    {gt("{count} spaces", { count: joined.length })}
                                  </span>
                                </>
                              ) : null}
                            </div>
                          </div>
                        </Link>
                      );
                    })}
                  </div>
                </section>
              ) : null}

              {temporaryBots.length > 0 ? (
                <section className="flex flex-col gap-3">
                  <h2 className="text-xs font-medium text-muted-foreground">
                    {gt("Temporary · {count}", {
                      count: temporaryBots.length,
                      $context: "silan temporary bots heading",
                    })}
                  </h2>
                  <div className="flex flex-col gap-2">
                    {temporaryBots.map((bot) => {
                      const boundSpaceTitle = bot.spaceId
                        ? (spacesQuery.spacesById.get(bot.spaceId)?.title ?? null)
                        : null;
                      return (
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
                                  {boundSpaceTitle
                                    ? `${temporaryBotLabel} · ${boundSpaceTitle}`
                                    : temporaryBotLabel}
                                </span>
                              </div>
                              <p className="truncate text-xs text-muted-foreground">
                                {bot.summary}
                              </p>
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
                            {gt("Keep…", { $context: "silan keep bot button" })}
                          </Button>
                        </div>
                      );
                    })}
                  </div>
                </section>
              ) : null}

              {groups.length > 0 ? (
                <section className="flex flex-col gap-3">
                  <h2 className="text-xs font-medium text-muted-foreground">
                    {gt("Active Groups · {count}", { count: groups.length })}
                  </h2>
                  <div className="flex flex-col gap-2">
                    {groups.map((group) => {
                      const leadLabel =
                        group.lead.kind === "silan"
                          ? gt("Silan")
                          : (botsById.get(group.lead.botId)?.name ?? gt("Bot"));
                      const spaceTitle = group.spaceId
                        ? (spacesQuery.spacesById.get(group.spaceId)?.title ?? null)
                        : null;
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
                              {spaceTitle ? (
                                <span className="rounded bg-secondary px-1.5 py-0.5 text-2xs text-muted-foreground">
                                  {spaceTitle}
                                </span>
                              ) : null}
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

          {!workspace.isPending && archivedSummary.showRow ? (
            <section
              aria-label={gt("Archived Bots & Groups")}
              data-silan-archived-companions=""
              className="flex flex-col gap-1 pt-2"
            >
              <button
                type="button"
                aria-expanded={archivedExpanded}
                onClick={() => setArchivedExpanded((prev) => !prev)}
                className="flex h-8 w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2 text-xs text-muted-foreground transition-colors hover:bg-silan-row hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              >
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <ChevronRightIcon
                    aria-hidden="true"
                    strokeWidth={1.5}
                    className={cn(
                      "size-3.5 shrink-0 transition-transform",
                      archivedExpanded && "rotate-90",
                    )}
                  />
                  <span className="truncate tabular-nums">{archivedTriggerLabel}</span>
                </span>
                <span className="shrink-0 text-muted-foreground">
                  {archivedExpanded
                    ? gt("Collapse", { $context: "silan archived disclosure" })
                    : gt("Expand", { $context: "silan archived disclosure" })}
                </span>
              </button>

              <div
                className="silan-collapse-row"
                data-collapsed={!archivedExpanded ? "true" : undefined}
              >
                <div inert={!archivedExpanded} className="flex flex-col ps-3 pt-0.5">
                  {displayedArchivedCompanions.map((row) => {
                    const isCollapsed = collapsedRestoreKeys.has(row.key);
                    const canMutate = row.kind === "bot" ? canMutateBot : canMutateGroup;
                    const label = row.kind === "bot" ? row.bot.name : row.group.title;
                    return (
                      <div
                        key={row.key}
                        className="silan-collapse-row"
                        data-collapsed={isCollapsed ? "true" : undefined}
                      >
                        <div className="flex h-9 items-center justify-between gap-2 rounded-lg px-2 text-xs text-muted-foreground hover:bg-silan-row">
                          <span className="inline-flex min-w-0 items-center gap-2">
                            {row.kind === "bot" ? (
                              <SilanBotAvatar seed={row.bot.avatar.seed} size={22} alt={label} />
                            ) : (
                              <SilanGroupAvatar
                                lead={row.group.lead}
                                members={row.group.members}
                                botsById={row.botsById}
                                size={22}
                              />
                            )}
                            <span className="truncate text-sm text-muted-foreground">{label}</span>
                          </span>
                          <Button
                            type="button"
                            variant="primary-text"
                            size="sm"
                            disabled={!canMutate || pendingRestoreKeys.has(row.key) || isCollapsed}
                            aria-label={gt("Restore {title}", { title: label })}
                            onClick={() => void handleRestoreArchivedCompanion(row)}
                          >
                            {gt("Restore")}
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </section>
          ) : null}
        </div>
      </ScrollArea>

      {shouldOpenCreateBotDialog(search, customizingProposal) ? (
        <CreateBotDialog
          key={`${customizingProposal?.id ?? "new-bot"}:${search.flow ?? "create"}:${search.tab ?? ""}:${search.templateId ?? ""}:${search.spaceId ?? ""}:${search.groupId ?? ""}`}
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen) handleDismissFlowDialog();
          }}
          onCreated={(createdBotId) => {
            dismissedByCompletionRef.current = true;
            void navigate({
              to: "/bots/$botId",
              params: { botId: createdBotId },
              search: silanEnvironmentSearch(search.environmentId),
              replace: true,
            });
          }}
          onNavigateAway={() => {
            dismissedByCompletionRef.current = true;
          }}
          environmentId={environmentId}
          categories={categories}
          providerEntries={providerEntries}
          proposalBot={customizingProposal}
          initialTab={search.flow === "draft" ? "silan" : (search.tab ?? "template")}
          initialTemplateId={search.templateId ?? null}
          initialSpaceId={(search.spaceId as SilanSpaceId | undefined) ?? null}
          autoJoinGroupId={(search.groupId as SilanBotGroupId | undefined) ?? null}
        />
      ) : null}

      {search.flow === "group" ? (
        <CreateGroupDialog
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen) handleDismissFlowDialog();
          }}
          onCreated={(createdGroupId) => {
            dismissedByCompletionRef.current = true;
            void navigate({
              to: "/groups/$groupId",
              params: { groupId: createdGroupId },
              search: { ...silanEnvironmentSearch(search.environmentId), panel: "manage" },
              replace: true,
            });
          }}
          environmentId={environmentId}
          bots={bots.filter((bot) => bot.lifecycle === "active")}
          rosterPending={workspace.isPending}
          {...(search.withBotId === undefined ? {} : { initialMemberBotId: search.withBotId })}
        />
      ) : null}

      {keepingBot ? (
        <KeepTemporaryBotDialog
          key={keepingBot.id}
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen) handleDismissFlowDialog();
          }}
          environmentId={environmentId}
          bot={keepingBot}
          categories={categories}
        />
      ) : null}
    </SidebarInset>
  );
}
