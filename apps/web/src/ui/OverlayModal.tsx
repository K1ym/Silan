import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { trapContainerTab } from "@/lib/focusTrap";
import { cn } from "@/lib/cn";

/**
 * Single-Source Accessible Modal Portal Primitive:
 * - Owns the ONLY modal `fixed inset-0` + `.mat-scrim` + `.mat-glass-chrome` container.
 * - Handles capture-phase single-layer Escape, Tab focus trap, and opener focus restoration.
 */
export function OverlayModal({
  open,
  label,
  align = "center",
  maxWidthClass = "max-w-[560px]",
  panelClassName,
  onClose,
  onKeyDown,
  children,
}: {
  open: boolean;
  label: string;
  align?: "center" | "top";
  maxWidthClass?: string;
  panelClassName?: string;
  onClose: () => void;
  onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void;
  children: ReactNode;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    prevFocusRef.current = document.activeElement as HTMLElement | null;
    const onDocKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
      }
    };
    document.addEventListener("keydown", onDocKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onDocKeyDown, true);
      window.requestAnimationFrame(() => prevFocusRef.current?.focus());
    };
  }, [open]);

  if (!open) return null;

  return createPortal(
    <div
      className={cn(
        "fixed inset-0 z-50 flex justify-center px-4",
        align === "top" ? "items-start pt-[12%]" : "items-center py-4",
      )}
    >
      <button
        type="button"
        aria-label={`关闭${label}`}
        onClick={onClose}
        className="mat-scrim fixed inset-0"
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        onKeyDown={(e) => {
          trapContainerTab(e, dialogRef.current);
          onKeyDown?.(e);
        }}
        className={cn(
          "mat-glass-chrome anim-pop-in relative z-10 w-full overflow-hidden rounded-chin",
          maxWidthClass,
          panelClassName,
        )}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}
