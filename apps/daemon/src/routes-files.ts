import type { Hono } from "hono";
import { z } from "zod";
import { IdSchema } from "../../../packages/contracts/src/index.ts";
import { PlainFolderPort } from "../../../packages/ports/src/fs/index.ts";
import { parseJsonBody, resolveAuthorizedSpaceId } from "./route-helpers.ts";
import type { DaemonRouterDeps, DaemonVariables } from "./routes.ts";

const WriteFileBodySchema = z
  .object({
    path: z.string().min(1).max(4096),
    content: z.string().max(16 * 1024 * 1024),
    effectId: IdSchema.optional(),
    createParents: z.boolean().default(true),
    requireApproval: z.boolean().default(false),
    declaredClass: z.enum(["reversible", "irreversible"]).optional(),
    confirm: z.boolean().default(false),
  })
  .strict();

const DispatchFileBodySchema = z
  .object({
    effectId: IdSchema,
    content: z.string().max(16 * 1024 * 1024),
  })
  .strict();

const UndoFileBodySchema = z
  .object({
    effectId: IdSchema,
    undoEffectId: IdSchema.optional(),
    confirm: z.boolean().default(false),
  })
  .strict();

const UndoDispatchBodySchema = z
  .object({
    effectId: IdSchema,
    undoEffectId: IdSchema,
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

    try {
      const port = createPortForSpace(deps, space, { requireActiveKek: true });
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
      deps.store.emitEvent({
        type: res.state === "Prepared" ? "effect.prepared" : "effect.dispatched",
        spaceId: space.id,
        entityId: res.effectId,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: {
          state: res.state,
          effectiveClass: res.effectiveClass,
          pendingApproval: res.pendingApproval,
          outcomeDetail: res.outcomeDetail ?? null,
        },
      });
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

    try {
      const port = createPortForSpace(deps, space, { requireActiveKek: true });
      const res = port.dispatchPreparedWrite(parsed.data.effectId, parsed.data.content);
      deps.store.emitEvent({
        type: "effect.dispatched",
        spaceId: space.id,
        entityId: res.effectId,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { state: res.state, outcomeDetail: res.outcomeDetail ?? null },
      });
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

    try {
      const port = createPortForSpace(deps, space, { requireActiveKek: true });
      const authorizedByHuman = auth.isHuman === true && parsed.data.confirm === true;
      const res = port.undoFileEffect(parsed.data.effectId, {
        undoEffectId: parsed.data.undoEffectId,
        authorizedByHuman,
      });
      if (res.status === "PendingApproval") {
        deps.store.emitEvent({
          type: "effect.prepared",
          spaceId: space.id,
          entityId: res.undoEffectId,
          authorityEpoch: deps.kernel.getAuthorityEpoch(),
          payload: { state: res.state, effectiveClass: res.effectiveClass, originalEffectId: res.effectId },
        });
      } else if (res.status === "Undone") {
        deps.store.emitEvent({
          type: "effect.dispatched",
          spaceId: space.id,
          entityId: res.undoEffectId,
          authorityEpoch: deps.kernel.getAuthorityEpoch(),
          payload: { status: res.status, restoredAction: res.restoredAction, originalEffectId: res.effectId },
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

    try {
      const port = createPortForSpace(deps, space, { requireActiveKek: true });
      const res = port.dispatchPreparedUndo(parsed.data.effectId, parsed.data.undoEffectId);
      deps.store.emitEvent({
        type: "effect.dispatched",
        spaceId: space.id,
        entityId: parsed.data.undoEffectId,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { status: res.status, originalEffectId: parsed.data.effectId },
      });
      return c.json(res);
    } catch (err) {
      const mapped = mapFsErrorToStatus(err instanceof Error ? err.message : "DispatchUndoFailed");
      return c.json({ error: mapped.error }, mapped.status);
    }
  });
}
