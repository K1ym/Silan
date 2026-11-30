import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  ThreadId,
  TrimmedNonEmptyString,
} from "../baseSchemas.ts";
import {
  SilanBotId,
  SilanConversationId,
  SilanMemoryId,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  SilanSpaceId,
  SilanWorkObjectId,
  isWellFormedUnicode,
} from "./domain.ts";
import {
  SilanInferenceCategory,
  SilanWorkingRuleKey,
  SilanWorkingRuleValue,
  isWorkingRuleValue,
} from "./inference.ts";

export { SilanMemoryId };

const wellFormedUnicode = Schema.makeFilter<string>(
  (value) => isWellFormedUnicode(value) || "Expected well-formed Unicode",
);

const SilanMemoryRefId = TrimmedNonEmptyString.check(wellFormedUnicode, Schema.isMaxLength(128));

export const SILAN_MEMORY_SUMMARY_MAX_LENGTH = 80;
export const SILAN_MEMORY_BODY_MAX_LENGTH = 2_000;
export const SILAN_MEMORY_EVIDENCE_QUOTE_MAX_LENGTH = 1_000;
export const SILAN_MEMORY_PINNED_LIMIT = 8;

const SILAN_MEMORY_TAGS_MAX = 6;
const SILAN_MEMORY_TAG_MAX_LENGTH = 48;

export const SilanMemoryScopeKind = Schema.Literals([
  "global",
  "space",
  "conversation",
  "bot",
  "botInSpace",
]);
export type SilanMemoryScopeKind = typeof SilanMemoryScopeKind.Type;

export const SilanMemoryScope = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("global"),
  }),
  Schema.Struct({
    kind: Schema.Literal("space"),
    spaceId: SilanSpaceId,
  }),
  Schema.Struct({
    kind: Schema.Literal("conversation"),
    conversationId: SilanConversationId,
    spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
  }),
  Schema.Struct({
    kind: Schema.Literal("bot"),
    botId: SilanBotId,
  }),
  Schema.Struct({
    kind: Schema.Literal("botInSpace"),
    botId: SilanBotId,
    spaceId: SilanSpaceId,
  }),
]);
export type SilanMemoryScope = typeof SilanMemoryScope.Type;

export const SilanMemoryEntryKind = Schema.Literals([
  "fact",
  "preference",
  "workingRule",
  "commemorative",
  "witness",
  "skill",
]);
export type SilanMemoryEntryKind = typeof SilanMemoryEntryKind.Type;

export const SilanMemoryEntryOrigin = Schema.Literals([
  "userStated",
  "silanInferred",
  "thirdPartyClaim",
  "botObserved",
  "consolidated",
]);
export type SilanMemoryEntryOrigin = typeof SilanMemoryEntryOrigin.Type;

export const SilanMemorySensitivity = Schema.Literals(["standard", "sensitive", "commemorative"]);
export type SilanMemorySensitivity = typeof SilanMemorySensitivity.Type;

export const SilanMemoryStatus = Schema.Literals([
  "candidate",
  "active",
  "paused",
  "superseded",
  "retracted",
]);
export type SilanMemoryStatus = typeof SilanMemoryStatus.Type;

export const SilanMemoryContextUse = Schema.Literals(["onRequest", "privateDefault"]);
export type SilanMemoryContextUse = typeof SilanMemoryContextUse.Type;

export const SilanMemoryAuthorKind = Schema.Literals(["user", "silan", "bot", "system"]);
export type SilanMemoryAuthorKind = typeof SilanMemoryAuthorKind.Type;

export const SilanMemoryAuthor = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("user"),
    principalId: SilanPrincipalId,
  }),
  Schema.Struct({
    kind: Schema.Literal("silan"),
  }),
  Schema.Struct({
    kind: Schema.Literal("bot"),
    botId: SilanBotId,
    sourceThreadId: Schema.optionalKey(Schema.NullOr(ThreadId)),
  }),
  Schema.Struct({
    kind: Schema.Literal("system"),
  }),
]);
export type SilanMemoryAuthor = typeof SilanMemoryAuthor.Type;

export const SilanMemorySourceKind = Schema.Literals([
  "userMessage",
  "workResult",
  "workVerification",
  "note",
]);
export type SilanMemorySourceKind = typeof SilanMemorySourceKind.Type;

export const SilanMemorySource = Schema.Struct({
  kind: SilanMemorySourceKind,
  id: SilanMemoryRefId,
  revision: SilanRevision,
});
export type SilanMemorySource = typeof SilanMemorySource.Type;

