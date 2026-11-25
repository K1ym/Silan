import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { useGT } from "gt-react";
import { useState, type DragEvent } from "react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { cn } from "../../lib/utils";
import type { SilanNotesSpaceDescriptor, SilanNotesSpaceFilter } from "./silanNotes.logic";

export function SilanNotesSpaceFilterBar({
  spaces,
  filter,
  totalCount,
  otherCount,
  countBySpaceId,
  canDrop = false,
  onSelectFilter,
  onDropOnSpace,
  className,
}: {
  readonly spaces: readonly SilanNotesSpaceDescriptor[];
  readonly filter: SilanNotesSpaceFilter;
  readonly totalCount: number;
  readonly otherCount: number;
  readonly countBySpaceId: ReadonlyMap<SilanSpaceId, number>;
  readonly canDrop?: boolean;
  readonly onSelectFilter: (next: SilanNotesSpaceFilter) => void;
  readonly onDropOnSpace?: (spaceId: SilanSpaceId | null) => void;
  readonly className?: string;
}) {
  const gt = useGT();
  const [dropTargetKey, setDropTargetKey] = useState<string | null>(null);

  const chipClass =
    "inline-flex h-[25px] max-w-36 shrink-0 cursor-pointer items-center gap-1 rounded-full px-2.25 text-xs leading-none whitespace-nowrap outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

  const handleDragOverChip = (event: DragEvent<HTMLButtonElement>, key: string) => {
    if (!canDrop || !onDropOnSpace) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    if (dropTargetKey !== key) setDropTargetKey(key);
  };

  const handleDropChip = (event: DragEvent<HTMLButtonElement>, spaceId: SilanSpaceId | null) => {
    if (!canDrop || !onDropOnSpace) return;
    event.preventDefault();
    setDropTargetKey(null);
    onDropOnSpace(spaceId);
  };

  return (
    <div
      role="group"
      aria-label={gt("Filter notes by space", { $context: "silan notes space filter bar" })}
      data-testid="silan-notes-space-filter"
      className={cn("mx-3.5 mb-3 flex shrink-0 flex-wrap items-center gap-1.25", className)}
    >
      <button
        type="button"
        data-silan-notes-fchip=""
        data-active={filter.kind === "all" ? "" : undefined}
        aria-pressed={filter.kind === "all"}
        onClick={() => onSelectFilter({ kind: "all" })}
        className={chipClass}
      >
        <span>{gt("All", { $context: "silan notes filter all" })}</span>
        <span data-silan-mono="" className="text-3xs opacity-75 tabular-nums">
          {totalCount}
        </span>
      </button>

      {spaces.map((space) => {
        const isActive = filter.kind === "space" && filter.spaceId === space.id;
        const spaceCount = countBySpaceId.get(space.id) ?? 0;
        const dropKey = `space:${space.id}`;
        return (
          <Tooltip key={space.id}>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  data-silan-notes-fchip=""
                  data-active={isActive ? "" : undefined}
                  data-drop-target={dropTargetKey === dropKey ? "" : undefined}
                  aria-pressed={isActive}
                  onClick={() => onSelectFilter({ kind: "space", spaceId: space.id })}
                  onDragOver={(event) => handleDragOverChip(event, dropKey)}
                  onDragLeave={() => {
                    if (dropTargetKey === dropKey) setDropTargetKey(null);
                  }}
                  onDrop={(event) => handleDropChip(event, space.id)}
                  className={chipClass}
                />
              }
            >
              <span className="truncate">{space.title}</span>
              {spaceCount > 0 ? (
                <span data-silan-mono="" className="text-3xs opacity-75 tabular-nums">
                  {spaceCount}
                </span>
              ) : null}
            </TooltipTrigger>
            <TooltipPopup side="bottom">{space.title}</TooltipPopup>
          </Tooltip>
        );
      })}

      <button
        type="button"
        data-silan-notes-fchip=""
        data-active={filter.kind === "other" ? "" : undefined}
        data-drop-target={dropTargetKey === "other" ? "" : undefined}
        aria-pressed={filter.kind === "other"}
        onClick={() => onSelectFilter({ kind: "other" })}
        onDragOver={(event) => handleDragOverChip(event, "other")}
        onDragLeave={() => {
          if (dropTargetKey === "other") setDropTargetKey(null);
        }}
        onDrop={(event) => handleDropChip(event, null)}
        className={chipClass}
      >
        <span>{gt("Other", { $context: "silan notes filter other" })}</span>
        <span data-silan-mono="" className="text-3xs opacity-75 tabular-nums">
          {otherCount}
        </span>
      </button>
    </div>
  );
}
