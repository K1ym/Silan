import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT, useLocale } from "gt-react";
import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import { providerClients } from "../../components/settings/providerDriverMeta";
import { useSettingsScope } from "../../components/settings/SettingsScopeContext";
import {
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "../../components/settings/settingsLayout";
import { useSearchableSetting } from "../../components/settings/settingsSearch";
import { Button } from "../../components/ui/button";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { silan } from "../../state/silan";
import {
  aggregateSilanSevenDayUsage,
  computeBarHeightPx,
  enumerateLastSevenLocalDays,
  formatSilanCacheHitRate,
  formatSilanCompactTokens,
  formatSilanCostUsd,
  type SilanUsageSample,
} from "./silanUsage.logic";
import "./silanSettings.css";

const MAX_INSPECTED_CONVERSATIONS = 12;

const silanUsageSamplesAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (
      get,
    ): {
      readonly loading: boolean;
      readonly samples: ReadonlyArray<SilanUsageSample>;
    } => {
      const readiness = get(silan.readinessAtom(environmentId));
      if (readiness.status !== "ready") {
        return { loading: readiness.status === "loading", samples: [] };
      }

      const listResult = get(silan.listAtom(environmentId));
      const state = get(silan.stateAtom(environmentId));
      const botRosterResult = get(silan.botRosterAtom(environmentId));
      const botsById = new Map(
        AsyncResult.isSuccess(botRosterResult)
          ? botRosterResult.value.bots.map((bot) => [bot.id, bot] as const)
          : [],
      );

      const samples: SilanUsageSample[] = [];
      let waitingDetails = listResult.waiting && state.conversations.length === 0;
      const recentConversations = state.conversations.slice(0, MAX_INSPECTED_CONVERSATIONS);

      for (const conversation of recentConversations) {
        const detailLoad = get(silan.detailAtom(environmentId, conversation.id));
        if (detailLoad.waiting) waitingDetails = true;
        const detail = state.details.get(conversation.id);
        const runs = get(silan.runs(environmentId)(conversation.id));

        for (const message of detail?.messages ?? []) {
          const run = runs.get(message.id);
          if (!run?.usage) continue;
          samples.push({
            actorId: "silan-self",
            actorLabel: "",
            actorSubtitle: "",
            isSilanSelf: true,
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
            samples.push({
              actorId: bot ? `bot:${bot.id}` : `runner:${delegation.instanceId}`,
              actorLabel: bot ? bot.name : runnerName,
              actorSubtitle: `${runnerName} · ${delegation.actualModel ?? delegation.model}`,
              isSilanSelf: false,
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

      return { loading: waitingDetails && samples.length === 0, samples };
    },
  ),
);

function parseLocalDayKey(dayKey: string): Date {
  const [year, month, day] = dayKey.split("-").map(Number);
  return new Date(year ?? 2026, (month ?? 1) - 1, day ?? 1);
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
            : gt("Connect an environment to view usage.")}
        </p>
      </SettingsPageContainer>
    );
  }

  return (
    <SettingsPageContainer>
      <EnvironmentSilanUsageSettings
        key={environment.environmentId}
        environmentId={environment.environmentId}
      />
    </SettingsPageContainer>
  );
}

function EnvironmentSilanUsageSettings({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const locale = useLocale();
  const setting = useSearchableSetting();
  const settings = useEnvironmentSettings(environmentId);
  const { loading, samples } = useAtomValue(silanUsageSamplesAtom(environmentId));

  const [dayKeys] = useState(() => enumerateLastSevenLocalDays(new Date()));
  const [selectedDayIndex, setSelectedDayIndex] = useState(6);
  const barsContainerRef = useRef<HTMLDivElement>(null);
  const scrubbingPointerIdRef = useRef<number | null>(null);

  const summary = aggregateSilanSevenDayUsage(samples, dayKeys);
  const activeDay = summary.days[selectedDayIndex] ?? summary.days[summary.days.length - 1]!;

  const weekdayFormatter = new Intl.DateTimeFormat(locale, { weekday: "short" });
  const monthDayFormatter = new Intl.DateTimeFormat(locale, {
    month: "numeric",
    day: "numeric",
    weekday: "short",
  });

  const silanModelLabel = settings.silanModel
    ? settings.silanModel.model
    : settings.textGenerationModelSelection.model;

  const updateIndexFromClientX = (clientX: number) => {
    const container = barsContainerRef.current;
    if (!container) return;
    const bounds = container.getBoundingClientRect();
    if (bounds.width <= 0) return;
    const ratio = Math.min(0.999, Math.max(0, (clientX - bounds.left) / bounds.width));
    const nextIndex = Math.floor(ratio * summary.days.length);
    if (nextIndex !== selectedDayIndex) {
      setSelectedDayIndex(nextIndex);
    }
  };

  const handleBarsPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    scrubbingPointerIdRef.current = event.pointerId;
    event.currentTarget.setPointerCapture(event.pointerId);
    updateIndexFromClientX(event.clientX);
  };

  const handleBarsPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (scrubbingPointerIdRef.current === null && event.pointerType !== "mouse") return;
    updateIndexFromClientX(event.clientX);
  };

  const handleBarsPointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    if (scrubbingPointerIdRef.current === event.pointerId) {
      scrubbingPointerIdRef.current = null;
    }
  };

  const handleBarKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      const prev = Math.max(0, index - 1);
      setSelectedDayIndex(prev);
      barsContainerRef.current
        ?.querySelectorAll<HTMLButtonElement>("[data-silan-day-button]")
        .item(prev)
        ?.focus();
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      const next = Math.min(summary.days.length - 1, index + 1);
      setSelectedDayIndex(next);
      barsContainerRef.current
        ?.querySelectorAll<HTMLButtonElement>("[data-silan-day-button]")
        .item(next)
        ?.focus();
    }
  };

  const activeDayDateLabel = monthDayFormatter.format(parseLocalDayKey(activeDay.dayKey));

  return (
    <>
      <SettingsSection
        id={setting("silan-usage").id}
        title={gt("7-day usage (unreported providers are never counted as 0)")}
        headerAction={
          <span className="text-xs text-muted-foreground">
            <T>Scrub bars to inspect daily breakdown</T>
          </span>
        }
      >
        <div className="px-4 py-4">
          {loading ? (
            <p className="py-2 text-xs text-muted-foreground">
              <T>Loading recent conversations and runs…</T>
            </p>
          ) : null}

          {/* Big summary figures (--font-silan-display per parts-spec.md section 2) */}
          <div className="flex flex-wrap items-baseline gap-x-10 gap-y-3">
            <div>
              <div
                data-silan-settings-display=""
                className="text-xl leading-7 font-medium text-foreground tabular-nums"
              >
                {formatSilanCostUsd(summary.totalCostUsd)}
              </div>
              <div className="text-xs text-muted-foreground">
                <T>7-day estimate</T>
              </div>
            </div>

            <div>
              <div
                data-silan-settings-display=""
                className="text-xl leading-7 font-medium text-foreground tabular-nums"
              >
                {summary.totalRuns === 0 ? "–" : formatSilanCompactTokens(summary.totalTokens)}
              </div>
              <div className="text-xs text-muted-foreground">
                <T>Total tokens</T>
              </div>
            </div>

            <div>
              <div
                data-silan-settings-display=""
                className="text-xl leading-7 font-medium text-foreground tabular-nums"
              >
                {formatSilanCacheHitRate(summary.cacheHitRate)}
              </div>
              <div className="text-xs text-muted-foreground">
                <T>Cache hit rate</T>
              </div>
            </div>
          </div>

          {/* Single-line daily readout bar */}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-background px-3 py-1.5 text-xs text-muted-foreground ring-1 ring-inset ring-border">
            <span>
              <strong className="font-medium text-primary">{activeDayDateLabel}</strong>
              {" · "}
              {gt("Day estimate {cost}", { cost: formatSilanCostUsd(activeDay.costUsd) })}
            </span>
            <span className="tabular-nums">
              {activeDay.runCount === 0
                ? gt("No recorded runs")
                : gt("{tokens} tokens · Cache {cache}", {
                    tokens: formatSilanCompactTokens(activeDay.totalTokens),
                    cache: formatSilanCacheHitRate(activeDay.cacheHitRate),
                  })}
            </span>
          </div>

          {/* 7-day scrubbable mini bar chart (parts-spec.md section 6) */}
          <div
            ref={barsContainerRef}
            role="group"
            aria-label={gt("7-day usage trend")}
            onPointerDown={handleBarsPointerDown}
            onPointerMove={handleBarsPointerMove}
            onPointerUp={handleBarsPointerEnd}
            onPointerCancel={handleBarsPointerEnd}
            className="mt-2 grid h-18 grid-cols-7 items-end gap-2.5 border-b border-border px-1 pt-1 pb-2.5 select-none"
          >
            {summary.days.map((bucket, index) => {
              const isToday = index === summary.days.length - 1;
              const isSelected = index === selectedDayIndex;
              const barHeight = computeBarHeightPx(bucket, summary.days);
              const dayLabel = isToday
                ? gt("Today")
                : weekdayFormatter.format(parseLocalDayKey(bucket.dayKey));

              return (
                <button
                  key={bucket.dayKey}
                  type="button"
                  data-silan-day-button=""
                  aria-pressed={isSelected}
                  aria-label={`${dayLabel}: ${formatSilanCostUsd(bucket.costUsd)}, ${formatSilanCompactTokens(bucket.totalTokens)}`}
                  onFocus={() => setSelectedDayIndex(index)}
                  onKeyDown={(event) => handleBarKeyDown(event, index)}
                  onClick={() => setSelectedDayIndex(index)}
                  className="flex h-full cursor-pointer flex-col items-center justify-end gap-1.5 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <span
                    data-silan-usage-bar=""
                    data-active={isSelected ? "true" : undefined}
                    style={{ height: `${barHeight}px` }}
                    className="w-full max-w-11 transition-colors"
                  />
                  <span
                    data-silan-settings-mono=""
                    className={cn(
                      "text-2xs",
                      isSelected ? "text-primary" : "text-muted-foreground",
                    )}
                  >
                    {dayLabel}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Per-actor rows (Silan + Bots) */}
          <div className="divide-y divide-border/60 pt-1">
            {summary.actors.length === 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs">
                <div>
                  <div className="text-sm text-foreground">
                    <T>Silan (chat & dispatch)</T>
                  </div>
                  <div className="text-xs text-muted-foreground">{silanModelLabel}</div>
                </div>
                <span
                  data-silan-settings-mono=""
                  className="text-xs text-muted-foreground tabular-nums"
                >
                  –
                </span>
              </div>
            ) : (
              summary.actors.map((actor) => (
                <div
                  key={actor.actorId}
                  className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-sm text-foreground">
                      {actor.isSilanSelf ? gt("Silan (chat & dispatch)") : actor.actorLabel}
                    </div>
                    <div className="truncate text-xs text-muted-foreground">
                      {actor.isSilanSelf
                        ? gt("{model} · {runs} replies", {
                            model: silanModelLabel,
                            runs: actor.runCount,
                          })
                        : gt("{subtitle} · {runs} tasks", {
                            subtitle: actor.actorSubtitle,
                            runs: actor.runCount,
                          })}
                    </div>
                  </div>
                  <div className="flex items-center gap-4 tabular-nums">
                    <span className="text-muted-foreground">
                      {formatSilanCompactTokens(actor.totalTokens)}
                    </span>
                    <span data-silan-settings-mono="" className="text-xs text-foreground">
                      {formatSilanCostUsd(actor.costUsd)}
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </SettingsSection>

      <SettingsSection title={gt("Coding provider transcripts")}>
        <SettingsRow
          title={gt("Provider session ledger")}
          description={gt(
            "Inspect full multi-day token, cache, and model pricing breakdowns across local coding CLIs.",
          )}
          control={
            <Button size="sm" variant="outline" render={<Link to="/usage" />}>
              <T>Open ledger</T>
            </Button>
          }
        />
      </SettingsSection>
    </>
  );
}
