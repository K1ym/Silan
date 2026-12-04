// @effect-diagnostics globalDate:off -- Calendar grids, day grouping, and snooze presets follow the user's local device calendar.
import { IsoDateTime } from "@t3tools/contracts";
import type {
  SilanAgendaItem,
  SilanMemoryTemporalFacet,
  SilanMemoryTemporalInput,
} from "@t3tools/contracts/silan/temporal";

import { resolveMemoryEntrySpaceId, type SilanHerScopeFilter } from "../silanHer.logic";

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

export function toLocalDateKey(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function parseLocalDateKey(
  dateKey: string,
): { readonly year: number; readonly month: number; readonly day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const check = new Date(year, month - 1, day);
  if (check.getFullYear() !== year || check.getMonth() !== month - 1 || check.getDate() !== day) {
    return null;
  }
  return { year, month, day };
}

export function addLocalCalendarDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

export function resolveLocalTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (typeof tz === "string" && tz.trim().length > 0 && tz.trim().length <= 64) {
      return tz.trim();
    }
  } catch {
    // Fall back to UTC if Intl timezone lookup is unavailable.
  }
  return "UTC";
}

function isoToDateKeyInTimezone(iso: string, timezone: string): string | null {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  try {
    const formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    let year = "";
    let month = "";
    let day = "";
    for (const part of formatter.formatToParts(ms)) {
      if (part.type === "year") year = part.value;
      else if (part.type === "month") month = part.value;
      else if (part.type === "day") day = part.value;
    }
    if (year && month && day) return `${year}-${month}-${day}`;
  } catch {
    // Fall back to local calendar date if the stored timezone is unrecognized.
  }
  return toLocalDateKey(new Date(ms));
}

export function resolveAgendaItemDateKey(
  temporal: Pick<SilanMemoryTemporalFacet, "startAt" | "dueAt" | "allDay" | "timezone">,
): string | null {
  const raw = temporal.startAt ?? temporal.dueAt;
  if (!raw) return null;
  if (temporal.allDay && temporal.timezone) {
    return isoToDateKeyInTimezone(raw, temporal.timezone);
  }
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) return null;
  return toLocalDateKey(new Date(ms));
}

export function isAgendaItemOverdue(
  temporal: Pick<
    SilanMemoryTemporalFacet,
    "timeStatus" | "startAt" | "endAt" | "dueAt" | "overdue"
  >,
  now: Date,
): boolean {
  if (temporal.timeStatus !== "todo" && temporal.timeStatus !== "in_progress") {
    return false;
  }
  if (temporal.overdue) return true;
  const ref = temporal.dueAt ?? temporal.endAt ?? temporal.startAt;
  if (!ref) return false;
  const refMs = Date.parse(ref);
  return Number.isFinite(refMs) && refMs < now.getTime();
}

export function filterAgendaItemsByScope(
  items: ReadonlyArray<SilanAgendaItem>,
  scope: SilanHerScopeFilter,
): ReadonlyArray<SilanAgendaItem> {
  if (scope.kind === "all") return items;
  if (scope.kind === "global") {
    return items.filter((item) => item.entry.scope.kind === "global");
  }
  if (scope.kind === "space") {
    return items.filter((item) => resolveMemoryEntrySpaceId(item.entry) === scope.spaceId);
  }
  if (scope.kind === "conversation") {
    return items.filter((item) => item.entry.scope.kind === "conversation");
  }
  return items.filter(
    (item) => item.entry.scope.kind === "bot" || item.entry.scope.kind === "botInSpace",
  );
}

export interface GroupedAgenda {
  readonly needsAttention: ReadonlyArray<SilanAgendaItem>;
  readonly today: ReadonlyArray<SilanAgendaItem>;
  readonly next7Days: ReadonlyArray<SilanAgendaItem>;
  readonly later: ReadonlyArray<SilanAgendaItem>;
  readonly undated: ReadonlyArray<SilanAgendaItem>;
  readonly finished: ReadonlyArray<SilanAgendaItem>;
  readonly activeCount: number;
  readonly overdueCount: number;
  readonly firedCount: number;
  readonly doneCount: number;
  readonly cancelledCount: number;
}

