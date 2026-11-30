import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import {
  FEEDBACK_CONTACT_MAX_LENGTH,
  FEEDBACK_MESSAGE_MAX_LENGTH,
  type FeedbackCategory,
  type FeedbackDiagnostics,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronUpIcon,
  ExternalLinkIcon,
  XIcon,
} from "lucide-react";
import { useId, useReducer, useRef, useState } from "react";

import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { DIALOG_BACKDROP_CLASS } from "../../components/ui/dialog-styles";
import { Input } from "../../components/ui/input";
import { Textarea } from "../../components/ui/textarea";
import { cn } from "../../lib/utils";
import type { FeedbackEntrySource, FeedbackTransport } from "./feedbackDialogStore";
import {
  buildFeedbackDraftPayload,
  deriveFeedbackFormView,
  FEEDBACK_CATEGORIES,
  FEEDBACK_GITHUB_ISSUES_LABEL,
  FEEDBACK_GITHUB_ISSUES_URL,
  formatFeedbackDiagnosticsOs,
  INITIAL_FEEDBACK_FORM_STATE,
  reduceFeedbackForm,
  type FeedbackFormState,
} from "./feedbackForm.logic";

export interface FeedbackDialogProps {
  readonly open: boolean;
  readonly source?: FeedbackEntrySource | undefined;
  readonly returnFocusTo?: HTMLElement | null | undefined;
  readonly transport: FeedbackTransport;
  readonly initialState?: FeedbackFormState | undefined;
  readonly initialDiagnosticsPreview?: FeedbackDiagnostics | null | undefined;
  readonly onOpenChange: (open: boolean) => void;
}

