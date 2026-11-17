import { cloneElement, useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { imeComposing } from "../core/keyboard";
import { useAnchoredPosition, rectOf, type AnchorRect, type Placement } from "../hooks/useAnchoredPosition";
import { useMountTransition } from "../hooks/useMountTransition";
import { useLayer } from "./layer";

const OPEN_DELAY = 400;

/** Notion labels almost every icon-only control on hover after a short delay.
 *  The delay is the point: it stops the tooltip firing while the pointer is
 *  only passing over a toolbar. */
export function Tooltip({
  label,
  hint,
  placement = "bottom-start",
  children,
}: {
  label: ReactNode;
  hint?: string;
  placement?: Placement;
  children: ReactElement<{
    onPointerEnter?: (event: React.PointerEvent) => void;
    onPointerLeave?: (event: React.PointerEvent) => void;
    onPointerDown?: (event: React.PointerEvent) => void;
    onFocus?: (event: React.FocusEvent) => void;
    onBlur?: (event: React.FocusEvent) => void;
  }>;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const timer = useRef(0);
  const own = children.props;
  const [anchor, setAnchor] = useState<AnchorRect | null>(null);
  const { shown } = useMountTransition(Boolean(anchor), 0);
  const { style } = useAnchoredPosition(ref, anchor, placement, 6);

  const show = (element: Element) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setAnchor(rectOf(element)), OPEN_DELAY);
  };
  const hide = () => {
    window.clearTimeout(timer.current);
    setAnchor(null);
  };
  const layer = useLayer();

  /* Escape puts it away without moving the pointer or the focus. It is not
     spent here: the same Escape still does what it does where it lands. */
  const showing = Boolean(anchor);
  useEffect(() => {
    if (!showing) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !imeComposing(event)) setAnchor(null);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [showing]);

  return (
    <>
      {/* The control's own handlers run too: a tooltip only adds to them. */}
      {cloneElement(children, {
        onPointerEnter: (event: React.PointerEvent) => {
          own.onPointerEnter?.(event);
          show(event.currentTarget as Element);
        },
        onPointerLeave: (event: React.PointerEvent) => {
          own.onPointerLeave?.(event);
          hide();
        },
        // Pressing the control is the answer to "what is this?", and whatever
        // the press opens must not have a tooltip sitting on top of it.
        onPointerDown: (event: React.PointerEvent) => {
          own.onPointerDown?.(event);
          hide();
        },
        onFocus: (event: React.FocusEvent) => {
          own.onFocus?.(event);
          show(event.currentTarget);
        },
        onBlur: (event: React.FocusEvent) => {
          own.onBlur?.(event);
          hide();
        },
      })}
      {anchor
        ? createPortal(
            <div ref={ref} className={`tooltip ${shown ? "is-shown" : ""}`} role="tooltip" style={style}>
              <span>{label}</span>
              {hint ? <kbd>{hint}</kbd> : null}
            </div>,
            layer,
          )
        : null}
    </>
  );
}
