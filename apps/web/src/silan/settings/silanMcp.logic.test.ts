import { describe, expect, it } from "vite-plus/test";

import {
  mcpToolAccessPatch,
  resolveMcpToolAccessMode,
  summarizeMcpServerTools,
} from "./silanMcp.logic";

describe("silanMcp.logic", () => {
  it("maps tool state to 3-state access modes and guards write-required tools", () => {
    const readTool = {
      name: "search_issues",
      enabled: true,
      category: "read" as const,
      requiresWrite: false,
    };
    const writeRequiredTool = {
      name: "create_pull_request",
      enabled: true,
      category: "read" as const,
      requiresWrite: true,
    };
    const disabledTool = {
      name: "delete_branch",
      enabled: false,
      category: "write" as const,
      requiresWrite: true,
    };

    expect(resolveMcpToolAccessMode(readTool)).toBe("readOnly");
    expect(resolveMcpToolAccessMode(writeRequiredTool)).toBe("readWrite");
    expect(resolveMcpToolAccessMode(disabledTool)).toBe("disabled");

    expect(mcpToolAccessPatch(readTool, "readWrite")).toEqual({
      enabled: true,
      category: "write",
    });
    expect(mcpToolAccessPatch(writeRequiredTool, "readOnly")).toEqual({
      enabled: true,
      category: "write",
    });
    expect(mcpToolAccessPatch(writeRequiredTool, "disabled")).toEqual({
      enabled: false,
      category: "write",
    });

    expect(summarizeMcpServerTools([readTool, writeRequiredTool, disabledTool])).toEqual({
      total: 3,
      readOnly: 1,
      readWrite: 1,
      disabled: 1,
    });
  });
});
