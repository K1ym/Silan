import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { LivingSynthesis, SynthesisLine } from "../../contracts/src/index.ts";
import {
  IdSchema,
  LIVING_SYNTHESIS_SECTIONS,
  LivingSynthesisSchema,
  SynthesisLineSchema,
} from "../../contracts/src/index.ts";
import { runStrictWalTruncateAndVacuum } from "../../memory/src/index.ts";
import type { ProjectedMemoryEntry } from "../../memory/src/index.ts";
import type { SituationFrame } from "../../contracts/src/index.ts";
import { renderSituationFrameDynamicSlot } from "./situation.ts";

export type SynthesisSectionKey = (typeof LIVING_SYNTHESIS_SECTIONS)[number];

export const SYNTHESIS_MAX_RETIREMENT_RATIO = 0.25;

export const SYNTHESIS_SECTION_LABELS: Readonly<Record<SynthesisSectionKey, string>> = {
  goalAndJudgment: "1. 核心目标与判断 (Goal & Current Judgment)",
  verifiedFacts: "2. 已核实事实 (Verified Facts)",
  openTensions: "3. 未解张力 (Open Tensions)",
  rejectedOptions: "4. 否决方案与理由 (Rejected Options & Rationale)",
  blockersAndNextStep: "5. 卡点与下一步 (Blockers & Next Step)",
  knownGaps: "6. 已知无知缺口 (Known Gaps)",
};

export class SynthesisRevisionConflictError extends Error {
  constructor(expected: number, actual: number) {
    super(`SynthesisRevisionConflict: expected revision ${expected}, found ${actual}`);
    this.name = "SynthesisRevisionConflictError";
  }
}

export class SynthesisLineHashMismatchError extends Error {
  readonly lineId: string;
  readonly expectedLineHash: string;
  readonly actualLineHash: string;

  constructor(lineId: string, expectedLineHash: string, actualLineHash: string) {
    super(
      `SynthesisLineHashMismatch: line '${lineId}' expected hash '${expectedLineHash}', actual '${actualLineHash}'`,
    );
    this.name = "SynthesisLineHashMismatchError";
    this.lineId = lineId;
    this.expectedLineHash = expectedLineHash;
    this.actualLineHash = actualLineHash;
  }
}

export class SynthesisRetirementLimitError extends Error {
  readonly retiredCount: number;
  readonly totalCount: number;
  readonly maxRatio: number;

  constructor(retiredCount: number, totalCount: number, maxRatio: number) {
    super(
      `SynthesisRetirementLimitExceeded: attempted to retire ${retiredCount}/${totalCount} lines (>${Math.round(maxRatio * 100)}% cap)`,
    );
    this.name = "SynthesisRetirementLimitError";
    this.retiredCount = retiredCount;
    this.totalCount = totalCount;
    this.maxRatio = maxRatio;
  }
}

export class SynthesisProtectedLineError extends Error {
  readonly lineId: string;

  constructor(lineId: string, reason: string) {
    super(`SynthesisProtectedLine: line '${lineId}' is protected (${reason})`);
    this.name = "SynthesisProtectedLineError";
    this.lineId = lineId;
  }
}

export interface SynthesisLineDraft {
  id?: string;
  text: string;
  evidenceQuote: string;
  humanStated?: boolean;
  /** Alias for humanStated; both are accepted on input and normalized to canonical humanStated. */
  userStated?: boolean;
}

export interface CreateLivingSynthesisInput {
  id?: string;
  spaceId: string;
  compartmentId: string;
  nowMs?: number;
  sections?: Partial<Record<SynthesisSectionKey, readonly SynthesisLineDraft[]>>;
}

export type SynthesisRevisionOp =
  | {
      op: "add";
      section: SynthesisSectionKey;
      id?: string;
      text: string;
      evidenceQuote: string;
      humanStated?: boolean;
      userStated?: boolean;
    }
  | {
      op: "update";
      section: SynthesisSectionKey;
      lineId: string;
      expectedLineHash: string;
      text: string;
      evidenceQuote?: string;
      humanStated?: boolean;
      userStated?: boolean;
      explicitHumanOverride?: boolean;
    }
  | {
      op: "retire";
      section: SynthesisSectionKey;
      lineId: string;
      expectedLineHash: string;
      explicitHumanOverride?: boolean;
      reason?: string;
    };

