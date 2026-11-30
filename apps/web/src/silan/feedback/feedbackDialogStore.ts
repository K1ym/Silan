import type { FeedbackDiagnostics } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

import type { FeedbackDraftPayload, FeedbackSubmitOutcome } from "./feedbackForm.logic";

export type FeedbackEntrySource = "about" | "palette" | "other";

export interface FeedbackTransport {
  readonly loadDiagnosticsPreview: () => Promise<FeedbackDiagnostics | null>;
  readonly submit: (payload: FeedbackDraftPayload) => Promise<FeedbackSubmitOutcome>;
}

export interface FeedbackDialogStoreState {
  readonly open: boolean;
  readonly session: number;
  readonly source: FeedbackEntrySource;
  readonly returnFocusTo: HTMLElement | null;
}

const INITIAL_STORE_STATE: FeedbackDialogStoreState = {
  open: false,
  session: 0,
  source: "other",
  returnFocusTo: null,
};

let currentState: FeedbackDialogStoreState = INITIAL_STORE_STATE;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function openFeedbackDialog(options?: {
  readonly source?: FeedbackEntrySource | undefined;
  readonly triggerElement?: HTMLElement | null | undefined;
}): void {
  const activeElement =
    typeof document !== "undefined" && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
  const triggerElement = options?.triggerElement ?? activeElement;
  currentState = {
    open: true,
    session: currentState.session + 1,
    source: options?.source ?? "other",
    returnFocusTo: triggerElement,
  };
  emit();
}

export function closeFeedbackDialog(): void {
  if (!currentState.open) return;
  currentState = {
    ...currentState,
    open: false,
  };
  emit();
}

function subscribeFeedbackDialog(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function readFeedbackDialogState(): FeedbackDialogStoreState {
  return currentState;
}

export function useFeedbackDialogState(): FeedbackDialogStoreState {
  return useSyncExternalStore(
    subscribeFeedbackDialog,
    readFeedbackDialogState,
    readFeedbackDialogState,
  );
}
