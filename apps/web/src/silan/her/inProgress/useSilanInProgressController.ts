// @effect-diagnostics globalDate:off -- Agenda grouping, calendar month navigation, and default dates follow the user's local calendar.
import { useAtomValue } from "@effect/atom-react";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import type { SilanConversationId, SilanMemoryId } from "@t3tools/contracts/silan/domain";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import {
  SILAN_TEMPORAL_UNDO_WINDOW_MS,
  type SilanAgendaItem,
  type SilanListAgendaInput,
  type SilanMemoryTemporalAction,
  type SilanMemoryTemporalInput,
  type SilanMemoryTimeStatus,
} from "@t3tools/contracts/silan/temporal";
import { useGT, useLocale } from "gt-react";
import { useEffect, useState } from "react";

import { showSilanUndoToast } from "../../../components/silan/silanUndoToast";
import { randomUUID } from "../../../lib/utils";
import { useEnvironmentQuery } from "../../../state/query";
import { useAtomCommand } from "../../../state/use-atom-command";
import { matchesMemoryFocus, type SilanHerScopeFilter, type SilanHerTab } from "../silanHer.logic";
import {
  buildAllDayDateIso,
  buildDefaultReminderIso,
  filterAgendaItemsByScope,
  groupAgendaItems,
  indexAgendaItemsByDate,
  resolveAgendaItemDateKey,
  resolveLocalTimeZone,
  toLocalDateKey,
  toTemporalInputSnapshot,
  type SnoozePreset,
} from "./silanInProgress.logic";
import {
  formatDayHeading,
  formatShortTimestamp,
  formatSnoozePresetLabel,
} from "./silanInProgressFormat";
import type { SilanHerInProgressTabProps, SilanInProgressViewMode } from "./SilanHerInProgressTab";
import type { SilanInProgressDetailPanelProps } from "./SilanInProgressDetailPanel";
import {
  downloadAgendaIcsFile,
  exportAgendaIcsRpcCommand,
  mutateMemoryTemporalRpcCommand,
  setMemoryTemporalRpcCommand,
  silanAgendaQueryAtom,
} from "./silanTemporalQueries";

const AGENDA_QUERY_PARAMS: SilanListAgendaInput = {
  statuses: ["todo", "in_progress", "done", "cancelled"],
  includeUndated: true,
  limit: 200,
};
const AGENDA_QUERY_KEY = JSON.stringify(AGENDA_QUERY_PARAMS);

function trimToastSummary(summary: string): string {
  const trimmed = summary.trim();
  return trimmed.length > 20 ? `${trimmed.slice(0, 19)}…` : trimmed;
}

