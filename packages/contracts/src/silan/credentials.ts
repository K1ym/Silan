import * as Schema from "effect/Schema";

import { EnvironmentId, IsoDateTime, TrimmedNonEmptyString } from "../baseSchemas.ts";
import { SecretProviderId, SecretReferencePath } from "../secretReference.ts";
import {
  SilanPrincipalId,
  SilanScopeId,
  SilanSpaceId,
  isWellFormedUnicode,
} from "./domain.ts";
import { SilanAccessDeniedError } from "./protocol.ts";

const wellFormed = Schema.makeFilter<string>(
  (value) => isWellFormedUnicode(value) || "Expected well-formed Unicode",
);

const boundedTrimmed = (max: number) =>
  TrimmedNonEmptyString.check(wellFormed, Schema.isMaxLength(max));

export const SilanCredentialId = TrimmedNonEmptyString.check(
  wellFormed,
  Schema.isPattern(/^[A-Za-z0-9_-]{1,128}$/u),
).pipe(Schema.brand("SilanCredentialId"));
export type SilanCredentialId = typeof SilanCredentialId.Type;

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

const SilanCredentialPlaintextValue = Schema.String.check(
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
  rotatedAt: Schema.NullOr(IsoDateTime),
  revokedAt: Schema.NullOr(IsoDateTime),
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

export const SilanListCredentialsInput = Schema.Struct({
  spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
  scopeMode: Schema.optionalKey(Schema.Literals(["all", "global", "space", "eligible"])),
  serviceKind: Schema.optionalKey(SilanCredentialServiceKind),
  includeRevoked: Schema.optionalKey(Schema.Boolean),
});
export type SilanListCredentialsInput = typeof SilanListCredentialsInput.Type;

export const SilanListCredentialsResult = Schema.Struct({
  credentials: Schema.Array(SilanCredentialSummary),
});
export type SilanListCredentialsResult = typeof SilanListCredentialsResult.Type;

export const SilanCreateCredentialInput = Schema.Struct({
  name: boundedTrimmed(120),
  slug: Schema.optionalKey(SilanCredentialSlug),
  spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
  serviceKind: Schema.optionalKey(SilanCredentialServiceKind),
  envVarName: Schema.optionalKey(Schema.NullOr(SilanCredentialEnvVarName)),
  source: SilanCredentialSource,
  allowedTargets: Schema.optionalKey(
    Schema.Array(SilanCredentialTarget).check(Schema.isMinLength(1), Schema.isMaxLength(3)),
  ),
  usagePolicy: Schema.optionalKey(SilanCredentialUsagePolicy),
});
export type SilanCreateCredentialInput = typeof SilanCreateCredentialInput.Type;

export const SilanCreateCredentialResult = Schema.Struct({
  credential: SilanCredentialSummary,
});
export type SilanCreateCredentialResult = typeof SilanCreateCredentialResult.Type;

export const SilanRotateCredentialInput = Schema.Struct({
  credentialId: SilanCredentialId,
  source: SilanCredentialSource,
});
export type SilanRotateCredentialInput = typeof SilanRotateCredentialInput.Type;

export const SilanRotateCredentialResult = Schema.Struct({
  credential: SilanCredentialSummary,
});
export type SilanRotateCredentialResult = typeof SilanRotateCredentialResult.Type;

export const SilanUpdateCredentialScopeInput = Schema.Struct({
  credentialId: SilanCredentialId,
  spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
  usagePolicy: Schema.optionalKey(SilanCredentialUsagePolicy),
  allowedTargets: Schema.optionalKey(
    Schema.Array(SilanCredentialTarget).check(Schema.isMinLength(1), Schema.isMaxLength(3)),
  ),
  name: Schema.optionalKey(boundedTrimmed(120)),
  envVarName: Schema.optionalKey(Schema.NullOr(SilanCredentialEnvVarName)),
});
export type SilanUpdateCredentialScopeInput = typeof SilanUpdateCredentialScopeInput.Type;

export const SilanUpdateCredentialScopeResult = Schema.Struct({
  credential: SilanCredentialSummary,
});
export type SilanUpdateCredentialScopeResult = typeof SilanUpdateCredentialScopeResult.Type;

export const SilanRevokeCredentialInput = Schema.Struct({
  credentialId: SilanCredentialId,
  purge: Schema.optionalKey(Schema.Boolean),
});
export type SilanRevokeCredentialInput = typeof SilanRevokeCredentialInput.Type;

export const SilanRevokeCredentialResult = Schema.Struct({
  credentialId: SilanCredentialId,
  revokedAt: IsoDateTime,
  purged: Schema.Boolean,
});
export type SilanRevokeCredentialResult = typeof SilanRevokeCredentialResult.Type;

export class SilanCredentialError extends Schema.TaggedError<SilanCredentialError>()(
  "SilanCredentialError",
  {
    reason: Schema.Literals([
      "notFound",
      "revoked",
      "invalidScope",
      "targetDenied",
      "slugConflict",
      "invalidInput",
      "secretUnavailable",
      "storageFailed",
    ]),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "notFound":
        return "The requested credential was not found.";
      case "revoked":
        return "The requested credential has been revoked.";
      case "invalidScope":
        return "The requested credential is not available in this space.";
      case "targetDenied":
        return "The requested credential is not permitted for this execution target.";
      case "slugConflict":
        return "An active credential with that slug already exists.";
      case "invalidInput":
        return "The credential configuration is invalid.";
      case "secretUnavailable":
        return "The credential secret value is unavailable.";
      case "storageFailed":
        return "Could not persist the credential.";
    }
  }
}

export const SilanCredentialRpcError = Schema.Union([SilanAccessDeniedError, SilanCredentialError]);
export type SilanCredentialRpcError = typeof SilanCredentialRpcError.Type;
