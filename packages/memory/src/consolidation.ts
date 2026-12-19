import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { CompartmentIdSchema, IdSchema } from "../../contracts/src/common.ts";
import { ConsolidationBudgetSchema } from "../../contracts/src/v03-cognition.ts";
import { upsertMemoryEntryInTx } from "./mutations.ts";
import { findMatchingSuppression, normalizeForMatch } from "./query.ts";
import { mapConflictCandidateRow, mapConsolidationBatchRow, mapMemoryEntryRow } from "./schema.ts";
import type { ConflictCandidateRow, ConsolidationBatchItemRow, ConsolidationBatchRow, MemoryEntryRow } from "./schema.ts";
import { ConsolidationBatchError } from "./types.ts";
import type {
  ConsolidationBatchSummary, ConsolidationStoppedReason, IdleConsolidationResult,
  MemoryConflictCandidate, MemoryConflictCandidateStatus, ProjectedMemoryEntry,
  RunIdleConsolidationInput, UndoConsolidationResult, UpsertMemoryEntryInput,
} from "./types.ts";

const PROVENANCE_RANK: Readonly<Record<ProjectedMemoryEntry["provenance"], number>> = {
  verified: 5, stated: 4, claimed: 3, inferred: 2, peer: 1,
};

const NEGATION_POLARITY_RX =
  /(?:^|[\s,.;:!?])(?:never|not|no|cannot|can't|don't|do\s+not|forbid|forbidden|disable|disabled|prohibit|banned|reject|rejected)\b|(?:绝不|严禁|禁止|不可|不得|不要|不能|不允许|关闭|取消|否定|拒绝)/i;
const NUMBER_TOKEN_RX = /(?:\$|€|£|¥)?\d+(?:[.,]\d+)?%?/g;
const TOKEN_STOPWORDS = new Set([
  "the", "and", "for", "that", "with", "this", "from", "into", "when", "then",
  "are", "was", "were", "will", "would", "could", "should", "have", "has", "been",
  "about", "over", "under", "very", "just", "only", "also", "more", "most",
]);

export function toUtcDayKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function tokenizeNormalized(text: string): Set<string> {
  const raw = normalizeForMatch(text).match(/[\p{L}\p{N}_]{2,}/gu) ?? [];
  const out = new Set<string>();
  for (const t of raw) if (!TOKEN_STOPWORDS.has(t)) out.add(t);
  return out;
}

function jaccardSimilarity(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const tok of a) if (b.has(tok)) inter += 1;
  const union = a.size + b.size - inter;
  return union > 0 ? inter / union : 0;
}

function extractNumbers(text: string): string[] {
  const matches = normalizeForMatch(text).match(NUMBER_TOKEN_RX) ?? [];
  return [...new Set(matches.map((m) => m.replace(/,/g, "")))].sort();
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function deterministicExtractiveSummary(content: string, maxChars: number): string {
  const cleaned = content.replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxChars) return cleaned;
  const sentences = cleaned.split(/(?<=[.!?。！？])\s+/).map((s) => s.trim()).filter(Boolean);
  if (sentences.length <= 1) {
    return `${Array.from(cleaned).slice(0, Math.max(24, maxChars - 1)).join("")}…`;
  }
  const chosen: string[] = [sentences[0]];
  let currentLen = sentences[0].length;
  for (let i = 1; i < sentences.length; i++) {
    const s = sentences[i];
    if (!/\d|must|never|禁止|必须|预算|deadline|key/i.test(s) && chosen.length >= 2) continue;
    if (currentLen + 1 + s.length <= maxChars) {
      chosen.push(s);
      currentLen += 1 + s.length;
    }
  }
  const joined = chosen.join(" ");
  if (joined.length <= maxChars) return joined;
  return `${Array.from(joined).slice(0, Math.max(24, maxChars - 1)).join("")}…`;
}

