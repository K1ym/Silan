import type http from "node:http";
import { isLoopbackHost } from "./auth.ts";

export interface FetchApp {
  fetch(request: Request): Response | Promise<Response>;
}

const DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024;
const HOST_HEADER_RX = /^(\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+)(?::(\d{1,5}))?$/;
const NON_CANONICAL_PATH_RX = /(?:\/\/|\\|%2e|%2f|%5c|%00|\/\.\.?(?:\/|$))/i;

function resolveCanonicalOrigin(bindHost: string, rawHostHeader: string | undefined, localPort: number | undefined): string {
  const safeBindHost = bindHost.includes(":") && !bindHost.startsWith("[") ? `[${bindHost}]` : bindHost;
  const fallback =
    localPort && localPort !== 80 ? `http://${safeBindHost}:${localPort}` : `http://${safeBindHost}`;
  if (!rawHostHeader) return fallback;
  const trimmed = rawHostHeader.trim();
  const match = HOST_HEADER_RX.exec(trimmed);
  if (!match) return fallback;
  const headerHost = match[1];
  const headerPort = match[2] ? Number(match[2]) : 80;
  if (localPort && headerPort !== localPort) return fallback;

  const bareHeaderHost = headerHost.replace(/^\[|\]$/g, "").toLowerCase();
  const bareBindHost = bindHost.replace(/^\[|\]$/g, "").toLowerCase();
  if (isLoopbackHost(bareBindHost)) {
    // Prevent Host-header DPoP htu spoofing on loopback servers: only accept loopback hostnames matching bound port.
    return isLoopbackHost(bareHeaderHost) ? `http://${trimmed}` : fallback;
  }
  if (bareBindHost === "0.0.0.0" || bareBindHost === "::") {
    return `http://${trimmed}`;
  }
  return bareHeaderHost === bareBindHost ? `http://${trimmed}` : fallback;
}

class PayloadTooLargeError extends Error {
  constructor(limit: number) {
    super(`PayloadTooLarge: request body exceeds ${limit} bytes`);
    this.name = "PayloadTooLargeError";
  }
}

function readRequestBody(req: http.IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on("data", (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.byteLength;
      if (total > maxBytes) {
        req.pause();
        fail(new PayloadTooLargeError(maxBytes));
        return;
      }
      chunks.push(buf);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, total));
    });
    req.on("error", (err) => fail(err));
    req.on("aborted", () => fail(new Error("RequestAborted")));
  });
}

function copyHeadersToWeb(rawHeaders: http.IncomingHttpHeaders): Headers {
  const headers = new Headers();
  for (const [key, val] of Object.entries(rawHeaders)) {
    if (val === undefined) continue;
    if (Array.isArray(val)) {
      for (const item of val) headers.append(key, item);
    } else {
      headers.set(key, val);
    }
  }
  return headers;
}

/**
 * Bridges Node http.IncomingMessage/ServerResponse to Hono's Web Standard app.fetch()
 * with strict body size enforcement. Scope-isolated response redaction is enforced inside
 * authenticated Hono middleware; uncaught 500s never echo raw error messages or stacks.
 */
export function createNodeHonoHandler(params: {
  app: FetchApp;
  bindHost: string;
  maxBodyBytes?: number;
}): (req: http.IncomingMessage, res: http.ServerResponse) => void {
  const maxBodyBytes = params.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;

  return (req, res) => {
    void (async () => {
      const rawUrl = req.url ?? "/";
      const rawPathOnly = rawUrl.split("?", 1)[0] ?? rawUrl;
      if (!rawUrl.startsWith("/") || NON_CANONICAL_PATH_RX.test(rawPathOnly)) {
        res.statusCode = 400;
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ error: "BadRequest: invalid or non-canonical request path" }));
        return;
      }

      const method = (req.method ?? "GET").toUpperCase();
      const hasBody = method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
      const contentLengthHeader = req.headers["content-length"];
      if (hasBody && contentLengthHeader !== undefined) {
        const declared = Number(contentLengthHeader);
        if (Number.isFinite(declared) && declared > maxBodyBytes) {
          res.statusCode = 413;
          res.setHeader("connection", "close");
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ error: `PayloadTooLarge: limit is ${maxBodyBytes} bytes` }));
          return;
        }
      }

      const ac = new AbortController();
      const onClose = () => {
        if (!res.writableEnded) ac.abort();
      };
      res.once("close", onClose);

      try {
        const bodyBuf = hasBody ? await readRequestBody(req, maxBodyBytes) : undefined;
        const origin = resolveCanonicalOrigin(
          params.bindHost,
          typeof req.headers.host === "string" ? req.headers.host : undefined,
          req.socket?.localPort,
        );
        const url = new URL(rawUrl, origin);
        const webReq = new Request(url, {
          method,
          headers: copyHeadersToWeb(req.headers),
          body: bodyBuf && bodyBuf.byteLength > 0 ? new Uint8Array(bodyBuf) : undefined,
          signal: ac.signal,
        });

        const webRes = await params.app.fetch(webReq);
        res.statusCode = webRes.status;
        webRes.headers.forEach((value, key) => {
          res.setHeader(key, value);
        });

        if (method === "HEAD" || !webRes.body) {
          res.end();
          return;
        }

        const contentType = webRes.headers.get("content-type") ?? "";
        if (contentType.includes("text/event-stream")) {
          res.removeHeader("content-length");
          res.flushHeaders?.();
          const reader = webRes.body.getReader();
          const onAbortSse = () => {
            void reader.cancel().catch(() => {});
          };
          ac.signal.addEventListener("abort", onAbortSse, { once: true });
          try {
            while (true) {
              if (res.writableEnded || res.destroyed || ac.signal.aborted) break;
              const { done, value } = await reader.read();
              if (done || res.writableEnded || res.destroyed || ac.signal.aborted) break;
              if (value && value.byteLength > 0) {
                res.write(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
              }
            }
          } finally {
            ac.signal.removeEventListener("abort", onAbortSse);
            await reader.cancel().catch(() => {});
            if (!res.writableEnded && !res.destroyed) res.end();
          }
          return;
        }

        const outBuf = Buffer.from(await webRes.arrayBuffer());
        res.setHeader("content-length", outBuf.byteLength);
        res.end(outBuf);
      } catch (err) {
        if (res.writableEnded) return;
        if (err instanceof PayloadTooLargeError) {
          res.statusCode = 413;
          res.setHeader("connection", "close");
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ error: err.message }));
          return;
        }
        res.statusCode = 500;
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ error: "InternalServerError" }));
      } finally {
        res.off("close", onClose);
      }
    })();
  };
}
