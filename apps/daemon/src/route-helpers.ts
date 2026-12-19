import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { z } from "zod";
import type { CognitiveRuntime } from "../../../packages/cognition/src/index.ts";
import type { HoldShredState, Microkernel } from "../../../packages/kernel/src/index.ts";
import { IncompletePurgeError, type MemoryProjectionStore } from "../../../packages/memory/src/index.ts";
import type { WebClipperPort } from "../../../packages/ports/src/clipper/index.ts";
import { assertPreimageDirIntegrity, purgeCompartmentPreimagesChecked } from "../../../packages/ports/src/fs/index.ts";
import type { ImeEventInbox } from "../../../packages/ports/src/ime/index.ts";
import type { CredentialVault, KekManager } from "../../../packages/secrets/src/index.ts";
import { buildPendingChildrenShredOutcome, cascadeShredChildIsolatedRuns } from "./isolated-cascade.ts";
import { collectBotShredTargets, inspectRing0RecordsByIds } from "./shred-bot-records.ts";
import type { DaemonStore } from "./store.ts";
import {
  isIsolatedCompartmentId,
  isReservedCompartmentId,
  type DaemonAuthContext,
  type UnifiedCompartmentShredOutcome,
} from "./types.ts";

export { isIsolatedCompartmentId, isReservedCompartmentId };

export interface CognitionPurgeCounters {
  synthesisRows: number;
  tensionCards: number;
  notes: number;
  noteBlocks: number;
  ledgerCommitments: number;
  marginNotes: number;
  deliberationDocs: number;
  preferenceSampleSets: number;
}

export function isBusyPurgeError(err: unknown): boolean {
  if (err instanceof IncompletePurgeError) return true;
  if (err instanceof Error) {
    return err.name === "IncompletePurgeError" || /database is locked|SQLITE_BUSY/i.test(err.message);
  }
  return false;
}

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

export function inspectRing0Hold(
  kernelDbPath: string,
  holdId: string,
): { holdId: string; recordId: string; compartment: string; holder: string; active: boolean } | null {
  const roDb = new DatabaseSync(kernelDbPath, { readOnly: true });
  try {
    const row = roDb
      .prepare(
        `SELECT h.hold_id, h.record_id, h.holder, h.active, r.compartment
         FROM holds h JOIN records r ON h.record_id = r.id
         WHERE h.hold_id = ?`,
      )
      .get(holdId) as
      | { hold_id: string; record_id: string; holder: string; active: number; compartment: string }
      | undefined;
    if (!row) return null;
    return {
      holdId: row.hold_id,
      recordId: row.record_id,
      compartment: row.compartment,
      holder: row.holder,
      active: row.active === 1,
    };
  } finally {
    roDb.close();
  }
}

export function inspectRing0AuditSummary(
  kernelDbPath: string,
  limit = 50,
): {
  effects: Array<{
    effectId: string;
    state: string;
    effectiveClass: string;
    sinkId: string;
    targetPath: string | null;
    authorizeEpoch: number | null;
    outcomeDetail: string | null;
  }>;
  activeHoldsByCompartment: Record<string, number>;
} {
  const safeLimit = Math.min(200, Math.max(1, Math.floor(limit)));
  const roDb = new DatabaseSync(kernelDbPath, { readOnly: true });
  try {
    const effectRows = roDb
      .prepare(
        `SELECT effect_id, state, effective_class, sink_id, target_path, authorize_epoch, outcome_detail
         FROM effects ORDER BY rowid DESC LIMIT ?`,
      )
      .all(safeLimit) as Array<Record<string, unknown>>;
    const holdRows = roDb
      .prepare(
        `SELECT r.compartment, COUNT(*) AS cnt
         FROM holds h JOIN records r ON h.record_id = r.id
         WHERE h.active = 1
         GROUP BY r.compartment`,
      )
      .all() as Array<{ compartment: string; cnt: number }>;
    const activeHoldsByCompartment: Record<string, number> = {};
    for (const h of holdRows) activeHoldsByCompartment[h.compartment] = Number(h.cnt);
    return {
      effects: effectRows.map((r) => ({
        effectId: String(r.effect_id),
        state: String(r.state),
        effectiveClass: String(r.effective_class),
        sinkId: String(r.sink_id),
        targetPath: r.target_path != null ? String(r.target_path) : null,
        authorizeEpoch: typeof r.authorize_epoch === "number" ? r.authorize_epoch : null,
        outcomeDetail: r.outcome_detail != null ? String(r.outcome_detail) : null,
      })),
      activeHoldsByCompartment,
    };
  } finally {
    roDb.close();
  }
}

