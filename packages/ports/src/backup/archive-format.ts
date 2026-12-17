import crypto from "node:crypto";
import zlib from "node:zlib";
import type { BackupManifest } from "../../../contracts/src/v03-sovereignty.ts";
import { BackupKdfParamsSchema, BackupManifestSchema } from "../../../contracts/src/v03-sovereignty.ts";
import { zeroBuffer } from "../../../secrets/src/index.ts";
import { BackupAuthenticationError, BackupIntegrityError, BackupValidationError } from "./types.ts";

export const BACKUP_ARCHIVE_MAGIC = Buffer.from([0x53, 0x4c, 0x4e, 0x42, 0x4b, 0x31, 0x00, 0x01]); // "SLNBK1\0\x01"
export const DEFAULT_SCRYPT_N = 16_384;
export const DEFAULT_SCRYPT_R = 8;
export const DEFAULT_SCRYPT_P = 1;
export const DEFAULT_MAX_UNCOMPRESSED_BYTES = 256 * 1024 * 1024;
export const HARD_MAX_UNCOMPRESSED_BYTES = 1024 * 1024 * 1024;
export const MAX_SCRYPT_MEM_BYTES = 256 * 1024 * 1024; // Cap unauthenticated header KDF memory at 256 MiB
export const MAX_SCRYPT_P = 4;
export const MIN_BACKUP_PASSPHRASE_LENGTH = 8;
const MAX_PUBLIC_HEADER_BYTES = 16_384;

export interface PublicArchiveHeader {
  formatVersion: 1;
  cipher: "aes-256-gcm";
  compression: "gzip";
  uncompressedBytes?: number;
  kdf: {
    algorithm: "scrypt";
    N: number;
    r: number;
    p: number;
    keyLen: 32;
  };
  saltHex: string;
  ivHex: string;
}

export interface ArchiveEntryData {
  readonly relativePath: string;
  readonly bytes: Buffer;
}

function assertValidPassphrase(passphrase: string): void {
  if (typeof passphrase !== "string" || passphrase.length < MIN_BACKUP_PASSPHRASE_LENGTH) {
    throw new BackupValidationError(
      "weak_passphrase",
      `Backup passphrase must be at least ${MIN_BACKUP_PASSPHRASE_LENGTH} characters`,
    );
  }
}

function assertSafeKdfParams(kdf: { N: number; r: number; p: number; keyLen: 32 }): void {
  if (!Number.isInteger(kdf.N) || kdf.N < 16_384 || (kdf.N & (kdf.N - 1)) !== 0) {
    throw new BackupValidationError("invalid_scrypt_n", "scrypt N must be a power of 2 >= 16384");
  }
  if (kdf.p < 1 || kdf.p > MAX_SCRYPT_P) {
    throw new BackupAuthenticationError(`Archive KDF parallelism p=${kdf.p} exceeds safety cap (${MAX_SCRYPT_P})`);
  }
  // OpenSSL scrypt memory formula: ~128 * N * r bytes
  const estBytes = 128 * kdf.N * kdf.r;
  if (!Number.isFinite(estBytes) || estBytes > MAX_SCRYPT_MEM_BYTES) {
    throw new BackupAuthenticationError(
      `Archive KDF memory cost (${estBytes} bytes) exceeds safety cap (${MAX_SCRYPT_MEM_BYTES} bytes)`,
    );
  }
}

function deriveArchiveKey(
  passphrase: string,
  salt: Buffer,
  kdf: { N: number; r: number; p: number; keyLen: 32 },
): Buffer {
  assertSafeKdfParams(kdf);
  const maxmem = Math.min(MAX_SCRYPT_MEM_BYTES * 2, Math.max(64 * 1024 * 1024, 256 * kdf.N * kdf.r));
  return crypto.scryptSync(passphrase, salt, kdf.keyLen, {
    N: kdf.N,
    r: kdf.r,
    p: kdf.p,
    maxmem,
  });
}

export function sha256BufferHex(buf: Buffer | Uint8Array): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function normalizeMaxUncompressedBytes(requested?: number): number {
  const val = requested ?? DEFAULT_MAX_UNCOMPRESSED_BYTES;
  if (!Number.isSafeInteger(val) || val < 1024 || val > HARD_MAX_UNCOMPRESSED_BYTES) {
    throw new BackupValidationError(
      "invalid_size_limit",
      `maxUncompressedBytes must be an integer between 1024 and ${HARD_MAX_UNCOMPRESSED_BYTES}`,
    );
  }
  return val;
}

/**
 * Serializes manifest + entry payloads, enforces size ceiling, compresses via gzip, and seals inside an
 * authenticated scrypt + AES-256-GCM binary envelope whose AAD binds magic + header JSON.
 */
