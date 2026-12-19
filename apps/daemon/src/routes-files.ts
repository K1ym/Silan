import path from "node:path";
import type { Hono } from "hono";
import { z } from "zod";
import { IdSchema, VerifyHintSchema } from "../../../packages/contracts/src/index.ts";
import { PlainFolderPort } from "../../../packages/ports/src/fs/index.ts";
import { parseJsonBody, resolveAuthorizedSpaceId } from "./route-helpers.ts";
import type { DaemonRouterDeps, DaemonVariables } from "./routes.ts";
import { capturePreChangeFile, recordFileMutationContractDrift } from "./workstream-contracts.ts";

const WriteFileBodySchema = z
  .object({
    path: z.string().min(1).max(4096),
    content: z.string().max(16 * 1024 * 1024),
    effectId: IdSchema.optional(),
    createParents: z.boolean().default(true),
    requireApproval: z.boolean().default(false),
    declaredClass: z.enum(["reversible", "irreversible"]).optional(),
    confirm: z.boolean().default(false),
    sourceWorkstreamId: IdSchema.optional(),
    verifyHint: VerifyHintSchema.nullable().optional(),
  })
  .strict();

const DispatchFileBodySchema = z
  .object({
    effectId: IdSchema,
    content: z.string().max(16 * 1024 * 1024),
    sourceWorkstreamId: IdSchema.optional(),
    verifyHint: VerifyHintSchema.nullable().optional(),
  })
  .strict();

const UndoFileBodySchema = z
  .object({
    effectId: IdSchema,
    undoEffectId: IdSchema.optional(),
    confirm: z.boolean().default(false),
    sourceWorkstreamId: IdSchema.optional(),
    verifyHint: VerifyHintSchema.nullable().optional(),
  })
  .strict();

const UndoDispatchBodySchema = z
  .object({
    effectId: IdSchema,
    undoEffectId: IdSchema,
    sourceWorkstreamId: IdSchema.optional(),
    verifyHint: VerifyHintSchema.nullable().optional(),
  })
  .strict();

function mapFsErrorToStatus(message: string): { status: 400 | 403 | 404 | 409 | 503; error: string } {
  if (
    message.includes("KekUnavailable") ||
    message.includes("LeaseExpired") ||
    message.includes("ClockRollbackTrap")
  ) {
    return { status: 503, error: message };
  }
  if (
    message.includes("PathOutsideMount") ||
    message.includes("PathTraversalDenied") ||
    message.includes("SensitivePathDenied") ||
    message.includes("SymlinkEscapeDenied") ||
    message.includes("HardlinkDenied") ||
    message.includes("CrossCompartmentPreimageDenied") ||
    message.includes("CompartmentMismatch") ||
    message.includes("PreimageAuthFailed")
  ) {
    return { status: 403, error: message };
  }
  if (
    message.includes("FileNotFound") ||
    message.includes("EffectNotFound") ||
    message.includes("PreimageNotFound")
  ) {
    return { status: 404, error: message };
  }
  if (
    message.includes("EffectAlreadyUndone") ||
    message.includes("EffectNotUndoable") ||
    message.includes("DuplicatePreimageEffectId") ||
    message.includes("PreimageRaceDetected") ||
    message.includes("TargetPathMismatch") ||
    message.includes("EffectPreimageMismatch") ||
    message.includes("UndoEffectMismatch") ||
    message.includes("UndoConflictParentDeleted") ||
    message.includes("PayloadHashMismatch") ||
    message.includes("MutexBusy")
  ) {
    return { status: 409, error: message };
  }
  return { status: 400, error: message };
}

function validateSourceWorkstream(
  deps: DaemonRouterDeps,
  spaceId: string,
  sourceWorkstreamId?: string,
): boolean {
  if (!sourceWorkstreamId) return true;
  return deps.store.bots
    .listWorkstreamBindings(spaceId, { includeArchived: true })
    .some((b) => b.id === sourceWorkstreamId);
}

