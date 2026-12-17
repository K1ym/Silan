import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  assertStagedIntegrity,
  authorizePreparedEffect,
  beginExternalDispatch,
  beginFileDispatch,
  cleanupTempFile,
  computePersistedLease,
  readRegularFileHashNoFollow,
  readTargetHashNoFollow,
  recheckFilePreDispatch,
  stageTempFile,
  transitionFileToDispatched,
} from "./effect-guards.ts";
import type { EvidenceStore } from "./store.ts";
import type {
  CapToken,
  ClockSource,
  EffectClass,
  EffectState,
  ExternalEffectSpec,
  FileEffectSpec,
  ResourceDim,
  ResourceSnapshot,
  Right,
  StorageFaultHooks,
} from "./types.ts";
import { capAllows, fsyncDirBestEffort, maxEffectClass, sha256Hex } from "./types.ts";

export interface EffectGateDeps {
  db: DatabaseSync;
  clock: ClockSource;
  store: EvidenceStore;
  prestateBudgetBytes: number;
  limits: Record<ResourceDim, number>;
  faultHooks: StorageFaultHooks;
  fsUuidResolver: (dirPath: string) => string;
}

/**
 * Ring-0 R (Conserved Reservations) + E (Mediated 2PC Effect Gate & Fiber CAS Wake).
 */
export class EffectGate {
  private readonly deps: EffectGateDeps;
  private spent: Record<ResourceDim, number> = {
    money: 0,
    compute: 0,
    attention: 0,
    disk: 0,
    disclosure: 0,
  };
  private disclosureBySecret = new Map<string, number>();

  constructor(deps: EffectGateDeps) {
    this.deps = deps;
    this.reloadSpentFromDb();
  }

  private reloadSpentFromDb(): void {
    const rows = this.deps.db.prepare(`SELECT dim, spent FROM resource_ledger`).all() as Array<{
      dim: ResourceDim;
      spent: number;
    }>;
    for (const r of rows) this.spent[r.dim] = r.spent;
  }

  getResourceSnapshot(): ResourceSnapshot {
    const liveReserved: Record<ResourceDim, number> = { money: 0, compute: 0, attention: 0, disk: 0, disclosure: 0 };
    const unsettledExposure: Record<ResourceDim, number> = { money: 0, compute: 0, attention: 0, disk: 0, disclosure: 0 };
    const rows = this.deps.db
      .prepare(`SELECT reserved_json, exposure_json FROM effects WHERE state IN ('Prepared', 'Authorized', 'Dispatched', 'OutcomeUnknown')`)
      .all() as Array<{ reserved_json: string; exposure_json: string }>;
    for (const r of rows) {
      const res = JSON.parse(r.reserved_json) as Partial<Record<ResourceDim, number>>;
      const exp = JSON.parse(r.exposure_json) as Partial<Record<ResourceDim, number>>;
      for (const dim of Object.keys(liveReserved) as ResourceDim[]) {
        liveReserved[dim] += res[dim] ?? 0;
        unsettledExposure[dim] += exp[dim] ?? 0;
      }
    }
    return { limits: { ...this.deps.limits }, spent: { ...this.spent }, liveReserved, unsettledExposure };
  }

  chargeSourceDisclosure(secretId: string, bits: number, maxBudget: number): void {
    const prev = this.disclosureBySecret.get(secretId) ?? 0;
    if (prev + bits > maxBudget) {
      throw new Error(`DisclosureBudgetExceeded: secret=${secretId} (${prev}+${bits} > ${maxBudget})`);
    }
    this.disclosureBySecret.set(secretId, prev + bits);
  }

  getSourceDisclosure(secretId: string): number {
    return this.disclosureBySecret.get(secretId) ?? 0;
  }

  private checkBudgetOrThrow(cost: Partial<Record<ResourceDim, number>>): void {
    const snap = this.getResourceSnapshot();
    for (const [dim, amt] of Object.entries(cost) as Array<[ResourceDim, number]>) {
      if (amt <= 0) continue;
      if (snap.spent[dim] + snap.liveReserved[dim] + amt > snap.limits[dim]) {
        throw new Error(`QuotaExceeded: dim=${dim} need=${amt} avail=${snap.limits[dim] - snap.spent[dim] - snap.liveReserved[dim]}`);
      }
    }
  }

