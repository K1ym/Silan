import {
  resolveSilanSurfaceGate,
  type resolveSilanEnvironment,
  type SilanSurfaceGate,
} from "@t3tools/client-runtime/state/silan";

export type SilanUnconnectedNowMode = "connected" | "signed-out" | "signed-in-no-computer";

export interface SilanUnconnectedSidebarInput {
  readonly surfaceGate: SilanSurfaceGate;
  readonly cloudEnabled: boolean;
  readonly clerkLoaded: boolean;
  readonly clerkSignedIn: boolean;
}

export type SilanUnconnectedSkeletonCaption = "connect-to-unlock" | "sync-when-online";

export function isSilanComputerGated(
  selection: ReturnType<typeof resolveSilanEnvironment>,
): boolean {
  return resolveSilanSurfaceGate(selection, true) === "no-computer";
}

export function resolveSilanUnconnectedNowMode(
  input: SilanUnconnectedSidebarInput,
): SilanUnconnectedNowMode {
  if (input.surfaceGate !== "no-computer") {
    return "connected";
  }
  if (input.cloudEnabled && !input.clerkSignedIn) {
    return "signed-out";
  }
  return "signed-in-no-computer";
}

export function resolveSilanUnconnectedSkeletonCaption(
  mode: Exclude<SilanUnconnectedNowMode, "connected">,
): SilanUnconnectedSkeletonCaption {
  return mode === "signed-out" ? "connect-to-unlock" : "sync-when-online";
}
