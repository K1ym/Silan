import {
  cloneElement,
  useEffect,
  useId,
  useRef,
  useState,
  type FocusEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import { imeComposing } from "../core/keyboard.ts";
import {
  rectOf,
  useAnchoredPosition,
  type AnchorRect,
  type Placement,
} from "../hooks/useAnchoredPosition.ts";
import { useLayer, usePortalAttributes } from "../layer.ts";

const OPEN_DELAY = 400;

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
    "aria-describedby"?: string;
    onPointerEnter?: (event: PointerEvent) => void;
    onPointerLeave?: (event: PointerEvent) => void;
    onPointerDown?: (event: PointerEvent) => void;
    onFocus?: (event: FocusEvent) => void;
    onBlur?: (event: FocusEvent) => void;
  }>;
}) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  const [trigger, setTrigger] = useState<Element | null>(null);
  const [anchor, setAnchor] = useState<AnchorRect | null>(null);
  const layer = useLayer();
  const attributes = usePortalAttributes();
  const { style } = useAnchoredPosition(ref, layer ? anchor : null, placement, 6, layer);

  const hide = () => {
    setTrigger(null);
    setAnchor(null);
  };
  const showing = Boolean(anchor && layer);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Schedule hover or focus display and handle Escape while the tooltip is armed.
  useEffect(() => {
    if (!trigger) return;
    const timer = window.setTimeout(() => setAnchor(rectOf(trigger)), OPEN_DELAY);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !imeComposing(event)) {
        setTrigger(null);
        setAnchor(null);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [trigger]);

  const own = children.props;
  return (
    <>
      {cloneElement(children, {
        ...(showing
          ? { "aria-describedby": [own["aria-describedby"], id].filter(Boolean).join(" ") }
          : {}),
        onPointerEnter: (event: PointerEvent) => {
          own.onPointerEnter?.(event);
          setTrigger(event.currentTarget);
        },
        onPointerLeave: (event: PointerEvent) => {
          own.onPointerLeave?.(event);
          hide();
        },
        onPointerDown: (event: PointerEvent) => {
          own.onPointerDown?.(event);
          hide();
        },
        onFocus: (event: FocusEvent) => {
          own.onFocus?.(event);
          setTrigger(event.currentTarget);
        },
        onBlur: (event: FocusEvent) => {
          own.onBlur?.(event);
          hide();
        },
      })}
      {showing && layer
        ? createPortal(
            <div {...attributes} ref={ref} id={id} className="tooltip" role="tooltip" style={style}>
              <span>{label}</span>
              {hint ? <kbd>{hint}</kbd> : null}
            </div>,
            layer,
          )
        : null}
    </>
  );
}
