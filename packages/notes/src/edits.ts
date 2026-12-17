import crypto from "node:crypto";
import { IdSchema } from "../../contracts/src/common.ts";
import {
  NoteBlockKindSchema,
  NoteBlockSchema,
} from "../../contracts/src/v03-cognition.ts";
import { computeBlockContentHash, parseMarkdownToBlocks } from "./markdown.ts";
import { HumanBlockProtectedError, NoteValidationError } from "./types.ts";
import type {
  NoteBlock,
  NoteBlockAuthor,
  NoteBlockConflictDiff,
  NoteBlockKind,
  NoteDocument,
  NoteEditOp,
} from "./types.ts";

export function normalizeNoteTags(tags?: readonly string[]): string[] {
  if (!tags || tags.length === 0) return [];
  return [...new Set(tags.map((t) => t.trim()).filter((t) => t.length > 0))].slice(0, 32);
}

export function resolveHeadingLevel(kind: NoteBlockKind, level?: number | null): number | null {
  if (kind !== "heading") return null;
  if (level === undefined || level === null) return 1;
  if (!Number.isInteger(level) || level < 1 || level > 6) {
    throw new NoteValidationError(`Invalid headingLevel: ${String(level)} (expected integer 1..6)`);
  }
  return level;
}

export function buildStaleConflicts(
  noteId: string,
  expectedRevision: number,
  actualRevision: number,
  currentBlocks: readonly NoteBlock[],
  operations: readonly NoteEditOp[],
  callerAuthor: NoteBlockAuthor,
): NoteBlockConflictDiff[] {
  const byId = new Map(currentBlocks.map((b) => [b.id, b]));
  const conflicts: NoteBlockConflictDiff[] = [];

  for (const op of operations) {
    if (op.op === "update" || op.op === "delete" || op.op === "move") {
      const latest = byId.get(op.blockId);
      if (!latest) {
        conflicts.push({
          blockId: op.blockId,
          kind: "deleted",
          ...(op.op === "update" ? { attemptedContent: op.content } : {}),
          reason: `Block '${op.blockId}' no longer exists at revision ${actualRevision}`,
        });
      } else {
        const isHumanGuarded = latest.author === "user" && callerAuthor !== "user";
        conflicts.push({
          blockId: op.blockId,
          kind: isHumanGuarded ? "human_protected" : "modified",
          currentAuthor: latest.author,
          currentContent: latest.content,
          ...(op.op === "update" ? { attemptedContent: op.content } : {}),
          reason: isHumanGuarded
            ? `Block '${op.blockId}' is human-authored and revision advanced from ${expectedRevision} to ${actualRevision}`
            : `Note revision advanced from ${expectedRevision} to ${actualRevision} before edit`,
        });
      }
    } else if (op.op === "insert") {
      conflicts.push({
        blockId: op.id ?? noteId,
        kind: "added",
        attemptedContent: op.content,
        reason: `Insert targeted stale revision ${expectedRevision} (latest is ${actualRevision})`,
      });
    }
  }

  if (conflicts.length === 0) {
    conflicts.push({
      blockId: noteId,
      kind: "revision_stale",
      reason: `Note revision advanced from ${expectedRevision} to ${actualRevision}`,
    });
  }
  return conflicts;
}

