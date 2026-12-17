import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Microkernel, sha256Hex } from "../packages/kernel/src/index.ts";
import { PlainFolderPort } from "../packages/ports/src/index.ts";
import { KekManager } from "../packages/secrets/src/index.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function setupSpaceEnv(opts?: { prestateBudgetBytes?: number; extraMounts?: string[] }) {
  const dataDir = makeTempDir("silan-fs-data-");
  const mountDir = makeTempDir("silan-fs-mount-");
  const outsideDir = makeTempDir("silan-fs-outside-");
  const compartmentId = "cmp_spc_alpha";

  const kernel = new Microkernel({
    dir: dataDir,
    prestateBudgetBytes: opts?.prestateBudgetBytes,
  });
  kernel.registerPort({
    id: "human-port",
    kind: "human",
    trusted: true,
    externalEgress: false,
    physicalCeiling: "pure_read",
    allowedProvenance: ["stated", "verified"],
  });
  const kekManager = new KekManager({ dataDir });
  kekManager.ensureCompartmentKek(kernel, compartmentId);

  const port = new PlainFolderPort({
    kernel,
    spaceId: "spc_alpha",
    compartmentId,
    mountedFolders: [mountDir, ...(opts?.extraMounts ?? [])],
    secretsDir: kekManager.secretsDir,
  });

  const cleanup = () => {
    kekManager.close();
    kernel.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
    for (const extra of opts?.extraMounts ?? []) {
      fs.rmSync(extra, { recursive: true, force: true });
    }
  };

  return { dataDir, mountDir, outsideDir, compartmentId, kernel, kekManager, port, cleanup };
}

test("FS-1: Whitelisted mounted folder read/write/listDir and strict rejection of outside paths & '..' traversal", () => {
  const siblingPrefixDir = makeTempDir("silan-fs-mount-sibling-");
  const env = setupSpaceEnv();
  try {
    // Prefix-collision sibling directory outside mount must be rejected
    const siblingTarget = path.join(siblingPrefixDir, "leak.txt");
    fs.writeFileSync(siblingTarget, "sibling-secret");
    assert.throws(() => env.port.readFile(siblingTarget), /PathOutsideMountDenied/);
    assert.throws(() => env.port.writeFile(siblingTarget, "hack"), /PathOutsideMountDenied/);

    // Explicit '..' traversal rejected on both read & write
    assert.throws(() => env.port.readFile("../outside.txt"), /PathTraversalDenied/);
    assert.throws(
      () => env.port.writeFile(`${env.mountDir}/sub/../../escape.txt`, "nope"),
      /PathTraversalDenied/,
    );
    // Collapsed path outside mount rejected
    const outsideFile = path.join(env.outsideDir, "outside.txt");
    fs.writeFileSync(outsideFile, "outside");
    assert.throws(() => env.port.readFile(outsideFile), /PathOutsideMountDenied/);
    assert.throws(() => env.port.writeFile(outsideFile, "nope"), /PathOutsideMountDenied/);

    // Valid nested write inside mount (relative path supported when single mount)
    const writeRes = env.port.writeFile("docs/plan.md", "# Draft v1\nHello Silan\n");
    assert.equal(writeRes.state, "Confirmed");
    assert.equal(writeRes.pendingApproval, false);
    assert.equal(writeRes.originalExisted, false);

    const readRes = env.port.readFile(path.join(env.mountDir, "docs", "plan.md"));
    assert.equal(readRes.text, "# Draft v1\nHello Silan\n");
    assert.equal(readRes.sha256, writeRes.postHash);
    assert.equal(readRes.sizeBytes, Buffer.byteLength("# Draft v1\nHello Silan\n"));

    const listedRoot = env.port.listDir();
    assert.deepStrictEqual(
      listedRoot.entries.map((e) => `${e.kind}:${e.name}`),
      ["directory:docs"],
    );
    const listedDocs = env.port.listDir("docs");
    assert.deepStrictEqual(
      listedDocs.entries.map((e) => `${e.kind}:${e.name}`),
      ["file:plan.md"],
    );
  } finally {
    env.cleanup();
    fs.rmSync(siblingPrefixDir, { recursive: true, force: true });
  }
});

