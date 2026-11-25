import { createFileRoute } from "@tanstack/react-router";

import { ArchivedThreadsPanel } from "../components/settings/ArchivedThreadsPanel";
import { LabsSettingsPanel } from "../components/settings/LabsSettingsPanel";
import { MaintenanceSettingsPanel } from "../components/settings/SettingsPanels";
import { SettingsPageContainer } from "../components/settings/settingsLayout";

function ConsolidatedMaintenanceSettingsRoute() {
  return (
    <SettingsPageContainer>
      <MaintenanceSettingsPanel />
      <ArchivedThreadsPanel />
      <LabsSettingsPanel />
    </SettingsPageContainer>
  );
}

export const Route = createFileRoute("/_chat/settings/maintenance")({
  component: ConsolidatedMaintenanceSettingsRoute,
});
