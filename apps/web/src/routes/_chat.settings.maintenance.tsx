import { createFileRoute } from "@tanstack/react-router";

import { MaintenanceSettingsPanel } from "../components/settings/SettingsPanels";
import { SettingsPageContainer } from "../components/settings/settingsLayout";

function ConsolidatedMaintenanceSettingsRoute() {
  return (
    <SettingsPageContainer>
      <MaintenanceSettingsPanel />
    </SettingsPageContainer>
  );
}

export const Route = createFileRoute("/_chat/settings/maintenance")({
  component: ConsolidatedMaintenanceSettingsRoute,
});
