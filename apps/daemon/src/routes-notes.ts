import type { Context, Hono } from "hono";
import { z } from "zod";
import {
  IdSchema,
  NOTE_BLOCK_KINDS,
  type NoteBlockAuthor,
} from "../../../packages/contracts/src/index.ts";
import {
  HumanBlockProtectedError,
  NoteBoundaryError,
  NoteNotFoundError,
  NoteValidationError,
  RevisionConflictError,
  type NoteEditOp,
} from "../../../packages/notes/src/index.ts";
import {
  deriveActorId,
  isUnrestrictedHuman,
  readRawJsonBody,
  resolveAuthorizedSpaceId,
} from "./route-helpers.ts";
import type { DaemonRouterDeps, DaemonVariables } from "./routes.ts";
import { isSpaceCompartmentShredded } from "./runtime-basis.ts";
import { getScannerForAuth } from "./runtime-tools.ts";
import type { DaemonAuthContext } from "./types.ts";

const NoteBlockKindSchema = z.enum(NOTE_BLOCK_KINDS);

/** Strictly omits `author` and `actorId` — block authorship is ALWAYS derived server-side from DaemonAuthContext. */
const HttpNoteBlockDraftSchema = z
  .object({
    id: IdSchema.optional(),
    kind: NoteBlockKindSchema,
    headingLevel: z.number().int().min(1).max(6).nullable().optional(),
    content: z.string().max(64_000),
    sourceRef: z.string().trim().min(1).max(512).optional(),
  })
  .strict();

const CreateNoteBodySchema = z
  .object({
    id: IdSchema.optional(),
    title: z.string().trim().min(1).max(300),
    blocks: z.array(HttpNoteBlockDraftSchema).max(2048).optional(),
    markdown: z.string().max(2_000_000).optional(),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.blocks !== undefined && v.markdown !== undefined) {
      ctx.addIssue({ code: "custom", message: "Provide either 'blocks' or 'markdown', not both" });
    }
  });

const HttpNoteEditOpSchema = z.discriminatedUnion("op", [
  z
    .object({
      op: z.literal("insert"),
      id: IdSchema.optional(),
      afterBlockId: IdSchema.nullable().optional(),
      kind: NoteBlockKindSchema,
      headingLevel: z.number().int().min(1).max(6).nullable().optional(),
      content: z.string().max(64_000),
      sourceRef: z.string().trim().min(1).max(512).optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal("update"),
      blockId: IdSchema,
      content: z.string().max(64_000),
      kind: NoteBlockKindSchema.optional(),
      headingLevel: z.number().int().min(1).max(6).nullable().optional(),
      sourceRef: z.string().trim().min(1).max(512).optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal("delete"),
      blockId: IdSchema,
    })
    .strict(),
  z
    .object({
      op: z.literal("move"),
      blockId: IdSchema,
      afterBlockId: IdSchema.nullable(),
    })
    .strict(),
]);

const EditNoteBodySchema = z
  .object({
    baseRevision: z.number().int().min(1),
    title: z.string().trim().min(1).max(300).optional(),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
    operations: z.array(HttpNoteEditOpSchema).min(1).max(256),
  })
  .strict();

const ImportMarkdownBodySchema = z
  .object({
    baseRevision: z.number().int().min(1),
    markdown: z.string().max(2_000_000),
    title: z.string().trim().min(1).max(300).optional(),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
  })
  .strict();

const FORBIDDEN_AUTHOR_FIELDS = new Set(["author", "actorId", "attribution"]);

function findForgedAuthorField(value: unknown, depth = 0): string | null {
  if (depth > 8 || value === null || typeof value !== "object") return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = findForgedAuthorField(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_AUTHOR_FIELDS.has(k)) return k;
    const hit = findForgedAuthorField(v, depth + 1);
    if (hit) return hit;
  }
  return null;
}

/**
 * Derives canonical note authorship strictly from server-verified DaemonAuthContext.
 * Non-human principals NEVER receive `author: "user"`.
 */
