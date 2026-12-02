import {
  SilanCredentialRequestId,
  SilanCredentialRequestRecord,
  SilanCredentialServiceKind,
} from "./credentialSchemas.ts";
import { SilanInferenceCategory, SilanWorkingRuleKey, SilanWorkingRuleValue } from "./inference.ts";
import {
  SilanMemoryConsolidationBatch,
  SilanMemoryConsolidationBatchId,
  SilanMemoryConsolidationDailyUsage,
  SilanMemoryConsolidationMode,
  SilanMemoryConsolidationScope,
  SilanMemoryEntryError,
  SilanMemoryRestorationId,
  SilanMemoryRestorationRecord,
  SilanRunMemoryUse,
} from "./memory.ts";
import { SilanWorkId, SilanWorkProgressStep, SilanWorkTestCount } from "./delegation.ts";
export { SilanMemoryEntryError, SilanRunMemoryUse };
import { SilanReasoningEffort } from "../settings.ts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";
import * as SchemaTransformation from "effect/SchemaTransformation";

import {
  AuthDiagnosticsReadScope,
  AuthEnvironmentMaintainScope,
  type AuthEnvironmentScope,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthPreviewOperateScope,
  AuthProvidersManageScope,
  AuthRelayReadScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
} from "../auth.ts";
import {
  CommandId,
  EnvironmentId,
  ForwardCompatibleUnion,
  ForwardCompatibleUnionArray,
  hasUnknownUnionTag,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
} from "../baseSchemas.ts";
import {
  SilanBotDecision,
  SilanBotId,
  SilanBotLiveActivity,
  SilanBotProposalDraft,
  SilanCodingProviderSetupCard,
  SilanConversation,
  SilanExperience,
  SilanExperienceRef,
  SilanMatter,
  SilanMatterFields,
  SilanMatterId,
  SilanMemory,
  SilanMemoryId,
  SilanMemoryKind,
  SilanMemoryOrigin,
  SilanMemoryReference,
  SilanMemoryText,
  SilanNoteChange,
  SilanScopeContextEpoch,
  SilanUnderstanding,
  SilanUnderstandingId,
  SilanUnderstandingOrigin,
  SilanUnderstandingScope,
  SilanUnderstandingText,
  SilanConversationId,
  SilanConversationMessage,
  SilanConversationTitle,
  SilanLifecycle,
  SilanMessageAttachments,
  SilanMessageContentOrEmpty,
  SilanMessageInputMetadata,
  SilanObjectRef,
  SilanMessageId,
  SilanQueuedMessage,
  SilanQueuedMessageId,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  SilanSpaceId,
  SilanSpaceMountId,
  SilanSpaceStatus,
  SilanRunId,
  SilanWorkObjectId,
  isWellFormedUnicode,
} from "./domain.ts";

export const SILAN_WS_METHODS = {
  silanCreateConversation: "silan.createConversation",
  silanForkConversation: "silan.forkConversation",
  silanConfigureMcp: "silan.configureMcp",
  silanListCredentials: "silan.listCredentials",
  silanListCredentialAudit: "silan.listCredentialAudit",
  silanCreateCredential: "silan.createCredential",
  silanRotateCredential: "silan.rotateCredential",
  silanUpdateCredentialScope: "silan.updateCredentialScope",
  silanRevokeCredential: "silan.revokeCredential",
  silanListCredentialRequests: "silan.listCredentialRequests",
  silanAnswerCredentialRequest: "silan.answerCredentialRequest",
  silanAppendUserMessage: "silan.appendUserMessage",
  silanEditAndResendLastMessage: "silan.editAndResendLastMessage",
  silanListQueue: "silan.listQueue",
  silanMutateQueue: "silan.mutateQueue",
  silanStopRun: "silan.stopRun",
  silanSetConversationTitle: "silan.setConversationTitle",
  silanSetConversationSpace: "silan.setConversationSpace",
  silanGetConversation: "silan.getConversation",
  silanListConversations: "silan.listConversations",
  silanListMessages: "silan.listMessages",
  silanListSpaces: "silan.listSpaces",
  silanGetSpace: "silan.getSpace",
  silanMutateSpace: "silan.mutateSpace",
  silanListMountableProjects: "silan.listMountableProjects",
  silanMutateSpaceMount: "silan.mutateSpaceMount",
  silanListNotes: "silan.listNotes",
  silanGetNote: "silan.getNote",
  silanListNoteHistory: "silan.listNoteHistory",
  silanGetNoteHistory: "silan.getNoteHistory",
  silanMutateNotes: "silan.mutateNotes",
  silanRewriteNoteSelection: "silan.rewriteNoteSelection",
  silanApplyNoteRewrite: "silan.applyNoteRewrite",
  silanListMemories: "silan.listMemories",
  silanInspectMemory: "silan.inspectMemory",
  silanMutateMemory: "silan.mutateMemory",
  silanListMemoryEntries: "silan.listMemoryEntries",
  silanSearchMemoryEntries: "silan.searchMemoryEntries",
  silanMutateMemoryEntry: "silan.mutateMemoryEntry",
  silanListMemoryAccessLog: "silan.listMemoryAccessLog",
  silanListMemoryGrants: "silan.listMemoryGrants",
  silanRevokeMemoryGrant: "silan.revokeMemoryGrant",
  silanListConsolidationRuns: "silan.listConsolidationRuns",
  silanRunMemoryConsolidation: "silan.runMemoryConsolidation",
  silanUndoConsolidationBatch: "silan.undoConsolidationBatch",
  silanAcknowledgeMemoryRestoration: "silan.acknowledgeMemoryRestoration",
  silanListWork: "silan.listWork",
  silanApproveWork: "silan.approveWork",
  silanRevokeWork: "silan.revokeWork",
  silanStartWork: "silan.startWork",
  silanCancelWork: "silan.cancelWork",
  silanAcceptWork: "silan.acceptWork",
  silanRejectWork: "silan.rejectWork",
  silanListMatters: "silan.listMatters",
  silanMutateMatter: "silan.mutateMatter",
  silanListUnderstanding: "silan.listUnderstanding",
  silanMutateUnderstanding: "silan.mutateUnderstanding",
  silanGetBotRoster: "silan.getBotRoster",
  silanListBotTemplates: "silan.listBotTemplates",
  silanCreateBotFromTemplate: "silan.createBotFromTemplate",
  silanMutateBot: "silan.mutateBot",
  silanMutateBotCategory: "silan.mutateBotCategory",
  silanSetProjectGovernance: "silan.setProjectGovernance",
  silanSetSpaceGovernance: "silan.setSpaceGovernance",
  silanMutateBotGroup: "silan.mutateBotGroup",
  silanLaunchBotThread: "silan.launchBotThread",
  silanSetBotRunnerOverride: "silan.setBotRunnerOverride",
  silanStopBot: "silan.stopBot",
  silanDecideBotRequest: "silan.decideBotRequest",
  silanAppendBotSkillNote: "silan.appendBotSkillNote",
  silanSubscribe: "silan.subscribe",
  silanSubscribeRuns: "silan.subscribeRuns",
} as const;

// Core owner client scopes present on both current and pre-19108aa7b4 standard pairing grants.
export const SILAN_OWNER_CLIENT_SCOPES = [
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  AuthProvidersManageScope,
  AuthEnvironmentMaintainScope,
  AuthPreviewOperateScope,
  AuthDiagnosticsReadScope,
  AuthTerminalReadScope,
  AuthTerminalOperateScope,
  AuthSourceControlWriteScope,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthRelayReadScope,
] as const satisfies ReadonlyArray<AuthEnvironmentScope>;

export const SILAN_MATERIAL_MAX_BYTES = 32_768;
export const SILAN_MATERIAL_MAX_COUNT = 2;
export const SILAN_QUEUE_MAX_ITEMS = 8;
const utf8 = new TextEncoder();

export const SilanMaterialInput = Schema.Struct({
  name: Schema.NonEmptyString.check(Schema.isMaxLength(160)),
  text: Schema.String.check(Schema.isMaxLength(SILAN_MATERIAL_MAX_BYTES)),
}).check(
  Schema.makeFilter(
    ({ name, text }) =>
      (isWellFormedUnicode(name) &&
        isWellFormedUnicode(text) &&
        !text.includes("\0") &&
        utf8.encode(text).byteLength <= SILAN_MATERIAL_MAX_BYTES) ||
      "Expected a bounded UTF-8 text attachment",
  ),
);
export type SilanMaterialInput = typeof SilanMaterialInput.Type;

