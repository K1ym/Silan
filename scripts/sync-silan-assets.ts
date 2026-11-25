#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { SILAN_BOT_AVATAR_IDS, SILAN_BOT_POOL_AVATAR_IDS } from "@t3tools/contracts/silan/bots";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";

import { BRAND_ASSET_PATHS, DEVELOPMENT_PUBLIC_ICON_OVERRIDES } from "./lib/brand-assets.ts";

const SILAN_THEME_RELATIVE_PATH = "assets/silan/color/silan-theme.json";
const SILAN_COLOR_TOKENS_RELATIVE_PATH = "assets/silan/color/tokens.css";
const SILAN_FLOWER_SVG_RELATIVE_PATH = "assets/silan/graphics/flower-line.svg";
const SILAN_AVATARS_DIR_RELATIVE_PATH = "assets/silan/avatars";
const SILAN_AVATARS_MANIFEST_RELATIVE_PATH = "assets/silan/avatars/manifest.json";
const SILAN_COMPOSER_DIR_RELATIVE_PATH = "assets/silan/avatar-composer";
const SILAN_COMPOSER_MANIFEST_RELATIVE_PATH = "assets/silan/avatar-composer/manifest.json";
const SILAN_EMPTY_DIR_RELATIVE_PATH = "assets/silan/empty";
const SILAN_EMPTY_MANIFEST_RELATIVE_PATH = "assets/silan/empty/manifest.json";
const WEB_INDEX_HTML_RELATIVE_PATH = "apps/web/index.html";
const WEB_MANIFEST_RELATIVE_PATH = "apps/web/public/manifest.webmanifest";
const SILAN_HEADER_RELATIVE_PATH = "packages/client-runtime/src/state/silanHeader.ts";
const SILAN_WEB_APP_NAME = "Silan";

const SilanThemeRoleColors = Schema.Struct({
  canvas: Schema.NonEmptyString,
  text: Schema.NonEmptyString,
  accent: Schema.NonEmptyString,
});

const SilanThemeSurfaceColors = Schema.Struct({
  tray: Schema.NonEmptyString,
  trayHover: Schema.NonEmptyString,
  trayActive: Schema.NonEmptyString,
  sidePanel: Schema.NonEmptyString,
  paper: Schema.NonEmptyString,
  mistSurface: Schema.NonEmptyString,
});

const SilanThemeDocument = Schema.Struct({
  appearance: Schema.Literals(["light", "dark"]),
  colors: SilanThemeRoleColors,
  variants: Schema.Struct({
    dark: SilanThemeRoleColors,
  }),
  surfaces: Schema.optionalKey(
    Schema.Struct({
      light: SilanThemeSurfaceColors,
      dark: SilanThemeSurfaceColors,
    }),
  ),
});
const decodeSilanThemeDocument = Schema.decodeUnknownEffect(
  Schema.fromJsonString(SilanThemeDocument),
);

const WebAppManifestIcon = Schema.Struct({
  src: Schema.NonEmptyString,
  sizes: Schema.NonEmptyString,
  type: Schema.NonEmptyString,
  purpose: Schema.optionalKey(Schema.NonEmptyString),
});

const WebAppManifest = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  short_name: Schema.NonEmptyString,
  start_url: Schema.NonEmptyString,
  scope: Schema.NonEmptyString,
  display: Schema.NonEmptyString,
  background_color: Schema.NonEmptyString,
  theme_color: Schema.NonEmptyString,
  icons: Schema.Array(WebAppManifestIcon),
});
const decodeWebAppManifest = Schema.decodeUnknownEffect(Schema.fromJsonString(WebAppManifest));

const AvatarsManifestEntry = Schema.Struct({
  id: Schema.NonEmptyString,
  kind: Schema.Literals(["builtin", "pool"]),
  sm: Schema.NonEmptyString,
  lg: Schema.NonEmptyString,
});

const AvatarsManifest = Schema.Struct({
  version: Schema.Int,
  avatars: Schema.Array(AvatarsManifestEntry),
});
const decodeAvatarsManifest = Schema.decodeUnknownEffect(Schema.fromJsonString(AvatarsManifest));

const ComposerSlotId = Schema.Literals(["b", "c", "f", "h", "g"]);
type ComposerSlotId = typeof ComposerSlotId.Type;

const ComposerCatalogItem = Schema.Struct({
  id: Schema.NonEmptyString,
});

const ComposerZOrderLayer = Schema.Struct({
  z: Schema.Int,
  slot: ComposerSlotId,
  sprite: Schema.NonEmptyString,
  when: Schema.NonEmptyString,
});

const ComposerPreset = Schema.Struct({
  id: Schema.NonEmptyString,
  seed: Schema.NonEmptyString,
});

const AvatarComposerManifest = Schema.Struct({
  version: Schema.Int,
  seedRegex: Schema.NonEmptyString,
  spriteDir: Schema.NonEmptyString,
  spriteCount: Schema.Int,
  zOrder: Schema.Array(ComposerZOrderLayer),
  catalog: Schema.Struct({
    b: Schema.Array(ComposerCatalogItem),
    c: Schema.Array(ComposerCatalogItem),
    f: Schema.Array(ComposerCatalogItem),
    h: Schema.Array(ComposerCatalogItem),
    g: Schema.Array(ComposerCatalogItem),
  }),
  presets: Schema.Array(ComposerPreset),
});
type AvatarComposerManifest = typeof AvatarComposerManifest.Type;

