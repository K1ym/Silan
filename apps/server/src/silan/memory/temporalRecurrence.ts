import { IsoDateTime } from "@t3tools/contracts";
import type {
  SilanAgendaItem,
  SilanMemoryRecurrence,
  SilanMemoryReminderState,
  SilanMemoryTemporalFacet,
  SilanMemoryTimeStatus,
} from "@t3tools/contracts/silan/temporal";
import * as DateTime from "effect/DateTime";

const ICS_WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;

export function isValidIanaTimeZone(timezone: string): boolean {
  const trimmed = timezone.trim();
  if (trimmed.length === 0) return false;
  try {
    const formatter = new Intl.DateTimeFormat("en-US", { timeZone: trimmed });
    return formatter.resolvedOptions().timeZone.length > 0;
  } catch {
    return false;
  }
}

export function computeSortAt(input: {
  readonly startAt: string | null;
  readonly dueAt: string | null;
}): IsoDateTime | null {
  const value = input.startAt ?? input.dueAt;
  return value === null ? null : IsoDateTime.make(value);
}

export function computeNextRemindAt(input: {
  readonly remindAt: string | null;
  readonly snoozedUntil: string | null;
  readonly reminderState: SilanMemoryReminderState;
}): IsoDateTime | null {
  if (input.reminderState === "snoozed") {
    const target = input.snoozedUntil ?? input.remindAt;
    return target === null ? null : IsoDateTime.make(target);
  }
  if (input.reminderState === "armed") {
    return input.remindAt === null ? null : IsoDateTime.make(input.remindAt);
  }
  return null;
}

export function isTemporalOverdue(
  input: {
    readonly timeStatus: SilanMemoryTimeStatus;
    readonly startAt: string | null;
    readonly endAt: string | null;
    readonly dueAt: string | null;
  },
  nowIso: string,
): boolean {
  if (input.timeStatus !== "todo" && input.timeStatus !== "in_progress") {
    return false;
  }
  const ref = input.dueAt ?? input.endAt ?? input.startAt;
  if (ref === null) return false;
  const refMs = Date.parse(ref);
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(refMs) || !Number.isFinite(nowMs)) {
    return ref < nowIso;
  }
  return refMs < nowMs;
}

interface LocalDateParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
  readonly millisecond: number;
}

function daysInMonth(year: number, month: number): number {
  return DateTime.toPartsUtc(DateTime.makeUnsafe(Date.UTC(year, month, 0))).day;
}

function getLocalParts(utcMs: number, timezone: string): LocalDateParts {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  let year = 1970;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let second = 0;
  for (const part of formatter.formatToParts(utcMs)) {
    if (part.type === "year") year = Number(part.value);
    else if (part.type === "month") month = Number(part.value);
    else if (part.type === "day") day = Number(part.value);
    else if (part.type === "hour") hour = Number(part.value) % 24;
    else if (part.type === "minute") minute = Number(part.value);
    else if (part.type === "second") second = Number(part.value);
  }
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    millisecond: ((utcMs % 1000) + 1000) % 1000,
  };
}

function localPartsToUtcMs(parts: LocalDateParts, timezone: string): number {
  const targetWallMs = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
    parts.millisecond,
  );
  // Two-pass fixed-point resolution handles DST offset changes around the target wall time.
  let guess = targetWallMs;
  for (let i = 0; i < 2; i += 1) {
    const actual = getLocalParts(guess, timezone);
    const actualWallMs = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      actual.second,
      actual.millisecond,
    );
    const diff = targetWallMs - actualWallMs;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

function addCalendarDays(year: number, month: number, day: number, deltaDays: number) {
  const parts = DateTime.toPartsUtc(
    DateTime.makeUnsafe(Date.UTC(year, month - 1, day + deltaDays)),
  );
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    weekDay: parts.weekDay,
  };
}