function detectConflictReason(
  a: ProjectedMemoryEntry,
  b: ProjectedMemoryEntry,
  nearDupThreshold: number,
): string | null {
  const normTitleA = normalizeForMatch(a.title);
  const normTitleB = normalizeForMatch(b.title);
  const titleSim = normTitleA === normTitleB ? 1 : jaccardSimilarity(tokenizeNormalized(a.title), tokenizeNormalized(b.title));
  const contentSim = jaccardSimilarity(tokenizeNormalized(a.content), tokenizeNormalized(b.content));
  const fullA = `${a.title} ${a.content}`;
  const fullB = `${b.title} ${b.content}`;
  const combinedSim = jaccardSimilarity(tokenizeNormalized(fullA), tokenizeNormalized(fullB));
  if (normTitleA !== normTitleB && titleSim < 0.6 && contentSim < 0.45 && combinedSim < nearDupThreshold) return null;

  if (a.worldScope !== b.worldScope) {
    return `Conflicting worldScope on topic '${a.title}': '${a.worldScope}' vs '${b.worldScope}'`;
  }
  if (NEGATION_POLARITY_RX.test(normalizeForMatch(fullA)) !== NEGATION_POLARITY_RX.test(normalizeForMatch(fullB))) {
    return `Polarity contradiction detected on topic '${a.title}' (affirmative vs negated assertion)`;
  }
  const numsA = extractNumbers(fullA);
  const numsB = extractNumbers(fullB);
  if (numsA.length > 0 && numsB.length > 0 && !sameStringArray(numsA, numsB)) {
    return `Numeric discrepancy on topic '${a.title}': [${numsA.join(", ")}] vs [${numsB.join(", ")}]`;
  }
  if (normTitleA === normTitleB && contentSim < nearDupThreshold) {
    return `Divergent factual statements sharing identical title '${a.title}' (similarity=${contentSim.toFixed(2)})`;
  }
  return null;
}

function pickCanonicalSurvivor(
  a: ProjectedMemoryEntry,
  b: ProjectedMemoryEntry,
): { survivor: ProjectedMemoryEntry; duplicate: ProjectedMemoryEntry } {
  const rankDiff = PROVENANCE_RANK[b.provenance] - PROVENANCE_RANK[a.provenance];
  if (rankDiff !== 0) return rankDiff < 0 ? { survivor: a, duplicate: b } : { survivor: b, duplicate: a };
  if (a.pinned !== b.pinned) return a.pinned ? { survivor: a, duplicate: b } : { survivor: b, duplicate: a };
  if (a.confidence !== b.confidence) return a.confidence > b.confidence ? { survivor: a, duplicate: b } : { survivor: b, duplicate: a };
  if (a.recordedAtMs !== b.recordedAtMs) return a.recordedAtMs > b.recordedAtMs ? { survivor: a, duplicate: b } : { survivor: b, duplicate: a };
  return a.id.localeCompare(b.id) <= 0 ? { survivor: a, duplicate: b } : { survivor: b, duplicate: a };
}

function buildNextRevisionInput(
  base: ProjectedMemoryEntry,
  overrides: Partial<UpsertMemoryEntryInput>,
): UpsertMemoryEntryInput {
  return {
    lineageId: base.lineageId,
    compartmentId: base.compartmentId,
    scope: base.scope,
    spaceId: base.spaceId ?? null,
    conversationId: base.conversationId ?? null,
    botId: base.botId ?? null,
    layer: base.layer,
    title: base.title,
    content: base.content,
    validFromMs: base.validFromMs,
    validToMs: base.validToMs,
    expiresAtMs: base.expiresAtMs,
    recordedAtMs: base.recordedAtMs,
    provenance: base.provenance,
    worldScope: base.worldScope,
    evidenceQuote: base.evidenceQuote,
    sourceRef: base.sourceRef,
    confidence: base.confidence,
    pinned: base.pinned,
    decayScore: base.decayScore,
    tags: base.tags,
    truthRecordId: undefined,
    truthVerified: false,
    ...overrides,
  };
}

function isCompartmentShredded(db: DatabaseSync, compartmentId: string): boolean {
  return (
    db.prepare(`SELECT compartment_id FROM memory_shredded_compartments WHERE compartment_id = ?`).get(compartmentId) !==
    undefined
  );
}

