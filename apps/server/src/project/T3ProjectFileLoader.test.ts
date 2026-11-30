import * as NodeServices from "@effect/platform-node/NodeServices";
import { it, describe, expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as T3ProjectFileLoader from "./T3ProjectFileLoader.ts";

const layerTest = Layer.empty.pipe(
  Layer.provideMerge(T3ProjectFileLoader.layer),
  Layer.provideMerge(NodeServices.layer),
);

const makeTempDir = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem.makeTempDirectoryScoped({
    prefix: "t3code-project-file-",
  });
});

const writeProjectFile = Effect.fn("writeProjectFile")(function* (
  cwd: string,
  fileName: "silan.json" | "t3.json",
  contents: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fileSystem.writeFileString(path.join(cwd, fileName), contents).pipe(Effect.orDie);
});

it.layer(layerTest)("T3ProjectFileLoader", (it) => {
  describe("load", () => {
    it.effect("loads silan.json when present alone", () =>
      Effect.gen(function* () {
        const loader = yield* T3ProjectFileLoader.T3ProjectFileLoader;
        const cwd = yield* makeTempDir;
        yield* writeProjectFile(
          cwd,
          "silan.json",
          '{ "iconPath": "assets/silan.svg", "defaultThreadEnvMode": "worktree" }',
        );

        const loaded = yield* loader.load(cwd);

        expect(Option.getOrUndefined(loaded)).toEqual({
          iconPath: "assets/silan.svg",
          defaultThreadEnvMode: "worktree",
        });
      }),
    );

    it.effect("falls back to t3.json when silan.json is missing", () =>
      Effect.gen(function* () {
        const loader = yield* T3ProjectFileLoader.T3ProjectFileLoader;
        const cwd = yield* makeTempDir;
        yield* writeProjectFile(
          cwd,
          "t3.json",
          '{ "iconPath": "assets/legacy.svg", "worktreeSubmodules": "top-level" }',
        );

        const loaded = yield* loader.load(cwd);

        expect(Option.getOrUndefined(loaded)).toEqual({
          iconPath: "assets/legacy.svg",
          worktreeSubmodules: "top-level",
        });
      }),
    );

    it.effect("prefers silan.json over t3.json when both exist", () =>
      Effect.gen(function* () {
        const loader = yield* T3ProjectFileLoader.T3ProjectFileLoader;
        const cwd = yield* makeTempDir;
        yield* writeProjectFile(cwd, "silan.json", '{ "iconPath": "assets/silan.svg" }');
        yield* writeProjectFile(cwd, "t3.json", '{ "iconPath": "assets/legacy.svg" }');

        const loaded = yield* loader.load(cwd);

        expect(Option.getOrUndefined(loaded)).toEqual({ iconPath: "assets/silan.svg" });
      }),
    );

    it.effect("logs a warning and does not fall back to t3.json when silan.json is malformed", () =>
      Effect.gen(function* () {
        const loader = yield* T3ProjectFileLoader.T3ProjectFileLoader;
        const cwd = yield* makeTempDir;
        yield* writeProjectFile(cwd, "silan.json", "{ not json");
        yield* writeProjectFile(cwd, "t3.json", '{ "iconPath": "assets/legacy.svg" }');

        const warnings: Array<{ readonly logLevel: string; readonly message: unknown }> = [];
        const loaded = yield* loader.load(cwd).pipe(
          Effect.provide(
            Logger.layer(
              [
                Logger.make(({ logLevel, message }) => {
                  warnings.push({ logLevel, message });
                }),
              ],
              { mergeWithExisting: false },
            ),
          ),
        );

        expect(Option.isNone(loaded)).toBe(true);
        expect(warnings.some((entry) => entry.logLevel === "Warn")).toBe(true);
      }),
    );

    it.effect("returns none for malformed t3.json without failing", () =>
      Effect.gen(function* () {
        const loader = yield* T3ProjectFileLoader.T3ProjectFileLoader;
        const cwd = yield* makeTempDir;
        yield* writeProjectFile(cwd, "t3.json", "{ not json");

        const loaded = yield* loader.load(cwd);

        expect(Option.isNone(loaded)).toBe(true);
      }),
    );

    it.effect("decodes the repository root silan.json", () =>
      Effect.gen(function* () {
        const loader = yield* T3ProjectFileLoader.T3ProjectFileLoader;
        const path = yield* Path.Path;
        const repoRoot = yield* path.fromFileUrl(new URL("../../../..", import.meta.url));

        const loaded = yield* loader.load(repoRoot);

        expect(Option.isSome(loaded)).toBe(true);
        expect(Option.getOrUndefined(loaded)?.iconPath).toBe(
          "assets/silan/platform/dev/web-apple-touch-180.png",
        );
      }),
    );
  });
});
