import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  DEFAULT_BOT_CAP_PRESET,
  DEFAULT_BOT_DISCLOSURE_POLICY,
  type Bot,
  type ClippedSourceRecord,
  type Deliberation,
  type LivingSynthesis,
  type Mandate,
  type MarginNote,
  type MemoryEntry,
  type Space,
  type SpaceBot,
  type TensionCard,
  type WorkstreamBinding,
} from "../../../contracts/src/index.ts";
import type {
  ExportableBotChatTurn,
  ExportableChatTurn,
  ExportableCommitment,
  ExportableNote,
} from "./types.ts";

const WINDOWS_RESERVED_NAME_RX = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * Unicode/CJK-safe filesystem slug generator:
 * Preserves Unicode letters/digits (e.g. `烘焙店成本与营销`), strips ONLY control characters,
 * path separators/traversal (`..`), and filesystem-unsafe symbols (`/\:*?"<>|`).
 */
export function sanitizeExportSlug(raw: string, fallback = "item"): string {
  const normalized = raw
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f]+/g, "")
    .replace(/\.{2,}/g, "_")
    .replace(/[/\\:*?"<>|\s]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^[._]+|[._]+$/g, "");
  const bounded = Array.from(normalized).slice(0, 80).join("").replace(/^[._]+|[._]+$/g, "");
  if (!bounded) return fallback;
  return WINDOWS_RESERVED_NAME_RX.test(bounded) ? `item_${bounded}` : bounded;
}

function hasTable(db: DatabaseSync, tableName: string): boolean {
  const row = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`)
    .get(tableName) as { name: string } | undefined;
  return Boolean(row);
}

function parseJsonSafe<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string" || raw.length === 0) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}

function queryRows(db: DatabaseSync, table: string, sql: string): Array<Record<string, unknown>> {
  return hasTable(db, table) ? (db.prepare(sql).all() as Array<Record<string, unknown>>) : [];
}

const optStr = (v: unknown): string | undefined => (v != null ? String(v) : undefined);
const optNum = (v: unknown): number | undefined => (v != null ? Number(v) : undefined);
const nullStr = (v: unknown): string | null => (v != null ? String(v) : null);
const nullNum = (v: unknown): number | null => (v != null ? Number(v) : null);

export interface ShreddedFilterState {
  compartments: Set<string>;
  spaceIds: Set<string>;
  botIds: Set<string>;
}

export function isSpaceTombstone(space: Pick<Space, "status" | "name">): boolean {
  return space.status === "dropped" && space.name === "[shredded]";
}

export function isBotTombstone(bot: Pick<Bot, "name" | "personaPrompt">): boolean {
  return bot.name === "[shredded]" && bot.personaPrompt === "[shredded]";
}

export function isExcludedCompartment(compartmentId: string | null | undefined, shredded: ShreddedFilterState): boolean {
  if (!compartmentId) return false;
  const lower = compartmentId.toLowerCase();
  return (
    lower.startsWith("cmp_isolated_") ||
    lower.startsWith("cmp_review_") ||
    lower.startsWith("system:") ||
    lower.startsWith("sys:") ||
    shredded.compartments.has(compartmentId)
  );
}

/**
 * Collects ALL shredded and pending-shred compartments & tombstoned Space/Bot IDs across
 * `daemon.sqlite`, `cognition.sqlite`, and `kernel.sqlite` (strictly read-only).
 */
export function collectShreddedState(dataDir?: string): ShreddedFilterState {
  const state: ShreddedFilterState = {
    compartments: new Set<string>(),
    spaceIds: new Set<string>(),
    botIds: new Set<string>(),
  };
  if (!dataDir) return state;

  const daemonPath = path.join(dataDir, "daemon.sqlite");
  if (fs.existsSync(daemonPath)) {
    const db = new DatabaseSync(daemonPath, { readOnly: true });
    try {
      if (hasTable(db, "daemon_meta")) {
        const metaRows = db
          .prepare(`SELECT key FROM daemon_meta WHERE key LIKE 'shredded_compartment:%'`)
          .all() as Array<{ key: string }>;
        for (const r of metaRows) state.compartments.add(r.key.slice("shredded_compartment:".length));
      }
      if (hasTable(db, "pending_shred_compartments")) {
        const pendingRows = db
          .prepare(`SELECT compartment_id, space_id FROM pending_shred_compartments`)
          .all() as Array<{ compartment_id: string; space_id: string | null }>;
        for (const r of pendingRows) {
          state.compartments.add(r.compartment_id);
          if (r.space_id) state.spaceIds.add(r.space_id);
        }
      }
      if (hasTable(db, "spaces")) {
        const tombSpaces = db
          .prepare(`SELECT id, compartment_id FROM spaces WHERE status = 'dropped' AND name = '[shredded]'`)
          .all() as Array<{ id: string; compartment_id: string }>;
        for (const r of tombSpaces) {
          state.spaceIds.add(r.id);
          state.compartments.add(r.compartment_id);
        }
      }
      if (hasTable(db, "bots")) {
        const tombBots = db
          .prepare(`SELECT id, compartment_id FROM bots WHERE name = '[shredded]' AND persona_prompt = '[shredded]'`)
          .all() as Array<{ id: string; compartment_id: string }>;
        for (const r of tombBots) {
          state.botIds.add(r.id);
          state.compartments.add(r.compartment_id);
        }
      }
    } finally {
      db.close();
    }
  }

  const cogPath = path.join(dataDir, "cognition.sqlite");
  if (fs.existsSync(cogPath)) {
    const db = new DatabaseSync(cogPath, { readOnly: true });
    try {
      if (hasTable(db, "memory_shredded_compartments")) {
        const rows = db.prepare(`SELECT compartment_id FROM memory_shredded_compartments`).all() as Array<{ compartment_id: string }>;
        for (const r of rows) state.compartments.add(r.compartment_id);
      }
    } finally {
      db.close();
    }
  }

  const kernelPath = path.join(dataDir, "kernel.sqlite");
  if (fs.existsSync(kernelPath)) {
    const db = new DatabaseSync(kernelPath, { readOnly: true });
    try {
      if (hasTable(db, "records")) {
        const rows = db
          .prepare(
            `SELECT compartment FROM records
             GROUP BY compartment
             HAVING SUM(CASE WHEN hold_shred_state IN ('ShredPending', 'ShredCommitted', 'Shredded') THEN 1 ELSE 0 END) > 0
                AND SUM(CASE WHEN hold_shred_state = 'Active' THEN 1 ELSE 0 END) = 0`,
          )
          .all() as Array<{ compartment: string }>;
        for (const r of rows) state.compartments.add(r.compartment);
      }
    } finally {
      db.close();
    }
  }

  if (state.compartments.size > 0 && fs.existsSync(daemonPath)) {
    const db = new DatabaseSync(daemonPath, { readOnly: true });
    try {
      if (hasTable(db, "spaces")) {
        for (const r of db.prepare(`SELECT id, compartment_id FROM spaces`).all() as Array<{ id: string; compartment_id: string }>) {
          if (state.compartments.has(r.compartment_id)) state.spaceIds.add(r.id);
        }
      }
      if (hasTable(db, "bots")) {
        for (const r of db.prepare(`SELECT id, compartment_id FROM bots`).all() as Array<{ id: string; compartment_id: string }>) {
          if (state.compartments.has(r.compartment_id)) state.botIds.add(r.id);
        }
      }
    } finally {
      db.close();
    }
  }

  return state;
}

export interface DaemonExportEntities {
  spaces: Space[];
  bots: Bot[];
  spaceBots: SpaceBot[];
  mandates: Mandate[];
  deliberations: Deliberation[];
  legacyCommitments: ExportableCommitment[];
  chatTurns: ExportableChatTurn[];
  botChatTurns: ExportableBotChatTurn[];
  workstreams: WorkstreamBinding[];
}

export function readDaemonExportEntities(dataDir: string): DaemonExportEntities {
  const empty: DaemonExportEntities = {
    spaces: [], bots: [], spaceBots: [], mandates: [], deliberations: [],
    legacyCommitments: [], chatTurns: [], botChatTurns: [], workstreams: [],
  };
  const dbPath = path.join(dataDir, "daemon.sqlite");
  if (!fs.existsSync(dbPath)) return empty;

  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const spaces: Space[] = queryRows(db, "spaces", `SELECT * FROM spaces ORDER BY created_at_ms ASC`).map((r) => ({
      id: String(r.id),
      name: String(r.name),
      description: optStr(r.description),
      status: String(r.status) as Space["status"],
      compartmentId: String(r.compartment_id),
      mountedFolders: parseJsonSafe<string[]>(r.mounted_folders_json, []),
      isCodeSpace: Number(r.is_code_space) === 1,
      tags: parseJsonSafe<string[]>(r.tags_json, []),
      lifecycleState: (r.lifecycle_state === "archived" ? "archived" : "active") as Space["lifecycleState"],
      archivedAtMs: nullNum(r.archived_at_ms),
      createdAtMs: Number(r.created_at_ms),
      updatedAtMs: Number(r.updated_at_ms),
    }));

    const bots: Bot[] = queryRows(db, "bots", `SELECT * FROM bots ORDER BY created_at_ms ASC`).map((r) => ({
      id: String(r.id),
      name: String(r.name),
      handle: String(r.handle),
      description: optStr(r.description),
      discipline: optStr(r.discipline),
      personaPrompt: String(r.persona_prompt),
      lifecycleState: (r.lifecycle_state === "archived" ? "archived" : "active") as Bot["lifecycleState"],
      archivedAtMs: nullNum(r.archived_at_ms),
      compartmentId: String(r.compartment_id),
      defaultProvider: optStr(r.default_provider),
      defaultModel: optStr(r.default_model),
      defaultHarness: String(r.default_harness ?? "model") as Bot["defaultHarness"],
      toolWhitelist: parseJsonSafe<string[]>(r.tool_whitelist_json, []),
      capPreset: parseJsonSafe<Bot["capPreset"]>(r.cap_preset_json, DEFAULT_BOT_CAP_PRESET),
      disclosurePolicy: parseJsonSafe<Bot["disclosurePolicy"]>(r.disclosure_policy_json, DEFAULT_BOT_DISCLOSURE_POLICY),
      tags: parseJsonSafe<string[]>(r.tags_json, []),
      createdAtMs: Number(r.created_at_ms),
      updatedAtMs: Number(r.updated_at_ms),
    }));

    const spaceBots: SpaceBot[] = queryRows(db, "space_bots", `SELECT * FROM space_bots ORDER BY mounted_at_ms ASC`).map((r) => ({
      spaceId: String(r.space_id),
      botId: String(r.bot_id),
      roleLabel: optStr(r.role_label),
      status: (r.status === "muted" ? "muted" : "active") as SpaceBot["status"],
      providerOverride: optStr(r.provider_override),
      modelOverride: optStr(r.model_override),
      harnessOverride: optStr(r.harness_override) as SpaceBot["harnessOverride"],
      capCeiling: parseJsonSafe<SpaceBot["capCeiling"]>(r.cap_ceiling_json, DEFAULT_BOT_CAP_PRESET),
      disclosureOverride: r.disclosure_override_json != null ? parseJsonSafe<SpaceBot["disclosureOverride"]>(r.disclosure_override_json, undefined) : undefined,
      autoAttached: Number(r.auto_attached) === 1,
      mountedAtMs: Number(r.mounted_at_ms),
      updatedAtMs: Number(r.updated_at_ms),
    }));

    const mandates: Mandate[] = queryRows(db, "mandates", `SELECT * FROM mandates ORDER BY created_at_ms ASC`).map((r) => ({
      id: String(r.id),
      spaceId: String(r.space_id),
      title: String(r.title),
      statement: String(r.statement),
      constraints: parseJsonSafe<string[]>(r.constraints_json, []),
      status: String(r.status) as Mandate["status"],
      authorityEpoch: Number(r.authority_epoch),
      deliberationId: optStr(r.deliberation_id),
      flippedReason: optStr(r.flipped_reason),
      flippedAtMs: optNum(r.flipped_at_ms),
      createdAtMs: Number(r.created_at_ms),
      updatedAtMs: Number(r.updated_at_ms),
    }));

    const deliberations: Deliberation[] = queryRows(db, "deliberations", `SELECT * FROM deliberations ORDER BY created_at_ms ASC`).map((r) => ({
      id: String(r.id),
      spaceId: String(r.space_id),
      mandateId: optStr(r.mandate_id),
      question: String(r.question),
      chosenOption: String(r.chosen_option),
      rationale: String(r.rationale),
      rejectedOptions: parseJsonSafe(r.rejected_options_json, []),
      assumptions: parseJsonSafe(r.assumptions_json, []),
      flipConditions: parseJsonSafe(r.flip_conditions_json, []),
      evidenceQuotes: parseJsonSafe(r.evidence_quotes_json, []),
      status: String(r.status) as Deliberation["status"],
      authorityEpoch: Number(r.authority_epoch),
      createdAtMs: Number(r.created_at_ms),
      updatedAtMs: Number(r.updated_at_ms),
    }));

    const legacyCommitments: ExportableCommitment[] = queryRows(db, "commitments", `SELECT * FROM commitments ORDER BY created_at_ms ASC`).map((r) => ({
      id: String(r.id),
      spaceId: String(r.space_id),
      direction: String(r.direction) as ExportableCommitment["direction"],
      posture: String(r.posture) as ExportableCommitment["posture"],
      status: String(r.status) as ExportableCommitment["status"],
      title: String(r.title),
      counterparty: optStr(r.counterparty),
      description: optStr(r.description),
      dueAtMs: optNum(r.due_at_ms),
      sourceRef: optStr(r.source_ref),
      createdAtMs: Number(r.created_at_ms),
      updatedAtMs: Number(r.updated_at_ms),
    }));

    const chatTurns: ExportableChatTurn[] = queryRows(db, "chat_turns", `SELECT * FROM chat_turns ORDER BY created_at_ms ASC, id ASC`).map((r) => ({
      id: String(r.id),
      spaceId: String(r.space_id),
      compartmentId: String(r.compartment_id),
      conversationId: String(r.conversation_id),
      turnWeight: String(r.turn_weight),
      userPrompt: String(r.user_prompt),
      assistantReply: String(r.assistant_reply),
      provider: nullStr(r.provider),
      modelId: nullStr(r.model_id),
      speaker: r.speaker_json != null ? parseJsonSafe(r.speaker_json, undefined) : undefined,
      mode: nullStr(r.mode),
      citations: r.citations_json != null ? parseJsonSafe(r.citations_json, undefined) : undefined,
      createdAtMs: Number(r.created_at_ms),
    }));

    const botChatTurns: ExportableBotChatTurn[] = queryRows(db, "bot_chat_turns", `SELECT * FROM bot_chat_turns ORDER BY created_at_ms ASC, id ASC`).map((r) => ({
      id: String(r.id),
      botId: String(r.bot_id),
      compartmentId: String(r.compartment_id),
      conversationId: String(r.conversation_id),
      turnWeight: String(r.turn_weight),
      userPrompt: String(r.user_prompt),
      assistantReply: String(r.assistant_reply),
      provider: nullStr(r.provider),
      modelId: nullStr(r.model_id),
      harness: String(r.harness ?? "model"),
      speaker: r.speaker_json != null ? parseJsonSafe(r.speaker_json, undefined) : undefined,
      mode: nullStr(r.mode),
      citations: r.citations_json != null ? parseJsonSafe(r.citations_json, undefined) : undefined,
      createdAtMs: Number(r.created_at_ms),
    }));

    const workstreams: WorkstreamBinding[] = queryRows(db, "workstream_bindings", `SELECT * FROM workstream_bindings ORDER BY created_at_ms ASC`).map((r) => ({
      id: String(r.id),
      spaceId: String(r.space_id),
      compartmentId: String(r.compartment_id),
      conversationId: String(r.conversation_id),
      botId: nullStr(r.bot_id),
      label: String(r.label),
      executorHint: optStr(r.executor_hint),
      watchGlobs: parseJsonSafe<string[]>(r.watch_globs_json, []),
      contractGlobs: parseJsonSafe<string[]>(r.contract_globs_json, []),
      generation: Number(r.generation ?? 1),
      ackCursor: Number(r.ack_cursor ?? 0),
      lifecycleState: (r.lifecycle_state === "archived" ? "archived" : "active") as WorkstreamBinding["lifecycleState"],
      createdAtMs: Number(r.created_at_ms),
      updatedAtMs: Number(r.updated_at_ms),
    }));

    return { spaces, bots, spaceBots, mandates, deliberations, legacyCommitments, chatTurns, botChatTurns, workstreams };
  } finally {
    db.close();
  }
}

export interface CognitionExportEntities {
  memories: MemoryEntry[];
  syntheses: LivingSynthesis[];
  tensions: TensionCard[];
  ledgerCommitments: ExportableCommitment[];
  marginNotes: MarginNote[];
  marginNoteCompartmentLinks: Map<string, string[]>;
}

export function readCognitionExportEntities(dataDir: string): CognitionExportEntities {
  const empty: CognitionExportEntities = {
    memories: [], syntheses: [], tensions: [], ledgerCommitments: [], marginNotes: [],
    marginNoteCompartmentLinks: new Map(),
  };
  const dbPath = path.join(dataDir, "cognition.sqlite");
  if (!fs.existsSync(dbPath)) return empty;

  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const memories: MemoryEntry[] = queryRows(db, "memory_entries", `SELECT * FROM memory_entries WHERE is_head = 1 ORDER BY recorded_at ASC`).map((r) => ({
      id: String(r.id),
      compartmentId: String(r.compartment_id),
      scope: String(r.scope) as MemoryEntry["scope"],
      spaceId: nullStr(r.space_id),
      conversationId: nullStr(r.conversation_id),
      botId: nullStr(r.bot_id),
      layer: String(r.layer) as MemoryEntry["layer"],
      title: String(r.title),
      content: String(r.content),
      validFromMs: Number(r.valid_from),
      validToMs: nullNum(r.valid_until),
      recordedAtMs: Number(r.recorded_at),
      supersededAtMs: nullNum(r.superseded_at),
      provenance: String(r.provenance) as MemoryEntry["provenance"],
      worldScope: String(r.world_scope) as MemoryEntry["worldScope"],
      evidenceQuote: String(r.evidence_quote),
      sourceRef: optStr(r.source_ref),
      confidence: Number(r.confidence),
      pinned: Number(r.pinned) === 1,
      decayScore: Number(r.decay_score),
      lifecycleState: (r.lifecycle_state === "archived" ? "archived" : "active") as MemoryEntry["lifecycleState"],
      archivedAtMs: nullNum(r.archived_at_ms),
      tags: parseJsonSafe<string[]>(r.tags_json, []),
    }));

    const syntheses: LivingSynthesis[] = queryRows(
      db,
      "living_synthesis",
      `SELECT ls.payload_json FROM living_synthesis ls
       INNER JOIN (SELECT space_id, MAX(revision) AS max_rev FROM living_synthesis GROUP BY space_id) latest
         ON ls.space_id = latest.space_id AND ls.revision = latest.max_rev
       ORDER BY ls.space_id ASC`,
    ).map((r) => JSON.parse(String(r.payload_json)) as LivingSynthesis);

    const tensions: TensionCard[] = queryRows(db, "tension_cards", `SELECT * FROM tension_cards ORDER BY created_at_ms ASC`).map((r) => ({
      id: String(r.id),
      spaceId: String(r.space_id),
      compartmentId: String(r.compartment_id),
      predicate: String(r.predicate) as TensionCard["predicate"],
      deNounedSkeleton: String(r.de_nouned_skeleton),
      anchor: String(r.anchor),
      evidenceQuote: String(r.evidence_quote),
      confidence: Number(r.confidence),
      silenceThreshold: Number(r.silence_threshold),
      createdAtMs: Number(r.created_at_ms),
    }));

    const ledgerCommitments: ExportableCommitment[] = queryRows(db, "commitment_ledger", `SELECT * FROM commitment_ledger ORDER BY created_at_ms ASC`).map((r) => ({
      id: String(r.id),
      spaceId: String(r.space_id),
      compartmentId: String(r.compartment_id),
      direction: String(r.direction) as ExportableCommitment["direction"],
      posture: String(r.posture) as ExportableCommitment["posture"],
      status: String(r.status) as ExportableCommitment["status"],
      title: String(r.title),
      counterparty: optStr(r.counterparty),
      description: optStr(r.description),
      dueAtMs: optNum(r.due_at_ms),
      sourceRef: optStr(r.source_ref),
      revision: optNum(r.revision),
      createdAtMs: Number(r.created_at_ms),
      updatedAtMs: Number(r.updated_at_ms),
    }));

    const marginNotes: MarginNote[] = queryRows(db, "margin_notes", `SELECT * FROM margin_notes ORDER BY created_at_ms ASC`).map((r) => ({
      id: String(r.id),
      spaceId: String(r.space_id),
      compartmentId: String(r.compartment_id),
      noteId: String(r.note_id),
      sectionId: nullStr(r.section_id),
      blockId: nullStr(r.block_id),
      trigger: String(r.trigger_kind) as MarginNote["trigger"],
      collisionFingerprint: String(r.collision_fingerprint),
      title: String(r.title),
      body: String(r.body),
      evidenceQuote: String(r.evidence_quote),
      status: String(r.status) as MarginNote["status"],
      ignoreCount: Number(r.ignore_count ?? 0),
      estimatedCostUsd: Number(r.estimated_cost_usd ?? 0),
      createdAtMs: Number(r.created_at_ms),
      updatedAtMs: Number(r.updated_at_ms),
    }));

    const marginNoteCompartmentLinks = new Map<string, string[]>();
    for (const l of queryRows(db, "margin_note_compartments", `SELECT margin_note_id, compartment_id FROM margin_note_compartments`)) {
      const mId = String(l.margin_note_id);
      const list = marginNoteCompartmentLinks.get(mId) ?? [];
      list.push(String(l.compartment_id));
      marginNoteCompartmentLinks.set(mId, list);
    }

    return { memories, syntheses, tensions, ledgerCommitments, marginNotes, marginNoteCompartmentLinks };
  } finally {
    db.close();
  }
}

export function readClipperExportEntities(dataDir: string): ClippedSourceRecord[] {
  const dbPath = path.join(dataDir, "clipper.sqlite");
  if (!fs.existsSync(dbPath)) return [];
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    if (!hasTable(db, "clipped_sources")) return [];
    return (db.prepare(`SELECT * FROM clipped_sources ORDER BY clipped_at_ms ASC`).all() as Array<Record<string, unknown>>).map((r) => ({
      id: String(r.id),
      spaceId: String(r.space_id),
      compartmentId: r.compartment_id != null ? String(r.compartment_id) : null,
      requestedUrl: String(r.requested_url),
      finalUrl: String(r.final_url),
      canonicalUrl: String(r.canonical_url),
      title: String(r.title),
      excerpt: String(r.excerpt),
      markdown: String(r.markdown),
      textContent: String(r.text_content),
      contentSha256: String(r.content_sha256),
      contentType: String(r.content_type),
      byteLength: Number(r.byte_length),
      clippedAtMs: Number(r.clipped_at_ms),
      deduplicated: false,
      readOnly: true as const,
    }));
  } finally {
    db.close();
  }
}

export function readNotesIfPresent(dataDir: string): ExportableNote[] {
  const candidates = [path.join(dataDir, "notes.sqlite"), path.join(dataDir, "cognition.sqlite")];
  const notes: ExportableNote[] = [];
  const seen = new Set<string>();
  for (const dbPath of candidates) {
    if (!fs.existsSync(dbPath)) continue;
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      if (!hasTable(db, "notes")) continue;
      const rows = db.prepare(`SELECT * FROM notes`).all() as Array<Record<string, unknown>>;
      const hasBlocks = hasTable(db, "note_blocks");
      for (const r of rows) {
        const id = String(r.id);
        if (seen.has(id)) continue;
        seen.add(id);
        let blocks: ExportableNote["blocks"];
        if (hasBlocks) {
          const bRows = db.prepare(`SELECT * FROM note_blocks WHERE note_id = ?`).all(id) as Array<Record<string, unknown>>;
          blocks = bRows.map((b) => ({
            id: String(b.id),
            kind: b.kind != null ? String(b.kind) : undefined,
            author: b.author != null ? String(b.author) : undefined,
            text: String(b.content ?? b.text ?? ""),
          }));
        }
        notes.push({
          id,
          spaceId: String(r.space_id),
          compartmentId: r.compartment_id != null ? String(r.compartment_id) : undefined,
          title: String(r.title ?? id),
          markdown: r.markdown != null ? String(r.markdown) : undefined,
          blocks,
          tags: parseJsonSafe<string[]>(r.tags_json, []),
          revision: r.revision != null ? Number(r.revision) : undefined,
          createdAtMs: r.created_at_ms != null ? Number(r.created_at_ms) : undefined,
          updatedAtMs: r.updated_at_ms != null ? Number(r.updated_at_ms) : undefined,
        });
      }
    } finally {
      db.close();
    }
  }
  return notes;
}

/** Merges live `cognition.sqlite` commitments with legacy `daemon.sqlite` commitments (dedup by `id`, live wins). */
export function mergeCommitments(
  liveCommitments: readonly ExportableCommitment[],
  legacyCommitments: readonly ExportableCommitment[],
): ExportableCommitment[] {
  const byId = new Map<string, ExportableCommitment>();
  for (const c of liveCommitments) byId.set(c.id, c);
  for (const c of legacyCommitments) {
    if (!byId.has(c.id)) byId.set(c.id, c);
  }
  return [...byId.values()];
}
