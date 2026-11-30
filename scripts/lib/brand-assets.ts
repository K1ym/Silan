export const BRAND_ASSET_PATHS = {
  developmentIconComposerProject: "assets/silan/platform/dev/app-icon.icon",
  developmentIosIconPng: "assets/silan/platform/dev/ios-1024.png",
  developmentUniversalIconPng: "assets/silan/platform/dev/universal-1024.png",

  productionIconComposerProject: "assets/silan/platform/prod/app-icon.icon",
  productionIosIconPng: "assets/silan/platform/prod/ios-1024.png",
  productionMacIconPng: "assets/silan/platform/prod/macos-1024.png",
  productionLinuxIconPng: "assets/silan/platform/prod/universal-1024.png",
  productionWindowsIconIco: "assets/silan/platform/prod/windows.ico",
  productionWebFaviconIco: "assets/silan/platform/prod/web-favicon.ico",
  productionWebFavicon16Png: "assets/silan/platform/prod/web-favicon-16x16.png",
  productionWebFavicon32Png: "assets/silan/platform/prod/web-favicon-32x32.png",
  productionWebAppleTouchIconPng: "assets/silan/platform/prod/web-apple-touch-180.png",
  productionWebIcon192Png: "assets/silan/platform/prod/web-icon-192x192.png",
  productionWebIcon512Png: "assets/silan/platform/prod/web-icon-512x512.png",

  nightlyIconComposerProject: "assets/silan/platform/nightly/app-icon.icon",
  nightlyIosIconPng: "assets/silan/platform/nightly/ios-1024.png",
  nightlyMacIconPng: "assets/silan/platform/nightly/macos-1024.png",
  nightlyLinuxIconPng: "assets/silan/platform/nightly/universal-1024.png",
  nightlyWindowsIconIco: "assets/silan/platform/nightly/windows.ico",
  nightlyWebFaviconIco: "assets/silan/platform/nightly/web-favicon.ico",
  nightlyWebFavicon16Png: "assets/silan/platform/nightly/web-favicon-16x16.png",
  nightlyWebFavicon32Png: "assets/silan/platform/nightly/web-favicon-32x32.png",
  nightlyWebAppleTouchIconPng: "assets/silan/platform/nightly/web-apple-touch-180.png",
  nightlyWebIcon192Png: "assets/silan/platform/nightly/web-icon-192x192.png",
  nightlyWebIcon512Png: "assets/silan/platform/nightly/web-icon-512x512.png",

  developmentDesktopIconPng: "assets/silan/platform/dev/macos-1024.png",
  developmentWindowsIconIco: "assets/silan/platform/dev/windows.ico",
  developmentWebFaviconIco: "assets/silan/platform/dev/web-favicon.ico",
  developmentWebFavicon16Png: "assets/silan/platform/dev/web-favicon-16x16.png",
  developmentWebFavicon32Png: "assets/silan/platform/dev/web-favicon-32x32.png",
  developmentWebAppleTouchIconPng: "assets/silan/platform/dev/web-apple-touch-180.png",
  developmentWebIcon192Png: "assets/silan/platform/dev/web-icon-192x192.png",
  developmentWebIcon512Png: "assets/silan/platform/dev/web-icon-512x512.png",

  latestDmgBackgroundSvg: "assets/silan/platform/dmg-background-latest.svg",
  nightlyDmgBackgroundSvg: "assets/silan/platform/dmg-background-nightly.svg",
} as const;

export type WebAssetBrand = "development" | "nightly" | "production";

export const WEB_ASSET_CHANNELS = ["latest", "nightly"] as const;

export type WebAssetChannel = (typeof WEB_ASSET_CHANNELS)[number];

export function resolveWebAssetBrandForChannel(channel: WebAssetChannel): WebAssetBrand {
  return channel === "nightly" ? "nightly" : "production";
}

export function resolveDesktopDmgBackgroundRelativePath(channel: WebAssetChannel): string {
  return channel === "nightly"
    ? BRAND_ASSET_PATHS.nightlyDmgBackgroundSvg
    : BRAND_ASSET_PATHS.latestDmgBackgroundSvg;
}

