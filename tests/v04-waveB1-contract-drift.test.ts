import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { runCli } from "../apps/cli/src/index.ts";
import { createDaemon } from "../apps/daemon/src/index.ts";
import {
  computeExactOrFallbackDiffstat,
  deriveMountId,
  isSafeGlobPattern,
  matchGlob,
  recordFileMutationContractDrift,
} from "../apps/daemon/src/workstream-contracts.ts";
import {
  ContractDriftAlertSchema,
  type ContractDriftAlert,
  type ScanContractsResult,
  type WorkstreamBinding,
} from "../packages/contracts/src/index.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function apiJson(
  baseUrl: string,
  token: string | null,
  method: string,
  pathname: string,
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  if (text) {
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = { raw: text };
    }
  }
  return { status: res.status, json };
}

test("V04B1-1: Daemon files/write, files/dispatch, files/undo, and files/undo-dispatch contract drift hooks", async () => {
  const dataDir = makeTempDir("silan-v04b1-hooks-");
  const mountDir = makeTempDir("silan-v04b1-mnt-");
  // Low prestateBudgetBytes so >64B undos return PendingApproval and exercise undo-dispatch cleanly.
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    kernelConfig: { prestateBudgetBytes: 64 },
  });
  const tok = daemon.authToken!;

  try {
    const spcRes = await apiJson(daemon.url, tok, "POST", "/api/spaces", {
      id: "spc_b1_hooks",
      name: "Hooks Space",
      mountedFolders: [mountDir],
    });
    assert.equal(spcRes.status, 201);

    const botRes = await apiJson(daemon.url, tok, "POST", "/api/bots", {
      id: "bot_consumer",
      name: "Consumer Bot",
      handle: "consumer",
      personaPrompt: "Consumes contract schema.",
    });
    assert.equal(botRes.status, 201);
    assert.equal(
      (await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_b1_hooks/bots", { botId: "bot_consumer" })).status,
      201,
    );

    const wsProdRes = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_b1_hooks/workstreams", {
      id: "ws_producer",
      label: "Producer",
      contractGlobs: ["contracts/**/*.ts"],
    });
    assert.equal(wsProdRes.status, 201);

    const wsConsRes = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_b1_hooks/workstreams", {
      id: "ws_consumer",
      label: "Consumer",
      botId: "bot_consumer",
      watchGlobs: ["contracts/**/*.ts"],
    });
    assert.equal(wsConsRes.status, 201);

    const getDrift = async (wsId?: string) => {
      const qs = wsId ? `?workstreamId=${encodeURIComponent(wsId)}` : "";
      const r = await apiJson(daemon.url, tok, "GET", `/api/spaces/spc_b1_hooks/workstreams/drift${qs}`);
      assert.equal(r.status, 200);
      return r.json.alerts as ContractDriftAlert[];
    };
    const countContractEvents = () =>
      daemon.store.getEventsAfter(0, 500).events.filter((e) => e.type === "contract.changed").length;

    // 1) files/write creating new file inside nested dir (Confirmed) -> emits created drift
    const v1 = "export type A = 1;\nexport type B = 2;\nexport type C = 3;\n";
    const w1 = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_b1_hooks/files/write", {
      path: "contracts/api.ts",
      content: v1,
      sourceWorkstreamId: "ws_producer",
    });
    assert.equal(w1.status, 200);
    assert.equal(w1.json.state, "Confirmed");
    assert.equal(countContractEvents(), 1);

    let alerts = await getDrift("ws_consumer");
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].relPath, "contracts/api.ts");
    assert.equal(alerts[0].prevSha256, null);
    assert.ok(alerts[0].nextSha256);
    assert.deepStrictEqual(alerts[0].diffstat, {
      kind: "created",
      addedLines: 3,
      removedLines: 0,
      netLineDelta: 3,
      diffstatUnavailable: false,
    });
    assert.equal(alerts[0].sourceWorkstreamId, "ws_producer");
    assert.equal(alerts[0].verifyHint, null);
    assert.deepStrictEqual(alerts[0].affectedWorkstreamIds, ["ws_consumer"]);
    assert.deepStrictEqual(alerts[0].affectedBotIds, ["bot_consumer"]);
    // Producer must NOT see its own edit as unacked drift or have generation bumped
    assert.equal((await getDrift("ws_producer")).length, 0);
    const wsAfter1 = (await apiJson(daemon.url, tok, "GET", "/api/spaces/spc_b1_hooks/workstreams")).json
      .workstreams as WorkstreamBinding[];
    assert.equal(wsAfter1.find((w) => w.id === "ws_producer")!.generation, 1);
    assert.equal(wsAfter1.find((w) => w.id === "ws_consumer")!.generation, 2);

    // 2) files/write with requireApproval: true -> Prepared MUST emit 0 drift
    const v2 = "export type A = 1;\nexport type B = 200;\nexport type C = 3;\nexport type D = 4;\n";
    const prepWrite = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_b1_hooks/files/write", {
      path: "contracts/api.ts",
      content: v2,
      requireApproval: true,
    });
    assert.equal(prepWrite.status, 200);
    assert.equal(prepWrite.json.state, "Prepared");
    assert.equal(countContractEvents(), 1, "Prepared write must emit 0 drift");

    // 3) Authorize + files/dispatch -> Confirmed emits EXACT line diff (+2/-1, net +1)
    const prepEffectId = String(prepWrite.json.effectId);
    assert.equal((await apiJson(daemon.url, tok, "POST", `/api/effects/${prepEffectId}/authorize`)).status, 200);
    const dispRes = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_b1_hooks/files/dispatch", {
      effectId: prepEffectId,
      content: v2,
      verifyHint: "Re-verify budget summary sheet",
    });
    assert.equal(dispRes.status, 200);
    assert.equal(dispRes.json.state, "Confirmed");
    assert.equal(countContractEvents(), 2);

    alerts = await getDrift("ws_consumer");
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].verifyHint, "Re-verify budget summary sheet");
    assert.deepStrictEqual(alerts[0].diffstat, {
      kind: "exact",
      addedLines: 2,
      removedLines: 1,
      netLineDelta: 1,
      diffstatUnavailable: false,
    });

    // 4) files/dispatch ending in ConflictDraft MUST emit 0 drift
    const prepConflict = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_b1_hooks/files/write", {
      path: "contracts/api.ts",
      content: `${v2}export type E = 5;\n`,
      requireApproval: true,
    });
    assert.equal(prepConflict.json.state, "Prepared");
    const conflictEffId = String(prepConflict.json.effectId);
    // External modification between prepare & dispatch causes Ring-0 ConflictDraft
    fs.writeFileSync(path.join(mountDir, "contracts", "api.ts"), `${v2}// external edit\n`, "utf8");
    assert.equal((await apiJson(daemon.url, tok, "POST", `/api/effects/${conflictEffId}/authorize`)).status, 200);
    const dispConflict = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_b1_hooks/files/dispatch", {
      effectId: conflictEffId,
      content: `${v2}export type E = 5;\n`,
    });
    assert.equal(dispConflict.status, 200);
    assert.equal(dispConflict.json.state, "Reconciled");
    assert.equal(dispConflict.json.outcomeDetail, "ConflictDraft");
    assert.equal(countContractEvents(), 2, "ConflictDraft dispatch must emit 0 drift");

    // 5) files/undo on externally modified file -> ConflictPreservedUserEdit MUST emit 0 drift
    const undoConflict = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_b1_hooks/files/undo", {
      effectId: prepEffectId,
    });
    assert.equal(undoConflict.status, 200);
    assert.equal(undoConflict.json.status, "ConflictPreservedUserEdit");
    assert.equal(countContractEvents(), 2, "ConflictPreservedUserEdit undo must emit 0 drift");

    // 6) Small new file -> write + clean files/undo -> deleted_created_file emits deleted drift
    const smallNew = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_b1_hooks/files/write", {
      path: "contracts/temp.ts",
      content: "export const X = 1;\nexport const Y = 2;\n",
    });
    assert.equal(smallNew.json.state, "Confirmed");
    assert.equal(countContractEvents(), 3);
    const undoDel = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_b1_hooks/files/undo", {
      effectId: String(smallNew.json.effectId),
    });
    assert.equal(undoDel.status, 200);
    assert.equal(undoDel.json.status, "Undone");
    assert.equal(undoDel.json.restoredAction, "deleted_created_file");
    assert.equal(countContractEvents(), 4);
    const tempAlert = (await getDrift("ws_consumer")).find((a) => a.relPath === "contracts/temp.ts")!;
    assert.equal(tempAlert.nextSha256, null);
    assert.deepStrictEqual(tempAlert.diffstat, {
      kind: "deleted",
      addedLines: 0,
      removedLines: 2,
      netLineDelta: -2,
      diffstatUnavailable: false,
    });

    // 7) Oversize (>64B) write + undo -> PendingApproval (0 drift) + ConflictDraft on undo-dispatch (0 drift)
    const big1 = "export const LINE_1 = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';\nexport const LINE_2 = 'bbbbbbbbbbbb';\n";
    const big2 = "export const LINE_1 = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';\nexport const LINE_2 = 'cccccccccccc';\nexport const LINE_3 = 'dddd';\n";
    const wBig1 = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_b1_hooks/files/write", {
      path: "contracts/big.ts",
      content: big1,
      confirm: true,
    });
    assert.equal(wBig1.json.state, "Confirmed");
    const wBig2 = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_b1_hooks/files/write", {
      path: "contracts/big.ts",
      content: big2,
      confirm: true,
    });
    assert.equal(wBig2.json.state, "Confirmed");
    const countBeforeUndoPrep = countContractEvents();

    const undoPendingConflict = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_b1_hooks/files/undo", {
      effectId: String(wBig2.json.effectId),
    });
    assert.equal(undoPendingConflict.status, 200);
    assert.equal(undoPendingConflict.json.status, "PendingApproval");
    assert.equal(countContractEvents(), countBeforeUndoPrep, "PendingApproval undo must emit 0 drift");

    // Mutate file externally before undo-dispatch -> Ring-0 ConflictDraft -> ConflictPreservedUserEdit -> 0 drift!
    const undoConflictId = String(undoPendingConflict.json.undoEffectId);
    fs.writeFileSync(path.join(mountDir, "contracts", "big.ts"), `${big2}// concurrent external\n`, "utf8");
    assert.equal((await apiJson(daemon.url, tok, "POST", `/api/effects/${undoConflictId}/authorize`)).status, 200);
    const udConflict = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_b1_hooks/files/undo-dispatch", {
      effectId: String(wBig2.json.effectId),
      undoEffectId: undoConflictId,
    });
    assert.equal(udConflict.status, 200);
    assert.equal(udConflict.json.status, "ConflictPreservedUserEdit");
    assert.equal(countContractEvents(), countBeforeUndoPrep, "ConflictDraft undo-dispatch must emit 0 drift");

    // 8) Clean oversize undo-dispatch -> Undone emits exact drift!
    const wBig3 = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_b1_hooks/files/write", {
      path: "contracts/big2.ts",
      content: big1,
      confirm: true,
    });
    assert.equal(wBig3.json.state, "Confirmed");
    const wBig4 = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_b1_hooks/files/write", {
      path: "contracts/big2.ts",
      content: big2,
      confirm: true,
    });
    assert.equal(wBig4.json.state, "Confirmed");
    const countBeforeCleanUndo = countContractEvents();

    const undoPendingClean = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_b1_hooks/files/undo", {
      effectId: String(wBig4.json.effectId),
    });
    assert.equal(undoPendingClean.json.status, "PendingApproval");
    assert.equal(countContractEvents(), countBeforeCleanUndo);

    const cleanUndoId = String(undoPendingClean.json.undoEffectId);
    assert.equal((await apiJson(daemon.url, tok, "POST", `/api/effects/${cleanUndoId}/authorize`)).status, 200);
    const udClean = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_b1_hooks/files/undo-dispatch", {
      effectId: String(wBig4.json.effectId),
      undoEffectId: cleanUndoId,
    });
    assert.equal(udClean.status, 200);
    assert.equal(udClean.json.status, "Undone");
    assert.equal(udClean.json.restoredAction, "restored_content");
    assert.equal(countContractEvents(), countBeforeCleanUndo + 1);
    const big2Alert = (await getDrift("ws_consumer")).find((a) => a.relPath === "contracts/big2.ts")!;
    assert.deepStrictEqual(big2Alert.diffstat, {
      kind: "exact",
      addedLines: 1,
      removedLines: 2,
      netLineDelta: -1,
      diffstatUnavailable: false,
    });

    // 9) Oversize newly-created file -> undo (PendingApproval) -> undo-dispatch (Undone + deleted_created_file) -> deleted drift!
    const wBigNew = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_b1_hooks/files/write", {
      path: "contracts/big_new.ts",
      content: big1,
      confirm: true,
    });
    assert.equal(wBigNew.json.state, "Confirmed");
    const countBeforeDelUndoDisp = countContractEvents();

    const undoNewPrep = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_b1_hooks/files/undo", {
      effectId: String(wBigNew.json.effectId),
    });
    assert.equal(undoNewPrep.json.status, "PendingApproval");
    assert.equal(countContractEvents(), countBeforeDelUndoDisp, "PendingApproval delete undo must emit 0 drift");

    const delUndoId = String(undoNewPrep.json.undoEffectId);
    assert.equal((await apiJson(daemon.url, tok, "POST", `/api/effects/${delUndoId}/authorize`)).status, 200);
    const udDel = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_b1_hooks/files/undo-dispatch", {
      effectId: String(wBigNew.json.effectId),
      undoEffectId: delUndoId,
    });
    assert.equal(udDel.status, 200);
    assert.equal(udDel.json.status, "Undone");
    assert.equal(udDel.json.restoredAction, "deleted_created_file");
    assert.equal(countContractEvents(), countBeforeDelUndoDisp + 1);
    const bigNewAlert = (await getDrift("ws_consumer")).find((a) => a.relPath === "contracts/big_new.ts")!;
    assert.equal(bigNewAlert.nextSha256, null);
    assert.deepStrictEqual(bigNewAlert.diffstat, {
      kind: "deleted",
      addedLines: 0,
      removedLines: 2,
      netLineDelta: -2,
      diffstatUnavailable: false,
    });
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});