const SilanMaterialIdentity = Schema.Struct({
  materialId: Schema.NonEmptyString.check(Schema.isMaxLength(128)),
  revision: Schema.Int.check(Schema.isGreaterThan(0)),
});

const SilanMaterialReference = Schema.Struct({
  ...SilanMaterialIdentity.fields,
  runId: SilanRunId,
});
export type SilanMaterialReference = typeof SilanMaterialReference.Type;

const SilanWorkspaceFileGrant = Schema.Struct({
  directory: Schema.NonEmptyString.check(Schema.isMaxLength(4096)),
  relativePath: Schema.NonEmptyString.check(Schema.isMaxLength(1024)),
});
export type SilanWorkspaceFileGrant = typeof SilanWorkspaceFileGrant.Type;

const SilanRunModelName = TrimmedNonEmptyString.check(
  Schema.makeFilter((value) => isWellFormedUnicode(value) || "Expected well-formed Unicode"),
  Schema.isMaxLength(256),
);

export const SilanRunRequest = Schema.Struct({
  materials: Schema.Array(SilanMaterialInput).check(Schema.isMaxLength(SILAN_MATERIAL_MAX_COUNT)),
  materialReferences: Schema.optionalKey(
    Schema.Array(SilanMaterialReference).check(Schema.isMaxLength(SILAN_MATERIAL_MAX_COUNT)),
  ),
  workspaceFiles: Schema.optionalKey(
    Schema.Array(SilanWorkspaceFileGrant).check(Schema.isMaxLength(SILAN_MATERIAL_MAX_COUNT)),
  ),
  /** Optional per-turn model override; omitted inherits the configured default `silanModel.model`. */
  model: Schema.optionalKey(SilanRunModelName),
  /**
   * Optional per-turn reasoning effort override.
   * - omitted (`undefined`): inherit configured default `silanModel.reasoningEffort`
   * - `null`: omit reasoning effort from the upstream request (use upstream model default)
   * - literal level: send that level for this turn
   */
  reasoningEffort: Schema.optionalKey(Schema.NullOr(SilanReasoningEffort)),
}).check(
  Schema.makeFilter(
    ({ materials, materialReferences, workspaceFiles }) =>
      materials.length + (materialReferences?.length ?? 0) + (workspaceFiles?.length ?? 0) <=
        SILAN_MATERIAL_MAX_COUNT || "Too many inspection materials",
  ),
);
export type SilanRunRequest = typeof SilanRunRequest.Type;

export const SilanRunStatus = Schema.Literals([
  "queued",
  "running",
  "completed",
  "failed",
  "interrupted",
]);
export type SilanRunStatus = typeof SilanRunStatus.Type;

const SILAN_RUN_FAILURES = [
  "modelUnavailable",
  "modelFailed",
  "modelTimeout",
  "rateLimited",
  "budgetExceeded",
  "invalidResponse",
  "accessChanged",
  "visionUnsupported",
] as const;
const runFailureSet: ReadonlySet<string> = new Set(SILAN_RUN_FAILURES);
// Writers only ever produce the literals above, so encoding stays strict.
// Older clients hitting a failure literal from a newer server degrade it to
// modelFailed instead of failing the whole run page or stream decode.
export const SilanRunFailure = Schema.String.pipe(
  Schema.decodeTo(
    Schema.Literals(SILAN_RUN_FAILURES),
    SchemaTransformation.transform<(typeof SILAN_RUN_FAILURES)[number], string>({
      decode: (value) =>
        runFailureSet.has(value) ? (value as (typeof SILAN_RUN_FAILURES)[number]) : "modelFailed",
      encode: (value) => value,
    }),
  ),
);
export type SilanRunFailure = typeof SilanRunFailure.Type;

export const SILAN_PLAN_MAX_STEPS = 8;
export const SILAN_PLAN_MAX_STEP_LENGTH = 140;
export const SilanRunPlan = Schema.Array(
  Schema.Struct({
    step: TrimmedNonEmptyString.check(Schema.isMaxLength(SILAN_PLAN_MAX_STEP_LENGTH)),
    status: Schema.Literals(["pending", "in_progress", "done"]),
  }),
).check(Schema.isMinLength(1), Schema.isMaxLength(SILAN_PLAN_MAX_STEPS));
export type SilanRunPlan = typeof SilanRunPlan.Type;

const SilanRunBudget = Schema.Literals([
  "wallClock",
  "tokens",
  "cost",
  "toolRounds",
  "context",
  "output",
  "modelEvents",
]);
export type SilanRunBudget = typeof SilanRunBudget.Type;

const SilanRunRecovery = Schema.Struct({
  committed: NonNegativeInt,
  retried: NonNegativeInt,
  unknown: NonNegativeInt,
});
export type SilanRunRecovery = typeof SilanRunRecovery.Type;

export const SilanRunUsage = Schema.Struct({
  modelCalls: NonNegativeInt,
  inputTokens: NonNegativeInt,
  outputTokens: NonNegativeInt,
  cachedInputTokens: Schema.optionalKey(NonNegativeInt),
  reasoningTokens: Schema.optionalKey(NonNegativeInt),
  costUsd: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))),
  durationMs: NonNegativeInt,
  firstTokenMs: Schema.optionalKey(NonNegativeInt),
  /**
   * The derived wall-clock budget the run was executed under
   * (min(20min, max(5min, 2 x first-output timeout + reply reserve))).
   */
  wallClockBudgetMs: Schema.optionalKey(NonNegativeInt),
});
export type SilanRunUsage = typeof SilanRunUsage.Type;

export const SILAN_REASONING_MAX_BYTES_PER_ROUND = 16_384;
export const SILAN_REASONING_MAX_BYTES_PER_RUN = 49_152;

export const SilanRunActivity = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("subtask"),
    status: Schema.Literals(["completed", "failed"]),
    target: Schema.optionalKey(Schema.String),
    durationMs: Schema.optionalKey(NonNegativeInt),
  }),
  Schema.Struct({ kind: Schema.Literal("plan"), steps: SilanRunPlan }),
  Schema.Struct({ kind: Schema.Literal("recovery"), recovered: SilanRunRecovery }),
  Schema.Struct({ kind: Schema.Literal("budget"), limit: SilanRunBudget }),
  Schema.Struct({ kind: Schema.Literal("title"), title: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("understanding"),
    action: Schema.Literals(["record", "revise", "retract", "proposeRule", "block", "unblock"]),
  }),
  Schema.Struct({
    kind: Schema.Literal("memory"),
    action: Schema.Literals(["record", "revise"]),
    memoryKind: SilanMemoryKind,
  }),
  Schema.Struct({
    kind: Schema.Literal("space"),
    action: Schema.Literals([
      "create",
      "revise",
      "confirm",
      "pause",
      "complete",
      "abandon",
      "reopen",
    ]),
    title: Schema.String,
    status: SilanSpaceStatus,
  }),
  Schema.Struct({
    kind: Schema.Literal("matter"),
    action: Schema.Literals([
      "create",
      "revise",
      "confirm",
      "pause",
      "complete",
      "abandon",
      "reopen",
    ]),
    title: Schema.String,
    status: SilanMatter.fields.status,
  }),
  Schema.Struct({
    kind: Schema.Literal("inspection"),
    name: Schema.String,
    range: Schema.optionalKey(Schema.Struct({ start: NonNegativeInt, end: NonNegativeInt })),
    durationMs: Schema.optionalKey(NonNegativeInt),
  }),
  Schema.Struct({
    kind: Schema.Literal("note"),
    tool: Schema.Literals(["createNote", "appendToNote"]),
    objectId: SilanWorkObjectId,
    revision: SilanRevision,
    title: Schema.optionalKey(Schema.String),
    durationMs: Schema.optionalKey(NonNegativeInt),
  }),
  Schema.Struct({
    kind: Schema.Literal("bot"),
    action: Schema.Literal("propose"),
    botId: SilanBotId,
    name: Schema.String,
    draft: Schema.optionalKey(SilanBotProposalDraft),
    durationMs: Schema.optionalKey(NonNegativeInt),
  }),
  Schema.Struct({
    kind: Schema.Literal("providerSetup"),
    reason: Schema.Literal("needsCodingProvider"),
    card: SilanCodingProviderSetupCard,
    durationMs: Schema.optionalKey(NonNegativeInt),
  }),
  Schema.Struct({
    kind: Schema.Literal("credentialRequest"),
    requestId: SilanCredentialRequestId,
    label: Schema.String,
    serviceKind: Schema.optionalKey(SilanCredentialServiceKind),
    durationMs: Schema.optionalKey(NonNegativeInt),
  }),
  Schema.Struct({
    kind: Schema.Literal("reasoning"),
    round: PositiveInt,
    text: Schema.String,
    truncated: Schema.optionalKey(Schema.Literal(true)),
    durationMs: Schema.optionalKey(NonNegativeInt),
  }),
  Schema.Struct({
    kind: Schema.Literal("tool"),
    tool: Schema.String,
    target: Schema.optionalKey(Schema.String),
    durationMs: Schema.optionalKey(NonNegativeInt),
    mutating: Schema.optionalKey(Schema.Literal(true)),
    error: Schema.optionalKey(Schema.String),
  }),
]);
export type SilanRunActivity = typeof SilanRunActivity.Type;

