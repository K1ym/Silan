import type { SilanMemoryId } from "@t3tools/contracts/silan/domain";
import type { SilanAgendaItem } from "@t3tools/contracts/silan/temporal";
import { T, useGT, useLocale } from "gt-react";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";

import { Button } from "../../../components/ui/button";
import {
  buildMonthCalendarGrid,
  buildShortCalendarTitle,
  indexAgendaItemsByDate,
  isAgendaItemOverdue,
  toLocalDateKey,
  type SnoozePreset,
} from "./silanInProgress.logic";
import { formatDayHeading, formatMonthTitle } from "./silanInProgressFormat";
import { SilanInProgressRow } from "./SilanInProgressRow";

export interface SilanInProgressCalendarProps {
  readonly items: ReadonlyArray<SilanAgendaItem>;
  readonly undatedItems: ReadonlyArray<SilanAgendaItem>;
  readonly now: Date;
  readonly viewYear: number;
  readonly viewMonthIndex: number;
  readonly selectedDayKey: string;
  readonly selectedId: SilanMemoryId | null;
  readonly inlineDateEditId: SilanMemoryId | null;
  readonly hideSpaceLabel: boolean;
  readonly canMutate: boolean;
  readonly busy: boolean;
  readonly onPrevMonth: () => void;
  readonly onNextMonth: () => void;
  readonly onJumpToday: () => void;
  readonly onSelectDay: (dateKey: string) => void;
  readonly onSelectItem: (memoryId: SilanMemoryId) => void;
  readonly onComplete: (item: SilanAgendaItem) => void;
  readonly onReopen: (item: SilanAgendaItem) => void;
  readonly onSnooze: (item: SilanAgendaItem, preset: SnoozePreset) => void;
  readonly onUnsnooze: (item: SilanAgendaItem) => void;
  readonly onCancel: (item: SilanAgendaItem) => void;
  readonly onMuteReminder: (item: SilanAgendaItem) => void;
  readonly onOpenInlineDate: (memoryId: SilanMemoryId) => void;
  readonly onCloseInlineDate: () => void;
  readonly onSaveInlineDate: (item: SilanAgendaItem, dateKey: string, nextStep: string) => void;
}

