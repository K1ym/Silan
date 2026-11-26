import { describe, expect, it } from "vite-plus/test";

import { resolveBundledCjkFontAssetFileName, transformBundledCjkFontCss } from "../vite/cjkFonts";

const SAMPLE_SANS_CSS = `
/* noto-sans-sc-[4]-wght-normal */
@font-face {
  font-family: 'Noto Sans SC Variable';
  font-style: normal;
  font-display: swap;
  font-weight: 100 900;
  src: url(./files/noto-sans-sc-4-wght-normal.woff2) format('woff2-variations');
  unicode-range: U+1f1e9-1f1f5,U+1f300,U+1f330-1f357;
}

/* noto-sans-sc-[5]-wght-normal */
@font-face {
  font-family: 'Noto Sans SC Variable';
  font-style: normal;
  font-display: swap;
  font-weight: 100 900;
  src: url(./files/noto-sans-sc-5-wght-normal.woff2) format('woff2-variations');
  unicode-range: U+ff03-ff04,U+ff20-ff3a,U+1f004,U+1f1e6-1f1e8;
}

/* noto-sans-sc-[118]-wght-normal */
@font-face {
  font-family: 'Noto Sans SC Variable';
  font-style: normal;
  font-display: swap;
  font-weight: 100 900;
  src: url(./files/noto-sans-sc-118-wght-normal.woff2) format('woff2-variations');
  unicode-range: U+4e09-4e0b,U+4e2d,U+7684;
}

/* noto-sans-sc-latin-wght-normal */
@font-face {
  font-family: 'Noto Sans SC Variable';
  font-style: normal;
  font-display: swap;
  font-weight: 100 900;
  src: url(./files/noto-sans-sc-latin-wght-normal.woff2) format('woff2-variations');
  unicode-range: U+0000-00FF,U+2000-206F;
}
`;

const SAMPLE_SERIF_CSS = `
/* noto-serif-sc-[118]-wght-normal */
@font-face {
  font-family: 'Noto Serif SC Variable';
  font-style: normal;
  font-display: swap;
  font-weight: 200 900;
  src: url(./files/noto-serif-sc-118-wght-normal.woff2) format('woff2-variations');
  unicode-range: U+4e09-4e0b,U+6587;
}

/* noto-serif-sc-cyrillic-wght-normal */
@font-face {
  font-family: 'Noto Serif SC Variable';
  font-style: normal;
  font-display: swap;
  font-weight: 200 900;
  src: url(./files/noto-serif-sc-cyrillic-wght-normal.woff2) format('woff2-variations');
  unicode-range: U+0400-045F;
}
`;

describe("bundled CJK font CSS transform", () => {
  it("prepends local Noto/Source Han sources and strips non-CJK and emoji ranges for Noto Sans SC", () => {
    const transformed = transformBundledCjkFontCss(
      SAMPLE_SANS_CSS,
      "/repo/node_modules/@fontsource-variable/noto-sans-sc/index.css",
    );
    expect(transformed).not.toBeNull();
    expect(transformed).not.toContain("noto-sans-sc-4-wght-normal.woff2");
    expect(transformed).not.toContain("noto-sans-sc-latin-wght-normal.woff2");
    expect(transformed).toContain(
      'src: local("Noto Sans CJK SC"), local("Noto Sans SC"), local("Source Han Sans SC"), url(./files/noto-sans-sc-118-wght-normal.woff2) format(\'woff2-variations\');',
    );
    expect(transformed).toContain("unicode-range: U+ff03-ff04,U+ff20-ff3a;");
    expect(transformed).not.toContain("U+1f004");
    expect(transformed).not.toContain("U+1f1e6");
  });

  it("prepends local Noto/Source Han serif sources and strips non-CJK blocks for Noto Serif SC", () => {
    const transformed = transformBundledCjkFontCss(
      SAMPLE_SERIF_CSS,
      "/repo/node_modules/@fontsource-variable/noto-serif-sc/index.css?direct",
    );
    expect(transformed).not.toBeNull();
    expect(transformed).not.toContain("noto-serif-sc-cyrillic-wght-normal.woff2");
    expect(transformed).toContain(
      'src: local("Noto Serif CJK SC"), local("Noto Serif SC"), local("Source Han Serif SC"), url(./files/noto-serif-sc-118-wght-normal.woff2) format(\'woff2-variations\');',
    );
  });

  it("leaves unrelated stylesheets untouched", () => {
    expect(
      transformBundledCjkFontCss(
        SAMPLE_SANS_CSS,
        "/repo/node_modules/@fontsource-variable/inter/index.css",
      ),
    ).toBeNull();
  });

  it("routes bundled CJK woff2 slices into stable per-family asset subdirectories", () => {
    expect(
      resolveBundledCjkFontAssetFileName([
        "/repo/node_modules/@fontsource-variable/noto-sans-sc/files/noto-sans-sc-118-wght-normal.woff2",
      ]),
    ).toBe("assets/fonts/noto-sans-sc/[name]-[hash][extname]");
    expect(
      resolveBundledCjkFontAssetFileName([
        "C:\\repo\\node_modules\\@fontsource-variable\\noto-serif-sc\\files\\noto-serif-sc-118-wght-normal.woff2",
      ]),
    ).toBe("assets/fonts/noto-serif-sc/[name]-[hash][extname]");
    expect(
      resolveBundledCjkFontAssetFileName([
        "/repo/node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2",
      ]),
    ).toBeUndefined();
  });
});
