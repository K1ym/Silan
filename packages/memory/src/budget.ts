import {
  L0_MAX_TOKENS,
  L0_MIN_TOKENS,
  L0_WINDOW_RATIO,
  L1_MAX_TOKENS,
  L1_MIN_TOKENS,
  L1_WINDOW_RATIO,
  MemoryValidationError,
} from "./types.ts";
import type {
  AssembledL0Result,
  AssembledL1Result,
  L1CatalogItem,
  MemoryWindowBudgets,
  ProjectedMemoryEntry,
} from "./types.ts";

const utf8Encoder = new TextEncoder();

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Conservative UTF-8 token estimator aligned with ModelPort so CJK and JSON
 * density never silently exceed model window budgets.
 */
export function estimateMemoryTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(utf8Encoder.encode(text).byteLength / 3.2);
}

/**
 * Computes L0 and L1 token budgets from the model's real context window W:
 * - L0: clamp(round(W * 0.01), 300, 1200)
 * - L1: clamp(round(W * 0.015), 400, 2400)
 */
export function computeMemoryBudgets(contextWindowTokens: number): MemoryWindowBudgets {
  if (!Number.isFinite(contextWindowTokens) || contextWindowTokens <= 0) {
    throw new MemoryValidationError(`Invalid contextWindowTokens: ${String(contextWindowTokens)}`);
  }
  const normalizedW = Math.floor(contextWindowTokens);
  return {
    contextWindowTokens: normalizedW,
    l0BudgetTokens: clamp(Math.round(normalizedW * L0_WINDOW_RATIO), L0_MIN_TOKENS, L0_MAX_TOKENS),
    l1BudgetTokens: clamp(Math.round(normalizedW * L1_WINDOW_RATIO), L1_MIN_TOKENS, L1_MAX_TOKENS),
  };
}

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function truncateCodePoints(text: string, maxChars: number): string {
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  if (maxChars <= 1) return chars.slice(0, Math.max(0, maxChars)).join("");
  return `${chars.slice(0, maxChars - 1).join("")}…`;
}

export function formatL0EntryBlock(entry: ProjectedMemoryEntry): string {
  const scopeTag = entry.spaceId ? `${entry.scope}:${entry.spaceId}` : entry.scope;
  const pinMark = entry.pinned ? " [pinned]" : "";
  const title = collapseWhitespace(entry.title);
  const content = collapseWhitespace(entry.content);
  const quote = collapseWhitespace(entry.evidenceQuote);
  return `- [${entry.id}@r${entry.revision}] (${scopeTag})${pinMark} ${title}: ${content} (evidence: "${quote}")`;
}

export function formatL1SingleLine(entry: ProjectedMemoryEntry): string {
  const scopeTag = entry.spaceId ? `${entry.scope}:${entry.spaceId}` : entry.scope;
  const title = truncateCodePoints(collapseWhitespace(entry.title), 72);
  const preview = truncateCodePoints(collapseWhitespace(entry.content), 96);
  const tags = entry.tags.length > 0 ? ` #${entry.tags.slice(0, 3).join(" #")}` : "";
  return `- [${entry.id}] (${scopeTag}) ${title} — ${preview}${tags}`;
}

export function buildL1OverflowHint(truncatedCount: number): string {
  return `[+${truncatedCount} more memories truncated; call searchMemory or openMemory to inspect]`;
}

/**
 * Deterministic L0 assembler (timestamp-free so static prompt prefixes stay cache-safe).
 */
