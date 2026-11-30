import { describe, expect, it } from "vite-plus/test";

import { SILAN_AVATARS_MANIFEST, SILAN_COMPOSER_MANIFEST } from "./botAssets";
import {
  formatComposerSeed,
  normalizeComposerParts,
  parseComposerSeed,
  resolveComposerCropPosition,
  resolveComposerSpriteRelativePaths,
  resolvePresetAvatarRelativePath,
  shuffleComposerSeed,
} from "./botAssets.logic";

describe("botAssets.logic", () => {
  it("parses valid mod: composer seeds and rejects non-composer seeds", () => {
    expect(parseComposerSeed("mod:b04-c05-h03-f08-g08", SILAN_COMPOSER_MANIFEST)).toEqual({
      b: "b04",
      c: "c05",
      h: "h03",
      f: "f08",
      g: "g08",
    });
    expect(parseComposerSeed("eng", SILAN_COMPOSER_MANIFEST)).toBeNull();
    expect(parseComposerSeed("mod:b99-c01-h01-f01-g01", SILAN_COMPOSER_MANIFEST)).toBeNull();
  });

  it("enforces forbidBald and forbidTallBunWithHat manifest invariants", () => {
    // Bald combination b00 + h00 falls back to h01
    expect(
      normalizeComposerParts(
        { b: "b00", c: "c01", h: "h00", f: "f01", g: "g00" },
        SILAN_COMPOSER_MANIFEST,
      ),
    ).toEqual({
      b: "b00",
      c: "c01",
      h: "h01",
      f: "f01",
      g: "g00",
    });

    // Hat h05 + tall bun b02 falls back to b00 (and h05 remains valid)
    expect(
      normalizeComposerParts(
        { b: "b02", c: "c03", h: "h05", f: "f04", g: "g02" },
        SILAN_COMPOSER_MANIFEST,
      ),
    ).toEqual({
      b: "b00",
      c: "c03",
      h: "h05",
      f: "f04",
      g: "g02",
    });
  });

  it("resolves z-ordered sprite paths including side-braid front and open-forehead crown", () => {
    expect(
      resolveComposerSpriteRelativePaths(
        { b: "b06", c: "c02", h: "h00", f: "f03", g: "g07" },
        SILAN_COMPOSER_MANIFEST,
      ),
    ).toEqual([
      "parts/b06.webp",
      "parts/f03.webp",
      "parts/c02.webp",
      "parts/b06-front.webp",
      "parts/f03-head.webp",
      "parts/b06-crown.webp",
      "parts/g07.webp",
    ]);
  });

  it("adjusts crop top offset for tall top-bun hair and switches sm/lg windows by diameter", () => {
    const standardLg = resolveComposerCropPosition(
      { b: "b04", c: "c01", h: "h02", f: "f01", g: "g00" },
      58,
      SILAN_COMPOSER_MANIFEST,
    );
    const tallLg = resolveComposerCropPosition(
      { b: "b02", c: "c01", h: "h02", f: "f01", g: "g00" },
      58,
      SILAN_COMPOSER_MANIFEST,
    );
    const standardSm = resolveComposerCropPosition(
      { b: "b04", c: "c01", h: "h02", f: "f01", g: "g00" },
      28,
      SILAN_COMPOSER_MANIFEST,
    );

    expect(tallLg.topPercent).toBeGreaterThan(standardLg.topPercent);
    expect(standardSm.widthPercent).not.toBe(standardLg.widthPercent);
  });

  it("shuffles into a distinct, invariant-valid mod: seed and resolves preset sizes", () => {
    const start = formatComposerSeed({ b: "b00", c: "c01", h: "h01", f: "f01", g: "g01" });
    let tick = 0;
    const next = shuffleComposerSeed(start, SILAN_COMPOSER_MANIFEST, () => {
      tick += 1;
      return (tick * 0.17) % 1;
    });
    expect(next).not.toBe(start);
    expect(parseComposerSeed(next, SILAN_COMPOSER_MANIFEST)).not.toBeNull();
    expect(resolvePresetAvatarRelativePath("qa", 24, SILAN_AVATARS_MANIFEST)).toBe("24/qa.webp");
    expect(resolvePresetAvatarRelativePath("qa", 58, SILAN_AVATARS_MANIFEST)).toBe("84/qa.webp");
  });
});
