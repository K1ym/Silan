import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Hono } from "hono";
import { EffectStateSchema, SpaceIdSchema } from "../../../packages/contracts/src/index.ts";
import { isUnrestrictedHuman } from "./route-helpers.ts";
import type { DaemonRouterDeps, DaemonVariables } from "./routes.ts";
import { isSpaceCompartmentShredded } from "./runtime-basis.ts";

interface MountPrefixEntry {
  spaceId: string;
  canonicalRoot: string;
}

interface KernelEffectListRow {
  effect_id: string;
  port_id: string;
  declared_class: string;
  effective_class: string;
  state: string;
  sink_id: string;
  target_path: string | null;
  pre_hash: string | null;
  post_hash: string | null;
  authorize_epoch: number;
  exec_expires_wall_ms: number;
  outcome_detail: string | null;
}

function safeRealpathOrResolve(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function buildActiveSpaceEffectMap(deps: DaemonRouterDeps): {
  activeSpaceIds: Set<string>;
  effectToSpace: Map<string, string>;
  mountPrefixes: MountPrefixEntry[];
} {
  const activeSpaceIds = new Set<string>();
  const mountPrefixes: MountPrefixEntry[] = [];

  for (const sp of deps.store.listSpaces({ includeArchived: true })) {
    if (isSpaceCompartmentShredded(deps, sp)) continue;
    activeSpaceIds.add(sp.id);
    for (const folder of sp.mountedFolders) {
      mountPrefixes.push({
        spaceId: sp.id,
        canonicalRoot: safeRealpathOrResolve(folder),
      });
    }
  }
  mountPrefixes.sort((a, b) => b.canonicalRoot.length - a.canonicalRoot.length);

  const effectToSpace = new Map<string, string>();

  // 1. Live daemon_events (`effect.*`) mapping (already purged on Space shred)
  const eventRows = deps.store
    .getDatabase()
    .prepare(
      `SELECT entity_id, space_id FROM daemon_events
       WHERE type LIKE 'effect.%' AND entity_id IS NOT NULL AND space_id IS NOT NULL
       ORDER BY cursor DESC`,
    )
    .all() as Array<{ entity_id: string; space_id: string }>;
  for (const r of eventRows) {
    if (!effectToSpace.has(r.entity_id) && activeSpaceIds.has(r.space_id)) {
      effectToSpace.set(r.entity_id, r.space_id);
    }
  }

  // 2. Live preimage JSON headers (never decrypts ciphertext; already purged on Space shred)
  const preimageDir = path.join(deps.dataDir, "preimages");
  try {
    const dirStat = fs.lstatSync(preimageDir);
    if (!dirStat.isSymbolicLink() && dirStat.isDirectory()) {
      for (const name of fs.readdirSync(preimageDir)) {
        if (!name.endsWith(".preimage.json")) continue;
        const full = path.join(preimageDir, name);
        try {
          const st = fs.lstatSync(full);
          if (st.isSymbolicLink() || !st.isFile() || st.size > 16 * 1024 * 1024) continue;
          const env = JSON.parse(fs.readFileSync(full, "utf8")) as {
            effectId?: unknown;
            spaceId?: unknown;
          };
          if (
            typeof env.effectId === "string" &&
            typeof env.spaceId === "string" &&
            activeSpaceIds.has(env.spaceId) &&
            !effectToSpace.has(env.effectId)
          ) {
            effectToSpace.set(env.effectId, env.spaceId);
          }
        } catch {
          // Ignore malformed/unreadable preimage header during listing
        }
      }
    }
  } catch {
    // Preimage directory may not exist yet
  }

  return { activeSpaceIds, effectToSpace, mountPrefixes };
}

function matchMountPrefix(targetPath: string | null, mountPrefixes: readonly MountPrefixEntry[]): string | null {
  if (!targetPath) return null;
  const canonicalTarget = safeRealpathOrResolve(targetPath);
  for (const m of mountPrefixes) {
    if (canonicalTarget === m.canonicalRoot || canonicalTarget.startsWith(`${m.canonicalRoot}${path.sep}`)) {
      return m.spaceId;
    }
  }
  return null;
}

/**
 * Registers human-gated read-only Ring-0 effects listing (`GET /api/effects`).
 * NEVER returns `tmp_path` and strictly isolates space-scoped callers & shredded paths.
 */
export function registerEffectsRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: DaemonRouterDeps,
): void {
  app.get("/api/effects", (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: listing Ring-0 effects requires human authority" }, 403);
    }

    const rawLimit = c.req.query("limit");
    let limit = 50;
    if (rawLimit !== undefined && rawLimit.length > 0) {
      if (!/^\d+$/.test(rawLimit)) {
        return c.json({ error: "InvalidLimit: limit must be an integer between 1 and 100" }, 400);
      }
      const n = Number(rawLimit);
      if (!Number.isSafeInteger(n) || n < 1 || n > 100) {
        return c.json({ error: "InvalidLimit: limit must be an integer between 1 and 100" }, 400);
      }
      limit = n;
    }

    const rawState = c.req.query("state");
    let stateFilter: string | undefined;
    if (rawState !== undefined && rawState.length > 0) {
      const parsedState = EffectStateSchema.safeParse(rawState);
      if (!parsedState.success) return c.json({ error: "InvalidEffectState" }, 400);
      stateFilter = parsedState.data;
    }

    const rawSpaceId = c.req.query("spaceId");
    let requestedSpaceId: string | undefined;
    if (rawSpaceId !== undefined && rawSpaceId.length > 0) {
      const parsedSpace = SpaceIdSchema.safeParse(rawSpaceId);
      if (!parsedSpace.success) return c.json({ error: "InvalidSpaceId" }, 400);
      requestedSpaceId = parsedSpace.data;
    }

    const unrestricted = isUnrestrictedHuman(auth);
    if (!unrestricted) {
      if (!auth.spaceId) {
        return c.json({ error: "SovereignGateDenied: scoped human principal lacks bound spaceId" }, 403);
      }
      if (requestedSpaceId && requestedSpaceId !== auth.spaceId) {
        return c.json({ error: "CrossSpaceAccessDenied: principal cannot list effects for another space" }, 403);
      }
    }

    const { activeSpaceIds, effectToSpace, mountPrefixes } = buildActiveSpaceEffectMap(deps);

    if (!unrestricted) {
      if (!activeSpaceIds.has(auth.spaceId!)) {
        return c.json({ effects: [] });
      }
    } else if (requestedSpaceId && !activeSpaceIds.has(requestedSpaceId)) {
      return c.json({ effects: [] });
    }

    const fetchLimit = Math.min(500, Math.max(limit * 5, 100));
    const roDb = new DatabaseSync(deps.kernel.dbPath, { readOnly: true });
    let rows: KernelEffectListRow[];
    try {
      // Strictly omit `tmp_path` from SQL projection and response!
      const sql = stateFilter
        ? `SELECT effect_id, port_id, declared_class, effective_class, state, sink_id, target_path,
                  pre_hash, post_hash, authorize_epoch, exec_expires_wall_ms, outcome_detail
           FROM effects WHERE state = ? ORDER BY rowid DESC LIMIT ?`
        : `SELECT effect_id, port_id, declared_class, effective_class, state, sink_id, target_path,
                  pre_hash, post_hash, authorize_epoch, exec_expires_wall_ms, outcome_detail
           FROM effects ORDER BY rowid DESC LIMIT ?`;
      rows = (stateFilter
        ? roDb.prepare(sql).all(stateFilter, fetchLimit)
        : roDb.prepare(sql).all(fetchLimit)) as unknown as KernelEffectListRow[];
    } finally {
      roDb.close();
    }

    const out: Array<{
      effectId: string;
      spaceId: string | null;
      portId: string;
      declaredClass: string;
      effectiveClass: string;
      state: string;
      sinkId: string;
      targetPath: string | null;
      preHash: string | null;
      postHash: string | null;
      authorizeEpoch: number;
      execExpiresWallMs: number;
      outcomeDetail: string | null;
    }> = [];

    for (const r of rows) {
      if (out.length >= limit) break;
      const mappedSpaceId = effectToSpace.get(r.effect_id) ?? matchMountPrefix(r.target_path, mountPrefixes);

      if (!unrestricted) {
        if (mappedSpaceId !== auth.spaceId) continue;
      } else if (requestedSpaceId) {
        if (mappedSpaceId !== requestedSpaceId) continue;
      } else if (mappedSpaceId === null && r.sink_id === "local_fs" && r.port_id === "plain-folder-port") {
        // Unmapped PlainFolderPort local_fs effect belongs to a shredded or deleted Space: exclude to prevent path leaks!
        continue;
      }

      out.push({
        effectId: r.effect_id,
        spaceId: mappedSpaceId,
        portId: r.port_id,
        declaredClass: r.declared_class,
        effectiveClass: r.effective_class,
        state: r.state,
        sinkId: r.sink_id,
        targetPath: r.target_path,
        preHash: r.pre_hash,
        postHash: r.post_hash,
        authorizeEpoch: Number(r.authorize_epoch),
        execExpiresWallMs: Number(r.exec_expires_wall_ms),
        outcomeDetail: r.outcome_detail,
      });
    }

    return c.json({ effects: out });
  });
}
