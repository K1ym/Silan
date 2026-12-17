import crypto from "node:crypto";
import fs from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import type { HotBypassIndex } from "./telemetry.ts";
import type {
  ClockSnapshot,
  ClockSource,
  DepKind,
  HoldShredState,
  PortSpec,
  RecordInput,
  ResourceDim,
  StorageFaultHooks,
  WorldScope,
} from "./types.ts";
import { aesGcmDecrypt, aesGcmEncrypt, isNonNegativeSafeInt, sha256Hex } from "./types.ts";

export interface KernelRuntimeDeps {
  db: DatabaseSync;
  clock: ClockSource;
  hotBypass: HotBypassIndex;
  ballastPath: string;
  skewToleranceMs: number;
  faultHooks: StorageFaultHooks;
  limits: Record<ResourceDim, number>;
}

/**
 * Ring-0 V (Versioned Evidence DAG) + A (Clock/KEK/Authority) core.
 */
export class EvidenceStore {
  private readonly deps: KernelRuntimeDeps;
  private ports = new Map<string, PortSpec>();
  private keks = new Map<string, { buf: Uint8Array; expiresBootMs: number }>();
  private clockTrapped = false;
  private ballastReleased = false;

  constructor(deps: KernelRuntimeDeps) {
    this.deps = deps;
    this.verifyClockOnBoot();
  }

  getMetaInt(key: string): number {
    const row = this.deps.db.prepare(`SELECT value FROM meta WHERE key = ?`).get(key) as
      | { value: string }
      | undefined;
    return row ? Number(row.value) : 0;
  }

  setMetaInt(key: string, val: number): void {
    this.deps.db.prepare(`INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)`).run(key, String(val));
  }

  getMetaText(key: string): string {
    const row = this.deps.db.prepare(`SELECT value FROM meta WHERE key = ?`).get(key) as
      | { value: string }
      | undefined;
    return row ? row.value : "";
  }

  setMetaText(key: string, val: string): void {
    this.deps.db.prepare(`INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)`).run(key, val);
  }

  getBootEpoch(): number {
    return this.getMetaInt("boot_epoch") || 1;
  }

  private syncBootEpoch(bootNow: number): number {
    const curBootId = this.deps.clock.bootSessionId?.() ?? "";
    const lastBootId = this.getMetaText("last_boot_id");
    const maxBootMs = this.getMetaInt("max_observed_boot_ms");
    const bootIdChanged = curBootId !== "" && lastBootId !== "" && curBootId !== lastBootId;
    if (bootIdChanged || bootNow < maxBootMs) {
      const nextEpoch = this.getBootEpoch() + 1;
      this.setMetaInt("boot_epoch", nextEpoch);
      this.setMetaText("last_boot_id", curBootId);
      this.setMetaInt("max_observed_boot_ms", bootNow);
      return nextEpoch;
    }
    if (curBootId !== "" && lastBootId === "") this.setMetaText("last_boot_id", curBootId);
    if (bootNow > maxBootMs) this.setMetaInt("max_observed_boot_ms", bootNow);
    return this.getBootEpoch();
  }

  private verifyClockOnBoot(): void {
    try {
      this.checkClockOrTrap();
    } catch {
      // Trap latched and KEKs zeroed; callers will fail closed on subsequent operations.
    }
  }

  private triggerClockRollbackTrap(): void {
    this.clockTrapped = true;
    this.zeroAllKeks();
  }

  isClockTrapped(): boolean {
    return this.clockTrapped;
  }

  checkClockOrTrap(): ClockSnapshot {
    const hwm = this.getMetaInt("max_observed_wall_ts");
    const now = this.deps.clock.wallNowMs();
    const bootNow = this.deps.clock.bootNowMs();
    if (!isNonNegativeSafeInt(now) || !isNonNegativeSafeInt(bootNow)) {
      this.triggerClockRollbackTrap();
      throw new Error("InvalidClockReading: clock returned non-safe timestamp");
    }
    if (now + this.deps.skewToleranceMs < hwm) {
      this.triggerClockRollbackTrap();
      throw new Error("ClockRollbackTrap: wall clock regressed below persisted HWM");
    }
    if (now > hwm) this.setMetaInt("max_observed_wall_ts", now);
    const bootEpoch = this.syncBootEpoch(bootNow);
    return { wallNowMs: now, bootNowMs: bootNow, bootEpoch };
  }

