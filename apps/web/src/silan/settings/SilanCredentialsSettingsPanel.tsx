import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import type {
  SilanCreateCredentialInput,
  SilanCredentialAuditEntry,
  SilanCredentialId,
  SilanCredentialSummary,
  SilanCredentialTarget,
  SilanCredentialUsagePolicy,
} from "@t3tools/contracts/silan/credentials";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import { AsyncResult } from "effect/reactivity";
import { ClockIcon, EllipsisIcon, KeyRoundIcon, PlusIcon, SearchIcon, XIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import { useEffect, useState } from "react";

import { SecretsSettingsPanel } from "../../components/settings/SecretsSettings";
import { useSettingsScope } from "../../components/settings/SettingsScopeContext";
import {
  SettingsPageContainer,
  SettingsSearchTarget,
} from "../../components/settings/settingsLayout";
import { useSearchableSetting } from "../../components/settings/settingsSearch";
import { showSilanUndoToast } from "../../components/silan/silanUndoToast";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { Input } from "../../components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../components/ui/menu";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { isSecretsFeatureEnabled } from "../../env";
import { cn } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSilanSpaces } from "../spaces/silanSpacesQuery";
import {
  ChangeCredentialScopeDialog,
  CreateCredentialDialog,
  RevokeCredentialDialog,
  RotateCredentialDialog,
} from "./SilanCredentialsDialogs";
import {
  collectCredentialUsages,
  countCredentialsByScope,
  credentialServiceLabel,
  describeRelativeTime,
  describeTemporaryCredentialCountdown,
  filterCredentials,
  formatCredentialDigest,
  groupCredentialsByScope,
  type CredentialScopeFilter,
  type CredentialSpaceOption,
  type CredentialUsageRef,
} from "./silanCredentials.logic";
import "./silanSettings.css";

const GLOBAL_SCOPE_VALUE = "__global__";
const EMPTY_USAGES: ReadonlyArray<CredentialUsageRef> = [];

function formatRelativeTimeLabel(
  gt: ReturnType<typeof useGT>,
  iso: string | null | undefined,
  nowMs: number,
  emptyLabel: string,
): string {
  const rel = describeRelativeTime(iso, nowMs);
  if (!rel) return emptyLabel;
  switch (rel.kind) {
    case "justNow":
      return gt("Just now");
    case "minutes":
      return gt("{count}m ago", { count: rel.count });
    case "hours":
      return gt("{count}h ago", { count: rel.count });
    case "days":
      return gt("{count}d ago", { count: rel.count });
    case "date": {
      const parsed = new Date(rel.iso);
      return Number.isNaN(parsed.getTime())
        ? rel.iso
        : parsed.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    }
  }
}

function formatCountdownLabel(
  gt: ReturnType<typeof useGT>,
  expiresAt: string | null | undefined,
  nowMs: number,
): string | null {
  const countdown = describeTemporaryCredentialCountdown(expiresAt, nowMs);
  if (!countdown) return null;
  if (countdown.status === "expiring") {
    return gt("Temporary · expiring soon");
  }
  if (countdown.underOneMinute) {
    return gt("Temporary · <1m left");
  }
  if (countdown.hours > 0 && countdown.minutes > 0) {
    return gt("Temporary · {hours}h {minutes}m left", {
      hours: countdown.hours,
      minutes: countdown.minutes,
    });
  }
  if (countdown.hours > 0) {
    return gt("Temporary · {hours}h left", { hours: countdown.hours });
  }
  return gt("Temporary · {minutes}m left", { minutes: countdown.minutes });
}

function formatTargetLabel(gt: ReturnType<typeof useGT>, target: SilanCredentialTarget): string {
  switch (target) {
    case "silanMcp":
      return gt("Silan MCP");
    case "work":
      return gt("Delegated work");
    case "bot":
      return gt("Bot");
  }
}

function formatAuditEntryText(
  gt: ReturnType<typeof useGT>,
  entry: SilanCredentialAuditEntry,
): string {
  switch (entry.action) {
    case "created":
      return gt("Created credential");
    case "rotated":
      return gt("Rotated credential value");
    case "scope_changed":
      return gt("Updated scope or usage settings");
    case "revoked":
      return gt("Revoked credential and cleared stored secret");
    case "used": {
      const actor = entry.actorRef?.trim();
      switch (entry.actorKind) {
        case "silanMcp":
          return actor ? gt("Used by MCP ({actor})", { actor }) : gt("Used by an MCP server");
        case "bot":
          return actor ? gt("Injected into Bot ({actor})", { actor }) : gt("Injected into a Bot");
        case "work":
          return actor
            ? gt("Used in delegated work ({actor})", { actor })
            : gt("Used in delegated work");
        case "user":
          return gt("Accessed by owner");
      }
    }
  }
}

export function SilanCredentialsSettingsPanel() {
  const { environment, scope } = useSettingsScope();
  const gt = useGT();

  if (!environment) {
    return (
      <SettingsPageContainer>
        <p className="text-sm text-muted-foreground">
          {scope.kind === "environment"
            ? gt("Reconnect {label} to manage its credentials.", { label: scope.label })
            : gt("Connect a computer to manage credentials.")}
        </p>
      </SettingsPageContainer>
    );
  }

  return (
    <EnvironmentSilanCredentialsSettings
      key={environment.environmentId}
      environmentId={environment.environmentId}
    />
  );
}

