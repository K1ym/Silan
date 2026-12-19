import type { TurnWeight } from "../../../contracts/src/index.ts";

export const LIGHTWEIGHT_TOOL_SCHEMA_TOKEN_BUDGET = 1500;

export interface TurnToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  tier: "core" | "heavy";
  priority?: number;
  /** Single source of truth indicating this tool mutates mounted files (gated by Bot `allowFileWrite`). */
  requiresFileWrite?: boolean;
}

export interface ToolSelectionResult {
  weight: TurnWeight;
  tools: TurnToolDefinition[];
  estimatedTokens: number;
  droppedToolNames: string[];
}

export interface ClassifyTurnWeightInput {
  text: string;
  hasAttachments?: boolean;
  explicitWeight?: TurnWeight;
  forceHeavy?: boolean;
}

const utf8Encoder = new TextEncoder();

/**
 * Conservative token estimator that accounts for both English/JSON and CJK UTF-8 density
 * so schema budgets are never underestimated.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  const byteLen = utf8Encoder.encode(text).byteLength;
  return Math.ceil(byteLen / 3.2);
}

export function estimateToolSchemaTokens(tools: readonly TurnToolDefinition[]): number {
  let total = 0;
  for (const t of tools) {
    const serialized = JSON.stringify({
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    });
    total += estimateTokens(serialized) + 8;
  }
  return total;
}

const GREETING_OR_ACK_RX =
  /^(?:hi|hello|hey|yo|sup|ok|okay|k|yes|yeah|yep|no|nope|sure|thanks|thank you|thx|got it|sounds good|continue|go on|good morning|good night|ping|你好|您好|嗨|哈喽|早|早安|晚安|收到|好的|好|行|嗯|明白|知道了|谢谢|感谢|继续|没问题|确认|可以)[!！.。?？~～\s]*$/i;

const HEAVY_INTENT_RX =
  /(?:```|https?:\/\/|\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+|\.[a-z0-9]{1,5}\b|\b(?:analyze|analyse|refactor|review|compare|calculate|summarize|write|edit|patch|search|read|debug|plan|design|audit|implement|fix|build|test|run|execute|deploy|convert|parse|extract|fetch|translate|schedule|budget|draft|proofread|polish|rewrite|outline)\b|分析|整理|复算|总结|修改|重构|搜索|读取|对比|审计|实现|修复|执行|解析|提取|草拟|核对|生成|翻译|润色|规划|排期|报价|记账|改写|起草|预算|核算|校对)/i;

/**
 * Classifies a user turn into lightweight (greeting / quick ack) vs heavyweight (tool/file/analysis).
 */
export function classifyTurnWeight(input: ClassifyTurnWeightInput): TurnWeight {
  if (input.explicitWeight) return input.explicitWeight;
  if (input.forceHeavy || input.hasAttachments) return "heavyweight";

  const trimmed = input.text.trim();
  if (trimmed.length === 0) return "lightweight";
  if (GREETING_OR_ACK_RX.test(trimmed)) return "lightweight";
  if (HEAVY_INTENT_RX.test(trimmed)) return "heavyweight";

  const wordCount = trimmed.split(/\s+/).filter(Boolean).length;
  if (trimmed.length <= 40 && wordCount <= 8) {
    return "lightweight";
  }
  return "heavyweight";
}

/**
 * Two-tier lazy tool mounting:
 * - lightweight: mounts only core minimal tools strictly under maxLightweightTokens (< 1500t)
 * - heavyweight: mounts full tool set
 */
export function selectTurnTools(
  allTools: readonly TurnToolDefinition[],
  weight: TurnWeight,
  opts?: { maxLightweightTokens?: number },
): ToolSelectionResult {
  if (weight === "heavyweight") {
    const tools = [...allTools];
    return {
      weight,
      tools,
      estimatedTokens: estimateToolSchemaTokens(tools),
      droppedToolNames: [],
    };
  }

  const maxTokens = opts?.maxLightweightTokens ?? LIGHTWEIGHT_TOOL_SCHEMA_TOKEN_BUDGET;
  const coreCandidates = allTools
    .filter((t) => t.tier === "core")
    .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));

  const selected: TurnToolDefinition[] = [];
  const dropped: string[] = [];
  let runningTokens = 0;

  for (const tool of coreCandidates) {
    const cost = estimateToolSchemaTokens([tool]);
    if (runningTokens + cost < maxTokens) {
      selected.push(tool);
      runningTokens += cost;
    } else {
      dropped.push(tool.name);
    }
  }

  for (const t of allTools) {
    if (t.tier !== "core") dropped.push(t.name);
  }

  return {
    weight,
    tools: selected,
    estimatedTokens: runningTokens,
    droppedToolNames: dropped,
  };
}

const VOLATILE_TIMESTAMP_PATTERNS: ReadonlyArray<{ label: string; rx: RegExp }> = [
  { label: "ISO datetime with minute/second", rx: /\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?/ },
  { label: "Clock time HH:MM", rx: /\b(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?:\s?(?:AM|PM|UTC|GMT|Z))?\b/i },
  { label: "Dynamic current-time label", rx: /(?:current[_\s-]?time|timestamp|now_ms|当前时间)\s*[:=]\s*\S+/i },
  { label: "Unix epoch millisecond timestamp", rx: /\b1[6-9]\d{11}\b/ },
  { label: "Unix epoch second timestamp", rx: /\b1[6-9]\d{8}\b/ },
];

/**
 * Enforces that static system prompt prefixes never contain minute/second-level timestamps
 * that would bust provider prompt caches on every turn.
 */
export function assertStaticPrefixCacheSafe(staticPrefix: string): void {
  for (const rule of VOLATILE_TIMESTAMP_PATTERNS) {
    if (rule.rx.test(staticPrefix)) {
      throw new Error(
        `StaticPrefixCacheViolation: static system prefix must not contain volatile timestamps (${rule.label})`,
      );
    }
  }
}

export interface CacheSafePromptSlots {
  systemPrompt: string;
  dynamicTurnContext?: string;
}

export function buildCacheSafePrompt(params: {
  staticPrefix: string;
  dynamicContext?: string;
}): CacheSafePromptSlots {
  assertStaticPrefixCacheSafe(params.staticPrefix);
  const dynamic = params.dynamicContext?.trim();
  return {
    systemPrompt: params.staticPrefix,
    dynamicTurnContext: dynamic && dynamic.length > 0 ? dynamic : undefined,
  };
}
