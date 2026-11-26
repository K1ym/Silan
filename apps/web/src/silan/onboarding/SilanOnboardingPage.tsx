import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { silanModelConfigured } from "@t3tools/client-runtime/state/silan";
import {
  AuthProvidersManageScope,
  AuthTerminalOperateScope,
  ThreadId,
  type EnvironmentId,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ResolvedKeybindingsConfig,
  type ServerConfig,
  type ServerProvider,
  type SilanModelSettingsWrite,
} from "@t3tools/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT, useLocale } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  LaptopIcon,
  ShieldIcon,
  TerminalIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { TYPOGRAPHY_ADVANCED_STORAGE_KEY } from "../../appearanceFonts";
import { ProviderInstanceIcon } from "../../components/chat/ProviderInstanceIcon";
import { AddEnvironmentDialog } from "../../components/settings/AddEnvironmentDialog";
import { AddProviderInstanceDialog } from "../../components/settings/AddProviderInstanceDialog";
import { CodexSetupSection } from "../../components/settings/CodexSetupSection";
import { readCodexSetupMode } from "../../components/settings/CodexSetupSection.logic";
import { ProviderAuthenticationSection } from "../../components/settings/ProviderAuthenticationSection";
import { ProviderCliInstallSection } from "../../components/settings/ProviderCliInstallSection";
import {
  ProviderSetupSection,
  readAntigravityAuthMethod,
} from "../../components/settings/ProviderSetupSection";
import { TerminalViewport } from "../../components/ThreadTerminalDrawer";
import { Button, InlineButton } from "../../components/ui/button";
import { ScrollArea } from "../../components/ui/scroll-area";
import { toastManager } from "../../components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { isElectron } from "../../env";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import {
  persistClientSettingsUpdate,
  useClientSettings,
  usePersistEnvironmentProviderInstanceMutation,
} from "../../hooks/useSettings";
import { cn, isMacPlatform, randomUUID } from "../../lib/utils";
import { completeOnboarding } from "../../onboarding/firstRun";
import {
  resolveOnboardingProviderInstallCommand,
  resolveOnboardingProviderLoginCommand,
  resolveProviderCliInstallCommand,
} from "../../onboarding/providerReadiness.logic";
import {
  cliTerminalStep,
  codexCardProvider,
  codexNeedsSetup,
  turnedOnInstance,
} from "../../onboarding/welcomePage.logic";
import { useEnvironments } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { terminalEnvironment } from "../../state/terminal";
import { useThreadRunningTerminalIds } from "../../state/terminalSessions";
import { useAtomCommand } from "../../state/use-atom-command";
import { SilanCoverFlower, SilanSpineFlower, SilanWordmark } from "./SilanBrandMarks";
import { SilanModelCard } from "./SilanModelCard";
import {
  createInitialSilanModelDraft,
  resolveSilanModelDraft,
  type SilanModelDraft,
  type SilanModelValidationError,
} from "./silanModelCard.logic";
import {
  buildSilanCommonProviderCells,
  listSilanReadyProviders,
  resolveSilanOnboardingSetupState,
  type SilanCommonProviderCell,
} from "./silanOnboarding.logic";
import "./silanOnboarding.css";

const ONBOARDING_TERMINAL_THREAD_ID = ThreadId.make("silan-onboarding-provider-setup");

type TerminalLoginDriver = "codex" | "claudeAgent";

interface ProviderTerminalSession {
  readonly environmentId: EnvironmentId;
  readonly driver: TerminalLoginDriver;
  readonly providerInstanceId: ProviderInstanceId;
  readonly cwd: string;
  readonly command: string;
  readonly keybindings: ResolvedKeybindingsConfig;
}

function asTerminalLoginDriver(driver: ProviderDriverKind): TerminalLoginDriver | null {
  if (driver === "codex") return "codex";
  if (driver === "claudeAgent") return "claudeAgent";
  return null;
}

function SilanLanguageSwitch({
  isChinese,
  variant,
  onSwitch,
}: {
  readonly isChinese: boolean;
  readonly variant: "cover" | "surface";
  readonly onSwitch: (locale: "zh" | "en") => void;
}) {
  const gt = useGT();
  if (variant === "cover") {
    return (
      <div
        role="group"
        aria-label={gt("Language")}
        className="inline-flex items-center gap-3.5 text-sm"
      >
        <button
          type="button"
          data-silan-cover-lang=""
          aria-pressed={isChinese}
          onClick={() => onSwitch("zh")}
          className={cn(
            "cursor-pointer pb-0.5 transition-opacity focus-visible:outline-2 focus-visible:outline-(--silan-cover-fg)",
            isChinese
              ? "font-medium text-(--silan-cover-fg)"
              : "text-(--silan-cover-faint) hover:text-(--silan-cover-muted)",
          )}
        >
          {/* oxlint-disable-next-line t3code/no-untranslated-copy -- native language toggle */}
          中文
        </button>
        <button
          type="button"
          data-silan-cover-lang=""
          aria-pressed={!isChinese}
          onClick={() => onSwitch("en")}
          className={cn(
            "cursor-pointer pb-0.5 transition-opacity focus-visible:outline-2 focus-visible:outline-(--silan-cover-fg)",
            !isChinese
              ? "font-medium text-(--silan-cover-fg)"
              : "text-(--silan-cover-faint) hover:text-(--silan-cover-muted)",
          )}
        >
          EN
        </button>
      </div>
    );
  }

  return (
    <div
      role="group"
      aria-label={gt("Language")}
      className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
    >
      <button
        type="button"
        aria-pressed={isChinese}
        onClick={() => onSwitch("zh")}
        className={cn(
          "cursor-pointer transition-colors focus-visible:outline-2 focus-visible:outline-ring",
          isChinese ? "font-semibold text-foreground" : "hover:text-foreground",
        )}
      >
        {/* oxlint-disable-next-line t3code/no-untranslated-copy -- native language toggle */}
        中文
      </button>
      <span aria-hidden="true" className="text-muted-foreground/55">
        /
      </span>
      <button
        type="button"
        aria-pressed={!isChinese}
        onClick={() => onSwitch("en")}
        className={cn(
          "cursor-pointer transition-colors focus-visible:outline-2 focus-visible:outline-ring",
          !isChinese ? "font-semibold text-foreground" : "hover:text-foreground",
        )}
      >
        EN
      </button>
    </div>
  );
}

