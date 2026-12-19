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
import { detectPreferredLocale } from "./bilingual-tokens.ts";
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
  /** Optional explicit locale (`zh` | `en`); auto-detects `zh` from spaceName/filenames/excerpts when omitted. */
  locale?: "zh" | "en";
  /** Optional workspace display name used for locale auto-detection. */
  spaceName?: string;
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
  /(?:^|\/)(?:readme|index|overview|summary|roadmap|package\.json|pyproject\.toml|cargo\.toml)|(?:总览|说明|汇总|概览|目录|首页)/i;
const ANCHOR_NAME_RX =
  /(?:^|\/)(?:plan|spec|proposal|brief|report|budget|contract|agenda)|(?:方案|预算|合同|清单|报价|计划|笔记|汇报|周报|复盘|台账|规划|排期)/i;
const VERSION_SUFFIX_RX =
  /(?:(?:[-_\s]+(?:v\d+(?:\.\d+)?|final|rev\d+|draft|copy|old|new|backup))|(?:[-_\s]*(?:\(\d+\)|（\d+）|定稿|终稿|最终版|草稿|初稿|副本|旧版|新版|备份|修订版?)))+$/iu;

const CATEGORY_LABELS_ZH: Readonly<Record<IcebreakerFileCategory, string>> = {
  doc: "文档",
  sheet: "表格",
  pdf: "PDF",
  code: "代码/配置",
  media: "图片/音视频",
  misc: "其他",
};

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

function scoreAnchorCandidate(
  entry: FolderManifestEntry,
  category: IcebreakerFileCategory,
): { score: number; reasonTags: string[] } {
  let score = 0;
  const reasonTags: string[] = [];
  if (PRIMARY_ENTRY_NAME_RX.test(entry.relativePath)) {
    score += 70;
    reasonTags.push("primary");
  } else if (ANCHOR_NAME_RX.test(entry.relativePath)) {
    score += 45;
    reasonTags.push("deliverable");
  }
  const depth = entry.relativePath.split(/[\\/]/).filter(Boolean).length;
  if (depth === 1) {
    score += 15;
    reasonTags.push("root");
  }
  if (category === "doc" || category === "pdf" || category === "sheet") {
    score += 18;
    reasonTags.push(`artifact:${category}`);
  } else if (category === "code") {
    score += 8;
  }
  if (entry.sizeBytes > 0 && entry.sizeBytes <= 5_000_000) {
    score += Math.min(12, Math.floor(Math.log10(entry.sizeBytes + 10) * 2));
  }
  return { score, reasonTags };
}

function formatAnchorReason(
  reasonTags: readonly string[],
  category: IcebreakerFileCategory,
  locale: "zh" | "en",
): string {
  if (locale === "zh") {
    const parts = reasonTags.map((tag) => {
      if (tag === "primary") return "核心入口/总览文档";
      if (tag === "deliverable") return "关键业务/方案文件";
      if (tag === "root") return "根目录文件";
      if (tag.startsWith("artifact:")) return `主要${CATEGORY_LABELS_ZH[category]}资料`;
      return tag;
    });
    return parts.length > 0 ? parts.join("，") : `近期${CATEGORY_LABELS_ZH[category]}文件`;
  }
  const parts = reasonTags.map((tag) => {
    if (tag === "primary") return "primary entry/overview manifest";
    if (tag === "deliverable") return "key deliverable document naming";
    if (tag === "root") return "root-level file";
    if (tag.startsWith("artifact:")) return `${category} primary artifact`;
    return tag;
  });
  return parts.length > 0 ? parts.join(", ") : `recent ${category} file`;
}

