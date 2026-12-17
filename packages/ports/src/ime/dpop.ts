import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { ImeDpopHeaderSchema } from "../../../contracts/src/index.ts";
import { ImeDpopPayloadSchema } from "../../../contracts/src/v03-sovereignty.ts";
import { ImeDpopError } from "./types.ts";
import type { DpopReplayStore, VerifiedDpopProof } from "./types.ts";

export const DEFAULT_DPOP_MAX_SKEW_SEC = 60;
export const DEFAULT_DPOP_MAX_JWT_BYTES = 8_192;
const BASE64URL_STRICT_RX = /^[A-Za-z0-9_-]+$/;
const TRAVERSAL_SEGMENT_RX = /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i;

export function encodeBase64Url(input: Buffer | Uint8Array | string): string {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : Buffer.from(input);
  return buf.toString("base64url");
}

export function decodeBase64UrlStrict(encoded: string, fieldName: string): Buffer {
  if (!encoded || encoded.length > DEFAULT_DPOP_MAX_JWT_BYTES || !BASE64URL_STRICT_RX.test(encoded)) {
    throw new ImeDpopError("dpop_malformed_encoding", `Malformed base64url in DPoP ${fieldName}`);
  }
  // Reject invalid base64url length mod 4 === 1 (impossible valid encoding)
  if (encoded.length % 4 === 1) {
    throw new ImeDpopError("dpop_malformed_encoding", `Invalid base64url length in DPoP ${fieldName}`);
  }
  const decoded = Buffer.from(encoded, "base64url");
  // Enforce canonical encoding (reject non-zero trailing pad bits)
  if (decoded.toString("base64url") !== encoded) {
    throw new ImeDpopError("dpop_non_canonical_encoding", `Non-canonical base64url in DPoP ${fieldName}`);
  }
  return decoded;
}

export function timingSafeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.byteLength !== bufB.byteLength) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Computes RFC 7638 JWK Thumbprint for an EC P-256 public key using exact canonical member ordering.
 */
export function computeEcJwkThumbprint(jwk: { kty: "EC"; crv: "P-256"; x: string; y: string }): string {
  const canonical = JSON.stringify({
    crv: jwk.crv,
    kty: jwk.kty,
    x: jwk.x,
    y: jwk.y,
  });
  return crypto.createHash("sha256").update(canonical, "utf8").digest("base64url");
}

/**
 * Computes RFC 9449 Section 4.2 `ath` (SHA-256 hash of ASCII access token, base64url-encoded).
 */
export function computeAccessTokenHash(accessToken: string): string {
  return crypto.createHash("sha256").update(accessToken, "ascii").digest("base64url");
}

/**
 * Normalizes an expected server HTTP URI to RFC 9449 `htu` form (scheme + normalized host/port + path,
 * strictly without query or fragment).
 */
export function normalizeExpectedHtu(rawUrl: string): string {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    throw new ImeDpopError("dpop_invalid_expected_htu", "Invalid expected HTTP target URI", 500);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new ImeDpopError("dpop_invalid_expected_htu", "Expected URI must use http or https", 500);
  }
  return `${u.origin}${u.pathname}`;
}

/**
 * Validates and normalizes the client-supplied `htu` claim from a DPoP proof.
 * Strictly rejects query strings, fragments, embedded credentials, and path traversal segments.
 */