export function SilanOnboardingPage({
  environmentId,
  initialStep = "cover",
  onDone,
}: {
  readonly environmentId: EnvironmentId;
  readonly initialStep?: "cover" | "setup";
  readonly onDone: () => void | Promise<void>;
}) {
  const locale = useLocale();
  const onboardingCompletedAt = useClientSettings((settings) => settings.onboardingCompletedAt);
  const { environments } = useEnvironments();
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const alreadyConfigured =
    onboardingCompletedAt !== null ||
    (serverConfig !== null &&
      (silanModelConfigured(serverConfig) || serverConfig.settings.silanModel !== null));

  const [step, setStep] = useState<"cover" | "setup">(initialStep);
  const [connectMachineOpen, setConnectMachineOpen] = useState(false);
  const [connectMachineError, setConnectMachineError] = useState<string | null>(null);

  // Allow Escape to return to chat when onboarding was re-opened from Settings.
  const handleEscape = useEffectEvent(() => {
    if (!alreadyConfigured || connectMachineOpen) return;
    void Promise.resolve(onDone());
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Escape shortcut exits re-opened onboarding
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (
        event.target instanceof HTMLElement &&
        event.target.closest('[role="dialog"], [data-slot$="popup"]') !== null
      ) {
        return;
      }
      event.preventDefault();
      handleEscape();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const isChinese = locale.toLowerCase().startsWith("zh");
  const switchLanguage = (nextLocale: "zh" | "en") => {
    void persistClientSettingsUpdate((current) => ({ ...current, language: nextLocale })).catch(
      () => undefined,
    );
  };

  const openConnectComputers = () => {
    setConnectMachineError(null);
    setConnectMachineOpen(true);
  };

  return (
    <>
      {step === "cover" ? (
        <main
          data-silan-onboarding="cover"
          data-silan-stage-fade=""
          className={cn(
            "relative flex h-dvh min-h-0 w-full flex-col justify-between overflow-hidden bg-(--silan-cover-bg) px-6 pt-8 pb-11 text-(--silan-cover-fg) ring-1 ring-inset ring-(--silan-cover-border) sm:px-14 sm:pt-12 sm:pb-16 lg:px-24 lg:pt-13.5 lg:pb-21.5",
            isElectron && isMacPlatform(navigator.platform) && "pt-14 sm:pt-14 lg:pt-14",
          )}
        >
          {isElectron ? (
            <div aria-hidden="true" className="drag-region absolute inset-x-0 top-0 h-10" />
          ) : null}

          <div className="relative z-10 flex items-center justify-between">
            <SilanLanguageSwitch isChinese={isChinese} variant="cover" onSwitch={switchLanguage} />
          </div>

          <div className="relative z-10 max-w-140">
            <div className="sm:hidden">
              <SilanWordmark height={40} className="text-(--silan-cover-fg)" />
            </div>
            <div className="hidden sm:block">
              <SilanWordmark height={68} className="text-(--silan-cover-fg)" />
            </div>
            <p className="mt-2.5 text-base leading-6 font-normal tracking-wide text-(--silan-cover-muted) sm:mt-4.5 sm:text-xl sm:leading-7.5">
              <T>For now, that's your name</T>
            </p>
            <div className="mt-6 flex flex-col gap-3 sm:mt-10.5 sm:flex-row sm:flex-wrap sm:items-center sm:gap-6">
              <button
                type="button"
                onClick={() => setStep("setup")}
                className="inline-flex h-10 w-full cursor-pointer items-center justify-center rounded-lg bg-(--silan-cover-fg) px-7 text-sm font-medium text-(--silan-cover-bg) transition-opacity hover:opacity-92 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--silan-protagonist-border) sm:w-auto"
              >
                <T>Get started</T>
              </button>
              <button
                type="button"
                onClick={openConnectComputers}
                className="cursor-pointer text-center text-sm text-(--silan-cover-subtle) underline-offset-4 hover:text-(--silan-cover-fg) hover:underline focus-visible:outline-2 focus-visible:outline-(--silan-cover-fg) sm:text-left"
              >
                <T>Connect your other computers</T>
              </button>
            </div>
            <p className="mt-4 text-xs leading-5 text-(--silan-cover-faint) sm:mt-4.5">
              <T>Works locally without signing in.</T>
            </p>
          </div>

          <SilanCoverFlower className="absolute -top-22 -right-22 size-56 text-(--silan-cover-fg) opacity-92 sm:-top-65 sm:-right-65 sm:size-155 sm:opacity-96" />
        </main>
      ) : (
        <SilanOnboardingSetupStep
          key={`${environmentId}:${JSON.stringify(serverConfig?.settings.silanModel ?? null)}`}
          environmentId={environmentId}
          serverConfig={serverConfig}
          isChinese={isChinese}
          onSwitchLanguage={switchLanguage}
          onOpenConnectComputers={openConnectComputers}
          onBack={() => setStep("cover")}
          onDone={onDone}
        />
      )}

      {connectMachineOpen ? (
        <AddEnvironmentDialog
          open
          showTrigger={false}
          routeTarget={null}
          error={connectMachineError}
          savedEnvironments={environments}
          onOpenChange={setConnectMachineOpen}
          onErrorChange={setConnectMachineError}
        />
      ) : null}
    </>
  );
}

function SilanOnboardingSetupStep({
  environmentId,
  serverConfig,
  isChinese,
  onSwitchLanguage,
  onOpenConnectComputers,
  onBack,
  onDone,
}: {
  readonly environmentId: EnvironmentId;
  readonly serverConfig: ServerConfig | null;
  readonly isChinese: boolean;
  readonly onSwitchLanguage: (locale: "zh" | "en") => void;
  readonly onOpenConnectComputers: () => void;
  readonly onBack: () => void;
  readonly onDone: () => void | Promise<void>;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { environments } = useEnvironments();
  const computerLabel =
    environments.find((candidate) => candidate.environmentId === environmentId)?.label ??
    gt("this computer");

  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const updateSilanModel = useAtomCommand(serverEnvironment.updateSilanModelSettings, {
    reportFailure: false,
  });
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const canSaveModel = useAtomValue(
    serverEnvironment.updateSilanModelSettings.permissionAtom(environmentId),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes provider statuses when entering the setup step
  useEffect(() => {
    void refreshProviders({ environmentId, input: {} });
  }, [environmentId, refreshProviders]);

  const savedModel = serverConfig?.settings.silanModel ?? null;
  const [draft, setDraft] = useState<SilanModelDraft>(() =>
    createInitialSilanModelDraft(savedModel),
  );
  const [validationError, setValidationError] = useState<SilanModelValidationError | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [autoSavedModel, setAutoSavedModel] = useState<boolean>(false);
  const [toolsExpanded, setToolsExpanded] = useState(true);
  const finishingRef = useRef(false);
  const modelCardRef = useRef<HTMLDivElement | null>(null);

  const setupState = resolveSilanOnboardingSetupState({
    environmentId,
    draft,
    savedModel,
    computers: environments.map((candidate) => ({
      environmentId: candidate.environmentId,
      label: candidate.label,
      connected: candidate.connection?.phase === "connected",
    })),
  });

  const [addingMoreOpen, setAddingMoreOpen] = useState(false);
  const [turningOnId, setTurningOnId] = useState<ProviderInstanceId | null>(null);
  const [codexSetupId, setCodexSetupId] = useState<ProviderInstanceId | null>(null);
  const [antigravitySetupId, setAntigravitySetupId] = useState<ProviderInstanceId | null>(null);
  const [cliInstallCell, setCliInstallCell] = useState<SilanCommonProviderCell | null>(null);
  const [cliTerminalFor, setCliTerminalFor] = useState<ProviderInstanceId | null>(null);
  const [authInstanceId, setAuthInstanceId] = useState<ProviderInstanceId | null>(null);
  const [terminalSession, setTerminalSession] = useState<ProviderTerminalSession | null>(null);

  const handleAutoSaveModel = async (value: SilanModelSettingsWrite): Promise<boolean> => {
    if (!canSaveModel || serverConfig?.silanModelSettings !== true) return false;
    setSaving(true);
    setSaveError(null);
    const result = await updateSilanModel({
      environmentId,
      input: { model: value },
    });
    setSaving(false);
    if (result._tag === "Success") {
      setAutoSavedModel(true);
      return true;
    }
    setSaveError(gt("Could not save the Silan model settings."));
    return false;
  };

  const [lastCodex, setLastCodex] = useState<ServerProvider | null>(null);
  const listedCodex =
    codexSetupId === null
      ? undefined
      : providers?.find((provider) => provider.instanceId === codexSetupId);
  if (listedCodex !== undefined && listedCodex !== lastCodex) setLastCodex(listedCodex);
  const codexSetupProvider = codexCardProvider({
    providers,
    instanceId: codexSetupId,
    last: lastCodex,
    settings: serverConfig?.settings,
  });
  if (listedCodex !== undefined && codexSetupProvider === null) setCodexSetupId(null);

  const startTerminalLogin = (provider: ServerProvider) => {
    const loginDriver = asTerminalLoginDriver(provider.driver);
    if (
      loginDriver === null ||
      serverConfig === null ||
      !readEnvironmentScope(environmentId, AuthTerminalOperateScope)
    ) {
      return;
    }
    setTerminalSession({
      environmentId,
      driver: loginDriver,
      providerInstanceId: provider.instanceId,
      cwd: serverConfig.cwd,
      command: provider.installed
        ? resolveOnboardingProviderLoginCommand(
            provider,
            serverConfig.settings,
            serverConfig.environment.platform.os,
          )
        : resolveOnboardingProviderInstallCommand(
            loginDriver,
            serverConfig.environment.platform.os,
          ),
      keybindings: serverConfig.keybindings,
    });
  };

  const cliProvider =
    cliTerminalFor === null
      ? undefined
      : providers?.find((provider) => provider.instanceId === cliTerminalFor);
  const cliStep =
    cliProvider === undefined ? "done" : cliTerminalStep(cliProvider, serverConfig?.settings);
  if (cliProvider !== undefined && cliStep !== "wait") {
    setCliTerminalFor(null);
    if (cliStep === "open") startTerminalLogin(cliProvider);
  }

  const handleTurnOnProvider = async (provider: ServerProvider) => {
    if (serverConfig === null || turningOnId !== null) return;
    setTurningOnId(provider.instanceId);
    const instance = serverConfig.settings.providerInstances[provider.instanceId] ?? {
      driver: provider.driver,
    };
    const result = await persistProviderInstance({
      operation: "upsert",
      instanceId: provider.instanceId,
      instance: turnedOnInstance(instance),
    });
    setTurningOnId(null);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const cause = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt("Could not enable provider"),
          ...(cause instanceof Error ? { description: cause.message } : {}),
        });
      }
      return;
    }
    void refreshProviders({ environmentId, input: { instanceId: provider.instanceId } });
  };

  const handleSignInClick = (cell: SilanCommonProviderCell) => {
    const { provider } = cell;
    if (!provider) return;
    if (serverConfig !== null && codexNeedsSetup(provider, serverConfig.settings)) {
      setAuthInstanceId(null);
      setCodexSetupId((current) => (current === provider.instanceId ? null : provider.instanceId));
      return;
    }
    if (
      asTerminalLoginDriver(provider.driver) !== null &&
      canOperateTerminal &&
      serverConfig !== null
    ) {
      setCodexSetupId(null);
      setAuthInstanceId(null);
      startTerminalLogin(provider);
      return;
    }
    if (provider.setup?.canAuthenticate === true && canManageProviders) {
      setCodexSetupId(null);
      setAuthInstanceId((current) =>
        current === provider.instanceId ? null : provider.instanceId,
      );
      return;
    }
    void navigate({
      to: "/settings/providers",
      search: { environmentId, instanceId: provider.instanceId },
    });
  };

  const completeAndExit = async () => {
    finishingRef.current = true;
    setSaving(true);
    try {
      await completeOnboarding();
      await onDone();
    } catch {
      setSaveError(gt("Could not finish setup. Check your connection and try again."));
    }
    setSaving(false);
    finishingRef.current = false;
  };

  const focusModelField = (error: SilanModelValidationError) => {
    const root = modelCardRef.current;
    if (!root) return;
    root.scrollIntoView({ behavior: "smooth", block: "nearest" });
    const selector =
      error === "invalidBaseUrl"
        ? 'input[type="url"]'
        : error === "missingApiKey"
          ? 'input[type="password"]'
          : 'input[id$="-manual-model"], input[type="text"]';
    root.querySelector<HTMLInputElement>(selector)?.focus();
  };

  const handleFocusModelSetup = () => {
    setSaveError(null);
    const strict = resolveSilanModelDraft(draft, {
      savedModel,
      allowEmptyExit: false,
    });
    const error = strict.kind === "invalid" ? strict.error : "missingApiKey";
    setValidationError(error);
    focusModelField(error);
  };

  const handleInstallClick = (cell: SilanCommonProviderCell) => {
    const { provider } = cell;
    if (cell.driver === "codex" && provider) {
      setAntigravitySetupId(null);
      setCliInstallCell(null);
      setAuthInstanceId(null);
      setCodexSetupId((current) => (current === provider.instanceId ? null : provider.instanceId));
      return;
    }
    if (cell.driver === "antigravity") {
      setCodexSetupId(null);
      setCliInstallCell(null);
      setAuthInstanceId(null);
      setAntigravitySetupId((current) => (current === cell.instanceId ? null : cell.instanceId));
      return;
    }
    const platform = serverConfig?.environment.platform.os ?? "unknown";
    if (resolveProviderCliInstallCommand(cell.driver, platform) !== null) {
      setCodexSetupId(null);
      setAntigravitySetupId(null);
      setAuthInstanceId(null);
      setTerminalSession(null);
      setCliInstallCell((current) => (current?.instanceId === cell.instanceId ? null : cell));
      return;
    }
    void navigate({
      to: "/settings/providers",
      search: { environmentId, instanceId: cell.instanceId },
    });
  };

  const handleFinish = async () => {
    if (finishingRef.current || saving) return;
    setSaveError(null);

    const resolution = resolveSilanModelDraft(draft, {
      savedModel,
      allowEmptyExit: false,
    });
    if (resolution.kind !== "valid") {
      const error = resolution.kind === "invalid" ? resolution.error : "missingModel";
      setValidationError(error);
      focusModelField(error);
      return;
    }

    if (!canSaveModel || serverConfig?.silanModelSettings !== true) {
      await completeAndExit();
      return;
    }

    // If auto-save already persisted this exact config and the user hasn't typed a new key, exit immediately.
    if (autoSavedModel && draft.keyDraft.trim() === "" && !draft.clearKey && savedModel !== null) {
      await completeAndExit();
      return;
    }

    finishingRef.current = true;
    setSaving(true);
    try {
      const result = await updateSilanModel({
        environmentId,
        input: { model: resolution.value },
      });
      if (result._tag === "Failure") {
        setSaveError(gt("Could not save the Silan model settings."));
      } else {
        await completeOnboarding();
        await onDone();
      }
    } catch {
      setSaveError(gt("Could not finish setup. Check your connection and try again."));
    }
    setSaving(false);
    finishingRef.current = false;
  };

  const handleBrowseFirst = async () => {
    if (finishingRef.current || saving) return;
    setValidationError(null);
    setSaveError(null);
    await completeAndExit();
  };

  const commonCells = buildSilanCommonProviderCells({
    providers,
    settings: serverConfig?.settings,
    policy: serverConfig?.managedPolicy,
  });
  const readyProviders = listSilanReadyProviders({
    providers,
    settings: serverConfig?.settings,
    policy: serverConfig?.managedPolicy,
  });
  const activeAuthProvider =
    authInstanceId === null
      ? undefined
      : providers?.find((candidate) => candidate.instanceId === authInstanceId);
  if (activeAuthProvider?.auth.status === "authenticated") {
    setAuthInstanceId(null);
  }
  const activeAntigravityProvider =
    antigravitySetupId === null
      ? undefined
      : providers?.find((candidate) => candidate.instanceId === antigravitySetupId);
  const activeAntigravityInstance =
    antigravitySetupId !== null
      ? serverConfig?.settings.providerInstances[antigravitySetupId]
      : undefined;
  const activeCliInstallProvider =
    cliInstallCell !== null
      ? providers?.find((candidate) => candidate.instanceId === cliInstallCell.instanceId)
      : undefined;
  if (cliInstallCell !== null && activeCliInstallProvider?.installed) {
    setCliInstallCell(null);
  }
  const platformOs = serverConfig?.environment.platform.os ?? "unknown";

  return (
    <div
      data-silan-onboarding="setup"
      data-silan-stage-fade=""
      className="flex h-dvh min-h-0 w-full flex-col overflow-hidden text-foreground lg:flex-row"
    >
      {/* Left 320px Nested Rounded Spine (Desktop >= 1024px) */}
      <aside
        data-silan-onboard-spine=""
        className={cn(
          "relative hidden h-full w-80 shrink-0 flex-col justify-between overflow-hidden px-7 pt-8.5 pb-6.5 lg:flex",
          isElectron && isMacPlatform(navigator.platform) && "lg:pt-11",
        )}
      >
        {isElectron ? (
          <div aria-hidden="true" className="drag-region absolute inset-x-0 top-0 z-20 h-11" />
        ) : null}
        <SilanSpineFlower className="absolute -top-17.5 -right-17.5 size-37.5 text-(--silan-onboard-idle-flower)" />

        <div className="relative z-10">
          <div className="flex items-center justify-between gap-3">
            <SilanWordmark height={24} className="text-foreground" />
            <SilanLanguageSwitch
              isChinese={isChinese}
              variant="surface"
              onSwitch={onSwitchLanguage}
            />
          </div>

          <div className="mt-8.5 flex flex-col gap-5">
            <div className="min-w-0">
              <div className="text-xs text-muted-foreground">
                <T>Her model</T>
              </div>
              {setupState.spineModel.ready ? (
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-sm font-medium text-foreground">
                  <span
                    className="size-1.75 shrink-0 rounded-full bg-silan-ok"
                    aria-hidden="true"
                  />
                  <span data-silan-mono="" className="min-w-0 truncate text-xs text-foreground">
                    {setupState.spineModel.model}
                  </span>
                  {setupState.spineModel.importedCount > 1 ? (
                    <span className="text-2xs font-normal text-muted-foreground">
                      {gt("({count} imported)", { count: setupState.spineModel.importedCount })}
                    </span>
                  ) : null}
                </div>
              ) : (
                <div className="mt-1.5 flex items-center gap-1.5 text-sm text-muted-foreground">
                  <span
                    className="size-1.75 shrink-0 rounded-full bg-silan-ochre"
                    aria-hidden="true"
                  />
                  <span>
                    <T>Not configured yet</T>
                  </span>
                </div>
              )}
            </div>

            <div className="min-w-0">
              <div className="text-xs text-muted-foreground">
                <T>Other computers (optional)</T>
              </div>
              {setupState.connectedOtherComputers > 0 ? (
                <div className="mt-1.5 flex items-center gap-1.5 text-xs text-foreground">
                  <span
                    className="size-1.75 shrink-0 rounded-full bg-silan-ok"
                    aria-hidden="true"
                  />
                  <span className="truncate">
                    {gt(
                      "{count, plural, one {Connected {count} other computer} other {Connected {count} other computers}}",
                      { count: setupState.connectedOtherComputers },
                    )}
                  </span>
                </div>
              ) : (
                <div className="mt-1.5 text-xs leading-5 text-muted-foreground">
                  {setupState.customComputerName
                    ? gt("Not signed in · Using {computer} only", {
                        computer: setupState.customComputerName,
                      })
                    : gt("Not signed in · Local to this computer")}
                </div>
              )}
            </div>

            <div className="min-w-0">
              <div className="text-xs text-muted-foreground">
                <T>Language</T>
              </div>
              <div className="mt-1.5 text-xs leading-5 text-muted-foreground">
                {/* oxlint-disable-next-line t3code/no-untranslated-copy -- native language display name */}
                {isChinese ? "简体中文" : "English"}
              </div>
            </div>
          </div>
        </div>

        <div className="relative z-10 flex flex-col gap-3.5">
          <div className="flex items-start gap-1.5 text-xs leading-5 text-muted-foreground">
            <ShieldIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <p>
              <T>
                Keys and chats stay on this computer. Works in full without signing in, and you can
                change anything anytime in Settings.
              </T>
            </p>
          </div>
          <button
            type="button"
            onClick={onBack}
            className="inline-flex w-fit cursor-pointer items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <ChevronLeftIcon className="size-3.5 shrink-0" aria-hidden="true" />
            <span>
              <T>Back to cover</T>
            </span>
          </button>
        </div>
      </aside>

      {/* Right Nested Rounded Paper Panel (Full-bleed on narrow < 1024px) */}
      <main
        data-silan-onboard-main=""
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      >
        {isElectron ? (
          <div
            aria-hidden="true"
            className="drag-region h-11 shrink-0 wco:pr-(--workspace-native-controls-inset)"
          />
        ) : null}

        {/* Narrow (< 1024px) top bar replacing the 320px spine */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border/70 px-4 py-2.5 sm:px-8 lg:hidden">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex cursor-pointer items-center gap-1 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <ChevronLeftIcon className="size-3.5 shrink-0" aria-hidden="true" />
            <span>
              <T>Back to cover</T>
            </span>
          </button>
          <SilanLanguageSwitch
            isChinese={isChinese}
            variant="surface"
            onSwitch={onSwitchLanguage}
          />
        </div>

        <form
          noValidate
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void handleFinish();
          }}
        >
          <ScrollArea className="min-h-0 flex-1">
            <div className="mx-auto flex w-full max-w-240 flex-col gap-3.5 px-4 py-5 sm:px-8 lg:px-14.5 lg:pt-6 lg:pb-4">
              <div>
                <h1
                  data-silan-display=""
                  className="text-xl leading-7 font-medium tracking-tight text-foreground sm:text-2xl sm:leading-8"
                >
                  <T>Set up her model</T>
                </h1>
                <p className="mt-1 text-xs leading-5 text-muted-foreground sm:text-sm">
                  <T>
                    Pick a provider to fetch models and choose a default, or browse first and
                    configure later.
                  </T>
                </p>
              </div>

              {/* Protagonist Card: Her Model (reuses W-19 SilanModelCard picker mode) */}
              <div ref={modelCardRef} data-silan-onboarding-model-slot="" className="space-y-2.5">
                {serverConfig === null ? (
                  <p className="py-4 text-sm text-muted-foreground" role="status">
                    <T>Connecting…</T>
                  </p>
                ) : (
                  <SilanModelCard
                    mode="picker"
                    showProtocol={false}
                    environmentId={environmentId}
                    savedModel={savedModel}
                    draft={draft}
                    onDraftChange={(next) => {
                      setSaveError(null);
                      setAutoSavedModel(false);
                      setDraft(next);
                    }}
                    validationError={validationError}
                    onValidationErrorChange={setValidationError}
                    saving={saving}
                    autoSaveStatus={autoSavedModel ? "saved" : "idle"}
                    onAutoSave={handleAutoSaveModel}
                  />
                )}

                {!setupState.isModelReady && savedModel === null ? (
                  <div className="rounded-xl bg-background px-3.5 py-2.5 ring-1 ring-inset ring-border">
                    <div className="text-xs font-medium text-foreground">
                      <T>No API key handy right now?</T>
                    </div>
                    <p className="mt-0.5 text-xs leading-4.5 text-muted-foreground">
                      <T>
                        Click “Browse first” below to start spaces or write notes right away. She
                        won't be able to reply until a model is added, and you can set one up
                        anytime.
                      </T>
                    </p>
                  </div>
                ) : null}
              </div>

              {/* Middle Optional Strip: Connect Your Other Computers (No Login Wall) */}
              <div
                data-silan-onboarding-connect=""
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-silan-mist px-3.5 py-3 ring-1 ring-inset ring-border"
              >
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-background text-primary ring-1 ring-inset ring-border">
                    <LaptopIcon className="size-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-sm leading-5 font-medium text-foreground">
                      <T>Connect your other computers (optional)</T>
                    </div>
                    <p className="text-xs leading-4.5 text-muted-foreground">
                      <T>
                        Sign in with the same account to find your other computers automatically
                        with email code, GitHub, or Google, or set it up later.
                      </T>
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={onOpenConnectComputers}
                  className="inline-flex h-7.5 shrink-0 cursor-pointer items-center justify-center rounded-lg bg-silan-row px-3 text-xs font-medium whitespace-nowrap text-foreground transition-colors hover:bg-silan-row-on focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <T>Sign in or pair…</T>
                </button>
              </div>

              {/* Bottom Optional Collapsible Strip: Coding & Task Tools */}
              <div
                data-silan-onboarding-tools=""
                className="overflow-hidden rounded-xl bg-background ring-1 ring-inset ring-border"
              >
                <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm leading-5 font-medium text-foreground">
                      <T>Coding & task tools (optional)</T>
                    </div>
                    <p className="text-xs leading-4.5 text-muted-foreground">
                      {providers == null ? (
                        <T>Checking coding tools on this computer…</T>
                      ) : readyProviders.length > 0 ? (
                        gt(
                          "Detected {names} signed in on this computer. Other tools can be enabled anytime in Settings > Coding providers.",
                          {
                            names: readyProviders.map((entry) => entry.displayName).join(" · "),
                          },
                        )
                      ) : (
                        <T>
                          Used when bots write code or run tasks. Enable anytime in Settings &gt;
                          Coding providers.
                        </T>
                      )}
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-expanded={toolsExpanded}
                    onClick={() => setToolsExpanded((open) => !open)}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-xs font-medium whitespace-nowrap text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <span>
                      {toolsExpanded ? (
                        <T>Hide tools</T>
                      ) : (
                        gt("Show {count} tools", { count: commonCells.length })
                      )}
                    </span>
                    {toolsExpanded ? (
                      <ChevronDownIcon className="size-3.5 shrink-0" aria-hidden="true" />
                    ) : (
                      <ChevronRightIcon className="size-3.5 shrink-0" aria-hidden="true" />
                    )}
                  </button>
                </div>

                {toolsExpanded ? (
                  <div className="border-t border-border px-3.5 pt-2.5 pb-3">
                    <div className="mb-2 flex items-center justify-end text-xs">
                      <InlineButton
                        tone="default"
                        disabled={!canManageProviders}
                        onClick={() => setAddingMoreOpen(true)}
                      >
                        <T>+ More providers…</T>
                      </InlineButton>
                    </div>

                    <div className="grid grid-cols-1 border-y border-border sm:grid-cols-2">
                      {commonCells.map((cell, index) => (
                        <div
                          key={cell.driver}
                          className={cn(
                            "flex h-12 min-w-0 items-center gap-2.5 border-border",
                            index > 0 && "max-sm:border-t",
                            index >= 2 && "sm:border-t",
                            index % 2 === 0 ? "sm:border-r sm:pe-4 sm:ps-0.5" : "sm:pe-0.5 sm:ps-4",
                          )}
                        >
                          <span className="grid size-7 shrink-0 place-items-center rounded-md bg-silan-mist ring-1 ring-inset ring-foreground/6">
                            <ProviderInstanceIcon
                              driverKind={cell.driver}
                              displayName={cell.displayName}
                              badgeContent="none"
                              iconClassName="size-4"
                            />
                          </span>
                          <span className="min-w-0 truncate text-sm font-medium text-foreground">
                            {cell.displayName}
                          </span>
                          {cell.version ? (
                            <span
                              data-silan-mono=""
                              className="shrink-0 text-xs leading-4 text-muted-foreground"
                            >
                              {cell.version}
                            </span>
                          ) : null}
                          <span className="flex-1" />
                          <SilanCommonProviderStatusAction
                            environmentId={environmentId}
                            cell={cell}
                            platform={platformOs}
                            turningOn={turningOnId === cell.instanceId}
                            canManageProviders={canManageProviders}
                            canOperateTerminal={canOperateTerminal}
                            onSignIn={() => handleSignInClick(cell)}
                            onInstall={() => handleInstallClick(cell)}
                            onTurnOn={() => {
                              if (cell.provider) void handleTurnOnProvider(cell.provider);
                            }}
                          />
                        </div>
                      ))}
                    </div>

                    {codexSetupProvider !== null && serverConfig !== null ? (
                      <div className="mt-3">
                        <OnboardingCodexInlineSetup
                          environmentId={environmentId}
                          provider={codexSetupProvider}
                          serverConfig={serverConfig}
                          onUseCliChange={(useCli) =>
                            setCliTerminalFor(useCli ? codexSetupProvider.instanceId : null)
                          }
                        />
                      </div>
                    ) : null}

                    {antigravitySetupId !== null && serverConfig !== null ? (
                      <div className="mt-3 rounded-xl border border-border bg-background px-3 py-1">
                        <ProviderSetupSection
                          environmentId={environmentId}
                          environmentLabel={computerLabel}
                          instanceId={antigravitySetupId}
                          provider={activeAntigravityProvider}
                          binaryPath={
                            activeAntigravityInstance?.config !== null &&
                            typeof activeAntigravityInstance?.config === "object" &&
                            "binaryPath" in activeAntigravityInstance.config &&
                            typeof activeAntigravityInstance.config.binaryPath === "string"
                              ? activeAntigravityInstance.config.binaryPath.trim()
                              : ""
                          }
                          authMethod={readAntigravityAuthMethod(activeAntigravityInstance?.config)}
                          enabled={activeAntigravityProvider?.enabled ?? true}
                          readOnly={!canManageProviders}
                          onEnable={() => {
                            if (activeAntigravityProvider) {
                              void handleTurnOnProvider(activeAntigravityProvider);
                            }
                          }}
                        />
                      </div>
                    ) : null}

                    {cliInstallCell !== null ? (
                      <div className="mt-3 overflow-hidden rounded-xl border border-border">
                        <ProviderCliInstallSection
                          environmentId={environmentId}
                          instanceId={cliInstallCell.instanceId}
                          driver={cliInstallCell.driver}
                          displayName={cliInstallCell.displayName}
                          readOnly={!canManageProviders}
                          compact
                        />
                      </div>
                    ) : null}

                    {activeAuthProvider !== undefined ? (
                      <div className="mt-3 rounded-xl border border-border bg-background px-3 py-1">
                        <ProviderAuthenticationSection
                          key={`${environmentId}:${activeAuthProvider.instanceId}`}
                          environmentId={environmentId}
                          environmentLabel={computerLabel}
                          instanceId={activeAuthProvider.instanceId}
                          provider={activeAuthProvider}
                          readOnly={!canManageProviders}
                        />
                      </div>
                    ) : null}

                    {terminalSession !== null ? (
                      <OnboardingProviderTerminal
                        key={`${terminalSession.environmentId}:${terminalSession.providerInstanceId}:${terminalSession.driver}`}
                        session={terminalSession}
                        onCommandFinished={() =>
                          void refreshProviders({
                            environmentId,
                            input: { instanceId: terminalSession.providerInstanceId },
                          })
                        }
                        onClose={() => {
                          setTerminalSession(null);
                          void refreshProviders({ environmentId, input: {} });
                        }}
                      />
                    ) : null}
                  </div>
                ) : null}
              </div>

              {saveError ? (
                <p role="alert" className="text-xs text-destructive-foreground">
                  {saveError}
                </p>
              ) : null}
            </div>
          </ScrollArea>

          {/* Sticky Unblocked Dual-Path Footer */}
          <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-border bg-(--silan-paper) px-4 py-3 sm:px-8 lg:h-16 lg:px-14.5">
            <span className="hidden text-xs text-muted-foreground sm:inline">
              <T>Everything here can be changed anytime in Settings</T>
            </span>
            <div className="grid w-full grid-cols-2 items-center gap-2.5 sm:ms-auto sm:flex sm:w-auto">
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleBrowseFirst()}
                className="inline-flex h-8.5 cursor-pointer items-center justify-center rounded-lg bg-silan-row px-3.5 text-sm font-medium whitespace-nowrap text-foreground transition-colors hover:bg-silan-row-on focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50"
              >
                <T>Browse first</T>
              </button>
              {setupState.isModelReady ? (
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex h-8.5 cursor-pointer items-center justify-center rounded-lg bg-silan-action px-4 text-sm font-medium whitespace-nowrap text-silan-action-foreground transition-colors hover:bg-silan-action-hover focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50"
                >
                  {saving ? <T>Saving…</T> : <T>Enter chat</T>}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleFocusModelSetup}
                  className="inline-flex h-8.5 cursor-pointer items-center justify-center rounded-lg bg-silan-action px-4 text-sm font-medium whitespace-nowrap text-silan-action-foreground transition-colors hover:bg-silan-action-hover focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50"
                >
                  <T>Set up model</T>
                </button>
              )}
            </div>
          </footer>
        </form>
      </main>

      {addingMoreOpen ? (
        <AddProviderInstanceDialog
          open
          environmentId={environmentId}
          environmentLabel={computerLabel}
          showMoreProviders
          onOpenChange={setAddingMoreOpen}
          onCreated={() => {
            void refreshProviders({ environmentId, input: {} });
          }}
        />
      ) : null}
    </div>
  );
}

