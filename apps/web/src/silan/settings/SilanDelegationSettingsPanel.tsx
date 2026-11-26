import { useAtomValue } from "@effect/atom-react";
import {
  AuthSettingsWriteScope,
  DEFAULT_SILAN_DELEGATION_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  resolveProviderInstanceEnabled,
  SILAN_DELEGATION_MAX_ATTEMPTS_MAX,
  SILAN_DELEGATION_MAX_ATTEMPTS_MIN,
  SILAN_DELEGATION_MAX_CONCURRENT_MAX,
  SILAN_DELEGATION_MAX_CONCURRENT_MIN,
  SILAN_DELEGATION_MAX_MINUTES_MAX,
  SILAN_DELEGATION_MAX_MINUTES_MIN,
  type EnvironmentId,
  type ServerProvider,
} from "@t3tools/contracts";
import { SILAN_BOT_DEFAULT_MAX_FAILURES } from "@t3tools/contracts/silan/bots";
import { SILAN_DELEGATION_MAX_ASK_RULES } from "@t3tools/contracts/silan/delegation";
import { Link } from "@tanstack/react-router";
import * as Equal from "effect/Equal";
import { ArrowUpRightIcon, PlusIcon, XIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import { useId, useState } from "react";

import { ProviderInstanceIcon } from "../../components/chat/ProviderInstanceIcon";
import { providerClients } from "../../components/settings/providerDriverMeta";
import { useSettingsScope } from "../../components/settings/SettingsScopeContext";
import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "../../components/settings/settingsLayout";
import { useSearchableSetting } from "../../components/settings/settingsSearch";
import { Button, InlineButton } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Switch } from "../../components/ui/switch";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { ScrubField } from "../onboarding/ScrubField";
import {
  appendCustomAskRule,
  hasActionAskRule,
  isDelegationExecutorAllowed,
  listCustomAskRules,
  removeAskRuleByKey,
  toggleActionAskRule,
  toggleDelegationExecutor,
} from "./silanDelegation.logic";
import "./silanSettings.css";

interface ProviderChipItem {
  readonly instanceId: ProviderInstanceId;
  readonly driverKind: ProviderDriverKind;
  readonly label: string;
  readonly statusNote: string | null;
}

function isDelegationProviderSignedInReady(live: ServerProvider | undefined): boolean {
  if (!live || live.instanceId === "devReplay" || live.driver === "devReplay") return false;
  if (!live.installed || live.availability === "unavailable") return false;
  if (live.auth?.status === "unauthenticated") return false;
  if (live.setup?.canAuthenticate && live.auth?.status !== "authenticated") return false;
  return live.status === "ready" || live.auth?.status === "authenticated";
}

function buildProviderChips(
  serverProviders: ReadonlyArray<ServerProvider>,
  providerInstances: Record<
    string,
    {
      readonly driver: ProviderDriverKind;
      readonly label?: string;
      readonly enabled?: boolean;
      readonly config?: unknown;
    }
  >,
  configuredExecutors: ReadonlyArray<ProviderInstanceId> | null | undefined,
  labels: {
    readonly notSignedIn: string;
    readonly notInstalled: string;
    readonly disabled: string;
  },
): ReadonlyArray<ProviderChipItem> {
  const seen = new Set<ProviderInstanceId>();
  const items: ProviderChipItem[] = [];

  const pushItem = (
    instanceId: ProviderInstanceId,
    driverKind: ProviderDriverKind,
    customLabel?: string,
  ) => {
    if (seen.has(instanceId)) return;
    seen.add(instanceId);
    const live = serverProviders.find((entry) => entry.instanceId === instanceId);
    const explicit = providerInstances[instanceId];
    const enabled = explicit ? resolveProviderInstanceEnabled(explicit) : (live?.enabled ?? true);
    const baseLabel =
      customLabel?.trim() || providerClients.get(driverKind)?.label || String(instanceId);
    const statusNote =
      live?.installed === false
        ? labels.notInstalled
        : !enabled
          ? labels.disabled
          : live?.auth?.status === "unauthenticated"
            ? labels.notSignedIn
            : null;
    items.push({ instanceId, driverKind, label: baseLabel, statusNote });
  };

  for (const live of serverProviders) {
    const explicit = providerInstances[live.instanceId];
    const enabled = explicit ? resolveProviderInstanceEnabled(explicit) : live.enabled;
    if (!enabled || !isDelegationProviderSignedInReady(live)) continue;
    pushItem(live.instanceId, live.driver, explicit?.label);
  }

  for (const savedId of configuredExecutors ?? []) {
    const explicit = providerInstances[savedId];
    const live = serverProviders.find((entry) => entry.instanceId === savedId);
    const driver = explicit?.driver ?? live?.driver;
    if (driver) {
      pushItem(savedId, driver, explicit?.label);
    }
  }

  return items;
}

