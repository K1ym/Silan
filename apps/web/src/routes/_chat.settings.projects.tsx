import { createFileRoute } from "@tanstack/react-router";

import { BrowserSettingsPanel } from "../components/settings/IntegrationsSettings";
import {
  DiffsSettingsPanel,
  RepositoryDirectorySettingsSection,
} from "../components/settings/SettingsPanels";
import { SettingsPageContainer } from "../components/settings/settingsLayout";
import { SourceControlSettingsPanel } from "../components/settings/SourceControlSettings";
import { WorktreesSettingsPanel } from "../components/settings/WorktreesSettings";

function ConsolidatedProjectsSettingsRoute() {
  return (
    <SettingsPageContainer>
      <RepositoryDirectorySettingsSection />
      <SourceControlSettingsPanel />
      <WorktreesSettingsPanel />
      <DiffsSettingsPanel />
      <BrowserSettingsPanel />
    </SettingsPageContainer>
  );
}

export const Route = createFileRoute("/_chat/settings/projects")({
  component: ConsolidatedProjectsSettingsRoute,
});
