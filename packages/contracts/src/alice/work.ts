import { AliceMcpOperation } from "./mcp.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  CheckpointId,
  CheckpointRef,
  EnvironmentId,
  IsoDateTime,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TrimmedNonEmptyString,
} from "../baseSchemas.ts";
import { ProviderInstanceId } from "../providerInstance.ts";
import { OrchestrationV2ProviderTurnTokenUsage } from "../orchestrationV2.ts";
import { TurnTokenUsage } from "../providerRuntime.ts";
import {
  AliceConversationId,
  AliceConversationTitle,
  AliceExperienceRef,
  AliceMatterId,
  AlicePinnedNoteReference,
  AlicePrincipalId,
  AliceRevision,
  AliceRunId,
  AliceScopeId,
  isWellFormedUnicode,
} from "./domain.ts";
import {
  AliceCommandId,
  AliceCommandConflictError,
  AliceReadError,
  AliceReceipt,
} from "./protocol.ts";
import { AliceDelegationAskRule, AliceWorkActions } from "./delegation.ts";

// Defined in `delegation.ts` (a leaf module) so `settings.ts` can bound its
// `aliceDelegation` limits and `protocol.ts` can carry Work progress events
// without entering the work→protocol import cycle.
export {
  ALICE_WORK_MAX_BUDGET,
  ALICE_WORK_MAX_MINUTES,
  ALICE_WORK_PROGRESS_MAX_FILES,
  ALICE_WORK_PROGRESS_MAX_STEP_LENGTH,
  ALICE_WORK_PROGRESS_MAX_STEPS,
  AliceWorkId,
  AliceWorkProgress,
  AliceWorkProgressStep,
  AliceWorkTestCount,
} from "./delegation.ts";
import {
  ALICE_WORK_MAX_BUDGET,
  ALICE_WORK_MAX_MINUTES,
  AliceWorkId,
  AliceWorkProgress,
} from "./delegation.ts";
export const ALICE_WORK_MAX_INPUTS = 4;
export const ALICE_WORK_MAX_GOAL_LENGTH = 2_000;
export const ALICE_WORK_MAX_APPROVAL_REASON_LENGTH = 240;
const ALICE_WORK_MAX_PENDING_REASONS = 8;
export const ALICE_WORK_MAX_BOUNDARY_ITEMS = 8;
export const ALICE_WORK_MAX_BOUNDARY_SUMMARY_LENGTH = 512;
export const ALICE_WORK_MAX_REPAIR_NOTE_LENGTH = 500;

export const AliceWorkCategory = Schema.Literals(["read", "write"]);
export type AliceWorkCategory = typeof AliceWorkCategory.Type;
const categories = Schema.Array(AliceWorkCategory).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(AliceWorkCategory.literals.length),
  Schema.makeFilter((values) => new Set(values).size === values.length),
);
const budget = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: ALICE_WORK_MAX_BUDGET }));
const goal = TrimmedNonEmptyString.check(
  Schema.isMaxLength(ALICE_WORK_MAX_GOAL_LENGTH),
  Schema.makeFilter(isWellFormedUnicode),
);
const materialId = Schema.NonEmptyString.check(Schema.isMaxLength(128));
export const ALICE_WORK_MAX_CRITERIA = 6;
export const ALICE_WORK_FILE_PREVIEW_BYTES = 8192;
export const ALICE_WORK_MAX_EVIDENCE_LENGTH = 256;
const ALICE_WORK_MAX_PATH_LENGTH = 240;
export const ALICE_WORK_MAX_CRITERION_LENGTH = 240;
export const ALICE_WORK_MAX_COLUMNS = 16;
export const ALICE_WORK_MAX_COLUMN_LENGTH = 80;

const boundedText = (max: number) =>
  Schema.NonEmptyString.check(Schema.isMaxLength(max), Schema.makeFilter(isWellFormedUnicode));
