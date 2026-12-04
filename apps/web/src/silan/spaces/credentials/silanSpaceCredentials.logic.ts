import type {
  SilanCredentialActorKind,
  SilanCredentialLastUsedBy,
  SilanCredentialSummary,
} from "@t3tools/contracts/silan/credentials";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";

import type { CreateCredentialInitialDraft } from "../../settings/SilanCredentialsDialogs";

/** Active temporary credentials with <= 2 hours remaining light the attention dot. */
export const SPACE_CREDENTIAL_EXPIRING_SOON_MS = 2 * 60 * 60 * 1000;

type SpaceCredentialLifecycle = "active" | "expired" | "revoked";

export interface SpaceCredentialItem {
  readonly credential: SilanCredentialSummary;
  readonly scope: "space" | "global";
  readonly lifecycle: SpaceCredentialLifecycle;
  readonly expiringSoon: boolean;
  readonly readOnly: boolean;
}

export interface SpaceCredentialsPartition {
  readonly spaceActive: ReadonlyArray<SpaceCredentialItem>;
  readonly globalActive: ReadonlyArray<SpaceCredentialItem>;
  readonly inactive: ReadonlyArray<SpaceCredentialItem>;
  readonly activeTotal: number;
  readonly expiringSoonCount: number;
  readonly expiredCount: number;
  readonly hasAttention: boolean;
  readonly hasTemporaryActive: boolean;
}

export interface SpaceCredentialActorLookup {
  readonly botNamesById?: ReadonlyMap<string, string> | undefined;
  readonly mcpServerNamesById?: ReadonlyMap<string, string> | undefined;
  readonly workTitlesById?: ReadonlyMap<string, string> | undefined;
}

type ResolvedCredentialActor =
  | { readonly kind: "named"; readonly name: string }
  | { readonly kind: "mcp"; readonly name: string }
  | { readonly kind: "fallback"; readonly actorKind: SilanCredentialActorKind };

function classifySpaceCredentialLifecycle(
  credential: Pick<SilanCredentialSummary, "revokedAt" | "expiresAt">,
  nowMs: number,
): SpaceCredentialLifecycle {
  if (credential.revokedAt !== null) return "revoked";
  if (credential.expiresAt != null) {
    const expiresMs = Date.parse(credential.expiresAt);
    if (Number.isFinite(expiresMs) && expiresMs <= nowMs) {
      return "expired";
    }
  }
  return "active";
}

function isSpaceCredentialExpiringSoon(
  credential: Pick<SilanCredentialSummary, "revokedAt" | "expiresAt">,
  nowMs: number,
): boolean {
  if (credential.revokedAt !== null || credential.expiresAt == null) return false;
  const expiresMs = Date.parse(credential.expiresAt);
  if (!Number.isFinite(expiresMs)) return false;
  const remainingMs = expiresMs - nowMs;
  return remainingMs > 0 && remainingMs <= SPACE_CREDENTIAL_EXPIRING_SOON_MS;
}

export function partitionSpaceCredentials(
  credentials: ReadonlyArray<SilanCredentialSummary>,
  spaceId: SilanSpaceId,
  nowMs: number,
): SpaceCredentialsPartition {
  const spaceActive: SpaceCredentialItem[] = [];
  const globalActive: SpaceCredentialItem[] = [];
  const inactive: SpaceCredentialItem[] = [];
  let expiringSoonCount = 0;
  let expiredCount = 0;
  let hasTemporaryActive = false;

  for (const credential of credentials) {
    if (credential.spaceId !== null && credential.spaceId !== spaceId) {
      continue;
    }
    const scope = credential.spaceId === null ? "global" : "space";
    const lifecycle = classifySpaceCredentialLifecycle(credential, nowMs);
    const expiringSoon = lifecycle === "active" && isSpaceCredentialExpiringSoon(credential, nowMs);
    const item: SpaceCredentialItem = {
      credential,
      scope,
      lifecycle,
      expiringSoon,
      readOnly: scope === "global",
    };

    if (lifecycle === "active") {
      if (scope === "space") spaceActive.push(item);
      else globalActive.push(item);
      if (expiringSoon) expiringSoonCount += 1;
      if (credential.expiresAt != null) hasTemporaryActive = true;
    } else {
      inactive.push(item);
      if (lifecycle === "expired") expiredCount += 1;
    }
  }

  return {
    spaceActive,
    globalActive,
    inactive,
    activeTotal: spaceActive.length + globalActive.length,
    expiringSoonCount,
    expiredCount,
    hasAttention: expiringSoonCount > 0 || expiredCount > 0,
    hasTemporaryActive,
  };
}

export function resolveCredentialActorDisplay(
  lastUsedBy: SilanCredentialLastUsedBy | null | undefined,
  lookup: SpaceCredentialActorLookup = {},
): ResolvedCredentialActor | null {
  if (!lastUsedBy) return null;
  if (lastUsedBy.kind === "user") {
    return { kind: "fallback", actorKind: "user" };
  }

  const rawLabel = lastUsedBy.label?.trim() || null;

  if (lastUsedBy.kind === "bot") {
    const botId = rawLabel?.match(/^bot:([^:]+)/u)?.[1];
    const botName = botId ? lookup.botNamesById?.get(botId)?.trim() : undefined;
    if (botName) return { kind: "named", name: botName };
    if (rawLabel) return { kind: "named", name: rawLabel };
    return { kind: "fallback", actorKind: "bot" };
  }

  if (lastUsedBy.kind === "silanMcp") {
    const serverId = rawLabel?.match(/^mcp:([^:]+)/u)?.[1];
    const serverName = serverId ? lookup.mcpServerNamesById?.get(serverId)?.trim() : undefined;
    if (serverName) return { kind: "mcp", name: serverName };
    if (rawLabel) return { kind: "named", name: rawLabel };
    return { kind: "fallback", actorKind: "silanMcp" };
  }

  const workId = rawLabel?.match(/^work:([^:]+)/u)?.[1];
  const workTitle = workId ? lookup.workTitlesById?.get(workId)?.trim() : undefined;
  if (workTitle) return { kind: "named", name: workTitle };
  if (rawLabel) return { kind: "named", name: rawLabel };
  return { kind: "fallback", actorKind: "work" };
}

export function buildSpaceCredentialReaddDraft(
  credential: Pick<SilanCredentialSummary, "name" | "envVarName" | "serviceKind" | "usagePolicy">,
): CreateCredentialInitialDraft {
  return {
    name: credential.name,
    envVarName: credential.envVarName,
    serviceKind: credential.serviceKind,
    usagePolicy: credential.usagePolicy,
  };
}