function EnvironmentSilanCredentialsSettings({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const setting = useSearchableSetting();
  const supported = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.silanConversations === true,
  );
  const canList = useAtomValue(silan.listCredentials.permissionAtom(environmentId));

  if (!supported) {
    return (
      <SettingsPageContainer>
        <SettingsSearchTarget id={setting("silan-credentials").id}>
          <div className="space-y-2 py-4">
            <h1
              data-silan-settings-display=""
              className="text-xl leading-7 font-medium tracking-tight text-foreground"
            >
              <T context="silan settings navigation">Credentials</T>
            </h1>
            <p className="text-sm text-muted-foreground">
              <T>This computer does not expose the Silan credentials vault yet.</T>
            </p>
          </div>
        </SettingsSearchTarget>
      </SettingsPageContainer>
    );
  }

  if (!canList) {
    return (
      <SettingsPageContainer>
        <SettingsSearchTarget id={setting("silan-credentials").id}>
          <div className="space-y-2 py-4">
            <h1
              data-silan-settings-display=""
              className="text-xl leading-7 font-medium tracking-tight text-foreground"
            >
              <T context="silan settings navigation">Credentials</T>
            </h1>
            <p className="text-sm text-muted-foreground">
              <T>
                This connection does not have permission to manage credentials on this computer.
              </T>
            </p>
          </div>
        </SettingsSearchTarget>
      </SettingsPageContainer>
    );
  }

  return <SilanCredentialsVaultBody environmentId={environmentId} />;
}

