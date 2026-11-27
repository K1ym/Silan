import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  deriveAvailableInstanceId,
  deriveInstanceId,
} from "@t3tools/client-runtime/provider-instance-ids";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthProvidersManageScope,
  ProviderDriverKind,
  ProviderInstanceId,
  isManagedDriverAllowed,
  type AcpRegistrySearchAgent,
  type EnvironmentId,
  type ProviderInstanceConfig,
  type ServerProvider,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { ChevronLeftIcon, SearchIcon, SlidersHorizontalIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { m as resolveMessage } from "../../i18n/messages";
import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
} from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { useManagedPolicy } from "../../state/managedPolicy";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { toastManager } from "../ui/toast";
import { resolveOfficialAcpRegistryIconUrl } from "./AcpRegistryIcon";
import { useAcpRegistrySearch } from "./AcpRegistrySearchStep";
import { isConfiguredAcpRegistryAgent } from "./AddProviderInstanceDialog.logic";
import { providerClients } from "./providerDriverMeta";
import {
  buildAddableBuiltInProviders,
  formatHostPlatformLabel,
  type AddableBuiltInProviderOption,
} from "./providerManagement.logic";

const ACP_REGISTRY_DRIVER_KIND = ProviderDriverKind.make("acpRegistry");
const FIRST_CLASS_REGISTRY_AGENT_IDS = new Set(
  providerClients.definitions.flatMap((definition) => definition.acpRegistryAgentIds ?? []),
);

export interface AddProviderDialogProps {
  readonly open: boolean;
  readonly isNarrow: boolean;
  readonly environmentId: EnvironmentId;
  readonly activeInstanceIds: ReadonlySet<ProviderInstanceId>;
  readonly serverProviders: ReadonlyArray<ServerProvider>;
  readonly onOpenChange: (open: boolean) => void;
  readonly onAdded: (instanceId: ProviderInstanceId, driver: ProviderDriverKind) => void;
  readonly onOpenAdvancedWizard: () => void;
}