export function assembleL0WithinBudget(
  candidates: readonly ProjectedMemoryEntry[],
  budgetTokens: number,
  tokenEstimator: (text: string) => number = estimateMemoryTokens,
  totalCandidateCount?: number,
): AssembledL0Result {
  const effectiveTotal = Math.max(candidates.length, totalCandidateCount ?? candidates.length);
  const selected: ProjectedMemoryEntry[] = [];
  const blocks: string[] = [];

  for (let i = 0; i < candidates.length; i++) {
    const entry = candidates[i];
    const block = formatL0EntryBlock(entry);
    const nextText = blocks.length === 0 ? block : `${blocks.join("\n")}\n${block}`;
    if (tokenEstimator(nextText) <= budgetTokens) {
      selected.push(entry);
      blocks.push(block);
    } else if (selected.length === 0) {
      // Fit a conservatively shortened version of the top-priority L0 entry rather than dropping everything.
      const fallback = truncateCodePoints(block, Math.max(32, Math.floor(budgetTokens * 2)));
      if (tokenEstimator(fallback) <= budgetTokens) {
        selected.push(entry);
        blocks.push(fallback);
      }
      break;
    } else {
      break;
    }
  }

  const text = blocks.join("\n");
  return {
    budgetTokens,
    usedTokens: tokenEstimator(text),
    entries: selected,
    truncatedCount: Math.max(0, effectiveTotal - selected.length),
    text,
  };
}

/**
 * Deterministic L1 compact single-line catalog assembler with explicit truncatedCount overflow hint.
 * Guarantees total rendered text (including overflow hint when truncated) stays <= budgetTokens.
 */
export function assembleL1CatalogWithinBudget(
  candidates: readonly ProjectedMemoryEntry[],
  budgetTokens: number,
  tokenEstimator: (text: string) => number = estimateMemoryTokens,
  totalCandidateCount?: number,
): AssembledL1Result {
  const effectiveTotal = Math.max(candidates.length, totalCandidateCount ?? candidates.length);
  const items: L1CatalogItem[] = [];
  const lines: string[] = [];

  for (let i = 0; i < candidates.length; i++) {
    const entry = candidates[i];
    const line = formatL1SingleLine(entry);
    const remainingIfAdded = effectiveTotal - (i + 1);
    const trialLines = [...lines, line];
    if (remainingIfAdded > 0) {
      trialLines.push(buildL1OverflowHint(remainingIfAdded));
    }
    const trialText = trialLines.join("\n");
    if (tokenEstimator(trialText) <= budgetTokens) {
      items.push({
        id: entry.id,
        lineageId: entry.lineageId,
        revision: entry.revision,
        scope: entry.scope,
        spaceId: entry.spaceId ?? null,
        title: entry.title,
        line,
        estimatedTokens: tokenEstimator(line),
      });
      lines.push(line);
    } else {
      break;
    }
  }

  const truncatedCount = Math.max(0, effectiveTotal - items.length);
  let overflowHint: string | null = null;
  if (truncatedCount > 0) {
    const hint = buildL1OverflowHint(truncatedCount);
    const withHint = lines.length > 0 ? `${lines.join("\n")}\n${hint}` : hint;
    if (tokenEstimator(withHint) <= budgetTokens) {
      overflowHint = hint;
      lines.push(hint);
    } else {
      // Shed last item if needed so the overflow notice fits cleanly within budget.
      while (items.length > 0) {
        items.pop();
        lines.pop();
        const nextTruncated = effectiveTotal - items.length;
        const nextHint = buildL1OverflowHint(nextTruncated);
        const candidateText = lines.length > 0 ? `${lines.join("\n")}\n${nextHint}` : nextHint;
        if (tokenEstimator(candidateText) <= budgetTokens) {
          overflowHint = nextHint;
          lines.push(nextHint);
          break;
        }
      }
      if (!overflowHint) {
        const finalHint = buildL1OverflowHint(effectiveTotal - items.length);
        overflowHint = finalHint;
        if (tokenEstimator(finalHint) <= budgetTokens) {
          lines.push(finalHint);
        }
      }
    }
  }

  const text = lines.join("\n");
  return {
    budgetTokens,
    usedTokens: tokenEstimator(text),
    items,
    truncatedCount: Math.max(0, effectiveTotal - items.length),
    overflowHint,
    text,
  };
}