const decodeAvatarComposerManifest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(AvatarComposerManifest),
);

const EmptyStateManifestItem = Schema.Struct({
  id: Schema.NonEmptyString,
  file: Schema.NonEmptyString,
});

const EmptyStateManifest = Schema.Struct({
  version: Schema.Int,
  stylesheet: Schema.NonEmptyString,
  items: Schema.Array(EmptyStateManifestItem),
});
const decodeEmptyStateManifest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(EmptyStateManifest),
);

export class SilanAssetsSyncError extends Schema.TaggedError<
  SilanAssetsSyncError,
  { readonly brand: unique symbol }
>()("SilanAssetsSyncError", {
  reason: Schema.Literals([
    "file-system",
    "invalid-source",
    "meta-asset-integrity",
    "stale-derived-assets",
  ]),
  details: Schema.Array(Schema.String),
}) {
  override get message(): string {
    const header =
      this.reason === "stale-derived-assets"
        ? "Derived Silan assets are out of sync (run `vp run silan:assets:sync`):"
        : `Silan asset validation failed (${this.reason}):`;
    return `${header}\n${this.details.map((detail) => `- ${detail}`).join("\n")}`;
  }
}

export interface SilanAssetsSyncOptions {
  readonly checkOnly: boolean;
  readonly repositoryRoot?: string;
  readonly expectedBotAvatarIds?: ReadonlyArray<string>;
  readonly expectedBotPoolAvatarIds?: ReadonlyArray<string>;
  readonly brandAssetRelativePaths?: ReadonlyArray<string>;
}

export interface SilanAssetsSyncResult {
  readonly updatedPaths: ReadonlyArray<string>;
}

interface NormalizedBootTheme {
  readonly appearance: "light" | "dark";
  readonly light: {
    readonly canvas: string;
    readonly text: string;
    readonly accent: string;
  };
  readonly dark: {
    readonly canvas: string;
    readonly text: string;
    readonly accent: string;
  };
}

const normalizeColor = (value: string): string => value.trim().toLowerCase();

const posixDirname = (relativePath: string): string => {
  const separatorIndex = relativePath.lastIndexOf("/");
  return separatorIndex === -1 ? "." : relativePath.slice(0, separatorIndex);
};

function renderSyncedManifestText(
  manifest: typeof WebAppManifest.Type,
  canvasColor: string,
): string {
  return `${JSON.stringify(
    {
      id: manifest.id,
      name: SILAN_WEB_APP_NAME,
      short_name: SILAN_WEB_APP_NAME,
      start_url: manifest.start_url,
      scope: manifest.scope,
      display: manifest.display,
      background_color: canvasColor,
      theme_color: canvasColor,
      icons: manifest.icons.map((icon) => ({
        src: icon.src,
        sizes: icon.sizes,
        type: icon.type,
        ...(icon.purpose === undefined ? {} : { purpose: icon.purpose }),
      })),
    },
    null,
    2,
  )}\n`;
}

const replaceRequired = (
  source: string,
  pattern: RegExp,
  replacer: string | ((substring: string, ...args: Array<string>) => string),
  label: string,
  issues: Array<string>,
): string => {
  if (!pattern.test(source)) {
    issues.push(`${WEB_INDEX_HTML_RELATIVE_PATH}: missing expected ${label}`);
    return source;
  }
  return typeof replacer === "string"
    ? source.replace(pattern, replacer)
    : source.replace(pattern, replacer);
};

