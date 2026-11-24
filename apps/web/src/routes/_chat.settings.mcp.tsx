import { createFileRoute } from "@tanstack/react-router";

import { SilanMcpSettingsPanel } from "../silan/settings/SilanMcpSettingsPanel";

export const Route = createFileRoute("/_chat/settings/mcp")({
  component: SilanMcpSettingsPanel,
});
