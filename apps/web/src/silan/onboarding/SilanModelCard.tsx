import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  SILAN_FIRST_OUTPUT_TIMEOUT_MAX_SECONDS,
  SILAN_FIRST_OUTPUT_TIMEOUT_MIN_SECONDS,
  SilanReasoningEffort,
  type EnvironmentId,
  type ServerSettings,
  type SilanModelProtocol,
  type SilanModelSettingsWrite,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import {
  AlertTriangleIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  KeyRoundIcon,
  RefreshCwIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  StarIcon,
} from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";

import { ModelVendorIcon, SilanPresetIcon } from "../../components/silan/ModelVendorIcon";
import { Button, InlineButton } from "../../components/ui/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Spinner } from "../../components/ui/spinner";
import { cn } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { ScrubField } from "./ScrubField";
import { silanIconSmallUrl } from "./SilanBrandMarks";
import {
  applySilanModelPreset,
  buildSilanModelPickerList,
  canReuseSavedSilanApiKey,
  formatEndpointDisplay,
  formatModelTestSeconds,
  formatSilanModelSummary,
  inferSilanModelCapabilities,
  pickAutoDefaultSilanModel,
  requiresSilanApiKey,
  resolveSilanModelDraft,
  sanitizeModelTestError,
  selectAllSilanModels,
  setDefaultSilanModel,
  SILAN_MODEL_PRESETS,
  silanRunBudgetMinutes,
  toggleSelectedSilanModel,
  type SilanModelDraft,
  type SilanModelPresetId,
  type SilanModelValidationError,
} from "./silanModelCard.logic";
import "./silanOnboarding.css";

export type SilanModelPingState =
  | { readonly status: "idle" }
  | { readonly status: "testing" }
  | { readonly status: "connected"; readonly seconds: string }
  | { readonly status: "failed"; readonly detail: string };

export interface SilanModelCardProps {
  /** `"settings"` renders the 3-layer progressive disclosure card; `"picker"` renders the streamlined onboarding Layer 1 + on-demand Layer 2 card. */
  readonly mode: "onboarding" | "settings" | "picker";
  readonly environmentId: EnvironmentId;
  readonly savedModel: ServerSettings["silanModel"];
  readonly draft: SilanModelDraft;
  readonly onDraftChange: (
    next: SilanModelDraft,
    options?: { readonly immediateSave?: boolean },
  ) => void;
  readonly validationError: SilanModelValidationError | null;
  readonly onValidationErrorChange: (error: SilanModelValidationError | null) => void;
  readonly title?: ReactNode;
  readonly subtitle?: ReactNode;
  readonly showProtocol?: boolean;
  readonly showAdvanced?: boolean;
  readonly onPingChange?: (ping: SilanModelPingState) => void;
  readonly saving?: boolean;
  readonly autoSaveStatus?: "idle" | "saving" | "saved" | "error";
  readonly onAutoSave?: (value: SilanModelSettingsWrite) => Promise<boolean> | void;
  readonly onSaveSettings?: () => void;
  readonly onResetToFallback?: () => void;
  readonly className?: string;
}

