import { AuthSettingsWriteScope } from "@t3tools/contracts";
import { createFileRoute } from "@tanstack/react-router";

import { SettingsPageContainer } from "../components/settings/settingsLayout";
import { useSettingsScope } from "../components/settings/SettingsScopeContext";
import { UsageProviderSettings } from "../components/settings/UsageProviderSettings";
import { useEnvironmentSettings } from "../hooks/useSettings";
import { SilanUsageSettingsPanel } from "../silan/settings/SilanUsageSettingsPanel";
import { useEnvironmentScope } from "../state/session";

function EnvironmentUsageLimitSources({
  environmentId,
  environmentLabel,
}: {
  readonly environmentId: NonNullable<
    ReturnType<typeof useSettingsScope>["environment"]
  >["environmentId"];
  readonly environmentLabel: string;
}) {
  const settings = useEnvironmentSettings(environmentId);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  return (
    <UsageProviderSettings
      key={environmentId}
      environmentId={environmentId}
      environmentLabel={environmentLabel}
      sources={settings.usageLimitSources}
      readOnly={!canWrite}
    />
  );
}

function ConsolidatedUsageSettingsRoute() {
  const { environment } = useSettingsScope();
  return (
    <SettingsPageContainer>
      <SilanUsageSettingsPanel />
      {environment ? (
        <EnvironmentUsageLimitSources
          environmentId={environment.environmentId}
          environmentLabel={environment.label}
        />
      ) : null}
    </SettingsPageContainer>
  );
}

export const Route = createFileRoute("/_chat/settings/usage")({
  component: ConsolidatedUsageSettingsRoute,
});
