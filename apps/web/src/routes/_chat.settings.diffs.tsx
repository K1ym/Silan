import { createFileRoute } from "@tanstack/react-router";

import { DiffsSettingsPanel } from "../components/settings/SettingsPanels";
import { SettingsPageContainer } from "../components/settings/settingsLayout";
import { SourceControlSettingsPanel } from "../components/settings/SourceControlSettings";
import { WorktreesSettingsPanel } from "../components/settings/WorktreesSettings";

function ConsolidatedDiffsSettingsRoute() {
  return (
    <SettingsPageContainer>
      <WorktreesSettingsPanel />
      <SourceControlSettingsPanel />
      <DiffsSettingsPanel />
    </SettingsPageContainer>
  );
}

export const Route = createFileRoute("/_chat/settings/diffs")({
  component: ConsolidatedDiffsSettingsRoute,
});
