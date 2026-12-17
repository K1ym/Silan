import crypto from "node:crypto";
import {
  NumericClaimSchema,
  PlaybookDefinitionSchema,
  RecalcDiscrepancySchema,
} from "../../contracts/src/v03-cognition.ts";
import type {
  NumericClaim,
  PlaybookAcceptanceItem,
  PlaybookDefinition,
  PlaybookStep,
  RecalcDiscrepancy,
} from "../../contracts/src/v03-cognition.ts";

export type {
  NumericClaim,
  PlaybookAcceptanceItem,
  PlaybookDefinition,
  PlaybookStep,
  RecalcDiscrepancy,
};

export const DEEP_READ_RECALC_PLAYBOOK_ID = "deep-read-recalc-v1";

export const DEEP_READ_RECALC_PLAYBOOK: PlaybookDefinition = PlaybookDefinitionSchema.parse({
  id: DEEP_READ_RECALC_PLAYBOOK_ID,
  version: "1.0.0",
  name: "Deep-Read Multi-Source Recalculation",
  description:
    "Ingest multi-source originals, extract verbatim numeric claims, execute deterministic arithmetic recalculation, flag discrepancies with source quotes, and emit an acceptance-checked review summary.",
  inputs: [
    { name: "sources", description: "Read-only original documents (Markdown, CSV, tables, text extracts).", required: true },
    { name: "recalcRules", description: "Optional explicit formula/sum/ratio checks to run over extracted claims.", required: false },
    { name: "toleranceAbs", description: "Absolute rounding tolerance before flagging a discrepancy.", required: false },
  ],
  steps: [
    {
      id: "ingest_sources",
      title: "Ingest Multi-Source Originals",
      description: "Read all source originals cleanly without mutating source files.",
      kind: "ingest",
      requiredInputs: ["sources"],
      replanHint: "If no readable sources are available, request source files or mount the folder first.",
    },
    {
      id: "extract_numeric_claims",
      title: "Extract Numeric Claims & Quotes",
      description: "Extract labeled metrics, table rows, and totals with verbatim line citations.",
      kind: "extract",
      requiredInputs: ["sources"],
      replanHint: "If sources contain scanned images or unparsed binaries, run OCR/multimodal parser before recalculating.",
    },
    {
      id: "deterministic_recalc",
      title: "Deterministic Recalculation Verification",
      description: "Verify sums, differences, ratios, and cross-source figures using exact deterministic arithmetic.",
      kind: "verify",
      requiredInputs: ["recalcRules"],
    },
    {
      id: "flag_discrepancies",
      title: "Flag Discrepancies with Source Quotes",
      description: "Isolate every arithmetic or cross-document discrepancy exceeding tolerance with original quotes.",
      kind: "flag",
      requiredInputs: [],
    },
    {
      id: "draft_review_summary",
      title: "Draft Acceptance-Checked Review Summary",
      description: "Assemble a concise verification brief and evaluate every acceptance checklist gate.",
      kind: "draft",
      requiredInputs: [],
    },
  ],
  acceptanceChecklist: [
    { id: "acc_sources_ingested", label: "At least one original source document was ingested", required: true },
    { id: "acc_claims_extracted", label: "Numeric claims were extracted with verbatim source quotes", required: true },
    { id: "acc_recalc_executed", label: "Deterministic recalculation checks executed without arithmetic errors", required: true },
    { id: "acc_discrepancies_cited", label: "Every flagged discrepancy includes expected vs stated values and verbatim quotes", required: true },
  ],
  replanHints: [
    "Missing or unreadable source documents -> ask user to supply the missing original report or raw CSV.",
    "Zero numeric claims parsed -> switch to multimodal/table extractor or request structured source data.",
    "Cross-source conflict detected -> confirm which source timestamp/version is authoritative before drafting final numbers.",
  ],
});

const BUILTIN_PLAYBOOKS: readonly PlaybookDefinition[] = [DEEP_READ_RECALC_PLAYBOOK];

export function listBuiltInPlaybooks(): PlaybookDefinition[] {
  return [...BUILTIN_PLAYBOOKS];
}

