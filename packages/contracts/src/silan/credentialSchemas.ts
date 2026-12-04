import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  IsoDateTime,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "../baseSchemas.ts";
import { SecretProviderId, SecretReferencePath } from "../secretReference.ts";
import { SilanWorkId } from "./delegation.ts";
import {
  SilanBotId,
  SilanConversationId,
  SilanPrincipalId,
  SilanRunId,
  SilanScopeId,
  SilanSpaceId,
  isWellFormedUnicode,
} from "./domain.ts";

const wellFormed = Schema.makeFilter<string>(
  (value) => isWellFormedUnicode(value) || "Expected well-formed Unicode",
);

const boundedTrimmed = (max: number) =>
  TrimmedNonEmptyString.check(wellFormed, Schema.isMaxLength(max));

export const SILAN_MAX_CREDENTIAL_BINDINGS = 8;

export const SilanCredentialId = TrimmedNonEmptyString.check(
  wellFormed,
  Schema.isPattern(/^[A-Za-z0-9_-]{1,128}$/u),
).pipe(Schema.brand("SilanCredentialId"));
export type SilanCredentialId = typeof SilanCredentialId.Type;

export const SilanCredentialRequestId = TrimmedNonEmptyString.check(
  wellFormed,
  Schema.isPattern(/^[A-Za-z0-9_-]{1,128}$/u),
).pipe(Schema.brand("SilanCredentialRequestId"));
export type SilanCredentialRequestId = typeof SilanCredentialRequestId.Type;

export const SilanCredentialSlug = TrimmedNonEmptyString.check(
  wellFormed,
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-z0-9](?:[a-z0-9_-]{0,62}[a-z0-9])?$/u),
);
export type SilanCredentialSlug = typeof SilanCredentialSlug.Type;

export const SilanCredentialEnvVarName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/u),
);
export type SilanCredentialEnvVarName = typeof SilanCredentialEnvVarName.Type;

export const SilanCredentialServiceKind = Schema.Literals([
  "github",
  "cloudflare",
  "aws",
  "openai",
  "anthropic",
  "npm",
  "generic",
]);
export type SilanCredentialServiceKind = typeof SilanCredentialServiceKind.Type;

export const SilanCredentialStorageKind = Schema.Literals(["local", "external_ref"]);
export type SilanCredentialStorageKind = typeof SilanCredentialStorageKind.Type;

export const SilanCredentialTarget = Schema.Literals(["silanMcp", "work", "bot"]);
export type SilanCredentialTarget = typeof SilanCredentialTarget.Type;

export const SilanCredentialUsagePolicy = Schema.Literals(["askBeforeUse", "autoInScope"]);
export type SilanCredentialUsagePolicy = typeof SilanCredentialUsagePolicy.Type;

export const SilanCredentialAuditAction = Schema.Literals([
  "created",
  "used",
  "rotated",
  "revoked",
  "scope_changed",
]);
export type SilanCredentialAuditAction = typeof SilanCredentialAuditAction.Type;

export const SilanCredentialActorKind = Schema.Literals(["user", "silanMcp", "work", "bot"]);
export type SilanCredentialActorKind = typeof SilanCredentialActorKind.Type;

export const SilanCredentialBinding = Schema.Struct({
  credentialId: SilanCredentialId,
  envVar: SilanCredentialEnvVarName,
});
export type SilanCredentialBinding = typeof SilanCredentialBinding.Type;

export const SilanCredentialBindings = Schema.Array(SilanCredentialBinding).check(
  Schema.isMaxLength(SILAN_MAX_CREDENTIAL_BINDINGS),
  Schema.makeFilter(
    (bindings) => new Set(bindings.map((binding) => binding.envVar)).size === bindings.length,
  ),
);
export type SilanCredentialBindings = typeof SilanCredentialBindings.Type;

export const SilanCredentialApprovalDisclosure = Schema.Struct({
  credentialId: SilanCredentialId,
  credentialName: boundedTrimmed(120),
  envVar: SilanCredentialEnvVarName,
  targetKind: Schema.Literals(["work", "bot"]),
  targetId: boundedTrimmed(128),
  targetLabel: boundedTrimmed(256),
});
export type SilanCredentialApprovalDisclosure = typeof SilanCredentialApprovalDisclosure.Type;

export const SilanCredentialLaunchApproval = Schema.Struct({
  approvedBy: Schema.Literal("user"),
  approvedHash: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
});
export type SilanCredentialLaunchApproval = typeof SilanCredentialLaunchApproval.Type;

export const SilanCredentialRequestStatus = Schema.Literals([
  "pending",
  "saved",
  "cancelled",
  "expired",
]);
export type SilanCredentialRequestStatus = typeof SilanCredentialRequestStatus.Type;

