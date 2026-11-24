import { useGT } from "gt-react";
import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "../../lib/utils";

function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

/**
 * Compact horizontal-drag numeric control (`parts-spec.md` section 5 `ScrubField`).
 * Supports horizontal pointer scrubbing, ArrowUp/ArrowDown stepping (Shift x10),
 * click-to-type direct entry, and accessible +/- steppers on narrow layouts.
 */
export function ScrubField({
  id,
  value,
  min,
  max,
  step = 1,
  unitLabel,
  ariaLabel,
  disabled = false,
  onChange,
  className,
}: {
  readonly id?: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step?: number;
  readonly unitLabel?: string;
  readonly ariaLabel: string;
  readonly disabled?: boolean;
  readonly onChange: (next: number) => void;
  readonly className?: string;
}) {
  const gt = useGT();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [scrubbing, setScrubbing] = useState(false);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startValue: number;
    moved: boolean;
  } | null>(null);

  const commitDraft = () => {
    setEditing(false);
    const parsed = Number(draft.trim());
    if (!Number.isFinite(parsed)) return;
    const next = clampInt(parsed, min, max);
    if (next !== value) onChange(next);
  };

  const adjust = (deltaSteps: number) => {
    if (disabled) return;
    const next = clampInt(value + deltaSteps * step, min, max);
    if (next !== value) onChange(next);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    const multiplier = event.shiftKey ? 10 : 1;
    if (event.key === "ArrowUp" || event.key === "ArrowRight") {
      event.preventDefault();
      adjust(multiplier);
    } else if (event.key === "ArrowDown" || event.key === "ArrowLeft") {
      event.preventDefault();
      adjust(-multiplier);
    } else if (event.key === "Enter") {
      event.preventDefault();
      setDraft(String(value));
      setEditing(true);
    }
  };

  const handlePointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    if (disabled || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startValue: value,
      moved: false,
    };
  };

  const handlePointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId || disabled) return;
    const dx = event.clientX - drag.startX;
    if (!drag.moved && Math.abs(dx) < 4) return;
    drag.moved = true;
    if (!scrubbing) setScrubbing(true);
    const multiplier = event.shiftKey ? 10 : 1;
    const stepsDelta = Math.trunc(dx / 6) * multiplier;
    const next = clampInt(drag.startValue + stepsDelta * step, min, max);
    if (next !== value) onChange(next);
  };

  const finishPointer = (event: PointerEvent<HTMLButtonElement>, allowEdit: boolean) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const wasTap = !drag.moved;
    dragRef.current = null;
    setScrubbing(false);
    if (allowEdit && wasTap && !disabled) {
      setDraft(String(value));
      setEditing(true);
    }
  };

  if (editing) {
    return (
      <input
        id={id}
        type="number"
        min={min}
        max={max}
        step={step}
        autoFocus
        aria-label={ariaLabel}
        value={draft}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={commitDraft}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commitDraft();
          } else if (event.key === "Escape") {
            event.preventDefault();
            setEditing(false);
          }
        }}
        className={cn(
          "h-7 w-24 rounded-lg border border-ring bg-background px-2 text-center text-xs font-medium text-foreground tabular-nums outline-none",
          className,
        )}
      />
    );
  }

  return (
    <span className={cn("inline-flex items-center gap-1", className)}>
      <button
        type="button"
        disabled={disabled || value <= min}
        aria-label={gt("Decrease {label}", { label: ariaLabel })}
        onClick={() => adjust(-1)}
        className="inline-flex size-7 items-center justify-center rounded-lg border border-input bg-background text-xs text-muted-foreground hover:bg-silan-row hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-45 sm:hidden"
      >
        −
      </button>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              id={id}
              type="button"
              role="spinbutton"
              aria-label={ariaLabel}
              aria-valuemin={min}
              aria-valuemax={max}
              aria-valuenow={value}
              disabled={disabled}
              onKeyDown={handleKeyDown}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={(event) => finishPointer(event, true)}
              onPointerCancel={(event) => finishPointer(event, false)}
              className={cn(
                "inline-flex h-7 cursor-ew-resize items-center gap-1.5 rounded-lg border bg-background px-2.5 text-xs text-foreground select-none focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50",
                scrubbing ? "border-ring" : "border-input hover:bg-silan-row/50",
              )}
            >
              <span
                data-silan-mono=""
                aria-hidden="true"
                className={cn(
                  "text-2xs tracking-tighter",
                  scrubbing ? "text-primary" : "text-muted-foreground",
                )}
              >
                ↔
              </span>
              <span className="font-medium tabular-nums">
                {value}
                {unitLabel ? ` ${unitLabel}` : ""}
              </span>
            </button>
          }
        />
        <TooltipPopup>
          {gt("Drag horizontally or press ↑↓ to adjust (hold ⇧ for ×10)")}
        </TooltipPopup>
      </Tooltip>
      <button
        type="button"
        disabled={disabled || value >= max}
        aria-label={gt("Increase {label}", { label: ariaLabel })}
        onClick={() => adjust(1)}
        className="inline-flex size-7 items-center justify-center rounded-lg border border-input bg-background text-xs text-muted-foreground hover:bg-silan-row hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-45 sm:hidden"
      >
        +
      </button>
    </span>
  );
}