export const SilanRunSummary = Schema.Struct({
  id: SilanRunId,
  inputMessageId: SilanMessageId,
  status: SilanRunStatus,
  failure: Schema.NullOr(SilanRunFailure),
  truncated: Schema.optionalKey(Schema.Literal(true)),
  budgetLimited: Schema.optionalKey(Schema.Literal(true)),
  steering: Schema.optionalKey(Schema.Literals(["pending", "consumed"])),
  materialNames: Schema.Array(Schema.String),
  recovered: Schema.optionalKey(SilanRunRecovery),
  // Entries of a kind a newer server added are dropped on decode; an entry of a
  // known kind that fails to decode still fails the whole summary.
  activity: Schema.optionalKey(ForwardCompatibleUnionArray(SilanRunActivity.members, "kind")),
  usage: Schema.optionalKey(SilanRunUsage),
  /** Effective model used for this run (requested per-turn override or resolved configured model). */
  model: Schema.optionalKey(TrimmedNonEmptyString),
  /** Effective reasoning effort used for this run (`null` when explicitly omitted for the turn). */
  reasoningEffort: Schema.optionalKey(Schema.NullOr(SilanReasoningEffort)),
  /** Server-recorded memory & note accesses for this run; omitted on legacy runs. */
  memoryUses: Schema.optionalKey(Schema.Array(SilanRunMemoryUse)),
});
export type SilanRunSummary = typeof SilanRunSummary.Type;

/** Run failures that are safe to retry without losing uncommitted work. */
export const SILAN_RETRYABLE_FAILURES = [
  "modelFailed",
  "modelUnavailable",
  "modelTimeout",
  "rateLimited",
  "invalidResponse",
] as const satisfies ReadonlyArray<SilanRunFailure>;

/**
 * Activity kinds a failed run may carry and still be safe to retry. The
 * server additionally stores internal kinds (e.g. `usage`) that clients never
 * see; it whitelists those in its own check.
 */
export const SILAN_RETRY_SAFE_ACTIVITY_KINDS = [
  "inspection",
  "tool",
  "plan",
  "budget",
  "subtask",
  "reasoning",
  "providerSetup",
] as const satisfies ReadonlyArray<SilanRunActivity["kind"]>;

/**
 * Whether the user may retry a run: it failed with a retryable failure and
 * recorded no activity outside the retry-safe kinds. `interrupted` runs are
 * continued through a different affordance, not this function.
 */
export function isSilanRunRetryable(run: SilanRunSummary): boolean {
  if (run.status !== "failed" || run.failure === null) return false;
  return (
    (SILAN_RETRYABLE_FAILURES as ReadonlyArray<string>).includes(run.failure) &&
    (run.activity ?? []).every(
      (entry) =>
        (SILAN_RETRY_SAFE_ACTIVITY_KINDS as ReadonlyArray<string>).includes(entry.kind) &&
        !(entry.kind === "tool" && entry.mutating === true),
    )
  );
}

export const SilanRunProjection = Schema.Struct({
  ...SilanRunSummary.fields,
  materials: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        ...SilanMaterialIdentity.fields,
        name: Schema.String,
      }),
    ),
  ),
  text: Schema.String,
  sequence: NonNegativeInt,
});
export type SilanRunProjection = typeof SilanRunProjection.Type;

export const SilanSubscribeRunsInput = Schema.Struct({
  conversationId: SilanConversationId,
  afterSequence: Schema.optionalKey(NonNegativeInt),
});
export type SilanSubscribeRunsInput = typeof SilanSubscribeRunsInput.Type;

const runPosition = {
  environmentId: EnvironmentId,
  ownerScope: SilanScopeId,
  conversationId: SilanConversationId,
  sequence: NonNegativeInt,
};

const silanRunEventMembers = [
  Schema.Struct({ ...runPosition, type: Schema.Literal("snapshot"), reset: Schema.Boolean }),
  Schema.Struct({ ...runPosition, type: Schema.Literal("runUpdated"), run: SilanRunSummary }),
  Schema.Struct({
    ...runPosition,
    type: Schema.Literal("textDelta"),
    fromSequence: Schema.optionalKey(NonNegativeInt),
    runId: SilanRunId,
    text: Schema.String,
  }),
  Schema.Struct({
    ...runPosition,
    type: Schema.Literal("reasoningDelta"),
    runId: SilanRunId,
    round: PositiveInt,
    text: Schema.String,
  }),
  Schema.Struct({
    ...runPosition,
    type: Schema.Literal("toolStarted"),
    runId: SilanRunId,
    toolCallId: Schema.String,
    tool: Schema.String,
    target: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    ...runPosition,
    type: Schema.Literal("activityAppended"),
    runId: SilanRunId,
    /** Position of this entry in the run's client-visible activity list. */
    index: NonNegativeInt,
    // An entry of a kind a newer server added decodes to a droppable marker
    // instead of failing the event.
    activity: ForwardCompatibleUnion(SilanRunActivity.members, "kind"),
  }),
  Schema.Struct({
    ...runPosition,
    type: Schema.Literal("workProgress"),
    workId: SilanWorkId,
    attempt: PositiveInt,
    /** Progress revision after applying this event. */
    revision: PositiveInt,
    /** Present replaces the whole step window and its before/after counters. */
    steps: Schema.optionalKey(Schema.Array(SilanWorkProgressStep)),
    stepsBefore: Schema.optionalKey(PositiveInt),
    stepsAfter: Schema.optionalKey(PositiveInt),
    /** Present replaces the test count. */
    tests: Schema.optionalKey(SilanWorkTestCount),
    /** Append `paths` to the file list at index `from`. */
    filesAdded: Schema.optionalKey(
      Schema.Struct({ from: NonNegativeInt, paths: Schema.Array(Schema.String) }),
    ),
    filesTruncated: Schema.optionalKey(Schema.Literal(true)),
    /** Present sets the new total of dropped out-of-directory paths. */
    filesOutside: Schema.optionalKey(PositiveInt),
  }),
];
const isUnknownRunEvent = hasUnknownUnionTag(silanRunEventMembers, "type");
export const SilanRunEvent = Schema.Union([
  ...silanRunEventMembers,
  // Event types a newer server emits decode to `ignored`, keeping the position
  // so the client can drop the payload while its sequence still advances. An
  // event of a known type that fails to decode still fails the stream instead
  // of hiding the defect, and `ignored` is decode-only: the server never sends it.
  Schema.Struct({ ...runPosition, type: Schema.String })
    .check(
      Schema.makeFilter(
        (event) => isUnknownRunEvent(event) || "A known run event type must decode in full.",
      ),
    )
    .pipe(
      Schema.decodeTo(Schema.Struct({ ...runPosition, type: Schema.Literal("ignored") }), {
        decode: SchemaGetter.transform(({ type: _type, ...position }) => ({
          ...position,
          type: "ignored" as const,
        })),
        encode: SchemaGetter.forbidden(() => "Ignored run events are never sent."),
      }),
    ),
]);
export type SilanRunEvent = typeof SilanRunEvent.Type;

export class SilanRunRequestError extends Schema.TaggedError<SilanRunRequestError>()(
  "SilanRunRequestError",
  {
    reason: Schema.Literals([
      "busy",
      "unconfigured",
      "oversizedInput",
      "invalidMaterials",
      "invalidContinuation",
    ]),
  },
) {
  override get message() {
    return "Silan could not queue this response.";
  }
}

const userMessageFields = {
  content: SilanMessageContentOrEmpty,
  attachments: Schema.optionalKey(SilanMessageAttachments),
  clientMetadata: Schema.optionalKey(SilanMessageInputMetadata),
  noteReference: Schema.optionalKey(SilanObjectRef),
  runRequest: Schema.optionalKey(SilanRunRequest),
};

