import { CircleAlert, Check, Info, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useMountTransition } from "../hooks/useMountTransition";
import { useTopLayer } from "./layer";

export type ToastTone = "info" | "success" | "error";

export interface ToastMessage {
  id: string;
  message: string;
  tone: ToastTone;
}

const VISIBLE_MS = 3600;
const EXIT_MS = 200;

function ToastRow({ toast, onClose }: { toast: ToastMessage; onClose(): void }) {
  const [open, setOpen] = useState(true);
  const { mounted, shown } = useMountTransition(open, EXIT_MS);
  // Under the pointer or holding the focus, it stays: the time left runs
  // again once both have left.
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const left = useRef(VISIBLE_MS);
  const held = hovered || focused;

  useEffect(() => {
    if (held || !open) return;
    const started = Date.now();
    const hide = window.setTimeout(() => setOpen(false), left.current);
    return () => {
      window.clearTimeout(hide);
      left.current = Math.max(0, left.current - (Date.now() - started));
    };
  }, [held, open]);

  useEffect(() => {
    if (mounted) return;
    onClose();
  }, [mounted, onClose]);

  if (!mounted) return null;
  return (
    <div
      className={`toast toast--${toast.tone} ${shown ? "is-shown" : ""}`}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}
    >
      <span className="toast__icon">
        {toast.tone === "success" ? <Check size={16} /> : toast.tone === "error" ? <CircleAlert size={16} /> : <Info size={16} />}
      </span>
      <span className="toast__message">{toast.message}</span>
      <button className="icon-btn" onClick={() => setOpen(false)} aria-label="Dismiss message">
        <X size={13} />
      </button>
    </div>
  );
}

/** The one live region toasts are read from. It is always there, empty
 *  between toasts, so a screen reader is already listening when one lands —
 *  a region that arrives with its words is often not read at all. It stands
 *  in the topmost dialog while one is open, or the dialog would leave it
 *  inert. */
export function ToastStack({
  toasts,
  onDismiss,
}: {
  toasts: ToastMessage[];
  onDismiss(id: string): void;
}) {
  const layer = useTopLayer();
  return createPortal(
    <div className="toast-stack" role="status">
      {toasts.map((toast) => (
        <ToastRow key={toast.id} toast={toast} onClose={() => onDismiss(toast.id)} />
      ))}
    </div>,
    layer,
  );
}