const AliceWorkRelativePath = boundedText(ALICE_WORK_MAX_PATH_LENGTH);
const sha256 = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));
const rowCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const columns = Schema.Array(boundedText(ALICE_WORK_MAX_COLUMN_LENGTH)).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(ALICE_WORK_MAX_COLUMNS),
  Schema.makeFilter((values) => new Set(values).size === values.length),
);
const path = AliceWorkRelativePath;
const machineCheck = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("fileExists"), path }),
  Schema.Struct({ kind: Schema.Literal("csvColumns"), path, columns }),
  Schema.Struct({
    kind: Schema.Literal("csvRowCount"),
    path,
    min: Schema.optionalKey(rowCount),
    max: Schema.optionalKey(rowCount),
  }).check(
    Schema.makeFilter(
      ({ min, max }) =>
        (min !== undefined || max !== undefined) && (max === undefined || (min ?? 0) <= max),
    ),
  ),
  Schema.Struct({
    kind: Schema.Literal("textContains"),
    path,
    text: boundedText(ALICE_WORK_MAX_EVIDENCE_LENGTH),
  }),
  Schema.Struct({ kind: Schema.Literal("jsonParses"), path }),
]);
const acceptance = Schema.Array(
  Schema.Struct({
    description: TrimmedNonEmptyString.check(
      Schema.isMaxLength(ALICE_WORK_MAX_CRITERION_LENGTH),
      Schema.makeFilter(isWellFormedUnicode),
    ),
    check: Schema.optionalKey(machineCheck),
  }),
).check(Schema.isMinLength(1), Schema.isMaxLength(ALICE_WORK_MAX_CRITERIA));
export type AliceWorkAcceptance = typeof acceptance.Type;

const proposalFields = {
  title: AliceConversationTitle,
  goal,
  categories,
  budget,
  actions: Schema.optionalKey(AliceWorkActions),
  acceptance: Schema.optionalKey(acceptance),
  mcpOperation: Schema.optionalKey(AliceMcpOperation),
};

export const AliceWorkProposal = Schema.Struct({
  ...proposalFields,
  /**
   * Alice's verdict on whether the user must approve this Work. `true` keeps the
   * proposal pending for the user; `false` proceeds through the configured
   * delegation scope for self-approval.
   */
  askUser: Schema.Boolean.pipe(
    // Absent asks: the safe default keeps the proposal waiting for the user.
    Schema.withDecodingDefault(Effect.succeed(true)),
  ),
  /** Recorded on the approval record either way: why Alice asked, or why she approved. */
  approvalReason: Schema.optionalKey(
    TrimmedNonEmptyString.check(
      Schema.isMaxLength(ALICE_WORK_MAX_APPROVAL_REASON_LENGTH),
      Schema.makeFilter(isWellFormedUnicode),
    ),
  ),
  expiresInMinutes: Schema.Int.check(
    Schema.isBetween({ minimum: 1, maximum: ALICE_WORK_MAX_MINUTES }),
  ),
  matterId: Schema.optionalKey(AliceMatterId),
  includePinnedNote: Schema.optionalKey(Schema.Boolean),
  materialIds: Schema.optionalKey(
    Schema.Array(materialId).check(
      Schema.isMaxLength(ALICE_WORK_MAX_INPUTS),
      Schema.makeFilter((ids) => new Set(ids).size === ids.length),
    ),
  ),
}).check(
  Schema.makeFilter(
    ({ materialIds, includePinnedNote }) =>
      (materialIds?.length ?? 0) + (includePinnedNote ? 1 : 0) <= ALICE_WORK_MAX_INPUTS,
  ),
);
export type AliceWorkProposal = typeof AliceWorkProposal.Type;

const executor = Schema.Struct({ kind: Schema.Literals(["t3Provider", "aliceMcp"]) });
const input = Schema.Struct({
  source: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("material"), materialId, revision: AliceRevision }),
    AlicePinnedNoteReference,
  ]),
  name: Schema.NonEmptyString,
  digest: Schema.NonEmptyString,
  file: Schema.NonEmptyString,
});
export const AliceWorkParameters = Schema.Struct({
  title: AliceConversationTitle,
  goal,
  inputs: Schema.Array(input).check(Schema.isMaxLength(ALICE_WORK_MAX_INPUTS)),
  acceptance: proposalFields.acceptance,
  mcpOperation: proposalFields.mcpOperation,
});
export type AliceWorkParameters = typeof AliceWorkParameters.Type;

const resource = Schema.Struct({
  kind: Schema.Literal("sandboxDirectory"),
  directory: Schema.NonEmptyString,
});

