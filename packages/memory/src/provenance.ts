import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  CompartmentIdSchema,
  IdSchema,
  MemoryProvenanceEdgeSchema,
  ProvenanceRelationSchema,
  type MemoryProvenanceEdge,
  type ProvenanceRelation,
} from "../../contracts/src/index.ts";
import { isCompartmentShreddedInDb, linkExistingCheckpointCompartment } from "./checkpoints.ts";
import { isEntryExcludedByDisclosure, isEntryExplicitlyGranted, isForeignBotEntry } from "./disclosure.ts";
import {
  assertValidContext,
  findMatchingSuppression,
  isForeignSpaceEntry,
  matchesCompiledSuppression,
  recordAccessLogEntry,
  type CompiledSuppression,
  type NormalizedAccessContext,
} from "./query.ts";
import { mapMemoryEntryRow, type MemoryEntryRow } from "./schema.ts";
import { CompartmentShreddedError, type MemoryAccessContext, type MemoryLayer, type MemoryScope, type ProjectedMemoryEntry } from "./types.ts";

export interface ProvenanceEdgeRow {
  id: string;
  compartment_id: string;
  src_kind: string;
  src_id: string;
  src_lineage_id: string;
  dst_kind: string;
  dst_id: string;
  dst_compartment_id: string;
  relation: ProvenanceRelation;
  and_group: number;
  truth_record_id: string | null;
  created_at_ms: number;
}

export interface InsertProvenanceEdgeInput {
  id?: string;
  compartmentId: string;
  srcId: string;
  srcLineageId: string;
  dstId: string;
  dstCompartmentId: string;
  relation: ProvenanceRelation;
  andGroup?: number;
  truthRecordId?: string | null;
  createdAtMs: number;
}

export interface OneHopNeighborCandidate {
  neighborId: string;
  seedId: string;
  seedCompartmentId: string;
  seedScore: number;
  relation: "derived_from" | "supports" | "supersedes";
  direction: "outgoing" | "incoming";
}

export const MAX_LINEAGE_EXPANSION_NEIGHBORS = 32;

