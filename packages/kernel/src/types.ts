import crypto from "node:crypto";
import fs from "node:fs";

export type WorldScope = "real" | "hypothetical" | "fictional" | "venting";
export type Modality = "Is" | "Ought" | "Procedural";
export type ProvenanceTier = "stated" | "verified" | "claimed" | "inferred" | "peer";
export type Right =
  | "ReadPlain"
  | "ReadTelemetry"
  | "Propose"
  | "Commit"
  | "Authorize"
  | "Delegate"
  | "Shred"
  | "Hold"
  | "Export"
  | "Revoke";
export type DepKind = "causal" | "support" | "authority";
export type EffectClass = "pure_read" | "reversible" | "compensatable" | "irreversible";
export type EffectState =
  | "Proposed"
  | "Prepared"
  | "Authorized"
  | "Dispatched"
  | "Confirmed"
  | "OutcomeUnknown"
  | "Reconciled";
export type ResourceDim = "money" | "compute" | "attention" | "disk" | "disclosure";
export type HoldShredState =
  | "Active"
  | "HeldRestricted"
  | "ShredPending"
  | "ShredCommitted"
  | "Shredded";

export interface ClockSource {
  wallNowMs(): number;
  bootNowMs(): number;
  monoNowMs(): number;
  bootSessionId?(): string;
}

export interface ClockSnapshot {
  wallNowMs: number;
  bootNowMs: number;
  bootEpoch: number;
}

export function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function readLinuxBoottimeMs(): number | null {
  try {
    const raw = fs.readFileSync("/proc/uptime", "utf8");
    const m = /^\s*(\d+)(?:\.(\d+))?/.exec(raw);
    if (!m) return null;
    const ms = Number(m[1]) * 1_000 + Number((m[2] ?? "").padEnd(3, "0").slice(0, 3));
    return isNonNegativeSafeInt(ms) ? ms : null;
  } catch {
    return null;
  }
}

function readLinuxBootId(): string {
  try {
    return fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
  } catch {
    return "";
  }
}

export class SystemClock implements ClockSource {
  private readonly cachedBootId = readLinuxBootId();

  wallNowMs(): number {
    return Date.now();
  }
  bootNowMs(): number {
    return readLinuxBoottimeMs() ?? Number(process.hrtime.bigint() / 1_000_000n);
  }
  monoNowMs(): number {
    return Number(process.hrtime.bigint() / 1_000_000n);
  }
  bootSessionId(): string {
    return this.cachedBootId;
  }
}

export interface ActionDescriptor {
  right: Right;
  target: string;
  purpose: string;
  worldScope: WorldScope;
}

export interface CapToken {
  id: string;
  issuer: string;
  subject: string;
  compartment: string;
  allowedActions: ActionDescriptor[];
  issuedEpoch: number;
  execExpiresBootMs: number;
  kekExpiresBootMs: number;
  worldScope: WorldScope;
  maxDisclosureBits: number;
  parentId?: string;
}

export interface PortSpec {
  id: string;
  kind: "deterministic" | "stochastic" | "human";
  trusted: boolean;
  externalEgress: boolean;
  physicalCeiling: EffectClass;
  allowedProvenance: ProvenanceTier[];
}

export interface StorageFaultHooks {
  failWriteWithEnospc?: () => boolean;
  failDirFsyncWithEio?: () => boolean;
  onBallastReleased?: (bytesFreed: number) => void;
}

export interface KernelConfig {
  dir: string;
  dbName?: string;
  clock?: ClockSource;
  ballastBytes?: number;
  prestateBudgetBytes?: number;
  skewToleranceMs?: number;
  resourceLimits?: Partial<Record<ResourceDim, number>>;
  faultHooks?: StorageFaultHooks;
  fsUuidResolver?: (dirPath: string) => string;
}

export interface RecordInput {
  id: string;
  compartment: string;
  worldScope: WorldScope;
  modality: Modality;
  provenance: ProvenanceTier;
  portId: string;
  plaintext: string;
  sensitive?: boolean;
  indexInFts?: boolean;
  extraKekWrappers?: string[];
  reuseDekFromRecordId?: string;
  deps?: Array<{ targetId: string; kind: DepKind; andGroup?: number }>;
  authorizingEpoch?: number;
  taintSources?: string[];
}

