import type { Context, Hono } from "hono";
import { z } from "zod";
import {
  buildResumeContext,
  buildSituationFrame,
  createLivingSynthesis,
  PREDICATE_ONTOLOGY,
  renderSituationFrameDynamicSlot,
  reviseSynthesis,
  SynthesisLineHashMismatchError,
  SynthesisProtectedLineError,
  SynthesisRetirementLimitError,
  SynthesisRevisionConflictError,
  type SynthesisRevisionOp,
  type SynthesisSectionKey,
  type TensionCardHit,
} from "../../../packages/cognition/src/index.ts";
import {
  IdSchema,
  LIVING_SYNTHESIS_SECTIONS,
  NonNegativeEpochMsSchema,
  ShortHashSchema,
  SpaceIdSchema,
  TensionPredicateSchema,
} from "../../../packages/contracts/src/index.ts";
import {
  containsForbiddenClientAuthField,
  deriveActorId,
  isUnrestrictedHuman,
  parseJsonBody,
  readRawJsonBody,
  resolveAuthorizedSpaceId,
} from "./route-helpers.ts";
import type { DaemonRouterDeps, DaemonVariables } from "./routes.ts";
import { isSpaceCompartmentShredded } from "./runtime-basis.ts";
import { collectLiveMemoryExclusions } from "./runtime-bot-turn.ts";

const SectionKeySchema = z.enum(LIVING_SYNTHESIS_SECTIONS);

const SituationBodySchema = z
  .object({
    sinceMs: NonNegativeEpochMsSchema.optional(),
    activeBlockers: z.array(z.string().trim().min(1).max(160)).max(6).optional(),
  })
  .strict();

/** Strictly omits humanStated/userStated — always derived server-side from DaemonAuthContext. */
const HttpSynthesisLineDraftSchema = z
  .object({
    id: IdSchema.optional(),
    text: z.string().trim().min(1).max(1000),
    evidenceQuote: z.string().trim().min(1).max(1000),
  })
  .strict();

