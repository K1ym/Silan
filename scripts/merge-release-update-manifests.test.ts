import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { mergeReleaseUpdateManifestFiles } from "./merge-release-update-manifests.ts";

const manifest = (fileName: string) => `version: 1.0.0
files:
  - url: ${fileName}
    sha512: ${fileName}-sha
    size: 123
releaseDate: '2026-11-26T00:00:00.000Z'
`;

it.layer(NodeServices.layer)("merge release update manifests", (it) => {
  it.effect(
    "merges Windows x64 and arm64 manifests into latest.yml and keeps other manifests",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const releaseAssetsDir = yield* fs.makeTempDirectoryScoped({
          prefix: "merge-release-update-manifests-",
        });
        const fixtures = {
          "latest-mac.yml": manifest("Silan-1.0.0-universal.zip"),
          "latest-linux.yml": manifest("Silan-x86_64.AppImage"),
          "latest-linux-arm64.yml": manifest("Silan-arm64.AppImage"),
          "latest-win-x64.yml": manifest("Silan-1.0.0-x64.exe"),
          "latest-win-arm64.yml": manifest("Silan-1.0.0-arm64.exe"),
        };
        yield* Effect.forEach(Object.entries(fixtures), ([fileName, contents]) =>
          fs.writeFileString(path.join(releaseAssetsDir, fileName), contents),
        );

        yield* mergeReleaseUpdateManifestFiles(releaseAssetsDir, { requireWinPair: true });

        const win = yield* fs.readFileString(path.join(releaseAssetsDir, "latest.yml"));
        assert.include(win, "Silan-1.0.0-x64.exe");
        assert.include(win, "Silan-1.0.0-arm64.exe");
        assert.isFalse(yield* fs.exists(path.join(releaseAssetsDir, "latest-win-x64.yml")));
        assert.isFalse(yield* fs.exists(path.join(releaseAssetsDir, "latest-win-arm64.yml")));
        assert.isTrue(yield* fs.exists(path.join(releaseAssetsDir, "latest-mac.yml")));
        assert.isTrue(yield* fs.exists(path.join(releaseAssetsDir, "latest-linux.yml")));
        assert.isTrue(yield* fs.exists(path.join(releaseAssetsDir, "latest-linux-arm64.yml")));
      }),
  );

  it.effect(
    "promotes a single Windows arch on partial dispatches and refuses it when pair is required",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const partialDir = yield* fs.makeTempDirectoryScoped({
          prefix: "merge-release-update-manifests-partial-",
        });
        yield* fs.writeFileString(
          path.join(partialDir, "latest-win-x64.yml"),
          manifest("Silan-1.0.0-x64.exe"),
        );

        const requiredExit = yield* mergeReleaseUpdateManifestFiles(partialDir, {
          requireWinPair: true,
        }).pipe(Effect.exit);
        assert.equal(requiredExit._tag, "Failure");
        assert.include(String(requiredExit), "missing its arm64 manifest");

        yield* mergeReleaseUpdateManifestFiles(partialDir, { requireWinPair: false });
        assert.isTrue(yield* fs.exists(path.join(partialDir, "latest.yml")));
        assert.isFalse(yield* fs.exists(path.join(partialDir, "latest-win-x64.yml")));
      }),
  );
});
