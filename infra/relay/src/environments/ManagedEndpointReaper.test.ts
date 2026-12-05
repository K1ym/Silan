import { describe, expect, it } from "@effect/vitest";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as TestClock from "effect/testing/TestClock";

import * as RelayConfiguration from "../Config.ts";
import * as ManagedEndpointAllocations from "./ManagedEndpointAllocations.ts";
import * as ManagedEndpointProvider from "./ManagedEndpointProvider.ts";
import * as ManagedEndpointReaper from "./ManagedEndpointReaper.ts";

const NOW = "2026-08-25T12:00:00.000Z";
const NOW_MILLIS = DateTime.makeUnsafe(NOW).epochMilliseconds;
const PREFIX = "t3coderelay-managedendpoint-prod-";

function tunnel(input: {
  readonly id: string;
  readonly suffix: string;
  readonly status: "down" | "inactive" | "healthy" | "degraded";
  readonly timestamp?: string | null;
  readonly prefix?: string;
}): ManagedEndpointProvider.ManagedEndpointTunnel {
  return {
    id: input.id,
    name: `${input.prefix ?? PREFIX}${input.suffix}`,
    status: input.status,
    ...(input.timestamp === undefined
      ? {}
      : input.status === "inactive"
        ? { createdAt: input.timestamp }
        : { connsInactiveAt: input.timestamp }),
  };
}

function recoverableOwners(
  tunnels: ReadonlyArray<ManagedEndpointProvider.ManagedEndpointTunnel>,
): ReadonlyArray<ManagedEndpointAllocations.ManagedEndpointTunnelAllocation> {
  return tunnels.map((entry) => allocation({ tunnelId: entry.id!, recoveryEnabled: true }));
}

function allocation(input: {
  readonly tunnelId: string | null;
  readonly recoveryEnabled: boolean;
}): ManagedEndpointAllocations.ManagedEndpointTunnelAllocation {
  return {
    userId: "user-1",
    environmentId: `environment-${input.tunnelId ?? "pending"}`,
    hostname: `${input.tunnelId ?? "pending"}.example.test`,
    tunnelId: input.tunnelId,
    tunnelName: `${PREFIX}aaaaaaaaaaaaaaaa`,
    dnsRecordId: "dns-1",
    readyAt: "2026-08-25T11:00:00.000Z",
    origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
    updatedAt: "2026-08-25T11:00:00.000Z",
    generation: 1,
    tunnelReleasedAt: null,
    recoveryEnabled: input.recoveryEnabled,
  };
}

