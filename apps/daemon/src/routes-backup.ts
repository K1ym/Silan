import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Hono } from "hono";
import { z } from "zod";
import { IdSchema } from "../../../packages/contracts/src/index.ts";
import {
  BackupAuthenticationError,
  BackupIntegrityError,
  BackupValidationError,
  createEncryptedBackup,
  exportOpenArchive,
  restoreEncryptedBackup,
  RestoreTargetNotEmptyError,
} from "../../../packages/ports/src/backup/index.ts";
import { ImePairingError } from "../../../packages/ports/src/ime/index.ts";
import { OutputRedactor, secureDeleteFile } from "../../../packages/secrets/src/index.ts";
import {
  executeCompartmentShred,
  inspectRing0AuditSummary,
  isBusyPurgeError,
  isUnrestrictedHuman,
  parseJsonBody,
} from "./route-helpers.ts";
import type { DaemonRouterDeps, DaemonVariables } from "./routes.ts";

const RevokeDeviceBodySchema = z
  .object({
    shredCompartment: z.boolean().default(false),
    bumpGlobalKernelEpoch: z.boolean().default(false),
  })
  .strict();

const BackupExportBodySchema = z
  .object({
    outputPath: z.string().trim().min(1).max(4096),
    passphrase: z.string().min(8).max(512),
    includeSecrets: z.boolean().default(false),
    confirmIncludeSecrets: z.boolean().default(false),
    scryptN: z.number().int().min(16_384).max(1_048_576).optional(),
  })
  .strict();

const BackupDownloadBodySchema = z
  .object({
    passphrase: z.string().min(8).max(512),
    includeSecrets: z.boolean().default(false),
    confirmIncludeSecrets: z.boolean().default(false),
    scryptN: z.number().int().min(16_384).max(1_048_576).optional(),
  })
  .strict();

const BackupRestoreBodySchema = z
  .object({
    archivePath: z.string().trim().min(1).max(4096),
    targetDir: z.string().trim().min(1).max(4096),
    passphrase: z.string().min(8).max(512),
  })
  .strict();

const OpenExportBodySchema = z
  .object({
    outputDir: z.string().trim().min(1).max(4096),
  })
  .strict();

