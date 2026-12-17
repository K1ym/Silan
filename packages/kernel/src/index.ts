import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { EffectGate } from "./effects.ts";
import { initKernelSchema } from "./schema.ts";
import { EvidenceStore } from "./store.ts";
import { HotBypassIndex, TelemetryCoalescer } from "./telemetry.ts";
import type {
  CapToken,
  ClockSource,
  ExternalEffectSpec,
  FileEffectSpec,
  KernelConfig,
  PortSpec,
  RecordInput,
  ResourceDim,
} from "./types.ts";
import { SystemClock } from "./types.ts";

export * from "./schema.ts";
export * from "./telemetry.ts";
export * from "./types.ts";

/**
 * Ring-0 Closed Microkernel facade composing V, A, R, E, P.
 */
export class Microkernel {
  readonly dir: string;
  readonly dbPath: string;
  readonly ballastPath: string;
  readonly clock: ClockSource;
  readonly hotBypass = new HotBypassIndex();
  readonly telemetry = new TelemetryCoalescer(256);

  private readonly db: DatabaseSync;
  private readonly store: EvidenceStore;
  private readonly gate: EffectGate;

  constructor(cfg: KernelConfig) {
    this.dir = cfg.dir;
    fs.mkdirSync(this.dir, { recursive: true });
    this.dbPath = path.join(this.dir, cfg.dbName ?? "kernel.sqlite");
    this.ballastPath = path.join(this.dir, "ballast.bin");
    this.clock = cfg.clock ?? new SystemClock();

    const ballastBytes = cfg.ballastBytes ?? 256 * 1024;
    if (!fs.existsSync(this.ballastPath) && ballastBytes > 0) {
      fs.writeFileSync(this.ballastPath, Buffer.alloc(ballastBytes, 0xaa));
    }

    const limits: Record<ResourceDim, number> = {
      money: cfg.resourceLimits?.money ?? 100,
      compute: cfg.resourceLimits?.compute ?? 10_000,
      attention: cfg.resourceLimits?.attention ?? 100,
      disk: cfg.resourceLimits?.disk ?? 50 * 1024 * 1024,
      disclosure: cfg.resourceLimits?.disclosure ?? 4,
    };
    const faultHooks = cfg.faultHooks ?? {};

    this.db = new DatabaseSync(this.dbPath);
    initKernelSchema(this.db, this.clock.wallNowMs());

    this.store = new EvidenceStore({
      db: this.db,
      clock: this.clock,
      hotBypass: this.hotBypass,
      ballastPath: this.ballastPath,
      skewToleranceMs: cfg.skewToleranceMs ?? 5_000,
      faultHooks,
      limits,
    });
    this.gate = new EffectGate({
      db: this.db,
      clock: this.clock,
      store: this.store,
      prestateBudgetBytes: cfg.prestateBudgetBytes ?? 1024 * 1024,
      limits,
      faultHooks,
      fsUuidResolver: cfg.fsUuidResolver ?? ((p) => `dev:${fs.statSync(p).dev}`),
    });
  }

  close(): void {
    this.store.zeroAllKeks();
    this.db.close();
  }

