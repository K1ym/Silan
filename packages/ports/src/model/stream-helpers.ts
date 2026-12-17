import type {
  Api,
  AssistantMessage,
  CacheRetention,
  Context,
  ImageContent,
  Message,
  Model,
  TextContent,
  Tool,
  ToolCall,
  Usage,
} from "@earendil-works/pi-ai";
import { calculateCost } from "@earendil-works/pi-ai";
import { IdSchema, SpaceIdSchema } from "../../../contracts/src/index.ts";
import type { OutputRedactor } from "../../../secrets/src/index.ts";
import type { ModelTurnMessage, ModelTurnRequest, ModelTurnUsageSummary } from "./types.ts";
import type { ToolSelectionResult } from "./turn-routing.ts";

export interface NormalizedTurnBounds {
  provider: string;
  modelId: string;
  spaceId: string | null;
  taskId: string | undefined;
  cacheRetention: CacheRetention;
}

/**
 * Validates and normalizes all request identifiers and numeric/cache bounds pre-flight
 * so SpendRecordSchema.parse() can never fail after a provider call has been dispatched.
 */
export function validateTurnRequestBounds(
  req: ModelTurnRequest,
  defaultCacheRetention: CacheRetention,
): NormalizedTurnBounds {
  const provider = typeof req.provider === "string" ? req.provider.trim() : "";
  if (provider.length < 1 || provider.length > 64) {
    throw new Error("InvalidProvider: provider must be a non-empty string (1..64 chars)");
  }
  const modelId = typeof req.modelId === "string" ? req.modelId.trim() : "";
  if (modelId.length < 1 || modelId.length > 128) {
    throw new Error("InvalidModelId: modelId must be a non-empty string (1..128 chars)");
  }

  let spaceId: string | null = null;
  if (req.spaceId !== undefined && req.spaceId !== null) {
    const parsedSpace = SpaceIdSchema.safeParse(req.spaceId);
    if (!parsedSpace.success) {
      throw new Error("InvalidSpaceId: spaceId must be a valid identifier (1..128 chars, no control chars)");
    }
    spaceId = parsedSpace.data;
  }

  let taskId: string | undefined;
  if (req.taskId !== undefined) {
    const parsedTask = IdSchema.safeParse(req.taskId);
    if (!parsedTask.success) {
      throw new Error("InvalidTaskId: taskId must be a valid identifier (1..128 chars, no control chars)");
    }
    taskId = parsedTask.data;
  }

  const cacheRetention = req.cacheRetention ?? defaultCacheRetention;
  if (cacheRetention !== "none" && cacheRetention !== "short" && cacheRetention !== "long") {
    throw new Error("InvalidCacheRetention: cacheRetention must be 'none', 'short', or 'long'");
  }

  if (req.maxTokens !== undefined) {
    if (typeof req.maxTokens !== "number" || !Number.isSafeInteger(req.maxTokens) || req.maxTokens <= 0) {
      throw new Error("InvalidMaxTokens: maxTokens must be a positive safe integer");
    }
  }
  if (req.estimatedMinCostUsd !== undefined) {
    if (
      typeof req.estimatedMinCostUsd !== "number" ||
      !Number.isFinite(req.estimatedMinCostUsd) ||
      req.estimatedMinCostUsd < 0
    ) {
      throw new Error("InvalidEstimatedMinCostUsd: estimatedMinCostUsd must be a non-negative finite number");
    }
  }
  if (req.temperature !== undefined) {
    if (typeof req.temperature !== "number" || !Number.isFinite(req.temperature) || req.temperature < 0) {
      throw new Error("InvalidTemperature: temperature must be a non-negative finite number");
    }
  }

  return { provider, modelId, spaceId, taskId, cacheRetention };
}

