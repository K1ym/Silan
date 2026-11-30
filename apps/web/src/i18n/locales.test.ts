import { resolveLocale, SYSTEM_LANGUAGE } from "@t3tools/client-runtime/locales";
import { initializeGT, msg } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import { DEFAULT_LOCALE, preferredUiLanguages, SUPPORTED_LOCALES } from "./locales";
import { m, setActiveLocale } from "./messages";

describe("web i18n locale support (Silan 1: en + zh)", () => {
  it("exposes only English and Simplified Chinese and falls back unsupported locales to English", () => {
    expect(SUPPORTED_LOCALES).toEqual(["en", "zh"]);
    expect(
      resolveLocale(SYSTEM_LANGUAGE, ["zh-CN", "en-US"], SUPPORTED_LOCALES, DEFAULT_LOCALE),
    ).toBe("zh");
    expect(
      resolveLocale(SYSTEM_LANGUAGE, ["zh-TW", "en-US"], SUPPORTED_LOCALES, DEFAULT_LOCALE),
    ).toBe("zh");
    expect(
      resolveLocale(SYSTEM_LANGUAGE, ["ja-JP", "de-DE"], SUPPORTED_LOCALES, DEFAULT_LOCALE),
    ).toBe("en");
    expect(resolveLocale("fr", ["fr-FR"], SUPPORTED_LOCALES, DEFAULT_LOCALE)).toBe("en");
  });

  it("prefers desktopBridge.getPreferredSystemLanguages over pinned navigator.languages", () => {
    const zhDesktop = preferredUiLanguages(
      { getPreferredSystemLanguages: () => ["zh-CN", "en-US"] },
      ["en-US"],
    );
    expect(resolveLocale(SYSTEM_LANGUAGE, zhDesktop, SUPPORTED_LOCALES, DEFAULT_LOCALE)).toBe("zh");

    const frDesktop = preferredUiLanguages({ getPreferredSystemLanguages: () => ["fr-FR"] }, [
      "zh-CN",
    ]);
    expect(resolveLocale(SYSTEM_LANGUAGE, frDesktop, SUPPORTED_LOCALES, DEFAULT_LOCALE)).toBe("en");

    const emptyDesktop = preferredUiLanguages({ getPreferredSystemLanguages: () => ["  "] }, [
      "zh-CN",
    ]);
    expect(resolveLocale(SYSTEM_LANGUAGE, emptyDesktop, SUPPORTED_LOCALES, DEFAULT_LOCALE)).toBe(
      "zh",
    );

    const webOnly = preferredUiLanguages(undefined, ["zh-TW"]);
    expect(resolveLocale(SYSTEM_LANGUAGE, webOnly, SUPPORTED_LOCALES, DEFAULT_LOCALE)).toBe("zh");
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
