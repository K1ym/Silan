import fs from "node:fs";
import path from "node:path";
import { WebSocket } from "ws";
import {
  readSecretFileChecked,
  zeroBuffer,
  type OutputRedactor,
} from "../../../packages/secrets/src/index.ts";
import { CliUsageError } from "./argv.ts";
import type {
  CliDeps,
  CompartmentShredResponse,
  DaemonEvent,
  DaemonEventBatch,
  DaemonHealthResponse,
  GlobalCliOptions,
  Mandate,
  MandateFlipResponse,
  SecretMetadata,
  SecretScanResult,
  Space,
  SpendSummaryResponse,
} from "./types.ts";

const MAX_STDIN_BYTES = 512 * 1024;
const O_NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;
const O_NONBLOCK = fs.constants.O_NONBLOCK ?? 0;

export class DaemonApiError extends Error {
  readonly status: number;
  readonly bodyError: string;

  constructor(status: number, bodyError: string) {
    super(`DaemonApiError (${status}): ${bodyError}`);
    this.name = "DaemonApiError";
    this.status = status;
    this.bodyError = bodyError;
  }
}

export function resolveAuthToken(
  globalOpts: GlobalCliOptions,
  deps: CliDeps,
  redactor: OutputRedactor,
): string | null {
  const env = deps.env ?? process.env;
  let token: string | null = null;

  if (deps.authToken) {
    token = deps.authToken;
  } else if (deps.daemon?.authToken) {
    token = deps.daemon.authToken;
  } else if (globalOpts.tokenFile) {
    const raw = readSecretFileChecked(globalOpts.tokenFile);
    try {
      token = raw.toString("utf8").trim();
    } finally {
      zeroBuffer(raw);
    }
  } else if (globalOpts.dataDir) {
    const tokenPath = path.join(path.resolve(globalOpts.dataDir), "secrets", "daemon.token");
    if (fs.existsSync(tokenPath)) {
      const raw = readSecretFileChecked(tokenPath);
      try {
        token = raw.toString("utf8").trim();
      } finally {
        zeroBuffer(raw);
      }
    }
  }

  if (!token && env.SILAN_TOKEN && env.SILAN_TOKEN.trim().length > 0) {
    token = env.SILAN_TOKEN.trim();
  }

  if (token && token.length >= 4) {
    redactor.register("DAEMON_TOKEN", token);
  }
  return token;
}

export async function readStdinText(deps: CliDeps, maxBytes = MAX_STDIN_BYTES): Promise<string> {
  if (typeof deps.stdin === "string") {
    if (Buffer.byteLength(deps.stdin, "utf8") > maxBytes) {
      throw new CliUsageError(`InputTooLarge: stdin exceeds ${maxBytes} bytes`);
    }
    return deps.stdin;
  }
  if (typeof deps.stdin === "function") {
    const value = await deps.stdin();
    if (Buffer.byteLength(value, "utf8") > maxBytes) {
      throw new CliUsageError(`InputTooLarge: stdin exceeds ${maxBytes} bytes`);
    }
    return value;
  }
  if (process.stdin.isTTY) {
    throw new CliUsageError("MissingStdinInput: pipe input via stdin (interactive TTY detected)");
  }
  return await new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    const onData = (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
      total += buf.byteLength;
      if (total > maxBytes) {
        cleanup();
        reject(new CliUsageError(`InputTooLarge: stdin exceeds ${maxBytes} bytes`));
        return;
      }
      chunks.push(buf);
    };
    const onEnd = () => {
      cleanup();
      resolve(Buffer.concat(chunks, total).toString("utf8"));
    };
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    const cleanup = () => {
      process.stdin.off("data", onData);
      process.stdin.off("end", onEnd);
      process.stdin.off("error", onError);
    };
    process.stdin.on("data", onData);
    process.stdin.on("end", onEnd);
    process.stdin.on("error", onError);
  });
}

/**
 * Reads a secret value without exposing it in argv or echoing it to the terminal.
 * Supports: injectable deps.readSecret, deps.stdin / piped stdin, or non-echo raw TTY prompt.
 */
