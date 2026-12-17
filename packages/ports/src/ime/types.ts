import type { CapToken } from "../../../kernel/src/index.ts";
import type { ImeCitation, ImeScope } from "../../../contracts/src/index.ts";
import type { ImeCommitmentCandidate } from "../../../contracts/src/v03-sovereignty.ts";

export class ImeDpopError extends Error {
  readonly code: string;
  readonly httpStatus: number;

  constructor(code: string, message: string, httpStatus = 401) {
    super(message);
    this.name = "ImeDpopError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export class ImeScopeCeilingError extends Error {
  readonly code = "ime_scope_ceiling_exceeded";
  readonly rejectedScopes: readonly string[];

  constructor(rejectedScopes: readonly string[]) {
    super(
      `ImeScopeCeilingExceeded: requested scopes [${rejectedScopes.join(", ")}] exceed narrow IME ceiling`,
    );
    this.name = "ImeScopeCeilingError";
    this.rejectedScopes = [...rejectedScopes];
  }
}

export class ImePairingError extends Error {
  readonly code: string;
  readonly httpStatus: number;

  constructor(code: string, message: string, httpStatus = 400) {
    super(message);
    this.name = "ImePairingError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export class ImeAuthError extends Error {
  readonly code: string;
  readonly httpStatus: number;

  constructor(code: string, message: string, httpStatus = 401) {
    super(message);
    this.name = "ImeAuthError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export interface DpopReplayStore {
  /**
   * Atomically claims `jtiKey` until `expiresAtMs`.
   * Returns `true` if fresh and claimed, or `false` if replayed before expiry.
   */
  claim(jtiKey: string, expiresAtMs: number, nowMs: number): boolean;
  prune?(nowMs: number): number;
}

export interface VerifiedDpopProof {
  readonly jti: string;
  readonly htm: string;
  readonly htu: string;
  readonly iat: number;
  readonly ath?: string;
  readonly jkt: string;
  readonly jwk: {
    readonly kty: "EC";
    readonly crv: "P-256";
    readonly x: string;
    readonly y: string;
  };
}

export interface ImeAuthContext {
  readonly deviceId: string;
  readonly deviceLabel: string;
  readonly compartmentId: string;
  readonly scopes: readonly ImeScope[];
  readonly allowedSpaceIds: readonly string[];
  readonly authorityEpoch: number;
  readonly jkt: string;
  readonly capToken: CapToken;
}

export interface ImeMemoryLookupHit {
  readonly citation: ImeCitation;
  readonly title: string;
  readonly content: string;
}

export interface ImeMemoryLookup {
  search(params: {
    query: string;
    spaceId?: string | null;
    actorId: string;
    limit: number;
    signal?: AbortSignal;
  }): Promise<ImeMemoryLookupHit[]> | ImeMemoryLookupHit[];
}

export interface ImeSensitiveCheckResult {
  readonly blocked: boolean;
  readonly reasonCode?:
    | "sensitive_field_flag"
    | "blocked_app_package"
    | "secret_pattern"
    | "otp_or_pin"
    | "password_or_seed"
    | "payment_card";
  readonly detail?: string;
}

export interface ImeEventIngestOutcome {
  readonly eventId: string;
  readonly accepted: boolean;
  readonly deduplicated: boolean;
  readonly createdAtMs: number;
  readonly blocked: boolean;
  readonly blockReason?: ImeSensitiveCheckResult["reasonCode"];
  readonly commitmentCandidate: ImeCommitmentCandidate | null;
}
