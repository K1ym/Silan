import { AliceInferenceCategory, AliceWorkingRuleKey, AliceWorkingRuleValue } from "./inference.ts";
import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  TrimmedNonEmptyString,
} from "../baseSchemas.ts";

const LONE_SURROGATE_PATTERN = /[\uD800-\uDFFF]/u;

export function isWellFormedUnicode(value: string): boolean {
  return !LONE_SURROGATE_PATTERN.test(value);
}

const wellFormedUnicode = Schema.makeFilter<string>(
  (value) => isWellFormedUnicode(value) || "Expected well-formed Unicode",
);

const AliceId = TrimmedNonEmptyString.check(wellFormedUnicode, Schema.isMaxLength(128));

export const AlicePrincipalId = AliceId.pipe(Schema.brand("AlicePrincipalId"));
export type AlicePrincipalId = typeof AlicePrincipalId.Type;
export const AliceScopeId = AliceId.pipe(Schema.brand("AliceScopeId"));
export type AliceScopeId = typeof AliceScopeId.Type;
export const AliceConversationId = AliceId.pipe(Schema.brand("AliceConversationId"));
export type AliceConversationId = typeof AliceConversationId.Type;
export const AliceWorkObjectId = Schema.String.check(
  Schema.isPattern(/^(?!(?:__proto__|prototype|constructor)$)[A-Za-z0-9_-]{1,80}$/u),
).pipe(Schema.brand("AliceWorkObjectId"));
export type AliceWorkObjectId = typeof AliceWorkObjectId.Type;
export const AliceMessageId = AliceId.pipe(Schema.brand("AliceMessageId"));
export type AliceMessageId = typeof AliceMessageId.Type;
export const AliceRunId = AliceId.pipe(Schema.brand("AliceRunId"));
export type AliceRunId = typeof AliceRunId.Type;
export const AliceRevision = PositiveInt.pipe(Schema.brand("AliceRevision"));
export type AliceRevision = typeof AliceRevision.Type;
export const AliceNoteLifecycle = Schema.Literals(["active", "archived", "trashed"]);
export const AliceNoteChange = Schema.Struct({
  objectId: AliceWorkObjectId,
  revision: AliceRevision,
  lifecycle: Schema.NullOr(AliceNoteLifecycle),
});
export type AliceNoteChange = typeof AliceNoteChange.Type;
export const AliceScopeContextEpoch = NonNegativeInt.pipe(Schema.brand("AliceScopeContextEpoch"));
export type AliceScopeContextEpoch = typeof AliceScopeContextEpoch.Type;

export const AliceLifecycle = Schema.Literals(["active", "archived"]);

const AliceProvenance = Schema.Struct({
  sourceKind: AliceId,
  sourceId: AliceId,
  sourceRevision: AliceRevision,
});

const aliceRecordFields = {
  environmentId: EnvironmentId,
  ownerScope: AliceScopeId,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  revision: AliceRevision,
  lifecycle: AliceLifecycle,
  provenance: Schema.optionalKey(AliceProvenance),
};

export const AliceConversationTitle = TrimmedNonEmptyString.check(
  wellFormedUnicode,
  Schema.isMaxLength(256),
);

export const AliceConversation = Schema.Struct({
  ...aliceRecordFields,
  id: AliceConversationId,
  createdByPrincipalId: AlicePrincipalId,
  title: Schema.NullOr(AliceConversationTitle),
  messageCount: NonNegativeInt,
  lastMessageAt: Schema.NullOr(IsoDateTime),
});
export type AliceConversation = typeof AliceConversation.Type;

export const AliceMessageContent = Schema.String.check(
  wellFormedUnicode,
  Schema.isPattern(/\S/u),
  Schema.isMaxLength(32_000),
);

export const AliceNoteBlockId = Schema.String.check(
  Schema.isPattern(/^(?!(?:__proto__|prototype|constructor)$)[A-Za-z0-9_-]{1,96}$/u),
);
export const AliceObjectRef = Schema.Struct({
  kind: Schema.Literal("note"),
  objectId: AliceWorkObjectId,
  blockIds: Schema.optionalKey(
    Schema.NonEmptyArray(AliceNoteBlockId).check(
      Schema.isMaxLength(32),
      Schema.makeFilter((ids) => new Set(ids).size === ids.length),
    ),
  ),
});
export type AliceObjectRef = typeof AliceObjectRef.Type;

export const AlicePinnedNoteReference = Schema.Struct({
  ...AliceObjectRef.fields,
  revision: AliceRevision,
});
export type AlicePinnedNoteReference = typeof AlicePinnedNoteReference.Type;

export const AliceMessageInputMetadata = Schema.Struct({
  clientMessageId: Schema.optionalKey(AliceId),
  surface: Schema.optionalKey(Schema.Literals(["web", "desktop", "mobile"])),
});

export const AliceMessageClientMetadata = Schema.Struct({
  ...AliceMessageInputMetadata.fields,
  noteReference: Schema.optionalKey(AlicePinnedNoteReference),
});

export const AliceConversationMessage = Schema.Struct({
  ...aliceRecordFields,
  id: AliceMessageId,
  conversationId: AliceConversationId,
  authorPrincipalId: AlicePrincipalId,
  kind: Schema.Literal("user"),
  ordinal: PositiveInt,
  content: AliceMessageContent,
  clientMetadata: Schema.optionalKey(AliceMessageClientMetadata),
  steering: Schema.optionalKey(Schema.Literal(true)),
});
export type AliceConversationMessage = typeof AliceConversationMessage.Type;

