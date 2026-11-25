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
} from "@t3tools/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { TYPOGRAPHY_ADVANCED_STORAGE_KEY } from "../../appearanceFonts";
import { ProviderInstanceIcon } from "../../components/chat/ProviderInstanceIcon";
import { AddEnvironmentDialog } from "../../components/settings/AddEnvironmentDialog";
import { AddProviderInstanceDialog } from "../../components/settings/AddProviderInstanceDialog";
import { CodexSetupSection } from "../../components/settings/CodexSetupSection";
import { readCodexSetupMode } from "../../components/settings/CodexSetupSection.logic";
import { ProviderAuthenticationSection } from "../../components/settings/ProviderAuthenticationSection";
import { TerminalViewport } from "../../components/ThreadTerminalDrawer";
import { Button, InlineButton } from "../../components/ui/button";
import { ScrollArea } from "../../components/ui/scroll-area";
import { toastManager } from "../../components/ui/toast";
import { isElectron } from "../../env";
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
import { SilanCoverFlower, SilanWordmark } from "./SilanBrandMarks";
import { SilanModelCard } from "./SilanModelCard";
import {
  createInitialSilanModelDraft,
  formatSilanModelSummary,
  resolveSilanModelDraft,
  type SilanModelDraft,
  type SilanModelValidationError,
} from "./silanModelCard.logic";
import {
  buildSilanCommonProviderCells,
  listSilanReadyProviders,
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

export function SilanOnboardingPage({
  environmentId,
  initialStep = "cover",
  onDone,
}: {
  readonly environmentId: EnvironmentId;
  readonly initialStep?: "cover" | "setup";
  readonly onDone: () => void | Promise<void>;
}) {
  const gt = useGT();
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

  return (
    <>
      {step === "cover" ? (
        <main
          data-silan-onboarding="cover"
          data-silan-stage-fade=""
          className={cn(
            "relative flex h-dvh min-h-0 w-full flex-col justify-between overflow-hidden bg-(--silan-cover-bg) px-7 pt-10 pb-14 text-(--silan-cover-fg) ring-1 ring-inset ring-(--silan-cover-border) sm:px-14 sm:pt-12 sm:pb-16 lg:px-22 lg:pt-12 lg:pb-19",
            isElectron && isMacPlatform(navigator.platform) && "pt-14",
          )}
        >
          {isElectron ? (
            <div aria-hidden="true" className="drag-region absolute inset-x-0 top-0 h-10" />
          ) : null}

          <div className="relative z-10 flex items-center justify-between">
            <div
              role="group"
              aria-label={gt("Language")}
              className="inline-flex items-center gap-3 text-xs"
            >
              <button
                type="button"
                aria-pressed={isChinese}
                onClick={() => switchLanguage("zh")}
                className={cn(
                  "cursor-pointer transition-opacity focus-visible:outline-2 focus-visible:outline-(--silan-cover-fg)",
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
                aria-pressed={!isChinese}
                onClick={() => switchLanguage("en")}
                className={cn(
                  "cursor-pointer transition-opacity focus-visible:outline-2 focus-visible:outline-(--silan-cover-fg)",
                  !isChinese
                    ? "font-medium text-(--silan-cover-fg)"
                    : "text-(--silan-cover-faint) hover:text-(--silan-cover-muted)",
                )}
              >
                EN
              </button>
            </div>
          </div>

          <div className="relative z-10 max-w-130">
            <SilanWordmark height={68} className="text-(--silan-cover-fg)" />
            <p className="mt-4.5 text-xl leading-7.5 font-normal tracking-wide text-(--silan-cover-muted)">
              <T>For now, that's your name</T>
            </p>
            <div className="mt-10 flex flex-wrap items-center gap-6">
              <button
                type="button"
                onClick={() => setStep("setup")}
                className="inline-flex h-9 cursor-pointer items-center justify-center rounded-lg bg-(--silan-cover-fg) px-6.5 text-sm font-medium text-(--silan-cover-bg) transition-opacity hover:opacity-92 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--silan-protagonist-border)"
              >
                <T>Get started</T>
              </button>
              <button
                type="button"
                onClick={() => {
                  setConnectMachineError(null);
                  setConnectMachineOpen(true);
                }}
                className="cursor-pointer text-sm text-(--silan-cover-subtle) underline-offset-4 hover:text-(--silan-cover-fg) hover:underline focus-visible:outline-2 focus-visible:outline-(--silan-cover-fg)"
              >
                <T>Connect to an existing machine</T>
              </button>
            </div>
          </div>

          <SilanCoverFlower className="absolute -top-65 -right-65 size-130 text-(--silan-cover-fg) sm:-top-87.5 sm:-right-87.5 sm:size-175" />
        </main>
      ) : (
        <SilanOnboardingSetupStep
          key={`${environmentId}:${JSON.stringify(serverConfig?.settings.silanModel ?? null)}`}
          environmentId={environmentId}
          serverConfig={serverConfig}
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
  onBack,
  onDone,
}: {
  readonly environmentId: EnvironmentId;
  readonly serverConfig: ServerConfig | null;
  readonly onBack: () => void;
  readonly onDone: () => void | Promise<void>;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const { environments } = useEnvironments();
  const environmentLabel =
    environments.find((candidate) => candidate.environmentId === environmentId)?.label ??
    gt("this machine");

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
  const finishingRef = useRef(false);

  const [addingMoreOpen, setAddingMoreOpen] = useState(false);
  const [turningOnId, setTurningOnId] = useState<ProviderInstanceId | null>(null);
  const [codexSetupId, setCodexSetupId] = useState<ProviderInstanceId | null>(null);
  const [cliTerminalFor, setCliTerminalFor] = useState<ProviderInstanceId | null>(null);
  const [authInstanceId, setAuthInstanceId] = useState<ProviderInstanceId | null>(null);
  const [terminalSession, setTerminalSession] = useState<ProviderTerminalSession | null>(null);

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

  const handleFinish = async () => {
    if (finishingRef.current || saving) return;
    setSaveError(null);

    const resolution = resolveSilanModelDraft(draft, {
      savedModel,
      allowEmptyExit: true,
    });
    if (resolution.kind === "invalid") {
      setValidationError(resolution.error);
      return;
    }

    if (resolution.kind === "empty" || !canSaveModel || serverConfig?.silanModelSettings !== true) {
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

  const handleSkipModel = async () => {
    if (finishingRef.current || saving) return;
    setValidationError(null);
    setSaveError(null);
    await completeAndExit();
  };

  const modelSummary = formatSilanModelSummary(draft, m);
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

  return (
    <div
      data-silan-onboarding="setup"
      data-silan-stage-fade=""
      className="flex h-dvh min-h-0 w-full flex-col overflow-hidden bg-background text-foreground"
    >
      {/* Left 324px Mist Spine (aligns seamlessly with SilanShell 60+264=324px) */}
      <aside
        className={cn(
          "flex shrink-0 flex-col justify-between bg-silan-mist px-6 py-5 lg:h-full lg:px-9 lg:pt-10 lg:pb-9",
          isElectron && isMacPlatform(navigator.platform) && "pt-12 lg:pt-12",
        )}
      >
        <div>
          <div className="flex items-center justify-between gap-4">
            <SilanWordmark height={20} className="text-foreground" />
            <button
              type="button"
              onClick={onBack}
              className="cursor-pointer text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring lg:hidden"
            >
              <T>← Back</T>
            </button>
          </div>

          <div className="mt-6 grid grid-cols-2 gap-5 lg:mt-13 lg:flex lg:flex-col lg:gap-5.5">
            <div className="min-w-0">
              <div className="text-xs text-muted-foreground">
                <T>Chat model</T>
              </div>
              {modelSummary ? (
                <div
                  data-silan-mono=""
                  className="mt-1.5 flex min-w-0 items-center gap-1.5 text-xs leading-5 text-foreground"
                >
                  {modelSummary.driverKind ? (
                    <ProviderInstanceIcon
                      driverKind={modelSummary.driverKind}
                      displayName={modelSummary.providerLabel}
                      badgeContent="none"
                      iconClassName="size-3.5"
                    />
                  ) : null}
                  <span className="min-w-0 truncate">
                    {modelSummary.providerLabel} · {modelSummary.model}
                  </span>
                </div>
              ) : (
                <div className="mt-1.5 text-xs leading-5 text-muted-foreground">
                  <T>Not configured yet</T>
                </div>
              )}
            </div>

            <div className="min-w-0">
              <div className="text-xs text-muted-foreground">
                <T>Ready providers</T>
              </div>
              {providers == null ? (
                <div className="mt-1.5 text-xs leading-5 text-muted-foreground">
                  <T>Checking…</T>
                </div>
              ) : readyProviders.length > 0 ? (
                <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1.5 lg:flex-col lg:gap-1.5">
                  {readyProviders.map((badge) => (
                    <span
                      key={badge.instanceId}
                      className="inline-flex min-w-0 items-center gap-2 text-sm font-medium text-foreground"
                    >
                      <ProviderInstanceIcon
                        driverKind={badge.driver}
                        displayName={badge.displayName}
                        badgeContent="none"
                        iconClassName="size-3.5"
                      />
                      <span className="truncate">{badge.displayName}</span>
                    </span>
                  ))}
                </div>
              ) : (
                <div className="mt-1.5 text-xs leading-5 text-muted-foreground">
                  <T>None signed in yet</T>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="hidden lg:block">
          <p className="text-xs leading-5.5 text-muted-foreground">
            <T>Keys and sign-ins stay on this machine. You can change them anytime in Settings.</T>
          </p>
          <button
            type="button"
            onClick={onBack}
            className="mt-4.5 inline-block cursor-pointer text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <T>← Back</T>
          </button>
        </div>
      </aside>

      {/* Right Paper Sheet */}
      <ScrollArea className="min-h-0 flex-1">
        <main className="mx-auto flex min-h-full w-full max-w-214 flex-col justify-center px-6 py-8 sm:px-12 lg:px-21 lg:py-10">
          <form
            noValidate
            className="w-full max-w-172"
            onSubmit={(event) => {
              event.preventDefault();
              void handleFinish();
            }}
          >
            <h1
              data-silan-display=""
              className="text-2xl leading-8 font-medium tracking-tight text-foreground"
            >
              <T>Model & providers</T>
            </h1>

            {serverConfig === null ? (
              <p className="mt-4 text-sm text-muted-foreground" role="status">
                <T>Connecting…</T>
              </p>
            ) : (
              <div className="mt-4.5">
                <SilanModelCard
                  mode="onboarding"
                  environmentId={environmentId}
                  savedModel={savedModel}
                  draft={draft}
                  onDraftChange={(next) => {
                    setSaveError(null);
                    setDraft(next);
                  }}
                  validationError={validationError}
                  onValidationErrorChange={setValidationError}
                  saving={saving}
                />
              </div>
            )}

            {/* 6 Most Common Providers (2x3 Hairline Matrix on Paper) */}
            <div className="mt-6 flex flex-wrap items-baseline justify-between gap-3 text-xs">
              <div className="flex flex-wrap items-baseline gap-2">
                <h2 className="text-sm font-medium text-foreground">
                  <T>Common providers</T>
                </h2>
                <span className="text-muted-foreground">
                  <T>For coding and background tasks</T>
                </span>
              </div>
              <InlineButton
                tone="default"
                disabled={!canManageProviders}
                onClick={() => setAddingMoreOpen(true)}
              >
                <T>+ More providers…</T>
              </InlineButton>
            </div>

            <div className="mt-2.5 grid grid-cols-1 border-y border-border sm:grid-cols-2">
              {commonCells.map((cell, index) => (
                <div
                  key={cell.driver}
                  className={cn(
                    "flex h-12.5 min-w-0 items-center gap-2.5 border-border",
                    index > 0 && "max-sm:border-t",
                    index >= 2 && "sm:border-t",
                    index % 2 === 0 ? "sm:border-r sm:pe-4.5 sm:ps-0.5" : "sm:pe-0.5 sm:ps-4.5",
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
                    turningOn={turningOnId === cell.instanceId}
                    canManageProviders={canManageProviders}
                    onSignIn={() => handleSignInClick(cell)}
                    onTurnOn={() => {
                      if (cell.provider) void handleTurnOnProvider(cell.provider);
                    }}
                  />
                </div>
              ))}
            </div>

            {/* Inline Codex setup card */}
            {codexSetupProvider !== null && serverConfig !== null ? (
              <div className="mt-4">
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

            {/* Inline provider authentication section */}
            {activeAuthProvider !== undefined ? (
              <div className="mt-4 rounded-xl border border-border bg-background px-3 py-1">
                <ProviderAuthenticationSection
                  key={`${environmentId}:${activeAuthProvider.instanceId}`}
                  environmentId={environmentId}
                  environmentLabel={environmentLabel}
                  instanceId={activeAuthProvider.instanceId}
                  provider={activeAuthProvider}
                  readOnly={!canManageProviders}
                />
              </div>
            ) : null}

            {/* Inline PTY terminal for CLI sign-in / install */}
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

            {saveError ? (
              <p role="alert" className="mt-3 text-xs text-destructive-foreground">
                {saveError}
              </p>
            ) : null}

            <div className="mt-6 flex flex-wrap items-center gap-4 text-xs">
              <Button type="submit" size="lg" disabled={saving}>
                {saving ? <T>Saving…</T> : <T>Done</T>}
              </Button>
              {validationError !== null || saveError !== null ? (
                <InlineButton tone="muted" disabled={saving} onClick={() => void handleSkipModel()}>
                  <T>Skip for now</T>
                </InlineButton>
              ) : null}
              <p className="text-muted-foreground lg:hidden">
                <T>
                  Keys and sign-ins stay on this machine. You can change them anytime in Settings.
                </T>
              </p>
            </div>
          </form>
        </main>
      </ScrollArea>

      {addingMoreOpen ? (
        <AddProviderInstanceDialog
          open
          environmentId={environmentId}
          environmentLabel={environmentLabel}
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
  turningOn,
  canManageProviders,
  onSignIn,
  onTurnOn,
}: {
  readonly environmentId: EnvironmentId;
  readonly cell: SilanCommonProviderCell;
  readonly turningOn: boolean;
  readonly canManageProviders: boolean;
  readonly onSignIn: () => void;
  readonly onTurnOn: () => void;
}) {
  switch (cell.status) {
    case "checking":
      return (
        <span className="shrink-0 text-xs text-muted-foreground">
          <T>Checking…</T>
        </span>
      );
    case "ready":
      return (
        <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-silan-ok-foreground">
          <span className="size-1.5 rounded-full bg-silan-ok" aria-hidden="true" />
          <T>Signed in</T>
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
      return (
        <span className="shrink-0 text-xs text-muted-foreground">
          <T>Not installed</T>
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
