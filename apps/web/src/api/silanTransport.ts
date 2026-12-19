/**
 * Ring-2 Browser Transport Base (`apps/web/src/api/silanTransport.ts`):
 * - Uses `credentials: "include"` for zero-token `HttpOnly; SameSite=Strict` Cookie sessions.
 * - Acquires single-use, Origin-bound 30s WS tickets via `POST /api/ws/ticket` before
 *   opening WebSocket connections (CSWSH-safe, never places bearer tokens in URLs).
 */

import type {
  AuthSessionResponse,
  DaemonConnectionStatus,
  DaemonEventFrame,
  DaemonWsEnvelope,
  WsTicketResponse,
} from "./silanTypes.ts";

export class SilanApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function parseDaemonWsMessage(raw: string): DaemonWsEnvelope | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (
      parsed.type === "event" &&
      parsed.event &&
      typeof parsed.event === "object" &&
      typeof (parsed.event as Record<string, unknown>).cursor === "number"
    ) {
      return { type: "event", event: parsed.event as DaemonEventFrame };
    }
    if (parsed.type === "synced" && typeof parsed.cursor === "number") {
      return { type: "synced", cursor: parsed.cursor };
    }
    return null;
  } catch {
    return null;
  }
}

export class SilanHttpBase {
  protected baseUrl: string;
  protected token: string | null;
  protected cursor = 0;
  private onUnauthorized?: () => void;

  constructor(opts?: { baseUrl?: string; token?: string | null }) {
    this.baseUrl = (opts?.baseUrl ?? "").replace(/\/$/, "");
    this.token = opts?.token ?? null;
  }

  setOnUnauthorized(cb?: () => void): void {
    this.onUnauthorized = cb;
  }

  getCursor(): number {
    return this.cursor;
  }

  resetCursor(): void {
    this.cursor = 0;
  }

  getAuthHeaders(): Record<string, string> {
    return this.token ? { Authorization: `Bearer ${this.token}` } : {};
  }

  protected headers(withJsonContentType = true): Record<string, string> {
    return {
      ...(withJsonContentType ? { "Content-Type": "application/json" } : {}),
      "X-Silan-Client": "web-ui",
      ...this.getAuthHeaders(),
    };
  }

