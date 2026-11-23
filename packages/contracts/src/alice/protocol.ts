import { AliceInferenceCategory, AliceWorkingRuleKey, AliceWorkingRuleValue } from "./inference.ts";
import { AliceWorkId, AliceWorkProgressStep, AliceWorkTestCount } from "./delegation.ts";
import { AliceReasoningEffort } from "../settings.ts";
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
  AliceConversation,
  AliceExperience,
  AliceExperienceRef,
  AliceMatter,
  AliceMatterFields,
  AliceMatterId,
  AliceMemory,
  AliceMemoryId,
  AliceMemoryKind,
  AliceMemoryOrigin,
  AliceMemoryReference,
  AliceMemoryText,
  AliceNoteChange,
  AliceScopeContextEpoch,
  AliceUnderstanding,
  AliceUnderstandingId,
  AliceUnderstandingOrigin,
  AliceUnderstandingScope,
  AliceUnderstandingText,
  AliceConversationId,
  AliceConversationMessage,
  AliceConversationTitle,
  AliceLifecycle,
  AliceMessageInputMetadata,
  AliceObjectRef,
  AliceMessageContent,
  AliceMessageId,
  AlicePrincipalId,
  AliceRevision,
  AliceScopeId,
  AliceRunId,
  AliceWorkObjectId,
  isWellFormedUnicode,
} from "./domain.ts";

export const ALICE_WS_METHODS = {
  aliceCreateConversation: "alice.createConversation",
  aliceForkConversation: "alice.forkConversation",
  aliceConfigureMcp: "alice.configureMcp",
  aliceAppendUserMessage: "alice.appendUserMessage",
  aliceStopRun: "alice.stopRun",
  aliceSetConversationTitle: "alice.setConversationTitle",
  aliceGetConversation: "alice.getConversation",
  aliceListConversations: "alice.listConversations",
  aliceListMessages: "alice.listMessages",
  aliceListNotes: "alice.listNotes",
  aliceGetNote: "alice.getNote",
  aliceListNoteHistory: "alice.listNoteHistory",
  aliceGetNoteHistory: "alice.getNoteHistory",
  aliceMutateNotes: "alice.mutateNotes",
  aliceListMemories: "alice.listMemories",
  aliceInspectMemory: "alice.inspectMemory",
  aliceMutateMemory: "alice.mutateMemory",
  aliceListWork: "alice.listWork",
  aliceApproveWork: "alice.approveWork",
  aliceRevokeWork: "alice.revokeWork",
  aliceStartWork: "alice.startWork",
  aliceCancelWork: "alice.cancelWork",
  aliceAcceptWork: "alice.acceptWork",
  aliceRejectWork: "alice.rejectWork",
  aliceListMatters: "alice.listMatters",
  aliceMutateMatter: "alice.mutateMatter",
  aliceListUnderstanding: "alice.listUnderstanding",
  aliceMutateUnderstanding: "alice.mutateUnderstanding",
  aliceSubscribe: "alice.subscribe",
  aliceSubscribeRuns: "alice.subscribeRuns",
} as const;