const workStatus = Schema.Literals([
  "starting",
  "running",
  "clarification",
  "failed",
  "cancelled",
  "needsVerification",
  "executed",
]);
export const AliceWorkEvent = Schema.Struct({
  type: workStatus,
  at: IsoDateTime,
  text: Schema.optionalKey(Schema.String),
  requestId: Schema.optionalKey(RuntimeRequestId),
});
export type AliceWorkEvent = typeof AliceWorkEvent.Type;

export const AliceWorkEvidence = Schema.Struct({
  path,
  sha256,
  sizeBytes: rowCount,
  columns: Schema.optionalKey(
    Schema.Array(Schema.String).check(Schema.isMaxLength(ALICE_WORK_MAX_COLUMNS)),
  ),
  rowCount: Schema.optionalKey(rowCount),
  quote: Schema.optionalKey(boundedText(ALICE_WORK_MAX_EVIDENCE_LENGTH)),
});
export type AliceWorkEvidence = typeof AliceWorkEvidence.Type;

const criterionReason = Schema.Literals([
  "fileNotRecorded",
  "resultChanged",
  "fileTooLarge",
  "invalidText",
  "invalidCsv",
  "invalidJson",
  "checkMismatch",
]);
const criterionIdentity = { criterion: rowCount, description: Schema.String };
export const AliceWorkCriterionOutcome = Schema.Union([
  Schema.Struct({ ...criterionIdentity, status: Schema.Literal("needsJudgement") }),
  Schema.Struct({
    ...criterionIdentity,
    status: Schema.Literal("pass"),
    evidence: AliceWorkEvidence,
  }),
  Schema.Struct({
    ...criterionIdentity,
    status: Schema.Literal("fail"),
    path,
    reason: Schema.optionalKey(criterionReason),
    evidence: Schema.optionalKey(AliceWorkEvidence),
  }),
]);
export type AliceWorkCriterionOutcome = typeof AliceWorkCriterionOutcome.Type;

const resultState = Schema.Literals([
  "executed",
  "verified",
  "verificationFailed",
  "boundaryViolation",
  "userAccepted",
  "userRejected",
]);
export const AliceWorkVerificationRecord = Schema.Struct({
  status: resultState,
  criteria: Schema.Array(AliceWorkCriterionOutcome).check(
    Schema.isMaxLength(ALICE_WORK_MAX_CRITERIA),
  ),
  at: IsoDateTime,
});
export type AliceWorkVerificationRecord = typeof AliceWorkVerificationRecord.Type;

export const AliceWorkResult = Schema.Struct({
  status: Schema.Union([resultState, Schema.Literal("awaitingVerification")]),
  verification: Schema.optionalKey(
    Schema.Struct({
      ...AliceWorkVerificationRecord.fields,
      experience: AliceExperienceRef,
    }),
  ),
  files: Schema.Array(Schema.Struct({ path: Schema.String, sizeBytes: rowCount, sha256 })).check(
    Schema.isMaxLength(64),
  ),
  filesTruncated: Schema.Boolean,
  finalMessage: Schema.String,
  checkpoint: Schema.NullOr(
    Schema.Struct({
      id: CheckpointId,
      ref: CheckpointRef,
      parentId: Schema.NullOr(CheckpointId),
    }),
  ),
});
export type AliceWorkResult = typeof AliceWorkResult.Type;

export const AliceWorkDelegation = Schema.Struct({
  attempt: Schema.Int.check(Schema.isGreaterThan(0)),
  threadId: ThreadId,
  runId: Schema.optionalKey(RunId),
  sourceRunId: AliceRunId,
  requestedByRunId: Schema.optionalKey(AliceRunId),
  instanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString,
  actualModel: Schema.optionalKey(TrimmedNonEmptyString),
  status: workStatus,
  requestedAt: IsoDateTime,
  startedAt: Schema.optionalKey(IsoDateTime),
  finishedAt: Schema.optionalKey(IsoDateTime),
  usage: Schema.optionalKey(
    Schema.Struct({
      tokens: Schema.optionalKey(TurnTokenUsage),
      snapshot: Schema.optionalKey(OrchestrationV2ProviderTurnTokenUsage),
    }),
  ),
  events: Schema.Array(AliceWorkEvent).check(Schema.isMaxLength(16)),
  /** Clarification the starter appended to the goal on a repair attempt. */
  repairNote: Schema.optionalKey(boundedText(ALICE_WORK_MAX_REPAIR_NOTE_LENGTH)),
  /** Client-visible progress derived from the attempt's turn items. */
  progress: Schema.optionalKey(AliceWorkProgress),
  result: Schema.optionalKey(
    Schema.Struct({
      ...AliceWorkResult.fields,
      experience: AliceExperienceRef,
    }),
  ),
});
export type AliceWorkDelegation = typeof AliceWorkDelegation.Type;

