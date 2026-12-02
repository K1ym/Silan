import * as Schema from "effect/Schema";

import { IsoDateTime, TrimmedNonEmptyString } from "../baseSchemas.ts";
import { SilanSpaceId, isWellFormedUnicode } from "./domain.ts";
import {
  SILAN_MAX_CREDENTIAL_BINDINGS,
  SilanCredentialActorKind,
  SilanCredentialApprovalDisclosure,
  SilanCredentialAuditAction,
  SilanCredentialAuditEntry,
  SilanCredentialBinding,
  SilanCredentialBindings,
  SilanCredentialEnvVarName,
  SilanCredentialId,
  SilanCredentialLaunchApproval,
  SilanCredentialRequestId,
  SilanCredentialRequestOrigin,
  SilanCredentialRequestRecord,
  SilanCredentialRequestSaveMode,
  SilanCredentialRequestScope,
  SilanCredentialRequestStatus,
  SilanCredentialServiceKind,
  SilanCredentialSlug,
  SilanCredentialSource,
  SilanCredentialStorageKind,
  SilanCredentialSummary,
  SilanCredentialTarget,
  SilanCredentialUsagePolicy,
} from "./credentialSchemas.ts";
import { SilanAccessDeniedError } from "./protocol.ts";

export {
  SILAN_MAX_CREDENTIAL_BINDINGS,
  SilanCredentialActorKind,
  SilanCredentialApprovalDisclosure,
  SilanCredentialAuditAction,
  SilanCredentialAuditEntry,
  SilanCredentialBinding,
  SilanCredentialBindings,
  SilanCredentialEnvVarName,
  SilanCredentialId,
  SilanCredentialLaunchApproval,
  SilanCredentialRequestId,
  SilanCredentialRequestOrigin,
  SilanCredentialRequestRecord,
  SilanCredentialRequestSaveMode,
  SilanCredentialRequestScope,
  SilanCredentialRequestStatus,
  SilanCredentialServiceKind,
  SilanCredentialSlug,
  SilanCredentialSource,
  SilanCredentialStorageKind,
  SilanCredentialSummary,
  SilanCredentialTarget,
  SilanCredentialUsagePolicy,
};

const wellFormed = Schema.makeFilter<string>(
  (value) => isWellFormedUnicode(value) || "Expected well-formed Unicode",
);

const boundedTrimmed = (max: number) =>
  TrimmedNonEmptyString.check(wellFormed, Schema.isMaxLength(max));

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

export const SilanListCredentialAuditInput = Schema.Struct({
  credentialId: Schema.optionalKey(SilanCredentialId),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }))),
});
export type SilanListCredentialAuditInput = typeof SilanListCredentialAuditInput.Type;

export const SilanListCredentialAuditResult = Schema.Struct({
  entries: Schema.Array(SilanCredentialAuditEntry),
});
export type SilanListCredentialAuditResult = typeof SilanListCredentialAuditResult.Type;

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