export const SilanMemoryEntryReferenceKind = Schema.Literals(["space", "matter", "object", "note"]);
export type SilanMemoryEntryReferenceKind = typeof SilanMemoryEntryReferenceKind.Type;

export const SilanMemoryEntryReference = Schema.Struct({
  kind: SilanMemoryEntryReferenceKind,
  id: SilanMemoryRefId,
  revision: SilanRevision,
});
export type SilanMemoryEntryReference = typeof SilanMemoryEntryReference.Type;

export const SilanMemorySummary = TrimmedNonEmptyString.check(
  wellFormedUnicode,
  Schema.isMaxLength(SILAN_MEMORY_SUMMARY_MAX_LENGTH),
);
export type SilanMemorySummary = typeof SilanMemorySummary.Type;

export const SilanMemoryBody = TrimmedNonEmptyString.check(
  wellFormedUnicode,
  Schema.isMaxLength(SILAN_MEMORY_BODY_MAX_LENGTH),
);
export type SilanMemoryBody = typeof SilanMemoryBody.Type;

export const SilanMemoryTag = TrimmedNonEmptyString.check(
  wellFormedUnicode,
  Schema.isMaxLength(SILAN_MEMORY_TAG_MAX_LENGTH),
);
export type SilanMemoryTag = typeof SilanMemoryTag.Type;

export const SilanMemoryTags = Schema.Array(SilanMemoryTag).check(
  Schema.isMaxLength(SILAN_MEMORY_TAGS_MAX),
);
export type SilanMemoryTags = typeof SilanMemoryTags.Type;

export const SilanMemoryEvidenceQuote = TrimmedNonEmptyString.check(
  wellFormedUnicode,
  Schema.isMaxLength(SILAN_MEMORY_EVIDENCE_QUOTE_MAX_LENGTH),
);
export type SilanMemoryEvidenceQuote = typeof SilanMemoryEvidenceQuote.Type;

export const SilanMemoryEntry = Schema.Struct({
  id: SilanMemoryId,
  lineageId: SilanMemoryId,
  environmentId: EnvironmentId,
  ownerScope: SilanScopeId,
  revision: SilanRevision,
  scope: SilanMemoryScope,
  conversationId: Schema.NullOr(SilanConversationId),
  kind: SilanMemoryEntryKind,
  origin: SilanMemoryEntryOrigin,
  author: SilanMemoryAuthor,
  status: SilanMemoryStatus,
  sensitivity: SilanMemorySensitivity,
  confirmed: Schema.Boolean,
  pinned: Schema.Boolean,
  summary: SilanMemorySummary,
  body: SilanMemoryBody,
  tags: Schema.optionalKey(SilanMemoryTags),
  ruleKey: Schema.optionalKey(SilanWorkingRuleKey),
  ruleValue: Schema.optionalKey(SilanWorkingRuleValue),
  contextUse: Schema.optionalKey(SilanMemoryContextUse),
  inferenceCategory: Schema.optionalKey(SilanInferenceCategory),
  source: Schema.NullOr(SilanMemorySource),
  supportingSources: Schema.optionalKey(Schema.Array(SilanMemorySource)),
  evidenceQuote: Schema.NullOr(SilanMemoryEvidenceQuote),
  reference: Schema.NullOr(SilanMemoryEntryReference),
  validFrom: IsoDateTime,
  validUntil: Schema.NullOr(IsoDateTime),
  expiresAt: Schema.NullOr(IsoDateTime),
  supersededBy: Schema.NullOr(SilanMemoryId),
  conflictWithId: Schema.NullOr(SilanMemoryId),
  consolidationBatchId: Schema.NullOr(SilanMemoryRefId),
  hitCount: NonNegativeInt,
  lastUsedAt: Schema.NullOr(IsoDateTime),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
}).check(
  Schema.makeFilter((entry) => {
    if (entry.kind === "workingRule") {
      if (entry.ruleKey === undefined || entry.ruleValue === undefined) {
        return "Working rules require both ruleKey and ruleValue";
      }
      if (!isWorkingRuleValue(entry.ruleKey, entry.ruleValue)) {
        return "Working rule value does not match ruleKey";
      }
    }
    return true;
  }),
);
export type SilanMemoryEntry = typeof SilanMemoryEntry.Type;

export const SilanMemorySuppressionScopeKind = Schema.Literals(["global", "space", "conversation"]);
export type SilanMemorySuppressionScopeKind = typeof SilanMemorySuppressionScopeKind.Type;