function SilanCommonProviderStatusAction({
  environmentId,
  cell,
  platform,
  turningOn,
  canManageProviders,
  canOperateTerminal,
  onSignIn,
  onInstall,
  onTurnOn,
}: {
  readonly environmentId: EnvironmentId;
  readonly cell: SilanCommonProviderCell;
  readonly platform: ServerConfig["environment"]["platform"]["os"];
  readonly turningOn: boolean;
  readonly canManageProviders: boolean;
  readonly canOperateTerminal: boolean;
  readonly onSignIn: () => void;
  readonly onInstall: () => void;
  readonly onTurnOn: () => void;
}) {
  const gt = useGT();
  const { isCopied, copyToClipboard } = useCopyToClipboard();
  const cliInstallCommand = resolveProviderCliInstallCommand(cell.driver, platform);
  const supportsManagedInstall =
    cell.driver === "antigravity" || cell.provider?.setup?.canInstall === true;

  switch (cell.status) {
    case "checking":
      return (
        <span className="shrink-0 text-xs text-muted-foreground">
          <T>Checking…</T>
        </span>
      );
    case "ready":
      return (
        <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-silan-ok-foreground">
          <span className="size-1.5 rounded-full bg-silan-ok" aria-hidden="true" />
          <T>Ready</T>
        </span>
      );
    case "signIn":
      return (
        <span className="inline-flex shrink-0 items-center gap-2 text-xs">
          <span className="text-silan-ochre-foreground">
            <T>Not signed in</T>
          </span>
          <InlineButton tone="default" onClick={onSignIn}>
            <T context="silan onboarding">Sign in</T>
          </InlineButton>
        </span>
      );
    case "disabled":
      return (
        <span className="inline-flex shrink-0 items-center gap-2 text-xs">
          <span className="text-muted-foreground">
            <T context="provider status">Off</T>
          </span>
          <InlineButton
            tone="default"
            disabled={!canManageProviders || turningOn}
            onClick={onTurnOn}
          >
            <T>Turn on</T>
          </InlineButton>
        </span>
      );
    case "attention":
      return (
        <span className="shrink-0 text-xs">
          <InlineButton
            tone="default"
            render={
              <Link
                to="/settings/providers"
                search={{ environmentId, instanceId: cell.instanceId }}
              />
            }
          >
            <T>Set up</T>
          </InlineButton>
        </span>
      );
    case "notInstalled":
      if (supportsManagedInstall) {
        return (
          <button
            type="button"
            disabled={!canManageProviders}
            onClick={onInstall}
            className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-lg bg-(--silan-paper) px-2.5 text-xs font-medium whitespace-nowrap text-primary ring-1 ring-inset ring-primary/45 transition-colors hover:bg-silan-row focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50"
          >
            <DownloadIcon className="size-3 shrink-0" aria-hidden="true" />
            <span>
              <T>One-click install</T>
            </span>
          </button>
        );
      }
      if (cliInstallCommand) {
        return (
          <span className="inline-flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={onInstall}
              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg bg-(--silan-paper) px-2.5 text-xs font-medium whitespace-nowrap text-foreground ring-1 ring-inset ring-border transition-colors hover:bg-silan-row focus-visible:outline-2 focus-visible:outline-ring"
            >
              <TerminalIcon className="size-3 shrink-0" aria-hidden="true" />
              <span>{canOperateTerminal ? <T>Terminal install</T> : <T>Install</T>}</span>
            </button>
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={gt("Copy {name} install command", { name: cell.displayName })}
                    onClick={() => copyToClipboard(cliInstallCommand)}
                    className="grid size-7 cursor-pointer place-items-center rounded-lg bg-(--silan-paper) text-muted-foreground ring-1 ring-inset ring-border transition-colors hover:bg-silan-row hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    {isCopied ? (
                      <CheckIcon className="size-3 text-silan-ok-foreground" aria-hidden="true" />
                    ) : (
                      <CopyIcon className="size-3" aria-hidden="true" />
                    )}
                  </button>
                }
              />
              <TooltipPopup side="top">
                {isCopied ? gt("Copied") : gt("Copy install command")}
              </TooltipPopup>
            </Tooltip>
          </span>
        );
      }
      return (
        <span className="shrink-0 text-xs">
          <InlineButton
            tone="default"
            render={
              <Link
                to="/settings/providers"
                search={{ environmentId, instanceId: cell.instanceId }}
              />
            }
          >
            <T>Set up</T>
          </InlineButton>
        </span>
      );
  }
}

