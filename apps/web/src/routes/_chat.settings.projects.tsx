import { createFileRoute } from "@tanstack/react-router";

import { ProjectsSettings } from "../components/settings/ProjectsSettings";
import { DiffsSettingsPanel } from "../components/settings/SettingsPanels";
import { SettingsPageContainer } from "../components/settings/settingsLayout";
import { SourceControlSettingsPanel } from "../components/settings/SourceControlSettings";
import { WorktreesSettingsPanel } from "../components/settings/WorktreesSettings";

function ConsolidatedProjectsSettingsRoute() {
  return (
    <SettingsPageContainer>
      <ProjectsSettings />
      <WorktreesSettingsPanel />
      <SourceControlSettingsPanel />
      <DiffsSettingsPanel />
    </SettingsPageContainer>
  );
}

export const Route = createFileRoute("/_chat/settings/projects")({
  component: ConsolidatedProjectsSettingsRoute,
});