function advanceRecurrenceAnchor(
  anchorIso: string,
  recurrence: SilanMemoryRecurrence,
  timezone: string,
): IsoDateTime {
  const anchorMs = Date.parse(anchorIso);
  const local = getLocalParts(anchorMs, timezone);
  const interval = Math.max(1, recurrence.interval);

  let nextYear = local.year;
  let nextMonth = local.month;
  let nextDay = local.day;

  if (recurrence.freq === "daily") {
    const next = addCalendarDays(local.year, local.month, local.day, interval);
    nextYear = next.year;
    nextMonth = next.month;
    nextDay = next.day;
  } else if (recurrence.freq === "weekly") {
    const currentWeekDay = DateTime.toPartsUtc(
      DateTime.makeUnsafe(Date.UTC(local.year, local.month - 1, local.day)),
    ).weekDay;
    const sortedWeekdays =
      recurrence.weekdays && recurrence.weekdays.length > 0
        ? [...new Set(recurrence.weekdays)].toSorted((a, b) => a - b)
        : null;
    if (sortedWeekdays !== null) {
      const laterSameWeek = sortedWeekdays.find((day) => day > currentWeekDay);
      const deltaDays =
        laterSameWeek !== undefined
          ? laterSameWeek - currentWeekDay
          : interval * 7 - currentWeekDay + sortedWeekdays[0]!;
      const next = addCalendarDays(local.year, local.month, local.day, deltaDays);
      nextYear = next.year;
      nextMonth = next.month;
      nextDay = next.day;
    } else {
      const next = addCalendarDays(local.year, local.month, local.day, interval * 7);
      nextYear = next.year;
      nextMonth = next.month;
      nextDay = next.day;
    }
  } else if (recurrence.freq === "monthly") {
    const totalMonths = local.year * 12 + (local.month - 1) + interval;
    nextYear = Math.floor(totalMonths / 12);
    nextMonth = (totalMonths % 12) + 1;
    const desiredDay = recurrence.dayOfMonth ?? local.day;
    nextDay = Math.min(desiredDay, daysInMonth(nextYear, nextMonth));
  } else {
    nextYear = local.year + interval;
    nextMonth = local.month;
    const desiredDay = recurrence.dayOfMonth ?? local.day;
    nextDay = Math.min(desiredDay, daysInMonth(nextYear, nextMonth));
  }

  const nextMs = localPartsToUtcMs(
    {
      year: nextYear,
      month: nextMonth,
      day: nextDay,
      hour: local.hour,
      minute: local.minute,
      second: local.second,
      millisecond: local.millisecond,
    },
    timezone,
  );
  return IsoDateTime.make(DateTime.formatIso(DateTime.makeUnsafe(nextMs)));
}

export type AdvanceOccurrenceOutcome =
  | { readonly exhausted: true }
  | {
      readonly exhausted: false;
      readonly startAt: IsoDateTime | null;
      readonly endAt: IsoDateTime | null;
      readonly dueAt: IsoDateTime | null;
      readonly remindAt: IsoDateTime | null;
    };

export function advanceTemporalOccurrence(
  current: Pick<
    SilanMemoryTemporalFacet,
    "startAt" | "endAt" | "dueAt" | "remindAt" | "recurrence" | "timezone"
  >,
): AdvanceOccurrenceOutcome {
  if (current.recurrence === null) {
    return { exhausted: true };
  }
  const anchor = current.startAt ?? current.dueAt;
  if (anchor === null) {
    return { exhausted: true };
  }
  const anchorMs = Date.parse(anchor);
  const nextAnchor = advanceRecurrenceAnchor(anchor, current.recurrence, current.timezone);
  const nextAnchorMs = Date.parse(nextAnchor);

  if (
    current.recurrence.until !== undefined &&
    nextAnchorMs > Date.parse(current.recurrence.until)
  ) {
    return { exhausted: true };
  }

  const shiftFromAnchor = (iso: string | null): IsoDateTime | null => {
    if (iso === null) return null;
    const deltaMs = Date.parse(iso) - anchorMs;
    return IsoDateTime.make(DateTime.formatIso(DateTime.makeUnsafe(nextAnchorMs + deltaMs)));
  };

  return {
    exhausted: false,
    startAt: current.startAt !== null ? nextAnchor : null,
    endAt: shiftFromAnchor(current.endAt),
    dueAt: current.startAt !== null ? shiftFromAnchor(current.dueAt) : nextAnchor,
    remindAt: shiftFromAnchor(current.remindAt),
  };
}

function formatIcsUtc(iso: string): string {
  const parts = DateTime.toPartsUtc(DateTime.makeUnsafe(Date.parse(iso)));
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${parts.year}${pad(parts.month)}${pad(parts.day)}T${pad(parts.hour)}${pad(parts.minute)}${pad(parts.second)}Z`;
}

function formatIcsLocalDate(iso: string, timezone: string): string {
  const parts = getLocalParts(Date.parse(iso), timezone);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${parts.year}${pad(parts.month)}${pad(parts.day)}`;
}

export function recurrenceToRrule(recurrence: SilanMemoryRecurrence): string {
  const parts: string[] = [`FREQ=${recurrence.freq.toUpperCase()}`];
  if (recurrence.interval > 1) {
    parts.push(`INTERVAL=${recurrence.interval}`);
  }
  if (recurrence.weekdays && recurrence.weekdays.length > 0) {
    const byDay = [...new Set(recurrence.weekdays)]
      .toSorted((a, b) => a - b)
      .map((day) => ICS_WEEKDAYS[day]!)
      .join(",");
    parts.push(`BYDAY=${byDay}`);
  }
  if (recurrence.dayOfMonth !== undefined) {
    parts.push(`BYMONTHDAY=${recurrence.dayOfMonth}`);
  }
  if (recurrence.until !== undefined) {
    parts.push(`UNTIL=${formatIcsUtc(recurrence.until)}`);
  }
  return parts.join(";");
}

function escapeIcsText(value: string): string {
  return value
    .replace(/\\/gu, "\\\\")
    .replace(/\r\n|\r|\n/gu, "\\n")
    .replace(/;/gu, "\\;")
    .replace(/,/gu, "\\,");
}

const utf8Encoder = new TextEncoder();