const hasUserMessageBody = Schema.makeFilter<{
  readonly content: string;
  readonly attachments?: ReadonlyArray<unknown> | undefined;
}>(
  ({ content, attachments }) =>
    /\S/u.test(content) ||
    (attachments !== undefined && attachments.length > 0) ||
    "Message content or attachments are required",
);

export const SilanCommandId = CommandId.check(Schema.isMaxLength(128));

export const SilanCreateConversationInput = Schema.Struct({
  commandId: SilanCommandId,
  conversationId: Schema.optionalKey(SilanConversationId),
  spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
  mountId: Schema.optionalKey(Schema.NullOr(SilanSpaceMountId)),
  title: Schema.optionalKey(SilanConversationTitle),
  initialMessage: Schema.optionalKey(Schema.Struct(userMessageFields).check(hasUserMessageBody)),
});
export type SilanCreateConversationInput = typeof SilanCreateConversationInput.Type;

export const SilanForkConversationInput = Schema.Struct({
  commandId: SilanCommandId,
  conversationId: SilanConversationId,
  messageId: SilanMessageId,
  includeReply: Schema.optionalKey(Schema.Boolean),
});
export type SilanForkConversationInput = typeof SilanForkConversationInput.Type;

const appendTargetFields = {
  commandId: SilanCommandId,
  conversationId: SilanConversationId,
  expectedRevision: SilanRevision,
};
export const SilanAppendUserMessageInput = Schema.Union([
  Schema.Struct({ ...appendTargetFields, ...userMessageFields }).check(hasUserMessageBody),
  Schema.Struct({ ...appendTargetFields, continueFromRunId: SilanRunId }),
]);
export type SilanAppendUserMessageInput = typeof SilanAppendUserMessageInput.Type;

export const SilanEditAndResendLastMessageInput = Schema.Struct({
  ...appendTargetFields,
  messageId: SilanMessageId,
  ...userMessageFields,
}).check(hasUserMessageBody);
export type SilanEditAndResendLastMessageInput = typeof SilanEditAndResendLastMessageInput.Type;

export const SilanStopRunInput = Schema.Struct({
  commandId: SilanCommandId,
  conversationId: SilanConversationId,
  runId: SilanRunId,
});
export type SilanStopRunInput = typeof SilanStopRunInput.Type;

export const SilanSetConversationTitleInput = Schema.Struct({
  commandId: SilanCommandId,
  conversationId: SilanConversationId,
  expectedRevision: SilanRevision,
  title: SilanConversationTitle,
});
export type SilanSetConversationTitleInput = typeof SilanSetConversationTitleInput.Type;

export const SilanSetConversationSpaceInput = Schema.Struct({
  commandId: SilanCommandId,
  conversationId: SilanConversationId,
  expectedRevision: SilanRevision,
  spaceId: Schema.NullOr(SilanSpaceId),
});
export type SilanSetConversationSpaceInput = typeof SilanSetConversationSpaceInput.Type;

export const SilanOperation = Schema.Literals([
  "createConversation",
  "forkConversation",
  "appendUserMessage",
  "editAndResendLastMessage",
  "mutateQueue",
  "stopRun",
  "setConversationTitle",
  "setConversationSpace",
  "mutateUnderstanding",
  "mutateMemory",
  "runMemoryConsolidation",
  "undoConsolidationBatch",
  "mutateSpace",
  "mutateSpaceMount",
  "mutateMatter",
  "mutateNotes",
  "proposeWork",
  "approveWork",
  "revokeWork",
  "startWork",
  "cancelWork",
  "verifyWork",
  "recordJudgement",
  "acceptWork",
  "rejectWork",
  "mutateBot",
  "createBotFromTemplate",
  "mutateBotCategory",
  "setProjectGovernance",
  "setSpaceGovernance",
  "mutateBotGroup",
  "launchBotThread",
  "setBotRunnerOverride",
  "stopBot",
  "decideBotRequest",
  "appendBotSkillNote",
  "proposeBot",
]);
export type SilanOperation = typeof SilanOperation.Type;

export const SilanReceipt = Schema.Struct({
  commandId: SilanCommandId,
  environmentId: EnvironmentId,
  principalId: SilanPrincipalId,
  targetScope: SilanScopeId,
  operation: SilanOperation,
  committedAt: IsoDateTime,
  revision: SilanRevision,
});

const understandingFields = {
  sourceMessageId: SilanMessageId,
  text: SilanUnderstandingText,
  scope: SilanUnderstandingScope,
  origin: SilanUnderstandingOrigin,
  quote: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(240))),
  inferenceCategory: Schema.optionalKey(SilanInferenceCategory),
  spaceId: Schema.optionalKey(SilanSpaceId),
  matterId: Schema.optionalKey(SilanMatterId),
};
const understandingTarget = {
  understandingId: SilanUnderstandingId,
  expectedRevision: SilanRevision,
};

export const SilanWorkingRuleProposal = Schema.Struct({
  ruleKey: SilanWorkingRuleKey,
  ruleValue: SilanWorkingRuleValue,
  sourceMessageId: SilanMessageId,
  quote: TrimmedNonEmptyString.check(Schema.isMaxLength(240)),
  origin: Schema.Literals(["silanInferred", "userStated"]),
});

export const SilanUnderstandingRevision = Schema.Struct({
  action: Schema.Literal("revise"),
  ...understandingTarget,
  ...understandingFields,
});

export const SilanUnderstandingChange = Schema.Union([
  Schema.Struct({ action: Schema.Literal("proposeRule"), ...SilanWorkingRuleProposal.fields }),
  Schema.Struct({ action: Schema.Literal("record"), ...understandingFields }),
  SilanUnderstandingRevision,
  Schema.Struct({
    action: Schema.Literal("revise"),
    confirm: Schema.Literal(true),
    ...understandingTarget,
  }),
  Schema.Struct({
    action: Schema.Literals(["retract", "block", "unblock"]),
    ...understandingTarget,
  }),
  Schema.Struct({ action: Schema.Literal("pause"), ...understandingTarget }),
  Schema.Struct({ action: Schema.Literal("resume"), ...understandingTarget }),
  Schema.Struct({
    action: Schema.Literal("setSpace"),
    ...understandingTarget,
    spaceId: Schema.NullOr(SilanSpaceId),
  }),
]);
export type SilanUnderstandingChange = typeof SilanUnderstandingChange.Type;

export const SilanMutateUnderstandingInput = Schema.Struct({
  conversationId: Schema.optionalKey(SilanConversationId),
  commandId: SilanCommandId,
  change: SilanUnderstandingChange,
});
export type SilanMutateUnderstandingInput = typeof SilanMutateUnderstandingInput.Type;

export const SilanMutateUnderstandingResult = Schema.Struct({
  understanding: SilanUnderstanding,
  receipt: SilanReceipt,
  scopeContextEpoch: SilanScopeContextEpoch,
});
export type SilanMutateUnderstandingResult = typeof SilanMutateUnderstandingResult.Type;

export const SilanListUnderstandingInput = Schema.Struct({
  conversationId: Schema.optionalKey(SilanConversationId),
  spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
  before: Schema.optionalKey(PositiveInt),
});
export type SilanListUnderstandingInput = typeof SilanListUnderstandingInput.Type;

export const SilanListUnderstandingResult = Schema.Struct({
  entries: Schema.Array(
    Schema.Struct({
      understanding: SilanUnderstanding,
      experience: SilanExperience,
      supportingExperience: Schema.optionalKey(SilanExperience),
      blocked: Schema.optionalKey(Schema.Boolean),
      expired: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  nextCursor: Schema.NullOr(PositiveInt),
});
export type SilanListUnderstandingResult = typeof SilanListUnderstandingResult.Type;

const memoryTarget = {
  memoryId: SilanMemoryId,
  expectedRevision: SilanRevision,
};
const memoryDetails = {
  text: SilanMemoryText,
  kind: SilanMemoryKind,
};
export const SilanMemoryChange = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("record"),
    ...memoryDetails,
    origin: SilanMemoryOrigin,
    sourceMessageId: Schema.optionalKey(SilanMessageId),
    reference: Schema.optionalKey(Schema.NullOr(SilanMemoryReference)),
    spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
  }),
  Schema.Struct({
    action: Schema.Literal("revise"),
    ...memoryTarget,
    ...memoryDetails,
    sourceMessageId: Schema.optionalKey(SilanMessageId),
    reference: Schema.optionalKey(Schema.NullOr(SilanMemoryReference)),
    spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
  }),
  Schema.Struct({
    action: Schema.Literals(["confirm", "pause", "resume", "forget"]),
    ...memoryTarget,
  }),
]);
export type SilanMemoryChange = typeof SilanMemoryChange.Type;