export function SilanModelCard({
  mode,
  environmentId,
  savedModel,
  draft,
  onDraftChange,
  validationError,
  onValidationErrorChange,
  title,
  subtitle,
  showProtocol,
  showAdvanced,
  onPingChange,
  saving = false,
  autoSaveStatus = "idle",
  onAutoSave,
  onSaveSettings,
  onResetToFallback,
  className,
}: SilanModelCardProps) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const canEdit = useAtomValue(
    serverEnvironment.updateSilanModelSettings.permissionAtom(environmentId),
  );
  const canTest = useAtomValue(serverEnvironment.listSilanModels.permissionAtom(environmentId));
  const keyConfigured = savedModel !== null && savedModel.apiKey !== "";
  const isConfigured =
    savedModel !== null || (draft.model.trim() !== "" && draft.models.length > 0);

  const [ping, setPing] = useState<SilanModelPingState>({ status: "idle" });
  const [fetchingModels, setFetchingModels] = useState(false);
  const [verifyingManual, setVerifyingManual] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [discoveredModels, setDiscoveredModels] = useState<ReadonlyArray<string>>([]);
  const [pickerQuery, setPickerQuery] = useState("");
  const [layer2Open, setLayer2Open] = useState(false);
  const [layer3Open, setLayer3Open] = useState(false);
  const [urlEditorOpen, setUrlEditorOpen] = useState(() => draft.preset === "custom");
  const [manualInputOpen, setManualInputOpen] = useState(false);
  const [manualModelDraft, setManualModelDraft] = useState("");
  const testingRef = useRef(false);
  const fetchingRef = useRef(false);

  const selectedModels = draft.models;
  const isSettingsMode = mode === "settings";
  const resolvedShowAdvanced = showAdvanced ?? isSettingsMode;
  const resolvedShowProtocol = showProtocol ?? isSettingsMode;

  const updatePing = (next: SilanModelPingState) => {
    setPing(next);
    onPingChange?.(next);
  };

  const commitDraft = (next: SilanModelDraft, options?: { readonly immediateSave?: boolean }) => {
    onValidationErrorChange(null);
    setFetchError(null);
    if (ping.status === "connected" || ping.status === "failed") {
      updatePing({ status: "idle" });
    }
    onDraftChange(next, options);
  };

  const updateDraft = (
    patch: Partial<SilanModelDraft>,
    options?: { readonly immediateSave?: boolean },
  ) => {
    commitDraft({ ...draft, ...patch }, options);
  };

  const tryAutoSaveDraft = async (nextDraft: SilanModelDraft): Promise<boolean> => {
    if (!onAutoSave) return false;
    const resolution = resolveSilanModelDraft(nextDraft, {
      savedModel,
      allowEmptyExit: false,
    });
    if (resolution.kind !== "valid") return false;
    const ok = await onAutoSave(resolution.value);
    return ok !== false;
  };

  const handlePresetClick = (presetId: SilanModelPresetId) => {
    onValidationErrorChange(null);
    setFetchError(null);
    setDiscoveredModels([]);
    if (ping.status === "connected" || ping.status === "failed") {
      updatePing({ status: "idle" });
    }
    if (presetId === "custom") {
      setUrlEditorOpen(true);
    } else {
      setUrlEditorOpen(false);
    }
    const nextDraft = applySilanModelPreset(draft, presetId);
    onDraftChange(nextDraft, { immediateSave: false });
  };

  const handleProtocolClick = (protocol: SilanModelProtocol) => {
    if (draft.protocol === protocol) return;
    updateDraft({ protocol }, { immediateSave: true });
  };

  const resolveListModelsApiKey = (
    baseUrl: string,
  ):
    | { readonly ok: true; readonly apiKey?: string | null; readonly rawKey: string }
    | { readonly ok: false } => {
    const typedKey = draft.keyDraft.trim();
    if (draft.clearKey) {
      return { ok: true, apiKey: null, rawKey: "" };
    }
    if (typedKey !== "") {
      return { ok: true, apiKey: typedKey, rawKey: typedKey };
    }
    if (canReuseSavedSilanApiKey(savedModel, baseUrl, draft.clearKey)) {
      return { ok: true, rawKey: "" };
    }
    if (requiresSilanApiKey(baseUrl)) {
      return { ok: false };
    }
    return { ok: true, apiKey: null, rawKey: "" };
  };

  const runConnectAndFetch = async (options?: { readonly expandPickerOnSuccess?: boolean }) => {
    if (fetchingRef.current || !canTest) return;
    const baseUrl = draft.baseUrl.trim();
    try {
      const parsed = new URL(baseUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        onValidationErrorChange("invalidBaseUrl");
        setUrlEditorOpen(true);
        return;
      }
    } catch {
      onValidationErrorChange("invalidBaseUrl");
      setUrlEditorOpen(true);
      return;
    }

    const keyResolution = resolveListModelsApiKey(baseUrl);
    if (!keyResolution.ok) {
      onValidationErrorChange("missingApiKey");
      return;
    }

    fetchingRef.current = true;
    setFetchingModels(true);
    setFetchError(null);
    const startedAt = Date.now();
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.listSilanModels,
      {
        environmentId,
        input: {
          protocol: draft.protocol,
          baseUrl,
          ...(keyResolution.apiKey !== undefined ? { apiKey: keyResolution.apiKey } : {}),
        },
      },
      { reportFailure: false },
    );
    fetchingRef.current = false;
    setFetchingModels(false);

    if (result._tag === "Success") {
      const ids = result.value.models.map((entry) => entry.id);
      setDiscoveredModels(ids);
      setPickerQuery("");
      updatePing({
        status: "connected",
        seconds: formatModelTestSeconds(Date.now() - startedAt),
      });
      if (ids.length === 0) {
        setFetchError(gt("Endpoint returned no models. Enter a model ID below to verify and use."));
        setManualInputOpen(true);
        return;
      }

      const chosenDefault = pickAutoDefaultSilanModel(ids, draft.preset, draft.model);
      const nextSelected =
        selectedModels.length > 0
          ? setDefaultSilanModel(selectedModels, chosenDefault)
          : setDefaultSilanModel([], chosenDefault);
      const nextDraft: SilanModelDraft = {
        ...draft,
        model: nextSelected.defaultModel,
        models: nextSelected.selectedModels,
      };
      onDraftChange(nextDraft, { immediateSave: false });
      await tryAutoSaveDraft(nextDraft);
      if (options?.expandPickerOnSuccess) {
        setLayer2Open(true);
      }
      return;
    }

    const detail = sanitizeModelTestError(
      formatEnvironmentQueryError(result.cause),
      keyResolution.rawKey,
    );
    setFetchError(detail);
    setManualInputOpen(true);
    if (!manualModelDraft.trim() && draft.model.trim()) {
      setManualModelDraft(draft.model.trim());
    }
  };

  const runVerifyAndUseManualModel = async () => {
    const candidate = (manualModelDraft.trim() || draft.model.trim()).trim();
    if (!candidate) {
      onValidationErrorChange("missingModel");
      return;
    }
    const baseUrl = draft.baseUrl.trim();
    const keyResolution = resolveListModelsApiKey(baseUrl);
    if (!keyResolution.ok) {
      onValidationErrorChange("missingApiKey");
      return;
    }

    const nextSelection = setDefaultSilanModel(selectedModels, candidate);
    const nextDraft: SilanModelDraft = {
      ...draft,
      model: nextSelection.defaultModel,
      models: nextSelection.selectedModels,
    };

    if (canTest) {
      setVerifyingManual(true);
      const startedAt = Date.now();
      const result = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.listSilanModels,
        {
          environmentId,
          input: {
            protocol: draft.protocol,
            baseUrl,
            ...(keyResolution.apiKey !== undefined ? { apiKey: keyResolution.apiKey } : {}),
            testModel: candidate,
          },
        },
        { reportFailure: false },
      );
      setVerifyingManual(false);

      if (result._tag === "Success") {
        if (result.value.models.length > 0) {
          setDiscoveredModels(result.value.models.map((entry) => entry.id));
        }
        setFetchError(null);
        setManualModelDraft("");
        setManualInputOpen(false);
        updatePing({
          status: "connected",
          seconds: formatModelTestSeconds(Date.now() - startedAt),
        });
        onDraftChange(nextDraft, { immediateSave: false });
        await tryAutoSaveDraft(nextDraft);
        return;
      }

      const detail = sanitizeModelTestError(
        formatEnvironmentQueryError(result.cause),
        keyResolution.rawKey,
      );
      updatePing({ status: "failed", detail });
      setFetchError(detail);
      return;
    }

    setFetchError(null);
    setManualModelDraft("");
    setManualInputOpen(false);
    onDraftChange(nextDraft, { immediateSave: true });
  };

  const runConnectivityTest = async () => {
    if (testingRef.current || !canTest) return;
    const resolution = resolveSilanModelDraft(draft, {
      savedModel,
      allowEmptyExit: false,
    });
    if (resolution.kind !== "valid") {
      onValidationErrorChange(resolution.kind === "invalid" ? resolution.error : "missingModel");
      return;
    }

    const baseUrl = draft.baseUrl.trim();
    const keyResolution = resolveListModelsApiKey(baseUrl);
    if (!keyResolution.ok) {
      onValidationErrorChange("missingApiKey");
      return;
    }

    testingRef.current = true;
    updatePing({ status: "testing" });
    const startedAt = Date.now();
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.listSilanModels,
      {
        environmentId,
        input: {
          protocol: draft.protocol,
          baseUrl,
          ...(keyResolution.apiKey !== undefined ? { apiKey: keyResolution.apiKey } : {}),
          testModel: draft.model.trim(),
        },
      },
      { reportFailure: false },
    );
    testingRef.current = false;

    if (result._tag === "Success") {
      if (result.value.models.length > 0) {
        setDiscoveredModels(result.value.models.map((entry) => entry.id));
      }
      setFetchError(null);
      updatePing({
        status: "connected",
        seconds: formatModelTestSeconds(Date.now() - startedAt),
      });
      return;
    }

    const detail = sanitizeModelTestError(
      formatEnvironmentQueryError(result.cause),
      keyResolution.rawKey,
    );
    updatePing({ status: "failed", detail });
  };

  const activePreset = SILAN_MODEL_PRESETS.find((preset) => preset.id === draft.preset);
  const modelPlaceholder = activePreset?.suggestedModel || "gpt-5.4";
  const keyOptional = !requiresSilanApiKey(draft.baseUrl);
  const efforts: Record<SilanReasoningEffort | "default", string> = {
    default: gt("Model default"),
    none: gt("None"),
    minimal: gt("Minimal"),
    low: gt("Low"),
    medium: gt("Medium"),
    high: gt("High"),
    xhigh: gt("Extra high"),
  };

  const validationMessage = (() => {
    switch (validationError) {
      case "invalidBaseUrl":
        return gt("Enter an HTTP or HTTPS base URL.");
      case "missingModel":
        return gt("Enter a model ID.");
      case "missingApiKey":
        return gt("Enter an API key.");
      case "invalidTokenLimits":
        return gt("Context window and max output must be positive integers.");
      case "invalidTimeout":
        return gt("Wait for first words must be between {min} and {max} seconds.", {
          min: SILAN_FIRST_OUTPUT_TIMEOUT_MIN_SECONDS,
          max: SILAN_FIRST_OUTPUT_TIMEOUT_MAX_SECONDS,
        });
      case null:
        return null;
    }
  })();

  const budgetMinutes = silanRunBudgetMinutes(draft.firstOutputTimeoutSeconds);

  const pickerModels = buildSilanModelPickerList({
    fetchedModels: discoveredModels,
    selectedModels,
    defaultModel: draft.model,
  });
  const normalizedPickerQuery = pickerQuery.trim().toLowerCase();
  const filteredPickerModels = normalizedPickerQuery
    ? pickerModels.filter((modelId) => modelId.toLowerCase().includes(normalizedPickerQuery))
    : pickerModels;

  // Compact Layer 1 list shows only imported models + active default model.
  const importedLayer1Models = buildSilanModelPickerList({
    fetchedModels: [],
    selectedModels,
    defaultModel: draft.model,
  });

  const summaryInfo = formatSilanModelSummary(
    {
      preset: draft.preset,
      baseUrl: draft.baseUrl,
      model: draft.model.trim() || modelPlaceholder,
    },
    m,
  );
  const hostDisplay =
    formatEndpointDisplay(draft.baseUrl, false) ||
    summaryInfo?.providerLabel ||
    gt("OpenAI-compatible");
  const presetUrlDisplay = formatEndpointDisplay(draft.baseUrl, true);

  const handleToggleModel = (modelId: string) => {
    const next = toggleSelectedSilanModel(selectedModels, modelId, draft.model);
    updateDraft({ models: next.selectedModels, model: next.defaultModel }, { immediateSave: true });
  };

  const handleImportAll = () => {
    const next = selectAllSilanModels(
      filteredPickerModels.length > 0 ? filteredPickerModels : pickerModels,
      draft.model,
    );
    updateDraft(
      {
        models: next.selectedModels,
        ...(next.defaultModel ? { model: next.defaultModel } : {}),
      },
      { immediateSave: true },
    );
  };

  const handleClearSelection = () => {
    updateDraft({ models: [] }, { immediateSave: false });
  };

  const handleSetDefault = (modelId: string) => {
    const next = setDefaultSilanModel(selectedModels, modelId);
    updateDraft({ models: next.selectedModels, model: next.defaultModel }, { immediateSave: true });
  };

  const handleAddManualModel = () => {
    const trimmed = manualModelDraft.trim();
    if (!trimmed) return;
    const next = setDefaultSilanModel(selectedModels, trimmed);
    updateDraft({ models: next.selectedModels, model: next.defaultModel }, { immediateSave: true });
    setManualModelDraft("");
    setManualInputOpen(false);
  };

  const effectiveImportedCount =
    selectedModels.length > 0 ? selectedModels.length : draft.model.trim() ? 1 : 0;

  const isFirstTimeView = !isConfigured;
  const showUrlFieldInFirstTime =
    urlEditorOpen || draft.preset === "custom" || validationError === "invalidBaseUrl";
  const showLayer2 = isSettingsMode
    ? layer2Open || (draft.preset === "custom" && isFirstTimeView)
    : layer2Open;

  const protocolSummaryLabel = draft.protocol === "responses" ? "Responses" : "Chat Completions";
  const contextWindowSummary = draft.contextWindow.trim()
    ? `${Math.round(Number(draft.contextWindow) / 1000) || draft.contextWindow}K`
    : "128K";

  const presetChips = (
    <div
      role="group"
      aria-label={gt("Model presets")}
      className="flex flex-wrap items-center gap-1.5"
    >
      {SILAN_MODEL_PRESETS.map((preset) => {
        const active = draft.preset === preset.id;
        const label = preset.translatedLabel ? m(preset.label) : preset.label;
        return (
          <button
            key={preset.id}
            type="button"
            aria-pressed={active}
            disabled={!canEdit || saving}
            onClick={() => handlePresetClick(preset.id)}
            className={cn(
              "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md bg-(--silan-protagonist-field-bg) px-2.5 text-xs leading-4 font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50",
              active
                ? "bg-(--silan-paper) text-primary ring-1 ring-inset ring-primary"
                : "text-muted-foreground ring-1 ring-inset ring-(--silan-protagonist-chip-border) hover:text-foreground",
            )}
          >
            <SilanPresetIcon presetId={preset.id} className="size-3.5" />
            <span>{label}</span>
          </button>
        );
      })}
    </div>
  );

  const errorFallbackBox = fetchError ? (
    <div
      role="alert"
      data-silan-fetch-error=""
      className="flex flex-col gap-2.5 rounded-xl bg-error-surface/85 p-3 ring-1 ring-inset ring-destructive/25"
    >
      <div className="flex items-start gap-2 text-xs leading-5 font-medium text-destructive-foreground">
        <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 break-words">{fetchError}</span>
      </div>
      <p className="text-xs leading-4.5 text-muted-foreground">
        <T>
          Some personal endpoints do not expose <span data-silan-mono="">/models</span>. Enter a
          model ID directly to verify and start using it:
        </T>
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={`${id}-fallback-model`} className="sr-only">
          <T>Model</T>
        </label>
        <input
          id={`${id}-fallback-model`}
          data-silan-mono=""
          type="text"
          spellCheck={false}
          autoComplete="off"
          disabled={!canEdit || saving || verifyingManual}
          placeholder={modelPlaceholder}
          value={manualModelDraft}
          onChange={(event) => setManualModelDraft(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void runVerifyAndUseManualModel();
            }
          }}
          className="h-9 min-w-0 flex-1 rounded-lg bg-(--silan-protagonist-field-bg) px-2.5 text-xs text-foreground ring-1 ring-inset ring-primary/50 outline-none placeholder:text-muted-foreground/65 focus:ring-primary disabled:opacity-50"
        />
        <Button
          type="button"
          size="sm"
          disabled={!canEdit || saving || verifyingManual || manualModelDraft.trim() === ""}
          onClick={() => void runVerifyAndUseManualModel()}
        >
          {verifyingManual ? <Spinner className="size-3" /> : null}
          {verifyingManual ? <T>Verifying…</T> : <T>Verify & use</T>}
        </Button>
      </div>
    </div>
  ) : null;

  return (
    <div
      data-silan-model-card={mode}
      className={cn(
        "flex flex-col gap-3.5 rounded-xl bg-(--silan-protagonist-bg) px-4.5 py-4 ring-1 ring-inset ring-(--silan-protagonist-border) sm:px-5 sm:py-4.5",
        className,
      )}
    >
      {/* Top identity & live connectivity status */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-(--silan-protagonist-divider) pb-3">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <img src={silanIconSmallUrl} alt="" className="size-8 shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm leading-5 font-medium tracking-tight text-foreground">
              {title ??
                (isFirstTimeView ? (
                  <T>Connect her chat model</T>
                ) : (
                  <>
                    <T>Primary chat endpoint</T> ·{" "}
                    <span data-silan-mono="" className="text-xs">
                      {hostDisplay}
                    </span>
                  </>
                ))}
            </div>
            <div className="mt-0.5 truncate text-xs leading-4.5 text-muted-foreground">
              {subtitle ??
                (isFirstTimeView ? (
                  <T>Pick a source and paste your key to start. Extra options expand as needed.</T>
                ) : (
                  <>
                    {saving || autoSaveStatus === "saving"
                      ? gt("Saving…")
                      : gt("Saved automatically")}{" "}
                    ·{" "}
                    {gt(
                      "{count, plural, one {{count} model ready in composer} other {{count} models ready in composer}}",
                      { count: effectiveImportedCount },
                    )}{" "}
                    · {gt("Thinking: {level}", { level: efforts[draft.effort] })}
                  </>
                ))}
            </div>
          </div>
        </div>

        {/* Status badge & Test connection button (shown once configured or testing) */}
        {!isFirstTimeView || ping.status !== "idle" ? (
          <div className="ms-auto flex shrink-0 items-center gap-2.5 text-xs">
            {ping.status === "testing" ? (
              <span
                className="inline-flex items-center gap-1.5 text-muted-foreground"
                role="status"
              >
                <Spinner className="size-3" />
                <T>Testing…</T>
              </span>
            ) : ping.status === "connected" ? (
              <span
                className="inline-flex items-center gap-1.5 font-medium text-silan-ok-foreground tabular-nums"
                role="status"
              >
                <span className="size-1.5 rounded-full bg-silan-ok" aria-hidden="true" />
                {gt("Connected · {t}s", { t: ping.seconds })}
              </span>
            ) : ping.status === "failed" ? (
              <span className="font-medium text-destructive-foreground" role="status">
                <T>Couldn't connect</T>
              </span>
            ) : savedModel !== null ? (
              <span className="inline-flex items-center gap-1.5 font-medium text-silan-ok-foreground">
                <span className="size-1.5 rounded-full bg-silan-ok" aria-hidden="true" />
                <T>Connected</T>
              </span>
            ) : null}

            {!isFirstTimeView ? (
              <button
                type="button"
                disabled={!canTest || ping.status === "testing" || saving}
                onClick={() => void runConnectivityTest()}
                className="inline-flex h-7 cursor-pointer items-center rounded-lg bg-(--silan-protagonist-field-bg) px-2.5 text-xs font-medium whitespace-nowrap text-foreground ring-1 ring-inset ring-(--silan-protagonist-field-border) transition-colors hover:bg-silan-row focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50"
              >
                <T context="silan model">Test connection</T>
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {isFirstTimeView ? (
        <div className="flex flex-col gap-3">
          {presetChips}

          {showUrlFieldInFirstTime ? (
            <div className="min-w-0">
              <label
                htmlFor={`${id}-base-url`}
                className="mb-1 block text-xs leading-4.5 text-muted-foreground"
              >
                <T context="silan model">Base URL</T>
              </label>
              <input
                id={`${id}-base-url`}
                data-silan-mono=""
                type="url"
                spellCheck={false}
                autoComplete="off"
                disabled={!canEdit || saving}
                aria-invalid={validationError === "invalidBaseUrl" ? true : undefined}
                placeholder="https://api.openai.com/v1"
                value={draft.baseUrl}
                onChange={(event) => updateDraft({ baseUrl: event.currentTarget.value })}
                className="h-9 w-full min-w-0 rounded-lg bg-(--silan-protagonist-field-bg) px-2.5 text-xs text-foreground ring-1 ring-inset ring-(--silan-protagonist-field-border) outline-none placeholder:text-muted-foreground/65 focus:ring-primary aria-invalid:ring-destructive disabled:opacity-50"
              />
            </div>
          ) : null}

          <div className="min-w-0">
            <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-xs leading-4.5 text-muted-foreground">
              <label htmlFor={`${id}-api-key`}>
                <T context="silan model">API key</T>
              </label>
              {!showUrlFieldInFirstTime && presetUrlDisplay ? (
                <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span>
                    <T>Default</T>{" "}
                    <span data-silan-mono="" className="text-foreground/80">
                      {presetUrlDisplay}
                    </span>
                  </span>
                  <span aria-hidden="true">·</span>
                  <InlineButton
                    tone="default"
                    disabled={!canEdit || saving}
                    onClick={() => setUrlEditorOpen(true)}
                  >
                    <T>Change URL ▸</T>
                  </InlineButton>
                </span>
              ) : null}
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <input
                id={`${id}-api-key`}
                data-silan-mono=""
                type="password"
                spellCheck={false}
                autoComplete="off"
                disabled={!canEdit || saving}
                aria-invalid={validationError === "missingApiKey" ? true : undefined}
                placeholder={
                  keyOptional ? gt("Optional for local server") : gt("Paste your sk-... key")
                }
                value={draft.keyDraft}
                onChange={(event) =>
                  updateDraft({ keyDraft: event.currentTarget.value, clearKey: false })
                }
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void runConnectAndFetch();
                  }
                }}
                className="h-9 min-w-0 flex-1 rounded-lg bg-(--silan-protagonist-field-bg) px-2.5 text-xs text-foreground ring-1 ring-inset ring-(--silan-protagonist-field-border) outline-none placeholder:text-muted-foreground/65 focus:ring-primary aria-invalid:ring-destructive disabled:opacity-50"
              />
              <button
                type="button"
                disabled={!canTest || fetchingModels || saving}
                onClick={() => void runConnectAndFetch()}
                className="inline-flex h-9 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-silan-action px-3.5 text-xs font-medium whitespace-nowrap text-silan-action-foreground transition-colors hover:bg-silan-action-hover focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50"
              >
                {fetchingModels ? (
                  <Spinner className="size-3.5" />
                ) : (
                  <KeyRoundIcon className="size-3.5 shrink-0" aria-hidden="true" />
                )}
                <span>{fetchingModels ? <T>Connecting…</T> : <T>Connect & fetch models</T>}</span>
              </button>
            </div>
          </div>

          {errorFallbackBox}

          {manualInputOpen && !fetchError ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg bg-(--silan-protagonist-field-bg) p-2.5 ring-1 ring-inset ring-border">
              <label htmlFor={`${id}-direct-model`} className="sr-only">
                <T>Model</T>
              </label>
              <input
                id={`${id}-direct-model`}
                data-silan-mono=""
                type="text"
                spellCheck={false}
                autoComplete="off"
                disabled={!canEdit || saving || verifyingManual}
                placeholder={modelPlaceholder}
                value={manualModelDraft || draft.model}
                onChange={(event) => {
                  setManualModelDraft(event.currentTarget.value);
                  updateDraft({ model: event.currentTarget.value });
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void runVerifyAndUseManualModel();
                  }
                }}
                className="h-8 min-w-0 flex-1 rounded-md bg-background px-2.5 text-xs text-foreground ring-1 ring-inset ring-border outline-none placeholder:text-muted-foreground/65 focus:ring-primary disabled:opacity-50"
              />
              <Button
                type="button"
                size="xs"
                disabled={
                  !canEdit ||
                  saving ||
                  verifyingManual ||
                  (manualModelDraft.trim() || draft.model.trim()) === ""
                }
                onClick={() => void runVerifyAndUseManualModel()}
              >
                {verifyingManual ? <Spinner className="size-3" /> : null}
                {verifyingManual ? <T>Verifying…</T> : <T>Verify & use</T>}
              </Button>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs leading-4.5 text-muted-foreground">
            <span>
              <T>A default model is selected and saved automatically once connected.</T>
            </span>
            {!manualInputOpen ? (
              <InlineButton
                tone="default"
                disabled={!canEdit || saving}
                onClick={() => {
                  setManualInputOpen(true);
                  setManualModelDraft(draft.model);
                }}
              >
                <T>+ Enter model ID directly</T>
              </InlineButton>
            ) : null}
          </div>
        </div>
      ) : (
        <>
          {/* Compact Layer 1 imported model list (shown when Layer 2 is collapsed) */}
          {!showLayer2 && importedLayer1Models.length > 0 ? (
            <div
              data-silan-model-summary-list=""
              className="overflow-hidden rounded-xl bg-(--silan-protagonist-field-bg) ring-1 ring-inset ring-border"
            >
              <div className="divide-y divide-border/60">
                {importedLayer1Models.map((modelId) => {
                  const isDefault = draft.model.trim() === modelId;
                  const caps = inferSilanModelCapabilities(modelId);
                  return (
                    <div
                      key={modelId}
                      className={cn(
                        "flex min-h-9 items-center gap-2.5 px-3 py-1 text-xs",
                        isDefault && "bg-accent/45",
                      )}
                    >
                      <ModelVendorIcon modelId={modelId} className="size-3.5" />
                      <span
                        data-silan-mono=""
                        className={cn(
                          "min-w-0 flex-1 truncate",
                          isDefault ? "text-foreground" : "text-muted-foreground",
                        )}
                      >
                        {modelId}
                      </span>
                      {caps.vision ? (
                        <span className="shrink-0 rounded-sm bg-silan-mist px-1.5 py-0.5 text-2xs leading-none text-muted-foreground">
                          <T context="model capability tag">Vision</T>
                        </span>
                      ) : null}
                      {caps.thinking ? (
                        <span className="shrink-0 rounded-sm bg-silan-mist px-1.5 py-0.5 text-2xs leading-none text-muted-foreground">
                          <T context="model capability tag">Thinking</T>
                        </span>
                      ) : null}
                      {isDefault ? (
                        <span className="ms-1 inline-flex shrink-0 items-center gap-1 text-xs font-medium text-primary">
                          <StarIcon className="size-3 shrink-0" aria-hidden="true" />
                          <span>
                            <T>Default model</T>
                          </span>
                        </span>
                      ) : (
                        <button
                          type="button"
                          disabled={!canEdit || saving}
                          onClick={() => handleSetDefault(modelId)}
                          className="ms-1 shrink-0 cursor-pointer text-xs text-muted-foreground transition-colors hover:text-primary focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none"
                        >
                          <T>Set as default</T>
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}

          {showLayer2 ? (
            <div data-silan-model-layer2="" className="flex flex-col gap-3">
              {presetChips}

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[1.15fr_1fr]">
                <div className="min-w-0">
                  <label
                    htmlFor={`${id}-base-url`}
                    className="mb-1 block text-xs leading-4.5 text-muted-foreground"
                  >
                    <T context="silan model">Base URL</T>
                  </label>
                  <input
                    id={`${id}-base-url`}
                    data-silan-mono=""
                    type="url"
                    spellCheck={false}
                    autoComplete="off"
                    disabled={!canEdit || saving}
                    aria-invalid={validationError === "invalidBaseUrl" ? true : undefined}
                    placeholder="https://api.openai.com/v1"
                    value={draft.baseUrl}
                    onChange={(event) => updateDraft({ baseUrl: event.currentTarget.value })}
                    onBlur={() => void tryAutoSaveDraft(draft)}
                    className="h-9 w-full min-w-0 rounded-lg bg-(--silan-protagonist-field-bg) px-2.5 text-xs text-foreground ring-1 ring-inset ring-(--silan-protagonist-field-border) outline-none placeholder:text-muted-foreground/65 focus:ring-primary aria-invalid:ring-destructive disabled:opacity-50"
                  />
                </div>

                <div className="min-w-0">
                  <div className="mb-1 flex items-center justify-between gap-2 text-xs leading-4.5 text-muted-foreground">
                    <label htmlFor={`${id}-api-key`}>
                      <T context="silan model">API key</T>
                    </label>
                    {keyConfigured ? (
                      <InlineButton
                        tone="muted"
                        disabled={!canEdit || saving}
                        onClick={() =>
                          updateDraft(
                            { clearKey: !draft.clearKey, keyDraft: "" },
                            { immediateSave: true },
                          )
                        }
                      >
                        {draft.clearKey ? <T>Keep key</T> : <T>Saved · Clear</T>}
                      </InlineButton>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      id={`${id}-api-key`}
                      data-silan-mono=""
                      type="password"
                      spellCheck={false}
                      autoComplete="off"
                      disabled={!canEdit || saving}
                      aria-invalid={validationError === "missingApiKey" ? true : undefined}
                      placeholder={
                        draft.clearKey
                          ? gt("Will be cleared on save")
                          : keyConfigured
                            ? gt("Key is set")
                            : keyOptional
                              ? gt("Optional for local server")
                              : "sk-..."
                      }
                      value={draft.keyDraft}
                      onChange={(event) =>
                        updateDraft({ keyDraft: event.currentTarget.value, clearKey: false })
                      }
                      onBlur={() => {
                        if (draft.keyDraft.trim()) void tryAutoSaveDraft(draft);
                      }}
                      className="h-9 min-w-0 flex-1 rounded-lg bg-(--silan-protagonist-field-bg) px-2.5 text-xs text-foreground ring-1 ring-inset ring-(--silan-protagonist-field-border) outline-none placeholder:text-muted-foreground/65 focus:ring-primary aria-invalid:ring-destructive disabled:opacity-50"
                    />
                    <button
                      type="button"
                      disabled={!canTest || fetchingModels || saving}
                      onClick={() => void runConnectAndFetch({ expandPickerOnSuccess: true })}
                      className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg bg-(--silan-protagonist-field-bg) px-3 text-xs font-medium whitespace-nowrap text-foreground ring-1 ring-inset ring-border transition-colors hover:bg-silan-row focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50"
                    >
                      {fetchingModels ? (
                        <Spinner className="size-3" />
                      ) : (
                        <RefreshCwIcon className="size-3.25 shrink-0" aria-hidden="true" />
                      )}
                      <span>{fetchingModels ? <T>Fetching…</T> : <T>Refresh list</T>}</span>
                    </button>
                  </div>
                </div>
              </div>

              {errorFallbackBox}

              {/* Searchable multi-select model picker */}
              <div
                data-silan-model-picker=""
                className="overflow-hidden rounded-xl bg-(--silan-protagonist-field-bg) ring-1 ring-inset ring-border"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
                  <div className="flex min-w-0 flex-1 items-center gap-1.5 text-xs text-muted-foreground">
                    <SearchIcon className="size-3.25 shrink-0" aria-hidden="true" />
                    <input
                      type="text"
                      value={pickerQuery}
                      onChange={(event) => setPickerQuery(event.currentTarget.value)}
                      placeholder={gt("Filter models")}
                      aria-label={gt("Search fetched models")}
                      disabled={pickerModels.length === 0}
                      className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground/80 disabled:opacity-60"
                    />
                  </div>
                  <div className="flex shrink-0 items-center gap-2.5 text-xs">
                    <span
                      data-silan-mono=""
                      className="text-2xs text-muted-foreground tabular-nums"
                    >
                      {selectedModels.length} / {pickerModels.length}
                    </span>
                    <InlineButton
                      tone="default"
                      disabled={!canEdit || saving || pickerModels.length === 0}
                      onClick={handleImportAll}
                    >
                      <T>Import all</T>
                    </InlineButton>
                    <InlineButton
                      tone="muted"
                      disabled={!canEdit || saving || selectedModels.length === 0}
                      onClick={handleClearSelection}
                    >
                      <T>Clear</T>
                    </InlineButton>
                  </div>
                </div>

                {pickerModels.length > 0 ? (
                  <div className="max-h-48 overflow-y-auto divide-y divide-border/55">
                    {filteredPickerModels.length === 0 ? (
                      <div className="px-3 py-4 text-center text-xs text-muted-foreground">
                        <T>No models match this filter.</T>
                      </div>
                    ) : (
                      filteredPickerModels.map((modelId) => {
                        const checked = selectedModels.includes(modelId);
                        const isDefault = draft.model.trim() === modelId;
                        const caps = inferSilanModelCapabilities(modelId);
                        return (
                          <div
                            key={modelId}
                            data-checked={checked ? "true" : undefined}
                            className={cn(
                              "flex min-h-9 items-center gap-2 px-3 py-1 text-xs transition-colors",
                              checked ? "bg-accent/55" : "hover:bg-silan-row/55",
                            )}
                          >
                            <button
                              type="button"
                              role="checkbox"
                              aria-checked={checked}
                              aria-label={modelId}
                              disabled={!canEdit || saving}
                              onClick={() => handleToggleModel(modelId)}
                              className={cn(
                                "grid size-4 shrink-0 cursor-pointer place-items-center rounded-sm transition-colors focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50",
                                checked
                                  ? "bg-silan-action text-silan-action-foreground"
                                  : "ring-1 ring-inset ring-input hover:ring-foreground/40",
                              )}
                            >
                              {checked ? <CheckIcon className="size-3" strokeWidth={2.25} /> : null}
                            </button>
                            <ModelVendorIcon modelId={modelId} className="size-3.5" />
                            <button
                              type="button"
                              disabled={!canEdit || saving}
                              onClick={() => handleToggleModel(modelId)}
                              className="min-w-0 flex-1 cursor-pointer truncate text-left focus-visible:outline-none disabled:pointer-events-none"
                            >
                              <span
                                data-silan-mono=""
                                className={cn(
                                  "truncate text-xs",
                                  checked ? "text-foreground" : "text-muted-foreground",
                                )}
                              >
                                {modelId}
                              </span>
                            </button>
                            {caps.vision ? (
                              <span className="shrink-0 rounded-sm bg-silan-mist px-1.5 py-0.5 text-2xs leading-none text-muted-foreground">
                                <T context="model capability tag">Vision</T>
                              </span>
                            ) : null}
                            {caps.thinking ? (
                              <span className="shrink-0 rounded-sm bg-silan-mist px-1.5 py-0.5 text-2xs leading-none text-muted-foreground">
                                <T context="model capability tag">Thinking</T>
                              </span>
                            ) : null}
                            {isDefault ? (
                              <span className="ms-1 inline-flex shrink-0 items-center gap-1 text-2xs font-medium text-primary">
                                <StarIcon className="size-3 shrink-0" aria-hidden="true" />
                                <span>
                                  <T>Default model</T>
                                </span>
                              </span>
                            ) : checked ? (
                              <button
                                type="button"
                                disabled={!canEdit || saving}
                                onClick={() => handleSetDefault(modelId)}
                                className="ms-1 shrink-0 cursor-pointer text-2xs text-muted-foreground transition-colors hover:text-primary focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none"
                              >
                                <T>Set as default</T>
                              </button>
                            ) : null}
                          </div>
                        );
                      })
                    )}
                  </div>
                ) : null}

                {manualInputOpen ? (
                  <div className="flex flex-wrap items-center gap-2 border-t border-border/60 px-3 py-2">
                    <label htmlFor={`${id}-manual-model`} className="sr-only">
                      <T>Model</T>
                    </label>
                    <input
                      id={`${id}-manual-model`}
                      data-silan-mono=""
                      type="text"
                      spellCheck={false}
                      autoComplete="off"
                      disabled={!canEdit || saving}
                      aria-invalid={validationError === "missingModel" ? true : undefined}
                      placeholder={modelPlaceholder}
                      value={manualModelDraft}
                      onChange={(event) => setManualModelDraft(event.currentTarget.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          handleAddManualModel();
                        }
                      }}
                      className="h-7.5 min-w-0 flex-1 rounded-md bg-background px-2.5 text-xs text-foreground ring-1 ring-inset ring-border outline-none placeholder:text-muted-foreground/65 aria-invalid:ring-destructive disabled:opacity-50"
                    />
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={!canEdit || saving || manualModelDraft.trim() === ""}
                      onClick={handleAddManualModel}
                    >
                      <T>Add model</T>
                    </Button>
                  </div>
                ) : null}

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 bg-silan-mist px-3 py-2 text-xs text-muted-foreground">
                  <span>
                    <T>Changes save automatically</T> ·{" "}
                    <InlineButton
                      tone="default"
                      disabled={!canEdit || saving}
                      onClick={() => setManualInputOpen((open) => !open)}
                    >
                      <T>+ Enter model ID</T>
                    </InlineButton>
                  </span>
                  {onSaveSettings && !onAutoSave ? (
                    <Button
                      type="button"
                      size="sm"
                      disabled={!canEdit || saving}
                      onClick={onSaveSettings}
                    >
                      {saving ? <T>Saving…</T> : <T>Save</T>}
                    </Button>
                  ) : (
                    <span className="text-muted-foreground/85">
                      <T>Effort appears in composer for recognized models</T>
                    </span>
                  )}
                </div>
              </div>

              {/* Default thinking effort (Settings mode Layer 2 — NO "Auto" level, defaults to Model default) */}
              {isSettingsMode ? (
                <div className="flex flex-wrap items-center justify-between gap-3 pt-0.5">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm leading-5 font-medium text-foreground">
                      <T>Default thinking effort</T>
                    </div>
                    <p className="text-xs leading-4.5 text-muted-foreground">
                      <T>
                        Keep “Model default” for broad endpoint compatibility; override only when
                        you want a fixed depth.
                      </T>
                    </p>
                  </div>
                  <Select
                    items={efforts}
                    value={draft.effort}
                    disabled={!canEdit || saving}
                    onValueChange={(value) =>
                      value && updateDraft({ effort: value }, { immediateSave: true })
                    }
                  >
                    <SelectTrigger size="sm" className="w-auto min-w-32">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectPopup>
                      {(["default", ...SilanReasoningEffort.literals] as const).map((value) => (
                        <SelectItem key={value} value={value}>
                          {efforts[value]}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="border-t border-(--silan-protagonist-divider) pt-3">
            <button
              type="button"
              aria-expanded={showLayer2}
              onClick={() => setLayer2Open((open) => !open)}
              className="flex w-full cursor-pointer items-center justify-between gap-2 text-left text-sm leading-5 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            >
              <span className="font-medium text-foreground">
                {showLayer2 ? (
                  isSettingsMode ? (
                    <T>Hide connection, models & thinking effort</T>
                  ) : (
                    <T>Hide connection & model list</T>
                  )
                ) : isSettingsMode ? (
                  <T>Edit connection, models & thinking effort</T>
                ) : (
                  <T>Edit connection or import more models</T>
                )}
              </span>
              {showLayer2 ? (
                <ChevronDownIcon className="size-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <ChevronRightIcon className="size-3.5 shrink-0" aria-hidden="true" />
              )}
            </button>
          </div>

          {resolvedShowAdvanced ? (
            <div className="border-t border-(--silan-protagonist-divider) pt-3">
              <button
                type="button"
                aria-expanded={layer3Open}
                onClick={() => setLayer3Open((open) => !open)}
                className="flex w-full cursor-pointer items-center justify-between gap-2 text-left text-sm leading-5 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              >
                <span className="inline-flex min-w-0 flex-wrap items-center gap-2">
                  <SlidersHorizontalIcon className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    <T>Advanced settings</T>
                  </span>
                  <span data-silan-mono="" className="text-2xs text-muted-foreground/85">
                    {protocolSummaryLabel} · {draft.firstOutputTimeoutSeconds}s ·{" "}
                    {contextWindowSummary}
                  </span>
                </span>
                {layer3Open ? (
                  <ChevronDownIcon className="size-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <ChevronRightIcon className="size-3.5 shrink-0" aria-hidden="true" />
                )}
              </button>

              {layer3Open ? (
                <div
                  data-silan-model-layer3=""
                  className="mt-3 flex flex-col gap-3 rounded-xl bg-(--silan-paper) p-3.5 ring-1 ring-inset ring-border"
                >
                  {resolvedShowProtocol ? (
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="text-sm leading-5 font-medium text-foreground">
                          <T>Protocol</T>
                        </div>
                        <p className="text-xs leading-4.5 text-muted-foreground">
                          <T>Keep Chat Completions for most OpenAI-compatible endpoints.</T>
                        </p>
                      </div>
                      <div
                        role="group"
                        aria-label={gt("Protocol")}
                        className="inline-flex items-center gap-0.5 rounded-lg bg-silan-mist p-0.5 ring-1 ring-inset ring-border"
                      >
                        {(
                          [
                            // oxlint-disable-next-line t3code/no-untranslated-copy -- API protocol proper noun
                            { value: "chatCompletions", label: "Chat Completions" },
                            // oxlint-disable-next-line t3code/no-untranslated-copy -- API protocol proper noun
                            { value: "responses", label: "Responses" },
                          ] as const
                        ).map((option) => {
                          const active = draft.protocol === option.value;
                          return (
                            <button
                              key={option.value}
                              type="button"
                              data-silan-mono=""
                              aria-pressed={active}
                              disabled={!canEdit || saving}
                              onClick={() => handleProtocolClick(option.value)}
                              className={cn(
                                "h-6.5 cursor-pointer rounded-md px-2.5 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50",
                                active
                                  ? "bg-(--silan-paper) font-medium text-foreground ring-1 ring-inset ring-border"
                                  : "text-muted-foreground hover:text-foreground",
                              )}
                            >
                              {option.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ) : null}

                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
                    <div className="min-w-0 flex-1">
                      <label
                        htmlFor={`${id}-timeout`}
                        className="block text-sm leading-5 font-medium text-foreground"
                      >
                        <T>Wait for first words</T>
                      </label>
                      <p className="text-xs leading-4.5 text-muted-foreground">
                        {gt("Up to ~{minutes} min per turn before timing out.", {
                          minutes: budgetMinutes,
                        })}
                      </p>
                    </div>
                    <ScrubField
                      id={`${id}-timeout`}
                      value={draft.firstOutputTimeoutSeconds}
                      min={SILAN_FIRST_OUTPUT_TIMEOUT_MIN_SECONDS}
                      max={SILAN_FIRST_OUTPUT_TIMEOUT_MAX_SECONDS}
                      step={10}
                      unitLabel={gt("s", { $context: "seconds unit suffix" })}
                      ariaLabel={gt("Wait for first words (seconds)")}
                      disabled={!canEdit || saving}
                      onChange={(seconds) =>
                        updateDraft({ firstOutputTimeoutSeconds: seconds }, { immediateSave: true })
                      }
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
                    <div className="min-w-0 flex-1">
                      <label
                        htmlFor={`${id}-context-window`}
                        className="block text-sm leading-5 font-medium text-foreground"
                      >
                        <T>Context window</T>
                      </label>
                      <p className="text-xs leading-4.5 text-muted-foreground">
                        <T>Leave blank to use the model default (tokens).</T>
                      </p>
                    </div>
                    <input
                      id={`${id}-context-window`}
                      data-silan-mono=""
                      type="number"
                      min={4}
                      disabled={!canEdit || saving}
                      placeholder="128000"
                      aria-label={gt("Context window (tokens)")}
                      value={draft.contextWindow}
                      onChange={(event) =>
                        updateDraft({ contextWindow: event.currentTarget.value })
                      }
                      onBlur={() => void tryAutoSaveDraft(draft)}
                      className="h-7.5 w-28 rounded-lg bg-(--silan-protagonist-field-bg) px-2.5 text-xs text-foreground tabular-nums ring-1 ring-inset ring-(--silan-protagonist-field-border) outline-none focus:ring-primary disabled:opacity-50"
                    />
                  </div>

                  {savedModel !== null && onResetToFallback ? (
                    <div className="flex justify-end border-t border-border pt-2.5">
                      <button
                        type="button"
                        disabled={!canEdit || saving}
                        onClick={onResetToFallback}
                        className="cursor-pointer text-xs font-medium text-destructive-foreground transition-opacity hover:opacity-80 focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50"
                      >
                        <T>Reset to fallback</T>
                      </button>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </>
      )}

      {ping.status === "failed" && !fetchError && ping.detail ? (
        <p role="alert" className="text-xs leading-4.5 text-destructive-foreground">
          {ping.detail}
        </p>
      ) : null}

      {validationMessage ? (
        <p role="alert" className="text-xs leading-4.5 text-destructive-foreground">
          {validationMessage}
        </p>
      ) : null}
    </div>
  );
}
