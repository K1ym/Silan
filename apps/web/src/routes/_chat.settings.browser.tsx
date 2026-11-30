import { createFileRoute } from "@tanstack/react-router";

import {
  BrowserSettingsPanel,
  DevicesSettingsPanel,
} from "../components/settings/IntegrationsSettings";
import { SettingsPageContainer } from "../components/settings/settingsLayout";

function ConsolidatedBrowserSettingsRoute() {
  return (
    <SettingsPageContainer>
      <BrowserSettingsPanel />
      <DevicesSettingsPanel />
    </SettingsPageContainer>
  );
}

export const Route = createFileRoute("/_chat/settings/browser")({
  component: ConsolidatedBrowserSettingsRoute,
});
