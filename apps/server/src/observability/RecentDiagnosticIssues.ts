import {
  FEEDBACK_MAX_RECENT_ISSUES,
  type FeedbackDiagnosticIssue,
  type FeedbackDiagnosticIssueLevel,
} from "@t3tools/contracts";
import { extractErrorDetails, sanitizeTelemetryText } from "@t3tools/shared/exceptionTelemetry";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";

const MAX_ISSUE_SUMMARY_LENGTH = 240;

export interface RecordDiagnosticIssueInput {
  readonly level: FeedbackDiagnosticIssueLevel;
  readonly summary: string;
  readonly timestamp?: string | undefined;
}

export class RecentDiagnosticIssues extends Context.Service<
  RecentDiagnosticIssues,
  {
    readonly record: (entry: RecordDiagnosticIssueInput) => void;
    readonly list: Effect.Effect<ReadonlyArray<FeedbackDiagnosticIssue>>;
  }
>()("t3/observability/RecentDiagnosticIssues") {}

function formatDiagnosticSummary(raw: string, homeDir: string): string | null {
  const sanitized = sanitizeTelemetryText(raw, { homeDir }, MAX_ISSUE_SUMMARY_LENGTH)
    .replace(/\s+/gu, " ")
    .trim();
  return sanitized.length > 0 ? sanitized : null;
}

function extractMessageText(message: unknown): string {
  const parts: Array<string> = [];
  const items = Array.isArray(message) ? message : [message];
  for (const item of items) {
    if (typeof item === "string") {
      const trimmed = item.trim();
      if (trimmed.length > 0) parts.push(trimmed);
    } else if (item instanceof Error) {
      const details = extractErrorDetails(item);
      parts.push(`${details.type}: ${details.message}`);
    }
  }
  return parts.join(" ");
}

function extractCauseText(cause: Cause.Cause<unknown>): string {
  if (cause.reasons.length === 0) return "";
  for (const reason of cause.reasons) {
    if (reason._tag === "Fail") {
      const details = extractErrorDetails(reason.error);
      return `${details.type}: ${details.message}`;
    }
    if (reason._tag === "Die") {
      const details = extractErrorDetails(reason.defect);
      return `${details.type}: ${details.message}`;
    }
  }
  return "";
}

export function makeLogger(
  issues: RecentDiagnosticIssues["Service"],
): Logger.Logger<unknown, void> {
  return Logger.make(({ logLevel, message, cause, date }) => {
    const level: FeedbackDiagnosticIssueLevel | null =
      logLevel === "Warn"
        ? "warning"
        : logLevel === "Error" || logLevel === "Fatal"
          ? "error"
          : null;
    if (level === null) return;

    const messageText = extractMessageText(message);
    const causeText = extractCauseText(cause);
    const combined =
      messageText.length > 0 && causeText.length > 0 && !messageText.includes(causeText)
        ? `${messageText} (${causeText})`
        : messageText || causeText;
    if (combined.length === 0) return;

    issues.record({
      level,
      summary: combined,
      timestamp: date.toISOString(),
    });
  });
}

const make = Effect.gen(function* () {
  const homeDir = yield* HostProcess.HomeDirectory;
  const entries: Array<FeedbackDiagnosticIssue> = [];

  const record: RecentDiagnosticIssues["Service"]["record"] = (entry) => {
    const summary = formatDiagnosticSummary(entry.summary, homeDir);
    if (summary === null) return;
    const timestamp = entry.timestamp ?? DateTime.formatIso(DateTime.nowUnsafe());
    entries.unshift({
      level: entry.level,
      timestamp,
      summary,
    });
    if (entries.length > FEEDBACK_MAX_RECENT_ISSUES) {
      entries.length = FEEDBACK_MAX_RECENT_ISSUES;
    }
  };

  const list: RecentDiagnosticIssues["Service"]["list"] = Effect.sync(() => [...entries]);

  return RecentDiagnosticIssues.of({ record, list });
});

export const layer = Layer.effect(RecentDiagnosticIssues, make);
