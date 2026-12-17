import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { Deliberation, LivingSynthesis, TensionCard, TensionPredicate } from "../../contracts/src/index.ts";
import {
  IdSchema,
  TENSION_PREDICATES,
  TensionCardSchema,
  TensionPredicateSchema,
} from "../../contracts/src/index.ts";
import { runStrictWalTruncateAndVacuum } from "../../memory/src/index.ts";
import {
  computeDimensionOverlap,
  getNeighborWeight,
  inferStructuralProfile,
  PREDICATE_ONTOLOGY,
} from "./tension-ontology.ts";
import type { InferredPredicateScore } from "./tension-ontology.ts";

export const DEFAULT_TENSION_SILENCE_THRESHOLD = 0.72;

export interface CreateTensionCardInput {
  id?: string;
  spaceId: string;
  compartmentId: string;
  /** Canonical predicate from contracts TENSION_PREDICATES (30 structural predicates). */
  predicate?: TensionPredicate;
  /** Alias for predicate. */
  predicateId?: TensionPredicate;
  deNounedSkeleton?: string;
  /** Alias for deNounedSkeleton. */
  abstractSkeleton?: string;
  anchor?: string;
  /** Alias for anchor. */
  domainAnchor?: string;
  evidenceQuote: string;
  confidence?: number;
  silenceThreshold?: number;
  createdAtMs?: number;
}

export interface DeepWorkWrapUpInput {
  spaceId: string;
  compartmentId: string;
  nowMs?: number;
  /** Optional explicit structured candidates (e.g., distilled by work beat). */
  candidates?: readonly CreateTensionCardInput[];
  /** Optional session evidence passages / open tensions / deliberations for deterministic extraction. */
  sessionNotes?: readonly { anchor: string; text: string; evidenceQuote?: string }[];
  deliberations?: readonly Deliberation[];
  synthesis?: LivingSynthesis;
  /** Cap cards per wrap-up (clamped to 1..3 per spec). */
  maxCards?: number;
}

export interface RetrieveTensionCardsQuery {
  text?: string;
  predicate?: TensionPredicate;
  predicateId?: TensionPredicate;
  spaceId?: string;
  /** If true, restricts retrieval strictly to other spaces (pure cross-domain recall). */
  excludeSpaceId?: string;
  /** Caller space used with canonicalizeCrossSpaceScoring to detect foreign cards. */
  callerSpaceId?: string | null;
  /** When true, foreign-space cards are scored strictly via canonical ontology skeleton (zero lexical oracle). */
  canonicalizeCrossSpaceScoring?: boolean;
  /** Strict silence gate (default 0.72). Candidates below max(minScore, card.silenceThreshold) are dropped. */
  minScore?: number;
  limit?: number;
}

export interface TensionCardHit {
  card: TensionCard;
  score: number;
  stage1PredicateScore: number;
  matchType: "exact_predicate" | "neighbor_predicate";
  matchedQueryPredicate: TensionPredicate;
  sharedKeywords: string[];
}

export interface RetrieveTensionCardsResult {
  hits: TensionCardHit[];
  silent: boolean;
  minScoreApplied: number;
  inferredPredicates: InferredPredicateScore[];
}

interface TensionCardRow {
  id: string;
  space_id: string;
  compartment_id: string;
  predicate: TensionPredicate;
  de_nouned_skeleton: string;
  anchor: string;
  evidence_quote: string;
  confidence: number;
  silence_threshold: number;
  created_at_ms: number;
}

const STOPWORDS = new Set([
  "the", "and", "for", "that", "with", "this", "from", "into", "when", "than", "then",
  "they", "them", "their", "while", "where", "which", "over", "under", "only", "more",
  "less", "most", "very", "have", "been", "being", "will", "would", "could", "should",
  "does", "doing", "done", "make", "makes", "made", "without", "within", "across",
  "through", "because", "before", "after", "while", "once", "both", "each", "every",
]);

/**
 * Strips concrete URLs, raw file paths, email addresses, and host:port endpoints
 * so TensionCard skeletons stay strictly domain-neutral and pass TensionCardSchema.
 */
