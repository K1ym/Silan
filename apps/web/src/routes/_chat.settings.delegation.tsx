import { createFileRoute } from "@tanstack/react-router";

import { SettingsPageContainer } from "../components/settings/settingsLayout";
import { SilanDelegationSettingsPanel } from "../silan/settings/SilanDelegationSettingsPanel";
import { SilanMcpSettingsPanel } from "../silan/settings/SilanMcpSettingsPanel";

function ConsolidatedDelegationSettingsRoute() {
  return (
    <SettingsPageContainer>
      <SilanDelegationSettingsPanel />
      <SilanMcpSettingsPanel />
    </SettingsPageContainer>
  );
}

export const Route = createFileRoute("/_chat/settings/delegation")({
  component: ConsolidatedDelegationSettingsRoute,
});
