import { EnvironmentId, IsoDateTime, ThreadId } from "@t3tools/contracts";
import {
  SilanBotId,
  SilanConversationId,
  SilanMemoryId,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  SilanSpaceId,
  isWorkingRuleValue,
  type SilanBotTenancy,
  type SilanInferenceCategory,
  type SilanMemory,
  type SilanUnderstanding,
  type SilanUnderstandingId,
  type SilanWorkingRuleKey,
  type SilanWorkingRuleValue,
} from "@t3tools/contracts/silan/domain";
import {
  SILAN_MEMORY_BODY_MAX_LENGTH,
  SILAN_MEMORY_EVIDENCE_QUOTE_MAX_LENGTH,
  SILAN_MEMORY_PINNED_LIMIT,
  SilanMemoryEntry,
  SilanMemorySuppression,
  deriveSilanMemorySensitivity,
  summarizeSilanMemoryBody,
  type SilanMemoryAccessDenialReason,
  type SilanMemoryAuthor,
  type SilanMemoryContextUse,
  type SilanMemoryEntryKind,
  type SilanMemoryEntryOrigin,
  type SilanMemoryEntryReference,
  type SilanMemoryScope,
  type SilanMemoryScopeKind,
  type SilanMemorySensitivity,
  type SilanMemorySource,
  type SilanMemoryStatus,
  type SilanMemorySuppressionMode,
  type SilanMemorySuppressionScopeKind,
} from "@t3tools/contracts/silan/memory";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { silanFtsLiteralQuery, silanFtsTerms } from "../foundation/SilanFtsTerms.ts";
import type { SilanOwner } from "../foundation/SilanStore.ts";

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;
const MAX_SEARCH_LIMIT = 50;

const decodeEntry = Schema.decodeUnknownSync(SilanMemoryEntry);
const decodeSuppression = Schema.decodeUnknownSync(SilanMemorySuppression);
const tagsJsonSchema = Schema.fromJsonString(Schema.Array(Schema.String));
const decodeTags = Schema.decodeUnknownSync(tagsJsonSchema);
const encodeTags = Schema.encodeSync(tagsJsonSchema);
const sourcesJsonSchema = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      kind: Schema.Literals(["userMessage", "workResult", "workVerification", "note"]),
      id: Schema.String,
      revision: SilanRevision,
    }),
  ),
);
const decodeSources = Schema.decodeUnknownSync(sourcesJsonSchema);
const encodeSources = Schema.encodeSync(sourcesJsonSchema);

export class SilanMemoryStoreError extends Schema.TaggedError<SilanMemoryStoreError>()(
  "SilanMemoryStoreError",
  {
    reason: Schema.Literals([
      "notFound",
      "revisionConflict",
      "invalidChange",
      "conflict",
      "pinnedLimitReached",
    ]),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "notFound":
        return "Memory entry was not found.";
      case "revisionConflict":
        return "Memory entry revision does not match the current version.";
      case "invalidChange":
        return "Memory entry change is not valid for its current state.";
      case "conflict":
        return "Memory entry already exists with different content.";
      case "pinnedLimitReached":
        return "Pinned memory limit reached for this scope.";
    }
  }
}

export type SilanMemoryOwner = Pick<SilanOwner, "environmentId" | "ownerScope">;

export type SilanMemoryAccessActor =
  | { readonly kind: "user" }
  | {
      readonly kind: "silan";
      readonly spaceId?: SilanSpaceId | null | undefined;
      readonly conversationId?: SilanConversationId | null | undefined;
      readonly inheritedConversationIds?:
        | ReadonlySet<SilanConversationId>
        | ReadonlyArray<SilanConversationId>
        | undefined;
      readonly explicitCrossSpace?: boolean | undefined;
      readonly memberBotIds?: ReadonlySet<SilanBotId> | ReadonlyArray<SilanBotId> | undefined;
    }
  | {
      readonly kind: "bot";
      readonly botId: SilanBotId;
      readonly tenancy?: SilanBotTenancy | undefined;
      readonly homeSpaceId?: SilanSpaceId | null | undefined;
      readonly spaceId?: SilanSpaceId | null | undefined;
      readonly memberSpaceIds?: ReadonlySet<SilanSpaceId> | ReadonlyArray<SilanSpaceId> | undefined;
      readonly grantedMemoryIds?:
        | ReadonlySet<SilanMemoryId>
        | ReadonlyArray<SilanMemoryId>
        | undefined;
      readonly intent?: "read" | "autoGrant" | undefined;
      readonly userExplicitlyAuthorized?: boolean | undefined;
    };

export type SilanMemoryAccessDecision =
  | {
      readonly allowed: true;
      readonly via:
        | "owner"
        | "silanDefault"
        | "silanCrossSpace"
        | "botOwn"
        | "spaceMembership"
        | "explicitGrant"
        | "autoGrant"
        | "userOverride";
    }
  | {
      readonly allowed: false;
      readonly reason: SilanMemoryAccessDenialReason;
    };

export interface SilanMemoryAccessOptions {
  readonly now?: string | undefined;
  readonly includeInactiveForUser?: boolean | undefined;
}

function hasId<T extends string>(
  collection: ReadonlySet<T> | ReadonlyArray<T> | undefined,
  value: T,
): boolean {
  if (collection === undefined) return false;
  return Array.isArray(collection)
    ? collection.includes(value)
    : (collection as ReadonlySet<T>).has(value);
}

/**
 * Single authoritative privacy and scope gatekeeper for memory reads and Silan->Bot grants (D-07).
 * Sensitive inference categories and commemorative/witness memories are denied to external Bots
 * unless explicitly authorized by the user.
 */
export function canAccessMemory(
  entry: Pick<
    SilanMemoryEntry,
    | "id"
    | "scope"
    | "kind"
    | "origin"
    | "status"
    | "sensitivity"
    | "inferenceCategory"
    | "expiresAt"
  >,
  actor: SilanMemoryAccessActor,
  options?: SilanMemoryAccessOptions,
): SilanMemoryAccessDecision {
  const now = options?.now;
  if (actor.kind === "user") {
    if (options?.includeInactiveForUser === false) {
      if (entry.status !== "active") return { allowed: false, reason: "inactiveStatus" };
      if (now !== undefined && entry.expiresAt !== null && entry.expiresAt <= now) {
        return { allowed: false, reason: "expired" };
      }
    }
    return { allowed: true, via: "owner" };
  }

  if (entry.status !== "active") {
    return { allowed: false, reason: "inactiveStatus" };
  }
  if (now !== undefined && entry.expiresAt !== null && entry.expiresAt <= now) {
    return { allowed: false, reason: "expired" };
  }

  if (actor.kind === "silan") {
    switch (entry.scope.kind) {
      case "global":
      case "bot":
        return { allowed: true, via: "silanDefault" };
      case "conversation":
        if (
          actor.conversationId === entry.scope.conversationId ||
          hasId(actor.inheritedConversationIds, entry.scope.conversationId)
        ) {
          return { allowed: true, via: "silanDefault" };
        }
        return { allowed: false, reason: "scopeRestricted" };
      case "space":
        if (actor.spaceId != null && actor.spaceId === entry.scope.spaceId) {
          return { allowed: true, via: "silanDefault" };
        }
        return actor.explicitCrossSpace
          ? { allowed: true, via: "silanCrossSpace" }
          : { allowed: false, reason: "crossSpaceRestricted" };
      case "botInSpace":
        if (actor.spaceId != null && actor.spaceId === entry.scope.spaceId) {
          if (actor.memberBotIds === undefined || hasId(actor.memberBotIds, entry.scope.botId)) {
            return { allowed: true, via: "silanDefault" };
          }
          return { allowed: false, reason: "notSpaceMember" };
        }
        return actor.explicitCrossSpace
          ? { allowed: true, via: "silanCrossSpace" }
          : { allowed: false, reason: "crossSpaceRestricted" };
    }
  }

  const sensitivity = deriveSilanMemorySensitivity({
    kind: entry.kind,
    origin: entry.origin,
    inferenceCategory: entry.inferenceCategory,
    sensitivity: entry.sensitivity,
  });
  if (actor.userExplicitlyAuthorized !== true) {
    if (
      sensitivity === "commemorative" ||
      entry.kind === "commemorative" ||
      entry.kind === "witness"
    ) {
      return { allowed: false, reason: "commemorativeRestricted" };
    }
    if (
      sensitivity === "sensitive" ||
      entry.inferenceCategory !== undefined ||
      entry.origin === "thirdPartyClaim"
    ) {
      return { allowed: false, reason: "sensitiveCategoryRestricted" };
    }
  }

  if (actor.tenancy === "temporary" && actor.homeSpaceId != null) {
    if (
      (entry.scope.kind === "space" || entry.scope.kind === "botInSpace") &&
      entry.scope.spaceId !== actor.homeSpaceId
    ) {
      return { allowed: false, reason: "temporaryBotCrossSpaceRestricted" };
    }
    if (
      entry.scope.kind === "conversation" &&
      entry.scope.spaceId != null &&
      entry.scope.spaceId !== actor.homeSpaceId
    ) {
      return { allowed: false, reason: "temporaryBotCrossSpaceRestricted" };
    }
  }

  if (actor.intent === "autoGrant") {
    if (
      (entry.scope.kind === "bot" || entry.scope.kind === "botInSpace") &&
      entry.scope.botId !== actor.botId
    ) {
      return { allowed: false, reason: "scopeRestricted" };
    }
    return {
      allowed: true,
      via: actor.userExplicitlyAuthorized ? "userOverride" : "autoGrant",
    };
  }

  const userOverride = actor.userExplicitlyAuthorized === true && sensitivity !== "standard";

  switch (entry.scope.kind) {
    case "bot":
      return entry.scope.botId === actor.botId
        ? { allowed: true, via: "botOwn" }
        : { allowed: false, reason: "scopeRestricted" };
    case "botInSpace":
      if (entry.scope.botId !== actor.botId) {
        return { allowed: false, reason: "scopeRestricted" };
      }
      if (!hasId(actor.memberSpaceIds, entry.scope.spaceId)) {
        return { allowed: false, reason: "notSpaceMember" };
      }
      if (actor.spaceId != null && actor.spaceId !== entry.scope.spaceId) {
        return { allowed: false, reason: "crossSpaceRestricted" };
      }
      return { allowed: true, via: "botOwn" };
    case "space":
      if (
        hasId(actor.memberSpaceIds, entry.scope.spaceId) &&
        (actor.spaceId == null || actor.spaceId === entry.scope.spaceId)
      ) {
        return { allowed: true, via: userOverride ? "userOverride" : "spaceMembership" };
      }
      if (hasId(actor.grantedMemoryIds, entry.id)) {
        return { allowed: true, via: userOverride ? "userOverride" : "explicitGrant" };
      }
      if (actor.spaceId != null && actor.spaceId !== entry.scope.spaceId) {
        return { allowed: false, reason: "crossSpaceRestricted" };
      }
      return { allowed: false, reason: "notSpaceMember" };
    case "global":
    case "conversation":
      if (hasId(actor.grantedMemoryIds, entry.id)) {
        return { allowed: true, via: userOverride ? "userOverride" : "explicitGrant" };
      }
      return { allowed: false, reason: "grantRequired" };
  }
}

