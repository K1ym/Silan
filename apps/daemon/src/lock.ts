import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const activeInProcessDirs = new Set<string>();

export interface DaemonLockHandle {
  readonly lockPath: string;
  release(): void;
}

/**
 * Enforces single-authoritative host ownership per dataDir across both in-process
 * and multi-process invocations using an OS-kernel-enforced SQLite BEGIN EXCLUSIVE lock.
 *
 * The OS kernel releases the lock automatically upon process death (including SIGKILL),
 * eliminating PID-file stale-takeover races, 0-byte creation windows, and PID reuse lockouts.
 */
export function acquireDaemonLock(dataDir: string): DaemonLockHandle {
  const resolvedDir = path.resolve(dataDir);
  if (activeInProcessDirs.has(resolvedDir)) {
    throw new Error(`DaemonAlreadyRunning: dataDir '${resolvedDir}' is already locked in this process`);
  }

  fs.mkdirSync(resolvedDir, { recursive: true });
  const lockPath = path.join(resolvedDir, "daemon.lock.sqlite");

  try {
    const st = fs.lstatSync(lockPath);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new Error("InsecureDaemonLock: daemon.lock.sqlite is a symlink or non-regular file");
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }

  const db = new DatabaseSync(lockPath);
  const lockId = crypto.randomBytes(16).toString("hex");
  let txHeld = false;

  try {
    if (process.platform !== "win32" && fs.existsSync(lockPath)) {
      fs.chmodSync(lockPath, 0o600);
    }
    db.exec("PRAGMA busy_timeout = 0;");
    try {
      db.exec("BEGIN EXCLUSIVE;");
      txHeld = true;
    } catch {
      throw new Error(`DaemonAlreadyRunning: dataDir '${resolvedDir}' is exclusively locked by another daemon`);
    }

    db.exec(`
      CREATE TABLE IF NOT EXISTS lock_holder (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        pid INTEGER NOT NULL,
        lock_id TEXT NOT NULL,
        started_at_ms INTEGER NOT NULL
      );
    `);
    db.prepare(`INSERT OR REPLACE INTO lock_holder(id, pid, lock_id, started_at_ms) VALUES (1, ?, ?, ?)`).run(
      process.pid,
      lockId,
      Date.now(),
    );
  } catch (err) {
    if (txHeld) {
      try {
        db.exec("ROLLBACK;");
      } catch {
        // ignore
      }
    }
    db.close();
    throw err;
  }

  activeInProcessDirs.add(resolvedDir);
  let released = false;
  return {
    lockPath,
    release(): void {
      if (released) return;
      released = true;
      activeInProcessDirs.delete(resolvedDir);
      try {
        db.exec("COMMIT;");
      } catch {
        try {
          db.exec("ROLLBACK;");
        } catch {
          // ignore
        }
      } finally {
        db.close();
      }
    },
  };
}