export async function readSecretValueSafely(
  prompt: string,
  deps: CliDeps,
  opts?: { forceStdin?: boolean },
): Promise<string> {
  if (!opts?.forceStdin && deps.readSecret) {
    const val = await deps.readSecret(prompt);
    return val.replace(/\r?\n$/, "");
  }
  if (opts?.forceStdin || deps.stdin !== undefined || !process.stdin.isTTY) {
    const raw = await readStdinText(deps, 65_536);
    return raw.replace(/\r?\n$/, "");
  }
  // Real interactive TTY: capture keystrokes in raw mode with zero echo.
  const writePrompt = deps.stderr ?? ((s: string) => process.stderr.write(s));
  writePrompt(prompt);
  return await new Promise<string>((resolve, reject) => {
    const stdin = process.stdin;
    const wasRaw = Boolean(stdin.isRaw);
    const chars: string[] = [];

    const finish = (err: Error | null, result?: string) => {
      stdin.off("data", onData);
      if (typeof stdin.setRawMode === "function") {
        stdin.setRawMode(wasRaw);
      }
      stdin.pause();
      writePrompt("\n");
      if (err) reject(err);
      else resolve(result ?? "");
    };

    const onData = (buf: Buffer | string) => {
      const str = typeof buf === "string" ? buf : buf.toString("utf8");
      for (const ch of str) {
        if (ch === "\u0003") {
          finish(new CliUsageError("AbortedByUser: secret input cancelled", 130));
          return;
        }
        if (ch === "\u0004" || ch === "\r" || ch === "\n") {
          finish(null, chars.join(""));
          return;
        }
        if (ch === "\u007f" || ch === "\b") {
          chars.pop();
          continue;
        }
        if (chars.length < 65_536) {
          chars.push(ch);
        }
      }
    };

    if (typeof stdin.setRawMode === "function") {
      stdin.setRawMode(true);
    }
    stdin.resume();
    stdin.on("data", onData);
  });
}

export function readLocalRegularFileUtf8(filePath: string, maxBytes = MAX_STDIN_BYTES): string {
  if (!filePath || filePath.includes("\u0000")) {
    throw new CliUsageError("InvalidFilePath: file path must be non-empty and contain no NUL bytes");
  }
  const resolved = path.resolve(filePath);
  const fd = fs.openSync(resolved, fs.constants.O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) {
      throw new CliUsageError("InvalidInputFile: path must be a regular file");
    }
    if (st.size > maxBytes) {
      throw new CliUsageError(`InputTooLarge: file exceeds ${maxBytes} bytes`);
    }
    const buf = fs.readFileSync(fd);
    return buf.toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
}

function isLoopbackUrl(baseUrl: string): boolean {
  const parsed = new URL(baseUrl);
  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "127.0.0.1" || host === "::1" || host === "localhost";
}

export class DaemonClient {
  readonly baseUrl: string;
  readonly wsUrl: string;
  private readonly token: string | null;
  private readonly fetchImpl: typeof fetch;
  private readonly allowInsecureHttp: boolean;

  constructor(params: {
    baseUrl: string;
    token: string | null;
    fetchImpl?: typeof fetch;
    allowInsecureHttp?: boolean;
  }) {
    this.baseUrl = params.baseUrl.replace(/\/+$/, "");
    this.wsUrl = `${this.baseUrl.replace(/^http/i, "ws")}/ws`;
    this.token = params.token;
    this.fetchImpl = params.fetchImpl ?? globalThis.fetch;
    this.allowInsecureHttp = params.allowInsecureHttp ?? false;
  }

  private assertSafeTokenTransport(): void {
    const parsed = new URL(this.baseUrl);
    if (parsed.protocol === "http:" && !isLoopbackUrl(this.baseUrl) && !this.allowInsecureHttp) {
      throw new CliUsageError(
        "InsecureNonLoopbackHttpTokenRefused: refusing to send bearer token over plaintext HTTP to non-loopback host (use https:// or --allow-insecure-http)",
        2,
      );
    }
  }