export function SilanInProgressCalendar({
  items,
  undatedItems,
  now,
  viewYear,
  viewMonthIndex,
  selectedDayKey,
  selectedId,
  inlineDateEditId,
  hideSpaceLabel,
  canMutate,
  busy,
  onPrevMonth,
  onNextMonth,
  onJumpToday,
  onSelectDay,
  onSelectItem,
  onComplete,
  onReopen,
  onSnooze,
  onUnsnooze,
  onCancel,
  onMuteReminder,
  onOpenInlineDate,
  onCloseInlineDate,
  onSaveInlineDate,
}: SilanInProgressCalendarProps) {
  const gt = useGT();
  const locale = useLocale();
  const todayKey = toLocalDateKey(now);
  const cells = buildMonthCalendarGrid(viewYear, viewMonthIndex, todayKey);
  const byDate = indexAgendaItemsByDate(items);
  const selectedDayItems = byDate.get(selectedDayKey) ?? [];

  const weekdays = [
    gt("Mon", { $context: "silan calendar weekday short" }),
    gt("Tue", { $context: "silan calendar weekday short" }),
    gt("Wed", { $context: "silan calendar weekday short" }),
    gt("Thu", { $context: "silan calendar weekday short" }),
    gt("Fri", { $context: "silan calendar weekday short" }),
    gt("Sat", { $context: "silan calendar weekday short" }),
    gt("Sun", { $context: "silan calendar weekday short" }),
  ];

  return (
    <div>
      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-1.5">
          <span
            data-silan-display=""
            className="text-base font-medium tracking-tight text-foreground tabular-nums"
          >
            {formatMonthTitle(viewYear, viewMonthIndex, locale)}
          </span>
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-xs"
            aria-label={gt("Previous month", { $context: "silan calendar nav" })}
            onClick={onPrevMonth}
          >
            <ChevronLeftIcon aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-xs"
            aria-label={gt("Next month", { $context: "silan calendar nav" })}
            onClick={onNextMonth}
          >
            <ChevronRightIcon aria-hidden="true" />
          </Button>
        </div>

        <Button type="button" variant="ghost-muted" size="compact" onClick={onJumpToday}>
          <T context="silan calendar jump today">Today</T>
        </Button>
      </div>

      <div data-silan-cal-grid="">
        {weekdays.map((dayLabel) => (
          <div key={dayLabel} data-silan-cal-dow="">
            {dayLabel}
          </div>
        ))}
        {cells.map((cell) => {
          const dayItems = byDate.get(cell.dateKey) ?? [];
          const isSelected = cell.dateKey === selectedDayKey;
          return (
            <button
              key={cell.dateKey}
              type="button"
              data-silan-cal-cell=""
              data-cal-day={cell.dateKey}
              data-muted={!cell.inCurrentMonth ? "true" : undefined}
              data-today={cell.isToday ? "true" : undefined}
              data-selected={isSelected ? "true" : undefined}
              aria-pressed={isSelected}
              onClick={() => onSelectDay(cell.dateKey)}
            >
              <div className="flex items-center justify-between">
                <span data-silan-cal-num="">{cell.day}</span>
              </div>
              {dayItems.length > 0 ? (
                <div data-silan-cal-ev-list="">
                  {dayItems.slice(0, 2).map((item) => {
                    const overdue =
                      isAgendaItemOverdue(item.temporal, now) ||
                      item.temporal.reminderState === "fired";
                    const commemorative = item.entry.kind === "commemorative";
                    const dotTone = overdue ? "ochre" : commemorative ? "commemorative" : "";
                    return (
                      <div
                        key={item.entry.id}
                        data-silan-cal-ev=""
                        data-overdue={overdue ? "true" : undefined}
                      >
                        <span data-silan-cal-dot={dotTone} />
                        <span data-silan-cal-ev-text="">
                          {buildShortCalendarTitle(item.entry.summary)}
                        </span>
                      </div>
                    );
                  })}
                  {dayItems.length > 2 ? (
                    <div className="px-1 text-2xs text-muted-foreground tabular-nums">
                      {`+${dayItems.length - 2}`}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </button>
          );
        })}
      </div>

      <div className="mt-2.5 flex flex-wrap items-center gap-3.5 text-2xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.25">
          <span data-silan-cal-dot="" />
          <span>
            <T context="silan calendar legend">Event / due</T>
          </span>
        </span>
        <span className="inline-flex items-center gap-1.25">
          <span data-silan-cal-dot="ochre" />
          <span>
            <T context="silan calendar legend">Overdue / reminder</T>
          </span>
        </span>
        <span className="inline-flex items-center gap-1.25">
          <span data-silan-cal-dot="commemorative" />
          <span>
            <T context="silan calendar legend">Commemorative</T>
          </span>
        </span>
      </div>

      {/* Narrow-screen day detail list below the calendar (desktop shows right side paper) */}
      <div className="mt-4.5 border-t border-border pt-3.5 lg:hidden">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 className="text-xs font-medium text-primary tabular-nums">
            {gt("{date} schedule", {
              date: formatDayHeading(selectedDayKey, locale),
              $context: "silan calendar selected day heading",
            })}
          </h2>
        </div>
        {selectedDayItems.length > 0 ? (
          <div className="flex flex-col gap-0.5">
            {selectedDayItems.map((item) => (
              <SilanInProgressRow
                key={item.entry.id}
                item={item}
                now={now}
                hideSpaceLabel={hideSpaceLabel}
                selected={selectedId === item.entry.id}
                inlineDateOpen={inlineDateEditId === item.entry.id}
                canMutate={canMutate}
                busy={busy}
                onSelect={onSelectItem}
                onComplete={onComplete}
                onReopen={onReopen}
                onSnooze={onSnooze}
                onUnsnooze={onUnsnooze}
                onCancel={onCancel}
                onMuteReminder={onMuteReminder}
                onOpenInlineDate={onOpenInlineDate}
                onCloseInlineDate={onCloseInlineDate}
                onSaveInlineDate={onSaveInlineDate}
              />
            ))}
          </div>
        ) : (
          <p className="py-2 text-xs text-muted-foreground">
            <T context="silan calendar day empty">Nothing scheduled for this day.</T>
          </p>
        )}
      </div>

      {undatedItems.length > 0 ? (
        <section className="mt-6">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="text-xs font-medium text-muted-foreground tabular-nums">
              {gt("No fixed date · {count}", {
                count: undatedItems.length,
                $context: "silan temporal undated group heading",
              })}
            </h2>
          </div>
          <div className="flex flex-col gap-0.5">
            {undatedItems.map((item) => (
              <SilanInProgressRow
                key={item.entry.id}
                item={item}
                now={now}
                hideSpaceLabel={hideSpaceLabel}
                selected={selectedId === item.entry.id}
                inlineDateOpen={inlineDateEditId === item.entry.id}
                canMutate={canMutate}
                busy={busy}
                onSelect={onSelectItem}
                onComplete={onComplete}
                onReopen={onReopen}
                onSnooze={onSnooze}
                onUnsnooze={onUnsnooze}
                onCancel={onCancel}
                onMuteReminder={onMuteReminder}
                onOpenInlineDate={onOpenInlineDate}
                onCloseInlineDate={onCloseInlineDate}
                onSaveInlineDate={onSaveInlineDate}
              />
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
