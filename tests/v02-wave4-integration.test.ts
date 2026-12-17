import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { runCli } from "../apps/cli/src/index.ts";
import { createDaemon } from "../apps/daemon/src/index.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function apiJson(
  baseUrl: string,
  token: string,
  method: string,
  pathname: string,
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, json };
}

function collectAllFilesRecursive(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const st = fs.lstatSync(full);
    if (st.isDirectory()) collectAllFilesRecursive(full, out);
    else if (st.isFile()) out.push(full);
  }
  return out;
}

function dataDirContainsBytes(dataDir: string, needle: string): string[] {
  const bufNeedle = Buffer.from(needle, "utf8");
  const hits: string[] = [];
  for (const file of collectAllFilesRecursive(dataDir)) {
    const raw = fs.readFileSync(file);
    if (raw.includes(bufNeedle)) hits.push(path.relative(dataDir, file));
  }
  return hits;
}

test("W4-1: Memory HTTP & CLI routes enforce space isolation, cross-space audit, and NFKC/zero-width suppression", async () => {
  const dataDir = makeTempDir("silan-w4-mem-");
  const HUMAN_TOK = "human-root-token-0123456789ab";
  const AGENT_A_TOK = "agent-a-token-0123456789abcde";

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    authenticator: (req) => {
      const b = req.authorization?.replace(/^Bearer\s+/i, "").trim();
      if (b === HUMAN_TOK) return { ok: true, principal: "lev", isHuman: true };
      if (b === AGENT_A_TOK) return { ok: true, principal: "agent-a", isHuman: false, spaceId: "spc_a" };
      return { ok: false };
    },
  });

  try {
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id: "spc_a", name: "Alpha" });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id: "spc_b", name: "Beta" });

    // Non-human cannot forge 'stated' provenance
    const forgedProv = await apiJson(daemon.url, AGENT_A_TOK, "POST", "/api/memory", {
      scope: "space",
      spaceId: "spc_a",
      layer: "L0",
      title: "Fake human rule",
      content: "Pretending to be human",
      provenance: "stated",
      evidenceQuote: "forged quote",
    });
    assert.equal(forgedProv.status, 403);

    // Human writes L0 memory in spc_a and spc_b via CLI
    const cliDeps = { baseUrl: daemon.url, authToken: HUMAN_TOK, dataDir };
    const mA = await runCli(
      [
        "memory",
        "add",
        "--space",
        "spc_a",
        "--layer",
        "L0",
        "--title",
        "Alpha Constraint",
        "--content",
        "Never skip WAL checkpoint before shred.",
        "--quote",
        "WAL must be truncated before reporting shred complete.",
        "--pinned",
        "--json",
      ],
      cliDeps,
    );
    assert.equal(mA.exitCode, 0, mA.stderr);
    const mAId = (JSON.parse(mA.stdout) as { entry: { id: string } }).entry.id;

    const mB = await runCli(
      [
        "memory",
        "add",
        "--space",
        "spc_b",
        "--layer",
        "L1",
        "--title",
        "Beta Secret Budget",
        "--content",
        "Beta quarterly ceiling is 42000.",
        "--quote",
        "Confirmed Q4 budget 42000.",
        "--json",
      ],
      cliDeps,
    );
    assert.equal(mB.exitCode, 0, mB.stderr);
    const mBId = (JSON.parse(mB.stdout) as { entry: { id: string } }).entry.id;

    // Agent bound to spc_a cannot open spc_b memory or request allowCrossSpace
    const crossOpen = await apiJson(daemon.url, AGENT_A_TOK, "GET", `/api/memory/${mBId}?spaceId=spc_a`);
    assert.equal(crossOpen.status, 403);
    const crossSearch = await apiJson(daemon.url, AGENT_A_TOK, "POST", "/api/memory/search", {
      query: "quarterly",
      spaceId: "spc_a",
      allowCrossSpace: true,
    });
    assert.equal(crossSearch.status, 403);

    // Unrestricted human default search from spc_a does NOT leak spc_b
    const isolatedSearch = await runCli(["memory", "search", "quarterly", "--space", "spc_a", "--json"], cliDeps);
    assert.equal(isolatedSearch.exitCode, 0, isolatedSearch.stderr);
    assert.equal((JSON.parse(isolatedSearch.stdout) as { hits: unknown[] }).hits.length, 0);

    // Explicit --cross-space by unrestricted human succeeds and is audited in memory_access_log
    const crossCli = await runCli(
      ["memory", "search", "quarterly", "--space", "spc_a", "--cross-space", "--json"],
      cliDeps,
    );
    assert.equal(crossCli.exitCode, 0, crossCli.stderr);
    assert.equal((JSON.parse(crossCli.stdout) as { hits: unknown[] }).hits.length, 1);

    const logRes = await runCli(["memory", "log", "--cross-space", "--json"], cliDeps);
    assert.equal(logRes.exitCode, 0, logRes.stderr);
    const logEntries = (JSON.parse(logRes.stdout) as { entries: Array<{ actorId: string; crossSpace: boolean; allowed: boolean }> }).entries;
    assert.ok(logEntries.some((e) => e.actorId === "human:lev" && e.crossSpace && e.allowed));

    // L0/L1 window assembly & evidence read via CLI
    const winRes = await runCli(["memory", "window", "--space", "spc_a", "--json"], cliDeps);
    assert.equal(winRes.exitCode, 0, winRes.stderr);
    assert.equal((JSON.parse(winRes.stdout) as { l0: { entries: unknown[] } }).l0.entries.length, 1);

    const evRes = await runCli(["memory", "evidence", mAId, "--space", "spc_a", "--json"], cliDeps);
    assert.equal(evRes.exitCode, 0, evRes.stderr);
    assert.equal(
      (JSON.parse(evRes.stdout) as { evidence: { evidenceQuote: string } }).evidence.evidenceQuote,
      "WAL must be truncated before reporting shred complete.",
    );

    // Suppression with NFKC + zero-width character evasion defense!
    const sup = await runCli(
      [
        "memory",
        "suppress",
        "--space",
        "spc_a",
        "--pattern",
        "finance card",
        "--reason",
        "Do not infer financial card habits",
        "--json",
      ],
      cliDeps,
    );
    assert.equal(sup.exitCode, 0, sup.stderr);

    // Agent tries to bypass suppression with full-width Latin + ligature + zero-width space!
    const bypassAttempt = await apiJson(daemon.url, AGENT_A_TOK, "POST", "/api/memory", {
      scope: "space",
      spaceId: "spc_a",
      layer: "L1",
      title: "User habit",
      content: "Prefers \uFB01nance\u200B \uFF43\uFF41\uFF52\uFF44 rewards",
      provenance: "inferred",
      evidenceQuote: "observed mention",
    });
    assert.equal(bypassAttempt.status, 409, `Expected NFKC/ZWSP suppression block (409), got ${bypassAttempt.status}`);
    assert.ok(String(bypassAttempt.json.error).includes("MemorySuppressed"));
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("W4-2: Auth-derived synthesis protection (no client boolean trust) & cross-space tension redaction policy", async () => {
  const dataDir = makeTempDir("silan-w4-cog-");
  const HUMAN_TOK = "human-root-token-0123456789ab";
  const AGENT_A_TOK = "agent-a-token-0123456789abcde";

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    authenticator: (req) => {
      const b = req.authorization?.replace(/^Bearer\s+/i, "").trim();
      if (b === HUMAN_TOK) return { ok: true, principal: "lev", isHuman: true };
      if (b === AGENT_A_TOK) return { ok: true, principal: "agent-a", isHuman: false, spaceId: "spc_a" };
      return { ok: false };
    },
  });

  try {
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id: "spc_a", name: "Supply Chain" });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id: "spc_b", name: "Compiler Lab" });

    // 1. Client smuggling humanStated or explicitHumanOverride in body MUST be rejected (403)!
    const smuggleCreate = await apiJson(daemon.url, AGENT_A_TOK, "POST", "/api/spaces/spc_a/synthesis", {
      sections: {
        goalAndJudgment: [{ text: "Spoofed rule", evidenceQuote: "spoof", humanStated: true }],
      },
    });
    assert.equal(smuggleCreate.status, 403);
    assert.ok(String(smuggleCreate.json.error).includes("humanStated"));

    // 2. Human creates synthesis -> server derives humanStated = true
    const created = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces/spc_a/synthesis", {
      sections: {
        goalAndJudgment: [
          {
            id: "ln_rule_1",
            text: "Never ship without verifiable zero-plaintext erasure.",
            evidenceQuote: "Lev constitution",
          },
        ],
        verifiedFacts: [
          { id: "ln_fact_1", text: "Baseline queue depth is 14.", evidenceQuote: "Metric log" },
          { id: "ln_fact_2", text: "Throughput peaks at 40/min.", evidenceQuote: "Metric log" },
          { id: "ln_fact_3", text: "Buffer cap is 256MB.", evidenceQuote: "Config" },
        ],
      },
    });
    assert.equal(created.status, 201);
    const syn1 = created.json.synthesis as {
      goalAndJudgment: Array<{ id: string; lineHash: string; humanStated: boolean }>;
    };
    assert.equal(syn1.goalAndJudgment[0].humanStated, true);
    const ruleHash = syn1.goalAndJudgment[0].lineHash;

    // 3. Agent tries smuggling explicitHumanOverride in /revise -> 403
    const smuggleOverride = await apiJson(daemon.url, AGENT_A_TOK, "POST", "/api/spaces/spc_a/synthesis/revise", {
      expectedBaseRevision: 1,
      operations: [
        {
          op: "retire",
          section: "goalAndJudgment",
          lineId: "ln_rule_1",
          expectedLineHash: ruleHash,
          explicitHumanOverride: true,
        },
      ],
    });
    assert.equal(smuggleOverride.status, 403);

    // 4. Agent normal /revise trying to retire protected humanStated rule -> 403 SynthesisProtectedLine
    const agentRetire = await apiJson(daemon.url, AGENT_A_TOK, "POST", "/api/spaces/spc_a/synthesis/revise", {
      expectedBaseRevision: 1,
      operations: [{ op: "retire", section: "goalAndJudgment", lineId: "ln_rule_1", expectedLineHash: ruleHash }],
    });
    assert.equal(agentRetire.status, 403);
    assert.ok(String(agentRetire.json.error).includes("SynthesisProtectedLine"));

    // 5. Agent calling /override directly -> 403 SovereignGateDenied
    const agentOverrideRoute = await apiJson(daemon.url, AGENT_A_TOK, "POST", "/api/spaces/spc_a/synthesis/override", {
      expectedBaseRevision: 1,
      operations: [{ op: "retire", section: "goalAndJudgment", lineId: "ln_rule_1", expectedLineHash: ruleHash }],
    });
    assert.equal(agentOverrideRoute.status, 403);

    // 6. Agent adding a new line gets humanStated = false (derived strictly from auth)
    const agentAdd = await apiJson(daemon.url, AGENT_A_TOK, "POST", "/api/spaces/spc_a/synthesis/revise", {
      expectedBaseRevision: 1,
      operations: [
        {
          op: "add",
          section: "knownGaps",
          id: "ln_gap_agent",
          text: "Need latency breakdown under burst load.",
          evidenceQuote: "Agent telemetry",
        },
      ],
    });
    assert.equal(agentAdd.status, 200);
    const syn2 = agentAdd.json.synthesis as { knownGaps: Array<{ humanStated: boolean }> };
    assert.equal(syn2.knownGaps[0].humanStated, false);

    // 7. Verified human using /override can intentionally update protected rule with lineHash guard
    const humanOverride = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces/spc_a/synthesis/override", {
      expectedBaseRevision: 2,
      operations: [
        {
          op: "update",
          section: "goalAndJudgment",
          lineId: "ln_rule_1",
          expectedLineHash: ruleHash,
          text: "Never ship without verifiable zero-plaintext erasure across SQLite and WAL.",
        },
      ],
    });
    assert.equal(humanOverride.status, 200);

    // 8. TensionCard cross-space default redaction & anchor disclosure policy
    const extB = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces/spc_b/tensions/extract", {
      candidates: [
        {
          predicate: "bottleneck_shift_after_optimization",
          anchor: "CONFIDENTIAL_PROJECT_FALCON_ANCHOR",
          evidenceQuote: "CONFIDENTIAL_FALCON_QUOTE_DO_NOT_LEAK",
          deNounedSkeleton: "Accelerating an upstream stage merely relocates congestion downstream without lifting total throughput.",
        },
      ],
    });
    assert.equal(extB.status, 201);

    // Cross-space retrieval by default REDACTS spaceId, anchor, and evidenceQuote while keeping structural skeleton!
    const crossDefault = await apiJson(daemon.url, AGENT_A_TOK, "POST", "/api/spaces/spc_a/tensions/retrieve", {
      text: "Widening the upstream highway lane sped up commuters until the next unscaled toll booth backed up and clogged traffic.",
      crossSpace: true,
    });
    assert.equal(crossDefault.status, 200);
    const hits = crossDefault.json.hits as Array<{
      sourceDisclosed: boolean;
      card: { predicate: string; spaceId: string; anchor: string; evidenceQuote: string };
    }>;
    assert.equal(hits.length, 1);
    assert.equal(hits[0].card.predicate, "bottleneck_shift_after_optimization");
    assert.equal(hits[0].sourceDisclosed, false);
    assert.equal(hits[0].card.spaceId, "[REDACTED_CROSS_SPACE]");
    assert.equal(hits[0].card.anchor, "[REDACTED_SOURCE_ANCHOR]");
    assert.equal(JSON.stringify(crossDefault.json).includes("CONFIDENTIAL_PROJECT_FALCON_ANCHOR"), false);
    assert.equal(JSON.stringify(crossDefault.json).includes("CONFIDENTIAL_FALCON_QUOTE_DO_NOT_LEAK"), false);

    // Non-human requesting discloseSourceAnchors: true MUST be rejected (403)
    const agentDisclose = await apiJson(daemon.url, AGENT_A_TOK, "POST", "/api/spaces/spc_a/tensions/retrieve", {
      predicate: "bottleneck_shift_after_optimization",
      crossSpace: true,
      discloseSourceAnchors: true,
    });
    assert.equal(agentDisclose.status, 403);

    // Unrestricted human explicitly requesting discloseSourceAnchors: true sees source anchor!
    const humanDisclose = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces/spc_a/tensions/retrieve", {
      predicate: "bottleneck_shift_after_optimization",
      crossSpace: true,
      discloseSourceAnchors: true,
    });
    assert.equal(humanDisclose.status, 200);
    const disclosedHits = humanDisclose.json.hits as Array<{ sourceDisclosed: boolean; card: { anchor: string; spaceId: string } }>;
    assert.equal(disclosedHits[0].sourceDisclosed, true);
    assert.equal(disclosedHits[0].card.spaceId, "spc_b");
    assert.equal(disclosedHits[0].card.anchor, "CONFIDENTIAL_PROJECT_FALCON_ANCHOR");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("W4-3: Unified atomic compartment shred wipes ALL stores (Ring-0 + Memory + FTS5 + Synthesis + Tension + DaemonStore + WAL) to 0 plaintext bytes", async () => {
  const dataDir = makeTempDir("silan-w4-shred-");
  const daemon = await createDaemon({ dataDir, port: 0 });
  const token = daemon.authToken!;

  try {
    const spA = await apiJson(daemon.url, token, "POST", "/api/spaces", {
      id: "spc_burn",
      name: "Burnable Space",
      description: "CANARY_SPACE_DESC_9001",
    });
    assert.equal(spA.status, 201);
    const cmpA = (spA.json.space as { compartmentId: string }).compartmentId;

    await apiJson(daemon.url, token, "POST", "/api/spaces", { id: "spc_keep", name: "Surviving Space" });

    const canaries = {
      ring0Secret: "CANARY_RING0_ENCRYPTED_9002",
      ring0Fts: "CANARY_RING0_FTS_9003",
      memory: "CANARY_MEMORY_PROJECTION_9004",
      synthesis: "CANARY_LIVING_SYNTHESIS_9005",
      tension: "CANARY_TENSION_ANCHOR_9006",
      mandate: "CANARY_MANDATE_RULE_9007",
      deliberation: "CANARY_DELIBERATION_WHY_9008",
      commitment: "CANARY_COMMITMENT_TITLE_9009",
      chat: "CANARY_CHAT_TURN_PROMPT_9010",
      checkpoint: "CANARY_CHECKPOINT_SUMMARY_9011",
      spaceDesc: "CANARY_SPACE_DESC_9001",
    };

    await apiJson(daemon.url, token, "POST", `/api/compartments/${cmpA}/records`, {
      id: "rec_burn_1",
      plaintext: canaries.ring0Secret,
      sensitive: true,
    });
    await apiJson(daemon.url, token, "POST", `/api/compartments/${cmpA}/records`, {
      id: "rec_burn_fts",
      plaintext: canaries.ring0Fts,
      sensitive: false,
      indexInFts: true,
    });
    await apiJson(daemon.url, token, "POST", "/api/memory", {
      scope: "space",
      spaceId: "spc_burn",
      layer: "L0",
      title: "Sensitive Note",
      content: canaries.memory,
      evidenceQuote: `Quote: ${canaries.memory}`,
    });
    await apiJson(daemon.url, token, "POST", "/api/memory/checkpoints", {
      conversationId: "conv_burn",
      spaceId: "spc_burn",
      summaryText: canaries.checkpoint,
    });
    await apiJson(daemon.url, token, "POST", "/api/spaces/spc_burn/synthesis", {
      sections: { goalAndJudgment: [{ text: canaries.synthesis, evidenceQuote: canaries.synthesis }] },
    });
    await apiJson(daemon.url, token, "POST", "/api/spaces/spc_burn/tensions/extract", {
      candidates: [
        {
          predicate: "privacy_vs_utility",
          anchor: canaries.tension,
          evidenceQuote: `Evidence ${canaries.tension}`,
        },
      ],
    });
    await apiJson(daemon.url, token, "POST", "/api/mandates", {
      spaceId: "spc_burn",
      title: canaries.mandate,
      statement: canaries.mandate,
    });
    await apiJson(daemon.url, token, "POST", "/api/deliberations", {
      spaceId: "spc_burn",
      question: canaries.deliberation,
      chosenOption: "Option A",
      rationale: canaries.deliberation,
      flipConditions: [{ id: "fc_1", condition: "Latency exceeds 200ms" }],
    });
    await apiJson(daemon.url, token, "POST", "/api/commitments", {
      spaceId: "spc_burn",
      title: canaries.commitment,
    });
    await apiJson(daemon.url, token, "POST", "/api/runtime/turn", {
      spaceId: "spc_burn",
      conversationId: "conv_burn",
      prompt: canaries.chat,
    });

    // Seed surviving space B memory to prove surgical isolation
    await apiJson(daemon.url, token, "POST", "/api/memory", {
      scope: "space",
      spaceId: "spc_keep",
      layer: "L0",
      title: "Keep Me",
      content: "SURVIVING_SPACE_B_CANARY",
      evidenceQuote: "Keep intact",
    });

    // Non-vacuous control: verify plaintext canaries actually exist on disk BEFORE shred!
    assert.ok(dataDirContainsBytes(dataDir, canaries.memory).length > 0, "Control: memory canary must exist pre-shred");
    assert.ok(dataDirContainsBytes(dataDir, canaries.synthesis).length > 0, "Control: synthesis canary must exist pre-shred");
    assert.ok(dataDirContainsBytes(dataDir, canaries.chat).length > 0, "Control: chat canary must exist pre-shred");

    // Execute unified atomic shred via CLI `silan forget`
    const forgetRes = await runCli(["forget", cmpA, "--json"], { baseUrl: daemon.url, authToken: token, dataDir });
    assert.equal(forgetRes.exitCode, 0, forgetRes.stderr);
    const out = JSON.parse(forgetRes.stdout) as Record<string, unknown>;
    assert.equal(out.kekDestroyed, true);
    assert.equal(out.purgedMemoryEntries, 1);
    assert.equal(out.purgedSynthesisRows, 1);
    assert.equal(out.purgedTensionCards, 1);
    assert.equal(out.purgedDaemonMandates, 1);
    assert.equal(out.purgedDaemonDeliberations, 1);
    assert.equal(out.purgedDaemonCommitments, 1);
    assert.equal(out.purgedDaemonChatTurns, 1);

    // Checkpoint was selectively invalidated
    const cp = await apiJson(daemon.url, token, "GET", "/api/memory/checkpoints/conv_burn");
    assert.equal(cp.status, 200);
    assert.equal((cp.json.checkpoint as { valid: boolean; summaryText: string | null }).valid, false);
    assert.equal((cp.json.checkpoint as { valid: boolean; summaryText: string | null }).summaryText, null);

    // Byte-by-byte scan across ENTIRE dataDir (all .sqlite, -wal, -shm, secrets, etc.) -> ZERO canary bytes!
    for (const [label, canary] of Object.entries(canaries)) {
      const remaining = dataDirContainsBytes(dataDir, canary);
      assert.deepStrictEqual(
        remaining,
        [],
        `Post-shred plaintext leak for ${label} (${canary}) in files: ${remaining.join(", ")}`,
      );
    }

    // Surviving Space B memory is completely untouched
    const keepSearch = await apiJson(daemon.url, token, "POST", "/api/memory/search", {
      query: "SURVIVING_SPACE_B_CANARY",
      spaceId: "spc_keep",
    });
    assert.equal(keepSearch.status, 200);
    assert.equal((keepSearch.json.hits as unknown[]).length, 1);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("W4-4: Chat streaming + lightweight <1500t routing + secret paste 0-echo block + auto flip -> RevokedPreDispatch", async () => {
  const dataDir = makeTempDir("silan-w4-chat-");
  const mountDir = makeTempDir("silan-w4-mount-");
  const faux = fauxProvider({
    models: [{ id: "faux-chat-v1", reasoning: false, contextWindow: 128_000, maxTokens: 4096 }],
  });
  faux.setResponses([
    fauxAssistantMessage("Hi! Ready to help.", { stopReason: "stop" }),
    fauxAssistantMessage("Counter-evidence acknowledged; old deployment approval has been invalidated.", {
      stopReason: "stop",
    }),
  ]);
  const models = createModels();
  models.setProvider(faux.provider);
  const fauxModel = faux.getModel()!;

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models,
    defaultModel: { provider: fauxModel.provider, modelId: fauxModel.id },
  });

  try {
    const cliDeps = { baseUrl: daemon.url, authToken: daemon.authToken!, dataDir };
    await runCli(["space", "create", "Release Ops", "--id", "spc_rel", "--mount", mountDir, "--json"], cliDeps);
    fs.writeFileSync(path.join(mountDir, "release.md"), "Release checklist v1\n", "utf8");

    // 1. SituationFrame via CLI sees mounted folder file with 0 LLM calls and <= 1536 bytes
    const sit = await runCli(["situation", "--space", "spc_rel", "--json"], cliDeps);
    assert.equal(sit.exitCode, 0, sit.stderr);
    const sitJson = JSON.parse(sit.stdout) as { jsonBytes: number; frame: { recentFileChanges: Array<{ path: string }> } };
    assert.ok(sitJson.jsonBytes <= 1536);
    assert.ok(sitJson.frame.recentFileChanges.some((f) => f.path.includes("release.md")));

    // 2. Lightweight streaming chat turn via CLI (--stream)
    const streamChat = await runCli(["chat", "--space", "spc_rel", "hello", "--stream", "--json"], cliDeps);
    assert.equal(streamChat.exitCode, 0, streamChat.stderr);
    const chatJson = JSON.parse(streamChat.stdout) as {
      turnWeight: string;
      mode: string;
      replyText: string;
      toolSelection: { estimatedTokens: number; mountedToolNames: string[] };
    };
    assert.equal(chatJson.turnWeight, "lightweight");
    assert.equal(chatJson.mode, "model");
    assert.equal(chatJson.replyText, "Hi! Ready to help.");
    assert.ok(chatJson.toolSelection.estimatedTokens < 1500, `Expected <1500t, got ${chatJson.toolSelection.estimatedTokens}`);

    // 3. Accidental secret paste in chat -> blocked with ZERO echo!
    const leakedKey = "sk-proj-ACCIDENTAL_PASTE_TEST_KEY_9911223344";
    const pasteRes = await runCli(["chat", "--space", "spc_rel", "--stdin", "--json"], {
      ...cliDeps,
      stdin: `Here is my key ${leakedKey}, please configure it`,
    });
    assert.notEqual(pasteRes.exitCode, 0);
    assert.ok(pasteRes.stderr.includes("SecretPasteBlocked"));
    assert.equal(pasteRes.stdout.includes(leakedKey), false);
    assert.equal(pasteRes.stderr.includes(leakedKey), false);
    assert.deepStrictEqual(dataDirContainsBytes(dataDir, leakedKey), [], "Blocked secret must never touch SQLite/WAL");

    // 4. Deliberation + pending file approval -> counter-evidence in chat auto-advances Ring-0 epoch -> RevokedPreDispatch!
    const dlb = await runCli(
      [
        "deliberation",
        "create",
        "--id",
        "dlb_rel_1",
        "--space",
        "spc_rel",
        "--question",
        "Ship v2 to prod tonight?",
        "--chosen",
        "Ship tonight",
        "--rationale",
        "Error rate below 0.5%",
        "--flip-condition",
        "Error rate exceeds 2%",
        "--flip-pattern",
        "/error rate.{0,20}(?:[2-9]|\\d{2,})%/i",
        "--json",
      ],
      cliDeps,
    );
    assert.equal(dlb.exitCode, 0, dlb.stderr);

    // Stage & authorize an irreversible file write at epoch 1
    const target = path.join(mountDir, "prod-deploy.flag");
    const prepWrite = await runCli(
      [
        "file",
        "write",
        target,
        "--space",
        "spc_rel",
        "--effect-id",
        "eff_prod_flag",
        "--require-approval",
        "--content",
        "DEPLOY=true\n",
        "--json",
      ],
      cliDeps,
    );
    assert.equal(prepWrite.exitCode, 0, prepWrite.stderr);
    const approve = await runCli(["approve", "eff_prod_flag", "--json"], cliDeps);
    assert.equal(approve.exitCode, 0, approve.stderr);
    assert.equal(daemon.kernel.getAuthorityEpoch(), 1);

    // Send counter-evidence in chat -> deterministic Reflection Beat auto-flips Deliberation & bumps Ring-0 epoch!
    const flipChat = await runCli(
      ["chat", "--space", "spc_rel", "Alert: canary error rate reached 5% after rollout!", "--json"],
      cliDeps,
    );
    assert.equal(flipChat.exitCode, 0, flipChat.stderr);
    const flipJson = JSON.parse(flipChat.stdout) as {
      reflection: { triggeredFlips: unknown[]; previousEpoch: number; authorityEpoch: number };
    };
    assert.equal(flipJson.reflection.triggeredFlips.length, 1);
    assert.equal(flipJson.reflection.previousEpoch, 1);
    assert.equal(flipJson.reflection.authorityEpoch, 2);
    assert.equal(daemon.kernel.getAuthorityEpoch(), 2);

    // Dispatching the stale pre-authorized file write MUST fail closed with RevokedPreDispatch & 0 disk writes!
    const staleDispatch = await runCli(
      ["file", "dispatch", "eff_prod_flag", "--space", "spc_rel", "--content", "DEPLOY=true\n", "--json"],
      cliDeps,
    );
    assert.equal(staleDispatch.exitCode, 0, staleDispatch.stderr);
    const dispatchJson = JSON.parse(staleDispatch.stdout) as { state: string; outcomeDetail: string };
    assert.equal(dispatchJson.state, "Reconciled");
    assert.equal(dispatchJson.outcomeDetail, "RevokedPreDispatch");
    assert.equal(fs.existsSync(target), false, "Revoked effect must NEVER write target file");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});

test("W4-5: Red-team regression suite closing B1-B6 & key NB items (tension isolation, checkpoint ownership, provenance/suppression, split-delta SSE redaction, tombstoned shred)", async () => {
  const dataDir = makeTempDir("silan-w4-redteam-");
  const HUMAN_TOK = "human-rt-token";
  const AGENT_A_TOK = "agent-a-rt-token";
  const AGENT_B_TOK = "agent-b-rt-token";

  const splitVaultSecret = "DEPLOY_TOK_SPLIT_CHUNK_99887766";
  const faux = fauxProvider({
    provider: "faux-rt",
    tokenSize: { min: 2, max: 3 },
    models: [{ id: "faux-split-v1", reasoning: false, contextWindow: 128_000, maxTokens: 1024 }],
  });
  faux.setResponses([
    fauxAssistantMessage(`Streaming leaked secret ${splitVaultSecret} end.`, { stopReason: "stop" }),
    fauxAssistantMessage(`CLI stream leak ${splitVaultSecret} finish.`, { stopReason: "stop" }),
  ]);
  const models = createModels();
  models.setProvider(faux.provider);
  const fauxModel = faux.getModel()!;

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models,
    defaultModel: { provider: fauxModel.provider, modelId: fauxModel.id },
    authenticator: (req) => {
      const tok = req.authorization?.replace(/^Bearer\s+/i, "").trim();
      if (tok === HUMAN_TOK) return { ok: true, principal: "human", isHuman: true };
      if (tok === AGENT_A_TOK) return { ok: true, principal: "agent-a", isHuman: false, spaceId: "spc_a" };
      if (tok === AGENT_B_TOK) return { ok: true, principal: "agent-b", isHuman: false, spaceId: "spc_b" };
      return { ok: false, reason: "InvalidToken" };
    },
  });

  try {
    const spA = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", {
      id: "spc_a",
      name: "CANARY_SPACE_NAME_B6_1122",
      tags: ["canary-space-tag-b6-3344"],
      description: "CANARY_SPACE_DESC_B6_5566",
    });
    assert.equal(spA.status, 201);
    const cmpA = (spA.json.space as { compartmentId: string }).compartmentId;
    const spB = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", {
      id: "spc_b",
      name: "Space B",
    });
    assert.equal(spB.status, 201);

    // --- B1 & B2: TensionCard cross-space ID masking, server-generated IDs, no overwrite, canonical skeleton ---
    const extARejectClientId = await apiJson(daemon.url, AGENT_A_TOK, "POST", "/api/spaces/spc_a/tensions/extract", {
      candidates: [
        {
          id: "tcd_client_chosen_attack",
          predicate: "bottleneck_shift_after_optimization",
          anchor: "CONFIDENTIAL_ANCHOR_NIGHTJAR",
          evidenceQuote: "CONFIDENTIAL_QUOTE_NIGHTJAR",
        },
      ],
    });
    assert.equal(extARejectClientId.status, 400, "Client-chosen TensionCard id must be rejected by strict schema");

    const extA = await apiJson(daemon.url, AGENT_A_TOK, "POST", "/api/spaces/spc_a/tensions/extract", {
      candidates: [
        {
          predicate: "bottleneck_shift_after_optimization",
          anchor: "CONFIDENTIAL_ANCHOR_NIGHTJAR",
          evidenceQuote: "CONFIDENTIAL_QUOTE_NIGHTJAR",
          deNounedSkeleton: "Project Nightjar acquisition of Globex closes Friday",
        },
      ],
    });
    assert.equal(extA.status, 201);
    const createdCards = extA.json.cards as Array<{ id: string; deNounedSkeleton: string }>;
    assert.equal(createdCards.length, 1);
    assert.ok(createdCards[0].id.startsWith("tc_"), "Server must generate TensionCard id");
    assert.equal(
      createdCards[0].deNounedSkeleton.includes("Nightjar"),
      false,
      "Non-unrestricted caller skeleton must be canonicalized on write",
    );

    // Even if unrestricted human writes a custom skeleton, cross-space retrieve MUST redact id AND swap canonical skeleton!
    const extAHuman = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces/spc_a/tensions/extract", {
      candidates: [
        {
          predicate: "privacy_vs_utility",
          anchor: "SECRET_ANCHOR_GLOBEX",
          evidenceQuote: "SECRET_QUOTE_GLOBEX",
          deNounedSkeleton: "Globex merger confidential prose that must never cross spaces",
        },
      ],
    });
    assert.equal(extAHuman.status, 201);
    const humanCardId = (extAHuman.json.cards as Array<{ id: string }>)[0].id;

    const crossRetB = await apiJson(daemon.url, AGENT_B_TOK, "POST", "/api/spaces/spc_b/tensions/retrieve", {
      predicate: "privacy_vs_utility",
      crossSpace: true,
    });
    assert.equal(crossRetB.status, 200);
    const hitsB = crossRetB.json.hits as Array<{ card: { id: string; deNounedSkeleton: string; spaceId: string } }>;
    assert.equal(hitsB.length, 1);
    assert.equal(hitsB[0].card.id, "[REDACTED_CROSS_SPACE_ID]");
    assert.equal(hitsB[0].card.spaceId, "[REDACTED_CROSS_SPACE]");
    assert.equal(JSON.stringify(crossRetB.json).includes(humanCardId), false);
    assert.equal(JSON.stringify(crossRetB.json).includes("Globex"), false);

    // Store-level direct saveCard guard against cross-space ID collision
    assert.throws(
      () =>
        daemon.tensionStore.saveCard({
          id: humanCardId,
          spaceId: "spc_b",
          compartmentId: "cmp_spc_b",
          predicate: "privacy_vs_utility",
          anchor: "hijack attempt",
          deNounedSkeleton: "Attempting to overwrite another space card",
          evidenceQuote: "hijack quote",
        }),
      /CrossSpaceTensionOverwriteDenied/,
    );

    // --- B3: Cross-space conversation checkpoint hijack blocked & touchedCompartments rejected ---
    const cpA = await apiJson(daemon.url, AGENT_A_TOK, "POST", "/api/memory/checkpoints", {
      conversationId: "conv_shared_attack",
      spaceId: "spc_a",
      summaryText: "Space A private checkpoint summary",
    });
    assert.equal(cpA.status, 201);
    const cpClientCompartments = await apiJson(daemon.url, AGENT_B_TOK, "POST", "/api/memory/checkpoints", {
      conversationId: "conv_b_only",
      spaceId: "spc_b",
      summaryText: "Trying to spoof touchedCompartments",
      touchedCompartments: [cmpA],
    });
    assert.equal(cpClientCompartments.status, 400, "Client-supplied touchedCompartments must be rejected");
    const cpHijack = await apiJson(daemon.url, AGENT_B_TOK, "POST", "/api/memory/checkpoints", {
      conversationId: "conv_shared_attack",
      spaceId: "spc_b",
      summaryText: "Space B hijack summary",
    });
    assert.equal(cpHijack.status, 403);
    assert.ok(String(cpHijack.json.error).includes("CrossSpaceCheckpointDenied"));
    assert.equal(JSON.stringify(cpHijack.json).includes(cmpA), false);

    // --- B4: Provenance forgery blocked on Ring-0 & memory; suppressions block all non-human provenances + invisible chars; no oracle ---
    const agentRec = await apiJson(daemon.url, AGENT_A_TOK, "POST", `/api/compartments/${cmpA}/records`, {
      id: "rec_agent_prov_1",
      plaintext: "agent submitted record",
    });
    assert.equal(agentRec.status, 201);
    const kDb = new DatabaseSync(daemon.kernel.dbPath, { readOnly: true });
    try {
      const row = kDb.prepare(`SELECT provenance FROM records WHERE id = ?`).get("rec_agent_prov_1") as
        | { provenance: string }
        | undefined;
      assert.equal(row?.provenance, "claimed");
    } finally {
      kDb.close();
    }

    const supA = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory/suppress", {
      scope: "space",
      spaceId: "spc_a",
      topicPattern: "nightjar",
      reason: "Human suppressed confidential topic",
    });
    assert.equal(supA.status, 201);

    // Agent cannot claim verified or stated provenance
    const agentVerified = await apiJson(daemon.url, AGENT_A_TOK, "POST", "/api/memory", {
      scope: "space",
      spaceId: "spc_a",
      layer: "L0",
      provenance: "verified",
      title: "Fake verified",
      content: "nightjar project detail",
      evidenceQuote: "fake",
    });
    assert.equal(agentVerified.status, 403);

    // Agent claimed provenance is blocked by default suppression (uniform 409, no topicPattern/id oracle)
    const agentClaimed = await apiJson(daemon.url, AGENT_A_TOK, "POST", "/api/memory", {
      scope: "space",
      spaceId: "spc_a",
      layer: "L0",
      provenance: "claimed",
      title: "Claimed nightjar",
      content: "n\uFE00i\u3164ghtjar detail",
      evidenceQuote: "ev",
    });
    assert.equal(agentClaimed.status, 409);
    assert.equal(agentClaimed.json.error, "MemorySuppressed");
    assert.equal(agentClaimed.json.suppressionId, undefined);
    assert.equal(agentClaimed.json.topicPattern, undefined);

    // --- NB-1 & NB-11: Non-human mandate rejected; pre-triggered deliberation rejected ---
    const agentMandate = await apiJson(daemon.url, AGENT_A_TOK, "POST", "/api/mandates", {
      spaceId: "spc_a",
      title: "Rogue mandate",
      statement: "Auto-approve everything",
    });
    assert.equal(agentMandate.status, 403);

    const preTriggeredDlb = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/deliberations", {
      spaceId: "spc_a",
      question: "Ship?",
      chosen: "Yes",
      rationale: "Ok",
      flipConditions: [{ id: "fc_bad", condition: "Latency > 1s", triggered: true }],
    });
    assert.equal(preTriggeredDlb.status, 400);

    // --- B5: Split-delta SSE redaction + commitment secret scan ---
    const secRes = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/secrets", {
      name: "DEPLOY_TOKEN",
      spaceId: "spc_a",
      kind: "token",
      value: splitVaultSecret,
    });
    assert.equal(secRes.status, 201);

    // Commitments block accidental secret paste (400, 0 echo)
    const badCommit = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/commitments", {
      spaceId: "spc_a",
      title: `Rotate ${splitVaultSecret}`,
    });
    assert.equal(badCommit.status, 400);
    assert.equal(JSON.stringify(badCommit.json).includes(splitVaultSecret), false);

    // Raw HTTP SSE stream with 2-3 char faux deltas MUST NOT leak splitVaultSecret across concatenated deltas!
    const sseRes = await fetch(`${daemon.url}/api/runtime/turn`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${HUMAN_TOK}`,
        "content-type": "application/json",
        accept: "text/event-stream",
      },
      body: JSON.stringify({ spaceId: "spc_a", prompt: "hello", stream: true }),
    });
    assert.equal(sseRes.status, 200);
    const sseRaw = await sseRes.text();
    let concatDeltas = "";
    for (const block of sseRaw.split("\n\n")) {
      if (!block.includes("event: text_delta")) continue;
      const dataLine = block.split("\n").find((l) => l.startsWith("data:"));
      if (!dataLine) continue;
      const payload = JSON.parse(dataLine.slice(5).trim()) as { delta?: string };
      concatDeltas += payload.delta ?? "";
    }
    assert.equal(concatDeltas.includes(splitVaultSecret), false, "Split SSE text_deltas leaked vault secret!");
    assert.ok(concatDeltas.includes("[REDACTED:DEPLOY_TOKEN]"), `Expected redacted marker, got: ${concatDeltas}`);

    // CLI `chat --stream` (non-JSON text output) also redacts split deltas cleanly!
    const cliStream = await runCli(["chat", "--space", "spc_a", "hello again", "--stream"], {
      baseUrl: daemon.url,
      authToken: HUMAN_TOK,
      dataDir,
    });
    assert.equal(cliStream.exitCode, 0, cliStream.stderr);
    assert.equal(cliStream.stdout.includes(splitVaultSecret), false);
    assert.ok(cliStream.stdout.includes("[REDACTED:DEPLOY_TOKEN]"));

    // --- B6: Shred tombstones Space name/tags/desc/mountedFolders with 0 canary bytes remaining ---
    const shredA = await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/compartments/${cmpA}/shred`);
    assert.equal(shredA.status, 200);
    assert.equal(shredA.json.kekDestroyed, true);

    const postGetA = await apiJson(daemon.url, HUMAN_TOK, "GET", "/api/spaces/spc_a");
    assert.equal(postGetA.status, 200);
    const spaceAfter = postGetA.json.space as { name: string; tags: string[]; mountedFolders: string[]; status: string };
    assert.equal(spaceAfter.name, "[shredded]");
    assert.deepStrictEqual(spaceAfter.tags, []);
    assert.deepStrictEqual(spaceAfter.mountedFolders, []);
    assert.equal(spaceAfter.status, "dropped");

    for (const canary of ["CANARY_SPACE_NAME_B6_1122", "canary-space-tag-b6-3344", "CANARY_SPACE_DESC_B6_5566"]) {
      assert.deepStrictEqual(
        dataDirContainsBytes(dataDir, canary),
        [],
        `Space metadata canary '${canary}' leaked after shred!`,
      );
    }

    // --- NB-9: DELETE /api/spaces/:id routes through shred (destroys KEK & cleans projections) ---
    const delB = await apiJson(daemon.url, HUMAN_TOK, "DELETE", "/api/spaces/spc_b");
    assert.equal(delB.status, 200);
    assert.equal((delB.json.shred as { kekDestroyed: boolean }).kekDestroyed, true);
    assert.throws(() => daemon.kernel.getActiveKekBuffer("cmp_spc_b"), /KekUnavailable/);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("W4-6: Red-team R2 regression suite closing R2-B1..B4 & R2-NB-3..6 (zero word oracle, checkpoint poison immunity, preimage/secret shred, hold-safe space delete)", async () => {
  const dataDir = makeTempDir("silan-w4-rt2-");
  const mountA = makeTempDir("silan-w4-rt2-mount-");
  const HUMAN_TOK = "human-rt2-token";
  const AGENT_A_TOK = "agent-a-rt2-token";
  const AGENT_B_TOK = "agent-b-rt2-token";

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    authenticator: (req) => {
      const tok = req.authorization?.replace(/^Bearer\s+/i, "").trim();
      if (tok === HUMAN_TOK) return { ok: true, principal: "human", isHuman: true };
      if (tok === AGENT_A_TOK) return { ok: true, principal: "agent-a", isHuman: false, spaceId: "spc_a" };
      if (tok === AGENT_B_TOK) return { ok: true, principal: "agent-b", isHuman: false, spaceId: "spc_b" };
      return { ok: false, reason: "InvalidToken" };
    },
  });

  try {
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", {
      id: "spc_a",
      name: "Space A",
      mountedFolders: [mountA],
    });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id: "spc_b", name: "Space B" });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id: "spc_hold", name: "Held Space" });

    // --- R2-B1: Zero sharedKeywords & zero score oracle on cross-space TensionCards ---
    const extA = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces/spc_a/tensions/extract", {
      candidates: [
        {
          predicate: "privacy_vs_utility",
          anchor: "GLOBEX_ANCHOR",
          evidenceQuote: "GLOBEX_QUOTE",
          deNounedSkeleton: "Globex zanzibar merger kumquat confidential privacy utility tradeoff.",
        },
      ],
    });
    assert.equal(extA.status, 201);

    const probeReal = await apiJson(daemon.url, AGENT_B_TOK, "POST", "/api/spaces/spc_b/tensions/retrieve", {
      predicate: "privacy_vs_utility",
      text: "zanzibar kumquat globex merger confidential",
      crossSpace: true,
    });
    const probeDecoy = await apiJson(daemon.url, AGENT_B_TOK, "POST", "/api/spaces/spc_b/tensions/retrieve", {
      predicate: "privacy_vs_utility",
      text: "walrus pineapple ocelot unrelated",
      crossSpace: true,
    });
    assert.equal(probeReal.status, 200);
    assert.equal(probeDecoy.status, 200);
    const hitsReal = probeReal.json.hits as Array<{ score: number; sharedKeywords: string[]; card: { createdAtMs: number } }>;
    const hitsDecoy = probeDecoy.json.hits as Array<{ score: number; sharedKeywords: string[] }>;
    assert.equal(hitsReal.length, 1);
    assert.deepStrictEqual(hitsReal[0].sharedKeywords, [], "Cross-space hit must NOT leak sharedKeywords");
    assert.equal(hitsReal[0].card.createdAtMs, 0, "Cross-space hit must mask createdAtMs");
    assert.equal(hitsReal[0].score, hitsDecoy[0].score, "Cross-space score must not leak foreign skeleton words");
    for (const secretWord of ["zanzibar", "kumquat", "globex", "merger"]) {
      assert.equal(JSON.stringify(probeReal.json).toLowerCase().includes(secretWord), false);
    }

    // Same zero-oracle guarantee through /api/runtime/turn (includeTensions: true)
    const turnProbe = await apiJson(daemon.url, AGENT_B_TOK, "POST", "/api/runtime/turn", {
      spaceId: "spc_b",
      prompt: "Privacy and telemetry retention vs diagnostic accuracy for zanzibar kumquat globex",
      includeTensions: true,
    });
    assert.equal(turnProbe.status, 200);
    const turnHits = (turnProbe.json.tensionHits ?? []) as Array<{ sharedKeywords: string[] }>;
    for (const th of turnHits) {
      assert.deepStrictEqual(th.sharedKeywords, []);
    }

    // --- R2-B2 & R2-NB-5: Cross-space conversation checkpoint link poisoning blocked (post- & pre-checkpoint) ---
    const cpA1 = await apiJson(daemon.url, AGENT_A_TOK, "POST", "/api/memory/checkpoints", {
      conversationId: "conv_a_private",
      spaceId: "spc_a",
      summaryText: "Space A private checkpoint that B must not destroy",
    });
    assert.equal(cpA1.status, 201);

    // Foreign checkpoint GET returns uniform 404 (no 403 existence oracle)
    const foreignCpGet = await apiJson(daemon.url, AGENT_B_TOK, "GET", "/api/memory/checkpoints/conv_a_private");
    assert.equal(foreignCpGet.status, 404);

    // Agent B tries post-checkpoint poisoning via memory write + search with A's conversationId
    const poisonWrite1 = await apiJson(daemon.url, AGENT_B_TOK, "POST", "/api/memory", {
      scope: "conversation",
      spaceId: "spc_b",
      conversationId: "conv_a_private",
      layer: "L1",
      provenance: "inferred",
      title: "B poison write",
      content: "Poison link attempt",
      evidenceQuote: "poison",
    });
    assert.equal(poisonWrite1.status, 201);
    await apiJson(daemon.url, AGENT_B_TOK, "POST", "/api/memory/search", {
      spaceId: "spc_b",
      conversationId: "conv_a_private",
      query: "Poison",
    });

    // Agent B ALSO tries pre-checkpoint poisoning BEFORE A creates conv_a_pre
    await apiJson(daemon.url, AGENT_B_TOK, "POST", "/api/memory", {
      scope: "conversation",
      spaceId: "spc_b",
      conversationId: "conv_a_pre",
      layer: "L1",
      provenance: "inferred",
      title: "B pre-poison",
      content: "Pre-checkpoint poison attempt",
      evidenceQuote: "pre-poison",
    });
    const cpA2 = await apiJson(daemon.url, AGENT_A_TOK, "POST", "/api/memory/checkpoints", {
      conversationId: "conv_a_pre",
      spaceId: "spc_a",
      summaryText: "Space A pre-poison-immune checkpoint",
    });
    assert.equal(cpA2.status, 201);

    // Verify neither A checkpoint contains cmp_spc_b
    const checkA1Before = await apiJson(daemon.url, AGENT_A_TOK, "GET", "/api/memory/checkpoints/conv_a_private");
    const checkA2Before = await apiJson(daemon.url, AGENT_A_TOK, "GET", "/api/memory/checkpoints/conv_a_pre");
    assert.equal(
      (checkA1Before.json.checkpoint as { touchedCompartments: string[] }).touchedCompartments.includes("cmp_spc_b"),
      false,
    );
    assert.equal(
      (checkA2Before.json.checkpoint as { touchedCompartments: string[] }).touchedCompartments.includes("cmp_spc_b"),
      false,
    );

    // Deleting Space B MUST NOT invalidate either of Space A's checkpoints!
    const delB = await apiJson(daemon.url, HUMAN_TOK, "DELETE", "/api/spaces/spc_b");
    assert.equal(delB.status, 200);
    const checkA1After = await apiJson(daemon.url, AGENT_A_TOK, "GET", "/api/memory/checkpoints/conv_a_private");
    const checkA2After = await apiJson(daemon.url, AGENT_A_TOK, "GET", "/api/memory/checkpoints/conv_a_pre");
    assert.equal((checkA1After.json.checkpoint as { valid: boolean }).valid, true);
    assert.equal((checkA1After.json.checkpoint as { summaryText: string }).summaryText, "Space A private checkpoint that B must not destroy");
    assert.equal((checkA2After.json.checkpoint as { valid: boolean }).valid, true);
    assert.equal((checkA2After.json.checkpoint as { summaryText: string }).summaryText, "Space A pre-poison-immune checkpoint");

    // --- R2-NB-3 & R2-NB-4: Combining diacritics & Mongolian variation selector suppressed; agent cannot list suppressions ---
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory/suppress", {
      scope: "space",
      spaceId: "spc_a",
      topicPattern: "nightjar",
      reason: "Suppress topic",
    });
    assert.equal((await apiJson(daemon.url, AGENT_A_TOK, "GET", "/api/memory/suppressions")).status, 403);
    for (const bypassText of ["n\u0308ightjar secret", "n\u180Bightjar secret", "n\u180Dightjar secret"]) {
      const supHit = await apiJson(daemon.url, AGENT_A_TOK, "POST", "/api/memory", {
        scope: "space",
        spaceId: "spc_a",
        layer: "L1",
        provenance: "inferred",
        title: "Bypass attempt",
        content: bypassText,
        evidenceQuote: "ev",
      });
      assert.equal(supHit.status, 409, `Expected suppression 409 for '${bypassText}'`);
    }

    // --- R2-B3 & R2-NB-6: Shred wipes preimages/*.preimage.json AND revokes/deletes space-scoped vault secrets ---
    const secretFilePath = path.join(mountA, "canary-preimage-path-7788.txt");
    fs.writeFileSync(secretFilePath, "seed\n", "utf8");
    const fw = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces/spc_a/files/write", {
      path: secretFilePath,
      content: "updated\n",
      effectId: "eff_rt2_preimg",
    });
    assert.equal(fw.status, 200);
    const spaceSecretVal = "SPACE_SCOPED_VAULT_CANARY_445566";
    const secA = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/secrets", {
      name: "SPACE_A_API_KEY",
      spaceId: "spc_a",
      kind: "api_key",
      value: spaceSecretVal,
    });
    assert.equal(secA.status, 201);

    const shredA = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/compartments/cmp_spc_a/shred");
    assert.equal(shredA.status, 200);
    assert.equal(shredA.json.kekDestroyed, true);
    assert.ok(Number(shredA.json.purgedPreimageFiles) >= 1, "Preimage file must be securely deleted on shred");
    assert.equal(Number(shredA.json.revokedSpaceSecrets), 1, "Space-scoped vault secret must be revoked on shred");

    // 0 bytes of preimage path in preimages/ and 0 bytes of space secret anywhere in dataDir!
    const preimagesDir = path.join(dataDir, "preimages");
    assert.deepStrictEqual(dataDirContainsBytes(preimagesDir, "canary-preimage-path-7788.txt"), []);
    assert.deepStrictEqual(dataDirContainsBytes(dataDir, spaceSecretVal), []);

    // Space secret is NOT listed as active anymore
    const activeSecretsA = await apiJson(daemon.url, HUMAN_TOK, "GET", "/api/secrets?spaceId=spc_a");
    assert.deepStrictEqual(activeSecretsA.json.secrets, []);

    // --- R2-B4: DELETE /api/spaces/:id under Ring-0 legal hold refuses with 409 and ZERO side effects ---
    const recHold = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/compartments/cmp_spc_hold/records", {
      id: "rec_legal_hold_1",
      plaintext: "LEGALLY_HELD_DOCUMENT",
      sensitive: true,
    });
    assert.equal(recHold.status, 201);
    daemon.kernel.placeHold("hold_rt2_1", "rec_legal_hold_1", "litigation");

    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
      scope: "space",
      spaceId: "spc_hold",
      layer: "L0",
      title: "Held Space Memory",
      content: "HELD_SPACE_MEMORY_SURVIVES",
      evidenceQuote: "held",
    });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/commitments", {
      spaceId: "spc_hold",
      title: "Held Commitment Survives",
    });
    const createHeldMan = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/mandates", {
      spaceId: "spc_hold",
      title: "Held Mandate",
      statement: "Held Mandate Survives",
    });
    assert.equal(createHeldMan.status, 201);

    const delHeld = await apiJson(daemon.url, HUMAN_TOK, "DELETE", "/api/spaces/spc_hold");
    assert.equal(delHeld.status, 409);
    assert.equal(delHeld.json.error, "SpaceHasActiveLegalHold");

    // Verify ZERO data loss while hold is active!
    const heldSpaceAfter = await apiJson(daemon.url, HUMAN_TOK, "GET", "/api/spaces/spc_hold");
    assert.equal((heldSpaceAfter.json.space as { name: string; status: string }).name, "Held Space");
    assert.equal((heldSpaceAfter.json.space as { status: string }).status, "active");
    const heldMem = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory/search", {
      spaceId: "spc_hold",
      query: "HELD_SPACE_MEMORY_SURVIVES",
    });
    assert.equal((heldMem.json.hits as unknown[]).length, 1);
    const heldCom = await apiJson(daemon.url, HUMAN_TOK, "GET", "/api/commitments?spaceId=spc_hold");
    assert.equal((heldCom.json.commitments as unknown[]).length, 1);
    const heldMan = await apiJson(daemon.url, HUMAN_TOK, "GET", "/api/mandates?spaceId=spc_hold");
    assert.equal((heldMan.json.mandates as unknown[]).length, 1);

    // Release hold -> DELETE now succeeds cleanly!
    daemon.kernel.releaseHold("hold_rt2_1");
    const delAfterRelease = await apiJson(daemon.url, HUMAN_TOK, "DELETE", "/api/spaces/spc_hold");
    assert.equal(delAfterRelease.status, 200);
    assert.equal((delAfterRelease.json.shred as { kekDestroyed: boolean }).kekDestroyed, true);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountA, { recursive: true, force: true });
  }
});
