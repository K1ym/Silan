import gtConfig from "../../gt.config.json";

export const DEFAULT_LOCALE = gtConfig.defaultLocale;

// Silan 1 ships English and Simplified Chinese only. Keep the remaining locale catalogs in the
// repository without exposing them in Settings or matching them from browser/OS preferences.
const SHIPPED_LOCALES: ReadonlySet<string> = new Set([DEFAULT_LOCALE, "zh"]);

export const SUPPORTED_LOCALES: ReadonlyArray<string> = [
  DEFAULT_LOCALE,
  ...gtConfig.locales.filter((locale) => SHIPPED_LOCALES.has(locale)),
];
