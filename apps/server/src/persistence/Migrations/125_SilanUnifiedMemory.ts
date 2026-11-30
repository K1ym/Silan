import {
  SILAN_MEMORY_EVIDENCE_QUOTE_MAX_LENGTH,
  deriveSilanMemorySensitivity,
  summarizeSilanMemoryBody,
  type SilanMemoryEntryKind,
  type SilanMemoryEntryOrigin,
} from "@t3tools/contracts/silan/memory";
import type { SilanInferenceCategory } from "@t3tools/contracts/silan/domain";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { silanFtsTerms } from "../../silan/foundation/SilanFtsTerms.ts";

const utf8 = new TextEncoder();
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

interface LegacyMemoryRow {
  readonly environment_id: string;
  readonly owner_scope: string;
  readonly memory_id: string;
  readonly lineage_id: string;
  readonly conversation_id: string | null;
  readonly author_principal_id: string;
  readonly revision: number;
  readonly text: string;
  readonly kind: "practical" | "commemorative" | "witness";
  readonly origin: "userStated" | "silanInferred";
  readonly status: "active" | "candidate" | "paused" | "superseded";
  readonly experience_id: string | null;
  readonly experience_revision: number | null;
  readonly reference_kind: "space" | "matter" | "object" | null;
  readonly reference_id: string | null;
  readonly reference_revision: number | null;
  readonly superseded_by: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface LegacyUnderstandingRow {
  readonly position: number;
  readonly environment_id: string;
  readonly owner_scope: string;
  readonly understanding_id: string;
  readonly conversation_id: string;
  readonly author_principal_id: string;
  readonly revision: number;
  readonly text: string;
  readonly scope: "conversation" | "owner";
  readonly origin: "userStated" | "silanInferred" | "thirdPartyClaim";
  readonly status: "active" | "candidate" | "superseded" | "retracted" | "paused";
  readonly confirmed: number;
  readonly experience_id: string;
  readonly experience_revision: number;
  readonly superseded_by: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly space_id: string | null;
  readonly matter_id: string | null;
  readonly rule_key: string | null;
  readonly rule_value: string | null;
  readonly inference_category: SilanInferenceCategory | null;
  readonly expires_at: string | null;
  readonly supporting_experience_id: string | null;
  readonly supporting_experience_revision: number | null;
  readonly evidence_quote: string | null;
  readonly context_use: "onRequest" | "privateDefault";
}

interface NoteTargetRow {
  readonly environment_id: string;
  readonly owner_scope: string;
  readonly object_id: string;
  readonly note_role: "botSkill" | "spaceRules";
  readonly bot_id: string | null;
  readonly space_id: string | null;
  readonly note_revision: number;
  readonly page_json: string;
  readonly updated_at: string;
}

interface NoteBlockRow {
  readonly block_id: string;
  readonly parent_id: string | null;
  readonly block_json: string;
}

interface ParsedNoteBlock {
  readonly blockId: string;
  readonly parentId: string | null;
  readonly kind: string;
  readonly order: number;
  readonly text: string;
}

const ownerKey = (environmentId: string, ownerScope: string, id: string) =>
  `${environmentId}\0${ownerScope}\0${id}`;

const experienceKey = (
  environmentId: string,
  ownerScope: string,
  experienceId: string,
  revision: number,
) => `${environmentId}\0${ownerScope}\0${experienceId}\0${revision}`;

function truncateQuote(value: string, maxLength: number): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length <= maxLength) return trimmed;
  return summarizeSilanMemoryBody(trimmed, maxLength);
}

function extractInlineText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  let out = "";
  for (const run of content) {
    if (run && typeof run === "object" && "text" in run && typeof run.text === "string") {
      out += run.text;
    }
  }
  return out.trim();
}

function parsePageTitle(pageJson: string): string {
  try {
    const parsed = JSON.parse(pageJson) as { title?: unknown; title_content?: unknown };
    if (typeof parsed.title === "string" && parsed.title.trim().length > 0) {
      return summarizeSilanMemoryBody(parsed.title);
    }
    const fromRuns = extractInlineText(parsed.title_content);
    if (fromRuns.length > 0) return summarizeSilanMemoryBody(fromRuns);
  } catch {
    // Malformed legacy page JSON falls back to a neutral root heading.
  }
  return "Untitled";
}