export interface SilanRecordMemoryEntryInput {
  readonly id?: SilanMemoryId | undefined;
  readonly scope: SilanMemoryScope;
  readonly conversationId?: SilanConversationId | null | undefined;
  readonly kind: SilanMemoryEntryKind;
  readonly origin: SilanMemoryEntryOrigin;
  readonly author: SilanMemoryAuthor;
  readonly status?: Exclude<SilanMemoryStatus, "superseded"> | undefined;
  readonly sensitivity?: SilanMemorySensitivity | undefined;
  readonly confirmed?: boolean | undefined;
  readonly pinned?: boolean | undefined;
  readonly summary?: string | undefined;
  readonly body: string;
  readonly tags?: ReadonlyArray<string> | undefined;
  readonly ruleKey?: SilanWorkingRuleKey | undefined;
  readonly ruleValue?: SilanWorkingRuleValue | undefined;
  readonly contextUse?: SilanMemoryContextUse | undefined;
  readonly inferenceCategory?: SilanInferenceCategory | undefined;
  readonly source?: SilanMemorySource | null | undefined;
  readonly supportingSources?: ReadonlyArray<SilanMemorySource> | undefined;
  readonly evidenceQuote?: string | null | undefined;
  readonly reference?: SilanMemoryEntryReference | null | undefined;
  readonly expiresAt?: string | null | undefined;
  readonly conflictWithId?: SilanMemoryId | null | undefined;
  readonly consolidationBatchId?: string | null | undefined;
  readonly now?: string | undefined;
}

export interface SilanReviseMemoryEntryInput {
  readonly memoryId: SilanMemoryId;
  readonly expectedRevision: SilanRevision;
  readonly nextId?: SilanMemoryId | undefined;
  readonly scope?: SilanMemoryScope | undefined;
  readonly kind?: SilanMemoryEntryKind | undefined;
  readonly origin?: SilanMemoryEntryOrigin | undefined;
  readonly author?: SilanMemoryAuthor | undefined;
  readonly status?: Exclude<SilanMemoryStatus, "superseded" | "retracted"> | undefined;
  readonly sensitivity?: SilanMemorySensitivity | undefined;
  readonly confirmed?: boolean | undefined;
  readonly pinned?: boolean | undefined;
  readonly summary?: string | undefined;
  readonly body: string;
  readonly tags?: ReadonlyArray<string> | null | undefined;
  readonly ruleKey?: SilanWorkingRuleKey | null | undefined;
  readonly ruleValue?: SilanWorkingRuleValue | null | undefined;
  readonly contextUse?: SilanMemoryContextUse | null | undefined;
  readonly inferenceCategory?: SilanInferenceCategory | null | undefined;
  readonly source?: SilanMemorySource | null | undefined;
  readonly supportingSources?: ReadonlyArray<SilanMemorySource> | null | undefined;
  readonly evidenceQuote?: string | null | undefined;
  readonly reference?: SilanMemoryEntryReference | null | undefined;
  readonly expiresAt?: string | null | undefined;
  readonly now?: string | undefined;
}

export interface SilanListMemoryEntriesInput {
  readonly scopeKind?: SilanMemoryScopeKind | undefined;
  readonly spaceId?: SilanSpaceId | undefined;
  readonly conversationId?: SilanConversationId | undefined;
  readonly botId?: SilanBotId | undefined;
  readonly statuses?: ReadonlyArray<SilanMemoryStatus> | undefined;
  readonly kinds?: ReadonlyArray<SilanMemoryEntryKind> | undefined;
  readonly sensitivities?: ReadonlyArray<SilanMemorySensitivity> | undefined;
  readonly pinned?: boolean | undefined;
  readonly includeSuperseded?: boolean | undefined;
  readonly before?: number | undefined;
  readonly limit?: number | undefined;
}

export interface SilanSearchMemoryEntriesInput {
  readonly query: string;
  readonly actor?: SilanMemoryAccessActor | undefined;
  readonly scopeKind?: SilanMemoryScopeKind | undefined;
  readonly spaceId?: SilanSpaceId | undefined;
  readonly botId?: SilanBotId | undefined;
  readonly kinds?: ReadonlyArray<SilanMemoryEntryKind> | undefined;
  readonly limit?: number | undefined;
}

export interface SilanUpsertSuppressionInput {
  readonly scopeKind: SilanMemorySuppressionScopeKind;
  readonly scopeId: string;
  readonly ruleKey: string;
  readonly mode: SilanMemorySuppressionMode;
  readonly evidenceCutoffSequence: number;
  readonly now?: string | undefined;
}

