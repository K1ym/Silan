import crypto from "node:crypto";
import type { Hono } from "hono";
import { z } from "zod";
import {
  buildBotSystemFraming,
  buildSpeakerAttribution,
  detectPreferredLocale,
} from "../../../packages/cognition/src/index.ts";
import { IdSchema, ThinkingEffortSchema, TurnWeightSchema } from "../../../packages/contracts/src/index.ts";
import { CompartmentShreddedError } from "../../../packages/memory/src/index.ts";
import {
  BudgetExceededError,
  classifyOperationAvailability,
  classifyTurnWeight,
  mapModelErrorToPlainInfo,
  selectTurnTools,
} from "../../../packages/ports/src/model/index.ts";
import { deriveActorId, isUnrestrictedHuman, parseJsonBody } from "./route-helpers.ts";
import type { DaemonRouterDeps, DaemonVariables } from "./routes.ts";
import { isBotCompartmentShredded, isCompartmentShreddedAnywhere } from "./runtime-basis.ts";
import {
  collectDisclosedCompartmentIds,
  collectLiveMemoryExclusions,
  createGuardedTurnSseResponse,
  createLinkedTurnAbort,
  filterToolsForBot,
} from "./runtime-bot-turn.ts";
import {
  buildTurnRedactor,
  canCallProviderModel,
  formatSseFrame,
  resolveProviderApiKey,
  scrubSecretPatterns,
  SILAN_TURN_TOOLS,
  STATIC_SILAN_SYSTEM_PREFIX,
} from "./runtime-tools.ts";

const BotDirectTurnBodySchema = z
  .object({
    conversationId: IdSchema.optional(),
    prompt: z.string().trim().min(1).max(200_000),
    explicitWeight: TurnWeightSchema.optional(),
    provider: z.string().trim().min(1).max(64).optional(),
    modelId: z.string().trim().min(1).max(128).optional(),
    thinkingEffort: ThinkingEffortSchema.optional(),
    maxTokens: z.number().int().min(16).max(32_000).optional(),
    contextWindowTokens: z.number().int().min(1000).max(10_000_000).default(128_000),
    includeArchived: z.boolean().default(false),
    stream: z.boolean().default(false),
    locale: z.enum(["zh", "en"]).optional(),
  })
  .strict();

/**
 * Registers Bot Home 1v1 direct chat (`POST /api/bots/:id/turn`) without requiring a Space.
 * Enforces Ring-0 shred/epoch RunBasis validation and split-chunk streaming secret redaction.
 */
