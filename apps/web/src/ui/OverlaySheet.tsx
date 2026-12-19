import { type KeyboardEvent, type ReactNode, type RefObject, useRef } from "react";
import { trapContainerTab } from "@/lib/focusTrap";
import { cn } from "@/lib/cn";

/**
 * Single-Source Floating Side Overlay Sheet Primitive (Left Navigation & Right Workbench):
 * - Owns side-sheet `fixed inset-0` + `.mat-scrim` + `.anim-slide-left/right` + Tab focus trap.
 */
export function OverlaySheet({
  open,
  side,
  label,
  containerRef,
  className,
  onClose,
  children,
}: {
  open: boolean;
  side: "left" | "right";
  label: string;
  containerRef?: RefObject<HTMLDivElement | null>;
  className?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const internalRef = useRef<HTMLDivElement>(null);
  const activeRef = containerRef ?? internalRef;

  if (!open) return null;

  return (
    <div
      className={cn(
        "fixed inset-0 z-40 flex p-2 sm:p-3",
        side === "right" ? "justify-end" : "justify-start",
      )}
    >
      <button
        type="button"
        aria-label={`关闭${label}遮罩`}
        onClick={onClose}
        className="mat-scrim fixed inset-0"
      />
      <div
        ref={activeRef}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        onKeyDown={(e: KeyboardEvent<HTMLDivElement>) => trapContainerTab(e, activeRef.current)}
        className={cn(
          "relative z-10 h-full",
          side === "right" ? "anim-slide-right" : "anim-slide-left",
          className,
        )}
      >
        {children}
      </div>
    </div>
  );
}
