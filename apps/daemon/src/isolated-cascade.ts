import { DatabaseSync } from "node:sqlite";
import type { IsolatedRunMeta } from "../../../packages/contracts/src/index.ts";
import type { HoldShredState, Microkernel } from "../../../packages/kernel/src/index.ts";
import type { KekManager } from "../../../packages/secrets/src/index.ts";
import { inspectRing0RecordsByIds } from "./shred-bot-records.ts";
import type { DaemonStore } from "./store.ts";
import {
  isIsolatedCompartmentId,
  type PendingChildIsolatedShred,
  type UnifiedCompartmentShredOutcome,
} from "./types.ts";

export interface IsolatedShredDeps {
  kernel: Microkernel;
  kekManager: KekManager;
  store: DaemonStore;
  activeIsolatedRunAborts?: Map<string, AbortController>;
  nowMs?: () => number;
}

export interface SingleIsolatedShredOutcome {
  status: "Shredded" | "ShredPending";
  runId: string;
  isolatedCompartmentId: string;
  shreddedRecordIds: string[];
  pendingHoldRecordIds: string[];
  kekDestroyed: boolean;
}

export interface CascadeChildShredSummary {
  shreddedChildRunIds: string[];
  pendingChildren: PendingChildIsolatedShred[];
}

export function inspectRing0RecordsDirect(
  kernelDbPath: string,
  compartmentId: string,
): Array<{ id: string; holdShredState: HoldShredState; activeHolds: number }> {
  const roDb = new DatabaseSync(kernelDbPath, { readOnly: true });
  try {
    const rows = roDb
      .prepare(
        `SELECT r.id, r.hold_shred_state,
           (SELECT COUNT(*) FROM holds h WHERE h.record_id = r.id AND h.active = 1) AS active_holds
         FROM records r WHERE r.compartment = ? ORDER BY r.seq ASC`,
      )
      .all(compartmentId) as Array<{ id: string; hold_shred_state: HoldShredState; active_holds: number }>;
    return rows.map((r) => ({
      id: r.id,
      holdShredState: r.hold_shred_state,
      activeHolds: Number(r.active_holds),
    }));
  } finally {
    roDb.close();
  }
}

/**
 * Hold-safe, crash-recoverable crypto-shredding of a single isolated run (`cmp_isolated_*`):
 *  1. Aborts any active in-flight execution immediately
 *  2. Persists `pending_shred_compartments` + `sealed_runs.status = 'shred_pending'` (freezing reads/executes/reveals)
 *  3. Shreds every Ring-0 record in `cmp_isolated_<id>` (honoring active Holds -> `ShredPending`)
 *  4. If 0 surviving records: destroys KEK, scrubs `daemon_events`, clears metadata/tags, runs WAL TRUNCATE + VACUUM
 */
