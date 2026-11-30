import type {
  SilanBotId,
  SilanBotTenancy,
  SilanConversationId,
  SilanMemoryId,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import {
  deriveSilanMemorySensitivity,
  type SilanMemoryAccessDenialReason,
  type SilanMemoryEntry,
} from "@t3tools/contracts/silan/memory";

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
      readonly forkedMemoryIds?:
        | ReadonlySet<SilanMemoryId>
        | ReadonlyArray<SilanMemoryId>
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
          hasId(actor.inheritedConversationIds, entry.scope.conversationId) ||
          hasId(actor.forkedMemoryIds, entry.id)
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