export function validateAndNormalizeClaimHtu(rawHtu: string): string {
  if (rawHtu.includes("?") || rawHtu.includes("#") || rawHtu.includes("\\")) {
    throw new ImeDpopError("dpop_htu_invalid", "DPoP htu must not contain query, fragment, or backslashes");
  }
  const schemeIdx = rawHtu.indexOf("://");
  if (schemeIdx === -1) {
    throw new ImeDpopError("dpop_htu_invalid", "DPoP htu must be an absolute http(s) URI");
  }
  const afterScheme = rawHtu.slice(schemeIdx + 3);
  const slashIdx = afterScheme.indexOf("/");
  const rawPath = slashIdx === -1 ? "/" : afterScheme.slice(slashIdx);
  if (TRAVERSAL_SEGMENT_RX.test(rawPath)) {
    throw new ImeDpopError("dpop_htu_invalid", "DPoP htu must not contain path traversal segments");
  }

  let parsed: URL;
  try {
    parsed = new URL(rawHtu);
  } catch {
    throw new ImeDpopError("dpop_htu_invalid", "DPoP htu is not a valid URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ImeDpopError("dpop_htu_invalid", "DPoP htu scheme must be http or https");
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new ImeDpopError("dpop_htu_invalid", "DPoP htu must not contain userinfo credentials");
  }
  if (parsed.search !== "" || parsed.hash !== "") {
    throw new ImeDpopError("dpop_htu_invalid", "DPoP htu must omit query and fragment");
  }
  return `${parsed.origin}${parsed.pathname}`;
}

/**
 * Converts an ASN.1 DER-encoded ECDSA P-256 signature (e.g. AndroidKeyStore SHA256withECDSA)
 * into a 64-byte IEEE P1363 (R || S) compact signature required by RFC 7518 / RFC 9449 ES256.
 */
export function derToP1363(derSig: Buffer | Uint8Array): Buffer {
  const der = Buffer.from(derSig);
  if (der.byteLength < 8 || der[0] !== 0x30) {
    throw new ImeDpopError("dpop_invalid_der", "Invalid ASN.1 DER ECDSA sequence");
  }
  let offset = 1;
  let seqLen = der[offset++];
  if (seqLen & 0x80) {
    const lenBytes = seqLen & 0x7f;
    if (lenBytes !== 1 || offset >= der.byteLength) {
      throw new ImeDpopError("dpop_invalid_der", "Unsupported DER length encoding");
    }
    seqLen = der[offset++];
  }
  if (offset + seqLen !== der.byteLength) {
    throw new ImeDpopError("dpop_invalid_der", "DER sequence length mismatch");
  }

  const readInt = (): Buffer => {
    if (offset >= der.byteLength || der[offset++] !== 0x02) {
      throw new ImeDpopError("dpop_invalid_der", "Expected ASN.1 INTEGER in DER ECDSA signature");
    }
    if (offset >= der.byteLength) {
      throw new ImeDpopError("dpop_invalid_der", "Truncated ASN.1 INTEGER length");
    }
    const len = der[offset++];
    if (len === 0 || offset + len > der.byteLength) {
      throw new ImeDpopError("dpop_invalid_der", "Invalid ASN.1 INTEGER length");
    }
    let slice = der.subarray(offset, offset + len);
    offset += len;
    // Strip single leading 0x00 sign pad byte if present
    while (slice.byteLength > 32 && slice[0] === 0x00) {
      slice = slice.subarray(1);
    }
    if (slice.byteLength > 32) {
      throw new ImeDpopError("dpop_invalid_der", "ECDSA coordinate exceeds 32 bytes for P-256");
    }
    const out = Buffer.alloc(32, 0);
    slice.copy(out, 32 - slice.byteLength);
    return out;
  };

  const r = readInt();
  const s = readInt();
  if (offset !== der.byteLength) {
    throw new ImeDpopError("dpop_invalid_der", "Trailing bytes in DER ECDSA signature");
  }
  return Buffer.concat([r, s]);
}

function isAllZero(buf: Uint8Array): boolean {
  for (let i = 0; i < buf.byteLength; i++) {
    if (buf[i] !== 0) return false;
  }
  return true;
}

function parseJsonObjectStrict(buf: Buffer, fieldName: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(buf.toString("utf8"));
  } catch {
    throw new ImeDpopError("dpop_invalid_json", `Invalid JSON in DPoP ${fieldName}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ImeDpopError("dpop_invalid_json", `DPoP ${fieldName} must be a JSON object`);
  }
  return parsed as Record<string, unknown>;
}

/**
 * Bounded in-memory DPoP `jti` replay cache with automatic expiry eviction.
 */
export class InMemoryDpopReplayStore implements DpopReplayStore {
  private readonly entries = new Map<string, number>();
  private readonly maxEntries: number;

  constructor(maxEntries = 50_000) {
    this.maxEntries = Math.max(100, Math.floor(maxEntries));
  }

  claim(jtiKey: string, expiresAtMs: number, nowMs: number): boolean {
    const existingExp = this.entries.get(jtiKey);
    if (existingExp !== undefined && existingExp > nowMs) {
      return false;
    }
    if (this.entries.size >= this.maxEntries) {
      this.prune(nowMs);
      if (this.entries.size >= this.maxEntries) {
        // Fail closed: never evict unexpired jti entries, which would reopen a replay window.
        throw new ImeDpopError("dpop_replay_cache_full", "DPoP replay cache capacity reached; retry shortly", 503);
      }
    }
    this.entries.set(jtiKey, expiresAtMs);
    return true;
  }

  prune(nowMs: number): number {
    let removed = 0;
    for (const [key, exp] of this.entries.entries()) {
      if (exp <= nowMs) {
        this.entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }
}

/**
 * Persistent SQLite DPoP `jti` replay cache surviving daemon restarts.
 */
export class SqliteDpopReplayStore implements DpopReplayStore {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS ime_dpop_jti_cache (
        jti_key TEXT PRIMARY KEY,
        expires_at_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ime_dpop_jti_exp ON ime_dpop_jti_cache(expires_at_ms);
    `);
  }

  claim(jtiKey: string, expiresAtMs: number, nowMs: number): boolean {
    this.db.prepare(`DELETE FROM ime_dpop_jti_cache WHERE expires_at_ms <= ?`).run(nowMs);
    const res = this.db
      .prepare(`INSERT OR IGNORE INTO ime_dpop_jti_cache(jti_key, expires_at_ms) VALUES (?, ?)`)
      .run(jtiKey, expiresAtMs);
    return Number(res.changes) === 1;
  }

  prune(nowMs: number): number {
    const res = this.db.prepare(`DELETE FROM ime_dpop_jti_cache WHERE expires_at_ms <= ?`).run(nowMs);
    return Number(res.changes);
  }
}

