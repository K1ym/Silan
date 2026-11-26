import type { Plugin } from "vite-plus";

const NOTO_SANS_SC_CSS_PATTERN =
  /[/\\]@fontsource-variable[/\\]noto-sans-sc[/\\]index\.css(?:\?.*)?$/;
const NOTO_SERIF_SC_CSS_PATTERN =
  /[/\\]@fontsource-variable[/\\]noto-serif-sc[/\\]index\.css(?:\?.*)?$/;

const NOTO_SANS_SC_ASSET_PATTERN = /[/\\]@fontsource-variable[/\\]noto-sans-sc[/\\]files[/\\]/;
const NOTO_SERIF_SC_ASSET_PATTERN = /[/\\]@fontsource-variable[/\\]noto-serif-sc[/\\]files[/\\]/;

const FONT_FACE_BLOCK_PATTERN = /(?:\/\*[^*]*\*\/\s*)?@font-face\s*\{[^}]*\}/g;
const UNICODE_RANGE_PROPERTY_PATTERN = /(unicode-range:\s*)([^;]+)(;)/;
const SRC_URL_PATTERN = /(src:\s*)(url\([^;]+\))/;

// Matches CJK unified ideographs, CJK punctuation/radicals/compatibility, and fullwidth forms.
const CJK_UNICODE_RANGE_PATTERN =
  /U\+(?:[4-9][0-9a-f]{3}|3[0-9a-f]{3}|f[9a][0-9a-f]{2}|fe[3-6][0-9a-f]|ff[0-6e][0-9a-f])/i;
// Exclude astral emoji ranges so monochrome CJK slices never intercept color emoji or 404 on macOS/Windows.
const EMOJI_RANGE_ENTRY_PATTERN = /^U\+1f/i;

const LOCAL_FONT_SOURCES = {
  sans: ['local("Noto Sans CJK SC")', 'local("Noto Sans SC")', 'local("Source Han Sans SC")'].join(
    ", ",
  ),
  serif: [
    'local("Noto Serif CJK SC")',
    'local("Noto Serif SC")',
    'local("Source Han Serif SC")',
  ].join(", "),
} as const;

const BUNDLED_CJK_FONT_SUBDIRS = {
  sans: "assets/fonts/noto-sans-sc",
  serif: "assets/fonts/noto-serif-sc",
} as const;

function resolveBundledCjkFontKind(id: string): keyof typeof LOCAL_FONT_SOURCES | null {
  if (NOTO_SANS_SC_CSS_PATTERN.test(id)) return "sans";
  if (NOTO_SERIF_SC_CSS_PATTERN.test(id)) return "serif";
  return null;
}

export function resolveBundledCjkFontAssetFileName(
  originalFileNames: readonly string[],
): string | undefined {
  if (originalFileNames.some((filePath) => NOTO_SANS_SC_ASSET_PATTERN.test(filePath))) {
    return `${BUNDLED_CJK_FONT_SUBDIRS.sans}/[name]-[hash][extname]`;
  }
  if (originalFileNames.some((filePath) => NOTO_SERIF_SC_ASSET_PATTERN.test(filePath))) {
    return `${BUNDLED_CJK_FONT_SUBDIRS.serif}/[name]-[hash][extname]`;
  }
  return undefined;
}

export function transformBundledCjkFontCss(code: string, id: string): string | null {
  const kind = resolveBundledCjkFontKind(id);
  if (kind === null) return null;

  const localSources = LOCAL_FONT_SOURCES[kind];
  const keptBlocks: string[] = [];

  for (const match of code.matchAll(FONT_FACE_BLOCK_PATTERN)) {
    const block = match[0];
    const rangeMatch = block.match(UNICODE_RANGE_PROPERTY_PATTERN);
    if (!rangeMatch) continue;

    const rawRange = rangeMatch[2] ?? "";
    if (!CJK_UNICODE_RANGE_PATTERN.test(rawRange)) continue;

    const filteredEntries = rawRange
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0 && !EMOJI_RANGE_ENTRY_PATTERN.test(entry));
    if (filteredEntries.length === 0) continue;

    const updatedBlock = block
      .replace(UNICODE_RANGE_PROPERTY_PATTERN, `$1${filteredEntries.join(",")}$3`)
      .replace(SRC_URL_PATTERN, `$1${localSources}, $2`);
    keptBlocks.push(updatedBlock);
  }

  return `${keptBlocks.join("\n\n")}\n`;
}

export function bundledCjkFontsPlugin(): Plugin {
  return {
    name: "t3code:bundled-cjk-fonts",
    enforce: "pre",
    transform(code, id) {
      const transformed = transformBundledCjkFontCss(code, id);
      if (transformed === null) return null;
      return { code: transformed, map: null };
    },
  };
}
