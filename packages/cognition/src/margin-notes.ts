import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { CompartmentIdSchema, IdSchema, SpaceIdSchema } from "../../contracts/src/common.ts";
import { MarginNoteSchema, MarginNoteTriggerSchema } from "../../contracts/src/v03-cognition.ts";
import type { MarginNote, MarginNoteStatus, MarginNoteTrigger } from "../../contracts/src/v03-cognition.ts";
import { runStrictWalTruncateAndVacuum, toUtcDayKey } from "../../memory/src/index.ts";
import { NoteBoundaryError } from "../../notes/src/index.ts";
import type { NoteDocument, ReadNoteSectionResult } from "../../notes/src/index.ts";
import { tokenizeBilingualWords } from "./bilingual-tokens.ts";

export type { MarginNote, MarginNoteStatus, MarginNoteTrigger };

export const MAX_IDLE_MARGIN_QUOTA_RATIO = 0.05;
export const AUTO_ARCHIVE_IGNORE_THRESHOLD = 2;
export const MIN_GENERATOR_RESERVE_USD = 0.001;

export class MarginNoteValidationError extends Error {
  constructor(message: string) { super(message); this.name = "MarginNoteValidationError"; }
}

export class MarginNoteNotFoundError extends Error {
  readonly marginNoteId: string;
  constructor(marginNoteId: string) {
    super(`MarginNoteNotFound: '${marginNoteId}' does not exist`);
    this.name = "MarginNoteNotFoundError";
    this.marginNoteId = marginNoteId;
  }
}

export interface ReadOnlyNoteReader {
  getNote(noteId: string, opts?: { spaceId?: string }): NoteDocument | null;
  readSection(noteId: string, sectionId: string, opts?: { spaceId?: string }): ReadNoteSectionResult | null;
}

export interface LocalCollisionCheckResult {
  collided: boolean;
  fingerprint: string;
  sharedTokens: string[];
  discrepantNumbers: string[];
  reason: string;
}

export interface MarginNoteDraftOutput {
  title: string;
  body: string;
  evidenceQuote: string;
  actualCostUsd?: number;
}

export interface EvaluateMarginNoteInput {
  spaceId: string;
  compartmentId: string;
  /** Additional source compartments (e.g. commitment/folder source) whose shred must also purge this margin note. */
  sourceCompartmentIds?: readonly string[];
  noteId: string;
  sectionId?: string | null;
  blockId?: string | null;
  trigger: MarginNoteTrigger;
  triggerSummary: string;
  triggerText: string;
  noteReader: ReadOnlyNoteReader;
  /** Optional lower cap override; may NEVER raise above the store's configured dailyBudgetUsd. */
  dailyBudgetUsd?: number;
  estimatedCostUsd?: number;
  nowMs?: number;
  generateDraft?: (ctx: {
    targetText: string;
    triggerSummary: string;
    triggerText: string;
    collision: LocalCollisionCheckResult;
  }) => Promise<MarginNoteDraftOutput> | MarginNoteDraftOutput;
}

export interface EvaluateMarginNoteResult {
  created: boolean;
  marginNote: MarginNote | null;
  reason: "created" | "no_local_collision" | "duplicate_collision" | "idle_quota_exceeded" | "target_not_found";
  llmCalls: number;
  spentCostUsd: number;
  remainingIdleBudgetUsd: number;
  collision?: LocalCollisionCheckResult;
}

interface MarginNoteRow {
  id: string; space_id: string; compartment_id: string; note_id: string;
  section_id: string | null; block_id: string | null;
  trigger_kind: MarginNoteTrigger; collision_fingerprint: string;
  title: string; body: string; evidence_quote: string; status: MarginNoteStatus;
  ignore_count: number; estimated_cost_usd: number; created_at_ms: number; updated_at_ms: number;
}

const MARGIN_NOTE_EXTRA_STOPWORDS = new Set([
  "note", "draft", "file", "update", "section", "block", "item",
  "笔记", "草稿", "文件", "更新", "章节", "条目",
]);