function parseNoteBlocks(rows: ReadonlyArray<NoteBlockRow>): ParsedNoteBlock[] {
  const blocks: ParsedNoteBlock[] = [];
  for (const row of rows) {
    try {
      const parsed = JSON.parse(row.block_json) as {
        kind?: unknown;
        order?: unknown;
        content?: unknown;
        text?: unknown;
      };
      const kind = typeof parsed.kind === "string" ? parsed.kind : "text";
      const order =
        typeof parsed.order === "number" && Number.isFinite(parsed.order) ? parsed.order : 0;
      const fromRuns = extractInlineText(parsed.content);
      const text =
        fromRuns.length > 0 ? fromRuns : typeof parsed.text === "string" ? parsed.text.trim() : "";
      blocks.push({
        blockId: row.block_id,
        parentId: row.parent_id,
        kind,
        order,
        text,
      });
    } catch {
      // Skip unreadable block rows during migration backfill.
    }
  }
  const byParent = new Map<string | null, ParsedNoteBlock[]>();
  const knownIds = new Set(blocks.map((block) => block.blockId));
  for (const block of blocks) {
    const parentKey =
      block.parentId !== null && knownIds.has(block.parentId) ? block.parentId : null;
    const siblings = byParent.get(parentKey) ?? [];
    siblings.push(block);
    byParent.set(parentKey, siblings);
  }
  for (const siblings of byParent.values()) {
    siblings.sort((a, b) => a.order - b.order || a.blockId.localeCompare(b.blockId));
  }
  const ordered: ParsedNoteBlock[] = [];
  const visited = new Set<string>();
  const walk = (parentId: string | null) => {
    for (const block of byParent.get(parentId) ?? []) {
      if (visited.has(block.blockId)) continue;
      visited.add(block.blockId);
      ordered.push(block);
      walk(block.blockId);
    }
  };
  walk(null);
  for (const block of blocks) {
    if (!visited.has(block.blockId)) ordered.push(block);
  }
  return ordered;
}

