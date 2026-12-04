import { SILAN_FLOWER_PATH } from "@t3tools/client-runtime/state/silan";
import { useGT } from "gt-react";

export type CornerFlowerKind = "idle" | "off" | "wait" | "work" | "err" | "reminder" | "signed-out";

export function NowCornerFlower({ kind }: { readonly kind: CornerFlowerKind }) {
  const isFineLine = kind === "idle" || kind === "off" || kind === "reminder";
  const stroke =
    kind === "off"
      ? "var(--silan-now-off-flower)"
      : kind === "reminder"
        ? "var(--color-silan-ochre)"
        : "var(--primary)";
  const strokeOpacity = kind === "off" ? 0.45 : kind === "reminder" ? 0.36 : 0.28;
  return (
    <svg
      aria-hidden="true"
      data-silan-now-flower={kind}
      viewBox={isFineLine ? "-1 -1 2 2" : "-1.06 -1.06 1.06 1.06"}
      className="pointer-events-none absolute select-none"
    >
      {kind === "signed-out" ? (
        <path d={SILAN_FLOWER_PATH} fill="var(--silan-white)" />
      ) : kind === "wait" ? (
        <>
          <path d={SILAN_FLOWER_PATH} fill="var(--silan-ochre-400)" />
          <g transform="scale(0.94)">
            <path d={SILAN_FLOWER_PATH} fill="var(--silan-white)" />
          </g>
        </>
      ) : kind === "work" || kind === "err" ? (
        <>
          <g transform="translate(-0.055 -0.055)">
            <path
              d={SILAN_FLOWER_PATH}
              fill={kind === "err" ? "var(--silan-brick-600)" : "var(--silan-ochre-400)"}
            />
          </g>
          <path d={SILAN_FLOWER_PATH} fill="var(--silan-white)" />
        </>
      ) : (
        <path
          d={SILAN_FLOWER_PATH}
          fill="none"
          stroke={stroke}
          strokeOpacity={strokeOpacity}
          strokeWidth={0.045}
        />
      )}
    </svg>
  );
}

export function NowPaginationDots({
  count,
  activeIndex,
  surface = "cobalt",
  onSelect,
}: {
  readonly count: number;
  readonly activeIndex: number;
  readonly surface?: "cobalt" | "paper";
  readonly onSelect: (index: number) => void;
}) {
  const gt = useGT();
  if (count <= 1) return null;
  const visibleCount = Math.min(count, 6);
  return (
    <div
      role="tablist"
      aria-label={gt("Items in Now", { $context: "silan now pagination" })}
      className="flex items-center gap-1 pt-0.5"
    >
      {Array.from({ length: visibleCount }, (_, index) => {
        const active = index === activeIndex;
        return (
          <button
            key={index}
            type="button"
            role="tab"
            aria-selected={active}
            aria-label={gt("Item {index} of {total}", {
              index: index + 1,
              total: count,
              $context: "silan now pagination item",
            })}
            className="grid size-4 cursor-pointer place-items-center rounded-full outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
            onClick={() => onSelect(index)}
          >
            <span
              data-silan-now-dot={surface === "paper" ? "paper" : ""}
              data-active={active ? "" : undefined}
            />
          </button>
        );
      })}
    </div>
  );
}
