import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationReadScope,
  AuthTerminalOperateScope,
  type EnvironmentId,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ResolvedKeybindingsConfig,
  ThreadId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { CheckIcon, CopyIcon, RefreshCwIcon, TerminalIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { TYPOGRAPHY_ADVANCED_STORAGE_KEY } from "../../appearanceFonts";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { randomUUID } from "../../lib/utils";
import { resolveProviderCliInstallCommand } from "../../onboarding/providerReadiness.logic";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { terminalEnvironment } from "../../state/terminal";
import { useThreadRunningTerminalIds } from "../../state/terminalSessions";
import { useAtomCommand } from "../../state/use-atom-command";
import { TerminalViewport } from "../ThreadTerminalDrawer";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

const PROVIDER_INSTALL_TERMINAL_THREAD_ID = ThreadId.make("provider-install");

export function ProviderCliInstallSection({
  environmentId,
  instanceId,
  driver,
  displayName,
  readOnly = false,
  compact = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly displayName: string;
  readonly readOnly?: boolean;
  readonly compact?: boolean;
}) {
  const gt = useGT();
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const canRefresh = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  const { isCopied, copyToClipboard } = useCopyToClipboard();

  const platform = serverConfig?.environment.platform.os ?? "unknown";
  const command = resolveProviderCliInstallCommand(driver, platform);
  if (!command) return null;

  const handleRecheck = async () => {
    if (checking || !canRefresh) return;
    setChecking(true);
    await refreshProviders({ environmentId, input: { instanceId } });
    setChecking(false);
  };

  return (
    <div
      data-silan-provider-cli-install={driver}
      className={
        compact
          ? "flex flex-col gap-2.5 border-t border-border bg-(--silan-side-panel) px-3.5 py-3"
          : "mx-4 rounded-xl bg-(--silan-side-panel) p-3.5 ring-1 ring-inset ring-border"
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="text-sm leading-5 font-medium text-foreground">
            {gt("Install {name}", { name: displayName })}
          </div>
          <p className="text-xs leading-4.5 text-muted-foreground">
            {canOperateTerminal && !readOnly ? (
              <T>
                Run the official installer in the built-in terminal, or copy the command to run
                yourself. Status refreshes automatically when finished.
              </T>
            ) : (
              <T>Copy the official install command to run on this machine, then check again.</T>
            )}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {canOperateTerminal && !readOnly && serverConfig !== null ? (
            <Button
              type="button"
              size="xs"
              variant={terminalOpen ? "outline" : "default"}
              onClick={() => setTerminalOpen((open) => !open)}
            >
              <TerminalIcon className="size-3.5" aria-hidden="true" />
              {terminalOpen ? <T>Hide terminal</T> : <T>Install in terminal</T>}
            </Button>
          ) : null}
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={checking || !canRefresh}
            onClick={() => void handleRecheck()}
          >
            <RefreshCwIcon
              className={checking ? "size-3 animate-spin" : "size-3"}
              aria-hidden="true"
            />
            <T>Check again</T>
          </Button>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 rounded-lg bg-(--silan-paper) px-2.5 py-1.5 ring-1 ring-inset ring-border">
        <code
          data-silan-mono=""
          className="min-w-0 flex-1 truncate text-xs leading-4.5 text-foreground"
        >
          {command}
        </code>
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                onClick={() => copyToClipboard(command)}
                className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-silan-row hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              >
                {isCopied ? (
                  <CheckIcon className="size-3 text-silan-ok-foreground" aria-hidden="true" />
                ) : (
                  <CopyIcon className="size-3" aria-hidden="true" />
                )}
                <span>{isCopied ? <T>Copied</T> : <T>Copy</T>}</span>
              </button>
            }
          />
          <TooltipPopup side="top">{gt("Copy install command")}</TooltipPopup>
        </Tooltip>
      </div>

      {terminalOpen && canOperateTerminal && !readOnly && serverConfig !== null ? (
        <ProviderInstallTerminal
          key={`${environmentId}:${instanceId}:${driver}`}
          environmentId={environmentId}
          providerInstanceId={instanceId}
          driver={driver}
          displayName={displayName}
          cwd={serverConfig.cwd}
          command={command}
          keybindings={serverConfig.keybindings}
          onCommandFinished={() => void refreshProviders({ environmentId, input: { instanceId } })}
          onClose={() => {
            setTerminalOpen(false);
            void refreshProviders({ environmentId, input: { instanceId } });
          }}
        />
      ) : null}
    </div>
  );
}

function ProviderInstallTerminal({
  environmentId,
  providerInstanceId,
  driver,
  displayName,
  cwd,
  command,
  keybindings,
  onCommandFinished,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly providerInstanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly displayName: string;
  readonly cwd: string;
  readonly command: string;
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly onCommandFinished: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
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
  const [terminalId] = useState(() => `silan-install-${driver}-${randomUUID()}`);
  const threadRef = scopeThreadRef(environmentId, PROVIDER_INSTALL_TERMINAL_THREAD_ID);
  const [setupAttempt, setSetupAttempt] = useState(0);
  const [setupState, setSetupState] = useState<
    "preparing" | "ready" | "openFailed" | "writeFailed"
  >("preparing");
  const terminalReady = setupState === "ready" || setupState === "writeFailed";
  const commandRunning = useThreadRunningTerminalIds({
    environmentId,
    threadId: PROVIDER_INSTALL_TERMINAL_THREAD_ID,
  }).includes(terminalId);
  const commandStartedRef = useRef(false);
  const handleCommandFinished = useEffectEvent(onCommandFinished);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes provider status after the install command exits
  useEffect(() => {
    if (commandRunning) {
      commandStartedRef.current = true;
    } else if (commandStartedRef.current) {
      commandStartedRef.current = false;
      handleCommandFinished();
    }
  }, [commandRunning]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens PTY session, pre-fills install command, and closes it on unmount
  useEffect(() => {
    const generation = setupGenerationRef.current + 1;
    setupGenerationRef.current = generation;
    activeSetupGenerationRef.current = generation;
    // oxlint-disable-next-line react/set-state-in-effect -- resets terminal state before re-opening on retry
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
          threadId: PROVIDER_INSTALL_TERMINAL_THREAD_ID,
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
        input: { threadId: PROVIDER_INSTALL_TERMINAL_THREAD_ID, terminalId, data: command },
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
          input: {
            threadId: PROVIDER_INSTALL_TERMINAL_THREAD_ID,
            terminalId,
            deleteHistory: true,
          },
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
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- retry counter forces a fresh PTY open
    setupAttempt,
    terminalId,
    writeTerminal,
  ]);

  return (
    <div
      data-thread-terminal-drawer
      className="overflow-hidden rounded-lg border border-border bg-background text-foreground"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-1.5">
        <span className="text-xs text-muted-foreground">
          {!canOperateTerminal
            ? gt("This connection cannot control terminals.")
            : setupState === "ready"
              ? gt("Review the command, then press Enter to run it.")
              : setupState === "openFailed"
                ? gt("Could not open the install terminal.")
                : gt("Preparing command…")}
        </span>
        <div className="flex items-center gap-1">
          {setupState === "openFailed" ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={!canOperateTerminal}
              onClick={() => setSetupAttempt((value) => value + 1)}
            >
              <T>Retry</T>
            </Button>
          ) : null}
          <Button type="button" size="xs" variant="ghost-muted" onClick={onClose}>
            <T>Close</T>
          </Button>
        </div>
      </div>
      <div className="h-52">
        {terminalReady ? (
          <TerminalViewport
            threadRef={threadRef}
            threadId={PROVIDER_INSTALL_TERMINAL_THREAD_ID}
            terminalId={terminalId}
            terminalLabel={gt("Install: {agent}", { agent: displayName })}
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
