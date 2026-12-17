import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Microkernel } from "../../kernel/src/index.ts";
import {
  atomicWriteSecretFile,
  ensureSecureDir,
  readSecretFileChecked,
  withSecretFileLock,
  zeroBuffer,
} from "./fs-atomic.ts";

const KEK_ENVELOPE_VERSION = 1;
const DEFAULT_KEK_TTL_MS = 24 * 60 * 60 * 1000;
const CONTROL_CHAR_RX = /[\u0000-\u001f\u007f]/;
const KCV_PLAINTEXT = "silan-kcv-v1";
const FORBIDDEN_PROTO_KEYS = new Set(["__proto__", "constructor", "prototype", "toString", "valueOf", "hasOwnProperty"]);

type KekMasterMode = "local_file" | "passphrase" | "external_master_key";

interface WrappedKekEntry {
  ivHex: string;
  tagHex: string;
  ctHex: string;
  createdAtMs: number;
}

interface KeyCheckValue {
  ivHex: string;
  tagHex: string;
  ctHex: string;
}

interface KekEnvelopeFile {
  version: number;
  kdf: "direct" | "scrypt";
  scryptSaltHex?: string;
  kcv: KeyCheckValue;
  envelopes: Record<string, WrappedKekEntry>;
}

export interface KekManagerOptions {
  dataDir: string;
  secretsDir?: string;
  /** Optional user passphrase; if set, derives master key via scrypt and avoids writing master.key to disk. */
  passphrase?: string;
  /** Optional caller-supplied 32-byte master wrapping key (e.g. from OS keychain). Never falls back to master.key. */
  masterKey?: Uint8Array;
  defaultTtlMs?: number;
  nowMs?: () => number;
}

function assertValidKekId(kekId: string): void {
  if (!kekId || kekId.length > 128 || CONTROL_CHAR_RX.test(kekId) || FORBIDDEN_PROTO_KEYS.has(kekId)) {
    throw new Error("InvalidKekId: kekId must be 1..128 safe chars with no control/prototype keys");
  }
}

function createEnvelopeMap(source?: Record<string, WrappedKekEntry>): Record<string, WrappedKekEntry> {
  const map = Object.create(null) as Record<string, WrappedKekEntry>;
  if (source) {
    for (const key of Object.keys(source)) {
      if (!FORBIDDEN_PROTO_KEYS.has(key)) {
        map[key] = source[key];
      }
    }
  }
  return map;
}

function createKeyCheckValue(masterKey: Buffer): KeyCheckValue {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", masterKey, iv);
  cipher.setAAD(Buffer.from(KCV_PLAINTEXT, "utf8"));
  const ct = Buffer.concat([cipher.update(Buffer.from(KCV_PLAINTEXT, "utf8")), cipher.final()]);
  return {
    ivHex: iv.toString("hex"),
    tagHex: cipher.getAuthTag().toString("hex"),
    ctHex: ct.toString("hex"),
  };
}

function verifyKeyCheckValue(masterKey: Buffer, kcv: KeyCheckValue | undefined): void {
  if (!kcv || typeof kcv.ivHex !== "string" || typeof kcv.tagHex !== "string" || typeof kcv.ctHex !== "string") {
    throw new Error("CorruptKekEnvelope: missing key-check value (kcv)");
  }
  const iv = Buffer.from(kcv.ivHex, "hex");
  const tag = Buffer.from(kcv.tagHex, "hex");
  const ct = Buffer.from(kcv.ctHex, "hex");
  if (iv.byteLength !== 12 || tag.byteLength !== 16 || ct.byteLength === 0) {
    throw new Error("CorruptKekEnvelope: malformed key-check value (kcv)");
  }
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", masterKey, iv);
    decipher.setAAD(Buffer.from(KCV_PLAINTEXT, "utf8"));
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
    if (plain !== KCV_PLAINTEXT) {
      throw new Error("KekMasterKeyMismatch: key-check value mismatch");
    }
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("KekMasterKeyMismatch")) throw err;
    throw new Error("KekMasterKeyMismatch: master key failed KCV authentication");
  }
}