export function registerBotDirectTurnRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: DaemonRouterDeps,
): void {
  app.post("/api/bots/:id/turn", async (c) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) {
      return c.json({ error: "SovereignGateDenied: direct 1v1 bot chat requires unrestricted human authority" }, 403);
    }
    const bot = deps.store.bots.getBot(c.req.param("id"));
    if (!bot) return c.json({ error: "BotNotFound" }, 404);
    if (isBotCompartmentShredded(deps, bot)) {
      return c.json({ error: `CompartmentShredded: bot '${bot.id}' was crypto-shredded` }, 410);
    }
    if (bot.lifecycleState === "archived") {
      return c.json({ error: `BotArchived: wake bot '${bot.id}' before starting a direct turn` }, 409);
    }
    const parsed = await parseJsonBody(c.req.raw, BotDirectTurnBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;

    const scanRes = deps.scanner.scan(body.prompt);
    if (!scanRes.clean) {
      deps.store.emitEvent({
        type: "secret.scan_blocked",
        spaceId: null,
        entityId: bot.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { source: "bot.direct_turn", findingCount: scanRes.findings.length },
      });
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
    }

    const capturedEpoch = deps.kernel.getAuthorityEpoch();
    const actorId = deriveActorId(auth);
    const conversationId = body.conversationId ?? `bconv_${crypto.randomUUID()}`;
    const turnId = `bturn_${crypto.randomUUID()}`;
    const turnWeight = classifyTurnWeight({ text: body.prompt, explicitWeight: body.explicitWeight });
    const effectiveAllTools = filterToolsForBot(SILAN_TURN_TOOLS, bot);
    const toolSelection = selectTurnTools(effectiveAllTools, turnWeight);
    const effectiveTools = toolSelection.tools;
    const allowedToolNames = new Set(effectiveTools.map((t) => t.name));

    const exclusions = collectLiveMemoryExclusions(deps, { callerMode: "bot" });
    const memoryCtx = {
      actorId,
      spaceId: null,
      conversationId,
      botId: bot.id,
      callerMode: "bot" as const,
      includeAllBots: false,
      allowCrossSpace: false,
      includeArchived: body.includeArchived,
      excludedCompartmentIds: exclusions.excludedCompartmentIds,
      excludedBotIds: exclusions.excludedBotIds,
    };
    const l0 = deps.memoryStore.assembleL0(body.contextWindowTokens, memoryCtx);
    const l1 = deps.memoryStore.assembleL1(body.contextWindowTokens, memoryCtx);
    const assembledCmps = collectDisclosedCompartmentIds(deps, [bot.compartmentId], undefined, l0.entries, l1.items);
    const dynamicParts = [buildBotSystemFraming({ bot })];
    if (l0.text.trim()) dynamicParts.push(`# Bot Private L0 Memory\n${l0.text}`);
    if (l1.text.trim()) dynamicParts.push(`# Bot Private L1 Catalog\n${l1.text}`);
    const dynamicContext = dynamicParts.join("\n\n");

    const provider = body.provider ?? bot.defaultProvider ?? deps.defaultModel?.provider;
    const modelId = body.modelId ?? bot.defaultModel ?? deps.defaultModel?.modelId;
    const apiKey = provider ? await resolveProviderApiKey(deps, provider, null, auth) : undefined;
    const canCallModel = canCallProviderModel(deps, provider, modelId, apiKey);
    const speaker = buildSpeakerAttribution({ bot, provider, model: modelId });
    const turnRedactor = buildTurnRedactor(deps.getRedactorForAuth(auth), apiKey);
    const memoryCitations = l0.entries.map((e) => ({
      id: e.id,
      title: e.title,
      scope: e.scope,
      evidenceQuote: e.evidenceQuote,
      compartmentId: e.compartmentId,
      ...(e.botId ? { botId: e.botId } : {}),
    }));

    const checkBotTurnBasis = () => {
      const currentBot = deps.store.bots.getBot(bot.id);
      if (!currentBot || isBotCompartmentShredded(deps, currentBot)) {
        return {
          ok: false as const,
          status: 410 as const,
          payload: { error: "CompartmentShredded", stale: true, reason: "compartment_shredded", compartmentShredded: true },
        };
      }
      for (const cmpId of assembledCmps) {
        if (isCompartmentShreddedAnywhere(deps, cmpId)) {
          return {
            ok: false as const,
            status: 410 as const,
            payload: { error: "CompartmentShredded", stale: true, reason: "compartment_shredded", compartmentShredded: true },
          };
        }
      }
      if (currentBot.lifecycleState === "archived") {
        return {
          ok: false as const,
          status: 409 as const,
          payload: { error: "StaleRunBasis", stale: true, reason: "bot_archived" },
        };
      }
      const currentEpoch = deps.kernel.getAuthorityEpoch();
      if (currentEpoch !== capturedEpoch) {
        return {
          ok: false as const,
          status: 409 as const,
          payload: {
            error: "StaleRunBasis",
            stale: true,
            reason: "authority_epoch_advanced",
            capturedEpoch,
            currentEpoch,
          },
        };
      }
      return { ok: true as const };
    };

    const commitBotTurnIfBasisValid = (mode: "model" | "local_context_only", replyText: string) => {
      const basis = checkBotTurnBasis();
      if (!basis.ok) return basis;
      const safePrompt = turnRedactor.redactText(body.prompt);
      const safeReply = turnRedactor.redactText(replyText);
      const safeCitations = turnRedactor.redactUnknown(memoryCitations);
      try {
        deps.store.bots.recordBotChatTurn({
          id: turnId,
          botId: bot.id,
          compartmentId: bot.compartmentId,
          conversationId,
          turnWeight,
          userPrompt: safePrompt,
          assistantReply: safeReply,
          provider: canCallModel ? (provider ?? null) : null,
          modelId: canCallModel ? (modelId ?? null) : null,
          harness: speaker.harness,
          speaker,
          mode,
          citations: safeCitations,
        });
      } catch (err) {
        if (err instanceof CompartmentShreddedError) {
          return {
            ok: false as const,
            status: 410 as const,
            payload: { error: err.message, stale: true, reason: "compartment_shredded" },
          };
        }
        throw err;
      }
      deps.store.emitEvent({
        type: "runtime.turn",
        spaceId: null,
        entityId: turnId,
        authorityEpoch: capturedEpoch,
        payload: { turnWeight, mode, directBotId: bot.id, speaker },
      });
      return { ok: true as const };
    };

    const meta = {
      turnId,
      botId: bot.id,
      conversationId,
      turnWeight,
      authorityEpoch: capturedEpoch,
      speaker,
      mountedToolNames: effectiveTools.map((t) => t.name),
      memoryCitations,
      l1Count: l1.items.length,
    };

    const effectiveLocale = detectPreferredLocale(`${body.prompt}\n${bot.name}`, body.locale);

    if (!canCallModel) {
      const ownEntries = l0.entries.filter((e) => e.compartmentId === bot.compartmentId);
      const localReply =
        effectiveLocale === "zh"
          ? [
              `当前尚未配置可用的云端模型密钥，已为「${bot.name}」（@${bot.handle}）准备好本地上下文。`,
              ...(ownEntries.length > 0
                ? [`已参考 ${ownEntries.length} 条助手记忆：${ownEntries.map((e) => e.title).join("、")}`]
                : []),
              "本地资料与历史记录仍可离线查看；在设置中配置模型服务或 API Key 后即可开始对话。",
            ].join("\n")
          : [
              `No live model API key is configured yet. Local context for ${bot.name} (@${bot.handle}) is ready.`,
              ...(ownEntries.length > 0
                ? [`Referenced ${ownEntries.length} assistant memory item(s): ${ownEntries.map((e) => e.title).join(", ")}`]
                : []),
              "Local materials and history remain available offline; configure a model provider or API key in Settings to start chatting.",
            ].join("\n");
      const safeReply = turnRedactor.redactText(localReply);
      const committed = commitBotTurnIfBasisValid("local_context_only", safeReply);
      if (!committed.ok) {
        turnRedactor.clear();
        return c.json(committed.payload, committed.status);
      }
      const payload = turnRedactor.redactUnknown({
        ...meta,
        mode: "local_context_only" as const,
        modelResult: null,
        replyText: safeReply,
      });
      turnRedactor.clear();
      if (body.stream) {
        const enc = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(enc.encode(formatSseFrame("meta", payload)));
            controller.enqueue(enc.encode(formatSseFrame("text_delta", { delta: safeReply })));
            controller.enqueue(enc.encode(formatSseFrame("done", payload)));
            controller.close();
          },
        });
        return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream; charset=utf-8" } });
      }
      return c.json(payload);
    }

    const priorTurns = deps.store.bots.listBotChatTurns(bot.id, conversationId, 12);
    const history = priorTurns.flatMap((t) => [
      { role: "user" as const, content: t.userPrompt, timestampMs: t.createdAtMs },
      { role: "assistant" as const, content: t.assistantReply, timestampMs: t.createdAtMs },
    ]);

    const turnAbort = createLinkedTurnAbort(c.req.raw.signal);
    const formatBotTurnError = (err: unknown, rawMsg: string) => {
      const errorInfo = turnRedactor.redactUnknown(
        mapModelErrorToPlainInfo(err, {
          provider,
          redactor: deps.getRedactorForAuth(auth),
          locale: effectiveLocale,
        }),
      );
      return {
        error: scrubSecretPatterns(turnRedactor.redactText(rawMsg)),
        degraded: true,
        errorInfo,
        availability: classifyOperationAvailability("cloud_llm_turn", effectiveLocale),
      };
    };

    try {
      const handle = deps.modelPort.streamTurn({
        provider: provider!,
        modelId: modelId!,
        spaceId: null,
        staticSystemPrefix: STATIC_SILAN_SYSTEM_PREFIX,
        dynamicContext,
        userText: body.prompt,
        history,
        tools: effectiveAllTools,
        explicitWeight: turnWeight,
        thinkingEffort: body.thinkingEffort,
        maxTokens: body.maxTokens,
        sessionId: conversationId,
        apiKey,
        signal: turnAbort.controller.signal,
      });
      if (!body.stream) {
        const result = await handle.result();
        const rawSafeResult = turnRedactor.redactUnknown(result);
        const safeResult = {
          ...rawSafeResult,
          toolCalls: rawSafeResult.toolCalls.filter((tc) => allowedToolNames.has(tc.name)),
        };
        const committed = commitBotTurnIfBasisValid("model", safeResult.text);
        turnAbort.cleanup();
        if (!committed.ok) {
          turnRedactor.clear();
          return c.json(committed.payload, committed.status);
        }
        const payload = turnRedactor.redactUnknown({
          ...meta,
          mode: "model" as const,
          modelResult: safeResult,
          replyText: safeResult.text,
        });
        turnRedactor.clear();
        return c.json(payload);
      }
      const safeMeta = turnRedactor.redactUnknown({ ...meta, mode: "model" });
      return createGuardedTurnSseResponse({
        handle,
        safeMeta,
        turnRedactor,
        allowedToolNames,
        checkBasis: checkBotTurnBasis,
        commit: (replyText) => commitBotTurnIfBasisValid("model", replyText),
        onInvalidate: () => turnAbort.controller.abort(),
        onFinally: () => turnAbort.cleanup(),
        formatError: formatBotTurnError,
        buildDonePayload: (safeResult) => ({
          ...safeMeta,
          modelResult: safeResult,
          replyText: safeResult.text,
        }),
      });
    } catch (err) {
      const payload = formatBotTurnError(err, err instanceof Error ? err.message : "ModelExecutionFailed");
      turnRedactor.clear();
      turnAbort.cleanup();
      if (err instanceof BudgetExceededError) return c.json(payload, 402);
      if (payload.error.includes("ModelNotFound")) return c.json(payload, 404);
      const status =
        payload.errorInfo.httpStatus && payload.errorInfo.httpStatus >= 400 && payload.errorInfo.httpStatus < 600
          ? (payload.errorInfo.httpStatus as 400 | 401 | 402 | 403 | 404 | 429 | 502 | 503)
          : 502;
      return c.json(payload, status);
    }
  });
}
