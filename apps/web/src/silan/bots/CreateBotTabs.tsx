import { type EnvironmentId } from "@t3tools/contracts";
import type {
  SilanBotRosterEntry,
  SilanBotRunner,
  SilanBotTemplate,
} from "@t3tools/contracts/silan/bots";
import type { SilanConversationId, SilanSpaceId } from "@t3tools/contracts/silan/domain";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  SlidersHorizontalIcon,
} from "lucide-react";

import { CodingProviderSetupCard } from "../../components/silan/CodingProviderSetupCard";
import { Input } from "../../components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Textarea } from "../../components/ui/textarea";
import { type ProviderInstanceEntry } from "../../providerInstances";
import { silanHomeSearch } from "../shell/silanSearch";
import { SilanSpaceSeal } from "../spaces/SilanSpaceSeal";
import {
  filterBotTemplatesByCategory,
  formatBotTemplateCategoryLabel,
  localizeBotTemplate,
  type SilanBotTemplateFilterCategory,
} from "./botTemplates.logic";
import {
  NEW_SPACE_SENTINEL,
  NO_SPACE_SENTINEL,
  type DraftSpaceMembershipRow,
} from "./CreateBotFormFields";
import { InChatBotDraftCard } from "./InChatBotDraftCard";
import {
  BotRunnerBadge,
  BotRunnerSelect,
  SilanBotAvatar,
  type SilanModelRunnerOptionConfig,
} from "./SilanBotAvatar";

const TEMPLATE_CATEGORIES: ReadonlyArray<SilanBotTemplateFilterCategory> = [
  "all",
  "engineeringAndProduct",
  "contentAndDesign",
  "dailyCollaboration",
];