test("V04B1-2: Multi-mount same relPath isolation via stable mount_id", async () => {
  const dataDir = makeTempDir("silan-v04b1-mm-");
  const mountA = makeTempDir("silan-v04b1-mntA-");
  const mountB = makeTempDir("silan-v04b1-mntB-");
  const daemon = await createDaemon({ dataDir, port: 0 });
  const tok = daemon.authToken!;

  try {
    const mountIdA = deriveMountId(mountA);
    const mountIdB = deriveMountId(mountB);
    assert.notEqual(mountIdA, mountIdB);
    assert.match(mountIdA, /^mnt_[a-f0-9]{12}$/);

    fs.writeFileSync(path.join(mountA, "contract.ts"), "export const FROM = 'A_V1';\n", "utf8");
    fs.writeFileSync(path.join(mountB, "contract.ts"), "export const FROM = 'B_V1';\n", "utf8");

    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", "/api/spaces", {
          id: "spc_mm",
          name: "Multi Mount Space",
          mountedFolders: [mountA, mountB],
        })
      ).status,
      201,
    );

    // Bind mount-qualified workstream for A, mount-qualified for B, and global watcher for both
    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_mm/workstreams", {
          id: "ws_only_a",
          label: "Mount A Owner",
          contractGlobs: [`${mountIdA}:contract.ts`],
          watchGlobs: [`${mountIdA}:contract.ts`],
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_mm/workstreams", {
          id: "ws_only_b",
          label: "Mount B Owner",
          contractGlobs: [`${mountIdB}:contract.ts`],
          watchGlobs: [`${mountIdB}:contract.ts`],
        })
      ).status,
      201,
    );

    // Seed baseline across both mounts
    const seedRes = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_mm/workstreams/scan-contracts", {
      seedBaseline: true,
    });
    assert.equal(seedRes.status, 200);
    assert.equal(seedRes.json.seededCount, 2);
    assert.equal((seedRes.json.driftEvents as unknown[]).length, 0);

    // Modify ONLY mountA/contract.ts via daemon write (using absolute path)
    const writeA = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_mm/files/write", {
      path: path.join(mountA, "contract.ts"),
      content: "export const FROM = 'A_V2';\nexport const EXTRA = true;\n",
    });
    assert.equal(writeA.status, 200);
    assert.equal(writeA.json.state, "Confirmed");

    // Only ws_only_a sees drift with mountIdA; ws_only_b sees 0 drift!
    const driftA = (await apiJson(daemon.url, tok, "GET", "/api/spaces/spc_mm/workstreams/drift?workstreamId=ws_only_a"))
      .json.alerts as ContractDriftAlert[];
    const driftB = (await apiJson(daemon.url, tok, "GET", "/api/spaces/spc_mm/workstreams/drift?workstreamId=ws_only_b"))
      .json.alerts as ContractDriftAlert[];
    assert.equal(driftA.length, 1);
    assert.equal(driftA[0].mountId, mountIdA);
    assert.equal(driftA[0].relPath, "contract.ts");
    assert.equal(driftB.length, 0, "Mount B watcher must NOT fire on Mount A contract edit");

    // Verify both distinct digest rows coexist in workstream_contract_digests
    const activeDigests = daemon.store.contracts.listActiveDigests("spc_mm");
    assert.equal(activeDigests.length, 2);
    assert.deepStrictEqual(activeDigests.map((d) => d.mountId).sort(), [mountIdA, mountIdB].sort());
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountA, { recursive: true, force: true });
    fs.rmSync(mountB, { recursive: true, force: true });
  }
});