export function applyEditOperationsToBlocks(params: {
  current: NoteDocument;
  operations: readonly NoteEditOp[];
  callerAuthor: NoteBlockAuthor;
  callerActorId: string;
  nextRevision: number;
  now: number;
}): NoteBlock[] {
  const { current, operations, callerAuthor, callerActorId, nextRevision, now } = params;
  const blocks = current.blocks.map((b) => ({ ...b, attribution: { ...b.attribution } }));

  for (const op of operations) {
    if (op.op === "insert") {
      const kind = NoteBlockKindSchema.parse(op.kind);
      const headingLevel = resolveHeadingLevel(kind, op.headingLevel);
      const blockId = op.id ? IdSchema.parse(op.id) : `blk_${crypto.randomUUID().slice(0, 12)}`;
      if (blocks.some((b) => b.id === blockId)) {
        throw new NoteValidationError(`DuplicateBlockId: '${blockId}' already exists in note '${current.id}'`);
      }
      const created = NoteBlockSchema.parse({
        id: blockId,
        noteId: current.id,
        sectionId: null,
        position: blocks.length,
        kind,
        headingLevel,
        content: op.content,
        contentHash: computeBlockContentHash(kind, headingLevel, op.content),
        author: callerAuthor,
        attribution: {
          author: callerAuthor,
          actorId: callerActorId,
          createdAtMs: now,
          updatedAtMs: now,
          revision: nextRevision,
          ...(op.sourceRef ? { sourceRef: op.sourceRef } : {}),
        },
      });

      if (op.afterBlockId === undefined) {
        blocks.push(created);
      } else if (op.afterBlockId === null) {
        blocks.unshift(created);
      } else {
        const idx = blocks.findIndex((b) => b.id === op.afterBlockId);
        if (idx === -1) {
          throw new NoteValidationError(`AnchorBlockNotFound: '${op.afterBlockId}' not found`);
        }
        blocks.splice(idx + 1, 0, created);
      }
      continue;
    }

    const idx = blocks.findIndex((b) => b.id === op.blockId);
    if (idx === -1) {
      throw new NoteValidationError(`BlockNotFound: '${op.blockId}' not found in note '${current.id}'`);
    }
    const target = blocks[idx];

    if (target.author === "user" && callerAuthor !== "user") {
      throw new HumanBlockProtectedError({
        noteId: current.id,
        blockId: target.id,
        attemptedBy: callerAuthor,
        actualRevision: current.revision,
        conflicts: [
          {
            blockId: target.id,
            kind: "human_protected",
            currentAuthor: "user",
            currentContent: target.content,
            ...(op.op === "update" ? { attemptedContent: op.content } : {}),
            reason: `Cannot ${op.op} user-authored block '${target.id}' as '${callerAuthor}'`,
          },
        ],
      });
    }

    if (op.op === "delete") {
      blocks.splice(idx, 1);
      continue;
    }

    if (op.op === "move") {
      const [moved] = blocks.splice(idx, 1);
      if (op.afterBlockId === null) {
        blocks.unshift(moved);
      } else {
        const destIdx = blocks.findIndex((b) => b.id === op.afterBlockId);
        if (destIdx === -1) {
          throw new NoteValidationError(`AnchorBlockNotFound: '${op.afterBlockId}' not found`);
        }
        blocks.splice(destIdx + 1, 0, moved);
      }
      continue;
    }

    const nextKind = op.kind ? NoteBlockKindSchema.parse(op.kind) : target.kind;
    const nextHeadingLevel = resolveHeadingLevel(
      nextKind,
      op.headingLevel !== undefined ? op.headingLevel : nextKind === "heading" ? target.headingLevel : null,
    );
    blocks[idx] = NoteBlockSchema.parse({
      ...target,
      kind: nextKind,
      headingLevel: nextHeadingLevel,
      content: op.content,
      contentHash: computeBlockContentHash(nextKind, nextHeadingLevel, op.content),
      author: callerAuthor,
      attribution: {
        author: callerAuthor,
        actorId: callerActorId,
        createdAtMs: target.attribution.createdAtMs,
        updatedAtMs: now,
        revision: nextRevision,
        ...(op.sourceRef ?? target.attribution.sourceRef
          ? { sourceRef: op.sourceRef ?? target.attribution.sourceRef }
          : {}),
      },
    });
  }

  return blocks;
}

