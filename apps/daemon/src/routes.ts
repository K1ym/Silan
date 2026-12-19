import { Hono } from "hono";
import type {
  CognitiveRuntime,
  CommitmentStore,
  DeliberationSearchStore,
  FolderSnapshotProvider,
  LivingSynthesisStore,
  MarginNoteStore,
  PreferenceRecorder,
  TensionCardStore,
} from "../../../packages/cognition/src/index.ts";
import {
  CreateDeliberationInputSchema,
  CreateMandateInputSchema,
  CreateSpaceInputSchema,
  FlipDeliberationInputSchema,
  FlipMandateInputSchema,
  SpendBudgetConfigSchema,
  SpendRecordSchema,
  UpdateSpaceInputSchema,
} from "../../../packages/contracts/src/index.ts";
import type { Microkernel } from "../../../packages/kernel/src/index.ts";
import { IncompletePurgeError, type MemoryProjectionStore } from "../../../packages/memory/src/index.ts";
import type { NoteStore } from "../../../packages/notes/src/index.ts";
import type { AudioMemoPort } from "../../../packages/ports/src/audio/index.ts";
import type { WebClipperPort } from "../../../packages/ports/src/clipper/index.ts";
import type { ImeAuthContext, ImeEventInbox, ImePairingService } from "../../../packages/ports/src/ime/index.ts";
import type { ModelPort } from "../../../packages/ports/src/model/index.ts";
import type {
  CredentialVault,
  KekManager,
  OutputRedactor,
  PreSendSecretScanner,
} from "../../../packages/secrets/src/index.ts";
import {
  executeCompartmentShred,
  inspectRing0CompartmentRecords,
  isBusyPurgeError,
  isReservedCompartmentId,
  isUnrestrictedHuman,
  parseJsonBody,
  resolveAuthorizedSpaceId,
  type CognitionPurgeCounters,
} from "./route-helpers.ts";
import { hasActiveChildIsolatedHolds } from "./isolated-cascade.ts";
import { registerIsolatedRunRoutes } from "./routes-isolated.ts";
import { registerPrivacyAndBackupRoutes } from "./routes-backup.ts";
import { registerBotRoutes } from "./routes-bots.ts";
import { registerWorkstreamDriftRoutes } from "./routes-workstreams-drift.ts";
import { registerCognitionV03Routes } from "./routes-cognition-v03.ts";
import { registerCognitionRoutes } from "./routes-cognition.ts";
import { registerDailyRoutes } from "./routes-daily.ts";
import { registerFileRoutes } from "./routes-files.ts";
import { isImeApiPath, registerImeOAuthRoutes, registerImeRoutes } from "./routes-ime.ts";
import { registerLineageRoutes } from "./routes-lineage.ts";
import { registerMemoryConsolidationRoutes } from "./routes-memory-consolidation.ts";
import { registerMemoryRoutes } from "./routes-memory.ts";
import { registerNoteRoutes } from "./routes-notes.ts";
import { registerRuntimeRoutes } from "./routes-runtime.ts";
import { isSpaceCompartmentShredded } from "./runtime-basis.ts";
import { registerSecurityRoutes } from "./routes-security.ts";
import { registerSovereigntyRoutes } from "./routes-sovereignty.ts";
import type { DaemonStore } from "./store.ts";
import type {
  DaemonAuthContext,
  DaemonAuthenticator,
  DaemonAuthRequest,
  DaemonDefaultModelConfig,
  DaemonStartupReport,
} from "./types.ts";

const NON_CANONICAL_PATH_RX = /(?:\/\/|\\|%2e|%2f|%5c|%00|\/\.\.?(?:\/|$))/i;

export interface DaemonVariables {
  auth: DaemonAuthContext;
  imeAuth?: ImeAuthContext;
}

