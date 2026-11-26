import { createFileRoute } from "@tanstack/react-router";

import {
  ChatSettingsPanel,
  NotificationsSettingsSection,
} from "../components/settings/SettingsPanels";
import { SettingsPageContainer } from "../components/settings/settingsLayout";

function ConsolidatedChatSettingsRoute() {
  return (
    <SettingsPageContainer>
      <NotificationsSettingsSection />
      <ChatSettingsPanel />
    </SettingsPageContainer>
  );
}

export const Route = createFileRoute("/_chat/settings/chat")({
  component: ConsolidatedChatSettingsRoute,
});