export function deriveNoteAuthor(auth: DaemonAuthContext): { author: NoteBlockAuthor; actorId: string } {
  const actorId = deriveActorId(auth);
  if (auth.isHuman === true) {
    return { author: "user", actorId };
  }
  const principal = (auth.principal ?? "").trim().toLowerCase();
  const author: NoteBlockAuthor = principal.startsWith("persona:") ? "persona" : "silan";
  return { author, actorId };
}

function mapNoteError(c: Context<{ Variables: DaemonVariables }>, err: unknown) {
  if (err instanceof RevisionConflictError) {
    return c.json(
      {
        error: err.message,
        code: "revision_conflict",
        noteId: err.noteId,
        expectedRevision: err.expectedRevision,
        actualRevision: err.actualRevision,
        conflicts: err.conflicts,
      },
      409,
    );
  }
  if (err instanceof HumanBlockProtectedError) {
    return c.json(
      {
        error: err.message,
        code: "human_block_protected",
        noteId: err.noteId,
        blockId: err.blockId,
        attemptedBy: err.attemptedBy,
        actualRevision: err.actualRevision,
        conflicts: err.conflicts,
      },
      403,
    );
  }
  if (err instanceof NoteNotFoundError) {
    return c.json({ error: err.message, code: "note_not_found" }, 404);
  }
  if (err instanceof NoteBoundaryError) {
    return c.json({ error: err.message, code: "note_boundary_violation" }, 403);
  }
  if (err instanceof NoteValidationError) {
    return c.json({ error: err.message, code: "note_validation_error" }, 400);
  }
  return c.json({ error: err instanceof Error ? err.message : "NoteOperationFailed" }, 400);
}

/**
 * Ring-1.5 Living Notes HTTP routes (`F-01.06`):
 * optimistic locking (`409` with diff), server-derived block authorship, bidirectional Markdown,
 * and lossless section catalog reads.
 */
