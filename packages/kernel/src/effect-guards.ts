import fs from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import type { EvidenceStore } from "./store.ts";
import type { ClockSnapshot, ClockSource, EffectState, ResourceDim } from "./types.ts";
import { isNonNegativeSafeInt, sha256Hex } from "./types.ts";

export interface EffectGuardContext {
  db: DatabaseSync;
  clock: ClockSource;
  store: EvidenceStore;
}

export interface PersistedLease {
  execExpiresBootMs: number;
  execBootEpoch: number;
  execExpiresWallMs: number;
}

export interface StagedFileIdentity {
  dev: number;
  ino: number;
  size: number;
}

function copyToDedicatedBuffer(src: Buffer): Buffer {
  const ab = new ArrayBuffer(src.byteLength);
  const dst = Buffer.from(ab);
  src.copy(dst);
  return dst;
}

export function computePersistedLease(clockSnap: ClockSnapshot, execExpiresBootMs: number): PersistedLease {
  if (!isNonNegativeSafeInt(execExpiresBootMs)) {
    throw new Error("CapDenied: execExpiresBootMs must be a non-negative safe integer");
  }
  if (!isNonNegativeSafeInt(clockSnap.bootNowMs) || !isNonNegativeSafeInt(clockSnap.wallNowMs)) {
    throw new Error("InvalidClockReading: clock returned non-safe timestamp");
  }
  const remainingMs = execExpiresBootMs - clockSnap.bootNowMs;
  if (remainingMs < 0) {
    throw new Error("CapDenied: capability execution lease already expired");
  }
  const execExpiresWallMs = clockSnap.wallNowMs + remainingMs;
  if (!isNonNegativeSafeInt(execExpiresWallMs)) {
    throw new Error("CapDenied: execExpiresBootMs overflows safe wall deadline");
  }
  return {
    execExpiresBootMs,
    execBootEpoch: clockSnap.bootEpoch,
    execExpiresWallMs,
  };
}

export function isLeaseExpired(
  ctx: EffectGuardContext,
  row: Record<string, unknown>,
  clockSnap: ClockSnapshot,
): boolean {
  const expBoot = row.exec_expires_boot_ms;
  const rowBootEpoch = row.exec_boot_epoch;
  const expWall = row.exec_expires_wall_ms;
  const persistedBootEpoch = ctx.store.getBootEpoch();
  const maxBootMs = ctx.store.getMetaInt("max_observed_boot_ms");
  const maxWallMs = ctx.store.getMetaInt("max_observed_wall_ts");
  if (
    !isNonNegativeSafeInt(clockSnap.bootNowMs) ||
    !isNonNegativeSafeInt(clockSnap.wallNowMs) ||
    !isNonNegativeSafeInt(clockSnap.bootEpoch) ||
    !isNonNegativeSafeInt(persistedBootEpoch) ||
    !isNonNegativeSafeInt(maxBootMs) ||
    !isNonNegativeSafeInt(maxWallMs) ||
    !isNonNegativeSafeInt(expBoot) ||
    !isNonNegativeSafeInt(rowBootEpoch) ||
    !isNonNegativeSafeInt(expWall)
  ) {
    return true;
  }
  const effectiveBootMs = Math.max(clockSnap.bootNowMs, maxBootMs);
  const effectiveWallMs = Math.max(clockSnap.wallNowMs, maxWallMs);
  return (
    effectiveBootMs > expBoot ||
    rowBootEpoch !== clockSnap.bootEpoch ||
    rowBootEpoch !== persistedBootEpoch ||
    effectiveWallMs > expWall
  );
}

export function writeAllSync(fd: number, data: Buffer): void {
  let offset = 0;
  while (offset < data.byteLength) {
    const n = fs.writeSync(fd, data, offset, data.byteLength - offset);
    if (n <= 0) throw new Error("ShortWrite: fs.writeSync made no progress");
    offset += n;
  }
}

export function readRegularFileHashNoFollow(filePath: string): string | null {
  let fd: number;
  try {
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  } catch {
    return null;
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return null;
    return sha256Hex(fs.readFileSync(fd));
  } finally {
    fs.closeSync(fd);
  }
}

export function readTargetHashNoFollow(filePath: string): string | null {
  let fd: number;
  try {
    fd = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return sha256Hex(Buffer.alloc(0));
    return null;
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return null;
    return sha256Hex(fs.readFileSync(fd));
  } finally {
    fs.closeSync(fd);
  }
}