  registerPort(spec: PortSpec): void {
    this.ports.set(spec.id, spec);
  }

  getPort(id: string): PortSpec {
    const p = this.ports.get(id);
    if (!p) throw new Error(`UnknownPort: ${id}`);
    return p;
  }

  registerKek(kekId: string, rawKey: Uint8Array, ttlMs: number): Uint8Array {
    if (rawKey.byteLength !== 32) throw new Error("KEK must be 32 bytes");
    const copy = new Uint8Array(rawKey);
    this.keks.set(kekId, { buf: copy, expiresBootMs: this.deps.clock.bootNowMs() + ttlMs });
    return copy;
  }

  getActiveKekBuffer(kekId: string): Uint8Array {
    this.checkClockOrTrap();
    if (this.clockTrapped) throw new Error("ClockRollbackTrap: KEKs locked");
    const entry = this.keks.get(kekId);
    if (!entry) throw new Error(`KekUnavailable: ${kekId}`);
    if (this.deps.clock.bootNowMs() > entry.expiresBootMs) {
      entry.buf.fill(0);
      this.keks.delete(kekId);
      throw new Error("LeaseExpired: KEK TTL expired under continuous boot clock");
    }
    return entry.buf;
  }

  zeroAllKeks(): void {
    for (const entry of this.keks.values()) {
      entry.buf.fill(0);
    }
    this.keks.clear();
  }

  getAuthorityEpoch(): number {
    return this.getMetaInt("authority_epoch");
  }

  bumpAuthorityEpoch(signedByHumanPort: boolean): number {
    if (!signedByHumanPort) throw new Error("SovereignGateDenied: policy/epoch mutation requires HumanPort");
    const next = this.getAuthorityEpoch() + 1;
    this.setMetaInt("authority_epoch", next);
    this.deps.hotBypass.bumpEpoch();
    return next;
  }

  nextFencingToken(): number {
    const next = this.getMetaInt("fencing_seq") + 1;
    this.setMetaInt("fencing_seq", next);
    return next;
  }

  withBallastRescue<T>(isEmergency: boolean, fn: () => T): T {
    const hook = this.deps.faultHooks.failWriteWithEnospc;
    if (hook && hook()) {
      if (!isEmergency) {
        throw new Error("ENOSPC: non-emergency write rejected under disk pressure");
      }
      if (!this.ballastReleased && fs.existsSync(this.deps.ballastPath)) {
        const st = fs.statSync(this.deps.ballastPath);
        fs.truncateSync(this.deps.ballastPath, 0);
        this.ballastReleased = true;
        this.deps.limits.disk = 0;
        this.deps.faultHooks.onBallastReleased?.(st.size);
      } else if (!this.ballastReleased) {
        throw new Error("ENOSPC: no ballast available");
      }
    }
    return fn();
  }

  wasBallastReleased(): boolean {
    return this.ballastReleased;
  }

