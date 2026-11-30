// @effect-diagnostics nodeBuiltinImport:off
import * as NodePath from "node:path";

// Spawned processes lack shell expansion and would treat literal ~/ paths as relative.
export function expandHomePath(value: string, home: string): string {
  if (!value) return value;
  if (value === "~") return home;
  if (value.startsWith("~/") || value.startsWith("~\\")) {
    return NodePath.join(home, value.slice(2));
  }
  return value;
}

const HOME_PATH_VARIABLES = new Set(["CODEX_HOME", "CLAUDE_CONFIG_DIR", "GROK_HOME"]);

export function expandHomeVariable(name: string, value: string, home: string): string {
  return HOME_PATH_VARIABLES.has(name) ? expandHomePath(value, home) : value;
}

/** True when a configured binaryPath points somewhere other than the driver's default CLI command. */
export function isCustomProviderBinaryPath(
  configuredBinaryPath: string,
  defaultBinaryName: string,
): boolean {
  const trimmed = configuredBinaryPath.trim();
  if (trimmed.length === 0) return false;
  const normalized = trimmed.toLowerCase();
  const base = defaultBinaryName.toLowerCase();
  return (
    normalized !== base &&
    normalized !== `${base}.exe` &&
    normalized !== `${base}.cmd` &&
    normalized !== `${base}.bat`
  );
}

/** Resolves CLI executable with priority: custom explicit path > Silan-managed > default PATH name. */
export function resolveProviderBinaryPath(input: {
  readonly configuredBinaryPath: string;
  readonly defaultBinaryName: string;
  readonly homeDirectory: string;
  readonly managedBinaryPath: string | null;
}): string {
  const trimmed = input.configuredBinaryPath.trim();
  if (isCustomProviderBinaryPath(trimmed, input.defaultBinaryName)) {
    return expandHomePath(trimmed, input.homeDirectory);
  }
  if (input.managedBinaryPath !== null && input.managedBinaryPath.trim().length > 0) {
    return input.managedBinaryPath;
  }
  return expandHomePath(trimmed || input.defaultBinaryName, input.homeDirectory);
}
