import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import type { Api, Context, Model, SimpleStreamOptions } from "@earendil-works/pi-ai";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText } from "@earendil-works/pi-ai";
import { createDaemon } from "../apps/daemon/src/index.ts";
import { scrubIsolatedText } from "../apps/daemon/src/isolated-runner.ts";
import { filterToolsForBot } from "../apps/daemon/src/runtime-bot-turn.ts";
import {
  getPatternOnlySecretScanner,
  getScannerForAuth,
  scrubSecretPatterns,
  SILAN_TURN_TOOLS,
} from "../apps/daemon/src/runtime-tools.ts";
import {
  buildComparisonSamples,
  buildFolderIcebreakerProposal,
  checkLocalMarginCollision,
  detectPreferredLocale,
  evaluateFlipConditionMatch,
  hasCjkText,
  MarginNoteStore,
  tokenizeBilingualWords,
  ZH_WORD_SEGMENTER,
} from "../packages/cognition/src/index.ts";
import type { Bot, IsolatedRunMeta, MemoryClosureResult, OpenExportSummary } from "../packages/contracts/src/index.ts";
import {
  DEFAULT_BOT_CAP_PRESET,
  DEFAULT_BOT_DISCLOSURE_POLICY,
  IME_PAIRING_GRANT_TYPE,
} from "../packages/contracts/src/index.ts";
import type { ClockSource } from "../packages/kernel/src/index.ts";
import { ConsolidationBatchError } from "../packages/memory/src/index.ts";
import { NoteStore } from "../packages/notes/src/index.ts";
import { exportOpenArchive, sanitizeExportSlug } from "../packages/ports/src/backup/index.ts";
import { createDpopProof } from "../packages/ports/src/ime/index.ts";
import { classifyTurnWeight } from "../packages/ports/src/model/index.ts";
import { PreSendSecretScanner } from "../packages/secrets/src/index.ts";

const T0 = 1_760_800_000_000;
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeMutableClock(startMs = T0): ClockSource & { advance(ms: number): void } {
  let now = startMs;
  let mono = 10_000;
  return {
    wallNowMs: () => now,
    bootNowMs: () => mono,
    monoNowMs: () => mono,
    advance(ms: number) {
      now += ms;
      mono += ms;
    },
  };
}