function harness(input?: {
  readonly tunnels?: ReadonlyArray<ManagedEndpointProvider.ManagedEndpointTunnel>;
  readonly allocations?: ReadonlyArray<ManagedEndpointAllocations.ManagedEndpointTunnelAllocation>;
  readonly namespace?: string;
  readonly failTunnelId?: string;
  readonly rateLimitedTunnelId?: string;
  readonly rateLimitCause?: unknown;
  readonly failAllDeletes?: boolean;
  readonly failDeleteWhen?: (tunnelId: string) => boolean;
  readonly missingOnDeleteTunnelId?: string;
  readonly missingOnGetTunnelId?: string;
  readonly reserveOnGetTunnelId?: string;
  readonly refreshedTunnels?: ReadonlyMap<string, ManagedEndpointProvider.ManagedEndpointTunnel>;
  readonly skipTunnelId?: string;
  readonly cleanupMode?: RelayConfiguration.ManagedEndpointCleanupMode;
  readonly legacyCleanupMode?: RelayConfiguration.ManagedEndpointCleanupMode;
  readonly tunnelGraceMinutes?: number;
  readonly tunnelDownWarnCount?: number;
  readonly legacyTunnelGraceMinutes?: number;
  readonly releaseDelayMs?: number;
  readonly listDelayMs?: number;
}) {
  const listRequests: ManagedEndpointProvider.ManagedEndpointTunnelListRequest[] = [];
  const listOptions: Array<
    Parameters<ManagedEndpointProvider.ManagedEndpointTunnelClient["Service"]["list"]>[1]
  > = [];
  const deleted: string[] = [];
  let allocationLookups = 0;
  const releases: Array<
    Parameters<ManagedEndpointProvider.ManagedEndpointProvider["Service"]["release"]>[0]
  > = [];
  const remaining = [...(input?.tunnels ?? [])];
  const recorded = (input?.allocations ?? []).map((entry) => {
    const matching = remaining.find((candidate) => candidate.id === entry.tunnelId);
    return typeof matching?.name === "string" ? { ...entry, tunnelName: matching.name } : entry;
  });
  const tunnelClient = ManagedEndpointProvider.ManagedEndpointTunnelClient.of({
    get: (tunnelId) =>
      Effect.suspend(() => {
        if (tunnelId === input?.missingOnGetTunnelId) {
          return Effect.fail(
            new ManagedEndpointProvider.ManagedEndpointTunnelClientError({
              operation: "get",
              tunnelId,
              cause: { _tag: "NotFound" },
            }),
          );
        }
        const found =
          input?.refreshedTunnels?.get(tunnelId) ??
          remaining.find((candidate) => candidate.id === tunnelId);
        if (found === undefined) {
          return Effect.fail(
            new ManagedEndpointProvider.ManagedEndpointTunnelClientError({
              operation: "get",
              tunnelId,
              cause: { _tag: "NotFound" },
            }),
          );
        }
        if (tunnelId === input?.reserveOnGetTunnelId && typeof found.name === "string") {
          recorded.push({
            ...allocation({ tunnelId, recoveryEnabled: false }),
            tunnelName: found.name,
          });
        }
        return Effect.succeed(found);
      }),
    list: (request, options) =>
      Effect.gen(function* () {
        if (input?.listDelayMs !== undefined) {
          yield* TestClock.adjust(input.listDelayMs);
        }
        listRequests.push(request);
        listOptions.push(options);
        const matching = remaining.filter((entry) => entry.status === request.status);
        const start = ((request.page ?? 1) - 1) * (request.perPage ?? 100);
        return {
          result: matching.slice(start, start + (request.perPage ?? 100)),
          resultInfo: {
            page: request.page ?? 1,
            perPage: request.perPage ?? 100,
            totalCount: matching.length,
          },
        };
      }),
    create: () => Effect.die("unused"),
    putConfiguration: () => Effect.die("unused"),
    getConfiguration: () => Effect.die("unused"),
    getToken: () => Effect.die("unused"),
    delete: (tunnelId) =>
      input?.failAllDeletes === true ||
      input?.failDeleteWhen?.(tunnelId) === true ||
      tunnelId === input?.failTunnelId ||
      tunnelId === input?.rateLimitedTunnelId ||
      tunnelId === input?.missingOnDeleteTunnelId
        ? Effect.fail(
            new ManagedEndpointProvider.ManagedEndpointTunnelClientError({
              operation: "delete",
              tunnelId,
              cause:
                tunnelId === input?.missingOnDeleteTunnelId
                  ? { _tag: "NotFound" }
                  : tunnelId === input?.rateLimitedTunnelId
                    ? (input.rateLimitCause ?? {
                        cause: {
                          _tag: "TooManyRequests",
                          message: "Cloudflare rate limit exceeded",
                          retryAfter: 60,
                        },
                      })
                    : "Cloudflare refused the deletion",
            }),
          )
        : Effect.sync(() => {
            deleted.push(tunnelId);
            const index = remaining.findIndex((candidate) => candidate.id === tunnelId);
            if (index !== -1) {
              remaining.splice(index, 1);
            }
          }),
  });
  const allocationService = ManagedEndpointAllocations.ManagedEndpointAllocations.of({
    getByTunnelName: () => Effect.die("unused"),
    get: () => Effect.die("unused"),
    reserve: () => Effect.die("unused"),
    recordTunnel: () => Effect.die("unused"),
    recordDns: () => Effect.die("unused"),
    markReady: () => Effect.die("unused"),
    enableRecovery: () => Effect.die("unused"),
    listByTunnelNames: (tunnelNames) =>
      Effect.sync(() => {
        allocationLookups += 1;
        return recorded.filter((entry) => tunnelNames.includes(entry.tunnelName));
      }),
    claimRelease: () => Effect.die("unused"),
    withClaimedTunnel: () => Effect.die("unused"),
    claimDeprovision: () => Effect.die("unused"),
    removeClaimed: () => Effect.die("unused"),
  });
  const provider = ManagedEndpointProvider.ManagedEndpointProvider.of({
    provision: () => Effect.die("unused"),
    reconcileOrigin: () => Effect.die("unused"),
    prepareDeprovision: () => Effect.die("unused"),
    deprovision: () => Effect.die("unused"),
    release: (request) =>
      Effect.gen(function* () {
        releases.push(request);
        if (input?.releaseDelayMs !== undefined) {
          yield* TestClock.adjust(input.releaseDelayMs);
        }
        if (request.expectedTunnelId === input?.skipTunnelId) {
          return false;
        }
        if (request.expectedTunnelId !== undefined) {
          yield* tunnelClient.delete(request.expectedTunnelId).pipe(
            Effect.mapError(
              (cause) =>
                new ManagedEndpointProvider.ManagedEndpointDeprovisioningFailed({
                  stage: "delete-tunnel",
                  userId: request.userId,
                  environmentId: request.environmentId,
                  tunnelId: request.expectedTunnelId!,
                  cause,
                }),
            ),
          );
        }
        return true;
      }),
  });
  const config = RelayConfiguration.RelayConfiguration.of({
    relayIssuer: "https://relay.example.test",
    apns: {
      environment: "sandbox",
      teamId: "team-id",
      keyId: "key-id",
      privateKey: Redacted.make("private-key"),
      bundleId: "com.t3tools.t3code.dev",
    },
    apnsDeliveryJobSigningSecret: Redacted.make("job-secret"),
    clerkSecretKey: Redacted.make("clerk-secret"),
    clerkPublishableKey: "pk_test_test",
    clerkJwtAudience: "t3-code-relay",
    cloudMintPrivateKey: Redacted.make("cloud-private-key"),
    cloudMintPublicKey: "cloud-public-key",
    managedEndpointBaseDomain: "example.test",
    managedEndpointNamespace: input?.namespace ?? "prod",
    managedEndpointCleanupMode: input?.cleanupMode ?? "enabled",
    legacyManagedEndpointCleanupMode: input?.legacyCleanupMode ?? "off",
    ...(input?.tunnelGraceMinutes === undefined
      ? {}
      : { tunnelGraceMinutes: input.tunnelGraceMinutes }),
    ...(input?.tunnelDownWarnCount === undefined
      ? {}
      : { tunnelDownWarnCount: input.tunnelDownWarnCount }),
    ...(input?.legacyTunnelGraceMinutes === undefined
      ? {}
      : { legacyTunnelGraceMinutes: input.legacyTunnelGraceMinutes }),
  });

  return {
    listRequests,
    listOptions,
    deleted,
    releases,
    get allocationLookups() {
      return allocationLookups;
    },
    layer: ManagedEndpointReaper.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          RelayConfiguration.layer(config),
          ManagedEndpointProvider.layerTunnelClient(tunnelClient),
          Layer.succeed(ManagedEndpointProvider.ManagedEndpointProvider, provider),
          Layer.succeed(ManagedEndpointAllocations.ManagedEndpointAllocations, allocationService),
        ),
      ),
    ),
  };
}

