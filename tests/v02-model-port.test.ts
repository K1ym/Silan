import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import type { Api, Model } from "@earendil-works/pi-ai";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxThinking,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import {
  assertStaticPrefixCacheSafe,
  BudgetExceededError,
  classifyTurnWeight,
  createModelPort,
  DEFAULT_CONTEXT_WINDOW,
  estimateConservativeTurnCostUsd,
  LIGHTWEIGHT_TOOL_SCHEMA_TOKEN_BUDGET,
  parseImageAttachment,
  parsePdfAttachment,
  parseTabularAttachment,
  parseTextAttachment,
  resolveContextWindow,
  resolveEffectiveMaxOutputTokens,
  selectTurnTools,
  type TurnToolDefinition,
} from "../packages/ports/src/model/index.ts";
import { OutputRedactor } from "../packages/secrets/src/index.ts";

function buildTestTools(): TurnToolDefinition[] {
  const core: TurnToolDefinition[] = [
    {
      name: "get_status",
      description: "Read current space status.",
      tier: "core",
      priority: 10,
      parameters: { type: "object", properties: { spaceId: { type: "string" } } },
    },
    {
      name: "open_memory",
      description: "Read one memory card by ID.",
      tier: "core",
      priority: 5,
      parameters: { type: "object", properties: { memoryId: { type: "string" } }, required: ["memoryId"] },
    },
  ];
  const heavy: TurnToolDefinition[] = Array.from({ length: 14 }, (_, i) => ({
    name: `heavy_tool_${i}`,
    description: `Heavy analytical or editing tool number ${i} with verbose guidance `.repeat(8),
    tier: "heavy",
    parameters: {
      type: "object",
      properties: {
        targetPath: { type: "string", description: "Absolute target path inside mounted folder" },
        patch: { type: "string", description: "Unified diff content to apply atomically" },
        options: { type: "object", properties: { dryRun: { type: "boolean" }, mode: { type: "string" } } },
      },
      required: ["targetPath", "patch"],
    },
  }));
  return [...core, ...heavy];
}

test("MODEL-1: Context window W resolution follows strict override -> pi-ai catalog -> builtin table -> 128k fallback", () => {
  const catalog = builtinModels();

  // 1. User override wins over everything
  const overridden = resolveContextWindow({
    provider: "anthropic",
    modelId: "claude-sonnet-4-5",
    overrides: { "anthropic/claude-sonnet-4-5": 512_000 },
    models: catalog,
  });
  assert.equal(overridden.contextWindow, 512_000);
  assert.equal(overridden.source, "override");

  // 2. Real pi-ai built-in catalog lookup
  const openaiSample = catalog.getModels("openai")[0];
  assert.ok(openaiSample, "Expected built-in openai catalog models");
  const fromCatalog = resolveContextWindow({
    provider: "openai",
    modelId: openaiSample.id,
    models: catalog,
  });
  assert.equal(fromCatalog.contextWindow, openaiSample.contextWindow);
  assert.equal(fromCatalog.source, "pi-ai-catalog");

  // 3. Built-in common model prefix table when not in injected Models
  const fromTable = resolveContextWindow({
    provider: "custom-proxy",
    modelId: "gemini-2.5-pro-20260101",
  });
  assert.equal(fromTable.contextWindow, 1_048_576);
  assert.equal(fromTable.source, "builtin-table");

  // 4. Unknown custom model falls back safely to 128k (and does not falsely match 'o3' prefix!)
  const fallback = resolveContextWindow({ provider: "local", modelId: "o365-custom-ft" });
  assert.equal(fallback.contextWindow, DEFAULT_CONTEXT_WINDOW);
  assert.equal(fallback.source, "fallback");
});

test("MODEL-2: 2-tier lazy tool mounting keeps lightweight turns <1500t and rejects volatile timestamps in static prefix", () => {
  const allTools = buildTestTools();

  assert.equal(classifyTurnWeight({ text: "你好" }), "lightweight");
  assert.equal(classifyTurnWeight({ text: "ok, thanks!" }), "lightweight");
  assert.equal(classifyTurnWeight({ text: "收到" }), "lightweight");
  assert.equal(classifyTurnWeight({ text: "请帮我分析这份财报并修改 /tmp/report.md" }), "heavyweight");
  assert.equal(classifyTurnWeight({ text: "hi", hasAttachments: true }), "heavyweight");

  const lightSel = selectTurnTools(allTools, "lightweight");
  assert.equal(lightSel.tools.length, 2);
  assert.ok(
    lightSel.estimatedTokens < LIGHTWEIGHT_TOOL_SCHEMA_TOKEN_BUDGET,
    `Lightweight tool schema tokens (${lightSel.estimatedTokens}) must stay < 1500`,
  );

  const heavySel = selectTurnTools(allTools, "heavyweight");
  assert.equal(heavySel.tools.length, allTools.length);
  assert.ok(heavySel.estimatedTokens > LIGHTWEIGHT_TOOL_SCHEMA_TOKEN_BUDGET);

  // Static system prefix MUST reject minute/second-level timestamps
  assert.doesNotThrow(() => assertStaticPrefixCacheSafe("You are Silan, a local-first personal Agent OS."));
  assert.throws(
    () => assertStaticPrefixCacheSafe("You are Silan. Generated at 2026-12-17T15:30:00Z"),
    /StaticPrefixCacheViolation/,
  );
  assert.throws(() => assertStaticPrefixCacheSafe("You are Silan. Current time: 15:42"), /StaticPrefixCacheViolation/);
  assert.throws(() => assertStaticPrefixCacheSafe("You are Silan. 当前时间: 2026-12-17 15:42"), /StaticPrefixCacheViolation/);
});