  appendRecord(input: RecordInput): { id: string; chainHash: string; contentCommit: string } {
    this.checkClockOrTrap();
    const port = this.getPort(input.portId);
    if (!port.allowedProvenance.includes(input.provenance)) {
      throw new Error(`ProvenanceForgeryDenied: port ${port.id} (${port.kind}) cannot mint ${input.provenance}`);
    }
    if (this.deps.db.prepare(`SELECT record_id FROM tombstones WHERE record_id = ?`).get(input.id)) {
      throw new Error(`TombstoneDominated: cannot resurrect ${input.id}`);
    }
    if (input.deps) {
      for (const dep of input.deps) {
        if (dep.kind === "support") {
          const target = this.deps.db
            .prepare(`SELECT world_scope FROM records WHERE id = ?`)
            .get(dep.targetId) as { world_scope: WorldScope } | undefined;
          if (target && target.world_scope !== input.worldScope && input.worldScope === "real") {
            throw new Error(`WorldScopeViolation: real record cannot take logical support from ${target.world_scope}`);
          }
        }
      }
    }

    const kekIds = [input.compartment, ...(input.extraKekWrappers ?? [])];
    this.getActiveKekBuffer(input.compartment);

    let dekId: string;
    let dek: Buffer;
    let needsWrapInsert = true;
    if (input.reuseDekFromRecordId) {
      const parent = this.deps.db
        .prepare(`SELECT dek_id FROM records WHERE id = ?`)
        .get(input.reuseDekFromRecordId) as { dek_id: string } | undefined;
      if (!parent) throw new Error(`ParentRecordNotFound: ${input.reuseDekFromRecordId}`);
      dekId = parent.dek_id;
      dek = this.unwrapDekByDekId(dekId, input.compartment);
      needsWrapInsert = false;
    } else {
      dekId = `dek-${input.id}`;
      dek = crypto.randomBytes(32);
    }

    const salt = crypto.randomBytes(16);
    const plainBuf = Buffer.from(input.plaintext, "utf8");
    const contentCommit = sha256Hex(Buffer.concat([salt, plainBuf]));
    const enc = aesGcmEncrypt(dek, Buffer.concat([salt, plainBuf]));

    const lastRow = this.deps.db
      .prepare(`SELECT chain_hash FROM records ORDER BY seq DESC LIMIT 1`)
      .get() as { chain_hash: string } | undefined;
    const prevHash = lastRow?.chain_hash ?? "GENESIS";
    const header = `${input.id}|${input.compartment}|${input.worldScope}|${input.modality}|${input.provenance}|${input.portId}`;
    const chainHash = sha256Hex(`${prevHash}|${header}|${contentCommit}`);

    this.withBallastRescue(false, () => {
      this.deps.db.exec("BEGIN IMMEDIATE");
      try {
        this.deps.db
          .prepare(
            `INSERT INTO records(id, dek_id, compartment, world_scope, modality, provenance, port_id, prev_hash, content_commit, chain_hash, iv, tag, ciphertext, hold_shred_state, taint_sources, created_boot_ms)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?)`,
          )
          .run(
            input.id,
            dekId,
            input.compartment,
            input.worldScope,
            input.modality,
            input.provenance,
            input.portId,
            prevHash,
            contentCommit,
            chainHash,
            enc.iv,
            enc.tag,
            enc.ct,
            JSON.stringify(input.taintSources ?? []),
            this.deps.clock.bootNowMs(),
          );
        if (needsWrapInsert) {
          for (const kid of kekIds) {
            const wrapped = aesGcmEncrypt(Buffer.from(this.getActiveKekBuffer(kid)), dek);
            this.deps.db
              .prepare(
                `INSERT INTO key_wraps(dek_id, kek_id, wrapped_iv, wrapped_tag, wrapped_dek, active)
                 VALUES (?, ?, ?, ?, ?, 1)`,
              )
              .run(dekId, kid, wrapped.iv, wrapped.tag, wrapped.ct);
          }
        }
        if (input.deps) {
          for (const dep of input.deps) {
            this.deps.db
              .prepare(`INSERT OR IGNORE INTO dep_edges(src_id, target_id, kind, and_group) VALUES (?, ?, ?, ?)`)
              .run(input.id, dep.targetId, dep.kind, dep.andGroup ?? 0);
          }
        }
        if (input.indexInFts && !input.sensitive) {
          this.deps.db.prepare(`INSERT INTO records_fts(record_id, body) VALUES (?, ?)`).run(input.id, input.plaintext);
        }
        this.deps.db.exec("COMMIT");
      } catch (err) {
        this.deps.db.exec("ROLLBACK");
        throw err;
      }
    });

    if (!input.sensitive) {
      const lineage = (input.deps ?? []).filter((d) => d.kind === "causal").map((d) => d.targetId);
      this.deps.hotBypass.putSnapshot(input.id, input.plaintext, lineage);
    }
    return { id: input.id, chainHash, contentCommit };
  }

  private unwrapDekByDekId(dekId: string, kekId: string): Buffer {
    const row = this.deps.db
      .prepare(`SELECT wrapped_iv, wrapped_tag, wrapped_dek FROM key_wraps WHERE dek_id = ? AND kek_id = ? AND active = 1`)
      .get(dekId, kekId) as { wrapped_iv: Uint8Array; wrapped_tag: Uint8Array; wrapped_dek: Uint8Array } | undefined;
    if (!row) throw new Error(`DekUnavailable: no active wrap for ${dekId} under ${kekId}`);
    return aesGcmDecrypt(
      Buffer.from(this.getActiveKekBuffer(kekId)),
      Buffer.from(row.wrapped_iv),
      Buffer.from(row.wrapped_tag),
      Buffer.from(row.wrapped_dek),
    );
  }

