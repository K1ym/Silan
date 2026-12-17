import type { Api, CacheRetention, Model } from "@earendil-works/pi-ai";
import type { SpendBudgetConfig, SpendRecord } from "../../../contracts/src/index.ts";
import { IdSchema, SpendBudgetConfigSchema, SpendRecordSchema } from "../../../contracts/src/index.ts";

export class BudgetExceededError extends Error {
  readonly scope: "daily" | "task";
  readonly spentUsd: number;
  readonly limitUsd: number;

  constructor(scope: "daily" | "task", spentUsd: number, limitUsd: number) {
    super(
      `SpendBudgetExceeded (${scope}): spent=$${spentUsd.toFixed(6)} limit=$${limitUsd.toFixed(6)}`,
    );
    this.name = "BudgetExceededError";
    this.scope = scope;
    this.spentUsd = spentUsd;
    this.limitUsd = limitUsd;
  }
}

export function toUtcDayKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Optional persistent ledger adapter so SpendTracker enforces caps accurately across restarts.
 */
export interface SpendPersistenceStore {
  getDailySpendUsd(utcDay: string): number;
  getTaskSpendUsd(taskId: string): number;
  recordSpend?(record: SpendRecord): void | Promise<void>;
  getRecords?(): readonly SpendRecord[];
}

export interface SpendTrackerOptions {
  budget?: Partial<SpendBudgetConfig>;
  nowMs?: () => number;
  onRecord?: (record: SpendRecord) => void | Promise<void>;
  /** Hydrate initial spend ledger from persisted records on startup/restart. */
  initialRecords?: readonly SpendRecord[];
  /** Optional live persistence store backing daily/task spend queries across restarts. */
  spendStore?: SpendPersistenceStore;
}

/**
 * Default thinking token budgets used by @earendil-works/pi-ai's adjustMaxTokensForThinking()
 * for budget-thinking APIs (Anthropic Messages without forceAdaptiveThinking, Bedrock Converse).
 */
const PI_AI_DEFAULT_THINKING_BUDGETS: Readonly<Record<string, number>> = {
  minimal: 1024,
  low: 2048,
  medium: 8192,
  high: 16384,
  xhigh: 16384,
  max: 16384,
};

/**
 * Resolves the effective max output token ceiling that pi-ai will transmit on the wire,
 * accounting for provider-side thinking budget expansion (Anthropic / Bedrock) and
 * OpenAI Responses' 16-token minimum floor.
 */
export function resolveEffectiveMaxOutputTokens(params: {
  model: Model<Api>;
  maxOutputTokens?: number;
  reasoning?: string;
}): number {
  if (params.maxOutputTokens !== undefined) {
    if (!Number.isSafeInteger(params.maxOutputTokens) || params.maxOutputTokens <= 0) {
      throw new Error("InvalidMaxTokens: maxTokens must be a positive safe integer");
    }
  }
  if (!Number.isFinite(params.model.maxTokens) || params.model.maxTokens <= 0) {
    throw new Error("InvalidModelMaxTokens: model.maxTokens must be a positive finite number");
  }
  const modelMax = Math.ceil(params.model.maxTokens);
  let output = params.maxOutputTokens === undefined ? modelMax : params.maxOutputTokens;

  const activeReasoning =
    params.reasoning && params.reasoning !== "off" && params.model.reasoning ? params.reasoning : undefined;
  if (activeReasoning) {
    const isAdaptiveAnthropic =
      params.model.api === "anthropic-messages" &&
      (params.model.compat as { forceAdaptiveThinking?: boolean } | undefined)?.forceAdaptiveThinking === true;
    const expandsForThinkingBudget =
      (params.model.api === "anthropic-messages" && !isAdaptiveAnthropic) ||
      params.model.api === "bedrock-converse-stream";
    if (expandsForThinkingBudget) {
      const thinkingBudget = PI_AI_DEFAULT_THINKING_BUDGETS[activeReasoning] ?? 16384;
      output =
        params.maxOutputTokens === undefined
          ? modelMax
          : Math.min(params.maxOutputTokens + thinkingBudget, Math.max(params.maxOutputTokens, modelMax));
    }
  }

  if (
    params.model.api === "openai-responses" ||
    params.model.api === "openai-codex-responses" ||
    params.model.api === "azure-openai-responses"
  ) {
    output = Math.max(output, 16);
  }
  return output;
}

function validateCostRates(rates: {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  imageOutput?: number;
}): void {
  if (
    !rates ||
    !Number.isFinite(rates.input) ||
    rates.input < 0 ||
    !Number.isFinite(rates.output) ||
    rates.output < 0 ||
    !Number.isFinite(rates.cacheRead) ||
    rates.cacheRead < 0 ||
    !Number.isFinite(rates.cacheWrite) ||
    rates.cacheWrite < 0 ||
    (rates.imageOutput !== undefined && (!Number.isFinite(rates.imageOutput) || rates.imageOutput < 0))
  ) {
    throw new Error("InvalidModelCost: model cost rates must be non-negative finite numbers");
  }
}

