import { useAtomValue } from "@effect/atom-react";
import { refreshUsageLimits } from "@t3tools/client-runtime/state/usage";
import {
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  type EnvironmentId,
  PROVIDER_DISPLAY_NAMES,
  type ServerProvider,
  type UnifiedSettings,
  type UsageProviderKind,
} from "@t3tools/contracts";
import { makeWindow } from "@t3tools/shared/usageFormat";
import {
  CHATGPT_USAGE_URL,
  collectExternalUsageLinks,
  collectLimitAccounts,
  collectLimitPools,
  cursorUsageWindowDetails,
  displayLimitWindows,
  paceRemainingPercent,
  providersWithLimits,
  remainingPercent,
  type LimitPool,
} from "@t3tools/shared/usageLimits";
import { formatResetsIn } from "@t3tools/shared/usageLimitsCopy";
import { Link } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT, useLocale, useMessages, Var } from "gt-react";
import {
  AlertTriangleIcon,
  ChevronRightIcon,
  CpuIcon,
  ExternalLinkIcon,
  FolderIcon,
  InfoIcon,
  MessageSquareIcon,
  PlusIcon,
  RotateCwIcon,
  TerminalIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import { ProviderInstanceIcon } from "../../components/chat/ProviderInstanceIcon";
import { AddUsageLimitSourceDialog } from "../../components/settings/AddUsageLimitSourceDialog";
import { providerClients } from "../../components/settings/providerDriverMeta";
import { useSettingsScope } from "../../components/settings/SettingsScopeContext";
import {
  SettingsPageContainer,
  useSettingsSearchTargetId,
} from "../../components/settings/settingsLayout";
import { useSearchableSetting } from "../../components/settings/settingsSearch";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../../components/ui/alert-dialog";
import { Button } from "../../components/ui/button";
import { RefreshIcon } from "../../components/ui/refresh-icon";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Switch } from "../../components/ui/switch";
import { ResetCredits, barColor } from "../../components/usage/UsageLimits";
import { UsagePriceOverrides } from "../../components/usage/UsagePriceOverrides";
import { PROVIDER_PRESENTATION } from "../../components/usage/usageProviders";
import { ensureLocalApi } from "../../localApi";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import { useUsage } from "../../state/usage";
import { SilanCompanionAvatar } from "../silanAvatars";
import { SilanSpaceSeal, useSilanSpacesState } from "../spaces";
import {
  INITIAL_SILAN_USAGE_CHART_SELECTION,
  INITIAL_USAGE_CHART_POINTER_DRAG_STATE,
  aggregateUnifiedSilanUsage,
  beginUsageChartPointerDrag,
  classifyQuotaProbeError,
  clearUsageChartClickSuppression,
  computeBarHeightPx,
  consumeUsageChartBarClick,
  endUsageChartPointerDrag,
  formatSilanCacheHitRate,
  formatSilanCompactTokens,
  formatSilanCostUsd,
  isUsageChartSelectionLocked,
  moveUsageChartPointerDrag,
  reduceUsageChartSelection,
  resolveUsageChartActiveBucketIndex,
  type FriendlyQuotaErrorKind,
  type SilanUsagePeriod,
  type SilanUsageSample,
  type UsageChartPointerDragState,
} from "./silanUsage.logic";
import "./silanSettings.css";

const MAX_INSPECTED_CONVERSATIONS = 40;
const INCLUDE_LOCAL_CLI_STORAGE_KEY = "silan:usage-include-local-cli:v1";
const CLI_PROXY_NAME = "CLI Proxy";

type BreakdownTab = "actor" | "model" | "space";

function readIncludeLocalCliPref(): boolean {
  try {
    const raw = window.localStorage.getItem(INCLUDE_LOCAL_CLI_STORAGE_KEY);
    if (raw === "false") return false;
    return true;
  } catch {
    return true;
  }
}

function writeIncludeLocalCliPref(value: boolean): void {
  try {
    window.localStorage.setItem(INCLUDE_LOCAL_CLI_STORAGE_KEY, value ? "true" : "false");
  } catch {
    // Ignore storage errors in restricted contexts.
  }
}

function parseLocalDayKey(dayKey: string): Date {
  const [year, month, day] = dayKey.split("-").map(Number);
  return new Date(year ?? 2026, (month ?? 1) - 1, day ?? 1);
}

const silanUsageSamplesAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (
      get,
    ): {
      readonly loading: boolean;
      readonly samples: ReadonlyArray<SilanUsageSample>;
      readonly botAvatarById: ReadonlyMap<
        string,
        NonNullable<
          AsyncResult.AsyncResult.Success<
            ReturnType<typeof silan.botRosterAtom> extends Atom.Atom<infer R> ? R : never
          >["bots"][number]["avatar"]
        >
      >;
    } => {
      const readiness = get(silan.readinessAtom(environmentId));
      if (readiness.status !== "ready") {
        return { loading: readiness.status === "loading", samples: [], botAvatarById: new Map() };
      }

      const listResult = get(silan.listAtom(environmentId));
      const state = get(silan.stateAtom(environmentId));
      const botRosterResult = get(silan.botRosterAtom(environmentId));
      const bots = AsyncResult.isSuccess(botRosterResult) ? botRosterResult.value.bots : [];
      const botsById = new Map(bots.map((bot) => [bot.id, bot] as const));
      const botAvatarById = new Map(
        bots.flatMap((bot) => (bot.avatar ? [[bot.id, bot.avatar] as const] : [])),
      );
      const settings = get(serverEnvironment.settingsValueAtom(environmentId));
      const silanModelName =
        settings?.silanModel?.model ?? settings?.textGenerationModelSelection.model ?? "";
      const silanBaseUrl = settings?.silanModel?.baseUrl ?? "";
      const isLocalSilanModel =
        silanBaseUrl.includes("localhost") ||
        silanBaseUrl.includes("127.0.0.1") ||
        silanBaseUrl.includes(":11434");
      const silanProviderLabel = isLocalSilanModel
        ? silanBaseUrl.includes(":11434")
          ? "Ollama"
          : "Local"
        : "Silan";

      const samples: SilanUsageSample[] = [];
      let waitingDetails = listResult.waiting && state.conversations.length === 0;
      const recentConversations = state.conversations.slice(0, MAX_INSPECTED_CONVERSATIONS);

      for (const conversation of recentConversations) {
        const detailLoad = get(silan.detailAtom(environmentId, conversation.id));
        if (detailLoad.waiting) waitingDetails = true;
        const detail = state.details.get(conversation.id);
        const runs = get(silan.runs(environmentId)(conversation.id));
        const spaceId = conversation.spaceId ?? null;

        for (const message of detail?.messages ?? []) {
          const run = runs.get(message.id);
          if (!run?.usage) continue;
          samples.push({
            actorId: "silan-self",
            actorLabel: "Silan",
            actorSubtitle: silanModelName,
            isSilanSelf: true,
            sourceKind: isLocalSilanModel ? "local" : "silan",
            providerLabel: silanProviderLabel,
            model: silanModelName || undefined,
            spaceId,
            occurredAt: message.createdAt,
            modelCalls: run.usage.modelCalls,
            inputTokens: run.usage.inputTokens,
            outputTokens: run.usage.outputTokens,
            cachedInputTokens: run.usage.cachedInputTokens,
            costUsd: run.usage.costUsd,
          });
        }

        const workResult = get(silan.workAtom(environmentId, conversation.id));
        if (AsyncResult.isSuccess(workResult)) {
          for (const work of workResult.value.works) {
            const delegation = work.delegation;
            if (!delegation) continue;
            const tokenUsage = delegation.usage?.tokens;
            const snapshot = delegation.usage?.snapshot;
            const inputTokens = tokenUsage?.inputTokens ?? snapshot?.inputTokens;
            const outputTokens = tokenUsage?.outputTokens ?? snapshot?.outputTokens;
            if (inputTokens === undefined && outputTokens === undefined) {
              continue;
            }
            const bot = work.botId ? botsById.get(work.botId) : undefined;
            const runnerName =
              providerClients.get(delegation.instanceId as never)?.label ??
              String(delegation.instanceId);
            const modelName = delegation.actualModel ?? delegation.model;
            samples.push({
              actorId: bot ? `bot:${bot.id}` : `runner:${delegation.instanceId}`,
              actorLabel: bot ? bot.name : runnerName,
              actorSubtitle: modelName ? `${runnerName} · ${modelName}` : runnerName,
              isSilanSelf: false,
              sourceKind: bot ? "bot" : "cli",
              providerLabel: runnerName,
              model: modelName,
              spaceId: work.spaceId ?? spaceId,
              botId: bot?.id ?? null,
              occurredAt: delegation.finishedAt ?? delegation.startedAt ?? delegation.requestedAt,
              modelCalls: 1,
              inputTokens: inputTokens ?? 0,
              outputTokens: outputTokens ?? 0,
              cachedInputTokens: tokenUsage?.cachedInputTokens ?? snapshot?.cachedInputTokens,
              costUsd: undefined,
            });
          }
        }
      }

      return { loading: waitingDetails && samples.length === 0, samples, botAvatarById };
    },
  ),
);