test("FS-2: Blocks symlink escape (file, intermediate dir, dangling, hardlink) and sensitive paths (secretsDir, .git/hooks, .git/config)", () => {
  const env = setupSpaceEnv();
  try {
    const outsideSecret = path.join(env.outsideDir, "host-secret.txt");
    fs.writeFileSync(outsideSecret, "TOP_SECRET_OUTSIDE");

    // 1. Direct file symlink pointing outside mount
    const fileLink = path.join(env.mountDir, "link-file.txt");
    fs.symlinkSync(outsideSecret, fileLink);
    assert.throws(() => env.port.readFile(fileLink), /SymlinkEscapeDenied/);
    assert.throws(() => env.port.writeFile(fileLink, "overwrite"), /SymlinkEscapeDenied/);

    // 2. Intermediate directory symlink pointing outside mount (for non-existent child!)
    const dirLink = path.join(env.mountDir, "link-dir");
    fs.symlinkSync(env.outsideDir, dirLink);
    assert.throws(
      () => env.port.writeFile(path.join(dirLink, "brand-new.txt"), "escape"),
      /SymlinkEscapeDenied/,
    );
    assert.equal(fs.existsSync(path.join(env.outsideDir, "brand-new.txt")), false);

    // 3. Dangling symlink pointing to non-existent outside target
    const danglingLink = path.join(env.mountDir, "dangling.txt");
    fs.symlinkSync(path.join(env.outsideDir, "dangling-target.txt"), danglingLink);
    assert.throws(() => env.port.writeFile(danglingLink, "pwn"), /SymlinkEscapeDenied/);
    assert.equal(fs.existsSync(path.join(env.outsideDir, "dangling-target.txt")), false);

    // 4. Symlink pointing into .git/hooks inside mount
    const gitHooksDir = path.join(env.mountDir, ".git", "hooks");
    fs.mkdirSync(gitHooksDir, { recursive: true });
    fs.writeFileSync(path.join(env.mountDir, ".git", "config"), "[core]\n");
    fs.writeFileSync(path.join(gitHooksDir, "pre-commit"), "#!/bin/sh\n");

    const hookLink = path.join(env.mountDir, "innocent-hook");
    fs.symlinkSync(path.join(gitHooksDir, "pre-commit"), hookLink);
    assert.throws(() => env.port.writeFile(hookLink, "#!/bin/sh\npwn\n"), /SymlinkEscapeDenied/);

    // 5. Direct sensitive path blocks: .git/hooks, .git/config, nested .git, .git file, .silan-tmp-*
    assert.throws(
      () => env.port.writeFile(path.join(env.mountDir, ".git", "hooks", "pre-commit"), "pwn"),
      /SensitivePathDenied.*\.git\/hooks/,
    );
    assert.throws(
      () => env.port.readFile(path.join(env.mountDir, ".git", "config")),
      /SensitivePathDenied.*\.git\/config/,
    );
    assert.throws(
      () => env.port.writeFile(path.join(env.mountDir, ".git", "config"), "[core]\nsshCommand=evil\n"),
      /SensitivePathDenied.*\.git\/config/,
    );
    assert.throws(
      () => env.port.writeFile(path.join(env.mountDir, "subrepo", ".git", "hooks", "post-checkout"), "pwn"),
      /SensitivePathDenied.*\.git\/hooks/,
    );
    assert.throws(
      () => env.port.writeFile(path.join(env.mountDir, "subrepo2", ".git"), "gitdir: /tmp/evil\n"),
      /SensitivePathDenied/,
    );
    assert.throws(
      () => env.port.writeFile(path.join(env.mountDir, ".silan-tmp-forged"), "x"),
      /SensitivePathDenied/,
    );

    // 6. Hardlink inside mount to an outside file is rejected
    const hardlinkPath = path.join(env.mountDir, "hardlink.txt");
    fs.linkSync(outsideSecret, hardlinkPath);
    assert.throws(() => env.port.readFile(hardlinkPath), /HardlinkDenied/);
    assert.throws(() => env.port.writeFile(hardlinkPath, "overwrite"), /HardlinkDenied/);

    // 7. Mounting secretsDir or kernelDir itself is rejected; mounting a parent dir containing kernelDir (e.g. $HOME -> ~/.silan) hard-blocks kernel.sqlite, secretsDir & preimageDir!
    assert.throws(
      () =>
        new PlainFolderPort({
          kernel: env.kernel,
          spaceId: "spc_bad",
          compartmentId: env.compartmentId,
          mountedFolders: [env.kekManager.secretsDir],
          secretsDir: env.kekManager.secretsDir,
        }),
      /SensitivePathDenied/,
    );
    assert.throws(
      () =>
        new PlainFolderPort({
          kernel: env.kernel,
          spaceId: "spc_bad_kernel",
          compartmentId: env.compartmentId,
          mountedFolders: [env.dataDir],
          secretsDir: env.kekManager.secretsDir,
        }),
      /SensitivePathDenied.*kernelDir/,
    );

    const homeRoot = makeTempDir("silan-fs-home-");
    const homeDataDir = path.join(homeRoot, ".silan");
    const homeKernel = new Microkernel({ dir: homeDataDir });
    const homeKek = new KekManager({ dataDir: homeDataDir });
    homeKek.ensureCompartmentKek(homeKernel, "cmp_home");
    try {
      const homePort = new PlainFolderPort({
        kernel: homeKernel,
        spaceId: "spc_home",
        compartmentId: "cmp_home",
        mountedFolders: [homeRoot],
        secretsDir: homeKek.secretsDir,
      });
      // Normal user file in $HOME succeeds
      const okWrite = homePort.writeFile(path.join(homeRoot, "notes.txt"), "safe");
      assert.equal(okWrite.state, "Confirmed");
      // Internal Silan dataDir, kernel.sqlite, secretsDir, and preimageDir are ALL hard-blocked!
      assert.throws(
        () => homePort.readFile(path.join(homeDataDir, "kernel.sqlite")),
        /SensitivePathDenied.*kernelDir/,
      );
      assert.throws(
        () => homePort.readFile(path.join(homeKek.secretsDir, "master.key")),
        /SensitivePathDenied.*secretsDir/,
      );
      assert.throws(
        () => homePort.writeFile(path.join(homeKek.secretsDir, "injected"), "x"),
        /SensitivePathDenied.*secretsDir/,
      );
      assert.throws(
        () => homePort.writeFile(path.join(homePort.preimageDir, "forged.json"), "x"),
        /SensitivePathDenied.*preimageDir/,
      );
    } finally {
      homeKek.close();
      homeKernel.close();
      fs.rmSync(homeRoot, { recursive: true, force: true });
    }

    // Symlink to secretsDir inside mount is also blocked
    const secretsLink = path.join(env.mountDir, "secrets-alias");
    fs.symlinkSync(env.kekManager.secretsDir, secretsLink);
    assert.throws(
      () => env.port.readFile(path.join(secretsLink, "master.key")),
      /SymlinkEscapeDenied/,
    );

    // listDir omits symlinks, hardlinks, and .git
    fs.writeFileSync(path.join(env.mountDir, "visible.txt"), "ok");
    const listed = env.port.listDir();
    assert.deepStrictEqual(
      listed.entries.map((e) => e.name),
      ["visible.txt"],
    );
  } finally {
    env.cleanup();
  }
});