function detectFolderAmbiguities(
  entries: readonly { entry: FolderManifestEntry; category: IcebreakerFileCategory }[],
  locale: "zh" | "en",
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
          locale === "zh"
            ? `发现「${stem}」存在多个并存版本：${paths.slice(0, 4).join("、")} —— 请确认哪一份为当前定稿。`
            : `Multiple competing versions for '${stem}': ${paths.slice(0, 4).join(", ")} — confirm which file is authoritative.`,
        );
      }
    }
  }

  for (const [base, paths] of byBaseName.entries()) {
    if (paths.length >= 2) {
      ambiguities.push(
        locale === "zh"
          ? `同名文件「${base}」出现在 ${paths.length} 个位置：${paths.slice(0, 3).join("、")}。`
          : `Duplicate filename '${base}' appears in ${paths.length} locations: ${paths.slice(0, 3).join(", ")}.`,
      );
    }
  }

  if (entries.length >= 4 && !entries.some((e) => PRIMARY_ENTRY_NAME_RX.test(e.entry.relativePath))) {
    ambiguities.push(
      locale === "zh"
        ? "未发现总览、说明或目录入口文档，建议先确认本工作区的核心目标与入口文件。"
        : "No README or index anchor found; primary objective and folder entry point need confirmation.",
    );
  }

  const hasSheets = entries.some((e) => e.category === "sheet");
  const hasDocsOrPdf = entries.some((e) => e.category === "pdf" || e.category === "doc");
  if (hasSheets && hasDocsOrPdf) {
    ambiguities.push(
      locale === "zh"
        ? "目录同时包含表格数据与文字说明/PDF 报告，建议交叉核对关键数字与口径。"
        : "Folder mixes spreadsheets with narrative docs/PDFs — figures may require cross-source recalculation.",
    );
  }

  if (emptyFiles.length > 0) {
    ambiguities.push(
      locale === "zh"
        ? `检测到 ${emptyFiles.length} 个空文件（0 字节）：${emptyFiles.slice(0, 3).join("、")}。`
        : `${emptyFiles.length} empty (0-byte) file(s) detected: ${emptyFiles.slice(0, 3).join(", ")}.`,
    );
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

  // Pre-read excerpts within budget so CJK snippet content also informs locale auto-detection.
  let estimatedTokensUsed = 80 + Math.min(8, rankedAnchors.length) * 10;
  const rawExcerpts: Array<{ path: string; category: IcebreakerFileCategory; cleaned: string }> = [];
  if (input.readExcerpt) {
    const excerptable = rankedAnchors.filter((r) => r.category !== "media" && r.entry.sizeBytes > 0);
    for (const candidate of excerptable) {
      if (rawExcerpts.length >= maxExcerptFiles) break;
      const remainingTokens = tokenBudget - estimatedTokensUsed - 80;
      if (remainingTokens < 40) break;
      const maxChars = Math.min(480, Math.max(80, Math.floor(remainingTokens * 2.4)));
      const rawExcerpt = await input.readExcerpt(candidate.entry.relativePath, maxChars);
      if (!rawExcerpt || !rawExcerpt.trim()) continue;
      const cleaned = rawExcerpt.replace(/\s+/g, " ").trim().slice(0, maxChars);
      const approxTokens = estimateMemoryTokens(`${candidate.entry.relativePath} ${cleaned.slice(0, 220)} ${cleaned.slice(0, 320)}`) + 10;
      if (estimatedTokensUsed + approxTokens > tokenBudget) break;
      estimatedTokensUsed += approxTokens;
      rawExcerpts.push({ path: candidate.entry.relativePath, category: candidate.category, cleaned });
    }
  }

  const localeSample = [
    input.spaceName ?? "",
    ...validatedEntries.map((v) => v.entry.relativePath),
    ...rawExcerpts.map((e) => e.cleaned),
  ].join("\n");
  const locale = detectPreferredLocale(localeSample, input.locale);

  const keyAnchors: IcebreakerAnchor[] = rankedAnchors.slice(0, 8).map((r) => ({
    path: r.entry.relativePath,
    category: r.category,
    reason: formatAnchorReason(r.reasonTags, r.category, locale),
  }));

  const { ambiguities, versionGroups } = detectFolderAmbiguities(validatedEntries, locale);
  estimatedTokensUsed = Math.min(tokenBudget, estimatedTokensUsed + Math.min(6, ambiguities.length) * 16);

  const excerptFacts: SynthesisLineDraft[] = rawExcerpts.map((ex) => ({
    text:
      locale === "zh"
        ? `关键文件「${ex.path}」（${CATEGORY_LABELS_ZH[ex.category]}）：${ex.cleaned.slice(0, 220)}`
        : `Anchor '${ex.path}' (${ex.category}): ${ex.cleaned.slice(0, 220)}`,
    evidenceQuote: `[${ex.path}] ${ex.cleaned.slice(0, 320)}`,
  }));
  const excerptedCount = rawExcerpts.length;

  const activeCategories = Object.entries(categoryCounts)
    .filter(([, count]) => count > 0)
    .map(([k, count]) =>
      locale === "zh" ? `${CATEGORY_LABELS_ZH[k as IcebreakerFileCategory]} ${count} 份` : `${k}:${count}`,
    )
    .join(locale === "zh" ? "、" : ", ");

  const inventorySummary =
    validatedEntries.length === 0
      ? locale === "zh"
        ? "当前挂载目录为空（0 个文件）。"
        : "Mounted folder is currently empty (0 files)."
      : locale === "zh"
        ? `已扫描 ${validatedEntries.length} 个文件（${activeCategories}）。`
        : `Scanned ${validatedEntries.length} file(s) (${activeCategories}).`;

  const actions: IcebreakerAction[] = [];

  for (const [stem, paths] of versionGroups.entries()) {
    if (paths.length >= 2 && paths.some((p) => VERSION_SUFFIX_RX.test(getBaseName(p).replace(/\.[^.]+$/, "")))) {
      actions.push({
        id: makeActionId(`clarify:${stem}`),
        priority: "high",
        label: locale === "zh" ? `确认「${stem}」的最终定稿版本` : `Confirm canonical version for '${stem}'`,
        description:
          locale === "zh"
            ? `在 ${paths.length} 个相近版本中选定当前有效文件，避免基于旧稿修改或总结。`
            : `Pick which of the ${paths.length} versioned files is authoritative before editing or summarizing.`,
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
      label: locale === "zh" ? "交叉核对表格数字与文字报告" : "Cross-check spreadsheet figures against reports/PDFs",
      description:
        locale === "zh"
          ? "提取表格与说明文档/PDF 中的关键指标并复算，及时发现口径或数值差异。"
          : "Extract and cross-check key numbers across spreadsheets and narrative docs/PDFs for discrepancies.",
      targetPaths: numericTargets,
      actionKind: "recalc",
    });
  }

  if (keyAnchors.length > 0) {
    const topN = Math.min(3, keyAnchors.length);
    actions.push({
      id: makeActionId("summarize:anchors"),
      priority: actions.length === 0 ? "high" : "medium",
      label:
        locale === "zh"
          ? `提炼前 ${topN} 份核心资料为工作区简报`
          : `Distill top ${topN} anchor file(s) into workspace brief`,
      description:
        locale === "zh"
          ? "完整通读核心文件并将关键目标、边界与约束沉淀到现状摘要。"
          : "Read anchor documents in full and lock key constraints into Living Synthesis.",
      targetPaths: keyAnchors.slice(0, 5).map((a) => a.path),
      actionKind: "summarize",
    });
  }

  if (categoryCounts.misc + categoryCounts.media > 0) {
    const clutterCount = categoryCounts.misc + categoryCounts.media;
    const clutterPaths = validatedEntries
      .filter((e) => e.category === "misc" || e.category === "media")
      .map((e) => e.entry.relativePath)
      .slice(0, 8);
    actions.push({
      id: makeActionId("organize:misc"),
      priority: "low",
      label: locale === "zh" ? `整理 ${clutterCount} 份图片/音视频及其他素材` : `Triage ${clutterCount} media/misc file(s)`,
      description:
        locale === "zh"
          ? "区分当前交付所需素材与可归档历史文件，保持目录清爽。"
          : "Decide which assets belong to the active deliverable vs archive.",
      targetPaths: clutterPaths,
      actionKind: "organize",
    });
  }

  actions.push({
    id: makeActionId("review:synthesis"),
    priority: "medium",
    label: locale === "zh" ? "确认并固定初始工作区目标" : "Review and pin initial workspace goal",
    description:
      locale === "zh"
        ? "核对自动生成的六栏现状摘要草稿，让后续协作始终对齐你的核心意图。"
        : "Confirm the generated 6-section Living Synthesis draft so future turns stay anchored.",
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
              ? locale === "zh"
                ? "当前工作区为空，随时可以放入资料或先写下你的目标。"
                : "Empty workspace ready for initial materials or goal definition."
              : locale === "zh"
                ? `已完成首批 ${validatedEntries.length} 份资料梳理，并定位核心入口文档，便于快速上手。`
                : `Initial folder intake across ${validatedEntries.length} file(s); anchor files identified for Turn-1 orientation.`,
          evidenceQuote: inventorySummary,
        },
      ],
      verifiedFacts: [
        {
          text: inventorySummary,
          evidenceQuote: locale === "zh" ? `目录清点（共 ${validatedEntries.length} 项）` : `Manifest scan (${validatedEntries.length} entries)`,
        },
        ...excerptFacts,
      ],
      openTensions: ambiguities.slice(0, 6).map((amb) => ({
        text: amb,
        evidenceQuote:
          locale === "zh"
            ? `目录初次盘点发现（共 ${validatedEntries.length} 个文件）`
            : `Detected during folder manifest intake (${validatedEntries.length} files)`,
      })),
      rejectedOptions: [],
      blockersAndNextStep: actions.slice(0, 4).map((a) => ({
        text: `[${a.priority}] ${a.label}: ${a.description}`,
        evidenceQuote:
          a.targetPaths.length > 0
            ? `${locale === "zh" ? "涉及文件" : "Targets"}: ${a.targetPaths.slice(0, 3).join(locale === "zh" ? "、" : ", ")}`
            : a.label,
      })),
      knownGaps: [
        ...(unreadCount > 0
          ? [
              {
                text:
                  locale === "zh"
                    ? `受首轮阅读预算（${tokenBudget} tokens）限制，仍有 ${unreadCount} 份文件尚未全文通读。`
                    : `${unreadCount} file(s) not yet read in full due to Turn-1 token budget (${tokenBudget} tokens).`,
                evidenceQuote:
                  locale === "zh"
                    ? `预算内已摘录 ${excerptedCount}/${validatedEntries.length} 份文件。`
                    : `Excerpted ${excerptedCount}/${validatedEntries.length} files within budget.`,
              },
            ]
          : []),
        ...(categoryCounts.media > 0
          ? [
              {
                text:
                  locale === "zh"
                    ? `包含 ${categoryCounts.media} 份图片或音视频素材，如需分析细节可进一步查看。`
                    : `${categoryCounts.media} media asset(s) require multimodal inspection if relevant.`,
                evidenceQuote: locale === "zh" ? `媒体文件数：${categoryCounts.media}` : `Media count: ${categoryCounts.media}`,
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
