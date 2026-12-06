import * as Schema from "effect/Schema";

import { PositiveInt } from "../baseSchemas.ts";
import { SilanMemoryId, SilanScopeContextEpoch } from "./domain.ts";
import {
  SilanMemoryConsolidationBatch,
  SilanMemoryConsolidationBatchId,
  SilanMemoryConsolidationDailyUsage,
  SilanMemoryConsolidationMode,
  SilanMemoryConsolidationScope,
  SilanMemoryRestorationId,
  SilanMemoryRestorationRecord,
} from "./memory.ts";
import { SilanCommandConflictError, SilanCommandId, SilanReadError } from "./runProtocol.ts";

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