export interface ReviseSynthesisPatch {
  expectedBaseRevision?: number;
  operations: readonly SynthesisRevisionOp[];
  nowMs?: number;
  /** Max single-pass retirement ratio (default 0.25 = 25%). */
  maxRetirementRatio?: number;
  /**
   * 'reject' (default): throws SynthesisProtectedLineError when attempting silent deletion/mutation of protected rules.
   * 'preserve': keeps protected humanStated/negation lines intact verbatim and reports them in stats.exemptedProtectedIds.
   */
  onProtectedConflict?: "reject" | "preserve";
}

export interface ReviseSynthesisResult {
  synthesis: LivingSynthesis;
  stats: {
    previousRevision: number;
    newRevision: number;
    addedCount: number;
    updatedCount: number;
    retiredCount: number;
    totalBefore: number;
    totalAfter: number;
    retirementRatio: number;
    exemptedProtectedIds: string[];
  };
}

export interface ResumeContextInput {
  synthesis: LivingSynthesis;
  l0Text: string;
  l0Entries?: readonly ProjectedMemoryEntry[];
  situationFrame?: SituationFrame;
}

export interface ResumeContextResult {
  text: string;
  revision: number;
  totalSynthesisLines: number;
  humanStatedCount: number;
  negationConstraintCount: number;
  l0EntryCount: number;
}

