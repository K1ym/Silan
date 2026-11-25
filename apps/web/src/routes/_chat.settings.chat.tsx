import { createFileRoute } from "@tanstack/react-router";

import { ScheduledTasksSettings } from "../components/settings/ScheduledTasksSettings";
import {
  ChatSettingsPanel,
  NotificationsSettingsSection,
  ThreadsSettingsPanel,
} from "../components/settings/SettingsPanels";
import { SettingsPageContainer } from "../components/settings/settingsLayout";
import { VoiceSettingsPanel } from "../components/settings/VoiceSettingsPanel";

function ConsolidatedChatSettingsRoute() {
  return (
    <SettingsPageContainer>
      <NotificationsSettingsSection />
      <ChatSettingsPanel />
      <ThreadsSettingsPanel />
      <VoiceSettingsPanel />
      <ScheduledTasksSettings />
    </SettingsPageContainer>
  );
}

export const Route = createFileRoute("/_chat/settings/chat")({
  component: ConsolidatedChatSettingsRoute,
});