// Core owner client scopes present on both current and pre-19108aa7b4 standard pairing grants.
export const ALICE_OWNER_CLIENT_SCOPES = [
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

export const ALICE_MATERIAL_MAX_BYTES = 32_768;
export const ALICE_MATERIAL_MAX_COUNT = 2;
const utf8 = new TextEncoder();

export const AliceMaterialInput = Schema.Struct({
  name: Schema.NonEmptyString.check(Schema.isMaxLength(160)),
  text: Schema.String.check(Schema.isMaxLength(ALICE_MATERIAL_MAX_BYTES)),
}).check(
  Schema.makeFilter(
    ({ name, text }) =>
      (isWellFormedUnicode(name) &&
        isWellFormedUnicode(text) &&
        !text.includes("\0") &&
        utf8.encode(text).byteLength <= ALICE_MATERIAL_MAX_BYTES) ||
      "Expected a bounded UTF-8 text attachment",
  ),
);
export type AliceMaterialInput = typeof AliceMaterialInput.Type;

const AliceMaterialIdentity = Schema.Struct({
  materialId: Schema.NonEmptyString.check(Schema.isMaxLength(128)),
  revision: Schema.Int.check(Schema.isGreaterThan(0)),
});

const AliceMaterialReference = Schema.Struct({
  ...AliceMaterialIdentity.fields,
  runId: AliceRunId,
});
export type AliceMaterialReference = typeof AliceMaterialReference.Type;

const AliceWorkspaceFileGrant = Schema.Struct({
  directory: Schema.NonEmptyString.check(Schema.isMaxLength(4096)),
  relativePath: Schema.NonEmptyString.check(Schema.isMaxLength(1024)),
});
export type AliceWorkspaceFileGrant = typeof AliceWorkspaceFileGrant.Type;

export const AliceRunRequest = Schema.Struct({
  materials: Schema.Array(AliceMaterialInput).check(Schema.isMaxLength(ALICE_MATERIAL_MAX_COUNT)),
  materialReferences: Schema.optionalKey(
    Schema.Array(AliceMaterialReference).check(Schema.isMaxLength(ALICE_MATERIAL_MAX_COUNT)),
  ),
  workspaceFiles: Schema.optionalKey(
    Schema.Array(AliceWorkspaceFileGrant).check(Schema.isMaxLength(ALICE_MATERIAL_MAX_COUNT)),
  ),
}).check(
  Schema.makeFilter(
    ({ materials, materialReferences, workspaceFiles }) =>
      materials.length + (materialReferences?.length ?? 0) + (workspaceFiles?.length ?? 0) <=
        ALICE_MATERIAL_MAX_COUNT || "Too many inspection materials",
  ),
);
export type AliceRunRequest = typeof AliceRunRequest.Type;

export const AliceRunStatus = Schema.Literals([
  "queued",
  "running",
  "completed",
  "failed",
  "interrupted",
]);
export type AliceRunStatus = typeof AliceRunStatus.Type;

const ALICE_RUN_FAILURES = [
  "modelUnavailable",
  "modelFailed",
  "modelTimeout",
  "rateLimited",
  "budgetExceeded",
  "invalidResponse",
  "accessChanged",
] as const;
const runFailureSet: ReadonlySet<string> = new Set(ALICE_RUN_FAILURES);
// Writers only ever produce the literals above, so encoding stays strict.
// Older clients hitting a failure literal from a newer server degrade it to
// modelFailed instead of failing the whole run page or stream decode.
export const AliceRunFailure = Schema.String.pipe(
  Schema.decodeTo(
    Schema.Literals(ALICE_RUN_FAILURES),
    SchemaTransformation.transform<(typeof ALICE_RUN_FAILURES)[number], string>({
      decode: (value) =>
        runFailureSet.has(value) ? (value as (typeof ALICE_RUN_FAILURES)[number]) : "modelFailed",
      encode: (value) => value,
    }),
  ),
);
export type AliceRunFailure = typeof AliceRunFailure.Type;

export const ALICE_PLAN_MAX_STEPS = 8;
export const ALICE_PLAN_MAX_STEP_LENGTH = 140;
export const AliceRunPlan = Schema.Array(
  Schema.Struct({
    step: TrimmedNonEmptyString.check(Schema.isMaxLength(ALICE_PLAN_MAX_STEP_LENGTH)),
    status: Schema.Literals(["pending", "in_progress", "done"]),
  }),
).check(Schema.isMinLength(1), Schema.isMaxLength(ALICE_PLAN_MAX_STEPS));
export type AliceRunPlan = typeof AliceRunPlan.Type;

const AliceRunBudget = Schema.Literals([
  "wallClock",
  "tokens",
  "cost",
  "toolRounds",
  "context",
  "output",
  "modelEvents",
]);
export type AliceRunBudget = typeof AliceRunBudget.Type;

const AliceRunRecovery = Schema.Struct({
  committed: NonNegativeInt,
  retried: NonNegativeInt,
  unknown: NonNegativeInt,
});
export type AliceRunRecovery = typeof AliceRunRecovery.Type;

export const AliceRunUsage = Schema.Struct({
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
export type AliceRunUsage = typeof AliceRunUsage.Type;

export const AliceRunActivity = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("subtask"),
    status: Schema.Literals(["completed", "failed"]),
  }),
  Schema.Struct({ kind: Schema.Literal("plan"), steps: AliceRunPlan }),
  Schema.Struct({ kind: Schema.Literal("recovery"), recovered: AliceRunRecovery }),
  Schema.Struct({ kind: Schema.Literal("budget"), limit: AliceRunBudget }),
  Schema.Struct({ kind: Schema.Literal("title"), title: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("understanding"),
    action: Schema.Literals(["record", "revise", "retract", "proposeRule", "block", "unblock"]),
  }),
  Schema.Struct({
    kind: Schema.Literal("memory"),
    action: Schema.Literals(["record", "revise"]),
    memoryKind: AliceMemoryKind,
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
    status: AliceMatter.fields.status,
  }),
  Schema.Struct({
    kind: Schema.Literal("inspection"),
    name: Schema.String,
    range: Schema.optionalKey(Schema.Struct({ start: NonNegativeInt, end: NonNegativeInt })),
  }),
  Schema.Struct({
    kind: Schema.Literal("note"),
    tool: Schema.Literals(["createNote", "appendToNote"]),
    objectId: AliceWorkObjectId,
    revision: AliceRevision,
  }),
  Schema.Struct({
    kind: Schema.Literal("tool"),
    tool: Schema.String,
    error: Schema.optionalKey(Schema.String),
  }),
]);
export type AliceRunActivity = typeof AliceRunActivity.Type;

