import crypto from "node:crypto";
import { CompartmentIdSchema, SpaceIdSchema } from "../../contracts/src/common.ts";
import {
  FolderManifestEntrySchema,
  IcebreakerProposalSchema,
} from "../../contracts/src/v03-cognition.ts";
import type {
  FolderManifestEntry,
  IcebreakerAction,
  IcebreakerAnchor,
  IcebreakerFileCategory,
  IcebreakerProposal,
} from "../../contracts/src/v03-cognition.ts";
import { estimateMemoryTokens } from "../../memory/src/index.ts";
import { createLivingSynthesis } from "./synthesis.ts";
import type { SynthesisLineDraft } from "./synthesis.ts";

export type {
  FolderManifestEntry,
  IcebreakerAction,
  IcebreakerAnchor,
  IcebreakerFileCategory,
  IcebreakerProposal,
};

export interface BuildIcebreakerInput {
  spaceId: string;
  compartmentId: string;
  files: readonly FolderManifestEntry[];
  /** Read-only excerpt callback (zero node:fs inside cognition). */
  readExcerpt?: (relativePath: string, maxChars: number) => Promise<string | null> | string | null;
  tokenBudget?: number;
  maxExcerptFiles?: number;
  nowMs?: number;
}

const DOC_EXTS = new Set(["md", "mdx", "txt", "rst", "doc", "docx", "rtf", "odt", "org", "pages"]);
const SHEET_EXTS = new Set(["csv", "tsv", "xls", "xlsx", "ods", "numbers"]);
const PDF_EXTS = new Set(["pdf"]);
const CODE_EXTS = new Set([
  "ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "go", "rs", "java", "kt", "c", "cpp", "cc",
  "h", "hpp", "sql", "sh", "bash", "zsh", "json", "yaml", "yml", "toml", "xml", "html", "css", "scss",
]);
const MEDIA_EXTS = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico",
  "mp3", "wav", "m4a", "ogg", "flac", "mp4", "mov", "mkv", "webm", "avi",
]);

const PRIMARY_ENTRY_NAME_RX =
  /(?:^|\/)(?:readme|index|overview|summary|roadmap|package\.json|pyproject\.toml|cargo\.toml)/i;
const ANCHOR_NAME_RX =
  /(?:^|\/)(?:plan|spec|proposal|brief|report|budget|contract|agenda)/i;
const VERSION_SUFFIX_RX = /(?:[-_\s]+(?:v\d+(?:\.\d+)?|final|rev\d+|draft|copy|old|new|backup|\(\d+\)))+$/i;

