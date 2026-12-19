import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { runCli } from "../apps/cli/src/index.ts";
import { createDaemon } from "../apps/daemon/src/index.ts";
import type { MemoryClosureResult, MemoryProvenanceEdge } from "../packages/contracts/src/index.ts";
import type { ClockSource } from "../packages/kernel/src/index.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

class ManualClock implements ClockSource {
  wallMs: number;
  bootMs: number;

  constructor(initialWallMs: number, initialBootMs = 1_000) {
    this.wallMs = initialWallMs;
    this.bootMs = initialBootMs;
  }

  advance(deltaMs: number): void {
    this.wallMs += deltaMs;
    this.bootMs += deltaMs;
  }

  setWall(wallMs: number): void {
    const delta = Math.max(0, wallMs - this.wallMs);
    this.wallMs = wallMs;
    this.bootMs += delta;
  }

  wallNowMs(): number {
    return this.wallMs;
  }
  bootNowMs(): number {
    return this.bootMs;
  }
  monoNowMs(): number {
    return this.bootMs;
  }
  bootSessionId(): string {
    return "test-boot-session-b2";
  }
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

test("V04B2-1: Immutable revision lineage on POST /api/lineage, cycle rejection, untrusted truthRecordId fail-closed & consolidation non-inheritance", async () => {
  const dataDir = makeTempDir("silan-v04b2-1-");
  const daemon = await createDaemon({ dataDir, port: 0 });
  const tok = daemon.authToken!;

  try {
    assert.equal(
      (await apiJson(daemon.url, tok, "POST", "/api/spaces", { id: "spc_b2_1", name: "Lineage Space" })).status,
      201,
    );

    // 1) Server-minted verified truth records via bindTruthRecord: true
    const memARes = await apiJson(daemon.url, tok, "POST", "/api/memory", {
      scope: "space",
      spaceId: "spc_b2_1",
      layer: "L1",
      title: "Root Fact A",
      content: "Verified baseline telemetry from sensor A.",
      evidenceQuote: "sensor A baseline verified",
      bindTruthRecord: true,
    });
    assert.equal(memARes.status, 201);
    const memA = memARes.json.entry as { id: string; lineageId: string; revision: number; truthRecordId: string; truthVerified: boolean };
    assert.equal(memA.truthVerified, true);
    assert.ok(memA.truthRecordId);

    const memBRes = await apiJson(daemon.url, tok, "POST", "/api/memory", {
      scope: "space",
      spaceId: "spc_b2_1",
      layer: "L1",
      title: "Derived Conclusion B",
      content: "Conclusion B before provenance binding.",
      evidenceQuote: "conclusion B quote",
      bindTruthRecord: true,
    });
    assert.equal(memBRes.status, 201);
    const memB1 = memBRes.json.entry as { id: string; lineageId: string; revision: number; truthRecordId: string; truthVerified: boolean };

    // 2) POST /api/lineage mints a NEW immutable revision (rev 2) & NEW Ring-0 record without mutating B1's dep_edges
    const linkRes = await apiJson(daemon.url, tok, "POST", "/api/lineage", {
      sourceMemoryId: memB1.id,
      spaceId: "spc_b2_1",
      links: [{ targetMemoryId: memA.id, relation: "derived_from", andGroup: 0 }],
      note: "Link B to verified root A",
    });
    assert.equal(linkRes.status, 201);
    const memB2 = linkRes.json.entry as { id: string; lineageId: string; revision: number; isHead: boolean; truthRecordId: string; truthVerified: boolean };
    assert.notEqual(memB2.id, memB1.id);
    assert.equal(memB2.lineageId, memB1.lineageId);
    assert.equal(memB2.revision, 2);
    assert.equal(memB2.isHead, true);
    assert.equal(memB2.truthVerified, true);
    assert.notEqual(memB2.truthRecordId, memB1.truthRecordId);
    const edges = linkRes.json.edges as MemoryProvenanceEdge[];
    assert.equal(edges.length, 1);
    assert.equal(edges[0].srcId, memB2.id);
    assert.equal(edges[0].dstId, memA.id);
    assert.equal(edges[0].relation, "derived_from");

    // Verify B1 is superseded in cognition.sqlite and B1's Ring-0 record was NOT mutated
    const history = daemon.memoryStore.getLineageHistory(memB1.lineageId);
    assert.equal(history.length, 2);
    assert.equal(history[0].id, memB1.id);
    assert.equal(history[0].isHead, false);
    assert.ok(history[0].supersededAtMs !== null);
    assert.equal(history[1].id, memB2.id);
    assert.equal(history[1].isHead, true);

    const roKernel = new DatabaseSync(daemon.kernel.dbPath, { readOnly: true });
    try {
      const b1Deps = roKernel.prepare(`SELECT target_id, kind FROM dep_edges WHERE src_id = ?`).all(memB1.truthRecordId) as Array<{ target_id: string; kind: string }>;
      const b2Deps = roKernel.prepare(`SELECT target_id, kind FROM dep_edges WHERE src_id = ?`).all(memB2.truthRecordId) as Array<{ target_id: string; kind: string }>;
      assert.equal(b1Deps.length, 0, "Existing Ring-0 record dep_edges must NEVER be mutated");
      assert.ok(b2Deps.some((d) => d.target_id === memA.truthRecordId && d.kind === "causal"));
      assert.ok(b2Deps.some((d) => d.target_id === memB1.truthRecordId && d.kind === "causal"));
    } finally {
      roKernel.close();
    }

    // Verify provenance.linked event emitted
    const events = daemon.store.getEventsAfter(0, 200).events;
    assert.ok(events.some((e) => e.type === "provenance.linked" && e.entityId === memB2.id));

    // 3) Cycle rejection (self-loop, 2-hop revision-crossing cycle, 3-hop cycle)
    const selfLoop = await apiJson(daemon.url, tok, "POST", "/api/lineage", {
      sourceMemoryId: memB2.id,
      links: [{ targetMemoryId: memB2.id, relation: "derived_from" }],
    });
    assert.equal(selfLoop.status, 400);
    assert.match(String(selfLoop.json.error), /ProvenanceCycleDetected/);

    const twoHopCycle = await apiJson(daemon.url, tok, "POST", "/api/lineage", {
      sourceMemoryId: memA.id,
      links: [{ targetMemoryId: memB2.id, relation: "derived_from" }],
    });
    assert.equal(twoHopCycle.status, 400);
    assert.match(String(twoHopCycle.json.error), /ProvenanceCycleDetected/);

    const memCRes = await apiJson(daemon.url, tok, "POST", "/api/memory", {
      scope: "space",
      spaceId: "spc_b2_1",
      layer: "L1",
      title: "Node C",
      content: "C depends on B2.",
      evidenceQuote: "C quote",
      links: [{ targetMemoryId: memB2.id, relation: "derived_from" }],
    });
    assert.equal(memCRes.status, 201);
    const memC = memCRes.json.entry as { id: string };
    const threeHopCycle = await apiJson(daemon.url, tok, "POST", "/api/lineage", {
      sourceMemoryId: memA.id,
      links: [{ targetMemoryId: memC.id, relation: "supports" }],
    });
    assert.equal(threeHopCycle.status, 400);
    assert.match(String(threeHopCycle.json.error), /ProvenanceCycleDetected/);

    // 4) Untrusted client-supplied truthRecordId MUST remain unverified (truth_verified=0, closure fail-closed, rejected as link target)
    const forgedRes = await apiJson(daemon.url, tok, "POST", "/api/memory", {
      scope: "space",
      spaceId: "spc_b2_1",
      layer: "L1",
      title: "Forged Truth Ref",
      content: "Client tried to supply an arbitrary truthRecordId.",
      evidenceQuote: "forged quote",
      truthRecordId: memA.truthRecordId,
    });
    assert.equal(forgedRes.status, 201);
    const forged = forgedRes.json.entry as { id: string; truthRecordId?: string; truthVerified: boolean };
    assert.equal(forged.truthVerified, false, "Client-supplied truthRecordId must NEVER set truth_verified=1");

    // Omitting spaceId returns 404 (default space isolation, zero existence oracle)
    assert.equal((await apiJson(daemon.url, tok, "GET", `/api/memory/${forged.id}/closure`)).status, 404);
    const forgedClosureRes = await apiJson(daemon.url, tok, "GET", `/api/memory/${forged.id}/closure?spaceId=spc_b2_1`);
    assert.equal(forgedClosureRes.status, 200);
    const forgedClosure = forgedClosureRes.json.closure as MemoryClosureResult;
    assert.equal(forgedClosure.verifiedTruth, false);
    assert.equal(forgedClosure.justified, false);
    assert.equal(forgedClosure.clean, false);
    assert.equal(forgedClosure.authorized, false);
    assert.equal(forgedClosure.publishable, false);

    // Reject linking derived_from/supports to an unverified target with 409 TargetTruthUnverified
    const linkUnverified = await apiJson(daemon.url, tok, "POST", "/api/lineage", {
      sourceMemoryId: memC.id,
      links: [{ targetMemoryId: forged.id, relation: "derived_from" }],
    });
    assert.equal(linkUnverified.status, 409);
    assert.match(String(linkUnverified.json.error), /TargetTruthUnverified/);

    // Cannot pass untrusted truthRecordId alongside bindTruthRecord: true
    const conflictBind = await apiJson(daemon.url, tok, "POST", "/api/memory", {
      scope: "space",
      spaceId: "spc_b2_1",
      layer: "L1",
      title: "Conflict Bind",
      content: "Reject both",
      evidenceQuote: "q",
      truthRecordId: "rec_fake_123",
      bindTruthRecord: true,
    });
    assert.equal(conflictBind.status, 400);

    // POST /api/memory/:id/bind-truth mints a fresh verified revision for previously unverified memory
    const bindRes = await apiJson(daemon.url, tok, "POST", `/api/memory/${forged.id}/bind-truth`);
    assert.equal(bindRes.status, 201);
    const boundEntry = bindRes.json.entry as { id: string; revision: number; truthVerified: boolean; truthRecordId: string };
    assert.equal(boundEntry.revision, 2);
    assert.equal(boundEntry.truthVerified, true);
    assert.notEqual(boundEntry.truthRecordId, memA.truthRecordId);
    const boundClosure = (await apiJson(daemon.url, tok, "GET", `/api/memory/${boundEntry.id}/closure?spaceId=spc_b2_1`)).json.closure as MemoryClosureResult;
    assert.equal(boundClosure.verifiedTruth, true);
    assert.equal(boundClosure.publishable, true);

    // 5) Consolidation MUST NOT inherit truth_verified=1 or copy old truth_record_id onto summarized/merged revisions
    const longContent =
      "Detailed engineering report on distributed consensus protocol timeouts and retry jitter. ".repeat(6) +
      "Must retain 500ms budget cap for leader failover.";
    const longMemRes = await apiJson(daemon.url, tok, "POST", "/api/memory", {
      scope: "space",
      spaceId: "spc_b2_1",
      layer: "L2",
      title: "Consensus Failover Report",
      content: longContent,
      evidenceQuote: "Must retain 500ms budget cap",
      bindTruthRecord: true,
    });
    assert.equal(longMemRes.status, 201);
    const longMem = longMemRes.json.entry as { id: string; truthVerified: boolean; truthRecordId: string };
    assert.equal(longMem.truthVerified, true);

    // Also add two near-duplicate verified L1 entries to verify merge drops truth_verified
    const dup1 = (
      await apiJson(daemon.url, tok, "POST", "/api/memory", {
        scope: "space",
        spaceId: "spc_b2_1",
        layer: "L1",
        title: "Storage Engine Policy",
        content: "SQLite WAL mode enabled with synchronous FULL and secure delete ON for durability.",
        evidenceQuote: "WAL mode enabled",
        bindTruthRecord: true,
      })
    ).json.entry as { id: string };
    const dup2 = (
      await apiJson(daemon.url, tok, "POST", "/api/memory", {
        scope: "space",
        spaceId: "spc_b2_1",
        layer: "L1",
        title: "Storage Engine Policy",
        content: "SQLite WAL mode enabled with synchronous FULL and secure delete ON for durability.",
        evidenceQuote: "WAL mode durability",
        bindTruthRecord: true,
      })
    ).json.entry as { id: string };
    assert.ok(dup1.id && dup2.id);

    const consRes = await apiJson(daemon.url, tok, "POST", "/api/memory/consolidate", {
      spaceId: "spc_b2_1",
      budget: { maxItemsPerRun: 20, maxCostUsd: 0.5, dailyCostCapUsd: 1, summaryMinLength: 200 },
    });
    assert.equal(consRes.status, 200);
    const summarizedIds = consRes.json.summarizedEntryIds as string[];
    const mergedIds = consRes.json.mergedSurvivorIds as string[];
    assert.equal(summarizedIds.length, 1);
    assert.equal(mergedIds.length, 1);

    for (const cid of [...summarizedIds, ...mergedIds]) {
      const openRes = await apiJson(daemon.url, tok, "GET", `/api/memory/${cid}?spaceId=spc_b2_1`);
      assert.equal(openRes.status, 200);
      const entry = openRes.json.entry as { truthVerified: boolean; truthRecordId?: string };
      assert.equal(entry.truthVerified, false, "Consolidated entry must NEVER inherit truth_verified=1");
      assert.equal(entry.truthRecordId, undefined, "Consolidated entry must NOT copy old truth_record_id");
      const clRes = await apiJson(daemon.url, tok, "GET", `/api/memory/${cid}/closure?spaceId=spc_b2_1`);
      const cl = clRes.json.closure as MemoryClosureResult;
      assert.equal(cl.verifiedTruth, false);
      assert.equal(cl.publishable, false);
    }
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("V04B2-2: Cross-compartment Ring-0 evaluateTernaryClosure after shred (0-byte cognition wipe + taint persistence) & DNF alternative support", async () => {
  const dataDir = makeTempDir("silan-v04b2-2-");
  const daemon = await createDaemon({ dataDir, port: 0 });
  const tok = daemon.authToken!;

  try {
    // Spaces for causal taint test
    assert.equal((await apiJson(daemon.url, tok, "POST", "/api/spaces", { id: "spc_src_a", name: "Source A" })).status, 201);
    assert.equal((await apiJson(daemon.url, tok, "POST", "/api/spaces", { id: "spc_dst_b", name: "Downstream B" })).status, 201);
    assert.equal((await apiJson(daemon.url, tok, "POST", "/api/spaces", { id: "spc_clean_c", name: "Clean C" })).status, 201);

    const CANARY = "SHRED_CAUSAL_CANARY_ZETA_991";
    const memA = (
      await apiJson(daemon.url, tok, "POST", "/api/memory", {
        id: "mem_canary_src_a",
        scope: "space",
        spaceId: "spc_src_a",
        layer: "L1",
        title: "Upstream Source A",
        content: `Sensitive upstream observation ${CANARY}`,
        evidenceQuote: CANARY,
        bindTruthRecord: true,
      })
    ).json.entry as { id: string; truthRecordId: string };

    const memB = (
      await apiJson(daemon.url, tok, "POST", "/api/memory", {
        scope: "space",
        spaceId: "spc_dst_b",
        layer: "L1",
        title: "Downstream Summary B",
        content: "Derived insight synthesized from upstream source.",
        evidenceQuote: "derived insight",
        links: [{ targetMemoryId: memA.id, relation: "derived_from", andGroup: 0 }],
      })
    ).json.entry as { id: string; truthRecordId: string };

    // Before shred: B is clean, justified, authorized, publishable
    const preClosure = (
      await apiJson(daemon.url, tok, "GET", `/api/memory/${memB.id}/closure?spaceId=spc_dst_b`)
    ).json.closure as MemoryClosureResult;
    assert.equal(preClosure.verifiedTruth, true);
    assert.equal(preClosure.justified, true);
    assert.equal(preClosure.clean, true);
    assert.equal(preClosure.authorized, true);
    assert.equal(preClosure.publishable, true);
    assert.equal(preClosure.forbiddenAncestorsDetected, 0);
    assert.equal(/validateChain.*hashes.*dep_edges/i.test(preClosure.note), false);

    // Shred Compartment A!
    const shredA = await apiJson(daemon.url, tok, "POST", "/api/compartments/cmp_spc_src_a/shred");
    assert.equal(shredA.status, 200);

    // Verify 0 provenance edges referencing cmp_spc_src_a remain in cognition.sqlite & 0 raw bytes of CANARY or mem_canary_src_a
    const edgeCount = (
      daemon.memoryStore
        .getDatabase()
        .prepare(`SELECT COUNT(*) AS cnt FROM entity_provenance_edges WHERE compartment_id = ? OR dst_compartment_id = ?`)
        .get("cmp_spc_src_a", "cmp_spc_src_a") as { cnt: number }
    ).cnt;
    assert.equal(edgeCount, 0, "Shred must wipe all entity_provenance_edges touching shredded compartment");

    const cogBytes = fs.readFileSync(path.join(dataDir, "cognition.sqlite"));
    assert.equal(cogBytes.includes(Buffer.from(CANARY)), false, "0 bytes of shredded plaintext in cognition.sqlite");
    assert.equal(cogBytes.includes(Buffer.from("mem_canary_src_a")), false, "0 bytes of shredded memory ID in cognition.sqlite");

    // Downstream B STILL evaluates clean=false, publishable=false via Ring-0 dep_edges + forbiddenIds!
    const postClosure = (
      await apiJson(daemon.url, tok, "GET", `/api/memory/${memB.id}/closure?spaceId=spc_dst_b`)
    ).json.closure as MemoryClosureResult;
    assert.equal(postClosure.verifiedTruth, true);
    assert.equal(postClosure.clean, false, "Ring-0 causal taint must survive cognition edge purge");
    assert.equal(postClosure.publishable, false);
    assert.ok(postClosure.forbiddenAncestorsDetected >= 1);

    // Anti-laundering: minting a new revision B_v2 via POST /api/lineage cannot erase causal taint from B_v1!
    const memCleanC = (
      await apiJson(daemon.url, tok, "POST", "/api/memory", {
        scope: "space",
        spaceId: "spc_clean_c",
        layer: "L1",
        title: "Clean Source C",
        content: "Independent clean fact.",
        evidenceQuote: "clean fact",
        bindTruthRecord: true,
      })
    ).json.entry as { id: string };
    const b2Res = await apiJson(daemon.url, tok, "POST", "/api/lineage", {
      sourceMemoryId: memB.id,
      links: [{ targetMemoryId: memCleanC.id, relation: "supports", andGroup: 0 }],
    });
    assert.equal(b2Res.status, 201);
    const memB2 = b2Res.json.entry as { id: string };
    const b2Closure = (
      await apiJson(daemon.url, tok, "GET", `/api/memory/${memB2.id}/closure?spaceId=spc_dst_b`)
    ).json.closure as MemoryClosureResult;
    assert.equal(b2Closure.clean, false, "New revision must not launder prior causal taint");
    assert.equal(b2Closure.publishable, false);

    // 2-step anti-laundering: unverified rev 3 + bind-truth rev 4 STILL inherits prior verified causal taint!
    const b3Res = await apiJson(daemon.url, tok, "POST", "/api/memory", {
      lineageId: (b2Res.json.entry as { lineageId: string }).lineageId,
      scope: "space",
      spaceId: "spc_dst_b",
      layer: "L1",
      title: "Unverified Intermediate Rev 3",
      content: "Attempt to break causal chain via unverified revision.",
      evidenceQuote: "rev 3",
    });
    assert.equal(b3Res.status, 201);
    const b3Id = (b3Res.json.entry as { id: string }).id;
    const b4Res = await apiJson(daemon.url, tok, "POST", `/api/memory/${b3Id}/bind-truth`);
    assert.equal(b4Res.status, 201);
    const b4Id = (b4Res.json.entry as { id: string }).id;
    const b4Closure = (
      await apiJson(daemon.url, tok, "GET", `/api/memory/${b4Id}/closure?spaceId=spc_dst_b`)
    ).json.closure as MemoryClosureResult;
    assert.equal(b4Closure.clean, false, "2-step unverified->bind-truth must NOT launder causal taint");
    assert.equal(b4Closure.publishable, false);

    // shareWithBrain=false closure taint for Brain caller
    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", "/api/bots", {
          id: "bot_priv_closure",
          name: "PrivClosure",
          handle: "privclosure",
          personaPrompt: "Private bot",
          disclosurePolicy: { shareWithBrain: true },
        })
      ).status,
      201,
    );
    const botMem = (
      await apiJson(daemon.url, tok, "POST", "/api/memory", {
        scope: "bot",
        botId: "bot_priv_closure",
        layer: "L1",
        title: "Bot Private Note",
        content: "Secret bot analysis.",
        evidenceQuote: "secret analysis",
        bindTruthRecord: true,
      })
    ).json.entry as { id: string };
    const derivedFromBot = (
      await apiJson(daemon.url, tok, "POST", "/api/memory", {
        scope: "space",
        spaceId: "spc_clean_c",
        layer: "L1",
        title: "Space Note Derived From Bot",
        content: "Derived from bot analysis.",
        evidenceQuote: "derived",
        links: [{ targetMemoryId: botMem.id, relation: "derived_from" }],
      })
    ).json.entry as { id: string };
    assert.equal(
      ((await apiJson(daemon.url, tok, "GET", `/api/memory/${derivedFromBot.id}/closure?spaceId=spc_clean_c&callerMode=silan_brain`)).json.closure as MemoryClosureResult).publishable,
      true,
    );
    // Flip bot to shareWithBrain: false -> Brain closure MUST fail closed!
    assert.equal(
      (await apiJson(daemon.url, tok, "PATCH", "/api/bots/bot_priv_closure", { disclosurePolicy: { shareWithBrain: false } })).status,
      200,
    );
    const afterPrivateFlip = (
      await apiJson(daemon.url, tok, "GET", `/api/memory/${derivedFromBot.id}/closure?spaceId=spc_clean_c&callerMode=silan_brain`)
    ).json.closure as MemoryClosureResult;
    assert.equal(afterPrivateFlip.clean, false);
    assert.equal(afterPrivateFlip.publishable, false);

    // --- DNF Alternative Support Test ---
    assert.equal((await apiJson(daemon.url, tok, "POST", "/api/spaces", { id: "spc_dnf_a", name: "DNF A" })).status, 201);
    assert.equal((await apiJson(daemon.url, tok, "POST", "/api/spaces", { id: "spc_dnf_b", name: "DNF B" })).status, 201);
    assert.equal((await apiJson(daemon.url, tok, "POST", "/api/spaces", { id: "spc_dnf_dst", name: "DNF Dst" })).status, 201);

    const dnfA = (
      await apiJson(daemon.url, tok, "POST", "/api/memory", {
        scope: "space",
        spaceId: "spc_dnf_a",
        layer: "L1",
        title: "Support Witness A",
        content: "Independent witness A confirms SLA.",
        evidenceQuote: "witness A",
        bindTruthRecord: true,
      })
    ).json.entry as { id: string };

    const dnfB = (
      await apiJson(daemon.url, tok, "POST", "/api/memory", {
        scope: "space",
        spaceId: "spc_dnf_b",
        layer: "L1",
        title: "Support Witness B",
        content: "Independent witness B confirms SLA.",
        evidenceQuote: "witness B",
        bindTruthRecord: true,
      })
    ).json.entry as { id: string };

    // Downstream record supported by (andGroup=0: A) OR (andGroup=1: B), NO causal edge!
    const dnfDst = (
      await apiJson(daemon.url, tok, "POST", "/api/memory", {
        scope: "space",
        spaceId: "spc_dnf_dst",
        layer: "L1",
        title: "SLA Validated",
        content: "SLA holds via either witness A or witness B.",
        evidenceQuote: "SLA validated",
        links: [
          { targetMemoryId: dnfA.id, relation: "supports", andGroup: 0 },
          { targetMemoryId: dnfB.id, relation: "supports", andGroup: 1 },
        ],
      })
    ).json.entry as { id: string };

    const dnfBefore = (await apiJson(daemon.url, tok, "GET", `/api/memory/${dnfDst.id}/closure?spaceId=spc_dnf_dst`)).json.closure as MemoryClosureResult;
    assert.equal(dnfBefore.justified, true);
    assert.equal(dnfBefore.clean, true);
    assert.equal(dnfBefore.publishable, true);

    // Shred A alone -> andGroup=1 (B) still justifies DNF record!
    assert.equal((await apiJson(daemon.url, tok, "POST", "/api/compartments/cmp_spc_dnf_a/shred")).status, 200);
    const dnfAfterA = (await apiJson(daemon.url, tok, "GET", `/api/memory/${dnfDst.id}/closure?spaceId=spc_dnf_dst`)).json.closure as MemoryClosureResult;
    assert.equal(dnfAfterA.justified, true, "Alternative DNF support group (B) must keep justified=true after A shredded");
    assert.equal(dnfAfterA.clean, true, "No causal link to A -> clean must remain true");
    assert.equal(dnfAfterA.publishable, true);

    // Now shred B as well -> neither support group remains -> justified=false, publishable=false!
    assert.equal((await apiJson(daemon.url, tok, "POST", "/api/compartments/cmp_spc_dnf_b/shred")).status, 200);
    const dnfAfterBoth = (await apiJson(daemon.url, tok, "GET", `/api/memory/${dnfDst.id}/closure?spaceId=spc_dnf_dst`)).json.closure as MemoryClosureResult;
    assert.equal(dnfAfterBoth.justified, false, "Shredding both DNF support groups must drop justified=false");
    assert.equal(dnfAfterBoth.publishable, false);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("V04B2-3: True bitemporal queries (validAtMs + asOfRecordedMs half-open boundaries, same-ms dedup) & security dominance", async () => {
  const dataDir = makeTempDir("silan-v04b2-3-");
  const clock = new ManualClock(1_000_000);
  const daemon = await createDaemon({ dataDir, port: 0, clock });
  const tok = daemon.authToken!;

  try {
    assert.equal((await apiJson(daemon.url, tok, "POST", "/api/spaces", { id: "spc_bitemp", name: "Bitemporal Space" })).status, 201);

    // At T = 1_000_000: rev 1 with valid window [1_000_000, 1_002_000)
    const r1Res = await apiJson(daemon.url, tok, "POST", "/api/memory", {
      id: "mem_bt_v1",
      lineageId: "lin_bt_main",
      scope: "space",
      spaceId: "spc_bitemp",
      layer: "L1",
      title: "Engine Selection Q1",
      content: "AlphaLegacyRuntime chosen for Q1 milestone.",
      evidenceQuote: "AlphaLegacyRuntime Q1",
      validFromMs: 1_000_000,
      validToMs: 1_002_000,
    });
    assert.equal(r1Res.status, 201);

    // At T = 1_002_000: rev 2 supersedes rev 1, valid window [1_002_000, 1_005_000)
    clock.setWall(1_002_000);
    const r2Res = await apiJson(daemon.url, tok, "POST", "/api/memory", {
      id: "mem_bt_v2",
      lineageId: "lin_bt_main",
      scope: "space",
      spaceId: "spc_bitemp",
      layer: "L1",
      title: "Engine Selection Q2",
      content: "BetaModernRuntime chosen for Q2 milestone.",
      evidenceQuote: "BetaModernRuntime Q2",
      validFromMs: 1_002_000,
      validToMs: 1_005_000,
    });
    assert.equal(r2Res.status, 201);

    clock.setWall(1_003_000);

    const searchBt = async (body: Record<string, unknown>) => {
      const r = await apiJson(daemon.url, tok, "POST", "/api/memory/search", { spaceId: "spc_bitemp", ...body });
      assert.equal(r.status, 200);
      return r.json.hits as Array<{ entry: { id: string; revision: number }; matchKind: string }>;
    };

    // Head-only FTS5 search does NOT find superseded rev 1
    assert.equal((await searchBt({ query: "AlphaLegacyRuntime" })).length, 0);
    assert.equal((await searchBt({ query: "BetaModernRuntime" }))[0]?.entry.id, "mem_bt_v2");

    // Historical SQL search finds superseded rev 1 missing from memory_fts!
    const histHits = await searchBt({ query: "AlphaLegacyRuntime", validAtMs: 1_001_000, asOfRecordedMs: 1_001_000 });
    assert.equal(histHits.length, 1);
    assert.equal(histHits[0].entry.id, "mem_bt_v1");
    assert.equal(histHits[0].matchKind, "substring_fallback");

    // Exact half-open boundary checks on valid_from=1_000_000, valid_until=1_002_000 at T=1_001_000:
    assert.equal((await searchBt({ query: "AlphaLegacyRuntime", validAtMs: 999_999, asOfRecordedMs: 1_001_000 })).length, 0);
    assert.equal((await searchBt({ query: "AlphaLegacyRuntime", validAtMs: 1_000_000, asOfRecordedMs: 1_001_000 })).length, 1);
    assert.equal((await searchBt({ query: "AlphaLegacyRuntime", validAtMs: 1_001_999, asOfRecordedMs: 1_001_000 })).length, 1);
    assert.equal((await searchBt({ query: "AlphaLegacyRuntime", validAtMs: 1_002_000, asOfRecordedMs: 1_001_000 })).length, 0);

    // Exact half-open boundary checks on recorded_at=1_000_000, superseded_at=1_002_000:
    assert.equal((await searchBt({ query: "AlphaLegacyRuntime", validAtMs: 1_001_000, asOfRecordedMs: 999_999 })).length, 0);
    assert.equal((await searchBt({ query: "AlphaLegacyRuntime", validAtMs: 1_001_000, asOfRecordedMs: 1_000_000 })).length, 1);
    assert.equal((await searchBt({ query: "AlphaLegacyRuntime", validAtMs: 1_001_000, asOfRecordedMs: 1_001_999 })).length, 1);
    assert.equal((await searchBt({ query: "AlphaLegacyRuntime", validAtMs: 1_001_000, asOfRecordedMs: 1_002_000 })).length, 0);
    assert.equal((await searchBt({ query: "BetaModernRuntime", validAtMs: 1_002_000, asOfRecordedMs: 1_002_000 }))[0]?.entry.id, "mem_bt_v2");

    // Bitemporal window assembly (`POST /api/memory/window`) returns rev 1 at T=1_001_000 and rev 2 at T=1_002_500
    const winPast = await apiJson(daemon.url, tok, "POST", "/api/memory/window", {
      spaceId: "spc_bitemp",
      validAtMs: 1_001_000,
      asOfRecordedMs: 1_001_000,
    });
    assert.equal(winPast.status, 200);
    const pastItems = (winPast.json.l1 as { items: Array<{ id: string }> }).items;
    assert.deepStrictEqual(pastItems.map((i) => i.id), ["mem_bt_v1"]);

    const winNow = await apiJson(daemon.url, tok, "POST", "/api/memory/window", {
      spaceId: "spc_bitemp",
      validAtMs: 1_002_500,
      asOfRecordedMs: 1_002_500,
    });
    assert.equal(winNow.status, 200);
    const nowItems = (winNow.json.l1 as { items: Array<{ id: string }> }).items;
    assert.deepStrictEqual(nowItems.map((i) => i.id), ["mem_bt_v2"]);

    // Same-millisecond revision deduplication: two revisions recorded at identical ms -> only highest revision returned
    clock.setWall(1_004_000);
    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", "/api/memory", {
          id: "mem_samems_1",
          lineageId: "lin_samems",
          scope: "space",
          spaceId: "spc_bitemp",
          layer: "L1",
          title: "SameMs Token",
          content: "SameMsSharedPhrase rev one",
          evidenceQuote: "rev one",
          validFromMs: 1_004_000,
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", "/api/memory", {
          id: "mem_samems_2",
          lineageId: "lin_samems",
          scope: "space",
          spaceId: "spc_bitemp",
          layer: "L1",
          title: "SameMs Token",
          content: "SameMsSharedPhrase rev two",
          evidenceQuote: "rev two",
          validFromMs: 1_004_000,
        })
      ).status,
      201,
    );
    const sameMsHits = await searchBt({ query: "SameMsSharedPhrase", validAtMs: 1_004_000, asOfRecordedMs: 1_004_000 });
    assert.equal(sameMsHits.length, 1);
    assert.equal(sameMsHits[0].entry.id, "mem_samems_2");

    // --- Security Dominance over Historical Bitemporal Queries ---
    // 1) Bulk lineage archive: archiving head rev 2 MUST hide rev 1 from historical queries too!
    assert.equal((await apiJson(daemon.url, tok, "POST", "/api/memory/mem_bt_v2/archive", {})).status, 200);
    assert.equal(
      (await searchBt({ query: "AlphaLegacyRuntime", validAtMs: 1_001_000, asOfRecordedMs: 1_001_000 })).length,
      0,
      "Archived lineage must NEVER resurrect rev 1 under historical asOfRecordedMs query",
    );
    // Explicit includeArchived: true still finds it
    assert.equal(
      (await searchBt({ query: "AlphaLegacyRuntime", validAtMs: 1_001_000, asOfRecordedMs: 1_001_000, includeArchived: true })).length,
      1,
    );
    // Wake restores lineage cleanly while preserving is_head (rev 1 stays non-head, rev 2 stays head)
    assert.equal((await apiJson(daemon.url, tok, "POST", "/api/memory/mem_bt_v2/wake", {})).status, 200);
    const histAfterWake = daemon.memoryStore.getLineageHistory("lin_bt_main");
    assert.equal(histAfterWake[0].isHead, false);
    assert.equal(histAfterWake[0].lifecycleState, "active");
    assert.equal(histAfterWake[1].isHead, true);
    assert.equal(histAfterWake[1].lifecycleState, "active");
    assert.equal((await searchBt({ query: "AlphaLegacyRuntime", validAtMs: 1_001_000, asOfRecordedMs: 1_001_000 })).length, 1);

    // Space-level bulk archive also hides historical revisions of multi-revision lineages
    assert.equal((await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_bitemp/archive", {})).status, 200);
    assert.equal((await searchBt({ query: "AlphaLegacyRuntime", validAtMs: 1_001_000, asOfRecordedMs: 1_001_000 })).length, 0);
    assert.equal((await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_bitemp/wake", {})).status, 200);

    // 2) Active suppression dominates historical bitemporal queries!
    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", "/api/memory/suppress", {
          scope: "space",
          spaceId: "spc_bitemp",
          topicPattern: "AlphaLegacyRuntime",
          reason: "Suppressed legacy topic",
          blockAllProvenance: true,
        })
      ).status,
      201,
    );
    assert.equal(
      (await searchBt({ query: "AlphaLegacyRuntime", validAtMs: 1_001_000, asOfRecordedMs: 1_001_000 })).length,
      0,
      "Current suppression MUST dominate historical bitemporal queries",
    );

    // 3) shareWithBrain: false Bot dominates historical bitemporal queries for Brain!
    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", "/api/bots", {
          id: "bot_bt_secret",
          name: "SecretBT",
          handle: "secretbt",
          personaPrompt: "Private bot",
          disclosurePolicy: { shareWithBrain: false },
        })
      ).status,
      201,
    );
    clock.setWall(1_006_000);
    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", "/api/memory", {
          id: "mem_bot_bt_v1",
          lineageId: "lin_bot_bt",
          scope: "bot",
          botId: "bot_bt_secret",
          layer: "L1",
          title: "Bot Private Historical",
          content: "PrivateBotSecretPhrase rev1",
          evidenceQuote: "private rev1",
          validFromMs: 1_006_000,
        })
      ).status,
      201,
    );
    clock.setWall(1_007_000);
    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", "/api/memory", {
          id: "mem_bot_bt_v2",
          lineageId: "lin_bot_bt",
          scope: "bot",
          botId: "bot_bt_secret",
          layer: "L1",
          title: "Bot Private Historical Updated",
          content: "Updated bot content",
          evidenceQuote: "private rev2",
          validFromMs: 1_007_000,
        })
      ).status,
      201,
    );
    const brainHistRes = await apiJson(daemon.url, tok, "POST", "/api/memory/search", {
      query: "PrivateBotSecretPhrase",
      callerMode: "silan_brain",
      allowCrossSpace: true,
      validAtMs: 1_006_500,
      asOfRecordedMs: 1_006_500,
    });
    assert.equal(brainHistRes.status, 200);
    assert.equal((brainHistRes.json.hits as unknown[]).length, 0, "shareWithBrain=false MUST dominate historical queries");

    // 4) Physical shred dominates historical bitemporal queries (410 for explicit shredded spaceId, 0 hits cross-space)!
    assert.equal((await apiJson(daemon.url, tok, "POST", "/api/compartments/cmp_spc_bitemp/shred")).status, 200);
    const postShredDirect = await apiJson(daemon.url, tok, "POST", "/api/memory/search", {
      spaceId: "spc_bitemp",
      query: "BetaModernRuntime",
      validAtMs: 1_002_500,
      asOfRecordedMs: 1_002_500,
    });
    assert.equal(postShredDirect.status, 410, "Direct memory search on shredded spaceId must fail closed with 410");
    const postShredCross = await apiJson(daemon.url, tok, "POST", "/api/memory/search", {
      callerMode: "silan_brain",
      allowCrossSpace: true,
      query: "BetaModernRuntime",
      validAtMs: 1_002_500,
      asOfRecordedMs: 1_002_500,
    });
    assert.equal(postShredCross.status, 200);
    assert.equal((postShredCross.json.hits as unknown[]).length, 0);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("V04B2-4: Frozen 20-query multi-hop ablation gate (>= +10pp Recall@10) + zero-oracle lineage & zero-leakage expansion", async () => {
  const dataDir = makeTempDir("silan-v04b2-4-");
  const HUMAN_TOK = "human-unrestricted-token-b2-4";
  const SCOPED_A_TOK = "scoped-space-a-token-b2-4";
  const AGENT_A_TOK = "agent-space-a-token-b2-4";
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    authenticator: ({ authorization }) => {
      const token = authorization?.replace(/^Bearer\s+/i, "").trim();
      if (token === HUMAN_TOK) return { ok: true, principal: "lev", isHuman: true };
      if (token === SCOPED_A_TOK) return { ok: true, principal: "scoped_a", isHuman: true, spaceId: "spc_ablation" };
      if (token === AGENT_A_TOK) return { ok: true, principal: "agent_a", isHuman: false, spaceId: "spc_ablation" };
      return { ok: false };
    },
  });

  try {
    assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id: "spc_ablation", name: "Ablation Space" })).status, 201);
    assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id: "spc_foreign", name: "Foreign Space" })).status, 201);
    assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id: "spc_shred_src", name: "Shred Source" })).status, 201);

    // Frozen 20 realistic multi-hop decision/rationale pairs (ZERO lexical overlap between query & 1-hop target!)
    const FROZEN_PAIRS: ReadonlyArray<{
      query: string;
      seedTitle: string;
      seedContent: string;
      targetTitle: string;
      targetContent: string;
      relation: "derived_from" | "supports" | "supersedes";
    }> = [
      { query: "kestrel-rpc", seedTitle: "Decision: kestrel-rpc transport", seedContent: "Selected kestrel-rpc framing for edge nodes.", targetTitle: "Latency ceiling rationale", targetContent: "Sub-millisecond tail jitter constraint under burst load.", relation: "derived_from" },
      { query: "meridian-cache", seedTitle: "Decision: meridian-cache eviction", seedContent: "Configured meridian-cache with bounded ring slots.", targetTitle: "OOM incident postmortem", targetContent: "Unbounded heap growth caused container restart storm.", relation: "derived_from" },
      { query: "solstice-ledger", seedTitle: "Decision: solstice-ledger append", seedContent: "Adopted solstice-ledger batch flushing policy.", targetTitle: "NVMe write amplification study", targetContent: "Small random fsync bursts degraded flash endurance.", relation: "supports" },
      { query: "cobalt-parser", seedTitle: "Decision: cobalt-parser sandbox", seedContent: "Isolated cobalt-parser in strict worker pool.", targetTitle: "Malformed grammar audit", targetContent: "Backtracking regex input triggered CPU starvation.", relation: "derived_from" },
      { query: "halcyon-sync", seedTitle: "Decision: halcyon-sync cursor", seedContent: "Switched halcyon-sync to monotonic integer tokens.", targetTitle: "Clock skew outage notes", targetContent: "NTP step backward dropped thirty seconds of events.", relation: "derived_from" },
      { query: "veridian-vault", seedTitle: "Decision: veridian-vault rotation", seedContent: "Enforced 90-day veridian-vault key rotation cadence.", targetTitle: "Compliance review checklist", targetContent: "External auditor mandated quarterly cryptographic refresh.", relation: "supports" },
      { query: "zephyr-queue", seedTitle: "Decision: zephyr-queue backpressure", seedContent: "Enabled zephyr-queue bounded admission control.", targetTitle: "Downstream database saturation", targetContent: "Unchecked worker fanout exhausted connection pool.", relation: "derived_from" },
      { query: "obsidian-index", seedTitle: "Decision: obsidian-index trigram", seedContent: "Rebuilt obsidian-index using three-character grams.", targetTitle: "CJK substring usability bug", targetContent: "Unspaced Chinese compounds failed word boundary lookup.", relation: "supersedes" },
      { query: "polaris-router", seedTitle: "Decision: polaris-router canary", seedContent: "Rolled out polaris-router weighted traffic splits.", targetTitle: "Regional failover drill", targetContent: "Instantaneous cutover overwhelmed cold standby instances.", relation: "derived_from" },
      { query: "amber-snapshot", seedTitle: "Decision: amber-snapshot pruning", seedContent: "Scheduled amber-snapshot nightly compaction job.", targetTitle: "Volume quota warning", targetContent: "Orphaned checkpoint pages consumed ninety percent disk.", relation: "supports" },
      { query: "quartz-codec", seedTitle: "Decision: quartz-codec framing", seedContent: "Mandated quartz-codec length-prefixed envelopes.", targetTitle: "Streaming delimiter bug", targetContent: "Embedded newline bytes truncated multi-line payloads.", relation: "derived_from" },
      { query: "cygnus-scheduler", seedTitle: "Decision: cygnus-scheduler lease", seedContent: "Added fencing tokens to cygnus-scheduler wakeups.", targetTitle: "Split-brain duplicate charge", targetContent: "Stale paused worker executed billing call twice.", relation: "derived_from" },
      { query: "talon-proxy", seedTitle: "Decision: talon-proxy egress", seedContent: "Locked talon-proxy outbound allowlist by CIDR.", targetTitle: "SSRF pentest finding", targetContent: "Metadata endpoint 169.254.169.254 reachable via redirect.", relation: "supports" },
      { query: "basalt-schema", seedTitle: "Decision: basalt-schema migration", seedContent: "Wrapped basalt-schema upgrades in named savepoints.", targetTitle: "Partial DDL crash recovery", targetContent: "Interrupted table rebuild left orphan virtual index.", relation: "derived_from" },
      { query: "aurora-telemetry", seedTitle: "Decision: aurora-telemetry coalescer", seedContent: "Applied aurora-telemetry fixed ring buffer cap.", targetTitle: "Observability cost spike", targetContent: "Verbose debug floods doubled monthly ingestion spend.", relation: "derived_from" },
      { query: "glacier-export", seedTitle: "Decision: glacier-export archive", seedContent: "Formatted glacier-export as portable Markdown bundles.", targetTitle: "Vendor lock-in exit drill", targetContent: "Proprietary binary dumps obstructed manual inspection.", relation: "supports" },
      { query: "vesper-auth", seedTitle: "Decision: vesper-auth tokens", seedContent: "Required vesper-auth sender-constrained DPoP proofs.", targetTitle: "Bearer replay threat model", targetContent: "Stolen mobile header granted unrestricted admin access.", relation: "derived_from" },
      { query: "juniper-diff", seedTitle: "Decision: juniper-diff threshold", seedContent: "Capped juniper-diff LCS matrix at 512KB files.", targetTitle: "Quadratic freeze on lockfiles", targetContent: "Generated bundle comparison blocked event loop ten seconds.", relation: "supersedes" },
      { query: "orion-shred", seedTitle: "Decision: orion-shred vacuum", seedContent: "Chained orion-shred with strict WAL truncate verify.", targetTitle: "Forensic page scan defect", targetContent: "Uncheckpointed journal retained deleted customer notes.", relation: "derived_from" },
      { query: "saffron-budget", seedTitle: "Decision: saffron-budget stopper", seedContent: "Hard-capped saffron-budget daily consolidation spend.", targetTitle: "Runaway overnight loop", targetContent: "Repeated summarization retries burned token allowance.", relation: "derived_from" },
    ];

    const targetIds: string[] = [];
    const seedIds: string[] = [];
    for (let i = 0; i < FROZEN_PAIRS.length; i++) {
      const pair = FROZEN_PAIRS[i];
      const tgtRes = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
        scope: "space",
        spaceId: "spc_ablation",
        layer: "L1",
        title: pair.targetTitle,
        content: pair.targetContent,
        evidenceQuote: `rationale_${i}`,
        bindTruthRecord: true,
      });
      assert.equal(tgtRes.status, 201);
      const tgt = tgtRes.json.entry as { id: string };
      targetIds.push(tgt.id);

      const seedRes = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
        scope: "space",
        spaceId: "spc_ablation",
        layer: "L1",
        title: pair.seedTitle,
        content: pair.seedContent,
        evidenceQuote: `decision_${i}`,
        links: [{ targetMemoryId: tgt.id, relation: pair.relation }],
      });
      assert.equal(seedRes.status, 201);
      seedIds.push((seedRes.json.entry as { id: string }).id);
    }

    // Add 10 unrelated distractors
    for (let d = 0; d < 10; d++) {
      assert.equal(
        (
          await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
            scope: "space",
            spaceId: "spc_ablation",
            layer: "L1",
            title: `Distractor Note ${d}`,
            content: `Unrelated administrative meeting minutes number ${d}.`,
            evidenceQuote: `distractor_${d}`,
          })
        ).status,
        201,
      );
    }

    let baselineHits = 0;
    let expandedHits = 0;
    for (let i = 0; i < FROZEN_PAIRS.length; i++) {
      const q = FROZEN_PAIRS[i].query;
      const expectedTargetId = targetIds[i];

      const baseRes = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory/search", {
        query: q,
        spaceId: "spc_ablation",
        limit: 10,
        expandLineage: false,
      });
      assert.equal(baseRes.status, 200);
      const baseList = baseRes.json.hits as Array<{ entry: { id: string }; score: number; matchKind: string }>;
      if (baseList.some((h) => h.entry.id === expectedTargetId)) baselineHits += 1;

      const expRes = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory/search", {
        query: q,
        spaceId: "spc_ablation",
        limit: 10,
        expandLineage: true,
      });
      assert.equal(expRes.status, 200);
      const expList = expRes.json.hits as Array<{ entry: { id: string }; score: number; matchKind: string }>;
      const targetHit = expList.find((h) => h.entry.id === expectedTargetId);
      if (targetHit) {
        expandedHits += 1;
        assert.equal(targetHit.matchKind, "lineage_expansion");
        const directScores = expList.filter((h) => h.matchKind !== "lineage_expansion").map((h) => h.score);
        assert.ok(directScores.length > 0);
        assert.ok(targetHit.score < Math.min(...directScores), "Expanded hit must score strictly below direct lexical hits");
      }
    }

    const baselineRecall = baselineHits / FROZEN_PAIRS.length;
    const expandedRecall = expandedHits / FROZEN_PAIRS.length;
    const delta = expandedRecall - baselineRecall;
    console.log(
      `[V04B2-4] 20-query multi-hop ablation Recall@10: baseline=${baselineHits}/${FROZEN_PAIRS.length} (${(baselineRecall * 100).toFixed(1)}%), expanded=${expandedHits}/${FROZEN_PAIRS.length} (${(expandedRecall * 100).toFixed(1)}%), delta=+${(delta * 100).toFixed(1)}pp`,
    );
    assert.ok(
      delta >= 0.1,
      `Ablation gate failed: baselineRecall=${baselineRecall.toFixed(3)}, expandedRecall=${expandedRecall.toFixed(3)}, delta=${delta.toFixed(3)} (< +0.10)`,
    );
    assert.equal(baselineRecall, 0, "Expected 0 baseline lexical recall on 0-overlap 1-hop pairs");
    assert.equal(expandedRecall, 1, "Expected 1.00 expanded Recall@10 across all 20 frozen pairs");

    // --- Zero-Oracle Lineage & Zero-Leakage Expansion Checks ---
    const foreignSecret = (
      await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
        scope: "space",
        spaceId: "spc_foreign",
        layer: "L1",
        title: "Foreign Secret Rationale",
        content: "Confidential strategy in spc_foreign.",
        evidenceQuote: "foreign secret",
        bindTruthRecord: true,
      })
    ).json.entry as { id: string };

    const suppressedNeighbor = (
      await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
        scope: "space",
        spaceId: "spc_ablation",
        layer: "L1",
        title: "Suppressed Neighbor",
        content: "SUPPRESSED_NEIGHBOR_TOKEN rationale",
        evidenceQuote: "suppressed neighbor",
        bindTruthRecord: true,
      })
    ).json.entry as { id: string };

    const archivedNeighbor = (
      await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
        scope: "space",
        spaceId: "spc_ablation",
        layer: "L1",
        title: "Archived Neighbor",
        content: "Archived rationale hidden from default search.",
        evidenceQuote: "archived neighbor",
        bindTruthRecord: true,
      })
    ).json.entry as { id: string };

    const shredAncestor = (
      await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
        scope: "space",
        spaceId: "spc_shred_src",
        layer: "L1",
        title: "Doomed Ancestor",
        content: "Will be shredded.",
        evidenceQuote: "doomed",
        bindTruthRecord: true,
      })
    ).json.entry as { id: string };

    const taintedNeighbor = (
      await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
        scope: "space",
        spaceId: "spc_ablation",
        layer: "L1",
        title: "Tainted Neighbor",
        content: "Derived from doomed ancestor.",
        evidenceQuote: "tainted",
        links: [{ targetMemoryId: shredAncestor.id, relation: "derived_from" }],
      })
    ).json.entry as { id: string };

    const anchorSeed = (
      await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
        scope: "space",
        spaceId: "spc_ablation",
        layer: "L1",
        title: "Guardrail Anchor",
        content: "GUARDRAIL_ANCHOR_TOKEN checks leakage.",
        evidenceQuote: "anchor",
        links: [
          { targetMemoryId: foreignSecret.id, relation: "derived_from" },
          { targetMemoryId: suppressedNeighbor.id, relation: "supports" },
          { targetMemoryId: archivedNeighbor.id, relation: "supports" },
          { targetMemoryId: taintedNeighbor.id, relation: "supports" },
        ],
      })
    ).json.entry as { id: string };

    // Apply suppression, archive, and shred ancestor
    assert.equal(
      (
        await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory/suppress", {
          scope: "space",
          spaceId: "spc_ablation",
          topicPattern: "SUPPRESSED_NEIGHBOR_TOKEN",
          reason: "block leak",
          blockAllProvenance: true,
        })
      ).status,
      201,
    );
    assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/memory/${archivedNeighbor.id}/archive`, {})).status, 200);
    assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/compartments/cmp_spc_shred_src/shred")).status, 200);

    // Space-scoped caller calling GET /api/lineage/memory/:id MUST NOT see foreign, suppressed, or archived endpoints OR counts!
    const scopedLin = await apiJson(daemon.url, SCOPED_A_TOK, "GET", `/api/lineage/memory/${anchorSeed.id}?spaceId=spc_ablation`);
    assert.equal(scopedLin.status, 200);
    const outEdges = scopedLin.json.outgoing as MemoryProvenanceEdge[];
    assert.equal(outEdges.some((e) => e.dstId === foreignSecret.id), false, "Foreign edge must be hidden");
    assert.equal(outEdges.some((e) => e.dstId === suppressedNeighbor.id), false, "Suppressed edge must be hidden");
    assert.equal(outEdges.some((e) => e.dstId === archivedNeighbor.id), false, "Archived edge must be hidden");
    assert.equal(scopedLin.json.outgoingCount, outEdges.length, "Count must reflect only authorized edges (zero existence oracle)");

    // Non-human agent bound to spc_ablation cannot supersede human-stated memory via POST /api/lineage (403)
    const agentLineage = await apiJson(daemon.url, AGENT_A_TOK, "POST", "/api/lineage", {
      sourceMemoryId: seedIds[0],
      links: [{ targetMemoryId: targetIds[1], relation: "supports" }],
    });
    assert.equal(agentLineage.status, 403);

    // Space-scoped caller calling GET /api/lineage/memory/<foreignSecret> gets 404 (zero existence oracle)
    assert.equal((await apiJson(daemon.url, SCOPED_A_TOK, "GET", `/api/lineage/memory/${foreignSecret.id}`)).status, 404);

    // Space-scoped search with expandLineage: true leaks ZERO foreign/suppressed/archived/tainted neighbors!
    const safeExp = await apiJson(daemon.url, SCOPED_A_TOK, "POST", "/api/memory/search", {
      query: "GUARDRAIL_ANCHOR_TOKEN",
      spaceId: "spc_ablation",
      expandLineage: true,
    });
    assert.equal(safeExp.status, 200);
    const safeIds = (safeExp.json.hits as Array<{ entry: { id: string } }>).map((h) => h.entry.id);
    assert.deepStrictEqual(safeIds, [anchorSeed.id], "Zero unauthorized, suppressed, archived, or tainted neighbors may leak");

    // Bot Ring-0 disclosure budget enforcement on cross-compartment expandLineage (64 bits per cross-cmp hit)
    assert.equal(
      (
        await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/bots", {
          id: "bot_tight_budget",
          name: "TightBot",
          handle: "tightbot",
          personaPrompt: "Tight disclosure budget bot.",
          disclosurePolicy: { maxDisclosureBits: 64, allowCrossSpaceRecall: true },
        })
      ).status,
      201,
    );
    assert.equal(
      (await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces/spc_ablation/bots", { botId: "bot_tight_budget" })).status,
      201,
    );
    const foreign2 = (
      await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
        scope: "space",
        spaceId: "spc_foreign",
        layer: "L1",
        title: "Foreign Target Two",
        content: "Second cross-compartment target.",
        evidenceQuote: "foreign2",
        bindTruthRecord: true,
      })
    ).json.entry as { id: string };
    assert.equal(
      (
        await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
          scope: "space",
          spaceId: "spc_ablation",
          layer: "L1",
          title: "Bot Budget Seed",
          content: "BOT_BUDGET_EXPANSION_SEED triggers 2 cross-compartment hops.",
          evidenceQuote: "budget seed",
          links: [
            { targetMemoryId: foreignSecret.id, relation: "supports" },
            { targetMemoryId: foreign2.id, relation: "supports" },
          ],
        })
      ).status,
      201,
    );
    const botBudgetRes = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory/search", {
      query: "BOT_BUDGET_EXPANSION_SEED",
      spaceId: "spc_ablation",
      botId: "bot_tight_budget",
      callerMode: "bot",
      allowCrossSpace: true,
      expandLineage: true,
    });
    assert.equal(botBudgetRes.status, 403, "2 cross-compartment expanded hits (128 bits) must fail closed under 64-bit bot budget");

    // Verify real-name memory_access_log audited expanded hits
    const logs = daemon.memoryStore.queryAccessLog({ actorId: "human:lev", limit: 500 });
    assert.ok(logs.some((l) => l.operation === "search_memory" && l.allowed && l.targetMemoryId === targetIds[0]));
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("V04B2-5: End-to-end Wave B2 CLI (add --bind-truth, link, lineage, closure, search --valid-at --as-of --expand-lineage) & post-shred 0-byte sweep", async () => {
  const dataDir = makeTempDir("silan-v04b2-5-");
  const clock = new ManualClock(2_000_000);
  const daemon = await createDaemon({ dataDir, port: 0, clock });
  const cliDeps = { daemon, env: { SILAN_AUTH_TOKEN: daemon.authToken! } };

  try {
    assert.equal((await runCli(["space", "create", "CLI Source", "--id", "spc_cli_a", "--json"], cliDeps)).exitCode, 0);
    assert.equal((await runCli(["space", "create", "CLI Target", "--id", "spc_cli_b", "--json"], cliDeps)).exitCode, 0);

    const CLI_CANARY = "CLI_SHRED_CANARY_OMEGA_555";
    const addA = await runCli(
      [
        "memory",
        "add",
        "--space",
        "spc_cli_a",
        "--id",
        "mem_cli_src_a",
        "--title",
        "Upstream CLI Evidence",
        "--content",
        `Primary evidence ${CLI_CANARY} explaining architecture choice.`,
        "--quote",
        CLI_CANARY,
        "--bind-truth",
        "--json",
      ],
      cliDeps,
    );
    assert.equal(addA.exitCode, 0, addA.stderr);
    const entryA = (addA.data as { entry: { id: string; truthVerified: boolean; truthRecordId: string } }).entry;
    assert.equal(entryA.truthVerified, true);
    assert.ok(entryA.truthRecordId);

    // At T=2_000_000: add B rev 1 with unique historical term
    const addB1 = await runCli(
      [
        "memory",
        "add",
        "--space",
        "spc_cli_b",
        "--id",
        "mem_cli_dst_b1",
        "--lineage",
        "lin_cli_b",
        "--title",
        "CLI Decision Draft",
        "--content",
        "HistoricDraftTokenV1 initial draft before provenance link.",
        "--quote",
        "draft quote",
        "--bind-truth",
        "--json",
      ],
      cliDeps,
    );
    assert.equal(addB1.exitCode, 0, addB1.stderr);

    // Advance clock to T=2_005_000 and link B1 -> A via CLI
    clock.setWall(2_005_000);
    const linkOut = await runCli(
      [
        "memory",
        "link",
        "mem_cli_dst_b1",
        "--dst",
        "mem_cli_src_a",
        "--relation",
        "derived_from",
        "--space",
        "spc_cli_b",
        "--json",
      ],
      cliDeps,
    );
    assert.equal(linkOut.exitCode, 0, linkOut.stderr);
    const linkedEntry = (linkOut.data as { entry: { id: string; revision: number } }).entry;
    assert.equal(linkedEntry.revision, 2);

    // silan memory lineage
    const linOut = await runCli(["memory", "lineage", linkedEntry.id, "--cross-space", "--json"], cliDeps);
    assert.equal(linOut.exitCode, 0, linOut.stderr);
    const linData = linOut.data as { outgoingCount: number; outgoing: MemoryProvenanceEdge[] };
    assert.equal(linData.outgoingCount, 1);
    assert.equal(linData.outgoing[0].dstId, "mem_cli_src_a");

    // silan memory closure (before shred -> publishable: true)
    const clBefore = await runCli(["memory", "closure", linkedEntry.id, "--space", "spc_cli_b", "--json"], cliDeps);
    assert.equal(clBefore.exitCode, 0, clBefore.stderr);
    assert.equal((clBefore.data as { closure: MemoryClosureResult }).closure.publishable, true);

    // silan memory search --expand-lineage (query matches B, expands 1-hop to A across spaces with --cross-space)
    const expSearch = await runCli(
      [
        "memory",
        "search",
        "HistoricDraftTokenV1",
        "--space",
        "spc_cli_b",
        "--cross-space",
        "--expand-lineage",
        "--json",
      ],
      cliDeps,
    );
    assert.equal(expSearch.exitCode, 0, expSearch.stderr);
    const expHits = (expSearch.data as { hits: Array<{ entry: { id: string }; matchKind: string }> }).hits;
    assert.ok(expHits.some((h) => h.entry.id === "mem_cli_src_a" && h.matchKind === "lineage_expansion"));

    // silan memory search --valid-at --as-of finds rev 1 at T=2_002_000 (before link created rev 2 at T=2_005_000)
    const btSearch = await runCli(
      [
        "memory",
        "search",
        "HistoricDraftTokenV1",
        "--space",
        "spc_cli_b",
        "--valid-at",
        "2002000",
        "--as-of",
        "2002000",
        "--json",
      ],
      cliDeps,
    );
    assert.equal(btSearch.exitCode, 0, btSearch.stderr);
    const btHits = (btSearch.data as { hits: Array<{ entry: { id: string; revision: number } }> }).hits;
    assert.equal(btHits.length, 1);
    assert.equal(btHits[0].entry.id, "mem_cli_dst_b1");
    assert.equal(btHits[0].entry.revision, 1);

    // Shred Compartment A via CLI (`silan forget`)
    const forgetOut = await runCli(["forget", "cmp_spc_cli_a", "--json"], cliDeps);
    assert.equal(forgetOut.exitCode, 0, forgetOut.stderr);

    // silan memory closure after shred -> clean=false, publishable=false!
    const clAfter = await runCli(["memory", "closure", linkedEntry.id, "--space", "spc_cli_b", "--json"], cliDeps);
    assert.equal(clAfter.exitCode, 0, clAfter.stderr);
    const afterClosure = (clAfter.data as { closure: MemoryClosureResult }).closure;
    assert.equal(afterClosure.clean, false);
    assert.equal(afterClosure.publishable, false);

    // Post-shred 0-byte sweep on cognition.sqlite
    const remainingEdges = (
      daemon.memoryStore
        .getDatabase()
        .prepare(`SELECT COUNT(*) AS cnt FROM entity_provenance_edges WHERE compartment_id = ? OR dst_compartment_id = ?`)
        .get("cmp_spc_cli_a", "cmp_spc_cli_a") as { cnt: number }
    ).cnt;
    assert.equal(remainingEdges, 0);

    const cogBytes = fs.readFileSync(path.join(dataDir, "cognition.sqlite"));
    assert.equal(cogBytes.includes(Buffer.from(CLI_CANARY)), false, "0 bytes of shredded plaintext in cognition.sqlite");
    assert.equal(cogBytes.includes(Buffer.from("mem_cli_src_a")), false, "0 bytes of shredded memory ID in cognition.sqlite");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("V04B2-6: R1 Pass 2 security regressions (B2-1..B2-5), noisy-corpus multi-hop ablation (NB-1) & consolidate/lineage guards (NB-4)", async () => {
  const dataDir = makeTempDir("silan-v04b2-6-");
  const clock = new ManualClock(5_000_000);
  const HUMAN_TOK = "human-unrestricted-token-b2-6";
  const SCOPED_A_TOK = "scoped-space-a-token-b2-6";
  const SCOPED_B_TOK = "scoped-space-b-token-b2-6";
  const SCOPED_PUB_TOK = "scoped-pub-token-b2-6";

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    clock,
    authenticator: ({ authorization }) => {
      const token = authorization?.replace(/^Bearer\s+/i, "").trim();
      if (token === HUMAN_TOK) return { ok: true, principal: "lev", isHuman: true };
      if (token === SCOPED_A_TOK) return { ok: true, principal: "scoped_a", isHuman: true, spaceId: "spc_b26_a" };
      if (token === SCOPED_B_TOK) return { ok: true, principal: "scoped_b", isHuman: true, spaceId: "spc_b26_b" };
      if (token === SCOPED_PUB_TOK) return { ok: true, principal: "scoped_pub", isHuman: true, spaceId: "spc_b26_pub" };
      return { ok: false };
    },
  });

  try {
    for (const [id, name] of [
      ["spc_b26_a", "Space A"],
      ["spc_b26_b", "Space B"],
      ["spc_b26_pub", "Public Space"],
      ["spc_b26_sec", "Secret Space"],
      ["spc_b26_shred_root", "Shred Root Space"],
      ["spc_b26_noisy", "Noisy Corpus Space"],
    ] as const) {
      assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id, name })).status, 201);
    }

    // === 1. BLOCKING-B2-1: Unverified client truthRecordId decoy MUST NOT poison Space A closure ===
    const victimRes = await apiJson(daemon.url, SCOPED_A_TOK, "POST", "/api/memory", {
      scope: "space",
      spaceId: "spc_b26_a",
      layer: "L1",
      title: "Space A Verified Victim",
      content: "Verified Ring-0 truth record in Space A.",
      evidenceQuote: "victim verified",
      bindTruthRecord: true,
    });
    assert.equal(victimRes.status, 201);
    const victim = victimRes.json.entry as { id: string; truthRecordId: string; truthVerified: boolean };
    assert.equal(victim.truthVerified, true);

    const decoyRes = await apiJson(daemon.url, SCOPED_B_TOK, "POST", "/api/memory", {
      scope: "space",
      spaceId: "spc_b26_b",
      layer: "L1",
      title: "Space B Decoy Poison Attempt",
      content: "Trying to poison Space A truthRecordId by archiving decoy.",
      evidenceQuote: "decoy quote",
      truthRecordId: victim.truthRecordId,
    });
    assert.equal(decoyRes.status, 201);
    const decoy = decoyRes.json.entry as { id: string; truthVerified: boolean };
    assert.equal(decoy.truthVerified, false);
    assert.equal((await apiJson(daemon.url, SCOPED_B_TOK, "POST", `/api/memory/${decoy.id}/archive`, {})).status, 200);

    const victimClosureRes = await apiJson(daemon.url, SCOPED_A_TOK, "GET", `/api/memory/${victim.id}/closure?spaceId=spc_b26_a`);
    assert.equal(victimClosureRes.status, 200);
    const victimClosure = victimClosureRes.json.closure as MemoryClosureResult;
    assert.equal(victimClosure.verifiedTruth, true);
    assert.equal(victimClosure.clean, true, "Unverified decoy in Space B must NOT poison Space A closure");
    assert.equal(victimClosure.publishable, true);
    assert.equal(victimClosure.forbiddenAncestorsDetected, 0);

    // === 2. BLOCKING-B2-2: Causal taint propagates through forbiddenIds so `supports` cannot launder dirty ancestors ===
    const rootMem = (
      await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
        scope: "space",
        spaceId: "spc_b26_shred_root",
        layer: "L1",
        title: "Root Secret",
        content: "Root data to be shredded.",
        evidenceQuote: "root secret",
        bindTruthRecord: true,
      })
    ).json.entry as { id: string };
    const midMem = (
      await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
        scope: "space",
        spaceId: "spc_b26_b",
        layer: "L1",
        title: "Mid Derived From Root",
        content: "Causally derived from root secret.",
        evidenceQuote: "mid derived",
        links: [{ targetMemoryId: rootMem.id, relation: "derived_from", andGroup: 0 }],
      })
    ).json.entry as { id: string };
    const leafMem = (
      await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
        scope: "space",
        spaceId: "spc_b26_b",
        layer: "L1",
        title: "Leaf Supported By Mid",
        content: "Attempts to launder causally tainted mid via supports edge.",
        evidenceQuote: "leaf support",
        links: [{ targetMemoryId: midMem.id, relation: "supports", andGroup: 0 }],
      })
    ).json.entry as { id: string };

    assert.equal(
      ((await apiJson(daemon.url, HUMAN_TOK, "GET", `/api/memory/${leafMem.id}/closure?spaceId=spc_b26_b`)).json.closure as MemoryClosureResult).publishable,
      true,
    );
    assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/compartments/cmp_spc_b26_shred_root/shred")).status, 200);

    const leafAfterShred = (
      await apiJson(daemon.url, HUMAN_TOK, "GET", `/api/memory/${leafMem.id}/closure?spaceId=spc_b26_b`)
    ).json.closure as MemoryClosureResult;
    assert.equal(leafAfterShred.justified, false, "supports edge MUST NOT launder causally tainted ancestor");
    assert.equal(leafAfterShred.publishable, false);
    assert.ok(leafAfterShred.forbiddenAncestorsDetected >= 1);

    // === 3. BLOCKING-B2-3: (a) Cross-space topology oracle closed; (b) Cross-revision cycle bypass blocked ===
    const mPub = (
      await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
        scope: "space",
        spaceId: "spc_b26_pub",
        layer: "L1",
        title: "Public Memory",
        content: "Public anchor.",
        evidenceQuote: "pub",
        bindTruthRecord: true,
      })
    ).json.entry as { id: string; lineageId: string };
    const mSec = (
      await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
        scope: "space",
        spaceId: "spc_b26_sec",
        layer: "L1",
        title: "Secret Memory Linking To Public",
        content: "Secret note referencing public anchor.",
        evidenceQuote: "sec",
        links: [{ targetMemoryId: mPub.id, relation: "derived_from" }],
      })
    ).json.entry as { id: string };

    // (a) Space-Public token referencing foreign Space-Secret memory that links to mPub MUST get 404 (NOT 400 cycle!)
    const oracleAttempt = await apiJson(daemon.url, SCOPED_PUB_TOK, "POST", "/api/lineage", {
      sourceMemoryId: mPub.id,
      spaceId: "spc_b26_pub",
      links: [{ targetMemoryId: mSec.id, relation: "derived_from" }],
    });
    assert.equal(oracleAttempt.status, 404, "Unauthorized target MUST return 404 before cycle detection");
    assert.match(String(oracleAttempt.json.error), /TargetMemoryNotFound/);

    // (b) Cross-revision cycle bypass: B_rev2 -> A_rev1, then linkless B_rev3 on B's lineage, then attempt A_rev1 -> B_rev3
    const cycA = (
      await apiJson(daemon.url, SCOPED_PUB_TOK, "POST", "/api/memory", {
        scope: "space",
        spaceId: "spc_b26_pub",
        layer: "L1",
        title: "Cycle A Rev1",
        content: "Node A rev 1.",
        evidenceQuote: "a1",
        bindTruthRecord: true,
      })
    ).json.entry as { id: string; lineageId: string };
    const cycB1 = (
      await apiJson(daemon.url, SCOPED_PUB_TOK, "POST", "/api/memory", {
        scope: "space",
        spaceId: "spc_b26_pub",
        layer: "L1",
        title: "Cycle B Rev1",
        content: "Node B rev 1.",
        evidenceQuote: "b1",
        bindTruthRecord: true,
      })
    ).json.entry as { id: string; lineageId: string };
    const cycB2Res = await apiJson(daemon.url, SCOPED_PUB_TOK, "POST", "/api/lineage", {
      sourceMemoryId: cycB1.id,
      spaceId: "spc_b26_pub",
      links: [{ targetMemoryId: cycA.id, relation: "derived_from" }],
    });
    assert.equal(cycB2Res.status, 201);
    // Create linkless B_rev3 on B's lineage!
    const cycB3Res = await apiJson(daemon.url, SCOPED_PUB_TOK, "POST", "/api/memory", {
      lineageId: cycB1.lineageId,
      scope: "space",
      spaceId: "spc_b26_pub",
      layer: "L1",
      title: "Cycle B Rev3 Linkless",
      content: "Linkless rev 3 trying to hide B_rev2 -> A_rev1 edge.",
      evidenceQuote: "b3",
      bindTruthRecord: true,
    });
    assert.equal(cycB3Res.status, 201);
    const cycB3 = cycB3Res.json.entry as { id: string; revision: number };
    assert.equal(cycB3.revision, 3);

    const crossRevCycle = await apiJson(daemon.url, SCOPED_PUB_TOK, "POST", "/api/lineage", {
      sourceMemoryId: cycA.id,
      spaceId: "spc_b26_pub",
      links: [{ targetMemoryId: cycB3.id, relation: "derived_from" }],
    });
    assert.equal(crossRevCycle.status, 400, "Linkless B_rev3 MUST NOT bypass cross-revision cycle detection");
    assert.match(String(crossRevCycle.json.error), /ProvenanceCycleDetected/);

    // === 4. BLOCKING-B2-4: Archived lineage resurrection blocked (409) & expired/unauthorized ancestors fail closure ===
    const archMemRes = await apiJson(daemon.url, SCOPED_A_TOK, "POST", "/api/memory", {
      id: "mem_b26_arch_v1",
      lineageId: "lin_b26_arch",
      scope: "space",
      spaceId: "spc_b26_a",
      layer: "L1",
      title: "Archived Lineage V1",
      content: "Will be archived.",
      evidenceQuote: "arch v1",
      bindTruthRecord: true,
    });
    assert.equal(archMemRes.status, 201);
    assert.equal((await apiJson(daemon.url, SCOPED_A_TOK, "POST", "/api/memory/mem_b26_arch_v1/archive", {})).status, 200);

    // Attempt resurrection via plain POST /api/memory -> 409 MemoryArchived
    const resurrectPlain = await apiJson(daemon.url, SCOPED_A_TOK, "POST", "/api/memory", {
      lineageId: "lin_b26_arch",
      scope: "space",
      spaceId: "spc_b26_a",
      layer: "L1",
      title: "Resurrected Plain",
      content: "Must be rejected with 409.",
      evidenceQuote: "resurrect plain",
    });
    assert.equal(resurrectPlain.status, 409);
    assert.match(String(resurrectPlain.json.error), /MemoryArchived/);

    // Attempt resurrection via bindTruthRecord: true -> 409 MemoryArchived
    const resurrectBound = await apiJson(daemon.url, SCOPED_A_TOK, "POST", "/api/memory", {
      lineageId: "lin_b26_arch",
      scope: "space",
      spaceId: "spc_b26_a",
      layer: "L1",
      title: "Resurrected Bound",
      content: "Must be rejected with 409 before minting truth record.",
      evidenceQuote: "resurrect bound",
      bindTruthRecord: true,
    });
    assert.equal(resurrectBound.status, 409);
    assert.match(String(resurrectBound.json.error), /MemoryArchived/);

    // Expired verified ancestor causes downstream closure to fail closed (publishable: false) & NB-4 hides it in GET /api/lineage
    const expAncestor = (
      await apiJson(daemon.url, SCOPED_A_TOK, "POST", "/api/memory", {
        scope: "space",
        spaceId: "spc_b26_a",
        layer: "L1",
        title: "Expiring Ancestor",
        content: "Valid until 5_010_000.",
        evidenceQuote: "exp ancestor",
        validFromMs: 5_000_000,
        expiresAtMs: 5_010_000,
        bindTruthRecord: true,
      })
    ).json.entry as { id: string };
    const expChild = (
      await apiJson(daemon.url, SCOPED_A_TOK, "POST", "/api/memory", {
        scope: "space",
        spaceId: "spc_b26_a",
        layer: "L1",
        title: "Child Of Expiring Ancestor",
        content: "Derived from expiring ancestor.",
        evidenceQuote: "exp child",
        links: [{ targetMemoryId: expAncestor.id, relation: "derived_from" }],
      })
    ).json.entry as { id: string };

    // Before expiry: publishable=true & GET /api/lineage includes outgoing edge
    assert.equal(
      ((await apiJson(daemon.url, SCOPED_A_TOK, "GET", `/api/memory/${expChild.id}/closure?spaceId=spc_b26_a`)).json.closure as MemoryClosureResult).publishable,
      true,
    );
    const linBeforeExp = await apiJson(daemon.url, SCOPED_A_TOK, "GET", `/api/lineage/memory/${expChild.id}?spaceId=spc_b26_a`);
    assert.equal(linBeforeExp.status, 200);
    assert.equal(linBeforeExp.json.outgoingCount, 1);

    // Advance clock past expiry (5_015_000 >= 5_010_000)
    clock.setWall(5_015_000);
    const expClosureAfter = (
      await apiJson(daemon.url, SCOPED_A_TOK, "GET", `/api/memory/${expChild.id}/closure?spaceId=spc_b26_a`)
    ).json.closure as MemoryClosureResult;
    assert.equal(expClosureAfter.clean, false, "Expired verified ancestor MUST taint downstream closure");
    assert.equal(expClosureAfter.publishable, false);

    // NB-4: GET /api/lineage defaults to includeExpired: false, hiding expired neighbor!
    const linAfterExp = await apiJson(daemon.url, SCOPED_A_TOK, "GET", `/api/lineage/memory/${expChild.id}?spaceId=spc_b26_a`);
    assert.equal(linAfterExp.status, 200);
    assert.equal(linAfterExp.json.outgoingCount, 0, "GET /api/lineage must hide expired neighbors by default");

    // B2-5 bitemporal SQL consistency: includeHistory: true without asOfRecordedMs MUST STILL exclude expired entries
    const histExpiredSearch = await apiJson(daemon.url, SCOPED_A_TOK, "POST", "/api/memory/search", {
      query: "Expiring Ancestor",
      spaceId: "spc_b26_a",
      includeHistory: true,
    });
    assert.equal(histExpiredSearch.status, 200);
    assert.equal(
      (histExpiredSearch.json.hits as Array<{ entry: { id: string } }>).some((h) => h.entry.id === expAncestor.id),
      false,
      "buildBitemporalWhereClauses MUST exclude expired entries on includeHistory: true",
    );
    const histExpiredExpand = await apiJson(daemon.url, SCOPED_A_TOK, "POST", "/api/memory/search", {
      query: "Child Of Expiring Ancestor",
      spaceId: "spc_b26_a",
      includeHistory: true,
      expandLineage: true,
    });
    assert.equal(histExpiredExpand.status, 200);
    assert.equal(
      (histExpiredExpand.json.hits as Array<{ entry: { id: string } }>).some((h) => h.entry.id === expAncestor.id),
      false,
      "getAuthorizedMemoryEntryInDb MUST exclude expired 1-hop neighbors on includeHistory: true",
    );

    // Unauthorized foreign ancestor taints closure for Space-A-only caller while remaining publishable for unrestricted human
    const foreignAnc = (
      await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
        scope: "space",
        spaceId: "spc_b26_b",
        layer: "L1",
        title: "Space B Ancestor",
        content: "Space B private verified fact.",
        evidenceQuote: "spc b fact",
        bindTruthRecord: true,
      })
    ).json.entry as { id: string };
    const crossDerivedInA = (
      await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
        scope: "space",
        spaceId: "spc_b26_a",
        layer: "L1",
        title: "Space A Derived From B",
        content: "Derived from Space B fact.",
        evidenceQuote: "derived from b",
        links: [{ targetMemoryId: foreignAnc.id, relation: "derived_from" }],
      })
    ).json.entry as { id: string };
    assert.equal(
      ((await apiJson(daemon.url, HUMAN_TOK, "GET", `/api/memory/${crossDerivedInA.id}/closure?spaceId=spc_b26_a`)).json.closure as MemoryClosureResult).publishable,
      true,
    );
    const scopedCrossClosure = (
      await apiJson(daemon.url, SCOPED_A_TOK, "GET", `/api/memory/${crossDerivedInA.id}/closure?spaceId=spc_b26_a`)
    ).json.closure as MemoryClosureResult;
    assert.equal(scopedCrossClosure.clean, false, "Foreign space ancestor unreadable to Space-A caller must fail closure");
    assert.equal(scopedCrossClosure.publishable, false);

    assert.equal(
      (
        await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/bots", {
          id: "bot_b26_scoped",
          name: "ScopedBot",
          handle: "scopedbot",
          personaPrompt: "No cross space recall.",
          disclosurePolicy: { allowCrossSpaceRecall: false },
        })
      ).status,
      201,
    );
    const botCrossClosure = (
      await apiJson(
        daemon.url,
        HUMAN_TOK,
        "GET",
        `/api/memory/${crossDerivedInA.id}/closure?spaceId=spc_b26_a&botId=bot_b26_scoped&callerMode=bot`,
      )
    ).json.closure as MemoryClosureResult;
    assert.equal(botCrossClosure.clean, false, "Foreign space ancestor unreadable to Bot caller must fail closure");
    assert.equal(botCrossClosure.publishable, false);

    // === 5. BLOCKING-B2-5: (a) validAtMs + includeHistory + expandLineage excludes M_future; (b) Bot disclosure charging & zero side effects on 403 ===
    const mFuture = (
      await apiJson(daemon.url, SCOPED_A_TOK, "POST", "/api/memory", {
        scope: "space",
        spaceId: "spc_b26_a",
        layer: "L1",
        title: "Future Valid Neighbor",
        content: "Only becomes valid in the future.",
        evidenceQuote: "future quote",
        validFromMs: 9_000_000,
        bindTruthRecord: true,
      })
    ).json.entry as { id: string };
    const mPastSeed = (
      await apiJson(daemon.url, SCOPED_A_TOK, "POST", "/api/memory", {
        scope: "space",
        spaceId: "spc_b26_a",
        layer: "L1",
        title: "Past Seed Linking Future",
        content: "BITEMP_HISTORY_EXPAND_SEED links to future neighbor.",
        evidenceQuote: "past seed",
        validFromMs: 5_000_000,
        links: [{ targetMemoryId: mFuture.id, relation: "supports" }],
      })
    ).json.entry as { id: string };

    const histValidSearch = await apiJson(daemon.url, SCOPED_A_TOK, "POST", "/api/memory/search", {
      query: "BITEMP_HISTORY_EXPAND_SEED",
      spaceId: "spc_b26_a",
      validAtMs: 5_020_000,
      includeHistory: true,
      expandLineage: true,
    });
    assert.equal(histValidSearch.status, 200);
    const histValidIds = (histValidSearch.json.hits as Array<{ entry: { id: string } }>).map((h) => h.entry.id);
    assert.ok(histValidIds.includes(mPastSeed.id));
    assert.equal(
      histValidIds.includes(mFuture.id),
      false,
      "validAtMs + includeHistory: true + expandLineage: true MUST exclude future-valid 1-hop neighbor",
    );

    // (b) Bot in spc_b26_a (allowCrossSpaceRecall: true, shareOwnPrivateInSpaces: true, maxDisclosureBits: 64)
    assert.equal(
      (
        await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/bots", {
          id: "bot_b26_disc",
          name: "DiscBot",
          handle: "discbot",
          personaPrompt: "Disclosure test bot.",
          disclosurePolicy: {
            shareWithBrain: true,
            shareOwnPrivateInSpaces: true,
            allowCrossSpaceRecall: true,
            maxDisclosureBits: 64,
          },
        })
      ).status,
      201,
    );
    assert.equal(
      (await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces/spc_b26_a/bots", { botId: "bot_b26_disc" })).status,
      201,
    );

    // Bot's own private memory linked from spc_b26_a seed -> MUST charge 0 bits!
    const botOwnPriv = (
      await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
        scope: "bot",
        botId: "bot_b26_disc",
        layer: "L1",
        title: "Bot Own Private Rationale",
        content: "Private bot note that belongs natively to this bot.",
        evidenceQuote: "bot own priv",
        bindTruthRecord: true,
      })
    ).json.entry as { id: string };
    assert.equal(
      (
        await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
          scope: "space",
          spaceId: "spc_b26_a",
          layer: "L1",
          title: "Space A To Own Bot Seed",
          content: "OWN_BOT_PRIV_ZERO_CHARGE_SEED triggers own private expansion.",
          evidenceQuote: "own seed",
          links: [{ targetMemoryId: botOwnPriv.id, relation: "supports" }],
        })
      ).status,
      201,
    );
    const ownPrivExp = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory/search", {
      query: "OWN_BOT_PRIV_ZERO_CHARGE_SEED",
      spaceId: "spc_b26_a",
      botId: "bot_b26_disc",
      callerMode: "bot",
      expandLineage: true,
    });
    assert.equal(ownPrivExp.status, 200);
    const ownPrivIds = (ownPrivExp.json.hits as Array<{ entry: { id: string } }>).map((h) => h.entry.id);
    assert.ok(ownPrivIds.includes(botOwnPriv.id), "Bot must expand into its own private memory at 0 bits");

    // Seed in spc_b26_b linked to TWO neighbors ALSO in spc_b26_b (same compartment as seed, foreign to bot's spc_b26_a!)
    const bN1 = (
      await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
        scope: "space",
        spaceId: "spc_b26_b",
        layer: "L1",
        title: "Space B Neighbor One",
        content: "First foreign neighbor in Space B.",
        evidenceQuote: "b n1",
        bindTruthRecord: true,
      })
    ).json.entry as { id: string };
    const bN2 = (
      await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
        scope: "space",
        spaceId: "spc_b26_b",
        layer: "L1",
        title: "Space B Neighbor Two",
        content: "Second foreign neighbor in Space B.",
        evidenceQuote: "b n2",
        bindTruthRecord: true,
      })
    ).json.entry as { id: string };
    assert.equal(
      (
        await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
          scope: "space",
          spaceId: "spc_b26_b",
          layer: "L1",
          title: "Space B Dual-Hop Seed",
          content: "FOREIGN_SAME_CMP_DUAL_SEED links to 2 spc_b26_b neighbors.",
          evidenceQuote: "b dual seed",
          links: [
            { targetMemoryId: bN1.id, relation: "supports" },
            { targetMemoryId: bN2.id, relation: "supports" },
          ],
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
          scope: "space",
          spaceId: "spc_b26_b",
          layer: "L1",
          title: "Space B Single-Hop Seed",
          content: "FOREIGN_SAME_CMP_SINGLE_SEED links to 1 spc_b26_b neighbor.",
          evidenceQuote: "b single seed",
          links: [{ targetMemoryId: bN1.id, relation: "supports" }],
        })
      ).status,
      201,
    );

    // Save a conversation checkpoint in spc_b26_a to verify ZERO checkpoint/access-log side effects on 403!
    assert.equal(
      (
        await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory/checkpoints", {
          conversationId: "conv_b26_guard",
          spaceId: "spc_b26_a",
          summaryText: "Initial checkpoint in Space A",
        })
      ).status,
      201,
    );
    const logsBefore403 = daemon.memoryStore.queryAccessLog({ limit: 1000 }).length;

    const dualForeignRes = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory/search", {
      query: "FOREIGN_SAME_CMP_DUAL_SEED",
      spaceId: "spc_b26_a",
      conversationId: "conv_b26_guard",
      botId: "bot_b26_disc",
      callerMode: "bot",
      allowCrossSpace: true,
      expandLineage: true,
    });
    assert.equal(
      dualForeignRes.status,
      403,
      "2 spc_B neighbors expanded from spc_B seed MUST be charged 128 bits and rejected under 64-bit budget",
    );
    assert.match(String(dualForeignRes.json.error), /DisclosureBudgetExceeded/);
    assert.equal(
      daemon.memoryStore.queryAccessLog({ limit: 1000 }).length,
      logsBefore403,
      "403 DisclosureBudgetExceeded MUST NOT write expanded-hit or direct-hit access logs",
    );
    const cpAfter403 = daemon.memoryStore.getCheckpoint("conv_b26_guard");
    assert.deepStrictEqual(
      cpAfter403?.touchedCompartments,
      ["cmp_spc_b26_a"],
      "403 DisclosureBudgetExceeded MUST NOT link foreign compartment onto conversation checkpoint",
    );

    // Single spc_B -> spc_B expansion succeeds (using 64/64 bits, confirming earlier own-private expansion charged 0 bits!)
    const singleForeign1 = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory/search", {
      query: "FOREIGN_SAME_CMP_SINGLE_SEED",
      spaceId: "spc_b26_a",
      botId: "bot_b26_disc",
      callerMode: "bot",
      allowCrossSpace: true,
      expandLineage: true,
    });
    assert.equal(singleForeign1.status, 200, "1 spc_B neighbor (64 bits) must fit after 0-bit own-private expansion");
    assert.ok((singleForeign1.json.hits as Array<{ entry: { id: string } }>).some((h) => h.entry.id === bN1.id));

    // Second single spc_B -> spc_B expansion exceeds cumulative 64-bit budget (64 + 64 = 128 > 64 -> 403)
    const singleForeign2 = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory/search", {
      query: "FOREIGN_SAME_CMP_SINGLE_SEED",
      spaceId: "spc_b26_a",
      botId: "bot_b26_disc",
      callerMode: "bot",
      allowCrossSpace: true,
      expandLineage: true,
    });
    assert.equal(singleForeign2.status, 403, "Cumulative second spc_B -> spc_B expansion MUST fail closed at 403");

    // === 6. NB-1: Realistic noisy-corpus multi-hop ablation (12 lexical distractors competing for top-10 on EVERY query) ===
    const NOISY_PAIRS: ReadonlyArray<{ codename: string; rationaleTitle: string; rationaleBody: string }> = [
      { codename: "albatross-mesh", rationaleTitle: "Packet loss study", rationaleBody: "UDP drop spikes exceeded SLA threshold." },
      { codename: "bramble-wal", rationaleTitle: "Fsync stall audit", rationaleBody: "Sequential journal writes prevented head-of-line blocks." },
      { codename: "cinder-lock", rationaleTitle: "Deadlock trace", rationaleBody: "Lock ordering inversion wedged background compactor." },
      { codename: "driftwood-rpc", rationaleTitle: "Keepalive timeout", rationaleBody: "NAT gateways reaped idle sockets after ninety seconds." },
      { codename: "ember-cache", rationaleTitle: "Cold start spike", rationaleBody: "Evicting hot index blocks quadrupled p99 latency." },
      { codename: "fennel-codec", rationaleTitle: "Allocation profile", rationaleBody: "Zero-copy slice framing cut GC pause time." },
      { codename: "granite-lease", rationaleTitle: "Clock jump drill", rationaleBody: "Monotonic timers avoided premature token revocation." },
      { codename: "harbor-queue", rationaleTitle: "Burst ingestion log", rationaleBody: "Ring buffer watermarks stabilized worker memory." },
      { codename: "ivory-index", rationaleTitle: "Trigram recall note", rationaleBody: "Short Hanzi substrings needed explicit fallback scan." },
      { codename: "jasper-audit", rationaleTitle: "Tamper review", rationaleBody: "Hash-chained headers exposed silent disk corruption." },
      { codename: "kelp-router", rationaleTitle: "Canary regression", rationaleBody: "Gradual five percent traffic shifts contained outage." },
      { codename: "linden-vault", rationaleTitle: "Key lifecycle note", rationaleBody: "Per-compartment KEK erasure guaranteed physical wipe." },
    ];

    // Seed 12 weak lexical distractors sharing the common query terms ("architecture policy") so EVERY query saturates top-10!
    for (let d = 0; d < 12; d++) {
      assert.equal(
        (
          await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
            scope: "space",
            spaceId: "spc_b26_noisy",
            layer: "L1",
            title: `General Note ${d}`,
            content: `Weekly standup mentioning architecture policy background item ${d}.`,
            evidenceQuote: `noisy distractor ${d}`,
          })
        ).status,
        201,
      );
    }

    const noisyTargets: string[] = [];
    const noisySeeds: string[] = [];
    for (let i = 0; i < NOISY_PAIRS.length; i++) {
      const p = NOISY_PAIRS[i]!;
      const tgt = (
        await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
          scope: "space",
          spaceId: "spc_b26_noisy",
          layer: "L1",
          title: p.rationaleTitle,
          content: p.rationaleBody,
          evidenceQuote: `noisy_rationale_${i}`,
          bindTruthRecord: true,
        })
      ).json.entry as { id: string };
      noisyTargets.push(tgt.id);

      const seed = (
        await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
          scope: "space",
          spaceId: "spc_b26_noisy",
          layer: "L1",
          title: `${p.codename} architecture policy`,
          content: `Adopted ${p.codename} architecture policy for production stability.`,
          evidenceQuote: `noisy_seed_${i}`,
          links: [{ targetMemoryId: tgt.id, relation: "derived_from" }],
        })
      ).json.entry as { id: string };
      noisySeeds.push(seed.id);
    }

    let noisyBaseHits = 0;
    let noisyExpHits = 0;
    for (let i = 0; i < NOISY_PAIRS.length; i++) {
      const query = `${NOISY_PAIRS[i]!.codename} architecture policy`;
      const baseRes = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory/search", {
        query,
        spaceId: "spc_b26_noisy",
        limit: 10,
        expandLineage: false,
      });
      assert.equal(baseRes.status, 200);
      const baseList = baseRes.json.hits as Array<{ entry: { id: string }; score: number; matchKind: string }>;
      assert.equal(baseList.length, 10, "Noisy corpus must saturate all 10 baseline lexical slots");
      if (baseList.some((h) => h.entry.id === noisyTargets[i])) noisyBaseHits += 1;

      const expRes = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory/search", {
        query,
        spaceId: "spc_b26_noisy",
        limit: 10,
        expandLineage: true,
      });
      assert.equal(expRes.status, 200);
      const expList = expRes.json.hits as Array<{ entry: { id: string }; score: number; matchKind: string }>;
      assert.equal(expList.length, 10);
      assert.equal(expList[0]!.entry.id, noisySeeds[i], "Top lexical seed must stay ranked #1");
      const targetHit = expList.find((h) => h.entry.id === noisyTargets[i]);
      if (targetHit) {
        noisyExpHits += 1;
        assert.equal(targetHit.matchKind, "lineage_expansion");
        const directScores = expList.filter((h) => h.matchKind !== "lineage_expansion").map((h) => h.score);
        assert.ok(targetHit.score < Math.min(...directScores), "Expanded hit must score strictly below direct hits");
      }
    }

    const noisyBaseRecall = noisyBaseHits / NOISY_PAIRS.length;
    const noisyExpRecall = noisyExpHits / NOISY_PAIRS.length;
    const noisyDelta = noisyExpRecall - noisyBaseRecall;
    console.log(
      `[V04B2-6] Noisy-corpus 12-query ablation Recall@10 (12 lexical distractors): baseline=${noisyBaseHits}/${NOISY_PAIRS.length} (${(noisyBaseRecall * 100).toFixed(1)}%), expanded=${noisyExpHits}/${NOISY_PAIRS.length} (${(noisyExpRecall * 100).toFixed(1)}%), delta=+${(noisyDelta * 100).toFixed(1)}pp`,
    );
    assert.ok(noisyDelta >= 0.1, `Noisy ablation gate failed: delta=${noisyDelta.toFixed(3)} (< +0.10)`);
    assert.equal(noisyBaseRecall, 0);
    assert.equal(noisyExpRecall, 1);

    // === 7. NB-4: POST /api/memory/consolidate rejects reserved compartment IDs with 403 ===
    const consIsolated = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory/consolidate", {
      compartmentId: "cmp_isolated_foo",
    });
    assert.equal(consIsolated.status, 403);
    assert.match(String(consIsolated.json.error), /ReservedCompartmentId/);

    const consSystem = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory/consolidate", {
      compartmentId: "system:audit",
    });
    assert.equal(consSystem.status, 403);
    assert.match(String(consSystem.json.error), /ReservedCompartmentId/);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