const matterTarget = {
  matterId: SilanMatterId,
  expectedRevision: SilanRevision,
};
const matterDetails = {
  ...SilanMatterFields,
  openQuestion: Schema.optionalKey(SilanMatterFields.openQuestion),
};
export const SilanMatterChange = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("create"),
    ...matterDetails,
    origin: SilanMemoryOrigin,
    sourceMessageId: SilanMessageId,
    linkConversation: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    action: Schema.Literal("revise"),
    ...matterTarget,
    ...matterDetails,
    sourceMessageId: Schema.optionalKey(SilanMessageId),
  }),
  Schema.Struct({
    action: Schema.Literals(["confirm", "pause", "complete", "abandon", "reopen"]),
    ...matterTarget,
  }),
]);
export type SilanMatterChange = typeof SilanMatterChange.Type;

export const SilanListMattersInput = Schema.Struct({
  before: Schema.optionalKey(PositiveInt),
});
export type SilanListMattersInput = typeof SilanListMattersInput.Type;

export const SilanListMattersResult = Schema.Struct({
  entries: Schema.Array(SilanMatter),
  nextCursor: Schema.NullOr(PositiveInt),
});
export type SilanListMattersResult = typeof SilanListMattersResult.Type;

export const SilanMutateMatterInput = Schema.Struct({
  conversationId: Schema.optionalKey(SilanConversationId),
  commandId: SilanCommandId,
  change: SilanMatterChange,
});
export type SilanMutateMatterInput = typeof SilanMutateMatterInput.Type;

export const SilanMutateMatterResult = Schema.Struct({
  matter: SilanMatter,
  scopeContextEpoch: SilanScopeContextEpoch,
  receipt: SilanReceipt,
});
export type SilanMutateMatterResult = typeof SilanMutateMatterResult.Type;

export const SilanListMemoriesInput = Schema.Struct({
  before: Schema.optionalKey(PositiveInt),
});
export type SilanListMemoriesInput = typeof SilanListMemoriesInput.Type;

export const SilanListMemoriesResult = Schema.Struct({
  entries: Schema.Array(SilanMemory),
  nextCursor: Schema.NullOr(PositiveInt),
});
export type SilanListMemoriesResult = typeof SilanListMemoriesResult.Type;

export const SilanInspectMemoryInput = Schema.Struct(memoryTarget);
export type SilanInspectMemoryInput = typeof SilanInspectMemoryInput.Type;

export const SilanInspectMemoryResult = Schema.Struct({
  environmentId: EnvironmentId,
  ownerScope: SilanScopeId,
  revisions: Schema.Array(
    Schema.Struct({
      memoryId: SilanMemoryId,
      revision: SilanRevision,
      conversationId: Schema.NullOr(SilanConversationId),
      source: Schema.NullOr(SilanExperienceRef),
      reference: Schema.NullOr(SilanMemoryReference),
    }),
  ),
});
export type SilanInspectMemoryResult = typeof SilanInspectMemoryResult.Type;

export const SilanMutateMemoryInput = Schema.Struct({
  conversationId: Schema.optionalKey(SilanConversationId),
  commandId: SilanCommandId,
  change: SilanMemoryChange,
});
export type SilanMutateMemoryInput = typeof SilanMutateMemoryInput.Type;

export const SilanMutateMemoryResult = Schema.Struct({
  memoryId: SilanMemoryId,
  revision: SilanRevision,
  deleted: Schema.Boolean,
  receipt: SilanReceipt,
  scopeContextEpoch: SilanScopeContextEpoch,
});
export type SilanMutateMemoryResult = typeof SilanMutateMemoryResult.Type;

export const SilanListConsolidationRunsInput = Schema.Struct({
  before: Schema.optionalKey(PositiveInt),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
  includeRestorations: Schema.optionalKey(Schema.Boolean),
  restorationsBefore: Schema.optionalKey(PositiveInt),
});
export type SilanListConsolidationRunsInput = typeof SilanListConsolidationRunsInput.Type;

export const SilanListConsolidationRunsResult = Schema.Struct({
  batches: Schema.Array(SilanMemoryConsolidationBatch),
  nextCursor: Schema.NullOr(PositiveInt),
  restorations: Schema.Array(SilanMemoryRestorationRecord),
  restorationsNextCursor: Schema.NullOr(PositiveInt),
  dailyUsage: SilanMemoryConsolidationDailyUsage,
});
export type SilanListConsolidationRunsResult = typeof SilanListConsolidationRunsResult.Type;

export const SilanRunMemoryConsolidationInput = Schema.Struct({
  commandId: SilanCommandId,
  scope: Schema.optionalKey(SilanMemoryConsolidationScope),
  mode: Schema.optionalKey(SilanMemoryConsolidationMode),
});
export type SilanRunMemoryConsolidationInput = typeof SilanRunMemoryConsolidationInput.Type;

export const SilanRunMemoryConsolidationResult = Schema.Struct({
  batch: SilanMemoryConsolidationBatch,
  deterministicBatch: Schema.optionalKey(SilanMemoryConsolidationBatch),
  dailyUsage: SilanMemoryConsolidationDailyUsage,
  scopeContextEpoch: SilanScopeContextEpoch,
});
export type SilanRunMemoryConsolidationResult = typeof SilanRunMemoryConsolidationResult.Type;

export const SilanUndoConsolidationBatchInput = Schema.Struct({
  commandId: SilanCommandId,
  batchId: SilanMemoryConsolidationBatchId,
});
export type SilanUndoConsolidationBatchInput = typeof SilanUndoConsolidationBatchInput.Type;

export const SilanUndoConsolidationBatchResult = Schema.Struct({
  batch: SilanMemoryConsolidationBatch,
  restoredMemoryIds: Schema.Array(SilanMemoryId),
  deletedMemoryIds: Schema.Array(SilanMemoryId),
  scopeContextEpoch: SilanScopeContextEpoch,
});
export type SilanUndoConsolidationBatchResult = typeof SilanUndoConsolidationBatchResult.Type;

export const SilanAcknowledgeMemoryRestorationInput = Schema.Struct({
  restorationId: SilanMemoryRestorationId,
});
export type SilanAcknowledgeMemoryRestorationInput =
  typeof SilanAcknowledgeMemoryRestorationInput.Type;

export const SilanAcknowledgeMemoryRestorationResult = Schema.Struct({
  acknowledged: Schema.Boolean,
  restoration: Schema.NullOr(SilanMemoryRestorationRecord),
});
export type SilanAcknowledgeMemoryRestorationResult =
  typeof SilanAcknowledgeMemoryRestorationResult.Type;

const mutationResultFields = {
  conversation: SilanConversation,
  receipt: SilanReceipt,
  runId: Schema.optionalKey(SilanRunId),
};

export const SilanCreateConversationResult = Schema.Struct({
  ...mutationResultFields,
  message: Schema.optionalKey(SilanConversationMessage),
});
export type SilanCreateConversationResult = typeof SilanCreateConversationResult.Type;

export const SilanAppendUserMessageResult = Schema.Struct({
  ...mutationResultFields,
  message: SilanConversationMessage,
});
export type SilanAppendUserMessageResult = typeof SilanAppendUserMessageResult.Type;

const SilanReplacedTurnSideEffects = Schema.Struct({
  retractedCandidateMemoryIds: Schema.Array(SilanMemoryId),
  confirmedMemories: Schema.Array(
    Schema.Struct({
      memoryId: SilanMemoryId,
      summary: Schema.String,
    }),
  ),
  notesWritten: Schema.Array(
    Schema.Struct({
      objectId: SilanWorkObjectId,
      title: Schema.optionalKey(Schema.String),
    }),
  ),
  worksStarted: Schema.Array(
    Schema.Struct({
      workId: SilanWorkId,
      title: Schema.String,
      status: Schema.String,
    }),
  ),
  approvalsGiven: Schema.Array(
    Schema.Struct({
      kind: Schema.Literals(["work", "botDecision", "botProposal"]),
      id: Schema.String,
      summary: Schema.String,
    }),
  ),
});
export type SilanReplacedTurnSideEffects = typeof SilanReplacedTurnSideEffects.Type;