function compareActiveOrder(a: SilanAgendaItem, b: SilanAgendaItem): number {
  const aFired = a.temporal.reminderState === "fired" ? 0 : 1;
  const bFired = b.temporal.reminderState === "fired" ? 0 : 1;
  if (aFired !== bFired) return aFired - bFired;
  if (a.temporal.sortAt !== null && b.temporal.sortAt !== null) {
    const cmp = a.temporal.sortAt.localeCompare(b.temporal.sortAt);
    if (cmp !== 0) return cmp;
  } else if (a.temporal.sortAt !== null) {
    return -1;
  } else if (b.temporal.sortAt !== null) {
    return 1;
  }
  return b.temporal.updatedAt.localeCompare(a.temporal.updatedAt);
}

export function groupAgendaItems(items: ReadonlyArray<SilanAgendaItem>, now: Date): GroupedAgenda {
  const todayKey = toLocalDateKey(now);
  const next7Key = toLocalDateKey(addLocalCalendarDays(now, 7));

  const needsAttention: SilanAgendaItem[] = [];
  const today: SilanAgendaItem[] = [];
  const next7Days: SilanAgendaItem[] = [];
  const later: SilanAgendaItem[] = [];
  const undated: SilanAgendaItem[] = [];
  const finished: SilanAgendaItem[] = [];

  let activeCount = 0;
  let overdueCount = 0;
  let firedCount = 0;
  let doneCount = 0;
  let cancelledCount = 0;

  for (const item of items) {
    const { temporal } = item;
    if (temporal.timeStatus === "done" || temporal.timeStatus === "cancelled") {
      finished.push(item);
      if (temporal.timeStatus === "done") doneCount += 1;
      else cancelledCount += 1;
      continue;
    }

    activeCount += 1;
    const overdue = isAgendaItemOverdue(temporal, now);
    const fired = temporal.reminderState === "fired";
    if (overdue) overdueCount += 1;
    if (fired) firedCount += 1;

    if (overdue || fired) {
      needsAttention.push(item);
      continue;
    }

    const dateKey = resolveAgendaItemDateKey(temporal);
    if (!dateKey) {
      undated.push(item);
    } else if (dateKey <= todayKey) {
      today.push(item);
    } else if (dateKey <= next7Key) {
      next7Days.push(item);
    } else {
      later.push(item);
    }
  }

  needsAttention.sort(compareActiveOrder);
  today.sort(compareActiveOrder);
  next7Days.sort(compareActiveOrder);
  later.sort(compareActiveOrder);
  undated.sort((a, b) => b.temporal.updatedAt.localeCompare(a.temporal.updatedAt));
  finished.sort((a, b) =>
    (b.temporal.completedAt ?? b.temporal.updatedAt).localeCompare(
      a.temporal.completedAt ?? a.temporal.updatedAt,
    ),
  );

  return {
    needsAttention,
    today,
    next7Days,
    later,
    undated,
    finished,
    activeCount,
    overdueCount,
    firedCount,
    doneCount,
    cancelledCount,
  };
}

export interface CalendarDayCell {
  readonly dateKey: string;
  readonly day: number;
  readonly inCurrentMonth: boolean;
  readonly isToday: boolean;
}

/** Builds a Monday-first 7-column calendar grid covering every week of the requested month. */
export function buildMonthCalendarGrid(
  year: number,
  monthIndex: number,
  todayKey: string,
): ReadonlyArray<CalendarDayCell> {
  const firstOfMonth = new Date(year, monthIndex, 1);
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  // Convert JS Sun=0..Sat=6 to Mon=0..Sun=6.
  const leadingDays = (firstOfMonth.getDay() + 6) % 7;
  const totalDays = leadingDays + daysInMonth;
  const cellCount = Math.ceil(totalDays / 7) * 7;

  const cells: CalendarDayCell[] = [];
  for (let offset = 0; offset < cellCount; offset += 1) {
    const date = new Date(year, monthIndex, 1 - leadingDays + offset);
    const dateKey = toLocalDateKey(date);
    cells.push({
      dateKey,
      day: date.getDate(),
      inCurrentMonth: date.getMonth() === monthIndex && date.getFullYear() === year,
      isToday: dateKey === todayKey,
    });
  }
  return cells;
}

