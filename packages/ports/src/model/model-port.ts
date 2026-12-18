import crypto from "node:crypto";
import type {
  Api,
  AssistantMessage,
  CacheRetention,
  Model,
  Models,
  SimpleStreamOptions,
  ThinkingLevel,
} from "@earendil-works/pi-ai";
import { clampThinkingLevel } from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import type { SpendBudgetConfig, SpendRecord, TurnWeight } from "../../../contracts/src/index.ts";
import type { OutputRedactor } from "../../../secrets/src/index.ts";
import type { ResolvedContextWindow } from "./context-window.ts";
import { resolveContextWindow } from "./context-window.ts";
import {
  registerOpenAiCompatibleProvider,
  resolveOpenAiCompatibleEnvConfig,
  type OpenAiCompatibleConfig,
  type OpenAiCompatibleProviderHandle,
} from "./openai-compatible.ts";
import { estimateConservativeTurnCostUsd, SpendTracker } from "./spend-tracker.ts";
import {
  buildPiContext,
  computeFinalTurnUsageSummary,
  createStreamingChunkRedactor,
  extractAssistantMessageParts,
  linkAbortSignal,
  type NormalizedTurnBounds,
  summarizeModelUsage,
  validateTurnRequestBounds,
} from "./stream-helpers.ts";
import type { ToolSelectionResult } from "./turn-routing.ts";
import { buildCacheSafePrompt, classifyTurnWeight, estimateTokens, selectTurnTools } from "./turn-routing.ts";
import type {
  ModelPortOptions,
  ModelProbeResult,
  ModelStreamEvent,
  ModelStreamHandle,
  ModelTurnRequest,
  ModelTurnResult,
} from "./types.ts";

export type {
  ModelPortOptions,
  ModelProbeResult,
  ModelStreamEvent,
  ModelStreamHandle,
  ModelTurnMessage,
  ModelTurnRequest,
  ModelTurnResult,
  ModelTurnUsageSummary,
} from "./types.ts";

/**
 * Neutral multi-provider ModelPort over @earendil-works/pi-ai:
 * unified streaming, thinking effort, context window resolution, cache & USD spend accounting,
 * and 2-tier lazy tool mounting with cache-safe prompt prefix enforcement.
 */
export class ModelPort {
  private modelsInstance: Models | null;
  private readonly openAiCompatibleConfig?: OpenAiCompatibleConfig;
  private openAiCompatibleHandle: OpenAiCompatibleProviderHandle | null = null;
  private readonly contextWindowOverrides?: Readonly<Record<string, number>>;
  private readonly spendTracker: SpendTracker;
  private readonly redactor?: OutputRedactor;
  private readonly nowMs: () => number;
  private readonly defaultCacheRetention: CacheRetention;

  constructor(opts?: ModelPortOptions) {
    this.modelsInstance = opts?.models ?? null;
    this.openAiCompatibleConfig = opts?.openAiCompatible;
    this.contextWindowOverrides = opts?.contextWindowOverrides;
    this.redactor = opts?.redactor;
    this.nowMs = opts?.nowMs ?? (() => Date.now());
    this.defaultCacheRetention = opts?.defaultCacheRetention ?? "short";
    if (
      this.defaultCacheRetention !== "none" &&
      this.defaultCacheRetention !== "short" &&
      this.defaultCacheRetention !== "long"
    ) {
      throw new Error("InvalidCacheRetention: defaultCacheRetention must be 'none', 'short', or 'long'");
    }
    this.spendTracker = new SpendTracker({
      budget: opts?.budget,
      nowMs: this.nowMs,
      onRecord: opts?.onSpendRecord,
      initialRecords: opts?.initialSpendRecords,
      spendStore: opts?.spendStore,
    });
  }

  private getModels(): Models {
    if (!this.modelsInstance) {
      const built = builtinModels();
      const compatCfg = this.openAiCompatibleConfig ?? resolveOpenAiCompatibleEnvConfig();
      if (compatCfg) {
        this.openAiCompatibleHandle = registerOpenAiCompatibleProvider(built, compatCfg);
      }
      this.modelsInstance = built;
    } else if (this.openAiCompatibleConfig && !this.openAiCompatibleHandle && "setProvider" in this.modelsInstance) {
      this.openAiCompatibleHandle = registerOpenAiCompatibleProvider(
        this.modelsInstance as ReturnType<typeof builtinModels>,
        this.openAiCompatibleConfig,
      );
    }
    return this.modelsInstance;
  }

