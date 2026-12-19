import path from "node:path";
import type { Hono } from "hono";
import type { z } from "zod";
import {
  AckWorkstreamInputSchema,
  ScanContractsInputSchema,
  ScanContractsResultSchema,
  type ContractDriftAlert,
} from "../../../packages/contracts/src/index.ts";
import { CompartmentShreddedError } from "../../../packages/memory/src/index.ts";
import { PlainFolderPort } from "../../../packages/ports/src/fs/index.ts";
import { parseJsonBody, resolveAuthorizedSpaceId } from "./route-helpers.ts";
import type { DaemonRouterDeps, DaemonVariables } from "./routes.ts";
import { isSpaceCompartmentShredded } from "./runtime-basis.ts";
import {
  GenerationMismatchError,
  InvalidAckCursorError,
  SpaceArchivedError,
  SpaceNotFoundError,
  WorkstreamArchivedError,
  WorkstreamNotFoundError,
} from "./store-contracts.ts";
import {
  deriveMountId,
  matchWorkstreamGlobs,
  normalizePosixRelPath,
} from "./workstream-contracts.ts";

async function parseOptionalJsonBody<T extends z.ZodType>(
  req: Request,
  schema: T,
): Promise<{ ok: true; data: z.infer<T> } | { ok: false; error: string }> {
  const raw = await req.text();
  if (!raw.trim()) {
    const parsed = schema.safeParse({});
    return parsed.success ? { ok: true, data: parsed.data } : { ok: false, error: "InvalidBody" };
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { ok: false, error: "InvalidJsonBody" };
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` };
  }
  return { ok: true, data: parsed.data };
}

function mapContractStoreError(err: unknown): { status: 400 | 404 | 409 | 410; body: Record<string, unknown> } {
  if (err instanceof CompartmentShreddedError) {
    return { status: 410, body: { error: err.message } };
  }
  if (err instanceof SpaceNotFoundError || err instanceof WorkstreamNotFoundError) {
    return { status: 404, body: { error: err.message } };
  }
  if (err instanceof GenerationMismatchError) {
    return {
      status: 409,
      body: {
        error: err.message,
        expectedGeneration: err.expectedGeneration,
        providedGeneration: err.providedGeneration,
      },
    };
  }
  if (err instanceof SpaceArchivedError || err instanceof WorkstreamArchivedError) {
    return { status: 409, body: { error: err.message } };
  }
  if (err instanceof InvalidAckCursorError) {
    return { status: 400, body: { error: err.message, code: err.code } };
  }
  return { status: 400, body: { error: err instanceof Error ? err.message : "ContractDriftError" } };
}

/**
 * Wave B1 deterministic contract-drift routes:
 *  - POST /api/spaces/:id/workstreams/scan-contracts
 *  - GET  /api/spaces/:id/workstreams/drift
 *  - POST /api/spaces/:id/workstreams/:bindingId/ack
 */
export function registerWorkstreamDriftRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: DaemonRouterDeps,
): void {
  app.post("/api/spaces/:id/workstreams/scan-contracts", async (c) => {
    const spaceId = c.req.param("id");
    const check = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!check.ok) return c.json({ error: check.error }, check.status);

    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410);
    }
    if (space.lifecycleState === "archived") {
      return c.json({ error: `SpaceArchived: wake space '${space.id}' before scanning contracts` }, 409);
    }

    const parsed = await parseOptionalJsonBody(c.req.raw, ScanContractsInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const input = parsed.data;

    if (input.sourceWorkstreamId) {
      const existsInSpace = deps.store.bots
        .listWorkstreamBindings(space.id, { includeArchived: true })
        .some((b) => b.id === input.sourceWorkstreamId);
      if (!existsInSpace) {
        return c.json({ error: `WorkstreamNotFound: '${input.sourceWorkstreamId}'` }, 404);
      }
    }

    const startedWallMs = Date.now();
    if (space.mountedFolders.length === 0) {
      return c.json(
        ScanContractsResultSchema.parse({
          spaceId: space.id,
          scannedFiles: 0,
          matchedContracts: 0,
          seededCount: 0,
          driftEvents: [],
          partialScan: false,
          partialReason: null,
          skippedCount: 0,
          durationMs: 0,
        }),
      );
    }

    let port: PlainFolderPort;
    try {
      port = new PlainFolderPort({
        kernel: deps.kernel,
        spaceId: space.id,
        compartmentId: space.compartmentId,
        mountedFolders: space.mountedFolders,
        secretsDir: deps.kekManager.secretsDir,
        nowMs: deps.nowMs,
      });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "ScanMountInitFailed" }, 400);
    }

    const activeBindings = deps.store.bots.listWorkstreamBindings(space.id);
    const allContractGlobs = activeBindings.flatMap((b) => b.contractGlobs);

    const queue: Array<{ dirPath: string; depth: number; mountRoot: string; mountId: string }> = [];
    for (const mountRoot of port.getMountedFolders()) {
      queue.push({ dirPath: mountRoot, depth: 0, mountRoot, mountId: deriveMountId(mountRoot) });
    }

    const seenKeys = new Set<string>();
    const driftEvents: ContractDriftAlert[] = [];
    let entriesVisited = 0;
    let scannedFiles = 0;
    let matchedContracts = 0;
    let seededCount = 0;
    let totalBytesRead = 0;
    let skippedCount = 0;
    let skippedDirectory = false;
    let partialScan = false;
    let partialReason: string | null = null;
    let hardStop = false;

    try {
      while (queue.length > 0 && !hardStop) {
        if (Date.now() - startedWallMs >= input.maxDurationMs) {
          partialScan = true;
          partialReason ??= "max_duration_reached";
          hardStop = true;
          break;
        }
        const current = queue.shift()!;
        const remainingEntries = Math.max(0, input.maxEntries - entriesVisited);
        let scanned: ReturnType<PlainFolderPort["scanDirBounded"]>;
        try {
          scanned = port.scanDirBounded(current.dirPath, {
            maxEntries: remainingEntries,
            maxDurationMs: input.maxDurationMs,
            startedAtMs: startedWallMs,
            nowMs: () => Date.now(),
          });
        } catch {
          skippedCount += 1;
          skippedDirectory = true;
          partialScan = true;
          partialReason ??= "directory_read_error";
          continue;
        }

        entriesVisited += scanned.visitedCount;
        skippedCount += scanned.skippedCount;
        if (scanned.truncated) {
          partialScan = true;
          partialReason ??= scanned.truncatedReason ?? "max_entries_reached";
          hardStop = true;
        }

        for (const entry of scanned.entries) {
          if (Date.now() - startedWallMs >= input.maxDurationMs) {
            partialScan = true;
            partialReason ??= "max_duration_reached";
            hardStop = true;
            break;
          }

          if (entry.kind === "directory") {
            if (current.depth >= input.maxDepth) {
              partialScan = true;
              partialReason ??= "max_depth_reached";
              skippedCount += 1;
              skippedDirectory = true;
              continue;
            }
            if (!hardStop) {
              queue.push({
                dirPath: entry.path,
                depth: current.depth + 1,
                mountRoot: current.mountRoot,
                mountId: current.mountId,
              });
            }
            continue;
          }

          if (entry.kind !== "file") {
            skippedCount += 1;
            continue;
          }

          scannedFiles += 1;
          const rawRel = path.relative(current.mountRoot, entry.path).split(path.sep).join("/");
          const relPath = normalizePosixRelPath(rawRel);
          if (!relPath) {
            skippedCount += 1;
            continue;
          }
          seenKeys.add(`${current.mountId}\0${relPath}`);

          if (allContractGlobs.length === 0 || !matchWorkstreamGlobs(allContractGlobs, relPath, current.mountId)) {
            continue;
          }
          matchedContracts += 1;

          const estBytes = entry.sizeBytes ?? 0;
          if (estBytes > input.maxTotalBytes || totalBytesRead + estBytes > input.maxTotalBytes) {
            partialScan = true;
            partialReason ??= "max_total_bytes_reached";
            skippedCount += 1;
            continue;
          }

          let readRes: ReturnType<PlainFolderPort["readFile"]>;
          try {
            readRes = port.readFile(entry.path);
          } catch {
            skippedCount += 1;
            continue;
          }
          totalBytesRead += readRes.sizeBytes;
          if (totalBytesRead > input.maxTotalBytes) {
            partialScan = true;
            partialReason ??= "max_total_bytes_reached";
          }

          if (input.seedBaseline) {
            const seeded = deps.store.contracts.seedContractBaseline({
              spaceId: space.id,
              mountId: current.mountId,
              relPath,
              text: readRes.text,
              sha256: readRes.sha256,
              sizeBytes: readRes.sizeBytes,
            });
            if (seeded.seeded) seededCount += 1;
          } else {
            const outcome = deps.store.contracts.recordContractChange({
              spaceId: space.id,
              mountId: current.mountId,
              relPath,
              authorityEpoch: deps.kernel.getAuthorityEpoch(),
              prevText: undefined,
              nextText: readRes.text,
              nextSha256: readRes.sha256,
              nextSizeBytes: readRes.sizeBytes,
              sourceWorkstreamId: input.sourceWorkstreamId ?? null,
              verifyHint: input.verifyHint ?? null,
              seedOnlyIfMissing: false,
            });
            if (outcome.alert) driftEvents.push(outcome.alert);
          }
        }
      }

      // CRITICAL: NEVER emit deleted drift on a partial scan or when any directory was skipped!
      if (!partialScan && !skippedDirectory && !input.seedBaseline && allContractGlobs.length > 0) {
        const activeDigests = deps.store.contracts.listActiveDigests(space.id);
        for (const digest of activeDigests) {
          if (seenKeys.has(`${digest.mountId}\0${digest.relPath}`)) continue;
          if (!matchWorkstreamGlobs(allContractGlobs, digest.relPath, digest.mountId)) continue;
          const outcome = deps.store.contracts.recordContractChange({
            spaceId: space.id,
            mountId: digest.mountId,
            relPath: digest.relPath,
            authorityEpoch: deps.kernel.getAuthorityEpoch(),
            prevText: undefined,
            nextText: null,
            nextSha256: null,
            nextSizeBytes: 0,
            sourceWorkstreamId: input.sourceWorkstreamId ?? null,
            verifyHint: input.verifyHint ?? null,
            seedOnlyIfMissing: false,
          });
          if (outcome.alert) driftEvents.push(outcome.alert);
        }
      }
    } catch (err) {
      const mapped = mapContractStoreError(err);
      return c.json(mapped.body, mapped.status);
    }

    const durationMs = Math.max(0, Date.now() - startedWallMs);
    return c.json(
      ScanContractsResultSchema.parse({
        spaceId: space.id,
        scannedFiles,
        matchedContracts,
        seededCount,
        driftEvents,
        partialScan,
        partialReason,
        skippedCount,
        durationMs,
      }),
    );
  });

  app.get("/api/spaces/:id/workstreams/drift", (c) => {
    const spaceId = c.req.param("id");
    const check = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!check.ok) return c.json({ error: check.error }, check.status);

    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410);
    }

    const workstreamId = c.req.query("workstreamId") || undefined;
    try {
      const alerts = deps.store.contracts.listUnackedDrift(space.id, { workstreamId });
      return c.json({ spaceId: space.id, workstreamId: workstreamId ?? null, alerts });
    } catch (err) {
      const mapped = mapContractStoreError(err);
      return c.json(mapped.body, mapped.status);
    }
  });

  app.post("/api/spaces/:id/workstreams/:bindingId/ack", async (c) => {
    const spaceId = c.req.param("id");
    const bindingId = c.req.param("bindingId");
    const check = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!check.ok) return c.json({ error: check.error }, check.status);

    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410);
    }
    if (space.lifecycleState === "archived") {
      return c.json({ error: `SpaceArchived: wake space '${space.id}' before acknowledging workstreams` }, 409);
    }

    const parsed = await parseJsonBody(c.req.raw, AckWorkstreamInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    try {
      const result = deps.store.contracts.ackWorkstream(
        space.id,
        bindingId,
        parsed.data,
        deps.kernel.getAuthorityEpoch(),
      );
      return c.json(result);
    } catch (err) {
      const mapped = mapContractStoreError(err);
      return c.json(mapped.body, mapped.status);
    }
  });
}
