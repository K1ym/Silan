import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { DaemonStore } from "../apps/daemon/src/store.ts";
import {
  createLivingSynthesis,
  LivingSynthesisStore,
  TensionCardStore,
} from "../packages/cognition/src/index.ts";
import { Microkernel } from "../packages/kernel/src/index.ts";
import { MemoryProjectionStore } from "../packages/memory/src/index.ts";
import {
  BACKUP_ARCHIVE_MAGIC,
  BackupAuthenticationError,
  BackupIntegrityError,
  BackupValidationError,
  createEncryptedBackup,
  exportOpenArchive,
  restoreEncryptedBackup,
  RestoreTargetNotEmptyError,
} from "../packages/ports/src/backup/index.ts";
import { CredentialVault, KekManager } from "../packages/secrets/src/index.ts";

function buildLiveSilanDataDir() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "silan-v03-backup-"));
  const dataDir = path.join(root, "data");
  fs.mkdirSync(dataDir, { recursive: true });

  const kernel = new Microkernel({ dir: dataDir, ballastBytes: 16_384 });
  kernel.registerPort({
    id: "human:lev",
    kind: "human",
    trusted: true,
    externalEgress: false,
    physicalCeiling: "pure_read",
    allowedProvenance: ["stated", "verified"],
  });
  const kekManager = new KekManager({ dataDir });
  kekManager.ensureCompartmentKek(kernel, "cmp_spc_alpha");
  kernel.appendRecord({
    id: "rec_alpha_1",
    compartment: "cmp_spc_alpha",
    worldScope: "real",
    modality: "Is",
    provenance: "stated",
    portId: "human:lev",
    plaintext: "Ring-0 anchored fact in active WAL mode.",
  });
  kernel.appendRecord({
    id: "rec_alpha_2",
    compartment: "cmp_spc_alpha",
    worldScope: "real",
    modality: "Ought",
    provenance: "verified",
    portId: "human:lev",
    plaintext: "Second chained record verifying V-chain continuity.",
  });

  const vault = new CredentialVault({ secretsDir: kekManager.secretsDir });
  const secretValue = "sk-live-SUPER_SECRET_VAULT_CREDENTIAL_999999";
  vault.storeSecret({
    name: "openai_api_key",
    spaceId: null,
    kind: "api_key",
    value: secretValue,
  });

  const daemonStore = new DaemonStore({ dataDir });
  const space = daemonStore.createSpace(
    {
      id: "spc_alpha",
      name: "Project Alpha: Q4 Launch",
      description: "Core launch plan with zero lock-in.",
      status: "active",
      compartmentId: "cmp_spc_alpha",
      mountedFolders: [],
      isCodeSpace: false,
      tags: ["launch", "q4"],
    },
    1,
  );
  daemonStore.createDeliberation(
    {
      id: "dlb_alpha_1",
      spaceId: space.id,
      question: "Which storage engine to adopt?",
      chosenOption: "Local SQLite with WAL",
      rationale: "Zero external services and instant local recovery.",
      rejectedOptions: [{ option: "Managed cloud DB", reason: "Violates local-first sovereignty" }],
      assumptions: ["Single-authoritative daemon"],
      flipConditions: [{ id: "fc_1", condition: "Multi-region concurrent write needed", triggered: false }],
      evidenceQuotes: ["Local SQLite benchmarks < 2ms"],
    },
    1,
  );
  daemonStore.createCommitment(
    {
      id: "cmt_alpha_1",
      spaceId: space.id,
      direction: "owed_by_me",
      posture: "drive",
      status: "accepted",
      title: "Send launch checklist to partners",
      counterparty: "Partner Ops",
      dueAtMs: 1_760_500_000_000,
    },
    1,
  );

  const cogPath = path.join(dataDir, "cognition.sqlite");
  const memoryStore = new MemoryProjectionStore({ dbPath: cogPath });
  memoryStore.upsertEntry({
    id: "mem_alpha_1",
    compartmentId: "cmp_spc_alpha",
    scope: "space",
    spaceId: space.id,
    layer: "L0",
    title: "Non-negotiable privacy rule",
    content: "Never ship raw credentials inside default backups.",
    provenance: "stated",
    evidenceQuote: "Zero plaintext keys in default archive",
    confidence: 1,
    pinned: true,
    tags: ["privacy"],
  });
  memoryStore.upsertEntry({
    id: "mem_global_1",
    compartmentId: "cmp_global",
    scope: "global",
    spaceId: null,
    layer: "L0",
    title: "Writing style preference",
    content: "Prefer concise, direct prose with concrete numbers.",
    provenance: "stated",
    evidenceQuote: "Keep prose concise",
    confidence: 0.95,
  });

  const synthesisStore = new LivingSynthesisStore({ db: memoryStore.getDatabase() });
  synthesisStore.save(
    createLivingSynthesis({
      id: "syn_alpha_1",
      spaceId: space.id,
      compartmentId: "cmp_spc_alpha",
      sections: {
        goalAndJudgment: [
          { text: "Ship v0.3 backend with full data sovereignty.", evidenceQuote: "v0.3 plan", humanStated: true },
        ],
        verifiedFacts: [{ text: "VACUUM INTO avoids WAL corruption.", evidenceQuote: "SQLite docs" }],
      },
    }),
  );

  const tensionStore = new TensionCardStore({ db: memoryStore.getDatabase() });
  tensionStore.saveCard({
    id: "tc_alpha_1",
    spaceId: space.id,
    compartmentId: "cmp_spc_alpha",
    predicate: "privacy_vs_utility",
    deNounedSkeleton: "Protecting local secrets against accidental disclosure while enabling fast recovery",
    anchor: "backup-boundary",
    evidenceQuote: "Exclude master.key by default",
    confidence: 0.9,
  });

  return {
    root,
    dataDir,
    secretValue,
    cleanup() {
      tensionStore.close();
      synthesisStore.close();
      memoryStore.close();
      daemonStore.close();
      vault.close();
      kekManager.close();
      kernel.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

test("BACKUP-1: Live WAL VACUUM INTO encrypted backup excludes master.key/secrets by default & restores cleanly with verified Ring-0 chain", () => {
  const fixture = buildLiveSilanDataDir();
  try {
    const archivePath = path.join(fixture.root, "silan-backup.slnbk");
    const passphrase = "correct-horse-battery-staple-2026!";

    // Create encrypted backup WHILE kernel, daemonStore, memoryStore & vault remain open in WAL mode!
    const created = createEncryptedBackup({
      dataDir: fixture.dataDir,
      outputPath: archivePath,
      passphrase,
    });

    assert.equal(created.formatVersion, 1);
    assert.equal(created.includesSecrets, false);
    assert.equal(created.manifest.secretWarning, undefined);
    assert.ok(created.manifest.summary.sqliteCount >= 3, "Expected kernel, daemon, cognition sqlite snapshots");
    assert.equal(created.manifest.summary.secretCount, 0);

    // Strictly verify ZERO secret paths in manifest and ZERO plaintext secret bytes in archive
    const manifestPaths = created.manifest.entries.map((e) => e.relativePath);
    assert.ok(manifestPaths.includes("kernel.sqlite"));
    assert.ok(manifestPaths.includes("daemon.sqlite"));
    assert.ok(manifestPaths.includes("cognition.sqlite"));
    for (const p of manifestPaths) {
      assert.equal(p.includes("master.key"), false, `Default backup must exclude master.key (found ${p})`);
      assert.equal(p.startsWith("secrets/"), false, `Default backup must exclude secrets/ (found ${p})`);
      assert.equal(p.endsWith(".sec"), false, `Default backup must exclude .sec files (found ${p})`);
    }
    const rawArchive = fs.readFileSync(archivePath);
    assert.equal(rawArchive.includes(Buffer.from(fixture.secretValue, "utf8")), false);

    // Restore into clean target directory
    const restoreDir = path.join(fixture.root, "restored-data");
    const restored = restoreEncryptedBackup({
      archivePath,
      targetDir: restoreDir,
      passphrase,
    });

    assert.equal(restored.formatVersion, 1);
    assert.equal(restored.includesSecrets, false);
    assert.equal(restored.verifiedChecksums, created.entriesCount);
    assert.equal(restored.sqliteIntegrityChecked, created.manifest.summary.sqliteCount);
    assert.equal(restored.kernelChainValid, true);
    assert.equal(restored.kernelChainCount, 2);
    assert.equal(fs.existsSync(path.join(restoreDir, "secrets")), false);
    assert.equal(fs.existsSync(path.join(restoreDir, "secrets", "master.key")), false);

    // Verify restored daemon + cognition databases contain exact live records
    const restoredDaemon = new DaemonStore({ dataDir: restoreDir });
    const restoredMem = new MemoryProjectionStore({ dbPath: path.join(restoreDir, "cognition.sqlite") });
    try {
      const spaces = restoredDaemon.listSpaces();
      assert.equal(spaces.length, 1);
      assert.equal(spaces[0].name, "Project Alpha: Q4 Launch");
      assert.equal(restoredDaemon.listDeliberations(spaces[0].id).length, 1);
      assert.equal(restoredDaemon.listCommitments(spaces[0].id).length, 1);

      const hits = restoredMem.searchMemory(
        { query: "credentials" },
        { actorId: "human:lev", spaceId: spaces[0].id },
      );
      assert.equal(hits.length, 1);
      assert.equal(hits[0].entry.id, "mem_alpha_1");
    } finally {
      restoredMem.close();
      restoredDaemon.close();
    }
  } finally {
    fixture.cleanup();
  }
});

test("BACKUP-2: Rejects wrong passphrase, ciphertext/tag/header-AAD tampering, non-empty targetDir & tampered Ring-0 chain", () => {
  const fixture = buildLiveSilanDataDir();
  try {
    const archivePath = path.join(fixture.root, "silan-sec.slnbk");
    const passphrase = "strong-passphrase-alpha-42";
    createEncryptedBackup({
      dataDir: fixture.dataDir,
      outputPath: archivePath,
      passphrase,
    });

    // 1. Wrong passphrase rejected cleanly without creating targetDir
    const wrongPassTarget = path.join(fixture.root, "wrong-pass-target");
    assert.throws(
      () => restoreEncryptedBackup({ archivePath, targetDir: wrongPassTarget, passphrase: "wrong-passphrase-999" }),
      BackupAuthenticationError,
    );
    assert.equal(fs.existsSync(wrongPassTarget), false);

    // 2. Single-bit flip in ciphertext rejected
    const originalBytes = fs.readFileSync(archivePath);
    const tamperedCtPath = path.join(fixture.root, "tampered-ct.slnbk");
    const tamperedCt = Buffer.from(originalBytes);
    tamperedCt[tamperedCt.byteLength - 5] ^= 0x01;
    fs.writeFileSync(tamperedCtPath, tamperedCt);
    assert.throws(
      () =>
        restoreEncryptedBackup({
          archivePath: tamperedCtPath,
          targetDir: path.join(fixture.root, "t-ct"),
          passphrase,
        }),
      BackupAuthenticationError,
    );

    // 3. Single-bit flip in public header JSON (AAD-bound) rejected
    const tamperedHdrPath = path.join(fixture.root, "tampered-hdr.slnbk");
    const tamperedHdr = Buffer.from(originalBytes);
    tamperedHdr[14] ^= 0x01;
    fs.writeFileSync(tamperedHdrPath, tamperedHdr);
    assert.throws(
      () =>
        restoreEncryptedBackup({
          archivePath: tamperedHdrPath,
          targetDir: path.join(fixture.root, "t-hdr"),
          passphrase,
        }),
      BackupAuthenticationError,
    );

    // 4. Non-empty target directory rejected before writing anything
    const nonEmptyDir = path.join(fixture.root, "non-empty");
    fs.mkdirSync(nonEmptyDir, { recursive: true });
    fs.writeFileSync(path.join(nonEmptyDir, "existing.txt"), "keep me");
    assert.throws(
      () => restoreEncryptedBackup({ archivePath, targetDir: nonEmptyDir, passphrase }),
      RestoreTargetNotEmptyError,
    );
    assert.equal(fs.readFileSync(path.join(nonEmptyDir, "existing.txt"), "utf8"), "keep me");

    // 5. Explicit opt-in includeSecrets: true writes warning in manifest & restores with 0700/0600 permissions
    const withSecretsArchive = path.join(fixture.root, "with-secrets.slnbk");
    const withSec = createEncryptedBackup({
      dataDir: fixture.dataDir,
      outputPath: withSecretsArchive,
      passphrase,
      includeSecrets: true,
    });
    assert.equal(withSec.includesSecrets, true);
    assert.ok(withSec.manifest.secretWarning && withSec.manifest.secretWarning.includes("WARNING"));
    assert.ok(withSec.manifest.entries.some((e) => e.relativePath === "secrets/master.key"));

    const restoredWithSecDir = path.join(fixture.root, "restored-with-sec");
    const secRestore = restoreEncryptedBackup({
      archivePath: withSecretsArchive,
      targetDir: restoredWithSecDir,
      passphrase,
    });
    assert.equal(secRestore.includesSecrets, true);
    const restoredMasterKey = path.join(restoredWithSecDir, "secrets", "master.key");
    assert.equal(fs.existsSync(restoredMasterKey), true);
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(path.join(restoredWithSecDir, "secrets")).mode & 0o777, 0o700);
      assert.equal(fs.statSync(restoredMasterKey).mode & 0o777, 0o600);
    }

    // 6. Corrupt Ring-0 hash chain inside a valid encrypted archive is caught post-restore and targetDir stays clean!
    const brokenSrcDir = path.join(fixture.root, "broken-chain-src");
    fs.mkdirSync(brokenSrcDir, { recursive: true });
    fs.copyFileSync(path.join(restoredWithSecDir, "kernel.sqlite"), path.join(brokenSrcDir, "kernel.sqlite"));
    const kdb = new DatabaseSync(path.join(brokenSrcDir, "kernel.sqlite"));
    kdb.exec(`UPDATE records SET chain_hash = 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef' WHERE id = 'rec_alpha_1'`);
    kdb.close();

    const brokenArchive = path.join(fixture.root, "broken-chain.slnbk");
    createEncryptedBackup({ dataDir: brokenSrcDir, outputPath: brokenArchive, passphrase });
    const brokenTarget = path.join(fixture.root, "broken-target");
    assert.throws(
      () => restoreEncryptedBackup({ archivePath: brokenArchive, targetDir: brokenTarget, passphrase }),
      (err: unknown) => err instanceof BackupIntegrityError && err.code === "kernel_chain_invalid",
    );
    assert.equal(fs.existsSync(brokenTarget), false, "Failed chain verification must leave targetDir uncommitted");
  } finally {
    fixture.cleanup();
  }
});

