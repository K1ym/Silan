import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Hono } from "hono";
import type { z } from "zod";
import {
  CreateIsolatedRunInputSchema,
  ExecuteIsolatedRunInputSchema,
  IdSchema,
  IsolatedRunManifestSchema,
  IsolatedRunOutputSchema,
  IsolationMaskConfigSchema,
  type IsolatedRunManifest,
  type IsolatedRunOutput,
} from "../../../packages/contracts/src/index.ts";
import { PlainFolderPort } from "../../../packages/ports/src/fs/index.ts";
import { PreSendSecretScanner } from "../../../packages/secrets/src/index.ts";
import { enforceExpiredIsolatedRetentions, shredSingleIsolatedRun } from "./isolated-cascade.ts";
import { revealExecutedIsolatedRun } from "./isolated-reveal.ts";
import { canonicalJson, executeIsolatedRun, scrubIsolatedText } from "./isolated-runner.ts";
import {
  isUnrestrictedHuman,
  parseJsonBody,
  resolveAuthorizedSpaceId,
} from "./route-helpers.ts";
import type { DaemonRouterDeps, DaemonVariables } from "./routes.ts";
import { isSpaceCompartmentShredded } from "./runtime-basis.ts";
import { getPatternOnlySecretScanner } from "./runtime-tools.ts";
import { DAEMON_PORT_ID, type DaemonAuthContext } from "./types.ts";

const MAX_ARTIFACT_CHARS = 500_000;