describe("ManagedEndpointReaper", () => {
  it.effect("removes expired down and inactive tunnels from recoverable environments", () => {
    const state = harness({
      tunnels: [
        tunnel({
          id: "down-1",
          suffix: "aaaaaaaaaaaaaaaa",
          status: "down",
          timestamp: "2026-08-25T11:55:00.000Z",
        }),
        tunnel({
          id: "inactive-1",
          suffix: "bbbbbbbbbbbbbbbb",
          status: "inactive",
          timestamp: "2026-08-25T10:59:00.000Z",
        }),
      ],
      allocations: [
        allocation({ tunnelId: "down-1", recoveryEnabled: true }),
        allocation({ tunnelId: "inactive-1", recoveryEnabled: true }),
      ],
    });

    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MILLIS);
      const reaper = yield* ManagedEndpointReaper.ManagedEndpointReaper;
      expect(yield* reaper.sweep).toMatchObject({
        scanned: 2,
        deleted: 2,
        skippedLegacy: 0,
        failed: 0,
      });
      expect(state.deleted).toEqual(["down-1", "inactive-1"]);
      expect(state.releases.some((release) => release.markReleased === true)).toBe(false);
      expect(state.releases.map((request) => request.expectedTunnelId)).toEqual([
        "down-1",
        "inactive-1",
      ]);
      expect(state.listRequests).toEqual([
        {
          isDeleted: false,
          includePrefix: PREFIX,
          status: "down",
          existedAt: "2026-08-25T11:55:00.000Z",
          wasInactiveAt: "2026-08-25T11:55:00.000Z",
          page: 1,
          perPage: 100,
        },
        {
          isDeleted: false,
          includePrefix: PREFIX,
          status: "inactive",
          existedAt: "2026-08-25T11:00:00.000Z",
          page: 1,
          perPage: 100,
        },
      ]);
    }).pipe(Effect.provide(state.layer));
  });

  it.effect("keeps recent tunnels, other stages, and tunnels without valid timestamps", () => {
    const state = harness({
      tunnels: [
        tunnel({
          id: "recent",
          suffix: "aaaaaaaaaaaaaaaa",
          status: "down",
          timestamp: "2026-08-25T11:55:01.000Z",
        }),
        tunnel({
          id: "other-stage",
          prefix: `${PREFIX}julius-`,
          suffix: "bbbbbbbbbbbbbbbb",
          status: "down",
          timestamp: "2026-08-25T11:00:00.000Z",
        }),
        tunnel({
          id: "missing-time",
          suffix: "cccccccccccccccc",
          status: "inactive",
          timestamp: null,
        }),
      ],
    });

    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MILLIS);
      const reaper = yield* ManagedEndpointReaper.ManagedEndpointReaper;
      expect(yield* reaper.sweep).toMatchObject({
        scanned: 0,
        deleted: 0,
        skippedLegacy: 0,
        failed: 0,
      });
      expect(state.deleted).toEqual([]);
    }).pipe(Effect.provide(state.layer));
  });

  it.effect("keeps tunnels owned by environments that cannot recover yet", () => {
    const state = harness({
      tunnels: [
        tunnel({
          id: "legacy",
          suffix: "aaaaaaaaaaaaaaaa",
          status: "down",
          timestamp: "2026-08-25T11:00:00.000Z",
        }),
      ],
      allocations: [allocation({ tunnelId: "legacy", recoveryEnabled: false })],
    });

    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MILLIS);
      const reaper = yield* ManagedEndpointReaper.ManagedEndpointReaper;
      expect(yield* reaper.sweep).toMatchObject({
        scanned: 1,
        deleted: 0,
        skippedLegacy: 1,
        failed: 0,
      });
      expect(state.deleted).toEqual([]);
    }).pipe(Effect.provide(state.layer));
  });

  it.effect("counts an expired tunnel with no allocation instead of deleting it", () => {
    const state = harness({
      tunnels: [
        tunnel({
          id: "orphan",
          suffix: "cccccccccccccccc",
          status: "down",
          timestamp: "2026-08-25T11:00:00.000Z",
        }),
      ],
    });

    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MILLIS);
      const reaper = yield* ManagedEndpointReaper.ManagedEndpointReaper;
      expect(yield* reaper.sweep).toMatchObject({
        scanned: 1,
        wouldDelete: 0,
        deleted: 0,
        skippedOrphan: 1,
      });
      expect(state.deleted).toEqual([]);
    }).pipe(Effect.provide(state.layer));
  });
  it.effect("keeps an expired tunnel while its allocation is incomplete", () => {
    const state = harness({
      tunnels: [
        tunnel({
          id: "unrecorded",
          suffix: "aaaaaaaaaaaaaaaa",
          status: "inactive",
          timestamp: "2026-08-25T11:00:00.000Z",
        }),
      ],
      allocations: [allocation({ tunnelId: null, recoveryEnabled: false })],
    });

    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MILLIS);
      const reaper = yield* ManagedEndpointReaper.ManagedEndpointReaper;
      expect((yield* reaper.sweep).deleted).toBe(0);
      expect(state.deleted).toEqual([]);
    }).pipe(Effect.provide(state.layer));
  });

  describe("legacy cleanup", () => {
    const legacyTunnels = [
      tunnel({
        id: "legacy-recent",
        suffix: "1111111111111111",
        status: "down",
        timestamp: "2026-08-20T12:00:00.000Z",
      }),
      tunnel({
        id: "legacy-old",
        suffix: "2222222222222222",
        status: "down",
        timestamp: "2026-07-16T12:00:00.000Z",
      }),
      tunnel({
        id: "legacy-never",
        suffix: "3333333333333333",
        status: "inactive",
        timestamp: "2026-07-16T12:00:00.000Z",
      }),
    ];
    const legacyOwners = legacyTunnels.map((entry) =>
      allocation({ tunnelId: entry.id!, recoveryEnabled: false }),
    );

    it.effect("leaves legacy tunnels alone while legacy cleanup is off", () => {
      const state = harness({ tunnels: legacyTunnels, allocations: legacyOwners });
      return Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MILLIS);
        const reaper = yield* ManagedEndpointReaper.ManagedEndpointReaper;
        expect(yield* reaper.sweep).toMatchObject({
          skippedLegacy: 3,
          wouldDeleteLegacy: 0,
          deletedLegacy: 0,
        });
        expect(state.deleted).toEqual([]);
      }).pipe(Effect.provide(state.layer));
    });

    it.effect("deletes only legacy tunnels past the grace period", () => {
      const state = harness({
        tunnels: legacyTunnels,
        allocations: legacyOwners,
        legacyCleanupMode: "enabled",
      });
      return Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MILLIS);
        const reaper = yield* ManagedEndpointReaper.ManagedEndpointReaper;
        expect(yield* reaper.sweep).toMatchObject({
          wouldDeleteLegacy: 2,
          deletedLegacy: 2,
          deleted: 2,
        });
        expect([...state.deleted].sort()).toEqual(["legacy-never", "legacy-old"]);
        expect(state.releases.every((release) => release.markReleased === true)).toBe(true);
        for (const release of state.releases) {
          expect(release.expectedInactiveBefore).toBe("2026-08-18T12:00:00.000Z");
        }
      }).pipe(Effect.provide(state.layer));
    });

    it.effect.each([
      { stage: "canary", expected: 3 },
      { stage: "prod", expected: 2 },
    ] as const)(
      "applies the grace-period override only off prod ($stage)",
      ({ stage, expected }) => {
        const stageLegacyTunnels = legacyTunnels.map((entry) => ({
          ...entry,
          name: entry.name!.replace(PREFIX, `t3coderelay-managedendpoint-${stage}-`),
        }));
        const state = harness({
          namespace: stage,
          tunnels: stageLegacyTunnels,
          allocations: legacyOwners,
          legacyCleanupMode: "dry-run",
          legacyTunnelGraceMinutes: 10,
        });
        return Effect.gen(function* () {
          yield* TestClock.setTime(NOW_MILLIS);
          const reaper = yield* ManagedEndpointReaper.ManagedEndpointReaper;
          expect((yield* reaper.sweep).wouldDeleteLegacy).toBe(expected);
        }).pipe(Effect.provide(state.layer));
      },
    );

    it.effect("runs legacy cleanup while recoverable cleanup is off", () => {
      const recoverable = tunnel({
        id: "recoverable",
        suffix: "4444444444444444",
        status: "down",
        timestamp: "2026-08-25T11:00:00.000Z",
      });
      const state = harness({
        tunnels: [...legacyTunnels, recoverable],
        allocations: [
          ...legacyOwners,
          allocation({ tunnelId: "recoverable", recoveryEnabled: true }),
        ],
        cleanupMode: "off",
        legacyCleanupMode: "enabled",
      });
      return Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MILLIS);
        const reaper = yield* ManagedEndpointReaper.ManagedEndpointReaper;
        expect(yield* reaper.sweep).toMatchObject({ wouldDelete: 0, deletedLegacy: 2 });
        expect(state.deleted).not.toContain("recoverable");
      }).pipe(Effect.provide(state.layer));
    });
  });

  it.effect.each([
    ["a structured Cloudflare rate limit error", undefined],
    [
      "a Cloudflare API pause recorded by another isolate",
      new ManagedEndpointProvider.CloudflareApiPaused({ retryAfterMillis: 30_000 }),
    ],
  ] as const)("stops the sweep after %s", ([, rateLimitCause]) => {
    const state = harness({
      tunnels: [
        tunnel({
          id: "limited",
          suffix: "aaaaaaaaaaaaaaaa",
          status: "down",
          timestamp: "2026-08-25T11:00:00.000Z",
        }),
        tunnel({
          id: "next",
          suffix: "bbbbbbbbbbbbbbbb",
          status: "down",
          timestamp: "2026-08-25T11:00:00.000Z",
        }),
      ],
      allocations: [
        allocation({ tunnelId: "limited", recoveryEnabled: true }),
        allocation({ tunnelId: "next", recoveryEnabled: true }),
      ],
      rateLimitedTunnelId: "limited",
      rateLimitCause,
    });

    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MILLIS);
      const reaper = yield* ManagedEndpointReaper.ManagedEndpointReaper;
      expect(yield* reaper.sweep).toMatchObject({
        attempted: 1,
        deleted: 0,
        failed: 1,
        truncated: true,
      });
      expect(state.deleted).toEqual([]);
    }).pipe(Effect.provide(state.layer));
  });

  it.effect("continues past a page of older hosts to find recoverable tunnels", () => {
    const entries = Array.from({ length: 101 }, (_, index) =>
      tunnel({
        id: `tunnel-${index}`,
        suffix: index.toString(16).padStart(16, "0"),
        status: "down",
        timestamp: "2026-08-25T11:00:00.000Z",
      }),
    );
    const state = harness({
      tunnels: entries,
      allocations: entries.map((entry, index) =>
        allocation({ tunnelId: entry.id!, recoveryEnabled: index === 100 }),
      ),
    });

    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MILLIS);
      const reaper = yield* ManagedEndpointReaper.ManagedEndpointReaper;
      expect(yield* reaper.sweep).toMatchObject({
        scanned: 101,
        deleted: 1,
        skippedLegacy: 100,
        failed: 0,
      });
      expect(state.deleted).toEqual(["tunnel-100"]);
      expect(
        state.listRequests
          .filter((request) => request.status === "down")
          .map((request) => request.page),
      ).toEqual([1, 2]);
    }).pipe(Effect.provide(state.layer));
  });

  it.effect("collects every page before deletions shift Cloudflare pagination", () => {
    const entries = Array.from({ length: 120 }, (_, index) =>
      tunnel({
        id: `tunnel-${index}`,
        suffix: index.toString(16).padStart(16, "0"),
        status: "down",
        timestamp: "2026-08-25T11:00:00.000Z",
      }),
    );
    const state = harness({
      tunnels: entries,
      allocations: entries.map((entry, index) =>
        allocation({ tunnelId: entry.id!, recoveryEnabled: index < 50 || index >= 100 }),
      ),
    });

    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MILLIS);
      const reaper = yield* ManagedEndpointReaper.ManagedEndpointReaper;
      expect(yield* reaper.sweep).toMatchObject({
        scanned: 120,
        deleted: 70,
        skippedLegacy: 50,
        failed: 0,
      });
      expect(state.deleted).toContain("tunnel-119");
    }).pipe(Effect.provide(state.layer));
  });

  it.effect("reports candidates without mutating them in dry-run mode", () => {
    const state = harness({
      cleanupMode: "dry-run",
      tunnels: [
        tunnel({
          id: "expired",
          suffix: "aaaaaaaaaaaaaaaa",
          status: "down",
          timestamp: "2026-08-25T11:00:00.000Z",
        }),
      ],
      allocations: [allocation({ tunnelId: "expired", recoveryEnabled: true })],
    });

    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MILLIS);
      const reaper = yield* ManagedEndpointReaper.ManagedEndpointReaper;
      expect(yield* reaper.sweep).toMatchObject({
        mode: "dry-run",
        scanned: 1,
        attempted: 0,
        deleted: 0,
        wouldDelete: 1,
      });
      expect(state.deleted).toEqual([]);
      expect(state.releases).toEqual([]);
    }).pipe(Effect.provide(state.layer));
  });

  it.effect("rotates the deletion order so persistent failures do not starve later tunnels", () => {
    const limit = ManagedEndpointReaper.MANAGED_ENDPOINT_SWEEP_ATTEMPT_LIMIT;
    const entries = Array.from({ length: limit * 2 }, (_, index) =>
      tunnel({
        id: `tunnel-${index}`,
        suffix: index.toString(16).padStart(16, "0"),
        status: "down",
        timestamp: "2026-08-25T11:00:00.000Z",
      }),
    );
    const state = harness({
      tunnels: entries,
      allocations: recoverableOwners(entries),
      failDeleteWhen: (id) => Number(id.split("-")[1]) < limit,
    });

    return Effect.gen(function* () {
      const reaper = yield* ManagedEndpointReaper.ManagedEndpointReaper;
      yield* TestClock.setTime(NOW_MILLIS);
      yield* reaper.sweep;
      yield* TestClock.setTime(NOW_MILLIS + 5 * 60 * 1_000);
      yield* reaper.sweep;
      const later = state.deleted.filter((id) => Number(id.split("-")[1]) >= limit);
      expect(later.length).toBeGreaterThan(0);
    }).pipe(Effect.provide(state.layer));
  });

  it.effect("rotates the attempt budget across both statuses over consecutive sweeps", () => {
    const limit = ManagedEndpointReaper.MANAGED_ENDPOINT_SWEEP_ATTEMPT_LIMIT;
    const entries = (["down", "inactive"] as const).flatMap((status) =>
      Array.from({ length: limit }, (_, index) =>
        tunnel({
          id: `${status}-${index}`,
          suffix: `${status === "down" ? "a" : "b"}${index.toString(16).padStart(15, "0")}`,
          status,
          timestamp: "2026-08-25T10:00:00.000Z",
        }),
      ),
    );
    const state = harness({ tunnels: entries, allocations: recoverableOwners(entries) });

    return Effect.gen(function* () {
      const reaper = yield* ManagedEndpointReaper.ManagedEndpointReaper;
      yield* TestClock.setTime(NOW_MILLIS);
      yield* reaper.sweep;
      const firstStatus = state.deleted[0]!.split("-")[0];
      expect(state.deleted).toHaveLength(limit);
      expect(state.deleted.every((id) => id.startsWith(`${firstStatus}-`))).toBe(true);

      state.deleted.length = 0;
      yield* TestClock.setTime(NOW_MILLIS + 5 * 60 * 1_000);
      yield* reaper.sweep;
      expect(state.deleted).toHaveLength(limit);
      expect(state.deleted.every((id) => !id.startsWith(`${firstStatus}-`))).toBe(true);
    }).pipe(Effect.provide(state.layer));
  });

  it.effect("does not query allocations when Cloudflare reports no expired tunnels", () => {
    const state = harness({
      tunnels: [
        tunnel({
          id: "healthy-1",
          suffix: "aaaaaaaaaaaaaaaa",
          status: "healthy",
        }),
        tunnel({
          id: "recent-down",
          suffix: "bbbbbbbbbbbbbbbb",
          status: "down",
          timestamp: "2026-08-25T11:58:00.000Z",
        }),
      ],
    });

    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MILLIS);
      const reaper = yield* ManagedEndpointReaper.ManagedEndpointReaper;
      expect(yield* reaper.sweep).toMatchObject({
        mode: "enabled",
        listRequests: 2,
        scanned: 0,
        attempted: 0,
        deleted: 0,
      });
      expect(state.allocationLookups).toBe(0);
      expect(state.listOptions.every((options) => options?.skipSharedPauseRead === true)).toBe(
        true,
      );
    }).pipe(Effect.provide(state.layer));
  });

  it.effect(
    "respects a configured down-tunnel grace period without changing the inactive grace",
    () => {
      const state = harness({
        tunnelGraceMinutes: 1440,
        tunnels: [
          tunnel({
            id: "down-10m",
            suffix: "1111111111111111",
            status: "down",
            timestamp: "2026-08-25T11:50:00.000Z",
          }),
          tunnel({
            id: "down-almost-24h",
            suffix: "2222222222222222",
            status: "down",
            timestamp: "2026-08-24T12:00:01.000Z",
          }),
          tunnel({
            id: "down-expired",
            suffix: "3333333333333333",
            status: "down",
            timestamp: "2026-08-24T12:00:00.000Z",
          }),
          tunnel({
            id: "inactive-expired",
            suffix: "4444444444444444",
            status: "inactive",
            timestamp: "2026-08-25T10:59:00.000Z",
          }),
        ],
        allocations: [
          allocation({ tunnelId: "down-10m", recoveryEnabled: true }),
          allocation({ tunnelId: "down-almost-24h", recoveryEnabled: true }),
          allocation({ tunnelId: "down-expired", recoveryEnabled: true }),
          allocation({ tunnelId: "inactive-expired", recoveryEnabled: true }),
        ],
      });

      return Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MILLIS);
        const reaper = yield* ManagedEndpointReaper.ManagedEndpointReaper;
        expect(yield* reaper.sweep).toMatchObject({
          scanned: 2,
          deleted: 2,
          failed: 0,
        });
        expect(state.deleted).toEqual(["down-expired", "inactive-expired"]);
        expect(state.listRequests).toEqual([
          {
            isDeleted: false,
            includePrefix: PREFIX,
            status: "down",
            existedAt: "2026-08-24T12:00:00.000Z",
            wasInactiveAt: "2026-08-24T12:00:00.000Z",
            page: 1,
            perPage: 100,
          },
          {
            isDeleted: false,
            includePrefix: PREFIX,
            status: "inactive",
            existedAt: "2026-08-25T11:00:00.000Z",
            page: 1,
            perPage: 100,
          },
        ]);
      }).pipe(Effect.provide(state.layer));
    },
  );

  it.effect("keeps 5-minute slot rotation unchanged when the down-tunnel grace is large", () => {
    const limit = ManagedEndpointReaper.MANAGED_ENDPOINT_SWEEP_ATTEMPT_LIMIT;
    const entries = Array.from({ length: limit * 2 }, (_, index) =>
      tunnel({
        id: `tunnel-${index}`,
        suffix: index.toString(16).padStart(16, "0"),
        status: "down",
        timestamp: "2026-08-24T00:00:00.000Z",
      }),
    );
    const state = harness({
      tunnelGraceMinutes: 1440,
      tunnels: entries,
      allocations: recoverableOwners(entries),
      failDeleteWhen: (id) => Number(id.split("-")[1]) < limit,
    });

    return Effect.gen(function* () {
      const reaper = yield* ManagedEndpointReaper.ManagedEndpointReaper;
      yield* TestClock.setTime(NOW_MILLIS);
      yield* reaper.sweep;
      const firstPages = state.listRequests
        .filter((request) => request.status === "down")
        .map((request) => request.page);

      state.listRequests.length = 0;
      yield* TestClock.setTime(NOW_MILLIS + 5 * 60 * 1_000);
      yield* reaper.sweep;
      const secondPages = state.listRequests
        .filter((request) => request.status === "down")
        .map((request) => request.page);

      expect(secondPages).not.toEqual(firstPages);
      const later = state.deleted.filter((id) => Number(id.split("-")[1]) >= limit);
      expect(later.length).toBeGreaterThan(0);
    }).pipe(Effect.provide(state.layer));
  });

  it.effect.each([
    { label: "unset threshold", warnCount: undefined, expectedWarnings: 0 },
    { label: "below threshold", warnCount: 4, expectedWarnings: 0 },
    { label: "at threshold", warnCount: 3, expectedWarnings: 1 },
  ] as const)(
    "logs a down-tunnel quota warning only when threshold is reached ($label)",
    ({ warnCount, expectedWarnings }) => {
      const warnings: Array<unknown> = [];
      const logger = Logger.make(({ logLevel, message }) => {
        if (logLevel === "Warn") {
          warnings.push(message);
        }
      });
      const state = harness({
        tunnelGraceMinutes: 1440,
        ...(warnCount === undefined ? {} : { tunnelDownWarnCount: warnCount }),
        tunnels: [
          tunnel({
            id: "down-1",
            suffix: "1111111111111111",
            status: "down",
            timestamp: "2026-08-25T11:50:00.000Z",
          }),
          tunnel({
            id: "down-2",
            suffix: "2222222222222222",
            status: "down",
            timestamp: "2026-08-25T11:40:00.000Z",
          }),
          tunnel({
            id: "down-3",
            suffix: "3333333333333333",
            status: "down",
            timestamp: "2026-08-25T11:30:00.000Z",
          }),
          tunnel({
            id: "inactive-1",
            suffix: "4444444444444444",
            status: "inactive",
            timestamp: "2026-08-25T11:50:00.000Z",
          }),
        ],
      });

      return Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MILLIS);
        const reaper = yield* ManagedEndpointReaper.ManagedEndpointReaper;
        const result = yield* reaper.sweep;
        expect(result.totalDown).toBe(3);
        expect(result.totalInactive).toBe(1);
        expect(warnings).toHaveLength(expectedWarnings);
        if (expectedWarnings === 1) {
          expect(warnings).toEqual([
            [
              "Down managed tunnel count reached warning threshold",
              {
                totalDown: 3,
                totalInactive: 1,
                warnCount: 3,
                graceMinutes: 1440,
              },
            ],
          ]);
        }
      }).pipe(
        Effect.provide(
          Layer.mergeAll(state.layer, Logger.layer([logger], { mergeWithExisting: false })),
        ),
      );
    },
  );
});

