import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { imeComposing } from "../core/keyboard";
import { useMountTransition } from "../hooks/useMountTransition";
import { surfaceClosed, surfaceOpened, useOpener } from "../hooks/useReturnFocus";
import { LayerContext, raiseLayer } from "./layer";

const EXIT_MS = 150;

/** Centered dialog over a dimmed page. The scrim and the card animate together
 *  so the page never appears to dim before the card has arrived.
 *
 *  It is the browser's own modal dialog: in the top layer, the page behind it
 *  inert, the focus kept inside and given back when it closes. Escape closes
 *  only the topmost thing — a menu inside it keeps its Escape
 *  (`preventDefault`), and the dialog never hears it. What should have the
 *  focus first says so with `data-autofocus`; else the browser's own choice,
 *  the first thing that can take it. */
export function Modal({
  open,
  label,
  className = "",
  onClose,
  children,
}: {
  open: boolean;
  label: string;
  className?: string;
  onClose(): void;
  children: ReactNode;
}) {
  const { mounted, shown } = useMountTransition(open, EXIT_MS);
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null);
  const opener = useOpener(open);
  const latest = useRef({ open, onClose });
  useLayoutEffect(() => { latest.current = { open, onClose }; });

  useLayoutEffect(() => {
    if (!dialog || !open) return;
    surfaceOpened(dialog, opener);
    dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-autofocus]")?.focus({ preventScroll: true });
    const lower = raiseLayer(dialog);
    // Closed, it stays drawn while it leaves — out of the top layer, the page
    // already live again under it.
    return () => {
      lower();
      dialog.close();
      surfaceClosed(dialog);
    };
  }, [dialog, open, opener]);

  if (!mounted) return null;
  return createPortal(
    <dialog
      ref={setDialog}
      className={`overlay ${shown ? "is-shown" : ""}`}
      aria-label={label}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      // Closed by the browser rather than by `open` — an Escape it would not
      // let the page cancel.
      onClose={(event) => {
        if (!event.currentTarget.open && latest.current.open) latest.current.onClose();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        // The Escape that cancels a composition in a field inside is not a close.
        if (imeComposing(event)) event.preventDefault();
        // Nor is it the page's, behind the dialog.
        event.stopPropagation();
      }}
    >
      <div className="overlay__scrim" onPointerDown={onClose} />
      <div className={`overlay__card ${className}`}>
        <LayerContext value={dialog}>{children}</LayerContext>
      </div>
    </dialog>,
    document.body,
  );
}