/**
 * Computes a conservative worst-case USD reservation for a turn from model catalog pricing,
 * highest applicable cost tier, prompt-cache write premiums (short/long), estimated input tokens,
 * thinking budget expansion, and the turn's effective maxTokens ceiling.
 */
export function estimateConservativeTurnCostUsd(params: {
  model: Model<Api>;
  estimatedInputTokens: number;
  maxOutputTokens?: number;
  reasoning?: string;
  cacheRetention?: CacheRetention;
}): number {
  if (!Number.isFinite(params.estimatedInputTokens) || params.estimatedInputTokens < 0) {
    throw new Error("InvalidEstimatedInputTokens: must be a non-negative finite number");
  }
  const cost = params.model.cost;
  validateCostRates(cost);
  let maxInputRate = cost.input;
  let maxOutputRate = cost.output;
  let maxCacheReadRate = cost.cacheRead;
  let maxCacheWriteRate = cost.cacheWrite;
  let maxImageOutputRate = cost.imageOutput ?? 0;

  for (const tier of cost.tiers ?? []) {
    if (!Number.isFinite(tier.inputTokensAbove) || tier.inputTokensAbove < 0) {
      throw new Error("InvalidModelCost: tier threshold must be a non-negative finite number");
    }
    validateCostRates(tier);
    maxInputRate = Math.max(maxInputRate, tier.input);
    maxOutputRate = Math.max(maxOutputRate, tier.output);
    maxCacheReadRate = Math.max(maxCacheReadRate, tier.cacheRead);
    maxCacheWriteRate = Math.max(maxCacheWriteRate, tier.cacheWrite);
  }

  const input = Math.ceil(params.estimatedInputTokens);
  const output = resolveEffectiveMaxOutputTokens({
    model: params.model,
    maxOutputTokens: params.maxOutputTokens,
    reasoning: params.reasoning,
  });

  const retention = params.cacheRetention ?? "none";
  const effectiveInputRate =
    retention === "long"
      ? Math.max(maxInputRate, maxCacheReadRate, maxCacheWriteRate, maxInputRate * 2)
      : retention === "short"
        ? Math.max(maxInputRate, maxCacheReadRate, maxCacheWriteRate)
        : Math.max(maxInputRate, maxCacheReadRate);
  const effectiveOutputRate = Math.max(maxOutputRate, maxImageOutputRate);

  const total = (effectiveInputRate * input + effectiveOutputRate * output) / 1_000_000;
  if (!Number.isFinite(total) || total < 0) {
    throw new Error("InvalidConservativeCostEstimate: model pricing produced a non-finite or negative cost");
  }
  return total;
}

export class SpendTracker {
  private dailyLimitUsd: number;
  private perTaskLimitUsd: number;
  private readonly nowMs: () => number;
  private readonly onRecord?: (record: SpendRecord) => void | Promise<void>;
  private readonly spendStore?: SpendPersistenceStore;
  private readonly records: SpendRecord[] = [];
  private readonly spentByDay = new Map<string, number>();
  private readonly spentByTask = new Map<string, number>();
  private readonly reservedByDay = new Map<string, number>();
  private readonly reservedByTask = new Map<string, number>();

  constructor(opts?: SpendTrackerOptions) {
    const parsed = SpendBudgetConfigSchema.parse({
      dailyLimitUsd: opts?.budget?.dailyLimitUsd ?? 25,
      perTaskLimitUsd: opts?.budget?.perTaskLimitUsd ?? 5,
    });
    this.dailyLimitUsd = parsed.dailyLimitUsd;
    this.perTaskLimitUsd = parsed.perTaskLimitUsd;
    this.nowMs = opts?.nowMs ?? (() => Date.now());
    this.onRecord = opts?.onRecord;
    this.spendStore = opts?.spendStore;

    for (const raw of opts?.initialRecords ?? []) {
      const rec = SpendRecordSchema.parse(raw);
      this.records.push(rec);
      const day = toUtcDayKey(rec.recordedAtMs);
      this.spentByDay.set(day, (this.spentByDay.get(day) ?? 0) + rec.costUsd);
      if (rec.taskId) {
        this.spentByTask.set(rec.taskId, (this.spentByTask.get(rec.taskId) ?? 0) + rec.costUsd);
      }
    }
  }

  setBudget(next: SpendBudgetConfig): void {
    const parsed = SpendBudgetConfigSchema.parse(next);
    this.dailyLimitUsd = parsed.dailyLimitUsd;
    this.perTaskLimitUsd = parsed.perTaskLimitUsd;
  }

