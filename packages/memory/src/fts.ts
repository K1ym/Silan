import type { DatabaseSync } from "node:sqlite";

const CJK_CHAR_RX = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const SCRIPT_SEGMENT_RX =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+|[^\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;
const CHUNK_SPLIT_RX =
  /[\s,;!?()[\]{}<>"'`~@#$%^&*+=|\\/\u3000-\u303F\uFF01-\uFF0F\uFF1A-\uFF20\uFF3B-\uFF40\uFF5B-\uFF65·—…]+/u;

export interface ParsedSearchQuery {
  raw: string;
  allTokens: string[];
  longTokens: string[];
  shortTokens: string[];
  cjkTrigrams: string[];
  cjkBigrams: string[];
}

export function codePointLength(str: string): number {
  return Array.from(str).length;
}

export function escapeSqlLike(term: string): string {
  return term.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export function quoteFtsTerm(term: string): string {
  return `"${term.replace(/"/g, '""')}"`;
}

function splitChunkIntoTokens(chunk: string): string[] {
  // Split standalone dots/colons while keeping version numbers like 0.3.1 or hyphenated IDs like Ring-0.
  const subParts = chunk
    .split(/(?<!\d)\.(?!\d)|:(?!\/\/)/g)
    .map((p) => p.replace(/^[-_.:]+|[-_.:]+$/g, ""))
    .filter((p) => p.length > 0);

  const out: string[] = [];
  for (const part of subParts) {
    const segments = part.match(SCRIPT_SEGMENT_RX);
    if (!segments) continue;
    for (const seg of segments) {
      const cleaned = seg.replace(/^[-_]+|[-_]+$/g, "");
      if (cleaned.length > 0) out.push(cleaned);
    }
  }
  return out;
}

/**
 * Splits a bilingual CJK/Latin search query into normalized tokens, separating
 * >= 3 code-point tokens (handled by SQLite FTS5 trigram) from 1-2 code-point tokens
 * (handled by token-level SQL LIKE intersection/weighted fallback) and generating
 * bounded CJK sub-grams for long unspaced Chinese phrases.
 */
export function parseSearchQuery(rawQuery: string): ParsedSearchQuery {
  const raw = rawQuery.replace(/\u0000/g, " ").trim();
  if (!raw) {
    return { raw: "", allTokens: [], longTokens: [], shortTokens: [], cjkTrigrams: [], cjkBigrams: [] };
  }

  const seen = new Set<string>();
  const allTokens: string[] = [];
  for (const chunk of raw.split(CHUNK_SPLIT_RX)) {
    if (!chunk) continue;
    for (const tok of splitChunkIntoTokens(chunk)) {
      const key = tok.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        allTokens.push(tok);
      }
    }
  }

  // Fallback for purely symbolic queries (e.g. "C++" or punctuation)
  if (allTokens.length === 0) {
    allTokens.push(raw);
  }

  const cappedTokens = allTokens.slice(0, 16);
  const longTokens: string[] = [];
  const shortTokens: string[] = [];
  const cjkTrigramSet = new Set<string>();
  const cjkBigramSet = new Set<string>();

  for (const tok of cappedTokens) {
    const chars = Array.from(tok);
    if (chars.length >= 3) {
      longTokens.push(tok);
    } else {
      shortTokens.push(tok);
    }
    if (CJK_CHAR_RX.test(tok) && chars.length >= 4) {
      for (let i = 0; i <= chars.length - 3 && cjkTrigramSet.size < 14; i++) {
        cjkTrigramSet.add(chars.slice(i, i + 3).join(""));
      }
      for (let i = 0; i <= chars.length - 2 && cjkBigramSet.size < 14; i++) {
        cjkBigramSet.add(chars.slice(i, i + 2).join(""));
      }
    }
  }

  return {
    raw,
    allTokens: cappedTokens,
    longTokens,
    shortTokens,
    cjkTrigrams: [...cjkTrigramSet],
    cjkBigrams: [...cjkBigramSet],
  };
}

export function buildTokenLikeFilter(
  columns: readonly string[],
  tokens: readonly string[],
  combinator: "AND" | "OR",
): { clause: string; params: string[] } {
  if (tokens.length === 0 || columns.length === 0) {
    return { clause: "1 = 1", params: [] };
  }
  const groups: string[] = [];
  const params: string[] = [];
  for (const tok of tokens) {
    const pattern = `%${escapeSqlLike(tok)}%`;
    const colChecks = columns.map((col) => `${col} LIKE ? ESCAPE '\\'`);
    groups.push(`(${colChecks.join(" OR ")})`);
    for (let i = 0; i < columns.length; i++) params.push(pattern);
  }
  return {
    clause: `(${groups.join(` ${combinator} `)})`,
    params,
  };
}

export function scoreTextMatch(
  fields: { title: string; body: string; extra?: string },
  parsed: ParsedSearchQuery,
  opts?: { bm25Rank?: number; baseWeight?: number },
): number {
  const titleLower = fields.title.toLowerCase();
  const bodyLower = `${fields.body} ${fields.extra ?? ""}`.toLowerCase();
  const combinedLower = `${titleLower} ${bodyLower}`;

  const totalTokens = Math.max(1, parsed.allTokens.length);
  let matchedUnits = 0;
  let titleHits = 0;

  for (const tok of parsed.allTokens) {
    const lower = tok.toLowerCase();
    if (titleLower.includes(lower)) {
      matchedUnits += 1;
      titleHits += 1;
    } else if (bodyLower.includes(lower)) {
      matchedUnits += 1;
    } else if (CJK_CHAR_RX.test(tok) && codePointLength(tok) >= 4) {
      const chars = Array.from(tok);
      const grams: string[] = [];
      for (let i = 0; i <= chars.length - 2; i++) {
        grams.push(chars.slice(i, i + 2).join(""));
      }
      if (grams.length > 0) {
        const hitGrams = grams.filter((g) => combinedLower.includes(g)).length;
        if (hitGrams > 0) {
          matchedUnits += 0.75 * (hitGrams / grams.length);
          if (grams.some((g) => titleLower.includes(g))) titleHits += 0.5;
        }
      }
    }
  }

  const coverage = Math.min(1, matchedUnits / totalTokens);
  const titleBoost = Math.min(0.18, (titleHits / totalTokens) * 0.18);
  const exactPhraseBoost = combinedLower.includes(parsed.raw.toLowerCase()) ? 0.08 : 0;

  let baseScore: number;
  if (opts?.bm25Rank !== undefined && Number.isFinite(opts.bm25Rank)) {
    const bm25Score = 1 / (1 + Math.exp(opts.bm25Rank * 0.5));
    baseScore = 0.45 * bm25Score + 0.45 * coverage + titleBoost + exactPhraseBoost;
  } else {
    baseScore = 0.25 + 0.55 * coverage + titleBoost + exactPhraseBoost;
  }

  const weight = opts?.baseWeight ?? 1;
  return Number(Math.min(1, Math.max(0.01, baseScore * weight)).toFixed(6));
}

export function ftsTableNeedsTrigramUpgrade(db: DatabaseSync, tableName: string): {
  exists: boolean;
  needsUpgrade: boolean;
} {
  const row = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(tableName) as { sql: string | null } | undefined;
  if (!row || !row.sql) {
    return { exists: false, needsUpgrade: false };
  }
  const hasTrigram = /tokenize\s*=\s*['"]?trigram['"]?/i.test(row.sql);
  return { exists: true, needsUpgrade: !hasTrigram };
}

/**
 * Wraps an idempotent FTS5 trigram rebuild inside a SAVEPOINT so schema init works safely
 * both standalone and inside an existing outer transaction with zero partial state on error.
 */
export function runFtsMigrationInSavepoint(db: DatabaseSync, savepointName: string, fn: () => void): void {
  db.exec(`SAVEPOINT ${savepointName}`);
  try {
    fn();
    db.exec(`RELEASE SAVEPOINT ${savepointName}`);
  } catch (err) {
    try {
      db.exec(`ROLLBACK TO SAVEPOINT ${savepointName}`);
      db.exec(`RELEASE SAVEPOINT ${savepointName}`);
    } catch {
      // ignore secondary rollback failure
    }
    throw err;
  }
}