function extractKeyTokens(text: string): Set<string> {
  return new Set(tokenizeBilingualWords(text, { extraStopwords: MARGIN_NOTE_EXTRA_STOPWORDS }));
}

function extractNumbers(text: string): Set<string> {
  const raw = text.normalize("NFKC").match(/(?:\$|€|£|¥)?\d+(?:[.,]\d+)?%?/g) ?? [];
  return new Set(raw.map((r) => r.replace(/,/g, "")));
}

function skippedResult(
  reason: Exclude<EvaluateMarginNoteResult["reason"], "created">,
  remainingIdleBudgetUsd: number,
  collision?: LocalCollisionCheckResult,
  llmCalls = 0,
  spentCostUsd = 0,
): EvaluateMarginNoteResult {
  return { created: false, marginNote: null, reason, llmCalls, spentCostUsd, remainingIdleBudgetUsd, ...(collision ? { collision } : {}) };
}

/** Deterministic 0-LLM local collision check executed BEFORE spending any idle quota. */
export function checkLocalMarginCollision(params: {
  noteId: string; sectionId: string | null; blockId: string | null;
  trigger: MarginNoteTrigger; targetText: string; triggerText: string;
}): LocalCollisionCheckResult {
  const targetTokens = extractKeyTokens(params.targetText);
  const triggerTokens = extractKeyTokens(params.triggerText);
  const sharedTokens = [...triggerTokens].filter((t) => targetTokens.has(t)).sort();

  const targetNums = extractNumbers(params.targetText);
  const triggerNums = extractNumbers(params.triggerText);
  const discrepantNumbers = [...triggerNums].filter((n) => targetNums.size > 0 && !targetNums.has(n)).sort();

  const hasDueSignal = params.trigger === "commitment_due_soon" && sharedTokens.length >= 1;
  const hasNumericCollision = sharedTokens.length >= 1 && discrepantNumbers.length > 0;
  const collided = hasDueSignal || hasNumericCollision || sharedTokens.length >= 2;

  const anchorBasis = `${params.noteId}|${params.sectionId ?? ""}|${params.blockId ?? ""}|${params.trigger}|${sharedTokens.slice(0, 6).join(",")}|${discrepantNumbers.slice(0, 4).join(",")}`;
  const fingerprint = crypto.createHash("sha256").update(anchorBasis, "utf8").digest("hex").slice(0, 16);

  const reason = hasNumericCollision
    ? `Numeric difference detected on shared topic (${sharedTokens.slice(0, 3).join(", ")}): new figure(s) ${discrepantNumbers.join(", ")}`
    : hasDueSignal
      ? `Approaching commitment intersects note topic (${sharedTokens.slice(0, 3).join(", ")})`
      : collided
        ? `Related material overlaps note concepts (${sharedTokens.slice(0, 4).join(", ")})`
        : "No meaningful overlap between incoming material and note anchor";

  return { collided, fingerprint, sharedTokens, discrepantNumbers, reason };
}

function mapMarginNoteRow(row: MarginNoteRow): MarginNote {
  return MarginNoteSchema.parse({
    id: row.id, spaceId: row.space_id, compartmentId: row.compartment_id, noteId: row.note_id,
    sectionId: row.section_id, blockId: row.block_id, trigger: row.trigger_kind,
    collisionFingerprint: row.collision_fingerprint, title: row.title, body: row.body,
    evidenceQuote: row.evidence_quote, status: row.status, ignoreCount: row.ignore_count,
    estimatedCostUsd: row.estimated_cost_usd, createdAtMs: row.created_at_ms, updatedAtMs: row.updated_at_ms,
  });
}