test("MODEL-3: ModelPort streams text/thinking/toolCalls via pi-ai, tracks cache hits & USD spend, and enforces daily/task caps", async () => {
  const faux = fauxProvider({
    provider: "faux-ai",
    models: [
      {
        id: "faux-sonnet",
        reasoning: true,
        contextWindow: 200_000,
        maxTokens: 8192,
        // Per-1M token pricing (high enough to verify real calculateCost & budget caps cleanly)
        cost: { input: 30, output: 150, cacheRead: 3, cacheWrite: 37.5 },
      },
    ],
  });
  const models = createModels();
  models.setProvider(faux.provider);

  const observedToolCounts: number[] = [];
  const observedReasoning: Array<string | undefined> = [];

  faux.setResponses([
    (ctx, opts) => {
      const sysMsg = ctx.messages.find((m) => m.role === "system");
      observedToolCounts.push(sysMsg && "toolsAdded" in sysMsg ? (sysMsg.toolsAdded?.length ?? 0) : 0);
      observedReasoning.push(opts?.reasoning);
      return fauxAssistantMessage([fauxText("你好！随时待命。")], { stopReason: "stop" });
    },
    (ctx, opts) => {
      const sysMsg = ctx.messages.find((m) => m.role === "system");
      observedToolCounts.push(sysMsg && "toolsAdded" in sysMsg ? (sysMsg.toolsAdded?.length ?? 0) : 0);
      observedReasoning.push(opts?.reasoning);
      return fauxAssistantMessage(
        [
          fauxThinking("Checking mounted file metrics..."),
          fauxToolCall("heavy_tool_0", { targetPath: "/tmp/a.md", patch: "+ok" }, { id: "tc_1" }),
          fauxText("已完成分析并准备补丁。"),
        ],
        { stopReason: "toolUse" },
      );
    },
  ]);

  let now = 1_765_984_800_000;
  const recorded: number[] = [];
  const redactor = new OutputRedactor();
  redactor.register("LEAK_KEY", "sk-proj-DO_NOT_ECHO_ME_1234567890");

  const port = createModelPort({
    models,
    budget: { dailyLimitUsd: 5.0, perTaskLimitUsd: 2.0 },
    nowMs: () => now,
    redactor,
    onSpendRecord: (r) => {
      recorded.push(r.costUsd);
    },
  });

  const tools = buildTestTools();
  const staticPrefix =
    "You are Silan, a local-first personal Agent OS governing context and execution. " +
    "Preserve user sovereignty, avoid demo theater, and keep all local mutations reversible.";

  // Turn 1: lightweight greeting mounts minimal tools (<1500t) & warms prompt cache on staticPrefix
  const h1 = port.streamTurn({
    provider: "faux-ai",
    modelId: "faux-sonnet",
    spaceId: "spc_1",
    taskId: "task_light",
    sessionId: "sess_prompt_cache",
    staticSystemPrefix: staticPrefix,
    dynamicContext: "[SituationFrame generatedAt=2026-12-17T15:30:00Z]",
    userText: "你好",
    tools,
  });
  const deltas: string[] = [];
  for await (const ev of h1.events) {
    if (ev.type === "text_delta") deltas.push(ev.delta);
  }
  const r1 = await h1.result();
  assert.equal(r1.turnWeight, "lightweight");
  assert.equal(observedToolCounts[0], 2);
  assert.ok(r1.estimatedToolSchemaTokens < 1500);
  assert.equal(deltas.join(""), "你好！随时待命。");
  assert.ok(r1.usage.cacheWriteTokens > 0, "First turn should populate prompt cache");
  assert.ok(r1.usage.costUsd > 0, "Catalog cost calculation should produce positive USD cost");
  assert.equal(r1.contextWindow.contextWindow, 200_000);

  // Turn 2: heavyweight turn with SAME sessionId & SAME staticPrefix hits prompt cache while changing dynamicContext!
  now += 25;
  const h2 = port.streamTurn({
    provider: "faux-ai",
    modelId: "faux-sonnet",
    spaceId: "spc_1",
    taskId: "task_heavy",
    sessionId: "sess_prompt_cache",
    staticSystemPrefix: staticPrefix,
    dynamicContext: "[SituationFrame generatedAt=2026-12-17T15:35:00Z]",
    userText: "请分析 /tmp/a.md 并输出修改方案",
    tools,
    thinkingEffort: "high",
  });
  const thinkingDeltas: string[] = [];
  const toolCalls: string[] = [];
  for await (const ev of h2.events) {
    if (ev.type === "thinking_delta") thinkingDeltas.push(ev.delta);
    if (ev.type === "tool_call") toolCalls.push(ev.toolCall.name);
  }
  const r2 = await h2.result();
  assert.equal(r2.turnWeight, "heavyweight");
  assert.equal(observedToolCounts[1], tools.length);
  assert.equal(observedReasoning[1], "high");
  assert.ok(thinkingDeltas.join("").includes("Checking mounted file metrics"));
  assert.deepStrictEqual(toolCalls, ["heavy_tool_0"]);
  assert.ok(r2.usage.cacheReadTokens > 0, "Second turn with stable static prefix should hit prompt cache");
  assert.ok(r2.usage.cachedRatio > 0 && r2.usage.cachedRatio <= 1);
  assert.equal(recorded.length, 2);

  const totalSpent = r1.usage.costUsd + r2.usage.costUsd;

  // Tighten daily budget to <= totalSpent -> Turn 3 MUST fail BEFORE dispatch with BudgetExceededError(daily)!
  port.setBudget({ dailyLimitUsd: totalSpent, perTaskLimitUsd: 10 });
  assert.throws(
    () =>
      port.streamTurn({
        provider: "faux-ai",
        modelId: "faux-sonnet",
        staticSystemPrefix: staticPrefix,
        userText: "hi",
      }),
    (err: unknown) => err instanceof BudgetExceededError && err.scope === "daily",
  );

  // Raise daily limit, tighten perTaskLimitUsd to <= r2.usage.costUsd -> task_heavy MUST fail with BudgetExceededError(task)!
  port.setBudget({ dailyLimitUsd: 10, perTaskLimitUsd: r2.usage.costUsd });
  assert.throws(
    () =>
      port.streamTurn({
        provider: "faux-ai",
        modelId: "faux-sonnet",
        taskId: "task_heavy",
        staticSystemPrefix: staticPrefix,
        userText: "hi",
      }),
    (err: unknown) => err instanceof BudgetExceededError && err.scope === "task",
  );

  // probeModel works cleanly via transport and redacts API keys on failure
  port.setBudget({ dailyLimitUsd: 10, perTaskLimitUsd: 10 });
  faux.appendResponses([fauxAssistantMessage("OK", { stopReason: "stop" })]);
  const probeOk = await port.probeModel({ provider: "faux-ai", modelId: "faux-sonnet" });
  assert.equal(probeOk.ok, true);
  assert.equal(probeOk.text, "OK");

  const probeMissing = await port.probeModel({
    provider: "faux-ai",
    modelId: "nonexistent-model",
    apiKey: "sk-proj-DO_NOT_ECHO_ME_1234567890",
  });
  assert.equal(probeMissing.ok, false);
  assert.equal(probeMissing.error?.includes("DO_NOT_ECHO_ME"), false);
});

