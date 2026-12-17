import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runCli } from "../apps/cli/src/index.ts";
import { createDaemon } from "../apps/daemon/src/index.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runBinProcess(
  args: string[],
  opts?: { stdin?: string; env?: Record<string, string> },
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const binPath = path.resolve("apps/cli/src/bin.ts");
    const child = spawn(process.execPath, [binPath, ...args], {
      env: { ...process.env, ...(opts?.env ?? {}) },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += d.toString("utf8");
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString("utf8");
    });
    child.once("error", reject);
    child.once("close", (code) => {
      resolve({ code: code ?? 1, stdout, stderr });
    });
    if (opts?.stdin !== undefined) {
      child.stdin.write(opts.stdin);
    }
    child.stdin.end();
  });
}

test("CLI-1: `silan daemon start` launches single-authority daemon and prints safe connection info with ZERO plaintext token", async () => {
  const dataDir = makeTempDir("silan-cli-daemon-");
  try {
    const captured: { token: string | null; url: string } = { token: null, url: "" };

    const res = await runCli(["daemon", "start", "--data-dir", dataDir, "--port", "0", "--json"], {
      waitForShutdown: async (handle) => {
        captured.token = handle.authToken;
        captured.url = handle.url;
        // Verify daemon is genuinely reachable over HTTP while running
        const health = await fetch(`${handle.url}/health`);
        assert.equal(health.status, 200);
        const body = (await health.json()) as { ok: boolean; chainValid: boolean };
        assert.equal(body.ok, true);
        assert.equal(body.chainValid, true);
      },
    });

    assert.equal(res.exitCode, 0, res.stderr);
    assert.ok(captured.token && captured.token.length >= 32);
    // CRITICAL: Plaintext auth token MUST NEVER appear in stdout or stderr!
    assert.equal(res.stdout.includes(captured.token), false, "daemon start stdout must never contain plaintext token");
    assert.equal(res.stderr.includes(captured.token), false, "daemon start stderr must never contain plaintext token");

    const info = JSON.parse(res.stdout) as Record<string, unknown>;
    assert.equal(info.status, "running");
    assert.equal(info.url, captured.url);
    assert.equal(info.chainValid, true);
    assert.equal(info.tokenFile, path.join(path.resolve(dataDir), "secrets", "daemon.token"));
    assert.equal("authToken" in info, false);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("CLI-2: Full end-to-end OS journey against real createDaemon (space -> mount -> file 2PC write/read/undo/conflict -> mandate flip -> approve/cancel -> secret zero-plaintext -> forget -> spend -> WS events)", async () => {
  const dataDir = makeTempDir("silan-cli-e2e-data-");
  const mountDir = makeTempDir("silan-cli-e2e-mount-");
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    spendBudget: { dailyLimitUsd: 5.0, perTaskLimitUsd: 1.5 },
  });

  try {
    const baseDeps = {
      baseUrl: daemon.url,
      dataDir,
      daemon,
    };

    // 1. Create Space, mount folder, list spaces (both JSON & compact human table)
    const created = await runCli(["space", "create", "Ops Workspace", "--id", "spc_ops", "--json"], baseDeps);
    assert.equal(created.exitCode, 0, created.stderr);
    const createdJson = JSON.parse(created.stdout) as { space: { id: string; compartmentId: string } };
    assert.equal(createdJson.space.id, "spc_ops");
    const compartmentId = createdJson.space.compartmentId;

    const mounted = await runCli(["space", "mount", "spc_ops", mountDir, "--json"], baseDeps);
    assert.equal(mounted.exitCode, 0, mounted.stderr);
    const mountedJson = JSON.parse(mounted.stdout) as { space: { mountedFolders: string[] } };
    assert.deepStrictEqual(mountedJson.space.mountedFolders, [path.resolve(mountDir)]);

    const listedTable = await runCli(["space", "list"], baseDeps);
    assert.equal(listedTable.exitCode, 0, listedTable.stderr);
    assert.ok(listedTable.stdout.includes("spc_ops"));
    assert.ok(listedTable.stdout.includes("Ops Workspace"));

    // 2. Controlled folder 2PC write -> read -> undo (byte-accurate restore) + external-edit conflict preservation
    const targetFile = path.join(mountDir, "runbook.md");
    fs.writeFileSync(targetFile, "# Runbook v1\nOriginal safe content\n", "utf8");

    const w1 = await runCli(
      [
        "file",
        "write",
        targetFile,
        "--space",
        "spc_ops",
        "--effect-id",
        "eff_cli_write_1",
        "--content",
        "# Runbook v2\nUpdated by CLI\n",
        "--json",
      ],
      baseDeps,
    );
    assert.equal(w1.exitCode, 0, w1.stderr);
    const w1Json = JSON.parse(w1.stdout) as { effectId: string; state: string; preimagePath: string };
    assert.equal(w1Json.effectId, "eff_cli_write_1");
    assert.equal(w1Json.state, "Confirmed");
    assert.equal(fs.readFileSync(w1Json.preimagePath).includes(Buffer.from("Original safe content")), false);

    const r1 = await runCli(["file", "read", targetFile, "--space", "spc_ops", "--json"], baseDeps);
    assert.equal(r1.exitCode, 0, r1.stderr);
    assert.equal((JSON.parse(r1.stdout) as { content: string }).content, "# Runbook v2\nUpdated by CLI\n");

    const u1 = await runCli(["file", "undo", "eff_cli_write_1", "--space", "spc_ops", "--json"], baseDeps);
    assert.equal(u1.exitCode, 0, u1.stderr);
    const u1Json = JSON.parse(u1.stdout) as { status: string; restoredAction: string };
    assert.equal(u1Json.status, "Undone");
    assert.equal(u1Json.restoredAction, "restored_content");
    assert.equal(fs.readFileSync(targetFile, "utf8"), "# Runbook v1\nOriginal safe content\n");

    // Write again, then simulate external human edit -> undo MUST preserve user edit & write .silan-conflict-undo-*
    const w2 = await runCli(
      [
        "file",
        "write",
        targetFile,
        "--space",
        "spc_ops",
        "--effect-id",
        "eff_cli_write_2",
        "--content",
        "# Runbook v3 agent\n",
        "--json",
      ],
      baseDeps,
    );
    assert.equal(w2.exitCode, 0, w2.stderr);
    fs.writeFileSync(targetFile, "# Runbook HUMAN EDIT\nKeep me!\n", "utf8");

    const u2 = await runCli(["file", "undo", "eff_cli_write_2", "--space", "spc_ops", "--json"], baseDeps);
    assert.equal(u2.exitCode, 0, u2.stderr);
    const u2Json = JSON.parse(u2.stdout) as { status: string; conflictPath: string };
    assert.equal(u2Json.status, "ConflictPreservedUserEdit");
    assert.ok(path.basename(u2Json.conflictPath).startsWith(".silan-conflict-undo-"));
    assert.equal(fs.readFileSync(targetFile, "utf8"), "# Runbook HUMAN EDIT\nKeep me!\n");
    assert.equal(fs.readFileSync(u2Json.conflictPath, "utf8"), "# Runbook v1\nOriginal safe content\n");

    // 3. Pending approval workflow: file write --require-approval -> status shows pending -> approve / cancel -> mandate flip!
    const wPending1 = await runCli(
      [
        "file",
        "write",
        path.join(mountDir, "gated-1.md"),
        "--space",
        "spc_ops",
        "--effect-id",
        "eff_cli_gate_1",
        "--require-approval",
        "--content",
        "gated-1\n",
        "--json",
      ],
      baseDeps,
    );
    assert.equal(wPending1.exitCode, 0, wPending1.stderr);
    assert.equal((JSON.parse(wPending1.stdout) as { state: string }).state, "Prepared");

    const wPending2 = await runCli(
      [
        "file",
        "write",
        path.join(mountDir, "gated-2.md"),
        "--space",
        "spc_ops",
        "--effect-id",
        "eff_cli_gate_2",
        "--require-approval",
        "--content",
        "gated-2\n",
        "--json",
      ],
      baseDeps,
    );
    assert.equal(wPending2.exitCode, 0, wPending2.stderr);

    const statusRes = await runCli(["status", "--space", "spc_ops", "--json"], baseDeps);
    assert.equal(statusRes.exitCode, 0, statusRes.stderr);
    const statusJson = JSON.parse(statusRes.stdout) as {
      health: { ok: boolean };
      activeSpaceCount: number;
      pendingEffects: Array<{ effectId: string; state: string }>;
      spend: { budget: { dailyLimitUsd: number }; remainingDailyUsd: number };
    };
    assert.equal(statusJson.health.ok, true);
    assert.equal(statusJson.activeSpaceCount, 1);
    assert.ok(statusJson.pendingEffects.some((e) => e.effectId === "eff_cli_gate_1" && e.state === "Prepared"));
    assert.ok(statusJson.pendingEffects.some((e) => e.effectId === "eff_cli_gate_2" && e.state === "Prepared"));
    assert.equal(statusJson.spend.budget.dailyLimitUsd, 5.0);

    // Approve gate_1, cancel gate_2; also test complete CLI write(--require-approval) -> approve -> file dispatch loop!
    const wPending3 = await runCli(
      [
        "file",
        "write",
        path.join(mountDir, "gated-3.md"),
        "--space",
        "spc_ops",
        "--effect-id",
        "eff_cli_gate_3",
        "--require-approval",
        "--content",
        "gated-3-approved\n",
        "--json",
      ],
      baseDeps,
    );
    assert.equal(wPending3.exitCode, 0, wPending3.stderr);
    const approved3 = await runCli(["approve", "eff_cli_gate_3", "--json"], baseDeps);
    assert.equal(approved3.exitCode, 0, approved3.stderr);
    const dispatched3 = await runCli(
      ["file", "dispatch", "eff_cli_gate_3", "--space", "spc_ops", "--stdin", "--json"],
      { ...baseDeps, stdin: "gated-3-approved\n" },
    );
    assert.equal(dispatched3.exitCode, 0, dispatched3.stderr);
    assert.equal((JSON.parse(dispatched3.stdout) as { state: string }).state, "Confirmed");
    assert.equal(fs.readFileSync(path.join(mountDir, "gated-3.md"), "utf8"), "gated-3-approved\n");

    const approved = await runCli(["approve", "eff_cli_gate_1", "--json"], baseDeps);
    assert.equal(approved.exitCode, 0, approved.stderr);
    assert.equal((JSON.parse(approved.stdout) as { effect: { state: string } }).effect.state, "Authorized");

    const cancelled = await runCli(["cancel", "eff_cli_gate_2", "--json"], baseDeps);
    assert.equal(cancelled.exitCode, 0, cancelled.stderr);
    assert.equal((JSON.parse(cancelled.stdout) as { released: boolean; state: string }).released, true);

    // Mandate create & flip -> advances Ring-0 authority_epoch -> revokes eff_cli_gate_1 before dispatch!
    const mCreate = await runCli(
      [
        "mandate",
        "create",
        "--id",
        "mnd_ops_1",
        "--space",
        "spc_ops",
        "--title",
        "Deploy Guard",
        "--statement",
        "Allow release to staging",
        "--json",
      ],
      baseDeps,
    );
    assert.equal(mCreate.exitCode, 0, mCreate.stderr);

    const mFlip = await runCli(
      ["mandate", "flip", "mnd_ops_1", "--reason", "Incident opened in staging", "--json"],
      baseDeps,
    );
    assert.equal(mFlip.exitCode, 0, mFlip.stderr);
    const flipJson = JSON.parse(mFlip.stdout) as { previousEpoch: number; authorityEpoch: number };
    assert.equal(flipJson.previousEpoch, 1);
    assert.equal(flipJson.authorityEpoch, 2);
    assert.equal(daemon.kernel.getAuthorityEpoch(), 2);

    // Stale authorized effect eff_cli_gate_1 MUST be blocked by Ring-0 with RevokedPreDispatch!
    const staleDispatch = daemon.kernel.dispatchFileEffect("eff_cli_gate_1", Buffer.from("gated-1\n"));
    assert.equal(staleDispatch.state, "Reconciled");
    assert.equal(staleDispatch.outcomeDetail, "RevokedPreDispatch");

    // 4. Secret zero-plaintext workflow: set via stdin, list, scan via stdin, revoke
    const rawSecret = "sk-proj-CLI_E2E_ZERO_PLAINTEXT_SECRET_99887766";
    const secSet = await runCli(
      ["secret", "set", "OPENAI_API_KEY", "--space", "spc_ops", "--kind", "api_key", "--stdin", "--json"],
      { ...baseDeps, stdin: `${rawSecret}\n` },
    );
    assert.equal(secSet.exitCode, 0, secSet.stderr);
    assert.equal(secSet.stdout.includes(rawSecret), false, "secret set stdout must contain 0 plaintext");
    assert.equal(secSet.stderr.includes(rawSecret), false, "secret set stderr must contain 0 plaintext");
    const secretId = (JSON.parse(secSet.stdout) as { secret: { id: string } }).secret.id;

    const secList = await runCli(["secret", "list", "--space", "spc_ops"], baseDeps);
    assert.equal(secList.exitCode, 0, secList.stderr);
    assert.ok(secList.stdout.includes("OPENAI_API_KEY"));
    assert.equal(secList.stdout.includes(rawSecret), false);

    const secScan = await runCli(["secret", "scan", "--space", "spc_ops", "--json"], {
      ...baseDeps,
      stdin: `Authorization: Bearer ${rawSecret}`,
    });
    assert.equal(secScan.exitCode, 0, secScan.stderr);
    assert.equal(secScan.stdout.includes(rawSecret), false, "secret scan output must never echo plaintext");
    const scanJson = JSON.parse(secScan.stdout) as { clean: boolean; findings: Array<{ kind: string }> };
    assert.equal(scanJson.clean, false);
    assert.ok(scanJson.findings.length >= 1);

    const secRevoke = await runCli(["secret", "revoke", secretId, "--space", "spc_ops", "--json"], baseDeps);
    assert.equal(secRevoke.exitCode, 0, secRevoke.stderr);
    assert.equal((JSON.parse(secRevoke.stdout) as { secret: { revoked: boolean } }).secret.revoked, true);

    // 5. Spend ledger query
    daemon.store.recordSpend(
      {
        id: "sp_cli_1",
        spaceId: "spc_ops",
        taskId: "task_cli_1",
        provider: "openai",
        model: "gpt-5",
        inputTokens: 1200,
        outputTokens: 300,
        cacheReadTokens: 600,
        cacheWriteTokens: 0,
        costUsd: 0.42,
        cachedRatio: 0.5,
        turnWeight: "heavyweight",
        recordedAtMs: Date.now(),
      },
      daemon.kernel.getAuthorityEpoch(),
    );
    const spendJsonRes = await runCli(["spend", "--space", "spc_ops", "--json"], baseDeps);
    assert.equal(spendJsonRes.exitCode, 0, spendJsonRes.stderr);
    const spendData = JSON.parse(spendJsonRes.stdout) as {
      dailySpentUsd: number;
      remainingDailyUsd: number;
      budget: { dailyLimitUsd: number };
    };
    assert.equal(spendData.dailySpentUsd, 0.42);
    assert.equal(Number(spendData.remainingDailyUsd.toFixed(2)), 4.58);
    assert.equal(spendData.budget.dailyLimitUsd, 5.0);

    const spendTableRes = await runCli(["spend", "--space", "spc_ops"], baseDeps);
    assert.equal(spendTableRes.exitCode, 0, spendTableRes.stderr);
    assert.ok(spendTableRes.stdout.includes("$0.4200"));
    assert.ok(spendTableRes.stdout.includes("openai/gpt-5"));

    // 6. Real WS event catch-up via `silan events --watch`
    const wsEvents = await runCli(["events", "--after", "0", "--watch", "--json"], baseDeps);
    assert.equal(wsEvents.exitCode, 0, wsEvents.stderr);
    const wsJson = JSON.parse(wsEvents.stdout) as { events: Array<{ type: string }>; cursor: number };
    assert.ok(wsJson.cursor >= 5);
    assert.ok(wsJson.events.some((e) => e.type === "space.created"));
    assert.ok(wsJson.events.some((e) => e.type === "mandate.flipped"));
    assert.ok(wsJson.events.some((e) => e.type === "spend.recorded"));
    assert.equal(wsEvents.stdout.includes(rawSecret), false);

    // 7. Forget compartment -> Ring-0 crypto-shred + KEK destruction -> undo on shredded space fails closed!
    const recRes = await fetch(`${daemon.url}/api/compartments/${compartmentId}/records`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${daemon.authToken!}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ id: "rec_forget_1", plaintext: "FORGET_ME_PLAINTEXT_MARKER" }),
    });
    assert.equal(recRes.status, 201);

    const forgetRes = await runCli(["forget", compartmentId, "--json"], baseDeps);
    assert.equal(forgetRes.exitCode, 0, forgetRes.stderr);
    const forgetJson = JSON.parse(forgetRes.stdout) as {
      compartmentId: string;
      shreddedRecordIds: string[];
      kekDestroyed: boolean;
    };
    assert.equal(forgetJson.compartmentId, compartmentId);
    assert.deepStrictEqual(forgetJson.shreddedRecordIds, ["rec_forget_1"]);
    assert.equal(forgetJson.kekDestroyed, true);

    // Attempting file undo after compartment KEK destruction fails closed!
    const postForgetUndo = await runCli(["file", "undo", "eff_cli_write_2", "--space", "spc_ops"], baseDeps);
    assert.notEqual(postForgetUndo.exitCode, 0);
    assert.ok(postForgetUndo.stderr.includes("KekUnavailable"));
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});

