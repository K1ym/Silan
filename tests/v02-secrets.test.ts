import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Microkernel } from "../packages/kernel/src/index.ts";
import {
  CredentialVault,
  KekManager,
  OutputRedactor,
  PreSendSecretScanner,
} from "../packages/secrets/src/index.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function registerStandardPort(kernel: Microkernel): void {
  kernel.registerPort({
    id: "test-port",
    kind: "deterministic",
    trusted: true,
    externalEgress: false,
    physicalCeiling: "pure_read",
    allowedProvenance: ["stated", "verified"],
  });
}

test("SECRETS-1: Persistent 0600 KekManager survives full kernel restart and zeroes RAM KEKs on close", () => {
  const dir = makeTempDir("silan-kek-restart-");
  try {
    // Session 1: create KEK, append encrypted Ring-0 record, close and verify RAM zeroing
    const k1 = new Microkernel({ dir });
    registerStandardPort(k1);
    const mgr1 = new KekManager({ dataDir: dir });
    const { created, registeredBuffer } = mgr1.ensureCompartmentKek(k1, "space:alpha");
    assert.equal(created, true);
    assert.ok(registeredBuffer.some((b) => b !== 0), "Active KEK should have non-zero random bytes");

    // Verify 0700 directory and 0600 key files on POSIX
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(mgr1.secretsDir).mode & 0o777, 0o700);
      assert.equal(fs.statSync(mgr1.masterKeyPath).mode & 0o777, 0o600);
      assert.equal(fs.statSync(mgr1.envelopePath).mode & 0o777, 0o600);
    }

    const secretNote = "Top secret quarterly memo — must decrypt after restart";
    k1.appendRecord({
      id: "rec_alpha_1",
      compartment: "space:alpha",
      worldScope: "real",
      modality: "Is",
      provenance: "stated",
      portId: "test-port",
      plaintext: secretNote,
      sensitive: true,
    });
    assert.equal(k1.readPlaintext("rec_alpha_1", "space:alpha"), secretNote);

    mgr1.close();
    assert.equal(mgr1.isLocked(), true);
    assert.ok(
      registeredBuffer.every((b) => b === 0),
      "Ring-0 KEK buffer must be physically zeroed on KekManager.close()",
    );
    k1.close();

    // Session 2: fresh Microkernel + fresh KekManager automatically unlocks prior KEK and decrypts old record
    const k2 = new Microkernel({ dir });
    registerStandardPort(k2);
    const mgr2 = new KekManager({ dataDir: dir });
    const unlocked = mgr2.unlockIntoKernel(k2);
    assert.deepStrictEqual(unlocked.unlockedKekIds, ["space:alpha"]);
    assert.equal(k2.readPlaintext("rec_alpha_1", "space:alpha"), secretNote);

    // Delete compartment KEK removes it from disk and Ring-0 RAM
    mgr2.ensureCompartmentKek(k2, "space:beta");
    assert.equal(mgr2.deleteCompartmentKek("space:alpha", k2), true);
    assert.throws(() => k2.getActiveKekBuffer("space:alpha"), /KekUnavailable/);
    assert.ok(k2.getActiveKekBuffer("space:beta").byteLength === 32);

    mgr2.close();
    k2.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("SECRETS-2: KekManager passphrase scrypt mode, AAD tamper rejection & insecure 0644 permission fail-closed", () => {
  const dir = makeTempDir("silan-kek-hardening-");
  try {
    // Passphrase mode writes NO master.key file
    const k1 = new Microkernel({ dir });
    registerStandardPort(k1);
    const mgr1 = new KekManager({ dataDir: dir, passphrase: "correct-horse-battery-staple" });
    mgr1.ensureCompartmentKek(k1, "cmp:one");
    mgr1.ensureCompartmentKek(k1, "cmp:two");
    assert.equal(fs.existsSync(mgr1.masterKeyPath), false, "Passphrase mode must not write master.key");
    k1.appendRecord({
      id: "r1",
      compartment: "cmp:one",
      worldScope: "real",
      modality: "Is",
      provenance: "stated",
      portId: "test-port",
      plaintext: "Passphrase protected content",
      sensitive: true,
    });
    mgr1.close();
    k1.close();

    // Wrong passphrase fails closed
    const kWrong = new Microkernel({ dir });
    const mgrWrong = new KekManager({ dataDir: dir, passphrase: "wrong-passphrase" });
    assert.throws(() => mgrWrong.unlockIntoKernel(kWrong));
    mgrWrong.close();
    kWrong.close();

    // Right passphrase succeeds
    const kRight = new Microkernel({ dir });
    const mgrRight = new KekManager({ dataDir: dir, passphrase: "correct-horse-battery-staple" });
    mgrRight.unlockIntoKernel(kRight);
    assert.equal(kRight.readPlaintext("r1", "cmp:one"), "Passphrase protected content");
    const envPath = mgrRight.envelopePath;
    mgrRight.close();
    kRight.close();

    // Tampering with AAD by swapping wrapped KEK envelope between cmp:one and cmp:two must fail GCM auth
    const parsed = JSON.parse(fs.readFileSync(envPath, "utf8")) as {
      envelopes: Record<string, unknown>;
    };
    const origTwo = parsed.envelopes["cmp:two"];
    parsed.envelopes["cmp:two"] = parsed.envelopes["cmp:one"];
    parsed.envelopes["cmp:one"] = origTwo;
    fs.writeFileSync(envPath, JSON.stringify(parsed), { mode: 0o600 });
    fs.chmodSync(envPath, 0o600);

    const kTamper = new Microkernel({ dir });
    const mgrTamper = new KekManager({ dataDir: dir, passphrase: "correct-horse-battery-staple" });
    assert.throws(() => mgrTamper.unlockIntoKernel(kTamper));
    mgrTamper.close();
    kTamper.close();

    // Loosening file permissions to 0644 must fail closed on POSIX
    if (process.platform !== "win32") {
      fs.chmodSync(envPath, 0o644);
      const kPerm = new Microkernel({ dir });
      const mgrPerm = new KekManager({ dataDir: dir, passphrase: "correct-horse-battery-staple" });
      assert.throws(() => mgrPerm.unlockIntoKernel(kPerm), /InsecureSecretFile/);
      mgrPerm.close();
      kPerm.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("SECRETS-3: CredentialVault enforces strict space isolation, zero plaintext in SQLite, 0600 files, rotation & revocation", async () => {
  const dir = makeTempDir("silan-vault-");
  try {
    const externalValues = new Map<string, string>([["op://Personal/GitHub/pat", "ghp_external_1234567890abcdef1234"]]);
    const vault = new CredentialVault({
      dataDir: dir,
      externalResolver: (ref) => {
        const v = externalValues.get(ref);
        if (!v) throw new Error("NotFound");
        return v;
      },
    });

    const rawGlobal = "sk-proj-GLOBAL_SECRET_VALUE_9876543210";
    const rawSpaceA = "sk-ant-SPACE_A_ONLY_SECRET_1122334455";
    const rawSpaceB = "sk-ant-SPACE_B_ONLY_SECRET_6677889900";

    const mGlobal = vault.storeSecret({ name: "OPENAI_GLOBAL", spaceId: null, kind: "api_key", value: rawGlobal });
    const mA = vault.storeSecret({ name: "ANTHROPIC_KEY", spaceId: "space-a", kind: "api_key", value: rawSpaceA });
    const mB = vault.storeSecret({ name: "ANTHROPIC_KEY", spaceId: "space-b", kind: "api_key", value: rawSpaceB });
    const mExt = vault.storeSecret({
      name: "OP_GITHUB",
      spaceId: "space-a",
      kind: "external_ref",
      externalRef: "op://Personal/GitHub/pat",
    });

    // Metadata never contains plaintext
    assert.equal(JSON.stringify([mGlobal, mA, mB, mExt]).includes(rawSpaceA), false);
    assert.equal(JSON.stringify([mGlobal, mA, mB, mExt]).includes(rawGlobal), false);

    // Raw SQLite database + WAL files contain ZERO plaintext bytes
    const dbPath = vault.dbPath;
    assert.ok(dbPath);
    for (const suffix of ["", "-wal"]) {
      const p: string = `${dbPath}${suffix}`;
      if (!fs.existsSync(p)) continue;
      const bytes = fs.readFileSync(p);
      assert.equal(bytes.includes(Buffer.from(rawGlobal)), false, `Plaintext leaked into ${p}`);
      assert.equal(bytes.includes(Buffer.from(rawSpaceA)), false, `Plaintext leaked into ${p}`);
      assert.equal(bytes.includes(Buffer.from(rawSpaceB)), false, `Plaintext leaked into ${p}`);
    }

    // Secret files in vals/ must be 0600 on POSIX
    if (process.platform !== "win32") {
      const files = fs.readdirSync(vault.valuesDir);
      assert.equal(files.length, 3);
      for (const f of files) {
        assert.equal(fs.statSync(path.join(vault.valuesDir, f)).mode & 0o777, 0o600);
      }
    }

    // Space A reads its own secret and global secret
    assert.equal((await vault.resolveSecretValue({ id: mA.id, callerSpaceId: "space-a" })).value, rawSpaceA);
    assert.equal((await vault.resolveSecretValue({ name: "ANTHROPIC_KEY", callerSpaceId: "space-a" })).value, rawSpaceA);
    assert.equal((await vault.resolveSecretValue({ id: mGlobal.id, callerSpaceId: "space-a" })).value, rawGlobal);
    assert.equal(
      (await vault.resolveSecretValue({ id: mExt.id, callerSpaceId: "space-a" })).value,
      "ghp_external_1234567890abcdef1234",
    );

    // Cross-space read/rotate/revoke MUST be blocked server-side!
    await assert.rejects(
      () => vault.resolveSecretValue({ id: mA.id, callerSpaceId: "space-b" }),
      /CrossSpaceCredentialAccessDenied/,
    );
    await assert.rejects(
      () => vault.resolveSecretValue({ id: mA.id, callerSpaceId: null }),
      /CrossSpaceCredentialAccessDenied/,
    );
    await assert.rejects(
      () => vault.resolveSecretValue({ id: mGlobal.id, callerSpaceId: "space-a", allowGlobal: false }),
      /GlobalCredentialAccessDenied/,
    );
    assert.throws(
      () => vault.rotateSecret(mA.id, { callerSpaceId: "space-b", value: "hijacked" }),
      /CrossSpaceCredentialAccessDenied/,
    );
    assert.throws(() => vault.revokeSecret(mA.id, "space-b"), /CrossSpaceCredentialAccessDenied/);

    // Listing for space-b never exposes space-a secrets
    const listB = vault.listMetadata({ spaceId: "space-b", includeGlobal: false });
    assert.deepStrictEqual(
      listB.map((s) => s.id),
      [mB.id],
    );

    // Rotate & revoke in owning space
    const rotated = vault.rotateSecret(mA.id, {
      callerSpaceId: "space-a",
      value: "sk-ant-SPACE_A_ROTATED_9999999999",
    });
    assert.equal(rotated.version, 2);
    assert.ok(rotated.rotatedAtMs !== null);
    assert.equal(
      (await vault.resolveSecretValue({ id: mA.id, callerSpaceId: "space-a" })).value,
      "sk-ant-SPACE_A_ROTATED_9999999999",
    );

    const revoked = vault.revokeSecret(mA.id, "space-a");
    assert.equal(revoked.revoked, true);
    await assert.rejects(() => vault.resolveSecretValue({ id: mA.id, callerSpaceId: "space-a" }), /CredentialRevoked/);
    assert.equal(fs.readdirSync(vault.valuesDir).length, 2, "Revoked secret file must be deleted from disk");

    vault.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("SECRETS-4: OutputRedactor masks raw, URL-encoded (upper/lower/double), Base64, Base64URL & shifted Base64", () => {
  const redactor = new OutputRedactor();
  const secret = "tok/Secret+Val=42&live!";
  redactor.register("PROD_TOKEN", secret);

  const urlUpper = encodeURIComponent(secret);
  const urlLower = urlUpper.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());
  const urlDouble = encodeURIComponent(urlUpper);
  const b64 = Buffer.from(secret, "utf8").toString("base64");
  const b64NoPad = b64.replace(/=+$/, "");
  const b64Url = Buffer.from(secret, "utf8").toString("base64url");
  const shiftedB64 = Buffer.from(`Bearer ${secret}`, "utf8").toString("base64");

  const payload = [
    `raw=${secret}`,
    `urlUpper=${urlUpper}`,
    `urlLower=${urlLower}`,
    `urlDouble=${urlDouble}`,
    `b64=${b64}`,
    `b64NoPad=${b64NoPad}`,
    `b64Url=${b64Url}`,
    `shifted=${shiftedB64}`,
  ].join("\n");

  const scrubbed = redactor.redactText(payload);
  assert.equal(scrubbed.includes(secret), false, "Raw secret must be scrubbed");
  assert.equal(scrubbed.includes(urlUpper), false, "URL-encoded secret must be scrubbed");
  assert.equal(scrubbed.includes(urlLower), false, "Lowercase %xx URL-encoded secret must be scrubbed");
  assert.equal(scrubbed.includes(urlDouble), false, "Double URL-encoded secret must be scrubbed");
  assert.equal(scrubbed.includes(b64), false, "Base64 secret must be scrubbed");
  assert.equal(scrubbed.includes(b64NoPad), false, "Unpadded Base64 secret must be scrubbed");
  assert.equal(scrubbed.includes(b64Url), false, "Base64URL secret must be scrubbed");
  assert.equal(scrubbed.includes(shiftedB64), false, "Shifted Base64 embedding must be broken/scrubbed");
  assert.ok(scrubbed.includes("[REDACTED:PROD_TOKEN]"));

  const errScrubbed = redactor.redactUnknown(new Error(`Upstream rejected ${secret}`));
  assert.equal(errScrubbed.message, "Upstream rejected [REDACTED:PROD_TOKEN]");

  // B1 regression: two same-named secrets across different scopes MUST BOTH stay redacted!
  const multiRedactor = new OutputRedactor();
  const valGlobal = "sk-proj-GLOBAL_SAME_NAME_11111111";
  const valSpaceB = "sk-proj-SPACE_B_SAME_NAME_22222222";
  multiRedactor.replaceAll([
    { id: "sec_global", name: "OPENAI_API_KEY", value: valGlobal },
    { id: "sec_space_b", name: "OPENAI_API_KEY", value: valSpaceB },
  ]);
  assert.equal(multiRedactor.size(), 2);
  const combined = multiRedactor.redactText(`g=${valGlobal} b=${valSpaceB}`);
  assert.equal(combined.includes(valGlobal), false);
  assert.equal(combined.includes(valSpaceB), false);
  assert.equal(combined, "g=[REDACTED:OPENAI_API_KEY] b=[REDACTED:OPENAI_API_KEY]");
});

test("SECRETS-5: PreSendSecretScanner catches high-confidence prefixes, PEM private keys, credentialed URLs & vault secrets without echoing plaintext", () => {
  const scanner = new PreSendSecretScanner();
  scanner.setKnownSecrets([{ name: "CUSTOM_DB_PASS", value: "my_custom_unprefixed_pass_99" }]);

  const samples = [
    ["github_pat_classic", "ghp_1234567890abcdefghijklmnop"],
    ["github_pat_fine_grained", "github_pat_11AAAAAA_bbbbbbbbbbbbbbbbbbbbbbbb"],
    ["openai_api_key", "sk-proj-abcdef1234567890_ABCDEF1234567890-"],
    ["anthropic_api_key", "sk-ant-api03-abcdef1234567890_ABCDEF1234567890"],
    ["aws_access_key_id", "AKIAIOSFODNN7EXAMPLE"],
    ["google_api_key", "AIzaSyD-1234567890abcdefghijklmnopqrstu"],
    ["pem_private_key", "-----BEGIN OPENSSH PRIVATE KEY-----"],
    ["credentialed_url", "postgres://admin:SuperSecret99@db.example.com:5432/prod"],
    ["known_vault_secret", "export PASS=my_custom_unprefixed_pass_99"],
  ] as const;

  for (const [expectedKind, sample] of samples) {
    const res = scanner.scan(`User message containing ${sample} here`);
    assert.equal(res.clean, false, `Expected scanner to catch ${expectedKind}`);
    assert.ok(
      res.findings.some((f) => f.kind === expectedKind),
      `Expected finding kind ${expectedKind}, got ${JSON.stringify(res.findings)}`,
    );
    for (const f of res.findings) {
      if (expectedKind !== "pem_private_key") {
        assert.equal(f.maskedPreview.includes("SuperSecret99"), false, "Masked preview must never leak password");
        assert.equal(
          f.maskedPreview.includes("my_custom_unprefixed_pass_99"),
          false,
          "Masked preview must never leak vault secret",
        );
        assert.equal(f.maskedPreview.includes("1234567890abcdefghijklmnop"), false);
      }
    }
  }

  const clean = scanner.scan("Please review the Q4 revenue summary and list three key risks.");
  assert.deepStrictEqual(clean, { clean: true, findings: [] });
});

test("SECRETS-6: Multiple KekManager instances sharing a dataDir never overwrite or lose each other's compartment KEKs", () => {
  const dir = makeTempDir("silan-kek-multi-");
  try {
    const k1 = new Microkernel({ dir });
    registerStandardPort(k1);
    const mgrA = new KekManager({ dataDir: dir });
    const mgrB = new KekManager({ dataDir: dir });

    // Interleaved writes across two managers sharing the same secretsDir
    mgrA.ensureCompartmentKek(k1, "cmp:first");
    mgrB.ensureCompartmentKek(k1, "cmp:second");
    mgrA.ensureCompartmentKek(k1, "cmp:third");

    k1.appendRecord({
      id: "rec_1",
      compartment: "cmp:first",
      worldScope: "real",
      modality: "Is",
      provenance: "stated",
      portId: "test-port",
      plaintext: "first-secret",
      sensitive: true,
    });
    k1.appendRecord({
      id: "rec_2",
      compartment: "cmp:second",
      worldScope: "real",
      modality: "Is",
      provenance: "stated",
      portId: "test-port",
      plaintext: "second-secret",
      sensitive: true,
    });
    k1.appendRecord({
      id: "rec_3",
      compartment: "cmp:third",
      worldScope: "real",
      modality: "Is",
      provenance: "stated",
      portId: "test-port",
      plaintext: "third-secret",
      sensitive: true,
    });

    mgrA.close();
    mgrB.close();
    k1.close();

    // Fresh restart unlocks ALL 3 KEKs and decrypts ALL 3 records
    const k2 = new Microkernel({ dir });
    const mgrReload = new KekManager({ dataDir: dir });
    const { unlockedKekIds } = mgrReload.unlockIntoKernel(k2);
    assert.deepStrictEqual(unlockedKekIds.sort(), ["cmp:first", "cmp:second", "cmp:third"]);
    assert.equal(k2.readPlaintext("rec_1", "cmp:first"), "first-secret");
    assert.equal(k2.readPlaintext("rec_2", "cmp:second"), "second-secret");
    assert.equal(k2.readPlaintext("rec_3", "cmp:third"), "third-secret");
    mgrReload.close();
    k2.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("SECRETS-7: External masterKey mode never writes master.key after lock(), enforces KCV, and rejects prototype keys", () => {
  const dir = makeTempDir("silan-kek-ext-");
  try {
    const masterKey = Buffer.alloc(32, 0x5a);
    const wrongMasterKey = Buffer.alloc(32, 0x33);

    const k1 = new Microkernel({ dir });
    registerStandardPort(k1);
    const mgr = new KekManager({ dataDir: dir, masterKey });
    mgr.ensureCompartmentKek(k1, "cmp:ext");
    assert.equal(fs.existsSync(mgr.masterKeyPath), false, "External masterKey mode must never write master.key");

    // Prototype-colliding kekIds must be rejected
    assert.throws(() => mgr.ensureCompartmentKek(k1, "toString"), /InvalidKekId/);
    assert.throws(() => mgr.ensureCompartmentKek(k1, "constructor"), /InvalidKekId/);
    assert.throws(() => mgr.ensureCompartmentKek(k1, "__proto__"), /InvalidKekId/);

    k1.appendRecord({
      id: "ext_rec_1",
      compartment: "cmp:ext",
      worldScope: "real",
      modality: "Is",
      provenance: "stated",
      portId: "test-port",
      plaintext: "external-master-key-plaintext",
      sensitive: true,
    });

    // After lock(), operations MUST fail closed with KekManagerLocked and NEVER write master.key to disk!
    mgr.lock();
    assert.throws(() => mgr.ensureCompartmentKek(k1, "cmp:ext2"), /KekManagerLocked/);
    assert.equal(fs.existsSync(mgr.masterKeyPath), false, "lock() must never fall back to creating master.key");

    // Wrong masterKey fails KCV verification immediately
    assert.throws(() => mgr.unlockWithMasterKey(wrongMasterKey), /KekMasterKeyMismatch/);

    // Original masterKey re-unlocks cleanly and creates new KEK under the same master key
    mgr.unlockWithMasterKey(masterKey);
    mgr.ensureCompartmentKek(k1, "cmp:ext2");
    mgr.close();
    k1.close();

    // Restart with original masterKey decrypts prior record cleanly
    const k2 = new Microkernel({ dir });
    const mgr2 = new KekManager({ dataDir: dir, masterKey });
    mgr2.unlockIntoKernel(k2);
    assert.equal(k2.readPlaintext("ext_rec_1", "cmp:ext"), "external-master-key-plaintext");
    mgr2.close();

    // Starting local_file mode against external_master_key store fails without creating a stray master.key
    const mgrLocal = new KekManager({ dataDir: dir });
    assert.throws(() => mgrLocal.unlockIntoKernel(k2), /MasterKeyMissing/);
    assert.equal(fs.existsSync(mgrLocal.masterKeyPath), false, "Must not write stray master.key on mismatch");
    mgrLocal.close();
    k2.close();

    // Wrong passphrase on empty 0-KEK envelope file MUST fail KCV immediately, and passphrase lock() genuinely locks!
    const emptyPassDir = makeTempDir("silan-kek-empty-pass-");
    try {
      const kp1 = new Microkernel({ dir: emptyPassDir });
      const mp1 = new KekManager({ dataDir: emptyPassDir, passphrase: "alpha-passphrase" });
      mp1.unlockIntoKernel(kp1); // initializes empty envelope file with KCV
      mp1.lock();
      assert.throws(() => mp1.ensureCompartmentKek(kp1, "cmp:locked"), /KekManagerLocked/);
      mp1.unlockWithPassphrase("alpha-passphrase");
      mp1.ensureCompartmentKek(kp1, "cmp:unlocked_again");
      mp1.close();
      kp1.close();

      const kp2 = new Microkernel({ dir: emptyPassDir });
      const mpWrong = new KekManager({ dataDir: emptyPassDir, passphrase: "beta-wrong-passphrase" });
      assert.throws(() => mpWrong.ensureCompartmentKek(kp2, "cmp:new"), /KekMasterKeyMismatch/);
      mpWrong.close();
      kp2.close();
    } finally {
      fs.rmSync(emptyPassDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
