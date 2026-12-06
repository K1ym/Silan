import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  IsoDateTime,
  SecretProviderId,
  SecretReferencePath,
  type SecretReference,
} from "@t3tools/contracts";
import {
  SilanConversationId,
  SilanPrincipalId,
  SilanRunId,
  SilanScopeId,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as SilanCredentials from "./SilanCredentials.ts";
import type { SilanOwner } from "./SilanStore.ts";

const owner: SilanOwner = {
  environmentId: EnvironmentId.make("cred-test-env"),
  ownerScope: SilanScopeId.make("personal:local-owner"),
  principalId: SilanPrincipalId.make("local-owner"),
};

const spaceA = SilanSpaceId.make("space-alpha");
const spaceB = SilanSpaceId.make("space-beta");
const candidateSpace = SilanSpaceId.make("space-candidate");
const externalProvider = SecretProviderId.make("onepassword-main");
const decodeRefPath = Schema.decodeUnknownSync(SecretReferencePath);

const seedSpaces = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const now = "2026-12-01T00:00:00.000Z";
  yield* sql`
    INSERT INTO silan_scope_states (
      environment_id, owner_scope, owner_principal_id, scope_context_epoch, event_sequence, created_at, updated_at
    ) VALUES (${owner.environmentId}, ${owner.ownerScope}, ${owner.principalId}, 0, 0, ${now}, ${now})
    ON CONFLICT (environment_id, owner_scope) DO NOTHING
  `;
  for (const [id, status, adopted] of [
    [spaceA, "active", 1],
    [spaceB, "active", 1],
    [candidateSpace, "candidate", 0],
  ] as const) {
    yield* sql`
      INSERT INTO silan_spaces (
        environment_id, owner_scope, space_id, author_principal_id, revision,
        title, goal, origin, status, adopted, created_at, updated_at
      ) VALUES (
        ${owner.environmentId}, ${owner.ownerScope}, ${id}, ${owner.principalId}, 1,
        ${`Title ${id}`}, ${`Goal ${id}`}, 'userStated', ${status}, ${adopted}, ${now}, ${now}
      )
    `;
  }
});

interface ResolverHarness {
  readonly values: Map<string, string | undefined>;
  readonly invalidated: Array<ReadonlyArray<SecretReference> | undefined>;
  readonly layer: Layer.Layer<SecretResolver.SecretResolver>;
}

function makeResolverHarness(initial: Record<string, string> = {}): ResolverHarness {
  const values = new Map<string, string | undefined>(Object.entries(initial));
  const invalidated: Array<ReadonlyArray<SecretReference> | undefined> = [];
  const layer = Layer.succeed(SecretResolver.SecretResolver, {
    read: (refs) =>
      Effect.sync(() => refs.map((ref) => values.get(`${ref.provider}:${ref.reference}`))),
    invalidate: (refs) =>
      Effect.sync(() => {
        invalidated.push(refs);
      }),
    label: (provider) => Effect.succeed(String(provider)),
  });
  return { values, invalidated, layer };
}

function makeTestLayer(
  options: {
    readonly resolver?: Layer.Layer<SecretResolver.SecretResolver>;
    readonly capturedLogs?: Array<string>;
  } = {},
) {
  const configLayer = ServerConfig.layerTest(process.cwd(), { prefix: "silan-cred-test-" });
  const secretStoreLayer = ServerSecretStore.layer.pipe(
    Layer.provide(configLayer),
    Layer.provide(NodeCrypto.layer),
  );
  const resolverLayer = options.resolver ?? makeResolverHarness().layer;
  const baseDeps = Layer.mergeAll(
    SqlitePersistence.layerMemory,
    secretStoreLayer,
    resolverLayer,
    NodeCrypto.layer,
  );
  const serviceLayer = SilanCredentials.layer.pipe(Layer.provideMerge(baseDeps));
  const withLogs = options.capturedLogs
    ? serviceLayer.pipe(
        Layer.provideMerge(
          Logger.layer(
            [
              Logger.make((entry) => {
                options.capturedLogs!.push(
                  JSON.stringify({
                    message: entry.message,
                    cause: String(entry.cause),
                  }),
                );
              }),
            ],
            { mergeWithExisting: false },
          ),
        ),
      )
    : serviceLayer;
  return withLogs.pipe(Layer.provide(NodeServices.layer));
}