export function mergeImportedMarkdownBlocks(params: {
  current: NoteDocument;
  markdown: string;
  callerAuthor: NoteBlockAuthor;
  callerActorId: string;
  nextRevision: number;
  now: number;
}): NoteBlock[] {
  const { current, markdown, callerAuthor, callerActorId, nextRevision, now } = params;
  const parsed = parseMarkdownToBlocks(markdown);
  const existingById = new Map(current.blocks.map((b) => [b.id, b]));
  const preservedIds = new Set<string>();
  const usedIds = new Set<string>();

  const nextBlocks: NoteBlock[] = parsed.map((p, idx) => {
    const candidateId = p.anchorId && !usedIds.has(p.anchorId) ? p.anchorId : undefined;
    const existing = candidateId ? existingById.get(candidateId) : undefined;
    const nextHash = computeBlockContentHash(p.kind, p.headingLevel, p.content);

    if (existing) {
      usedIds.add(existing.id);
      preservedIds.add(existing.id);
      if (existing.contentHash === nextHash && existing.kind === p.kind) {
        return { ...existing, position: idx };
      }
      if (existing.author === "user" && callerAuthor !== "user") {
        throw new HumanBlockProtectedError({
          noteId: current.id,
          blockId: existing.id,
          attemptedBy: callerAuthor,
          actualRevision: current.revision,
          conflicts: [
            {
              blockId: existing.id,
              kind: "human_protected",
              currentAuthor: "user",
              currentContent: existing.content,
              attemptedContent: p.content,
              reason: `Markdown import by '${callerAuthor}' attempted to modify user-authored block '${existing.id}'`,
            },
          ],
        });
      }
      return NoteBlockSchema.parse({
        ...existing,
        position: idx,
        kind: p.kind,
        headingLevel: p.headingLevel,
        content: p.content,
        contentHash: nextHash,
        author: callerAuthor,
        attribution: {
          author: callerAuthor,
          actorId: callerActorId,
          createdAtMs: existing.attribution.createdAtMs,
          updatedAtMs: now,
          revision: nextRevision,
          ...(existing.attribution.sourceRef ? { sourceRef: existing.attribution.sourceRef } : {}),
        },
      });
    }

    const blockId = candidateId ?? `blk_${crypto.randomUUID().slice(0, 12)}`;
    usedIds.add(blockId);
    const resolvedAuthor = callerAuthor === "user" && p.anchorAuthor ? p.anchorAuthor : callerAuthor;
    return NoteBlockSchema.parse({
      id: blockId,
      noteId: current.id,
      sectionId: null,
      position: idx,
      kind: p.kind,
      headingLevel: p.headingLevel,
      content: p.content,
      contentHash: nextHash,
      author: resolvedAuthor,
      attribution: {
        author: resolvedAuthor,
        actorId: callerActorId,
        createdAtMs: now,
        updatedAtMs: now,
        revision: nextRevision,
      },
    });
  });

  if (callerAuthor !== "user") {
    for (const oldBlock of current.blocks) {
      if (oldBlock.author === "user" && !preservedIds.has(oldBlock.id)) {
        throw new HumanBlockProtectedError({
          noteId: current.id,
          blockId: oldBlock.id,
          attemptedBy: callerAuthor,
          actualRevision: current.revision,
          conflicts: [
            {
              blockId: oldBlock.id,
              kind: "human_protected",
              currentAuthor: "user",
              currentContent: oldBlock.content,
              reason: `Markdown import by '${callerAuthor}' attempted to delete user-authored block '${oldBlock.id}'`,
            },
          ],
        });
      }
    }

    const expectedUserOrder = current.blocks.filter((b) => b.author === "user").map((b) => b.id);
    const actualUserOrder = nextBlocks.filter((b) => b.author === "user").map((b) => b.id);
    for (let i = 0; i < expectedUserOrder.length; i++) {
      if (actualUserOrder[i] !== expectedUserOrder[i]) {
        const movedId = actualUserOrder[i] ?? expectedUserOrder[i];
        const movedBlock = existingById.get(movedId);
        throw new HumanBlockProtectedError({
          noteId: current.id,
          blockId: movedId,
          attemptedBy: callerAuthor,
          actualRevision: current.revision,
          conflicts: [
            {
              blockId: movedId,
              kind: "human_protected",
              currentAuthor: "user",
              ...(movedBlock ? { currentContent: movedBlock.content } : {}),
              reason: `Markdown import by '${callerAuthor}' attempted to reorder user-authored block '${movedId}'`,
            },
          ],
        });
      }
    }
  }

  return nextBlocks;
}