// RFC 5545 §3.1: fold lines longer than 75 octets with CRLF + single space.
function foldIcsLine(line: string): string {
  if (utf8Encoder.encode(line).byteLength <= 75) return line;
  const chunks: string[] = [];
  let current = "";
  let currentBytes = 0;
  let limit = 75;
  for (const char of line) {
    const charBytes = utf8Encoder.encode(char).byteLength;
    if (currentBytes + charBytes > limit && current.length > 0) {
      chunks.push(current);
      current = ` ${char}`;
      currentBytes = 1 + charBytes;
      limit = 75;
    } else {
      current += char;
      currentBytes += charBytes;
    }
  }
  if (current.length > 0) chunks.push(current);
  return chunks.join("\r\n");
}

export function exportAgendaToIcs(
  items: ReadonlyArray<SilanAgendaItem>,
  options: {
    readonly dtStampIso: string;
    readonly includeSensitive?: boolean | undefined;
    readonly includeCommemorative?: boolean | undefined;
  },
): {
  readonly ics: string;
  readonly eventCount: number;
  readonly excludedSensitiveCount: number;
} {
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Silan//Time-Aware Memory//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
  ];
  const dtStamp = formatIcsUtc(options.dtStampIso);
  let eventCount = 0;
  let excludedSensitiveCount = 0;

  for (const { entry, temporal } of items) {
    if (entry.sensitivity === "sensitive" && options.includeSensitive !== true) {
      excludedSensitiveCount += 1;
      continue;
    }
    if (entry.sensitivity === "commemorative" && options.includeCommemorative !== true) {
      excludedSensitiveCount += 1;
      continue;
    }

    const descriptionParts = [entry.body];
    if (temporal.nextStep !== null) {
      descriptionParts.push(`Next step: ${temporal.nextStep}`);
    }
    if (temporal.fuzzyWhen !== null) {
      descriptionParts.push(`When: ${temporal.fuzzyWhen}`);
    }
    const description = descriptionParts.join("\n");
    const uid = `silan-memory-${temporal.lineageId}@silan.local`;
    const isEvent = temporal.startAt !== null;

    if (isEvent) {
      lines.push("BEGIN:VEVENT");
      lines.push(`UID:${uid}`);
      lines.push(`DTSTAMP:${dtStamp}`);
      if (temporal.allDay) {
        const startDate = formatIcsLocalDate(temporal.startAt!, temporal.timezone);
        lines.push(`DTSTART;VALUE=DATE:${startDate}`);
        if (temporal.endAt !== null) {
          lines.push(`DTEND;VALUE=DATE:${formatIcsLocalDate(temporal.endAt, temporal.timezone)}`);
        } else {
          const parts = getLocalParts(Date.parse(temporal.startAt!), temporal.timezone);
          const next = addCalendarDays(parts.year, parts.month, parts.day, 1);
          const pad = (n: number) => String(n).padStart(2, "0");
          lines.push(`DTEND;VALUE=DATE:${next.year}${pad(next.month)}${pad(next.day)}`);
        }
      } else {
        lines.push(`DTSTART:${formatIcsUtc(temporal.startAt!)}`);
        if (temporal.endAt !== null) {
          lines.push(`DTEND:${formatIcsUtc(temporal.endAt)}`);
        }
      }
      if (temporal.recurrence !== null) {
        lines.push(`RRULE:${recurrenceToRrule(temporal.recurrence)}`);
      }
      lines.push(`SUMMARY:${escapeIcsText(entry.summary)}`);
      lines.push(`DESCRIPTION:${escapeIcsText(description)}`);
      lines.push(`STATUS:${temporal.timeStatus === "cancelled" ? "CANCELLED" : "CONFIRMED"}`);
      lines.push("END:VEVENT");
    } else {
      lines.push("BEGIN:VTODO");
      lines.push(`UID:${uid}`);
      lines.push(`DTSTAMP:${dtStamp}`);
      if (temporal.dueAt !== null) {
        if (temporal.allDay) {
          lines.push(`DUE;VALUE=DATE:${formatIcsLocalDate(temporal.dueAt, temporal.timezone)}`);
        } else {
          lines.push(`DUE:${formatIcsUtc(temporal.dueAt)}`);
        }
      }
      if (temporal.recurrence !== null) {
        lines.push(`RRULE:${recurrenceToRrule(temporal.recurrence)}`);
      }
      lines.push(`SUMMARY:${escapeIcsText(entry.summary)}`);
      lines.push(`DESCRIPTION:${escapeIcsText(description)}`);
      const todoStatus =
        temporal.timeStatus === "done"
          ? "COMPLETED"
          : temporal.timeStatus === "cancelled"
            ? "CANCELLED"
            : temporal.timeStatus === "in_progress"
              ? "IN-PROCESS"
              : "NEEDS-ACTION";
      lines.push(`STATUS:${todoStatus}`);
      if (temporal.completedAt !== null) {
        lines.push(`COMPLETED:${formatIcsUtc(temporal.completedAt)}`);
      }
      lines.push("END:VTODO");
    }
    eventCount += 1;
  }

  lines.push("END:VCALENDAR");
  return {
    ics: `${lines.map(foldIcsLine).join("\r\n")}\r\n`,
    eventCount,
    excludedSensitiveCount,
  };
}
