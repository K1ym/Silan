import { createFileRoute } from "@tanstack/react-router";

import { SilanUsageSettingsPanel } from "../silan/settings/SilanUsageSettingsPanel";

export const Route = createFileRoute("/_chat/settings/usage")({
  component: SilanUsageSettingsPanel,
});