test("MODEL-6: Default conservative reservation blocks concurrent budget overshoot (without manual estimate) and hydrates spend across restarts", async () => {
  const faux = fauxProvider({
    provider: "faux-paid",
    models: [
      {
        id: "paid-model",
        contextWindow: 128_000,
        maxTokens: 4096,
        // $10/M input, $50/M output -> conservative 4096-token output reservation ~= $0.205 per concurrent turn
        cost: { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 },
      },
    ],
  });
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(Array.from({ length: 6 }, (_, i) => fauxAssistantMessage(`reply-${i}`, { stopReason: "stop" })));

  const now = 1_765_984_800_000;
  const port1 = createModelPort({
    models,
    nowMs: () => now,
    budget: { dailyLimitUsd: 0.5, perTaskLimitUsd: 0.5 },
  });

  // Launch 6 concurrent turns — even passing estimatedMinCostUsd: 0 or 0.01 CANNOT weaken conservativeCost!
  const started: Array<ReturnType<typeof port1.streamTurn>> = [];
  let blockedCount = 0;
  for (let i = 0; i < 6; i++) {
    try {
      started.push(
        port1.streamTurn({
          provider: "faux-paid",
          modelId: "paid-model",
          staticSystemPrefix: "You are Silan.",
          userText: "hi",
          estimatedMinCostUsd: i % 2 === 0 ? 0 : 0.01,
        }),
      );
    } catch (err) {
      if (err instanceof BudgetExceededError && err.scope === "daily") blockedCount += 1;
      else throw err;
    }
  }
  assert.equal(started.length, 2, "At most 2 concurrent ~$0.205 worst-case turns may start under $0.50 daily cap");
  assert.equal(blockedCount, 4, "Remaining 4 concurrent turns must fail closed with BudgetExceededError");
  await Promise.all(started.map((h) => h.result()));

  // Non-finite or non-positive estimatedMinCostUsd / maxTokens MUST fail closed (never bypass budget reservation!)
  for (const badEst of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0.5]) {
    assert.throws(
      () =>
        port1.streamTurn({
          provider: "faux-paid",
          modelId: "paid-model",
          staticSystemPrefix: "You are Silan.",
          userText: "hi",
          estimatedMinCostUsd: badEst,
        }),
      /InvalidEstimatedMinCostUsd/,
    );
  }
  for (const badMax of [0, -10, Number.NaN, Number.POSITIVE_INFINITY, 12.5]) {
    assert.throws(
      () =>
        port1.streamTurn({
          provider: "faux-paid",
          modelId: "paid-model",
          staticSystemPrefix: "You are Silan.",
          userText: "hi",
          maxTokens: badMax,
        }),
      /InvalidMaxTokens/,
    );
  }

  // Restart hydration via initialSpendRecords preserves spent total
  const persisted = [...port1.getSpendRecords()];
  assert.equal(persisted.length, 2);
  const port2 = createModelPort({
    models,
    nowMs: () => now,
    budget: { dailyLimitUsd: port1.getBudgetStatus().dailySpentUsd, perTaskLimitUsd: 10 },
    initialSpendRecords: persisted,
  });
  assert.equal(port2.getBudgetStatus().dailySpentUsd, port1.getBudgetStatus().dailySpentUsd);
  assert.throws(
    () =>
      port2.streamTurn({
        provider: "faux-paid",
        modelId: "paid-model",
        staticSystemPrefix: "You are Silan.",
        userText: "hi",
      }),
    (err: unknown) => err instanceof BudgetExceededError && err.scope === "daily",
  );
});