export const AliceRunSummary = Schema.Struct({
  id: AliceRunId,
  inputMessageId: AliceMessageId,
  status: AliceRunStatus,
  failure: Schema.NullOr(AliceRunFailure),
  truncated: Schema.optionalKey(Schema.Literal(true)),
  budgetLimited: Schema.optionalKey(Schema.Literal(true)),
  steering: Schema.optionalKey(Schema.Literals(["pending", "consumed"])),
  materialNames: Schema.Array(Schema.String),
  recovered: Schema.optionalKey(AliceRunRecovery),
  // Entries of a kind a newer server added are dropped on decode; an entry of a
  // known kind that fails to decode still fails the whole summary.
  activity: Schema.optionalKey(ForwardCompatibleUnionArray(AliceRunActivity.members, "kind")),
  usage: Schema.optionalKey(AliceRunUsage),
});
export type AliceRunSummary = typeof AliceRunSummary.Type;

/** Run failures that are safe to retry without losing uncommitted work. */
export const ALICE_RETRYABLE_FAILURES = [
  "modelFailed",
  "modelUnavailable",
  "modelTimeout",
  "rateLimited",
  "invalidResponse",
] as const satisfies ReadonlyArray<AliceRunFailure>;

/**
 * Activity kinds a failed run may carry and still be safe to retry. The
 * server additionally stores internal kinds (e.g. `usage`) that clients never
 * see; it whitelists those in its own check.
 */
export const ALICE_RETRY_SAFE_ACTIVITY_KINDS = [
  "inspection",
  "tool",
  "plan",
  "budget",
  "subtask",
] as const satisfies ReadonlyArray<AliceRunActivity["kind"]>;

/**
 * Whether the user may retry a run: it failed with a retryable failure and
 * recorded no activity outside the retry-safe kinds. `interrupted` runs are
 * continued through a different affordance, not this function.
 */
export function isAliceRunRetryable(run: AliceRunSummary): boolean {
  if (run.status !== "failed" || run.failure === null) return false;
  return (
    (ALICE_RETRYABLE_FAILURES as ReadonlyArray<string>).includes(run.failure) &&
    (run.activity ?? []).every((entry) =>
      (ALICE_RETRY_SAFE_ACTIVITY_KINDS as ReadonlyArray<string>).includes(entry.kind),
    )
  );
}

export const AliceRunProjection = Schema.Struct({
  ...AliceRunSummary.fields,
  materials: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        ...AliceMaterialIdentity.fields,
        name: Schema.String,
      }),
    ),
  ),
  text: Schema.String,
  sequence: NonNegativeInt,
});
export type AliceRunProjection = typeof AliceRunProjection.Type;

export const AliceSubscribeRunsInput = Schema.Struct({
  conversationId: AliceConversationId,
  afterSequence: Schema.optionalKey(NonNegativeInt),
});
export type AliceSubscribeRunsInput = typeof AliceSubscribeRunsInput.Type;

const runPosition = {
  environmentId: EnvironmentId,
  ownerScope: AliceScopeId,
  conversationId: AliceConversationId,
  sequence: NonNegativeInt,
};