export function indexAgendaItemsByDate(
  items: ReadonlyArray<SilanAgendaItem>,
): ReadonlyMap<string, ReadonlyArray<SilanAgendaItem>> {
  const map = new Map<string, SilanAgendaItem[]>();
  for (const item of items) {
    if (item.temporal.timeStatus === "cancelled") continue;
    const dateKey = resolveAgendaItemDateKey(item.temporal);
    if (!dateKey) continue;
    const existing = map.get(dateKey);
    if (existing) {
      existing.push(item);
    } else {
      map.set(dateKey, [item]);
    }
  }
  for (const list of map.values()) {
    list.sort(compareActiveOrder);
  }
  return map;
}

export type SnoozePresetKind = "oneHour" | "todayEvening" | "tomorrowMorning" | "nextMonday";

export interface SnoozePreset {
  readonly kind: SnoozePresetKind;
  readonly untilIso: IsoDateTime;
  readonly date: Date;
}

export function computeSnoozePresets(now: Date): ReadonlyArray<SnoozePreset> {
  const presets: SnoozePreset[] = [];

  const oneHour = new Date(now.getTime() + 60 * 60 * 1_000);
  presets.push({
    kind: "oneHour",
    untilIso: IsoDateTime.make(oneHour.toISOString()),
    date: oneHour,
  });

  const todayEvening = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 18, 0, 0, 0);
  if (todayEvening.getTime() > now.getTime() + 30 * 60 * 1_000) {
    presets.push({
      kind: "todayEvening",
      untilIso: IsoDateTime.make(todayEvening.toISOString()),
      date: todayEvening,
    });
  }

  const tomorrowMorning = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1,
    9,
    0,
    0,
    0,
  );
  presets.push({
    kind: "tomorrowMorning",
    untilIso: IsoDateTime.make(tomorrowMorning.toISOString()),
    date: tomorrowMorning,
  });

  // Next Monday 09:00 (if today is Monday, advance 7 days).
  const dayOfWeek = now.getDay(); // Sun=0..Sat=6
  const daysUntilMonday = dayOfWeek === 0 ? 1 : 8 - dayOfWeek;
  const nextMonday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + daysUntilMonday,
    9,
    0,
    0,
    0,
  );
  presets.push({
    kind: "nextMonday",
    untilIso: IsoDateTime.make(nextMonday.toISOString()),
    date: nextMonday,
  });

  return presets;
}

/**
 * Encodes an all-day YYYY-MM-DD selection at local end-of-day so the server's
 * timestamp overdue comparison does not mark today overdue before midnight.
 */
export function buildAllDayDateIso(dateKey: string): IsoDateTime | null {
  const parsed = parseLocalDateKey(dateKey);
  if (!parsed) return null;
  const date = new Date(parsed.year, parsed.month - 1, parsed.day, 23, 59, 59, 0);
  return IsoDateTime.make(date.toISOString());
}

/** Builds a default 09:00 local reminder ISO for a chosen date, or tomorrow 09:00 if in the past. */
export function buildDefaultReminderIso(dateKey: string | null, now: Date): IsoDateTime {
  if (dateKey) {
    const parsed = parseLocalDateKey(dateKey);
    if (parsed) {
      const candidate = new Date(parsed.year, parsed.month - 1, parsed.day, 9, 0, 0, 0);
      if (candidate.getTime() > now.getTime() + 60_000) {
        return IsoDateTime.make(candidate.toISOString());
      }
    }
  }
  const oneHourLater = new Date(now.getTime() + 60 * 60 * 1_000);
  if (dateKey === toLocalDateKey(now)) {
    return IsoDateTime.make(oneHourLater.toISOString());
  }
  const tomorrowMorning = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1,
    9,
    0,
    0,
    0,
  );
  return IsoDateTime.make(tomorrowMorning.toISOString());
}

export function toTemporalInputSnapshot(
  temporal: SilanMemoryTemporalFacet,
): SilanMemoryTemporalInput {
  return {
    timeStatus: temporal.timeStatus,
    startAt: temporal.startAt,
    endAt: temporal.endAt,
    dueAt: temporal.dueAt,
    allDay: temporal.allDay,
    timezone: temporal.timezone,
    fuzzyWhen: temporal.fuzzyWhen,
    recurrence: temporal.recurrence,
    nextStep: temporal.nextStep,
    remindAt: temporal.remindAt,
  };
}

export function buildShortCalendarTitle(summary: string): string {
  const trimmed = summary.trim();
  const clause = trimmed.split(/[（(，,。:：]/u)[0]?.trim() || trimmed;
  return clause.length > 14 ? `${clause.slice(0, 13)}…` : clause;
}