export function stageTempFile(tmpPath: string, payload: Buffer): StagedFileIdentity {
  const flags = fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW ?? 0);
  const fd = fs.openSync(tmpPath, flags, 0o600);
  try {
    writeAllSync(fd, payload);
    fs.fsyncSync(fd);
    const st = fs.fstatSync(fd);
    return { dev: st.dev, ino: st.ino, size: st.size };
  } finally {
    fs.closeSync(fd);
  }
}

export function verifyStagedTempFile(
  tmpPath: string,
  expectedStat: StagedFileIdentity,
  expectedPostHash: string,
): boolean {
  let fd: number;
  try {
    fd = fs.openSync(tmpPath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  } catch {
    return false;
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.dev !== expectedStat.dev || st.ino !== expectedStat.ino || st.size !== expectedStat.size) {
      return false;
    }
    const data = fs.readFileSync(fd);
    return sha256Hex(data) === expectedPostHash;
  } finally {
    fs.closeSync(fd);
  }
}

export function cleanupTempFile(tmpPath: string, expectedStat?: StagedFileIdentity): void {
  let lst: fs.Stats;
  try {
    lst = fs.lstatSync(tmpPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    throw err;
  }
  if (!lst.isFile()) return;
  if (expectedStat && (lst.dev !== expectedStat.dev || lst.ino !== expectedStat.ino)) return;
  const fd = fs.openSync(tmpPath, fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const fst = fs.fstatSync(fd);
    if (!fst.isFile() || fst.dev !== lst.dev || fst.ino !== lst.ino) return;
    if (expectedStat && (fst.dev !== expectedStat.dev || fst.ino !== expectedStat.ino)) return;
    if (fst.nlink === 1) fs.ftruncateSync(fd, 0);
  } finally {
    fs.closeSync(fd);
  }
  fs.unlinkSync(tmpPath);
}

function bestEffortCleanup(tmpPath: string, expectedStat?: StagedFileIdentity): void {
  try {
    cleanupTempFile(tmpPath, expectedStat);
  } catch {
    // Preserve primary transaction/validation error
  }
}

export function assertStagedIntegrity(
  tmpPath: string,
  stagedStat: StagedFileIdentity,
  expectedPostHash: string,
  effectId: string,
  stageLabel: string,
  onDiverged?: () => void,
): void {
  if (!verifyStagedTempFile(tmpPath, stagedStat, expectedPostHash)) {
    onDiverged?.();
    bestEffortCleanup(tmpPath, stagedStat);
    throw new Error(`PayloadHashMismatch: ${effectId} staged temp file diverged before ${stageLabel}`);
  }
}

export function authorizePreparedEffect(ctx: EffectGuardContext, effectId: string, humanPortId: string): void {
  const clockSnap = ctx.store.checkClockOrTrap();
  if (ctx.store.getPort(humanPortId).kind !== "human") {
    throw new Error("AuthorizeDenied: only HumanPort can authorize irreversible effects");
  }
  let rejectError: Error | null = null;
  ctx.db.exec("BEGIN IMMEDIATE");
  try {
    const row = ctx.db
      .prepare(
        `SELECT state, authorize_epoch, exec_expires_boot_ms, exec_boot_epoch, exec_expires_wall_ms FROM effects WHERE effect_id = ?`,
      )
      .get(effectId) as Record<string, unknown> | undefined;
    if (!row) throw new Error(`EffectNotFound: ${effectId}`);
    if (row.state !== "Prepared") {
      throw new Error(`InvalidEffectTransition: cannot authorize effect ${effectId} from state ${String(row.state)}`);
    }
    if (Number(row.authorize_epoch) !== ctx.store.getAuthorityEpoch()) {
      ctx.db
        .prepare(
          `UPDATE effects SET state = 'Reconciled', exposure_json = '{}', outcome_detail = 'RevokedPreDispatch' WHERE effect_id = ? AND state = 'Prepared'`,
        )
        .run(effectId);
      rejectError = new Error("RevokedPreDispatch: authority epoch advanced before authorization");
    } else if (isLeaseExpired(ctx, row, clockSnap)) {
      ctx.db
        .prepare(
          `UPDATE effects SET state = 'Reconciled', exposure_json = '{}', outcome_detail = 'LeaseExpiredPreDispatch' WHERE effect_id = ? AND state = 'Prepared'`,
        )
        .run(effectId);
      rejectError = new Error("LeaseExpiredPreDispatch: execution lease expired before authorization");
    } else {
      const res = ctx.db
        .prepare(`UPDATE effects SET state = 'Authorized' WHERE effect_id = ? AND state = 'Prepared'`)
        .run(effectId);
      if (res.changes !== 1) {
        throw new Error(`InvalidEffectTransition: effect ${effectId} is no longer in Prepared state`);
      }
    }
    ctx.db.exec("COMMIT");
  } catch (err) {
    ctx.db.exec("ROLLBACK");
    throw err;
  }
  if (rejectError) throw rejectError;
}

export function enforcePreDispatchGuards(
  ctx: EffectGuardContext,
  effectId: string,
  row: Record<string, unknown>,
  clockSnap: ClockSnapshot,
): { state: EffectState; outcomeDetail: string } | null {
  if (row.state !== "Authorized") {
    throw new Error(`EffectNotAuthorized: ${effectId} state=${String(row.state)}`);
  }
  let blockDetail: string | null = null;
  if (Number(row.authorize_epoch) !== ctx.store.getAuthorityEpoch()) {
    blockDetail = "RevokedPreDispatch";
  } else if (isLeaseExpired(ctx, row, clockSnap)) {
    blockDetail = "LeaseExpiredPreDispatch";
  }
  if (blockDetail) {
    const res = ctx.db
      .prepare(
        `UPDATE effects SET state = 'Reconciled', exposure_json = '{}', outcome_detail = ? WHERE effect_id = ? AND state = 'Authorized'`,
      )
      .run(blockDetail, effectId);
    if (res.changes !== 1) {
      throw new Error(`EffectNotAuthorized: ${effectId} lost Authorized state concurrently`);
    }
    return { state: "Reconciled", outcomeDetail: blockDetail };
  }
  return null;
}

export function beginFileDispatch(
  ctx: EffectGuardContext,
  effectId: string,
  newContent: Buffer,
): { blocked: { state: EffectState; outcomeDetail: string } } | { row: Record<string, unknown>; payload: Buffer } {
  const payload = copyToDedicatedBuffer(newContent);
  const clockSnap = ctx.store.checkClockOrTrap();
  ctx.db.exec("BEGIN IMMEDIATE");
  try {
    const found = ctx.db.prepare(`SELECT * FROM effects WHERE effect_id = ?`).get(effectId) as
      | Record<string, unknown>
      | undefined;
    if (!found) throw new Error(`EffectNotFound: ${effectId}`);
    if (found.sink_id !== "local_fs" || typeof found.target_path !== "string") {
      throw new Error(`InvalidEffectKind: ${effectId} is not a file effect`);
    }
    if (found.state !== "Authorized") {
      throw new Error(`EffectNotAuthorized: ${effectId} state=${String(found.state)}`);
    }
    if (typeof found.post_hash !== "string" || sha256Hex(payload) !== found.post_hash) {
      throw new Error(`PayloadHashMismatch: ${effectId} payload digest does not match prepared post_hash`);
    }
    const blocked = enforcePreDispatchGuards(ctx, effectId, found, clockSnap);
    ctx.db.exec("COMMIT");
    return blocked ? { blocked } : { row: found, payload };
  } catch (err) {
    ctx.db.exec("ROLLBACK");
    throw err;
  }
}

export function recheckFilePreDispatch(
  ctx: EffectGuardContext,
  effectId: string,
  tmpPath?: string,
  stagedStat?: StagedFileIdentity,
): { state: EffectState; outcomeDetail: string } | null {
  let clockSnap: ClockSnapshot;
  try {
    clockSnap = ctx.store.checkClockOrTrap();
  } catch (err) {
    if (tmpPath) bestEffortCleanup(tmpPath, stagedStat);
    throw err;
  }
  let blocked: { state: EffectState; outcomeDetail: string } | null = null;
  let caughtErr: unknown;
  let hasErr = false;
  ctx.db.exec("BEGIN IMMEDIATE");
  try {
    const found = ctx.db.prepare(`SELECT * FROM effects WHERE effect_id = ?`).get(effectId) as
      | Record<string, unknown>
      | undefined;
    if (!found) throw new Error(`EffectNotFound: ${effectId}`);
    blocked = enforcePreDispatchGuards(ctx, effectId, found, clockSnap);
    ctx.db.exec("COMMIT");
  } catch (err) {
    ctx.db.exec("ROLLBACK");
    caughtErr = err;
    hasErr = true;
  }
  if (hasErr) {
    if (tmpPath) bestEffortCleanup(tmpPath, stagedStat);
    throw caughtErr;
  }
  if (blocked) {
    if (tmpPath) cleanupTempFile(tmpPath, stagedStat);
    return blocked;
  }
  return null;
}

export function transitionFileToDispatched(
  ctx: EffectGuardContext,
  effectId: string,
  tmpPath: string,
  stagedStat: StagedFileIdentity,
): { state: EffectState; outcomeDetail: string } | null {
  let clockSnap: ClockSnapshot;
  try {
    clockSnap = ctx.store.checkClockOrTrap();
  } catch (err) {
    bestEffortCleanup(tmpPath, stagedStat);
    throw err;
  }
  let blocked: { state: EffectState; outcomeDetail: string } | null = null;
  let caughtErr: unknown;
  let hasErr = false;
  ctx.db.exec("BEGIN IMMEDIATE");
  try {
    const found = ctx.db.prepare(`SELECT * FROM effects WHERE effect_id = ?`).get(effectId) as
      | Record<string, unknown>
      | undefined;
    if (!found) throw new Error(`EffectNotFound: ${effectId}`);
    blocked = enforcePreDispatchGuards(ctx, effectId, found, clockSnap);
    if (!blocked) {
      const dispRes = ctx.db
        .prepare(
          `UPDATE effects SET state = 'Dispatched', request_out = 1, exposure_json = reserved_json WHERE effect_id = ? AND state = 'Authorized'`,
        )
        .run(effectId);
      if (dispRes.changes !== 1) throw new Error(`EffectNotAuthorized: ${effectId} lost Authorized state before dispatch`);
    }
    ctx.db.exec("COMMIT");
  } catch (err) {
    ctx.db.exec("ROLLBACK");
    caughtErr = err;
    hasErr = true;
  }
  if (hasErr) {
    bestEffortCleanup(tmpPath, stagedStat);
    throw caughtErr;
  }
  if (blocked) {
    cleanupTempFile(tmpPath, stagedStat);
    return blocked;
  }
  return null;
}

export function beginExternalDispatch(
  ctx: EffectGuardContext,
  effectId: string,
): { blocked: { state: EffectState; outcomeDetail: string } } | { row: Record<string, unknown> } {
  const clockSnap = ctx.store.checkClockOrTrap();
  ctx.db.exec("BEGIN IMMEDIATE");
  try {
    const found = ctx.db.prepare(`SELECT * FROM effects WHERE effect_id = ?`).get(effectId) as
      | Record<string, unknown>
      | undefined;
    if (!found) throw new Error(`EffectNotFound: ${effectId}`);
    if (found.sink_id === "local_fs" || found.target_path !== null) {
      throw new Error(`InvalidEffectKind: ${effectId} is not an external effect`);
    }
    const blocked = enforcePreDispatchGuards(ctx, effectId, found, clockSnap);
    if (!blocked) {
      const dispRes = ctx.db
        .prepare(
          `UPDATE effects SET state = 'Dispatched', request_out = 1, exposure_json = reserved_json WHERE effect_id = ? AND state = 'Authorized'`,
        )
        .run(effectId);
      if (dispRes.changes !== 1) throw new Error(`EffectNotAuthorized: ${effectId} lost Authorized state before dispatch`);
    }
    ctx.db.exec("COMMIT");
    return blocked ? { blocked } : { row: found };
  } catch (err) {
    ctx.db.exec("ROLLBACK");
    throw err;
  }
}

export function assertExternalReconcilableRow(ctx: EffectGuardContext, effectId: string): Record<string, unknown> {
  const row = ctx.db.prepare(`SELECT * FROM effects WHERE effect_id = ?`).get(effectId) as
    | Record<string, unknown>
    | undefined;
  if (!row) throw new Error(`EffectNotFound: ${effectId}`);
  if (row.sink_id === "local_fs" || row.target_path !== null) {
    throw new Error(`InvalidEffectKind: ${effectId} is not an external effect`);
  }
  if ((row.state !== "Dispatched" && row.state !== "OutcomeUnknown") || Number(row.request_out) !== 1) {
    throw new Error(
      `InvalidEffectTransition: cannot reconcile external effect ${effectId} from state ${String(row.state)}`,
    );
  }
  return row;
}

export function confirmExternalReconcile(
  ctx: EffectGuardContext,
  effectId: string,
  foundTxId: string,
  settleSpend: (cost: Partial<Record<ResourceDim, number>>) => void,
  onRollback: () => void,
): { state: EffectState; retryCount: number; outcomeDetail: string } {
  ctx.db.exec("BEGIN IMMEDIATE");
  try {
    const cur = assertExternalReconcilableRow(ctx, effectId);
    const postRevoked = Number(cur.authorize_epoch) !== ctx.store.getAuthorityEpoch();
    const detail = postRevoked ? "RevokedPostDispatch:CompensationRequired" : "ConfirmedViaMonotonicCursor";
    const res = ctx.db
      .prepare(
        `UPDATE effects SET state = 'Confirmed', response_in = 1, exposure_json = '{}', witness_json = ?, outcome_detail = ? WHERE effect_id = ? AND sink_id != 'local_fs' AND target_path IS NULL AND state IN ('Dispatched', 'OutcomeUnknown') AND request_out = 1`,
      )
      .run(JSON.stringify({ txId: foundTxId }), detail, effectId);
    if (res.changes !== 1) {
      throw new Error(`InvalidEffectTransition: external effect ${effectId} lost reconcilable state concurrently`);
    }
    const reserved = JSON.parse(String(cur.reserved_json)) as Partial<Record<ResourceDim, number>>;
    settleSpend(reserved);
    ctx.db.exec("COMMIT");
    return { state: "Confirmed", retryCount: Number(cur.retry_count), outcomeDetail: detail };
  } catch (err) {
    ctx.db.exec("ROLLBACK");
    onRollback();
    throw err;
  }
}

export function settleExternalDispatchConfirmed(
  ctx: EffectGuardContext,
  effectId: string,
  witness: Record<string, unknown>,
  authorizeEpoch: number,
  reserved: Partial<Record<ResourceDim, number>>,
  settleSpend: (cost: Partial<Record<ResourceDim, number>>) => void,
  onRollback: () => void,
): { state: EffectState; outcomeDetail: string } {
  ctx.db.exec("BEGIN IMMEDIATE");
  try {
    const postRevoked = authorizeEpoch !== ctx.store.getAuthorityEpoch();
    const detail = postRevoked ? "RevokedPostDispatch:CompensationRequired" : "Confirmed";
    const res = ctx.db
      .prepare(
        `UPDATE effects SET state = 'Confirmed', response_in = 1, exposure_json = '{}', witness_json = ?, outcome_detail = ? WHERE effect_id = ? AND sink_id != 'local_fs' AND target_path IS NULL AND state IN ('Dispatched', 'OutcomeUnknown') AND request_out = 1`,
      )
      .run(JSON.stringify(witness), detail, effectId);
    if (res.changes === 1) {
      settleSpend(reserved);
      ctx.db.exec("COMMIT");
      return { state: "Confirmed", outcomeDetail: detail };
    }
    const cur = ctx.db.prepare(`SELECT state, outcome_detail FROM effects WHERE effect_id = ?`).get(effectId) as
      | { state: EffectState; outcome_detail: string | null }
      | undefined;
    if (cur?.state !== "Confirmed") {
      throw new Error(`InvalidEffectTransition: external effect ${effectId} in unexpected state ${String(cur?.state)}`);
    }
    let finalDetail = cur.outcome_detail ?? detail;
    if (detail === "RevokedPostDispatch:CompensationRequired" && finalDetail !== detail) {
      ctx.db
        .prepare(`UPDATE effects SET outcome_detail = ? WHERE effect_id = ? AND state = 'Confirmed'`)
        .run(detail, effectId);
      finalDetail = detail;
    }
    ctx.db.exec("COMMIT");
    return { state: "Confirmed", outcomeDetail: finalDetail };
  } catch (err) {
    ctx.db.exec("ROLLBACK");
    onRollback();
    throw err;
  }
}

export function markExternalDispatchUnknown(
  ctx: EffectGuardContext,
  effectId: string,
): { state: EffectState; outcomeDetail: string } {
  let result: { state: EffectState; outcomeDetail: string } = {
    state: "OutcomeUnknown",
    outcomeDetail: "ResponseLostAfterRequestOut",
  };
  ctx.store.withBallastRescue(true, () => {
    const res = ctx.db
      .prepare(
        `UPDATE effects SET state = 'OutcomeUnknown', outcome_detail = 'ResponseLostAfterRequestOut' WHERE effect_id = ? AND sink_id != 'local_fs' AND target_path IS NULL AND state = 'Dispatched' AND request_out = 1`,
      )
      .run(effectId);
    if (res.changes !== 1) {
      const cur = ctx.db.prepare(`SELECT state, outcome_detail FROM effects WHERE effect_id = ?`).get(effectId) as
        | { state: EffectState; outcome_detail: string | null }
        | undefined;
      if (cur?.state === "Confirmed") {
        result = { state: "Confirmed", outcomeDetail: cur.outcome_detail ?? "Confirmed" };
      }
    }
  });
  return result;
}
