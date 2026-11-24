import type { SilanConfigureMcpResult, SilanMcpCategory } from "@t3tools/contracts/silan/mcp";

export type SilanMcpToolAccessMode = "readOnly" | "readWrite" | "disabled";

type SilanMcpToolItem = SilanConfigureMcpResult["servers"][number]["tools"][number];

export function resolveMcpToolAccessMode(tool: SilanMcpToolItem): SilanMcpToolAccessMode {
  if (!tool.enabled) return "disabled";
  return tool.category === "write" || tool.requiresWrite ? "readWrite" : "readOnly";
}

export function mcpToolAccessPatch(
  tool: SilanMcpToolItem,
  mode: SilanMcpToolAccessMode,
): { readonly enabled: boolean; readonly category: SilanMcpCategory } {
  if (mode === "disabled") {
    return {
      enabled: false,
      category: tool.requiresWrite ? "write" : tool.category,
    };
  }
  if (mode === "readOnly" && !tool.requiresWrite) {
    return { enabled: true, category: "read" };
  }
  return { enabled: true, category: "write" };
}

export function summarizeMcpServerTools(tools: ReadonlyArray<SilanMcpToolItem>): {
  readonly total: number;
  readonly readOnly: number;
  readonly readWrite: number;
  readonly disabled: number;
} {
  let readOnly = 0;
  let readWrite = 0;
  let disabled = 0;
  for (const tool of tools) {
    const mode = resolveMcpToolAccessMode(tool);
    if (mode === "readOnly") readOnly += 1;
    else if (mode === "readWrite") readWrite += 1;
    else disabled += 1;
  }
  return { total: tools.length, readOnly, readWrite, disabled };
}