export interface VerifyDpopProofParams {
  dpopJwt: string;
  expectedMethod: string;
  expectedUrl: string;
  /** Required on resource API calls; triggers mandatory RFC 9449 `ath` verification. */
  expectedAccessToken?: string;
  /** Optional replay cache; strongly recommended for production verification. */
  replayStore?: DpopReplayStore;
  maxClockSkewSec?: number;
  nowMs?: number;
}

/**
 * Full RFC 9449 ES256 P-256 DPoP verifier implemented purely with node:crypto:
 * - typ === "dpop+jwt", alg === "ES256"
 * - Valid P-256 curve point JWK (32B x, 32B y, verified by OpenSSL EC key import)
 * - Strict 64-byte IEEE P1363 compact ECDSA signature verification
 * - htm method match, normalized htu URI match (no query/fragment/traversal bypass)
 * - iat freshness window (±60s default)
 * - ath SHA-256 access-token binding when expectedAccessToken is supplied
 * - Single-use jti replay cache (recorded ONLY after signature & claim checks pass)
 */
export function verifyDpopProof(params: VerifyDpopProofParams): VerifiedDpopProof {
  const jwt = typeof params.dpopJwt === "string" ? params.dpopJwt.trim() : "";
  if (!jwt || jwt.length > DEFAULT_DPOP_MAX_JWT_BYTES) {
    throw new ImeDpopError("dpop_missing_or_oversize", "Missing or oversized DPoP proof JWT");
  }

  const parts = jwt.split(".");
  if (parts.length !== 3) {
    throw new ImeDpopError("dpop_malformed_jwt", "DPoP proof must have exactly 3 JWS segments");
  }
  const [headerB64, payloadB64, sigB64] = parts;

  // 1. Parse & validate header + embedded P-256 public JWK
  const headerRaw = parseJsonObjectStrict(decodeBase64UrlStrict(headerB64, "header"), "header");
  const headerParsed = ImeDpopHeaderSchema.safeParse(headerRaw);
  if (!headerParsed.success) {
    throw new ImeDpopError("dpop_invalid_header", "DPoP header failed ES256 P-256 dpop+jwt schema validation");
  }
  const { jwk } = headerParsed.data;
  const xBuf = decodeBase64UrlStrict(jwk.x, "jwk.x");
  const yBuf = decodeBase64UrlStrict(jwk.y, "jwk.y");
  if (xBuf.byteLength !== 32 || yBuf.byteLength !== 32) {
    throw new ImeDpopError("dpop_invalid_jwk", "P-256 JWK coordinates x and y must each be 32 bytes");
  }

  let publicKey: crypto.KeyObject;
  try {
    publicKey = crypto.createPublicKey({
      key: { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y },
      format: "jwk",
    });
  } catch {
    throw new ImeDpopError("dpop_invalid_jwk", "DPoP JWK is not a valid point on the P-256 curve");
  }
  if (publicKey.asymmetricKeyType !== "ec" || publicKey.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
    throw new ImeDpopError("dpop_invalid_jwk", "DPoP JWK key type must be EC prime256v1 (P-256)");
  }

  // 2. Parse & validate payload claims
  const payloadRaw = parseJsonObjectStrict(decodeBase64UrlStrict(payloadB64, "payload"), "payload");
  const payloadParsed = ImeDpopPayloadSchema.safeParse(payloadRaw);
  if (!payloadParsed.success) {
    throw new ImeDpopError("dpop_invalid_payload", "DPoP payload failed RFC 9449 claim validation");
  }
  const payload = payloadParsed.data;

  // 3. Validate htm & normalized htu
  const expectedMethod = params.expectedMethod.trim().toUpperCase();
  if (payload.htm !== expectedMethod) {
    throw new ImeDpopError("dpop_htm_mismatch", `DPoP htm '${payload.htm}' does not match '${expectedMethod}'`);
  }
  const normalizedClaimHtu = validateAndNormalizeClaimHtu(payload.htu);
  const normalizedExpectedHtu = normalizeExpectedHtu(params.expectedUrl);
  if (normalizedClaimHtu !== normalizedExpectedHtu) {
    throw new ImeDpopError("dpop_htu_mismatch", "DPoP htu does not match target endpoint URI");
  }

  // 4. Validate iat freshness window (±60s default)
  const nowMs = params.nowMs ?? Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const maxSkewSec = params.maxClockSkewSec ?? DEFAULT_DPOP_MAX_SKEW_SEC;
  if (Math.abs(nowSec - payload.iat) > maxSkewSec) {
    throw new ImeDpopError("dpop_iat_out_of_window", "DPoP proof iat timestamp is outside allowed clock skew window");
  }

  // 5. Validate ath (access-token binding)
  if (params.expectedAccessToken !== undefined) {
    if (!payload.ath) {
      throw new ImeDpopError("dpop_ath_missing", "DPoP ath claim is required when presenting an access token");
    }
    const expectedAth = computeAccessTokenHash(params.expectedAccessToken);
    if (!timingSafeEqualString(payload.ath, expectedAth)) {
      throw new ImeDpopError("dpop_ath_mismatch", "DPoP ath does not match SHA-256 hash of presented access token");
    }
  } else if (payload.ath !== undefined) {
    throw new ImeDpopError("dpop_unexpected_ath", "DPoP ath claim must not be present without an access token");
  }

  // 6. Verify strict 64-byte IEEE P1363 compact ECDSA signature
  const sigBuf = decodeBase64UrlStrict(sigB64, "signature");
  if (sigBuf.byteLength !== 64) {
    throw new ImeDpopError(
      "dpop_invalid_signature_length",
      `ES256 IEEE P1363 signature must be 64 bytes (got ${sigBuf.byteLength})`,
    );
  }
  if (isAllZero(sigBuf.subarray(0, 32)) || isAllZero(sigBuf.subarray(32, 64))) {
    throw new ImeDpopError("dpop_invalid_signature", "ES256 signature coordinates must be non-zero");
  }

  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, "ascii");
  const sigOk = crypto.verify("sha256", signingInput, { key: publicKey, dsaEncoding: "ieee-p1363" }, sigBuf);
  if (!sigOk) {
    throw new ImeDpopError("dpop_signature_invalid", "DPoP ES256 signature verification failed");
  }

  // 7. Compute RFC 7638 JWK thumbprint & atomically record single-use jti (ONLY after signature passes)
  const jkt = computeEcJwkThumbprint(jwk);
  if (params.replayStore) {
    const replayKey = `${jkt}:${payload.jti}`;
    const replayExpiresAtMs = Math.max(nowMs, (payload.iat + maxSkewSec) * 1000) + 60_000;
    const claimed = params.replayStore.claim(replayKey, replayExpiresAtMs, nowMs);
    if (!claimed) {
      throw new ImeDpopError("dpop_jti_replayed", "DPoP proof jti has already been used");
    }
  }

  return {
    jti: payload.jti,
    htm: payload.htm,
    htu: normalizedClaimHtu,
    iat: payload.iat,
    ath: payload.ath,
    jkt,
    jwk,
  };
}