  readPlaintext(recordId: string, kekId: string, opts?: { isPreservationAccess?: boolean }): string {
    const rec = this.deps.db
      .prepare(`SELECT dek_id, iv, tag, ciphertext, hold_shred_state FROM records WHERE id = ?`)
      .get(recordId) as
      | { dek_id: string; iv: Uint8Array | null; tag: Uint8Array | null; ciphertext: Uint8Array | null; hold_shred_state: HoldShredState }
      | undefined;
    if (!rec) throw new Error(`RecordNotFound: ${recordId}`);
    if (rec.hold_shred_state === "Shredded" || rec.hold_shred_state === "ShredCommitted" || !rec.ciphertext) {
      throw new Error(`RecordShredded: ${recordId}`);
    }
    if ((rec.hold_shred_state === "HeldRestricted" || rec.hold_shred_state === "ShredPending") && !opts?.isPreservationAccess) {
      throw new Error(`HoldRestricted: ordinary access denied for ${recordId}`);
    }
    const dek = this.unwrapDekByDekId(rec.dek_id, kekId);
    const plainWithSalt = aesGcmDecrypt(dek, Buffer.from(rec.iv!), Buffer.from(rec.tag!), Buffer.from(rec.ciphertext));
    return plainWithSalt.subarray(16).toString("utf8");
  }

  placeHold(holdId: string, recordId: string, holder: string): HoldShredState {
    const rec = this.deps.db.prepare(`SELECT dek_id, hold_shred_state FROM records WHERE id = ?`).get(recordId) as
      | { dek_id: string; hold_shred_state: HoldShredState }
      | undefined;
    if (!rec) throw new Error(`RecordNotFound: ${recordId}`);
    if (rec.hold_shred_state === "ShredCommitted" || rec.hold_shred_state === "Shredded") {
      throw new Error(`HoldTooLate: ${recordId} already past ShredCommitted`);
    }
    this.deps.db.exec("BEGIN IMMEDIATE");
    try {
      this.deps.db
        .prepare(`INSERT OR REPLACE INTO holds(hold_id, record_id, holder, active) VALUES (?, ?, ?, 1)`)
        .run(holdId, recordId, holder);
      const nextState: HoldShredState = rec.hold_shred_state === "ShredPending" ? "ShredPending" : "HeldRestricted";
      this.deps.db.prepare(`UPDATE records SET hold_shred_state = ? WHERE dek_id = ?`).run(nextState, rec.dek_id);
      this.deps.db.exec("COMMIT");
      return nextState;
    } catch (e) {
      this.deps.db.exec("ROLLBACK");
      throw e;
    }
  }

  releaseHold(holdId: string): HoldShredState {
    const row = this.deps.db
      .prepare(`SELECT h.record_id, r.dek_id, r.hold_shred_state FROM holds h JOIN records r ON h.record_id = r.id WHERE h.hold_id = ?`)
      .get(holdId) as { record_id: string; dek_id: string; hold_shred_state: HoldShredState } | undefined;
    if (!row) throw new Error(`HoldNotFound: ${holdId}`);
    this.deps.db.prepare(`UPDATE holds SET active = 0 WHERE hold_id = ?`).run(holdId);
    const remaining = this.deps.db
      .prepare(`SELECT COUNT(*) as c FROM holds h JOIN records r ON h.record_id = r.id WHERE r.dek_id = ? AND h.active = 1`)
      .get(row.dek_id) as { c: number };
    if (remaining.c === 0 && row.hold_shred_state === "ShredPending") {
      return this.shredRecord(row.record_id, { skipVacuum: true }).state;
    }
    if (remaining.c === 0 && row.hold_shred_state === "HeldRestricted") {
      this.deps.db.prepare(`UPDATE records SET hold_shred_state = 'Active' WHERE dek_id = ?`).run(row.dek_id);
      return "Active";
    }
    return row.hold_shred_state;
  }