/** Why a proposal could not be self-approved and stayed `proposed`. */
export const AliceWorkPendingReason = Schema.Literals([
  "approvalMode",
  "userRequested",
  "askBefore",
  // No longer produced: MCP writes now follow the same dynamic scope judgment
  // as other Work. Kept so stored approval records still decode.
  "mcpWrite",
  "attemptsExceeded",
  "minutesExceeded",
  "concurrencyLimit",
  "noEnabledExecutors",
]);
export type AliceWorkPendingReason = typeof AliceWorkPendingReason.Type;

/** The `aliceDelegation` scope snapshot an approval decision was made against. */
export const AliceWorkApprovalScope = Schema.Struct({
  approval: Schema.Literals(["alice", "user"]),
  executors: Schema.optionalKey(Schema.Array(ProviderInstanceId)),
  askBefore: Schema.Array(AliceDelegationAskRule),
  maxAttempts: Schema.Int,
  maxMinutes: Schema.Int,
  maxConcurrent: Schema.Int,
});
export type AliceWorkApprovalScope = typeof AliceWorkApprovalScope.Type;

/**
 * Best-effort evidence that an unsandboxed executor reached outside its working
 * directory. Detection scans provider-reported events only; it cannot prove the
 * absence of indirect writes.
 */
export const AliceWorkBoundaryEvidence = Schema.Struct({
  at: IsoDateTime,
  summary: boundedText(ALICE_WORK_MAX_BOUNDARY_SUMMARY_LENGTH),
  writes: Schema.Array(boundedText(ALICE_WORK_MAX_PATH_LENGTH)).check(
    Schema.isMaxLength(ALICE_WORK_MAX_BOUNDARY_ITEMS),
  ),
});
export type AliceWorkBoundaryEvidence = typeof AliceWorkBoundaryEvidence.Type;

export const AliceWorkApproval = Schema.Struct({
  by: Schema.Literals(["alice", "user"]),
  decision: Schema.optionalKey(Schema.Literals(["selfApproved", "asked"])),
  at: IsoDateTime,
  reason: Schema.optionalKey(boundedText(ALICE_WORK_MAX_APPROVAL_REASON_LENGTH)),
  parameterHash: sha256,
  scope: AliceWorkApprovalScope,
  pendingReasons: Schema.optionalKey(
    Schema.Array(AliceWorkPendingReason).check(Schema.isMaxLength(ALICE_WORK_MAX_PENDING_REASONS)),
  ),
  matchedAskRule: Schema.optionalKey(AliceDelegationAskRule),
  boundary: Schema.optionalKey(AliceWorkBoundaryEvidence),
  /** The user accepted a result recorded under `boundary` anyway. */
  boundaryReviewed: Schema.optionalKey(Schema.Boolean),
  directory: Schema.optionalKey(Schema.NonEmptyString),
  /** Values narrowed to the scope cap on a self-approval, as [asked, applied]. */
  clamped: Schema.optionalKey(
    Schema.Struct({
      budget: Schema.optionalKey(Schema.Tuple([Schema.Int, Schema.Int])),
      expiresInMinutes: Schema.optionalKey(Schema.Tuple([Schema.Int, Schema.Int])),
    }),
  ),
  /** Executor chosen at start when an askBefore rule sent the Work back to proposed. */
  selectedInstanceId: Schema.optionalKey(ProviderInstanceId),
  selectedModel: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  startedAt: Schema.optionalKey(IsoDateTime),
});
export type AliceWorkApproval = typeof AliceWorkApproval.Type;

export const AliceWork = Schema.Struct({
  id: AliceWorkId,
  conversationId: AliceConversationId,
  matterId: Schema.optionalKey(AliceMatterId),
  environmentId: EnvironmentId,
  principalId: AlicePrincipalId,
  ownerScope: AliceScopeId,
  ...proposalFields,
  inputs: AliceWorkParameters.fields.inputs,
  executor,
  resource,
  expiresAt: IsoDateTime,
  status: Schema.Literals(["proposed", "approved", "revoked", "expired", "completed"]),
  revision: AliceRevision,
  approval: Schema.optionalKey(AliceWorkApproval),
  delegation: Schema.optionalKey(AliceWorkDelegation),
});
export type AliceWork = typeof AliceWork.Type;