  private lookupOrSynthesizeModel(models: Models, provider: string, modelId: string): Model<Api> | undefined {
    const existing = models.getModel(provider, modelId);
    if (existing) return existing;
    if (this.openAiCompatibleHandle && this.openAiCompatibleHandle.providerId === provider) {
      return this.openAiCompatibleHandle.ensureModel(modelId);
    }
    return undefined;
  }

  resolveContextWindow(provider: string | undefined, modelId: string): ResolvedContextWindow {
    return resolveContextWindow({
      provider,
      modelId,
      overrides: this.contextWindowOverrides,
      models: this.getModels(),
    });
  }

  setBudget(budget: SpendBudgetConfig): void {
    this.spendTracker.setBudget(budget);
  }

  getBudgetStatus() {
    return this.spendTracker.getBudgetStatus();
  }

  getSpendRecords(): readonly SpendRecord[] {
    return this.spendTracker.getRecords();
  }

  private sanitizeError(err: unknown): string {
    const raw = err instanceof Error ? err.message : String(err);
    return this.redactor ? this.redactor.redactText(raw) : raw;
  }

  streamTurn(req: ModelTurnRequest): ModelStreamHandle {
    // 1. Enforce static prompt prefix cache safety (zero minute/second timestamps)
    const promptSlots = buildCacheSafePrompt({
      staticPrefix: req.staticSystemPrefix,
      dynamicContext: req.dynamicContext,
    });

    // 2. Classify turn weight & apply 2-tier lazy tool mounting
    const hasAttachments = (req.images?.length ?? 0) > 0;
    const turnWeight = classifyTurnWeight({
      text: req.userText,
      hasAttachments,
      explicitWeight: req.explicitWeight,
    });
    const toolSelection = selectTurnTools(req.tools ?? [], turnWeight, {
      maxLightweightTokens: req.maxLightweightToolTokens,
    });

    // 3. Validate & normalize request bounds and resolve model from pi-ai Models collection
    const bounds = validateTurnRequestBounds(req, this.defaultCacheRetention);
    const models = this.getModels();
    const foundModel = this.lookupOrSynthesizeModel(models, bounds.provider, bounds.modelId);
    if (!foundModel) {
      throw new Error(`ModelNotFound: provider=${bounds.provider} modelId=${bounds.modelId}`);
    }
    const model = foundModel;
    const contextWindow = this.resolveContextWindow(bounds.provider, bounds.modelId);

    // 4. Compute effective thinking level & reserve conservative worst-case spend pre-flight
    let effectiveReasoning: ThinkingLevel | undefined;
    if (req.thinkingEffort && req.thinkingEffort !== "off" && model.reasoning) {
      const clamped = clampThinkingLevel(model, req.thinkingEffort);
      if (clamped !== "off") {
        effectiveReasoning = clamped;
      }
    }

    const historyTokens = (req.history ?? []).reduce((sum, h) => {
      if (typeof h.content === "string") return sum + estimateTokens(h.content);
      return sum + h.content.reduce((s, b) => s + (b.type === "text" ? estimateTokens(b.text) : 1000), 0);
    }, 0);
    const estInputTokens =
      estimateTokens(promptSlots.systemPrompt) +
      estimateTokens(promptSlots.dynamicTurnContext ?? "") +
      estimateTokens(req.userText) +
      toolSelection.estimatedTokens +
      historyTokens +
      (req.images?.length ?? 0) * 1000;
    const conservativeCost = estimateConservativeTurnCostUsd({
      model,
      estimatedInputTokens: estInputTokens,
      maxOutputTokens: req.maxTokens,
      reasoning: effectiveReasoning,
      cacheRetention: bounds.cacheRetention,
    });
    // Caller-supplied estimatedMinCostUsd can raise the floor reservation, never weaken conservativeCost.
    const reserveUsd = Math.max(conservativeCost, req.estimatedMinCostUsd ?? 0);
    const releaseReservation = this.spendTracker.reserve({
      taskId: bounds.taskId,
      estimatedCostUsd: reserveUsd,
    });

    try {
      return this.dispatchStreamTurn(req, {
        models,
        model,
        bounds,
        contextWindow,
        promptSlots,
        turnWeight,
        toolSelection,
        estInputTokens,
        effectiveReasoning,
        releaseReservation,
      });
    } catch (err) {
      releaseReservation();
      throw err;
    }
  }