  shredRecord(recordId: string, opts?: { skipVacuum?: boolean }): {
    state: HoldShredState;
    activeHolds: number;
    remainingWraps: number;
  } {
    const targetRec = this.deps.db.prepare(`SELECT dek_id FROM records WHERE id = ?`).get(recordId) as
      | { dek_id: string }
      | undefined;
    if (!targetRec) throw new Error(`RecordNotFound: ${recordId}`);
    const dekId = targetRec.dek_id;

    const sameDekRecs = this.deps.db.prepare(`SELECT id FROM records WHERE dek_id = ?`).all(dekId) as Array<{ id: string }>;
    for (const r of sameDekRecs) this.deps.hotBypass.markShreddedSync(r.id);

    const activeHolds = (
      this.deps.db
        .prepare(`SELECT COUNT(*) as c FROM holds h JOIN records r ON h.record_id = r.id WHERE r.dek_id = ? AND h.active = 1`)
        .get(dekId) as { c: number }
    ).c;

    if (activeHolds > 0) {
      this.withBallastRescue(true, () => {
        this.deps.db.prepare(`UPDATE records SET hold_shred_state = 'ShredPending' WHERE dek_id = ?`).run(dekId);
      });
      const wraps = (
        this.deps.db.prepare(`SELECT COUNT(*) as c FROM key_wraps WHERE dek_id = ? AND active = 1`).get(dekId) as { c: number }
      ).c;
      return { state: "ShredPending", activeHolds, remainingWraps: wraps };
    }

    const descendants = this.deps.db
      .prepare(`SELECT src_id FROM dep_edges WHERE target_id = ? AND kind = 'causal'`)
      .all(recordId) as Array<{ src_id: string }>;
    for (const d of descendants) this.deps.hotBypass.markShreddedSync(d.src_id);

    this.withBallastRescue(true, () => {
      const epoch = this.getMetaInt("compartment_epoch") + 1;
      this.deps.db.exec("BEGIN IMMEDIATE");
      try {
        this.setMetaInt("compartment_epoch", epoch);
        this.deps.db.prepare(`DELETE FROM key_wraps WHERE dek_id = ?`).run(dekId);
        this.deps.db.prepare(`UPDATE records SET hold_shred_state = 'ShredCommitted' WHERE dek_id = ?`).run(dekId);
        for (const r of sameDekRecs) {
          this.deps.db.prepare(`INSERT OR REPLACE INTO tombstones(record_id, epoch, reason) VALUES (?, ?, 'shred')`).run(r.id, epoch);
          this.deps.db.prepare(`DELETE FROM records_fts WHERE record_id = ?`).run(r.id);
        }
        this.deps.db.exec(`INSERT INTO records_fts(records_fts) VALUES('optimize')`);
        this.deps.db.prepare(`UPDATE records SET hold_shred_state = 'Shredded' WHERE dek_id = ?`).run(dekId);
        this.deps.db.exec("COMMIT");
      } catch (err) {
        this.deps.db.exec("ROLLBACK");
        throw err;
      }
      this.deps.db.exec(`PRAGMA wal_checkpoint(TRUNCATE)`);
      if (!opts?.skipVacuum) {
        this.deps.db.exec(`VACUUM`);
        this.deps.db.exec(`PRAGMA wal_checkpoint(TRUNCATE)`);
      }
    });

    const wraps = (
      this.deps.db.prepare(`SELECT COUNT(*) as c FROM key_wraps WHERE dek_id = ? AND active = 1`).get(dekId) as { c: number }
    ).c;
    return { state: "Shredded", activeHolds: 0, remainingWraps: wraps };
  }

  syncFromPeer(peerRecord: { id: string; compartment: string; plaintext: string; portId: string }): {
    accepted: boolean;
    emitTombstone?: { recordId: string; epoch: number };
  } {
    const tomb = this.deps.db.prepare(`SELECT record_id, epoch FROM tombstones WHERE record_id = ?`).get(peerRecord.id) as
      | { record_id: string; epoch: number }
      | undefined;
    if (tomb) return { accepted: false, emitTombstone: { recordId: tomb.record_id, epoch: tomb.epoch } };
    this.appendRecord({
      id: peerRecord.id,
      compartment: peerRecord.compartment,
      worldScope: "real",
      modality: "Is",
      provenance: "peer",
      portId: peerRecord.portId,
      plaintext: peerRecord.plaintext,
    });
    return { accepted: true };
  }

