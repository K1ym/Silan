import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import { expect } from "vite-plus/test";

const FORBIDDEN_ENGINE_PREFIXES = [
  "orchestration-v2/",
  "checkpointing/",
  "provider/",
  "vcs/",
  "git/",
] as const;

const PROJECT_SERVICE_TARGET = "project/ProjectService";

// Foundation Spaces still reads ProjectService directly from before W4b; ratchet so no other file can.
const LEGACY_PROJECT_SERVICE_ALLOWLIST = new Set<string>(["foundation/SilanSpaces.ts"]);

const COMMENT_OR_STRING =
  /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
const STATIC_IMPORT_OR_EXPORT =
  /(?:^|\n)\s*(?:import|export)\s+(?:type\s+)?(?:[^"'`;]*?\s+from\s+)?["']([^"']+)["']/g;
const DYNAMIC_IMPORT = /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g;

const toPosix = (value: string): string => value.replaceAll("\\", "/");

function extractModuleSpecifiers(source: string): ReadonlyArray<string> {
  const withoutComments = source.replace(COMMENT_OR_STRING, (match) =>
    match.startsWith("/") ? " " : match,
  );
  const specifiers: string[] = [];
  for (const pattern of [STATIC_IMPORT_OR_EXPORT, DYNAMIC_IMPORT]) {
    pattern.lastIndex = 0;
    let match = pattern.exec(withoutComments);
    while (match !== null) {
      const specifier = match[1];
      if (specifier !== undefined) specifiers.push(specifier);
      match = pattern.exec(withoutComments);
    }
  }
  return specifiers;
}

const collectTsFiles = (
  dir: string,
): Effect.Effect<
  ReadonlyArray<string>,
  PlatformError.PlatformError,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const entries = yield* fs.readDirectory(dir);
    const files: string[] = [];
    for (const entry of entries.toSorted()) {
      const fullPath = path.join(dir, entry);
      const stat = yield* fs.stat(fullPath);
      if (stat.type === "Directory") {
        files.push(...(yield* collectTsFiles(fullPath)));
      } else if (entry.endsWith(".ts") || entry.endsWith(".tsx")) {
        files.push(fullPath);
      }
    }
    return files;
  });

const isBusinessSilanFile = (silanRelative: string): boolean => {
  if (silanRelative.endsWith(".test.ts") || silanRelative.endsWith(".test.tsx")) return false;
  if (silanRelative.startsWith("execution/port/")) return false;
  return true;
};

it.effect(
  "forbids direct T3 execution engine imports across silan business modules outside execution/port",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const portDir = import.meta.dirname;
      const silanDir = path.resolve(portDir, "../..");
      const serverSrcDir = path.resolve(silanDir, "..");

      const allFiles = yield* collectTsFiles(silanDir);
      const businessFiles = allFiles.filter((filePath) =>
        isBusinessSilanFile(toPosix(path.relative(silanDir, filePath))),
      );
      expect(businessFiles.length).toBeGreaterThan(0);

      const engineViolations: string[] = [];
      const projectServiceViolations: string[] = [];
      const matchedAllowlist = new Set<string>();

      for (const filePath of businessFiles) {
        const silanRelative = toPosix(path.relative(silanDir, filePath));
        const source = yield* fs.readFileString(filePath);
        for (const specifier of extractModuleSpecifiers(source)) {
          if (!specifier.startsWith(".")) continue;
          const resolved = path.resolve(path.dirname(filePath), specifier);
          const serverRelative = toPosix(path.relative(serverSrcDir, resolved));

          if (FORBIDDEN_ENGINE_PREFIXES.some((prefix) => serverRelative.startsWith(prefix))) {
            engineViolations.push(`${silanRelative} -> ${specifier} (${serverRelative})`);
          }
          if (
            serverRelative === PROJECT_SERVICE_TARGET ||
            serverRelative === `${PROJECT_SERVICE_TARGET}.ts`
          ) {
            if (LEGACY_PROJECT_SERVICE_ALLOWLIST.has(silanRelative)) {
              matchedAllowlist.add(silanRelative);
            } else {
              projectServiceViolations.push(`${silanRelative} -> ${specifier} (${serverRelative})`);
            }
          }
        }
      }

      expect(engineViolations).toEqual([]);
      expect(projectServiceViolations).toEqual([]);
      expect([...matchedAllowlist].toSorted()).toEqual(
        [...LEGACY_PROJECT_SERVICE_ALLOWLIST].toSorted(),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("keeps execution/bots submodules strictly acyclic", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const botsDir = path.resolve(import.meta.dirname, "../bots");
    const files = (yield* collectTsFiles(botsDir)).filter(
      (filePath) => !filePath.endsWith(".test.ts"),
    );
    expect(files.length).toBeGreaterThan(0);

    const graph = new Map<string, ReadonlyArray<string>>();
    for (const filePath of files) {
      const fromKey = toPosix(path.relative(botsDir, filePath));
      const source = yield* fs.readFileString(filePath);
      const targets: string[] = [];
      for (const specifier of extractModuleSpecifiers(source)) {
        if (!specifier.startsWith(".")) continue;
        const resolved = path.resolve(path.dirname(filePath), specifier);
        const rel = toPosix(path.relative(botsDir, resolved));
        if (!rel.startsWith("..") && !path.isAbsolute(rel)) {
          targets.push(rel);
        }
      }
      graph.set(fromKey, targets);
    }

    const state = new Map<string, "visiting" | "visited">();
    const cycles: string[] = [];
    const visit = (node: string, stack: ReadonlyArray<string>) => {
      state.set(node, "visiting");
      for (const next of graph.get(node) ?? []) {
        if (!graph.has(next)) continue;
        const nextState = state.get(next);
        if (nextState === "visiting") {
          const cycleStart = stack.indexOf(next);
          cycles.push([...stack.slice(cycleStart), next].join(" -> "));
        } else if (nextState === undefined) {
          visit(next, [...stack, next]);
        }
      }
      state.set(node, "visited");
    };

    for (const node of graph.keys()) {
      if (!state.has(node)) {
        visit(node, [node]);
      }
    }

    expect(cycles).toEqual([]);
  }).pipe(Effect.provide(NodeServices.layer)),
);
