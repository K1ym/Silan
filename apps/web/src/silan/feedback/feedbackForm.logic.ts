import {
  FEEDBACK_CONTACT_MAX_LENGTH,
  FEEDBACK_MESSAGE_MAX_LENGTH,
  FeedbackSubmissionError,
  type FeedbackCategory,
  type FeedbackDiagnostics,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

export const FEEDBACK_GITHUB_ISSUES_URL = "https://github.com/K1ym/Silan/issues/new";
export const FEEDBACK_GITHUB_ISSUES_LABEL = "K1ym/Silan/issues";
export const FEEDBACK_CHAR_COUNT_THRESHOLD = Math.round(FEEDBACK_MESSAGE_MAX_LENGTH * 0.8);

export const FEEDBACK_CATEGORIES: ReadonlyArray<FeedbackCategory> = ["bug", "suggestion", "other"];

const FEEDBACK_LANGUAGE_PATTERN = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}$/;

export function normalizeFeedbackLanguage(locale: string | null | undefined): string | undefined {
  if (!locale) return undefined;
  const normalized = locale.trim().replaceAll("_", "-");
  return FEEDBACK_LANGUAGE_PATTERN.test(normalized) ? normalized : undefined;
}

export type FeedbackFormStatus = "idle" | "submitting" | "succeeded" | "failed";
export type FeedbackFailureKind = "network" | "unconfigured";

export interface FeedbackDraftPayload {
  readonly category: FeedbackCategory;
  readonly message: string;
  readonly contact: string | null;
  readonly includeDiagnostics: boolean;
}

export type FeedbackSubmitOutcome =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly kind: FeedbackFailureKind;
      readonly detail?: string | undefined;
    };

export interface FeedbackFormState {
  readonly category: FeedbackCategory;
  readonly body: string;
  readonly contact: string;
  readonly includeDiagnostics: boolean;
  readonly diagnosticsExpanded: boolean;
  readonly status: FeedbackFormStatus;
  readonly failureKind: FeedbackFailureKind | null;
  readonly failureDetail: string | null;
}

export const INITIAL_FEEDBACK_FORM_STATE: FeedbackFormState = {
  category: "bug",
  body: "",
  contact: "",
  includeDiagnostics: false,
  diagnosticsExpanded: false,
  status: "idle",
  failureKind: null,
  failureDetail: null,
};

export type FeedbackFormAction =
  | { readonly type: "setCategory"; readonly category: FeedbackCategory }
  | { readonly type: "setBody"; readonly body: string }
  | { readonly type: "setContact"; readonly contact: string }
  | { readonly type: "setIncludeDiagnostics"; readonly includeDiagnostics: boolean }
  | { readonly type: "toggleDiagnosticsExpanded" }
  | { readonly type: "submitStart" }
  | { readonly type: "submitSuccess" }
  | {
      readonly type: "submitFailure";
      readonly kind: FeedbackFailureKind;
      readonly detail?: string | undefined;
    }
  | { readonly type: "reset" };

export interface FeedbackFormView {
  readonly bodyLength: number;
  readonly remainingChars: number;
  readonly isBodyEmpty: boolean;
  readonly isBodyTooLong: boolean;
  readonly showCharCount: boolean;
  readonly isLocked: boolean;
  readonly isUnconfiguredFailure: boolean;
  readonly canSubmit: boolean;
  readonly canRetry: boolean;
}

export function deriveFeedbackFormView(state: FeedbackFormState): FeedbackFormView {
  const bodyLength = state.body.length;
  const remainingChars = FEEDBACK_MESSAGE_MAX_LENGTH - bodyLength;
  const isBodyEmpty = state.body.trim().length === 0;
  const isBodyTooLong = bodyLength > FEEDBACK_MESSAGE_MAX_LENGTH;
  const showCharCount = bodyLength >= FEEDBACK_CHAR_COUNT_THRESHOLD;
  const isLocked = state.status === "submitting";
  const isUnconfiguredFailure = state.status === "failed" && state.failureKind === "unconfigured";
  const canSubmit =
    state.status !== "submitting" &&
    state.status !== "succeeded" &&
    !isBodyEmpty &&
    !isBodyTooLong &&
    !isUnconfiguredFailure;
  const canRetry = state.status === "failed" && state.failureKind === "network" && canSubmit;

  return {
    bodyLength,
    remainingChars,
    isBodyEmpty,
    isBodyTooLong,
    showCharCount,
    isLocked,
    isUnconfiguredFailure,
    canSubmit,
    canRetry,
  };
}

