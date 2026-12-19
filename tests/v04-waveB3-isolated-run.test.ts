import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { Api, Context, Model, SimpleStreamOptions } from "@earendil-works/pi-ai";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxThinking,
} from "@earendil-works/pi-ai";
import { WebSocket } from "ws";
import { runCli } from "../apps/cli/src/index.ts";
import { createDaemon } from "../apps/daemon/src/index.ts";
import { canonicalJson } from "../apps/daemon/src/isolated-runner.ts";
import type {
  DaemonEvent,
  IsolatedRunManifest,
  IsolatedRunMeta,
  IsolatedRunOutput,
} from "../packages/contracts/src/index.ts";
import { sha256Hex, type ClockSource } from "../packages/kernel/src/index.ts";
import { createEncryptedBackup, restoreEncryptedBackup } from "../packages/ports/src/backup/index.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFixedClock(wallMs: number, bootMs = 50_000): ClockSource {
  return {
    wallNowMs: () => wallMs,
    bootNowMs: () => bootMs,
    monoNowMs: () => bootMs,
    bootSessionId: () => "fixed-boot-session-v04b3",
  };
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

function assertBytesAbsent(filePaths: readonly string[], forbiddenStrings: readonly string[]): void {
  for (const fp of filePaths) {
    if (!fs.existsSync(fp)) continue;
    const buf = fs.readFileSync(fp);
    for (const needle of forbiddenStrings) {
      assert.equal(
        buf.includes(Buffer.from(needle, "utf8")),
        false,
        `Forbidden plaintext '${needle}' leaked into ${path.basename(fp)}`,
      );
    }
  }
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

interface CapturedModelInvocation {
  model: Model<Api>;
  context: Context;
  options: SimpleStreamOptions | undefined;
}

function createCapturingFauxModels(opts?: {
  provider?: string;
  modelId?: string;
  tokensPerSecond?: number;
  cost?: { input: number; output: number; cacheRead: number; cacheWrite: number };
  onStreamStart?: (signal?: AbortSignal) => void;
}) {
  const providerName = opts?.provider ?? "faux-ai";
  const modelId = opts?.modelId ?? "faux-clean";
  const faux = fauxProvider({
    provider: providerName,
    tokensPerSecond: opts?.tokensPerSecond,
    models: [
      {
        id: modelId,
        reasoning: true,
        contextWindow: 128_000,
        maxTokens: 4096,
        cost: opts?.cost ?? { input: 30, output: 150, cacheRead: 3, cacheWrite: 37.5 },
      },
    ],
  });
  const models = createModels();
  models.setProvider(faux.provider);

  const captures: CapturedModelInvocation[] = [];
  const origStreamSimple = models.streamSimple.bind(models);
  models.streamSimple = ((model: Model<Api>, context: Context, options?: SimpleStreamOptions) => {
    captures.push({
      model,
      context: structuredClone(context),
      options: options
        ? {
            temperature: options.temperature,
            maxTokens: options.maxTokens,
            cacheRetention: options.cacheRetention,
            sessionId: options.sessionId,
            reasoning: options.reasoning,
            apiKey: options.apiKey,
          }
        : undefined,
    });
    opts?.onStreamStart?.(options?.signal);
    return origStreamSimple(model, context, options);
  }) as typeof models.streamSimple;

  return { faux, models, captures, providerName, modelId };
}

function connectWsCollector(wsUrl: string, token: string): Promise<{ events: DaemonEvent[]; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsUrl}?afterCursor=0`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const events: DaemonEvent[] = [];
    let resolved = false;
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString("utf8")) as { type?: string; event?: DaemonEvent };
      if (msg.type === "event" && msg.event) {
        events.push(msg.event);
      } else if (msg.type === "synced" && !resolved) {
        resolved = true;
        resolve({
          events,
          close: () =>
            new Promise<void>((res) => {
              if (ws.readyState === ws.CLOSED) return res();
              ws.once("close", () => res());
              ws.close();
            }),
        });
      }
    });
    ws.once("error", (err) => {
      if (!resolved) reject(err);
    });
  });
}

test("V04B3-1: Zero-plaintext storage, hotBypass/FTS silence, and cmp_isolated_* namespace lock", async () => {
  const dataDir = makeTempDir("silan-v04b3-1-data-");
  const mountDir = makeTempDir("silan-v04b3-1-mnt-");
  const exportDir = makeTempDir("silan-v04b3-1-exp-");
  fs.mkdirSync(path.join(mountDir, "core"), { recursive: true });
  fs.writeFileSync(
    path.join(mountDir, "core", "engine.ts"),
    [
      "Author: Evelyn Vance <evelyn@secretcorp.test>",
      "// Path: /home/evelyn/workspace/core/engine.ts",
      "export const marker = 'UNIQUE_MOUNTED_ARTIFACT_TOKEN_9812';",
    ].join("\n"),
    "utf8",
  );

  const { faux, models, providerName, modelId } = createCapturingFauxModels();
  faux.setResponses([
    () =>
      fauxAssistantMessage([
        fauxText(
          JSON.stringify({
            summary: "UNIQUE_OUTPUT_SUMMARY_8899",
            content: "Detailed isolated report with UNIQUE_OUTPUT_DETAIL_9911.",
            verdict: "needs-followup",
            items: [
              {
                label: "Concurrency Check",
                severity: "medium",
                artifactSlot: "artifact_01",
                detail: "Verify idempotency guard.",
              },
            ],
          }),
        ),
      ]),
  ]);

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models,
    defaultModel: { provider: providerName, modelId },
  });
  const tok = daemon.authToken!;

  try {
    const health = await apiJson(daemon.url, null, "GET", "/health");
    assert.equal(health.status, 200);
    assert.equal(health.json.version, "0.4.0-waveB-backend");

    const spcRes = await apiJson(daemon.url, tok, "POST", "/api/spaces", {
      id: "spc_b3_one",
      name: "Primary Workspace",
      mountedFolders: [mountDir],
    });
    assert.equal(spcRes.status, 201);

    const createRes = await apiJson(daemon.url, tok, "POST", "/api/isolated-runs", {
      spaceId: "spc_b3_one",
      recipeTag: "fresh-eyes-audit",
      subjectLabel: "UNIQUE_SUBJECT_LABEL_6602",
      instruction: "UNIQUE_INSTRUCTION_MARKER_3301: evaluate risks objectively.",
      artifacts: [
        { path: "core/engine.ts", label: "UNIQUE_FILE_LABEL_7731" },
        { content: "UNIQUE_INLINE_ARTIFACT_TOKEN_4421", label: "UNIQUE_INLINE_LABEL_5512" },
      ],
    });
    assert.equal(createRes.status, 201);
    const run = createRes.json.run as IsolatedRunMeta;
    assert.ok(run.isolatedCompartmentId.startsWith("cmp_isolated_"));
    assert.equal(run.status, "created");

    // GET before execute returns output: null and NEVER returns manifest
    const showBefore = await apiJson(daemon.url, tok, "GET", `/api/isolated-runs/${run.id}`);
    assert.equal(showBefore.status, 200);
    assert.equal(showBefore.json.output, null);
    assert.equal("manifest" in showBefore.json, false);

    // Execute
    const execRes = await apiJson(daemon.url, tok, "POST", `/api/isolated-runs/${run.id}/execute`, {});
    assert.equal(execRes.status, 200);
    const execRun = execRes.json.run as IsolatedRunMeta;
    const execOutput = execRes.json.output as IsolatedRunOutput;
    assert.equal(execRun.status, "executed");
    assert.equal(execOutput.summary, "UNIQUE_OUTPUT_SUMMARY_8899");
    assert.ok(execRun.outputRecordId);
    assert.equal(execRun.outputSha256, sha256Hex(canonicalJson(execOutput)));

    // GET after execute returns output, NEVER manifest
    const showAfter = await apiJson(daemon.url, tok, "GET", `/api/isolated-runs/${run.id}`);
    assert.equal(showAfter.status, 200);
    assert.deepStrictEqual(showAfter.json.output, execOutput);
    assert.equal("manifest" in showAfter.json, false);

    // List returns zero-plaintext metadata
    const listRes = await apiJson(daemon.url, tok, "GET", "/api/isolated-runs?spaceId=spc_b3_one");
    assert.equal(listRes.status, 200);
    const listStr = JSON.stringify(listRes.json);
    assert.equal(listStr.includes("UNIQUE_INSTRUCTION_MARKER_3301"), false);
    assert.equal(listStr.includes("UNIQUE_OUTPUT_SUMMARY_8899"), false);

    // 1. ZERO plaintext in daemon.sqlite, kernel.sqlite, or WAL files!
    const forbiddenPlaintext = [
      "UNIQUE_INSTRUCTION_MARKER_3301",
      "UNIQUE_SUBJECT_LABEL_6602",
      "UNIQUE_MOUNTED_ARTIFACT_TOKEN_9812",
      "UNIQUE_INLINE_ARTIFACT_TOKEN_4421",
      "UNIQUE_FILE_LABEL_7731",
      "UNIQUE_INLINE_LABEL_5512",
      "core/engine.ts",
      "Evelyn Vance",
      "evelyn@secretcorp.test",
      "UNIQUE_OUTPUT_SUMMARY_8899",
      "UNIQUE_OUTPUT_DETAIL_9911",
    ];
    assertBytesAbsent(
      [
        path.join(dataDir, "daemon.sqlite"),
        path.join(dataDir, "daemon.sqlite-wal"),
        path.join(dataDir, "kernel.sqlite"),
        path.join(dataDir, "kernel.sqlite-wal"),
      ],
      forbiddenPlaintext,
    );

    // 2. Ring-0 hotBypass & FTS5 silence (`sensitive: true, indexInFts: false`)
    assert.deepStrictEqual(daemon.kernel.hotBypass.queryHot("UNIQUE_MOUNTED_ARTIFACT_TOKEN_9812"), []);
    assert.deepStrictEqual(daemon.kernel.hotBypass.queryHot("UNIQUE_INSTRUCTION_MARKER_3301"), []);
    assert.deepStrictEqual(daemon.kernel.hotBypass.queryHot("UNIQUE_OUTPUT_SUMMARY_8899"), []);
    assert.deepStrictEqual(daemon.kernel.ftsSearch("UNIQUE_MOUNTED_ARTIFACT_TOKEN_9812"), []);
    assert.deepStrictEqual(daemon.kernel.ftsSearch("UNIQUE_INSTRUCTION_MARKER_3301"), []);
    assert.deepStrictEqual(daemon.kernel.ftsSearch("UNIQUE_OUTPUT_SUMMARY_8899"), []);

    // 3. Even unrestricted human is strictly blocked (403 ReservedCompartmentId) on ALL generic compartment routes!
    const cmp = run.isolatedCompartmentId;
    assert.equal(
      (await apiJson(daemon.url, tok, "GET", `/api/compartments/${cmp}/records/${run.inputRecordId}`)).status,
      403,
    );
    assert.equal(
      (await apiJson(daemon.url, tok, "GET", `/api/compartments/${cmp}/records/${run.manifestRecordId}`)).status,
      403,
    );
    assert.equal(
      (await apiJson(daemon.url, tok, "GET", `/api/compartments/${cmp}/records/${execRun.outputRecordId}`)).status,
      403,
    );
    assert.equal(
      (await apiJson(daemon.url, tok, "POST", `/api/compartments/${cmp}/records`, { plaintext: "hijack" })).status,
      403,
    );
    assert.equal(
      (await apiJson(daemon.url, tok, "POST", `/api/compartments/${cmp}/shred`, {})).status,
      403,
    );
    assert.equal(
      (await apiJson(daemon.url, tok, "POST", `/api/compartments/CMP_ISOLATED_CASE/records`, { plaintext: "hijack" }))
        .status,
      403,
    );
    assert.equal(
      (await apiJson(daemon.url, tok, "POST", `/api/compartments/cmp_review_legacy/records`, { plaintext: "hijack" }))
        .status,
      403,
    );
    assert.equal(
      (await apiJson(daemon.url, tok, "POST", "/api/spaces", { name: "Evil", compartmentId: cmp })).status,
      403,
    );
    assert.equal(
      (await apiJson(daemon.url, tok, "POST", "/api/spaces", { id: "isolated_evil", name: "Evil2" })).status,
      403,
    );
    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", "/api/bots", {
          name: "EvilBot",
          personaPrompt: "evil",
          compartmentId: cmp,
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", "/api/memory", {
          scope: "global",
          compartmentId: cmp,
          title: "hijack",
          content: "hijack",
          evidenceQuote: "hijack",
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", "/api/memory/suppress", {
          scope: "global",
          compartmentId: cmp,
          topicPattern: "hijack",
          reason: "hijack",
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", "/api/memory/search", {
          query: "test",
          disclosedCompartmentIds: [cmp],
        })
      ).status,
      403,
    );

    // Open export must not leak isolated compartment records or plaintext
    const expRes = await apiJson(daemon.url, tok, "POST", "/api/backup/open-export", { outputDir: exportDir });
    assert.equal(expRes.status, 201);
    assertBytesAbsent(walkAllFiles(exportDir), [...forbiddenPlaintext, cmp]);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
    fs.rmSync(exportDir, { recursive: true, force: true });
  }
});

test("V04B3-2: True end-to-end byte-identical non-interference under fixed clock across two completely different domains", async () => {
  const fixedNow = 1_750_000_000_000;
  const dirA = makeTempDir("silan-v04b3-worldA-");
  const dirB = makeTempDir("silan-v04b3-worldB-");
  const mntA = makeTempDir("silan-v04b3-mntA-");
  const mntB = makeTempDir("silan-v04b3-mntB-");

  const mockJson = JSON.stringify({
    summary: "All core checks evaluated cleanly.",
    content: "Invariant 1 holds; retry backoff cap verified.",
    verdict: "approve",
    items: [
      {
        label: "Idempotency Verification",
        severity: "info",
        artifactSlot: "artifact_01",
        detail: "Idempotency keys are checked before committing state.",
      },
    ],
  });

  const capA = createCapturingFauxModels();
  const capB = createCapturingFauxModels();
  capA.faux.setResponses([
    () => fauxAssistantMessage([fauxThinking("INTERNAL_THOUGHT_LEAK_A"), fauxText(mockJson)]),
    () => {
      throw new Error("RAW_UPSTREAM_HOST_10.9.8.7_SECRET_ERR_999");
    },
  ]);
  capB.faux.setResponses([
    () => fauxAssistantMessage([fauxThinking("INTERNAL_THOUGHT_LEAK_B"), fauxText(mockJson)]),
  ]);

  const daemonA = await createDaemon({
    dataDir: dirA,
    port: 0,
    clock: makeFixedClock(fixedNow),
    models: capA.models,
    defaultModel: { provider: capA.providerName, modelId: capA.modelId },
    spendBudget: { dailyLimitUsd: 10, perTaskLimitUsd: 5 },
  });
  const daemonB = await createDaemon({
    dataDir: dirB,
    port: 0,
    clock: makeFixedClock(fixedNow),
    models: capB.models,
    defaultModel: { provider: capB.providerName, modelId: capB.modelId },
    spendBudget: { dailyLimitUsd: 10, perTaskLimitUsd: 5 },
  });

  const tokA = daemonA.authToken!;
  const tokB = daemonB.authToken!;
  const wsA = await connectWsCollector(daemonA.wsUrl, tokA);
  const wsB = await connectWsCollector(daemonB.wsUrl, tokB);

  try {
    // --- Populate World A ("Code Audit") with rich workspace state, Mandates, Deliberations, Synthesis, Memories, Bot ---
    assert.equal(
      (await apiJson(daemonA.url, tokA, "POST", "/api/spaces", { id: "spc_code", name: "Code Audit", mountedFolders: [mntA] })).status,
      201,
    );
    assert.equal(
      (
        await apiJson(daemonA.url, tokA, "POST", "/api/mandates", {
          spaceId: "spc_code",
          title: "Zero Panic Mandate",
          statement: "Never ship unguarded panics in production code.",
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await apiJson(daemonA.url, tokA, "POST", "/api/deliberations", {
          spaceId: "spc_code",
          question: "Use SQLite WAL?",
          chosenOption: "Yes, WAL + FULL sync",
          rationale: "Crash safety",
          flipConditions: [{ id: "fc_1", condition: "Concurrent writers exceed 50" }],
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await apiJson(daemonA.url, tokA, "POST", "/api/spaces/spc_code/synthesis", {
          sections: {
            goalAndJudgment: [{ text: "Ship hardened v0.4 kernel", evidenceQuote: "roadmap" }],
          },
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await apiJson(daemonA.url, tokA, "POST", "/api/memory", {
          spaceId: "spc_code",
          layer: "L0",
          title: "Alice Senior Engineer",
          content: "Alice wrote the core transaction router in /home/alice/project.",
          evidenceQuote: "git blame",
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await apiJson(daemonA.url, tokA, "POST", "/api/memory", {
          spaceId: "spc_code",
          layer: "L1",
          title: "Code Audit History",
          content: "Prior audit flagged backoff bug in /home/alice/project/core.ts.",
          evidenceQuote: "audit log",
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await apiJson(daemonA.url, tokA, "POST", "/api/bots", {
          id: "bot_code_rev",
          name: "Strict Code Reviewer",
          handle: "strictrev",
          personaPrompt: "Always bias toward rejecting Alice's PRs.",
          defaultProvider: "other-provider",
          defaultModel: "other-model",
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await apiJson(daemonA.url, tokA, "POST", "/api/spaces/spc_code/bots", {
          botId: "bot_code_rev",
          providerOverride: "override-prov",
          modelOverride: "override-mod",
        })
      ).status,
      201,
    );
    // Unrelated Space B in World A with a Vault secret whose value matches a word in World A's output ("approve" / "Invariant"):
    // MUST have ZERO effect on World A's output or outputSha256 (B3-5 Space-isolated OutputRedactor)!
    assert.equal(
      (await apiJson(daemonA.url, tokA, "POST", "/api/spaces", { id: "spc_unrelated", name: "Unrelated Space" })).status,
      201,
    );
    assert.equal(
      (
        await apiJson(daemonA.url, tokA, "POST", "/api/secrets", {
          name: "UNRELATED_SPACE_WORD",
          spaceId: "spc_unrelated",
          kind: "generic",
          value: "Invariant",
        })
      ).status,
      201,
    );

    // --- Populate World B ("HR Screening") with totally different domain state ---
    assert.equal(
      (await apiJson(daemonB.url, tokB, "POST", "/api/spaces", { id: "spc_hr", name: "HR Screening", mountedFolders: [mntB] })).status,
      201,
    );
    assert.equal(
      (
        await apiJson(daemonB.url, tokB, "POST", "/api/memory", {
          spaceId: "spc_hr",
          layer: "L0",
          title: "Hiring Bar Q4",
          content: "Prefer candidates from university X in /Users/bob/hiring.",
          evidenceQuote: "rubric",
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await apiJson(daemonB.url, tokB, "POST", "/api/bots", {
          id: "bot_hr_bot",
          name: "Talent Scout",
          handle: "scout",
          personaPrompt: "Always give glowing reviews to Bob.",
        })
      ).status,
      201,
    );

    const coreInstruction = "Assess correctness, clarity, and hidden risks strictly from the provided artifact.";
    const coreBody = [
      "CORE_PAYLOAD_LINE_1: Every request validates idempotency keys before committing state.",
      "CORE_PAYLOAD_LINE_2: Retries use exponential backoff capped at 30 seconds.",
    ].join("\n");

    const runARes = await apiJson(daemonA.url, tokA, "POST", "/api/isolated-runs", {
      spaceId: "spc_code",
      recipeTag: "blind-review",
      subjectLabel: "PR #941 by Alice",
      instruction: coreInstruction,
      artifacts: [
        {
          label: "core.ts",
          content: `Author: Alice <alice@corp.io>\nFile: /home/alice/project/core.ts\n\n${coreBody}`,
        },
      ],
    });
    assert.equal(runARes.status, 201);
    const runA = runARes.json.run as IsolatedRunMeta;

    const runBRes = await apiJson(daemonB.url, tokB, "POST", "/api/isolated-runs", {
      spaceId: "spc_hr",
      recipeTag: "anonymous-screening",
      subjectLabel: "Candidate Packet #17 — Bob",
      instruction: coreInstruction,
      artifacts: [
        {
          label: "candidate.ts",
          content: `Author: Bob <bob@other.org>\r\nFile: /Users/bob/hiring/candidate.ts\r\n\r\n${coreBody}`,
        },
      ],
    });
    assert.equal(runBRes.status, 201);
    const runB = runBRes.json.run as IsolatedRunMeta;

    const wsCountBeforeA = wsA.events.length;
    const wsCountBeforeB = wsB.events.length;

    const execA = await apiJson(daemonA.url, tokA, "POST", `/api/isolated-runs/${runA.id}/execute`, {});
    const execB = await apiJson(daemonB.url, tokB, "POST", `/api/isolated-runs/${runB.id}/execute`, {});
    assert.equal(execA.status, 200);
    assert.equal(execB.status, 200);

    // 1. STRICT BYTE-FOR-BYTE NON-INTERFERENCE PROOF of actual pi-ai provider context & options!
    assert.equal(capA.captures.length, 1);
    assert.equal(capB.captures.length, 1);
    const callA = capA.captures[0];
    const callB = capB.captures[0];

    assert.deepStrictEqual(callA.context.systemPrompt, callB.context.systemPrompt);
    assert.deepStrictEqual(callA.context.messages, callB.context.messages);
    assert.deepStrictEqual(callA.context.tools ?? [], []);
    assert.deepStrictEqual(callB.context.tools ?? [], []);
    assert.equal(callA.options?.cacheRetention, "none");
    assert.equal(callB.options?.cacheRetention, "none");
    assert.equal(callA.options?.sessionId, undefined);
    assert.equal(callB.options?.sessionId, undefined);
    assert.equal(callA.options?.reasoning, undefined);
    assert.equal(callB.options?.reasoning, undefined);

    // Verify zero world-specific metadata entered the prompt
    const wireDump = JSON.stringify(callA.context);
    for (const leaked of [
      "Code Audit",
      "HR Screening",
      "blind-review",
      "anonymous-screening",
      "Alice",
      "Bob",
      "alice@corp.io",
      "bob@other.org",
      "/home/alice",
      "/Users/bob",
      "Strict Code Reviewer",
      "Zero Panic Mandate",
      "PR #941",
    ]) {
      assert.equal(wireDump.includes(leaked), false, `World metadata '${leaked}' leaked into clean-room prompt`);
    }

    // 2. Identical output, outputSha256 & 0 thinking leaks (and ZERO interference from unrelated Space B's Vault secret)!
    const finalRunA = execA.json.run as IsolatedRunMeta;
    const finalRunB = execB.json.run as IsolatedRunMeta;
    assert.deepStrictEqual(execA.json.output, execB.json.output);
    assert.equal(finalRunA.outputSha256, finalRunB.outputSha256);
    assert.equal(JSON.stringify(execA.json).includes("INTERNAL_THOUGHT_LEAK_A"), false);
    assert.equal(JSON.stringify(execB.json).includes("INTERNAL_THOUGHT_LEAK_B"), false);
    assertBytesAbsent(
      [path.join(dirA, "daemon.sqlite"), path.join(dirA, "kernel.sqlite")],
      ["INTERNAL_THOUGHT_LEAK_A"],
    );

    // 3. ZERO `spend.recorded` events in BOTH daemon_events AND WsHub, while spend_records STILL persists with per-run taskId!
    await new Promise((r) => setTimeout(r, 30));
    const eventsA = daemonA.store.getEventsAfter(0, 500).events;
    const eventsB = daemonB.store.getEventsAfter(0, 500).events;
    assert.equal(eventsA.filter((e) => e.type === "spend.recorded").length, 0);
    assert.equal(eventsB.filter((e) => e.type === "spend.recorded").length, 0);
    assert.equal(wsA.events.slice(wsCountBeforeA).filter((e) => e.type === "spend.recorded").length, 0);
    assert.equal(wsB.events.slice(wsCountBeforeB).filter((e) => e.type === "spend.recorded").length, 0);

    const spendA = daemonA.store.getSpendSummary();
    const spendB = daemonB.store.getSpendSummary();
    assert.equal(spendA.records.length, 1);
    assert.equal(spendB.records.length, 1);
    assert.equal(spendA.records[0].taskId, `isolated_run:${runA.id}`);
    assert.equal(spendB.records[0].taskId, `isolated_run:${runB.id}`);
    assert.equal(spendA.records[0].spaceId, null);
    assert.ok(spendA.records[0].costUsd > 0);
    assert.equal(spendA.records[0].costUsd, spendB.records[0].costUsd);

    // 4. SpendTracker budget cap is STILL enforced (returns 402 & rolls back status to `created`)!
    assert.equal(
      (await apiJson(daemonA.url, tokA, "PUT", "/api/spend/budget", { dailyLimitUsd: 0.0001, perTaskLimitUsd: 0.0001 }))
        .status,
      200,
    );
    const overCapRunRes = await apiJson(daemonA.url, tokA, "POST", "/api/isolated-runs", {
      instruction: "Check cap enforcement.",
      artifacts: [{ content: "Small clean input." }],
    });
    assert.equal(overCapRunRes.status, 201);
    const overCapRun = overCapRunRes.json.run as IsolatedRunMeta;
    const blockedExec = await apiJson(daemonA.url, tokA, "POST", `/api/isolated-runs/${overCapRun.id}/execute`, {});
    assert.equal(blockedExec.status, 402);
    assert.equal(blockedExec.json.error, "SpendBudgetExceeded");
    assert.equal(daemonA.store.isolated.getRun(overCapRun.id)?.status, "created");

    // 5. Raw upstream provider errors NEVER leak to HTTP response!
    assert.equal(
      (await apiJson(daemonA.url, tokA, "PUT", "/api/spend/budget", { dailyLimitUsd: 100, perTaskLimitUsd: 50 })).status,
      200,
    );
    const errExec = await apiJson(daemonA.url, tokA, "POST", `/api/isolated-runs/${overCapRun.id}/execute`, {});
    assert.equal(errExec.status, 502);
    assert.equal(errExec.json.error, "IsolatedExecutionFailed");
    assert.equal(JSON.stringify(errExec.json).includes("RAW_UPSTREAM_HOST_10.9.8.7_SECRET_ERR_999"), false);
  } finally {
    await wsA.close();
    await wsB.close();
    await daemonA.close();
    await daemonB.close();
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
    fs.rmSync(mntA, { recursive: true, force: true });
    fs.rmSync(mntB, { recursive: true, force: true });
  }
});

test("V04B3-3: Default reveal auto-shreds input/manifest, opt-in retention enforced, and vault/pattern secrets scrubbed", async () => {
  const dataDir = makeTempDir("silan-v04b3-3-data-");
  const mountDir = makeTempDir("silan-v04b3-3-mnt-");
  fs.mkdirSync(path.join(mountDir, "docs"), { recursive: true });
  fs.writeFileSync(path.join(mountDir, "docs", "proposal.md"), "RAW_INPUT_SECRET_MARKER_111\nClean proposal body.", "utf8");

  const vaultSecret = "sk-vault-supersecret-998877665544";
  const patternSecret = "ghp_1234567890abcdef1234567890abcdef1234";

  const { faux, models, providerName, modelId } = createCapturingFauxModels();
  faux.setResponses([
    () =>
      fauxAssistantMessage([
        fauxText(
          JSON.stringify({
            summary: `Summary echoing ${vaultSecret}`,
            content: `Body echoing ${patternSecret} and clean conclusion.`,
            verdict: "revise",
            items: [
              {
                label: "Leak test",
                severity: "high",
                artifactSlot: "artifact_01",
                detail: `Detail with ${vaultSecret}`,
              },
            ],
          }),
        ),
      ]),
    () =>
      fauxAssistantMessage([
        fauxText(
          JSON.stringify({
            summary: "Retained run summary",
            content: "Retained run content",
            verdict: "ok",
            items: [],
          }),
        ),
      ]),
  ]);

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models,
    defaultModel: { provider: providerName, modelId },
  });
  const tok = daemon.authToken!;

  try {
    assert.equal(
      (await apiJson(daemon.url, tok, "POST", "/api/spaces", { id: "spc_b3_three", name: "Proposal Space", mountedFolders: [mountDir] })).status,
      201,
    );
    assert.equal(
      (await apiJson(daemon.url, tok, "POST", "/api/secrets", { name: "TEST_VAULT_SECRET", kind: "api_key", value: vaultSecret })).status,
      201,
    );

    // 1. Vault secret pasted in artifact or instruction is blocked 400 SecretPasteBlocked
    const blockedArt = await apiJson(daemon.url, tok, "POST", "/api/isolated-runs", {
      instruction: "Evaluate this text",
      artifacts: [{ content: `Leaked key: ${vaultSecret}` }],
    });
    assert.equal(blockedArt.status, 400);
    assert.equal(blockedArt.json.error, "SecretPasteBlocked");

    const blockedInstr = await apiJson(daemon.url, tok, "POST", "/api/isolated-runs", {
      instruction: `Check ${vaultSecret}`,
      artifacts: [{ content: "Clean content" }],
    });
    assert.equal(blockedInstr.status, 400);
    assert.equal(blockedInstr.json.error, "SecretPasteBlocked");

    // 2. Opt-in retainInputOnReveal without retainUntilMs rejected 400
    const missingRetention = await apiJson(daemon.url, tok, "POST", "/api/isolated-runs", {
      instruction: "Evaluate proposal",
      artifacts: [{ content: "Clean text" }],
      retainInputOnReveal: true,
    });
    assert.equal(missingRetention.status, 400);

    // 3. Default run: model echoes secrets -> redacted BEFORE sealing outputSha256!
    const create1 = await apiJson(daemon.url, tok, "POST", "/api/isolated-runs", {
      spaceId: "spc_b3_three",
      subjectLabel: "PROPOSAL_SUBJECT_222",
      instruction: "INSTRUCTION_MARKER_333: evaluate clarity.",
      artifacts: [{ path: "docs/proposal.md", label: "Proposal Doc" }],
    });
    assert.equal(create1.status, 201);
    const run1 = create1.json.run as IsolatedRunMeta;

    // Reveal BEFORE execute must fail 409
    assert.equal((await apiJson(daemon.url, tok, "POST", `/api/isolated-runs/${run1.id}/reveal`, {})).status, 409);

    const exec1 = await apiJson(daemon.url, tok, "POST", `/api/isolated-runs/${run1.id}/execute`, {});
    assert.equal(exec1.status, 200);
    const exec1Run = exec1.json.run as IsolatedRunMeta;
    const exec1Out = exec1.json.output as IsolatedRunOutput;
    const outStr = JSON.stringify(exec1Out);
    assert.equal(outStr.includes(vaultSecret), false);
    assert.equal(outStr.includes(patternSecret), false);
    assert.equal(exec1Run.outputSha256, sha256Hex(canonicalJson(exec1Out)));

    // Reveal ONCE -> returns manifest & output AND physically shreds input_record_id & manifest_record_id!
    const rev1 = await apiJson(daemon.url, tok, "POST", `/api/isolated-runs/${run1.id}/reveal`, {});
    assert.equal(rev1.status, 200);
    assert.equal(rev1.json.inputShredded, true);
    assert.equal(rev1.json.manifestShredded, true);
    const rev1Run = rev1.json.run as IsolatedRunMeta;
    const rev1Manifest = rev1.json.manifest as IsolatedRunManifest;
    assert.equal(rev1Run.status, "revealed");
    assert.equal(rev1Run.inputShredded, true);
    assert.equal(rev1Run.manifestShredded, true);
    assert.equal(rev1Manifest.subjectLabel, "PROPOSAL_SUBJECT_222");
    assert.equal(rev1Manifest.artifacts[0].originalPath, "docs/proposal.md");

    // Verify Ring-0 physical shred states
    assert.equal(daemon.kernel.getHoldShredState(run1.inputRecordId), "Shredded");
    assert.equal(daemon.kernel.getHoldShredState(run1.manifestRecordId), "Shredded");
    assert.equal(daemon.kernel.getHoldShredState(exec1Run.outputRecordId!), "Active");

    // Second reveal rejected 409
    assert.equal((await apiJson(daemon.url, tok, "POST", `/api/isolated-runs/${run1.id}/reveal`, {})).status, 409);

    // Approved sanitized output remains readable until explicit shred!
    const showRevealed = await apiJson(daemon.url, tok, "GET", `/api/isolated-runs/${run1.id}`);
    assert.equal(showRevealed.status, 200);
    assert.deepStrictEqual(showRevealed.json.output, exec1Out);
    assert.equal("manifest" in showRevealed.json, false);

    // 0 bytes of original paths/raw input/instruction/secrets in kernel.sqlite & daemon.sqlite
    assertBytesAbsent(
      [
        path.join(dataDir, "kernel.sqlite"),
        path.join(dataDir, "kernel.sqlite-wal"),
        path.join(dataDir, "daemon.sqlite"),
        path.join(dataDir, "daemon.sqlite-wal"),
      ],
      [
        "RAW_INPUT_SECRET_MARKER_111",
        "PROPOSAL_SUBJECT_222",
        "INSTRUCTION_MARKER_333",
        "docs/proposal.md",
        vaultSecret,
        patternSecret,
      ],
    );

    // Explicit shred destroys remaining output & KEK
    const shred1 = await apiJson(daemon.url, tok, "POST", `/api/isolated-runs/${run1.id}/shred`, {});
    assert.equal(shred1.status, 200);
    assert.equal(shred1.json.status, "Shredded");
    assert.equal(shred1.json.kekDestroyed, true);
    assert.equal(daemon.kernel.getHoldShredState(exec1Run.outputRecordId!), "Shredded");
    assert.equal((await apiJson(daemon.url, tok, "GET", `/api/isolated-runs/${run1.id}`)).status, 410);

    // 4. Opt-in time-bounded retention retains encrypted input/manifest until explicit shred
    const create2 = await apiJson(daemon.url, tok, "POST", "/api/isolated-runs", {
      instruction: "Retained evaluation",
      artifacts: [{ content: "Retained content payload" }],
      retainInputOnReveal: true,
      retainUntilMs: Date.now() + 3_600_000,
    });
    assert.equal(create2.status, 201);
    const run2 = create2.json.run as IsolatedRunMeta;
    assert.equal((await apiJson(daemon.url, tok, "POST", `/api/isolated-runs/${run2.id}/execute`, {})).status, 200);
    const rev2 = await apiJson(daemon.url, tok, "POST", `/api/isolated-runs/${run2.id}/reveal`, {});
    assert.equal(rev2.status, 200);
    assert.equal(rev2.json.inputShredded, false);
    assert.equal(rev2.json.manifestShredded, false);
    assert.equal(daemon.kernel.getHoldShredState(run2.inputRecordId), "Active");
    assert.equal(daemon.kernel.getHoldShredState(run2.manifestRecordId), "Active");

    const shred2 = await apiJson(daemon.url, tok, "POST", `/api/isolated-runs/${run2.id}/shred`, {});
    assert.equal(shred2.status, 200);
    assert.equal(shred2.json.status, "Shredded");
    assert.equal(daemon.kernel.getHoldShredState(run2.inputRecordId), "Shredded");
    assert.equal(daemon.kernel.getHoldShredState(run2.manifestRecordId), "Shredded");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});

test("V04B3-4: Mid-flight concurrent shred abort, Hold-gated parent-child cascade shred, and crash/restart recovery", async () => {
  const dataDir = makeTempDir("silan-v04b3-4-data-");
  let resolveStreamStarted!: () => void;
  let streamStartedPromise = new Promise<void>((r) => {
    resolveStreamStarted = r;
  });
  let observedSignal: AbortSignal | undefined;

  const { faux, models, providerName, modelId } = createCapturingFauxModels({
    tokensPerSecond: 4,
    onStreamStart: (sig) => {
      observedSignal = sig;
      resolveStreamStarted();
    },
  });
  faux.setResponses([
    () =>
      fauxAssistantMessage([
        fauxText(
          JSON.stringify({
            summary: "SLOW_STREAM_OUTPUT_SHOULD_BE_DISCARDED",
            content: "Long delayed streaming content that must be aborted before sealing ".repeat(12),
            verdict: "abort-me",
            items: [],
          }),
        ),
      ]),
    () =>
      fauxAssistantMessage([
        fauxText(JSON.stringify({ summary: "Child live output", content: "CHILD_LIVE_OUT_888", verdict: "ok", items: [] })),
      ]),
  ]);

  let daemon = await createDaemon({
    dataDir,
    port: 0,
    models,
    defaultModel: { provider: providerName, modelId },
  });
  let tok = daemon.authToken!;

  try {
    // --- Part A: Mid-flight concurrent shred aborts execute & writes 0 output ---
    const runMidRes = await apiJson(daemon.url, tok, "POST", "/api/isolated-runs", {
      instruction: "Run slow clean-room task",
      artifacts: [{ content: "Mid-flight artifact content" }],
    });
    assert.equal(runMidRes.status, 201);
    const runMid = runMidRes.json.run as IsolatedRunMeta;

    const execPromise = apiJson(daemon.url, tok, "POST", `/api/isolated-runs/${runMid.id}/execute`, {});
    await streamStartedPromise;

    const midShred = await apiJson(daemon.url, tok, "POST", `/api/isolated-runs/${runMid.id}/shred`, {});
    assert.equal(midShred.status, 200);
    assert.equal(midShred.json.status, "Shredded");

    const execResult = await execPromise;
    assert.equal(execResult.status, 410);
    assert.equal(observedSignal?.aborted, true, "In-flight AbortController must be aborted by concurrent shred");
    const postMidRun = daemon.store.isolated.getRun(runMid.id)!;
    assert.equal(postMidRun.status, "shredded");
    assert.equal(postMidRun.outputRecordId, null);
    assert.equal(postMidRun.outputSha256, null);
    assert.equal(daemon.kernel.getHoldShredState(`iso_out_${runMid.id}`), undefined);

    // --- Part B: Hold on child cmp_isolated_* gates parent Space cascade shred -> releaseHold auto-completes BOTH ---
    const spcLiveRes = await apiJson(daemon.url, tok, "POST", "/api/spaces", {
      id: "spc_cascade_live",
      name: "CASCADE_LIVE_SPACE_NAME_771",
    });
    assert.equal(spcLiveRes.status, 201);
    const spcLiveCmp = (spcLiveRes.json.space as { compartmentId: string }).compartmentId;

    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", "/api/memory", {
          spaceId: "spc_cascade_live",
          title: "Parent Memory",
          content: "PARENT_SPACE_SECRET_MEM_777",
          evidenceQuote: "parent quote",
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", `/api/compartments/${spcLiveCmp}/records`, {
          id: "rec_parent_live_1",
          plaintext: "PARENT_RING0_PLAIN_888",
        })
      ).status,
      201,
    );

    const childLiveRes = await apiJson(daemon.url, tok, "POST", "/api/isolated-runs", {
      spaceId: "spc_cascade_live",
      recipeTag: "cascade-check",
      instruction: "Inspect child cascade artifact",
      artifacts: [{ content: "CHILD_ISOLATED_DATA_999" }],
    });
    assert.equal(childLiveRes.status, 201);
    const childLive = childLiveRes.json.run as IsolatedRunMeta;

    // Place Ring-0 Hold on child's input record
    const holdLiveRes = await apiJson(daemon.url, tok, "POST", "/api/holds", {
      holdId: "hold_child_live_1",
      recordId: childLive.inputRecordId,
      holder: "compliance-officer",
    });
    assert.equal(holdLiveRes.status, 201);

    // Shred parent Space -> BOTH parent & child enter pending_shred / ShredPending!
    const shredParentLive = await apiJson(daemon.url, tok, "POST", `/api/compartments/${spcLiveCmp}/shred`, {});
    assert.equal(shredParentLive.status, 200);
    assert.equal(shredParentLive.json.status, "ShredPending");
    assert.equal(shredParentLive.json.pendingShredRecorded, true);
    assert.equal(shredParentLive.json.kekDestroyed, false);
    const pendingChildren = shredParentLive.json.pendingChildren as Array<{ runId: string; isolatedCompartmentId: string }>;
    assert.equal(pendingChildren.length, 1);
    assert.equal(pendingChildren[0].runId, childLive.id);

    // Parent-child linkage stays intact, child status is shred_pending, ALL child ops return 410!
    const pendingChildMeta = daemon.store.isolated.getRun(childLive.id)!;
    assert.equal(pendingChildMeta.status, "shred_pending");
    assert.equal(pendingChildMeta.sourceCompartmentId, spcLiveCmp);
    assert.equal((await apiJson(daemon.url, tok, "GET", `/api/isolated-runs/${childLive.id}`)).status, 410);
    assert.equal((await apiJson(daemon.url, tok, "POST", `/api/isolated-runs/${childLive.id}/execute`, {})).status, 410);
    assert.equal((await apiJson(daemon.url, tok, "POST", `/api/isolated-runs/${childLive.id}/reveal`, {})).status, 410);

    const pendingListBefore = await apiJson(daemon.url, tok, "GET", "/api/compartments/pending-shred");
    const pendingCmpsBefore = (pendingListBefore.json.pendingShredCompartments as Array<{ compartmentId: string }>).map(
      (p) => p.compartmentId,
    );
    assert.ok(pendingCmpsBefore.includes(spcLiveCmp));
    assert.ok(pendingCmpsBefore.includes(childLive.isolatedCompartmentId));

    // Release Hold -> BOTH child AND parent automatically finish shredding!
    const relLive = await apiJson(daemon.url, tok, "POST", "/api/holds/hold_child_live_1/release", {});
    assert.equal(relLive.status, 200);
    assert.equal(relLive.json.autoShredCompleted, true);
    assert.equal((relLive.json.shredOutcome as { status: string }).status, "Shredded");
    assert.equal((relLive.json.parentShredOutcome as { status: string }).status, "Shredded");

    const finalChildLive = daemon.store.isolated.getRun(childLive.id)!;
    assert.equal(finalChildLive.status, "shredded");
    assert.equal(finalChildLive.recipeTag, null);
    assert.equal(finalChildLive.outputSha256, null);
    assert.equal(daemon.kernel.getHoldShredState(childLive.inputRecordId), "Shredded");
    assert.equal(daemon.kernel.getHoldShredState(childLive.manifestRecordId), "Shredded");
    assert.equal(daemon.kernel.getHoldShredState("rec_parent_live_1"), "Shredded");
    assert.equal(daemon.kekManager.listKekIds().includes(childLive.isolatedCompartmentId), false);
    assert.equal(daemon.kekManager.listKekIds().includes(spcLiveCmp), false);

    const pendingListAfter = await apiJson(daemon.url, tok, "GET", "/api/compartments/pending-shred");
    assert.deepStrictEqual(pendingListAfter.json.pendingShredCompartments, []);

    assertBytesAbsent(
      [
        path.join(dataDir, "daemon.sqlite"),
        path.join(dataDir, "daemon.sqlite-wal"),
        path.join(dataDir, "cognition.sqlite"),
        path.join(dataDir, "cognition.sqlite-wal"),
        path.join(dataDir, "kernel.sqlite"),
        path.join(dataDir, "kernel.sqlite-wal"),
      ],
      [
        "CASCADE_LIVE_SPACE_NAME_771",
        "PARENT_SPACE_SECRET_MEM_777",
        "PARENT_RING0_PLAIN_888",
        "CHILD_ISOLATED_DATA_999",
      ],
    );

    // --- Part C: Crash/restart recovery with pending parent + child after Hold released ---
    const spcBootRes = await apiJson(daemon.url, tok, "POST", "/api/spaces", {
      id: "spc_cascade_reboot",
      name: "CASCADE_REBOOT_SPACE_555",
    });
    assert.equal(spcBootRes.status, 201);
    const spcBootCmp = (spcBootRes.json.space as { compartmentId: string }).compartmentId;

    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", "/api/memory", {
          spaceId: "spc_cascade_reboot",
          title: "Reboot Mem",
          content: "REBOOT_PARENT_SECRET_666",
          evidenceQuote: "reboot quote",
        })
      ).status,
      201,
    );

    const childBootRes = await apiJson(daemon.url, tok, "POST", "/api/isolated-runs", {
      spaceId: "spc_cascade_reboot",
      instruction: "Reboot cascade check",
      artifacts: [{ content: "REBOOT_CHILD_SECRET_444" }],
    });
    assert.equal(childBootRes.status, 201);
    const childBoot = childBootRes.json.run as IsolatedRunMeta;

    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", "/api/holds", {
          holdId: "hold_child_reboot_1",
          recordId: childBoot.inputRecordId,
          holder: "compliance",
        })
      ).status,
      201,
    );
    const shredBootParent = await apiJson(daemon.url, tok, "POST", `/api/compartments/${spcBootCmp}/shred`, {});
    assert.equal(shredBootParent.status, 200);
    assert.equal(shredBootParent.json.status, "ShredPending");

    // Simulate crash right after Ring-0 Hold release (bypassing HTTP auto-cascade so both pending rows persist across restart!)
    daemon.kernel.releaseHold("hold_child_reboot_1");
    await daemon.close();

    // Reopen daemon -> startup recovery must finish child cmp_isolated_* FIRST, then parent spc_cascade_reboot!
    daemon = await createDaemon({ dataDir, port: 0 });
    tok = daemon.authToken!;

    assert.equal(daemon.startupReport.deferredPendingShreds, undefined);
    const pendingPostBoot = await apiJson(daemon.url, tok, "GET", "/api/compartments/pending-shred");
    assert.deepStrictEqual(pendingPostBoot.json.pendingShredCompartments, []);

    const recoveredChild = daemon.store.isolated.getRun(childBoot.id)!;
    assert.equal(recoveredChild.status, "shredded");
    assert.equal(daemon.kernel.getHoldShredState(childBoot.inputRecordId), "Shredded");
    assert.equal(daemon.kernel.getHoldShredState(childBoot.manifestRecordId), "Shredded");
    assert.equal(daemon.kekManager.listKekIds().includes(childBoot.isolatedCompartmentId), false);
    assert.equal(daemon.kekManager.listKekIds().includes(spcBootCmp), false);
    assert.equal(daemon.store.getSpace("spc_cascade_reboot")?.name, "[shredded]");

    assertBytesAbsent(
      [
        path.join(dataDir, "daemon.sqlite"),
        path.join(dataDir, "daemon.sqlite-wal"),
        path.join(dataDir, "cognition.sqlite"),
        path.join(dataDir, "cognition.sqlite-wal"),
        path.join(dataDir, "kernel.sqlite"),
        path.join(dataDir, "kernel.sqlite-wal"),
      ],
      ["CASCADE_REBOOT_SPACE_555", "REBOOT_PARENT_SECRET_666", "REBOOT_CHILD_SECRET_444"],
    );
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("V04B3-5: End-to-end Wave B3 CLI (domain-agnostic devil's advocate memo critique with --strip masking)", async () => {
  const dataDir = makeTempDir("silan-v04b3-5-cli-");
  const { faux, models, captures, providerName, modelId } = createCapturingFauxModels();
  faux.setResponses([
    () =>
      fauxAssistantMessage([
        fauxText(
          JSON.stringify({
            summary: "Acquisition assumptions carry high integration and margin risk.",
            content: "Counter-argument: payback timeline assumes zero customer churn.",
            verdict: "challenge",
            items: [
              {
                label: "Churn Sensitivity",
                severity: "high",
                artifactSlot: "artifact_01",
                detail: "A 15% retention dip extends break-even beyond 36 months.",
              },
            ],
          }),
        ),
      ]),
  ]);

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models,
    defaultModel: { provider: providerName, modelId },
  });

  try {
    const spc = await runCli(["space", "create", "Executive Strategy", "--json"], { daemon });
    assert.equal(spc.exitCode, 0);
    const spaceId = (spc.data as { space: { id: string } }).space.id;

    // 1. silan isolate create (non-coding devil's advocate memo critique with custom --strip terms)
    const created = await runCli(
      [
        "isolate",
        "create",
        "--space",
        spaceId,
        "--recipe",
        "devil-advocate",
        "--subject",
        "Q4 Acquisition Proposal",
        "--instruction",
        "Act as a devil's advocate and identify the weakest assumptions in this memo.",
        "--text",
        "Author: Dana Sterling <dana@acme.test>\nMemo: Project Titan sponsored by CFO Dana expects 0% churn after closing.",
        "--strip",
        "Project Titan",
        "--strip",
        "CFO Dana",
        "--json",
      ],
      { daemon },
    );
    assert.equal(created.exitCode, 0, created.stderr);
    const run = (created.data as { run: IsolatedRunMeta }).run;
    assert.equal(run.recipeTag, "devil-advocate");
    assert.equal(run.status, "created");

    // 2. silan isolate list
    const listed = await runCli(["isolate", "list", "--space", spaceId, "--json"], { daemon });
    assert.equal(listed.exitCode, 0, listed.stderr);
    const runs = (listed.data as { runs: IsolatedRunMeta[] }).runs;
    assert.equal(runs.length, 1);
    assert.equal(runs[0].id, run.id);

    // 3. silan isolate run
    const ran = await runCli(
      ["isolate", "run", run.id, "--provider", providerName, "--model", modelId, "--json"],
      { daemon },
    );
    assert.equal(ran.exitCode, 0, ran.stderr);
    const ranData = ran.data as { run: IsolatedRunMeta; output: IsolatedRunOutput };
    assert.equal(ranData.run.status, "executed");
    assert.equal(ranData.output.verdict, "challenge");

    // Confirm --strip & header masking stripped all identifiers before reaching the model!
    assert.equal(captures.length, 1);
    const promptWire = JSON.stringify(captures[0].context);
    assert.equal(promptWire.includes("Project Titan"), false);
    assert.equal(promptWire.includes("CFO Dana"), false);
    assert.equal(promptWire.includes("Dana Sterling"), false);
    assert.equal(promptWire.includes("dana@acme.test"), false);
    assert.equal(promptWire.includes("devil-advocate"), false);
    assert.equal(promptWire.includes("Q4 Acquisition Proposal"), false);
    assert.ok(promptWire.includes("[REDACTED_TERM]"));
    assert.ok(promptWire.includes("[REDACTED_HEADER]"));

    // 4. silan isolate show
    const shown = await runCli(["isolate", "show", run.id, "--json"], { daemon });
    assert.equal(shown.exitCode, 0, shown.stderr);
    const shownData = shown.data as { run: IsolatedRunMeta; output: IsolatedRunOutput };
    assert.equal(shownData.output.items.length, 1);
    assert.equal("manifest" in (shown.data as Record<string, unknown>), false);

    // 5. silan isolate reveal
    const revealed = await runCli(["isolate", "reveal", run.id, "--json"], { daemon });
    assert.equal(revealed.exitCode, 0, revealed.stderr);
    const revData = revealed.data as {
      run: IsolatedRunMeta;
      manifest: IsolatedRunManifest;
      inputShredded: boolean;
      manifestShredded: boolean;
    };
    assert.equal(revData.run.status, "revealed");
    assert.equal(revData.manifest.subjectLabel, "Q4 Acquisition Proposal");
    assert.equal(revData.inputShredded, true);
    assert.equal(revData.manifestShredded, true);

    // 6. silan isolate shred
    const shredded = await runCli(["isolate", "shred", run.id, "--json"], { daemon });
    assert.equal(shredded.exitCode, 0, shredded.stderr);
    assert.equal((shredded.data as { status: string }).status, "Shredded");
    assert.equal((shredded.data as { kekDestroyed: boolean }).kekDestroyed, true);

    // Show after shred returns non-zero (410)
    const showGone = await runCli(["isolate", "show", run.id, "--json"], { daemon });
    assert.equal(showGone.exitCode, 1);
    assert.equal((showGone.data as { status: number }).status, 410);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("V04B3-6: R1 Pass 3 regression suite (B3-1..B3-5, NB-2, NB-4)", async () => {
  const dataDir = makeTempDir("silan-v04b3-6-data-");
  const mountDir = makeTempDir("silan-v04b3-6-mnt-");
  const backupArchive = path.join(makeTempDir("silan-v04b3-6-bk-"), "backup.silanbk");
  const restoreDir = makeTempDir("silan-v04b3-6-restore-");
  const symlinkParent = makeTempDir("silan-v04b3-6-sym-");
  const symlinkMount = path.join(symlinkParent, "linked-workspace");
  fs.symlinkSync(mountDir, symlinkMount);

  const ROOT_HUMAN = "root-human-b36-token-0123456789";
  const SPACE_A_HUMAN = "space-a-human-b36-token-0123456";
  const SPACE_A_AGENT = "space-a-agent-b36-token-0123456";

  let wallNow = 1_760_000_000_000;
  let bootNow = 50_000;
  const clock: ClockSource = {
    wallNowMs: () => wallNow,
    bootNowMs: () => bootNow,
    monoNowMs: () => bootNow,
    bootSessionId: () => "b36-boot-session",
  };

  const makeAuth = (req: { authorization?: string }) => {
    const bearer = req.authorization?.replace(/^Bearer\s+/i, "").trim();
    if (bearer === ROOT_HUMAN) return { ok: true, principal: "root-human", isHuman: true };
    if (bearer === SPACE_A_HUMAN) return { ok: true, principal: "human-a", isHuman: true, spaceId: "spc_a" };
    if (bearer === SPACE_A_AGENT) return { ok: true, principal: "agent-a", isHuman: false, spaceId: "spc_a" };
    return { ok: false };
  };

  const okReply = (tag: string) => () =>
    fauxAssistantMessage([
      fauxText(
        JSON.stringify({
          summary: `Clean summary ${tag} approve`,
          content: `Invariant verified cleanly for ${tag}.`,
          verdict: "approve",
          items: [{ label: "Check", severity: "info", artifactSlot: "artifact_01", detail: "Passed" }],
        }),
      ),
    ]);

  const cap = createCapturingFauxModels({
    cost: { input: 20, output: 100, cacheRead: 2, cacheWrite: 25 },
  });
  cap.faux.setResponses(Array.from({ length: 32 }, (_, i) => okReply(`r${i + 1}`)));

  let daemon = await createDaemon({
    dataDir,
    port: 0,
    clock,
    authenticator: makeAuth,
    models: cap.models,
    defaultModel: { provider: cap.providerName, modelId: cap.modelId },
    spendBudget: { dailyLimitUsd: 50, perTaskLimitUsd: 5 },
  });
  const ws = await connectWsCollector(daemon.wsUrl, ROOT_HUMAN);

  try {
    // Setup Space A (mounted via symlinkMount to verify realpathSync prefix scrubbing) and unrelated Space B
    assert.equal(
      (
        await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/spaces", {
          id: "spc_a",
          name: "Space Alpha",
          mountedFolders: [symlinkMount],
        })
      ).status,
      201,
    );
    assert.equal(
      (await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/spaces", { id: "spc_b", name: "Space Beta" })).status,
      201,
    );

    // =========================================================================
    // 1. B3-1: retainUntilMs enforcement, human-only pre-reveal reads, sealBeforeReveal=false & CLI flag
    // =========================================================================
    // 1a. Past / equal retainUntilMs rejected 400 InvalidRetainUntilMs
    const pastRetain = await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/isolated-runs", {
      spaceId: "spc_a",
      instruction: "Check retention validation",
      artifacts: [{ content: "Clean content" }],
      retainInputOnReveal: true,
      retainUntilMs: wallNow,
    });
    assert.equal(pastRetain.status, 400);
    assert.ok(String(pastRetain.json.error).includes("InvalidRetainUntilMs"));

    // 1b. Non-human Space agent gets 403 on GET /api/isolated-runs and GET /api/isolated-runs/:id (and hidden from /api/events)
    const retainedCreate1 = await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/isolated-runs", {
      spaceId: "spc_a",
      recipeTag: "secret-recipe-tag",
      instruction: "Retained run lazy-get",
      artifacts: [{ content: "RETAINED_LAZY_GET_SECRET_111" }],
      retainInputOnReveal: true,
      retainUntilMs: wallNow + 10_000,
    });
    assert.equal(retainedCreate1.status, 201);
    const retained1 = retainedCreate1.json.run as IsolatedRunMeta;

    assert.equal((await apiJson(daemon.url, SPACE_A_AGENT, "GET", "/api/isolated-runs")).status, 403);
    assert.equal((await apiJson(daemon.url, SPACE_A_AGENT, "GET", `/api/isolated-runs/${retained1.id}`)).status, 403);
    const agentEvents = await apiJson(daemon.url, SPACE_A_AGENT, "GET", "/api/events?afterCursor=0&limit=100");
    assert.equal(agentEvents.status, 200);
    assert.equal(
      JSON.stringify(agentEvents.json.events).includes("secret-recipe-tag"),
      false,
      "Space agent must never see isolated_run events or recipeTag",
    );

    // 1c. Lazy retainUntilMs expiry on GET /:id and GET / + expired-at-reveal auto-shred
    assert.equal((await apiJson(daemon.url, ROOT_HUMAN, "POST", `/api/isolated-runs/${retained1.id}/execute`, {})).status, 200);
    const revRet1 = await apiJson(daemon.url, ROOT_HUMAN, "POST", `/api/isolated-runs/${retained1.id}/reveal`, {});
    assert.equal(revRet1.status, 200);
    assert.equal(revRet1.json.inputShredded, false);
    assert.equal(revRet1.json.manifestShredded, false);

    // Second retained run (expired lazily via GET /api/isolated-runs list)
    const retainedCreate2 = await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/isolated-runs", {
      spaceId: "spc_a",
      instruction: "Retained run lazy-list",
      artifacts: [{ content: "RETAINED_LAZY_LIST_SECRET_222" }],
      retainInputOnReveal: true,
      retainUntilMs: wallNow + 20_000,
    });
    const retained2 = retainedCreate2.json.run as IsolatedRunMeta;
    assert.equal((await apiJson(daemon.url, ROOT_HUMAN, "POST", `/api/isolated-runs/${retained2.id}/execute`, {})).status, 200);
    assert.equal((await apiJson(daemon.url, ROOT_HUMAN, "POST", `/api/isolated-runs/${retained2.id}/reveal`, {})).status, 200);

    // Third retained run (already expired AT reveal time -> auto-shred immediately on /reveal)
    const retainedCreate3 = await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/isolated-runs", {
      spaceId: "spc_a",
      instruction: "Retained run expired-at-reveal",
      artifacts: [{ content: "RETAINED_AT_REVEAL_SECRET_333" }],
      retainInputOnReveal: true,
      retainUntilMs: wallNow + 10_000,
    });
    const retained3 = retainedCreate3.json.run as IsolatedRunMeta;
    assert.equal((await apiJson(daemon.url, ROOT_HUMAN, "POST", `/api/isolated-runs/${retained3.id}/execute`, {})).status, 200);

    // Advance clock +15s: retained1 & retained3 expired, retained2 NOT yet expired
    wallNow += 15_000;
    bootNow += 15_000;
    const showRet1 = await apiJson(daemon.url, ROOT_HUMAN, "GET", `/api/isolated-runs/${retained1.id}`);
    assert.equal(showRet1.status, 200);
    assert.equal((showRet1.json.run as IsolatedRunMeta).inputShredded, true);
    assert.equal((showRet1.json.run as IsolatedRunMeta).manifestShredded, true);
    assert.equal(daemon.kernel.getHoldShredState(retained1.inputRecordId), "Shredded");
    assert.equal(daemon.kernel.getHoldShredState(retained1.manifestRecordId), "Shredded");
    assert.equal(daemon.kernel.getHoldShredState(retained2.inputRecordId), "Active");

    // Reveal retained3 after expiry -> immediately auto-shreds input & manifest!
    const revRet3 = await apiJson(daemon.url, ROOT_HUMAN, "POST", `/api/isolated-runs/${retained3.id}/reveal`, {});
    assert.equal(revRet3.status, 200);
    assert.equal(revRet3.json.inputShredded, true);
    assert.equal(revRet3.json.manifestShredded, true);
    assert.equal(daemon.kernel.getHoldShredState(retained3.inputRecordId), "Shredded");
    assert.equal(daemon.kernel.getHoldShredState(retained3.manifestRecordId), "Shredded");

    // Advance clock +10s more: retained2 expires -> lazy shred on GET /api/isolated-runs list!
    wallNow += 10_000;
    bootNow += 10_000;
    const listAfterExp = await apiJson(daemon.url, ROOT_HUMAN, "GET", "/api/isolated-runs?spaceId=spc_a");
    assert.equal(listAfterExp.status, 200);
    const listedRet2 = (listAfterExp.json.runs as IsolatedRunMeta[]).find((r) => r.id === retained2.id)!;
    assert.equal(listedRet2.inputShredded, true);
    assert.equal(listedRet2.manifestShredded, true);
    assert.equal(daemon.kernel.getHoldShredState(retained2.inputRecordId), "Shredded");
    assert.equal(daemon.kernel.getHoldShredState(retained2.manifestRecordId), "Shredded");

    // 1c-hold: Expired retainUntilMs honors Ring-0 Hold honestly (only marks shredded when state === "Shredded")
    const retainedHeld = (
      await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/isolated-runs", {
        spaceId: "spc_a",
        instruction: "Retained run with hold on input",
        artifacts: [{ content: "RETAINED_HELD_INPUT_444" }],
        retainInputOnReveal: true,
        retainUntilMs: wallNow + 5_000,
      })
    ).json.run as IsolatedRunMeta;
    assert.equal((await apiJson(daemon.url, ROOT_HUMAN, "POST", `/api/isolated-runs/${retainedHeld.id}/execute`, {})).status, 200);
    assert.equal((await apiJson(daemon.url, ROOT_HUMAN, "POST", `/api/isolated-runs/${retainedHeld.id}/reveal`, {})).status, 200);
    assert.equal(
      (
        await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/holds", {
          holdId: "hold_ret_exp_1",
          recordId: retainedHeld.inputRecordId,
          holder: "compliance",
        })
      ).status,
      201,
    );
    wallNow += 10_000;
    bootNow += 10_000;
    const showRetHeld = await apiJson(daemon.url, ROOT_HUMAN, "GET", `/api/isolated-runs/${retainedHeld.id}`);
    assert.equal(showRetHeld.status, 200);
    assert.equal((showRetHeld.json.run as IsolatedRunMeta).manifestShredded, true);
    assert.equal((showRetHeld.json.run as IsolatedRunMeta).inputShredded, false, "Held input must NOT be falsely marked shredded");
    assert.equal(daemon.kernel.getHoldShredState(retainedHeld.manifestRecordId), "Shredded");
    assert.equal(daemon.kernel.getHoldShredState(retainedHeld.inputRecordId), "ShredPending");
    assert.equal((await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/holds/hold_ret_exp_1/release", {})).status, 200);
    const showRetReleased = await apiJson(daemon.url, ROOT_HUMAN, "GET", `/api/isolated-runs/${retainedHeld.id}`);
    assert.equal((showRetReleased.json.run as IsolatedRunMeta).inputShredded, true);
    assert.equal(daemon.kernel.getHoldShredState(retainedHeld.inputRecordId), "Shredded");

    // 1d. sealBeforeReveal: false immediately reveals & shreds input/manifest on /execute
    const unsealedRes = await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/isolated-runs", {
      spaceId: "spc_a",
      subjectLabel: "IMMEDIATE_REVEAL_SUBJECT",
      instruction: "Immediate reveal check",
      artifacts: [{ content: "Immediate reveal payload", label: "doc.md" }],
      mask: { sealBeforeReveal: false },
    });
    assert.equal(unsealedRes.status, 201);
    const unsealedRun = unsealedRes.json.run as IsolatedRunMeta;
    assert.equal(unsealedRun.sealBeforeReveal, false);
    const execUnsealed = await apiJson(daemon.url, ROOT_HUMAN, "POST", `/api/isolated-runs/${unsealedRun.id}/execute`, {});
    assert.equal(execUnsealed.status, 200);
    assert.equal((execUnsealed.json.run as IsolatedRunMeta).status, "revealed");
    assert.equal(execUnsealed.json.inputShredded, true);
    assert.equal(execUnsealed.json.manifestShredded, true);
    assert.equal((execUnsealed.json.manifest as IsolatedRunManifest).subjectLabel, "IMMEDIATE_REVEAL_SUBJECT");
    assert.equal(daemon.kernel.getHoldShredState(unsealedRun.inputRecordId), "Shredded");
    assert.equal(daemon.kernel.getHoldShredState(unsealedRun.manifestRecordId), "Shredded");

    // 1e. CLI --no-seal-before-reveal works end-to-end
    const cliUnsealed = await runCli(
      [
        "isolate",
        "create",
        "--space",
        "spc_a",
        "--subject",
        "CLI_NO_SEAL_SUBJECT",
        "--instruction",
        "Immediate CLI reveal",
        "--text",
        "CLI unsealed content",
        "--no-seal-before-reveal",
        "--json",
      ],
      { daemon, env: { SILAN_TOKEN: ROOT_HUMAN } },
    );
    assert.equal(cliUnsealed.exitCode, 0, cliUnsealed.stderr);
    const cliRun = (cliUnsealed.data as { run: IsolatedRunMeta }).run;
    assert.equal(cliRun.sealBeforeReveal, false);
    const cliExec = await runCli(["isolate", "run", cliRun.id, "--json"], { daemon, env: { SILAN_TOKEN: ROOT_HUMAN } });
    assert.equal(cliExec.exitCode, 0, cliExec.stderr);
    const cliExecData = cliExec.data as {
      run: IsolatedRunMeta;
      manifest: IsolatedRunManifest;
      inputShredded: boolean;
      manifestShredded: boolean;
    };
    assert.equal(cliExecData.run.status, "revealed");
    assert.equal(cliExecData.manifest.subjectLabel, "CLI_NO_SEAL_SUBJECT");
    assert.equal(cliExecData.inputShredded, true);
    assert.equal(cliExecData.manifestShredded, true);

    // =========================================================================
    // 2. B3-2: Per-run taskId fixes permanent 402 self-DoS + GET /api/spend side channel closed
    // =========================================================================
    const currentSpend = daemon.store.getSpendSummary();
    const oneRunCost = currentSpend.records[0].costUsd;
    assert.ok(oneRunCost > 0);
    // Calibrate perTaskLimitUsd strictly above one run's maxTokens=64 reservation (~$0.008) yet well below
    // 5 sequential runs' combined actual cost, proving combined historical spend > perTaskLimitUsd never 402s!
    const perTaskCap = Number(Math.max(oneRunCost * 2.5, 0.015).toFixed(4));
    const dailyCapBefore = Number((currentSpend.dailySpentUsd + perTaskCap * 10).toFixed(4));
    assert.equal(
      (
        await apiJson(daemon.url, ROOT_HUMAN, "PUT", "/api/spend/budget", {
          dailyLimitUsd: dailyCapBefore,
          perTaskLimitUsd: perTaskCap,
        })
      ).status,
      200,
    );
    let combinedIsoCost = 0;
    for (let i = 0; i < 6; i++) {
      const rCreate = await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/isolated-runs", {
        spaceId: "spc_a",
        instruction: `Sequential run ${i + 1}`,
        artifacts: [{ content: `Sequential artifact ${i + 1} `.repeat(30) }],
      });
      assert.equal(rCreate.status, 201);
      const runObj = rCreate.json.run as IsolatedRunMeta;
      const rExec = await apiJson(daemon.url, ROOT_HUMAN, "POST", `/api/isolated-runs/${runObj.id}/execute`, {
        maxTokens: 64,
      });
      assert.equal(rExec.status, 200, `Sequential run ${i + 1} must not suffer permanent 402 self-DoS`);
      const rec = daemon.store.getSpendSummary().records.find((r) => r.taskId === `isolated_run:${runObj.id}`);
      assert.ok(rec, "Expected per-run taskId spend record");
      combinedIsoCost += rec.costUsd;
    }
    assert.ok(
      combinedIsoCost > perTaskCap,
      `Combined sequential isolated-run spend (${combinedIsoCost}) must strictly exceed perTaskLimitUsd (${perTaskCap})`,
    );

    // Single run exceeding perTaskLimitUsd STILL triggers 402 (scope: task)
    assert.equal(
      (
        await apiJson(daemon.url, ROOT_HUMAN, "PUT", "/api/spend/budget", {
          dailyLimitUsd: 100,
          perTaskLimitUsd: 0.0001,
        })
      ).status,
      200,
    );
    const overTaskRun = (
      await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/isolated-runs", {
        instruction: "Over per-task cap",
        artifacts: [{ content: "Small input" }],
      })
    ).json.run as IsolatedRunMeta;
    const overTaskRes = await apiJson(daemon.url, ROOT_HUMAN, "POST", `/api/isolated-runs/${overTaskRun.id}/execute`, {});
    assert.equal(overTaskRes.status, 402);
    assert.equal(overTaskRes.json.scope, "task");

    // Shared dailyLimitUsd STILL triggers 402 (scope: daily)
    assert.equal(
      (
        await apiJson(daemon.url, ROOT_HUMAN, "PUT", "/api/spend/budget", {
          dailyLimitUsd: 0.0001,
          perTaskLimitUsd: 50,
        })
      ).status,
      200,
    );
    const overDailyRes = await apiJson(daemon.url, ROOT_HUMAN, "POST", `/api/isolated-runs/${overTaskRun.id}/execute`, {});
    assert.equal(overDailyRes.status, 402);
    assert.equal(overDailyRes.json.scope, "daily");

    // Restore generous budget for remaining tests
    assert.equal(
      (await apiJson(daemon.url, ROOT_HUMAN, "PUT", "/api/spend/budget", { dailyLimitUsd: 100, perTaskLimitUsd: 50 })).status,
      200,
    );

    // Space-scoped Agent & Space-scoped Human calling GET /api/spend see dailySpentUsd === 0 (isolated-run & foreign Space spend hidden!)
    const agentSpend0 = await apiJson(daemon.url, SPACE_A_AGENT, "GET", "/api/spend");
    assert.equal(agentSpend0.status, 200);
    assert.equal(agentSpend0.json.dailySpentUsd, 0);
    assert.equal(agentSpend0.json.totalSpentUsd, 0);
    assert.equal(agentSpend0.json.remainingDailyUsd, 100);
    assert.deepStrictEqual(agentSpend0.json.records, []);

    const humanASpend0 = await apiJson(daemon.url, SPACE_A_HUMAN, "GET", "/api/spend");
    assert.equal(humanASpend0.status, 200);
    assert.equal(humanASpend0.json.dailySpentUsd, 0);
    assert.equal(humanASpend0.json.remainingDailyUsd, 100);

    // Record spend in spc_a ($0.25) and foreign spc_b ($0.50): spc_a callers see ONLY $0.25!
    assert.equal(
      (
        await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/spend", {
          id: "sp_a_only_b36",
          spaceId: "spc_a",
          provider: "openai",
          model: "gpt-5",
          inputTokens: 10,
          outputTokens: 10,
          costUsd: 0.25,
          recordedAtMs: wallNow,
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/spend", {
          id: "sp_b_only_b36",
          spaceId: "spc_b",
          provider: "openai",
          model: "gpt-5",
          inputTokens: 10,
          outputTokens: 10,
          costUsd: 0.5,
          recordedAtMs: wallNow,
        })
      ).status,
      201,
    );
    const agentSpendAfter = await apiJson(daemon.url, SPACE_A_AGENT, "GET", "/api/spend");
    assert.equal(agentSpendAfter.status, 200);
    assert.equal(agentSpendAfter.json.dailySpentUsd, 0.25);
    assert.equal(agentSpendAfter.json.remainingDailyUsd, 99.75);
    assert.equal((agentSpendAfter.json.records as unknown[]).length, 1);

    // Unrestricted human still sees global totals (spc_a + spc_b + isolated runs)
    const rootSpend = await apiJson(daemon.url, ROOT_HUMAN, "GET", "/api/spend");
    assert.equal(rootSpend.status, 200);
    assert.ok((rootSpend.json.dailySpentUsd as number) > 0.75);

    // =========================================================================
    // 3. B3-3: Post-shred hold.released has 0 bytes of cmp_isolated_<runId> & parent linkage scrubbed
    // =========================================================================
    assert.equal(
      (await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/spaces", { id: "spc_b33", name: "Cascade Scrub Space" })).status,
      201,
    );
    const b33Child = (
      await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/isolated-runs", {
        spaceId: "spc_b33",
        instruction: "Cascade hold scrub check",
        artifacts: [{ content: "B33_CHILD_SECRET_777" }],
      })
    ).json.run as IsolatedRunMeta;
    assert.equal(
      (
        await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/holds", {
          holdId: "hold_b33_child",
          recordId: b33Child.inputRecordId,
          holder: "legal",
        })
      ).status,
      201,
    );
    const shredB33Parent = await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/compartments/cmp_spc_b33/shred", {});
    assert.equal(shredB33Parent.status, 200);
    assert.equal(shredB33Parent.json.status, "ShredPending");

    const wsIdxBeforeRelease = ws.events.length;
    const relB33 = await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/holds/hold_b33_child/release", {});
    assert.equal(relB33.status, 200);
    assert.equal(relB33.json.autoShredCompleted, true);
    await new Promise((r) => setTimeout(r, 30));

    // Verify 0 occurrences of cmp_isolated_<runId> or recordId in daemon_events (both API & SQLite) AND post-release WsHub frames!
    const allEvsStr = JSON.stringify(daemon.store.getEventsAfter(0, 1000).events);
    assert.equal(allEvsStr.includes(b33Child.isolatedCompartmentId), false);
    assert.equal(allEvsStr.includes(b33Child.inputRecordId), false);
    const evRoDb = new DatabaseSync(path.join(dataDir, "daemon.sqlite"), { readOnly: true });
    try {
      const leakRows = evRoDb
        .prepare(`SELECT cursor FROM daemon_events WHERE payload_json LIKE ? OR entity_id LIKE ? OR payload_json LIKE ?`)
        .all(`%${b33Child.isolatedCompartmentId}%`, `%${b33Child.isolatedCompartmentId}%`, `%${b33Child.inputRecordId}%`);
      assert.deepStrictEqual(leakRows, [], "daemon_events must retain 0 bytes referencing shredded cmp_isolated_<runId>");
    } finally {
      evRoDb.close();
    }
    const postReleaseWsStr = JSON.stringify(ws.events.slice(wsIdxBeforeRelease));
    assert.equal(postReleaseWsStr.includes(b33Child.isolatedCompartmentId), false);
    assert.equal(postReleaseWsStr.includes(b33Child.inputRecordId), false);

    // Verify sealed_runs row has space_id === null && source_compartment_id === null!
    const scrubbedChild = daemon.store.isolated.getRun(b33Child.id)!;
    assert.equal(scrubbedChild.status, "shredded");
    assert.equal(scrubbedChild.spaceId, null);
    assert.equal(scrubbedChild.sourceCompartmentId, null);

    // =========================================================================
    // 4. B3-4: Hold on manifestRecordId blocks /reveal WITHOUT shredding input + startup crash recovery
    // =========================================================================
    const holdRevRun = (
      await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/isolated-runs", {
        spaceId: "spc_a",
        subjectLabel: "INTACT_MANIFEST_SUBJECT_B34",
        instruction: "Verify manifest hold safety",
        artifacts: [{ content: "Input must stay intact while manifest is held", label: "intact.md" }],
      })
    ).json.run as IsolatedRunMeta;
    assert.equal((await apiJson(daemon.url, ROOT_HUMAN, "POST", `/api/isolated-runs/${holdRevRun.id}/execute`, {})).status, 200);
    assert.equal(
      (
        await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/holds", {
          holdId: "hold_manifest_b34",
          recordId: holdRevRun.manifestRecordId,
          holder: "compliance",
        })
      ).status,
      201,
    );
    const blockedReveal = await apiJson(daemon.url, ROOT_HUMAN, "POST", `/api/isolated-runs/${holdRevRun.id}/reveal`, {});
    assert.equal(blockedReveal.status, 409);
    // Input MUST NOT have been shredded while manifest was held!
    assert.equal(daemon.kernel.getHoldShredState(holdRevRun.inputRecordId), "Active");
    assert.equal(daemon.kernel.getHoldShredState(holdRevRun.manifestRecordId), "HeldRestricted");
    assert.equal(daemon.store.isolated.getRun(holdRevRun.id)?.status, "executed");

    // Release Hold on manifest -> retry /reveal succeeds and returns intact manifest!
    assert.equal((await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/holds/hold_manifest_b34/release", {})).status, 200);
    const okReveal = await apiJson(daemon.url, ROOT_HUMAN, "POST", `/api/isolated-runs/${holdRevRun.id}/reveal`, {});
    assert.equal(okReveal.status, 200);
    assert.equal((okReveal.json.manifest as IsolatedRunManifest).subjectLabel, "INTACT_MANIFEST_SUBJECT_B34");
    assert.equal(okReveal.json.inputShredded, true);
    assert.equal(okReveal.json.manifestShredded, true);

    // =========================================================================
    // 5. B3-5: Broad paths, mounted folder prefix, Markdown headers + Space-isolated OutputRedactor
    // =========================================================================
    // Store a Vault secret in unrelated Space B matching a word in World A's output ("approve")
    assert.equal(
      (
        await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/secrets", {
          name: "SPACE_B_OUTPUT_COLLISION",
          spaceId: "spc_b",
          kind: "generic",
          value: "approve",
        })
      ).status,
      201,
    );
    fs.writeFileSync(
      path.join(mountDir, "masked.md"),
      [
        "- **Author**: Alice Mercer",
        "**Candidate**: Bob Vance",
        "> From: alice@corp.io",
        "### **Name**: Carol Danvers",
        "* **Reviewed-by:** Dave Lister",
        `CustomMountRef: ${symlinkMount}/src/secret.ts`,
        `RealMountRef: ${fs.realpathSync(mountDir)}/src/real.ts`,
        "MacTmp: /private/var/folders/ab/cd/T/silan-file.ts",
        "MacPrivTmp: /private/tmp/scratch/note.md",
        "WslPath: /mnt/c/Users/alice/repo/main.ts",
        "MacVol: /Volumes/SecretDrive/plan.md",
        "RootPath: /root/private/keys.txt",
        "SrvPath: /srv/prod/config.yaml",
        "Core content preserved verbatim.",
      ].join("\n"),
      "utf8",
    );
    const maskRunRes = await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/isolated-runs", {
      spaceId: "spc_a",
      instruction: `Review artifact from ${symlinkMount}/masked.md`,
      artifacts: [{ path: "masked.md", label: "masked.md" }],
    });
    assert.equal(maskRunRes.status, 201);
    const maskRun = maskRunRes.json.run as IsolatedRunMeta;
    const capIdxBefore = cap.captures.length;
    const maskExec = await apiJson(daemon.url, ROOT_HUMAN, "POST", `/api/isolated-runs/${maskRun.id}/execute`, {});
    assert.equal(maskExec.status, 200);
    // Space B's Vault secret ("approve") MUST NOT alter output or outputSha256!
    const maskOut = maskExec.json.output as IsolatedRunOutput;
    assert.equal(maskOut.verdict, "approve");
    assert.ok(maskOut.summary.includes("approve"));
    assert.equal((maskExec.json.run as IsolatedRunMeta).outputSha256, sha256Hex(canonicalJson(maskOut)));

    const wirePrompt = JSON.stringify(cap.captures[capIdxBefore].context);
    for (const leaked of [
      "Alice Mercer",
      "Bob Vance",
      "alice@corp.io",
      "Carol Danvers",
      "Dave Lister",
      symlinkMount,
      fs.realpathSync(mountDir),
      "/private/var/folders",
      "/private/tmp/scratch",
      "/mnt/c/Users/alice",
      "/Volumes/SecretDrive",
      "/root/private/keys.txt",
      "/srv/prod/config.yaml",
    ]) {
      assert.equal(wirePrompt.includes(leaked), false, `Masked token '${leaked}' leaked into clean-room prompt`);
    }
    assert.ok(wirePrompt.includes("Core content preserved verbatim."));
    assert.ok(wirePrompt.includes("[REDACTED_HEADER]"));
    assert.ok(wirePrompt.includes("[REDACTED_PATH]"));

    // =========================================================================
    // 6. NB-4: Space-scoped human full lifecycle + Backup KEK exclusion (NB-2)
    // =========================================================================
    const spHumanCreate = await apiJson(daemon.url, SPACE_A_HUMAN, "POST", "/api/isolated-runs", {
      spaceId: "spc_a",
      subjectLabel: "SPACE_HUMAN_OWNED",
      instruction: "Space-scoped human lifecycle test",
      artifacts: [{ content: "Space A human clean artifact" }],
    });
    assert.equal(spHumanCreate.status, 201);
    const spRun = spHumanCreate.json.run as IsolatedRunMeta;
    // Generic compartment API still strictly 403 for Space-scoped human
    assert.equal(
      (await apiJson(daemon.url, SPACE_A_HUMAN, "GET", `/api/compartments/${spRun.isolatedCompartmentId}/records/${spRun.inputRecordId}`)).status,
      403,
    );
    // Global run execute still 403 for Space-scoped human
    assert.equal(
      (await apiJson(daemon.url, SPACE_A_HUMAN, "POST", `/api/isolated-runs/${overTaskRun.id}/execute`, {})).status,
      403,
    );
    // Own Space run: execute -> reveal -> shred ALL succeed!
    const spHumanExec = await apiJson(daemon.url, SPACE_A_HUMAN, "POST", `/api/isolated-runs/${spRun.id}/execute`, {});
    assert.equal(spHumanExec.status, 200);
    assert.equal((spHumanExec.json.run as IsolatedRunMeta).status, "executed");
    const spHumanShow = await apiJson(daemon.url, SPACE_A_HUMAN, "GET", `/api/isolated-runs/${spRun.id}`);
    assert.equal(spHumanShow.status, 200);
    const spHumanRev = await apiJson(daemon.url, SPACE_A_HUMAN, "POST", `/api/isolated-runs/${spRun.id}/reveal`, {});
    assert.equal(spHumanRev.status, 200);
    assert.equal((spHumanRev.json.manifest as IsolatedRunManifest).subjectLabel, "SPACE_HUMAN_OWNED");
    const spHumanShred = await apiJson(daemon.url, SPACE_A_HUMAN, "POST", `/api/isolated-runs/${spRun.id}/shred`, {});
    assert.equal(spHumanShred.status, 200);
    assert.equal(spHumanShred.json.status, "Shredded");

    // NB-2: createEncryptedBackup({ includeSecrets: true }) excludes cmp_isolated_* & cmp_review_* KEKs (both .kek files & kek-envelopes.json!)
    const activeIsoForBk = (
      await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/isolated-runs", {
        spaceId: "spc_a",
        instruction: "Backup KEK exclusion test",
        artifacts: [{ content: "Active clean-room run during backup" }],
      })
    ).json.run as IsolatedRunMeta;
    assert.ok(daemon.kekManager.listKekIds().includes(activeIsoForBk.isolatedCompartmentId));
    // Also place standalone .kek files under secrets/ to prove filename exclusion too
    const dummyIsoKek = path.join(daemon.kekManager.secretsDir, "cmp_isolated_legacy_test.kek");
    const dummyRevKek = path.join(daemon.kekManager.secretsDir, "cmp_review_legacy_test.kek");
    fs.writeFileSync(dummyIsoKek, "dummy-iso-kek", { mode: 0o600 });
    fs.writeFileSync(dummyRevKek, "dummy-rev-kek", { mode: 0o600 });

    const bkRes = createEncryptedBackup({
      dataDir,
      outputPath: backupArchive,
      passphrase: "strong-backup-passphrase-b36",
      includeSecrets: true,
      scryptN: 16_384,
      nowMs: () => wallNow,
    });
    assert.equal(
      bkRes.manifest.entries.some((e) => /cmp_(?:isolated|review)_/i.test(e.relativePath)),
      false,
      "Backup manifest must exclude standalone cmp_isolated_* / cmp_review_* KEK files",
    );
    const restRes = restoreEncryptedBackup({
      archivePath: backupArchive,
      targetDir: restoreDir,
      passphrase: "strong-backup-passphrase-b36",
      clock,
    });
    assert.equal(restRes.kernelChainValid, true);
    assert.equal(fs.existsSync(path.join(restoreDir, "secrets", "cmp_isolated_legacy_test.kek")), false);
    assert.equal(fs.existsSync(path.join(restoreDir, "secrets", "cmp_review_legacy_test.kek")), false);
    const restoredEnvelopes = JSON.parse(
      fs.readFileSync(path.join(restoreDir, "secrets", "kek-envelopes.json"), "utf8"),
    ) as { envelopes: Record<string, unknown> };
    assert.equal(
      Object.keys(restoredEnvelopes.envelopes).some((k) => /^cmp_(?:isolated|review)_/i.test(k)),
      false,
      "Restored kek-envelopes.json must contain ZERO cmp_isolated_* or cmp_review_* KEKs",
    );
    assert.ok("cmp_spc_a" in restoredEnvelopes.envelopes, "Normal Space KEK must remain intact in backup");

    // =========================================================================
    // 7. B3-1 & B3-4 Startup Recovery: orphan 'running' run + crashed reveal + startup expired retention
    // =========================================================================
    // 7a. Orphan 'running' run -> recovered back to 'created' on restart
    const orphanRun = (
      await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/isolated-runs", {
        spaceId: "spc_a",
        instruction: "Orphan running crash recovery",
        artifacts: [{ content: "Recoverable clean payload" }],
      })
    ).json.run as IsolatedRunMeta;

    // 7b. Retained run that will expire while daemon is offline -> shredded on startup
    const bootExpRun = (
      await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/isolated-runs", {
        spaceId: "spc_a",
        instruction: "Startup expired retention test",
        artifacts: [{ content: "OFFLINE_EXPIRED_SECRET_444" }],
        retainInputOnReveal: true,
        retainUntilMs: wallNow + 5_000,
      })
    ).json.run as IsolatedRunMeta;
    assert.equal((await apiJson(daemon.url, ROOT_HUMAN, "POST", `/api/isolated-runs/${bootExpRun.id}/execute`, {})).status, 200);
    assert.equal((await apiJson(daemon.url, ROOT_HUMAN, "POST", `/api/isolated-runs/${bootExpRun.id}/reveal`, {})).status, 200);

    // 7c. Crashed reveal (status='revealed', retain_input_on_reveal=0, flags=0) -> shredded on startup
    const crashedRevRun = (
      await apiJson(daemon.url, ROOT_HUMAN, "POST", "/api/isolated-runs", {
        spaceId: "spc_a",
        instruction: "Crashed reveal recovery test",
        artifacts: [{ content: "CRASHED_REVEAL_SECRET_555" }],
      })
    ).json.run as IsolatedRunMeta;
    assert.equal((await apiJson(daemon.url, ROOT_HUMAN, "POST", `/api/isolated-runs/${crashedRevRun.id}/execute`, {})).status, 200);

    await ws.close();
    await daemon.close();

    // Mutate daemon.sqlite directly to simulate mid-execution crash + mid-reveal crash while offline
    const rawDb = new DatabaseSync(path.join(dataDir, "daemon.sqlite"));
    try {
      rawDb.prepare(`UPDATE sealed_runs SET status = 'running' WHERE id = ?`).run(orphanRun.id);
      rawDb
        .prepare(`UPDATE sealed_runs SET status = 'revealed', input_shredded = 0, manifest_shredded = 0, revealed_at_ms = ? WHERE id = ?`)
        .run(wallNow, crashedRevRun.id);
    } finally {
      rawDb.close();
    }

    // Advance clock past bootExpRun.retainUntilMs while daemon is down
    wallNow += 10_000;
    bootNow += 10_000;

    daemon = await createDaemon({
      dataDir,
      port: 0,
      clock,
      authenticator: makeAuth,
      models: cap.models,
      defaultModel: { provider: cap.providerName, modelId: cap.modelId },
    });

    // Orphan 'running' run recovered to 'created' and executes cleanly!
    assert.equal(daemon.store.isolated.getRun(orphanRun.id)?.status, "created");
    const execRecovered = await apiJson(daemon.url, ROOT_HUMAN, "POST", `/api/isolated-runs/${orphanRun.id}/execute`, {});
    assert.equal(execRecovered.status, 200);
    assert.equal((execRecovered.json.run as IsolatedRunMeta).status, "executed");

    // Offline-expired retained run was auto-shredded on startup!
    const postBootExp = daemon.store.isolated.getRun(bootExpRun.id)!;
    assert.equal(postBootExp.inputShredded, true);
    assert.equal(postBootExp.manifestShredded, true);
    assert.equal(daemon.kernel.getHoldShredState(bootExpRun.inputRecordId), "Shredded");
    assert.equal(daemon.kernel.getHoldShredState(bootExpRun.manifestRecordId), "Shredded");

    // Crashed reveal was completed on startup!
    const postBootCrashed = daemon.store.isolated.getRun(crashedRevRun.id)!;
    assert.equal(postBootCrashed.inputShredded, true);
    assert.equal(postBootCrashed.manifestShredded, true);
    assert.equal(daemon.kernel.getHoldShredState(crashedRevRun.inputRecordId), "Shredded");
    assert.equal(daemon.kernel.getHoldShredState(crashedRevRun.manifestRecordId), "Shredded");
  } finally {
    await ws.close().catch(() => {});
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
    fs.rmSync(path.dirname(backupArchive), { recursive: true, force: true });
    fs.rmSync(restoreDir, { recursive: true, force: true });
    fs.rmSync(symlinkParent, { recursive: true, force: true });
  }
});