test("BACKUP-3: Lossless open export writes readable Markdown (YAML frontmatter) + JSON with zero vendor lock-in & zero secrets", () => {
  const fixture = buildLiveSilanDataDir();
  try {
    const exportDir = path.join(fixture.root, "open-export");
    const summary = exportOpenArchive({
      dataDir: fixture.dataDir,
      outputDir: exportDir,
      sources: {
        notes: [
          {
            id: "note_launch_1",
            spaceId: "spc_alpha",
            title: "Launch Checklist --- \"Final\"",
            revision: 3,
            tags: ["launch"],
            blocks: [
              { id: "b1", author: "user", text: "## Milestones\nShip encrypted backup." },
              { id: "b2", author: "silan", text: "Verified zero plaintext keys in archive." },
            ],
          },
        ],
      },
    });

    assert.equal(summary.formatVersion, 1);
    assert.equal(summary.excludedSecrets, true);
    assert.equal(summary.counts.spaces, 1);
    assert.equal(summary.counts.notes, 1);
    assert.equal(summary.counts.memories, 2);
    assert.equal(summary.counts.syntheses, 1);
    assert.equal(summary.counts.deliberations, 1);
    assert.equal(summary.counts.commitments, 1);
    assert.equal(summary.counts.tensions, 1);

    // Verify JSON collections are lossless and parseable
    const exportedSpaces = JSON.parse(fs.readFileSync(path.join(exportDir, "data", "spaces.json"), "utf8")) as Array<{
      id: string;
    }>;
    assert.equal(exportedSpaces[0].id, "spc_alpha");

    // Verify Markdown files with YAML frontmatter exist and contain human-readable content
    const noteFile = summary.files.find((f) => f.endsWith("notes/note_launch_1.md"));
    assert.ok(noteFile, "Expected exported Markdown note file");
    const noteMd = fs.readFileSync(path.join(exportDir, noteFile), "utf8");
    assert.ok(noteMd.startsWith("---\n"), "Note export must begin with YAML frontmatter");
    assert.ok(noteMd.includes('title: "Launch Checklist --- \\"Final\\""'), "YAML special chars must be safely quoted");
    assert.ok(noteMd.includes("Ship encrypted backup."));

    const synFile = summary.files.find((f) => f.endsWith("/synthesis.md"));
    assert.ok(synFile);
    assert.ok(fs.readFileSync(path.join(exportDir, synFile), "utf8").includes("VACUUM INTO avoids WAL corruption."));
    assert.ok(summary.files.includes("global/memories.md"));

    // Scan ALL exported files to verify 0 plaintext vault credentials and 0 master.key material leaked
    for (const rel of summary.files) {
      assert.equal(rel.includes("master.key"), false);
      assert.equal(rel.includes("secrets/"), false);
      const raw = fs.readFileSync(path.join(exportDir, rel), "utf8");
      assert.equal(raw.includes(fixture.secretValue), false, `Secret value leaked into open export file ${rel}`);
    }
  } finally {
    fixture.cleanup();
  }
});