function wrapKekWithAad(masterKey: Buffer, kekId: string, rawKek: Buffer): WrappedKekEntry {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", masterKey, iv);
  cipher.setAAD(Buffer.from(`silan-kek-v1:${kekId}`, "utf8"));
  const ct = Buffer.concat([cipher.update(rawKek), cipher.final()]);
  return {
    ivHex: iv.toString("hex"),
    tagHex: cipher.getAuthTag().toString("hex"),
    ctHex: ct.toString("hex"),
    createdAtMs: Date.now(),
  };
}

function unwrapKekWithAad(masterKey: Buffer, kekId: string, entry: WrappedKekEntry): Buffer {
  const iv = Buffer.from(entry.ivHex, "hex");
  const tag = Buffer.from(entry.tagHex, "hex");
  const ct = Buffer.from(entry.ctHex, "hex");
  if (iv.byteLength !== 12 || tag.byteLength !== 16 || ct.byteLength !== 32) {
    throw new Error(`CorruptKekEnvelope: invalid field length for ${kekId}`);
  }
  const decipher = crypto.createDecipheriv("aes-256-gcm", masterKey, iv);
  decipher.setAAD(Buffer.from(`silan-kek-v1:${kekId}`, "utf8"));
  decipher.setAuthTag(tag);
  const raw = Buffer.concat([decipher.update(ct), decipher.final()]);
  if (raw.byteLength !== 32) {
    zeroBuffer(raw);
    throw new Error(`CorruptKekEnvelope: unwrapped key length invalid for ${kekId}`);
  }
  return raw;
}

/**
 * Persistent local 0600 KEK envelope manager with KCV verification, OS-level lock serialization,
 * and physical RAM zeroing on lock/close.
 */
export class KekManager {
  readonly secretsDir: string;
  readonly masterKeyPath: string;
  readonly envelopePath: string;
  readonly lockPath: string;

  private readonly mode: KekMasterMode;
  private passphrase: string | undefined;
  private readonly defaultTtlMs: number;
  private readonly nowMs: () => number;
  private masterKey: Buffer | null = null;
  private envelopeData: KekEnvelopeFile | null = null;
  private attachedKernels = new Set<Microkernel>();
  private locked = true;
  private closed = false;

  constructor(opts: KekManagerOptions) {
    this.secretsDir = ensureSecureDir(opts.secretsDir ?? path.join(opts.dataDir, "secrets"));
    this.masterKeyPath = path.join(this.secretsDir, "master.key");
    this.envelopePath = path.join(this.secretsDir, "kek-envelopes.json");
    this.lockPath = path.join(this.secretsDir, ".kek.lock.sqlite");
    this.passphrase = opts.passphrase;
    this.defaultTtlMs = opts.defaultTtlMs ?? DEFAULT_KEK_TTL_MS;
    this.nowMs = opts.nowMs ?? (() => Date.now());

    if (opts.passphrase !== undefined && opts.masterKey !== undefined) {
      throw new Error("InvalidKekManagerOptions: specify either passphrase or masterKey, not both");
    }
    if (opts.passphrase !== undefined) {
      this.mode = "passphrase";
    } else if (opts.masterKey !== undefined) {
      if (opts.masterKey.byteLength !== 32) {
        throw new Error("InvalidMasterKey: masterKey must be exactly 32 bytes");
      }
      this.mode = "external_master_key";
      this.masterKey = Buffer.from(opts.masterKey);
    } else {
      this.mode = "local_file";
    }
  }

  private assertNotClosed(): void {
    if (this.closed) throw new Error("KekManagerClosed: instance has been closed and zeroed");
  }

  private loadEnvelopeFileIfExists(): KekEnvelopeFile | null {
    if (!fs.existsSync(this.envelopePath)) return null;
    const raw = readSecretFileChecked(this.envelopePath);
    try {
      const parsed = JSON.parse(raw.toString("utf8")) as Partial<KekEnvelopeFile>;
      if (
        parsed.version !== KEK_ENVELOPE_VERSION ||
        (parsed.kdf !== "direct" && parsed.kdf !== "scrypt") ||
        !parsed.kcv ||
        !parsed.envelopes ||
        typeof parsed.envelopes !== "object"
      ) {
        throw new Error("CorruptKekEnvelope: schema validation failed");
      }
      return {
        version: KEK_ENVELOPE_VERSION,
        kdf: parsed.kdf,
        scryptSaltHex: parsed.scryptSaltHex,
        kcv: parsed.kcv,
        envelopes: createEnvelopeMap(parsed.envelopes),
      };
    } finally {
      zeroBuffer(raw);
    }
  }