  private dispatchStreamTurn(
    req: ModelTurnRequest,
    prepared: {
      models: Models;
      model: Model<Api>;
      bounds: NormalizedTurnBounds;
      contextWindow: ResolvedContextWindow;
      promptSlots: { systemPrompt: string; dynamicTurnContext?: string };
      turnWeight: TurnWeight;
      toolSelection: ToolSelectionResult;
      estInputTokens: number;
      effectiveReasoning?: ThinkingLevel;
      releaseReservation: () => void;
    },
  ): ModelStreamHandle {
    const {
      models,
      model,
      bounds,
      contextWindow,
      promptSlots,
      turnWeight,
      toolSelection,
      estInputTokens,
      effectiveReasoning,
      releaseReservation,
    } = prepared;

    // 5. Build pi-ai Context (dynamic slot appended to user turn, never mutating static systemPrompt)
    const now = this.nowMs();
    const piContext = buildPiContext({
      model,
      promptSlots,
      userText: req.userText,
      images: req.images,
      history: req.history,
      toolSelection,
      nowMs: now,
    });

    const linkedAbort = linkAbortSignal(req.signal);
    const streamOptions: SimpleStreamOptions = {
      temperature: req.temperature,
      maxTokens: req.maxTokens,
      cacheRetention: bounds.cacheRetention,
      sessionId: req.sessionId,
      apiKey: req.apiKey,
      signal: linkedAbort.controller.signal,
    };
    if (effectiveReasoning) {
      streamOptions.reasoning = effectiveReasoning;
    }

    let reservationReleased = false;
    let spendSettledCleanly = false;
    const releaseOnce = (forceRelease = false) => {
      linkedAbort.cleanup();
      if (reservationReleased) return;
      // Fail closed: if spend recording threw after a dispatched provider call, keep the reservation held
      // so billed spend can never reset to $0.
      if (!forceRelease && !spendSettledCleanly) return;
      reservationReleased = true;
      releaseReservation();
    };

    const startMs = this.nowMs();
    let piStream: ReturnType<Models["streamSimple"]>;
    try {
      piStream = models.streamSimple(model, piContext, streamOptions);
    } catch (err) {
      releaseOnce(true);
      throw err;
    }

    let resolveResult!: (value: ModelTurnResult) => void;
    let rejectResult!: (reason: unknown) => void;
    const resultPromise = new Promise<ModelTurnResult>((res, rej) => {
      resolveResult = res;
      rejectResult = rej;
    });
    // Prevent unhandled rejection if caller only consumes events iterable.
    resultPromise.catch(() => {});

    const self = this;
    let sawProviderActivity = false;
    let emittedOutputChars = 0;
    let spendRecordPromise: Promise<SpendRecord | null> | null = null;

    const recordTurnSpendOnce = (
      msg: AssistantMessage | undefined,
      allowActivityFallback: boolean,
    ): Promise<SpendRecord | null> => {
      if (spendRecordPromise) return spendRecordPromise;
      spendRecordPromise = (async () => {
        const usageSummary = computeFinalTurnUsageSummary({
          model,
          msg,
          allowActivityFallback,
          sawProviderActivity,
          emittedOutputChars,
          estInputTokens,
        });
        if (!usageSummary) {
          spendSettledCleanly = true;
          return null;
        }
        const recorded = await self.spendTracker.recordSpend({
          id: `sp_${crypto.randomUUID()}`,
          spaceId: bounds.spaceId,
          taskId: bounds.taskId,
          provider: bounds.provider,
          model: bounds.modelId,
          inputTokens: usageSummary.inputTokens,
          outputTokens: usageSummary.outputTokens,
          cacheReadTokens: usageSummary.cacheReadTokens,
          cacheWriteTokens: usageSummary.cacheWriteTokens,
          costUsd: usageSummary.costUsd,
          cachedRatio: usageSummary.cachedRatio,
          turnWeight,
          recordedAtMs: Math.max(0, Math.floor(self.nowMs())),
        });
        spendSettledCleanly = true;
        return recorded;
      })();
      return spendRecordPromise;
    };

    // Background settlement ensures unconsumed or cancelled handles still record billed usage
    // before releasing the in-flight reservation.
    void piStream.result().then(
      async (msg) => {
        const isFailure = msg.stopReason === "error" || msg.stopReason === "aborted";
        try {
          await recordTurnSpendOnce(msg, isFailure);
        } catch {
          // Active consumers surface persistence failures via finalizeAssistantMessage/generateEvents.
        } finally {
          releaseOnce();
        }
      },
      () => {
        releaseOnce();
      },
    );

    async function* generateEvents(): AsyncGenerator<ModelStreamEvent> {
      const textStream = createStreamingChunkRedactor(self.redactor);
      const thinkingStream = createStreamingChunkRedactor(self.redactor);
      let settled = false;
      try {
        for await (const ev of piStream) {
          if (ev.type === "start") {
            sawProviderActivity = true;
          } else if (ev.type === "text_delta") {
            sawProviderActivity = true;
            emittedOutputChars += ev.delta.length;
            const safe = textStream.push(ev.delta);
            if (safe) yield { type: "text_delta", delta: safe };
          } else if (ev.type === "thinking_delta") {
            sawProviderActivity = true;
            emittedOutputChars += ev.delta.length;
            const safe = thinkingStream.push(ev.delta);
            if (safe) yield { type: "thinking_delta", delta: safe };
          } else if (ev.type === "toolcall_start" || ev.type === "toolcall_delta") {
            sawProviderActivity = true;
            if (ev.type === "toolcall_delta") emittedOutputChars += ev.delta.length;
          } else if (ev.type === "toolcall_end") {
            sawProviderActivity = true;
            const safeCall = self.redactor ? self.redactor.redactUnknown(ev.toolCall) : ev.toolCall;
            yield { type: "tool_call", toolCall: safeCall };
          } else if (ev.type === "done") {
            const tailThinking = thinkingStream.flush();
            if (tailThinking) yield { type: "thinking_delta", delta: tailThinking };
            const tailText = textStream.flush();
            if (tailText) yield { type: "text_delta", delta: tailText };
            const turnResult = await finalizeAssistantMessage(ev.message);
            settled = true;
            resolveResult(turnResult);
            yield { type: "done", result: turnResult };
            return;
          } else if (ev.type === "error") {
            settled = true;
            await recordTurnSpendOnce(ev.error, true).catch(() => {});
            releaseOnce();
            const msg = self.sanitizeError(ev.error.errorMessage ?? `ModelError:${ev.reason}`);
            rejectResult(new Error(msg));
            yield { type: "error", errorMessage: msg };
            return;
          }
        }
        const tailThinking = thinkingStream.flush();
        if (tailThinking) yield { type: "thinking_delta", delta: tailThinking };
        const tailText = textStream.flush();
        if (tailText) yield { type: "text_delta", delta: tailText };
        const finalMsg = await piStream.result();
        if (finalMsg.stopReason === "error" || finalMsg.stopReason === "aborted") {
          settled = true;
          await recordTurnSpendOnce(finalMsg, true).catch(() => {});
          releaseOnce();
          const msg = self.sanitizeError(finalMsg.errorMessage ?? `ModelError:${finalMsg.stopReason}`);
          rejectResult(new Error(msg));
          yield { type: "error", errorMessage: msg };
          return;
        }
        const turnResult = await finalizeAssistantMessage(finalMsg);
        settled = true;
        resolveResult(turnResult);
        yield { type: "done", result: turnResult };
      } catch (err) {
        settled = true;
        if (!linkedAbort.controller.signal.aborted) {
          linkedAbort.controller.abort(err instanceof Error ? err : new Error(String(err)));
        }
        try {
          const settledMsg = await piStream.result();
          await recordTurnSpendOnce(settledMsg, true);
        } catch {
          // Best-effort settlement on unexpected stream throw
        }
        releaseOnce();
        const msg = self.sanitizeError(err);
        rejectResult(new Error(msg));
        yield { type: "error", errorMessage: msg };
      } finally {
        if (!settled) {
          settled = true;
          if (!linkedAbort.controller.signal.aborted) {
            linkedAbort.controller.abort(new Error("StreamAbandonedByCaller"));
          }
          // Keep reservation held until piStream actually settles and its usage is recorded!
          try {
            const settledMsg = await piStream.result();
            await recordTurnSpendOnce(settledMsg, true);
          } catch {
            // Best-effort settlement on early caller exit
          }
          rejectResult(new Error("StreamAbandonedByCaller"));
        }
        releaseOnce();
      }
    }

    async function finalizeAssistantMessage(msg: AssistantMessage): Promise<ModelTurnResult> {
      const endMs = self.nowMs();
      const parts = extractAssistantMessageParts(msg);
      const usageSummary = summarizeModelUsage(model, msg.usage);
      const spendRecord = await recordTurnSpendOnce(msg, false);
      releaseOnce();
      if (!spendRecord) {
        throw new Error("SpendRecordUnavailable: completed turn failed to record spend");
      }

      return {
        provider: bounds.provider,
        modelId: bounds.modelId,
        text: self.redactor ? self.redactor.redactText(parts.text) : parts.text,
        thinking: self.redactor ? self.redactor.redactText(parts.thinking) : parts.thinking,
        toolCalls: self.redactor ? parts.toolCalls.map((tc) => self.redactor!.redactUnknown(tc)) : parts.toolCalls,
        stopReason: msg.stopReason,
        turnWeight,
        mountedToolNames: toolSelection.tools.map((t) => t.name),
        estimatedToolSchemaTokens: toolSelection.estimatedTokens,
        contextWindow,
        usage: usageSummary,
        spendRecord,
        latencyMs: Math.max(0, endMs - startMs),
      };
    }

    let consumed = false;
    const events: AsyncIterable<ModelStreamEvent> = {
      [Symbol.asyncIterator]() {
        if (consumed) {
          throw new Error("ModelStreamAlreadyConsumed: events iterable may only be consumed once");
        }
        consumed = true;
        return generateEvents();
      },
    };

    return {
      turnWeight,
      toolSelection,
      contextWindow,
      events,
      async result(): Promise<ModelTurnResult> {
        if (!consumed) {
          for await (const _ of events) {
            // Drain stream to completion
          }
        }
        return resultPromise;
      },
    };
  }