function pathsOverlap(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}${path.sep}`) || b.startsWith(`${a}${path.sep}`);
}

/**
 * Validates that a backup/restore/export target path contains no NULs, rejects direct/dangling symlinks,
 * and ensures its canonical realpath does NOT equal, lie inside, or enclose the live `dataDir`.
 */
function assertSafeExternalBackupPath(targetPath: string, dataDir: string, label: string): string {
  if (!targetPath || targetPath.includes("\u0000")) {
    throw new BackupValidationError("invalid_path", `${label} must not be empty or contain NUL bytes`);
  }
  const resolved = path.resolve(targetPath);
  const canonicalDataDir = fs.realpathSync(path.resolve(dataDir));

  // Detect direct or dangling symlinks on target path itself
  try {
    const directStat = fs.lstatSync(resolved);
    if (directStat.isSymbolicLink()) {
      throw new BackupValidationError("symlink_target_blocked", `${label} must not target a symbolic link`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }

  // Canonicalize deepest existing ancestor to block symlink-to-dataDir escape routes
  const tailSegments: string[] = [];
  let cursor = resolved;
  while (true) {
    try {
      const st = fs.lstatSync(cursor);
      if (st.isSymbolicLink() && tailSegments.length === 0) {
        throw new BackupValidationError("symlink_target_blocked", `${label} must not target a symbolic link`);
      }
      const canonicalAncestor = fs.realpathSync(cursor);
      const canonicalTarget = path.resolve(canonicalAncestor, ...tailSegments.reverse());
      if (pathsOverlap(canonicalTarget, canonicalDataDir) || pathsOverlap(resolved, canonicalDataDir)) {
        throw new BackupValidationError(
          "path_overlaps_data_dir",
          `${label} must not equal, lie inside, or enclose active dataDir`,
        );
      }
      return canonicalTarget;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      const parent = path.dirname(cursor);
      if (parent === cursor) break;
      tailSegments.push(path.basename(cursor));
      cursor = parent;
    }
  }

  if (pathsOverlap(resolved, canonicalDataDir)) {
    throw new BackupValidationError(
      "path_overlaps_data_dir",
      `${label} must not equal, lie inside, or enclose active dataDir`,
    );
  }
  return resolved;
}

function scrubPassphrase(message: string, passphrase: string): string {
  if (!passphrase) return message;
  const r = new OutputRedactor();
  r.register("BACKUP_PASSPHRASE", passphrase);
  try {
    return r.redactText(message);
  } finally {
    r.clear();
  }
}

/**
 * Registers Privacy Control Center Audit (`F-08.04`), Instant Device Revocation,
 * and Encrypted Backup / Restore / Lossless Open Export (`F-08.07`).
 * Strictly gated to unrestricted human authority (`isUnrestrictedHuman`).
 */
export function registerPrivacyAndBackupRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: DaemonRouterDeps,
): void {
  app.get("/api/privacy/audit", (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json(
        { error: "SovereignGateDenied: privacy control center audit requires unrestricted human authority" },
        403,
      );
    }
    const rawLimit = Number(c.req.query("limit") ?? "100");
    const limit = Number.isFinite(rawLimit) ? Math.min(500, Math.max(1, Math.floor(rawLimit))) : 100;

    const ring0Audit = inspectRing0AuditSummary(deps.kernel.dbPath, Math.min(limit, 200));
    const spaces = deps.store.listSpaces({ includeArchived: true });
    const bots = deps.store.bots.listBots({ includeArchived: true });
    const pendingShreds = deps.store.listPendingShredCompartments();
    const pendingMap = new Map(pendingShreds.map((p) => [p.compartmentId, p]));

    return c.json({
      auditedAtMs: deps.nowMs(),
      ring0ChainValid: deps.kernel.validateChain().valid,
      authorityEpoch: deps.kernel.getAuthorityEpoch(),
      imeAuthorityEpoch: deps.imePairing.getImeAuthorityEpoch(),
      imeDevices: deps.imePairing.listDeviceSessions({ includeRevoked: true }),
      memoryAccessLog: deps.memoryStore.queryAccessLog({ limit }),
      spend: deps.store.getSpendSummary(),
      fileEffects: ring0Audit.effects,
      pendingShredCompartments: pendingShreds,
      compartments: spaces.map((s) => ({
        spaceId: s.id,
        spaceName: s.name,
        spaceStatus: s.status,
        lifecycleState: s.lifecycleState,
        compartmentId: s.compartmentId,
        activeLegalHolds: ring0Audit.activeHoldsByCompartment[s.compartmentId] ?? 0,
        pendingShred: pendingMap.has(s.compartmentId),
      })),
      botCompartments: bots.map((b) => ({
        botId: b.id,
        botName: b.name,
        handle: b.handle,
        lifecycleState: b.lifecycleState,
        compartmentId: b.compartmentId,
        activeLegalHolds: ring0Audit.activeHoldsByCompartment[b.compartmentId] ?? 0,
        pendingShred: pendingMap.has(b.compartmentId),
      })),
    });
  });

  app.post("/api/privacy/devices/:deviceId/revoke", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: revoking IME devices requires unrestricted human authority" }, 403);
    }
    const deviceId = c.req.param("deviceId");
    if (!IdSchema.safeParse(deviceId).success) return c.json({ error: "InvalidDeviceId" }, 400);

    let opts = { shredCompartment: false, bumpGlobalKernelEpoch: false };
    const rawText = await c.req.text();
    if (rawText.trim().length > 0) {
      let raw: unknown;
      try {
        raw = JSON.parse(rawText);
      } catch {
        return c.json({ error: "InvalidJsonBody" }, 400);
      }
      const parsed = RevokeDeviceBodySchema.safeParse(raw);
      if (!parsed.success) return c.json({ error: "InvalidRevokeDeviceOptions" }, 400);
      opts = parsed.data;
    }

    try {
      const revoked = deps.imePairing.revokeDeviceSession(deviceId, {
        bumpGlobalKernelEpoch: opts.bumpGlobalKernelEpoch,
        signedByHumanPort: true,
      });
      let shredOutcome = null;
      if (opts.shredCompartment) {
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
          compartmentId: revoked.compartmentId,
          activeIsolatedRunAborts: deps.activeIsolatedRunAborts,
        });
      }
      deps.store.emitEvent({
        type: "ime.device_revoked",
        spaceId: null,
        entityId: deviceId,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { revokedEpoch: revoked.revokedEpoch, shredded: opts.shredCompartment },
      });
      return c.json({ ...revoked, shredded: opts.shredCompartment, shredOutcome });
    } catch (err) {
      if (err instanceof ImePairingError) {
        return c.json({ error: err.code, message: err.message }, err.httpStatus === 404 ? 404 : 400);
      }
      if (isBusyPurgeError(err)) {
        return c.json({ error: err instanceof Error ? err.message : "IncompletePurgeError" }, 503);
      }
      return c.json({ error: err instanceof Error ? err.message : "RevokeDeviceFailed" }, 400);
    }
  });

  app.post("/api/backup/export", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: encrypted backup export requires unrestricted human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, BackupExportBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;

    if (body.includeSecrets && !body.confirmIncludeSecrets) {
      return c.json(
        { error: "SecretBackupConfirmationRequired: pass confirmIncludeSecrets: true to include local secret material" },
        400,
      );
    }

    try {
      const safeOutputPath = assertSafeExternalBackupPath(body.outputPath, deps.dataDir, "outputPath");
      const result = createEncryptedBackup({
        dataDir: deps.dataDir,
        outputPath: safeOutputPath,
        passphrase: body.passphrase,
        includeSecrets: body.includeSecrets,
        scryptN: body.scryptN,
        nowMs: deps.nowMs,
      });
      // Security invariant: NEVER write passphrase into daemon_events or logs!
      deps.store.emitEvent({
        type: "backup.exported",
        spaceId: null,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: {
          entriesCount: result.entriesCount,
          archiveBytes: result.archiveBytes,
          archiveSha256: result.archiveSha256,
          includesSecrets: result.includesSecrets,
        },
      });
      return c.json({ backup: result }, 201);
    } catch (err) {
      const safeMsg = scrubPassphrase(err instanceof Error ? err.message : "BackupExportFailed", body.passphrase);
      if (err instanceof BackupValidationError) return c.json({ error: safeMsg, code: err.code }, 400);
      return c.json({ error: safeMsg }, 500);
    }
  });

  app.post("/api/backup/download", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: encrypted backup download requires unrestricted human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, BackupDownloadBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;

    if (body.includeSecrets && !body.confirmIncludeSecrets) {
      return c.json(
        { error: "SecretBackupConfirmationRequired: pass confirmIncludeSecrets: true to include local secret material" },
        400,
      );
    }

    const tmpArchivePath = path.join(os.tmpdir(), `silan-backup-${crypto.randomUUID()}.slnbk`);
    try {
      const safeTmpPath = assertSafeExternalBackupPath(tmpArchivePath, deps.dataDir, "downloadTempPath");
      const result = createEncryptedBackup({
        dataDir: deps.dataDir,
        outputPath: safeTmpPath,
        passphrase: body.passphrase,
        includeSecrets: body.includeSecrets,
        scryptN: body.scryptN,
        nowMs: deps.nowMs,
      });
      const bytes = fs.readFileSync(safeTmpPath);
      deps.store.emitEvent({
        type: "backup.exported",
        spaceId: null,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: {
          entriesCount: result.entriesCount,
          archiveBytes: result.archiveBytes,
          archiveSha256: result.archiveSha256,
          includesSecrets: result.includesSecrets,
          download: true,
        },
      });
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: {
          "content-type": "application/octet-stream",
          "content-disposition": 'attachment; filename="silan-backup.slnbk"',
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "x-silan-backup-sha256": result.archiveSha256,
        },
      });
    } catch (err) {
      const safeMsg = scrubPassphrase(err instanceof Error ? err.message : "BackupDownloadFailed", body.passphrase);
      if (err instanceof BackupValidationError) return c.json({ error: safeMsg, code: err.code }, 400);
      return c.json({ error: safeMsg }, 500);
    } finally {
      try {
        secureDeleteFile(tmpArchivePath);
      } catch {
        // Best-effort cleanup of temp backup archive
      }
    }
  });

  app.post("/api/backup/restore", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: backup restore requires unrestricted human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, BackupRestoreBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;

    try {
      const safeArchivePath = assertSafeExternalBackupPath(body.archivePath, deps.dataDir, "archivePath");
      const safeTargetDir = assertSafeExternalBackupPath(body.targetDir, deps.dataDir, "targetDir");
      const result = restoreEncryptedBackup({
        archivePath: safeArchivePath,
        targetDir: safeTargetDir,
        passphrase: body.passphrase,
      });
      deps.store.emitEvent({
        type: "backup.restored",
        spaceId: null,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: {
          restoredEntries: result.restoredEntries,
          verifiedChecksums: result.verifiedChecksums,
          sqliteIntegrityChecked: result.sqliteIntegrityChecked,
          kernelChainValid: result.kernelChainValid,
        },
      });
      return c.json({ restore: result });
    } catch (err) {
      const safeMsg = scrubPassphrase(err instanceof Error ? err.message : "BackupRestoreFailed", body.passphrase);
      if (err instanceof BackupAuthenticationError) return c.json({ error: safeMsg, code: err.code }, 401);
      if (err instanceof RestoreTargetNotEmptyError) return c.json({ error: safeMsg, code: err.code }, 409);
      if (err instanceof BackupIntegrityError) return c.json({ error: safeMsg, code: err.code }, 422);
      if (err instanceof BackupValidationError) return c.json({ error: safeMsg, code: err.code }, 400);
      return c.json({ error: safeMsg }, 400);
    }
  });

  app.post("/api/backup/open-export", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: open data export requires unrestricted human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, OpenExportBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    try {
      const safeOutputDir = assertSafeExternalBackupPath(parsed.data.outputDir, deps.dataDir, "outputDir");
      const exportNotes = deps.noteStore.listNotes().map((n) => ({
        id: n.id,
        spaceId: n.spaceId,
        compartmentId: n.compartmentId,
        title: n.title,
        markdown: deps.noteStore.exportMarkdown(n.id, { includeAnchors: true }),
        blocks: n.blocks.map((b) => ({ id: b.id, kind: b.kind, author: b.author, text: b.content })),
        tags: n.tags,
        revision: n.revision,
        createdAtMs: n.createdAtMs,
        updatedAtMs: n.updatedAtMs,
      }));
      const summary = exportOpenArchive({
        dataDir: deps.dataDir,
        outputDir: safeOutputDir,
        sources: {
          notes: exportNotes,
          commitments: deps.commitmentStore.listCommitments(),
        },
        redactor: deps.redactor,
        nowMs: deps.nowMs,
      });
      deps.store.emitEvent({
        type: "backup.open_exported",
        spaceId: null,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { counts: summary.counts, excludedSecrets: summary.excludedSecrets },
      });
      return c.json({ export: summary }, 201);
    } catch (err) {
      if (err instanceof BackupValidationError) return c.json({ error: err.message, code: err.code }, 400);
      const msg = err instanceof Error ? err.message : "OpenExportFailed";
      if (msg.startsWith("ExportTargetNotEmpty:")) return c.json({ error: msg, code: "export_target_not_empty" }, 409);
      return c.json({ error: msg }, 400);
    }
  });
}
