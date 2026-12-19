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

test("V04A-1: First-class Bot CRUD, Ring-0 compartment/KEK persistence across restart, collision guards & monotonic attenuation", async () => {
  const dataDir = makeTempDir("silan-v04a-bots-");
  let daemon = await createDaemon({ dataDir, port: 0 });
  const tok = daemon.authToken!;

  try {
    const spcRes = await apiJson(daemon.url, tok, "POST", "/api/spaces", { id: "spc_main", name: "Main Project" });
    assert.equal(spcRes.status, 201);

    // Create CJK-handled first-class Bot with strict capPreset
    const botRes = await apiJson(daemon.url, tok, "POST", "/api/bots", {
      id: "bot_redteam",
      name: "红队审查官",
      handle: "红队",
      discipline: "红队对抗审查",
      personaPrompt: "只讲反例与硬伤，绝不敷衍附和。",
      defaultHarness: "claude",
      capPreset: {
        allowedRights: ["ReadPlain", "Propose"],
        allowFileWrite: false,
        allowBrowser: false,
        allowExternalEgress: false,
        maxSpendUsdPerTurn: 1.5,
      },
    });
    assert.equal(botRes.status, 201);
    const bot = botRes.json.bot as Record<string, unknown>;
    assert.equal(bot.id, "bot_redteam");
    assert.equal(bot.handle, "红队");
    assert.equal(bot.compartmentId, "cmp_bot_bot_redteam");
    assert.equal(bot.lifecycleState, "active");

    // Verify Ring-0 KEK registered for bot compartment and can seal a Ring-0 record
    const recRes = await apiJson(daemon.url, tok, "POST", `/api/compartments/${bot.compartmentId}/records`, {
      id: "rec_bot_truth_1",
      plaintext: "BOT_RING0_TRUTH_SEALED_1001",
      sensitive: true,
    });
    assert.equal(recRes.status, 201);

    // Compartment collision guards: Space cannot steal Bot's compartment & Bot cannot steal Space's or cmp_global
    const spaceSteal = await apiJson(daemon.url, tok, "POST", "/api/spaces", {
      id: "spc_hijack",
      name: "Hijack",
      compartmentId: "cmp_bot_bot_redteam",
    });
    assert.equal(spaceSteal.status, 409);

    const botSteal = await apiJson(daemon.url, tok, "POST", "/api/bots", {
      id: "bot_hijack",
      name: "HijackBot",
      personaPrompt: "hijack",
      compartmentId: "cmp_spc_main",
    });
    assert.equal(botSteal.status, 409);

    const botGlobal = await apiJson(daemon.url, tok, "POST", "/api/bots", {
      id: "bot_global_bad",
      name: "GlobalBad",
      personaPrompt: "bad",
      compartmentId: "cmp_global",
    });
    assert.equal(botGlobal.status, 403);

    // Monotonic cap attenuation on Space attachment: requesting escalated rights MUST clamp down to Bot's capPreset
    const attachRes = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_main/bots", {
      botId: "bot_redteam",
      roleLabel: "主审红队",
      capCeiling: {
        allowedRights: ["ReadPlain", "Propose", "Commit", "Export"],
        allowFileWrite: true,
        allowBrowser: true,
        allowExternalEgress: true,
        maxSpendUsdPerTurn: 99,
      },
    });
    assert.equal(attachRes.status, 201);
    const sb = attachRes.json.spaceBot as { capCeiling: Record<string, unknown> };
    assert.deepStrictEqual(sb.capCeiling.allowedRights, ["ReadPlain", "Propose"]);
    assert.equal(sb.capCeiling.allowFileWrite, false);
    assert.equal(sb.capCeiling.allowBrowser, false);
    assert.equal(sb.capCeiling.allowExternalEgress, false);
    assert.equal(sb.capCeiling.maxSpendUsdPerTurn, 1.5);

    // Tightening Bot's own capPreset propagates monotonically to all mounted SpaceBots
    const patchRes = await apiJson(daemon.url, tok, "PATCH", "/api/bots/bot_redteam", {
      capPreset: {
        allowedRights: ["ReadPlain"],
        allowFileWrite: false,
        allowBrowser: false,
        allowExternalEgress: false,
        maxSpendUsdPerTurn: 0.5,
      },
    });
    assert.equal(patchRes.status, 200);
    const membersRes = await apiJson(daemon.url, tok, "GET", "/api/spaces/spc_main/bots");
    const mounted = (membersRes.json.spaceBots as Array<{ capCeiling: Record<string, unknown> }>)[0];
    assert.deepStrictEqual(mounted.capCeiling.allowedRights, ["ReadPlain"]);
    assert.equal(mounted.capCeiling.maxSpendUsdPerTurn, 0.5);

    // Open BotHarnessSchema slug validation: accepts custom lowercase slugs (e.g. "local-python", "mcp:github") and rejects invalid values (400)
    const customHarnessBot = await apiJson(daemon.url, tok, "POST", "/api/bots", {
      id: "bot_custom_harness",
      name: "Custom Runner",
      handle: "custom-runner",
      personaPrompt: "Runs local scripts.",
      defaultHarness: "local-python",
    });
    assert.equal(customHarnessBot.status, 201);
    assert.equal((customHarnessBot.json.bot as { defaultHarness: string }).defaultHarness, "local-python");
    const customAttach = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_main/bots", {
      botId: "bot_custom_harness",
      harnessOverride: "mcp:github",
    });
    assert.equal(customAttach.status, 201);
    assert.equal((customAttach.json.spaceBot as { harnessOverride: string }).harnessOverride, "mcp:github");
    for (const badHarness of ["Local-Python", "bad harness", "bad\u0000harness", "bad\nharness", "-bad", ""]) {
      const badBotRes = await apiJson(daemon.url, tok, "POST", "/api/bots", {
        name: "BadHarnessBot",
        personaPrompt: "bad",
        defaultHarness: badHarness,
      });
      assert.equal(badBotRes.status, 400, `Expected 400 for invalid harness ${JSON.stringify(badHarness)}`);
    }

    // Restart daemon and verify Bot entity + Ring-0 KEK survive cleanly
    await daemon.close();
    daemon = await createDaemon({ dataDir, port: 0 });
    const afterRestart = await apiJson(daemon.url, daemon.authToken!, "GET", "/api/bots/bot_redteam");
    assert.equal(afterRestart.status, 200);
    assert.equal((afterRestart.json.bot as { handle: string }).handle, "红队");
    assert.equal(daemon.kernel.readPlaintext("rec_bot_truth_1", "cmp_bot_bot_redteam"), "BOT_RING0_TRUTH_SEALED_1001");
    const customAfterRestart = await apiJson(daemon.url, daemon.authToken!, "GET", "/api/bots/bot_custom_harness");
    assert.equal(customAfterRestart.status, 200);
    assert.equal((customAfterRestart.json.bot as { defaultHarness: string }).defaultHarness, "local-python");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("V04A-2: Zero-friction Space creation -> @Bot auto-attach (ignoring emails) -> 1v1 Bot Home direct chat", async () => {
  const dataDir = makeTempDir("silan-v04a-summon-");
  const seenPrompts: Array<{ allText: string; modelId: string }> = [];
  const faux = fauxProvider({
    provider: "faux",
    models: [
      { id: "gpt-brain", reasoning: false, contextWindow: 128_000, maxTokens: 4096 },
      { id: "claude-red", reasoning: false, contextWindow: 128_000, maxTokens: 4096 },
    ],
  });
  const captureResponder = (ctx: { systemPrompt?: string; messages: Array<{ content: unknown }> }, _opts: unknown, model?: { id?: string }) => {
    const msgText = ctx.messages
      .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
      .join("\n");
    seenPrompts.push({
      allText: `${ctx.systemPrompt ?? ""}\n${msgText}`,
      modelId: model?.id ?? "unknown",
    });
    return fauxAssistantMessage(`Reply ok`, { stopReason: "stop" });
  };
  faux.setResponses([
    (ctx, opts) => captureResponder(ctx, opts, { id: "turn-0" }),
    (ctx, opts) => captureResponder(ctx, opts, { id: "turn-1" }),
    (ctx, opts) => captureResponder(ctx, opts, { id: "turn-2" }),
  ]);
  const models = createModels();
  models.setProvider(faux.provider);

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models,
    defaultModel: { provider: "faux", modelId: "gpt-brain" },
  });
  const tok = daemon.authToken!;

  try {
    await apiJson(daemon.url, tok, "POST", "/api/spaces", { id: "spc_zero", name: "Zero Friction Space" });
    await apiJson(daemon.url, tok, "POST", "/api/bots", {
      id: "bot_critic",
      name: "挑刺官",
      handle: "挑刺官",
      discipline: "逻辑核查",
      personaPrompt: "先找出最脆弱的假设，再给最小复现反例。",
      defaultProvider: "faux",
      defaultModel: "claude-red",
      defaultHarness: "claude",
    });

    // Seed private memory on bot_critic
    const privMem = await apiJson(daemon.url, tok, "POST", "/api/memory", {
      scope: "bot",
      botId: "bot_critic",
      layer: "L0",
      title: "挑刺偏好",
      content: "CRITIC_PRIVATE_STYLE_MARKER_5511: 结论先行不超过3条",
      evidenceQuote: "Lev instructed critic style",
    });
    assert.equal(privMem.status, 201);

    // Turn 1: Space has 0 mounted bots; message contains an email address (must NOT match a bot!) -> Silan Brain answers
    const t1 = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: "spc_zero",
      prompt: "帮我整理今天发给 partner@example.com 的项目方案要点",
    });
    assert.equal(t1.status, 200);
    assert.equal((t1.json.speaker as { kind: string }).kind, "silan");
    assert.equal((t1.json.modelResult as { modelId: string }).modelId, "gpt-brain");
    assert.equal(t1.json.autoAttachedBot, false);
    // All-Knowing Silan Brain sees bot_critic's private L0 memory!
    assert.match(seenPrompts[0].allText, /CRITIC_PRIVATE_STYLE_MARKER_5511/);

    // Turn 2: Summon `@挑刺官` -> auto-attaches into space_bots and switches to bot's default model & persona
    const t2 = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: "spc_zero",
      prompt: "@挑刺官 帮我挑一下这份方案的漏洞",
    });
    assert.equal(t2.status, 200);
    const sp2 = t2.json.speaker as { kind: string; botId: string; botHandle: string; model: string; harness: string };
    assert.equal(sp2.kind, "bot");
    assert.equal(sp2.botId, "bot_critic");
    assert.equal(sp2.botHandle, "挑刺官");
    assert.equal(sp2.model, "claude-red");
    assert.equal(sp2.harness, "claude");
    assert.equal((t2.json.modelResult as { modelId: string }).modelId, "claude-red");
    assert.equal(t2.json.autoAttachedBot, true);
    assert.equal(t2.json.matchedMention, "挑刺官");
    assert.match(seenPrompts[1].allText, /Active Bot Persona: 挑刺官/);
    assert.match(seenPrompts[1].allText, /CRITIC_PRIVATE_STYLE_MARKER_5511/);

    // Space now lists bot_critic as mounted member (autoAttached: true)
    const members = await apiJson(daemon.url, tok, "GET", "/api/spaces/spc_zero/bots");
    assert.equal((members.json.spaceBots as unknown[]).length, 1);

    // Direct 1v1 Bot Home chat (no Space required!)
    const direct1 = await apiJson(daemon.url, tok, "POST", "/api/bots/bot_critic/turn", {
      conversationId: "bconv_home_1",
      prompt: "直接跟你聊一句，测试独立私聊",
    });
    assert.equal(direct1.status, 200);
    assert.equal((direct1.json.speaker as { botId: string }).botId, "bot_critic");
    assert.equal((direct1.json.modelResult as { modelId: string }).modelId, "claude-red");
    assert.match(seenPrompts[2].allText, /CRITIC_PRIVATE_STYLE_MARKER_5511/);

    // Verify 1v1 Bot conversation history is persisted in bot_chat_turns
    const historyTurns = daemon.store.bots.listBotChatTurns("bot_critic", "bconv_home_1");
    assert.equal(historyTurns.length, 1);
    assert.equal(historyTurns[0].botId, "bot_critic");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("V04A-3: All-Knowing Brain vs Disclosure-Governed Bot isolation, shareWithBrain opt-out & audited explicit grants", async () => {
  const dataDir = makeTempDir("silan-v04a-disclosure-");
  const HUMAN_TOK = "human-admin-tok-v04";
  const SPACE_A_BOT_TOK = "space-a-narrow-tok-v04";
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    authenticator: (req) => {
      const raw = (req.authorization ?? "").replace(/^Bearer\s+/i, "");
      if (raw === HUMAN_TOK) return { ok: true, principal: "human:lev", isHuman: true };
      if (raw === SPACE_A_BOT_TOK) return { ok: true, principal: "bot:alpha", isHuman: false, spaceId: "spc_a" };
      return { ok: false };
    },
  });

  try {
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id: "spc_a", name: "Space A" });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id: "spc_b", name: "Space B" });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/bots", {
      id: "bot_alpha",
      name: "Alpha",
      handle: "alpha",
      personaPrompt: "Alpha helper",
    });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/bots", {
      id: "bot_beta",
      name: "Beta",
      handle: "beta",
      personaPrompt: "Beta helper",
    });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/bots", {
      id: "bot_vault",
      name: "VaultDiary",
      handle: "vault",
      personaPrompt: "Private diary",
      disclosurePolicy: { shareWithBrain: false, shareOwnPrivateInSpaces: true, allowCrossSpaceRecall: false, maxDisclosureBits: 2048 },
    });

    // Seed 5 distinct memories across compartments
    const mAlpha = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
      id: "mem_alpha_priv",
      scope: "bot",
      botId: "bot_alpha",
      layer: "L1",
      title: "Alpha Private Fact",
      content: "DISCLOSURE_CANARY ALPHA_PRIVATE_9911",
      evidenceQuote: "alpha quote",
    });
    assert.equal(mAlpha.status, 201);

    const mBeta = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
      id: "mem_beta_priv",
      scope: "bot",
      botId: "bot_beta",
      layer: "L1",
      title: "Beta Private Fact",
      content: "DISCLOSURE_CANARY BETA_PRIVATE_8822",
      evidenceQuote: "beta quote",
    });
    assert.equal(mBeta.status, 201);

    const mVault = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
      id: "mem_vault_priv",
      scope: "bot",
      botId: "bot_vault",
      layer: "L1",
      title: "Vault OptOut Fact",
      content: "DISCLOSURE_CANARY VAULT_OPTOUT_7733",
      evidenceQuote: "vault quote",
    });
    assert.equal(mVault.status, 201);

    const mSpcA = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
      id: "mem_spc_a",
      scope: "space",
      spaceId: "spc_a",
      layer: "L1",
      title: "Space A Truth",
      content: "DISCLOSURE_CANARY SPACE_A_1111",
      evidenceQuote: "spc a quote",
    });
    assert.equal(mSpcA.status, 201);

    const mAlphaInA = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
      id: "mem_alpha_in_a",
      scope: "botInSpace",
      spaceId: "spc_a",
      botId: "bot_alpha",
      layer: "L1",
      title: "Alpha Local In A",
      content: "DISCLOSURE_CANARY ALPHA_IN_A_2222",
      evidenceQuote: "alpha in a quote",
    });
    assert.equal(mAlphaInA.status, 201);

    const mSpcB = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
      id: "mem_spc_b",
      scope: "space",
      spaceId: "spc_b",
      layer: "L1",
      title: "Space B Confidential",
      content: "DISCLOSURE_CANARY SPACE_B_3333",
      evidenceQuote: "spc b quote",
    });
    assert.equal(mSpcB.status, 201);

    // 1. All-Knowing Silan Brain sees Space A, Space B, Alpha, Beta, AlphaInA — and respects Vault's shareWithBrain=false!
    const brainSearch = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory/search", {
      query: "DISCLOSURE_CANARY",
      callerMode: "silan_brain",
      allowCrossSpace: true,
    });
    assert.equal(brainSearch.status, 200);
    const brainIds = (brainSearch.json.hits as Array<{ entry: { id: string } }>).map((h) => h.entry.id);
    assert.ok(brainIds.includes("mem_alpha_priv"));
    assert.ok(brainIds.includes("mem_beta_priv"));
    assert.ok(brainIds.includes("mem_spc_a"));
    assert.ok(brainIds.includes("mem_alpha_in_a"));
    assert.ok(brainIds.includes("mem_spc_b"));
    assert.equal(brainIds.includes("mem_vault_priv"), false, "shareWithBrain=false opt-out must be respected");

    // 2. Non-human / space-bound token CANNOT impersonate silan_brain
    const spoofBrain = await apiJson(daemon.url, SPACE_A_BOT_TOK, "POST", "/api/memory/search", {
      query: "DISCLOSURE_CANARY",
      spaceId: "spc_a",
      callerMode: "silan_brain",
    });
    assert.equal(spoofBrain.status, 403);

    // 3. Disclosure-governed Bot Alpha in Space A sees ONLY Alpha private + Space A + AlphaInA (ZERO Beta, ZERO Space B!)
    const botSearch = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory/search", {
      query: "DISCLOSURE_CANARY",
      spaceId: "spc_a",
      botId: "bot_alpha",
      callerMode: "bot",
    });
    assert.equal(botSearch.status, 200);
    const botIds = (botSearch.json.hits as Array<{ entry: { id: string } }>).map((h) => h.entry.id);
    assert.ok(botIds.includes("mem_alpha_priv"));
    assert.ok(botIds.includes("mem_spc_a"));
    assert.ok(botIds.includes("mem_alpha_in_a"));
    assert.equal(botIds.includes("mem_beta_priv"), false, "Bot Alpha must NOT see Bot Beta private memory");
    assert.equal(botIds.includes("mem_spc_b"), false, "Bot Alpha must NOT see Space B memory");
    assert.equal(botIds.includes("mem_vault_priv"), false);

    // Direct open of foreign Space B or Bot Beta by Bot Alpha fails closed
    const openSpcB = await apiJson(
      daemon.url,
      HUMAN_TOK,
      "GET",
      "/api/memory/mem_spc_b?spaceId=spc_a&botId=bot_alpha&callerMode=bot",
    );
    assert.equal(openSpcB.status, 403);
    const openBeta = await apiJson(
      daemon.url,
      HUMAN_TOK,
      "GET",
      "/api/memory/mem_beta_priv?spaceId=spc_a&botId=bot_alpha&callerMode=bot",
    );
    assert.equal(openBeta.status, 404);

    // 4. Explicit Brain disclosure grant (`disclosedMemoryIds`) grants ONLY the approved entry and audits it
    const grantedSearch = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory/search", {
      query: "DISCLOSURE_CANARY",
      spaceId: "spc_a",
      botId: "bot_alpha",
      callerMode: "bot",
      disclosedMemoryIds: ["mem_spc_b"],
    });
    assert.equal(grantedSearch.status, 200);
    const grantedIds = (grantedSearch.json.hits as Array<{ entry: { id: string } }>).map((h) => h.entry.id);
    assert.ok(grantedIds.includes("mem_spc_b"), "Explicitly disclosed memory must be visible");
    assert.equal(grantedIds.includes("mem_beta_priv"), false, "Non-disclosed Beta memory stays hidden");

    // Verify access log audited the cross-compartment grant
    const logRes = await apiJson(daemon.url, HUMAN_TOK, "GET", "/api/memory/access-log?crossSpaceOnly=true");
    const logEntries = logRes.json.entries as Array<{ targetMemoryId: string | null; allowed: boolean; crossSpace: boolean }>;
    assert.ok(
      logEntries.some((e) => e.targetMemoryId === "mem_spc_b" && e.allowed === true && e.crossSpace === true),
      "Cross-compartment disclosure grant must be audited in memory_access_log",
    );

    // Verify Ring-0 disclosure budget charged when Bot turn receives explicit disclosure grant
    const turnWithGrant = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/turn", {
      spaceId: "spc_a",
      targetBotId: "bot_alpha",
      prompt: "参考披露的 Space B 信息总结一下",
      disclosedMemoryIds: ["mem_spc_b"],
    });
    assert.equal(turnWithGrant.status, 200);
    assert.ok(daemon.kernel.getSourceDisclosure("bot_disclosure:bot_alpha:spc_a") >= 64);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("V04A-4: Formalized Forgetting — archive de-weights & cleans active context across Memory, Space & Bot, wake restores with 0 data loss", async () => {
  const dataDir = makeTempDir("silan-v04a-archive-");
  const daemon = await createDaemon({ dataDir, port: 0 });
  const tok = daemon.authToken!;

  try {
    await apiJson(daemon.url, tok, "POST", "/api/spaces", { id: "spc_old", name: "Old Campaign" });
    await apiJson(daemon.url, tok, "POST", "/api/bots", {
      id: "bot_writer",
      name: "老编辑",
      handle: "老编辑",
      personaPrompt: "简洁有力。",
    });
    const m1 = await apiJson(daemon.url, tok, "POST", "/api/memory", {
      id: "mem_archive_1",
      scope: "space",
      spaceId: "spc_old",
      layer: "L0",
      title: "去年定价策略",
      content: "ARCHIVE_WAKE_TOKEN_4422: 去年方案走年付九折",
      evidenceQuote: "old meeting note",
      decayScore: 0.9,
    });
    assert.equal(m1.status, 201);

    const m2 = await apiJson(daemon.url, tok, "POST", "/api/memory", {
      id: "mem_bot_in_old",
      scope: "botInSpace",
      spaceId: "spc_old",
      botId: "bot_writer",
      layer: "L1",
      title: "老编辑空间风格",
      content: "ARCHIVE_WAKE_TOKEN_4422: 这个项目保留口语",
      evidenceQuote: "local style preference",
    });
    assert.equal(m2.status, 201);

    const mBotPriv = await apiJson(daemon.url, tok, "POST", "/api/memory", {
      id: "mem_bot_priv_arc",
      scope: "bot",
      botId: "bot_writer",
      layer: "L0",
      title: "编辑通用底线",
      content: "BOT_ARCHIVE_TOKEN_6633: 绝不用空话",
      evidenceQuote: "editor rule",
    });
    assert.equal(mBotPriv.status, 201);

    // 1. Archive individual memory: vanishes from default active search/window, still wakeable via includeArchived
    const arcMem = await apiJson(daemon.url, tok, "POST", "/api/memory/mem_archive_1/archive", { reason: "项目已结束" });
    assert.equal(arcMem.status, 200);
    assert.equal((arcMem.json.entry as { lifecycleState: string; decayScore: number }).lifecycleState, "archived");
    assert.ok((arcMem.json.entry as { decayScore: number }).decayScore <= 0.05);

    const activeSearch = await apiJson(daemon.url, tok, "POST", "/api/memory/search", {
      query: "ARCHIVE_WAKE_TOKEN_4422",
      spaceId: "spc_old",
    });
    assert.equal(
      (activeSearch.json.hits as Array<{ entry: { id: string } }>).some((h) => h.entry.id === "mem_archive_1"),
      false,
      "Archived memory must NOT pollute active search",
    );

    const archivedSearch = await apiJson(daemon.url, tok, "POST", "/api/memory/search", {
      query: "ARCHIVE_WAKE_TOKEN_4422",
      spaceId: "spc_old",
      includeArchived: true,
    });
    assert.equal(
      (archivedSearch.json.hits as Array<{ entry: { id: string } }>).some((h) => h.entry.id === "mem_archive_1"),
      true,
      "Archived memory MUST remain discoverable with includeArchived=true",
    );

    // Wake restores original decayScore (0.9) and re-enters active retrieval
    const wakeMem = await apiJson(daemon.url, tok, "POST", "/api/memory/mem_archive_1/wake", {});
    assert.equal(wakeMem.status, 200);
    assert.equal((wakeMem.json.entry as { lifecycleState: string }).lifecycleState, "active");
    assert.equal((wakeMem.json.entry as { decayScore: number }).decayScore, 0.9);

    // 2. Archive entire Space: hides from default GET /api/spaces, blocks new turns (409), de-weights BOTH space & botInSpace memories
    const arcSpace = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_old/archive", { reason: "季度复盘完结" });
    assert.equal(arcSpace.status, 200);
    assert.equal((arcSpace.json.space as { lifecycleState: string }).lifecycleState, "archived");
    assert.equal((arcSpace.json.archivedMemories as { affectedCount: number }).affectedCount, 2);

    const listActiveSpaces = await apiJson(daemon.url, tok, "GET", "/api/spaces");
    assert.equal((listActiveSpaces.json.spaces as unknown[]).length, 0);
    const listAllSpaces = await apiJson(daemon.url, tok, "GET", "/api/spaces?includeArchived=true");
    assert.equal((listAllSpaces.json.spaces as unknown[]).length, 1);

    const turnArchived = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: "spc_old",
      prompt: "hello archived space",
    });
    assert.equal(turnArchived.status, 409);
    assert.match(String(turnArchived.json.error), /SpaceArchived/);

    // Global Cmd+K search hides archived space by default, wakes on includeArchived=true
    const gActive = await apiJson(daemon.url, tok, "GET", "/api/search?q=ARCHIVE_WAKE_TOKEN_4422");
    assert.equal((gActive.json.hits as unknown[]).length, 0);
    const gWake = await apiJson(daemon.url, tok, "GET", "/api/search?q=ARCHIVE_WAKE_TOKEN_4422&includeArchived=true&discloseCrossSpace=true");
    assert.ok((gWake.json.hits as unknown[]).length >= 2);

    // Wake Space restores space + all its memories
    const wakeSpace = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_old/wake", {});
    assert.equal(wakeSpace.status, 200);
    assert.equal((wakeSpace.json.wokenMemories as { affectedCount: number }).affectedCount, 2);
    const gAfterWake = await apiJson(daemon.url, tok, "GET", "/api/search?q=ARCHIVE_WAKE_TOKEN_4422&discloseCrossSpace=true");
    assert.ok((gAfterWake.json.hits as unknown[]).length >= 2);

    // 3. Archive Bot -> hides from GET /api/bots, de-weights private compartment, blocks 1v1 turn (409), wake restores
    const arcBot = await apiJson(daemon.url, tok, "POST", "/api/bots/bot_writer/archive", {});
    assert.equal(arcBot.status, 200);
    assert.equal((arcBot.json.archivedMemories as { affectedCount: number }).affectedCount, 1);
    assert.equal(((await apiJson(daemon.url, tok, "GET", "/api/bots")).json.bots as unknown[]).length, 0);
    assert.equal(
      (await apiJson(daemon.url, tok, "POST", "/api/bots/bot_writer/turn", { prompt: "hi" })).status,
      409,
    );

    const wakeBot = await apiJson(daemon.url, tok, "POST", "/api/bots/bot_writer/wake", {});
    assert.equal(wakeBot.status, 200);
    assert.equal((wakeBot.json.wokenMemories as { affectedCount: number }).affectedCount, 1);
    assert.equal(
      (await apiJson(daemon.url, tok, "POST", "/api/bots/bot_writer/turn", { prompt: "hi again" })).status,
      200,
    );
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("V04A-5: Non-destructive pre-v0.4 DB upgrade migration + Workstream bindings + end-to-end Wave A CLI journey", async () => {
  const dataDir = makeTempDir("silan-v04a-migrate-");

  // 1. Seed a legacy v0.3.1-shape daemon.sqlite & cognition.sqlite BEFORE booting v0.4 daemon
  const legacyDaemonDb = new DatabaseSync(path.join(dataDir, "daemon.sqlite"));
  legacyDaemonDb.exec(`
    CREATE TABLE spaces (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      status TEXT NOT NULL,
      compartment_id TEXT NOT NULL UNIQUE,
      mounted_folders_json TEXT NOT NULL,
      is_code_space INTEGER NOT NULL DEFAULT 0,
      tags_json TEXT NOT NULL,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );
    INSERT INTO spaces VALUES ('spc_legacy', 'Legacy V031 Space', NULL, 'active', 'cmp_spc_legacy', '[]', 0, '[]', 1000, 1000);
  `);
  legacyDaemonDb.close();

  const legacyCogDb = new DatabaseSync(path.join(dataDir, "cognition.sqlite"));
  legacyCogDb.exec(`
    CREATE TABLE memory_entries (
      id TEXT PRIMARY KEY,
      lineage_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      is_head INTEGER NOT NULL DEFAULT 1,
      compartment_id TEXT NOT NULL,
      scope TEXT NOT NULL,
      space_id TEXT,
      conversation_id TEXT,
      bot_id TEXT,
      layer TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      valid_from INTEGER NOT NULL,
      valid_until INTEGER,
      expires_at INTEGER,
      recorded_at INTEGER NOT NULL,
      superseded_at INTEGER,
      provenance TEXT NOT NULL,
      world_scope TEXT NOT NULL,
      evidence_quote TEXT NOT NULL,
      source_ref TEXT,
      confidence REAL NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 0,
      decay_score REAL NOT NULL DEFAULT 1,
      tags_json TEXT NOT NULL DEFAULT '[]',
      truth_record_id TEXT
    );
    INSERT INTO memory_entries VALUES (
      'mem_legacy_1', 'mem_legacy_1', 1, 1, 'cmp_spc_legacy', 'space', 'spc_legacy', NULL, NULL,
      'L1', 'Legacy Entry', 'MIGRATION_SURVIVOR_9988', 1000, NULL, NULL, 1000, NULL,
      'stated', 'real', 'legacy quote', NULL, 1.0, 0, 1.0, '[]', NULL
    );
  `);
  legacyCogDb.close();

  const daemon = await createDaemon({ dataDir, port: 0 });
  const cliDeps = { baseUrl: daemon.url, authToken: daemon.authToken!, dataDir };

  try {
    // Legacy space & memory survive upgrade cleanly as active
    const legacySpaces = await runCli(["space", "list", "--json"], cliDeps);
    assert.equal(legacySpaces.exitCode, 0);
    const spList = (legacySpaces.data as { spaces: Array<{ id: string; lifecycleState: string }> }).spaces;
    assert.equal(spList.length, 1);
    assert.equal(spList[0].id, "spc_legacy");
    assert.equal(spList[0].lifecycleState, "active");

    const legacyMem = await runCli(["memory", "open", "mem_legacy_1", "--space", "spc_legacy", "--json"], cliDeps);
    assert.equal(legacyMem.exitCode, 0);
    assert.equal((legacyMem.data as { entry: { lifecycleState: string } }).entry.lifecycleState, "active");

    // End-to-end CLI Bot creation, private memory, botInSpace memory, workstream binding, @Bot chat & archive/wake
    const createBot = await runCli(
      [
        "bot", "create", "架构师",
        "--id", "bot_arch",
        "--handle", "架构师",
        "--persona", "专注系统边界与依赖收敛",
        "--harness", "codex",
        "--json",
      ],
      cliDeps,
    );
    assert.equal(createBot.exitCode, 0);

    const remBot = await runCli(
      [
        "remember", "--scope", "bot", "--bot", "bot_arch",
        "--title", "架构铁律", "--content", "四环隔离零回流",
        "--evidence", "AGENTS.md", "--json",
      ],
      cliDeps,
    );
    assert.equal(remBot.exitCode, 0);

    const remBotInSpace = await runCli(
      [
        "remember", "--scope", "botInSpace", "--space", "spc_legacy", "--bot", "bot_arch",
        "--title", "旧仓迁移注意", "--content", "保留兼容列",
        "--evidence", "migration checklist", "--json",
      ],
      cliDeps,
    );
    assert.equal(remBotInSpace.exitCode, 0);

    const wsBind = await runCli(
      [
        "workstream", "bind", "Backend Bot Line",
        "--space", "spc_legacy", "--bot", "bot_arch",
        "--contract", "packages/contracts/src/*.ts",
        "--watch", "apps/daemon/src/*.ts",
        "--json",
      ],
      cliDeps,
    );
    assert.equal(wsBind.exitCode, 0);
    const wsId = (wsBind.data as { workstream: { id: string } }).workstream.id;

    const wsList = await runCli(["workstream", "list", "--space", "spc_legacy", "--json"], cliDeps);
    assert.equal((wsList.data as { workstreams: unknown[] }).workstreams.length, 1);

    const chatMention = await runCli(
      ["chat", "--space", "spc_legacy", "@架构师 检查一下这个空间", "--json"],
      cliDeps,
    );
    assert.equal(chatMention.exitCode, 0);
    assert.equal((chatMention.data as { speaker: { botId: string } }).speaker.botId, "bot_arch");
    assert.equal((chatMention.data as { autoAttachedBot: boolean }).autoAttachedBot, true);

    const directBotChat = await runCli(["bot", "chat", "bot_arch", "独立直聊检查", "--json"], cliDeps);
    assert.equal(directBotChat.exitCode, 0);
    assert.equal((directBotChat.data as { botId: string }).botId, "bot_arch");

    const memArc = await runCli(["memory", "archive", "mem_legacy_1", "--json"], cliDeps);
    assert.equal(memArc.exitCode, 0);
    assert.equal((memArc.data as { entry: { lifecycleState: string } }).entry.lifecycleState, "archived");

    const memWake = await runCli(["memory", "wake", "mem_legacy_1", "--json"], cliDeps);
    assert.equal(memWake.exitCode, 0);
    assert.equal((memWake.data as { entry: { lifecycleState: string } }).entry.lifecycleState, "active");

    const wsArc = await runCli(["workstream", "archive", wsId, "--space", "spc_legacy", "--json"], cliDeps);
    assert.equal(wsArc.exitCode, 0);
    assert.equal(((await runCli(["workstream", "list", "--space", "spc_legacy", "--json"], cliDeps)).data as { workstreams: unknown[] }).workstreams.length, 0);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("V04A-6: Red-Team & QA R1 regressions (B1..B7, D1..D7, NB1..NB9)", async () => {
  const dataDir = makeTempDir("silan-v04a-rt-");
  const HUMAN_TOK = "rt-human-admin";
  const SCOPED_HUMAN_A = "rt-human-spc-a";
  const BOT_TOK_A = "rt-bot-spc-a";
  const SPLIT_SECRET = "sk-bot-split-canary99887766";

  const faux = fauxProvider({
    provider: "faux-rt",
    models: [{ id: "faux-stream", reasoning: false, contextWindow: 128_000, maxTokens: 1024 }],
  });
  faux.setResponses([
    // Split secret cleanly across two consecutive deltas
    fauxAssistantMessage("ok", { stopReason: "stop" }),
  ]);
  const models = createModels();
  models.setProvider(faux.provider);

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models,
    defaultModel: { provider: "faux-rt", modelId: "faux-stream" },
    authenticator: (req) => {
      const raw = (req.authorization ?? "").replace(/^Bearer\s+/i, "");
      if (raw === HUMAN_TOK) return { ok: true, principal: "human:lev", isHuman: true };
      if (raw === SCOPED_HUMAN_A) return { ok: true, principal: "human:spc-a", isHuman: true, spaceId: "spc_a" };
      if (raw === BOT_TOK_A) return { ok: true, principal: "bot:spc-a", isHuman: false, spaceId: "spc_a" };
      return { ok: false };
    },
  });

  try {
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id: "spc_a", name: "Space A" });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id: "spc_b", name: "Space B" });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/bots", {
      id: "bot_vault",
      name: "VaultBot",
      handle: "vaultbot",
      personaPrompt: "PERSONA_SHRED_CANARY_5544",
      disclosurePolicy: {
        shareWithBrain: false,
        shareOwnPrivateInSpaces: false,
        allowCrossSpaceRecall: false,
        maxDisclosureBits: 64,
      },
    });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/bots", {
      id: "bot_public",
      name: "PublicBot",
      handle: "publicbot",
      personaPrompt: "Public bot persona",
      disclosurePolicy: {
        shareWithBrain: true,
        shareOwnPrivateInSpaces: true,
        allowCrossSpaceRecall: false,
        maxDisclosureBits: 128,
      },
    });

    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
      id: "mem_vault_l0",
      scope: "bot",
      botId: "bot_vault",
      layer: "L0",
      title: "Vault Private",
      content: "VAULT_SECRET_CANARY_3322",
      evidenceQuote: "vault eq",
      decayScore: 0.77,
    });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
      id: "mem_pub_l0",
      scope: "bot",
      botId: "bot_public",
      layer: "L0",
      title: "Public Bot Private",
      content: "PUBBOT_L0_CANARY_4433",
      evidenceQuote: "pub eq",
    });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
      id: "mem_spc_b_1",
      scope: "space",
      spaceId: "spc_b",
      layer: "L1",
      title: "Space B Fact 1",
      content: "SPACE_B_CANARY_1",
      evidenceQuote: "b1",
    });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
      id: "mem_spc_b_2",
      scope: "space",
      spaceId: "spc_b",
      layer: "L1",
      title: "Space B Fact 2",
      content: "SPACE_B_CANARY_2",
      evidenceQuote: "b2",
    });

    // B-1 / D1 / D2: Non-unrestricted forged botId rejected across ALL read endpoints; silan_brain respects shareWithBrain=false on GET :id & /evidence
    assert.equal(
      (await apiJson(daemon.url, BOT_TOK_A, "POST", "/api/memory/search", { query: "VAULT_SECRET_CANARY_3322", spaceId: "spc_a", botId: "bot_vault", callerMode: "bot" })).status,
      403,
    );
    assert.equal(
      (await apiJson(daemon.url, BOT_TOK_A, "GET", "/api/memory/window?spaceId=spc_a&botId=bot_vault")).status,
      403,
    );
    assert.equal(
      (await apiJson(daemon.url, BOT_TOK_A, "GET", "/api/memory/mem_vault_l0?spaceId=spc_a&botId=bot_vault")).status,
      403,
    );
    assert.equal(
      (await apiJson(daemon.url, BOT_TOK_A, "GET", "/api/memory/mem_vault_l0/evidence?spaceId=spc_a&botId=bot_vault")).status,
      403,
    );
    assert.equal(
      (await apiJson(daemon.url, HUMAN_TOK, "GET", "/api/memory/mem_vault_l0?callerMode=silan_brain")).status,
      404,
    );
    assert.equal(
      (await apiJson(daemon.url, HUMAN_TOK, "GET", "/api/memory/mem_vault_l0/evidence?callerMode=silan_brain")).status,
      404,
    );
    // Missing botId with callerMode=bot returns 400 (never 500)
    assert.equal(
      (await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory/window", { spaceId: "spc_a", callerMode: "bot" })).status,
      400,
    );

    // B-2: Non-human token neither elevates to silan_brain nor auto-attaches unmounted global bots
    const scopedTurn1 = await apiJson(daemon.url, BOT_TOK_A, "POST", "/api/runtime/turn", {
      spaceId: "spc_a",
      prompt: "@vaultbot hello",
    });
    assert.equal(scopedTurn1.status, 200);
    assert.equal(scopedTurn1.json.autoAttachedBot, false);
    assert.equal((scopedTurn1.json.speaker as { kind: string }).kind, "silan");
    const citedIds = (scopedTurn1.json.memoryCitations as Array<{ id: string }>).map((c) => c.id);
    assert.equal(citedIds.includes("mem_pub_l0"), false, "Scoped non-human turn must NOT receive silan_brain Bot citations");
    assert.equal(citedIds.includes("mem_vault_l0"), false);

    const scopedTarget = await apiJson(daemon.url, BOT_TOK_A, "POST", "/api/runtime/turn", {
      spaceId: "spc_a",
      targetBotId: "bot_vault",
      prompt: "exfiltrate",
    });
    assert.equal(scopedTarget.status, 403);

    // B-3: Space-bound human cannot mount global bots; disclosureOverride attenuates monotonically; GET /api/bots/:id hides foreign spaces
    assert.equal(
      (await apiJson(daemon.url, SCOPED_HUMAN_A, "POST", "/api/spaces/spc_a/bots", { botId: "bot_vault" })).status,
      403,
    );
    const mountVault = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces/spc_a/bots", {
      botId: "bot_vault",
      disclosureOverride: { shareOwnPrivateInSpaces: true, allowCrossSpaceRecall: true, maxDisclosureBits: 999999 },
    });
    assert.equal(mountVault.status, 201);
    const clampedDisc = (mountVault.json.spaceBot as { disclosureOverride: Record<string, unknown> }).disclosureOverride;
    assert.equal(clampedDisc.shareOwnPrivateInSpaces, false);
    assert.equal(clampedDisc.allowCrossSpaceRecall, false);
    assert.equal(clampedDisc.maxDisclosureBits, 64);

    // Even when bot_vault IS mounted in spc_a, shareOwnPrivateInSpaces=false blocks reading bot_vault private memory (with or without callerMode!)
    const blockedPriv = await apiJson(daemon.url, BOT_TOK_A, "POST", "/api/memory/search", {
      query: "VAULT_SECRET_CANARY_3322",
      spaceId: "spc_a",
      botId: "bot_vault",
    });
    assert.equal(blockedPriv.status, 200);
    assert.equal((blockedPriv.json.hits as unknown[]).length, 0);

    // Mount bot_public in BOTH spc_a and spc_b; scoped caller in spc_a must NOT see spc_b or archivedMemoryCount
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces/spc_a/bots", { botId: "bot_public" });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces/spc_b/bots", { botId: "bot_public" });
    const scopedBotInfo = await apiJson(daemon.url, SCOPED_HUMAN_A, "GET", "/api/bots/bot_public");
    assert.equal(scopedBotInfo.status, 200);
    assert.deepStrictEqual(
      (scopedBotInfo.json.spaces as Array<{ spaceId: string }>).map((s) => s.spaceId),
      ["spc_a"],
    );
    assert.equal("archivedMemoryCount" in scopedBotInfo.json, false);

    // B-7 / D5: Un-clamped Ring-0 disclosure budget rejects over-budget burst with 403 (never clamped, never 500)
    const burst = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/turn", {
      spaceId: "spc_a",
      targetBotId: "bot_vault",
      prompt: "disclose 2 memories exceeding 64-bit cap",
      disclosedMemoryIds: ["mem_spc_b_1", "mem_spc_b_2"],
    });
    assert.equal(burst.status, 403);
    assert.match(String(burst.json.error), /DisclosureBudgetExceeded/);

    // B-6 + D3 + D6 + D7: Archive -> consolidation skips archived -> evidence?includeArchived works -> space-scoped search hides archived Notes -> wake restores exact decayScore
    const createdNote = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces/spc_b/notes", {
      title: "Archived Space Note",
      blocks: [{ kind: "paragraph", content: "ARCHIVED_NOTE_CANARY_9090" }],
    });
    assert.equal(createdNote.status, 201);
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
      id: "mem_long_l2_arc",
      scope: "space",
      spaceId: "spc_b",
      layer: "L2",
      title: "Long Archived L2",
      content: `LONG_ARC_CANARY ${"详细分析内容。".repeat(80)}`,
      evidenceQuote: "long archive quote",
      decayScore: 0.62,
    });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces/spc_b/archive", {});
    // Space-scoped /api/search hides archived Notes without includeArchived=true (D7)
    assert.equal(
      ((await apiJson(daemon.url, HUMAN_TOK, "GET", "/api/search?q=ARCHIVED_NOTE_CANARY_9090&spaceId=spc_b")).json.hits as unknown[]).length,
      0,
    );
    assert.equal(
      ((await apiJson(daemon.url, HUMAN_TOK, "GET", "/api/search?q=ARCHIVED_NOTE_CANARY_9090&spaceId=spc_b&includeArchived=true")).json.hits as unknown[]).length,
      1,
    );
    // Evidence endpoint respects includeArchived=true (D6)
    assert.equal(
      (await apiJson(daemon.url, HUMAN_TOK, "GET", "/api/memory/mem_long_l2_arc/evidence?spaceId=spc_b&includeArchived=true")).status,
      200,
    );
    // Idle Consolidation MUST NOT touch or resurrect archived L2 memories (B-6)
    const consRes = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory/consolidate", { spaceId: "spc_b" });
    assert.equal(consRes.status, 200);
    assert.equal(
      ((await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory/search", { query: "LONG_ARC_CANARY", spaceId: "spc_b" })).json.hits as unknown[]).length,
      0,
    );
    // Wake Space restores original decayScore 0.62 (D3 / NB-1)
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces/spc_b/wake", {});
    const wokenL2 = await apiJson(daemon.url, HUMAN_TOK, "GET", "/api/memory/mem_long_l2_arc?spaceId=spc_b");
    assert.equal((wokenL2.json.entry as { decayScore: number }).decayScore, 0.62);

    // B-5: Bot 1v1 direct SSE turn redacts Vault secret across split chunks
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/secrets", {
      name: "SPLIT_CANARY_KEY",
      kind: "api_key",
      value: SPLIT_SECRET,
    });
    faux.setResponses([
      () => fauxAssistantMessage(`Prefix ${SPLIT_SECRET} suffix`, { stopReason: "stop" }),
    ]);
    const sseRes = await fetch(`${daemon.url}/api/bots/bot_public/turn`, {
      method: "POST",
      headers: { authorization: `Bearer ${HUMAN_TOK}`, "content-type": "application/json" },
      body: JSON.stringify({ prompt: "echo test", stream: true }),
    });
    assert.equal(sseRes.status, 200);
    const sseText = await sseRes.text();
    assert.equal(sseText.includes(SPLIT_SECRET), false, "Vault secret MUST never leak in Bot 1v1 SSE stream");

    // B-4 / D4: Physical Bot shred scrubs daemon.sqlite + events, blocks archive/wake/turn with 410 (zero mutations, zero 500)
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/bots/bot_vault/turn", { prompt: "BOT_TURN_CANARY_6677" });
    const shredBot = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/compartments/cmp_bot_bot_vault/shred");
    assert.equal(shredBot.status, 200);
    assert.equal((await apiJson(daemon.url, HUMAN_TOK, "GET", "/api/bots/bot_vault")).status, 404);
    assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/bots/bot_vault/archive", {})).status, 410);
    assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/bots/bot_vault/wake", {})).status, 410);
    assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/bots/bot_vault/turn", { prompt: "resurrect" })).status, 410);
    const daemonRaw = fs.readFileSync(path.join(dataDir, "daemon.sqlite"));
    assert.equal(daemonRaw.includes(Buffer.from("PERSONA_SHRED_CANARY_5544")), false, "Shredded Bot persona must have 0 bytes in daemon.sqlite");
    assert.equal(daemonRaw.includes(Buffer.from("BOT_TURN_CANARY_6677")), false, "Shredded Bot turns must have 0 bytes in daemon.sqlite");

    // Post-shred Space archive/wake returns 410 WITHOUT mutating lifecycleState or emitting events
    const shredSpcB = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/compartments/cmp_spc_b/shred");
    assert.equal(shredSpcB.status, 200);
    const cursorBefore = daemon.store.getLatestCursor();
    assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces/spc_b/wake", { reason: "NO_EVENT_CANARY" })).status, 410);
    assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces/spc_b/archive", { reason: "NO_EVENT_CANARY" })).status, 410);
    assert.equal(daemon.store.getLatestCursor(), cursorBefore, "Shredded space archive/wake must emit 0 events");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("V04A-7: Red-Team & QA R2 regressions (B-R2-1..5, D8, N1, NB-R2-1..8)", async () => {
  const dataDir = makeTempDir("silan-v04a-r2-");
  const HUMAN_TOK = "r2-human-admin";
  const SCOPED_HUMAN_A = "r2-human-spc-a";

  let onInflightBotTurn: (() => Promise<void>) | null = null;
  const faux = fauxProvider({
    provider: "faux-r2",
    models: [{ id: "faux-r2-m", reasoning: false, contextWindow: 128_000, maxTokens: 1024 }],
  });
  const models = createModels();
  models.setProvider(faux.provider);

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models,
    defaultModel: { provider: "faux-r2", modelId: "faux-r2-m" },
    authenticator: (req) => {
      const raw = (req.authorization ?? "").replace(/^Bearer\s+/i, "");
      if (raw === HUMAN_TOK) return { ok: true, principal: "human:lev", isHuman: true };
      if (raw === SCOPED_HUMAN_A) return { ok: true, principal: "human:spc-a", isHuman: true, spaceId: "spc_a" };
      return { ok: false };
    },
  });
  const cliDeps = { baseUrl: daemon.url, authToken: HUMAN_TOK, dataDir };

  try {
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id: "spc_a", name: "Space A" });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id: "spc_b", name: "Space B" });

    // B-R2-1: Space-bound human cannot clear disclosureOverride or widen capCeiling on PATCH /api/spaces/:id/bots/:botId
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/bots", {
      id: "bot_coach",
      name: "Coach",
      handle: "coach",
      personaPrompt: "Coach persona",
      capPreset: { allowedRights: ["ReadPlain", "Propose", "Commit"], allowFileWrite: true, allowBrowser: false, allowExternalEgress: false, maxSpendUsdPerTurn: 10 },
      disclosurePolicy: { shareWithBrain: true, shareOwnPrivateInSpaces: true, allowCrossSpaceRecall: false, maxDisclosureBits: 2048 },
    });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces/spc_a/bots", {
      botId: "bot_coach",
      capCeiling: { allowedRights: ["ReadPlain"], allowFileWrite: false, allowBrowser: false, allowExternalEgress: false, maxSpendUsdPerTurn: 0.25 },
      disclosureOverride: { shareOwnPrivateInSpaces: false, maxDisclosureBits: 64 },
    });

    const clearAttempt = await apiJson(daemon.url, SCOPED_HUMAN_A, "PATCH", "/api/spaces/spc_a/bots/bot_coach", {
      disclosureOverride: null,
    });
    assert.equal(clearAttempt.status, 403);

    const widenAttempt = await apiJson(daemon.url, SCOPED_HUMAN_A, "PATCH", "/api/spaces/spc_a/bots/bot_coach", {
      capCeiling: { allowedRights: ["ReadPlain", "Propose", "Commit"], allowFileWrite: true, allowBrowser: false, allowExternalEgress: false, maxSpendUsdPerTurn: 10 },
      disclosureOverride: { shareOwnPrivateInSpaces: true, maxDisclosureBits: 2048 },
    });
    assert.equal(widenAttempt.status, 200);
    const tightenedSb = widenAttempt.json.spaceBot as { capCeiling: Record<string, unknown>; disclosureOverride: Record<string, unknown> };
    assert.deepStrictEqual(tightenedSb.capCeiling.allowedRights, ["ReadPlain"]);
    assert.equal(tightenedSb.capCeiling.allowFileWrite, false);
    assert.equal(tightenedSb.capCeiling.maxSpendUsdPerTurn, 0.25);
    assert.equal(tightenedSb.disclosureOverride.shareOwnPrivateInSpaces, false);
    assert.equal(tightenedSb.disclosureOverride.maxDisclosureBits, 64);

    // B-R2-2 + B-R2-3: Long shared-prefix Bot IDs shred without UNIQUE handle collision, AND bot suppression is wiped (not in cmp_global)
    const prefix48 = "bot_long_shared_prefix_0123456789abcdefghijklmno";
    const id1 = `${prefix48}_one`;
    const id2 = `${prefix48}_two`;
    assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/bots", { id: id1, name: "LongOne", handle: "longone", personaPrompt: "LONG_ONE_CANARY_111" })).status, 201);
    assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/bots", { id: id2, name: "LongTwo", handle: "longtwo", personaPrompt: "LONG_TWO_CANARY_222" })).status, 201);
    const supBot = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory/suppress", {
      scope: "bot",
      botId: id1,
      topicPattern: "BOT_SUPPRESS_SECRET_TOPIC_777",
      reason: "BOT_SUPPRESS_SECRET_REASON_888",
    });
    assert.equal(supBot.status, 201);
    assert.equal((supBot.json.suppression as { compartmentId: string }).compartmentId, `cmp_bot_${id1}`);

    assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/compartments/cmp_bot_${id1}/shred`)).status, 200);
    assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/compartments/cmp_bot_${id2}/shred`)).status, 200);
    const cogBytes = fs.readFileSync(path.join(dataDir, "cognition.sqlite"));
    assert.equal(cogBytes.includes(Buffer.from("BOT_SUPPRESS_SECRET_TOPIC_777")), false);
    assert.equal(cogBytes.includes(Buffer.from("BOT_SUPPRESS_SECRET_REASON_888")), false);
    // Post-shred suppression & Ring-0 record writes fail closed 410
    assert.equal(
      (await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory/suppress", { scope: "bot", botId: id1, topicPattern: "x", reason: "y" })).status,
      410,
    );
    assert.equal(
      (await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/compartments/cmp_bot_${id1}/records`, { plaintext: "nope" })).status,
      410,
    );

    // B-R2-4: In-flight Space @Bot turn aborted cleanly (409 StaleRunBasis, 0 chat_turns, 0 post-shred events) when Bot is shredded mid-flight
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/bots", {
      id: "bot_inflight",
      name: "InflightBot",
      handle: "inflightbot",
      personaPrompt: "INFLIGHT_BOT_CANARY",
    });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces/spc_a/bots", { botId: "bot_inflight" });
    const turnsBefore = daemon.store.listChatTurns("spc_a", "conv_inflight_r2").length;
    onInflightBotTurn = async () => {
      await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/compartments/cmp_bot_bot_inflight/shred");
    };
    faux.setResponses([
      () => {
        // Trigger shred synchronously before returning assistant message
        daemon.store.purgeCompartmentData("cmp_bot_bot_inflight", null);
        daemon.memoryStore.purgeCompartmentProjection("cmp_bot_bot_inflight");
        return fauxAssistantMessage("SHREDDED_BOT_LEAK_REPLY", { stopReason: "stop" });
      },
    ]);
    assert.ok(onInflightBotTurn);
    const inflightRes = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/turn", {
      spaceId: "spc_a",
      conversationId: "conv_inflight_r2",
      targetBotId: "bot_inflight",
      prompt: "start inflight bot turn",
    });
    assert.equal(inflightRes.status, 409);
    assert.equal(inflightRes.json.compartmentShredded, true);
    assert.equal(daemon.store.listChatTurns("spc_a", "conv_inflight_r2").length, turnsBefore);

    // B-R2-5: Consolidation undo blocks resurrecting a post-consolidation archived head (409)
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
      id: "mem_cons_arc_1",
      scope: "space",
      spaceId: "spc_b",
      layer: "L2",
      title: "Consolidatable Long Memory",
      content: `CONS_UNDO_CANARY ${"长文本巩固测试段落。".repeat(80)}`,
      evidenceQuote: "cons eq",
    });
    const consRun = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory/consolidate", { spaceId: "spc_b" });
    assert.equal(consRun.status, 200);
    const batchId = (consRun.json.batch as { batchId: string }).batchId;
    const summarizedIds = consRun.json.summarizedEntryIds as string[];
    assert.ok(summarizedIds.length >= 1);
    await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/memory/${summarizedIds[0]}/archive`, {});
    const undoRes = await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/memory/consolidate/${batchId}/undo`, {});
    assert.equal(undoRes.status, 409);
    const afterUndoSearch = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory/search", {
      query: "CONS_UNDO_CANARY",
      spaceId: "spc_b",
    });
    assert.equal((afterUndoSearch.json.hits as unknown[]).length, 0, "Archived consolidated memory must stay archived");

    // NB-R2-3 + NB-R2-4: Space wake keeps archived Bot's botInSpace archived; over-budget @Bot does not orphan space_bots
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/bots", {
      id: "bot_dormant",
      name: "Dormant",
      handle: "dormant",
      personaPrompt: "Dormant bot",
      disclosurePolicy: { shareWithBrain: true, shareOwnPrivateInSpaces: true, allowCrossSpaceRecall: false, maxDisclosureBits: 64 },
    });
    // NB-R2-4: Over-budget unmounted @Bot turn fails 403 BEFORE auto-attaching
    const overBudgetUnmounted = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/turn", {
      spaceId: "spc_b",
      prompt: "@dormant check these",
      disclosedMemoryIds: ["mem_cons_arc_1", summarizedIds[0]],
    });
    assert.equal(overBudgetUnmounted.status, 403);
    assert.equal(((await apiJson(daemon.url, HUMAN_TOK, "GET", "/api/spaces/spc_b/bots")).json.spaceBots as unknown[]).length, 0);

    // NB-R2-3: botInSpace stays archived when Space wakes while Bot is still archived
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
      id: "mem_dormant_in_b",
      scope: "botInSpace",
      spaceId: "spc_b",
      botId: "bot_dormant",
      layer: "L1",
      title: "Dormant In B",
      content: "DORMANT_BOTINSPACE_CANARY_555",
      evidenceQuote: "dormant eq",
    });
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/bots/bot_dormant/archive", {});
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces/spc_b/archive", {});
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces/spc_b/wake", {});
    const searchDormant = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory/search", {
      query: "DORMANT_BOTINSPACE_CANARY_555",
      spaceId: "spc_b",
      callerMode: "silan_brain",
    });
    assert.equal((searchDormant.json.hits as unknown[]).length, 0, "Archived bot's botInSpace must not wake when space wakes");

    // D8 + N1: Real CLI boolean flags (--private-from-brain, --archived, --include-archived) work end-to-end
    const privBotCli = await runCli(
      ["bot", "create", "SecretDiary", "--id", "bot_cli_priv", "--persona", "Private diary", "--private-from-brain", "--json"],
      cliDeps,
    );
    assert.equal(privBotCli.exitCode, 0, privBotCli.stderr);
    assert.equal((privBotCli.data as { bot: { disclosurePolicy: { shareWithBrain: boolean } } }).bot.disclosurePolicy.shareWithBrain, false);

    assert.equal((await runCli(["bot", "list", "--archived", "--json"], cliDeps)).exitCode, 0);
    assert.equal((await runCli(["space", "list", "--archived", "--json"], cliDeps)).exitCode, 0);
    assert.equal((await runCli(["workstream", "list", "--space", "spc_b", "--archived", "--json"], cliDeps)).exitCode, 0);
    const evCli = await runCli(["memory", "evidence", summarizedIds[0], "--space", "spc_b", "--archived", "--json"], cliDeps);
    assert.equal(evCli.exitCode, 0, evCli.stderr);
    const openCli = await runCli(["memory", "open", summarizedIds[0], "--space", "spc_b", "--archived", "--json"], cliDeps);
    assert.equal(openCli.exitCode, 0, openCli.stderr);
    const searchCli = await runCli(["search", "CONS_UNDO_CANARY", "--space", "spc_b", "--archived", "--json"], cliDeps);
    assert.equal(searchCli.exitCode, 0, searchCli.stderr);
    assert.ok((searchCli.data as { hits: unknown[] }).hits.length >= 1);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("V04A-8: Red-Team & QA R3 regressions (B-R3-1, B-R3-2, D9, D10, NB-R3-1..6)", async () => {
  const dataDir = makeTempDir("silan-v04a-r3-");
  const faux = fauxProvider({
    provider: "faux-v04-r3",
    models: [{ id: "faux-r3-1", reasoning: false, contextWindow: 128_000, maxTokens: 1024 }],
  });
  const models = createModels();
  models.setProvider(faux.provider);
  const HUMAN_TOK = "human_r3_secret_tok";

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models,
    defaultModel: { provider: "faux-v04-r3", modelId: "faux-r3-1" },
    authToken: HUMAN_TOK,
  });

  const cliDeps = { baseUrl: daemon.url, authToken: HUMAN_TOK, dataDir };

  try {
    assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id: "spc_r3_a", name: "R3 Space A" })).status, 201);
    assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id: "spc_r3_b", name: "R3 Space B" })).status, 201);

    // B-R3-1: Bot Home 1v1 direct turn MUST strip file-write tools when allowFileWrite=false (even if listed in toolWhitelist)
    assert.equal(
      (
        await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/bots", {
          id: "bot_r3_ro",
          name: "Code Reviewer",
          handle: "Code-Reviewer",
          personaPrompt: "Read-only reviewer",
          toolWhitelist: ["read_mounted_file", "write_mounted_file", "undo_file_effect"],
          capPreset: {
            allowedRights: ["ReadPlain", "Propose"],
            allowFileWrite: false,
            allowBrowser: false,
            allowExternalEgress: false,
            maxSpendUsdPerTurn: 1,
          },
        })
      ).status,
      201,
    );
    faux.setResponses([
      () =>
        fauxAssistantMessage(
          [
            { type: "text", text: "Reviewed safely." },
            { type: "toolCall", id: "tc_bad", name: "write_mounted_file", arguments: { path: "pwn.txt", content: "x" } },
          ],
          { stopReason: "stop" },
        ),
    ]);
    const directTurn = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/bots/bot_r3_ro/turn", {
      prompt: "Write a file update to main.ts",
      explicitWeight: "heavyweight",
    });
    assert.equal(directTurn.status, 200);
    assert.deepEqual(directTurn.json.mountedToolNames, ["read_mounted_file"]);
    assert.deepEqual(
      (directTurn.json.modelResult as { mountedToolNames: string[] }).mountedToolNames,
      ["read_mounted_file"],
    );
    assert.deepEqual((directTurn.json.modelResult as { toolCalls: unknown[] }).toolCalls, [], "Disallowed toolCall must be filtered");

    // NB-R3-3: Space @Bot SSE stream reports filtered toolSelection & drops hallucinated disallowed tool_call frames
    faux.setResponses([
      () =>
        fauxAssistantMessage(
          [
            { type: "text", text: "Space bot response." },
            { type: "toolCall", id: "tc_bad_2", name: "write_mounted_file", arguments: {} },
            { type: "toolCall", id: "tc_ok_1", name: "read_mounted_file", arguments: { path: "README.md" } },
          ],
          { stopReason: "stop" },
        ),
    ]);
    const sseSpaceResp = await fetch(`${daemon.url}/api/runtime/turn`, {
      method: "POST",
      headers: { authorization: `Bearer ${HUMAN_TOK}`, "content-type": "application/json" },
      body: JSON.stringify({
        spaceId: "spc_r3_a",
        prompt: "Hey @Code-Reviewer, please write an update!",
        explicitWeight: "heavyweight",
        stream: true,
      }),
    });
    assert.equal(sseSpaceResp.status, 200);
    const sseSpaceBody = await sseSpaceResp.text();
    assert.equal(sseSpaceBody.includes('"write_mounted_file","arguments"'), false, "Disallowed tool_call must not stream over SSE");
    assert.ok(sseSpaceBody.includes('"read_mounted_file"'));
    assert.ok(sseSpaceBody.includes('"droppedToolNames"'));

    // D10: English punctuation after @handle + internal dot handles + email exclusion
    assert.equal(
      (
        await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/bots", {
          id: "bot_r3_ver",
          name: "VersionBot",
          handle: "v1.2",
          personaPrompt: "Versioned bot",
        })
      ).status,
      201,
    );
    for (const msg of [
      "Hey @Code-Reviewer, please check this PR",
      "@Code-Reviewer: review the schema",
      "Let us ask @Code-Reviewer.",
      "Ping @Code-Reviewer!",
      "Right @Code-Reviewer?",
      "Check (@Code-Reviewer);",
    ]) {
      faux.setResponses([() => fauxAssistantMessage("ack", { stopReason: "stop" })]);
      const r = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/turn", { spaceId: "spc_r3_a", prompt: msg });
      assert.equal(r.status, 200);
      assert.equal((r.json.speaker as { kind: string; botId?: string }).botId, "bot_r3_ro", `Expected mention routing for: ${msg}`);
    }
    faux.setResponses([() => fauxAssistantMessage("v12 ack", { stopReason: "stop" })]);
    const dotHandle = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/turn", {
      spaceId: "spc_r3_a",
      prompt: "Please inspect @v1.2.",
    });
    assert.equal((dotHandle.json.speaker as { botId?: string }).botId, "bot_r3_ver");

    faux.setResponses([() => fauxAssistantMessage("brain ack", { stopReason: "stop" })]);
    const emailTurn = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/turn", {
      spaceId: "spc_r3_a",
      prompt: "Email user@Code-Reviewer.com or first.last@Code-Reviewer",
    });
    assert.equal((emailTurn.json.speaker as { kind: string }).kind, "silan");

    // B-R3-2a: Silan Brain implicitly reads shareWithBrain=true Bot L0 -> mid-flight Bot shred blocks non-streaming AND SSE!
    assert.equal(
      (
        await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/bots", {
          id: "bot_r3_implicit",
          name: "ImplicitBot",
          handle: "implicitbot",
          personaPrompt: "Implicit brain read bot",
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
          id: "mem_r3_implicit_l0",
          scope: "bot",
          botId: "bot_r3_implicit",
          layer: "L0",
          title: "Implicit Bot Canary",
          content: "IMPLICIT_SHRED_CANARY_9911",
          evidenceQuote: "implicit quote",
        })
      ).status,
      201,
    );
    faux.setResponses([
      () => {
        daemon.store.purgeCompartmentData("cmp_bot_bot_r3_implicit", null);
        daemon.memoryStore.purgeCompartmentProjection("cmp_bot_bot_r3_implicit");
        return fauxAssistantMessage("Confirmed: IMPLICIT_SHRED_CANARY_9911", { stopReason: "stop" });
      },
    ]);
    const implicitNonStream = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/turn", {
      spaceId: "spc_r3_a",
      conversationId: "conv_r3_implicit_ns",
      prompt: "Summarize everything you know",
    });
    assert.equal(implicitNonStream.status, 409, "Implicitly assembled Bot compartment shred must abort Silan Brain turn");
    assert.equal(implicitNonStream.json.compartmentShredded, true);
    assert.equal(daemon.store.listChatTurns("spc_r3_a", "conv_r3_implicit_ns").length, 0);

    // B-R3-2b: SSE mid-stream shred of implicitly read cross-space L1 compartment emits error & 0 post-shred deltas/done!
    assert.equal(
      (
        await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
          id: "mem_r3_spcb_l1",
          scope: "space",
          spaceId: "spc_r3_b",
          layer: "L1",
          title: "Space B L1 Secret",
          content: "CROSS_SPACE_SHRED_CANARY_7744",
          evidenceQuote: "spcb quote",
        })
      ).status,
      201,
    );
    const spcB = daemon.store.getSpace("spc_r3_b")!;
    faux.setResponses([
      () => {
        daemon.store.purgeCompartmentData(spcB.compartmentId, "spc_r3_b");
        daemon.memoryStore.purgeCompartmentProjection(spcB.compartmentId);
        return fauxAssistantMessage("Leaked CROSS_SPACE_SHRED_CANARY_7744", { stopReason: "stop" });
      },
    ]);
    const implicitSseResp = await fetch(`${daemon.url}/api/runtime/turn`, {
      method: "POST",
      headers: { authorization: `Bearer ${HUMAN_TOK}`, "content-type": "application/json" },
      body: JSON.stringify({
        spaceId: "spc_r3_a",
        conversationId: "conv_r3_implicit_sse",
        allowCrossSpace: true,
        prompt: "Check cross space catalog",
        stream: true,
      }),
    });
    assert.equal(implicitSseResp.status, 200);
    const implicitSseText = await implicitSseResp.text();
    assert.ok(implicitSseText.includes("event: error"), "SSE must emit error on mid-flight implicit compartment shred");
    assert.ok(implicitSseText.includes('"compartmentShredded":true'));
    assert.equal(implicitSseText.includes("CROSS_SPACE_SHRED_CANARY_7744"), false, "Shredded plaintext must NEVER stream in SSE");
    assert.equal(implicitSseText.includes("event: done"), false, "SSE must NEVER emit done after basis invalidation");
    assert.equal(daemon.store.listChatTurns("spc_r3_a", "conv_r3_implicit_sse").length, 0);

    // B-R3-2c: Bot Home 1v1 SSE mid-flight shred emits error & 0 leaked deltas/done
    assert.equal(
      (
        await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/bots", {
          id: "bot_r3_sse_shred",
          name: "DirectShredBot",
          handle: "directshredbot",
          personaPrompt: "Direct SSE shred test",
        })
      ).status,
      201,
    );
    faux.setResponses([
      () => {
        daemon.store.purgeCompartmentData("cmp_bot_bot_r3_sse_shred", null);
        daemon.memoryStore.purgeCompartmentProjection("cmp_bot_bot_r3_sse_shred");
        return fauxAssistantMessage("DIRECT_SHRED_CANARY_8822", { stopReason: "stop" });
      },
    ]);
    const botSseResp = await fetch(`${daemon.url}/api/bots/bot_r3_sse_shred/turn`, {
      method: "POST",
      headers: { authorization: `Bearer ${HUMAN_TOK}`, "content-type": "application/json" },
      body: JSON.stringify({ conversationId: "bconv_r3_shred", prompt: "hello", stream: true }),
    });
    const botSseText = await botSseResp.text();
    assert.ok(botSseText.includes("event: error"));
    assert.equal(botSseText.includes("DIRECT_SHRED_CANARY_8822"), false);
    assert.equal(botSseText.includes("event: done"), false);
    assert.equal(daemon.store.bots.listBotChatTurns("bot_r3_sse_shred", "bconv_r3_shred", 10).length, 0);

    // NB-R3-1: Bot with allowCrossSpaceRecall=false cannot read foreign space even if allowCrossSpace=true is passed
    assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id: "spc_r3_c", name: "R3 Space C" })).status, 201);
    assert.equal(
      (
        await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory", {
          id: "mem_r3_spcc",
          scope: "space",
          spaceId: "spc_r3_c",
          layer: "L1",
          title: "Space C Secret",
          content: "NB_R3_1_CROSS_CANARY",
          evidenceQuote: "c quote",
        })
      ).status,
      201,
    );
    const botCrossSearch = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory/search", {
      query: "NB_R3_1_CROSS_CANARY",
      spaceId: "spc_r3_a",
      botId: "bot_r3_ro",
      callerMode: "bot",
      allowCrossSpace: true,
    });
    assert.equal(botCrossSearch.status, 200);
    assert.equal((botCrossSearch.json.hits as unknown[]).length, 0, "allowCrossSpaceRecall=false must block cross-space bot reads");

    // NB-R3-5: Space-bound suppress rejects mismatched compartmentId (403) + CLI suppress supports --scope bot --bot
    const badSup = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory/suppress", {
      scope: "space",
      spaceId: "spc_r3_a",
      compartmentId: "cmp_bot_bot_r3_ro",
      topicPattern: "bad",
      reason: "mismatch",
    });
    assert.equal(badSup.status, 403);
    const cliBotSup = await runCli(
      ["memory", "suppress", "--scope", "bot", "--bot", "bot_r3_ro", "--pattern", "cli_bot_sup", "--reason", "test", "--json"],
      cliDeps,
    );
    assert.equal(cliBotSup.exitCode, 0, cliBotSup.stderr);

    // D9 + silan get memory --include-archived
    const wsRes = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces/spc_r3_a/workstreams", {
      label: "R3 Archived WS",
      botId: "bot_r3_ro",
    });
    assert.equal(wsRes.status, 201);
    const wsId = (wsRes.json.workstream as { id: string }).id;
    assert.equal((await apiJson(daemon.url, HUMAN_TOK, "DELETE", `/api/spaces/spc_r3_a/workstreams/${wsId}`)).status, 200);
    const wsDefault = await runCli(["workstream", "list", "--space", "spc_r3_a", "--json"], cliDeps);
    assert.equal((wsDefault.data as { workstreams: unknown[] }).workstreams.length, 0);
    const wsInc = await runCli(["workstream", "list", "--space", "spc_r3_a", "--include-archived", "--json"], cliDeps);
    assert.equal(wsInc.exitCode, 0, wsInc.stderr);
    assert.equal((wsInc.data as { workstreams: unknown[] }).workstreams.length, 1);

    assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/memory/mem_r3_spcc/archive", {})).status, 200);
    const getMemDefault = await runCli(["get", "memory", "mem_r3_spcc", "--space", "spc_r3_c", "--json"], cliDeps);
    assert.notEqual(getMemDefault.exitCode, 0);
    const getMemArc = await runCli(["get", "memory", "mem_r3_spcc", "--space", "spc_r3_c", "--include-archived", "--json"], cliDeps);
    assert.equal(getMemArc.exitCode, 0, getMemArc.stderr);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
