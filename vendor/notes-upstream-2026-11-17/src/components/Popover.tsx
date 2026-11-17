import { createContext, useContext, useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useAnchoredPosition, type AnchorRect, type Placement } from "../hooks/useAnchoredPosition";
import { useDismiss, type DismissReason } from "../hooks/useDismiss";
import { useMountTransition } from "../hooks/useMountTransition";
import { useOpener, useReturnFocus } from "../hooks/useReturnFocus";
import { useLayer } from "./layer";

export const POPOVER_EXIT_MS = 110;

/** Where the keyboard starts in a popover that takes it: what asks for it,
 *  else its first field, menu or control, else the popover itself. */
const FIRST = "input:not([disabled]):not([type=hidden]), textarea, select, [role=menu], button:not([disabled]), [href], [tabindex]:not([tabindex='-1'])";

const DismissContext = createContext<((reason: DismissReason) => void) | null>(null);

/** Closes the popover this is drawn in — a menu's Tab. */
export function usePopoverDismiss(): ((reason: DismissReason) => void) | null {
  return useContext(DismissContext);
}

/** Every floating surface in Notes — menus, the slash list, the format bar, the
 *  icon picker — is one of these. Portalled to the body (or the dialog it was
 *  opened in) so no `overflow` on an ancestor can clip it, pinned with
 *  `position: fixed`, and given the same short rise-and-fade on the way in
 *  and out.
 *
 *  Opened, it takes the keyboard; closed, it gives it back to what had it.
 *  One that hangs off a live caret or a hover (`keepFocus`) leaves the
 *  keyboard where it is. */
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
  /** What it is, when it is one thing: a menu inside names itself. */
  role?: string;
  label?: string;
  onDismiss(reason: DismissReason): void;
  closeOnScroll?: boolean;
  /** Popovers sharing a group treat each other as inside, so a submenu does
   *  not dismiss the menu that opened it. */
  group?: string;
  keepFocus?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const layer = useLayer();
  const { mounted, shown } = useMountTransition(open, POPOVER_EXIT_MS);
  const { style, placement: resolved } = useAnchoredPosition(ref, mounted ? anchor : null, placement, gap);
  useDismiss(open, ref, onDismiss, { closeOnScroll, group });
  const drawn = mounted && Boolean(anchor);
  const opener = useOpener(open);
  useReturnFocus(open && drawn, ref, opener);

  // After what is inside has had its own say: a menu focuses itself.
  useEffect(() => {
    const element = ref.current;
    if (!open || !drawn || keepFocus || !element || element.contains(document.activeElement)) return;
    const first = element.querySelector<HTMLElement>("[data-autofocus]") ?? element.querySelector<HTMLElement>(FIRST) ?? element;
    first.focus({ preventScroll: true });
  }, [drawn, keepFocus, open]);

  if (!drawn) return null;
  return createPortal(
    <div
      ref={ref}
      className={`pop ${className} ${shown ? "is-shown" : ""}`}
      data-placement={resolved}
      data-pop-group={group}
      style={style}
      role={role}
      aria-label={role ? label : undefined}
      tabIndex={keepFocus ? undefined : -1}
    >
      <DismissContext value={onDismiss}>{children}</DismissContext>
    </div>,
    layer,
  );
}