function createPortForSpace(
  deps: DaemonRouterDeps,
  space: { id: string; compartmentId: string; mountedFolders: string[] },
  opts?: { requireActiveKek?: boolean },
): PlainFolderPort {
  if (opts?.requireActiveKek) {
    // Fail closed with KekUnavailable if the space compartment has been crypto-shredded (even after mounts are tombstoned).
    deps.kernel.getActiveKekBuffer(space.compartmentId);
  }
  if (space.mountedFolders.length === 0) {
    throw new Error(`NoMountedFolders: space '${space.id}' has no mounted folders configured`);
  }
  return new PlainFolderPort({
    kernel: deps.kernel,
    spaceId: space.id,
    compartmentId: space.compartmentId,
    mountedFolders: space.mountedFolders,
    secretsDir: deps.kekManager.secretsDir,
    nowMs: deps.nowMs,
  });
}

/**
 * Single-authority live Daemon PlainFolderPort routes (`/api/spaces/:id/files/*`).
 * All external CLI subprocesses route 2PC writes, dispatches, and conflict-safe undos here
 * without ever opening a competing second Ring-0 Microkernel handle.
 */
export function registerFileRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: DaemonRouterDeps,
): void {
  app.get("/api/spaces/:id/files/list", (c) => {
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);

    try {
      const port = createPortForSpace(deps, space);
      const dirArg = c.req.query("path") || undefined;
      if (!dirArg && space.mountedFolders.length >= 2) {
        const canonicalMounts = port.getMountedFolders();
        const mounts = canonicalMounts.map((mountPath, idx) => {
          const scanned = port.scanDirBounded(mountPath, { maxEntries: 100 });
          return {
            mountId: `mnt_${idx}`,
            name: path.basename(mountPath) || mountPath,
            path: mountPath,
            entries: scanned.entries,
            truncated: scanned.truncated,
          };
        });
        return c.json({
          spaceId: space.id,
          dirPath: null,
          entries: [],
          multiMount: true,
          mounts,
        });
      }
      const listed = port.listDir(dirArg);
      return c.json({ spaceId: space.id, ...listed });
    } catch (err) {
      const mapped = mapFsErrorToStatus(err instanceof Error ? err.message : "ListDirFailed");
      return c.json({ error: mapped.error }, mapped.status);
    }
  });

  app.get("/api/spaces/:id/files/read", (c) => {
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);

    const targetPath = c.req.query("path");
    if (!targetPath) return c.json({ error: "MissingQueryPath: query parameter 'path' is required" }, 400);

    try {
      const port = createPortForSpace(deps, space);
      const res = port.readFile(targetPath);
      return c.json({
        spaceId: space.id,
        path: res.path,
        sha256: res.sha256,
        sizeBytes: res.sizeBytes,
        content: res.text,
      });
    } catch (err) {
      const mapped = mapFsErrorToStatus(err instanceof Error ? err.message : "ReadFileFailed");
      return c.json({ error: mapped.error }, mapped.status);
    }
  });

  app.post("/api/spaces/:id/files/write", async (c) => {
    const auth = c.get("auth");
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);

    const parsed = await parseJsonBody(c.req.raw, WriteFileBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    if (parsed.data.confirm && !auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: human confirmation requires human authority" }, 403);
    }
    if (!validateSourceWorkstream(deps, space.id, parsed.data.sourceWorkstreamId)) {
      return c.json({ error: `WorkstreamNotFound: '${parsed.data.sourceWorkstreamId}'` }, 404);
    }

    try {
      const port = createPortForSpace(deps, space, { requireActiveKek: true });
      const preSnapshot = capturePreChangeFile(port, parsed.data.path);
      const declaredClass = parsed.data.requireApproval
        ? "irreversible"
        : (parsed.data.declaredClass ?? "reversible");
      const authorizedByHuman = auth.isHuman === true && parsed.data.confirm === true;
      const res = port.writeFile(parsed.data.path, parsed.data.content, {
        effectId: parsed.data.effectId,
        createParents: parsed.data.createParents,
        declaredClass,
        authorizedByHuman,
      });
      const epoch = deps.kernel.getAuthorityEpoch();
      deps.store.emitEvent({
        type: res.state === "Prepared" ? "effect.prepared" : "effect.dispatched",
        spaceId: space.id,
        entityId: res.effectId,
        authorityEpoch: epoch,
        payload: {
          state: res.state,
          effectiveClass: res.effectiveClass,
          pendingApproval: res.pendingApproval,
          outcomeDetail: res.outcomeDetail ?? null,
        },
      });
      if (res.state === "Confirmed") {
        recordFileMutationContractDrift({
          contractsStore: deps.store.contracts,
          spaceId: space.id,
          authorityEpoch: epoch,
          port,
          targetPath: res.targetPath,
          preSnapshot,
          writtenContent: {
            text: parsed.data.content,
            sha256: res.postHash,
            sizeBytes: Buffer.byteLength(parsed.data.content, "utf8"),
          },
          originalExisted: res.originalExisted,
          sourceWorkstreamId: parsed.data.sourceWorkstreamId ?? null,
          verifyHint: parsed.data.verifyHint ?? null,
        });
      }
      return c.json(res);
    } catch (err) {
      const mapped = mapFsErrorToStatus(err instanceof Error ? err.message : "WriteFileFailed");
      return c.json({ error: mapped.error }, mapped.status);
    }
  });

  app.post("/api/spaces/:id/files/dispatch", async (c) => {
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);

    const parsed = await parseJsonBody(c.req.raw, DispatchFileBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    if (!validateSourceWorkstream(deps, space.id, parsed.data.sourceWorkstreamId)) {
      return c.json({ error: `WorkstreamNotFound: '${parsed.data.sourceWorkstreamId}'` }, 404);
    }

    try {
      const port = createPortForSpace(deps, space, { requireActiveKek: true });
      const preparedEffect = deps.kernel.getEffect(parsed.data.effectId);
      const preTarget =
        preparedEffect && preparedEffect.sink_id === "local_fs" && typeof preparedEffect.target_path === "string"
          ? preparedEffect.target_path
          : null;
      const preSnapshot = capturePreChangeFile(port, preTarget);
      const res = port.dispatchPreparedWrite(parsed.data.effectId, parsed.data.content);
      const epoch = deps.kernel.getAuthorityEpoch();
      deps.store.emitEvent({
        type: "effect.dispatched",
        spaceId: space.id,
        entityId: res.effectId,
        authorityEpoch: epoch,
        payload: { state: res.state, outcomeDetail: res.outcomeDetail ?? null },
      });
      if (res.state === "Confirmed") {
        recordFileMutationContractDrift({
          contractsStore: deps.store.contracts,
          spaceId: space.id,
          authorityEpoch: epoch,
          port,
          targetPath: res.targetPath,
          preSnapshot,
          writtenContent: {
            text: parsed.data.content,
            sha256: res.postHash,
            sizeBytes: Buffer.byteLength(parsed.data.content, "utf8"),
          },
          originalExisted: res.originalExisted,
          sourceWorkstreamId: parsed.data.sourceWorkstreamId ?? null,
          verifyHint: parsed.data.verifyHint ?? null,
        });
      }
      return c.json(res);
    } catch (err) {
      const mapped = mapFsErrorToStatus(err instanceof Error ? err.message : "DispatchWriteFailed");
      return c.json({ error: mapped.error }, mapped.status);
    }
  });

  app.post("/api/spaces/:id/files/undo", async (c) => {
    const auth = c.get("auth");
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);

    const parsed = await parseJsonBody(c.req.raw, UndoFileBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    if (parsed.data.confirm && !auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: human confirmation requires human authority" }, 403);
    }
    if (!validateSourceWorkstream(deps, space.id, parsed.data.sourceWorkstreamId)) {
      return c.json({ error: `WorkstreamNotFound: '${parsed.data.sourceWorkstreamId}'` }, 404);
    }

    try {
      const port = createPortForSpace(deps, space, { requireActiveKek: true });
      const origEffect = deps.kernel.getEffect(parsed.data.effectId);
      const preTarget =
        origEffect && origEffect.sink_id === "local_fs" && typeof origEffect.target_path === "string"
          ? origEffect.target_path
          : null;
      const preSnapshot = capturePreChangeFile(port, preTarget);
      const authorizedByHuman = auth.isHuman === true && parsed.data.confirm === true;
      const res = port.undoFileEffect(parsed.data.effectId, {
        undoEffectId: parsed.data.undoEffectId,
        authorizedByHuman,
      });
      const epoch = deps.kernel.getAuthorityEpoch();
      if (res.status === "PendingApproval") {
        deps.store.emitEvent({
          type: "effect.prepared",
          spaceId: space.id,
          entityId: res.undoEffectId,
          authorityEpoch: epoch,
          payload: { state: res.state, effectiveClass: res.effectiveClass, originalEffectId: res.effectId },
        });
      } else if (res.status === "Undone") {
        deps.store.emitEvent({
          type: "effect.dispatched",
          spaceId: space.id,
          entityId: res.undoEffectId,
          authorityEpoch: epoch,
          payload: { status: res.status, restoredAction: res.restoredAction, originalEffectId: res.effectId },
        });
        recordFileMutationContractDrift({
          contractsStore: deps.store.contracts,
          spaceId: space.id,
          authorityEpoch: epoch,
          port,
          targetPath: res.targetPath,
          preSnapshot,
          wasDeleted: res.restoredAction === "deleted_created_file",
          sourceWorkstreamId: parsed.data.sourceWorkstreamId ?? null,
          verifyHint: parsed.data.verifyHint ?? null,
        });
      }
      return c.json(res);
    } catch (err) {
      const mapped = mapFsErrorToStatus(err instanceof Error ? err.message : "UndoFileFailed");
      return c.json({ error: mapped.error }, mapped.status);
    }
  });

  app.post("/api/spaces/:id/files/undo-dispatch", async (c) => {
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);

    const parsed = await parseJsonBody(c.req.raw, UndoDispatchBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    if (!validateSourceWorkstream(deps, space.id, parsed.data.sourceWorkstreamId)) {
      return c.json({ error: `WorkstreamNotFound: '${parsed.data.sourceWorkstreamId}'` }, 404);
    }

    try {
      const port = createPortForSpace(deps, space, { requireActiveKek: true });
      const origEffect = deps.kernel.getEffect(parsed.data.effectId);
      const preTarget =
        origEffect && origEffect.sink_id === "local_fs" && typeof origEffect.target_path === "string"
          ? origEffect.target_path
          : null;
      const preSnapshot = capturePreChangeFile(port, preTarget);
      const res = port.dispatchPreparedUndo(parsed.data.effectId, parsed.data.undoEffectId);
      const epoch = deps.kernel.getAuthorityEpoch();
      deps.store.emitEvent({
        type: "effect.dispatched",
        spaceId: space.id,
        entityId: parsed.data.undoEffectId,
        authorityEpoch: epoch,
        payload: { status: res.status, originalEffectId: parsed.data.effectId },
      });
      if (res.status === "Undone") {
        recordFileMutationContractDrift({
          contractsStore: deps.store.contracts,
          spaceId: space.id,
          authorityEpoch: epoch,
          port,
          targetPath: res.targetPath,
          preSnapshot,
          wasDeleted: res.restoredAction === "deleted_created_file",
          sourceWorkstreamId: parsed.data.sourceWorkstreamId ?? null,
          verifyHint: parsed.data.verifyHint ?? null,
        });
      }
      return c.json(res);
    } catch (err) {
      const mapped = mapFsErrorToStatus(err instanceof Error ? err.message : "DispatchUndoFailed");
      return c.json({ error: mapped.error }, mapped.status);
    }
  });
}