const aliceRunEventMembers = [
  Schema.Struct({ ...runPosition, type: Schema.Literal("snapshot"), reset: Schema.Boolean }),
  Schema.Struct({ ...runPosition, type: Schema.Literal("runUpdated"), run: AliceRunSummary }),
  Schema.Struct({
    ...runPosition,
    type: Schema.Literal("textDelta"),
    fromSequence: Schema.optionalKey(NonNegativeInt),
    runId: AliceRunId,
    text: Schema.String,
  }),
  Schema.Struct({
    ...runPosition,
    type: Schema.Literal("activityAppended"),
    runId: AliceRunId,
    /** Position of this entry in the run's client-visible activity list. */
    index: NonNegativeInt,
    // An entry of a kind a newer server added decodes to a droppable marker
    // instead of failing the event.
    activity: ForwardCompatibleUnion(AliceRunActivity.members, "kind"),
  }),
  Schema.Struct({
    ...runPosition,
    type: Schema.Literal("workProgress"),
    workId: AliceWorkId,
    attempt: PositiveInt,
    /** Progress revision after applying this event. */
    revision: PositiveInt,
    /** Present replaces the whole step window and its before/after counters. */
    steps: Schema.optionalKey(Schema.Array(AliceWorkProgressStep)),
    stepsBefore: Schema.optionalKey(PositiveInt),
    stepsAfter: Schema.optionalKey(PositiveInt),
    /** Present replaces the test count. */
    tests: Schema.optionalKey(AliceWorkTestCount),
    /** Append `paths` to the file list at index `from`. */
    filesAdded: Schema.optionalKey(
      Schema.Struct({ from: NonNegativeInt, paths: Schema.Array(Schema.String) }),
    ),
    filesTruncated: Schema.optionalKey(Schema.Literal(true)),
    /** Present sets the new total of dropped out-of-directory paths. */
    filesOutside: Schema.optionalKey(PositiveInt),
  }),
];
const isUnknownRunEvent = hasUnknownUnionTag(aliceRunEventMembers, "type");
export const AliceRunEvent = Schema.Union([
  ...aliceRunEventMembers,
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
export type AliceRunEvent = typeof AliceRunEvent.Type;

export class AliceRunRequestError extends Schema.TaggedError<AliceRunRequestError>()(
  "AliceRunRequestError",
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
  content: AliceMessageContent,
  clientMetadata: Schema.optionalKey(AliceMessageInputMetadata),
  noteReference: Schema.optionalKey(AliceObjectRef),
  runRequest: Schema.optionalKey(AliceRunRequest),
};

export const AliceCommandId = CommandId.check(Schema.isMaxLength(128));

export const AliceCreateConversationInput = Schema.Struct({
  commandId: AliceCommandId,
  conversationId: Schema.optionalKey(AliceConversationId),
  title: Schema.optionalKey(AliceConversationTitle),
  initialMessage: Schema.optionalKey(Schema.Struct(userMessageFields)),
});
export type AliceCreateConversationInput = typeof AliceCreateConversationInput.Type;

export const AliceForkConversationInput = Schema.Struct({
  commandId: AliceCommandId,
  conversationId: AliceConversationId,
  messageId: AliceMessageId,
  includeReply: Schema.optionalKey(Schema.Boolean),
});
export type AliceForkConversationInput = typeof AliceForkConversationInput.Type;

const appendTargetFields = {
  commandId: AliceCommandId,
  conversationId: AliceConversationId,
  expectedRevision: AliceRevision,
};
export const AliceAppendUserMessageInput = Schema.Union([
  Schema.Struct({ ...appendTargetFields, ...userMessageFields }),
  Schema.Struct({ ...appendTargetFields, continueFromRunId: AliceRunId }),
]);
export type AliceAppendUserMessageInput = typeof AliceAppendUserMessageInput.Type;

export const AliceStopRunInput = Schema.Struct({
  commandId: AliceCommandId,
  conversationId: AliceConversationId,
  runId: AliceRunId,
});
export type AliceStopRunInput = typeof AliceStopRunInput.Type;

export const AliceSetConversationTitleInput = Schema.Struct({
  commandId: AliceCommandId,
  conversationId: AliceConversationId,
  expectedRevision: AliceRevision,
  title: AliceConversationTitle,
});
export type AliceSetConversationTitleInput = typeof AliceSetConversationTitleInput.Type;

export const AliceOperation = Schema.Literals([
  "createConversation",
  "forkConversation",
  "appendUserMessage",
  "stopRun",
  "setConversationTitle",
  "mutateUnderstanding",
  "mutateMemory",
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
]);
export type AliceOperation = typeof AliceOperation.Type;

export const AliceReceipt = Schema.Struct({
  commandId: AliceCommandId,
  environmentId: EnvironmentId,
  principalId: AlicePrincipalId,
  targetScope: AliceScopeId,
  operation: AliceOperation,
  committedAt: IsoDateTime,
  revision: AliceRevision,
});

const understandingFields = {
  sourceMessageId: AliceMessageId,
  text: AliceUnderstandingText,
  scope: AliceUnderstandingScope,
  origin: AliceUnderstandingOrigin,
  quote: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(240))),
  inferenceCategory: Schema.optionalKey(AliceInferenceCategory),
  matterId: Schema.optionalKey(AliceMatterId),
};
const understandingTarget = {
  understandingId: AliceUnderstandingId,
  expectedRevision: AliceRevision,
};

export const AliceWorkingRuleProposal = Schema.Struct({
  ruleKey: AliceWorkingRuleKey,
  ruleValue: AliceWorkingRuleValue,
  sourceMessageId: AliceMessageId,
  quote: TrimmedNonEmptyString.check(Schema.isMaxLength(240)),
  origin: Schema.Literals(["aliceInferred", "userStated"]),
});

export const AliceUnderstandingRevision = Schema.Struct({
  action: Schema.Literal("revise"),
  ...understandingTarget,
  ...understandingFields,
});

export const AliceUnderstandingChange = Schema.Union([
  Schema.Struct({ action: Schema.Literal("proposeRule"), ...AliceWorkingRuleProposal.fields }),
  Schema.Struct({ action: Schema.Literal("record"), ...understandingFields }),
  AliceUnderstandingRevision,
  Schema.Struct({
    action: Schema.Literal("revise"),
    confirm: Schema.Literal(true),
    ...understandingTarget,
  }),
  Schema.Struct({
    action: Schema.Literals(["retract", "block", "unblock"]),
    ...understandingTarget,
  }),
]);
export type AliceUnderstandingChange = typeof AliceUnderstandingChange.Type;