function SilanCredentialsVaultBody({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const setting = useSearchableSetting();

  const credentialsAtom = silan.credentialsAtom(environmentId);
  const credentialsResult = useAtomValue(credentialsAtom);
  const refreshCredentials = useAtomRefresh(credentialsAtom);

  const mcpResult = useAtomValue(silan.mcpSettingsAtom(environmentId));
  const botRosterResult = useAtomValue(silan.botRosterAtom(environmentId));
  const spacesView = useSilanSpaces(environmentId);

  const canCreate = useAtomValue(silan.createCredential.permissionAtom(environmentId));
  const canRotate = useAtomValue(silan.rotateCredential.permissionAtom(environmentId));
  const canUpdateScope = useAtomValue(silan.updateCredentialScope.permissionAtom(environmentId));
  const canRevoke = useAtomValue(silan.revokeCredential.permissionAtom(environmentId));

  // Secret-bearing RPCs suppress failure/defect reporting so raw payloads never enter diagnostics.
  const runCreate = useAtomCommand(silan.createCredential, {
    reportFailure: false,
    reportDefect: false,
  });
  const runRotate = useAtomCommand(silan.rotateCredential, {
    reportFailure: false,
    reportDefect: false,
  });
  const runUpdateScope = useAtomCommand(silan.updateCredentialScope, {
    reportFailure: false,
  });
  const runRevoke = useAtomCommand(silan.revokeCredential, {
    reportFailure: false,
  });

  const [scopeFilter, setScopeFilter] = useState<CredentialScopeFilter>("all");
  const [search, setSearch] = useState("");
  const [showRevoked, setShowRevoked] = useState(false);
  const [selectedId, setSelectedId] = useState<SilanCredentialId | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [rotatingCred, setRotatingCred] = useState<SilanCredentialSummary | null>(null);
  const [scopingCred, setScopingCred] = useState<SilanCredentialSummary | null>(null);
  const [revokingDialog, setRevokingDialog] = useState<{
    readonly credential: SilanCredentialSummary;
    readonly initialMode: "keepAudit" | "purge";
  } | null>(null);
  const [pendingMutation, setPendingMutation] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const credentials: ReadonlyArray<SilanCredentialSummary> = AsyncResult.isSuccess(
    credentialsResult,
  )
    ? credentialsResult.value.credentials
    : [];
  const hasTemporaryCredential = credentials.some(
    (cred) => cred.revokedAt === null && Boolean(cred.expiresAt),
  );

  // Tick once per minute only when a live temporary credential countdown is visible.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 60s wall-clock ticker for temporary credential expiry countdowns
  useEffect(() => {
    if (!hasTemporaryCredential) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [hasTemporaryCredential]);

  const spaceOptions: ReadonlyArray<CredentialSpaceOption> = spacesView.spaces.map((space) => ({
    id: space.id,
    title: space.title,
  }));
  const spacesById = new Map<SilanSpaceId, CredentialSpaceOption>(
    spaceOptions.map((space) => [space.id, space] as const),
  );

  const usagesByCredentialId = collectCredentialUsages({
    mcpServers: AsyncResult.isSuccess(mcpResult) ? mcpResult.value.servers : [],
    bots: AsyncResult.isSuccess(botRosterResult) ? botRosterResult.value.bots : [],
    threadAssignments: AsyncResult.isSuccess(botRosterResult)
      ? botRosterResult.value.threadAssignments
      : [],
  });

  const isLoading = AsyncResult.isInitial(credentialsResult);
  const isError = AsyncResult.isFailure(credentialsResult);

  const counts = countCredentialsByScope(credentials, { showRevoked });
  const visibleCredentials = filterCredentials({
    credentials,
    scopeFilter,
    search,
    showRevoked,
    spacesById,
  });
  const grouped = groupCredentialsByScope(visibleCredentials, spaceOptions);

  const selectedCredential =
    selectedId === null ? null : (credentials.find((cred) => cred.id === selectedId) ?? null);

  const formatSpaceLabel = (spaceId: SilanSpaceId | null): string => {
    if (spaceId === null) return gt("Global");
    return spacesById.get(spaceId)?.title ?? gt("Archived space");
  };

  const handleCreate = async (input: SilanCreateCredentialInput): Promise<boolean> => {
    if (pendingMutation || !canCreate) return false;
    setPendingMutation(true);
    const result = await runCreate({ environmentId, input });
    setPendingMutation(false);
    if (AsyncResult.isFailure(result)) {
      return false;
    }
    setSelectedId(result.value.credential.id);
    showSilanUndoToast({
      message: gt("Saved “{name}” (raw value cleared)", { name: result.value.credential.name }),
    });
    return true;
  };

  const handleRotate = async (
    credential: SilanCredentialSummary,
    value: string,
  ): Promise<boolean> => {
    if (pendingMutation || !canRotate) return false;
    setPendingMutation(true);
    const result = await runRotate({
      environmentId,
      input: {
        credentialId: credential.id,
        source: { kind: "local", value },
      },
    });
    setPendingMutation(false);
    if (AsyncResult.isFailure(result)) {
      return false;
    }
    showSilanUndoToast({
      message: gt("Rotated “{name}”. All bound tools now use the new value.", {
        name: credential.name,
      }),
    });
    return true;
  };

  const handleUpdateScope = async (
    credential: SilanCredentialSummary,
    nextSpaceId: SilanSpaceId | null,
  ): Promise<boolean> => {
    if (pendingMutation || !canUpdateScope) return false;
    const previousSpaceId = credential.spaceId;
    if (nextSpaceId === previousSpaceId) return true;
    setPendingMutation(true);
    const result = await runUpdateScope({
      environmentId,
      input: { credentialId: credential.id, spaceId: nextSpaceId },
    });
    setPendingMutation(false);
    if (AsyncResult.isFailure(result)) {
      return false;
    }
    showSilanUndoToast({
      message: gt("Scope changed to “{scope}”", { scope: formatSpaceLabel(nextSpaceId) }),
      onUndo: async () => {
        await runUpdateScope({
          environmentId,
          input: { credentialId: credential.id, spaceId: previousSpaceId },
        });
      },
    });
    return true;
  };

  const handleUpdatePolicy = async (
    credential: SilanCredentialSummary,
    nextPolicy: SilanCredentialUsagePolicy,
  ): Promise<boolean> => {
    if (pendingMutation || !canUpdateScope || nextPolicy === credential.usagePolicy) return false;
    const previousPolicy = credential.usagePolicy;
    setPendingMutation(true);
    const result = await runUpdateScope({
      environmentId,
      input: { credentialId: credential.id, usagePolicy: nextPolicy },
    });
    setPendingMutation(false);
    if (AsyncResult.isFailure(result)) {
      return false;
    }
    showSilanUndoToast({
      message:
        nextPolicy === "autoInScope"
          ? gt("Allowed automatic use within space")
          : gt("Restored confirmation before each use"),
      onUndo: async () => {
        await runUpdateScope({
          environmentId,
          input: { credentialId: credential.id, usagePolicy: previousPolicy },
        });
      },
    });
    return true;
  };

  const handleRevoke = async (
    credential: SilanCredentialSummary,
    purge: boolean,
  ): Promise<boolean> => {
    if (pendingMutation || !canRevoke) return false;
    setPendingMutation(true);
    const result = await runRevoke({
      environmentId,
      input: { credentialId: credential.id, purge },
    });
    setPendingMutation(false);
    if (AsyncResult.isFailure(result)) {
      return false;
    }
    if (purge && selectedId === credential.id) {
      setSelectedId(null);
    }
    showSilanUndoToast({
      message: purge
        ? gt("Deleted “{name}” permanently", { name: credential.name })
        : gt("Revoked “{name}” and erased secret file", { name: credential.name }),
    });
    return true;
  };

  const renderCredentialRow = (credential: SilanCredentialSummary) => {
    const isRevoked = credential.revokedAt !== null;
    const isSelected = selectedCredential?.id === credential.id;
    const usages = usagesByCredentialId.get(credential.id) ?? EMPTY_USAGES;
    const countdownLabel = !isRevoked
      ? formatCountdownLabel(gt, credential.expiresAt, nowMs)
      : null;
    const usedSummary =
      usages.length > 0
        ? gt("Used in {names}", { names: usages.map((u) => u.name).join(", ") })
        : gt("Not bound yet");
    const lastUsedText = credential.lastUsedAt
      ? gt("Used {when}", {
          when: formatRelativeTimeLabel(gt, credential.lastUsedAt, nowMs, ""),
        })
      : gt("Never used");
    const policyText =
      credential.usagePolicy === "autoInScope" ? gt("Auto in space") : gt("Ask before use");

    return (
      <div
        key={credential.id}
        role="button"
        tabIndex={0}
        aria-selected={isSelected}
        data-credential-row={credential.id}
        onClick={(event) => {
          if ((event.target as HTMLElement).closest("button, [role='menuitem']")) return;
          setSelectedId(credential.id);
        }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            setSelectedId(credential.id);
          }
        }}
        className={cn(
          "group relative -mx-2.5 flex cursor-pointer items-start justify-between gap-3 rounded-xl px-2.5 py-2.5 transition-colors duration-(--silan-dur-press,120ms) ease-(--silan-ease-out) hover:bg-silan-row focus-visible:outline-2 focus-visible:outline-ring",
          isSelected &&
            "bg-silan-row-on before:absolute before:inset-y-2.5 before:left-0 before:w-0.5 before:rounded-full before:bg-primary",
          isRevoked && "opacity-65",
        )}
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-2">
            <span
              className={cn(
                "text-sm leading-5 font-medium text-foreground",
                isRevoked && "text-muted-foreground line-through",
              )}
            >
              {credential.name}
            </span>
            {credential.envVarName ? (
              <span data-silan-settings-mono="" className="text-2xs text-muted-foreground">
                {credential.envVarName}
              </span>
            ) : null}
            {isRevoked ? (
              <span className="text-2xs text-destructive-foreground">
                <T>Revoked</T>
              </span>
            ) : null}
            {countdownLabel ? (
              <span
                data-temporary-countdown=""
                className="inline-flex items-center gap-1 text-2xs text-silan-ochre-foreground tabular-nums"
              >
                <ClockIcon className="size-3 shrink-0" aria-hidden="true" />
                {countdownLabel}
              </span>
            ) : null}
          </div>

          <div className="mt-0.5 flex flex-wrap items-center text-xs leading-4.5 text-muted-foreground">
            <span>
              {credential.serviceKind === "generic"
                ? gt("Generic key")
                : credentialServiceLabel(credential.serviceKind)}
            </span>
            <span className="mx-1.5 opacity-65" aria-hidden="true">
              ·
            </span>
            <span data-silan-settings-mono="" className="text-2xs text-foreground/80">
              {formatCredentialDigest(credential)}
            </span>
            <span className="mx-1.5 opacity-65" aria-hidden="true">
              ·
            </span>
            <span>{policyText}</span>
            <span className="mx-1.5 opacity-65" aria-hidden="true">
              ·
            </span>
            <span>{usedSummary}</span>
            <span className="mx-1.5 opacity-65" aria-hidden="true">
              ·
            </span>
            <span className="tabular-nums">{lastUsedText}</span>
          </div>
        </div>

        <div
          className={cn(
            "flex shrink-0 items-center gap-1 transition-opacity duration-(--silan-dur-press,120ms)",
            "opacity-100 lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100",
            isSelected && "lg:opacity-100",
          )}
        >
          {!isRevoked && countdownLabel && canRevoke ? (
            <Button
              type="button"
              variant="destructive-text"
              size="xs"
              disabled={pendingMutation}
              onClick={() => setRevokingDialog({ credential, initialMode: "keepAudit" })}
            >
              <T>Revoke early</T>
            </Button>
          ) : null}
          {!isRevoked && !countdownLabel && canRotate ? (
            <Button
              type="button"
              variant="ghost-muted"
              size="xs"
              disabled={pendingMutation}
              onClick={() => setRotatingCred(credential)}
            >
              <T>Rotate</T>
            </Button>
          ) : null}

          <Menu>
            <MenuTrigger
              render={
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="icon-sm"
                  aria-label={gt("More actions for {name}", { name: credential.name })}
                >
                  <EllipsisIcon className="size-4" aria-hidden="true" />
                </Button>
              }
            />
            <MenuPopup align="end">
              {isRevoked ? (
                <>
                  <MenuItem onClick={() => setSelectedId(credential.id)}>
                    <T>View audit history</T>
                  </MenuItem>
                  {canRevoke ? (
                    <>
                      <MenuSeparator />
                      <MenuItem
                        variant="destructive"
                        onClick={() => setRevokingDialog({ credential, initialMode: "purge" })}
                      >
                        <T>Delete permanently</T>
                      </MenuItem>
                    </>
                  ) : null}
                </>
              ) : (
                <>
                  {canRotate ? (
                    <MenuItem onClick={() => setRotatingCred(credential)}>
                      <T>Rotate value</T>
                    </MenuItem>
                  ) : null}
                  {canUpdateScope ? (
                    <MenuItem onClick={() => setScopingCred(credential)}>
                      <T>Change scope</T>
                    </MenuItem>
                  ) : null}
                  <MenuItem onClick={() => setSelectedId(credential.id)}>
                    <T>View usage history</T>
                  </MenuItem>
                  {canRevoke ? (
                    <>
                      <MenuSeparator />
                      <MenuItem
                        variant="destructive"
                        onClick={() => setRevokingDialog({ credential, initialMode: "keepAudit" })}
                      >
                        {countdownLabel ? <T>Revoke early</T> : <T>Revoke credential</T>}
                      </MenuItem>
                    </>
                  ) : null}
                </>
              )}
            </MenuPopup>
          </Menu>
        </div>
      </div>
    );
  };

  return (
    <div className="relative flex min-h-0 flex-1 overflow-hidden">
      <div
        className="topbar-scroll-fade scrollbar-gutter-both min-w-0 flex-1 overflow-y-auto px-4 pt-6 pb-12 sm:px-8 lg:pt-8"
        data-settings-page-scroll=""
      >
        <SettingsSearchTarget
          id={setting("silan-credentials").id}
          className="mx-auto w-full max-w-[720px] space-y-6"
        >
          {/* Page Header */}
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0 flex-1">
              <h1
                data-silan-settings-display=""
                className="text-xl leading-7 font-medium tracking-tight text-foreground"
              >
                <T context="silan settings navigation">Credentials</T>
              </h1>
              <p className="mt-1.5 max-w-xl text-sm leading-5 text-muted-foreground">
                <T>
                  Tokens and keys shared with Silan, MCP tools, and Bots. Values stay in a
                  restricted folder on this computer and never enter chat history, model context, or
                  sync.
                </T>
              </p>
            </div>
            {canCreate ? (
              <Button
                type="button"
                variant="default"
                size="sm"
                disabled={pendingMutation}
                onClick={() => setCreateOpen(true)}
              >
                <PlusIcon className="size-3.5" aria-hidden="true" />
                <T>Add credential</T>
              </Button>
            ) : null}
          </div>

          {/* Body states */}
          {isLoading ? (
            <div className="space-y-4 pt-2" aria-busy="true">
              <p className="text-xs text-muted-foreground">
                <T>Reading credentials on this computer…</T>
              </p>
              {/* Static neutral placeholder bars — zero shimmer/pulse per DESIGN.md §5 */}
              <div className="space-y-2 py-2">
                <div className="h-3 w-2/5 rounded-md bg-silan-mist" />
                <div className="h-2.5 w-3/4 rounded-md bg-silan-mist" />
              </div>
              <div className="space-y-2 py-2">
                <div className="h-3 w-1/3 rounded-md bg-silan-mist" />
                <div className="h-2.5 w-2/3 rounded-md bg-silan-mist" />
              </div>
              <div className="space-y-2 py-2">
                <div className="h-3 w-1/2 rounded-md bg-silan-mist" />
                <div className="h-2.5 w-3/5 rounded-md bg-silan-mist" />
              </div>
            </div>
          ) : isError ? (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border-l-2 border-silan-danger bg-silan-mist px-4 py-3.5"
            >
              <div className="min-w-0">
                <div className="text-sm font-medium text-foreground">
                  <T>Could not reach credentials service on this computer</T>
                </div>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  <T>
                    The credential list failed to load and nothing was written. Check that the
                    service is running and try again.
                  </T>
                </p>
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => refreshCredentials()}
              >
                <T>Retry</T>
              </Button>
            </div>
          ) : credentials.length === 0 ? (
            <div className="flex flex-col items-center gap-3 px-4 py-14 text-center">
              <div className="inline-flex size-11 items-center justify-center rounded-xl bg-silan-mist text-muted-foreground">
                <KeyRoundIcon className="size-5" aria-hidden="true" />
              </div>
              <h2 className="text-base font-medium text-foreground">
                <T>No credentials saved yet</T>
              </h2>
              <p className="max-w-sm text-sm leading-5 text-muted-foreground">
                <T>
                  Tokens saved from private cards in chat or added here are organized by space. The
                  model only sees names and references, never the raw secret.
                </T>
              </p>
              {canCreate ? (
                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  onClick={() => setCreateOpen(true)}
                >
                  <T>Add first credential</T>
                </Button>
              ) : null}
            </div>
          ) : (
            <>
              {/* Filter & search toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div
                  className="flex flex-wrap items-center gap-1"
                  role="group"
                  aria-label={gt("Filter by scope")}
                >
                  <button
                    type="button"
                    aria-pressed={scopeFilter === "all"}
                    onClick={() => setScopeFilter("all")}
                    className={cn(
                      "h-7 cursor-pointer rounded-lg px-2.5 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ring",
                      scopeFilter === "all"
                        ? "bg-silan-row-on font-medium text-foreground"
                        : "text-muted-foreground hover:bg-silan-row hover:text-foreground",
                    )}
                  >
                    <T>All</T>
                    <span className="ml-1 text-2xs text-muted-foreground tabular-nums">
                      {counts.total}
                    </span>
                  </button>

                  <button
                    type="button"
                    aria-pressed={scopeFilter === "global"}
                    onClick={() => setScopeFilter("global")}
                    className={cn(
                      "h-7 cursor-pointer rounded-lg px-2.5 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ring",
                      scopeFilter === "global"
                        ? "bg-silan-row-on font-medium text-foreground"
                        : "text-muted-foreground hover:bg-silan-row hover:text-foreground",
                    )}
                  >
                    <T>Global</T>
                    <span className="ml-1 text-2xs text-muted-foreground tabular-nums">
                      {counts.global}
                    </span>
                  </button>

                  {spaceOptions.map((space) => (
                    <button
                      key={space.id}
                      type="button"
                      aria-pressed={scopeFilter === space.id}
                      onClick={() => setScopeFilter(space.id)}
                      className={cn(
                        "h-7 cursor-pointer rounded-lg px-2.5 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ring",
                        scopeFilter === space.id
                          ? "bg-silan-row-on font-medium text-foreground"
                          : "text-muted-foreground hover:bg-silan-row hover:text-foreground",
                      )}
                    >
                      {space.title}
                      <span className="ml-1 text-2xs text-muted-foreground tabular-nums">
                        {counts.bySpaceId.get(space.id) ?? 0}
                      </span>
                    </button>
                  ))}
                </div>

                <div className="flex w-full items-center gap-2.5 sm:w-auto">
                  <div className="relative min-w-0 flex-1 sm:w-48 sm:flex-none">
                    <SearchIcon
                      className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <div className="[&_input]:ps-7">
                      <Input
                        type="search"
                        size="compact"
                        value={search}
                        onChange={(event) => setSearch(event.currentTarget.value)}
                        placeholder={gt("Search name or env var")}
                        aria-label={gt("Search credentials")}
                      />
                    </div>
                  </div>

                  {counts.revokedTotal > 0 ? (
                    <label className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 text-xs text-muted-foreground select-none">
                      <Checkbox
                        checked={showRevoked}
                        onCheckedChange={(checked) => setShowRevoked(checked === true)}
                      />
                      <span className="tabular-nums">
                        {gt("Revoked ({count})", { count: counts.revokedTotal })}
                      </span>
                    </label>
                  ) : null}
                </div>
              </div>

              {/* Grouped list */}
              {grouped.length === 0 ? (
                <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
                  <p className="text-sm text-muted-foreground">
                    <T>No credentials match the current filter.</T>
                  </p>
                  <Button
                    type="button"
                    variant="primary-text"
                    size="xs"
                    onClick={() => {
                      setScopeFilter("all");
                      setSearch("");
                    }}
                  >
                    <T>Clear filters</T>
                  </Button>
                </div>
              ) : (
                <div className="space-y-8">
                  {grouped.map((group) => (
                    <section key={group.spaceId ?? "global"} className="space-y-1.5">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <h2 className="text-xs font-medium text-muted-foreground">
                          {group.kind === "global"
                            ? gt("Global")
                            : gt("Space · {title}", {
                                title: group.spaceTitle ?? gt("Archived space"),
                              })}
                        </h2>
                        <span className="text-2xs text-muted-foreground">
                          {group.kind === "global"
                            ? gt("Available across all spaces and unscoped topics")
                            : gt("Only usable inside “{title}”", {
                                title: group.spaceTitle ?? gt("Archived space"),
                              })}
                        </span>
                      </div>
                      <div className="space-y-0.5">
                        {group.credentials.map(renderCredentialRow)}
                      </div>
                    </section>
                  ))}
                </div>
              )}
            </>
          )}

          {/* External secret providers stay hidden while T3CODE_FEATURE_SECRETS is false (Q5). */}
          {isSecretsFeatureEnabled ? (
            <div className="border-t border-(--silan-paper-border) pt-6">
              <SecretsSettingsPanel />
            </div>
          ) : null}
        </SettingsSearchTarget>
      </div>

      {/* Detail panel (side-by-side on desktop, full overlay sheet on narrow/390px) */}
      {selectedCredential ? (
        <CredentialDetailPanel
          key={selectedCredential.id}
          environmentId={environmentId}
          credential={selectedCredential}
          spaces={spaceOptions}
          usages={usagesByCredentialId.get(selectedCredential.id) ?? EMPTY_USAGES}
          nowMs={nowMs}
          canRotate={canRotate}
          canUpdateScope={canUpdateScope}
          canRevoke={canRevoke}
          pending={pendingMutation}
          onClose={() => setSelectedId(null)}
          onRotate={() => setRotatingCred(selectedCredential)}
          onRevoke={(mode) =>
            setRevokingDialog({ credential: selectedCredential, initialMode: mode })
          }
          onChangeScope={(nextSpaceId) => void handleUpdateScope(selectedCredential, nextSpaceId)}
          onChangePolicy={(nextPolicy) => void handleUpdatePolicy(selectedCredential, nextPolicy)}
        />
      ) : null}

      {/* Dialogs */}
      <CreateCredentialDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        spaces={spaceOptions}
        initialScopeFilter={scopeFilter}
        pending={pendingMutation}
        onSubmit={handleCreate}
      />

      <RotateCredentialDialog
        credential={rotatingCred}
        onOpenChange={(open) => {
          if (!open) setRotatingCred(null);
        }}
        pending={pendingMutation}
        onSubmit={(value) =>
          rotatingCred ? handleRotate(rotatingCred, value) : Promise.resolve(false)
        }
      />

      <ChangeCredentialScopeDialog
        credential={scopingCred}
        spaces={spaceOptions}
        onOpenChange={(open) => {
          if (!open) setScopingCred(null);
        }}
        pending={pendingMutation}
        onSave={(nextSpaceId) =>
          scopingCred ? handleUpdateScope(scopingCred, nextSpaceId) : Promise.resolve(false)
        }
      />

      <RevokeCredentialDialog
        credential={revokingDialog?.credential ?? null}
        usages={
          revokingDialog
            ? (usagesByCredentialId.get(revokingDialog.credential.id) ?? EMPTY_USAGES)
            : EMPTY_USAGES
        }
        initialMode={revokingDialog?.initialMode ?? "keepAudit"}
        onOpenChange={(open) => {
          if (!open) setRevokingDialog(null);
        }}
        pending={pendingMutation}
        onConfirm={(purge) =>
          revokingDialog ? handleRevoke(revokingDialog.credential, purge) : Promise.resolve(false)
        }
      />
    </div>
  );
}