test("V04B1-3: External edit scan-contracts honesty, seedBaseline, deletion detection, and partialScan safety", async () => {
  const dataDir = makeTempDir("silan-v04b1-scan-");
  const mountDir = makeTempDir("silan-v04b1-scan-mnt-");
  const outsideFile = path.join(dataDir, "outside.ts");
  fs.writeFileSync(outsideFile, "export const SECRET = 1;\n", "utf8");
  const daemon = await createDaemon({ dataDir, port: 0 });
  const tok = daemon.authToken!;
  const cliDeps = { baseUrl: daemon.url, authToken: tok };

  try {
    fs.mkdirSync(path.join(mountDir, "sub"), { recursive: true });
    fs.writeFileSync(path.join(mountDir, "a.ts"), "line1\nline2\nline3\n", "utf8");
    fs.writeFileSync(path.join(mountDir, "sub", "b.ts"), "sub1\nsub2\n", "utf8");
    // Symlink inside mount must be safely ignored without breaking scan
    fs.symlinkSync(outsideFile, path.join(mountDir, "escape.ts"));

    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", "/api/spaces", {
          id: "spc_scan",
          name: "Scan Space",
          mountedFolders: [mountDir],
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_scan/workstreams", {
          id: "ws_scan",
          label: "Scanner",
          contractGlobs: ["**/*.ts"],
          watchGlobs: ["**/*.ts"],
        })
      ).status,
      201,
    );

    // 1) Seed baseline via CLI --seed-baseline -> 0 drift events
    const seedCli = await runCli(["workstream", "scan", "--space", "spc_scan", "--seed-baseline", "--json"], cliDeps);
    assert.equal(seedCli.exitCode, 0, seedCli.stderr);
    const seedOut = seedCli.data as ScanContractsResult;
    assert.equal(seedOut.seededCount, 2);
    assert.equal(seedOut.driftEvents.length, 0);
    assert.equal(seedOut.partialScan, false);

    // 2) Same-line-count full external replacement -> HONEST net_delta_only + diffstatUnavailable=true
    fs.writeFileSync(path.join(mountDir, "a.ts"), "ALPHA\nBETA\nGAMMA\n", "utf8");
    const extScan = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_scan/workstreams/scan-contracts", {});
    assert.equal(extScan.status, 200);
    const extRes = extScan.json as unknown as ScanContractsResult;
    assert.equal(extRes.driftEvents.length, 1);
    assert.equal(extRes.driftEvents[0].relPath, "a.ts");
    assert.deepStrictEqual(extRes.driftEvents[0].diffstat, {
      kind: "net_delta_only",
      addedLines: null,
      removedLines: null,
      netLineDelta: 0,
      diffstatUnavailable: true,
    });

    // 3) Large-file exact diff fallback (>4000 lines) must also honestly fall back to net_delta_only
    const bigPrev = Array.from({ length: 4005 }, (_, i) => `l${i}`).join("\n");
    const bigNext = Array.from({ length: 4008 }, (_, i) => `m${i}`).join("\n");
    const bigDiff = computeExactOrFallbackDiffstat(bigPrev, bigNext);
    assert.deepStrictEqual(bigDiff, {
      kind: "net_delta_only",
      addedLines: null,
      removedLines: null,
      netLineDelta: 3,
      diffstatUnavailable: true,
    });

    // 4) Delete sub/b.ts on disk, then run PARTIAL scans (maxDepth: 0 AND maxEntries: 1) -> NEVER emit deleted drift!
    fs.unlinkSync(path.join(mountDir, "sub", "b.ts"));

    const partialDepth = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_scan/workstreams/scan-contracts", {
      maxDepth: 0,
    });
    assert.equal(partialDepth.status, 200);
    assert.equal(partialDepth.json.partialScan, true);
    assert.equal(partialDepth.json.partialReason, "max_depth_reached");
    assert.equal((partialDepth.json.driftEvents as unknown[]).length, 0, "partialScan(maxDepth=0) must NOT emit deleted drift");

    const partialEntries = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_scan/workstreams/scan-contracts", {
      maxEntries: 1,
    });
    assert.equal(partialEntries.status, 200);
    assert.equal(partialEntries.json.partialScan, true);
    assert.equal(partialEntries.json.partialReason, "max_entries_reached");
    assert.equal((partialEntries.json.driftEvents as unknown[]).length, 0, "partialScan(maxEntries=1) must NOT emit deleted drift");

    // 5) Full complete scan now accurately emits deleted drift for sub/b.ts!
    const fullScan = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_scan/workstreams/scan-contracts", {});
    assert.equal(fullScan.status, 200);
    const fullRes = fullScan.json as unknown as ScanContractsResult;
    assert.equal(fullRes.partialScan, false);
    assert.equal(fullRes.driftEvents.length, 1);
    assert.equal(fullRes.driftEvents[0].relPath, "sub/b.ts");
    assert.equal(fullRes.driftEvents[0].nextSha256, null);
    assert.deepStrictEqual(fullRes.driftEvents[0].diffstat, {
      kind: "deleted",
      addedLines: 0,
      removedLines: 2,
      netLineDelta: -2,
      diffstatUnavailable: false,
    });

    // 6) Re-creating sub/b.ts emits created drift
    fs.writeFileSync(path.join(mountDir, "sub", "b.ts"), "reborn1\nreborn2\nreborn3\n", "utf8");
    const recreateScan = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_scan/workstreams/scan-contracts", {});
    assert.equal(recreateScan.status, 200);
    const recRes = recreateScan.json as unknown as ScanContractsResult;
    assert.equal(recRes.driftEvents.length, 1);
    assert.equal(recRes.driftEvents[0].relPath, "sub/b.ts");
    assert.equal(recRes.driftEvents[0].prevSha256, null);
    assert.equal(recRes.driftEvents[0].diffstat.kind, "created");
    assert.equal(recRes.driftEvents[0].diffstat.addedLines, 3);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});

