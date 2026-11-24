import { createFileRoute } from "@tanstack/react-router";

import { SilanDelegationSettingsPanel } from "../silan/settings/SilanDelegationSettingsPanel";

export const Route = createFileRoute("/_chat/settings/delegation")({
  component: SilanDelegationSettingsPanel,
});
