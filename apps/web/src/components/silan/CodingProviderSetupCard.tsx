import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  AuthTerminalOperateScope,
  type EnvironmentId,
  type ProviderInstanceId,
  type ServerConfig,
  type SilanCodingProviderSetupCard,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  RefreshCwIcon,
  ShieldIcon,
  TerminalIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { usePersistEnvironmentProviderInstanceMutation } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import {
  resolveOnboardingProviderLoginCommand,
  resolveProviderCliInstallCommand,
} from "../../onboarding/providerReadiness.logic";
import { turnedOnInstance } from "../../onboarding/welcomePage.logic";
import { silanIconSmallUrl } from "../../silan/onboarding/SilanBrandMarks";
import "../../silan/onboarding/silanOnboarding.css";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { CodexSetupSection } from "../settings/CodexSetupSection";
import { readCodexSetupMode } from "../settings/CodexSetupSection.logic";
import { ProviderAuthenticationSection } from "../settings/ProviderAuthenticationSection";
import { ProviderInstallTerminal } from "../settings/ProviderCliInstallSection";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import {
  buildCodingProviderSetupRows,
  computeManagedInstallPercent,
  extractCodingProviderSetupCard,
  isManagedInstallActive,
  type CodingProviderSetupReadyItem,
  type CodingProviderSetupRow,
} from "./CodingProviderSetupCard.logic";

export { extractCodingProviderSetupCard };
export type { CodingProviderSetupReadyItem };

interface CodingProviderSetupCardProps {
  readonly environmentId: EnvironmentId;
  /** `"chat"` matches prototype (3a) inline card; `"modal"` matches prototype (3b) embedded block inside Create Bot modal. */
  readonly variant: "chat" | "modal";
  readonly card?: SilanCodingProviderSetupCard | null | undefined;
  readonly botName?: string | undefined;
  /** Fires once when at least one coding provider transitions into ready state. */
  readonly onReady?:
    | ((readyProviders: ReadonlyArray<CodingProviderSetupReadyItem>) => void)
    | undefined;
  /** Optional continuation CTA (e.g. resume drafting a Bot in chat once ready). */
  readonly onContinue?:
    | ((readyProviders: ReadonlyArray<CodingProviderSetupReadyItem>) => void)
    | undefined;
  readonly continueLabel?: ReactNode | undefined;
  readonly footerSlot?: ReactNode | undefined;
  readonly className?: string | undefined;
}

