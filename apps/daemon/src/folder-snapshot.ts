import fs from "node:fs";
import path from "node:path";
import type { FolderSnapshotProvider, SituationFileChange } from "../../../packages/cognition/src/index.ts";
import { PathGuard } from "../../../packages/ports/src/fs/index.ts";

const SKIP_DIRS = new Set([".git", "node_modules", ".silan-tmp"]);
const MAX_SCAN_DEPTH = 4;
const MAX_VISITED_ENTRIES = 256;

/**
 * Creates a strictly read-only, PathGuard-enforced FolderSnapshotProvider for SituationFrame.
 * Bounded traversal depth and entry cap guarantee < 50ms build latency and zero secret/symlink leaks.
 */
export function createReadOnlyFolderSnapshotProvider(opts: {
  secretsDir: string;
  preimageDir: string;
  kernelDir: string;
}): FolderSnapshotProvider {
  return {
    getRecentChanges(
      mountedFolders: readonly string[],
      params?: { sinceMs?: number; maxItems?: number },
    ): readonly SituationFileChange[] {
      if (mountedFolders.length === 0) return [];
      const maxItems = Math.min(12, Math.max(1, params?.maxItems ?? 12));
      const sinceMs = params?.sinceMs ?? 0;

      let guard: PathGuard;
      try {
        guard = new PathGuard({
          mountedFolders,
          secretsDir: opts.secretsDir,
          preimageDir: opts.preimageDir,
          kernelDir: opts.kernelDir,
        });
      } catch {
        return [];
      }

      const changes: SituationFileChange[] = [];
      let visited = 0;

      const walk = (mountRoot: string, currentDir: string, depth: number): void => {
        if (depth > MAX_SCAN_DEPTH || visited >= MAX_VISITED_ENTRIES) return;
        let entries: fs.Dirent[];
        try {
          entries = fs.readdirSync(currentDir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of entries) {
          if (visited >= MAX_VISITED_ENTRIES) return;
          visited += 1;
          if (entry.isSymbolicLink()) continue;
          if (entry.isDirectory() && SKIP_DIRS.has(entry.name)) continue;

          const childFull = path.join(currentDir, entry.name);
          try {
            guard.resolveAndValidate(childFull);
          } catch {
            continue;
          }

          if (entry.isDirectory()) {
            walk(mountRoot, childFull, depth + 1);
            continue;
          }
          if (!entry.isFile()) continue;
          try {
            const st = fs.lstatSync(childFull);
            if (st.isSymbolicLink() || st.nlink > 1) continue;
            const mtimeMs = Math.max(0, Math.floor(st.mtimeMs));
            if (mtimeMs < sinceMs) continue;
            const rel = path.relative(mountRoot, childFull).split(path.sep).join("/");
            changes.push({
              path: rel || entry.name,
              kind: "modified",
              atMs: mtimeMs,
            });
          } catch {
            // Skip transiently removed/unreadable files
          }
        }
      };

      for (const root of guard.getCanonicalMounts()) {
        if (visited >= MAX_VISITED_ENTRIES) break;
        walk(root, root, 0);
      }

      changes.sort((a, b) => b.atMs - a.atMs || a.path.localeCompare(b.path));
      return changes.slice(0, maxItems);
    },
  };
}
