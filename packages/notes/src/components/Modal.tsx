import { useContext, useLayoutEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { imeComposing } from "../core/keyboard.ts";
import { surfaceClosed, surfaceOpened, useOpener } from "../hooks/useReturnFocus.ts";
import {
  LayerContext,
  NotesSurfaceContext,
  raiseLayer,
  useLayer,
  usePortalAttributes,
} from "../layer.ts";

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
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null);
  const opener = useOpener(open);
  const layer = useLayer();
  const attributes = usePortalAttributes();
  const surface = useContext(NotesSurfaceContext);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the native top layer and focus in step with the controlled open state.
  useLayoutEffect(() => {
    if (!dialog || !open) return;
    surfaceOpened(dialog, opener);
    dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-autofocus]")?.focus({ preventScroll: true });
    const lower = raiseLayer(dialog, surface);
    return () => {
      lower();
      dialog.close();
      surfaceClosed(dialog);
    };
  }, [dialog, open, opener, surface]);

  if (!open || !layer) return null;
  return createPortal(
    <dialog
      {...attributes}
      ref={setDialog}
      className="overlay"
      aria-label={label}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      onClose={(event) => {
        if (event.target === event.currentTarget && !event.currentTarget.open) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        if (imeComposing(event)) event.preventDefault();
        event.stopPropagation();
      }}
    >
      <div className="overlay__scrim" onPointerDown={onClose} />
      <div className={`overlay__card ${className}`}>
        {dialog ? <LayerContext value={dialog}>{children}</LayerContext> : null}
      </div>
    </dialog>,
    layer,
  );
}