export interface DaemonRouterDeps {
  dataDir: string;
  kernel: Microkernel;
  kekManager: KekManager;
  vault: CredentialVault;
  getRedactorForAuth: (auth: DaemonAuthContext) => OutputRedactor;
  redactor: OutputRedactor;
  scanner: PreSendSecretScanner;
  store: DaemonStore;
  memoryStore: MemoryProjectionStore;
  noteStore: NoteStore;
  commitmentStore: CommitmentStore;
  marginNoteStore: MarginNoteStore;
  deliberationSearchStore: DeliberationSearchStore;
  preferenceRecorder: PreferenceRecorder<DaemonAuthRequest>;
  synthesisStore: LivingSynthesisStore;
  tensionStore: TensionCardStore;
  cognitiveRuntime: CognitiveRuntime;
  imePairing: ImePairingService;
  imeInbox: ImeEventInbox;
  clipperPort: WebClipperPort;
  audioPort: AudioMemoPort;
  folderSnapshotProvider: FolderSnapshotProvider;
  modelPort: ModelPort;
  hasInjectedModels: boolean;
  defaultModel?: DaemonDefaultModelConfig;
  purgeCountersRef: CognitionPurgeCounters;
  activeIsolatedRunAborts: Map<string, AbortController>;
  authenticator: DaemonAuthenticator;
  startupReport: DaemonStartupReport;
  syncRedactor: () => void;
  nowMs: () => number;
}