function OnboardingCodexInlineSetup({
  environmentId,
  provider,
  serverConfig,
  onUseCliChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider;
  readonly serverConfig: ServerConfig;
  readonly onUseCliChange: (useCli: boolean) => void;
}) {
  const gt = useGT();
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const instanceId = provider.instanceId;
  const instance = serverConfig.settings.providerInstances[instanceId] ?? {
    driver: provider.driver,
    config: {},
  };
  const config =
    instance.config !== null && typeof instance.config === "object" ? instance.config : {};
  const mode = readCodexSetupMode(config);
  const changeMode = (setupMode: "managed" | "existing") => {
    onUseCliChange(setupMode === "existing");
    const unchanged = mode === setupMode && provider.enabled;
    if (unchanged || !readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
    void persistProviderInstance({
      operation: "upsert",
      instanceId,
      instance: { ...instance, enabled: true, config: { ...config, enabled: true, setupMode } },
    }).then((result) => {
      if (result._tag === "Failure") {
        onUseCliChange(false);
        if (!isAtomCommandInterrupted(result)) {
          const cause = squashAtomCommandFailure(result);
          toastManager.add({
            type: "error",
            title: gt("Could not save Codex setup"),
            ...(cause instanceof Error ? { description: cause.message } : {}),
          });
        }
      }
    });
  };
  return (
    <CodexSetupSection
      presentation="onboarding"
      environmentId={environmentId}
      instanceId={instanceId}
      provider={provider}
      mode={mode}
      enabled={provider.enabled}
      readOnly={!canManageProviders}
      existingCliDisabled={!canOperateTerminal}
      displayName="Codex"
      onModeChange={changeMode}
    />
  );
}

function OnboardingProviderTerminal({
  session,
  onCommandFinished,
  onClose,
}: {
  readonly session: ProviderTerminalSession;
  readonly onCommandFinished: () => void;
  readonly onClose: () => void;
}) {
  const { command, cwd, driver, environmentId, keybindings, providerInstanceId } = session;
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const gt = useGT();
  const [advancedTypography] = useLocalStorage(
    TYPOGRAPHY_ADVANCED_STORAGE_KEY,
    false,
    Schema.Boolean,
  );
  const openTerminal = useAtomCommand(terminalEnvironment.open, { reportFailure: false });
  const writeTerminal = useAtomCommand(terminalEnvironment.write, { reportFailure: false });
  const closeTerminal = useAtomCommand(terminalEnvironment.close, { reportFailure: false });
  const setupQueueRef = useRef(Promise.resolve());
  const setupGenerationRef = useRef(0);
  const activeSetupGenerationRef = useRef<number | null>(null);
  const [terminalId] = useState(() => `silan-onboarding-${driver}-${randomUUID()}`);
  const threadRef = scopeThreadRef(environmentId, ONBOARDING_TERMINAL_THREAD_ID);
  const [setupAttempt, setSetupAttempt] = useState(0);
  const [setupState, setSetupState] = useState<
    "preparing" | "ready" | "openFailed" | "writeFailed"
  >("preparing");
  const terminalReady = setupState === "ready" || setupState === "writeFailed";
  const commandRunning = useThreadRunningTerminalIds({
    environmentId,
    threadId: ONBOARDING_TERMINAL_THREAD_ID,
  }).includes(terminalId);
  const commandStartedRef = useRef(false);
  const handleCommandFinished = useEffectEvent(onCommandFinished);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes provider status after the login command finishes
  useEffect(() => {
    if (commandRunning) {
      commandStartedRef.current = true;
    } else if (commandStartedRef.current) {
      commandStartedRef.current = false;
      handleCommandFinished();
    }
  }, [commandRunning]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens PTY session, writes sign-in command, and cleans up on unmount
  useEffect(() => {
    const generation = setupGenerationRef.current + 1;
    setupGenerationRef.current = generation;
    activeSetupGenerationRef.current = generation;
    // oxlint-disable-next-line react/set-state-in-effect -- resets terminal status on retry
    setSetupState("preparing");

    setupQueueRef.current = setupQueueRef.current.then(async () => {
      if (activeSetupGenerationRef.current !== generation) return;
      if (!readEnvironmentScope(environmentId, AuthTerminalOperateScope)) {
        setSetupState("openFailed");
        return;
      }
      const opened = await openTerminal({
        environmentId,
        input: {
          threadId: ONBOARDING_TERMINAL_THREAD_ID,
          terminalId,
          cwd,
          providerInstanceId,
        },
      });
      if (opened._tag !== "Success") {
        if (activeSetupGenerationRef.current === generation) setSetupState("openFailed");
        return;
      }
      if (activeSetupGenerationRef.current !== generation) return;
      if (!readEnvironmentScope(environmentId, AuthTerminalOperateScope)) {
        setSetupState("writeFailed");
        return;
      }
      const wrote = await writeTerminal({
        environmentId,
        input: { threadId: ONBOARDING_TERMINAL_THREAD_ID, terminalId, data: command },
      });
      if (activeSetupGenerationRef.current !== generation) return;
      setSetupState(wrote._tag === "Success" ? "ready" : "writeFailed");
    });

    return () => {
      if (activeSetupGenerationRef.current === generation) {
        activeSetupGenerationRef.current = null;
      }
      setupQueueRef.current = setupQueueRef.current.then(async () => {
        if (!readEnvironmentScope(environmentId, AuthTerminalOperateScope)) return;
        await closeTerminal({
          environmentId,
          input: { threadId: ONBOARDING_TERMINAL_THREAD_ID, terminalId, deleteHistory: true },
        });
      });
    };
  }, [
    closeTerminal,
    command,
    cwd,
    environmentId,
    openTerminal,
    providerInstanceId,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- retry counter triggers PTY reopen
    setupAttempt,
    terminalId,
    writeTerminal,
  ]);

  return (
    <div
      data-thread-terminal-drawer
      className="mt-4 overflow-hidden rounded-xl border border-border bg-background text-foreground"
    >
      <div className="flex items-center justify-between border-b border-border px-3 py-1.5">
        <span className="text-xs text-muted-foreground">
          {!canOperateTerminal
            ? gt("This connection cannot control terminals.")
            : setupState === "ready"
              ? gt("Review the command, then press Enter to run it.")
              : setupState === "openFailed"
                ? gt("Could not open the setup terminal.")
                : gt("Preparing command...")}
        </span>
        <div className="flex items-center gap-1">
          {setupState === "openFailed" ? (
            <Button
              size="xs"
              variant="ghost"
              disabled={!canOperateTerminal}
              onClick={() => setSetupAttempt((value) => value + 1)}
            >
              <T>Retry</T>
            </Button>
          ) : null}
          <Button size="xs" variant="ghost-muted" onClick={onClose}>
            <T>Close</T>
          </Button>
        </div>
      </div>
      <div className="h-56">
        {terminalReady ? (
          <TerminalViewport
            threadRef={threadRef}
            threadId={ONBOARDING_TERMINAL_THREAD_ID}
            terminalId={terminalId}
            terminalLabel={gt("Sign in: {agent}", { agent: driver })}
            cwd={cwd}
            providerInstanceId={providerInstanceId}
            advancedTypography={advancedTypography}
            onSessionExited={onClose}
            autoFocus
            visible
            keybindings={keybindings}
          />
        ) : null}
      </div>
    </div>
  );
}