  getDailySpend(dayUtc = toUtcDayKey(this.nowMs())): number {
    const mem = this.spentByDay.get(dayUtc) ?? 0;
    if (this.spendStore) {
      return Math.max(mem, this.spendStore.getDailySpendUsd(dayUtc));
    }
    return mem;
  }

  private normalizeTaskId(taskId: string | undefined): string | undefined {
    if (taskId === undefined) return undefined;
    const parsed = IdSchema.safeParse(taskId);
    if (!parsed.success) {
      throw new Error("InvalidTaskId: taskId must be a non-empty identifier (1..128 chars, no control chars)");
    }
    return parsed.data;
  }

  getTaskSpend(taskId: string): number {
    const normalized = this.normalizeTaskId(taskId)!;
    const mem = this.spentByTask.get(normalized) ?? 0;
    if (this.spendStore) {
      return Math.max(mem, this.spendStore.getTaskSpendUsd(normalized));
    }
    return mem;
  }

  private assertValidEstimate(raw: number | undefined): number {
    if (raw === undefined) return 0;
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) {
      throw new Error("InvalidEstimatedCost: estimatedCostUsd must be a non-negative finite number");
    }
    return raw;
  }

  checkCanSpend(params?: { taskId?: string; estimatedCostUsd?: number }): void {
    const est = this.assertValidEstimate(params?.estimatedCostUsd);
    const taskId = this.normalizeTaskId(params?.taskId);
    const day = toUtcDayKey(this.nowMs());
    const dailyUsed = this.getDailySpend(day) + (this.reservedByDay.get(day) ?? 0);
    if (dailyUsed >= this.dailyLimitUsd || dailyUsed + est > this.dailyLimitUsd) {
      throw new BudgetExceededError("daily", dailyUsed, this.dailyLimitUsd);
    }
    if (taskId) {
      const taskUsed = this.getTaskSpend(taskId) + (this.reservedByTask.get(taskId) ?? 0);
      if (taskUsed >= this.perTaskLimitUsd || taskUsed + est > this.perTaskLimitUsd) {
        throw new BudgetExceededError("task", taskUsed, this.perTaskLimitUsd);
      }
    }
  }

  /** Reserves estimated spend across concurrent in-flight model turns until released. */
  reserve(params?: { taskId?: string; estimatedCostUsd?: number }): () => void {
    const est = this.assertValidEstimate(params?.estimatedCostUsd);
    const taskId = this.normalizeTaskId(params?.taskId);
    const day = toUtcDayKey(this.nowMs());
    this.checkCanSpend({ taskId, estimatedCostUsd: est });
    if (est > 0) {
      this.reservedByDay.set(day, (this.reservedByDay.get(day) ?? 0) + est);
      if (taskId) {
        this.reservedByTask.set(taskId, (this.reservedByTask.get(taskId) ?? 0) + est);
      }
    }
    let released = false;
    return () => {
      if (released || est <= 0) return;
      released = true;
      const nextDay = Math.max(0, (this.reservedByDay.get(day) ?? 0) - est);
      if (nextDay === 0) this.reservedByDay.delete(day);
      else this.reservedByDay.set(day, nextDay);
      if (taskId) {
        const nextTask = Math.max(0, (this.reservedByTask.get(taskId) ?? 0) - est);
        if (nextTask === 0) this.reservedByTask.delete(taskId);
        else this.reservedByTask.set(taskId, nextTask);
      }
    };
  }

  async recordSpend(raw: SpendRecord): Promise<SpendRecord> {
    const record = SpendRecordSchema.parse(raw);
    this.records.push(record);
    const day = toUtcDayKey(record.recordedAtMs);
    this.spentByDay.set(day, (this.spentByDay.get(day) ?? 0) + record.costUsd);
    if (record.taskId) {
      this.spentByTask.set(record.taskId, (this.spentByTask.get(record.taskId) ?? 0) + record.costUsd);
    }
    await this.spendStore?.recordSpend?.(record);
    await this.onRecord?.(record);
    return record;
  }

  getBudgetStatus(): {
    utcDay: string;
    dailyLimitUsd: number;
    perTaskLimitUsd: number;
    dailySpentUsd: number;
    remainingDailyUsd: number;
  } {
    const utcDay = toUtcDayKey(this.nowMs());
    const dailySpentUsd = this.getDailySpend(utcDay);
    return {
      utcDay,
      dailyLimitUsd: this.dailyLimitUsd,
      perTaskLimitUsd: this.perTaskLimitUsd,
      dailySpentUsd,
      remainingDailyUsd: Math.max(0, this.dailyLimitUsd - dailySpentUsd),
    };
  }

  getRecords(): readonly SpendRecord[] {
    if (this.spendStore?.getRecords) return this.spendStore.getRecords();
    return this.records;
  }
}