export function getBuiltInPlaybook(id: string): PlaybookDefinition | null {
  return BUILTIN_PLAYBOOKS.find((p) => p.id === id) ?? null;
}

export interface PlaybookSourceDocument {
  id: string;
  name: string;
  content: string;
}

export interface RecalcRule {
  id: string;
  label: string;
  operation: "sum" | "diff" | "product" | "ratio" | "equals";
  operandKeys: readonly string[];
  targetKey?: string;
  expectedValue?: number;
  sourceId?: string;
  toleranceAbs?: number;
  toleranceRel?: number;
}

export interface PlaybookStepTrace {
  stepId: string;
  status: "completed" | "skipped" | "needs_replan";
  summary: string;
}

export interface PlaybookAcceptanceResult {
  id: string;
  label: string;
  required: boolean;
  passed: boolean;
  detail: string;
}

export interface RecalcVerificationItem {
  ruleId: string;
  label: string;
  expectedValue: number;
  statedValue: number;
  delta: number;
  passed: boolean;
}

export interface RunDeepReadRecalcInput {
  sources?: readonly PlaybookSourceDocument[];
  loadSources?: () => Promise<readonly PlaybookSourceDocument[]> | readonly PlaybookSourceDocument[];
  extractClaims?: (sources: readonly PlaybookSourceDocument[]) => Promise<readonly NumericClaim[]> | readonly NumericClaim[];
  recalcRules?: readonly RecalcRule[];
  toleranceAbs?: number;
  toleranceRel?: number;
}

export interface PlaybookRunResult {
  playbookId: string;
  playbookVersion: string;
  status: "completed" | "needs_replan";
  sourcesIngested: number;
  extractedClaims: NumericClaim[];
  verifications: RecalcVerificationItem[];
  discrepancies: RecalcDiscrepancy[];
  acceptanceResults: PlaybookAcceptanceResult[];
  replanSuggestions: string[];
  stepTraces: PlaybookStepTrace[];
  reviewSummaryMarkdown: string;
}

