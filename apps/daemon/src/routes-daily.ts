import type { Context, Hono } from "hono";
import { z } from "zod";
import {
  CommitmentBoundaryError,
  CommitmentNotFoundError,
  CommitmentValidationError,
  executeGlobalSearch,
  InvalidCommitmentTransitionError,
  MarginNoteNotFoundError,
  MarginNoteValidationError,
} from "../../../packages/cognition/src/index.ts";
import {
  CommitmentDirectionSchema,
  CommitmentPostureSchema,
  CommitmentStatusSchema,
  GLOBAL_SEARCH_ENTITY_KINDS,
  GlobalSearchEntityKindSchema,
  IdSchema,
  MarginNoteTriggerSchema,
  NonNegativeEpochMsSchema,
  SpaceIdSchema,
  type GlobalSearchEntityKind,
} from "../../../packages/contracts/src/index.ts";
import {
  deriveActorId,
  isUnrestrictedHuman,
  parseJsonBody,
  resolveAuthorizedSpaceId,
} from "./route-helpers.ts";
import type { DaemonRouterDeps, DaemonVariables } from "./routes.ts";
import { isSpaceCompartmentShredded } from "./runtime-basis.ts";
import { collectLiveMemoryExclusions } from "./runtime-bot-turn.ts";
import { getScannerForAuth } from "./runtime-tools.ts";

const CreateSpaceCommitmentBodySchema = z
  .object({
    id: IdSchema.optional(),
    direction: CommitmentDirectionSchema.default("owed_by_me"),
    posture: CommitmentPostureSchema.default("drive"),
    status: CommitmentStatusSchema.default("proposed"),
    title: z.string().trim().min(1).max(240),
    counterparty: z.string().trim().min(1).max(160).optional(),
    description: z.string().max(2000).optional(),
    dueAtMs: NonNegativeEpochMsSchema.optional(),
    sourceRef: z.string().trim().min(1).max(512).optional(),
  })
  .strict();

const CreateTopLevelCommitmentBodySchema = CreateSpaceCommitmentBodySchema.extend({
  spaceId: SpaceIdSchema,
  status: CommitmentStatusSchema.default("accepted"),
}).strict();

const PatchCommitmentBodySchema = z
  .object({
    posture: CommitmentPostureSchema.optional(),
    status: CommitmentStatusSchema.optional(),
    title: z.string().trim().min(1).max(240).optional(),
    counterparty: z.string().trim().min(1).max(160).nullable().optional(),
    description: z.string().max(2000).nullable().optional(),
    dueAtMs: NonNegativeEpochMsSchema.nullable().optional(),
    sourceRef: z.string().trim().min(1).max(512).nullable().optional(),
  })
  .strict();

const TriggerMarginNoteBodySchema = z
  .object({
    noteId: IdSchema,
    sectionId: IdSchema.nullable().optional(),
    blockId: IdSchema.nullable().optional(),
    trigger: MarginNoteTriggerSchema,
    triggerSummary: z.string().trim().min(1).max(300),
    triggerText: z.string().trim().min(1).max(8000),
    dailyBudgetUsd: z.number().finite().positive().max(1000).optional(),
    estimatedCostUsd: z.number().finite().nonnegative().max(10).optional(),
  })
  .strict();

/**
 * Registers daily cognition routes: Global Search (`F-03.03`), Bidirectional Commitments (`F-07.01`),
 * and Quiet Margin Notes (`F-02.08`).
 */
