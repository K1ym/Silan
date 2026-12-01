import { useGT } from "gt-react";
import { AlertCircleIcon, CheckIcon, CopyIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../../components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../../components/ui/tooltip";
import { useCopyToClipboard } from "../../../hooks/useCopyToClipboard";

const COPY_FEEDBACK_MS = 1_500;

export function CopyMessageButton({ text }: { readonly text: string }) {
  const gt = useGT();
  const [copyFailed, setCopyFailed] = useState(false);
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const errorTimerRef = useRef<number | null>(null);

  const clearErrorTimer = () => {
    if (errorTimerRef.current !== null) {
      window.clearTimeout(errorTimerRef.current);
      errorTimerRef.current = null;
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears copy-failure feedback timeout on unmount
  useEffect(
    () => () => {
      if (errorTimerRef.current !== null) {
        window.clearTimeout(errorTimerRef.current);
        errorTimerRef.current = null;
      }
    },
    [],
  );

  const { copyToClipboard, isCopied } = useCopyToClipboard({
    timeout: COPY_FEEDBACK_MS,
    onCopy: () => {
      clearErrorTimer();
      setCopyFailed(false);
    },
    onError: () => {
      clearErrorTimer();
      setCopyFailed(true);
      errorTimerRef.current = window.setTimeout(() => {
        errorTimerRef.current = null;
        setCopyFailed(false);
      }, COPY_FEEDBACK_MS);
    },
  });

  const status = copyFailed ? "failed" : isCopied ? "copied" : "idle";
  const label =
    status === "copied"
      ? gt("Copied", { $context: "silan message copy confirmation" })
      : status === "failed"
        ? gt("Couldn't copy", { $context: "silan message copy failure" })
        : gt("Copy", { $context: "silan message action" });

  const handleCopy = () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    copyToClipboard(trimmed);
  };

  return (
    <Tooltip open={copyFailed || tooltipOpen} onOpenChange={setTooltipOpen}>
      <TooltipTrigger
        render={
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={label}
            data-silan-copy-message=""
            data-copy-state={status}
            onClick={handleCopy}
          />
        }
      >
        {status === "copied" ? (
          <CheckIcon data-silan-copy-check="" className="text-silan-ok" strokeWidth={1.75} />
        ) : status === "failed" ? (
          <AlertCircleIcon
            data-silan-copy-error=""
            className="text-silan-danger"
            strokeWidth={1.75}
          />
        ) : (
          <CopyIcon strokeWidth={1.5} />
        )}
      </TooltipTrigger>
      <TooltipPopup side="top">{label}</TooltipPopup>
    </Tooltip>
  );
}
