import { EnvironmentId, IsoDateTime } from "@t3tools/contracts";
import {
  SilanCredentialId,
  type SilanCredentialSummary,
} from "@t3tools/contracts/silan/credentials";
import { SilanPrincipalId, SilanScopeId, SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { describe, expect, it } from "vite-plus/test";

import {
  buildSpaceCredentialReaddDraft,
  partitionSpaceCredentials,
  resolveCredentialActorDisplay,
  SPACE_CREDENTIAL_EXPIRING_SOON_MS,
} from "./silanSpaceCredentials.logic";

const ENV_ID = EnvironmentId.make("env-local");
const SCOPE_ID = SilanScopeId.make("personal:owner");
const PRINCIPAL_ID = SilanPrincipalId.make("owner");
const SPACE_MAIN = SilanSpaceId.make("space-main");
const SPACE_OTHER = SilanSpaceId.make("space-other");
const NOW_MS = Date.parse("2026-12-04T12:00:00.000Z");

function makeCred(
  id: string,
  overrides: Partial<SilanCredentialSummary> = {},
): SilanCredentialSummary {
  return {
    id: SilanCredentialId.make(id),
    environmentId: ENV_ID,
    ownerScope: SCOPE_ID,
    principalId: PRINCIPAL_ID,
    spaceId: SPACE_MAIN,
    name: `Credential ${id}`,
    slug: `cred-${id}`,
    serviceKind: "github",
    envVarName: "GITHUB_TOKEN",
    storageKind: "local",
    externalProviderId: null,
    externalReference: null,
    previewHint: "ghp_••••9f2a",
    allowedTargets: ["silanMcp", "work", "bot"],
    usagePolicy: "askBeforeUse",
    lastUsedAt: null,
    rotatedAt: null,
    revokedAt: null,
    createdAt: IsoDateTime.make("2026-12-01T00:00:00.000Z"),
    updatedAt: IsoDateTime.make("2026-12-01T00:00:00.000Z"),
    ...overrides,
  };
}

describe("silanSpaceCredentials.logic", () => {
  it("partitions eligible credentials into space, read-only global, and inactive groups while excluding foreign spaces", () => {
    const spaceActive = makeCred("space-active", { spaceId: SPACE_MAIN });
    const spaceTempFar = makeCred("space-temp-far", {
      spaceId: SPACE_MAIN,
      expiresAt: IsoDateTime.make(new Date(NOW_MS + 18 * 60 * 60 * 1000).toISOString()),
    });
    const globalActive = makeCred("global-active", { spaceId: null });
    const spaceRevoked = makeCred("space-revoked", {
      spaceId: SPACE_MAIN,
      revokedAt: IsoDateTime.make("2026-12-03T10:00:00.000Z"),
    });
    const globalRevoked = makeCred("global-revoked", {
      spaceId: null,
      revokedAt: IsoDateTime.make("2026-12-03T11:00:00.000Z"),
    });
    const foreignExpiring = makeCred("foreign-expiring", {
      spaceId: SPACE_OTHER,
      expiresAt: IsoDateTime.make(new Date(NOW_MS + 15 * 60 * 1000).toISOString()),
    });

    const result = partitionSpaceCredentials(
      [spaceActive, spaceTempFar, globalActive, spaceRevoked, globalRevoked, foreignExpiring],
      SPACE_MAIN,
      NOW_MS,
    );

    expect(result.spaceActive.map((item) => item.credential.id)).toEqual([
      spaceActive.id,
      spaceTempFar.id,
    ]);
    expect(result.spaceActive.every((item) => !item.readOnly && !item.expiringSoon)).toBe(true);
    expect(result.globalActive.map((item) => item.credential.id)).toEqual([globalActive.id]);
    expect(result.globalActive[0]?.readOnly).toBe(true);
    expect(result.inactive.map((item) => item.credential.id)).toEqual([
      spaceRevoked.id,
      globalRevoked.id,
    ]);
    expect(result.inactive[0]?.readOnly).toBe(false);
    expect(result.inactive[1]?.readOnly).toBe(true);
    expect(result.activeTotal).toBe(3);
    expect(result.hasTemporaryActive).toBe(true);
    // Revoked and >2h temporary credentials do not light the attention dot, nor do foreign spaces.
    expect(result.hasAttention).toBe(false);
    expect(result.expiringSoonCount).toBe(0);
    expect(result.expiredCount).toBe(0);
  });

  it("lights attention only for expiring-soon or expired temporary credentials", () => {
    const expiringSoon = makeCred("temp-soon", {
      spaceId: SPACE_MAIN,
      expiresAt: IsoDateTime.make(
        new Date(NOW_MS + SPACE_CREDENTIAL_EXPIRING_SOON_MS).toISOString(),
      ),
    });
    const expired = makeCred("temp-expired", {
      spaceId: SPACE_MAIN,
      expiresAt: IsoDateTime.make(new Date(NOW_MS - 10 * 60 * 1000).toISOString()),
    });
    const revokedWithPastExpiry = makeCred("temp-revoked", {
      spaceId: SPACE_MAIN,
      revokedAt: IsoDateTime.make("2026-12-04T10:00:00.000Z"),
      expiresAt: IsoDateTime.make(new Date(NOW_MS - 30 * 60 * 1000).toISOString()),
    });

    const expiringOnly = partitionSpaceCredentials([expiringSoon], SPACE_MAIN, NOW_MS);
    expect(expiringOnly.hasAttention).toBe(true);
    expect(expiringOnly.expiringSoonCount).toBe(1);
    expect(expiringOnly.expiredCount).toBe(0);
    expect(expiringOnly.spaceActive[0]?.expiringSoon).toBe(true);

    const expiredOnly = partitionSpaceCredentials([expired], SPACE_MAIN, NOW_MS);
    expect(expiredOnly.hasAttention).toBe(true);
    expect(expiredOnly.expiringSoonCount).toBe(0);
    expect(expiredOnly.expiredCount).toBe(1);
    expect(expiredOnly.activeTotal).toBe(0);
    expect(expiredOnly.inactive[0]?.lifecycle).toBe("expired");

    const revokedOnly = partitionSpaceCredentials([revokedWithPastExpiry], SPACE_MAIN, NOW_MS);
    expect(revokedOnly.hasAttention).toBe(false);
    expect(revokedOnly.inactive[0]?.lifecycle).toBe("revoked");
  });

  it("resolves lastUsedBy actors to human-readable names with clean fallbacks", () => {
    const lookup = {
      botNamesById: new Map([["bot_release", "Release Bot"]]),
      mcpServerNamesById: new Map([["srv_github", "github"]]),
      workTitlesById: new Map([["work_preview", "Preview deploy"]]),
    };

    expect(
      resolveCredentialActorDisplay(
        { kind: "bot", label: "bot:bot_release:thread:thread-1" },
        lookup,
      ),
    ).toEqual({ kind: "named", name: "Release Bot" });

    expect(
      resolveCredentialActorDisplay(
        { kind: "silanMcp", label: "mcp:srv_github:create_pr" },
        lookup,
      ),
    ).toEqual({ kind: "mcp", name: "github" });

    expect(
      resolveCredentialActorDisplay({ kind: "work", label: "work:work_preview:attempt:1" }, lookup),
    ).toEqual({ kind: "named", name: "Preview deploy" });

    expect(resolveCredentialActorDisplay({ kind: "user", label: "local-owner" }, lookup)).toEqual({
      kind: "fallback",
      actorKind: "user",
    });

    expect(resolveCredentialActorDisplay({ kind: "bot", label: null }, lookup)).toEqual({
      kind: "fallback",
      actorKind: "bot",
    });

    expect(resolveCredentialActorDisplay(null, lookup)).toBeNull();
  });

  it("builds a re-add draft preserving credential metadata", () => {
    const cred = makeCred("expired-1", {
      name: "Staging Sign Key",
      envVarName: "STAGING_SIGN_KEY",
      serviceKind: "cloudflare",
      usagePolicy: "autoInScope",
    });
    expect(buildSpaceCredentialReaddDraft(cred)).toEqual({
      name: "Staging Sign Key",
      envVarName: "STAGING_SIGN_KEY",
      serviceKind: "cloudflare",
      usagePolicy: "autoInScope",
    });
  });
});
