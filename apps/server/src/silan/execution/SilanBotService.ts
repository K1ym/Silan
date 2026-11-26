import {
  CommandId,
  DEFAULT_MODEL_BY_PROVIDER,
  isBotExecutionProviderReady,
  type OrchestrationV2StoredEvent,
  ProjectId,
  ProviderInstanceId,
  type ProviderRequestKind,
  type RunId,
  type RuntimeRequestId,
  type ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import {
  DEFAULT_SILAN_DELEGATION_SETTINGS,
  type SilanDelegationSettings,
} from "@t3tools/contracts/settings";
import {
  SILAN_BOT_DEFAULT_MAX_FAILURES,
  SilanAppendBotSkillNoteResult,
  SilanBot,
  SilanBotCategory,
  SilanBotCategoryId,
  SilanBotDecision,
  SilanBotDecisionId,
  SilanBotError,
  SilanBotGroup,
  SilanBotGroupId,
  SilanBotId,
  SilanBotProjectMembership,
  SilanBotSpaceMembership,
  SilanBotThreadAssignment,
  SilanDecideBotRequestResult,
  SilanLaunchBotThreadResult,
  SilanMutateBotCategoryResult,
  SilanMutateBotGroupResult,
  SilanMutateBotResult,
  SilanSetBotRunnerOverrideResult,
  SilanSetProjectGovernanceResult,
  SilanSetSpaceGovernanceResult,
  SilanStopBotResult,
  isSilanBotError,
  type SilanAppendBotSkillNoteInput,
  type SilanBotAccessLevel,
  type SilanBotHold,
  type SilanBotMembershipPatch,
  type SilanBotProjectRole,
  type SilanBotProposalDraft,
  type SilanBotRosterEntry,
  type SilanBotRpcError,
  type SilanBotRunner,
  type SilanBotRunnerOverride,
  type SilanBotSpaceMembershipPatch,
  type SilanBotSuggestedSpaceMembership,
  type SilanBotTemplateId,
  type SilanBotTenancy,
  type SilanBotThreadRole,
  type SilanCodingProviderInstallMethod,
  type SilanCodingProviderSetupCard,
  type SilanCodingProviderSetupOption,
  type SilanCreateBotFromTemplateInput,
  type SilanCreateBotFromTemplateResult,
  type SilanDecideBotRequestInput,
  type SilanGetBotRosterInput,
  type SilanGetBotRosterResult,
  type SilanLaunchBotThreadInput,
  type SilanListBotTemplatesResult,
  type SilanMutateBotCategoryInput,
  type SilanMutateBotGroupInput,
  type SilanMutateBotInput,
  type SilanProjectGovernanceSummary,
  type SilanSetBotRunnerOverrideInput,
  type SilanSetProjectGovernanceInput,
  type SilanSetSpaceGovernanceInput,
  type SilanSpaceGovernanceSummary,
  type SilanStopBotInput,
} from "@t3tools/contracts/silan/bots";
import {
  type SilanConversation,
  SilanConversationId,
  SilanRevision,
  type SilanRunId,
  type SilanSpaceId,
  type SilanSpaceMountId,
  SilanWorkObjectId,
  type SilanScopeId,
} from "@t3tools/contracts/silan/domain";
import type { SilanAccessDeniedError, SilanStreamEvent } from "@t3tools/contracts/silan/protocol";
import { SilanWork, type SilanWorkId } from "@t3tools/contracts/silan/work";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { ServerConfig } from "../../config.ts";
import { GitWorkflowService } from "../../git/GitWorkflowService.ts";
import { OrchestratorV2 } from "../../orchestration-v2/Orchestrator.ts";
import { ProviderAdapterRegistryV2 } from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import {
  ThreadLaunchService,
  type ThreadLaunchWorkspaceStrategy,
} from "../../orchestration-v2/ThreadLaunchService.ts";
import { ProjectService } from "../../project/ProjectService.ts";
import { ProviderRegistry } from "../../provider/ProviderRegistry.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import {
  type AvailableBotContext,
  type CurrentGroupContext,
  type SilanNowSurfaceAttentionItem,
  type SilanNowSurfaceContext,
  type SilanNowSurfaceRecentDecision,
  formatSilanLocalTimeOfDay,
  utf8Prefix,
} from "../context/SilanContext.ts";
import { SilanSpaces } from "../foundation/SilanSpaces.ts";
import { SilanStore, type SilanOwner } from "../foundation/SilanStore.ts";
import { SilanNotes } from "../workspace/SilanNotes.ts";
import {
  deriveBotLiveActivity,
  evaluateBotLaunch,
  evaluateOrgChain,
  evaluateRunBrake,
  evaluateRuntimeRequest,
  normalizeMembershipPatch,
  pickDefaultBotAvatarSeed,
  type ApprovedBotLaunchPlan,
  type BotLaunchCaller,
  type TrackedBotThreadState,
} from "./SilanBotGovernance.ts";
import { executorAllowed } from "./SilanDelegationScope.ts";
import { SILAN_BOT_TEMPLATES, findSilanBotTemplate } from "./SilanBotTemplates.ts";
import { isLiveWorkRun } from "./SilanRecovery.ts";
import { SilanWorkerScheduler } from "./SilanWorkerScheduler.ts";

type Authorize = Effect.Effect<SilanOwner, SilanAccessDeniedError>;
export type SilanBotPublishEvent = Extract<
  SilanStreamEvent,
  { readonly type: "botsChanged" | "botActivityChanged" | "conversationUpdated" }
>;
export type PublishBotEvent = (event: SilanBotPublishEvent) => Effect.Effect<void>;

const TEMPORARY_BOT_RETENTION_MS = 24 * 60 * 60 * 1_000;
const CONTEXT_EXCERPT_BYTES = 3_072;
const GROUP_DISCUSSION_PROJECT_TITLE = "Silan Group Discussions";
const GROUP_DISCUSSION_DIR_SEGMENTS = ["silan", "group-discussions"] as const;

const botJson = Schema.fromJsonString(SilanBot);
const encodeBot = Schema.encodeSync(botJson);
const decodeBot = Schema.decodeSync(botJson);

const membershipJson = Schema.fromJsonString(SilanBotProjectMembership);
const encodeMembership = Schema.encodeSync(membershipJson);
const decodeMembership = Schema.decodeSync(membershipJson);

const spaceMembershipJson = Schema.fromJsonString(SilanBotSpaceMembership);
const encodeSpaceMembership = Schema.encodeSync(spaceMembershipJson);
const decodeSpaceMembership = Schema.decodeSync(spaceMembershipJson);

const groupJson = Schema.fromJsonString(SilanBotGroup);
const encodeGroup = Schema.encodeSync(groupJson);
const decodeGroup = Schema.decodeSync(groupJson);

const assignmentJson = Schema.fromJsonString(SilanBotThreadAssignment);
const encodeAssignment = Schema.encodeSync(assignmentJson);
const decodeAssignment = Schema.decodeSync(assignmentJson);

const decisionJson = Schema.fromJsonString(SilanBotDecision);
const encodeDecision = Schema.encodeSync(decisionJson);
const decodeDecision = Schema.decodeSync(decisionJson);

const workJson = Schema.fromJsonString(SilanWork);
const decodeWork = Schema.decodeSync(workJson);

const mutateBotReceiptCodec = Schema.fromJsonString(SilanMutateBotResult);
const mutateCategoryReceiptCodec = Schema.fromJsonString(SilanMutateBotCategoryResult);
const setProjectGovReceiptCodec = Schema.fromJsonString(SilanSetProjectGovernanceResult);
const setSpaceGovReceiptCodec = Schema.fromJsonString(SilanSetSpaceGovernanceResult);
const mutateGroupReceiptCodec = Schema.fromJsonString(SilanMutateBotGroupResult);
const launchThreadReceiptCodec = Schema.fromJsonString(SilanLaunchBotThreadResult);
const setRunnerOverrideReceiptCodec = Schema.fromJsonString(SilanSetBotRunnerOverrideResult);
const stopBotReceiptCodec = Schema.fromJsonString(SilanStopBotResult);
const decideRequestReceiptCodec = Schema.fromJsonString(SilanDecideBotRequestResult);
const appendSkillNoteReceiptCodec = Schema.fromJsonString(SilanAppendBotSkillNoteResult);

const fail = (reason: SilanBotError["reason"]) => new SilanBotError({ reason });
const sqlFailed = () => Effect.fail(fail("failed"));
const nextRevision = (current: number) => SilanRevision.make(current + 1);

type ThreadStatus = TrackedBotThreadState["status"];
type StoredThreadRow = {
  readonly threadId: ThreadId;
  readonly botId: SilanBotId;
  readonly projectId: ProjectId;
  readonly workId: SilanWorkId | null;
  readonly status: ThreadStatus;
  readonly providerSequence: number;
  readonly runId: RunId | null;
  readonly json: string;
};

const isLiveThreadStatus = (status: ThreadStatus): boolean =>
  status === "starting" || status === "running" || status === "needsYou";

function formatBotGuidancePrompt(input: {
  readonly bot: Pick<SilanBot, "name" | "summary" | "instructions">;
  readonly roleInTask: SilanBotThreadRole;
  readonly discussionOnly?: boolean | undefined;
  readonly groupTitle?: string | undefined;
  readonly groupGoal?: string | null | undefined;
  readonly skillNoteMarkdown?: string | undefined;
  readonly projectRulesMarkdown?: string | undefined;
  readonly userText?: string | undefined;
}): string {
  const sections = [
    `[Silan Bot Context: ${input.bot.name} (${input.roleInTask})]`,
    `Specialty: ${input.bot.summary}`,
  ];
  if (input.bot.instructions.trim().length > 0) {
    sections.push(`Operating guidance:\n${input.bot.instructions.trim()}`);
  }
  if (input.discussionOnly) {
    const groupLines = [
      input.groupTitle ? `Group: ${input.groupTitle}` : null,
      input.groupGoal && input.groupGoal.trim().length > 0
        ? `Goal: ${input.groupGoal.trim()}`
        : null,
      "Discussion boundary: This Group has no mounted code repository. Stay in this isolated read-only discussion workspace and do not inspect or modify repositories elsewhere on the machine; focus on answering, reasoning, and coordinating with the Group.",
    ].filter((line): line is string => line !== null);
    sections.push(groupLines.join("\n"));
  }
  if (input.roleInTask === "reviewer") {
    sections.push(
      "Role boundary: You are acting as an independent read-only reviewer. Inspect code and tests and provide clear findings; do not modify files or run mutating commands.",
    );
  }
  if (input.skillNoteMarkdown && input.skillNoteMarkdown.trim().length > 0) {
    sections.push(`Bot specialty note (它的本事):\n${input.skillNoteMarkdown.trim()}`);
  }
  if (input.projectRulesMarkdown && input.projectRulesMarkdown.trim().length > 0) {
    sections.push(
      `Project conventions & handoff (规则和记录, read-only):\n${input.projectRulesMarkdown.trim()}`,
    );
  }
  if (input.userText && input.userText.trim().length > 0) {
    sections.push(`Task / message:\n${input.userText}`);
  }
  return sections.join("\n\n");
}

const PROVIDER_SETUP_PRIORITY = [
  "codex",
  "claudeAgent",
  "antigravity",
  "opencode",
  "kiro",
  "pi",
  "fx",
] as const;

function toCodingPlatformOs(platform: string): SilanCodingProviderSetupCard["platformOs"] {
  if (platform === "darwin") return "darwin";
  if (platform === "win32") return "windows";
  if (platform === "linux") return "linux";
  return "unknown";
}

function resolveCodingProviderCliInstallCommand(
  driver: string,
  platformOs: SilanCodingProviderSetupCard["platformOs"],
): string | undefined {
  const isWindows = platformOs === "windows";
  switch (driver) {
    case "claudeAgent":
      return isWindows
        ? "irm https://claude.ai/install.ps1 | iex"
        : "curl -fsSL https://claude.ai/install.sh | bash";
    case "codex":
      return isWindows
        ? "irm https://chatgpt.com/codex/install.ps1 | iex"
        : "curl -fsSL https://chatgpt.com/codex/install.sh | sh";
    case "opencode":
      return "npm install -g @opencode/cli";
    case "kiro":
      return isWindows
        ? "irm 'https://cli.kiro.dev/install.ps1' | iex"
        : "curl -fsSL https://cli.kiro.dev/install | bash";
    case "pi":
      return "npm install -g --ignore-scripts @earendil-works/pi-coding-agent";
    case "fx":
      return isWindows ? undefined : "curl -fsSL https://fx.sh/setup.sh | bash";
    default:
      return undefined;
  }
}

function formatCodingProviderDisplayName(provider: ServerProvider): string {
  if (provider.displayName && provider.displayName.trim().length > 0) {
    return provider.displayName.trim();
  }
  switch (provider.driver) {
    case "codex":
      return "Codex";
    case "claudeAgent":
      return "Claude Code";
    case "antigravity":
      return "Antigravity";
    case "opencode":
      return "OpenCode";
    case "kiro":
      return "Kiro";
    case "pi":
      return "Pi";
    case "fx":
      return "fx";
    default:
      return String(provider.instanceId);
  }
}

export type SilanProposeFromRunResult =
  | {
      readonly kind: "proposed";
      readonly result: SilanMutateBotResult;
      readonly draft: SilanBotProposalDraft;
    }
  | {
      readonly kind: "needsCodingProvider";
      readonly card: SilanCodingProviderSetupCard;
    };

export type SilanCreateFromTemplateRunResult =
  | {
      readonly kind: "created";
      readonly result: SilanCreateBotFromTemplateResult;
    }
  | {
      readonly kind: "needsCodingProvider";
      readonly card: SilanCodingProviderSetupCard;
    };