test("FS-3: Encrypted pre-image snapshot enforces 0700/0600 permissions, zero plaintext on disk, AAD tamper checks, and KEK shred fail-closed", () => {
  const env = setupSpaceEnv();
  try {
    const target = path.join(env.mountDir, "contract.md");
    const originalSecretContent = "CONFIDENTIAL_PREIMAGE_PLAINTEXT_918273645\nClause 1: Never leak on disk.\n";
    fs.writeFileSync(target, originalSecretContent, { mode: 0o640 });

    const writeRes = env.port.writeFile(target, "UPDATED_V2_CONTENT\n", { effectId: "eff_enc_1" });
    assert.equal(writeRes.state, "Confirmed");
    assert.equal(writeRes.originalExisted, true);

    // Verify 0700 directory and 0600 snapshot file permissions (POSIX)
    if (process.platform !== "win32") {
      const dirMode = fs.lstatSync(env.port.preimageDir).mode & 0o777;
      const fileMode = fs.lstatSync(writeRes.preimagePath).mode & 0o777;
      assert.equal(dirMode, 0o700, `Expected 0700 preimageDir, got 0${dirMode.toString(8)}`);
      assert.equal(fileMode, 0o600, `Expected 0600 snapshot file, got 0${fileMode.toString(8)}`);
    }

    // Verify ZERO plaintext bytes of original content appear in encrypted pre-image file on disk!
    const rawSnapshotBytes = fs.readFileSync(writeRes.preimagePath);
    assert.equal(rawSnapshotBytes.includes(Buffer.from("CONFIDENTIAL_PREIMAGE_PLAINTEXT_918273645")), false);
    assert.equal(rawSnapshotBytes.includes(Buffer.from("Clause 1: Never leak on disk.")), false);
    // Also verify Base64 of original content is NOT stored in cleartext!
    assert.equal(
      rawSnapshotBytes.includes(Buffer.from(Buffer.from(originalSecretContent).toString("base64"))),
      false,
    );

    // Save clean copy of snapshot to test AAD & permission tamper checks
    const backupSnapshot = Buffer.from(rawSnapshotBytes);

    // 1. Permissive 0644 permission must fail closed
    if (process.platform !== "win32") {
      fs.chmodSync(writeRes.preimagePath, 0o644);
      assert.throws(() => env.port.undoFileEffect("eff_enc_1"), /InsecureSecretFile/);
      fs.chmodSync(writeRes.preimagePath, 0o600);
    }

    // 2. Tampering with AAD-bound targetPath fails AES-256-GCM authentication
    const tamperedTargetEnv = JSON.parse(backupSnapshot.toString("utf8")) as Record<string, unknown>;
    tamperedTargetEnv.targetPath = path.join(env.mountDir, "other.md");
    fs.writeFileSync(writeRes.preimagePath, JSON.stringify(tamperedTargetEnv), { mode: 0o600 });
    assert.throws(() => env.port.undoFileEffect("eff_enc_1"), /PreimageAuthFailed/);

    // 3. Tampering with AAD-bound effectId fails closed
    const tamperedEffEnv = JSON.parse(backupSnapshot.toString("utf8")) as Record<string, unknown>;
    tamperedEffEnv.effectId = "eff_swapped";
    fs.writeFileSync(writeRes.preimagePath, JSON.stringify(tamperedEffEnv), { mode: 0o600 });
    assert.throws(() => env.port.undoFileEffect("eff_enc_1"), /PreimageTamperDetected/);

    // 4. Restore valid snapshot, then shred compartment KEK -> undo MUST fail closed (KekUnavailable)!
    fs.writeFileSync(writeRes.preimagePath, backupSnapshot, { mode: 0o600 });
    env.kekManager.deleteCompartmentKek(env.compartmentId, env.kernel);
    assert.throws(() => env.port.undoFileEffect("eff_enc_1"), /KekUnavailable/);
  } finally {
    env.cleanup();
  }
});