export function registerDailyRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: DaemonRouterDeps,
): void {
  const scanPayload = (auth: DaemonVariables["auth"], spaceId: string, source: string, text: string) => {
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

  // --- Global Cmd+K Search (F-03.03) ---
  app.get("/api/search", (c) => {
    const auth = c.get("auth");
    const q = (c.req.query("q") ?? c.req.query("query") ?? "").trim();
    if (!q) return c.json({ error: "MissingQuery: 'q' query parameter is required" }, 400);
    if (q.length > 500) return c.json({ error: "QueryTooLong: max 500 chars" }, 400);

    const rawSpaceId = c.req.query("spaceId") || undefined;
    const reqCrossSpace = c.req.query("allowCrossSpace") === "true";
    const reqDisclose = c.req.query("discloseCrossSpace") === "true";
    const includeArchived = c.req.query("includeArchived") === "true";
    const rawLimit = Number(c.req.query("limit") ?? "20");
    const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, Math.floor(rawLimit))) : 20;

    let entityKinds: GlobalSearchEntityKind[] | undefined;
    const rawKinds = c.req.query("kinds");
    if (rawKinds && rawKinds.trim().length > 0) {
      const parsedKinds: GlobalSearchEntityKind[] = [];
      for (const k of rawKinds.split(",").map((s) => s.trim()).filter(Boolean)) {
        const res = GlobalSearchEntityKindSchema.safeParse(k);
        if (!res.success) {
          return c.json({ error: `InvalidEntityKind: expected subset of ${GLOBAL_SEARCH_ENTITY_KINDS.join(",")}` }, 400);
        }
        parsedKinds.push(res.data);
      }
      entityKinds = parsedKinds;
    }

    let callerSpaceId: string | null;
    let allowedSpaceIds: string[];
    let allowCrossSpace: boolean;
    let discloseCrossSpace: boolean;

    if (!isUnrestrictedHuman(auth)) {
      if (reqCrossSpace || reqDisclose) {
        return c.json({ error: "CrossSpaceAccessDenied: cross-space search requires unrestricted human authority" }, 403);
      }
      if (!auth.spaceId) {
        return c.json({ error: "SovereignGateDenied: principal lacks bound spaceId" }, 403);
      }
      if (rawSpaceId && rawSpaceId !== auth.spaceId) {
        return c.json({ error: "CrossSpaceAccessDenied: principal cannot search foreign space" }, 403);
      }
      const authSpace = deps.store.getSpace(auth.spaceId);
      callerSpaceId = auth.spaceId;
      allowedSpaceIds =
        authSpace && !isSpaceCompartmentShredded(deps, authSpace) && (includeArchived || authSpace.lifecycleState === "active")
          ? [auth.spaceId]
          : [];
      allowCrossSpace = false;
      discloseCrossSpace = false;
    } else {
      const allSpaceIds = deps.store
        .listSpaces({ includeArchived })
        .filter((s) => !isSpaceCompartmentShredded(deps, s))
        .map((s) => s.id);
      if (rawSpaceId && !reqCrossSpace) {
        const targetSpace = deps.store.getSpace(rawSpaceId);
        callerSpaceId = rawSpaceId;
        allowedSpaceIds =
          targetSpace &&
          !isSpaceCompartmentShredded(deps, targetSpace) &&
          (includeArchived || targetSpace.lifecycleState === "active")
            ? [rawSpaceId]
            : [];
        allowCrossSpace = false;
        discloseCrossSpace = false;
      } else {
        callerSpaceId = rawSpaceId ?? null;
        allowedSpaceIds = allSpaceIds;
        allowCrossSpace = true;
        discloseCrossSpace = reqDisclose;
      }
    }

    const useBrainMode = isUnrestrictedHuman(auth) && (!rawSpaceId || reqCrossSpace);
    const exclusions = collectLiveMemoryExclusions(deps, {
      callerMode: useBrainMode ? "silan_brain" : undefined,
    });
    const result = executeGlobalSearch(
      {
        noteStore: deps.noteStore,
        memoryStore: deps.memoryStore,
        commitmentStore: deps.commitmentStore,
        deliberationStore: deps.deliberationSearchStore,
      },
      { query: q, entityKinds, limit },
      {
        actorId: deriveActorId(auth),
        callerSpaceId,
        allowedSpaceIds,
        allowCrossSpace,
        discloseCrossSpace,
        includeArchived,
        callerMode: useBrainMode ? "silan_brain" : undefined,
        excludedCompartmentIds: exclusions.excludedCompartmentIds,
        excludedBotIds: exclusions.excludedBotIds,
      },
    );
    return c.json(result);
  });

  // --- Bidirectional Commitment Ledger (F-07.01) ---
  const handleCreateCommitment = async (c: Context<{ Variables: DaemonVariables }>, routeSpaceId?: string) => {
    const auth = c.get("auth");
    const parsed = routeSpaceId
      ? await parseJsonBody(c.req.raw, CreateSpaceCommitmentBodySchema)
      : await parseJsonBody(c.req.raw, CreateTopLevelCommitmentBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    const spaceId = routeSpaceId ?? (parsed.data as z.infer<typeof CreateTopLevelCommitmentBodySchema>).spaceId;
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: compartment '${space.compartmentId}' was crypto-shredded` }, 410);
    }

    const scanRes = scanPayload(
      auth,
      space.id,
      "commitment.create",
      `${parsed.data.title}\n${parsed.data.counterparty ?? ""}\n${parsed.data.description ?? ""}`,
    );
    if (!scanRes.clean) {
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
    }

    try {
      const commitment = deps.commitmentStore.createCommitment({
        id: parsed.data.id,
        spaceId: space.id,
        compartmentId: space.compartmentId,
        direction: parsed.data.direction,
        posture: parsed.data.posture,
        status: parsed.data.status,
        title: parsed.data.title,
        counterparty: parsed.data.counterparty,
        description: parsed.data.description,
        dueAtMs: parsed.data.dueAtMs,
        sourceRef: parsed.data.sourceRef,
      });
      deps.store.emitEvent({
        type: "commitment.created",
        spaceId: space.id,
        entityId: commitment.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { title: commitment.title, status: commitment.status, posture: commitment.posture, dueAtMs: commitment.dueAtMs ?? null },
      });
      return c.json({ commitment }, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("UNIQUE")) return c.json({ error: "CommitmentAlreadyExists" }, 409);
      return c.json({ error: msg || "CreateCommitmentFailed" }, 400);
    }
  };

  app.post("/api/spaces/:spaceId/commitments", (c) => handleCreateCommitment(c, c.req.param("spaceId")));
  app.post("/api/commitments", (c) => handleCreateCommitment(c));

  const handleListCommitments = (c: Context<{ Variables: DaemonVariables }>, routeSpaceId?: string) => {
    const auth = c.get("auth");
    const rawSpaceId = routeSpaceId ?? (c.req.query("spaceId") || undefined);
    let effectiveSpaceId: string | undefined;
    if (isUnrestrictedHuman(auth)) {
      effectiveSpaceId = rawSpaceId;
    } else {
      const scope = resolveAuthorizedSpaceId(auth, rawSpaceId);
      if (!scope.ok) return c.json({ error: scope.error }, scope.status);
      if (!scope.spaceId) return c.json({ commitments: [] });
      effectiveSpaceId = scope.spaceId;
    }
    if (routeSpaceId && !deps.store.getSpace(routeSpaceId)) {
      return c.json({ error: "SpaceNotFound" }, 404);
    }

    const rawDir = c.req.query("direction");
    const rawPos = c.req.query("posture");
    const rawStatus = c.req.query("status");
    const direction = rawDir ? CommitmentDirectionSchema.safeParse(rawDir) : null;
    const posture = rawPos ? CommitmentPostureSchema.safeParse(rawPos) : null;
    const status = rawStatus ? CommitmentStatusSchema.safeParse(rawStatus) : null;
    if ((direction && !direction.success) || (posture && !posture.success) || (status && !status.success)) {
      return c.json({ error: "InvalidCommitmentFilter" }, 400);
    }

    const commitments = deps.commitmentStore.listCommitments({
      spaceId: effectiveSpaceId,
      direction: direction?.success ? direction.data : undefined,
      posture: posture?.success ? posture.data : undefined,
      status: status?.success ? status.data : undefined,
      openOnly: c.req.query("openOnly") === "true",
    });
    return c.json({ commitments });
  };

  app.get("/api/spaces/:spaceId/commitments", (c) => handleListCommitments(c, c.req.param("spaceId")));
  app.get("/api/commitments", (c) => handleListCommitments(c));

  // Registered BEFORE `/api/commitments/:id`
  app.get("/api/commitments/surfacing", (c) => {
    const auth = c.get("auth");
    const rawSpaceId = c.req.query("spaceId") || undefined;
    let effectiveSpaceId: string | undefined;
    if (isUnrestrictedHuman(auth)) {
      effectiveSpaceId = rawSpaceId;
    } else {
      const scope = resolveAuthorizedSpaceId(auth, rawSpaceId);
      if (!scope.ok) return c.json({ error: scope.error }, scope.status);
      if (!scope.spaceId) return c.json({ items: [] });
      effectiveSpaceId = scope.spaceId;
    }
    const rawWindow = c.req.query("dueSoonWindowMs");
    const dueSoonWindowMs = rawWindow && /^\d+$/.test(rawWindow) ? Number(rawWindow) : undefined;
    const markSurfaced = c.req.query("markSurfaced") !== "false";
    const items = deps.commitmentStore.getSurfacingCommitments({
      spaceId: effectiveSpaceId,
      dueSoonWindowMs,
      markSurfaced,
    });
    return c.json({ items });
  });

  app.get("/api/commitments/:id", (c) => {
    const auth = c.get("auth");
    const existing = deps.commitmentStore.getCommitment(c.req.param("id"));
    if (!existing) return c.json({ error: "CommitmentNotFound" }, 404);
    const scope = resolveAuthorizedSpaceId(auth, existing.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    return c.json({ commitment: existing });
  });

  app.patch("/api/commitments/:id", async (c) => {
    const auth = c.get("auth");
    const id = c.req.param("id");
    const existing = deps.commitmentStore.getCommitment(id);
    if (!existing) return c.json({ error: "CommitmentNotFound" }, 404);
    const scope = resolveAuthorizedSpaceId(auth, existing.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);

    const parsed = await parseJsonBody(c.req.raw, PatchCommitmentBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;

    const scanRes = scanPayload(
      auth,
      existing.spaceId,
      "commitment.update",
      `${body.title ?? ""}\n${body.counterparty ?? ""}\n${body.description ?? ""}`,
    );
    if (!scanRes.clean) {
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
    }

    const isReopen = existing.status === "fulfilled" && body.status === "accepted";
    if (isReopen && !auth.isHuman) {
      return c.json(
        { error: "SovereignGateDenied: reopening a fulfilled commitment requires human authority" },
        403,
      );
    }

    try {
      let current = existing;
      if (isReopen) {
        current = deps.commitmentStore.transitionStatus(id, "accepted", {
          spaceId: existing.spaceId,
          allowReopen: true,
        });
      } else if (
        (existing.status === "released" || existing.status === "cancelled") &&
        body.status !== undefined &&
        body.status !== existing.status
      ) {
        current = deps.commitmentStore.transitionStatus(id, body.status, { spaceId: existing.spaceId });
      }
      const hasMetaUpdates =
        body.posture !== undefined ||
        body.title !== undefined ||
        body.counterparty !== undefined ||
        body.description !== undefined ||
        body.dueAtMs !== undefined ||
        body.sourceRef !== undefined;
      if (hasMetaUpdates) {
        current = deps.commitmentStore.updateCommitment(id, {
          spaceId: existing.spaceId,
          posture: body.posture,
          title: body.title,
          counterparty: body.counterparty,
          description: body.description,
          dueAtMs: body.dueAtMs,
          sourceRef: body.sourceRef,
        });
      }
      if (!isReopen && body.status !== undefined && body.status !== current.status) {
        current = deps.commitmentStore.transitionStatus(id, body.status, { spaceId: existing.spaceId });
      }
      deps.store.emitEvent({
        type: "commitment.updated",
        spaceId: current.spaceId,
        entityId: current.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { title: current.title, status: current.status, posture: current.posture, revision: current.revision },
      });
      return c.json({ commitment: current });
    } catch (err) {
      if (err instanceof InvalidCommitmentTransitionError) return c.json({ error: err.message, code: "invalid_transition" }, 409);
      if (err instanceof CommitmentNotFoundError) return c.json({ error: err.message }, 404);
      if (err instanceof CommitmentBoundaryError) return c.json({ error: err.message }, 403);
      if (err instanceof CommitmentValidationError) return c.json({ error: err.message }, 400);
      return c.json({ error: err instanceof Error ? err.message : "UpdateCommitmentFailed" }, 400);
    }
  });

  // --- Quiet Margin Notes (F-02.08) ---
  app.post("/api/spaces/:spaceId/margin-notes/trigger", async (c) => {
    const auth = c.get("auth");
    const spaceId = c.req.param("spaceId");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: compartment '${space.compartmentId}' was crypto-shredded` }, 410);
    }

    const parsed = await parseJsonBody(c.req.raw, TriggerMarginNoteBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;

    const scanRes = scanPayload(auth, space.id, "margin_note.trigger", `${body.triggerSummary}\n${body.triggerText}`);
    if (!scanRes.clean) {
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
    }

    try {
      const result = await deps.marginNoteStore.evaluateTrigger({
        spaceId: space.id,
        compartmentId: space.compartmentId,
        noteId: body.noteId,
        sectionId: body.sectionId ?? null,
        blockId: body.blockId ?? null,
        trigger: body.trigger,
        triggerSummary: body.triggerSummary,
        triggerText: body.triggerText,
        noteReader: deps.noteStore,
        dailyBudgetUsd: body.dailyBudgetUsd,
        estimatedCostUsd: body.estimatedCostUsd,
      });
      if (result.created && result.marginNote) {
        deps.store.emitEvent({
          type: "margin_note.created",
          spaceId: space.id,
          entityId: result.marginNote.id,
          authorityEpoch: deps.kernel.getAuthorityEpoch(),
          payload: { noteId: result.marginNote.noteId, trigger: result.marginNote.trigger },
        });
      }
      return c.json(result, result.created ? 201 : 200);
    } catch (err) {
      if (err instanceof MarginNoteValidationError) return c.json({ error: err.message }, 400);
      return c.json({ error: err instanceof Error ? err.message : "MarginNoteTriggerFailed" }, 400);
    }
  });

  app.get("/api/spaces/:spaceId/margin-notes", (c) => {
    const spaceId = c.req.param("spaceId");
    const scope = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    if (!deps.store.getSpace(spaceId)) return c.json({ error: "SpaceNotFound" }, 404);

    const marginNotes = deps.marginNoteStore.listMarginNotes({
      spaceId,
      noteId: c.req.query("noteId") || undefined,
      sectionId: c.req.query("sectionId") || undefined,
      blockId: c.req.query("blockId") || undefined,
      includeClosed: c.req.query("includeClosed") === "true",
    });
    return c.json({ marginNotes });
  });

  const handleMarginNoteAction = (
    c: Context<{ Variables: DaemonVariables }>,
    action: "accept" | "dismiss" | "ignore",
  ) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth) && !auth.spaceId) {
      return c.json({ error: "SovereignGateDenied: principal lacks bound spaceId" }, 403);
    }
    const id = c.req.param("id");
    if (!id) return c.json({ error: "MarginNoteNotFound" }, 404);
    const spaceOpt = isUnrestrictedHuman(auth) ? undefined : { spaceId: auth.spaceId! };
    try {
      const marginNote =
        action === "accept"
          ? deps.marginNoteStore.acceptMarginNote(id, spaceOpt)
          : action === "dismiss"
            ? deps.marginNoteStore.dismissMarginNote(id, spaceOpt)
            : deps.marginNoteStore.ignoreMarginNote(id, spaceOpt);
      deps.store.emitEvent({
        type: "margin_note.updated",
        spaceId: marginNote.spaceId,
        entityId: marginNote.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { status: marginNote.status, ignoreCount: marginNote.ignoreCount },
      });
      return c.json({ marginNote });
    } catch (err) {
      if (err instanceof MarginNoteNotFoundError) return c.json({ error: err.message }, 404);
      if (err instanceof MarginNoteValidationError) return c.json({ error: err.message }, 409);
      return c.json({ error: err instanceof Error ? err.message : "MarginNoteUpdateFailed" }, 400);
    }
  };

  app.post("/api/margin-notes/:id/accept", (c) => handleMarginNoteAction(c, "accept"));
  app.post("/api/margin-notes/:id/dismiss", (c) => handleMarginNoteAction(c, "dismiss"));
  app.post("/api/margin-notes/:id/ignore", (c) => handleMarginNoteAction(c, "ignore"));
}
