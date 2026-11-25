import { useAtomValue } from "@effect/atom-react";
import { AuthSettingsWriteScope } from "@t3tools/contracts";
import { createFileRoute } from "@tanstack/react-router";
import { T, useGT } from "gt-react";

import { SettingsPageContainer } from "../components/settings/settingsLayout";
import { useSettingsScope } from "../components/settings/SettingsScopeContext";
import { SettingsEnvironmentScopePill } from "../components/settings/SettingsScopeSentence";
import { SilanModelSettings } from "../components/settings/SilanModelSettings";
import { TextGeneratorsSettings } from "../components/settings/TextGeneratorsSettings";
import { useEnvironmentSettings } from "../hooks/useSettings";
import { useManagedPolicy } from "../state/managedPolicy";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../state/server";
import { useEnvironmentScope } from "../state/session";

function SettingsSilanModelRoute() {
  const gt = useGT();
  const { environment, scope } = useSettingsScope();

  if (!environment) {
    return (
      <SettingsPageContainer>
        <p className="text-sm text-muted-foreground">
          {scope.kind === "environment"
            ? gt("Reconnect {label} to configure her model.", { label: scope.label })
            : gt("Connect an environment to configure her model.")}
        </p>
      </SettingsPageContainer>
    );
  }

  return (
    <EnvironmentSilanModelRoute
      key={environment.environmentId}
      environmentId={environment.environmentId}
      environmentLabel={environment.label}
    />
  );
}

function EnvironmentSilanModelRoute({
  environmentId,
  environmentLabel,
}: {
  readonly environmentId: NonNullable<
    ReturnType<typeof useSettingsScope>["environment"]
  >["environmentId"];
  readonly environmentLabel: string;
}) {
  const settings = useEnvironmentSettings(environmentId);
  const serverProviders =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const managedPolicy = useManagedPolicy(environmentId);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);

  return (
    <SettingsPageContainer
      hideScopeSentence
      className="max-w-[788px] gap-5 pt-7 2xl:max-w-[868px] 2xl:gap-6 2xl:pt-9"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 px-0.5">
        <div className="min-w-0 flex-1">
          <h1
            data-silan-settings-display=""
            className="text-2xl leading-tight font-medium tracking-tight text-foreground"
          >
            <T>Her model</T>
          </h1>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            <T>
              Configure the API source you talk to Silan with, fetch its model list, and import
              models into the composer switcher (separate from Coding providers).
            </T>
          </p>
        </div>
        <SettingsEnvironmentScopePill />
      </div>

      <SilanModelSettings environmentId={environmentId} model={settings.silanModel} />

      {/* Title & commit text generation sources stay available below her primary chat model. */}
      {managedPolicy?.limits?.providers?.allowedDrivers === undefined ? (
        <TextGeneratorsSettings
          key={`text-generators:${environmentId}`}
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          providers={serverProviders}
          readOnly={!canWrite}
        />
      ) : null}
    </SettingsPageContainer>
  );
}

export const Route = createFileRoute("/_chat/settings/silan-model")({
  component: SettingsSilanModelRoute,
});