export const AliceMutateUnderstandingInput = Schema.Struct({
  conversationId: AliceConversationId,
  commandId: AliceCommandId,
  change: AliceUnderstandingChange,
});
export type AliceMutateUnderstandingInput = typeof AliceMutateUnderstandingInput.Type;

export const AliceMutateUnderstandingResult = Schema.Struct({
  understanding: AliceUnderstanding,
  receipt: AliceReceipt,
  scopeContextEpoch: AliceScopeContextEpoch,
});
export type AliceMutateUnderstandingResult = typeof AliceMutateUnderstandingResult.Type;

export const AliceListUnderstandingInput = Schema.Struct({
  conversationId: AliceConversationId,
  before: Schema.optionalKey(PositiveInt),
});
export type AliceListUnderstandingInput = typeof AliceListUnderstandingInput.Type;

export const AliceListUnderstandingResult = Schema.Struct({
  entries: Schema.Array(
    Schema.Struct({
      understanding: AliceUnderstanding,
      experience: AliceExperience,
      supportingExperience: Schema.optionalKey(AliceExperience),
      blocked: Schema.optionalKey(Schema.Boolean),
      expired: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  nextCursor: Schema.NullOr(PositiveInt),
});
export type AliceListUnderstandingResult = typeof AliceListUnderstandingResult.Type;

const memoryTarget = {
  memoryId: AliceMemoryId,
  expectedRevision: AliceRevision,
};
const memoryDetails = {
  text: AliceMemoryText,
  kind: AliceMemoryKind,
};
export const AliceMemoryChange = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("record"),
    ...memoryDetails,
    origin: AliceMemoryOrigin,
    sourceMessageId: AliceMessageId,
    reference: Schema.optionalKey(AliceMemoryReference),
  }),
  Schema.Struct({
    action: Schema.Literal("revise"),
    ...memoryTarget,
    ...memoryDetails,
    sourceMessageId: Schema.optionalKey(AliceMessageId),
  }),
  Schema.Struct({
    action: Schema.Literals(["confirm", "pause", "resume", "forget"]),
    ...memoryTarget,
  }),
]);
export type AliceMemoryChange = typeof AliceMemoryChange.Type;

const matterTarget = {
  matterId: AliceMatterId,
  expectedRevision: AliceRevision,
};
const matterDetails = {
  ...AliceMatterFields,
  openQuestion: Schema.optionalKey(AliceMatterFields.openQuestion),
};
export const AliceMatterChange = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("create"),
    ...matterDetails,
    origin: AliceMemoryOrigin,
    sourceMessageId: AliceMessageId,
    linkConversation: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    action: Schema.Literal("revise"),
    ...matterTarget,
    ...matterDetails,
    sourceMessageId: Schema.optionalKey(AliceMessageId),
  }),
  Schema.Struct({
    action: Schema.Literals(["confirm", "pause", "complete", "abandon", "reopen"]),
    ...matterTarget,
  }),
]);
export type AliceMatterChange = typeof AliceMatterChange.Type;

export const AliceListMattersInput = Schema.Struct({
  before: Schema.optionalKey(PositiveInt),
});
export type AliceListMattersInput = typeof AliceListMattersInput.Type;

export const AliceListMattersResult = Schema.Struct({
  entries: Schema.Array(AliceMatter),
  nextCursor: Schema.NullOr(PositiveInt),
});
export type AliceListMattersResult = typeof AliceListMattersResult.Type;

export const AliceMutateMatterInput = Schema.Struct({
  conversationId: Schema.optionalKey(AliceConversationId),
  commandId: AliceCommandId,
  change: AliceMatterChange,
});
export type AliceMutateMatterInput = typeof AliceMutateMatterInput.Type;

export const AliceMutateMatterResult = Schema.Struct({
  matter: AliceMatter,
  scopeContextEpoch: AliceScopeContextEpoch,
  receipt: AliceReceipt,
});
export type AliceMutateMatterResult = typeof AliceMutateMatterResult.Type;

export const AliceListMemoriesInput = Schema.Struct({
  before: Schema.optionalKey(PositiveInt),
});
export type AliceListMemoriesInput = typeof AliceListMemoriesInput.Type;

export const AliceListMemoriesResult = Schema.Struct({
  entries: Schema.Array(AliceMemory),
  nextCursor: Schema.NullOr(PositiveInt),
});
export type AliceListMemoriesResult = typeof AliceListMemoriesResult.Type;

