import {
  EnvironmentId,
  IsoDateTime,
  SecretProviderId,
  SecretReferencePath,
  ThreadId,
} from "@t3tools/contracts";
import {
  SilanCredentialId,
  type SilanCredentialSummary,
} from "@t3tools/contracts/silan/credentials";
import {
  SilanBotId,
  SilanPrincipalId,
  SilanScopeId,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import { describe, expect, it } from "vite-plus/test";

import {
  collectCredentialUsages,
  countCredentialsByScope,
  describeRelativeTime,
  describeTemporaryCredentialCountdown,
  filterCredentials,
  formatCredentialDigest,
  groupCredentialsByScope,
  isValidLocalSecretValue,
  normalizeOptionalEnvVarName,
  type CredentialSpaceOption,
} from "./silanCredentials.logic";

const ENV_ID = EnvironmentId.make("env-1");
const SCOPE_ID = SilanScopeId.make("personal:owner");
const PRINCIPAL_ID = SilanPrincipalId.make("owner");
const SPACE_A = SilanSpaceId.make("space-alpha");
const SPACE_B = SilanSpaceId.make("space-beta");
const SPACE_ORPHAN = SilanSpaceId.make("space-archived");

function makeCred(overrides: Partial<SilanCredentialSummary> = {}): SilanCredentialSummary {
  return {
    id: SilanCredentialId.make("cred_1"),
    environmentId: ENV_ID,
    ownerScope: SCOPE_ID,
    principalId: PRINCIPAL_ID,
    spaceId: null,
    name: "GitHub Personal Token",
    slug: "github-main",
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

describe("silanCredentials.logic", () => {
  it("groups credentials with Global first, known spaces in order, and unknown spaces last", () => {
    const spaces: ReadonlyArray<CredentialSpaceOption> = [
      { id: SPACE_A, title: "Silan Dev" },
      { id: SPACE_B, title: "Cloud Deploy" },
    ];
    const credentials = [
      makeCred({ id: SilanCredentialId.make("cred_b"), spaceId: SPACE_B, name: "Cloudflare" }),
      makeCred({
        id: SilanCredentialId.make("cred_orphan"),
        spaceId: SPACE_ORPHAN,
        name: "Old Space Key",
      }),
      makeCred({ id: SilanCredentialId.make("cred_g"), spaceId: null, name: "Global GH" }),
      makeCred({ id: SilanCredentialId.make("cred_a"), spaceId: SPACE_A, name: "npm Token" }),
    ];

    const groups = groupCredentialsByScope(credentials, spaces);
    expect(
      groups.map((g) => ({ kind: g.kind, spaceId: g.spaceId, spaceTitle: g.spaceTitle })),
    ).toEqual([
      { kind: "global", spaceId: null, spaceTitle: null },
      { kind: "space", spaceId: SPACE_A, spaceTitle: "Silan Dev" },
      { kind: "space", spaceId: SPACE_B, spaceTitle: "Cloud Deploy" },
      { kind: "space", spaceId: SPACE_ORPHAN, spaceTitle: null },
    ]);
    expect(groups[0]?.credentials.map((c) => c.id)).toEqual([SilanCredentialId.make("cred_g")]);
  });

  it("filters and counts credentials by scope, search query, and revoked visibility", () => {
    const spacesById = new Map<SilanSpaceId, CredentialSpaceOption>([
      [SPACE_A, { id: SPACE_A, title: "Silan Dev" }],
    ]);
    const activeGlobal = makeCred({
      id: SilanCredentialId.make("cred_g"),
      spaceId: null,
      name: "GitHub Token",
      envVarName: "GITHUB_TOKEN",
    });
    const activeSpace = makeCred({
      id: SilanCredentialId.make("cred_s"),
      spaceId: SPACE_A,
      name: "npm Read Token",
      serviceKind: "npm",
      envVarName: "NPM_TOKEN",
    });
    const revokedSpace = makeCred({
      id: SilanCredentialId.make("cred_r"),
      spaceId: SPACE_A,
      name: "Old npm Token",
      serviceKind: "npm",
      envVarName: "NPM_TOKEN",
      revokedAt: IsoDateTime.make("2026-12-01T12:00:00.000Z"),
    });
    const all = [activeGlobal, activeSpace, revokedSpace];

    const activeCounts = countCredentialsByScope(all, { showRevoked: false });
    expect(activeCounts.total).toBe(2);
    expect(activeCounts.global).toBe(1);
    expect(activeCounts.bySpaceId.get(SPACE_A)).toBe(1);
    expect(activeCounts.activeTotal).toBe(2);
    expect(activeCounts.revokedTotal).toBe(1);

    const withRevokedCounts = countCredentialsByScope(all, { showRevoked: true });
    expect(withRevokedCounts.total).toBe(3);
    expect(withRevokedCounts.bySpaceId.get(SPACE_A)).toBe(2);

    expect(
      filterCredentials({
        credentials: all,
        scopeFilter: SPACE_A,
        search: "npm_token",
        showRevoked: false,
        spacesById,
      }).map((c) => c.id),
    ).toEqual([activeSpace.id]);

    expect(
      filterCredentials({
        credentials: all,
        scopeFilter: "all",
        search: "silan dev",
        showRevoked: true,
        spacesById,
      }).map((c) => c.id),
    ).toEqual([activeSpace.id, revokedSpace.id]);
  });

  it("formats server-computed digests and handles external references and short fallbacks", () => {
    expect(formatCredentialDigest(makeCred({ previewHint: "ghp_••••9f2a" }))).toBe("ghp_••••9f2a");
    expect(formatCredentialDigest(makeCred({ previewHint: "••••" }))).toBe("••••");
    expect(formatCredentialDigest(makeCred({ previewHint: "   " }))).toBe("••••");
    expect(
      formatCredentialDigest(
        makeCred({
          storageKind: "external_ref",
          externalProviderId: SecretProviderId.make("1p"),
          externalReference: SecretReferencePath.make("op://Work/Cloudflare/token"),
          previewHint: "external",
        }),
      ),
    ).toBe("op://Work/Cloudflare/token");
  });

  it("computes temporary 24h credential countdowns deterministically against a fixed clock", () => {
    const fixedNowMs = Date.parse("2026-12-02T01:00:00.000Z");

    expect(describeTemporaryCredentialCountdown(null, fixedNowMs)).toBeNull();
    expect(describeTemporaryCredentialCountdown(undefined, fixedNowMs)).toBeNull();

    // 23h 42m remaining
    expect(describeTemporaryCredentialCountdown("2026-12-03T00:42:00.000Z", fixedNowMs)).toEqual({
      status: "active",
      remainingMs: (23 * 60 + 42) * 60_000,
      hours: 23,
      minutes: 42,
      underOneMinute: false,
    });

    // 30 seconds remaining
    expect(describeTemporaryCredentialCountdown("2026-12-02T01:00:30.000Z", fixedNowMs)).toEqual({
      status: "active",
      remainingMs: 30_000,
      hours: 0,
      minutes: 1,
      underOneMinute: true,
    });

    // Exactly expired or past expiry
    expect(describeTemporaryCredentialCountdown("2026-12-02T01:00:00.000Z", fixedNowMs)).toEqual({
      status: "expiring",
      remainingMs: 0,
      hours: 0,
      minutes: 0,
      underOneMinute: false,
    });
    expect(describeTemporaryCredentialCountdown("2026-12-01T20:00:00.000Z", fixedNowMs)).toEqual({
      status: "expiring",
      remainingMs: 0,
      hours: 0,
      minutes: 0,
      underOneMinute: false,
    });
  });

  it("collects MCP server and Bot credential usages per credentialId", () => {
    const credGh = SilanCredentialId.make("cred_gh");
    const botId = SilanBotId.make("bot_release");

    const usages = collectCredentialUsages({
      mcpServers: [
        {
          id: "0123456789abcdef",
          name: "GitHub MCP",
          transport: "http",
          status: "ready",
          tools: [],
          credentialBindings: [
            { kind: "header", header: "Authorization", prefix: "Bearer ", credentialId: credGh },
          ],
        },
      ],
      bots: [{ id: botId, name: "Release Bot" }],
      threadAssignments: [
        {
          threadId: ThreadId.make("thread-1"),
          botId,
          headline: "Pre-release checks",
          credentialBindings: [{ credentialId: credGh, envVar: "GITHUB_TOKEN" }],
        },
      ],
    });

    expect(usages.get(credGh)).toEqual([
      {
        kind: "mcp",
        id: "0123456789abcdef",
        name: "GitHub MCP",
        bindingLabel: "Authorization",
      },
      {
        kind: "bot",
        id: `${botId}:thread-1`,
        name: "Release Bot",
        envVar: "GITHUB_TOKEN",
        headline: "Pre-release checks",
      },
    ]);
  });

  it("classifies relative timestamps against a fixed clock and validates input fields", () => {
    const fixedNowMs = Date.parse("2026-12-02T12:00:00.000Z");
    expect(describeRelativeTime("2026-12-02T11:59:30.000Z", fixedNowMs)).toEqual({
      kind: "justNow",
    });
    expect(describeRelativeTime("2026-12-02T11:42:00.000Z", fixedNowMs)).toEqual({
      kind: "minutes",
      count: 18,
    });
    expect(describeRelativeTime("2026-12-02T09:00:00.000Z", fixedNowMs)).toEqual({
      kind: "hours",
      count: 3,
    });
    expect(describeRelativeTime("2026-11-30T12:00:00.000Z", fixedNowMs)).toEqual({
      kind: "days",
      count: 2,
    });
    expect(describeRelativeTime("2026-11-12T09:00:00.000Z", fixedNowMs)).toEqual({
      kind: "date",
      iso: "2026-11-12T09:00:00.000Z",
    });

    expect(normalizeOptionalEnvVarName("  ")).toEqual({ ok: true, value: null });
    expect(normalizeOptionalEnvVarName("GITHUB_TOKEN")).toEqual({
      ok: true,
      value: "GITHUB_TOKEN",
    });
    expect(normalizeOptionalEnvVarName("1INVALID")).toEqual({ ok: false });
    expect(isValidLocalSecretValue("ghp_1234567890abcdef")).toBe(true);
    expect(isValidLocalSecretValue("")).toBe(false);
    expect(isValidLocalSecretValue("abc\0def")).toBe(false);
  });
});
