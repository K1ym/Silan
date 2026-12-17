import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { CapToken, Microkernel } from "../../../kernel/src/index.ts";
import { capAllows } from "../../../kernel/src/index.ts";
import type { ImeScope } from "../../../contracts/src/index.ts";
import { IME_SCOPES, ImePairUrlSchema } from "../../../contracts/src/index.ts";
import type {
  ImeDeviceSession,
  ImeDpopTokenResponse,
  ImePairingGrantRequest,
  ImePairingGrantResponse,
} from "../../../contracts/src/v03-sovereignty.ts";
import {
  ImeDpopTokenResponseSchema,
  ImePairingGrantRequestSchema,
  ImePairingGrantResponseSchema,
} from "../../../contracts/src/v03-sovereignty.ts";
import {
  SqliteDpopReplayStore,
  timingSafeEqualString,
  verifyDpopProof,
} from "./dpop.ts";
import {
  assertNarrowImeScopes,
  imeScopeToRing0Action,
  initImePairingSchema,
  mapDeviceRow,
  mintAttenuatedImeCapToken,
  normalizeAllowedSpaceIds,
  parseAllowedSpaceIdsJson,
  sha256Hex,
  timingSafeHexDigestEqual,
} from "./pairing-helpers.ts";
import type { DeviceSessionRow, PairingGrantRow } from "./pairing-helpers.ts";
import { ImeAuthError, ImePairingError, ImeScopeCeilingError } from "./types.ts";
import type { DpopReplayStore, ImeAuthContext } from "./types.ts";

export { assertNarrowImeScopes, imeScopeToRing0Action } from "./pairing-helpers.ts";

export const DEFAULT_PAIRING_TTL_MS = 5 * 60 * 1000;
export const ACCESS_TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour
export const ROLLING_RENEWAL_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export interface ImePairingServiceOptions {
  db?: DatabaseSync;
  dbPath?: string;
  /** Optional Ring-0 Microkernel for CapToken epoch & boot-clock binding. */
  kernel?: Microkernel;
  replayStore?: DpopReplayStore;
  nowMs?: () => number;
  bootNowMs?: () => number;
  accessTokenTtlMs?: number;
  rollingRenewalTtlMs?: number;
  maxClockSkewSec?: number;
}

/**
 * Narrow-scope silan-ime M5 pairing grant store, RFC 9449 DPoP token issuer,
 * 30-day rolling renewal manager, and dedicated IME authority_epoch revocation gate.
 */
export class ImePairingService {
  private readonly db: DatabaseSync;
  private readonly ownsDb: boolean;
  private readonly kernel?: Microkernel;
  private readonly replayStore: DpopReplayStore;
  private readonly nowMs: () => number;
  private readonly bootNowMs: () => number;
  private readonly accessTokenTtlMs: number;
  private readonly rollingRenewalTtlMs: number;
  private readonly maxClockSkewSec: number;
  private closed = false;

  constructor(opts: ImePairingServiceOptions = {}) {
    if (opts.db && opts.dbPath) {
      throw new Error("ImePairingService: provide either db or dbPath, not both");
    }
    this.ownsDb = !opts.db;
    this.db = opts.db ?? new DatabaseSync(opts.dbPath ?? ":memory:");
    this.kernel = opts.kernel;
    this.nowMs = opts.nowMs ?? (() => opts.kernel?.clock.wallNowMs() ?? Date.now());
    this.bootNowMs = opts.bootNowMs ?? (() => opts.kernel?.clock.bootNowMs() ?? this.nowMs());
    this.accessTokenTtlMs = opts.accessTokenTtlMs ?? ACCESS_TOKEN_TTL_MS;
    this.rollingRenewalTtlMs = opts.rollingRenewalTtlMs ?? ROLLING_RENEWAL_TTL_MS;
    this.maxClockSkewSec = opts.maxClockSkewSec ?? 60;
    initImePairingSchema(this.db);
    this.replayStore = opts.replayStore ?? new SqliteDpopReplayStore(this.db);
  }

  getDatabase(): DatabaseSync {
    return this.db;
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("ImePairingServiceClosed");
  }

