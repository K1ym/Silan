import { createContext, useContext, useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

import {
  useAnchoredPosition,
  type AnchorRect,
  type Placement,
} from "../hooks/useAnchoredPosition.ts";
import { hasPopoverDescendant, useDismiss, type DismissReason } from "../hooks/useDismiss.ts";
import { useOpener, useReturnFocus } from "../hooks/useReturnFocus.ts";
import { PopoverParentContext, useLayer, usePortalAttributes } from "../layer.ts";

export { rectOf, type AnchorRect, type Placement } from "../hooks/useAnchoredPosition.ts";
export type { DismissReason } from "../hooks/useDismiss.ts";

const FIRST =
  "input:not([disabled]):not([type=hidden]), textarea:not([disabled]), select:not([disabled]), button:not([disabled]), [href], [tabindex]:not([tabindex='-1'])";

const DismissContext = createContext<((reason: DismissReason) => void) | null>(null);

export function usePopoverDismiss(): ((reason: DismissReason) => void) | null {
  return useContext(DismissContext);
}

export function Popover({
  open,
  anchor,
  placement = "bottom-start",
  gap,
  className = "",
  role,
  label,
  onDismiss,
  closeOnScroll = true,
  group,
  keepFocus = false,
  children,
}: {
  open: boolean;
  anchor: AnchorRect | null;
  placement?: Placement;
  gap?: number;
  className?: string;
  role?: string;
  label?: string;
  onDismiss(reason: DismissReason): void;
  closeOnScroll?: boolean;
  group?: string;
  keepFocus?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const layer = useLayer();
  const attributes = usePortalAttributes();
  const active = open && anchor !== null && layer !== null;
  const { style, placement: resolved } = useAnchoredPosition(
    ref,
    active ? anchor : null,
    placement,
    gap,
    layer,
  );
  const parent = useContext(PopoverParentContext);
  const opener = useOpener(active);
  useDismiss(active, layer, ref, onDismiss, { closeOnScroll, group, parent, opener });
  useReturnFocus(active && !keepFocus, ref, opener);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Focus the portal after its dialog and child controls have mounted.
  useEffect(() => {
    const element = ref.current;
    if (
      !active ||
      keepFocus ||
      !element ||
      element.parentElement !== layer ||
      (layer !== null && hasPopoverDescendant(layer, element)) ||
      element.contains(document.activeElement)
    )
      return;
    const first =
      element.querySelector<HTMLElement>("[data-autofocus]") ??
      element.querySelector<HTMLElement>(FIRST) ??
      element;
    first.focus({ preventScroll: true });
  }, [active, keepFocus, layer]);

  if (!active) return null;
  return createPortal(
    <div
      {...attributes}
      ref={ref}
      className={`pop ${className}`}
      data-placement={resolved}
      data-pop-group={group}
      style={style}
      role={role}
      aria-label={label}
      tabIndex={keepFocus ? undefined : -1}
    >
      <PopoverParentContext value={ref}>
        <DismissContext value={onDismiss}>{children}</DismissContext>
      </PopoverParentContext>
    </div>,
    layer,
  );
}