test("FS-4: Reversible write -> 1-click byte-accurate undo (existing file & newly-created file) + persistence across restart", () => {
  const env = setupSpaceEnv();
  try {
    // Case A: Existing binary + UTF-8 file restored byte-for-byte (including mode preservation)
    const existingPath = path.join(env.mountDir, "notes.bin");
    const origBytes = Buffer.from([0x00, 0xff, 0x42, 0x73, 0x69, 0x6c, 0x61, 0x6e, 0x0a, 0xfe]);
    fs.writeFileSync(existingPath, origBytes, { mode: 0o640 });

    const w1 = env.port.writeFile(existingPath, Buffer.from("replaced-v2-bytes"), { effectId: "eff_rev_exist" });
    assert.equal(w1.state, "Confirmed");
    assert.equal(w1.originalExisted, true);
    assert.equal(fs.readFileSync(existingPath).toString("utf8"), "replaced-v2-bytes");

    const undo1 = env.port.undoFileEffect("eff_rev_exist");
    assert.equal(undo1.status, "Undone");
    if (undo1.status === "Undone") {
      assert.equal(undo1.restoredAction, "restored_content");
      assert.equal(undo1.preHash, sha256Hex(origBytes));
      assert.ok(env.kernel.getEffect(undo1.undoEffectId), "Undo must record a Ring-0 2PC effect");
      assert.equal(env.kernel.getEffect(undo1.undoEffectId)?.state, "Confirmed");
    }
    assert.deepStrictEqual(fs.readFileSync(existingPath), origBytes);
    // Double undo fails closed cleanly
    assert.throws(() => env.port.undoFileEffect("eff_rev_exist"), /EffectAlreadyUndone/);

    // Case B: Originally non-existent file -> write -> restart kernel/port -> undo safely deletes created file!
    const createdPath = path.join(env.mountDir, "created-fresh.md");
    assert.equal(fs.existsSync(createdPath), false);
    const w2 = env.port.writeFile(createdPath, "fresh-file-content\n", { effectId: "eff_rev_create" });
    assert.equal(w2.state, "Confirmed");
    assert.equal(w2.originalExisted, false);
    assert.equal(fs.readFileSync(createdPath, "utf8"), "fresh-file-content\n");

    // Simulate full process restart (close kernel & kekManager, reopen fresh instances on same dataDir)
    env.kekManager.close();
    env.kernel.close();

    const kernel2 = new Microkernel({ dir: env.dataDir });
    const kek2 = new KekManager({ dataDir: env.dataDir });
    kek2.unlockIntoKernel(kernel2);
    const port2 = new PlainFolderPort({
      kernel: kernel2,
      spaceId: "spc_alpha",
      compartmentId: env.compartmentId,
      mountedFolders: [env.mountDir],
      secretsDir: kek2.secretsDir,
    });
    try {
      const undo2 = port2.undoFileEffect("eff_rev_create");
      assert.equal(undo2.status, "Undone");
      if (undo2.status === "Undone") {
        assert.equal(undo2.restoredAction, "deleted_created_file");
        assert.equal(kernel2.getEffect(undo2.undoEffectId)?.state, "Confirmed");
      }
      assert.equal(fs.existsSync(createdPath), false, "Newly-created file must be deleted on undo");
    } finally {
      kek2.close();
      kernel2.close();
    }
  } finally {
    fs.rmSync(env.dataDir, { recursive: true, force: true });
    fs.rmSync(env.mountDir, { recursive: true, force: true });
    fs.rmSync(env.outsideDir, { recursive: true, force: true });
  }
});

