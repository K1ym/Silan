import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ActionDescriptor, CapToken } from "../../../kernel/src/index.ts";
import { attenuateCap } from "../../../kernel/src/index.ts";
import type { ImeScope } from "../../../contracts/src/index.ts";
import { IME_SCOPES, ImeScopeSchema, SpaceIdSchema } from "../../../contracts/src/index.ts";
import type { ImeDeviceSession } from "../../../contracts/src/v03-sovereignty.ts";
import { ImeDeviceSessionSchema } from "../../../contracts/src/v03-sovereignty.ts";
import { ImeScopeCeilingError } from "./types.ts";

const IME_SCOPE_SET = new Set<string>(IME_SCOPES);

export interface PairingGrantRow {
  grant_id: string;
  token_hash_hex: string;
  scopes_json: string;
  allowed_space_ids_json?: string | null;
  device_label: string | null;
  expires_at_ms: number;
  created_at_ms: number;
  consumed_at_ms: number | null;
  consumed_by_device_id: string | null;
}

export interface DeviceSessionRow {
  device_id: string;
  device_label: string;
  jkt: string;
  scopes_json: string;
  allowed_space_ids_json?: string | null;
  compartment_id: string;
  authority_epoch: number;
  cap_token_json: string;
  access_token_hash_hex: string | null;
  refresh_token_hash_hex: string | null;
  access_expires_at_ms: number;
  renewal_expires_at_ms: number;
  created_at_ms: number;
  last_seen_at_ms: number;
  revoked: number;
  revoked_at_ms: number | null;
}

export function normalizeAllowedSpaceIds(raw?: readonly string[]): string[] {
  if (!raw || raw.length === 0) return [];
  const deduped: string[] = [];
  for (const s of raw) {
    const valid = SpaceIdSchema.parse(s);
    if (!deduped.includes(valid)) deduped.push(valid);
  }
  return deduped;
}

export function parseAllowedSpaceIdsJson(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw) as unknown;
    return Array.isArray(arr) ? normalizeAllowedSpaceIds(arr.map((v) => String(v))) : [];
  } catch {
    return [];
  }
}

export function sha256Hex(raw: string): string {
  return crypto.createHash("sha256").update(raw, "utf8").digest("hex");
}

export function timingSafeHexDigestEqual(candidateRaw: string, storedHex: string): boolean {
  const candidateBuf = crypto.createHash("sha256").update(candidateRaw, "utf8").digest();
  const storedBuf = Buffer.from(storedHex, "hex");
  if (candidateBuf.byteLength !== storedBuf.byteLength) return false;
  return crypto.timingSafeEqual(candidateBuf, storedBuf);
}

/**
 * Strictly maps narrow IME scopes to Ring-0 ActionDescriptors.
 * NEVER grants filesystem, shell, full-memory, Commit, Authorize, Delegate, Shred, or Export rights.
 */
export function imeScopeToRing0Action(scope: ImeScope): ActionDescriptor {
  switch (scope) {
    case "ime:assist":
      return { right: "ReadPlain", target: "ime:assist", purpose: "ime:assist", worldScope: "real" };
    case "ime:memory:write":
      return { right: "Propose", target: "ime:memory:write", purpose: "ime:memory:write", worldScope: "real" };
    case "ime:voice:transcribe":
      return { right: "Propose", target: "ime:voice:transcribe", purpose: "ime:voice:transcribe", worldScope: "real" };
  }
}

export function assertNarrowImeScopes(rawScopes: readonly string[]): ImeScope[] {
  if (!Array.isArray(rawScopes) || rawScopes.length === 0) {
    throw new ImeScopeCeilingError(["<empty>"]);
  }
  const rejected: string[] = [];
  const deduped: ImeScope[] = [];
  for (const s of rawScopes) {
    if (typeof s !== "string" || !IME_SCOPE_SET.has(s)) {
      rejected.push(String(s));
      continue;
    }
    const parsed = ImeScopeSchema.parse(s);
    if (!deduped.includes(parsed)) deduped.push(parsed);
  }
  if (rejected.length > 0) {
    throw new ImeScopeCeilingError(rejected);
  }
  return deduped;
}

