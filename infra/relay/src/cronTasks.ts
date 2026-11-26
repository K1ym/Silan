import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as AgentActivityPublisher from "./agentActivity/AgentActivityPublisher.ts";
import * as AgentActivityRows from "./agentActivity/AgentActivityRows.ts";
import * as DeliveryAttempts from "./agentActivity/DeliveryAttempts.ts";
import * as DpopProofs from "./auth/DpopProofs.ts";
import * as ManagedEndpointReaper from "./environments/ManagedEndpointReaper.ts";

// Runs every 5 minutes so offline tunnels are reclaimed on schedule without touching
// Postgres when Cloudflare reports no expired tunnels (letting Neon scale to zero).
export const RELAY_TUNNEL_SWEEP_CRON = "*/5 * * * *";

// Expired DPoP proofs, terminal activity rows, and delivery attempts are bounded in
// size and checked at read time; pruning once a day keeps Neon idle overnight.
export const RELAY_PRUNE_EXPIRED_STATE_CRON = "0 3 * * *";

export const runTunnelSweepCron = (options: { readonly apnsEnabled: boolean }) => {
  const sweepTunnels = ManagedEndpointReaper.ManagedEndpointReaper.pipe(
    Effect.flatMap((reaper) => reaper.sweep.pipe(Effect.timeout("2 minutes"))),
    Effect.tap((result) =>
      result.scanned > 0 ? Effect.logInfo("Finished managed tunnel cleanup", result) : Effect.void,
    ),
    Effect.catchCause((cause) =>
      Cause.hasInterrupts(cause)
        ? Effect.interrupt
        : Effect.logWarning("Failed to clean up inactive managed tunnels", { cause }),
    ),
  );

  if (!options.apnsEnabled) {
    return sweepTunnels.pipe(Effect.asVoid, Effect.withSpan("relay.cron.sweep_managed_tunnels"));
  }

  const endIdleLiveActivities = AgentActivityPublisher.AgentActivityPublisher.pipe(
    Effect.flatMap((publisher) => publisher.endIdleLiveActivities),
    Effect.catchCause((cause) =>
      Cause.hasInterrupts(cause)
        ? Effect.interrupt
        : Effect.logWarning("Failed to end idle Live Activities", { cause }),
    ),
  );

  return Effect.all([sweepTunnels, endIdleLiveActivities], {
    concurrency: 2,
    discard: true,
  }).pipe(Effect.withSpan("relay.cron.sweep_managed_tunnels"));
};

export const runDailyPruneCron = DpopProofs.DpopProofReplay.pipe(
  Effect.flatMap((dpopProofs) => dpopProofs.pruneExpired),
  Effect.andThen(
    Effect.all([AgentActivityRows.AgentActivityRows, DateTime.now]).pipe(
      Effect.flatMap(([activityRows, now]) =>
        activityRows.pruneTerminal({
          updatedBefore: DateTime.formatIso(DateTime.subtract(now, { minutes: 30 })),
        }),
      ),
    ),
  ),
  Effect.andThen(
    DeliveryAttempts.DeliveryAttempts.pipe(Effect.flatMap((attempts) => attempts.pruneExpired)),
  ),
  Effect.catchCause((cause) =>
    Cause.hasInterrupts(cause)
      ? Effect.interrupt
      : Effect.logWarning("Failed to prune expired relay state", { cause }),
  ),
  Effect.asVoid,
  Effect.withSpan("relay.cron.prune_expired_state"),
);