export function FeedbackDialog({
  open,
  source = "other",
  returnFocusTo = null,
  transport,
  initialState,
  initialDiagnosticsPreview = null,
  onOpenChange,
}: FeedbackDialogProps) {
  const gt = useGT();
  const titleId = useId();
  const bodyId = useId();
  const contactId = useId();
  const diagLabelId = useId();

  const [state, dispatch] = useReducer(
    reduceFeedbackForm,
    initialState ?? INITIAL_FEEDBACK_FORM_STATE,
  );
  const [diagnosticsPreview, setDiagnosticsPreview] = useState<FeedbackDiagnostics | null>(
    initialDiagnosticsPreview,
  );
  const [loadingPreview, setLoadingPreview] = useState(false);

  const submittingRef = useRef(false);
  const loadingPreviewRef = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const view = deriveFeedbackFormView(state);

  const handleToggleDiagnosticsExpanded = async () => {
    const willExpand = !state.diagnosticsExpanded;
    dispatch({ type: "toggleDiagnosticsExpanded" });
    if (!willExpand || diagnosticsPreview !== null || loadingPreviewRef.current) return;
    loadingPreviewRef.current = true;
    setLoadingPreview(true);
    try {
      const preview = await transport.loadDiagnosticsPreview();
      setDiagnosticsPreview(preview);
    } catch {
      // Fallback UI shows a temporary unavailable message.
    }
    loadingPreviewRef.current = false;
    setLoadingPreview(false);
  };

  const requestClose = () => {
    if (view.isLocked || submittingRef.current) return;
    onOpenChange(false);
  };

  const handleSubmit = async () => {
    if (submittingRef.current || !view.canSubmit) return;
    submittingRef.current = true;
    dispatch({ type: "submitStart" });
    const payload = buildFeedbackDraftPayload(state);
    try {
      const outcome = await transport.submit(payload);
      submittingRef.current = false;
      if (outcome.ok) {
        dispatch({ type: "submitSuccess" });
      } else {
        dispatch({
          type: "submitFailure",
          kind: outcome.kind,
          detail: outcome.detail,
        });
      }
    } catch (error) {
      submittingRef.current = false;
      dispatch({
        type: "submitFailure",
        kind: "network",
        detail: error instanceof Error ? error.message : undefined,
      });
    }
  };

  const categoryLabel = (category: FeedbackCategory): string => {
    switch (category) {
      case "bug":
        return gt("Bug", { $context: "feedback category tab" });
      case "suggestion":
        return gt("Suggestion", { $context: "feedback category tab" });
      case "other":
        return gt("Other", { $context: "feedback category tab" });
    }
  };

  const backLabel = source === "about" ? gt("About") : gt("Back");

  const failureBannerMessage =
    state.status !== "failed"
      ? null
      : state.failureKind === "unconfigured"
        ? gt(
            "Feedback submission is not configured in this build. Your draft is kept. Please open a GitHub issue instead.",
          )
        : state.failureDetail
          ? gt("Could not send right now ({reason}). Your draft is kept.", {
              reason: state.failureDetail,
            })
          : gt("Could not send right now. Your draft is kept.");

  const diagnosticsDrawer = state.diagnosticsExpanded ? (
    <div
      data-silan-feedback-diagnostics=""
      className="flex flex-col gap-1.5 rounded-lg border border-border bg-silan-mist px-3 py-2.5"
    >
      {loadingPreview && diagnosticsPreview === null ? (
        <p className="text-2xs text-muted-foreground">
          <T>Loading diagnostic details…</T>
        </p>
      ) : diagnosticsPreview !== null ? (
        <>
          <div className="flex items-baseline justify-between gap-3 text-2xs leading-4">
            <span className="shrink-0 text-muted-foreground">
              <T>App version</T>
            </span>
            <span data-silan-mono="" className="min-w-0 truncate text-foreground">
              {`Silan ${diagnosticsPreview.appVersion} (${diagnosticsPreview.surface} · ${diagnosticsPreview.channel})`}
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-3 text-2xs leading-4">
            <span className="shrink-0 text-muted-foreground">
              <T>System</T>
            </span>
            <span data-silan-mono="" className="min-w-0 truncate text-foreground">
              {`${formatFeedbackDiagnosticsOs(diagnosticsPreview)} ${diagnosticsPreview.arch} · ${diagnosticsPreview.language}`}
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-3 text-2xs leading-4">
            <span className="shrink-0 text-muted-foreground">
              <T>Enabled providers</T>
            </span>
            <span data-silan-mono="" className="min-w-0 truncate text-foreground">
              {diagnosticsPreview.enabledProviders.length > 0
                ? diagnosticsPreview.enabledProviders.join(", ")
                : gt("None")}
            </span>
          </div>
          <div className="flex flex-col gap-1">
            <div className="flex items-baseline justify-between gap-3 text-2xs leading-4">
              <span className="shrink-0 text-muted-foreground">
                <T>Recent warnings & errors</T>
              </span>
              <span data-silan-mono="" className="min-w-0 truncate text-foreground">
                {diagnosticsPreview.recentIssues.length === 0
                  ? gt("No recent warnings or errors")
                  : gt("{count, plural, one {# recent issue} other {# recent issues}}", {
                      count: diagnosticsPreview.recentIssues.length,
                    })}
              </span>
            </div>
            {diagnosticsPreview.recentIssues.length > 0 ? (
              <ul className="flex flex-col gap-0.5 pl-0 text-2xs leading-4 text-muted-foreground">
                {diagnosticsPreview.recentIssues.map((issue) => (
                  <li
                    key={`${issue.timestamp}-${issue.level}-${issue.summary}`}
                    data-silan-mono=""
                    className="truncate"
                  >
                    {`[${issue.level}] ${issue.summary}`}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </>
      ) : (
        <p className="text-2xs text-muted-foreground">
          <T>Diagnostic preview is temporarily unavailable.</T>
        </p>
      )}
      <p className="border-t border-border pt-1.5 text-2xs leading-4 text-muted-foreground">
        <T>Never includes chats, notes, or keys.</T>
      </p>
    </div>
  ) : null;

  const failureBanner =
    state.status === "failed" && failureBannerMessage ? (
      <div
        role="alert"
        data-silan-feedback-error={state.failureKind ?? "network"}
        className="flex flex-col gap-2 rounded-lg border border-destructive/30 bg-error-surface px-3 py-2.5"
      >
        <p className="text-xs leading-4.5 text-destructive-foreground">{failureBannerMessage}</p>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <a
            href={FEEDBACK_GITHUB_ISSUES_URL}
            target="_blank"
            rel="noreferrer noopener"
            className="inline-flex items-center gap-1 text-xs font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
          >
            <span>
              <T>Open a GitHub issue</T>
            </span>
            <ExternalLinkIcon className="size-3 shrink-0" aria-hidden="true" />
          </a>
          <span data-silan-mono="" className="text-2xs text-muted-foreground">
            {FEEDBACK_GITHUB_ISSUES_LABEL}
          </span>
        </div>
      </div>
    ) : null;

  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(nextOpen, eventDetails) => {
        if (!nextOpen && (view.isLocked || submittingRef.current)) {
          eventDetails.cancel();
          return;
        }
        onOpenChange(nextOpen);
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop forceRender className={DIALOG_BACKDROP_CLASS} />
        <DialogPrimitive.Viewport className="fixed inset-0 z-50 grid grid-rows-[1fr_auto_1fr] justify-items-center p-4 [-webkit-app-region:no-drag] max-sm:block max-sm:p-0">
          <DialogPrimitive.Popup
            data-silan-feedback-dialog=""
            data-feedback-status={state.status}
            aria-labelledby={titleId}
            initialFocus={(openType) => {
              if (openType === "touch") return true;
              return textareaRef.current ?? true;
            }}
            finalFocus={() => {
              if (returnFocusTo && returnFocusTo.isConnected) {
                return returnFocusTo;
              }
              return true;
            }}
            className="row-start-2 flex max-h-[min(88dvh,680px)] w-full max-w-112 flex-col overflow-hidden rounded-xl border border-border bg-(--silan-paper) text-foreground shadow-silan-overlay outline-none transition-opacity duration-150 ease-out data-ending-style:opacity-0 data-starting-style:opacity-0 max-sm:fixed max-sm:inset-0 max-sm:h-dvh max-sm:max-h-dvh max-sm:w-screen max-sm:max-w-none max-sm:rounded-none max-sm:border-0"
          >
            {/* Header: Wide Modal bar + Narrow 390 push header */}
            <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border px-3.5 sm:h-10.5">
              <button
                type="button"
                disabled={view.isLocked}
                onClick={requestClose}
                className="inline-flex cursor-pointer items-center gap-0.5 text-sm font-medium text-primary transition-opacity hover:opacity-80 focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-40 sm:hidden"
              >
                <ChevronLeftIcon className="size-4 shrink-0" aria-hidden="true" />
                <span>{backLabel}</span>
              </button>

              <DialogPrimitive.Title
                id={titleId}
                className="text-sm leading-5 font-medium tracking-tight text-foreground max-sm:text-center"
              >
                <T>Send feedback</T>
              </DialogPrimitive.Title>

              <span className="w-11 sm:hidden" aria-hidden="true" />

              <button
                type="button"
                disabled={view.isLocked}
                aria-label={gt("Close", { $context: "button, closes the dialog" })}
                onClick={requestClose}
                className="hidden size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-silan-row hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-40 sm:inline-flex"
              >
                <XIcon className="size-4" aria-hidden="true" />
              </button>
            </header>

            {state.status === "succeeded" ? (
              <div
                data-silan-feedback-success=""
                className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-10 text-center"
              >
                <span className="inline-flex size-9 items-center justify-center rounded-full bg-silan-ok/15 text-silan-ok-foreground">
                  <CheckIcon className="size-4.5" aria-hidden="true" />
                </span>
                <div className="mt-1 text-base leading-6 font-medium text-foreground">
                  <T>Feedback received</T>
                </div>
                <p className="text-xs leading-5 text-muted-foreground">
                  <T>Thanks for letting us know.</T>
                </p>
                <div className="mt-3">
                  <Button type="button" size="sm" variant="secondary" onClick={requestClose}>
                    <T>Done</T>
                  </Button>
                </div>
              </div>
            ) : (
              <form
                className="flex min-h-0 flex-1 flex-col"
                onSubmit={(event) => {
                  event.preventDefault();
                  void handleSubmit();
                }}
              >
                <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3.5 py-3">
                  {/* Category 3-segment switcher */}
                  <div
                    role="radiogroup"
                    aria-label={gt("Feedback type")}
                    className={cn(
                      "grid grid-cols-3 gap-1 rounded-lg border border-border bg-silan-mist p-1",
                      view.isLocked && "opacity-60",
                    )}
                  >
                    {FEEDBACK_CATEGORIES.map((category) => {
                      const selected = state.category === category;
                      return (
                        <button
                          key={category}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          disabled={view.isLocked}
                          onClick={() => dispatch({ type: "setCategory", category })}
                          className={cn(
                            "inline-flex h-7 cursor-pointer items-center justify-center rounded-md text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none",
                            selected
                              ? "border border-border bg-(--silan-paper) text-foreground shadow-2xs"
                              : "border border-transparent text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {categoryLabel(category)}
                        </button>
                      );
                    })}
                  </div>

                  {/* Details (required) */}
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <label htmlFor={bodyId} className="text-xs font-medium text-muted-foreground">
                        <T>Details</T>
                      </label>
                      {view.showCharCount ? (
                        <span
                          data-silan-mono=""
                          className={cn(
                            "text-2xs tabular-nums",
                            view.isBodyTooLong
                              ? "font-medium text-destructive-foreground"
                              : "text-muted-foreground",
                          )}
                        >
                          {view.bodyLength} / {FEEDBACK_MESSAGE_MAX_LENGTH}
                        </span>
                      ) : null}
                    </div>
                    <Textarea
                      id={bodyId}
                      ref={textareaRef}
                      rows={4}
                      required
                      disabled={view.isLocked}
                      aria-invalid={view.isBodyTooLong || undefined}
                      value={state.body}
                      placeholder={gt("Describe what happened or what could be better…")}
                      onChange={(event) => dispatch({ type: "setBody", body: event.target.value })}
                    />
                    {view.isBodyTooLong ? (
                      <p role="alert" className="text-xs leading-4.5 text-destructive-foreground">
                        {gt("Feedback is limited to {limit} characters. Shorten by {over}.", {
                          limit: FEEDBACK_MESSAGE_MAX_LENGTH,
                          over: -view.remainingChars,
                        })}
                      </p>
                    ) : null}
                  </div>

                  {/* Contact (optional) */}
                  <div className="flex flex-col gap-1.5">
                    <label
                      htmlFor={contactId}
                      className="text-xs font-medium text-muted-foreground max-sm:sr-only"
                    >
                      <T>Contact (optional)</T>
                    </label>
                    <Input
                      id={contactId}
                      type="text"
                      disabled={view.isLocked}
                      maxLength={FEEDBACK_CONTACT_MAX_LENGTH}
                      value={state.contact}
                      placeholder={gt("Email or GitHub handle")}
                      onChange={(event) =>
                        dispatch({ type: "setContact", contact: event.target.value })
                      }
                    />
                  </div>

                  {/* Diagnostics opt-in (unchecked by default) + inline expandable preview */}
                  <div className="flex flex-col gap-2">
                    <div
                      className={cn(
                        "flex items-center justify-between gap-2",
                        view.isLocked && "opacity-60",
                      )}
                    >
                      <label
                        htmlFor={diagLabelId}
                        className="inline-flex cursor-pointer items-center gap-2 text-sm leading-5 text-foreground select-none"
                      >
                        <Checkbox
                          id={diagLabelId}
                          checked={state.includeDiagnostics}
                          disabled={view.isLocked}
                          onCheckedChange={(checked) =>
                            dispatch({
                              type: "setIncludeDiagnostics",
                              includeDiagnostics: Boolean(checked),
                            })
                          }
                        />
                        <span>
                          <T>Attach diagnostic info</T>
                        </span>
                      </label>
                      <button
                        type="button"
                        disabled={view.isLocked}
                        aria-expanded={state.diagnosticsExpanded}
                        onClick={() => void handleToggleDiagnosticsExpanded()}
                        className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50"
                      >
                        <span>{state.diagnosticsExpanded ? <T>Hide</T> : <T>View details</T>}</span>
                        {state.diagnosticsExpanded ? (
                          <ChevronUpIcon className="size-3.5 shrink-0" aria-hidden="true" />
                        ) : (
                          <ChevronDownIcon className="size-3.5 shrink-0" aria-hidden="true" />
                        )}
                      </button>
                    </div>
                    {diagnosticsDrawer}
                  </div>

                  {failureBanner}
                </div>

                {/* Footer: Wide right-aligned Cancel + Send/Retry; Narrow full-width Send/Retry */}
                <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-border px-3.5 py-2.5 max-sm:border-t-0 max-sm:pt-2 max-sm:pb-4">
                  <div className="max-sm:hidden">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={view.isLocked}
                      onClick={requestClose}
                    >
                      {view.isUnconfiguredFailure ? <T>Close</T> : <T>Cancel</T>}
                    </Button>
                  </div>

                  {view.isUnconfiguredFailure ? (
                    <div className="w-full sm:hidden">
                      <Button
                        type="button"
                        size="default"
                        variant="secondary"
                        className="w-full"
                        onClick={requestClose}
                      >
                        <T>Close</T>
                      </Button>
                    </div>
                  ) : (
                    <div className="max-sm:w-full">
                      <Button
                        type="submit"
                        size="sm"
                        variant="default"
                        className="max-sm:h-9 max-sm:w-full"
                        disabled={!view.canSubmit}
                      >
                        {state.status === "submitting" ? (
                          <T>Sending…</T>
                        ) : view.canRetry ? (
                          <T>Retry</T>
                        ) : (
                          <T>Send</T>
                        )}
                      </Button>
                    </div>
                  )}
                </footer>
              </form>
            )}
          </DialogPrimitive.Popup>
        </DialogPrimitive.Viewport>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