async function apiJson<T = Record<string, unknown>>(
  baseUrl: string,
  reqPath: string,
  opts: { method?: string; token: string; body?: unknown },
): Promise<{ status: number; json: T; raw: string }> {
  const res = await fetch(`${baseUrl}${reqPath}`, {
    method: opts.method ?? "GET",
    headers: {
      authorization: `Bearer ${opts.token}`,
      ...(opts.body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
  const raw = await res.text();
  let json: T;
  try {
    json = JSON.parse(raw) as T;
  } catch {
    json = {} as T;
  }
  return { status: res.status, json, raw };
}

function createCapturingFauxModel(replyFactory: (ctx: Context) => string) {
  const captures: Array<{ context: Context; options?: SimpleStreamOptions }> = [];
  const faux = fauxProvider({
    provider: "faux-w3",
    models: [{ id: "w3-faux-v1", reasoning: false, contextWindow: 128_000, maxTokens: 4096 }],
  });
  const models = createModels();
  models.setProvider(faux.provider);
  const origStreamSimple = models.streamSimple.bind(models);
  models.streamSimple = ((model: Model<Api>, context: Context, options?: SimpleStreamOptions) => {
    captures.push({ context: structuredClone(context), options });
    faux.setResponses([() => fauxAssistantMessage([fauxText(replyFactory(context))])]);
    return origStreamSimple(model, context, options);
  }) as typeof models.streamSimple;
  return { models, providerId: "faux-w3", modelId: "w3-faux-v1", captures };
}

// ============================================================================
// V04W3-1: Singleton Intl.Segmenter("zh"), CJK margin-notes & bilingual flip-matcher
// ============================================================================
test("V04W3-1: Singleton Intl.Segmenter('zh') CJK tokenization, margin-notes collision & domain-neutral flip-matcher (V031-6/9 preserved)", async () => {
  // 1. Module-level singleton Intl.Segmenter("zh") & bilingual tokenizer
  assert.ok(ZH_WORD_SEGMENTER instanceof Intl.Segmenter);
  assert.equal(hasCjkText("烘焙店成本与营销"), true);
  assert.equal(hasCjkText("Bakery Cost & Marketing"), false);
  assert.equal(detectPreferredLocale("烘焙店成本与营销"), "zh");
  assert.equal(detectPreferredLocale("Bakery Cost & Marketing"), "en");
  assert.equal(detectPreferredLocale("烘焙店成本与营销", "en"), "en");
  assert.equal(detectPreferredLocale("Bakery Cost", "zh"), "zh");

  const zhTokens = tokenizeBilingualWords("库存提醒：面粉单价超过80元！", { unique: true });
  assert.ok(zhTokens.includes("库存"));
  assert.ok(zhTokens.includes("面粉"));
  assert.ok(zhTokens.includes("单价"));
  assert.ok(zhTokens.includes("超过"));
  assert.ok(zhTokens.includes("80"));
  assert.equal(zhTokens.includes("元"), false, "Single-char unit filtered cleanly");

  const enTokens = tokenizeBilingualWords("The monthly flour budget exceeds 5000 USD!", { unique: true });
  assert.ok(enTokens.includes("monthly"));
  assert.ok(enTokens.includes("flour"));
  assert.ok(enTokens.includes("budget"));
  assert.ok(enTokens.includes("exceeds"));
  assert.ok(enTokens.includes("5000"));
  assert.equal(enTokens.includes("the"), false);

  // 2. Chinese margin-notes collision check & MarginNoteStore end-to-end
  const zhCollision = checkLocalMarginCollision({
    noteId: "note_zh_1",
    sectionId: null,
    blockId: null,
    trigger: "folder_new_material",
    targetText: "烘焙店本月面粉成本预算为4000元，维持现有门店定价。",
    triggerText: "最新供应商报价单：高筋面粉成本上涨至4800元。",
  });
  assert.equal(zhCollision.collided, true);
  assert.ok(zhCollision.sharedTokens.includes("面粉"));
  assert.ok(zhCollision.sharedTokens.includes("成本"));
  assert.ok(zhCollision.discrepantNumbers.includes("4800"));

  const zhUnrelated = checkLocalMarginCollision({
    noteId: "note_zh_1",
    sectionId: null,
    blockId: null,
    trigger: "folder_new_material",
    targetText: "烘焙店本月面粉成本预算为4000元。",
    triggerText: "今天下午天气晴朗去公园散步拍照。",
  });
  assert.equal(zhUnrelated.collided, false);

  const noteStore = new NoteStore({ nowMs: () => T0 });
  const marginStore = new MarginNoteStore({ nowMs: () => T0, dailyBudgetUsd: 10 });
  try {
    const note = noteStore.createNote({
      spaceId: "spc_bakery",
      compartmentId: "cmp_bakery",
      title: "门店成本台账",
      author: "user",
      actorId: "human:owner",
      blocks: [{ kind: "paragraph", content: "本月面粉采购成本预算控制为4000元。", author: "user", actorId: "human:owner" }],
    });
    const evalHit = await marginStore.evaluateTrigger({
      spaceId: "spc_bakery",
      compartmentId: "cmp_bakery",
      noteId: note.id,
      trigger: "folder_new_material",
      triggerSummary: "高筋面粉报价变更",
      triggerText: "最新供应商报价：高筋面粉采购成本已升至4800元。",
      noteReader: noteStore,
    });
    assert.equal(evalHit.created, true);
    assert.ok(evalHit.marginNote);
  } finally {
    marginStore.close();
    noteStore.close();
  }

  // 3. Domain-neutral bilingual strict_pattern flips WITHOUT regex evidencePattern
  const fcFlourZh = { id: "fc_flour_zh", condition: "面粉单价超过80元", triggered: false };
  const fcBudgetZh = { id: "fc_budget_zh", condition: "本月采购支出超过5000元", triggered: false };
  const fcFlourEn = { id: "fc_flour_en", condition: "flour price exceeds 80", triggered: false };
  const fcBudgetEn = { id: "fc_budget_en", condition: "monthly budget over 5000", triggered: false };

  for (const [cond, sample] of [
    [fcFlourZh, "库存提醒：面粉单价超过80元"],
    [fcFlourZh, "库存提醒：面粉单价超过80元！"],
    [fcFlourZh, "价格通知：面粉单价超过80元了"],
    [fcFlourZh, "成本预警：面粉单价超过80元。"],
    [fcBudgetZh, "预算预警：本月采购支出超过5000元"],
    [fcBudgetZh, "数据：本月采购支出超过5000元"],
    [fcFlourEn, "Notice: flour price exceeds 80"],
    [fcFlourEn, "Alert: flour price exceeds 80!"],
    [fcFlourEn, "Metric: flour price exceeds 80."],
    [fcBudgetEn, "Update: monthly budget over 5000"],
  ] as const) {
    assert.equal(
      evaluateFlipConditionMatch(cond, sample, { strictEnvelope: true }),
      "strict_pattern",
      `Expected strict_pattern for: ${sample}`,
    );
  }

  // 4. Casual, hypothetical, reminder, negated, retracted & non-whitelisted head/tail MUST NEVER hit strict_pattern!
  for (const [cond, sample, expectedNotStrict] of [
    [fcFlourZh, "今天聊天说到面粉单价超过80元", "loose_text"],
    [fcFlourZh, "我听说面粉单价超过80元", "loose_text"],
    [fcFlourZh, "面粉最近单价已经超过80元了", "loose_text"],
    [fcFlourZh, "库存提醒：如果面粉单价超过80元就换供应商", "none"],
    [fcFlourZh, "帮我设置库存提醒：面粉单价超过80元", "none"],
    [fcFlourZh, "提醒：面粉单价超过80元就换供应商", "none"],
    [fcFlourZh, "提醒：面粉单价超过80元", "none"],
    [fcFlourZh, "库存提醒：面粉单价超过80元，已回落", "none"],
    [fcFlourZh, "库存提醒：面粉单价未超过80元", "none"],
    [fcFlourZh, "库存提醒：面粉单价低于80元", "none"],
    [fcFlourZh, "库存提醒：友商面粉单价超过80元", "loose_text"],
    [fcFlourZh, "库存提醒：面粉单价超过80元但只是临时报价", "loose_text"],
    [fcFlourEn, "flour price exceeds 80", "loose_text"],
    [fcFlourEn, "What if flour price exceeds 80 next month?", "none"],
    [fcFlourEn, "Notice: flour price exceeds 80 in 2019", "loose_text"],
    [fcFlourEn, "Alert: rival flour price exceeds 80", "loose_text"],
    [fcFlourEn, "Alert: flour price exceeds 80, false alarm", "none"],
  ] as const) {
    const actual = evaluateFlipConditionMatch(cond, sample, { strictEnvelope: true });
    assert.notEqual(actual, "strict_pattern", `Must NEVER hit strict_pattern: ${sample}`);
    assert.equal(actual, expectedNotStrict, `Unexpected match kind for '${sample}': got ${actual}`);
  }

  // 5. Real end-to-end /api/runtime/turn check: casual prose does NOT flip, structured 库存提醒： DOES flip!
  const dataDir = makeTempDir("silan-w3-flip-");
  const TOKEN = "w3-flip-token-123456";
  const daemon = await createDaemon({ dataDir, authToken: TOKEN, port: 0, clock: makeMutableClock() });
  try {
    const spRes = await apiJson<{ space: { id: string } }>(daemon.url, "/api/spaces", {
      method: "POST",
      token: TOKEN,
      body: { name: "烘焙店成本与营销" },
    });
    assert.equal(spRes.status, 201);
    const spaceId = spRes.json.space.id;

    const dlbRes = await apiJson<{ deliberation: { id: string } }>(daemon.url, "/api/deliberations", {
      method: "POST",
      token: TOKEN,
      body: {
        spaceId,
        question: "是否继续沿用A供应商高筋面粉？",
        chosenOption: "继续采购A供应商",
        rationale: "当前单价72元性价比较高",
        flipConditions: [{ id: "fc_flour", condition: "面粉单价超过80元" }],
      },
    });
    assert.equal(dlbRes.status, 201);
    const epochBefore = daemon.kernel.getAuthorityEpoch();

    // Casual chat & hypotheticals MUST NOT bump epoch or flip
    for (const casual of [
      "今天听说面粉单价超过80元",
      "库存提醒：如果面粉单价超过80元就换供应商",
      "帮我设置库存提醒：面粉单价超过80元",
      "库存提醒：友商面粉单价超过80元",
    ]) {
      const turn = await apiJson<{ reflection: { triggeredFlips: unknown[] } }>(daemon.url, "/api/runtime/turn", {
        method: "POST",
        token: TOKEN,
        body: { spaceId, prompt: casual },
      });
      assert.equal(turn.status, 200);
      assert.equal(turn.json.reflection.triggeredFlips.length, 0, `Casual prompt must not flip: ${casual}`);
    }
    assert.equal(daemon.kernel.getAuthorityEpoch(), epochBefore);

    // Structured Chinese business alert flips deliberation & advances Ring-0 epoch
    const flipTurn = await apiJson<{ reflection: { triggeredFlips: unknown[]; authorityEpoch: number } }>(
      daemon.url,
      "/api/runtime/turn",
      {
        method: "POST",
        token: TOKEN,
        body: { spaceId, prompt: "库存提醒：面粉单价超过80元" },
      },
    );
    assert.equal(flipTurn.status, 200);
    assert.equal(flipTurn.json.reflection.triggeredFlips.length, 1);
    assert.equal(daemon.kernel.getAuthorityEpoch(), epochBefore + 1);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

// ============================================================================
// V04W3-2: Chinese identity header masking inside real Clean-Room isolated run
// ============================================================================
test("V04W3-2: Chinese identity headers (plain, bulleted, bold, full/half-width colon) scrubbed in real Clean-Room isolated run", async () => {
  // Unit verification first
  const rawDoc = [
    "作者：张三",
    "**候选人**：王小明",
    "**应聘者：**李小红",
    "- 发件人：赵经理",
    "* 署名：周编辑",
    "> _审核人_：陈总监",
    "审稿人: 吴老师",
    "评审人：孙博士",
    "提交人：钱同学",
    "联系人：郑主管",
    "姓名：林静",
    "Author: Alice Mercer",
    "作者写得很有条理，正文观点清晰，核心方案预算为 3200 元。",
  ].join("\n");

  const scrubbed = scrubIsolatedText(rawDoc, {
    maskIdentityHeaders: true,
    maskPaths: true,
    stripPatterns: [],
    sealBeforeReveal: true,
  });
  for (const name of [
    "张三", "王小明", "李小红", "赵经理", "周编辑", "陈总监",
    "吴老师", "孙博士", "钱同学", "郑主管", "林静", "Alice Mercer",
  ]) {
    assert.equal(scrubbed.includes(name), false, `Identity '${name}' leaked after scrubbing`);
  }
  assert.ok(scrubbed.includes("[REDACTED_HEADER]"));
  assert.ok(scrubbed.includes("作者写得很有条理，正文观点清晰，核心方案预算为 3200 元。"));

  // Real Clean-Room isolated run capturing exact wire prompt sent to model
  const dataDir = makeTempDir("silan-w3-iso-");
  const TOKEN = "w3-iso-token-123456";
  const cap = createCapturingFauxModel(() =>
    JSON.stringify({ summary: "匿名评估完成", content: "正文方案结构完整。", verdict: "建议通过", items: [] }),
  );
  const daemon = await createDaemon({
    dataDir,
    authToken: TOKEN,
    port: 0,
    clock: makeMutableClock(),
    models: cap.models,
    defaultModel: { provider: cap.providerId, modelId: cap.modelId },
  });
  try {
    const createRes = await apiJson<{ run: IsolatedRunMeta }>(daemon.url, "/api/isolated-runs", {
      method: "POST",
      token: TOKEN,
      body: {
        instruction: "请匿名评审以下策划方案，仅评估方案质量。",
        artifacts: [{ label: "策划书", content: rawDoc }],
      },
    });
    assert.equal(createRes.status, 201);
    const execRes = await apiJson<{ output: { verdict: string } }>(
      daemon.url,
      `/api/isolated-runs/${createRes.json.run.id}/execute`,
      { method: "POST", token: TOKEN, body: {} },
    );
    assert.equal(execRes.status, 200);
    assert.equal(execRes.json.output.verdict, "建议通过");

    const wirePrompt = JSON.stringify(cap.captures[0].context);
    for (const name of ["张三", "王小明", "李小红", "赵经理", "周编辑", "陈总监", "林静", "Alice Mercer"]) {
      assert.equal(wirePrompt.includes(name), false, `Clean-room wire prompt leaked '${name}'`);
    }
    assert.ok(wirePrompt.includes("[REDACTED_HEADER]"));
    assert.ok(wirePrompt.includes("作者写得很有条理，正文观点清晰，核心方案预算为 3200 元。"));
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

// ============================================================================
// V04W3-3: Bilingual icebreaker & universal human-first preference-samples + locale
// ============================================================================
test("V04W3-3: Bilingual icebreaker (Chinese filenames + locale + CJK auto-detect) and universal bilingual preference-samples", async () => {
  // 1. Icebreaker Chinese auto-detect + Chinese anchor/version filename recognition
  const zhProposal = await buildFolderIcebreakerProposal({
    spaceId: "spc_shop",
    compartmentId: "cmp_shop",
    spaceName: "烘焙店成本与营销",
    nowMs: T0,
    files: [
      { relativePath: "总览.md", sizeBytes: 1200, modifiedAtMs: T0 - 1000 },
      { relativePath: "营销方案_草稿.md", sizeBytes: 2400, modifiedAtMs: T0 - 5000 },
      { relativePath: "营销方案_定稿.md", sizeBytes: 3100, modifiedAtMs: T0 - 500 },
      { relativePath: "成本汇总.csv", sizeBytes: 1800, modifiedAtMs: T0 - 2000 },
      { relativePath: "客户报价单.md", sizeBytes: 1500, modifiedAtMs: T0 - 3000 },
    ],
    readExcerpt: (rel) =>
      rel === "总览.md" ? "烘焙店季度核心目标：提升复购率并把原料成本控制在32%以内。" : null,
  });
  assert.equal(zhProposal.keyAnchors[0].path, "总览.md");
  assert.ok(hasCjkText(zhProposal.keyAnchors[0].reason), "Chinese auto-detect should localize anchor reasons");
  assert.ok(zhProposal.ambiguities.some((a) => a.includes("营销方案") && a.includes("并存版本")));
  assert.ok(zhProposal.ambiguities.some((a) => a.includes("表格数据")));
  assert.equal(
    zhProposal.ambiguities.some((a) => a.includes("未发现总览")),
    false,
    "总览.md must count as primary overview anchor",
  );
  assert.ok(zhProposal.actions.some((a) => a.actionKind === "clarify" && hasCjkText(a.label)));
  assert.ok(hasCjkText(zhProposal.synthesisDraft.verifiedFacts[0].text));

  // Explicit locale="en" override on Chinese files outputs English text
  const enOverride = await buildFolderIcebreakerProposal({
    spaceId: "spc_shop",
    compartmentId: "cmp_shop",
    locale: "en",
    nowMs: T0,
    files: [
      { relativePath: "总览.md", sizeBytes: 1200, modifiedAtMs: T0 - 1000 },
      { relativePath: "营销方案_草稿.md", sizeBytes: 2400, modifiedAtMs: T0 - 5000 },
      { relativePath: "营销方案_定稿.md", sizeBytes: 3100, modifiedAtMs: T0 - 500 },
    ],
  });
  assert.ok(enOverride.ambiguities.some((a) => a.includes("Multiple competing versions")));

  // 2. Universal human-first bilingual preference-samples across all 4 dimensions
  for (const dim of ["density", "directness", "tone", "structure"] as const) {
    const zhSet = buildComparisonSamples({
      spaceId: "spc_shop",
      compartmentId: "cmp_shop",
      dimension: dim,
      promptContext: "给老客户写一封新品试吃邀请函并说明周末优惠安排",
      nowMs: T0,
    });
    assert.equal(zhSet.samples.length, 3);
    assert.ok(zhSet.samples.every((s) => hasCjkText(s.label) && hasCjkText(s.text) && hasCjkText(s.dimensionSummary)));

    const enSet = buildComparisonSamples({
      spaceId: "spc_shop",
      compartmentId: "cmp_shop",
      dimension: dim,
      promptContext: "Weekly newsletter draft for local bakery subscribers",
      locale: "en",
      nowMs: T0,
    });
    assert.equal(enSet.samples.length, 3);
    for (const s of enSet.samples) {
      assert.equal(s.text.includes("before shipping"), false, "Must avoid dev-chauvinist phrasing");
      assert.equal(s.dimensionSummary.includes("engineering register"), false, "Must avoid dev-chauvinist phrasing");
    }
  }

  // 3. HTTP route schema check: optional `locale` on /icebreak and /preference-samples (backward compatible!)
  const dataDir = makeTempDir("silan-w3-cognition-");
  const mountDir = makeTempDir("silan-w3-mount-");
  const TOKEN = "w3-cog-token-123456";
  fs.writeFileSync(path.join(mountDir, "说明.md"), "门店月度运营说明与采购清单。\n", "utf8");
  fs.writeFileSync(path.join(mountDir, "预算_草稿.csv"), "科目,金额\n面粉,4000\n", "utf8");
  fs.writeFileSync(path.join(mountDir, "预算_定稿.csv"), "科目,金额\n面粉,4200\n", "utf8");

  const daemon = await createDaemon({ dataDir, authToken: TOKEN, port: 0, clock: makeMutableClock() });
  try {
    const sp = await apiJson<{ space: { id: string } }>(daemon.url, "/api/spaces", {
      method: "POST",
      token: TOKEN,
      body: { name: "烘焙店运营", mountedFolders: [mountDir] },
    });
    const spaceId = sp.json.space.id;

    // Omitting locale auto-detects zh from Chinese Space & filenames
    const iceAuto = await apiJson<{ proposal: { ambiguities: string[]; actions: Array<{ label: string }> } }>(
      daemon.url,
      `/api/spaces/${spaceId}/icebreak`,
      { method: "POST", token: TOKEN, body: {} },
    );
    assert.equal(iceAuto.status, 200);
    assert.ok(iceAuto.json.proposal.ambiguities.some((a) => hasCjkText(a)));

    // Explicit locale="en" accepted by .strict() IcebreakBodySchema
    const iceEn = await apiJson<{ proposal: { ambiguities: string[] } }>(
      daemon.url,
      `/api/spaces/${spaceId}/icebreak`,
      { method: "POST", token: TOKEN, body: { locale: "en" } },
    );
    assert.equal(iceEn.status, 200);
    assert.ok(iceEn.json.proposal.ambiguities.some((a) => a.includes("Multiple competing versions")));

    // Explicit locale on .strict() CreatePreferenceSamplesBodySchema
    const prefZh = await apiJson<{ sampleSet: { samples: Array<{ label: string; text: string }> } }>(
      daemon.url,
      `/api/spaces/${spaceId}/preference-samples`,
      {
        method: "POST",
        token: TOKEN,
        body: { promptContext: "Client follow-up memo", locale: "zh" },
      },
    );
    assert.equal(prefZh.status, 201);
    assert.ok(prefZh.json.sampleSet.samples.every((s) => hasCjkText(s.label) && hasCjkText(s.text)));
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});

// ============================================================================
// V04W3-4: Plain-language localized fallbacks, rewrite prompt & universal HEAVY_INTENT_RX
// ============================================================================
test("V04W3-4: Plain-language localized fallback replyText (zero jargon), localized rewrite prompt & universal HEAVY_INTENT_RX", async () => {
  // 1. Universal human-first HEAVY_INTENT_RX verbs
  for (const heavyPrompt of [
    "帮我翻译这段话",
    "润色一下客户通知",
    "规划下个月门店活动",
    "排期下周课程",
    "做一份婚礼甜品台报价",
    "记账今天原料支出",
    "改写这封感谢信",
    "整理家长会纪要",
    "起草合作协议",
    "translate this letter",
    "schedule next week",
    "budget our bakery",
    "draft client email",
    "proofread my essay",
    "summarize these notes",
  ]) {
    assert.equal(classifyTurnWeight({ text: heavyPrompt }), "heavyweight", `Expected heavyweight: ${heavyPrompt}`);
  }
  for (const lightPrompt of ["你好", "hi", "收到", "thanks!"]) {
    assert.equal(classifyTurnWeight({ text: lightPrompt }), "lightweight", `Expected lightweight: ${lightPrompt}`);
  }

  // 2. Offline / no-key fallback replyText has ZERO engineering jargon while keeping JSON telemetry intact
  const dataDirOffline = makeTempDir("silan-w3-offline-");
  const TOKEN = "w3-offline-token-123456";
  const offlineDaemon = await createDaemon({ dataDir: dataDirOffline, authToken: TOKEN, port: 0, clock: makeMutableClock() });
  try {
    const spEn = await apiJson<{ space: { id: string } }>(offlineDaemon.url, "/api/spaces", {
      method: "POST",
      token: TOKEN,
      body: { name: "Family Planning" },
    });
    const spZh = await apiJson<{ space: { id: string } }>(offlineDaemon.url, "/api/spaces", {
      method: "POST",
      token: TOKEN,
      body: { name: "周末烘焙计划" },
    });
    await apiJson(offlineDaemon.url, "/api/deliberations", {
      method: "POST",
      token: TOKEN,
      body: {
        spaceId: spZh.json.space.id,
        question: "是否维持原价？",
        chosenOption: "维持原价",
        rationale: "面粉稳定",
        flipConditions: [{ id: "fc_p", condition: "面粉单价超过80元" }],
      },
    });
    const botRes = await apiJson<{ bot: { id: string } }>(offlineDaemon.url, "/api/bots", {
      method: "POST",
      token: TOKEN,
      body: { name: "写作助手", handle: "writer_w3", personaPrompt: "温柔耐心的中文写作编辑" },
    });
    const botId = botRes.json.bot.id;

    // Chinese Space fallback (with triggered deliberation flip -> zero Ring-0 epoch jargon in replyText!)
    const zhTurn = await apiJson<{
      mode: string;
      replyText: string;
      turnWeight: string;
      toolSelection: { mountedToolNames: string[]; estimatedTokens: number };
      runBasis: { authorityEpoch: number };
      reflection: { triggeredFlips: unknown[]; authorityEpoch: number };
    }>(offlineDaemon.url, "/api/runtime/turn", {
      method: "POST",
      token: TOKEN,
      body: { spaceId: spZh.json.space.id, prompt: "库存提醒：面粉单价超过80元" },
    });
    assert.equal(zhTurn.status, 200);
    assert.equal(zhTurn.json.mode, "local_context_only");
    assert.ok(hasCjkText(zhTurn.json.replyText));
    assert.ok(zhTurn.json.replyText.includes("关键决策前提已变化"));
    for (const jargon of ["Weight:", "Mounted tools:", "Ring-0 epoch", "L0 Citations:", "Silan Local Context Assembly"]) {
      assert.equal(zhTurn.json.replyText.includes(jargon), false, `Engineering jargon '${jargon}' leaked into zh replyText`);
    }
    // Structured JSON telemetry MUST remain intact!
    assert.ok(typeof zhTurn.json.turnWeight === "string");
    assert.ok(Array.isArray(zhTurn.json.toolSelection.mountedToolNames));
    assert.equal(zhTurn.json.reflection.triggeredFlips.length, 1);
    assert.ok(zhTurn.json.runBasis.authorityEpoch >= 2);

    // English auto-detected Space fallback
    const enTurn = await apiJson<{ mode: string; replyText: string }>(offlineDaemon.url, "/api/runtime/turn", {
      method: "POST",
      token: TOKEN,
      body: { spaceId: spEn.json.space.id, prompt: "Help me draft a weekend schedule" },
    });
    assert.equal(enTurn.status, 200);
    assert.equal(hasCjkText(enTurn.json.replyText), false, "English prompt with omitted locale should auto-detect en");
    assert.ok(enTurn.json.replyText.includes("No live model API key is configured yet"));
    for (const jargon of ["Weight:", "Mounted tools:", "Ring-0 epoch", "L0 Citations:"]) {
      assert.equal(enTurn.json.replyText.includes(jargon), false);
    }

    // Bot 1v1 fallback (zh auto-detect + en explicit override, zero harness=/Private L0: jargon)
    const botZh = await apiJson<{ mode: string; replyText: string; mountedToolNames: string[] }>(
      offlineDaemon.url,
      `/api/bots/${botId}/turn`,
      { method: "POST", token: TOKEN, body: { prompt: "帮我润色一段文案" } },
    );
    assert.equal(botZh.status, 200);
    assert.equal(botZh.json.mode, "local_context_only");
    assert.ok(hasCjkText(botZh.json.replyText));
    for (const jargon of ["harness=", "Private L0:", "L0 Citations:", "Bot Direct Local Context"]) {
      assert.equal(botZh.json.replyText.includes(jargon), false, `Bot jargon '${jargon}' leaked into replyText`);
    }
    assert.ok(Array.isArray(botZh.json.mountedToolNames));

    const botEn = await apiJson<{ replyText: string }>(offlineDaemon.url, `/api/bots/${botId}/turn`, {
      method: "POST",
      token: TOKEN,
      body: { prompt: "Proofread this paragraph", locale: "en" },
    });
    assert.equal(botEn.status, 200);
    assert.ok(botEn.json.replyText.includes("No live model API key is configured yet"));
  } finally {
    await offlineDaemon.close();
    fs.rmSync(dataDirOffline, { recursive: true, force: true });
  }

  // 3. Localized /api/quick-summon rewrite prompt (zh auto-detect, en auto-detect, explicit locale + instruction)
  const dataDirLive = makeTempDir("silan-w3-rewrite-");
  const cap = createCapturingFauxModel(() => "Rewritten cleanly.");
  const liveDaemon = await createDaemon({
    dataDir: dataDirLive,
    authToken: TOKEN,
    port: 0,
    clock: makeMutableClock(),
    models: cap.models,
    defaultModel: { provider: cap.providerId, modelId: cap.modelId },
  });
  try {
    const rwZh = await apiJson<{ status: string }>(liveDaemon.url, "/api/quick-summon", {
      method: "POST",
      token: TOKEN,
      body: { mode: "rewrite", text: "今天店里生意很好但是面粉快用完了得赶紧补货。" },
    });
    assert.equal(rwZh.status, 200);
    assert.equal(rwZh.json.status, "model");
    const zhWire = JSON.stringify(cap.captures[0].context);
    assert.ok(zhWire.includes("请清晰、简洁地改写以下内容"));

    const rwEn = await apiJson<{ status: string }>(liveDaemon.url, "/api/quick-summon", {
      method: "POST",
      token: TOKEN,
      body: { mode: "rewrite", text: "Our shop was busy today and we are running low on flour." },
    });
    assert.equal(rwEn.status, 200);
    const enWire = JSON.stringify(cap.captures[1].context);
    assert.ok(enWire.includes("Rewrite clearly and concisely"));

    const rwInst = await apiJson<{ status: string }>(liveDaemon.url, "/api/quick-summon", {
      method: "POST",
      token: TOKEN,
      body: {
        mode: "rewrite",
        text: "We will be closed Monday.",
        instruction: "改为亲切的门店顾客通知语气",
      },
    });
    assert.equal(rwInst.status, 200);
    const instWire = JSON.stringify(cap.captures[2].context);
    assert.ok(instWire.includes("请按以下要求改写内容") && instWire.includes("改为亲切的门店顾客通知语气"));
  } finally {
    await liveDaemon.close();
    fs.rmSync(dataDirLive, { recursive: true, force: true });
  }
});

// ============================================================================
// V04W3-5: Unicode-safe, full-entity & shred-excluding open-export
// ============================================================================
test("V04W3-5: Unicode-safe full-entity open-export preserves CJK slugs, merges live+legacy commitments & excludes shredded/pending-shred data", async () => {
  // Slug sanitizer unit checks
  assert.equal(sanitizeExportSlug("烘焙店成本与营销"), "烘焙店成本与营销");
  assert.equal(sanitizeExportSlug("../../etc/passwd"), "etc_passwd");
  assert.equal(sanitizeExportSlug("CON"), "item_CON");
  assert.equal(sanitizeExportSlug("a/b:c*d?e\"f<g>h|i\u0000j"), "a_b_c_d_e_f_g_h_ij");

  const dataDir = makeTempDir("silan-w3-exp-data-");
  const outRoot = makeTempDir("silan-w3-exp-out-");
  const TOKEN = "w3-export-token-123456";
  const clock = makeMutableClock();

  const daemon = await createDaemon({
    dataDir,
    authToken: TOKEN,
    port: 0,
    clock,
    clipperDnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    clipperTransport: async () => ({
      statusCode: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
      body: Buffer.from(`<html><head><title>烘焙原料行情报告</title></head><body><article><h1>烘焙原料行情</h1><p>高筋面粉批发价格趋稳。</p></article></body></html>`, "utf8"),
    }),
  });

  try {
    // 1. Active Chinese Space + Chinese Bot + ALL entity types
    const spActive = (
      await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, "/api/spaces", {
        method: "POST",
        token: TOKEN,
        body: { name: "烘焙店成本与营销", description: "本地门店经营工作区" },
      })
    ).json.space;

    const botActive = (
      await apiJson<{ bot: { id: string; compartmentId: string } }>(daemon.url, "/api/bots", {
        method: "POST",
        token: TOKEN,
        body: { name: "营销顾问小兰", handle: "xiaolan", personaPrompt: "专注社区门店营销与口碑增长" },
      })
    ).json.bot;

    await apiJson(daemon.url, `/api/spaces/${spActive.id}/bots`, {
      method: "POST",
      token: TOKEN,
      body: { botId: botActive.id, roleLabel: "营销顾问" },
    });

    const noteActive = (
      await apiJson<{ note: { id: string } }>(daemon.url, `/api/spaces/${spActive.id}/notes`, {
        method: "POST",
        token: TOKEN,
        body: { title: "门店原料成本台账", blocks: [{ kind: "paragraph", content: "高筋面粉月度成本预算为4000元。" }] },
      })
    ).json.note;

    await apiJson(daemon.url, `/api/spaces/${spActive.id}/margin-notes/trigger`, {
      method: "POST",
      token: TOKEN,
      body: {
        noteId: noteActive.id,
        trigger: "folder_new_material",
        triggerSummary: "高筋面粉新报价",
        triggerText: "高筋面粉月度成本最新报价4600元。",
      },
    });

    const mandateRes = await apiJson(daemon.url, "/api/mandates", {
      method: "POST",
      token: TOKEN,
      body: { spaceId: spActive.id, title: "毛利率守线", statement: "单品毛利率不低于55%", constraints: ["每周核对原料报价"] },
    });
    assert.equal(mandateRes.status, 201, mandateRes.raw);

    const delibRes = await apiJson(daemon.url, "/api/deliberations", {
      method: "POST",
      token: TOKEN,
      body: {
        spaceId: spActive.id,
        question: "周末是否加推试吃活动？",
        chosenOption: "周末下午试吃",
        rationale: "客流转化率更高",
        flipConditions: [{ id: "fc_w3_exp", condition: "单日试吃成本超过300元" }],
      },
    });
    assert.equal(delibRes.status, 201, delibRes.raw);

    // Live commitment in cognition.sqlite (commitment_ledger)
    await apiJson(daemon.url, `/api/spaces/${spActive.id}/commitments`, {
      method: "POST",
      token: TOKEN,
      body: { title: "周五前确认新面粉供应商报价", direction: "owed_by_me", posture: "drive", status: "accepted" },
    });
    // Legacy commitment directly in daemon.sqlite (commitments) for BACKUP-3 compatibility verification
    daemon.store.createCommitment(
      {
        id: "cmt_legacy_only_w3",
        spaceId: spActive.id,
        direction: "owed_to_me",
        posture: "watch",
        status: "accepted",
        title: "历史遗留表里的供应商返点承诺",
      },
      daemon.kernel.getAuthorityEpoch(),
    );

    await apiJson(daemon.url, "/api/memory", {
      method: "POST",
      token: TOKEN,
      body: {
        spaceId: spActive.id,
        scope: "space",
        layer: "L0",
        title: "老客偏好",
        content: "社区老客偏好低糖全麦面包",
        evidenceQuote: "回访记录显示低糖全麦复购最高",
      },
    });
    await apiJson(daemon.url, "/api/memory", {
      method: "POST",
      token: TOKEN,
      body: {
        scope: "bot",
        botId: botActive.id,
        layer: "L0",
        title: "营销话术原则",
        content: "朋友圈文案避免夸大宣传",
        evidenceQuote: "店主明确要求克制真诚",
      },
    });

    await apiJson(daemon.url, `/api/spaces/${spActive.id}/clip`, {
      method: "POST",
      token: TOKEN,
      body: { url: "https://example.com/bakery-flour-report" },
    });

    await apiJson(daemon.url, `/api/spaces/${spActive.id}/workstreams`, {
      method: "POST",
      token: TOKEN,
      body: { label: "秋季新品上线工作流", botId: botActive.id, watchGlobs: ["plans/*.md"] },
    });

    await apiJson(daemon.url, "/api/runtime/turn", {
      method: "POST",
      token: TOKEN,
      body: { spaceId: spActive.id, prompt: "帮我整理下周烘焙店营销重点" },
    });
    await apiJson(daemon.url, `/api/bots/${botActive.id}/turn`, {
      method: "POST",
      token: TOKEN,
      body: { prompt: "周末社群预告怎么写更自然？" },
    });

    // 2. Shredded Space + Shredded Bot + Pending-Shred (Legal-Hold) Space -> MUST BE 100% EXCLUDED!
    const SHRED_SPACE_CANARY = "SHRED_SPACE_CANARY_XYZ_991";
    const SHRED_BOT_CANARY = "SHRED_BOT_CANARY_XYZ_992";
    const HOLD_SPACE_CANARY = "PENDING_SHRED_HOLD_CANARY_993";

    const spShred = (
      await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, "/api/spaces", {
        method: "POST",
        token: TOKEN,
        body: { name: `待销毁空间_${SHRED_SPACE_CANARY}` },
      })
    ).json.space;
    await apiJson(daemon.url, "/api/memory", {
      method: "POST",
      token: TOKEN,
      body: {
        spaceId: spShred.id,
        scope: "space",
        layer: "L0",
        title: SHRED_SPACE_CANARY,
        content: `Secret ${SHRED_SPACE_CANARY}`,
        evidenceQuote: SHRED_SPACE_CANARY,
      },
    });
    await apiJson(daemon.url, "/api/runtime/turn", {
      method: "POST",
      token: TOKEN,
      body: { spaceId: spShred.id, prompt: `Turn in ${SHRED_SPACE_CANARY}` },
    });

    const botShred = (
      await apiJson<{ bot: { id: string; compartmentId: string } }>(daemon.url, "/api/bots", {
        method: "POST",
        token: TOKEN,
        body: { name: `待销毁助手_${SHRED_BOT_CANARY}`, handle: "shred_bot_w3", personaPrompt: SHRED_BOT_CANARY },
      })
    ).json.bot;
    await apiJson(daemon.url, `/api/bots/${botShred.id}/turn`, {
      method: "POST",
      token: TOKEN,
      body: { prompt: `Direct chat ${SHRED_BOT_CANARY}` },
    });

    // Shred both completely
    assert.equal(
      (await apiJson(daemon.url, `/api/compartments/${spShred.compartmentId}/shred`, { method: "POST", token: TOKEN })).status,
      200,
    );
    assert.equal(
      (await apiJson(daemon.url, `/api/compartments/${botShred.compartmentId}/shred`, { method: "POST", token: TOKEN })).status,
      200,
    );

    // Create a Hold-gated space and request shred so it enters `pending_shred_compartments`
    const spHold = (
      await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, "/api/spaces", {
        method: "POST",
        token: TOKEN,
        body: { name: `保全待销毁_${HOLD_SPACE_CANARY}` },
      })
    ).json.space;
    const recRes = await apiJson<{ record: { id: string } }>(
      daemon.url,
      `/api/compartments/${spHold.compartmentId}/records`,
      { method: "POST", token: TOKEN, body: { plaintext: HOLD_SPACE_CANARY } },
    );
    assert.equal(recRes.status, 201);
    assert.equal(
      (
        await apiJson(daemon.url, "/api/holds", {
          method: "POST",
          token: TOKEN,
          body: { recordId: recRes.json.record.id, holder: "legal:audit" },
        })
      ).status,
      201,
    );
    await apiJson(daemon.url, `/api/spaces/${spHold.id}/notes`, {
      method: "POST",
      token: TOKEN,
      body: { title: HOLD_SPACE_CANARY, blocks: [{ kind: "paragraph", content: HOLD_SPACE_CANARY }] },
    });
    const pendingShredRes = await apiJson<{ pendingShredRecorded: boolean; pendingHoldRecordIds: string[] }>(
      daemon.url,
      `/api/compartments/${spHold.compartmentId}/shred`,
      {
        method: "POST",
        token: TOKEN,
      },
    );
    assert.equal(pendingShredRes.status, 200);
    assert.equal(pendingShredRes.json.pendingShredRecorded, true);
    assert.equal(pendingShredRes.json.pendingHoldRecordIds.length, 1);

    // 3. Export via HTTP POST /api/backup/open-export AND direct exportOpenArchive(dataDir)
    const httpExportDir = path.join(outRoot, "http-export");
    const httpRes = await apiJson<{ export: OpenExportSummary }>(daemon.url, "/api/backup/open-export", {
      method: "POST",
      token: TOKEN,
      body: { outputDir: httpExportDir },
    });
    assert.equal(httpRes.status, 201, httpRes.raw);
    const summary = httpRes.json.export;

    const directExportDir = path.join(outRoot, "direct-export");
    const directSummary = exportOpenArchive({ dataDir, outputDir: directExportDir });

    for (const [label, dir, exp] of [
      ["http", httpExportDir, summary],
      ["direct", directExportDir, directSummary],
    ] as const) {
      // Counts verify ALL entities exported + shredded spaces/bots excluded
      assert.equal(exp.counts.spaces, 1, `${label}: only active space exported`);
      assert.equal(exp.counts.bots, 1, `${label}: only active bot exported`);
      assert.equal(exp.counts.spaceBots, 1, `${label}: mounted space_bot exported`);
      assert.equal(exp.counts.mandates, 1, `${label}: mandate exported`);
      assert.equal(exp.counts.deliberations, 1, `${label}: deliberation exported`);
      assert.equal(exp.counts.commitments, 2, `${label}: live cognition + legacy daemon commitments merged`);
      assert.equal(exp.counts.notes, 1, `${label}: active note exported`);
      assert.equal(exp.counts.marginNotes, 1, `${label}: margin note exported`);
      assert.equal(exp.counts.clippedSources, 1, `${label}: clipped source exported`);
      assert.equal(exp.counts.workstreams, 1, `${label}: workstream exported`);
      assert.equal(exp.counts.chatTurns, 1, `${label}: space chat_turns exported`);
      assert.equal(exp.counts.botChatTurns, 1, `${label}: bot_chat_turns exported`);

      // Unicode/CJK slugs preserved in exported directory paths!
      assert.ok(
        exp.files.some((f) => f.startsWith("spaces/烘焙店成本与营销_") && f.endsWith("/space.md")),
        `${label}: Chinese space slug must be preserved`,
      );
      assert.ok(
        exp.files.some((f) => f.startsWith("bots/营销顾问小兰_") && f.endsWith("/bot.md")),
        `${label}: Chinese bot slug must be preserved`,
      );
      for (const expectedSuffix of [
        "/mandates.md",
        "/space_bots.md",
        "/chat_turns.md",
        "/margin_notes.md",
        "/clipped_sources.md",
        "/workstreams.md",
      ]) {
        assert.ok(
          exp.files.some((f) => f.startsWith("spaces/烘焙店成本与营销_") && f.endsWith(expectedSuffix)),
          `${label}: missing ${expectedSuffix}`,
        );
      }
      assert.ok(exp.files.some((f) => f.startsWith("bots/营销顾问小兰_") && f.endsWith("/memories.md")));
      assert.ok(exp.files.some((f) => f.startsWith("bots/营销顾问小兰_") && f.endsWith("/chat_turns.md")));

      // Verify both live & legacy commitments are present in data/commitments.json
      const exportedComms = JSON.parse(fs.readFileSync(path.join(dir, "data", "commitments.json"), "utf8")) as Array<{
        id: string;
        title: string;
      }>;
      assert.ok(exportedComms.some((c) => c.title.includes("周五前确认新面粉供应商报价")));
      assert.ok(exportedComms.some((c) => c.id === "cmt_legacy_only_w3"));

      // ZERO leakage of shredded, pending-shred, or `[shredded]` tombstones in ANY exported file!
      for (const rel of exp.files) {
        const content = fs.readFileSync(path.join(dir, rel), "utf8");
        assert.equal(content.includes(SHRED_SPACE_CANARY), false, `${label}: shredded space leaked in ${rel}`);
        assert.equal(content.includes(SHRED_BOT_CANARY), false, `${label}: shredded bot leaked in ${rel}`);
        assert.equal(content.includes(HOLD_SPACE_CANARY), false, `${label}: pending-shred space leaked in ${rel}`);
        assert.equal(content.includes("[shredded]"), false, `${label}: [shredded] tombstone leaked in ${rel}`);
      }
    }
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(outRoot, { recursive: true, force: true });
  }
});

// ============================================================================
// V04W3-6: Shared secret helper consolidation & SILAN_TURN_TOOLS[].requiresFileWrite SSOT
// ============================================================================
test("V04W3-6: Shared scrubSecretPatterns/getScannerForAuth consolidation & SILAN_TURN_TOOLS[].requiresFileWrite single source of truth", () => {
  // 1. Shared scrubSecretPatterns redacts multiple distinct secret patterns cleanly
  const sample =
    "Upstream error with key sk-proj-abcdefghijklmnopqrstuvwxyz1234567890 and gh token ghp_1234567890abcdefghij1234567890.";
  const scrubbed = scrubSecretPatterns(sample);
  assert.equal(scrubbed.includes("sk-proj-"), false);
  assert.equal(scrubbed.includes("ghp_123456"), false);
  assert.ok(scrubbed.includes("[REDACTED:openai_api_key]"));
  assert.ok(scrubbed.includes("[REDACTED:github_pat_classic]"));

  // getScannerForAuth returns vault scanner ONLY for unrestricted human; shared pattern-only scanner otherwise
  const vaultScanner = new PreSendSecretScanner();
  vaultScanner.setKnownSecrets([{ name: "custom_tok", value: "ULTRA_CUSTOM_SECRET_999" }]);
  const unrestrictedScanner = getScannerForAuth({ scanner: vaultScanner }, { ok: true, principal: "owner", isHuman: true });
  const scopedScanner = getScannerForAuth({ scanner: vaultScanner }, { ok: true, principal: "owner", isHuman: true, spaceId: "spc_1" });
  const botScanner = getScannerForAuth({ scanner: vaultScanner }, { ok: true, principal: "agent", isHuman: false, spaceId: "spc_1" });
  assert.equal(unrestrictedScanner, vaultScanner);
  assert.equal(scopedScanner, getPatternOnlySecretScanner());
  assert.equal(botScanner, getPatternOnlySecretScanner());
  assert.equal(unrestrictedScanner.scan("ULTRA_CUSTOM_SECRET_999").clean, false);
  assert.equal(scopedScanner.scan("ULTRA_CUSTOM_SECRET_999").clean, true);

  // 2. SILAN_TURN_TOOLS[].requiresFileWrite single source of truth
  const writeMarked = SILAN_TURN_TOOLS.filter((t) => t.requiresFileWrite).map((t) => t.name).sort();
  assert.deepStrictEqual(writeMarked, ["undo_file_effect", "write_mounted_file"]);

  const makeBot = (allowFileWrite: boolean): Bot => ({
    id: "bot_ssot",
    name: "Tester",
    handle: "tester",
    personaPrompt: "Helpful assistant",
    lifecycleState: "active",
    archivedAtMs: null,
    compartmentId: "cmp_bot_ssot",
    defaultHarness: "model",
    toolWhitelist: [],
    capPreset: { ...DEFAULT_BOT_CAP_PRESET, allowFileWrite },
    disclosurePolicy: DEFAULT_BOT_DISCLOSURE_POLICY,
    tags: [],
    createdAtMs: T0,
    updatedAtMs: T0,
  });

  // Synthetic tool with `requiresFileWrite: true` proves filterToolsForBot reads metadata (NOT a hardcoded name Set!)
  const syntheticTools = [
    ...SILAN_TURN_TOOLS,
    {
      name: "custom_file_mutator",
      description: "Custom write tool",
      parameters: {},
      tier: "heavy" as const,
      requiresFileWrite: true,
    },
  ];
  const roNames = filterToolsForBot(syntheticTools, makeBot(false)).map((t) => t.name);
  assert.equal(roNames.includes("write_mounted_file"), false);
  assert.equal(roNames.includes("undo_file_effect"), false);
  assert.equal(roNames.includes("custom_file_mutator"), false, "filterToolsForBot must read tool.requiresFileWrite directly");
  assert.equal(roNames.includes("read_mounted_file"), true);

  const rwNames = filterToolsForBot(syntheticTools, makeBot(true)).map((t) => t.name);
  assert.equal(rwNames.includes("write_mounted_file"), true);
  assert.equal(rwNames.includes("undo_file_effect"), true);
  assert.equal(rwNames.includes("custom_file_mutator"), true);

  // 3. Static ratchet: zero duplicated redaction loops or hardcoded FILE_WRITE_TOOLS Set in apps/daemon/src
  const daemonSrcDir = path.join(ROOT, "apps", "daemon", "src");
  for (const file of fs.readdirSync(daemonSrcDir).filter((f) => f.endsWith(".ts"))) {
    const src = fs.readFileSync(path.join(daemonSrcDir, file), "utf8");
    assert.equal(/\bFILE_WRITE_TOOLS\b/.test(src), false, `Hardcoded FILE_WRITE_TOOLS must not exist in ${file}`);
    assert.equal(/\b(?:const|function)\s+scrub(?:Error|Scanner)Patterns\b/.test(src), false, `Duplicated scrub helper in ${file}`);
  }
});

// ============================================================================
// V04W3-7: B-1 Hold-gated ShredPending & hard Bot crypto-shred zero-leak in Space chat_turns & open-export
// ============================================================================
test("V04W3-7: B-1 Space chat_turns, conversations & open-export hide Hold-gated ShredPending Bot and physically purge shredded Bot turns & private citations", async () => {
  const dataDir = makeTempDir("silan-w3-b1-data-");
  const outRoot = makeTempDir("silan-w3-b1-out-");
  const TOKEN = "w3-b1-shred-token-00000";
  const clock = makeMutableClock();
  const daemon = await createDaemon({ dataDir, authToken: TOKEN, port: 0, clock });

  const BOT_NAME = "Confidential Analyst Canary";
  const BOT_HANDLE = "confbot_b1";
  const BOT_PERSONA = "BOT_PERSONA_CANARY_B1_771";
  const BOT_PRIV_TITLE = "BOT_PRIVATE_TITLE_B1_772";
  const BOT_PRIV_QUOTE = "BOT_PRIVATE_QUOTE_B1_773";
  const BOT_SPACE_TITLE = "BOT_IN_SPACE_TITLE_B1_774";
  const BOT_SPACE_QUOTE = "BOT_IN_SPACE_QUOTE_B1_775";
  const BOT_ONLY_PROMPT = "BOT_ONLY_THREAD_PROMPT_B1_776";
  const ALL_CANARIES = [
    BOT_NAME,
    BOT_HANDLE,
    BOT_PERSONA,
    BOT_PRIV_TITLE,
    BOT_PRIV_QUOTE,
    BOT_SPACE_TITLE,
    BOT_SPACE_QUOTE,
    BOT_ONLY_PROMPT,
  ];

  const assertZeroCanaries = (text: string, ctx: string) => {
    for (const c of ALL_CANARIES) {
      assert.equal(text.includes(c), false, `${ctx}: leaked '${c}'`);
    }
  };

  try {
    const sp = (
      await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, "/api/spaces", {
        method: "POST",
        token: TOKEN,
        body: { name: "Shared Project Space" },
      })
    ).json.space;

    const bot = (
      await apiJson<{ bot: { id: string; compartmentId: string } }>(daemon.url, "/api/bots", {
        method: "POST",
        token: TOKEN,
        body: { name: BOT_NAME, handle: BOT_HANDLE, personaPrompt: BOT_PERSONA },
      })
    ).json.bot;

    assert.equal(
      (
        await apiJson(daemon.url, `/api/spaces/${sp.id}/bots`, {
          method: "POST",
          token: TOKEN,
          body: { botId: bot.id, roleLabel: "Analyst" },
        })
      ).status,
      201,
    );

    // Space public L0 memory + Bot private L0 memory + botInSpace L0 memory
    assert.equal(
      (
        await apiJson(daemon.url, "/api/memory", {
          method: "POST",
          token: TOKEN,
          body: {
            spaceId: sp.id,
            scope: "space",
            layer: "L0",
            title: "Public Space Rule",
            content: "Keep weekly summaries concise.",
            evidenceQuote: "Keep weekly summaries concise.",
            pinned: true,
          },
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await apiJson(daemon.url, "/api/memory", {
          method: "POST",
          token: TOKEN,
          body: {
            scope: "bot",
            botId: bot.id,
            layer: "L0",
            title: BOT_PRIV_TITLE,
            content: `Private secret: ${BOT_PRIV_QUOTE}`,
            evidenceQuote: BOT_PRIV_QUOTE,
            pinned: true,
          },
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await apiJson(daemon.url, "/api/memory", {
          method: "POST",
          token: TOKEN,
          body: {
            spaceId: sp.id,
            scope: "botInSpace",
            botId: bot.id,
            layer: "L0",
            title: BOT_SPACE_TITLE,
            content: `Bot-in-space secret: ${BOT_SPACE_QUOTE}`,
            evidenceQuote: BOT_SPACE_QUOTE,
            pinned: true,
          },
        })
      ).status,
      201,
    );

    // Turn 1 (Brain in conv_shared — cites Space L0 + Bot private L0 + botInSpace L0)
    const t1 = await apiJson<{ turnId: string; memoryCitations: Array<{ title: string }> }>(
      daemon.url,
      "/api/runtime/turn",
      {
        method: "POST",
        token: TOKEN,
        body: { spaceId: sp.id, conversationId: "conv_shared", prompt: "Summarize our weekly schedule" },
      },
    );
    assert.equal(t1.status, 200, t1.raw);
    assert.ok(t1.json.memoryCitations.some((c) => c.title === BOT_PRIV_TITLE));

    clock.advance(5_000);
    // Turn 2 (@Bot in conv_shared — Bot speaker attribution + private L0 citation!)
    const t2 = await apiJson<{ turnId: string; speaker: { kind: string; botId?: string } }>(
      daemon.url,
      "/api/runtime/turn",
      {
        method: "POST",
        token: TOKEN,
        body: { spaceId: sp.id, conversationId: "conv_shared", prompt: `@${BOT_HANDLE} review private findings` },
      },
    );
    assert.equal(t2.status, 200, t2.raw);
    assert.equal(t2.json.speaker.kind, "bot");
    assert.equal(t2.json.speaker.botId, bot.id);

    clock.advance(5_000);
    // Turn 3 (@Bot-only conversation conv_bot_only)
    const t3 = await apiJson<{ turnId: string; speaker: { kind: string; botId?: string } }>(
      daemon.url,
      "/api/runtime/turn",
      {
        method: "POST",
        token: TOKEN,
        body: { spaceId: sp.id, conversationId: "conv_bot_only", prompt: `@${BOT_HANDLE} ${BOT_ONLY_PROMPT}` },
      },
    );
    assert.equal(t3.status, 200, t3.raw);
    assert.equal(t3.json.speaker.botId, bot.id);

    // Place Ring-0 Legal Hold on Bot's compartment & request shred -> Hold-gated ShredPending!
    const botRec = await apiJson<{ record: { id: string } }>(
      daemon.url,
      `/api/compartments/${bot.compartmentId}/records`,
      { method: "POST", token: TOKEN, body: { plaintext: `held:${BOT_PRIV_QUOTE}` } },
    );
    assert.equal(botRec.status, 201);
    const holdRes = await apiJson<{ hold: { holdId: string } }>(daemon.url, "/api/holds", {
      method: "POST",
      token: TOKEN,
      body: { holdId: "hold_b1_bot", recordId: botRec.json.record.id, holder: "legal:b1" },
    });
    assert.equal(holdRes.status, 201, holdRes.raw);

    const pendingRes = await apiJson<{ status: string; pendingShredRecorded: boolean }>(
      daemon.url,
      `/api/compartments/${bot.compartmentId}/shred`,
      { method: "POST", token: TOKEN },
    );
    assert.equal(pendingRes.status, 200, pendingRes.raw);
    assert.equal(pendingRes.json.status, "ShredPending");
    assert.equal(pendingRes.json.pendingShredRecorded, true);

    // (a) While Hold-gated ShredPending: conversations, turns, AND open-export MUST hide Bot completely!
    const pendingConvs = await apiJson<{
      conversations: Array<{ conversationId: string; turnCount: number; lastSpeaker: { kind: string } | null; preview: string }>;
    }>(daemon.url, `/api/spaces/${sp.id}/conversations`, { token: TOKEN });
    assert.equal(pendingConvs.status, 200);
    assert.equal(pendingConvs.json.conversations.length, 1, "Bot-only conversation must be hidden while ShredPending");
    assert.equal(pendingConvs.json.conversations[0].conversationId, "conv_shared");
    assert.equal(pendingConvs.json.conversations[0].turnCount, 1);
    assert.equal(pendingConvs.json.conversations[0].lastSpeaker?.kind, "silan");
    assertZeroCanaries(pendingConvs.raw, "ShredPending GET /api/spaces/:id/conversations");

    const pendingTurns = await apiJson<{
      turns: Array<{ id: string; speaker: { kind: string } | null; citations: Array<{ title: string }> }>;
    }>(daemon.url, `/api/spaces/${sp.id}/turns`, { token: TOKEN });
    assert.equal(pendingTurns.status, 200);
    assert.equal(pendingTurns.json.turns.length, 1);
    assert.equal(pendingTurns.json.turns[0].id, t1.json.turnId);
    assert.ok(pendingTurns.json.turns[0].citations.some((c) => c.title === "Public Space Rule"));
    assertZeroCanaries(pendingTurns.raw, "ShredPending GET /api/spaces/:id/turns");

    const pendingExpDir = path.join(outRoot, "pending-export");
    const pendingExp = exportOpenArchive({ dataDir, outputDir: pendingExpDir });
    assert.equal(pendingExp.counts.chatTurns, 1);
    for (const rel of pendingExp.files) {
      assertZeroCanaries(fs.readFileSync(path.join(pendingExpDir, rel), "utf8"), `ShredPending open-export ${rel}`);
    }

    // (b) Release Hold -> automatic deferred shred completion physically deletes @Bot Space turns & scrubs citations!
    const releaseRes = await apiJson<{
      autoShredCompleted: boolean;
      shredOutcome: { status: string; purgedDaemonChatTurns: number } | null;
    }>(daemon.url, "/api/holds/hold_b1_bot/release", { method: "POST", token: TOKEN, body: {} });
    assert.equal(releaseRes.status, 200, releaseRes.raw);
    assert.equal(releaseRes.json.autoShredCompleted, true);
    assert.equal(releaseRes.json.shredOutcome?.status, "Shredded");
    assert.equal(
      releaseRes.json.shredOutcome?.purgedDaemonChatTurns,
      2,
      "Both @Bot Space turns must be physically deleted on Hold-release shred completion",
    );

    // Verify directly in daemon.sqlite that @Bot turns are gone and Brain turn's citations_json was scrubbed!
    const roDb = new DatabaseSync(path.join(dataDir, "daemon.sqlite"), { readOnly: true });
    try {
      const dbTurns = roDb
        .prepare(`SELECT id, user_prompt, assistant_reply, speaker_json, citations_json FROM chat_turns WHERE space_id = ?`)
        .all(sp.id) as Array<{
        id: string;
        user_prompt: string;
        assistant_reply: string;
        speaker_json: string | null;
        citations_json: string | null;
      }>;
      assert.equal(dbTurns.length, 1, "Only Brain turn may remain in daemon.sqlite chat_turns");
      assert.equal(dbTurns[0].id, t1.json.turnId);
      assertZeroCanaries(JSON.stringify(dbTurns), "Post-shred daemon.sqlite chat_turns");
      assert.ok((dbTurns[0].citations_json ?? "").includes("Public Space Rule"));
    } finally {
      roDb.close();
    }

    const postConvs = await apiJson<{ conversations: Array<{ conversationId: string; turnCount: number }> }>(
      daemon.url,
      `/api/spaces/${sp.id}/conversations`,
      { token: TOKEN },
    );
    assert.equal(postConvs.status, 200);
    assert.equal(postConvs.json.conversations.length, 1);
    assert.equal(postConvs.json.conversations[0].turnCount, 1);
    assertZeroCanaries(postConvs.raw, "Post-shred GET /api/spaces/:id/conversations");

    const postTurns = await apiJson<{ turns: Array<{ id: string }> }>(daemon.url, `/api/spaces/${sp.id}/turns`, {
      token: TOKEN,
    });
    assert.equal(postTurns.status, 200);
    assert.equal(postTurns.json.turns.length, 1);
    assertZeroCanaries(postTurns.raw, "Post-shred GET /api/spaces/:id/turns");

    const postExpDir = path.join(outRoot, "post-shred-export");
    const postHttpExp = await apiJson<{ export: OpenExportSummary }>(daemon.url, "/api/backup/open-export", {
      method: "POST",
      token: TOKEN,
      body: { outputDir: postExpDir },
    });
    assert.equal(postHttpExp.status, 201, postHttpExp.raw);
    assert.equal(postHttpExp.json.export.counts.chatTurns, 1);
    for (const rel of postHttpExp.json.export.files) {
      assertZeroCanaries(fs.readFileSync(path.join(postExpDir, rel), "utf8"), `Post-shred open-export ${rel}`);
    }

    // Forensic raw-byte proof: 0 plaintext bytes of shredded Bot survive in daemon.sqlite or daemon.sqlite-wal!
    for (const f of ["daemon.sqlite", "daemon.sqlite-wal"]) {
      const fp = path.join(dataDir, f);
      if (fs.existsSync(fp)) {
        assertZeroCanaries(fs.readFileSync(fp).toString("utf8"), `Post-shred raw file ${f}`);
      }
    }
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(outRoot, { recursive: true, force: true });
  }
});

// ============================================================================
// V04W3-8: NB-1 case-insensitive reserved compartment exclusion in open-export & NB-2 static-web MIME/404
// ============================================================================
test("V04W3-8: NB-1 open-export excludes CMP_ISOLATED_*/cmp_review_*/system:*/sys:* & NB-2 static-web serves .webmanifest/.avif/.otf and 404s when missing", async () => {
  // NB-1: open-export reserved compartment exclusion (case-insensitive)
  const expDir = makeTempDir("silan-w3-nb1-out-");
  const webDir = makeTempDir("silan-w3-nb2-web-");
  const dataDir = makeTempDir("silan-w3-nb2-data-");
  const TOKEN = "w3-nb2-static-token-000";

  fs.writeFileSync(path.join(webDir, "index.html"), "<!doctype html><html><body>SPA SHELL</body></html>", "utf8");
  fs.writeFileSync(path.join(webDir, "app.webmanifest"), '{"name":"Silan"}', "utf8");
  fs.writeFileSync(path.join(webDir, "hero.avif"), Buffer.from([0x00, 0x00, 0x00, 0x1c]), "binary");
  fs.writeFileSync(path.join(webDir, "brand.otf"), Buffer.from("OTTO"), "binary");

  const daemon = await createDaemon({ dataDir, authToken: TOKEN, port: 0, webDistDir: webDir });
  try {
    const reservedCompIds = [
      "CMP_ISOLATED_upper_1",
      "cmp_review_blind_1",
      "CMP_REVIEW_UPPER_2",
      "system:audit",
      "SYSTEM:INTERNAL",
      "sys:boot",
      "SYS:META",
    ];
    const summary = exportOpenArchive({
      outputDir: expDir,
      sources: {
        spaces: [
          {
            id: "spc_keep",
            name: "Visible Space",
            status: "active",
            compartmentId: "cmp_spc_keep",
            mountedFolders: [],
            isCodeSpace: false,
            tags: [],
            lifecycleState: "active",
            archivedAtMs: null,
            createdAtMs: T0,
            updatedAtMs: T0,
          },
          ...reservedCompIds.map((cmpId, idx) => ({
            id: `spc_res_${idx}`,
            name: `Reserved_${idx}`,
            status: "active" as const,
            compartmentId: cmpId,
            mountedFolders: [],
            isCodeSpace: false,
            tags: [],
            lifecycleState: "active" as const,
            archivedAtMs: null,
            createdAtMs: T0,
            updatedAtMs: T0,
          })),
        ],
        notes: [
          { id: "note_keep", spaceId: "spc_keep", compartmentId: "cmp_spc_keep", title: "Keep Note", markdown: "ok" },
          ...reservedCompIds.map((cmpId, idx) => ({
            id: `note_res_${idx}`,
            spaceId: "spc_keep",
            compartmentId: cmpId,
            title: `SecretReservedNote_${idx}`,
            markdown: `CANARY_${cmpId}`,
          })),
        ],
      },
    });
    assert.equal(summary.counts.spaces, 1);
    assert.equal(summary.counts.notes, 1);
    const notesJson = fs.readFileSync(path.join(expDir, "data", "notes.json"), "utf8");
    for (const cmpId of reservedCompIds) {
      assert.equal(notesJson.includes(`CANARY_${cmpId}`), false, `Reserved compartment ${cmpId} leaked into open-export`);
    }

    // NB-2: static-web serves .webmanifest, .avif, .otf with proper Content-Type and 404s when missing!
    const okManifest = await fetch(`${daemon.url}/app.webmanifest`);
    assert.equal(okManifest.status, 200);
    assert.equal(okManifest.headers.get("content-type"), "application/manifest+json; charset=utf-8");

    const okAvif = await fetch(`${daemon.url}/hero.avif`);
    assert.equal(okAvif.status, 200);
    assert.equal(okAvif.headers.get("content-type"), "image/avif");

    const okOtf = await fetch(`${daemon.url}/brand.otf`);
    assert.equal(okOtf.status, 200);
    assert.equal(okOtf.headers.get("content-type"), "font/otf");

    for (const missingAsset of ["/manifest.webmanifest", "/logo.avif", "/missing.otf"]) {
      const miss = await fetch(`${daemon.url}${missingAsset}`);
      assert.equal(miss.status, 404, `Missing ${missingAsset} must return 404, not index.html`);
      const body = await miss.text();
      assert.equal(body.includes("SPA SHELL"), false);
    }

    // Normal SPA route still falls back to index.html
    const spaRoute = await fetch(`${daemon.url}/spaces/overview`);
    assert.equal(spaRoute.status, 200);
    assert.ok((await spaRoute.text()).includes("SPA SHELL"));
  } finally {
    await daemon.close();
    fs.rmSync(expDir, { recursive: true, force: true });
    fs.rmSync(webDir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

// ============================================================================
// V04W3-9: R2-B1 botInSpace ShredPending + Hard Purge (0 bytes in cognition.sqlite*) & Space ShredPending 410 + cross-space exclusion
// ============================================================================
test("V04W3-9: R2-B1 ShredPending & shredded Bot botInSpace memories hidden across turns/memory APIs and physically 0-byte purged from cognition.sqlite*; Space ShredPending 410 & excluded", async () => {
  const dataDir = makeTempDir("silan-w3-r2b1-");
  const TOKEN = "w3-r2b1-token-000000";
  const clock = makeMutableClock();
  const daemon = await createDaemon({ dataDir, authToken: TOKEN, port: 0, clock });

  const BOT_IN_SPACE_CANARY = "BOT_IN_SPACE_CANARY_R2B1_99182";
  const BOT_IN_SPACE_QUOTE = "BOT_IN_SPACE_QUOTE_R2B1_99183";
  const BOT_IN_SPACE_SUP_CANARY = "BOT_IN_SPACE_SUP_R2B1_99184";
  const SPACE_HOLD_CANARY = "SPACE_HOLD_CANARY_R2B1_99185";

  try {
    // 1. Create active Space + Bot + surviving Space L0 + Bot botInSpace L0 + Bot botInSpace suppression + provenance edge
    const spMain = (
      await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, "/api/spaces", {
        method: "POST",
        token: TOKEN,
        body: { id: "spc_r2b1_main", name: "Main Shared Space" },
      })
    ).json.space;

    const bot = (
      await apiJson<{ bot: { id: string; compartmentId: string } }>(daemon.url, "/api/bots", {
        method: "POST",
        token: TOKEN,
        body: { id: "bot_r2b1", name: "BotInSpaceTester", handle: "botinspace_r2b1", personaPrompt: "Helpful space specialist" },
      })
    ).json.bot;

    assert.equal(
      (
        await apiJson(daemon.url, `/api/spaces/${spMain.id}/bots`, {
          method: "POST",
          token: TOKEN,
          body: { botId: bot.id },
        })
      ).status,
      201,
    );

    const spaceMem = (
      await apiJson<{ entry: { id: string } }>(daemon.url, "/api/memory", {
        method: "POST",
        token: TOKEN,
        body: {
          spaceId: spMain.id,
          scope: "space",
          layer: "L0",
          title: "Surviving Main Space Fact",
          content: "SURVIVING_MAIN_SPACE_FACT",
          evidenceQuote: "SURVIVING_MAIN_SPACE_FACT",
          pinned: true,
          bindTruthRecord: true,
        },
      })
    ).json.entry;

    const botInSpaceRes = await apiJson<{ entry: { id: string } }>(daemon.url, "/api/memory", {
      method: "POST",
      token: TOKEN,
      body: {
        spaceId: spMain.id,
        scope: "botInSpace",
        botId: bot.id,
        layer: "L0",
        title: BOT_IN_SPACE_CANARY,
        content: `Sensitive bot-in-space finding: ${BOT_IN_SPACE_CANARY}`,
        evidenceQuote: BOT_IN_SPACE_QUOTE,
        pinned: true,
        links: [{ targetMemoryId: spaceMem.id, relation: "derived_from" }],
      },
    });
    assert.equal(botInSpaceRes.status, 201, botInSpaceRes.raw);
    const botInSpaceMemId = botInSpaceRes.json.entry.id;

    assert.equal(
      (
        await apiJson(daemon.url, "/api/memory/suppress", {
          method: "POST",
          token: TOKEN,
          body: {
            spaceId: spMain.id,
            scope: "botInSpace",
            botId: bot.id,
            topicPattern: BOT_IN_SPACE_SUP_CANARY,
            reason: "Bot-in-space suppression canary",
          },
        })
      ).status,
      201,
    );

    // Non-vacuous control: pre-shred Brain turn & memory endpoints DO see BOT_IN_SPACE_CANARY!
    const preTurn = await apiJson(daemon.url, "/api/runtime/turn", {
      method: "POST",
      token: TOKEN,
      body: { spaceId: spMain.id, prompt: "Check pre-shred citations" },
    });
    assert.equal(preTurn.status, 200);
    assert.ok(preTurn.raw.includes(BOT_IN_SPACE_CANARY), "Control: Brain turn must cite botInSpace L0 pre-shred");

    const preList = await apiJson(daemon.url, `/api/memory?spaceId=${spMain.id}&callerMode=silan_brain`, { token: TOKEN });
    assert.equal(preList.status, 200);
    assert.ok(preList.raw.includes(BOT_IN_SPACE_CANARY), "Control: GET /api/memory must return botInSpace pre-shred");

    // (a) Place Ring-0 Hold on Bot compartment & initiate shred -> Hold-gated ShredPending!
    const botRec = await apiJson<{ record: { id: string } }>(daemon.url, `/api/compartments/${bot.compartmentId}/records`, {
      method: "POST",
      token: TOKEN,
      body: { plaintext: "held-bot-record-r2b1" },
    });
    assert.equal(botRec.status, 201);
    assert.equal(
      (
        await apiJson(daemon.url, "/api/holds", {
          method: "POST",
          token: TOKEN,
          body: { holdId: "hold_r2b1_bot", recordId: botRec.json.record.id, holder: "legal:r2b1" },
        })
      ).status,
      201,
    );
    const shredPendingBot = await apiJson<{ status: string }>(daemon.url, `/api/compartments/${bot.compartmentId}/shred`, {
      method: "POST",
      token: TOKEN,
    });
    assert.equal(shredPendingBot.status, 200);
    assert.equal(shredPendingBot.json.status, "ShredPending");

    const assertZeroBotInSpace = (raw: string, ctx: string) => {
      assert.equal(raw.includes(BOT_IN_SPACE_CANARY), false, `${ctx}: leaked BOT_IN_SPACE_CANARY`);
      assert.equal(raw.includes(BOT_IN_SPACE_QUOTE), false, `${ctx}: leaked BOT_IN_SPACE_QUOTE`);
      assert.equal(raw.includes(BOT_IN_SPACE_SUP_CANARY), false, `${ctx}: leaked BOT_IN_SPACE_SUP_CANARY`);
    };

    // Verify ZERO traces of BOT_IN_SPACE_CANARY across Brain turn, GET /api/memory, /window, /search, /:id, /lineage, /suppressions while ShredPending!
    const pendTurn = await apiJson(daemon.url, "/api/runtime/turn", {
      method: "POST",
      token: TOKEN,
      body: { spaceId: spMain.id, prompt: "Brain turn during Bot ShredPending" },
    });
    assert.equal(pendTurn.status, 200, pendTurn.raw);
    assertZeroBotInSpace(pendTurn.raw, "ShredPending Brain POST /api/runtime/turn");
    assert.ok(pendTurn.raw.includes("Surviving Main Space Fact"));

    const pendList = await apiJson(daemon.url, `/api/memory?spaceId=${spMain.id}&callerMode=silan_brain`, { token: TOKEN });
    assert.equal(pendList.status, 200);
    assertZeroBotInSpace(pendList.raw, "ShredPending GET /api/memory");

    const pendWin = await apiJson(daemon.url, "/api/memory/window", {
      method: "POST",
      token: TOKEN,
      body: { spaceId: spMain.id, callerMode: "silan_brain" },
    });
    assert.equal(pendWin.status, 200);
    assertZeroBotInSpace(pendWin.raw, "ShredPending POST /api/memory/window");

    const pendSearch = await apiJson(daemon.url, "/api/memory/search", {
      method: "POST",
      token: TOKEN,
      body: { spaceId: spMain.id, callerMode: "silan_brain", query: BOT_IN_SPACE_CANARY },
    });
    assert.equal(pendSearch.status, 200);
    assert.equal((pendSearch.json.hits as unknown[]).length, 0);
    assertZeroBotInSpace(pendSearch.raw, "ShredPending POST /api/memory/search");

    const pendOpen = await apiJson(daemon.url, `/api/memory/${botInSpaceMemId}?spaceId=${spMain.id}&callerMode=silan_brain`, {
      token: TOKEN,
    });
    assert.equal(pendOpen.status, 404, "Direct open of ShredPending botInSpace memory must return 404");

    const pendLineage = await apiJson(daemon.url, `/api/lineage/memory/${botInSpaceMemId}?spaceId=${spMain.id}&callerMode=silan_brain`, {
      token: TOKEN,
    });
    assert.equal(pendLineage.status, 404, "Lineage of ShredPending botInSpace memory must return 404");

    const pendSup = await apiJson(daemon.url, "/api/memory/suppressions", { token: TOKEN });
    assert.equal(pendSup.status, 200);
    assertZeroBotInSpace(pendSup.raw, "ShredPending GET /api/memory/suppressions");

    // (b) Release Hold & complete Bot crypto-shred -> verify APIs AND raw bytes of cognition.sqlite* have 0 bytes of BOT_IN_SPACE_CANARY!
    const relBot = await apiJson<{ autoShredCompleted: boolean; shredOutcome: { status: string } | null }>(
      daemon.url,
      "/api/holds/hold_r2b1_bot/release",
      { method: "POST", token: TOKEN, body: {} },
    );
    assert.equal(relBot.status, 200, relBot.raw);
    assert.equal(relBot.json.autoShredCompleted, true);
    assert.equal(relBot.json.shredOutcome?.status, "Shredded");

    const postTurn = await apiJson(daemon.url, "/api/runtime/turn", {
      method: "POST",
      token: TOKEN,
      body: { spaceId: spMain.id, prompt: "Brain turn after Bot hard shred" },
    });
    assert.equal(postTurn.status, 200);
    assertZeroBotInSpace(postTurn.raw, "Post-shred Brain POST /api/runtime/turn");

    const postList = await apiJson(daemon.url, `/api/memory?spaceId=${spMain.id}&callerMode=silan_brain`, { token: TOKEN });
    assert.equal(postList.status, 200);
    assertZeroBotInSpace(postList.raw, "Post-shred GET /api/memory");

    const postWin = await apiJson(daemon.url, "/api/memory/window", {
      method: "POST",
      token: TOKEN,
      body: { spaceId: spMain.id, callerMode: "silan_brain" },
    });
    assert.equal(postWin.status, 200);
    assertZeroBotInSpace(postWin.raw, "Post-shred POST /api/memory/window");

    const postSearch = await apiJson(daemon.url, "/api/memory/search", {
      method: "POST",
      token: TOKEN,
      body: { spaceId: spMain.id, callerMode: "silan_brain", query: BOT_IN_SPACE_CANARY },
    });
    assert.equal(postSearch.status, 200);
    assert.equal((postSearch.json.hits as unknown[]).length, 0);

    // Raw-byte forensic sweep of cognition.sqlite, cognition.sqlite-wal, cognition.sqlite-shm!
    for (const fname of ["cognition.sqlite", "cognition.sqlite-wal", "cognition.sqlite-shm"]) {
      const fp = path.join(dataDir, fname);
      if (fs.existsSync(fp)) {
        assertZeroBotInSpace(fs.readFileSync(fp).toString("utf8"), `Post-shred raw file ${fname}`);
      }
    }

    // Verify surviving Space memory is untouched and provenance edge pointing from deleted botInSpace memory is purged
    const survivingLin = await apiJson<{ incomingCount: number }>(
      daemon.url,
      `/api/lineage/memory/${spaceMem.id}?spaceId=${spMain.id}`,
      { token: TOKEN },
    );
    assert.equal(survivingLin.status, 200);
    assert.equal(survivingLin.json.incomingCount, 0);

    // (c) Place Hold on a Space compartment & initiate shred (ShredPending) -> explicit spHold returns 410, cross-space excludes spHold!
    const spHold = (
      await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, "/api/spaces", {
        method: "POST",
        token: TOKEN,
        body: { id: "spc_r2b1_hold", name: "Held Space R2B1" },
      })
    ).json.space;

    assert.equal(
      (
        await apiJson(daemon.url, "/api/memory", {
          method: "POST",
          token: TOKEN,
          body: {
            spaceId: spHold.id,
            scope: "space",
            layer: "L0",
            title: SPACE_HOLD_CANARY,
            content: `Space hold secret: ${SPACE_HOLD_CANARY}`,
            evidenceQuote: SPACE_HOLD_CANARY,
            pinned: true,
          },
        })
      ).status,
      201,
    );

    const spRec = await apiJson<{ record: { id: string } }>(daemon.url, `/api/compartments/${spHold.compartmentId}/records`, {
      method: "POST",
      token: TOKEN,
      body: { plaintext: "held-space-record-r2b1" },
    });
    assert.equal(spRec.status, 201);
    assert.equal(
      (
        await apiJson(daemon.url, "/api/holds", {
          method: "POST",
          token: TOKEN,
          body: { holdId: "hold_r2b1_space", recordId: spRec.json.record.id, holder: "legal:r2b1" },
        })
      ).status,
      201,
    );
    const shredPendingSpace = await apiJson<{ status: string }>(daemon.url, `/api/compartments/${spHold.compartmentId}/shred`, {
      method: "POST",
      token: TOKEN,
    });
    assert.equal(shredPendingSpace.status, 200);
    assert.equal(shredPendingSpace.json.status, "ShredPending");

    // Explicit spaceId=spHold -> 410 CompartmentShredded across GET /api/memory, /window, /search!
    assert.equal((await apiJson(daemon.url, `/api/memory?spaceId=${spHold.id}`, { token: TOKEN })).status, 410);
    assert.equal(
      (await apiJson(daemon.url, "/api/memory/window", { method: "POST", token: TOKEN, body: { spaceId: spHold.id } })).status,
      410,
    );
    assert.equal(
      (
        await apiJson(daemon.url, "/api/memory/search", {
          method: "POST",
          token: TOKEN,
          body: { spaceId: spHold.id, query: SPACE_HOLD_CANARY },
        })
      ).status,
      410,
    );

    // Cross-space reads exclude spHold memories completely!
    const crossList = await apiJson(daemon.url, "/api/memory?allowCrossSpace=true", { token: TOKEN });
    assert.equal(crossList.status, 200);
    assert.equal(crossList.raw.includes(SPACE_HOLD_CANARY), false, "GET /api/memory?allowCrossSpace=true leaked ShredPending space");

    const crossWin = await apiJson(daemon.url, "/api/memory/window", {
      method: "POST",
      token: TOKEN,
      body: { allowCrossSpace: true },
    });
    assert.equal(crossWin.status, 200);
    assert.equal(crossWin.raw.includes(SPACE_HOLD_CANARY), false, "POST /api/memory/window allowCrossSpace leaked ShredPending space");

    const crossSearch = await apiJson(daemon.url, "/api/memory/search", {
      method: "POST",
      token: TOKEN,
      body: { allowCrossSpace: true, query: SPACE_HOLD_CANARY },
    });
    assert.equal(crossSearch.status, 200);
    assert.equal((crossSearch.json.hits as unknown[]).length, 0);
    assert.equal(crossSearch.raw.includes(SPACE_HOLD_CANARY), false);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

// ============================================================================
// V04W3-10: R2-B2 GET /api/bots/:id/turns filters citations from Hold-gated ShredPending global compartments
// ============================================================================
test("V04W3-10: R2-B2 GET /api/bots/:id/turns filters citations from Hold-gated ShredPending global compartments and new 1v1 turns exclude them", async () => {
  const dataDir = makeTempDir("silan-w3-r2b2-");
  const TOKEN = "w3-r2b2-token-000000";
  const clock = makeMutableClock();
  const daemon = await createDaemon({ dataDir, authToken: TOKEN, port: 0, clock });

  const GLOBAL_SHRED_CMP = "cmp_global_r2b2_held";
  const GLOBAL_CANARY_TITLE = "GLOBAL_HELD_TITLE_R2B2_881";
  const GLOBAL_CANARY_QUOTE = "GLOBAL_HELD_QUOTE_R2B2_882";

  try {
    const bot = (
      await apiJson<{ bot: { id: string; compartmentId: string } }>(daemon.url, "/api/bots", {
        method: "POST",
        token: TOKEN,
        body: { id: "bot_r2b2", name: "GlobalCitationBot", handle: "globcit_r2b2", personaPrompt: "Helpful assistant" },
      })
    ).json.bot;

    // Seed Bot private L0 memory + Global L0 memory in GLOBAL_SHRED_CMP
    assert.equal(
      (
        await apiJson(daemon.url, "/api/memory", {
          method: "POST",
          token: TOKEN,
          body: {
            scope: "bot",
            botId: bot.id,
            layer: "L0",
            title: "Bot Surviving Private Rule",
            content: "Always double-check final figures.",
            evidenceQuote: "Always double-check final figures.",
            pinned: true,
          },
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await apiJson(daemon.url, "/api/memory", {
          method: "POST",
          token: TOKEN,
          body: {
            scope: "global",
            compartmentId: GLOBAL_SHRED_CMP,
            layer: "L0",
            title: GLOBAL_CANARY_TITLE,
            content: `Global held fact: ${GLOBAL_CANARY_QUOTE}`,
            evidenceQuote: GLOBAL_CANARY_QUOTE,
            pinned: true,
          },
        })
      ).status,
      201,
    );

    // Bot 1v1 turn cites BOTH Bot private L0 and Global L0
    const turn1 = await apiJson<{ memoryCitations: Array<{ title: string }> }>(daemon.url, `/api/bots/${bot.id}/turn`, {
      method: "POST",
      token: TOKEN,
      body: { conversationId: "bconv_r2b2", prompt: "Summarize my rules" },
    });
    assert.equal(turn1.status, 200, turn1.raw);
    assert.ok(turn1.json.memoryCitations.some((c) => c.title === GLOBAL_CANARY_TITLE), "Control: turn1 cites global L0");

    // Control: GET /api/bots/:id/turns includes the global citation BEFORE ShredPending
    const preTurns = await apiJson<{ turns: Array<{ citations: Array<{ title: string }> }> }>(
      daemon.url,
      `/api/bots/${bot.id}/turns?conversationId=bconv_r2b2`,
      { token: TOKEN },
    );
    assert.equal(preTurns.status, 200);
    assert.ok(preTurns.json.turns[0].citations.some((c) => c.title === GLOBAL_CANARY_TITLE));

    // Place Ring-0 Legal Hold on GLOBAL_SHRED_CMP and initiate shred -> ShredPending!
    const globRec = await apiJson<{ record: { id: string } }>(daemon.url, `/api/compartments/${GLOBAL_SHRED_CMP}/records`, {
      method: "POST",
      token: TOKEN,
      body: { plaintext: "held-global-r2b2" },
    });
    assert.equal(globRec.status, 201);
    assert.equal(
      (
        await apiJson(daemon.url, "/api/holds", {
          method: "POST",
          token: TOKEN,
          body: { holdId: "hold_r2b2_global", recordId: globRec.json.record.id, holder: "legal:r2b2" },
        })
      ).status,
      201,
    );
    const shredPendingGlob = await apiJson<{ status: string }>(daemon.url, `/api/compartments/${GLOBAL_SHRED_CMP}/shred`, {
      method: "POST",
      token: TOKEN,
    });
    assert.equal(shredPendingGlob.status, 200);
    assert.equal(shredPendingGlob.json.status, "ShredPending");

    // R2-B2: GET /api/bots/:id/turns MUST filter out the ShredPending global citation while keeping surviving Bot citation!
    const postTurns = await apiJson<{ turns: Array<{ citations: Array<{ title: string }> }> }>(
      daemon.url,
      `/api/bots/${bot.id}/turns?conversationId=bconv_r2b2`,
      { token: TOKEN },
    );
    assert.equal(postTurns.status, 200);
    assert.equal(postTurns.raw.includes(GLOBAL_CANARY_TITLE), false, "GET /api/bots/:id/turns leaked ShredPending global title");
    assert.equal(postTurns.raw.includes(GLOBAL_CANARY_QUOTE), false, "GET /api/bots/:id/turns leaked ShredPending global quote");
    assert.ok(postTurns.json.turns[0].citations.some((c) => c.title === "Bot Surviving Private Rule"));

    // New Bot 1v1 turn while global compartment is ShredPending MUST also exclude GLOBAL_CANARY_TITLE!
    const turn2 = await apiJson<{ memoryCitations: Array<{ title: string }> }>(daemon.url, `/api/bots/${bot.id}/turn`, {
      method: "POST",
      token: TOKEN,
      body: { conversationId: "bconv_r2b2", prompt: "Second check during global ShredPending" },
    });
    assert.equal(turn2.status, 200, turn2.raw);
    assert.equal(turn2.raw.includes(GLOBAL_CANARY_TITLE), false);
    assert.equal(turn2.raw.includes(GLOBAL_CANARY_QUOTE), false);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

// ============================================================================
// V04W3-11: R3-B1 botInSpace Ring-0 Hold/Shred + Hold-Release Auto-Complete + daemon_events Purge + Non-Resurrection Closure
// ============================================================================
test("V04W3-11: R3-B1 botInSpace Ring-0 truth records honor Legal Hold, auto-shred on release, purge daemon_events & prevent post-shred/post-DELETE closure resurrection", async () => {
  const dataDir = makeTempDir("silan-w3-r3b1-");
  const TOKEN = "w3-r3b1-token-000000";
  const clock = makeMutableClock();
  const daemon = await createDaemon({ dataDir, authToken: TOKEN, port: 0, clock });

  try {
    const sp = (
      await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, "/api/spaces", {
        method: "POST",
        token: TOKEN,
        body: { id: "spc_r3b1", name: "R3-B1 Space" },
      })
    ).json.space;

    const bot = (
      await apiJson<{ bot: { id: string; compartmentId: string } }>(daemon.url, "/api/bots", {
        method: "POST",
        token: TOKEN,
        body: { id: "bot_r3b1", name: "R3B1Bot", handle: "r3b1bot", personaPrompt: "Specialist bot" },
      })
    ).json.bot;

    assert.equal(
      (
        await apiJson(daemon.url, `/api/spaces/${sp.id}/bots`, {
          method: "POST",
          token: TOKEN,
          body: { botId: bot.id },
        })
      ).status,
      201,
    );

    // (a) Create botInSpace root + linked botInSpace memory bound to Ring-0 (`rec_mem_bis` lives in `sp.compartmentId`!)
    const bisRootRes = await apiJson<{ entry: { id: string; truthRecordId: string; truthVerified: boolean } }>(
      daemon.url,
      "/api/memory",
      {
        method: "POST",
        token: TOKEN,
        body: {
          spaceId: sp.id,
          scope: "botInSpace",
          botId: bot.id,
          layer: "L1",
          title: "BotInSpace Root Secret R3B1",
          content: "Confidential botInSpace root observation R3B1_CANARY_ROOT.",
          evidenceQuote: "R3B1_CANARY_ROOT",
          bindTruthRecord: true,
        },
      },
    );
    assert.equal(bisRootRes.status, 201, bisRootRes.raw);
    const bisRoot = bisRootRes.json.entry;
    assert.equal(bisRoot.truthVerified, true);
    assert.ok(bisRoot.truthRecordId.startsWith("rec_mem_"));

    const bisRes = await apiJson<{ entry: { id: string; truthRecordId: string; truthVerified: boolean } }>(
      daemon.url,
      "/api/memory",
      {
        method: "POST",
        token: TOKEN,
        body: {
          spaceId: sp.id,
          scope: "botInSpace",
          botId: bot.id,
          layer: "L1",
          title: "BotInSpace Secret R3B1",
          content: "Confidential botInSpace finding R3B1_CANARY_BIS.",
          evidenceQuote: "R3B1_CANARY_BIS",
          links: [{ targetMemoryId: bisRoot.id, relation: "derived_from", andGroup: 0 }],
        },
      },
    );
    assert.equal(bisRes.status, 201, bisRes.raw);
    const memBis = bisRes.json.entry;
    const recMemBis = memBis.truthRecordId;
    assert.ok(recMemBis.startsWith("rec_mem_"));

    // Space memory derived_from `memBis`
    const derivedRes = await apiJson<{ entry: { id: string; truthRecordId: string } }>(
      daemon.url,
      "/api/memory",
      {
        method: "POST",
        token: TOKEN,
        body: {
          spaceId: sp.id,
          scope: "space",
          layer: "L1",
          title: "Space Derived Conclusion",
          content: "Derived from botInSpace analysis.",
          evidenceQuote: "derived conclusion",
          links: [{ targetMemoryId: memBis.id, relation: "derived_from", andGroup: 0 }],
        },
      },
    );
    assert.equal(derivedRes.status, 201, derivedRes.raw);
    const memDerived = derivedRes.json.entry;

    // Non-vacuous controls BEFORE shred:
    // 1. Closure is publishable=true
    const preClosure = (
      await apiJson<{ closure: MemoryClosureResult }>(
        daemon.url,
        `/api/memory/${memDerived.id}/closure?spaceId=${sp.id}`,
        { token: TOKEN },
      )
    ).json.closure;
    assert.equal(preClosure.clean, true);
    assert.equal(preClosure.publishable, true);
    // 2. Ring-0 record `rec_mem_bis` is readable under `sp.compartmentId`
    const preRecRead = await apiJson<{ plaintext: string }>(
      daemon.url,
      `/api/compartments/${sp.compartmentId}/records/${recMemBis}`,
      { token: TOKEN },
    );
    assert.equal(preRecRead.status, 200, preRecRead.raw);
    assert.ok(preRecRead.json.plaintext.includes("BotInSpace Secret R3B1"));
    // 3. Events log contains memory.upserted AND provenance.linked for `memBis`
    const preEvents = (await apiJson<{ events: Array<{ type: string; entityId?: string; payload: Record<string, unknown> }> }>(
      daemon.url,
      "/api/events?after=0&limit=500",
      { token: TOKEN },
    )).json.events;
    assert.ok(preEvents.some((e) => e.type === "memory.upserted" && e.entityId === memBis.id));
    assert.ok(preEvents.some((e) => e.type === "provenance.linked" && e.entityId === memBis.id));

    // (b) Place Ring-0 Legal Hold directly on `rec_mem_bis` (in `sp.compartmentId`) -> Bot shred MUST stay ShredPending!
    const holdRes = await apiJson(daemon.url, "/api/holds", {
      method: "POST",
      token: TOKEN,
      body: { holdId: "hold_r3b1_bis", recordId: recMemBis, holder: "legal:r3b1" },
    });
    assert.equal(holdRes.status, 201, holdRes.raw);

    const botShredPending = await apiJson<{
      status: string;
      pendingHoldRecordIds: string[];
      pendingShredRecorded: boolean;
      kekDestroyed: boolean;
      purgedMemoryEntries: number;
    }>(daemon.url, `/api/compartments/${bot.compartmentId}/shred`, { method: "POST", token: TOKEN });
    assert.equal(botShredPending.status, 200, botShredPending.raw);
    assert.equal(botShredPending.json.status, "ShredPending", "Hold on botInSpace rec_mem_bis must block Bot shred");
    assert.equal(botShredPending.json.pendingShredRecorded, true);
    assert.equal(botShredPending.json.kekDestroyed, false);
    assert.equal(botShredPending.json.purgedMemoryEntries, 0);
    assert.ok(botShredPending.json.pendingHoldRecordIds.includes(recMemBis));

    // Verify cognition.sqlite was NOT prematurely hard-purged while Hold is active!
    const pendingRowCount = (
      daemon.memoryStore
        .getDatabase()
        .prepare(`SELECT COUNT(*) AS cnt FROM memory_entries WHERE id = ?`)
        .get(memBis.id) as { cnt: number }
    ).cnt;
    assert.equal(pendingRowCount, 1, "cognition.sqlite row must NOT be purged while Legal Hold is active");

    // Closure of `mem_derived` MUST already be publishable: false while Hold-gated ShredPending!
    const pendClosure = (
      await apiJson<{ closure: MemoryClosureResult }>(
        daemon.url,
        `/api/memory/${memDerived.id}/closure?spaceId=${sp.id}`,
        { token: TOKEN },
      )
    ).json.closure;
    assert.equal(pendClosure.clean, false);
    assert.equal(pendClosure.publishable, false);

    // (c) Release Hold on `rec_mem_bis` -> MUST automatically complete Bot's pending shred!
    const releaseRes = await apiJson<{
      autoShredCompleted: boolean;
      shredOutcome: { status: string; kekDestroyed: boolean; purgedMemoryEntries: number } | null;
    }>(daemon.url, "/api/holds/hold_r3b1_bis/release", { method: "POST", token: TOKEN, body: {} });
    assert.equal(releaseRes.status, 200, releaseRes.raw);
    assert.equal(releaseRes.json.autoShredCompleted, true, "Releasing hold on rec_mem_bis must auto-complete Bot shred");
    assert.equal(releaseRes.json.shredOutcome?.status, "Shredded");
    assert.equal(releaseRes.json.shredOutcome?.kekDestroyed, true);
    assert.ok((releaseRes.json.shredOutcome?.purgedMemoryEntries ?? 0) >= 2);

    // Ring-0 record `rec_mem_bis` AND `bisRoot.truthRecordId` MUST fail 410 (cannot decrypt shredded plaintext)!
    const postRecRead = await apiJson(
      daemon.url,
      `/api/compartments/${sp.compartmentId}/records/${recMemBis}`,
      { token: TOKEN },
    );
    assert.equal(postRecRead.status, 410, `Expected 410 RecordShredded for rec_mem_bis, got ${postRecRead.status}: ${postRecRead.raw}`);
    const postRootRead = await apiJson(
      daemon.url,
      `/api/compartments/${sp.compartmentId}/records/${bisRoot.truthRecordId}`,
      { token: TOKEN },
    );
    assert.equal(postRootRead.status, 410, `Expected 410 for bisRoot truthRecordId, got ${postRootRead.status}`);
    assert.equal(
      daemon.store.listCompartmentRecords(sp.compartmentId).includes(recMemBis),
      false,
      "Shredded botInSpace truthRecordId must be removed from Space compartment_records",
    );

    // GET /api/events contains ZERO memory.upserted / provenance.linked events referencing shredded Bot's botInSpace memory or truthRecordId!
    const postEvents = (await apiJson<{ events: Array<{ type: string; entityId?: string; payload: Record<string, unknown> }> }>(
      daemon.url,
      "/api/events?after=0&limit=500",
      { token: TOKEN },
    )).json.events;
    const leakedEvents = postEvents.filter((e) => {
      if (e.type !== "memory.upserted" && e.type !== "provenance.linked") return false;
      const serialized = JSON.stringify(e);
      return (
        serialized.includes(memBis.id) ||
        serialized.includes(bisRoot.id) ||
        serialized.includes(recMemBis) ||
        serialized.includes(bisRoot.truthRecordId)
      );
    });
    assert.deepStrictEqual(leakedEvents, [], "Zero memory.upserted/provenance.linked events for shredded Bot may survive");

    // Closure of `mem_derived` STAYS clean: false, publishable: false (ZERO post-shred resurrection!)
    const postShredClosure = (
      await apiJson<{ closure: MemoryClosureResult }>(
        daemon.url,
        `/api/memory/${memDerived.id}/closure?spaceId=${sp.id}`,
        { token: TOKEN },
      )
    ).json.closure;
    assert.equal(postShredClosure.clean, false, "Closure must remain clean=false after Bot shred");
    assert.equal(postShredClosure.publishable, false, "Closure must remain publishable=false after Bot shred");

    // (d) Post-DELETE /api/memory/:id closure non-resurrection (orphaned `rec_mem_*` fails closed!)
    const delSrc = (
      await apiJson<{ entry: { id: string; truthRecordId: string } }>(daemon.url, "/api/memory", {
        method: "POST",
        token: TOKEN,
        body: {
          spaceId: sp.id,
          scope: "space",
          layer: "L1",
          title: "Verified Ancestor For Delete",
          content: "Verified fact to be deleted via DELETE /api/memory/:id.",
          evidenceQuote: "verified ancestor",
          bindTruthRecord: true,
        },
      })
    ).json.entry;

    const delChild = (
      await apiJson<{ entry: { id: string } }>(daemon.url, "/api/memory", {
        method: "POST",
        token: TOKEN,
        body: {
          spaceId: sp.id,
          scope: "space",
          layer: "L1",
          title: "Derived From Deleted Ancestor",
          content: "Derived claim depending on delSrc.",
          evidenceQuote: "derived claim",
          links: [{ targetMemoryId: delSrc.id, relation: "derived_from", andGroup: 0 }],
        },
      })
    ).json.entry;

    const preDelClosure = (
      await apiJson<{ closure: MemoryClosureResult }>(
        daemon.url,
        `/api/memory/${delChild.id}/closure?spaceId=${sp.id}`,
        { token: TOKEN },
      )
    ).json.closure;
    assert.equal(preDelClosure.clean, true);
    assert.equal(preDelClosure.publishable, true);

    assert.equal((await apiJson(daemon.url, `/api/memory/${delSrc.id}`, { method: "DELETE", token: TOKEN })).status, 200);

    const postDelClosure = (
      await apiJson<{ closure: MemoryClosureResult }>(
        daemon.url,
        `/api/memory/${delChild.id}/closure?spaceId=${sp.id}`,
        { token: TOKEN },
      )
    ).json.closure;
    assert.equal(postDelClosure.clean, false, "Deleted verified ancestor must taint downstream closure");
    assert.equal(postDelClosure.publishable, false, "Deleted verified ancestor must NOT resurrect publishable=true");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

// ============================================================================
// V04W3-12: R3-B2 Live Exclusions & 410 CompartmentShredded Across IME Assist, Quick Summon, Consolidation/Undo & Memory Archive/Wake
// ============================================================================
test("V04W3-12: R3-B2 IME assist, Quick Summon, Consolidation/Undo & Memory Archive/Wake enforce live exclusions and 410 CompartmentShredded", async () => {
  const dataDir = makeTempDir("silan-w3-r3b2-");
  const TOKEN = "w3-r3b2-token-000000";
  const clock = makeMutableClock();
  const cap = createCapturingFauxModel(() => "Clean assist reply.");
  const daemon = await createDaemon({
    dataDir,
    authToken: TOKEN,
    port: 0,
    clock,
    models: cap.models,
    defaultModel: { provider: cap.providerId, modelId: cap.modelId },
  });

  const GLOBAL_HOLD_CMP = "cmp_global_r3b2_held";
  const GLOBAL_HOLD_QUERY = "r3b2globalprotocol";
  const GLOBAL_HOLD_CANARY = "R3B2_GLOBAL_HELD_CANARY_901";
  const SPACE_HOLD_TOKEN = "R3B2_SPACE_HELD_CANARY_902";
  const BOT_HOLD_QUERY = "r3b2botprotocol";
  const BOT_HOLD_CANARY = "R3B2_BOT_IN_SPACE_HELD_CANARY_903";

  const putOnHoldShredPending = async (cmpId: string, holdId: string) => {
    const rec = await apiJson<{ record: { id: string } }>(daemon.url, `/api/compartments/${cmpId}/records`, {
      method: "POST",
      token: TOKEN,
      body: { plaintext: `hold-target:${holdId}` },
    });
    assert.equal(rec.status, 201, rec.raw);
    assert.equal(
      (
        await apiJson(daemon.url, "/api/holds", {
          method: "POST",
          token: TOKEN,
          body: { holdId, recordId: rec.json.record.id, holder: "legal:r3b2" },
        })
      ).status,
      201,
    );
    const sh = await apiJson<{ status: string }>(daemon.url, `/api/compartments/${cmpId}/shred`, {
      method: "POST",
      token: TOKEN,
    });
    assert.equal(sh.status, 200);
    assert.equal(sh.json.status, "ShredPending");
  };

  try {
    const spActive = (
      await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, "/api/spaces", {
        method: "POST",
        token: TOKEN,
        body: { id: "spc_r3b2_active", name: "Active R3B2 Space" },
      })
    ).json.space;
    const spHold = (
      await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, "/api/spaces", {
        method: "POST",
        token: TOKEN,
        body: { id: "spc_r3b2_hold", name: "Held R3B2 Space" },
      })
    ).json.space;
    const spShred = (
      await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, "/api/spaces", {
        method: "POST",
        token: TOKEN,
        body: { id: "spc_r3b2_shred", name: "Shredded R3B2 Space" },
      })
    ).json.space;

    const botHold = (
      await apiJson<{ bot: { id: string; compartmentId: string } }>(daemon.url, "/api/bots", {
        method: "POST",
        token: TOKEN,
        body: { id: "bot_r3b2_hold", name: "HeldBot", handle: "heldbot_r3b2", personaPrompt: "Held specialist" },
      })
    ).json.bot;
    assert.equal(
      (await apiJson(daemon.url, `/api/spaces/${spActive.id}/bots`, { method: "POST", token: TOKEN, body: { botId: botHold.id } })).status,
      201,
    );

    // Pair IME device allowed for spActive + spHold
    const pairRes = await apiJson<{ pairUrl: string }>(daemon.url, "/api/auth/pairing-token", {
      method: "POST",
      token: TOKEN,
      body: { allowedSpaceIds: [spActive.id, spHold.id] },
    });
    assert.equal(pairRes.status, 201);
    const pairToken = /#token=([A-Za-z0-9._-]+)$/.exec(pairRes.json.pairUrl)?.[1];
    assert.ok(pairToken);
    const devKey = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    const oauthUrl = `${daemon.url}/oauth/token`;
    const exchRes = await fetch(oauthUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        dpop: createDpopProof({
          privateKey: devKey.privateKey,
          publicKey: devKey.publicKey,
          htm: "POST",
          htu: oauthUrl,
          iat: Math.floor(clock.wallNowMs() / 1000),
        }),
      },
      body: JSON.stringify({ grant_type: IME_PAIRING_GRANT_TYPE, pairing_token: pairToken }),
    });
    assert.equal(exchRes.status, 200);
    const imeAccessToken = ((await exchRes.json()) as { accessToken: string }).accessToken;

    const callImeAssist = async (body: Record<string, unknown>) => {
      const assistUrl = `${daemon.url}/api/ime/assist`;
      const res = await fetch(assistUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `DPoP ${imeAccessToken}`,
          dpop: createDpopProof({
            privateKey: devKey.privateKey,
            publicKey: devKey.publicKey,
            htm: "POST",
            htu: assistUrl,
            iat: Math.floor(clock.wallNowMs() / 1000),
            accessToken: imeAccessToken,
          }),
        },
        body: JSON.stringify(body),
      });
      return { status: res.status, text: await res.text() };
    };

    // Seed memories across active, held space, held global, and held botInSpace
    const memGlobalHold = (
      await apiJson<{ entry: { id: string } }>(daemon.url, "/api/memory", {
        method: "POST",
        token: TOKEN,
        body: {
          scope: "global",
          compartmentId: GLOBAL_HOLD_CMP,
          layer: "L2",
          title: `Global Held ${GLOBAL_HOLD_QUERY}`,
          content: `${GLOBAL_HOLD_QUERY} ${GLOBAL_HOLD_CANARY} `.repeat(16) + "must stay confidential under legal hold.",
          evidenceQuote: GLOBAL_HOLD_CANARY,
        },
      })
    ).json.entry;

    const memSpaceHold = (
      await apiJson<{ entry: { id: string } }>(daemon.url, "/api/memory", {
        method: "POST",
        token: TOKEN,
        body: {
          scope: "space",
          spaceId: spHold.id,
          layer: "L2",
          title: `Space Held ${SPACE_HOLD_TOKEN}`,
          content: `${SPACE_HOLD_TOKEN} `.repeat(24) + "long space memory eligible for consolidation.",
          evidenceQuote: SPACE_HOLD_TOKEN,
        },
      })
    ).json.entry;

    const memBotHoldInSpace = (
      await apiJson<{ entry: { id: string } }>(daemon.url, "/api/memory", {
        method: "POST",
        token: TOKEN,
        body: {
          scope: "botInSpace",
          spaceId: spActive.id,
          botId: botHold.id,
          layer: "L2",
          title: `Bot Held ${BOT_HOLD_QUERY}`,
          content: `${BOT_HOLD_QUERY} ${BOT_HOLD_CANARY} `.repeat(16) + "long botInSpace memory.",
          evidenceQuote: BOT_HOLD_CANARY,
        },
      })
    ).json.entry;

    // Seed a consolidation batch in spHold BEFORE putting spHold on Hold-gated ShredPending (for undo 410 test)
    const preHoldBatch = await apiJson<{ batch: { batchId: string }; summarizedEntryIds: string[] }>(
      daemon.url,
      "/api/memory/consolidate",
      {
        method: "POST",
        token: TOKEN,
        body: { spaceId: spHold.id, budget: { maxItemsPerRun: 10, maxCostUsd: 0.5, dailyCostCapUsd: 1, summaryMinLength: 180 } },
      },
    );
    assert.equal(preHoldBatch.status, 200);
    assert.equal(preHoldBatch.json.summarizedEntryIds.length, 1);
    const holdBatchId = preHoldBatch.json.batch.batchId;

    // Seed a global consolidation batch that touches botHold's botInSpace memory BEFORE putting botHold into ShredPending
    const preBotGlobalBatch = await apiJson<{ batch: { batchId: string }; summarizedEntryIds: string[] }>(
      daemon.url,
      "/api/memory/consolidate",
      {
        method: "POST",
        token: TOKEN,
        body: { budget: { maxItemsPerRun: 20, maxCostUsd: 0.5, dailyCostCapUsd: 1, summaryMinLength: 180 } },
      },
    );
    assert.equal(preBotGlobalBatch.status, 200);
    assert.ok(preBotGlobalBatch.json.summarizedEntryIds.length >= 2);
    const globalBatchId = preBotGlobalBatch.json.batch.batchId;

    // Seed fresh long L2 entries in GLOBAL_HOLD_CMP and botHold (botInSpace) so post-ShredPending global consolidate has live candidates to skip
    const memGlobalHold2 = (
      await apiJson<{ entry: { id: string } }>(daemon.url, "/api/memory", {
        method: "POST",
        token: TOKEN,
        body: {
          scope: "global",
          compartmentId: GLOBAL_HOLD_CMP,
          layer: "L2",
          title: `Fresh Global ${GLOBAL_HOLD_QUERY}`,
          content: `Unsummarized ${GLOBAL_HOLD_QUERY} ${GLOBAL_HOLD_CANARY} `.repeat(14),
          evidenceQuote: GLOBAL_HOLD_CANARY,
        },
      })
    ).json.entry;
    const memBotHold2 = (
      await apiJson<{ entry: { id: string } }>(daemon.url, "/api/memory", {
        method: "POST",
        token: TOKEN,
        body: {
          scope: "botInSpace",
          spaceId: spActive.id,
          botId: botHold.id,
          layer: "L2",
          title: `Fresh BotInSpace ${BOT_HOLD_QUERY}`,
          content: `Unsummarized ${BOT_HOLD_QUERY} ${BOT_HOLD_CANARY} `.repeat(14),
          evidenceQuote: BOT_HOLD_CANARY,
        },
      })
    ).json.entry;

    // Control: BEFORE ShredPending, IME ask_silan CAN find BOTH GLOBAL_HOLD_CANARY and SPACE_HOLD_TOKEN!
    const preImeCaptures = cap.captures.length;
    const preIme = await callImeAssist({ task: "ask_silan", inputText: GLOBAL_HOLD_QUERY });
    assert.equal(preIme.status, 200);
    assert.ok(preIme.text.includes(GLOBAL_HOLD_CANARY), "Control: IME ask_silan must cite global memory before ShredPending");
    assert.ok(
      JSON.stringify(cap.captures[preImeCaptures]?.context ?? {}).includes(GLOBAL_HOLD_CANARY),
      "Control: IME LLM prompt must include global memory before ShredPending",
    );
    const preImeSpace = await callImeAssist({ task: "ask_silan", spaceId: spHold.id, inputText: SPACE_HOLD_TOKEN });
    assert.equal(preImeSpace.status, 200);
    assert.ok(preImeSpace.text.includes(SPACE_HOLD_TOKEN), "Control: IME ask_silan must cite space memory before ShredPending");

    // Shred spShred completely; put spHold, GLOBAL_HOLD_CMP, and botHold into Hold-gated ShredPending!
    assert.equal((await apiJson(daemon.url, `/api/compartments/${spShred.compartmentId}/shred`, { method: "POST", token: TOKEN })).status, 200);
    await putOnHoldShredPending(spHold.compartmentId, "hold_r3b2_sp");
    await putOnHoldShredPending(GLOBAL_HOLD_CMP, "hold_r3b2_global");
    await putOnHoldShredPending(botHold.compartmentId, "hold_r3b2_bot");

    // 1. IME Assist: ShredPending spaceId -> 410; global & botInSpace ShredPending entries excluded from prompt & SSE citations!
    const imeHeldSpace = await callImeAssist({ task: "ask_silan", spaceId: spHold.id, inputText: SPACE_HOLD_TOKEN });
    assert.equal(imeHeldSpace.status, 410, `Expected 410 on ShredPending IME spaceId, got ${imeHeldSpace.status}: ${imeHeldSpace.text}`);

    const capturesBefore = cap.captures.length;
    const imeGlobalRes = await callImeAssist({ task: "ask_silan", inputText: GLOBAL_HOLD_QUERY });
    assert.equal(imeGlobalRes.status, 200);
    assert.equal(imeGlobalRes.text.includes(GLOBAL_HOLD_CANARY), false, "IME SSE leaked ShredPending global memory");
    assert.ok(imeGlobalRes.text.includes('"citations":[]'), "IME SSE citations must be empty for ShredPending global memory");
    assert.equal(
      JSON.stringify(cap.captures[capturesBefore]?.context ?? {}).includes(GLOBAL_HOLD_CANARY),
      false,
      "IME LLM prompt leaked ShredPending global memory",
    );

    const capturesBeforeBot = cap.captures.length;
    const imeBotRes = await callImeAssist({ task: "ask_silan", spaceId: spActive.id, inputText: BOT_HOLD_QUERY });
    assert.equal(imeBotRes.status, 200);
    assert.equal(imeBotRes.text.includes(BOT_HOLD_CANARY), false, "IME SSE leaked ShredPending botInSpace memory");
    assert.ok(imeBotRes.text.includes('"citations":[]'), "IME SSE citations must be empty for ShredPending botInSpace memory");
    assert.equal(
      JSON.stringify(cap.captures[capturesBeforeBot]?.context ?? {}).includes(BOT_HOLD_CANARY),
      false,
      "IME LLM prompt leaked ShredPending botInSpace memory",
    );

    // 2. Quick Summon (`clip_to_space`, `ask`, `rewrite`) on shredded & ShredPending Spaces -> ALL 410 & 0 notes written!
    const notesBeforeQuickSummon = (
      daemon.memoryStore.getDatabase().prepare(`SELECT COUNT(*) AS cnt FROM notes`).get() as { cnt: number }
    ).cnt;
    for (const targetId of [spShred.id, spHold.id]) {
      for (const mode of ["clip_to_space", "ask", "rewrite"] as const) {
        const qsRes = await apiJson(daemon.url, "/api/quick-summon", {
          method: "POST",
          token: TOKEN,
          body: { mode, spaceId: targetId, text: "Should be blocked on shredded/ShredPending space" },
        });
        assert.equal(qsRes.status, 410, `Quick summon ${mode} on ${targetId} must return 410, got ${qsRes.status}`);
      }
    }
    const notesAfterQuickSummon = (
      daemon.memoryStore.getDatabase().prepare(`SELECT COUNT(*) AS cnt FROM notes`).get() as { cnt: number }
    ).cnt;
    assert.equal(notesAfterQuickSummon, notesBeforeQuickSummon, "Blocked quick-summon clip_to_space must write 0 note rows");

    // 3. Idle Consolidation & Undo: 410 on shredded/ShredPending Space & global compartment; global run skips ShredPending global & botInSpace!
    assert.equal(
      (await apiJson(daemon.url, "/api/memory/consolidate", { method: "POST", token: TOKEN, body: { spaceId: spShred.id } })).status,
      410,
    );
    assert.equal(
      (await apiJson(daemon.url, "/api/memory/consolidate", { method: "POST", token: TOKEN, body: { spaceId: spHold.id } })).status,
      410,
    );
    assert.equal(
      (await apiJson(daemon.url, "/api/memory/consolidate", { method: "POST", token: TOKEN, body: { compartmentId: GLOBAL_HOLD_CMP } })).status,
      410,
    );
    assert.equal(
      (await apiJson(daemon.url, `/api/memory/consolidate/${holdBatchId}/undo`, { method: "POST", token: TOKEN })).status,
      410,
      "Undo on ShredPending space batch must return 410",
    );
    assert.equal(
      (await apiJson(daemon.url, `/api/memory/consolidate/${globalBatchId}/undo`, { method: "POST", token: TOKEN })).status,
      410,
      "Undo on global batch containing ShredPending global/botInSpace rows must return 410",
    );

    // Seed 1 active long L2 memory in spActive so global consolidation is non-vacuous (summarizes ONLY active, skips all ShredPending!)
    const activeLongMem = (
      await apiJson<{ entry: { id: string; lineageId: string } }>(daemon.url, "/api/memory", {
        method: "POST",
        token: TOKEN,
        body: {
          scope: "space",
          spaceId: spActive.id,
          layer: "L2",
          title: "Active Surviving Consolidation Target",
          content: "Active surviving bakery operations review covering flour supply chain and delivery timing. ".repeat(6),
          evidenceQuote: "active surviving review",
        },
      })
    ).json.entry;

    const globalConsRun = await apiJson<{ summarizedEntryIds: string[]; mergedSurvivorIds: string[]; conflictCandidates: unknown[] }>(
      daemon.url,
      "/api/memory/consolidate",
      {
        method: "POST",
        token: TOKEN,
        body: { budget: { maxItemsPerRun: 20, maxCostUsd: 0.5, dailyCostCapUsd: 1, summaryMinLength: 180 } },
      },
    );
    assert.equal(globalConsRun.status, 200, globalConsRun.raw);
    assert.equal(globalConsRun.json.summarizedEntryIds.length, 1, "Global consolidate must summarize ONLY active entry and exclude ShredPending global & botInSpace entries");
    const summarizedRow = daemon.memoryStore
      .getDatabase()
      .prepare(`SELECT lineage_id, compartment_id, bot_id FROM memory_entries WHERE id = ?`)
      .get(globalConsRun.json.summarizedEntryIds[0]!) as { lineage_id: string; compartment_id: string; bot_id: string | null };
    assert.equal(summarizedRow.lineage_id, activeLongMem.lineageId);
    assert.equal(summarizedRow.compartment_id, spActive.compartmentId);
    assert.equal(summarizedRow.bot_id, null);
    assert.equal(globalConsRun.json.mergedSurvivorIds.length, 0);
    assert.equal(globalConsRun.json.conflictCandidates.length, 0);

    // 4. Memory Archive & Wake on Hold-gated ShredPending memories -> ALL 410!
    for (const mid of [memSpaceHold.id, memGlobalHold.id, memGlobalHold2.id, memBotHoldInSpace.id, memBotHold2.id]) {
      assert.equal(
        (await apiJson(daemon.url, `/api/memory/${mid}/archive`, { method: "POST", token: TOKEN, body: {} })).status,
        410,
        `Archive on ShredPending memory ${mid} must return 410`,
      );
      assert.equal(
        (await apiJson(daemon.url, `/api/memory/${mid}/wake`, { method: "POST", token: TOKEN, body: {} })).status,
        410,
        `Wake on ShredPending memory ${mid} must return 410`,
      );
    }
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

// ============================================================================
// V04W3-13: R3-B3 DELETE /api/memory/:id Purges Conflicts & Undo Snapshots + R3-NB1 Legacy v0.3 Shredded Space 410 Guards
// ============================================================================
test("V04W3-13: R3-B3 DELETE /api/memory/:id purges conflicts & consolidation undo snapshots without resurrection + R3-NB1 v0.3 routes return 410 on ShredPending/shredded Space", async () => {
  const dataDir = makeTempDir("silan-w3-r3b3-");
  const TOKEN = "w3-r3b3-token-000000";
  const clock = makeMutableClock();
  const daemon = await createDaemon({ dataDir, authToken: TOKEN, port: 0, clock });

  try {
    const sp = (
      await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, "/api/spaces", {
        method: "POST",
        token: TOKEN,
        body: { id: "spc_r3b3", name: "R3-B3 Space" },
      })
    ).json.space;
    const bot = (
      await apiJson<{ bot: { id: string; compartmentId: string } }>(daemon.url, "/api/bots", {
        method: "POST",
        token: TOKEN,
        body: { id: "bot_r3b3", name: "ConflictBot", handle: "conflictbot_r3b3", personaPrompt: "Bot" },
      })
    ).json.bot;
    assert.equal(
      (await apiJson(daemon.url, `/api/spaces/${sp.id}/bots`, { method: "POST", token: TOKEN, body: { botId: bot.id } })).status,
      201,
    );

    // --- R3-B3 Part 1: Conflicting botInSpace memories deleted via DELETE /api/memory/:id purge memory_conflict_candidates immediately ---
    const CONFLICT_CANARY = "R3B3_CONFLICT_TOPIC_CANARY_777";
    const c1 = (
      await apiJson<{ entry: { id: string } }>(daemon.url, "/api/memory", {
        method: "POST",
        token: TOKEN,
        body: {
          spaceId: sp.id,
          scope: "botInSpace",
          botId: bot.id,
          layer: "L1",
          title: CONFLICT_CANARY,
          content: "Production cache limit is 100 megabytes and must never be disabled.",
          evidenceQuote: "limit 100MB",
        },
      })
    ).json.entry;
    const c2 = (
      await apiJson<{ entry: { id: string } }>(daemon.url, "/api/memory", {
        method: "POST",
        token: TOKEN,
        body: {
          spaceId: sp.id,
          scope: "botInSpace",
          botId: bot.id,
          layer: "L1",
          title: CONFLICT_CANARY,
          content: "Production cache limit is 500 megabytes and can be freely enabled.",
          evidenceQuote: "limit 500MB",
        },
      })
    ).json.entry;

    const consConflict = await apiJson<{ conflictCandidates: Array<{ id: string }> }>(
      daemon.url,
      "/api/memory/consolidate",
      { method: "POST", token: TOKEN, body: { spaceId: sp.id, budget: { maxItemsPerRun: 20, maxCostUsd: 0.5, dailyCostCapUsd: 1 } } },
    );
    assert.equal(consConflict.status, 200);
    assert.equal(consConflict.json.conflictCandidates.length, 1);

    const preConfApi = await apiJson<{ conflicts: unknown[] }>(daemon.url, `/api/memory/conflicts?spaceId=${sp.id}`, { token: TOKEN });
    assert.equal(preConfApi.json.conflicts.length, 1);

    // DELETE c1 -> memory_conflict_candidates row MUST be physically deleted immediately (not left dismissed)!
    assert.equal((await apiJson(daemon.url, `/api/memory/${c1.id}`, { method: "DELETE", token: TOKEN })).status, 200);
    const dbConflictCnt = (
      daemon.memoryStore
        .getDatabase()
        .prepare(`SELECT COUNT(*) AS cnt FROM memory_conflict_candidates WHERE entry_a_id IN (?, ?) OR entry_b_id IN (?, ?)`)
        .get(c1.id, c2.id, c1.id, c2.id) as { cnt: number }
    ).cnt;
    assert.equal(dbConflictCnt, 0, "DELETE /api/memory/:id must physically delete memory_conflict_candidates rows");

    for (const q of [`?spaceId=${sp.id}`, `?spaceId=${sp.id}&status=dismissed`]) {
      const postConfApi = await apiJson(daemon.url, `/api/memory/conflicts${q}`, { token: TOKEN });
      assert.equal(postConfApi.status, 200);
      assert.equal(postConfApi.raw.includes(CONFLICT_CANARY.toLowerCase()), false);
      assert.equal(postConfApi.raw.includes(CONFLICT_CANARY), false);
    }

    // Defense-in-depth: an orphaned conflict row in DB is hidden by GET /api/memory/conflicts
    daemon.memoryStore
      .getDatabase()
      .prepare(
        `INSERT INTO memory_conflict_candidates(id, compartment_id, space_id, entry_a_id, entry_b_id, topic_key, reason, status, created_at_ms, resolved_at_ms)
         VALUES ('mcf_orphan_r3b3', ?, ?, 'mem_missing_a', ?, 'orphan_topic', 'orphan_reason', 'pending', ?, NULL)`,
      )
      .run(sp.compartmentId, sp.id, c2.id, clock.wallNowMs());
    const orphanList = await apiJson<{ conflicts: Array<{ id: string }> }>(
      daemon.url,
      `/api/memory/conflicts?spaceId=${sp.id}`,
      { token: TOKEN },
    );
    assert.equal(orphanList.json.conflicts.some((c) => c.id === "mcf_orphan_r3b3"), false, "GET /api/memory/conflicts must hide orphaned rows");
    daemon.memoryStore.getDatabase().prepare(`DELETE FROM memory_conflict_candidates WHERE id = 'mcf_orphan_r3b3'`).run();

    // Shred Bot after deleting c1 -> still 0 leaked conflict bytes
    assert.equal((await apiJson(daemon.url, `/api/compartments/${bot.compartmentId}/shred`, { method: "POST", token: TOKEN })).status, 200);

    // --- R3-B3 Part 2: Near-duplicate consolidation undo refuses to resurrect a source lineage deleted via DELETE /api/memory/:id ---
    const DUP_CANARY = "R3B3_NO_RESURRECT_DUP_CANARY_888";
    const d1 = (
      await apiJson<{ entry: { id: string } }>(daemon.url, "/api/memory", {
        method: "POST",
        token: TOKEN,
        body: {
          spaceId: sp.id,
          scope: "space",
          layer: "L1",
          title: "Weekly Oven Calibration",
          content: `Oven thermostat calibration checklist ${DUP_CANARY} runs every Sunday morning.`,
          evidenceQuote: "Sunday calibration",
        },
      })
    ).json.entry;
    const d2 = (
      await apiJson<{ entry: { id: string } }>(daemon.url, "/api/memory", {
        method: "POST",
        token: TOKEN,
        body: {
          spaceId: sp.id,
          scope: "space",
          layer: "L1",
          title: "Weekly Oven Calibration",
          content: `Oven thermostat calibration checklist ${DUP_CANARY} runs every Sunday morning.`,
          evidenceQuote: "Sunday calibration dup",
        },
      })
    ).json.entry;
    assert.ok(d1.id && d2.id);

    const mergeRun = await apiJson<{
      batch: { batchId: string };
      mergedSurvivorIds: string[];
      supersededDuplicateIds: string[];
    }>(daemon.url, "/api/memory/consolidate", {
      method: "POST",
      token: TOKEN,
      body: { spaceId: sp.id, budget: { maxItemsPerRun: 20, maxCostUsd: 0.5, dailyCostCapUsd: 1 } },
    });
    assert.equal(mergeRun.status, 200, mergeRun.raw);
    assert.equal(mergeRun.json.mergedSurvivorIds.length, 1);
    assert.equal(mergeRun.json.supersededDuplicateIds.length, 1);
    const dupIdToDelete = mergeRun.json.supersededDuplicateIds[0]!;
    const mergeBatchId = mergeRun.json.batch.batchId;

    // Delete the superseded duplicate lineage via DELETE /api/memory/:id!
    assert.equal((await apiJson(daemon.url, `/api/memory/${dupIdToDelete}`, { method: "DELETE", token: TOKEN })).status, 200);

    // Undo MUST fail closed (409) and deleted memory MUST stay absent from memory_entries & memory_fts!
    const undoDeleted = await apiJson(daemon.url, `/api/memory/consolidate/${mergeBatchId}/undo`, {
      method: "POST",
      token: TOKEN,
    });
    assert.equal(undoDeleted.status, 409, `Expected 409 refusing to resurrect deleted source memory, got ${undoDeleted.status}: ${undoDeleted.raw}`);
    const cogDb = daemon.memoryStore.getDatabase();
    assert.equal(
      (cogDb.prepare(`SELECT COUNT(*) AS cnt FROM memory_entries WHERE id = ?`).get(dupIdToDelete) as { cnt: number }).cnt,
      0,
    );
    assert.equal(
      (cogDb.prepare(`SELECT COUNT(*) AS cnt FROM memory_fts WHERE entry_id = ?`).get(dupIdToDelete) as { cnt: number }).cnt,
      0,
    );

    // Defense-in-depth: even if a legacy batch_items snapshot survived while a source row was deleted directly in SQLite, undoConsolidationBatch throws ConsolidationBatchError!
    const d3 = (
      await apiJson<{ entry: { id: string } }>(daemon.url, "/api/memory", {
        method: "POST",
        token: TOKEN,
        body: {
          spaceId: sp.id,
          scope: "space",
          layer: "L1",
          title: "Direct Delete Defense Check",
          content: "Direct delete defense payload matching exact duplicate wording for legacy undo test.",
          evidenceQuote: "legacy defense a",
        },
      })
    ).json.entry;
    const d4 = (
      await apiJson<{ entry: { id: string } }>(daemon.url, "/api/memory", {
        method: "POST",
        token: TOKEN,
        body: {
          spaceId: sp.id,
          scope: "space",
          layer: "L1",
          title: "Direct Delete Defense Check",
          content: "Direct delete defense payload matching exact duplicate wording for legacy undo test.",
          evidenceQuote: "legacy defense b",
        },
      })
    ).json.entry;
    assert.ok(d3.id && d4.id);
    const mergeRun2 = await apiJson<{ batch: { batchId: string }; supersededDuplicateIds: string[] }>(
      daemon.url,
      "/api/memory/consolidate",
      { method: "POST", token: TOKEN, body: { spaceId: sp.id, budget: { maxItemsPerRun: 20, maxCostUsd: 0.5, dailyCostCapUsd: 1 } } },
    );
    assert.equal(mergeRun2.status, 200);
    const legacyDupId = mergeRun2.json.supersededDuplicateIds[0]!;
    cogDb.prepare(`DELETE FROM memory_entries WHERE id = ?`).run(legacyDupId);
    assert.throws(
      () => daemon.memoryStore.undoConsolidationBatch(mergeRun2.json.batch.batchId),
      ConsolidationBatchError,
      "undoConsolidationBatchInTx must fail closed when !curPrev",
    );
    assert.equal(
      (cogDb.prepare(`SELECT COUNT(*) AS cnt FROM memory_entries WHERE id = ?`).get(legacyDupId) as { cnt: number }).cnt,
      0,
    );

    // --- R3-NB1: Legacy v0.3 Note GET, Synthesis GET/POST, Tension & Preference-Sample routes return 410 on ShredPending & shredded Space ---
    const spNb1 = (
      await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, "/api/spaces", {
        method: "POST",
        token: TOKEN,
        body: { id: "spc_r3nb1", name: "R3-NB1 Space" },
      })
    ).json.space;

    const noteRes = await apiJson<{ note: { id: string } }>(daemon.url, `/api/spaces/${spNb1.id}/notes`, {
      method: "POST",
      token: TOKEN,
      body: { title: "NB1 Note", markdown: "# Section Alpha\n\nBody text for NB1." },
    });
    assert.equal(noteRes.status, 201);
    const noteId = noteRes.json.note.id;
    const secList = await apiJson<{ sections: Array<{ id: string }> }>(
      daemon.url,
      `/api/spaces/${spNb1.id}/notes/${noteId}/sections`,
      { token: TOKEN },
    );
    assert.equal(secList.status, 200);
    const secId = secList.json.sections[0]!.id;

    const synRes = await apiJson<{ synthesis: { id: string; revision: number; goalAndJudgment: Array<{ id: string; lineHash: string }> } }>(
      daemon.url,
      `/api/spaces/${spNb1.id}/synthesis`,
      {
        method: "POST",
        token: TOKEN,
        body: { sections: { goalAndJudgment: [{ text: "NB1 Goal", evidenceQuote: "NB1 quote" }] } },
      },
    );
    assert.equal(synRes.status, 201);
    const synLine = synRes.json.synthesis.goalAndJudgment[0]!;

    assert.equal(
      (
        await apiJson(daemon.url, `/api/spaces/${spNb1.id}/tensions/extract`, {
          method: "POST",
          token: TOKEN,
          body: {
            candidates: [{ predicate: "privacy_vs_utility", anchor: "NB1_TENSION_CANARY", evidenceQuote: "NB1 tension quote" }],
          },
        })
      ).status,
      201,
    );

    const prefRes = await apiJson<{ sampleSet: { id: string; samples: Array<{ id: string }> } }>(
      daemon.url,
      `/api/spaces/${spNb1.id}/preference-samples`,
      { method: "POST", token: TOKEN, body: { promptContext: "weekly update" } },
    );
    assert.equal(prefRes.status, 201);
    const sampleSetId = prefRes.json.sampleSet.id;
    const chosenSampleId = prefRes.json.sampleSet.samples[0]!.id;

    // Put spNb1 into Hold-gated ShredPending!
    const nb1Rec = await apiJson<{ record: { id: string } }>(daemon.url, `/api/compartments/${spNb1.compartmentId}/records`, {
      method: "POST",
      token: TOKEN,
      body: { plaintext: "nb1-held-record" },
    });
    assert.equal(nb1Rec.status, 201);
    assert.equal(
      (await apiJson(daemon.url, "/api/holds", { method: "POST", token: TOKEN, body: { holdId: "hold_r3nb1", recordId: nb1Rec.json.record.id, holder: "legal:nb1" } })).status,
      201,
    );
    const nb1ShredPend = await apiJson<{ status: string }>(daemon.url, `/api/compartments/${spNb1.compartmentId}/shred`, {
      method: "POST",
      token: TOKEN,
    });
    assert.equal(nb1ShredPend.json.status, "ShredPending");

    const assert410Routes = async (phase: string) => {
      const checks: Array<[string, string, unknown?]> = [
        ["GET", `/api/spaces/${spNb1.id}/notes`],
        ["GET", `/api/spaces/${spNb1.id}/notes/${noteId}`],
        ["GET", `/api/spaces/${spNb1.id}/notes/${noteId}/markdown`],
        ["GET", `/api/spaces/${spNb1.id}/notes/${noteId}/sections`],
        ["GET", `/api/spaces/${spNb1.id}/notes/${noteId}/sections/${secId}`],
        ["GET", `/api/spaces/${spNb1.id}/synthesis`],
        ["POST", `/api/spaces/${spNb1.id}/synthesis`, { sections: { goalAndJudgment: [{ text: "X", evidenceQuote: "X" }] } }],
        [
          "POST",
          `/api/spaces/${spNb1.id}/synthesis/revise`,
          { operations: [{ op: "update", section: "goalAndJudgment", lineId: synLine.id, expectedLineHash: synLine.lineHash, text: "Y" }] },
        ],
        [
          "POST",
          `/api/spaces/${spNb1.id}/synthesis/override`,
          { operations: [{ op: "update", section: "goalAndJudgment", lineId: synLine.id, expectedLineHash: synLine.lineHash, text: "Z" }] },
        ],
        ["GET", `/api/spaces/${spNb1.id}/tensions`],
        ["POST", `/api/spaces/${spNb1.id}/tensions/extract`, { candidates: [{ predicate: "privacy_vs_utility", anchor: "A", evidenceQuote: "Q" }] }],
        ["POST", `/api/spaces/${spNb1.id}/tensions/retrieve`, { predicate: "privacy_vs_utility" }],
        ["POST", "/api/tensions/retrieve", { spaceId: spNb1.id, predicate: "privacy_vs_utility" }],
        ["POST", `/api/spaces/${spNb1.id}/preference-samples`, { promptContext: "blocked" }],
        ["POST", `/api/spaces/${spNb1.id}/preference-samples/choose`, { sampleSetId, chosenSampleId }],
      ];
      for (const [method, urlPath, body] of checks) {
        const res = await apiJson(daemon.url, urlPath, { method, token: TOKEN, ...(body !== undefined ? { body } : {}) });
        assert.equal(res.status, 410, `[${phase}] ${method} ${urlPath} expected 410, got ${res.status}: ${res.raw}`);
      }
    };

    await assert410Routes("ShredPending");
    // Unscoped `/api/notes/:noteId*` routes also return 410 while ShredPending!
    for (const p of [`/api/notes/${noteId}`, `/api/notes/${noteId}/markdown`, `/api/notes/${noteId}/sections`, `/api/notes/${noteId}/sections/${secId}`]) {
      assert.equal((await apiJson(daemon.url, p, { token: TOKEN })).status, 410, `[ShredPending] GET ${p} expected 410`);
    }
    // Cross-space tension retrieve excludes ShredPending space's tension cards!
    const crossTensions = await apiJson<{ hits: Array<{ card: { anchor: string } }> }>(
      daemon.url,
      "/api/tensions/retrieve",
      { method: "POST", token: TOKEN, body: { predicate: "privacy_vs_utility", crossSpace: true, discloseSourceAnchors: true } },
    );
    assert.equal(crossTensions.status, 200);
    assert.equal(crossTensions.raw.includes("NB1_TENSION_CANARY"), false, "Cross-space tension retrieve leaked ShredPending space");

    // Release Hold -> fully Shredded -> all space-scoped v0.3 routes STILL return 410!
    const relNb1 = await apiJson<{ autoShredCompleted: boolean }>(daemon.url, "/api/holds/hold_r3nb1/release", {
      method: "POST",
      token: TOKEN,
      body: {},
    });
    assert.equal(relNb1.status, 200);
    assert.equal(relNb1.json.autoShredCompleted, true);
    await assert410Routes("Shredded");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