export interface FileEffectSpec {
  effectId: string;
  portId: string;
  declaredClass: EffectClass;
  targetPath: string;
  newContent: Buffer;
  mutexTuple: string;
  cap: CapToken;
  authorizedByHuman?: boolean;
  cost?: Partial<Record<ResourceDim, number>>;
}

export interface ExternalEffectSpec {
  effectId: string;
  portId: string;
  declaredClass: EffectClass;
  mutexTuple: string;
  sinkId: string;
  idempotent: boolean;
  probeMode: "monotonic_cursor" | "balance_only";
  preWatermark: string;
  payload: Record<string, unknown>;
  cap: CapToken;
  cost: Partial<Record<ResourceDim, number>>;
  taintLabels?: string[];
  authorizedByHuman?: boolean;
}

export interface ResourceSnapshot {
  limits: Record<ResourceDim, number>;
  spent: Record<ResourceDim, number>;
  liveReserved: Record<ResourceDim, number>;
  unsettledExposure: Record<ResourceDim, number>;
}

const EFFECT_RANK: Record<EffectClass, number> = {
  pure_read: 0,
  reversible: 1,
  compensatable: 2,
  irreversible: 3,
};

export function maxEffectClass(a: EffectClass, b: EffectClass): EffectClass {
  return EFFECT_RANK[a] >= EFFECT_RANK[b] ? a : b;
}

export function sha256Hex(data: Buffer | string): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

export function aesGcmEncrypt(key: Buffer, plaintext: Buffer): { iv: Buffer; tag: Buffer; ct: Buffer } {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { iv, tag: cipher.getAuthTag(), ct };
}

export function aesGcmDecrypt(key: Buffer, iv: Buffer, tag: Buffer, ct: Buffer): Buffer {
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]);
}

export function fsyncDirBestEffort(dirPath: string, hook?: () => boolean): void {
  if (hook && hook()) {
    const err = new Error("EIO: injected parent directory fsync failure") as NodeJS.ErrnoException;
    err.code = "EIO";
    throw err;
  }
  const fd = fs.openSync(dirPath, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

export function actionMatches(allowed: ActionDescriptor, req: ActionDescriptor): boolean {
  const targetOk = allowed.target === "*" || allowed.target === req.target;
  const purposeOk = allowed.purpose === "*" || allowed.purpose === req.purpose;
  return allowed.right === req.right && targetOk && purposeOk && allowed.worldScope === req.worldScope;
}

export function capAllows(cap: CapToken, req: ActionDescriptor, bootNowMs: number, currentEpoch: number): boolean {
  if (!isNonNegativeSafeInt(bootNowMs) || !isNonNegativeSafeInt(cap.execExpiresBootMs)) return false;
  if (bootNowMs > cap.execExpiresBootMs) return false;
  if (cap.issuedEpoch < currentEpoch) return false;
  return cap.allowedActions.some((a) => actionMatches(a, req));
}

export function attenuateCap(parent: CapToken, child: Omit<CapToken, "parentId">): CapToken {
  // Intersect complete ActionDescriptors atomically so distinct rights/targets cannot recombine.
  const intersected: ActionDescriptor[] = [];
  for (const candidate of child.allowedActions) {
    if (parent.allowedActions.some((pa) => actionMatches(pa, candidate))) {
      intersected.push({ ...candidate });
    }
  }
  return {
    ...child,
    parentId: parent.id,
    compartment: parent.compartment,
    worldScope: parent.worldScope,
    issuedEpoch: Math.min(parent.issuedEpoch, child.issuedEpoch),
    execExpiresBootMs: Math.min(parent.execExpiresBootMs, child.execExpiresBootMs),
    kekExpiresBootMs: Math.min(parent.kekExpiresBootMs, child.kekExpiresBootMs),
    maxDisclosureBits: Math.min(parent.maxDisclosureBits, child.maxDisclosureBits),
    allowedActions: intersected,
  };
}
