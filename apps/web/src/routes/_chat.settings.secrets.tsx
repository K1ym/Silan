import { createFileRoute } from "@tanstack/react-router";

import { SilanCredentialsSettingsPanel } from "../silan/settings/SilanCredentialsSettingsPanel";

export const Route = createFileRoute("/_chat/settings/secrets")({
  component: SilanCredentialsSettingsPanel,
});
