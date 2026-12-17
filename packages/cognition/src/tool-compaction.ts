import crypto from "node:crypto";
import { estimateMemoryTokens } from "../../memory/src/index.ts";

export class ToolResultNotFoundError extends Error {
  readonly resultId: string;

  constructor(resultId: string) {
    super(`ToolResultNotFound: '${resultId}' does not exist in vault`);
    this.name = "ToolResultNotFoundError";
    this.resultId = resultId;
  }
}

export interface StoredToolResult {
  resultId: string;
  toolName: string;
  fullContent: string;
  inlineContent: string;
  totalChars: number;
  totalLines: number;
  fullTokens: number;
  inlineTokens: number;
  compacted: boolean;
  recordedAtMs: number;
  compactedAtMs: number | null;
}

export interface CompactOldestOptions {
  /** Target maximum total inline tokens across all stored tool results. */
  targetTokens?: number;
  /** Optional explicit number of oldest uncompacted results to compact. */
  count?: number;
  /** Preview character budget inside the compacted stub (default 120). */
  previewChars?: number;
  nowMs?: number;
}

export interface CompactOldestResult {
  compactedIds: string[];
  tokensBefore: number;
  tokensAfter: number;
  savedTokens: number;
}

export interface RecallToolResultOptions {
  offset?: number;
  limit?: number;
  unit?: "chars" | "lines";
}

export interface RecalledToolResultPage {
  resultId: string;
  toolName: string;
  unit: "chars" | "lines";
  offset: number;
  limit: number;
  content: string;
  totalChars: number;
  totalLines: number;
  hasMore: boolean;
  nextOffset: number | null;
}

export interface ToolResultVaultOptions {
  spaceId?: string;
  beatId?: string;
  estimateTokens?: (text: string) => number;
}

function buildCompactStub(entry: {
  resultId: string;
  toolName: string;
  fullContent: string;
  totalChars: number;
  totalLines: number;
  previewChars: number;
}): string {
  const flatPreview = entry.fullContent.replace(/\s+/g, " ").trim();
  const preview =
    flatPreview.length > entry.previewChars
      ? `${Array.from(flatPreview).slice(0, Math.max(1, entry.previewChars - 1)).join("")}…`
      : flatPreview;
  return `[compacted tool_result id=${entry.resultId} tool=${entry.toolName} chars=${entry.totalChars} lines=${entry.totalLines} preview="${preview}" — call recallToolResult("${entry.resultId}", { offset, limit }) to inspect]`;
}

/**
 * Per-beat isolated lossless vault for tool outputs supporting FIFO compaction (compactOldest)
 * and paginated lossless read-back (recallToolResult) with unguessable cryptographic IDs.
 */
export class ToolResultVault {
  readonly spaceId?: string;
  readonly beatId: string;
  private readonly items = new Map<string, StoredToolResult>();
  private readonly insertionOrder: string[] = [];
  private readonly tokenEstimator: (text: string) => number;

  constructor(opts?: ToolResultVaultOptions) {
    this.spaceId = opts?.spaceId;
    this.beatId = opts?.beatId ?? `beat_${crypto.randomBytes(8).toString("hex")}`;
    this.tokenEstimator = opts?.estimateTokens ?? estimateMemoryTokens;
  }

  recordToolResult(params: {
    resultId?: string;
    toolName: string;
    content: string;
    recordedAtMs?: number;
  }): StoredToolResult {
    const resultId = params.resultId ?? `tr_${crypto.randomBytes(12).toString("hex")}`;
    if (this.items.has(resultId)) {
      throw new Error(`DuplicateToolResultId: '${resultId}' already recorded`);
    }
    const fullContent = params.content;
    const totalChars = fullContent.length;
    const totalLines = fullContent.length === 0 ? 0 : fullContent.split("\n").length;
    const fullTokens = this.tokenEstimator(fullContent);
    const stored: StoredToolResult = {
      resultId,
      toolName: params.toolName,
      fullContent,
      inlineContent: fullContent,
      totalChars,
      totalLines,
      fullTokens,
      inlineTokens: fullTokens,
      compacted: false,
      recordedAtMs: params.recordedAtMs ?? Date.now(),
      compactedAtMs: null,
    };
    this.items.set(resultId, stored);
    this.insertionOrder.push(resultId);
    return { ...stored };
  }