export const AliceWorkGrant = Schema.Struct({
  environmentId: EnvironmentId,
  principalId: AlicePrincipalId,
  workId: AliceWorkId,
  category: AliceWorkCategory,
  resource,
  budget,
  expiresAt: IsoDateTime,
  approvedParameterHash: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  revision: AliceRevision,
});
export type AliceWorkGrant = typeof AliceWorkGrant.Type;

export const AliceListWorkInput = Schema.Struct({ conversationId: AliceConversationId });
export type AliceListWorkInput = typeof AliceListWorkInput.Type;
export const AliceListWorkResult = Schema.Struct({ works: Schema.Array(AliceWork) });

export const AliceDecideWorkInput = Schema.Struct({
  ...AliceListWorkInput.fields,
  workId: AliceWorkId,
  expectedRevision: AliceRevision,
  commandId: AliceCommandId,
});
export type AliceDecideWorkInput = typeof AliceDecideWorkInput.Type;

export const AliceStartWorkInput = Schema.Struct({
  ...AliceDecideWorkInput.fields,
  instanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  repairNote: Schema.optionalKey(boundedText(ALICE_WORK_MAX_REPAIR_NOTE_LENGTH)),
});
export type AliceStartWorkInput = typeof AliceStartWorkInput.Type;

export const AliceWorkAttemptInput = Schema.Struct({
  ...AliceDecideWorkInput.fields,
  attempt: AliceWorkDelegation.fields.attempt,
});
export type AliceWorkAttemptInput = typeof AliceWorkAttemptInput.Type;
export const AliceCancelWorkInput = AliceWorkAttemptInput;
export type AliceCancelWorkInput = AliceWorkAttemptInput;

export const AliceWorkResultTarget = Schema.Struct({
  workId: AliceWorkId,
  expectedRevision: AliceRevision,
  attempt: AliceWorkDelegation.fields.attempt,
});
export type AliceWorkResultTarget = typeof AliceWorkResultTarget.Type;
export const AliceReadWorkFile = Schema.Struct({ ...AliceWorkResultTarget.fields, path });
export type AliceReadWorkFile = typeof AliceReadWorkFile.Type;
export interface AliceReadWorkFileResult {
  readonly path: string;
  readonly sha256: string;
  readonly text: string;
  readonly truncated: boolean;
}
export const AliceRecordWorkJudgement = Schema.Struct({
  ...AliceReadWorkFile.fields,
  criterion: rowCount.check(Schema.isLessThan(ALICE_WORK_MAX_CRITERIA)),
  outcome: Schema.Literals(["pass", "fail"]),
  sha256,
  quote: boundedText(ALICE_WORK_MAX_EVIDENCE_LENGTH),
});
export type AliceRecordWorkJudgement = typeof AliceRecordWorkJudgement.Type;

export const AliceDecideWorkResult = Schema.Struct({ work: AliceWork, receipt: AliceReceipt });
export type AliceDecideWorkResult = typeof AliceDecideWorkResult.Type;

export class AliceWorkError extends Schema.TaggedError<AliceWorkError>()("AliceWorkError", {
  reason: Schema.Literals([
    "notFound",
    "notApproved",
    "expired",
    "denied",
    "revisionConflict",
    "invalidScope",
    "parametersChanged",
    "budgetExhausted",
    "invalidInputs",
    "proposalLimit",
    "sandboxUnavailable",
    "providerUnavailable",
    "outOfScope",
    "executorMismatch",
    "alreadyRunning",
    "notRunning",
    "invalidResultState",
    "invalidEvidence",
    ...criterionReason.literals,
    "failed",
  ]),
}) {
  override get message() {
    switch (this.reason) {
      case "outOfScope":
        return "The configured delegation scope no longer permits this Work.";
      case "executorMismatch":
        return "This Work's approval is bound to a different executor.";
      default:
        return this.reason;
    }
  }
}

export const AliceWorkRpcError = Schema.Union([
  ...AliceReadError.members,
  AliceCommandConflictError,
  AliceWorkError,
]);
export type AliceWorkRpcError = typeof AliceWorkRpcError.Type;