  // --- V & A delegations ---
  getMetaInt(key: string) {
    return this.store.getMetaInt(key);
  }
  isClockTrapped() {
    return this.store.isClockTrapped();
  }
  checkClockOrTrap() {
    return this.store.checkClockOrTrap();
  }
  registerPort(spec: PortSpec) {
    return this.store.registerPort(spec);
  }
  getPort(id: string) {
    return this.store.getPort(id);
  }
  registerKek(kekId: string, rawKey: Uint8Array, ttlMs: number) {
    return this.store.registerKek(kekId, rawKey, ttlMs);
  }
  getActiveKekBuffer(kekId: string) {
    return this.store.getActiveKekBuffer(kekId);
  }
  zeroAllKeks() {
    return this.store.zeroAllKeks();
  }
  getAuthorityEpoch() {
    return this.store.getAuthorityEpoch();
  }
  bumpAuthorityEpoch(signedByHumanPort: boolean) {
    return this.store.bumpAuthorityEpoch(signedByHumanPort);
  }
  nextFencingToken() {
    return this.store.nextFencingToken();
  }
  wasBallastReleased() {
    return this.store.wasBallastReleased();
  }
  appendRecord(input: RecordInput) {
    return this.store.appendRecord(input);
  }
  readPlaintext(recordId: string, kekId: string, opts?: { isPreservationAccess?: boolean }) {
    return this.store.readPlaintext(recordId, kekId, opts);
  }
  placeHold(holdId: string, recordId: string, holder: string) {
    return this.store.placeHold(holdId, recordId, holder);
  }
  releaseHold(holdId: string) {
    return this.store.releaseHold(holdId);
  }
  shredRecord(recordId: string, opts?: { skipVacuum?: boolean }) {
    return this.store.shredRecord(recordId, opts);
  }
  syncFromPeer(peerRecord: { id: string; compartment: string; plaintext: string; portId: string }) {
    return this.store.syncFromPeer(peerRecord);
  }
  applyRemoteTombstone(recordId: string, remoteEpoch: number) {
    return this.store.applyRemoteTombstone(recordId, remoteEpoch);
  }
  validateChain() {
    return this.store.validateChain();
  }
  evaluateTernaryClosure(candidateId: string, forbiddenIds: Set<string>, authorizedIds: Set<string>) {
    return this.store.evaluateTernaryClosure(candidateId, forbiddenIds, authorizedIds);
  }
  ftsSearch(query: string) {
    return this.store.ftsSearch(query);
  }
  getHoldShredState(recordId: string) {
    return this.store.getHoldShredState(recordId);
  }

  // --- R & E delegations ---
  getResourceSnapshot() {
    return this.gate.getResourceSnapshot();
  }
  chargeSourceDisclosure(secretId: string, bits: number, maxBudget: number) {
    return this.gate.chargeSourceDisclosure(secretId, bits, maxBudget);
  }
  getSourceDisclosure(secretId: string) {
    return this.gate.getSourceDisclosure(secretId);
  }
  prepareFileEffect(spec: FileEffectSpec) {
    return this.gate.prepareFileEffect(spec);
  }
  authorizeEffect(effectId: string, humanPortId: string) {
    return this.gate.authorizeEffect(effectId, humanPortId);
  }
  dispatchFileEffect(effectId: string, newContent: Buffer, hooks?: { afterTmpFsync?: () => void; afterRename?: () => void }) {
    return this.gate.dispatchFileEffect(effectId, newContent, hooks);
  }
  reconcileFileEffects(opts?: { auditCompartment?: string; auditPortId?: string }) {
    return this.gate.reconcileFileEffects(opts);
  }
  prepareExternalEffect(spec: ExternalEffectSpec) {
    return this.gate.prepareExternalEffect(spec);
  }
  dispatchExternalEffect(effectId: string, transport: (fencingToken: number) => Promise<{ ok: boolean; witness?: Record<string, unknown> }>) {
    return this.gate.dispatchExternalEffect(effectId, transport);
  }
  reconcileExternalEffect(
    effectId: string,
    probe: () => Promise<
      | { kind: "monotonic_cursor"; foundTxId?: string; witnessSinkId?: string; witnessMoney?: number }
      | { kind: "balance_only"; balance: number }
    >,
  ) {
    return this.gate.reconcileExternalEffect(effectId, probe);
  }
  cancelEffect(effectId: string) {
    return this.gate.cancelEffect(effectId);
  }
  getEffect(effectId: string) {
    return this.gate.getEffect(effectId);
  }
  getEgressLog() {
    return this.gate.getEgressLog();
  }
  suspendFiber(fiberId: string, generation: number, programHash: string) {
    return this.gate.suspendFiber(fiberId, generation, programHash);
  }
  claimAndValidateWake(params: {
    fiberId: string;
    generation: number;
    workerId: string;
    currentProgramHash: string;
    explicitMigrationApproved?: boolean;
    cap: CapToken;
    kekId: string;
  }) {
    return this.gate.claimAndValidateWake(params);
  }
}