export function encryptBackupArchive(params: {
  manifest: BackupManifest;
  entries: readonly ArchiveEntryData[];
  passphrase: string;
  maxUncompressedBytes?: number;
}): Buffer {
  assertValidPassphrase(params.passphrase);
  const maxUncompressedBytes = normalizeMaxUncompressedBytes(params.maxUncompressedBytes);
  const manifest = BackupManifestSchema.parse(params.manifest);
  assertSafeKdfParams(manifest.kdf);

  if (manifest.entries.length !== params.entries.length) {
    throw new BackupValidationError("entry_count_mismatch", "Manifest entries count does not match payload entries");
  }

  const manifestBuf = Buffer.from(JSON.stringify(manifest), "utf8");
  const manifestLenBuf = Buffer.alloc(4);
  manifestLenBuf.writeUInt32BE(manifestBuf.byteLength, 0);

  let totalPayloadBytes = 4 + manifestBuf.byteLength;
  const payloadParts: Buffer[] = [manifestLenBuf, manifestBuf];
  for (let i = 0; i < manifest.entries.length; i++) {
    const meta = manifest.entries[i];
    const data = params.entries[i];
    if (meta.relativePath !== data.relativePath || meta.sizeBytes !== data.bytes.byteLength) {
      throw new BackupValidationError("entry_meta_mismatch", `Entry mismatch for '${meta.relativePath}'`);
    }
    totalPayloadBytes += data.bytes.byteLength;
    if (totalPayloadBytes > maxUncompressedBytes) {
      throw new BackupValidationError(
        "backup_size_limit_exceeded",
        `Backup uncompressed size (${totalPayloadBytes} bytes) exceeds limit (${maxUncompressedBytes} bytes)`,
      );
    }
    payloadParts.push(data.bytes);
  }

  const rawPayload = Buffer.concat(payloadParts);
  const compressed = zlib.gzipSync(rawPayload, { level: 6 });

  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const header: PublicArchiveHeader = {
    formatVersion: 1,
    cipher: "aes-256-gcm",
    compression: "gzip",
    uncompressedBytes: rawPayload.byteLength,
    kdf: manifest.kdf,
    saltHex: salt.toString("hex"),
    ivHex: iv.toString("hex"),
  };

  const headerBuf = Buffer.from(JSON.stringify(header), "utf8");
  const headerLenBuf = Buffer.alloc(4);
  headerLenBuf.writeUInt32BE(headerBuf.byteLength, 0);
  const aad = Buffer.concat([BACKUP_ARCHIVE_MAGIC, headerLenBuf, headerBuf]);

  const key = deriveArchiveKey(params.passphrase, salt, manifest.kdf);
  try {
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(aad);
    const ct = Buffer.concat([cipher.update(compressed), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([aad, tag, ct]);
  } finally {
    zeroBuffer(key);
    zeroBuffer(rawPayload);
  }
}

/**
 * Authenticates and unpacks an encrypted SLNBK1 archive.
 * Verifies KDF memory safety cap, header AAD, AES-256-GCM auth tag, explicit size limit,
 * manifest schema, and SHA-256 checksum of every single entry payload.
 */
export function decryptBackupArchive(params: {
  archiveBytes: Buffer;
  passphrase: string;
  maxUncompressedBytes?: number;
}): { manifest: BackupManifest; entries: Map<string, Buffer> } {
  assertValidPassphrase(params.passphrase);
  const maxOut = normalizeMaxUncompressedBytes(params.maxUncompressedBytes);
  const buf = params.archiveBytes;
  const minLen = BACKUP_ARCHIVE_MAGIC.byteLength + 4 + 2 + 16 + 1;
  if (buf.byteLength < minLen) {
    throw new BackupAuthenticationError("Encrypted archive is truncated or malformed");
  }
  if (!buf.subarray(0, BACKUP_ARCHIVE_MAGIC.byteLength).equals(BACKUP_ARCHIVE_MAGIC)) {
    throw new BackupAuthenticationError("Unrecognized archive magic header or unsupported format version");
  }

  const lenOffset = BACKUP_ARCHIVE_MAGIC.byteLength;
  const headerLen = buf.readUInt32BE(lenOffset);
  if (headerLen < 2 || headerLen > MAX_PUBLIC_HEADER_BYTES) {
    throw new BackupAuthenticationError("Corrupt archive header length");
  }

  const headerStart = lenOffset + 4;
  const headerEnd = headerStart + headerLen;
  const tagEnd = headerEnd + 16;
  if (tagEnd >= buf.byteLength) {
    throw new BackupAuthenticationError("Encrypted archive truncated before authentication tag or ciphertext");
  }

  let header: Partial<PublicArchiveHeader>;
  try {
    header = JSON.parse(buf.subarray(headerStart, headerEnd).toString("utf8")) as Partial<PublicArchiveHeader>;
  } catch {
    throw new BackupAuthenticationError("Corrupt archive header JSON");
  }

  if (
    header.formatVersion !== 1 ||
    header.cipher !== "aes-256-gcm" ||
    header.compression !== "gzip" ||
    typeof header.saltHex !== "string" ||
    typeof header.ivHex !== "string"
  ) {
    throw new BackupAuthenticationError("Unsupported archive cipher, compression, or header schema");
  }

  const kdfParsed = BackupKdfParamsSchema.safeParse(header.kdf);
  if (!kdfParsed.success) {
    throw new BackupAuthenticationError("Invalid or weak archive KDF parameters");
  }
  assertSafeKdfParams(kdfParsed.data);

  const salt = Buffer.from(header.saltHex, "hex");
  const iv = Buffer.from(header.ivHex, "hex");
  if (salt.byteLength !== 16 || iv.byteLength !== 12) {
    throw new BackupAuthenticationError("Invalid archive salt or IV length");
  }

  const aad = buf.subarray(0, headerEnd);
  const tag = buf.subarray(headerEnd, tagEnd);
  const ct = buf.subarray(tagEnd);

  const key = deriveArchiveKey(params.passphrase, salt, kdfParsed.data);
  let compressed: Buffer;
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    compressed = Buffer.concat([decipher.update(ct), decipher.final()]);
  } catch {
    throw new BackupAuthenticationError("Encrypted backup authentication failed (wrong passphrase or tampered bytes)");
  } finally {
    zeroBuffer(key);
  }

  if (
    typeof header.uncompressedBytes === "number" &&
    Number.isSafeInteger(header.uncompressedBytes) &&
    header.uncompressedBytes > maxOut
  ) {
    throw new BackupValidationError(
      "backup_size_limit_exceeded",
      `Authenticated backup payload (${header.uncompressedBytes} bytes) exceeds maxUncompressedBytes (${maxOut} bytes); raise maxUncompressedBytes to restore`,
    );
  }

  let rawPayload: Buffer;
  try {
    rawPayload = zlib.gunzipSync(compressed, { maxOutputLength: maxOut });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ERR_BUFFER_TOO_LARGE" || /maxOutputLength/i.test(String(err))) {
      throw new BackupValidationError(
        "backup_size_limit_exceeded",
        `Decompressed backup payload exceeds maxUncompressedBytes (${maxOut} bytes); raise maxUncompressedBytes to restore`,
      );
    }
    throw new BackupIntegrityError("archive_decompression_failed", "Failed to decompress archive payload (corrupt stream)");
  }

  if (
    typeof header.uncompressedBytes === "number" &&
    rawPayload.byteLength !== header.uncompressedBytes
  ) {
    throw new BackupIntegrityError(
      "uncompressed_size_mismatch",
      `Decompressed payload size (${rawPayload.byteLength}) does not match AAD header (${header.uncompressedBytes})`,
    );
  }

  if (rawPayload.byteLength < 4) {
    throw new BackupIntegrityError("corrupt_payload", "Archive payload truncated before manifest length");
  }
  const manifestLen = rawPayload.readUInt32BE(0);
  if (manifestLen < 2 || 4 + manifestLen > rawPayload.byteLength) {
    throw new BackupIntegrityError("corrupt_manifest", "Archive manifest length exceeds payload bounds");
  }

  let manifest: BackupManifest;
  try {
    const manifestJson = JSON.parse(rawPayload.subarray(4, 4 + manifestLen).toString("utf8")) as unknown;
    manifest = BackupManifestSchema.parse(manifestJson);
  } catch {
    throw new BackupIntegrityError("corrupt_manifest", "Archive manifest failed strict schema validation");
  }

  const entries = new Map<string, Buffer>();
  let cursor = 4 + manifestLen;
  for (const meta of manifest.entries) {
    if (entries.has(meta.relativePath)) {
      throw new BackupIntegrityError("duplicate_entry", `Duplicate archive path '${meta.relativePath}'`);
    }
    if (cursor + meta.sizeBytes > rawPayload.byteLength) {
      throw new BackupIntegrityError("truncated_entry", `Entry '${meta.relativePath}' truncated in archive payload`);
    }
    const slice = Buffer.from(rawPayload.subarray(cursor, cursor + meta.sizeBytes));
    cursor += meta.sizeBytes;
    const actualHash = sha256BufferHex(slice);
    if (actualHash !== meta.sha256) {
      throw new BackupIntegrityError(
        "entry_checksum_mismatch",
        `Checksum mismatch for '${meta.relativePath}' (expected ${meta.sha256}, got ${actualHash})`,
      );
    }
    entries.set(meta.relativePath, slice);
  }

  if (cursor !== rawPayload.byteLength) {
    throw new BackupIntegrityError("trailing_payload_bytes", "Unexpected trailing bytes after archive entries");
  }

  return { manifest, entries };
}