function buildNoteSections(pageTitle: string, blocks: ReadonlyArray<ParsedNoteBlock>) {
  interface DraftSection {
    readonly sectionId: string;
    readonly heading: string;
    readonly blockIds: string[];
    readonly lines: string[];
  }
  const sections: DraftSection[] = [];
  let current: DraftSection | null = null;
  for (const block of blocks) {
    const isHeading = block.kind === "heading1" || block.kind === "heading2";
    if (isHeading) {
      current = {
        sectionId: block.blockId,
        heading: summarizeSilanMemoryBody(block.text || pageTitle),
        blockIds: [block.blockId],
        lines: block.text.length > 0 ? [block.text] : [],
      };
      sections.push(current);
      continue;
    }
    if (current === null) {
      current = {
        sectionId: "root",
        heading: summarizeSilanMemoryBody(pageTitle),
        blockIds: [],
        lines: [],
      };
      sections.push(current);
    }
    current.blockIds.push(block.blockId);
    if (block.text.length > 0) current.lines.push(block.text);
  }
  if (sections.length === 0) {
    return [
      {
        sectionId: "root",
        heading: summarizeSilanMemoryBody(pageTitle),
        preview: "",
        blockIds: [] as string[],
        byteLength: 0,
      },
    ];
  }
  return sections.map((section) => {
    const bodyLines = section.sectionId === "root" ? section.lines : section.lines.slice(1);
    const previewSource = bodyLines[0] ?? section.lines[0] ?? "";
    const preview = previewSource.length > 0 ? summarizeSilanMemoryBody(previewSource, 120) : "";
    const byteLength = utf8.encode(section.lines.join("\n")).byteLength;
    return {
      sectionId: section.sectionId,
      heading: section.heading,
      preview,
      blockIds: section.blockIds,
      byteLength,
    };
  });
}

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE silan_memory_entries (
      position INTEGER PRIMARY KEY AUTOINCREMENT,
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      memory_id TEXT NOT NULL,
      lineage_id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision > 0),
      scope_kind TEXT NOT NULL CHECK (scope_kind IN ('global', 'space', 'conversation', 'bot', 'botInSpace')),
      space_id TEXT,
      conversation_id TEXT,
      bot_id TEXT,
      kind TEXT NOT NULL CHECK (kind IN ('fact', 'preference', 'workingRule', 'commemorative', 'witness', 'skill')),
      origin TEXT NOT NULL CHECK (origin IN ('userStated', 'silanInferred', 'thirdPartyClaim', 'botObserved', 'consolidated')),
      author_kind TEXT NOT NULL CHECK (author_kind IN ('user', 'silan', 'bot', 'system')),
      author_id TEXT,
      author_thread_id TEXT,
      status TEXT NOT NULL CHECK (status IN ('candidate', 'active', 'paused', 'superseded', 'retracted')),
      sensitivity TEXT NOT NULL DEFAULT 'standard' CHECK (sensitivity IN ('standard', 'sensitive', 'commemorative')),
      confirmed INTEGER NOT NULL DEFAULT 0 CHECK (confirmed IN (0, 1)),
      pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
      summary TEXT NOT NULL,
      body TEXT NOT NULL,
      tags_json TEXT,
      rule_key TEXT,
      rule_value TEXT,
      context_use TEXT CHECK (context_use IS NULL OR context_use IN ('onRequest', 'privateDefault')),
      inference_category TEXT,
      source_kind TEXT CHECK (source_kind IS NULL OR source_kind IN ('userMessage', 'workResult', 'workVerification', 'note')),
      source_id TEXT,
      source_revision INTEGER,
      supporting_source_json TEXT,
      evidence_quote TEXT,
      reference_kind TEXT CHECK (reference_kind IS NULL OR reference_kind IN ('space', 'matter', 'object', 'note')),
      reference_id TEXT,
      reference_revision INTEGER,
      valid_from TEXT NOT NULL,
      valid_until TEXT,
      expires_at TEXT,
      superseded_by TEXT,
      conflict_with_id TEXT,
      consolidation_batch_id TEXT,
      hit_count INTEGER NOT NULL DEFAULT 0 CHECK (hit_count >= 0),
      last_used_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (environment_id, owner_scope, memory_id),
      CHECK (
        (scope_kind = 'global' AND space_id IS NULL AND bot_id IS NULL)
        OR (scope_kind = 'space' AND space_id IS NOT NULL AND bot_id IS NULL)
        OR (scope_kind = 'conversation' AND conversation_id IS NOT NULL AND bot_id IS NULL)
        OR (scope_kind = 'bot' AND bot_id IS NOT NULL AND space_id IS NULL)
        OR (scope_kind = 'botInSpace' AND bot_id IS NOT NULL AND space_id IS NOT NULL)
      ),
      CHECK (
        (author_kind = 'user' AND author_id IS NOT NULL)
        OR (author_kind = 'silan' AND author_id IS NULL)
        OR (author_kind = 'bot' AND author_id IS NOT NULL)
        OR (author_kind = 'system' AND author_id IS NULL)
      ),
      CHECK (kind <> 'workingRule' OR (rule_key IS NOT NULL AND rule_value IS NOT NULL)),
      CHECK (
        (source_kind IS NULL AND source_id IS NULL AND source_revision IS NULL)
        OR (source_kind IS NOT NULL AND source_id IS NOT NULL AND source_revision IS NOT NULL)
      ),
      CHECK (
        (reference_kind IS NULL AND reference_id IS NULL AND reference_revision IS NULL)
        OR (reference_kind IS NOT NULL AND reference_id IS NOT NULL AND reference_revision IS NOT NULL)
      ),
      FOREIGN KEY (environment_id, owner_scope)
        REFERENCES silan_scope_states (environment_id, owner_scope),
      FOREIGN KEY (environment_id, owner_scope, superseded_by)
        REFERENCES silan_memory_entries (environment_id, owner_scope, memory_id)
    )
  `;

  yield* sql`
    CREATE INDEX silan_memory_entries_scope_idx
      ON silan_memory_entries (environment_id, owner_scope, position DESC)
  `;
  yield* sql`
    CREATE INDEX silan_memory_entries_lineage_idx
      ON silan_memory_entries (environment_id, owner_scope, lineage_id, revision DESC)
  `;
  yield* sql`
    CREATE INDEX silan_memory_entries_active_scope_idx
      ON silan_memory_entries (environment_id, owner_scope, scope_kind, space_id, bot_id, status, updated_at DESC, position DESC)
  `;
  yield* sql`
    CREATE INDEX silan_memory_entries_conversation_idx
      ON silan_memory_entries (environment_id, owner_scope, conversation_id, status, position DESC)
      WHERE conversation_id IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX silan_memory_entries_rules_idx
      ON silan_memory_entries (environment_id, owner_scope, rule_key, scope_kind, status, position DESC)
      WHERE rule_key IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX silan_memory_entries_expirations_idx
      ON silan_memory_entries (environment_id, owner_scope, expires_at)
      WHERE status = 'active' AND expires_at IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX silan_memory_entries_pinned_idx
      ON silan_memory_entries (environment_id, owner_scope, scope_kind, space_id, position DESC)
      WHERE status = 'active' AND pinned = 1
  `;

  yield* sql`
    CREATE VIRTUAL TABLE silan_memory_entry_fts USING fts5(
      tokens,
      summary_tokens,
      environment_id UNINDEXED,
      owner_scope UNINDEXED,
      memory_id UNINDEXED,
      scope_kind UNINDEXED,
      space_id UNINDEXED,
      conversation_id UNINDEXED,
      bot_id UNINDEXED,
      kind UNINDEXED,
      origin UNINDEXED,
      sensitivity UNINDEXED,
      updated_at UNINDEXED,
      tokenize = 'unicode61 tokenchars ''_-./:#@'''
    )
  `;
  yield* sql`
    INSERT INTO silan_memory_entry_fts(silan_memory_entry_fts, rank) VALUES ('secure-delete', 1)
  `;

  yield* sql`
    CREATE TABLE silan_memory_suppressions (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      scope_kind TEXT NOT NULL CHECK (scope_kind IN ('global', 'space', 'conversation')),
      scope_id TEXT NOT NULL,
      rule_key TEXT NOT NULL,
      mode TEXT NOT NULL CHECK (mode IN ('ignoreEarlier', 'block')),
      evidence_cutoff_sequence INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, scope_kind, scope_id, rule_key),
      FOREIGN KEY (environment_id, owner_scope)
        REFERENCES silan_scope_states (environment_id, owner_scope)
    ) WITHOUT ROWID
  `;

  yield* sql`
    CREATE TABLE silan_fork_memories (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      memory_id TEXT NOT NULL,
      source_ordinal INTEGER NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, conversation_id, memory_id)
    ) WITHOUT ROWID
  `;

  yield* sql`
    CREATE TABLE silan_memory_note_index (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      object_id TEXT NOT NULL,
      note_role TEXT NOT NULL CHECK (note_role IN ('botSkill', 'spaceRules')),
      bot_id TEXT,
      space_id TEXT,
      note_revision INTEGER NOT NULL CHECK (note_revision > 0),
      section_id TEXT NOT NULL,
      heading TEXT NOT NULL,
      preview TEXT NOT NULL,
      block_ids_json TEXT NOT NULL,
      byte_length INTEGER NOT NULL CHECK (byte_length >= 0),
      updated_at TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, object_id, note_role, section_id),
      CHECK (
        (note_role = 'botSkill' AND bot_id IS NOT NULL)
        OR (note_role = 'spaceRules' AND space_id IS NOT NULL)
      ),
      FOREIGN KEY (environment_id, owner_scope)
        REFERENCES silan_scope_states (environment_id, owner_scope)
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE INDEX silan_memory_note_index_owner_idx
      ON silan_memory_note_index (environment_id, owner_scope, note_role, space_id, bot_id)
  `;

  yield* sql`
    CREATE TABLE silan_memory_embeddings (
      environment_id TEXT NOT NULL,
      owner_scope TEXT NOT NULL,
      memory_id TEXT NOT NULL,
      model_id TEXT NOT NULL,
      dimensions INTEGER NOT NULL CHECK (dimensions > 0),
      embedding BLOB NOT NULL,
      content_hash TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (environment_id, owner_scope, memory_id, model_id),
      FOREIGN KEY (environment_id, owner_scope, memory_id)
        REFERENCES silan_memory_entries (environment_id, owner_scope, memory_id) ON DELETE CASCADE
    ) WITHOUT ROWID
  `;

  const spaceRows = yield* sql<{
    readonly environment_id: string;
    readonly owner_scope: string;
    readonly space_id: string;
  }>`SELECT environment_id, owner_scope, space_id FROM silan_spaces`;
  const existingSpaces = new Set(
    spaceRows.map((row) => ownerKey(row.environment_id, row.owner_scope, row.space_id)),
  );

  const conversationSpaceRows = yield* sql<{
    readonly environment_id: string;
    readonly owner_scope: string;
    readonly conversation_id: string;
    readonly space_id: string;
  }>`
    SELECT environment_id, owner_scope, conversation_id, space_id
    FROM silan_conversations
    WHERE space_id IS NOT NULL
  `;
  const conversationSpaces = new Map(
    conversationSpaceRows.map((row) => [
      ownerKey(row.environment_id, row.owner_scope, row.conversation_id),
      row.space_id,
    ]),
  );

  const legacyMemories = yield* sql<LegacyMemoryRow>`
    SELECT
      environment_id, owner_scope, memory_id, lineage_id, conversation_id, author_principal_id,
      revision, text, kind, origin, status, experience_id, experience_revision,
      reference_kind, reference_id, reference_revision, superseded_by, created_at, updated_at
    FROM silan_memories
    ORDER BY position ASC
  `;

  const legacyUnderstandings = yield* sql<LegacyUnderstandingRow>`
    SELECT
      position, environment_id, owner_scope, understanding_id, conversation_id, author_principal_id,
      revision, text, scope, origin, status, confirmed, experience_id, experience_revision,
      superseded_by, created_at, updated_at, space_id, matter_id, rule_key, rule_value,
      inference_category, expires_at, supporting_experience_id, supporting_experience_revision,
      evidence_quote, context_use
    FROM silan_understandings
    ORDER BY position ASC
  `;

  const experienceContents = new Map<string, string>();
  if (legacyMemories.length > 0 || legacyUnderstandings.length > 0) {
    const expRows = yield* sql<{
      readonly environment_id: string;
      readonly owner_scope: string;
      readonly experience_id: string;
      readonly revision: number;
      readonly content: string;
    }>`
      SELECT environment_id, owner_scope, experience_id, revision, content
      FROM silan_experiences
    `;
    for (const row of expRows) {
      experienceContents.set(
        experienceKey(row.environment_id, row.owner_scope, row.experience_id, row.revision),
        row.content,
      );
    }
  }

  const indexFtsEntry = (
    position: number,
    entry: {
      readonly environmentId: string;
      readonly ownerScope: string;
      readonly memoryId: string;
      readonly scopeKind: string;
      readonly spaceId: string | null;
      readonly conversationId: string | null;
      readonly botId: string | null;
      readonly kind: SilanMemoryEntryKind;
      readonly origin: SilanMemoryEntryOrigin;
      readonly sensitivity: string;
      readonly summary: string;
      readonly body: string;
      readonly updatedAt: string;
    },
  ) =>
    sql`
      INSERT INTO silan_memory_entry_fts (
        rowid, tokens, summary_tokens, environment_id, owner_scope, memory_id,
        scope_kind, space_id, conversation_id, bot_id, kind, origin, sensitivity, updated_at
      ) VALUES (
        ${position},
        ${silanFtsTerms(entry.body).join(" ")},
        ${silanFtsTerms(entry.summary).join(" ")},
        ${entry.environmentId},
        ${entry.ownerScope},
        ${entry.memoryId},
        ${entry.scopeKind},
        ${entry.spaceId},
        ${entry.conversationId},
        ${entry.botId},
        ${entry.kind},
        ${entry.origin},
        ${entry.sensitivity},
        ${entry.updatedAt}
      )
    `;

  const supersededUpdates: Array<{
    readonly environmentId: string;
    readonly ownerScope: string;
    readonly memoryId: string;
    readonly supersededBy: string;
  }> = [];

  for (const row of legacyMemories) {
    const kind: SilanMemoryEntryKind = row.kind === "practical" ? "fact" : row.kind;
    const sensitivity = deriveSilanMemorySensitivity({ kind, origin: row.origin });
    const authorKind = row.author_principal_id === "silan" ? "silan" : "user";
    const authorId = authorKind === "user" ? row.author_principal_id : null;
    const confirmed =
      row.origin === "userStated" || row.status === "active" || row.status === "paused" ? 1 : 0;

    const promotesToSpace =
      (row.reference_kind === "space" || row.reference_kind === "matter") &&
      row.reference_id !== null &&
      existingSpaces.has(ownerKey(row.environment_id, row.owner_scope, row.reference_id));

    const scopeKind = promotesToSpace ? "space" : "global";
    const spaceId = promotesToSpace ? row.reference_id : null;
    const referenceKind = promotesToSpace
      ? null
      : row.reference_kind !== null && row.reference_id !== null
        ? row.reference_kind
        : null;
    const referenceId = referenceKind !== null ? row.reference_id : null;
    const referenceRevision = referenceKind !== null ? (row.reference_revision ?? 1) : null;

    const summary = summarizeSilanMemoryBody(row.text);
    const hasSource = row.experience_id !== null && row.experience_revision !== null;
    const rawExperience = hasSource
      ? experienceContents.get(
          experienceKey(
            row.environment_id,
            row.owner_scope,
            row.experience_id!,
            row.experience_revision!,
          ),
        )
      : undefined;
    const evidenceQuote = rawExperience !== undefined ? truncateQuote(rawExperience, 240) : null;
    const validUntil = row.status === "superseded" ? row.updated_at : null;

    const [inserted] = yield* sql<{ readonly position: number }>`
      INSERT INTO silan_memory_entries (
        environment_id, owner_scope, memory_id, lineage_id, revision,
        scope_kind, space_id, conversation_id, bot_id,
        kind, origin, author_kind, author_id, author_thread_id,
        status, sensitivity, confirmed, pinned,
        summary, body, tags_json, rule_key, rule_value, context_use, inference_category,
        source_kind, source_id, source_revision, supporting_source_json, evidence_quote,
        reference_kind, reference_id, reference_revision,
        valid_from, valid_until, expires_at, superseded_by,
        conflict_with_id, consolidation_batch_id, hit_count, last_used_at,
        created_at, updated_at
      ) VALUES (
        ${row.environment_id}, ${row.owner_scope}, ${row.memory_id}, ${row.lineage_id}, ${row.revision},
        ${scopeKind}, ${spaceId}, ${row.conversation_id}, ${null},
        ${kind}, ${row.origin}, ${authorKind}, ${authorId}, ${null},
        ${row.status}, ${sensitivity}, ${confirmed}, ${0},
        ${summary}, ${row.text}, ${null}, ${null}, ${null}, ${null}, ${null},
        ${hasSource ? "userMessage" : null}, ${hasSource ? row.experience_id : null},
        ${hasSource ? row.experience_revision : null}, ${null}, ${evidenceQuote},
        ${referenceKind}, ${referenceId}, ${referenceRevision},
        ${row.created_at}, ${validUntil}, ${null}, ${null},
        ${null}, ${null}, ${0}, ${null},
        ${row.created_at}, ${row.updated_at}
      ) RETURNING position
    `;

    if (row.superseded_by !== null) {
      supersededUpdates.push({
        environmentId: row.environment_id,
        ownerScope: row.owner_scope,
        memoryId: row.memory_id,
        supersededBy: row.superseded_by,
      });
    }

    if (inserted && row.status === "active") {
      yield* indexFtsEntry(inserted.position, {
        environmentId: row.environment_id,
        ownerScope: row.owner_scope,
        memoryId: row.memory_id,
        scopeKind,
        spaceId,
        conversationId: row.conversation_id,
        botId: null,
        kind,
        origin: row.origin,
        sensitivity,
        summary,
        body: row.text,
        updatedAt: row.updated_at,
      });
    }
  }

  // Merge silan_understandings lineage along superseded_by chains within each owner scope.
  const predecessorByTarget = new Map<string, string>();
  for (const row of legacyUnderstandings) {
    if (row.superseded_by !== null) {
      const targetKey = ownerKey(row.environment_id, row.owner_scope, row.superseded_by);
      if (!predecessorByTarget.has(targetKey)) {
        predecessorByTarget.set(targetKey, row.understanding_id);
      }
    }
  }
  const resolveUnderstandingRoot = (
    environmentId: string,
    ownerScope: string,
    understandingId: string,
  ): string => {
    let current = understandingId;
    const visited = new Set<string>([current]);
    while (true) {
      const prev = predecessorByTarget.get(ownerKey(environmentId, ownerScope, current));
      if (prev === undefined || visited.has(prev)) return current;
      visited.add(prev);
      current = prev;
    }
  };

  for (const row of legacyUnderstandings) {
    const memoryId = `u:${row.understanding_id}`;
    const lineageId = `u:${resolveUnderstandingRoot(row.environment_id, row.owner_scope, row.understanding_id)}`;
    const isWorkingRule = row.rule_key !== null && row.rule_value !== null;
    const kind: SilanMemoryEntryKind = isWorkingRule ? "workingRule" : "preference";
    const sensitivity = deriveSilanMemorySensitivity({
      kind,
      origin: row.origin,
      inferenceCategory: row.inference_category,
    });
    const authorKind = row.author_principal_id === "silan" ? "silan" : "user";
    const authorId = authorKind === "user" ? row.author_principal_id : null;

    const linkedSpaceId = row.space_id ?? row.matter_id;
    const linkedSpaceExists =
      linkedSpaceId !== null &&
      existingSpaces.has(ownerKey(row.environment_id, row.owner_scope, linkedSpaceId));

    let scopeKind: "global" | "space" | "conversation";
    let spaceId: string | null = null;
    let referenceKind: "space" | "matter" | null = null;
    let referenceId: string | null = null;
    let referenceRevision: number | null = null;

    if (row.scope === "conversation") {
      scopeKind = "conversation";
      const convSpace =
        conversationSpaces.get(
          ownerKey(row.environment_id, row.owner_scope, row.conversation_id),
        ) ?? null;
      spaceId = linkedSpaceExists ? linkedSpaceId : convSpace;
      if (!linkedSpaceExists && row.matter_id !== null) {
        referenceKind = "matter";
        referenceId = row.matter_id;
        referenceRevision = 1;
      } else if (!linkedSpaceExists && row.space_id !== null) {
        referenceKind = "space";
        referenceId = row.space_id;
        referenceRevision = 1;
      }
    } else if (linkedSpaceExists && linkedSpaceId !== null) {
      scopeKind = "space";
      spaceId = linkedSpaceId;
    } else {
      scopeKind = "global";
      if (row.space_id !== null) {
        referenceKind = "space";
        referenceId = row.space_id;
        referenceRevision = 1;
      } else if (row.matter_id !== null) {
        referenceKind = "matter";
        referenceId = row.matter_id;
        referenceRevision = 1;
      }
    }

    const summary = summarizeSilanMemoryBody(row.text);
    const supportingSourceJson =
      row.supporting_experience_id !== null && row.supporting_experience_revision !== null
        ? encodeJson([
            {
              kind: "userMessage",
              id: row.supporting_experience_id,
              revision: row.supporting_experience_revision,
            },
          ])
        : null;
    const rawExperience = experienceContents.get(
      experienceKey(
        row.environment_id,
        row.owner_scope,
        row.experience_id,
        row.experience_revision,
      ),
    );
    const evidenceQuote =
      row.evidence_quote !== null && row.evidence_quote.trim().length > 0
        ? truncateQuote(row.evidence_quote, SILAN_MEMORY_EVIDENCE_QUOTE_MAX_LENGTH)
        : rawExperience !== undefined
          ? truncateQuote(rawExperience, 240)
          : null;
    const validUntil =
      row.status === "superseded" || row.status === "retracted" ? row.updated_at : null;

    const [inserted] = yield* sql<{ readonly position: number }>`
      INSERT INTO silan_memory_entries (
        environment_id, owner_scope, memory_id, lineage_id, revision,
        scope_kind, space_id, conversation_id, bot_id,
        kind, origin, author_kind, author_id, author_thread_id,
        status, sensitivity, confirmed, pinned,
        summary, body, tags_json, rule_key, rule_value, context_use, inference_category,
        source_kind, source_id, source_revision, supporting_source_json, evidence_quote,
        reference_kind, reference_id, reference_revision,
        valid_from, valid_until, expires_at, superseded_by,
        conflict_with_id, consolidation_batch_id, hit_count, last_used_at,
        created_at, updated_at
      ) VALUES (
        ${row.environment_id}, ${row.owner_scope}, ${memoryId}, ${lineageId}, ${row.revision},
        ${scopeKind}, ${spaceId}, ${row.conversation_id}, ${null},
        ${kind}, ${row.origin}, ${authorKind}, ${authorId}, ${null},
        ${row.status}, ${sensitivity}, ${row.confirmed}, ${0},
        ${summary}, ${row.text}, ${null},
        ${isWorkingRule ? row.rule_key : null}, ${isWorkingRule ? row.rule_value : null},
        ${row.context_use}, ${row.inference_category},
        ${"userMessage"}, ${row.experience_id}, ${row.experience_revision},
        ${supportingSourceJson}, ${evidenceQuote},
        ${referenceKind}, ${referenceId}, ${referenceRevision},
        ${row.created_at}, ${validUntil}, ${row.expires_at}, ${null},
        ${null}, ${null}, ${0}, ${null},
        ${row.created_at}, ${row.updated_at}
      ) RETURNING position
    `;

    if (row.superseded_by !== null) {
      supersededUpdates.push({
        environmentId: row.environment_id,
        ownerScope: row.owner_scope,
        memoryId,
        supersededBy: `u:${row.superseded_by}`,
      });
    }

    if (inserted && row.status === "active" && kind !== "workingRule") {
      yield* indexFtsEntry(inserted.position, {
        environmentId: row.environment_id,
        ownerScope: row.owner_scope,
        memoryId,
        scopeKind,
        spaceId,
        conversationId: row.conversation_id,
        botId: null,
        kind,
        origin: row.origin,
        sensitivity,
        summary,
        body: row.text,
        updatedAt: row.updated_at,
      });
    }
  }

  for (const update of supersededUpdates) {
    yield* sql`
      UPDATE silan_memory_entries
      SET superseded_by = ${update.supersededBy}
      WHERE environment_id = ${update.environmentId}
        AND owner_scope = ${update.ownerScope}
        AND memory_id = ${update.memoryId}
    `;
  }

  yield* sql`
    INSERT OR IGNORE INTO silan_memory_suppressions (
      environment_id, owner_scope, scope_kind, scope_id, rule_key,
      mode, evidence_cutoff_sequence, created_at, updated_at
    )
    SELECT
      s.environment_id,
      s.owner_scope,
      CASE WHEN s.scope_kind = 'owner' THEN 'global' ELSE 'conversation' END,
      s.scope_id,
      s.rule_key,
      s.mode,
      s.evidence_cutoff_sequence,
      st.updated_at,
      st.updated_at
    FROM silan_understanding_suppressions s
    JOIN silan_scope_states st
      ON st.environment_id = s.environment_id AND st.owner_scope = s.owner_scope
  `;

  yield* sql`
    INSERT OR IGNORE INTO silan_fork_memories (
      environment_id, owner_scope, conversation_id, memory_id, source_ordinal
    )
    SELECT
      environment_id, owner_scope, conversation_id, 'u:' || understanding_id, source_ordinal
    FROM silan_fork_understandings
  `;

  const botSkillNotes = yield* sql<NoteTargetRow>`
    SELECT
      b.environment_id,
      b.owner_scope,
      o.object_id,
      'botSkill' AS note_role,
      b.bot_id,
      b.space_id,
      o.revision AS note_revision,
      p.page_json,
      o.updated_at
    FROM silan_bots b
    JOIN silan_work_objects o
      ON o.environment_id = b.environment_id
      AND o.owner_scope = b.owner_scope
      AND o.object_id = json_extract(b.bot_json, '$.skillNoteId')
      AND o.lifecycle = 'active'
    JOIN silan_note_pages p
      ON p.environment_id = o.environment_id
      AND p.owner_scope = o.owner_scope
      AND p.object_id = o.object_id
    WHERE b.lifecycle <> 'archived'
      AND json_valid(b.bot_json)
      AND json_extract(b.bot_json, '$.skillNoteId') IS NOT NULL
  `;

  const spaceRulesNotes = yield* sql<NoteTargetRow>`
    SELECT
      g.environment_id,
      g.owner_scope,
      o.object_id,
      'spaceRules' AS note_role,
      NULL AS bot_id,
      g.space_id,
      o.revision AS note_revision,
      p.page_json,
      o.updated_at
    FROM silan_space_governance g
    JOIN silan_work_objects o
      ON o.environment_id = g.environment_id
      AND o.owner_scope = g.owner_scope
      AND o.object_id = g.rules_note_id
      AND o.lifecycle = 'active'
    JOIN silan_note_pages p
      ON p.environment_id = o.environment_id
      AND p.owner_scope = o.owner_scope
      AND p.object_id = o.object_id
    WHERE g.rules_note_id IS NOT NULL
  `;

  for (const note of [...botSkillNotes, ...spaceRulesNotes]) {
    const blockRows = yield* sql<NoteBlockRow>`
      SELECT block_id, parent_id, block_json
      FROM silan_note_blocks
      WHERE environment_id = ${note.environment_id}
        AND owner_scope = ${note.owner_scope}
        AND object_id = ${note.object_id}
        AND block_json IS NOT NULL
    `;
    const sections = buildNoteSections(parsePageTitle(note.page_json), parseNoteBlocks(blockRows));
    for (const section of sections) {
      yield* sql`
        INSERT OR REPLACE INTO silan_memory_note_index (
          environment_id, owner_scope, object_id, note_role, bot_id, space_id,
          note_revision, section_id, heading, preview, block_ids_json, byte_length, updated_at
        ) VALUES (
          ${note.environment_id},
          ${note.owner_scope},
          ${note.object_id},
          ${note.note_role},
          ${note.bot_id},
          ${note.space_id},
          ${note.note_revision},
          ${section.sectionId},
          ${section.heading},
          ${section.preview},
          ${encodeJson(section.blockIds)},
          ${section.byteLength},
          ${note.updated_at}
        )
      `;
    }
  }
});
