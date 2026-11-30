import { describe, expect, it } from "vite-plus/test";

import { resolveLocale, resolveLocaleSelection, SYSTEM_LANGUAGE } from "./locales.ts";

const SILAN_SUPPORTED = ["en", "zh"] as const;

describe("resolveLocale", () => {
  it.each([
    {
      name: "zh-CN follows Simplified Chinese",
      language: SYSTEM_LANGUAGE,
      systemLocales: ["zh-CN", "en-US"],
      expected: "zh",
    },
    {
      name: "zh-Hans and zh-SG follow Simplified Chinese",
      language: SYSTEM_LANGUAGE,
      systemLocales: ["zh-Hans-SG"],
      expected: "zh",
    },
    {
      name: "zh-TW maps to zh when no Traditional catalog is shipped",
      language: SYSTEM_LANGUAGE,
      systemLocales: ["zh-TW", "en-US"],
      expected: "zh",
    },
    {
      name: "zh-HK and zh-Hant map to zh when no Traditional catalog is shipped",
      language: SYSTEM_LANGUAGE,
      systemLocales: ["zh-Hant-HK"],
      expected: "zh",
    },
    {
      name: "en-US follows English",
      language: SYSTEM_LANGUAGE,
      systemLocales: ["en-US"],
      expected: "en",
    },
    {
      name: "fr falls back to English",
      language: SYSTEM_LANGUAGE,
      systemLocales: ["fr", "fr-FR"],
      expected: "en",
    },
    {
      name: "empty system languages falls back to English",
      language: SYSTEM_LANGUAGE,
      systemLocales: [],
      expected: "en",
    },
    {
      name: "respects OS preference order",
      language: SYSTEM_LANGUAGE,
      systemLocales: ["fr-FR", "zh-CN", "en-US"],
      expected: "zh",
    },
    {
      name: "manual English overrides Chinese OS preference",
      language: "en",
      systemLocales: ["zh-CN"],
      expected: "en",
    },
    {
      name: "manual Chinese overrides English OS preference",
      language: "zh",
      systemLocales: ["en-US"],
      expected: "zh",
    },
    {
      name: "unsupported saved language falls back through system preferences",
      language: "fr",
      systemLocales: ["zh-CN"],
      expected: "zh",
    },
  ])("$name", ({ language, systemLocales, expected }) => {
    expect(resolveLocale(language, systemLocales, SILAN_SUPPORTED, "en")).toBe(expected);
  });

  it("prefers an exact Traditional Chinese catalog when supported includes one", () => {
    expect(resolveLocale(SYSTEM_LANGUAGE, ["zh-TW"], ["en", "zh", "zh-TW"], "en")).toBe("zh-TW");
  });

  it("preserves the matched regional tag as formattingLocale", () => {
    expect(resolveLocaleSelection(SYSTEM_LANGUAGE, ["zh_TW"], SILAN_SUPPORTED, "en")).toEqual({
      catalogLocale: "zh",
      formattingLocale: "zh-TW",
    });
  });
});