export function shredSingleIsolatedRun(
  deps: IsolatedShredDeps,
  runId: string,
  opts?: { emitEvent?: boolean },
): SingleIsolatedShredOutcome | null {
  const run = deps.store.isolated.getRun(runId);
  if (!run) return null;

  const cmpId = run.isolatedCompartmentId;

  // 1. Immediately abort any in-flight model call for this isolated run.
  const activeAbort = deps.activeIsolatedRunAborts?.get(run.id);
  if (activeAbort && !activeAbort.signal.aborted) {
    activeAbort.abort(new Error("IsolatedRunShredded"));
  }

  const ring0Records = inspectRing0RecordsDirect(deps.kernel.dbPath, cmpId);
  const holdCountById = new Map<string, number>();
  for (const r of ring0Records) holdCountById.set(r.id, r.activeHolds);

  const knownIds = [
    run.inputRecordId,
    run.manifestRecordId,
    ...(run.outputRecordId ? [run.outputRecordId] : []),
    ...deps.store.listCompartmentRecords(cmpId),
    ...ring0Records.map((r) => r.id),
  ];
  const uniqueIds = [...new Set(knownIds)];

  const heldTargets: string[] = [];
  const shreddableTargets: string[] = [];
  for (const rid of uniqueIds) {
    const state = deps.kernel.getHoldShredState(rid);
    if (!state || state === "Shredded") {
      deps.store.removeCompartmentRecord(cmpId, rid);
      continue;
    }
    if ((holdCountById.get(rid) ?? 0) > 0) heldTargets.push(rid);
    else shreddableTargets.push(rid);
  }

  // 2. Persist durable shred intent & freeze `sealed_runs` BEFORE first Ring-0 shred call.
  if (run.status !== "shredded") {
    deps.store.markPendingShredCompartment(cmpId, run.spaceId, [...heldTargets, ...shreddableTargets]);
    deps.store.isolated.markShredPending(run.id);
  }

  const shreddedRecordIds: string[] = [];
  const pendingHoldRecordIds: string[] = [];

  for (const rid of heldTargets) {
    const res = deps.kernel.shredRecord(rid, { skipVacuum: true });
    if (res.state === "Shredded") {
      shreddedRecordIds.push(rid);
      deps.store.removeCompartmentRecord(cmpId, rid);
    } else {
      pendingHoldRecordIds.push(rid);
      deps.store.trackCompartmentRecord(cmpId, rid);
    }
  }

  for (let i = 0; i < shreddableTargets.length; i++) {
    const rid = shreddableTargets[i];
    const isLast = i === shreddableTargets.length - 1;
    const res = deps.kernel.shredRecord(rid, { skipVacuum: !isLast });
    if (res.state === "Shredded") {
      shreddedRecordIds.push(rid);
      deps.store.removeCompartmentRecord(cmpId, rid);
    } else {
      pendingHoldRecordIds.push(rid);
      deps.store.trackCompartmentRecord(cmpId, rid);
    }
  }

  // 3. Re-verify Ring-0 directly: preserve KEK & `shred_pending` if ANY held/non-shredded record survives!
  const surviving = inspectRing0RecordsDirect(deps.kernel.dbPath, cmpId).filter(
    (r) => r.holdShredState !== "Shredded",
  );
  for (const s of surviving) {
    if (!pendingHoldRecordIds.includes(s.id)) pendingHoldRecordIds.push(s.id);
  }

  if (surviving.length > 0) {
    deps.store.markPendingShredCompartment(cmpId, run.spaceId, pendingHoldRecordIds);
    deps.store.isolated.markShredPending(run.id);
    return {
      status: "ShredPending",
      runId: run.id,
      isolatedCompartmentId: cmpId,
      shreddedRecordIds,
      pendingHoldRecordIds,
      kekDestroyed: false,
    };
  }

  // If all records were already transitioned to Shredded via releaseHold(skipVacuum: true), run one clean Ring-0 VACUUM.
  if (ring0Records.length > 0 && shreddableTargets.length === 0) {
    deps.kernel.shredRecord(ring0Records[ring0Records.length - 1].id, { skipVacuum: false });
  }

  // 4. Destroy KEK, scrub daemon metadata/events + WAL TRUNCATE + VACUUM, and clear pending marker last.
  const kekDestroyed = deps.kekManager.deleteCompartmentKek(cmpId, deps.kernel);
  deps.store.clearCompartmentRecords(cmpId);
  deps.store.isolated.finalizeShredded({
    id: run.id,
    isolatedCompartmentId: cmpId,
    authorityEpoch: deps.kernel.getAuthorityEpoch(),
    emitEvent: opts?.emitEvent === true && run.status !== "shredded",
  });
  deps.store.clearPendingShredCompartment(cmpId);

  return {
    status: "Shredded",
    runId: run.id,
    isolatedCompartmentId: cmpId,
    shreddedRecordIds,
    pendingHoldRecordIds: [],
    kekDestroyed,
  };
}

