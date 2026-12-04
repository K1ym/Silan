// @effect-diagnostics globalDate:off -- Display formatting converts timestamps into the user's local calendar and locale.
import type {
  SilanMemoryRecurrence,
  SilanMemoryTemporalFacet,
} from "@t3tools/contracts/silan/temporal";
import type { useGT } from "gt-react";

import {
  addLocalCalendarDays,
  parseLocalDateKey,
  resolveAgendaItemDateKey,
  toLocalDateKey,
  type SnoozePreset,
} from "./silanInProgress.logic";

type GtFn = ReturnType<typeof useGT>;

function formatTimeHHMM(date: Date, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

function formatMonthDay(date: Date, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
  }).format(date);
}

export function formatMonthDayWeekday(date: Date, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    weekday: "short",
  }).format(date);
}

export function formatMonthTitle(year: number, monthIndex: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "long",
  }).format(new Date(year, monthIndex, 1));
}

export function formatDayHeading(dateKey: string, locale: string): string {
  const parsed = parseLocalDateKey(dateKey);
  if (!parsed) return dateKey;
  return formatMonthDay(new Date(parsed.year, parsed.month - 1, parsed.day), locale);
}

function formatRelativeDateLabel(dateKey: string, now: Date, locale: string, gt: GtFn): string {
  const todayKey = toLocalDateKey(now);
  if (dateKey === todayKey) {
    return gt("Today", { $context: "silan temporal relative day" });
  }
  if (dateKey === toLocalDateKey(addLocalCalendarDays(now, 1))) {
    return gt("Tomorrow", { $context: "silan temporal relative day" });
  }
  if (dateKey === toLocalDateKey(addLocalCalendarDays(now, -1))) {
    return gt("Yesterday", { $context: "silan temporal relative day" });
  }
  return formatDayHeading(dateKey, locale);
}

export function formatTemporalWhenLabel(
  temporal: Pick<
    SilanMemoryTemporalFacet,
    "startAt" | "endAt" | "dueAt" | "allDay" | "timezone" | "fuzzyWhen"
  >,
  now: Date,
  locale: string,
  gt: GtFn,
): string | null {
  const dateKey = resolveAgendaItemDateKey(temporal);
  if (!dateKey) return temporal.fuzzyWhen;

  const dayLabel = formatRelativeDateLabel(dateKey, now, locale, gt);
  const isDueOnly = temporal.dueAt !== null && temporal.startAt === null;

  if (!temporal.allDay) {
    const raw = temporal.startAt ?? temporal.dueAt;
    const ms = raw ? Date.parse(raw) : Number.NaN;
    if (Number.isFinite(ms)) {
      const timeLabel = formatTimeHHMM(new Date(ms), locale);
      return `${dayLabel} ${timeLabel}`;
    }
  }

  return isDueOnly
    ? gt("By {date}", { date: dayLabel, $context: "silan temporal due date" })
    : dayLabel;
}

export function formatShortTimestamp(iso: string, now: Date, locale: string, gt: GtFn): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const date = new Date(ms);
  const dateKey = toLocalDateKey(date);
  const dayLabel = formatRelativeDateLabel(dateKey, now, locale, gt);
  return `${dayLabel} ${formatTimeHHMM(date, locale)}`;
}

export function formatRecurrenceLabel(recurrence: SilanMemoryRecurrence, gt: GtFn): string {
  const interval = recurrence.interval;
  switch (recurrence.freq) {
    case "daily":
      return interval === 1
        ? gt("Daily", { $context: "silan temporal recurrence" })
        : gt("Every {count} days", { count: interval, $context: "silan temporal recurrence" });
    case "weekly":
      return interval === 1
        ? gt("Weekly", { $context: "silan temporal recurrence" })
        : gt("Every {count} weeks", { count: interval, $context: "silan temporal recurrence" });
    case "monthly":
      if (interval === 1 && recurrence.dayOfMonth !== undefined) {
        return gt("Monthly on day {day}", {
          day: recurrence.dayOfMonth,
          $context: "silan temporal recurrence",
        });
      }
      return interval === 1
        ? gt("Monthly", { $context: "silan temporal recurrence" })
        : gt("Every {count} months", { count: interval, $context: "silan temporal recurrence" });
    case "yearly":
      return interval === 1
        ? gt("Yearly", { $context: "silan temporal recurrence" })
        : gt("Every {count} years", { count: interval, $context: "silan temporal recurrence" });
  }
}

export function formatSnoozePresetLabel(preset: SnoozePreset, gt: GtFn): string {
  switch (preset.kind) {
    case "oneHour":
      return gt("In 1 hour", { $context: "silan temporal snooze option" });
    case "todayEvening":
      return gt("Today evening", { $context: "silan temporal snooze option" });
    case "tomorrowMorning":
      return gt("Tomorrow morning", { $context: "silan temporal snooze option" });
    case "nextMonday":
      return gt("Next Monday", { $context: "silan temporal snooze option" });
  }
}

export function formatSnoozePresetSub(preset: SnoozePreset, locale: string): string {
  if (preset.kind === "nextMonday") {
    return `${formatMonthDay(preset.date, locale)} ${formatTimeHHMM(preset.date, locale)}`;
  }
  return formatTimeHHMM(preset.date, locale);
}
