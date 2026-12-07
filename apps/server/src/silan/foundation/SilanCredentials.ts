import {
  EnvironmentId,
  IsoDateTime,
  SecretProviderId,
  SecretReferencePath,
  ThreadId,
  TurnItemId,
  type SecretReference,
  type SecretRequestAnswerInput,
} from "@t3tools/contracts";
import {
  type SilanAnswerCredentialRequestInput,
  type SilanAnswerCredentialRequestOutcome,
  SilanCredentialAuditEntry,
  SilanCredentialError,
  type SilanCredentialEnvVarName,
  SilanCredentialId,
  SilanCredentialRequestId,
  SilanCredentialRequestRecord,
  type SilanCredentialRequestOrigin,
  type SilanCredentialRequestSaveMode,
  type SilanCredentialRequestScope,
  type SilanCredentialRequestStatus,
  type SilanCredentialServiceKind,
  SilanCredentialSlug,
  type SilanCredentialActorKind,
  type SilanCredentialAuditAction,
  type SilanCredentialStorageKind,
  SilanCredentialSummary,
  SilanCredentialTarget,
  type SilanCredentialUsagePolicy,
  type SilanCreateCredentialInput,
  type SilanCreateCredentialResult,
  type SilanListCredentialsInput,
  type SilanListCredentialsResult,
  type SilanRevokeCredentialInput,
  type SilanRevokeCredentialResult,
  type SilanRotateCredentialInput,
  type SilanRotateCredentialResult,
  type SilanUpdateCredentialScopeInput,
  type SilanUpdateCredentialScopeResult,
} from "@t3tools/contracts/silan/credentials";
import { SilanWorkId } from "@t3tools/contracts/silan/delegation";
import {
  SilanBotId,
  SilanConversationId,
  SilanPrincipalId,
  SilanRunId,
  SilanScopeId,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import { forkParked } from "../../serverActivation.ts";
import {
  redactCredentialValues,
  type RedactableSecret,
} from "../../secrets/credentialRedaction.ts";
import * as RuntimeCredentialLease from "../../secrets/RuntimeCredentialLease.ts";
import type { SilanOwner } from "./SilanStore.ts";

export { redactCredentialValues, type RedactableSecret };

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();
const CREDENTIAL_REQUEST_TTL_HOURS = 24;
const EXPIRED_PURGE_INTERVAL = Duration.hours(1);
const DEFAULT_ALLOWED_TARGETS: ReadonlyArray<SilanCredentialTarget> = ["silanMcp", "work", "bot"];
const KNOWN_TOKEN_PREFIXES = [
  "github_pat_",
  "sk-proj-",
  "sk-ant-",
  "sk-live-",
  "rk_live-",
  "cfut_",
  "AKIA",
  "ghp_",
  "gho_",
  "ghu_",
  "ghs_",
  "ghr_",
  "xoxb-",
  "xoxp-",
  "xoxa-",
  "xoxr-",
  "xoxs-",
  "npm_",
  "pypi-",
] as const;

const allowedTargetsCodec = Schema.fromJsonString(Schema.Array(SilanCredentialTarget));
const encodeAllowedTargets = Schema.encodeSync(allowedTargetsCodec);
const decodeAllowedTargets = Schema.decodeSync(allowedTargetsCodec);
const decodeSummary = Schema.decodeUnknownSync(SilanCredentialSummary);
const decodeAuditEntry = Schema.decodeUnknownSync(SilanCredentialAuditEntry);
const decodeRequestRecord = Schema.decodeUnknownSync(SilanCredentialRequestRecord);
const decodeSecretReferencePath = Schema.decodeSync(SecretReferencePath);
const decodeCredentialSlug = Schema.decodeEffect(SilanCredentialSlug);

export const credentialSecretKey = (credentialId: SilanCredentialId) =>
  `silan-cred-${credentialId}`;

export function buildCredentialPreviewHint(
  source: { readonly kind: "local"; readonly value: string } | { readonly kind: "external_ref" },
): string {
  if (source.kind === "external_ref") return "external";
  const value = source.value;
  if (value.length < 16 || /\s/u.test(value)) return "••••";
  const suffix = value.slice(-4);
  for (const prefix of KNOWN_TOKEN_PREFIXES) {
    if (value.startsWith(prefix) && value.length >= prefix.length + 8) {
      return `${prefix}••••${suffix}`;
    }
  }
  return `••••${suffix}`;
}

function deriveSlugBase(name: string): string {
  const normalized = name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gu, "-")
    .replace(/-+/gu, "-")
    .replace(/^[-_]+|[-_]+$/gu, "")
    .slice(0, 50)
    .replace(/[-_]+$/gu, "");
  return normalized.length > 0 ? normalized : "cred";
}

function dedupeTargets(
  targets: ReadonlyArray<SilanCredentialTarget>,
): ReadonlyArray<SilanCredentialTarget> {
  return [...new Set(targets)];
}

function sanitizeActorRef(actorRef: string): string {
  return actorRef.replace(/[\r\n\0]/gu, "").slice(0, 160);
}

