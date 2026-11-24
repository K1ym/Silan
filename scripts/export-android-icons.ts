#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import sharp from "sharp";

const OUTPUT_DIRECTORY = "apps/mobile/assets";

export class AndroidIconRenderError extends Schema.TaggedError<AndroidIconRenderError>()(
  "AndroidIconRenderError",
  { layer: Schema.String, cause: Schema.Defect() },
) {}

const PLATFORM_ANDROID_ICON_SOURCES = [
  ["android-icon-foreground.png", "assets/silan/platform/prod/android-icon-foreground.png"],
  ["android-icon-background-dev.png", "assets/silan/platform/dev/android-icon-background.png"],
  [
    "android-icon-background-nightly.png",
    "assets/silan/platform/nightly/android-icon-background.png",
  ],
  ["android-icon-mark.png", "assets/silan/platform/prod/android-icon-mark.png"],
  ["android-notification-icon.png", "assets/silan/platform/prod/android-notification-icon.png"],
  ["android-splash-icon-dev.png", "assets/silan/platform/dev/android-splash-icon.png"],
  ["android-splash-icon-nightly.png", "assets/silan/platform/nightly/android-splash-icon.png"],
  ["android-splash-icon-prod.png", "assets/silan/platform/prod/android-splash-icon.png"],
] as const;

const exportAndroidIcons = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repositoryRoot = path.resolve(import.meta.dirname, "..");
  for (const [outputName, sourceRelativePath] of PLATFORM_ANDROID_ICON_SOURCES) {
    const sourceBytes = yield* fs
      .readFile(path.join(repositoryRoot, sourceRelativePath))
      .pipe(Effect.mapError((cause) => new AndroidIconRenderError({ layer: outputName, cause })));
    const contents = yield* Effect.tryPromise({
      try: () => sharp(Buffer.from(sourceBytes)).png().toBuffer(),
      catch: (cause) => new AndroidIconRenderError({ layer: outputName, cause }),
    });
    yield* fs.writeFile(path.join(repositoryRoot, OUTPUT_DIRECTORY, outputName), contents);
    yield* Console.log(`wrote ${OUTPUT_DIRECTORY}/${outputName}`);
  }
});

if (import.meta.main) {
  exportAndroidIcons.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
}
