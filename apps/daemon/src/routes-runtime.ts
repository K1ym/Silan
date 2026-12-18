import crypto from "node:crypto";
import type { Hono } from "hono";
import {
  buildResumeContext,
  buildSituationFrame,
  renderSituationFrameDynamicSlot,
} from "../../../packages/cognition/src/index.ts";
import {
  BudgetExceededError,
  classifyOperationAvailability,
  classifyTurnWeight,
  mapModelErrorToPlainInfo,
  selectTurnTools,
} from "../../../packages/ports/src/model/index.ts";
import { PreSendSecretScanner } from "../../../packages/secrets/src/index.ts";
import {
  deriveActorId,
  isUnrestrictedHuman,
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
  formatSseFrame,
  resolveProviderApiKey,
  SILAN_TURN_TOOLS,
  STATIC_SILAN_SYSTEM_PREFIX,
} from "./runtime-tools.ts";

export { SILAN_TURN_TOOLS, STATIC_SILAN_SYSTEM_PREFIX };

export function registerRuntimeRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: DaemonRouterDeps,
): void {
  const patternOnlyScanner = new PreSendSecretScanner();
  const scrubErrorPatterns = (text: string): string => {
    const scan = patternOnlyScanner.scan(text);
    if (scan.clean) return text;
    let out = text;
    for (const f of [...scan.findings].sort((a, b) => b.start - a.start)) {
      out = `${out.slice(0, f.start)}[REDACTED:${f.kind}]${out.slice(f.end)}`;
    }
    return out;
  };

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

    // 1. Parse optional multimodal attachments (`F-03.01`) & pre-send secret scan (ZERO echo, ZERO persistence)
    let parsedAttachments: Awaited<ReturnType<typeof parseRuntimeAttachments>> | null = null;
    if (body.attachments && body.attachments.length > 0) {
      try {
        parsedAttachments = await parseRuntimeAttachments(body.attachments);
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : "AttachmentParseFailed" }, 400);
      }
    }
    const scannerToUse = isUnrestrictedHuman(auth) ? deps.scanner : patternOnlyScanner;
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
    const toolSelection = selectTurnTools(SILAN_TURN_TOOLS, turnWeight);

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

    const l0 = deps.memoryStore.assembleL0(body.contextWindowTokens, {
      actorId,
      spaceId: space.id,
      conversationId,
      allowCrossSpace: false,
    });
    const l1 = deps.memoryStore.assembleL1(body.contextWindowTokens, {
      actorId,
      spaceId: space.id,
      conversationId,
      allowCrossSpace: false,
    });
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
    const provider = body.provider ?? deps.defaultModel?.provider;
    const modelId = body.modelId ?? deps.defaultModel?.modelId;
    const apiKey = provider ? await resolveProviderApiKey(deps, provider, space.id, auth) : undefined;
    const canCallModel = Boolean(provider && modelId && (deps.hasInjectedModels || apiKey));
    const turnRedactor = buildTurnRedactor(deps.getRedactorForAuth(auth), apiKey);

    const memoryCitations = l0.entries.map((e) => ({
      id: e.id,
      title: e.title,
      scope: e.scope,
      evidenceQuote: e.evidenceQuote,
    }));

    const buildLocalReply = (): string => {
      const lines = [
        `[Silan Local Context Assembly — no live model API key configured]`,
        `Space: ${space.name} (${space.id}) | Weight: ${turnWeight} | Mounted tools: ${toolSelection.tools.length} (${toolSelection.estimatedTokens}t)`,
      ];
      if (situationFrame.activeMandateSummary) lines.push(`Active Mandate: ${situationFrame.activeMandateSummary}`);
      if (synthesis) lines.push(`Living Synthesis: rev ${synthesis.revision}`);
      if (l0.entries.length > 0) lines.push(`L0 Citations: ${l0.entries.map((e) => e.title).join(", ")}`);
      if (reflection && reflection.triggeredFlips.length > 0) {
        lines.push(
          `ALERT: ${reflection.triggeredFlips.length} Deliberation flip(s) triggered (Ring-0 epoch ${epochBefore} -> ${authorityEpoch})!`,
        );
      }
      if (tensionHits.length > 0) {
        lines.push(`Cross-Domain Analogy: ${tensionHits[0].card.predicate} — ${tensionHits[0].card.deNounedSkeleton}`);
      }
      return lines.join("\n");
    };

    const commitTurnIfBasisValid = (mode: "model" | "local_context_only", replyText: string) => {
      const check = validateRunBasis(deps, runBasis);
      if (!check.ok) {
        return { ok: false as const, stalePayload: buildStaleRunBasisPayload(runBasis, check) };
      }
      const redactor = deps.getRedactorForAuth(auth);
      const safePrompt = redactor.size() > 0 ? redactor.redactText(body.prompt) : body.prompt;
      const safeReply = redactor.size() > 0 ? redactor.redactText(replyText) : replyText;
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
      });
      deps.store.emitEvent({
        type: "runtime.turn",
        spaceId: space.id,
        entityId: turnId,
        authorityEpoch: runBasis.authorityEpoch,
        payload: {
          turnWeight,
          mode,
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
      runBasis: {
        authorityEpoch: runBasis.authorityEpoch,
        compartmentGeneration: runBasis.compartmentGeneration,
      },
      staticSystemPrefixSafe: true,
      toolSelection: {
        weight: toolSelection.weight,
        mountedToolNames: toolSelection.tools.map((t) => t.name),
        estimatedTokens: toolSelection.estimatedTokens,
        droppedToolNames: toolSelection.droppedToolNames,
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
        tools: SILAN_TURN_TOOLS,
        explicitWeight: turnWeight,
        thinkingEffort: body.thinkingEffort,
        maxTokens: body.maxTokens,
        sessionId: conversationId,
        apiKey,
        signal: c.req.raw.signal,
      });

      if (body.stream) {
        const enc = new TextEncoder();
        const safeMeta = turnRedactor.redactUnknown(meta);
        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            try {
              controller.enqueue(enc.encode(formatSseFrame("meta", safeMeta)));
              for await (const ev of handle.events) {
                if (ev.type === "text_delta") {
                  const safeDelta = turnRedactor.pushText(ev.delta);
                  if (safeDelta) controller.enqueue(enc.encode(formatSseFrame("text_delta", { delta: safeDelta })));
                } else if (ev.type === "thinking_delta") {
                  const safeThink = turnRedactor.pushThinking(ev.delta);
                  if (safeThink) controller.enqueue(enc.encode(formatSseFrame("thinking_delta", { delta: safeThink })));
                } else if (ev.type === "tool_call") {
                  controller.enqueue(
                    enc.encode(formatSseFrame("tool_call", { toolCall: turnRedactor.redactUnknown(ev.toolCall) })),
                  );
                } else if (ev.type === "done") {
                  const tailThink = turnRedactor.flushThinking();
                  if (tailThink) controller.enqueue(enc.encode(formatSseFrame("thinking_delta", { delta: tailThink })));
                  const tailText = turnRedactor.flushText();
                  if (tailText) controller.enqueue(enc.encode(formatSseFrame("text_delta", { delta: tailText })));
                  const safeResult = turnRedactor.redactUnknown(ev.result);
                  const committed = commitTurnIfBasisValid("model", safeResult.text);
                  if (!committed.ok) {
                    controller.enqueue(enc.encode(formatSseFrame("error", { ...committed.stalePayload, status: 409 })));
                  } else {
                    controller.enqueue(
                      enc.encode(
                        formatSseFrame("done", {
                          ...safeMeta,
                          mode: "model",
                          modelResult: safeResult,
                          replyText: safeResult.text,
                        }),
                      ),
                    );
                  }
                } else if (ev.type === "error") {
                  const tailText = turnRedactor.flushText();
                  if (tailText) controller.enqueue(enc.encode(formatSseFrame("text_delta", { delta: tailText })));
                  const errorInfo = mapModelErrorToPlainInfo(new Error(ev.errorMessage), {
                    provider,
                    redactor: deps.getRedactorForAuth(auth),
                    locale: body.locale,
                  });
                  controller.enqueue(
                    enc.encode(
                      formatSseFrame("error", {
                        error: scrubErrorPatterns(turnRedactor.redactText(ev.errorMessage)),
                        degraded: true,
                        errorInfo,
                        availability: classifyOperationAvailability("cloud_llm_turn", body.locale),
                      }),
                    ),
                  );
                }
              }
            } catch (err) {
              const rawMsg = err instanceof Error ? err.message : "StreamFailed";
              const errorInfo = mapModelErrorToPlainInfo(err, {
                provider,
                redactor: deps.getRedactorForAuth(auth),
                locale: body.locale,
              });
              controller.enqueue(
                enc.encode(
                  formatSseFrame("error", {
                    error: scrubErrorPatterns(turnRedactor.redactText(rawMsg)),
                    degraded: true,
                    errorInfo,
                    availability: classifyOperationAvailability("cloud_llm_turn", body.locale),
                  }),
                ),
              );
            } finally {
              turnRedactor.clear();
              controller.close();
            }
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" },
        });
      }

      const rawResult = await handle.result();
      const safeResult = turnRedactor.redactUnknown(rawResult);
      const safeMeta = turnRedactor.redactUnknown(meta);
      turnRedactor.clear();
      const committed = commitTurnIfBasisValid("model", safeResult.text);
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
      const msg = scrubErrorPatterns(turnRedactor.redactText(err instanceof Error ? err.message : "ModelTurnFailed"));
      const errorInfo = mapModelErrorToPlainInfo(err, {
        provider,
        redactor: deps.getRedactorForAuth(auth),
        locale: body.locale,
      });
      turnRedactor.clear();
      const payload = {
        error: msg,
        degraded: true,
        errorInfo,
        availability: classifyOperationAvailability("cloud_llm_turn", body.locale),
      };
      if (err instanceof BudgetExceededError) return c.json(payload, 402);
      if (msg.includes("ModelNotFound")) return c.json(payload, 404);
      const status =
        errorInfo.httpStatus && errorInfo.httpStatus >= 400 && errorInfo.httpStatus < 600
          ? (errorInfo.httpStatus as 400 | 401 | 402 | 403 | 404 | 429 | 502 | 503)
          : 502;
      return c.json(payload, status);
    }
  });
}
