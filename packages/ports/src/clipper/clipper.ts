import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { ClipWebRequest, ClippedSourceRecord } from "../../../contracts/src/v03-sovereignty.ts";
import { ClipWebRequestSchema, ClippedSourceRecordSchema } from "../../../contracts/src/v03-sovereignty.ts";
import { runStrictWalTruncateAndVacuum } from "../../../memory/src/index.ts";
import { extractReadableContent } from "./html-extract.ts";
import { safeFetchWebPage } from "./ssrf-guard.ts";
import type { ClipperHttpTransport, DnsLookupFn } from "./types.ts";

interface ClippedSourceRow {
  id: string;
  space_id: string;
  compartment_id: string | null;
  requested_url: string;
  final_url: string;
  canonical_url: string;
  title: string;
  excerpt: string;
  markdown: string;
  text_content: string;
  content_sha256: string;
  content_type: string;
  byte_length: number;
  clipped_at_ms: number;
}

function mapSourceRow(row: ClippedSourceRow, deduplicated: boolean): ClippedSourceRecord {
  return ClippedSourceRecordSchema.parse({
    id: row.id,
    spaceId: row.space_id,
    compartmentId: row.compartment_id,
    requestedUrl: row.requested_url,
    finalUrl: row.final_url,
    canonicalUrl: row.canonical_url,
    title: row.title,
    excerpt: row.excerpt,
    markdown: row.markdown,
    textContent: row.text_content,
    contentSha256: row.content_sha256,
    contentType: row.content_type,
    byteLength: row.byte_length,
    clippedAtMs: row.clipped_at_ms,
    deduplicated,
    readOnly: true,
  });
}

export interface WebClipperPortOptions {
  db?: DatabaseSync;
  dbPath?: string;
  dnsLookup?: DnsLookupFn;
  transport?: ClipperHttpTransport;
  nowMs?: () => number;
}

/**
 * SSRF-safe web & article clipper (F-03.05):
 * - Enforces strict http/https + DNS/IP SSRF blocking + redirect re-validation (<=3 hops) + <=2MB cap
 * - Extracts clean title, canonical URL, Markdown & text (stripping script/style/nav)
 * - Deduplicates clipped content per Space via SHA-256 and records read-only source ledger metadata
 */
export class WebClipperPort {
  private readonly db: DatabaseSync;
  private readonly ownsDb: boolean;
  private readonly dnsLookup?: DnsLookupFn;
  private readonly transport?: ClipperHttpTransport;
  private readonly nowMs: () => number;
  private closed = false;

  constructor(opts: WebClipperPortOptions = {}) {
    if (opts.db && opts.dbPath) {
      throw new Error("WebClipperPort: provide either db or dbPath, not both");
    }
    this.ownsDb = !opts.db;
    this.db = opts.db ?? new DatabaseSync(opts.dbPath ?? ":memory:");
    this.dnsLookup = opts.dnsLookup;
    this.transport = opts.transport;
    this.nowMs = opts.nowMs ?? (() => Date.now());
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA secure_delete = ON;

      CREATE TABLE IF NOT EXISTS clipped_sources (
        id TEXT PRIMARY KEY,
        space_id TEXT NOT NULL,
        compartment_id TEXT,
        requested_url TEXT NOT NULL,
        final_url TEXT NOT NULL,
        canonical_url TEXT NOT NULL,
        title TEXT NOT NULL,
        excerpt TEXT NOT NULL,
        markdown TEXT NOT NULL,
        text_content TEXT NOT NULL,
        content_sha256 TEXT NOT NULL,
        content_type TEXT NOT NULL,
        byte_length INTEGER NOT NULL,
        clipped_at_ms INTEGER NOT NULL,
        UNIQUE(space_id, content_sha256)
      );

      CREATE INDEX IF NOT EXISTS idx_clipped_sources_space ON clipped_sources(space_id, clipped_at_ms);
      CREATE INDEX IF NOT EXISTS idx_clipped_sources_compartment ON clipped_sources(compartment_id);
    `);
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("WebClipperPortClosed");
  }

  async clipUrl(rawReq: ClipWebRequest, opts?: { signal?: AbortSignal }): Promise<ClippedSourceRecord> {
    this.assertOpen();
    const req = ClipWebRequestSchema.parse(rawReq);

    const fetched = await safeFetchWebPage({
      url: req.url,
      maxBytes: req.maxBytes,
      timeoutMs: req.timeoutMs,
      maxRedirects: req.maxRedirects,
      dnsLookup: this.dnsLookup,
      transport: this.transport,
      signal: opts?.signal,
    });

    const rawBody = fetched.body.toString("utf8");
    const extracted = extractReadableContent({
      rawBody,
      contentType: fetched.contentType,
      finalUrl: fetched.finalUrl,
    });

    const contentSha256 = crypto
      .createHash("sha256")
      .update(extracted.textContent || extracted.markdown || rawBody, "utf8")
      .digest("hex");

    const now = this.nowMs();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const existing = this.db
        .prepare(`SELECT * FROM clipped_sources WHERE space_id = ? AND content_sha256 = ?`)
        .get(req.spaceId, contentSha256) as ClippedSourceRow | undefined;

      if (existing) {
        this.db.exec("COMMIT");
        return mapSourceRow(existing, true);
      }

      const id = `clip_${crypto.randomUUID()}`;
      this.db
        .prepare(
          `INSERT INTO clipped_sources(
             id, space_id, compartment_id, requested_url, final_url, canonical_url,
             title, excerpt, markdown, text_content, content_sha256, content_type, byte_length, clipped_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          req.spaceId,
          req.compartmentId ?? null,
          fetched.requestedUrl,
          fetched.finalUrl,
          extracted.canonicalUrl,
          extracted.title,
          extracted.excerpt,
          extracted.markdown,
          extracted.textContent,
          contentSha256,
          fetched.contentType,
          fetched.body.byteLength,
          now,
        );

      const inserted = this.db
        .prepare(`SELECT * FROM clipped_sources WHERE id = ?`)
        .get(id) as unknown as ClippedSourceRow;
      this.db.exec("COMMIT");
      return mapSourceRow(inserted, false);
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  listClippedSources(spaceId: string, limit = 100): ClippedSourceRecord[] {
    this.assertOpen();
    const safeLimit = Math.min(500, Math.max(1, Math.floor(limit)));
    const rows = this.db
      .prepare(`SELECT * FROM clipped_sources WHERE space_id = ? ORDER BY clipped_at_ms DESC LIMIT ?`)
      .all(spaceId, safeLimit) as unknown as ClippedSourceRow[];
    return rows.map((r) => mapSourceRow(r, false));
  }

  purgeCompartmentSources(compartmentId: string): number {
    this.assertOpen();
    const res = this.db.prepare(`DELETE FROM clipped_sources WHERE compartment_id = ?`).run(compartmentId);
    const changes = Number(res.changes);
    // Always run strict WAL TRUNCATE + VACUUM unconditionally so busy-reader retries scrub WAL residue (R2-B1).
    runStrictWalTruncateAndVacuum(this.db, `clipper:${compartmentId}`);
    return changes;
  }

  close(): void {
    if (this.closed) return;
    if (this.ownsDb) this.db.close();
    this.closed = true;
  }
}
