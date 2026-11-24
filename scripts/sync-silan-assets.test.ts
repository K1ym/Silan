import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { DEVELOPMENT_PUBLIC_ICON_OVERRIDES } from "./lib/brand-assets.ts";
import { SilanAssetsSyncError, syncSilanAssets } from "./sync-silan-assets.ts";

const FIXTURE_AVATAR_IDS = ["eng", "pool-01"] as const;
const FIXTURE_POOL_AVATAR_IDS = ["pool-01"] as const;

const makeMinimalSilanFixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "silan-assets-sync-test-" });

  const writeText = (relativePath: string, contents: string) =>
    Effect.gen(function* () {
      const target = path.join(root, relativePath);
      yield* fs.makeDirectory(path.dirname(target), { recursive: true });
      yield* fs.writeFileString(target, contents);
    });

  const writeBytes = (relativePath: string, contents: Uint8Array) =>
    Effect.gen(function* () {
      const target = path.join(root, relativePath);
      yield* fs.makeDirectory(path.dirname(target), { recursive: true });
      yield* fs.writeFile(target, contents);
    });

  const brandPaths: string[] = [];
  for (const override of DEVELOPMENT_PUBLIC_ICON_OVERRIDES) {
    brandPaths.push(override.sourceRelativePath);
    yield* writeBytes(
      override.sourceRelativePath,
      Buffer.from(`silan-source:${override.sourceRelativePath}`, "utf8"),
    );
    yield* writeBytes(override.targetRelativePath, Buffer.from("stale-icon", "utf8"));
  }

  yield* writeText(
    "assets/silan/color/silan-theme.json",
    JSON.stringify({
      id: "silan-white",
      label: "Silan 纯白",
      appearance: "light",
      colors: {
        canvas: "#FFFFFF",
        text: "#1B1B1B",
        accent: "#2F5FA8",
      },
      variants: {
        dark: {
          canvas: "#1B1B1B",
          text: "#F0F0F0",
          accent: "#95B9F1",
        },
      },
    }),
  );

  yield* writeText(
    "assets/silan/graphics/flower-line.svg",
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-1 -1 2 2"><path d="M0 -0.97L0.5 0L0 0.72Z" fill="none" stroke="#2F5FA8"/></svg>',
  );

  yield* writeText(
    "assets/silan/avatars/manifest.json",
    JSON.stringify({
      version: 1,
      avatars: [
        { id: "eng", kind: "builtin", sm: "24/eng.webp", lg: "84/eng.webp" },
        { id: "pool-01", kind: "pool", sm: "24/pool-01.webp", lg: "84/pool-01.webp" },
      ],
    }),
  );
  for (const rel of ["24/eng.webp", "84/eng.webp", "24/pool-01.webp", "84/pool-01.webp"]) {
    yield* writeBytes(`assets/silan/avatars/${rel}`, Buffer.from(`webp:${rel}`, "utf8"));
  }

  yield* writeText(
    "assets/silan/avatar-composer/manifest.json",
    JSON.stringify({
      version: 2,
      seedRegex: "^mod:(b0[0-1])-(c01)-(h0[0-1])-(f01)-(g0[0-1])$",
      spriteDir: "parts",
      spriteCount: 6,
      zOrder: [
        { z: 10, slot: "b", sprite: "{b}.webp", when: "b !== 'b00'" },
        { z: 20, slot: "f", sprite: "{f}.webp", when: "always" },
        { z: 30, slot: "c", sprite: "{c}.webp", when: "always" },
        { z: 40, slot: "f", sprite: "{f}-head.webp", when: "always" },
        { z: 48, slot: "g", sprite: "{g}.webp", when: "g !== 'g00'" },
        { z: 55, slot: "h", sprite: "{h}.webp", when: "h !== 'h00'" },
      ],
      catalog: {
        b: [{ id: "b00" }, { id: "b01" }],
        c: [{ id: "c01" }],
        f: [{ id: "f01" }],
        h: [{ id: "h00" }, { id: "h01" }],
        g: [{ id: "g00" }, { id: "g01" }],
      },
      presets: [
        { id: "eng", seed: "mod:b00-c01-h01-f01-g01" },
        { id: "pool-01", seed: "mod:b01-c01-h00-f01-g00" },
      ],
    }),
  );
  for (const sprite of [
    "b01.webp",
    "f01.webp",
    "c01.webp",
    "f01-head.webp",
    "g01.webp",
    "h01.webp",
  ]) {
    yield* writeBytes(
      `assets/silan/avatar-composer/parts/${sprite}`,
      Buffer.from(`sprite:${sprite}`, "utf8"),
    );
  }

  yield* writeText(
    "assets/silan/empty/manifest.json",
    JSON.stringify({
      version: 1,
      stylesheet: "silan-empty.css",
      items: [{ id: "no-bots", file: "no-bots.svg" }],
    }),
  );
  yield* writeText("assets/silan/empty/silan-empty.css", ".silan-empty {}\n");
  yield* writeText(
    "assets/silan/empty/no-bots.svg",
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 140"><path d="M0 0h10"/></svg>',
  );

  yield* writeText(
    "apps/web/index.html",
    [
      "<!doctype html>",
      '<html lang="en">',
      "  <head>",
      '    <meta name="theme-color" content="#000000" />',
      "    <script>",
      "      (() => {",
      '        const LIGHT_BACKGROUND = "#fafafa";',
      '        const DARK_BACKGROUND = "#000000";',
      "        const SPLASH_COLORS = {",
      "          light: {",
      '            background: "#fafafa",',
      '            foreground: "#222222",',
      '            accent: "#4f46e5",',
      "          },",
      "          dark: {",
      '            background: "#000000",',
      '            foreground: "#f5f5f5",',
      '            accent: "#818cf8",',
      "          },",
      "        };",
      "      })();",
      "    </script>",
      "    <style>",
      "      body {",
      "        background: #fafafa;",
      "        color: #222222;",
      "      }",
      "      html.dark body {",
      "        background: #000000;",
      "        color: #f5f5f5;",
      "      }",
      "      #boot-error {",
      "        --boot-error-fg: #222222;",
      "        --boot-error-bg: #fafafa;",
      "      }",
      "      html.dark #boot-error {",
      "        --boot-error-fg: #f5f5f5;",
      "        --boot-error-bg: #000000;",
      "      }",
      "    </style>",
      "  </head>",
      "</html>",
      "",
    ].join("\n"),
  );

  yield* writeText(
    "apps/web/public/manifest.webmanifest",
    JSON.stringify(
      {
        id: "/",
        name: "T3 Code",
        short_name: "T3 Code",
        start_url: "/",
        scope: "/",
        display: "standalone",
        background_color: "#161616",
        theme_color: "#161616",
        icons: [{ src: "/favicon-32x32.png", sizes: "32x32", type: "image/png" }],
      },
      null,
      2,
    ) + "\n",
  );

  yield* writeText(
    "packages/client-runtime/src/state/silanHeader.ts",
    'export const SILAN_FLOWER_PATH = "M0 0Z";\n',
  );

  return { root, brandPaths };
});

