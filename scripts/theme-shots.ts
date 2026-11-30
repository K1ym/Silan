// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalDate:off - a synchronous wrapper around one vitest project.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { vitePlusCommand } from "./check-changed-command.ts";

const HELP = `Usage:
  node scripts/theme-shots.ts [--out <dir>] [--theme <file>]...

Runs the web theme screenshot benches (apps/web/test/themeShots.renders.tsx and
apps/web/test/silanParts.renders.tsx, vitest project "renders"): the real AppRoot —
sidebar, timeline, composer — and the Silan parts gallery, mounted on the fake
environment once per candidate theme, in light and dark.

Screenshots land in <dir> as <themeId>-<light|dark>.png, parts-<themeId>-<mode>.png
and overlays-<themeId>-<mode>.png, plus baseline-<light|dark>.png for the built-in
default theme. <dir> defaults to /tmp/silan-theme-shots/<timestamp>;
T3CODE_THEME_SHOTS_OUT overrides it, and --out wins over both.

Each --theme file holds one ThemeDefinition object or an array of them; repeat the
flag to combine files (duplicate ids are an error). With no --theme, only the
baseline screenshots are produced. Theme files stay outside the repo.`;

const root = NodePath.resolve(import.meta.dirname, "..");
const stagingDir = NodePath.join(root, ".t3", "theme-shots");

interface Args {
  readonly out?: string;
  readonly themes: ReadonlyArray<string>;
}

function parseArgs(args: ReadonlyArray<string>): Args {
  const parsed: { out?: string; themes: Array<string> } = { themes: [] };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === "--help" || arg === "-h") {
      console.log(HELP);
      process.exit(0);
    }
    if (arg === "--out" || arg === "--theme") {
      const value = args[index + 1];
      if (value === undefined) throw new Error(`${arg} needs a value`);
      if (arg === "--out") parsed.out = value;
      else parsed.themes.push(value);
      index++;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}\n\n${HELP}`);
  }
  return parsed;
}

function readThemeFile(file: string): ReadonlyArray<unknown> {
  const resolved = NodePath.resolve(file);
  const parsed: unknown = JSON.parse(NodeFS.readFileSync(resolved, "utf8"));
  const entries = Array.isArray(parsed) ? parsed : [parsed];
  for (const entry of entries) {
    if (
      typeof entry !== "object" ||
      entry === null ||
      typeof (entry as { id?: unknown }).id !== "string" ||
      typeof (entry as { appearance?: unknown }).appearance !== "string"
    ) {
      throw new Error(`${resolved}: expected a ThemeDefinition or an array of them`);
    }
  }
  return entries;
}

const args = parseArgs(process.argv.slice(2));
const themes: Array<unknown> = [];
const seen = new Set<string>();
for (const file of args.themes) {
  for (const entry of readThemeFile(file)) {
    const id = (entry as { id: string }).id;
    if (seen.has(id)) throw new Error(`duplicate theme id "${id}"`);
    seen.add(id);
    themes.push(entry);
  }
}

const stamp = new Date()
  .toISOString()
  .replaceAll(":", "-")
  .replace(/\.\d+Z$/, "Z");
const outDir = NodePath.resolve(
  args.out ??
    process.env.T3CODE_THEME_SHOTS_OUT ??
    NodePath.join("/tmp", "silan-theme-shots", stamp),
);

NodeFS.mkdirSync(stagingDir, { recursive: true });
NodeFS.mkdirSync(outDir, { recursive: true });
NodeFS.writeFileSync(NodePath.join(stagingDir, "themes.json"), JSON.stringify(themes));
for (const file of NodeFS.readdirSync(stagingDir)) {
  if (file.endsWith(".png")) NodeFS.rmSync(NodePath.join(stagingDir, file));
}

const [command, commandArgs] = vitePlusCommand([
  "test",
  "run",
  "test/themeShots.renders.tsx",
  "test/silanParts.renders.tsx",
  "--project",
  "renders",
]);
const result = NodeChildProcess.spawnSync(command, commandArgs, {
  cwd: NodePath.join(root, "apps", "web"),
  stdio: ["ignore", "inherit", "inherit"],
});
if (result.status !== 0) {
  throw new Error(`theme shots failed (exit ${result.status})`);
}

const shots = NodeFS.readdirSync(stagingDir)
  .filter((file) => file.endsWith(".png") && !file.startsWith("_"))
  .toSorted();
if (shots.length === 0) throw new Error(`no screenshots written to ${stagingDir}`);
for (const file of shots) {
  NodeFS.copyFileSync(NodePath.join(stagingDir, file), NodePath.join(outDir, file));
}
console.log(`Wrote ${shots.length} screenshots to ${outDir}`);
for (const file of shots) console.log(`  ${NodePath.join(outDir, file)}`);