export function buildFeedbackDraftPayload(state: FeedbackFormState): FeedbackDraftPayload {
  const trimmedContact = state.contact.trim();
  return {
    category: state.category,
    message: state.body,
    contact: trimmedContact.length > 0 ? trimmedContact : null,
    includeDiagnostics: state.includeDiagnostics,
  };
}

export function formatFeedbackDiagnosticsOs(diagnostics: FeedbackDiagnostics): string {
  return diagnostics.os === "other" || diagnostics.os === "unknown"
    ? diagnostics.platform
    : diagnostics.os;
}

const isFeedbackSubmissionError = Schema.is(FeedbackSubmissionError);

export function mapFeedbackSubmissionFailure(
  failure: unknown,
  fallbackDetail?: string | undefined,
): Extract<FeedbackSubmitOutcome, { readonly ok: false }> {
  if (isFeedbackSubmissionError(failure)) {
    return {
      ok: false,
      kind: failure.reason === "not_configured" ? "unconfigured" : "network",
      ...(failure.detail ? { detail: failure.detail } : {}),
    };
  }
  if (failure && typeof failure === "object" && "_tag" in failure) {
    const tagged = failure as {
      readonly _tag: unknown;
      readonly reason?: unknown;
      readonly detail?: unknown;
    };
    if (tagged._tag === "FeedbackSubmissionError") {
      const detail =
        typeof tagged.detail === "string" && tagged.detail.trim().length > 0
          ? tagged.detail.trim()
          : undefined;
      return {
        ok: false,
        kind: tagged.reason === "not_configured" ? "unconfigured" : "network",
        ...(detail ? { detail } : {}),
      };
    }
    if (tagged._tag === "EnvironmentAuthorizationError") {
      return { ok: false, kind: "unconfigured" };
    }
  }
  const detail =
    fallbackDetail?.trim() ||
    (failure instanceof Error && failure.message.trim().length > 0
      ? failure.message.trim()
      : undefined);
  return {
    ok: false,
    kind: "network",
    ...(detail ? { detail } : {}),
  };
}

export function reduceFeedbackForm(
  state: FeedbackFormState,
  action: FeedbackFormAction,
): FeedbackFormState {
  if (action.type === "reset") {
    return INITIAL_FEEDBACK_FORM_STATE;
  }

  // Lock all inputs and block duplicate submissions while a request is in flight.
  if (state.status === "submitting") {
    if (action.type === "submitSuccess") {
      return {
        ...state,
        status: "succeeded",
        failureKind: null,
        failureDetail: null,
      };
    }
    if (action.type === "submitFailure") {
      return {
        ...state,
        status: "failed",
        failureKind: action.kind,
        failureDetail: action.detail?.trim() || null,
      };
    }
    return state;
  }

  switch (action.type) {
    case "setCategory":
      return state.status === "succeeded" ? state : { ...state, category: action.category };

    case "setBody": {
      if (state.status === "succeeded") return state;
      const clearNetworkFailure = state.status === "failed" && state.failureKind === "network";
      return {
        ...state,
        body: action.body,
        ...(clearNetworkFailure
          ? { status: "idle" as const, failureKind: null, failureDetail: null }
          : {}),
      };
    }

    case "setContact":
      return state.status === "succeeded"
        ? state
        : { ...state, contact: action.contact.slice(0, FEEDBACK_CONTACT_MAX_LENGTH) };

    case "setIncludeDiagnostics":
      return state.status === "succeeded"
        ? state
        : { ...state, includeDiagnostics: action.includeDiagnostics };

    case "toggleDiagnosticsExpanded":
      return state.status === "succeeded"
        ? state
        : { ...state, diagnosticsExpanded: !state.diagnosticsExpanded };

    case "submitStart": {
      const view = deriveFeedbackFormView(state);
      if (!view.canSubmit) return state;
      return {
        ...state,
        status: "submitting",
        failureKind: null,
        failureDetail: null,
      };
    }

    case "submitSuccess":
    case "submitFailure":
      return state;
  }
}