it.layer(NodeServices.layer)("sync-silan-assets", (it) => {
  it.effect(
    "verifies the repository's derived assets and Bot avatar manifests are in sync with assets/silan/",
    () =>
      Effect.gen(function* () {
        const result = yield* syncSilanAssets({ checkOnly: true });
        assert.deepStrictEqual(result.updatedPaths, []);
      }),
  );

  it.effect(
    "syncs stale icons, index.html boot colors, manifest.webmanifest, and SILAN_FLOWER_PATH, then passes --check without rewriting clean files",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const fixture = yield* makeMinimalSilanFixture;
        const baseOptions = {
          repositoryRoot: fixture.root,
          expectedBotAvatarIds: FIXTURE_AVATAR_IDS,
          expectedBotPoolAvatarIds: FIXTURE_POOL_AVATAR_IDS,
          brandAssetRelativePaths: fixture.brandPaths,
        };

        const initialCheckError = yield* syncSilanAssets({
          ...baseOptions,
          checkOnly: true,
        }).pipe(Effect.flip);
        assert.instanceOf(initialCheckError, SilanAssetsSyncError);
        assert.equal(initialCheckError.reason, "stale-derived-assets");
        assert.includeMembers(
          [...initialCheckError.details],
          [
            "apps/web/public/favicon.ico",
            "apps/web/index.html",
            "apps/web/public/manifest.webmanifest",
            "packages/client-runtime/src/state/silanHeader.ts",
          ],
        );

        const synced = yield* syncSilanAssets({
          ...baseOptions,
          checkOnly: false,
        });
        assert.equal(synced.updatedPaths.length, DEVELOPMENT_PUBLIC_ICON_OVERRIDES.length + 3);

        for (const override of DEVELOPMENT_PUBLIC_ICON_OVERRIDES) {
          const expected = yield* fs.readFile(path.join(fixture.root, override.sourceRelativePath));
          const actual = yield* fs.readFile(path.join(fixture.root, override.targetRelativePath));
          assert.isTrue(Buffer.from(actual).equals(Buffer.from(expected)));
        }

        const syncedIndex = yield* fs.readFileString(
          path.join(fixture.root, "apps/web/index.html"),
        );
        assert.include(syncedIndex, '<meta name="theme-color" content="#1b1b1b" />');
        assert.include(syncedIndex, 'const LIGHT_BACKGROUND = "#ffffff";');
        assert.include(syncedIndex, 'const DARK_BACKGROUND = "#1b1b1b";');
        assert.include(syncedIndex, 'accent: "#2f5fa8"');
        assert.include(syncedIndex, 'accent: "#95b9f1"');
        assert.include(syncedIndex, "--boot-error-fg: #1b1b1b;");
        assert.include(syncedIndex, "--boot-error-fg: #f0f0f0;");

        const syncedManifest = JSON.parse(
          yield* fs.readFileString(path.join(fixture.root, "apps/web/public/manifest.webmanifest")),
        ) as Record<string, unknown>;
        assert.equal(syncedManifest.name, "Silan");
        assert.equal(syncedManifest.short_name, "Silan");
        assert.equal(syncedManifest.background_color, "#ffffff");
        assert.equal(syncedManifest.theme_color, "#ffffff");

        const syncedHeader = yield* fs.readFileString(
          path.join(fixture.root, "packages/client-runtime/src/state/silanHeader.ts"),
        );
        assert.equal(syncedHeader, 'export const SILAN_FLOWER_PATH = "M0 -0.97L0.5 0L0 0.72Z";\n');

        const checkAfterSync = yield* syncSilanAssets({
          ...baseOptions,
          checkOnly: true,
        });
        assert.deepStrictEqual(checkAfterSync.updatedPaths, []);

        const secondSync = yield* syncSilanAssets({
          ...baseOptions,
          checkOnly: false,
        });
        assert.deepStrictEqual(secondSync.updatedPaths, []);
      }),
  );

  it.effect("rejects Bot avatar ID drift and missing avatar or composer .webp slices", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const fixture = yield* makeMinimalSilanFixture;

      const driftError = yield* syncSilanAssets({
        checkOnly: true,
        repositoryRoot: fixture.root,
        expectedBotAvatarIds: ["eng", "pool-01", "pool-02"],
        expectedBotPoolAvatarIds: ["pool-01", "pool-02"],
        brandAssetRelativePaths: fixture.brandPaths,
      }).pipe(Effect.flip);
      assert.instanceOf(driftError, SilanAssetsSyncError);
      assert.equal(driftError.reason, "meta-asset-integrity");
      assert.isTrue(driftError.details.some((detail) => detail.includes("pool-02")));

      yield* fs.remove(path.join(fixture.root, "assets/silan/avatars/84/pool-01.webp"));
      yield* fs.remove(path.join(fixture.root, "assets/silan/avatar-composer/parts/g01.webp"));
      yield* fs.remove(path.join(fixture.root, "assets/silan/empty/no-bots.svg"));

      const missingSliceError = yield* syncSilanAssets({
        checkOnly: true,
        repositoryRoot: fixture.root,
        expectedBotAvatarIds: FIXTURE_AVATAR_IDS,
        expectedBotPoolAvatarIds: FIXTURE_POOL_AVATAR_IDS,
        brandAssetRelativePaths: fixture.brandPaths,
      }).pipe(Effect.flip);
      assert.instanceOf(missingSliceError, SilanAssetsSyncError);
      assert.equal(missingSliceError.reason, "meta-asset-integrity");
      assert.isTrue(
        missingSliceError.details.some((detail) =>
          detail.includes("assets/silan/avatars/84/pool-01.webp"),
        ),
      );
      assert.isTrue(
        missingSliceError.details.some((detail) =>
          detail.includes("assets/silan/avatar-composer/parts/g01.webp"),
        ),
      );
      assert.isTrue(
        missingSliceError.details.some((detail) =>
          detail.includes("assets/silan/empty/no-bots.svg"),
        ),
      );
    }),
  );
});
