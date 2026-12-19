import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { promisify } from "node:util";
import { createModels, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { runCli } from "../apps/cli/src/index.ts";
import { createDaemon } from "../apps/daemon/src/index.ts";
import {
  IME_PAIRING_GRANT_TYPE,
  IME_REFRESH_GRANT_TYPE,
} from "../packages/contracts/src/index.ts";
import { PlainFolderPort } from "../packages/ports/src/fs/index.ts";
import { createDpopProof } from "../packages/ports/src/ime/index.ts";
import { createModelPort } from "../packages/ports/src/model/index.ts";

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const CLI_BIN = path.join(ROOT, "apps", "cli", "src", "bin.ts");

const ADMIN_TOK = "v03-w3-admin-human-token-0123456789";
const SPACE_A_HUMAN_TOK = "v03-w3-space-a-human-token-0123456789";
const SPACE_A_AGENT_TOK = "v03-w3-space-a-agent-token-0123456789";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeMultiPrincipalAuth(spaceAId: string) {
  return ({ authorization }: { authorization?: string }) => {
    const raw = authorization?.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
    if (raw === ADMIN_TOK) return { ok: true, principal: "admin-human", isHuman: true };
    if (raw === SPACE_A_HUMAN_TOK) return { ok: true, principal: "space-a-human", isHuman: true, spaceId: spaceAId };
    if (raw === SPACE_A_AGENT_TOK) return { ok: true, principal: "space-a-agent", isHuman: false, spaceId: spaceAId };
    return { ok: false };
  };
}

async function apiJson(
  baseUrl: string,
  token: string | null,
  method: string,
  pathname: string,
  body?: unknown,
  extraHeaders?: Record<string, string>,
): Promise<{ status: number; json: Record<string, unknown>; text: string; headers: Headers }> {
  const headers: Record<string, string> = { ...(extraHeaders ?? {}) };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json, text, headers: res.headers };
}

function walkAllFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const st = fs.lstatSync(full);
    if (st.isDirectory()) walkAllFiles(full, out);
    else if (st.isFile()) out.push(full);
  }
  return out;
}

function scanDirForUtf8Marker(dir: string, marker: string): string[] {
  const needle = Buffer.from(marker, "utf8");
  const hits: string[] = [];
  for (const file of walkAllFiles(dir)) {
    const buf = fs.readFileSync(file);
    if (buf.includes(needle)) hits.push(path.relative(dir, file));
  }
  return hits;
}

