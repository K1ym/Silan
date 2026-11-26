import { createFileRoute } from "@tanstack/react-router";

import { KeybindingsSettingsPanel } from "../components/settings/KeybindingsSettings";
import { SettingsPageContainer } from "../components/settings/settingsLayout";

function ConsolidatedKeybindingsSettingsRoute() {
  return (
    <SettingsPageContainer>
      <KeybindingsSettingsPanel />
    </SettingsPageContainer>
  );
}

export const Route = createFileRoute("/_chat/settings/keybindings")({
  component: ConsolidatedKeybindingsSettingsRoute,
});
