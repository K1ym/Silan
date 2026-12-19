import crypto from "node:crypto";
import type { Hono } from "hono";
import {
  buildResumeContext,
  buildSituationFrame,
  detectPreferredLocale,
  renderSituationFrameDynamicSlot,
} from "../../../packages/cognition/src/index.ts";
import {
  BudgetExceededError,
  classifyOperationAvailability,
  classifyTurnWeight,
  mapModelErrorToPlainInfo,
  selectTurnTools,
} from "../../../packages/ports/src/model/index.ts";
import {
  deriveActorId,
  parseJsonBody,
  resolveAuthorizedSpaceId,
} from "./route-helpers.ts";
import { redactCrossSpaceTensionHits } from "./routes-cognition.ts";
import type { DaemonRouterDeps, DaemonVariables } from "./routes.ts";
import { parseRuntimeAttachments } from "./runtime-attachments.ts";
import {
  buildStaleRunBasisPayload,
  captureRunBasis,
  isSpaceCompartmentShredded,
  ReflectBodySchema,
  RuntimeTurnBodySchema,
  SignalBodySchema,
  validateRunBasis,
} from "./runtime-basis.ts";
import {
  buildTurnRedactor,
  canCallProviderModel,
  formatSseFrame,
  getScannerForAuth,
  resolveProviderApiKey,
  scrubSecretPatterns,
  SILAN_TURN_TOOLS,
  STATIC_SILAN_SYSTEM_PREFIX,
} from "./runtime-tools.ts";
import {
  collectDisclosedCompartmentIds,
  createGuardedTurnSseResponse,
  createLinkedTurnAbort,
  filterToolsForPreparedSpeaker,
  prepareSpaceTurnSpeaker,
} from "./runtime-bot-turn.ts";

export { SILAN_TURN_TOOLS, STATIC_SILAN_SYSTEM_PREFIX };

