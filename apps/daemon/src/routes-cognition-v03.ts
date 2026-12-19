import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Context, Hono } from "hono";
import { z } from "zod";
import {
  buildComparisonSamples,
  buildFolderIcebreakerProposal,
  buildReflectionDigest,
  listBuiltInPlaybooks,
  PreferenceAuthError,
  PreferenceValidationError,
  runDeepReadRecalcPlaybook,
  shouldOfferComparisonSamples,
  type PlaybookSourceDocument,
  type RecalcRule,
} from "../../../packages/cognition/src/index.ts";
import {
  IdSchema,
  PreferenceDimensionSchema,
  PreferenceSampleSetSchema,
  ReflectionWindowKindSchema,
  type FolderManifestEntry,
  type PreferenceSampleSet,
} from "../../../packages/contracts/src/index.ts";
import { PlainFolderPort } from "../../../packages/ports/src/fs/index.ts";
import { getRequestRemoteAddress } from "./http-bridge.ts";
import {
  containsForbiddenClientAuthField,
  isUnrestrictedHuman,
  parseJsonBody,
  readRawJsonBody,
  resolveAuthorizedSpaceId,
} from "./route-helpers.ts";
import type { DaemonRouterDeps, DaemonVariables } from "./routes.ts";
import { isSpaceCompartmentShredded } from "./runtime-basis.ts";

const MAX_ICEBREAK_DEPTH = 4;
const MAX_ICEBREAK_FILES = 256;
const SKIP_SCAN_DIRS = new Set([".git", "node_modules", ".silan-tmp"]);

const CreatePreferenceSamplesBodySchema = z
  .object({
    dimension: PreferenceDimensionSchema.optional(),
    feedbackText: z.string().trim().min(1).max(2000).optional(),
    promptContext: z.string().trim().min(1).max(1000),
    topic: z.string().trim().min(1).max(160).optional(),
    corePoint: z.string().trim().min(1).max(400).optional(),
    sampleCount: z.union([z.literal(2), z.literal(3)]).optional(),
    locale: z.enum(["zh", "en"]).optional(),
  })
  .strict();

const ChoosePreferenceSampleBodySchema = z
  .object({
    sampleSetId: IdSchema,
    chosenSampleId: IdSchema,
    userRemark: z.string().trim().max(500).optional(),
    layer: z.enum(["L0", "L1"]).optional(),
  })
  .strict();

const IcebreakBodySchema = z
  .object({
    tokenBudget: z.number().int().min(300).max(16_000).optional(),
    maxExcerptFiles: z.number().int().min(1).max(12).optional(),
    saveSynthesis: z.boolean().default(false),
    locale: z.enum(["zh", "en"]).optional(),
  })
  .strict();

const RecalcRuleBodySchema = z
  .object({
    id: IdSchema,
    label: z.string().trim().min(1).max(200),
    operation: z.enum(["sum", "diff", "product", "ratio", "equals"]),
    operandKeys: z.array(z.string().trim().min(1).max(160)).min(1).max(32),
    targetKey: z.string().trim().min(1).max(160).optional(),
    expectedValue: z.number().finite().optional(),
    sourceId: IdSchema.optional(),
    toleranceAbs: z.number().finite().nonnegative().optional(),
    toleranceRel: z.number().finite().nonnegative().optional(),
  })
  .strict();

const RunDeepReadRecalcBodySchema = z
  .object({
    sources: z
      .array(
        z
          .object({
            id: IdSchema,
            name: z.string().trim().min(1).max(256),
            content: z.string().max(1_000_000),
          })
          .strict(),
      )
      .max(32)
      .optional(),
    noteIds: z.array(IdSchema).max(32).optional(),
    filePaths: z.array(z.string().trim().min(1).max(1024)).max(32).optional(),
    recalcRules: z.array(RecalcRuleBodySchema).max(64).optional(),
    toleranceAbs: z.number().finite().nonnegative().optional(),
    toleranceRel: z.number().finite().nonnegative().optional(),
  })
  .strict();

const FORBIDDEN_PREF_FIELDS = new Set(["isHuman", "selfStated", "bypassAuth", "authenticated", "provenance"]);

function hasForbiddenPrefField(raw: unknown): string | null {
  const baseHit = containsForbiddenClientAuthField(raw);
  if (baseHit) return baseHit;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  for (const key of Object.keys(raw as Record<string, unknown>)) {
    if (FORBIDDEN_PREF_FIELDS.has(key)) return key;
  }
  return null;
}

export function initPreferenceSampleSetsSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS preference_sample_sets (
      id TEXT PRIMARY KEY,
      space_id TEXT NOT NULL,
      compartment_id TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pref_sample_sets_compartment ON preference_sample_sets(compartment_id);
  `);
}

export function purgeCompartmentPreferenceSampleSetsInTx(db: DatabaseSync, compartmentId: string): number {
  const res = db.prepare(`DELETE FROM preference_sample_sets WHERE compartment_id = ?`).run(compartmentId);
  return Number(res.changes);
}

function scanMountedFoldersReadOnly(port: PlainFolderPort): {
  files: FolderManifestEntry[];
  relToAbs: Map<string, string>;
} {
  const files: FolderManifestEntry[] = [];
  const relToAbs = new Map<string, string>();
  const mounts = port.getMountedFolders();
  const multiMount = mounts.length > 1;

  const walk = (mountIdx: number, mountRoot: string, currentDir: string, depth: number): void => {
    if (depth > MAX_ICEBREAK_DEPTH || files.length >= MAX_ICEBREAK_FILES) return;
    let listed: ReturnType<PlainFolderPort["listDir"]>;
    try {
      listed = port.listDir(currentDir);
    } catch {
      return;
    }
    for (const entry of listed.entries) {
      if (files.length >= MAX_ICEBREAK_FILES) return;
      if (entry.kind === "directory") {
        if (SKIP_SCAN_DIRS.has(entry.name)) continue;
        walk(mountIdx, mountRoot, entry.path, depth + 1);
        continue;
      }
      if (entry.kind !== "file") continue;
      let mtimeMs = 0;
      let sizeBytes = entry.sizeBytes ?? 0;
      try {
        const st = fs.lstatSync(entry.path);
        if (st.isSymbolicLink() || st.nlink > 1) continue;
        mtimeMs = Math.max(0, Math.floor(st.mtimeMs));
        sizeBytes = st.size;
      } catch {
        continue;
      }
      const relRaw = path.relative(mountRoot, entry.path).split(path.sep).join("/");
      if (!relRaw || relRaw.startsWith("..")) continue;
      const relativePath = multiMount ? `mount_${mountIdx}/${relRaw}` : relRaw;
      files.push({
        relativePath,
        sizeBytes,
        modifiedAtMs: mtimeMs,
      });
      relToAbs.set(relativePath, entry.path);
    }
  };

  mounts.forEach((root, idx) => walk(idx, root, root, 0));
  return { files, relToAbs };
}

/**
 * Registers v0.3 cognition routes: Preference Comparison Samples (`F-01.09`), Periodic Reflection (`F-02.09`),
 * Folder Icebreaker (`F-01.02`), and Built-in Playbooks (`F-07.02`).
 */
export function registerCognitionV03Routes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: DaemonRouterDeps,
): void {
  const cognitionDb = deps.memoryStore.getDatabase();
  initPreferenceSampleSetsSchema(cognitionDb);

  // --- Preference Calibration Comparison Samples (F-01.09) ---
  app.post("/api/spaces/:spaceId/preference-samples", async (c) => {
    const spaceId = c.req.param("spaceId");
    const scope = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410);
    }

    const parsed = await parseJsonBody(c.req.raw, CreatePreferenceSamplesBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;

    const detection = body.feedbackText ? shouldOfferComparisonSamples(body.feedbackText) : null;
    const dimension = body.dimension ?? detection?.suggestedDimension ?? "density";

    try {
      const sampleSet = buildComparisonSamples({
        spaceId: space.id,
        compartmentId: space.compartmentId,
        dimension,
        promptContext: body.promptContext,
        topic: body.topic,
        corePoint: body.corePoint,
        feedbackText: body.feedbackText,
        spaceName: space.name,
        locale: body.locale,
        sampleCount: body.sampleCount,
        nowMs: deps.nowMs(),
      });
      cognitionDb
        .prepare(
          `INSERT INTO preference_sample_sets(id, space_id, compartment_id, payload_json, created_at_ms)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(sampleSet.id, sampleSet.spaceId, sampleSet.compartmentId, JSON.stringify(sampleSet), sampleSet.createdAtMs);
      return c.json({ sampleSet, detection }, 201);
    } catch (err) {
      if (err instanceof PreferenceValidationError) return c.json({ error: err.message }, 400);
      return c.json({ error: err instanceof Error ? err.message : "BuildSamplesFailed" }, 400);
    }
  });

  app.post("/api/spaces/:spaceId/preference-samples/choose", async (c) => {
    const auth = c.get("auth");
    const spaceId = c.req.param("spaceId");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410);
    }

    const rawRead = await readRawJsonBody(c.req.raw);
    if (!rawRead.ok) return c.json({ error: rawRead.error }, 400);
    const forbidden = hasForbiddenPrefField(rawRead.raw);
    if (forbidden) {
      return c.json(
        {
          error: `SovereignGateDenied: client-supplied '${forbidden}' is forbidden; preference authority derives strictly from startup-bound authenticator`,
        },
        403,
      );
    }

    const parsed = ChoosePreferenceSampleBodySchema.safeParse(rawRead.raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
    }

    const row = cognitionDb
      .prepare(`SELECT payload_json FROM preference_sample_sets WHERE id = ? AND space_id = ?`)
      .get(parsed.data.sampleSetId, space.id) as { payload_json: string } | undefined;
    if (!row) return c.json({ error: "PreferenceSampleSetNotFound" }, 404);
    const sampleSet: PreferenceSampleSet = PreferenceSampleSetSchema.parse(JSON.parse(row.payload_json));

    try {
      const verifiedCaller = await deps.preferenceRecorder.authorizeCaller({
        authorization: c.req.header("authorization"),
        tokenHeader: c.req.header("x-silan-token"),
        cookieHeader: c.req.header("cookie"),
        origin: c.req.header("origin"),
        remoteAddress: getRequestRemoteAddress(c.req.raw),
        url: new URL(c.req.url),
        method: c.req.method,
      });
      const recorded = deps.preferenceRecorder.recordSampleChoice({
        sampleSet,
        choice: {
          chosenSampleId: parsed.data.chosenSampleId,
          userRemark: parsed.data.userRemark,
        },
        caller: verifiedCaller,
        layer: parsed.data.layer,
      });
      deps.store.emitEvent({
        type: "preference.recorded",
        spaceId: space.id,
        entityId: recorded.memoryEntry.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { dimension: recorded.dimension, level: recorded.chosenSample.level },
      });
      return c.json(recorded, 201);
    } catch (err) {
      if (err instanceof PreferenceAuthError) return c.json({ error: err.message }, 403);
      if (err instanceof PreferenceValidationError) return c.json({ error: err.message }, 400);
      return c.json({ error: err instanceof Error ? err.message : "RecordPreferenceFailed" }, 400);
    }
  });

  // --- Periodic Reflection Digest (F-02.09) ---
  const handleReflectionDigest = (c: Context<{ Variables: DaemonVariables }>, routeSpaceId?: string) => {
    const auth = c.get("auth");
    let effectiveSpaceId: string | null = null;
    if (routeSpaceId) {
      const scope = resolveAuthorizedSpaceId(auth, routeSpaceId);
      if (!scope.ok) return c.json({ error: scope.error }, scope.status);
      if (!deps.store.getSpace(routeSpaceId)) return c.json({ error: "SpaceNotFound" }, 404);
      effectiveSpaceId = routeSpaceId;
    } else if (isUnrestrictedHuman(auth)) {
      effectiveSpaceId = c.req.query("spaceId") || null;
      if (effectiveSpaceId && !deps.store.getSpace(effectiveSpaceId)) {
        return c.json({ error: "SpaceNotFound" }, 404);
      }
    } else {
      const requested = c.req.query("spaceId") || undefined;
      const scope = resolveAuthorizedSpaceId(auth, requested);
      if (!scope.ok) return c.json({ error: scope.error }, scope.status);
      if (!scope.spaceId) return c.json({ error: "SovereignGateDenied: principal lacks bound spaceId" }, 403);
      effectiveSpaceId = scope.spaceId;
    }

    const rawKind = c.req.query("windowKind") ?? c.req.query("window") ?? "weekly";
    const kindParsed = ReflectionWindowKindSchema.safeParse(rawKind);
    if (!kindParsed.success) {
      return c.json({ error: "InvalidWindowKind: expected weekly, project, or custom" }, 400);
    }
    const rawStart = c.req.query("windowStartMs");
    const rawEnd = c.req.query("windowEndMs");
    const windowStartMs = rawStart && /^\d+$/.test(rawStart) ? Number(rawStart) : undefined;
    const windowEndMs = rawEnd && /^\d+$/.test(rawEnd) ? Number(rawEnd) : undefined;

    try {
      const digest = buildReflectionDigest({
        spaceId: effectiveSpaceId,
        windowKind: kindParsed.data,
        windowStartMs,
        windowEndMs,
        nowMs: deps.nowMs(),
        deliberations: deps.store.listDeliberations(effectiveSpaceId ?? undefined),
        commitments: deps.commitmentStore.listCommitments(effectiveSpaceId ? { spaceId: effectiveSpaceId } : undefined),
        tensionCards: deps.tensionStore.listCards(effectiveSpaceId ? { spaceId: effectiveSpaceId } : undefined),
      });
      return c.json({ digest });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "ReflectionDigestFailed" }, 400);
    }
  };

  app.get("/api/spaces/:spaceId/reflection", (c) => handleReflectionDigest(c, c.req.param("spaceId")));
  app.get("/api/reflection", (c) => handleReflectionDigest(c));

  // --- Minute-1 Messy Folder Icebreaker (F-01.02) ---
  app.post("/api/spaces/:spaceId/icebreak", async (c) => {
    const spaceId = c.req.param("spaceId");
    const scope = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (space.mountedFolders.length === 0) {
      return c.json({ error: "NoMountedFolders: mount at least one folder before running icebreak" }, 400);
    }

    let body: z.infer<typeof IcebreakBodySchema> = { saveSynthesis: false };
    const text = await c.req.text();
    if (text.trim().length > 0) {
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        return c.json({ error: "InvalidJsonBody" }, 400);
      }
      const parsed = IcebreakBodySchema.safeParse(raw);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
      }
      body = parsed.data;
    }

    try {
      const port = new PlainFolderPort({
        kernel: deps.kernel,
        spaceId: space.id,
        compartmentId: space.compartmentId,
        mountedFolders: space.mountedFolders,
        secretsDir: deps.kekManager.secretsDir,
        nowMs: deps.nowMs,
      });
      const { files, relToAbs } = scanMountedFoldersReadOnly(port);
      const proposal = await buildFolderIcebreakerProposal({
        spaceId: space.id,
        compartmentId: space.compartmentId,
        spaceName: space.name,
        locale: body.locale,
        files,
        readExcerpt: (rel, maxChars) => {
          const abs = relToAbs.get(rel);
          if (!abs) return null;
          try {
            const read = port.readFile(abs);
            return read.text.slice(0, maxChars);
          } catch {
            return null;
          }
        },
        tokenBudget: body.tokenBudget,
        maxExcerptFiles: body.maxExcerptFiles,
        nowMs: deps.nowMs(),
      });

      let savedSynthesis = false;
      if (body.saveSynthesis && !deps.synthesisStore.getLatest(space.id)) {
        deps.synthesisStore.save(proposal.synthesisDraft);
        savedSynthesis = true;
      }
      return c.json({ proposal, savedSynthesis });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "IcebreakFailed" }, 400);
    }
  });

  // --- Built-in Playbooks (F-07.02) ---
  app.get("/api/playbooks", (c) => {
    return c.json({ playbooks: listBuiltInPlaybooks() });
  });

  app.post("/api/spaces/:spaceId/playbooks/deep-read-recalc/run", async (c) => {
    const spaceId = c.req.param("spaceId");
    const scope = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);

    const parsed = await parseJsonBody(c.req.raw, RunDeepReadRecalcBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;

    const sources: PlaybookSourceDocument[] = [...(body.sources ?? [])];

    if (body.noteIds && body.noteIds.length > 0) {
      for (const noteId of body.noteIds) {
        const doc = deps.noteStore.getNote(noteId, { spaceId: space.id });
        if (!doc) return c.json({ error: `NoteNotFound: '${noteId}' in space '${space.id}'` }, 404);
        sources.push({
          id: doc.id,
          name: doc.title,
          content: deps.noteStore.exportMarkdown(doc.id, { spaceId: space.id, includeAnchors: false }),
        });
      }
    }

    if (body.filePaths && body.filePaths.length > 0) {
      if (space.mountedFolders.length === 0) {
        return c.json({ error: "NoMountedFolders: cannot load filePaths without mounted folders" }, 400);
      }
      const port = new PlainFolderPort({
        kernel: deps.kernel,
        spaceId: space.id,
        compartmentId: space.compartmentId,
        mountedFolders: space.mountedFolders,
        secretsDir: deps.kekManager.secretsDir,
        nowMs: deps.nowMs,
      });
      for (let i = 0; i < body.filePaths.length; i++) {
        const fp = body.filePaths[i];
        try {
          const read = port.readFile(fp);
          sources.push({
            id: `file_${i + 1}`,
            name: path.basename(read.path),
            content: read.text,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : "ReadFileFailed";
          const status =
            msg.includes("Denied") || msg.includes("OutsideMount") ? 403 : msg.includes("FileNotFound") ? 404 : 400;
          return c.json({ error: msg }, status);
        }
      }
    }

    const result = await runDeepReadRecalcPlaybook({
      sources,
      recalcRules: body.recalcRules as RecalcRule[] | undefined,
      toleranceAbs: body.toleranceAbs,
      toleranceRel: body.toleranceRel,
    });
    deps.store.emitEvent({
      type: "playbook.executed",
      spaceId: space.id,
      entityId: result.playbookId,
      authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: {
        status: result.status,
        sourcesIngested: result.sourcesIngested,
        discrepancyCount: result.discrepancies.length,
      },
    });
    return c.json({ result });
  });
}