export function SilanDelegationSettingsPanel() {
  const { environment, scope } = useSettingsScope();
  const gt = useGT();

  if (!environment) {
    return (
      <SettingsPageContainer>
        <p className="text-sm text-muted-foreground">
          {scope.kind === "environment"
            ? gt("Reconnect {label} to change its delegation boundaries.", { label: scope.label })
            : gt("Connect an environment to configure delegation and access.")}
        </p>
      </SettingsPageContainer>
    );
  }

  return (
    <SettingsPageContainer>
      <EnvironmentDelegationSettings
        key={environment.environmentId}
        environmentId={environment.environmentId}
      />
    </SettingsPageContainer>
  );
}

function EnvironmentDelegationSettings({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const id = useId();
  const setting = useSearchableSetting();
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const serverProviders = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const delegation = settings.silanDelegation ?? DEFAULT_SILAN_DELEGATION_SETTINGS;

  const [addingRule, setAddingRule] = useState(false);
  const [ruleKind, setRuleKind] = useState<"path" | "mcp" | "executor">("path");
  const [pathGlob, setPathGlob] = useState("");
  const [mcpServer, setMcpServer] = useState("");
  const [mcpTool, setMcpTool] = useState("");
  const [executorInstanceId, setExecutorInstanceId] = useState("");
  const [ruleError, setRuleError] = useState<"empty" | "duplicate" | "limit" | null>(null);

  const providerChips = buildProviderChips(
    serverProviders,
    settings.providerInstances ?? {},
    delegation.executors,
    {
      notSignedIn: gt("Not signed in"),
      notInstalled: gt("Not installed"),
      disabled: gt("Disabled"),
    },
  );
  const candidateInstanceIds = providerChips.map((chip) => chip.instanceId);
  const customRules = listCustomAskRules(delegation.askBefore);

  const ruleKindLabels = {
    path: gt("Path pattern"),
    mcp: gt("External tool (MCP)"),
    executor: gt("Provider instance"),
  };

  const handleAddRule = () => {
    const result =
      ruleKind === "path"
        ? appendCustomAskRule(delegation.askBefore, { kind: "path", glob: pathGlob })
        : ruleKind === "mcp"
          ? appendCustomAskRule(delegation.askBefore, {
              kind: "mcp",
              server: mcpServer,
              ...(mcpTool.trim() ? { tool: mcpTool } : {}),
            })
          : appendCustomAskRule(delegation.askBefore, {
              kind: "executor",
              instanceId: executorInstanceId,
            });
    if (!result.ok) {
      setRuleError(result.reason);
      return;
    }
    updateSettings({ silanDelegation: { askBefore: [...result.next] } });
    setPathGlob("");
    setMcpServer("");
    setMcpTool("");
    setExecutorInstanceId("");
    setRuleError(null);
    setAddingRule(false);
  };

  return (
    <>
      <p className="-mt-4 px-3 text-sm leading-relaxed text-muted-foreground sm:px-4">
        <T>
          When she hands tasks to bots and providers, she follows the boundaries here. The
          three-level autonomy switch in Remembers is a shortcut to these rules.
        </T>
      </p>

      <SettingsSection
        id={setting("silan-delegation").id}
        title={gt("Approval & allowed providers")}
        headerAction={
          !Equal.equals(delegation, DEFAULT_SILAN_DELEGATION_SETTINGS) && canWrite ? (
            <SettingResetButton
              ariaLabel={gt("Reset delegation settings to default")}
              onClick={() =>
                updateSettings({
                  silanDelegation: {
                    approval: DEFAULT_SILAN_DELEGATION_SETTINGS.approval,
                    executors: null,
                    askBefore: [...DEFAULT_SILAN_DELEGATION_SETTINGS.askBefore],
                    maxAttempts: DEFAULT_SILAN_DELEGATION_SETTINGS.maxAttempts,
                    maxMinutes: DEFAULT_SILAN_DELEGATION_SETTINGS.maxMinutes,
                    maxConcurrent: DEFAULT_SILAN_DELEGATION_SETTINGS.maxConcurrent,
                  },
                })
              }
            />
          ) : null
        }
      >
        <SettingsRow
          serverScoped
          settingKeys={["silanDelegation"]}
          title={gt("Who approves routine actions")}
          description={gt('Choosing "Ask me every time" turns off her automatic approvals.')}
          control={
            <div
              role="radiogroup"
              aria-label={gt("Who approves routine actions")}
              className="inline-flex items-center gap-1.5"
            >
              {(
                [
                  { value: "silan", label: gt("Silan decides") },
                  { value: "user", label: gt("Ask me every time") },
                ] as const
              ).map((option) => {
                const active = delegation.approval === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    disabled={!canWrite}
                    onClick={() => {
                      if (!active) {
                        updateSettings({ silanDelegation: { approval: option.value } });
                      }
                    }}
                    className={cn(
                      "inline-flex h-7 cursor-pointer items-center rounded-lg bg-background px-3 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50",
                      active
                        ? "font-medium text-primary ring-1 ring-inset ring-primary"
                        : "text-muted-foreground ring-1 ring-inset border-transparent ring-border hover:bg-silan-row hover:text-foreground",
                    )}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          }
        />

        <SettingsRow
          serverScoped
          settingKeys={["silanDelegation"]}
          title={gt("Allowed providers")}
          description={gt("Lit providers can be called by her and her bots.")}
          resetAction={
            delegation.executors !== undefined && canWrite ? (
              <SettingResetButton
                ariaLabel={gt("Allow all enabled providers")}
                tooltip={gt("Allow all enabled providers")}
                onClick={() => updateSettings({ silanDelegation: { executors: null } })}
              />
            ) : null
          }
        >
          <div className="flex flex-wrap items-center gap-2 pt-1 pb-2">
            {providerChips.length === 0 ? (
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                <span>{gt("No signed-in providers ready.")}</span>
                <Link
                  to="/settings/providers"
                  className="inline-flex items-center gap-0.5 font-medium text-primary hover:underline"
                >
                  {gt("Sign in in Settings")}
                  <ArrowUpRightIcon className="size-3" />
                </Link>
              </div>
            ) : (
              providerChips.map((chip) => {
                const allowed = isDelegationExecutorAllowed(delegation.executors, chip.instanceId);
                return (
                  <button
                    key={chip.instanceId}
                    type="button"
                    aria-pressed={allowed}
                    disabled={!canWrite}
                    onClick={() => {
                      const nextExecutors = toggleDelegationExecutor({
                        configuredExecutors: delegation.executors,
                        candidateInstanceIds,
                        toggledInstanceId: chip.instanceId,
                      });
                      updateSettings({
                        silanDelegation: {
                          executors: nextExecutors === null ? null : [...nextExecutors],
                        },
                      });
                    }}
                    className={cn(
                      "inline-flex h-8 cursor-pointer items-center gap-2 rounded-lg bg-background px-3 text-xs outline-none transition-colors focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50",
                      allowed
                        ? "font-medium text-foreground ring-1 ring-inset ring-primary"
                        : "text-muted-foreground ring-1 ring-inset ring-border hover:bg-silan-row hover:text-foreground",
                    )}
                  >
                    <ProviderInstanceIcon
                      driverKind={chip.driverKind}
                      displayName={chip.label}
                      badgeContent="none"
                      iconClassName="size-3.5"
                    />
                    <span>{chip.label}</span>
                    {chip.statusNote ? (
                      <span className="text-muted-foreground">({chip.statusNote})</span>
                    ) : null}
                  </button>
                );
              })
            )}
          </div>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection
        id={setting("silan-ask-before").id}
        title={gt("Always ask first")}
        headerAction={
          canWrite && delegation.askBefore.length < SILAN_DELEGATION_MAX_ASK_RULES ? (
            <span className="text-xs">
              <InlineButton
                tone="default"
                onClick={() => {
                  setRuleError(null);
                  setAddingRule((open) => !open);
                }}
              >
                <PlusIcon className="size-3.5" aria-hidden="true" />
                <T>Add rule</T>
              </InlineButton>
            </span>
          ) : null
        }
      >
        <SettingsRow
          serverScoped
          settingKeys={["silanDelegation"]}
          title={gt("Send externally")}
          description={gt(
            "Send emails, push remote branches, or post public PR and issue comments.",
          )}
          control={
            <Switch
              checked={hasActionAskRule(delegation.askBefore, "send")}
              disabled={!canWrite}
              aria-label={gt("Send externally")}
              onCheckedChange={(checked) =>
                updateSettings({
                  silanDelegation: {
                    askBefore: [
                      ...toggleActionAskRule(delegation.askBefore, "send", Boolean(checked)),
                    ],
                  },
                })
              }
            />
          }
        />

        <SettingsRow
          serverScoped
          settingKeys={["silanDelegation"]}
          title={gt("Spend money or call billed services")}
          control={
            <Switch
              checked={hasActionAskRule(delegation.askBefore, "pay")}
              disabled={!canWrite}
              aria-label={gt("Spend money or call billed services")}
              onCheckedChange={(checked) =>
                updateSettings({
                  silanDelegation: {
                    askBefore: [
                      ...toggleActionAskRule(delegation.askBefore, "pay", Boolean(checked)),
                    ],
                  },
                })
              }
            />
          }
        />

        <SettingsRow
          serverScoped
          settingKeys={["silanDelegation"]}
          title={gt("Touch files outside workspace")}
          description={gt("Pause and ask whenever a task reaches outside the mounted workspace.")}
          control={
            <Switch
              checked={hasActionAskRule(delegation.askBefore, "deleteOutsideWorkdir")}
              disabled={!canWrite}
              aria-label={gt("Touch files outside workspace")}
              onCheckedChange={(checked) =>
                updateSettings({
                  silanDelegation: {
                    askBefore: [
                      ...toggleActionAskRule(
                        delegation.askBefore,
                        "deleteOutsideWorkdir",
                        Boolean(checked),
                      ),
                    ],
                  },
                })
              }
            />
          }
        />

        {customRules.map(({ key, rule }) => (
          <SettingsRow
            key={key}
            serverScoped
            settingKeys={["silanDelegation"]}
            title={
              rule.kind === "path" ? (
                <span className="inline-flex items-center gap-2">
                  <span>
                    <T>Sensitive path</T>
                  </span>
                  <code
                    data-silan-settings-mono=""
                    className="rounded-md bg-background px-1.5 py-0.5 text-xs ring-1 ring-inset ring-border"
                  >
                    {rule.glob}
                  </code>
                </span>
              ) : rule.kind === "mcp" ? (
                <span className="inline-flex items-center gap-2">
                  <span>
                    <T>MCP write</T>
                  </span>
                  <code
                    data-silan-settings-mono=""
                    className="rounded-md bg-background px-1.5 py-0.5 text-xs ring-1 ring-inset ring-border"
                  >
                    {rule.tool ? `${rule.server} · ${rule.tool}` : rule.server}
                  </code>
                </span>
              ) : rule.kind === "executor" ? (
                <span className="inline-flex items-center gap-2">
                  <span>
                    <T>Provider rule</T>
                  </span>
                  <code
                    data-silan-settings-mono=""
                    className="rounded-md bg-background px-1.5 py-0.5 text-xs ring-1 ring-inset ring-border"
                  >
                    {rule.instanceId}
                  </code>
                </span>
              ) : (
                gt("Custom rule ({kind})", { kind: rule.rawKind })
              )
            }
            control={
              canWrite && rule.kind !== "unknown" ? (
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt("Remove rule")}
                  onClick={() =>
                    updateSettings({
                      silanDelegation: {
                        askBefore: [...removeAskRuleByKey(delegation.askBefore, key)],
                      },
                    })
                  }
                >
                  <XIcon className="size-3.5" />
                </Button>
              ) : null
            }
          />
        ))}

        {addingRule && canWrite ? (
          <div className="space-y-2.5 px-3 py-3 sm:px-4">
            <div className="flex flex-wrap items-center gap-2">
              <Select
                items={ruleKindLabels}
                value={ruleKind}
                onValueChange={(value) => {
                  if (value === "path" || value === "mcp" || value === "executor") {
                    setRuleKind(value);
                    setRuleError(null);
                  }
                }}
              >
                <SelectTrigger size="sm" className="w-44" aria-label={gt("Rule type")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="path">{ruleKindLabels.path}</SelectItem>
                  <SelectItem value="mcp">{ruleKindLabels.mcp}</SelectItem>
                  <SelectItem value="executor">{ruleKindLabels.executor}</SelectItem>
                </SelectPopup>
              </Select>

              {ruleKind === "path" ? (
                <Input
                  id={`${id}-path-glob`}
                  size="sm"
                  className="min-w-48 flex-1"
                  value={pathGlob}
                  onChange={(event) => {
                    setPathGlob(event.currentTarget.value);
                    setRuleError(null);
                  }}
                  placeholder="~/.ssh/**"
                  aria-label={gt("Path glob pattern")}
                />
              ) : ruleKind === "mcp" ? (
                <>
                  <Input
                    id={`${id}-mcp-server`}
                    size="sm"
                    className="min-w-36 flex-1"
                    value={mcpServer}
                    onChange={(event) => {
                      setMcpServer(event.currentTarget.value);
                      setRuleError(null);
                    }}
                    placeholder={gt("Server name")}
                    aria-label={gt("MCP server name")}
                  />
                  <Input
                    id={`${id}-mcp-tool`}
                    size="sm"
                    className="min-w-36 flex-1"
                    value={mcpTool}
                    onChange={(event) => {
                      setMcpTool(event.currentTarget.value);
                      setRuleError(null);
                    }}
                    placeholder={gt("Tool (optional)")}
                    aria-label={gt("MCP tool name")}
                  />
                </>
              ) : (
                <Input
                  id={`${id}-executor-id`}
                  size="sm"
                  className="min-w-48 flex-1"
                  value={executorInstanceId}
                  onChange={(event) => {
                    setExecutorInstanceId(event.currentTarget.value);
                    setRuleError(null);
                  }}
                  placeholder="codex"
                  aria-label={gt("Provider instance ID")}
                />
              )}

              <Button type="button" size="sm" onClick={handleAddRule}>
                <T>Save rule</T>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setAddingRule(false);
                  setRuleError(null);
                }}
              >
                <T>Cancel</T>
              </Button>
            </div>

            {ruleError ? (
              <p role="alert" className="text-xs text-destructive-foreground">
                {ruleError === "duplicate" ? (
                  <T>This rule already exists.</T>
                ) : ruleError === "limit" ? (
                  gt("You can add up to {max} rules.", { max: SILAN_DELEGATION_MAX_ASK_RULES })
                ) : (
                  <T>Enter a valid pattern or name before saving.</T>
                )}
              </p>
            ) : null}
          </div>
        ) : null}
      </SettingsSection>

      <SettingsSection
        id={setting("silan-task-limits").id}
        title={gt("Task limits & auto-holds")}
        headerAction={
          <span className="text-xs text-muted-foreground">
            <T>Drag horizontally or press ↑↓ to adjust (hold ⇧ for ×10)</T>
          </span>
        }
      >
        <SettingsRow
          serverScoped
          settingKeys={["silanDelegation"]}
          title={gt("Max retries & run time per task")}
          description={gt(
            "Range: {minAttempts}–{maxAttempts} attempts · {minMinutes}–{maxMinutes} min",
            {
              minAttempts: SILAN_DELEGATION_MAX_ATTEMPTS_MIN,
              maxAttempts: SILAN_DELEGATION_MAX_ATTEMPTS_MAX,
              minMinutes: SILAN_DELEGATION_MAX_MINUTES_MIN,
              maxMinutes: SILAN_DELEGATION_MAX_MINUTES_MAX,
            },
          )}
          control={
            <div className="flex flex-wrap items-center gap-2">
              <ScrubField
                value={delegation.maxAttempts}
                min={SILAN_DELEGATION_MAX_ATTEMPTS_MIN}
                max={SILAN_DELEGATION_MAX_ATTEMPTS_MAX}
                step={1}
                unitLabel={gt("attempts", { $context: "short unit suffix" })}
                ariaLabel={gt("Max retries per task")}
                disabled={!canWrite}
                onChange={(maxAttempts) => updateSettings({ silanDelegation: { maxAttempts } })}
              />
              <ScrubField
                value={delegation.maxMinutes}
                min={SILAN_DELEGATION_MAX_MINUTES_MIN}
                max={SILAN_DELEGATION_MAX_MINUTES_MAX}
                step={5}
                unitLabel={gt("min", { $context: "short minutes suffix" })}
                ariaLabel={gt("Max run time per task (minutes)")}
                disabled={!canWrite}
                onChange={(maxMinutes) => updateSettings({ silanDelegation: { maxMinutes } })}
              />
            </div>
          }
        />

        <SettingsRow
          serverScoped
          settingKeys={["silanDelegation"]}
          title={gt("Max concurrent tasks")}
          description={gt(
            "Range: {min}–{max} tasks running in parallel; extra tasks wait in queue.",
            {
              min: SILAN_DELEGATION_MAX_CONCURRENT_MIN,
              max: SILAN_DELEGATION_MAX_CONCURRENT_MAX,
            },
          )}
          control={
            <ScrubField
              value={delegation.maxConcurrent}
              min={SILAN_DELEGATION_MAX_CONCURRENT_MIN}
              max={SILAN_DELEGATION_MAX_CONCURRENT_MAX}
              step={1}
              unitLabel={gt("tasks", { $context: "short unit suffix" })}
              ariaLabel={gt("Max concurrent tasks")}
              disabled={!canWrite}
              onChange={(maxConcurrent) => updateSettings({ silanDelegation: { maxConcurrent } })}
            />
          }
        />

        <SettingsRow
          title={gt("Bot consecutive-failure hold")}
          description={gt(
            "Each bot pauses new assignments after consecutive failures (default {count}; adjustable on each bot''s Access & holds tab).",
            { count: SILAN_BOT_DEFAULT_MAX_FAILURES },
          )}
        />
      </SettingsSection>
    </>
  );
}
