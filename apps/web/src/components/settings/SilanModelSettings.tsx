import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ServerSettings, SilanModelSettingsWrite } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { SilanModelCard } from "../../silan/onboarding/SilanModelCard";
import { writeImportedSilanModels } from "../../silan/onboarding/silanImportedModels";
import {
  createInitialSilanModelDraft,
  resolveSilanModelDraft,
  type SilanModelValidationError,
} from "../../silan/onboarding/silanModelCard.logic";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSettingsSearchTarget } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function SilanModelSettings({
  environmentId,
  model,
}: {
  readonly environmentId: EnvironmentId;
  readonly model: ServerSettings["silanModel"];
}) {
  const searchableSetting = useSearchableSetting();
  const anchorId = searchableSetting("silan-model").id;
  const targetRef = useSettingsSearchTarget<HTMLElement>(anchorId);
  const supportsModelSettings = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.silanModelSettings === true,
  );
  if (!supportsModelSettings) return null;

  const { apiKey, ...config } = model ?? { apiKey: "" };
  const keyConfigured = apiKey !== "";
  return (
    <section id={anchorId} ref={targetRef} tabIndex={-1}>
      <SilanModelSettingsCard
        key={JSON.stringify([environmentId, config, keyConfigured])}
        environmentId={environmentId}
        model={model}
      />
    </section>
  );
}

function SilanModelSettingsCard({
  environmentId,
  model,
}: {
  readonly environmentId: EnvironmentId;
  readonly model: ServerSettings["silanModel"];
}) {
  const gt = useGT();
  const command = serverEnvironment.updateSilanModelSettings;
  const canEdit = useAtomValue(command.permissionAtom(environmentId));
  const update = useAtomCommand(command, { reportFailure: false });

  const [draft, setDraft] = useState(() => createInitialSilanModelDraft(model));
  const [validationError, setValidationError] = useState<SilanModelValidationError | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);

  const persist = async (next: SilanModelSettingsWrite | null) => {
    if (saving || !canEdit) return;
    setSaving(true);
    setSaveError(false);
    const result = await update({ environmentId, input: { model: next } });
    setSaving(false);
    if (result._tag === "Success") {
      if (next === null && model?.baseUrl) {
        writeImportedSilanModels(environmentId, model.baseUrl, []);
      }
      setDraft((prev) => ({ ...prev, keyDraft: "", clearKey: false }));
    } else {
      setSaveError(true);
    }
  };

  const handleSave = () => {
    const resolution = resolveSilanModelDraft(draft, {
      savedModel: model,
      allowEmptyExit: false,
    });
    if (resolution.kind !== "valid") {
      setValidationError(resolution.kind === "invalid" ? resolution.error : "missingModel");
      return;
    }
    void persist(resolution.value);
  };

  return (
    <div className="space-y-2">
      <SilanModelCard
        mode="settings"
        environmentId={environmentId}
        savedModel={model}
        draft={draft}
        onDraftChange={(next) => {
          setSaveError(false);
          setDraft(next);
        }}
        validationError={validationError}
        onValidationErrorChange={setValidationError}
        saving={saving}
        onSaveSettings={handleSave}
        onResetToFallback={() => void persist(null)}
      />
      {saveError ? (
        <p role="alert" className="px-1 text-xs text-destructive-foreground">
          <T>Could not save Silan model settings. Check the connection and try again.</T>
        </p>
      ) : model === null ? (
        <p className="px-1 text-xs text-muted-foreground">
          {gt(
            "Using this machine''s text generation model until you save a dedicated Silan model.",
          )}
        </p>
      ) : null}
    </div>
  );
}