  /** Dedicated IME-wide revocation epoch (isolated from routine Ring-0 mandate/deliberation flips). */
  getImeAuthorityEpoch(): number {
    this.assertOpen();
    const row = this.db
      .prepare(`SELECT value FROM ime_meta WHERE key = 'ime_authority_epoch'`)
      .get() as { value: string } | undefined;
    const parsed = row ? Number(row.value) : 1;
    return Number.isInteger(parsed) && parsed >= 1 ? parsed : 1;
  }

  private currentKernelEpoch(): number {
    return Math.max(1, this.kernel?.getAuthorityEpoch() ?? 1);
  }

  createPairingGrant(rawReq: {
    origin: string;
    scopes?: readonly string[];
    allowedSpaceIds?: readonly string[];
    deviceLabel?: string;
    ttlMs?: number;
  }): ImePairingGrantResponse & { oneTimeToken: string } {
    this.assertOpen();
    const rawScopes = rawReq.scopes ?? [...IME_SCOPES];
    const validatedScopes = assertNarrowImeScopes(rawScopes);
    const parsed: ImePairingGrantRequest = ImePairingGrantRequestSchema.parse({
      origin: rawReq.origin,
      scopes: validatedScopes,
      allowedSpaceIds: normalizeAllowedSpaceIds(rawReq.allowedSpaceIds),
      deviceLabel: rawReq.deviceLabel,
      ttlMs: rawReq.ttlMs,
    });

    const now = this.nowMs();
    const ttlMs = parsed.ttlMs ?? DEFAULT_PAIRING_TTL_MS;
    const grantId = `imeg_${crypto.randomUUID()}`;
    const oneTimeToken = crypto.randomBytes(32).toString("base64url");
    const tokenHashHex = sha256Hex(oneTimeToken);
    const cleanOrigin = new URL(parsed.origin).origin;
    const pairUrl = ImePairUrlSchema.parse(`${cleanOrigin}/pair#token=${oneTimeToken}`);

    this.db
      .prepare(
        `INSERT INTO ime_pairing_grants(
           grant_id, token_hash_hex, scopes_json, allowed_space_ids_json, device_label, expires_at_ms, created_at_ms, consumed_at_ms, consumed_by_device_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
      )
      .run(
        grantId,
        tokenHashHex,
        JSON.stringify(parsed.scopes),
        JSON.stringify(parsed.allowedSpaceIds),
        parsed.deviceLabel ?? null,
        now + ttlMs,
        now,
      );

    const response = ImePairingGrantResponseSchema.parse({
      grantId,
      pairUrl,
      scopes: parsed.scopes,
      allowedSpaceIds: parsed.allowedSpaceIds,
      ...(parsed.deviceLabel ? { deviceLabel: parsed.deviceLabel } : {}),
      expiresAtMs: now + ttlMs,
      createdAtMs: now,
    });
    return { ...response, oneTimeToken };
  }

  exchangePairingToken(params: {
    pairingToken: string;
    dpopProof: string;
    method: string;
    url: string;
    deviceLabel?: string;
    requestedScopes?: readonly string[];
  }): ImeDpopTokenResponse {
    this.assertOpen();
    const now = this.nowMs();
    const bootNow = this.bootNowMs();

    const narrowRequested =
      params.requestedScopes !== undefined ? assertNarrowImeScopes(params.requestedScopes) : undefined;

    const dpop = verifyDpopProof({
      dpopJwt: params.dpopProof,
      expectedMethod: params.method,
      expectedUrl: params.url,
      replayStore: this.replayStore,
      maxClockSkewSec: this.maxClockSkewSec,
      nowMs: now,
    });

    if (typeof params.pairingToken !== "string" || params.pairingToken.length < 16 || params.pairingToken.length > 256) {
      throw new ImePairingError("pairing_token_invalid", "Pairing token is invalid or malformed", 401);
    }

    const tokenHashHex = sha256Hex(params.pairingToken);

    this.db.exec("BEGIN IMMEDIATE");
    try {
      const grant = this.db
        .prepare(`SELECT * FROM ime_pairing_grants WHERE token_hash_hex = ?`)
        .get(tokenHashHex) as PairingGrantRow | undefined;

      if (!grant || !timingSafeHexDigestEqual(params.pairingToken, grant.token_hash_hex)) {
        throw new ImePairingError("pairing_token_invalid", "Pairing token is invalid", 401);
      }
      if (grant.consumed_at_ms !== null) {
        throw new ImePairingError("pairing_token_consumed", "Pairing token has already been used", 401);
      }
      if (now >= grant.expires_at_ms) {
        throw new ImePairingError("pairing_token_expired", "Pairing token has expired", 401);
      }

      const grantScopes = assertNarrowImeScopes(JSON.parse(grant.scopes_json) as string[]);
      let effectiveScopes = grantScopes;
      if (narrowRequested) {
        const disallowed = narrowRequested.filter((s) => !grantScopes.includes(s));
        if (disallowed.length > 0) {
          throw new ImeScopeCeilingError(disallowed);
        }
        effectiveScopes = narrowRequested;
      }

      const deviceId = `imedev_${crypto.randomUUID()}`;
      const compartmentId = `cmp_ime_${deviceId}`;
      const deviceLabel = (params.deviceLabel?.trim() || grant.device_label || "Silan IME Android").slice(0, 128);

      const consumed = this.db
        .prepare(
          `UPDATE ime_pairing_grants
           SET consumed_at_ms = ?, consumed_by_device_id = ?
           WHERE grant_id = ? AND consumed_at_ms IS NULL AND expires_at_ms > ?`,
        )
        .run(now, deviceId, grant.grant_id, now);
      if (Number(consumed.changes) !== 1) {
        throw new ImePairingError("pairing_token_consumed", "Pairing token was already consumed concurrently", 401);
      }

      const imeEpoch = this.getImeAuthorityEpoch();
      const capEpoch = Math.max(imeEpoch, this.currentKernelEpoch());
      const accessToken = `slime_at_${crypto.randomBytes(32).toString("base64url")}`;
      const refreshToken = `slime_rt_${crypto.randomBytes(32).toString("base64url")}`;
      const accessExpiresAtMs = now + this.accessTokenTtlMs;
      const renewalExpiresAtMs = now + this.rollingRenewalTtlMs;

      const capToken = mintAttenuatedImeCapToken({
        deviceId,
        compartmentId,
        scopes: effectiveScopes,
        issuedEpoch: capEpoch,
        execExpiresBootMs: bootNow + this.accessTokenTtlMs,
        kekExpiresBootMs: bootNow + this.rollingRenewalTtlMs,
      });

      const grantAllowedSpaces = parseAllowedSpaceIdsJson(grant.allowed_space_ids_json);
      const response = ImeDpopTokenResponseSchema.parse({
        tokenType: "DPoP",
        accessToken,
        refreshToken,
        expiresInSec: Math.floor(this.accessTokenTtlMs / 1000),
        accessExpiresAtMs,
        renewalExpiresAtMs,
        scope: effectiveScopes.join(" "),
        scopes: effectiveScopes,
        allowedSpaceIds: grantAllowedSpaces,
        deviceId,
        compartmentId,
        authorityEpoch: imeEpoch,
        jkt: dpop.jkt,
      });

      this.db
        .prepare(
          `INSERT INTO ime_devices(
             device_id, device_label, jkt, scopes_json, allowed_space_ids_json, compartment_id, authority_epoch,
             cap_token_json, access_token_hash_hex, refresh_token_hash_hex,
             access_expires_at_ms, renewal_expires_at_ms, created_at_ms, last_seen_at_ms, revoked, revoked_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL)`,
        )
        .run(
          deviceId,
          deviceLabel,
          dpop.jkt,
          JSON.stringify(effectiveScopes),
          JSON.stringify(grantAllowedSpaces),
          compartmentId,
          imeEpoch,
          JSON.stringify(capToken),
          sha256Hex(accessToken),
          sha256Hex(refreshToken),
          accessExpiresAtMs,
          renewalExpiresAtMs,
          now,
          now,
        );

      this.db.exec("COMMIT");
      return response;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  /**
   * 30-day rolling renewal: requires valid DPoP proof signed by the bound P-256 key (`jkt`),
   * non-revoked session, valid dedicated IME epoch, and unexpired rolling window.
   * Routine global Ring-0 mandate/deliberation epoch bumps cut off old 1h access tokens,
   * while renewal cleanly re-mints an attenuated CapToken at the latest global epoch.
   */
  renewDpopSession(params: {
    refreshToken: string;
    dpopProof: string;
    method: string;
    url: string;
  }): ImeDpopTokenResponse {
    this.assertOpen();
    const now = this.nowMs();
    const bootNow = this.bootNowMs();

    const dpop = verifyDpopProof({
      dpopJwt: params.dpopProof,
      expectedMethod: params.method,
      expectedUrl: params.url,
      replayStore: this.replayStore,
      maxClockSkewSec: this.maxClockSkewSec,
      nowMs: now,
    });

    if (typeof params.refreshToken !== "string" || params.refreshToken.length < 32) {
      throw new ImeAuthError("refresh_token_invalid", "Refresh token is invalid");
    }
    const refreshHashHex = sha256Hex(params.refreshToken);

    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db
        .prepare(`SELECT * FROM ime_devices WHERE refresh_token_hash_hex = ?`)
        .get(refreshHashHex) as DeviceSessionRow | undefined;

      if (!row || !row.refresh_token_hash_hex || !timingSafeHexDigestEqual(params.refreshToken, row.refresh_token_hash_hex)) {
        throw new ImeAuthError("refresh_token_invalid", "Refresh token is invalid or has been rotated");
      }
      if (row.revoked === 1) {
        throw new ImeAuthError("device_revoked", "Device session has been revoked; renewal denied");
      }
      if (!timingSafeEqualString(dpop.jkt, row.jkt)) {
        throw new ImeAuthError("dpop_jkt_mismatch", "DPoP key thumbprint does not match bound device key");
      }
      if (now > row.renewal_expires_at_ms) {
        throw new ImeAuthError("renewal_window_expired", "30-day rolling renewal window expired; re-pair required");
      }

      const currentImeEpoch = this.getImeAuthorityEpoch();
      if (row.authority_epoch < currentImeEpoch) {
        throw new ImeAuthError("ime_epoch_revoked", "IME authority epoch was revoked; re-pair required");
      }

      const scopes = assertNarrowImeScopes(JSON.parse(row.scopes_json) as string[]);
      const nextAccessToken = `slime_at_${crypto.randomBytes(32).toString("base64url")}`;
      const nextRefreshToken = `slime_rt_${crypto.randomBytes(32).toString("base64url")}`;
      const accessExpiresAtMs = now + this.accessTokenTtlMs;
      const renewalExpiresAtMs = now + this.rollingRenewalTtlMs;
      const capEpoch = Math.max(row.authority_epoch, currentImeEpoch, this.currentKernelEpoch());

      const nextCapToken = mintAttenuatedImeCapToken({
        deviceId: row.device_id,
        compartmentId: row.compartment_id,
        scopes,
        issuedEpoch: capEpoch,
        execExpiresBootMs: bootNow + this.accessTokenTtlMs,
        kekExpiresBootMs: bootNow + this.rollingRenewalTtlMs,
      });

      const response = ImeDpopTokenResponseSchema.parse({
        tokenType: "DPoP",
        accessToken: nextAccessToken,
        refreshToken: nextRefreshToken,
        expiresInSec: Math.floor(this.accessTokenTtlMs / 1000),
        accessExpiresAtMs,
        renewalExpiresAtMs,
        scope: scopes.join(" "),
        scopes,
        allowedSpaceIds: parseAllowedSpaceIdsJson(row.allowed_space_ids_json),
        deviceId: row.device_id,
        compartmentId: row.compartment_id,
        authorityEpoch: row.authority_epoch,
        jkt: row.jkt,
      });

      this.db
        .prepare(
          `UPDATE ime_devices
           SET cap_token_json = ?, access_token_hash_hex = ?, refresh_token_hash_hex = ?,
               access_expires_at_ms = ?, renewal_expires_at_ms = ?, last_seen_at_ms = ?
           WHERE device_id = ? AND revoked = 0`,
        )
        .run(
          JSON.stringify(nextCapToken),
          sha256Hex(nextAccessToken),
          sha256Hex(nextRefreshToken),
          accessExpiresAtMs,
          renewalExpiresAtMs,
          now,
          row.device_id,
        );

      this.db.exec("COMMIT");
      return response;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  /**
   * Authenticates an IME resource request via `Authorization: DPoP <accessToken>` + RFC 9449 proof,
   * validating `ath`, `jkt`, 1h TTL, narrow scope, dedicated IME epoch, and Ring-0 `capAllows`.
   */
  verifyDpopAccess(params: {
    authorizationHeader: string;
    dpopProof: string;
    method: string;
    url: string;
    requiredScope?: ImeScope;
  }): ImeAuthContext {
    this.assertOpen();
    const now = this.nowMs();
    const bootNow = this.bootNowMs();

    const authHeader = typeof params.authorizationHeader === "string" ? params.authorizationHeader.trim() : "";
    const match = /^DPoP\s+([A-Za-z0-9._-]{32,256})$/.exec(authHeader);
    if (!match) {
      throw new ImeAuthError("invalid_authorization_header", "Expected 'Authorization: DPoP <accessToken>'");
    }
    const accessToken = match[1];

    const dpop = verifyDpopProof({
      dpopJwt: params.dpopProof,
      expectedMethod: params.method,
      expectedUrl: params.url,
      expectedAccessToken: accessToken,
      replayStore: this.replayStore,
      maxClockSkewSec: this.maxClockSkewSec,
      nowMs: now,
    });

    const accessHashHex = sha256Hex(accessToken);
    const row = this.db
      .prepare(`SELECT * FROM ime_devices WHERE access_token_hash_hex = ?`)
      .get(accessHashHex) as DeviceSessionRow | undefined;

    if (!row || !row.access_token_hash_hex || !timingSafeHexDigestEqual(accessToken, row.access_token_hash_hex)) {
      throw new ImeAuthError("access_token_invalid", "DPoP access token is invalid");
    }
    if (row.revoked === 1) {
      throw new ImeAuthError("device_revoked", "Device session has been revoked");
    }
    if (!timingSafeEqualString(dpop.jkt, row.jkt)) {
      throw new ImeAuthError("dpop_jkt_mismatch", "DPoP proof key does not match token-bound JWK thumbprint");
    }
    if (now > row.access_expires_at_ms) {
      throw new ImeAuthError("access_token_expired", "DPoP access token has expired");
    }

    const currentImeEpoch = this.getImeAuthorityEpoch();
    if (row.authority_epoch < currentImeEpoch) {
      throw new ImeAuthError("ime_epoch_revoked", "IME authority epoch has been revoked");
    }

    const scopes = assertNarrowImeScopes(JSON.parse(row.scopes_json) as string[]);
    const capToken = JSON.parse(row.cap_token_json) as CapToken;
    const effectiveCapEpoch = Math.max(row.authority_epoch, currentImeEpoch, this.currentKernelEpoch());

    if (params.requiredScope) {
      if (!scopes.includes(params.requiredScope)) {
        throw new ImeAuthError("insufficient_scope", `Device lacks required scope '${params.requiredScope}'`, 403);
      }
      const action = imeScopeToRing0Action(params.requiredScope);
      if (!capAllows(capToken, action, bootNow, effectiveCapEpoch)) {
        throw new ImeAuthError("ring0_capability_denied", "Ring-0 attenuated CapToken denied this IME action", 403);
      }
    } else if (capToken.issuedEpoch < effectiveCapEpoch || bootNow > capToken.execExpiresBootMs) {
      throw new ImeAuthError("ring0_capability_expired", "Ring-0 attenuated CapToken expired or superseded", 401);
    }

    this.db.prepare(`UPDATE ime_devices SET last_seen_at_ms = ? WHERE device_id = ?`).run(now, row.device_id);

    return {
      deviceId: row.device_id,
      deviceLabel: row.device_label,
      compartmentId: row.compartment_id,
      scopes,
      allowedSpaceIds: parseAllowedSpaceIdsJson(row.allowed_space_ids_json),
      authorityEpoch: row.authority_epoch,
      jkt: row.jkt,
      capToken,
    };
  }

  /**
   * Instant single-device revocation: advances device authority_epoch, clears active token hashes,
   * and immediately blocks both in-flight access tokens and 30-day refresh renewals.
   * Global kernel epoch bump requires explicit `signedByHumanPort: true`.
   */
  revokeDeviceSession(
    deviceId: string,
    opts?: { bumpGlobalKernelEpoch?: boolean; signedByHumanPort?: boolean },
  ): { deviceId: string; revoked: boolean; revokedEpoch: number; compartmentId: string } {
    this.assertOpen();
    const now = this.nowMs();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db.prepare(`SELECT * FROM ime_devices WHERE device_id = ?`).get(deviceId) as
        | DeviceSessionRow
        | undefined;
      if (!row) {
        throw new ImePairingError("device_not_found", `Unknown IME device '${deviceId}'`, 404);
      }
      let nextEpoch = Math.max(row.authority_epoch, this.getImeAuthorityEpoch()) + 1;
      if (opts?.bumpGlobalKernelEpoch && this.kernel) {
        if (opts.signedByHumanPort !== true) {
          throw new ImeAuthError(
            "human_port_required",
            "Global Ring-0 authority_epoch mutation requires signedByHumanPort: true",
            403,
          );
        }
        nextEpoch = Math.max(nextEpoch, this.kernel.bumpAuthorityEpoch(true));
      }
      this.db
        .prepare(
          `UPDATE ime_devices
           SET revoked = 1, revoked_at_ms = ?, authority_epoch = ?,
               access_token_hash_hex = NULL, refresh_token_hash_hex = NULL
           WHERE device_id = ?`,
        )
        .run(now, nextEpoch, deviceId);
      this.db.exec("COMMIT");
      return {
        deviceId,
        revoked: true,
        revokedEpoch: nextEpoch,
        compartmentId: row.compartment_id,
      };
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  /** Advances the dedicated IME-wide epoch and revokes all active IME devices immediately. */
  revokeAllImeDevices(): { revokedCount: number; newImeEpoch: number } {
    this.assertOpen();
    const now = this.nowMs();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const nextEpoch = this.getImeAuthorityEpoch() + 1;
      this.db.prepare(`INSERT OR REPLACE INTO ime_meta(key, value) VALUES ('ime_authority_epoch', ?)`).run(String(nextEpoch));
      const res = this.db
        .prepare(
          `UPDATE ime_devices
           SET revoked = 1, revoked_at_ms = ?, access_token_hash_hex = NULL, refresh_token_hash_hex = NULL
           WHERE revoked = 0`,
        )
        .run(now);
      this.db.exec("COMMIT");
      return { revokedCount: Number(res.changes), newImeEpoch: nextEpoch };
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  getDeviceSession(deviceId: string): ImeDeviceSession | null {
    this.assertOpen();
    const row = this.db.prepare(`SELECT * FROM ime_devices WHERE device_id = ?`).get(deviceId) as
      | DeviceSessionRow
      | undefined;
    return row ? mapDeviceRow(row) : null;
  }

  listDeviceSessions(opts?: { includeRevoked?: boolean }): ImeDeviceSession[] {
    this.assertOpen();
    const sql = opts?.includeRevoked
      ? `SELECT * FROM ime_devices ORDER BY created_at_ms ASC`
      : `SELECT * FROM ime_devices WHERE revoked = 0 ORDER BY created_at_ms ASC`;
    const rows = this.db.prepare(sql).all() as unknown as DeviceSessionRow[];
    return rows.map(mapDeviceRow);
  }

  close(): void {
    if (this.closed) return;
    if (this.ownsDb) this.db.close();
    this.closed = true;
  }
}
