import * as Schema from "effect/Schema";

import { ClientOs, IsoDateTime, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderDriverKind } from "./providerInstance.ts";

export const FEEDBACK_MESSAGE_MAX_LENGTH = 5_000;
export const FEEDBACK_CONTACT_MAX_LENGTH = 320;
export const FEEDBACK_MAX_RECENT_ISSUES = 5;

export const FeedbackCategory = Schema.Literals(["bug", "suggestion", "other"]);
export type FeedbackCategory = typeof FeedbackCategory.Type;

export const FeedbackLanguage = Schema.String.check(
  Schema.isMaxLength(32),
  Schema.isPattern(/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}$/),
);
export type FeedbackLanguage = typeof FeedbackLanguage.Type;

export const FeedbackReleaseChannel = Schema.Literals(["dev", "stable", "nightly", "preview"]);
export type FeedbackReleaseChannel = typeof FeedbackReleaseChannel.Type;

export const FeedbackDiagnosticSurface = Schema.Literals(["desktop", "cli"]);
export type FeedbackDiagnosticSurface = typeof FeedbackDiagnosticSurface.Type;

export const FeedbackDiagnosticIssueLevel = Schema.Literals(["warning", "error"]);
export type FeedbackDiagnosticIssueLevel = typeof FeedbackDiagnosticIssueLevel.Type;

export const FeedbackDiagnosticIssue = Schema.Struct({
  level: FeedbackDiagnosticIssueLevel,
  timestamp: IsoDateTime,
  summary: TrimmedNonEmptyString,
});
export type FeedbackDiagnosticIssue = typeof FeedbackDiagnosticIssue.Type;

export const FeedbackDiagnostics = Schema.Struct({
  appVersion: TrimmedNonEmptyString,
  channel: FeedbackReleaseChannel,
  surface: FeedbackDiagnosticSurface,
  os: ClientOs,
  platform: TrimmedNonEmptyString,
  arch: TrimmedNonEmptyString,
  language: TrimmedNonEmptyString,
  enabledProviders: Schema.Array(ProviderDriverKind),
  recentIssues: Schema.Array(FeedbackDiagnosticIssue).check(
    Schema.isMaxLength(FEEDBACK_MAX_RECENT_ISSUES),
  ),
});
export type FeedbackDiagnostics = typeof FeedbackDiagnostics.Type;

export const GetFeedbackDiagnosticsInput = Schema.Struct({
  language: Schema.optionalKey(FeedbackLanguage),
});
export type GetFeedbackDiagnosticsInput = typeof GetFeedbackDiagnosticsInput.Type;

const isNonBlankFeedbackMessage = Schema.makeFilter((value: string) => value.trim().length > 0, {
  expected: "a non-blank feedback message",
  toJsonSchema: () => [{ minLength: 1 }, true],
  arbitraryConstraint: { minLength: 1 },
});

/** Preserves user-authored text verbatim while rejecting blank or oversized submissions. */
export const FeedbackMessage = Schema.String.check(
  isNonBlankFeedbackMessage,
  Schema.isMaxLength(FEEDBACK_MESSAGE_MAX_LENGTH),
);
export type FeedbackMessage = typeof FeedbackMessage.Type;

/** Optional contact string (email or GitHub handle), preserved verbatim when provided. */
export const FeedbackContact = Schema.String.check(Schema.isMaxLength(FEEDBACK_CONTACT_MAX_LENGTH));
export type FeedbackContact = typeof FeedbackContact.Type;

export const SubmitFeedbackInput = Schema.Struct({
  category: FeedbackCategory,
  message: FeedbackMessage,
  contact: Schema.optionalKey(FeedbackContact),
  includeDiagnostics: Schema.optionalKey(Schema.Boolean),
  language: Schema.optionalKey(FeedbackLanguage),
});
export type SubmitFeedbackInput = typeof SubmitFeedbackInput.Type;

export const SubmitFeedbackResult = Schema.Struct({
  submittedAt: IsoDateTime,
});
export type SubmitFeedbackResult = typeof SubmitFeedbackResult.Type;

export const FeedbackSubmissionErrorReason = Schema.Literals(["not_configured", "network_error"]);
export type FeedbackSubmissionErrorReason = typeof FeedbackSubmissionErrorReason.Type;

export class FeedbackSubmissionError extends Schema.TaggedError<FeedbackSubmissionError>()(
  "FeedbackSubmissionError",
  {
    reason: FeedbackSubmissionErrorReason,
    detail: Schema.optionalKey(TrimmedNonEmptyString),
  },
) {
  override get message(): string {
    if (this.reason === "not_configured") {
      return this.detail ?? "Feedback delivery is not configured in this build.";
    }
    return this.detail ?? "Could not send feedback right now.";
  }
}
