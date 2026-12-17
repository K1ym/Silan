import type http from "node:http";

export interface FetchApp {
  fetch(request: Request): Response | Promise<Response>;
}

const DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024;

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
  const safeOriginHost = params.bindHost.includes(":") ? `[${params.bindHost}]` : params.bindHost;

  return (req, res) => {
    void (async () => {
      const rawUrl = req.url ?? "/";
      if (!rawUrl.startsWith("/")) {
        res.statusCode = 400;
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ error: "BadRequest: invalid request target" }));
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
        const url = new URL(rawUrl, `http://${safeOriginHost}`);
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
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done || res.writableEnded) break;
              if (value && value.byteLength > 0) {
                res.write(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
              }
            }
          } finally {
            await reader.cancel().catch(() => {});
            if (!res.writableEnded) res.end();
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