export const SilanEditAndResendLastMessageResult = Schema.Struct({
  conversation: SilanConversation,
  message: SilanConversationMessage,
  replacedMessageId: SilanMessageId,
  supersededRunId: Schema.optionalKey(SilanRunId),
  runId: SilanRunId,
  sideEffects: SilanReplacedTurnSideEffects,
  receipt: SilanReceipt,
});
export type SilanEditAndResendLastMessageResult = typeof SilanEditAndResendLastMessageResult.Type;

export const SilanListQueueInput = Schema.Struct({
  conversationId: SilanConversationId,
});
export type SilanListQueueInput = typeof SilanListQueueInput.Type;

export const SilanListQueueResult = Schema.Struct({
  queuedMessages: Schema.Array(SilanQueuedMessage),
});
export type SilanListQueueResult = typeof SilanListQueueResult.Type;

export const SilanQueueChange = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("enqueue"),
    ...userMessageFields,
    /**
     * `"queue"` (default): queue when Silan is replying or items are already queued; dispatch immediately when idle and queue is empty.
     * `"interrupt"`: interrupt the active reply (preserving partial output as `interrupted`) and dispatch this message immediately without touching existing queued items.
     */
    mode: Schema.optionalKey(Schema.Literals(["queue", "interrupt"])),
  }).check(hasUserMessageBody),
  Schema.Struct({
    action: Schema.Literal("edit"),
    queuedMessageId: SilanQueuedMessageId,
    expectedRevision: SilanRevision,
    content: SilanMessageContentOrEmpty,
    /** Omitted preserves existing attachments; an explicit array replaces them. */
    attachments: Schema.optionalKey(SilanMessageAttachments),
  }),
  Schema.Struct({
    action: Schema.Literal("cancel"),
    queuedMessageId: SilanQueuedMessageId,
    expectedRevision: Schema.optionalKey(SilanRevision),
  }),
  Schema.Struct({
    action: Schema.Literal("reorder"),
    queuedMessageId: SilanQueuedMessageId,
    /** Move before this item; `null` moves the item to the end of the queue. */
    beforeQueuedMessageId: Schema.NullOr(SilanQueuedMessageId),
  }),
  Schema.Struct({
    action: Schema.Literal("merge"),
    /** Omitted merges all currently queued items in order. */
    queuedMessageIds: Schema.optionalKey(
      Schema.Array(SilanQueuedMessageId).check(Schema.isMinLength(2)),
    ),
    /** Omitted joins non-empty contents with `"\n\n"`. */
    content: Schema.optionalKey(SilanMessageContentOrEmpty),
  }),
  Schema.Struct({
    action: Schema.Literal("sendNow"),
    /** Omitted sends the head queued item immediately (also resumes a paused queue). */
    queuedMessageId: Schema.optionalKey(SilanQueuedMessageId),
  }),
]);
export type SilanQueueChange = typeof SilanQueueChange.Type;

export const SilanMutateQueueInput = Schema.Struct({
  commandId: SilanCommandId,
  conversationId: SilanConversationId,
  change: SilanQueueChange,
});
export type SilanMutateQueueInput = typeof SilanMutateQueueInput.Type;

export const SilanMutateQueueResult = Schema.Struct({
  status: Schema.Literals(["queued", "dispatched", "updated"]),
  queuedMessages: Schema.Array(SilanQueuedMessage),
  queuedMessage: Schema.optionalKey(SilanQueuedMessage),
  conversation: Schema.optionalKey(SilanConversation),
  message: Schema.optionalKey(SilanConversationMessage),
  runId: Schema.optionalKey(SilanRunId),
  interruptedRun: Schema.optionalKey(SilanRunProjection),
  receipt: SilanReceipt,
});
export type SilanMutateQueueResult = typeof SilanMutateQueueResult.Type;

export const SilanStopRunResult = Schema.Struct({
  conversation: SilanConversation,
  receipt: SilanReceipt,
  run: SilanRunProjection,
});
export type SilanStopRunResult = typeof SilanStopRunResult.Type;

export const SilanSetConversationTitleResult = Schema.Struct({
  conversation: SilanConversation,
  receipt: SilanReceipt,
});
export type SilanSetConversationTitleResult = typeof SilanSetConversationTitleResult.Type;

export const SilanSetConversationSpaceResult = Schema.Struct({
  conversation: SilanConversation,
  receipt: SilanReceipt,
});
export type SilanSetConversationSpaceResult = typeof SilanSetConversationSpaceResult.Type;

export const SILAN_PAGE_MAX_LIMIT = 100;
const pageLimit = Schema.optionalKey(
  Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: SILAN_PAGE_MAX_LIMIT })),
);

const cursorIsoDateTime = IsoDateTime.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/),
  Schema.makeFilter(
    (value) => Option.isSome(DateTime.make(value)) || "Expected an ISO UTC timestamp",
  ),
);

const SilanConversationCursor = Schema.Struct({
  updatedAt: cursorIsoDateTime,
  conversationId: SilanConversationId,
  sequence: Schema.optionalKey(NonNegativeInt),
});

const SilanMessageCursor = Schema.Struct({
  ordinal: PositiveInt,
  messageId: SilanMessageId,
});

export const SilanListConversationsInput = Schema.Struct({
  spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
  lifecycle: Schema.optionalKey(SilanLifecycle),
  limit: pageLimit,
  cursor: Schema.optionalKey(SilanConversationCursor),
});
export type SilanListConversationsInput = typeof SilanListConversationsInput.Type;

export const SilanListConversationsResult = Schema.Struct({
  conversations: Schema.Array(SilanConversation),
  nextCursor: Schema.NullOr(SilanConversationCursor),
  sequence: NonNegativeInt,
});
export type SilanListConversationsResult = typeof SilanListConversationsResult.Type;

export const SilanListMessagesInput = Schema.Struct({
  conversationId: SilanConversationId,
  limit: pageLimit,
  cursor: Schema.optionalKey(SilanMessageCursor),
  includeRuns: Schema.optionalKey(Schema.Boolean),
  includeMaterialReferences: Schema.optionalKey(Schema.Boolean),
});
export type SilanListMessagesInput = typeof SilanListMessagesInput.Type;

export const SilanListMessagesResult = Schema.Struct({
  messages: Schema.Array(SilanConversationMessage),
  nextCursor: Schema.NullOr(SilanMessageCursor),
  runs: Schema.optionalKey(Schema.Array(SilanRunProjection)),
  runSequence: Schema.optionalKey(NonNegativeInt),
});
export type SilanListMessagesResult = typeof SilanListMessagesResult.Type;

export const SilanGetConversationInput = Schema.Struct({
  ...SilanListMessagesInput.fields,
  includeQueue: Schema.optionalKey(Schema.Boolean),
});
export type SilanGetConversationInput = typeof SilanGetConversationInput.Type;

export const SilanGetConversationResult = Schema.Struct({
  conversation: SilanConversation,
  ...SilanListMessagesResult.fields,
  queuedMessages: Schema.optionalKey(Schema.Array(SilanQueuedMessage)),
  sequence: NonNegativeInt,
});
export type SilanGetConversationResult = typeof SilanGetConversationResult.Type;

export const SilanSubscribeInput = Schema.Struct({
  afterSequence: Schema.optionalKey(NonNegativeInt),
  includeUnderstanding: Schema.optionalKey(Schema.Boolean),
  includeMemory: Schema.optionalKey(Schema.Boolean),
  includeSpaces: Schema.optionalKey(Schema.Boolean),
  includeMatters: Schema.optionalKey(Schema.Boolean),
  includeWork: Schema.optionalKey(Schema.Boolean),
  includeNotes: Schema.optionalKey(Schema.Boolean),
  includeBots: Schema.optionalKey(Schema.Boolean),
  includeQueue: Schema.optionalKey(Schema.Boolean),
});
export type SilanSubscribeInput = typeof SilanSubscribeInput.Type;

const streamPosition = {
  environmentId: EnvironmentId,
  ownerScope: SilanScopeId,
  // Monotonic scope sequence persisted across restarts; `reset: true` calls for a fresh paged read.
  sequence: NonNegativeInt,
};

