import { createFileRoute } from "@tanstack/react-router";

import { ScheduledTasksSettings } from "../components/settings/ScheduledTasksSettings";
import { ChatSettingsPanel, ThreadsSettingsPanel } from "../components/settings/SettingsPanels";
import { SettingsPageContainer } from "../components/settings/settingsLayout";

function ConsolidatedChatSettingsRoute() {
  return (
    <SettingsPageContainer>
      <ChatSettingsPanel />
      <ThreadsSettingsPanel />
      <ScheduledTasksSettings />
    </SettingsPageContainer>
  );
}

export const Route = createFileRoute("/_chat/settings/chat")({
  component: ConsolidatedChatSettingsRoute,
});