export function registerRuntimeRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: DaemonRouterDeps,
): void {
  // --- Signal Beat ---
  app.post("/api/runtime/signals", async (c) => {
    const auth = c.get("auth");
    const parsed = await parseJsonBody(c.req.raw, SignalBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const scope = resolveAuthorizedSpaceId(auth, parsed.data.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    if (!deps.store.getSpace(parsed.data.spaceId)) return c.json({ error: "SpaceNotFound" }, 404);

    const serverActor = deriveActorId(auth);
    const signal = deps.cognitiveRuntime.ingestSignal({
      id: parsed.data.id,
      idempotencyKey: parsed.data.idempotencyKey,
      spaceId: parsed.data.spaceId,
      kind: parsed.data.kind,
      source: auth.isHuman ? (parsed.data.source ?? serverActor) : serverActor,
      payloadText: parsed.data.payloadText,
      isEvidence: parsed.data.isEvidence,
      allowAuthorityEpochBump: auth.isHuman === true,
      receivedAtMs: deps.nowMs(),
    });
    return c.json({ signal }, 201);
  });

  // --- Reflection Beat (strictly 0 LLM spend; only authenticated humans may advance Ring-0 authority_epoch) ---
  app.post("/api/runtime/reflect", async (c) => {
    const auth = c.get("auth");
    const parsed = await parseJsonBody(c.req.raw, ReflectBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const scope = resolveAuthorizedSpaceId(auth, parsed.data.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(parsed.data.spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);

    const now = deps.nowMs();
    const actor = deriveActorId(auth);
    const isHumanCaller = auth.isHuman === true;
    const previousEpoch = deps.kernel.getAuthorityEpoch();
    const result = await deps.cognitiveRuntime.runReflectionBeat({
      spaceId: space.id,
      commitments: deps.commitmentStore.listCommitments({ spaceId: space.id }),
      deliberations: deps.store.listDeliberations(space.id),
      evidence: parsed.data.evidence?.map((ev) => ({
        id: ev.id ?? `ev_${crypto.randomUUID().slice(0, 12)}`,
        spaceId: space.id,
        source: isHumanCaller ? (ev.source ?? actor) : actor,
        text: ev.text,
        observedAtMs: now,
        allowAuthorityEpochBump: isHumanCaller,
      })),
      nowMs: now,
      dueSoonWindowMs: parsed.data.dueSoonWindowMs,
      allowAuthorityEpochBump: isHumanCaller,
    });
    const authorityEpoch = deps.kernel.getAuthorityEpoch();

    deps.store.emitEvent({
      type: "runtime.reflected",
      spaceId: space.id,
      authorityEpoch,
      payload: {
        llmCalls: result.llmCalls,
        overdueCount: result.overdueCommitments.length,
        dueSoonCount: result.dueSoonCommitments.length,
        flipCount: result.triggeredFlips.length,
        reviewFlagCount: result.reviewFlaggedDeliberations.length,
        ...(result.budgetExhausted ? { budgetExhausted: true } : {}),
      },
    });
    return c.json({ ...result, previousEpoch, authorityEpoch });
  });

  // --- Unified Turn Route (/api/runtime/turn -> powers `silan chat`) ---
  app.post("/api/runtime/turn", async (c) => {
    const auth = c.get("auth");
    const parsed = await parseJsonBody(c.req.raw, RuntimeTurnBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;

    const scope = resolveAuthorizedSpaceId(auth, body.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(body.spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json(
        { error: `CompartmentShredded: compartment '${space.compartmentId}' was crypto-shredded` },
        410,
      );
    }
    if (space.lifecycleState === "archived") {
      return c.json({ error: `SpaceArchived: wake space '${space.id}' before starting new turns` }, 409);
    }

    // 1. Parse optional multimodal attachments (`F-03.01`) & pre-send secret scan (ZERO echo, ZERO persistence)
    let parsedAttachments: Awaited<ReturnType<typeof parseRuntimeAttachments>> | null = null;
    if (body.attachments && body.attachments.length > 0) {
      try {
        parsedAttachments = await parseRuntimeAttachments(body.attachments);
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : "AttachmentParseFailed" }, 400);
      }
    }
    const scannerToUse = getScannerForAuth(deps, auth);
    const scanSample = [body.prompt, ...(parsedAttachments?.scannableTexts ?? [])].join("\n");
    const scanRes = scannerToUse.scan(scanSample);
    if (!scanRes.clean) {
      deps.store.emitEvent({
        type: "secret.scan_blocked",
        spaceId: space.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { source: "runtime.turn", findingCount: scanRes.findings.length, kinds: scanRes.findings.map((f) => f.kind) },
      });
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
    }

    const turnStartMs = performance.now();
    const now = deps.nowMs();
    const actorId = deriveActorId(auth);
    const isHumanCaller = auth.isHuman === true;
    const conversationId = body.conversationId ?? `conv_${crypto.randomUUID()}`;
    const turnId = `turn_${crypto.randomUUID()}`;

    // 2. Turn weight classification & 2-tier lazy tool mounting (< 1500t lightweight)
    const effectiveHasAttachments = body.hasAttachments || (body.attachments?.length ?? 0) > 0;
    const turnWeight = classifyTurnWeight({
      text: body.prompt,
      hasAttachments: effectiveHasAttachments,
      explicitWeight: body.explicitWeight,
    });

    // 3. Deterministic 0-LLM Reflection Beat FIRST so post-flip state & RunBasis align with model context!
    const epochBefore = deps.kernel.getAuthorityEpoch();
    const reflection = body.runReflect
      ? await deps.cognitiveRuntime.runReflectionBeat({
          spaceId: space.id,
          commitments: deps.commitmentStore.listCommitments({ spaceId: space.id }),
          deliberations: deps.store.listDeliberations(space.id),
          evidence: [
            {
              id: `ev_${turnId}`,
              spaceId: space.id,
              source: actorId,
              text: body.prompt,
              observedAtMs: now,
              allowAuthorityEpochBump: isHumanCaller,
              strictPatternOnly: true,
            },
          ],
          nowMs: now,
          allowAuthorityEpochBump: isHumanCaller,
        })
      : null;
    const runBasis = captureRunBasis(deps, space);
    const authorityEpoch = runBasis.authorityEpoch;
    const speakerRes = prepareSpaceTurnSpeaker(deps, {
      space,
      prompt: body.prompt,
      conversationId,
      actorId,
      auth,
      authorityEpoch,
      targetBotId: body.targetBotId,
      requestedProvider: body.provider,
      requestedModelId: body.modelId,
      allowCrossSpace: body.allowCrossSpace,
      includeArchived: body.includeArchived,
      disclosedMemoryIds: body.disclosedMemoryIds,
      disclosedCompartmentIds: body.disclosedCompartmentIds,
    });
    if (!speakerRes.ok) return c.json({ error: speakerRes.error }, speakerRes.status);
    const prepared = speakerRes.prepared;
    if (prepared.bot) {
      runBasis.botId = prepared.bot.id;
      runBasis.botCompartmentId = prepared.bot.compartmentId;
    }
    const effectiveAllTools = filterToolsForPreparedSpeaker(SILAN_TURN_TOOLS, prepared);
    const toolSelection = selectTurnTools(effectiveAllTools, turnWeight);
    const allowedToolNames = new Set(toolSelection.tools.map((t) => t.name));
    const droppedToolNames = SILAN_TURN_TOOLS.filter((t) => !allowedToolNames.has(t.name)).map((t) => t.name);

    // 4. Zero-LLM deterministic context assembly AFTER Reflection Beat (dynamic slot ONLY — static prefix untouched!)
    const sitStartMs = performance.now();
    const situationFrame = buildSituationFrame({
      spaceId: space.id,
      nowMs: now,
      mountedFolders: space.mountedFolders,
      folderProvider: deps.folderSnapshotProvider,
      mandates: deps.store.listMandates(space.id),
      commitments: deps.commitmentStore.listCommitments({ spaceId: space.id }),
      deliberations: deps.store.listDeliberations(space.id),
    });
    const situationSlot = renderSituationFrameDynamicSlot(
      situationFrame,
      Number((performance.now() - sitStartMs).toFixed(2)),
    );

    const l0 = deps.memoryStore.assembleL0(body.contextWindowTokens, prepared.memoryCtx);
    const l1 = deps.memoryStore.assembleL1(body.contextWindowTokens, prepared.memoryCtx);
    const disclosedCmps = collectDisclosedCompartmentIds(
      deps,
      body.disclosedCompartmentIds,
      body.disclosedMemoryIds,
      l0.entries,
      l1.items,
    );
    if (disclosedCmps.length > 0) runBasis.disclosedCompartmentIds = disclosedCmps;
    const synthesis = deps.synthesisStore.getLatest(space.id);

    const shouldRetrieveTensions = body.includeTensions ?? turnWeight === "heavyweight";
    const rawTensions = shouldRetrieveTensions
      ? deps.tensionStore.retrieve({
          text: body.prompt,
          excludeSpaceId: space.id,
          callerSpaceId: space.id,
          canonicalizeCrossSpaceScoring: true,
          limit: 3,
        })
      : null;
    const tensionHits = rawTensions
      ? redactCrossSpaceTensionHits({
          hits: rawTensions.hits,
          callerSpaceId: space.id,
          discloseSourceAnchors: false,
        })
      : [];

    const dynamicParts: string[] = [situationSlot.dynamicTurnContext];
    if (prepared.botFraming) dynamicParts.push(prepared.botFraming);
    if (synthesis) {
      dynamicParts.push(buildResumeContext({ synthesis, l0Text: l0.text, l0Entries: l0.entries }).text);
    } else if (l0.text.trim()) {
      dynamicParts.push(`# L0 Memory\n${l0.text}`);
    }
    if (l1.text.trim()) dynamicParts.push(`# L1 Memory Catalog\n${l1.text}`);
    if (tensionHits.length > 0) {
      dynamicParts.push(
        "# Cross-Domain Structural Analogies (De-Nouned)\n" +
          tensionHits.map((h) => `- [${h.card.predicate}] ${h.card.deNounedSkeleton} (score=${h.score})`).join("\n"),
      );
    }
    if (parsedAttachments?.dynamicContextBlock) {
      dynamicParts.push(parsedAttachments.dynamicContextBlock);
    }
    const dynamicContext = dynamicParts.join("\n\n");
    const assemblyLatencyMs = Number((performance.now() - turnStartMs).toFixed(2));

    // 5. Resolve model execution (injected faux/live provider or honest local-context-only fallback)
    const provider = prepared.effectiveProvider;
    const modelId = prepared.effectiveModelId;
    const apiKey = provider ? await resolveProviderApiKey(deps, provider, space.id, auth) : undefined;
    const canCallModel = canCallProviderModel(deps, provider, modelId, apiKey);
    const turnRedactor = buildTurnRedactor(deps.getRedactorForAuth(auth), apiKey);

    const memoryCitations = l0.entries.map((e) => ({
      id: e.id,
      title: e.title,
      scope: e.scope,
      evidenceQuote: e.evidenceQuote,
      compartmentId: e.compartmentId,
      ...(e.botId ? { botId: e.botId } : {}),
    }));

    const effectiveLocale = detectPreferredLocale(`${body.prompt}\n${space.name}`, body.locale);

    const buildLocalReply = (): string => {
      const summaryEntries =
        prepared.kind === "silan"
          ? l0.entries.filter((e) => !e.botId && e.compartmentId === space.compartmentId)
          : l0.entries.filter(
              (e) => e.compartmentId === space.compartmentId || e.compartmentId === prepared.bot?.compartmentId,
            );
      const speakerLabel =
        prepared.kind === "bot"
          ? `${prepared.bot!.name} (@${prepared.bot!.handle})`
          : effectiveLocale === "zh"
            ? "Silan 主助手"
            : "Silan";
      if (effectiveLocale === "zh") {
        const lines = [
          "当前尚未配置可用的云端模型密钥，已为你整理好本地工作区上下文（本地笔记、记忆搜索与记录均可离线使用）。",
          `当前工作区：${space.name}（对话角色：${speakerLabel}）`,
        ];
        if (situationFrame.activeMandateSummary) lines.push(`当前目标与约束：${situationFrame.activeMandateSummary}`);
        if (synthesis) lines.push(`已载入工作区现状摘要（第 ${synthesis.revision} 版）`);
        if (summaryEntries.length > 0) {
          lines.push(`已参考 ${summaryEntries.length} 条本地记忆：${summaryEntries.map((e) => e.title).join("、")}`);
        }
        if (reflection && reflection.triggeredFlips.length > 0) {
          lines.push(`重要提醒：检测到 ${reflection.triggeredFlips.length} 项关键决策前提已变化，建议先复核后再继续推进。`);
        }
        if (tensionHits.length > 0) {
          lines.push(`跨领域参考思路：${tensionHits[0].card.deNounedSkeleton}`);
        }
        lines.push("如需启用智能回复，请在设置中配置模型服务或 API Key。");
        return lines.join("\n");
      }
      const lines = [
        "No live model API key is configured yet. Your local workspace context is ready, and notes, memory search, and records remain fully available offline.",
        `Workspace: ${space.name} (Speaker: ${speakerLabel})`,
      ];
      if (situationFrame.activeMandateSummary) lines.push(`Active goal constraint: ${situationFrame.activeMandateSummary}`);
      if (synthesis) lines.push(`Workspace summary loaded (revision ${synthesis.revision})`);
      if (summaryEntries.length > 0) {
        lines.push(`Referenced ${summaryEntries.length} local memory item(s): ${summaryEntries.map((e) => e.title).join(", ")}`);
      }
      if (reflection && reflection.triggeredFlips.length > 0) {
        lines.push(
          `Important notice: ${reflection.triggeredFlips.length} key decision assumption(s) changed — please review before proceeding.`,
        );
      }
      if (tensionHits.length > 0) {
        lines.push(`Related cross-domain pattern: ${tensionHits[0].card.deNounedSkeleton}`);
      }
      lines.push("To enable live AI replies, configure a model provider or API key in Settings.");
      return lines.join("\n");
    };

    const commitTurnIfBasisValid = (mode: "model" | "local_context_only", replyText: string) => {
      const check = validateRunBasis(deps, runBasis);
      if (!check.ok) {
        return { ok: false as const, stalePayload: buildStaleRunBasisPayload(runBasis, check) };
      }
      const safePrompt = turnRedactor.redactText(body.prompt);
      const safeReply = turnRedactor.redactText(replyText);
      const safeCitations = turnRedactor.redactUnknown(memoryCitations);
      deps.store.recordChatTurn({
        id: turnId,
        spaceId: space.id,
        compartmentId: space.compartmentId,
        conversationId,
        turnWeight,
        userPrompt: safePrompt,
        assistantReply: safeReply,
        provider: canCallModel ? (provider ?? null) : null,
        modelId: canCallModel ? (modelId ?? null) : null,
        speaker: prepared.speaker,
        mode,
        citations: safeCitations,
      });
      deps.store.emitEvent({
        type: "runtime.turn",
        spaceId: space.id,
        entityId: turnId,
        authorityEpoch: runBasis.authorityEpoch,
        payload: {
          turnWeight,
          mode,
          speaker: prepared.speaker,
          autoAttachedBot: prepared.autoAttached,
          mountedToolCount: toolSelection.tools.length,
          estimatedToolSchemaTokens: toolSelection.estimatedTokens,
          flipCount: reflection?.triggeredFlips.length ?? 0,
          ...(reflection?.budgetExhausted ? { budgetExhausted: true } : {}),
        },
      });
      return { ok: true as const };
    };

    const meta = {
      turnId,
      spaceId: space.id,
      conversationId,
      turnWeight,
      speaker: prepared.speaker,
      autoAttachedBot: prepared.autoAttached,
      matchedMention: prepared.matchedMention ?? null,
      runBasis: {
        authorityEpoch: runBasis.authorityEpoch,
        compartmentGeneration: runBasis.compartmentGeneration,
      },
      staticSystemPrefixSafe: true,
      toolSelection: {
        weight: toolSelection.weight,
        mountedToolNames: toolSelection.tools.map((t) => t.name),
        estimatedTokens: toolSelection.estimatedTokens,
        droppedToolNames,
      },
      situationFrame,
      synthesisRevision: synthesis?.revision ?? null,
      memoryCitations,
      l1Count: l1.items.length,
      tensionHits,
      attachments: parsedAttachments?.attachments ?? [],
      reflection: reflection
        ? {
            llmCalls: reflection.llmCalls,
            triggeredFlips: reflection.triggeredFlips,
            reviewFlaggedDeliberations: reflection.reviewFlaggedDeliberations,
            overdueCount: reflection.overdueCommitments.length,
            previousEpoch: epochBefore,
            authorityEpoch,
            budgetExhausted: reflection.budgetExhausted === true,
          }
        : null,
      assemblyLatencyMs,
    };

    if (!canCallModel) {
      const replyText = turnRedactor.redactText(buildLocalReply());
      const committed = commitTurnIfBasisValid("local_context_only", replyText);
      if (!committed.ok) {
        turnRedactor.clear();
        return c.json(committed.stalePayload, 409);
      }
      const payload = turnRedactor.redactUnknown({ ...meta, mode: "local_context_only" as const, modelResult: null, replyText });
      turnRedactor.clear();
      if (body.stream) {
        const enc = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(enc.encode(formatSseFrame("meta", payload)));
            controller.enqueue(enc.encode(formatSseFrame("text_delta", { delta: replyText })));
            controller.enqueue(enc.encode(formatSseFrame("done", payload)));
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" },
        });
      }
      return c.json(payload);
    }

    // Live / injected ModelPort execution
    const priorTurns = deps.store.listChatTurns(space.id, conversationId, 12);
    const history = priorTurns.flatMap((t) => [
      { role: "user" as const, content: t.userPrompt, timestampMs: t.createdAtMs },
      { role: "assistant" as const, content: t.assistantReply, timestampMs: t.createdAtMs },
    ]);

    const turnAbort = createLinkedTurnAbort(c.req.raw.signal);
    const formatTurnError = (err: unknown, rawMsg: string) => {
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
        spaceId: space.id,
        taskId: body.taskId,
        staticSystemPrefix: STATIC_SILAN_SYSTEM_PREFIX,
        dynamicContext,
        userText: body.prompt,
        ...(parsedAttachments && parsedAttachments.images.length > 0 ? { images: parsedAttachments.images } : {}),
        history,
        tools: effectiveAllTools,
        explicitWeight: turnWeight,
        thinkingEffort: body.thinkingEffort,
        maxTokens: body.maxTokens,
        sessionId: conversationId,
        apiKey,
        signal: turnAbort.controller.signal,
      });

      if (body.stream) {
        const safeMeta = turnRedactor.redactUnknown(meta);
        return createGuardedTurnSseResponse({
          handle,
          safeMeta,
          turnRedactor,
          allowedToolNames,
          checkBasis: () => {
            const check = validateRunBasis(deps, runBasis);
            return check.ok
              ? { ok: true }
              : { ok: false, status: 409, payload: buildStaleRunBasisPayload(runBasis, check) };
          },
          commit: (replyText) => {
            const committed = commitTurnIfBasisValid("model", replyText);
            return committed.ok ? { ok: true } : { ok: false, status: 409, payload: committed.stalePayload };
          },
          onInvalidate: () => turnAbort.controller.abort(),
          onFinally: () => turnAbort.cleanup(),
          formatError: formatTurnError,
          buildDonePayload: (safeResult) => ({
            ...safeMeta,
            mode: "model",
            modelResult: safeResult,
            replyText: safeResult.text,
          }),
        });
      }

      const rawResult = await handle.result();
      const rawSafeResult = turnRedactor.redactUnknown(rawResult);
      const safeResult = {
        ...rawSafeResult,
        toolCalls: rawSafeResult.toolCalls.filter((tc) => allowedToolNames.has(tc.name)),
      };
      const safeMeta = turnRedactor.redactUnknown(meta);
      const committed = commitTurnIfBasisValid("model", safeResult.text);
      turnRedactor.clear();
      turnAbort.cleanup();
      if (!committed.ok) {
        return c.json(committed.stalePayload, 409);
      }
      return c.json({
        ...safeMeta,
        mode: "model" as const,
        modelResult: safeResult,
        replyText: safeResult.text,
      });
    } catch (err) {
      const payload = formatTurnError(err, err instanceof Error ? err.message : "ModelTurnFailed");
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
