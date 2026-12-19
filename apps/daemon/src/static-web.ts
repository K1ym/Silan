import fs from "node:fs";
import path from "node:path";
import type { Hono } from "hono";
import type { DaemonVariables } from "./routes.ts";

const MIME_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".map": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".avif": "image/avif", ".gif": "image/gif",
  ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf",
  ".wasm": "application/wasm", ".txt": "text/plain; charset=utf-8",
};
const STRICT_ASSET_EXTS = new Set(Object.keys(MIME_TYPES).filter((e) => e !== ".html"));

function isReservedPath(p: string): boolean {
  return p === "/api" || p.startsWith("/api/") || p === "/ws" || p.startsWith("/ws/") ||
    p === "/health" || p.startsWith("/health/") || p === "/oauth" || p.startsWith("/oauth/");
}

function readContainedFile(
  realRoot: string,
  relPath: string,
): { ok: true; data: Buffer; ext: string } | { ok: false; status: 403 | 404 } {
  const candidate = path.resolve(realRoot, relPath);
  if (candidate !== realRoot && !candidate.startsWith(realRoot + path.sep)) return { ok: false, status: 403 };
  let realTarget: string;
  try {
    if (fs.lstatSync(candidate).isSymbolicLink()) return { ok: false, status: 403 };
    realTarget = fs.realpathSync(candidate);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return { ok: false, status: code === "ENOENT" || code === "ENOTDIR" ? 404 : 403 };
  }
  if (realTarget !== realRoot && !realTarget.startsWith(realRoot + path.sep)) return { ok: false, status: 403 };
  let fd: number | null = null;
  try {
    fd = fs.openSync(candidate, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    if (!fs.fstatSync(fd).isFile()) return { ok: false, status: 404 };
    return { ok: true, data: fs.readFileSync(fd), ext: path.extname(realTarget).toLowerCase() };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return { ok: false, status: code === "ENOENT" || code === "ENOTDIR" ? 404 : 403 };
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

function buildStaticResponse(method: string, data: Buffer, ext: string, cacheControl: string): Response {
  const headers = new Headers({
    "content-type": MIME_TYPES[ext] ?? "application/octet-stream",
    "x-content-type-options": "nosniff",
    "cache-control": cacheControl,
    "content-length": String(data.byteLength),
  });
  if (ext === ".svg") headers.set("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'");
  return new Response(method === "HEAD" ? null : new Uint8Array(data), { status: 200, headers });
}

/** Mounts single-origin static SPA hosting strictly after `/health`, `/oauth/*`, and `/api/*`. */
export function registerStaticWebRoutes(app: Hono<{ Variables: DaemonVariables }>, opts: { webDistDir: string }): void {
  const realRoot = fs.realpathSync(opts.webDistDir);
  if (!fs.statSync(realRoot).isDirectory()) throw new Error(`InvalidWebDistDir: '${opts.webDistDir}' is not a directory`);

  app.on(["GET", "HEAD"], "*", (c) => {
    const rawPath = c.req.path;
    if (isReservedPath(rawPath)) return c.json({ error: "NotFound" }, 404);
    let decoded: string;
    try { decoded = decodeURIComponent(rawPath); } catch { return c.json({ error: "BadRequest" }, 400); }
    if (decoded.includes("\0") || decoded.includes("\\")) return c.json({ error: "BadRequest" }, 400);
    const segments = decoded.split("/").filter(Boolean);
    if (segments.some((s) => s.startsWith("."))) return c.json({ error: "Forbidden" }, 403);

    const ext = path.extname(decoded).toLowerCase();
    const isStrictAsset = decoded.startsWith("/assets/") || STRICT_ASSET_EXTS.has(ext);
    if (segments.length > 0) {
      const rel = segments.join(path.sep);
      const file = readContainedFile(realRoot, rel);
      if (file.ok) {
        const cc = rel === "index.html" ? "no-store" : decoded.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache";
        return buildStaticResponse(c.req.method.toUpperCase(), file.data, file.ext, cc);
      }
      if (file.status === 403) return c.json({ error: "Forbidden" }, 403);
      if (isStrictAsset) return c.json({ error: "NotFound" }, 404);
    }
    const indexFile = readContainedFile(realRoot, "index.html");
    if (!indexFile.ok) return c.json({ error: indexFile.status === 403 ? "Forbidden" : "NotFound" }, indexFile.status);
    return buildStaticResponse(c.req.method.toUpperCase(), indexFile.data, ".html", "no-store");
  });
}