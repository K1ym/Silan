import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { CapToken, Microkernel } from "../../../kernel/src/index.ts";
import { sha256Hex } from "../../../kernel/src/index.ts";
import { fsyncDir, zeroBuffer } from "../../../secrets/src/index.ts";
import {
  buildDeletedFileConflictNote,
  listDirChecked,
  restoreModeNoFollow,
  scanDirBoundedChecked,
  writeConflictUndoDraft,
} from "./fs-helpers.ts";
import { PathGuard } from "./path-guard.ts";
import { EncryptedPreimageStore } from "./preimage-store.ts";
import type {
  ListDirResult,
  PlainFolderPortConfig,
  PreimageMetadata,
  PreimagePlaintextPayload,
  ReadFileResult,
  ScanDirBoundedOptions,
  ScanDirBoundedResult,
  UndoFileOptions,
  UndoFileResult,
  WriteFileOptions,
  WriteFileResult,
} from "./types.ts";

const DEFAULT_PORT_ID = "plain-folder-port";
const DEFAULT_CAP_LEASE_TTL_MS = 60_000;
const DEFAULT_MAX_FILE_BYTES = 16 * 1024 * 1024;
const EMPTY_SHA256 = sha256Hex(Buffer.alloc(0));

/**
 * Ring-2 PlainFolderPort:
 *  - Strictly whitelists reads & writes to a Space's explicitly mounted folders
 *  - Enforces realpathSync canonicalization, anti-symlink walking, and sensitive-path blocks
 *  - Captures AES-256-GCM encrypted pre-image snapshots (0700 dir / 0600 file, AAD-bound) via Space KEK
 *  - Commits local file writes via Ring-0 2PC (prepareFileEffect -> dispatchFileEffect)
 *  - Provides 1-click conflict-safe undoFileEffect that never clobbers external user edits
 */
export class PlainFolderPort {
  readonly spaceId: string;
  readonly compartmentId: string;
  readonly portId: string;
  readonly preimageDir: string;

  private readonly kernel: Microkernel;
  private readonly pathGuard: PathGuard;
  private readonly preimages: EncryptedPreimageStore;
  private readonly capLeaseTtlMs: number;
  private readonly maxFileBytes: number;
  private readonly capFactory?: (targetPath: string) => CapToken;
  private readonly nowMs: () => number;

  constructor(cfg: PlainFolderPortConfig) {
    this.kernel = cfg.kernel;
    this.spaceId = cfg.spaceId;
    this.compartmentId = cfg.compartmentId;
    this.portId = cfg.portId ?? DEFAULT_PORT_ID;
    this.capLeaseTtlMs = cfg.capLeaseTtlMs ?? DEFAULT_CAP_LEASE_TTL_MS;
    this.maxFileBytes = cfg.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
    this.capFactory = cfg.capFactory;
    this.nowMs = cfg.nowMs ?? (() => Date.now());

    const rawPreimageDir = cfg.preimageDir ?? path.join(cfg.kernel.dir, "preimages");
    // Validate mounts and blocked roots BEFORE ensureSecureDir touches preimageDir permissions.
    this.pathGuard = new PathGuard({
      mountedFolders: cfg.mountedFolders,
      secretsDir: cfg.secretsDir,
      preimageDir: rawPreimageDir,
      kernelDir: cfg.kernel.dir,
      blockedPaths: cfg.blockedPaths,
    });

    this.preimages = new EncryptedPreimageStore({
      dir: rawPreimageDir,
      kernel: cfg.kernel,
      spaceId: cfg.spaceId,
      compartmentId: cfg.compartmentId,
    });
    this.preimageDir = this.preimages.dir;

    this.ensureKernelPortRegistered();
  }

  private ensureKernelPortRegistered(): void {
    try {
      this.kernel.getPort(this.portId);
    } catch {
      this.kernel.registerPort({
        id: this.portId,
        kind: "deterministic",
        trusted: true,
        externalEgress: false,
        physicalCeiling: "reversible",
        allowedProvenance: ["stated", "verified"],
      });
    }
  }

  private mintFileWriteCap(targetPath: string, overrideCap?: CapToken): CapToken {
    if (overrideCap) return overrideCap;
    if (this.capFactory) return this.capFactory(targetPath);
    const bootNow = this.kernel.clock.bootNowMs();
    return {
      id: `cap_fs_${crypto.randomUUID()}`,
      issuer: "plain-folder-port",
      subject: this.spaceId,
      compartment: this.compartmentId,
      allowedActions: [{ right: "Commit", target: targetPath, purpose: "file_write", worldScope: "real" }],
      issuedEpoch: this.kernel.getAuthorityEpoch(),
      execExpiresBootMs: bootNow + this.capLeaseTtlMs,
      kekExpiresBootMs: bootNow + this.capLeaseTtlMs,
      worldScope: "real",
      maxDisclosureBits: 0,
    };
  }

