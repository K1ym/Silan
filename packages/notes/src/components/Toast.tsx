import { Check, CircleAlert, Info, X } from "lucide-react";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { usePortalAttributes, useTopLayer } from "../layer.ts";

export type ToastTone = "info" | "success" | "error";

export interface ToastMessage {
  id: string;
  message: string;
  tone: ToastTone;
}

const VISIBLE_MS = 3600;

function ToastRow({
  toast,
  onDismiss,
  dismissLabel,
}: {
  toast: ToastMessage;
  onDismiss(id: string): void;
  dismissLabel: string;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const remaining = useRef(VISIBLE_MS);
  const dismiss = useEffectEvent(onDismiss);

  const held = hovered || focused;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Pause the dismissal timer while the toast holds the pointer or focus.
  useEffect(() => {
    if (held) return;
    const started = performance.now();
    const timer = window.setTimeout(() => dismiss(toast.id), remaining.current);
    return () => {
      window.clearTimeout(timer);
      remaining.current = Math.max(0, remaining.current - (performance.now() - started));
    };
  }, [held, toast.id]);

  const Icon = toast.tone === "success" ? Check : toast.tone === "error" ? CircleAlert : Info;
  return (
    <div
      className={`toast toast--${toast.tone}`}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
    >
      <span className="toast__icon" aria-hidden="true">
        <Icon size={16} />
      </span>
      <span className="toast__message">{toast.message}</span>
      <button
        type="button"
        className="icon-btn"
        onClick={() => onDismiss(toast.id)}
        aria-label={dismissLabel}
      >
        <X size={13} aria-hidden="true" />
      </button>
    </div>
  );
}

export function ToastStack({
  toasts,
  onDismiss,
  dismissLabel,
}: {
  toasts: readonly ToastMessage[];
  onDismiss(id: string): void;
  dismissLabel: string;
}) {
  const layer = useTopLayer();
  const attributes = usePortalAttributes();
  const [host] = useState(() =>
    typeof document === "undefined" ? null : document.createElement("div"),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Move the stable portal host into its surface's native dialog without remounting toast timers.
  useLayoutEffect(() => {
    if (!host || !layer) return;
    const focused = host.contains(document.activeElement) ? document.activeElement : null;
    layer.appendChild(host);
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  }, [host, layer]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Remove the owned portal node when this stack unmounts.
  useLayoutEffect(() => () => host?.remove(), [host]);
  if (!host) return null;
  return createPortal(
    <div {...attributes} className="toast-stack" role="status">
      {toasts.map((toast) => (
        <ToastRow key={toast.id} toast={toast} onDismiss={onDismiss} dismissLabel={dismissLabel} />
      ))}
    </div>,
    host,
  );
}