export const AliceInspectMemoryInput = Schema.Struct(memoryTarget);
export type AliceInspectMemoryInput = typeof AliceInspectMemoryInput.Type;

export const AliceInspectMemoryResult = Schema.Struct({
  environmentId: EnvironmentId,
  ownerScope: AliceScopeId,
  revisions: Schema.Array(
    Schema.Struct({
      memoryId: AliceMemoryId,
      revision: AliceRevision,
      conversationId: AliceConversationId,
      source: AliceExperienceRef,
      reference: Schema.NullOr(AliceMemoryReference),
    }),
  ),
});
export type AliceInspectMemoryResult = typeof AliceInspectMemoryResult.Type;

export const AliceMutateMemoryInput = Schema.Struct({
  conversationId: AliceConversationId,
  commandId: AliceCommandId,
  change: AliceMemoryChange,
});
export type AliceMutateMemoryInput = typeof AliceMutateMemoryInput.Type;

export const AliceMutateMemoryResult = Schema.Struct({
  memoryId: AliceMemoryId,
  revision: AliceRevision,
  deleted: Schema.Boolean,
  receipt: AliceReceipt,
  scopeContextEpoch: AliceScopeContextEpoch,
});
export type AliceMutateMemoryResult = typeof AliceMutateMemoryResult.Type;

const mutationResultFields = {
  conversation: AliceConversation,
  receipt: AliceReceipt,
  runId: Schema.optionalKey(AliceRunId),
};

export const AliceCreateConversationResult = Schema.Struct({
  ...mutationResultFields,
  message: Schema.optionalKey(AliceConversationMessage),
});
export type AliceCreateConversationResult = typeof AliceCreateConversationResult.Type;

export const AliceAppendUserMessageResult = Schema.Struct({
  ...mutationResultFields,
  message: AliceConversationMessage,
});
export type AliceAppendUserMessageResult = typeof AliceAppendUserMessageResult.Type;

export const AliceStopRunResult = Schema.Struct({
  conversation: AliceConversation,
  receipt: AliceReceipt,
  run: AliceRunProjection,
});
export type AliceStopRunResult = typeof AliceStopRunResult.Type;

export const AliceSetConversationTitleResult = Schema.Struct({
  conversation: AliceConversation,
  receipt: AliceReceipt,
});
export type AliceSetConversationTitleResult = typeof AliceSetConversationTitleResult.Type;

export const ALICE_PAGE_MAX_LIMIT = 100;
const pageLimit = Schema.optionalKey(
  Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: ALICE_PAGE_MAX_LIMIT })),
);

const cursorIsoDateTime = IsoDateTime.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/),
  Schema.makeFilter(
    (value) => Option.isSome(DateTime.make(value)) || "Expected an ISO UTC timestamp",
  ),
);

const AliceConversationCursor = Schema.Struct({
  updatedAt: cursorIsoDateTime,
  conversationId: AliceConversationId,
  sequence: Schema.optionalKey(NonNegativeInt),
});

const AliceMessageCursor = Schema.Struct({
  ordinal: PositiveInt,
  messageId: AliceMessageId,
});

export const AliceListConversationsInput = Schema.Struct({
  lifecycle: Schema.optionalKey(AliceLifecycle),
  limit: pageLimit,
  cursor: Schema.optionalKey(AliceConversationCursor),
});
export type AliceListConversationsInput = typeof AliceListConversationsInput.Type;

export const AliceListConversationsResult = Schema.Struct({
  conversations: Schema.Array(AliceConversation),
  nextCursor: Schema.NullOr(AliceConversationCursor),
  sequence: NonNegativeInt,
});
export type AliceListConversationsResult = typeof AliceListConversationsResult.Type;

export const AliceListMessagesInput = Schema.Struct({
  conversationId: AliceConversationId,
  limit: pageLimit,
  cursor: Schema.optionalKey(AliceMessageCursor),
  includeRuns: Schema.optionalKey(Schema.Boolean),
  includeMaterialReferences: Schema.optionalKey(Schema.Boolean),
});
export type AliceListMessagesInput = typeof AliceListMessagesInput.Type;

export const AliceListMessagesResult = Schema.Struct({
  messages: Schema.Array(AliceConversationMessage),
  nextCursor: Schema.NullOr(AliceMessageCursor),
  runs: Schema.optionalKey(Schema.Array(AliceRunProjection)),
  runSequence: Schema.optionalKey(NonNegativeInt),
});
export type AliceListMessagesResult = typeof AliceListMessagesResult.Type;

export const AliceGetConversationInput = AliceListMessagesInput;
export type AliceGetConversationInput = typeof AliceGetConversationInput.Type;

export const AliceGetConversationResult = Schema.Struct({
  conversation: AliceConversation,
  ...AliceListMessagesResult.fields,
  sequence: NonNegativeInt,
});
export type AliceGetConversationResult = typeof AliceGetConversationResult.Type;