/**
 * Multi-DB staged compartment crypto-shredding with durable pre-shred recovery intent across ALL stores in dataDir:
 *  0. Persist `pending_shred_compartments` intent BEFORE the first irreversible Ring-0 shred call (closes crash window)
 *  1. Ring-0 Microkernel records + KEK destruction (preserving KEK and upper-layer space data if ANY legal hold survives per B08)
 *  2. Hardened pre-image snapshots (`R3-NB-1`) & full space vault credential metadata + `.sec` purge (`R3-NB-2`)
 *  3. Ring-1.5 cognition.sqlite (Memory + FTS5 trigram + Synthesis + Tensions + Notes/FTS5 + Commitments/FTS5 + MarginNotes + DeliberationSearch + PreferenceSamples + shred tombstone + WAL TRUNCATE + VACUUM)
 *  4. IME inbox (`ime.sqlite`) + WebClipper (`clipper.sqlite`) + WAL TRUNCATE + VACUUM
 *  5. DaemonStore daemon.sqlite (mandates, deliberations, commitments, chat_turns, daemon_events, tombstoned space row, shred tombstone + WAL TRUNCATE + VACUUM; clears pending_shred ONLY after every stage passes)
 *  6. In-memory CognitiveRuntime pending evidence for the owning Space
 */