export function getDailyConsolidationSpendUsd(db: DatabaseSync, dayKeyOrNowMs: string | number): number {
  const dayKey = typeof dayKeyOrNowMs === "number" ? toUtcDayKey(dayKeyOrNowMs) : dayKeyOrNowMs;
  const row = db
    .prepare(`SELECT COALESCE(SUM(cost_usd), 0) AS total FROM memory_consolidation_spend_ledger WHERE day_key = ?`)
    .get(dayKey) as { total: number } | undefined;
  return Number(row?.total ?? 0);
}

export function listConflictCandidates(
  db: DatabaseSync,
  opts?: { spaceId?: string; compartmentId?: string; status?: MemoryConflictCandidateStatus },
): MemoryConflictCandidate[] {
  const where: string[] = [];
  const params: string[] = [];
  if (opts?.spaceId) { where.push(`space_id = ?`); params.push(opts.spaceId); }
  if (opts?.compartmentId) { where.push(`compartment_id = ?`); params.push(opts.compartmentId); }
  if (opts?.status) { where.push(`status = ?`); params.push(opts.status); }
  const clause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const rows = db
    .prepare(`SELECT * FROM memory_conflict_candidates ${clause} ORDER BY created_at_ms ASC, id ASC`)
    .all(...params) as unknown as ConflictCandidateRow[];
  return rows.map(mapConflictCandidateRow);
}

export function resolveConflictCandidate(
  db: DatabaseSync,
  candidateId: string,
  status: "resolved" | "dismissed",
  now: number,
): MemoryConflictCandidate | null {
  const validId = IdSchema.parse(candidateId);
  const res = db
    .prepare(`UPDATE memory_conflict_candidates SET status = ?, resolved_at_ms = ? WHERE id = ?`)
    .run(status, now, validId);
  if (Number(res.changes) === 0) return null;
  const row = db
    .prepare(`SELECT * FROM memory_conflict_candidates WHERE id = ?`)
    .get(validId) as unknown as ConflictCandidateRow;
  return mapConflictCandidateRow(row);
}

export function listConsolidationBatches(
  db: DatabaseSync,
  opts?: { compartmentId?: string; limit?: number },
): ConsolidationBatchSummary[] {
  const limit = Math.min(200, Math.max(1, Math.floor(opts?.limit ?? 50)));
  const rows = (
    opts?.compartmentId
      ? db.prepare(`SELECT * FROM memory_consolidation_batches WHERE compartment_id = ? ORDER BY created_at_ms DESC LIMIT ?`).all(opts.compartmentId, limit)
      : db.prepare(`SELECT * FROM memory_consolidation_batches ORDER BY created_at_ms DESC LIMIT ?`).all(limit)
  ) as unknown as ConsolidationBatchRow[];
  return rows.map(mapConsolidationBatchRow);
}

/**
 * Same-transaction purge hook invoked during compartment crypto-shred.
 * Wipes all conflict candidates and batch undo snapshots and records a non-resurrection tombstone.
 */
export function purgeCompartmentConsolidationInTx(db: DatabaseSync, compartmentId: string, now: number): void {
  const valid = CompartmentIdSchema.parse(compartmentId);
  db.prepare(`DELETE FROM memory_conflict_candidates WHERE compartment_id = ?`).run(valid);
  db.prepare(`DELETE FROM memory_consolidation_batch_items WHERE compartment_id = ?`).run(valid);
  db.prepare(`DELETE FROM memory_consolidation_batches WHERE compartment_id = ?`).run(valid);
  db.prepare(`INSERT OR REPLACE INTO memory_shredded_compartments(compartment_id, shredded_at_ms) VALUES (?, ?)`).run(valid, now);
}

