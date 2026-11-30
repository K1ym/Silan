import type { ThemeDefinition } from "@t3tools/shared/themePalettes";

// The canonical palette lives in assets/silan, outside this package's include;
// ?raw keeps a single source of truth while Vite inlines it at build time.
import silanThemeRaw from "../../../../assets/silan/color/silan-theme.json?raw";

/**
 * The Silan standard look (docs/silan/parts-spec.md). Applied for the
 * "system"/"light"/"dark" preferences on web and desktop; the same id scopes
 * the pigment overrides in ./tokens.css.
 */
export const SILAN_THEME_ID = "silan-white";

export const SILAN_THEME: ThemeDefinition = JSON.parse(silanThemeRaw) as ThemeDefinition;