export function registerNoteRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: DaemonRouterDeps,
): void {
  const scanText = (auth: DaemonAuthContext, spaceId: string, source: string, text: string) => {
    const scanner = getScannerForAuth(deps, auth);
    const scanRes = scanner.scan(text);
    if (!scanRes.clean) {
      deps.store.emitEvent({
        type: "secret.scan_blocked",
        spaceId,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { source, findingCount: scanRes.findings.length, kinds: scanRes.findings.map((f) => f.kind) },
      });
    }
    return scanRes;
  };

  const resolveNoteAndSpace = (c: Context<{ Variables: DaemonVariables }>, noteId: string, routeSpaceId?: string) => {
    const auth = c.get("auth");
    if (routeSpaceId) {
      const scope = resolveAuthorizedSpaceId(auth, routeSpaceId);
      if (!scope.ok) return { ok: false as const, res: c.json({ error: scope.error }, scope.status) };
      const space = deps.store.getSpace(routeSpaceId);
      if (!space) return { ok: false as const, res: c.json({ error: "SpaceNotFound" }, 404) };
      if (isSpaceCompartmentShredded(deps, space)) {
        return { ok: false as const, res: c.json({ error: `CompartmentShredded: compartment '${space.compartmentId}' was crypto-shredded` }, 410) };
      }
      return { ok: true as const, spaceId: routeSpaceId };
    }
    const existing = deps.noteStore.getNote(noteId);
    if (!existing) return { ok: false as const, res: c.json({ error: "NoteNotFound" }, 404) };
    const scope = resolveAuthorizedSpaceId(auth, existing.spaceId);
    if (!scope.ok) return { ok: false as const, res: c.json({ error: scope.error }, scope.status) };
    const space = deps.store.getSpace(existing.spaceId);
    if (space && isSpaceCompartmentShredded(deps, space)) {
      return { ok: false as const, res: c.json({ error: `CompartmentShredded: compartment '${space.compartmentId}' was crypto-shredded` }, 410) };
    }
    return { ok: true as const, spaceId: existing.spaceId };
  };

  app.post("/api/spaces/:spaceId/notes", async (c) => {
    const auth = c.get("auth");
    const spaceId = c.req.param("spaceId");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: compartment '${space.compartmentId}' was crypto-shredded` }, 410);
    }

    const rawRead = await readRawJsonBody(c.req.raw);
    if (!rawRead.ok) return c.json({ error: rawRead.error }, 400);
    const forged = findForgedAuthorField(rawRead.raw);
    if (forged) {
      return c.json(
        {
          error: `SovereignGateDenied: client-supplied '${forged}' is forbidden; note authorship is derived strictly from server auth context`,
        },
        403,
      );
    }

    const parsed = CreateNoteBodySchema.safeParse(rawRead.raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
    }

    const body = parsed.data;
    const scanSample = [
      body.title,
      body.markdown ?? "",
      ...(body.blocks?.map((b) => b.content) ?? []),
    ].join("\n");
    const scanRes = scanText(auth, space.id, "note.create", scanSample);
    if (!scanRes.clean) {
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
    }

    const { author, actorId } = deriveNoteAuthor(auth);
    try {
      const note = deps.noteStore.createNote({
        id: body.id,
        spaceId: space.id,
        compartmentId: space.compartmentId,
        title: body.title,
        author,
        actorId,
        blocks: body.blocks?.map((b) => ({
          id: b.id,
          kind: b.kind,
          headingLevel: b.headingLevel,
          content: b.content,
          sourceRef: b.sourceRef,
          author,
          actorId,
        })),
        markdown: body.markdown,
        tags: body.tags,
      });
      deps.store.emitEvent({
        type: "note.created",
        spaceId: space.id,
        entityId: note.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { title: note.title, revision: note.revision, blockCount: note.blocks.length },
      });
      return c.json({ note }, 201);
    } catch (err) {
      return mapNoteError(c, err);
    }
  });

  app.get("/api/spaces/:spaceId/notes", (c) => {
    const spaceId = c.req.param("spaceId");
    const scope = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: compartment '${space.compartmentId}' was crypto-shredded` }, 410);
    }
    const notes = deps.noteStore.listNotes({ spaceId });
    return c.json({ notes });
  });

  const handleGetNote = (c: Context<{ Variables: DaemonVariables }>, routeSpaceId?: string) => {
    const noteId = c.req.param("noteId");
    if (!noteId) return c.json({ error: "NoteNotFound" }, 404);
    const resolved = resolveNoteAndSpace(c, noteId, routeSpaceId);
    if (!resolved.ok) return resolved.res;
    try {
      const note = deps.noteStore.getNote(noteId, { spaceId: resolved.spaceId });
      if (!note) return c.json({ error: "NoteNotFound" }, 404);
      return c.json({ note });
    } catch (err) {
      return mapNoteError(c, err);
    }
  };

  app.get("/api/spaces/:spaceId/notes/:noteId", (c) => handleGetNote(c, c.req.param("spaceId")));
  app.get("/api/notes/:noteId", (c) => handleGetNote(c));

  const handleEditNote = async (c: Context<{ Variables: DaemonVariables }>, routeSpaceId?: string) => {
    const auth = c.get("auth");
    const noteId = c.req.param("noteId");
    if (!noteId) return c.json({ error: "NoteNotFound" }, 404);
    const resolved = resolveNoteAndSpace(c, noteId, routeSpaceId);
    if (!resolved.ok) return resolved.res;

    const rawRead = await readRawJsonBody(c.req.raw);
    if (!rawRead.ok) return c.json({ error: rawRead.error }, 400);
    const forged = findForgedAuthorField(rawRead.raw);
    if (forged) {
      return c.json(
        {
          error: `SovereignGateDenied: client-supplied '${forged}' is forbidden; note authorship is derived strictly from server auth context`,
        },
        403,
      );
    }

    const parsed = EditNoteBodySchema.safeParse(rawRead.raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
    }

    const scanSample = [
      parsed.data.title ?? "",
      ...parsed.data.operations.map((op) => ("content" in op ? op.content : "")),
    ].join("\n");
    const scanRes = scanText(auth, resolved.spaceId, "note.edit", scanSample);
    if (!scanRes.clean) {
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
    }

    const { author, actorId } = deriveNoteAuthor(auth);
    try {
      const note = deps.noteStore.applyEdits(noteId, {
        baseRevision: parsed.data.baseRevision,
        author,
        actorId,
        spaceId: resolved.spaceId,
        title: parsed.data.title,
        tags: parsed.data.tags,
        operations: parsed.data.operations as NoteEditOp[],
      });
      deps.store.emitEvent({
        type: "note.updated",
        spaceId: resolved.spaceId,
        entityId: note.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { title: note.title, revision: note.revision, blockCount: note.blocks.length },
      });
      return c.json({ note });
    } catch (err) {
      return mapNoteError(c, err);
    }
  };

  app.post("/api/spaces/:spaceId/notes/:noteId/edits", (c) => handleEditNote(c, c.req.param("spaceId")));
  app.patch("/api/spaces/:spaceId/notes/:noteId", (c) => handleEditNote(c, c.req.param("spaceId")));
  app.post("/api/notes/:noteId/edits", (c) => handleEditNote(c));

  const handleExportMd = (c: Context<{ Variables: DaemonVariables }>, routeSpaceId?: string) => {
    const noteId = c.req.param("noteId");
    if (!noteId) return c.json({ error: "NoteNotFound" }, 404);
    const resolved = resolveNoteAndSpace(c, noteId, routeSpaceId);
    if (!resolved.ok) return resolved.res;
    const includeAnchors = c.req.query("includeAnchors") !== "false";
    try {
      const doc = deps.noteStore.getNote(noteId, { spaceId: resolved.spaceId });
      if (!doc) return c.json({ error: "NoteNotFound" }, 404);
      const markdown = deps.noteStore.exportMarkdown(noteId, { spaceId: resolved.spaceId, includeAnchors });
      return c.json({ noteId: doc.id, spaceId: doc.spaceId, revision: doc.revision, includeAnchors, markdown });
    } catch (err) {
      return mapNoteError(c, err);
    }
  };

  app.get("/api/spaces/:spaceId/notes/:noteId/markdown", (c) => handleExportMd(c, c.req.param("spaceId")));
  app.get("/api/notes/:noteId/markdown", (c) => handleExportMd(c));

  const handleImportMd = async (c: Context<{ Variables: DaemonVariables }>, routeSpaceId?: string) => {
    const auth = c.get("auth");
    const noteId = c.req.param("noteId");
    if (!noteId) return c.json({ error: "NoteNotFound" }, 404);
    const resolved = resolveNoteAndSpace(c, noteId, routeSpaceId);
    if (!resolved.ok) return resolved.res;

    const rawRead = await readRawJsonBody(c.req.raw);
    if (!rawRead.ok) return c.json({ error: rawRead.error }, 400);
    const forged = findForgedAuthorField(rawRead.raw);
    if (forged) {
      return c.json(
        {
          error: `SovereignGateDenied: client-supplied '${forged}' is forbidden; note authorship is derived strictly from server auth context`,
        },
        403,
      );
    }

    const parsed = ImportMarkdownBodySchema.safeParse(rawRead.raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
    }

    const scanRes = scanText(auth, resolved.spaceId, "note.import_md", `${parsed.data.title ?? ""}\n${parsed.data.markdown}`);
    if (!scanRes.clean) {
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
    }

    const { author, actorId } = deriveNoteAuthor(auth);
    try {
      const note = deps.noteStore.importMarkdownIntoNote(noteId, {
        baseRevision: parsed.data.baseRevision,
        markdown: parsed.data.markdown,
        author,
        actorId,
        spaceId: resolved.spaceId,
        title: parsed.data.title,
        tags: parsed.data.tags,
      });
      deps.store.emitEvent({
        type: "note.updated",
        spaceId: resolved.spaceId,
        entityId: note.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { title: note.title, revision: note.revision, blockCount: note.blocks.length },
      });
      return c.json({ note });
    } catch (err) {
      return mapNoteError(c, err);
    }
  };

  app.post("/api/spaces/:spaceId/notes/:noteId/import-markdown", (c) => handleImportMd(c, c.req.param("spaceId")));
  app.post("/api/notes/:noteId/import-markdown", (c) => handleImportMd(c));

  const handleListSections = (c: Context<{ Variables: DaemonVariables }>, routeSpaceId?: string) => {
    const noteId = c.req.param("noteId");
    if (!noteId) return c.json({ error: "NoteNotFound" }, 404);
    const resolved = resolveNoteAndSpace(c, noteId, routeSpaceId);
    if (!resolved.ok) return resolved.res;
    try {
      const sections = deps.noteStore.listSections(noteId, { spaceId: resolved.spaceId });
      return c.json({ noteId, spaceId: resolved.spaceId, sections });
    } catch (err) {
      return mapNoteError(c, err);
    }
  };

  const handleReadSection = (c: Context<{ Variables: DaemonVariables }>, routeSpaceId?: string) => {
    const noteId = c.req.param("noteId");
    const sectionId = c.req.param("sectionId");
    if (!noteId || !sectionId) return c.json({ error: "SectionNotFound" }, 404);
    const resolved = resolveNoteAndSpace(c, noteId, routeSpaceId);
    if (!resolved.ok) return resolved.res;
    const includeAnchors = c.req.query("includeAnchors") !== "false";
    try {
      const result = deps.noteStore.readSection(noteId, sectionId, { spaceId: resolved.spaceId, includeAnchors });
      if (!result) return c.json({ error: "SectionNotFound" }, 404);
      return c.json(result);
    } catch (err) {
      return mapNoteError(c, err);
    }
  };

  app.get("/api/spaces/:spaceId/notes/:noteId/sections", (c) => handleListSections(c, c.req.param("spaceId")));
  app.get("/api/spaces/:spaceId/notes/:noteId/sections/:sectionId", (c) => handleReadSection(c, c.req.param("spaceId")));
  app.get("/api/notes/:noteId/sections", (c) => handleListSections(c));
  app.get("/api/notes/:noteId/sections/:sectionId", (c) => handleReadSection(c));

  const handleDeleteNote = (c: Context<{ Variables: DaemonVariables }>, routeSpaceId?: string) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: deleting notes requires human authority" }, 403);
    }
    const noteId = c.req.param("noteId");
    if (!noteId) return c.json({ error: "NoteNotFound" }, 404);
    const resolved = resolveNoteAndSpace(c, noteId, routeSpaceId);
    if (!resolved.ok) return resolved.res;
    try {
      const deletedNote = deps.noteStore.deleteNote(noteId, resolved.spaceId);
      const { deletedMarginNotes } = deps.marginNoteStore.deleteMarginNotesForNote(noteId, {
        spaceId: resolved.spaceId,
      });
      deps.store.emitEvent({
        type: "note.deleted",
        spaceId: resolved.spaceId,
        entityId: noteId,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { deletedBlocks: deletedNote.deletedBlocks, deletedMarginNotes },
      });
      return c.json({
        deleted: true,
        noteId,
        spaceId: resolved.spaceId,
        deletedBlocks: deletedNote.deletedBlocks,
        deletedMarginNotes,
      });
    } catch (err) {
      return mapNoteError(c, err);
    }
  };

  app.delete("/api/spaces/:spaceId/notes/:noteId", (c) => handleDeleteNote(c, c.req.param("spaceId")));
  app.delete("/api/notes/:noteId", (c) => handleDeleteNote(c));
}
