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

const LEGACY_PROJECT_SERVICE_ALLOWLIST = new Set<string>();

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

const LEGACY_SERVER_GET_PROJECT_ALLOWLIST = new Set<string>([
  "execution/SilanDelegationService.ts",
  "execution/SilanWorkPolicy.ts",
  "execution/bots/botGroups.ts",
  "foundation/SilanSpaces.ts",
]);

it.effect("ratchets T3 getProject bridge calls across silan business modules (shrink-only)", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const silanDir = path.resolve(import.meta.dirname, "../..");
    const businessFiles = (yield* collectTsFiles(silanDir)).filter((filePath) =>
      isBusinessSilanFile(toPosix(path.relative(silanDir, filePath))),
    );
    const violations: string[] = [];
    const matchedAllowlist = new Set<string>();
    for (const filePath of businessFiles) {
      const rel = toPosix(path.relative(silanDir, filePath));
      const source = yield* fs.readFileString(filePath);
      if (!/\.getProject\s*\(/.test(source)) continue;
      if (LEGACY_SERVER_GET_PROJECT_ALLOWLIST.has(rel)) {
        matchedAllowlist.add(rel);
      } else {
        violations.push(rel);
      }
    }
    expect(violations).toEqual([]);
    expect([...matchedAllowlist].toSorted()).toEqual(
      [...LEGACY_SERVER_GET_PROJECT_ALLOWLIST].toSorted(),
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

const LEGACY_WEB_T3_COUPLING_ALLOWLIST = new Set<string>([
  "bots/SilanBotPage.tsx",
  "bots/SilanGroupPage.tsx",
  "chat/SilanConversationView.tsx",
  "chat/thinking/SilanTurnTrace.tsx",
  "inbox/SilanInboxPage.tsx",
  "shell/silanShellState.ts",
  "spaces/SilanSpacePage.tsx",
]);

const WEB_T3_COUPLING_PATTERN =
  /\b(?:threadEnvironment|useThreadShells|useThreadVisibleTurnItems|useProjects)\b/;

it.effect("ratchets direct T3 thread/project state usage in apps/web/src/silan (shrink-only)", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const repoRoot = path.resolve(import.meta.dirname, "../../../../../..");
    const webSilanDir = path.join(repoRoot, "apps/web/src/silan");
    const files = (yield* collectTsFiles(webSilanDir)).filter(
      (filePath) => !filePath.endsWith(".test.ts") && !filePath.endsWith(".test.tsx"),
    );
    expect(files.length).toBeGreaterThan(0);

    const violations: string[] = [];
    const matchedAllowlist = new Set<string>();
    for (const filePath of files) {
      const rel = toPosix(path.relative(webSilanDir, filePath));
      const source = yield* fs.readFileString(filePath);
      if (!WEB_T3_COUPLING_PATTERN.test(source)) continue;
      if (LEGACY_WEB_T3_COUPLING_ALLOWLIST.has(rel)) {
        matchedAllowlist.add(rel);
      } else {
        violations.push(rel);
      }
    }

    expect(violations).toEqual([]);
    expect([...matchedAllowlist].toSorted()).toEqual(
      [...LEGACY_WEB_T3_COUPLING_ALLOWLIST].toSorted(),
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("keeps split monolith facades and domain submodules below line-count ceilings", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const repoRoot = path.resolve(import.meta.dirname, "../../../../../..");
    const countLines = (filePath: string) =>
      fs.readFileString(filePath).pipe(Effect.map((text) => text.split("\n").length));

    const facadeCaps: ReadonlyArray<readonly [string, number]> = [
      ["apps/web/src/components/silan/SilanConversation.tsx", 60],
      ["apps/server/src/silan/foundation/SilanStore.ts", 200],
      ["apps/server/src/silan/execution/SilanBotService.ts", 250],
      ["apps/server/src/silan/memory/SilanMemoryStore.ts", 220],
    ];
    for (const [relPath, cap] of facadeCaps) {
      const lines = yield* countLines(path.join(repoRoot, relPath));
      expect(lines, `${relPath} exceeded facade line cap ${cap}`).toBeLessThanOrEqual(cap);
    }

    const submoduleDirs: ReadonlyArray<readonly [string, number]> = [
      ["apps/server/src/silan/foundation/stores", 1100],
      ["apps/server/src/silan/execution/bots", 1100],
      ["apps/server/src/silan/memory/store", 900],
      ["apps/web/src/silan/chat", 1700],
    ];
    const oversized: string[] = [];
    for (const [relDir, cap] of submoduleDirs) {
      const files = (yield* collectTsFiles(path.join(repoRoot, relDir))).filter(
        (filePath) => !filePath.endsWith(".test.ts") && !filePath.endsWith(".test.tsx"),
      );
      for (const filePath of files) {
        const lines = yield* countLines(filePath);
        if (lines > cap) {
          oversized.push(`${toPosix(path.relative(repoRoot, filePath))} (${lines} > ${cap})`);
        }
      }
    }
    expect(oversized).toEqual([]);
  }).pipe(Effect.provide(NodeServices.layer)),
);

const FENCED_CODE_BLOCK = /```[\s\S]*?```/g;
const MARKDOWN_LINK = /\[[^\]]*\]\(([^)]+)\)/g;
const SCHEME_PREFIX = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const LINE_SUFFIX = /:\d+(?:-\d+)?$/;

const collectMarkdownFiles = (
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
        files.push(...(yield* collectMarkdownFiles(fullPath)));
      } else if (entry.endsWith(".md")) {
        files.push(fullPath);
      }
    }
    return files;
  });

it.effect("forbids broken local relative links across public docs/", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const repoRoot = path.resolve(import.meta.dirname, "../../../../../..");
    const docsDir = path.join(repoRoot, "docs");
    const mdFiles = yield* collectMarkdownFiles(docsDir);
    expect(mdFiles.length).toBeGreaterThan(0);

    const broken: string[] = [];
    for (const mdFile of mdFiles) {
      const text = (yield* fs.readFileString(mdFile)).replace(FENCED_CODE_BLOCK, "");
      MARKDOWN_LINK.lastIndex = 0;
      let match = MARKDOWN_LINK.exec(text);
      while (match !== null) {
        const raw = (match[1] ?? "").trim().split(/\s+/)[0] ?? "";
        const withoutAnchor = raw.split("#")[0]?.replace(LINE_SUFFIX, "") ?? "";
        if (withoutAnchor.length > 0 && !SCHEME_PREFIX.test(withoutAnchor)) {
          const resolved = path.isAbsolute(withoutAnchor)
            ? withoutAnchor
            : path.resolve(path.dirname(mdFile), withoutAnchor);
          const exists = yield* fs.exists(resolved);
          if (!exists) {
            broken.push(`${toPosix(path.relative(repoRoot, mdFile))} -> ${raw}`);
          }
        }
        match = MARKDOWN_LINK.exec(text);
      }
    }
    expect(broken).toEqual([]);
  }).pipe(Effect.provide(NodeServices.layer)),
);
