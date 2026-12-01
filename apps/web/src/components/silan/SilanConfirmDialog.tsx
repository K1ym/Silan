import { useGT } from "gt-react";
import { type ReactNode, useState } from "react";

import { Button } from "../ui/button";
import {
  Dialog,
  DialogAction,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { runConfirmDialogAction } from "./silanConfirmDialog.logic";

interface SilanConfirmDialogAlternativeAction {
  readonly label: string;
  readonly pendingLabel?: string | undefined;
  readonly onAction: () => boolean | void | Promise<boolean | void>;
}

export function SilanConfirmDialog({
  open,
  onOpenChange,
  title,
  consequence,
  confirmLabel,
  pendingLabel,
  cancelLabel,
  fallbackError,
  detail,
  alternativeAction,
  onConfirm,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly consequence: string;
  readonly confirmLabel: string;
  readonly pendingLabel?: string | undefined;
  readonly cancelLabel?: string | undefined;
  readonly fallbackError?: string | undefined;
  readonly detail?: ReactNode | undefined;
  readonly alternativeAction?: SilanConfirmDialogAlternativeAction | undefined;
  readonly onConfirm: () => boolean | void | Promise<boolean | void>;
}) {
  const gt = useGT();
  const [pendingAction, setPendingAction] = useState<"confirm" | "alternative" | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [prevOpen, setPrevOpen] = useState(open);

  if (prevOpen !== open) {
    setPrevOpen(open);
    if (open) {
      setErrorMessage(null);
      setPendingAction(null);
    }
  }

  const isPending = pendingAction !== null;
  const resolvedFallbackError = fallbackError ?? gt("Action could not be completed. Try again.");

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && isPending) return;
    if (!nextOpen) setErrorMessage(null);
    onOpenChange(nextOpen);
  };

  const runAction = async (
    kind: "confirm" | "alternative",
    action: () => boolean | void | Promise<boolean | void>,
  ) => {
    if (isPending) return;
    setPendingAction(kind);
    setErrorMessage(null);
    const outcome = await runConfirmDialogAction({
      action,
      fallbackError: resolvedFallbackError,
    });
    setPendingAction(null);
    if (!outcome.ok) {
      setErrorMessage(outcome.error);
      return;
    }
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogPopup className="max-w-105" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>
            <span className="text-base leading-5.5 font-medium">{title}</span>
          </DialogTitle>
          <DialogDescription>
            <span className="text-sm leading-5">{consequence}</span>
          </DialogDescription>
        </DialogHeader>

        {detail || errorMessage ? (
          <div className="space-y-2.5 px-6 pb-2">
            {detail ? (
              <div className="rounded-lg bg-silan-mist px-3 py-2.5 text-xs leading-4.5 text-muted-foreground">
                {detail}
              </div>
            ) : null}
            {errorMessage ? (
              <p role="alert" className="text-xs leading-4.5 text-destructive-foreground">
                {errorMessage}
              </p>
            ) : null}
          </div>
        ) : null}

        <DialogFooter
          variant="bare"
          className={alternativeAction ? "sm:justify-between" : undefined}
        >
          {alternativeAction ? (
            <Button
              type="button"
              variant="primary-text"
              size="sm"
              disabled={isPending}
              onClick={() => void runAction("alternative", alternativeAction.onAction)}
            >
              {pendingAction === "alternative"
                ? (alternativeAction.pendingLabel ?? alternativeAction.label)
                : alternativeAction.label}
            </Button>
          ) : null}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
            <DialogAction
              type="button"
              variant="secondary"
              size="sm"
              disabled={isPending}
              onClick={() => handleOpenChange(false)}
            >
              {cancelLabel ?? gt("Cancel")}
            </DialogAction>
            <Button
              type="button"
              variant="destructive-text"
              size="sm"
              disabled={isPending}
              onClick={() => void runAction("confirm", onConfirm)}
            >
              {pendingAction === "confirm" ? (pendingLabel ?? confirmLabel) : confirmLabel}
            </Button>
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