export function renderSyncedIndexHtml(
  indexHtml: string,
  theme: NormalizedBootTheme,
): { readonly html: string; readonly issues: ReadonlyArray<string> } {
  const issues: string[] = [];
  let next = indexHtml;

  next = replaceRequired(
    next,
    /(<meta\s+name="theme-color"\s+content=")([^"]+)("\s*\/>)/,
    `$1${theme.dark.canvas}$3`,
    'meta[name="theme-color"]',
    issues,
  );
  next = replaceRequired(
    next,
    /(const LIGHT_BACKGROUND = ")([^"]+)(";)/,
    `$1${theme.light.canvas}$3`,
    "LIGHT_BACKGROUND",
    issues,
  );
  next = replaceRequired(
    next,
    /(const DARK_BACKGROUND = ")([^"]+)(";)/,
    `$1${theme.dark.canvas}$3`,
    "DARK_BACKGROUND",
    issues,
  );
  next = replaceRequired(
    next,
    /([ \t]*)const SPLASH_COLORS = \{\s*light:\s*\{\s*background:\s*"[^"]+",\s*foreground:\s*"[^"]+",\s*accent:\s*"[^"]+",?\s*\},\s*dark:\s*\{\s*background:\s*"[^"]+",\s*foreground:\s*"[^"]+",\s*accent:\s*"[^"]+",?\s*\},?\s*\};/,
    (_match, indent = "") =>
      [
        `${indent}const SPLASH_COLORS = {`,
        `${indent}  light: {`,
        `${indent}    background: "${theme.light.canvas}",`,
        `${indent}    foreground: "${theme.light.text}",`,
        `${indent}    accent: "${theme.light.accent}",`,
        `${indent}  },`,
        `${indent}  dark: {`,
        `${indent}    background: "${theme.dark.canvas}",`,
        `${indent}    foreground: "${theme.dark.text}",`,
        `${indent}    accent: "${theme.dark.accent}",`,
        `${indent}  },`,
        `${indent}};`,
      ].join("\n"),
    "SPLASH_COLORS",
    issues,
  );
  next = replaceRequired(
    next,
    /(\bbody\s*\{\s*background:\s*)([^;]+)(;\s*color:\s*)([^;]+)(;)/,
    `$1${theme.light.canvas}$3${theme.light.text}$5`,
    "body boot colors",
    issues,
  );
  next = replaceRequired(
    next,
    /(html\.dark\s+body\s*\{\s*background:\s*)([^;]+)(;\s*color:\s*)([^;]+)(;)/,
    `$1${theme.dark.canvas}$3${theme.dark.text}$5`,
    "html.dark body boot colors",
    issues,
  );
  next = replaceRequired(
    next,
    /(#boot-error\s*\{\s*--boot-error-fg:\s*)([^;]+)(;\s*--boot-error-bg:\s*)([^;]+)(;)/,
    `$1${theme.light.text}$3${theme.light.canvas}$5`,
    "#boot-error colors",
    issues,
  );
  next = replaceRequired(
    next,
    /(html\.dark\s+#boot-error\s*\{\s*--boot-error-fg:\s*)([^;]+)(;\s*--boot-error-bg:\s*)([^;]+)(;)/,
    `$1${theme.dark.text}$3${theme.dark.canvas}$5`,
    "html.dark #boot-error colors",
    issues,
  );

  return { html: next, issues };
}

export function extractSingleSvgPathD(svgSource: string): {
  readonly pathD: string | null;
  readonly issues: ReadonlyArray<string>;
} {
  const issues: string[] = [];
  if (/<(?:circle|rect|polygon|polyline|ellipse|line)\b/i.test(svgSource)) {
    issues.push(
      `${SILAN_FLOWER_SVG_RELATIVE_PATH}: contains non-<path> geometry that SILAN_FLOWER_PATH cannot represent`,
    );
  }
  const pathTags = [...svgSource.matchAll(/<path\b([^>]*)>/gi)];
  if (pathTags.length !== 1) {
    issues.push(
      `${SILAN_FLOWER_SVG_RELATIVE_PATH}: expected exactly 1 <path> element, found ${pathTags.length}`,
    );
    return { pathD: null, issues };
  }
  const attributes = pathTags[0]?.[1] ?? "";
  const dMatch = attributes.match(/\bd="([^"]+)"/);
  const pathD = dMatch?.[1]?.trim() ?? "";
  if (!pathD) {
    issues.push(`${SILAN_FLOWER_SVG_RELATIVE_PATH}: <path> is missing a non-empty d attribute`);
    return { pathD: null, issues };
  }
  return { pathD, issues };
}

const SILAN_FLOWER_PATH_DECLARATION = /export const SILAN_FLOWER_PATH\s*=\s*"([^"]+)";/;

export function syncSilanFlowerPathSource(
  headerSource: string,
  expectedPathD: string,
): {
  readonly nextSource: string;
  readonly changed: boolean;
  readonly issues: ReadonlyArray<string>;
} {
  const match = headerSource.match(SILAN_FLOWER_PATH_DECLARATION);
  if (!match || match[1] === undefined) {
    return {
      nextSource: headerSource,
      changed: false,
      issues: [`${SILAN_HEADER_RELATIVE_PATH}: missing SILAN_FLOWER_PATH string constant`],
    };
  }
  if (match[1] === expectedPathD) {
    return { nextSource: headerSource, changed: false, issues: [] };
  }
  const literal = JSON.stringify(expectedPathD);
  const singleLine = `export const SILAN_FLOWER_PATH = ${literal};`;
  const replacement =
    singleLine.length > 100 ? `export const SILAN_FLOWER_PATH =\n  ${literal};` : singleLine;
  return {
    nextSource: headerSource.replace(SILAN_FLOWER_PATH_DECLARATION, replacement),
    changed: true,
    issues: [],
  };
}

function compareIdSets(
  label: string,
  actualIds: ReadonlyArray<string>,
  expectedIds: ReadonlyArray<string>,
  issues: Array<string>,
) {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const id of actualIds) {
    if (seen.has(id)) duplicates.add(id);
    seen.add(id);
  }
  if (duplicates.size > 0) {
    issues.push(`${label}: duplicate IDs (${[...duplicates].sort().join(", ")})`);
  }
  const expectedSet = new Set(expectedIds);
  const missing = expectedIds.filter((id) => !seen.has(id));
  const extra = [...seen].filter((id) => !expectedSet.has(id));
  if (missing.length > 0) {
    issues.push(`${label}: missing IDs (${missing.join(", ")})`);
  }
  if (extra.length > 0) {
    issues.push(`${label}: unexpected IDs (${extra.join(", ")})`);
  }
}

const COMPOSER_SLOTS: ReadonlyArray<ComposerSlotId> = ["b", "c", "f", "h", "g"];

