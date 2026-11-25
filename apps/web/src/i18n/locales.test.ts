import { resolveLocale, SYSTEM_LANGUAGE } from "@t3tools/client-runtime/locales";
import { initializeGT, msg } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "./locales";
import { m, setActiveLocale } from "./messages";

describe("web i18n locale support (Silan 1: en + zh)", () => {
  it("exposes only English and Simplified Chinese and falls back unsupported locales to English", () => {
    expect(SUPPORTED_LOCALES).toEqual(["en", "zh"]);
    expect(
      resolveLocale(SYSTEM_LANGUAGE, ["zh-CN", "en-US"], SUPPORTED_LOCALES, DEFAULT_LOCALE),
    ).toBe("zh");
    expect(
      resolveLocale(SYSTEM_LANGUAGE, ["ja-JP", "de-DE"], SUPPORTED_LOCALES, DEFAULT_LOCALE),
    ).toBe("en");
    expect(resolveLocale("fr", ["fr-FR"], SUPPORTED_LOCALES, DEFAULT_LOCALE)).toBe("en");
  });

  it("falls back to English source text when a key is missing in the active catalog", () => {
    initializeGT({
      defaultLocale: DEFAULT_LOCALE,
      locales: [...SUPPORTED_LOCALES],
      loadTranslations: async () => ({}),
    });
    setActiveLocale("zh");
    try {
      const untranslated = msg("Untranslated Silan fallback copy");
      expect(m(untranslated)).toBe("Untranslated Silan fallback copy");
    } finally {
      setActiveLocale(DEFAULT_LOCALE);
    }
  });
});