test("MODEL-4: Multimodal parsers validate image magic bytes, parse RFC-4180 CSV/TSV, normalize text, and run PDF hooks", async () => {
  // Valid 1x1 PNG header + IHDR
  const pngBuf = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, // PNG signature
    0x00, 0x00, 0x00, 0x0d, // IHDR length
    0x49, 0x48, 0x44, 0x52, // IHDR
    0x00, 0x00, 0x01, 0x40, // width = 320
    0x00, 0x00, 0x00, 0xf0, // height = 240
  ]);
  const img = parseImageAttachment({ data: pngBuf, mimeType: "image/png", filename: "shot.png" });
  assert.equal(img.width, 320);
  assert.equal(img.height, 240);
  assert.equal(img.contentBlock.type, "image");
  assert.equal(img.contentBlock.mimeType, "image/png");

  // Spoofed MIME type (PNG bytes labeled as image/jpeg) must fail
  assert.throws(
    () => parseImageAttachment({ data: pngBuf, mimeType: "image/jpeg" }),
    /ImageMimeMismatch/,
  );
  assert.throws(() => parseImageAttachment({ data: Buffer.from("not-an-image"), mimeType: "image/png" }), /InvalidImageMagicBytes/);

  // RFC-4180 CSV with quoted comma, escaped quote, and CRLF
  const csv = '\uFEFFName,Amount,Note\r\n"Acme, Inc.",1250.5,"Quoted ""Q4"" deal"\r\nBeta,400,Clean\r\n';
  const tbl = parseTabularAttachment({ text: csv, filename: "deals.csv", maxPreviewRows: 1 });
  assert.deepStrictEqual(tbl.headers, ["Name", "Amount", "Note"]);
  assert.equal(tbl.rowCount, 2);
  assert.equal(tbl.columnTypes.Amount, "number");
  assert.equal(tbl.previewRows.length, 1);
  assert.deepStrictEqual(tbl.previewRows[0], ["Acme, Inc.", "1250.5", 'Quoted "Q4" deal']);
  assert.equal(tbl.truncatedRows, 1);
  assert.ok(tbl.markdownSummary.includes("1 additional rows omitted"));

  // TSV
  const tsv = "k\tactive\nalpha\ttrue\nbeta\tfalse\n";
  const tsvParsed = parseTabularAttachment({ text: tsv, filename: "flags.tsv" });
  assert.equal(tsvParsed.format, "tsv");
  assert.equal(tsvParsed.columnTypes.active, "boolean");

  // Text/Markdown normalization + explicit truncation accounting (never silent)
  const txt = parseTextAttachment({ text: "\uFEFFLine 1  \r\n\r\n\r\n\r\nLine 2", maxChars: 10 });
  assert.equal(txt.truncated, true);
  assert.ok(txt.omittedChars > 0);
  assert.equal(txt.text.includes("\r"), false);

  // PDF validation + built-in literal extractor + custom hook + honest compressed fallback
  const simplePdf = Buffer.from("%PDF-1.4\n1 0 obj <<>> stream\nBT (Revenue 2026: $4.2M) Tj ET\nendstream\n%%EOF", "latin1");
  const parsedSimple = await parsePdfAttachment({ data: simplePdf, filename: "memo.pdf" });
  assert.equal(parsedSimple.extracted, true);
  assert.equal(parsedSimple.text, "Revenue 2026: $4.2M");

  const compressedPdf = Buffer.from("%PDF-1.7\n1 0 obj <</Filter/FlateDecode>> stream\n\x78\x9c\x03\x00\nendstream\n%%EOF", "latin1");
  const parsedCompressed = await parsePdfAttachment({ data: compressedPdf, filename: "scan.pdf" });
  assert.equal(parsedCompressed.extracted, false);
  assert.equal(parsedCompressed.requiresExternalExtractor, true);

  const parsedHooked = await parsePdfAttachment({
    data: compressedPdf,
    filename: "scan.pdf",
    extractor: async () => "Extracted via external PDF hook",
  });
  assert.equal(parsedHooked.extracted, true);
  assert.equal(parsedHooked.text, "Extracted via external PDF hook");

  await assert.rejects(() => parsePdfAttachment({ data: Buffer.from("NOT_A_PDF") }), /InvalidPdfHeader/);
});

test("MODEL-5: Streaming chunk-boundary secret redaction and concurrent in-flight budget reservation", async () => {
  const splitSecret = "sk-proj-SPLIT_CHUNK_SECRET_99887766";
  const shortPrefixSecret = "ABCD1234";
  const longOverlapSecret = "ABCD1234WXYZ5678qrst";
  const redactor = new OutputRedactor();
  redactor.register("SPLIT_KEY", splitSecret);
  redactor.register("SHORT", shortPrefixSecret);
  redactor.register("LONG", longOverlapSecret);

  const faux = fauxProvider({
    provider: "faux-ai",
    tokenSize: { min: 2, max: 3 },
    models: [{ id: "faux-fast", contextWindow: 128_000, maxTokens: 1024 }],
  });
  const models = createModels();
  models.setProvider(faux.provider);

  faux.setResponses([
    fauxAssistantMessage(`Here is the value: ${splitSecret} and ${longOverlapSecret} done.`, { stopReason: "stop" }),
    fauxAssistantMessage("ok-1", { stopReason: "stop" }),
  ]);

  const port = createModelPort({
    models,
    redactor,
    budget: { dailyLimitUsd: 1.0, perTaskLimitUsd: 1.0 },
  });

  // Chunk-split secret & overlapping prefix secrets must NEVER leak any suffix across text_delta chunks!
  const h = port.streamTurn({
    provider: "faux-ai",
    modelId: "faux-fast",
    staticSystemPrefix: "You are Silan.",
    userText: "hello",
  });
  let streamed = "";
  for await (const ev of h.events) {
    if (ev.type === "text_delta") {
      assert.equal(ev.delta.includes(splitSecret), false);
      assert.equal(ev.delta.includes("WXYZ5678qrst"), false, "Longer overlapping secret suffix must not leak");
      streamed += ev.delta;
    }
  }
  const res = await h.result();
  assert.equal(streamed.includes(splitSecret), false);
  assert.equal(streamed.includes("WXYZ5678qrst"), false);
  assert.ok(streamed.includes("[REDACTED:SPLIT_KEY]"));
  assert.ok(streamed.includes("[REDACTED:LONG]"));
  assert.equal(res.text.includes(splitSecret), false);
  assert.equal(res.text.includes("WXYZ5678qrst"), false);
  assert.ok(res.text.includes("[REDACTED:SPLIT_KEY]"));
  assert.ok(res.text.includes("[REDACTED:LONG]"));

  // Concurrent in-flight budget reservation prevents parallel daily-cap overshoot
  const inFlight = port.streamTurn({
    provider: "faux-ai",
    modelId: "faux-fast",
    staticSystemPrefix: "You are Silan.",
    userText: "hi",
    estimatedMinCostUsd: 0.6,
  });
  assert.throws(
    () =>
      port.streamTurn({
        provider: "faux-ai",
        modelId: "faux-fast",
        staticSystemPrefix: "You are Silan.",
        userText: "hi",
        estimatedMinCostUsd: 0.6,
      }),
    (err: unknown) => err instanceof BudgetExceededError && err.scope === "daily",
  );
  await inFlight.result();
});