export function initMarginNoteSchema(db: DatabaseSync): void {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA secure_delete = ON;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS margin_notes (
      id TEXT PRIMARY KEY,
      space_id TEXT NOT NULL,
      compartment_id TEXT NOT NULL,
      note_id TEXT NOT NULL,
      section_id TEXT,
      block_id TEXT,
      trigger_kind TEXT NOT NULL CHECK(trigger_kind IN ('draft_closed', 'folder_new_material', 'commitment_due_soon')),
      collision_fingerprint TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      evidence_quote TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'accepted', 'dismissed', 'archived')),
      ignore_count INTEGER NOT NULL DEFAULT 0 CHECK(ignore_count >= 0),
      estimated_cost_usd REAL NOT NULL DEFAULT 0,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_margin_notes_note ON margin_notes(note_id, status);
    CREATE INDEX IF NOT EXISTS idx_margin_notes_compartment ON margin_notes(compartment_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_margin_notes_note_fp ON margin_notes(note_id, collision_fingerprint);

    CREATE TABLE IF NOT EXISTS margin_note_compartments (
      margin_note_id TEXT NOT NULL REFERENCES margin_notes(id) ON DELETE CASCADE,
      compartment_id TEXT NOT NULL,
      PRIMARY KEY (margin_note_id, compartment_id)
    );
    CREATE INDEX IF NOT EXISTS idx_margin_note_compartments_cmp ON margin_note_compartments(compartment_id);

    CREATE TABLE IF NOT EXISTS margin_quota_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      day_key TEXT NOT NULL,
      reserved_cost_usd REAL NOT NULL CHECK(reserved_cost_usd >= 0),
      actual_cost_usd REAL CHECK(actual_cost_usd IS NULL OR actual_cost_usd >= 0),
      status TEXT NOT NULL DEFAULT 'reserved' CHECK(status IN ('reserved', 'settled')),
      created_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_margin_quota_day ON margin_quota_ledger(day_key);
  `);
}

/**
 * Purges all margin notes attached to `compartmentId` either as target note compartment
 * OR as a trigger source compartment. Preserves compartment-free `margin_quota_ledger`
 * (contains zero plaintext) so shredding a compartment never resets daily spend caps.
 */
export function purgeCompartmentMarginNotes(
  db: DatabaseSync,
  compartmentId: string,
  opts?: { inExistingTx?: boolean; skipVacuum?: boolean },
): { compartmentId: string; deletedMarginNotes: number } {
  const valid = CompartmentIdSchema.parse(compartmentId);
  const runDelete = () => {
    const notesDel = db
      .prepare(
        `DELETE FROM margin_notes
         WHERE compartment_id = ?
            OR id IN (SELECT margin_note_id FROM margin_note_compartments WHERE compartment_id = ?)`,
      )
      .run(valid, valid);
    return { compartmentId: valid, deletedMarginNotes: Number(notesDel.changes) };
  };
  if (opts?.inExistingTx) return runDelete();

  let res: { compartmentId: string; deletedMarginNotes: number };
  db.exec("BEGIN IMMEDIATE");
  try { res = runDelete(); db.exec("COMMIT"); }
  catch (err) { db.exec("ROLLBACK"); throw err; }
  runStrictWalTruncateAndVacuum(db, `margin_notes:${valid}`, { skipVacuum: opts?.skipVacuum });
  return res;
}

/**
 * Ring-1.5 Quiet Margin Notes Store (`F-02.08`):
 * strictly read-only alongside canonical notes, local collision BEFORE quota reservation,
 * transactional reserve/settle enforcing <= 5% daily idle cap without rollback spend loss,
 * source-compartment-coupled erasure, and auto-archive silence after 2 ignores.
 */
export class MarginNoteStore {
  readonly dbPath: string | null;
  readonly idleQuotaRatio: number;
  private readonly db: DatabaseSync;
  private readonly ownsDb: boolean;
  private readonly nowMs: () => number;
  private readonly defaultDailyBudgetUsd: number;
  private readonly getDailyBudgetUsd?: () => number;
  private closed = false;

  constructor(
    opts: {
      db?: DatabaseSync;
      dbPath?: string;
      nowMs?: () => number;
      dailyBudgetUsd?: number;
      getDailyBudgetUsd?: () => number;
      idleQuotaRatio?: number;
    } = {},
  ) {
    if (opts.db && opts.dbPath) throw new MarginNoteValidationError("Provide either 'db' or 'dbPath', not both");
    const ratio = opts.idleQuotaRatio ?? MAX_IDLE_MARGIN_QUOTA_RATIO;
    if (!Number.isFinite(ratio) || ratio <= 0 || ratio > MAX_IDLE_MARGIN_QUOTA_RATIO + 1e-12) {
      throw new MarginNoteValidationError(`idleQuotaRatio must be within (0, ${MAX_IDLE_MARGIN_QUOTA_RATIO}] (<= 5% daily budget hard cap)`);
    }
    const dailyBudget = opts.dailyBudgetUsd ?? 1.0;
    if (!Number.isFinite(dailyBudget) || dailyBudget <= 0) {
      throw new MarginNoteValidationError("dailyBudgetUsd must be a positive finite number");
    }
    this.idleQuotaRatio = ratio;
    this.defaultDailyBudgetUsd = dailyBudget;
    this.getDailyBudgetUsd = opts.getDailyBudgetUsd;
    this.ownsDb = !opts.db;
    this.dbPath = opts.db ? null : (opts.dbPath ?? ":memory:");
    this.db = opts.db ?? new DatabaseSync(this.dbPath!);
    this.nowMs = opts.nowMs ?? (() => Date.now());
    initMarginNoteSchema(this.db);
  }

  private resolveConfiguredDailyBudgetUsd(): number {
    if (this.getDailyBudgetUsd) {
      const dynamicBudget = this.getDailyBudgetUsd();
      if (typeof dynamicBudget === "number" && Number.isFinite(dynamicBudget) && dynamicBudget > 0) {
        return dynamicBudget;
      }
    }
    return this.defaultDailyBudgetUsd;
  }

  getDailyMarginSpendUsd(dayKeyOrNowMs?: string | number): number {
    const val = dayKeyOrNowMs ?? this.nowMs();
    const dayKey = typeof val === "number" ? toUtcDayKey(val) : val;
    const row = this.db
      .prepare(`SELECT COALESCE(SUM(COALESCE(actual_cost_usd, reserved_cost_usd)), 0) AS total FROM margin_quota_ledger WHERE day_key = ?`)
      .get(dayKey) as { total: number } | undefined;
    return Number(Number(row?.total ?? 0).toFixed(6));
  }

  private settleReservation(reservationId: number, actualCostUsd: number): void {
    this.db
      .prepare(`UPDATE margin_quota_ledger SET actual_cost_usd = ?, status = 'settled' WHERE id = ?`)
      .run(Number(actualCostUsd.toFixed(6)), reservationId);
  }

  async evaluateTrigger(input: EvaluateMarginNoteInput): Promise<EvaluateMarginNoteResult> {
    const spaceId = SpaceIdSchema.parse(input.spaceId);
    const compartmentId = CompartmentIdSchema.parse(input.compartmentId);
    const linkedCompartments = [
      ...new Set([compartmentId, ...(input.sourceCompartmentIds ?? []).map((c) => CompartmentIdSchema.parse(c))]),
    ];
    const noteId = IdSchema.parse(input.noteId);
    const trigger = MarginNoteTriggerSchema.parse(input.trigger);
    const now = input.nowMs ?? this.nowMs();
    const dayKey = toUtcDayKey(now);

    if (input.dailyBudgetUsd !== undefined && (!Number.isFinite(input.dailyBudgetUsd) || input.dailyBudgetUsd <= 0)) {
      throw new MarginNoteValidationError("dailyBudgetUsd must be a positive finite number");
    }
    // Caller may only tighten (lower) the daily budget, NEVER raise above store's configured cap.
    const storeDailyBudget = this.resolveConfiguredDailyBudgetUsd();
    const effectiveDailyBudget =
      input.dailyBudgetUsd !== undefined ? Math.min(storeDailyBudget, input.dailyBudgetUsd) : storeDailyBudget;
    const idleCapUsd = effectiveDailyBudget * this.idleQuotaRatio;

    const rawEstimated = input.estimatedCostUsd ?? 0.005;
    if (!Number.isFinite(rawEstimated) || rawEstimated < 0) {
      throw new MarginNoteValidationError("estimatedCostUsd must be non-negative and finite");
    }
    const reserveCost = input.generateDraft ? Math.max(rawEstimated, MIN_GENERATOR_RESERVE_USD) : rawEstimated;
    const remainingBefore = Math.max(0, Number((idleCapUsd - this.getDailyMarginSpendUsd(dayKey)).toFixed(6)));

    // Strictly READ-ONLY inspection of target canonical note (catch boundary error to avoid cross-space oracle)
    let doc: NoteDocument | null = null;
    try {
      doc = input.noteReader.getNote(noteId, { spaceId });
    } catch (err) {
      if (err instanceof NoteBoundaryError) return skippedResult("target_not_found", remainingBefore);
      throw err;
    }
    if (!doc || doc.compartmentId !== compartmentId) return skippedResult("target_not_found", remainingBefore);

    let targetText = `${doc.title}\n${doc.blocks.map((b) => b.content).join("\n")}`;
    let sectionId: string | null = input.sectionId ?? null;
    const blockId: string | null = input.blockId ?? null;

    if (blockId) {
      const blk = doc.blocks.find((b) => b.id === blockId);
      if (!blk || (sectionId !== null && blk.sectionId !== sectionId)) return skippedResult("target_not_found", remainingBefore);
      targetText = blk.content;
      sectionId = sectionId ?? blk.sectionId;
    } else if (sectionId) {
      const sec = input.noteReader.readSection(noteId, sectionId, { spaceId });
      if (!sec) return skippedResult("target_not_found", remainingBefore);
      targetText = `${sec.section.title}\n${sec.blocks.map((b) => b.content).join("\n")}`;
    }

    // Step 1: Deterministic 0-LLM local collision check BEFORE any quota reservation
    const collision = checkLocalMarginCollision({
      noteId, sectionId, blockId, trigger, targetText,
      triggerText: `${input.triggerSummary} ${input.triggerText}`,
    });
    if (!collision.collided) return skippedResult("no_local_collision", remainingBefore, collision);

    // Step 2: Transactional duplicate check + quota RESERVATION BEFORE calling any generator
    let reservationId: number;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const dup = this.db
        .prepare(`SELECT id FROM margin_notes WHERE note_id = ? AND collision_fingerprint = ?`)
        .get(noteId, collision.fingerprint) as { id: string } | undefined;
      if (dup) {
        const rem = Math.max(0, Number((idleCapUsd - this.getDailyMarginSpendUsd(dayKey)).toFixed(6)));
        this.db.exec("ROLLBACK");
        return skippedResult("duplicate_collision", rem, collision);
      }

      const committedAndReserved = this.getDailyMarginSpendUsd(dayKey);
      if (committedAndReserved + reserveCost > idleCapUsd + 1e-12) {
        const rem = Math.max(0, Number((idleCapUsd - committedAndReserved).toFixed(6)));
        this.db.exec("ROLLBACK");
        return skippedResult("idle_quota_exceeded", rem, collision);
      }

      const resInsert = this.db
        .prepare(
          `INSERT INTO margin_quota_ledger(day_key, reserved_cost_usd, actual_cost_usd, status, created_at_ms)
           VALUES (?, ?, NULL, 'reserved', ?)`,
        )
        .run(dayKey, Number(reserveCost.toFixed(6)), now);
      reservationId = Number(resInsert.lastInsertRowid);
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }

    // Step 3: Draft margin note (generator invoked ONLY after reservation committed)
    const llmCalls = input.generateDraft ? 1 : 0;
    let draft: MarginNoteDraftOutput;
    try {
      draft = input.generateDraft
        ? await input.generateDraft({ targetText, triggerSummary: input.triggerSummary, triggerText: input.triggerText, collision })
        : {
            title: `Margin check (${trigger}): ${input.triggerSummary.trim().slice(0, 140)}`,
            body: `${collision.reason}. Attached read-only to note '${doc.title}' for quick review without altering your draft.`,
            evidenceQuote: input.triggerText.trim().slice(0, 1000) || input.triggerSummary.trim().slice(0, 1000),
            actualCostUsd: reserveCost,
          };
    } catch (err) {
      this.settleReservation(reservationId, reserveCost);
      throw err;
    }

    const actualCost = draft.actualCostUsd ?? reserveCost;
    if (!Number.isFinite(actualCost) || actualCost < 0) {
      this.settleReservation(reservationId, reserveCost);
      throw new MarginNoteValidationError(`Invalid negative/non-finite actualCostUsd: ${String(actualCost)}`);
    }

    // Step 4: ALWAYS settle actual cost in ledger; only insert margin note if within cap and non-duplicate
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.settleReservation(reservationId, actualCost);
      const totalAfter = this.getDailyMarginSpendUsd(dayKey);
      const remainingAfter = Math.max(0, Number((idleCapUsd - totalAfter).toFixed(6)));

      if (totalAfter > idleCapUsd + 1e-12) {
        this.db.exec("COMMIT");
        return skippedResult("idle_quota_exceeded", remainingAfter, collision, llmCalls, Number(actualCost.toFixed(6)));
      }

      const dupNow = this.db
        .prepare(`SELECT id FROM margin_notes WHERE note_id = ? AND collision_fingerprint = ?`)
        .get(noteId, collision.fingerprint) as { id: string } | undefined;
      if (dupNow) {
        this.db.exec("COMMIT");
        return skippedResult("duplicate_collision", remainingAfter, collision, llmCalls, Number(actualCost.toFixed(6)));
      }

      const parsed = MarginNoteSchema.parse({
        id: `mgn_${crypto.randomUUID().slice(0, 12)}`,
        spaceId, compartmentId, noteId, sectionId, blockId, trigger,
        collisionFingerprint: collision.fingerprint,
        title: draft.title.trim().slice(0, 200),
        body: draft.body.trim().slice(0, 2000),
        evidenceQuote: draft.evidenceQuote.trim().slice(0, 1000),
        status: "open", ignoreCount: 0, estimatedCostUsd: Number(actualCost.toFixed(6)),
        createdAtMs: now, updatedAtMs: now,
      });

      this.db
        .prepare(
          `INSERT INTO margin_notes(
             id, space_id, compartment_id, note_id, section_id, block_id, trigger_kind,
             collision_fingerprint, title, body, evidence_quote, status, ignore_count,
             estimated_cost_usd, created_at_ms, updated_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', 0, ?, ?, ?)`,
        )
        .run(
          parsed.id, parsed.spaceId, parsed.compartmentId, parsed.noteId, parsed.sectionId, parsed.blockId,
          parsed.trigger, parsed.collisionFingerprint, parsed.title, parsed.body, parsed.evidenceQuote,
          parsed.estimatedCostUsd, now, now,
        );

      const linkCmp = this.db.prepare(`INSERT OR IGNORE INTO margin_note_compartments(margin_note_id, compartment_id) VALUES (?, ?)`);
      for (const cmp of linkedCompartments) linkCmp.run(parsed.id, cmp);

      this.db.exec("COMMIT");
      return {
        created: true,
        marginNote: parsed,
        reason: "created",
        llmCalls,
        spentCostUsd: parsed.estimatedCostUsd,
        remainingIdleBudgetUsd: remainingAfter,
        collision,
      };
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  private mutateStatus(id: string, nextStatus: "accepted" | "dismissed", opts?: { spaceId?: string; nowMs?: number }): MarginNote {
    const row = this.db.prepare(`SELECT * FROM margin_notes WHERE id = ?`).get(id) as MarginNoteRow | undefined;
    if (!row || (opts?.spaceId !== undefined && row.space_id !== opts.spaceId)) throw new MarginNoteNotFoundError(id);
    if (row.status !== "open") {
      throw new MarginNoteValidationError(`Margin note '${id}' is already '${row.status}' and cannot transition to '${nextStatus}'`);
    }
    const now = Math.max(row.updated_at_ms, opts?.nowMs ?? this.nowMs());
    this.db.prepare(`UPDATE margin_notes SET status = ?, updated_at_ms = ? WHERE id = ?`).run(nextStatus, now, id);
    return mapMarginNoteRow(this.db.prepare(`SELECT * FROM margin_notes WHERE id = ?`).get(id) as unknown as MarginNoteRow);
  }

  acceptMarginNote(id: string, opts?: { spaceId?: string; nowMs?: number }): MarginNote { return this.mutateStatus(id, "accepted", opts); }
  dismissMarginNote(id: string, opts?: { spaceId?: string; nowMs?: number }): MarginNote { return this.mutateStatus(id, "dismissed", opts); }

  /** Increments ignoreCount; auto-archives silently once ignoreCount >= 2. */
  ignoreMarginNote(id: string, opts?: { spaceId?: string; nowMs?: number }): MarginNote {
    const row = this.db.prepare(`SELECT * FROM margin_notes WHERE id = ?`).get(id) as MarginNoteRow | undefined;
    if (!row || (opts?.spaceId !== undefined && row.space_id !== opts.spaceId)) throw new MarginNoteNotFoundError(id);
    if (row.status !== "open") return mapMarginNoteRow(row);
    const nextIgnores = row.ignore_count + 1;
    const nextStatus: MarginNoteStatus = nextIgnores >= AUTO_ARCHIVE_IGNORE_THRESHOLD ? "archived" : "open";
    const now = Math.max(row.updated_at_ms, opts?.nowMs ?? this.nowMs());
    this.db.prepare(`UPDATE margin_notes SET ignore_count = ?, status = ?, updated_at_ms = ? WHERE id = ?`).run(nextIgnores, nextStatus, now, id);
    return mapMarginNoteRow(this.db.prepare(`SELECT * FROM margin_notes WHERE id = ?`).get(id) as unknown as MarginNoteRow);
  }

  listMarginNotes(opts?: { spaceId?: string; noteId?: string; sectionId?: string; blockId?: string; includeClosed?: boolean }): MarginNote[] {
    const where: string[] = [];
    const params: string[] = [];
    if (opts?.spaceId) { where.push(`space_id = ?`); params.push(opts.spaceId); }
    if (opts?.noteId) { where.push(`note_id = ?`); params.push(opts.noteId); }
    if (opts?.sectionId) { where.push(`section_id = ?`); params.push(opts.sectionId); }
    if (opts?.blockId) { where.push(`block_id = ?`); params.push(opts.blockId); }
    if (!opts?.includeClosed) { where.push(`status = 'open'`); }
    const clause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    return (
      this.db.prepare(`SELECT * FROM margin_notes ${clause} ORDER BY created_at_ms DESC, id ASC`).all(...params) as unknown as MarginNoteRow[]
    ).map(mapMarginNoteRow);
  }

  deleteMarginNotesForNote(noteId: string, opts?: { spaceId?: string }): { deletedMarginNotes: number } {
    const validNoteId = IdSchema.parse(noteId);
    const res =
      opts?.spaceId !== undefined
        ? this.db.prepare(`DELETE FROM margin_notes WHERE note_id = ? AND space_id = ?`).run(validNoteId, opts.spaceId)
        : this.db.prepare(`DELETE FROM margin_notes WHERE note_id = ?`).run(validNoteId);
    return { deletedMarginNotes: Number(res.changes) };
  }

  purgeCompartmentMarginNotes(compartmentId: string, opts?: { inExistingTx?: boolean; skipVacuum?: boolean }) {
    return purgeCompartmentMarginNotes(this.db, compartmentId, opts);
  }

  close(): void {
    if (this.closed) return;
    if (this.ownsDb) this.db.close();
    this.closed = true;
  }
}