  async requestJson<T>(method: string, pathname: string, body?: unknown, auth = true): Promise<T> {
    const headers: Record<string, string> = {};
    if (auth) {
      if (!this.token) {
        throw new CliUsageError(
          "MissingAuthToken: no daemon token found (pass --data-dir, --token-file, or set SILAN_TOKEN)",
          2,
        );
      }
      this.assertSafeTokenTransport();
      headers.authorization = `Bearer ${this.token}`;
    }
    if (body !== undefined) {
      headers["content-type"] = "application/json";
    }

    const res = await this.fetchImpl(`${this.baseUrl}${pathname}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    const text = await res.text();
    let parsed: Record<string, unknown> = {};
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        parsed = { error: text };
      }
    }

    if (!res.ok) {
      const errMsg = typeof parsed.error === "string" ? parsed.error : `HTTP ${res.status}`;
      throw new DaemonApiError(res.status, errMsg);
    }
    return parsed as T;
  }

  /**
   * Streams an authenticated POST endpoint returning `text/event-stream`, invoking `onEvent` per SSE frame.
   */
  async streamSse(
    pathname: string,
    body: unknown,
    onEvent: (eventName: string, data: unknown) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    if (!this.token) {
      throw new CliUsageError(
        "MissingAuthToken: no daemon token found (pass --data-dir, --token-file, or set SILAN_TOKEN)",
        2,
      );
    }
    this.assertSafeTokenTransport();
    const res = await this.fetchImpl(`${this.baseUrl}${pathname}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.token}`,
        "content-type": "application/json",
        accept: "text/event-stream",
      },
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok) {
      const text = await res.text();
      let errMsg = `HTTP ${res.status}`;
      try {
        const parsed = JSON.parse(text) as { error?: string };
        if (typeof parsed.error === "string") errMsg = parsed.error;
      } catch {
        if (text) errMsg = text;
      }
      throw new DaemonApiError(res.status, errMsg);
    }
    if (!res.body) return;

    const MAX_SSE_BUFFER_CHARS = 4 * 1024 * 1024;
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    const flushFrames = () => {
      let sepIdx = buf.indexOf("\n\n");
      while (sepIdx !== -1) {
        const rawFrame = buf.slice(0, sepIdx);
        buf = buf.slice(sepIdx + 2);
        let eventName = "message";
        const dataLines: string[] = [];
        for (const line of rawFrame.split(/\r?\n/)) {
          if (line.startsWith("event:")) eventName = line.slice(6).trim();
          else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
        }
        if (dataLines.length > 0) {
          const joined = dataLines.join("\n");
          let payload: unknown = joined;
          try {
            payload = JSON.parse(joined);
          } catch {
            // Keep raw string when SSE data is non-JSON text
          }
          onEvent(eventName, payload);
        }
        sepIdx = buf.indexOf("\n\n");
      }
      if (buf.length > MAX_SSE_BUFFER_CHARS) {
        throw new DaemonApiError(502, "SseFrameTooLarge: stream frame exceeded 4 MiB safety cap");
      }
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        flushFrames();
      }
      buf += dec.decode();
      flushFrames();
    } finally {
      await reader.cancel().catch(() => {});
    }
  }

  getHealth(): Promise<DaemonHealthResponse> {
    return this.requestJson<DaemonHealthResponse>("GET", "/health", undefined, false);
  }

  listSpaces(): Promise<{ spaces: Space[] }> {
    return this.requestJson<{ spaces: Space[] }>("GET", "/api/spaces");
  }

  getSpace(id: string): Promise<{ space: Space }> {
    return this.requestJson<{ space: Space }>("GET", `/api/spaces/${encodeURIComponent(id)}`);
  }

  createSpace(input: Record<string, unknown>): Promise<{ space: Space }> {
    return this.requestJson<{ space: Space }>("POST", "/api/spaces", input);
  }

  updateSpace(id: string, input: Record<string, unknown>): Promise<{ space: Space }> {
    return this.requestJson<{ space: Space }>("PATCH", `/api/spaces/${encodeURIComponent(id)}`, input);
  }

  listMandates(spaceId?: string): Promise<{ mandates: Mandate[] }> {
    const q = spaceId ? `?spaceId=${encodeURIComponent(spaceId)}` : "";
    return this.requestJson<{ mandates: Mandate[] }>("GET", `/api/mandates${q}`);
  }

  createMandate(input: Record<string, unknown>): Promise<{ mandate: Mandate }> {
    return this.requestJson<{ mandate: Mandate }>("POST", "/api/mandates", input);
  }

  flipMandate(id: string, input: { reason: string; replacementStatement?: string }): Promise<MandateFlipResponse> {
    return this.requestJson<MandateFlipResponse>("POST", `/api/mandates/${encodeURIComponent(id)}/flip`, input);
  }

  getEffect(effectId: string): Promise<{ effect: Record<string, unknown> }> {
    return this.requestJson<{ effect: Record<string, unknown> }>("GET", `/api/effects/${encodeURIComponent(effectId)}`);
  }

  authorizeEffect(effectId: string): Promise<{ effect: Record<string, unknown> }> {
    return this.requestJson<{ effect: Record<string, unknown> }>(
      "POST",
      `/api/effects/${encodeURIComponent(effectId)}/authorize`,
    );
  }

  cancelEffect(effectId: string): Promise<{ released: boolean; state: string }> {
    return this.requestJson<{ released: boolean; state: string }>(
      "POST",
      `/api/effects/${encodeURIComponent(effectId)}/cancel`,
    );
  }

  listSecrets(opts?: {
    spaceId?: string;
    includeGlobal?: boolean;
    includeRevoked?: boolean;
  }): Promise<{ secrets: SecretMetadata[] }> {
    const qs = new URLSearchParams();
    if (opts?.spaceId !== undefined) qs.set("spaceId", opts.spaceId);
    if (opts?.includeGlobal) qs.set("includeGlobal", "true");
    if (opts?.includeRevoked) qs.set("includeRevoked", "true");
    const suffix = qs.size > 0 ? `?${qs.toString()}` : "";
    return this.requestJson<{ secrets: SecretMetadata[] }>("GET", `/api/secrets${suffix}`);
  }

  storeSecret(input: Record<string, unknown>): Promise<{ secret: SecretMetadata }> {
    return this.requestJson<{ secret: SecretMetadata }>("POST", "/api/secrets", input);
  }

  revokeSecret(secretId: string, callerSpaceId?: string): Promise<{ secret: SecretMetadata }> {
    const q = callerSpaceId ? `?callerSpaceId=${encodeURIComponent(callerSpaceId)}` : "";
    return this.requestJson<{ secret: SecretMetadata }>("DELETE", `/api/secrets/${encodeURIComponent(secretId)}${q}`);
  }

  scanSecrets(input: { text: string; spaceId?: string | null }): Promise<SecretScanResult> {
    return this.requestJson<SecretScanResult>("POST", "/api/secrets/scan", input);
  }

  shredCompartment(compartmentId: string): Promise<CompartmentShredResponse> {
    return this.requestJson<CompartmentShredResponse>(
      "POST",
      `/api/compartments/${encodeURIComponent(compartmentId)}/shred`,
    );
  }

  getSpend(opts?: { spaceId?: string; day?: string }): Promise<SpendSummaryResponse> {
    const qs = new URLSearchParams();
    if (opts?.spaceId) qs.set("spaceId", opts.spaceId);
    if (opts?.day) qs.set("day", opts.day);
    const suffix = qs.size > 0 ? `?${qs.toString()}` : "";
    return this.requestJson<SpendSummaryResponse>("GET", `/api/spend${suffix}`);
  }

  getEvents(afterCursor = 0, limit = 100): Promise<DaemonEventBatch> {
    return this.requestJson<DaemonEventBatch>(
      "GET",
      `/api/events?afterCursor=${Math.max(0, Math.floor(afterCursor))}&limit=${Math.max(1, Math.min(500, Math.floor(limit)))}`,
    );
  }

  /**
   * Connects directly to the daemon's authenticated WebSocket `/ws` endpoint,
   * catching up from `afterCursor` and resolving on `synced` (or after optional `waitForCount` live events).
   */
  streamEventsViaWs(opts?: {
    afterCursor?: number;
    maxEvents?: number;
    stopOnSynced?: boolean;
    timeoutMs?: number;
    signal?: AbortSignal;
    onEvent?: (ev: DaemonEvent) => void;
  }): Promise<{ events: DaemonEvent[]; cursor: number }> {
    if (!this.token) {
      return Promise.reject(
        new CliUsageError(
          "MissingAuthToken: no daemon token found (pass --data-dir, --token-file, or set SILAN_TOKEN)",
          2,
        ),
      );
    }
    try {
      this.assertSafeTokenTransport();
    } catch (err) {
      return Promise.reject(err);
    }
    const afterCursor = opts?.afterCursor ?? 0;
    const stopOnSynced = opts?.stopOnSynced ?? true;
    const maxEvents = opts?.maxEvents;
    const timeoutMs = opts?.timeoutMs ?? 5_000;
    const targetUrl = `${this.wsUrl}?afterCursor=${Math.max(0, Math.floor(afterCursor))}`;

    return new Promise((resolve, reject) => {
      const ws = new WebSocket(targetUrl, {
        headers: { authorization: `Bearer ${this.token}` },
      });
      const events: DaemonEvent[] = [];
      let cursor = afterCursor;
      let settled = false;

      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        opts?.signal?.removeEventListener("abort", onAbort);
        try {
          ws.close();
        } catch {
          // ignore
        }
        if (err) reject(err);
        else resolve({ events, cursor });
      };

      const onAbort = () => finish();
      if (opts?.signal) {
        if (opts.signal.aborted) {
          finish();
          return;
        }
        opts.signal.addEventListener("abort", onAbort, { once: true });
      }

      const timer = setTimeout(() => {
        finish(new Error("WsEventStreamTimeout: timed out waiting for daemon WS events"));
      }, timeoutMs);

      ws.on("message", (raw) => {
        try {
          const msg = JSON.parse(raw.toString("utf8")) as {
            type?: string;
            event?: DaemonEvent;
            cursor?: number;
          };
          if (msg.type === "event" && msg.event) {
            events.push(msg.event);
            cursor = Math.max(cursor, msg.event.cursor);
            opts?.onEvent?.(msg.event);
            if (maxEvents !== undefined && events.length >= maxEvents) {
              finish();
            }
          } else if (msg.type === "synced") {
            if (typeof msg.cursor === "number") cursor = Math.max(cursor, msg.cursor);
            if (stopOnSynced) finish();
          }
        } catch {
          // Ignore malformed frame
        }
      });

      ws.once("error", (err) => finish(err instanceof Error ? err : new Error(String(err))));
      ws.once("close", () => finish());
    });
  }
}