export function createDaemonRouter(deps: DaemonRouterDeps): Hono<{ Variables: DaemonVariables }> {
  const app = new Hono<{ Variables: DaemonVariables }>();

  app.onError((_err, c) => {
    return c.json({ error: "InternalServerError" }, 500);
  });

  // Fail closed on any non-canonical / traversal pathname before routing or auth dispatch.
  app.use("*", async (c, next) => {
    const rawPathname = new URL(c.req.url).pathname;
    if (NON_CANONICAL_PATH_RX.test(rawPathname)) {
      return c.json({ error: "BadRequest: non-canonical path rejected" }, 400);
    }
    await next();
  });

  app.get("/health", (c) => {
    return c.json({
      ok: true,
      status: "ready",
      version: "0.4.0-waveB-backend",
      chainValid: deps.startupReport.chainValid,
      startupPhases: deps.startupReport.phases,
      reconciledCount: deps.startupReport.reconciledEffects.length,
    });
  });

  // Public RFC 9449 DPoP OAuth token exchange & rolling renewal (mounted OUTSIDE admin `/api/*`).
  registerImeOAuthRoutes(app, deps);

  app.use("/api/*", async (c, next) => {
    // Strictly isolate `/api/ime/*` onto its dedicated ES256 DPoP middleware (never sets admin `auth`).
    if (isImeApiPath(c.req.path)) {
      await next();
      return;
    }

    // Defense-in-depth: an IME DPoP Authorization header can NEVER access any non-IME `/api/*` endpoint.
    const rawAuthHeader = (c.req.header("authorization") ?? "").trim();
    if (/^dpop\s+/i.test(rawAuthHeader)) {
      return c.json({ error: "ImeTokenNotPermittedOnAdminApi" }, 401);
    }

    const auth = await deps.authenticator({
      authorization: c.req.header("authorization"),
      tokenHeader: c.req.header("x-silan-token"),
      url: new URL(c.req.url),
      method: c.req.method,
    });
    if (!auth.ok) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    c.set("auth", auth);
    await next();

    // Scope-isolated response redaction: never run another space's or global vault secrets
    // as a redaction oracle against non-human or space-bound callers' echoed inputs.
    const isIsoPath = c.req.path === "/api/isolated-runs" || c.req.path.startsWith("/api/isolated-runs/");
    const scopedRedactor = deps.getRedactorForAuth(isIsoPath && isUnrestrictedHuman(auth) ? { ...auth, spaceId: null } : auth);
    if (scopedRedactor.size() > 0 && c.res && c.res.body) {
      const contentType = c.res.headers.get("content-type") ?? "";
      if (contentType.includes("text/event-stream")) {
        const dec = new TextDecoder();
        const enc = new TextEncoder();
        let carry = "";
        const redactedStream = c.res.body.pipeThrough(
          new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, controller) {
              carry += dec.decode(chunk, { stream: true });
              const res = scopedRedactor.redactSafeStreamingPrefix(carry);
              carry = res.remainder;
              if (res.emitted) controller.enqueue(enc.encode(res.emitted));
            },
            flush(controller) {
              carry += dec.decode();
              if (carry) controller.enqueue(enc.encode(scopedRedactor.redactText(carry)));
            },
          }),
        );
        const headers = new Headers(c.res.headers);
        headers.delete("content-length");
        c.res = new Response(redactedStream, { status: c.res.status, headers });
      } else if (contentType.includes("json") || contentType.startsWith("text/")) {
        const rawText = await c.res.text();
        const safeText = scopedRedactor.redactText(rawText);
        const headers = new Headers(c.res.headers);
        headers.delete("content-length");
        c.res = new Response(safeText, { status: c.res.status, headers });
      }
    }
  });

  // --- Events catch-up ---
  app.get("/api/events", (c) => {
    const auth = c.get("auth");
    const rawAfter = c.req.query("afterCursor") ?? "0";
    const rawLimit = c.req.query("limit") ?? "100";
    if (!/^\d+$/.test(rawAfter) || !/^\d+$/.test(rawLimit)) {
      return c.json({ error: "InvalidQuery: afterCursor and limit must be non-negative integers" }, 400);
    }
    const afterNum = Number(rawAfter);
    const limitNum = Number(rawLimit);
    if (!Number.isSafeInteger(afterNum) || !Number.isSafeInteger(limitNum)) {
      return c.json({ error: "InvalidQuery: cursor/limit out of safe integer range" }, 400);
    }
    if (!auth.isHuman && auth.spaceId === undefined) {
      return c.json({ error: "SovereignGateDenied: non-human principal lacks bound spaceId" }, 403);
    }
    const batch = deps.store.getEventsAfter(afterNum, limitNum);
    if (isUnrestrictedHuman(auth)) {
      return c.json(batch);
    }
    const allowedSpace = auth.spaceId ?? null;
    return c.json({
      ...batch,
      events: batch.events.filter((e) => e.spaceId === allowedSpace && (auth.isHuman || !e.type.startsWith("isolated_run."))),
    });
  });

  // --- Spaces CRUD ---
  app.post("/api/spaces", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: space creation requires unrestricted human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, CreateSpaceInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    if (parsed.data.compartmentId === "cmp_global") {
      return c.json({ error: "ReservedCompartmentId: 'cmp_global' is reserved for unscoped global memory" }, 403);
    }
    const targetCompartmentId =
      parsed.data.compartmentId ??
      (parsed.data.id ? (parsed.data.id === "global" ? "cmp_space_global" : `cmp_${parsed.data.id}`) : null);
    if (targetCompartmentId) {
      if (isReservedCompartmentId(targetCompartmentId)) {
        return c.json({ error: `ReservedCompartmentId: '${targetCompartmentId}' is reserved` }, 403);
      }
      if (
        deps.memoryStore.isCompartmentShredded(targetCompartmentId) ||
        deps.store.isCompartmentShredded(targetCompartmentId) ||
        deps.store.getPendingShredCompartment(targetCompartmentId) !== null
      ) {
        return c.json(
          {
            error: `CompartmentAlreadyShredded: compartment '${targetCompartmentId}' was crypto-shredded and cannot be reused`,
          },
          409,
        );
      }
      if (deps.store.bots.getBotByCompartment(targetCompartmentId)) {
        return c.json({ error: "CompartmentInUseByBot: cannot bind a Space to a Bot-owned compartment" }, 409);
      }
      const cognitionDb = deps.memoryStore.getDatabase();
      const existingGlobalEntry = cognitionDb
        .prepare(`SELECT 1 FROM memory_entries WHERE compartment_id = ? AND space_id IS NULL LIMIT 1`)
        .get(targetCompartmentId);
      const existingGlobalSup = cognitionDb
        .prepare(`SELECT 1 FROM memory_suppressions WHERE compartment_id = ? AND space_id IS NULL LIMIT 1`)
        .get(targetCompartmentId);
      if (existingGlobalEntry !== undefined || existingGlobalSup !== undefined) {
        return c.json(
          { error: "CompartmentInUseByGlobalMemory: cannot bind a Space to a compartment holding unscoped global memory" },
          409,
        );
      }
    }
    try {
      const space = deps.store.createSpace(parsed.data, deps.kernel.getAuthorityEpoch());
      deps.kekManager.ensureCompartmentKek(deps.kernel, space.compartmentId);
      return c.json({ space }, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("ReservedCompartmentId")) return c.json({ error: "ReservedCompartmentId" }, 403);
      if (msg.includes("UNIQUE")) return c.json({ error: "SpaceAlreadyExists" }, 409);
      return c.json({ error: "CreateSpaceFailed" }, 400);
    }
  });

  app.get("/api/spaces", (c) => {
    const auth = c.get("auth");
    const includeArchived = c.req.query("includeArchived") === "true";
    if (isUnrestrictedHuman(auth)) {
      return c.json({ spaces: deps.store.listSpaces({ includeArchived }) });
    }
    if (!auth.spaceId) {
      return c.json({ error: "SovereignGateDenied: principal lacks bound spaceId" }, 403);
    }
    const owned = deps.store.getSpace(auth.spaceId);
    if (!owned || (!includeArchived && owned.lifecycleState === "archived")) return c.json({ spaces: [] });
    return c.json({ spaces: [owned] });
  });

  app.get("/api/spaces/:id", (c) => {
    const auth = c.get("auth");
    const targetId = c.req.param("id");
    const check = resolveAuthorizedSpaceId(auth, targetId);
    if (!check.ok) return c.json({ error: check.error }, check.status);
    const space = deps.store.getSpace(targetId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    return c.json({ space });
  });

  app.patch("/api/spaces/:id", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: space mutation requires human authority" }, 403);
    }
    const targetId = c.req.param("id");
    const check = resolveAuthorizedSpaceId(auth, targetId);
    if (!check.ok) return c.json({ error: check.error }, check.status);
    const existing = deps.store.getSpace(targetId);
    if (!existing) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, existing)) {
      return c.json({ error: `CompartmentShredded: space '${existing.id}' was crypto-shredded` }, 410);
    }
    const parsed = await parseJsonBody(c.req.raw, UpdateSpaceInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const updated = deps.store.updateSpace(targetId, parsed.data, deps.kernel.getAuthorityEpoch());
    if (!updated) return c.json({ error: "SpaceNotFound" }, 404);
    return c.json({ space: updated });
  });

  app.delete("/api/spaces/:id", (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: space deletion requires human authority" }, 403);
    }
    const targetId = c.req.param("id");
    const check = resolveAuthorizedSpaceId(auth, targetId);
    if (!check.ok) return c.json({ error: check.error }, check.status);
    const existing = deps.store.getSpace(targetId);
    if (!existing) return c.json({ error: "SpaceNotFound" }, 404);
    // Fail closed BEFORE any destructive purge when Ring-0 holds exist on this compartment.
    const heldRecords = inspectRing0CompartmentRecords(deps.kernel.dbPath, existing.compartmentId).filter((r) => r.activeHolds > 0);
    const heldChildren = hasActiveChildIsolatedHolds(deps.kernel.dbPath, deps.store, existing.compartmentId);
    if (heldRecords.length > 0 || heldChildren.length > 0) {
      return c.json({ error: "SpaceHasActiveLegalHold", heldRecordIds: heldRecords.map((r) => r.id), heldChildren }, 409);
    }
    let shredOutcome;
    try {
      shredOutcome = executeCompartmentShred({
        kernel: deps.kernel,
        kekManager: deps.kekManager,
        vault: deps.vault,
        store: deps.store,
        memoryStore: deps.memoryStore,
        cognitiveRuntime: deps.cognitiveRuntime,
        imeInbox: deps.imeInbox,
        clipperPort: deps.clipperPort,
        purgeCountersRef: deps.purgeCountersRef,
        compartmentId: existing.compartmentId,
        activeIsolatedRunAborts: deps.activeIsolatedRunAborts,
      });
    } catch (err) {
      if (isBusyPurgeError(err)) {
        return c.json({ error: err instanceof Error ? err.message : "IncompletePurgeError" }, 503);
      }
      return c.json({ error: err instanceof Error ? err.message : "CompartmentShredFailed" }, 500);
    }
    if (shredOutcome.pendingHoldRecordIds.length > 0 || (shredOutcome.pendingChildren?.length ?? 0) > 0) {
      return c.json({ error: "SpaceHasActiveLegalHold", shred: shredOutcome }, 409);
    }
    const deleted = deps.store.deleteSpace(targetId, deps.kernel.getAuthorityEpoch());
    if (!deleted) return c.json({ error: "SpaceNotFound" }, 404);
    return c.json({ deleted: true, space: deleted, shred: shredOutcome });
  });

  // --- Mandates ---
  app.post("/api/mandates", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: mandate creation requires human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, CreateMandateInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const scope = resolveAuthorizedSpaceId(auth, parsed.data.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const targetSpace = deps.store.getSpace(parsed.data.spaceId);
    if (!targetSpace) {
      return c.json({ error: "SpaceNotFound" }, 404);
    }
    if (isSpaceCompartmentShredded(deps, targetSpace)) {
      return c.json({ error: `CompartmentShredded: compartment '${targetSpace.compartmentId}' was crypto-shredded` }, 410);
    }
    try {
      const mandate = deps.store.createMandate(parsed.data, deps.kernel.getAuthorityEpoch());
      return c.json({ mandate }, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("CrossSpaceLinkDenied")) return c.json({ error: "CrossSpaceLinkDenied" }, 403);
      if (msg.includes("UNIQUE")) return c.json({ error: "MandateAlreadyExists" }, 409);
      return c.json({ error: "CreateMandateFailed" }, 400);
    }
  });

  app.get("/api/mandates", (c) => {
    const auth = c.get("auth");
    const rawSpaceId = c.req.query("spaceId");
    if (isUnrestrictedHuman(auth)) {
      return c.json({ mandates: deps.store.listMandates(rawSpaceId || undefined) });
    }
    const scope = resolveAuthorizedSpaceId(auth, rawSpaceId || undefined);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    if (!scope.spaceId) return c.json({ mandates: [] });
    return c.json({ mandates: deps.store.listMandates(scope.spaceId) });
  });

  app.get("/api/mandates/:id", (c) => {
    const mandate = deps.store.getMandate(c.req.param("id"));
    if (!mandate) return c.json({ error: "MandateNotFound" }, 404);
    const scope = resolveAuthorizedSpaceId(c.get("auth"), mandate.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    return c.json({ mandate });
  });

  app.post("/api/mandates/:id/flip", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: mandate flip requires human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, FlipMandateInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const existing = deps.store.getMandate(c.req.param("id"));
    if (!existing) return c.json({ error: "MandateNotFound" }, 404);
    const scope = resolveAuthorizedSpaceId(auth, existing.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);

    const previousEpoch = deps.kernel.getAuthorityEpoch();
    const authorityEpoch = deps.kernel.bumpAuthorityEpoch(true);
    const flipped = deps.store.flipMandate(existing.id, parsed.data, authorityEpoch);
    return c.json({ mandate: flipped, previousEpoch, authorityEpoch });
  });

  // --- Deliberations ---
  app.post("/api/deliberations", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: deliberation creation requires human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, CreateDeliberationInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const scope = resolveAuthorizedSpaceId(auth, parsed.data.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const targetSpace = deps.store.getSpace(parsed.data.spaceId);
    if (!targetSpace) {
      return c.json({ error: "SpaceNotFound" }, 404);
    }
    if (isSpaceCompartmentShredded(deps, targetSpace)) {
      return c.json({ error: `CompartmentShredded: compartment '${targetSpace.compartmentId}' was crypto-shredded` }, 410);
    }
    if (parsed.data.flipConditions.some((fc) => fc.triggered)) {
      return c.json({ error: "ValidationError: new deliberation flipConditions cannot be pre-triggered" }, 400);
    }
    try {
      const deliberation = deps.store.createDeliberation(parsed.data, deps.kernel.getAuthorityEpoch());
      deps.deliberationSearchStore.indexDeliberation(deliberation, targetSpace.compartmentId);
      return c.json({ deliberation }, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("CrossSpaceLinkDenied")) return c.json({ error: "CrossSpaceLinkDenied" }, 403);
      if (msg.includes("UNIQUE")) return c.json({ error: "DeliberationAlreadyExists" }, 409);
      return c.json({ error: "CreateDeliberationFailed" }, 400);
    }
  });

  app.get("/api/deliberations", (c) => {
    const auth = c.get("auth");
    const rawSpaceId = c.req.query("spaceId");
    if (isUnrestrictedHuman(auth)) {
      return c.json({ deliberations: deps.store.listDeliberations(rawSpaceId || undefined) });
    }
    const scope = resolveAuthorizedSpaceId(auth, rawSpaceId || undefined);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    if (!scope.spaceId) return c.json({ deliberations: [] });
    return c.json({ deliberations: deps.store.listDeliberations(scope.spaceId) });
  });

  app.get("/api/deliberations/:id", (c) => {
    const dlb = deps.store.getDeliberation(c.req.param("id"));
    if (!dlb) return c.json({ error: "DeliberationNotFound" }, 404);
    const scope = resolveAuthorizedSpaceId(c.get("auth"), dlb.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    return c.json({ deliberation: dlb });
  });

  app.post("/api/deliberations/:id/flip", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: deliberation flip requires human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, FlipDeliberationInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const existing = deps.store.getDeliberation(c.req.param("id"));
    if (!existing) return c.json({ error: "DeliberationNotFound" }, 404);
    const scope = resolveAuthorizedSpaceId(auth, existing.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    if (!existing.flipConditions.some((fc) => fc.id === parsed.data.flipConditionId)) {
      return c.json({ error: "FlipConditionNotFound" }, 404);
    }
    if (existing.status !== "active") {
      return c.json({ error: "DeliberationAlreadyFlipped" }, 409);
    }

    const previousEpoch = deps.kernel.getAuthorityEpoch();
    const authorityEpoch = deps.kernel.bumpAuthorityEpoch(true);
    const flipped = deps.store.flipDeliberation(existing.id, parsed.data, authorityEpoch);
    if (!flipped) {
      return c.json({ error: "DeliberationAlreadyFlipped" }, 409);
    }
    const space = deps.store.getSpace(existing.spaceId);
    if (space) {
      deps.deliberationSearchStore.indexDeliberation(flipped.deliberation, space.compartmentId);
    }
    return c.json({ ...flipped, previousEpoch, authorityEpoch });
  });

  // --- Spend ledger & budget ---
  app.get("/api/spend", (c) => {
    const auth = c.get("auth");
    const rawSpaceId = c.req.query("spaceId");
    const utcDay = c.req.query("day");
    if (utcDay && !/^\d{4}-\d{2}-\d{2}$/.test(utcDay)) {
      return c.json({ error: "InvalidDay: expected YYYY-MM-DD" }, 400);
    }
    if (isUnrestrictedHuman(auth)) {
      return c.json(deps.store.getSpendSummary({ spaceId: rawSpaceId || undefined, utcDay: utcDay || undefined }));
    }
    const requested = rawSpaceId === undefined ? undefined : rawSpaceId.length > 0 ? rawSpaceId : null;
    const scope = resolveAuthorizedSpaceId(auth, requested);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    return c.json(deps.store.getSpendSummary({ spaceId: scope.spaceId, utcDay: utcDay || undefined, scopedDaily: true, excludeIsolatedRuns: true }));
  });

  app.post("/api/spend", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: spend ledger recording requires unrestricted human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, SpendRecordSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    try {
      const record = deps.store.recordSpend(parsed.data, deps.kernel.getAuthorityEpoch(), { enforceBudget: true });
      return c.json({ record }, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("DailySpendCapExceeded")) return c.json({ error: "DailySpendCapExceeded" }, 402);
      if (msg.includes("TaskSpendCapExceeded")) return c.json({ error: "TaskSpendCapExceeded" }, 402);
      if (msg.includes("UNIQUE")) return c.json({ error: "SpendRecordAlreadyExists" }, 409);
      return c.json({ error: "SpendRecordFailed" }, 400);
    }
  });

  app.put("/api/spend/budget", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: budget cap mutation requires unrestricted human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, SpendBudgetConfigSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const budget = deps.store.setSpendBudget(parsed.data);
    deps.modelPort.setBudget(budget);
    return c.json({ budget });
  });

  registerFileRoutes(app, deps);
  // Register static memory consolidation routes BEFORE parameterized `/api/memory/:id`
  registerMemoryConsolidationRoutes(app, deps);
  registerBotRoutes(app, deps);
  registerWorkstreamDriftRoutes(app, deps);
  registerLineageRoutes(app, deps);
  registerIsolatedRunRoutes(app, deps);
  registerMemoryRoutes(app, deps);
  registerNoteRoutes(app, deps);
  registerDailyRoutes(app, deps);
  registerCognitionRoutes(app, deps);
  registerCognitionV03Routes(app, deps);
  registerRuntimeRoutes(app, deps);
  registerSecurityRoutes(app, deps);
  registerImeRoutes(app, deps);
  registerSovereigntyRoutes(app, deps);
  registerPrivacyAndBackupRoutes(app, deps);
  return app;
}