export const SilanStreamEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("spacesChanged"),
    ...streamPosition,
    spaceIds: Schema.optionalKey(Schema.Array(SilanSpaceId)),
  }),
  Schema.Struct({
    type: Schema.Literal("botsChanged"),
    ...streamPosition,
    botIds: Schema.optionalKey(Schema.Array(SilanBotId)),
  }),
  Schema.Struct({
    type: Schema.Literal("botActivityChanged"),
    ...streamPosition,
    botId: SilanBotId,
    activity: SilanBotLiveActivity,
    pendingDecision: Schema.optionalKey(Schema.NullOr(SilanBotDecision)),
  }),
  Schema.Struct({
    type: Schema.Literal("notesChanged"),
    ...streamPosition,
    changes: Schema.Array(SilanNoteChange),
  }),
  Schema.Struct({
    type: Schema.Literal("workChanged"),
    ...streamPosition,
    conversationId: SilanConversationId,
  }),
  Schema.Struct({
    type: Schema.Literal("matterChanged"),
    ...streamPosition,
  }),
  Schema.Struct({
    type: Schema.Literal("memoryChanged"),
    ...streamPosition,
  }),
  Schema.Struct({
    type: Schema.Literal("memoryRestored"),
    ...streamPosition,
    restoration: SilanMemoryRestorationRecord,
  }),
  Schema.Struct({
    type: Schema.Literal("understandingChanged"),
    ...streamPosition,
  }),
  Schema.Struct({
    type: Schema.Literal("snapshot"),
    ...streamPosition,
    reset: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal("conversationCreated"),
    ...streamPosition,
    conversation: SilanConversation,
    message: Schema.optionalKey(SilanConversationMessage),
  }),
  Schema.Struct({
    type: Schema.Literal("conversationUpdated"),
    ...streamPosition,
    conversation: SilanConversation,
  }),
  Schema.Struct({
    type: Schema.Literal("messageAppended"),
    ...streamPosition,
    conversation: SilanConversation,
    message: SilanConversationMessage,
  }),
  Schema.Struct({
    type: Schema.Literal("messageReplaced"),
    ...streamPosition,
    conversation: SilanConversation,
    replacedMessageId: SilanMessageId,
    message: SilanConversationMessage,
  }),
  Schema.Struct({
    type: Schema.Literal("queueUpdated"),
    ...streamPosition,
    conversationId: SilanConversationId,
    queuedMessages: Schema.Array(SilanQueuedMessage),
  }),
  Schema.Struct({
    type: Schema.Literal("credentialRequestUpdated"),
    ...streamPosition,
    request: SilanCredentialRequestRecord,
  }),
]);
export type SilanStreamEvent = typeof SilanStreamEvent.Type;

export class SilanAccessDeniedError extends Schema.TaggedError<SilanAccessDeniedError>()(
  "SilanAccessDeniedError",
  {},
) {
  override get message() {
    return "Silan conversations require an owner client session.";
  }
}

export class SilanConversationNotFoundError extends Schema.TaggedError<SilanConversationNotFoundError>()(
  "SilanConversationNotFoundError",
  { conversationId: SilanConversationId },
) {
  override get message() {
    return "Silan conversation was not found.";
  }
}

export class SilanRevisionConflictError extends Schema.TaggedError<SilanRevisionConflictError>()(
  "SilanRevisionConflictError",
  {
    conversationId: Schema.optionalKey(SilanConversationId),
    objectId: Schema.optionalKey(SilanWorkObjectId),
    expectedRevision: SilanRevision,
    actualRevision: SilanRevision,
  },
) {
  override get message() {
    return this.objectId === undefined
      ? "Silan conversation changed since the expected revision."
      : "Silan work object changed since the expected revision.";
  }
}

export class SilanCommandConflictError extends Schema.TaggedError<SilanCommandConflictError>()(
  "SilanCommandConflictError",
  { commandId: SilanCommandId },
) {
  override get message() {
    return "This Silan command ID was already used for a different request.";
  }
}

export class SilanValidationError extends Schema.TaggedError<SilanValidationError>()(
  "SilanValidationError",
  {
    reason: Schema.Literals([
      "conversationExists",
      "conversationArchived",
      "spaceNotFound",
      "invalidMount",
      "runNotFound",
      "messageNotFound",
      "customTitle",
      "invalidPageLimit",
      "invalidUnicode",
      "invalidNoteReference",
      "invalidAttachments",
      "invalidCursor",
    ]),
  },
) {
  override get message() {
    switch (this.reason) {
      case "conversationExists":
        return "The Silan conversation ID already exists.";
      case "conversationArchived":
        return "The Silan conversation is archived.";
      case "spaceNotFound":
        return "The Silan space was not found.";
      case "invalidMount":
        return "The selected mount does not belong to this space.";
      case "messageNotFound":
        return "The Silan message was not found in this conversation.";
      case "runNotFound":
        return "The Silan run was not found in this conversation.";
      case "customTitle":
        return "The conversation has a custom title.";
      case "invalidPageLimit":
        return "The Silan page limit is outside the supported range.";
      case "invalidNoteReference":
        return "The selected note or blocks are unavailable.";
      case "invalidAttachments":
        return "One or more attachments are invalid or unavailable.";
      case "invalidUnicode":
        return "The Silan input contains malformed Unicode.";
      case "invalidCursor":
        return "The Silan pagination cursor is invalid.";
    }
  }
}

export const SilanReadError = Schema.Union([
  SilanAccessDeniedError,
  SilanConversationNotFoundError,
  SilanValidationError,
]);
export type SilanReadError = typeof SilanReadError.Type;

export class SilanUnderstandingError extends Schema.TaggedError<SilanUnderstandingError>()(
  "SilanUnderstandingError",
  { reason: Schema.Literals(["sourceNotFound", "notFound", "revisionConflict", "invalidChange"]) },
) {}

export const SilanUnderstandingMutationError = Schema.Union([
  ...SilanReadError.members,
  SilanUnderstandingError,
  SilanCommandConflictError,
]);
export type SilanUnderstandingMutationError = typeof SilanUnderstandingMutationError.Type;

export class SilanMemoryError extends Schema.TaggedError<SilanMemoryError>()("SilanMemoryError", {
  reason: Schema.Literals(["sourceNotFound", "notFound", "revisionConflict", "invalidChange"]),
}) {}

export const SilanInspectMemoryError = Schema.Union([SilanAccessDeniedError, SilanMemoryError]);

export class SilanMatterError extends Schema.TaggedError<SilanMatterError>()("SilanMatterError", {
  reason: Schema.Literals(["sourceNotFound", "notFound", "revisionConflict", "invalidChange"]),
}) {}

export const SilanMatterMutationError = Schema.Union([
  ...SilanReadError.members,
  SilanMatterError,
  SilanCommandConflictError,
]);
export type SilanMatterMutationError = typeof SilanMatterMutationError.Type;

export const SilanMemoryMutationError = Schema.Union([
  ...SilanReadError.members,
  SilanMemoryError,
  SilanCommandConflictError,
]);
export type SilanMemoryMutationError = typeof SilanMemoryMutationError.Type;

export const SilanMemoryEntryMutationError = Schema.Union([
  SilanAccessDeniedError,
  SilanMemoryEntryError,
]);
export type SilanMemoryEntryMutationError = typeof SilanMemoryEntryMutationError.Type;

export class SilanMemoryConsolidationError extends Schema.TaggedError<SilanMemoryConsolidationError>()(
  "SilanMemoryConsolidationError",
  {
    reason: Schema.Literals([
      "batchNotFound",
      "alreadyUndone",
      "notUndoable",
      "undoConflict",
      "budgetExceeded",
      "modelUnavailable",
      "invalidDraft",
      "spaceNotFound",
    ]),
    conflictingMemoryIds: Schema.optionalKey(Schema.Array(SilanMemoryId)),
    detail: Schema.optionalKey(Schema.String),
  },
) {
  override get message() {
    switch (this.reason) {
      case "batchNotFound":
        return "Consolidation batch was not found.";
      case "alreadyUndone":
        return "Consolidation batch has already been undone.";
      case "notUndoable":
        return "Consolidation batch did not apply memory changes that can be undone.";
      case "undoConflict":
        return "One or more memories changed since this consolidation batch and cannot be undone automatically.";
      case "budgetExceeded":
        return "Daily memory consolidation budget has been reached.";
      case "modelUnavailable":
        return "Silan model is unavailable for memory consolidation.";
      case "invalidDraft":
        return "Memory consolidation draft failed host validation.";
      case "spaceNotFound":
        return "The requested space was not found.";
    }
  }
}

export const SilanConsolidationMutationError = Schema.Union([
  ...SilanReadError.members,
  SilanMemoryConsolidationError,
  SilanCommandConflictError,
]);
export type SilanConsolidationMutationError = typeof SilanConsolidationMutationError.Type;