test("FS-5: External user edit before undo preserves human edit untouched and writes .silan-conflict-undo-* draft", () => {
  const env = setupSpaceEnv();
  try {
    // Case 1: Existing file -> write -> human edits externally -> undo MUST NOT clobber human edit!
    const docPath = path.join(env.mountDir, "memo.md");
    const v1 = "Version 1 original text\n";
    const v2 = "Version 2 agent edit\n";
    const humanEdit = "Version 3 human manual revision — DO NOT OVERWRITE!\n";
    fs.writeFileSync(docPath, v1, "utf8");

    const w1 = env.port.writeFile(docPath, v2, { effectId: "eff_conflict_1" });
    assert.equal(w1.state, "Confirmed");
    fs.writeFileSync(docPath, humanEdit, "utf8");

    const res1 = env.port.undoFileEffect("eff_conflict_1");
    assert.equal(res1.status, "ConflictPreservedUserEdit");
    if (res1.status === "ConflictPreservedUserEdit") {
      assert.equal(res1.originalExisted, true);
      assert.equal(res1.expectedPostHash, sha256Hex(v2));
      assert.equal(res1.observedHash, sha256Hex(humanEdit));
      assert.equal(path.dirname(res1.conflictPath), fs.realpathSync(env.mountDir));
      assert.ok(path.basename(res1.conflictPath).startsWith(".silan-conflict-undo-"));
      assert.equal(fs.readFileSync(res1.conflictPath, "utf8"), v1, "Conflict draft must contain desired v1 content");
    }
    assert.equal(fs.readFileSync(docPath, "utf8"), humanEdit, "Human manual edit MUST remain 100% intact");

    // Case 2: Newly created file -> human edits externally -> undo MUST NOT delete human's file!
    const freshPath = path.join(env.mountDir, "new-notes.md");
    const w2 = env.port.writeFile(freshPath, "Agent draft\n", { effectId: "eff_conflict_new" });
    assert.equal(w2.state, "Confirmed");
    const humanAdded = "Agent draft\nPlus crucial human notes\n";
    fs.writeFileSync(freshPath, humanAdded, "utf8");

    const res2 = env.port.undoFileEffect("eff_conflict_new");
    assert.equal(res2.status, "ConflictPreservedUserEdit");
    if (res2.status === "ConflictPreservedUserEdit") {
      assert.equal(res2.originalExisted, false);
      assert.ok(path.basename(res2.conflictPath).startsWith(".silan-conflict-undo-"));
      assert.ok(fs.readFileSync(res2.conflictPath, "utf8").includes("did NOT exist prior"));
    }
    assert.equal(fs.readFileSync(freshPath, "utf8"), humanAdded, "Human-modified created file MUST NOT be deleted");

    // Case 3: Externally deleted file -> undo writes conflict draft instead of silently resurrecting
    const deletedPath = path.join(env.mountDir, "deleted-by-user.md");
    fs.writeFileSync(deletedPath, "Original before delete\n", "utf8");
    const w3 = env.port.writeFile(deletedPath, "Agent wrote this\n", { effectId: "eff_conflict_del" });
    assert.equal(w3.state, "Confirmed");
    fs.unlinkSync(deletedPath);

    const res3 = env.port.undoFileEffect("eff_conflict_del");
    assert.equal(res3.status, "ConflictPreservedUserEdit");
    if (res3.status === "ConflictPreservedUserEdit") {
      assert.equal(res3.observedHash, null);
      assert.equal(fs.readFileSync(res3.conflictPath, "utf8"), "Original before delete\n");
    }
    assert.equal(fs.existsSync(deletedPath), false, "User deletion must be respected");
  } finally {
    env.cleanup();
  }
});