test("V04B1-4: Zero-ReDoS glob safety & domain-agnostic advisory verifyHint (zero filename interpolation)", async () => {
  // 1) Unit checks on glob safety & matching semantics
  assert.equal(matchGlob("packages/**/src/*.ts", "packages/contracts/src/v04.ts"), true);
  assert.equal(matchGlob("packages/**/src/*.ts", "packages/src/v04.ts"), true);
  assert.equal(matchGlob("packages/*.ts", "packages/sub/v04.ts"), false);
  assert.equal(matchGlob("src/v?.ts", "src/v1.ts"), true);
  assert.equal(matchGlob("src/v?.ts", "src/v10.ts"), false);

  // Unsafe patterns strictly rejected
  assert.equal(isSafeGlobPattern("foo\u0000bar.ts"), false);
  assert.equal(isSafeGlobPattern("../secret.ts"), false);
  assert.equal(isSafeGlobPattern("src/../secret.ts"), false);
  assert.equal(isSafeGlobPattern("/etc/passwd"), false);
  assert.equal(isSafeGlobPattern("a\\b.ts"), false);
  assert.equal(isSafeGlobPattern("a".repeat(257)), false);
  assert.equal(isSafeGlobPattern("a*b*c*d*e*f*g*h*i*"), false);
  assert.equal(isSafeGlobPattern("*********"), false);
  assert.equal(isSafeGlobPattern("**/**/**/**/**/**/**/**/**"), false);
  assert.equal(matchGlob("../secret.ts", "../secret.ts"), false);

  // Adversarial worst-case 8-wildcard pattern completes instantaneously (zero ReDoS)
  const t0 = Date.now();
  const res = matchGlob("a*a*a*a*a*a*a*a*b", `${"a".repeat(400)}c`);
  const elapsedMs = Date.now() - t0;
  assert.equal(res, false);
  assert.ok(elapsedMs < 100, `Expected fast non-backtracking glob match, took ${elapsedMs}ms`);

  // 2) Domain-agnostic advisory verifyHint enforcement + malicious filename non-interpolation
  const dataDir = makeTempDir("silan-v04b1-sec-");
  const mountDir = makeTempDir("silan-v04b1-sec-mnt-");
  const daemon = await createDaemon({ dataDir, port: 0 });
  const tok = daemon.authToken!;
  const cliDeps = { baseUrl: daemon.url, authToken: tok };

  try {
    assert.equal(
      (await apiJson(daemon.url, tok, "POST", "/api/spaces", { id: "spc_sec", name: "Sec", mountedFolders: [mountDir] }))
        .status,
      201,
    );

    // Reject unsafe globs at API ingress with HTTP 400
    for (const badGlob of ["../escape.ts", "/abs/path.ts", "a*b*c*d*e*f*g*h*i*", "bad\u0000.ts"]) {
      const badRes = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_sec/workstreams", {
        label: "Bad",
        contractGlobs: [badGlob],
      });
      assert.equal(badRes.status, 400, `Expected 400 for unsafe glob '${badGlob}'`);
    }

    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_sec/workstreams", {
          id: "ws_sec",
          label: "Sec Watcher",
          contractGlobs: ["*.ts"],
          watchGlobs: ["*.ts"],
        })
      ).status,
      201,
    );

    // Malicious shell-metachar filename must NEVER appear in verifyHint (default null or caller-configured plain text)
    const evilFile = "evil$(touch_pwned);echo_hi.ts";
    fs.writeFileSync(path.join(mountDir, evilFile), "export const X = 0;\n", "utf8");

    // Default scan without verifyHint emits verifyHint: null (never auto-constructs a shell command or interpolates relPath)
    const defaultScan = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_sec/workstreams/scan-contracts", {});
    assert.equal(defaultScan.status, 200);
    const defaultAlert = (defaultScan.json.driftEvents as ContractDriftAlert[])[0];
    assert.equal(defaultAlert.relPath, evilFile);
    assert.equal(defaultAlert.verifyHint, null);

    // Domain-agnostic advisory hints across spreadsheets, writing, Python, Rust, and TS pass verbatim without filename interpolation
    const domainHints: Array<string | null> = [
      null,
      "Re-verify budget summary sheet",
      "重新核对汇总表公式",
      "核对术语表与主旨一致",
      "pytest tests/test_schema.py",
      "cargo test",
      "npx tsc --noEmit",
    ];
    for (let i = 0; i < domainHints.length; i++) {
      const hint = domainHints[i];
      fs.writeFileSync(path.join(mountDir, evilFile), `export const X = ${i + 1};\n`, "utf8");
      const scanRes = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_sec/workstreams/scan-contracts", {
        verifyHint: hint,
      });
      assert.equal(scanRes.status, 200);
      const alert = (scanRes.json.driftEvents as ContractDriftAlert[])[0];
      assert.equal(alert.relPath, evilFile);
      assert.equal(alert.verifyHint, hint);
      if (alert.verifyHint) {
        assert.equal(alert.verifyHint.includes(evilFile), false);
      }
    }

    // CLI `silan workstream scan --verify-hint "..."` works for any domain and persists cleanly in last_drift_json
    fs.writeFileSync(path.join(mountDir, evilFile), "export const X = 'cli_hint';\n", "utf8");
    const cliScan = await runCli(
      ["workstream", "scan", "--space", "spc_sec", "--verify-hint", "Re-verify budget summary sheet", "--json"],
      cliDeps,
    );
    assert.equal(cliScan.exitCode, 0, cliScan.stderr);
    assert.equal((cliScan.data as ScanContractsResult).driftEvents[0].verifyHint, "Re-verify budget summary sheet");

    // Reject invalid verifyHint values (control chars, empty, >240 chars) at API ingress with HTTP 400
    for (const badHint of ["", "   ", "pytest\nrm -rf /", "check\u0000sheet", "x".repeat(241)]) {
      const badScan = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_sec/workstreams/scan-contracts", {
        verifyHint: badHint,
      });
      assert.equal(badScan.status, 400, `Expected 400 for invalid verifyHint ${JSON.stringify(badHint)}`);
    }

    // Schema itself rejects control characters and legacy suggestedVerifyCommand field
    const baseAlert = {
      spaceId: "spc_sec",
      mountId: deriveMountId(mountDir),
      relPath: "a.ts",
      prevSha256: null,
      nextSha256: "a".repeat(64),
      diffstat: { kind: "created", addedLines: 1, removedLines: 0, netLineDelta: 1, diffstatUnavailable: false },
      sourceWorkstreamId: null,
      affectedWorkstreamIds: [],
      affectedBotIds: [],
      eventCursor: 1,
      generation: 1,
      detectedAtMs: Date.now(),
    };
    assert.equal(ContractDriftAlertSchema.safeParse({ ...baseAlert, verifyHint: "ok\u0007bell" }).success, false);
    assert.equal(
      ContractDriftAlertSchema.safeParse({ ...baseAlert, suggestedVerifyCommand: "npx tsc --noEmit" }).success,
      false,
    );
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});

