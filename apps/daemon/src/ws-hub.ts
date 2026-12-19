import type http from "node:http";
import type stream from "node:stream";
import type { WebSocket } from "ws";
import { WebSocketServer } from "ws";
import type { DaemonEvent } from "../../../packages/contracts/src/index.ts";
import type { OutputRedactor } from "../../../packages/secrets/src/index.ts";
import { hasExplicitAuthHeader } from "./auth.ts";
import {
  isOriginAllowed,
  parseStrictOrigin,
  resolveCanonicalOrigin,
  stripIpv6MappedPrefix,
} from "./http-bridge.ts";
import type { BrowserSessionManager } from "./session-auth.ts";
import type { DaemonStore } from "./store.ts";
import type { DaemonAuthContext, DaemonAuthenticator } from "./types.ts";

const MAX_WS_CLIENTS = 64;
const MAX_WS_PAYLOAD_BYTES = 64 * 1024;

interface TrackedClient {
  ws: WebSocket;
  mode: "syncing" | "live";
  lastSentCursor: number;
  pending: DaemonEvent[];
  auth: DaemonAuthContext;
  /** Undefined for unrestricted human owner; bound string/null for scoped clients. */
  scopedSpaceId: string | null | undefined;
}

function rejectUpgrade(socket: stream.Duplex, statusLine: string): void {
  try {
    socket.write(`HTTP/1.1 ${statusLine}\r\nConnection: close\r\n\r\n`);
  } finally {
    socket.destroy();
  }
}

/**
 * Race-free monotonic cursor WebSocket event hub.
 * Authenticates upgrades BEFORE handshake and guarantees lossless cursor catch-up without gaps or duplicates.
 */
export class WsHub {
  private readonly wss: WebSocketServer;
  private readonly store: DaemonStore;
  private readonly authenticator: DaemonAuthenticator;
  private readonly getRedactorForAuth: (auth: DaemonAuthContext) => OutputRedactor;
  private readonly sessionManager?: BrowserSessionManager;
  private readonly bindHost: string;
  private readonly trustedProxies?: boolean | readonly string[];
  private readonly publicOrigin?: string;
  private readonly allowedOrigins?: readonly string[];
  private readonly clients = new Set<TrackedClient>();
  private closed = false;

