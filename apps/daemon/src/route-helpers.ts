import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { z } from "zod";
import type { CognitiveRuntime } from "../../../packages/cognition/src/index.ts";
import type { HoldShredState, Microkernel } from "../../../packages/kernel/src/index.ts";
import type { MemoryProjectionStore } from "../../../packages/memory/src/index.ts";
import { purgeCompartmentPreimages } from "../../../packages/ports/src/fs/index.ts";
import type { CredentialVault, KekManager } from "../../../packages/secrets/src/index.ts";
import type { DaemonStore } from "./store.ts";
import type { DaemonAuthContext, UnifiedCompartmentShredOutcome } from "./types.ts";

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

export async function readRawJsonBody(
  req: Request,
): Promise<{ ok: true; raw: unknown } | { ok: false; error: string }> {
  try {
    return { ok: true, raw: await req.json() };
  } catch {
    return { ok: false, error: "InvalidJsonBody" };
  }
}

export function isUnrestrictedHuman(auth: DaemonAuthContext): boolean {
  return auth.isHuman === true && auth.spaceId === undefined;
}

export function deriveActorId(auth: DaemonAuthContext): string {
  const role = auth.isHuman ? "human" : "agent";
  const principal = (auth.principal ?? "unknown").trim() || "unknown";
  return `${role}:${principal}`;
}

export function isReservedCompartmentId(compartmentId: string): boolean {
  return compartmentId.startsWith("system:");
}

const FORBIDDEN_AUTH_BODY_FIELDS = new Set(["humanStated", "userStated", "explicitHumanOverride"]);

/**
 * Recursively detects any client attempt to smuggle server-derived authority booleans
 * (`humanStated`, `userStated`, `explicitHumanOverride`) in request JSON payloads.
 */
export function containsForbiddenClientAuthField(value: unknown, depth = 0): string | null {
  if (depth > 8 || value === null || typeof value !== "object") return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = containsForbiddenClientAuthField(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_AUTH_BODY_FIELDS.has(k)) return k;
    const hit = containsForbiddenClientAuthField(v, depth + 1);
    if (hit) return hit;
  }
  return null;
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

/**
 * Unified atomic compartment crypto-shredding across ALL stores in dataDir:
 *  1. Ring-0 Microkernel records + KEK destruction (preserving KEK and upper-layer space data if ANY legal hold survives per B08)
 *  2. Encrypted pre-image snapshots (`preimages/*.preimage.json`) & space-scoped vault secrets (`.sec` value files)
 *  3. Ring-1.5 cognition.sqlite (MemoryProjectionStore + memory_fts optimize + LivingSynthesisStore + TensionCardStore + WAL TRUNCATE + VACUUM)
 *  4. DaemonStore daemon.sqlite (mandates, deliberations, commitments, chat_turns, daemon_events, tombstoned space row + WAL TRUNCATE + VACUUM)
 *  5. In-memory CognitiveRuntime pending evidence for the owning Space
 * Note: Frozen Ring-0's `effects` 2PC journal retains historical filesystem paths (`target_path`/`tmp_path`/`mutex_tuple`) for hash-chain integrity; zero user record or file contents survive.
 */
