import { EnvironmentId, IsoDateTime } from "@t3tools/contracts";
import {
  SilanCredentialId,
  SilanCredentialRequestId,
  type SilanCredentialRequestRecord,
  type SilanCredentialSummary,
} from "@t3tools/contracts/silan/credentials";
import {
  SilanConversationId,
  SilanMessageId,
  SilanPrincipalId,
  SilanRunId,
  SilanScopeId,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import type { SilanRunSummary } from "@t3tools/contracts/silan/protocol";
import { SilanWorkId, type SilanWork } from "@t3tools/contracts/silan/work";
import { describe, expect, it } from "vite-plus/test";

import {
  evaluateComposerSecretInterception,
  parseCredentialReferenceSegments,
  parseCredentialRequestSafeUrl,
  partitionConversationCredentialRequests,
  resolveCredentialForChip,
  resolveCredentialRequestDisplayStatus,
  resolveDefaultRequestSaveOption,
  resolveRequestSavePayload,
  resolveWorkCredentialBindings,
  selectEligibleCredentialsForRequest,
  stripDetectedSecretsFromDraft,
} from "./silanChatCredentials.logic";

const ENV_ID = EnvironmentId.make("env-1");
const SCOPE_ID = SilanScopeId.make("owner");
const PRINCIPAL_ID = SilanPrincipalId.make("principal-1");
const CONV_ID = SilanConversationId.make("conv-1");
const SPACE_A = SilanSpaceId.make("space-a");
const SPACE_B = SilanSpaceId.make("space-b");

function fakeSecret(prefix: string, body: string): string {
  return [prefix, body].join("");
}

function makeRequest(
  overrides: Partial<SilanCredentialRequestRecord> = {},
): SilanCredentialRequestRecord {
  return {
    id: SilanCredentialRequestId.make("req-1"),
    environmentId: ENV_ID,
    ownerScope: SCOPE_ID,
    conversationId: CONV_ID,
    runId: SilanRunId.make("run-1"),
    spaceId: SPACE_A,
    status: "pending",
    label: "Cloudflare API Token",
    reason: "Deploy docs to Pages",
    serviceKind: "cloudflare",
    suggestedName: "Cloudflare Pages Token",
    suggestedEnvVar: "CLOUDFLARE_API_TOKEN",
    suggestedScope: "space",
    saveMode: "vault",
    url: "https://dash.cloudflare.com/profile/api-tokens",
    credentialId: null,
    autoContinue: true,
    expiresAt: "2026-12-03T12:00:00.000Z",
    createdAt: IsoDateTime.make("2026-12-02T12:00:00.000Z"),
    resolvedAt: null,
    ...overrides,
  };
}

function makeCred(overrides: Partial<SilanCredentialSummary> = {}): SilanCredentialSummary {
  return {
    id: SilanCredentialId.make("cred-1"),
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
    expiresAt: null,
    createdAt: IsoDateTime.make("2026-12-01T10:00:00.000Z"),
    updatedAt: IsoDateTime.make("2026-12-01T10:00:00.000Z"),
    ...overrides,
  };
}

describe("silanChatCredentials.logic", () => {
  it("projects credential request statuses including client-side expiry check", () => {
    const nowMs = Date.parse("2026-12-02T15:00:00.000Z");

    expect(
      resolveCredentialRequestDisplayStatus(
        makeRequest({ status: "pending", expiresAt: "2026-12-03T12:00:00.000Z" }),
        nowMs,
      ),
    ).toBe("pending");
    expect(
      resolveCredentialRequestDisplayStatus(
        makeRequest({ status: "pending", expiresAt: "2026-12-02T14:59:59.000Z" }),
        nowMs,
      ),
    ).toBe("expired");
    expect(resolveCredentialRequestDisplayStatus(makeRequest({ status: "saved" }), nowMs)).toBe(
      "filled",
    );
    expect(resolveCredentialRequestDisplayStatus(makeRequest({ status: "cancelled" }), nowMs)).toBe(
      "declined",
    );
    expect(resolveCredentialRequestDisplayStatus(makeRequest({ status: "expired" }), nowMs)).toBe(
      "expired",
    );
  });

  it("anchors credential requests by runId or run activity and puts unmatched ones in trailing", () => {
    const msg1 = SilanMessageId.make("msg-1");
    const msg2 = SilanMessageId.make("msg-2");
    const run1 = SilanRunId.make("run-1");
    const run2 = SilanRunId.make("run-2");

    const reqByRun = makeRequest({
      id: SilanCredentialRequestId.make("req-run"),
      runId: run1,
      createdAt: IsoDateTime.make("2026-12-02T12:01:00.000Z"),
    });
    const reqByActivity = makeRequest({
      id: SilanCredentialRequestId.make("req-act"),
      runId: null,
      createdAt: IsoDateTime.make("2026-12-02T12:02:00.000Z"),
    });
    const reqBridgedTrailing = makeRequest({
      id: SilanCredentialRequestId.make("req-bot"),
      runId: null,
      createdAt: IsoDateTime.make("2026-12-02T12:03:00.000Z"),
    });

    const runs = new Map<SilanMessageId, SilanRunSummary>([
      [
        msg1,
        { id: run1, inputMessageId: msg1, status: "completed", failure: null } as SilanRunSummary,
      ],
      [
        msg2,
        {
          id: run2,
          inputMessageId: msg2,
          status: "completed",
          failure: null,
          activity: [{ kind: "credentialRequest", requestId: reqByActivity.id, label: "Token" }],
        } as SilanRunSummary,
      ],
    ]);

    const partitioned = partitionConversationCredentialRequests(
      [reqBridgedTrailing, reqByActivity, reqByRun],
      runs,
    );
    expect(partitioned.byMessageId.get(msg1)?.map((r) => r.id)).toEqual([reqByRun.id]);
    expect(partitioned.byMessageId.get(msg2)?.map((r) => r.id)).toEqual([reqByActivity.id]);
    expect(partitioned.trailing.map((r) => r.id)).toEqual([reqBridgedTrailing.id]);
  });

  it("filters eligible credentials by space, revocation, and expiry and prioritizes matching service", () => {
    const nowMs = Date.parse("2026-12-02T15:00:00.000Z");
    const creds = [
      makeCred({ id: SilanCredentialId.make("gh-global"), spaceId: null, serviceKind: "github" }),
      makeCred({
        id: SilanCredentialId.make("cf-global"),
        spaceId: null,
        serviceKind: "cloudflare",
        name: "CF Global",
      }),
      makeCred({
        id: SilanCredentialId.make("cf-space-a"),
        spaceId: SPACE_A,
        serviceKind: "cloudflare",
        name: "CF Space A",
      }),
      makeCred({
        id: SilanCredentialId.make("cf-space-b"),
        spaceId: SPACE_B,
        serviceKind: "cloudflare",
      }),
      makeCred({
        id: SilanCredentialId.make("cf-revoked"),
        spaceId: SPACE_A,
        serviceKind: "cloudflare",
        revokedAt: IsoDateTime.make("2026-12-02T11:00:00.000Z"),
      }),
      makeCred({
        id: SilanCredentialId.make("cf-expired"),
        spaceId: SPACE_A,
        serviceKind: "cloudflare",
        expiresAt: IsoDateTime.make("2026-12-02T14:00:00.000Z"),
      }),
    ];

    const eligible = selectEligibleCredentialsForRequest(
      creds,
      { spaceId: SPACE_A, serviceKind: "cloudflare" },
      nowMs,
    );
    expect(eligible.map((c) => c.id)).toEqual([
      SilanCredentialId.make("cf-space-a"),
      SilanCredentialId.make("cf-global"),
      SilanCredentialId.make("gh-global"),
    ]);
  });

  it("resolves save options and safe https urls for credential requests", () => {
    expect(
      resolveDefaultRequestSaveOption({
        spaceId: SPACE_A,
        suggestedScope: "space",
        saveMode: "vault",
      }),
    ).toBe("space");
    expect(
      resolveDefaultRequestSaveOption({
        spaceId: null,
        suggestedScope: "space",
        saveMode: "vault",
      }),
    ).toBe("global");
    expect(
      resolveDefaultRequestSaveOption({
        spaceId: SPACE_A,
        suggestedScope: "space",
        saveMode: "oneTime",
      }),
    ).toBe("oneTime");

    expect(
      resolveRequestSavePayload("oneTime", { spaceId: SPACE_A, suggestedScope: "space" }),
    ).toEqual({ scope: "space", saveMode: "oneTime" });
    expect(
      resolveRequestSavePayload("global", { spaceId: SPACE_A, suggestedScope: "space" }),
    ).toEqual({
      scope: "global",
      saveMode: "vault",
    });

    expect(parseCredentialRequestSafeUrl("https://github.com/settings/tokens")).toEqual({
      href: "https://github.com/settings/tokens",
      host: "github.com",
      displayUrl: "github.com/settings/tokens",
    });
    expect(parseCredentialRequestSafeUrl("javascript:alert(1)")).toBeNull();
    expect(parseCredentialRequestSafeUrl("http://insecure.example.com")).toBeNull();
  });

  it("intercepts high-confidence secrets on send, skips IME composition, near-misses, and acknowledged text", () => {
    const token = fakeSecret("ghp_", "9Kp4mQ7rX2vN8wL3zT6cB1yF5hJ0dS8aE4uR");
    const draft = `Push release tag with ${token} please`;

    // Must not fire during IME composition.
    expect(
      evaluateComposerSecretInterception({
        text: draft,
        isComposing: true,
        acknowledgedText: null,
      }),
    ).toEqual({ kind: "allow" });

    // Fires on plain send.
    const decision = evaluateComposerSecretInterception({
      text: draft,
      isComposing: false,
      acknowledgedText: null,
    });
    expect(decision.kind).toBe("intercept");
    if (decision.kind === "intercept") {
      expect(decision.primaryMatch.kind).toBe("github");
      expect(decision.primaryMatch.previewHint).toBe("ghp_••••E4uR");
      // Raw secret must never be attached to the match object.
      expect(JSON.stringify(decision.primaryMatch)).not.toContain(token);
      expect(stripDetectedSecretsFromDraft(draft, decision.matches, "[removed secret]")).toBe(
        "Push release tag with [removed secret] please",
      );
    }

    // Explicit "Send anyway" acknowledges exact text.
    expect(
      evaluateComposerSecretInterception({
        text: draft,
        isComposing: false,
        acknowledgedText: draft,
      }),
    ).toEqual({ kind: "allow" });

    // Near-miss placeholder does not trigger interception.
    const placeholder = fakeSecret("ghp_", "example_placeholder_not_real_token_1234567890");
    expect(
      evaluateComposerSecretInterception({
        text: `Docs sample: ${placeholder}`,
        isComposing: false,
        acknowledgedText: null,
      }),
    ).toEqual({ kind: "allow" });

    // Already substituted credential reference does not trigger interception.
    expect(
      evaluateComposerSecretInterception({
        text: "Use [cred:github-main] to push",
        isComposing: false,
        acknowledgedText: null,
      }),
    ).toEqual({ kind: "allow" });
  });

  it("parses [cred:<slug>] segments and resolves work credential bindings with digests only", () => {
    expect(
      parseCredentialReferenceSegments("Deploy with [cred:cf-pages] and [cred:github_main]."),
    ).toEqual([
      { kind: "text", start: 0, text: "Deploy with " },
      { kind: "credentialRef", start: 12, slug: "cf-pages", raw: "[cred:cf-pages]" },
      { kind: "text", start: 27, text: " and " },
      { kind: "credentialRef", start: 32, slug: "github_main", raw: "[cred:github_main]" },
      { kind: "text", start: 50, text: "." },
    ]);

    const credId = SilanCredentialId.make("cred-gh");
    const activeCred = makeCred({ id: credId, slug: "github-main", previewHint: "ghp_••••9f2a" });
    const revokedCred = makeCred({
      id: SilanCredentialId.make("cred-gh-old"),
      slug: "github-main",
      revokedAt: IsoDateTime.make("2026-12-01T12:00:00.000Z"),
    });
    expect(
      resolveCredentialForChip({ slug: "github-main", credentials: [revokedCred, activeCred] })?.id,
    ).toBe(credId);

    const work = {
      credentialBindings: [{ credentialId: credId, envVar: "GITHUB_TOKEN" }],
      approval: {
        credentialDisclosures: [
          {
            credentialId: credId,
            credentialName: "GitHub Personal Token",
            envVar: "GITHUB_TOKEN",
            targetKind: "work" as const,
            targetId: SilanWorkId.make("a".repeat(32)),
            targetLabel: "Push release tag",
          },
        ],
      },
    } as Pick<SilanWork, "credentialBindings" | "approval">;

    expect(resolveWorkCredentialBindings(work, [activeCred])).toEqual([
      {
        credentialId: credId,
        envVar: "GITHUB_TOKEN",
        name: "GitHub Personal Token",
        digest: "ghp_••••9f2a",
        slug: "github-main",
        credential: activeCred,
      },
    ]);

    // When credentials list is unavailable (restricted remote client), falls back to disclosure name + masked digest.
    expect(resolveWorkCredentialBindings(work, [])).toEqual([
      {
        credentialId: credId,
        envVar: "GITHUB_TOKEN",
        name: "GitHub Personal Token",
        digest: "••••",
        slug: null,
        credential: null,
      },
    ]);
  });
});