function expandComposerSprites(manifest: AvatarComposerManifest): {
  readonly sprites: ReadonlySet<string>;
  readonly issues: ReadonlyArray<string>;
} {
  const issues: string[] = [];
  const catalogIds: Record<ComposerSlotId, Set<string>> = {
    b: new Set(manifest.catalog.b.map((item) => item.id)),
    c: new Set(manifest.catalog.c.map((item) => item.id)),
    f: new Set(manifest.catalog.f.map((item) => item.id)),
    h: new Set(manifest.catalog.h.map((item) => item.id)),
    g: new Set(manifest.catalog.g.map((item) => item.id)),
  };
  for (const slot of COMPOSER_SLOTS) {
    if (catalogIds[slot].size !== manifest.catalog[slot].length) {
      issues.push(
        `${SILAN_COMPOSER_MANIFEST_RELATIVE_PATH}: duplicate catalog IDs in slot '${slot}'`,
      );
    }
  }

  const sprites = new Set<string>();
  for (const layer of manifest.zOrder) {
    if (!layer.sprite.endsWith(".webp")) {
      issues.push(
        `${SILAN_COMPOSER_MANIFEST_RELATIVE_PATH}: z=${layer.z} sprite '${layer.sprite}' must be .webp`,
      );
    }
    const clauses =
      layer.when.trim() === "always"
        ? []
        : layer.when.split(/\s*&&\s*/).map((rawClause) => rawClause.trim());
    const parsedClauses: Array<{
      readonly slot: ComposerSlotId;
      readonly operator: "===" | "!==";
      readonly value: string;
    }> = [];

    let clauseInvalid = false;
    for (const clause of clauses) {
      const match = clause.match(/^(b|c|f|h|g)\s*(===|!==)\s*'([^']+)'$/);
      if (!match) {
        issues.push(
          `${SILAN_COMPOSER_MANIFEST_RELATIVE_PATH}: unsupported z=${layer.z} when clause '${clause}'`,
        );
        clauseInvalid = true;
        continue;
      }
      const slot = match[1] as ComposerSlotId;
      const operator = match[2] as "===" | "!==";
      const value = match[3]!;
      if (!catalogIds[slot].has(value)) {
        issues.push(
          `${SILAN_COMPOSER_MANIFEST_RELATIVE_PATH}: z=${layer.z} references unknown ${slot} ID '${value}'`,
        );
        clauseInvalid = true;
        continue;
      }
      parsedClauses.push({ slot, operator, value });
    }
    if (clauseInvalid) continue;

    for (const clause of parsedClauses) {
      if (clause.slot === layer.slot) continue;
      const satisfied = manifest.catalog[clause.slot].some((item) =>
        clause.operator === "===" ? item.id === clause.value : item.id !== clause.value,
      );
      if (!satisfied) {
        issues.push(
          `${SILAN_COMPOSER_MANIFEST_RELATIVE_PATH}: z=${layer.z} cross-slot condition '${clause.slot} ${clause.operator} ${clause.value}' is unsatisfiable`,
        );
      }
    }

    const matchingSlotItems = manifest.catalog[layer.slot].filter((item) =>
      parsedClauses
        .filter((clause) => clause.slot === layer.slot)
        .every((clause) =>
          clause.operator === "===" ? item.id === clause.value : item.id !== clause.value,
        ),
    );
    if (matchingSlotItems.length === 0) {
      issues.push(
        `${SILAN_COMPOSER_MANIFEST_RELATIVE_PATH}: z=${layer.z} matched 0 catalog items in slot '${layer.slot}'`,
      );
      continue;
    }

    const placeholder = `{${layer.slot}}`;
    if (layer.sprite.includes(placeholder)) {
      for (const item of matchingSlotItems) {
        sprites.add(layer.sprite.replaceAll(placeholder, item.id));
      }
    } else {
      sprites.add(layer.sprite);
    }
  }

  if (sprites.size !== manifest.spriteCount) {
    issues.push(
      `${SILAN_COMPOSER_MANIFEST_RELATIVE_PATH}: spriteCount=${manifest.spriteCount} does not match expanded zOrder sprite count (${sprites.size})`,
    );
  }

  let seedPattern: RegExp | null = null;
  try {
    seedPattern = new RegExp(manifest.seedRegex);
  } catch {
    issues.push(
      `${SILAN_COMPOSER_MANIFEST_RELATIVE_PATH}: invalid seedRegex '${manifest.seedRegex}'`,
    );
  }
  if (seedPattern) {
    for (const preset of manifest.presets) {
      const seedMatch = preset.seed.match(seedPattern);
      if (!seedMatch) {
        issues.push(
          `${SILAN_COMPOSER_MANIFEST_RELATIVE_PATH}: preset '${preset.id}' seed '${preset.seed}' violates seedRegex`,
        );
        continue;
      }
      const [bId, cId, hId, fId, gId] = seedMatch.slice(1);
      const pairs: ReadonlyArray<readonly [ComposerSlotId, string | undefined]> = [
        ["b", bId],
        ["c", cId],
        ["h", hId],
        ["f", fId],
        ["g", gId],
      ];
      for (const [slot, slotId] of pairs) {
        if (!slotId || !catalogIds[slot].has(slotId)) {
          issues.push(
            `${SILAN_COMPOSER_MANIFEST_RELATIVE_PATH}: preset '${preset.id}' references unknown ${slot} ID '${slotId ?? ""}'`,
          );
        }
      }
    }
  }

  return { sprites, issues };
}