const EN_NEGATION_CONSTRAINT_RX =
  /\b(?:never|must\s+not|mustn't|cannot|can't|do\s+not|don't|forbid|forbidden|prohibit|prohibited|ban|banned|zero|no|must|required|mandatory|strictly|non-negotiable|hard\s+cap|exempt)\b/gi;

const ZH_NEGATION_CONSTRAINT_RX =
  /(?:绝不|严禁|禁止|不可|不得|不要|不能|不允许|必须|务必|强制|硬约束|红线|零|永远不|切勿|豁免|硬门槛)/g;

function normalizeLineText(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

/** Deterministic 16-hex SHA-256 line hash (satisfies ShortHashSchema). */
export function computeSynthesisLineHash(text: string): string {
  return crypto.createHash("sha256").update(normalizeLineText(text), "utf8").digest("hex").slice(0, 16);
}

/** Extracts normalized negation and hard-constraint markers (English + Chinese). */
export function extractNegationAndConstraintTokens(text: string): string[] {
  const markers = new Set<string>();
  const normalized = normalizeLineText(text);
  for (const m of normalized.matchAll(EN_NEGATION_CONSTRAINT_RX)) {
    markers.add(m[0].toLowerCase().replace(/\s+/g, " "));
  }
  for (const m of normalized.matchAll(ZH_NEGATION_CONSTRAINT_RX)) {
    markers.add(m[0]);
  }
  return [...markers].sort();
}

export function hasNegationOrHardConstraint(text: string): boolean {
  return extractNegationAndConstraintTokens(text).length > 0;
}

function resolveHumanStated(input: { humanStated?: boolean; userStated?: boolean }): boolean {
  return Boolean(input.humanStated ?? input.userStated ?? false);
}

function makeSynthesisLine(draft: SynthesisLineDraft, revision: number): SynthesisLine {
  const text = draft.text.trim();
  return SynthesisLineSchema.parse({
    id: draft.id ?? `ln_${crypto.randomUUID().slice(0, 12)}`,
    text,
    lineHash: computeSynthesisLineHash(text),
    evidenceQuote: draft.evidenceQuote.trim(),
    humanStated: resolveHumanStated(draft),
    revision,
  });
}

export function createLivingSynthesis(input: CreateLivingSynthesisInput): LivingSynthesis {
  const now = input.nowMs ?? Date.now();
  const base: Record<SynthesisSectionKey, SynthesisLine[]> = {
    goalAndJudgment: [],
    verifiedFacts: [],
    openTensions: [],
    rejectedOptions: [],
    blockersAndNextStep: [],
    knownGaps: [],
  };
  for (const key of LIVING_SYNTHESIS_SECTIONS) {
    const drafts = input.sections?.[key] ?? [];
    base[key] = drafts.map((d) => makeSynthesisLine(d, 1));
  }
  return LivingSynthesisSchema.parse({
    id: input.id ?? `syn_${crypto.randomUUID().slice(0, 12)}`,
    spaceId: input.spaceId,
    compartmentId: input.compartmentId,
    revision: 1,
    ...base,
    updatedAtMs: now,
  });
}

function countAllLines(syn: LivingSynthesis): number {
  let total = 0;
  for (const sec of LIVING_SYNTHESIS_SECTIONS) {
    total += syn[sec].length;
  }
  return total;
}

function isNegationLoss(beforeText: string, afterText: string): boolean {
  const beforeMarkers = extractNegationAndConstraintTokens(beforeText);
  if (beforeMarkers.length === 0) return false;
  const afterMarkers = new Set(extractNegationAndConstraintTokens(afterText));
  // Every negation/hard-constraint polarity cue present before must remain or be matched by an equivalent constraint.
  return beforeMarkers.some((tok) => !afterMarkers.has(tok));
}

/**
 * Line-hash guarded incremental Living Synthesis revision engine:
 * - Verifies expectedLineHash on every update & retire (rejects stale/blind edits)
 * - Preserves revision & evidenceQuote on unchanged lines
 * - Enforces <= 25% retirement cap per pass
 * - Force-exempts humanStated/userStated rules and prevents silent negation/constraint stripping
 */
export function reviseSynthesis(current: LivingSynthesis, patch: ReviseSynthesisPatch): ReviseSynthesisResult {
  const validatedCurrent = LivingSynthesisSchema.parse(current);
  if (
    patch.expectedBaseRevision !== undefined &&
    patch.expectedBaseRevision !== validatedCurrent.revision
  ) {
    throw new SynthesisRevisionConflictError(patch.expectedBaseRevision, validatedCurrent.revision);
  }

  const maxRetirementRatio = patch.maxRetirementRatio ?? SYNTHESIS_MAX_RETIREMENT_RATIO;
  const onProtectedConflict = patch.onProtectedConflict ?? "reject";
  const nextRevision = validatedCurrent.revision + 1;
  const now = Math.max(validatedCurrent.updatedAtMs, patch.nowMs ?? Date.now());
  const totalBefore = countAllLines(validatedCurrent);

  // Clone all 6 sections deeply so failed validations never mutate input.
  const sections: Record<SynthesisSectionKey, SynthesisLine[]> = {
    goalAndJudgment: validatedCurrent.goalAndJudgment.map((l) => ({ ...l })),
    verifiedFacts: validatedCurrent.verifiedFacts.map((l) => ({ ...l })),
    openTensions: validatedCurrent.openTensions.map((l) => ({ ...l })),
    rejectedOptions: validatedCurrent.rejectedOptions.map((l) => ({ ...l })),
    blockersAndNextStep: validatedCurrent.blockersAndNextStep.map((l) => ({ ...l })),
    knownGaps: validatedCurrent.knownGaps.map((l) => ({ ...l })),
  };

  const existingIds = new Set<string>();
  for (const sec of LIVING_SYNTHESIS_SECTIONS) {
    for (const line of sections[sec]) existingIds.add(line.id);
  }

  let addedCount = 0;
  let updatedCount = 0;
  let retiredCount = 0;
  const exemptedProtectedIds: string[] = [];

  for (const op of patch.operations) {
    const list = sections[op.section];

    if (op.op === "add") {
      const created = makeSynthesisLine(op, nextRevision);
      if (existingIds.has(created.id)) {
        throw new Error(`DuplicateSynthesisLineId: '${created.id}' already exists`);
      }
      existingIds.add(created.id);
      list.push(created);
      addedCount += 1;
      continue;
    }

    const idx = list.findIndex((l) => l.id === op.lineId);
    if (idx === -1) {
      throw new Error(`SynthesisLineNotFound: '${op.lineId}' not in section '${op.section}'`);
    }
    const existing = list[idx];
    const computedActualHash = computeSynthesisLineHash(existing.text);
    if (existing.lineHash !== computedActualHash || op.expectedLineHash !== existing.lineHash) {
      throw new SynthesisLineHashMismatchError(op.lineId, op.expectedLineHash, existing.lineHash);
    }

    if (op.op === "retire") {
      const isProtected = existing.humanStated === true || hasNegationOrHardConstraint(existing.text);
      if (isProtected && !op.explicitHumanOverride) {
        if (onProtectedConflict === "reject") {
          const reason = existing.humanStated
            ? "humanStated/userStated rule cannot be silently retired without explicitHumanOverride"
            : "line containing negation/hard constraint cannot be silently retired without explicitHumanOverride";
          throw new SynthesisProtectedLineError(existing.id, reason);
        }
        exemptedProtectedIds.push(existing.id);
        continue;
      }
      list.splice(idx, 1);
      existingIds.delete(existing.id);
      retiredCount += 1;
      continue;
    }

    if (op.op === "update") {
      const nextText = op.text.trim();
      const requestedHumanStated =
        op.humanStated !== undefined || op.userStated !== undefined
          ? resolveHumanStated(op)
          : existing.humanStated;
      const textChanged = normalizeLineText(nextText) !== normalizeLineText(existing.text);
      const downgradingHumanStated = existing.humanStated && !requestedHumanStated;
      const droppingNegation = isNegationLoss(existing.text, nextText);

      if (
        !op.explicitHumanOverride &&
        ((existing.humanStated && (textChanged || downgradingHumanStated)) || droppingNegation)
      ) {
        if (onProtectedConflict === "reject") {
          const reason = existing.humanStated
            ? "humanStated/userStated rule cannot be silently modified without explicitHumanOverride"
            : "update cannot silently strip negation or hard constraint markers";
          throw new SynthesisProtectedLineError(existing.id, reason);
        }
        exemptedProtectedIds.push(existing.id);
        continue;
      }

      list[idx] = SynthesisLineSchema.parse({
        id: existing.id,
        text: nextText,
        lineHash: computeSynthesisLineHash(nextText),
        evidenceQuote: (op.evidenceQuote ?? existing.evidenceQuote).trim(),
        humanStated: requestedHumanStated,
        revision: nextRevision,
      });
      updatedCount += 1;
    }
  }

  const retirementRatio = totalBefore > 0 ? retiredCount / totalBefore : 0;
  if (totalBefore > 0 && retirementRatio > maxRetirementRatio + 1e-9) {
    throw new SynthesisRetirementLimitError(retiredCount, totalBefore, maxRetirementRatio);
  }

  const nextSynthesis = LivingSynthesisSchema.parse({
    id: validatedCurrent.id,
    spaceId: validatedCurrent.spaceId,
    compartmentId: validatedCurrent.compartmentId,
    revision: nextRevision,
    ...sections,
    updatedAtMs: now,
  });

  return {
    synthesis: nextSynthesis,
    stats: {
      previousRevision: validatedCurrent.revision,
      newRevision: nextRevision,
      addedCount,
      updatedCount,
      retiredCount,
      totalBefore,
      totalAfter: countAllLines(nextSynthesis),
      retirementRatio,
      exemptedProtectedIds,
    },
  };
}

/**
 * Reconstructs clean continuation context solely from Living Synthesis + L0 memory
 * after clearing the conversation window (zero prior chat messages required).
 */
export function buildResumeContext(input: ResumeContextInput): ResumeContextResult {
  const syn = LivingSynthesisSchema.parse(input.synthesis);
  const blocks: string[] = [
    `# Living Synthesis [space=${syn.spaceId} rev=${syn.revision}]`,
  ];

  let totalSynthesisLines = 0;
  let humanStatedCount = 0;
  let negationConstraintCount = 0;

  for (const key of LIVING_SYNTHESIS_SECTIONS) {
    blocks.push(`\n## ${SYNTHESIS_SECTION_LABELS[key]}`);
    const lines = syn[key];
    if (lines.length === 0) {
      blocks.push("- (none)");
      continue;
    }
    for (const line of lines) {
      totalSynthesisLines += 1;
      if (line.humanStated) humanStatedCount += 1;
      if (hasNegationOrHardConstraint(line.text)) negationConstraintCount += 1;
      const badge = line.humanStated ? " [userStated]" : "";
      blocks.push(
        `- [${line.id}@r${line.revision}#${line.lineHash}]${badge} ${line.text} (evidence: "${line.evidenceQuote}")`,
      );
    }
  }

  const l0Trimmed = input.l0Text.trim();
  blocks.push(`\n# L0 Memory Context`);
  blocks.push(l0Trimmed.length > 0 ? l0Trimmed : "- (empty)");

  if (input.situationFrame) {
    const slot = renderSituationFrameDynamicSlot(input.situationFrame);
    blocks.push(`\n# Current Situation`);
    blocks.push(slot.dynamicTurnContext);
  }

  return {
    text: blocks.join("\n"),
    revision: syn.revision,
    totalSynthesisLines,
    humanStatedCount,
    negationConstraintCount,
    l0EntryCount: input.l0Entries?.length ?? (l0Trimmed ? l0Trimmed.split("\n").length : 0),
  };
}

/**
 * Rebuildable Ring-1.5 SQLite store for versioned LivingSynthesis documents,
 * tagged with compartment_id for Ring-0 linked erasure.
 */
export class LivingSynthesisStore {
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
      CREATE TABLE IF NOT EXISTS living_synthesis (
        id TEXT NOT NULL,
        space_id TEXT NOT NULL,
        compartment_id TEXT NOT NULL,
        revision INTEGER NOT NULL,
        payload_json TEXT NOT NULL,
        updated_at_ms INTEGER NOT NULL,
        PRIMARY KEY (space_id, revision)
      );
      CREATE INDEX IF NOT EXISTS idx_living_synthesis_compartment
        ON living_synthesis(compartment_id);
    `);
  }

  save(synthesis: LivingSynthesis): LivingSynthesis {
    const parsed = LivingSynthesisSchema.parse(synthesis);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db
        .prepare(`SELECT MAX(revision) AS max_rev FROM living_synthesis WHERE space_id = ?`)
        .get(parsed.spaceId) as { max_rev: number | null } | undefined;
      const expectedNext = row?.max_rev === null || row?.max_rev === undefined ? 1 : Number(row.max_rev) + 1;
      if (parsed.revision !== expectedNext) {
        throw new SynthesisRevisionConflictError(expectedNext, parsed.revision);
      }
      this.db
        .prepare(
          `INSERT INTO living_synthesis(id, space_id, compartment_id, revision, payload_json, updated_at_ms)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          parsed.id,
          parsed.spaceId,
          parsed.compartmentId,
          parsed.revision,
          JSON.stringify(parsed),
          parsed.updatedAtMs,
        );
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
    return parsed;
  }

  getLatest(spaceId: string): LivingSynthesis | null {
    const row = this.db
      .prepare(`SELECT payload_json FROM living_synthesis WHERE space_id = ? ORDER BY revision DESC LIMIT 1`)
      .get(spaceId) as { payload_json: string } | undefined;
    return row ? LivingSynthesisSchema.parse(JSON.parse(row.payload_json)) : null;
  }

  getHistory(spaceId: string): LivingSynthesis[] {
    const rows = this.db
      .prepare(`SELECT payload_json FROM living_synthesis WHERE space_id = ? ORDER BY revision ASC`)
      .all(spaceId) as Array<{ payload_json: string }>;
    return rows.map((r) => LivingSynthesisSchema.parse(JSON.parse(r.payload_json)));
  }

  purgeCompartment(compartmentId: string, opts?: { inExistingTx?: boolean }): number {
    const valid = IdSchema.parse(compartmentId);
    const res = this.db.prepare(`DELETE FROM living_synthesis WHERE compartment_id = ?`).run(valid);
    if (!opts?.inExistingTx) {
      runStrictWalTruncateAndVacuum(this.db, `synthesis:${valid}`);
    }
    return Number(res.changes);
  }

  close(): void {
    if (this.closed) return;
    if (this.ownsDb) this.db.close();
    this.closed = true;
  }
}