test("V04B1-5: Generation-CAS ack guards & silan brief --workstream --scan persistence across >1000 noise events", async () => {
  const dataDir = makeTempDir("silan-v04b1-ack-");
  const mountDir = makeTempDir("silan-v04b1-ack-mnt-");
  const daemon = await createDaemon({ dataDir, port: 0 });
  const tok = daemon.authToken!;
  const cliDeps = { baseUrl: daemon.url, authToken: tok };

  try {
    fs.writeFileSync(path.join(mountDir, "schema.ts"), "export interface User { id: string; }\n", "utf8");
    assert.equal(
      (await apiJson(daemon.url, tok, "POST", "/api/spaces", { id: "spc_ack", name: "Ack Space", mountedFolders: [mountDir] }))
        .status,
      201,
    );
    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_ack/workstreams", {
          id: "ws_ack_target",
          label: "Frontend Consumer",
          contractGlobs: ["schema.ts"],
          watchGlobs: ["schema.ts"],
        })
      ).status,
      201,
    );

    // Seed baseline silently
    assert.equal(
      (await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_ack/workstreams/scan-contracts", { seedBaseline: true })).status,
      200,
    );

    // External edit to schema.ts, then trigger detection via `silan brief --workstream ws_ack_target --scan`
    fs.writeFileSync(
      path.join(mountDir, "schema.ts"),
      "export interface User { id: string; role: string; }\nexport interface Team { id: string; }\n",
      "utf8",
    );

    const brief1 = await runCli(
      [
        "brief",
        "spc_ack",
        "--workstream",
        "ws_ack_target",
        "--scan",
        "--verify-hint",
        "pytest tests/test_schema.py",
        "--json",
      ],
      cliDeps,
    );
    assert.equal(brief1.exitCode, 0, brief1.stderr);
    const b1Data = brief1.data as {
      alerts: string[];
      driftAlerts: ContractDriftAlert[];
      pullHints: string[];
      changes: Array<{ type: string; kind: string }>;
    };
    assert.equal(b1Data.driftAlerts.length, 1);
    const driftAlert = b1Data.driftAlerts[0];
    assert.equal(driftAlert.generation, 2);
    assert.equal(driftAlert.verifyHint, "pytest tests/test_schema.py");
    assert.ok(
      b1Data.alerts.some(
        (a) => a.startsWith("CONTRACT CHANGED (schema.ts):") && a.includes("verifyHint=pytest tests/test_schema.py"),
      ),
      `Expected CONTRACT CHANGED alert, got: ${JSON.stringify(b1Data.alerts)}`,
    );
    assert.ok(
      b1Data.pullHints.some(
        (h) => h === `silan workstream ack ws_ack_target --space spc_ack --generation 2 --cursor ${driftAlert.eventCursor}`,
      ),
      `Expected ack pullHint, got: ${JSON.stringify(b1Data.pullHints)}`,
    );
    // Deduplicated: only 1 contract.changed pointer in changes
    assert.equal(b1Data.changes.filter((c) => c.type === "contract.changed").length, 1);

    // Flood >1000 noise events into daemon_events so cursor advances far past driftAlert.eventCursor
    const epoch = daemon.kernel.getAuthorityEpoch();
    for (let i = 0; i < 1050; i++) {
      daemon.store.emitEvent({
        type: "spend.recorded",
        spaceId: "spc_ack",
        authorityEpoch: epoch,
        payload: { noiseIdx: i },
      });
    }
    const latestAfterNoise = daemon.store.getLatestCursor();
    assert.ok(latestAfterNoise >= driftAlert.eventCursor + 1050);

    // Even with --since = latestAfterNoise, silan brief MUST still surface unacked CONTRACT CHANGED!
    const briefAfterNoise = await runCli(
      ["brief", "spc_ack", "--workstream", "ws_ack_target", "--since", String(latestAfterNoise), "--json"],
      cliDeps,
    );
    assert.equal(briefAfterNoise.exitCode, 0, briefAfterNoise.stderr);
    const bnData = briefAfterNoise.data as { alerts: string[]; driftAlerts: ContractDriftAlert[] };
    assert.equal(bnData.driftAlerts.length, 1);
    assert.ok(bnData.alerts.some((a) => a.startsWith("CONTRACT CHANGED (schema.ts):")));

    // CAS rejection tests: stale generation -> 409, future cursor -> 400
    const staleGenRes = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_ack/workstreams/ws_ack_target/ack", {
      generation: 1,
      cursor: driftAlert.eventCursor,
    });
    assert.equal(staleGenRes.status, 409);

    const futureCurRes = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_ack/workstreams/ws_ack_target/ack", {
      generation: 2,
      cursor: latestAfterNoise + 500,
    });
    assert.equal(futureCurRes.status, 400);

    // Valid ack via CLI `silan workstream ack`
    const ackCli = await runCli(
      [
        "workstream",
        "ack",
        "ws_ack_target",
        "--space",
        "spc_ack",
        "--generation",
        "2",
        "--cursor",
        String(driftAlert.eventCursor),
        "--json",
      ],
      cliDeps,
    );
    assert.equal(ackCli.exitCode, 0, ackCli.stderr);
    assert.equal((ackCli.data as { ackedCursor: number }).ackedCursor, driftAlert.eventCursor);

    // Cursor regression -> 400
    const regressRes = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_ack/workstreams/ws_ack_target/ack", {
      generation: 2,
      cursor: driftAlert.eventCursor - 1,
    });
    assert.equal(regressRes.status, 400);

    // Immediately after ack, brief (even with --since 0!) and `workstream drift` MUST be clear!
    const briefCleared = await runCli(
      ["brief", "spc_ack", "--workstream", "ws_ack_target", "--since", "0", "--json"],
      cliDeps,
    );
    assert.equal(briefCleared.exitCode, 0, briefCleared.stderr);
    const bcData = briefCleared.data as { alerts: string[]; driftAlerts: ContractDriftAlert[]; pullHints: string[] };
    assert.equal(bcData.driftAlerts.length, 0);
    assert.equal(bcData.alerts.some((a) => a.includes("CONTRACT CHANGED")), false);
    assert.equal(bcData.pullHints.some((h) => h.includes("workstream ack")), false);

    const driftCli = await runCli(
      ["workstream", "drift", "--space", "spc_ack", "--workstream", "ws_ack_target", "--json"],
      cliDeps,
    );
    assert.equal(driftCli.exitCode, 0, driftCli.stderr);
    assert.equal((driftCli.data as { alerts: unknown[] }).alerts.length, 0);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});

