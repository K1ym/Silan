#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { Argument, Command, Flag } from "effect/cli";

import {
  mergeUpdateManifests,
  parseUpdateManifest,
  serializeUpdateManifest,
} from "./lib/update-manifest.ts";

type WindowsManifestPlan =
  | {
      readonly kind: "merge";
      readonly primary: string;
      readonly secondary: string;
      readonly output: string;
    }
  | {
      readonly kind: "promote";
      readonly source: string;
      readonly output: string;
    };

function planWindowsManifestMerges(
  fileNames: ReadonlyArray<string>,
  requireWinPair: boolean,
): ReadonlyArray<WindowsManifestPlan> {
  const winArm64 = new Map<string, string>();
  const winX64 = new Map<string, string>();

  for (const fileName of fileNames) {
    if (fileName.startsWith("builder-debug")) continue;
    const match = /^(.+)-win-(arm64|x64)\.yml$/u.exec(fileName);
    if (match?.[1] !== undefined) {
      (match[2] === "arm64" ? winArm64 : winX64).set(match[1], fileName);
    }
  }

  const channels = [...new Set([...winArm64.keys(), ...winX64.keys()])].toSorted();
  if (channels.length === 0) {
    if (requireWinPair) {
      throw new Error("Incomplete Windows updater manifests: no architecture manifests found.");
    }
    return [];
  }

  return channels.map((channel): WindowsManifestPlan => {
    const x64 = winX64.get(channel);
    const arm64 = winArm64.get(channel);
    if (x64 !== undefined && arm64 !== undefined) {
      return { kind: "merge", primary: x64, secondary: arm64, output: `${channel}.yml` };
    }
    if (requireWinPair) {
      const missing = arm64 === undefined ? "arm64" : "x64";
      throw new Error(
        `Incomplete Windows updater manifests: ${channel} is missing its ${missing} manifest.`,
      );
    }
    return { kind: "promote", source: (x64 ?? arm64)!, output: `${channel}.yml` };
  });
}

export const mergeReleaseUpdateManifestFiles = Effect.fn("mergeReleaseUpdateManifestFiles")(
  function* (releaseAssetsDirArg: string, options: { readonly requireWinPair?: boolean } = {}) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const releaseAssetsDir = path.resolve(releaseAssetsDirArg);
    const plans = planWindowsManifestMerges(
      yield* fs.readDirectory(releaseAssetsDir),
      options.requireWinPair === true,
    );

    yield* Effect.forEach(
      plans,
      (plan) => {
        if (plan.kind === "promote") {
          return fs.rename(
            path.join(releaseAssetsDir, plan.source),
            path.join(releaseAssetsDir, plan.output),
          );
        }
        const primaryPath = path.join(releaseAssetsDir, plan.primary);
        const secondaryPath = path.join(releaseAssetsDir, plan.secondary);
        const outputPath = path.join(releaseAssetsDir, plan.output);
        return Effect.gen(function* () {
          const primary = parseUpdateManifest(
            yield* fs.readFileString(primaryPath),
            primaryPath,
            "Windows",
          );
          const secondary = parseUpdateManifest(
            yield* fs.readFileString(secondaryPath),
            secondaryPath,
            "Windows",
          );
          const merged = mergeUpdateManifests(primary, secondary, "Windows");
          yield* fs.writeFileString(
            outputPath,
            serializeUpdateManifest(merged, { platformLabel: "Windows" }),
          );
          yield* fs.remove(primaryPath);
          yield* fs.remove(secondaryPath);
        });
      },
      { discard: true },
    );
  },
);

export const mergeReleaseUpdateManifestsCommand = Command.make(
  "merge-release-update-manifests",
  {
    requireWinPair: Flag.Boolean("require-win-pair").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Fail unless both Windows x64 and arm64 manifests are present."),
    ),
    releaseAssetsDir: Argument.String("release-assets-dir").pipe(
      Argument.withDescription("Directory containing desktop release artifacts."),
    ),
  },
  ({ releaseAssetsDir, requireWinPair }) =>
    mergeReleaseUpdateManifestFiles(releaseAssetsDir, { requireWinPair }),
).pipe(
  Command.withDescription("Merge per-arch Windows desktop updater manifests into <channel>.yml."),
);

if (import.meta.main) {
  Command.run(mergeReleaseUpdateManifestsCommand, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
