import { describe, expect, it } from "vite-plus/test";

import {
  resolveSilanMachineMenuMode,
  shouldShowManageDevicesAndAccount,
} from "./silanMachineMenu.logic";

describe("silanMachineMenu.logic", () => {
  it("hides when no environments exist", () => {
    expect(resolveSilanMachineMenuMode({ environments: [], isSignedInAccount: false })).toBe(
      "hidden",
    );
    expect(resolveSilanMachineMenuMode({ environments: [], isSignedInAccount: true })).toBe(
      "hidden",
    );
  });

  it("collapses to a light connect entry when only the local machine exists and signed out", () => {
    expect(
      resolveSilanMachineMenuMode({
        environments: [{ isPrimaryLocal: true }],
        isSignedInAccount: false,
      }),
    ).toBe("connectEntry");
  });

  it("expands to the full switcher when signed in, when 2+ machines exist, or for a single remote machine", () => {
    expect(
      resolveSilanMachineMenuMode({
        environments: [{ isPrimaryLocal: true }],
        isSignedInAccount: true,
      }),
    ).toBe("switcher");
    expect(
      resolveSilanMachineMenuMode({
        environments: [{ isPrimaryLocal: true }, { isPrimaryLocal: false }],
        isSignedInAccount: false,
      }),
    ).toBe("switcher");
    expect(
      resolveSilanMachineMenuMode({
        environments: [{ isPrimaryLocal: false }],
        isSignedInAccount: false,
      }),
    ).toBe("switcher");
  });

  it("shows the Manage devices & account row when signed in or when 2+ machines exist", () => {
    expect(
      shouldShowManageDevicesAndAccount({ environmentCount: 1, isSignedInAccount: false }),
    ).toBe(false);
    expect(
      shouldShowManageDevicesAndAccount({ environmentCount: 1, isSignedInAccount: true }),
    ).toBe(true);
    expect(
      shouldShowManageDevicesAndAccount({ environmentCount: 2, isSignedInAccount: false }),
    ).toBe(true);
  });
});