export function mintAttenuatedImeCapToken(params: {
  deviceId: string;
  compartmentId: string;
  scopes: readonly ImeScope[];
  issuedEpoch: number;
  execExpiresBootMs: number;
  kekExpiresBootMs: number;
}): CapToken {
  const imeCeilingCap: CapToken = {
    id: `cap_ime_ceiling_${params.compartmentId}`,
    issuer: "silan:daemon:ime-authority",
    subject: "silan:ime-subsystem",
    compartment: params.compartmentId,
    allowedActions: IME_SCOPES.map(imeScopeToRing0Action),
    issuedEpoch: params.issuedEpoch,
    execExpiresBootMs: params.execExpiresBootMs,
    kekExpiresBootMs: params.kekExpiresBootMs,
    worldScope: "real",
    maxDisclosureBits: 0,
  };

  return attenuateCap(imeCeilingCap, {
    id: `cap_ime_${params.deviceId}_${crypto.randomUUID().slice(0, 8)}`,
    issuer: "silan:ime-subsystem",
    subject: `device:${params.deviceId}`,
    compartment: params.compartmentId,
    allowedActions: params.scopes.map(imeScopeToRing0Action),
    issuedEpoch: params.issuedEpoch,
    execExpiresBootMs: params.execExpiresBootMs,
    kekExpiresBootMs: params.kekExpiresBootMs,
    worldScope: "real",
    maxDisclosureBits: 0,
  });
}

export function mapDeviceRow(row: DeviceSessionRow): ImeDeviceSession {
  return ImeDeviceSessionSchema.parse({
    deviceId: row.device_id,
    deviceLabel: row.device_label,
    jkt: row.jkt,
    scopes: JSON.parse(row.scopes_json) as ImeScope[],
    allowedSpaceIds: parseAllowedSpaceIdsJson(row.allowed_space_ids_json),
    compartmentId: row.compartment_id,
    authorityEpoch: row.authority_epoch,
    createdAtMs: row.created_at_ms,
    lastSeenAtMs: row.last_seen_at_ms,
    accessExpiresAtMs: row.access_expires_at_ms,
    renewalExpiresAtMs: row.renewal_expires_at_ms,
    revoked: row.revoked === 1,
    revokedAtMs: row.revoked_at_ms,
  });
}

function ensureColumn(db: DatabaseSync, table: string, col: string, defSql: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === col)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${defSql}`);
  }
}

export function initImePairingSchema(db: DatabaseSync): void {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA secure_delete = ON;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS ime_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ime_pairing_grants (
      grant_id TEXT PRIMARY KEY,
      token_hash_hex TEXT NOT NULL UNIQUE,
      scopes_json TEXT NOT NULL,
      allowed_space_ids_json TEXT NOT NULL DEFAULT '[]',
      device_label TEXT,
      expires_at_ms INTEGER NOT NULL,
      created_at_ms INTEGER NOT NULL,
      consumed_at_ms INTEGER,
      consumed_by_device_id TEXT
    );

    CREATE TABLE IF NOT EXISTS ime_devices (
      device_id TEXT PRIMARY KEY,
      device_label TEXT NOT NULL,
      jkt TEXT NOT NULL,
      scopes_json TEXT NOT NULL,
      allowed_space_ids_json TEXT NOT NULL DEFAULT '[]',
      compartment_id TEXT NOT NULL UNIQUE,
      authority_epoch INTEGER NOT NULL,
      cap_token_json TEXT NOT NULL,
      access_token_hash_hex TEXT UNIQUE,
      refresh_token_hash_hex TEXT UNIQUE,
      access_expires_at_ms INTEGER NOT NULL,
      renewal_expires_at_ms INTEGER NOT NULL,
      created_at_ms INTEGER NOT NULL,
      last_seen_at_ms INTEGER NOT NULL,
      revoked INTEGER NOT NULL DEFAULT 0,
      revoked_at_ms INTEGER
    );

    CREATE INDEX IF NOT EXISTS idx_ime_devices_jkt ON ime_devices(jkt);
  `);
  ensureColumn(db, "ime_pairing_grants", "allowed_space_ids_json", "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, "ime_devices", "allowed_space_ids_json", "TEXT NOT NULL DEFAULT '[]'");
  db.prepare(`INSERT OR IGNORE INTO ime_meta(key, value) VALUES ('ime_authority_epoch', '1')`).run();
}
