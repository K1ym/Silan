import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as AgentActivityPublisher from "./agentActivity/AgentActivityPublisher.ts";
import * as AgentActivityRows from "./agentActivity/AgentActivityRows.ts";
import * as DeliveryAttempts from "./agentActivity/DeliveryAttempts.ts";
import * as DpopProofs from "./auth/DpopProofs.ts";
import * as CronTasks from "./cronTasks.ts";
import * as ManagedEndpointReaper from "./environments/ManagedEndpointReaper.ts";

const EMPTY_SWEEP: ManagedEndpointReaper.ManagedEndpointSweepResult = {
  mode: "enabled",
  legacyMode: "off",
  listRequests: 2,
  scanned: 0,
  attempted: 0,
  deleted: 0,
  wouldDelete: 0,
  wouldDeleteLegacy: 0,
  deletedLegacy: 0,
  skippedLegacy: 0,
  legacyOver7Days: 0,
  legacyOver30Days: 0,
  legacyOver90Days: 0,
  skippedOrphan: 0,
  skippedReplaced: 0,
  skippedUnrecorded: 0,
  totalDown: 0,
  totalInactive: 0,
  failed: 0,
  truncated: false,
};

describe("relay cron tasks", () => {
  it.effect(
    "5-minute sweep skips Postgres pruning and idle Live Activities when APNs is disabled",
    () => {
      let sweepCount = 0;
      const layer = Layer.mergeAll(
        Layer.succeed(ManagedEndpointReaper.ManagedEndpointReaper, {
          sweep: Effect.sync(() => {
            sweepCount += 1;
            return EMPTY_SWEEP;
          }),
        }),
        Layer.succeed(AgentActivityPublisher.AgentActivityPublisher, {
          publish: () => Effect.die("unused"),
          replayForLiveActivityRegistration: () => Effect.die("unused"),
          endIdleLiveActivities: Effect.die("must not query live activities when APNs is off"),
        }),
      );

      return Effect.gen(function* () {
        yield* CronTasks.runTunnelSweepCron({ apnsEnabled: false });
        expect(sweepCount).toBe(1);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("5-minute sweep ends idle Live Activities when APNs is enabled", () => {
    let sweepCount = 0;
    let idleCheckCount = 0;
    const layer = Layer.mergeAll(
      Layer.succeed(ManagedEndpointReaper.ManagedEndpointReaper, {
        sweep: Effect.sync(() => {
          sweepCount += 1;
          return EMPTY_SWEEP;
        }),
      }),
      Layer.succeed(AgentActivityPublisher.AgentActivityPublisher, {
        publish: () => Effect.die("unused"),
        replayForLiveActivityRegistration: () => Effect.die("unused"),
        endIdleLiveActivities: Effect.sync(() => {
          idleCheckCount += 1;
        }),
      }),
    );

    return Effect.gen(function* () {
      yield* CronTasks.runTunnelSweepCron({ apnsEnabled: true });
      expect(sweepCount).toBe(1);
      expect(idleCheckCount).toBe(1);
    }).pipe(Effect.provide(layer));
  });

  it.effect("daily prune cleans DPoP proofs, terminal activity rows, and delivery attempts", () => {
    let dpopPrunes = 0;
    const terminalCutoffs: Array<string> = [];
    let attemptPrunes = 0;
    const nowMillis = DateTime.makeUnsafe("2026-08-25T03:00:00.000Z").epochMilliseconds;

    const layer = Layer.mergeAll(
      Layer.succeed(DpopProofs.DpopProofReplay, {
        verifyAndConsume: () => Effect.die("unused"),
        consume: () => Effect.die("unused"),
        pruneExpired: Effect.sync(() => {
          dpopPrunes += 1;
        }),
      }),
      Layer.succeed(AgentActivityRows.AgentActivityRows, {
        upsert: () => Effect.die("unused"),
        remove: () => Effect.die("unused"),
        listForUser: () => Effect.die("unused"),
        getForUserThread: () => Effect.die("unused"),
        pruneTerminal: ({ updatedBefore }) =>
          Effect.sync(() => {
            terminalCutoffs.push(updatedBefore);
          }),
      }),
      Layer.succeed(DeliveryAttempts.DeliveryAttempts, {
        claimSourceJob: () => Effect.die("unused"),
        completeSourceJob: () => Effect.die("unused"),
        pruneExpired: Effect.sync(() => {
          attemptPrunes += 1;
          return 0;
        }),
      }),
    );

    return Effect.gen(function* () {
      yield* TestClock.setTime(nowMillis);
      yield* CronTasks.runDailyPruneCron;
      expect(dpopPrunes).toBe(1);
      expect(terminalCutoffs).toEqual(["2026-08-25T02:30:00.000Z"]);
      expect(attemptPrunes).toBe(1);
    }).pipe(Effect.provide(layer));
  });
});