export const SilanMemorySuppressionMode = Schema.Literals(["ignoreEarlier", "block"]);
export type SilanMemorySuppressionMode = typeof SilanMemorySuppressionMode.Type;

export const SilanMemorySuppression = Schema.Struct({
  environmentId: EnvironmentId,
  ownerScope: SilanScopeId,
  scopeKind: SilanMemorySuppressionScopeKind,
  scopeId: Schema.String.check(wellFormedUnicode, Schema.isMaxLength(128)),
  ruleKey: SilanMemoryRefId,
  mode: SilanMemorySuppressionMode,
  evidenceCutoffSequence: NonNegativeInt,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type SilanMemorySuppression = typeof SilanMemorySuppression.Type;

export const SilanMemoryNoteRole = Schema.Literals(["botSkill", "spaceRules"]);
export type SilanMemoryNoteRole = typeof SilanMemoryNoteRole.Type;

export const SilanMemoryNoteIndexSection = Schema.Struct({
  environmentId: EnvironmentId,
  ownerScope: SilanScopeId,
  objectId: SilanWorkObjectId,
  noteRole: SilanMemoryNoteRole,
  botId: Schema.NullOr(SilanBotId),
  spaceId: Schema.NullOr(SilanSpaceId),
  noteRevision: SilanRevision,
  sectionId: SilanMemoryRefId,
  heading: SilanMemorySummary,
  preview: Schema.String.check(wellFormedUnicode, Schema.isMaxLength(120)),
  blockIds: Schema.Array(SilanMemoryRefId),
  byteLength: NonNegativeInt,
  updatedAt: IsoDateTime,
});
export type SilanMemoryNoteIndexSection = typeof SilanMemoryNoteIndexSection.Type;

export const SilanMemoryCatalogItem = Schema.Union([
  Schema.Struct({
    itemKind: Schema.Literal("memory"),
    memoryId: SilanMemoryId,
    scope: SilanMemoryScope,
    kind: SilanMemoryEntryKind,
    sensitivity: SilanMemorySensitivity,
    summary: SilanMemorySummary,
    updatedAt: IsoDateTime,
  }),
  Schema.Struct({
    itemKind: Schema.Literal("noteSection"),
    objectId: SilanWorkObjectId,
    noteRole: SilanMemoryNoteRole,
    sectionId: SilanMemoryRefId,
    heading: SilanMemorySummary,
    byteLength: NonNegativeInt,
    updatedAt: IsoDateTime,
  }),
]);
export type SilanMemoryCatalogItem = typeof SilanMemoryCatalogItem.Type;

export const SilanMemoryAccessDenialReason = Schema.Literals([
  "inactiveStatus",
  "expired",
  "sensitiveCategoryRestricted",
  "commemorativeRestricted",
  "scopeRestricted",
  "notSpaceMember",
  "crossSpaceRestricted",
  "grantRequired",
  "temporaryBotCrossSpaceRestricted",
]);
export type SilanMemoryAccessDenialReason = typeof SilanMemoryAccessDenialReason.Type;

export function deriveSilanMemorySensitivity(input: {
  readonly kind: SilanMemoryEntryKind;
  readonly origin?: SilanMemoryEntryOrigin | undefined;
  readonly inferenceCategory?: SilanInferenceCategory | null | undefined;
  readonly sensitivity?: SilanMemorySensitivity | undefined;
}): SilanMemorySensitivity {
  if (input.kind === "commemorative" || input.kind === "witness") {
    return "commemorative";
  }
  if (input.sensitivity === "commemorative" || input.sensitivity === "sensitive") {
    return input.sensitivity;
  }
  if (
    (input.inferenceCategory !== undefined && input.inferenceCategory !== null) ||
    input.origin === "thirdPartyClaim"
  ) {
    return "sensitive";
  }
  return "standard";
}

// Truncate along Unicode code points while capping UTF-16 code units so lone surrogates cannot form.
export function summarizeSilanMemoryBody(
  text: string,
  maxLength = SILAN_MEMORY_SUMMARY_MAX_LENGTH,
): string {
  const singleLine = text.replace(/\s+/gu, " ").trim();
  if (singleLine.length <= maxLength) {
    return singleLine;
  }
  if (maxLength <= 1) {
    return "…".slice(0, Math.max(0, maxLength));
  }
  const budget = maxLength - 1;
  let result = "";
  for (const char of singleLine) {
    if (result.length + char.length > budget) {
      break;
    }
    result += char;
  }
  return `${result.trimEnd()}…`;
}