describe("tunnel cleanup config", () => {
  const withEnv = <A, E>(
    effect: Effect.Effect<A, E>,
    env: Readonly<Record<string, string>>,
  ): Effect.Effect<A, E> =>
    effect.pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))));

  it.effect("parses RELAY_TUNNEL_GRACE_MINUTES with default 5 and bounded positive integers", () =>
    Effect.gen(function* () {
      expect(yield* withEnv(RelayConfiguration.tunnelGraceMinutesConfig, {})).toBe(5);
      expect(
        yield* withEnv(RelayConfiguration.tunnelGraceMinutesConfig, {
          RELAY_TUNNEL_GRACE_MINUTES: "   ",
        }),
      ).toBe(5);
      expect(
        yield* withEnv(RelayConfiguration.tunnelGraceMinutesConfig, {
          RELAY_TUNNEL_GRACE_MINUTES: "1",
        }),
      ).toBe(1);
      expect(
        yield* withEnv(RelayConfiguration.tunnelGraceMinutesConfig, {
          RELAY_TUNNEL_GRACE_MINUTES: " 1440 ",
        }),
      ).toBe(1440);
      expect(
        yield* withEnv(RelayConfiguration.tunnelGraceMinutesConfig, {
          RELAY_TUNNEL_GRACE_MINUTES: "10080",
        }),
      ).toBe(10080);

      for (const invalid of ["0", "-5", "1.5", "10081", "abc"]) {
        const result = yield* Effect.result(
          withEnv(RelayConfiguration.tunnelGraceMinutesConfig, {
            RELAY_TUNNEL_GRACE_MINUTES: invalid,
          }),
        );
        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure).toBeInstanceOf(Config.ConfigError);
        }
      }
    }),
  );

  it.effect("parses optional RELAY_TUNNEL_DOWN_WARN_COUNT", () =>
    Effect.gen(function* () {
      expect(yield* withEnv(RelayConfiguration.tunnelDownWarnCountConfig, {})).toEqual(
        Option.none(),
      );
      expect(
        yield* withEnv(RelayConfiguration.tunnelDownWarnCountConfig, {
          RELAY_TUNNEL_DOWN_WARN_COUNT: "   ",
        }),
      ).toEqual(Option.none());
      expect(
        yield* withEnv(RelayConfiguration.tunnelDownWarnCountConfig, {
          RELAY_TUNNEL_DOWN_WARN_COUNT: " 500 ",
        }),
      ).toEqual(Option.some(500));

      for (const invalid of ["0", "-1", "1.5", "abc"]) {
        const result = yield* Effect.result(
          withEnv(RelayConfiguration.tunnelDownWarnCountConfig, {
            RELAY_TUNNEL_DOWN_WARN_COUNT: invalid,
          }),
        );
        expect(Result.isFailure(result)).toBe(true);
        if (Result.isFailure(result)) {
          expect(result.failure).toBeInstanceOf(Config.ConfigError);
        }
      }
    }),
  );
});
