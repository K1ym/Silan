import { DatabaseSync } from "node:sqlite";
import type { HoldShredState } from "../../../packages/kernel/src/index.ts";
import type { MemoryProjectionStore } from "../../../packages/memory/src/index.ts";
import type { DaemonStore } from "./store.ts";
import type { PendingShredCompartment, UnifiedCompartmentShredOutcome } from "./types.ts";

const SQLITE_IN_CHUNK_SIZE = 400;

export interface InspectedRing0Record {
  id: string;
  compartment: string;
  holdShredState: HoldShredState;
  activeHolds: number;
}

export interface BotShredTargets {
  extraEntityIds: string[];
  externalRecords: InspectedRing0Record[];
}

function chunkArray<T>(items: readonly T[], size = SQLITE_IN_CHUNK_SIZE): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Directly inspects Ring-0 `records` & active `holds` counts for an explicit set of record IDs
 * (including `botInSpace` truth records residing in a Space compartment rather than the Bot's own compartment).
 */
export function inspectRing0RecordsByIds(
  kernelDbPath: string,
  recordIds: readonly string[],
): InspectedRing0Record[] {
  const uniqueIds = [...new Set(recordIds.filter(Boolean))];
  if (uniqueIds.length === 0) return [];
  const roDb = new DatabaseSync(kernelDbPath, { readOnly: true });
  try {
    const out: InspectedRing0Record[] = [];
    for (const chunk of chunkArray(uniqueIds)) {
      const ph = chunk.map(() => "?").join(", ");
      const rows = roDb
        .prepare(
          `SELECT r.id, r.compartment, r.hold_shred_state,
             (SELECT COUNT(*) FROM holds h WHERE h.record_id = r.id AND h.active = 1) AS active_holds
           FROM records r WHERE r.id IN (${ph}) ORDER BY r.seq ASC`,
        )
        .all(...chunk) as Array<{
        id: string;
        compartment: string;
        hold_shred_state: HoldShredState;
        active_holds: number;
      }>;
      for (const r of rows) {
        out.push({
          id: r.id,
          compartment: r.compartment,
          holdShredState: r.hold_shred_state,
          activeHolds: Number(r.active_holds),
        });
      }
    }
    return out;
  } finally {
    roDb.close();
  }
}

/**
 * Collects all Bot-owned `memory_entries` / `memory_suppressions` entity IDs (for `daemon_events` purge)
 * AND all Ring-0 verified `botInSpace` truth records (`truth_verified = 1`) plus any previously persisted
 * `pending_record_ids_json` entries so Bot crypto-shredding honors Holds and shreds them in Ring-0.
 */
export function collectBotShredTargets(params: {
  kernelDbPath: string;
  store: DaemonStore;
  memoryStore: MemoryProjectionStore;
  compartmentId: string;
  botId: string;
}): BotShredTargets {
  const cogDb = params.memoryStore.getDatabase();
  const entryRows = cogDb
    .prepare(
      `SELECT id, lineage_id, compartment_id, truth_record_id, truth_verified
       FROM memory_entries WHERE bot_id = ?`,
    )
    .all(params.botId) as Array<{
    id: string;
    lineage_id: string;
    compartment_id: string;
    truth_record_id: string | null;
    truth_verified: number;
  }>;
  const supRows = cogDb
    .prepare(`SELECT id FROM memory_suppressions WHERE bot_id = ?`)
    .all(params.botId) as Array<{ id: string }>;

  const extraEntitySet = new Set<string>();
  const verifiedTruthCmpById = new Map<string, string>();
  for (const r of entryRows) {
    extraEntitySet.add(r.id);
    extraEntitySet.add(r.lineage_id);
    if (r.truth_record_id && r.truth_verified === 1) {
      verifiedTruthCmpById.set(r.truth_record_id, r.compartment_id);
    }
  }
  for (const s of supRows) extraEntitySet.add(s.id);

  const persistedPendingIds = params.store.getPendingShredCompartment(params.compartmentId)?.pendingRecordIds ?? [];
  const persistedSet = new Set<string>(persistedPendingIds);
  const candidateExternalIds = [...new Set<string>([...verifiedTruthCmpById.keys(), ...persistedPendingIds])];
  const inspected = inspectRing0RecordsByIds(params.kernelDbPath, candidateExternalIds);

  const externalRecords = inspected.filter((rec) => {
    if (rec.compartment === params.compartmentId) return false;
    if (persistedSet.has(rec.id)) return true;
    return verifiedTruthCmpById.get(rec.id) === rec.compartment;
  });

  return {
    extraEntityIds: [...extraEntitySet],
    externalRecords,
  };
}

/**
 * Resumes any pending compartment shred matching either `holdCompartmentId` directly OR referencing
 * `holdRecordId` in `pending_shred_compartments.pending_record_ids_json` (e.g. a Bot's pending shred
 * blocked by a Ring-0 Legal Hold on a `botInSpace` truth record stored in a Space compartment).
 */
export function resumePendingShredsAfterHoldRelease(params: {
  kernelDbPath: string;
  store: DaemonStore;
  holdCompartmentId: string;
  holdRecordId: string;
  inspectCompartmentRecords: (
    kernelDbPath: string,
    compartmentId: string,
  ) => Array<{ id: string; holdShredState: HoldShredState; activeHolds: number }>;
  runCompartmentShred: (compartmentId: string) => UnifiedCompartmentShredOutcome;
}): {
  autoShredCompleted: boolean;
  shredOutcome: UnifiedCompartmentShredOutcome | null;
} {
  const directPending = params.store.getPendingShredCompartment(params.holdCompartmentId);
  const recordPendings = params.store.listPendingShredCompartmentsForRecord(params.holdRecordId);

  const ordered: PendingShredCompartment[] = [];
  const seen = new Set<string>();
  for (const p of recordPendings) {
    if (p.compartmentId !== params.holdCompartmentId && !seen.has(p.compartmentId)) {
      seen.add(p.compartmentId);
      ordered.push(p);
    }
  }
  if (directPending && !seen.has(directPending.compartmentId)) {
    seen.add(directPending.compartmentId);
    ordered.push(directPending);
  }
  if (ordered.length === 0) {
    return { autoShredCompleted: false, shredOutcome: null };
  }

  let directOutcome: UnifiedCompartmentShredOutcome | null = null;
  let lastOutcome: UnifiedCompartmentShredOutcome | null = null;
  let ranCount = 0;
  let anyStillPending = false;

  for (const pending of ordered) {
    const ownRecs = params.inspectCompartmentRecords(params.kernelDbPath, pending.compartmentId);
    const extRecs = inspectRing0RecordsByIds(params.kernelDbPath, pending.pendingRecordIds);
    const mergedById = new Map<string, { id: string; holdShredState: HoldShredState; activeHolds: number }>();
    for (const r of ownRecs) mergedById.set(r.id, r);
    for (const r of extRecs) mergedById.set(r.id, r);
    const surviving = [...mergedById.values()].filter((r) => r.holdShredState !== "Shredded");
    const stillHeld = surviving.filter((r) => r.activeHolds > 0);
    if (stillHeld.length === 0) {
      const outcome = params.runCompartmentShred(pending.compartmentId);
      ranCount += 1;
      lastOutcome = outcome;
      if (pending.compartmentId === params.holdCompartmentId) directOutcome = outcome;
      if (outcome.status === "ShredPending") anyStillPending = true;
    } else {
      params.store.markPendingShredCompartment(
        pending.compartmentId,
        pending.spaceId,
        surviving.map((s) => s.id),
      );
      anyStillPending = true;
    }
  }

  return {
    autoShredCompleted: ranCount > 0 && !anyStillPending,
    shredOutcome: directOutcome ?? lastOutcome,
  };
}
