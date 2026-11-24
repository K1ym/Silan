import { useId } from "react";

import emptyManifest from "../../../../assets/silan/empty/manifest.json";
import { cn } from "../lib/utils";

export type SilanEmptyIllustrationId = (typeof emptyManifest.items)[number]["id"];

const EMPTY_SVG_RAW_GLOB = import.meta.glob<string>("../../../../assets/silan/empty/*.svg", {
  eager: true,
  query: "?raw",
  import: "default",
});

function buildSvgByFilename(
  rawGlob: Readonly<Record<string, string>>,
): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  const anchor = "/assets/silan/empty/";
  for (const [key, svg] of Object.entries(rawGlob)) {
    const idx = key.indexOf(anchor);
    if (idx >= 0) {
      map.set(key.slice(idx + anchor.length), svg);
    }
  }
  return map;
}

const SVG_RAW_BY_FILE = buildSvgByFilename(EMPTY_SVG_RAW_GLOB);
const MANIFEST_ITEM_BY_ID = new Map(emptyManifest.items.map((item) => [item.id, item]));

function scopeSvgIds(rawSvg: string, scopePrefix: string): string {
  const sanitized = scopePrefix.replace(/[^a-zA-Z0-9_-]/gu, "");
  return rawSvg
    .replace(/\bid="([^"]+)"/gu, (_match, id: string) => `id="${sanitized}-${id}"`)
    .replace(/\burl\(#([^)]+)\)/gu, (_match, id: string) => `url(#${sanitized}-${id})`);
}

export function SilanEmptyIllustration({
  id,
  maxWidthPx,
  className,
}: {
  readonly id: SilanEmptyIllustrationId;
  readonly maxWidthPx?: number;
  readonly className?: string;
}) {
  const scopeId = useId();
  const item = MANIFEST_ITEM_BY_ID.get(id);
  if (!item) return null;
  const rawSvg = SVG_RAW_BY_FILE.get(item.file);
  if (!rawSvg) return null;

  const [baseWidth = 200, baseHeight = 140] = item.size;
  const width = maxWidthPx !== undefined && maxWidthPx < baseWidth ? maxWidthPx : baseWidth;
  const height = Math.round((width * baseHeight) / baseWidth);
  const scopedMarkup = scopeSvgIds(rawSvg, scopeId);

  return (
    <span
      aria-hidden="true"
      data-silan-empty-illustration={id}
      style={{ width: `${width}px`, height: `${height}px` }}
      className={cn(
        "inline-block shrink-0 select-none [&>svg]:size-full [&>svg]:overflow-visible",
        className,
      )}
      dangerouslySetInnerHTML={{ __html: scopedMarkup }}
    />
  );
}