  private persistEnvelopeFile(data: KekEnvelopeFile): void {
    const serializable = {
      version: data.version,
      kdf: data.kdf,
      ...(data.scryptSaltHex ? { scryptSaltHex: data.scryptSaltHex } : {}),
      kcv: data.kcv,
      envelopes: { ...data.envelopes },
    };
    const buf = Buffer.from(JSON.stringify(serializable, null, 2), "utf8");
    try {
      atomicWriteSecretFile(this.envelopePath, buf);
    } finally {
      zeroBuffer(buf);
    }
  }

  /**
   * Re-unlocks an external-masterKey KekManager after lock() without touching master.key on disk.
   */
  unlockWithMasterKey(rawMasterKey: Uint8Array): void {
    this.assertNotClosed();
    if (this.mode !== "external_master_key") {
      throw new Error("KekModeMismatch: unlockWithMasterKey is only valid in external_master_key mode");
    }
    if (rawMasterKey.byteLength !== 32) {
      throw new Error("InvalidMasterKey: masterKey must be exactly 32 bytes");
    }
    const candidate = Buffer.from(rawMasterKey);
    try {
      withSecretFileLock(this.lockPath, () => {
        const existing = this.loadEnvelopeFileIfExists();
        if (existing) {
          if (existing.kdf !== "direct") {
            throw new Error("KekKdfMismatch: envelope store requires passphrase");
          }
          verifyKeyCheckValue(candidate, existing.kcv);
          this.envelopeData = existing;
        }
      });
      if (this.masterKey) zeroBuffer(this.masterKey);
      this.masterKey = candidate;
      this.locked = false;
    } catch (err) {
      zeroBuffer(candidate);
      throw err;
    }
  }

  private ensureUnlockedMasterKey(): { masterKey: Buffer; envelopes: KekEnvelopeFile } {
    this.assertNotClosed();
    if (!this.locked && this.masterKey && this.envelopeData) {
      return { masterKey: this.masterKey, envelopes: this.envelopeData };
    }

    return withSecretFileLock(this.lockPath, () => {
      const existing = this.loadEnvelopeFileIfExists();

      if (this.mode === "passphrase") {
        if (this.passphrase === undefined) {
          throw new Error("KekManagerLocked: passphrase was cleared on lock(); call unlockWithPassphrase(passphrase)");
        }
        let salt: Buffer;
        if (existing) {
          if (existing.kdf !== "scrypt" || !existing.scryptSaltHex) {
            throw new Error("KekKdfMismatch: envelope file was not initialized with passphrase scrypt KDF");
          }
          salt = Buffer.from(existing.scryptSaltHex, "hex");
          const derived = crypto.scryptSync(this.passphrase, salt, 32, { N: 16_384, r: 8, p: 1 });
          try {
            verifyKeyCheckValue(derived, existing.kcv);
          } catch (err) {
            zeroBuffer(derived);
            throw err;
          }
          if (this.masterKey) zeroBuffer(this.masterKey);
          this.masterKey = derived;
          this.envelopeData = existing;
          this.locked = false;
          return { masterKey: this.masterKey, envelopes: this.envelopeData };
        }

        salt = crypto.randomBytes(16);
        const derived = crypto.scryptSync(this.passphrase!, salt, 32, { N: 16_384, r: 8, p: 1 });
        const fresh: KekEnvelopeFile = {
          version: KEK_ENVELOPE_VERSION,
          kdf: "scrypt",
          scryptSaltHex: salt.toString("hex"),
          kcv: createKeyCheckValue(derived),
          envelopes: createEnvelopeMap(),
        };
        try {
          this.persistEnvelopeFile(fresh);
        } catch (err) {
          zeroBuffer(derived);
          throw err;
        }
        this.masterKey = derived;
        this.envelopeData = fresh;
        this.locked = false;
        return { masterKey: this.masterKey, envelopes: this.envelopeData };
      }

      if (existing && existing.kdf === "scrypt") {
        throw new Error("KekPassphraseRequired: envelope store requires passphrase");
      }

      if (this.mode === "external_master_key") {
        if (!this.masterKey) {
          throw new Error("KekManagerLocked: external masterKey was zeroed; call unlockWithMasterKey(key)");
        }
        if (existing) {
          verifyKeyCheckValue(this.masterKey, existing.kcv);
          this.envelopeData = existing;
        } else {
          const fresh: KekEnvelopeFile = {
            version: KEK_ENVELOPE_VERSION,
            kdf: "direct",
            kcv: createKeyCheckValue(this.masterKey),
            envelopes: createEnvelopeMap(),
          };
          this.persistEnvelopeFile(fresh);
          this.envelopeData = fresh;
        }
        this.locked = false;
        return { masterKey: this.masterKey, envelopes: this.envelopeData };
      }

      // local_file mode
      if (!this.masterKey) {
        if (fs.existsSync(this.masterKeyPath)) {
          const loaded = readSecretFileChecked(this.masterKeyPath);
          if (loaded.byteLength !== 32) {
            zeroBuffer(loaded);
            throw new Error("CorruptMasterKey: master.key must be exactly 32 bytes");
          }
          this.masterKey = loaded;
        } else if (existing) {
          // Never write a stray random master.key when envelopes already exist (e.g. external masterKey store).
          throw new Error("MasterKeyMissing: kek-envelopes.json exists without local master.key");
        } else {
          const generated = crypto.randomBytes(32);
          try {
            atomicWriteSecretFile(this.masterKeyPath, generated);
            this.masterKey = generated;
          } catch (err) {
            zeroBuffer(generated);
            throw err;
          }
        }
      }

      if (existing) {
        verifyKeyCheckValue(this.masterKey, existing.kcv);
        this.envelopeData = existing;
      } else {
        const fresh: KekEnvelopeFile = {
          version: KEK_ENVELOPE_VERSION,
          kdf: "direct",
          kcv: createKeyCheckValue(this.masterKey),
          envelopes: createEnvelopeMap(),
        };
        this.persistEnvelopeFile(fresh);
        this.envelopeData = fresh;
      }

      this.locked = false;
      return { masterKey: this.masterKey, envelopes: this.envelopeData };
    });
  }

