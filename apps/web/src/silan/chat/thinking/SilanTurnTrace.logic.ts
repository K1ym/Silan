import type { SilanBotId } from "@t3tools/contracts/silan/bots";
import type {
  SilanConversationId,
  SilanMemory,
  SilanMemoryId,
  SilanRevision,
  SilanUnderstanding,
  SilanUnderstandingId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import type {
  SilanRunActivity,
  SilanRunRecovery,
  SilanRunSummary,
} from "@t3tools/contracts/silan/protocol";
import type { SilanWork, SilanWorkId } from "@t3tools/contracts/silan/work";

import {
  formatShortSilanMonthDay,
  shortenSilanMemoryLabel,
} from "../../../components/silan/SilanConversation.logic";

export type SilanFlowerStage = "thinking" | "streaming" | "settled";

export interface SilanReasoningSegmentInput {
  readonly id?: string;
  readonly round?: number;
  readonly text: string;
  readonly truncated?: boolean;
  readonly durationMs?: number;
  readonly afterActivityIndex?: number;
}

export interface SilanLiveToolInput {
  readonly id: string;
  readonly tool: string;
  readonly targetLabel?: string;
  readonly status: "running" | "done" | "error";
  readonly durationMs?: number;
  readonly error?: string;
}

export type SilanTraceVerbKind =
  | "checkingMemory"
  | "checkedMemory"
  | "savedMemory"
  | "savedRemembrance"
  | "revisedMemory"
  | "checkedUnderstanding"
  | "recordedUnderstanding"
  | "revisedUnderstanding"
  | "retractedUnderstanding"
  | "updatedRule"
  | "blockedInference"
  | "unblockedInference"
  | "readingNote"
  | "writingNote"
  | "readNote"
  | "createdNote"
  | "updatedNote"
  | "readingFile"
  | "readFile"
  | "searchingNotes"
  | "searchedNotes"
  | "searchingTopics"
  | "searchedTopics"
  | "searchingRecords"
  | "searchedRecords"
  | "draftingBot"
  | "draftedBot"
  | "dispatchingTask"
  | "dispatchedTask"
  | "checkedTask"
  | "cancelledTask"
  | "verifiedTask"
  | "recordedJudgement"
  | "completedSubtask"
  | "failedSubtask"
  | "updatedSpace"
  | "updatedMatter"
  | "renamedTopic"
  | "callingTool"
  | "calledTool"
  | "failedTool";

export type SilanTraceSpaceScope =
  | { readonly kind: "global" }
  | { readonly kind: "space"; readonly spaceId?: string | undefined; readonly title: string };

export interface SilanTraceMemorySource {
  readonly kind: "memory";
  readonly memoryId: SilanMemoryId;
  readonly revision: SilanRevision;
  readonly label: string;
  readonly origin: "userStated" | "silanInferred";
  readonly dateLabel: string;
  readonly quote: string;
  readonly fromTopicTitle?: string;
  readonly spaceScope?: SilanTraceSpaceScope;
  readonly canPause: boolean;
}

export interface SilanTraceUnderstandingSource {
  readonly kind: "understanding";
  readonly understandingId: SilanUnderstandingId;
  readonly revision: SilanRevision;
  readonly label: string;
  readonly origin: "userStated" | "silanInferred" | "thirdPartyClaim";
  readonly dateLabel: string;
  readonly quote: string;
  readonly fromTopicTitle?: string;
  readonly spaceScope?: SilanTraceSpaceScope;
  readonly canPause: boolean;
}

export type SilanTracePillTarget =
  | {
      readonly kind: "note";
      readonly objectId?: SilanWorkObjectId;
      readonly label: string;
    }
  | {
      readonly kind: "memory";
      readonly label: string;
      readonly source?: SilanTraceMemorySource;
    }
  | {
      readonly kind: "understanding";
      readonly label: string;
      readonly source?: SilanTraceUnderstandingSource;
    }
  | {
      readonly kind: "file";
      readonly path: string;
      readonly label: string;
      readonly line?: number;
      readonly page?: number;
      readonly byteRange?: { readonly start: number; readonly end: number };
      readonly isMaterialAttachment: boolean;
    }
  | {
      readonly kind: "bot";
      readonly label: string;
      readonly botId?: SilanBotId;
      readonly workId?: SilanWorkId;
      readonly avatarSeed?: string;
      readonly summary?: string;
      readonly runnerInstanceId?: string;
    }
  | {
      readonly kind: "space";
      readonly label: string;
      readonly spaceId?: string;
    }
  | {
      readonly kind: "matter";
      readonly label: string;
    }
  | {
      readonly kind: "inline";
      readonly drawerKey: string;
      readonly label: string;
      readonly detailKind: "notes" | "topics" | "tool" | "error";
      readonly toolName?: string;
      readonly errorText?: string;
    };

export type SilanTraceItem =
  | {
      readonly kind: "thought";
      readonly key: string;
      readonly text: string;
    }
  | {
      readonly kind: "hiddenReasoning";
      readonly key: string;
    }
  | {
      readonly kind: "plan";
      readonly key: string;
      readonly steps: ReadonlyArray<{
        readonly step: string;
        readonly status: "pending" | "in_progress" | "done";
      }>;
    }
  | {
      readonly kind: "step";
      readonly key: string;
      readonly status: "running" | "done" | "error";
      readonly verb: SilanTraceVerbKind;
      readonly pill?: SilanTracePillTarget;
      readonly durationSeconds?: string;
    }
  | {
      readonly kind: "recovery";
      readonly key: string;
      readonly recovered: SilanRunRecovery;
    }
  | {
      readonly kind: "budget";
      readonly key: string;
    };

export interface SilanTraceSummaryMetrics {
  readonly readCount: number;
  readonly searchCount: number;
  readonly wroteNote: boolean;
  readonly savedMemory: boolean;
  readonly updatedUnderstanding: boolean;
  readonly updatedSpace: boolean;
  readonly updatedMatter: boolean;
  readonly draftedBotName: string | null;
  readonly dispatchedTask: boolean;
  readonly otherToolCount: number;
  readonly failedToolCount: number;
}

export interface SilanTurnTraceProjection {
  readonly stage: SilanFlowerStage;
  readonly hasThinking: boolean;
  readonly thinkingSeconds: string | null;
  readonly totalSeconds: string | null;
  readonly isPureGreeting: boolean;
  readonly canExpand: boolean;
  readonly preSpeechHint:
    | { readonly kind: "step"; readonly text: string }
    | { readonly kind: "thoughtHeading"; readonly text: string }
    | { readonly kind: "verbTarget"; readonly verb: SilanTraceVerbKind; readonly target?: string }
    | null;
  readonly metrics: SilanTraceSummaryMetrics;
  readonly items: ReadonlyArray<SilanTraceItem>;
}

function resolveSilanFlowerStage(input: {
  readonly runStatus: SilanRunSummary["status"];
  readonly hasVisibleText: boolean;
  readonly bufferDraining: boolean;
}): SilanFlowerStage {
  if (input.runStatus === "queued" || (input.runStatus === "running" && !input.hasVisibleText)) {
    return "thinking";
  }
  if (input.runStatus === "running" || input.bufferDraining) {
    return "streaming";
  }
  return "settled";
}

const THOUGHT_BOLD_HEADING_RE = /(?:^|\n)[ \t]*(?:#{1,6}[ \t]+)?\*\*([^*\n]+?)\*\*/gu;

export function extractLatestSilanThoughtHeading(text: string, maxChars = 56): string | null {
  if (!text) return null;
  let latest: string | null = null;
  for (const match of text.matchAll(THOUGHT_BOLD_HEADING_RE)) {
    const cleaned = (match[1] ?? "")
      .replace(/\s+/gu, " ")
      .replace(/[:：]\s*$/u, "")
      .trim();
    if (cleaned.length > 0) {
      latest = cleaned;
    }
  }
  if (!latest) return null;
  const glyphs = Array.from(latest);
  if (glyphs.length <= maxChars) return latest;
  return `${glyphs.slice(0, maxChars).join("").trimEnd()}…`;
}

export function computeSilanFlowerSettleAngles(input: {
  readonly previousStage: "thinking" | "streaming";
  readonly elapsedMs: number;
}): {
  readonly primaryFromDeg: number;
  readonly ochreFromDeg: number;
  readonly targetDeg: 0 | 72;
} {
  const cycleMs = input.previousStage === "thinking" ? 900 : 1300;
  const lagMs = 200;
  const elapsed = Math.max(0, input.elapsedMs);
  const primaryFromDeg = Number((((elapsed % cycleMs) / cycleMs) * 72).toFixed(2));
  const ochrePhaseMs = (((elapsed - lagMs) % cycleMs) + cycleMs) % cycleMs;
  const ochreRawDeg = Number(((ochrePhaseMs / cycleMs) * 72).toFixed(2));

  if (primaryFromDeg < 2) {
    return {
      primaryFromDeg,
      ochreFromDeg: ochreRawDeg > 36 ? Number((ochreRawDeg - 72).toFixed(2)) : ochreRawDeg,
      targetDeg: 0,
    };
  }

  return {
    primaryFromDeg,
    ochreFromDeg:
      ochreRawDeg > primaryFromDeg ? Number((ochreRawDeg - 72).toFixed(2)) : ochreRawDeg,
    targetDeg: 72,
  };
}

export function stepSilanStreamBuffer(input: {
  readonly targetLength: number;
  readonly displayedLength: number;
  readonly carry: number;
  readonly deltaMs: number;
  readonly runActive: boolean;
  readonly reducedMotion?: boolean;
}): {
  readonly displayedLength: number;
  readonly carry: number;
  readonly draining: boolean;
} {
  if (input.reducedMotion || input.targetLength <= input.displayedLength) {
    return {
      displayedLength: input.targetLength,
      carry: 0,
      draining: false,
    };
  }
  const dtSeconds = Math.min(0.064, Math.max(0.004, input.deltaMs / 1000));
  const backlog = input.targetLength - input.displayedLength;
  const charsPerSecond = input.runActive
    ? Math.max(48, backlog * 6.5)
    : Math.max(120, backlog * 14);
  const totalAdvance = input.carry + charsPerSecond * dtSeconds;
  const wholeChars = Math.floor(totalAdvance);
  const nextDisplayed = Math.min(input.targetLength, input.displayedLength + wholeChars);
  return {
    displayedLength: nextDisplayed,
    carry: nextDisplayed >= input.targetLength ? 0 : totalAdvance - wholeChars,
    draining: nextDisplayed < input.targetLength,
  };
}

export function sliceSilanCodePoints(
  codePoints: ReadonlyArray<string>,
  fullText: string,
  displayedLength: number,
): string {
  if (displayedLength >= codePoints.length) return fullText;
  if (displayedLength <= 0) return "";
  return codePoints.slice(0, displayedLength).join("");
}

function formatDurationSeconds(ms: number | undefined): string | null {
  if (ms === undefined || !Number.isFinite(ms) || ms <= 0) return null;
  const seconds = Math.max(0.1, ms / 1000);
  return seconds < 10 ? seconds.toFixed(1) : String(Math.round(seconds));
}

const PAGINATED_DOC_EXT_RE = /\.(?:pdf|docx?|pptx?|xlsx?|odt|odp|ods|epub)$/iu;

function parseFileTarget(rawName: string): {
  readonly cleanPath: string;
  readonly line?: number;
  readonly lineSuffix?: string;
  readonly page?: number;
  readonly pageSuffix?: string;
} {
  const trimmed = rawName.trim();

  const cnPageMatch =
    /^(.*?)(?::|\s*·\s*|\s*[（(]|\s+)第\s*(\d+)(?:\s*[–-]\s*(\d+))?\s*页[)）]?$/u.exec(trimmed);
  if (cnPageMatch) {
    const cleanPath = (cnPageMatch[1] ?? trimmed).trim();
    const startPage = Number.parseInt(cnPageMatch[2] ?? "", 10);
    const endPage = cnPageMatch[3];
    if (!Number.isNaN(startPage) && startPage > 0) {
      const pageSuffix = endPage ? `第 ${startPage}–${endPage} 页` : `第 ${startPage} 页`;
      return { cleanPath, page: startPage, pageSuffix };
    }
  }

  const enPageMatch =
    /^(.*?)(?:#page=(\d+)|(?::|\s*·\s*|\s*\()(?:pp?\.?\s*|pages?\s+)(\d+)(?:\s*[–-]\s*(?:p\.?\s*)?(\d+))?\)?)$/iu.exec(
      trimmed,
    );
  if (enPageMatch) {
    const cleanPath = (enPageMatch[1] ?? trimmed).trim();
    const startPage = Number.parseInt(enPageMatch[2] ?? enPageMatch[3] ?? "", 10);
    const endPage = enPageMatch[4];
    if (!Number.isNaN(startPage) && startPage > 0) {
      const pageSuffix = endPage ? `p.${startPage}–${endPage}` : `p.${startPage}`;
      return { cleanPath, page: startPage, pageSuffix };
    }
  }

  const lineMatch = /^(.*?)(?::(L?)(\d+)(?:-L?(\d+))?|\s*·\s*(L)(\d+)(?:[–-](\d+))?)$/u.exec(
    trimmed,
  );
  if (!lineMatch) return { cleanPath: trimmed };
  const cleanPath = (lineMatch[1] ?? trimmed).trim();
  const explicitLineMarker = Boolean(lineMatch[2] || lineMatch[5]);
  const startNum = Number.parseInt(lineMatch[3] ?? lineMatch[6] ?? "", 10);
  const endNum = lineMatch[4] ?? lineMatch[7];
  if (Number.isNaN(startNum) || startNum <= 0) return { cleanPath };
  if (!explicitLineMarker && PAGINATED_DOC_EXT_RE.test(cleanPath)) {
    const pageSuffix = endNum ? `p.${startNum}–${endNum}` : `p.${startNum}`;
    return { cleanPath, page: startNum, pageSuffix };
  }
  const lineSuffix = endNum ? `L${startNum}–${endNum}` : `L${startNum}`;
  return { cleanPath, line: startNum, lineSuffix };
}

const MUTATION_TOOL_DUPLICATES: ReadonlySet<string> = new Set([
  "changeMemory",
  "changeUnderstanding",
  "proposeWorkingRule",
  "changeSpace",
  "proposeSpace",
  "changeMatter",
  "createNote",
  "appendToNote",
  "proposeBot",
  "updatePlan",
  "setConversationTitle",
]);

function mapToolNameToStep(tool: string): {
  readonly verb: SilanTraceVerbKind;
  readonly preSpeechVerb: SilanTraceVerbKind;
  readonly bucket: "read" | "search" | "dispatch" | "other";
} {
  switch (tool) {
    case "listUnderstanding":
      return {
        verb: "checkedUnderstanding",
        preSpeechVerb: "checkingMemory",
        bucket: "read",
      };
    case "readNote":
      return { verb: "readNote", preSpeechVerb: "readingNote", bucket: "read" };
    case "createNote":
      return { verb: "createdNote", preSpeechVerb: "writingNote", bucket: "other" };
    case "appendToNote":
      return { verb: "updatedNote", preSpeechVerb: "writingNote", bucket: "other" };
    case "readWorkFile":
    case "inspectMaterial":
      return { verb: "readFile", preSpeechVerb: "readingFile", bucket: "read" };
    case "findNotes":
    case "searchNotes":
      return { verb: "searchedNotes", preSpeechVerb: "searchingNotes", bucket: "search" };
    case "findConversations":
    case "searchConversations":
      return { verb: "searchedTopics", preSpeechVerb: "searchingTopics", bucket: "search" };
    case "listMatters":
    case "recallToolResult":
      return { verb: "searchedRecords", preSpeechVerb: "searchingRecords", bucket: "search" };
    case "proposeBot":
      return { verb: "draftedBot", preSpeechVerb: "draftingBot", bucket: "dispatch" };
    case "proposeWork":
    case "startWork":
    case "delegateSubtask":
      return { verb: "dispatchedTask", preSpeechVerb: "dispatchingTask", bucket: "dispatch" };
    case "checkWork":
      return { verb: "checkedTask", preSpeechVerb: "callingTool", bucket: "other" };
    case "cancelWork":
      return { verb: "cancelledTask", preSpeechVerb: "callingTool", bucket: "other" };
    case "verifyWork":
      return { verb: "verifiedTask", preSpeechVerb: "callingTool", bucket: "other" };
    case "recordJudgement":
      return { verb: "recordedJudgement", preSpeechVerb: "callingTool", bucket: "other" };
    case "setConversationTitle":
      return { verb: "renamedTopic", preSpeechVerb: "callingTool", bucket: "other" };
    default:
      return { verb: "calledTool", preSpeechVerb: "callingTool", bucket: "other" };
  }
}

function formatNoteTargetTitle(raw: string): string {
  const clean = raw.trim();
  if (!clean) return "";
  return clean.startsWith("《") && clean.endsWith("》") ? clean : `《${clean}》`;
}

function formatReasoningThoughtText(raw: string, truncated?: boolean): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (truncated && !trimmed.endsWith("…")) {
    return `${trimmed}…`;
  }
  return trimmed;
}

export function projectSilanTurnTrace(input: {
  readonly run: Pick<
    SilanRunSummary,
    "status" | "failure" | "activity" | "usage" | "materialNames" | "memoryUses"
  >;
  readonly hasVisibleText: boolean;
  readonly bufferDraining: boolean;
  readonly hideBudgetOutcome?: boolean;
  readonly conversationId?: SilanConversationId;
  readonly messageCreatedAt?: string;
  readonly nextMessageCreatedAt?: string;
  readonly combinedText?: string;
  readonly notes?: ReadonlyArray<Pick<SilanNotePage, "id" | "title">>;
  readonly memories?: ReadonlyArray<
    Pick<
      SilanMemory,
      | "id"
      | "revision"
      | "text"
      | "kind"
      | "origin"
      | "status"
      | "conversationId"
      | "reference"
      | "createdAt"
      | "updatedAt"
    >
  >;
  readonly understandings?: ReadonlyArray<
    Pick<
      SilanUnderstanding,
      | "id"
      | "revision"
      | "text"
      | "scope"
      | "origin"
      | "status"
      | "conversationId"
      | "spaceId"
      | "createdAt"
      | "updatedAt"
    >
  >;
  readonly bots?: ReadonlyArray<{
    readonly id: SilanBotId;
    readonly name: string;
    readonly summary: string;
    readonly avatar: { readonly seed: string };
    readonly defaultRunner: { readonly instanceId: string };
  }>;
  readonly anchoredWorks?: ReadonlyArray<SilanWork>;
  readonly conversationTitles?: ReadonlyMap<SilanConversationId, string>;
  readonly spacesById?: ReadonlyMap<string, { readonly title: string }>;
  readonly canPauseMemory?: boolean;
  readonly canPauseUnderstanding?: boolean;
  readonly retainedPausedEntityKeys?: ReadonlySet<string> | undefined;
  readonly reasoningText?: string;
  readonly liveReasoningRound?: number;
  readonly liveReasoningElapsedMs?: number;
  readonly reasoningSegments?: ReadonlyArray<SilanReasoningSegmentInput>;
  readonly thinkingDurationMs?: number;
  readonly liveTools?: ReadonlyArray<SilanLiveToolInput>;
}): SilanTurnTraceProjection {
  const stage = resolveSilanFlowerStage({
    runStatus: input.run.status,
    hasVisibleText: input.hasVisibleText,
    bufferDraining: input.bufferDraining,
  });

  const activity = input.run.activity ?? [];
  const notes = input.notes ?? [];
  const memories = input.memories ?? [];
  const understandings = input.understandings ?? [];
  const bots = input.bots ?? [];
  const anchoredWorks = input.anchoredWorks ?? [];
  const materialSet = new Set(input.run.materialNames);
  const combinedText = input.combinedText ?? "";

  const persistedReasoningEntries = activity.filter(
    (entry): entry is Extract<SilanRunActivity, { kind: "reasoning" }> =>
      entry.kind === "reasoning" && entry.text.trim().length > 0,
  );
  const persistedReasoningRounds = new Set(persistedReasoningEntries.map((entry) => entry.round));
  const liveReasoningText = input.reasoningText
    ? formatReasoningThoughtText(input.reasoningText)
    : "";
  const hasLiveUnpersistedReasoning =
    liveReasoningText.length > 0 &&
    (input.liveReasoningRound === undefined ||
      !persistedReasoningRounds.has(input.liveReasoningRound));

  const hasPlan = activity.some((entry) => entry.kind === "plan" && entry.steps.length > 0);
  const explicitReasoningSegments =
    persistedReasoningEntries.length === 0 &&
    input.reasoningSegments &&
    input.reasoningSegments.length > 0
      ? input.reasoningSegments.filter((seg) => seg.text.trim().length > 0)
      : [];
  const hasVisibleReasoning =
    persistedReasoningEntries.length > 0 ||
    hasLiveUnpersistedReasoning ||
    explicitReasoningSegments.length > 0 ||
    hasPlan;
  const reasoningTokens = input.run.usage?.reasoningTokens ?? 0;
  const hasHiddenReasoningOnly = reasoningTokens > 0 && !hasVisibleReasoning;
  const hasThinking = hasVisibleReasoning || reasoningTokens > 0;

  let persistedReasoningDurationMs = 0;
  let hasPersistedReasoningDuration = false;
  for (const entry of persistedReasoningEntries) {
    if (entry.durationMs !== undefined && entry.durationMs > 0) {
      persistedReasoningDurationMs += entry.durationMs;
      hasPersistedReasoningDuration = true;
    }
  }
  if (!hasPersistedReasoningDuration) {
    for (const seg of explicitReasoningSegments) {
      if (seg.durationMs !== undefined && seg.durationMs > 0) {
        persistedReasoningDurationMs += seg.durationMs;
        hasPersistedReasoningDuration = true;
      }
    }
  }
  const liveRoundMs =
    hasLiveUnpersistedReasoning &&
    input.liveReasoningElapsedMs !== undefined &&
    input.liveReasoningElapsedMs > 0
      ? input.liveReasoningElapsedMs
      : 0;
  const summedReasoningDurationMs =
    hasPersistedReasoningDuration || liveRoundMs > 0
      ? persistedReasoningDurationMs + liveRoundMs
      : undefined;

  let summedToolDurationMs = 0;
  for (const entry of activity) {
    if (
      (entry.kind === "tool" ||
        entry.kind === "inspection" ||
        entry.kind === "note" ||
        entry.kind === "bot" ||
        entry.kind === "subtask") &&
      entry.durationMs !== undefined &&
      entry.durationMs > 0
    ) {
      summedToolDurationMs += entry.durationMs;
    }
  }
  const fallbackFirstTokenMs =
    input.run.usage?.firstTokenMs !== undefined
      ? summedToolDurationMs > 0 && summedToolDurationMs < input.run.usage.firstTokenMs
        ? input.run.usage.firstTokenMs - summedToolDurationMs
        : input.run.usage.firstTokenMs
      : undefined;

  const rawThinkingMs =
    input.thinkingDurationMs ??
    summedReasoningDurationMs ??
    (hasThinking
      ? (fallbackFirstTokenMs ??
        (input.run.usage?.durationMs !== undefined && input.run.usage.durationMs > 0
          ? Math.round(input.run.usage.durationMs * 0.45)
          : undefined))
      : undefined);
  const thinkingSeconds = hasThinking ? formatDurationSeconds(rawThinkingMs) : null;
  const totalSeconds = formatDurationSeconds(input.run.usage?.durationMs);

  let readCount = 0;
  let searchCount = 0;
  let wroteNote = false;
  let savedMemory = false;
  let updatedUnderstanding = false;
  let updatedSpace = false;
  let updatedMatter = false;
  let draftedBotName: string | null = null;
  let dispatchedTask = false;
  let otherToolCount = 0;
  let failedToolCount = 0;
  let recovered: SilanRunRecovery | undefined;

  const withinTurnWindow = (updatedAt: string) => {
    if (!input.messageCreatedAt) return true;
    return (
      updatedAt >= input.messageCreatedAt &&
      (input.nextMessageCreatedAt === undefined || updatedAt <= input.nextMessageCreatedAt)
    );
  };

  const resolveSpaceIdByTitle = (rawTitle: string): string | undefined => {
    const clean = rawTitle.trim();
    if (!clean || !input.spacesById) return undefined;
    for (const [id, space] of input.spacesById) {
      if (space.title.trim() === clean) return id;
    }
    return undefined;
  };

  const findRelevantMemory = (): SilanTraceMemorySource | undefined => {
    const isEligibleMemory = (m: (typeof memories)[number]) =>
      m.status === "active" ||
      (m.status === "paused" && input.retainedPausedEntityKeys?.has(`memory:${m.id}`) === true);
    const usedMemoryIds = new Set(
      (input.run.memoryUses ?? []).flatMap((use) =>
        use.memoryId !== undefined ? [use.memoryId] : [],
      ),
    );
    const candidate =
      memories.find(
        (m) =>
          isEligibleMemory(m) &&
          (usedMemoryIds.has(m.id) ||
            (input.conversationId !== undefined &&
              m.conversationId === input.conversationId &&
              withinTurnWindow(m.updatedAt))),
      ) ?? memories.find(isEligibleMemory);
    if (!candidate) return undefined;
    const dateLabel = formatShortSilanMonthDay(candidate.createdAt);
    const fromTopicTitle = candidate.conversationId
      ? input.conversationTitles?.get(candidate.conversationId)
      : undefined;
    const spaceId = candidate.reference?.kind === "space" ? candidate.reference.id : null;
    const spaceTitle = spaceId ? input.spacesById?.get(spaceId)?.title : undefined;
    const spaceScope: SilanTraceSpaceScope =
      spaceId && spaceTitle ? { kind: "space", spaceId, title: spaceTitle } : { kind: "global" };
    return {
      kind: "memory",
      memoryId: candidate.id,
      revision: candidate.revision,
      label: shortenSilanMemoryLabel(candidate.text, dateLabel),
      origin: candidate.origin,
      dateLabel,
      quote: candidate.text,
      ...(fromTopicTitle ? { fromTopicTitle } : {}),
      spaceScope,
      canPause: Boolean(input.canPauseMemory),
    };
  };

  const findRelevantUnderstanding = (): SilanTraceUnderstandingSource | undefined => {
    const isEligibleUnderstanding = (u: (typeof understandings)[number]) =>
      u.status === "active" ||
      (u.status === "paused" &&
        input.retainedPausedEntityKeys?.has(`understanding:${u.id}`) === true);
    const candidate =
      understandings.find(
        (u) =>
          isEligibleUnderstanding(u) &&
          (input.conversationId === undefined || u.conversationId === input.conversationId) &&
          withinTurnWindow(u.updatedAt),
      ) ?? understandings.find(isEligibleUnderstanding);
    if (!candidate) return undefined;
    const dateLabel = formatShortSilanMonthDay(candidate.createdAt);
    const fromTopicTitle = candidate.conversationId
      ? input.conversationTitles?.get(candidate.conversationId)
      : undefined;
    const spaceId = candidate.spaceId ?? null;
    const spaceTitle = spaceId ? input.spacesById?.get(spaceId)?.title : undefined;
    const spaceScope: SilanTraceSpaceScope =
      spaceId && spaceTitle ? { kind: "space", spaceId, title: spaceTitle } : { kind: "global" };
    return {
      kind: "understanding",
      understandingId: candidate.id,
      revision: candidate.revision,
      label: shortenSilanMemoryLabel(candidate.text, dateLabel),
      origin: candidate.origin,
      dateLabel,
      quote: candidate.text,
      ...(fromTopicTitle ? { fromTopicTitle } : {}),
      spaceScope,
      canPause: Boolean(input.canPauseUnderstanding),
    };
  };

  const findReferencedNote = (
    targetTitle?: string,
  ): Pick<SilanNotePage, "id" | "title"> | undefined => {
    if (targetTitle) {
      const normalized = targetTitle.trim().replace(/^《|》$/gu, "");
      const exact = notes.find((page) => page.title.trim() === normalized);
      if (exact) return exact;
    }
    for (const page of notes) {
      const clean = page.title.trim();
      if (clean && (combinedText.includes(`《${clean}》`) || combinedText.includes(`@${clean}`))) {
        return page;
      }
    }
    return targetTitle ? undefined : notes[0];
  };

  const buildToolPill = (
    tool: string,
    target: string | undefined,
    drawerPrefix: string,
    errorText?: string,
  ): SilanTracePillTarget | undefined => {
    if (errorText !== undefined) {
      return {
        kind: "inline",
        drawerKey: drawerPrefix,
        label: target ? `${tool} · ${target}` : tool,
        detailKind: "error",
        toolName: tool,
        errorText,
      };
    }
    if (tool === "readWorkFile" || tool === "inspectMaterial") {
      if (!target) return undefined;
      const parsed = parseFileTarget(target);
      const suffix = parsed.pageSuffix ?? parsed.lineSuffix;
      const label = suffix ? `${parsed.cleanPath} · ${suffix}` : parsed.cleanPath;
      return {
        kind: "file",
        path: parsed.cleanPath,
        label,
        ...(parsed.line !== undefined ? { line: parsed.line } : {}),
        ...(parsed.page !== undefined ? { page: parsed.page } : {}),
        isMaterialAttachment:
          tool === "inspectMaterial" ||
          materialSet.has(target) ||
          materialSet.has(parsed.cleanPath),
      };
    }
    if (tool === "readNote" || tool === "createNote" || tool === "appendToNote") {
      const refNote = findReferencedNote(target);
      const rawTitle = target?.trim() || refNote?.title.trim() || "";
      if (!refNote && !rawTitle) return undefined;
      return {
        kind: "note",
        ...(refNote ? { objectId: refNote.id } : {}),
        label: formatNoteTargetTitle(rawTitle),
      };
    }
    if (tool === "listUnderstanding") {
      const source = findRelevantUnderstanding();
      const memSource = !source ? findRelevantMemory() : undefined;
      if (source) {
        return { kind: "understanding", label: source.label, source };
      }
      if (memSource) {
        return { kind: "memory", label: memSource.label, source: memSource };
      }
      return { kind: "understanding", label: target?.trim() ?? "" };
    }
    if (tool === "findNotes" || tool === "searchNotes") {
      return {
        kind: "inline",
        drawerKey: drawerPrefix,
        label: target?.trim() ?? "",
        detailKind: "notes",
        toolName: tool,
      };
    }
    if (tool === "findConversations" || tool === "searchConversations") {
      return {
        kind: "inline",
        drawerKey: drawerPrefix,
        label: target?.trim() ?? "",
        detailKind: "topics",
        toolName: tool,
      };
    }
    if (tool === "proposeBot") {
      const bot = target ? bots.find((b) => b.name === target) : undefined;
      if (!target && !bot) return undefined;
      return {
        kind: "bot",
        label: bot?.name ?? target ?? "",
        ...(bot
          ? {
              botId: bot.id,
              avatarSeed: bot.avatar.seed,
              summary: bot.summary,
              runnerInstanceId: bot.defaultRunner.instanceId,
            }
          : {}),
      };
    }
    if (tool === "proposeWork" || tool === "startWork" || tool === "delegateSubtask") {
      const work =
        (target ? anchoredWorks.find((w) => w.title === target) : undefined) ?? anchoredWorks[0];
      const bot = work?.botId ? bots.find((b) => b.id === work.botId) : undefined;
      if (work) {
        return {
          kind: "bot",
          label: bot ? `${bot.name} · ${work.title}` : work.title,
          workId: work.id,
          ...(bot ? { botId: bot.id, avatarSeed: bot.avatar.seed } : {}),
        };
      }
      if (target) {
        return {
          kind: "inline",
          drawerKey: drawerPrefix,
          label: target,
          detailKind: "tool",
          toolName: tool,
        };
      }
      return undefined;
    }
    const mapped = mapToolNameToStep(tool);
    if (target || mapped.verb === "calledTool") {
      return {
        kind: "inline",
        drawerKey: drawerPrefix,
        label: target ?? tool,
        detailKind: "tool",
        toolName: tool,
      };
    }
    return undefined;
  };

  const hasStructuredOutcomeKind = new Set<SilanRunActivity["kind"]>();
  for (const entry of activity) {
    if (
      entry.kind !== "tool" &&
      entry.kind !== "inspection" &&
      entry.kind !== "recovery" &&
      entry.kind !== "reasoning"
    ) {
      hasStructuredOutcomeKind.add(entry.kind);
    }
  }

  const items: SilanTraceItem[] = [];
  const leadingSegments = explicitReasoningSegments.filter(
    (seg) => seg.afterActivityIndex === undefined || seg.afterActivityIndex < 0,
  );
  for (let i = 0; i < leadingSegments.length; i += 1) {
    const text = formatReasoningThoughtText(
      leadingSegments[i]!.text,
      leadingSegments[i]!.truncated,
    );
    if (text) {
      items.push({
        kind: "thought",
        key: `thought-lead-${leadingSegments[i]!.id ?? i}`,
        text,
      });
    }
  }

  const inspectionItemIndexByPath = new Map<
    string,
    { index: number; minStart?: number; maxEnd?: number; totalDurationMs: number }
  >();

  for (let index = 0; index < activity.length; index += 1) {
    const entry = activity[index]!;
    switch (entry.kind) {
      case "reasoning": {
        const text = formatReasoningThoughtText(entry.text, entry.truncated);
        if (text) {
          items.push({
            kind: "thought",
            key: `thought-act-${index}-r${entry.round}`,
            text,
          });
        }
        break;
      }
      case "recovery": {
        recovered = entry.recovered;
        break;
      }
      case "budget": {
        if (!input.hideBudgetOutcome) {
          items.push({ kind: "budget", key: `budget-${index}` });
        }
        break;
      }
      case "plan": {
        if (entry.steps.length > 0) {
          items.push({ kind: "plan", key: `plan-${index}`, steps: entry.steps });
        }
        break;
      }
      case "inspection": {
        const parsed = parseFileTarget(entry.name);
        const existing = inspectionItemIndexByPath.get(parsed.cleanPath);
        const rangeStart = entry.range?.start;
        const rangeEnd = entry.range?.end;
        const entryDurationMs = entry.durationMs ?? 0;
        if (!existing) {
          readCount += 1;
          const hasBytes =
            rangeStart !== undefined && rangeEnd !== undefined && rangeEnd > rangeStart;
          const byteRange = hasBytes ? { start: rangeStart, end: rangeEnd } : undefined;
          const locSuffix = parsed.pageSuffix ?? parsed.lineSuffix;
          const suffix = locSuffix
            ? ` · ${locSuffix}`
            : byteRange
              ? ` · ${byteRange.start}–${byteRange.end} B`
              : "";
          const itemIdx = items.length;
          inspectionItemIndexByPath.set(parsed.cleanPath, {
            index: itemIdx,
            ...(byteRange ? { minStart: byteRange.start, maxEnd: byteRange.end } : {}),
            totalDurationMs: entryDurationMs,
          });
          const inspectDuration = formatDurationSeconds(
            entryDurationMs > 0 ? entryDurationMs : undefined,
          );
          items.push({
            kind: "step",
            key: `inspect-${index}-${parsed.cleanPath}`,
            status: "done",
            verb: "readFile",
            pill: {
              kind: "file",
              path: parsed.cleanPath,
              label: `${parsed.cleanPath}${suffix}`,
              ...(parsed.line !== undefined ? { line: parsed.line } : {}),
              ...(parsed.page !== undefined ? { page: parsed.page } : {}),
              ...(byteRange ? { byteRange } : {}),
              isMaterialAttachment:
                materialSet.has(entry.name) || materialSet.has(parsed.cleanPath),
            },
            ...(inspectDuration !== null ? { durationSeconds: inspectDuration } : {}),
          });
        } else {
          existing.totalDurationMs += entryDurationMs;
          const nextDuration = formatDurationSeconds(
            existing.totalDurationMs > 0 ? existing.totalDurationMs : undefined,
          );
          if (rangeStart !== undefined && rangeEnd !== undefined && rangeEnd > rangeStart) {
            const minStart =
              existing.minStart === undefined
                ? rangeStart
                : Math.min(existing.minStart, rangeStart);
            const maxEnd =
              existing.maxEnd === undefined ? rangeEnd : Math.max(existing.maxEnd, rangeEnd);
            existing.minStart = minStart;
            existing.maxEnd = maxEnd;
          }
          const prev = items[existing.index];
          if (prev?.kind === "step" && prev.pill?.kind === "file") {
            const hasMergedBytes =
              existing.minStart !== undefined &&
              existing.maxEnd !== undefined &&
              existing.maxEnd > existing.minStart;
            const locSuffix = parsed.pageSuffix ?? parsed.lineSuffix;
            const suffix = locSuffix
              ? ` · ${locSuffix}`
              : prev.pill.page !== undefined || prev.pill.line !== undefined
                ? prev.pill.label.slice(parsed.cleanPath.length)
                : hasMergedBytes
                  ? ` · ${existing.minStart}–${existing.maxEnd} B`
                  : "";
            items[existing.index] = {
              ...prev,
              pill: {
                ...prev.pill,
                label: `${parsed.cleanPath}${suffix}`,
                ...(parsed.page !== undefined ? { page: parsed.page } : {}),
                ...(parsed.line !== undefined ? { line: parsed.line } : {}),
                ...(hasMergedBytes
                  ? { byteRange: { start: existing.minStart!, end: existing.maxEnd! } }
                  : {}),
              },
              ...(nextDuration !== null ? { durationSeconds: nextDuration } : {}),
            };
          }
        }
        break;
      }
      case "note": {
        wroteNote = true;
        const page = notes.find((n) => n.id === entry.objectId);
        const title = entry.title?.trim() || page?.title.trim() || "";
        const noteDuration = formatDurationSeconds(entry.durationMs);
        items.push({
          kind: "step",
          key: `note-${index}-${entry.objectId}`,
          status: "done",
          verb: entry.tool === "createNote" ? "createdNote" : "updatedNote",
          pill: {
            kind: "note",
            objectId: entry.objectId,
            label: formatNoteTargetTitle(title),
          },
          ...(noteDuration !== null ? { durationSeconds: noteDuration } : {}),
        });
        break;
      }
      case "memory": {
        savedMemory = true;
        const source = findRelevantMemory();
        items.push({
          kind: "step",
          key: `memory-${index}`,
          status: "done",
          verb:
            entry.action === "revise"
              ? "revisedMemory"
              : entry.memoryKind === "commemorative"
                ? "savedRemembrance"
                : "savedMemory",
          pill: {
            kind: "memory",
            label: source?.label ?? "",
            ...(source ? { source } : {}),
          },
        });
        break;
      }
      case "understanding": {
        updatedUnderstanding = true;
        const source = findRelevantUnderstanding();
        const verb: SilanTraceVerbKind =
          {
            record: "recordedUnderstanding" as const,
            revise: "revisedUnderstanding" as const,
            retract: "retractedUnderstanding" as const,
            proposeRule: "updatedRule" as const,
            block: "blockedInference" as const,
            unblock: "unblockedUnderstanding" as never,
          }[entry.action] ?? "unblockedInference";
        items.push({
          kind: "step",
          key: `understanding-${index}`,
          status: "done",
          verb: entry.action === "unblock" ? "unblockedInference" : verb,
          pill: {
            kind: "understanding",
            label: source?.label ?? "",
            ...(source ? { source } : {}),
          },
        });
        break;
      }
      case "space": {
        updatedSpace = true;
        const matchedSpaceId = resolveSpaceIdByTitle(entry.title);
        items.push({
          kind: "step",
          key: `space-${index}`,
          status: "done",
          verb: "updatedSpace",
          pill: {
            kind: "space",
            label: entry.title,
            ...(matchedSpaceId ? { spaceId: matchedSpaceId } : {}),
          },
        });
        break;
      }
      case "matter": {
        const matchedSpaceId = resolveSpaceIdByTitle(entry.title);
        if (matchedSpaceId) {
          updatedSpace = true;
          items.push({
            kind: "step",
            key: `matter-${index}`,
            status: "done",
            verb: "updatedSpace",
            pill: {
              kind: "space",
              label: entry.title,
              spaceId: matchedSpaceId,
            },
          });
        } else {
          updatedMatter = true;
          items.push({
            kind: "step",
            key: `matter-${index}`,
            status: "done",
            verb: "updatedMatter",
            pill: {
              kind: "matter",
              label: entry.title,
            },
          });
        }
        break;
      }
      case "bot": {
        draftedBotName = entry.name;
        const bot = bots.find((b) => b.id === entry.botId);
        const botDuration = formatDurationSeconds(entry.durationMs);
        items.push({
          kind: "step",
          key: `bot-${index}-${entry.botId}`,
          status: "done",
          verb: "draftedBot",
          pill: {
            kind: "bot",
            label: bot?.name ?? entry.name,
            botId: entry.botId,
            ...(bot?.avatar.seed ? { avatarSeed: bot.avatar.seed } : {}),
            ...(bot?.summary ? { summary: bot.summary } : {}),
            ...(bot?.defaultRunner.instanceId
              ? { runnerInstanceId: bot.defaultRunner.instanceId }
              : {}),
          },
          ...(botDuration !== null ? { durationSeconds: botDuration } : {}),
        });
        break;
      }
      case "subtask": {
        dispatchedTask = true;
        const work = anchoredWorks[0];
        const bot = work?.botId ? bots.find((b) => b.id === work.botId) : undefined;
        const subtaskDuration = formatDurationSeconds(entry.durationMs);
        const pill: SilanTracePillTarget | undefined = work
          ? {
              kind: "bot",
              label: bot ? `${bot.name} · ${work.title}` : work.title,
              workId: work.id,
              ...(bot ? { botId: bot.id, avatarSeed: bot.avatar.seed } : {}),
            }
          : entry.target
            ? {
                kind: "inline",
                drawerKey: `subtask-${index}`,
                label: entry.target,
                detailKind: entry.status === "failed" ? "error" : "tool",
                toolName: "delegateSubtask",
              }
            : undefined;
        items.push({
          kind: "step",
          key: `subtask-${index}`,
          status: entry.status === "completed" ? "done" : "error",
          verb: entry.status === "completed" ? "completedSubtask" : "failedSubtask",
          ...(pill ? { pill } : {}),
          ...(subtaskDuration !== null ? { durationSeconds: subtaskDuration } : {}),
        });
        break;
      }
      case "title": {
        items.push({
          kind: "step",
          key: `title-${index}`,
          status: "done",
          verb: "renamedTopic",
          pill: {
            kind: "inline",
            drawerKey: `title-${index}`,
            label: entry.title,
            detailKind: "tool",
            toolName: "setConversationTitle",
          },
        });
        break;
      }
      case "tool": {
        const toolDuration = formatDurationSeconds(entry.durationMs);
        if (entry.error !== undefined) {
          failedToolCount += 1;
          const errPill = buildToolPill(entry.tool, entry.target, `tool-err-${index}`, entry.error);
          items.push({
            kind: "step",
            key: `tool-err-${index}`,
            status: "error",
            verb: "failedTool",
            ...(errPill ? { pill: errPill } : {}),
            ...(toolDuration !== null ? { durationSeconds: toolDuration } : {}),
          });
          break;
        }
        if (
          MUTATION_TOOL_DUPLICATES.has(entry.tool) &&
          (hasStructuredOutcomeKind.size > 0 || entry.tool === "updatePlan")
        ) {
          break;
        }
        if (entry.tool === "inspectMaterial" && inspectionItemIndexByPath.size > 0) {
          break;
        }

        const mapped = mapToolNameToStep(entry.tool);
        if (mapped.bucket === "read") readCount += 1;
        else if (mapped.bucket === "search") searchCount += 1;
        else if (mapped.bucket === "dispatch") dispatchedTask = true;
        else otherToolCount += 1;

        const drawerPrefix =
          entry.tool === "findNotes" || entry.tool === "searchNotes"
            ? `find-notes-${index}`
            : entry.tool === "findConversations" || entry.tool === "searchConversations"
              ? `find-topics-${index}`
              : `tool-${index}`;
        const pill = buildToolPill(entry.tool, entry.target, drawerPrefix);

        items.push({
          kind: "step",
          key: `tool-${index}-${entry.tool}`,
          status: "done",
          verb: mapped.verb,
          ...(pill ? { pill } : {}),
          ...(toolDuration !== null ? { durationSeconds: toolDuration } : {}),
        });
        break;
      }
    }

    for (let s = 0; s < explicitReasoningSegments.length; s += 1) {
      const seg = explicitReasoningSegments[s]!;
      if (seg.afterActivityIndex === index) {
        const text = formatReasoningThoughtText(seg.text, seg.truncated);
        if (text) {
          items.push({
            kind: "thought",
            key: `thought-after-${index}-${seg.id ?? s}`,
            text,
          });
        }
      }
    }
  }

  if (hasLiveUnpersistedReasoning) {
    items.push({
      kind: "thought",
      key: `thought-live-${input.liveReasoningRound ?? "current"}`,
      text: liveReasoningText,
    });
  }

  for (const live of input.liveTools ?? []) {
    const mapped = mapToolNameToStep(live.tool);
    const liveDuration = formatDurationSeconds(live.durationMs);
    const pill = buildToolPill(
      live.tool,
      live.targetLabel,
      `live-${live.id}`,
      live.status === "error" ? (live.error ?? "error") : undefined,
    );
    items.push({
      kind: "step",
      key: `live-${live.id}`,
      status: live.status,
      verb:
        live.status === "running"
          ? mapped.preSpeechVerb
          : live.status === "error"
            ? "failedTool"
            : mapped.verb,
      ...(pill ? { pill } : {}),
      ...(liveDuration !== null ? { durationSeconds: liveDuration } : {}),
    });
  }

  if (stage === "settled" && hasHiddenReasoningOnly && items.length > 0) {
    items.unshift({
      kind: "hiddenReasoning",
      key: "hidden-reasoning",
    });
  }

  if (recovered) {
    items.unshift({
      kind: "recovery",
      key: "recovery",
      recovered,
    });
  }

  const preSpeechHint = ((): SilanTurnTraceProjection["preSpeechHint"] => {
    const runningLive = input.liveTools?.findLast((item) => item.status === "running");
    if (runningLive) {
      const mapped = mapToolNameToStep(runningLive.tool);
      const formattedTarget =
        (runningLive.tool === "readNote" ||
          runningLive.tool === "createNote" ||
          runningLive.tool === "appendToNote") &&
        runningLive.targetLabel
          ? formatNoteTargetTitle(runningLive.targetLabel)
          : runningLive.targetLabel;
      return {
        kind: "verbTarget",
        verb: mapped.preSpeechVerb,
        ...(formattedTarget ? { target: formattedTarget } : {}),
      };
    }
    if (hasLiveUnpersistedReasoning) {
      const liveHeading = extractLatestSilanThoughtHeading(liveReasoningText);
      return liveHeading ? { kind: "thoughtHeading", text: liveHeading } : null;
    }
    for (let index = items.length - 1; index >= 0; index -= 1) {
      const item = items[index]!;
      if (item.kind === "thought") {
        const thoughtHeading = extractLatestSilanThoughtHeading(item.text);
        if (thoughtHeading) {
          return { kind: "thoughtHeading", text: thoughtHeading };
        }
        break;
      }
    }
    for (let index = activity.length - 1; index >= 0; index -= 1) {
      const entry = activity[index]!;
      if (entry.kind === "plan") {
        const activeStep =
          entry.steps.find((step) => step.status === "in_progress") ?? entry.steps.at(-1);
        if (activeStep) return { kind: "step", text: activeStep.step };
      }
    }
    return null;
  })();

  const isPureGreeting =
    stage === "settled" &&
    !hasThinking &&
    items.length === 0 &&
    input.run.failure === null &&
    input.run.status === "completed";

  return {
    stage,
    hasThinking,
    thinkingSeconds,
    totalSeconds,
    isPureGreeting,
    canExpand: items.length > 0,
    preSpeechHint,
    metrics: {
      readCount,
      searchCount,
      wroteNote,
      savedMemory,
      updatedUnderstanding,
      updatedSpace,
      updatedMatter,
      draftedBotName,
      dispatchedTask,
      otherToolCount,
      failedToolCount,
    },
    items,
  };
}