const readTextFile = Effect.fn("silanAssets.readTextFile")(function* (filePath: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(filePath).pipe(
    Effect.mapError(
      (cause) =>
        new SilanAssetsSyncError({
          reason: "file-system",
          details: [`Failed to read ${filePath}: ${cause.message}`],
        }),
    ),
  );
});

const readBinaryFile = Effect.fn("silanAssets.readBinaryFile")(function* (filePath: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFile(filePath).pipe(
    Effect.map((bytes) => Buffer.from(bytes)),
    Effect.mapError(
      (cause) =>
        new SilanAssetsSyncError({
          reason: "file-system",
          details: [`Failed to read ${filePath}: ${cause.message}`],
        }),
    ),
  );
});

const writeBytesAtomically = Effect.fn("silanAssets.writeBytesAtomically")(function* (
  targetPath: string,
  contents: Uint8Array,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.dirname(targetPath);
  yield* fs.makeDirectory(directory, { recursive: true }).pipe(
    Effect.mapError(
      (cause) =>
        new SilanAssetsSyncError({
          reason: "file-system",
          details: [`Failed to create directory ${directory}: ${cause.message}`],
        }),
    ),
  );
  const tempPath = yield* fs
    .makeTempFileScoped({
      directory,
      prefix: ".silan-asset-sync-",
      suffix: ".tmp",
    })
    .pipe(
      Effect.mapError(
        (cause) =>
          new SilanAssetsSyncError({
            reason: "file-system",
            details: [`Failed to allocate temp file in ${directory}: ${cause.message}`],
          }),
      ),
    );
  yield* fs.writeFile(tempPath, contents).pipe(
    Effect.mapError(
      (cause) =>
        new SilanAssetsSyncError({
          reason: "file-system",
          details: [`Failed to write ${tempPath}: ${cause.message}`],
        }),
    ),
  );
  yield* fs.rename(tempPath, targetPath).pipe(
    Effect.mapError(
      (cause) =>
        new SilanAssetsSyncError({
          reason: "file-system",
          details: [`Failed to replace ${targetPath}: ${cause.message}`],
        }),
    ),
  );
});

const verifyNonEmptyFile = Effect.fn("silanAssets.verifyNonEmptyFile")(function* (
  absolutePath: string,
  displayPath: string,
  issues: Array<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const info = yield* Effect.option(fs.stat(absolutePath));
  if (Option.isNone(info) || info.value.type !== "File") {
    issues.push(`${displayPath}: missing file on disk`);
    return;
  }
  if (Number(info.value.size) <= 0) {
    issues.push(`${displayPath}: file is empty (0 bytes)`);
  }
});

