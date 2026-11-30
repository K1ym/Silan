import type { SilanSidebarRingState } from "@t3tools/client-runtime/state/silan";

import { cn } from "../../lib/utils";
import { resolveSilanSpaceSealTone } from "./silanSpaces.logic";
import { getSilanSpaceMonogram } from "./silanSpacesQuery";

/** @public */
export type SilanSpaceSealSize = "2xs" | "xs" | "sm" | "md" | "card" | "lg";

/** @public */
export interface SilanSpaceSealTarget {
  readonly id?: string | null | undefined;
  readonly spaceId?: string | null | undefined;
  readonly title: string;
  readonly monogram?: string | undefined;
}

const SIZE_CLASSES: Readonly<Record<SilanSpaceSealSize, string>> = {
  "2xs": "size-3.5 rounded-xs text-4xs",
  xs: "size-4 rounded text-3xs",
  sm: "size-5 rounded-md text-2xs",
  md: "size-6 rounded-[7px] text-xs",
  card: "size-8 rounded-lg text-xs",
  lg: "size-10.5 rounded-[10px] text-[17px]",
};

/** @public */
export function SilanSpaceSeal({
  space,
  size = "md",
  state = "idle",
  dimmed = false,
  className,
}: {
  readonly space: SilanSpaceSealTarget;
  readonly size?: SilanSpaceSealSize | undefined;
  readonly state?: SilanSidebarRingState | undefined;
  readonly dimmed?: boolean | undefined;
  readonly className?: string | undefined;
}) {
  const glyph = space.monogram || getSilanSpaceMonogram(space.title);
  const seed = space.id?.trim() || space.spaceId?.trim() || space.title;
  const tone = resolveSilanSpaceSealTone(seed);
  const activeState = state === "work" || state === "wait" || state === "err" ? state : undefined;

  return (
    <span
      aria-hidden="true"
      data-silan-space-seal=""
      data-tone={tone}
      data-state={activeState}
      className={cn(
        "inline-grid shrink-0 place-items-center leading-none select-none",
        SIZE_CLASSES[size],
        dimmed && "opacity-60",
        className,
      )}
    >
      {glyph}
    </span>
  );
}