  private settleSpend(cost: Partial<Record<ResourceDim, number>>): void {
    for (const [dim, amt] of Object.entries(cost) as Array<[ResourceDim, number]>) {
      if (!amt || amt <= 0) continue;
      this.spent[dim] += amt;
      this.deps.db
        .prepare(`INSERT INTO resource_ledger(dim, spent) VALUES (?, ?) ON CONFLICT(dim) DO UPDATE SET spent = excluded.spent`)
        .run(dim, this.spent[dim]);
    }
  }

  prepareFileEffect(spec: FileEffectSpec): {
    effectId: string;
    effectiveClass: EffectClass;
    state: EffectState;
    preHash: string;
    postHash: string;
    tmpPath: string;
    fencingToken: number;
  } {
    const clockSnap = this.deps.store.checkClockOrTrap();
    const port = this.deps.store.getPort(spec.portId);
    const currentEpoch = this.deps.store.getAuthorityEpoch();
    if (
      !capAllows(
        spec.cap,
        { right: "Commit", target: spec.targetPath, purpose: "file_write", worldScope: "real" },
        clockSnap.bootNowMs,
        currentEpoch,
      )
    ) {
      throw new Error("CapDenied: invalid/expired/revoked capability for file_write");
    }
    const lease = computePersistedLease(clockSnap, spec.cap.execExpiresBootMs);

    const preBytes = fs.existsSync(spec.targetPath) ? fs.readFileSync(spec.targetPath) : Buffer.alloc(0);
    const preHash = sha256Hex(preBytes);
    const postHash = sha256Hex(spec.newContent);

    let effectiveClass = maxEffectClass(spec.declaredClass, port.physicalCeiling);
    if (!port.trusted && effectiveClass === "compensatable") effectiveClass = "irreversible";
    if (preBytes.byteLength > this.deps.prestateBudgetBytes) effectiveClass = "irreversible";

    const cost: Partial<Record<ResourceDim, number>> = { disk: spec.newContent.byteLength, ...(spec.cost ?? {}) };
    this.checkBudgetOrThrow(cost);

    const parentDir = path.dirname(spec.targetPath);
    const fsUuid = this.deps.fsUuidResolver(parentDir);
    const tmpPath = path.join(parentDir, `.silan-tmp-${spec.effectId}-${crypto.randomBytes(4).toString("hex")}`);
    const fencingToken = this.deps.store.nextFencingToken();
    const initialState: EffectState = effectiveClass === "irreversible" && !spec.authorizedByHuman ? "Prepared" : "Authorized";

    this.deps.db.exec("BEGIN IMMEDIATE");
    try {
      this.deps.db
        .prepare(
          `INSERT INTO effects(
             effect_id, port_id, declared_class, effective_class, state, mutex_tuple, sink_id,
             idempotent, target_path, tmp_path, fs_uuid, pre_hash, post_hash, authorize_epoch,
             exec_expires_boot_ms, exec_boot_epoch, exec_expires_wall_ms, fencing_token, reserved_json, exposure_json
           ) VALUES (?, ?, ?, ?, ?, ?, 'local_fs', 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          spec.effectId,
          spec.portId,
          spec.declaredClass,
          effectiveClass,
          initialState,
          spec.mutexTuple,
          spec.targetPath,
          tmpPath,
          fsUuid,
          preHash,
          postHash,
          currentEpoch,
          lease.execExpiresBootMs,
          lease.execBootEpoch,
          lease.execExpiresWallMs,
          fencingToken,
          JSON.stringify(cost),
          JSON.stringify({}),
        );
      this.deps.db.exec("COMMIT");
    } catch (err) {
      this.deps.db.exec("ROLLBACK");
      throw err;
    }

    return { effectId: spec.effectId, effectiveClass, state: initialState, preHash, postHash, tmpPath, fencingToken };
  }

  authorizeEffect(effectId: string, humanPortId: string): void {
    authorizePreparedEffect(this.deps, effectId, humanPortId);
  }

  dispatchFileEffect(
    effectId: string,
    newContent: Buffer,
    hooks?: { afterTmpFsync?: () => void; afterRename?: () => void },
  ): { state: EffectState; conflictPath?: string; outcomeDetail?: string } {
    const start = beginFileDispatch(this.deps, effectId, newContent);
    if ("blocked" in start) return start.blocked;
    const { row, payload } = start;

    const targetPath = String(row.target_path);
    const tmpPath = String(row.tmp_path);
    const parentDir = path.dirname(targetPath);

    if (this.deps.fsUuidResolver(parentDir) !== String(row.fs_uuid)) {
      const blockedMount = recheckFilePreDispatch(this.deps, effectId);
      if (blockedMount) return blockedMount;
      this.deps.db
        .prepare(`UPDATE effects SET state = 'OutcomeUnknown', outcome_detail = 'MountMismatch' WHERE effect_id = ? AND state = 'Authorized'`)
        .run(effectId);
      return { state: "OutcomeUnknown", outcomeDetail: "MountMismatch" };
    }

    const curHash = readTargetHashNoFollow(targetPath);
    if (curHash !== String(row.pre_hash)) {
      const blockedConflict = recheckFilePreDispatch(this.deps, effectId);
      if (blockedConflict) return blockedConflict;
      const ext = path.extname(targetPath);
      const conflictPath = path.join(parentDir, `.silan-conflict-${path.basename(targetPath, ext)}-${effectId}${ext}`);
      fs.writeFileSync(conflictPath, payload);
      this.deps.db
        .prepare(
          `UPDATE effects SET state = 'Reconciled', exposure_json = '{}', outcome_detail = 'ConflictDraft', witness_json = ? WHERE effect_id = ? AND state = 'Authorized'`,
        )
        .run(JSON.stringify({ conflictPath, observedHash: curHash }), effectId);
      return { state: "Reconciled", conflictPath, outcomeDetail: "ConflictDraft" };
    }

    const blockedBeforeTmp = recheckFilePreDispatch(this.deps, effectId);
    if (blockedBeforeTmp) return blockedBeforeTmp;

    const stagedStat = stageTempFile(tmpPath, payload);
    hooks?.afterTmpFsync?.();

    const postHash = String(row.post_hash);
    assertStagedIntegrity(tmpPath, stagedStat, postHash, effectId, "publish");

    const preRenameHash = readTargetHashNoFollow(targetPath);
    if (preRenameHash !== String(row.pre_hash)) {
      const blockedPreRenameConflict = recheckFilePreDispatch(this.deps, effectId, tmpPath, stagedStat);
      if (blockedPreRenameConflict) return blockedPreRenameConflict;
      assertStagedIntegrity(tmpPath, stagedStat, postHash, effectId, "conflict publish");
      const ext = path.extname(targetPath);
      const conflictPath = path.join(parentDir, `.silan-conflict-${path.basename(targetPath, ext)}-${effectId}${ext}`);
      fs.renameSync(tmpPath, conflictPath);
      this.deps.db
        .prepare(`UPDATE effects SET state = 'Reconciled', exposure_json = '{}', outcome_detail = 'ConflictDraft' WHERE effect_id = ? AND state = 'Authorized'`)
        .run(effectId);
      return { state: "Reconciled", conflictPath, outcomeDetail: "ConflictDraft" };
    }

    const blockedBeforeRename = transitionFileToDispatched(this.deps, effectId, tmpPath, stagedStat);
    if (blockedBeforeRename) return blockedBeforeRename;

    assertStagedIntegrity(tmpPath, stagedStat, postHash, effectId, "rename", () => {
      this.deps.db
        .prepare(`UPDATE effects SET state = 'Reconciled', exposure_json = '{}', outcome_detail = 'StagedPayloadDiverged' WHERE effect_id = ? AND state = 'Dispatched'`)
        .run(effectId);
    });
    if (readTargetHashNoFollow(targetPath) !== String(row.pre_hash)) {
      const ext = path.extname(targetPath);
      const conflictPath = path.join(parentDir, `.silan-conflict-${path.basename(targetPath, ext)}-${effectId}${ext}`);
      fs.renameSync(tmpPath, conflictPath);
      this.deps.db
        .prepare(`UPDATE effects SET state = 'Reconciled', exposure_json = '{}', outcome_detail = 'ConflictDraft' WHERE effect_id = ? AND state = 'Dispatched'`)
        .run(effectId);
      return { state: "Reconciled", conflictPath, outcomeDetail: "ConflictDraft" };
    }

    try {
      fs.renameSync(tmpPath, targetPath);
      hooks?.afterRename?.();
      fsyncDirBestEffort(parentDir, this.deps.faultHooks.failDirFsyncWithEio);
    } catch (err) {
      const msg = `IOError:${(err as Error).message}`;
      this.deps.store.withBallastRescue(true, () => {
        this.deps.db.prepare(`UPDATE effects SET state = 'OutcomeUnknown', outcome_detail = ? WHERE effect_id = ?`).run(msg, effectId);
      });
      return { state: "OutcomeUnknown", outcomeDetail: msg };
    }

    // Never record Confirmed(witness=post_hash) if published target bytes do not match post_hash
    if (readRegularFileHashNoFollow(targetPath) !== String(row.post_hash)) {
      this.deps.store.withBallastRescue(true, () => {
        this.deps.db
          .prepare(`UPDATE effects SET state = 'OutcomeUnknown', outcome_detail = 'PostRenameHashMismatch' WHERE effect_id = ?`)
          .run(effectId);
      });
      return { state: "OutcomeUnknown", outcomeDetail: "PostRenameHashMismatch" };
    }

    this.deps.db.exec("BEGIN IMMEDIATE");
    try {
      this.deps.db
        .prepare(`UPDATE effects SET state = 'Confirmed', response_in = 1, exposure_json = '{}', witness_json = ? WHERE effect_id = ?`)
        .run(JSON.stringify({ sha256: row.post_hash }), effectId);
      this.settleSpend(JSON.parse(String(row.reserved_json)));
      this.deps.db.exec("COMMIT");
    } catch (err) {
      this.deps.db.exec("ROLLBACK");
      throw err;
    }
    return { state: "Confirmed" };
  }

  reconcileFileEffects(opts?: { auditCompartment?: string; auditPortId?: string }): Array<{
    effectId: string;
    state: EffectState;
    outcomeDetail: string;
  }> {
    const rows = this.deps.db
      .prepare(`SELECT * FROM effects WHERE sink_id = 'local_fs' AND state IN ('Prepared', 'Authorized', 'Dispatched', 'OutcomeUnknown')`)
      .all() as Array<Record<string, unknown>>;
    const results: Array<{ effectId: string; state: EffectState; outcomeDetail: string }> = [];

    for (const row of rows) {
      const effectId = String(row.effect_id);
      const targetPath = String(row.target_path);
      const tmpPath = String(row.tmp_path);
      const preHash = String(row.pre_hash);
      const postHash = String(row.post_hash);
      const existingTargetHash = readRegularFileHashNoFollow(targetPath);
      const targetHash = readTargetHashNoFollow(targetPath);

      let finalState: EffectState;
      let detail: string;
      if (existingTargetHash !== null && existingTargetHash === postHash) {
        finalState = "Confirmed";
        detail = "Reconciled-ConfirmedFromTargetHash";
        this.deps.db.exec("BEGIN IMMEDIATE");
        try {
          this.deps.db
            .prepare(`UPDATE effects SET state = 'Confirmed', response_in = 1, exposure_json = '{}', outcome_detail = ?, witness_json = ? WHERE effect_id = ?`)
            .run(detail, JSON.stringify({ sha256: postHash }), effectId);
          this.settleSpend(JSON.parse(String(row.reserved_json)));
          this.deps.db.exec("COMMIT");
        } catch (err) {
          this.deps.db.exec("ROLLBACK");
          throw err;
        }
      } else if (targetHash === preHash) {
        const tmpValid = readRegularFileHashNoFollow(tmpPath) === postHash;
        finalState = "Reconciled";
        detail = tmpValid ? "Reconciled-AbortedVerifiedTemp" : "Reconciled-NeverDispatched";
        this.deps.db.prepare(`UPDATE effects SET state = 'Reconciled', exposure_json = '{}', outcome_detail = ? WHERE effect_id = ?`).run(detail, effectId);
      } else {
        finalState = "Reconciled";
        detail = "Conflict/Diverged";
        this.deps.db.prepare(`UPDATE effects SET state = 'Reconciled', exposure_json = '{}', outcome_detail = ? WHERE effect_id = ?`).run(detail, effectId);
        if (opts?.auditCompartment && opts?.auditPortId) {
          this.deps.store.appendRecord({
            id: `conflict-${effectId}`,
            compartment: opts.auditCompartment,
            worldScope: "real",
            modality: "Is",
            provenance: "verified",
            portId: opts.auditPortId,
            plaintext: `Conflict/Diverged for ${effectId}: expected ${preHash}, saw ${targetHash}`,
          });
        }
      }

      cleanupTempFile(tmpPath);
      results.push({ effectId, state: finalState, outcomeDetail: detail });
    }
    return results;
  }

  prepareExternalEffect(spec: ExternalEffectSpec): {
    effectId: string;
    effectiveClass: EffectClass;
    state: EffectState;
    fencingToken: number;
  } {
    const clockSnap = this.deps.store.checkClockOrTrap();
    if (spec.sinkId === "local_fs") {
      throw new Error("InvalidEffectKind: sinkId 'local_fs' is reserved for file effects");
    }
    const port = this.deps.store.getPort(spec.portId);
    const currentEpoch = this.deps.store.getAuthorityEpoch();
    const bootNow = clockSnap.bootNowMs;
    const hasTaint = (spec.taintLabels ?? []).length > 0;
    const reqRight: Right = port.externalEgress || hasTaint ? "Export" : "Commit";

    let effectiveClass = maxEffectClass(spec.declaredClass, port.physicalCeiling);
    if (!port.trusted && (port.externalEgress || effectiveClass === "compensatable" || hasTaint)) effectiveClass = "irreversible";
    if (port.externalEgress && hasTaint) effectiveClass = "irreversible";

    if (!capAllows(spec.cap, { right: reqRight, target: spec.sinkId, purpose: "external_effect", worldScope: "real" }, bootNow, currentEpoch)) {
      throw new Error(`CapDenied: missing ${reqRight} for ${spec.sinkId}`);
    }
    const lease = computePersistedLease(clockSnap, spec.cap.execExpiresBootMs);
    this.checkBudgetOrThrow(spec.cost);
    const fencingToken = this.deps.store.nextFencingToken();
    const initialState: EffectState = effectiveClass === "irreversible" && !spec.authorizedByHuman ? "Prepared" : "Authorized";

    this.deps.db.exec("BEGIN IMMEDIATE");
    try {
      this.deps.db
        .prepare(
          `INSERT INTO effects(
             effect_id, port_id, declared_class, effective_class, state, mutex_tuple, sink_id,
             idempotent, probe_mode, pre_watermark, authorize_epoch, exec_expires_boot_ms,
             exec_boot_epoch, exec_expires_wall_ms, fencing_token, reserved_json, exposure_json
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          spec.effectId,
          spec.portId,
          spec.declaredClass,
          effectiveClass,
          initialState,
          spec.mutexTuple,
          spec.sinkId,
          spec.idempotent ? 1 : 0,
          spec.probeMode,
          spec.preWatermark,
          currentEpoch,
          lease.execExpiresBootMs,
          lease.execBootEpoch,
          lease.execExpiresWallMs,
          fencingToken,
          JSON.stringify(spec.cost),
          JSON.stringify({}),
        );
      if (port.externalEgress || hasTaint) {
        this.deps.db
          .prepare(`INSERT INTO egress_log(effect_id, sink_id, taint_labels, bits_charged, ts_boot_ms) VALUES (?, ?, ?, ?, ?)`)
          .run(spec.effectId, spec.sinkId, JSON.stringify(spec.taintLabels ?? []), spec.cost.disclosure ?? 0, bootNow);
      }
      this.deps.db.exec("COMMIT");
    } catch (err) {
      this.deps.db.exec("ROLLBACK");
      throw err;
    }
    return { effectId: spec.effectId, effectiveClass, state: initialState, fencingToken };
  }

  async dispatchExternalEffect(
    effectId: string,
    transport: (fencingToken: number) => Promise<{ ok: boolean; witness?: Record<string, unknown> }>,
  ): Promise<{ state: EffectState; outcomeDetail?: string }> {
    const start = beginExternalDispatch(this.deps, effectId);
    if ("blocked" in start) return start.blocked;
    const { row } = start;

    try {
      const res = await transport(Number(row.fencing_token));
      if (res.ok) {
        const postRevoked = Number(row.authorize_epoch) !== this.deps.store.getAuthorityEpoch();
        const detail = postRevoked ? "RevokedPostDispatch:CompensationRequired" : "Confirmed";
        this.deps.db.exec("BEGIN IMMEDIATE");
        try {
          this.deps.db
            .prepare(`UPDATE effects SET state = 'Confirmed', response_in = 1, exposure_json = '{}', witness_json = ?, outcome_detail = ? WHERE effect_id = ?`)
            .run(JSON.stringify(res.witness ?? { ok: true }), detail, effectId);
          this.settleSpend(JSON.parse(String(row.reserved_json)));
          this.deps.db.exec("COMMIT");
        } catch (err) {
          this.deps.db.exec("ROLLBACK");
          throw err;
        }
        return { state: "Confirmed", outcomeDetail: detail };
      }
    } catch {
      // Network drop after request_out -> OutcomeUnknown; never auto-retry non-idempotent sinks.
    }

    this.deps.store.withBallastRescue(true, () => {
      this.deps.db.prepare(`UPDATE effects SET state = 'OutcomeUnknown', outcome_detail = 'ResponseLostAfterRequestOut' WHERE effect_id = ?`).run(effectId);
    });
    return { state: "OutcomeUnknown", outcomeDetail: "ResponseLostAfterRequestOut" };
  }

  async reconcileExternalEffect(
    effectId: string,
    probe: () => Promise<
      | { kind: "monotonic_cursor"; foundTxId?: string; witnessSinkId?: string; witnessMoney?: number }
      | { kind: "balance_only"; balance: number }
    >,
  ): Promise<{ state: EffectState; retryCount: number; outcomeDetail: string }> {
    const row = this.deps.db.prepare(`SELECT * FROM effects WHERE effect_id = ?`).get(effectId) as
      | Record<string, unknown>
      | undefined;
    if (!row) throw new Error(`EffectNotFound: ${effectId}`);

    const observed = await probe();
    if (observed.kind === "monotonic_cursor" && observed.foundTxId) {
      const reserved = JSON.parse(String(row.reserved_json)) as Partial<Record<ResourceDim, number>>;
      if (
        (observed.witnessSinkId !== undefined && observed.witnessSinkId !== String(row.sink_id)) ||
        (observed.witnessMoney !== undefined && observed.witnessMoney !== (reserved.money ?? 0))
      ) {
        return { state: "OutcomeUnknown", retryCount: Number(row.retry_count), outcomeDetail: "WitnessMismatch-Rejected" };
      }
      this.deps.db.exec("BEGIN IMMEDIATE");
      try {
        this.deps.db
          .prepare(`UPDATE effects SET state = 'Confirmed', response_in = 1, exposure_json = '{}', witness_json = ?, outcome_detail = 'ConfirmedViaMonotonicCursor' WHERE effect_id = ?`)
          .run(JSON.stringify({ txId: observed.foundTxId }), effectId);
        this.settleSpend(reserved);
        this.deps.db.exec("COMMIT");
      } catch (err) {
        this.deps.db.exec("ROLLBACK");
        throw err;
      }
      return { state: "Confirmed", retryCount: Number(row.retry_count), outcomeDetail: "ConfirmedViaMonotonicCursor" };
    }

    return {
      state: "OutcomeUnknown",
      retryCount: 0,
      outcomeDetail: observed.kind === "balance_only" ? "BalanceOnlyABA-ManualEscalationRequired" : "NotYetObserved-OutcomeUnknown",
    };
  }

  cancelEffect(effectId: string): { released: boolean; state: EffectState } {
    const row = this.deps.db.prepare(`SELECT state, request_out FROM effects WHERE effect_id = ?`).get(effectId) as
      | { state: EffectState; request_out: number }
      | undefined;
    if (!row) throw new Error(`EffectNotFound: ${effectId}`);
    if (row.request_out === 1 || row.state === "Dispatched" || row.state === "OutcomeUnknown") {
      return { released: false, state: row.state };
    }
    if (row.state === "Prepared" || row.state === "Authorized") {
      this.deps.db.prepare(`UPDATE effects SET state = 'Reconciled', exposure_json = '{}', outcome_detail = 'CancelledPreDispatch' WHERE effect_id = ?`).run(effectId);
      return { released: true, state: "Reconciled" };
    }
    return { released: false, state: row.state };
  }

  getEffect(effectId: string): Record<string, unknown> | undefined {
    return this.deps.db.prepare(`SELECT * FROM effects WHERE effect_id = ?`).get(effectId) as Record<string, unknown> | undefined;
  }

  getEgressLog(): Array<Record<string, unknown>> {
    return this.deps.db.prepare(`SELECT * FROM egress_log ORDER BY seq ASC`).all() as Array<Record<string, unknown>>;
  }

  suspendFiber(fiberId: string, generation: number, programHash: string): void {
    this.deps.db
      .prepare(`INSERT OR REPLACE INTO fiber_wakes(fiber_id, generation, state, program_hash, authority_epoch, compartment_epoch) VALUES (?, ?, 'Suspended', ?, ?, ?)`)
      .run(fiberId, generation, programHash, this.deps.store.getAuthorityEpoch(), this.deps.store.getMetaInt("compartment_epoch"));
  }

  claimAndValidateWake(params: {
    fiberId: string;
    generation: number;
    workerId: string;
    currentProgramHash: string;
    explicitMigrationApproved?: boolean;
    cap: CapToken;
    kekId: string;
  }): { ok: boolean; state: string; reason?: string } {
    const res = this.deps.db
      .prepare(`UPDATE fiber_wakes SET state = 'WakeClaimed', claimed_by = ? WHERE fiber_id = ? AND generation = ? AND state = 'Suspended'`)
      .run(params.workerId, params.fiberId, params.generation);
    if (res.changes !== 1) return { ok: false, state: "DuplicateOrNotSuspended", reason: "CAS failed" };

    const row = this.deps.db
      .prepare(`SELECT * FROM fiber_wakes WHERE fiber_id = ? AND generation = ?`)
      .get(params.fiberId, params.generation) as Record<string, unknown>;

    if (String(row.program_hash) !== params.currentProgramHash && !params.explicitMigrationApproved) {
      this.deps.db.prepare(`UPDATE fiber_wakes SET state = 'Blocked' WHERE fiber_id = ? AND generation = ?`).run(params.fiberId, params.generation);
      return { ok: false, state: "Blocked", reason: "ProgramVersionMismatch" };
    }
    const curAuthEpoch = this.deps.store.getAuthorityEpoch();
    if (Number(row.authority_epoch) !== curAuthEpoch || params.cap.issuedEpoch < curAuthEpoch || this.deps.clock.bootNowMs() > params.cap.execExpiresBootMs) {
      this.deps.db.prepare(`UPDATE fiber_wakes SET state = 'NeedsReauthorization' WHERE fiber_id = ? AND generation = ?`).run(params.fiberId, params.generation);
      return { ok: false, state: "NeedsReauthorization", reason: "AuthorityEpochOrLeaseExpired" };
    }
    if (Number(row.compartment_epoch) !== this.deps.store.getMetaInt("compartment_epoch")) {
      this.deps.db.prepare(`UPDATE fiber_wakes SET state = 'Tombstoned' WHERE fiber_id = ? AND generation = ?`).run(params.fiberId, params.generation);
      return { ok: false, state: "Tombstoned", reason: "CompartmentShredEpochChanged" };
    }
    try {
      this.deps.store.getActiveKekBuffer(params.kekId);
    } catch (e) {
      this.deps.db.prepare(`UPDATE fiber_wakes SET state = 'NeedsReauthorization' WHERE fiber_id = ? AND generation = ?`).run(params.fiberId, params.generation);
      return { ok: false, state: "NeedsReauthorization", reason: (e as Error).message };
    }
    this.deps.db.prepare(`UPDATE fiber_wakes SET state = 'Ready' WHERE fiber_id = ? AND generation = ?`).run(params.fiberId, params.generation);
    return { ok: true, state: "Ready" };
  }
}