export const AliceSubscribeInput = Schema.Struct({
  afterSequence: Schema.optionalKey(NonNegativeInt),
  includeUnderstanding: Schema.optionalKey(Schema.Boolean),
  includeMemory: Schema.optionalKey(Schema.Boolean),
  includeMatters: Schema.optionalKey(Schema.Boolean),
  includeWork: Schema.optionalKey(Schema.Boolean),
  includeNotes: Schema.optionalKey(Schema.Boolean),
});
export type AliceSubscribeInput = typeof AliceSubscribeInput.Type;

const streamPosition = {
  environmentId: EnvironmentId,
  ownerScope: AliceScopeId,
  // Monotonic scope sequence persisted across restarts; `reset: true` calls for a fresh paged read.
  sequence: NonNegativeInt,
};

export const AliceStreamEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("notesChanged"),
    ...streamPosition,
    changes: Schema.Array(AliceNoteChange),
  }),
  Schema.Struct({
    type: Schema.Literal("workChanged"),
    ...streamPosition,
    conversationId: AliceConversationId,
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
    conversation: AliceConversation,
    message: Schema.optionalKey(AliceConversationMessage),
  }),
  Schema.Struct({
    type: Schema.Literal("conversationUpdated"),
    ...streamPosition,
    conversation: AliceConversation,
  }),
  Schema.Struct({
    type: Schema.Literal("messageAppended"),
    ...streamPosition,
    conversation: AliceConversation,
    message: AliceConversationMessage,
  }),
]);
export type AliceStreamEvent = typeof AliceStreamEvent.Type;

export class AliceAccessDeniedError extends Schema.TaggedError<AliceAccessDeniedError>()(
  "AliceAccessDeniedError",
  {},
) {
  override get message() {
    return "Silan conversations require an owner client session.";
  }
}

export class AliceConversationNotFoundError extends Schema.TaggedError<AliceConversationNotFoundError>()(
  "AliceConversationNotFoundError",
  { conversationId: AliceConversationId },
) {
  override get message() {
    return "Silan conversation was not found.";
  }
}

export class AliceRevisionConflictError extends Schema.TaggedError<AliceRevisionConflictError>()(
  "AliceRevisionConflictError",
  {
    conversationId: Schema.optionalKey(AliceConversationId),
    objectId: Schema.optionalKey(AliceWorkObjectId),
    expectedRevision: AliceRevision,
    actualRevision: AliceRevision,
  },
) {
  override get message() {
    return this.objectId === undefined
      ? "Silan conversation changed since the expected revision."
      : "Silan work object changed since the expected revision.";
  }
}

export class AliceCommandConflictError extends Schema.TaggedError<AliceCommandConflictError>()(
  "AliceCommandConflictError",
  { commandId: AliceCommandId },
) {
  override get message() {
    return "This Silan command ID was already used for a different request.";
  }
}

