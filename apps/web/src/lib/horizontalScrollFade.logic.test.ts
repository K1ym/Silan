import { describe, expect, it } from "vite-plus/test";

import { resolveHorizontalScrollFade } from "./horizontalScrollFade.logic";

describe("resolveHorizontalScrollFade", () => {
  it("returns none when content fits or differs only by subpixel rounding", () => {
    expect(resolveHorizontalScrollFade({ scrollLeft: 0, clientWidth: 400, scrollWidth: 400 })).toBe(
      "none",
    );
    expect(
      resolveHorizontalScrollFade({ scrollLeft: 0, clientWidth: 400, scrollWidth: 400.8 }),
    ).toBe("none");
    expect(resolveHorizontalScrollFade({ scrollLeft: 0, clientWidth: 0, scrollWidth: 200 })).toBe(
      "none",
    );
  });

  it("derives right at start, both in middle, and left at end", () => {
    expect(resolveHorizontalScrollFade({ scrollLeft: 0, clientWidth: 300, scrollWidth: 700 })).toBe(
      "right",
    );
    expect(
      resolveHorizontalScrollFade({ scrollLeft: 120, clientWidth: 300, scrollWidth: 700 }),
    ).toBe("both");
    expect(
      resolveHorizontalScrollFade({ scrollLeft: 400, clientWidth: 300, scrollWidth: 700 }),
    ).toBe("left");
    expect(
      resolveHorizontalScrollFade({ scrollLeft: 399.5, clientWidth: 300, scrollWidth: 700 }),
    ).toBe("left");
  });

  it("handles negative scrollLeft offsets cleanly", () => {
    expect(
      resolveHorizontalScrollFade({ scrollLeft: -100, clientWidth: 300, scrollWidth: 700 }),
    ).toBe("both");
    expect(
      resolveHorizontalScrollFade({ scrollLeft: -400, clientWidth: 300, scrollWidth: 700 }),
    ).toBe("left");
  });
});