test("V03-W3-1: Living Notes HTTP & CLI — server-derived authorship, anti-forgery, 409 diff, human protection, Markdown & sections", async () => {
  const dataDir = makeTempDir("silan-v03-w3-notes-");
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    authenticator: makeMultiPrincipalAuth("spc_notes"),
  });

  try {
    const health = await apiJson(daemon.url, null, "GET", "/health");
    assert.equal(health.status, 200);
    assert.equal(health.json.version, "0.4.0-waveB-backend");

    const spRes = await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces", {
      id: "spc_notes",
      name: "Living Notes Space",
    });
    assert.equal(spRes.status, 201);

    // 1. Agent attempting to forge author:"user" is blocked with 403
    const forgeCreate = await apiJson(daemon.url, SPACE_A_AGENT_TOK, "POST", "/api/spaces/spc_notes/notes", {
      title: "Forged",
      author: "user",
      blocks: [{ kind: "paragraph", content: "Attempted forgery" }],
    });
    assert.equal(forgeCreate.status, 403);

    const forgeNested = await apiJson(daemon.url, SPACE_A_AGENT_TOK, "POST", "/api/spaces/spc_notes/notes", {
      title: "Forged Nested",
      blocks: [{ kind: "paragraph", content: "Attempted nested", author: "user" }],
    });
    assert.equal(forgeNested.status, 403);

    // 2. Human creates note with sections via Markdown
    const created = await apiJson(daemon.url, SPACE_A_HUMAN_TOK, "POST", "/api/spaces/spc_notes/notes", {
      id: "note_spec",
      title: "Architecture Spec",
      markdown: "# Overview\n\nHuman invariant paragraph.\n\n## Budget\n\nTarget cap is 100 USD.",
    });
    assert.equal(created.status, 201);
    const note = created.json.note as {
      id: string;
      revision: number;
      blocks: Array<{ id: string; author: string; content: string }>;
      sections: Array<{ id: string; title: string }>;
    };
    assert.equal(note.revision, 1);
    assert.ok(note.blocks.every((b) => b.author === "user"));
    assert.ok(note.sections.length >= 2);
    const humanBlockId = note.blocks[1].id;

    // 3. Agent tries to overwrite human block -> 403 HumanBlockProtectedError
    const overwriteHuman = await apiJson(daemon.url, SPACE_A_AGENT_TOK, "POST", "/api/spaces/spc_notes/notes/note_spec/edits", {
      baseRevision: 1,
      operations: [{ op: "update", blockId: humanBlockId, content: "Silently overwritten" }],
    });
    assert.equal(overwriteHuman.status, 403);
    assert.equal(overwriteHuman.json.code, "human_block_protected");

    // 4. Agent appends side-by-side silan block cleanly (author derived as "silan")
    const agentAppend = await apiJson(daemon.url, SPACE_A_AGENT_TOK, "POST", "/api/spaces/spc_notes/notes/note_spec/edits", {
      baseRevision: 1,
      operations: [{ op: "insert", afterBlockId: humanBlockId, kind: "paragraph", content: "Silan draft annotation" }],
    });
    assert.equal(agentAppend.status, 200);
    const noteV2 = agentAppend.json.note as {
      revision: number;
      blocks: Array<{ id: string; author: string; content: string }>;
    };
    assert.equal(noteV2.revision, 2);
    const silanBlk = noteV2.blocks.find((b) => b.content === "Silan draft annotation");
    assert.equal(silanBlk?.author, "silan");

    // 5. Stale baseRevision=1 edit -> 409 Conflict with diff
    const staleEdit = await apiJson(daemon.url, SPACE_A_HUMAN_TOK, "POST", "/api/spaces/spc_notes/notes/note_spec/edits", {
      baseRevision: 1,
      operations: [{ op: "update", blockId: humanBlockId, content: "Stale human update" }],
    });
    assert.equal(staleEdit.status, 409);
    assert.equal(staleEdit.json.code, "revision_conflict");
    assert.equal(staleEdit.json.expectedRevision, 1);
    assert.equal(staleEdit.json.actualRevision, 2);
    assert.ok(Array.isArray(staleEdit.json.conflicts) && staleEdit.json.conflicts.length > 0);

    // 6. CLI `silan note sections`, `silan note export-md`, `silan note import-md`
    const secCli = await runCli(["note", "sections", "note_spec", "--space", "spc_notes", "--json"], {
      baseUrl: daemon.url,
      authToken: ADMIN_TOK,
    });
    assert.equal(secCli.exitCode, 0, secCli.stderr);
    const secData = JSON.parse(secCli.stdout) as { sections: Array<{ id: string; title: string }> };
    assert.ok(secData.sections.length >= 2);

    const readSec = await apiJson(
      daemon.url,
      ADMIN_TOK,
      "GET",
      `/api/spaces/spc_notes/notes/note_spec/sections/${encodeURIComponent(secData.sections[1].id)}`,
    );
    assert.equal(readSec.status, 200);
    assert.ok(String(readSec.json.markdown).includes("Target cap is 100 USD"));

    const expCli = await runCli(["note", "export-md", "note_spec", "--space", "spc_notes", "--json"], {
      baseUrl: daemon.url,
      authToken: ADMIN_TOK,
    });
    assert.equal(expCli.exitCode, 0, expCli.stderr);
    const exportedMd = (JSON.parse(expCli.stdout) as { markdown: string }).markdown;
    assert.ok(exportedMd.includes("Human invariant paragraph"));
    assert.ok(exportedMd.includes("Silan draft annotation"));

    const impCli = await runCli(
      [
        "note",
        "import-md",
        "note_spec",
        "--space",
        "spc_notes",
        "--base-revision",
        "2",
        "--markdown",
        `${exportedMd}\n\nAppended via Markdown import.`,
        "--json",
      ],
      { baseUrl: daemon.url, authToken: ADMIN_TOK },
    );
    assert.equal(impCli.exitCode, 0, impCli.stderr);
    const noteV3 = (JSON.parse(impCli.stdout) as { note: { revision: number } }).note;
    assert.equal(noteV3.revision, 3);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("V03-W3-2: Consolidation+Undo, Global Search isolation/redaction, Commitments, Margin Notes, Preference Samples, Reflection, Icebreaker & Playbook", async () => {
  const dataDir = makeTempDir("silan-v03-w3-daily-");
  const mountDir = makeTempDir("silan-v03-w3-mount-");
  fs.writeFileSync(path.join(mountDir, "README.md"), "# Q4 Launch Plan\nBudget target is $500.\n");
  fs.writeFileSync(path.join(mountDir, "report_v1.md"), "Revenue: 100\nCost: 40\nTotal: 150\n");
  fs.writeFileSync(path.join(mountDir, "report_final.md"), "Revenue: 100\nCost: 40\nTotal: 160\n");
  fs.writeFileSync(path.join(mountDir, "numbers.csv"), "Metric,Amount\nRevenue,100\nCost,40\nTotal,150\n");

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    authenticator: makeMultiPrincipalAuth("spc_alpha"),
  });

  try {
    await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces", {
      id: "spc_alpha",
      name: "Alpha Workspace",
      mountedFolders: [mountDir],
    });
    await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces", {
      id: "spc_beta",
      name: "Beta Confidential",
    });

    // 1. Seed conflicting L2 memories + long L2 memory for consolidation
    await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/memory", {
      scope: "space",
      spaceId: "spc_alpha",
      layer: "L2",
      title: "Launch Quota",
      content: "Project launch quota is 100 units per week for initial rollout.",
      evidenceQuote: "launch quota 100",
    });
    await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/memory", {
      scope: "space",
      spaceId: "spc_alpha",
      layer: "L2",
      title: "Launch Quota",
      content: "Project launch quota is 250 units per week for initial rollout.",
      evidenceQuote: "launch quota 250",
    });
    const longBody =
      "Detailed architecture analysis for Phoenix migration. ".repeat(10) +
      "Key deadline is Friday and budget cap must never exceed $500.";
    await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/memory", {
      scope: "space",
      spaceId: "spc_alpha",
      layer: "L2",
      title: "Phoenix Migration Long Note",
      content: longBody,
      evidenceQuote: "Phoenix migration",
    });

    const consRes = await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/memory/consolidate", {
      spaceId: "spc_alpha",
      budget: { maxCostUsd: 0.1, dailyCostCapUsd: 0.5, maxItemsPerRun: 20, summaryMinLength: 120 },
    });
    assert.equal(consRes.status, 200);
    const batch = consRes.json.batch as { batchId: string; summarizedCount: number; conflictCandidateCount: number };
    assert.equal(batch.summarizedCount, 1);
    assert.equal(batch.conflictCandidateCount, 1);

    const conflictsRes = await apiJson(daemon.url, ADMIN_TOK, "GET", "/api/memory/conflicts?spaceId=spc_alpha");
    assert.equal(conflictsRes.status, 200);
    assert.equal((conflictsRes.json.conflicts as unknown[]).length, 1);

    const undoRes = await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/memory/consolidate/${batch.batchId}/undo`);
    assert.equal(undoRes.status, 200);
    assert.equal((undoRes.json.restoredEntryIds as string[]).length, 1);

    // 2. Global Search across Note + Memory + Commitment + Deliberation + cross-space redaction
    await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces/spc_alpha/notes", {
      id: "note_alpha_search",
      title: "Orion Launch Checklist",
      markdown: "# Orion\n\nVerify Orion telemetry latency under 200ms.",
    });
    await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces/spc_beta/notes", {
      id: "note_beta_secret",
      title: "Orion Confidential Merger",
      markdown: "# Secret Orion\n\nConfidential Beta Orion acquisition price.",
    });
    await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/deliberations", {
      spaceId: "spc_alpha",
      question: "Should Orion use SQLite WAL?",
      chosenOption: "Yes, Orion uses SQLite WAL",
      rationale: "Single-file durability",
      flipConditions: [{ id: "fc_orion", condition: "Concurrent writers exceed 50" }],
    });

    // Commitments state machine + surfacing gate
    const cmtCreate = await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces/spc_alpha/commitments", {
      title: "Deliver Orion report to Alice",
      direction: "owed_by_me",
      posture: "drive",
      status: "proposed",
    });
    assert.equal(cmtCreate.status, 201);
    const cmtId = (cmtCreate.json.commitment as { id: string }).id;

    // Invalid transition proposed -> fulfilled blocked with 409
    const badTrans = await apiJson(daemon.url, ADMIN_TOK, "PATCH", `/api/commitments/${cmtId}`, { status: "fulfilled" });
    assert.equal(badTrans.status, 409);

    // Valid transition proposed -> accepted -> in_progress
    assert.equal((await apiJson(daemon.url, ADMIN_TOK, "PATCH", `/api/commitments/${cmtId}`, { status: "accepted" })).status, 200);
    const surf1 = await apiJson(daemon.url, ADMIN_TOK, "GET", "/api/commitments/surfacing?spaceId=spc_alpha");
    assert.equal(surf1.status, 200);
    assert.equal((surf1.json.items as unknown[]).length, 1);
    // Second surfacing call without material change -> 0 spam!
    const surf2 = await apiJson(daemon.url, ADMIN_TOK, "GET", "/api/commitments/surfacing?spaceId=spc_alpha");
    assert.equal((surf2.json.items as unknown[]).length, 0);

    // Scoped caller searches "Orion": sees ONLY spc_alpha (note + commitment + deliberation), ZERO spc_beta
    const scopedSearch = await apiJson(daemon.url, SPACE_A_HUMAN_TOK, "GET", "/api/search?q=Orion");
    assert.equal(scopedSearch.status, 200);
    const scopedHits = scopedSearch.json.hits as Array<{ spaceId: string; entityKind: string; redacted: boolean }>;
    assert.ok(scopedHits.length >= 3);
    assert.ok(scopedHits.every((h) => h.spaceId === "spc_alpha" && !h.redacted));
    // Scoped caller cannot request cross-space
    assert.equal((await apiJson(daemon.url, SPACE_A_HUMAN_TOK, "GET", "/api/search?q=Orion&allowCrossSpace=true")).status, 403);

    // Unrestricted human cross-space search: Beta is REDACTED by default!
    const crossRedacted = await apiJson(
      daemon.url,
      ADMIN_TOK,
      "GET",
      "/api/search?q=Orion&spaceId=spc_alpha&allowCrossSpace=true",
    );
    assert.equal(crossRedacted.status, 200);
    const crossHits = crossRedacted.json.hits as Array<{ crossSpace: boolean; redacted: boolean; title: string }>;
    const betaRedacted = crossHits.find((h) => h.crossSpace);
    assert.ok(betaRedacted, "Expected a redacted cross-space hit from spc_beta");
    assert.equal(betaRedacted.redacted, true);
    assert.ok(!betaRedacted.title.includes("Merger"));

    // 3. Quiet Margin Notes: 2 ignores -> auto-archived, canonical note untouched
    const mgnTrig = await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces/spc_alpha/margin-notes/trigger", {
      noteId: "note_alpha_search",
      trigger: "folder_new_material",
      triggerSummary: "New Orion latency benchmark 450ms",
      triggerText: "Latest Orion telemetry latency measured 450ms instead of 200ms.",
    });
    assert.equal(mgnTrig.status, 201);
    const mgnId = (mgnTrig.json.marginNote as { id: string }).id;
    const ign1 = await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/margin-notes/${mgnId}/ignore`);
    assert.equal((ign1.json.marginNote as { status: string; ignoreCount: number }).status, "open");
    assert.equal((ign1.json.marginNote as { ignoreCount: number }).ignoreCount, 1);
    const ign2 = await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/margin-notes/${mgnId}/ignore`);
    assert.equal((ign2.json.marginNote as { status: string; ignoreCount: number }).status, "archived");
    assert.equal((ign2.json.marginNote as { ignoreCount: number }).ignoreCount, 2);

    // 4. Preference Comparison Samples via startup-bound createPreferenceRecorder
    const sampleRes = await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces/spc_alpha/preference-samples", {
      feedbackText: "Your answers feel too long and wordy",
      promptContext: "Weekly status updates",
    });
    assert.equal(sampleRes.status, 201);
    const sampleSet = sampleRes.json.sampleSet as { id: string; dimension: string; samples: Array<{ id: string }> };
    assert.equal(sampleSet.dimension, "density");

    // Non-human cannot choose preference; forged client field rejected 403
    assert.equal(
      (
        await apiJson(daemon.url, SPACE_A_AGENT_TOK, "POST", "/api/spaces/spc_alpha/preference-samples/choose", {
          sampleSetId: sampleSet.id,
          chosenSampleId: sampleSet.samples[0].id,
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces/spc_alpha/preference-samples/choose", {
          sampleSetId: sampleSet.id,
          chosenSampleId: sampleSet.samples[0].id,
          isHuman: true,
        })
      ).status,
      403,
    );

    const chooseRes = await apiJson(daemon.url, SPACE_A_HUMAN_TOK, "POST", "/api/spaces/spc_alpha/preference-samples/choose", {
      sampleSetId: sampleSet.id,
      chosenSampleId: sampleSet.samples[0].id,
      userRemark: "Keep it crisp",
    });
    assert.equal(chooseRes.status, 201);
    assert.equal(chooseRes.json.recordedProvenance, "self_stated");

    // 5. Periodic Reflection, Icebreaker & Built-in Deep-Read Recalc Playbook
    const reflRes = await apiJson(daemon.url, ADMIN_TOK, "GET", "/api/spaces/spc_alpha/reflection?windowKind=project");
    assert.equal(reflRes.status, 200);
    assert.equal((reflRes.json.digest as { deliberations: { total: number } }).deliberations.total, 1);

    const iceRes = await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces/spc_alpha/icebreak", { saveSynthesis: true });
    assert.equal(iceRes.status, 200);
    assert.equal((iceRes.json.proposal as { totalFiles: number }).totalFiles, 4);
    assert.equal(iceRes.json.savedSynthesis, true);

    const pbs = await apiJson(daemon.url, ADMIN_TOK, "GET", "/api/playbooks");
    assert.equal(pbs.status, 200);
    assert.equal((pbs.json.playbooks as Array<{ id: string }>)[0].id, "deep-read-recalc-v1");

    const runPb = await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces/spc_alpha/playbooks/deep-read-recalc/run", {
      filePaths: [path.join(mountDir, "report_v1.md"), path.join(mountDir, "report_final.md")],
      recalcRules: [
        {
          id: "sum_check",
          label: "Revenue + Cost = Total",
          operation: "sum",
          operandKeys: ["revenue", "cost"],
          targetKey: "total",
        },
      ],
    });
    assert.equal(runPb.status, 200);
    const pbResult = runPb.json.result as { status: string; discrepancies: unknown[] };
    assert.equal(pbResult.status, "completed");
    assert.ok(pbResult.discrepancies.length >= 2, "Expected formula mismatch (140 vs 150) AND cross-source conflict (150 vs 160)");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});

test("V03-W3-3: silan-ime M5 Live DPoP Handshake, SSE + Abort Cancel, Tier-B Filter, Strict /api/* Isolation & Instant Revoke", async () => {
  const dataDir = makeTempDir("silan-v03-w3-ime-");
  const faux = fauxProvider({
    provider: "faux-v03-ime",
    models: [{ id: "faux-ime-fast", reasoning: false, contextWindow: 64_000, maxTokens: 4096 }],
  });
  const models = createModels();
  models.setProvider(faux.provider);
  let observedAbort = false;
  const fakeModelPort = createModelPort({ models });
  const origStreamTurn = fakeModelPort.streamTurn.bind(fakeModelPort);
  fakeModelPort.streamTurn = (req) => {
    if (req.userText.includes("SLOW_STREAM_ABORT_TEST")) {
      const events = (async function* () {
        yield { type: "text_delta" as const, delta: "first-chunk-stream-payload-exceeds-lookback-window-padding-text " };
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 4000);
          req.signal?.addEventListener(
            "abort",
            () => {
              observedAbort = true;
              clearTimeout(t);
              resolve();
            },
            { once: true },
          );
        });
        if (!req.signal?.aborted) {
          yield { type: "text_delta" as const, delta: "late-chunk" };
        }
      })();
      return {
        turnWeight: "lightweight",
        toolSelection: { weight: "lightweight", tools: [], droppedToolNames: [], estimatedTokens: 0 },
        contextWindow: { provider: req.provider, modelId: req.modelId, contextWindow: 64_000, maxOutputTokens: 4096, source: "fallback" },
        events,
        result: async () => {
          throw new Error("aborted");
        },
        abort: () => {},
      };
    }
    faux.setResponses([fauxAssistantMessage("Polished response cleanly verified.", { stopReason: "stop" })]);
    return origStreamTurn(req);
  };

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    authenticator: makeMultiPrincipalAuth("spc_ime_test"),
    modelPort: fakeModelPort,
    defaultModel: { provider: "faux-v03-ime", modelId: "faux-ime-fast" },
  });

  try {
    await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces", { id: "spc_ime_test", name: "IME Target Space" });

    // Non-human or scoped human cannot mint pairing tokens
    assert.equal((await apiJson(daemon.url, SPACE_A_AGENT_TOK, "POST", "/api/auth/pairing-token", {})).status, 403);
    assert.equal((await apiJson(daemon.url, SPACE_A_HUMAN_TOK, "POST", "/api/auth/pairing-token", {})).status, 403);

    // Mint narrow QR pairing grant via CLI `silan pair --ime --allow-space spc_ime_test --json`
    const pairCli = await runCli(["pair", "--ime", "--label", "Pixel-9-Test", "--allow-space", "spc_ime_test", "--json"], {
      baseUrl: daemon.url,
      authToken: ADMIN_TOK,
    });
    assert.equal(pairCli.exitCode, 0, pairCli.stderr);
    const grant = JSON.parse(pairCli.stdout) as { grantId: string; pairUrl: string; scopes: string[]; allowedSpaceIds: string[] };
    assert.deepStrictEqual(grant.scopes, ["ime:assist", "ime:memory:write", "ime:voice:transcribe"]);
    assert.deepStrictEqual(grant.allowedSpaceIds, ["spc_ime_test"]);
    const tokenMatch = /#token=([A-Za-z0-9._-]+)$/.exec(grant.pairUrl);
    assert.ok(tokenMatch, `Unexpected pairUrl format: ${grant.pairUrl}`);
    const oneTimeToken = tokenMatch[1];

    // Real P-256 keypair exchanges pairing token at POST /oauth/token (NO admin Bearer token!)
    const devA = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    const oauthUrl = `${daemon.url}/oauth/token`;
    const dpopExchange = createDpopProof({
      privateKey: devA.privateKey,
      publicKey: devA.publicKey,
      htm: "POST",
      htu: oauthUrl,
    });
    const exchRes = await apiJson(
      daemon.url,
      null,
      "POST",
      "/oauth/token",
      { grant_type: IME_PAIRING_GRANT_TYPE, pairing_token: oneTimeToken },
      { dpop: dpopExchange },
    );
    assert.equal(exchRes.status, 200, exchRes.text);
    const tokenSet = exchRes.json as {
      tokenType: string;
      accessToken: string;
      refreshToken: string;
      deviceId: string;
      scopes: string[];
    };
    assert.equal(tokenSet.tokenType, "DPoP");

    // Replaying one-time pairing token fails with 401
    const replayPair = await apiJson(
      daemon.url,
      null,
      "POST",
      "/oauth/token",
      { grant_type: IME_PAIRING_GRANT_TYPE, pairing_token: oneTimeToken },
      {
        dpop: createDpopProof({
          privateKey: devA.privateKey,
          publicKey: devA.publicKey,
          htm: "POST",
          htu: oauthUrl,
        }),
      },
    );
    assert.equal(replayPair.status, 401);

    // Helper for IME DPoP calls
    const imeCall = (method: string, pathname: string, body?: unknown, accessToken = tokenSet.accessToken) => {
      const targetUrl = `${daemon.url}${pathname}`;
      const proof = createDpopProof({
        privateKey: devA.privateKey,
        publicKey: devA.publicKey,
        htm: method,
        htu: targetUrl.split("?")[0],
        accessToken,
      });
      return apiJson(daemon.url, null, method, pathname, body, {
        authorization: `DPoP ${accessToken}`,
        dpop: proof,
      });
    };

    // FATAL ISOLATION CHECK: IME DPoP token MUST get 401/403 on ALL admin/space/file/secret/backup/privacy/shred routes!
    const forbiddenPaths: Array<[string, string, unknown?]> = [
      ["GET", "/api/spaces"],
      ["GET", "/api/spaces/spc_ime_test"],
      ["GET", "/api/secrets"],
      ["GET", "/api/privacy/audit"],
      ["POST", "/api/memory/search", { query: "test" }],
      ["POST", "/api/backup/export", { outputPath: "/tmp/nope", passphrase: "long-passphrase-123" }],
      ["POST", "/api/compartments/cmp_spc_ime_test/shred"],
    ];
    for (const [m, p, b] of forbiddenPaths) {
      const r1 = await imeCall(m, p, b);
      assert.ok(r1.status === 401 || r1.status === 403, `Expected 401/403 for DPoP ${m} ${p}, got ${r1.status}`);
      const r2 = await apiJson(daemon.url, tokenSet.accessToken, m, p, b);
      assert.ok(r2.status === 401 || r2.status === 403, `Expected 401/403 for Bearer-smuggled IME token ${m} ${p}, got ${r2.status}`);
    }

    // Route confusion path traversal blocked with 400 on raw wire HTTP (and 401 if client pre-normalizes)
    const rawConfStatus = await new Promise<number>((resolve, reject) => {
      const u = new URL(daemon.url);
      const req = http.request(
        {
          hostname: u.hostname,
          port: Number(u.port),
          path: "/api/ime/%2e%2e/spaces",
          method: "GET",
          headers: { authorization: `DPoP ${tokenSet.accessToken}` },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.end();
    });
    assert.equal(rawConfStatus, 400);
    const normConfRes = await fetch(`${daemon.url}/api/ime/%2e%2e/spaces`, {
      headers: { authorization: `DPoP ${tokenSet.accessToken}` },
    });
    assert.ok(normConfRes.status === 400 || normConfRes.status === 401);

    // GET /api/ime/health works
    const imeHealth = await imeCall("GET", "/api/ime/health");
    assert.equal(imeHealth.status, 200);
    assert.equal(imeHealth.json.protocolVersion, "ime-m5");

    // POST /api/ime/assist streams real SSE delta + done
    const assistUrl = `${daemon.url}/api/ime/assist`;
    const assistRes = await fetch(assistUrl, {
      method: "POST",
      headers: {
        authorization: `DPoP ${tokenSet.accessToken}`,
        dpop: createDpopProof({
          privateKey: devA.privateKey,
          publicKey: devA.publicKey,
          htm: "POST",
          htu: assistUrl,
          accessToken: tokenSet.accessToken,
        }),
        "content-type": "application/json",
      },
      body: JSON.stringify({ task: "rewrite", inputText: "please fix this sentence" }),
    });
    assert.equal(assistRes.status, 200);
    assert.ok((assistRes.headers.get("content-type") ?? "").includes("text/event-stream"));
    const sseText = await assistRes.text();
    assert.ok(sseText.includes("event: delta"));
    assert.ok(sseText.includes("event: done"));
    assert.ok(sseText.includes("Polished response cleanly verified."));

    // SSE client disconnect propagates AbortController.abort() to upstream model stream!
    const clientAbort = new AbortController();
    const slowRes = await fetch(assistUrl, {
      method: "POST",
      signal: clientAbort.signal,
      headers: {
        authorization: `DPoP ${tokenSet.accessToken}`,
        dpop: createDpopProof({
          privateKey: devA.privateKey,
          publicKey: devA.publicKey,
          htm: "POST",
          htu: assistUrl,
          accessToken: tokenSet.accessToken,
        }),
        "content-type": "application/json",
      },
      body: JSON.stringify({ task: "rewrite", inputText: "SLOW_STREAM_ABORT_TEST" }),
    });
    const reader = slowRes.body!.getReader();
    const firstRead = await reader.read();
    assert.ok(new TextDecoder().decode(firstRead.value).includes("first-chunk"));
    clientAbort.abort();
    await reader.cancel().catch(() => {});
    for (let i = 0; i < 20 && !observedAbort; i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(observedAbort, true, "Expected SSE disconnect to abort upstream ModelPort signal");

    // Tier-B IME Events: banking/OTP blocked with 0 rows, commitment candidate extracted!
    const bankBlocked = await imeCall("POST", "/api/ime/events", {
      clientEventId: "evt_bank_1",
      type: "typing_capture",
      text: "Your verification code OTP is 849201",
      appPackage: "com.chase.sig.android",
      capturedAtMs: Date.now(),
      isSensitiveField: false,
    });
    assert.equal(bankBlocked.status, 200);
    assert.equal(bankBlocked.json.accepted, false);
    assert.equal(bankBlocked.json.blocked, true);

    const benignEvt = await imeCall("POST", "/api/ime/events", {
      clientEventId: "evt_cmt_1",
      type: "typing_capture",
      text: "明天把季度复盘发给你",
      appPackage: "com.tencent.mm",
      capturedAtMs: Date.now(),
      spaceId: "spc_ime_test",
      isSensitiveField: false,
    });
    assert.equal(benignEvt.status, 201);
    assert.equal(benignEvt.json.accepted, true);
    assert.ok(benignEvt.json.commitmentCandidate !== null);

    // 30-day rolling renewal via POST /oauth/token
    const renewRes = await apiJson(
      daemon.url,
      null,
      "POST",
      "/oauth/token",
      { grant_type: IME_REFRESH_GRANT_TYPE, refresh_token: tokenSet.refreshToken },
      {
        dpop: createDpopProof({
          privateKey: devA.privateKey,
          publicKey: devA.publicKey,
          htm: "POST",
          htu: oauthUrl,
        }),
      },
    );
    assert.equal(renewRes.status, 200);
    const rotated = renewRes.json as { accessToken: string; refreshToken: string };
    assert.notEqual(rotated.accessToken, tokenSet.accessToken);
    assert.equal((await imeCall("GET", "/api/ime/health", undefined, rotated.accessToken)).status, 200);

    // Instant device revocation via CLI `silan revoke-device` kills BOTH access & refresh immediately
    const revCli = await runCli(["revoke-device", tokenSet.deviceId, "--json"], {
      baseUrl: daemon.url,
      authToken: ADMIN_TOK,
    });
    assert.equal(revCli.exitCode, 0, revCli.stderr);
    assert.equal((await imeCall("GET", "/api/ime/health", undefined, rotated.accessToken)).status, 401);
    const deadRenew = await apiJson(
      daemon.url,
      null,
      "POST",
      "/oauth/token",
      { grant_type: IME_REFRESH_GRANT_TYPE, refresh_token: rotated.refreshToken },
      {
        dpop: createDpopProof({
          privateKey: devA.privateKey,
          publicKey: devA.publicKey,
          htm: "POST",
          htu: oauthUrl,
        }),
      },
    );
    assert.equal(deadRenew.status, 401);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("V03-W3-4: Probe (0 plaintext), SSRF Clipper, Honest Audio Unconfigured, Quick Summon, Audit, Encrypted Backup/Restore & Open Export", async () => {
  const dataDir = makeTempDir("silan-v03-w3-sov-");
  const backupWork = makeTempDir("silan-v03-w3-bk-");
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    authenticator: makeMultiPrincipalAuth("spc_sov"),
    clipperDnsLookup: async (hostname) => {
      if (hostname === "example.com") return [{ address: "93.184.216.34", family: 4 }];
      return [{ address: "127.0.0.1", family: 4 }];
    },
    clipperTransport: async (req) => ({
      statusCode: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
      body: Buffer.from(
        `<html><head><title>Example Article</title></head><body><script>evil()</script><article><h1>Clean Title</h1><p>Readable clipped paragraph from ${req.url.hostname}.</p></article></body></html>`,
      ),
    }),
  });

  try {
    await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces", { id: "spc_sov", name: "Sovereignty Space" });
    const fakeKey = "sk-probe-secret-never-echo-9988776655";
    await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/secrets", {
      name: "openai_api_key",
      spaceId: null,
      kind: "api_key",
      value: fakeKey,
    });

    // 1. Onboarding probe: boolean presence, ZERO raw secret bytes!
    const probeCli = await runCli(["probe", "--json"], { baseUrl: daemon.url, authToken: ADMIN_TOK });
    assert.equal(probeCli.exitCode, 0, probeCli.stderr);
    assert.equal(probeCli.stdout.includes(fakeKey), false, "Probe MUST NEVER echo raw secret bytes");
    const probeData = JSON.parse(probeCli.stdout) as { anyConfigured: boolean; configuredProviders: string[] };
    assert.equal(probeData.anyConfigured, true);
    assert.ok(probeData.configuredProviders.includes("openai"));

    // 2. SSRF Clipper blocks 127.0.0.1 & 169.254.169.254 (403), allows public example.com (201)
    assert.equal(
      (await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces/spc_sov/clip", { url: "http://127.0.0.1:8080/admin" })).status,
      403,
    );
    assert.equal(
      (
        await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces/spc_sov/clip", {
          url: "http://169.254.169.254/latest/meta-data/",
        })
      ).status,
      403,
    );
    const clipOk = await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces/spc_sov/clip", {
      url: "https://example.com/article",
    });
    assert.equal(clipOk.status, 201);
    assert.equal((clipOk.json.clip as { title: string }).title, "Example Article");

    // 3. Honest Audio ASR Unconfigured
    const pcmBytes = Buffer.from([0x01, 0x02, 0x03, 0x04]).toString("base64");
    const audioRes = await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces/spc_sov/audio/memo", {
      audioBase64: pcmBytes,
      mimeType: "audio/pcm",
    });
    assert.equal(audioRes.status, 503);
    assert.equal(audioRes.json.code, "asr_unconfigured");

    // 4. Quick Summon offline clip_to_space + honest local_context_only
    const qsClip = await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/quick-summon", {
      mode: "clip_to_space",
      spaceId: "spc_sov",
      title: "Clipboard Thought",
      text: "Offline quick capture works without cloud keys.",
    });
    assert.equal(qsClip.status, 201);
    assert.equal(qsClip.json.status, "saved_locally");

    // 5. Privacy Audit gated to unrestricted human
    assert.equal((await apiJson(daemon.url, SPACE_A_HUMAN_TOK, "GET", "/api/privacy/audit")).status, 403);
    const auditCli = await runCli(["audit", "--json"], { baseUrl: daemon.url, authToken: ADMIN_TOK });
    assert.equal(auditCli.exitCode, 0, auditCli.stderr);
    const auditData = JSON.parse(auditCli.stdout) as { ring0ChainValid: boolean; compartments: unknown[] };
    assert.equal(auditData.ring0ChainValid, true);
    assert.ok(auditData.compartments.length >= 1);

    // 6. Encrypted Backup & Restore + Open Export + Path Escape Protection + Zero Passphrase Logging
    const backupPass = "ultra-strong-passphrase-CANARY-2026!";
    // CLI strictly rejects --passphrase on argv!
    const badCliPass = await runCli(["backup", "export", "--out", path.join(backupWork, "x.slnbk"), "--passphrase", backupPass], {
      baseUrl: daemon.url,
      authToken: ADMIN_TOK,
    });
    assert.equal(badCliPass.exitCode, 2);
    assert.ok(badCliPass.stderr.includes("PlaintextArgvRejected"));

    // Daemon rejects writing backup inside dataDir or via symlink into dataDir
    const insideRes = await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/backup/export", {
      outputPath: path.join(dataDir, "evil.slnbk"),
      passphrase: backupPass,
    });
    assert.equal(insideRes.status, 400);
    const symToData = path.join(backupWork, "link-to-data");
    fs.symlinkSync(dataDir, symToData);
    const symRes = await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/backup/export", {
      outputPath: path.join(symToData, "evil.slnbk"),
      passphrase: backupPass,
    });
    assert.equal(symRes.status, 400);

    // Real CLI encrypted export via env var (0 passphrase in stdout/stderr/DB!)
    const archivePath = path.join(backupWork, "silan-backup.slnbk");
    const bkCli = await runCli(["backup", "export", "--out", archivePath, "--json"], {
      baseUrl: daemon.url,
      authToken: ADMIN_TOK,
      env: { SILAN_BACKUP_PASSPHRASE: backupPass },
    });
    assert.equal(bkCli.exitCode, 0, bkCli.stderr);
    assert.equal(bkCli.stdout.includes(backupPass), false);
    assert.equal(bkCli.stderr.includes(backupPass), false);
    assert.equal((JSON.parse(bkCli.stdout) as { backup: { includesSecrets: boolean } }).backup.includesSecrets, false);

    // Real CLI restore to clean dir
    const restoreDir = path.join(backupWork, "restored-clean");
    const rstCli = await runCli(["backup", "restore", "--archive", archivePath, "--target", restoreDir, "--json"], {
      baseUrl: daemon.url,
      authToken: ADMIN_TOK,
      env: { SILAN_BACKUP_PASSPHRASE: backupPass },
    });
    assert.equal(rstCli.exitCode, 0, rstCli.stderr);
    const rstData = (JSON.parse(rstCli.stdout) as { restore: { kernelChainValid: boolean; includesSecrets: boolean } }).restore;
    assert.equal(rstData.kernelChainValid, true);
    assert.equal(rstData.includesSecrets, false);
    assert.equal(fs.existsSync(path.join(restoreDir, "secrets")), false);

    // Real CLI open-export (Markdown + JSON, 0 secrets!)
    const openDir = path.join(backupWork, "open-export");
    const openCli = await runCli(["open-export", "--out", openDir, "--json"], {
      baseUrl: daemon.url,
      authToken: ADMIN_TOK,
    });
    assert.equal(openCli.exitCode, 0, openCli.stderr);
    const openSummary = (JSON.parse(openCli.stdout) as { export: { excludedSecrets: boolean; counts: { notes: number } } }).export;
    assert.equal(openSummary.excludedSecrets, true);
    assert.ok(openSummary.counts.notes >= 1);
    assert.deepStrictEqual(scanDirForUtf8Marker(openDir, fakeKey), []);

    // Verify 0 bytes of backup passphrase persisted anywhere in dataDir!
    assert.deepStrictEqual(scanDirForUtf8Marker(dataDir, backupPass), []);

    // Smoke-test real external CLI subprocess `apps/cli/src/bin.ts`
    const tokenFile = path.join(backupWork, "admin.token");
    fs.writeFileSync(tokenFile, `${ADMIN_TOK}\n`, { mode: 0o600 });
    fs.chmodSync(backupWork, 0o700);
    const { stdout } = await execFileAsync(
      process.execPath,
      [CLI_BIN, "probe", "--url", daemon.url, "--token-file", tokenFile, "--json"],
      { env: { ...process.env } },
    );
    assert.equal(JSON.parse(stdout).anyConfigured, true);
    assert.equal(stdout.includes(fakeKey), false);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(backupWork, { recursive: true, force: true });
  }
});

test("V03-W3-5: Unified v0.3 Shred (0 plaintext bytes) + R3-NB-1 (0644 preimage) + R3-NB-2 (revoked secret name) + R3-NB-3 (Legal Hold pending shred)", async () => {
  const dataDir = makeTempDir("silan-v03-w3-shred-");
  const mountShred = makeTempDir("silan-v03-w3-shred-mnt-");

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    authToken: ADMIN_TOK,
    clipperDnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    clipperTransport: async () => ({
      statusCode: 200,
      headers: { "content-type": "text/html" },
      body: Buffer.from("<html><title>Clip Canary</title><body><p>CANARY_V03_CLIP_7741</p></body></html>"),
    }),
  });

  try {
    const canaries = {
      record: "CANARY_V03_RING0_9101",
      note: "CANARY_V03_NOTE_9102",
      memory: "CANARY_V03_MEM_9103",
      commitment: "CANARY_V03_CMT_9104",
      margin: "CANARY_V03_MGN_9105",
      delib: "CANARY_V03_DLB_9106",
      clip: "CANARY_V03_CLIP_7741",
      ime: "CANARY_V03_IME_9108",
      revokedSecretName: "canary_v03_revoked_secret_9109",
      preimageFile: "canary_v03_preimage_9110.txt",
    };

    const spRes = await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces", {
      id: "spc_burn_v03",
      name: "Burn Space V03",
      mountedFolders: [mountShred],
    });
    const cmpBurn = (spRes.json.space as { compartmentId: string }).compartmentId;

    // Seed every single v0.3 store + Ring-0 record
    await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/compartments/${cmpBurn}/records`, {
      plaintext: canaries.record,
      sensitive: true,
      indexInFts: true,
    });
    await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces/spc_burn_v03/notes", {
      id: "note_burn",
      title: `Title ${canaries.note}`,
      markdown: `# ${canaries.note}\n\nBody with ${canaries.note} figure 100.`,
    });
    await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/memory", {
      scope: "space",
      spaceId: "spc_burn_v03",
      layer: "L0",
      title: "Burn Mem",
      content: canaries.memory,
      evidenceQuote: canaries.memory,
    });
    await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces/spc_burn_v03/commitments", {
      title: canaries.commitment,
    });
    await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces/spc_burn_v03/margin-notes/trigger", {
      noteId: "note_burn",
      trigger: "folder_new_material",
      triggerSummary: canaries.margin,
      triggerText: `${canaries.note} updated figure 200 ${canaries.margin}`,
    });
    await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/deliberations", {
      spaceId: "spc_burn_v03",
      question: canaries.delib,
      chosenOption: "Option A",
      rationale: canaries.delib,
      flipConditions: [{ id: "fc_b", condition: "Trigger" }],
    });
    await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces/spc_burn_v03/clip", {
      url: "https://example.com/burn",
    });

    // Pair an IME device authorized for spc_burn_v03 and ingest an event linked to spc_burn_v03
    const pairGrant = daemon.imePairing.createPairingGrant({ origin: daemon.url, allowedSpaceIds: ["spc_burn_v03"] });
    const imeKey = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    const imeTokens = daemon.imePairing.exchangePairingToken({
      pairingToken: pairGrant.oneTimeToken,
      dpopProof: createDpopProof({
        privateKey: imeKey.privateKey,
        publicKey: imeKey.publicKey,
        htm: "POST",
        htu: `${daemon.url}/oauth/token`,
      }),
      method: "POST",
      url: `${daemon.url}/oauth/token`,
    });
    const imeEvUrl = `${daemon.url}/api/ime/events`;
    await apiJson(
      daemon.url,
      null,
      "POST",
      "/api/ime/events",
      {
        clientEventId: "evt_burn_ime",
        type: "typing_capture",
        text: `明天把 ${canaries.ime} 发给你`,
        appPackage: "com.example.chat",
        capturedAtMs: Date.now(),
        spaceId: "spc_burn_v03",
        isSensitiveField: false,
      },
      {
        authorization: `DPoP ${imeTokens.accessToken}`,
        dpop: createDpopProof({
          privateKey: imeKey.privateKey,
          publicKey: imeKey.publicKey,
          htm: "POST",
          htu: imeEvUrl,
          accessToken: imeTokens.accessToken,
        }),
      },
    );

    // R3-NB-2: Store a space secret AND revoke it BEFORE shred so its `name` would have lingered in vault-meta.sqlite
    const secCreate = await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/secrets", {
      name: canaries.revokedSecretName,
      spaceId: "spc_burn_v03",
      kind: "api_key",
      value: "secret-val-to-burn-123456",
    });
    const secId = (secCreate.json.secret as { id: string }).id;
    assert.equal(
      (await apiJson(daemon.url, ADMIN_TOK, "DELETE", `/api/secrets/${secId}?callerSpaceId=spc_burn_v03`)).status,
      200,
    );

    // R3-NB-1: Write a 2PC file (creates encrypted preimage) and externally tamper its mode to 0644
    const writeRes = await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces/spc_burn_v03/files/write", {
      path: path.join(mountShred, canaries.preimageFile),
      content: "file content before shred",
    });
    assert.equal(writeRes.status, 200);
    const preimagePath = String(writeRes.json.preimagePath);
    fs.chmodSync(preimagePath, 0o644);

    // Verify listSnapshots() fails closed on tampered 0644 preimage (never silently skips!)
    const directPort = new PlainFolderPort({
      kernel: daemon.kernel,
      spaceId: "spc_burn_v03",
      compartmentId: cmpBurn,
      mountedFolders: [mountShred],
      secretsDir: daemon.kekManager.secretsDir,
    });
    assert.throws(() => directPort.listSnapshots(), /PreimageTamperDetected/);

    // Execute unified compartment shred -> must force-zero 0644 preimage, scrub revoked secret metadata, and leave 0 bytes!
    const shredRes = await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/compartments/${cmpBurn}/shred`);
    assert.equal(shredRes.status, 200, shredRes.text);
    assert.equal(shredRes.json.kekDestroyed, true);
    assert.equal(shredRes.json.purgedPreimageFiles, 1);
    assert.equal((shredRes.json.tamperedPreimageAlerts as unknown[]).length, 1);
    assert.equal(shredRes.json.purgedSpaceSecretRows, 1);
    assert.equal(shredRes.json.purgedNotes, 1);
    assert.equal(shredRes.json.purgedLedgerCommitments, 1);
    assert.equal(shredRes.json.purgedMarginNotes, 1);
    assert.equal(shredRes.json.purgedImeEvents, 1);
    assert.equal(shredRes.json.purgedClippedSources, 1);
    assert.equal(fs.existsSync(preimagePath), false);

    // Full dataDir byte-by-byte sweep -> 0 plaintext bytes for EVERY canary (excluding Ring-0 effects path journal for preimageFile)
    for (const [label, marker] of Object.entries(canaries)) {
      const found = scanDirForUtf8Marker(dataDir, marker).filter(
        (rel) => !(label === "preimageFile" && rel === "kernel.sqlite"),
      );
      assert.deepStrictEqual(found, [], `Canary '${label}' leaked in dataDir files: ${found.join(", ")}`);
    }

    // R3-NB-3: Shred hitting Active Legal Hold records pending_shred_compartments & auto-completes on hold release!
    const holdSpace = await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces", {
      id: "spc_hold_v03",
      name: "Held Space V03",
    });
    const cmpHold = (holdSpace.json.space as { compartmentId: string }).compartmentId;
    const holdCanary = "CANARY_R3_NB3_HELD_NOTE_4455";
    await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/compartments/${cmpHold}/records`, {
      id: "rec_nb3_held",
      plaintext: holdCanary,
      sensitive: true,
      indexInFts: true,
    });
    await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces/spc_hold_v03/notes", {
      title: holdCanary,
      markdown: `# Held\n\n${holdCanary}`,
    });

    const placed = await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/holds", {
      holdId: "hold_nb3_1",
      recordId: "rec_nb3_held",
      holder: "compliance-team",
    });
    assert.equal(placed.status, 201);

    const deferredShred = await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/compartments/${cmpHold}/shred`);
    assert.equal(deferredShred.status, 200);
    assert.equal(deferredShred.json.kekDestroyed, false);
    assert.equal(deferredShred.json.pendingShredRecorded, true);

    const pendingList = await apiJson(daemon.url, ADMIN_TOK, "GET", "/api/compartments/pending-shred");
    assert.equal(pendingList.status, 200);
    assert.ok(
      (pendingList.json.pendingShredCompartments as Array<{ compartmentId: string }>).some(
        (p) => p.compartmentId === cmpHold,
      ),
    );

    // Release hold -> automatically completes KEK destruction & full upper-layer purge!
    const released = await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/holds/hold_nb3_1/release");
    assert.equal(released.status, 200, released.text);
    assert.equal(released.json.autoShredCompleted, true);
    assert.equal((released.json.shredOutcome as { kekDestroyed: boolean; purgedNotes: number }).kekDestroyed, true);
    assert.equal((released.json.shredOutcome as { purgedNotes: number }).purgedNotes, 1);

    const pendingAfter = await apiJson(daemon.url, ADMIN_TOK, "GET", "/api/compartments/pending-shred");
    assert.equal((pendingAfter.json.pendingShredCompartments as unknown[]).length, 0);
    assert.deepStrictEqual(scanDirForUtf8Marker(dataDir, holdCanary), []);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountShred, { recursive: true, force: true });
  }
});

test("V03-W3-6: Red-Team Regression — B-1 (Atomic/Recoverable Shred + Symlink/Tamper Isolation), B-2 (IME Space Isolation & Cross-Space Audit), NB-1/NB-2/NB-3/NB-6", async () => {
  const dataDir = makeTempDir("silan-v03-w3-rt-");
  const mountDir = makeTempDir("silan-v03-w3-rt-mount-");
  const nonEmptyExport = makeTempDir("silan-v03-w3-rt-nonempty-");
  fs.writeFileSync(path.join(nonEmptyExport, "existing.txt"), "keep-me", "utf8");

  const faux = fauxProvider({
    provider: "faux-v03-rt",
    models: [{ id: "faux-rt-fast", reasoning: false, contextWindow: 64_000, maxTokens: 2048 }],
  });
  const models = createModels();
  models.setProvider(faux.provider);
  const modelPort = createModelPort({ models });

  let daemon = await createDaemon({
    dataDir,
    port: 0,
    authenticator: makeMultiPrincipalAuth("spc_rt_allowed"),
    modelPort,
    defaultModel: { provider: "faux-v03-rt", modelId: "faux-rt-fast" },
  });

  try {
    // --- B-2: IME default pairing is global-only; unauthorized spaceId returns 403 on BOTH /assist and /events ---
    await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces", { id: "spc_rt_allowed", name: "Allowed Space" });
    await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces", { id: "spc_rt_hr", name: "Private HR Space" });

    const hrCanary = "RTCANARY_SALARY_FLOOR_187000";
    const allowedCanary = "RTCANARY_ALLOWED_PRICING_15PCT";
    await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/memory", {
      scope: "space",
      spaceId: "spc_rt_hr",
      layer: "L2",
      title: "Salary Negotiation",
      content: hrCanary,
      evidenceQuote: hrCanary,
    });
    await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/memory", {
      scope: "space",
      spaceId: "spc_rt_allowed",
      layer: "L2",
      title: "Allowed Pricing Floor",
      content: allowedCanary,
      evidenceQuote: allowedCanary,
    });

    // Pair default global-only device (no allowedSpaceIds)
    const defaultGrantRes = await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/auth/pairing-token", {
      origin: daemon.url,
      scopes: ["ime:assist", "ime:memory:write"],
    });
    assert.equal(defaultGrantRes.status, 201);
    assert.deepStrictEqual(defaultGrantRes.json.allowedSpaceIds, []);
    const defaultOtt = /#token=([A-Za-z0-9._-]+)$/.exec(String(defaultGrantRes.json.pairUrl))![1];
    const kpGlobal = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    const globalTokRes = await apiJson(
      daemon.url,
      null,
      "POST",
      "/oauth/token",
      { grant_type: IME_PAIRING_GRANT_TYPE, pairing_token: defaultOtt },
      {
        dpop: createDpopProof({
          privateKey: kpGlobal.privateKey,
          publicKey: kpGlobal.publicKey,
          htm: "POST",
          htu: `${daemon.url}/oauth/token`,
        }),
      },
    );
    assert.equal(globalTokRes.status, 200);
    const globalAt = String(globalTokRes.json.accessToken);

    // Attempt to read HR space via /api/ime/assist -> 403 space_not_authorized (0 canary bytes!)
    const hrAssist = await apiJson(
      daemon.url,
      null,
      "POST",
      "/api/ime/assist",
      { task: "ask_silan", inputText: "Salary Negotiation", spaceId: "spc_rt_hr" },
      {
        authorization: `DPoP ${globalAt}`,
        dpop: createDpopProof({
          privateKey: kpGlobal.privateKey,
          publicKey: kpGlobal.publicKey,
          htm: "POST",
          htu: `${daemon.url}/api/ime/assist`,
          accessToken: globalAt,
        }),
      },
    );
    assert.equal(hrAssist.status, 403);
    assert.equal(hrAssist.json.error, "space_not_authorized");
    assert.equal(hrAssist.text.includes(hrCanary), false);

    // Attempt to enumerate existing vs non-existing spaces via /api/ime/events -> BOTH 403 space_not_authorized!
    for (const targetSpace of ["spc_rt_hr", "spc_does_not_exist_999"]) {
      const evAttempt = await apiJson(
        daemon.url,
        null,
        "POST",
        "/api/ime/events",
        {
          clientEventId: `enum_${targetSpace}`,
          type: "typing_capture",
          text: "hello world",
          appPackage: "com.example.chat",
          capturedAtMs: Date.now(),
          spaceId: targetSpace,
          isSensitiveField: false,
        },
        {
          authorization: `DPoP ${globalAt}`,
          dpop: createDpopProof({
            privateKey: kpGlobal.privateKey,
            publicKey: kpGlobal.publicKey,
            htm: "POST",
            htu: `${daemon.url}/api/ime/events`,
            accessToken: globalAt,
          }),
        },
      );
      assert.equal(evAttempt.status, 403);
      assert.equal(evAttempt.json.error, "space_not_authorized");
    }

    // Pair explicitly scoped device for spc_rt_allowed -> can query spc_rt_allowed (audited crossSpace=true), blocked on spc_rt_hr
    const scopedGrantRes = await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/auth/pairing-token", {
      origin: daemon.url,
      scopes: ["ime:assist"],
      allowedSpaceIds: ["spc_rt_allowed"],
    });
    assert.equal(scopedGrantRes.status, 201);
    const scopedOtt = /#token=([A-Za-z0-9._-]+)$/.exec(String(scopedGrantRes.json.pairUrl))![1];
    const kpScoped = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    const scopedTokRes = await apiJson(
      daemon.url,
      null,
      "POST",
      "/oauth/token",
      { grant_type: IME_PAIRING_GRANT_TYPE, pairing_token: scopedOtt },
      {
        dpop: createDpopProof({
          privateKey: kpScoped.privateKey,
          publicKey: kpScoped.publicKey,
          htm: "POST",
          htu: `${daemon.url}/oauth/token`,
        }),
      },
    );
    assert.equal(scopedTokRes.status, 200);
    const scopedAt = String(scopedTokRes.json.accessToken);
    const scopedDevId = String(scopedTokRes.json.deviceId);

    faux.setResponses([fauxAssistantMessage("Allowed pricing floor confirmed at 15%.", { stopReason: "stop" })]);
    const allowedSseRes = await fetch(`${daemon.url}/api/ime/assist`, {
      method: "POST",
      headers: {
        authorization: `DPoP ${scopedAt}`,
        dpop: createDpopProof({
          privateKey: kpScoped.privateKey,
          publicKey: kpScoped.publicKey,
          htm: "POST",
          htu: `${daemon.url}/api/ime/assist`,
          accessToken: scopedAt,
        }),
        "content-type": "application/json",
      },
      body: JSON.stringify({ task: "ask_silan", inputText: "Allowed Pricing Floor", spaceId: "spc_rt_allowed" }),
    });
    assert.equal(allowedSseRes.status, 200);
    const allowedSseText = await allowedSseRes.text();
    assert.ok(allowedSseText.includes(allowedCanary));
    assert.equal(allowedSseText.includes(hrCanary), false);

    // Verify memory_access_log recorded crossSpace=true for IME device read!
    const logs = daemon.memoryStore.queryAccessLog({ actorId: `ime:${scopedDevId}`, limit: 10 });
    assert.ok(logs.some((l) => l.crossSpace === true && l.targetSpaceId === "spc_rt_allowed"));

    // --- NB-2: /oauth/token rate limiter isolates distinct P-256 keys ---
    const kpSpammer = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    let saw429 = false;
    for (let i = 0; i < 65; i++) {
      const r = await apiJson(
        daemon.url,
        null,
        "POST",
        "/oauth/token",
        { grant_type: IME_PAIRING_GRANT_TYPE, pairing_token: "bad-token-0123456789012345" },
        {
          dpop: createDpopProof({
            privateKey: kpSpammer.privateKey,
            publicKey: kpSpammer.publicKey,
            htm: "POST",
            htu: `${daemon.url}/oauth/token`,
          }),
        },
      );
      if (r.status === 429) {
        saw429 = true;
        break;
      }
    }
    assert.equal(saw429, true, "Spammer P-256 key should hit 429 rate limit");
    // Legitimate other device key is NOT blocked by spammer's bucket!
    const legitRefresh = await apiJson(
      daemon.url,
      null,
      "POST",
      "/oauth/token",
      { grant_type: IME_REFRESH_GRANT_TYPE, refresh_token: String(scopedTokRes.json.refreshToken) },
      {
        dpop: createDpopProof({
          privateKey: kpScoped.privateKey,
          publicKey: kpScoped.publicKey,
          htm: "POST",
          htu: `${daemon.url}/oauth/token`,
        }),
      },
    );
    assert.equal(legitRefresh.status, 200, "Legitimate device refresh must not be DoS'd by spammer's OAuth bucket");

    // --- NB-3: open-export refuses non-empty target directory with 409 ---
    const nonEmptyRes = await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/backup/open-export", {
      outputDir: nonEmptyExport,
    });
    assert.equal(nonEmptyRes.status, 409);

    // --- NB-6: Agent blocked from /clip (403) and secret URL blocked (400) ---
    assert.equal(
      (await apiJson(daemon.url, SPACE_A_AGENT_TOK, "POST", "/api/spaces/spc_rt_allowed/clip", { url: "https://example.com" })).status,
      403,
    );
    assert.equal(
      (
        await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces/spc_rt_allowed/clip", {
          url: "https://example.com/?k=sk-ant-api03-abcdefghijklmnopqrstuvwx123456",
        })
      ).status,
      400,
    );

    // --- B-1 & NB-1: Planted symlink + corrupt 0644 preimage + symlinked .sec file do NOT break shred atomicity ---
    const b1SpcRes = await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces", {
      id: "spc_rt_b1",
      name: "B1 Shred Target",
      mountedFolders: [mountDir],
    });
    const b1Cmp = (b1SpcRes.json.space as { compartmentId: string }).compartmentId;
    const b1Canary = "CANARY_B1_ATOMIC_SHRED_MUST_VANISH_778899";

    await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/compartments/${b1Cmp}/records`, {
      id: "rec_b1_1",
      plaintext: b1Canary,
      sensitive: true,
      indexInFts: true,
    });
    await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces/spc_rt_b1/notes", {
      title: b1Canary,
      markdown: `# B1\n\n${b1Canary}`,
    });
    await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/memory", {
      scope: "space",
      spaceId: "spc_rt_b1",
      layer: "L2",
      title: "B1 Mem",
      content: b1Canary,
      evidenceQuote: b1Canary,
    });
    await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/secrets", {
      name: `B1_SEC_${b1Canary}`,
      spaceId: "spc_rt_b1",
      kind: "api_key",
      value: `val_${b1Canary}`,
    });
    const b1Write = await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces/spc_rt_b1/files/write", {
      path: path.join(mountDir, "doc.md"),
      content: `preimage-content-${b1Canary}`,
    });
    assert.equal(b1Write.status, 200, b1Write.text);

    // Plant hostile symlink & corrupt 0644 file in preimages/, AND replace space .sec with a symlink
    const preimageDir = path.join(dataDir, "preimages");
    const decoyTarget = path.join(mountDir, "decoy-target.txt");
    fs.writeFileSync(decoyTarget, "DO_NOT_OVERWRITE_TARGET", "utf8");
    fs.symlinkSync(decoyTarget, path.join(preimageDir, "zzz.preimage.json"));
    const corruptPre = path.join(preimageDir, "corrupt-foreign.preimage.json");
    fs.writeFileSync(corruptPre, "{not-valid-json", { mode: 0o644 });
    fs.chmodSync(corruptPre, 0o644);

    const valsDir = path.join(dataDir, "secrets", "vals");
    const secFiles = fs.readdirSync(valsDir).filter((f) => f.endsWith(".sec"));
    assert.ok(secFiles.length >= 1);
    const secTargetPath = path.join(valsDir, secFiles[0]);
    fs.unlinkSync(secTargetPath);
    fs.symlinkSync(decoyTarget, secTargetPath);

    // Shred MUST succeed cleanly (alerting on symlinks/tamper without aborting cognition/daemon/vault purge!)
    const b1Shred = await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/compartments/${b1Cmp}/shred`);
    assert.equal(b1Shred.status, 200, b1Shred.text);
    assert.equal(b1Shred.json.kekDestroyed, true);
    assert.equal(b1Shred.json.purgedNotes, 1);
    assert.equal(b1Shred.json.purgedMemoryEntries, 1);
    assert.equal(b1Shred.json.purgedSpaceSecretRows, 1);
    const alerts = b1Shred.json.tamperedPreimageAlerts as Array<{ action: string }>;
    assert.ok(alerts.some((a) => a.action === "symlink_blocked"));
    assert.ok(alerts.some((a) => a.action === "corrupt_mode_hardened"));
    assert.ok((b1Shred.json.tamperedSecretFiles as string[]).length >= 1);
    // Decoy symlink target MUST remain completely untouched!
    assert.equal(fs.readFileSync(decoyTarget, "utf8"), "DO_NOT_OVERWRITE_TARGET");
    // 0 plaintext canary bytes anywhere in dataDir!
    assert.deepStrictEqual(scanDirForUtf8Marker(dataDir, b1Canary), []);

    // NB-1: Startup recovery with a broken pending_shred_compartments (e.g., symlinked preimageDir) MUST NOT brick boot!
    daemon.store.markPendingShredCompartment("cmp_nb1_boot_test", null, []);
    await daemon.close();
    fs.rmSync(preimageDir, { recursive: true, force: true });
    fs.symlinkSync(mountDir, preimageDir);

    daemon = await createDaemon({
      dataDir,
      port: 0,
      authenticator: makeMultiPrincipalAuth("spc_rt_allowed"),
    });
    assert.ok(
      (daemon.startupReport.deferredPendingShreds ?? []).some((d) => d.compartmentId === "cmp_nb1_boot_test"),
      "Failed startup shred recovery must defer cleanly instead of bricking daemon boot",
    );
    assert.ok(daemon.store.getPendingShredCompartment("cmp_nb1_boot_test"), "Pending marker must remain until resolved");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
    fs.rmSync(nonEmptyExport, { recursive: true, force: true });
  }
});

test("V03-W3-7: Red-Team R2-B1 Regression — Busy WAL Readers across Vault/Daemon/IME/Clipper preserve marker, return 503, and retry leaves 0 live WAL bytes + NB-a & NB-c", async () => {
  const dataDir = makeTempDir("silan-v03-w3-r2b1-");
  const mountDir = makeTempDir("silan-v03-w3-r2b1-mount-");
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    authenticator: makeMultiPrincipalAuth("spc_r2_a"),
    clipperDnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    clipperTransport: async () => ({
      statusCode: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
      body: Buffer.from("<html><title>Clip</title><body><p>CANARY_R2B1_CLIP_WAL_9901</p></body></html>"),
    }),
    asrProvider: {
      name: "failing-asr-test",
      isConfigured: () => true,
      transcribe: async () => {
        throw new Error("Upstream 500 with key sk-ant-api03-secretleak1234567890abcdef and SPACE_B_SECRET_VAL_XYZ98765");
      },
    },
  });

  const openBusyReader = (dbFile: string): DatabaseSync => {
    const r = new DatabaseSync(dbFile);
    r.exec("BEGIN");
    r.prepare("SELECT name FROM sqlite_master LIMIT 1").get();
    return r;
  };

  try {
    // Seed Space A & Space B for NB-a cross-space secret name leak test
    await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces", { id: "spc_r2_a", name: "R2 Space A" });
    await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces", { id: "spc_r2_b", name: "R2 Space B" });
    await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/secrets", {
      name: "SPACE_B_PAYROLL_API_KEY",
      spaceId: "spc_r2_b",
      kind: "api_key",
      value: "SPACE_B_SECRET_VAL_XYZ98765",
    });

    // NB-a: Audio memo failure MUST NOT leak raw upstream secret OR foreign space secret name!
    const audioFail = await apiJson(daemon.url, SPACE_A_AGENT_TOK, "POST", "/api/spaces/spc_r2_a/audio/memo", {
      audioBase64: Buffer.from("RIFF0000WAVEfmt ").toString("base64"),
      mimeType: "audio/wav",
      skipHeaderMagicCheck: true,
    });
    assert.equal(audioFail.status, 502);
    assert.equal(audioFail.text.includes("sk-ant-api03"), false);
    assert.equal(audioFail.text.includes("SPACE_B_PAYROLL_API_KEY"), false);
    assert.equal(audioFail.text.includes("SPACE_B_SECRET_VAL"), false);

    // Helper: create a space, seed data in target DB, hold busy reader, verify 503 + marker kept, release, retry -> 200 + 0 live WAL bytes!
    const verifyBusyStage = async (label: string, dbRelPath: string, canary: string, setup: (spaceId: string) => Promise<void>) => {
      const spaceId = `spc_r2_${label}`;
      const spRes = await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces", {
        id: spaceId,
        name: `Name ${canary}`,
        mountedFolders: [mountDir],
      });
      const cmpId = (spRes.json.space as { compartmentId: string }).compartmentId;
      await setup(spaceId);

      const reader = openBusyReader(path.join(dataDir, dbRelPath));
      try {
        const blocked = await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/compartments/${cmpId}/shred`);
        assert.equal(blocked.status, 503, `${label}: expected 503 on busy WAL reader, got ${blocked.status}: ${blocked.text}`);
        const pending = await apiJson(daemon.url, ADMIN_TOK, "GET", "/api/compartments/pending-shred");
        assert.ok(
          (pending.json.pendingShredCompartments as Array<{ compartmentId: string }>).some((p) => p.compartmentId === cmpId),
          `${label}: pending_shred_compartments marker MUST be preserved after 503`,
        );
      } finally {
        reader.exec("ROLLBACK");
        reader.close();
      }

      // Retry after reader releases -> 200, marker cleared, AND 0 canary bytes on disk WHILE DAEMON IS STILL RUNNING!
      const retried = await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/compartments/${cmpId}/shred`);
      assert.equal(retried.status, 200, `${label} retry failed: ${retried.text}`);
      const pendingAfter = await apiJson(daemon.url, ADMIN_TOK, "GET", "/api/compartments/pending-shred");
      assert.equal(
        (pendingAfter.json.pendingShredCompartments as Array<{ compartmentId: string }>).some((p) => p.compartmentId === cmpId),
        false,
        `${label}: pending marker must clear after successful retry`,
      );
      assert.deepStrictEqual(
        scanDirForUtf8Marker(dataDir, canary),
        [],
        `${label}: expected 0 live plaintext/WAL bytes after busy-reader retry`,
      );
    };

    // 1. Vault busy reader (R2-B1 variant 1)
    const vaultCanary = "CANARY_R2B1_VAULT_WAL_7701";
    await verifyBusyStage("vault", path.join("secrets", "vault-meta.sqlite"), vaultCanary, async (spaceId) => {
      await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/secrets", {
        name: vaultCanary,
        spaceId,
        kind: "api_key",
        value: `val_${vaultCanary}`,
      });
    });

    // 2. Daemon.sqlite busy reader (R2-B1 variant 2)
    const daemonCanary = "CANARY_R2B1_DAEMON_WAL_7702";
    await verifyBusyStage("daemon", "daemon.sqlite", daemonCanary, async (spaceId) => {
      await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/mandates", {
        spaceId,
        title: daemonCanary,
        summary: daemonCanary,
        constraints: [daemonCanary],
      });
    });

    // 3. IME.sqlite busy reader (R2-B1 variant 3a)
    const imeCanary = "CANARY_R2B1_IME_WAL_7703";
    await verifyBusyStage("ime", "ime.sqlite", imeCanary, async (spaceId) => {
      const g = daemon.imePairing.createPairingGrant({ origin: daemon.url, allowedSpaceIds: [spaceId] });
      const kp = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
      const tok = daemon.imePairing.exchangePairingToken({
        pairingToken: g.oneTimeToken,
        dpopProof: createDpopProof({ privateKey: kp.privateKey, publicKey: kp.publicKey, htm: "POST", htu: `${daemon.url}/oauth/token` }),
        method: "POST",
        url: `${daemon.url}/oauth/token`,
      });
      const r = await apiJson(
        daemon.url,
        null,
        "POST",
        "/api/ime/events",
        {
          clientEventId: `evt_${imeCanary}`,
          type: "typing_capture",
          text: `明天发给你 ${imeCanary}`,
          appPackage: "com.example.chat",
          capturedAtMs: Date.now(),
          spaceId,
          isSensitiveField: false,
        },
        {
          authorization: `DPoP ${tok.accessToken}`,
          dpop: createDpopProof({
            privateKey: kp.privateKey,
            publicKey: kp.publicKey,
            htm: "POST",
            htu: `${daemon.url}/api/ime/events`,
            accessToken: tok.accessToken,
          }),
        },
      );
      assert.equal(r.status, 201);
    });

    // 4. Clipper.sqlite busy reader (R2-B1 variant 3b)
    await verifyBusyStage("clipper", "clipper.sqlite", "CANARY_R2B1_CLIP_WAL_9901", async (spaceId) => {
      const r = await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${spaceId}/clip`, {
        url: "https://example.com/r2b1-clip",
      });
      assert.equal(r.status, 201);
    });

    // 5. NB-c: Hard-linked .sec & .preimage.json must NEVER zero-fill or chmod victim decoy inode!
    const hlSpc = await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces", {
      id: "spc_r2_hardlink",
      name: "Hardlink Safety Space",
      mountedFolders: [mountDir],
    });
    const hlCmp = (hlSpc.json.space as { compartmentId: string }).compartmentId;
    const valsDir = path.join(dataDir, "secrets", "vals");
    const beforeSec = new Set(fs.readdirSync(valsDir).filter((f) => f.endsWith(".sec")));
    await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/secrets", {
      name: "HL_SEC_TEST",
      spaceId: "spc_r2_hardlink",
      kind: "api_key",
      value: "hl-secret-value-1234",
    });
    const secEntry = fs.readdirSync(valsDir).find((f) => f.endsWith(".sec") && !beforeSec.has(f))!;
    assert.ok(secEntry, "Expected new .sec file for HL_SEC_TEST");
    await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/spaces/spc_r2_hardlink/files/write", {
      path: path.join(mountDir, "hl.md"),
      content: "hl-file-content",
    });
    const decoySec = path.join(dataDir, "decoy-hl-sec.txt");
    const decoyPre = path.join(dataDir, "decoy-hl-pre.txt");
    fs.writeFileSync(decoySec, "DECOY_SEC_INODE_INTACT", { mode: 0o644 });
    fs.chmodSync(decoySec, 0o644);
    fs.writeFileSync(decoyPre, "DECOY_PRE_INODE_INTACT", { mode: 0o644 });
    fs.chmodSync(decoyPre, 0o644);

    fs.unlinkSync(path.join(valsDir, secEntry));
    fs.linkSync(decoySec, path.join(valsDir, secEntry));
    fs.linkSync(decoyPre, path.join(dataDir, "preimages", "hardlink-victim.preimage.json"));

    const hlShred = await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/compartments/${hlCmp}/shred`);
    assert.equal(hlShred.status, 200, hlShred.text);
    assert.equal(fs.readFileSync(decoySec, "utf8"), "DECOY_SEC_INODE_INTACT");
    assert.equal(fs.readFileSync(decoyPre, "utf8"), "DECOY_PRE_INODE_INTACT");
    assert.equal(fs.lstatSync(decoyPre).mode & 0o777, 0o644);
    assert.equal(fs.existsSync(path.join(dataDir, "preimages", "hardlink-victim.preimage.json")), false);
    assert.ok((hlShred.json.tamperedSecretFiles as string[]).length >= 1);
    assert.ok((hlShred.json.tamperedPreimageAlerts as Array<{ action: string }>).some((a) => a.action === "hardlink_blocked"));

    // 6. NB-R3-1 & NB-R3-2: Hard-linked 0600 .sec file fails closed on resolve & is NEVER zero-filled by revokeSecret!
    const beforeHl2 = new Set(fs.readdirSync(valsDir).filter((f) => f.endsWith(".sec")));
    const hl2Create = await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/secrets", {
      name: "HL2_REVOKE_TEST",
      spaceId: "spc_r2_a",
      kind: "api_key",
      value: "hl2-secret-value-1234",
    });
    const hl2Id = (hl2Create.json.secret as { id: string }).id;
    const hl2Entry = fs.readdirSync(valsDir).find((f) => f.endsWith(".sec") && !beforeHl2.has(f))!;
    const decoyRevoke = path.join(dataDir, "decoy-hl-revoke.txt");
    fs.writeFileSync(decoyRevoke, "VICTIM_REVOKE_INODE_INTACT", { mode: 0o600 });
    fs.chmodSync(decoyRevoke, 0o600);
    fs.unlinkSync(path.join(valsDir, hl2Entry));
    fs.linkSync(decoyRevoke, path.join(valsDir, hl2Entry));
    await assert.rejects(() => daemon.vault.resolveSecretValue({ id: hl2Id, callerSpaceId: "spc_r2_a" }), /hard-linked/i);
    const revRes = await apiJson(daemon.url, ADMIN_TOK, "DELETE", `/api/secrets/${hl2Id}?callerSpaceId=spc_r2_a`);
    assert.equal(revRes.status, 200);
    assert.equal(fs.readFileSync(decoyRevoke, "utf8"), "VICTIM_REVOKE_INODE_INTACT");

    // 7. R3-B1 & NB-R3-3: Busy ime.sqlite reader on DELETE /api/ime/events (503) AND POST /api/ime/disconnect {shredCompartment:true} (503 + durable pending marker + startup auto-recovery to 0 live bytes!)
    const discCanary = "CANARY_R3B1_IME_DISCONNECT_WAL_8842";
    const gDisc = daemon.imePairing.createPairingGrant({ origin: daemon.url });
    const kpDisc = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    const tokDisc = daemon.imePairing.exchangePairingToken({
      pairingToken: gDisc.oneTimeToken,
      dpopProof: createDpopProof({ privateKey: kpDisc.privateKey, publicKey: kpDisc.publicKey, htm: "POST", htu: `${daemon.url}/oauth/token` }),
      method: "POST",
      url: `${daemon.url}/oauth/token`,
    });
    const ingDisc = await apiJson(
      daemon.url,
      null,
      "POST",
      "/api/ime/events",
      {
        clientEventId: "evt_r3b1_disc",
        type: "typing_capture",
        text: `明天把 ${discCanary} 发给你`,
        appPackage: "com.example.chat",
        capturedAtMs: Date.now(),
        isSensitiveField: false,
      },
      {
        authorization: `DPoP ${tokDisc.accessToken}`,
        dpop: createDpopProof({
          privateKey: kpDisc.privateKey,
          publicKey: kpDisc.publicKey,
          htm: "POST",
          htu: `${daemon.url}/api/ime/events`,
          accessToken: tokDisc.accessToken,
        }),
      },
    );
    assert.equal(ingDisc.status, 201);
    const discEventId = String(ingDisc.json.eventId);

    // Seed a second event so disconnect still has a canary event in ime.sqlite after single-delete test
    const ingDisc2 = await apiJson(
      daemon.url,
      null,
      "POST",
      "/api/ime/events",
      {
        clientEventId: "evt_r3b1_disc_2",
        type: "typing_capture",
        text: `后天发给你 ${discCanary}`,
        appPackage: "com.example.chat",
        capturedAtMs: Date.now(),
        isSensitiveField: false,
      },
      {
        authorization: `DPoP ${tokDisc.accessToken}`,
        dpop: createDpopProof({
          privateKey: kpDisc.privateKey,
          publicKey: kpDisc.publicKey,
          htm: "POST",
          htu: `${daemon.url}/api/ime/events`,
          accessToken: tokDisc.accessToken,
        }),
      },
    );
    assert.equal(ingDisc2.status, 201);

    const imeBusy = openBusyReader(path.join(dataDir, "ime.sqlite"));
    try {
      // NB-R3-3: DELETE /api/ime/events fails closed with 503 when ime.sqlite has a busy reader
      const delBusy = await apiJson(
        daemon.url,
        null,
        "DELETE",
        `/api/ime/events?eventId=${encodeURIComponent(discEventId)}`,
        undefined,
        {
          authorization: `DPoP ${tokDisc.accessToken}`,
          dpop: createDpopProof({
            privateKey: kpDisc.privateKey,
            publicKey: kpDisc.publicKey,
            htm: "DELETE",
            htu: `${daemon.url}/api/ime/events`,
            accessToken: tokDisc.accessToken,
          }),
        },
      );
      assert.equal(delBusy.status, 503, `Expected 503 on busy DELETE /api/ime/events, got ${delBusy.status}: ${delBusy.text}`);

      // R3-B1: POST /api/ime/disconnect {shredCompartment:true} under busy ime.sqlite returns 503 AND records pending_shred_compartments!
      const discBusy = await apiJson(
        daemon.url,
        null,
        "POST",
        "/api/ime/disconnect",
        { deviceId: tokDisc.deviceId, shredCompartment: true },
        {
          authorization: `DPoP ${tokDisc.accessToken}`,
          dpop: createDpopProof({
            privateKey: kpDisc.privateKey,
            publicKey: kpDisc.publicKey,
            htm: "POST",
            htu: `${daemon.url}/api/ime/disconnect`,
            accessToken: tokDisc.accessToken,
          }),
        },
      );
      assert.equal(discBusy.status, 503, `Expected 503 on busy disconnect shred, got ${discBusy.status}: ${discBusy.text}`);

      const pendingDisc = await apiJson(daemon.url, ADMIN_TOK, "GET", "/api/compartments/pending-shred");
      assert.ok(
        (pendingDisc.json.pendingShredCompartments as Array<{ compartmentId: string }>).some(
          (p) => p.compartmentId === tokDisc.compartmentId,
        ),
        "R3-B1: pending_shred_compartments MUST durably record device compartment on busy disconnect",
      );
    } finally {
      imeBusy.exec("ROLLBACK");
      imeBusy.close();
    }

    // Restart daemon after busy reader closes -> startup recovery automatically finishes device compartment shred to 0 live bytes!
    await daemon.close();
    const restarted = await createDaemon({
      dataDir,
      port: 0,
      authenticator: makeMultiPrincipalAuth("spc_r2_a"),
    });
    try {
      const pendingAfterBoot = await apiJson(restarted.url, ADMIN_TOK, "GET", "/api/compartments/pending-shred");
      assert.equal(
        (pendingAfterBoot.json.pendingShredCompartments as Array<{ compartmentId: string }>).some(
          (p) => p.compartmentId === tokDisc.compartmentId,
        ),
        false,
        "Startup recovery must clear device pending_shred marker once reader is gone",
      );
      assert.deepStrictEqual(scanDirForUtf8Marker(dataDir, discCanary), [], "0 live WAL bytes must remain after recovery");
    } finally {
      await restarted.close();
    }
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});