  get(resultId: string): StoredToolResult | undefined {
    const found = this.items.get(resultId);
    return found ? { ...found } : undefined;
  }

  list(): StoredToolResult[] {
    return this.insertionOrder.map((id) => ({ ...this.items.get(id)! }));
  }

  size(): number {
    return this.items.size;
  }

  clear(): void {
    this.items.clear();
    this.insertionOrder.length = 0;
  }

  getTotalInlineTokens(): number {
    let total = 0;
    for (const item of this.items.values()) {
      total += item.inlineTokens;
    }
    return total;
  }

  /**
   * Compacts oldest uncompacted tool results in strict FIFO order while keeping full outputs
   * lossless in the vault for paginated recallToolResult() read-back.
   */
  compactOldest(opts: CompactOldestOptions = {}): CompactOldestResult {
    const tokensBefore = this.getTotalInlineTokens();
    const previewChars = Math.max(24, Math.min(240, Math.floor(opts.previewChars ?? 120)));
    const targetTokens = opts.targetTokens;
    const explicitCount = opts.count;
    const now = opts.nowMs ?? Date.now();

    const compactByBudget = targetTokens !== undefined;
    const maxToCompact =
      explicitCount !== undefined
        ? Math.max(0, Math.floor(explicitCount))
        : compactByBudget
          ? this.insertionOrder.length
          : 1;

    const compactedIds: string[] = [];
    let currentTokens = tokensBefore;

    for (const id of this.insertionOrder) {
      if (compactedIds.length >= maxToCompact) break;
      if (compactByBudget && currentTokens <= targetTokens!) break;

      const entry = this.items.get(id)!;
      if (entry.compacted) continue;

      const stub = buildCompactStub({
        resultId: entry.resultId,
        toolName: entry.toolName,
        fullContent: entry.fullContent,
        totalChars: entry.totalChars,
        totalLines: entry.totalLines,
        previewChars,
      });
      const stubTokens = this.tokenEstimator(stub);
      const nextInline = stubTokens < entry.inlineTokens ? stub : entry.inlineContent;
      const nextTokens = stubTokens < entry.inlineTokens ? stubTokens : entry.inlineTokens;

      currentTokens = currentTokens - entry.inlineTokens + nextTokens;
      entry.inlineContent = nextInline;
      entry.inlineTokens = nextTokens;
      entry.compacted = true;
      entry.compactedAtMs = now;
      compactedIds.push(entry.resultId);
    }

    const tokensAfter = this.getTotalInlineTokens();
    return {
      compactedIds,
      tokensBefore,
      tokensAfter,
      savedTokens: Math.max(0, tokensBefore - tokensAfter),
    };
  }

  /**
   * Paginated lossless read-back of a previously recorded (or compacted) tool result.
   */
  recallToolResult(resultId: string, opts: RecallToolResultOptions = {}): RecalledToolResultPage {
    const entry = this.items.get(resultId);
    if (!entry) {
      throw new ToolResultNotFoundError(resultId);
    }

    const unit = opts.unit ?? "chars";
    const offset = Math.max(0, Math.floor(opts.offset ?? 0));

    if (unit === "lines") {
      const limit = Math.max(1, Math.min(2000, Math.floor(opts.limit ?? 50)));
      const allLines = entry.fullContent.length === 0 ? [] : entry.fullContent.split("\n");
      const slice = allLines.slice(offset, offset + limit);
      const next = offset + slice.length;
      const hasMore = next < allLines.length;
      return {
        resultId: entry.resultId,
        toolName: entry.toolName,
        unit: "lines",
        offset,
        limit,
        content: slice.join("\n"),
        totalChars: entry.totalChars,
        totalLines: allLines.length,
        hasMore,
        nextOffset: hasMore ? next : null,
      };
    }

    const limit = Math.max(1, Math.min(64_000, Math.floor(opts.limit ?? 2000)));
    const content = entry.fullContent.slice(offset, offset + limit);
    const next = offset + content.length;
    const hasMore = next < entry.totalChars;
    return {
      resultId: entry.resultId,
      toolName: entry.toolName,
      unit: "chars",
      offset,
      limit,
      content,
      totalChars: entry.totalChars,
      totalLines: entry.totalLines,
      hasMore,
      nextOffset: hasMore ? next : null,
    };
  }
}