/**
 * Signs an RFC 9449 ES256 P-256 DPoP proof JWT with IEEE P1363 64-byte compact signature.
 * Useful for client libraries, CLI pairing, and cryptographic security tests.
 */
export function createDpopProof(params: {
  privateKey: crypto.KeyObject;
  publicKey?: crypto.KeyObject;
  htm: string;
  htu: string;
  jti?: string;
  iat?: number;
  accessToken?: string;
  /** Optional flag to sign in DER and convert via derToP1363 (mirrors AndroidKeyStore path). */
  viaDerConversion?: boolean;
}): string {
  const pubKey = params.publicKey ?? crypto.createPublicKey(params.privateKey);
  const exported = pubKey.export({ format: "jwk" }) as { kty?: string; crv?: string; x?: string; y?: string };
  if (exported.kty !== "EC" || exported.crv !== "P-256" || !exported.x || !exported.y) {
    throw new ImeDpopError("dpop_invalid_key", "Signing key must be an EC P-256 key pair");
  }

  const header = {
    alg: "ES256",
    typ: "dpop+jwt",
    jwk: {
      kty: "EC",
      crv: "P-256",
      x: exported.x,
      y: exported.y,
    },
  };
  const payload: Record<string, unknown> = {
    jti: params.jti ?? crypto.randomUUID(),
    htm: params.htm.trim().toUpperCase(),
    htu: params.htu,
    iat: params.iat ?? Math.floor(Date.now() / 1000),
  };
  if (params.accessToken !== undefined) {
    payload.ath = computeAccessTokenHash(params.accessToken);
  }

  const headerB64 = encodeBase64Url(JSON.stringify(header));
  const payloadB64 = encodeBase64Url(JSON.stringify(payload));
  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, "ascii");

  const sigBuf = params.viaDerConversion
    ? derToP1363(crypto.sign("sha256", signingInput, { key: params.privateKey, dsaEncoding: "der" }))
    : crypto.sign("sha256", signingInput, { key: params.privateKey, dsaEncoding: "ieee-p1363" });

  return `${headerB64}.${payloadB64}.${encodeBase64Url(sigBuf)}`;
}