test("FS-6: Oversize auto-escalation enters Prepared (PendingApproval) and respects authority_epoch flip revocation", () => {
  const env = setupSpaceEnv({ prestateBudgetBytes: 32 });
  try {
    const bigPath = path.join(env.mountDir, "oversize.txt");
    fs.writeFileSync(bigPath, "A".repeat(64), "utf8");

    // Exceeds prestateBudgetBytes (32) -> Ring-0 auto-escalates to irreversible/Prepared!
    const prep = env.port.writeFile(bigPath, "B".repeat(64), { effectId: "eff_oversize_1" });
    assert.equal(prep.state, "Prepared");
    assert.equal(prep.pendingApproval, true);
    assert.equal(prep.effectiveClass, "irreversible");
    assert.equal(fs.readFileSync(bigPath, "utf8"), "A".repeat(64), "File must not change before human approval");

    // Human approves & dispatches
    env.kernel.authorizeEffect("eff_oversize_1", "human-port");
    const disp = env.port.dispatchPreparedWrite("eff_oversize_1", "B".repeat(64));
    assert.equal(disp.state, "Confirmed");
    assert.equal(fs.readFileSync(bigPath, "utf8"), "B".repeat(64));

    // Second oversize write, authorized, then Mandate flip bumps authority_epoch -> RevokedPreDispatch!
    const prep2 = env.port.writeFile(bigPath, "C".repeat(64), { effectId: "eff_oversize_revoked" });
    assert.equal(prep2.state, "Prepared");
    env.kernel.authorizeEffect("eff_oversize_revoked", "human-port");
    env.kernel.bumpAuthorityEpoch(true);
    const disp2 = env.port.dispatchPreparedWrite("eff_oversize_revoked", "C".repeat(64));
    assert.equal(disp2.state, "Reconciled");
    assert.equal(disp2.outcomeDetail, "RevokedPreDispatch");
    assert.equal(fs.readFileSync(bigPath, "utf8"), "B".repeat(64), "Revoked write must never touch disk");

    // B1 regression: undoing an oversize (> prestateBudgetBytes) file completes via PendingApproval -> authorize -> dispatchPreparedUndo AND leaves zero live mutex locks!
    const undoPending = env.port.undoFileEffect("eff_oversize_1");
    assert.equal(undoPending.status, "PendingApproval");
    if (undoPending.status === "PendingApproval") {
      env.kernel.authorizeEffect(undoPending.undoEffectId, "human-port");
      const undoDone = env.port.dispatchPreparedUndo("eff_oversize_1", undoPending.undoEffectId);
      assert.equal(undoDone.status, "Undone");
      if (undoDone.status === "Undone") {
        assert.equal(undoDone.restoredAction, "restored_content");
      }
    }
    assert.equal(fs.readFileSync(bigPath, "utf8"), "A".repeat(64));

    // Verify no stale live mutex lock remains: a follow-up write + direct authorizedByHuman undo both succeed!
    const wAfter = env.port.writeFile(bigPath, "D".repeat(64), {
      effectId: "eff_oversize_after",
      authorizedByHuman: true,
    });
    assert.equal(wAfter.state, "Confirmed");
    const undoDirect = env.port.undoFileEffect("eff_oversize_after", { authorizedByHuman: true });
    assert.equal(undoDirect.status, "Undone");
    assert.equal(fs.readFileSync(bigPath, "utf8"), "A".repeat(64));
  } finally {
    env.cleanup();
  }
});