test("V04B1-6: Physical compartment shred leaves 0 bytes of contract paths/hashes/alerts in daemon.sqlite and rejects post-shred calls with 410", async () => {
  const dataDir = makeTempDir("silan-v04b1-shred-");
  const mountDir = makeTempDir("silan-v04b1-shred-mnt-");
  const daemon = await createDaemon({ dataDir, port: 0 });
  const tok = daemon.authToken!;

  try {
    const canaryRelPath = "secret_project_canary_99182_schema.ts";
    fs.writeFileSync(path.join(mountDir, canaryRelPath), "export const TOP_SECRET_V1 = 'alpha';\n", "utf8");

    const spcRes = await apiJson(daemon.url, tok, "POST", "/api/spaces", {
      id: "spc_shred_b1",
      name: "Shred Contract Space",
      mountedFolders: [mountDir],
    });
    assert.equal(spcRes.status, 201);
    const compartmentId = (spcRes.json.space as { compartmentId: string }).compartmentId;

    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_shred_b1/workstreams", {
          id: "ws_shred_1",
          label: "Shred Watcher",
          contractGlobs: ["*.ts"],
          watchGlobs: ["*.ts"],
        })
      ).status,
      201,
    );

    const writeRes = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_shred_b1/files/write", {
      path: canaryRelPath,
      content: "export const TOP_SECRET_V2 = 'beta';\nexport const SECOND = 2;\n",
    });
    assert.equal(writeRes.status, 200);
    assert.equal(writeRes.json.state, "Confirmed");

    const driftBefore = (await apiJson(daemon.url, tok, "GET", "/api/spaces/spc_shred_b1/workstreams/drift")).json
      .alerts as ContractDriftAlert[];
    assert.equal(driftBefore.length, 1);
    const canarySha = driftBefore[0].nextSha256!;
    assert.ok(canarySha.length === 64);

    // Physically shred the Space compartment
    const shredRes = await apiJson(daemon.url, tok, "POST", `/api/compartments/${encodeURIComponent(compartmentId)}/shred`, {});
    assert.equal(shredRes.status, 200);

    // Post-shred scan-contracts, drift, and ack MUST all reject with HTTP 410
    assert.equal(
      (await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_shred_b1/workstreams/scan-contracts", {})).status,
      410,
    );
    assert.equal(
      (await apiJson(daemon.url, tok, "GET", "/api/spaces/spc_shred_b1/workstreams/drift")).status,
      410,
    );
    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_shred_b1/workstreams/ws_shred_1/ack", {
          generation: 2,
          cursor: driftBefore[0].eventCursor,
        })
      ).status,
      410,
    );

    // Close daemon and verify 0 rows AND 0 raw bytes of canaryRelPath / canarySha survive in daemon.sqlite or -wal
    await daemon.close();

    const dbPath = path.join(dataDir, "daemon.sqlite");
    const roDb = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const cnt = (
        roDb.prepare(`SELECT COUNT(*) AS c FROM workstream_contract_digests WHERE space_id = ?`).get("spc_shred_b1") as {
          c: number;
        }
      ).c;
      assert.equal(Number(cnt), 0);
      const alertCnt = (
        roDb.prepare(`SELECT COUNT(*) AS c FROM workstream_drift_alerts WHERE space_id = ?`).get("spc_shred_b1") as {
          c: number;
        }
      ).c;
      assert.equal(Number(alertCnt), 0);
    } finally {
      roDb.close();
    }

    const rawDbBytes = fs.readFileSync(dbPath);
    assert.equal(rawDbBytes.includes(Buffer.from(canaryRelPath, "utf8")), false, "canary relPath leaked in daemon.sqlite");
    assert.equal(rawDbBytes.includes(Buffer.from(canarySha, "utf8")), false, "canary sha256 leaked in daemon.sqlite");

    const walPath = `${dbPath}-wal`;
    if (fs.existsSync(walPath)) {
      const rawWal = fs.readFileSync(walPath);
      assert.equal(rawWal.includes(Buffer.from(canaryRelPath, "utf8")), false, "canary relPath leaked in daemon.sqlite-wal");
      assert.equal(rawWal.includes(Buffer.from(canarySha, "utf8")), false, "canary sha256 leaked in daemon.sqlite-wal");
    }
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});

