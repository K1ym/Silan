import { useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";

export interface AnchorRect {
  top: number;
  left: number;
  bottom: number;
  right: number;
  width: number;
  height: number;
}

export type Placement =
  | "bottom-start"
  | "bottom-end"
  | "top-start"
  | "top-end"
  | "right-start"
  | "left-start";

const VIEWPORT_MARGIN = 8;

export function rectOf(element: Element): AnchorRect {
  const { top, left, bottom, right, width, height } = element.getBoundingClientRect();
  return { top, left, bottom, right, width, height };
}

export function pointRect(x: number, y: number): AnchorRect {
  return { top: y, left: x, bottom: y, right: x, width: 0, height: 0 };
}

/** The caret's line, as a menu opened at the caret hangs from it: under it,
 *  or — no room below — above it, clear of the words being typed. */
export function caretAnchor(
  rect: { top: number; bottom: number; left: number } | null,
): AnchorRect {
  if (!rect) return pointRect(0, 0);
  return {
    top: rect.top,
    left: rect.left,
    bottom: rect.bottom,
    right: rect.left,
    width: 0,
    height: rect.bottom - rect.top,
  };
}

function resolve(
  anchor: AnchorRect,
  size: { width: number; height: number },
  placement: Placement,
  gap: number,
  /** The side already chosen for this anchor, kept; else chosen for a panel
   *  `reach` tall at most. */
  kept: string | undefined,
  reach: number,
): { left: number; top: number; placement: Placement; side: string } {
  const vertical = placement.startsWith("top") || placement.startsWith("bottom");
  let side = kept ?? placement.slice(0, placement.indexOf("-"));
  if (!kept && vertical) {
    const height = Math.max(size.height, reach);
    const wantsTop = side === "top";
    const roomBelow = window.innerHeight - anchor.bottom - gap - VIEWPORT_MARGIN;
    const roomAbove = anchor.top - gap - VIEWPORT_MARGIN;
    // Flip only when the preferred side cannot hold the panel and the other can.
    if (wantsTop && roomAbove < height && roomBelow > roomAbove) side = "bottom";
    if (!wantsTop && roomBelow < height && roomAbove > roomBelow) side = "top";
  } else if (!kept) {
    const wantsLeft = side === "left";
    const roomRight = window.innerWidth - anchor.right - gap - VIEWPORT_MARGIN;
    const roomLeft = anchor.left - gap - VIEWPORT_MARGIN;
    if (wantsLeft && roomLeft < size.width && roomRight > roomLeft) side = "right";
    if (!wantsLeft && roomRight < size.width && roomLeft > roomRight) side = "left";
  }

  const alignEnd = placement.endsWith("-end");
  let left = vertical
    ? alignEnd
      ? anchor.right - size.width
      : anchor.left
    : side === "left"
      ? anchor.left - size.width - gap
      : anchor.right + gap;
  let top = vertical
    ? side === "top"
      ? anchor.top - size.height - gap
      : anchor.bottom + gap
    : anchor.top;

  left = Math.min(
    Math.max(VIEWPORT_MARGIN, left),
    Math.max(VIEWPORT_MARGIN, window.innerWidth - size.width - VIEWPORT_MARGIN),
  );
  top = Math.min(
    Math.max(VIEWPORT_MARGIN, top),
    Math.max(VIEWPORT_MARGIN, window.innerHeight - size.height - VIEWPORT_MARGIN),
  );
  return { left, top, side, placement: `${side}-${alignEnd ? "end" : "start"}` as Placement };
}

// Keep the chosen side as the panel grows or shrinks, until its anchor or viewport changes.
export function useAnchoredPosition(
  ref: RefObject<HTMLElement | null>,
  anchor: AnchorRect | null,
  placement: Placement = "bottom-start",
  gap = 6,
  layer: HTMLElement | null,
): { style: CSSProperties; placement: Placement } {
  const [state, setState] = useState<{ left: number; top: number; placement: Placement } | null>(
    null,
  );
  const chosen = useRef<{ anchor: AnchorRect; side: string } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Measure portal geometry before paint and observe its size while it is visible.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || !anchor || element.parentElement !== layer) return;
    const measure = (again = false) => {
      const size = { width: element.offsetWidth, height: element.offsetHeight };
      if (!size.width || !size.height) return;
      const kept = !again && chosen.current?.anchor === anchor ? chosen.current.side : undefined;
      // How tall it may grow: its own `max-height`, or the panel's inside it
      // (a popover's menu), with the room around that panel.
      const panel =
        element.firstElementChild instanceof HTMLElement ? element.firstElementChild : null;
      const own = parseFloat(getComputedStyle(element).maxHeight) || 0;
      const inner = panel
        ? (parseFloat(getComputedStyle(panel).maxHeight) || 0) +
          element.offsetHeight -
          panel.offsetHeight
        : 0;
      const reach = Math.max(own, inner);
      const next = resolve(anchor, size, placement, gap, kept, reach);
      chosen.current = { anchor, side: next.side };
      setState((current) =>
        current &&
        current.left === next.left &&
        current.top === next.top &&
        current.placement === next.placement
          ? current
          : next,
      );
    };
    const resized = () => measure();
    const windowResized = () => measure(true);
    measure();
    const observer = new ResizeObserver(resized);
    observer.observe(element);
    window.addEventListener("resize", windowResized);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", windowResized);
    };
  }, [anchor, gap, layer, placement, ref]);

  return {
    style: state
      ? { position: "fixed", left: `${state.left}px`, top: `${state.top}px` }
      : { position: "fixed", left: 0, top: 0, opacity: 0, pointerEvents: "none" },
    placement: state?.placement ?? placement,
  };
}