export function buildPiContext(params: {
  model: Model<Api>;
  promptSlots: { systemPrompt: string; dynamicTurnContext?: string };
  userText: string;
  images?: readonly ImageContent[];
  history?: readonly ModelTurnMessage[];
  toolSelection: ToolSelectionResult;
  nowMs: number;
}): Context {
  const { model, promptSlots, userText, images, history, toolSelection, nowMs } = params;
  const messages: Message[] = [];
  for (const h of history ?? []) {
    if (h.role === "user") {
      messages.push({ role: "user", content: h.content, timestamp: h.timestampMs ?? nowMs });
    } else {
      const text =
        typeof h.content === "string"
          ? h.content
          : h.content
              .filter((b): b is TextContent => b.type === "text")
              .map((b) => b.text)
              .join("");
      messages.push({
        role: "assistant",
        content: [{ type: "text", text }],
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "stop",
        timestamp: h.timestampMs ?? nowMs,
      });
    }
  }

  const userTextPayload = promptSlots.dynamicTurnContext
    ? `${promptSlots.dynamicTurnContext}\n\n${userText}`
    : userText;

  const userContent: string | Array<TextContent | ImageContent> =
    images && images.length > 0 ? [{ type: "text", text: userTextPayload }, ...images] : userTextPayload;

  messages.push({ role: "user", content: userContent, timestamp: nowMs });

  const piTools: Tool[] | undefined =
    toolSelection.tools.length > 0
      ? toolSelection.tools.map((t) => ({
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        }))
      : undefined;

  return {
    systemPrompt: promptSlots.systemPrompt,
    messages,
    tools: piTools,
  };
}

function toSafeNonNegInt(n: number | undefined): number {
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) return 0;
  return Math.min(Number.MAX_SAFE_INTEGER, Math.ceil(n));
}

export function summarizeModelUsage(model: Model<Api>, usage: Usage | undefined): ModelTurnUsageSummary {
  const inputTokens = toSafeNonNegInt(usage?.input);
  const outputTokens = toSafeNonNegInt(usage?.output);
  const cacheReadTokens = toSafeNonNegInt(usage?.cacheRead);
  const cacheWriteTokens = toSafeNonNegInt(usage?.cacheWrite);
  const summedTokens = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
  const totalTokens = usage?.totalTokens !== undefined ? Math.max(summedTokens, toSafeNonNegInt(usage.totalTokens)) : summedTokens;
  const totalPromptTokens = inputTokens + cacheReadTokens + cacheWriteTokens;
  const cachedRatio = totalPromptTokens > 0 ? Math.min(1, Math.max(0, cacheReadTokens / totalPromptTokens)) : 0;

  let costUsd = typeof usage?.cost?.total === "number" && Number.isFinite(usage.cost.total) && usage.cost.total >= 0 ? usage.cost.total : 0;
  if (costUsd === 0 && usage && (inputTokens > 0 || outputTokens > 0 || cacheReadTokens > 0 || cacheWriteTokens > 0)) {
    const computed = calculateCost(model, {
      ...usage,
      input: inputTokens,
      output: outputTokens,
      cacheRead: cacheReadTokens,
      cacheWrite: cacheWriteTokens,
      totalTokens,
      cost: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        total: 0,
      },
    });
    costUsd = Number.isFinite(computed.total) && computed.total >= 0 ? computed.total : 0;
  }
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens,
    cachedRatio,
    costUsd: Math.max(0, costUsd),
  };
}

/**
 * Computes the final spend usage summary for either a completed turn or a failed/aborted/abandoned turn.
 * For failed/aborted turns:
 * - Always preserves provider-reported usage (e.g., Anthropic message_start input tokens).
 * - If output tokens were reported as 0 despite observed streamed output, adds an estimated output count.
 * - If the provider reported 0 usage (e.g., trailing-usage OpenAI streams cut short mid-response)
 *   after provider activity had already begun, falls back to estimated input + streamed output tokens.
 * - Returns null only when a failed/aborted turn reported 0 usage and had zero provider activity.
 */