/** Checks whether any non-shredded child isolated run under `sourceCompartmentId` holds an active Ring-0 Hold. */
export function hasActiveChildIsolatedHolds(
  kernelDbPath: string,
  store: DaemonStore,
  sourceCompartmentId: string,
): Array<{ runId: string; isolatedCompartmentId: string; heldRecordIds: string[] }> {
  const children = store.isolated.listNonShreddedBySourceCompartment(sourceCompartmentId);
  const blocked: Array<{ runId: string; isolatedCompartmentId: string; heldRecordIds: string[] }> = [];
  for (const child of children) {
    const held = inspectRing0RecordsDirect(kernelDbPath, child.isolatedCompartmentId)
      .filter((r) => r.holdShredState !== "Shredded" && r.activeHolds > 0)
      .map((r) => r.id);
    if (held.length > 0) {
      blocked.push({
        runId: child.id,
        isolatedCompartmentId: child.isolatedCompartmentId,
        heldRecordIds: held,
      });
    }
  }
  return blocked;
}

/**
 * Parent-to-child cascade shred executed at the start of `executeCompartmentShred`:
 *  1. Persists durable `pending_shred_compartments` for BOTH parent and every child
 *  2. Marks every child `shred_pending` and aborts all active child runners
 *  3. Shreds every child run FIRST; returns `pendingChildren` if ANY child is Hold-gated
 */
export function cascadeShredChildIsolatedRuns(
  deps: IsolatedShredDeps,
  sourceCompartmentId: string,
  owningSpaceId: string | null,
): CascadeChildShredSummary {
  const children = deps.store.isolated.listNonShreddedBySourceCompartment(sourceCompartmentId);
  if (children.length === 0) {
    return { shreddedChildRunIds: [], pendingChildren: [] };
  }

  // Persist durable pending intent for parent AND all children BEFORE any destructive shred.
  const existingParentPending = deps.store.getPendingShredCompartment(sourceCompartmentId);
  deps.store.markPendingShredCompartment(
    sourceCompartmentId,
    owningSpaceId,
    existingParentPending?.pendingRecordIds ?? [],
  );
  for (const child of children) {
    const activeAbort = deps.activeIsolatedRunAborts?.get(child.id);
    if (activeAbort && !activeAbort.signal.aborted) {
      activeAbort.abort(new Error("ParentCompartmentShredded"));
    }
    const existingChildPending = deps.store.getPendingShredCompartment(child.isolatedCompartmentId);
    deps.store.markPendingShredCompartment(
      child.isolatedCompartmentId,
      child.spaceId,
      existingChildPending?.pendingRecordIds ?? [child.inputRecordId, child.manifestRecordId],
    );
    deps.store.isolated.markShredPending(child.id);
  }

  const shreddedChildRunIds: string[] = [];
  const pendingChildren: PendingChildIsolatedShred[] = [];

  for (const child of children) {
    const res = shredSingleIsolatedRun(deps, child.id, { emitEvent: false });
    if (!res) continue;
    if (res.status === "Shredded") {
      shreddedChildRunIds.push(child.id);
    } else {
      pendingChildren.push({
        runId: child.id,
        isolatedCompartmentId: child.isolatedCompartmentId,
        pendingHoldRecordIds: res.pendingHoldRecordIds,
      });
    }
  }

  return { shreddedChildRunIds, pendingChildren };
}

