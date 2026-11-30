import { describe, expect, it } from "@effect/vitest";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import {
  FEEDBACK_CONTACT_MAX_LENGTH,
  FEEDBACK_MAX_RECENT_ISSUES,
  FEEDBACK_MESSAGE_MAX_LENGTH,
  FeedbackDiagnostics,
  FeedbackSubmissionError,
  GetFeedbackDiagnosticsInput,
  SubmitFeedbackInput,
} from "./feedback.ts";
import { WS_METHODS, WsRpcGroup } from "./rpc.ts";

describe("feedback contracts", () => {
  const decodeSubmit = Schema.decodeUnknownExit(SubmitFeedbackInput);
  const decodeGetDiagnostics = Schema.decodeUnknownExit(GetFeedbackDiagnosticsInput);

  it("preserves user message and contact verbatim while enforcing length and non-blank checks", () => {
    const rawMessage = "  Sidebar flickers on /Users/alice/app\nToken: sk-test-123  ";
    const rawContact = "  alice@example.com  ";
    const decoded = decodeSubmit({
      category: "bug",
      message: rawMessage,
      contact: rawContact,
      includeDiagnostics: true,
      language: "zh-CN",
    });

    expect(Exit.isSuccess(decoded)).toBe(true);
    if (Exit.isSuccess(decoded)) {
      expect(decoded.value.message).toBe(rawMessage);
      expect(decoded.value.contact).toBe(rawContact);
      expect(decoded.value.includeDiagnostics).toBe(true);
      expect(decoded.value.language).toBe("zh-CN");
    }

    expect(Exit.isFailure(decodeSubmit({ category: "bug", message: "   \n\t " }))).toBe(true);
    expect(
      Exit.isFailure(
        decodeSubmit({
          category: "suggestion",
          message: "a".repeat(FEEDBACK_MESSAGE_MAX_LENGTH + 1),
        }),
      ),
    ).toBe(true);
    expect(
      Exit.isFailure(
        decodeSubmit({
          category: "other",
          message: "valid",
          contact: "x".repeat(FEEDBACK_CONTACT_MAX_LENGTH + 1),
        }),
      ),
    ).toBe(true);
  });

  it("restricts language hints to valid BCP-47 tags", () => {
    expect(Exit.isSuccess(decodeGetDiagnostics({}))).toBe(true);
    expect(Exit.isSuccess(decodeGetDiagnostics({ language: "en" }))).toBe(true);
    expect(Exit.isSuccess(decodeGetDiagnostics({ language: "zh-Hans-CN" }))).toBe(true);
    expect(Exit.isFailure(decodeGetDiagnostics({ language: "en; drop table" }))).toBe(true);
    expect(Exit.isFailure(decodeGetDiagnostics({ language: "/Users/alice" }))).toBe(true);
  });

  it("registers feedback RPCs on WsRpcGroup with distinct submission error reasons", () => {
    expect(WsRpcGroup.requests.get(WS_METHODS.serverGetFeedbackDiagnostics)).toBeDefined();
    expect(WsRpcGroup.requests.get(WS_METHODS.serverSubmitFeedback)).toBeDefined();

    const notConfigured = new FeedbackSubmissionError({ reason: "not_configured" });
    const networkError = new FeedbackSubmissionError({
      reason: "network_error",
      detail: "HTTP 503",
    });
    expect(notConfigured.reason).toBe("not_configured");
    expect(notConfigured.message).toContain("not configured");
    expect(networkError.reason).toBe("network_error");
    expect(networkError.message).toBe("HTTP 503");

    const decodeDiagnostics = Schema.decodeUnknownExit(FeedbackDiagnostics);
    const makeIssue = (index: number) => ({
      level: "error" as const,
      timestamp: `2026-11-28T00:00:0${index}.000Z`,
      summary: `Error ${index}`,
    });
    expect(
      Exit.isFailure(
        decodeDiagnostics({
          appVersion: "1.0.1",
          channel: "stable",
          surface: "desktop",
          os: "Linux",
          platform: "linux",
          arch: "arm64",
          language: "en",
          enabledProviders: ["claudeAgent"],
          recentIssues: Array.from({ length: FEEDBACK_MAX_RECENT_ISSUES + 1 }, (_, i) =>
            makeIssue(i),
          ),
        }),
      ),
    ).toBe(true);
  });
});