export const AliceExperienceId = AliceId.pipe(Schema.brand("AliceExperienceId"));
export type AliceExperienceId = typeof AliceExperienceId.Type;
export {
  aliceInferenceCategories,
  aliceWorkingRuleKeys,
  aliceWorkingRuleValues,
  isWorkingRuleValue,
  workingRuleParts,
  type AliceWorkingDefault,
} from "./inference.ts";
export type {
  AliceWorkingRuleKey,
  AliceWorkingRuleValue,
  AliceInferenceCategory,
} from "./inference.ts";

export const AliceUnderstandingId = AliceId.pipe(Schema.brand("AliceUnderstandingId"));
export type AliceUnderstandingId = typeof AliceUnderstandingId.Type;

export const AliceUnderstandingScope = Schema.Literals(["conversation", "owner"]);
export type AliceUnderstandingScope = typeof AliceUnderstandingScope.Type;
export const AliceUnderstandingOrigin = Schema.Literals([
  "userStated",
  "aliceInferred",
  "thirdPartyClaim",
]);
export const AliceUnderstandingText = TrimmedNonEmptyString.check(
  wellFormedUnicode,
  Schema.isMaxLength(400),
);

export const AliceExperienceRef = Schema.Struct({
  experienceId: AliceExperienceId,
  experienceRevision: AliceRevision,
});
export type AliceExperienceRef = typeof AliceExperienceRef.Type;

export const AliceExperience = Schema.Struct({
  ...aliceRecordFields,
  id: AliceExperienceId,
  kind: Schema.Literal("userMessage"),
  conversationId: AliceConversationId,
  messageId: AliceMessageId,
  messageRevision: AliceRevision,
  authorPrincipalId: AlicePrincipalId,
  occurredAt: IsoDateTime,
  excerpt: Schema.String,
});
export type AliceExperience = typeof AliceExperience.Type;

export const AliceMatterId = AliceId.pipe(Schema.brand("AliceMatterId"));
export type AliceMatterId = typeof AliceMatterId.Type;

export const AliceUnderstanding = Schema.Struct({
  id: AliceUnderstandingId,
  environmentId: EnvironmentId,
  ownerScope: AliceScopeId,
  conversationId: AliceConversationId,
  authorPrincipalId: AlicePrincipalId,
  revision: AliceRevision,
  text: AliceUnderstandingText,
  scope: AliceUnderstandingScope,
  origin: AliceUnderstandingOrigin,
  status: Schema.Literals(["active", "candidate", "superseded", "retracted", "paused"]),
  confirmed: Schema.Boolean,
  ruleKey: Schema.optionalKey(AliceWorkingRuleKey),
  ruleValue: Schema.optionalKey(AliceWorkingRuleValue),
  inferenceCategory: Schema.optionalKey(AliceInferenceCategory),
  expiresAt: Schema.optionalKey(IsoDateTime),
  supportingSource: Schema.optionalKey(AliceExperienceRef),
  contextUse: Schema.optionalKey(Schema.Literals(["onRequest", "privateDefault"])),
  matterId: Schema.optionalKey(AliceMatterId),
  source: AliceExperienceRef,
  supersededBy: Schema.NullOr(AliceUnderstandingId),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type AliceUnderstanding = typeof AliceUnderstanding.Type;

export const AliceMemoryId = AliceId.pipe(Schema.brand("AliceMemoryId"));
export type AliceMemoryId = typeof AliceMemoryId.Type;

export const AliceMemoryKind = Schema.Literals(["practical", "commemorative", "witness"]);
export type AliceMemoryKind = typeof AliceMemoryKind.Type;
export const AliceMemoryOrigin = Schema.Literals(["userStated", "aliceInferred"]);
export const AliceMemoryText = TrimmedNonEmptyString.check(
  wellFormedUnicode,
  Schema.isMaxLength(400),
);

export const AliceMemoryReference = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("matter"), id: AliceMatterId, revision: AliceRevision }),
  Schema.Struct({ kind: Schema.Literal("object"), id: AliceId, revision: AliceRevision }),
]);
export type AliceMemoryReference = typeof AliceMemoryReference.Type;

export const AliceMemory = Schema.Struct({
  id: AliceMemoryId,
  environmentId: EnvironmentId,
  ownerScope: AliceScopeId,
  conversationId: AliceConversationId,
  authorPrincipalId: AlicePrincipalId,
  revision: AliceRevision,
  text: AliceMemoryText,
  kind: AliceMemoryKind,
  origin: AliceMemoryOrigin,
  status: Schema.Literals(["active", "candidate", "paused", "superseded"]),
  source: AliceExperienceRef,
  reference: Schema.NullOr(AliceMemoryReference),
  supersededBy: Schema.NullOr(AliceMemoryId),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type AliceMemory = typeof AliceMemory.Type;

export const AliceMatterFields = {
  title: AliceConversationTitle,
  summary: AliceMemoryText,
  openQuestion: Schema.NullOr(AliceMemoryText),
};
export const AliceMatter = Schema.Struct({
  id: AliceMatterId,
  environmentId: EnvironmentId,
  ownerScope: AliceScopeId,
  authorPrincipalId: AlicePrincipalId,
  conversationId: Schema.NullOr(AliceConversationId),
  revision: AliceRevision,
  ...AliceMatterFields,
  origin: AliceMemoryOrigin,
  status: Schema.Literals(["candidate", "active", "paused", "completed", "abandoned"]),
  adopted: Schema.optionalKey(Schema.Boolean),
  source: AliceExperienceRef,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type AliceMatter = typeof AliceMatter.Type;