interface EntryRow {
  readonly position: number;
  readonly environmentId: string;
  readonly ownerScope: string;
  readonly id: string;
  readonly lineageId: string;
  readonly revision: number;
  readonly scopeKind: SilanMemoryScopeKind;
  readonly spaceId: string | null;
  readonly conversationId: string | null;
  readonly botId: string | null;
  readonly kind: SilanMemoryEntryKind;
  readonly origin: SilanMemoryEntryOrigin;
  readonly authorKind: SilanMemoryAuthor["kind"];
  readonly authorId: string | null;
  readonly authorThreadId: string | null;
  readonly status: SilanMemoryStatus;
  readonly sensitivity: SilanMemorySensitivity;
  readonly confirmed: number;
  readonly pinned: number;
  readonly summary: string;
  readonly body: string;
  readonly tagsJson: string | null;
  readonly ruleKey: string | null;
  readonly ruleValue: string | null;
  readonly contextUse: SilanMemoryContextUse | null;
  readonly inferenceCategory: SilanInferenceCategory | null;
  readonly sourceKind: SilanMemorySource["kind"] | null;
  readonly sourceId: string | null;
  readonly sourceRevision: number | null;
  readonly supportingSourceJson: string | null;
  readonly evidenceQuote: string | null;
  readonly referenceKind: SilanMemoryEntryReference["kind"] | null;
  readonly referenceId: string | null;
  readonly referenceRevision: number | null;
  readonly validFrom: string;
  readonly validUntil: string | null;
  readonly expiresAt: string | null;
  readonly supersededBy: string | null;
  readonly conflictWithId: string | null;
  readonly consolidationBatchId: string | null;
  readonly hitCount: number;
  readonly lastUsedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

interface SuppressionRow {
  readonly environmentId: string;
  readonly ownerScope: string;
  readonly scopeKind: SilanMemorySuppressionScopeKind;
  readonly scopeId: string;
  readonly ruleKey: string;
  readonly mode: SilanMemorySuppressionMode;
  readonly evidenceCutoffSequence: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

function scopeFromRow(row: EntryRow): SilanMemoryScope {
  switch (row.scopeKind) {
    case "global":
      return { kind: "global" };
    case "space":
      return { kind: "space", spaceId: SilanSpaceId.make(row.spaceId!) };
    case "conversation":
      return {
        kind: "conversation",
        conversationId: SilanConversationId.make(row.conversationId!),
        ...(row.spaceId === null ? {} : { spaceId: SilanSpaceId.make(row.spaceId) }),
      };
    case "bot":
      return { kind: "bot", botId: SilanBotId.make(row.botId!) };
    case "botInSpace":
      return {
        kind: "botInSpace",
        botId: SilanBotId.make(row.botId!),
        spaceId: SilanSpaceId.make(row.spaceId!),
      };
  }
}

function authorFromRow(row: EntryRow): SilanMemoryAuthor {
  switch (row.authorKind) {
    case "user":
      return { kind: "user", principalId: SilanPrincipalId.make(row.authorId!) };
    case "silan":
      return { kind: "silan" };
    case "bot":
      return {
        kind: "bot",
        botId: SilanBotId.make(row.authorId!),
        ...(row.authorThreadId === null
          ? {}
          : { sourceThreadId: ThreadId.make(row.authorThreadId) }),
      };
    case "system":
      return { kind: "system" };
  }
}

function entryFromRow(row: EntryRow): SilanMemoryEntry {
  const tags = row.tagsJson === null ? undefined : decodeTags(row.tagsJson);
  const supportingSources =
    row.supportingSourceJson === null ? undefined : decodeSources(row.supportingSourceJson);
  return decodeEntry({
    id: SilanMemoryId.make(row.id),
    lineageId: SilanMemoryId.make(row.lineageId),
    environmentId: EnvironmentId.make(row.environmentId),
    ownerScope: SilanScopeId.make(row.ownerScope),
    revision: SilanRevision.make(row.revision),
    scope: scopeFromRow(row),
    conversationId:
      row.conversationId === null ? null : SilanConversationId.make(row.conversationId),
    kind: row.kind,
    origin: row.origin,
    author: authorFromRow(row),
    status: row.status,
    sensitivity: row.sensitivity,
    confirmed: row.confirmed === 1,
    pinned: row.pinned === 1,
    summary: row.summary,
    body: row.body,
    ...(tags && tags.length > 0 ? { tags } : {}),
    ...(row.ruleKey !== null ? { ruleKey: row.ruleKey } : {}),
    ...(row.ruleValue !== null ? { ruleValue: row.ruleValue } : {}),
    ...(row.contextUse !== null ? { contextUse: row.contextUse } : {}),
    ...(row.inferenceCategory !== null ? { inferenceCategory: row.inferenceCategory } : {}),
    source:
      row.sourceKind !== null && row.sourceId !== null && row.sourceRevision !== null
        ? {
            kind: row.sourceKind,
            id: row.sourceId,
            revision: SilanRevision.make(row.sourceRevision),
          }
        : null,
    ...(supportingSources && supportingSources.length > 0 ? { supportingSources } : {}),
    evidenceQuote: row.evidenceQuote,
    reference:
      row.referenceKind !== null && row.referenceId !== null && row.referenceRevision !== null
        ? {
            kind: row.referenceKind,
            id: row.referenceId,
            revision: SilanRevision.make(row.referenceRevision),
          }
        : null,
    validFrom: IsoDateTime.make(row.validFrom),
    validUntil: row.validUntil === null ? null : IsoDateTime.make(row.validUntil),
    expiresAt: row.expiresAt === null ? null : IsoDateTime.make(row.expiresAt),
    supersededBy: row.supersededBy === null ? null : SilanMemoryId.make(row.supersededBy),
    conflictWithId: row.conflictWithId === null ? null : SilanMemoryId.make(row.conflictWithId),
    consolidationBatchId: row.consolidationBatchId,
    hitCount: row.hitCount,
    lastUsedAt: row.lastUsedAt === null ? null : IsoDateTime.make(row.lastUsedAt),
    createdAt: IsoDateTime.make(row.createdAt),
    updatedAt: IsoDateTime.make(row.updatedAt),
  });
}

function decomposeScope(
  scope: SilanMemoryScope,
  fallbackConversationId: SilanConversationId | null,
): {
  readonly scopeKind: SilanMemoryScopeKind;
  readonly spaceId: SilanSpaceId | null;
  readonly conversationId: SilanConversationId | null;
  readonly botId: SilanBotId | null;
} {
  switch (scope.kind) {
    case "global":
      return {
        scopeKind: "global",
        spaceId: null,
        conversationId: fallbackConversationId,
        botId: null,
      };
    case "space":
      return {
        scopeKind: "space",
        spaceId: scope.spaceId,
        conversationId: fallbackConversationId,
        botId: null,
      };
    case "conversation":
      return {
        scopeKind: "conversation",
        spaceId: scope.spaceId ?? null,
        conversationId: scope.conversationId,
        botId: null,
      };
    case "bot":
      return {
        scopeKind: "bot",
        spaceId: null,
        conversationId: fallbackConversationId,
        botId: scope.botId,
      };
    case "botInSpace":
      return {
        scopeKind: "botInSpace",
        spaceId: scope.spaceId,
        conversationId: fallbackConversationId,
        botId: scope.botId,
      };
  }
}

function decomposeAuthor(author: SilanMemoryAuthor): {
  readonly authorKind: SilanMemoryAuthor["kind"];
  readonly authorId: string | null;
  readonly authorThreadId: string | null;
} {
  switch (author.kind) {
    case "user":
      return { authorKind: "user", authorId: author.principalId, authorThreadId: null };
    case "silan":
      return { authorKind: "silan", authorId: null, authorThreadId: null };
    case "bot":
      return {
        authorKind: "bot",
        authorId: author.botId,
        authorThreadId: author.sourceThreadId ?? null,
      };
    case "system":
      return { authorKind: "system", authorId: null, authorThreadId: null };
  }
}

function normalizeEvidenceQuote(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length <= SILAN_MEMORY_EVIDENCE_QUOTE_MAX_LENGTH) return trimmed;
  return summarizeSilanMemoryBody(trimmed, SILAN_MEMORY_EVIDENCE_QUOTE_MAX_LENGTH);
}

function sameScope(a: SilanMemoryScope, b: SilanMemoryScope): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case "global":
      return true;
    case "space":
      return b.kind === "space" && a.spaceId === b.spaceId;
    case "conversation":
      return (
        b.kind === "conversation" &&
        a.conversationId === b.conversationId &&
        (a.spaceId ?? null) === (b.spaceId ?? null)
      );
    case "bot":
      return b.kind === "bot" && a.botId === b.botId;
    case "botInSpace":
      return b.kind === "botInSpace" && a.botId === b.botId && a.spaceId === b.spaceId;
  }
}