export function AddProviderDialog({
  open,
  isNarrow,
  environmentId,
  activeInstanceIds,
  serverProviders,
  onOpenChange,
  onAdded,
  onOpenAdvancedWizard,
}: AddProviderDialogProps) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const managedPolicy = useManagedPolicy(environmentId);
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);

  const [query, setQuery] = useState("");
  const [addingKey, setAddingKey] = useState<string | null>(null);

  const acpRegistryAllowed = isManagedDriverAllowed(managedPolicy, ACP_REGISTRY_DRIVER_KIND);
  const registry = useAcpRegistrySearch(environmentId, open && acpRegistryAllowed);

  const hostOsLabel = formatHostPlatformLabel(serverConfig?.environment.platform.os);
  const dismissedInstanceIds = new Set<ProviderInstanceId>(settings.dismissedProviderInstances);

  const builtInOptions = buildAddableBuiltInProviders({
    definitions: providerClients.definitions,
    activeInstanceIds,
    dismissedInstanceIds,
    serverProviders,
    serverConfig,
    managedPolicy,
  });

  const normalizedQuery = query.trim().toLowerCase();
  const filteredBuiltIn = normalizedQuery
    ? builtInOptions.filter(
        (item) =>
          item.definition.label.toLowerCase().includes(normalizedQuery) ||
          String(item.definition.driverKind).toLowerCase().includes(normalizedQuery),
      )
    : builtInOptions;

  const acpAgents =
    registry.search.data?.agents.filter((agent) => {
      if (FIRST_CLASS_REGISTRY_AGENT_IDS.has(agent.id)) return false;
      if (!normalizedQuery) return true;
      return (
        agent.name.toLowerCase().includes(normalizedQuery) ||
        agent.id.toLowerCase().includes(normalizedQuery) ||
        (agent.description?.toLowerCase().includes(normalizedQuery) ?? false)
      );
    }) ?? [];

  const isBusy = addingKey !== null || registry.preparingId !== null;

  const handleAddBuiltIn = async (option: AddableBuiltInProviderOption) => {
    if (!readEnvironmentScope(environmentId, AuthProvidersManageScope) || isBusy) return;
    const driver = option.definition.driverKind;
    const existingKeys = new Set(Object.keys(settings.providerInstances ?? {}));
    const useDefaultSlot = !option.alreadyInList;
    const targetId = useDefaultSlot
      ? option.defaultInstanceId
      : ProviderInstanceId.make(
          deriveAvailableInstanceId(
            (candidate) => deriveInstanceId(driver, candidate),
            option.definition.label,
            new Set([...existingKeys, ...activeInstanceIds]),
          ),
        );

    const existingRecord = settings.providerInstances?.[targetId];
    const nextConfig =
      driver === "codex" && useDefaultSlot
        ? {
            ...(existingRecord?.config !== null && typeof existingRecord?.config === "object"
              ? (existingRecord.config as Record<string, unknown>)
              : {}),
            setupMode: "managed",
          }
        : existingRecord?.config;

    const nextInstance: ProviderInstanceConfig = {
      ...(existingRecord ?? { driver }),
      driver,
      enabled: true,
      ...(nextConfig !== undefined ? { config: nextConfig } : {}),
    };

    setAddingKey(String(driver));
    const operation = existingRecord !== undefined ? "upsert" : "create";
    const result = await persistProviderInstance(
      operation === "upsert"
        ? { operation: "upsert", instanceId: targetId, instance: nextInstance }
        : { operation: "create", instanceId: targetId, instance: nextInstance },
    );
    setAddingKey(null);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt("Could not add provider"),
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
              : gt("The settings update failed."),
        });
      }
      return;
    }

    onAdded(targetId, driver);
    onOpenChange(false);
  };

  const handleAddAcpAgent = async (agent: AcpRegistrySearchAgent) => {
    if (!readEnvironmentScope(environmentId, AuthProvidersManageScope) || isBusy) return;
    setAddingKey(`acp:${agent.id}`);
    await registry.prepare(agent, (prepared) => {
      void (async () => {
        const existingIds = new Set([
          ...Object.keys(settings.providerInstances ?? {}),
          ...activeInstanceIds,
        ]);
        const nextInstanceId = ProviderInstanceId.make(
          deriveAvailableInstanceId(
            (candidate) => deriveInstanceId(ACP_REGISTRY_DRIVER_KIND, candidate),
            prepared.name,
            existingIds,
          ),
        );
        const registryIconUrl = resolveOfficialAcpRegistryIconUrl(prepared.icon);
        const result = await persistProviderInstance({
          operation: "create",
          instanceId: nextInstanceId,
          instance: {
            driver: ACP_REGISTRY_DRIVER_KIND,
            enabled: true,
            displayName: prepared.name,
            config: {
              agentId: prepared.id,
              distribution: "auto",
              ...(registryIconUrl ? { registryIconUrl } : {}),
            },
          },
        });
        setAddingKey(null);
        if (result._tag === "Failure") {
          if (!isAtomCommandInterrupted(result)) {
            const error = squashAtomCommandFailure(result);
            toastManager.add({
              type: "error",
              title: gt("Could not add provider"),
              description:
                error instanceof Error
                  ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
                  : gt("The settings update failed."),
            });
          }
          return;
        }
        onAdded(nextInstanceId, ACP_REGISTRY_DRIVER_KIND);
        onOpenChange(false);
      })();
    });
    if (registry.prepareError) {
      setAddingKey(null);
    }
  };

  const subtitleForBuiltIn = (option: AddableBuiltInProviderOption): string => {
    if (option.wasDeleted) {
      return option.isBundled
        ? gt("Built-in support · previously removed, re-add anytime")
        : option.detectedOnHost
          ? gt("Found on this device · previously removed, re-add anytime")
          : gt("Previously removed · re-add anytime");
    }
    if (option.isBundled) {
      return gt("Built-in support · no download required, sign in after adding");
    }
    if (option.detectedOnHost) {
      return gt("Found on this device · ready right after adding");
    }
    if (option.canOneClickInstall) {
      return gt("Supports one-click managed install");
    }
    return gt("Native CLI · auto-detects local install or guides setup");
  };

  const actionLabelForBuiltIn = (option: AddableBuiltInProviderOption): string => {
    if (addingKey === String(option.definition.driverKind)) {
      return gt("Adding…");
    }
    if (option.alreadyInList) {
      return gt("Add another");
    }
    if (option.canOneClickInstall && !option.detectedOnHost) {
      return gt("Add & install");
    }
    return gt("Add", { $context: "verb, adds a provider" });
  };

  const listBody = (
    <div className="space-y-3">
      <div className="flex h-9 items-center gap-2 rounded-lg border border-border bg-silan-mist px-2.5 text-sm text-muted-foreground focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring">
        <SearchIcon className="size-3.5 shrink-0 text-muted-foreground/80" aria-hidden="true" />
        <input
          type="search"
          value={query}
          disabled={isBusy}
          onChange={(event) => {
            const next = event.currentTarget.value;
            setQuery(next);
            if (acpRegistryAllowed) registry.type(next);
          }}
          placeholder={gt("Search built-in or ACP Registry providers")}
          aria-label={gt("Search built-in or ACP Registry providers")}
          className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground/75"
        />
        {query ? (
          <Button
            type="button"
            size="icon-micro"
            variant="ghost-muted"
            aria-label={gt("Clear search")}
            onClick={() => {
              setQuery("");
              if (acpRegistryAllowed) registry.type("");
            }}
          >
            <XIcon className="size-3" />
          </Button>
        ) : null}
      </div>

      {registry.prepareError ? (
        <p
          role="alert"
          className="rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive-foreground"
        >
          {registry.prepareError}
        </p>
      ) : null}

      <div className="space-y-2">
        {filteredBuiltIn.map((option, index) => {
          const isPrimaryAction = !option.alreadyInList && (option.wasDeleted || index === 0);
          return (
            <div
              key={option.definition.driverKind}
              data-add-provider-row={option.definition.driverKind}
              className="flex items-center justify-between gap-3 rounded-xl border border-border bg-(--silan-side-panel) px-3 py-2.5"
            >
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-background">
                  <ProviderInstanceIcon
                    driverKind={option.definition.driverKind}
                    displayName={option.definition.label}
                    iconClassName="size-4"
                  />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate text-sm font-medium text-foreground">
                      {option.definition.label}
                    </span>
                    {option.alreadyInList ? (
                      <Badge variant="secondary" size="sm">
                        <T>Added</T>
                      </Badge>
                    ) : null}
                  </div>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">
                    {subtitleForBuiltIn(option)}
                  </p>
                </div>
              </div>
              <div className="shrink-0">
                <Button
                  type="button"
                  size="xs"
                  variant={isPrimaryAction ? "default" : "outline"}
                  disabled={!canManageProviders || isBusy}
                  onClick={() => void handleAddBuiltIn(option)}
                >
                  {actionLabelForBuiltIn(option)}
                </Button>
              </div>
            </div>
          );
        })}

        {acpRegistryAllowed && acpAgents.length > 0 ? (
          <>
            <div className="pt-2 text-2xs font-medium text-muted-foreground">
              <T>ACP Registry</T>
            </div>
            {acpAgents.map((agent) => {
              const alreadyAdded = isConfiguredAcpRegistryAgent(
                settings.providerInstances ?? {},
                agent.id,
              );
              const isPreparingThis =
                registry.preparingId === agent.id || addingKey === `acp:${agent.id}`;
              return (
                <div
                  key={agent.id}
                  data-add-provider-acp={agent.id}
                  className="flex items-center justify-between gap-3 rounded-xl border border-border bg-(--silan-side-panel) px-3 py-2.5"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-background">
                      <ProviderInstanceIcon
                        driverKind={ACP_REGISTRY_DRIVER_KIND}
                        displayName={agent.name}
                        acpRegistryAgentId={agent.id}
                        acpRegistryIconUrl={agent.icon ?? undefined}
                        iconClassName="size-4"
                      />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium text-foreground">
                        {agent.name}
                      </div>
                      <p className="mt-0.5 truncate text-xs text-muted-foreground">
                        {agent.distribution === "binary"
                          ? gt("ACP · downloads native package automatically")
                          : gt("ACP · prepares runtime components automatically")}
                      </p>
                    </div>
                  </div>
                  <div className="shrink-0">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={!canManageProviders || isBusy || alreadyAdded}
                      onClick={() => void handleAddAcpAgent(agent)}
                    >
                      {alreadyAdded
                        ? gt("Added")
                        : isPreparingThis
                          ? gt("Preparing…")
                          : gt("Add & install")}
                    </Button>
                  </div>
                </div>
              );
            })}
          </>
        ) : null}

        {filteredBuiltIn.length === 0 && acpAgents.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">
            {registry.search.isPending ? <T>Searching providers…</T> : <T>No matching providers</T>}
          </p>
        ) : null}
      </div>
    </div>
  );

  if (isNarrow) {
    if (!open) return null;
    return (
      <div
        data-silan-add-provider-sheet=""
        className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
      >
        <header className="grid h-11 shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 border-b border-border/80 bg-background px-2">
          <div className="flex min-w-0 items-center justify-start">
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onOpenChange(false)}
              className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-0.5 rounded-lg px-2 text-sm font-medium text-primary transition-colors hover:bg-silan-row focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
            >
              <ChevronLeftIcon className="size-4 shrink-0" aria-hidden="true" />
              <span>
                <T>Providers</T>
              </span>
            </button>
          </div>
          <h1 className="min-w-0 truncate text-center text-sm font-medium text-foreground">
            <T>Add provider</T>
          </h1>
          <div className="flex min-w-0 items-center justify-end">
            {hostOsLabel ? (
              <Badge variant="secondary" size="sm">
                {hostOsLabel}
              </Badge>
            ) : null}
          </div>
        </header>

        <div className="scrollbar-gutter-both flex-1 overflow-y-auto px-4 pt-3 pb-8">
          <div className="mx-auto max-w-lg space-y-4">
            {listBody}
            <div className="border-t border-border/70 pt-3">
              <Button
                type="button"
                size="sm"
                variant="ghost-muted"
                disabled={isBusy}
                onClick={() => {
                  onOpenChange(false);
                  onOpenAdvancedWizard();
                }}
              >
                <SlidersHorizontalIcon className="size-3.5" aria-hidden="true" />
                <T>Add another account or custom command…</T>
              </Button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!isBusy) onOpenChange(nextOpen);
      }}
    >
      <DialogPopup className={cn("max-w-xl")}>
        <DialogHeader>
          <div className="flex items-center justify-between gap-3 pr-7">
            <DialogTitle>
              <span className="text-base font-medium">
                <T>Add provider</T>
              </span>
            </DialogTitle>
            {hostOsLabel ? (
              <Badge variant="secondary" size="sm">
                <T>
                  Filtered for <Var>{hostOsLabel}</Var>
                </T>
              </Badge>
            ) : null}
          </div>
          <DialogDescription className="sr-only">
            <T>Choose a coding provider to add to this device.</T>
          </DialogDescription>
        </DialogHeader>

        <DialogPanel className="max-h-[26rem]">{listBody}</DialogPanel>

        <DialogFooter className="sm:justify-between">
          <Button
            type="button"
            size="sm"
            variant="ghost-muted"
            disabled={isBusy}
            onClick={() => {
              onOpenChange(false);
              onOpenAdvancedWizard();
            }}
          >
            <SlidersHorizontalIcon className="size-3.5" aria-hidden="true" />
            <T>Add another account or custom command…</T>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isBusy}
            onClick={() => onOpenChange(false)}
          >
            <T>Close</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