interface QuotaProbeFailure {
  readonly key: string;
  readonly driver: ServerProvider["driver"] | null;
  readonly label: string;
  readonly errorKind: FriendlyQuotaErrorKind;
}

function collectFriendlyQuotaFailures(
  presentations: Parameters<typeof collectLimitAccounts>[0],
): ReadonlyArray<QuotaProbeFailure> {
  const failures: QuotaProbeFailure[] = [];
  const seen = new Set<string>();
  for (const [envId, presentation] of presentations) {
    const config = presentation.serverConfig;
    if (!config) continue;
    for (const provider of providersWithLimits(config.providers)) {
      const limits = provider.usageLimits;
      if (
        !limits ||
        limits.unavailable?.reason !== "probeFailed" ||
        limits.externalUsage !== undefined
      ) {
        continue;
      }
      const key = `${envId}:${provider.instanceId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const label =
        provider.displayName?.trim() ||
        PROVIDER_DISPLAY_NAMES[provider.driver] ||
        providerClients.get(provider.driver)?.label ||
        String(provider.driver);
      failures.push({
        key,
        driver: provider.driver,
        label,
        errorKind: classifyQuotaProbeError(limits.unavailable.message),
      });
    }
    for (const source of config.usageLimitSources ?? []) {
      if (!source.error || source.accounts.length > 0) continue;
      const key = `${envId}:hub:${source.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      failures.push({
        key,
        driver: null,
        label: source.label || CLI_PROXY_NAME,
        errorKind: classifyQuotaProbeError(source.error),
      });
    }
  }
  return failures;
}

export function SilanUsageSettingsPanel() {
  const { environment, scope } = useSettingsScope();
  const gt = useGT();

  if (!environment) {
    return (
      <SettingsPageContainer>
        <p className="text-sm text-muted-foreground">
          {scope.kind === "environment"
            ? gt("Reconnect {label} to inspect its usage.", { label: scope.label })
            : gt("Connect a computer to view usage.")}
        </p>
      </SettingsPageContainer>
    );
  }

  return (
    <SettingsPageContainer className="gap-6">
      <EnvironmentUnifiedUsageSettings
        key={environment.environmentId}
        environmentId={environment.environmentId}
        environmentLabel={environment.label}
      />
    </SettingsPageContainer>
  );
}

function EnvironmentUnifiedUsageSettings({
  environmentId,
  environmentLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const gt = useGT();
  const locale = useLocale();
  const setting = useSearchableSetting();
  const searchTargetId = useSettingsSearchTargetId();
  const { connectedEnvironments, selectScope } = useSettingsScope();
  const settings = useEnvironmentSettings(environmentId);
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });

  const [period, setPeriod] = useState<SilanUsagePeriod>("7d");
  const [breakdownTab, setBreakdownTab] = useState<BreakdownTab>("actor");
  const [includeLocalCli, setIncludeLocalCli] = useState<boolean>(readIncludeLocalCliPref);
  const [priceOverridesOpen, setPriceOverridesOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [referenceNow, setReferenceNow] = useState(() => new Date());
  const [usageWindow, setUsageWindow] = useState(() => makeWindow(7, referenceNow, "day"));
  const [selectedEnvSet] = useState<ReadonlySet<EnvironmentId>>(() => new Set([environmentId]));
  const cliUsageView = useUsage(usageWindow, selectedEnvSet);
  const {
    loading: silanLoading,
    samples,
    botAvatarById,
  } = useAtomValue(silanUsageSamplesAtom(environmentId));
  const spacesState = useSilanSpacesState(environmentId);
  const spaceTitleById = new Map<string, string>(
    spacesState.spaces.map((space) => [space.id, space.title] as const),
  );
  const enrichedSamples: ReadonlyArray<SilanUsageSample> = samples.map((sample) =>
    sample.spaceId && !sample.spaceTitle
      ? { ...sample, spaceTitle: spaceTitleById.get(sample.spaceId) ?? null }
      : sample,
  );

  const summary = aggregateUnifiedSilanUsage({
    samples: enrichedSamples,
    localCliUsage: cliUsageView.shown?.merged ?? null,
    includeLocalCli,
    period,
    referenceNow,
    providerLabelForKind: (provider: UsageProviderKind) =>
      PROVIDER_PRESENTATION[provider]?.label ?? String(provider),
  });

  const [chartSelection, setChartSelection] = useState(INITIAL_SILAN_USAGE_CHART_SELECTION);
  const activeBucketIndex = resolveUsageChartActiveBucketIndex(summary.buckets, chartSelection);
  const isSelectionLocked = isUsageChartSelectionLocked(summary.buckets, chartSelection);
  const activeBucket =
    summary.buckets[activeBucketIndex] ?? summary.buckets[summary.buckets.length - 1]!;

  const barsContainerRef = useRef<HTMLDivElement>(null);
  const pointerDragRef = useRef<UsageChartPointerDragState>(INITIAL_USAGE_CHART_POINTER_DRAG_STATE);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- unlock pinned chart day and reset drag click-suppression on global pointer/click/key events
  useEffect(() => {
    const onGlobalPointerDown = (event: globalThis.PointerEvent) => {
      pointerDragRef.current = clearUsageChartClickSuppression(pointerDragRef.current);
      const target = event.target as Node | null;
      if (target && barsContainerRef.current?.contains(target)) return;
      setChartSelection((current) => reduceUsageChartSelection(current, { type: "clickOutside" }));
    };
    const onGlobalPointerEnd = (event: globalThis.PointerEvent) => {
      const eventType = event.type === "pointercancel" ? "pointercancel" : "pointerup";
      const ended = endUsageChartPointerDrag(pointerDragRef.current, {
        pointerId: event.pointerId,
        eventType,
        endedInsideChart: false,
        onBarButton: false,
      });
      pointerDragRef.current =
        eventType === "pointercancel" ? clearUsageChartClickSuppression(ended.state) : ended.state;
    };
    const onGlobalResetSuppression = () => {
      pointerDragRef.current = clearUsageChartClickSuppression(pointerDragRef.current);
    };
    window.addEventListener("pointerdown", onGlobalPointerDown);
    window.addEventListener("pointerup", onGlobalPointerEnd);
    window.addEventListener("pointercancel", onGlobalPointerEnd);
    window.addEventListener("click", onGlobalResetSuppression);
    window.addEventListener("keydown", onGlobalResetSuppression);
    return () => {
      window.removeEventListener("pointerdown", onGlobalPointerDown);
      window.removeEventListener("pointerup", onGlobalPointerEnd);
      window.removeEventListener("pointercancel", onGlobalPointerEnd);
      window.removeEventListener("click", onGlobalResetSuppression);
      window.removeEventListener("keydown", onGlobalResetSuppression);
    };
  }, []);

  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const envPresentations = new Map([...presentations].filter(([id]) => id === environmentId));
  const limitsNow = referenceNow.getTime();
  const limitPools = collectLimitPools(collectLimitAccounts(envPresentations), limitsNow);
  const quotaFailures = collectFriendlyQuotaFailures(envPresentations);
  const externalUsageLinks = collectExternalUsageLinks(envPresentations);

  const isLoading = silanLoading || (includeLocalCli && cliUsageView.isPending);

  const handleRefreshAll = () => {
    setRefreshing(true);
    const now = new Date();
    setReferenceNow(now);
    const nextWindow = makeWindow(
      period === "30d" ? 30 : period === "24h" ? 1 : 7,
      now,
      period === "24h" ? "hour" : "day",
    );
    setUsageWindow(nextWindow);
    void Promise.allSettled([
      cliUsageView.refresh(nextWindow),
      canManageProviders
        ? refreshUsageLimits(
            environmentId,
            () => refreshProviders({ environmentId, input: {} }),
            false,
          )
        : Promise.resolve(),
    ]).finally(() => {
      setRefreshing(false);
    });
  };

  const handleRetryQuotas = () => {
    setRefreshing(true);
    setReferenceNow(new Date());
    void refreshUsageLimits(
      environmentId,
      () => refreshProviders({ environmentId, input: {} }),
      false,
    ).finally(() => {
      setRefreshing(false);
    });
  };

  const handlePeriodChange = (nextPeriod: SilanUsagePeriod) => {
    setPeriod(nextPeriod);
    setUsageWindow(
      makeWindow(
        nextPeriod === "30d" ? 30 : nextPeriod === "24h" ? 1 : 7,
        referenceNow,
        nextPeriod === "24h" ? "hour" : "day",
      ),
    );
    setChartSelection((current) => reduceUsageChartSelection(current, { type: "reset" }));
  };

  const handleToggleIncludeLocalCli = (checked: boolean) => {
    setIncludeLocalCli(checked);
    writeIncludeLocalCliPref(checked);
  };

  const bucketKeyFromClientX = (clientX: number): string | null => {
    const container = barsContainerRef.current;
    if (!container || summary.buckets.length === 0) return null;
    const bounds = container.getBoundingClientRect();
    if (bounds.width <= 0) return null;
    const ratio = Math.min(0.999, Math.max(0, (clientX - bounds.left) / bounds.width));
    const nextIndex = Math.floor(ratio * summary.buckets.length);
    return summary.buckets[nextIndex]?.key ?? null;
  };

  const handleBarsPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    pointerDragRef.current = beginUsageChartPointerDrag(
      event.pointerId,
      bucketKeyFromClientX(event.clientX),
    );
  };

  const handleBarsPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (pointerDragRef.current.activeDrag !== null) {
      const moved = moveUsageChartPointerDrag(pointerDragRef.current, {
        pointerId: event.pointerId,
        targetKey: bucketKeyFromClientX(event.clientX),
      });
      pointerDragRef.current = moved.state;
      if (moved.shouldCapture) {
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // Synthetic pointer events in tests may not carry a capturable pointerId.
        }
      }
      if (moved.scrubKey !== null) {
        setChartSelection((current) =>
          reduceUsageChartSelection(current, { type: "scrub", key: moved.scrubKey! }),
        );
      }
      return;
    }
    if (event.pointerType !== "mouse" || isSelectionLocked) return;
    const targetKey = bucketKeyFromClientX(event.clientX);
    if (targetKey) {
      setChartSelection((current) =>
        reduceUsageChartSelection(current, { type: "hover", key: targetKey }),
      );
    }
  };

  const handleBarsPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    const container = barsContainerRef.current;
    const bounds = container?.getBoundingClientRect();
    const endedInsideChart =
      bounds === undefined ||
      bounds.width <= 0 ||
      (event.clientX >= bounds.left &&
        event.clientX <= bounds.right &&
        event.clientY >= bounds.top &&
        event.clientY <= bounds.bottom);
    const ended = endUsageChartPointerDrag(pointerDragRef.current, {
      pointerId: event.pointerId,
      eventType: event.type === "pointercancel" ? "pointercancel" : "pointerup",
      endedInsideChart,
      onBarButton:
        event.target instanceof Element && event.target.closest("[data-silan-day-button]") !== null,
    });
    pointerDragRef.current = ended.state;
    if (ended.clickKey !== null) {
      setChartSelection((current) =>
        reduceUsageChartSelection(current, { type: "click", key: ended.clickKey! }),
      );
    }
  };

  const handleBarsPointerLeave = () => {
    if (pointerDragRef.current.activeDrag !== null) return;
    setChartSelection((current) => reduceUsageChartSelection(current, { type: "leave" }));
  };

  const handleBarClick = (bucketKey: string) => {
    const result = consumeUsageChartBarClick(pointerDragRef.current);
    pointerDragRef.current = result.state;
    if (result.suppressed) return;
    setChartSelection((current) =>
      reduceUsageChartSelection(current, { type: "click", key: bucketKey }),
    );
  };

  const handleBarKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      const prev = Math.max(0, index - 1);
      const target = summary.buckets[prev];
      if (target) {
        setChartSelection((current) =>
          reduceUsageChartSelection(current, { type: "scrub", key: target.key }),
        );
      }
      barsContainerRef.current
        ?.querySelectorAll<HTMLButtonElement>("[data-silan-day-button]")
        .item(prev)
        ?.focus();
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      const next = Math.min(summary.buckets.length - 1, index + 1);
      const target = summary.buckets[next];
      if (target) {
        setChartSelection((current) =>
          reduceUsageChartSelection(current, { type: "scrub", key: target.key }),
        );
      }
      barsContainerRef.current
        ?.querySelectorAll<HTMLButtonElement>("[data-silan-day-button]")
        .item(next)
        ?.focus();
    } else if (event.key === "Escape" && isSelectionLocked) {
      event.preventDefault();
      setChartSelection((current) => reduceUsageChartSelection(current, { type: "clickOutside" }));
    }
  };

  const weekdayFormatter = new Intl.DateTimeFormat(locale, { weekday: "short" });
  const shortMonthDayFormatter = new Intl.DateTimeFormat(locale, {
    month: "numeric",
    day: "numeric",
  });
  const fullMonthDayFormatter = new Intl.DateTimeFormat(locale, {
    month: "numeric",
    day: "numeric",
    weekday: "short",
  });

  const periodLabel =
    period === "24h"
      ? gt("last 24 hours")
      : period === "30d"
        ? gt("last 30 days")
        : gt("last 7 days");

  const activeBucketLabel = (() => {
    if (activeBucket.kind === "hour") {
      const hour = activeBucket.hour ?? 0;
      const start = `${String(hour).padStart(2, "0")}:00`;
      const end = `${String((hour + 1) % 24).padStart(2, "0")}:00`;
      return `${shortMonthDayFormatter.format(parseLocalDayKey(activeBucket.dayKey))} ${start}–${end}`;
    }
    return fullMonthDayFormatter.format(parseLocalDayKey(activeBucket.dayKey));
  })();

  const silanModelLabel = settings.silanModel?.model ?? settings.textGenerationModelSelection.model;
  const cliProviderCount = cliUsageView.shown?.merged.providers.length ?? 0;
  const hubCount = Object.keys(settings.usageLimitSources).length;
  const hasQuotaSection =
    limitPools.length > 0 || quotaFailures.length > 0 || externalUsageLinks.length > 0;
  const forceOpenSources = searchTargetId === setting("usage-providers").id;

  return (
    <div id={setting("silan-usage").id} className="flex flex-col gap-6 pb-8">
      {/* Header row: title + period switch + multi-machine selector (only when >1 machines) + refresh */}
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1
            data-silan-settings-display=""
            className="text-xl leading-7 font-medium tracking-tight text-foreground"
          >
            <T>Usage</T>
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label={gt("Usage period")}
            className="inline-flex items-center gap-4"
          >
            {(
              [
                ["24h", gt("24 hours")],
                ["7d", gt("7 days")],
                ["30d", gt("30 days")],
              ] as const
            ).map(([value, label]) => {
              const active = period === value;
              return (
                <button
                  key={value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handlePeriodChange(value)}
                  className={cn(
                    "relative cursor-pointer px-0.5 py-1.5 text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    active
                      ? "font-medium text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-full after:bg-primary"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {label}
                </button>
              );
            })}
          </div>

          {connectedEnvironments.length > 1 ? (
            <Select
              value={environmentId}
              onValueChange={(nextId) => {
                if (typeof nextId === "string" && nextId.length > 0) {
                  selectScope({ machine: nextId as EnvironmentId });
                }
              }}
            >
              <SelectTrigger aria-label={gt("Machine")} size="sm" className="min-w-28">
                <SelectValue>{environmentLabel}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {connectedEnvironments.map((env) => (
                  <SelectItem key={env.environmentId} value={env.environmentId}>
                    {env.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}

          <Button
            size="icon-xs"
            variant="outline"
            aria-label={gt("Refresh usage and quotas")}
            disabled={refreshing}
            onClick={() => void handleRefreshAll()}
          >
            <RefreshIcon refreshing={refreshing} size="sm" />
          </Button>
        </div>
      </header>

      {/* Main Overview: Empty State vs Priced / Token-Only Hero + Chart + Breakdown */}
      {summary.mode === "empty" && !isLoading ? (
        <section
          aria-label={gt("Empty usage state")}
          className="flex flex-col items-center justify-center rounded-xl bg-silan-mist px-6 py-11 text-center"
        >
          <h2 data-silan-settings-display="" className="text-base font-medium text-foreground">
            {gt("No usage recorded in the {period}", { period: periodLabel })}
          </h2>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
            <Button size="sm" render={<Link to="/silan" />}>
              <T>Back to chat</T>
            </Button>
            {period !== "30d" ? (
              <Button size="sm" variant="outline" onClick={() => handlePeriodChange("30d")}>
                <T>Switch to last 30 days</T>
              </Button>
            ) : null}
          </div>
        </section>
      ) : (
        <>
          {/* Section 1: Spend / Token Overview Hero Card */}
          <section className="space-y-2.5">
            <div className="flex flex-wrap items-baseline justify-between gap-2 px-0.5">
              <h2 className="text-sm font-medium text-foreground">
                {summary.mode === "token-only" ? <T>Usage overview</T> : <T>Spend overview</T>}
              </h2>
            </div>

            <div className="rounded-xl bg-silan-mist p-4">
              {isLoading && summary.totalRuns === 0 ? (
                <p className="py-2 text-xs text-muted-foreground">
                  <T>Loading recent conversations, Bot runs, and local CLI usage…</T>
                </p>
              ) : null}

              {/* Hero KPIs */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                {summary.mode === "token-only" ? (
                  <>
                    <div>
                      <div
                        data-silan-settings-display=""
                        className="text-2xl leading-8 font-medium text-foreground tabular-nums"
                      >
                        {gt("{tokens} tokens", {
                          tokens: formatSilanCompactTokens(summary.totalTokens),
                        })}
                      </div>
                      <div className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                        {gt("{period} total · {runs} chats & tasks", {
                          period: periodLabel,
                          runs: summary.totalRuns,
                        })}
                      </div>
                    </div>

                    <div>
                      <div
                        data-silan-settings-display=""
                        className="text-2xl leading-8 font-medium text-foreground tabular-nums"
                      >
                        {formatSilanCacheHitRate(summary.cacheHitRate)}
                      </div>
                      <div className="mt-0.5 text-xs text-muted-foreground">
                        <T>Cache hit rate</T>
                      </div>
                    </div>

                    <div>
                      <div
                        data-silan-settings-display=""
                        className="text-2xl leading-8 font-medium text-muted-foreground"
                      >
                        <T>Unreported</T>
                      </div>
                      <div className="mt-0.5 text-xs text-muted-foreground">
                        <T>Cost status</T>
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    <div>
                      <div
                        data-silan-settings-display=""
                        className="text-2xl leading-8 font-medium text-foreground tabular-nums"
                      >
                        {formatSilanCostUsd(summary.totalCostUsd)}
                      </div>
                      <div className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                        {gt("{period} estimate", { period: periodLabel })}
                        {summary.unpricedTokens > 0
                          ? ` · ${gt("{tokens} Token unpriced", {
                              tokens: formatSilanCompactTokens(summary.unpricedTokens),
                            })}`
                          : ""}
                      </div>
                    </div>

                    <div>
                      <div
                        data-silan-settings-display=""
                        className="text-2xl leading-8 font-medium text-foreground tabular-nums"
                      >
                        {summary.totalTokens === 0
                          ? "–"
                          : formatSilanCompactTokens(summary.totalTokens)}
                      </div>
                      <div className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                        {gt("Total tokens · {runs} runs", { runs: summary.totalRuns })}
                      </div>
                    </div>

                    <div>
                      <div
                        data-silan-settings-display=""
                        className="text-2xl leading-8 font-medium text-foreground tabular-nums"
                      >
                        {formatSilanCacheHitRate(summary.cacheHitRate)}
                      </div>
                      <div className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                        <T>Cache hit rate</T>
                        {summary.tokenBreakdown.cacheSavingsUsd !== null
                          ? ` · ${gt("saved ~{amount}", {
                              amount: formatSilanCostUsd(summary.tokenBreakdown.cacheSavingsUsd),
                            })}`
                          : ""}
                      </div>
                    </div>
                  </>
                )}
              </div>

              {/* Token-only unified notice banner */}
              {summary.mode === "token-only" ? (
                <div className="mt-3.5 flex items-start gap-2.5 rounded-lg bg-silan-accent-surface px-3 py-2.5 text-xs text-foreground ring-1 ring-inset ring-primary/20">
                  <InfoIcon className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden />
                  <p className="leading-relaxed">
                    <strong className="font-medium">
                      <T>Unreported costs show token usage only.</T>
                    </strong>{" "}
                    <span className="text-muted-foreground">
                      <T>
                        Local models and custom endpoints without rate cards will never fabricate
                        $0.00. To estimate spend, add reference prices under Token breakdown &
                        reference prices below.
                      </T>
                    </span>
                  </p>
                </div>
              ) : null}

              {/* Single-line active bucket readout bar */}
              <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-(--silan-paper) px-3 py-1.5 text-xs text-muted-foreground ring-1 ring-inset ring-border">
                <span className="tabular-nums">
                  <strong className="font-medium text-primary">{activeBucketLabel}</strong>
                  {" · "}
                  {activeBucket.costUsd !== null
                    ? gt("Estimated {cost} · {tokens} Token", {
                        cost: formatSilanCostUsd(activeBucket.costUsd),
                        tokens: formatSilanCompactTokens(activeBucket.totalTokens),
                      })
                    : activeBucket.totalTokens > 0
                      ? gt("{tokens} Token", {
                          tokens: formatSilanCompactTokens(activeBucket.totalTokens),
                        })
                      : gt("No recorded usage")}
                </span>
                <span className="tabular-nums">
                  {activeBucket.runCount > 0
                    ? gt("{runs} chats & tasks", { runs: activeBucket.runCount })
                    : gt("No runs")}
                </span>
              </div>

              {/* Interactive scrubbable bar chart */}
              <div
                ref={barsContainerRef}
                role="group"
                aria-label={gt("Usage trend chart")}
                onPointerDown={handleBarsPointerDown}
                onPointerMove={handleBarsPointerMove}
                onPointerUp={handleBarsPointerEnd}
                onPointerCancel={handleBarsPointerEnd}
                onPointerLeave={handleBarsPointerLeave}
                style={{
                  gridTemplateColumns: `repeat(${summary.buckets.length}, minmax(0, 1fr))`,
                }}
                className={cn(
                  "mt-3 grid h-20 items-end px-0.5 pt-1 select-none",
                  period === "7d" ? "gap-2.5" : "gap-1",
                )}
              >
                {summary.buckets.map((bucket, index) => {
                  const isLast = index === summary.buckets.length - 1;
                  const isSelected = index === activeBucketIndex;
                  const barHeight = computeBarHeightPx(bucket, summary.buckets, 52);

                  const tickLabel = (() => {
                    if (bucket.kind === "hour") {
                      if (isLast) return gt("Now", { $context: "silan usage chart axis now" });
                      if (index % 4 === 0) {
                        return `${String(bucket.hour ?? 0).padStart(2, "0")}:00`;
                      }
                      return "";
                    }
                    if (period === "30d") {
                      if (isLast) return gt("Today");
                      if (index === 0 || index % 7 === 0) {
                        return shortMonthDayFormatter.format(parseLocalDayKey(bucket.dayKey));
                      }
                      return "";
                    }
                    return isLast
                      ? gt("Today")
                      : weekdayFormatter.format(parseLocalDayKey(bucket.dayKey));
                  })();

                  return (
                    <button
                      key={bucket.key}
                      type="button"
                      data-silan-day-button=""
                      aria-pressed={isSelected}
                      aria-label={`${bucket.key}: ${bucket.costUsd !== null ? formatSilanCostUsd(bucket.costUsd) : `${formatSilanCompactTokens(bucket.totalTokens)} tok`}`}
                      onFocus={() =>
                        setChartSelection((current) =>
                          reduceUsageChartSelection(current, { type: "hover", key: bucket.key }),
                        )
                      }
                      onKeyDown={(event) => handleBarKeyDown(event, index)}
                      onClick={() => handleBarClick(bucket.key)}
                      className="flex h-full cursor-pointer flex-col items-center justify-end gap-1.5 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      <span
                        data-silan-usage-bar=""
                        data-active={isSelected ? "true" : undefined}
                        style={{ height: `${barHeight}px` }}
                        className={cn(
                          "w-full transition-colors",
                          period === "7d" ? "max-w-12" : "max-w-5",
                        )}
                      />
                      <span
                        data-silan-settings-mono=""
                        className={cn(
                          "h-3.5 truncate text-2xs leading-none",
                          isSelected ? "text-primary" : "text-muted-foreground",
                        )}
                      >
                        {tickLabel}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </section>

          {/* Section 2: Breakdown (By Actor & Source / By Model / By Space) */}
          <section className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
              <div className="flex items-baseline gap-2">
                <h2 className="text-sm font-medium text-foreground">
                  {summary.mode === "token-only" ? (
                    <T>Where tokens went</T>
                  ) : (
                    <T>Where spend went</T>
                  )}
                </h2>
                {summary.mode === "token-only" ? (
                  <span className="text-xs text-muted-foreground">
                    <T>Sorted by token share</T>
                  </span>
                ) : null}
              </div>

              <div
                role="tablist"
                aria-label={gt("Breakdown dimension")}
                className="inline-flex items-center gap-4"
              >
                {(
                  [
                    ["actor", gt("By actor & source")],
                    ["model", gt("By model")],
                    ["space", gt("By space")],
                  ] as const
                ).map(([tabKey, label]) => {
                  const active = breakdownTab === tabKey;
                  return (
                    <button
                      key={tabKey}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setBreakdownTab(tabKey)}
                      className={cn(
                        "relative cursor-pointer px-0.5 py-1.5 text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        active
                          ? "font-medium text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-full after:bg-primary"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="divide-y divide-border/70 rounded-xl bg-(--silan-paper) ring-1 ring-inset ring-border">
              {breakdownTab === "actor" ? (
                summary.byActor.length === 0 ? (
                  <div className="px-4 py-6 text-center text-xs text-muted-foreground">
                    <T>No actor activity recorded in this window.</T>
                  </div>
                ) : (
                  summary.byActor.map((actor) => {
                    const botAvatar = actor.botId ? botAvatarById.get(actor.botId) : undefined;
                    const displayTitle = actor.isSilanSelf
                      ? gt("Silan (chat & dispatch)")
                      : actor.sourceKind === "cli"
                        ? gt("{provider} CLI", { provider: actor.actorLabel })
                        : actor.actorLabel;
                    const displaySubtitle = actor.isSilanSelf
                      ? gt("{model} · {runs} replies", {
                          model: actor.actorSubtitle || silanModelLabel,
                          runs: actor.runCount,
                        })
                      : actor.sourceKind === "cli"
                        ? gt("{subtitle} · {runs} sessions", {
                            subtitle: actor.actorSubtitle,
                            runs: actor.runCount,
                          })
                        : gt("{subtitle} · {runs} tasks", {
                            subtitle: actor.actorSubtitle,
                            runs: actor.runCount,
                          });
                    const driverKind = actor.providerKind
                      ? PROVIDER_PRESENTATION[actor.providerKind]?.driverKind
                      : undefined;

                    return (
                      <div
                        key={actor.actorId}
                        className="flex items-center gap-3 px-4 py-3 text-xs"
                      >
                        <span className="inline-flex size-7 shrink-0 items-center justify-center">
                          {actor.isSilanSelf ? (
                            actor.sourceKind === "local" ? (
                              <CpuIcon
                                className="size-4 text-muted-foreground"
                                strokeWidth={1.5}
                                aria-hidden="true"
                              />
                            ) : (
                              <MessageSquareIcon
                                className="size-4 text-muted-foreground"
                                strokeWidth={1.5}
                                aria-hidden="true"
                              />
                            )
                          ) : botAvatar ? (
                            <SilanCompanionAvatar avatar={botAvatar} state="idle" diameterPx={28} />
                          ) : driverKind ? (
                            <ProviderInstanceIcon
                              driverKind={driverKind}
                              displayName={actor.actorLabel}
                              indicatorBackground="var(--silan-paper)"
                              className="size-5"
                              iconClassName="size-4 text-muted-foreground"
                            />
                          ) : (
                            <TerminalIcon
                              className="size-4 text-muted-foreground"
                              strokeWidth={1.5}
                              aria-hidden="true"
                            />
                          )}
                        </span>

                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-medium text-foreground">
                            {displayTitle}
                          </div>
                          <div className="truncate text-xs text-muted-foreground">
                            {displaySubtitle}
                          </div>
                        </div>

                        <div
                          aria-hidden="true"
                          className="hidden h-1.5 w-24 shrink-0 overflow-hidden rounded-full bg-muted sm:block"
                        >
                          <div
                            className={cn(
                              "h-full rounded-full",
                              actor.costUsd !== null || summary.mode === "token-only"
                                ? "bg-primary"
                                : "bg-muted-foreground/45",
                            )}
                            style={{ width: `${Math.max(4, actor.sharePercent)}%` }}
                          />
                        </div>

                        <div className="w-28 shrink-0 text-right tabular-nums">
                          {summary.mode === "token-only" ? (
                            <>
                              <div
                                data-silan-settings-mono=""
                                className="text-xs font-medium text-foreground"
                              >
                                {`${formatSilanCompactTokens(actor.totalTokens)} tok`}
                              </div>
                              <div className="text-2xs text-muted-foreground">
                                {`${actor.sharePercent}%`}
                              </div>
                            </>
                          ) : actor.costUsd !== null ? (
                            <>
                              <div
                                data-silan-settings-mono=""
                                className="text-xs font-medium text-foreground"
                              >
                                {formatSilanCostUsd(actor.costUsd)}
                              </div>
                              <div className="text-2xs text-muted-foreground">
                                {`${formatSilanCompactTokens(actor.totalTokens)} tok`}
                              </div>
                            </>
                          ) : (
                            <>
                              <span className="inline-flex rounded-full bg-silan-mist px-2 py-0.5 text-2xs text-muted-foreground ring-1 ring-inset ring-border">
                                <T>Unpriced</T>
                              </span>
                              <div className="mt-0.5 text-2xs text-muted-foreground">
                                {`${formatSilanCompactTokens(actor.totalTokens)} tok`}
                              </div>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })
                )
              ) : breakdownTab === "model" ? (
                summary.byModel.length === 0 ? (
                  <div className="px-4 py-6 text-center text-xs text-muted-foreground">
                    <T>No model usage recorded in this window.</T>
                  </div>
                ) : (
                  summary.byModel.map((row) => (
                    <div key={row.modelId} className="flex items-center gap-3 px-4 py-3 text-xs">
                      <div className="min-w-0 flex-1">
                        <div
                          data-silan-settings-mono=""
                          className="truncate text-sm font-medium text-foreground"
                        >
                          {row.modelLabel}
                        </div>
                        <div className="truncate text-xs text-muted-foreground">
                          {row.providerLabel
                            ? gt("{provider} · {runs} calls", {
                                provider: row.providerLabel,
                                runs: row.runCount,
                              })
                            : gt("{runs} calls", { runs: row.runCount })}
                        </div>
                      </div>

                      <div
                        aria-hidden="true"
                        className="hidden h-1.5 w-24 shrink-0 overflow-hidden rounded-full bg-muted sm:block"
                      >
                        <div
                          className={cn(
                            "h-full rounded-full",
                            row.costUsd !== null || summary.mode === "token-only"
                              ? "bg-primary"
                              : "bg-muted-foreground/45",
                          )}
                          style={{ width: `${Math.max(4, row.sharePercent)}%` }}
                        />
                      </div>

                      <div className="w-28 shrink-0 text-right tabular-nums">
                        {summary.mode === "token-only" ? (
                          <>
                            <div
                              data-silan-settings-mono=""
                              className="text-xs font-medium text-foreground"
                            >
                              {`${formatSilanCompactTokens(row.totalTokens)} tok`}
                            </div>
                            <div className="text-2xs text-muted-foreground">
                              {`${row.sharePercent}%`}
                            </div>
                          </>
                        ) : row.costUsd !== null ? (
                          <>
                            <div
                              data-silan-settings-mono=""
                              className="text-xs font-medium text-foreground"
                            >
                              {formatSilanCostUsd(row.costUsd)}
                            </div>
                            <div className="text-2xs text-muted-foreground">
                              {`${formatSilanCompactTokens(row.totalTokens)} tok`}
                            </div>
                          </>
                        ) : (
                          <>
                            <span className="inline-flex rounded-full bg-silan-mist px-2 py-0.5 text-2xs text-muted-foreground ring-1 ring-inset ring-border">
                              <T>Unpriced</T>
                            </span>
                            <div className="mt-0.5 text-2xs text-muted-foreground">
                              {`${formatSilanCompactTokens(row.totalTokens)} tok`}
                            </div>
                          </>
                        )}
                      </div>
                    </div>
                  ))
                )
              ) : summary.bySpace.length === 0 ? (
                <div className="px-4 py-6 text-center text-xs text-muted-foreground">
                  <T>No space activity recorded in this window.</T>
                </div>
              ) : (
                summary.bySpace.map((row) => {
                  const title =
                    row.kind === "local-cli"
                      ? gt("Local coding CLI")
                      : row.kind === "unassigned"
                        ? gt("Unassigned topics")
                        : row.title || gt("Untitled space");
                  return (
                    <div key={row.spaceKey} className="flex items-center gap-3 px-4 py-3 text-xs">
                      <span className="inline-flex size-7 shrink-0 items-center justify-center">
                        {row.kind === "space" ? (
                          <SilanSpaceSeal space={{ id: row.spaceId, title }} size="md" />
                        ) : row.kind === "local-cli" ? (
                          <TerminalIcon
                            className="size-4 text-muted-foreground"
                            strokeWidth={1.5}
                            aria-hidden="true"
                          />
                        ) : (
                          <FolderIcon
                            className="size-4 text-muted-foreground"
                            strokeWidth={1.5}
                            aria-hidden="true"
                          />
                        )}
                      </span>

                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium text-foreground">{title}</div>
                        <div className="truncate text-xs text-muted-foreground">
                          {gt("{runs} chats & tasks", { runs: row.runCount })}
                        </div>
                      </div>

                      <div
                        aria-hidden="true"
                        className="hidden h-1.5 w-24 shrink-0 overflow-hidden rounded-full bg-muted sm:block"
                      >
                        <div
                          className={cn(
                            "h-full rounded-full",
                            row.costUsd !== null || summary.mode === "token-only"
                              ? "bg-primary"
                              : "bg-muted-foreground/45",
                          )}
                          style={{ width: `${Math.max(4, row.sharePercent)}%` }}
                        />
                      </div>

                      <div className="w-28 shrink-0 text-right tabular-nums">
                        {summary.mode === "token-only" ? (
                          <>
                            <div
                              data-silan-settings-mono=""
                              className="text-xs font-medium text-foreground"
                            >
                              {`${formatSilanCompactTokens(row.totalTokens)} tok`}
                            </div>
                            <div className="text-2xs text-muted-foreground">
                              {`${row.sharePercent}%`}
                            </div>
                          </>
                        ) : row.costUsd !== null ? (
                          <>
                            <div
                              data-silan-settings-mono=""
                              className="text-xs font-medium text-foreground"
                            >
                              {formatSilanCostUsd(row.costUsd)}
                            </div>
                            <div className="text-2xs text-muted-foreground">
                              {`${formatSilanCompactTokens(row.totalTokens)} tok`}
                            </div>
                          </>
                        ) : (
                          <>
                            <span className="inline-flex rounded-full bg-silan-mist px-2 py-0.5 text-2xs text-muted-foreground ring-1 ring-inset ring-border">
                              <T>Unpriced</T>
                            </span>
                            <div className="mt-0.5 text-2xs text-muted-foreground">
                              {`${formatSilanCompactTokens(row.totalTokens)} tok`}
                            </div>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </section>
        </>
      )}

      {/* Section 3: Subscription Quotas (only rendered when limits / failures / external links exist) */}
      {hasQuotaSection ? (
        <section className="space-y-2.5">
          <div className="flex flex-wrap items-baseline justify-between gap-2 px-0.5">
            <h2 className="text-sm font-medium text-foreground">
              <T>Subscription quotas</T>
            </h2>
            <span className="text-xs text-muted-foreground">
              <T>Resets automatically on each provider cycle, separate from spend estimates</T>
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {limitPools.map((pool) => (
              <SilanQuotaPoolCard key={pool.driver} pool={pool} now={limitsNow} />
            ))}

            {quotaFailures.map((failure) => (
              <div
                key={failure.key}
                className="flex flex-col justify-between gap-3 rounded-xl bg-silan-mist p-4"
              >
                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    {failure.driver ? (
                      <ProviderInstanceIcon
                        driverKind={failure.driver}
                        displayName={failure.label}
                        indicatorBackground="var(--silan-mist-surface)"
                        className="size-5"
                        iconClassName="size-4 text-foreground/80"
                      />
                    ) : (
                      <AlertTriangleIcon className="size-4 text-warning" aria-hidden />
                    )}
                    <span className="text-sm font-medium text-foreground">{failure.label}</span>
                  </div>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {failure.errorKind === "auth"
                      ? gt(
                          "Could not read {provider} subscription quota. Your sign-in may have expired; usage totals above are unaffected.",
                          { provider: failure.label },
                        )
                      : failure.errorKind === "network"
                        ? gt(
                            "Could not reach {provider} to check subscription quota right now. Usage totals above are unaffected.",
                            { provider: failure.label },
                          )
                        : gt(
                            "Could not read {provider} subscription quota right now. Sign-in may have expired or the service is temporarily unavailable; usage totals above are unaffected.",
                            { provider: failure.label },
                          )}
                  </p>
                </div>
                <div>
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={refreshing || !canManageProviders}
                    onClick={() => void handleRetryQuotas()}
                  >
                    <RotateCwIcon className="size-3" aria-hidden />
                    <T>Retry reading</T>
                  </Button>
                </div>
              </div>
            ))}

            {externalUsageLinks.map((link) => (
              <div
                key={link.url}
                className="flex items-center justify-between gap-3 rounded-xl bg-silan-mist p-4"
              >
                <div className="min-w-0 space-y-1">
                  <div className="text-sm font-medium text-foreground">{link.label}</div>
                  <p className="truncate text-xs text-muted-foreground">
                    {link.url === CHATGPT_USAGE_URL
                      ? gt("View subscription limits in ChatGPT with your connected account.")
                      : link.accounts.join(", ")}
                  </p>
                </div>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => void ensureLocalApi().shell.openExternal(link.url)}
                >
                  <T>Open</T>
                  <ExternalLinkIcon className="size-3" aria-hidden />
                </Button>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {/* Section 4: Engineering Details (Both Collapsed by Default) */}
      <section className="space-y-3">
        {/* Collapsed Card 1: Token Breakdown & Reference Prices */}
        {summary.mode !== "empty" ? (
          <details
            data-silan-usage-details=""
            className="group rounded-xl bg-(--silan-paper) ring-1 ring-inset ring-border"
          >
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-xl px-4 py-3 text-xs outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
              <span className="flex items-center gap-2 font-medium text-foreground">
                <ChevronRightIcon
                  className="size-3.5 text-muted-foreground transition-transform group-open:rotate-90"
                  aria-hidden
                />
                <T>Token breakdown & reference prices</T>
              </span>
              <span
                data-silan-settings-mono=""
                className="truncate text-muted-foreground tabular-nums"
              >
                {gt("Cache {cache} · Input {input} · Output {output}", {
                  cache: formatSilanCompactTokens(summary.tokenBreakdown.cachedInputTokens),
                  input: formatSilanCompactTokens(summary.tokenBreakdown.uncachedInputTokens),
                  output: formatSilanCompactTokens(summary.tokenBreakdown.outputTokens),
                })}
              </span>
            </summary>

            <div className="space-y-4 border-t border-border/70 px-4 py-3.5">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-lg bg-silan-mist p-3">
                  <div className="text-2xs text-muted-foreground">
                    <T>Cache read</T>
                  </div>
                  <div
                    data-silan-settings-mono=""
                    className="mt-1 text-sm font-medium text-foreground"
                  >
                    {formatSilanCompactTokens(summary.tokenBreakdown.cachedInputTokens)}
                  </div>
                </div>
                <div className="rounded-lg bg-silan-mist p-3">
                  <div className="text-2xs text-muted-foreground">
                    <T>Uncached input</T>
                  </div>
                  <div
                    data-silan-settings-mono=""
                    className="mt-1 text-sm font-medium text-foreground"
                  >
                    {formatSilanCompactTokens(summary.tokenBreakdown.uncachedInputTokens)}
                  </div>
                </div>
                <div className="rounded-lg bg-silan-mist p-3">
                  <div className="text-2xs text-muted-foreground">
                    <T>Output tokens</T>
                  </div>
                  <div
                    data-silan-settings-mono=""
                    className="mt-1 text-sm font-medium text-foreground"
                  >
                    {formatSilanCompactTokens(summary.tokenBreakdown.outputTokens)}
                  </div>
                </div>
                <div className="rounded-lg bg-silan-mist p-3">
                  <div className="text-2xs text-muted-foreground">
                    <T>Est. cache savings</T>
                  </div>
                  <div
                    data-silan-settings-mono=""
                    className="mt-1 text-sm font-medium text-foreground"
                  >
                    {formatSilanCostUsd(summary.tokenBreakdown.cacheSavingsUsd)}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/60 pt-3">
                <div className="min-w-0 space-y-0.5">
                  <div className="text-xs font-medium text-foreground">
                    <T>Custom model reference prices</T>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    <T>
                      Set per-million-token reference rates for custom or unpriced models to
                      estimate spend.
                    </T>
                  </p>
                </div>
                <Button size="xs" variant="outline" onClick={() => setPriceOverridesOpen(true)}>
                  <T>Edit reference prices</T>
                </Button>
              </div>
            </div>
          </details>
        ) : null}

        {/* Collapsed Card 2: Data Sources & Quota Aggregation Hubs */}
        <details
          id={setting("usage-providers").id}
          open={forceOpenSources ? true : undefined}
          data-silan-usage-details=""
          className="group rounded-xl bg-(--silan-paper) ring-1 ring-inset ring-border"
        >
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-xl px-4 py-3 text-xs outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
            <span className="flex items-center gap-2 font-medium text-foreground">
              <ChevronRightIcon
                className="size-3.5 text-muted-foreground transition-transform group-open:rotate-90"
                aria-hidden
              />
              <T>Data sources & quota hubs</T>
            </span>
            <span className="truncate text-muted-foreground tabular-nums">
              {gt("{providers} local providers · {hubs} hubs", {
                providers: includeLocalCli ? cliProviderCount : 0,
                hubs: hubCount,
              })}
            </span>
          </summary>

          <div className="divide-y divide-border/70 border-t border-border/70">
            <div className="flex items-center justify-between gap-4 px-4 py-3">
              <div className="min-w-0 space-y-0.5">
                <div className="text-xs font-medium text-foreground">
                  <T>Include local coding CLI usage</T>
                </div>
                <p className="text-xs text-muted-foreground">
                  <T>
                    Merge session transcripts from Claude Code, Codex, and other local coding
                    providers into the totals above.
                  </T>
                </p>
              </div>
              <Switch
                checked={includeLocalCli}
                onCheckedChange={handleToggleIncludeLocalCli}
                aria-label={gt("Include local coding CLI usage")}
              />
            </div>

            <UsageLimitHubsSection
              environmentId={environmentId}
              environmentLabel={environmentLabel}
              sources={settings.usageLimitSources}
              readOnly={!canWriteSettings}
            />
          </div>
        </details>
      </section>

      {priceOverridesOpen ? (
        <UsagePriceOverrides
          usage={cliUsageView.selectedEnvironments}
          initialSelectedEnvironmentIds={selectedEnvSet}
          onOpenChange={setPriceOverridesOpen}
        />
      ) : null}
    </div>
  );
}

function SilanQuotaPoolCard({ pool, now }: { readonly pool: LimitPool; readonly now: number }) {
  const gt = useGT();
  const m = useMessages();
  const color = barColor(pool.driver);
  const label =
    PROVIDER_DISPLAY_NAMES[pool.driver] ??
    providerClients.get(pool.driver)?.label ??
    String(pool.driver);
  const windows = displayLimitWindows(pool);
  const planSubtitle =
    pool.accounts.length > 1
      ? gt("{count} accounts", { count: pool.accounts.length })
      : (pool.accounts[0]?.plan ?? pool.accounts[0]?.email ?? null);

  return (
    <div className="flex flex-col gap-3 rounded-xl bg-silan-mist p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <ProviderInstanceIcon
            driverKind={pool.driver}
            displayName={label}
            indicatorBackground="var(--silan-mist-surface)"
            className="size-5 shrink-0"
            iconClassName="size-4 text-foreground/80"
          />
          <span className="truncate text-sm font-medium text-foreground">{label}</span>
        </div>
        {planSubtitle ? (
          <span className="truncate text-2xs text-muted-foreground">{planSubtitle}</span>
        ) : null}
      </div>

      <div className="space-y-3">
        {windows.map((window) => {
          const details =
            pool.driver === "cursor" ? cursorUsageWindowDetails(window.id, pool) : undefined;
          const windowTitle = details?.label === null ? label : (details?.label ?? window.label);
          const firstMember = window.members[0];
          const timeLeft = firstMember ? paceRemainingPercent(firstMember.window, now) : null;
          const resetsIn = firstMember ? formatResetsIn(firstMember.window, now, m) : null;
          const remaining =
            pool.accounts.length === 1 && firstMember
              ? remainingPercent(firstMember.window)
              : window.remainingPercent;

          return (
            <div key={`${window.kind}:${window.id}`} className="space-y-1.5">
              <div className="flex items-baseline justify-between gap-2 text-xs">
                <span className="truncate text-muted-foreground">{windowTitle}</span>
                <span className="flex shrink-0 items-baseline gap-2 tabular-nums">
                  <span data-silan-settings-mono="" className="font-medium text-foreground">
                    {gt("{remaining}% left", { remaining })}
                  </span>
                  {resetsIn ? (
                    <span className="text-2xs text-muted-foreground">{resetsIn}</span>
                  ) : null}
                </span>
              </div>
              <div className="relative h-2 w-full rounded-full bg-foreground/10">
                {remaining > 0 ? (
                  <div
                    className="absolute inset-y-0 left-0 rounded-full"
                    style={{
                      width: `${Math.min(100, Math.max(0, remaining))}%`,
                      backgroundColor: color,
                    }}
                  />
                ) : null}
                {timeLeft !== null ? (
                  <span
                    aria-hidden="true"
                    className="absolute -inset-y-0.5 w-0.5 -translate-x-1/2 rounded-full bg-foreground/80"
                    style={{ left: `clamp(3px, ${timeLeft}%, calc(100% - 3px))` }}
                  />
                ) : null}
              </div>
            </div>
          );
        })}
      </div>

      {pool.accounts.map((account) =>
        account.redeem && account.limits.resetCredits ? (
          <ResetCredits
            key={account.key}
            environmentId={account.redeem.environmentId}
            input={account.redeem.input}
            credits={account.limits.resetCredits}
            now={now}
          />
        ) : null,
      )}
    </div>
  );
}

function UsageLimitHubsSection({
  environmentId,
  environmentLabel,
  sources,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly sources: UnifiedSettings["usageLimitSources"];
  readonly readOnly: boolean;
}) {
  const gt = useGT();
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<{ readonly id: string; readonly label: string } | null>(
    null,
  );
  const entries = Object.entries(sources);

  return (
    <div className="px-4 py-3">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <div className="text-xs font-medium text-foreground">
            <T>Quota aggregation hubs (CLI Proxy)</T>
          </div>
          <p className="text-xs text-muted-foreground">
            <T>Connect an external CLI Proxy hub to track pooled subscription accounts.</T>
          </p>
        </div>
        {!readOnly ? (
          <Button size="xs" variant="outline" onClick={() => setAdding(true)}>
            <PlusIcon className="size-3" aria-hidden />
            <T>Add hub</T>
          </Button>
        ) : null}
      </div>

      {entries.length > 0 ? (
        <div className="mt-3 divide-y divide-border/60 rounded-lg bg-silan-mist">
          {entries.map(([id, source]) => {
            const label = source.label?.trim() || source.url;
            return (
              <div key={id} className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
                <div className="min-w-0">
                  <div className="truncate font-medium text-foreground">{label}</div>
                  <div className="truncate text-2xs text-muted-foreground">
                    {source.enabled
                      ? CLI_PROXY_NAME
                      : gt("{name} · Disabled", { name: CLI_PROXY_NAME })}
                    {label !== source.url ? ` · ${source.url}` : ""}
                  </div>
                </div>
                {!readOnly ? (
                  <Button size="xs" variant="ghost" onClick={() => setRemoving({ id, label })}>
                    <T>Remove</T>
                  </Button>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : (
        <p className="mt-2 text-xs text-muted-foreground">
          <T>No quota hubs configured.</T>
        </p>
      )}

      {adding && !readOnly ? (
        <AddUsageLimitSourceDialog
          open
          onOpenChange={setAdding}
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          sources={sources}
        />
      ) : null}

      <AlertDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>
                Remove <Var>{removing?.label ?? ""}</Var>?
              </T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                The hub's management key is deleted from this server. Its accounts leave the
                subscription quotas view; the hub itself is untouched.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                if (removing) {
                  void updateSettings({ usageLimitSources: { [removing.id]: null } });
                }
                setRemoving(null);
              }}
            >
              <T>Remove hub</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}
