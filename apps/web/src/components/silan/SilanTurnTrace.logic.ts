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

import { formatShortSilanMonthDay, shortenSilanMemoryLabel } from "./SilanConversation.logic";

export type SilanFlowerStage = "thinking" | "streaming" | "settled";

export interface SilanReasoningSegmentInput {
  readonly id?: string;
  readonly text: string;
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
  | "updatedMatter"
  | "renamedTopic"
  | "callingTool"
  | "calledTool"
  | "failedTool";

export interface SilanTraceMemorySource {
  readonly kind: "memory";
  readonly memoryId: SilanMemoryId;
  readonly revision: SilanRevision;
  readonly label: string;
  readonly origin: "userStated" | "silanInferred";
  readonly dateLabel: string;
  readonly quote: string;
  readonly fromTopicTitle?: string;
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

function parseFileTarget(rawName: string): {
  readonly cleanPath: string;
  readonly line?: number;
  readonly lineSuffix?: string;
} {
  const trimmed = rawName.trim();
  const lineMatch = /^(.*?)(?::L?(\d+)(?:-L?(\d+))?|\s*·\s*L(\d+)(?:[–-](\d+))?)$/u.exec(trimmed);
  if (!lineMatch) return { cleanPath: trimmed };
  const cleanPath = (lineMatch[1] ?? trimmed).trim();
  const startLine = Number.parseInt(lineMatch[2] ?? lineMatch[4] ?? "", 10);
  const endLine = lineMatch[3] ?? lineMatch[5];
  if (Number.isNaN(startLine) || startLine <= 0) return { cleanPath };
  const lineSuffix = endLine ? `L${startLine}–${endLine}` : `L${startLine}`;
  return { cleanPath, line: startLine, lineSuffix };
}

const MUTATION_TOOL_DUPLICATES: ReadonlySet<string> = new Set([
  "changeMemory",
  "changeUnderstanding",
  "proposeWorkingRule",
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
    default:
      return { verb: "calledTool", preSpeechVerb: "callingTool", bucket: "other" };
  }
}

export function projectSilanTurnTrace(input: {
  readonly run: Pick<
    SilanRunSummary,
    "status" | "failure" | "activity" | "usage" | "materialNames"
  >;
  readonly hasVisibleText: boolean;
  readonly bufferDraining: boolean;
  readonly hideBudgetOutcome?: boolean;
  readonly conversationId?: SilanConversationId;
  readonly messageCreatedAt?: string;
  readonly nextMessageCreatedAt?: string;
  readonly combinedText?: string;
  readonly notes?: ReadonlyArray<Pick<SilanNotePage, "id" | "title">>;
  readonly memories?: ReadonlyArray<SilanMemory>;
  readonly understandings?: ReadonlyArray<SilanUnderstanding>;
  readonly bots?: ReadonlyArray<{
    readonly id: SilanBotId;
    readonly name: string;
    readonly summary: string;
    readonly avatar: { readonly seed: string };
    readonly defaultRunner: { readonly instanceId: string };
  }>;
  readonly anchoredWorks?: ReadonlyArray<SilanWork>;
  readonly conversationTitles?: ReadonlyMap<SilanConversationId, string>;
  readonly canPauseMemory?: boolean;
  readonly canPauseUnderstanding?: boolean;
  readonly reasoningText?: string;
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

  const hasPlan = activity.some((entry) => entry.kind === "plan" && entry.steps.length > 0);
  const explicitReasoningSegments =
    input.reasoningSegments && input.reasoningSegments.length > 0
      ? input.reasoningSegments.filter((seg) => seg.text.trim().length > 0)
      : input.reasoningText && input.reasoningText.trim().length > 0
        ? [{ text: input.reasoningText.trim() }]
        : [];
  const reasoningTokens = input.run.usage?.reasoningTokens ?? 0;
  const hasThinking = explicitReasoningSegments.length > 0 || reasoningTokens > 0 || hasPlan;

  const rawThinkingMs =
    input.thinkingDurationMs ??
    (hasThinking
      ? (input.run.usage?.firstTokenMs ??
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

  const findRelevantMemory = (): SilanTraceMemorySource | undefined => {
    const candidate =
      memories.find(
        (m) =>
          m.status === "active" &&
          ((input.conversationId !== undefined &&
            m.conversationId === input.conversationId &&
            withinTurnWindow(m.updatedAt)) ||
            (combinedText.length > 0 && combinedText.includes(m.text))),
      ) ?? memories.find((m) => m.status === "active");
    if (!candidate) return undefined;
    const dateLabel = formatShortSilanMonthDay(candidate.createdAt);
    const fromTopicTitle = input.conversationTitles?.get(candidate.conversationId);
    return {
      kind: "memory",
      memoryId: candidate.id,
      revision: candidate.revision,
      label: shortenSilanMemoryLabel(candidate.text, dateLabel),
      origin: candidate.origin,
      dateLabel,
      quote: candidate.text,
      ...(fromTopicTitle ? { fromTopicTitle } : {}),
      canPause: Boolean(input.canPauseMemory),
    };
  };

  const findRelevantUnderstanding = (): SilanTraceUnderstandingSource | undefined => {
    const candidate =
      understandings.find(
        (u) =>
          u.status === "active" &&
          (input.conversationId === undefined || u.conversationId === input.conversationId) &&
          withinTurnWindow(u.updatedAt),
      ) ?? understandings.find((u) => u.status === "active");
    if (!candidate) return undefined;
    const dateLabel = formatShortSilanMonthDay(candidate.createdAt);
    const fromTopicTitle = input.conversationTitles?.get(candidate.conversationId);
    return {
      kind: "understanding",
      understandingId: candidate.id,
      revision: candidate.revision,
      label: shortenSilanMemoryLabel(candidate.text, dateLabel),
      origin: candidate.origin,
      dateLabel,
      quote: candidate.text,
      ...(fromTopicTitle ? { fromTopicTitle } : {}),
      canPause: Boolean(input.canPauseUnderstanding),
    };
  };

  const findReferencedNote = (): Pick<SilanNotePage, "id" | "title"> | undefined => {
    for (const page of notes) {
      const clean = page.title.trim();
      if (clean && (combinedText.includes(`《${clean}》`) || combinedText.includes(`@${clean}`))) {
        return page;
      }
    }
    return notes[0];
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
    items.push({
      kind: "thought",
      key: `thought-lead-${leadingSegments[i]!.id ?? i}`,
      text: leadingSegments[i]!.text,
    });
  }

  const inspectionItemIndexByPath = new Map<
    string,
    { index: number; minStart?: number; maxEnd?: number }
  >();

  for (let index = 0; index < activity.length; index += 1) {
    const entry = activity[index]!;
    switch (entry.kind) {
      case "reasoning": {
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
        if (!existing) {
          readCount += 1;
          const hasBytes =
            rangeStart !== undefined && rangeEnd !== undefined && rangeEnd > rangeStart;
          const byteRange = hasBytes ? { start: rangeStart, end: rangeEnd } : undefined;
          const suffix = parsed.lineSuffix
            ? ` · ${parsed.lineSuffix}`
            : byteRange
              ? ` · ${byteRange.start}–${byteRange.end} B`
              : "";
          const itemIdx = items.length;
          inspectionItemIndexByPath.set(parsed.cleanPath, {
            index: itemIdx,
            ...(byteRange ? { minStart: byteRange.start, maxEnd: byteRange.end } : {}),
          });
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
              ...(byteRange ? { byteRange } : {}),
              isMaterialAttachment:
                materialSet.has(entry.name) || materialSet.has(parsed.cleanPath),
            },
          });
        } else if (rangeStart !== undefined && rangeEnd !== undefined && rangeEnd > rangeStart) {
          const minStart =
            existing.minStart === undefined ? rangeStart : Math.min(existing.minStart, rangeStart);
          const maxEnd =
            existing.maxEnd === undefined ? rangeEnd : Math.max(existing.maxEnd, rangeEnd);
          existing.minStart = minStart;
          existing.maxEnd = maxEnd;
          const prev = items[existing.index];
          if (prev?.kind === "step" && prev.pill?.kind === "file") {
            const suffix = parsed.lineSuffix
              ? ` · ${parsed.lineSuffix}`
              : ` · ${minStart}–${maxEnd} B`;
            items[existing.index] = {
              ...prev,
              pill: {
                ...prev.pill,
                label: `${parsed.cleanPath}${suffix}`,
                byteRange: { start: minStart, end: maxEnd },
              },
            };
          }
        }
        break;
      }
      case "note": {
        wroteNote = true;
        const page = notes.find((n) => n.id === entry.objectId);
        const title = page?.title.trim() || "";
        items.push({
          kind: "step",
          key: `note-${index}-${entry.objectId}`,
          status: "done",
          verb: entry.tool === "createNote" ? "createdNote" : "updatedNote",
          pill: {
            kind: "note",
            objectId: entry.objectId,
            label: title ? `《${title}》` : "",
          },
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
      case "matter": {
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
        break;
      }
      case "bot": {
        draftedBotName = entry.name;
        const bot = bots.find((b) => b.id === entry.botId);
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
        });
        break;
      }
      case "subtask": {
        dispatchedTask = true;
        const work = anchoredWorks[0];
        const bot = work?.botId ? bots.find((b) => b.id === work.botId) : undefined;
        items.push({
          kind: "step",
          key: `subtask-${index}`,
          status: entry.status === "completed" ? "done" : "error",
          verb: entry.status === "completed" ? "completedSubtask" : "failedSubtask",
          ...(work
            ? {
                pill: {
                  kind: "bot" as const,
                  label: bot ? `${bot.name} · ${work.title}` : work.title,
                  workId: work.id,
                  ...(bot ? { botId: bot.id, avatarSeed: bot.avatar.seed } : {}),
                },
              }
            : {}),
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
        if (entry.error !== undefined) {
          failedToolCount += 1;
          items.push({
            kind: "step",
            key: `tool-err-${index}`,
            status: "error",
            verb: "failedTool",
            pill: {
              kind: "inline",
              drawerKey: `tool-err-${index}`,
              label: entry.tool,
              detailKind: "error",
              toolName: entry.tool,
              errorText: entry.error,
            },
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

        let pill: SilanTracePillTarget | undefined;
        if (entry.tool === "readNote") {
          const refNote = findReferencedNote();
          if (refNote) {
            pill = {
              kind: "note",
              objectId: refNote.id,
              label: refNote.title.trim() ? `《${refNote.title.trim()}》` : "",
            };
          }
        } else if (entry.tool === "listUnderstanding") {
          const source = findRelevantUnderstanding();
          const memSource = !source ? findRelevantMemory() : undefined;
          if (source) {
            pill = { kind: "understanding", label: source.label, source };
          } else if (memSource) {
            pill = { kind: "memory", label: memSource.label, source: memSource };
          } else {
            pill = { kind: "understanding", label: "" };
          }
        } else if (entry.tool === "findNotes" || entry.tool === "searchNotes") {
          pill = {
            kind: "inline",
            drawerKey: `find-notes-${index}`,
            label: "",
            detailKind: "notes",
            toolName: entry.tool,
          };
        } else if (entry.tool === "findConversations" || entry.tool === "searchConversations") {
          pill = {
            kind: "inline",
            drawerKey: `find-topics-${index}`,
            label: "",
            detailKind: "topics",
            toolName: entry.tool,
          };
        } else if (
          entry.tool === "proposeWork" ||
          entry.tool === "startWork" ||
          entry.tool === "delegateSubtask"
        ) {
          const work = anchoredWorks[0];
          const bot = work?.botId ? bots.find((b) => b.id === work.botId) : undefined;
          if (work) {
            pill = {
              kind: "bot",
              label: bot ? `${bot.name} · ${work.title}` : work.title,
              workId: work.id,
              ...(bot ? { botId: bot.id, avatarSeed: bot.avatar.seed } : {}),
            };
          }
        } else if (mapped.verb === "calledTool") {
          pill = {
            kind: "inline",
            drawerKey: `tool-${index}`,
            label: entry.tool,
            detailKind: "tool",
            toolName: entry.tool,
          };
        }

        items.push({
          kind: "step",
          key: `tool-${index}-${entry.tool}`,
          status: "done",
          verb: mapped.verb,
          ...(pill ? { pill } : {}),
        });
        break;
      }
    }

    for (let s = 0; s < explicitReasoningSegments.length; s += 1) {
      const seg = explicitReasoningSegments[s]!;
      if (seg.afterActivityIndex === index) {
        items.push({
          kind: "thought",
          key: `thought-after-${index}-${seg.id ?? s}`,
          text: seg.text,
        });
      }
    }
  }

  for (const live of input.liveTools ?? []) {
    const mapped = mapToolNameToStep(live.tool);
    const liveDuration = formatDurationSeconds(live.durationMs);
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
      ...(live.targetLabel
        ? {
            pill: {
              kind: "inline" as const,
              drawerKey: `live-${live.id}`,
              label: live.targetLabel,
              detailKind: live.status === "error" ? ("error" as const) : ("tool" as const),
              toolName: live.tool,
              ...(live.error ? { errorText: live.error } : {}),
            },
          }
        : {}),
      ...(liveDuration !== null ? { durationSeconds: liveDuration } : {}),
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
      return {
        kind: "verbTarget",
        verb: mapped.preSpeechVerb,
        ...(runningLive.targetLabel ? { target: runningLive.targetLabel } : {}),
      };
    }
    for (let index = activity.length - 1; index >= 0; index -= 1) {
      const entry = activity[index]!;
      if (entry.kind === "plan") {
        const activeStep =
          entry.steps.find((step) => step.status === "in_progress") ?? entry.steps.at(-1);
        if (activeStep) return { kind: "step", text: activeStep.step };
      } else if (entry.kind === "inspection") {
        return {
          kind: "verbTarget",
          verb: "readingFile",
          target: parseFileTarget(entry.name).cleanPath,
        };
      } else if (entry.kind === "note") {
        const page = notes.find((n) => n.id === entry.objectId);
        return {
          kind: "verbTarget",
          verb: "readingNote",
          ...(page?.title.trim() ? { target: `《${page.title.trim()}》` } : {}),
        };
      } else if (entry.kind === "bot") {
        return { kind: "verbTarget", verb: "draftingBot", target: entry.name };
      } else if (entry.kind === "tool" && !entry.error) {
        const mapped = mapToolNameToStep(entry.tool);
        return { kind: "verbTarget", verb: mapped.preSpeechVerb };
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
      updatedMatter,
      draftedBotName,
      dispatchedTask,
      otherToolCount,
      failedToolCount,
    },
    items,
  };
}
