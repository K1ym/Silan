import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";

import type { SettingsPath } from "./settingsSearch";

/** Matches `SILAN_MOBILE_MEDIA_QUERY` in SilanShell so settings switches cleanly with the docked sidebar. */
const SILAN_SETTINGS_NARROW_MEDIA_QUERY = "(max-width: 959px)";

export type SettingsLandingDecision =
  | { readonly kind: "index" }
  | { readonly kind: "redirect"; readonly to: "/settings/silan-model" | "/settings/connections" };

const SETTINGS_PATHS_AVAILABLE_WITHOUT_COMPUTER: ReadonlySet<SettingsPath> = new Set([
  "/settings/connections",
  "/settings/appearance",
  "/settings/about",
]);

export function isSettingsPathAvailableWithoutComputer(path: SettingsPath): boolean {
  return SETTINGS_PATHS_AVAILABLE_WITHOUT_COMPUTER.has(path);
}

/**
 * Determines whether a computer is connected (or actively connecting on a local authenticated boot)
 * before `/settings` resolves its initial wide-viewport redirect.
 */
export function hasSettingsComputerConnection(input: {
  readonly phases: ReadonlyArray<EnvironmentConnectionPhase>;
  readonly primaryEnvironmentAuthenticated: boolean;
}): boolean {
  if (input.phases.some((phase) => phase === "connected" || phase === "connecting")) {
    return true;
  }
  return input.primaryEnvironmentAuthenticated && input.phases.length === 0;
}

/**
 * Decides where `/settings` lands:
 * - Narrow viewports stay on `/settings` to render the grouped Master list directly.
 * - Wide viewports redirect to `silan-model` when a computer is connected, or `connections`
 *   so users without a connected computer never land on an empty page.
 */
export function resolveSettingsLanding(input: {
  readonly isNarrow: boolean;
  readonly hasConnectedEnvironment: boolean;
}): SettingsLandingDecision {
  if (input.isNarrow) {
    return { kind: "index" };
  }
  return {
    kind: "redirect",
    to: input.hasConnectedEnvironment ? "/settings/silan-model" : "/settings/connections",
  };
}

export function isNarrowSettingsViewport(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia(SILAN_SETTINGS_NARROW_MEDIA_QUERY).matches
  );
}

export function orderSettingsMobileGroups<
  Group extends { readonly paths: ReadonlyArray<SettingsPath> },
>(input: {
  readonly groups: ReadonlyArray<Group>;
  readonly hasConnectedEnvironment: boolean;
}): ReadonlyArray<Group> {
  if (input.hasConnectedEnvironment) {
    return input.groups;
  }
  const hasConnections = (group: Group) => group.paths.includes("/settings/connections");
  const hasLocalPath = (group: Group) => group.paths.some(isSettingsPathAvailableWithoutComputer);
  return input.groups.toSorted((left, right) => {
    const rank = (group: Group) => (hasConnections(group) ? 0 : hasLocalPath(group) ? 1 : 2);
    return rank(left) - rank(right);
  });
}