function getFileExtension(relativePath: string): string {
  const base = relativePath.split(/[\\/]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  return base.slice(dot + 1).toLowerCase();
}

function getBaseName(relativePath: string): string {
  return (relativePath.split(/[\\/]/).pop() ?? relativePath).trim();
}

function stripExtAndVersion(relativePath: string): string {
  const base = getBaseName(relativePath).toLowerCase();
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  return stem.replace(VERSION_SUFFIX_RX, "").trim();
}

export function classifyFolderFile(entry: FolderManifestEntry): IcebreakerFileCategory {
  const ext = getFileExtension(entry.relativePath);
  if (PDF_EXTS.has(ext) || entry.mimeType?.toLowerCase() === "application/pdf") return "pdf";
  if (SHEET_EXTS.has(ext) || /spreadsheet|csv|excel/i.test(entry.mimeType ?? "")) return "sheet";
  if (DOC_EXTS.has(ext) || entry.mimeType?.toLowerCase().startsWith("text/plain") || entry.mimeType?.toLowerCase().startsWith("text/markdown")) return "doc";
  if (CODE_EXTS.has(ext) || /javascript|typescript|json|xml/i.test(entry.mimeType ?? "")) return "code";
  if (MEDIA_EXTS.has(ext) || /^(?:image|audio|video)\//i.test(entry.mimeType ?? "")) return "media";
  return "misc";
}

function scoreAnchorCandidate(entry: FolderManifestEntry, category: IcebreakerFileCategory): { score: number; reason: string } {
  let score = 0;
  const reasons: string[] = [];
  if (PRIMARY_ENTRY_NAME_RX.test(entry.relativePath)) {
    score += 70;
    reasons.push("primary entry/overview manifest");
  } else if (ANCHOR_NAME_RX.test(entry.relativePath)) {
    score += 45;
    reasons.push("key deliverable document naming");
  }
  const depth = entry.relativePath.split(/[\\/]/).filter(Boolean).length;
  if (depth === 1) {
    score += 15;
    reasons.push("root-level file");
  }
  if (category === "doc" || category === "pdf" || category === "sheet") {
    score += 18;
    reasons.push(`${category} primary artifact`);
  } else if (category === "code") {
    score += 8;
  }
  if (entry.sizeBytes > 0 && entry.sizeBytes <= 5_000_000) {
    score += Math.min(12, Math.floor(Math.log10(entry.sizeBytes + 10) * 2));
  }
  return {
    score,
    reason: reasons.length > 0 ? reasons.join(", ") : `recent ${category} file`,
  };
}

function detectFolderAmbiguities(
  entries: readonly { entry: FolderManifestEntry; category: IcebreakerFileCategory }[],
): { ambiguities: string[]; versionGroups: Map<string, string[]> } {
  const ambiguities: string[] = [];
  const versionGroups = new Map<string, string[]>();
  const byBaseName = new Map<string, string[]>();
  const emptyFiles: string[] = [];

  for (const { entry } of entries) {
    if (entry.sizeBytes === 0) emptyFiles.push(entry.relativePath);
    const base = getBaseName(entry.relativePath).toLowerCase();
    const baseList = byBaseName.get(base) ?? [];
    baseList.push(entry.relativePath);
    byBaseName.set(base, baseList);

    const stem = stripExtAndVersion(entry.relativePath);
    if (stem.length >= 2) {
      const list = versionGroups.get(stem) ?? [];
      list.push(entry.relativePath);
      versionGroups.set(stem, list);
    }
  }

  for (const [stem, paths] of versionGroups.entries()) {
    if (paths.length >= 2) {
      const hasVersionMarkers = paths.some((p) => VERSION_SUFFIX_RX.test(getBaseName(p).replace(/\.[^.]+$/, "")));
      if (hasVersionMarkers) {
        ambiguities.push(
          `Multiple competing versions for '${stem}': ${paths.slice(0, 4).join(", ")} — confirm which file is authoritative.`,
        );
      }
    }
  }

  for (const [base, paths] of byBaseName.entries()) {
    if (paths.length >= 2) {
      ambiguities.push(`Duplicate filename '${base}' appears in ${paths.length} locations: ${paths.slice(0, 3).join(", ")}.`);
    }
  }

  if (entries.length >= 4 && !entries.some((e) => /(?:^|\/)(?:readme|index|overview)/i.test(e.entry.relativePath))) {
    ambiguities.push("No README or index anchor found; primary objective and folder entry point need confirmation.");
  }

  const hasSheets = entries.some((e) => e.category === "sheet");
  const hasDocsOrPdf = entries.some((e) => e.category === "pdf" || e.category === "doc");
  if (hasSheets && hasDocsOrPdf) {
    ambiguities.push("Folder mixes spreadsheets with narrative docs/PDFs — figures may require cross-source recalculation.");
  }

  if (emptyFiles.length > 0) {
    ambiguities.push(`${emptyFiles.length} empty (0-byte) file(s) detected: ${emptyFiles.slice(0, 3).join(", ")}.`);
  }

  return { ambiguities: ambiguities.slice(0, 16), versionGroups };
}

function makeActionId(seed: string): string {
  return `act_${crypto.createHash("sha256").update(seed).digest("hex").slice(0, 10)}`;
}

/**
 * Minute-1 Messy Folder Icebreaker (`F-01.02`):
 * Pure zero-fs folder analyzer classifying files, extracting budgeted anchor excerpts,
 * flagging ambiguities, and emitting a 6-section LivingSynthesis draft + prioritized clickable actions.
 */
export async function buildFolderIcebreakerProposal(input: BuildIcebreakerInput): Promise<IcebreakerProposal> {
  const spaceId = SpaceIdSchema.parse(input.spaceId);
  const compartmentId = CompartmentIdSchema.parse(input.compartmentId);
  const now = input.nowMs ?? Date.now();
  const tokenBudget = Math.max(300, Math.floor(input.tokenBudget ?? 2400));
  const maxExcerptFiles = Math.max(1, Math.min(12, Math.floor(input.maxExcerptFiles ?? 6)));

  const validatedEntries = input.files.map((raw) => {
    const entry = FolderManifestEntrySchema.parse(raw);
    const p = entry.relativePath;
    if (
      /(?:^|[\\/])\.\.(?:$|[\\/])/.test(p) ||
      p.startsWith("/") ||
      p.startsWith("\\") ||
      p.startsWith("~") ||
      /^[A-Za-z]:/.test(p)
    ) {
      throw new Error(`InvalidManifestPath: absolute or traversal path rejected in '${p}'`);
    }
    return { entry, category: classifyFolderFile(entry) };
  });

  const categoryCounts: Record<IcebreakerFileCategory, number> = {
    doc: 0, sheet: 0, pdf: 0, code: 0, media: 0, misc: 0,
  };
  for (const item of validatedEntries) categoryCounts[item.category] += 1;

  const rankedAnchors = validatedEntries
    .map((item) => ({ ...item, ...scoreAnchorCandidate(item.entry, item.category) }))
    .sort((a, b) => b.score - a.score || b.entry.modifiedAtMs - a.entry.modifiedAtMs || a.entry.relativePath.localeCompare(b.entry.relativePath));

  const keyAnchors: IcebreakerAnchor[] = rankedAnchors.slice(0, 8).map((r) => ({
    path: r.entry.relativePath,
    category: r.category,
    reason: r.reason,
  }));

  const { ambiguities, versionGroups } = detectFolderAmbiguities(validatedEntries);

  // Reserve base budget for inventory, actions, and synthesis scaffolding before reading excerpts.
  let estimatedTokensUsed = 80 + keyAnchors.length * 10 + Math.min(6, ambiguities.length) * 16;
  const excerptFacts: SynthesisLineDraft[] = [];
  let excerptedCount = 0;

  if (input.readExcerpt) {
    const excerptable = rankedAnchors.filter((r) => r.category !== "media" && r.entry.sizeBytes > 0);
    for (const candidate of excerptable) {
      if (excerptedCount >= maxExcerptFiles) break;
      const remainingTokens = tokenBudget - estimatedTokensUsed - 80;
      if (remainingTokens < 40) break;
      const maxChars = Math.min(480, Math.max(80, Math.floor(remainingTokens * 2.4)));
      const rawExcerpt = await input.readExcerpt(candidate.entry.relativePath, maxChars);
      if (!rawExcerpt || !rawExcerpt.trim()) continue;
      const cleaned = rawExcerpt.replace(/\s+/g, " ").trim().slice(0, maxChars);
      const lineText = `Anchor '${candidate.entry.relativePath}' (${candidate.category}): ${cleaned.slice(0, 220)}`;
      const evidenceQuote = `[${candidate.entry.relativePath}] ${cleaned.slice(0, 320)}`;
      const lineTokens = estimateMemoryTokens(`${lineText} ${evidenceQuote}`);
      if (estimatedTokensUsed + lineTokens > tokenBudget) break;
      estimatedTokensUsed += lineTokens;
      excerptedCount += 1;
      excerptFacts.push({
        text: lineText,
        evidenceQuote,
      });
    }
  }

  const activeCategories = Object.entries(categoryCounts)
    .filter(([, count]) => count > 0)
    .map(([k, count]) => `${k}:${count}`)
    .join(", ");

  const inventorySummary =
    validatedEntries.length === 0
      ? "Mounted folder is currently empty (0 files)."
      : `Scanned ${validatedEntries.length} file(s) (${activeCategories}).`;

  const actions: IcebreakerAction[] = [];

  for (const [stem, paths] of versionGroups.entries()) {
    if (paths.length >= 2 && paths.some((p) => VERSION_SUFFIX_RX.test(getBaseName(p).replace(/\.[^.]+$/, "")))) {
      actions.push({
        id: makeActionId(`clarify:${stem}`),
        priority: "high",
        label: `Confirm canonical version for '${stem}'`,
        description: `Pick which of the ${paths.length} versioned files is authoritative before editing or summarizing.`,
        targetPaths: paths.slice(0, 8),
        actionKind: "clarify",
      });
      if (actions.length >= 3) break;
    }
  }

  if (categoryCounts.sheet > 0 && (categoryCounts.pdf > 0 || categoryCounts.doc > 0)) {
    const numericTargets = validatedEntries
      .filter((e) => e.category === "sheet" || e.category === "pdf" || e.category === "doc")
      .map((e) => e.entry.relativePath)
      .slice(0, 8);
    actions.push({
      id: makeActionId("recalc:sheets-vs-docs"),
      priority: "high",
      label: "Cross-check spreadsheet figures against reports/PDFs",
      description: "Run deep-read-recalc-v1 to extract and verify numbers across tables and narrative docs.",
      targetPaths: numericTargets,
      actionKind: "recalc",
    });
  }

  if (keyAnchors.length > 0) {
    actions.push({
      id: makeActionId("summarize:anchors"),
      priority: actions.length === 0 ? "high" : "medium",
      label: `Distill top ${Math.min(3, keyAnchors.length)} anchor file(s) into workspace brief`,
      description: "Read anchor documents in full and lock key constraints into Living Synthesis.",
      targetPaths: keyAnchors.slice(0, 5).map((a) => a.path),
      actionKind: "summarize",
    });
  }

  if (categoryCounts.misc + categoryCounts.media > 0) {
    const clutterPaths = validatedEntries
      .filter((e) => e.category === "misc" || e.category === "media")
      .map((e) => e.entry.relativePath)
      .slice(0, 8);
    actions.push({
      id: makeActionId("organize:misc"),
      priority: "low",
      label: `Triage ${categoryCounts.misc + categoryCounts.media} media/misc file(s)`,
      description: "Decide which assets belong to the active deliverable vs archive.",
      targetPaths: clutterPaths,
      actionKind: "organize",
    });
  }

  actions.push({
    id: makeActionId("review:synthesis"),
    priority: "medium",
    label: "Review and pin initial workspace goal",
    description: "Confirm the generated 6-section Living Synthesis draft so future turns stay anchored.",
    targetPaths: keyAnchors.slice(0, 3).map((a) => a.path),
    actionKind: "review",
  });

  const unreadCount = Math.max(0, validatedEntries.length - excerptedCount);
  const synthesisDraft = createLivingSynthesis({
    spaceId,
    compartmentId,
    nowMs: now,
    sections: {
      goalAndJudgment: [
        {
          text:
            validatedEntries.length === 0
              ? "Empty workspace ready for initial materials or goal definition."
              : `Initial folder intake across ${validatedEntries.length} file(s); anchor files identified for Turn-1 orientation.`,
          evidenceQuote: inventorySummary,
        },
      ],
      verifiedFacts: [
        { text: inventorySummary, evidenceQuote: `Manifest scan (${validatedEntries.length} entries)` },
        ...excerptFacts,
      ],
      openTensions: ambiguities.slice(0, 6).map((amb) => ({
        text: amb,
        evidenceQuote: `Detected during folder manifest intake (${validatedEntries.length} files)`,
      })),
      rejectedOptions: [],
      blockersAndNextStep: actions.slice(0, 4).map((a) => ({
        text: `[${a.priority}] ${a.label}: ${a.description}`,
        evidenceQuote: a.targetPaths.length > 0 ? `Targets: ${a.targetPaths.slice(0, 3).join(", ")}` : a.label,
      })),
      knownGaps: [
        ...(unreadCount > 0
          ? [
              {
                text: `${unreadCount} file(s) not yet read in full due to Turn-1 token budget (${tokenBudget} tokens).`,
                evidenceQuote: `Excerpted ${excerptedCount}/${validatedEntries.length} files within budget.`,
              },
            ]
          : []),
        ...(categoryCounts.media > 0
          ? [
              {
                text: `${categoryCounts.media} media asset(s) require multimodal inspection if relevant.`,
                evidenceQuote: `Media count: ${categoryCounts.media}`,
              },
            ]
          : []),
      ],
    },
  });

  const finalTokensUsed = Math.max(estimatedTokensUsed, 1);
  return IcebreakerProposalSchema.parse({
    spaceId,
    compartmentId,
    generatedAtMs: now,
    totalFiles: validatedEntries.length,
    categoryCounts,
    keyAnchors,
    ambiguities,
    synthesisDraft,
    actions: actions.slice(0, 12),
    tokenBudget,
    estimatedTokensUsed: finalTokensUsed,
  });
}
