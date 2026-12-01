type SilanMachineMenuMode = "hidden" | "connectEntry" | "switcher";

export function resolveSilanMachineMenuMode(input: {
  readonly environments: ReadonlyArray<{ readonly isPrimaryLocal: boolean }>;
  readonly isSignedInAccount: boolean;
}): SilanMachineMenuMode {
  if (input.environments.length === 0) {
    return "hidden";
  }
  if (input.isSignedInAccount || input.environments.length >= 2) {
    return "switcher";
  }
  return input.environments[0]!.isPrimaryLocal ? "connectEntry" : "switcher";
}

export function shouldShowManageDevicesAndAccount(input: {
  readonly environmentCount: number;
  readonly isSignedInAccount: boolean;
}): boolean {
  return input.isSignedInAccount || input.environmentCount > 1;
}