test("CLI-3: Rejects plaintext secrets & tokens in argv without echoing them back", async () => {
  const secretNeedle = "sk-proj-NEVER_ECHO_THIS_ARGV_SECRET_777";
  const tokenNeedle = "super-secret-daemon-token-99999999";

  const cases: string[][] = [
    ["status", "--token", tokenNeedle],
    ["status", `--token=${tokenNeedle}`],
    ["status", "--TOKEN", tokenNeedle],
    ["status", "--api_key", secretNeedle],
    ["status", "--url", `http://user:${secretNeedle}@127.0.0.1:4731`],
    ["secret", "set", "API_KEY", "--value", secretNeedle],
    ["secret", "set", "API_KEY", `--value=${secretNeedle}`],
    ["secret", "set", "API_KEY", secretNeedle],
    ["secret", "scan", "--text", secretNeedle],
    ["secret", "scan", secretNeedle],
  ];

  for (const argv of cases) {
    const res = await runCli(argv, { env: {} });
    assert.equal(res.exitCode, 2, `Expected usage rejection (exit 2) for ${argv.slice(0, 3).join(" ")}`);
    assert.ok(res.stderr.includes("PlaintextArgvRejected"), `Expected PlaintextArgvRejected, got: ${res.stderr}`);
    assert.equal(res.stdout.includes(secretNeedle), false, "Must never echo secret in stdout");
    assert.equal(res.stderr.includes(secretNeedle), false, "Must never echo secret in stderr");
    assert.equal(res.stdout.includes(tokenNeedle), false, "Must never echo token in stdout");
    assert.equal(res.stderr.includes(tokenNeedle), false, "Must never echo token in stderr");
  }

  // Non-loopback plaintext HTTP token transport refused unless --allow-insecure-http is explicitly passed
  const insecureRes = await runCli(["space", "list", "--url", "http://192.0.2.10:4731"], {
    authToken: tokenNeedle,
    env: {},
  });
  assert.equal(insecureRes.exitCode, 2);
  assert.ok(insecureRes.stderr.includes("InsecureNonLoopbackHttpTokenRefused"));
  assert.equal(insecureRes.stderr.includes(tokenNeedle), false);
});