const validateMetaAssets = Effect.fn("silanAssets.validateMetaAssets")(function* (
  repoRoot: string,
  options: SilanAssetsSyncOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const expectedAvatarIds = options.expectedBotAvatarIds ?? SILAN_BOT_AVATAR_IDS;
  const expectedPoolAvatarIds = options.expectedBotPoolAvatarIds ?? SILAN_BOT_POOL_AVATAR_IDS;
  const brandPaths = options.brandAssetRelativePaths ?? Object.values(BRAND_ASSET_PATHS);
  const issues: string[] = [];

  for (const relativePath of new Set(brandPaths)) {
    const exists = yield* fs
      .exists(path.join(repoRoot, relativePath))
      .pipe(Effect.orElseSucceed(() => false));
    if (!exists) {
      issues.push(`scripts/lib/brand-assets.ts: missing source path '${relativePath}'`);
    }
  }

  const avatarsRaw = yield* readTextFile(path.join(repoRoot, SILAN_AVATARS_MANIFEST_RELATIVE_PATH));
  const avatarsManifest = yield* decodeAvatarsManifest(avatarsRaw).pipe(
    Effect.mapError(
      (cause) =>
        new SilanAssetsSyncError({
          reason: "invalid-source",
          details: [`${SILAN_AVATARS_MANIFEST_RELATIVE_PATH}: ${cause.message}`],
        }),
    ),
  );

  compareIdSets(
    `${SILAN_AVATARS_MANIFEST_RELATIVE_PATH} vs SILAN_BOT_AVATAR_IDS`,
    avatarsManifest.avatars.map((avatar) => avatar.id),
    expectedAvatarIds,
    issues,
  );
  compareIdSets(
    `${SILAN_AVATARS_MANIFEST_RELATIVE_PATH} (pool) vs SILAN_BOT_POOL_AVATAR_IDS`,
    avatarsManifest.avatars.filter((avatar) => avatar.kind === "pool").map((avatar) => avatar.id),
    expectedPoolAvatarIds,
    issues,
  );

  const referencedAvatarWebps = new Set<string>();
  const avatarSubdirs = new Set<string>();
  for (const avatar of avatarsManifest.avatars) {
    for (const [field, relRef] of [
      ["sm", avatar.sm],
      ["lg", avatar.lg],
    ] as const) {
      if (!relRef.endsWith(".webp")) {
        issues.push(
          `${SILAN_AVATARS_MANIFEST_RELATIVE_PATH}: avatar '${avatar.id}' ${field} '${relRef}' must be .webp`,
        );
      }
      referencedAvatarWebps.add(relRef);
      avatarSubdirs.add(posixDirname(relRef));
      yield* verifyNonEmptyFile(
        path.join(repoRoot, SILAN_AVATARS_DIR_RELATIVE_PATH, relRef),
        `${SILAN_AVATARS_DIR_RELATIVE_PATH}/${relRef}`,
        issues,
      );
    }
  }
  for (const subdir of avatarSubdirs) {
    const dirPath = path.join(repoRoot, SILAN_AVATARS_DIR_RELATIVE_PATH, subdir);
    const entries = yield* fs.readDirectory(dirPath).pipe(Effect.orElseSucceed(() => []));
    for (const entry of entries) {
      if (!entry.endsWith(".webp")) continue;
      const relRef = subdir === "." ? entry : `${subdir}/${entry}`;
      if (!referencedAvatarWebps.has(relRef)) {
        issues.push(
          `${SILAN_AVATARS_DIR_RELATIVE_PATH}/${relRef}: unreferenced .webp file not listed in manifest.json`,
        );
      }
    }
  }

  const composerRaw = yield* readTextFile(
    path.join(repoRoot, SILAN_COMPOSER_MANIFEST_RELATIVE_PATH),
  );
  const composerManifest = yield* decodeAvatarComposerManifest(composerRaw).pipe(
    Effect.mapError(
      (cause) =>
        new SilanAssetsSyncError({
          reason: "invalid-source",
          details: [`${SILAN_COMPOSER_MANIFEST_RELATIVE_PATH}: ${cause.message}`],
        }),
    ),
  );

  compareIdSets(
    `${SILAN_COMPOSER_MANIFEST_RELATIVE_PATH} (presets) vs SILAN_BOT_AVATAR_IDS`,
    composerManifest.presets.map((preset) => preset.id),
    expectedAvatarIds,
    issues,
  );

  const expanded = expandComposerSprites(composerManifest);
  issues.push(...expanded.issues);
  const spriteDirPath = path.join(
    repoRoot,
    SILAN_COMPOSER_DIR_RELATIVE_PATH,
    composerManifest.spriteDir,
  );
  for (const sprite of [...expanded.sprites].sort()) {
    yield* verifyNonEmptyFile(
      path.join(spriteDirPath, sprite),
      `${SILAN_COMPOSER_DIR_RELATIVE_PATH}/${composerManifest.spriteDir}/${sprite}`,
      issues,
    );
  }
  const spriteDirEntries = yield* fs
    .readDirectory(spriteDirPath)
    .pipe(Effect.orElseSucceed(() => []));
  for (const entry of spriteDirEntries) {
    if (!entry.endsWith(".webp")) continue;
    if (!expanded.sprites.has(entry)) {
      issues.push(
        `${SILAN_COMPOSER_DIR_RELATIVE_PATH}/${composerManifest.spriteDir}/${entry}: unreferenced .webp sprite`,
      );
    }
  }

  const emptyManifestPath = path.join(repoRoot, SILAN_EMPTY_MANIFEST_RELATIVE_PATH);
  const emptyRaw = yield* readTextFile(emptyManifestPath);
  const emptyManifest = yield* decodeEmptyStateManifest(emptyRaw).pipe(
    Effect.mapError(
      (cause) =>
        new SilanAssetsSyncError({
          reason: "invalid-source",
          details: [`${SILAN_EMPTY_MANIFEST_RELATIVE_PATH}: ${cause.message}`],
        }),
    ),
  );
  yield* verifyNonEmptyFile(
    path.join(repoRoot, SILAN_EMPTY_DIR_RELATIVE_PATH, emptyManifest.stylesheet),
    `${SILAN_EMPTY_DIR_RELATIVE_PATH}/${emptyManifest.stylesheet}`,
    issues,
  );
  const emptyIds = new Set<string>();
  const referencedEmptySvgs = new Set<string>();
  for (const item of emptyManifest.items) {
    if (emptyIds.has(item.id)) {
      issues.push(`${SILAN_EMPTY_MANIFEST_RELATIVE_PATH}: duplicate item ID '${item.id}'`);
    }
    emptyIds.add(item.id);
    if (!item.file.endsWith(".svg")) {
      issues.push(
        `${SILAN_EMPTY_MANIFEST_RELATIVE_PATH}: item '${item.id}' file '${item.file}' must be .svg`,
      );
    }
    referencedEmptySvgs.add(item.file);
    yield* verifyNonEmptyFile(
      path.join(repoRoot, SILAN_EMPTY_DIR_RELATIVE_PATH, item.file),
      `${SILAN_EMPTY_DIR_RELATIVE_PATH}/${item.file}`,
      issues,
    );
  }
  const emptyDirEntries = yield* fs
    .readDirectory(path.join(repoRoot, SILAN_EMPTY_DIR_RELATIVE_PATH))
    .pipe(Effect.orElseSucceed(() => []));
  for (const entry of emptyDirEntries) {
    if (!entry.endsWith(".svg")) continue;
    if (!referencedEmptySvgs.has(entry)) {
      issues.push(
        `${SILAN_EMPTY_DIR_RELATIVE_PATH}/${entry}: unreferenced .svg file not listed in manifest.json`,
      );
    }
  }

  if (issues.length > 0) {
    return yield* new SilanAssetsSyncError({
      reason: "meta-asset-integrity",
      details: issues,
    });
  }
});