export function executeCompartmentShred(params: {
  kernel: Microkernel;
  kekManager: KekManager;
  vault: CredentialVault;
  store: DaemonStore;
  memoryStore: MemoryProjectionStore;
  cognitiveRuntime: CognitiveRuntime;
  imeInbox?: ImeEventInbox;
  clipperPort?: WebClipperPort;
  purgeCountersRef: CognitionPurgeCounters;
  compartmentId: string;
  activeIsolatedRunAborts?: Map<string, AbortController>;
}): UnifiedCompartmentShredOutcome {
  const {
    kernel,
    kekManager,
    vault,
    store,
    memoryStore,
    cognitiveRuntime,
    imeInbox,
    clipperPort,
    purgeCountersRef,
    compartmentId,
    activeIsolatedRunAborts,
  } = params;
  const owningSpace = store.getSpaceByCompartment(compartmentId);
  const owningBot = owningSpace ? undefined : store.bots.getBotByCompartment(compartmentId);
  const deliberationIds = owningSpace ? store.listDeliberations(owningSpace.id).map((d) => d.id) : [];

  const preimageDir = path.join(path.dirname(kernel.dbPath), "preimages");
  // Pre-flight integrity checks BEFORE modifying Ring-0 records or destroying compartment KEK (B-1).
  assertPreimageDirIntegrity(preimageDir);
  vault.assertPurgeReady();

  // P0-3: Cascade shred all child clean-room runs (`cmp_isolated_*`) FIRST; if ANY child is Hold-gated,
  // keep BOTH parent and child pending without breaking parent-child linkage or purging parent state!
  const childCascade = cascadeShredChildIsolatedRuns(
    { kernel, kekManager, store, activeIsolatedRunAborts },
    compartmentId,
    owningSpace?.id ?? null,
  );
  if (childCascade.pendingChildren.length > 0) {
    return buildPendingChildrenShredOutcome(childCascade);
  }

  const ring0Records = inspectRing0CompartmentRecords(kernel.dbPath, compartmentId);
  const botTargets = owningBot
    ? collectBotShredTargets({ kernelDbPath: kernel.dbPath, store, memoryStore, compartmentId, botId: owningBot.id })
    : { extraEntityIds: [] as string[], externalRecords: [] };
  const holdCountById = new Map<string, number>();
  const recordCompartmentById = new Map<string, string>();
  for (const r of ring0Records) { holdCountById.set(r.id, r.activeHolds); recordCompartmentById.set(r.id, compartmentId); }
  for (const r of botTargets.externalRecords) { holdCountById.set(r.id, r.activeHolds); recordCompartmentById.set(r.id, r.compartment); }

  const trackedIds = store.listCompartmentRecords(compartmentId);
  const externalRecordIds = botTargets.externalRecords.map((r) => r.id);
  const allRecordIds = [...new Set<string>([...ring0Records.map((r) => r.id), ...trackedIds, ...externalRecordIds])];

  const heldTargets: string[] = [];
  const shreddableTargets: string[] = [];
  for (const rid of allRecordIds) {
    const recCmp = recordCompartmentById.get(rid) ?? compartmentId;
    const curState = kernel.getHoldShredState(rid);
    if (!curState || curState === "Shredded") {
      store.removeCompartmentRecord(compartmentId, rid);
      if (recCmp !== compartmentId) store.removeCompartmentRecord(recCmp, rid);
      continue;
    }
    if ((holdCountById.get(rid) ?? 0) > 0) heldTargets.push(rid);
    else shreddableTargets.push(rid);
  }

  const shreddedRecordIds: string[] = [];
  const pendingHoldRecordIds: string[] = [];

  // Persist durable shred intent BEFORE the first irreversible Ring-0 shredRecord() call
  // so crash recovery on reboot always finishes staged multi-DB erasure.
  store.markPendingShredCompartment(compartmentId, owningSpace?.id ?? null, [
    ...heldTargets,
    ...shreddableTargets,
  ]);

  const applyShredTarget = (rid: string, skipVacuum: boolean) => {
    const recCmp = recordCompartmentById.get(rid) ?? compartmentId;
    const res = kernel.shredRecord(rid, { skipVacuum });
    if (res.state === "Shredded") {
      shreddedRecordIds.push(rid);
      store.removeCompartmentRecord(compartmentId, rid);
      if (recCmp !== compartmentId) store.removeCompartmentRecord(recCmp, rid);
    } else {
      pendingHoldRecordIds.push(rid);
      store.trackCompartmentRecord(recCmp, rid);
    }
  };
  for (const rid of heldTargets) applyShredTarget(rid, true);
  for (let i = 0; i < shreddableTargets.length; i++) applyShredTarget(shreddableTargets[i], i !== shreddableTargets.length - 1);

  // Re-verify Ring-0 directly: preserve compartment KEK if ANY own or botInSpace held/pending record survives (B08).
  const survivingById = new Map<string, { id: string; holdShredState: HoldShredState; activeHolds: number }>();
  for (const r of inspectRing0CompartmentRecords(kernel.dbPath, compartmentId)) {
    if (r.holdShredState !== "Shredded") survivingById.set(r.id, r);
  }
  for (const r of inspectRing0RecordsByIds(kernel.dbPath, externalRecordIds)) {
    if (r.holdShredState !== "Shredded") survivingById.set(r.id, r);
  }
  const surviving = [...survivingById.values()];
  for (const s of surviving) {
    if (!pendingHoldRecordIds.includes(s.id)) pendingHoldRecordIds.push(s.id);
  }

  let pendingShredRecorded = false;
  let kekDestroyed = false;
  let purgedPreimageFiles = 0;
  let tamperedPreimageAlerts: Array<{ fileName: string; observedMode: number; action: string }> = [];
  let revokedSpaceSecrets = 0;
  let purgedSpaceSecretRows = 0;
  let tamperedSecretFiles: string[] = [];
  let purgedMemoryEntries = 0;
  let purgedFtsRows = 0;
  let purgedSuppressions = 0;
  let invalidatedConversationIds: string[] = [];
  let purgedSynthesisRows = 0;
  let purgedTensionCards = 0;
  let purgedNotes = 0;
  let purgedNoteBlocks = 0;
  let purgedLedgerCommitments = 0;
  let purgedMarginNotes = 0;
  let purgedDeliberationDocs = 0;
  let purgedPreferenceSampleSets = 0;
  let purgedImeEvents = 0;
  let purgedImeCommitments = 0;
  let purgedClippedSources = 0;
  let purgedDaemonMandates = 0;
  let purgedDaemonDeliberations = 0;
  let purgedDaemonCommitments = 0;
  let purgedDaemonChatTurns = 0;
  let purgedDaemonEvents = 0;
  let purgedPendingEvidence = 0;

  if (surviving.length > 0) {
    // R3-NB-3: Record deferred upper-layer purge so legal-hold release or retry completes cleanup automatically.
    store.markPendingShredCompartment(compartmentId, owningSpace?.id ?? null, pendingHoldRecordIds);
    pendingShredRecorded = true;
  } else {
    // B-1: Persist durable recovery intent BEFORE destroying KEK; cleared only when every purge stage succeeds.
    store.markPendingShredCompartment(compartmentId, owningSpace?.id ?? null, []);

    // If any already-shredded Ring-0 record was freed via releaseHold(skipVacuum: true), trigger one clean VACUUM.
    const lastAlreadyShreddedId =
      shreddableTargets.length === 0
        ? (ring0Records[ring0Records.length - 1]?.id ?? botTargets.externalRecords[botTargets.externalRecords.length - 1]?.id ?? null)
        : null;
    if (lastAlreadyShreddedId) {
      kernel.shredRecord(lastAlreadyShreddedId, { skipVacuum: false });
    }

    kekDestroyed = kekManager.deleteCompartmentKek(compartmentId, kernel);
    store.clearCompartmentRecords(compartmentId);

    const stageErrors: unknown[] = [];

    // R3-NB-1: Hardened pre-image purge isolates foreign symlinks/tamper into alerts without aborting downstream purges.
    try {
      const preRes = purgeCompartmentPreimagesChecked(preimageDir, compartmentId);
      purgedPreimageFiles = preRes.purgedCount;
      tamperedPreimageAlerts = preRes.tamperedFiles.map((a) => ({
        fileName: a.fileName,
        observedMode: a.observedMode,
        action: a.action,
      }));
    } catch (err) {
      stageErrors.push(err);
    }

    // R3-NB-2: Scrub ALL space-scoped vault credentials (active + previously revoked metadata rows & .sec files).
    if (owningSpace) {
      try {
        const vaultPurge = vault.purgeSpaceCredentials(owningSpace.id);
        revokedSpaceSecrets = vaultPurge.revokedCount;
        purgedSpaceSecretRows = vaultPurge.purgedMetadataRows;
        tamperedSecretFiles = vaultPurge.tamperedSecretFiles;
      } catch (err) {
        stageErrors.push(err);
      }
    }

    // Synchronously purge Ring-1.5 cognition.sqlite in ONE atomic transaction + WAL TRUNCATE + VACUUM
    purgeCountersRef.synthesisRows = 0;
    purgeCountersRef.tensionCards = 0;
    purgeCountersRef.notes = 0;
    purgeCountersRef.noteBlocks = 0;
    purgeCountersRef.ledgerCommitments = 0;
    purgeCountersRef.marginNotes = 0;
    purgeCountersRef.deliberationDocs = 0;
    purgeCountersRef.preferenceSampleSets = 0;
    try {
      const memPurge = memoryStore.purgeCompartmentProjection(compartmentId, { botId: owningBot?.id });
      purgedMemoryEntries = memPurge.deletedEntries;
      purgedFtsRows = memPurge.deletedFtsRows;
      purgedSuppressions = memPurge.deletedSuppressions;
      invalidatedConversationIds = memPurge.invalidatedConversationIds;
      purgedSynthesisRows = purgeCountersRef.synthesisRows;
      purgedTensionCards = purgeCountersRef.tensionCards;
      purgedNotes = purgeCountersRef.notes;
      purgedNoteBlocks = purgeCountersRef.noteBlocks;
      purgedLedgerCommitments = purgeCountersRef.ledgerCommitments;
      purgedMarginNotes = purgeCountersRef.marginNotes;
      purgedDeliberationDocs = purgeCountersRef.deliberationDocs;
      purgedPreferenceSampleSets = purgeCountersRef.preferenceSampleSets;
    } catch (err) {
      stageErrors.push(err);
    }

    // Purge IME inbox (matching compartmentId OR owningSpace.id) & WebClipper sources
    if (imeInbox) {
      try {
        const imePurge = imeInbox.purgeCompartmentEvents(compartmentId, { spaceId: owningSpace?.id ?? null });
        purgedImeEvents = imePurge.deletedEvents;
        purgedImeCommitments = imePurge.deletedCommitments;
      } catch (err) {
        stageErrors.push(err);
      }
    }
    if (clipperPort) {
      try {
        purgedClippedSources = clipperPort.purgeCompartmentSources(compartmentId);
      } catch (err) {
        stageErrors.push(err);
      }
    }

    // Synchronously purge daemon.sqlite plaintext rows + strict WAL TRUNCATE/VACUUM (marker stays until ALL stages pass).
    try {
      const daemonPurge = store.purgeCompartmentData(compartmentId, owningSpace?.id ?? null, {
        extraEntityIds: botTargets.extraEntityIds,
      });
      purgedDaemonMandates = daemonPurge.deletedMandates;
      purgedDaemonDeliberations = daemonPurge.deletedDeliberations;
      purgedDaemonCommitments = daemonPurge.deletedCommitments + purgedLedgerCommitments;
      purgedDaemonChatTurns = daemonPurge.deletedChatTurns;
      purgedDaemonEvents = daemonPurge.deletedEvents;
    } catch (err) {
      stageErrors.push(err);
    }

    // Clear in-memory pending counter-evidence for this space
    purgedPendingEvidence = owningSpace ? cognitiveRuntime.purgeSpaceState(owningSpace.id, deliberationIds) : 0;

    if (stageErrors.length > 0) {
      throw stageErrors[0];
    }

    // R2-B1: Clear durable recovery marker ONLY after EVERY stage (including daemon.sqlite's own WAL truncate) succeeded!
    store.clearPendingShredCompartment(compartmentId);
  }

  return {
    status: surviving.length > 0 ? "ShredPending" : "Shredded",
    ...(childCascade.shreddedChildRunIds.length > 0 ? { shreddedChildRunIds: childCascade.shreddedChildRunIds } : {}),
    shreddedRecordIds,
    pendingHoldRecordIds,
    pendingShredRecorded,
    kekDestroyed,
    purgedMemoryEntries,
    purgedFtsRows,
    purgedSuppressions,
    invalidatedConversationIds,
    purgedSynthesisRows,
    purgedTensionCards,
    purgedNotes,
    purgedNoteBlocks,
    purgedLedgerCommitments,
    purgedMarginNotes,
    purgedDeliberationDocs,
    purgedPreferenceSampleSets,
    purgedImeEvents,
    purgedImeCommitments,
    purgedClippedSources,
    purgedDaemonMandates,
    purgedDaemonDeliberations,
    purgedDaemonCommitments,
    purgedDaemonChatTurns,
    purgedDaemonEvents,
    purgedPendingEvidence,
    purgedPreimageFiles,
    tamperedPreimageAlerts,
    revokedSpaceSecrets,
    purgedSpaceSecretRows,
    tamperedSecretFiles,
  };
}