function CredentialDetailPanel({
  environmentId,
  credential,
  spaces,
  usages,
  nowMs,
  canRotate,
  canUpdateScope,
  canRevoke,
  pending,
  onClose,
  onRotate,
  onRevoke,
  onChangeScope,
  onChangePolicy,
}: {
  readonly environmentId: EnvironmentId;
  readonly credential: SilanCredentialSummary;
  readonly spaces: ReadonlyArray<CredentialSpaceOption>;
  readonly usages: ReadonlyArray<CredentialUsageRef>;
  readonly nowMs: number;
  readonly canRotate: boolean;
  readonly canUpdateScope: boolean;
  readonly canRevoke: boolean;
  readonly pending: boolean;
  readonly onClose: () => void;
  readonly onRotate: () => void;
  readonly onRevoke: (mode: "keepAudit" | "purge") => void;
  readonly onChangeScope: (nextSpaceId: SilanSpaceId | null) => void;
  readonly onChangePolicy: (nextPolicy: SilanCredentialUsagePolicy) => void;
}) {
  const gt = useGT();
  const auditResult = useAtomValue(silan.credentialAuditAtom(environmentId, credential.id));
  const isRevoked = credential.revokedAt !== null;
  const countdownLabel = !isRevoked ? formatCountdownLabel(gt, credential.expiresAt, nowMs) : null;

  const scopeValue = credential.spaceId ?? GLOBAL_SCOPE_VALUE;
  const scopeLabels: Record<string, string> = {
    [GLOBAL_SCOPE_VALUE]: gt("Global (all spaces)"),
    ...Object.fromEntries(
      spaces.map((space) => [space.id, gt("Space · {title}", { title: space.title })]),
    ),
    ...(credential.spaceId && !spaces.some((s) => s.id === credential.spaceId)
      ? { [credential.spaceId]: gt("Archived space") }
      : {}),
  };

  const policyLabels: Record<SilanCredentialUsagePolicy, string> = {
    askBeforeUse: gt("Ask before use"),
    autoInScope: gt("Auto-use within space"),
  };

  const auditEntries = AsyncResult.isSuccess(auditResult) ? auditResult.value.entries : [];

  return (
    <aside
      aria-label={gt("Credential details")}
      data-credential-detail=""
      className={cn(
        "flex shrink-0 flex-col overflow-hidden bg-(--silan-paper)",
        "absolute inset-0 z-20 lg:static lg:z-auto lg:w-[372px] lg:border-l lg:border-(--silan-paper-border)",
      )}
    >
      <div className="flex h-11 shrink-0 items-center justify-between px-4">
        <span className="text-xs text-muted-foreground">
          <T>Details & usage history</T>
        </span>
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-sm"
          aria-label={gt("Close details")}
          onClick={onClose}
        >
          <XIcon className="size-4" aria-hidden="true" />
        </Button>
      </div>

      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 pt-2 pb-8">
        {/* Title & primary actions */}
        <div>
          <h2 className="text-lg leading-6 font-medium tracking-tight text-foreground">
            {credential.name}
          </h2>
          <div className="mt-1 flex flex-wrap items-center text-xs text-muted-foreground">
            <span data-silan-settings-mono="">{credential.envVarName || credential.slug}</span>
            <span className="mx-1.5 opacity-65" aria-hidden="true">
              ·
            </span>
            <span>
              {credential.serviceKind === "generic"
                ? gt("Generic key")
                : credentialServiceLabel(credential.serviceKind)}
            </span>
            {isRevoked ? (
              <>
                <span className="mx-1.5 opacity-65" aria-hidden="true">
                  ·
                </span>
                <span className="text-destructive-foreground">
                  {gt("Revoked {when}", {
                    when: formatRelativeTimeLabel(gt, credential.revokedAt, nowMs, ""),
                  })}
                </span>
              </>
            ) : null}
          </div>

          {countdownLabel ? (
            <div className="mt-3 rounded-lg border-l-2 border-silan-ochre bg-silan-mist px-3 py-2 text-xs text-silan-ochre-foreground tabular-nums">
              {countdownLabel}
            </div>
          ) : null}

          <div className="mt-3.5 flex flex-wrap items-center gap-2">
            {!isRevoked ? (
              <>
                {canRotate ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={pending}
                    onClick={onRotate}
                  >
                    <T>Rotate value</T>
                  </Button>
                ) : null}
                {canRevoke ? (
                  <Button
                    type="button"
                    variant="destructive-text"
                    size="sm"
                    disabled={pending}
                    onClick={() => onRevoke("keepAudit")}
                  >
                    {countdownLabel ? <T>Revoke early</T> : <T>Revoke</T>}
                  </Button>
                ) : null}
              </>
            ) : canRevoke ? (
              <Button
                type="button"
                variant="destructive-text"
                size="sm"
                disabled={pending}
                onClick={() => onRevoke("purge")}
              >
                <T>Delete permanently</T>
              </Button>
            ) : null}
          </div>
        </div>

        {/* Masked digest box (write-only reminder) */}
        <div className="space-y-1 rounded-xl bg-silan-mist px-3.5 py-3">
          <div className="flex items-center justify-between gap-2">
            <span data-silan-settings-mono="" className="truncate text-xs text-foreground">
              {formatCredentialDigest(credential)}
            </span>
            <span className="shrink-0 text-2xs text-muted-foreground">
              {credential.storageKind === "external_ref" ? (
                <T>External ref</T>
              ) : (
                <T>Masked digest</T>
              )}
            </span>
          </div>
          <p className="text-2xs leading-4 text-muted-foreground">
            {credential.storageKind === "external_ref" ? (
              <T>Resolved on demand from an external vault without writing plaintext to disk.</T>
            ) : (
              <T>
                Raw values are never shown after saving. To replace or verify a suspected leak, use
                Rotate value.
              </T>
            )}
          </p>
        </div>

        {/* Scope & policy */}
        <section className="space-y-3">
          <h3 className="text-xs font-medium text-muted-foreground">
            <T>Scope & policy</T>
          </h3>
          <div className="space-y-3 text-xs">
            <div className="flex items-center justify-between gap-3">
              <span className="shrink-0 text-muted-foreground">
                <T>Scope</T>
              </span>
              <div className="min-w-0">
                <Select
                  items={scopeLabels}
                  value={scopeValue}
                  disabled={isRevoked || !canUpdateScope || pending}
                  onValueChange={(next) => {
                    if (typeof next !== "string") return;
                    onChangeScope(next === GLOBAL_SCOPE_VALUE ? null : (next as SilanSpaceId));
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt("Credential scope")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value={GLOBAL_SCOPE_VALUE}>
                      {scopeLabels[GLOBAL_SCOPE_VALUE]}
                    </SelectItem>
                    {spaces.map((space) => (
                      <SelectItem key={space.id} value={space.id}>
                        {scopeLabels[space.id]}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="shrink-0 text-muted-foreground">
                <T>Usage confirmation</T>
              </span>
              <div className="min-w-0">
                <Select
                  items={policyLabels}
                  value={credential.usagePolicy}
                  disabled={isRevoked || !canUpdateScope || pending}
                  onValueChange={(next) => {
                    if (next === "askBeforeUse" || next === "autoInScope") {
                      onChangePolicy(next);
                    }
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt("Usage confirmation")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="askBeforeUse">{policyLabels.askBeforeUse}</SelectItem>
                    <SelectItem value="autoInScope">{policyLabels.autoInScope}</SelectItem>
                  </SelectPopup>
                </Select>
              </div>
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="shrink-0 text-muted-foreground">
                <T>Allowed targets</T>
              </span>
              <span className="text-right text-foreground">
                {credential.allowedTargets
                  .map((target) => formatTargetLabel(gt, target))
                  .join(" · ")}
              </span>
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="shrink-0 text-muted-foreground">
                <T>Storage</T>
              </span>
              <span className="text-right text-foreground">
                {credential.storageKind === "external_ref" ? (
                  <T>External vault reference</T>
                ) : (
                  <T>Restricted local folder (not synced)</T>
                )}
              </span>
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="shrink-0 text-muted-foreground">
                <T>Last rotated</T>
              </span>
              <span className="text-right text-foreground tabular-nums">
                {formatRelativeTimeLabel(gt, credential.rotatedAt, nowMs, gt("Never rotated"))}
              </span>
            </div>
          </div>
        </section>

        {/* Where it is used */}
        <section className="space-y-2.5">
          <h3 className="text-xs font-medium text-muted-foreground">
            <T>Where it is used</T>
          </h3>
          {usages.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              <T>No MCP servers or active Bots are bound to this credential.</T>
            </p>
          ) : (
            <div className="space-y-2.5">
              {usages.map((usage) => (
                <div
                  key={`${usage.kind}:${usage.id}`}
                  className="flex items-start justify-between gap-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-foreground">{usage.name}</div>
                    <div className="mt-0.5 text-muted-foreground">
                      {usage.kind === "mcp"
                        ? gt("Persistent binding ({target}) · updates on rotation", {
                            target: usage.bindingLabel,
                          })
                        : usage.headline
                          ? gt("Per-run injection ({envVar}) · {headline}", {
                              envVar: usage.envVar,
                              headline: usage.headline,
                            })
                          : gt("Per-run injection ({envVar})", { envVar: usage.envVar })}
                    </div>
                  </div>
                  <span className="shrink-0 text-2xs text-muted-foreground">
                    {usage.kind === "mcp" ? gt("MCP") : gt("Bot")}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Audit entries */}
        <section className="space-y-2.5">
          <h3 className="text-xs font-medium text-muted-foreground">
            <T>Usage & change history</T>
          </h3>
          {AsyncResult.isInitial(auditResult) ? (
            <div className="space-y-2">
              <div className="h-3 w-3/4 rounded-md bg-silan-mist" />
              <div className="h-3 w-1/2 rounded-md bg-silan-mist" />
            </div>
          ) : AsyncResult.isFailure(auditResult) ? (
            <p className="text-xs text-muted-foreground">
              <T>Could not load audit history for this credential.</T>
            </p>
          ) : auditEntries.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              <T>No usage or change entries recorded yet.</T>
            </p>
          ) : (
            <div className="space-y-2.5">
              {auditEntries.map((entry) => (
                <div
                  key={entry.id}
                  className="relative border-l border-border pl-3 text-xs leading-4.5"
                >
                  <div className="text-foreground">{formatAuditEntryText(gt, entry)}</div>
                  <div className="mt-0.5 text-2xs text-muted-foreground tabular-nums">
                    {formatRelativeTimeLabel(gt, entry.at, nowMs, entry.at)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </aside>
  );
}
