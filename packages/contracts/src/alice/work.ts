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

export const ALICE_WORK_MAX_BUDGET = 8;
export const ALICE_WORK_MAX_MINUTES = 60;
export const ALICE_WORK_MAX_INPUTS = 4;
export const ALICE_WORK_MAX_GOAL_LENGTH = 2_000;

export const AliceWorkId = Schema.String.check(Schema.isPattern(/^[a-f0-9]{32}$/u)).pipe(
  Schema.brand("AliceWorkId"),
);
export type AliceWorkId = typeof AliceWorkId.Type;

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
const proposalFields = { title: AliceConversationTitle, goal, categories, budget };

export const AliceWorkProposal = Schema.Struct({
  ...proposalFields,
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

const executor = Schema.Struct({ kind: Schema.Literal("t3Provider") });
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
  "executed",
]);
export const AliceWorkEvent = Schema.Struct({
  type: workStatus,
  at: IsoDateTime,
  text: Schema.optionalKey(Schema.String),
  requestId: Schema.optionalKey(RuntimeRequestId),
});
export type AliceWorkEvent = typeof AliceWorkEvent.Type;

export const AliceWorkResult = Schema.Struct({
  status: Schema.Literal("awaitingVerification"),
  files: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      sizeBytes: Schema.Int,
      sha256: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
    }),
  ).check(Schema.isMaxLength(64)),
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
  result: Schema.optionalKey(
    Schema.Struct({
      ...AliceWorkResult.fields,
      experience: AliceExperienceRef,
    }),
  ),
});
export type AliceWorkDelegation = typeof AliceWorkDelegation.Type;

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
});
export type AliceStartWorkInput = typeof AliceStartWorkInput.Type;

export const AliceCancelWorkInput = Schema.Struct({
  ...AliceDecideWorkInput.fields,
  attempt: AliceWorkDelegation.fields.attempt,
});
export type AliceCancelWorkInput = typeof AliceCancelWorkInput.Type;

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
    "unsupportedProvider",
    "unsupportedClaude",
    "alreadyRunning",
    "notRunning",
    "failed",
  ]),
}) {
  override get message() {
    switch (this.reason) {
      case "unsupportedClaude":
        return "Claude does not provide the workspace confinement required for Alice Work.";
      case "unsupportedProvider":
        return "Alice Work currently supports Codex only.";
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