  private async throwResponseError(res: Response, path: string): Promise<never> {
    let code = `HTTP_${res.status}`;
    let msg = res.statusText;
    let data: { error?: string; message?: string; degraded?: boolean } | null = null;
    try {
      const parsed = (await res.json()) as unknown;
      if (parsed && typeof parsed === "object") {
        data = parsed as { error?: string; message?: string; degraded?: boolean };
        if (typeof data.error === "string" && data.error) code = data.error;
        if (typeof data.message === "string" && data.message) msg = data.message;
      }
    } catch {
      /* ignore non-JSON body */
    }
    const normalizedPath = path.split("?")[0];
    if (res.status === 401 && normalizedPath !== "/api/auth/session" && data?.degraded !== true) {
      this.onUnauthorized?.();
    }
    throw new SilanApiError(res.status, code, msg);
  }

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      credentials: "include",
      headers: this.headers(true),
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      await this.throwResponseError(res, path);
    }
    const json = (await res.json()) as T;
    if (json === null || typeof json !== "object") {
      throw new SilanApiError(res.status, "InvalidResponseEnvelope", "Expected JSON object response");
    }
    return json;
  }

  async requestBlob(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ blob: Blob; filename: string; sha256: string | null }> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      credentials: "include",
      headers: this.headers(true),
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      await this.throwResponseError(res, path);
    }
    const blob = await res.blob();
    const disp = res.headers.get("content-disposition") ?? "";
    const fnMatch = /filename="([^"]+)"/.exec(disp);
    return {
      blob,
      filename: fnMatch?.[1] ?? "silan-backup.slnbk",
      sha256: res.headers.get("x-silan-backup-sha256"),
    };
  }

  // --- Browser HttpOnly Cookie Session & Single-Use WS Ticket ---
  getAuthSession() {
    return this.request<AuthSessionResponse>("GET", "/api/auth/session");
  }

  loginSession(token: string) {
    return this.request<AuthSessionResponse>("POST", "/api/auth/session", { token });
  }

  logoutSession() {
    return this.request<{ authenticated: false }>("DELETE", "/api/auth/session");
  }

  issueWsTicket() {
    return this.request<WsTicketResponse>("POST", "/api/ws/ticket", {});
  }

  /**
   * Builds `/ws?afterCursor=N` (with optional single-use 30s Origin-bound `ticket`).
   * Never places long-lived bearer tokens in query parameters.
   */
  buildWsUrl(afterCursor = this.cursor, ticket?: string): string {
    const fallbackOrigin =
      typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:4731";
    const resolved = new URL(this.baseUrl || fallbackOrigin);
    resolved.protocol = resolved.protocol === "https:" ? "wss:" : "ws:";
    resolved.pathname = "/ws";
    resolved.search = "";
    resolved.searchParams.set("afterCursor", String(afterCursor));
    if (ticket) {
      resolved.searchParams.set("ticket", ticket);
    }
    return resolved.toString();
  }

  handleWsRawFrame(
    raw: string,
    handlers: {
      onEvent: (ev: DaemonEventFrame) => void;
      onSynced?: (cursor: number) => void;
    },
  ): boolean {
    const msg = parseDaemonWsMessage(raw);
    if (!msg) return false;
    if (msg.type === "event") {
      if (msg.event.cursor > this.cursor) {
        this.cursor = msg.event.cursor;
        handlers.onEvent(msg.event);
      }
      return true;
    }
    this.cursor = Math.max(this.cursor, msg.cursor);
    handlers.onSynced?.(this.cursor);
    return true;
  }

  /**
   * Subscribes to monotonic daemon events via single-use `POST /api/ws/ticket`.
   * Automatically reconnects with backoff while active, stopping cleanly on auth denial or unsubscribe.
   */
  subscribeEvents(
    onEvent: (ev: DaemonEventFrame) => void,
    opts?: {
      onSynced?: (cursor: number) => void;
      onStatus?: (s: DaemonConnectionStatus) => void;
      onAuthExpired?: () => void;
      wsFactory?: (url: string, headers: Record<string, string>) => WebSocket;
    },
  ): () => void {
    if (typeof WebSocket === "undefined" && !opts?.wsFactory) {
      return () => {};
    }
    let closed = false;
    let activeWs: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;

    const scheduleReconnect = () => {
      if (closed) return;
      const delay = Math.min(15_000, 1_000 * 2 ** Math.min(attempt, 4));
      attempt += 1;
      reconnectTimer = setTimeout(() => {
        if (!closed) void connect();
      }, delay);
    };

    const connect = async () => {
      if (closed) return;
      let ticket: string | undefined;
      if (!opts?.wsFactory) {
        try {
          const issued = await this.issueWsTicket();
          if (closed) return;
          ticket = issued.ticket;
        } catch (err) {
          if (closed) return;
          if (err instanceof SilanApiError && (err.status === 401 || err.status === 403)) {
            opts?.onStatus?.("offline");
            opts?.onAuthExpired?.();
            return;
          }
          opts?.onStatus?.("degraded");
          scheduleReconnect();
          return;
        }
      }

      if (closed) return;
      const url = this.buildWsUrl(this.cursor, ticket);
      const headers = this.getAuthHeaders();
      const ws = opts?.wsFactory ? opts.wsFactory(url, headers) : new WebSocket(url);
      activeWs = ws;

      ws.onopen = () => {
        attempt = 0;
        if (!closed) opts?.onStatus?.("connected");
      };
      ws.onerror = () => {
        if (!closed) opts?.onStatus?.("degraded");
      };
      ws.onclose = () => {
        if (activeWs === ws) activeWs = null;
        if (closed) return;
        opts?.onStatus?.("offline");
        if (!opts?.wsFactory) scheduleReconnect();
      };
      ws.onmessage = (evt) => {
        this.handleWsRawFrame(String(evt.data), { onEvent, onSynced: opts?.onSynced });
      };
    };

    void connect();

    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (activeWs) {
        try {
          activeWs.close();
        } catch {
          /* ignore close errors */
        }
        activeWs = null;
      }
    };
  }
}