export function buildPendingChildrenShredOutcome(
  cascade: CascadeChildShredSummary,
): UnifiedCompartmentShredOutcome {
  return {
    status: "ShredPending",
    shreddedChildRunIds: cascade.shreddedChildRunIds,
    pendingChildren: cascade.pendingChildren,
    shreddedRecordIds: [],
    pendingHoldRecordIds: [],
    pendingShredRecorded: true,
    kekDestroyed: false,
    purgedMemoryEntries: 0,
    purgedFtsRows: 0,
    purgedSuppressions: 0,
    invalidatedConversationIds: [],
    purgedSynthesisRows: 0,
    purgedTensionCards: 0,
    purgedNotes: 0,
    purgedNoteBlocks: 0,
    purgedLedgerCommitments: 0,
    purgedMarginNotes: 0,
    purgedDeliberationDocs: 0,
    purgedPreferenceSampleSets: 0,
    purgedImeEvents: 0,
    purgedImeCommitments: 0,
    purgedClippedSources: 0,
    purgedDaemonMandates: 0,
    purgedDaemonDeliberations: 0,
    purgedDaemonCommitments: 0,
    purgedDaemonChatTurns: 0,
    purgedDaemonEvents: 0,
    purgedPendingEvidence: 0,
    purgedPreimageFiles: 0,
    tamperedPreimageAlerts: [],
    revokedSpaceSecrets: 0,
    purgedSpaceSecretRows: 0,
    tamperedSecretFiles: [],
  };
}

function shredRevealedRunsInputManifest(
  deps: IsolatedShredDeps,
  runs: readonly IsolatedRunMeta[],
  vacuumLabel: string,
): { checkedCount: number; shreddedRecordCount: number } {
  let shreddedRecordCount = 0;
  let lastShreddedRecordId: string | null = null;
  let daemonUpdated = false;

  for (const run of runs) {
    let nextInput = run.inputShredded;
    let nextManifest = run.manifestShredded;

    if (!nextInput) {
      const st = deps.kernel.getHoldShredState(run.inputRecordId);
      if (!st || st === "Shredded") {
        nextInput = true;
        deps.store.removeCompartmentRecord(run.isolatedCompartmentId, run.inputRecordId);
        if (st === "Shredded") {
          lastShreddedRecordId = run.inputRecordId;
          shreddedRecordCount += 1;
        }
      } else {
        const res = deps.kernel.shredRecord(run.inputRecordId, { skipVacuum: true });
        if (res.state === "Shredded") {
          nextInput = true;
          lastShreddedRecordId = run.inputRecordId;
          shreddedRecordCount += 1;
          deps.store.removeCompartmentRecord(run.isolatedCompartmentId, run.inputRecordId);
        }
      }
    }

    if (!nextManifest) {
      const st = deps.kernel.getHoldShredState(run.manifestRecordId);
      if (!st || st === "Shredded") {
        nextManifest = true;
        deps.store.removeCompartmentRecord(run.isolatedCompartmentId, run.manifestRecordId);
        if (st === "Shredded") {
          lastShreddedRecordId = run.manifestRecordId;
          shreddedRecordCount += 1;
        }
      } else {
        const res = deps.kernel.shredRecord(run.manifestRecordId, { skipVacuum: true });
        if (res.state === "Shredded") {
          nextManifest = true;
          lastShreddedRecordId = run.manifestRecordId;
          shreddedRecordCount += 1;
          deps.store.removeCompartmentRecord(run.isolatedCompartmentId, run.manifestRecordId);
        }
      }
    }

    if (nextInput !== run.inputShredded || nextManifest !== run.manifestShredded) {
      deps.store.isolated.updateRevealShredFlags({
        id: run.id,
        inputShredded: nextInput,
        manifestShredded: nextManifest,
      });
      daemonUpdated = true;
    }
  }

  if (lastShreddedRecordId !== null) {
    deps.kernel.shredRecord(lastShreddedRecordId, { skipVacuum: false });
  }
  if (lastShreddedRecordId !== null || daemonUpdated) {
    deps.store.isolated.vacuumDaemonStore(vacuumLabel);
  }
  return { checkedCount: runs.length, shreddedRecordCount };
}

/**
 * Enforces `retainUntilMs` expiry across revealed isolated runs, honoring Ring-0 Holds honestly
 * (only marking `input_shredded` / `manifest_shredded` when `state === "Shredded"`), then
 * running strict WAL TRUNCATE + VACUUM if anything was shredded.
 */
