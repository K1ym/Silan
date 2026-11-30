import type { PageFont } from "../core/types.ts";

const families = {
  default: "var(--notes-font-sans)",
  serif: "var(--notes-font-serif)",
  mono: "var(--notes-font-mono)",
} satisfies Record<PageFont, string>;

export function pageFontFamily(font: PageFont): string {
  return families[font];
}