  getMountedFolders(): string[] {
    return this.pathGuard.getCanonicalMounts();
  }

  resolveSafePath(inputPath: string): string {
    return this.pathGuard.resolveAndValidate(inputPath).canonicalTarget;
  }

  listSnapshots(): PreimageMetadata[] {
    return this.preimages.listSnapshots();
  }

  readFile(targetPath: string): ReadFileResult {
    const resolved = this.pathGuard.resolveAndValidate(targetPath);
    const readRes = this.pathGuard.readRegularFileChecked(resolved, this.maxFileBytes);
    if (!readRes.existed) {
      throw new Error(`FileNotFound: ${resolved.canonicalTarget}`);
    }
    return {
      path: resolved.canonicalTarget,
      content: readRes.content,
      text: readRes.content.toString("utf8"),
      sha256: sha256Hex(readRes.content),
      sizeBytes: readRes.content.byteLength,
    };
  }

  listDir(dirPath?: string): ListDirResult {
    return listDirChecked(this.pathGuard, dirPath);
  }

  scanDirBounded(dirPath: string | undefined, opts: ScanDirBoundedOptions): ScanDirBoundedResult {
    return scanDirBoundedChecked(this.pathGuard, dirPath, opts);
  }

  /**
   * Captures an AES-256-GCM encrypted pre-image snapshot (0700/0600, AAD bound to effectId + targetPath)
   * and executes an atomic Ring-0 2PC file write (prepareFileEffect -> dispatchFileEffect).
   */
  writeFile(targetPath: string, content: Buffer | string, opts?: WriteFileOptions): WriteFileResult {
    const payload = Buffer.isBuffer(content) ? Buffer.from(content) : Buffer.from(content, "utf8");
    if (payload.byteLength > this.maxFileBytes) {
      throw new Error(`FileSizeLimitExceeded: write payload (${payload.byteLength}B) exceeds maxFileBytes`);
    }

    const resolved = this.pathGuard.resolveAndValidate(targetPath);
    if (opts?.createParents !== false) {
      this.pathGuard.ensureParentDirs(resolved);
    } else {
      let parentStat: fs.Stats;
      try {
        parentStat = fs.lstatSync(resolved.canonicalParent);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
          throw new Error(`ParentDirectoryMissing: ${resolved.canonicalParent}`);
        }
        throw err;
      }
      if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
        throw new Error("SymlinkEscapeDenied: parent directory is not a real directory");
      }
    }

    // Re-validate post-mkdir and capture pre-image bytes safely with O_NOFOLLOW.
    const verified = this.pathGuard.resolveAndValidate(resolved.canonicalTarget);
    const preRead = this.pathGuard.readRegularFileChecked(verified, this.maxFileBytes);
    const capturedPreHash = preRead.existed ? sha256Hex(preRead.content) : EMPTY_SHA256;
    const postHash = sha256Hex(payload);
    const effectId = opts?.effectId ?? `eff_fs_${crypto.randomUUID()}`;

    let preimagePath: string;
    try {
      preimagePath = this.preimages.saveSnapshot({
        version: 1,
        effectId,
        spaceId: this.spaceId,
        compartmentId: this.compartmentId,
        targetPath: verified.canonicalTarget,
        existed: preRead.existed,
        contentBase64: preRead.existed ? preRead.content.toString("base64") : "",
        originalMode: preRead.existed ? preRead.mode : null,
        preHash: capturedPreHash,
        postHash,
        capturedAtMs: this.nowMs(),
        undoneByEffectId: null,
        undoneAtMs: null,
      });
    } finally {
      if (preRead.existed) zeroBuffer(preRead.content);
    }

    let prepared: ReturnType<Microkernel["prepareFileEffect"]>;
    try {
      const cap = this.mintFileWriteCap(verified.canonicalTarget, opts?.cap);
      prepared = this.kernel.prepareFileEffect({
        effectId,
        portId: this.portId,
        declaredClass: opts?.declaredClass ?? "reversible",
        targetPath: verified.canonicalTarget,
        newContent: payload,
        mutexTuple: `file:${verified.canonicalTarget}`,
        cap,
        authorizedByHuman: opts?.authorizedByHuman,
      });
    } catch (err) {
      this.preimages.deleteSnapshot(effectId);
      throw err;
    }

    // Detect any race between pre-image capture and Ring-0 prepareFileEffect (including ENOENT -> empty file).
    let raceDetected = prepared.preHash !== capturedPreHash;
    if (!raceDetected && !preRead.existed) {
      try {
        fs.lstatSync(verified.canonicalTarget);
        raceDetected = true;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") raceDetected = true;
      }
    }
    if (raceDetected) {
      try {
        this.kernel.cancelEffect(effectId);
      } catch {
        // Ignore if already cancelled
      }
      this.preimages.deleteSnapshot(effectId);
      throw new Error(`PreimageRaceDetected: target changed between pre-image snapshot and Ring-0 prepare (${effectId})`);
    }

    if (prepared.state === "Prepared") {
      return {
        effectId,
        spaceId: this.spaceId,
        compartmentId: this.compartmentId,
        targetPath: verified.canonicalTarget,
        effectiveClass: prepared.effectiveClass,
        state: prepared.state,
        pendingApproval: true,
        preHash: prepared.preHash,
        postHash: prepared.postHash,
        preimagePath,
        originalExisted: preRead.existed,
      };
    }

    // Re-validate path right before Ring-0 dispatch to block symlink races.
    this.pathGuard.resolveAndValidate(verified.canonicalTarget);
    const dispatched = this.kernel.dispatchFileEffect(effectId, payload);
    if (dispatched.state === "Reconciled") {
      this.preimages.deleteSnapshot(effectId);
    }

    return {
      effectId,
      spaceId: this.spaceId,
      compartmentId: this.compartmentId,
      targetPath: verified.canonicalTarget,
      effectiveClass: prepared.effectiveClass,
      state: dispatched.state,
      pendingApproval: false,
      preHash: prepared.preHash,
      postHash: prepared.postHash,
      preimagePath,
      originalExisted: preRead.existed,
      conflictPath: dispatched.conflictPath,
      outcomeDetail: dispatched.outcomeDetail,
    };
  }

  /**
   * Dispatches a previously Prepared writeFile effect after human authorization.
   */
  dispatchPreparedWrite(effectId: string, content: Buffer | string): WriteFileResult {
    const payload = Buffer.isBuffer(content) ? Buffer.from(content) : Buffer.from(content, "utf8");
    const loaded = this.preimages.loadSnapshot(effectId);
    try {
      const verified = this.pathGuard.resolveAndValidate(loaded.payload.targetPath);
      const effect = this.kernel.getEffect(effectId);
      if (!effect) throw new Error(`EffectNotFound: ${effectId}`);
      if (String(effect.target_path) !== verified.canonicalTarget) {
        throw new Error(`TargetPathMismatch: effect target does not match pre-image for ${effectId}`);
      }
      if (!loaded.payload.existed && verified.exists) {
        throw new Error(`PreimageRaceDetected: target file appeared before prepared write dispatch (${effectId})`);
      }
      const dispatched = this.kernel.dispatchFileEffect(effectId, payload);
      if (dispatched.state === "Reconciled") {
        this.preimages.deleteSnapshot(effectId);
      }
      return {
        effectId,
        spaceId: this.spaceId,
        compartmentId: this.compartmentId,
        targetPath: verified.canonicalTarget,
        effectiveClass: String(effect.effective_class) as WriteFileResult["effectiveClass"],
        state: dispatched.state,
        pendingApproval: false,
        preHash: loaded.payload.preHash,
        postHash: loaded.payload.postHash,
        preimagePath: loaded.snapshotPath,
        originalExisted: loaded.payload.existed,
        conflictPath: dispatched.conflictPath,
        outcomeDetail: dispatched.outcomeDetail,
      };
    } finally {
      zeroBuffer(loaded.content);
    }
  }

  private writeConflictForUndo(
    effectId: string,
    payload: PreimagePlaintextPayload,
    preBytes: Buffer,
    observedHash: string | null,
  ): UndoFileResult {
    // Re-validate parent directory identity & mount containment immediately before writing conflict draft.
    const verified = this.pathGuard.resolveAndValidate(payload.targetPath);
    const parentStat = fs.lstatSync(verified.canonicalParent);
    if (parentStat.isSymbolicLink() || !parentStat.isDirectory() || fs.realpathSync(verified.canonicalParent) !== verified.canonicalParent) {
      throw new Error("SymlinkEscapeDenied: parent directory drifted before conflict undo draft write");
    }
    const draftBytes = payload.existed
      ? preBytes
      : buildDeletedFileConflictNote({
          effectId,
          targetPath: verified.canonicalTarget,
          expectedPostHash: payload.postHash,
          observedHash,
        });
    const conflictPath = writeConflictUndoDraft({
      parentDir: verified.canonicalParent,
      targetPath: verified.canonicalTarget,
      effectId,
      content: draftBytes,
    });
    return {
      status: "ConflictPreservedUserEdit",
      effectId,
      targetPath: verified.canonicalTarget,
      conflictPath,
      expectedPostHash: payload.postHash,
      observedHash,
      originalExisted: payload.existed,
    };
  }

  private dispatchAndFinalizeUndo(
    effectId: string,
    undoEffectId: string,
    payload: PreimagePlaintextPayload,
    preBytes: Buffer,
    restoreBytes: Buffer,
  ): UndoFileResult {
    // Re-validate path right before Ring-0 rename to defend against symlink races.
    const resolved = this.pathGuard.resolveAndValidate(payload.targetPath);
    const dispatched = this.kernel.dispatchFileEffect(undoEffectId, restoreBytes);

    if (dispatched.state === "Reconciled" && dispatched.outcomeDetail === "ConflictDraft") {
      if (dispatched.conflictPath) {
        try {
          fs.unlinkSync(dispatched.conflictPath);
        } catch {
          // ignore cleanup of Ring-0 auto conflict draft before writing canonical undo draft
        }
      }
      const latest = this.pathGuard.readRegularFileChecked(resolved, this.maxFileBytes);
      const observedHash = latest.existed ? sha256Hex(latest.content) : null;
      if (latest.existed) zeroBuffer(latest.content);
      return this.writeConflictForUndo(effectId, payload, preBytes, observedHash);
    }

    if (dispatched.state !== "Confirmed") {
      throw new Error(
        `UndoDispatchFailed: Ring-0 undo ${undoEffectId} ended in state=${dispatched.state} (${dispatched.outcomeDetail ?? "unknown"})`,
      );
    }

    if (payload.existed) {
      if (payload.originalMode !== null) {
        restoreModeNoFollow(resolved.canonicalTarget, payload.originalMode);
      }
      this.preimages.markUndone(effectId, undoEffectId, this.nowMs());
      return {
        status: "Undone",
        effectId,
        undoEffectId,
        targetPath: resolved.canonicalTarget,
        restoredAction: "restored_content",
        preHash: payload.preHash,
        postHash: payload.postHash,
      };
    }

    // Original file did not exist: Ring-0 2PC atomically verified preHash===postHash and replaced target with 0 bytes.
    // Verify the confirmed file is still a 0-byte regular non-symlink file before safe unlink.
    const postConfirm = this.pathGuard.readRegularFileChecked(resolved, this.maxFileBytes);
    if (postConfirm.existed) {
      const isZeroBytes = postConfirm.content.byteLength === 0;
      const postObservedHash = isZeroBytes ? null : sha256Hex(postConfirm.content);
      zeroBuffer(postConfirm.content);
      if (!isZeroBytes) {
        return this.writeConflictForUndo(effectId, payload, preBytes, postObservedHash);
      }
      fs.unlinkSync(resolved.canonicalTarget);
      fsyncDir(resolved.canonicalParent);
    }

    this.preimages.markUndone(effectId, undoEffectId, this.nowMs());
    return {
      status: "Undone",
      effectId,
      undoEffectId,
      targetPath: resolved.canonicalTarget,
      restoredAction: "deleted_created_file",
      preHash: payload.preHash,
      postHash: payload.postHash,
    };
  }

  /**
   * Conflict-safe 1-click undo of a previously Confirmed writeFile effect.
   *  - If current disk SHA-256 === postHash: atomically restores pre-image via a NEW Ring-0 2PC
   *    (and safely removes the file if it did not exist prior to the write).
   *  - If externally edited or deleted: NEVER overwrites user work; writes desired restoration
   *    to `.silan-conflict-undo-*` in the same directory and returns `ConflictPreservedUserEdit`.
   *  - If oversize (> prestateBudgetBytes) and not yet human-authorized: returns `PendingApproval`;
   *    authorize `undoEffectId` and finish via `dispatchPreparedUndo(effectId, undoEffectId)` (or cancel it).
   */
  undoFileEffect(effectId: string, opts?: UndoFileOptions): UndoFileResult {
    const loaded = this.preimages.loadSnapshot(effectId);
    try {
      const { payload, content: preBytes } = loaded;
      if (payload.undoneByEffectId !== null) {
        throw new Error(`EffectAlreadyUndone: ${effectId} was already undone by ${payload.undoneByEffectId}`);
      }

      const origEffect = this.kernel.getEffect(effectId);
      if (!origEffect) {
        throw new Error(`EffectNotFound: Ring-0 effect record missing for ${effectId}`);
      }
      if (
        origEffect.sink_id !== "local_fs" ||
        String(origEffect.target_path) !== payload.targetPath ||
        String(origEffect.post_hash) !== payload.postHash
      ) {
        throw new Error(`EffectPreimageMismatch: Ring-0 effect metadata does not match snapshot for ${effectId}`);
      }
      if (origEffect.state !== "Confirmed") {
        throw new Error(`EffectNotUndoable: effect ${effectId} is in state ${String(origEffect.state)}`);
      }

      const resolved = this.pathGuard.resolveAndValidate(payload.targetPath);
      if (!fs.existsSync(resolved.canonicalParent)) {
        throw new Error(
          `UndoConflictParentDeleted: parent directory of '${path.basename(resolved.canonicalTarget)}' was removed externally`,
        );
      }

      const currentRead = this.pathGuard.readRegularFileChecked(resolved, this.maxFileBytes);
      const observedHash = currentRead.existed ? sha256Hex(currentRead.content) : null;
      if (currentRead.existed) zeroBuffer(currentRead.content);

      if (!currentRead.existed || observedHash !== payload.postHash) {
        return this.writeConflictForUndo(effectId, payload, preBytes, observedHash);
      }

      // Current disk SHA-256 === postHash -> execute a new Ring-0 2PC to atomically restore pre-image.
      const undoEffectId = opts?.undoEffectId ?? `undo_fs_${crypto.randomUUID()}`;
      const restoreBytes = payload.existed ? Buffer.from(preBytes) : Buffer.alloc(0);
      try {
        const cap = this.mintFileWriteCap(resolved.canonicalTarget, opts?.cap);
        const prepared = this.kernel.prepareFileEffect({
          effectId: undoEffectId,
          portId: this.portId,
          declaredClass: "reversible",
          targetPath: resolved.canonicalTarget,
          newContent: restoreBytes,
          mutexTuple: `file:${resolved.canonicalTarget}`,
          cap,
          authorizedByHuman: opts?.authorizedByHuman,
        });

        if (prepared.preHash !== payload.postHash) {
          try {
            this.kernel.cancelEffect(undoEffectId);
          } catch {
            // ignore
          }
          return this.writeConflictForUndo(effectId, payload, preBytes, prepared.preHash);
        }

        if (prepared.state === "Prepared") {
          return {
            status: "PendingApproval",
            effectId,
            undoEffectId,
            targetPath: resolved.canonicalTarget,
            state: prepared.state,
            effectiveClass: prepared.effectiveClass,
          };
        }

        return this.dispatchAndFinalizeUndo(effectId, undoEffectId, payload, preBytes, restoreBytes);
      } finally {
        zeroBuffer(restoreBytes);
      }
    } finally {
      zeroBuffer(loaded.content);
    }
  }

  /**
   * Completes a previously Prepared oversize undo effect after human authorization (`authorizeEffect`).
   */
  dispatchPreparedUndo(effectId: string, undoEffectId: string): UndoFileResult {
    const loaded = this.preimages.loadSnapshot(effectId);
    try {
      const { payload, content: preBytes } = loaded;
      if (payload.undoneByEffectId !== null) {
        throw new Error(`EffectAlreadyUndone: ${effectId} was already undone by ${payload.undoneByEffectId}`);
      }
      const undoEffect = this.kernel.getEffect(undoEffectId);
      if (!undoEffect) {
        throw new Error(`EffectNotFound: Ring-0 undo effect record missing for ${undoEffectId}`);
      }
      if (
        undoEffect.sink_id !== "local_fs" ||
        String(undoEffect.target_path) !== payload.targetPath ||
        String(undoEffect.pre_hash) !== payload.postHash
      ) {
        throw new Error(`UndoEffectMismatch: ${undoEffectId} does not match pre-image for ${effectId}`);
      }
      const restoreBytes = payload.existed ? Buffer.from(preBytes) : Buffer.alloc(0);
      try {
        return this.dispatchAndFinalizeUndo(effectId, undoEffectId, payload, preBytes, restoreBytes);
      } finally {
        zeroBuffer(restoreBytes);
      }
    } finally {
      zeroBuffer(loaded.content);
    }
  }
}
