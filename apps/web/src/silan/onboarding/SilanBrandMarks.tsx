import silanIconSmallUrl from "../../../../../assets/silan/icon/silan-icon-small.svg?url";
import silanFlowerSvgRaw from "../../../../../assets/silan/symbol/silan-flower.svg?raw";
import silanWordmarkSvgRaw from "../../../../../assets/silan/wordmark/silan-wordmark.svg?raw";
import { cn } from "../../lib/utils";

export { silanIconSmallUrl };

function extractSvgPaths(svgRaw: string): ReadonlyArray<string> {
  const paths: string[] = [];
  for (const match of svgRaw.matchAll(/<path\b[^>]*\bd="([^"]+)"/g)) {
    const d = match[1];
    if (d) paths.push(d);
  }
  return paths;
}

function extractSvgViewBox(svgRaw: string, fallback: string): string {
  const match = /\bviewBox="([^"]+)"/.exec(svgRaw);
  return match?.[1] ?? fallback;
}

const WORDMARK_PATHS = extractSvgPaths(silanWordmarkSvgRaw);
const WORDMARK_VIEWBOX = extractSvgViewBox(silanWordmarkSvgRaw, "-1.2 -114 258.12 129.6");
const WORDMARK_ASPECT = 258.12 / 129.6;

const FLOWER_PATHS = extractSvgPaths(silanFlowerSvgRaw);

export function SilanWordmark({
  height = 20,
  className,
  ariaHidden = false,
}: {
  readonly height?: number;
  readonly className?: string;
  readonly ariaHidden?: boolean;
}) {
  const width = Math.round(height * WORDMARK_ASPECT * 10) / 10;
  return (
    <svg
      width={width}
      height={height}
      viewBox={WORDMARK_VIEWBOX}
      {...(ariaHidden
        ? { "aria-hidden": true }
        : {
            "aria-label": "Silan",
            role: "img" as const,
          })}
      className={cn("shrink-0 select-none", className)}
    >
      <g fill="currentColor">
        {WORDMARK_PATHS.map((d) => (
          <path key={d} d={d} />
        ))}
      </g>
    </svg>
  );
}

/** Static white forget-me-not centered on the top-right corner so one quarter shows. */
export function SilanCoverFlower({ className }: { readonly className?: string }) {
  return (
    <svg
      viewBox="-1 -1 2 2"
      aria-hidden="true"
      className={cn("pointer-events-none select-none", className)}
    >
      <g fill="currentColor">
        {FLOWER_PATHS.map((d) => (
          <path key={d} d={d} />
        ))}
      </g>
    </svg>
  );
}

/** Outlined quarter forget-me-not at the top-right corner of the setup spine. */
export function SilanSpineFlower({ className }: { readonly className?: string }) {
  return (
    <svg
      viewBox="-1 -1 2 2"
      aria-hidden="true"
      className={cn("pointer-events-none overflow-visible select-none", className)}
    >
      <g
        fill="none"
        stroke="currentColor"
        strokeWidth={1.1}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {FLOWER_PATHS.map((d) => (
          <path key={d} d={d} vectorEffect="non-scaling-stroke" />
        ))}
      </g>
    </svg>
  );
}