  /**
   * Unlocks all persisted compartment KEKs and registers them into Ring-0 EvidenceStore.
   */
  unlockIntoKernel(
    kernel: Microkernel,
    opts?: { ttlMs?: number; ensureCompartments?: readonly string[] },
  ): { unlockedKekIds: string[] } {
    this.assertNotClosed();
    if (kernel.isClockTrapped()) {
      throw new Error("ClockRollbackTrap: refusing to unlock KEKs into clock-trapped kernel");
    }
    const ttlMs = opts?.ttlMs ?? this.defaultTtlMs;
    const { masterKey } = this.ensureUnlockedMasterKey();
    const fresh = this.loadEnvelopeFileIfExists() ?? this.envelopeData!;
    verifyKeyCheckValue(masterKey, fresh.kcv);
    this.envelopeData = fresh;
    this.attachedKernels.add(kernel);

    const unlocked: string[] = [];
    for (const kekId of Object.keys(fresh.envelopes)) {
      const wrapped = fresh.envelopes[kekId];
      const raw = unwrapKekWithAad(masterKey, kekId, wrapped);
      try {
        kernel.registerKek(kekId, raw, ttlMs);
        unlocked.push(kekId);
      } finally {
        zeroBuffer(raw);
      }
    }

    if (opts?.ensureCompartments) {
      for (const kekId of opts.ensureCompartments) {
        if (!Object.hasOwn(fresh.envelopes, kekId)) {
          this.ensureCompartmentKek(kernel, kekId, ttlMs);
          if (!unlocked.includes(kekId)) unlocked.push(kekId);
        }
      }
    }
    return { unlockedKekIds: unlocked };
  }

