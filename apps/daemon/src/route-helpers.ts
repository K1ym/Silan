import { DatabaseSync } from "node:sqlite";
import type { z } from "zod";
import type { HoldShredState, Microkernel } from "../../../packages/kernel/src/index.ts";
import type { KekManager } from "../../../packages/secrets/src/index.ts";
import type { DaemonStore } from "./store.ts";
import type { DaemonAuthContext } from "./types.ts";

export async function parseJsonBody<T>(
  req: Request,
  schema: z.ZodType<T>,
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return { ok: false, error: "InvalidJsonBody" };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` };
  }
  return { ok: true, data: parsed.data };
}

export function isUnrestrictedHuman(auth: DaemonAuthContext): boolean {
  return auth.isHuman === true && auth.spaceId === undefined;
}

export function isReservedCompartmentId(compartmentId: string): boolean {
  return compartmentId.startsWith("system:");
}

export function resolveAuthorizedSpaceId(
  auth: DaemonAuthContext,
  requestedSpaceId: string | null | undefined,
): { ok: true; spaceId: string | null } | { ok: false; status: 403; error: string } {
  if (!auth.isHuman) {
    if (auth.spaceId === undefined) {
      return { ok: false, status: 403, error: "SovereignGateDenied: non-human principal lacks bound spaceId" };
    }
    if (requestedSpaceId !== undefined && requestedSpaceId !== auth.spaceId) {
      return { ok: false, status: 403, error: "CrossSpaceAccessDenied: principal cannot access another space" };
    }
    return { ok: true, spaceId: auth.spaceId };
  }

  if (auth.spaceId !== undefined && requestedSpaceId !== undefined && requestedSpaceId !== auth.spaceId) {
    return { ok: false, status: 403, error: "CrossSpaceAccessDenied: session bound to a different space" };
  }
  return { ok: true, spaceId: requestedSpaceId !== undefined ? requestedSpaceId : (auth.spaceId ?? null) };
}

export function canAccessCompartment(
  auth: DaemonAuthContext,
  store: DaemonStore,
  compartmentId: string,
): boolean {
  if (isUnrestrictedHuman(auth)) return true;
  if (!auth.spaceId) return false;
  const space = store.getSpace(auth.spaceId);
  return space?.compartmentId === compartmentId;
}

/**
 * Bounded fixed-window per-principal rate limiter for sensitive scan endpoints.
 */
export class PrincipalRateLimiter {
  private readonly maxPerWindow: number;
  private readonly windowMs: number;
  private readonly maxBuckets: number;
  private readonly nowMs: () => number;
  private readonly buckets = new Map<string, { windowStartMs: number; count: number }>();

  constructor(opts: { maxPerWindow: number; windowMs: number; maxBuckets?: number; nowMs?: () => number }) {
    this.maxPerWindow = opts.maxPerWindow;
    this.windowMs = opts.windowMs;
    this.maxBuckets = opts.maxBuckets ?? 4096;
    this.nowMs = opts.nowMs ?? (() => Date.now());
  }

  allow(key: string): boolean {
    const now = this.nowMs();
    const cur = this.buckets.get(key);
    if (!cur || now - cur.windowStartMs >= this.windowMs) {
      if (!cur && this.buckets.size >= this.maxBuckets) {
        for (const [k, b] of this.buckets.entries()) {
          if (now - b.windowStartMs >= this.windowMs) this.buckets.delete(k);
        }
        if (this.buckets.size >= this.maxBuckets) {
          const oldest = this.buckets.keys().next().value;
          if (oldest !== undefined) this.buckets.delete(oldest);
        }
      }
      this.buckets.set(key, { windowStartMs: now, count: 1 });
      return true;
    }
    if (cur.count >= this.maxPerWindow) return false;
    cur.count += 1;
    return true;
  }
}

/**
 * Read-only lookup of a single record's compartment in Ring-0 so cross-compartment reads
 * return a uniform 404 without revealing foreign record existence.
 */
export function inspectRing0RecordCompartment(kernelDbPath: string, recordId: string): string | null {
  const roDb = new DatabaseSync(kernelDbPath, { readOnly: true });
  try {
    const row = roDb.prepare(`SELECT compartment FROM records WHERE id = ?`).get(recordId) as
      | { compartment: string }
      | undefined;
    return row ? row.compartment : null;
  } finally {
    roDb.close();
  }
}

/**
 * Read-only inspection of Ring-0 records belonging to a compartment (including active hold counts)
 * so untracked records and active holds are never missed during compartment crypto-shredding.
 */
export function inspectRing0CompartmentRecords(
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

export function executeCompartmentShred(params: {
  kernel: Microkernel;
  kekManager: KekManager;
  store: DaemonStore;
  compartmentId: string;
}): {
  shreddedRecordIds: string[];
  pendingHoldRecordIds: string[];
  kekDestroyed: boolean;
} {
  const { kernel, kekManager, store, compartmentId } = params;

  const ring0Records = inspectRing0CompartmentRecords(kernel.dbPath, compartmentId);
  const holdCountById = new Map<string, number>();
  for (const r of ring0Records) holdCountById.set(r.id, r.activeHolds);

  const trackedIds = store.listCompartmentRecords(compartmentId);
  const allRecordIds = [...new Set<string>([...ring0Records.map((r) => r.id), ...trackedIds])];

  // Partition targets so VACUUM runs once on the final non-held record instead of N times.
  const heldTargets: string[] = [];
  const shreddableTargets: string[] = [];
  for (const rid of allRecordIds) {
    const curState = kernel.getHoldShredState(rid);
    if (!curState || curState === "Shredded") {
      store.removeCompartmentRecord(compartmentId, rid);
      continue;
    }
    if ((holdCountById.get(rid) ?? 0) > 0) {
      heldTargets.push(rid);
    } else {
      shreddableTargets.push(rid);
    }
  }

  const shreddedRecordIds: string[] = [];
  const pendingHoldRecordIds: string[] = [];

  for (const rid of heldTargets) {
    const res = kernel.shredRecord(rid, { skipVacuum: true });
    if (res.state === "Shredded") {
      shreddedRecordIds.push(rid);
      store.removeCompartmentRecord(compartmentId, rid);
    } else {
      pendingHoldRecordIds.push(rid);
      store.trackCompartmentRecord(compartmentId, rid);
    }
  }

  for (let i = 0; i < shreddableTargets.length; i++) {
    const rid = shreddableTargets[i];
    const isLast = i === shreddableTargets.length - 1;
    const res = kernel.shredRecord(rid, { skipVacuum: !isLast });
    if (res.state === "Shredded") {
      shreddedRecordIds.push(rid);
      store.removeCompartmentRecord(compartmentId, rid);
    } else {
      pendingHoldRecordIds.push(rid);
      store.trackCompartmentRecord(compartmentId, rid);
    }
  }

  // Re-verify Ring-0 directly: preserve compartment KEK if ANY held/pending/active record survives (B08).
  const surviving = inspectRing0CompartmentRecords(kernel.dbPath, compartmentId).filter(
    (r) => r.holdShredState !== "Shredded",
  );
  for (const s of surviving) {
    if (!pendingHoldRecordIds.includes(s.id)) pendingHoldRecordIds.push(s.id);
  }

  let kekDestroyed = false;
  if (surviving.length === 0) {
    kekDestroyed = kekManager.deleteCompartmentKek(compartmentId, kernel);
    store.clearCompartmentRecords(compartmentId);
  }

  return { shreddedRecordIds, pendingHoldRecordIds, kekDestroyed };
}