const dumpAllSilanTables = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'silan_%'
  `;
  const chunks: Array<string> = [];
  for (const { name } of tables) {
    const rows = yield* sql`SELECT * FROM ${sql(name)}`;
    chunks.push(JSON.stringify(rows));
  }
  return chunks.join("\n");
});

describe("SilanCredentials", () => {
  it.effect(
    "keeps plaintext out of SQLite, logs, RPC responses, and errors across create, list, rotate, updateScope, and revoke",
    () => {
      const capturedLogs: Array<string> = [];
      const secretV1 = "ghp_superSecretInitialTokenValue9f2a";
      const secretV2 = "ghp_superSecretRotatedTokenValue4b1c";

      return Effect.gen(function* () {
        const creds = yield* SilanCredentials.SilanCredentials;
        const store = yield* ServerSecretStore.ServerSecretStore;
        yield* seedSpaces;

        const created = yield* creds.create(owner, {
          name: "GitHub Main",
          slug: "github-main",
          spaceId: null,
          serviceKind: "github",
          envVarName: "GITHUB_TOKEN",
          source: { kind: "local", value: secretV1 },
        });

        assert.strictEqual(created.credential.previewHint, "ghp_••••9f2a");
        assert.strictEqual(created.credential.storageKind, "local");
        assert.notInclude(JSON.stringify(created), secretV1);

        // Stored bytes live in ServerSecretStore under silan-cred-<id>.
        const storedBytes = yield* store.get(
          SilanCredentials.credentialSecretKey(created.credential.id),
        );
        if (Option.isNone(storedBytes)) assert.fail("expected stored secret bytes");
        assert.strictEqual(new TextDecoder().decode(storedBytes.value), secretV1);

        // List returns metadata only.
        const listed = yield* creds.list(owner, {});
        assert.lengthOf(listed.credentials, 1);
        assert.notInclude(JSON.stringify(listed), secretV1);

        // Rotate keeps the exact same credentialId and swaps the secret value.
        const rotated = yield* creds.rotate(owner, {
          credentialId: created.credential.id,
          source: { kind: "local", value: secretV2 },
        });
        assert.strictEqual(rotated.credential.id, created.credential.id);
        assert.strictEqual(rotated.credential.previewHint, "ghp_••••4b1c");
        assert.isNotNull(rotated.credential.rotatedAt);
        assert.notInclude(JSON.stringify(rotated), secretV1);
        assert.notInclude(JSON.stringify(rotated), secretV2);

        const resolved = yield* creds.resolveForExecution(owner, {
          credentialId: created.credential.id,
          spaceId: null,
          target: "silanMcp",
          actorKind: "silanMcp",
          actorRef: "mcp:srv1:lookup",
        });
        assert.strictEqual(resolved.value, secretV2);
        assert.strictEqual(resolved.credential.id, created.credential.id);
        assert.isNotNull(resolved.credential.lastUsedAt);

        // Update scope records scope_changed and preserves metadata safety.
        const scoped = yield* creds.updateScope(owner, {
          credentialId: created.credential.id,
          spaceId: spaceA,
          usagePolicy: "autoInScope",
        });
        assert.strictEqual(scoped.credential.spaceId, spaceA);
        assert.strictEqual(scoped.credential.usagePolicy, "autoInScope");

        // Error path (foreign space denial) must not leak plaintext.
        const denied = yield* creds
          .resolveForExecution(owner, {
            credentialId: created.credential.id,
            spaceId: spaceB,
            target: "silanMcp",
            actorKind: "silanMcp",
            actorRef: "mcp:srv1:lookup",
          })
          .pipe(Effect.flip);
        assert.strictEqual(denied.reason, "invalidScope");
        assert.notInclude(JSON.stringify(denied), secretV2);
        assert.notInclude(denied.message, secretV2);

        // Revoke removes secret immediately and blocks further resolution.
        const revoked = yield* creds.revoke(owner, { credentialId: created.credential.id });
        assert.isFalse(revoked.purged);
        assert.isTrue(
          Option.isNone(
            yield* store.get(SilanCredentials.credentialSecretKey(created.credential.id)),
          ),
        );

        const afterRevoke = yield* creds
          .resolveForExecution(owner, {
            credentialId: created.credential.id,
            spaceId: spaceA,
            target: "silanMcp",
            actorKind: "silanMcp",
            actorRef: "mcp:srv1:lookup",
          })
          .pipe(Effect.flip);
        assert.strictEqual(afterRevoke.reason, "revoked");
        assert.notInclude(JSON.stringify(afterRevoke), secretV2);

        // Audit trail records create, rotate, resolve(used), updateScope(scope_changed), revoke.
        const audit = yield* creds.listAudit(owner, { credentialId: created.credential.id });
        assert.deepStrictEqual(
          new Set(audit.map((entry) => entry.action)),
          new Set(["created", "rotated", "used", "scope_changed", "revoked"]),
        );
        const usedEntry = audit.find((entry) => entry.action === "used");
        assert.strictEqual(usedEntry?.actorKind, "silanMcp");
        assert.strictEqual(usedEntry?.actorRef, "mcp:srv1:lookup");

        // Verify ZERO plaintext in any SQLite table and ZERO plaintext in logs.
        const dbDump = yield* dumpAllSilanTables;
        assert.notInclude(dbDump, secretV1);
        assert.notInclude(dbDump, secretV2);
        const logDump = capturedLogs.join("\n");
        assert.notInclude(logDump, secretV1);
        assert.notInclude(logDump, secretV2);
      }).pipe(Effect.provide(makeTestLayer({ capturedLogs })));
    },
  );

  it.effect(
    "enforces space isolation, active-space eligibility, target allowlists, and slug reuse after revoke",
    () =>
      Effect.gen(function* () {
        const creds = yield* SilanCredentials.SilanCredentials;
        const sql = yield* SqlClient.SqlClient;
        yield* seedSpaces;

        // Candidate space cannot be assigned.
        const candidateErr = yield* creds
          .create(owner, {
            name: "Candidate Secret",
            spaceId: candidateSpace,
            source: { kind: "local", value: "cf_token_candidate_1234567890" },
          })
          .pipe(Effect.flip);
        assert.strictEqual(candidateErr.reason, "invalidScope");

        const globalCred = yield* creds.create(owner, {
          name: "Global Token",
          slug: "shared-token",
          spaceId: null,
          source: { kind: "local", value: "global_token_value_1234567890" },
          allowedTargets: ["silanMcp"],
        });
        const spaceACred = yield* creds.create(owner, {
          name: "Space A Token",
          slug: "space-a-token",
          spaceId: spaceA,
          source: { kind: "local", value: "space_a_token_value_1234567890" },
        });

        // Duplicate active slug is rejected.
        const slugDup = yield* creds
          .create(owner, {
            name: "Dup",
            slug: "space-a-token",
            spaceId: spaceB,
            source: { kind: "local", value: "other_secret_value_1234567890" },
          })
          .pipe(Effect.flip);
        assert.strictEqual(slugDup.reason, "slugConflict");

        // Space-eligible list: spaceB sees only global; spaceA sees global + spaceA.
        const forSpaceB = yield* creds.list(owner, { spaceId: spaceB, scopeMode: "eligible" });
        assert.deepStrictEqual(
          forSpaceB.credentials.map((c) => c.id),
          [globalCred.credential.id],
        );
        const forSpaceA = yield* creds.list(owner, { spaceId: spaceA, scopeMode: "eligible" });
        assert.deepStrictEqual(
          new Set(forSpaceA.credentials.map((c) => c.id)),
          new Set([globalCred.credential.id, spaceACred.credential.id]),
        );

        // Foreign space & unscoped resolution are denied for spaceA credential.
        for (const foreignSpace of [spaceB, null] as const) {
          const denied = yield* creds
            .resolveForExecution(owner, {
              credentialId: spaceACred.credential.id,
              spaceId: foreignSpace,
              target: "silanMcp",
              actorKind: "silanMcp",
              actorRef: "mcp:test",
            })
            .pipe(Effect.flip);
          assert.strictEqual(denied.reason, "invalidScope");
        }

        // Same space succeeds.
        const okA = yield* creds.resolveForExecution(owner, {
          credentialId: spaceACred.credential.id,
          spaceId: spaceA,
          target: "silanMcp",
          actorKind: "silanMcp",
          actorRef: "mcp:test",
        });
        assert.strictEqual(okA.value, "space_a_token_value_1234567890");

        // Disallowed target is denied.
        const targetDenied = yield* creds
          .resolveForExecution(owner, {
            credentialId: globalCred.credential.id,
            spaceId: spaceA,
            target: "work",
            actorKind: "work",
            actorRef: "work:1",
          })
          .pipe(Effect.flip);
        assert.strictEqual(targetDenied.reason, "targetDenied");

        // Abandoning spaceA blocks execution resolution until reopened.
        yield* sql`
          UPDATE silan_spaces SET status = 'abandoned'
          WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope} AND space_id = ${spaceA}
        `;
        const abandonedDenied = yield* creds
          .resolveForExecution(owner, {
            credentialId: spaceACred.credential.id,
            spaceId: spaceA,
            target: "silanMcp",
            actorKind: "silanMcp",
            actorRef: "mcp:test",
          })
          .pipe(Effect.flip);
        assert.strictEqual(abandonedDenied.reason, "invalidScope");

        // Revoking allows reusing the same slug on a fresh credential.
        yield* creds.revoke(owner, { credentialId: spaceACred.credential.id });
        const recreated = yield* creds.create(owner, {
          name: "Space A Token v2",
          slug: "space-a-token",
          spaceId: spaceB,
          source: { kind: "local", value: "space_b_new_token_1234567890" },
        });
        assert.notStrictEqual(recreated.credential.id, spaceACred.credential.id);
      }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect(
    "resolves external_ref credentials through SecretResolver and cleans up local files when rotating to external_ref",
    () => {
      const extPath = decodeRefPath("op://Dev/Cloudflare/token");
      const extSecret = "cf_live_external_secret_1234567890abcd";
      const harness = makeResolverHarness({ [`${externalProvider}:${extPath}`]: extSecret });

      return Effect.gen(function* () {
        const creds = yield* SilanCredentials.SilanCredentials;
        const store = yield* ServerSecretStore.ServerSecretStore;
        yield* seedSpaces;

        const created = yield* creds.create(owner, {
          name: "Cloudflare",
          serviceKind: "cloudflare",
          envVarName: "CLOUDFLARE_API_TOKEN",
          source: { kind: "local", value: "cf_local_secret_value_00001111" },
        });
        assert.isTrue(
          Option.isSome(
            yield* store.get(SilanCredentials.credentialSecretKey(created.credential.id)),
          ),
        );

        // Rotate from local -> external_ref removes the local .bin file and keeps the same ID.
        const rotated = yield* creds.rotate(owner, {
          credentialId: created.credential.id,
          source: {
            kind: "external_ref",
            externalProviderId: externalProvider,
            externalReference: extPath,
          },
        });
        assert.strictEqual(rotated.credential.id, created.credential.id);
        assert.strictEqual(rotated.credential.storageKind, "external_ref");
        assert.strictEqual(rotated.credential.previewHint, "external");
        assert.isTrue(
          Option.isNone(
            yield* store.get(SilanCredentials.credentialSecretKey(created.credential.id)),
          ),
        );

        const resolved = yield* creds.resolveForExecution(owner, {
          credentialId: created.credential.id,
          spaceId: null,
          target: "silanMcp",
          actorKind: "silanMcp",
          actorRef: "mcp:cf:deploy",
        });
        assert.strictEqual(resolved.value, extSecret);

        const dbDump = yield* dumpAllSilanTables;
        assert.notInclude(dbDump, extSecret);

        // Revoking an external_ref invalidates SecretResolver cache and blocks resolution.
        const prevInvalidations = harness.invalidated.length;
        yield* creds.revoke(owner, { credentialId: created.credential.id });
        assert.isAbove(harness.invalidated.length, prevInvalidations);
        const afterRevoke = yield* creds
          .resolveForExecution(owner, {
            credentialId: created.credential.id,
            spaceId: null,
            target: "silanMcp",
            actorKind: "silanMcp",
            actorRef: "mcp:cf:deploy",
          })
          .pipe(Effect.flip);
        assert.strictEqual(afterRevoke.reason, "revoked");
      }).pipe(Effect.provide(makeTestLayer({ resolver: harness.layer })));
    },
  );

  it.effect(
    "cleans up metadata, request, audit rows, and secret files via revoke(purge), purgeSpaceCredentials, and request purge hooks",
    () =>
      Effect.gen(function* () {
        const creds = yield* SilanCredentials.SilanCredentials;
        const store = yield* ServerSecretStore.ServerSecretStore;
        const sql = yield* SqlClient.SqlClient;
        yield* seedSpaces;

        const c1 = yield* creds.create(owner, {
          name: "Purge Me",
          spaceId: null,
          source: { kind: "local", value: "ghp_purgeTargetSecretValue1111" },
        });
        const c2 = yield* creds.create(owner, {
          name: "Space A Cred",
          spaceId: spaceA,
          source: { kind: "local", value: "ghp_spaceASecretValue2222" },
        });
        const cGlobal = yield* creds.create(owner, {
          name: "Keep Global",
          spaceId: null,
          source: { kind: "local", value: "ghp_keepGlobalSecretValue3333" },
        });

        const convId = SilanConversationId.make("conv-1");
        const now = "2026-12-01T00:00:00.000Z";
        yield* sql`
          INSERT INTO silan_credential_requests (
            request_id, environment_id, owner_scope, conversation_id, space_id,
            status, label, reason, suggested_scope, save_mode, credential_id,
            auto_continue, expires_at, created_at
          ) VALUES
            ('req-c1', ${owner.environmentId}, ${owner.ownerScope}, ${convId}, NULL,
             'saved', 'GH', 'need', 'global', 'vault', ${c1.credential.id}, 1, NULL, ${now}),
            ('req-space-a', ${owner.environmentId}, ${owner.ownerScope}, ${convId}, ${spaceA},
             'saved', 'GH A', 'need', 'space', 'vault', ${c2.credential.id}, 1, NULL, ${now}),
            ('req-expired', ${owner.environmentId}, ${owner.ownerScope}, 'conv-2', NULL,
             'pending', 'Temp', 'need', 'global', 'oneTime', NULL, 1, '2026-11-30T00:00:00.000Z', ${now}),
            ('req-conv-only', ${owner.environmentId}, ${owner.ownerScope}, ${convId}, NULL,
             'pending', 'Conv', 'need', 'global', 'vault', NULL, 1, '2026-12-05T00:00:00.000Z', ${now}),
            ('req-temp-global', ${owner.environmentId}, ${owner.ownerScope}, ${convId}, NULL,
             'saved', 'Temp Global', 'need', 'global', 'oneTime', ${cGlobal.credential.id}, 1, '2026-12-02T00:00:00.000Z', ${now})
        `;

        // Temporary oneTime credential exposes its linked expiresAt in list().
        const listedBeforePurge = yield* creds.list(owner, {});
        assert.strictEqual(
          listedBeforePurge.credentials.find((c) => c.id === cGlobal.credential.id)?.expiresAt,
          "2026-12-02T00:00:00.000Z",
        );
        assert.isUndefined(
          listedBeforePurge.credentials.find((c) => c.id === c1.credential.id)?.expiresAt,
        );

        // 1. revoke with purge: true removes .bin + credential + audit + linked request.
        const purged = yield* creds.revoke(owner, {
          credentialId: c1.credential.id,
          purge: true,
        });
        assert.isTrue(purged.purged);
        assert.isTrue(
          Option.isNone(yield* store.get(SilanCredentials.credentialSecretKey(c1.credential.id))),
        );
        assert.deepStrictEqual(
          yield* sql`SELECT credential_id FROM silan_credentials WHERE credential_id = ${c1.credential.id}`,
          [],
        );
        assert.deepStrictEqual(
          yield* sql`SELECT audit_id FROM silan_credential_audit WHERE credential_id = ${c1.credential.id}`,
          [],
        );
        assert.deepStrictEqual(
          yield* sql`SELECT request_id FROM silan_credential_requests WHERE request_id = 'req-c1'`,
          [],
        );

        // 2. purgeSpaceCredentials cleans up spaceA without touching cGlobal.
        const spaceDeleted = yield* creds.purgeSpaceCredentials(owner, spaceA);
        assert.strictEqual(spaceDeleted, 1);
        assert.isTrue(
          Option.isNone(yield* store.get(SilanCredentials.credentialSecretKey(c2.credential.id))),
        );
        assert.deepStrictEqual(
          yield* sql`SELECT request_id FROM silan_credential_requests WHERE request_id = 'req-space-a'`,
          [],
        );
        assert.deepStrictEqual(
          (yield* creds.list(owner, {})).credentials.map((c) => c.id),
          [cGlobal.credential.id],
        );

        // 3. purgeExpiredRequests removes expired request only.
        const expiredDeleted = yield* creds.purgeExpiredRequests(
          owner,
          IsoDateTime.make("2026-12-01T12:00:00.000Z"),
        );
        assert.strictEqual(expiredDeleted, 1);

        // 4. purgeConversationRequests cleans up conversation requests.
        const convDeleted = yield* creds.purgeConversationRequests(owner, convId);
        assert.strictEqual(convDeleted, 2);
        assert.deepStrictEqual(yield* sql`SELECT request_id FROM silan_credential_requests`, []);
      }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect(
    "allows re-requesting a declined credential with a new id while preserving old records, and rate-limits after 2 declines within 10 minutes",
    () =>
      Effect.gen(function* () {
        yield* seedSpaces;
        const creds = yield* SilanCredentials.SilanCredentials;
        const convA = SilanConversationId.make("conv-decline-retry-a");
        const convB = SilanConversationId.make("conv-decline-retry-b");
        const runA = SilanRunId.make("run-decline-retry-a");
        const runB = SilanRunId.make("run-decline-retry-b");
        const t0 = Date.parse("2026-12-04T00:00:00.000Z");
        yield* TestClock.setTime(t0);

        // 1. Create and decline first request.
        const first = yield* creds.createCredentialRequest(owner, {
          conversationId: convA,
          runId: runA,
          spaceId: spaceA,
          label: "GitHub Deploy Token",
          reason: "Push release branch",
          serviceKind: "github",
          suggestedScope: "space",
        });
        assert.strictEqual(first.deduplicated, false);

        const decline1 = yield* creds.resolveCredentialRequest(owner, {
          commandId: CommandId.make("cmd-decline-1"),
          requestId: first.request.id,
          reply: { action: "decline" },
        });
        assert.strictEqual(decline1.outcome, "declined");
        assert.strictEqual(decline1.request.status, "cancelled");

        // 2. Re-requesting the declined demand generates a new id and preserves the old record.
        const second = yield* creds.reissueDeclinedRequest(owner, first.request.id);
        assert.strictEqual(second.deduplicated, false);
        assert.notStrictEqual(second.request.id, first.request.id);
        assert.strictEqual(second.request.status, "pending");
        assert.strictEqual(second.request.autoContinue, true);

        const listedAfterReissue = yield* creds.listCredentialRequests(owner, {
          conversationId: convA,
        });
        assert.strictEqual(listedAfterReissue.length, 2);
        assert.strictEqual(
          listedAfterReissue.find((r) => r.id === first.request.id)?.status,
          "cancelled",
        );
        assert.strictEqual(
          listedAfterReissue.find((r) => r.id === second.request.id)?.status,
          "pending",
        );

        // 3. Decline the 2nd request 2 minutes later -> 2 declines in 10 min window.
        yield* TestClock.adjust("2 minutes");
        const decline2 = yield* creds.resolveCredentialRequest(owner, {
          commandId: CommandId.make("cmd-decline-2"),
          requestId: second.request.id,
          reply: { action: "decline" },
        });
        assert.strictEqual(decline2.outcome, "declined");

        // 4. 3rd request within 10 minutes is blocked by anti-spam rate limit (both create & reissue).
        yield* TestClock.adjust("7 minutes"); // t0 + 9 min
        const blockedCreate = yield* creds
          .createCredentialRequest(owner, {
            conversationId: convA,
            runId: runA,
            spaceId: spaceA,
            label: "  github deploy token  ",
            reason: "Try again too soon",
            serviceKind: "github",
            suggestedScope: "space",
          })
          .pipe(Effect.flip);
        assert.strictEqual(blockedCreate.reason, "requestRateLimited");

        const blockedReissue = yield* creds
          .reissueDeclinedRequest(owner, second.request.id)
          .pipe(Effect.flip);
        assert.strictEqual(blockedReissue.reason, "requestRateLimited");

        // 5. Different demand in same conversation and same demand in different conversation are unaffected.
        const diffDemand = yield* creds.createCredentialRequest(owner, {
          conversationId: convA,
          runId: runA,
          spaceId: spaceA,
          label: "Cloudflare API Token",
          reason: "Deploy worker",
          serviceKind: "cloudflare",
          suggestedScope: "space",
        });
        assert.strictEqual(diffDemand.request.status, "pending");

        const diffConv = yield* creds.createCredentialRequest(owner, {
          conversationId: convB,
          runId: runB,
          spaceId: spaceA,
          label: "GitHub Deploy Token",
          reason: "Push release branch in another conversation",
          serviceKind: "github",
          suggestedScope: "space",
        });
        assert.strictEqual(diffConv.request.status, "pending");

        // 6. Once 10 minutes pass after the 1st decline (t0 + 10m), only 1 decline remains in window -> allowed again.
        yield* TestClock.adjust("1 minute"); // t0 + 10 min
        const third = yield* creds.createCredentialRequest(owner, {
          requestId: second.request.id,
          conversationId: convA,
          runId: runA,
          spaceId: spaceA,
          label: "GitHub Deploy Token",
          reason: "User asked to try again",
          serviceKind: "github",
          suggestedScope: "space",
        });
        assert.strictEqual(third.deduplicated, false);
        assert.notStrictEqual(third.request.id, first.request.id);
        assert.notStrictEqual(third.request.id, second.request.id);
        assert.strictEqual(third.request.status, "pending");

        const allConvA = yield* creds.listCredentialRequests(owner, { conversationId: convA });
        assert.strictEqual(
          allConvA.filter((r) => r.label === "GitHub Deploy Token" && r.status === "cancelled")
            .length,
          2,
        );
        assert.strictEqual(
          allConvA.filter((r) => r.label === "GitHub Deploy Token" && r.status === "pending")
            .length,
          1,
        );
      }).pipe(Effect.provide(makeTestLayer())),
  );

  it("masks preview hints safely and redacts plaintext, URL-encoded, and Base64 variants", () => {
    assert.strictEqual(
      SilanCredentials.buildCredentialPreviewHint({ kind: "local", value: "short123" }),
      "••••",
    );
    assert.strictEqual(
      SilanCredentials.buildCredentialPreviewHint({ kind: "local", value: "ghp_12345678901" }),
      "••••",
    );
    assert.strictEqual(
      SilanCredentials.buildCredentialPreviewHint({
        kind: "local",
        value: "-----BEGIN PRIVATE KEY-----\nabcdefgh12345678\n-----END PRIVATE KEY-----",
      }),
      "••••",
    );
    assert.strictEqual(
      SilanCredentials.buildCredentialPreviewHint({
        kind: "local",
        value: "ghp_1234567890abcdef9f2a",
      }),
      "ghp_••••9f2a",
    );
    assert.strictEqual(
      SilanCredentials.buildCredentialPreviewHint({
        kind: "local",
        value: "AKIAIOSFODNN7EXAMPLE",
      }),
      "AKIA••••MPLE",
    );
    assert.strictEqual(
      SilanCredentials.buildCredentialPreviewHint({
        kind: "local",
        value: "cfut_1234567890abcdef1d40",
      }),
      "cfut_••••1d40",
    );
    assert.strictEqual(
      SilanCredentials.buildCredentialPreviewHint({
        kind: "local",
        value: "plainsecretvalue123456789f2a",
      }),
      "••••9f2a",
    );
    assert.strictEqual(
      SilanCredentials.buildCredentialPreviewHint({ kind: "external_ref" }),
      "external",
    );

    const token = "ghp_secret/value+1234";
    const urlEncoded = encodeURIComponent(token);
    const b64 = Buffer.from(token, "utf8").toString("base64");
    const redacted = SilanCredentials.redactCredentialValues(
      {
        text: `raw=${token} url=${urlEncoded} b64=${b64}`,
        nested: [{ line: `Authorization: Bearer ${token}` }],
        count: 3,
      },
      [{ name: "GitHub Main", value: token }],
    );
    assert.deepStrictEqual(redacted, {
      text: "raw=[REDACTED:GitHub Main] url=[REDACTED:GitHub Main] b64=[REDACTED:GitHub Main]",
      nested: [{ line: "Authorization: Bearer [REDACTED:GitHub Main]" }],
      count: 3,
    });
  });

  it.effect(
    "populates lastUsedBy from the latest used audit entry in list without being overwritten by non-used audits",
    () =>
      Effect.gen(function* () {
        const creds = yield* SilanCredentials.SilanCredentials;
        yield* seedSpaces;

        const secretAlpha = ["ghp_", "alphaTokenValue", "1111"].join("");
        const secretAlphaV2 = ["ghp_", "alphaTokenValue", "2222"].join("");
        const secretBeta = ["cfut_", "betaTokenValue", "3333"].join("");
        const secretUnused = ["npm_", "unusedTokenValue", "4444"].join("");

        const alpha = yield* creds.create(owner, {
          name: "Alpha Deploy Token",
          spaceId: spaceA,
          serviceKind: "github",
          source: { kind: "local", value: secretAlpha },
        });
        const beta = yield* creds.create(owner, {
          name: "Beta Global Token",
          spaceId: null,
          serviceKind: "cloudflare",
          source: { kind: "local", value: secretBeta },
        });
        const unused = yield* creds.create(owner, {
          name: "Unused Token",
          spaceId: spaceA,
          serviceKind: "npm",
          source: { kind: "local", value: secretUnused },
        });

        assert.isUndefined(alpha.credential.lastUsedBy);
        assert.isUndefined(unused.credential.lastUsedBy);

        yield* TestClock.adjust("1 minute");
        yield* creds.resolveForExecution(owner, {
          credentialId: alpha.credential.id,
          spaceId: spaceA,
          target: "silanMcp",
          actorKind: "silanMcp",
          actorRef: "mcp:srv-github:release",
        });

        yield* TestClock.adjust("1 minute");
        const secondUse = yield* creds.resolveForExecution(owner, {
          credentialId: alpha.credential.id,
          spaceId: spaceA,
          target: "bot",
          actorKind: "bot",
          actorRef: "bot:bot_release:thread:t1",
        });
        assert.deepStrictEqual(secondUse.credential.lastUsedBy, {
          kind: "bot",
          label: "bot:bot_release:thread:t1",
        });

        // Rotating and revoking record user audits that must not replace lastUsedBy.
        yield* TestClock.adjust("1 minute");
        const rotated = yield* creds.rotate(owner, {
          credentialId: alpha.credential.id,
          source: { kind: "local", value: secretAlphaV2 },
        });
        assert.deepStrictEqual(rotated.credential.lastUsedBy, {
          kind: "bot",
          label: "bot:bot_release:thread:t1",
        });

        yield* TestClock.adjust("1 minute");
        yield* creds.resolveForExecution(owner, {
          credentialId: beta.credential.id,
          spaceId: spaceA,
          target: "work",
          actorKind: "work",
          actorRef: "work:work_preview:attempt:1",
        });
        yield* TestClock.adjust("1 minute");
        yield* creds.revoke(owner, { credentialId: alpha.credential.id });

        const listed = yield* creds.list(owner, {
          spaceId: spaceA,
          scopeMode: "eligible",
          includeRevoked: true,
        });
        const byId = new Map(listed.credentials.map((c) => [c.id, c] as const));
        assert.deepStrictEqual(byId.get(alpha.credential.id)?.lastUsedBy, {
          kind: "bot",
          label: "bot:bot_release:thread:t1",
        });
        assert.deepStrictEqual(byId.get(beta.credential.id)?.lastUsedBy, {
          kind: "work",
          label: "work:work_preview:attempt:1",
        });
        assert.isUndefined(byId.get(unused.credential.id)?.lastUsedBy);
      }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect(
    "automatically purges expired oneTime credential ciphertexts on periodic sweep without manual calls",
    () =>
      Effect.gen(function* () {
        const purgedKey = yield* Deferred.make<string>();
        const configLayer = ServerConfig.layerTest(process.cwd(), { prefix: "silan-cred-purge-" });
        const rawSecretStoreLayer = ServerSecretStore.layer.pipe(
          Layer.provide(configLayer),
          Layer.provide(NodeCrypto.layer),
        );
        const observedSecretStoreLayer = Layer.effect(
          ServerSecretStore.ServerSecretStore,
          Effect.gen(function* () {
            const inner = yield* ServerSecretStore.ServerSecretStore;
            return {
              ...inner,
              remove: (key) =>
                inner
                  .remove(key)
                  .pipe(Effect.tap(() => Deferred.succeed(purgedKey, key).pipe(Effect.asVoid))),
            };
          }),
        ).pipe(Layer.provide(rawSecretStoreLayer));
        const testLayer = SilanCredentials.layer.pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              SqlitePersistence.layerMemory,
              observedSecretStoreLayer,
              makeResolverHarness().layer,
              NodeCrypto.layer,
            ),
          ),
          Layer.provide(NodeServices.layer),
        );

        yield* Effect.gen(function* () {
          yield* seedSpaces;
          const creds = yield* SilanCredentials.SilanCredentials;
          const store = yield* ServerSecretStore.ServerSecretStore;
          const sql = yield* SqlClient.SqlClient;
          const t0 = Date.parse("2026-12-05T00:00:00.000Z");
          yield* TestClock.setTime(t0);

          const createdReq = yield* creds.createCredentialRequest(owner, {
            conversationId: SilanConversationId.make("conv-onetime-autopurge"),
            runId: SilanRunId.make("run-onetime-autopurge"),
            spaceId: null,
            label: "One-Time Token",
            reason: "Run single check",
            serviceKind: "github",
            suggestedScope: "global",
          });
          const oneTimeSecret = ["ghp_", "oneTimeAutoPurgeSecret9999"].join("");
          const resolved = yield* creds.resolveCredentialRequest(owner, {
            commandId: CommandId.make("cmd-onetime-autopurge"),
            requestId: createdReq.request.id,
            reply: {
              action: "saveNew",
              secret: oneTimeSecret,
              name: "One-Time Deploy Token",
              scope: "global",
              saveMode: "oneTime",
            },
          });
          assert.isDefined(resolved.credential);
          const credId = resolved.credential!.id;
          const secretKey = SilanCredentials.credentialSecretKey(credId);
          assert.isTrue(Option.isSome(yield* store.get(secretKey)));

          // Advance past the 24h TTL + periodic sweep interval without manually calling purgeExpiredRequests.
          yield* TestClock.adjust("25 hours");
          const removedKey = yield* Deferred.await(purgedKey);
          assert.strictEqual(removedKey, secretKey);

          // Acquire the service gate via expirePendingRequests so the sweep's trailing SQL deletes have committed.
          yield* creds.expirePendingRequests(owner);

          assert.isTrue(Option.isNone(yield* store.get(secretKey)));
          assert.deepStrictEqual(
            yield* sql`SELECT credential_id FROM silan_credentials WHERE credential_id = ${credId}`,
            [],
          );
          assert.deepStrictEqual(
            yield* sql`SELECT request_id FROM silan_credential_requests WHERE request_id = ${createdReq.request.id}`,
            [],
          );
        }).pipe(Effect.provide(testLayer));
      }),
  );
});