async function parseOptionalJsonBody<T extends z.ZodType>(
  req: Request,
  schema: T,
): Promise<{ ok: true; data: z.infer<T> } | { ok: false; error: string }> {
  const rawText = await req.text();
  if (!rawText.trim()) {
    const parsed = schema.safeParse({});
    return parsed.success
      ? { ok: true, data: parsed.data }
      : { ok: false, error: `ValidationError: ${parsed.error.issues[0]?.message ?? "invalid"}` };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(rawText);
  } catch {
    return { ok: false, error: "InvalidJsonBody" };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` };
  }
  return { ok: true, data: parsed.data };
}

function mapFsReadErrorStatus(message: string): { status: 400 | 403 | 404 | 503; error: string } {
  if (message.includes("KekUnavailable") || message.includes("LeaseExpired") || message.includes("ClockRollbackTrap")) {
    return { status: 503, error: message };
  }
  if (
    message.includes("PathOutsideMount") ||
    message.includes("PathTraversalDenied") ||
    message.includes("SensitivePathDenied") ||
    message.includes("SymlinkEscapeDenied") ||
    message.includes("HardlinkDenied")
  ) {
    return { status: 403, error: message };
  }
  if (message.includes("FileNotFound")) return { status: 404, error: message };
  return { status: 400, error: message };
}

function authorizeRunAccess(
  auth: DaemonAuthContext,
  runSpaceId: string | null,
): { ok: true } | { ok: false; status: 403; error: string } {
  if (runSpaceId === null) {
    if (!isUnrestrictedHuman(auth)) {
      return { ok: false, status: 403, error: "SovereignGateDenied: unscoped isolated runs require unrestricted human authority" };
    }
    return { ok: true };
  }
  const scope = resolveAuthorizedSpaceId(auth, runSpaceId);
  return scope.ok ? { ok: true } : scope;
}

function collectMountedPathPrefixes(mountedFolders: readonly string[]): string[] {
  const prefixes: string[] = [];
  for (const folder of mountedFolders) {
    prefixes.push(folder);
    const resolved = path.resolve(folder);
    prefixes.push(resolved);
    try {
      prefixes.push(fs.realpathSync(resolved));
    } catch {
      // Ignore nonexistent mounted folder
    }
  }
  return prefixes;
}

function isParentBlocked(deps: DaemonRouterDeps, sourceCompartmentId: string | null, spaceId: string | null): boolean {
  if (sourceCompartmentId) {
    if (
      deps.store.isCompartmentShredded(sourceCompartmentId) ||
      deps.memoryStore.isCompartmentShredded(sourceCompartmentId) ||
      deps.store.getPendingShredCompartment(sourceCompartmentId) !== null
    ) {
      return true;
    }
  }
  if (spaceId) {
    const sp = deps.store.getSpace(spaceId);
    if (sp && isSpaceCompartmentShredded(deps, sp)) return true;
  }
  return false;
}

/**
 * Registers general kernel-backed Clean-Room Isolated Context Execution routes (`/api/isolated-runs/*`).
 */
export function registerIsolatedRunRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: DaemonRouterDeps,
): void {
  // --- Create isolated clean-room run ---
  app.post("/api/isolated-runs", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: creating isolated runs requires human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, CreateIsolatedRunInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;
    if (body.retainInputOnReveal && (body.retainUntilMs == null || body.retainUntilMs <= deps.nowMs())) {
      return c.json({ error: "InvalidRetainUntilMs: retainUntilMs must be in the future" }, 400);
    }

    let spaceId: string | null = null;
    let sourceCompartmentId: string | null = null;
    let folderPort: PlainFolderPort | null = null;
    let extraPathPrefixes: string[] = [];

    if (body.spaceId) {
      const scope = resolveAuthorizedSpaceId(auth, body.spaceId);
      if (!scope.ok) return c.json({ error: scope.error }, scope.status);
      const space = deps.store.getSpace(body.spaceId);
      if (!space) return c.json({ error: "SpaceNotFound" }, 404);
      if (isSpaceCompartmentShredded(deps, space)) {
        return c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410);
      }
      if (space.lifecycleState === "archived") {
        return c.json({ error: `SpaceArchived: wake space '${space.id}' first` }, 409);
      }
      spaceId = space.id;
      sourceCompartmentId = space.compartmentId;
      extraPathPrefixes = collectMountedPathPrefixes(space.mountedFolders);
      if (body.artifacts.some((a) => a.path !== undefined)) {
        if (space.mountedFolders.length === 0) {
          return c.json({ error: `NoMountedFolders: space '${space.id}' has no mounted folders configured` }, 400);
        }
        folderPort = new PlainFolderPort({
          kernel: deps.kernel,
          spaceId: space.id,
          compartmentId: space.compartmentId,
          mountedFolders: space.mountedFolders,
          secretsDir: deps.kekManager.secretsDir,
          nowMs: deps.nowMs,
        });
      }
    } else if (!isUnrestrictedHuman(auth)) {
      return c.json({ error: "SovereignGateDenied: unscoped isolated runs require unrestricted human authority" }, 403);
    }

    const resolvedArtifacts: Array<{
      slot: string;
      rawContent: string;
      originalLabel: string | null;
      originalPath: string | null;
    }> = [];

    for (let i = 0; i < body.artifacts.length; i++) {
      const art = body.artifacts[i];
      const slot = `artifact_${String(i + 1).padStart(2, "0")}`;
      let rawContent: string;
      if (art.path !== undefined) {
        try {
          const fileRes = folderPort!.readFile(art.path);
          rawContent = fileRes.text;
        } catch (err) {
          const mapped = mapFsReadErrorStatus(err instanceof Error ? err.message : "ReadFileFailed");
          return c.json({ error: mapped.error }, mapped.status);
        }
        if (rawContent.length === 0) {
          return c.json({ error: `EmptyArtifactContent: '${art.path}' is empty` }, 400);
        }
        if (rawContent.length > MAX_ARTIFACT_CHARS) {
          return c.json({ error: `ArtifactTooLarge: '${art.path}' exceeds ${MAX_ARTIFACT_CHARS} characters` }, 400);
        }
      } else {
        rawContent = art.content!;
      }
      resolvedArtifacts.push({
        slot,
        rawContent,
        originalLabel: art.label ?? null,
        originalPath: art.path ?? null,
      });
    }

    // Pre-create secret scan across ALL raw artifact contents, instruction, labels & subjectLabel BEFORE creating run!
    // Uses ONLY global (`spaceId === null`) Vault secrets for unrestricted human (zero cross-space interference).
    let scannerToUse = getPatternOnlySecretScanner();
    if (isUnrestrictedHuman(auth)) {
      const globalScanner = new PreSendSecretScanner();
      globalScanner.setKnownSecrets(deps.vault.exportActiveRedactionEntries({ spaceId: null }));
      scannerToUse = globalScanner;
    }
    const scanSample = [
      body.instruction,
      body.subjectLabel ?? "",
      ...resolvedArtifacts.map((a) => `${a.originalLabel ?? ""}\n${a.rawContent}`),
    ].join("\n");
    const scanRes = scannerToUse.scan(scanSample);
    if (!scanRes.clean) {
      deps.store.emitEvent({
        type: "secret.scan_blocked",
        spaceId,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: {
          source: "isolated_run.create",
          findingCount: scanRes.findings.length,
          kinds: scanRes.findings.map((f) => f.kind),
        },
      });
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
    }

    const mask = IsolationMaskConfigSchema.parse(body.mask ?? {});
    const scrubOpts = extraPathPrefixes.length > 0 ? { extraPathPrefixes } : undefined;
    const scrubbedInstruction = scrubIsolatedText(body.instruction, mask, scrubOpts);
    const sealedInput = {
      instruction: scrubbedInstruction,
      artifacts: resolvedArtifacts.map((a) => ({
        slot: a.slot,
        content: scrubIsolatedText(a.rawContent, mask, scrubOpts),
      })),
    };
    const manifest: IsolatedRunManifest = IsolatedRunManifestSchema.parse({
      subjectLabel: body.subjectLabel ?? null,
      artifacts: resolvedArtifacts.map((a) => ({
        slot: a.slot,
        originalLabel: a.originalLabel,
        originalPath: a.originalPath,
      })),
    });

    const runId = `iso_${crypto.randomUUID()}`;
    const isolatedCompartmentId = `cmp_isolated_${runId}`;
    const inputRecordId = `iso_in_${runId}`;
    const manifestRecordId = `iso_mf_${runId}`;
    const authorityEpoch = deps.kernel.getAuthorityEpoch();

    try {
      deps.kekManager.ensureCompartmentKek(deps.kernel, isolatedCompartmentId);
      deps.kernel.appendRecord({
        id: inputRecordId,
        compartment: isolatedCompartmentId,
        worldScope: "real",
        modality: "Is",
        provenance: "stated",
        portId: DAEMON_PORT_ID,
        plaintext: canonicalJson(sealedInput),
        sensitive: true,
        indexInFts: false,
      });
      deps.store.trackCompartmentRecord(isolatedCompartmentId, inputRecordId);

      deps.kernel.appendRecord({
        id: manifestRecordId,
        compartment: isolatedCompartmentId,
        worldScope: "real",
        modality: "Is",
        provenance: "stated",
        portId: DAEMON_PORT_ID,
        plaintext: canonicalJson(manifest),
        sensitive: true,
        indexInFts: false,
      });
      deps.store.trackCompartmentRecord(isolatedCompartmentId, manifestRecordId);

      const run = deps.store.isolated.createRun({
        id: runId,
        spaceId,
        sourceCompartmentId,
        isolatedCompartmentId,
        recipeTag: body.recipeTag ?? null,
        sealBeforeReveal: mask.sealBeforeReveal,
        retainInputOnReveal: body.retainInputOnReveal,
        retainUntilMs: body.retainInputOnReveal ? (body.retainUntilMs ?? null) : null,
        inputRecordId,
        manifestRecordId,
        authorityEpoch,
        artifactCount: resolvedArtifacts.length,
      });
      return c.json({ run }, 201);
    } catch (err) {
      // Fail-closed cleanup if persisting metadata failed after Ring-0 record creation.
      try {
        if (deps.kernel.getHoldShredState(inputRecordId)) deps.kernel.shredRecord(inputRecordId, { skipVacuum: true });
        if (deps.kernel.getHoldShredState(manifestRecordId)) deps.kernel.shredRecord(manifestRecordId, { skipVacuum: false });
        deps.kekManager.deleteCompartmentKek(isolatedCompartmentId, deps.kernel);
        deps.store.clearCompartmentRecords(isolatedCompartmentId);
      } catch {
        // Best-effort rollback
      }
      const msg = err instanceof Error ? err.message : "CreateIsolatedRunFailed";
      if (msg.includes("ClockRollbackTrap")) return c.json({ error: "ClockRollbackTrap" }, 503);
      return c.json({ error: "CreateIsolatedRunFailed" }, 400);
    }
  });

  const enforceExpired = () =>
    enforceExpiredIsolatedRetentions({
      kernel: deps.kernel,
      kekManager: deps.kekManager,
      store: deps.store,
      activeIsolatedRunAborts: deps.activeIsolatedRunAborts,
      nowMs: deps.nowMs,
    });

  // --- List isolated runs (human-only; strictly zero plaintext) ---
  app.get("/api/isolated-runs", (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: listing isolated runs requires human authority" }, 403);
    }
    enforceExpired();
    const rawSpaceId = c.req.query("spaceId");
    if (isUnrestrictedHuman(auth)) {
      return c.json({ runs: deps.store.isolated.listRuns(rawSpaceId ? { spaceId: rawSpaceId } : undefined) });
    }
    const scope = resolveAuthorizedSpaceId(auth, rawSpaceId || undefined);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    if (!scope.spaceId) return c.json({ runs: [] });
    return c.json({ runs: deps.store.isolated.listRuns({ spaceId: scope.spaceId }) });
  });

  // --- Inspect isolated run (human-only; output ONLY after executed/revealed; NEVER returns manifest; 410 if shredded/pending) ---
  app.get("/api/isolated-runs/:id", (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: inspecting isolated runs requires human authority" }, 403);
    }
    const runId = c.req.param("id");
    if (!IdSchema.safeParse(runId).success) return c.json({ error: "InvalidIsolatedRunId" }, 400);
    enforceExpired();
    const run = deps.store.isolated.getRun(runId);
    if (!run) return c.json({ error: "IsolatedRunNotFound" }, 404);
    const authz = authorizeRunAccess(auth, run.spaceId);
    if (!authz.ok) return c.json({ error: authz.error }, authz.status);

    if (
      run.status === "shredded" ||
      run.status === "shred_pending" ||
      deps.store.isCompartmentShredded(run.isolatedCompartmentId) ||
      deps.store.getPendingShredCompartment(run.isolatedCompartmentId) !== null
    ) {
      return c.json({ error: "IsolatedRunShredded" }, 410);
    }
    if (isParentBlocked(deps, run.sourceCompartmentId, run.spaceId)) {
      return c.json({ error: "ParentCompartmentShredded" }, 410);
    }

    let output: IsolatedRunOutput | null = null;
    if ((run.status === "executed" || run.status === "revealed") && run.outputRecordId) {
      const outState = deps.kernel.getHoldShredState(run.outputRecordId);
      if (outState === "Shredded" || outState === "ShredCommitted") {
        return c.json({ error: "IsolatedRunShredded" }, 410);
      }
      if (outState !== "Active") {
        return c.json({ error: "HoldRestricted" }, 403);
      }
      try {
        const plain = deps.kernel.readPlaintext(run.outputRecordId, run.isolatedCompartmentId);
        output = IsolatedRunOutputSchema.parse(JSON.parse(plain));
      } catch (err) {
        const msg = err instanceof Error ? err.message : "";
        if (msg.includes("Shredded")) return c.json({ error: "IsolatedRunShredded" }, 410);
        if (msg.includes("HoldRestricted")) return c.json({ error: "HoldRestricted" }, 403);
        return c.json({ error: "ReadIsolatedOutputFailed" }, 503);
      }
    }

    return c.json({ run, output });
  });

  // --- Execute isolated clean-room run (human-gated; Space-scoped human allowed for own Space) ---
  app.post("/api/isolated-runs/:id/execute", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: executing isolated runs requires human authority" }, 403);
    }
    const runId = c.req.param("id");
    if (!IdSchema.safeParse(runId).success) return c.json({ error: "InvalidIsolatedRunId" }, 400);
    const existing = deps.store.isolated.getRun(runId);
    if (!existing) return c.json({ error: "IsolatedRunNotFound" }, 404);
    const authz = authorizeRunAccess(auth, existing.spaceId);
    if (!authz.ok) return c.json({ error: authz.error }, authz.status);
    const parsed = await parseOptionalJsonBody(c.req.raw, ExecuteIsolatedRunInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    const outcome = await executeIsolatedRun(deps, { runId, input: parsed.data, auth });
    if (!outcome.ok) return c.json(outcome.body, outcome.status);
    if (!outcome.run.sealBeforeReveal) {
      const revealed = revealExecutedIsolatedRun(deps, outcome.run);
      if (!revealed.ok) return c.json(revealed.body, revealed.status);
      return c.json(
        {
          run: revealed.run,
          output: revealed.output,
          manifest: revealed.manifest,
          inputShredded: revealed.inputShredded,
          manifestShredded: revealed.manifestShredded,
        },
        200,
      );
    }
    return c.json({ run: outcome.run, output: outcome.output }, 200);
  });

  // --- Reveal sealed run manifest & output (human-gated; ONLY when status === 'executed') ---
  app.post("/api/isolated-runs/:id/reveal", (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: revealing isolated runs requires human authority" }, 403);
    }
    const runId = c.req.param("id");
    if (!IdSchema.safeParse(runId).success) return c.json({ error: "InvalidIsolatedRunId" }, 400);
    enforceExpired();
    const run = deps.store.isolated.getRun(runId);
    if (!run) return c.json({ error: "IsolatedRunNotFound" }, 404);
    const authz = authorizeRunAccess(auth, run.spaceId);
    if (!authz.ok) return c.json({ error: authz.error }, authz.status);

    const revealed = revealExecutedIsolatedRun(deps, run);
    if (!revealed.ok) return c.json(revealed.body, revealed.status);
    return c.json(
      {
        run: revealed.run,
        output: revealed.output,
        manifest: revealed.manifest,
        inputShredded: revealed.inputShredded,
        manifestShredded: revealed.manifestShredded,
      },
      200,
    );
  });

  // --- Explicitly crypto-shred isolated run ---
  app.post("/api/isolated-runs/:id/shred", (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: shredding isolated runs requires human authority" }, 403);
    }
    const runId = c.req.param("id");
    if (!IdSchema.safeParse(runId).success) return c.json({ error: "InvalidIsolatedRunId" }, 400);
    const run = deps.store.isolated.getRun(runId);
    if (!run) return c.json({ error: "IsolatedRunNotFound" }, 404);
    const authz = authorizeRunAccess(auth, run.spaceId);
    if (!authz.ok) return c.json({ error: authz.error }, authz.status);

    const outcome = shredSingleIsolatedRun(
      {
        kernel: deps.kernel,
        kekManager: deps.kekManager,
        store: deps.store,
        activeIsolatedRunAborts: deps.activeIsolatedRunAborts,
      },
      run.id,
      { emitEvent: true },
    );
    if (!outcome) return c.json({ error: "IsolatedRunNotFound" }, 404);
    return c.json({ ...outcome, run: deps.store.isolated.getRun(run.id) }, 200);
  });
}
