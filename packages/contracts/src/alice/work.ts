import * as Schema from "effect/Schema";

import { EnvironmentId, IsoDateTime, TrimmedNonEmptyString } from "../baseSchemas.ts";
import {
  AliceConversationId,
  AliceConversationTitle,
  AliceMatterId,
  AlicePinnedNoteReference,
  AlicePrincipalId,
  AliceRevision,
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
    "failed",
  ]),
}) {}

export const AliceWorkRpcError = Schema.Union([
  ...AliceReadError.members,
  AliceCommandConflictError,
  AliceWorkError,
]);
export type AliceWorkRpcError = typeof AliceWorkRpcError.Type;