export function useSilanInProgressController(input: {
  readonly environmentId: EnvironmentId;
  readonly activeTab: SilanHerTab;
  readonly scopeFilter: SilanHerScopeFilter;
  readonly spaces: ReadonlyArray<SilanSpaceEntry>;
  readonly globalLabel: string;
  readonly conversationTitles: ReadonlyMap<SilanConversationId, string>;
  readonly focus: string | undefined;
  readonly onSelectScope: (scope: SilanHerScopeFilter) => void;
  readonly onOpenTopic: (conversationId: SilanConversationId) => void;
}): {
  readonly activeCount: number;
  readonly hasAttention: boolean;
  readonly tabProps: SilanHerInProgressTabProps;
  readonly detailPanelProps: SilanInProgressDetailPanelProps | null;
} {
  const gt = useGT();
  const locale = useLocale();
  const [now, setNow] = useState(() => new Date());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to local minute boundaries so overdue and Today labels stay current
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      const current = new Date();
      setNow(current);
      const msToNextMinute = 60_000 - (current.getSeconds() * 1_000 + current.getMilliseconds());
      timer = setTimeout(schedule, Math.max(1_000, msToNextMinute));
    };
    const start = new Date();
    const initialDelay = 60_000 - (start.getSeconds() * 1_000 + start.getMilliseconds());
    timer = setTimeout(schedule, Math.max(1_000, initialDelay));
    return () => {
      if (timer !== undefined) clearTimeout(timer);
    };
  }, []);
  const todayKey = toLocalDateKey(now);

  const canMutate = useAtomValue(
    mutateMemoryTemporalRpcCommand.permissionAtom(input.environmentId),
  );
  const canSetTemporal = useAtomValue(
    setMemoryTemporalRpcCommand.permissionAtom(input.environmentId),
  );
  const canExportIcs = useAtomValue(exportAgendaIcsRpcCommand.permissionAtom(input.environmentId));
  const canEdit = canMutate && canSetTemporal;

  const agendaQuery = useEnvironmentQuery(
    silanAgendaQueryAtom({
      environmentId: input.environmentId,
      input: {
        environmentId: input.environmentId,
        filterKey: AGENDA_QUERY_KEY,
        params: AGENDA_QUERY_PARAMS,
      },
    }),
  );

  const mutateTemporalCmd = useAtomCommand(mutateMemoryTemporalRpcCommand, {
    reportFailure: false,
  });
  const setTemporalCmd = useAtomCommand(setMemoryTemporalRpcCommand, { reportFailure: false });
  const exportIcsCmd = useAtomCommand(exportAgendaIcsRpcCommand, { reportFailure: false });

  const [viewMode, setViewMode] = useState<SilanInProgressViewMode>("list");
  const [selectedId, setSelectedId] = useState<SilanMemoryId | null>(null);
  const [inlineDateEditId, setInlineDateEditId] = useState<SilanMemoryId | null>(null);
  const [showFinishedFold, setShowFinishedFold] = useState(false);
  const [viewYear, setViewYear] = useState(() => now.getFullYear());
  const [viewMonthIndex, setViewMonthIndex] = useState(() => now.getMonth());
  const [selectedDayKey, setSelectedDayKey] = useState(() => todayKey);
  const [busy, setBusy] = useState(false);
  const [exportingIcs, setExportingIcs] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const allItems = agendaQuery.data?.items ?? [];
  const allGrouped = groupAgendaItems(allItems, now);
  const filteredItems = filterAgendaItemsByScope(allItems, input.scopeFilter);
  const grouped = groupAgendaItems(filteredItems, now);

  const focusedFromUrl =
    input.focus !== undefined
      ? (allItems.find((item) => matchesMemoryFocus(input.focus, item.entry.id))?.entry.id ?? null)
      : null;
  const effectiveSelectedId = selectedId ?? focusedFromUrl;
  const selectedItem =
    effectiveSelectedId !== null
      ? (allItems.find((item) => item.entry.id === effectiveSelectedId) ?? null)
      : null;

  const byDate = indexAgendaItemsByDate(filteredItems);
  const selectedDayItems = byDate.get(selectedDayKey) ?? [];

  const runTemporalMutation = async (
    item: SilanAgendaItem,
    change: SilanMemoryTemporalAction,
    buildSuccessMessage: (resultItem: SilanAgendaItem) => string,
    errorFallback: string,
  ) => {
    if (!canMutate || busy) return;
    setBusy(true);
    setActionError(null);
    const res = await mutateTemporalCmd({
      environmentId: input.environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        memoryId: item.entry.id,
        change,
      },
    });
    setBusy(false);
    if (res._tag === "Failure") {
      setActionError(errorFallback);
      return;
    }
    agendaQuery.refresh();
    const { item: updatedItem, undo } = res.value;
    showSilanUndoToast({
      message: buildSuccessMessage(updatedItem),
      durationMs: SILAN_TEMPORAL_UNDO_WINDOW_MS,
      ...(undo
        ? {
            onUndo: async () => {
              const undoRes = await mutateTemporalCmd({
                environmentId: input.environmentId,
                input: {
                  commandId: CommandId.make(randomUUID()),
                  memoryId: item.entry.id,
                  change: { action: "undo", undoId: undo.undoId },
                },
              });
              if (undoRes._tag === "Failure") {
                throw new Error(gt("The 5-second undo window has expired."));
              }
              agendaQuery.refresh();
            },
          }
        : {}),
    });
  };

  const handleComplete = (item: SilanAgendaItem) => {
    const prevOccurrence = item.temporal.occurrenceIndex;
    void runTemporalMutation(
      item,
      { action: "complete" },
      (updated) => {
        if (updated.temporal.occurrenceIndex > prevOccurrence) {
          const nextKey = resolveAgendaItemDateKey(updated.temporal);
          return nextKey
            ? gt("Completed this occurrence. Next: {date}", {
                date: formatDayHeading(nextKey, locale),
                $context: "silan temporal complete recurring toast",
              })
            : gt("Completed this occurrence", {
                $context: "silan temporal complete recurring toast",
              });
        }
        return gt("Completed “{summary}”. Kept in About you.", {
          summary: trimToastSummary(item.entry.summary),
          $context: "silan temporal complete toast",
        });
      },
      gt("Could not mark this item done. Try again.", { $context: "silan temporal error" }),
    );
  };

  const handleReopen = (item: SilanAgendaItem) => {
    void runTemporalMutation(
      item,
      { action: "reopen" },
      () =>
        gt("Reopened “{summary}”", {
          summary: trimToastSummary(item.entry.summary),
          $context: "silan temporal reopen toast",
        }),
      gt("Could not reopen this item. Try again.", { $context: "silan temporal error" }),
    );
  };

  const handleSnooze = (item: SilanAgendaItem, preset: SnoozePreset) => {
    void runTemporalMutation(
      item,
      { action: "snooze", until: preset.untilIso },
      () =>
        gt("Snoozed until {target}", {
          target: `${formatSnoozePresetLabel(preset, gt)} (${formatShortTimestamp(preset.untilIso, now, locale, gt)})`,
          $context: "silan temporal snooze toast",
        }),
      gt("Could not snooze this reminder. Try again.", { $context: "silan temporal error" }),
    );
  };

  const handleUnsnooze = (item: SilanAgendaItem) => {
    void runTemporalMutation(
      item,
      { action: "unsnooze" },
      () => gt("Snooze cleared", { $context: "silan temporal unsnooze toast" }),
      gt("Could not clear snooze. Try again.", { $context: "silan temporal error" }),
    );
  };

  const handleCancel = (item: SilanAgendaItem) => {
    void runTemporalMutation(
      item,
      { action: "cancel" },
      () =>
        gt("Cancelled “{summary}”. Reopen anytime below.", {
          summary: trimToastSummary(item.entry.summary),
          $context: "silan temporal cancel toast",
        }),
      gt("Could not cancel this item. Try again.", { $context: "silan temporal error" }),
    );
  };

  const handleMuteReminder = (item: SilanAgendaItem) => {
    void runTemporalMutation(
      item,
      { action: "muteReminder" },
      () => gt("Reminder turned off", { $context: "silan temporal mute toast" }),
      gt("Could not turn off reminder. Try again.", { $context: "silan temporal error" }),
    );
  };

  const handleEnableReminder = (item: SilanAgendaItem) => {
    const remindAt = buildDefaultReminderIso(resolveAgendaItemDateKey(item.temporal), now);
    void runTemporalMutation(
      item,
      { action: "setReminder", remindAt },
      () =>
        gt("Reminder set for {time}", {
          time: formatShortTimestamp(remindAt, now, locale, gt),
          $context: "silan temporal set reminder toast",
        }),
      gt("Could not set reminder. Try again.", { $context: "silan temporal error" }),
    );
  };

  const runSetTemporal = async (
    item: SilanAgendaItem,
    patch: SilanMemoryTemporalInput,
    successMessage: string,
    errorFallback: string,
  ) => {
    if (!canSetTemporal || busy) return;
    const previousSnapshot = toTemporalInputSnapshot(item.temporal);
    setBusy(true);
    setActionError(null);
    const res = await setTemporalCmd({
      environmentId: input.environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        memoryId: item.entry.id,
        temporal: patch,
      },
    });
    setBusy(false);
    if (res._tag === "Failure") {
      setActionError(errorFallback);
      return;
    }
    agendaQuery.refresh();
    showSilanUndoToast({
      message: successMessage,
      durationMs: SILAN_TEMPORAL_UNDO_WINDOW_MS,
      onUndo: async () => {
        const undoRes = await setTemporalCmd({
          environmentId: input.environmentId,
          input: {
            commandId: CommandId.make(randomUUID()),
            memoryId: item.entry.id,
            temporal: previousSnapshot,
          },
        });
        if (undoRes._tag === "Failure") {
          throw new Error(gt("Could not restore the previous schedule."));
        }
        agendaQuery.refresh();
      },
    });
  };

  const handleSaveInlineDate = (item: SilanAgendaItem, dateKey: string, nextStep: string) => {
    const dueAt = buildAllDayDateIso(dateKey);
    if (!dueAt) return;
    setInlineDateEditId(null);
    void runSetTemporal(
      item,
      {
        dueAt,
        allDay: true,
        timezone: resolveLocalTimeZone(),
        fuzzyWhen: null,
        nextStep: nextStep.length > 0 ? nextStep : null,
      },
      gt("Date set to {date}", {
        date: formatDayHeading(dateKey, locale),
        $context: "silan temporal add date toast",
      }),
      gt("Could not save date. Try again.", { $context: "silan temporal error" }),
    );
  };

  const handleUpdateStatus = (item: SilanAgendaItem, status: SilanMemoryTimeStatus) => {
    if (status === item.temporal.timeStatus) return;
    if (status === "done") {
      handleComplete(item);
      return;
    }
    if (status === "cancelled") {
      handleCancel(item);
      return;
    }
    if (item.temporal.timeStatus === "done" || item.temporal.timeStatus === "cancelled") {
      handleReopen(item);
      return;
    }
    void runSetTemporal(
      item,
      { timeStatus: status },
      gt("Status updated", { $context: "silan temporal status toast" }),
      gt("Could not update status. Try again.", { $context: "silan temporal error" }),
    );
  };

  const handleUpdateDate = (item: SilanAgendaItem, dateKey: string | null) => {
    if (dateKey === null) {
      void runSetTemporal(
        item,
        { startAt: null, endAt: null, dueAt: null },
        gt("Date cleared. Moved to No fixed date.", {
          $context: "silan temporal clear date toast",
        }),
        gt("Could not clear date. Try again.", { $context: "silan temporal error" }),
      );
      return;
    }
    const iso = buildAllDayDateIso(dateKey);
    if (!iso) return;
    const patch: SilanMemoryTemporalInput =
      item.temporal.startAt !== null
        ? {
            startAt: iso,
            endAt: null,
            allDay: true,
            timezone: resolveLocalTimeZone(),
            fuzzyWhen: null,
          }
        : {
            dueAt: iso,
            allDay: true,
            timezone: resolveLocalTimeZone(),
            fuzzyWhen: null,
          };
    void runSetTemporal(
      item,
      patch,
      gt("Date updated to {date}", {
        date: formatDayHeading(dateKey, locale),
        $context: "silan temporal update date toast",
      }),
      gt("Could not update date. Try again.", { $context: "silan temporal error" }),
    );
  };

  const handleUpdateNextStep = (item: SilanAgendaItem, nextStep: string | null) => {
    void runSetTemporal(
      item,
      { nextStep },
      gt("Next step updated", { $context: "silan temporal next step toast" }),
      gt("Could not update next step. Try again.", { $context: "silan temporal error" }),
    );
  };

  const handleExportIcs = async () => {
    if (!canExportIcs || exportingIcs) return;
    setExportingIcs(true);
    setActionError(null);
    const spaceId = input.scopeFilter.kind === "space" ? input.scopeFilter.spaceId : undefined;
    const res = await exportIcsCmd({
      environmentId: input.environmentId,
      input: {
        ...(spaceId !== undefined ? { spaceId } : {}),
        statuses: ["todo", "in_progress"],
      },
    });
    setExportingIcs(false);
    if (res._tag === "Failure") {
      setActionError(
        gt("Could not export calendar. Check your connection and try again.", {
          $context: "silan temporal export error",
        }),
      );
      return;
    }
    const { ics, eventCount, excludedSensitiveCount } = res.value;
    if (eventCount === 0) {
      showSilanUndoToast({
        message:
          excludedSensitiveCount > 0
            ? gt("No exportable items ({count} private entries skipped).", {
                count: excludedSensitiveCount,
                $context: "silan temporal export empty toast",
              })
            : gt("No active items to export.", {
                $context: "silan temporal export empty toast",
              }),
      });
      return;
    }
    downloadAgendaIcsFile(ics, "silan-schedule.ics");
    showSilanUndoToast({
      message:
        excludedSensitiveCount > 0
          ? gt("Exported silan-schedule.ics ({count} items; {skipped} private skipped).", {
              count: eventCount,
              skipped: excludedSensitiveCount,
              $context: "silan temporal export success toast",
            })
          : gt("Exported silan-schedule.ics ({count} items).", {
              count: eventCount,
              $context: "silan temporal export success toast",
            }),
    });
  };

  const handlePrevMonth = () => {
    if (viewMonthIndex === 0) {
      setViewYear((y) => y - 1);
      setViewMonthIndex(11);
    } else {
      setViewMonthIndex((m) => m - 1);
    }
  };

  const handleNextMonth = () => {
    if (viewMonthIndex === 11) {
      setViewYear((y) => y + 1);
      setViewMonthIndex(0);
    } else {
      setViewMonthIndex((m) => m + 1);
    }
  };

  const handleJumpToday = () => {
    setViewYear(now.getFullYear());
    setViewMonthIndex(now.getMonth());
    setSelectedDayKey(todayKey);
    setSelectedId(null);
  };

  const handleSelectItem = (memoryId: SilanMemoryId) => {
    setSelectedId((prev) => (prev === memoryId ? null : memoryId));
  };

  const handleSelectDay = (dateKey: string) => {
    setSelectedDayKey(dateKey);
    setSelectedId(null);
  };

  const detailMode: "item" | "day" | null =
    input.activeTab !== "inProgress"
      ? null
      : selectedItem !== null
        ? "item"
        : viewMode === "calendar"
          ? "day"
          : null;

  return {
    activeCount: allGrouped.activeCount,
    hasAttention: allGrouped.overdueCount > 0 || allGrouped.firedCount > 0,
    tabProps: {
      viewMode,
      scopeFilter: input.scopeFilter,
      spaces: input.spaces,
      globalLabel: input.globalLabel,
      now,
      filteredItems,
      grouped,
      selectedId: selectedItem?.entry.id ?? null,
      inlineDateEditId,
      showFinishedFold,
      viewYear,
      viewMonthIndex,
      selectedDayKey,
      isInitialLoading: agendaQuery.isPending && agendaQuery.data === null,
      isInitialError: agendaQuery.error !== null && agendaQuery.data === null,
      actionError,
      canMutate: canEdit,
      canExportIcs,
      busy,
      exportingIcs,
      onChangeViewMode: (mode) => {
        setViewMode(mode);
        if (mode === "calendar") setSelectedId(null);
      },
      onSelectScope: input.onSelectScope,
      onExportIcs: () => void handleExportIcs(),
      onRetry: () => agendaQuery.refresh(),
      onToggleFinishedFold: () => setShowFinishedFold((prev) => !prev),
      onPrevMonth: handlePrevMonth,
      onNextMonth: handleNextMonth,
      onJumpToday: handleJumpToday,
      onSelectDay: handleSelectDay,
      onSelectItem: handleSelectItem,
      onComplete: handleComplete,
      onReopen: handleReopen,
      onSnooze: handleSnooze,
      onUnsnooze: handleUnsnooze,
      onCancel: handleCancel,
      onMuteReminder: handleMuteReminder,
      onOpenInlineDate: (id) => setInlineDateEditId(id),
      onCloseInlineDate: () => setInlineDateEditId(null),
      onSaveInlineDate: handleSaveInlineDate,
    },
    detailPanelProps:
      detailMode !== null
        ? {
            mode: detailMode,
            selectedItem,
            selectedDayKey,
            selectedDayItems,
            now,
            globalLabel: input.globalLabel,
            conversationTitles: input.conversationTitles,
            hideSpaceLabel: input.scopeFilter.kind === "space",
            inlineDateEditId,
            canMutate: canEdit,
            busy,
            onClose: () => setSelectedId(null),
            onSelectItem: handleSelectItem,
            onComplete: handleComplete,
            onReopen: handleReopen,
            onSnooze: handleSnooze,
            onUnsnooze: handleUnsnooze,
            onCancel: handleCancel,
            onMuteReminder: handleMuteReminder,
            onEnableReminder: handleEnableReminder,
            onUpdateStatus: handleUpdateStatus,
            onUpdateDate: handleUpdateDate,
            onUpdateNextStep: handleUpdateNextStep,
            onOpenInlineDate: (id) => setInlineDateEditId(id),
            onCloseInlineDate: () => setInlineDateEditId(null),
            onSaveInlineDate: handleSaveInlineDate,
            onOpenTopic: input.onOpenTopic,
          }
        : null,
  };
}
