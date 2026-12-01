import type { SilanBotId, SilanSpaceId, SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import { summarizeSilanMemoryBody, type SilanMemoryNoteRole } from "@t3tools/contracts/silan/memory";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import type { SilanMemoryOwner } from "./types.ts";

const utf8 = new TextEncoder();
const encodeBlockIds = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

export interface SilanNoteSectionDetail {
  readonly objectId: SilanWorkObjectId;
  readonly noteRole: SilanMemoryNoteRole;
  readonly botId: SilanBotId | null;
  readonly spaceId: SilanSpaceId | null;
  readonly noteRevision: number;
  readonly sectionId: string;
  readonly heading: string;
  readonly preview: string;
  readonly blockIds: ReadonlyArray<string>;
  readonly byteLength: number;
  readonly markdown: string;
}

interface ParsedBlock {
  readonly blockId: string;
  readonly parentId: string | null;
  readonly kind: string;
  readonly order: number;
  readonly text: string;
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
    // Fallback to neutral heading if stored page JSON is malformed.
  }
  return "Untitled";
}

function parseOrderedBlocks(
  rows: ReadonlyArray<{
    readonly blockId: string;
    readonly parentId: string | null;
    readonly blockJson: string;
  }>,
): ParsedBlock[] {
  const blocks: ParsedBlock[] = [];
  for (const row of rows) {
    try {
      const parsed = JSON.parse(row.blockJson) as {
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
        blockId: row.blockId,
        parentId: row.parentId,
        kind,
        order,
        text,
      });
    } catch {
      // Skip malformed blocks.
    }
  }
  const byParent = new Map<string | null, ParsedBlock[]>();
  const knownIds = new Set(blocks.map((block) => block.blockId));
  for (const block of blocks) {
    const key = block.parentId !== null && knownIds.has(block.parentId) ? block.parentId : null;
    const list = byParent.get(key);
    if (list) list.push(block);
    else byParent.set(key, [block]);
  }
  for (const siblings of byParent.values()) {
    siblings.sort((a, b) => a.order - b.order || a.blockId.localeCompare(b.blockId));
  }
  const ordered: ParsedBlock[] = [];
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

function formatBlockLine(block: ParsedBlock): string {
  if (!block.text) return "";
  if (block.kind === "heading1") return `# ${block.text}`;
  if (block.kind === "heading2") return `## ${block.text}`;
  if (block.kind === "heading3") return `### ${block.text}`;
  if (block.kind === "bullet") return `- ${block.text}`;
  return block.text;
}