test("BACKUP-4 (B5 & KDF-DoS Regression): Enforces consistent size limit on create & restore, rejects 8 GiB scrypt header DoS & disambiguates note slugs", () => {
  const fixture = buildLiveSilanDataDir();
  try {
    const passphrase = "strong-passphrase-alpha-42";
    const tooSmallLimitPath = path.join(fixture.root, "oversize.slnbk");

    // 1. Create enforces maxUncompressedBytes loudly instead of emitting an unrestorable archive
    assert.throws(
      () =>
        createEncryptedBackup({
          dataDir: fixture.dataDir,
          outputPath: tooSmallLimitPath,
          passphrase,
          maxUncompressedBytes: 4096,
        }),
      (err: unknown) => err instanceof BackupValidationError && err.code === "backup_size_limit_exceeded",
    );

    // 2. Restoring a valid archive under a smaller maxUncompressedBytes gives actionable size error (not "corrupt")
    const validPath = path.join(fixture.root, "valid-for-limit.slnbk");
    createEncryptedBackup({
      dataDir: fixture.dataDir,
      outputPath: validPath,
      passphrase,
    });
    assert.throws(
      () =>
        restoreEncryptedBackup({
          archivePath: validPath,
          targetDir: path.join(fixture.root, "limit-target"),
          passphrase,
          maxUncompressedBytes: 4096,
        }),
      (err: unknown) => err instanceof BackupValidationError && err.code === "backup_size_limit_exceeded",
    );

    // 3. Crafted unauthenticated header requesting N=1048576, r=64 (~8 GiB scrypt RAM) is rejected immediately
    const evilHeader = Buffer.from(
      JSON.stringify({
        formatVersion: 1,
        cipher: "aes-256-gcm",
        compression: "gzip",
        kdf: { algorithm: "scrypt", N: 1_048_576, r: 64, p: 1, keyLen: 32 },
        saltHex: "00".repeat(16),
        ivHex: "11".repeat(12),
      }),
      "utf8",
    );
    const evilLen = Buffer.alloc(4);
    evilLen.writeUInt32BE(evilHeader.byteLength, 0);
    const evilArchive = Buffer.concat([BACKUP_ARCHIVE_MAGIC, evilLen, evilHeader, Buffer.alloc(32, 0)]);
    const evilPath = path.join(fixture.root, "kdf-dos.slnbk");
    fs.writeFileSync(evilPath, evilArchive);
    assert.throws(
      () =>
        restoreEncryptedBackup({
          archivePath: evilPath,
          targetDir: path.join(fixture.root, "dos-target"),
          passphrase,
        }),
      BackupAuthenticationError,
    );

    // 4. Open export disambiguates colliding note ID slugs (zero silent overwrite)
    const collisionDir = path.join(fixture.root, "open-collision");
    const exp = exportOpenArchive({
      dataDir: fixture.dataDir,
      outputDir: collisionDir,
      sources: {
        notes: [
          { id: "note/a", spaceId: "spc_alpha", title: "First Note", markdown: "Alpha body" },
          { id: "note a", spaceId: "spc_alpha", title: "Second Note", markdown: "Beta body" },
        ],
      },
    });
    const noteFiles = exp.files.filter((f) => f.includes("/notes/"));
    assert.equal(noteFiles.length, 2, "Colliding note slugs must produce 2 distinct files");
    const contents = noteFiles.map((f) => fs.readFileSync(path.join(collisionDir, f), "utf8")).join("\n");
    assert.ok(contents.includes("Alpha body") && contents.includes("Beta body"));
  } finally {
    fixture.cleanup();
  }
});
