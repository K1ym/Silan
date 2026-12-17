import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Microkernel } from "../../../kernel/src/index.ts";
import { sha256Hex } from "../../../kernel/src/index.ts";
import {
  atomicWriteSecretFile,
  ensureSecureDir,
  readSecretFileChecked,
  secureDeleteFile,
  zeroBuffer,
} from "../../../secrets/src/index.ts";
import type {
  EncryptedPreimageEnvelope,
  PreimageMetadata,
  PreimagePlaintextPayload,
} from "./types.ts";

const PREIMAGE_ENVELOPE_VERSION = 1;
const PREIMAGE_KDF_INFO = Buffer.from("silan-fs-preimage-v1", "utf8");
const EFFECT_ID_RX = /^[A-Za-z0-9._:-]{1,128}$/;
const EMPTY_SHA256 = sha256Hex(Buffer.alloc(0));

function assertValidEffectId(effectId: string): void {
  if (!EFFECT_ID_RX.test(effectId) || effectId.includes("..")) {
    throw new Error("InvalidEffectId: effectId must be 1..128 safe identifier characters");
  }
}

/**
 * Unambiguous canonical AAD binding the encrypted pre-image ciphertext to
 * (version, spaceId, compartmentId, effectId, targetPath). Any tampering or cross-effect/space swap fails GCM tag check.
 */
function buildPreimageAad(spaceId: string, compartmentId: string, effectId: string, targetPath: string): Buffer {
  return Buffer.from(JSON.stringify(["silan-fs-preimage-v1", spaceId, compartmentId, effectId, targetPath]), "utf8");
}

function deriveSnapshotKey(kekRef: Uint8Array, salt: Buffer): Buffer {
  if (kekRef.byteLength !== 32) {
    throw new Error("InvalidCompartmentKek: expected 32-byte Ring-0 compartment KEK");
  }
  // Copy Ring-0's active KEK bytes before HKDF so Ring-0's live buffer is never mutated or zeroed here.
  const kekCopy = Buffer.from(kekRef);
  try {
    const derived = crypto.hkdfSync("sha256", kekCopy, salt, PREIMAGE_KDF_INFO, 32);
    return Buffer.from(derived);
  } finally {
    zeroBuffer(kekCopy);
  }
}

/**
 * Encrypted pre-image snapshot store backed by the Space's Ring-0 compartment KEK.
 * Directory is enforced 0700 (non-symlink) and every snapshot file is atomically written 0600.
 * Zero plaintext bytes of target file contents ever touch disk.
 */
export class EncryptedPreimageStore {
  readonly dir: string;
  private readonly kernel: Microkernel;
  private readonly spaceId: string;
  private readonly compartmentId: string;

  constructor(params: { dir: string; kernel: Microkernel; spaceId: string; compartmentId: string }) {
    this.dir = ensureSecureDir(params.dir);
    this.kernel = params.kernel;
    this.spaceId = params.spaceId;
    this.compartmentId = params.compartmentId;
  }

  getSnapshotPath(effectId: string): string {
    assertValidEffectId(effectId);
    const digest = sha256Hex(effectId);
    return path.join(this.dir, `${digest}.preimage.json`);
  }

  private encryptPayload(payload: PreimagePlaintextPayload): EncryptedPreimageEnvelope {
    const kekRef = this.kernel.getActiveKekBuffer(this.compartmentId);
    const salt = crypto.randomBytes(16);
    const iv = crypto.randomBytes(12);
    const subkey = deriveSnapshotKey(kekRef, salt);
    const plainBuf = Buffer.from(JSON.stringify(payload), "utf8");
    try {
      const cipher = crypto.createCipheriv("aes-256-gcm", subkey, iv);
      cipher.setAAD(buildPreimageAad(payload.spaceId, payload.compartmentId, payload.effectId, payload.targetPath));
      const ct = Buffer.concat([cipher.update(plainBuf), cipher.final()]);
      const tag = cipher.getAuthTag();
      return {
        version: PREIMAGE_ENVELOPE_VERSION,
        alg: "aes-256-gcm",
        kdf: "hkdf-sha256",
        spaceId: payload.spaceId,
        effectId: payload.effectId,
        compartmentId: payload.compartmentId,
        targetPath: payload.targetPath,
        saltHex: salt.toString("hex"),
        ivHex: iv.toString("hex"),
        tagHex: tag.toString("hex"),
        ctHex: ct.toString("hex"),
        createdAtMs: payload.capturedAtMs,
      };
    } finally {
      zeroBuffer(plainBuf);
      zeroBuffer(subkey);
    }
  }