export class AliceValidationError extends Schema.TaggedError<AliceValidationError>()(
  "AliceValidationError",
  {
    reason: Schema.Literals([
      "conversationExists",
      "conversationArchived",
      "runNotFound",
      "messageNotFound",
      "customTitle",
      "invalidPageLimit",
      "invalidUnicode",
      "invalidNoteReference",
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
      case "invalidUnicode":
        return "The Silan input contains malformed Unicode.";
      case "invalidCursor":
        return "The Silan pagination cursor is invalid.";
    }
  }
}

export const AliceReadError = Schema.Union([
  AliceAccessDeniedError,
  AliceConversationNotFoundError,
  AliceValidationError,
]);
export type AliceReadError = typeof AliceReadError.Type;

export class AliceUnderstandingError extends Schema.TaggedError<AliceUnderstandingError>()(
  "AliceUnderstandingError",
  { reason: Schema.Literals(["sourceNotFound", "notFound", "revisionConflict", "invalidChange"]) },
) {}

export const AliceUnderstandingMutationError = Schema.Union([
  ...AliceReadError.members,
  AliceUnderstandingError,
  AliceCommandConflictError,
]);
export type AliceUnderstandingMutationError = typeof AliceUnderstandingMutationError.Type;

export class AliceMemoryError extends Schema.TaggedError<AliceMemoryError>()("AliceMemoryError", {
  reason: Schema.Literals(["sourceNotFound", "notFound", "revisionConflict", "invalidChange"]),
}) {}

export const AliceInspectMemoryError = Schema.Union([AliceAccessDeniedError, AliceMemoryError]);

export class AliceMatterError extends Schema.TaggedError<AliceMatterError>()("AliceMatterError", {
  reason: Schema.Literals(["sourceNotFound", "notFound", "revisionConflict", "invalidChange"]),
}) {}

export const AliceMatterMutationError = Schema.Union([
  ...AliceReadError.members,
  AliceMatterError,
  AliceCommandConflictError,
]);
export type AliceMatterMutationError = typeof AliceMatterMutationError.Type;

export const AliceMemoryMutationError = Schema.Union([
  ...AliceReadError.members,
  AliceMemoryError,
  AliceCommandConflictError,
]);
export type AliceMemoryMutationError = typeof AliceMemoryMutationError.Type;

export const AliceMutationError = Schema.Union([
  ...AliceReadError.members,
  AliceRevisionConflictError,
  AliceCommandConflictError,
  AliceRunRequestError,
]);
export type AliceMutationError = typeof AliceMutationError.Type;

import { TrimmedNonEmptyString } from "../baseSchemas.ts";
import { ProviderInstanceId } from "../providerInstance.ts";

export const AliceModelSelection = Schema.Struct({
  instanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString,
});
export type AliceModelSelection = typeof AliceModelSelection.Type;

const modelToolIdentity = {
  toolCallId: TrimmedNonEmptyString,
  toolName: TrimmedNonEmptyString,
};

export const AliceModelToolCall = Schema.Struct({
  index: NonNegativeInt,
  ...modelToolIdentity,
  arguments: Schema.JsonObject,
  extraContent: Schema.optionalKey(Schema.JsonObject),
});
export type AliceModelToolCall = typeof AliceModelToolCall.Type;

export const AliceModelToolCallFragment = Schema.Struct({
  index: NonNegativeInt,
  ...modelToolIdentity,
  argumentsDelta: Schema.String,
});
export type AliceModelToolCallFragment = typeof AliceModelToolCallFragment.Type;

export const AliceModelReasoningItem = Schema.Struct({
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
export type AliceModelReasoningItem = typeof AliceModelReasoningItem.Type;

export const AliceModelMessage = Schema.Union([
  Schema.Struct({
    role: Schema.Literals(["system", "user"]),
    content: Schema.String,
  }),
  Schema.Struct({
    role: Schema.Literal("assistant"),
    content: Schema.NullOr(Schema.String),
    toolCalls: Schema.optionalKey(Schema.Array(AliceModelToolCall)),
    reasoning: Schema.optionalKey(Schema.Array(AliceModelReasoningItem)),
  }),
  Schema.Struct({
    role: Schema.Literal("tool"),
    toolCallId: TrimmedNonEmptyString,
    content: Schema.String,
  }),
]);
export type AliceModelMessage = typeof AliceModelMessage.Type;

export const AliceModelToolDefinition = Schema.Struct({
  name: TrimmedNonEmptyString,
  description: Schema.optionalKey(Schema.String),
  parameters: Schema.JsonObject,
});
export type AliceModelToolDefinition = typeof AliceModelToolDefinition.Type;

export const AliceModelRequest = Schema.Struct({
  selection: AliceModelSelection,
  messages: Schema.Array(AliceModelMessage).check(Schema.isMinLength(1)),
  tools: Schema.optionalKey(Schema.Array(AliceModelToolDefinition)),
  temperature: Schema.optionalKey(
    Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 2 })),
  ),
  maxTokens: Schema.optionalKey(PositiveInt),
  reasoningEffort: Schema.optionalKey(AliceReasoningEffort),
  /**
   * Per-request cap, in milliseconds, from issuing the request to the first text
   * or tool-call output. Unset falls back to the configured or default timeout.
   */
  firstOutputTimeoutMs: Schema.optionalKey(PositiveInt),
});
export type AliceModelRequest = typeof AliceModelRequest.Type;

export const AliceModelTokenUsage = Schema.Struct({
  inputTokens: NonNegativeInt,
  outputTokens: NonNegativeInt,
  totalTokens: NonNegativeInt,
  cachedInputTokens: Schema.optionalKey(NonNegativeInt),
  reasoningTokens: Schema.optionalKey(NonNegativeInt),
  costUsd: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))),
});
export type AliceModelTokenUsage = typeof AliceModelTokenUsage.Type;

export const AliceModelStreamEvent = Schema.Union([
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
    type: Schema.Literal("toolCallDelta"),
    ...AliceModelToolCallFragment.fields,
  }),
  Schema.Struct({
    type: Schema.Literal("toolCallCompleted"),
    ...AliceModelToolCall.fields,
  }),
  Schema.Struct({
    type: Schema.Literal("completed"),
    finishReason: TrimmedNonEmptyString,
    usage: Schema.optionalKey(AliceModelTokenUsage),
    reasoning: Schema.optionalKey(Schema.Array(AliceModelReasoningItem)),
  }),
]);
export type AliceModelStreamEvent = typeof AliceModelStreamEvent.Type;

export class AliceModelError extends Schema.TaggedError<AliceModelError>()("AliceModelError", {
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
      case "transportError":
        return "The model API request failed.";
    }
  }
}