export function CreateBotTemplateTab({
  environmentId,
  isChinese,
  templates,
  templateCategory,
  selectedTemplateRaw,
  selectedTemplate,
  showTemplateGrid,
  avatarSeed,
  name,
  summary,
  effectiveRunner,
  hasReadyRunner,
  providerEntries,
  silanModel,
  spaces,
  visibleSpaceRows,
  tier2Open,
  tier3Open,
  tier3SummaryLabel,
  resolveSpaceTitle,
  onSelectTemplateCategory,
  onApplyTemplate,
  onCollapseTiers,
  onChangeName,
  onChangeSummary,
  onPrimarySpaceSelect,
  onToggleTier2,
  onToggleTier3,
  onClearError,
  avatarPickerNode,
  spacesSectionNode,
  tier3FieldsNode,
}: {
  readonly environmentId: EnvironmentId;
  readonly isChinese: boolean;
  readonly templates: ReadonlyArray<SilanBotTemplate>;
  readonly templateCategory: SilanBotTemplateFilterCategory;
  readonly selectedTemplateRaw: SilanBotTemplate;
  readonly selectedTemplate: ReturnType<typeof localizeBotTemplate>;
  readonly showTemplateGrid: boolean;
  readonly avatarSeed: string;
  readonly name: string;
  readonly summary: string;
  readonly effectiveRunner: SilanBotRunner | null;
  readonly hasReadyRunner: boolean;
  readonly providerEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly silanModel?: SilanModelRunnerOptionConfig;
  readonly spaces: ReadonlyArray<SilanSpaceEntry>;
  readonly visibleSpaceRows: ReadonlyArray<DraftSpaceMembershipRow>;
  readonly tier2Open: boolean;
  readonly tier3Open: boolean;
  readonly tier3SummaryLabel: string;
  readonly resolveSpaceTitle: (spaceId: SilanSpaceId) => string;
  readonly onSelectTemplateCategory: (cat: SilanBotTemplateFilterCategory) => void;
  readonly onApplyTemplate: (tpl: SilanBotTemplate) => void;
  readonly onCollapseTiers: () => void;
  readonly onChangeName: (value: string) => void;
  readonly onChangeSummary: (value: string) => void;
  readonly onPrimarySpaceSelect: (value: string) => void;
  readonly onToggleTier2: () => void;
  readonly onToggleTier3: () => void;
  readonly onClearError: () => void;
  readonly avatarPickerNode: React.ReactNode;
  readonly spacesSectionNode: React.ReactNode;
  readonly tier3FieldsNode: React.ReactNode;
}) {
  const gt = useGT();
  const visibleTemplates = filterBotTemplatesByCategory(templateCategory, templates);

  return (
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
                onClick={() => onSelectTemplateCategory(cat)}
              >
                {formatBotTemplateCategoryLabel(cat, templates.length, gt)}
              </button>
            ))}
          </div>

          <div data-testid="bot-template-grid" className="grid grid-cols-1 gap-2 sm:grid-cols-2">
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
                  onClick={() => onApplyTemplate(tpl)}
                >
                  <SilanBotAvatar seed={tpl.avatarPresetId} size={34} alt={localized.name} />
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
            <SilanBotAvatar seed={avatarSeed} size={38} alt={name || selectedTemplate.name} />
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
              onClick={onCollapseTiers}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-xs font-medium text-primary hover:underline"
            >
              <ArrowLeftIcon className="size-3.5" aria-hidden="true" />
              <span>{gt("All {count} templates", { count: templates.length })}</span>
            </button>
          ) : effectiveRunner ? (
            <BotRunnerBadge
              runner={effectiveRunner}
              entries={providerEntries}
              {...(silanModel?.modelLabel ? { silanModelLabel: silanModel.modelLabel } : {})}
              className="shrink-0"
            />
          ) : null}
        </div>

        {!hasReadyRunner ? (
          <CodingProviderSetupCard
            environmentId={environmentId}
            variant="modal"
            botName={name.trim() || selectedTemplate.name}
            onReady={onClearError}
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
                onChange={(event) => onChangeName(event.target.value)}
                maxLength={80}
              />
            </label>
            <div className="flex flex-col gap-1 text-xs text-muted-foreground">
              <span>{gt("Space")}</span>
              <Select
                value={visibleSpaceRows[0]?.spaceId ?? NO_SPACE_SENTINEL}
                onValueChange={(next) => {
                  if (next) onPrimarySpaceSelect(next);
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

        <button
          type="button"
          data-silan-tier-trigger=""
          aria-expanded={tier2Open}
          onClick={onToggleTier2}
        >
          <span className="font-medium text-foreground">{gt("Adjust name, avatar & spaces")}</span>
          {tier2Open ? (
            <ChevronDownIcon className="size-3.5" aria-hidden="true" />
          ) : (
            <ChevronRightIcon className="size-3.5" aria-hidden="true" />
          )}
        </button>

        {tier2Open ? (
          <div data-silan-tier-box="">
            {avatarPickerNode}
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                <span>{gt("Name")}</span>
                <Input
                  size="sm"
                  value={name}
                  onChange={(event) => onChangeName(event.target.value)}
                  maxLength={80}
                />
              </label>
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                <span>{gt("Specialty")}</span>
                <Input
                  size="sm"
                  value={summary}
                  onChange={(event) => onChangeSummary(event.target.value)}
                  maxLength={240}
                />
              </label>
            </div>
            {spacesSectionNode}
          </div>
        ) : null}

        <button
          type="button"
          data-silan-tier-trigger=""
          aria-expanded={tier3Open}
          onClick={onToggleTier3}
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

        {tier3Open ? tier3FieldsNode : null}
      </div>
    </>
  );
}

export function CreateBotSilanDraftTab({
  environmentId,
  generatedProposalBot,
  silanDraftNeed,
  pendingDraftConversationId,
  waitingForDraft,
  draftCompletedWithoutProposal,
  onChangeSilanDraftNeed,
  onNavigateAway,
  onCloseDialog,
}: {
  readonly environmentId: EnvironmentId;
  readonly generatedProposalBot: SilanBotRosterEntry | null;
  readonly silanDraftNeed: string;
  readonly pendingDraftConversationId: SilanConversationId | null;
  readonly waitingForDraft: boolean;
  readonly draftCompletedWithoutProposal: boolean;
  readonly onChangeSilanDraftNeed: (value: string) => void;
  readonly onNavigateAway?: () => void;
  readonly onCloseDialog: () => void;
}) {
  const gt = useGT();
  return (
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
              onChange={(event) => onChangeSilanDraftNeed(event.target.value)}
            />
          </label>

          {pendingDraftConversationId ? (
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              {waitingForDraft ? (
                <span role="status">{gt("Drafting with Silan…")}</span>
              ) : draftCompletedWithoutProposal ? (
                <span role="status">{gt("Silan replied without creating a Bot draft.")}</span>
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
                  onCloseDialog();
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
  );
}

export function CreateBotBlankTab({
  environmentId,
  name,
  summary,
  effectiveRunner,
  hasReadyRunner,
  providerEntries,
  silanModel,
  tier2Open,
  tier3Open,
  onChangeName,
  onChangeSummary,
  onChangeRunner,
  onToggleTier2,
  onToggleTier3,
  onClearError,
  avatarPickerNode,
  spacesSectionNode,
  tier3FieldsNode,
}: {
  readonly environmentId: EnvironmentId;
  readonly name: string;
  readonly summary: string;
  readonly effectiveRunner: SilanBotRunner | null;
  readonly hasReadyRunner: boolean;
  readonly providerEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly silanModel?: SilanModelRunnerOptionConfig;
  readonly tier2Open: boolean;
  readonly tier3Open: boolean;
  readonly onChangeName: (value: string) => void;
  readonly onChangeSummary: (value: string) => void;
  readonly onChangeRunner: (runner: SilanBotRunner | null) => void;
  readonly onToggleTier2: () => void;
  readonly onToggleTier3: () => void;
  readonly onClearError: () => void;
  readonly avatarPickerNode: React.ReactNode;
  readonly spacesSectionNode: React.ReactNode;
  readonly tier3FieldsNode: React.ReactNode;
}) {
  const gt = useGT();
  return (
    <div data-silan-sel-bar="">
      {avatarPickerNode}

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          <span>{gt("Name")}</span>
          <Input
            size="sm"
            value={name}
            onChange={(event) => onChangeName(event.target.value)}
            maxLength={80}
          />
        </label>

        <div className="flex flex-col gap-1 text-xs text-muted-foreground">
          <span>{gt("Executor")}</span>
          {hasReadyRunner ? (
            <BotRunnerSelect
              value={effectiveRunner}
              entries={providerEntries}
              {...(silanModel ? { silanModel } : {})}
              ariaLabel={gt("Executor")}
              onChange={onChangeRunner}
              wrapperClassName="w-full"
            />
          ) : (
            <div className="flex min-h-8 items-center rounded-lg border border-dashed border-border px-2.5 text-xs text-muted-foreground">
              {gt("Waiting for coding provider")}
            </div>
          )}
        </div>
      </div>

      {!hasReadyRunner ? (
        <CodingProviderSetupCard
          environmentId={environmentId}
          variant="modal"
          botName={name.trim() || undefined}
          onReady={onClearError}
        />
      ) : null}

      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        <span>{gt("Specialty")}</span>
        <Input
          size="sm"
          value={summary}
          onChange={(event) => onChangeSummary(event.target.value)}
          maxLength={240}
        />
      </label>

      <button
        type="button"
        data-silan-tier-trigger=""
        aria-expanded={tier2Open}
        onClick={onToggleTier2}
      >
        <span className="font-medium text-foreground">{gt("Spaces & permissions")}</span>
        {tier2Open ? (
          <ChevronDownIcon className="size-3.5" aria-hidden="true" />
        ) : (
          <ChevronRightIcon className="size-3.5" aria-hidden="true" />
        )}
      </button>
      {tier2Open ? <div data-silan-tier-box="">{spacesSectionNode}</div> : null}

      <button
        type="button"
        data-silan-tier-trigger=""
        aria-expanded={tier3Open}
        onClick={onToggleTier3}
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
      {tier3Open ? tier3FieldsNode : null}
    </div>
  );
}