function resolveDefaultProviderModel(provider: ServerProvider): string | undefined {
  const model =
    provider.models.find((candidate) => candidate.isDefault && !candidate.isCustom)?.slug ??
    provider.models.find((candidate) => candidate.isDefault)?.slug ??
    provider.models.find((candidate) => !candidate.isCustom)?.slug ??
    provider.models[0]?.slug ??
    DEFAULT_MODEL_BY_PROVIDER[provider.driver];
  const trimmed = model?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

function isModelAdvertised(provider: ServerProvider, model: string): boolean {
  return (
    provider.models.length === 0 ||
    provider.models.some(
      (candidate) =>
        candidate.slug === model ||
        candidate.aliases?.some((alias) => alias.toLowerCase() === model.toLowerCase()),
    )
  );
}

const make = Effect.gen(function* () {
  const store = yield* SilanStore;
  const notes = yield* SilanNotes;
  const sql = yield* SqlClient.SqlClient;
  const scope = yield* Scope.Scope;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const scheduler = yield* SilanWorkerScheduler;
  const lock = yield* KeyedLock.make<string>();

  const projects = Option.getOrUndefined(yield* Effect.serviceOption(ProjectService));
  const spaces = Option.getOrUndefined(yield* Effect.serviceOption(SilanSpaces));
  const launch = Option.getOrUndefined(yield* Effect.serviceOption(ThreadLaunchService));
  const orchestrator = Option.getOrUndefined(yield* Effect.serviceOption(OrchestratorV2));
  const registry = Option.getOrUndefined(yield* Effect.serviceOption(ProviderAdapterRegistryV2));
  const providerRegistry = Option.getOrUndefined(yield* Effect.serviceOption(ProviderRegistry));
  const git = Option.getOrUndefined(yield* Effect.serviceOption(GitWorkflowService));
  const settingsService = Option.getOrUndefined(yield* Effect.serviceOption(ServerSettingsService));
  const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig));
  const fs = Option.getOrUndefined(yield* Effect.serviceOption(FileSystem.FileSystem));
  const path = Option.getOrUndefined(yield* Effect.serviceOption(Path.Path));

  const followingThreads = new Set<string>();
  const encoder = new TextEncoder();

  const delegationSettings = (): Effect.Effect<SilanDelegationSettings, SilanBotError> =>
    settingsService
      ? settingsService.getSettings.pipe(
          Effect.map(({ silanDelegation }) => silanDelegation),
          Effect.mapError(() => fail("failed")),
        )
      : Effect.succeed(DEFAULT_SILAN_DELEGATION_SETTINGS);

  type StoredRunnerOverrideRow = {
    readonly scopeKind: "conversation" | "group";
    readonly scopeId: string;
    readonly botId: SilanBotId;
    readonly instanceId: ProviderInstanceId;
    readonly model: string;
    readonly updatedAt: string;
  };

  const decodeRunnerOverrideRow = (row: StoredRunnerOverrideRow): SilanBotRunnerOverride => ({
    scope:
      row.scopeKind === "group"
        ? { kind: "group", groupId: SilanBotGroupId.make(row.scopeId) }
        : { kind: "conversation", conversationId: SilanConversationId.make(row.scopeId) },
    botId: row.botId,
    runner: {
      instanceId: ProviderInstanceId.make(String(row.instanceId)),
      model: row.model,
    },
    updatedAt: row.updatedAt,
  });

  const validateReadyRunner = Effect.fn("SilanBotService.validateReadyRunner")(function* (
    runner: SilanBotRunner,
    options?: { readonly requireRegistry?: boolean },
  ) {
    if (options?.requireRegistry && !registry && !providerRegistry) {
      return yield* fail("providerUnavailable");
    }
    let driver = String(runner.instanceId);
    if (registry) {
      const adapter = yield* registry
        .get(runner.instanceId)
        .pipe(Effect.mapError(() => fail("providerUnavailable")));
      driver = adapter.driver;
    }
    if (providerRegistry) {
      const providers = yield* providerRegistry.getProviders;
      const providerSnapshot = providers.find(
        (candidate) => candidate.instanceId === runner.instanceId,
      );
      if (
        !providerSnapshot ||
        !isBotExecutionProviderReady(providerSnapshot) ||
        !isModelAdvertised(providerSnapshot, runner.model)
      ) {
        return yield* fail("providerUnavailable");
      }
      if (!registry) {
        driver = providerSnapshot.driver;
      }
    }
    return driver;
  });

  const selectDefaultBotRunner = Effect.fn("SilanBotService.selectDefaultBotRunner")(function* (
    preferredDrivers?: ReadonlyArray<string>,
  ): Effect.fn.Return<SilanBotRunner | undefined, SilanBotError> {
    if (!registry && !providerRegistry) return undefined;
    const delSettings = yield* delegationSettings();
    const registeredIds = registry
      ? yield* registry.list().pipe(Effect.map((ids) => [...ids]))
      : undefined;
    const registeredSet = registeredIds ? new Set<string>(registeredIds) : undefined;
    const driverRank = (driver: string): number => {
      if (!preferredDrivers || preferredDrivers.length === 0) return 0;
      const idx = preferredDrivers.indexOf(driver);
      return idx === -1 ? preferredDrivers.length : idx;
    };

    if (providerRegistry) {
      const providers = yield* providerRegistry.getProviders;
      const readyProviders = providers.filter(
        (provider) =>
          isBotExecutionProviderReady(provider) &&
          (!registeredSet || registeredSet.has(provider.instanceId)) &&
          executorAllowed(
            delSettings,
            provider.instanceId,
            registeredIds ?? providers.map((item) => item.instanceId),
          ),
      );
      const baseOrdered =
        delSettings.executors && delSettings.executors.length > 0
          ? delSettings.executors.flatMap((executorId) =>
              readyProviders.filter((provider) => provider.instanceId === executorId),
            )
          : readyProviders;
      const orderedProviders =
        preferredDrivers && preferredDrivers.length > 0
          ? baseOrdered.toSorted((a, b) => driverRank(a.driver) - driverRank(b.driver))
          : baseOrdered;
      for (const provider of orderedProviders) {
        const model = resolveDefaultProviderModel(provider);
        if (model !== undefined) {
          return { instanceId: provider.instanceId, model };
        }
      }
      return undefined;
    }

    if (registry && registeredIds) {
      const candidateIds =
        delSettings.executors && delSettings.executors.length > 0
          ? delSettings.executors.filter((id) => registeredSet?.has(id))
          : registeredIds;
      const candidates: Array<{
        readonly instanceId: ProviderInstanceId;
        readonly driver: string;
        readonly model: string;
      }> = [];
      for (const id of candidateIds) {
        const adapter = yield* registry.get(id).pipe(Effect.option);
        if (Option.isNone(adapter)) continue;
        const model = DEFAULT_MODEL_BY_PROVIDER[adapter.value.driver]?.trim();
        if (model) {
          candidates.push({ instanceId: id, driver: adapter.value.driver, model });
        }
      }
      const ordered =
        preferredDrivers && preferredDrivers.length > 0
          ? candidates.toSorted((a, b) => driverRank(a.driver) - driverRank(b.driver))
          : candidates;
      const picked = ordered[0];
      return picked ? { instanceId: picked.instanceId, model: picked.model } : undefined;
    }

    return undefined;
  });

  const readAllRunnerOverrides = Effect.fn("SilanBotService.readAllRunnerOverrides")(function* (
    owner: SilanOwner,
  ) {
    const rows = yield* sql<StoredRunnerOverrideRow>`
      SELECT scope_kind AS scopeKind, scope_id AS scopeId, bot_id AS botId,
        instance_id AS instanceId, model, updated_at AS updatedAt
      FROM silan_bot_runner_overrides
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
      ORDER BY updated_at DESC, scope_kind ASC, scope_id ASC, bot_id ASC
    `;
    return rows.map(decodeRunnerOverrideRow);
  });

  const resolveScopedBotRunner = Effect.fn("SilanBotService.resolveScopedBotRunner")(function* (
    owner: SilanOwner,
    bot: Pick<SilanBot, "id" | "defaultRunner">,
    options: {
      readonly explicitRunner?: SilanBotRunner | undefined;
      readonly groupId?: SilanBotGroupId | null | undefined;
      readonly conversationId?: SilanConversationId | null | undefined;
    },
  ) {
    if (options.explicitRunner !== undefined) return options.explicitRunner;
    if (options.groupId) {
      const [groupRow] = yield* sql<{
        readonly instanceId: ProviderInstanceId;
        readonly model: string;
      }>`
        SELECT instance_id AS instanceId, model FROM silan_bot_runner_overrides
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND scope_kind = 'group'
          AND scope_id = ${options.groupId}
          AND bot_id = ${bot.id}
        LIMIT 1
      `;
      if (groupRow) {
        return {
          instanceId: ProviderInstanceId.make(String(groupRow.instanceId)),
          model: groupRow.model,
        };
      }
    }
    if (options.conversationId) {
      const [convRow] = yield* sql<{
        readonly instanceId: ProviderInstanceId;
        readonly model: string;
      }>`
        SELECT instance_id AS instanceId, model FROM silan_bot_runner_overrides
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND scope_kind = 'conversation'
          AND scope_id = ${options.conversationId}
          AND bot_id = ${bot.id}
        LIMIT 1
      `;
      if (convRow) {
        return {
          instanceId: ProviderInstanceId.make(String(convRow.instanceId)),
          model: convRow.model,
        };
      }
    }
    return bot.defaultRunner;
  });

  const ensureScopeState = Effect.fn("SilanBotService.ensureScopeState")(function* (
    owner: SilanOwner,
    now: string,
  ) {
    yield* sql`
      INSERT INTO silan_scope_states (
        environment_id, owner_scope, owner_principal_id, scope_context_epoch, event_sequence, created_at, updated_at
      ) VALUES (
        ${owner.environmentId}, ${owner.ownerScope}, ${owner.principalId}, 0, 0, ${now}, ${now}
      )
      ON CONFLICT (environment_id, owner_scope) DO NOTHING
    `;
  });

  const readBotRow = Effect.fn("SilanBotService.readBotRow")(function* (
    owner: SilanOwner,
    botId: SilanBotId,
  ) {
    const [row] = yield* sql<{
      readonly json: string;
      readonly consecutiveFailures: number;
    }>`
      SELECT bot_json AS json, consecutive_failures AS consecutiveFailures
      FROM silan_bots
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND bot_id = ${botId}
    `;
    return row
      ? { bot: decodeBot(row.json), consecutiveFailures: row.consecutiveFailures }
      : undefined;
  });

  const writeBotRow = Effect.fn("SilanBotService.writeBotRow")(function* (
    bot: SilanBot,
    consecutiveFailures = 0,
  ) {
    const leaveAtMs = bot.leaveAt === null ? null : Date.parse(bot.leaveAt);
    yield* sql`
      INSERT INTO silan_bots (
        environment_id, owner_scope, bot_id, revision, lifecycle, tenancy, space_id, category_id,
        leave_at_ms, sort_order, consecutive_failures, bot_json, created_at, updated_at
      ) VALUES (
        ${bot.environmentId}, ${bot.ownerScope}, ${bot.id}, ${bot.revision}, ${bot.lifecycle},
        ${bot.tenancy}, ${bot.spaceId ?? null}, ${bot.categoryId}, ${leaveAtMs}, ${bot.sortOrder}, ${consecutiveFailures},
        ${encodeBot(bot)}, ${bot.createdAt}, ${bot.updatedAt}
      )
      ON CONFLICT (environment_id, owner_scope, bot_id) DO UPDATE SET
        revision = excluded.revision,
        lifecycle = excluded.lifecycle,
        tenancy = excluded.tenancy,
        space_id = excluded.space_id,
        category_id = excluded.category_id,
        leave_at_ms = excluded.leave_at_ms,
        sort_order = excluded.sort_order,
        consecutive_failures = excluded.consecutive_failures,
        bot_json = excluded.bot_json,
        updated_at = excluded.updated_at
    `;
  });

  const readBotsMap = Effect.fn("SilanBotService.readBotsMap")(function* (owner: SilanOwner) {
    const rows = yield* sql<{ readonly json: string }>`
      SELECT bot_json AS json FROM silan_bots
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
    `;
    const bots = rows.map(({ json }) => decodeBot(json));
    return new Map(bots.map((bot) => [bot.id, bot]));
  });

  const readMembershipsForBot = Effect.fn("SilanBotService.readMembershipsForBot")(function* (
    owner: SilanOwner,
    botId: SilanBotId,
  ) {
    const rows = yield* sql<{ readonly json: string }>`
      SELECT membership_json AS json FROM silan_bot_project_memberships
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND bot_id = ${botId}
      ORDER BY project_id ASC
    `;
    return rows.map(({ json }) => decodeMembership(json));
  });

  const readMembership = Effect.fn("SilanBotService.readMembership")(function* (
    owner: SilanOwner,
    projectId: ProjectId,
    botId: SilanBotId,
  ) {
    const [row] = yield* sql<{ readonly json: string }>`
      SELECT membership_json AS json FROM silan_bot_project_memberships
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND project_id = ${projectId}
        AND bot_id = ${botId}
    `;
    return row ? decodeMembership(row.json) : undefined;
  });

  const upsertMembershipRow = Effect.fn("SilanBotService.upsertMembershipRow")(function* (
    owner: SilanOwner,
    projectId: ProjectId,
    botId: SilanBotId,
    patch: Omit<SilanBotMembershipPatch, "projectId">,
    grantedBy: "user" | "silan",
    now: string,
  ) {
    const existing = yield* readMembership(owner, projectId, botId);
    const normalized = normalizeMembershipPatch(patch);
    const membership: SilanBotProjectMembership = {
      environmentId: owner.environmentId,
      ownerScope: owner.ownerScope,
      projectId,
      botId,
      revision: existing ? nextRevision(existing.revision) : SilanRevision.make(1),
      ...normalized,
      grantedBy,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    yield* sql`
      INSERT INTO silan_bot_project_memberships (
        environment_id, owner_scope, project_id, bot_id, revision, role, access,
        who_can_assign, max_helpers, membership_json, created_at, updated_at
      ) VALUES (
        ${owner.environmentId}, ${owner.ownerScope}, ${projectId}, ${botId},
        ${membership.revision}, ${membership.role}, ${membership.access},
        ${membership.whoCanAssign}, ${membership.maxHelpers}, ${encodeMembership(membership)},
        ${membership.createdAt}, ${membership.updatedAt}
      )
      ON CONFLICT (environment_id, owner_scope, project_id, bot_id) DO UPDATE SET
        revision = excluded.revision,
        role = excluded.role,
        access = excluded.access,
        who_can_assign = excluded.who_can_assign,
        max_helpers = excluded.max_helpers,
        membership_json = excluded.membership_json,
        updated_at = excluded.updated_at
    `;
    return membership;
  });

  const requireSpaceExists = Effect.fn("SilanBotService.requireSpaceExists")(function* (
    owner: SilanOwner,
    spaceId: SilanSpaceId,
  ) {
    const [row] = yield* sql<{ readonly title: string }>`
      SELECT title FROM silan_spaces
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND space_id = ${spaceId}
        AND status <> 'candidate'
      LIMIT 1
    `;
    if (!row) return yield* fail("spaceNotFound");
    return row;
  });

  const readSpaceMembershipsForBot = Effect.fn("SilanBotService.readSpaceMembershipsForBot")(
    function* (owner: SilanOwner, botId: SilanBotId) {
      const rows = yield* sql<{ readonly json: string }>`
        SELECT membership_json AS json FROM silan_space_bot_memberships
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND bot_id = ${botId}
        ORDER BY space_id ASC
      `;
      return rows.map(({ json }) => decodeSpaceMembership(json));
    },
  );

  const readSpaceMembership = Effect.fn("SilanBotService.readSpaceMembership")(function* (
    owner: SilanOwner,
    spaceId: SilanSpaceId,
    botId: SilanBotId,
  ) {
    const [row] = yield* sql<{ readonly json: string }>`
      SELECT membership_json AS json FROM silan_space_bot_memberships
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND space_id = ${spaceId}
        AND bot_id = ${botId}
    `;
    return row ? decodeSpaceMembership(row.json) : undefined;
  });

  const upsertSpaceMembershipRow = Effect.fn("SilanBotService.upsertSpaceMembershipRow")(function* (
    owner: SilanOwner,
    spaceId: SilanSpaceId,
    botId: SilanBotId,
    patch: Omit<SilanBotSpaceMembershipPatch, "spaceId">,
    grantedBy: "user" | "silan",
    now: string,
  ) {
    const existing = yield* readSpaceMembership(owner, spaceId, botId);
    const normalized = normalizeMembershipPatch({
      ...patch,
      ...(patch.whoCanAssign === undefined && patch.role !== "lead"
        ? { whoCanAssign: "spaceLead" as const }
        : {}),
    });
    const membership: SilanBotSpaceMembership = {
      environmentId: owner.environmentId,
      ownerScope: owner.ownerScope,
      spaceId,
      botId,
      revision: existing ? nextRevision(existing.revision) : SilanRevision.make(1),
      ...normalized,
      grantedBy,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    yield* sql`
      INSERT INTO silan_space_bot_memberships (
        environment_id, owner_scope, space_id, bot_id, revision, role,
        membership_json, created_at, updated_at
      ) VALUES (
        ${owner.environmentId}, ${owner.ownerScope}, ${spaceId}, ${botId},
        ${membership.revision}, ${membership.role}, ${encodeSpaceMembership(membership)},
        ${membership.createdAt}, ${membership.updatedAt}
      )
      ON CONFLICT (environment_id, owner_scope, space_id, bot_id) DO UPDATE SET
        revision = excluded.revision,
        role = excluded.role,
        membership_json = excluded.membership_json,
        updated_at = excluded.updated_at
    `;
    return membership;
  });

  const readCategories = Effect.fn("SilanBotService.readCategories")(function* (owner: SilanOwner) {
    const rows = yield* sql<{
      readonly id: SilanBotCategoryId;
      readonly revision: SilanRevision;
      readonly name: string;
      readonly sortOrder: number;
      readonly collapsed: number;
      readonly createdAt: string;
      readonly updatedAt: string;
    }>`
      SELECT category_id AS id, revision, name, sort_order AS sortOrder, collapsed,
        created_at AS createdAt, updated_at AS updatedAt
      FROM silan_bot_categories
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
      ORDER BY sort_order ASC, created_at ASC, category_id ASC
    `;
    return rows.map((row): SilanBotCategory => ({
      id: row.id,
      environmentId: owner.environmentId,
      ownerScope: owner.ownerScope,
      revision: row.revision,
      name: row.name,
      sortOrder: row.sortOrder,
      collapsed: row.collapsed === 1,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    }));
  });

  const readProjectTitles = Effect.fn("SilanBotService.readProjectTitles")(function* () {
    if (!projects) return new Map<ProjectId, string>();
    const snap = yield* projects.snapshot.pipe(Effect.orElseSucceed(() => ({ projects: [] })));
    return new Map(snap.projects.map((project) => [project.id, project.title]));
  });

  const readActiveWorks = Effect.fn("SilanBotService.readActiveWorks")(function* (
    owner: SilanOwner,
    nowMs: number,
  ) {
    const rows = yield* sql<{ readonly id: SilanWorkId; readonly json: string }>`
      SELECT id, work_json AS json FROM silan_work
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND status IN ('proposed', 'approved')
        AND expires_at_ms > ${nowMs}
      ORDER BY rowid DESC LIMIT 64
    `;
    if (rows.length === 0) return [] as ReadonlyArray<SilanWork>;
    const delegations = yield* sql<{ readonly workId: SilanWorkId; readonly json: string }>`
      SELECT d.work_id AS workId, d.delegation_json AS json
      FROM silan_work_delegations d
      WHERE ${sql.in(
        "d.work_id",
        rows.map(({ id }) => id),
      )}
        AND d.attempt = (SELECT MAX(attempt) FROM silan_work_delegations WHERE work_id = d.work_id)
    `;
    const byWork = new Map(
      delegations.map(({ workId, json }) => [
        workId,
        JSON.parse(json) as NonNullable<SilanWork["delegation"]>,
      ]),
    );
    return rows.map(({ id, json }) => {
      const work = decodeWork(json);
      const delegation = byWork.get(id);
      return delegation ? { ...work, delegation } : work;
    });
  });

  const computeSingleBotActivity = Effect.fn("SilanBotService.computeSingleBotActivity")(function* (
    owner: SilanOwner,
    bot: SilanBot,
  ) {
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const [threadRows, decisionRows, works, projectTitles] = yield* Effect.all([
      sql<{ readonly status: ThreadStatus; readonly json: string }>`
          SELECT status, assignment_json AS json FROM silan_bot_threads
          WHERE environment_id = ${owner.environmentId}
            AND owner_scope = ${owner.ownerScope}
            AND bot_id = ${bot.id}
          ORDER BY updated_at DESC LIMIT 16
        `,
      sql<{ readonly json: string }>`
          SELECT decision_json AS json FROM silan_bot_decisions
          WHERE environment_id = ${owner.environmentId}
            AND owner_scope = ${owner.ownerScope}
            AND bot_id = ${bot.id}
            AND verdict = 'pendingUser'
          ORDER BY created_at DESC LIMIT 8
        `,
      readActiveWorks(owner, nowMs),
      readProjectTitles(),
    ]);
    return deriveBotLiveActivity({
      bot,
      threads: threadRows.map((row) => ({
        status: row.status,
        assignment: decodeAssignment(row.json),
      })),
      pendingDecisions: decisionRows.map((row) => decodeDecision(row.json)),
      works,
      projectTitles,
    });
  });

  const expireIdleTemporaryBots = Effect.fn("SilanBotService.expireIdleTemporaryBots")(function* (
    owner: SilanOwner,
    now: string,
  ) {
    const nowMs = Date.parse(now);
    const dueRows = yield* sql<{
      readonly json: string;
      readonly consecutiveFailures: number;
    }>`
      SELECT bot_json AS json, consecutive_failures AS consecutiveFailures
      FROM silan_bots b
      WHERE b.environment_id = ${owner.environmentId}
        AND b.owner_scope = ${owner.ownerScope}
        AND b.lifecycle = 'active'
        AND b.tenancy = 'temporary'
        AND b.leave_at_ms IS NOT NULL
        AND b.leave_at_ms <= ${nowMs}
        AND NOT EXISTS (
          SELECT 1 FROM silan_bot_threads t
          WHERE t.environment_id = b.environment_id
            AND t.owner_scope = b.owner_scope
            AND t.bot_id = b.bot_id
            AND t.status IN ('starting', 'running', 'needsYou')
        )
    `;
    for (const row of dueRows) {
      const bot = decodeBot(row.json);
      yield* writeBotRow(
        {
          ...bot,
          lifecycle: "archived",
          revision: nextRevision(bot.revision),
          updatedAt: now,
        },
        row.consecutiveFailures,
      );
    }
    return dueRows.length;
  });

  const createLinkedNote = Effect.fn("SilanBotService.createLinkedNote")(function* (
    owner: SilanOwner,
    commandSeed: string,
    title: string,
    initialMarkdown?: string,
    spaceId?: SilanSpaceId | null,
  ) {
    const hash = yield* digest.digestHex(Digest.sha256, encoder.encode(commandSeed));
    const objectId = SilanWorkObjectId.make(`note_${hash.slice(0, 48)}`);
    const createCmd = CommandId.make(`silan-bot:note:create:${hash.slice(0, 32)}`);
    yield* notes
      .createPage(
        Effect.succeed(owner),
        {
          commandId: createCmd,
          objectId,
          title,
          ...(spaceId === undefined ? {} : { spaceId }),
        },
        "silan",
      )
      .pipe(Effect.mapError(() => fail("failed")));
    if (initialMarkdown && initialMarkdown.trim().length > 0) {
      const seedCmd = CommandId.make(`silan-bot:note:seed:${hash.slice(0, 32)}`);
      yield* notes
        .importMarkdown(
          Effect.succeed(owner),
          {
            commandId: seedCmd,
            objectId,
            expectedRevision: SilanRevision.make(1),
            markdown: initialMarkdown.trim(),
          },
          "silan",
        )
        .pipe(Effect.ignore);
    }
    return objectId;
  });

  const exportBoundedNote = Effect.fn("SilanBotService.exportBoundedNote")(function* (
    owner: SilanOwner,
    objectId: SilanWorkObjectId | null | undefined,
  ) {
    if (!objectId) return undefined;
    const exported = yield* notes
      .exportMarkdown(Effect.succeed(owner), {
        objectId,
        limitBytes: CONTEXT_EXCERPT_BYTES,
      })
      .pipe(Effect.option);
    return Option.isSome(exported) ? exported.value.markdown : undefined;
  });

  const getRoster = Effect.fn("SilanBotService.getRoster")(function* (
    authorize: Authorize,
    input: SilanGetBotRosterInput = {},
  ): Effect.fn.Return<SilanGetBotRosterResult, SilanAccessDeniedError> {
    const owner = yield* authorize;
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* sql
      .withTransaction(expireIdleTemporaryBots(owner, now))
      .pipe(Effect.catchTags({ SqlError: () => Effect.succeed(0) }));

    return yield* store
      .readSnapshot(
        Effect.gen(function* () {
          const nowMs = Date.parse(now);
          const [
            botRows,
            categories,
            groupRows,
            govRows,
            membershipRows,
            spaceGovRows,
            spaceMembershipRows,
            threadRows,
            runnerOverrides,
            decisionRows,
            works,
            projectTitles,
            seqRows,
          ] = yield* Effect.all([
            sql<{ readonly json: string }>`
            SELECT bot_json AS json FROM silan_bots
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              ${input.includeArchived ? sql`` : sql`AND lifecycle != 'archived'`}
            ORDER BY sort_order ASC, created_at ASC, bot_id ASC
          `,
            readCategories(owner),
            sql<{ readonly json: string }>`
            SELECT group_json AS json FROM silan_bot_groups
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              ${input.includeArchived ? sql`` : sql`AND lifecycle = 'active'`}
            ORDER BY updated_at DESC, group_id ASC
          `,
            sql<{
              readonly projectId: ProjectId;
              readonly revision: SilanRevision;
              readonly leadKind: "silan" | "bot";
              readonly leadBotId: SilanBotId | null;
              readonly rulesNoteId: SilanWorkObjectId | null;
              readonly updatedAt: string;
            }>`
            SELECT project_id AS projectId, revision, lead_kind AS leadKind,
              lead_bot_id AS leadBotId, rules_note_id AS rulesNoteId, updated_at AS updatedAt
            FROM silan_project_governance
            WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
            ORDER BY project_id ASC
          `,
            sql<{ readonly json: string }>`
            SELECT membership_json AS json FROM silan_bot_project_memberships
            WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
            ORDER BY project_id ASC, bot_id ASC
          `,
            sql<{
              readonly spaceId: SilanSpaceId;
              readonly revision: SilanRevision;
              readonly leadKind: "silan" | "bot";
              readonly leadBotId: SilanBotId | null;
              readonly rulesNoteId: SilanWorkObjectId | null;
              readonly updatedAt: string;
            }>`
            SELECT space_id AS spaceId, revision, lead_kind AS leadKind,
              lead_bot_id AS leadBotId, rules_note_id AS rulesNoteId, updated_at AS updatedAt
            FROM silan_space_governance
            WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
            ORDER BY space_id ASC
          `,
            sql<{ readonly json: string }>`
            SELECT membership_json AS json FROM silan_space_bot_memberships
            WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
            ORDER BY space_id ASC, bot_id ASC
          `,
            sql<{ readonly status: ThreadStatus; readonly json: string }>`
            SELECT status, assignment_json AS json FROM silan_bot_threads
            WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
            ORDER BY updated_at DESC LIMIT 128
          `,
            readAllRunnerOverrides(owner),
            sql<{ readonly json: string }>`
            SELECT decision_json AS json FROM silan_bot_decisions
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND verdict = 'pendingUser'
            ORDER BY created_at DESC LIMIT 64
          `,
            readActiveWorks(owner, nowMs),
            readProjectTitles(),
            sql<{ readonly sequence: number }>`
            SELECT event_sequence AS sequence FROM silan_scope_states
            WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
          `,
          ]);

          const bots = botRows
            .map(({ json }) => decodeBot(json))
            .toSorted((a, b) => {
              if (a.pinnedAt !== null && b.pinnedAt === null) return -1;
              if (a.pinnedAt === null && b.pinnedAt !== null) return 1;
              if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
              return a.createdAt.localeCompare(b.createdAt);
            });

          const memberships = membershipRows.map(({ json }) => decodeMembership(json));
          const membershipsByBot = new Map<SilanBotId, SilanBotProjectMembership[]>();
          const membershipsByProject = new Map<ProjectId, SilanBotProjectMembership[]>();
          for (const membership of memberships) {
            const botList = membershipsByBot.get(membership.botId) ?? [];
            botList.push(membership);
            membershipsByBot.set(membership.botId, botList);
            const projList = membershipsByProject.get(membership.projectId) ?? [];
            projList.push(membership);
            membershipsByProject.set(membership.projectId, projList);
          }

          const spaceMemberships = spaceMembershipRows.map(({ json }) =>
            decodeSpaceMembership(json),
          );
          const spaceMembershipsByBot = new Map<SilanBotId, SilanBotSpaceMembership[]>();
          const spaceMembershipsBySpace = new Map<SilanSpaceId, SilanBotSpaceMembership[]>();
          for (const membership of spaceMemberships) {
            const botList = spaceMembershipsByBot.get(membership.botId) ?? [];
            botList.push(membership);
            spaceMembershipsByBot.set(membership.botId, botList);
            const spaceList = spaceMembershipsBySpace.get(membership.spaceId) ?? [];
            spaceList.push(membership);
            spaceMembershipsBySpace.set(membership.spaceId, spaceList);
          }

          const trackedThreads: TrackedBotThreadState[] = threadRows.map((row) => ({
            status: row.status,
            assignment: decodeAssignment(row.json),
          }));
          const pendingDecisions = decisionRows.map(({ json }) => decodeDecision(json));

          const rosterEntries: SilanBotRosterEntry[] = bots.map((bot) => ({
            ...bot,
            activity: deriveBotLiveActivity({
              bot,
              threads: trackedThreads,
              pendingDecisions,
              works,
              projectTitles,
            }),
            memberships: membershipsByBot.get(bot.id) ?? [],
            spaceMemberships: spaceMembershipsByBot.get(bot.id) ?? [],
          }));

          const govProjectIds = new Set<ProjectId>([
            ...govRows.map(({ projectId }) => projectId),
            ...membershipsByProject.keys(),
          ]);
          const govByProject = new Map(govRows.map((row) => [row.projectId, row]));
          const projectGovernance: SilanProjectGovernanceSummary[] = Array.from(govProjectIds)
            .toSorted()
            .map((projectId) => {
              const row = govByProject.get(projectId);
              const lead =
                row?.leadKind === "bot" && row.leadBotId !== null
                  ? { kind: "bot" as const, botId: row.leadBotId }
                  : { kind: "silan" as const };
              return {
                environmentId: owner.environmentId,
                ownerScope: owner.ownerScope,
                projectId,
                revision: row?.revision ?? SilanRevision.make(1),
                lead,
                rulesNoteId: row?.rulesNoteId ?? null,
                updatedAt: row?.updatedAt ?? now,
                memberships: membershipsByProject.get(projectId) ?? [],
              };
            });

          const govSpaceIds = new Set<SilanSpaceId>([
            ...spaceGovRows.map(({ spaceId }) => spaceId),
            ...spaceMembershipsBySpace.keys(),
          ]);
          const govBySpace = new Map(spaceGovRows.map((row) => [row.spaceId, row]));
          const spaceGovernance: SilanSpaceGovernanceSummary[] = Array.from(govSpaceIds)
            .toSorted()
            .map((spaceId) => {
              const row = govBySpace.get(spaceId);
              const lead =
                row?.leadKind === "bot" && row.leadBotId !== null
                  ? { kind: "bot" as const, botId: row.leadBotId }
                  : { kind: "silan" as const };
              return {
                environmentId: owner.environmentId,
                ownerScope: owner.ownerScope,
                spaceId,
                revision: row?.revision ?? SilanRevision.make(1),
                lead,
                rulesNoteId: row?.rulesNoteId ?? null,
                updatedAt: row?.updatedAt ?? now,
                memberships: spaceMembershipsBySpace.get(spaceId) ?? [],
              };
            });

          return {
            bots: rosterEntries,
            categories,
            groups: groupRows.map(({ json }) => decodeGroup(json)),
            projectGovernance,
            spaceGovernance,
            threadAssignments: trackedThreads.map(({ assignment }) => assignment),
            runnerOverrides,
            pendingDecisions,
            sequence: seqRows[0]?.sequence ?? 0,
          };
        }),
      )
      .pipe(Effect.catchTags({ SqlError: Effect.die }));
  });

  const listTemplates = Effect.fn("SilanBotService.listTemplates")(function* (
    authorize: Authorize,
  ): Effect.fn.Return<SilanListBotTemplatesResult, SilanAccessDeniedError> {
    yield* authorize;
    return { templates: SILAN_BOT_TEMPLATES };
  });

  const mutateBot = Effect.fn("SilanBotService.mutateBot")(
    function* (authorize: Authorize, input: SilanMutateBotInput, notify: PublishBotEvent) {
      const prepare = Effect.gen(function* (): Effect.fn.Return<
        { readonly runner: SilanBotRunner | undefined },
        SilanBotError | SilanAccessDeniedError
      > {
        const owner = yield* authorize;
        const { change } = input;
        if (change.action === "create") {
          if (change.defaultRunner !== undefined) {
            yield* validateReadyRunner(change.defaultRunner);
            return { runner: change.defaultRunner };
          }
          const picked = yield* selectDefaultBotRunner();
          if (!picked) return yield* fail("providerUnavailable");
          return { runner: picked };
        } else if (change.action === "acceptProposal") {
          const currentRow = yield* readBotRow(owner, change.botId).pipe(
            Effect.catchTags({ SqlError: sqlFailed }),
          );
          if (currentRow) {
            yield* validateReadyRunner(change.defaultRunner ?? currentRow.bot.defaultRunner);
          }
        } else if (change.action === "update" && change.defaultRunner !== undefined) {
          const currentRow = yield* readBotRow(owner, change.botId).pipe(
            Effect.catchTags({ SqlError: sqlFailed }),
          );
          if (
            currentRow &&
            (change.defaultRunner.instanceId !== currentRow.bot.defaultRunner.instanceId ||
              change.defaultRunner.model !== currentRow.bot.defaultRunner.model)
          ) {
            yield* validateReadyRunner(change.defaultRunner);
          }
        }
        return { runner: undefined };
      });

      const switchedIdleThreads: Array<{
        readonly threadId: ThreadId;
        readonly runner: SilanBotRunner;
      }> = [];

      const committed = yield* store.commitBotCommand({
        authorize,
        operation: "mutateBot",
        commandId: input.commandId,
        fingerprint: [stableStringify(input.change)],
        codec: mutateBotReceiptCodec,
        revisionOf: ({ bot }) => bot.revision,
        prepare,
        mutate: Effect.fn("SilanBotService.mutateBot.apply")(
          function* (owner, now, preparedEffect) {
            const prepared = yield* preparedEffect;
            const preparedRunner = prepared?.runner;
            yield* ensureScopeState(owner, now);
            const { change } = input;

            if (change.action === "create" || change.action === "propose") {
              const id =
                change.botId ??
                SilanBotId.make(`bot_${(yield* random.uuidV4()).replaceAll("-", "").slice(0, 16)}`);
              const existing = yield* readBotRow(owner, id);
              if (existing) return yield* fail("invalidTransition");
              const tenancy = change.tenancy ?? "permanent";
              const boundSpaceId = change.spaceId ?? null;
              if (tenancy === "permanent" && boundSpaceId !== null) {
                return yield* fail("invalidTransition");
              }
              if (boundSpaceId !== null) {
                yield* requireSpaceExists(owner, boundSpaceId);
              }
              if (tenancy !== "temporary" && change.categoryId) {
                const cats = yield* readCategories(owner);
                if (!cats.some((cat) => cat.id === change.categoryId)) {
                  return yield* fail("categoryNotFound");
                }
              }
              const resolvedRunner =
                change.action === "create"
                  ? (change.defaultRunner ?? preparedRunner)
                  : change.defaultRunner;
              if (!resolvedRunner) return yield* fail("providerUnavailable");
              const botsMap = yield* readBotsMap(owner);
              const reportsTo = change.reportsTo ?? { kind: "silan" as const };
              if (!evaluateOrgChain({ id, reportsTo }, botsMap).healthy) {
                return yield* fail("invalidOrgChain");
              }

              let createdSkillNoteId: SilanWorkObjectId | undefined;
              let skillNoteId = change.skillNoteId ?? null;
              if (
                change.action === "create" &&
                skillNoteId === null &&
                change.createSkillNote !== false
              ) {
                createdSkillNoteId = yield* createLinkedNote(
                  owner,
                  `${input.commandId}:${id}:skill`,
                  `${change.name} · 它的本事`,
                  change.instructions || change.summary,
                );
                skillNoteId = createdSkillNoteId;
              } else if (skillNoteId !== null) {
                const pinned = yield* notes.pinReference(owner, {
                  kind: "note",
                  objectId: skillNoteId,
                });
                if (pinned === undefined) return yield* fail("noteNotFound");
              }

              const defaultSeed = pickDefaultBotAvatarSeed({
                name: change.name,
                summary: change.summary,
                existingBots: botsMap.values(),
              });
              const bot: SilanBot = {
                id,
                environmentId: owner.environmentId,
                ownerScope: owner.ownerScope,
                revision: SilanRevision.make(1),
                name: change.name,
                avatar: change.avatar ?? { seed: defaultSeed },
                summary: change.summary,
                instructions: change.instructions ?? "",
                source: change.action === "propose" ? "silanRecruited" : "ownerCreated",
                tenancy,
                spaceId: boundSpaceId,
                ...(change.templateId === undefined ? {} : { templateId: change.templateId }),
                originText: change.originText ?? null,
                leaveAt: null,
                lifecycle: change.action === "propose" ? "proposed" : "active",
                holds: [],
                reportsTo,
                defaultRunner: resolvedRunner,
                budgetPolicy: change.budgetPolicy ?? {
                  maxConsecutiveFailures: SILAN_BOT_DEFAULT_MAX_FAILURES,
                },
                skillNoteId,
                categoryId: tenancy === "temporary" ? null : (change.categoryId ?? null),
                pinnedAt: null,
                sortOrder: Date.parse(now),
                proposal: change.action === "propose" ? change.proposal : null,
                createdAt: now,
                updatedAt: now,
              };
              yield* writeBotRow(bot, 0);

              const memberships: SilanBotProjectMembership[] = [];
              const spaceMemberships: SilanBotSpaceMembership[] = [];
              if (change.action === "create") {
                for (const patch of change.memberships ?? []) {
                  memberships.push(
                    yield* upsertMembershipRow(owner, patch.projectId, bot.id, patch, "user", now),
                  );
                }
                const grantedSpaces = new Set<SilanSpaceId>();
                for (const patch of change.spaceMemberships ?? []) {
                  if (grantedSpaces.has(patch.spaceId)) {
                    return yield* fail("duplicateSpaceMembership");
                  }
                  if (boundSpaceId !== null && patch.spaceId !== boundSpaceId) {
                    return yield* fail("crossSpaceForbidden");
                  }
                  yield* requireSpaceExists(owner, patch.spaceId);
                  spaceMemberships.push(
                    yield* upsertSpaceMembershipRow(
                      owner,
                      patch.spaceId,
                      bot.id,
                      patch,
                      "user",
                      now,
                    ),
                  );
                  grantedSpaces.add(patch.spaceId);
                }
                if (boundSpaceId !== null && !grantedSpaces.has(boundSpaceId)) {
                  spaceMemberships.push(
                    yield* upsertSpaceMembershipRow(
                      owner,
                      boundSpaceId,
                      bot.id,
                      { role: "member" },
                      "user",
                      now,
                    ),
                  );
                }
              }
              return {
                bot,
                memberships,
                spaceMemberships,
                ...(createdSkillNoteId === undefined ? {} : { createdSkillNoteId }),
              };
            }

            const currentRow = yield* readBotRow(owner, change.botId);
            if (!currentRow) return yield* fail("notFound");
            const { bot: current, consecutiveFailures } = currentRow;
            if (current.revision !== change.expectedRevision) {
              return yield* fail("revisionConflict");
            }

            switch (change.action) {
              case "acceptProposal": {
                if (current.lifecycle !== "proposed") return yield* fail("invalidTransition");
                const tenancy = change.tenancy ?? current.tenancy;
                const boundSpaceId =
                  tenancy === "permanent"
                    ? null
                    : change.spaceId !== undefined
                      ? change.spaceId
                      : (current.spaceId ?? null);
                if (boundSpaceId !== null) {
                  yield* requireSpaceExists(owner, boundSpaceId);
                }
                if (tenancy !== "temporary" && change.categoryId) {
                  const cats = yield* readCategories(owner);
                  if (!cats.some((cat) => cat.id === change.categoryId)) {
                    return yield* fail("categoryNotFound");
                  }
                }
                const name = change.name ?? current.name;
                const summary = change.summary ?? current.summary;
                const instructions = change.instructions ?? current.instructions;
                let createdSkillNoteId: SilanWorkObjectId | undefined;
                let skillNoteId = current.skillNoteId;
                if (skillNoteId === null) {
                  createdSkillNoteId = yield* createLinkedNote(
                    owner,
                    `${input.commandId}:${current.id}:skill`,
                    `${name} · 它的本事`,
                    instructions || summary,
                  );
                  skillNoteId = createdSkillNoteId;
                }
                const bot: SilanBot = {
                  ...current,
                  revision: nextRevision(current.revision),
                  name,
                  avatar: change.avatar ?? current.avatar,
                  summary,
                  instructions,
                  defaultRunner: change.defaultRunner ?? current.defaultRunner,
                  tenancy,
                  spaceId: boundSpaceId,
                  categoryId:
                    tenancy === "temporary"
                      ? null
                      : change.categoryId !== undefined
                        ? change.categoryId
                        : current.categoryId,
                  skillNoteId,
                  lifecycle: "active",
                  holds: [],
                  proposal:
                    current.proposal === null
                      ? null
                      : { ...current.proposal, decidedAt: now, decision: "accepted" },
                  updatedAt: now,
                };
                yield* writeBotRow(bot, 0);
                const patches =
                  change.memberships ??
                  (current.proposal?.suggestedMemberships ?? []).map((suggested) => ({
                    projectId: suggested.projectId,
                    role: suggested.role,
                    access: suggested.access,
                    maxHelpers: suggested.maxHelpers,
                  }));
                const memberships: SilanBotProjectMembership[] = [];
                for (const patch of patches) {
                  memberships.push(
                    yield* upsertMembershipRow(owner, patch.projectId, bot.id, patch, "user", now),
                  );
                }
                const spacePatches =
                  change.spaceMemberships ??
                  (current.proposal?.suggestedSpaceMemberships ?? []).map((suggested) => ({
                    spaceId: suggested.spaceId,
                    role: suggested.role,
                    access: suggested.access,
                    maxHelpers: suggested.maxHelpers,
                  }));
                const spaceMemberships: SilanBotSpaceMembership[] = [];
                const grantedSpaces = new Set<SilanSpaceId>();
                for (const patch of spacePatches) {
                  if (grantedSpaces.has(patch.spaceId)) {
                    return yield* fail("duplicateSpaceMembership");
                  }
                  if (boundSpaceId !== null && patch.spaceId !== boundSpaceId) {
                    return yield* fail("crossSpaceForbidden");
                  }
                  yield* requireSpaceExists(owner, patch.spaceId);
                  spaceMemberships.push(
                    yield* upsertSpaceMembershipRow(
                      owner,
                      patch.spaceId,
                      bot.id,
                      patch,
                      "user",
                      now,
                    ),
                  );
                  grantedSpaces.add(patch.spaceId);
                }
                if (boundSpaceId !== null && !grantedSpaces.has(boundSpaceId)) {
                  spaceMemberships.push(
                    yield* upsertSpaceMembershipRow(
                      owner,
                      boundSpaceId,
                      bot.id,
                      { role: "member" },
                      "user",
                      now,
                    ),
                  );
                }
                return {
                  bot,
                  memberships,
                  spaceMemberships,
                  ...(createdSkillNoteId === undefined ? {} : { createdSkillNoteId }),
                };
              }
              case "rejectProposal": {
                if (current.lifecycle !== "proposed") return yield* fail("invalidTransition");
                const bot: SilanBot = {
                  ...current,
                  revision: nextRevision(current.revision),
                  lifecycle: "archived",
                  proposal:
                    current.proposal === null
                      ? null
                      : { ...current.proposal, decidedAt: now, decision: "rejected" },
                  updatedAt: now,
                };
                yield* writeBotRow(bot, consecutiveFailures);
                return {
                  bot,
                  memberships: yield* readMembershipsForBot(owner, bot.id),
                  spaceMemberships: yield* readSpaceMembershipsForBot(owner, bot.id),
                };
              }
              case "update": {
                const reportsTo = change.reportsTo ?? current.reportsTo;
                if (change.reportsTo !== undefined) {
                  const botsMap = yield* readBotsMap(owner);
                  botsMap.set(current.id, { ...current, reportsTo });
                  if (!evaluateOrgChain({ id: current.id, reportsTo }, botsMap).healthy) {
                    return yield* fail("invalidOrgChain");
                  }
                }
                let createdSkillNoteId: SilanWorkObjectId | undefined;
                let skillNoteId =
                  change.skillNoteId !== undefined ? change.skillNoteId : current.skillNoteId;
                if (skillNoteId !== null && change.skillNoteId !== undefined) {
                  const pinned = yield* notes.pinReference(owner, {
                    kind: "note",
                    objectId: skillNoteId,
                  });
                  if (pinned === undefined) return yield* fail("noteNotFound");
                }
                if (change.ensureSkillNote && skillNoteId === null) {
                  createdSkillNoteId = yield* createLinkedNote(
                    owner,
                    `${input.commandId}:${current.id}:skill`,
                    `${change.name ?? current.name} · 它的本事`,
                    change.instructions ?? current.instructions,
                  );
                  skillNoteId = createdSkillNoteId;
                }
                const bot: SilanBot = {
                  ...current,
                  revision: nextRevision(current.revision),
                  name: change.name ?? current.name,
                  avatar: change.avatar ?? current.avatar,
                  summary: change.summary ?? current.summary,
                  instructions: change.instructions ?? current.instructions,
                  defaultRunner: change.defaultRunner ?? current.defaultRunner,
                  budgetPolicy: change.budgetPolicy ?? current.budgetPolicy,
                  reportsTo,
                  skillNoteId,
                  pinnedAt:
                    change.pinned === undefined
                      ? current.pinnedAt
                      : change.pinned
                        ? (current.pinnedAt ?? now)
                        : null,
                  updatedAt: now,
                };
                yield* writeBotRow(bot, consecutiveFailures);
                const defaultRunnerChanged =
                  change.defaultRunner !== undefined &&
                  (change.defaultRunner.instanceId !== current.defaultRunner.instanceId ||
                    change.defaultRunner.model !== current.defaultRunner.model);
                if (defaultRunnerChanged) {
                  const idleRows = yield* sql<{
                    readonly threadId: ThreadId;
                    readonly groupId: SilanBotGroupId | null;
                    readonly conversationId: SilanConversationId | null;
                    readonly json: string;
                  }>`
                  SELECT thread_id AS threadId, group_id AS groupId,
                    conversation_id AS conversationId, assignment_json AS json
                  FROM silan_bot_threads
                  WHERE environment_id = ${owner.environmentId}
                    AND owner_scope = ${owner.ownerScope}
                    AND bot_id = ${bot.id}
                    AND work_id IS NULL
                    AND status NOT IN ('starting', 'running', 'needsYou')
                `;
                  for (const row of idleRows) {
                    const effectiveRunner = yield* resolveScopedBotRunner(owner, bot, {
                      groupId: row.groupId,
                      conversationId: row.conversationId,
                    });
                    const existingAssignment = decodeAssignment(row.json);
                    if (
                      existingAssignment.runner?.instanceId === effectiveRunner.instanceId &&
                      existingAssignment.runner?.model === effectiveRunner.model
                    ) {
                      continue;
                    }
                    const updatedAssignment: SilanBotThreadAssignment = {
                      ...existingAssignment,
                      runner: effectiveRunner,
                      updatedAt: now,
                    };
                    yield* sql`
                    UPDATE silan_bot_threads
                    SET assignment_json = ${encodeAssignment(updatedAssignment)}, updated_at = ${now}
                    WHERE environment_id = ${owner.environmentId}
                      AND owner_scope = ${owner.ownerScope}
                      AND thread_id = ${row.threadId}
                  `;
                    switchedIdleThreads.push({ threadId: row.threadId, runner: effectiveRunner });
                  }
                }
                return {
                  bot,
                  memberships: yield* readMembershipsForBot(owner, bot.id),
                  spaceMemberships: yield* readSpaceMembershipsForBot(owner, bot.id),
                  ...(createdSkillNoteId === undefined ? {} : { createdSkillNoteId }),
                };
              }
              case "keepTemporary": {
                if (current.lifecycle === "archived") return yield* fail("invalidTransition");
                if (change.categoryId) {
                  const cats = yield* readCategories(owner);
                  if (!cats.some((cat) => cat.id === change.categoryId)) {
                    return yield* fail("categoryNotFound");
                  }
                }
                const bot: SilanBot = {
                  ...current,
                  revision: nextRevision(current.revision),
                  name: change.name ?? current.name,
                  summary: change.summary ?? current.summary,
                  tenancy: "permanent",
                  spaceId: null,
                  leaveAt: null,
                  categoryId:
                    change.categoryId !== undefined ? change.categoryId : current.categoryId,
                  updatedAt: now,
                };
                yield* writeBotRow(bot, consecutiveFailures);
                return {
                  bot,
                  memberships: yield* readMembershipsForBot(owner, bot.id),
                  spaceMemberships: yield* readSpaceMembershipsForBot(owner, bot.id),
                };
              }
              case "pause": {
                if (current.lifecycle !== "active" && current.lifecycle !== "paused") {
                  return yield* fail("invalidTransition");
                }
                const hold: SilanBotHold = {
                  reason: "manual",
                  at: now,
                  ...(change.detail === undefined ? {} : { detail: change.detail }),
                };
                const holds = [
                  ...current.holds.filter((existing) => existing.reason !== "manual"),
                  hold,
                ].slice(-8);
                const bot: SilanBot = {
                  ...current,
                  revision: nextRevision(current.revision),
                  lifecycle: "paused",
                  holds,
                  updatedAt: now,
                };
                yield* writeBotRow(bot, consecutiveFailures);
                return {
                  bot,
                  memberships: yield* readMembershipsForBot(owner, bot.id),
                  spaceMemberships: yield* readSpaceMembershipsForBot(owner, bot.id),
                };
              }
              case "resume": {
                if (current.lifecycle !== "paused") return yield* fail("invalidTransition");
                const bot: SilanBot = {
                  ...current,
                  revision: nextRevision(current.revision),
                  lifecycle: "active",
                  holds: [],
                  updatedAt: now,
                };
                yield* writeBotRow(bot, 0);
                return {
                  bot,
                  memberships: yield* readMembershipsForBot(owner, bot.id),
                  spaceMemberships: yield* readSpaceMembershipsForBot(owner, bot.id),
                };
              }
              case "archive": {
                const bot: SilanBot = {
                  ...current,
                  revision: nextRevision(current.revision),
                  lifecycle: "archived",
                  updatedAt: now,
                };
                yield* writeBotRow(bot, consecutiveFailures);
                yield* sql`
                DELETE FROM silan_bot_runner_overrides
                WHERE environment_id = ${owner.environmentId}
                  AND owner_scope = ${owner.ownerScope}
                  AND bot_id = ${current.id}
              `;
                return {
                  bot,
                  memberships: yield* readMembershipsForBot(owner, bot.id),
                  spaceMemberships: yield* readSpaceMembershipsForBot(owner, bot.id),
                };
              }
              case "reorder": {
                if (change.categoryId !== null) {
                  const cats = yield* readCategories(owner);
                  if (!cats.some((cat) => cat.id === change.categoryId)) {
                    return yield* fail("categoryNotFound");
                  }
                }
                const bot: SilanBot = {
                  ...current,
                  revision: nextRevision(current.revision),
                  categoryId: current.tenancy === "temporary" ? null : change.categoryId,
                  sortOrder: change.sortOrder,
                  pinnedAt:
                    change.pinned === undefined
                      ? current.pinnedAt
                      : change.pinned
                        ? (current.pinnedAt ?? now)
                        : null,
                  updatedAt: now,
                };
                yield* writeBotRow(bot, consecutiveFailures);
                return {
                  bot,
                  memberships: yield* readMembershipsForBot(owner, bot.id),
                  spaceMemberships: yield* readSpaceMembershipsForBot(owner, bot.id),
                };
              }
            }
          },
        ),
      });
      if (!committed.replayed) {
        if (orchestrator && switchedIdleThreads.length > 0) {
          for (const { threadId, runner } of switchedIdleThreads) {
            yield* orchestrator
              .dispatch({
                type: "thread.model-selection.set",
                commandId: CommandId.make(
                  `silan-bot:default-runner:${input.commandId}:${threadId}`,
                ),
                threadId,
                modelSelection: {
                  instanceId: runner.instanceId,
                  model: runner.model,
                },
              })
              .pipe(Effect.ignore);
          }
        }
        yield* notify({
          type: "botsChanged",
          environmentId: committed.result.receipt.environmentId,
          ownerScope: committed.result.receipt.targetScope,
          sequence: committed.sequence,
          botIds: [committed.result.bot.id],
        });
      }
      return committed.result;
    },
    Effect.catchTags({ SqlError: sqlFailed }),
  );

  const mutateCategory = Effect.fn("SilanBotService.mutateCategory")(
    function* (authorize: Authorize, input: SilanMutateBotCategoryInput, notify: PublishBotEvent) {
      const committed = yield* store.commitBotCommand({
        authorize,
        operation: "mutateBotCategory",
        commandId: input.commandId,
        fingerprint: [stableStringify(input.change)],
        codec: mutateCategoryReceiptCodec,
        revisionOf: ({ categories }) => categories[0]?.revision ?? SilanRevision.make(1),
        mutate: Effect.fn("SilanBotService.mutateCategory.apply")(function* (owner, now) {
          yield* ensureScopeState(owner, now);
          const { change } = input;
          if (change.action === "create") {
            const id =
              change.categoryId ??
              SilanBotCategoryId.make(
                `cat_${(yield* random.uuidV4()).replaceAll("-", "").slice(0, 16)}`,
              );
            const existing = yield* readCategories(owner);
            if (existing.some((cat) => cat.id === id)) return yield* fail("invalidTransition");
            const sortOrder = change.sortOrder ?? (existing.at(-1)?.sortOrder ?? 0) + 100;
            yield* sql`
                INSERT INTO silan_bot_categories (
                  environment_id, owner_scope, category_id, revision, name, sort_order, collapsed,
                  created_at, updated_at
                ) VALUES (
                  ${owner.environmentId}, ${owner.ownerScope}, ${id}, 1, ${change.name},
                  ${sortOrder}, 0, ${now}, ${now}
                )
              `;
            return { categories: yield* readCategories(owner) };
          }
          const existing = (yield* readCategories(owner)).find(
            (cat) => cat.id === change.categoryId,
          );
          if (!existing) return yield* fail("categoryNotFound");
          if (existing.revision !== change.expectedRevision) {
            return yield* fail("revisionConflict");
          }
          const rev = nextRevision(existing.revision);
          switch (change.action) {
            case "rename":
              yield* sql`
                  UPDATE silan_bot_categories
                  SET revision = ${rev}, name = ${change.name}, updated_at = ${now}
                  WHERE environment_id = ${owner.environmentId}
                    AND owner_scope = ${owner.ownerScope}
                    AND category_id = ${change.categoryId}
                `;
              break;
            case "reorder":
              yield* sql`
                  UPDATE silan_bot_categories
                  SET revision = ${rev}, sort_order = ${change.sortOrder}, updated_at = ${now}
                  WHERE environment_id = ${owner.environmentId}
                    AND owner_scope = ${owner.ownerScope}
                    AND category_id = ${change.categoryId}
                `;
              break;
            case "setCollapsed":
              yield* sql`
                  UPDATE silan_bot_categories
                  SET revision = ${rev}, collapsed = ${change.collapsed ? 1 : 0}, updated_at = ${now}
                  WHERE environment_id = ${owner.environmentId}
                    AND owner_scope = ${owner.ownerScope}
                    AND category_id = ${change.categoryId}
                `;
              break;
            case "delete": {
              const affectedBots = yield* sql<{
                readonly json: string;
                readonly consecutiveFailures: number;
              }>`
                  SELECT bot_json AS json, consecutive_failures AS consecutiveFailures
                  FROM silan_bots
                  WHERE environment_id = ${owner.environmentId}
                    AND owner_scope = ${owner.ownerScope}
                    AND category_id = ${change.categoryId}
                `;
              for (const row of affectedBots) {
                const bot = decodeBot(row.json);
                yield* writeBotRow(
                  {
                    ...bot,
                    categoryId: null,
                    revision: nextRevision(bot.revision),
                    updatedAt: now,
                  },
                  row.consecutiveFailures,
                );
              }
              yield* sql`
                  DELETE FROM silan_bot_categories
                  WHERE environment_id = ${owner.environmentId}
                    AND owner_scope = ${owner.ownerScope}
                    AND category_id = ${change.categoryId}
                `;
              break;
            }
          }
          return { categories: yield* readCategories(owner) };
        }),
      });
      if (!committed.replayed) {
        yield* notify({
          type: "botsChanged",
          environmentId: committed.result.receipt.environmentId,
          ownerScope: committed.result.receipt.targetScope,
          sequence: committed.sequence,
        });
      }
      return committed.result;
    },
    Effect.catchTags({ SqlError: sqlFailed }),
  );

  const setProjectGovernance = Effect.fn("SilanBotService.setProjectGovernance")(
    function* (
      authorize: Authorize,
      input: SilanSetProjectGovernanceInput,
      notify: PublishBotEvent,
    ) {
      const committed = yield* store.commitBotCommand({
        authorize,
        operation: "setProjectGovernance",
        commandId: input.commandId,
        fingerprint: [
          input.projectId,
          input.expectedRevision ?? null,
          stableStringify(input.lead ?? null),
          input.rulesNoteId ?? null,
          input.ensureRulesNote ?? false,
          stableStringify(input.memberships ?? []),
        ],
        codec: setProjectGovReceiptCodec,
        revisionOf: ({ governance }) => governance.revision,
        mutate: Effect.fn("SilanBotService.setProjectGovernance.apply")(function* (owner, now) {
          yield* ensureScopeState(owner, now);
          const [existing] = yield* sql<{
            readonly revision: SilanRevision;
            readonly leadKind: "silan" | "bot";
            readonly leadBotId: SilanBotId | null;
            readonly rulesNoteId: SilanWorkObjectId | null;
          }>`
              SELECT revision, lead_kind AS leadKind, lead_bot_id AS leadBotId,
                rules_note_id AS rulesNoteId
              FROM silan_project_governance
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND project_id = ${input.projectId}
            `;
          if (
            input.expectedRevision !== undefined &&
            existing !== undefined &&
            existing.revision !== input.expectedRevision
          ) {
            return yield* fail("revisionConflict");
          }
          const nextLead =
            input.lead ??
            (existing?.leadKind === "bot" && existing.leadBotId !== null
              ? { kind: "bot" as const, botId: existing.leadBotId }
              : { kind: "silan" as const });

          if (nextLead.kind === "bot") {
            const leadRow = yield* readBotRow(owner, nextLead.botId);
            if (!leadRow) return yield* fail("notFound");
            if (leadRow.bot.lifecycle === "archived" || leadRow.bot.tenancy === "temporary") {
              return yield* fail("roleForbidden");
            }
          }

          let createdRulesNoteId: SilanWorkObjectId | undefined;
          let rulesNoteId =
            input.rulesNoteId !== undefined ? input.rulesNoteId : (existing?.rulesNoteId ?? null);
          if (rulesNoteId !== null && input.rulesNoteId !== undefined) {
            const pinned = yield* notes.pinReference(owner, {
              kind: "note",
              objectId: rulesNoteId,
            });
            if (pinned === undefined) return yield* fail("noteNotFound");
          }
          if (input.ensureRulesNote && rulesNoteId === null) {
            const titles = yield* readProjectTitles();
            const projectTitle = titles.get(input.projectId) ?? input.projectId;
            createdRulesNoteId = yield* createLinkedNote(
              owner,
              `${input.commandId}:${input.projectId}:rules`,
              `${projectTitle} · 规则和记录`,
            );
            rulesNoteId = createdRulesNoteId;
          }

          const revision = existing ? nextRevision(existing.revision) : SilanRevision.make(1);
          yield* sql`
              INSERT INTO silan_project_governance (
                environment_id, owner_scope, project_id, revision, lead_kind, lead_bot_id,
                rules_note_id, updated_at
              ) VALUES (
                ${owner.environmentId}, ${owner.ownerScope}, ${input.projectId}, ${revision},
                ${nextLead.kind}, ${nextLead.kind === "bot" ? nextLead.botId : null},
                ${rulesNoteId}, ${now}
              )
              ON CONFLICT (environment_id, owner_scope, project_id) DO UPDATE SET
                revision = excluded.revision,
                lead_kind = excluded.lead_kind,
                lead_bot_id = excluded.lead_bot_id,
                rules_note_id = excluded.rules_note_id,
                updated_at = excluded.updated_at
            `;

          for (const mutation of input.memberships ?? []) {
            if (mutation.operation === "remove") {
              yield* sql`
                  DELETE FROM silan_bot_project_memberships
                  WHERE environment_id = ${owner.environmentId}
                    AND owner_scope = ${owner.ownerScope}
                    AND project_id = ${input.projectId}
                    AND bot_id = ${mutation.botId}
                `;
            } else {
              const botRow = yield* readBotRow(owner, mutation.botId);
              if (!botRow) return yield* fail("notFound");
              yield* upsertMembershipRow(
                owner,
                input.projectId,
                mutation.botId,
                mutation,
                "user",
                now,
              );
            }
          }

          // A Bot designated as project lead automatically holds lead membership in the project.
          if (nextLead.kind === "bot") {
            const currentLeadMembership = yield* readMembership(
              owner,
              input.projectId,
              nextLead.botId,
            );
            if (!currentLeadMembership || currentLeadMembership.role !== "lead") {
              yield* upsertMembershipRow(
                owner,
                input.projectId,
                nextLead.botId,
                {
                  role: "lead",
                  ...(currentLeadMembership
                    ? {
                        access:
                          currentLeadMembership.access === "readOnly"
                            ? "workspaceWrite"
                            : currentLeadMembership.access,
                        maxHelpers: Math.max(currentLeadMembership.maxHelpers, 4),
                        allowedActions: currentLeadMembership.allowedActions,
                      }
                    : {}),
                },
                "user",
                now,
              );
            }
          }

          const memberRows = yield* sql<{ readonly json: string }>`
              SELECT membership_json AS json FROM silan_bot_project_memberships
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND project_id = ${input.projectId}
              ORDER BY bot_id ASC
            `;
          const governance: SilanProjectGovernanceSummary = {
            environmentId: owner.environmentId,
            ownerScope: owner.ownerScope,
            projectId: input.projectId,
            revision,
            lead: nextLead,
            rulesNoteId,
            updatedAt: now,
            memberships: memberRows.map(({ json }) => decodeMembership(json)),
          };
          return {
            governance,
            ...(createdRulesNoteId === undefined ? {} : { createdRulesNoteId }),
          };
        }),
      });
      if (!committed.replayed) {
        yield* notify({
          type: "botsChanged",
          environmentId: committed.result.receipt.environmentId,
          ownerScope: committed.result.receipt.targetScope,
          sequence: committed.sequence,
        });
      }
      return committed.result;
    },
    Effect.catchTags({ SqlError: sqlFailed }),
  );

  const setSpaceGovernance = Effect.fn("SilanBotService.setSpaceGovernance")(
    function* (authorize: Authorize, input: SilanSetSpaceGovernanceInput, notify: PublishBotEvent) {
      const committed = yield* store.commitBotCommand({
        authorize,
        operation: "setSpaceGovernance",
        commandId: input.commandId,
        fingerprint: [
          input.spaceId,
          input.expectedRevision ?? null,
          stableStringify(input.lead ?? null),
          input.rulesNoteId ?? null,
          input.ensureRulesNote ?? false,
          stableStringify(input.memberships ?? []),
        ],
        codec: setSpaceGovReceiptCodec,
        revisionOf: ({ governance }) => governance.revision,
        mutate: Effect.fn("SilanBotService.setSpaceGovernance.apply")(function* (owner, now) {
          yield* ensureScopeState(owner, now);
          const space = yield* requireSpaceExists(owner, input.spaceId);
          const [existing] = yield* sql<{
            readonly revision: SilanRevision;
            readonly leadKind: "silan" | "bot";
            readonly leadBotId: SilanBotId | null;
            readonly rulesNoteId: SilanWorkObjectId | null;
          }>`
              SELECT revision, lead_kind AS leadKind, lead_bot_id AS leadBotId,
                rules_note_id AS rulesNoteId
              FROM silan_space_governance
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND space_id = ${input.spaceId}
            `;
          if (
            input.expectedRevision !== undefined &&
            existing !== undefined &&
            existing.revision !== input.expectedRevision
          ) {
            return yield* fail("revisionConflict");
          }
          const nextLead =
            input.lead ??
            (existing?.leadKind === "bot" && existing.leadBotId !== null
              ? { kind: "bot" as const, botId: existing.leadBotId }
              : { kind: "silan" as const });

          if (nextLead.kind === "bot") {
            const leadRow = yield* readBotRow(owner, nextLead.botId);
            if (!leadRow) return yield* fail("notFound");
            if (leadRow.bot.lifecycle === "archived" || leadRow.bot.tenancy === "temporary") {
              return yield* fail("roleForbidden");
            }
          }

          let createdRulesNoteId: SilanWorkObjectId | undefined;
          let rulesNoteId =
            input.rulesNoteId !== undefined ? input.rulesNoteId : (existing?.rulesNoteId ?? null);
          if (rulesNoteId !== null && input.rulesNoteId !== undefined) {
            const pinned = yield* notes.pinReference(owner, {
              kind: "note",
              objectId: rulesNoteId,
            });
            if (pinned === undefined) return yield* fail("noteNotFound");
          }
          if (input.ensureRulesNote && rulesNoteId === null) {
            createdRulesNoteId = yield* createLinkedNote(
              owner,
              `${input.commandId}:${input.spaceId}:rules`,
              `${space.title} · 规则和记录`,
              undefined,
              input.spaceId,
            );
            rulesNoteId = createdRulesNoteId;
          }

          const revision = existing ? nextRevision(existing.revision) : SilanRevision.make(1);
          yield* sql`
              INSERT INTO silan_space_governance (
                environment_id, owner_scope, space_id, revision, lead_kind, lead_bot_id,
                rules_note_id, updated_at
              ) VALUES (
                ${owner.environmentId}, ${owner.ownerScope}, ${input.spaceId}, ${revision},
                ${nextLead.kind}, ${nextLead.kind === "bot" ? nextLead.botId : null},
                ${rulesNoteId}, ${now}
              )
              ON CONFLICT (environment_id, owner_scope, space_id) DO UPDATE SET
                revision = excluded.revision,
                lead_kind = excluded.lead_kind,
                lead_bot_id = excluded.lead_bot_id,
                rules_note_id = excluded.rules_note_id,
                updated_at = excluded.updated_at
            `;

          for (const mutation of input.memberships ?? []) {
            if (mutation.operation === "remove") {
              yield* sql`
                  DELETE FROM silan_space_bot_memberships
                  WHERE environment_id = ${owner.environmentId}
                    AND owner_scope = ${owner.ownerScope}
                    AND space_id = ${input.spaceId}
                    AND bot_id = ${mutation.botId}
                `;
            } else {
              const botRow = yield* readBotRow(owner, mutation.botId);
              if (!botRow) return yield* fail("notFound");
              if (
                botRow.bot.tenancy === "temporary" &&
                botRow.bot.spaceId !== undefined &&
                botRow.bot.spaceId !== null &&
                botRow.bot.spaceId !== input.spaceId
              ) {
                return yield* fail("crossSpaceForbidden");
              }
              yield* upsertSpaceMembershipRow(
                owner,
                input.spaceId,
                mutation.botId,
                mutation,
                "user",
                now,
              );
            }
          }

          if (nextLead.kind === "bot") {
            const currentLeadMembership = yield* readSpaceMembership(
              owner,
              input.spaceId,
              nextLead.botId,
            );
            if (!currentLeadMembership || currentLeadMembership.role !== "lead") {
              yield* upsertSpaceMembershipRow(
                owner,
                input.spaceId,
                nextLead.botId,
                {
                  role: "lead",
                  ...(currentLeadMembership
                    ? {
                        access:
                          currentLeadMembership.access === "readOnly"
                            ? "workspaceWrite"
                            : currentLeadMembership.access,
                        maxHelpers: Math.max(currentLeadMembership.maxHelpers, 4),
                        allowedActions: currentLeadMembership.allowedActions,
                      }
                    : {}),
                },
                "user",
                now,
              );
            }
          }

          const memberRows = yield* sql<{ readonly json: string }>`
              SELECT membership_json AS json FROM silan_space_bot_memberships
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND space_id = ${input.spaceId}
              ORDER BY bot_id ASC
            `;
          const governance: SilanSpaceGovernanceSummary = {
            environmentId: owner.environmentId,
            ownerScope: owner.ownerScope,
            spaceId: input.spaceId,
            revision,
            lead: nextLead,
            rulesNoteId,
            updatedAt: now,
            memberships: memberRows.map(({ json }) => decodeSpaceMembership(json)),
          };
          return {
            governance,
            ...(createdRulesNoteId === undefined ? {} : { createdRulesNoteId }),
          };
        }),
      });
      if (!committed.replayed) {
        yield* notify({
          type: "botsChanged",
          environmentId: committed.result.receipt.environmentId,
          ownerScope: committed.result.receipt.targetScope,
          sequence: committed.sequence,
        });
      }
      return committed.result;
    },
    Effect.catchTags({ SqlError: sqlFailed }),
  );

  const isCrossSpaceTemporaryBot = (bot: SilanBot, targetSpaceId: SilanSpaceId | null): boolean =>
    bot.tenancy === "temporary" && bot.spaceId != null && bot.spaceId !== targetSpaceId;

  const mutateGroup = Effect.fn("SilanBotService.mutateGroup")(
    function* (authorize: Authorize, input: SilanMutateBotGroupInput, notify: PublishBotEvent) {
      let syncedConversation: SilanConversation | undefined;
      let syncedConversationSequence: number | undefined;
      const committed = yield* store.commitBotCommand({
        authorize,
        operation: "mutateBotGroup",
        commandId: input.commandId,
        fingerprint: [stableStringify(input.change)],
        codec: mutateGroupReceiptCodec,
        revisionOf: ({ group }) => group.revision,
        mutate: Effect.fn("SilanBotService.mutateGroup.apply")(function* (owner, now) {
          yield* ensureScopeState(owner, now);
          const { change } = input;
          const botsMap = yield* readBotsMap(owner);

          if (change.action === "create") {
            const targetSpaceId = change.spaceId ?? null;
            if (targetSpaceId !== null) {
              yield* requireSpaceExists(owner, targetSpaceId);
            }
            for (const member of change.members) {
              const found = botsMap.get(member.botId);
              if (!found) return yield* fail("notFound");
              if (isCrossSpaceTemporaryBot(found, targetSpaceId)) {
                return yield* fail("crossSpaceForbidden");
              }
            }
            const lead = change.lead ?? { kind: "silan" as const };
            if (lead.kind === "bot") {
              const foundLead = botsMap.get(lead.botId);
              if (!foundLead) return yield* fail("notFound");
              if (isCrossSpaceTemporaryBot(foundLead, targetSpaceId)) {
                return yield* fail("crossSpaceForbidden");
              }
            }
            const id =
              change.groupId ??
              SilanBotGroupId.make(
                `grp_${(yield* random.uuidV4()).replaceAll("-", "").slice(0, 16)}`,
              );
            const group: SilanBotGroup = {
              id,
              environmentId: owner.environmentId,
              ownerScope: owner.ownerScope,
              revision: SilanRevision.make(1),
              title: change.title,
              goal: change.goal ?? null,
              spaceId: targetSpaceId,
              projectId: change.projectId ?? null,
              conversationId: change.conversationId ?? null,
              lead,
              members: change.members,
              lifecycle: "active",
              createdAt: now,
              updatedAt: now,
            };
            yield* sql`
                INSERT INTO silan_bot_groups (
                  environment_id, owner_scope, group_id, revision, lifecycle, space_id, project_id,
                  conversation_id, group_json, created_at, updated_at
                ) VALUES (
                  ${owner.environmentId}, ${owner.ownerScope}, ${group.id}, ${group.revision},
                  ${group.lifecycle}, ${targetSpaceId}, ${group.projectId}, ${group.conversationId},
                  ${encodeGroup(group)}, ${now}, ${now}
                )
              `;
            return { group };
          }

          const [existingRow] = yield* sql<{ readonly json: string }>`
              SELECT group_json AS json FROM silan_bot_groups
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND group_id = ${change.groupId}
            `;
          if (!existingRow) return yield* fail("groupNotFound");
          const current = decodeGroup(existingRow.json);
          if (current.revision !== change.expectedRevision) {
            return yield* fail("revisionConflict");
          }

          if (change.action === "archive") {
            const group: SilanBotGroup = {
              ...current,
              revision: nextRevision(current.revision),
              lifecycle: "archived",
              updatedAt: now,
            };
            yield* sql`
                UPDATE silan_bot_groups
                SET revision = ${group.revision}, lifecycle = ${group.lifecycle},
                  group_json = ${encodeGroup(group)}, updated_at = ${now}
                WHERE environment_id = ${owner.environmentId}
                  AND owner_scope = ${owner.ownerScope}
                  AND group_id = ${group.id}
              `;
            return { group };
          }

          const nextSpaceId =
            change.spaceId !== undefined ? change.spaceId : (current.spaceId ?? null);
          if (change.spaceId !== undefined && change.spaceId !== null) {
            yield* requireSpaceExists(owner, change.spaceId);
          }
          if (change.conversationId !== undefined) {
            if (
              current.conversationId !== null &&
              current.conversationId !== change.conversationId
            ) {
              return yield* fail("invalidTransition");
            }
            yield* store
              .readConversation(owner, change.conversationId)
              .pipe(Effect.mapError(() => fail("notFound")));
          }
          const nextConversationId = change.conversationId ?? current.conversationId;
          if (change.members) {
            for (const member of change.members) {
              if (!botsMap.has(member.botId)) return yield* fail("notFound");
            }
          }
          if (change.lead?.kind === "bot" && !botsMap.has(change.lead.botId)) {
            return yield* fail("notFound");
          }
          const nextMembers = change.members ?? current.members;
          const nextLead = change.lead ?? current.lead;
          for (const member of nextMembers) {
            const found = botsMap.get(member.botId);
            if (found && isCrossSpaceTemporaryBot(found, nextSpaceId)) {
              return yield* fail("crossSpaceForbidden");
            }
          }
          if (nextLead.kind === "bot") {
            const foundLead = botsMap.get(nextLead.botId);
            if (foundLead && isCrossSpaceTemporaryBot(foundLead, nextSpaceId)) {
              return yield* fail("crossSpaceForbidden");
            }
          }
          const group: SilanBotGroup = {
            ...current,
            revision: nextRevision(current.revision),
            title: change.title ?? current.title,
            goal: change.goal !== undefined ? change.goal : current.goal,
            spaceId: nextSpaceId,
            conversationId: nextConversationId,
            lead: nextLead,
            members: nextMembers,
            updatedAt: now,
          };
          yield* sql`
              UPDATE silan_bot_groups
              SET revision = ${group.revision}, space_id = ${nextSpaceId},
                conversation_id = ${nextConversationId},
                group_json = ${encodeGroup(group)}, updated_at = ${now}
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND group_id = ${group.id}
            `;
          if (
            nextConversationId !== null &&
            (change.spaceId !== undefined || change.conversationId !== undefined)
          ) {
            const previousConv = yield* store
              .readConversation(owner, nextConversationId)
              .pipe(Effect.orElseSucceed(() => undefined));
            const updatedConv = yield* store.bindConversationSpaceInTx(
              owner,
              nextConversationId,
              nextSpaceId,
              now,
            );
            if (
              updatedConv !== undefined &&
              previousConv !== undefined &&
              (previousConv.spaceId ?? null) !== nextSpaceId
            ) {
              syncedConversation = updatedConv;
              syncedConversationSequence = yield* store.nextScopeEventSequence(owner, now);
            }
          }
          return { group };
        }),
      });
      if (!committed.replayed) {
        const pending: Array<SilanBotPublishEvent> = [
          {
            type: "botsChanged",
            environmentId: committed.result.receipt.environmentId,
            ownerScope: committed.result.receipt.targetScope,
            sequence: committed.sequence,
          },
        ];
        if (
          syncedConversation !== undefined &&
          syncedConversationSequence !== undefined &&
          syncedConversationSequence > 0
        ) {
          pending.push({
            type: "conversationUpdated",
            environmentId: syncedConversation.environmentId,
            ownerScope: syncedConversation.ownerScope,
            sequence: syncedConversationSequence,
            conversation: syncedConversation,
          });
        }
        pending.sort((left, right) => left.sequence - right.sequence);
        for (const event of pending) {
          yield* notify(event);
        }
      }
      return committed.result;
    },
    Effect.catchTags({ SqlError: sqlFailed }),
  );

  const publishActivityForBot = Effect.fn("SilanBotService.publishActivityForBot")(function* (
    owner: SilanOwner,
    botId: SilanBotId,
    notify: PublishBotEvent,
    pendingDecision?: SilanBotDecision | null,
  ) {
    const row = yield* readBotRow(owner, botId);
    if (!row) return;
    const now = DateTime.formatIso(yield* DateTime.now);
    const activity = yield* computeSingleBotActivity(owner, row.bot);
    const sequence = yield* sql.withTransaction(store.nextScopeEventSequence(owner, now));
    yield* notify({
      type: "botActivityChanged",
      environmentId: owner.environmentId,
      ownerScope: owner.ownerScope,
      sequence,
      botId,
      activity,
      ...(pendingDecision === undefined ? {} : { pendingDecision }),
    });
  });

  const recordBotOutcome = Effect.fn("SilanBotService.recordBotOutcome")(function* (
    owner: SilanOwner,
    botId: SilanBotId,
    outcome: "completed" | "failed" | "boundaryViolation",
    context: { readonly workId?: SilanWorkId; readonly threadId?: ThreadId },
    notify: PublishBotEvent,
  ) {
    const at = DateTime.formatIso(yield* DateTime.now);
    const brakeChanged = yield* sql.withTransaction(
      Effect.gen(function* () {
        const row = yield* readBotRow(owner, botId);
        if (!row) return undefined;
        const { bot, consecutiveFailures } = row;
        if (outcome === "completed") {
          let nextBot = bot;
          if (bot.tenancy === "temporary" && bot.leaveAt === null && bot.lifecycle === "active") {
            const [activeCount] = yield* sql<{ readonly count: number }>`
              SELECT COUNT(*) AS count FROM silan_bot_threads
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND bot_id = ${botId}
                AND status IN ('starting', 'running', 'needsYou')
                ${context.threadId === undefined ? sql`` : sql`AND thread_id != ${context.threadId}`}
            `;
            if ((activeCount?.count ?? 0) === 0) {
              const leaveIso = DateTime.formatIso(
                DateTime.makeUnsafe(Date.parse(at) + TEMPORARY_BOT_RETENTION_MS),
              );
              nextBot = {
                ...bot,
                revision: nextRevision(bot.revision),
                leaveAt: leaveIso,
                updatedAt: at,
              };
            }
          }
          if (nextBot !== bot || consecutiveFailures !== 0) {
            yield* writeBotRow(nextBot, 0);
          }
          if (nextBot !== bot) {
            return {
              botId,
              sequence: yield* store.nextScopeEventSequence(owner, at),
            };
          }
          return undefined;
        }

        const nextFailures = consecutiveFailures + 1;
        const hold = evaluateRunBrake({
          bot,
          consecutiveFailures: nextFailures,
          boundaryViolated: outcome === "boundaryViolation",
          at,
          ...context,
        });
        if (!hold) {
          yield* writeBotRow(bot, nextFailures);
          return undefined;
        }
        const pausedBot: SilanBot = {
          ...bot,
          revision: nextRevision(bot.revision),
          lifecycle: "paused",
          holds: [...bot.holds.filter((item) => item.reason !== hold.reason), hold].slice(-8),
          updatedAt: at,
        };
        yield* writeBotRow(pausedBot, nextFailures);
        return {
          botId,
          sequence: yield* store.nextScopeEventSequence(owner, at),
        };
      }),
    );
    if (brakeChanged) {
      yield* notify({
        type: "botsChanged",
        environmentId: owner.environmentId,
        ownerScope: owner.ownerScope,
        sequence: brakeChanged.sequence,
        botIds: [botId],
      });
    }
  });

  const respondToRuntimeRequest = Effect.fn("SilanBotService.respondToRuntimeRequest")(function* (
    threadId: ThreadId,
    requestId: RuntimeRequestId,
    kind: SilanBotDecision["kind"],
    approve: boolean,
  ) {
    if (!orchestrator) return;
    if (kind === "clarification" && !approve) {
      yield* orchestrator
        .dispatch({
          type: "thread.user-input.dismiss",
          commandId: CommandId.make(`silan-bot:dismiss:${threadId}:${requestId}`),
          threadId,
          requestId,
        })
        .pipe(Effect.ignore);
      return;
    }
    yield* orchestrator
      .dispatch({
        type: "runtime-request.respond",
        commandId: CommandId.make(
          `silan-bot:${approve ? "approve" : "deny"}:${threadId}:${requestId}`,
        ),
        threadId,
        requestId,
        decision: approve ? "accept" : "decline",
      })
      .pipe(Effect.ignore);
  });

  const recordDecisionRow = Effect.fn("SilanBotService.recordDecisionRow")(function* (
    decision: SilanBotDecision,
  ) {
    yield* sql`
      INSERT INTO silan_bot_decisions (
        environment_id, owner_scope, decision_id, bot_id, project_id, thread_id,
        work_id, runtime_request_id, verdict, decision_json, created_at, decided_at
      ) VALUES (
        ${decision.environmentId}, ${decision.ownerScope}, ${decision.id}, ${decision.botId},
        ${decision.projectId}, ${decision.threadId}, ${decision.workId},
        ${decision.runtimeRequestId}, ${decision.verdict}, ${encodeDecision(decision)},
        ${decision.createdAt}, ${decision.decidedAt}
      )
      ON CONFLICT (environment_id, owner_scope, decision_id) DO UPDATE SET
        verdict = excluded.verdict,
        decision_json = excluded.decision_json,
        decided_at = excluded.decided_at
    `;
  });

  const evaluateAndRecordThreadRequest = Effect.fn(
    "SilanBotService.evaluateAndRecordThreadRequest",
  )(function* (input: {
    readonly owner: SilanOwner;
    readonly botId: SilanBotId;
    readonly projectId: ProjectId | null;
    readonly threadId: ThreadId;
    readonly workId: SilanWorkId | null;
    readonly roleInTask: SilanBotThreadRole;
    readonly effectiveAccess: SilanBotAccessLevel;
    readonly requestId: RuntimeRequestId;
    readonly requestKind: ProviderRequestKind | "user-input";
    readonly prompt: string;
    readonly instanceId?: string | undefined;
    readonly directory?: string | undefined;
    readonly at: string;
    /** Path A sets false so pendingUser stays solely on SilanWork without double-counting. */
    readonly persistStepUpDecision: boolean;
  }) {
    const [existing] = yield* sql<{ readonly json: string }>`
      SELECT decision_json AS json FROM silan_bot_decisions
      WHERE environment_id = ${input.owner.environmentId}
        AND owner_scope = ${input.owner.ownerScope}
        AND thread_id = ${input.threadId}
        AND runtime_request_id = ${input.requestId}
      LIMIT 1
    `;
    if (existing) {
      const prior = decodeDecision(existing.json);
      return {
        verdict:
          prior.verdict === "silanApproved" || prior.verdict === "userApproved"
            ? ("allow" as const)
            : prior.verdict === "silanDenied" || prior.verdict === "userDenied"
              ? ("deny" as const)
              : ("stepUp" as const),
        decision: prior,
      };
    }

    const botRow = yield* readBotRow(input.owner, input.botId);
    if (!botRow) {
      return { verdict: "stepUp" as const, decision: undefined };
    }
    const membership =
      input.projectId === null
        ? undefined
        : yield* readMembership(input.owner, input.projectId, input.botId);
    const settings = yield* delegationSettings().pipe(
      Effect.orElseSucceed(() => DEFAULT_SILAN_DELEGATION_SETTINGS),
    );

    const judged = evaluateRuntimeRequest({
      bot: botRow.bot,
      roleInTask: input.roleInTask,
      effectiveAccess: input.effectiveAccess,
      allowedActions: membership?.allowedActions,
      requestKind: input.requestKind,
      prompt: input.prompt,
      instanceId: input.instanceId,
      directory: input.directory,
      delegationSettings: settings,
    });

    if (judged.verdict === "stepUp" && !input.persistStepUpDecision) {
      return { verdict: "stepUp" as const, decision: undefined };
    }

    const decisionId = SilanBotDecisionId.make(
      `bdec_${(yield* random.uuidV4()).replaceAll("-", "").slice(0, 20)}`,
    );
    const verdict =
      judged.verdict === "allow"
        ? ("silanApproved" as const)
        : judged.verdict === "deny"
          ? ("silanDenied" as const)
          : ("pendingUser" as const);
    const decision: SilanBotDecision = {
      id: decisionId,
      environmentId: input.owner.environmentId,
      ownerScope: input.owner.ownerScope,
      botId: input.botId,
      projectId: input.projectId,
      threadId: input.threadId,
      workId: input.workId,
      runtimeRequestId: input.requestId,
      kind: judged.kind,
      prompt: input.prompt.slice(0, 1_000) || judged.kind,
      verdict,
      reason: judged.reason.slice(0, 240),
      canUndo: false,
      createdAt: input.at,
      decidedAt: verdict === "pendingUser" ? null : input.at,
    };
    yield* sql.withTransaction(recordDecisionRow(decision));

    if (judged.verdict === "allow") {
      yield* respondToRuntimeRequest(input.threadId, input.requestId, judged.kind, true);
    } else if (judged.verdict === "deny") {
      yield* respondToRuntimeRequest(input.threadId, input.requestId, judged.kind, false);
    }
    return { verdict: judged.verdict, decision };
  });

  const observePathBThreadEvent = Effect.fn("SilanBotService.observePathBThreadEvent")(function* (
    owner: SilanOwner,
    threadId: ThreadId,
    stored: OrchestrationV2StoredEvent,
    notify: PublishBotEvent,
  ) {
    if (!orchestrator) return true;
    const [row] = yield* sql<StoredThreadRow>`
      SELECT thread_id AS threadId, bot_id AS botId, project_id AS projectId,
        work_id AS workId, status, provider_sequence AS providerSequence,
        run_id AS runId, assignment_json AS json
      FROM silan_bot_threads
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND thread_id = ${threadId}
        AND work_id IS NULL
    `;
    if (!row) return true;
    if (stored.sequence > 0 && row.providerSequence >= stored.sequence) return false;

    const assignment = decodeAssignment(row.json);
    const { event, sequence } = stored;
    const at = DateTime.formatIso(event.occurredAt);

    if (event.type === "run.updated") {
      const runStatus = event.payload.status;
      let nextStatus: ThreadStatus = row.status;
      let terminal = false;
      if (runStatus === "queued" || runStatus === "starting" || runStatus === "preparing") {
        nextStatus = "starting";
      } else if (runStatus === "running") {
        nextStatus = "running";
      } else if (runStatus === "waiting") {
        nextStatus = "needsYou";
      } else if (runStatus === "completed") {
        nextStatus = "completed";
        terminal = true;
      } else if (runStatus === "failed") {
        nextStatus = "failed";
        terminal = true;
      } else if (
        runStatus === "interrupted" ||
        runStatus === "cancelled" ||
        runStatus === "rolled_back"
      ) {
        nextStatus = "cancelled";
        terminal = true;
      }

      const updatedAssignment: SilanBotThreadAssignment = {
        ...assignment,
        updatedAt: at,
      };
      yield* sql`
        UPDATE silan_bot_threads
        SET status = ${nextStatus}, provider_sequence = ${sequence},
          run_id = ${event.payload.id}, assignment_json = ${encodeAssignment(updatedAssignment)},
          updated_at = ${at}
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND thread_id = ${threadId}
      `;

      if (runStatus === "completed") {
        yield* recordBotOutcome(owner, row.botId, "completed", { threadId }, notify);
      } else if (runStatus === "failed") {
        yield* recordBotOutcome(owner, row.botId, "failed", { threadId }, notify);
      }
      yield* publishActivityForBot(owner, row.botId, notify);
      return terminal;
    }

    if (event.type === "runtime-request.updated" && event.payload.kind !== "dynamic_tool_call") {
      const requestId = event.payload.id;
      if (event.payload.status === "pending") {
        const projection = yield* orchestrator
          .getThreadRecords(threadId, ["turnItems"], {
            turnItemRequestIds: [requestId],
          })
          .pipe(Effect.option);
        const turnItems = Option.isSome(projection) ? projection.value.turnItems : [];
        const threadRecord = Option.isSome(projection) ? projection.value.thread : undefined;
        const requestItem = turnItems.find(
          (item) => item.type === "user_input_request" || item.type === "approval_request",
        );
        const requestKind: ProviderRequestKind | "user-input" =
          requestItem?.type === "user_input_request"
            ? "user-input"
            : requestItem?.type === "approval_request"
              ? requestItem.requestKind
              : (event.payload.kind as ProviderRequestKind);
        const prompt =
          requestItem?.type === "user_input_request"
            ? requestItem.questions.map(({ question }) => question).join("\n")
            : requestItem?.type === "approval_request"
              ? (requestItem.prompt ?? requestItem.reason ?? requestItem.requestKind)
              : event.payload.kind;

        const outcome = yield* evaluateAndRecordThreadRequest({
          owner,
          botId: row.botId,
          projectId: row.projectId,
          threadId,
          workId: null,
          roleInTask: assignment.roleInTask,
          effectiveAccess: assignment.effectiveAccess,
          requestId,
          requestKind,
          prompt,
          instanceId: threadRecord?.providerInstanceId,
          directory: threadRecord?.worktreePath ?? undefined,
          at,
          persistStepUpDecision: true,
        });

        const nextStatus: ThreadStatus = outcome.verdict === "stepUp" ? "needsYou" : row.status;
        yield* sql`
          UPDATE silan_bot_threads
          SET status = ${nextStatus}, provider_sequence = ${sequence}, updated_at = ${at}
          WHERE environment_id = ${owner.environmentId}
            AND owner_scope = ${owner.ownerScope}
            AND thread_id = ${threadId}
        `;
        yield* publishActivityForBot(
          owner,
          row.botId,
          notify,
          outcome.verdict === "stepUp" ? outcome.decision : undefined,
        );
      } else {
        // Request resolved (either by us or directly inside the T3 thread UI).
        const [pendingRow] = yield* sql<{ readonly json: string }>`
          SELECT decision_json AS json FROM silan_bot_decisions
          WHERE environment_id = ${owner.environmentId}
            AND owner_scope = ${owner.ownerScope}
            AND thread_id = ${threadId}
            AND runtime_request_id = ${requestId}
            AND verdict = 'pendingUser'
          LIMIT 1
        `;
        if (pendingRow) {
          const pending = decodeDecision(pendingRow.json);
          const settled: SilanBotDecision = {
            ...pending,
            verdict: event.payload.status === "resolved" ? "userApproved" : "userDenied",
            decidedAt: at,
          };
          yield* recordDecisionRow(settled);
        }
        const nextStatus: ThreadStatus = row.status === "needsYou" ? "running" : row.status;
        yield* sql`
          UPDATE silan_bot_threads
          SET status = ${nextStatus}, provider_sequence = ${sequence}, updated_at = ${at}
          WHERE environment_id = ${owner.environmentId}
            AND owner_scope = ${owner.ownerScope}
            AND thread_id = ${threadId}
        `;
        yield* publishActivityForBot(owner, row.botId, notify, null);
      }
    }
    return false;
  });

  const followPathBThread = Effect.fn("SilanBotService.followPathBThread")(function* (
    owner: SilanOwner,
    threadId: ThreadId,
    afterSequence: number,
    notify: PublishBotEvent,
  ) {
    if (!orchestrator) return;
    const key = `${owner.environmentId}:${owner.ownerScope}:${threadId}`;
    if (followingThreads.has(key)) return;
    followingThreads.add(key);
    yield* orchestrator.streamStoredEventsFrom({ threadId, afterSequence }).pipe(
      Stream.mapEffect((stored) =>
        scheduler.withBackground(observePathBThreadEvent(owner, threadId, stored, notify)),
      ),
      Stream.takeUntil((terminal) => terminal),
      Stream.runDrain,
      Effect.catch((cause) =>
        Effect.logWarning("Silan Bot thread supervisor stopped on error", {
          threadId,
          cause,
        }),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          followingThreads.delete(key);
        }),
      ),
      Effect.interruptible,
      Effect.forkIn(scope),
    );
  });

  const recover = Effect.fn("SilanBotService.recover")(function* (notify: PublishBotEvent) {
    if (!orchestrator) return;
    const rows = yield* sql<{
      readonly environmentId: SilanOwner["environmentId"];
      readonly ownerScope: SilanScopeId;
      readonly principalId: SilanOwner["principalId"];
      readonly threadId: ThreadId;
      readonly botId: SilanBotId;
      readonly providerSequence: number;
    }>`
      SELECT t.environment_id AS environmentId, t.owner_scope AS ownerScope,
        s.owner_principal_id AS principalId, t.thread_id AS threadId,
        t.bot_id AS botId, t.provider_sequence AS providerSequence
      FROM silan_bot_threads t
      JOIN silan_scope_states s
        ON s.environment_id = t.environment_id AND s.owner_scope = t.owner_scope
      WHERE t.work_id IS NULL AND t.status IN ('starting', 'running', 'needsYou')
    `;
    for (const row of rows) {
      const owner: SilanOwner = {
        environmentId: row.environmentId,
        ownerScope: row.ownerScope,
        principalId: row.principalId,
      };
      const projection = Option.getOrUndefined(
        yield* orchestrator.getThreadRecords(row.threadId, ["runs"]).pipe(Effect.option),
      );
      const latestRun = projection?.runs.at(-1);
      if (
        !projection ||
        projection.thread.deletedAt !== null ||
        (latestRun !== undefined && !isLiveWorkRun(latestRun.status))
      ) {
        const at = DateTime.formatIso(yield* DateTime.now);
        const settledStatus: ThreadStatus =
          latestRun?.status === "completed"
            ? "completed"
            : latestRun?.status === "failed"
              ? "failed"
              : "cancelled";
        yield* sql`
          UPDATE silan_bot_threads
          SET status = ${settledStatus}, updated_at = ${at}
          WHERE environment_id = ${owner.environmentId}
            AND owner_scope = ${owner.ownerScope}
            AND thread_id = ${row.threadId}
        `;
      } else {
        yield* followPathBThread(owner, row.threadId, row.providerSequence, notify);
      }
    }
  });

  const readActiveGroup = Effect.fn("SilanBotService.readActiveGroup")(function* (
    owner: SilanOwner,
    groupId: SilanBotGroupId,
  ) {
    const [row] = yield* sql<{ readonly json: string }>`
      SELECT group_json AS json FROM silan_bot_groups
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND group_id = ${groupId}
        AND lifecycle = 'active'
      LIMIT 1
    `;
    return row ? decodeGroup(row.json) : undefined;
  });

  const ensureGroupDiscussionWorkspace = Effect.fn(
    "SilanBotService.ensureGroupDiscussionWorkspace",
  )(function* (owner: SilanOwner, groupId: SilanBotGroupId) {
    if (!config || !fs || !path || !projects) return yield* fail("launchFailed");
    const discussionsRoot = yield* Effect.gen(function* () {
      let directory = yield* fs.realPath(config.baseDir);
      for (const segment of GROUP_DISCUSSION_DIR_SEGMENTS) {
        directory = path.join(directory, segment);
        yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
        const stat = yield* fs.lstat(directory);
        if (stat.type !== "Directory" || (yield* fs.realPath(directory)) !== directory) {
          return yield* fail("launchFailed");
        }
      }
      return directory;
    }).pipe(Effect.mapError(() => fail("launchFailed")));

    const groupHash = yield* digest.digestHex(
      Digest.sha256,
      encoder.encode(`${owner.environmentId}:${owner.ownerScope}:${groupId}`),
    );
    const groupDirectory = yield* Effect.gen(function* () {
      const candidate = path.join(discussionsRoot, `group-${groupHash.slice(0, 24)}`);
      yield* fs.makeDirectory(candidate, { recursive: true, mode: 0o700 });
      const stat = yield* fs.lstat(candidate);
      if (stat.type !== "Directory" || (yield* fs.realPath(candidate)) !== candidate) {
        return yield* fail("launchFailed");
      }
      return candidate;
    }).pipe(Effect.mapError(() => fail("launchFailed")));

    const internalProjectId = ProjectId.make(`silan-group-discuss:${owner.environmentId}`);
    const bootstrapped = yield* projects
      .bootstrap({
        commandId: CommandId.make(`silan-group-discuss:project:${owner.environmentId}`),
        projectId: internalProjectId,
        title: GROUP_DISCUSSION_PROJECT_TITLE,
        workspaceRoot: discussionsRoot,
      })
      .pipe(
        Effect.catchTags({
          ProjectConflictError: (conflict) =>
            Effect.succeed({
              project: { id: conflict.conflictingProjectId, archivedAt: null as string | null },
              created: false,
            }),
        }),
        Effect.mapError(() => fail("launchFailed")),
      );

    if (
      bootstrapped.created ||
      ("archivedAt" in bootstrapped.project && bootstrapped.project.archivedAt === null)
    ) {
      yield* projects
        .update({
          commandId: CommandId.make(`silan-group-discuss:archive:${bootstrapped.project.id}`),
          projectId: bootstrapped.project.id,
          archived: true,
        })
        .pipe(Effect.ignore);
    }

    return {
      projectId: bootstrapped.project.id,
      directory: groupDirectory,
    };
  });

  const launchBotThread = Effect.fn("SilanBotService.launchBotThread")(
    function* (authorize: Authorize, input: SilanLaunchBotThreadInput, notify: PublishBotEvent) {
      if (!projects || !launch) return yield* fail("providerUnavailable");
      type PreparedLaunch = {
        readonly bot: SilanBot;
        readonly effectiveRunner: SilanBotRunner;
        readonly resolvedProjectId: ProjectId;
        readonly resolvedSpaceId: SilanSpaceId | null;
        readonly resolvedMountId: SilanSpaceMountId | null;
        readonly discussionOnly: boolean;
        readonly plan: ApprovedBotLaunchPlan;
        readonly workspaceStrategy: ThreadLaunchWorkspaceStrategy;
        readonly guidanceText: string | undefined;
        readonly threadTitle: string;
      };

      const prepare = Effect.gen(function* (): Effect.fn.Return<
        PreparedLaunch,
        SilanBotError | SilanAccessDeniedError
      > {
        const owner = yield* authorize;
        const botRow = yield* readBotRow(owner, input.botId).pipe(
          Effect.catchTags({ SqlError: sqlFailed }),
        );
        if (!botRow) return yield* fail("notFound");
        const { bot } = botRow;

        const targetSpaceId = input.spaceId ?? null;
        let resolvedProjectId: ProjectId | undefined;
        let resolvedMountId: SilanSpaceMountId | null = null;
        let discussionOnly = false;

        if (targetSpaceId !== null) {
          yield* requireSpaceExists(owner, targetSpaceId).pipe(
            Effect.catchTags({ SqlError: sqlFailed }),
          );
          if (
            bot.tenancy === "temporary" &&
            bot.spaceId !== undefined &&
            bot.spaceId !== null &&
            bot.spaceId !== targetSpaceId
          ) {
            return yield* fail("crossSpaceForbidden");
          }
          if (!spaces) return yield* fail("failed");
          const resolved = yield* spaces.resolveSpaceMount(owner, {
            spaceId: targetSpaceId,
            mountId: input.mountId,
            projectId: input.projectId,
          });
          if (!resolved.ok) {
            if (
              resolved.reason === "mountRequired" &&
              input.groupId !== undefined &&
              input.mountId === undefined &&
              input.projectId === undefined
            ) {
              discussionOnly = true;
            } else {
              switch (resolved.reason) {
                case "mountRequired":
                  return yield* fail("mountRequired");
                case "ambiguousMount":
                  return yield* fail("ambiguousMount");
                case "mountMissing":
                  return yield* fail("mountMissing");
                case "crossSpaceForbidden":
                  return yield* fail("crossSpaceForbidden");
                default:
                  return yield* fail("projectNotFound");
              }
            }
          } else {
            resolvedProjectId = resolved.mount.projectId;
            resolvedMountId = resolved.mount.id;
          }
        } else {
          if (input.mountId !== undefined) return yield* fail("crossSpaceForbidden");
          if (bot.tenancy === "temporary" && bot.spaceId !== undefined && bot.spaceId !== null) {
            return yield* fail("crossSpaceForbidden");
          }
          if (input.projectId === undefined) {
            if (input.groupId !== undefined) {
              discussionOnly = true;
            } else {
              return yield* fail("projectNotFound");
            }
          } else {
            resolvedProjectId = input.projectId;
          }
        }

        let discussionGroup: SilanBotGroup | undefined;
        let discussionGroupMemberRole: "lead" | "member" | "reviewer" | undefined;
        if (discussionOnly) {
          if (input.groupId === undefined) return yield* fail("groupNotFound");
          discussionGroup = yield* readActiveGroup(owner, input.groupId).pipe(
            Effect.catchTags({ SqlError: sqlFailed }),
          );
          if (!discussionGroup) return yield* fail("groupNotFound");
          if ((discussionGroup.spaceId ?? null) !== targetSpaceId) {
            return yield* fail("crossSpaceForbidden");
          }
          const isGroupLead =
            discussionGroup.lead.kind === "bot" && discussionGroup.lead.botId === bot.id;
          const groupMember = discussionGroup.members.find((m) => m.botId === bot.id);
          if (!isGroupLead && !groupMember) {
            return yield* fail(targetSpaceId !== null ? "notSpaceMember" : "notProjectMember");
          }
          discussionGroupMemberRole = isGroupLead
            ? "lead"
            : groupMember?.role === "reviewer"
              ? "reviewer"
              : "member";
        }

        let projectTitle = discussionGroup?.title ?? GROUP_DISCUSSION_PROJECT_TITLE;
        let projectWorkspaceRoot: string | undefined;
        if (!discussionOnly) {
          if (resolvedProjectId === undefined) {
            return yield* fail(targetSpaceId !== null ? "mountMissing" : "projectNotFound");
          }
          const projectOption = yield* projects
            .getById(resolvedProjectId)
            .pipe(Effect.mapError(() => fail("projectNotFound")));
          const project = Option.getOrUndefined(projectOption);
          if (!project || project.deletedAt !== null) {
            return yield* fail(targetSpaceId !== null ? "mountMissing" : "projectNotFound");
          }
          projectTitle = project.title;
          projectWorkspaceRoot = project.workspaceRoot;
        }

        const effectiveRunner = yield* resolveScopedBotRunner(owner, bot, {
          explicitRunner: input.runner,
          groupId: input.groupId,
          conversationId: input.conversationId,
        }).pipe(Effect.catchTags({ SqlError: sqlFailed }));
        const driver = yield* validateReadyRunner(effectiveRunner, { requireRegistry: true });

        const repoRoot =
          !discussionOnly && git && projectWorkspaceRoot !== undefined
            ? yield* git.repositoryRoot(projectWorkspaceRoot).pipe(Effect.orElseSucceed(() => null))
            : null;
        const isGitRepository = !discussionOnly && repoRoot !== null;

        const botsMap = yield* readBotsMap(owner).pipe(Effect.catchTags({ SqlError: sqlFailed }));
        let membership:
          | Pick<
              SilanBotProjectMembership,
              "role" | "access" | "whoCanAssign" | "maxHelpers" | "allowedActions"
            >
          | undefined =
          targetSpaceId !== null
            ? yield* readSpaceMembership(owner, targetSpaceId, bot.id).pipe(
                Effect.catchTags({ SqlError: sqlFailed }),
              )
            : discussionOnly
              ? normalizeMembershipPatch({
                  role: discussionGroupMemberRole ?? "member",
                  access: "readOnly",
                })
              : yield* readMembership(owner, resolvedProjectId!, bot.id).pipe(
                  Effect.catchTags({ SqlError: sqlFailed }),
                );
        if (!membership && input.autoJoinRole && input.parentThreadId === undefined) {
          membership = normalizeMembershipPatch({
            role: input.autoJoinRole,
            ...(targetSpaceId !== null && input.autoJoinRole !== "lead"
              ? { whoCanAssign: "spaceLead" as const }
              : {}),
          });
        }

        let caller: BotLaunchCaller = { kind: "owner" };
        if (input.parentThreadId !== undefined) {
          const [parentRow] = yield* sql<{ readonly json: string }>`
            SELECT assignment_json AS json FROM silan_bot_threads
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND thread_id = ${input.parentThreadId}
          `.pipe(Effect.catchTags({ SqlError: sqlFailed }));
          if (!parentRow) return yield* fail("notFound");
          const parent = decodeAssignment(parentRow.json);
          if (targetSpaceId !== null && (parent.spaceId ?? null) !== targetSpaceId) {
            return yield* fail("crossSpaceForbidden");
          }
          const parentMembership =
            targetSpaceId !== null
              ? yield* readSpaceMembership(owner, targetSpaceId, parent.botId).pipe(
                  Effect.catchTags({ SqlError: sqlFailed }),
                )
              : discussionOnly
                ? discussionGroup &&
                  ((discussionGroup.lead.kind === "bot" &&
                    discussionGroup.lead.botId === parent.botId) ||
                    discussionGroup.members.some((m) => m.botId === parent.botId))
                  ? normalizeMembershipPatch({
                      role:
                        discussionGroup.lead.kind === "bot" &&
                        discussionGroup.lead.botId === parent.botId
                          ? "lead"
                          : "member",
                      access: "readOnly",
                    })
                  : undefined
                : yield* readMembership(owner, resolvedProjectId!, parent.botId).pipe(
                    Effect.catchTags({ SqlError: sqlFailed }),
                  );
          if (!parentMembership) {
            return yield* fail(targetSpaceId !== null ? "notSpaceMember" : "notProjectMember");
          }
          const [helperCountRow] = yield* sql<{ readonly count: number }>`
            SELECT COUNT(*) AS count FROM silan_bot_threads
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND parent_thread_id = ${input.parentThreadId}
              AND status IN ('starting', 'running', 'needsYou')
          `.pipe(Effect.catchTags({ SqlError: sqlFailed }));
          caller = {
            kind: "parentBot",
            parentBotId: parent.botId,
            parentRoleInProject: parentMembership.role,
            parentDepth: parent.delegationDepth,
            parentEffectiveAccess: parent.effectiveAccess,
            parentAllowedActions: parentMembership.allowedActions,
            activeHelpersCount: helperCountRow?.count ?? 0,
            parentMaxHelpers: parentMembership.maxHelpers,
          };
        }

        const settings = yield* delegationSettings();
        const verdict = evaluateBotLaunch({
          bot,
          botsById: botsMap,
          membership,
          missingMembershipReason: targetSpaceId !== null ? "notSpaceMember" : "notProjectMember",
          requestedRole: input.roleInTask,
          caller,
          driver,
          isGitRepository,
          discussionOnly,
          delegationSettings: settings,
        });
        if (!verdict.ok) return yield* verdict.error;

        let workspaceStrategy: ThreadLaunchWorkspaceStrategy = { type: "root" };
        if (discussionOnly) {
          const workspace = yield* ensureGroupDiscussionWorkspace(owner, input.groupId!);
          resolvedProjectId = workspace.projectId;
          workspaceStrategy = { type: "existing_worktree", worktreePath: workspace.directory };
        } else if (verdict.plan.requiresIsolatedWorktree && git && projectWorkspaceRoot) {
          const currentBranch = yield* git
            .currentBranch(projectWorkspaceRoot)
            .pipe(Effect.orElseSucceed(() => null));
          const baseRef = input.baseRef ?? currentBranch ?? "HEAD";
          workspaceStrategy = {
            type: "worktree",
            baseRef,
            ...(input.branch === undefined ? {} : { branch: input.branch }),
            startFromOrigin: false,
          };
        }

        const [govRow] =
          targetSpaceId !== null
            ? yield* sql<{ readonly rulesNoteId: SilanWorkObjectId | null }>`
                SELECT rules_note_id AS rulesNoteId FROM silan_space_governance
                WHERE environment_id = ${owner.environmentId}
                  AND owner_scope = ${owner.ownerScope}
                  AND space_id = ${targetSpaceId}
              `.pipe(Effect.catchTags({ SqlError: sqlFailed }))
            : discussionOnly
              ? [undefined]
              : yield* sql<{ readonly rulesNoteId: SilanWorkObjectId | null }>`
                  SELECT rules_note_id AS rulesNoteId FROM silan_project_governance
                  WHERE environment_id = ${owner.environmentId}
                    AND owner_scope = ${owner.ownerScope}
                    AND project_id = ${resolvedProjectId!}
                `.pipe(Effect.catchTags({ SqlError: sqlFailed }));

        const [skillMd, rulesMd] = yield* Effect.all([
          exportBoundedNote(owner, bot.skillNoteId),
          exportBoundedNote(owner, govRow?.rulesNoteId),
        ]);

        const guidanceText =
          input.initialMessage === undefined
            ? undefined
            : formatBotGuidancePrompt({
                bot,
                roleInTask: verdict.plan.roleInTask,
                discussionOnly,
                groupTitle: discussionGroup?.title,
                groupGoal: discussionGroup?.goal,
                skillNoteMarkdown: skillMd,
                projectRulesMarkdown: rulesMd,
                userText: input.initialMessage,
              });

        const threadTitle = input.title ?? `${bot.name} · ${projectTitle}`;
        return {
          bot,
          effectiveRunner,
          resolvedProjectId: resolvedProjectId!,
          resolvedSpaceId: targetSpaceId,
          resolvedMountId,
          discussionOnly,
          plan: verdict.plan,
          workspaceStrategy,
          guidanceText,
          threadTitle,
        };
      });

      let launchInput: PreparedLaunch | undefined;
      let allocatedThreadId: ThreadId | undefined;
      const committed = yield* store.commitBotCommand({
        authorize,
        operation: "launchBotThread",
        commandId: input.commandId,
        fingerprint: [
          input.botId,
          input.spaceId ?? null,
          input.mountId ?? null,
          input.projectId ?? null,
          input.runner ?? null,
          input.title ?? null,
          input.initialMessage ?? null,
          input.roleInTask ?? null,
          input.parentThreadId ?? null,
          input.groupId ?? null,
          input.conversationId ?? null,
          input.autoJoinRole ?? null,
          input.baseRef ?? null,
          input.branch ?? null,
        ],
        codec: launchThreadReceiptCodec,
        revisionOf: () => SilanRevision.make(1),
        prepare,
        mutate: Effect.fn("SilanBotService.launchBotThread.apply")(
          function* (owner, now, preparedEffect) {
            const prepared = yield* preparedEffect;
            if (!prepared) return yield* fail("failed");
            launchInput = prepared;
            yield* ensureScopeState(owner, now);

            if (prepared.resolvedSpaceId !== null) {
              const existingMembership = yield* readSpaceMembership(
                owner,
                prepared.resolvedSpaceId,
                input.botId,
              );
              if (!existingMembership) {
                if (!input.autoJoinRole || input.parentThreadId !== undefined) {
                  return yield* fail("notSpaceMember");
                }
                yield* upsertSpaceMembershipRow(
                  owner,
                  prepared.resolvedSpaceId,
                  input.botId,
                  { role: input.autoJoinRole },
                  "user",
                  now,
                );
              }
            } else if (!prepared.discussionOnly) {
              const existingMembership = yield* readMembership(
                owner,
                prepared.resolvedProjectId,
                input.botId,
              );
              if (!existingMembership) {
                if (!input.autoJoinRole || input.parentThreadId !== undefined) {
                  return yield* fail("notProjectMember");
                }
                yield* upsertMembershipRow(
                  owner,
                  prepared.resolvedProjectId,
                  input.botId,
                  { role: input.autoJoinRole },
                  "user",
                  now,
                );
              }
            }

            const threadHash = yield* digest.digestHex(
              Digest.sha256,
              encoder.encode(`silan-bot-thread:${owner.environmentId}:${input.commandId}`),
            );
            const threadId = ThreadId.make(`silan-bot:${threadHash.slice(0, 24)}`);
            allocatedThreadId = threadId;
            const headline = (input.title ?? input.initialMessage ?? prepared.threadTitle)
              .trim()
              .slice(0, 240);
            const assignment: SilanBotThreadAssignment = {
              threadId,
              botId: input.botId,
              spaceId: prepared.resolvedSpaceId,
              mountId: prepared.resolvedMountId,
              projectId: prepared.resolvedProjectId,
              runner: prepared.effectiveRunner,
              roleInTask: prepared.plan.roleInTask,
              parentThreadId: input.parentThreadId ?? null,
              delegationDepth: prepared.plan.delegationDepth,
              effectiveAccess: prepared.plan.effectiveAccess,
              workId: null,
              groupId: input.groupId ?? null,
              conversationId: input.conversationId ?? null,
              headline: headline.length > 0 ? headline : null,
              createdAt: now,
              updatedAt: now,
            };
            const initialStatus: ThreadStatus =
              prepared.guidanceText !== undefined ? "starting" : "completed";
            yield* sql`
              INSERT INTO silan_bot_threads (
                environment_id, owner_scope, thread_id, bot_id, space_id, mount_id, project_id, role_in_task,
                parent_thread_id, delegation_depth, effective_access, work_id, group_id,
                conversation_id, status, provider_sequence, run_id, headline, assignment_json,
                created_at, updated_at
              ) VALUES (
                ${owner.environmentId}, ${owner.ownerScope}, ${threadId}, ${assignment.botId},
                ${prepared.resolvedSpaceId}, ${prepared.resolvedMountId},
                ${assignment.projectId}, ${assignment.roleInTask}, ${assignment.parentThreadId},
                ${assignment.delegationDepth}, ${assignment.effectiveAccess}, NULL,
                ${assignment.groupId}, ${assignment.conversationId}, ${initialStatus}, 0, NULL,
                ${assignment.headline}, ${encodeAssignment(assignment)}, ${now}, ${now}
              )
            `;
            return {
              threadId,
              assignment,
              escalationTarget: prepared.plan.escalationTarget,
              escalationWarning: prepared.plan.escalationWarning,
            };
          },
        ),
      });

      if (committed.replayed) return committed.result;
      const owner = yield* authorize;

      if (launchInput && allocatedThreadId) {
        const launched = yield* Effect.result(
          launch.launch({
            commandId: CommandId.make(`silan-bot:launch:${allocatedThreadId}`),
            threadId: allocatedThreadId,
            projectId: launchInput.resolvedProjectId,
            title: launchInput.threadTitle,
            modelSelection: {
              instanceId: launchInput.effectiveRunner.instanceId,
              model: launchInput.effectiveRunner.model,
            },
            runtimeMode: launchInput.plan.runtimeMode,
            interactionMode: launchInput.plan.interactionMode,
            workspaceStrategy: launchInput.workspaceStrategy,
            ...(launchInput.guidanceText === undefined
              ? {}
              : {
                  initialMessage: {
                    text: launchInput.guidanceText,
                    attachments: [],
                  },
                }),
            createdBy: "user",
            creationSource: "server",
          }),
        );

        if (Result.isFailure(launched)) {
          const at = DateTime.formatIso(yield* DateTime.now);
          yield* sql`
            UPDATE silan_bot_threads SET status = 'failed', updated_at = ${at}
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND thread_id = ${allocatedThreadId}
          `;
          yield* recordBotOutcome(
            owner,
            input.botId,
            "failed",
            { threadId: allocatedThreadId },
            notify,
          );
          return yield* fail("launchFailed");
        }

        if (launchInput.guidanceText !== undefined) {
          yield* followPathBThread(owner, allocatedThreadId, 0, notify);
        }
      }

      yield* publishActivityForBot(owner, input.botId, notify);
      return committed.result;
    },
    (effect, _authorize, input) =>
      lock.withLock(
        `launch:${input.botId}`,
        Effect.uninterruptible(effect.pipe(Effect.catchTags({ SqlError: sqlFailed }))),
      ),
  );

  const setBotRunnerOverride = Effect.fn("SilanBotService.setBotRunnerOverride")(
    function* (
      authorize: Authorize,
      input: SilanSetBotRunnerOverrideInput,
      notify: PublishBotEvent,
    ) {
      type PreparedOverride = {
        readonly groupConversationId: SilanConversationId | null;
      };
      const prepare = Effect.gen(function* (): Effect.fn.Return<
        PreparedOverride,
        SilanBotError | SilanAccessDeniedError
      > {
        const owner = yield* authorize;
        const botRow = yield* readBotRow(owner, input.botId).pipe(
          Effect.catchTags({ SqlError: sqlFailed }),
        );
        if (!botRow) return yield* fail("notFound");

        let groupConversationId: SilanConversationId | null = null;
        if (input.scope.kind === "group") {
          const [groupRow] = yield* sql<{ readonly json: string }>`
            SELECT group_json AS json FROM silan_bot_groups
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND group_id = ${input.scope.groupId}
              AND lifecycle = 'active'
            LIMIT 1
          `.pipe(Effect.catchTags({ SqlError: sqlFailed }));
          if (!groupRow) return yield* fail("groupNotFound");
          groupConversationId = decodeGroup(groupRow.json).conversationId;
        } else {
          const [convRow] = yield* sql<{ readonly conversationId: string }>`
            SELECT conversation_id AS conversationId FROM silan_conversations
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND conversation_id = ${input.scope.conversationId}
              AND lifecycle = 'active'
            LIMIT 1
          `.pipe(Effect.catchTags({ SqlError: sqlFailed }));
          if (!convRow) return yield* fail("notFound");
        }

        if (input.runner !== null) {
          yield* validateReadyRunner(input.runner);
        }
        return { groupConversationId };
      });

      const committed = yield* store.commitBotCommand({
        authorize,
        operation: "setBotRunnerOverride",
        commandId: input.commandId,
        fingerprint: [input.scope, input.botId, input.runner ?? null],
        codec: setRunnerOverrideReceiptCodec,
        revisionOf: () => SilanRevision.make(1),
        prepare,
        mutate: Effect.fn("SilanBotService.setBotRunnerOverride.apply")(
          function* (owner, now, preparedEffect) {
            const prepared = yield* preparedEffect;
            if (!prepared) return yield* fail("failed");
            yield* ensureScopeState(owner, now);

            const botRow = yield* readBotRow(owner, input.botId);
            if (!botRow) return yield* fail("notFound");
            const { bot } = botRow;

            const scopeKind = input.scope.kind;
            const scopeId =
              input.scope.kind === "group" ? input.scope.groupId : input.scope.conversationId;

            let override: SilanBotRunnerOverride | null = null;
            if (input.runner !== null) {
              yield* sql`
                INSERT INTO silan_bot_runner_overrides (
                  environment_id, owner_scope, scope_kind, scope_id, bot_id, instance_id, model, updated_at
                ) VALUES (
                  ${owner.environmentId}, ${owner.ownerScope}, ${scopeKind}, ${scopeId},
                  ${input.botId}, ${input.runner.instanceId}, ${input.runner.model}, ${now}
                )
                ON CONFLICT (environment_id, owner_scope, scope_kind, scope_id, bot_id) DO UPDATE SET
                  instance_id = excluded.instance_id,
                  model = excluded.model,
                  updated_at = excluded.updated_at
              `;
              override = {
                scope: input.scope,
                botId: input.botId,
                runner: input.runner,
                updatedAt: now,
              };
            } else {
              yield* sql`
                DELETE FROM silan_bot_runner_overrides
                WHERE environment_id = ${owner.environmentId}
                  AND owner_scope = ${owner.ownerScope}
                  AND scope_kind = ${scopeKind}
                  AND scope_id = ${scopeId}
                  AND bot_id = ${input.botId}
              `;
            }

            const effectiveRunner = yield* resolveScopedBotRunner(owner, bot, {
              groupId: input.scope.kind === "group" ? input.scope.groupId : null,
              conversationId:
                input.scope.kind === "conversation"
                  ? input.scope.conversationId
                  : prepared.groupConversationId,
            });

            // Switch idle existing Bot threads in this scope on their existing worktree; never interrupt live runs.
            const idleRows =
              input.scope.kind === "group"
                ? yield* sql<{ readonly threadId: ThreadId; readonly json: string }>`
                    SELECT thread_id AS threadId, assignment_json AS json FROM silan_bot_threads
                    WHERE environment_id = ${owner.environmentId}
                      AND owner_scope = ${owner.ownerScope}
                      AND bot_id = ${input.botId}
                      AND group_id = ${input.scope.groupId}
                      AND work_id IS NULL
                      AND status NOT IN ('starting', 'running', 'needsYou')
                  `
                : yield* sql<{ readonly threadId: ThreadId; readonly json: string }>`
                    SELECT thread_id AS threadId, assignment_json AS json FROM silan_bot_threads
                    WHERE environment_id = ${owner.environmentId}
                      AND owner_scope = ${owner.ownerScope}
                      AND bot_id = ${input.botId}
                      AND conversation_id = ${input.scope.conversationId}
                      AND group_id IS NULL
                      AND work_id IS NULL
                      AND status NOT IN ('starting', 'running', 'needsYou')
                  `;

            const affectedThreadIds: ThreadId[] = [];
            for (const row of idleRows) {
              const updatedAssignment: SilanBotThreadAssignment = {
                ...decodeAssignment(row.json),
                runner: effectiveRunner,
                updatedAt: now,
              };
              yield* sql`
                UPDATE silan_bot_threads
                SET assignment_json = ${encodeAssignment(updatedAssignment)}, updated_at = ${now}
                WHERE environment_id = ${owner.environmentId}
                  AND owner_scope = ${owner.ownerScope}
                  AND thread_id = ${row.threadId}
              `;
              affectedThreadIds.push(row.threadId);
            }

            return {
              override,
              effectiveRunner,
              affectedThreadIds,
            };
          },
        ),
      });

      if (!committed.replayed) {
        if (orchestrator && committed.result.affectedThreadIds.length > 0) {
          for (const threadId of committed.result.affectedThreadIds) {
            yield* orchestrator
              .dispatch({
                type: "thread.model-selection.set",
                commandId: CommandId.make(`silan-bot:runner:${input.commandId}:${threadId}`),
                threadId,
                modelSelection: {
                  instanceId: committed.result.effectiveRunner.instanceId,
                  model: committed.result.effectiveRunner.model,
                },
              })
              .pipe(Effect.ignore);
          }
        }
        yield* notify({
          type: "botsChanged",
          environmentId: committed.result.receipt.environmentId,
          ownerScope: committed.result.receipt.targetScope,
          sequence: committed.sequence,
          botIds: [input.botId],
        });
      }
      return committed.result;
    },
    (effect, _authorize, input) =>
      lock.withLock(
        `runner:${input.botId}`,
        Effect.uninterruptible(effect.pipe(Effect.catchTags({ SqlError: sqlFailed }))),
      ),
  );

  const stopBot = Effect.fn("SilanBotService.stopBot")(
    function* (authorize: Authorize, input: SilanStopBotInput, notify: PublishBotEvent) {
      let runsToInterrupt: Array<{ readonly threadId: ThreadId; readonly runId: RunId }> = [];
      const committed = yield* store.commitBotCommand({
        authorize,
        operation: "stopBot",
        commandId: input.commandId,
        fingerprint: [input.botId, input.hold ?? false, input.detail ?? null],
        codec: stopBotReceiptCodec,
        revisionOf: ({ bot }) => bot.revision,
        mutate: Effect.fn("SilanBotService.stopBot.apply")(function* (owner, now) {
          const currentRow = yield* readBotRow(owner, input.botId);
          if (!currentRow) return yield* fail("notFound");
          const { bot: current, consecutiveFailures } = currentRow;

          const activeRows = yield* sql<{
            readonly threadId: ThreadId;
            readonly runId: RunId | null;
          }>`
              SELECT thread_id AS threadId, run_id AS runId
              FROM silan_bot_threads
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND bot_id = ${input.botId}
                AND status IN ('starting', 'running', 'needsYou')
            `;
          const interruptedThreadIds = activeRows.map(({ threadId }) => threadId);
          runsToInterrupt = activeRows.flatMap(({ threadId, runId }) =>
            runId === null ? [] : [{ threadId, runId }],
          );

          if (interruptedThreadIds.length > 0) {
            yield* sql`
                UPDATE silan_bot_threads
                SET status = 'cancelled', updated_at = ${now}
                WHERE environment_id = ${owner.environmentId}
                  AND owner_scope = ${owner.ownerScope}
                  AND bot_id = ${input.botId}
                  AND status IN ('starting', 'running', 'needsYou')
              `;
          }

          let bot = current;
          if (input.hold) {
            const hold: SilanBotHold = {
              reason: "manual",
              at: now,
              ...(input.detail === undefined ? {} : { detail: input.detail }),
            };
            bot = {
              ...current,
              revision: nextRevision(current.revision),
              lifecycle: "paused",
              holds: [...current.holds.filter((item) => item.reason !== "manual"), hold].slice(-8),
              updatedAt: now,
            };
            yield* writeBotRow(bot, consecutiveFailures);
          }
          return { bot, interruptedThreadIds };
        }),
      });

      if (!committed.replayed) {
        if (orchestrator) {
          for (const target of runsToInterrupt) {
            yield* orchestrator
              .dispatch({
                type: "run.interrupt",
                commandId: CommandId.make(`silan-bot:stop:${target.threadId}:${target.runId}`),
                threadId: target.threadId,
                runId: target.runId,
              })
              .pipe(Effect.ignore);
          }
          // For threads whose runId was not cached yet, inspect projection runs.
          for (const threadId of committed.result.interruptedThreadIds) {
            if (runsToInterrupt.some((entry) => entry.threadId === threadId)) continue;
            const projection = Option.getOrUndefined(
              yield* orchestrator.getThreadRecords(threadId, ["runs"]).pipe(Effect.option),
            );
            const liveRun = projection?.runs.find((run) => isLiveWorkRun(run.status));
            if (liveRun) {
              yield* orchestrator
                .dispatch({
                  type: "run.interrupt",
                  commandId: CommandId.make(`silan-bot:stop:${threadId}:${liveRun.id}`),
                  threadId,
                  runId: liveRun.id,
                })
                .pipe(Effect.ignore);
            }
          }
        }
        yield* notify({
          type: "botsChanged",
          environmentId: committed.result.receipt.environmentId,
          ownerScope: committed.result.receipt.targetScope,
          sequence: committed.sequence,
          botIds: [input.botId],
        });
      }
      return committed.result;
    },
    Effect.catchTags({ SqlError: sqlFailed }),
  );

  const decideBotRequest = Effect.fn("SilanBotService.decideBotRequest")(
    function* (authorize: Authorize, input: SilanDecideBotRequestInput, notify: PublishBotEvent) {
      let runtimeAction:
        | {
            readonly threadId: ThreadId;
            readonly requestId: RuntimeRequestId;
            readonly kind: SilanBotDecision["kind"];
            readonly approve: boolean;
          }
        | undefined;

      const committed = yield* store.commitBotCommand({
        authorize,
        operation: "decideBotRequest",
        commandId: input.commandId,
        fingerprint: [input.decisionId, input.decision, input.reason ?? null],
        codec: decideRequestReceiptCodec,
        revisionOf: () => SilanRevision.make(1),
        mutate: Effect.fn("SilanBotService.decideBotRequest.apply")(function* (owner, now) {
          const [existingRow] = yield* sql<{ readonly json: string }>`
              SELECT decision_json AS json FROM silan_bot_decisions
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND decision_id = ${input.decisionId}
            `;
          if (!existingRow) return yield* fail("decisionNotFound");
          const current = decodeDecision(existingRow.json);

          if (input.decision === "undo") {
            if (!current.canUndo || current.verdict === "undone") {
              return yield* fail("cannotUndo");
            }
            const undone: SilanBotDecision = {
              ...current,
              verdict: "undone",
              reason: input.reason ?? current.reason,
              canUndo: false,
              decidedAt: now,
            };
            yield* recordDecisionRow(undone);
            return { decision: undone };
          }

          if (current.verdict !== "pendingUser") return yield* fail("invalidTransition");
          const approve = input.decision === "approve";
          const updated: SilanBotDecision = {
            ...current,
            verdict: approve ? "userApproved" : "userDenied",
            reason: input.reason ?? current.reason,
            decidedAt: now,
          };
          yield* recordDecisionRow(updated);
          yield* sql`
              UPDATE silan_bot_threads
              SET status = CASE WHEN status = 'needsYou' THEN 'running' ELSE status END,
                updated_at = ${now}
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND thread_id = ${current.threadId}
            `;
          if (current.runtimeRequestId !== null) {
            runtimeAction = {
              threadId: current.threadId,
              requestId: current.runtimeRequestId,
              kind: current.kind,
              approve,
            };
          }
          return { decision: updated };
        }),
      });

      if (!committed.replayed) {
        if (runtimeAction) {
          yield* respondToRuntimeRequest(
            runtimeAction.threadId,
            runtimeAction.requestId,
            runtimeAction.kind,
            runtimeAction.approve,
          );
        }
        const owner = yield* authorize;
        yield* publishActivityForBot(owner, committed.result.decision.botId, notify, null);
      }
      return committed.result;
    },
    Effect.catchTags({ SqlError: sqlFailed }),
  );

  const appendBotSkillNote = Effect.fn("SilanBotService.appendBotSkillNote")(
    function* (
      authorize: Authorize,
      input: SilanAppendBotSkillNoteInput,
      notifyNoteChange: (result: {
        readonly environmentId: SilanOwner["environmentId"];
        readonly ownerScope: SilanScopeId;
        readonly sequence: number;
        readonly change: SilanAppendBotSkillNoteResult["noteChange"];
      }) => Effect.Effect<void>,
    ) {
      const committed = yield* store.commitBotCommand({
        authorize,
        operation: "appendBotSkillNote",
        commandId: input.commandId,
        fingerprint: [
          input.botId,
          input.expectedNoteRevision,
          input.markdown,
          input.sourceThreadId ?? null,
        ],
        codec: appendSkillNoteReceiptCodec,
        revisionOf: ({ noteChange }) => noteChange.revision,
        mutate: Effect.fn("SilanBotService.appendBotSkillNote.apply")(function* (owner) {
          const botRow = yield* readBotRow(owner, input.botId);
          if (!botRow) return yield* fail("notFound");
          const skillNoteId = botRow.bot.skillNoteId;
          if (skillNoteId === null) return yield* fail("noteNotFound");
          if (botRow.bot.lifecycle === "archived") return yield* fail("botNotActive");

          const noteCmd = CommandId.make(`silan-bot:skill-append:${input.commandId}`);
          const noteCommitted = yield* notes
            .importMarkdown(
              Effect.succeed(owner),
              {
                commandId: noteCmd,
                objectId: skillNoteId,
                expectedRevision: input.expectedNoteRevision,
                markdown: input.markdown,
              },
              "silan",
              {
                botId: botRow.bot.id,
                sourceThreadId: input.sourceThreadId,
              },
            )
            .pipe(
              Effect.mapError((error) =>
                error._tag === "SilanRevisionConflictError"
                  ? fail("revisionConflict")
                  : fail("noteNotFound"),
              ),
            );
          const noteChange = noteCommitted.result.changes[0];
          if (!noteChange) return yield* fail("failed");
          return {
            noteChange,
            createdBlockIds: [...(noteCommitted.result.createdBlockIds ?? [])],
          };
        }),
      });
      if (!committed.replayed) {
        yield* notifyNoteChange({
          environmentId: committed.result.receipt.environmentId,
          ownerScope: committed.result.receipt.targetScope,
          sequence: committed.sequence,
          change: committed.result.noteChange,
        });
      }
      return committed.result;
    },
    Effect.catchTags({ SqlError: sqlFailed }),
  );

  const validateWorkBotScope = Effect.fn("SilanBotService.validateWorkBotScope")(function* (
    owner: SilanOwner,
    input: {
      readonly botId?: SilanBotId | undefined;
      readonly spaceId?: SilanSpaceId | undefined;
      readonly projectId?: ProjectId | undefined;
      readonly categories: ReadonlyArray<"read" | "write">;
    },
  ) {
    if (input.botId === undefined) return undefined;
    const botRow = yield* readBotRow(owner, input.botId);
    if (!botRow) return yield* fail("notFound");
    const { bot } = botRow;
    if (bot.lifecycle === "paused" || bot.holds.length > 0) return yield* fail("botPaused");
    if (bot.lifecycle !== "active") return yield* fail("botNotActive");
    const botsMap = yield* readBotsMap(owner);
    if (!evaluateOrgChain(bot, botsMap).healthy) return yield* fail("invalidOrgChain");

    if (
      bot.tenancy === "temporary" &&
      bot.spaceId !== undefined &&
      bot.spaceId !== null &&
      bot.spaceId !== input.spaceId
    ) {
      return yield* fail("crossSpaceForbidden");
    }

    if (input.spaceId !== undefined) {
      const spaceMembership = yield* readSpaceMembership(owner, input.spaceId, bot.id);
      if (!spaceMembership) return yield* fail("notSpaceMember");
      if (
        (spaceMembership.role === "reviewer" || spaceMembership.access === "readOnly") &&
        input.categories.includes("write")
      ) {
        return yield* fail("roleForbidden");
      }
      return { bot, membership: undefined, spaceMembership };
    }

    if (input.projectId !== undefined) {
      const membership = yield* readMembership(owner, input.projectId, bot.id);
      if (!membership) return yield* fail("notProjectMember");
      if (
        (membership.role === "reviewer" || membership.access === "readOnly") &&
        input.categories.includes("write")
      ) {
        return yield* fail("roleForbidden");
      }
      return { bot, membership, spaceMembership: undefined };
    }
    return { bot, membership: undefined, spaceMembership: undefined };
  });

  const prepareDelegatedWorkBot = Effect.fn("SilanBotService.prepareDelegatedWorkBot")(function* (
    owner: SilanOwner,
    input: {
      readonly botId: SilanBotId;
      readonly spaceId?: SilanSpaceId | undefined;
      readonly projectId?: ProjectId | undefined;
      readonly driver: string;
      readonly isGitRepository: boolean;
      readonly delegationSettings: SilanDelegationSettings;
    },
  ) {
    const botRow = yield* readBotRow(owner, input.botId);
    if (!botRow) return yield* fail("notFound");
    const { bot } = botRow;
    const botsMap = yield* readBotsMap(owner);

    if (
      bot.tenancy === "temporary" &&
      bot.spaceId !== undefined &&
      bot.spaceId !== null &&
      bot.spaceId !== input.spaceId
    ) {
      return yield* fail("crossSpaceForbidden");
    }

    let membership:
      | Pick<
          SilanBotProjectMembership,
          "role" | "access" | "whoCanAssign" | "maxHelpers" | "allowedActions"
        >
      | undefined;
    if (input.spaceId !== undefined) {
      membership = yield* readSpaceMembership(owner, input.spaceId, bot.id);
    } else if (input.projectId !== undefined) {
      membership = yield* readMembership(owner, input.projectId, bot.id);
    } else {
      // Sandbox-only Work without a repository runs with bounded workspace-write inside its temp dir.
      membership = {
        role: "member",
        access: "workspaceWrite",
        whoCanAssign: "silanOnly",
        maxHelpers: 0,
        allowedActions: [],
      };
    }

    const verdict = evaluateBotLaunch({
      bot,
      botsById: botsMap,
      membership,
      missingMembershipReason: input.spaceId !== undefined ? "notSpaceMember" : "notProjectMember",
      caller: { kind: "silan" },
      driver: input.driver,
      isGitRepository: input.isGitRepository,
      delegationSettings: input.delegationSettings,
    });
    if (!verdict.ok) return yield* verdict.error;

    const [govRow] =
      input.spaceId !== undefined
        ? yield* sql<{ readonly rulesNoteId: SilanWorkObjectId | null }>`
            SELECT rules_note_id AS rulesNoteId FROM silan_space_governance
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND space_id = ${input.spaceId}
          `
        : input.projectId === undefined
          ? [undefined]
          : yield* sql<{ readonly rulesNoteId: SilanWorkObjectId | null }>`
              SELECT rules_note_id AS rulesNoteId FROM silan_project_governance
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND project_id = ${input.projectId}
            `;

    const [skillMd, rulesMd] = yield* Effect.all([
      exportBoundedNote(owner, bot.skillNoteId),
      exportBoundedNote(owner, govRow?.rulesNoteId),
    ]);

    return {
      bot,
      plan: verdict.plan,
      guidanceHeader: formatBotGuidancePrompt({
        bot,
        roleInTask: verdict.plan.roleInTask,
        skillNoteMarkdown: skillMd,
        projectRulesMarkdown: rulesMd,
      }),
    };
  });

  const registerWorkThreadAssignment = Effect.fn("SilanBotService.registerWorkThreadAssignment")(
    function* (
      owner: SilanOwner,
      input: {
        readonly threadId: ThreadId;
        readonly botId: SilanBotId;
        readonly spaceId?: SilanSpaceId | null | undefined;
        readonly mountId?: SilanSpaceMountId | null | undefined;
        readonly projectId: ProjectId;
        readonly workId: SilanWorkId;
        readonly conversationId: SilanWork["conversationId"];
        readonly roleInTask: SilanBotThreadRole;
        readonly effectiveAccess: SilanBotAccessLevel;
        readonly headline: string;
        readonly now: string;
      },
    ) {
      const assignment: SilanBotThreadAssignment = {
        threadId: input.threadId,
        botId: input.botId,
        spaceId: input.spaceId ?? null,
        mountId: input.mountId ?? null,
        projectId: input.projectId,
        roleInTask: input.roleInTask,
        parentThreadId: null,
        delegationDepth: 0,
        effectiveAccess: input.effectiveAccess,
        workId: input.workId,
        groupId: null,
        conversationId: input.conversationId,
        headline: input.headline.slice(0, 240),
        createdAt: input.now,
        updatedAt: input.now,
      };
      yield* sql`
        INSERT INTO silan_bot_threads (
          environment_id, owner_scope, thread_id, bot_id, space_id, mount_id, project_id, role_in_task,
          parent_thread_id, delegation_depth, effective_access, work_id, group_id,
          conversation_id, status, provider_sequence, run_id, headline, assignment_json,
          created_at, updated_at
        ) VALUES (
          ${owner.environmentId}, ${owner.ownerScope}, ${input.threadId}, ${input.botId},
          ${input.spaceId ?? null}, ${input.mountId ?? null},
          ${input.projectId}, ${input.roleInTask}, NULL, 0, ${input.effectiveAccess},
          ${input.workId}, NULL, ${input.conversationId}, 'starting', 0, NULL,
          ${assignment.headline}, ${encodeAssignment(assignment)}, ${input.now}, ${input.now}
        )
        ON CONFLICT (environment_id, owner_scope, thread_id) DO UPDATE SET
          status = 'starting',
          space_id = excluded.space_id,
          mount_id = excluded.mount_id,
          headline = excluded.headline,
          assignment_json = excluded.assignment_json,
          updated_at = excluded.updated_at
      `;
      return assignment;
    },
  );

  const updateWorkThreadStatus = Effect.fn("SilanBotService.updateWorkThreadStatus")(function* (
    owner: SilanOwner,
    threadId: ThreadId,
    status: ThreadStatus,
    runId: RunId | undefined,
    providerSequence: number,
    at: string,
  ) {
    yield* sql`
      UPDATE silan_bot_threads
      SET status = ${status},
        provider_sequence = MAX(provider_sequence, ${providerSequence}),
        run_id = COALESCE(${runId ?? null}, run_id),
        updated_at = ${at}
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND thread_id = ${threadId}
    `;
  });

  const listActiveForContext = Effect.fn("SilanBotService.listActiveForContext")(
    (
      owner: SilanOwner,
      currentSpaceId?: SilanSpaceId | null,
      conversationId?: SilanConversationId,
    ) =>
      store
        .readSnapshot(
          Effect.gen(function* () {
            const [activeRows, groupRows] = yield* Effect.all([
              sql<{ readonly json: string }>`
                SELECT bot_json AS json FROM silan_bots
                WHERE environment_id = ${owner.environmentId}
                  AND owner_scope = ${owner.ownerScope}
                  AND lifecycle = 'active'
                ORDER BY sort_order ASC
              `,
              conversationId === undefined
                ? Effect.succeed([] as ReadonlyArray<{ readonly json: string }>)
                : sql<{ readonly json: string }>`
                    SELECT group_json AS json FROM silan_bot_groups
                    WHERE environment_id = ${owner.environmentId}
                      AND owner_scope = ${owner.ownerScope}
                      AND conversation_id = ${conversationId}
                      AND lifecycle = 'active'
                    LIMIT 1
                  `,
            ]);
            const group = groupRows[0] ? decodeGroup(groupRows[0].json) : undefined;
            if (activeRows.length === 0 && !group) {
              return {
                availableBots: [] as ReadonlyArray<AvailableBotContext>,
                currentGroup: undefined as CurrentGroupContext | undefined,
              };
            }
            const [botsMap, membershipRows, spaceMembershipRows, overrideRows] = yield* Effect.all([
              readBotsMap(owner),
              activeRows.length === 0
                ? Effect.succeed([] as ReadonlyArray<{ readonly json: string }>)
                : sql<{ readonly json: string }>`
                    SELECT membership_json AS json FROM silan_bot_project_memberships
                    WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
                    ORDER BY project_id ASC
                  `,
              activeRows.length === 0
                ? Effect.succeed([] as ReadonlyArray<{ readonly json: string }>)
                : sql<{ readonly json: string }>`
                    SELECT membership_json AS json FROM silan_space_bot_memberships
                    WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
                    ORDER BY space_id ASC
                  `,
              activeRows.length === 0 || (conversationId === undefined && !group)
                ? Effect.succeed([] as ReadonlyArray<StoredRunnerOverrideRow>)
                : sql<StoredRunnerOverrideRow>`
                    SELECT scope_kind AS scopeKind, scope_id AS scopeId, bot_id AS botId,
                      instance_id AS instanceId, model, updated_at AS updatedAt
                    FROM silan_bot_runner_overrides
                    WHERE environment_id = ${owner.environmentId}
                      AND owner_scope = ${owner.ownerScope}
                      AND (
                        (scope_kind = 'conversation' AND scope_id = ${conversationId ?? ""})
                        ${group ? sql`OR (scope_kind = 'group' AND scope_id = ${group.id})` : sql``}
                      )
                  `,
            ]);
            const groupRunnerOverrides = new Map<SilanBotId, SilanBotRunner>();
            const convRunnerOverrides = new Map<SilanBotId, SilanBotRunner>();
            for (const row of overrideRows) {
              const runner: SilanBotRunner = {
                instanceId: ProviderInstanceId.make(String(row.instanceId)),
                model: row.model,
              };
              if (row.scopeKind === "group") groupRunnerOverrides.set(row.botId, runner);
              else convRunnerOverrides.set(row.botId, runner);
            }
            const membershipsByBot = new Map<SilanBotId, SilanBotProjectMembership[]>();
            for (const { json } of membershipRows) {
              const m = decodeMembership(json);
              const list = membershipsByBot.get(m.botId) ?? [];
              list.push(m);
              membershipsByBot.set(m.botId, list);
            }
            const spaceMembershipsByBot = new Map<SilanBotId, SilanBotSpaceMembership[]>();
            for (const { json } of spaceMembershipRows) {
              const m = decodeSpaceMembership(json);
              const list = spaceMembershipsByBot.get(m.botId) ?? [];
              list.push(m);
              spaceMembershipsByBot.set(m.botId, list);
            }
            const availableBots: AvailableBotContext[] = [];
            for (const { json } of activeRows) {
              const bot = decodeBot(json);
              if (bot.holds.length > 0 || !evaluateOrgChain(bot, botsMap).healthy) continue;
              if (
                bot.tenancy === "temporary" &&
                bot.spaceId !== undefined &&
                bot.spaceId !== null &&
                bot.spaceId !== (currentSpaceId ?? null)
              ) {
                continue;
              }
              const spacesForBot = (spaceMembershipsByBot.get(bot.id) ?? []).map(
                ({ spaceId, role, access }) => ({
                  spaceId,
                  role,
                  access,
                }),
              );
              const effectiveRunner =
                groupRunnerOverrides.get(bot.id) ??
                convRunnerOverrides.get(bot.id) ??
                bot.defaultRunner;
              availableBots.push({
                botId: bot.id,
                name: bot.name,
                summary: utf8Prefix(bot.summary, 160),
                tenancy: bot.tenancy,
                runner: {
                  instanceId: String(effectiveRunner.instanceId),
                  model: effectiveRunner.model,
                },
                ...(bot.spaceId ? { spaceId: bot.spaceId } : {}),
                ...(spacesForBot.length > 0 ? { spaces: spacesForBot } : {}),
                projects: (membershipsByBot.get(bot.id) ?? []).map(
                  ({ projectId, role, access }) => ({
                    projectId,
                    role,
                    access,
                  }),
                ),
              });
              if (availableBots.length >= 16) break;
            }
            const currentGroup: CurrentGroupContext | undefined = group
              ? {
                  groupId: group.id,
                  title: group.title,
                  goal: group.goal,
                  lead:
                    group.lead.kind === "silan"
                      ? ({ kind: "silan" } as const)
                      : {
                          kind: "bot" as const,
                          botId: group.lead.botId,
                          name: botsMap.get(group.lead.botId)?.name ?? String(group.lead.botId),
                        },
                  members: group.members.map((member) => {
                    const bot = botsMap.get(member.botId);
                    return {
                      botId: member.botId,
                      name: bot?.name ?? String(member.botId),
                      role: member.role,
                      summary: bot ? utf8Prefix(bot.summary, 160) : "",
                    };
                  }),
                }
              : undefined;
            return { availableBots, currentGroup };
          }),
        )
        .pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const NOW_SURFACE_MAX_ATTENTION = 4;
  const NOW_SURFACE_MAX_DECISIONS = 4;
  const NOW_SURFACE_DECISION_WINDOW_MS = 30 * 60_000;

  const parseIsoMs = (iso: string | null | undefined): number => {
    if (!iso) return 0;
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? ms : 0;
  };

  const formatRunnerActor = (instanceId: string): string => {
    const normalized = instanceId.startsWith("acpRegistry_")
      ? instanceId.slice("acpRegistry_".length)
      : instanceId;
    switch (normalized) {
      case "codex":
        return "Codex";
      case "claude":
      case "claudeAgent":
        return "Claude";
      case "cursor":
        return "Cursor";
      case "opencode":
        return "OpenCode";
      case "antigravity":
        return "Antigravity";
      case "grok":
        return "Grok";
      case "kiro":
        return "Kiro";
      case "pi":
        return "Pi";
      case "devReplay":
        return "Replay";
      default:
        return normalized.length > 0
          ? `${normalized[0]!.toUpperCase()}${normalized.slice(1)}`
          : instanceId;
    }
  };

  const decisionKindLabel = (kind: SilanBotDecision["kind"]) => {
    switch (kind) {
      case "command":
        return "命令审批" as const;
      case "fileChange":
        return "文件修改审批" as const;
      case "clarification":
        return "需要澄清" as const;
      case "boundary":
        return "越界确认" as const;
      case "delegation":
        return "委派确认" as const;
    }
  };

  const readNowSurface = Effect.fn("SilanBotService.readNowSurface")(
    (
      owner: SilanOwner,
      options: {
        readonly nowMs: number;
        readonly previousUserMessageAt?: string;
        readonly timeZone?: string;
        readonly uiLocale?: string;
      },
    ): Effect.Effect<SilanNowSurfaceContext | undefined> =>
      store
        .readSnapshot(
          Effect.gen(function* () {
            const minWindowMs = options.nowMs - NOW_SURFACE_DECISION_WINDOW_MS;
            const prevMsgMs = options.previousUserMessageAt
              ? parseIsoMs(options.previousUserMessageAt)
              : 0;
            const hasPrevMsg = prevMsgMs > 0;
            const inDecisionWindow = (iso: string | null | undefined): boolean => {
              const atMs = parseIsoMs(iso);
              if (atMs <= 0 || atMs > options.nowMs || atMs < minWindowMs) return false;
              return hasPrevMsg ? atMs > prevMsgMs : true;
            };

            const [botRows, decisionRows, workRows] = yield* Effect.all([
              sql<{ readonly json: string }>`
                SELECT bot_json AS json FROM silan_bots
                WHERE environment_id = ${owner.environmentId}
                  AND owner_scope = ${owner.ownerScope}
                ORDER BY sort_order ASC
              `,
              sql<{ readonly json: string }>`
                SELECT decision_json AS json FROM silan_bot_decisions
                WHERE environment_id = ${owner.environmentId}
                  AND owner_scope = ${owner.ownerScope}
                  AND (verdict = 'pendingUser' OR verdict IN ('userApproved', 'userDenied'))
                ORDER BY created_at DESC LIMIT 32
              `,
              sql<{ readonly id: SilanWorkId; readonly json: string }>`
                SELECT id, work_json AS json FROM silan_work
                WHERE environment_id = ${owner.environmentId}
                  AND owner_scope = ${owner.ownerScope}
                ORDER BY rowid DESC LIMIT 64
              `,
            ]);

            const botsList = botRows.map(({ json }) => decodeBot(json));
            const botById = new Map<SilanBotId, SilanBot>(botsList.map((bot) => [bot.id, bot]));

            const workDelegations =
              workRows.length === 0
                ? new Map<SilanWorkId, NonNullable<SilanWork["delegation"]>>()
                : new Map(
                    (yield* sql<{ readonly workId: SilanWorkId; readonly json: string }>`
                      SELECT d.work_id AS workId, d.delegation_json AS json
                      FROM silan_work_delegations d
                      WHERE ${sql.in(
                        "d.work_id",
                        workRows.map(({ id }) => id),
                      )}
                        AND d.attempt = (
                          SELECT MAX(attempt) FROM silan_work_delegations WHERE work_id = d.work_id
                        )
                    `).map(({ workId, json }) => [
                      workId,
                      JSON.parse(json) as NonNullable<SilanWork["delegation"]>,
                    ]),
                  );

            const attentionCandidates: Array<{
              readonly recordedAtMs: number;
              readonly item: SilanNowSurfaceAttentionItem;
            }> = [];
            const decisionCandidates: Array<{
              readonly atMs: number;
              readonly item: SilanNowSurfaceRecentDecision;
            }> = [];
            const coveredWorkIds = new Set<SilanWorkId>();

            // 1. Bot governance decisions: pendingUser -> attention, userApproved/userDenied -> recentUserDecisions.
            for (const { json } of decisionRows) {
              const decision = decodeDecision(json);
              const bot = botById.get(decision.botId);
              if (decision.verdict === "pendingUser") {
                if (decision.workId !== null) coveredWorkIds.add(decision.workId);
                attentionCandidates.push({
                  recordedAtMs: parseIsoMs(decision.createdAt),
                  item: {
                    kind: "botDecision",
                    decisionId: decision.id,
                    botId: decision.botId,
                    ...(bot?.name ? { botName: bot.name } : {}),
                    decisionKind: decisionKindLabel(decision.kind),
                    prompt: utf8Prefix(decision.prompt, 160),
                    ...(decision.reason ? { reason: utf8Prefix(decision.reason, 120) } : {}),
                  },
                });
              } else if (
                (decision.verdict === "userApproved" || decision.verdict === "userDenied") &&
                decision.decidedAt !== null &&
                inDecisionWindow(decision.decidedAt)
              ) {
                decisionCandidates.push({
                  atMs: parseIsoMs(decision.decidedAt),
                  item: {
                    kind: "botDecision",
                    outcome: decision.verdict === "userApproved" ? "已批准" : "已拒绝",
                    titleOrName: bot?.name
                      ? `${bot.name}：${utf8Prefix(decision.prompt, 64)}`
                      : utf8Prefix(decision.prompt, 80),
                    at: decision.decidedAt,
                  },
                });
              }
            }

            // 2. Bots: proposed -> attention, recently decided proposals -> recentUserDecisions, counts -> selfState.
            let permanent = 0;
            let temporary = 0;
            let proposed = 0;
            let paused = 0;
            for (const bot of botsList) {
              if (bot.lifecycle === "proposed") {
                proposed += 1;
                if (bot.proposal !== null) {
                  attentionCandidates.push({
                    recordedAtMs: parseIsoMs(bot.updatedAt),
                    item: {
                      kind: "botProposal",
                      botId: bot.id,
                      name: bot.name,
                      summary: utf8Prefix(bot.summary, 120),
                      tenancy: bot.tenancy === "temporary" ? "临时" : "常驻",
                      rationale: utf8Prefix(bot.proposal.rationale, 160),
                    },
                  });
                }
              } else if (bot.lifecycle === "paused") {
                paused += 1;
              } else if (bot.lifecycle === "active") {
                if (bot.tenancy === "temporary") temporary += 1;
                else permanent += 1;
              }

              if (bot.proposal !== null && bot.lifecycle !== "proposed") {
                const decidedAt = bot.proposal.decidedAt ?? bot.updatedAt;
                if (inDecisionWindow(decidedAt)) {
                  const rejected =
                    bot.proposal.decision === "rejected" ||
                    (bot.proposal.decision === undefined && bot.lifecycle === "archived");
                  decisionCandidates.push({
                    atMs: parseIsoMs(decidedAt),
                    item: {
                      kind: "botProposal",
                      outcome: rejected ? "已拒绝" : "已接受",
                      titleOrName: bot.name,
                      at: decidedAt,
                    },
                  });
                }
              }
            }

            // 3. Silan Works: pending/attention states + recent user decisions.
            for (const { id, json } of workRows) {
              const decoded = decodeWork(json);
              const delegation = workDelegations.get(id);
              const work: SilanWork = delegation ? { ...decoded, delegation } : decoded;
              const result = work.delegation?.result;
              const resultStatus =
                result?.status === "awaitingVerification" ? "executed" : result?.status;

              if (work.approval?.by === "user" && inDecisionWindow(work.approval.at)) {
                decisionCandidates.push({
                  atMs: parseIsoMs(work.approval.at),
                  item: {
                    kind: "work",
                    outcome: "已批准",
                    titleOrName: utf8Prefix(work.title, 120),
                    at: work.approval.at,
                  },
                });
              }
              if (
                work.status === "revoked" &&
                work.revokedAt !== undefined &&
                inDecisionWindow(work.revokedAt)
              ) {
                decisionCandidates.push({
                  atMs: parseIsoMs(work.revokedAt),
                  item: {
                    kind: "work",
                    outcome: "已撤销",
                    titleOrName: utf8Prefix(work.title, 120),
                    at: work.revokedAt,
                  },
                });
              }
              if (
                (resultStatus === "userAccepted" || resultStatus === "userRejected") &&
                result?.verification?.at !== undefined &&
                inDecisionWindow(result.verification.at)
              ) {
                decisionCandidates.push({
                  atMs: parseIsoMs(result.verification.at),
                  item: {
                    kind: "work",
                    outcome: resultStatus === "userAccepted" ? "已验收通过" : "已退回",
                    titleOrName: utf8Prefix(work.title, 120),
                    at: result.verification.at,
                  },
                });
              }

              if (coveredWorkIds.has(work.id) || work.status === "revoked") continue;
              const expired =
                work.status === "proposed" && parseIsoMs(work.expiresAt) <= options.nowMs;
              const approval = expired ? "expired" : work.status;
              const execution = work.delegation?.status;
              const bot = work.botId === undefined ? undefined : botById.get(work.botId);
              const runnerInstanceId =
                work.delegation?.instanceId ?? work.approval?.selectedInstanceId;
              const actorName =
                bot?.name ??
                (runnerInstanceId === undefined ? undefined : formatRunnerActor(runnerInstanceId));

              if (approval === "proposed") {
                attentionCandidates.push({
                  recordedAtMs: parseIsoMs(work.approval?.at ?? work.expiresAt),
                  item: {
                    kind: "work",
                    workId: work.id,
                    conversationId: work.conversationId,
                    title: utf8Prefix(work.title, 120),
                    state: "待审批",
                    ...(actorName ? { actorName } : {}),
                    ...(work.approval?.reason
                      ? { reason: utf8Prefix(work.approval.reason, 120) }
                      : {}),
                  },
                });
                continue;
              }
              if (resultStatus === "boundaryViolation") {
                attentionCandidates.push({
                  recordedAtMs: parseIsoMs(
                    work.approval?.boundary?.at ?? work.delegation?.finishedAt,
                  ),
                  item: {
                    kind: "work",
                    workId: work.id,
                    conversationId: work.conversationId,
                    title: utf8Prefix(work.title, 120),
                    state: "越界",
                    ...(actorName ? { actorName } : {}),
                    ...(work.approval?.boundary?.summary
                      ? { reason: utf8Prefix(work.approval.boundary.summary, 120) }
                      : {}),
                  },
                });
                continue;
              }
              if (
                (approval === "approved" || approval === "expired") &&
                (resultStatus === "verified" || resultStatus === "verificationFailed")
              ) {
                attentionCandidates.push({
                  recordedAtMs: parseIsoMs(work.delegation?.finishedAt ?? work.approval?.at),
                  item: {
                    kind: "work",
                    workId: work.id,
                    conversationId: work.conversationId,
                    title: utf8Prefix(work.title, 120),
                    state: "待验收",
                    ...(actorName ? { actorName } : {}),
                  },
                });
                continue;
              }
              if (execution === "clarification") {
                const clarificationText = work.delegation?.events.at(-1)?.text?.trim();
                attentionCandidates.push({
                  recordedAtMs: parseIsoMs(
                    work.delegation?.events.at(-1)?.at ?? work.delegation?.requestedAt,
                  ),
                  item: {
                    kind: "work",
                    workId: work.id,
                    conversationId: work.conversationId,
                    title: utf8Prefix(work.title, 120),
                    state: "待澄清",
                    ...(actorName ? { actorName } : {}),
                    ...(clarificationText ? { reason: utf8Prefix(clarificationText, 120) } : {}),
                  },
                });
                continue;
              }
              if (execution === "failed" || execution === "needsVerification") {
                const failedAtMs = parseIsoMs(
                  work.delegation?.finishedAt ??
                    work.delegation?.events.at(-1)?.at ??
                    work.delegation?.requestedAt,
                );
                if (failedAtMs >= minWindowMs) {
                  const errorText = work.delegation?.events.at(-1)?.text?.trim();
                  attentionCandidates.push({
                    recordedAtMs: failedAtMs,
                    item: {
                      kind: "work",
                      workId: work.id,
                      conversationId: work.conversationId,
                      title: utf8Prefix(work.title, 120),
                      state: "刚失败",
                      ...(actorName ? { actorName } : {}),
                      ...(errorText ? { reason: utf8Prefix(errorText, 120) } : {}),
                    },
                  });
                }
              }
            }

            const attention = attentionCandidates
              .sort((a, b) => b.recordedAtMs - a.recordedAtMs)
              .slice(0, NOW_SURFACE_MAX_ATTENTION)
              .map(({ item }) => item);
            const recentUserDecisions = decisionCandidates
              .sort((a, b) => b.atMs - a.atMs)
              .slice(0, NOW_SURFACE_MAX_DECISIONS)
              .map(({ item }) => item);

            const localTimeOfDay = formatSilanLocalTimeOfDay(options.nowMs, options.timeZone);
            const uiLocale = options.uiLocale?.trim() || undefined;
            const hasBots = permanent + temporary + proposed + paused > 0;
            const selfState =
              localTimeOfDay !== undefined || uiLocale !== undefined || hasBots
                ? {
                    ...(localTimeOfDay === undefined ? {} : { localTimeOfDay }),
                    ...(uiLocale === undefined ? {} : { uiLocale }),
                    ...(hasBots ? { bots: { permanent, temporary, proposed, paused } } : {}),
                  }
                : undefined;

            if (
              attention.length === 0 &&
              recentUserDecisions.length === 0 &&
              selfState === undefined
            ) {
              return undefined;
            }

            return {
              ...(attention.length === 0 ? {} : { attention }),
              ...(recentUserDecisions.length === 0 ? {} : { recentUserDecisions }),
              ...(selfState === undefined ? {} : { selfState }),
            };
          }),
        )
        .pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const buildCodingProviderSetupCard = Effect.fn("SilanBotService.buildCodingProviderSetupCard")(
    function* (
      owner: SilanOwner,
      options: {
        readonly requestedBotName?: string | undefined;
        readonly requestedTemplateId?: SilanBotTemplateId | undefined;
      } = {},
    ): Effect.fn.Return<SilanCodingProviderSetupCard> {
      const platformOs = toCodingPlatformOs(yield* HostProcess.Platform);
      const providers = providerRegistry ? yield* providerRegistry.getProviders : [];
      const serverSettings = settingsService
        ? yield* settingsService.getSettings.pipe(Effect.option)
        : Option.none();
      const providerInstances = Option.isSome(serverSettings)
        ? serverSettings.value.providerInstances
        : undefined;

      const priorityRank = (driver: string): number => {
        const index = PROVIDER_SETUP_PRIORITY.indexOf(
          driver as (typeof PROVIDER_SETUP_PRIORITY)[number],
        );
        return index === -1 ? PROVIDER_SETUP_PRIORITY.length : index;
      };

      const rawOptions: Array<{
        readonly priority: number;
        readonly option: SilanCodingProviderSetupOption;
      }> = [];
      for (const provider of providers) {
        if (provider.instanceId === "devReplay" || provider.driver === "devReplay") continue;
        if (provider.availability === "unavailable") continue;
        const terminalCommand = resolveCodingProviderCliInstallCommand(provider.driver, platformOs);
        const instanceConfig = providerInstances?.[provider.instanceId]?.config as
          | { readonly setupMode?: unknown; readonly binaryPath?: unknown }
          | undefined;
        const binaryPath =
          typeof instanceConfig?.binaryPath === "string" ? instanceConfig.binaryPath.trim() : "";
        const supportsManagedInstall =
          provider.setup?.canInstall === true ||
          (provider.setup?.canInstall !== false &&
            ((provider.driver === "codex" &&
              instanceConfig?.setupMode !== "system" &&
              (binaryPath === "" || binaryPath === "codex")) ||
              (provider.driver === "antigravity" && binaryPath === "")));
        const installMethod: SilanCodingProviderInstallMethod = provider.installed
          ? "settingsOnly"
          : supportsManagedInstall
            ? "managed"
            : terminalCommand !== undefined
              ? "terminal"
              : "settingsOnly";
        const authenticated =
          provider.auth.status === "authenticated" ||
          (provider.auth.status === "unknown" && !provider.setup?.canAuthenticate);

        rawOptions.push({
          priority: priorityRank(provider.driver),
          option: {
            instanceId: provider.instanceId,
            driver: provider.driver,
            displayName: formatCodingProviderDisplayName(provider),
            installed: provider.installed,
            authenticated,
            installMethod,
            ...(installMethod === "terminal" && terminalCommand !== undefined
              ? { terminalCommand }
              : {}),
            settingsPath: "/settings/providers",
            settingsSearch: {
              environmentId: owner.environmentId,
              instanceId: provider.instanceId,
            },
          },
        });
      }

      const orderedOptions = rawOptions
        .toSorted((a, b) => a.priority - b.priority)
        .slice(0, 16)
        .map(({ option }) => option);

      return {
        reason: "needsCodingProvider",
        environmentId: owner.environmentId,
        platformOs,
        ...(options.requestedBotName ? { requestedBotName: options.requestedBotName } : {}),
        ...(options.requestedTemplateId
          ? { requestedTemplateId: options.requestedTemplateId }
          : {}),
        settingsPath: "/settings/providers",
        options: orderedOptions,
      };
    },
  );

  const proposeFromRun = Effect.fn("SilanBotService.proposeFromRun")(function* (
    authorize: Authorize,
    input: {
      readonly commandId: CommandId;
      readonly conversationId: SilanConversationId;
      readonly runId: SilanRunId;
      readonly spaceId?: SilanSpaceId | null | undefined;
      readonly templateId?: SilanBotTemplateId | undefined;
      readonly avatarPresetId?: string | undefined;
      readonly name: string;
      readonly summary: string;
      readonly instructions?: string | undefined;
      readonly rationale: string;
      readonly tenancy: SilanBotTenancy;
      readonly suggestedProjects?:
        | ReadonlyArray<{
            readonly projectId: ProjectId;
            readonly role: SilanBotProjectRole;
          }>
        | undefined;
      readonly suggestedSpaces?:
        | ReadonlyArray<{
            readonly spaceId: SilanSpaceId;
            readonly role: SilanBotProjectRole;
          }>
        | undefined;
    },
    notify: PublishBotEvent,
  ): Effect.fn.Return<SilanProposeFromRunResult, SilanBotRpcError> {
    const template =
      input.templateId === undefined ? undefined : findSilanBotTemplate(input.templateId);
    if (input.templateId !== undefined && !template) {
      return yield* fail("templateNotFound");
    }
    const owner = yield* authorize;
    if (input.suggestedProjects?.length && projects) {
      const { projects: snapshotProjects } = yield* projects.snapshot.pipe(
        Effect.mapError(() => fail("failed")),
      );
      const validIds = new Set(snapshotProjects.map(({ id }) => id));
      for (const { projectId } of input.suggestedProjects) {
        if (!validIds.has(projectId)) return yield* fail("projectNotFound");
      }
    }
    const boundSpaceId =
      input.tenancy === "temporary" && input.spaceId !== undefined ? input.spaceId : null;
    if (input.suggestedSpaces?.length || boundSpaceId !== null) {
      if (boundSpaceId !== null) {
        yield* requireSpaceExists(owner, boundSpaceId).pipe(
          Effect.catchTags({ SqlError: sqlFailed }),
        );
      }
      const seenSpaces = new Set<SilanSpaceId>();
      for (const { spaceId } of input.suggestedSpaces ?? []) {
        if (seenSpaces.has(spaceId)) return yield* fail("duplicateSpaceMembership");
        seenSpaces.add(spaceId);
        if (boundSpaceId !== null && spaceId !== boundSpaceId) {
          return yield* fail("crossSpaceForbidden");
        }
        yield* requireSpaceExists(owner, spaceId).pipe(Effect.catchTags({ SqlError: sqlFailed }));
      }
    }
    const defaultRunner = yield* selectDefaultBotRunner(template?.runnerPreference.drivers);
    if (!defaultRunner) {
      const card = yield* buildCodingProviderSetupCard(owner, {
        requestedBotName: input.name,
        ...(input.templateId === undefined ? {} : { requestedTemplateId: input.templateId }),
      });
      return { kind: "needsCodingProvider" as const, card };
    }
    const suggestedMemberships = (input.suggestedProjects ?? []).map(({ projectId, role }) => ({
      projectId,
      role,
      access: role === "reviewer" ? ("readOnly" as const) : ("workspaceWrite" as const),
      maxHelpers: role === "lead" ? 2 : 0,
    }));
    const suggestedSpaceMemberships: Array<SilanBotSuggestedSpaceMembership> = (
      input.suggestedSpaces ?? []
    ).map(({ spaceId, role }) => ({
      spaceId,
      role,
      access: role === "reviewer" ? ("readOnly" as const) : ("workspaceWrite" as const),
      maxHelpers: role === "lead" ? 2 : 0,
    }));
    if (
      boundSpaceId !== null &&
      !suggestedSpaceMemberships.some((entry) => entry.spaceId === boundSpaceId)
    ) {
      suggestedSpaceMemberships.push({
        spaceId: boundSpaceId,
        role: template?.defaultRole ?? "member",
        access: template?.defaultAccess ?? "workspaceWrite",
        maxHelpers: 0,
      });
    }
    const avatarSeed = input.avatarPresetId?.trim() || template?.avatarPresetId;
    const result = yield* mutateBot(
      authorize,
      {
        commandId: input.commandId,
        change: {
          action: "propose",
          name: input.name,
          ...(avatarSeed ? { avatar: { seed: avatarSeed } } : {}),
          summary: input.summary,
          ...(input.instructions === undefined ? {} : { instructions: input.instructions }),
          ...(template ? { templateId: template.id } : {}),
          tenancy: input.tenancy,
          ...(boundSpaceId === null ? {} : { spaceId: boundSpaceId }),
          defaultRunner,
          proposal: {
            rationale: input.rationale,
            sourceConversationId: input.conversationId,
            sourceRunId: input.runId,
            ...(template ? { templateId: template.id } : {}),
            suggestedMemberships,
            ...(suggestedSpaceMemberships.length > 0 ? { suggestedSpaceMemberships } : {}),
          },
        },
      },
      notify,
    );
    const draft: SilanBotProposalDraft = {
      botId: result.bot.id,
      revision: result.bot.revision,
      name: result.bot.name,
      avatar: result.bot.avatar,
      summary: result.bot.summary,
      instructions: result.bot.instructions,
      tenancy: result.bot.tenancy,
      spaceId: result.bot.spaceId ?? null,
      ...(result.bot.templateId === undefined ? {} : { templateId: result.bot.templateId }),
      defaultRunner: result.bot.defaultRunner,
      rationale: input.rationale,
      suggestedMemberships,
      ...(suggestedSpaceMemberships.length > 0 ? { suggestedSpaceMemberships } : {}),
    };
    return { kind: "proposed" as const, result, draft };
  });

  const createFromTemplateRun = Effect.fn("SilanBotService.createFromTemplateRun")(function* (
    authorize: Authorize,
    input: SilanCreateBotFromTemplateInput,
    notify: PublishBotEvent,
  ): Effect.fn.Return<SilanCreateFromTemplateRunResult, SilanBotRpcError> {
    const template = findSilanBotTemplate(input.templateId);
    if (!template) return yield* fail("templateNotFound");
    const owner = yield* authorize;
    if (input.defaultRunner === undefined) {
      const picked = yield* selectDefaultBotRunner(template.runnerPreference.drivers);
      if (!picked) {
        const locale = input.locale ?? "zh";
        const card = yield* buildCodingProviderSetupCard(owner, {
          requestedBotName: input.name ?? template.name[locale],
          requestedTemplateId: template.id,
        });
        return { kind: "needsCodingProvider" as const, card };
      }
    }
    const result = yield* createFromTemplate(authorize, input, notify);
    return { kind: "created" as const, result };
  });

  const createFromTemplate = Effect.fn("SilanBotService.createFromTemplate")(function* (
    authorize: Authorize,
    input: SilanCreateBotFromTemplateInput,
    notify: PublishBotEvent,
  ): Effect.fn.Return<SilanCreateBotFromTemplateResult, SilanBotRpcError> {
    const template = findSilanBotTemplate(input.templateId);
    if (!template) return yield* fail("templateNotFound");
    const locale = input.locale ?? "zh";
    const name = input.name ?? template.name[locale];
    const summary = input.summary ?? template.summary[locale];
    const instructions = input.instructions ?? template.instructions[locale];
    const avatar = input.avatar ?? { seed: template.avatarPresetId };
    const tenancy = input.tenancy ?? template.defaultTenancy;
    const boundSpaceId = input.spaceId ?? null;

    const prepare = Effect.gen(function* (): Effect.fn.Return<
      SilanBotRunner,
      SilanBotError | SilanAccessDeniedError
    > {
      yield* authorize;
      if (input.defaultRunner !== undefined) {
        yield* validateReadyRunner(input.defaultRunner);
        return input.defaultRunner;
      }
      const picked = yield* selectDefaultBotRunner(template.runnerPreference.drivers);
      if (!picked) return yield* fail("providerUnavailable");
      return picked;
    });

    const committed = yield* store
      .commitBotCommand({
        authorize,
        operation: "createBotFromTemplate",
        commandId: input.commandId,
        fingerprint: [stableStringify(input)],
        codec: mutateBotReceiptCodec,
        revisionOf: ({ bot }) => bot.revision,
        prepare,
        mutate: Effect.fn("SilanBotService.createFromTemplate.apply")(
          function* (owner, now, preparedEffect) {
            const resolvedRunner = yield* preparedEffect;
            if (!resolvedRunner) return yield* fail("providerUnavailable");
            yield* ensureScopeState(owner, now);

            const id =
              input.botId ??
              SilanBotId.make(`bot_${(yield* random.uuidV4()).replaceAll("-", "").slice(0, 16)}`);
            const existing = yield* readBotRow(owner, id);
            if (existing) return yield* fail("invalidTransition");
            if (tenancy === "permanent" && boundSpaceId !== null) {
              return yield* fail("invalidTransition");
            }
            if (boundSpaceId !== null) {
              yield* requireSpaceExists(owner, boundSpaceId);
            }
            if (tenancy !== "temporary" && input.categoryId) {
              const cats = yield* readCategories(owner);
              if (!cats.some((cat) => cat.id === input.categoryId)) {
                return yield* fail("categoryNotFound");
              }
            }

            let createdSkillNoteId: SilanWorkObjectId | undefined;
            let skillNoteId: SilanWorkObjectId | null = null;
            if (input.createSkillNote !== false) {
              createdSkillNoteId = yield* createLinkedNote(
                owner,
                `${input.commandId}:${id}:skill`,
                `${name} · 它的本事`,
                instructions || summary,
              );
              skillNoteId = createdSkillNoteId;
            }

            const bot: SilanBot = {
              id,
              environmentId: owner.environmentId,
              ownerScope: owner.ownerScope,
              revision: SilanRevision.make(1),
              name,
              avatar,
              summary,
              instructions,
              source: "ownerCreated",
              tenancy,
              spaceId: boundSpaceId,
              templateId: template.id,
              originText: null,
              leaveAt: null,
              lifecycle: "active",
              holds: [],
              reportsTo: { kind: "silan" as const },
              defaultRunner: resolvedRunner,
              budgetPolicy: {
                maxConsecutiveFailures: SILAN_BOT_DEFAULT_MAX_FAILURES,
              },
              skillNoteId,
              categoryId: tenancy === "temporary" ? null : (input.categoryId ?? null),
              pinnedAt: null,
              sortOrder: Date.parse(now),
              proposal: null,
              createdAt: now,
              updatedAt: now,
            };
            yield* writeBotRow(bot, 0);

            const memberships: SilanBotProjectMembership[] = [];
            for (const patch of input.memberships ?? []) {
              memberships.push(
                yield* upsertMembershipRow(owner, patch.projectId, bot.id, patch, "user", now),
              );
            }
            const spaceMemberships: SilanBotSpaceMembership[] = [];
            const grantedSpaces = new Set<SilanSpaceId>();
            for (const patch of input.spaceMemberships ?? []) {
              if (grantedSpaces.has(patch.spaceId)) {
                return yield* fail("duplicateSpaceMembership");
              }
              if (boundSpaceId !== null && patch.spaceId !== boundSpaceId) {
                return yield* fail("crossSpaceForbidden");
              }
              yield* requireSpaceExists(owner, patch.spaceId);
              spaceMemberships.push(
                yield* upsertSpaceMembershipRow(owner, patch.spaceId, bot.id, patch, "user", now),
              );
              grantedSpaces.add(patch.spaceId);
            }
            if (boundSpaceId !== null && !grantedSpaces.has(boundSpaceId)) {
              spaceMemberships.push(
                yield* upsertSpaceMembershipRow(
                  owner,
                  boundSpaceId,
                  bot.id,
                  { role: template.defaultRole, access: template.defaultAccess },
                  "user",
                  now,
                ),
              );
            }

            return {
              bot,
              memberships,
              spaceMemberships,
              ...(createdSkillNoteId === undefined ? {} : { createdSkillNoteId }),
            };
          },
        ),
      })
      .pipe(Effect.catchTags({ SqlError: Effect.die }));

    if (!committed.replayed) {
      yield* notify({
        type: "botsChanged",
        environmentId: committed.result.receipt.environmentId,
        ownerScope: committed.result.receipt.targetScope,
        sequence: committed.sequence,
        botIds: [committed.result.bot.id],
      });
    }
    return committed.result;
  });

  return {
    getRoster,
    listTemplates,
    createFromTemplate,
    createFromTemplateRun,
    buildCodingProviderSetupCard,
    mutateBot,
    mutateCategory,
    setProjectGovernance,
    setSpaceGovernance,
    mutateGroup,
    launchBotThread,
    setBotRunnerOverride,
    stopBot,
    decideBotRequest,
    appendBotSkillNote,
    recover,
    listActiveForContext,
    readNowSurface,
    proposeFromRun,
    validateWorkBotScope,
    prepareDelegatedWorkBot,
    registerWorkThreadAssignment,
    updateWorkThreadStatus,
    evaluateAndRecordThreadRequest,
    recordBotOutcome,
    publishActivityForBot,
    isLiveThreadStatus,
    isSilanBotError,
  };
});

export class SilanBotService extends Context.Service<
  SilanBotService,
  Effect.Success<typeof make>
>()("t3/silan/execution/SilanBotService") {}

export const layer = Layer.effect(SilanBotService, make);
