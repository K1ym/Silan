import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT, useLocale, useMessages } from "gt-react";

import { usePrimaryEnvironmentId } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { FeedbackDialog } from "./FeedbackDialog";
import {
  closeFeedbackDialog,
  useFeedbackDialogState,
  type FeedbackTransport,
} from "./feedbackDialogStore";
import { mapFeedbackSubmissionFailure, normalizeFeedbackLanguage } from "./feedbackForm.logic";

const noPermissionAtom = Atom.make(false);

export function FeedbackDialogHost() {
  const gt = useGT();
  const locale = useLocale();
  const messages = useMessages();
  const dialogState = useFeedbackDialogState();
  const primaryEnvironmentId = usePrimaryEnvironmentId();

  const canSubmitFeedback = useAtomValue(
    primaryEnvironmentId
      ? serverEnvironment.submitFeedback.permissionAtom(primaryEnvironmentId)
      : noPermissionAtom,
  );
  const canReadDiagnostics = useAtomValue(
    primaryEnvironmentId
      ? serverEnvironment.getFeedbackDiagnostics.permissionAtom(primaryEnvironmentId)
      : noPermissionAtom,
  );
  const getFeedbackDiagnostics = useAtomCommand(serverEnvironment.getFeedbackDiagnostics, {
    reportFailure: false,
  });
  const submitFeedback = useAtomCommand(serverEnvironment.submitFeedback, {
    reportFailure: false,
  });

  const language = normalizeFeedbackLanguage(locale);

  const transport: FeedbackTransport = {
    loadDiagnosticsPreview: async () => {
      if (!primaryEnvironmentId || !canReadDiagnostics) return null;
      const result = await getFeedbackDiagnostics({
        environmentId: primaryEnvironmentId,
        input: language ? { language } : {},
      });
      return AsyncResult.isSuccess(result) ? result.value : null;
    },
    submit: async (payload) => {
      if (!primaryEnvironmentId) {
        return {
          ok: false,
          kind: "network",
          detail: gt("No Silan host is connected"),
        };
      }
      if (!canSubmitFeedback) {
        return { ok: false, kind: "unconfigured" };
      }
      const result = await submitFeedback({
        environmentId: primaryEnvironmentId,
        input: {
          category: payload.category,
          message: payload.message,
          ...(payload.contact ? { contact: payload.contact } : {}),
          includeDiagnostics: payload.includeDiagnostics,
          ...(language ? { language } : {}),
        },
      });
      if (AsyncResult.isSuccess(result)) {
        return { ok: true };
      }
      const failure = squashAtomCommandFailure(result);
      const fallbackDetail =
        failure instanceof Error
          ? (thrownErrorMessage(failure, messages) ?? failure.message)
          : undefined;
      return mapFeedbackSubmissionFailure(failure, fallbackDetail);
    },
  };

  if (!dialogState.open) return null;

  return (
    <FeedbackDialog
      key={dialogState.session}
      open={dialogState.open}
      source={dialogState.source}
      returnFocusTo={dialogState.returnFocusTo}
      transport={transport}
      onOpenChange={(open) => {
        if (!open) closeFeedbackDialog();
      }}
    />
  );
}