export function deNounText(raw: string): string {
  return raw
    .replace(/\b(?:https?|ftp|file|s3|gs):\/\/\S+/gi, "[external resource]")
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[actor]")
    .replace(/(?:^|[\s"'(`])(?:(?:~|\.{1,2})?[\\/][A-Za-z0-9._-]+(?:[\\/][A-Za-z0-9._-]+)+|[A-Za-z]:[\\/][^\s"'`]+)/g, " [artifact]")
    .replace(/\b[A-Za-z0-9._-]+[\\/][A-Za-z0-9._-]+\.[A-Za-z0-9]{1,8}\b/g, "[artifact]")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenizeContentWords(text: string): Set<string> {
  const raw = text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
  const out = new Set<string>();
  for (const tok of raw) {
    if (!STOPWORDS.has(tok)) out.add(tok);
  }
  return out;
}

function mapTensionCardRow(row: TensionCardRow): TensionCard {
  return TensionCardSchema.parse({
    id: row.id,
    spaceId: row.space_id,
    compartmentId: row.compartment_id,
    predicate: row.predicate,
    deNounedSkeleton: row.de_nouned_skeleton,
    anchor: row.anchor,
    evidenceQuote: row.evidence_quote,
    confidence: row.confidence,
    silenceThreshold: row.silence_threshold,
    createdAtMs: row.created_at_ms,
  });
}

export function createTensionCard(input: CreateTensionCardInput): TensionCard {
  const predicate = TensionPredicateSchema.parse(input.predicate ?? input.predicateId);
  const rawSkeleton = input.deNounedSkeleton ?? input.abstractSkeleton ?? PREDICATE_ONTOLOGY[predicate].canonicalSkeleton;
  const deNounedSkeleton = deNounText(rawSkeleton);
  const anchor = (input.anchor ?? input.domainAnchor ?? predicate).trim();

  return TensionCardSchema.parse({
    id: input.id ?? `tc_${crypto.randomUUID().slice(0, 12)}`,
    spaceId: input.spaceId,
    compartmentId: input.compartmentId,
    predicate,
    deNounedSkeleton,
    anchor,
    evidenceQuote: input.evidenceQuote.trim(),
    confidence: input.confidence ?? 0.85,
    silenceThreshold: input.silenceThreshold ?? DEFAULT_TENSION_SILENCE_THRESHOLD,
    createdAtMs: input.createdAtMs ?? Date.now(),
  });
}

/**
 * Deep-work wrap-up TensionCard extractor (1..3 cards per session, 0 LLM calls).
 * Accepts structured candidates and/or deterministically distills from session notes,
 * deliberations, and LivingSynthesis openTensions, deduplicating by predicate.
 */
export function extractTensionCards(input: DeepWorkWrapUpInput): TensionCard[] {
  const now = input.nowMs ?? Date.now();
  const maxCards = Math.min(3, Math.max(1, Math.floor(input.maxCards ?? 3)));
  const byPredicate = new Map<TensionPredicate, TensionCard>();

  if (input.candidates) {
    for (const c of input.candidates) {
      const card = createTensionCard({
        ...c,
        spaceId: c.spaceId || input.spaceId,
        compartmentId: c.compartmentId || input.compartmentId,
        createdAtMs: c.createdAtMs ?? now,
      });
      const prev = byPredicate.get(card.predicate);
      if (!prev || card.confidence > prev.confidence) {
        byPredicate.set(card.predicate, card);
      }
    }
  }

  const passages: Array<{ anchor: string; text: string; evidenceQuote: string }> = [];
  for (const note of input.sessionNotes ?? []) {
    if (note.text.trim()) {
      passages.push({
        anchor: note.anchor.trim() || "session-note",
        text: note.text.trim(),
        evidenceQuote: (note.evidenceQuote ?? note.text).trim().slice(0, 1000),
      });
    }
  }
  for (const d of input.deliberations ?? []) {
    const rej = d.rejectedOptions.map((r) => `${r.option}: ${r.reason}`).join("; ");
    const combined = `${d.question} ${d.rationale} ${rej}`.trim();
    passages.push({
      anchor: `deliberation:${d.id}`,
      text: combined,
      evidenceQuote: (d.evidenceQuotes[0] ?? d.rationale).trim().slice(0, 1000),
    });
  }
  if (input.synthesis) {
    for (const line of input.synthesis.openTensions) {
      passages.push({
        anchor: `synthesis:${line.id}`,
        text: line.text,
        evidenceQuote: line.evidenceQuote,
      });
    }
  }

  for (const passage of passages) {
    const inferred = inferStructuralProfile(passage.text);
    const best = inferred[0];
    if (!best || best.score < 0.62) continue;
    const spec = PREDICATE_ONTOLOGY[best.predicate];
    const card = createTensionCard({
      spaceId: input.spaceId,
      compartmentId: input.compartmentId,
      predicate: best.predicate,
      deNounedSkeleton: spec.canonicalSkeleton,
      anchor: passage.anchor,
      evidenceQuote: passage.evidenceQuote,
      confidence: Math.min(0.98, Math.max(0.65, best.score)),
      createdAtMs: now,
    });
    const prev = byPredicate.get(card.predicate);
    if (!prev || card.confidence > prev.confidence) {
      byPredicate.set(card.predicate, card);
    }
  }

  return [...byPredicate.values()]
    .sort((a, b) => b.confidence - a.confidence || a.predicate.localeCompare(b.predicate))
    .slice(0, maxCards);
}

/**
 * Evaluates a card's alignment with a structural query using two-stage scoring:
 * - Stage 1: Exact or ontology-neighbor structural predicate recall
 * - Stage 2: Structural dimension + skeleton alignment + subtle lexical tie-breaker + silence gate
 */
export function retrieveTensionCardsFromList(
  cards: readonly TensionCard[],
  query: RetrieveTensionCardsQuery,
): RetrieveTensionCardsResult {
  const minScore = query.minScore ?? DEFAULT_TENSION_SILENCE_THRESHOLD;
  const limit = Math.min(50, Math.max(1, Math.floor(query.limit ?? 5)));
  const explicitPred = query.predicate ?? query.predicateId;

  const inferredPredicates: InferredPredicateScore[] = query.text
    ? inferStructuralProfile(query.text)
    : [];

  const queryPredicateWeights = new Map<TensionPredicate, number>();
  if (explicitPred) {
    const valid = TensionPredicateSchema.parse(explicitPred);
    queryPredicateWeights.set(valid, 1.0);
  }
  for (const inf of inferredPredicates) {
    if (inf.score < 0.6) continue;
    const prev = queryPredicateWeights.get(inf.predicate) ?? 0;
    if (inf.score > prev) queryPredicateWeights.set(inf.predicate, inf.score);
  }

  if (queryPredicateWeights.size === 0) {
    return { hits: [], silent: true, minScoreApplied: minScore, inferredPredicates };
  }

  const queryTokens = query.text ? tokenizeContentWords(query.text) : new Set<string>();
  const hits: TensionCardHit[] = [];

  for (const card of cards) {
    if (query.spaceId && card.spaceId !== query.spaceId) continue;
    if (query.excludeSpaceId && card.spaceId === query.excludeSpaceId) continue;

    // Stage 1: Structural predicate exact or neighbor recall (strictly pruned below 0.60)
    let bestStage1 = 0;
    let bestMatchType: "exact_predicate" | "neighbor_predicate" = "neighbor_predicate";
    let bestQueryPred: TensionPredicate = TENSION_PREDICATES[0];

    for (const [qPred, qWeight] of queryPredicateWeights.entries()) {
      const edge = getNeighborWeight(qPred, card.predicate);
      if (edge <= 0) continue;
      const candidateStage1 = qWeight * edge;
      if (candidateStage1 > bestStage1) {
        bestStage1 = candidateStage1;
        bestMatchType = qPred === card.predicate ? "exact_predicate" : "neighbor_predicate";
        bestQueryPred = qPred;
      }
    }

    if (bestStage1 < 0.6) continue;

    // Stage 2: Card-skeleton-dependent structural & lexical reranking (never inflates weak Stage 1 matches)
    const isRedactedForeign =
      query.canonicalizeCrossSpaceScoring === true &&
      (query.callerSpaceId === undefined || query.callerSpaceId === null || card.spaceId !== query.callerSpaceId);
    const scoringSkeleton = isRedactedForeign
      ? PREDICATE_ONTOLOGY[card.predicate].canonicalSkeleton
      : card.deNounedSkeleton;

    const dimOverlap = computeDimensionOverlap(bestQueryPred, card.predicate);
    const skeletonProfile = inferStructuralProfile(scoringSkeleton);
    const skeletonPredicateFit =
      skeletonProfile.find((p) => p.predicate === card.predicate)?.score ??
      Math.max(
        0,
        ...skeletonProfile.map((p) => p.score * getNeighborWeight(p.predicate, card.predicate)),
      );
    const skeletonFacetScore = 0.6 * skeletonPredicateFit + 0.4 * dimOverlap;

    const sharedKeywords: string[] = [];
    let lexicalOverlap = 0;
    if (!isRedactedForeign) {
      const cardTokens = tokenizeContentWords(scoringSkeleton);
      for (const tok of queryTokens) {
        if (cardTokens.has(tok)) sharedKeywords.push(tok);
      }
      const unionSize = queryTokens.size + cardTokens.size - sharedKeywords.length;
      lexicalOverlap = unionSize > 0 ? sharedKeywords.length / unionSize : 0;
    }

    const structuralMultiplier = 0.66 + 0.34 * skeletonFacetScore + Math.min(0.05, lexicalOverlap * 0.12);
    const finalScore = Math.min(1, bestStage1 * structuralMultiplier * (0.92 + 0.08 * card.confidence));

    const effectiveThreshold = Math.max(minScore, card.silenceThreshold);
    if (finalScore >= effectiveThreshold) {
      hits.push({
        card,
        score: Number(finalScore.toFixed(4)),
        stage1PredicateScore: Number(bestStage1.toFixed(4)),
        matchType: bestMatchType,
        matchedQueryPredicate: bestQueryPred,
        sharedKeywords: sharedKeywords.sort(),
      });
    }
  }

  hits.sort((a, b) => b.score - a.score || b.card.confidence - a.card.confidence || a.card.id.localeCompare(b.card.id));
  const limited = hits.slice(0, limit);
  return {
    hits: limited,
    silent: limited.length === 0,
    minScoreApplied: minScore,
    inferredPredicates,
  };
}

/**
 * Rebuildable Ring-1.5 SQLite store for TensionCards tagged with compartment_id.
 */
export class TensionCardStore {
  private readonly db: DatabaseSync;
  private readonly ownsDb: boolean;
  private closed = false;

  constructor(opts: { db?: DatabaseSync; dbPath?: string } = {}) {
    this.ownsDb = !opts.db;
    this.db = opts.db ?? new DatabaseSync(opts.dbPath ?? ":memory:");
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS tension_cards (
        id TEXT PRIMARY KEY,
        space_id TEXT NOT NULL,
        compartment_id TEXT NOT NULL,
        predicate TEXT NOT NULL,
        de_nouned_skeleton TEXT NOT NULL,
        anchor TEXT NOT NULL,
        evidence_quote TEXT NOT NULL,
        confidence REAL NOT NULL,
        silence_threshold REAL NOT NULL,
        created_at_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_tension_cards_predicate ON tension_cards(predicate);
      CREATE INDEX IF NOT EXISTS idx_tension_cards_compartment ON tension_cards(compartment_id);
      CREATE INDEX IF NOT EXISTS idx_tension_cards_space ON tension_cards(space_id);
    `);
  }

  saveCard(input: CreateTensionCardInput): TensionCard {
    const card = createTensionCard(input);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const existing = this.db
        .prepare(`SELECT space_id, compartment_id FROM tension_cards WHERE id = ?`)
        .get(card.id) as { space_id: string; compartment_id: string } | undefined;
      if (existing && (existing.space_id !== card.spaceId || existing.compartment_id !== card.compartmentId)) {
        throw new Error(
          `CrossSpaceTensionOverwriteDenied: tension card '${card.id}' belongs to a different space or compartment`,
        );
      }
      if (existing) {
        this.db
          .prepare(
            `UPDATE tension_cards
             SET predicate = ?, de_nouned_skeleton = ?, anchor = ?, evidence_quote = ?,
                 confidence = ?, silence_threshold = ?, created_at_ms = ?
             WHERE id = ? AND space_id = ? AND compartment_id = ?`,
          )
          .run(
            card.predicate,
            card.deNounedSkeleton,
            card.anchor,
            card.evidenceQuote,
            card.confidence,
            card.silenceThreshold,
            card.createdAtMs,
            card.id,
            card.spaceId,
            card.compartmentId,
          );
      } else {
        this.db
          .prepare(
            `INSERT INTO tension_cards(
               id, space_id, compartment_id, predicate, de_nouned_skeleton,
               anchor, evidence_quote, confidence, silence_threshold, created_at_ms
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            card.id,
            card.spaceId,
            card.compartmentId,
            card.predicate,
            card.deNounedSkeleton,
            card.anchor,
            card.evidenceQuote,
            card.confidence,
            card.silenceThreshold,
            card.createdAtMs,
          );
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
    return card;
  }

  extractAndSaveWrapUp(input: DeepWorkWrapUpInput): TensionCard[] {
    const cards = extractTensionCards(input);
    for (const card of cards) {
      this.saveCard(card);
    }
    return cards;
  }

  listCards(opts?: { spaceId?: string; predicate?: TensionPredicate }): TensionCard[] {
    const where: string[] = [];
    const params: string[] = [];
    if (opts?.spaceId) {
      where.push(`space_id = ?`);
      params.push(opts.spaceId);
    }
    if (opts?.predicate) {
      where.push(`predicate = ?`);
      params.push(TensionPredicateSchema.parse(opts.predicate));
    }
    const clause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM tension_cards ${clause} ORDER BY created_at_ms DESC, id ASC`)
      .all(...params) as unknown as TensionCardRow[];
    return rows.map(mapTensionCardRow);
  }

  retrieve(query: RetrieveTensionCardsQuery): RetrieveTensionCardsResult {
    const cards = this.listCards(query.spaceId ? { spaceId: query.spaceId } : undefined);
    return retrieveTensionCardsFromList(cards, query);
  }

  purgeCompartment(compartmentId: string, opts?: { inExistingTx?: boolean }): number {
    const valid = IdSchema.parse(compartmentId);
    const res = this.db.prepare(`DELETE FROM tension_cards WHERE compartment_id = ?`).run(valid);
    if (!opts?.inExistingTx) {
      runStrictWalTruncateAndVacuum(this.db, `tension:${valid}`);
    }
    return Number(res.changes);
  }

  close(): void {
    if (this.closed) return;
    if (this.ownsDb) this.db.close();
    this.closed = true;
  }
}