  private writeEnvelope(snapshotPath: string, envelope: EncryptedPreimageEnvelope): void {
    ensureSecureDir(this.dir);
    const serialized = Buffer.from(JSON.stringify(envelope, null, 2), "utf8");
    try {
      atomicWriteSecretFile(snapshotPath, serialized);
    } finally {
      zeroBuffer(serialized);
    }
  }

  /**
   * Encrypts and persists a brand-new pre-image snapshot (fails closed if effectId already has a snapshot).
   */
  saveSnapshot(payload: PreimagePlaintextPayload): string {
    assertValidEffectId(payload.effectId);
    if (payload.spaceId !== this.spaceId || payload.compartmentId !== this.compartmentId) {
      throw new Error("CompartmentMismatch: pre-image space/compartment does not match store");
    }
    const snapshotPath = this.getSnapshotPath(payload.effectId);
    if (fs.existsSync(snapshotPath)) {
      throw new Error(`DuplicatePreimageEffectId: snapshot already exists for ${payload.effectId}`);
    }
    const envelope = this.encryptPayload(payload);
    this.writeEnvelope(snapshotPath, envelope);
    return snapshotPath;
  }

  /**
   * Decrypts and authenticates an existing pre-image snapshot using the Space's active Ring-0 KEK.
   * Rejects permissive file/dir modes, invalid schema, AAD mismatches, cross-compartment swaps, and hash mismatches.
   */
  loadSnapshot(effectId: string): { payload: PreimagePlaintextPayload; content: Buffer; snapshotPath: string } {
    assertValidEffectId(effectId);
    const snapshotPath = this.getSnapshotPath(effectId);
    if (!fs.existsSync(snapshotPath)) {
      throw new Error(`PreimageNotFound: no encrypted pre-image snapshot for ${effectId}`);
    }
    const raw = readSecretFileChecked(snapshotPath);
    let envelope: Partial<EncryptedPreimageEnvelope>;
    try {
      envelope = JSON.parse(raw.toString("utf8")) as Partial<EncryptedPreimageEnvelope>;
    } catch {
      throw new Error(`CorruptPreimageEnvelope: invalid JSON for ${effectId}`);
    } finally {
      zeroBuffer(raw);
    }

    if (
      envelope.version !== PREIMAGE_ENVELOPE_VERSION ||
      envelope.alg !== "aes-256-gcm" ||
      envelope.kdf !== "hkdf-sha256" ||
      typeof envelope.spaceId !== "string" ||
      typeof envelope.effectId !== "string" ||
      typeof envelope.compartmentId !== "string" ||
      typeof envelope.targetPath !== "string" ||
      typeof envelope.saltHex !== "string" ||
      typeof envelope.ivHex !== "string" ||
      typeof envelope.tagHex !== "string" ||
      typeof envelope.ctHex !== "string"
    ) {
      throw new Error(`CorruptPreimageEnvelope: missing required fields for ${effectId}`);
    }
    if (envelope.effectId !== effectId) {
      throw new Error(`PreimageTamperDetected: envelope effectId mismatch for ${effectId}`);
    }
    if (envelope.spaceId !== this.spaceId || envelope.compartmentId !== this.compartmentId) {
      throw new Error(`CrossCompartmentPreimageDenied: snapshot belongs to a different space or compartment`);
    }

    const salt = Buffer.from(envelope.saltHex, "hex");
    const iv = Buffer.from(envelope.ivHex, "hex");
    const tag = Buffer.from(envelope.tagHex, "hex");
    const ct = Buffer.from(envelope.ctHex, "hex");
    if (salt.byteLength !== 16 || iv.byteLength !== 12 || tag.byteLength !== 16 || ct.byteLength === 0) {
      throw new Error(`CorruptPreimageEnvelope: invalid cryptographic parameter lengths for ${effectId}`);
    }

    const kekRef = this.kernel.getActiveKekBuffer(this.compartmentId);
    const subkey = deriveSnapshotKey(kekRef, salt);
    let plainBuf: Buffer | null = null;
    try {
      const decipher = crypto.createDecipheriv("aes-256-gcm", subkey, iv);
      decipher.setAAD(buildPreimageAad(envelope.spaceId, envelope.compartmentId, envelope.effectId, envelope.targetPath));
      decipher.setAuthTag(tag);
      plainBuf = Buffer.concat([decipher.update(ct), decipher.final()]);
      const parsed = JSON.parse(plainBuf.toString("utf8")) as PreimagePlaintextPayload;
      if (
        parsed.version !== PREIMAGE_ENVELOPE_VERSION ||
        parsed.spaceId !== this.spaceId ||
        parsed.effectId !== effectId ||
        parsed.compartmentId !== this.compartmentId ||
        parsed.targetPath !== envelope.targetPath ||
        typeof parsed.existed !== "boolean" ||
        typeof parsed.contentBase64 !== "string" ||
        typeof parsed.preHash !== "string" ||
        typeof parsed.postHash !== "string"
      ) {
        throw new Error(`CorruptPreimagePayload: inner payload integrity mismatch for ${effectId}`);
      }
      const content = parsed.existed ? Buffer.from(parsed.contentBase64, "base64") : Buffer.alloc(0);
      const expectedPreHash = parsed.existed ? sha256Hex(content) : EMPTY_SHA256;
      if (parsed.preHash !== expectedPreHash) {
        throw new Error(`PreimageIntegrityMismatch: decrypted bytes do not match preHash for ${effectId}`);
      }
      return { payload: parsed, content, snapshotPath };
    } catch (err) {
      const msg = err instanceof Error ? err.message : "unknown decrypt failure";
      if (
        msg.startsWith("CorruptPreimage") ||
        msg.startsWith("PreimageIntegrity") ||
        msg.startsWith("KekUnavailable") ||
        msg.startsWith("ClockRollbackTrap") ||
        msg.startsWith("LeaseExpired")
      ) {
        throw err;
      }
      throw new Error(`PreimageAuthFailed: AES-256-GCM authentication or AAD check failed for ${effectId}`);
    } finally {
      if (plainBuf) zeroBuffer(plainBuf);
      zeroBuffer(subkey);
    }
  }