export function executeCompartmentShred(params: {
  kernel: Microkernel;
  kekManager: KekManager;
  vault: CredentialVault;
  store: DaemonStore;
  memoryStore: MemoryProjectionStore;
  cognitiveRuntime: CognitiveRuntime;
  purgeCountersRef: { synthesisRows: number; tensionCards: number };
  compartmentId: string;
}): UnifiedCompartmentShredOutcome {
  const { kernel, kekManager, vault, store, memoryStore, cognitiveRuntime, purgeCountersRef, compartmentId } = params;
  const owningSpace = store.getSpaceByCompartment(compartmentId);
  const deliberationIds = owningSpace ? store.listDeliberations(owningSpace.id).map((d) => d.id) : [];

  const ring0Records = inspectRing0CompartmentRecords(kernel.dbPath, compartmentId);
  const holdCountById = new Map<string, number>();
  for (const r of ring0Records) holdCountById.set(r.id, r.activeHolds);

  const trackedIds = store.listCompartmentRecords(compartmentId);
  const allRecordIds = [...new Set<string>([...ring0Records.map((r) => r.id), ...trackedIds])];

  const heldTargets: string[] = [];
  const shreddableTargets: string[] = [];
  for (const rid of allRecordIds) {
    const curState = kernel.getHoldShredState(rid);
    if (!curState || curState === "Shredded") {
      store.removeCompartmentRecord(compartmentId, rid);
      continue;
    }
    if ((holdCountById.get(rid) ?? 0) > 0) heldTargets.push(rid);
    else shreddableTargets.push(rid);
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
  let purgedPreimageFiles = 0;
  let revokedSpaceSecrets = 0;
  let purgedMemoryEntries = 0;
  let purgedFtsRows = 0;
  let purgedSuppressions = 0;
  let invalidatedConversationIds: string[] = [];
  let purgedSynthesisRows = 0;
  let purgedTensionCards = 0;
  let purgedDaemonMandates = 0;
  let purgedDaemonDeliberations = 0;
  let purgedDaemonCommitments = 0;
  let purgedDaemonChatTurns = 0;
  let purgedDaemonEvents = 0;
  let purgedPendingEvidence = 0;

  if (surviving.length === 0) {
    kekDestroyed = kekManager.deleteCompartmentKek(compartmentId, kernel);
    store.clearCompartmentRecords(compartmentId);

    const preimageDir = path.join(path.dirname(kernel.dbPath), "preimages");
    purgedPreimageFiles = purgeCompartmentPreimages(preimageDir, compartmentId);

    if (owningSpace) {
      const spaceSecrets = vault.listMetadata({
        spaceId: owningSpace.id,
        includeGlobal: false,
        includeRevoked: false,
      });
      for (const sec of spaceSecrets) {
        vault.revokeSecret(sec.id, owningSpace.id);
        revokedSpaceSecrets += 1;
      }
    }

    // Synchronously purge Ring-1.5 projections (memory + FTS5 + checkpoints + synthesis + tensions) in ONE transaction + VACUUM
    purgeCountersRef.synthesisRows = 0;
    purgeCountersRef.tensionCards = 0;
    const memPurge = memoryStore.purgeCompartmentProjection(compartmentId);
    purgedMemoryEntries = memPurge.deletedEntries;
    purgedFtsRows = memPurge.deletedFtsRows;
    purgedSuppressions = memPurge.deletedSuppressions;
    invalidatedConversationIds = memPurge.invalidatedConversationIds;
    purgedSynthesisRows = purgeCountersRef.synthesisRows;
    purgedTensionCards = purgeCountersRef.tensionCards;

    // Synchronously purge daemon.sqlite plaintext rows, tombstone space row & events + WAL TRUNCATE + VACUUM
    const daemonPurge = store.purgeCompartmentData(compartmentId, owningSpace?.id ?? null);
    purgedDaemonMandates = daemonPurge.deletedMandates;
    purgedDaemonDeliberations = daemonPurge.deletedDeliberations;
    purgedDaemonCommitments = daemonPurge.deletedCommitments;
    purgedDaemonChatTurns = daemonPurge.deletedChatTurns;
    purgedDaemonEvents = daemonPurge.deletedEvents;

    // Clear in-memory pending counter-evidence for this space
    purgedPendingEvidence = owningSpace ? cognitiveRuntime.purgeSpaceState(owningSpace.id, deliberationIds) : 0;
  }

  return {
    shreddedRecordIds,
    pendingHoldRecordIds,
    kekDestroyed,
    purgedMemoryEntries,
    purgedFtsRows,
    purgedSuppressions,
    invalidatedConversationIds,
    purgedSynthesisRows,
    purgedTensionCards,
    purgedDaemonMandates,
    purgedDaemonDeliberations,
    purgedDaemonCommitments,
    purgedDaemonChatTurns,
    purgedDaemonEvents,
    purgedPendingEvidence,
    purgedPreimageFiles,
    revokedSpaceSecrets,
  };
}