export function enforceExpiredIsolatedRetentions(
  deps: IsolatedShredDeps,
): { checkedCount: number; shreddedRecordCount: number } {
  const now = (deps.nowMs ?? (() => Date.now()))();
  const expired = deps.store.isolated.listExpiredRetainedRuns(now);
  if (expired.length === 0) return { checkedCount: 0, shreddedRecordCount: 0 };
  return shredRevealedRunsInputManifest(deps, expired, "daemon:isolated_retention");
}

/**
 * Automatic recovery hook for `POST /api/holds/:holdId/release` when releasing a Hold on a
 * `cmp_isolated_*` record: completes child run shred AND automatically resumes pending parent
 * Space cascade shred once all child runs & parent records are free of Holds.
 */
export function resumeAfterIsolatedHoldRelease(
  deps: IsolatedShredDeps,
  holdCompartmentId: string,
  runParentShred: (parentCompartmentId: string) => UnifiedCompartmentShredOutcome,
): {
  handled: boolean;
  autoShredCompleted: boolean;
  childOutcome: SingleIsolatedShredOutcome | null;
  parentOutcome: UnifiedCompartmentShredOutcome | null;
} {
  if (!isIsolatedCompartmentId(holdCompartmentId)) {
    return { handled: false, autoShredCompleted: false, childOutcome: null, parentOutcome: null };
  }
  const childRun = deps.store.isolated.getRunByCompartment(holdCompartmentId);
  const pendingChild = deps.store.getPendingShredCompartment(holdCompartmentId);
  if (!childRun || (childRun.status !== "shred_pending" && !pendingChild)) {
    if (childRun && childRun.status === "revealed") {
      enforceExpiredIsolatedRetentions(deps);
      const unfinished = deps.store.isolated.listUnfinishedReveals().filter((r) => r.id === childRun.id);
      if (unfinished.length > 0) {
        shredRevealedRunsInputManifest(deps, unfinished, `daemon:${holdCompartmentId}`);
      }
    }
    return { handled: true, autoShredCompleted: false, childOutcome: null, parentOutcome: null };
  }

  const surviving = inspectRing0RecordsDirect(deps.kernel.dbPath, holdCompartmentId).filter(
    (r) => r.holdShredState !== "Shredded",
  );
  const stillHeld = surviving.filter((r) => r.activeHolds > 0);
  if (stillHeld.length > 0) {
    deps.store.markPendingShredCompartment(
      holdCompartmentId,
      childRun.spaceId,
      surviving.map((s) => s.id),
    );
    return { handled: true, autoShredCompleted: false, childOutcome: null, parentOutcome: null };
  }

  const childOutcome = shredSingleIsolatedRun(deps, childRun.id, { emitEvent: false });
  if (!childOutcome || childOutcome.status !== "Shredded") {
    return { handled: true, autoShredCompleted: false, childOutcome, parentOutcome: null };
  }

  let parentOutcome: UnifiedCompartmentShredOutcome | null = null;
  const parentCmpId = childRun.sourceCompartmentId;
  if (parentCmpId && deps.store.getPendingShredCompartment(parentCmpId) !== null) {
    const remainingChildHolds = hasActiveChildIsolatedHolds(deps.kernel.dbPath, deps.store, parentCmpId);
    if (remainingChildHolds.length === 0) {
      // Advance parent shred (transitions any held parent records to ShredPending or completes purge if unheld).
      parentOutcome = runParentShred(parentCmpId);
    }
  }

  const parentStillPending = Boolean(parentCmpId && deps.store.getPendingShredCompartment(parentCmpId) !== null);
  return { handled: true, autoShredCompleted: !parentStillPending, childOutcome, parentOutcome };
}

/**
 * Fault-isolated startup recovery for `pending_shred_compartments`:
 * Processes child `cmp_isolated_*` compartments FIRST, then parent/other compartments.
 */