test("V04B1-7: R1 regressions — streaming opendirSync scan (2500 files), non-clobbering per-workstream alerts, monotonic seedBaseline, shred of workstream_drift_alerts, and NB-3 error propagation", async () => {
  // 0) Unit checks for GOV-1 (extglob rejection + diff maxEditDistance fallback) & NB-3 (no silent post-read swallow)
  for (const metaGlob of ["[a-z].ts", "{a,b}.ts", "!(foo).ts", "(a|b).ts", "a**b.ts", "a*b*c*d.ts"]) {
    assert.equal(isSafeGlobPattern(metaGlob), false, `Expected unsafe glob rejected: ${metaGlob}`);
  }
  assert.equal(isSafeGlobPattern("packages/**/src/*-*.ts"), true);
  assert.equal(matchGlob("packages/**/src/*-*.ts", "packages/core/src/api-v1.ts"), true);
  assert.equal(matchGlob("a/**/*.ts", "a/c.ts"), true);

  const editCapFallback = computeExactOrFallbackDiffstat(
    Array.from({ length: 20 }, (_, i) => `old_${i}`).join("\n"),
    Array.from({ length: 22 }, (_, i) => `new_${i}`).join("\n"),
    { maxEditDistance: 2 },
  );
  assert.deepStrictEqual(editCapFallback, {
    kind: "net_delta_only",
    addedLines: null,
    removedLines: null,
    netLineDelta: 2,
    diffstatUnavailable: true,
  });

  // NB-3: unexpected post-mutation readFile error MUST propagate instead of silently returning null
  assert.throws(
    () =>
      recordFileMutationContractDrift({
        contractsStore: {
          recordContractChange: () => {
            throw new Error("should not be called");
          },
        },
        spaceId: "spc_nb3",
        authorityEpoch: 1,
        port: {
          getMountedFolders: () => ["/tmp/mnt"],
          readFile: () => {
            throw new Error("SymlinkEscapeDenied: simulated race");
          },
        } as unknown as Parameters<typeof recordFileMutationContractDrift>[0]["port"],
        targetPath: "/tmp/mnt/contracts/api.ts",
      }),
    /SymlinkEscapeDenied/,
  );

  // 1) B1-1: Streaming opendirSync on 2,500-file flat directory with maxEntries=10 (<200ms, partialScan=true, 0 false deletions)
  const dataDir = makeTempDir("silan-v04b1-r1-");
  const flatMount = makeTempDir("silan-v04b1-flat-");
  const workMount = makeTempDir("silan-v04b1-work-");
  const daemon = await createDaemon({ dataDir, port: 0 });
  const tok = daemon.authToken!;

  try {
    for (let i = 0; i < 2500; i++) {
      fs.writeFileSync(path.join(flatMount, `f_${String(i).padStart(4, "0")}.txt`), `n=${i}\n`, "utf8");
    }
    fs.mkdirSync(path.join(flatMount, "contracts"), { recursive: true });
    fs.writeFileSync(path.join(flatMount, "contracts", "keep.ts"), "export const KEEP = 1;\n", "utf8");

    assert.equal(
      (await apiJson(daemon.url, tok, "POST", "/api/spaces", { id: "spc_flat", name: "Flat Dir Space", mountedFolders: [flatMount] })).status,
      201,
    );
    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_flat/workstreams", {
          id: "ws_flat",
          label: "Flat Watcher",
          contractGlobs: ["contracts/*.ts"],
          watchGlobs: ["contracts/*.ts"],
        })
      ).status,
      201,
    );
    // Write contracts/keep.ts via daemon so it has an active digest row in workstream_contract_digests
    const writeKeep = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_flat/files/write", {
      path: "contracts/keep.ts",
      content: "export const KEEP = 2;\n",
    });
    assert.equal(writeKeep.status, 200);
    assert.equal(writeKeep.json.state, "Confirmed");

    const t0 = Date.now();
    const boundedScan = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_flat/workstreams/scan-contracts", {
      maxEntries: 10,
    });
    const elapsedMs = Date.now() - t0;
    assert.equal(boundedScan.status, 200);
    const boundedRes = boundedScan.json as unknown as ScanContractsResult;
    assert.equal(boundedRes.partialScan, true);
    assert.equal(boundedRes.partialReason, "max_entries_reached");
    assert.ok(boundedRes.scannedFiles <= 10, `Expected <= 10 scanned files, got ${boundedRes.scannedFiles}`);
    assert.equal(boundedRes.driftEvents.length, 0, "Bounded partial scan must emit 0 false deletion alerts");
    assert.ok(elapsedMs < 200, `Expected streaming opendirSync scan < 200ms on 2500 files, took ${elapsedMs}ms`);

    // 2) B1-2 + B1-3 + Shred of workstream_drift_alerts
    fs.mkdirSync(path.join(workMount, "contracts"), { recursive: true });
    const apiRelPath = "contracts/api_canary_7721.ts";
    fs.writeFileSync(path.join(workMount, apiRelPath), "export type V = 1;\n", "utf8");

    const spcWorkRes = await apiJson(daemon.url, tok, "POST", "/api/spaces", {
      id: "spc_b1_r1",
      name: "Wave B1 R1 Space",
      mountedFolders: [workMount],
    });
    assert.equal(spcWorkRes.status, 201);
    const workCompartmentId = (spcWorkRes.json.space as { compartmentId: string }).compartmentId;

    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_b1_r1/workstreams", {
          id: "ws_1",
          label: "Workstream 1",
          contractGlobs: ["contracts/*.ts"],
          watchGlobs: ["contracts/*.ts"],
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_b1_r1/workstreams", {
          id: "ws_2",
          label: "Workstream 2",
          contractGlobs: ["contracts/*.ts"],
          watchGlobs: ["contracts/*.ts"],
        })
      ).status,
      201,
    );

    // Initial seed baseline -> 1 file seeded, 0 drift
    const initSeed = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_b1_r1/workstreams/scan-contracts", {
      seedBaseline: true,
    });
    assert.equal(initSeed.status, 200);
    assert.equal(initSeed.json.seededCount, 1);

    // B1-2: ws_1 edits api.ts (notifies ws_2) -> BEFORE ws_2 acks, ws_2 edits api.ts (notifies ws_1)
    const editByWs1 = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_b1_r1/files/write", {
      path: apiRelPath,
      content: "export type V = 2;\nexport type FromWs1 = true;\n",
      sourceWorkstreamId: "ws_1",
      verifyHint: "CANARY_HINT_WS1_TO_WS2_8831",
    });
    assert.equal(editByWs1.status, 200);
    assert.equal(editByWs1.json.state, "Confirmed");

    const editByWs2 = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_b1_r1/files/write", {
      path: apiRelPath,
      content: "export type V = 3;\nexport type FromWs2 = true;\n",
      sourceWorkstreamId: "ws_2",
      verifyHint: "CANARY_HINT_WS2_TO_WS1_9942",
    });
    assert.equal(editByWs2.status, 200);
    assert.equal(editByWs2.json.state, "Confirmed");

    // BOTH ws_2 and ws_1 MUST retain their own unacked alerts without cross-workstream clobbering!
    const ws2Alerts = (await apiJson(daemon.url, tok, "GET", "/api/spaces/spc_b1_r1/workstreams/drift?workstreamId=ws_2"))
      .json.alerts as ContractDriftAlert[];
    const ws1Alerts = (await apiJson(daemon.url, tok, "GET", "/api/spaces/spc_b1_r1/workstreams/drift?workstreamId=ws_1"))
      .json.alerts as ContractDriftAlert[];
    const spaceWideAlerts = (await apiJson(daemon.url, tok, "GET", "/api/spaces/spc_b1_r1/workstreams/drift"))
      .json.alerts as ContractDriftAlert[];

    assert.equal(ws2Alerts.length, 1, "ws_2 unacked alert MUST NOT be clobbered by ws_2's own subsequent edit");
    assert.equal(ws2Alerts[0].sourceWorkstreamId, "ws_1");
    assert.equal(ws2Alerts[0].verifyHint, "CANARY_HINT_WS1_TO_WS2_8831");
    assert.equal(ws1Alerts.length, 1, "ws_1 unacked alert MUST be preserved");
    assert.equal(ws1Alerts[0].sourceWorkstreamId, "ws_2");
    assert.equal(ws1Alerts[0].verifyHint, "CANARY_HINT_WS2_TO_WS1_9942");
    assert.equal(spaceWideAlerts.length, 2, "Space-wide drift MUST surface both distinct unacked alerts");

    // Acking ws_2 clears ONLY ws_2 while leaving ws_1 intact
    const ackWs2 = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_b1_r1/workstreams/ws_2/ack", {
      generation: ws2Alerts[0].generation,
      cursor: ws2Alerts[0].eventCursor,
    });
    assert.equal(ackWs2.status, 200);
    assert.equal(
      ((await apiJson(daemon.url, tok, "GET", "/api/spaces/spc_b1_r1/workstreams/drift?workstreamId=ws_2")).json.alerts as unknown[]).length,
      0,
    );
    assert.equal(
      ((await apiJson(daemon.url, tok, "GET", "/api/spaces/spc_b1_r1/workstreams/drift?workstreamId=ws_1")).json.alerts as unknown[]).length,
      1,
    );

    // B1-3: Digest currently holds H(V3). External edit to V4 + brand-new unseen file.
    // Re-running seedBaseline: true MUST NOT overwrite H(V3) or swallow V3 -> V4!
    const digestV3 = daemon.store.contracts.listActiveDigests("spc_b1_r1").find((d) => d.relPath === apiRelPath)!;
    assert.ok(digestV3);
    const shaV3 = digestV3.sha256;

    fs.writeFileSync(path.join(workMount, apiRelPath), "export type V = 4;\nexport type ExternalV4 = true;\nexport type Extra = 4;\n", "utf8");
    fs.writeFileSync(path.join(workMount, "contracts", "unseen_new.ts"), "export const NEW = 1;\n", "utf8");

    const reSeed = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_b1_r1/workstreams/scan-contracts", {
      seedBaseline: true,
    });
    assert.equal(reSeed.status, 200);
    assert.equal(reSeed.json.seededCount, 1, "seedBaseline must seed ONLY the brand-new unseen file");
    assert.equal((reSeed.json.driftEvents as unknown[]).length, 0);

    const digestAfterReSeed = daemon.store.contracts.listActiveDigests("spc_b1_r1").find((d) => d.relPath === apiRelPath)!;
    assert.equal(digestAfterReSeed.sha256, shaV3, "seedBaseline MUST NOT overwrite existing baseline sha256");

    // Subsequent normal scan MUST detect V3 -> V4 cleanly!
    const catchupScan = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_b1_r1/workstreams/scan-contracts", {});
    assert.equal(catchupScan.status, 200);
    const catchupRes = catchupScan.json as unknown as ScanContractsResult;
    assert.equal(catchupRes.driftEvents.length, 1);
    assert.equal(catchupRes.driftEvents[0].relPath, apiRelPath);
    assert.equal(catchupRes.driftEvents[0].prevSha256, shaV3);
    assert.notEqual(catchupRes.driftEvents[0].nextSha256, shaV3);
    const shaV4 = catchupRes.driftEvents[0].nextSha256!;

    // 4) Physical space shred leaves 0 rows AND 0 raw bytes of workstream_drift_alerts in daemon.sqlite & -wal
    const shredRes = await apiJson(daemon.url, tok, "POST", `/api/compartments/${encodeURIComponent(workCompartmentId)}/shred`, {});
    assert.equal(shredRes.status, 200);

    await daemon.close();

    const dbPath = path.join(dataDir, "daemon.sqlite");
    const roDb = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const alertRows = (
        roDb.prepare(`SELECT COUNT(*) AS c FROM workstream_drift_alerts WHERE space_id = ?`).get("spc_b1_r1") as { c: number }
      ).c;
      const digestRows = (
        roDb.prepare(`SELECT COUNT(*) AS c FROM workstream_contract_digests WHERE space_id = ?`).get("spc_b1_r1") as { c: number }
      ).c;
      assert.equal(Number(alertRows), 0, "workstream_drift_alerts must have 0 rows post-shred");
      assert.equal(Number(digestRows), 0, "workstream_contract_digests must have 0 rows post-shred");
    } finally {
      roDb.close();
    }

    const canaries = [apiRelPath, shaV3, shaV4, "CANARY_HINT_WS1_TO_WS2_8831", "CANARY_HINT_WS2_TO_WS1_9942"];
    const rawDb = fs.readFileSync(dbPath);
    for (const canary of canaries) {
      assert.equal(rawDb.includes(Buffer.from(canary, "utf8")), false, `Canary '${canary}' leaked in daemon.sqlite`);
    }
    const walPath = `${dbPath}-wal`;
    if (fs.existsSync(walPath)) {
      const rawWal = fs.readFileSync(walPath);
      for (const canary of canaries) {
        assert.equal(rawWal.includes(Buffer.from(canary, "utf8")), false, `Canary '${canary}' leaked in daemon.sqlite-wal`);
      }
    }
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(flatMount, { recursive: true, force: true });
    fs.rmSync(workMount, { recursive: true, force: true });
  }
});
