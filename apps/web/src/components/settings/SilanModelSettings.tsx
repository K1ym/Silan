import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ServerSettings, SilanModelSettingsWrite } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { SilanModelCard } from "../../silan/onboarding/SilanModelCard";
import {
  createInitialSilanModelDraft,
  resolveSilanModelDraft,
  type SilanModelDraft,
  type SilanModelValidationError,
} from "../../silan/onboarding/silanModelCard.logic";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSettingsSearchTarget } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const AUTO_SAVE_DEBOUNCE_MS = 600;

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

  return (
    <section id={anchorId} ref={targetRef} tabIndex={-1}>
      <SilanModelSettingsCard key={environmentId} environmentId={environmentId} model={model} />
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
  const [autoSaveStatus, setAutoSaveStatus] = useState<"idle" | "saving" | "saved" | "error">(
    "idle",
  );
  const serializedModel = JSON.stringify(model);
  const [prevSerializedModel, setPrevSerializedModel] = useState(serializedModel);
  const debounceTimerRef = useRef<number | null>(null);
  const pendingPayloadRef = useRef<SilanModelSettingsWrite | null | undefined>(undefined);
  const savingRef = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears pending debounce timer on unmount
  useEffect(() => {
    return () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
    };
  }, []);

  if (serializedModel !== prevSerializedModel) {
    setPrevSerializedModel(serializedModel);
    if (model === null) {
      setDraft(createInitialSilanModelDraft(null));
    }
  }

  const persist = async (next: SilanModelSettingsWrite | null): Promise<boolean> => {
    if (!canEdit) return false;
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (savingRef.current) {
      pendingPayloadRef.current = next;
      return true;
    }
    savingRef.current = true;
    setSaving(true);
    setAutoSaveStatus("saving");
    const result = await update({ environmentId, input: { model: next } });
    savingRef.current = false;
    setSaving(false);

    if (result._tag === "Success") {
      setAutoSaveStatus("saved");
      if (next === null) {
        setDraft(createInitialSilanModelDraft(null));
      } else {
        setDraft((prev) => ({ ...prev, keyDraft: "", clearKey: false }));
      }
      if (pendingPayloadRef.current !== undefined) {
        const queued = pendingPayloadRef.current;
        pendingPayloadRef.current = undefined;
        return persist(queued);
      }
      return true;
    }

    setAutoSaveStatus("error");
    pendingPayloadRef.current = undefined;
    return false;
  };

  const scheduleAutoSave = (nextDraft: SilanModelDraft, immediate: boolean) => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const resolution = resolveSilanModelDraft(nextDraft, {
      savedModel: model,
      allowEmptyExit: false,
    });
    if (resolution.kind !== "valid") return;

    if (immediate) {
      void persist(resolution.value);
      return;
    }

    debounceTimerRef.current = window.setTimeout(() => {
      debounceTimerRef.current = null;
      void persist(resolution.value);
    }, AUTO_SAVE_DEBOUNCE_MS);
  };

  return (
    <div className="space-y-2">
      <SilanModelCard
        mode="settings"
        environmentId={environmentId}
        savedModel={model}
        draft={draft}
        onDraftChange={(next, options) => {
          setAutoSaveStatus("idle");
          setDraft(next);
          if (model !== null) {
            scheduleAutoSave(next, options?.immediateSave === true);
          }
        }}
        validationError={validationError}
        onValidationErrorChange={setValidationError}
        saving={saving}
        autoSaveStatus={autoSaveStatus}
        onAutoSave={(value) => persist(value)}
        onResetToFallback={() => void persist(null)}
      />
      {autoSaveStatus === "error" ? (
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
