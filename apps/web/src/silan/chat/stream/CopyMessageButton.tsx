import { useGT } from "gt-react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../../components/ui/button";

const COPIED_FEEDBACK_MS = 1_500;

export function CopyMessageButton({ text }: { readonly text: string }) {
  const gt = useGT();
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears copied confirmation timeout on unmount
  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const label = copied
    ? gt("Copied", { $context: "silan message copy confirmation" })
    : gt("Copy", { $context: "silan message action" });

  const handleCopy = () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(trimmed).catch(() => {});
    }
    setCopied(true);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setCopied(false);
    }, COPIED_FEEDBACK_MS);
  };

  return (
    <Button
      size="icon-sm"
      variant="ghost"
      aria-label={label}
      title={label}
      data-silan-copy-message=""
      onClick={handleCopy}
    >
      {copied ? (
        <CheckIcon data-silan-copy-check="" className="text-silan-ok" strokeWidth={1.75} />
      ) : (
        <CopyIcon strokeWidth={1.5} />
      )}
    </Button>
  );
}