export function CodingProviderSetupCard({
  environmentId,
  variant,
  card,
  botName,
  onReady,
  onContinue,
  continueLabel,
  footerSlot,
  className,
}: CodingProviderSetupCardProps) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const effectiveEnvironmentId = card?.environmentId ?? environmentId;
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(effectiveEnvironmentId));
  const providers = useAtomValue(serverEnvironment.providersValueAtom(effectiveEnvironmentId));
  const canManageProviders = useEnvironmentScope(effectiveEnvironmentId, AuthProvidersManageScope);
  const canOperateTerminal = useEnvironmentScope(effectiveEnvironmentId, AuthTerminalOperateScope);
  const canRefresh = useEnvironmentScope(effectiveEnvironmentId, AuthOrchestrationReadScope);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const persistProviderInstance =
    usePersistEnvironmentProviderInstanceMutation(effectiveEnvironmentId);

  const [checking, setChecking] = useState(false);
  const [turningOnId, setTurningOnId] = useState<ProviderInstanceId | null>(null);
  const [expandedAuthId, setExpandedAuthId] = useState<ProviderInstanceId | null>(null);
  const [terminalOpenDriver, setTerminalOpenDriver] = useState<string | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);

  const environmentLabel =
    environments.find((candidate) => candidate.environmentId === effectiveEnvironmentId)?.label ??
    gt("this computer");
  const resolvedBotName = botName?.trim() || card?.requestedBotName?.trim() || undefined;
  const livePlatformOs = serverConfig?.environment.platform.os;
  const platformOs =
    livePlatformOs && livePlatformOs !== "unknown"
      ? livePlatformOs
      : (card?.platformOs ?? "unknown");

  const { rows, readyProviders } = buildCodingProviderSetupRows({
    providers,
    settings: serverConfig?.settings,
    policy: serverConfig?.managedPolicy,
    card,
  });
  const isReady = readyProviders.length > 0;

  const notifiedReadyRef = useRef(false);
  const notifyReady = useEffectEvent((ready: ReadonlyArray<CodingProviderSetupReadyItem>) => {
    onReady?.(ready);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- notifies outer flow once when any coding provider becomes ready
  useEffect(() => {
    if (isReady && !notifiedReadyRef.current) {
      notifiedReadyRef.current = true;
      notifyReady(readyProviders);
    } else if (!isReady) {
      notifiedReadyRef.current = false;
    }
  }, [isReady, readyProviders]);

  const handleRecheck = async () => {
    if (checking || !canRefresh) return;
    setChecking(true);
    setRowError(null);
    await refreshProviders({ environmentId: effectiveEnvironmentId, input: {} });
    setChecking(false);
  };

  const handleTurnOn = async (row: CodingProviderSetupRow) => {
    if (!serverConfig || !canManageProviders || turningOnId !== null) return;
    setTurningOnId(row.instanceId);
    setRowError(null);
    const existing = serverConfig.settings.providerInstances[row.instanceId] ?? {
      driver: row.driver,
    };
    const result = await persistProviderInstance({
      operation: "upsert",
      instanceId: row.instanceId,
      instance: turnedOnInstance(existing),
    });
    setTurningOnId(null);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const cause = squashAtomCommandFailure(result);
        setRowError(cause instanceof Error ? cause.message : gt("Could not enable provider."));
      }
      return;
    }
    void refreshProviders({
      environmentId: effectiveEnvironmentId,
      input: { instanceId: row.instanceId },
    });
  };

  const readyNames = readyProviders.map((entry) => entry.displayName).join(" · ");

  if (isReady) {
    return (
      <section
        data-silan-provider-setup-card={variant}
        data-ready="true"
        aria-label={gt("Coding tools ready")}
        className={cn(
          variant === "chat"
            ? "flex flex-col gap-3 rounded-xl bg-(--silan-protagonist-bg) px-4 py-3.5 ring-1 ring-inset ring-(--silan-protagonist-border)"
            : "flex flex-col gap-2.5 rounded-xl bg-(--silan-side-panel) px-3.5 py-3 ring-1 ring-inset ring-border",
          className,
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-(--silan-paper) ring-1 ring-inset ring-border">
              <ProviderInstanceIcon
                driverKind={readyProviders[0]!.driver}
                displayName={readyProviders[0]!.displayName}
                badgeContent="none"
                iconClassName="size-4"
              />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-sm leading-5 font-medium text-foreground">
                <span className="size-1.5 shrink-0 rounded-full bg-silan-ok" aria-hidden="true" />
                <span className="truncate">
                  <T>Coding tool ready</T>
                </span>
              </div>
              <div className="truncate text-xs leading-4.5 text-muted-foreground">{readyNames}</div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {onContinue ? (
              <Button
                type="button"
                size="xs"
                variant="default"
                onClick={() => onContinue(readyProviders)}
              >
                <span>
                  {continueLabel ??
                    (resolvedBotName
                      ? gt("Continue creating “{name}”", { name: resolvedBotName })
                      : gt("Continue"))}
                </span>
                <ArrowRightIcon className="size-3 shrink-0" aria-hidden="true" />
              </Button>
            ) : null}
            <Link
              to="/settings/providers"
              search={{ environmentId: effectiveEnvironmentId }}
              className="inline-flex h-7 items-center gap-1 rounded-lg bg-(--silan-paper) px-2.5 text-xs font-medium whitespace-nowrap text-primary ring-1 ring-inset ring-border transition-colors hover:bg-silan-row focus-visible:outline-2 focus-visible:outline-ring"
            >
              <span>
                <T>Settings → Coding providers</T>
              </span>
              <ArrowUpRightIcon className="size-3 shrink-0" aria-hidden="true" />
            </Link>
          </div>
        </div>
        {footerSlot}
      </section>
    );
  }

  const providerList = (
    <div className="overflow-hidden rounded-lg bg-(--silan-paper) ring-1 ring-inset ring-border divide-y divide-border">
      {rows.map((row) =>
        row.kind === "managed" ? (
          <ManagedProviderSetupRow
            key={row.instanceId}
            environmentId={effectiveEnvironmentId}
            environmentLabel={environmentLabel}
            row={row}
            serverConfig={serverConfig}
            platformOs={platformOs}
            canManageProviders={canManageProviders}
            canOperateTerminal={canOperateTerminal}
            turningOn={turningOnId === row.instanceId}
            authExpanded={expandedAuthId === row.instanceId}
            onToggleAuth={() =>
              setExpandedAuthId((current) => (current === row.instanceId ? null : row.instanceId))
            }
            onTurnOn={() => void handleTurnOn(row)}
            onError={setRowError}
          />
        ) : row.kind === "terminal" ? (
          <TerminalProviderSetupRow
            key={row.instanceId}
            environmentId={effectiveEnvironmentId}
            row={row}
            serverConfig={serverConfig}
            platformOs={platformOs}
            canManageProviders={canManageProviders}
            canOperateTerminal={canOperateTerminal}
            canRefresh={canRefresh}
            checking={checking}
            turningOn={turningOnId === row.instanceId}
            terminalOpen={terminalOpenDriver === row.instanceId}
            onToggleTerminal={() =>
              setTerminalOpenDriver((current) =>
                current === row.instanceId ? null : row.instanceId,
              )
            }
            onTurnOn={() => void handleTurnOn(row)}
            onRecheck={() => void handleRecheck()}
            onCommandFinished={() =>
              void refreshProviders({
                environmentId: effectiveEnvironmentId,
                input: { instanceId: row.instanceId },
              })
            }
          />
        ) : (
          <SettingsOnlyProviderSetupRow
            key={row.instanceId}
            environmentId={effectiveEnvironmentId}
            row={row}
          />
        ),
      )}
    </div>
  );

  if (variant === "modal") {
    return (
      <section
        data-silan-provider-setup-card="modal"
        data-ready="false"
        aria-label={gt("Set up a coding tool")}
        className={cn("flex flex-col gap-2.5", className)}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm leading-5 font-medium text-foreground">
            <T>A coding tool is needed to run this Bot</T>
          </span>
          <div className="flex items-center gap-2">
            {!canOperateTerminal ? (
              <button
                type="button"
                disabled={checking || !canRefresh}
                onClick={() => void handleRecheck()}
                className="inline-flex h-6.5 cursor-pointer items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground ring-1 ring-inset ring-border transition-colors hover:bg-silan-row hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
              >
                <RefreshCwIcon
                  className={cn("size-3 shrink-0", checking && "animate-spin")}
                  aria-hidden="true"
                />
                <span>
                  <T>Check again</T>
                </span>
              </button>
            ) : null}
            <Link
              to="/settings/providers"
              search={{ environmentId: effectiveEnvironmentId }}
              className="inline-flex items-center gap-0.5 text-xs font-medium whitespace-nowrap text-primary underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
            >
              <span>
                <T>Go to Settings → Coding providers</T>
              </span>
              <ArrowUpRightIcon className="size-3 shrink-0" aria-hidden="true" />
            </Link>
          </div>
        </div>

        {providerList}

        {rowError ? (
          <p role="alert" className="text-xs leading-4.5 text-destructive-foreground">
            {rowError}
          </p>
        ) : null}

        {footerSlot}
      </section>
    );
  }

  return (
    <section
      data-silan-provider-setup-card="chat"
      data-ready="false"
      aria-label={gt("Set up a coding tool")}
      className={cn(
        "flex flex-col gap-3 rounded-xl bg-(--silan-protagonist-bg) px-4 py-3.5 ring-1 ring-inset ring-(--silan-protagonist-border)",
        className,
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-2.5">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <img src={silanIconSmallUrl} alt="" className="size-6 shrink-0" />
          <div className="min-w-0">
            <div className="text-sm leading-5 font-medium text-foreground">
              <T>Set up a coding tool</T>
            </div>
            <p className="text-xs leading-4.5 text-muted-foreground">
              <T>Runs only when you click; sign-in and keys stay off the model.</T>
            </p>
          </div>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-(--silan-paper) px-2 py-0.5 text-2xs font-medium text-muted-foreground ring-1 ring-inset ring-border">
          <ShieldIcon className="size-3 shrink-0" aria-hidden="true" />
          <span>
            <T>Local user action</T>
          </span>
        </span>
      </div>

      {providerList}

      {rowError ? (
        <p role="alert" className="text-xs leading-4.5 text-destructive-foreground">
          {rowError}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2.5 pt-0.5">
        <span className="text-xs leading-4.5 text-muted-foreground">
          {resolvedBotName
            ? gt("Auto-detects once ready so you can continue creating “{name}” here.", {
                name: resolvedBotName,
              })
            : gt("Auto-detects once ready so you can continue here.")}
        </span>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            disabled={checking || !canRefresh}
            onClick={() => void handleRecheck()}
            className="inline-flex h-7.5 cursor-pointer items-center gap-1 rounded-lg bg-(--silan-paper) px-2.5 text-xs font-medium whitespace-nowrap text-muted-foreground ring-1 ring-inset ring-border transition-colors hover:bg-silan-row hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50"
          >
            <RefreshCwIcon
              className={cn("size-3 shrink-0", checking && "animate-spin")}
              aria-hidden="true"
            />
            <span>
              <T>Check again</T>
            </span>
          </button>
          <Link
            to="/settings/providers"
            search={{ environmentId: effectiveEnvironmentId }}
            className="inline-flex h-7.5 items-center gap-1 rounded-lg bg-(--silan-paper) px-2.5 text-xs font-medium whitespace-nowrap text-primary ring-1 ring-inset ring-border transition-colors hover:bg-silan-row focus-visible:outline-2 focus-visible:outline-ring"
          >
            <span>
              <T>Settings → Coding providers</T>
            </span>
            <ArrowUpRightIcon className="size-3 shrink-0" aria-hidden="true" />
          </Link>
        </div>
      </div>

      {footerSlot}
    </section>
  );
}

function ManagedProviderSetupRow({
  environmentId,
  environmentLabel,
  row,
  serverConfig,
  platformOs,
  canManageProviders,
  canOperateTerminal,
  turningOn,
  authExpanded,
  onToggleAuth,
  onTurnOn,
  onError,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly row: CodingProviderSetupRow;
  readonly serverConfig: ServerConfig | null;
  readonly platformOs: ServerConfig["environment"]["platform"]["os"];
  readonly canManageProviders: boolean;
  readonly canOperateTerminal: boolean;
  readonly turningOn: boolean;
  readonly authExpanded: boolean;
  readonly onToggleAuth: () => void;
  readonly onTurnOn: () => void;
  readonly onError: (message: string | null) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const target = { environmentId, input: { instanceId: row.instanceId } };
  const installQuery = useEnvironmentQuery(serverEnvironment.providerInstallState(target), m);
  const installation = installQuery.data;
  const startInstall = useAtomCommand(serverEnvironment.startProviderInstall, {
    reportFailure: false,
    reportDefect: false,
  });
  const cancelInstall = useAtomCommand(serverEnvironment.cancelProviderInstall, {
    reportFailure: false,
    reportDefect: false,
  });
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const { isCopied, copyToClipboard } = useCopyToClipboard();

  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);

  const installing = isManagedInstallActive(installation);
  const percent = computeManagedInstallPercent(installation);
  const installed = row.provider?.installed === true || installation?.installedVersion != null;
  const canManagedInstall = canManageProviders && row.provider?.setup?.canInstall !== false;
  const fallbackCliCommand = resolveProviderCliInstallCommand(row.driver, platformOs);

  const handleStartManagedInstall = async () => {
    if (pendingRef.current || !canManageProviders) return;
    pendingRef.current = true;
    setPending(true);
    onError(null);
    const existing = serverConfig?.settings.providerInstances[row.instanceId] ?? {
      driver: row.driver,
      config: {},
    };
    const existingConfig =
      existing.config !== null && typeof existing.config === "object" ? existing.config : {};
    const needsCodexManaged =
      row.driver === "codex" && readCodexSetupMode(existingConfig) !== "managed";
    const needsEnable =
      row.provider?.enabled === false || !serverConfig?.settings.providerInstances[row.instanceId];

    if (needsCodexManaged || needsEnable) {
      const persisted = await persistProviderInstance({
        operation: "upsert",
        instanceId: row.instanceId,
        instance: {
          ...existing,
          enabled: true,
          config: {
            ...existingConfig,
            enabled: true,
            ...(row.driver === "codex" ? { setupMode: "managed" } : {}),
          },
        },
      });
      if (persisted._tag === "Failure") {
        if (!isAtomCommandInterrupted(persisted)) {
          const failure = squashAtomCommandFailure(persisted);
          onError(
            failure instanceof Error
              ? (thrownErrorMessage(failure, m) ?? failure.message)
              : gt("Could not prepare managed installation."),
          );
        }
        pendingRef.current = false;
        setPending(false);
        return;
      }
    }

    const started = await startInstall(target);
    if (started._tag === "Failure" && !isAtomCommandInterrupted(started)) {
      const failure = squashAtomCommandFailure(started);
      onError(
        failure instanceof Error
          ? (thrownErrorMessage(failure, m) ?? failure.message)
          : gt("Installation failed. Try again."),
      );
    }
    pendingRef.current = false;
    setPending(false);
  };

  const handleCancelInstall = async () => {
    const operationId = installation?.operationId;
    if (!operationId || pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    onError(null);
    const cancelled = await cancelInstall({
      environmentId,
      input: { instanceId: row.instanceId, operationId },
    });
    if (cancelled._tag === "Failure" && !isAtomCommandInterrupted(cancelled)) {
      const failure = squashAtomCommandFailure(cancelled);
      onError(
        failure instanceof Error
          ? (thrownErrorMessage(failure, m) ?? failure.message)
          : gt("Could not cancel installation."),
      );
    }
    pendingRef.current = false;
    setPending(false);
  };

  const subtitle = installing
    ? installation?.phase === "downloading"
      ? gt("Managed install · Downloading components")
      : installation?.phase === "extracting"
        ? gt("Managed install · Extracting")
        : gt("Managed install · Verifying")
    : row.status === "disabled"
      ? gt("Turned off on this machine")
      : installed || row.status === "signIn"
        ? gt("Installed · Sign in to finish")
        : installation?.phase === "failed" && installation.message
          ? installation.message
          : gt("Managed install · One-click setup");

  const existingInstance = serverConfig?.settings.providerInstances[row.instanceId] ?? {
    driver: row.driver,
    config: {},
  };
  const existingConfig =
    existingInstance.config !== null && typeof existingInstance.config === "object"
      ? existingInstance.config
      : {};

  return (
    <div data-silan-provider-row={row.driver} className="flex flex-col gap-2 px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="flex min-w-36 flex-1 items-center gap-2.5">
          <span className="grid size-7 shrink-0 place-items-center rounded-md bg-silan-mist ring-1 ring-inset ring-border">
            <ProviderInstanceIcon
              driverKind={row.driver}
              displayName={row.displayName}
              badgeContent="none"
              iconClassName="size-4"
            />
          </span>

          <div className="min-w-0 flex-1">
            <div className="truncate text-sm leading-5 font-medium text-foreground">
              {row.displayName}
            </div>
            <div className="truncate text-xs leading-4.5 text-muted-foreground">{subtitle}</div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {installing ? (
            <>
              <div className="inline-flex items-center gap-2">
                {percent !== null ? (
                  <>
                    <progress
                      aria-label={gt("{name} download progress", { name: row.displayName })}
                      value={percent}
                      max={100}
                      className="block h-1.5 w-20 appearance-none overflow-hidden rounded-full bg-silan-mist [&::-moz-progress-bar]:rounded-full [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:rounded-full [&::-webkit-progress-bar]:bg-silan-mist [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-primary"
                    />
                    <span
                      data-silan-mono=""
                      className="text-xs font-medium text-primary tabular-nums"
                    >
                      {percent}%
                    </span>
                  </>
                ) : (
                  <Spinner className="size-3.5" />
                )}
              </div>
              {installation?.operationId ? (
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => void handleCancelInstall()}
                  className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg bg-(--silan-paper) px-2 text-xs font-medium text-muted-foreground ring-1 ring-inset ring-border transition-colors hover:bg-silan-row hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50"
                >
                  <XIcon className="size-3 shrink-0" aria-hidden="true" />
                  <span>
                    <T>Cancel</T>
                  </span>
                </button>
              ) : null}
            </>
          ) : row.status === "disabled" ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={!canManageProviders || turningOn}
              onClick={onTurnOn}
            >
              <T>Turn on</T>
            </Button>
          ) : installed || row.status === "signIn" ? (
            <button
              type="button"
              disabled={!canManageProviders}
              onClick={onToggleAuth}
              className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg bg-silan-action px-2.5 text-xs font-medium whitespace-nowrap text-silan-action-foreground transition-colors hover:bg-silan-action-hover focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50"
            >
              {authExpanded ? <T>Hide sign-in</T> : <T>Sign in</T>}
            </button>
          ) : canManagedInstall ? (
            <button
              type="button"
              disabled={pending}
              onClick={() => void handleStartManagedInstall()}
              className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg bg-silan-action px-2.5 text-xs font-medium whitespace-nowrap text-silan-action-foreground transition-colors hover:bg-silan-action-hover focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50"
            >
              {pending ? (
                <Spinner className="size-3" />
              ) : (
                <DownloadIcon className="size-3.5 shrink-0" aria-hidden="true" />
              )}
              <span>
                <T>One-click install</T>
              </span>
            </button>
          ) : fallbackCliCommand ? (
            <button
              type="button"
              onClick={() => copyToClipboard(fallbackCliCommand)}
              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg bg-(--silan-paper) px-2.5 text-xs font-medium text-foreground ring-1 ring-inset ring-border transition-colors hover:bg-silan-row"
            >
              {isCopied ? (
                <CheckIcon className="size-3 text-silan-ok-foreground" aria-hidden="true" />
              ) : (
                <CopyIcon className="size-3" aria-hidden="true" />
              )}
              <span>{isCopied ? <T>Copied</T> : <T>Copy command</T>}</span>
            </button>
          ) : (
            <Link
              to="/settings/providers"
              search={{ environmentId, instanceId: row.instanceId }}
              className="text-xs font-medium text-primary hover:underline"
            >
              <T>Set up</T>
            </Link>
          )}
        </div>
      </div>

      {authExpanded && row.provider && row.driver === "codex" ? (
        <div className="rounded-lg border border-border bg-background p-2">
          <CodexSetupSection
            presentation="onboarding"
            environmentId={environmentId}
            instanceId={row.instanceId}
            provider={row.provider}
            mode={readCodexSetupMode(existingConfig)}
            enabled={row.provider.enabled}
            readOnly={!canManageProviders}
            existingCliDisabled={!canOperateTerminal}
            displayName={row.displayName}
            onModeChange={(setupMode) => {
              if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
              void persistProviderInstance({
                operation: "upsert",
                instanceId: row.instanceId,
                instance: {
                  ...existingInstance,
                  enabled: true,
                  config: { ...existingConfig, enabled: true, setupMode },
                },
              }).then(() => {
                void refreshProviders({ environmentId, input: { instanceId: row.instanceId } });
              });
            }}
          />
        </div>
      ) : null}

      {authExpanded && row.provider && row.driver === "antigravity" ? (
        <div className="rounded-lg border border-border bg-background px-3 py-1">
          <ProviderAuthenticationSection
            environmentId={environmentId}
            environmentLabel={environmentLabel}
            instanceId={row.instanceId}
            provider={row.provider}
            readOnly={!canManageProviders}
          />
        </div>
      ) : null}
    </div>
  );
}

function TerminalProviderSetupRow({
  environmentId,
  row,
  serverConfig,
  platformOs,
  canManageProviders,
  canOperateTerminal,
  canRefresh,
  checking,
  turningOn,
  terminalOpen,
  onToggleTerminal,
  onTurnOn,
  onRecheck,
  onCommandFinished,
}: {
  readonly environmentId: EnvironmentId;
  readonly row: CodingProviderSetupRow;
  readonly serverConfig: ServerConfig | null;
  readonly platformOs: ServerConfig["environment"]["platform"]["os"];
  readonly canManageProviders: boolean;
  readonly canOperateTerminal: boolean;
  readonly canRefresh: boolean;
  readonly checking: boolean;
  readonly turningOn: boolean;
  readonly terminalOpen: boolean;
  readonly onToggleTerminal: () => void;
  readonly onTurnOn: () => void;
  readonly onRecheck: () => void;
  readonly onCommandFinished: () => void;
}) {
  const gt = useGT();
  const { isCopied, copyToClipboard } = useCopyToClipboard();

  const needsSignInOnly = row.provider?.installed === true && row.status === "signIn";
  const command = needsSignInOnly
    ? serverConfig
      ? resolveOnboardingProviderLoginCommand(row.provider!, serverConfig.settings, platformOs)
      : ""
    : row.terminalCommand?.trim() || resolveProviderCliInstallCommand(row.driver, platformOs) || "";
  const displayCommand =
    platformOs === "windows" && !needsSignInOnly && command ? `PS> ${command}` : command;
  const canUseEmbeddedTerminal = canOperateTerminal && serverConfig !== null && command.length > 0;

  const subtitle =
    row.status === "disabled"
      ? gt("Turned off on this machine")
      : needsSignInOnly
        ? canUseEmbeddedTerminal
          ? gt("Installed · Sign in via built-in terminal")
          : gt("Installed · Copy sign-in command and check again")
        : canUseEmbeddedTerminal
          ? gt("Run official script in built-in terminal")
          : gt("Copy official command to run locally, then check again");

  return (
    <div data-silan-provider-row={row.driver} className="flex flex-col gap-2 px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="flex min-w-36 flex-1 items-center gap-2.5">
          <span className="grid size-7 shrink-0 place-items-center rounded-md bg-silan-mist ring-1 ring-inset ring-border">
            <ProviderInstanceIcon
              driverKind={row.driver}
              displayName={row.displayName}
              badgeContent="none"
              iconClassName="size-4"
            />
          </span>

          <div className="min-w-0 flex-1">
            <div className="truncate text-sm leading-5 font-medium text-foreground">
              {row.displayName}
            </div>
            <div className="truncate text-xs leading-4.5 text-muted-foreground">{subtitle}</div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {row.status === "disabled" ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={!canManageProviders || turningOn}
              onClick={onTurnOn}
            >
              <T>Turn on</T>
            </Button>
          ) : canUseEmbeddedTerminal ? (
            <button
              type="button"
              onClick={onToggleTerminal}
              className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg bg-(--silan-paper) px-2.5 text-xs font-medium whitespace-nowrap text-foreground ring-1 ring-inset ring-border transition-colors hover:bg-silan-row focus-visible:outline-2 focus-visible:outline-ring"
            >
              <TerminalIcon className="size-3.5 shrink-0" aria-hidden="true" />
              <span>
                {terminalOpen ? (
                  <T>Hide terminal</T>
                ) : needsSignInOnly ? (
                  <T>Sign in in terminal</T>
                ) : (
                  <T>Terminal install</T>
                )}
              </span>
            </button>
          ) : (
            <button
              type="button"
              disabled={checking || !canRefresh}
              onClick={onRecheck}
              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg bg-(--silan-paper) px-2.5 text-xs font-medium whitespace-nowrap text-foreground ring-1 ring-inset ring-border transition-colors hover:bg-silan-row focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50"
            >
              <RefreshCwIcon
                className={cn("size-3 shrink-0", checking && "animate-spin")}
                aria-hidden="true"
              />
              <span>
                <T>Check again</T>
              </span>
            </button>
          )}
        </div>
      </div>

      {command && row.status !== "disabled" ? (
        <div
          data-silan-provider-cmd={row.driver}
          className="flex items-center justify-between gap-2 rounded-lg bg-(--silan-side-panel) px-2.5 py-1.5 ring-1 ring-inset ring-border"
        >
          <code
            data-silan-mono=""
            className="min-w-0 flex-1 truncate text-xs leading-4.5 text-foreground"
          >
            {displayCommand}
          </code>
          <button
            type="button"
            onClick={() => copyToClipboard(command)}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-silan-row hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            {isCopied ? (
              <CheckIcon className="size-3 text-silan-ok-foreground" aria-hidden="true" />
            ) : (
              <CopyIcon className="size-3" aria-hidden="true" />
            )}
            <span>{isCopied ? <T>Copied</T> : <T>Copy</T>}</span>
          </button>
        </div>
      ) : null}

      {terminalOpen && canUseEmbeddedTerminal ? (
        <ProviderInstallTerminal
          key={`${environmentId}:${row.instanceId}:${row.driver}:${needsSignInOnly ? "login" : "install"}`}
          environmentId={environmentId}
          providerInstanceId={row.instanceId}
          driver={row.driver}
          displayName={row.displayName}
          cwd={serverConfig.cwd}
          command={command}
          keybindings={serverConfig.keybindings}
          onCommandFinished={onCommandFinished}
          onClose={() => {
            onToggleTerminal();
            onCommandFinished();
          }}
        />
      ) : null}
    </div>
  );
}

function SettingsOnlyProviderSetupRow({
  environmentId,
  row,
}: {
  readonly environmentId: EnvironmentId;
  readonly row: CodingProviderSetupRow;
}) {
  const targetEnvironmentId = row.settingsSearch?.environmentId ?? environmentId;
  const targetInstanceId = row.settingsSearch?.instanceId ?? row.instanceId;

  return (
    <div
      data-silan-provider-row={row.driver}
      className="flex flex-wrap items-center gap-2.5 px-3 py-2.5"
    >
      <div className="flex min-w-36 flex-1 items-center gap-2.5">
        <span className="grid size-7 shrink-0 place-items-center rounded-md bg-silan-mist ring-1 ring-inset ring-border">
          <ProviderInstanceIcon
            driverKind={row.driver}
            displayName={row.displayName}
            badgeContent="none"
            iconClassName="size-4"
          />
        </span>

        <div className="min-w-0 flex-1">
          <div className="truncate text-sm leading-5 font-medium text-foreground">
            {row.displayName}
          </div>
          <div className="truncate text-xs leading-4.5 text-muted-foreground">
            <T>Configure in Settings → Coding providers</T>
          </div>
        </div>
      </div>

      <Link
        to="/settings/providers"
        search={{ environmentId: targetEnvironmentId, instanceId: targetInstanceId }}
        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-(--silan-paper) px-2.5 text-xs font-medium whitespace-nowrap text-primary ring-1 ring-inset ring-border transition-colors hover:bg-silan-row focus-visible:outline-2 focus-visible:outline-ring"
      >
        <span>
          <T>Set up</T>
        </span>
        <ArrowUpRightIcon className="size-3 shrink-0" aria-hidden="true" />
      </Link>
    </div>
  );
}
