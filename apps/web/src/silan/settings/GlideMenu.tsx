import { useRef, useState, type ComponentPropsWithoutRef, type PointerEvent } from "react";

import { cn } from "../../lib/utils";
import "./silanSettings.css";

interface GlideRect {
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
}

const DEFAULT_ITEM_SELECTOR =
  '[data-glide-item], [data-settings-section], [role="option"], [role="menuitem"]';
const DEFAULT_ACTIVE_SELECTOR = '[data-active="true"], [aria-current="page"]';

/**
 * Shared sliding hover highlight (`parts-spec.md` section 10 `GlideMenu`).
 * Wraps lists/menus with an absolute `bg-silan-row` block that glides on
 * `top` + `height` (`140ms cubic-bezier(0.23, 1, 0.32, 1)`, instant under
 * `prefers-reduced-motion: reduce`) without mutating focus or ARIA semantics.
 */
export function GlideMenu({
  itemSelector = DEFAULT_ITEM_SELECTOR,
  skipActiveSelector = DEFAULT_ACTIVE_SELECTOR,
  className,
  children,
  onPointerMove,
  onPointerLeave,
  ...props
}: ComponentPropsWithoutRef<"div"> & {
  readonly itemSelector?: string;
  readonly skipActiveSelector?: string | null;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const hoveredElementRef = useRef<HTMLElement | null>(null);
  const [rect, setRect] = useState<GlideRect | null>(null);
  const [visible, setVisible] = useState(false);
  const [instant, setInstant] = useState(true);

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    onPointerMove?.(event);
    const container = containerRef.current;
    const target = event.target;
    if (!container || !(target instanceof Element)) return;

    const item = target.closest<HTMLElement>(itemSelector);
    if (!item || !container.contains(item)) {
      hoveredElementRef.current = null;
      if (visible) setVisible(false);
      return;
    }

    if (skipActiveSelector && item.matches(skipActiveSelector)) {
      hoveredElementRef.current = item;
      if (visible) setVisible(false);
      return;
    }

    if (hoveredElementRef.current === item && visible) return;
    hoveredElementRef.current = item;

    const containerBounds = container.getBoundingClientRect();
    const itemBounds = item.getBoundingClientRect();
    const nextRect: GlideRect = {
      top: itemBounds.top - containerBounds.top + container.scrollTop,
      left: itemBounds.left - containerBounds.left + container.scrollLeft,
      width: itemBounds.width,
      height: itemBounds.height,
    };

    const entering = !visible;
    setInstant(entering);
    setRect(nextRect);
    setVisible(true);
  };

  const handlePointerLeave = (event: PointerEvent<HTMLDivElement>) => {
    onPointerLeave?.(event);
    hoveredElementRef.current = null;
    if (visible) setVisible(false);
  };

  return (
    <div
      {...props}
      ref={containerRef}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      className={cn("relative", className)}
    >
      {rect ? (
        <span
          aria-hidden="true"
          data-silan-glide-highlight=""
          data-instant={instant ? "true" : undefined}
          style={{
            top: `${rect.top}px`,
            left: `${rect.left}px`,
            width: `${rect.width}px`,
            height: `${rect.height}px`,
            opacity: visible ? 1 : 0,
          }}
          className="pointer-events-none absolute z-0 rounded-lg bg-silan-row"
        />
      ) : null}
      <div className="relative z-1 flex min-h-0 flex-1 flex-col">{children}</div>
    </div>
  );
}
