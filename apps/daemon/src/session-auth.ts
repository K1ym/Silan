import crypto from "node:crypto";
import { parse as parseCookieHeader } from "hono/utils/cookie";
import { parseStrictOrigin, stripIpv6MappedPrefix } from "./http-bridge.ts";
import type { DaemonAuthContext, DaemonAuthMethod } from "./types.ts";

export const SESSION_COOKIE_NAME = "silan_session";
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
export const WS_TICKET_TTL_MS = 30_000;
export const MAX_GLOBAL_LOGIN_FAILURES = 15;
const LOGIN_WINDOW_MS = 60_000, MAX_SESSIONS = 64, MAX_WS_TICKETS = 128, MAX_IP_BUCKETS = 256;
const SESSION_ID_RX = /^[0-9a-f]{64}$/;
const WS_TICKET_RX = /^ws_tkt_[0-9a-f]{64}$/;
export type WsTicketConsumeResult = { ok: true; auth: DaemonAuthContext } | { ok: false; reason: "invalid_or_expired" | "origin_mismatch" };
export function extractSessionCookie(cookieHeader: string | undefined): string | null {
  if (!cookieHeader) return null;
  const val = parseCookieHeader(cookieHeader, SESSION_COOKIE_NAME)[SESSION_COOKIE_NAME];
  return typeof val === "string" && SESSION_ID_RX.test(val) ? val : null;
}

const cloneAuth = (a: DaemonAuthContext, authMethod: DaemonAuthMethod): DaemonAuthContext => ({
  ok: true, principal: a.principal, isHuman: a.isHuman, spaceId: a.spaceId, authMethod,
});
function pruneExpiring<V extends { expiresAtMs: number }>(map: Map<string, V>, now: number, cap: number): void {
  for (const [k, v] of map) if (now >= v.expiresAtMs) map.delete(k);
  while (map.size >= cap) { const k = map.keys().next().value; if (k === undefined) break; map.delete(k); }
}
const pruneWindow = (arr: number[], now: number): number[] => arr.filter((t) => now - t < LOGIN_WINDOW_MS);

/** RAM-only bounded browser session store, single-use WS tickets, and global failed-login circuit breaker. */
export class BrowserSessionManager {
  private readonly nowMs: () => number;
  private readonly sessions = new Map<string, { auth: DaemonAuthContext; createdAtMs: number; expiresAtMs: number }>();
  private readonly wsTickets = new Map<string, { auth: DaemonAuthContext; origin: string; expiresAtMs: number }>();
  private globalFailures: number[] = [];
  private readonly ipFailures = new Map<string, number[]>();

  constructor(opts: { nowMs?: () => number } = {}) { this.nowMs = opts.nowMs ?? (() => Date.now()); }

  createSession(auth: DaemonAuthContext, replaceSessionId?: string | null): { sessionId: string; expiresAtMs: number } {
    if (replaceSessionId) this.sessions.delete(replaceSessionId);
    const now = this.nowMs();
    pruneExpiring(this.sessions, now, MAX_SESSIONS);
    const sessionId = crypto.randomBytes(32).toString("hex");
    const expiresAtMs = now + SESSION_TTL_SECONDS * 1000;
    this.sessions.set(sessionId, { auth: cloneAuth(auth, "cookie"), createdAtMs: now, expiresAtMs });
    return { sessionId, expiresAtMs };
  }
  verifySession(sessionId: string | null | undefined): DaemonAuthContext | null {
    if (!sessionId || !SESSION_ID_RX.test(sessionId)) return null;
    const entry = this.sessions.get(sessionId);
    if (!entry) return null;
    if (this.nowMs() >= entry.expiresAtMs) { this.sessions.delete(sessionId); return null; }
    return cloneAuth(entry.auth, "cookie");
  }
  revokeSession(sessionId: string | null | undefined): boolean { return Boolean(sessionId && this.sessions.delete(sessionId)); }

  issueWsTicket(auth: DaemonAuthContext, origin: string): { ticket: string; expiresAtMs: number } {
    const now = this.nowMs();
    pruneExpiring(this.wsTickets, now, MAX_WS_TICKETS);
    const ticket = `ws_tkt_${crypto.randomBytes(32).toString("hex")}`;
    const expiresAtMs = now + WS_TICKET_TTL_MS;
    this.wsTickets.set(ticket, { auth: cloneAuth(auth, "ws_ticket"), origin: parseStrictOrigin(origin) ?? origin, expiresAtMs });
    return { ticket, expiresAtMs };
  }
  consumeWsTicket(ticket: string, upgradeOrigin: string | undefined): WsTicketConsumeResult {
    if (!WS_TICKET_RX.test(ticket)) return { ok: false, reason: "invalid_or_expired" };
    const entry = this.wsTickets.get(ticket);
    if (!entry) return { ok: false, reason: "invalid_or_expired" };
    this.wsTickets.delete(ticket); // Synchronous single-use delete BEFORE any async boundary.
    if (this.nowMs() >= entry.expiresAtMs) return { ok: false, reason: "invalid_or_expired" };
    const normalized = parseStrictOrigin(upgradeOrigin);
    return !normalized || normalized !== entry.origin ? { ok: false, reason: "origin_mismatch" } : { ok: true, auth: cloneAuth(entry.auth, "ws_ticket") };
  }

  isLoginRateLimited(remoteAddr?: string): boolean {
    const now = this.nowMs();
    this.globalFailures = pruneWindow(this.globalFailures, now);
    if (this.globalFailures.length >= MAX_GLOBAL_LOGIN_FAILURES) return true;
    const ip = stripIpv6MappedPrefix(remoteAddr) || "unknown";
    const active = pruneWindow(this.ipFailures.get(ip) ?? [], now);
    if (active.length === 0) this.ipFailures.delete(ip); else this.ipFailures.set(ip, active);
    return active.length >= MAX_GLOBAL_LOGIN_FAILURES;
  }
  recordLoginFailure(remoteAddr?: string): void {
    const now = this.nowMs();
    this.globalFailures = [...pruneWindow(this.globalFailures, now), now];
    const ip = stripIpv6MappedPrefix(remoteAddr) || "unknown";
    if (!this.ipFailures.has(ip) && this.ipFailures.size >= MAX_IP_BUCKETS) {
      const oldest = this.ipFailures.keys().next().value; if (oldest !== undefined) this.ipFailures.delete(oldest);
    }
    this.ipFailures.set(ip, [...pruneWindow(this.ipFailures.get(ip) ?? [], now), now]);
  }
  clear(): void { this.sessions.clear(); this.wsTickets.clear(); this.globalFailures = []; this.ipFailures.clear(); }
}