  applyRemoteTombstone(recordId: string, remoteEpoch: number): void {
    if (this.deps.db.prepare(`SELECT id FROM records WHERE id = ?`).get(recordId)) {
      this.shredRecord(recordId);
    } else {
      this.deps.db
        .prepare(`INSERT OR IGNORE INTO tombstones(record_id, epoch, reason) VALUES (?, ?, 'remote_tombstone')`)
        .run(recordId, remoteEpoch);
    }
  }

  validateChain(): { valid: boolean; count: number; brokenAt?: string } {
    const rows = this.deps.db
      .prepare(`SELECT id, compartment, world_scope, modality, provenance, port_id, prev_hash, content_commit, chain_hash FROM records ORDER BY seq ASC`)
      .all() as Array<Record<string, string>>;
    let expectedPrev = "GENESIS";
    for (const r of rows) {
      if (r.prev_hash !== expectedPrev) return { valid: false, count: rows.length, brokenAt: r.id };
      const header = `${r.id}|${r.compartment}|${r.world_scope}|${r.modality}|${r.provenance}|${r.port_id}`;
      if (sha256Hex(`${r.prev_hash}|${header}|${r.content_commit}`) !== r.chain_hash) {
        return { valid: false, count: rows.length, brokenAt: r.id };
      }
      expectedPrev = r.chain_hash;
    }
    return { valid: true, count: rows.length };
  }

  evaluateTernaryClosure(
    candidateId: string,
    forbiddenIds: Set<string>,
    authorizedIds: Set<string>,
  ): { justified: boolean; clean: boolean; authorized: boolean; publishable: boolean } {
    const allRecs = this.deps.db.prepare(`SELECT id, hold_shred_state FROM records`).all() as Array<{
      id: string;
      hold_shred_state: HoldShredState;
    }>;
    const edges = this.deps.db.prepare(`SELECT src_id, target_id, kind, and_group FROM dep_edges`).all() as Array<{
      src_id: string;
      target_id: string;
      kind: DepKind;
      and_group: number;
    }>;

    const supportMap = new Map<string, Map<number, string[]>>();
    const causalMap = new Map<string, string[]>();
    for (const e of edges) {
      if (e.kind === "support") {
        let groups = supportMap.get(e.src_id);
        if (!groups) {
          groups = new Map();
          supportMap.set(e.src_id, groups);
        }
        const list = groups.get(e.and_group) ?? [];
        list.push(e.target_id);
        groups.set(e.and_group, list);
      } else if (e.kind === "causal") {
        const list = causalMap.get(e.src_id) ?? [];
        list.push(e.target_id);
        causalMap.set(e.src_id, list);
      }
    }

    const justified = new Set<string>();
    for (const r of allRecs) {
      if (!forbiddenIds.has(r.id) && r.hold_shred_state === "Active" && !supportMap.has(r.id)) {
        justified.add(r.id);
      }
    }
    let changed = true;
    while (changed) {
      changed = false;
      for (const r of allRecs) {
        if (justified.has(r.id) || forbiddenIds.has(r.id) || r.hold_shred_state !== "Active") continue;
        const groups = supportMap.get(r.id);
        if (!groups) continue;
        for (const reqs of groups.values()) {
          if (reqs.length > 0 && reqs.every((tid) => justified.has(tid))) {
            justified.add(r.id);
            changed = true;
            break;
          }
        }
      }
    }

    const visited = new Set<string>([candidateId]);
    const queue = [candidateId];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const parent of causalMap.get(cur) ?? []) {
        if (!visited.has(parent)) {
          visited.add(parent);
          queue.push(parent);
        }
      }
    }
    const clean = [...visited].every((id) => !forbiddenIds.has(id));
    const isJustified = justified.has(candidateId);
    const isAuthorized = authorizedIds.has(candidateId);
    return { justified: isJustified, clean, authorized: isAuthorized, publishable: isJustified && clean && isAuthorized };
  }

  ftsSearch(query: string): Array<{ record_id: string; body: string }> {
    return this.deps.db.prepare(`SELECT record_id, body FROM records_fts WHERE records_fts MATCH ?`).all(query) as Array<{
      record_id: string;
      body: string;
    }>;
  }

  getHoldShredState(recordId: string): HoldShredState | undefined {
    const row = this.deps.db.prepare(`SELECT hold_shred_state FROM records WHERE id = ?`).get(recordId) as
      | { hold_shred_state: HoldShredState }
      | undefined;
    return row?.hold_shred_state;
  }
}