  /**
   * Ensures a compartment KEK exists on disk (0600) and is registered into Ring-0.
   * Serialized via OS-kernel exclusive lock + KCV verification before any write.
   */
  ensureCompartmentKek(
    kernel: Microkernel,
    kekId: string,
    ttlMs?: number,
  ): { created: boolean; registeredBuffer: Uint8Array } {
    this.assertNotClosed();
    assertValidKekId(kekId);
    if (kernel.isClockTrapped()) {
      throw new Error("ClockRollbackTrap: refusing to register KEK into clock-trapped kernel");
    }
    const effectiveTtl = ttlMs ?? this.defaultTtlMs;
    const { masterKey } = this.ensureUnlockedMasterKey();
    this.attachedKernels.add(kernel);

    return withSecretFileLock(this.lockPath, () => {
      const latest = this.loadEnvelopeFileIfExists() ?? this.envelopeData!;
      verifyKeyCheckValue(masterKey, latest.kcv);
      if (Object.hasOwn(latest.envelopes, kekId)) {
        this.envelopeData = latest;
        const raw = unwrapKekWithAad(masterKey, kekId, latest.envelopes[kekId]);
        try {
          const registeredBuffer = kernel.registerKek(kekId, raw, effectiveTtl);
          return { created: false, registeredBuffer };
        } finally {
          zeroBuffer(raw);
        }
      }

      const raw = crypto.randomBytes(32);
      try {
        const wrapped = wrapKekWithAad(masterKey, kekId, raw);
        wrapped.createdAtMs = this.nowMs();
        const nextEnvelopes = createEnvelopeMap(latest.envelopes);
        nextEnvelopes[kekId] = wrapped;
        const next: KekEnvelopeFile = { ...latest, envelopes: nextEnvelopes };
        this.persistEnvelopeFile(next);
        this.envelopeData = next;
        const registeredBuffer = kernel.registerKek(kekId, raw, effectiveTtl);
        return { created: true, registeredBuffer };
      } finally {
        zeroBuffer(raw);
      }
    });
  }

  /**
   * Permanently removes a compartment KEK from disk and purges it from Ring-0 RAM.
   */
  deleteCompartmentKek(kekId: string, kernel?: Microkernel, remainingTtlMs?: number): boolean {
    this.assertNotClosed();
    assertValidKekId(kekId);
    const { masterKey } = this.ensureUnlockedMasterKey();

    const deleted = withSecretFileLock(this.lockPath, () => {
      const latest = this.loadEnvelopeFileIfExists() ?? this.envelopeData!;
      verifyKeyCheckValue(masterKey, latest.kcv);
      if (!Object.hasOwn(latest.envelopes, kekId)) {
        this.envelopeData = latest;
        return false;
      }
      const remaining = createEnvelopeMap(latest.envelopes);
      delete remaining[kekId];
      const next: KekEnvelopeFile = { ...latest, envelopes: remaining };
      this.persistEnvelopeFile(next);
      this.envelopeData = next;
      return true;
    });
    if (!deleted) return false;

    const kernelsToRefresh = new Set(this.attachedKernels);
    if (kernel) kernelsToRefresh.add(kernel);
    for (const k of kernelsToRefresh) {
      k.zeroAllKeks();
      if (!k.isClockTrapped()) {
        this.unlockIntoKernel(k, { ttlMs: remainingTtlMs ?? this.defaultTtlMs });
      }
    }
    return true;
  }

  listKekIds(): string[] {
    if (this.envelopeData) return Object.keys(this.envelopeData.envelopes).sort();
    const existing = this.loadEnvelopeFileIfExists();
    return existing ? Object.keys(existing.envelopes).sort() : [];
  }

  isLocked(): boolean {
    return this.locked;
  }

  /**
   * Re-unlocks a passphrase-mode KekManager after lock().
   */
  unlockWithPassphrase(passphrase: string): void {
    this.assertNotClosed();
    if (this.mode !== "passphrase") {
      throw new Error("KekModeMismatch: unlockWithPassphrase is only valid in passphrase mode");
    }
    this.passphrase = passphrase;
    try {
      this.ensureUnlockedMasterKey();
    } catch (err) {
      this.passphrase = undefined;
      throw err;
    }
  }

  /** Physically zeroes master key bytes in RAM, clears passphrase reference, and clears Ring-0 KEK buffers. */
  lock(): void {
    if (this.masterKey) {
      zeroBuffer(this.masterKey);
      this.masterKey = null;
    }
    if (this.mode === "passphrase") {
      this.passphrase = undefined;
    }
    for (const k of this.attachedKernels) {
      k.zeroAllKeks();
    }
    this.locked = true;
  }

  close(): void {
    if (this.closed) return;
    this.lock();
    this.attachedKernels.clear();
    this.envelopeData = null;
    this.closed = true;
  }
}
