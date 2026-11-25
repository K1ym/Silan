import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  SILAN_FIRST_OUTPUT_TIMEOUT_MAX_SECONDS,
  SILAN_FIRST_OUTPUT_TIMEOUT_MIN_SECONDS,
  SilanReasoningEffort,
  type EnvironmentId,
  type ServerSettings,
  type SilanModelProtocol,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { CheckIcon, RefreshCwIcon, SearchIcon, StarIcon } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";

import { ProviderInstanceIcon } from "../../components/chat/ProviderInstanceIcon";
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
  formatModelTestSeconds,
  formatSilanModelSummary,
  inferSilanModelCapabilities,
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
  /** `"settings"` shows picker + advanced bar; `"picker"` shows picker only (for onboarding v6); `"onboarding"` keeps the compact legacy form. */
  readonly mode: "onboarding" | "settings" | "picker";
  readonly environmentId: EnvironmentId;
  readonly savedModel: ServerSettings["silanModel"];
  readonly draft: SilanModelDraft;
  readonly onDraftChange: (next: SilanModelDraft) => void;
  readonly validationError: SilanModelValidationError | null;
  readonly onValidationErrorChange: (error: SilanModelValidationError | null) => void;
  readonly title?: ReactNode;
  readonly subtitle?: ReactNode;
  readonly showProtocol?: boolean;
  readonly showAdvanced?: boolean;
  readonly onPingChange?: (ping: SilanModelPingState) => void;
  readonly saving?: boolean;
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
  showProtocol = true,
  showAdvanced,
  onPingChange,
  saving = false,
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
  const [ping, setPing] = useState<SilanModelPingState>({ status: "idle" });
  const [fetchingModels, setFetchingModels] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [discoveredModels, setDiscoveredModels] = useState<ReadonlyArray<string>>([]);
  const [pickerQuery, setPickerQuery] = useState("");
  const [manualInputOpen, setManualInputOpen] = useState(false);
  const [manualModelDraft, setManualModelDraft] = useState("");
  const testingRef = useRef(false);
  const fetchingRef = useRef(false);

  const selectedModels = draft.models;
  const usesPicker = mode === "settings" || mode === "picker";
  const resolvedShowAdvanced = showAdvanced ?? mode === "settings";

  const updatePing = (next: SilanModelPingState) => {
    setPing(next);
    onPingChange?.(next);
  };

  const updateDraft = (patch: Partial<SilanModelDraft>) => {
    onValidationErrorChange(null);
    setFetchError(null);
    if (ping.status === "connected" || ping.status === "failed") {
      updatePing({ status: "idle" });
    }
    onDraftChange({ ...draft, ...patch });
  };

  const handlePresetClick = (presetId: SilanModelPresetId) => {
    onValidationErrorChange(null);
    setFetchError(null);
    setDiscoveredModels([]);
    if (ping.status === "connected" || ping.status === "failed") {
      updatePing({ status: "idle" });
    }
    onDraftChange(applySilanModelPreset(draft, presetId));
  };

  const handleProtocolClick = (protocol: SilanModelProtocol) => {
    if (draft.protocol === protocol) return;
    updateDraft({ protocol });
  };

  const resolveListModelsApiKey = (
    baseUrl: string,
  ):
    | { readonly ok: true; readonly apiKey?: string | null; readonly rawKey: string }
    | {
        readonly ok: false;
      } => {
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

  const runFetchModels = async () => {
    if (fetchingRef.current || !canTest) return;
    const baseUrl = draft.baseUrl.trim();
    try {
      const parsed = new URL(baseUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        onValidationErrorChange("invalidBaseUrl");
        return;
      }
    } catch {
      onValidationErrorChange("invalidBaseUrl");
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
      if (ids.length === 0) {
        setFetchError(gt("No models were returned by this endpoint. Enter a model ID manually."));
        setManualInputOpen(true);
      }
      return;
    }

    setFetchError(
      sanitizeModelTestError(formatEnvironmentQueryError(result.cause), keyResolution.rawKey),
    );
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
      setDiscoveredModels(result.value.models.map((entry) => entry.id));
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

  const summaryInfo = formatSilanModelSummary(
    {
      preset: draft.preset,
      baseUrl: draft.baseUrl,
      model: draft.model.trim() || modelPlaceholder,
    },
    m,
  );
  const providerTitleLabel = summaryInfo?.providerLabel ?? gt("OpenAI-compatible");

  const handleToggleModel = (modelId: string) => {
    const next = toggleSelectedSilanModel(selectedModels, modelId, draft.model);
    updateDraft({ models: next.selectedModels, model: next.defaultModel });
  };

  const handleImportAll = () => {
    const next = selectAllSilanModels(
      filteredPickerModels.length > 0 ? filteredPickerModels : pickerModels,
      draft.model,
    );
    updateDraft({
      models: next.selectedModels,
      ...(next.defaultModel ? { model: next.defaultModel } : {}),
    });
  };

  const handleClearSelection = () => {
    updateDraft({ models: [] });
  };

  const handleSetDefault = (modelId: string) => {
    const next = setDefaultSilanModel(selectedModels, modelId);
    updateDraft({ models: next.selectedModels, model: next.defaultModel });
  };

  const handleAddManualModel = () => {
    const trimmed = manualModelDraft.trim();
    if (!trimmed) return;
    const next = setDefaultSilanModel(selectedModels, trimmed);
    updateDraft({ models: next.selectedModels, model: next.defaultModel });
    setManualModelDraft("");
    setManualInputOpen(false);
  };

  const showManualEntry = manualInputOpen || pickerModels.length === 0;
  const effectiveImportedCount =
    selectedModels.length > 0 ? selectedModels.length : draft.model.trim() ? 1 : 0;

  return (
    <div
      data-silan-model-card={mode}
      className={cn(
        "bg-(--silan-protagonist-bg) ring-1 ring-inset ring-(--silan-protagonist-border)",
        usesPicker
          ? "flex flex-col gap-3 rounded-2xl px-4.5 py-4 2xl:gap-3.5 2xl:px-5 2xl:py-4.5"
          : "rounded-xl px-4.5 pt-4 pb-4.5",
        className,
      )}
    >
      {/* Top identity & live connectivity status */}
      <div className="flex flex-wrap items-center gap-3 border-b border-(--silan-protagonist-divider) pb-3">
        <img
          src={silanIconSmallUrl}
          alt=""
          className={cn("shrink-0", mode === "onboarding" ? "size-9" : "size-8.5")}
        />
        <div className="min-w-0 flex-1">
          <div className="text-base leading-5 font-medium tracking-tight text-foreground">
            {title ??
              (mode === "onboarding" ? (
                "Silan"
              ) : mode === "picker" ? (
                <T>Her model</T>
              ) : (
                gt("Primary chat endpoint · {provider}", { provider: providerTitleLabel })
              ))}
          </div>
          <div className="mt-0.5 truncate text-xs leading-4.5 text-muted-foreground">
            {subtitle ??
              (mode === "onboarding" ? (
                <T>The model you talk to her with</T>
              ) : mode === "picker" ? (
                <T>Decides which models you chat with Silan on</T>
              ) : effectiveImportedCount > 0 && draft.model.trim() ? (
                <>
                  {gt(
                    "{count, plural, one {Imported {count} model for composer · Default} other {Imported {count} models for composer · Default}}",
                    { count: effectiveImportedCount },
                  )}{" "}
                  <span data-silan-mono="" className="text-foreground/85">
                    {draft.model.trim()}
                  </span>
                </>
              ) : (
                <T>The model you talk to her with (separate from coding providers)</T>
              ))}
          </div>
        </div>
        <div className="ms-auto flex shrink-0 items-center gap-2.5 text-xs">
          {ping.status === "testing" ? (
            <span className="inline-flex items-center gap-1.5 text-muted-foreground" role="status">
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
              <T>Couldn't connect · Check URL or key</T>
            </span>
          ) : savedModel !== null ? (
            <span className="inline-flex items-center gap-1.5 font-medium text-silan-ok-foreground">
              <span className="size-1.5 rounded-full bg-silan-ok" aria-hidden="true" />
              <T>Configured</T>
            </span>
          ) : null}
          {mode === "onboarding" ? (
            <InlineButton
              tone="default"
              disabled={!canTest || ping.status === "testing" || saving}
              onClick={() => void runConnectivityTest()}
            >
              <T context="silan model">Test</T>
            </InlineButton>
          ) : (
            <button
              type="button"
              disabled={!canTest || ping.status === "testing" || saving}
              onClick={() => void runConnectivityTest()}
              className="inline-flex h-7 cursor-pointer items-center rounded-lg bg-(--silan-protagonist-field-bg) px-2.5 text-xs font-medium whitespace-nowrap text-foreground ring-1 ring-inset ring-(--silan-protagonist-field-border) transition-colors hover:bg-silan-row focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50"
            >
              <T context="silan model">Test connection</T>
            </button>
          )}
        </div>
      </div>

      {/* Preset chips + protocol inline text selector */}
      <div className={cn("flex flex-wrap items-center gap-1.5", mode === "onboarding" && "mt-3")}>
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
                  "inline-flex h-6.5 cursor-pointer items-center gap-1.5 rounded-md bg-(--silan-protagonist-field-bg) px-2.5 text-xs whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50",
                  active
                    ? "font-medium text-primary ring-1 ring-inset ring-primary"
                    : "text-muted-foreground ring-1 ring-inset ring-(--silan-protagonist-chip-border) hover:text-foreground",
                )}
              >
                {preset.driverKind ? (
                  <ProviderInstanceIcon
                    driverKind={preset.driverKind}
                    displayName={label}
                    badgeContent="none"
                    iconClassName="size-3"
                  />
                ) : null}
                <span>{label}</span>
              </button>
            );
          })}
        </div>

        {showProtocol ? (
          <div
            role="group"
            aria-label={gt("Protocol")}
            className="ms-auto inline-flex items-center gap-2.5 text-xs whitespace-nowrap"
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
                  aria-pressed={active}
                  disabled={!canEdit || saving}
                  onClick={() => handleProtocolClick(option.value)}
                  className={cn(
                    "cursor-pointer pb-0.5 transition-colors focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50",
                    active
                      ? "border-b-2 border-primary font-medium text-foreground"
                      : "border-b-2 border-transparent text-muted-foreground hover:text-foreground",
                  )}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>

      {/* Endpoint & credentials inputs */}
      {mode === "onboarding" ? (
        <div data-silan-model-fields="" className="mt-3 grid grid-cols-1 gap-2.5">
          <div className="min-w-0">
            <label htmlFor={`${id}-base-url`} className="mb-1 block text-xs text-muted-foreground">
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
              className="h-8.5 w-full min-w-0 rounded-lg bg-(--silan-protagonist-field-bg) px-2.5 text-xs text-foreground ring-1 ring-inset ring-(--silan-protagonist-field-border) outline-none placeholder:text-muted-foreground/65 focus:ring-1 focus:ring-ring aria-invalid:ring-destructive disabled:opacity-50"
            />
          </div>

          <div className="min-w-0">
            <label htmlFor={`${id}-model`} className="mb-1 block text-xs text-muted-foreground">
              <T>Model</T>
            </label>
            <input
              id={`${id}-model`}
              data-silan-mono=""
              type="text"
              list={discoveredModels.length > 0 ? `${id}-model-list` : undefined}
              spellCheck={false}
              autoComplete="off"
              disabled={!canEdit || saving}
              aria-invalid={validationError === "missingModel" ? true : undefined}
              placeholder={modelPlaceholder}
              value={draft.model}
              onChange={(event) => updateDraft({ model: event.currentTarget.value })}
              className="h-8.5 w-full min-w-0 rounded-lg bg-(--silan-protagonist-field-bg) px-2.5 text-xs text-foreground ring-1 ring-inset ring-(--silan-protagonist-field-border) outline-none placeholder:text-muted-foreground/65 focus:ring-1 focus:ring-ring aria-invalid:ring-destructive disabled:opacity-50"
            />
            {discoveredModels.length > 0 ? (
              <datalist id={`${id}-model-list`}>
                {discoveredModels.map((modelSlug) => (
                  <option key={modelSlug} value={modelSlug} />
                ))}
              </datalist>
            ) : null}
          </div>

          <div className="min-w-0">
            <div className="mb-1 flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <label htmlFor={`${id}-api-key`}>
                <T context="silan model">API key</T>
              </label>
              {keyConfigured ? (
                <InlineButton
                  tone="muted"
                  disabled={!canEdit || saving}
                  onClick={() => updateDraft({ clearKey: !draft.clearKey, keyDraft: "" })}
                >
                  {draft.clearKey ? <T>Keep key</T> : <T>Clear key</T>}
                </InlineButton>
              ) : null}
            </div>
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
              className="h-8.5 w-full min-w-0 rounded-lg bg-(--silan-protagonist-field-bg) px-2.5 text-xs text-foreground ring-1 ring-inset ring-(--silan-protagonist-field-border) outline-none placeholder:text-muted-foreground/65 focus:ring-1 focus:ring-ring aria-invalid:ring-destructive disabled:opacity-50"
            />
          </div>
        </div>
      ) : (
        <>
          <div className="flex flex-col gap-2.5 sm:flex-row">
            <div className="min-w-0 sm:flex-[1.15]">
              <label
                htmlFor={`${id}-base-url`}
                className="mb-1 block text-xs text-muted-foreground"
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
                className="h-8.5 w-full min-w-0 rounded-lg bg-(--silan-protagonist-field-bg) px-2.5 text-xs text-foreground ring-1 ring-inset ring-(--silan-protagonist-field-border) outline-none placeholder:text-muted-foreground/65 focus:ring-1 focus:ring-ring aria-invalid:ring-destructive disabled:opacity-50"
              />
            </div>

            <div className="min-w-0 sm:flex-1">
              <div className="mb-1 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <label htmlFor={`${id}-api-key`}>
                  <T context="silan model">API key</T>
                </label>
                {keyConfigured ? (
                  <InlineButton
                    tone="muted"
                    disabled={!canEdit || saving}
                    onClick={() => updateDraft({ clearKey: !draft.clearKey, keyDraft: "" })}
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
                  className="h-8.5 min-w-0 flex-1 rounded-lg bg-(--silan-protagonist-field-bg) px-2.5 text-xs text-foreground ring-1 ring-inset ring-(--silan-protagonist-field-border) outline-none placeholder:text-muted-foreground/65 focus:ring-1 focus:ring-ring aria-invalid:ring-destructive disabled:opacity-50"
                />
                <button
                  type="button"
                  disabled={!canTest || fetchingModels || saving}
                  onClick={() => void runFetchModels()}
                  className="inline-flex h-8.5 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg bg-background px-3 text-xs font-medium whitespace-nowrap text-primary ring-1 ring-inset ring-primary transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50"
                >
                  {fetchingModels ? (
                    <Spinner className="size-3" />
                  ) : (
                    <RefreshCwIcon className="size-3.25 shrink-0" aria-hidden="true" />
                  )}
                  <span>{fetchingModels ? <T>Fetching…</T> : <T>Fetch models</T>}</span>
                </button>
              </div>
            </div>
          </div>

          {/* W-19 In-card searchable multi-select Model Picker Panel */}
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
                  placeholder={
                    discoveredModels.length > 0
                      ? gt("Search models ({count} fetched)…", {
                          count: discoveredModels.length,
                        })
                      : gt("Filter models…")
                  }
                  aria-label={gt("Search fetched models")}
                  disabled={pickerModels.length === 0}
                  className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground/80 disabled:opacity-60"
                />
              </div>
              <div className="flex shrink-0 items-center gap-2.5 text-xs">
                <span data-silan-mono="" className="text-2xs text-muted-foreground tabular-nums">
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
              <div className="max-h-44 overflow-y-auto divide-y divide-border/55">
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
                          "flex min-h-8.5 items-center gap-2 px-3 py-1 text-xs transition-colors",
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
            ) : (
              <div className="px-3 py-3 text-xs text-muted-foreground">
                <T>
                  Click “Fetch models” to load available models from this endpoint, or enter a model
                  ID directly below.
                </T>
              </div>
            )}

            {showManualEntry ? (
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
                  value={pickerModels.length === 0 ? draft.model : manualModelDraft}
                  onChange={(event) => {
                    if (pickerModels.length === 0) {
                      updateDraft({ model: event.currentTarget.value });
                    } else {
                      setManualModelDraft(event.currentTarget.value);
                    }
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && pickerModels.length > 0) {
                      event.preventDefault();
                      handleAddManualModel();
                    }
                  }}
                  className="h-7.5 min-w-0 flex-1 rounded-md bg-background px-2.5 text-xs text-foreground ring-1 ring-inset ring-border outline-none placeholder:text-muted-foreground/65 focus:ring-1 focus:ring-ring aria-invalid:ring-destructive disabled:opacity-50"
                />
                {pickerModels.length > 0 ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={!canEdit || saving || manualModelDraft.trim() === ""}
                    onClick={handleAddManualModel}
                  >
                    <T>Add model</T>
                  </Button>
                ) : null}
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 bg-silan-mist px-3 py-2">
              <span className="text-xs text-muted-foreground">
                {pickerModels.length > 0 ? (
                  <>
                    <T>Scroll for more models · or</T>{" "}
                    <InlineButton
                      tone="default"
                      disabled={!canEdit || saving}
                      onClick={() => setManualInputOpen((open) => !open)}
                    >
                      <T>+ Enter model ID</T>
                    </InlineButton>
                  </>
                ) : (
                  <T>Enter a model ID or fetch from the endpoint above</T>
                )}
              </span>
              {onSaveSettings ? (
                <Button
                  type="button"
                  size="sm"
                  disabled={!canEdit || saving}
                  onClick={onSaveSettings}
                >
                  {saving ? (
                    <T>Saving…</T>
                  ) : selectedModels.length > 0 ? (
                    gt("Import {count} selected", { count: selectedModels.length })
                  ) : (
                    <T>Save</T>
                  )}
                </Button>
              ) : null}
            </div>
          </div>

          {/* Settings-mode advanced bottom bar */}
          {resolvedShowAdvanced ? (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-0.5 text-xs text-muted-foreground">
              <div className="inline-flex items-center gap-1.5">
                <span>
                  <T>Default thinking</T>
                </span>
                <Select
                  items={efforts}
                  value={draft.effort}
                  disabled={!canEdit || saving}
                  onValueChange={(value) => value && updateDraft({ effort: value })}
                >
                  <SelectTrigger size="compact" className="w-auto min-w-24">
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

              <div className="inline-flex items-center gap-1.5">
                <label htmlFor={`${id}-timeout`}>
                  <T>Wait for first words</T>
                </label>
                <ScrubField
                  id={`${id}-timeout`}
                  value={draft.firstOutputTimeoutSeconds}
                  min={SILAN_FIRST_OUTPUT_TIMEOUT_MIN_SECONDS}
                  max={SILAN_FIRST_OUTPUT_TIMEOUT_MAX_SECONDS}
                  step={10}
                  unitLabel={gt("s", { $context: "seconds unit suffix" })}
                  ariaLabel={gt("Wait for first words (seconds)")}
                  disabled={!canEdit || saving}
                  onChange={(seconds) => updateDraft({ firstOutputTimeoutSeconds: seconds })}
                />
                <span className="text-muted-foreground/85">
                  {gt("Up to ~{minutes} min", { minutes: budgetMinutes })}
                </span>
              </div>

              <label className="inline-flex items-center gap-1.5">
                <span>
                  <T>Context window</T>
                </span>
                <input
                  data-silan-mono=""
                  type="number"
                  min={4}
                  disabled={!canEdit || saving}
                  placeholder="128000"
                  aria-label={gt("Context window (tokens)")}
                  value={draft.contextWindow}
                  onChange={(event) => updateDraft({ contextWindow: event.currentTarget.value })}
                  className="h-6.5 w-22 rounded-md bg-(--silan-protagonist-field-bg) px-2 text-xs text-foreground tabular-nums ring-1 ring-inset ring-(--silan-protagonist-field-border) outline-none focus:ring-1 focus:ring-ring disabled:opacity-50"
                />
              </label>

              {savedModel !== null && onResetToFallback ? (
                <div className="ms-auto">
                  <InlineButton
                    tone="muted"
                    disabled={!canEdit || saving}
                    onClick={onResetToFallback}
                  >
                    <T>Reset to fallback</T>
                  </InlineButton>
                </div>
              ) : null}
            </div>
          ) : null}
        </>
      )}

      {/* Specific connection/fetch failure detail or form validation feedback */}
      {fetchError ? (
        <p
          role="alert"
          className="line-clamp-2 text-xs leading-relaxed break-words text-destructive-foreground"
        >
          {fetchError}
        </p>
      ) : null}
      {ping.status === "failed" && ping.detail ? (
        <p
          role="alert"
          className={cn(
            "line-clamp-2 text-xs leading-relaxed break-words text-destructive-foreground",
            mode === "onboarding" && "mt-2.5",
          )}
        >
          {ping.detail}
        </p>
      ) : null}
      {validationMessage ? (
        <p
          role="alert"
          className={cn(
            "text-xs leading-relaxed text-destructive-foreground",
            mode === "onboarding" && "mt-2.5",
          )}
        >
          {validationMessage}
        </p>
      ) : null}
    </div>
  );
}
