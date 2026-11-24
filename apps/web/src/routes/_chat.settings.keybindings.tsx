import { createFileRoute } from "@tanstack/react-router";

import { KeybindingsSettingsPanel } from "../components/settings/KeybindingsSettings";
import { SettingsPageContainer } from "../components/settings/settingsLayout";
import { SnapShotSettings } from "../components/settings/SnapShotSettings";
import { isElectron } from "../env";

function ConsolidatedKeybindingsSettingsRoute() {
  return (
    <SettingsPageContainer>
      <KeybindingsSettingsPanel />
      {isElectron ? <SnapShotSettings /> : null}
    </SettingsPageContainer>
  );
}

export const Route = createFileRoute("/_chat/settings/keybindings")({
  component: ConsolidatedKeybindingsSettingsRoute,
});