export const SilanMutationError = Schema.Union([
  ...SilanReadError.members,
  SilanRevisionConflictError,
  SilanCommandConflictError,
  SilanRunRequestError,
]);
export type SilanMutationError = typeof SilanMutationError.Type;

export class SilanQueueError extends Schema.TaggedError<SilanQueueError>()("SilanQueueError", {
  reason: Schema.Literals([
    "itemNotFound",
    "queueFull",
    "cannotMerge",
    "tooManyAttachments",
    "tooManyMaterials",
    "invalidChange",
  ]),
}) {
  override get message() {
    switch (this.reason) {
      case "itemNotFound":
        return "The queued message was not found.";
      case "queueFull":
        return "The conversation queue is full.";
      case "cannotMerge":
        return "At least two queued messages are required to merge.";
      case "tooManyAttachments":
        return "The merged message exceeds the maximum attachment count.";
      case "tooManyMaterials":
        return "The merged message exceeds the maximum material count.";
      case "invalidChange":
        return "The queue mutation is not valid for the current queue state.";
    }
  }
}

export const SilanQueueMutationError = Schema.Union([
  ...SilanMutationError.members,
  SilanQueueError,
]);
export type SilanQueueMutationError = typeof SilanQueueMutationError.Type;

export class SilanEditMessageError extends Schema.TaggedError<SilanEditMessageError>()(
  "SilanEditMessageError",
  {
    reason: Schema.Literals(["notLatest", "runActive"]),
  },
) {
  override get message() {
    switch (this.reason) {
      case "notLatest":
        return "Only the latest user message in this conversation can be edited.";
      case "runActive":
        return "Wait for or stop the active reply before editing the last message.";
    }
  }
}

export const SilanEditAndResendLastMessageError = Schema.Union([
  ...SilanMutationError.members,
  SilanEditMessageError,
]);
export type SilanEditAndResendLastMessageError = typeof SilanEditAndResendLastMessageError.Type;

import { TrimmedNonEmptyString } from "../baseSchemas.ts";
import { ProviderInstanceId } from "../providerInstance.ts";

export const SilanModelSelection = Schema.Struct({
  instanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString,
});
export type SilanModelSelection = typeof SilanModelSelection.Type;

const modelToolIdentity = {
  toolCallId: TrimmedNonEmptyString,
  toolName: TrimmedNonEmptyString,
};

export const SilanModelToolCall = Schema.Struct({
  index: NonNegativeInt,
  ...modelToolIdentity,
  arguments: Schema.JsonObject,
  extraContent: Schema.optionalKey(Schema.JsonObject),
});
export type SilanModelToolCall = typeof SilanModelToolCall.Type;

export const SilanModelToolCallFragment = Schema.Struct({
  index: NonNegativeInt,
  ...modelToolIdentity,
  argumentsDelta: Schema.String,
});
export type SilanModelToolCallFragment = typeof SilanModelToolCallFragment.Type;

export const SilanModelReasoningItem = Schema.Struct({
  index: NonNegativeInt,
  item: Schema.Struct({
    type: Schema.Literal("reasoning"),
    id: TrimmedNonEmptyString,
    encrypted_content: Schema.NonEmptyString,
    summary: Schema.Array(
      Schema.Struct({
        type: Schema.Literal("summary_text"),
        text: Schema.String,
      }),
    ),
  }),
});
export type SilanModelReasoningItem = typeof SilanModelReasoningItem.Type;

export const SilanModelImage = Schema.Struct({
  url: Schema.NonEmptyString,
  mimeType: Schema.NonEmptyString,
  name: Schema.optionalKey(Schema.String),
  sizeBytes: Schema.optionalKey(NonNegativeInt),
});
export type SilanModelImage = typeof SilanModelImage.Type;

export const SilanModelMessage = Schema.Union([
  Schema.Struct({
    role: Schema.Literal("system"),
    content: Schema.String,
  }),
  Schema.Struct({
    role: Schema.Literal("user"),
    content: Schema.String,
    images: Schema.optionalKey(Schema.Array(SilanModelImage)),
  }),
  Schema.Struct({
    role: Schema.Literal("assistant"),
    content: Schema.NullOr(Schema.String),
    toolCalls: Schema.optionalKey(Schema.Array(SilanModelToolCall)),
    reasoning: Schema.optionalKey(Schema.Array(SilanModelReasoningItem)),
  }),
  Schema.Struct({
    role: Schema.Literal("tool"),
    toolCallId: TrimmedNonEmptyString,
    content: Schema.String,
  }),
]);
export type SilanModelMessage = typeof SilanModelMessage.Type;

export const SilanModelToolDefinition = Schema.Struct({
  name: TrimmedNonEmptyString,
  description: Schema.optionalKey(Schema.String),
  parameters: Schema.JsonObject,
});
export type SilanModelToolDefinition = typeof SilanModelToolDefinition.Type;

export const SilanModelRequest = Schema.Struct({
  selection: SilanModelSelection,
  messages: Schema.Array(SilanModelMessage).check(Schema.isMinLength(1)),
  tools: Schema.optionalKey(Schema.Array(SilanModelToolDefinition)),
  temperature: Schema.optionalKey(
    Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 2 })),
  ),
  maxTokens: Schema.optionalKey(PositiveInt),
  reasoningEffort: Schema.optionalKey(Schema.NullOr(SilanReasoningEffort)),
  /**
   * Per-request cap, in milliseconds, from issuing the request to the first text
   * or tool-call output. Unset falls back to the configured or default timeout.
   */
  firstOutputTimeoutMs: Schema.optionalKey(PositiveInt),
});
export type SilanModelRequest = typeof SilanModelRequest.Type;

export const SilanModelTokenUsage = Schema.Struct({
  inputTokens: NonNegativeInt,
  outputTokens: NonNegativeInt,
  totalTokens: NonNegativeInt,
  cachedInputTokens: Schema.optionalKey(NonNegativeInt),
  reasoningTokens: Schema.optionalKey(NonNegativeInt),
  costUsd: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))),
});
export type SilanModelTokenUsage = typeof SilanModelTokenUsage.Type;

export const SilanModelStreamEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("responseStarted"),
    model: TrimmedNonEmptyString,
    responseId: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  Schema.Struct({
    type: Schema.Literal("textDelta"),
    text: Schema.NonEmptyString,
  }),
  Schema.Struct({
    type: Schema.Literal("reasoningDelta"),
    text: Schema.NonEmptyString,
  }),
  Schema.Struct({
    type: Schema.Literal("toolCallDelta"),
    ...SilanModelToolCallFragment.fields,
  }),
  Schema.Struct({
    type: Schema.Literal("toolCallCompleted"),
    ...SilanModelToolCall.fields,
  }),
  Schema.Struct({
    type: Schema.Literal("completed"),
    finishReason: TrimmedNonEmptyString,
    usage: Schema.optionalKey(SilanModelTokenUsage),
    reasoning: Schema.optionalKey(Schema.Array(SilanModelReasoningItem)),
  }),
]);
export type SilanModelStreamEvent = typeof SilanModelStreamEvent.Type;

export class SilanModelError extends Schema.TaggedError<SilanModelError>()("SilanModelError", {
  reason: Schema.Literals([
    "unconfigured",
    "authenticationFailed",
    "modelNotFound",
    "rateLimited",
    "protocolError",
    "invalidToolCallArguments",
    "prematureEof",
    "aborted",
    "modelTimeout",
    "visionUnsupported",
    "transportError",
  ]),
  status: Schema.optionalKey(PositiveInt),
  toolIndex: Schema.optionalKey(NonNegativeInt),
  providerMessage: Schema.optionalKey(Schema.String),
}) {
  override get message(): string {
    switch (this.reason) {
      case "unconfigured":
        return "Silan has no available model configuration.";
      case "authenticationFailed":
        return "The model API rejected the credentials.";
      case "modelNotFound":
        return "The requested model or endpoint was not found.";
      case "rateLimited":
        return "The model API is rate-limiting requests.";
      case "protocolError":
        return "The model API returned an invalid streaming response.";
      case "invalidToolCallArguments":
        return "The model returned invalid or incomplete JSON object arguments for a tool call.";
      case "prematureEof":
        return "The model stream ended before reporting a finish reason.";
      case "aborted":
        return "The model request was aborted.";
      case "modelTimeout":
        return "The model took too long to start responding.";
      case "visionUnsupported":
        return "The configured model does not support image inputs.";
      case "transportError":
        return "The model API request failed.";
    }
  }
}
