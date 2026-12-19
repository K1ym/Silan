import { cn } from "@/lib/cn";

/**
 * Beautiful UI SegmentedControl — equal-width segments with sliding porcelain thumb.
 */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  labels,
  className,
}: {
  options: readonly T[];
  value: T;
  onChange: (next: T) => void;
  labels?: Partial<Record<T, string>>;
  className?: string;
}) {
  const index = Math.max(0, options.indexOf(value));
  return (
    <div
      role="tablist"
      className={cn(
        "mat-segmented relative inline-grid h-8 select-none rounded-full p-0.5",
        className,
      )}
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
    >
      <span
        aria-hidden
        className="segmented-thumb pointer-events-none absolute inset-y-0.5 rounded-full bg-surface shadow-hairline"
        style={{
          width: `calc((100% - 4px) / ${options.length})`,
          left: 2,
          transform: `translateX(${index * 100}%)`,
        }}
      />
      {options.map((opt) => {
        const active = opt === value;
        return (
          <button
            key={opt}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(opt)}
            className={cn(
              "relative z-10 whitespace-nowrap rounded-full px-3 text-ui font-medium transition-colors duration-fast",
              active ? "text-ink" : "text-ink-3 hover:text-ink-2",
            )}
          >
            {labels?.[opt] ?? opt}
          </button>
        );
      })}
    </div>
  );
}