function validateKindAndRule(
  kind: SilanMemoryEntryKind,
  ruleKey: SilanWorkingRuleKey | undefined,
  ruleValue: SilanWorkingRuleValue | undefined,
): boolean {
  if (kind === "workingRule") {
    return (
      ruleKey !== undefined && ruleValue !== undefined && isWorkingRuleValue(ruleKey, ruleValue)
    );
  }
  return ruleKey === undefined && ruleValue === undefined;
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;

  const columns = sql`
    e.position,
    e.environment_id AS environmentId,
    e.owner_scope AS ownerScope,
    e.memory_id AS id,
    e.lineage_id AS lineageId,
    e.revision,
    e.scope_kind AS scopeKind,
    e.space_id AS spaceId,
    e.conversation_id AS conversationId,
    e.bot_id AS botId,
    e.kind,
    e.origin,
    e.author_kind AS authorKind,
    e.author_id AS authorId,
    e.author_thread_id AS authorThreadId,
    e.status,
    e.sensitivity,
    e.confirmed,
    e.pinned,
    e.summary,
    e.body,
    e.tags_json AS tagsJson,
    e.rule_key AS ruleKey,
    e.rule_value AS ruleValue,
    e.context_use AS contextUse,
    e.inference_category AS inferenceCategory,
    e.source_kind AS sourceKind,
    e.source_id AS sourceId,
    e.source_revision AS sourceRevision,
    e.supporting_source_json AS supportingSourceJson,
    e.evidence_quote AS evidenceQuote,
    e.reference_kind AS referenceKind,
    e.reference_id AS referenceId,
    e.reference_revision AS referenceRevision,
    e.valid_from AS validFrom,
    e.valid_until AS validUntil,
    e.expires_at AS expiresAt,
    e.superseded_by AS supersededBy,
    e.conflict_with_id AS conflictWithId,
    e.consolidation_batch_id AS consolidationBatchId,
    e.hit_count AS hitCount,
    e.last_used_at AS lastUsedAt,
    e.created_at AS createdAt,
    e.updated_at AS updatedAt
  `;

  const scoped = (owner: SilanMemoryOwner) => sql`
    environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
  `;

  // Internal FTS sync helper shares the caller's span to avoid per-row tracing churn.
  const upsertFts = Effect.fnUntraced(function* (position: number, entry: SilanMemoryEntry) {
    yield* sql`DELETE FROM silan_memory_entry_fts WHERE rowid = ${position}`;
    if (entry.status !== "active" || entry.kind === "workingRule") return;
    const scopeCols = decomposeScope(entry.scope, entry.conversationId);
    const bodyText =
      entry.tags && entry.tags.length > 0 ? `${entry.body} ${entry.tags.join(" ")}` : entry.body;
    yield* sql`
      INSERT INTO silan_memory_entry_fts (
        rowid, tokens, summary_tokens, environment_id, owner_scope, memory_id,
        scope_kind, space_id, conversation_id, bot_id, kind, origin, sensitivity, updated_at
      ) VALUES (
        ${position},
        ${silanFtsTerms(bodyText).join(" ")},
        ${silanFtsTerms(entry.summary).join(" ")},
        ${entry.environmentId},
        ${entry.ownerScope},
        ${entry.id},
        ${scopeCols.scopeKind},
        ${scopeCols.spaceId},
        ${scopeCols.conversationId},
        ${scopeCols.botId},
        ${entry.kind},
        ${entry.origin},
        ${entry.sensitivity},
        ${entry.updatedAt}
      )
    `;
  }, Effect.orDie);

  const removeFts = Effect.fnUntraced(function* (position: number) {
    yield* sql`DELETE FROM silan_memory_entry_fts WHERE rowid = ${position}`;
  }, Effect.orDie);

  const countPinnedInBucket = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    scope: SilanMemoryScope,
    excludeMemoryId?: SilanMemoryId,
  ) {
    const scopeCols = decomposeScope(scope, null);
    const [row] = yield* sql<{ readonly count: number }>`
      SELECT count(*) AS count
      FROM silan_memory_entries
      WHERE ${scoped(owner)}
        AND status = 'active'
        AND pinned = 1
        AND scope_kind = ${scopeCols.scopeKind}
        AND (${scopeCols.spaceId === null ? sql`space_id IS NULL` : sql`space_id = ${scopeCols.spaceId}`})
        AND (${scopeCols.botId === null ? sql`bot_id IS NULL` : sql`bot_id = ${scopeCols.botId}`})
        ${excludeMemoryId === undefined ? sql`` : sql`AND memory_id <> ${excludeMemoryId}`}
    `.pipe(Effect.orDie);
    return row?.count ?? 0;
  });

  const insertEntryRow = Effect.fnUntraced(function* (entry: SilanMemoryEntry) {
    const scopeCols = decomposeScope(entry.scope, entry.conversationId);
    const authorCols = decomposeAuthor(entry.author);
    const [inserted] = yield* sql<{ readonly position: number }>`
      INSERT INTO silan_memory_entries (
        environment_id, owner_scope, memory_id, lineage_id, revision,
        scope_kind, space_id, conversation_id, bot_id,
        kind, origin, author_kind, author_id, author_thread_id,
        status, sensitivity, confirmed, pinned,
        summary, body, tags_json, rule_key, rule_value, context_use, inference_category,
        source_kind, source_id, source_revision, supporting_source_json, evidence_quote,
        reference_kind, reference_id, reference_revision,
        valid_from, valid_until, expires_at, superseded_by,
        conflict_with_id, consolidation_batch_id, hit_count, last_used_at,
        created_at, updated_at
      ) VALUES (
        ${entry.environmentId}, ${entry.ownerScope}, ${entry.id}, ${entry.lineageId}, ${entry.revision},
        ${scopeCols.scopeKind}, ${scopeCols.spaceId}, ${scopeCols.conversationId}, ${scopeCols.botId},
        ${entry.kind}, ${entry.origin}, ${authorCols.authorKind}, ${authorCols.authorId}, ${authorCols.authorThreadId},
        ${entry.status}, ${entry.sensitivity}, ${Number(entry.confirmed)}, ${Number(entry.pinned)},
        ${entry.summary}, ${entry.body},
        ${entry.tags && entry.tags.length > 0 ? encodeTags(entry.tags) : null},
        ${entry.ruleKey ?? null}, ${entry.ruleValue ?? null}, ${entry.contextUse ?? null},
        ${entry.inferenceCategory ?? null},
        ${entry.source?.kind ?? null}, ${entry.source?.id ?? null}, ${entry.source?.revision ?? null},
        ${entry.supportingSources && entry.supportingSources.length > 0 ? encodeSources(entry.supportingSources) : null},
        ${entry.evidenceQuote},
        ${entry.reference?.kind ?? null}, ${entry.reference?.id ?? null}, ${entry.reference?.revision ?? null},
        ${entry.validFrom}, ${entry.validUntil}, ${entry.expiresAt}, ${entry.supersededBy},
        ${entry.conflictWithId}, ${entry.consolidationBatchId}, ${entry.hitCount}, ${entry.lastUsedAt},
        ${entry.createdAt}, ${entry.updatedAt}
      ) RETURNING position
    `.pipe(Effect.orDie);
    if (!inserted) return yield* Effect.die("Silan memory entry insert returned no position.");
    yield* upsertFts(inserted.position, entry);
    return inserted.position;
  });

  const loadCurrentRow = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    memoryId: SilanMemoryId,
  ) {
    const [row] = yield* sql<EntryRow>`
      SELECT ${columns} FROM silan_memory_entries e
      WHERE e.environment_id = ${owner.environmentId} AND e.owner_scope = ${owner.ownerScope}
        AND e.memory_id = ${memoryId}
      LIMIT 1
    `.pipe(Effect.orDie);
    return row;
  });

  const requireMutableRow = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    memoryId: SilanMemoryId,
    expectedRevision: SilanRevision,
  ) {
    const row = yield* loadCurrentRow(owner, memoryId);
    if (!row) return yield* new SilanMemoryStoreError({ reason: "notFound" });
    if (row.revision !== expectedRevision || row.status === "superseded") {
      return yield* new SilanMemoryStoreError({ reason: "revisionConflict" });
    }
    return row;
  });

  const loadBotMemberSpaces = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    botId: SilanBotId,
  ) {
    const rows = yield* sql<{ readonly spaceId: string }>`
      SELECT space_id AS spaceId
      FROM silan_space_bot_memberships
      WHERE ${scoped(owner)} AND bot_id = ${botId}
    `.pipe(Effect.orDie);
    return new Set(rows.map((row) => SilanSpaceId.make(row.spaceId)));
  });

  const enrichActor = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    actor: SilanMemoryAccessActor,
  ): Effect.fn.Return<SilanMemoryAccessActor> {
    if (actor.kind !== "bot" || actor.memberSpaceIds !== undefined) {
      return actor;
    }
    const memberSpaceIds = yield* loadBotMemberSpaces(owner, actor.botId);
    return { ...actor, memberSpaceIds };
  });

  const get = Effect.fn("SilanMemoryStore.get")(function* (
    owner: SilanMemoryOwner,
    memoryId: SilanMemoryId,
  ) {
    const row = yield* loadCurrentRow(owner, memoryId);
    return row ? entryFromRow(row) : null;
  });

  const list = Effect.fn("SilanMemoryStore.list")(function* (
    owner: SilanMemoryOwner,
    input: SilanListMemoryEntriesInput = {},
  ) {
    const limit = Math.min(Math.max(1, input.limit ?? DEFAULT_PAGE_SIZE), MAX_PAGE_SIZE);
    const statuses = input.statuses;
    const kinds = input.kinds;
    const sensitivities = input.sensitivities;
    const rows = yield* sql<EntryRow>`
      SELECT ${columns} FROM silan_memory_entries e
      WHERE e.environment_id = ${owner.environmentId} AND e.owner_scope = ${owner.ownerScope}
        ${input.scopeKind === undefined ? sql`` : sql`AND e.scope_kind = ${input.scopeKind}`}
        ${input.spaceId === undefined ? sql`` : sql`AND e.space_id = ${input.spaceId}`}
        ${input.conversationId === undefined ? sql`` : sql`AND e.conversation_id = ${input.conversationId}`}
        ${input.botId === undefined ? sql`` : sql`AND e.bot_id = ${input.botId}`}
        ${
          statuses && statuses.length > 0
            ? sql`AND e.status IN ${sql.in(statuses)}`
            : input.includeSuperseded
              ? sql``
              : sql`AND e.status <> 'superseded'`
        }
        ${kinds && kinds.length > 0 ? sql`AND e.kind IN ${sql.in(kinds)}` : sql``}
        ${sensitivities && sensitivities.length > 0 ? sql`AND e.sensitivity IN ${sql.in(sensitivities)}` : sql``}
        ${input.pinned === undefined ? sql`` : sql`AND e.pinned = ${Number(input.pinned)}`}
        ${input.before === undefined ? sql`` : sql`AND e.position < ${input.before}`}
      ORDER BY e.position DESC
      LIMIT ${limit + 1}
    `.pipe(Effect.orDie);
    const page = rows.slice(0, limit);
    return {
      entries: page.map(entryFromRow),
      nextCursor: rows.length > limit ? (page.at(-1)?.position ?? null) : null,
    };
  });

  const listLineage = Effect.fn("SilanMemoryStore.listLineage")(function* (
    owner: SilanMemoryOwner,
    lineageId: SilanMemoryId,
  ) {
    const rows = yield* sql<EntryRow>`
      SELECT ${columns} FROM silan_memory_entries e
      WHERE e.environment_id = ${owner.environmentId} AND e.owner_scope = ${owner.ownerScope}
        AND e.lineage_id = ${lineageId}
      ORDER BY e.revision ASC, e.position ASC
    `.pipe(Effect.orDie);
    return rows.map(entryFromRow);
  });

  const search = Effect.fn("SilanMemoryStore.search")(function* (
    owner: SilanMemoryOwner,
    input: SilanSearchMemoryEntriesInput,
  ) {
    const literal = silanFtsLiteralQuery(input.query);
    if (!literal) return [] as ReadonlyArray<SilanMemoryEntry>;
    const now = DateTime.formatIso(yield* DateTime.now);
    const limit = Math.min(Math.max(1, input.limit ?? DEFAULT_PAGE_SIZE), MAX_SEARCH_LIMIT);
    const actor = input.actor ? yield* enrichActor(owner, input.actor) : undefined;
    const candidateLimit = actor ? Math.min(limit * 4, MAX_PAGE_SIZE) : limit;
    const rows = yield* sql<EntryRow>`
      SELECT ${columns}
      FROM silan_memory_entry_fts fts
      JOIN silan_memory_entries e ON e.position = fts.rowid
      WHERE silan_memory_entry_fts MATCH ${literal.match}
        AND e.environment_id = ${owner.environmentId}
        AND e.owner_scope = ${owner.ownerScope}
        AND e.status = 'active'
        AND (e.expires_at IS NULL OR e.expires_at > ${now})
        ${input.scopeKind === undefined ? sql`` : sql`AND e.scope_kind = ${input.scopeKind}`}
        ${input.spaceId === undefined ? sql`` : sql`AND e.space_id = ${input.spaceId}`}
        ${input.botId === undefined ? sql`` : sql`AND e.bot_id = ${input.botId}`}
        ${input.kinds && input.kinds.length > 0 ? sql`AND e.kind IN ${sql.in(input.kinds)}` : sql``}
      ORDER BY bm25(silan_memory_entry_fts, 1.0, 2.0) ASC, e.updated_at DESC, e.position DESC
      LIMIT ${candidateLimit}
    `.pipe(Effect.orDie);
    const decoded = rows.map(entryFromRow);
    if (!actor) return decoded.slice(0, limit);
    return decoded
      .filter((entry) => canAccessMemory(entry, actor, { now }).allowed)
      .slice(0, limit);
  });

  const record = Effect.fn("SilanMemoryStore.record")(
    function* (owner: SilanMemoryOwner, input: SilanRecordMemoryEntryInput) {
      const body = input.body.trim();
      if (body.length === 0 || body.length > SILAN_MEMORY_BODY_MAX_LENGTH) {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
      }
      if (!validateKindAndRule(input.kind, input.ruleKey, input.ruleValue)) {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
      }
      const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
      const id = input.id ?? SilanMemoryId.make(yield* random.uuidV4());
      const sensitivity = deriveSilanMemorySensitivity({
        kind: input.kind,
        origin: input.origin,
        inferenceCategory: input.inferenceCategory,
        sensitivity: input.sensitivity,
      });

      const existing = yield* loadCurrentRow(owner, id);
      if (existing) {
        const current = entryFromRow(existing);
        const matches =
          current.body === body &&
          current.kind === input.kind &&
          current.origin === input.origin &&
          current.sensitivity === sensitivity &&
          current.ruleKey === input.ruleKey &&
          current.ruleValue === input.ruleValue &&
          current.inferenceCategory === input.inferenceCategory &&
          sameScope(current.scope, input.scope);
        if (matches) return current;
        return yield* new SilanMemoryStoreError({ reason: "conflict" });
      }

      const status: SilanMemoryStatus =
        input.status ??
        (input.origin === "userStated" || input.origin === "consolidated" ? "active" : "candidate");
      const pinned = Boolean(input.pinned);
      if (pinned) {
        if (status !== "active") {
          return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
        }
        const pinnedCount = yield* countPinnedInBucket(owner, input.scope);
        if (pinnedCount >= SILAN_MEMORY_PINNED_LIMIT) {
          return yield* new SilanMemoryStoreError({ reason: "pinnedLimitReached" });
        }
      }

      const summary = summarizeSilanMemoryBody(input.summary ?? body);
      const entry = decodeEntry({
        id,
        lineageId: id,
        environmentId: owner.environmentId,
        ownerScope: owner.ownerScope,
        revision: SilanRevision.make(1),
        scope: input.scope,
        conversationId:
          input.scope.kind === "conversation"
            ? input.scope.conversationId
            : (input.conversationId ?? null),
        kind: input.kind,
        origin: input.origin,
        author: input.author,
        status,
        sensitivity,
        confirmed: input.confirmed ?? input.origin === "userStated",
        pinned,
        summary,
        body,
        ...(input.tags && input.tags.length > 0 ? { tags: [...input.tags] } : {}),
        ...(input.ruleKey !== undefined ? { ruleKey: input.ruleKey } : {}),
        ...(input.ruleValue !== undefined ? { ruleValue: input.ruleValue } : {}),
        ...(input.contextUse !== undefined ? { contextUse: input.contextUse } : {}),
        ...(input.inferenceCategory !== undefined
          ? { inferenceCategory: input.inferenceCategory }
          : {}),
        source: input.source ?? null,
        ...(input.supportingSources && input.supportingSources.length > 0
          ? { supportingSources: [...input.supportingSources] }
          : {}),
        evidenceQuote: normalizeEvidenceQuote(input.evidenceQuote),
        reference: input.reference ?? null,
        validFrom: IsoDateTime.make(now),
        validUntil: status === "retracted" ? IsoDateTime.make(now) : null,
        expiresAt: input.expiresAt ? IsoDateTime.make(input.expiresAt) : null,
        supersededBy: null,
        conflictWithId: input.conflictWithId ?? null,
        consolidationBatchId: input.consolidationBatchId ?? null,
        hitCount: 0,
        lastUsedAt: null,
        createdAt: IsoDateTime.make(now),
        updatedAt: IsoDateTime.make(now),
      });

      yield* insertEntryRow(entry);
      return entry;
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const revise = Effect.fn("SilanMemoryStore.revise")(
    function* (owner: SilanMemoryOwner, input: SilanReviseMemoryEntryInput) {
      const previousRow = yield* requireMutableRow(owner, input.memoryId, input.expectedRevision);
      if (previousRow.status === "retracted") {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
      }
      const previous = entryFromRow(previousRow);
      const body = input.body.trim();
      if (body.length === 0 || body.length > SILAN_MEMORY_BODY_MAX_LENGTH) {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
      }
      const nextKind = input.kind ?? previous.kind;
      const nextRuleKey =
        input.ruleKey === undefined ? previous.ruleKey : (input.ruleKey ?? undefined);
      const nextRuleValue =
        input.ruleValue === undefined ? previous.ruleValue : (input.ruleValue ?? undefined);
      if (!validateKindAndRule(nextKind, nextRuleKey, nextRuleValue)) {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
      }

      const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
      const nextId = input.nextId ?? SilanMemoryId.make(yield* random.uuidV4());
      const nextScope = input.scope ?? previous.scope;
      const nextOrigin = input.origin ?? previous.origin;
      const nextInferenceCategory =
        input.inferenceCategory === undefined
          ? previous.inferenceCategory
          : (input.inferenceCategory ?? undefined);
      const nextSensitivity = deriveSilanMemorySensitivity({
        kind: nextKind,
        origin: nextOrigin,
        inferenceCategory: nextInferenceCategory,
        sensitivity: input.sensitivity ?? previous.sensitivity,
      });
      const nextStatus: SilanMemoryStatus =
        input.status ?? (previous.status === "paused" ? "paused" : "active");
      const nextPinned = input.pinned ?? (nextStatus === "active" ? previous.pinned : false);
      if (nextPinned) {
        if (nextStatus !== "active") {
          return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
        }
        const pinnedCount = yield* countPinnedInBucket(owner, nextScope, previous.id);
        if (pinnedCount >= SILAN_MEMORY_PINNED_LIMIT) {
          return yield* new SilanMemoryStoreError({ reason: "pinnedLimitReached" });
        }
      }

      const nextTags =
        input.tags === undefined
          ? previous.tags
          : input.tags === null
            ? undefined
            : [...input.tags];
      const nextSupportingSources =
        input.supportingSources === undefined
          ? previous.supportingSources
          : input.supportingSources === null
            ? undefined
            : [...input.supportingSources];
      const nextContextUse =
        input.contextUse === undefined ? previous.contextUse : (input.contextUse ?? undefined);
      const nextEntry = decodeEntry({
        id: nextId,
        lineageId: previous.lineageId,
        environmentId: owner.environmentId,
        ownerScope: owner.ownerScope,
        revision: SilanRevision.make(previous.revision + 1),
        scope: nextScope,
        conversationId:
          nextScope.kind === "conversation" ? nextScope.conversationId : previous.conversationId,
        kind: nextKind,
        origin: nextOrigin,
        author: input.author ?? previous.author,
        status: nextStatus,
        sensitivity: nextSensitivity,
        confirmed: input.confirmed ?? previous.confirmed,
        pinned: nextPinned,
        summary: summarizeSilanMemoryBody(input.summary ?? body),
        body,
        ...(nextTags && nextTags.length > 0 ? { tags: nextTags } : {}),
        ...(nextRuleKey !== undefined ? { ruleKey: nextRuleKey } : {}),
        ...(nextRuleValue !== undefined ? { ruleValue: nextRuleValue } : {}),
        ...(nextContextUse !== undefined ? { contextUse: nextContextUse } : {}),
        ...(nextInferenceCategory !== undefined
          ? { inferenceCategory: nextInferenceCategory }
          : {}),
        source: input.source === undefined ? previous.source : input.source,
        ...(nextSupportingSources && nextSupportingSources.length > 0
          ? { supportingSources: nextSupportingSources }
          : {}),
        evidenceQuote:
          input.evidenceQuote === undefined
            ? previous.evidenceQuote
            : normalizeEvidenceQuote(input.evidenceQuote),
        reference: input.reference === undefined ? previous.reference : input.reference,
        validFrom: IsoDateTime.make(now),
        validUntil: null,
        expiresAt:
          input.expiresAt === undefined
            ? previous.expiresAt
            : input.expiresAt === null
              ? null
              : IsoDateTime.make(input.expiresAt),
        supersededBy: null,
        conflictWithId: null,
        consolidationBatchId: previous.consolidationBatchId,
        hitCount: previous.hitCount,
        lastUsedAt: previous.lastUsedAt,
        createdAt: IsoDateTime.make(now),
        updatedAt: IsoDateTime.make(now),
      });

      yield* insertEntryRow(nextEntry);
      yield* sql`
        UPDATE silan_memory_entries
        SET status = 'superseded', superseded_by = ${nextId}, valid_until = ${now}, updated_at = ${now}, pinned = 0
        WHERE position = ${previousRow.position}
      `.pipe(Effect.orDie);
      if (previousRow.status === "active") {
        yield* removeFts(previousRow.position);
      }
      return nextEntry;
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const confirm = Effect.fn("SilanMemoryStore.confirm")(
    function* (
      owner: SilanMemoryOwner,
      input: {
        readonly memoryId: SilanMemoryId;
        readonly expectedRevision: SilanRevision;
        readonly now?: string | undefined;
      },
    ) {
      const row = yield* requireMutableRow(owner, input.memoryId, input.expectedRevision);
      if (row.status !== "candidate") {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
      }
      const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
      const nextRevision = SilanRevision.make(row.revision + 1);
      yield* sql`
        UPDATE silan_memory_entries
        SET status = 'active', confirmed = 1, revision = ${nextRevision}, updated_at = ${now}
        WHERE position = ${row.position}
      `.pipe(Effect.orDie);
      const updated = entryFromRow({
        ...row,
        status: "active",
        confirmed: 1,
        revision: nextRevision,
        updatedAt: now,
      });
      yield* upsertFts(row.position, updated);
      return updated;
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const pause = Effect.fn("SilanMemoryStore.pause")(
    function* (
      owner: SilanMemoryOwner,
      input: {
        readonly memoryId: SilanMemoryId;
        readonly expectedRevision: SilanRevision;
        readonly now?: string | undefined;
      },
    ) {
      const row = yield* requireMutableRow(owner, input.memoryId, input.expectedRevision);
      if (row.status !== "active") {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
      }
      const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
      const nextRevision = SilanRevision.make(row.revision + 1);
      yield* sql`
        UPDATE silan_memory_entries
        SET status = 'paused', revision = ${nextRevision}, updated_at = ${now}
        WHERE position = ${row.position}
      `.pipe(Effect.orDie);
      yield* removeFts(row.position);
      return entryFromRow({
        ...row,
        status: "paused",
        revision: nextRevision,
        updatedAt: now,
      });
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const resume = Effect.fn("SilanMemoryStore.resume")(
    function* (
      owner: SilanMemoryOwner,
      input: {
        readonly memoryId: SilanMemoryId;
        readonly expectedRevision: SilanRevision;
        readonly now?: string | undefined;
      },
    ) {
      const row = yield* requireMutableRow(owner, input.memoryId, input.expectedRevision);
      const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
      if (row.status !== "paused" || (row.expiresAt !== null && row.expiresAt <= now)) {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
      }
      const nextRevision = SilanRevision.make(row.revision + 1);
      yield* sql`
        UPDATE silan_memory_entries
        SET status = 'active', revision = ${nextRevision}, updated_at = ${now}
        WHERE position = ${row.position}
      `.pipe(Effect.orDie);
      const updated = entryFromRow({
        ...row,
        status: "active",
        revision: nextRevision,
        updatedAt: now,
      });
      yield* upsertFts(row.position, updated);
      return updated;
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const retract = Effect.fn("SilanMemoryStore.retract")(
    function* (
      owner: SilanMemoryOwner,
      input: {
        readonly memoryId: SilanMemoryId;
        readonly expectedRevision: SilanRevision;
        readonly now?: string | undefined;
      },
    ) {
      const row = yield* requireMutableRow(owner, input.memoryId, input.expectedRevision);
      if (row.status === "retracted") {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
      }
      const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
      const nextRevision = SilanRevision.make(row.revision + 1);
      yield* sql`
        UPDATE silan_memory_entries
        SET status = 'retracted', pinned = 0, valid_until = ${now}, revision = ${nextRevision}, updated_at = ${now}
        WHERE position = ${row.position}
      `.pipe(Effect.orDie);
      yield* removeFts(row.position);
      return entryFromRow({
        ...row,
        status: "retracted",
        pinned: 0,
        validUntil: now,
        revision: nextRevision,
        updatedAt: now,
      });
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const setPinned = Effect.fn("SilanMemoryStore.setPinned")(
    function* (
      owner: SilanMemoryOwner,
      input: {
        readonly memoryId: SilanMemoryId;
        readonly expectedRevision: SilanRevision;
        readonly pinned: boolean;
        readonly now?: string | undefined;
      },
    ) {
      const row = yield* requireMutableRow(owner, input.memoryId, input.expectedRevision);
      if (row.status !== "active") {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
      }
      if (input.pinned && row.pinned === 0) {
        const pinnedCount = yield* countPinnedInBucket(
          owner,
          scopeFromRow(row),
          SilanMemoryId.make(row.id),
        );
        if (pinnedCount >= SILAN_MEMORY_PINNED_LIMIT) {
          return yield* new SilanMemoryStoreError({ reason: "pinnedLimitReached" });
        }
      }
      const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
      const nextRevision = SilanRevision.make(row.revision + 1);
      const pinnedInt = Number(input.pinned);
      yield* sql`
        UPDATE silan_memory_entries
        SET pinned = ${pinnedInt}, revision = ${nextRevision}, updated_at = ${now}
        WHERE position = ${row.position}
      `.pipe(Effect.orDie);
      return entryFromRow({
        ...row,
        pinned: pinnedInt,
        revision: nextRevision,
        updatedAt: now,
      });
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const setScope = Effect.fn("SilanMemoryStore.setScope")(
    function* (
      owner: SilanMemoryOwner,
      input: {
        readonly memoryId: SilanMemoryId;
        readonly expectedRevision: SilanRevision;
        readonly scope: SilanMemoryScope;
        readonly now?: string | undefined;
      },
    ) {
      const row = yield* requireMutableRow(owner, input.memoryId, input.expectedRevision);
      if (row.status !== "active" && row.status !== "paused") {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
      }
      const scopeCols = decomposeScope(
        input.scope,
        row.conversationId === null ? null : SilanConversationId.make(row.conversationId),
      );
      if (row.pinned === 1) {
        const pinnedCount = yield* countPinnedInBucket(
          owner,
          input.scope,
          SilanMemoryId.make(row.id),
        );
        if (pinnedCount >= SILAN_MEMORY_PINNED_LIMIT) {
          return yield* new SilanMemoryStoreError({ reason: "pinnedLimitReached" });
        }
      }
      const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
      const nextRevision = SilanRevision.make(row.revision + 1);
      yield* sql`
        UPDATE silan_memory_entries
        SET
          scope_kind = ${scopeCols.scopeKind},
          space_id = ${scopeCols.spaceId},
          conversation_id = ${scopeCols.conversationId},
          bot_id = ${scopeCols.botId},
          revision = ${nextRevision},
          updated_at = ${now}
        WHERE position = ${row.position}
      `.pipe(Effect.orDie);
      const updated = entryFromRow({
        ...row,
        scopeKind: scopeCols.scopeKind,
        spaceId: scopeCols.spaceId,
        conversationId: scopeCols.conversationId,
        botId: scopeCols.botId,
        revision: nextRevision,
        updatedAt: now,
      });
      yield* upsertFts(row.position, updated);
      return updated;
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const deleteLineageRows = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    lineageId: SilanMemoryId,
  ) {
    const lineageRows = yield* sql<{ readonly position: number; readonly memoryId: string }>`
      SELECT position, memory_id AS memoryId
      FROM silan_memory_entries
      WHERE ${scoped(owner)} AND lineage_id = ${lineageId}
    `;
    if (lineageRows.length === 0) return 0;
    const positions = lineageRows.map((row) => row.position);
    const memoryIds = lineageRows.map((row) => row.memoryId);
    yield* sql`
      DELETE FROM silan_memory_entry_fts WHERE rowid IN ${sql.in(positions)}
    `;
    yield* sql`
      DELETE FROM silan_fork_memories
      WHERE ${scoped(owner)} AND memory_id IN ${sql.in(memoryIds)}
    `;
    yield* sql`
      DELETE FROM silan_memory_embeddings
      WHERE ${scoped(owner)} AND memory_id IN ${sql.in(memoryIds)}
    `;
    yield* sql`
      UPDATE silan_memory_entries
      SET superseded_by = NULL
      WHERE ${scoped(owner)} AND lineage_id = ${lineageId}
    `;
    yield* sql`
      DELETE FROM silan_memory_entries
      WHERE ${scoped(owner)} AND lineage_id = ${lineageId}
    `;
    return lineageRows.length;
  }, Effect.orDie);

  const forget = Effect.fn("SilanMemoryStore.forget")(
    function* (
      owner: SilanMemoryOwner,
      input: {
        readonly memoryId: SilanMemoryId;
        readonly expectedRevision?: SilanRevision | undefined;
      },
    ) {
      const row =
        input.expectedRevision !== undefined
          ? yield* requireMutableRow(owner, input.memoryId, input.expectedRevision)
          : yield* loadCurrentRow(owner, input.memoryId);
      if (!row) return yield* new SilanMemoryStoreError({ reason: "notFound" });
      const lineageId = SilanMemoryId.make(row.lineageId);
      const [pragma] = yield* sql<{ secure_delete: number }>`PRAGMA secure_delete`.pipe(
        Effect.orDie,
      );
      const deletedCount = yield* Effect.acquireUseRelease(
        sql`PRAGMA secure_delete = ON`.pipe(Effect.orDie),
        () => deleteLineageRows(owner, lineageId),
        () =>
          pragma?.secure_delete === 1
            ? Effect.void
            : (pragma?.secure_delete === 2
                ? sql`PRAGMA secure_delete = FAST`
                : sql`PRAGMA secure_delete = OFF`
              ).pipe(Effect.orDie),
      );
      return { lineageId, deletedCount };
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const upsertSuppression = Effect.fn("SilanMemoryStore.upsertSuppression")(function* (
    owner: SilanMemoryOwner,
    input: SilanUpsertSuppressionInput,
  ) {
    const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      INSERT INTO silan_memory_suppressions (
        environment_id, owner_scope, scope_kind, scope_id, rule_key,
        mode, evidence_cutoff_sequence, created_at, updated_at
      ) VALUES (
        ${owner.environmentId}, ${owner.ownerScope}, ${input.scopeKind}, ${input.scopeId},
        ${input.ruleKey}, ${input.mode}, ${input.evidenceCutoffSequence}, ${now}, ${now}
      )
      ON CONFLICT DO UPDATE SET
        mode = CASE WHEN mode = 'block' THEN mode ELSE excluded.mode END,
        evidence_cutoff_sequence = max(evidence_cutoff_sequence, excluded.evidence_cutoff_sequence),
        updated_at = excluded.updated_at
    `.pipe(Effect.orDie);
    const [row] = yield* sql<SuppressionRow>`
      SELECT
        environment_id AS environmentId,
        owner_scope AS ownerScope,
        scope_kind AS scopeKind,
        scope_id AS scopeId,
        rule_key AS ruleKey,
        mode,
        evidence_cutoff_sequence AS evidenceCutoffSequence,
        created_at AS createdAt,
        updated_at AS updatedAt
      FROM silan_memory_suppressions
      WHERE ${scoped(owner)}
        AND scope_kind = ${input.scopeKind}
        AND scope_id = ${input.scopeId}
        AND rule_key = ${input.ruleKey}
    `.pipe(Effect.orDie);
    if (!row) return yield* Effect.die("Silan memory suppression upsert returned no row.");
    return decodeSuppression(row);
  });

  const unblockSuppression = Effect.fn("SilanMemoryStore.unblockSuppression")(function* (
    owner: SilanMemoryOwner,
    input: {
      readonly scopeKind: SilanMemorySuppressionScopeKind;
      readonly scopeId: string;
      readonly ruleKey: string;
      readonly evidenceCutoffSequence: number;
      readonly now?: string | undefined;
    },
  ) {
    const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
    const changed = yield* sql`
      UPDATE silan_memory_suppressions
      SET mode = 'ignoreEarlier', evidence_cutoff_sequence = ${input.evidenceCutoffSequence}, updated_at = ${now}
      WHERE ${scoped(owner)}
        AND scope_kind = ${input.scopeKind}
        AND scope_id = ${input.scopeId}
        AND rule_key = ${input.ruleKey}
        AND mode = 'block'
      RETURNING rule_key
    `.pipe(Effect.orDie);
    return changed.length > 0;
  });

  const listSuppressions = Effect.fn("SilanMemoryStore.listSuppressions")(function* (
    owner: SilanMemoryOwner,
    filter?: {
      readonly scopeKind?: SilanMemorySuppressionScopeKind | undefined;
      readonly mode?: SilanMemorySuppressionMode | undefined;
    },
  ) {
    const rows = yield* sql<SuppressionRow>`
      SELECT
        environment_id AS environmentId,
        owner_scope AS ownerScope,
        scope_kind AS scopeKind,
        scope_id AS scopeId,
        rule_key AS ruleKey,
        mode,
        evidence_cutoff_sequence AS evidenceCutoffSequence,
        created_at AS createdAt,
        updated_at AS updatedAt
      FROM silan_memory_suppressions
      WHERE ${scoped(owner)}
        ${filter?.scopeKind === undefined ? sql`` : sql`AND scope_kind = ${filter.scopeKind}`}
        ${filter?.mode === undefined ? sql`` : sql`AND mode = ${filter.mode}`}
      ORDER BY updated_at DESC, rule_key ASC
    `.pipe(Effect.orDie);
    return rows.map((row) => decodeSuppression(row));
  });

  const canAccess = Effect.fn("SilanMemoryStore.canAccess")(function* (
    owner: SilanMemoryOwner,
    memoryId: SilanMemoryId,
    actor: SilanMemoryAccessActor,
    options?: SilanMemoryAccessOptions,
  ) {
    const row = yield* loadCurrentRow(owner, memoryId);
    if (!row) return yield* new SilanMemoryStoreError({ reason: "notFound" });
    const now = options?.now ?? DateTime.formatIso(yield* DateTime.now);
    const enrichedActor = yield* enrichActor(owner, actor);
    return canAccessMemory(entryFromRow(row), enrichedActor, { ...options, now });
  });

  const spaceExists = Effect.fnUntraced(function* (owner: SilanMemoryOwner, spaceId: string) {
    const [row] = yield* sql<{ readonly present: number }>`
      SELECT 1 AS present FROM silan_spaces
      WHERE ${scoped(owner)} AND space_id = ${spaceId}
      LIMIT 1
    `.pipe(Effect.orDie);
    return row !== undefined;
  });

  const readExperienceExcerpt = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    experienceId: string,
    experienceRevision: number,
  ) {
    const [row] = yield* sql<{ readonly content: string }>`
      SELECT content FROM silan_experiences
      WHERE ${scoped(owner)} AND experience_id = ${experienceId} AND revision = ${experienceRevision}
      LIMIT 1
    `.pipe(Effect.orDie);
    return row ? normalizeEvidenceQuote(row.content.slice(0, 240)) : null;
  });

  const syncLegacyMemoryInsert = Effect.fn("SilanMemoryStore.syncLegacyMemoryInsert")(function* (
    entry: SilanMemory,
    lineageId: SilanMemoryId,
    options?: { readonly previousMemoryId?: SilanMemoryId | undefined },
  ) {
    const owner: SilanMemoryOwner = {
      environmentId: entry.environmentId,
      ownerScope: entry.ownerScope,
    };
    const kind: SilanMemoryEntryKind = entry.kind === "practical" ? "fact" : entry.kind;
    const promotesToSpace =
      (entry.reference?.kind === "space" || entry.reference?.kind === "matter") &&
      (yield* spaceExists(owner, entry.reference.id));
    const scope: SilanMemoryScope = promotesToSpace
      ? { kind: "space", spaceId: SilanSpaceId.make(entry.reference!.id) }
      : { kind: "global" };
    const reference: SilanMemoryEntryReference | null = promotesToSpace
      ? null
      : entry.reference === null
        ? null
        : {
            kind: entry.reference.kind,
            id: entry.reference.id,
            revision: entry.reference.revision,
          };
    const evidenceQuote = entry.source
      ? yield* readExperienceExcerpt(
          owner,
          entry.source.experienceId,
          entry.source.experienceRevision,
        )
      : null;
    const unified = decodeEntry({
      id: entry.id,
      lineageId,
      environmentId: entry.environmentId,
      ownerScope: entry.ownerScope,
      revision: entry.revision,
      scope,
      conversationId: entry.conversationId,
      kind,
      origin: entry.origin,
      author:
        entry.authorPrincipalId === "silan"
          ? { kind: "silan" }
          : { kind: "user", principalId: entry.authorPrincipalId },
      status: entry.status,
      sensitivity: deriveSilanMemorySensitivity({ kind, origin: entry.origin }),
      confirmed:
        entry.origin === "userStated" || entry.status === "active" || entry.status === "paused",
      pinned: false,
      summary: summarizeSilanMemoryBody(entry.text),
      body: entry.text,
      source: entry.source
        ? {
            kind: "userMessage",
            id: entry.source.experienceId,
            revision: entry.source.experienceRevision,
          }
        : null,
      evidenceQuote,
      reference,
      validFrom: entry.createdAt,
      validUntil: entry.status === "superseded" ? entry.updatedAt : null,
      expiresAt: null,
      supersededBy: entry.supersededBy,
      conflictWithId: null,
      consolidationBatchId: null,
      hitCount: 0,
      lastUsedAt: null,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
    });
    yield* insertEntryRow(unified);
    if (options?.previousMemoryId !== undefined) {
      const previousRow = yield* loadCurrentRow(owner, options.previousMemoryId);
      if (previousRow) {
        yield* sql`
          UPDATE silan_memory_entries
          SET status = 'superseded', superseded_by = ${entry.id}, valid_until = ${entry.updatedAt}, updated_at = ${entry.updatedAt}, pinned = 0
          WHERE position = ${previousRow.position}
        `.pipe(Effect.orDie);
        if (previousRow.status === "active") yield* removeFts(previousRow.position);
      }
    }
  });

  const syncLegacyMemoryStatus = Effect.fn("SilanMemoryStore.syncLegacyMemoryStatus")(function* (
    owner: SilanMemoryOwner,
    memoryId: SilanMemoryId,
    update: {
      readonly status: "active" | "paused";
      readonly revision: SilanRevision;
      readonly updatedAt: string;
    },
  ) {
    const row = yield* loadCurrentRow(owner, memoryId);
    if (!row) return;
    const confirmed = update.status === "active" ? 1 : row.confirmed;
    yield* sql`
      UPDATE silan_memory_entries
      SET status = ${update.status}, confirmed = ${confirmed}, revision = ${update.revision}, updated_at = ${update.updatedAt}
      WHERE position = ${row.position}
    `.pipe(Effect.orDie);
    const updated = entryFromRow({
      ...row,
      status: update.status,
      confirmed,
      revision: update.revision,
      updatedAt: update.updatedAt,
    });
    yield* upsertFts(row.position, updated);
  });

  const eraseLegacyLineage = Effect.fn("SilanMemoryStore.eraseLegacyLineage")(function* (
    owner: SilanMemoryOwner,
    lineageId: SilanMemoryId,
  ) {
    yield* deleteLineageRows(owner, lineageId);
  });

  const syncLegacyUnderstandingInsert = Effect.fn("SilanMemoryStore.syncLegacyUnderstandingInsert")(
    function* (
      entry: SilanUnderstanding,
      options?: {
        readonly evidenceQuote?: string | null | undefined;
        readonly previousUnderstandingId?: SilanUnderstandingId | undefined;
      },
    ) {
      const owner: SilanMemoryOwner = {
        environmentId: entry.environmentId,
        ownerScope: entry.ownerScope,
      };
      const memoryId = SilanMemoryId.make(`u:${entry.id}`);
      const previousRow =
        options?.previousUnderstandingId !== undefined
          ? yield* loadCurrentRow(owner, SilanMemoryId.make(`u:${options.previousUnderstandingId}`))
          : undefined;
      const lineageId = previousRow ? SilanMemoryId.make(previousRow.lineageId) : memoryId;
      const isWorkingRule = entry.ruleKey !== undefined && entry.ruleValue !== undefined;
      const kind: SilanMemoryEntryKind = isWorkingRule ? "workingRule" : "preference";

      const linkedSpaceId =
        entry.spaceId ?? (entry.matterId ? SilanSpaceId.make(entry.matterId) : undefined);
      const linkedSpaceExists =
        linkedSpaceId !== undefined && (yield* spaceExists(owner, linkedSpaceId));

      let scope: SilanMemoryScope;
      let reference: SilanMemoryEntryReference | null = null;
      if (entry.scope === "conversation") {
        const [conv] = yield* sql<{ readonly spaceId: string | null }>`
        SELECT space_id AS spaceId FROM silan_conversations
        WHERE ${scoped(owner)} AND conversation_id = ${entry.conversationId}
        LIMIT 1
      `.pipe(Effect.orDie);
        const convSpaceId =
          linkedSpaceExists && linkedSpaceId
            ? linkedSpaceId
            : conv?.spaceId
              ? SilanSpaceId.make(conv.spaceId)
              : undefined;
        scope = {
          kind: "conversation",
          conversationId: entry.conversationId,
          ...(convSpaceId !== undefined ? { spaceId: convSpaceId } : {}),
        };
        if (!linkedSpaceExists && entry.matterId !== undefined) {
          reference = { kind: "matter", id: entry.matterId, revision: SilanRevision.make(1) };
        } else if (!linkedSpaceExists && entry.spaceId !== undefined) {
          reference = { kind: "space", id: entry.spaceId, revision: SilanRevision.make(1) };
        }
      } else if (linkedSpaceExists && linkedSpaceId !== undefined) {
        scope = { kind: "space", spaceId: linkedSpaceId };
      } else {
        scope = { kind: "global" };
        if (entry.spaceId !== undefined) {
          reference = { kind: "space", id: entry.spaceId, revision: SilanRevision.make(1) };
        } else if (entry.matterId !== undefined) {
          reference = { kind: "matter", id: entry.matterId, revision: SilanRevision.make(1) };
        }
      }

      const quote =
        normalizeEvidenceQuote(options?.evidenceQuote) ??
        (yield* readExperienceExcerpt(
          owner,
          entry.source.experienceId,
          entry.source.experienceRevision,
        ));

      const unified = decodeEntry({
        id: memoryId,
        lineageId,
        environmentId: entry.environmentId,
        ownerScope: entry.ownerScope,
        revision: entry.revision,
        scope,
        conversationId: entry.conversationId,
        kind,
        origin: entry.origin,
        author:
          entry.authorPrincipalId === "silan"
            ? { kind: "silan" }
            : { kind: "user", principalId: entry.authorPrincipalId },
        status: entry.status,
        sensitivity: deriveSilanMemorySensitivity({
          kind,
          origin: entry.origin,
          inferenceCategory: entry.inferenceCategory,
        }),
        confirmed: entry.confirmed,
        pinned: false,
        summary: summarizeSilanMemoryBody(entry.text),
        body: entry.text,
        ...(isWorkingRule && entry.ruleKey !== undefined ? { ruleKey: entry.ruleKey } : {}),
        ...(isWorkingRule && entry.ruleValue !== undefined ? { ruleValue: entry.ruleValue } : {}),
        ...(entry.contextUse !== undefined ? { contextUse: entry.contextUse } : {}),
        ...(entry.inferenceCategory !== undefined
          ? { inferenceCategory: entry.inferenceCategory }
          : {}),
        source: {
          kind: "userMessage",
          id: entry.source.experienceId,
          revision: entry.source.experienceRevision,
        },
        ...(entry.supportingSource
          ? {
              supportingSources: [
                {
                  kind: "userMessage" as const,
                  id: entry.supportingSource.experienceId,
                  revision: entry.supportingSource.experienceRevision,
                },
              ],
            }
          : {}),
        evidenceQuote: quote,
        reference,
        validFrom: entry.createdAt,
        validUntil:
          entry.status === "superseded" || entry.status === "retracted" ? entry.updatedAt : null,
        expiresAt: entry.expiresAt ?? null,
        supersededBy: entry.supersededBy ? SilanMemoryId.make(`u:${entry.supersededBy}`) : null,
        conflictWithId: null,
        consolidationBatchId: null,
        hitCount: 0,
        lastUsedAt: null,
        createdAt: entry.createdAt,
        updatedAt: entry.updatedAt,
      });
      yield* insertEntryRow(unified);
    },
  );

  const syncLegacyUnderstandingSupersede = Effect.fn(
    "SilanMemoryStore.syncLegacyUnderstandingSupersede",
  )(function* (
    owner: SilanMemoryOwner,
    previousUnderstandingId: SilanUnderstandingId,
    nextUnderstandingId: SilanUnderstandingId,
    now: string,
  ) {
    const previousRow = yield* loadCurrentRow(
      owner,
      SilanMemoryId.make(`u:${previousUnderstandingId}`),
    );
    if (!previousRow) return;
    const nextMemoryId = SilanMemoryId.make(`u:${nextUnderstandingId}`);
    yield* sql`
      UPDATE silan_memory_entries
      SET status = 'superseded', superseded_by = ${nextMemoryId}, valid_until = ${now}, updated_at = ${now}, pinned = 0
      WHERE position = ${previousRow.position}
    `.pipe(Effect.orDie);
    if (previousRow.status === "active") yield* removeFts(previousRow.position);
  });

  const syncLegacyUnderstandingStatus = Effect.fn("SilanMemoryStore.syncLegacyUnderstandingStatus")(
    function* (
      owner: SilanMemoryOwner,
      understandingId: SilanUnderstandingId,
      update: {
        readonly status: SilanMemoryStatus;
        readonly revision: SilanRevision;
        readonly updatedAt: string;
        readonly inferenceCategory?: SilanInferenceCategory | null | undefined;
      },
    ) {
      const row = yield* loadCurrentRow(owner, SilanMemoryId.make(`u:${understandingId}`));
      if (!row) return;
      const nextInferenceCategory =
        update.inferenceCategory === undefined ? row.inferenceCategory : update.inferenceCategory;
      const nextSensitivity = deriveSilanMemorySensitivity({
        kind: row.kind,
        origin: row.origin,
        inferenceCategory: nextInferenceCategory,
        sensitivity: row.sensitivity,
      });
      const validUntil = update.status === "retracted" ? update.updatedAt : row.validUntil;
      yield* sql`
      UPDATE silan_memory_entries
      SET
        status = ${update.status},
        revision = ${update.revision},
        inference_category = ${nextInferenceCategory},
        sensitivity = ${nextSensitivity},
        valid_until = ${validUntil},
        updated_at = ${update.updatedAt}
      WHERE position = ${row.position}
    `.pipe(Effect.orDie);
      const updated = entryFromRow({
        ...row,
        status: update.status,
        revision: update.revision,
        inferenceCategory: nextInferenceCategory,
        sensitivity: nextSensitivity,
        validUntil,
        updatedAt: update.updatedAt,
      });
      yield* upsertFts(row.position, updated);
    },
  );

  const syncLegacyUnderstandingSpace = Effect.fn("SilanMemoryStore.syncLegacyUnderstandingSpace")(
    function* (
      owner: SilanMemoryOwner,
      understandingId: SilanUnderstandingId,
      update: {
        readonly spaceId: SilanSpaceId | null;
        readonly revision: SilanRevision;
        readonly updatedAt: string;
      },
    ) {
      const row = yield* loadCurrentRow(owner, SilanMemoryId.make(`u:${understandingId}`));
      if (!row) return;
      const nextScopeKind: SilanMemoryScopeKind =
        row.scopeKind === "conversation"
          ? "conversation"
          : update.spaceId === null
            ? "global"
            : "space";
      yield* sql`
        UPDATE silan_memory_entries
        SET
          scope_kind = ${nextScopeKind},
          space_id = ${update.spaceId},
          reference_kind = NULL,
          reference_id = NULL,
          reference_revision = NULL,
          revision = ${update.revision},
          updated_at = ${update.updatedAt}
        WHERE position = ${row.position}
      `.pipe(Effect.orDie);
      const updated = entryFromRow({
        ...row,
        scopeKind: nextScopeKind,
        spaceId: update.spaceId,
        referenceKind: null,
        referenceId: null,
        referenceRevision: null,
        revision: update.revision,
        updatedAt: update.updatedAt,
      });
      yield* upsertFts(row.position, updated);
    },
  );

  const syncLegacyUnderstandingSuppression = Effect.fn(
    "SilanMemoryStore.syncLegacyUnderstandingSuppression",
  )(function* (
    owner: SilanMemoryOwner,
    update: {
      readonly scopeKind: "owner" | "conversation";
      readonly scopeId: string;
      readonly ruleKey: string;
      readonly mode: SilanMemorySuppressionMode;
      readonly evidenceCutoffSequence: number;
      readonly unblock: boolean;
      readonly now: string;
    },
  ) {
    const scopeKind: SilanMemorySuppressionScopeKind =
      update.scopeKind === "owner" ? "global" : "conversation";
    if (update.unblock) {
      yield* unblockSuppression(owner, {
        scopeKind,
        scopeId: update.scopeId,
        ruleKey: update.ruleKey,
        evidenceCutoffSequence: update.evidenceCutoffSequence,
        now: update.now,
      });
      return;
    }
    yield* upsertSuppression(owner, {
      scopeKind,
      scopeId: update.scopeId,
      ruleKey: update.ruleKey,
      mode: update.mode,
      evidenceCutoffSequence: update.evidenceCutoffSequence,
      now: update.now,
    });
  });

  return {
    get,
    list,
    listLineage,
    search,
    record,
    revise,
    confirm,
    pause,
    resume,
    retract,
    setPinned,
    setScope,
    forget,
    upsertSuppression,
    unblockSuppression,
    listSuppressions,
    canAccess,
    syncLegacyMemoryInsert,
    syncLegacyMemoryStatus,
    eraseLegacyLineage,
    syncLegacyUnderstandingInsert,
    syncLegacyUnderstandingSupersede,
    syncLegacyUnderstandingStatus,
    syncLegacyUnderstandingSpace,
    syncLegacyUnderstandingSuppression,
  };
});

export class SilanMemoryStore extends Context.Service<
  SilanMemoryStore,
  Effect.Success<typeof make>
>()("t3/silan/memory/SilanMemoryStore") {}

export const layer = Layer.effect(SilanMemoryStore, make);
