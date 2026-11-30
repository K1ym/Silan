import type { DesktopBridge } from "@t3tools/contracts";

import gtConfig from "../../gt.config.json";

export const DEFAULT_LOCALE = gtConfig.defaultLocale;

// Silan 1 ships English and Simplified Chinese only. Keep the remaining locale catalogs in the
// repository without exposing them in Settings or matching them from browser/OS preferences.
const SHIPPED_LOCALES: ReadonlySet<string> = new Set([DEFAULT_LOCALE, "zh"]);

export const SUPPORTED_LOCALES: ReadonlyArray<string> = [
  DEFAULT_LOCALE,
  ...gtConfig.locales.filter((locale) => SHIPPED_LOCALES.has(locale)),
];

// Packaged desktop pins navigator.languages to en-US, so the OS language order leads.
// Never read getSystemLocale(): that is the regional/time locale, not the UI language.
export function preferredUiLanguages(
  bridge: Pick<DesktopBridge, "getPreferredSystemLanguages"> | undefined = typeof window !==
  "undefined"
    ? window.desktopBridge
    : undefined,
  navigatorLanguages: ReadonlyArray<string> = typeof navigator !== "undefined"
    ? navigator.languages
    : [],
): ReadonlyArray<string> {
  const system = (bridge?.getPreferredSystemLanguages?.() ?? [])
    .map((tag) => tag.trim())
    .filter((tag) => tag.length > 0);
  return system.length > 0 ? system : navigatorLanguages;
}