  /**
   * Re-encrypts the snapshot envelope with updated undo completion metadata.
   */
  markUndone(effectId: string, undoEffectId: string, undoneAtMs: number): void {
    const loaded = this.loadSnapshot(effectId);
    try {
      const updated: PreimagePlaintextPayload = {
        ...loaded.payload,
        undoneByEffectId: undoEffectId,
        undoneAtMs,
      };
      const envelope = this.encryptPayload(updated);
      this.writeEnvelope(loaded.snapshotPath, envelope);
    } finally {
      zeroBuffer(loaded.content);
    }
  }

  deleteSnapshot(effectId: string): void {
    const snapshotPath = this.getSnapshotPath(effectId);
    secureDeleteFile(snapshotPath);
  }

  listSnapshots(): PreimageMetadata[] {
    ensureSecureDir(this.dir);
    const out: PreimageMetadata[] = [];
    for (const name of fs.readdirSync(this.dir).sort()) {
      if (!name.endsWith(".preimage.json")) continue;
      const full = path.join(this.dir, name);
      try {
        const raw = readSecretFileChecked(full);
        try {
          const env = JSON.parse(raw.toString("utf8")) as Partial<EncryptedPreimageEnvelope>;
          if (
            env.compartmentId === this.compartmentId &&
            typeof env.effectId === "string" &&
            typeof env.targetPath === "string" &&
            typeof env.createdAtMs === "number"
          ) {
            out.push({
              effectId: env.effectId,
              compartmentId: env.compartmentId,
              targetPath: env.targetPath,
              snapshotPath: full,
              createdAtMs: env.createdAtMs,
            });
          }
        } finally {
          zeroBuffer(raw);
        }
      } catch {
        // Ignore non-matching or unreadable foreign files in shared preimageDir
      }
    }
    return out.sort((a, b) => a.createdAtMs - b.createdAtMs);
  }
}

/**
 * Securely overwrites and deletes all encrypted pre-image snapshot files belonging to a shredded compartment,
 * ensuring no `targetPath` metadata survives in `preimages/*.preimage.json` after KEK destruction.
 */
export function purgeCompartmentPreimages(dir: string, compartmentId: string): number {
  if (!fs.existsSync(dir)) return 0;
  let purged = 0;
  for (const name of fs.readdirSync(dir).sort()) {
    if (!name.endsWith(".preimage.json")) continue;
    const full = path.join(dir, name);
    try {
      const raw = readSecretFileChecked(full);
      let matches = false;
      try {
        const env = JSON.parse(raw.toString("utf8")) as Partial<EncryptedPreimageEnvelope>;
        matches = env.compartmentId === compartmentId;
      } finally {
        zeroBuffer(raw);
      }
      if (matches) {
        secureDeleteFile(full);
        purged += 1;
      }
    } catch {
      // Skip non-matching or foreign files
    }
  }
  return purged;
}