  constructor(params: {
    store: DaemonStore;
    authenticator: DaemonAuthenticator;
    getRedactorForAuth: (auth: DaemonAuthContext) => OutputRedactor;
    sessionManager?: BrowserSessionManager;
    bindHost?: string;
    trustedProxies?: boolean | readonly string[];
    publicOrigin?: string;
    allowedOrigins?: readonly string[];
  }) {
    this.store = params.store;
    this.authenticator = params.authenticator;
    this.getRedactorForAuth = params.getRedactorForAuth;
    this.sessionManager = params.sessionManager;
    this.bindHost = params.bindHost ?? "127.0.0.1";
    this.trustedProxies = params.trustedProxies;
    this.publicOrigin = params.publicOrigin;
    this.allowedOrigins = params.allowedOrigins;
    this.wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_PAYLOAD_BYTES });
  }

  private finishUpgrade(
    req: http.IncomingMessage,
    socket: stream.Duplex,
    head: Buffer,
    afterCursor: number,
    auth: DaemonAuthContext,
  ): void {
    if (!auth.isHuman && auth.spaceId === undefined) {
      rejectUpgrade(socket, "403 Forbidden");
      return;
    }
    if (this.closed || socket.destroyed || this.clients.size >= MAX_WS_CLIENTS) {
      rejectUpgrade(socket, "503 Service Unavailable");
      return;
    }
    const scopedSpaceId = auth.isHuman ? auth.spaceId : (auth.spaceId ?? null);
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.registerClient(ws, afterCursor, auth, scopedSpaceId);
    });
  }

  handleUpgrade(req: http.IncomingMessage, socket: stream.Duplex, head: Buffer): void {
    if (this.closed || this.clients.size >= MAX_WS_CLIENTS) {
      rejectUpgrade(socket, "503 Service Unavailable");
      return;
    }

    const rawUrl = req.url ?? "/";
    if (!rawUrl.startsWith("/")) {
      rejectUpgrade(socket, "400 Bad Request");
      return;
    }

    const canonicalOrigin = resolveCanonicalOrigin(req, {
      bindHost: this.bindHost,
      localPort: req.socket?.localPort,
      trustedProxies: this.trustedProxies,
      publicOrigin: this.publicOrigin,
      allowedOrigins: this.allowedOrigins,
    });

    let url: URL;
    try {
      url = new URL(rawUrl, canonicalOrigin);
    } catch {
      rejectUpgrade(socket, "400 Bad Request");
      return;
    }
    if (url.pathname !== "/ws") {
      rejectUpgrade(socket, "404 Not Found");
      return;
    }

    let afterCursor = this.store.getLatestCursor();
    const rawAfter = url.searchParams.get("afterCursor");
    if (rawAfter !== null) {
      if (!/^\d+$/.test(rawAfter)) {
        rejectUpgrade(socket, "400 Bad Request");
        return;
      }
      const parsedAfter = Number(rawAfter);
      if (!Number.isSafeInteger(parsedAfter)) {
        rejectUpgrade(socket, "400 Bad Request");
        return;
      }
      afterCursor = parsedAfter;
    }

    const rawOrigin = Array.isArray(req.headers.origin)
      ? ""
      : typeof req.headers.origin === "string"
        ? req.headers.origin
        : undefined;

    // 1. Single-use WS ticket path: MUST consume synchronously BEFORE any await.
    const ticket = url.searchParams.get("ticket");
    if (ticket !== null) {
      if (!isOriginAllowed(rawOrigin, canonicalOrigin, this.allowedOrigins)) {
        rejectUpgrade(socket, "403 Forbidden");
        return;
      }
      if (!this.sessionManager) {
        rejectUpgrade(socket, "401 Unauthorized");
        return;
      }
      const consumed = this.sessionManager.consumeWsTicket(ticket, parseStrictOrigin(rawOrigin) ?? undefined);
      if (!consumed.ok) {
        rejectUpgrade(socket, consumed.reason === "origin_mismatch" ? "403 Forbidden" : "401 Unauthorized");
        return;
      }
      this.finishUpgrade(req, socket, head, afterCursor, consumed.auth);
      return;
    }

    const authorization = typeof req.headers.authorization === "string" ? req.headers.authorization : undefined;
    const tokenHeader = typeof req.headers["x-silan-token"] === "string" ? req.headers["x-silan-token"] : undefined;
    const cookieHeader = Array.isArray(req.headers.cookie)
      ? req.headers.cookie.join("; ")
      : typeof req.headers.cookie === "string"
        ? req.headers.cookie
        : undefined;
    const remoteAddress = stripIpv6MappedPrefix(req.socket?.remoteAddress) || undefined;

    if (authorization && /^dpop\s+/i.test(authorization.trim())) {
      rejectUpgrade(socket, "401 Unauthorized");
      return;
    }

    const hasHeaderAuth = hasExplicitAuthHeader({ authorization, tokenHeader });
    if (hasHeaderAuth) {
      // Explicit header auth: allow absent Origin (CLI/Node), enforce Origin if present (browser).
      if (rawOrigin !== undefined && !isOriginAllowed(rawOrigin, canonicalOrigin, this.allowedOrigins)) {
        rejectUpgrade(socket, "403 Forbidden");
        return;
      }
    } else if (cookieHeader && cookieHeader.trim().length > 0) {
      // Cookie-authenticated WS MUST present a non-"null" valid same-origin/allowed Origin (CSWSH defense).
      if (!isOriginAllowed(rawOrigin, canonicalOrigin, this.allowedOrigins)) {
        rejectUpgrade(socket, "403 Forbidden");
        return;
      }
    } else if (rawOrigin !== undefined && !isOriginAllowed(rawOrigin, canonicalOrigin, this.allowedOrigins)) {
      rejectUpgrade(socket, "403 Forbidden");
      return;
    }

    void (async () => {
      const auth = await this.authenticator({
        authorization,
        tokenHeader,
        cookieHeader,
        origin: rawOrigin,
        remoteAddress,
        url,
        method: "GET",
      });
      if (!auth.ok) {
        rejectUpgrade(socket, "401 Unauthorized");
        return;
      }
      if (auth.authMethod === "cookie" && !isOriginAllowed(rawOrigin, canonicalOrigin, this.allowedOrigins)) {
        rejectUpgrade(socket, "403 Forbidden");
        return;
      }
      this.finishUpgrade(req, socket, head, afterCursor, auth);
    })();
  }

  private sendJson(client: TrackedClient, msg: unknown): void {
    if (client.ws.readyState !== client.ws.OPEN) return;
    const redactor = this.getRedactorForAuth(client.auth);
    const raw = JSON.stringify(msg);
    client.ws.send(redactor.size() > 0 ? redactor.redactText(raw) : raw);
  }

  private eventVisibleToClient(client: TrackedClient, ev: DaemonEvent): boolean {
    if (client.scopedSpaceId === undefined) return true;
    if (!client.auth.isHuman && ev.type.startsWith("isolated_run.")) return false;
    return ev.spaceId === client.scopedSpaceId;
  }

  private catchUpClient(client: TrackedClient, afterCursor: number): void {
    client.mode = "syncing";
    client.lastSentCursor = afterCursor;
    client.pending = [];

    let cursor = afterCursor;
    while (true) {
      const batch = this.store.getEventsAfter(cursor, 200);
      for (const ev of batch.events) {
        if (ev.cursor > client.lastSentCursor) {
          if (this.eventVisibleToClient(client, ev)) {
            this.sendJson(client, { type: "event", event: ev });
          }
          client.lastSentCursor = ev.cursor;
        }
      }
      if (!batch.hasMore || batch.events.length === 0) break;
      cursor = client.lastSentCursor;
    }

    // Drain any events emitted concurrently during catch-up without duplicates or gaps.
    client.pending.sort((a, b) => a.cursor - b.cursor);
    for (const ev of client.pending) {
      if (ev.cursor > client.lastSentCursor) {
        if (this.eventVisibleToClient(client, ev)) {
          this.sendJson(client, { type: "event", event: ev });
        }
        client.lastSentCursor = ev.cursor;
      }
    }
    client.pending = [];
    client.mode = "live";
    this.sendJson(client, { type: "synced", cursor: client.lastSentCursor });
  }

  private registerClient(
    ws: WebSocket,
    afterCursor: number,
    auth: DaemonAuthContext,
    scopedSpaceId: string | null | undefined,
  ): void {
    const client: TrackedClient = {
      ws,
      mode: "syncing",
      lastSentCursor: afterCursor,
      pending: [],
      auth,
      scopedSpaceId,
    };
    this.clients.add(client);

    ws.on("close", () => {
      this.clients.delete(client);
    });
    ws.on("error", () => {
      this.clients.delete(client);
    });
    ws.on("message", (raw) => {
      try {
        const parsed = JSON.parse(raw.toString("utf8")) as { type?: string; afterCursor?: unknown };
        if (parsed.type === "ping") {
          this.sendJson(client, { type: "pong", cursor: this.store.getLatestCursor() });
        } else if (parsed.type === "subscribe") {
          const nextAfter =
            typeof parsed.afterCursor === "number" && Number.isSafeInteger(parsed.afterCursor) && parsed.afterCursor >= 0
              ? parsed.afterCursor
              : 0;
          this.catchUpClient(client, nextAfter);
        }
      } catch {
        this.sendJson(client, { type: "error", message: "Invalid JSON message" });
      }
    });

    this.catchUpClient(client, afterCursor);
  }

  broadcast(event: DaemonEvent): void {
    for (const client of this.clients) {
      if (client.ws.readyState !== client.ws.OPEN) continue;
      if (client.mode === "syncing") {
        client.pending.push(event);
      } else if (event.cursor > client.lastSentCursor) {
        if (this.eventVisibleToClient(client, event)) {
          this.sendJson(client, { type: "event", event });
        }
        client.lastSentCursor = event.cursor;
      }
    }
  }

  closeAll(): Promise<void> {
    this.closed = true;
    for (const client of this.clients) {
      try {
        client.ws.close(1001, "DaemonShuttingDown");
      } catch {
        client.ws.terminate();
      }
    }
    this.clients.clear();
    return new Promise((resolve) => {
      this.wss.close(() => resolve());
    });
  }
}
