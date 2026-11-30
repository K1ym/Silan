import type { ClerkProviderProps } from "@clerk/react";
import { msg } from "gt-react";
import { useEffect, useState, useSyncExternalStore } from "react";

import { m } from "../../i18n/messages";
import { getI18nSnapshot, subscribeI18n } from "../../i18n/runtime";

export type ClerkLocalizationResource = NonNullable<ClerkProviderProps["localization"]>;

const CLERK_SIGN_IN_TITLE = msg("Sign in to Silan");
const CLERK_SIGN_IN_SUBTITLE = msg("Sign in to reach your computers running Silan from anywhere.");

let zhCNCached: ClerkLocalizationResource | null = null;
let zhCNLoadPromise: Promise<ClerkLocalizationResource> | null = null;

export function isChineseClerkLocale(locale: string): boolean {
  return locale.toLowerCase().startsWith("zh");
}

/** Dynamically imports only Clerk's zh-CN bundle so other locales are never shipped. */
export function loadClerkZhCNLocalization(): Promise<ClerkLocalizationResource> {
  if (zhCNCached !== null) {
    return Promise.resolve(zhCNCached);
  }
  zhCNLoadPromise ??= import("@clerk/localizations/zh-CN").then((module) => {
    zhCNCached = module.zhCN;
    return module.zhCN;
  });
  return zhCNLoadPromise;
}

export function buildClerkLocalization(input: {
  readonly locale: string;
  readonly zhCNBase: ClerkLocalizationResource | null;
  readonly signInTitle: string;
  readonly signInSubtitle: string;
}): ClerkLocalizationResource {
  const { locale, zhCNBase, signInTitle, signInSubtitle } = input;
  if (isChineseClerkLocale(locale)) {
    const base = zhCNBase ?? { locale: "zh-CN" };
    return {
      ...base,
      signIn: {
        ...base.signIn,
        start: {
          ...base.signIn?.start,
          title: signInTitle,
          titleCombined: signInTitle,
          subtitle: signInSubtitle,
          subtitleCombined: signInSubtitle,
        },
      },
    };
  }

  return {
    locale: "en-US",
    signIn: {
      start: {
        title: signInTitle,
        titleCombined: signInTitle,
        subtitle: signInSubtitle,
        subtitleCombined: signInSubtitle,
      },
    },
  };
}

/**
 * Tracks Silan's active UI locale outside `<I18nProvider>` and resolves Clerk's localization.
 * Covers every Clerk surface mounted under BrowserManagedAuthShell and ElectronManagedAuthShell.
 */
export function useClerkLocalization(): ClerkLocalizationResource {
  const { locale } = useSyncExternalStore(subscribeI18n, getI18nSnapshot);
  const needsChinese = isChineseClerkLocale(locale);
  const [zhCNBase, setZhCNBase] = useState<ClerkLocalizationResource | null>(() => zhCNCached);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the lazy @clerk/localizations/zh-CN chunk on demand when the UI switches to Chinese
  useEffect(() => {
    if (!needsChinese || zhCNBase !== null) return;
    let active = true;
    void loadClerkZhCNLocalization().then(
      (resource) => {
        if (active) setZhCNBase(resource);
      },
      (error: unknown) => {
        console.warn("Could not load Clerk zh-CN localization.", error);
      },
    );
    return () => {
      active = false;
    };
  }, [needsChinese, zhCNBase]);

  return buildClerkLocalization({
    locale,
    zhCNBase,
    signInTitle: m(CLERK_SIGN_IN_TITLE),
    signInSubtitle: m(CLERK_SIGN_IN_SUBTITLE),
  });
}