export const syncSilanAssets = Effect.fn("syncSilanAssets")(function* (
  options: SilanAssetsSyncOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repoRoot =
    options.repositoryRoot ?? (yield* path.fromFileUrl(new URL("..", import.meta.url)));

  yield* validateMetaAssets(repoRoot, options);

  const pendingWrites: Array<{ readonly relativePath: string; readonly contents: Uint8Array }> = [];

  for (const override of DEVELOPMENT_PUBLIC_ICON_OVERRIDES) {
    const sourceBytes = yield* readBinaryFile(path.join(repoRoot, override.sourceRelativePath));
    const targetPath = path.join(repoRoot, override.targetRelativePath);
    const targetExists = yield* fs.exists(targetPath).pipe(Effect.orElseSucceed(() => false));
    const currentBytes = targetExists ? yield* readBinaryFile(targetPath) : null;
    if (!currentBytes || !currentBytes.equals(sourceBytes)) {
      pendingWrites.push({
        relativePath: override.targetRelativePath,
        contents: sourceBytes,
      });
    }
  }

  const themeRaw = yield* readTextFile(path.join(repoRoot, SILAN_THEME_RELATIVE_PATH));
  const themeDoc = yield* decodeSilanThemeDocument(themeRaw).pipe(
    Effect.mapError(
      (cause) =>
        new SilanAssetsSyncError({
          reason: "invalid-source",
          details: [`${SILAN_THEME_RELATIVE_PATH}: ${cause.message}`],
        }),
    ),
  );
  const bootTheme: NormalizedBootTheme = {
    appearance: themeDoc.appearance,
    light: {
      canvas: normalizeColor(themeDoc.colors.canvas),
      text: normalizeColor(themeDoc.colors.text),
      accent: normalizeColor(themeDoc.colors.accent),
    },
    dark: {
      canvas: normalizeColor(themeDoc.variants.dark.canvas),
      text: normalizeColor(themeDoc.variants.dark.text),
      accent: normalizeColor(themeDoc.variants.dark.accent),
    },
  };
  const primaryPalette = bootTheme.appearance === "dark" ? bootTheme.dark : bootTheme.light;

  if (themeDoc.surfaces) {
    const colorTokensPath = path.join(repoRoot, SILAN_COLOR_TOKENS_RELATIVE_PATH);
    const colorTokensExists = yield* fs
      .exists(colorTokensPath)
      .pipe(Effect.orElseSucceed(() => false));
    if (colorTokensExists) {
      const currentColorTokens = yield* readTextFile(colorTokensPath);
      const surfacesBlock = [
        "  /* silan-surfaces:start */",
        `  --silan-tray-light: ${normalizeColor(themeDoc.surfaces.light.tray)};`,
        `  --silan-tray-hover-light: ${normalizeColor(themeDoc.surfaces.light.trayHover)};`,
        `  --silan-tray-active-light: ${normalizeColor(themeDoc.surfaces.light.trayActive)};`,
        `  --silan-side-panel-light: ${normalizeColor(themeDoc.surfaces.light.sidePanel)};`,
        `  --silan-paper-light: ${normalizeColor(themeDoc.surfaces.light.paper)};`,
        `  --silan-mist-surface-light: ${normalizeColor(themeDoc.surfaces.light.mistSurface)};`,
        `  --silan-tray-dark: ${normalizeColor(themeDoc.surfaces.dark.tray)};`,
        `  --silan-tray-hover-dark: ${normalizeColor(themeDoc.surfaces.dark.trayHover)};`,
        `  --silan-tray-active-dark: ${normalizeColor(themeDoc.surfaces.dark.trayActive)};`,
        `  --silan-side-panel-dark: ${normalizeColor(themeDoc.surfaces.dark.sidePanel)};`,
        `  --silan-paper-dark: ${normalizeColor(themeDoc.surfaces.dark.paper)};`,
        `  --silan-mist-surface-dark: ${normalizeColor(themeDoc.surfaces.dark.mistSurface)};`,
        "  /* silan-surfaces:end */",
      ].join("\n");
      const markerPattern =
        /[ \t]*\/\* silan-surfaces:start \*\/[\s\S]*?\/\* silan-surfaces:end \*\//;
      if (!markerPattern.test(currentColorTokens)) {
        return yield* new SilanAssetsSyncError({
          reason: "invalid-source",
          details: [
            `${SILAN_COLOR_TOKENS_RELATIVE_PATH}: missing /* silan-surfaces:start */ ... /* silan-surfaces:end */ block`,
          ],
        });
      }
      const nextColorTokens = currentColorTokens.replace(markerPattern, surfacesBlock);
      if (nextColorTokens !== currentColorTokens) {
        pendingWrites.push({
          relativePath: SILAN_COLOR_TOKENS_RELATIVE_PATH,
          contents: Buffer.from(nextColorTokens, "utf8"),
        });
      }
    }
  }

  const currentIndexHtml = yield* readTextFile(path.join(repoRoot, WEB_INDEX_HTML_RELATIVE_PATH));
  const syncedIndex = renderSyncedIndexHtml(currentIndexHtml, bootTheme);
  if (syncedIndex.issues.length > 0) {
    return yield* new SilanAssetsSyncError({
      reason: "invalid-source",
      details: [...syncedIndex.issues],
    });
  }
  if (syncedIndex.html !== currentIndexHtml) {
    pendingWrites.push({
      relativePath: WEB_INDEX_HTML_RELATIVE_PATH,
      contents: Buffer.from(syncedIndex.html, "utf8"),
    });
  }

  const currentManifestRaw = yield* readTextFile(path.join(repoRoot, WEB_MANIFEST_RELATIVE_PATH));
  const currentManifest = yield* decodeWebAppManifest(currentManifestRaw).pipe(
    Effect.mapError(
      (cause) =>
        new SilanAssetsSyncError({
          reason: "invalid-source",
          details: [`${WEB_MANIFEST_RELATIVE_PATH}: ${cause.message}`],
        }),
    ),
  );
  const publicIconTargets = new Set(
    DEVELOPMENT_PUBLIC_ICON_OVERRIDES.map((override) => override.targetRelativePath),
  );
  const manifestIconIssues: string[] = [];
  for (const icon of currentManifest.icons) {
    const iconRelativePath = `apps/web/public/${icon.src.replace(/^\/+/, "")}`;
    if (publicIconTargets.has(iconRelativePath)) continue;
    const exists = yield* fs
      .exists(path.join(repoRoot, iconRelativePath))
      .pipe(Effect.orElseSucceed(() => false));
    if (!exists) {
      manifestIconIssues.push(
        `${WEB_MANIFEST_RELATIVE_PATH}: icon '${icon.src}' does not exist at '${iconRelativePath}'`,
      );
    }
  }
  if (manifestIconIssues.length > 0) {
    return yield* new SilanAssetsSyncError({
      reason: "meta-asset-integrity",
      details: manifestIconIssues,
    });
  }

  const expectedManifestText = renderSyncedManifestText(currentManifest, primaryPalette.canvas);
  if (expectedManifestText !== currentManifestRaw) {
    pendingWrites.push({
      relativePath: WEB_MANIFEST_RELATIVE_PATH,
      contents: Buffer.from(expectedManifestText, "utf8"),
    });
  }

  const flowerSvgRaw = yield* readTextFile(path.join(repoRoot, SILAN_FLOWER_SVG_RELATIVE_PATH));
  const extractedFlower = extractSingleSvgPathD(flowerSvgRaw);
  if (extractedFlower.issues.length > 0 || extractedFlower.pathD === null) {
    return yield* new SilanAssetsSyncError({
      reason: "invalid-source",
      details: [...extractedFlower.issues],
    });
  }
  const currentHeaderSource = yield* readTextFile(path.join(repoRoot, SILAN_HEADER_RELATIVE_PATH));
  const syncedHeader = syncSilanFlowerPathSource(currentHeaderSource, extractedFlower.pathD);
  if (syncedHeader.issues.length > 0) {
    return yield* new SilanAssetsSyncError({
      reason: "invalid-source",
      details: [...syncedHeader.issues],
    });
  }
  if (syncedHeader.changed) {
    pendingWrites.push({
      relativePath: SILAN_HEADER_RELATIVE_PATH,
      contents: Buffer.from(syncedHeader.nextSource, "utf8"),
    });
  }

  if (options.checkOnly) {
    if (pendingWrites.length > 0) {
      return yield* new SilanAssetsSyncError({
        reason: "stale-derived-assets",
        details: pendingWrites.map((entry) => entry.relativePath),
      });
    }
    return { updatedPaths: [] } satisfies SilanAssetsSyncResult;
  }

  for (const entry of pendingWrites) {
    yield* writeBytesAtomically(path.join(repoRoot, entry.relativePath), entry.contents);
  }
  return {
    updatedPaths: pendingWrites.map((entry) => entry.relativePath),
  } satisfies SilanAssetsSyncResult;
});

export const syncSilanAssetsCommand = Command.make(
  "sync-silan-assets",
  {
    check: Flag.Boolean("check").pipe(
      Flag.withDescription("Verify derived Silan assets and manifests without modifying files."),
      Flag.withDefault(false),
    ),
  },
  ({ check }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const result = yield* syncSilanAssets({ checkOnly: check });
        if (check) {
          yield* Console.log("All Silan derived assets and Bot avatar manifests are in sync.");
          return;
        }
        if (result.updatedPaths.length === 0) {
          yield* Console.log("Silan derived assets are already up to date.");
          return;
        }
        yield* Console.log(
          `Synced ${result.updatedPaths.length} Silan derived asset(s):\n${result.updatedPaths
            .map((entry) => `- ${entry}`)
            .join("\n")}`,
        );
      }),
    ),
).pipe(
  Command.withDescription(
    "Sync or verify derived web/client assets against the assets/silan/ source of truth.",
  ),
);

if (import.meta.main) {
  Command.run(syncSilanAssetsCommand, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