test("CLI-4: Real child-process apps/cli/src/bin.ts enforces single-authority lock against live daemon and runs offline single-authority 2PC cleanly", async () => {
  const dataDir = makeTempDir("silan-cli-bin-data-");
  const mountDir = makeTempDir("silan-cli-bin-mount-");
  let daemon = await createDaemon({ dataDir, port: 0 });
  try {
    const commonArgs = ["--url", daemon.url, "--data-dir", dataDir, "--json"];

    // 1. Create space with mount via real subprocess (authenticates using 0600 daemon.token from --data-dir!)
    const p1 = await runBinProcess(["space", "create", "CLI Subprocess", "--id", "spc_sub", "--mount", mountDir, ...commonArgs]);
    assert.equal(p1.code, 0, p1.stderr);
    assert.equal(p1.stdout.includes(daemon.authToken!), false);

    // 2. Read-only `file read` against live daemon succeeds via PathGuard without opening a second kernel
    const notePath = path.join(mountDir, "hello.md");
    fs.writeFileSync(notePath, "Seeded content\n", "utf8");
    const pRead = await runBinProcess(["file", "read", notePath, "--space", "spc_sub", ...commonArgs]);
    assert.equal(pRead.code, 0, pRead.stderr);
    assert.equal((JSON.parse(pRead.stdout) as { content: string }).content, "Seeded content\n");

    // 3. Wave 4 live Daemon file routes: external subprocess executes full 2PC write + undo over HTTP with ZERO lock conflict!
    const pLiveWrite = await runBinProcess(
      ["file", "write", notePath, "--space", "spc_sub", "--effect-id", "eff_live_1", "--stdin", ...commonArgs],
      { stdin: "Live daemon 2PC write!\n" },
    );
    assert.equal(pLiveWrite.code, 0, pLiveWrite.stderr);
    assert.equal((JSON.parse(pLiveWrite.stdout) as { state: string }).state, "Confirmed");
    assert.equal(fs.readFileSync(notePath, "utf8"), "Live daemon 2PC write!\n");

    const pLiveUndo = await runBinProcess([
      "file",
      "undo",
      "eff_live_1",
      "--space",
      "spc_sub",
      ...commonArgs,
    ]);
    assert.equal(pLiveUndo.code, 0, pLiveUndo.stderr);
    assert.equal((JSON.parse(pLiveUndo.stdout) as { status: string }).status, "Undone");
    assert.equal(fs.readFileSync(notePath, "utf8"), "Seeded content\n");

    // 3b. B2 regression: explicit `--offline` mutating `file write` while daemon holds single-authority lock MUST STILL FAIL CLOSED!
    const pDualWrite = await runBinProcess(
      ["file", "write", notePath, "--space", "spc_sub", "--effect-id", "eff_dual_blocked", "--offline", "--stdin", ...commonArgs],
      { stdin: "Must be blocked\n" },
    );
    assert.notEqual(pDualWrite.code, 0, "Offline process must NOT open a competing Ring-0 kernel against live daemon");
    assert.ok(pDualWrite.stderr.includes("SingleAuthorityLockHeld"), `Expected SingleAuthorityLockHeld, got: ${pDualWrite.stderr}`);
    assert.equal(fs.readFileSync(notePath, "utf8"), "Seeded content\n");

    // 4. Secret set via piped stdin in real subprocess -> zero plaintext on stdout/stderr
    const pipedSecret = "ghp_SubprocessSecretToken1234567890abcdef";
    const p4 = await runBinProcess(
      ["secret", "set", "GH_PAT", "--space", "spc_sub", "--kind", "token", ...commonArgs],
      { stdin: `${pipedSecret}\n` },
    );
    assert.equal(p4.code, 0, p4.stderr);
    assert.equal(p4.stdout.includes(pipedSecret), false);
    assert.equal(p4.stderr.includes(pipedSecret), false);

    // 5. Status check in human table mode via real subprocess
    const p5 = await runBinProcess(["status", "--url", daemon.url, "--data-dir", dataDir]);
    assert.equal(p5.code, 0, p5.stderr);
    assert.ok(p5.stdout.includes("Health:"));
    assert.ok(p5.stdout.includes("spc_sub"));
    assert.equal(p5.stdout.includes(daemon.authToken!), false);
    assert.equal(p5.stdout.includes(pipedSecret), false);

    // 6. Stop daemon (releasing single-authority OS lock) -> offline subprocess acquires exclusive lock, runs 2PC write + undo cleanly!
    await daemon.close();

    const pOfflineWrite = await runBinProcess(
      ["file", "write", notePath, "--space", "spc_sub", "--effect-id", "eff_sub_1", "--stdin", "--data-dir", dataDir, "--json"],
      { stdin: "Subprocess hello!\n" },
    );
    assert.equal(pOfflineWrite.code, 0, pOfflineWrite.stderr);
    assert.equal(fs.readFileSync(notePath, "utf8"), "Subprocess hello!\n");

    const pOfflineUndo = await runBinProcess([
      "file",
      "undo",
      "eff_sub_1",
      "--space",
      "spc_sub",
      "--data-dir",
      dataDir,
      "--json",
    ]);
    assert.equal(pOfflineUndo.code, 0, pOfflineUndo.stderr);
    const uRes = JSON.parse(pOfflineUndo.stdout) as { status: string; restoredAction: string };
    assert.equal(uRes.status, "Undone");
    assert.equal(uRes.restoredAction, "restored_content");
    assert.equal(fs.readFileSync(notePath, "utf8"), "Seeded content\n");

    // 7. Restart daemon cleanly -> verifies lock released & Ring-0 chain still valid!
    daemon = await createDaemon({ dataDir, port: 0 });
    assert.equal(daemon.startupReport.chainValid, true);
    assert.equal(daemon.kernel.getEffect("eff_sub_1")?.state, "Confirmed");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});
