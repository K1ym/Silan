import {
  FEEDBACK_CONTACT_MAX_LENGTH,
  FEEDBACK_MESSAGE_MAX_LENGTH,
  FeedbackSubmissionError,
  ProviderDriverKind,
  type FeedbackDiagnostics,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildFeedbackDraftPayload,
  deriveFeedbackFormView,
  FEEDBACK_CHAR_COUNT_THRESHOLD,
  formatFeedbackDiagnosticsOs,
  INITIAL_FEEDBACK_FORM_STATE,
  mapFeedbackSubmissionFailure,
  normalizeFeedbackLanguage,
  reduceFeedbackForm,
} from "./feedbackForm.logic";

describe("feedbackForm state machine", () => {
  it("defaults to bug category, unchecked diagnostics, collapsed preview, and disabled submit when body is empty", () => {
    expect(INITIAL_FEEDBACK_FORM_STATE).toEqual({
      category: "bug",
      body: "",
      contact: "",
      includeDiagnostics: false,
      diagnosticsExpanded: false,
      status: "idle",
      failureKind: null,
      failureDetail: null,
    });
    const view = deriveFeedbackFormView(INITIAL_FEEDBACK_FORM_STATE);
    expect(view.isBodyEmpty).toBe(true);
    expect(view.canSubmit).toBe(false);
    expect(view.isLocked).toBe(false);

    const whitespaceOnly = reduceFeedbackForm(INITIAL_FEEDBACK_FORM_STATE, {
      type: "setBody",
      body: "   \n\t  ",
    });
    expect(deriveFeedbackFormView(whitespaceOnly).canSubmit).toBe(false);
    expect(reduceFeedbackForm(whitespaceOnly, { type: "submitStart" }).status).toBe("idle");
  });

  it("enforces FEEDBACK_MESSAGE_MAX_LENGTH (5000), surfaces counter near threshold, and blocks over-limit submission", () => {
    expect(FEEDBACK_MESSAGE_MAX_LENGTH).toBe(5_000);
    const nearLimit = reduceFeedbackForm(INITIAL_FEEDBACK_FORM_STATE, {
      type: "setBody",
      body: "a".repeat(FEEDBACK_CHAR_COUNT_THRESHOLD),
    });
    const nearView = deriveFeedbackFormView(nearLimit);
    expect(nearView.showCharCount).toBe(true);
    expect(nearView.isBodyTooLong).toBe(false);
    expect(nearView.canSubmit).toBe(true);

    const overLimit = reduceFeedbackForm(INITIAL_FEEDBACK_FORM_STATE, {
      type: "setBody",
      body: "a".repeat(FEEDBACK_MESSAGE_MAX_LENGTH + 15),
    });
    const overView = deriveFeedbackFormView(overLimit);
    expect(overView.isBodyTooLong).toBe(true);
    expect(overView.remainingChars).toBe(-15);
    expect(overView.canSubmit).toBe(false);
    expect(reduceFeedbackForm(overLimit, { type: "submitStart" }).status).toBe("idle");
  });

  it("locks edits and ignores duplicate submitStart while submitting, then transitions to succeeded", () => {
    let state = reduceFeedbackForm(INITIAL_FEEDBACK_FORM_STATE, {
      type: "setCategory",
      category: "suggestion",
    });
    state = reduceFeedbackForm(state, {
      type: "setBody",
      body: "Add keyboard shortcut for feedback",
    });
    state = reduceFeedbackForm(state, {
      type: "setContact",
      contact: "  @alice  ",
    });
    state = reduceFeedbackForm(state, {
      type: "setIncludeDiagnostics",
      includeDiagnostics: true,
    });

    expect(buildFeedbackDraftPayload(state)).toEqual({
      category: "suggestion",
      message: "Add keyboard shortcut for feedback",
      contact: "@alice",
      includeDiagnostics: true,
    });

    const submitting = reduceFeedbackForm(state, { type: "submitStart" });
    expect(submitting.status).toBe("submitting");
    expect(deriveFeedbackFormView(submitting).isLocked).toBe(true);
    expect(deriveFeedbackFormView(submitting).canSubmit).toBe(false);

    // Edits and duplicate submit are ignored while in flight.
    expect(reduceFeedbackForm(submitting, { type: "setBody", body: "mutated" })).toBe(submitting);
    expect(reduceFeedbackForm(submitting, { type: "submitStart" })).toBe(submitting);
    expect(reduceFeedbackForm(submitting, { type: "setCategory", category: "other" })).toBe(
      submitting,
    );

    const succeeded = reduceFeedbackForm(submitting, { type: "submitSuccess" });
    expect(succeeded.status).toBe("succeeded");
    expect(deriveFeedbackFormView(succeeded).canSubmit).toBe(false);
  });

  it("preserves draft on network failure and allows retry, while unconfigured failure disables retry", () => {
    let state = reduceFeedbackForm(INITIAL_FEEDBACK_FORM_STATE, {
      type: "setBody",
      body: "Sidebar flickers in dark mode",
    });
    state = reduceFeedbackForm(state, {
      type: "setContact",
      contact: "dev@example.com",
    });
    state = reduceFeedbackForm(state, { type: "submitStart" });

    const networkFailed = reduceFeedbackForm(state, {
      type: "submitFailure",
      kind: "network",
      detail: "network timeout",
    });
    expect(networkFailed.status).toBe("failed");
    expect(networkFailed.body).toBe("Sidebar flickers in dark mode");
    expect(networkFailed.contact).toBe("dev@example.com");
    expect(networkFailed.failureDetail).toBe("network timeout");
    expect(deriveFeedbackFormView(networkFailed).canRetry).toBe(true);
    expect(deriveFeedbackFormView(networkFailed).isUnconfiguredFailure).toBe(false);

    const retrying = reduceFeedbackForm(networkFailed, { type: "submitStart" });
    expect(retrying.status).toBe("submitting");

    const unconfiguredFailed = reduceFeedbackForm(retrying, {
      type: "submitFailure",
      kind: "unconfigured",
    });
    expect(unconfiguredFailed.status).toBe("failed");
    expect(unconfiguredFailed.body).toBe("Sidebar flickers in dark mode");
    expect(deriveFeedbackFormView(unconfiguredFailed).isUnconfiguredFailure).toBe(true);
    expect(deriveFeedbackFormView(unconfiguredFailed).canRetry).toBe(false);
    expect(deriveFeedbackFormView(unconfiguredFailed).canSubmit).toBe(false);
  });

  it("maps FeedbackSubmissionError reasons, normalizes language tags, and formats OS labels", () => {
    expect(
      mapFeedbackSubmissionFailure(new FeedbackSubmissionError({ reason: "not_configured" })),
    ).toEqual({ ok: false, kind: "unconfigured" });

    expect(
      mapFeedbackSubmissionFailure(
        new FeedbackSubmissionError({ reason: "network_error", detail: "HTTP 503" }),
      ),
    ).toEqual({ ok: false, kind: "network", detail: "HTTP 503" });

    expect(mapFeedbackSubmissionFailure({ _tag: "EnvironmentAuthorizationError" })).toEqual({
      ok: false,
      kind: "unconfigured",
    });

    expect(mapFeedbackSubmissionFailure(new Error("socket closed"))).toEqual({
      ok: false,
      kind: "network",
      detail: "socket closed",
    });

    expect(normalizeFeedbackLanguage("zh_CN")).toBe("zh-CN");
    expect(normalizeFeedbackLanguage("en")).toBe("en");
    expect(normalizeFeedbackLanguage("invalid locale!")).toBeUndefined();

    const sample: FeedbackDiagnostics = {
      appVersion: "1.0.0",
      channel: "stable",
      surface: "desktop",
      os: "Windows",
      platform: "win32",
      arch: "x64",
      language: "zh",
      enabledProviders: [ProviderDriverKind.make("codex")],
      recentIssues: [],
    };
    expect(formatFeedbackDiagnosticsOs(sample)).toBe("Windows");
  });

  it("clamps contact length to FEEDBACK_CONTACT_MAX_LENGTH (320), toggles diagnostics preview independently, and resets cleanly", () => {
    expect(FEEDBACK_CONTACT_MAX_LENGTH).toBe(320);
    let state = reduceFeedbackForm(INITIAL_FEEDBACK_FORM_STATE, {
      type: "setContact",
      contact: "x".repeat(FEEDBACK_CONTACT_MAX_LENGTH + 50),
    });
    expect(state.contact).toHaveLength(FEEDBACK_CONTACT_MAX_LENGTH);

    state = reduceFeedbackForm(state, { type: "toggleDiagnosticsExpanded" });
    expect(state.diagnosticsExpanded).toBe(true);
    expect(state.includeDiagnostics).toBe(false);

    expect(reduceFeedbackForm(state, { type: "reset" })).toEqual(INITIAL_FEEDBACK_FORM_STATE);
  });
});
