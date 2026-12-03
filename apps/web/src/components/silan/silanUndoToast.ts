import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { msg } from "gt-react";

import { m } from "../../i18n/messages";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  createSilanUndoToastController,
  normalizeUndoToastDurationMs,
} from "./silanUndoToast.logic";

interface SilanUndoToastOptions {
  readonly message: string;
  readonly onUndo?: (() => void | Promise<void>) | undefined;
  readonly onCommit?: (() => void | Promise<void>) | undefined;
  readonly durationMs?: number | undefined;
  readonly undoLabel?: string | undefined;
  readonly undoErrorTitle?: string | undefined;
  readonly commitErrorTitle?: string | undefined;
}

interface SilanUndoToastHandle {
  readonly dismiss: () => void;
}

function reportToastCallbackError(title: string, error: unknown): void {
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description: thrownErrorMessage(error, m) ?? m(msg("Please try again.")),
    }),
  );
}

export function showSilanUndoToast(options: SilanUndoToastOptions): SilanUndoToastHandle {
  const durationMs = normalizeUndoToastDurationMs(options.durationMs);
  let toastId: ReturnType<typeof toastManager.add> | null = null;

  const controller = createSilanUndoToastController({
    durationMs,
    onUndo: options.onUndo,
    onCommit: options.onCommit,
    onCloseToast: () => {
      if (toastId !== null) {
        toastManager.close(toastId);
      }
    },
    onUndoError: (error) =>
      reportToastCallbackError(options.undoErrorTitle ?? m(msg("Could not undo")), error),
    onCommitError: (error) =>
      reportToastCallbackError(
        options.commitErrorTitle ?? m(msg("Action could not be completed")),
        error,
      ),
  });

  const handleClose = () => {
    void controller.commit();
  };

  // Controller owns the timer so commit/undo settlement is deterministic and never races Base UI.
  toastId = toastManager.add({
    title: options.message,
    timeout: 0,
    onClose: handleClose,
    ...(options.onUndo
      ? {
          actionProps: {
            children: options.undoLabel ?? m(msg("Undo", { $context: "silan decision" })),
            onClick: () => {
              void controller.undo();
            },
          },
        }
      : {}),
    data: {
      variant: "bar" as const,
      ...(options.onUndo
        ? {
            actionVariant: "primary-text" as const,
            progressDurationMs: durationMs,
          }
        : {}),
      onClose: handleClose,
    },
  });

  return {
    dismiss: () => {
      void controller.commit();
    },
  };
}