  async completeTurn(req: ModelTurnRequest): Promise<ModelTurnResult> {
    return this.streamTurn(req).result();
  }

  /**
   * Live/transport connectivity probe for verifying real provider credentials or mock transports.
   * Never leaks the supplied API key in its return value or error message.
   */
  async probeModel(params: {
    provider: string;
    modelId: string;
    apiKey?: string;
    timeoutMs?: number;
    prompt?: string;
  }): Promise<ModelProbeResult> {
    const startMs = this.nowMs();
    const contextWindow = this.resolveContextWindow(params.provider, params.modelId);
    const controller = new AbortController();
    const timer =
      params.timeoutMs && params.timeoutMs > 0
        ? setTimeout(() => controller.abort(new Error("ProbeTimeout")), params.timeoutMs)
        : null;

    try {
      const turn = await this.completeTurn({
        provider: params.provider,
        modelId: params.modelId,
        staticSystemPrefix: "You are a connectivity probe. Reply tersely.",
        userText: params.prompt ?? "Reply with OK.",
        explicitWeight: "lightweight",
        maxTokens: 16,
        apiKey: params.apiKey,
        signal: controller.signal,
      });
      return {
        ok: true,
        provider: params.provider,
        modelId: params.modelId,
        contextWindow,
        latencyMs: Math.max(0, this.nowMs() - startMs),
        text: turn.text,
        usage: turn.usage,
      };
    } catch (err) {
      let message = this.sanitizeError(err);
      if (params.apiKey && params.apiKey.length >= 4 && message.includes(params.apiKey)) {
        message = message.split(params.apiKey).join("[REDACTED:probe_api_key]");
      }
      return {
        ok: false,
        provider: params.provider,
        modelId: params.modelId,
        contextWindow,
        latencyMs: Math.max(0, this.nowMs() - startMs),
        error: message,
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

export function createModelPort(opts?: ModelPortOptions): ModelPort {
  return new ModelPort(opts);
}