interface CredentialRow {
  readonly credentialId: string;
  readonly environmentId: string;
  readonly ownerScope: string;
  readonly principalId: string;
  readonly spaceId: string | null;
  readonly name: string;
  readonly slug: string;
  readonly serviceKind: string;
  readonly envVarName: string | null;
  readonly storageKind: string;
  readonly externalProviderId: string | null;
  readonly externalReference: string | null;
  readonly previewHint: string;
  readonly allowedTargetsJson: string;
  readonly usagePolicy: string;
  readonly lastUsedAt: string | null;
  readonly lastUsedActorKind: string | null;
  readonly lastUsedActorRef: string | null;
  readonly rotatedAt: string | null;
  readonly revokedAt: string | null;
  readonly expiresAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

interface AuditRow {
  readonly id: string;
  readonly credentialId: string;
  readonly action: string;
  readonly actorKind: string;
  readonly actorRef: string | null;
  readonly at: string;
}

function rowToSummary(row: CredentialRow): SilanCredentialSummary {
  return decodeSummary({
    id: SilanCredentialId.make(row.credentialId),
    environmentId: EnvironmentId.make(row.environmentId),
    ownerScope: SilanScopeId.make(row.ownerScope),
    principalId: SilanPrincipalId.make(row.principalId),
    spaceId: row.spaceId === null ? null : SilanSpaceId.make(row.spaceId),
    name: row.name,
    slug: row.slug,
    serviceKind: row.serviceKind,
    envVarName: row.envVarName,
    storageKind: row.storageKind,
    externalProviderId:
      row.externalProviderId === null ? null : SecretProviderId.make(row.externalProviderId),
    externalReference: row.externalReference,
    previewHint: row.previewHint,
    allowedTargets: decodeAllowedTargets(row.allowedTargetsJson),
    usagePolicy: row.usagePolicy,
    lastUsedAt: row.lastUsedAt,
    ...(row.lastUsedActorKind === null
      ? {}
      : {
          lastUsedBy: {
            kind: row.lastUsedActorKind,
            label: row.lastUsedActorRef?.trim() || null,
          },
        }),
    rotatedAt: row.rotatedAt,
    revokedAt: row.revokedAt,
    ...(row.expiresAt === null ? {} : { expiresAt: row.expiresAt }),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
}

function externalRefForRow(row: CredentialRow): SecretReference | undefined {
  if (
    row.storageKind !== "external_ref" ||
    row.externalProviderId === null ||
    row.externalReference === null
  ) {
    return undefined;
  }
  return {
    provider: SecretProviderId.make(row.externalProviderId),
    reference: decodeSecretReferencePath(row.externalReference),
  };
}

export interface SilanResolvedCredential {
  readonly credential: SilanCredentialSummary;
  readonly value: string;
}

export interface SilanResolveCredentialInput {
  readonly credentialId: SilanCredentialId;
  readonly spaceId: SilanSpaceId | null;
  readonly target: SilanCredentialTarget;
  readonly actorKind: Exclude<SilanCredentialActorKind, "user">;
  readonly actorRef: string;
}

export interface SilanValidateCredentialBindingInput {
  readonly credentialId: SilanCredentialId;
  readonly spaceId: SilanSpaceId | null;
  readonly target: SilanCredentialTarget;
}

export interface SilanListCredentialAuditInput {
  readonly credentialId?: SilanCredentialId;
  readonly limit?: number;
}

export interface SilanUpsertBridgedSecretRequestInput {
  readonly requestId: SilanCredentialRequestId;
  readonly conversationId: SilanConversationId | null;
  readonly runId?: SilanRunId | null;
  readonly spaceId: SilanSpaceId | null;
  readonly status: SilanCredentialRequestStatus;
  readonly label: string;
  readonly reason: string;
  readonly serviceKind?: SilanCredentialServiceKind | null;
  readonly suggestedName?: string | null;
  readonly suggestedEnvVar?: string | null;
  readonly suggestedScope?: SilanCredentialRequestScope;
  readonly saveMode?: SilanCredentialRequestSaveMode;
  readonly url?: string | null;
  readonly origin?: SilanCredentialRequestOrigin;
  readonly at?: IsoDateTime;
  readonly expiresAt?: IsoDateTime | null;
}

export interface SilanListCredentialRequestsInput {
  readonly conversationId?: SilanConversationId;
  readonly spaceId?: SilanSpaceId | null;
  readonly status?: SilanCredentialRequestStatus;
  readonly limit?: number;
}

export interface SilanCreateCredentialRequestInput {
  readonly requestId?: SilanCredentialRequestId;
  readonly conversationId: SilanConversationId;
  readonly runId: SilanRunId | null;
  readonly spaceId: SilanSpaceId | null;
  readonly label: string;
  readonly reason: string;
  readonly serviceKind?: SilanCredentialServiceKind | null;
  readonly suggestedName?: string | null;
  readonly suggestedEnvVar?: SilanCredentialEnvVarName | null;
  readonly suggestedScope: SilanCredentialRequestScope;
  readonly saveMode?: SilanCredentialRequestSaveMode;
  readonly url?: string | null;
  readonly autoContinue?: boolean;
  readonly expiresAt?: IsoDateTime | null;
}

export interface SilanCreateCredentialRequestResult {
  readonly request: SilanCredentialRequestRecord;
  readonly deduplicated: boolean;
}

export interface SilanResolveCredentialRequestResult {
  readonly request: SilanCredentialRequestRecord;
  readonly outcome: SilanAnswerCredentialRequestOutcome;
  readonly credential?: SilanCredentialSummary;
  readonly transitioned: boolean;
}

export interface SilanPendingCredentialContinuation {
  readonly request: SilanCredentialRequestRecord;
  readonly outcome: SilanAnswerCredentialRequestOutcome;
  readonly credential?: SilanCredentialSummary;
}

interface CredentialRequestRow {
  readonly requestId: string;
  readonly environmentId: string;
  readonly ownerScope: string;
  readonly conversationId: string;
  readonly runId: string | null;
  readonly spaceId: string | null;
  readonly status: string;
  readonly label: string;
  readonly reason: string;
  readonly serviceKind: string | null;
  readonly suggestedName: string | null;
  readonly suggestedEnvVar: string | null;
  readonly suggestedScope: string;
  readonly saveMode: string;
  readonly url: string | null;
  readonly credentialId: string | null;
  readonly autoContinue: number;
  readonly originKind: string | null;
  readonly originThreadId: string | null;
  readonly originTurnItemId: string | null;
  readonly originBotId: string | null;
  readonly originWorkId: string | null;
  readonly expiresAt: string | null;
  readonly createdAt: string;
  readonly resolvedAt: string | null;
}

function decodeRowOrigin(row: CredentialRequestRow): SilanCredentialRequestOrigin | undefined {
  if (row.originKind === "silan") {
    return { kind: "silan" };
  }
  if (
    row.originKind === "botThread" &&
    row.originThreadId !== null &&
    row.originTurnItemId !== null
  ) {
    return {
      kind: "botThread",
      threadId: ThreadId.make(row.originThreadId),
      turnItemId: TurnItemId.make(row.originTurnItemId),
      ...(row.originBotId === null ? {} : { botId: SilanBotId.make(row.originBotId) }),
      ...(row.originWorkId === null ? {} : { workId: SilanWorkId.make(row.originWorkId) }),
    };
  }
  return undefined;
}

function serializeOriginColumns(origin: SilanCredentialRequestOrigin | undefined) {
  if (origin === undefined) {
    return {
      originKind: null,
      originThreadId: null,
      originTurnItemId: null,
      originBotId: null,
      originWorkId: null,
    };
  }
  if (origin.kind === "silan") {
    return {
      originKind: "silan",
      originThreadId: null,
      originTurnItemId: null,
      originBotId: null,
      originWorkId: null,
    };
  }
  return {
    originKind: "botThread",
    originThreadId: origin.threadId,
    originTurnItemId: origin.turnItemId,
    originBotId: origin.botId ?? null,
    originWorkId: origin.workId ?? null,
  };
}

function rowToRequestRecord(
  row: CredentialRequestRow,
  explicitOrigin?: SilanCredentialRequestOrigin,
): SilanCredentialRequestRecord {
  const origin = explicitOrigin ?? decodeRowOrigin(row);
  return decodeRequestRecord({
    id: SilanCredentialRequestId.make(row.requestId),
    environmentId: EnvironmentId.make(row.environmentId),
    ownerScope: SilanScopeId.make(row.ownerScope),
    conversationId: row.conversationId === "" ? null : SilanConversationId.make(row.conversationId),
    runId: row.runId === null ? null : SilanRunId.make(row.runId),
    spaceId: row.spaceId === null ? null : SilanSpaceId.make(row.spaceId),
    status: row.status,
    label: row.label,
    reason: row.reason,
    serviceKind: row.serviceKind,
    suggestedName: row.suggestedName,
    suggestedEnvVar: row.suggestedEnvVar,
    suggestedScope: row.suggestedScope,
    saveMode: row.saveMode,
    url: row.url,
    credentialId: row.credentialId === null ? null : SilanCredentialId.make(row.credentialId),
    autoContinue: row.autoContinue === 1,
    ...(origin === undefined ? {} : { origin }),
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
    resolvedAt: row.resolvedAt,
  });
}

const fail = (reason: SilanCredentialError["reason"]) => new SilanCredentialError({ reason });

const isSlugConflictSqlError = (error: unknown): boolean => {
  const text = String(error);
  return (
    text.includes("silan_credentials_active_slug_idx") ||
    text.includes("UNIQUE constraint failed: silan_credentials")
  );
};

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const secrets = yield* Effect.serviceOption(ServerSecretStore.ServerSecretStore);
  const resolver = yield* Effect.serviceOption(SecretResolver.SecretResolver);
  const runtimeLeases = yield* Effect.serviceOption(RuntimeCredentialLease.RuntimeCredentialLease);
  const gate = yield* Semaphore.make(1);
  const purgeWakeup = yield* Effect.acquireRelease(Queue.sliding<void>(1), Queue.shutdown);
  const signalPurgeSweep = () => Queue.offer(purgeWakeup, undefined).pipe(Effect.asVoid);
  const toRequestRecord = (
    row: CredentialRequestRow,
    explicitOrigin?: SilanCredentialRequestOrigin,
  ) => rowToRequestRecord(row, explicitOrigin);
  const plusTtlIso = (baseIso: IsoDateTime, ttlHours = CREDENTIAL_REQUEST_TTL_HOURS): IsoDateTime =>
    IsoDateTime.make(
      DateTime.formatIso(DateTime.add(DateTime.makeUnsafe(baseIso), { hours: ttlHours })),
    );

  const credentialColumns = sql`
    silan_credentials.credential_id AS credentialId,
    silan_credentials.environment_id AS environmentId,
    silan_credentials.owner_scope AS ownerScope,
    silan_credentials.principal_id AS principalId,
    silan_credentials.space_id AS spaceId,
    silan_credentials.name,
    silan_credentials.slug,
    silan_credentials.service_kind AS serviceKind,
    silan_credentials.env_var_name AS envVarName,
    silan_credentials.storage_kind AS storageKind,
    silan_credentials.external_provider_id AS externalProviderId,
    silan_credentials.external_reference AS externalReference,
    silan_credentials.preview_hint AS previewHint,
    silan_credentials.allowed_targets_json AS allowedTargetsJson,
    silan_credentials.usage_policy AS usagePolicy,
    silan_credentials.last_used_at AS lastUsedAt,
    last_used.actor_kind AS lastUsedActorKind,
    last_used.actor_ref AS lastUsedActorRef,
    silan_credentials.rotated_at AS rotatedAt,
    silan_credentials.revoked_at AS revokedAt,
    (
      SELECT MAX(r.expires_at)
      FROM silan_credential_requests r
      WHERE r.environment_id = silan_credentials.environment_id
        AND r.owner_scope = silan_credentials.owner_scope
        AND r.credential_id = silan_credentials.credential_id
        AND r.save_mode = 'oneTime'
        AND r.expires_at IS NOT NULL
    ) AS expiresAt,
    silan_credentials.created_at AS createdAt,
    silan_credentials.updated_at AS updatedAt
  `;

  const selectCredentialsFrom = (owner: Pick<SilanOwner, "environmentId" | "ownerScope">) => sql`
    SELECT ${credentialColumns}
    FROM silan_credentials
    LEFT JOIN silan_credential_audit last_used
      ON last_used.environment_id = ${owner.environmentId}
     AND last_used.owner_scope = ${owner.ownerScope}
     AND last_used.audit_id = (
       SELECT a.audit_id
       FROM silan_credential_audit a
       WHERE a.environment_id = ${owner.environmentId}
         AND a.owner_scope = ${owner.ownerScope}
         AND a.credential_id = silan_credentials.credential_id
         AND a.action = 'used'
       ORDER BY a.at DESC, a.audit_id DESC
       LIMIT 1
     )
  `;

  const nowIso = Effect.fnUntraced(function* () {
    return IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
  });

  const nextId = Effect.fnUntraced(function* (prefix: string) {
    return `${prefix}_${(yield* random.uuidV4()).replaceAll("-", "").slice(0, 20)}`;
  });

  const ensureScopeStateInTx = Effect.fnUntraced(function* (owner: SilanOwner, now: string) {
    yield* sql`
      INSERT INTO silan_scope_states (
        environment_id, owner_scope, owner_principal_id, scope_context_epoch, event_sequence, created_at, updated_at
      ) VALUES (
        ${owner.environmentId}, ${owner.ownerScope}, ${owner.principalId}, 0, 0, ${now}, ${now}
      )
      ON CONFLICT (environment_id, owner_scope) DO NOTHING
    `;
  });

  const ensureSpaceAssignable = Effect.fnUntraced(function* (
    owner: SilanOwner,
    spaceId: SilanSpaceId | null,
  ) {
    if (spaceId === null) return;
    const [row] = yield* sql<{ readonly present: number }>`
      SELECT 1 AS present FROM silan_spaces
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND space_id = ${spaceId}
        AND status <> 'candidate'
      LIMIT 1
    `.pipe(Effect.orDie);
    if (!row) return yield* fail("invalidScope");
  });

  const ensureSpaceActiveForExecution = Effect.fnUntraced(function* (
    owner: SilanOwner,
    spaceId: SilanSpaceId,
  ) {
    const [row] = yield* sql<{ readonly present: number }>`
      SELECT 1 AS present FROM silan_spaces
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND space_id = ${spaceId}
        AND adopted = 1
        AND status = 'active'
      LIMIT 1
    `.pipe(Effect.orDie);
    if (!row) return yield* fail("invalidScope");
  });

  const readRow = Effect.fnUntraced(function* (
    owner: Pick<SilanOwner, "environmentId" | "ownerScope">,
    credentialId: SilanCredentialId,
  ) {
    const [row] = yield* sql<CredentialRow>`
      ${selectCredentialsFrom(owner)}
      WHERE silan_credentials.environment_id = ${owner.environmentId}
        AND silan_credentials.owner_scope = ${owner.ownerScope}
        AND silan_credentials.credential_id = ${credentialId}
      LIMIT 1
    `.pipe(Effect.orDie);
    return row;
  });

  const insertAuditInTx = Effect.fnUntraced(function* (
    owner: SilanOwner,
    credentialId: SilanCredentialId,
    action: SilanCredentialAuditAction,
    actorKind: SilanCredentialActorKind,
    actorRef: string | null,
    at: IsoDateTime,
  ) {
    const auditId = yield* nextId("aud");
    yield* sql`
      INSERT INTO silan_credential_audit (
        audit_id, environment_id, owner_scope, credential_id, action, actor_kind, actor_ref, at
      ) VALUES (
        ${auditId}, ${owner.environmentId}, ${owner.ownerScope}, ${credentialId},
        ${action}, ${actorKind}, ${actorRef === null ? null : sanitizeActorRef(actorRef)}, ${at}
      )
    `;
  });

  const ensureNotExpiredOneTime = Effect.fnUntraced(function* (
    owner: SilanOwner,
    credentialId: string,
    now: IsoDateTime,
  ) {
    const [expired] = yield* sql<{ readonly present: number }>`
      SELECT 1 AS present
      FROM silan_credential_requests
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND credential_id = ${credentialId}
        AND save_mode = 'oneTime'
        AND expires_at IS NOT NULL
        AND expires_at <= ${now}
      LIMIT 1
    `.pipe(Effect.orDie);
    if (expired) return yield* fail("revoked");
  });

  const checkExecutionAccess = Effect.fnUntraced(function* (
    owner: SilanOwner,
    row: CredentialRow,
    spaceId: SilanSpaceId | null,
    target: SilanCredentialTarget,
  ) {
    if (row.revokedAt !== null) return yield* fail("revoked");
    yield* ensureNotExpiredOneTime(owner, row.credentialId, yield* nowIso());
    if (row.spaceId !== null) {
      if (spaceId === null || row.spaceId !== spaceId) {
        return yield* fail("invalidScope");
      }
      yield* ensureSpaceActiveForExecution(owner, SilanSpaceId.make(row.spaceId));
    }
    const allowedTargets = decodeAllowedTargets(row.allowedTargetsJson);
    if (!allowedTargets.includes(target)) {
      return yield* fail("targetDenied");
    }
  });

  const allocateSlug = Effect.fnUntraced(function* (
    owner: SilanOwner,
    name: string,
    explicitSlug: SilanCredentialSlug | undefined,
  ) {
    if (explicitSlug !== undefined) {
      const [existing] = yield* sql<{ readonly present: number }>`
        SELECT 1 AS present FROM silan_credentials
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND slug = ${explicitSlug}
          AND revoked_at IS NULL
        LIMIT 1
      `.pipe(Effect.orDie);
      if (existing) return yield* fail("slugConflict");
      return explicitSlug;
    }
    const base = deriveSlugBase(name);
    const [existing] = yield* sql<{ readonly present: number }>`
      SELECT 1 AS present FROM silan_credentials
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND slug = ${base}
        AND revoked_at IS NULL
      LIMIT 1
    `.pipe(Effect.orDie);
    if (!existing) {
      return yield* decodeCredentialSlug(base).pipe(Effect.mapError(() => fail("invalidInput")));
    }
    const suffix = (yield* random.uuidV4()).replaceAll("-", "").slice(0, 6);
    return yield* decodeCredentialSlug(`${base}-${suffix}`).pipe(
      Effect.mapError(() => fail("invalidInput")),
    );
  });

  const list = Effect.fn("SilanCredentials.list")(function* (
    owner: SilanOwner,
    input: SilanListCredentialsInput = {},
  ): Effect.fn.Return<SilanListCredentialsResult, SilanCredentialError> {
    const scopeMode =
      input.scopeMode ??
      (input.spaceId === undefined ? "all" : input.spaceId === null ? "global" : "eligible");
    if (scopeMode === "space" && (input.spaceId === undefined || input.spaceId === null)) {
      return yield* fail("invalidInput");
    }
    const includeRevoked = input.includeRevoked === true;
    const scopeClause =
      scopeMode === "all"
        ? sql`1 = 1`
        : scopeMode === "global"
          ? sql`silan_credentials.space_id IS NULL`
          : scopeMode === "space"
            ? sql`silan_credentials.space_id = ${input.spaceId!}`
            : input.spaceId === undefined || input.spaceId === null
              ? sql`silan_credentials.space_id IS NULL`
              : sql`(silan_credentials.space_id IS NULL OR silan_credentials.space_id = ${input.spaceId})`;
    const serviceClause =
      input.serviceKind === undefined
        ? sql`1 = 1`
        : sql`silan_credentials.service_kind = ${input.serviceKind}`;
    const now = yield* nowIso();
    const revokedClause = includeRevoked
      ? sql`1 = 1`
      : sql`silan_credentials.revoked_at IS NULL AND NOT EXISTS (
          SELECT 1 FROM silan_credential_requests req
          WHERE req.environment_id = silan_credentials.environment_id
            AND req.owner_scope = silan_credentials.owner_scope
            AND req.credential_id = silan_credentials.credential_id
            AND req.save_mode = 'oneTime'
            AND req.expires_at IS NOT NULL
            AND req.expires_at <= ${now}
        )`;

    const rows = yield* sql<CredentialRow>`
      ${selectCredentialsFrom(owner)}
      WHERE silan_credentials.environment_id = ${owner.environmentId}
        AND silan_credentials.owner_scope = ${owner.ownerScope}
        AND ${scopeClause}
        AND ${serviceClause}
        AND ${revokedClause}
      ORDER BY silan_credentials.updated_at DESC, silan_credentials.credential_id ASC
    `.pipe(Effect.orDie);
    return { credentials: rows.map(rowToSummary) };
  });

  const createUnlocked = Effect.fn("SilanCredentials.createUnlocked")(function* (
    owner: SilanOwner,
    input: SilanCreateCredentialInput,
  ): Effect.fn.Return<SilanCreateCredentialResult, SilanCredentialError> {
    const spaceId = input.spaceId ?? null;
    yield* ensureSpaceAssignable(owner, spaceId);
    const slug = yield* allocateSlug(owner, input.name, input.slug);
    const serviceKind = input.serviceKind ?? "generic";
    const envVarName = input.envVarName ?? null;
    const allowedTargets = dedupeTargets(input.allowedTargets ?? DEFAULT_ALLOWED_TARGETS);
    if (allowedTargets.length === 0) return yield* fail("invalidInput");
    const usagePolicy = input.usagePolicy ?? "askBeforeUse";
    const credentialId = SilanCredentialId.make(yield* nextId("cred"));
    const now = yield* nowIso();

    if (input.source.kind === "local") {
      if (secrets._tag === "None") return yield* fail("secretUnavailable");
      yield* secrets.value
        .set(credentialSecretKey(credentialId), utf8Encoder.encode(input.source.value))
        .pipe(Effect.mapError(() => fail("storageFailed")));
    }

    const previewHint = buildCredentialPreviewHint(input.source);
    const storageKind: SilanCredentialStorageKind = input.source.kind;
    const externalProviderId =
      input.source.kind === "external_ref" ? input.source.externalProviderId : null;
    const externalReference =
      input.source.kind === "external_ref" ? input.source.externalReference : null;

    const persist = sql.withTransaction(
      Effect.gen(function* () {
        yield* ensureScopeStateInTx(owner, now);
        yield* sql`
          INSERT INTO silan_credentials (
            credential_id, environment_id, owner_scope, principal_id, space_id,
            name, slug, service_kind, env_var_name, storage_kind,
            external_provider_id, external_reference, preview_hint,
            allowed_targets_json, usage_policy, last_used_at, rotated_at, revoked_at,
            created_at, updated_at
          ) VALUES (
            ${credentialId}, ${owner.environmentId}, ${owner.ownerScope}, ${owner.principalId},
            ${spaceId}, ${input.name}, ${slug}, ${serviceKind}, ${envVarName}, ${storageKind},
            ${externalProviderId}, ${externalReference}, ${previewHint},
            ${encodeAllowedTargets(allowedTargets)}, ${usagePolicy}, NULL, NULL, NULL,
            ${now}, ${now}
          )
        `;
        yield* insertAuditInTx(owner, credentialId, "created", "user", owner.principalId, now);
      }),
    );

    yield* persist.pipe(
      Effect.mapError((cause) =>
        isSlugConflictSqlError(cause) ? fail("slugConflict") : fail("storageFailed"),
      ),
      Effect.onError(() =>
        input.source.kind === "local" && secrets._tag === "Some"
          ? secrets.value.remove(credentialSecretKey(credentialId)).pipe(Effect.ignore)
          : Effect.void,
      ),
    );

    const row = yield* readRow(owner, credentialId);
    if (!row) return yield* fail("storageFailed");
    return { credential: rowToSummary(row) };
  });

  const create = Effect.fn("SilanCredentials.create")(function* (
    owner: SilanOwner,
    input: SilanCreateCredentialInput,
  ): Effect.fn.Return<SilanCreateCredentialResult, SilanCredentialError> {
    return yield* createUnlocked(owner, input);
  }, gate.withPermit);

  const rotate = Effect.fn("SilanCredentials.rotate")(function* (
    owner: SilanOwner,
    input: SilanRotateCredentialInput,
  ): Effect.fn.Return<SilanRotateCredentialResult, SilanCredentialError> {
    const existing = yield* readRow(owner, input.credentialId);
    if (!existing) return yield* fail("notFound");
    if (existing.revokedAt !== null) return yield* fail("revoked");

    const now = yield* nowIso();
    const secretKey = credentialSecretKey(input.credentialId);
    let previousLocalBytes: Option.Option<Uint8Array> = Option.none();

    if (input.source.kind === "local") {
      if (secrets._tag === "None") return yield* fail("secretUnavailable");
      if (existing.storageKind === "local") {
        previousLocalBytes = yield* secrets.value
          .get(secretKey)
          .pipe(Effect.mapError(() => fail("storageFailed")));
      }
      yield* secrets.value
        .set(secretKey, utf8Encoder.encode(input.source.value))
        .pipe(Effect.mapError(() => fail("storageFailed")));
    }

    const previewHint = buildCredentialPreviewHint(input.source);
    const storageKind: SilanCredentialStorageKind = input.source.kind;
    const externalProviderId =
      input.source.kind === "external_ref" ? input.source.externalProviderId : null;
    const externalReference =
      input.source.kind === "external_ref" ? input.source.externalReference : null;

    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`
            UPDATE silan_credentials
            SET storage_kind = ${storageKind},
                external_provider_id = ${externalProviderId},
                external_reference = ${externalReference},
                preview_hint = ${previewHint},
                rotated_at = ${now},
                updated_at = ${now}
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND credential_id = ${input.credentialId}
              AND revoked_at IS NULL
          `;
          yield* insertAuditInTx(
            owner,
            input.credentialId,
            "rotated",
            "user",
            owner.principalId,
            now,
          );
        }),
      )
      .pipe(
        Effect.mapError(() => fail("storageFailed")),
        Effect.onError(() => {
          if (input.source.kind !== "local" || secrets._tag === "None") return Effect.void;
          return Option.isSome(previousLocalBytes)
            ? secrets.value.set(secretKey, previousLocalBytes.value).pipe(Effect.ignore)
            : secrets.value.remove(secretKey).pipe(Effect.ignore);
        }),
      );

    if (
      existing.storageKind === "local" &&
      input.source.kind === "external_ref" &&
      secrets._tag === "Some"
    ) {
      yield* secrets.value.remove(secretKey).pipe(Effect.ignore);
    }

    const refsToInvalidate: Array<SecretReference> = [];
    const oldRef = externalRefForRow(existing);
    if (oldRef) refsToInvalidate.push(oldRef);
    if (input.source.kind === "external_ref") {
      refsToInvalidate.push({
        provider: input.source.externalProviderId,
        reference: input.source.externalReference,
      });
    }
    if (refsToInvalidate.length > 0 && resolver._tag === "Some") {
      yield* resolver.value.invalidate(refsToInvalidate);
    }

    const updated = yield* readRow(owner, input.credentialId);
    if (!updated) return yield* fail("storageFailed");
    return { credential: rowToSummary(updated) };
  }, gate.withPermit);

  const updateScope = Effect.fn("SilanCredentials.updateScope")(function* (
    owner: SilanOwner,
    input: SilanUpdateCredentialScopeInput,
  ): Effect.fn.Return<SilanUpdateCredentialScopeResult, SilanCredentialError> {
    const existing = yield* readRow(owner, input.credentialId);
    if (!existing) return yield* fail("notFound");
    if (existing.revokedAt !== null) return yield* fail("revoked");

    const nextSpaceId =
      input.spaceId === undefined
        ? existing.spaceId === null
          ? null
          : SilanSpaceId.make(existing.spaceId)
        : input.spaceId;
    yield* ensureSpaceAssignable(owner, nextSpaceId);

    const nextUsagePolicy =
      input.usagePolicy ?? (existing.usagePolicy as SilanCredentialUsagePolicy);
    const nextAllowedTargets =
      input.allowedTargets === undefined
        ? decodeAllowedTargets(existing.allowedTargetsJson)
        : dedupeTargets(input.allowedTargets);
    if (nextAllowedTargets.length === 0) return yield* fail("invalidInput");

    const nextName = input.name ?? existing.name;
    const nextEnvVarName = input.envVarName === undefined ? existing.envVarName : input.envVarName;
    const now = yield* nowIso();

    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`
            UPDATE silan_credentials
            SET space_id = ${nextSpaceId},
                usage_policy = ${nextUsagePolicy},
                allowed_targets_json = ${encodeAllowedTargets(nextAllowedTargets)},
                name = ${nextName},
                env_var_name = ${nextEnvVarName},
                updated_at = ${now}
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND credential_id = ${input.credentialId}
              AND revoked_at IS NULL
          `;
          yield* insertAuditInTx(
            owner,
            input.credentialId,
            "scope_changed",
            "user",
            owner.principalId,
            now,
          );
        }),
      )
      .pipe(Effect.mapError(() => fail("storageFailed")));

    const updated = yield* readRow(owner, input.credentialId);
    if (!updated) return yield* fail("storageFailed");
    return { credential: rowToSummary(updated) };
  }, gate.withPermit);

  const wipeSecretStorage = Effect.fnUntraced(function* (row: CredentialRow) {
    if (runtimeLeases._tag === "Some") {
      yield* runtimeLeases.value.revokeCredential(row.credentialId);
    }
    if (row.storageKind === "local" && secrets._tag === "Some") {
      yield* secrets.value
        .remove(credentialSecretKey(SilanCredentialId.make(row.credentialId)))
        .pipe(Effect.mapError(() => fail("storageFailed")));
    }
    const extRef = externalRefForRow(row);
    if (extRef && resolver._tag === "Some") {
      yield* resolver.value.invalidate([extRef]);
    }
  });

  const revoke = Effect.fn("SilanCredentials.revoke")(function* (
    owner: SilanOwner,
    input: SilanRevokeCredentialInput,
  ): Effect.fn.Return<SilanRevokeCredentialResult, SilanCredentialError> {
    const existing = yield* readRow(owner, input.credentialId);
    if (!existing) return yield* fail("notFound");

    yield* wipeSecretStorage(existing);

    const now = yield* nowIso();
    const purge = input.purge === true;
    const revokedAt = existing.revokedAt === null ? now : IsoDateTime.make(existing.revokedAt);

    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          if (purge) {
            yield* sql`
              DELETE FROM silan_credential_audit
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND credential_id = ${input.credentialId}
            `;
            yield* sql`
              DELETE FROM silan_credential_requests
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND credential_id = ${input.credentialId}
            `;
            yield* sql`
              DELETE FROM silan_credentials
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND credential_id = ${input.credentialId}
            `;
          } else if (existing.revokedAt === null) {
            yield* sql`
              UPDATE silan_credentials
              SET revoked_at = ${now}, updated_at = ${now}
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND credential_id = ${input.credentialId}
            `;
            yield* sql`
              UPDATE silan_credential_requests
              SET status = 'cancelled', resolved_at = ${now}
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND credential_id = ${input.credentialId}
                AND status = 'pending'
            `;
            yield* insertAuditInTx(
              owner,
              input.credentialId,
              "revoked",
              "user",
              owner.principalId,
              now,
            );
          }
        }),
      )
      .pipe(Effect.mapError(() => fail("storageFailed")));

    return { credentialId: input.credentialId, revokedAt, purged: purge };
  }, gate.withPermit);

  const validateBinding = Effect.fn("SilanCredentials.validateBinding")(function* (
    owner: SilanOwner,
    input: SilanValidateCredentialBindingInput,
  ): Effect.fn.Return<SilanCredentialSummary, SilanCredentialError> {
    const row = yield* readRow(owner, input.credentialId);
    if (!row) return yield* fail("notFound");
    yield* checkExecutionAccess(owner, row, input.spaceId, input.target);
    return rowToSummary(row);
  });

  const resolveForExecution = Effect.fn("SilanCredentials.resolveForExecution")(function* (
    owner: SilanOwner,
    input: SilanResolveCredentialInput,
  ): Effect.fn.Return<SilanResolvedCredential, SilanCredentialError> {
    const row = yield* readRow(owner, input.credentialId);
    if (!row) return yield* fail("notFound");
    yield* checkExecutionAccess(owner, row, input.spaceId, input.target);

    let value: string;
    if (row.storageKind === "local") {
      if (secrets._tag === "None") return yield* fail("secretUnavailable");
      const raw = yield* secrets.value
        .get(credentialSecretKey(input.credentialId))
        .pipe(Effect.mapError(() => fail("secretUnavailable")));
      if (Option.isNone(raw)) return yield* fail("secretUnavailable");
      value = utf8Decoder.decode(raw.value);
    } else {
      const extRef = externalRefForRow(row);
      if (!extRef || resolver._tag === "None") return yield* fail("secretUnavailable");
      const [resolved] = yield* resolver.value.read([extRef]);
      if (resolved === undefined) return yield* fail("secretUnavailable");
      value = resolved;
    }

    if (value.length === 0 || value.includes("\0")) {
      return yield* fail("secretUnavailable");
    }

    const now = yield* nowIso();
    const recorded = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const updated = yield* sql<{ readonly credentialId: string }>`
            UPDATE silan_credentials
            SET last_used_at = ${now}, updated_at = max(updated_at, ${now})
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND credential_id = ${input.credentialId}
              AND revoked_at IS NULL
            RETURNING credential_id AS credentialId
          `;
          if (updated.length === 0) return false;
          yield* insertAuditInTx(
            owner,
            input.credentialId,
            "used",
            input.actorKind,
            input.actorRef,
            now,
          );
          return true;
        }),
      )
      .pipe(Effect.mapError(() => fail("storageFailed")));

    if (!recorded) return yield* fail("revoked");

    const freshRow = yield* readRow(owner, input.credentialId);
    if (!freshRow || freshRow.revokedAt !== null) return yield* fail("revoked");
    return { credential: rowToSummary(freshRow), value };
  });

  const listAudit = Effect.fn("SilanCredentials.listAudit")(function* (
    owner: SilanOwner,
    input: SilanListCredentialAuditInput = {},
  ): Effect.fn.Return<ReadonlyArray<SilanCredentialAuditEntry>, SilanCredentialError> {
    const limit = Math.max(1, Math.min(input.limit ?? 100, 500));
    const credClause =
      input.credentialId === undefined ? sql`1 = 1` : sql`credential_id = ${input.credentialId}`;
    const rows = yield* sql<AuditRow>`
      SELECT audit_id AS id, credential_id AS credentialId, action,
             actor_kind AS actorKind, actor_ref AS actorRef, at
      FROM silan_credential_audit
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND ${credClause}
      ORDER BY at DESC, audit_id DESC
      LIMIT ${limit}
    `.pipe(Effect.orDie);
    return rows.map((row) =>
      decodeAuditEntry({
        id: row.id,
        credentialId: SilanCredentialId.make(row.credentialId),
        action: row.action,
        actorKind: row.actorKind,
        actorRef: row.actorRef,
        at: row.at,
      }),
    );
  });

  const purgeCredential = Effect.fn("SilanCredentials.purgeCredential")(function* (
    owner: SilanOwner,
    credentialId: SilanCredentialId,
  ): Effect.fn.Return<boolean, SilanCredentialError> {
    const existing = yield* readRow(owner, credentialId);
    if (!existing) return false;
    yield* wipeSecretStorage(existing);
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`
            DELETE FROM silan_credential_audit
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND credential_id = ${credentialId}
          `;
          yield* sql`
            DELETE FROM silan_credential_requests
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND credential_id = ${credentialId}
          `;
          yield* sql`
            DELETE FROM silan_credentials
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND credential_id = ${credentialId}
          `;
        }),
      )
      .pipe(Effect.mapError(() => fail("storageFailed")));
    return true;
  }, gate.withPermit);

  const purgeSpaceCredentials = Effect.fn("SilanCredentials.purgeSpaceCredentials")(function* (
    owner: SilanOwner,
    spaceId: SilanSpaceId,
  ): Effect.fn.Return<number, SilanCredentialError> {
    const rows = yield* sql<CredentialRow>`
      ${selectCredentialsFrom(owner)}
      WHERE silan_credentials.environment_id = ${owner.environmentId}
        AND silan_credentials.owner_scope = ${owner.ownerScope}
        AND silan_credentials.space_id = ${spaceId}
    `.pipe(Effect.orDie);
    for (const row of rows) {
      yield* wipeSecretStorage(row);
    }
    const ids = rows.map((row) => row.credentialId);
    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          if (ids.length > 0) {
            yield* sql`
              DELETE FROM silan_credential_audit
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND credential_id IN ${sql.in(ids)}
            `;
            yield* sql`
              DELETE FROM silan_credential_requests
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND (credential_id IN ${sql.in(ids)} OR space_id = ${spaceId})
            `;
            yield* sql`
              DELETE FROM silan_credentials
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND credential_id IN ${sql.in(ids)}
            `;
          } else {
            yield* sql`
              DELETE FROM silan_credential_requests
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND space_id = ${spaceId}
            `;
          }
        }),
      )
      .pipe(Effect.mapError(() => fail("storageFailed")));
    return rows.length;
  }, gate.withPermit);

  const purgeConversationRequests = Effect.fn("SilanCredentials.purgeConversationRequests")(
    function* (
      owner: SilanOwner,
      conversationId: SilanConversationId,
    ): Effect.fn.Return<number, SilanCredentialError> {
      const deleted = yield* sql<{ readonly requestId: string }>`
        DELETE FROM silan_credential_requests
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND conversation_id = ${conversationId}
        RETURNING request_id AS requestId
      `.pipe(Effect.mapError(() => fail("storageFailed")));
      return deleted.length;
    },
    gate.withPermit,
  );

  // Read-only secret lookup used strictly for output/file redaction after a run ends;
  // never records a usage audit or mutates last_used_at, and silently skips missing/revoked values.
  const readSecretsForRedaction = Effect.fn("SilanCredentials.readSecretsForRedaction")(function* (
    owner: SilanOwner,
    credentialIds: ReadonlyArray<SilanCredentialId>,
  ): Effect.fn.Return<ReadonlyArray<RedactableSecret>> {
    const uniqueIds = [...new Set(credentialIds)];
    if (uniqueIds.length === 0) return [];
    const results: Array<RedactableSecret> = [];
    for (const credentialId of uniqueIds) {
      const row = yield* readRow(owner, credentialId);
      if (!row || row.revokedAt !== null) continue;
      if (row.storageKind === "local") {
        if (secrets._tag === "None") continue;
        const raw = yield* secrets.value
          .get(credentialSecretKey(credentialId))
          .pipe(Effect.orElseSucceed(() => Option.none()));
        if (Option.isNone(raw)) continue;
        const value = utf8Decoder.decode(raw.value);
        if (value.length > 0) results.push({ name: row.name, value });
      } else {
        const extRef = externalRefForRow(row);
        if (!extRef || resolver._tag === "None") continue;
        const resolved = yield* resolver.value.read([extRef]).pipe(
          Effect.map(([first]) => first),
          Effect.orElseSucceed(() => undefined),
        );
        if (resolved && resolved.length > 0) results.push({ name: row.name, value: resolved });
      }
    }
    return results;
  });

  const requestColumns = sql`
    request_id AS requestId,
    environment_id AS environmentId,
    owner_scope AS ownerScope,
    conversation_id AS conversationId,
    run_id AS runId,
    space_id AS spaceId,
    status,
    label,
    reason,
    service_kind AS serviceKind,
    suggested_name AS suggestedName,
    suggested_env_var AS suggestedEnvVar,
    suggested_scope AS suggestedScope,
    save_mode AS saveMode,
    url,
    credential_id AS credentialId,
    auto_continue AS autoContinue,
    origin_kind AS originKind,
    origin_thread_id AS originThreadId,
    origin_turn_item_id AS originTurnItemId,
    origin_bot_id AS originBotId,
    origin_work_id AS originWorkId,
    expires_at AS expiresAt,
    created_at AS createdAt,
    resolved_at AS resolvedAt
  `;

  const upsertBridgedSecretRequest = Effect.fn("SilanCredentials.upsertBridgedSecretRequest")(
    function* (
      owner: SilanOwner,
      input: SilanUpsertBridgedSecretRequestInput,
    ): Effect.fn.Return<SilanCredentialRequestRecord, SilanCredentialError> {
      const now = input.at ?? (yield* nowIso());
      const conversationId = input.conversationId ?? "";
      const runId = input.runId ?? null;
      const spaceId = input.spaceId ?? null;
      const label = input.label.trim().slice(0, 240) || "Secret";
      const reason = input.reason.slice(0, 1_000);
      const serviceKind = input.serviceKind ?? null;
      const suggestedName = (input.suggestedName ?? label).trim().slice(0, 120) || null;
      const suggestedEnvVar = input.suggestedEnvVar ?? null;
      const suggestedScope: SilanCredentialRequestScope =
        input.suggestedScope ?? (spaceId !== null ? "space" : "global");
      const saveMode: SilanCredentialRequestSaveMode = input.saveMode ?? "vault";
      const url = input.url?.slice(0, 2_048) ?? null;
      const originCols = serializeOriginColumns(input.origin);
      const expiresAt = input.expiresAt ?? null;
      const resolvedAt = input.status === "pending" ? null : now;

      yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* ensureScopeStateInTx(owner, now);
            yield* sql`
              INSERT INTO silan_credential_requests (
                request_id, environment_id, owner_scope, conversation_id, run_id, space_id,
                status, label, reason, service_kind, suggested_name, suggested_env_var,
                suggested_scope, save_mode, url, credential_id, auto_continue,
                origin_kind, origin_thread_id, origin_turn_item_id, origin_bot_id, origin_work_id,
                expires_at, created_at, resolved_at
              ) VALUES (
                ${input.requestId}, ${owner.environmentId}, ${owner.ownerScope},
                ${conversationId}, ${runId}, ${spaceId},
                ${input.status}, ${label}, ${reason}, ${serviceKind}, ${suggestedName},
                ${suggestedEnvVar}, ${suggestedScope}, ${saveMode}, ${url}, NULL, 0,
                ${originCols.originKind}, ${originCols.originThreadId}, ${originCols.originTurnItemId},
                ${originCols.originBotId}, ${originCols.originWorkId},
                ${expiresAt}, ${now}, ${resolvedAt}
              )
              ON CONFLICT (environment_id, owner_scope, request_id) DO UPDATE SET
                conversation_id = CASE
                  WHEN excluded.conversation_id <> '' THEN excluded.conversation_id
                  ELSE silan_credential_requests.conversation_id
                END,
                run_id = COALESCE(excluded.run_id, silan_credential_requests.run_id),
                space_id = COALESCE(excluded.space_id, silan_credential_requests.space_id),
                status = excluded.status,
                label = excluded.label,
                reason = excluded.reason,
                url = excluded.url,
                origin_kind = COALESCE(excluded.origin_kind, silan_credential_requests.origin_kind),
                origin_thread_id = COALESCE(excluded.origin_thread_id, silan_credential_requests.origin_thread_id),
                origin_turn_item_id = COALESCE(excluded.origin_turn_item_id, silan_credential_requests.origin_turn_item_id),
                origin_bot_id = COALESCE(excluded.origin_bot_id, silan_credential_requests.origin_bot_id),
                origin_work_id = COALESCE(excluded.origin_work_id, silan_credential_requests.origin_work_id),
                resolved_at = CASE
                  WHEN excluded.status = 'pending' THEN NULL
                  ELSE COALESCE(silan_credential_requests.resolved_at, excluded.resolved_at)
                END
            `;
          }),
        )
        .pipe(Effect.mapError(() => fail("storageFailed")));

      const [row] = yield* sql<CredentialRequestRow>`
        SELECT ${requestColumns}
        FROM silan_credential_requests
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND request_id = ${input.requestId}
        LIMIT 1
      `.pipe(Effect.orDie);
      if (!row) return yield* fail("storageFailed");
      return toRequestRecord(row, input.origin);
    },
    gate.withPermit,
  );

  const readRequestRow = Effect.fnUntraced(function* (
    owner: SilanOwner,
    requestId: SilanCredentialRequestId,
  ) {
    const [row] = yield* sql<CredentialRequestRow>`
      SELECT ${requestColumns}
      FROM silan_credential_requests
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND request_id = ${requestId}
      LIMIT 1
    `.pipe(Effect.orDie);
    return row;
  });

  const CREDENTIAL_REQUEST_DECLINE_WINDOW_MS = 10 * 60 * 1000;
  const CREDENTIAL_REQUEST_MAX_DECLINES_IN_WINDOW = 2;

  const countRecentDeclines = Effect.fnUntraced(function* (
    owner: SilanOwner,
    input: {
      readonly conversationId: SilanConversationId;
      readonly label: string;
      readonly serviceKind: SilanCredentialServiceKind | null;
    },
    now: IsoDateTime,
  ) {
    const windowStartIso = IsoDateTime.make(
      DateTime.formatIso(
        DateTime.makeUnsafe(
          DateTime.toEpochMillis(DateTime.makeUnsafe(now)) - CREDENTIAL_REQUEST_DECLINE_WINDOW_MS,
        ),
      ),
    );
    const [row] = yield* sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count
      FROM silan_credential_requests
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND conversation_id = ${input.conversationId}
        AND status = 'cancelled'
        AND lower(trim(label)) = ${input.label.toLowerCase()}
        AND coalesce(service_kind, '') = ${input.serviceKind ?? ""}
        AND COALESCE(resolved_at, created_at) > ${windowStartIso}
    `.pipe(Effect.orDie);
    return row?.count ?? 0;
  });

  const createCredentialRequestUnlocked = Effect.fnUntraced(function* (
    owner: SilanOwner,
    input: SilanCreateCredentialRequestInput,
  ): Effect.fn.Return<SilanCreateCredentialRequestResult, SilanCredentialError> {
    const spaceId = input.spaceId;
    if (input.suggestedScope === "space" && spaceId === null) {
      return yield* fail("invalidScope");
    }
    yield* ensureSpaceAssignable(owner, spaceId);

    const now = yield* nowIso();
    const label = input.label.trim().slice(0, 240);
    const reason = input.reason.trim().slice(0, 1_000);
    if (label.length === 0 || reason.length === 0) return yield* fail("invalidInput");
    const serviceKind = input.serviceKind ?? null;
    const suggestedName = (input.suggestedName ?? label).trim().slice(0, 120) || null;
    const suggestedEnvVar = input.suggestedEnvVar ?? null;
    const saveMode: SilanCredentialRequestSaveMode = input.saveMode ?? "vault";
    const url = input.url?.trim().slice(0, 2_048) ?? null;
    const autoContinue = input.autoContinue === false ? 0 : 1;
    const expiresAt = input.expiresAt === undefined ? plusTtlIso(now) : input.expiresAt;

    // Deduplicate against an active non-expired pending request with the same label + serviceKind.
    const existingPending = yield* sql<CredentialRequestRow>`
      SELECT ${requestColumns}
      FROM silan_credential_requests
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND conversation_id = ${input.conversationId}
        AND status = 'pending'
        AND lower(trim(label)) = ${label.toLowerCase()}
        AND coalesce(service_kind, '') = ${serviceKind ?? ""}
        AND (expires_at IS NULL OR expires_at > ${now})
      ORDER BY created_at DESC
      LIMIT 1
    `.pipe(Effect.orDie);
    if (existingPending[0] !== undefined) {
      return {
        request: toRequestRecord(existingPending[0]),
        deduplicated: true,
      };
    }

    const recentDeclines = yield* countRecentDeclines(
      owner,
      { conversationId: input.conversationId, label, serviceKind },
      now,
    );
    if (recentDeclines >= CREDENTIAL_REQUEST_MAX_DECLINES_IN_WINDOW) {
      return yield* fail("requestRateLimited");
    }

    let requestId: SilanCredentialRequestId;
    if (input.requestId !== undefined) {
      const existingById = yield* readRequestRow(owner, input.requestId);
      requestId =
        existingById?.status === "cancelled"
          ? SilanCredentialRequestId.make(yield* nextId("req"))
          : input.requestId;
    } else {
      requestId = SilanCredentialRequestId.make(yield* nextId("req"));
    }

    yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* ensureScopeStateInTx(owner, now);
          yield* sql`
            INSERT INTO silan_credential_requests (
              request_id, environment_id, owner_scope, conversation_id, run_id, space_id,
              status, label, reason, service_kind, suggested_name, suggested_env_var,
              suggested_scope, save_mode, url, credential_id, auto_continue,
              origin_kind, origin_thread_id, origin_turn_item_id, origin_bot_id, origin_work_id,
              expires_at, created_at, resolved_at
            ) VALUES (
              ${requestId}, ${owner.environmentId}, ${owner.ownerScope},
              ${input.conversationId}, ${input.runId}, ${spaceId},
              'pending', ${label}, ${reason}, ${serviceKind}, ${suggestedName},
              ${suggestedEnvVar}, ${input.suggestedScope}, ${saveMode}, ${url}, NULL, ${autoContinue},
              'silan', NULL, NULL, NULL, NULL,
              ${expiresAt}, ${now}, NULL
            )
            ON CONFLICT (environment_id, owner_scope, request_id) DO NOTHING
          `;
        }),
      )
      .pipe(Effect.mapError(() => fail("storageFailed")));

    const row = yield* readRequestRow(owner, requestId);
    if (!row) return yield* fail("storageFailed");
    return {
      request: toRequestRecord(row),
      deduplicated: false,
    };
  });

  const createCredentialRequest = Effect.fn("SilanCredentials.createCredentialRequest")(
    (owner: SilanOwner, input: SilanCreateCredentialRequestInput) =>
      createCredentialRequestUnlocked(owner, input),
    gate.withPermit,
  );

  const reissueDeclinedRequest = Effect.fn("SilanCredentials.reissueDeclinedRequest")(function* (
    owner: SilanOwner,
    requestId: SilanCredentialRequestId,
    options: { readonly autoContinue?: boolean | undefined } = {},
  ): Effect.fn.Return<SilanCreateCredentialRequestResult, SilanCredentialError> {
    const existing = yield* readRequestRow(owner, requestId);
    if (!existing) return yield* fail("requestNotFound");
    if (existing.status !== "cancelled") return yield* fail("requestAlreadyResolved");
    if (existing.conversationId.length === 0 || existing.runId === null) {
      return yield* fail("invalidInput");
    }
    return yield* createCredentialRequestUnlocked(owner, {
      conversationId: SilanConversationId.make(existing.conversationId),
      runId: SilanRunId.make(existing.runId),
      spaceId: existing.spaceId === null ? null : SilanSpaceId.make(existing.spaceId),
      label: existing.label,
      reason: existing.reason,
      ...(existing.serviceKind === null
        ? {}
        : { serviceKind: existing.serviceKind as SilanCredentialServiceKind }),
      ...(existing.suggestedName === null ? {} : { suggestedName: existing.suggestedName }),
      ...(existing.suggestedEnvVar === null
        ? {}
        : { suggestedEnvVar: existing.suggestedEnvVar as SilanCredentialEnvVarName }),
      suggestedScope: existing.suggestedScope as SilanCredentialRequestScope,
      saveMode: existing.saveMode as SilanCredentialRequestSaveMode,
      ...(existing.url === null ? {} : { url: existing.url }),
      autoContinue: options.autoContinue ?? true,
    });
  }, gate.withPermit);

  const getCredentialRequest = Effect.fn("SilanCredentials.getCredentialRequest")(function* (
    owner: SilanOwner,
    requestId: SilanCredentialRequestId,
  ): Effect.fn.Return<SilanCredentialRequestRecord | undefined, SilanCredentialError> {
    const row = yield* readRequestRow(owner, requestId);
    return row ? toRequestRecord(row) : undefined;
  });

  const expirePendingRequests = Effect.fn("SilanCredentials.expirePendingRequests")(function* (
    owner: SilanOwner,
    cutoff?: IsoDateTime,
  ): Effect.fn.Return<ReadonlyArray<SilanCredentialRequestRecord>, SilanCredentialError> {
    const now = cutoff ?? (yield* nowIso());
    const expiredRows = yield* sql<CredentialRequestRow>`
      UPDATE silan_credential_requests
      SET status = 'expired',
          resolved_at = COALESCE(resolved_at, ${now})
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND status = 'pending'
        AND expires_at IS NOT NULL
        AND expires_at <= ${now}
      RETURNING ${requestColumns}
    `.pipe(Effect.mapError(() => fail("storageFailed")));
    if (expiredRows.length > 0) {
      yield* signalPurgeSweep();
    }
    return expiredRows.map((row) => toRequestRecord(row));
  }, gate.withPermit);

  const expireAllPendingRequests = Effect.fn("SilanCredentials.expireAllPendingRequests")(
    function* (
      cutoff?: IsoDateTime,
    ): Effect.fn.Return<ReadonlyArray<SilanCredentialRequestRecord>, SilanCredentialError> {
      const now = cutoff ?? (yield* nowIso());
      const expiredRows = yield* sql<CredentialRequestRow>`
      UPDATE silan_credential_requests
      SET status = 'expired',
          resolved_at = COALESCE(resolved_at, ${now})
      WHERE status = 'pending'
        AND expires_at IS NOT NULL
        AND expires_at <= ${now}
      RETURNING ${requestColumns}
    `.pipe(Effect.mapError(() => fail("storageFailed")));
      if (expiredRows.length > 0) {
        yield* signalPurgeSweep();
      }
      return expiredRows.map((row) => toRequestRecord(row));
    },
    gate.withPermit,
  );

  const resolveCredentialRequest = Effect.fn("SilanCredentials.resolveCredentialRequest")(
    function* (
      owner: SilanOwner,
      input: SilanAnswerCredentialRequestInput,
      options: {
        readonly answerBotSecret?: (
          input: SecretRequestAnswerInput,
        ) => Effect.Effect<void, SilanCredentialError>;
      } = {},
    ): Effect.fn.Return<SilanResolveCredentialRequestResult, SilanCredentialError> {
      const existing = yield* readRequestRow(owner, input.requestId);
      if (!existing) return yield* fail("requestNotFound");
      const origin = decodeRowOrigin(existing);
      const now = yield* nowIso();

      if (existing.status === "expired") {
        return {
          request: toRequestRecord(existing, origin),
          outcome: "expired",
          transitioned: false,
        };
      }
      if (existing.status !== "pending") {
        return yield* fail("requestAlreadyResolved");
      }
      if (existing.expiresAt !== null && existing.expiresAt <= now) {
        yield* sql`
        UPDATE silan_credential_requests
        SET status = 'expired', resolved_at = ${now}
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND request_id = ${existing.requestId}
          AND status = 'pending'
      `.pipe(Effect.mapError(() => fail("storageFailed")));
        const expiredRow = yield* readRequestRow(owner, input.requestId);
        if (!expiredRow) return yield* fail("storageFailed");
        yield* signalPurgeSweep();
        return {
          request: toRequestRecord(expiredRow, origin),
          outcome: "expired",
          transitioned: true,
        };
      }

      const requestSpaceId = existing.spaceId === null ? null : SilanSpaceId.make(existing.spaceId);
      const reply = input.reply;

      if (reply.action === "decline") {
        if (origin?.kind === "botThread") {
          if (!options.answerBotSecret) return yield* fail("secretUnavailable");
          yield* options.answerBotSecret({
            threadId: origin.threadId,
            turnItemId: origin.turnItemId,
            answer: { type: "decline" },
          });
        }
        yield* sql`
        UPDATE silan_credential_requests
        SET status = 'cancelled', resolved_at = ${now}
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND request_id = ${existing.requestId}
          AND status = 'pending'
      `.pipe(Effect.mapError(() => fail("storageFailed")));
        const updated = yield* readRequestRow(owner, input.requestId);
        if (!updated) return yield* fail("storageFailed");
        yield* signalPurgeSweep();
        return {
          request: toRequestRecord(updated, origin),
          outcome: "declined",
          transitioned: true,
        };
      }

      if (reply.action === "useExisting") {
        const credRow = yield* readRow(owner, reply.credentialId);
        if (!credRow) return yield* fail("notFound");
        if (credRow.revokedAt !== null) return yield* fail("revoked");
        yield* ensureNotExpiredOneTime(owner, credRow.credentialId, now);
        if (credRow.spaceId !== null) {
          if (requestSpaceId === null || credRow.spaceId !== requestSpaceId) {
            return yield* fail("invalidScope");
          }
          yield* ensureSpaceActiveForExecution(owner, SilanSpaceId.make(credRow.spaceId));
        }
        if (origin?.kind === "botThread") {
          if (!options.answerBotSecret) return yield* fail("secretUnavailable");
          const resolved = yield* resolveForExecution(owner, {
            credentialId: reply.credentialId,
            spaceId: requestSpaceId,
            target: "bot",
            actorKind: "bot",
            actorRef: origin.botId ? `bot:${origin.botId}` : `thread:${origin.threadId}`,
          });
          yield* options.answerBotSecret({
            threadId: origin.threadId,
            turnItemId: origin.turnItemId,
            answer: { type: "save", secret: resolved.value },
          });
        }
        yield* sql`
        UPDATE silan_credential_requests
        SET status = 'saved',
            credential_id = ${credRow.credentialId},
            resolved_at = ${now}
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND request_id = ${existing.requestId}
          AND status = 'pending'
      `.pipe(Effect.mapError(() => fail("storageFailed")));
        const updated = yield* readRequestRow(owner, input.requestId);
        if (!updated) return yield* fail("storageFailed");
        return {
          request: toRequestRecord(updated, origin),
          outcome: "answered",
          credential: rowToSummary(credRow),
          transitioned: true,
        };
      }

      // saveNew or externalRef
      const targetSpaceId = reply.scope === "space" ? requestSpaceId : null;
      if (reply.scope === "space" && targetSpaceId === null) {
        return yield* fail("invalidScope");
      }
      const saveMode: SilanCredentialRequestSaveMode =
        reply.saveMode ?? (existing.saveMode as SilanCredentialRequestSaveMode);
      const serviceKind: SilanCredentialServiceKind =
        reply.serviceKind ??
        (existing.serviceKind === null
          ? "generic"
          : (existing.serviceKind as SilanCredentialServiceKind));
      const envVarName =
        reply.envVarName !== undefined
          ? reply.envVarName
          : existing.suggestedEnvVar === null
            ? null
            : (existing.suggestedEnvVar as SilanCredentialEnvVarName);
      const source =
        reply.action === "saveNew"
          ? ({ kind: "local", value: reply.secret } as const)
          : ({
              kind: "external_ref",
              externalProviderId: reply.externalProviderId,
              externalReference: reply.externalReference,
            } as const);

      let createdCredential: SilanCredentialSummary | undefined;
      if (origin?.kind === "botThread") {
        if (!options.answerBotSecret) return yield* fail("secretUnavailable");
        if (saveMode === "vault") {
          yield* ensureSpaceAssignable(owner, targetSpaceId);
        }
        yield* options.answerBotSecret({
          threadId: origin.threadId,
          turnItemId: origin.turnItemId,
          answer:
            reply.action === "saveNew"
              ? { type: "save", secret: reply.secret }
              : {
                  type: "reference",
                  reference: {
                    provider: reply.externalProviderId,
                    reference: reply.externalReference,
                  },
                },
        });
        if (saveMode === "vault") {
          const created = yield* createUnlocked(owner, {
            name: reply.name,
            ...(reply.slug === undefined ? {} : { slug: reply.slug }),
            spaceId: targetSpaceId,
            serviceKind,
            envVarName,
            source,
            ...(reply.allowedTargets === undefined ? {} : { allowedTargets: reply.allowedTargets }),
            ...(reply.usagePolicy === undefined ? {} : { usagePolicy: reply.usagePolicy }),
          });
          createdCredential = created.credential;
        }
        yield* sql`
        UPDATE silan_credential_requests
        SET status = 'saved',
            credential_id = ${createdCredential?.id ?? null},
            save_mode = ${saveMode},
            resolved_at = ${now}
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND request_id = ${existing.requestId}
          AND status = 'pending'
      `.pipe(Effect.mapError(() => fail("storageFailed")));
      } else {
        const created = yield* createUnlocked(owner, {
          name: reply.name,
          ...(reply.slug === undefined ? {} : { slug: reply.slug }),
          spaceId: targetSpaceId,
          serviceKind,
          envVarName,
          source,
          ...(reply.allowedTargets === undefined ? {} : { allowedTargets: reply.allowedTargets }),
          ...(reply.usagePolicy === undefined ? {} : { usagePolicy: reply.usagePolicy }),
        });
        createdCredential = created.credential;
        const nextExpiresAt = saveMode === "oneTime" ? plusTtlIso(now) : null;
        yield* sql`
        UPDATE silan_credential_requests
        SET status = 'saved',
            credential_id = ${created.credential.id},
            save_mode = ${saveMode},
            expires_at = ${nextExpiresAt},
            resolved_at = ${now}
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND request_id = ${existing.requestId}
          AND status = 'pending'
      `.pipe(Effect.mapError(() => fail("storageFailed")));
      }

      const updated = yield* readRequestRow(owner, input.requestId);
      if (!updated) return yield* fail("storageFailed");
      if (updated.expiresAt !== null) {
        yield* signalPurgeSweep();
      }
      return {
        request: toRequestRecord(updated, origin),
        outcome: "answered",
        ...(createdCredential === undefined ? {} : { credential: createdCredential }),
        transitioned: true,
      };
    },
    gate.withPermit,
  );

  const listPendingContinuationsForRun = Effect.fn(
    "SilanCredentials.listPendingContinuationsForRun",
  )(function* (
    owner: SilanOwner,
    runId: SilanRunId,
  ): Effect.fn.Return<ReadonlyArray<SilanPendingCredentialContinuation>, SilanCredentialError> {
    const rows = yield* sql<CredentialRequestRow>`
      SELECT ${requestColumns}
      FROM silan_credential_requests
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND run_id = ${runId}
        AND auto_continue = 1
        AND status IN ('saved', 'cancelled', 'expired')
      ORDER BY created_at ASC, request_id ASC
    `.pipe(Effect.orDie);
    const results: SilanPendingCredentialContinuation[] = [];
    for (const row of rows) {
      const request = toRequestRecord(row);
      const outcome: SilanAnswerCredentialRequestOutcome =
        row.status === "saved" ? "answered" : row.status === "expired" ? "expired" : "declined";
      const credRow =
        row.credentialId === null
          ? undefined
          : yield* readRow(owner, SilanCredentialId.make(row.credentialId));
      results.push({
        request,
        outcome,
        ...(credRow ? { credential: rowToSummary(credRow) } : {}),
      });
    }
    return results;
  });

  const markContinuationsDispatched = Effect.fn("SilanCredentials.markContinuationsDispatched")(
    function* (owner: SilanOwner, requestIds: ReadonlyArray<SilanCredentialRequestId>) {
      if (requestIds.length === 0) return;
      yield* sql`
        UPDATE silan_credential_requests
        SET auto_continue = 0
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND request_id IN ${sql.in(requestIds)}
      `.pipe(Effect.mapError(() => fail("storageFailed")));
    },
  );

  const listCredentialRequests = Effect.fn("SilanCredentials.listCredentialRequests")(function* (
    owner: SilanOwner,
    input: SilanListCredentialRequestsInput = {},
  ): Effect.fn.Return<ReadonlyArray<SilanCredentialRequestRecord>, SilanCredentialError> {
    const limit = Math.max(1, Math.min(input.limit ?? 100, 500));
    const convClause =
      input.conversationId === undefined
        ? sql`1 = 1`
        : sql`conversation_id = ${input.conversationId}`;
    const spaceClause =
      input.spaceId === undefined
        ? sql`1 = 1`
        : input.spaceId === null
          ? sql`space_id IS NULL`
          : sql`space_id = ${input.spaceId}`;
    const statusClause = input.status === undefined ? sql`1 = 1` : sql`status = ${input.status}`;
    const rows = yield* sql<CredentialRequestRow>`
      SELECT ${requestColumns}
      FROM silan_credential_requests
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND ${convClause}
        AND ${spaceClause}
        AND ${statusClause}
      ORDER BY created_at DESC, request_id DESC
      LIMIT ${limit}
    `.pipe(Effect.orDie);
    return rows.map((row) => toRequestRecord(row));
  });

  const purgeExpiredRequests = Effect.fn("SilanCredentials.purgeExpiredRequests")(function* (
    owner: SilanOwner,
    cutoff?: IsoDateTime,
  ): Effect.fn.Return<number, SilanCredentialError> {
    const now = cutoff ?? (yield* nowIso());
    const expiredOneTimeCreds = yield* sql<{ readonly credentialId: string }>`
      SELECT DISTINCT credential_id AS credentialId
      FROM silan_credential_requests
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND save_mode = 'oneTime'
        AND credential_id IS NOT NULL
        AND expires_at IS NOT NULL
        AND expires_at <= ${now}
    `.pipe(Effect.orDie);
    for (const { credentialId } of expiredOneTimeCreds) {
      const credRow = yield* readRow(owner, SilanCredentialId.make(credentialId));
      if (credRow) {
        yield* wipeSecretStorage(credRow);
      }
    }
    const deleted = yield* sql<{ readonly requestId: string }>`
      DELETE FROM silan_credential_requests
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND expires_at IS NOT NULL
        AND expires_at <= ${now}
      RETURNING request_id AS requestId
    `.pipe(Effect.mapError(() => fail("storageFailed")));
    if (expiredOneTimeCreds.length > 0) {
      const ids = expiredOneTimeCreds.map((entry) => entry.credentialId);
      yield* sql`
        DELETE FROM silan_credential_audit
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND credential_id IN ${sql.in(ids)}
      `.pipe(Effect.mapError(() => fail("storageFailed")));
      yield* sql`
        DELETE FROM silan_credentials
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND credential_id IN ${sql.in(ids)}
      `.pipe(Effect.mapError(() => fail("storageFailed")));
    }
    return deleted.length;
  }, gate.withPermit);

  const hasSqliteTable = Effect.fnUntraced(function* (tableName: string) {
    const [row] = yield* sql<{ readonly present: number }>`
      SELECT 1 AS present
      FROM sqlite_master
      WHERE type = 'table' AND name = ${tableName}
      LIMIT 1
    `.pipe(Effect.orDie);
    return row !== undefined;
  });

  const hasCredentialRequestsTable = () => hasSqliteTable("silan_credential_requests");

  // Reconcile downtime-expired and terminal-work orphaned pending requests on startup so
  // inbox and conversation timelines never show ghost pending prompts after a restart.
  const reconcilePendingRequestsOnStartup = Effect.fn(
    "SilanCredentials.reconcilePendingRequestsOnStartup",
  )(function* () {
    if (!(yield* hasCredentialRequestsTable())) return 0;
    const now = yield* nowIso();
    const expired = yield* sql<{ readonly requestId: string }>`
      UPDATE silan_credential_requests
      SET status = 'expired',
          resolved_at = COALESCE(resolved_at, ${now})
      WHERE status = 'pending'
        AND expires_at IS NOT NULL
        AND expires_at <= ${now}
      RETURNING request_id AS requestId
    `.pipe(Effect.mapError(() => fail("storageFailed")));

    let orphanedCount = 0;
    if (yield* hasSqliteTable("silan_work")) {
      const orphaned = yield* sql<{ readonly requestId: string }>`
        UPDATE silan_credential_requests
        SET status = 'expired',
            resolved_at = COALESCE(resolved_at, ${now})
        WHERE status = 'pending'
          AND origin_work_id IS NOT NULL
          AND EXISTS (
            SELECT 1
            FROM silan_work w
            WHERE w.environment_id = silan_credential_requests.environment_id
              AND w.owner_scope = silan_credential_requests.owner_scope
              AND w.id = silan_credential_requests.origin_work_id
              AND w.status IN ('revoked', 'completed')
          )
        RETURNING request_id AS requestId
      `.pipe(Effect.mapError(() => fail("storageFailed")));
      orphanedCount = orphaned.length;
    }
    return expired.length + orphanedCount;
  }, gate.withPermit);

  // Automatic sweep purges expired saved (oneTime) and cancelled rows across all owners while
  // preserving 'pending' and reconciled 'expired' rows for UI and continuation visibility.
  const purgeAllExpiredRequests = Effect.fn("SilanCredentials.purgeAllExpiredRequests")(
    function* () {
      if (!(yield* hasCredentialRequestsTable())) return 0;
      const now = yield* nowIso();
      const expiredOneTimeCreds = yield* sql<{
        readonly environmentId: string;
        readonly ownerScope: string;
        readonly credentialId: string;
      }>`
      SELECT DISTINCT
        environment_id AS environmentId,
        owner_scope AS ownerScope,
        credential_id AS credentialId
      FROM silan_credential_requests
      WHERE status IN ('saved', 'cancelled')
        AND save_mode = 'oneTime'
        AND credential_id IS NOT NULL
        AND expires_at IS NOT NULL
        AND expires_at <= ${now}
    `.pipe(Effect.orDie);
      for (const entry of expiredOneTimeCreds) {
        const ownerScope = {
          environmentId: EnvironmentId.make(entry.environmentId),
          ownerScope: SilanScopeId.make(entry.ownerScope),
        };
        const credRow = yield* readRow(ownerScope, SilanCredentialId.make(entry.credentialId));
        if (credRow) {
          yield* wipeSecretStorage(credRow);
        }
      }
      const deleted = yield* sql<{
        readonly environmentId: string;
        readonly ownerScope: string;
        readonly requestId: string;
      }>`
      DELETE FROM silan_credential_requests
      WHERE status IN ('saved', 'cancelled')
        AND expires_at IS NOT NULL
        AND expires_at <= ${now}
      RETURNING
        environment_id AS environmentId,
        owner_scope AS ownerScope,
        request_id AS requestId
    `.pipe(Effect.mapError(() => fail("storageFailed")));
      for (const entry of expiredOneTimeCreds) {
        yield* sql`
        DELETE FROM silan_credential_audit
        WHERE environment_id = ${entry.environmentId}
          AND owner_scope = ${entry.ownerScope}
          AND credential_id = ${entry.credentialId}
      `.pipe(Effect.mapError(() => fail("storageFailed")));
        yield* sql`
        DELETE FROM silan_credentials
        WHERE environment_id = ${entry.environmentId}
          AND owner_scope = ${entry.ownerScope}
          AND credential_id = ${entry.credentialId}
      `.pipe(Effect.mapError(() => fail("storageFailed")));
      }
      return deleted.length;
    },
    gate.withPermit,
  );

  const nextExpiringRequestDelayMs = Effect.fnUntraced(function* () {
    if (!(yield* hasCredentialRequestsTable())) return null;
    const [row] = yield* sql<{ readonly nextExpiresAt: string | null }>`
      SELECT MIN(expires_at) AS nextExpiresAt
      FROM silan_credential_requests
      WHERE status IN ('saved', 'cancelled')
        AND expires_at IS NOT NULL
    `.pipe(Effect.orDie);
    if (!row?.nextExpiresAt) return null;
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const targetMs = Date.parse(row.nextExpiresAt);
    if (!Number.isFinite(targetMs)) return 0;
    return Math.max(0, Math.min(targetMs - nowMs, Duration.toMillis(EXPIRED_PURGE_INTERVAL)));
  });

  const sweepExpiredRequests = purgeAllExpiredRequests().pipe(
    Effect.as(true),
    Effect.catch((cause) =>
      Effect.logWarning("Failed to purge expired Silan credential requests", { cause }).pipe(
        Effect.as(false),
      ),
    ),
  );
  yield* reconcilePendingRequestsOnStartup().pipe(
    Effect.catch((cause) =>
      Effect.logWarning("Failed to reconcile pending Silan credential requests on startup", {
        cause,
      }),
    ),
  );
  yield* sweepExpiredRequests;
  yield* forkParked(
    Effect.gen(function* () {
      const delayMs = yield* nextExpiringRequestDelayMs();
      if (delayMs === null) {
        yield* Queue.take(purgeWakeup);
        return;
      }
      if (delayMs > 0) {
        yield* Queue.take(purgeWakeup).pipe(
          Effect.asVoid,
          Effect.timeoutOrElse({
            duration: Duration.millis(delayMs),
            orElse: () => Effect.void,
          }),
        );
      }
      const succeeded = yield* sweepExpiredRequests;
      if (!succeeded) {
        yield* Queue.take(purgeWakeup).pipe(
          Effect.asVoid,
          Effect.timeoutOrElse({
            duration: EXPIRED_PURGE_INTERVAL,
            orElse: () => Effect.void,
          }),
        );
      }
    }).pipe(Effect.repeat(Schedule.forever)),
  );

  return {
    list,
    create,
    rotate,
    updateScope,
    revoke,
    validateBinding,
    resolveForExecution,
    readSecretsForRedaction,
    upsertBridgedSecretRequest,
    createCredentialRequest,
    reissueDeclinedRequest,
    getCredentialRequest,
    expirePendingRequests,
    expireAllPendingRequests,
    resolveCredentialRequest,
    listPendingContinuationsForRun,
    markContinuationsDispatched,
    listCredentialRequests,
    listAudit,
    purgeCredential,
    purgeSpaceCredentials,
    purgeConversationRequests,
    purgeExpiredRequests,
  };
});

export class SilanCredentials extends Context.Service<
  SilanCredentials,
  Effect.Success<typeof make>
>()("t3/silan/foundation/SilanCredentials") {}

export const layer = Layer.effect(SilanCredentials, make);