export const loadLiveNoteSections = Effect.fn("SilanMemoryStore.loadLiveNoteSections")(function* (
  sql: SqlClient.SqlClient,
  owner: SilanMemoryOwner,
  input: {
    readonly objectId: SilanWorkObjectId;
    readonly noteRole: SilanMemoryNoteRole;
    readonly botId?: SilanBotId | null | undefined;
    readonly spaceId?: SilanSpaceId | null | undefined;
    readonly syncIndex?: boolean | undefined;
  },
): Effect.fn.Return<ReadonlyArray<SilanNoteSectionDetail>> {
  const [page] = yield* sql<{
    readonly revision: number;
    readonly pageJson: string;
    readonly updatedAt: string;
  }>`
    SELECT o.revision, p.page_json AS pageJson, o.updated_at AS updatedAt
    FROM silan_work_objects o
    JOIN silan_note_pages p
      ON p.environment_id = o.environment_id
     AND p.owner_scope = o.owner_scope
     AND p.object_id = o.object_id
    WHERE o.environment_id = ${owner.environmentId}
      AND o.owner_scope = ${owner.ownerScope}
      AND o.object_id = ${input.objectId}
      AND o.lifecycle = 'active'
    LIMIT 1
  `.pipe(Effect.orDie);
  if (!page) return [];

  const blockRows = yield* sql<{
    readonly blockId: string;
    readonly parentId: string | null;
    readonly blockJson: string;
  }>`
    SELECT block_id AS blockId, parent_id AS parentId, block_json AS blockJson
    FROM silan_note_blocks
    WHERE environment_id = ${owner.environmentId}
      AND owner_scope = ${owner.ownerScope}
      AND object_id = ${input.objectId}
      AND block_json IS NOT NULL
  `.pipe(Effect.orDie);

  const pageTitle = parsePageTitle(page.pageJson);
  const blocks = parseOrderedBlocks(blockRows);

  interface Draft {
    readonly sectionId: string;
    readonly heading: string;
    readonly blockIds: string[];
    readonly lines: string[];
    readonly rawTexts: string[];
  }
  const drafts: Draft[] = [];
  let current: Draft | null = null;
  for (const block of blocks) {
    const isHeading = block.kind === "heading1" || block.kind === "heading2";
    const line = formatBlockLine(block);
    if (isHeading) {
      current = {
        sectionId: block.blockId,
        heading: summarizeSilanMemoryBody(block.text || pageTitle),
        blockIds: [block.blockId],
        lines: line ? [line] : [],
        rawTexts: block.text ? [block.text] : [],
      };
      drafts.push(current);
      continue;
    }
    if (current === null) {
      current = {
        sectionId: "root",
        heading: summarizeSilanMemoryBody(pageTitle),
        blockIds: [],
        lines: [],
        rawTexts: [],
      };
      drafts.push(current);
    }
    current.blockIds.push(block.blockId);
    if (line) current.lines.push(line);
    if (block.text) current.rawTexts.push(block.text);
  }

  const sections: SilanNoteSectionDetail[] =
    drafts.length === 0
      ? []
      : drafts.map((draft) => {
          const bodyTexts = draft.sectionId === "root" ? draft.rawTexts : draft.rawTexts.slice(1);
          const previewSource = bodyTexts[0] ?? draft.rawTexts[0] ?? "";
          const markdown = draft.lines.join("\n");
          return {
            objectId: input.objectId,
            noteRole: input.noteRole,
            botId: input.botId ?? null,
            spaceId: input.spaceId ?? null,
            noteRevision: page.revision,
            sectionId: draft.sectionId,
            heading: draft.heading,
            preview: previewSource.length > 0 ? summarizeSilanMemoryBody(previewSource, 120) : "",
            blockIds: draft.blockIds,
            byteLength: utf8.encode(markdown).byteLength,
            markdown,
          };
        });

  if (
    input.syncIndex === true &&
    ((input.noteRole === "botSkill" && input.botId != null) ||
      (input.noteRole === "spaceRules" && input.spaceId != null))
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const [existing] = yield* sql<{ readonly noteRevision: number }>`
      SELECT MAX(note_revision) AS noteRevision
      FROM silan_memory_note_index
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND object_id = ${input.objectId}
        AND note_role = ${input.noteRole}
    `.pipe(Effect.orDie);
    if ((existing?.noteRevision ?? 0) < page.revision) {
      yield* sql`
        DELETE FROM silan_memory_note_index
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND object_id = ${input.objectId}
          AND note_role = ${input.noteRole}
      `.pipe(Effect.orDie);
      for (const section of sections) {
        yield* sql`
          INSERT INTO silan_memory_note_index (
            environment_id, owner_scope, object_id, note_role, bot_id, space_id,
            note_revision, section_id, heading, preview, block_ids_json, byte_length, updated_at
          ) VALUES (
            ${owner.environmentId}, ${owner.ownerScope}, ${input.objectId}, ${input.noteRole},
            ${input.botId ?? null}, ${input.spaceId ?? null}, ${page.revision},
            ${section.sectionId}, ${section.heading}, ${section.preview},
            ${encodeBlockIds(section.blockIds)}, ${section.byteLength}, ${now}
          )
        `.pipe(Effect.orDie);
      }
    }
  }

  return sections;
});