export const SilanCredentialRequestScope = Schema.Literals(["space", "global"]);
export type SilanCredentialRequestScope = typeof SilanCredentialRequestScope.Type;

export const SilanCredentialRequestSaveMode = Schema.Literals(["vault", "oneTime"]);
export type SilanCredentialRequestSaveMode = typeof SilanCredentialRequestSaveMode.Type;

export const SilanCredentialRequestOrigin = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("silan"),
  }),
  Schema.Struct({
    kind: Schema.Literal("botThread"),
    threadId: ThreadId,
    turnItemId: TurnItemId,
    botId: Schema.optionalKey(SilanBotId),
    workId: Schema.optionalKey(SilanWorkId),
  }),
]);
export type SilanCredentialRequestOrigin = typeof SilanCredentialRequestOrigin.Type;

export const SilanCredentialRequestRecord = Schema.Struct({
  id: SilanCredentialRequestId,
  environmentId: EnvironmentId,
  ownerScope: SilanScopeId,
  conversationId: Schema.NullOr(SilanConversationId),
  runId: Schema.NullOr(SilanRunId),
  spaceId: Schema.NullOr(SilanSpaceId),
  status: SilanCredentialRequestStatus,
  label: boundedTrimmed(240),
  reason: Schema.String.check(wellFormed, Schema.isMaxLength(1_000)),
  serviceKind: Schema.NullOr(SilanCredentialServiceKind),
  suggestedName: Schema.NullOr(boundedTrimmed(120)),
  suggestedEnvVar: Schema.NullOr(SilanCredentialEnvVarName),
  suggestedScope: SilanCredentialRequestScope,
  saveMode: SilanCredentialRequestSaveMode,
  url: Schema.NullOr(Schema.String.check(wellFormed, Schema.isMaxLength(2_048))),
  credentialId: Schema.NullOr(SilanCredentialId),
  autoContinue: Schema.Boolean,
  origin: Schema.optionalKey(SilanCredentialRequestOrigin),
  expiresAt: Schema.NullOr(IsoDateTime),
  createdAt: IsoDateTime,
  resolvedAt: Schema.NullOr(IsoDateTime),
});
export type SilanCredentialRequestRecord = typeof SilanCredentialRequestRecord.Type;

export const SilanCredentialPlaintextValue = Schema.String.check(
  wellFormed,
  Schema.isMinLength(1),
  Schema.isMaxLength(16_384),
  Schema.makeFilter((value) => !value.includes("\0") || "Secret value must not contain NUL bytes"),
);

export const SilanCredentialSource = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("local"),
    value: SilanCredentialPlaintextValue,
  }),
  Schema.Struct({
    kind: Schema.Literal("external_ref"),
    externalProviderId: SecretProviderId,
    externalReference: SecretReferencePath,
  }),
]);
export type SilanCredentialSource = typeof SilanCredentialSource.Type;

export const SilanCredentialLastUsedBy = Schema.Struct({
  kind: SilanCredentialActorKind,
  label: Schema.NullOr(Schema.String.check(wellFormed, Schema.isMaxLength(240))),
});
export type SilanCredentialLastUsedBy = typeof SilanCredentialLastUsedBy.Type;

export const SilanCredentialSummary = Schema.Struct({
  id: SilanCredentialId,
  environmentId: EnvironmentId,
  ownerScope: SilanScopeId,
  principalId: SilanPrincipalId,
  spaceId: Schema.NullOr(SilanSpaceId),
  name: boundedTrimmed(120),
  slug: SilanCredentialSlug,
  serviceKind: SilanCredentialServiceKind,
  envVarName: Schema.NullOr(SilanCredentialEnvVarName),
  storageKind: SilanCredentialStorageKind,
  externalProviderId: Schema.NullOr(SecretProviderId),
  externalReference: Schema.NullOr(SecretReferencePath),
  previewHint: Schema.String.check(Schema.isMaxLength(64)),
  allowedTargets: Schema.Array(SilanCredentialTarget),
  usagePolicy: SilanCredentialUsagePolicy,
  lastUsedAt: Schema.NullOr(IsoDateTime),
  lastUsedBy: Schema.optionalKey(Schema.NullOr(SilanCredentialLastUsedBy)),
  rotatedAt: Schema.NullOr(IsoDateTime),
  revokedAt: Schema.NullOr(IsoDateTime),
  expiresAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type SilanCredentialSummary = typeof SilanCredentialSummary.Type;

export const SilanCredentialAuditEntry = Schema.Struct({
  id: TrimmedNonEmptyString,
  credentialId: SilanCredentialId,
  action: SilanCredentialAuditAction,
  actorKind: SilanCredentialActorKind,
  actorRef: Schema.NullOr(Schema.String),
  at: IsoDateTime,
});
export type SilanCredentialAuditEntry = typeof SilanCredentialAuditEntry.Type;