const CreateSynthesisBodySchema = z
  .object({
    id: IdSchema.optional(),
    sections: z
      .object({
        goalAndJudgment: z.array(HttpSynthesisLineDraftSchema).max(64).optional(),
        verifiedFacts: z.array(HttpSynthesisLineDraftSchema).max(128).optional(),
        openTensions: z.array(HttpSynthesisLineDraftSchema).max(64).optional(),
        rejectedOptions: z.array(HttpSynthesisLineDraftSchema).max(64).optional(),
        blockersAndNextStep: z.array(HttpSynthesisLineDraftSchema).max(64).optional(),
        knownGaps: z.array(HttpSynthesisLineDraftSchema).max(64).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

/** Strictly omits humanStated/userStated/explicitHumanOverride — derived server-side from DaemonAuthContext. */
const HttpSynthesisOpSchema = z.discriminatedUnion("op", [
  z
    .object({
      op: z.literal("add"),
      section: SectionKeySchema,
      id: IdSchema.optional(),
      text: z.string().trim().min(1).max(1000),
      evidenceQuote: z.string().trim().min(1).max(1000),
    })
    .strict(),
  z
    .object({
      op: z.literal("update"),
      section: SectionKeySchema,
      lineId: IdSchema,
      expectedLineHash: ShortHashSchema,
      text: z.string().trim().min(1).max(1000),
      evidenceQuote: z.string().trim().min(1).max(1000).optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal("retire"),
      section: SectionKeySchema,
      lineId: IdSchema,
      expectedLineHash: ShortHashSchema,
      reason: z.string().trim().min(1).max(500).optional(),
    })
    .strict(),
]);

const ReviseSynthesisBodySchema = z
  .object({
    expectedBaseRevision: z.number().int().min(1).optional(),
    operations: z.array(HttpSynthesisOpSchema).min(1).max(64),
    maxRetirementRatio: z.number().min(0).max(1).optional(),
    onProtectedConflict: z.enum(["reject", "preserve"]).default("reject"),
  })
  .strict();

const TensionExtractBodySchema = z
  .object({
    candidates: z
      .array(
        z
          .object({
            predicate: TensionPredicateSchema,
            deNounedSkeleton: z.string().trim().min(8).max(512).optional(),
            anchor: z.string().trim().min(1).max(240),
            evidenceQuote: z.string().trim().min(1).max(1000),
            confidence: z.number().min(0).max(1).optional(),
            silenceThreshold: z.number().min(0).max(1).optional(),
          })
          .strict(),
      )
      .max(8)
      .optional(),
    sessionNotes: z
      .array(
        z
          .object({
            anchor: z.string().trim().min(1).max(240),
            text: z.string().trim().min(1).max(4000),
            evidenceQuote: z.string().trim().min(1).max(1000).optional(),
          })
          .strict(),
      )
      .max(16)
      .optional(),
    includeDeliberations: z.boolean().default(true),
    includeSynthesis: z.boolean().default(true),
    maxCards: z.number().int().min(1).max(3).default(3),
  })
  .strict();

const RetrieveTensionsBodySchema = z
  .object({
    text: z.string().trim().min(1).max(4000).optional(),
    predicate: TensionPredicateSchema.optional(),
    spaceId: SpaceIdSchema.optional(),
    excludeSpaceId: SpaceIdSchema.optional(),
    crossSpace: z.boolean().default(false),
    discloseSourceAnchors: z.boolean().default(false),
    minScore: z.number().min(0).max(1).optional(),
    limit: z.number().int().min(1).max(20).default(5),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (!v.text && !v.predicate) {
      ctx.addIssue({ code: "custom", message: "Either 'text' or 'predicate' is required" });
    }
  });

export function redactCrossSpaceTensionHits(params: {
  hits: readonly TensionCardHit[];
  callerSpaceId: string | null;
  discloseSourceAnchors: boolean;
}) {
  return params.hits.map((hit) => {
    const isCrossSpace = params.callerSpaceId === null || hit.card.spaceId !== params.callerSpaceId;
    if (!isCrossSpace || params.discloseSourceAnchors) {
      return {
        ...hit,
        crossSpace: isCrossSpace,
        sourceDisclosed: true,
      };
    }
    return {
      ...hit,
      sharedKeywords: [],
      crossSpace: true,
      sourceDisclosed: false,
      card: {
        ...hit.card,
        id: "[REDACTED_CROSS_SPACE_ID]",
        spaceId: "[REDACTED_CROSS_SPACE]",
        compartmentId: "[REDACTED]",
        deNounedSkeleton: PREDICATE_ONTOLOGY[hit.card.predicate].canonicalSkeleton,
        anchor: "[REDACTED_SOURCE_ANCHOR]",
        evidenceQuote: "[REDACTED_CROSS_SPACE_EVIDENCE]",
        createdAtMs: 0,
      },
    };
  });
}

export function registerCognitionRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: DaemonRouterDeps,
): void {
  const buildSpaceSituation = (
    spaceId: string,
    opts?: { sinceMs?: number; activeBlockers?: string[] },
  ) => {
    const space = deps.store.getSpace(spaceId);
    if (!space) return null;
    const t0 = performance.now();
    const frame = buildSituationFrame({
      spaceId: space.id,
      nowMs: deps.nowMs(),
      mountedFolders: space.mountedFolders,
      folderProvider: deps.folderSnapshotProvider,
      sinceMs: opts?.sinceMs,
      mandates: deps.store.listMandates(space.id),
      commitments: deps.commitmentStore.listCommitments({ spaceId: space.id }),
      deliberations: deps.store.listDeliberations(space.id),
      activeBlockers: opts?.activeBlockers,
    });
    const elapsedMs = Number((performance.now() - t0).toFixed(2));
    return renderSituationFrameDynamicSlot(frame, elapsedMs);
  };

  app.get("/api/spaces/:id/situation", (c) => {
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const rawSince = c.req.query("sinceMs");
    const sinceMs = rawSince && /^\d+$/.test(rawSince) ? Number(rawSince) : undefined;
    const slot = buildSpaceSituation(spaceId, { sinceMs });
    if (!slot) return c.json({ error: "SpaceNotFound" }, 404);
    return c.json(slot);
  });

  app.post("/api/spaces/:id/situation", async (c) => {
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const parsed = await parseJsonBody(c.req.raw, SituationBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const slot = buildSpaceSituation(spaceId, parsed.data);
    if (!slot) return c.json({ error: "SpaceNotFound" }, 404);
    return c.json(slot);
  });

  const resolveActiveSpace = (c: Context<{ Variables: DaemonVariables }>, spaceId: string | undefined) => {
    if (!spaceId) return { ok: false as const, res: c.json({ error: "SpaceNotFound" }, 404) };
    const scope = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!scope.ok) return { ok: false as const, res: c.json({ error: scope.error }, scope.status) };
    const space = deps.store.getSpace(spaceId);
    if (!space) return { ok: false as const, res: c.json({ error: "SpaceNotFound" }, 404) };
    if (isSpaceCompartmentShredded(deps, space)) {
      return { ok: false as const, res: c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410) };
    }
    return { ok: true as const, space };
  };

  // --- Living Synthesis (server-derived humanStated & explicitHumanOverride) ---
  app.get("/api/spaces/:id/synthesis", (c) => {
    const sp = resolveActiveSpace(c, c.req.param("id"));
    if (!sp.ok) return sp.res;
    const latest = deps.synthesisStore.getLatest(sp.space.id);
    if (c.req.query("history") === "true") {
      return c.json({ synthesis: latest, history: deps.synthesisStore.getHistory(sp.space.id) });
    }
    return c.json({ synthesis: latest });
  });

  app.get("/api/spaces/:id/synthesis/resume", (c) => {
    const auth = c.get("auth");
    const sp = resolveActiveSpace(c, c.req.param("id"));
    if (!sp.ok) return sp.res;
    const spaceId = sp.space.id;

    const latest = deps.synthesisStore.getLatest(spaceId);
    if (!latest) return c.json({ error: "SynthesisNotFound" }, 404);

    const rawW = Number(c.req.query("contextWindowTokens") ?? "128000");
    const contextWindowTokens = Number.isFinite(rawW) && rawW >= 1000 ? Math.floor(rawW) : 128_000;
    const l0 = deps.memoryStore.assembleL0(contextWindowTokens, {
      actorId: deriveActorId(auth),
      spaceId,
      allowCrossSpace: false,
      ...collectLiveMemoryExclusions(deps),
    });
    const includeSituation = c.req.query("includeSituation") !== "false";
    const sit = includeSituation ? buildSpaceSituation(spaceId) : null;
    const resume = buildResumeContext({
      synthesis: latest,
      l0Text: l0.text,
      l0Entries: l0.entries,
      situationFrame: sit?.frame,
    });
    return c.json({ resume, l0, situationFrame: sit?.frame ?? null });
  });

  app.post("/api/spaces/:id/synthesis", async (c) => {
    const auth = c.get("auth");
    const sp = resolveActiveSpace(c, c.req.param("id"));
    if (!sp.ok) return sp.res;
    const space = sp.space;

    const rawRead = await readRawJsonBody(c.req.raw);
    if (!rawRead.ok) return c.json({ error: rawRead.error }, 400);
    const forbiddenField = containsForbiddenClientAuthField(rawRead.raw);
    if (forbiddenField) {
      return c.json(
        {
          error: `SovereignGateDenied: client-supplied '${forbiddenField}' is forbidden; authority flags are derived strictly from server auth context`,
        },
        403,
      );
    }

    const parsed = CreateSynthesisBodySchema.safeParse(rawRead.raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
    }

    const derivedHumanStated = auth.isHuman === true;
    const sections: Partial<Record<SynthesisSectionKey, Array<{ id?: string; text: string; evidenceQuote: string; humanStated: boolean }>>> = {};
    if (parsed.data.sections) {
      for (const sec of LIVING_SYNTHESIS_SECTIONS) {
        const drafts = parsed.data.sections[sec];
        if (drafts) {
          sections[sec] = drafts.map((d) => ({
            id: d.id,
            text: d.text,
            evidenceQuote: d.evidenceQuote,
            humanStated: derivedHumanStated,
          }));
        }
      }
    }

    try {
      const created = createLivingSynthesis({
        id: parsed.data.id,
        spaceId: space.id,
        compartmentId: space.compartmentId,
        nowMs: deps.nowMs(),
        sections,
      });
      const saved = deps.synthesisStore.save(created);
      deps.store.emitEvent({
        type: "synthesis.created",
        spaceId: space.id,
        entityId: saved.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { revision: saved.revision },
      });
      return c.json({ synthesis: saved }, 201);
    } catch (err) {
      if (err instanceof SynthesisRevisionConflictError) return c.json({ error: err.message }, 409);
      return c.json({ error: err instanceof Error ? err.message : "CreateSynthesisFailed" }, 400);
    }
  });

  const handleSynthesisRevision = async (
    c: Context<{ Variables: DaemonVariables }>,
    allowHumanOverrideRoute: boolean,
  ) => {
    const auth = c.get("auth");
    if (allowHumanOverrideRoute && !auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: synthesis override requires human authority" }, 403);
    }
    const sp = resolveActiveSpace(c, c.req.param("id"));
    if (!sp.ok) return sp.res;
    const space = sp.space;

    const rawRead = await readRawJsonBody(c.req.raw);
    if (!rawRead.ok) return c.json({ error: rawRead.error }, 400);
    const forbiddenField = containsForbiddenClientAuthField(rawRead.raw);
    if (forbiddenField) {
      return c.json(
        {
          error: `SovereignGateDenied: client-supplied '${forbiddenField}' is forbidden; authority flags are derived strictly from server auth context`,
        },
        403,
      );
    }

    const parsed = ReviseSynthesisBodySchema.safeParse(rawRead.raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
    }

    const current = deps.synthesisStore.getLatest(space.id);
    if (!current) return c.json({ error: "SynthesisNotFound" }, 404);

    // Server-derived authority flags: ZERO trust in client booleans!
    const derivedHumanStated = auth.isHuman === true;
    const derivedExplicitOverride = allowHumanOverrideRoute && auth.isHuman === true;
    const ops: SynthesisRevisionOp[] = parsed.data.operations.map((op) => {
      if (op.op === "add") {
        return {
          op: "add",
          section: op.section,
          id: op.id,
          text: op.text,
          evidenceQuote: op.evidenceQuote,
          humanStated: derivedHumanStated,
        };
      }
      if (op.op === "update") {
        return {
          op: "update",
          section: op.section,
          lineId: op.lineId,
          expectedLineHash: op.expectedLineHash,
          text: op.text,
          evidenceQuote: op.evidenceQuote,
          explicitHumanOverride: derivedExplicitOverride,
        };
      }
      return {
        op: "retire",
        section: op.section,
        lineId: op.lineId,
        expectedLineHash: op.expectedLineHash,
        reason: op.reason,
        explicitHumanOverride: derivedExplicitOverride,
      };
    });

    try {
      const revised = reviseSynthesis(current, {
        expectedBaseRevision: parsed.data.expectedBaseRevision,
        operations: ops,
        nowMs: deps.nowMs(),
        maxRetirementRatio: parsed.data.maxRetirementRatio,
        onProtectedConflict: parsed.data.onProtectedConflict,
      });
      const saved = deps.synthesisStore.save(revised.synthesis);
      deps.store.emitEvent({
        type: "synthesis.revised",
        spaceId: space.id,
        entityId: saved.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { revision: saved.revision, stats: revised.stats },
      });
      return c.json({ synthesis: saved, stats: revised.stats });
    } catch (err) {
      if (err instanceof SynthesisProtectedLineError) return c.json({ error: err.message }, 403);
      if (err instanceof SynthesisRevisionConflictError || err instanceof SynthesisLineHashMismatchError) {
        return c.json({ error: err.message }, 409);
      }
      if (err instanceof SynthesisRetirementLimitError) return c.json({ error: err.message }, 422);
      return c.json({ error: err instanceof Error ? err.message : "ReviseSynthesisFailed" }, 400);
    }
  };

  app.post("/api/spaces/:id/synthesis/revise", (c) => handleSynthesisRevision(c, false));
  app.post("/api/spaces/:id/synthesis/override", (c) => handleSynthesisRevision(c, true));

  // --- TensionCards (extract + cross-space redacted retrieval) ---
  app.get("/api/spaces/:id/tensions", (c) => {
    const sp = resolveActiveSpace(c, c.req.param("id"));
    if (!sp.ok) return sp.res;

    const rawPred = c.req.query("predicate");
    if (rawPred && !TensionPredicateSchema.safeParse(rawPred).success) {
      return c.json({ error: "InvalidPredicate" }, 400);
    }
    const cards = deps.tensionStore.listCards({
      spaceId: sp.space.id,
      predicate: rawPred ? TensionPredicateSchema.parse(rawPred) : undefined,
    });
    return c.json({ cards });
  });

  app.post("/api/spaces/:id/tensions/extract", async (c) => {
    const sp = resolveActiveSpace(c, c.req.param("id"));
    if (!sp.ok) return sp.res;
    const space = sp.space;

    const parsed = await parseJsonBody(c.req.raw, TensionExtractBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;

    const auth = c.get("auth");
    const allowCustomSkeleton = isUnrestrictedHuman(auth);
    try {
      const cards = deps.tensionStore.extractAndSaveWrapUp({
        spaceId: space.id,
        compartmentId: space.compartmentId,
        nowMs: deps.nowMs(),
        candidates: body.candidates?.map((cand) => ({
          ...cand,
          id: undefined,
          deNounedSkeleton: allowCustomSkeleton
            ? cand.deNounedSkeleton
            : PREDICATE_ONTOLOGY[cand.predicate].canonicalSkeleton,
          spaceId: space.id,
          compartmentId: space.compartmentId,
        })),
        sessionNotes: body.sessionNotes,
        deliberations: body.includeDeliberations ? deps.store.listDeliberations(space.id) : undefined,
        synthesis: body.includeSynthesis ? (deps.synthesisStore.getLatest(space.id) ?? undefined) : undefined,
        maxCards: body.maxCards,
      });
      deps.store.emitEvent({
        type: "tension.extracted",
        spaceId: space.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { count: cards.length, predicates: cards.map((card) => card.predicate) },
      });
      return c.json({ cards }, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "ExtractTensionsFailed" }, 400);
    }
  });

  const handleRetrieveTensions = async (
    c: Context<{ Variables: DaemonVariables }>,
    routeSpaceId?: string,
  ) => {
    const auth = c.get("auth");
    const parsed = await parseJsonBody(c.req.raw, RetrieveTensionsBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;

    if (body.discloseSourceAnchors && !isUnrestrictedHuman(auth)) {
      return c.json(
        { error: "SovereignGateDenied: cross-space source anchor disclosure requires unrestricted human authority" },
        403,
      );
    }

    const callerSpaceId = routeSpaceId ?? (isUnrestrictedHuman(auth) ? (body.spaceId ?? null) : (auth.spaceId ?? null));
    if (routeSpaceId) {
      const check = resolveAuthorizedSpaceId(auth, routeSpaceId);
      if (!check.ok) return c.json({ error: check.error }, check.status);
    } else if (!isUnrestrictedHuman(auth)) {
      if (!auth.spaceId) {
        return c.json({ error: "SovereignGateDenied: principal lacks bound spaceId" }, 403);
      }
      if (body.spaceId && body.spaceId !== auth.spaceId) {
        return c.json({ error: "CrossSpaceAccessDenied: cannot filter directly to a foreign spaceId" }, 403);
      }
    }

    const explicitSpaceId = routeSpaceId ?? body.spaceId;
    if (explicitSpaceId) {
      const explicitSpace = deps.store.getSpace(explicitSpaceId);
      if (explicitSpace && isSpaceCompartmentShredded(deps, explicitSpace)) {
        return c.json({ error: `CompartmentShredded: space '${explicitSpace.id}' was crypto-shredded` }, 410);
      }
    }

    const crossSpace = body.crossSpace === true;
    const querySpaceId = crossSpace ? undefined : (callerSpaceId ?? undefined);
    const excludeSpaceId = crossSpace
      ? (body.excludeSpaceId ?? callerSpaceId ?? undefined)
      : body.excludeSpaceId;

    const discloseSourceAnchors = body.discloseSourceAnchors === true && isUnrestrictedHuman(auth);
    const rawResult = deps.tensionStore.retrieve({
      text: body.text,
      predicate: body.predicate,
      spaceId: querySpaceId,
      excludeSpaceId,
      callerSpaceId,
      canonicalizeCrossSpaceScoring: !discloseSourceAnchors,
      minScore: body.minScore,
      limit: body.limit,
    });

    const excludedCmps = new Set(collectLiveMemoryExclusions(deps).excludedCompartmentIds ?? []);
    const liveHits = excludedCmps.size > 0
      ? rawResult.hits.filter((h) => !excludedCmps.has(h.card.compartmentId))
      : rawResult.hits;

    const hits = redactCrossSpaceTensionHits({
      hits: liveHits,
      callerSpaceId,
      discloseSourceAnchors,
    });

    return c.json({
      hits,
      silent: hits.length === 0,
      minScoreApplied: rawResult.minScoreApplied,
      inferredPredicates: rawResult.inferredPredicates,
    });
  };

  app.post("/api/tensions/retrieve", (c) => handleRetrieveTensions(c));
  app.post("/api/spaces/:id/tensions/retrieve", (c) => handleRetrieveTensions(c, c.req.param("id")));
}