export function normalizeMetricKey(raw: string): string {
  return raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[*`~]/g, "")
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 120);
}

function parseNumericToken(raw: string): { value: number; unit?: string } | null {
  const cleaned = raw.trim();
  const m = /^([$€£¥])?\s*(-?\d{1,3}(?:,\d{3})+|-?\d+(?:\.\d+)?)\s*(%|USD|CNY|RMB|EUR|GBP|ms|s|MB|GB|KB)?$/i.exec(cleaned);
  if (!m) return null;
  const num = Number(m[2].replace(/,/g, ""));
  if (!Number.isFinite(num)) return null;
  const unit = (m[1] || m[3])?.trim() || undefined;
  return { value: num, ...(unit ? { unit } : {}) };
}

function isWithinTolerance(expected: number, stated: number, tolAbs: number, tolRel: number): boolean {
  const diff = Math.abs(stated - expected);
  return diff <= Math.max(tolAbs, Math.abs(expected) * tolRel);
}

/**
 * Deterministic numeric claim extractor supporting key-value lines, Markdown tables, and CSV rows.
 */
export function extractNumericClaimsDeterministically(sources: readonly PlaybookSourceDocument[]): NumericClaim[] {
  const claims: NumericClaim[] = [];
  let seq = 0;

  for (const src of sources) {
    const lines = src.content.replace(/\r\n/g, "\n").split("\n");
    lines.forEach((rawLine, idx) => {
      const lineNumber = idx + 1;
      const trimmed = rawLine.trim();
      if (!trimmed || /^\|?[\s:-]+\|[\s|:-]*$/.test(trimmed)) return;

      let label: string | null = null;
      let valToken: string | null = null;

      // 1. Markdown table row: | Metric | 1234 |
      if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
        const cells = trimmed.slice(1, -1).split("|").map((c) => c.trim());
        if (cells.length >= 2) {
          label = cells[0];
          for (let c = cells.length - 1; c >= 1; c--) {
            if (parseNumericToken(cells[c])) { valToken = cells[c]; break; }
          }
        }
      }

      // 2. Key-value / assignment line: Revenue: $1,200 or Total = 450
      if (!valToken) {
        const kv = /^[-*•]?\s*([A-Za-z\u4e00-\u9fff][A-Za-z0-9\u4e00-\u9fff\s/()_-]{0,80}?)\s*[:：=]\s*([$€£¥]?\s*-?\d[\d,]*(?:\.\d+)?\s*(?:%|USD|CNY|RMB|EUR|GBP|ms|s|MB|GB|KB)?)\b/i.exec(trimmed);
        if (kv) {
          label = kv[1];
          valToken = kv[2];
        }
      }

      // 3. Simple 2+ column CSV row: Revenue,1200
      if (!valToken && trimmed.includes(",") && !trimmed.includes(":")) {
        const parts = trimmed.split(",").map((p) => p.trim().replace(/^"|"$/g, ""));
        if (parts.length >= 2 && /[A-Za-z\u4e00-\u9fff]/.test(parts[0])) {
          const parsedLast = parseNumericToken(parts[parts.length - 1]);
          if (parsedLast) {
            label = parts[0];
            valToken = parts[parts.length - 1];
          }
        }
      }

      if (!label || !valToken) return;
      const parsedNum = parseNumericToken(valToken);
      const metricKey = normalizeMetricKey(label);
      if (!parsedNum || !metricKey) return;

      seq += 1;
      claims.push(
        NumericClaimSchema.parse({
          id: `clm_${src.id.slice(0, 12)}_${seq}`,
          sourceId: src.id,
          sourceName: src.name,
          metricKey,
          value: parsedNum.value,
          ...(parsedNum.unit ? { unit: parsedNum.unit } : {}),
          lineNumber,
          quote: trimmed.slice(0, 1000),
        }),
      );
    });
  }
  return claims;
}

function evaluateRuleOperation(op: RecalcRule["operation"], values: readonly number[]): number {
  switch (op) {
    case "sum": return values.reduce((acc, v) => acc + v, 0);
    case "diff": return values.length === 0 ? 0 : values.slice(1).reduce((acc, v) => acc - v, values[0]);
    case "product": return values.reduce((acc, v) => acc * v, 1);
    case "ratio": return values.length >= 2 && values[1] !== 0 ? values[0] / values[1] : Number.NaN;
    case "equals": return values[0] ?? Number.NaN;
  }
}

/**
 * Executes built-in `deep-read-recalc-v1` Playbook deterministically over injected callbacks.
 */
export async function runDeepReadRecalcPlaybook(input: RunDeepReadRecalcInput): Promise<PlaybookRunResult> {
  const tolAbs = input.toleranceAbs ?? 0.01;
  const tolRel = input.toleranceRel ?? 0.0001;
  const stepTraces: PlaybookStepTrace[] = [];
  const replanSuggestions: string[] = [];

  // Step 1: Ingest sources
  const loaded = input.loadSources ? await input.loadSources() : [];
  const sources = [...(input.sources ?? []), ...loaded];
  if (sources.length === 0) {
    stepTraces.push({ stepId: "ingest_sources", status: "needs_replan", summary: "No sources provided." });
    replanSuggestions.push(DEEP_READ_RECALC_PLAYBOOK.replanHints[0]);
  } else {
    stepTraces.push({ stepId: "ingest_sources", status: "completed", summary: `Ingested ${sources.length} source document(s).` });
  }

  // Step 2: Extract numeric claims
  const extractedClaims =
    sources.length === 0
      ? []
      : (input.extractClaims ? await input.extractClaims(sources) : extractNumericClaimsDeterministically(sources)).map(
          (c) => NumericClaimSchema.parse(c),
        );

  if (sources.length > 0 && extractedClaims.length === 0) {
    stepTraces.push({ stepId: "extract_numeric_claims", status: "needs_replan", summary: "Zero numeric claims extracted." });
    replanSuggestions.push(DEEP_READ_RECALC_PLAYBOOK.replanHints[1]);
  } else {
    stepTraces.push({
      stepId: "extract_numeric_claims",
      status: sources.length === 0 ? "skipped" : "completed",
      summary: `Extracted ${extractedClaims.length} numeric claim(s).`,
    });
  }

  // Step 3 & 4: Deterministic recalculation & discrepancy flagging
  const verifications: RecalcVerificationItem[] = [];
  const discrepancies: RecalcDiscrepancy[] = [];

  const findClaim = (key: string, sourceId?: string): NumericClaim | undefined => {
    const norm = normalizeMetricKey(key);
    return extractedClaims.find((c) => normalizeMetricKey(c.metricKey) === norm && (!sourceId || c.sourceId === sourceId));
  };

  for (const rule of input.recalcRules ?? []) {
    const operandClaims = rule.operandKeys
      .map((k) => findClaim(k, rule.sourceId))
      .filter((c): c is NumericClaim => c !== undefined);
    const targetClaim = rule.targetKey ? findClaim(rule.targetKey, rule.sourceId) : undefined;
    if (operandClaims.length !== rule.operandKeys.length || (!targetClaim && rule.expectedValue === undefined)) {
      replanSuggestions.push(`Rule '${rule.label}' missing required numeric claim(s); verify source labels.`);
      continue;
    }

    const computed = evaluateRuleOperation(rule.operation, operandClaims.map((c) => c.value));
    const expected = rule.expectedValue ?? computed;
    const stated = targetClaim ? targetClaim.value : computed;
    if (!Number.isFinite(expected) || !Number.isFinite(stated)) {
      replanSuggestions.push(`Rule '${rule.label}' produced non-finite arithmetic result (e.g. division by zero); inspect operands.`);
      continue;
    }

    const delta = Number((stated - expected).toFixed(6));
    const passed = isWithinTolerance(expected, stated, rule.toleranceAbs ?? tolAbs, rule.toleranceRel ?? tolRel);
    verifications.push({ ruleId: rule.id, label: rule.label, expectedValue: expected, statedValue: stated, delta, passed });

    if (!passed) {
      const citations = [...operandClaims, ...(targetClaim ? [targetClaim] : [])].map((c) => ({
        sourceId: c.sourceId,
        sourceName: c.sourceName,
        quote: c.quote,
        ...(c.lineNumber !== undefined ? { lineNumber: c.lineNumber } : {}),
      }));
      discrepancies.push(
        RecalcDiscrepancySchema.parse({
          id: `disc_${crypto.randomUUID().slice(0, 10)}`,
          kind: "formula_mismatch",
          metricKey: rule.targetKey ?? rule.id,
          expectedValue: expected,
          statedValue: stated,
          delta,
          explanation: `Recalc '${rule.label}' expected ${expected}, but source stated ${stated} (delta=${delta}).`,
          citations,
        }),
      );
    }
  }

  // Automatic cross-source equality verification across distinct documents sharing the same metricKey
  const byMetric = new Map<string, NumericClaim[]>();
  for (const c of extractedClaims) {
    const key = normalizeMetricKey(c.metricKey);
    const list = byMetric.get(key) ?? [];
    list.push(c);
    byMetric.set(key, list);
  }
  for (const [metricKey, list] of byMetric.entries()) {
    const distinctSources = new Map<string, NumericClaim>();
    for (const c of list) if (!distinctSources.has(c.sourceId)) distinctSources.set(c.sourceId, c);
    if (distinctSources.size < 2) continue;

    const claimsArr = [...distinctSources.values()];
    const baseline = claimsArr[0];
    for (let i = 1; i < claimsArr.length; i++) {
      const other = claimsArr[i];
      const delta = Number((other.value - baseline.value).toFixed(6));
      const passed = isWithinTolerance(baseline.value, other.value, tolAbs, tolRel);
      verifications.push({
        ruleId: `cross_${metricKey}_${i}`,
        label: `Cross-source '${metricKey}' (${baseline.sourceName} vs ${other.sourceName})`,
        expectedValue: baseline.value,
        statedValue: other.value,
        delta,
        passed,
      });
      if (!passed) {
        replanSuggestions.push(DEEP_READ_RECALC_PLAYBOOK.replanHints[2]);
        discrepancies.push(
          RecalcDiscrepancySchema.parse({
            id: `disc_${crypto.randomUUID().slice(0, 10)}`,
            kind: "cross_source_conflict",
            metricKey,
            expectedValue: baseline.value,
            statedValue: other.value,
            delta,
            explanation: `Cross-source conflict on '${metricKey}': ${baseline.sourceName}=${baseline.value} vs ${other.sourceName}=${other.value} (delta=${delta}).`,
            citations: [baseline, other].map((c) => ({
              sourceId: c.sourceId,
              sourceName: c.sourceName,
              quote: c.quote,
              ...(c.lineNumber !== undefined ? { lineNumber: c.lineNumber } : {}),
            })),
          }),
        );
      }
    }
  }

  stepTraces.push({
    stepId: "deterministic_recalc",
    status: extractedClaims.length > 0 ? "completed" : "skipped",
    summary: `Executed ${verifications.length} deterministic recalculation check(s).`,
  });
  stepTraces.push({
    stepId: "flag_discrepancies",
    status: extractedClaims.length > 0 ? "completed" : "skipped",
    summary: `Flagged ${discrepancies.length} discrepancy(ies).`,
  });

  // Step 5: Acceptance checklist evaluation & review summary
  const allCited = discrepancies.every((d) => d.citations.length > 0 && d.citations.every((c) => c.quote.trim().length > 0));
  const acceptanceResults: PlaybookAcceptanceResult[] = [
    {
      id: "acc_sources_ingested",
      label: DEEP_READ_RECALC_PLAYBOOK.acceptanceChecklist[0].label,
      required: true,
      passed: sources.length > 0,
      detail: `${sources.length} source(s) ingested.`,
    },
    {
      id: "acc_claims_extracted",
      label: DEEP_READ_RECALC_PLAYBOOK.acceptanceChecklist[1].label,
      required: true,
      passed: extractedClaims.length > 0,
      detail: `${extractedClaims.length} numeric claim(s) extracted with quotes.`,
    },
    {
      id: "acc_recalc_executed",
      label: DEEP_READ_RECALC_PLAYBOOK.acceptanceChecklist[2].label,
      required: true,
      passed: extractedClaims.length > 0 && verifications.length > 0,
      detail: `${verifications.length} verification check(s) completed.`,
    },
    {
      id: "acc_discrepancies_cited",
      label: DEEP_READ_RECALC_PLAYBOOK.acceptanceChecklist[3].label,
      required: true,
      passed: allCited,
      detail: discrepancies.length === 0 ? "0 discrepancies found." : `All ${discrepancies.length} discrepancies have verbatim source citations.`,
    },
  ];

  const uniqueReplans = [...new Set(replanSuggestions)];
  const needsReplan = sources.length === 0 || extractedClaims.length === 0;
  const mdLines: string[] = [
    `# Deep-Read Recalc Review Summary (${DEEP_READ_RECALC_PLAYBOOK_ID})`,
    `- Sources ingested: ${sources.length}`,
    `- Numeric claims extracted: ${extractedClaims.length}`,
    `- Checks run: ${verifications.length} (${verifications.filter((v) => v.passed).length} passed, ${discrepancies.length} discrepancy(ies))`,
  ];
  if (discrepancies.length > 0) {
    mdLines.push(`\n## Flagged Discrepancies`);
    for (const d of discrepancies) {
      mdLines.push(`- **${d.metricKey}** (${d.kind}): expected ${d.expectedValue}, stated ${d.statedValue} (delta ${d.delta})`);
      for (const c of d.citations) mdLines.push(`  - [${c.sourceName}${c.lineNumber ? `:${c.lineNumber}` : ""}] "${c.quote}"`);
    }
  }
  mdLines.push(`\n## Acceptance Checklist`);
  for (const a of acceptanceResults) {
    mdLines.push(`- [${a.passed ? "x" : " "}] ${a.label} — ${a.detail}`);
  }
  stepTraces.push({ stepId: "draft_review_summary", status: "completed", summary: "Drafted verification brief and acceptance checklist." });

  return {
    playbookId: DEEP_READ_RECALC_PLAYBOOK.id,
    playbookVersion: DEEP_READ_RECALC_PLAYBOOK.version,
    status: needsReplan ? "needs_replan" : "completed",
    sourcesIngested: sources.length,
    extractedClaims,
    verifications,
    discrepancies,
    acceptanceResults,
    replanSuggestions: uniqueReplans,
    stepTraces,
    reviewSummaryMarkdown: mdLines.join("\n"),
  };
}