export function initProvenanceSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS entity_provenance_edges (
      id TEXT PRIMARY KEY,
      compartment_id TEXT NOT NULL,
      src_kind TEXT NOT NULL DEFAULT 'memory',
      src_id TEXT NOT NULL,
      src_lineage_id TEXT NOT NULL,
      dst_kind TEXT NOT NULL DEFAULT 'memory',
      dst_id TEXT NOT NULL,
      dst_compartment_id TEXT NOT NULL,
      relation TEXT NOT NULL CHECK(relation IN ('derived_from', 'supersedes', 'supports', 'contradicts')),
      and_group INTEGER NOT NULL DEFAULT 0,
      truth_record_id TEXT,
      created_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_prov_src ON entity_provenance_edges(src_kind, src_id);
    CREATE INDEX IF NOT EXISTS idx_prov_dst ON entity_provenance_edges(dst_kind, dst_id);
    CREATE INDEX IF NOT EXISTS idx_prov_cmp ON entity_provenance_edges(compartment_id);
    CREATE INDEX IF NOT EXISTS idx_prov_dst_cmp ON entity_provenance_edges(dst_compartment_id);
  `);

  const cols = db.prepare(`PRAGMA table_info(memory_entries)`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === "truth_verified")) {
    db.exec(`ALTER TABLE memory_entries ADD COLUMN truth_verified INTEGER NOT NULL DEFAULT 0`);
  }
}

export function mapProvenanceEdgeRow(row: ProvenanceEdgeRow): MemoryProvenanceEdge {
  return MemoryProvenanceEdgeSchema.parse({
    id: row.id,
    compartmentId: row.compartment_id,
    srcKind: row.src_kind === "memory" ? "memory" : "memory",
    srcId: row.src_id,
    srcLineageId: row.src_lineage_id,
    dstKind: row.dst_kind === "memory" ? "memory" : "memory",
    dstId: row.dst_id,
    dstCompartmentId: row.dst_compartment_id,
    relation: row.relation,
    andGroup: row.and_group,
    truthRecordId: row.truth_record_id,
    createdAtMs: row.created_at_ms,
  });
}

export function insertProvenanceEdgesInTx(
  db: DatabaseSync,
  inputs: readonly InsertProvenanceEdgeInput[],
): MemoryProvenanceEdge[] {
  const seen = new Set<string>();
  const created: MemoryProvenanceEdge[] = [];
  const stmt = db.prepare(
    `INSERT INTO entity_provenance_edges(
       id, compartment_id, src_kind, src_id, src_lineage_id,
       dst_kind, dst_id, dst_compartment_id, relation, and_group, truth_record_id, created_at_ms
     ) VALUES (?, ?, 'memory', ?, ?, 'memory', ?, ?, ?, ?, ?, ?)`,
  );

  for (const input of inputs) {
    const compartmentId = CompartmentIdSchema.parse(input.compartmentId);
    const dstCompartmentId = CompartmentIdSchema.parse(input.dstCompartmentId);
    if (isCompartmentShreddedInDb(db, compartmentId)) {
      throw new CompartmentShreddedError(compartmentId, "provenance_link");
    }
    if (isCompartmentShreddedInDb(db, dstCompartmentId)) {
      throw new CompartmentShreddedError(dstCompartmentId, "provenance_link");
    }
    const srcId = IdSchema.parse(input.srcId);
    const srcLineageId = IdSchema.parse(input.srcLineageId);
    const dstId = IdSchema.parse(input.dstId);
    const relation = ProvenanceRelationSchema.parse(input.relation);
    const andGroup = input.andGroup ?? 0;
    const dedupeKey = `${srcId}|${dstId}|${relation}|${andGroup}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const id = input.id ? IdSchema.parse(input.id) : `ped_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    stmt.run(
      id,
      compartmentId,
      srcId,
      srcLineageId,
      dstId,
      dstCompartmentId,
      relation,
      andGroup,
      input.truthRecordId ?? null,
      input.createdAtMs,
    );
    const row = db
      .prepare(`SELECT * FROM entity_provenance_edges WHERE id = ?`)
      .get(id) as unknown as ProvenanceEdgeRow;
    created.push(mapProvenanceEdgeRow(row));
  }
  return created;
}

export function listProvenanceEdgesForMemory(
  db: DatabaseSync,
  memoryId: string,
): { outgoing: MemoryProvenanceEdge[]; incoming: MemoryProvenanceEdge[] } {
  const outgoingRows = db
    .prepare(
      `SELECT * FROM entity_provenance_edges
       WHERE src_kind = 'memory' AND src_id = ?
       ORDER BY created_at_ms ASC, id ASC`,
    )
    .all(memoryId) as unknown as ProvenanceEdgeRow[];
  const incomingRows = db
    .prepare(
      `SELECT * FROM entity_provenance_edges
       WHERE dst_kind = 'memory' AND dst_id = ?
       ORDER BY created_at_ms ASC, id ASC`,
    )
    .all(memoryId) as unknown as ProvenanceEdgeRow[];
  return {
    outgoing: outgoingRows.map(mapProvenanceEdgeRow),
    incoming: incomingRows.map(mapProvenanceEdgeRow),
  };
}

export function getOutgoingEdgesForMemory(db: DatabaseSync, memoryId: string): MemoryProvenanceEdge[] {
  const rows = db
    .prepare(
      `SELECT * FROM entity_provenance_edges
       WHERE src_kind = 'memory' AND src_id = ?
       ORDER BY created_at_ms ASC, id ASC`,
    )
    .all(memoryId) as unknown as ProvenanceEdgeRow[];
  return rows.map(mapProvenanceEdgeRow);
}

/**
 * Checks whether adding edges `sourceMemoryId (sourceLineageId) -> targetMemoryIds`
 * creates a direct self-loop or multi-hop provenance cycle across revisions/lineages.
 */
export function detectProvenanceCycle(
  db: DatabaseSync,
  sourceMemoryId: string,
  sourceLineageId: string | null,
  targetMemoryIds: readonly string[],
): { hasCycle: boolean; cycleTargetId?: string } {
  const lineageStmt = db.prepare(`SELECT lineage_id FROM memory_entries WHERE id = ?`);
  const revIdsStmt = db.prepare(`SELECT id FROM memory_entries WHERE lineage_id = ?`);
  const outStmt = db.prepare(
    `SELECT dst_id FROM entity_provenance_edges WHERE src_kind = 'memory' AND src_id = ?`,
  );
  const lineageCache = new Map<string, string | null>();
  const revIdsCache = new Map<string, string[]>();
  const getLineage = (id: string): string | null => {
    if (lineageCache.has(id)) return lineageCache.get(id)!;
    const row = lineageStmt.get(id) as { lineage_id: string } | undefined;
    const val = row?.lineage_id ?? null;
    lineageCache.set(id, val);
    return val;
  };
  const getLineageRevIds = (lineageId: string): string[] => {
    const cached = revIdsCache.get(lineageId);
    if (cached) return cached;
    const rows = revIdsStmt.all(lineageId) as Array<{ id: string }>;
    const ids = rows.map((r) => r.id);
    revIdsCache.set(lineageId, ids);
    return ids;
  };

  const effectiveSourceLineage = sourceLineageId ?? getLineage(sourceMemoryId);

  for (const targetId of targetMemoryIds) {
    if (targetId === sourceMemoryId) {
      return { hasCycle: true, cycleTargetId: targetId };
    }
    const targetLineage = getLineage(targetId);
    if (effectiveSourceLineage && targetLineage === effectiveSourceLineage) {
      return { hasCycle: true, cycleTargetId: targetId };
    }

    const visited = new Set<string>([targetId]);
    const expandedLineages = new Set<string>();
    const queue: string[] = [targetId];
    let steps = 0;
    while (queue.length > 0 && steps < 4096) {
      steps += 1;
      const cur = queue.shift()!;
      const curLineage = getLineage(cur);
      const idsToExpand: string[] = [cur];
      if (curLineage && !expandedLineages.has(curLineage)) {
        expandedLineages.add(curLineage);
        for (const revId of getLineageRevIds(curLineage)) {
          if (revId === sourceMemoryId) {
            return { hasCycle: true, cycleTargetId: targetId };
          }
          visited.add(revId);
          if (revId !== cur) idsToExpand.push(revId);
        }
      }
      for (const srcId of idsToExpand) {
        const edges = outStmt.all(srcId) as Array<{ dst_id: string }>;
        for (const e of edges) {
          if (e.dst_id === sourceMemoryId) {
            return { hasCycle: true, cycleTargetId: targetId };
          }
          if (effectiveSourceLineage && getLineage(e.dst_id) === effectiveSourceLineage) {
            return { hasCycle: true, cycleTargetId: targetId };
          }
          if (!visited.has(e.dst_id)) {
            visited.add(e.dst_id);
            queue.push(e.dst_id);
          }
        }
      }
    }
  }
  return { hasCycle: false };
}

/**
 * Purges ALL provenance edges touching `compartmentId` (as source OR destination) inside the
 * compartment shred transaction so zero residual IDs or cross-compartment links survive in cognition.sqlite.
 */
export function purgeCompartmentProvenanceInTx(
  db: DatabaseSync,
  compartmentId: string,
  extra?: { entryIds?: readonly string[]; lineageIds?: readonly string[] },
): number {
  const valid = CompartmentIdSchema.parse(compartmentId);
  let deleted = Number(
    db
      .prepare(`DELETE FROM entity_provenance_edges WHERE compartment_id = ? OR dst_compartment_id = ?`)
      .run(valid, valid).changes,
  );
  if (extra?.entryIds && extra.entryIds.length > 0) {
    for (let i = 0; i < extra.entryIds.length; i += 400) {
      const chunk = extra.entryIds.slice(i, i + 400);
      const ph = chunk.map(() => "?").join(", ");
      deleted += Number(
        db
          .prepare(`DELETE FROM entity_provenance_edges WHERE src_id IN (${ph}) OR dst_id IN (${ph})`)
          .run(...chunk, ...chunk).changes,
      );
    }
  }
  if (extra?.lineageIds && extra.lineageIds.length > 0) {
    for (let i = 0; i < extra.lineageIds.length; i += 400) {
      const chunk = extra.lineageIds.slice(i, i + 400);
      const ph = chunk.map(() => "?").join(", ");
      deleted += Number(
        db
          .prepare(`DELETE FROM entity_provenance_edges WHERE src_lineage_id IN (${ph})`)
          .run(...chunk).changes,
      );
    }
  }
  return deleted;
}

/**
 * Collects bounded 1-hop provenance neighbors (`derived_from`, `supports`, `supersedes`, bidirectional)
 * for lexical search seed hits, strictly capped at `maxNeighbors` (default 32).
 */
export function collectOneHopNeighbors(
  db: DatabaseSync,
  seeds: readonly { id: string; compartmentId: string; score: number }[],
  maxNeighbors = MAX_LINEAGE_EXPANSION_NEIGHBORS,
): OneHopNeighborCandidate[] {
  const cap = Math.min(MAX_LINEAGE_EXPANSION_NEIGHBORS, Math.max(0, Math.floor(maxNeighbors)));
  if (cap === 0 || seeds.length === 0) return [];

  const seedIds = new Set(seeds.map((s) => s.id));
  const seenNeighbors = new Set<string>();
  const out: OneHopNeighborCandidate[] = [];

  const outStmt = db.prepare(
    `SELECT dst_id, relation FROM entity_provenance_edges
     WHERE src_kind = 'memory' AND src_id = ? AND relation IN ('derived_from', 'supports', 'supersedes')
     ORDER BY created_at_ms DESC, id ASC`,
  );
  const inStmt = db.prepare(
    `SELECT src_id, relation FROM entity_provenance_edges
     WHERE dst_kind = 'memory' AND dst_id = ? AND relation IN ('derived_from', 'supports', 'supersedes')
     ORDER BY created_at_ms DESC, id ASC`,
  );

  for (const seed of seeds) {
    if (out.length >= cap) break;
    const outgoing = outStmt.all(seed.id) as Array<{
      dst_id: string;
      relation: "derived_from" | "supports" | "supersedes";
    }>;
    for (const row of outgoing) {
      if (out.length >= cap) break;
      if (seedIds.has(row.dst_id) || seenNeighbors.has(row.dst_id)) continue;
      seenNeighbors.add(row.dst_id);
      out.push({
        neighborId: row.dst_id,
        seedId: seed.id,
        seedCompartmentId: seed.compartmentId,
        seedScore: seed.score,
        relation: row.relation,
        direction: "outgoing",
      });
    }

    if (out.length >= cap) break;
    const incoming = inStmt.all(seed.id) as Array<{
      src_id: string;
      relation: "derived_from" | "supports" | "supersedes";
    }>;
    for (const row of incoming) {
      if (out.length >= cap) break;
      if (seedIds.has(row.src_id) || seenNeighbors.has(row.src_id)) continue;
      seenNeighbors.add(row.src_id);
      out.push({
        neighborId: row.src_id,
        seedId: seed.id,
        seedCompartmentId: seed.compartmentId,
        seedScore: seed.score,
        relation: row.relation,
        direction: "incoming",
      });
    }
  }
  return out;
}

export function getMemoryEntryRawInDb(db: DatabaseSync, memoryId: string): ProjectedMemoryEntry | null {
  const row = db.prepare(`SELECT * FROM memory_entries WHERE id = ?`).get(memoryId) as MemoryEntryRow | undefined;
  return row ? mapMemoryEntryRow(row) : null;
}

/**
 * Pure scope/space/bot/disclosure read-authorization check for a projected memory entry.
 * Shared between `getAuthorizedMemoryEntryInDb` and Ring-0 closure state construction.
 */
export function isMemoryEntryReadableByContext(
  entry: ProjectedMemoryEntry,
  ctx: NormalizedAccessContext,
): boolean {
  if (isEntryExcludedByDisclosure(entry, ctx.disclosure)) return false;

  const foreignSpace = isForeignSpaceEntry(entry, ctx.spaceId);
  const foreignBot = isForeignBotEntry(entry, ctx);
  const explicitGrant = isEntryExplicitlyGranted(entry, ctx.disclosure);

  const crossSpaceDisallowed =
    !explicitGrant &&
    foreignSpace &&
    (!ctx.allowCrossSpace || (ctx.targetSpaceIds !== null && !ctx.targetSpaceIds.includes(entry.spaceId!)));
  if (crossSpaceDisallowed) return false;

  const denyScope =
    !explicitGrant &&
    ((entry.scope === "conversation" && entry.conversationId !== ctx.conversationId) ||
      foreignBot ||
      ((ctx.disclosure.callerMode === "bot" || ctx.botId !== null) &&
        !ctx.disclosure.shareOwnPrivateInSpaces &&
        ctx.spaceId !== null &&
        entry.scope === "bot" &&
        entry.botId === ctx.botId));
  return !denyScope;
}

/**
 * Pure non-logging fail-closed read authorization check for a single memory revision.
 * Mirrors `resolveAuthorizedDirectEntry` & `buildVisibilityWhere` exactly without creating
 * existence-oracle rows in `memory_access_log`.
 */
export function getAuthorizedMemoryEntryInDb(
  db: DatabaseSync,
  memoryId: string,
  rawOrNormCtx: MemoryAccessContext | NormalizedAccessContext,
  opts?: {
    asOfMs?: number;
    validAtMs?: number;
    asOfRecordedMs?: number;
    includeExpired?: boolean;
    includeHistory?: boolean;
    includeArchived?: boolean;
    layers?: readonly MemoryLayer[];
    scopes?: readonly MemoryScope[];
    compiledSuppressions?: readonly CompiledSuppression[];
  },
): ProjectedMemoryEntry | null {
  const ctx: NormalizedAccessContext =
    "disclosure" in rawOrNormCtx ? rawOrNormCtx : assertValidContext(rawOrNormCtx);
  const row = db.prepare(`SELECT * FROM memory_entries WHERE id = ?`).get(memoryId) as MemoryEntryRow | undefined;
  if (!row) return null;
  if (isCompartmentShreddedInDb(db, row.compartment_id)) return null;

  const entry = mapMemoryEntryRow(row);
  if (!isMemoryEntryReadableByContext(entry, ctx)) return null;

  const allowArchived = opts?.includeArchived ?? ctx.disclosure.includeArchived;
  if (!allowArchived && entry.lifecycleState === "archived") return null;

  if (opts?.layers && opts.layers.length > 0 && !opts.layers.includes(entry.layer)) return null;
  if (opts?.scopes && opts.scopes.length > 0 && !opts.scopes.includes(entry.scope)) return null;

  const asOfMs = opts?.asOfMs ?? Date.now();
  const hasExplicitValidAt = opts?.validAtMs !== undefined || ctx.validAtMs !== null;
  const effectiveValidAt = opts?.validAtMs ?? ctx.validAtMs ?? asOfMs;
  const effectiveRecordedAt = opts?.asOfRecordedMs ?? ctx.asOfRecordedMs ?? null;
  const includeExpired = opts?.includeExpired === true;
  const includeHistory = opts?.includeHistory === true;

  if (effectiveRecordedAt !== null) {
    const inTxnWindow =
      entry.recordedAtMs <= effectiveRecordedAt &&
      (entry.supersededAtMs === null || effectiveRecordedAt < entry.supersededAtMs);
    const inValidWindow =
      entry.validFromMs <= effectiveValidAt &&
      (entry.validToMs === null || effectiveValidAt < entry.validToMs) &&
      (includeExpired || entry.expiresAtMs === null || effectiveValidAt < entry.expiresAtMs);
    if (!inTxnWindow || !inValidWindow) return null;

    const maxRevRow = db
      .prepare(
        `SELECT MAX(revision) AS max_rev FROM memory_entries
         WHERE lineage_id = ? AND recorded_at <= ? AND (superseded_at IS NULL OR ? < superseded_at)`,
      )
      .get(entry.lineageId, effectiveRecordedAt, effectiveRecordedAt) as { max_rev: number | null } | undefined;
    if (maxRevRow?.max_rev == null || Number(maxRevRow.max_rev) !== entry.revision) return null;
  } else if (!includeExpired && !includeHistory) {
    const isActive =
      entry.isHead &&
      entry.supersededAtMs === null &&
      entry.validFromMs <= effectiveValidAt &&
      (entry.validToMs === null || effectiveValidAt < entry.validToMs) &&
      (entry.expiresAtMs === null || effectiveValidAt < entry.expiresAtMs);
    if (!isActive) return null;
  } else {
    if (hasExplicitValidAt) {
      const inValidWindow =
        entry.validFromMs <= effectiveValidAt &&
        (entry.validToMs === null || effectiveValidAt < entry.validToMs);
      if (!inValidWindow) return null;
    }
    if (!includeExpired && entry.expiresAtMs !== null && !(effectiveValidAt < entry.expiresAtMs)) {
      return null;
    }
  }

  const suppressed = opts?.compiledSuppressions
    ? matchesCompiledSuppression(opts.compiledSuppressions, entry)
    : findMatchingSuppression(db, entry);
  if (suppressed !== null) return null;

  return entry;
}

/**
 * Records real-name `memory_access_log` audit entries & active conversation checkpoint
 * compartment links for lineage-expanded search hits.
 */
export function auditExpandedMemoryHits(
  db: DatabaseSync,
  rawCtx: MemoryAccessContext,
  entries: readonly ProjectedMemoryEntry[],
  nowMs: number,
): void {
  if (entries.length === 0) return;
  const ctx = assertValidContext(rawCtx);
  const linkCp = (convId: string, cmpId: string, ts: number) => {
    linkExistingCheckpointCompartment(db, convId, cmpId, "read", ts, ctx.spaceId);
  };

  const foreignEntries = entries.filter(
    (e) => isForeignSpaceEntry(e, ctx.spaceId) || isForeignBotEntry(e, ctx) || isEntryExplicitlyGranted(e, ctx.disclosure),
  );
  const localEntries = entries.filter((e) => !foreignEntries.includes(e));

  for (const foreign of foreignEntries) {
    recordAccessLogEntry(
      db,
      nowMs,
      {
        actorId: ctx.actorId,
        operation: "search_memory",
        layer: "L2",
        callerSpaceId: ctx.spaceId,
        callerConversationId: ctx.conversationId,
        targetMemoryId: foreign.id,
        targetSpaceId: foreign.spaceId ?? null,
        targetCompartmentId: foreign.compartmentId,
        crossSpace: true,
        allowed: true,
        resultCount: 1,
      },
      linkCp,
    );
  }

  const localCmps = [...new Set(localEntries.map((e) => e.compartmentId))];
  for (const cmp of localCmps) {
    const group = localEntries.filter((e) => e.compartmentId === cmp);
    recordAccessLogEntry(
      db,
      nowMs,
      {
        actorId: ctx.actorId,
        operation: "search_memory",
        layer: "L2",
        callerSpaceId: ctx.spaceId,
        callerConversationId: ctx.conversationId,
        targetMemoryId: group.length === 1 ? group[0].id : null,
        targetSpaceId: group[0]?.spaceId ?? null,
        targetCompartmentId: cmp,
        crossSpace: false,
        allowed: true,
        resultCount: group.length,
      },
      linkCp,
    );
  }
}
