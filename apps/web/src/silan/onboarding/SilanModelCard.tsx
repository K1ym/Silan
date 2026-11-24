import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  ProviderInstanceId,
  SILAN_FIRST_OUTPUT_TIMEOUT_MAX_SECONDS,
  SILAN_FIRST_OUTPUT_TIMEOUT_MIN_SECONDS,
  SilanReasoningEffort,
  type EnvironmentId,
  type ServerSettings,
  type SilanModelProtocol,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { useId, useRef, useState } from "react";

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
  formatModelTestSeconds,
  requiresSilanApiKey,
  resolveSilanModelDraft,
  sanitizeModelTestError,
  SILAN_MODEL_PRESETS,
  silanRunBudgetMinutes,
  type SilanModelDraft,
  type SilanModelPresetId,
  type SilanModelValidationError,
} from "./silanModelCard.logic";
import "./silanOnboarding.css";

const SILAN_TEST_INSTANCE_ID = ProviderInstanceId.make("silan-model");

export type SilanModelPingState =
  | { readonly status: "idle" }
  | { readonly status: "testing" }
  | { readonly status: "connected"; readonly seconds: string }
  | { readonly status: "failed"; readonly detail: string };

export function SilanModelCard({
  mode,
  environmentId,
  savedModel,
  draft,
  onDraftChange,
  validationError,
  onValidationErrorChange,
  saving = false,
  onSaveSettings,
  onResetToFallback,
}: {
  readonly mode: "onboarding" | "settings";
  readonly environmentId: EnvironmentId;
  readonly savedModel: ServerSettings["silanModel"];
  readonly draft: SilanModelDraft;
  readonly onDraftChange: (next: SilanModelDraft) => void;
  readonly validationError: SilanModelValidationError | null;
  readonly onValidationErrorChange: (error: SilanModelValidationError | null) => void;
  readonly saving?: boolean;
  readonly onSaveSettings?: () => void;
  readonly onResetToFallback?: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const canEdit = useAtomValue(
    serverEnvironment.updateSilanModelSettings.permissionAtom(environmentId),
  );
  const canTest = useAtomValue(
    serverEnvironment.listTextGeneratorModels.permissionAtom(environmentId),
  );
  const keyConfigured = savedModel !== null && savedModel.apiKey !== "";
  const [ping, setPing] = useState<SilanModelPingState>({ status: "idle" });
  const [discoveredModels, setDiscoveredModels] = useState<ReadonlyArray<string>>([]);
  const testingRef = useRef(false);

  const updateDraft = (patch: Partial<SilanModelDraft>) => {
    onValidationErrorChange(null);
    if (ping.status === "connected" || ping.status === "failed") {
      setPing({ status: "idle" });
    }
    onDraftChange({ ...draft, ...patch });
  };

  const handlePresetClick = (presetId: SilanModelPresetId) => {
    onValidationErrorChange(null);
    if (ping.status === "connected" || ping.status === "failed") {
      setPing({ status: "idle" });
    }
    onDraftChange(applySilanModelPreset(draft, presetId));
  };

  const handleProtocolClick = (protocol: SilanModelProtocol) => {
    if (draft.protocol === protocol) return;
    updateDraft({ protocol });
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

    if (keyConfigured && !draft.clearKey && draft.keyDraft.trim() === "") {
      setPing({
        status: "failed",
        detail: gt("Enter the API key again to run a live connection test."),
      });
      return;
    }

    testingRef.current = true;
    setPing({ status: "testing" });
    const startedAt = Date.now();
    const apiKey = draft.clearKey ? "" : draft.keyDraft.trim();
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.listTextGeneratorModels,
      {
        environmentId,
        input: {
          id: SILAN_TEST_INSTANCE_ID,
          config: {
            kind: "openaiCompatible",
            baseUrl: draft.baseUrl.trim(),
            apiKey,
            enabled: true,
          },
          test: true,
          model: draft.model.trim(),
        },
      },
      { reportFailure: false },
    );
    testingRef.current = false;

    if (result._tag === "Success") {
      setDiscoveredModels(result.value.models.map((entry) => entry.id));
      setPing({
        status: "connected",
        seconds: formatModelTestSeconds(Date.now() - startedAt),
      });
      return;
    }

    const detail = sanitizeModelTestError(formatEnvironmentQueryError(result.cause), apiKey);
    setPing({ status: "failed", detail });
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

  return (
    <div
      data-silan-model-card={mode}
      className="rounded-xl bg-(--silan-protagonist-bg) px-4.5 pt-4 pb-4.5 ring-1 ring-inset ring-(--silan-protagonist-border)"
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
            {/* oxlint-disable-next-line t3code/no-untranslated-copy -- product name */}
            Silan
          </div>
          <div className="truncate text-xs leading-4.5 text-muted-foreground">
            {mode === "onboarding" ? (
              <T>The model you talk to her with</T>
            ) : (
              <T>The model you talk to her with (separate from coding providers below)</T>
            )}
          </div>
        </div>
        <div className="ms-auto flex shrink-0 items-center gap-3 text-xs">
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
            <span className="inline-flex items-center gap-1.5 text-silan-ok-foreground">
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
          ) : null}
        </div>
      </div>

      {/* Preset chips + protocol inline text selector */}
      <div className="mt-3 flex flex-wrap items-center gap-1.5">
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
      </div>

      {/* 3-column Base URL / Model / API key inputs */}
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

      {/* Settings-mode advanced row (context window, effort, first-output timeout ScrubField, Test & Save) */}
      {mode === "settings" ? (
        <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2.5 border-t border-(--silan-protagonist-divider) pt-3 text-xs text-muted-foreground">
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
              className="h-7 w-24 rounded-lg bg-(--silan-protagonist-field-bg) px-2 text-xs text-foreground tabular-nums ring-1 ring-inset ring-(--silan-protagonist-field-border) outline-none focus:ring-1 focus:ring-ring disabled:opacity-50"
            />
          </label>

          {draft.protocol === "responses" ? (
            <div className="inline-flex items-center gap-1.5">
              <span>
                <T>Reasoning effort</T>
              </span>
              <Select
                items={efforts}
                value={draft.effort}
                disabled={!canEdit || saving}
                onValueChange={(value) => value && updateDraft({ effort: value })}
              >
                <SelectTrigger size="compact" className="w-auto min-w-28">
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

          <div className="inline-flex flex-wrap items-center gap-2">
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
            <span className="text-muted-foreground">
              {gt("Up to ~{minutes} min per run", { minutes: budgetMinutes })}
            </span>
          </div>

          <div className="ms-auto flex items-center gap-3">
            <InlineButton
              tone="default"
              disabled={!canTest || ping.status === "testing" || saving}
              onClick={() => void runConnectivityTest()}
            >
              <T context="silan model">Test</T>
            </InlineButton>
            {savedModel !== null && onResetToFallback ? (
              <InlineButton tone="muted" disabled={!canEdit || saving} onClick={onResetToFallback}>
                <T>Reset</T>
              </InlineButton>
            ) : null}
            {onSaveSettings ? (
              <Button
                type="button"
                size="sm"
                disabled={!canEdit || saving}
                onClick={onSaveSettings}
              >
                {saving ? <T>Saving…</T> : <T>Save</T>}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Specific connection test failure detail or form validation feedback */}
      {ping.status === "failed" && ping.detail ? (
        <p
          role="alert"
          className="mt-2.5 line-clamp-2 text-xs leading-relaxed break-words text-destructive-foreground"
        >
          {ping.detail}
        </p>
      ) : null}
      {validationMessage ? (
        <p role="alert" className="mt-2.5 text-xs leading-relaxed text-destructive-foreground">
          {validationMessage}
        </p>
      ) : null}
    </div>
  );
}