export function computeFinalTurnUsageSummary(params: {
  model: Model<Api>;
  msg: AssistantMessage | undefined;
  allowActivityFallback: boolean;
  sawProviderActivity: boolean;
  emittedOutputChars: number;
  estInputTokens: number;
}): ModelTurnUsageSummary | null {
  const { model, msg, allowActivityFallback, sawProviderActivity, emittedOutputChars, estInputTokens } = params;
  let usageSummary = summarizeModelUsage(model, msg?.usage);
  const parts = msg ? extractAssistantMessageParts(msg) : null;
  const msgOutputChars = parts ? parts.text.length + parts.thinking.length : 0;
  const observedOutputChars = Math.max(emittedOutputChars, msgOutputChars);
  const hasToolCalls = (parts?.toolCalls.length ?? 0) > 0;
  const hadActivity = sawProviderActivity || observedOutputChars > 0 || hasToolCalls || Boolean(msg?.responseId);

  const hasReportedUsage =
    usageSummary.costUsd > 0 ||
    usageSummary.inputTokens > 0 ||
    usageSummary.outputTokens > 0 ||
    usageSummary.cacheReadTokens > 0 ||
    usageSummary.cacheWriteTokens > 0;

  if (allowActivityFallback) {
    if (!hasReportedUsage) {
      if (!hadActivity) return null;
      const estOut = observedOutputChars > 0 ? Math.max(1, Math.ceil(observedOutputChars / 4)) : 0;
      const input = Math.max(0, Math.ceil(estInputTokens));
      if (input === 0 && estOut === 0) return null;
      usageSummary = summarizeModelUsage(model, {
        input,
        output: estOut,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: input + estOut,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      });
    } else if (usageSummary.outputTokens === 0 && observedOutputChars > 0) {
      const estOut = Math.max(1, Math.ceil(observedOutputChars / 4));
      const recomputed = summarizeModelUsage(model, {
        input: usageSummary.inputTokens,
        output: estOut,
        cacheRead: usageSummary.cacheReadTokens,
        cacheWrite: usageSummary.cacheWriteTokens,
        totalTokens:
          usageSummary.inputTokens + estOut + usageSummary.cacheReadTokens + usageSummary.cacheWriteTokens,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      });
      usageSummary = {
        ...recomputed,
        costUsd: Math.max(usageSummary.costUsd, recomputed.costUsd),
      };
    }
  }

  return usageSummary;
}

export function linkAbortSignal(external?: AbortSignal): {
  controller: AbortController;
  cleanup: () => void;
} {
  const controller = new AbortController();
  if (!external) {
    return { controller, cleanup: () => {} };
  }
  const onAbort = () => {
    if (!controller.signal.aborted) {
      controller.abort(external.reason ?? new Error("RequestAborted"));
    }
  };
  if (external.aborted) {
    onAbort();
    return { controller, cleanup: () => {} };
  }
  external.addEventListener("abort", onAbort, { once: true });
  return {
    controller,
    cleanup: () => external.removeEventListener("abort", onAbort),
  };
}

export function extractAssistantMessageParts(msg: AssistantMessage): {
  text: string;
  thinking: string;
  toolCalls: ToolCall[];
} {
  const textParts: string[] = [];
  const thinkingParts: string[] = [];
  const toolCalls: ToolCall[] = [];
  for (const block of msg.content) {
    if (block.type === "text") textParts.push(block.text);
    else if (block.type === "thinking") thinkingParts.push(block.thinking);
    else if (block.type === "toolCall") toolCalls.push(block);
  }
  return {
    text: textParts.join(""),
    thinking: thinkingParts.join(""),
    toolCalls,
  };
}

export function createStreamingChunkRedactor(redactor?: OutputRedactor): {
  push(chunk: string): string;
  flush(): string;
} {
  let buf = "";
  return {
    push(chunk: string): string {
      if (!redactor || redactor.size() === 0) return chunk;
      buf += chunk;
      const step = redactor.redactSafeStreamingPrefix(buf);
      buf = step.remainder;
      return step.emitted;
    },
    flush(): string {
      if (!buf) return "";
      const out = redactor ? redactor.redactText(buf) : buf;
      buf = "";
      return out;
    },
  };
}