export function recoverPendingShredsOnStartup(
  deps: IsolatedShredDeps,
  runParentShred: (compartmentId: string) => UnifiedCompartmentShredOutcome,
): Array<{ compartmentId: string; error: string }> {
  const deferred: Array<{ compartmentId: string; error: string }> = [];

  // Stage 0a: Reset orphan `running` isolated runs (crashed mid-execution with no output) back to `created`.
  try {
    deps.store.isolated.resetOrphanRunningRuns();
  } catch (err) {
    deferred.push({
      compartmentId: "isolated:orphan_running",
      error: err instanceof Error ? err.message : "ResetOrphanRunningFailed",
    });
  }

  // Stage 0b: Complete auto-shred for any crashed `revealed` runs (`retain_input_on_reveal = 0`).
  try {
    const unfinishedReveals = deps.store.isolated.listUnfinishedReveals();
    if (unfinishedReveals.length > 0) {
      shredRevealedRunsInputManifest(deps, unfinishedReveals, "daemon:isolated_reveal_recovery");
    }
  } catch (err) {
    deferred.push({
      compartmentId: "isolated:unfinished_reveals",
      error: err instanceof Error ? err.message : "UnfinishedRevealRecoveryFailed",
    });
  }

  // Stage 0c: Enforce `retainUntilMs` expiry for revealed runs with opt-in retention.
  try {
    enforceExpiredIsolatedRetentions(deps);
  } catch (err) {
    deferred.push({
      compartmentId: "isolated:expired_retentions",
      error: err instanceof Error ? err.message : "ExpiredRetentionEnforcementFailed",
    });
  }

  const allPending = deps.store.listPendingShredCompartments();

  const isolatedPendingIds = new Set<string>();
  for (const p of allPending) {
    if (isIsolatedCompartmentId(p.compartmentId)) isolatedPendingIds.add(p.compartmentId);
  }
  for (const r of deps.store.isolated.listShredPendingRuns()) {
    isolatedPendingIds.add(r.isolatedCompartmentId);
  }

  // Stage 1: Complete unheld child `cmp_isolated_*` runs FIRST.
  for (const cmpId of isolatedPendingIds) {
    try {
      const heldSurviving = inspectRing0RecordsDirect(deps.kernel.dbPath, cmpId).filter(
        (r) => r.holdShredState !== "Shredded" && r.activeHolds > 0,
      );
      if (heldSurviving.length === 0) {
        const run = deps.store.isolated.getRunByCompartment(cmpId);
        if (run) {
          shredSingleIsolatedRun(deps, run.id, { emitEvent: false });
        } else {
          deps.kekManager.deleteCompartmentKek(cmpId, deps.kernel);
          deps.store.clearPendingShredCompartment(cmpId);
        }
      }
    } catch (err) {
      deferred.push({
        compartmentId: cmpId,
        error: err instanceof Error ? err.message : "PendingIsolatedShredRecoveryFailed",
      });
    }
  }

  // Stage 2: Complete unheld parent / non-isolated compartments SECOND.
  for (const pending of deps.store.listPendingShredCompartments()) {
    if (isIsolatedCompartmentId(pending.compartmentId)) continue;
    try {
      const heldSurviving = [
        ...inspectRing0RecordsDirect(deps.kernel.dbPath, pending.compartmentId),
        ...inspectRing0RecordsByIds(deps.kernel.dbPath, pending.pendingRecordIds),
      ].filter((r) => r.holdShredState !== "Shredded" && r.activeHolds > 0);
      const heldChildren = hasActiveChildIsolatedHolds(deps.kernel.dbPath, deps.store, pending.compartmentId);
      if (heldSurviving.length === 0 && heldChildren.length === 0) {
        runParentShred(pending.compartmentId);
      }
    } catch (err) {
      deferred.push({
        compartmentId: pending.compartmentId,
        error: err instanceof Error ? err.message : "PendingShredRecoveryFailed",
      });
    }
  }

  return deferred;
}
