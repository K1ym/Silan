import { describe, expect, it } from "vite-plus/test";

import {
  isOpaqueMachineHostname,
  resolveSilanMachineDisplayLabel,
} from "./silanMachineLabel.logic";

describe("resolveSilanMachineDisplayLabel", () => {
  it("replaces container hex hostname hashes and empty labels with the fallback name", () => {
    expect(resolveSilanMachineDisplayLabel("94f4171bf12b", "This machine")).toBe("This machine");
    expect(resolveSilanMachineDisplayLabel("94f4171bf12b".repeat(5) + "abcd", "这台机器")).toBe(
      "这台机器",
    );
    expect(resolveSilanMachineDisplayLabel("   ", "这台机器")).toBe("这台机器");
    expect(resolveSilanMachineDisplayLabel(null, "这台机器")).toBe("这台机器");
    expect(resolveSilanMachineDisplayLabel("T3 environment", "这台机器")).toBe("这台机器");
  });

  it("preserves user-recognizable host names", () => {
    expect(resolveSilanMachineDisplayLabel("MacBook Pro", "这台机器")).toBe("MacBook Pro");
    expect(resolveSilanMachineDisplayLabel("levps", "这台机器")).toBe("levps");
    expect(resolveSilanMachineDisplayLabel("Local", "这台机器")).toBe("Local");
    expect(isOpaqueMachineHostname("devbox-01")).toBe(false);
  });
});