export interface IconOverride {
  readonly sourceRelativePath: string;
  readonly targetRelativePath: string;
}

const WEB_ICON_TARGET_FILENAMES = {
  faviconIco: "favicon.ico",
  favicon16Png: "favicon-16x16.png",
  favicon32Png: "favicon-32x32.png",
  appleTouchIconPng: "apple-touch-icon.png",
  icon192Png: "icon-192x192.png",
  icon512Png: "icon-512x512.png",
} as const;

const WEB_ICON_SOURCE_PATHS_BY_BRAND = {
  development: {
    faviconIco: BRAND_ASSET_PATHS.developmentWebFaviconIco,
    favicon16Png: BRAND_ASSET_PATHS.developmentWebFavicon16Png,
    favicon32Png: BRAND_ASSET_PATHS.developmentWebFavicon32Png,
    appleTouchIconPng: BRAND_ASSET_PATHS.developmentWebAppleTouchIconPng,
    icon192Png: BRAND_ASSET_PATHS.developmentWebIcon192Png,
    icon512Png: BRAND_ASSET_PATHS.developmentWebIcon512Png,
  },
  nightly: {
    faviconIco: BRAND_ASSET_PATHS.nightlyWebFaviconIco,
    favicon16Png: BRAND_ASSET_PATHS.nightlyWebFavicon16Png,
    favicon32Png: BRAND_ASSET_PATHS.nightlyWebFavicon32Png,
    appleTouchIconPng: BRAND_ASSET_PATHS.nightlyWebAppleTouchIconPng,
    icon192Png: BRAND_ASSET_PATHS.nightlyWebIcon192Png,
    icon512Png: BRAND_ASSET_PATHS.nightlyWebIcon512Png,
  },
  production: {
    faviconIco: BRAND_ASSET_PATHS.productionWebFaviconIco,
    favicon16Png: BRAND_ASSET_PATHS.productionWebFavicon16Png,
    favicon32Png: BRAND_ASSET_PATHS.productionWebFavicon32Png,
    appleTouchIconPng: BRAND_ASSET_PATHS.productionWebAppleTouchIconPng,
    icon192Png: BRAND_ASSET_PATHS.productionWebIcon192Png,
    icon512Png: BRAND_ASSET_PATHS.productionWebIcon512Png,
  },
} as const satisfies Record<WebAssetBrand, Record<keyof typeof WEB_ICON_TARGET_FILENAMES, string>>;

export function resolveWebIconOverrides(
  brand: WebAssetBrand,
  targetDirectory: string,
): ReadonlyArray<IconOverride> {
  const sourcePaths = WEB_ICON_SOURCE_PATHS_BY_BRAND[brand];
  return [
    {
      sourceRelativePath: sourcePaths.faviconIco,
      targetRelativePath: `${targetDirectory}/${WEB_ICON_TARGET_FILENAMES.faviconIco}`,
    },
    {
      sourceRelativePath: sourcePaths.favicon16Png,
      targetRelativePath: `${targetDirectory}/${WEB_ICON_TARGET_FILENAMES.favicon16Png}`,
    },
    {
      sourceRelativePath: sourcePaths.favicon32Png,
      targetRelativePath: `${targetDirectory}/${WEB_ICON_TARGET_FILENAMES.favicon32Png}`,
    },
    {
      sourceRelativePath: sourcePaths.appleTouchIconPng,
      targetRelativePath: `${targetDirectory}/${WEB_ICON_TARGET_FILENAMES.appleTouchIconPng}`,
    },
    {
      sourceRelativePath: sourcePaths.icon192Png,
      targetRelativePath: `${targetDirectory}/${WEB_ICON_TARGET_FILENAMES.icon192Png}`,
    },
    {
      sourceRelativePath: sourcePaths.icon512Png,
      targetRelativePath: `${targetDirectory}/${WEB_ICON_TARGET_FILENAMES.icon512Png}`,
    },
  ];
}

export const DEVELOPMENT_ICON_OVERRIDES = resolveWebIconOverrides("development", "dist/client");

export const DEVELOPMENT_PUBLIC_ICON_OVERRIDES = resolveWebIconOverrides(
  "development",
  "apps/web/public",
);