function queryActiveConsolidationRows(
  db: DatabaseSync,
  now: number,
  opts: { compartmentId?: string; spaceId?: string; layer?: "L2" },
): MemoryEntryRow[] {
  const where: string[] = [
    `is_head = 1`,
    `lifecycle_state = 'active'`,
    `superseded_at IS NULL`,
    `valid_from <= ?`,
    `(valid_until IS NULL OR valid_until > ?)`,
    `(expires_at IS NULL OR expires_at > ?)`,
    `compartment_id NOT IN (SELECT compartment_id FROM memory_shredded_compartments)`,
  ];
  const params: Array<string | number> = [now, now, now];
  if (opts.compartmentId) { where.push(`compartment_id = ?`); params.push(opts.compartmentId); }
  if (opts.spaceId) { where.push(`space_id = ?`); params.push(opts.spaceId); }
  if (opts.layer) { where.push(`layer = ?`); params.push(opts.layer); }
  return db
    .prepare(`SELECT * FROM memory_entries WHERE ${where.join(" AND ")} ORDER BY recorded_at ASC, id ASC`)
    .all(...params) as unknown as MemoryEntryRow[];
}

function restoreEntryRowInTx(db: DatabaseSync, prev: MemoryEntryRow): void {
  const exists = db.prepare(`SELECT id FROM memory_entries WHERE id = ?`).get(prev.id) as { id: string } | undefined;
  if (exists) {
    db.prepare(`UPDATE memory_entries SET is_head = ?, superseded_at = ?, decay_score = ?, lifecycle_state = ?, archived_at_ms = ?, pre_archive_decay_score = ? WHERE id = ?`).run(
      prev.is_head, prev.superseded_at, prev.decay_score, prev.lifecycle_state ?? "active", prev.archived_at_ms ?? null, prev.pre_archive_decay_score ?? null, prev.id,
    );
  } else {
    db.prepare(
      `INSERT INTO memory_entries(
         id, lineage_id, revision, is_head, compartment_id, scope, space_id, conversation_id, bot_id,
         layer, title, content, valid_from, valid_until, expires_at, recorded_at, superseded_at,
         provenance, world_scope, evidence_quote, source_ref, confidence, pinned, decay_score,
         lifecycle_state, archived_at_ms, pre_archive_decay_score, tags_json, truth_record_id, truth_verified
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      prev.id, prev.lineage_id, prev.revision, prev.is_head, prev.compartment_id, prev.scope, prev.space_id,
      prev.conversation_id, prev.bot_id, prev.layer, prev.title, prev.content, prev.valid_from, prev.valid_until,
      prev.expires_at, prev.recorded_at, prev.superseded_at, prev.provenance, prev.world_scope, prev.evidence_quote,
      prev.source_ref, prev.confidence, prev.pinned, prev.decay_score, prev.lifecycle_state ?? "active",
      prev.archived_at_ms ?? null, prev.pre_archive_decay_score ?? null, prev.tags_json, prev.truth_record_id, prev.truth_verified ?? 0,
    );
  }
  db.prepare(`DELETE FROM memory_fts WHERE entry_id = ?`).run(prev.id);
  if (prev.is_head === 1) {
    const tags = JSON.parse(prev.tags_json) as string[];
    db.prepare(
      `INSERT INTO memory_fts(entry_id, compartment_id, title, content, tags, evidence_quote) VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(prev.id, prev.compartment_id, prev.title, prev.content, tags.join(" "), prev.evidence_quote);
  }
}

/**
 * Cost-capped deterministic Idle Consolidation (`F-02.07`):
 * summarizes long L2 entries, routes conflicting facts strictly to `memory_conflict_candidates`,
 * merges low-risk near-duplicates with exact undo snapshots, and honors suppressions & shred tombstones.
 */
export function runIdleConsolidationInTx(
  db: DatabaseSync,
  input: RunIdleConsolidationInput,
  now: number,
): IdleConsolidationResult {
  const budget = ConsolidationBudgetSchema.parse(input.budget);
  const compartmentFilter = input.compartmentId ? CompartmentIdSchema.parse(input.compartmentId) : undefined;
  const spaceFilter = input.spaceId ? IdSchema.parse(input.spaceId) : undefined;
  const dayKey = toUtcDayKey(now);
  const dailySpendBefore = getDailyConsolidationSpendUsd(db, dayKey);
  const batchId = `cbat_${crypto.randomUUID().slice(0, 12)}`;

  let runCostUsd = 0;
  let processedItems = 0;
  let summarizedCount = 0;
  let mergedClusterCount = 0;
  let conflictCandidateCount = 0;
  let skippedSuppressedCount = 0;
  let stoppedReason: ConsolidationStoppedReason = "completed";

  const summarizedEntryIds: string[] = [];
  const mergedSurvivorIds: string[] = [];
  const supersededDuplicateIds: string[] = [];
  const conflictCandidates: MemoryConflictCandidate[] = [];
  const pendingBatchItems: Array<{
    compartmentId: string;
    actionKind: "summarize" | "merge" | "conflict";
    beforeRows: MemoryEntryRow[];
    createdIds: string[];
  }> = [];

  const checkBudget = (nextItemCost: number): boolean => {
    if (processedItems >= budget.maxItemsPerRun) { stoppedReason = "item_cap"; return false; }
    if (dailySpendBefore + runCostUsd + nextItemCost > budget.dailyCostCapUsd + 1e-12) { stoppedReason = "daily_cost_cap"; return false; }
    if (runCostUsd + nextItemCost > budget.maxCostUsd + 1e-12) { stoppedReason = "run_cost_cap"; return false; }
    return true;
  };

  // Pass 1: Long L2 summary backfill
  const longL2Rows = queryActiveConsolidationRows(db, now, { compartmentId: compartmentFilter, spaceId: spaceFilter, layer: "L2" });
  for (const row of longL2Rows) {
    const entry = mapMemoryEntryRow(row);
    if (findMatchingSuppression(db, entry) !== null) { skippedSuppressedCount += 1; continue; }
    if (entry.content.length < budget.summaryMinLength || entry.tags.includes("consolidated:summarized")) continue;
    if (!checkBudget(budget.costPerItemUsd)) break;

    const custom = input.summarize
      ? input.summarize(entry, {
          remainingRunCostUsd: Math.max(0, Number((budget.maxCostUsd - runCostUsd).toFixed(6))),
          remainingDailyCostUsd: Math.max(0, Number((budget.dailyCostCapUsd - (dailySpendBefore + runCostUsd)).toFixed(6))),
        })
      : null;
    const itemCost = custom?.costUsd ?? budget.costPerItemUsd;
    if (!Number.isFinite(itemCost) || itemCost < 0) {
      throw new ConsolidationBatchError(batchId, `Invalid summarizer cost: ${String(itemCost)}`);
    }
    // Always charge incurred summarizer spend & item count immediately so rejected/empty/suppressed outputs never bypass caps.
    runCostUsd += itemCost;
    processedItems += 1;
    if (dailySpendBefore + runCostUsd > budget.dailyCostCapUsd + 1e-12) { stoppedReason = "daily_cost_cap"; break; }
    if (runCostUsd > budget.maxCostUsd + 1e-12) { stoppedReason = "run_cost_cap"; break; }

    const summaryText = (
      custom?.summary ?? deterministicExtractiveSummary(entry.content, Math.max(120, Math.floor(budget.summaryMinLength * 0.65)))
    ).trim();
    if (!summaryText) continue;

    const nextTags = [...new Set([...entry.tags, "consolidated:summarized"])];
    if (findMatchingSuppression(db, { ...entry, content: summaryText, tags: nextTags }) !== null) {
      skippedSuppressedCount += 1;
      continue;
    }

    const updated = upsertMemoryEntryInTx(
      db,
      buildNextRevisionInput(entry, { content: summaryText, tags: nextTags, recordedAtMs: Math.max(now, entry.recordedAtMs + 1) }),
      now,
    );
    pendingBatchItems.push({ compartmentId: entry.compartmentId, actionKind: "summarize", beforeRows: [row], createdIds: [updated.id] });
    summarizedEntryIds.push(updated.id);
    summarizedCount += 1;
  }

  // Pass 2: Boundary-scoped conflict detection & low-risk near-duplicate clustering
  if (stoppedReason === "completed") {
    const activeRows = queryActiveConsolidationRows(db, now, { compartmentId: compartmentFilter, spaceId: spaceFilter });
    const byGroup = new Map<string, Array<{ row: MemoryEntryRow; entry: ProjectedMemoryEntry }>>();
    for (const row of activeRows) {
      const entry = mapMemoryEntryRow(row);
      if (findMatchingSuppression(db, entry) !== null) { skippedSuppressedCount += 1; continue; }
      const key = `${entry.compartmentId}|${entry.scope}|${entry.spaceId ?? ""}|${entry.conversationId ?? ""}|${entry.botId ?? ""}`;
      const list = byGroup.get(key) ?? [];
      list.push({ row, entry });
      byGroup.set(key, list);
    }

    const consumedIds = new Set<string>();
    outer: for (const group of byGroup.values()) {
      for (let i = 0; i < group.length; i++) {
        const left = group[i];
        if (consumedIds.has(left.entry.id)) continue;

        for (let j = i + 1; j < group.length; j++) {
          const right = group[j];
          if (consumedIds.has(right.entry.id) || left.entry.lineageId === right.entry.lineageId) continue;

          const conflictReason = detectConflictReason(left.entry, right.entry, budget.nearDuplicateThreshold);
          if (conflictReason !== null) {
            const [firstId, secondId] = left.entry.id.localeCompare(right.entry.id) <= 0
              ? [left.entry.id, right.entry.id]
              : [right.entry.id, left.entry.id];
            const existing = db
              .prepare(`SELECT id FROM memory_conflict_candidates WHERE entry_a_id = ? AND entry_b_id = ? AND status = 'pending'`)
              .get(firstId, secondId) as { id: string } | undefined;
            if (existing) continue;
            if (!checkBudget(0)) break outer;

            const conflictId = `mcf_${crypto.randomUUID().slice(0, 12)}`;
            const topicKey = normalizeForMatch(left.entry.title).slice(0, 200) || left.entry.id;
            db.prepare(
              `INSERT INTO memory_conflict_candidates(id, compartment_id, space_id, entry_a_id, entry_b_id, topic_key, reason, status, created_at_ms, resolved_at_ms)
               VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, NULL)`,
            ).run(conflictId, left.entry.compartmentId, left.entry.spaceId ?? null, firstId, secondId, topicKey, conflictReason.slice(0, 500), now);
            const row = db.prepare(`SELECT * FROM memory_conflict_candidates WHERE id = ?`).get(conflictId) as unknown as ConflictCandidateRow;
            conflictCandidates.push(mapConflictCandidateRow(row));
            pendingBatchItems.push({ compartmentId: left.entry.compartmentId, actionKind: "conflict", beforeRows: [], createdIds: [conflictId] });
            conflictCandidateCount += 1;
            processedItems += 1;
            continue;
          }

          if (left.entry.layer !== right.entry.layer || left.entry.worldScope !== right.entry.worldScope) continue;
          const sim = jaccardSimilarity(
            tokenizeNormalized(`${left.entry.title} ${left.entry.content}`),
            tokenizeNormalized(`${right.entry.title} ${right.entry.content}`),
          );
          if (sim < budget.nearDuplicateThreshold) continue;
          if (!checkBudget(budget.costPerItemUsd)) break outer;

          const { survivor, duplicate } = pickCanonicalSurvivor(left.entry, right.entry);
          const survivorRow = survivor.id === left.entry.id ? left.row : right.row;
          const dupRow = duplicate.id === left.entry.id ? left.row : right.row;
          const mergedTags = [...new Set([...survivor.tags, ...duplicate.tags, "consolidated:merged"])];
          if (findMatchingSuppression(db, { ...survivor, tags: mergedTags }) !== null) {
            skippedSuppressedCount += 1;
            continue;
          }

          const merged = upsertMemoryEntryInTx(
            db,
            buildNextRevisionInput(survivor, {
              validFromMs: Math.min(survivor.validFromMs, duplicate.validFromMs),
              recordedAtMs: Math.max(now, survivor.recordedAtMs + 1),
              confidence: Math.max(survivor.confidence, duplicate.confidence),
              pinned: survivor.pinned || duplicate.pinned,
              decayScore: Math.max(survivor.decayScore, duplicate.decayScore),
              tags: mergedTags,
            }),
            now,
          );
          db.prepare(`UPDATE memory_entries SET is_head = 0, superseded_at = COALESCE(superseded_at, ?) WHERE id = ?`).run(now, duplicate.id);
          db.prepare(`DELETE FROM memory_fts WHERE entry_id = ?`).run(duplicate.id);

          pendingBatchItems.push({ compartmentId: survivor.compartmentId, actionKind: "merge", beforeRows: [survivorRow, dupRow], createdIds: [merged.id] });
          consumedIds.add(left.entry.id);
          consumedIds.add(right.entry.id);
          mergedSurvivorIds.push(merged.id);
          supersededDuplicateIds.push(duplicate.id);
          mergedClusterCount += 1;
          processedItems += 1;
          runCostUsd += budget.costPerItemUsd;
          break;
        }
      }
    }
  }

  const roundedRunCost = Number(runCostUsd.toFixed(6));
  if (roundedRunCost > 0) {
    db.prepare(`INSERT INTO memory_consolidation_spend_ledger(day_key, cost_usd, recorded_at_ms) VALUES (?, ?, ?)`).run(
      dayKey,
      roundedRunCost,
      now,
    );
  }
  db.prepare(
    `INSERT INTO memory_consolidation_batches(
       batch_id, compartment_id, day_key, status, summarized_count, merged_cluster_count,
       conflict_candidate_count, skipped_suppressed_count, processed_items, estimated_cost_usd,
       stopped_reason, created_at_ms, undone_at_ms
     ) VALUES (?, ?, ?, 'applied', ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
  ).run(batchId, compartmentFilter ?? null, dayKey, summarizedCount, mergedClusterCount, conflictCandidateCount, skippedSuppressedCount, processedItems, roundedRunCost, stoppedReason, now);

  const insertItem = db.prepare(
    `INSERT INTO memory_consolidation_batch_items(batch_id, compartment_id, action_kind, before_rows_json, created_ids_json)
     VALUES (?, ?, ?, ?, ?)`,
  );
  for (const item of pendingBatchItems) {
    insertItem.run(batchId, item.compartmentId, item.actionKind, JSON.stringify(item.beforeRows), JSON.stringify(item.createdIds));
  }

  const batchRow = db.prepare(`SELECT * FROM memory_consolidation_batches WHERE batch_id = ?`).get(batchId) as unknown as ConsolidationBatchRow;
  return {
    batch: mapConsolidationBatchRow(batchRow),
    summarizedEntryIds,
    mergedSurvivorIds,
    supersededDuplicateIds,
    conflictCandidates,
    dailySpendUsdAfterRun: Number((dailySpendBefore + roundedRunCost).toFixed(6)),
  };
}

/**
 * Atomically restores exact prior memory entries and FTS5 index from a consolidation batch,
 * refusing to resurrect shredded compartments or entries matched by active suppressions.
 */
export function undoConsolidationBatchInTx(db: DatabaseSync, batchId: string, now: number): UndoConsolidationResult {
  const validBatchId = IdSchema.parse(batchId);
  const batchRow = db.prepare(`SELECT * FROM memory_consolidation_batches WHERE batch_id = ?`).get(validBatchId) as
    | ConsolidationBatchRow
    | undefined;
  if (!batchRow) {
    throw new ConsolidationBatchError(validBatchId, "Batch does not exist (or was purged by compartment shred)");
  }
  if (batchRow.status !== "applied") {
    throw new ConsolidationBatchError(validBatchId, `Batch already has status '${batchRow.status}'`);
  }
  if (batchRow.compartment_id && isCompartmentShredded(db, batchRow.compartment_id)) {
    throw new ConsolidationBatchError(validBatchId, `Compartment '${batchRow.compartment_id}' was shredded`);
  }

  const items = db
    .prepare(`SELECT * FROM memory_consolidation_batch_items WHERE batch_id = ? ORDER BY id DESC`)
    .all(validBatchId) as unknown as ConsolidationBatchItemRow[];
  const expectedActions = batchRow.summarized_count + batchRow.merged_cluster_count + batchRow.conflict_candidate_count;
  if (expectedActions > 0 && items.length === 0) {
    throw new ConsolidationBatchError(validBatchId, "Batch undo snapshots were purged by compartment shred; cannot resurrect erased entries");
  }

  const restoredEntryIds: string[] = [];
  const removedEntryIds: string[] = [];
  const removedConflictIds: string[] = [];
  const skippedSuppressedIds: string[] = [];

  for (const item of items) {
    if (isCompartmentShredded(db, item.compartment_id)) {
      throw new ConsolidationBatchError(validBatchId, `Compartment '${item.compartment_id}' was shredded`);
    }
    const createdIds = JSON.parse(item.created_ids_json) as string[];
    const beforeRows = JSON.parse(item.before_rows_json) as MemoryEntryRow[];

    if (item.action_kind === "conflict") {
      for (const cid of createdIds) {
        const del = db.prepare(`DELETE FROM memory_conflict_candidates WHERE id = ?`).run(cid);
        if (Number(del.changes) > 0) removedConflictIds.push(cid);
      }
      continue;
    }

    for (const createdId of createdIds) {
      const createdRow = db.prepare(`SELECT lineage_id, revision, lifecycle_state FROM memory_entries WHERE id = ?`).get(createdId) as
        | { lineage_id: string; revision: number; lifecycle_state?: string }
        | undefined;
      if (!createdRow) throw new ConsolidationBatchError(validBatchId, `Created entry '${createdId}' is missing; undo aborted`);
      if (createdRow.lifecycle_state === "archived") {
        throw new ConsolidationBatchError(validBatchId, `Created entry '${createdId}' was archived; undo aborted to prevent resurrection`);
      }
      const maxRevRow = db.prepare(`SELECT MAX(revision) AS max_rev FROM memory_entries WHERE lineage_id = ?`).get(createdRow.lineage_id) as
        | { max_rev: number | null }
        | undefined;
      if (maxRevRow?.max_rev != null && Number(maxRevRow.max_rev) > createdRow.revision) {
        throw new ConsolidationBatchError(validBatchId, `Lineage '${createdRow.lineage_id}' has newer revision(s) (max=${maxRevRow.max_rev}); undo aborted`);
      }
    }

    for (const prev of beforeRows) {
      const curPrev = db.prepare(`SELECT lifecycle_state FROM memory_entries WHERE id = ?`).get(prev.id) as { lifecycle_state?: string } | undefined;
      if (curPrev?.lifecycle_state === "archived") {
        throw new ConsolidationBatchError(validBatchId, `Source entry '${prev.id}' was archived; undo aborted to prevent resurrection`);
      }
      const maxOther = (
        createdIds.length > 0
          ? db.prepare(`SELECT MAX(revision) AS max_rev FROM memory_entries WHERE lineage_id = ? AND id NOT IN (${createdIds.map(() => "?").join(", ")})`).get(prev.lineage_id, ...createdIds)
          : db.prepare(`SELECT MAX(revision) AS max_rev FROM memory_entries WHERE lineage_id = ?`).get(prev.lineage_id)
      ) as { max_rev: number | null } | undefined;
      if (maxOther?.max_rev != null && Number(maxOther.max_rev) > prev.revision) {
        throw new ConsolidationBatchError(validBatchId, `Lineage '${prev.lineage_id}' has newer revision(s) after consolidation; undo aborted`);
      }
    }

    for (const createdId of createdIds) {
      db.prepare(`DELETE FROM memory_fts WHERE entry_id = ?`).run(createdId);
      const del = db.prepare(`DELETE FROM memory_entries WHERE id = ?`).run(createdId);
      if (Number(del.changes) > 0) removedEntryIds.push(createdId);
    }

    for (const prev of beforeRows) {
      if (isCompartmentShredded(db, prev.compartment_id)) continue;
      if (findMatchingSuppression(db, mapMemoryEntryRow(prev)) !== null) {
        skippedSuppressedIds.push(prev.id);
        continue;
      }
      restoreEntryRowInTx(db, prev);
      restoredEntryIds.push(prev.id);
    }
  }

  db.prepare(`UPDATE memory_consolidation_batches SET status = 'undone', undone_at_ms = ? WHERE batch_id = ?`).run(now, validBatchId);
  return { batchId: validBatchId, restoredEntryIds, removedEntryIds, removedConflictIds, skippedSuppressedIds, undoneAtMs: now };
}