test("MODEL-7: Thinking budget expansion is included in worst-case reservation (Anthropic budget vs adaptive) and non-finite model costs fail closed", async () => {
  const capturedBodies: Array<Record<string, unknown>> = [];
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
    capturedBodies.push(body);
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" });
    res.write(
      `event: message_start\ndata: ${JSON.stringify({
        type: "message_start",
        message: {
          id: "msg_1",
          type: "message",
          role: "assistant",
          model: String(body.model ?? "claude-opus-4-5"),
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 100, output_tokens: 1 },
        },
      })}\n\n`,
    );
    res.write(
      `event: content_block_start\ndata: ${JSON.stringify({
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "" },
      })}\n\n`,
    );
    res.write(
      `event: content_block_delta\ndata: ${JSON.stringify({
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: "ok" },
      })}\n\n`,
    );
    res.write(`event: content_block_stop\ndata: ${JSON.stringify({ type: "content_block_stop", index: 0 })}\n\n`);
    res.write(
      `event: message_delta\ndata: ${JSON.stringify({
        type: "message_delta",
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: 10 },
      })}\n\n`,
    );
    res.write(`event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port: listenPort } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${listenPort}`;

  try {
    const catalog = builtinModels();
    const anthProvider = catalog.getProvider("anthropic")!;
    const baseOpus = catalog.getModel("anthropic", "claude-opus-4-5")!;
    assert.ok(baseOpus, "Expected claude-opus-4-5 in pi-ai catalog");

    const budgetThinkingModel: Model<Api> = {
      ...baseOpus,
      provider: "local-anthropic",
      id: "claude-opus-4-5-budget",
      baseUrl,
      reasoning: true,
      maxTokens: 64000,
      cost: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
      compat: { supportsStrictTools: true },
    };
    const adaptiveThinkingModel: Model<Api> = {
      ...budgetThinkingModel,
      id: "claude-opus-4-5-adaptive",
      compat: { supportsStrictTools: true, forceAdaptiveThinking: true },
    };

    const models = createModels();
    models.setProvider({
      ...anthProvider,
      id: "local-anthropic",
      baseUrl,
      getModels: () => [budgetThinkingModel, adaptiveThinkingModel],
    });

    // Effective max output must match pi-ai's adjustMaxTokensForThinking(1000, 64000, "high") = 17384
    assert.equal(
      resolveEffectiveMaxOutputTokens({ model: budgetThinkingModel, maxOutputTokens: 1000, reasoning: "high" }),
      17384,
    );
    assert.equal(
      resolveEffectiveMaxOutputTokens({ model: adaptiveThinkingModel, maxOutputTokens: 1000, reasoning: "high" }),
      1000,
    );

    // Budget-thinking: $0.50 daily cap -> each turn reserves ~$0.435 (17384 * $25/M) -> at most 1 concurrent turn!
    const port = createModelPort({
      models,
      budget: { dailyLimitUsd: 0.5, perTaskLimitUsd: 0.5 },
    });
    const started: Array<ReturnType<typeof port.streamTurn>> = [];
    let blocked = 0;
    for (let i = 0; i < 5; i++) {
      try {
        started.push(
          port.streamTurn({
            provider: "local-anthropic",
            modelId: "claude-opus-4-5-budget",
            staticSystemPrefix: "You are Silan.",
            userText: "Analyze architecture.",
            maxTokens: 1000,
            thinkingEffort: "high",
            apiKey: "test-local-key",
          }),
        );
      } catch (err) {
        if (err instanceof BudgetExceededError && err.scope === "daily") blocked += 1;
        else throw err;
      }
    }
    assert.equal(started.length, 1, "Only 1 budget-thinking high-effort turn may start under $0.50 cap");
    assert.equal(blocked, 4);
    await Promise.all(started.map((h) => h.result()));

    // Verify captured wire payload max_tokens matches our reserved ceiling
    assert.equal(capturedBodies.length, 1);
    assert.equal(capturedBodies[0]!.max_tokens, 17384);
    const reservedUsd = estimateConservativeTurnCostUsd({
      model: budgetThinkingModel,
      estimatedInputTokens: 50,
      maxOutputTokens: 1000,
      reasoning: "high",
    });
    const wireWorstCaseUsd = (Number(capturedBodies[0]!.max_tokens) * 25) / 1_000_000;
    assert.ok(reservedUsd >= wireWorstCaseUsd, `Reservation ${reservedUsd} must cover wire max_tokens cost ${wireWorstCaseUsd}`);

    // Adaptive control: wire sends max_tokens=1000 (~$0.025 worst-case), so 3 concurrent turns fit easily under $0.50
    const adaptivePort = createModelPort({
      models,
      budget: { dailyLimitUsd: 0.5, perTaskLimitUsd: 0.5 },
    });
    const adaptiveTurns = Array.from({ length: 3 }, () =>
      adaptivePort.streamTurn({
        provider: "local-anthropic",
        modelId: "claude-opus-4-5-adaptive",
        staticSystemPrefix: "You are Silan.",
        userText: "Analyze architecture.",
        maxTokens: 1000,
        thinkingEffort: "high",
        apiKey: "test-local-key",
      }),
    );
    await Promise.all(adaptiveTurns.map((h) => h.result()));
    assert.equal(capturedBodies[1]!.max_tokens, 1000);

    // Non-finite model pricing or maxTokens MUST throw (never silently fall back to $0)
    assert.throws(
      () =>
        estimateConservativeTurnCostUsd({
          model: { ...budgetThinkingModel, cost: { input: Number.NaN, output: 25, cacheRead: 0, cacheWrite: 0 } },
          estimatedInputTokens: 100,
          maxOutputTokens: 100,
        }),
      /InvalidModelCost/,
    );
    assert.throws(
      () =>
        estimateConservativeTurnCostUsd({
          model: { ...budgetThinkingModel, maxTokens: Number.POSITIVE_INFINITY },
          estimatedInputTokens: 100,
        }),
      /InvalidModelMaxTokens/,
    );
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("MODEL-8: Aborted, mid-stream errored, and early-abandoned turns cancel upstream requests and record billed spend", async () => {
  let mode: "stall-after-first-chunk" | "sse-error-after-start" | "openai-stall" = "stall-after-first-chunk";
  let abortedRequestCount = 0;
  const abortWaiters: Array<() => void> = [];
  const waitForAbortedCount = async (target: number): Promise<void> => {
    const deadline = Date.now() + 1000;
    while (abortedRequestCount < target && Date.now() < deadline) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 50);
        abortWaiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  };
  const pendingTimers = new Set<ReturnType<typeof setTimeout>>();

  const server = http.createServer(async (req, res) => {
    for await (const _ of req) {
      // consume request body
    }
    res.on("close", () => {
      if (!res.writableEnded) {
        abortedRequestCount += 1;
        while (abortWaiters.length > 0) abortWaiters.shift()?.();
      }
    });

    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" });

    if (mode === "openai-stall") {
      res.write(
        `data: ${JSON.stringify({
          id: "chatcmpl_1",
          object: "chat.completion.chunk",
          created: 1765984800,
          model: "local-gpt",
          choices: [{ index: 0, delta: { role: "assistant", content: "first chunk " }, finish_reason: null }],
        })}\n\n`,
      );
      const t = setTimeout(() => {
        pendingTimers.delete(t);
        if (!res.writableEnded) res.end();
      }, 10_000);
      pendingTimers.add(t);
      res.on("close", () => {
        clearTimeout(t);
        pendingTimers.delete(t);
      });
      return;
    }

    // Anthropic SSE: message_start already reports 100,000 input tokens ($0.50 at $5/M)
    res.write(
      `event: message_start\ndata: ${JSON.stringify({
        type: "message_start",
        message: {
          id: "msg_billed",
          type: "message",
          role: "assistant",
          model: "claude-opus-4-5-local",
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 100_000, output_tokens: 0 },
        },
      })}\n\n`,
    );

    if (mode === "sse-error-after-start") {
      res.write(
        `event: error\ndata: ${JSON.stringify({
          type: "error",
          error: { type: "overloaded_error", message: "Upstream overloaded mid-stream" },
        })}\n\n`,
      );
      res.end();
      return;
    }

    res.write(
      `event: content_block_start\ndata: ${JSON.stringify({
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "" },
      })}\n\n`,
    );
    res.write(
      `event: content_block_delta\ndata: ${JSON.stringify({
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: "partial answer before cancel" },
      })}\n\n`,
    );
    const t = setTimeout(() => {
      pendingTimers.delete(t);
      if (!res.writableEnded) res.end();
    }, 10_000);
    pendingTimers.add(t);
    res.on("close", () => {
      clearTimeout(t);
      pendingTimers.delete(t);
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port: listenPort } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${listenPort}`;

  try {
    const catalog = builtinModels();
    const anthProvider = catalog.getProvider("anthropic")!;
    const baseOpus = catalog.getModel("anthropic", "claude-opus-4-5")!;
    const oaiCompletionsProvider = catalog.getProvider("groq")!;
    const localClaude: Model<Api> = {
      ...baseOpus,
      provider: "local-anthropic",
      id: "claude-opus-4-5-local",
      baseUrl,
      maxTokens: 1000,
      cost: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
    };
    const localOpenAI: Model<Api> = {
      id: "local-gpt",
      name: "Local GPT",
      api: "openai-completions",
      provider: "local-openai",
      baseUrl: `${baseUrl}/v1`,
      reasoning: false,
      input: ["text"],
      cost: { input: 10, output: 50, cacheRead: 1, cacheWrite: 0 },
      contextWindow: 128_000,
      maxTokens: 1000,
    };

    const models = createModels();
    models.setProvider({ ...anthProvider, id: "local-anthropic", baseUrl, getModels: () => [localClaude] });
    models.setProvider({
      ...oaiCompletionsProvider,
      id: "local-openai",
      baseUrl: `${baseUrl}/v1`,
      getModels: () => [localOpenAI],
    });

    // A) Early caller exit (`break` after first text_delta) aborts upstream & records $0.50+ per turn -> blocks 3rd turn under $1.00 cap!
    mode = "stall-after-first-chunk";
    const portEarly = createModelPort({ models, budget: { dailyLimitUsd: 1.0, perTaskLimitUsd: 1.0 } });
    for (let i = 0; i < 2; i++) {
      const h = portEarly.streamTurn({
        provider: "local-anthropic",
        modelId: "claude-opus-4-5-local",
        staticSystemPrefix: "You are Silan.",
        userText: "Write a long report.",
        maxTokens: 1000,
        apiKey: "test-local-key",
      });
      for await (const ev of h.events) {
        if (ev.type === "text_delta") break;
      }
    }
    assert.ok(portEarly.getBudgetStatus().dailySpentUsd >= 1.0, "Abandoned turns must record billed spend");
    assert.equal(portEarly.getSpendRecords().length, 2);
    await waitForAbortedCount(2);
    assert.ok(abortedRequestCount >= 2, "Early exit must abort underlying HTTP requests");
    assert.throws(
      () =>
        portEarly.streamTurn({
          provider: "local-anthropic",
          modelId: "claude-opus-4-5-local",
          staticSystemPrefix: "You are Silan.",
          userText: "Should be blocked",
          maxTokens: 1000,
          apiKey: "test-local-key",
        }),
      (err: unknown) => err instanceof BudgetExceededError && err.scope === "daily",
    );

    // B) External AbortSignal mid-stream records billed spend before rejecting
    const portAbort = createModelPort({ models, budget: { dailyLimitUsd: 1.0, perTaskLimitUsd: 1.0 } });
    const ac = new AbortController();
    const hAbort = portAbort.streamTurn({
      provider: "local-anthropic",
      modelId: "claude-opus-4-5-local",
      staticSystemPrefix: "You are Silan.",
      userText: "Long report",
      maxTokens: 1000,
      apiKey: "test-local-key",
      signal: ac.signal,
    });
    let sawErrorEvent = false;
    for await (const ev of hAbort.events) {
      if (ev.type === "text_delta") ac.abort(new Error("UserCancelled"));
      if (ev.type === "error") sawErrorEvent = true;
    }
    assert.equal(sawErrorEvent, true);
    await assert.rejects(() => hAbort.result());
    assert.ok(portAbort.getBudgetStatus().dailySpentUsd >= 0.5, "Aborted turn must record provider-billed input cost");
    assert.equal(portAbort.getSpendRecords().length, 1);

    // C) Mid-stream provider SSE error after message_start records billed spend
    mode = "sse-error-after-start";
    const portErr = createModelPort({ models, budget: { dailyLimitUsd: 1.0, perTaskLimitUsd: 1.0 } });
    await assert.rejects(() =>
      portErr.completeTurn({
        provider: "local-anthropic",
        modelId: "claude-opus-4-5-local",
        staticSystemPrefix: "You are Silan.",
        userText: "Trigger mid-stream error",
        maxTokens: 1000,
        apiKey: "test-local-key",
      }),
    );
    assert.ok(portErr.getBudgetStatus().dailySpentUsd >= 0.5, "Mid-stream errored turn must record billed spend");
    assert.equal(portErr.getSpendRecords().length, 1);

    // D) Trailing-usage openai-completions stream abandoned mid-response still aborts upstream & records fallback spend
    mode = "openai-stall";
    const portOai = createModelPort({ models, budget: { dailyLimitUsd: 1.0, perTaskLimitUsd: 1.0 } });
    const hOai = portOai.streamTurn({
      provider: "local-openai",
      modelId: "local-gpt",
      staticSystemPrefix: "You are Silan.",
      userText: "A".repeat(4000),
      maxTokens: 1000,
      apiKey: "test-local-key",
    });
    let sawOaiText = false;
    for await (const ev of hOai.events) {
      if (ev.type === "text_delta") {
        sawOaiText = true;
        break;
      }
    }
    assert.equal(sawOaiText, true);
    assert.ok(
      portOai.getBudgetStatus().dailySpentUsd > 0,
      "Abandoned trailing-usage stream must record fallback estimated spend instead of $0",
    );
    assert.equal(portOai.getSpendRecords().length, 1);
  } finally {
    for (const t of pendingTimers) clearTimeout(t);
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("MODEL-9: Conservative reservation covers cache-write premiums (short/long) & tiers, validates/normalizes IDs pre-flight, and fails closed if spend persistence throws", async () => {
  const catalog = builtinModels();
  const baseOpus = catalog.getModel("anthropic", "claude-opus-4-5")!;

  // 1) Cache-write pricing multipliers (none = 1x, short = 1.25x cacheWrite, long = 2x input)
  const costNone = estimateConservativeTurnCostUsd({
    model: baseOpus,
    estimatedInputTokens: 100_000,
    maxOutputTokens: 1000,
    cacheRetention: "none",
  });
  const costShort = estimateConservativeTurnCostUsd({
    model: baseOpus,
    estimatedInputTokens: 100_000,
    maxOutputTokens: 1000,
    cacheRetention: "short",
  });
  const costLong = estimateConservativeTurnCostUsd({
    model: baseOpus,
    estimatedInputTokens: 100_000,
    maxOutputTokens: 1000,
    cacheRetention: "long",
  });
  assert.ok(Math.abs(costNone - 0.525) < 1e-9, `Expected 0.525, got ${costNone}`);
  assert.ok(Math.abs(costShort - 0.65) < 1e-9, `Expected 0.65, got ${costShort}`);
  assert.ok(Math.abs(costLong - 1.025) < 1e-9, `Expected 1.025, got ${costLong}`);

  // Tiered pricing uses highest tier rate & rejects non-finite tier rates
  const tieredModel: Model<Api> = {
    ...baseOpus,
    cost: {
      input: 1,
      output: 5,
      cacheRead: 0.1,
      cacheWrite: 1.25,
      tiers: [{ inputTokensAbove: 100_000, input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 }],
    },
  };
  const tieredCostShort = estimateConservativeTurnCostUsd({
    model: tieredModel,
    estimatedInputTokens: 100_000,
    maxOutputTokens: 1000,
    cacheRetention: "short",
  });
  assert.ok(Math.abs(tieredCostShort - 0.26) < 1e-9, `Expected 0.26 from highest tier, got ${tieredCostShort}`);
  assert.throws(
    () =>
      estimateConservativeTurnCostUsd({
        model: {
          ...baseOpus,
          cost: {
            ...baseOpus.cost,
            tiers: [{ inputTokensAbove: 100_000, input: Number.NaN, output: 10, cacheRead: 0, cacheWrite: 0 }],
          },
        },
        estimatedInputTokens: 1000,
        maxOutputTokens: 100,
      }),
    /InvalidModelCost/,
  );

  // 2) Concurrent short vs long cacheRetention cap enforcement (no overshoot on cache miss)
  const faux = fauxProvider({
    provider: "faux-cache",
    models: [
      {
        id: "opus-like",
        contextWindow: 200_000,
        maxTokens: 64_000,
        cost: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
      },
    ],
  });
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses(Array.from({ length: 30 }, (_, i) => fauxAssistantMessage(`r-${i}`, { stopReason: "stop" })));

  const bigPrompt = "x".repeat(400_000); // ~100,000 estimated input tokens
  const shortPort = createModelPort({
    models,
    defaultCacheRetention: "short",
    budget: { dailyLimitUsd: 3.0, perTaskLimitUsd: 3.0 },
  });
  const shortStarted: Array<ReturnType<typeof shortPort.streamTurn>> = [];
  for (let i = 0; i < 10; i++) {
    try {
      shortStarted.push(
        shortPort.streamTurn({
          provider: "faux-cache",
          modelId: "opus-like",
          staticSystemPrefix: "You are Silan.",
          userText: bigPrompt,
          maxTokens: 1000,
        }),
      );
    } catch (err) {
      if (!(err instanceof BudgetExceededError)) throw err;
    }
  }
  // 400KB / 3.2 = 125,000 est input tokens -> each short-retention turn reserves ~$0.8063 -> at most 3 start ($2.42 <= $3.00; 4th would overshoot $3.22)
  assert.equal(shortStarted.length, 3);
  await Promise.all(shortStarted.map((h) => h.result()));

  const longPort = createModelPort({
    models,
    budget: { dailyLimitUsd: 3.0, perTaskLimitUsd: 3.0 },
  });
  const longStarted: Array<ReturnType<typeof longPort.streamTurn>> = [];
  for (let i = 0; i < 10; i++) {
    try {
      longStarted.push(
        longPort.streamTurn({
          provider: "faux-cache",
          modelId: "opus-like",
          staticSystemPrefix: "You are Silan.",
          userText: bigPrompt,
          maxTokens: 1000,
          cacheRetention: "long",
        }),
      );
    } catch (err) {
      if (!(err instanceof BudgetExceededError)) throw err;
    }
  }
  // Each long-retention turn reserves ~$1.275 (2x 1h cache write) -> at most 2 start ($2.55 <= $3.00; 3rd would overshoot $3.83)
  assert.equal(longStarted.length, 2);
  await Promise.all(longStarted.map((h) => h.result()));

  // 3) Pre-flight taskId/spaceId/cacheRetention validation + whitespace normalization
  let dispatchedCalls = 0;
  const strictFaux = fauxProvider({
    provider: "faux-strict",
    models: [
      {
        id: "strict-model",
        contextWindow: 128_000,
        maxTokens: 1000,
        cost: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
      },
    ],
  });
  const strictModels = createModels();
  strictModels.setProvider(strictFaux.provider);
  strictFaux.setResponses(
    Array.from({ length: 10 }, () => () => {
      dispatchedCalls += 1;
      return fauxAssistantMessage("ok", { stopReason: "stop" });
    }),
  );

  const strictPort = createModelPort({
    models: strictModels,
    budget: { dailyLimitUsd: 1.0, perTaskLimitUsd: 0.06 },
  });

  for (const badTaskId of ["", "   ", "t".repeat(129), "bad\x00task"]) {
    assert.throws(
      () =>
        strictPort.streamTurn({
          provider: "faux-strict",
          modelId: "strict-model",
          staticSystemPrefix: "You are Silan.",
          userText: "hi",
          taskId: badTaskId,
          maxTokens: 1000,
        }),
      /InvalidTaskId/,
    );
  }
  for (const badSpaceId of ["", " ", "s".repeat(129), "bad\nspace"]) {
    assert.throws(
      () =>
        strictPort.streamTurn({
          provider: "faux-strict",
          modelId: "strict-model",
          staticSystemPrefix: "You are Silan.",
          userText: "hi",
          spaceId: badSpaceId,
          maxTokens: 1000,
        }),
      /InvalidSpaceId/,
    );
  }
  assert.equal(dispatchedCalls, 0, "Malformed IDs must never dispatch to provider");

  // Trailing whitespace on taskId MUST normalize to the exact same per-task bucket across reserve & recordSpend
  const t1 = strictPort.streamTurn({
    provider: "faux-strict",
    modelId: "strict-model",
    staticSystemPrefix: "You are Silan.",
    userText: "hi",
    taskId: "task_trim ",
    maxTokens: 1000,
  });
  const t2 = strictPort.streamTurn({
    provider: "faux-strict",
    modelId: "strict-model",
    staticSystemPrefix: "You are Silan.",
    userText: "hi",
    taskId: " task_trim",
    maxTokens: 1000,
  });
  // 2 concurrent ~$0.025 turns already reserve ~$0.05 against $0.06 perTaskLimit -> 3rd must fail closed!
  assert.throws(
    () =>
      strictPort.streamTurn({
        provider: "faux-strict",
        modelId: "strict-model",
        staticSystemPrefix: "You are Silan.",
        userText: "hi",
        taskId: "task_trim",
        maxTokens: 1000,
      }),
    (err: unknown) => err instanceof BudgetExceededError && err.scope === "task",
  );
  const [r1, r2] = await Promise.all([t1.result(), t2.result()]);
  assert.equal(r1.spendRecord.taskId, "task_trim");
  assert.equal(r2.spendRecord.taskId, "task_trim");

  // 4) Fail-closed reservation retention if spend persistence throws after a dispatched turn
  const brokenPersistPort = createModelPort({
    models: strictModels,
    budget: { dailyLimitUsd: 0.04, perTaskLimitUsd: 0.04 },
    spendStore: {
      getDailySpendUsd: () => 0,
      getTaskSpendUsd: () => 0,
      recordSpend: () => {
        throw new Error("SimulatedSpendStoreFailure");
      },
    },
  });
  await assert.rejects(
    () =>
      brokenPersistPort.completeTurn({
        provider: "faux-strict",
        modelId: "strict-model",
        staticSystemPrefix: "You are Silan.",
        userText: "hi",
        maxTokens: 1000,
      }),
    /SimulatedSpendStoreFailure/,
  );
  // Reservation (~$0.025) MUST stay held fail-closed -> next ~$0.025 turn exceeds $0.04 cap!
  assert.throws(
    () =>
      brokenPersistPort.streamTurn({
        provider: "faux-strict",
        modelId: "strict-model",
        staticSystemPrefix: "You are Silan.",
        userText: "hi",
        maxTokens: 1000,
      }),
    (err: unknown) => err instanceof BudgetExceededError && err.scope === "daily",
  );
});
