import * as Schema from "effect/Schema";

import { CommandId, IsoDateTime, NonNegativeInt, TrimmedNonEmptyString } from "../baseSchemas.ts";
import { SilanConversationId, SilanMemoryId, SilanSpaceId, isWellFormedUnicode } from "./domain.ts";
import {
  SilanMemoryBody,
  SilanMemoryEntry,
  SilanMemoryScope,
  SilanMemoryScopeKind,
  SilanMemorySummary,
} from "./memory.ts";

const wellFormedUnicode = Schema.makeFilter<string>(
  (value) => isWellFormedUnicode(value) || "Expected well-formed Unicode",
);

export const SILAN_TEMPORAL_NEXT_STEP_MAX_LENGTH = 160;
export const SILAN_TEMPORAL_FUZZY_WHEN_MAX_LENGTH = 40;
export const SILAN_TEMPORAL_TIMEZONE_MAX_LENGTH = 64;
export const SILAN_TEMPORAL_UNDO_WINDOW_MS = 5_000;
export const SILAN_TEMPORAL_UPCOMING_MAX_LIMIT = 5;

export const SilanMemoryTimeStatus = Schema.Literals(["todo", "in_progress", "done", "cancelled"]);
export type SilanMemoryTimeStatus = typeof SilanMemoryTimeStatus.Type;

export const SilanMemoryReminderState = Schema.Literals([
  "none",
  "armed",
  "fired",
  "snoozed",
  "dismissed",
]);
export type SilanMemoryReminderState = typeof SilanMemoryReminderState.Type;

export const SilanMemoryRecurrenceFreq = Schema.Literals(["daily", "weekly", "monthly", "yearly"]);
export type SilanMemoryRecurrenceFreq = typeof SilanMemoryRecurrenceFreq.Type;

export const SilanMemoryRecurrence = Schema.Struct({
  freq: SilanMemoryRecurrenceFreq,
  interval: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 365 })),
  weekdays: Schema.optionalKey(
    Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 6 }))).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(7),
      Schema.makeFilter((days) => new Set(days).size === days.length || "Duplicate weekday"),
    ),
  ),
  dayOfMonth: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 31 }))),
  until: Schema.optionalKey(IsoDateTime),
});
export type SilanMemoryRecurrence = typeof SilanMemoryRecurrence.Type;

export const SilanTemporalTimezone = TrimmedNonEmptyString.check(
  wellFormedUnicode,
  Schema.isMaxLength(SILAN_TEMPORAL_TIMEZONE_MAX_LENGTH),
);
export type SilanTemporalTimezone = typeof SilanTemporalTimezone.Type;

export const SilanTemporalFuzzyWhen = TrimmedNonEmptyString.check(
  wellFormedUnicode,
  Schema.isMaxLength(SILAN_TEMPORAL_FUZZY_WHEN_MAX_LENGTH),
);
export type SilanTemporalFuzzyWhen = typeof SilanTemporalFuzzyWhen.Type;

export const SilanTemporalNextStep = TrimmedNonEmptyString.check(
  wellFormedUnicode,
  Schema.isMaxLength(SILAN_TEMPORAL_NEXT_STEP_MAX_LENGTH),
);
export type SilanTemporalNextStep = typeof SilanTemporalNextStep.Type;

export const SilanMemoryTemporalFacet = Schema.Struct({
  lineageId: SilanMemoryId,
  timeStatus: SilanMemoryTimeStatus,
  startAt: Schema.NullOr(IsoDateTime),
  endAt: Schema.NullOr(IsoDateTime),
  dueAt: Schema.NullOr(IsoDateTime),
  allDay: Schema.Boolean,
  timezone: SilanTemporalTimezone,
  fuzzyWhen: Schema.NullOr(SilanTemporalFuzzyWhen),
  recurrence: Schema.NullOr(SilanMemoryRecurrence),
  nextStep: Schema.NullOr(SilanTemporalNextStep),
  remindAt: Schema.NullOr(IsoDateTime),
  snoozedUntil: Schema.NullOr(IsoDateTime),
  nextRemindAt: Schema.NullOr(IsoDateTime),
  reminderState: SilanMemoryReminderState,
  lastFiredAt: Schema.NullOr(IsoDateTime),
  completedAt: Schema.NullOr(IsoDateTime),
  occurrenceIndex: NonNegativeInt,
  migratedFromSpaceId: Schema.NullOr(SilanSpaceId),
  sortAt: Schema.NullOr(IsoDateTime),
  updatedAt: IsoDateTime,
  overdue: Schema.Boolean,
});
export type SilanMemoryTemporalFacet = typeof SilanMemoryTemporalFacet.Type;

/** Read-only referent time subset safe for Bot MCP when `canAccessMemory` allows the memory. */
export const SilanBotMemoryTemporal = Schema.Struct({
  timeStatus: SilanMemoryTimeStatus,
  startAt: Schema.NullOr(IsoDateTime),
  endAt: Schema.NullOr(IsoDateTime),
  dueAt: Schema.NullOr(IsoDateTime),
  allDay: Schema.Boolean,
  timezone: SilanTemporalTimezone,
  fuzzyWhen: Schema.NullOr(SilanTemporalFuzzyWhen),
  recurrence: Schema.NullOr(SilanMemoryRecurrence),
  nextStep: Schema.NullOr(SilanTemporalNextStep),
  completedAt: Schema.NullOr(IsoDateTime),
  overdue: Schema.Boolean,
});
export type SilanBotMemoryTemporal = typeof SilanBotMemoryTemporal.Type;

export const SilanMemoryTemporalInput = Schema.Struct({
  timeStatus: Schema.optionalKey(SilanMemoryTimeStatus),
  startAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
  endAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
  dueAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
  allDay: Schema.optionalKey(Schema.Boolean),
  timezone: Schema.optionalKey(SilanTemporalTimezone),
  fuzzyWhen: Schema.optionalKey(Schema.NullOr(SilanTemporalFuzzyWhen)),
  recurrence: Schema.optionalKey(Schema.NullOr(SilanMemoryRecurrence)),
  nextStep: Schema.optionalKey(Schema.NullOr(SilanTemporalNextStep)),
  remindAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
});
export type SilanMemoryTemporalInput = typeof SilanMemoryTemporalInput.Type;

export const SilanMemoryTemporalUndo = Schema.Struct({
  undoId: TrimmedNonEmptyString.check(wellFormedUnicode, Schema.isMaxLength(128)),
  expiresAt: IsoDateTime,
});
export type SilanMemoryTemporalUndo = typeof SilanMemoryTemporalUndo.Type;

export const SilanAgendaItem = Schema.Struct({
  entry: SilanMemoryEntry,
  temporal: SilanMemoryTemporalFacet,
  spaceTitle: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type SilanAgendaItem = typeof SilanAgendaItem.Type;

export const SilanUpcomingItem = Schema.Struct({
  memoryId: SilanMemoryId,
  lineageId: SilanMemoryId,
  summary: SilanMemorySummary,
  timeStatus: SilanMemoryTimeStatus,
  startAt: Schema.NullOr(IsoDateTime),
  endAt: Schema.NullOr(IsoDateTime),
  dueAt: Schema.NullOr(IsoDateTime),
  allDay: Schema.Boolean,
  timezone: SilanTemporalTimezone,
  fuzzyWhen: Schema.NullOr(SilanTemporalFuzzyWhen),
  nextStep: Schema.NullOr(SilanTemporalNextStep),
  reminderState: SilanMemoryReminderState,
  overdue: Schema.Boolean,
  scope: SilanMemoryScope,
  spaceTitle: Schema.NullOr(Schema.String),
});
export type SilanUpcomingItem = typeof SilanUpcomingItem.Type;

export const SilanMemoryReminderPayload = Schema.Struct({
  memoryId: SilanMemoryId,
  lineageId: SilanMemoryId,
  summary: SilanMemorySummary,
  body: SilanMemoryBody,
  scope: SilanMemoryScope,
  spaceTitle: Schema.NullOr(Schema.String),
  conversationId: Schema.NullOr(SilanConversationId),
  timeStatus: SilanMemoryTimeStatus,
  startAt: Schema.NullOr(IsoDateTime),
  endAt: Schema.NullOr(IsoDateTime),
  dueAt: Schema.NullOr(IsoDateTime),
  allDay: Schema.Boolean,
  timezone: SilanTemporalTimezone,
  fuzzyWhen: Schema.NullOr(SilanTemporalFuzzyWhen),
  nextStep: Schema.NullOr(SilanTemporalNextStep),
  remindAt: Schema.NullOr(IsoDateTime),
  snoozedUntil: Schema.NullOr(IsoDateTime),
  firedAt: IsoDateTime,
  overdue: Schema.Boolean,
  hasRecurrence: Schema.Boolean,
});
export type SilanMemoryReminderPayload = typeof SilanMemoryReminderPayload.Type;

export const SilanMemoryReminderResolution = Schema.Literals([
  "done",
  "cancelled",
  "snoozed",
  "muted",
  "cleared",
  "forgotten",
]);
export type SilanMemoryReminderResolution = typeof SilanMemoryReminderResolution.Type;

export class SilanMemoryTemporalError extends Schema.TaggedError<SilanMemoryTemporalError>()(
  "SilanMemoryTemporalError",
  {
    reason: Schema.Literals([
      "notFound",
      "temporalNotFound",
      "invalidSchedule",
      "invalidTransition",
      "undoUnavailable",
      "undoExpired",
    ]),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "notFound":
        return "Memory entry was not found.";
      case "temporalNotFound":
        return "Memory entry has no temporal schedule.";
      case "invalidSchedule":
        return "Temporal schedule fields are invalid.";
      case "invalidTransition":
        return "Temporal state change is not valid for the current state.";
      case "undoUnavailable":
        return "No matching undo snapshot is available.";
      case "undoExpired":
        return "The 5-second undo window has expired.";
    }
  }
}

export const SilanListAgendaInput = Schema.Struct({
  from: Schema.optionalKey(IsoDateTime),
  to: Schema.optionalKey(IsoDateTime),
  includeUndated: Schema.optionalKey(Schema.Boolean),
  statuses: Schema.optionalKey(Schema.Array(SilanMemoryTimeStatus).check(Schema.isMinLength(1))),
  spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
  scopeKind: Schema.optionalKey(SilanMemoryScopeKind),
  onlyDueReminders: Schema.optionalKey(Schema.Boolean),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
});
export type SilanListAgendaInput = typeof SilanListAgendaInput.Type;

export const SilanListAgendaResult = Schema.Struct({
  items: Schema.Array(SilanAgendaItem),
  firedRemindersCount: NonNegativeInt,
  overdueCount: NonNegativeInt,
});
export type SilanListAgendaResult = typeof SilanListAgendaResult.Type;

export const SilanSetMemoryTemporalInput = Schema.Struct({
  commandId: CommandId.check(Schema.isMaxLength(128)),
  memoryId: SilanMemoryId,
  temporal: Schema.NullOr(SilanMemoryTemporalInput),
});
export type SilanSetMemoryTemporalInput = typeof SilanSetMemoryTemporalInput.Type;

export const SilanSetMemoryTemporalResult = Schema.Struct({
  item: Schema.NullOr(SilanAgendaItem),
  cleared: Schema.Boolean,
});
export type SilanSetMemoryTemporalResult = typeof SilanSetMemoryTemporalResult.Type;

export const SilanMemoryTemporalAction = Schema.Union([
  Schema.Struct({ action: Schema.Literal("complete") }),
  Schema.Struct({ action: Schema.Literal("reopen") }),
  Schema.Struct({ action: Schema.Literal("cancel") }),
  Schema.Struct({ action: Schema.Literal("snooze"), until: IsoDateTime }),
  Schema.Struct({ action: Schema.Literal("unsnooze") }),
  Schema.Struct({ action: Schema.Literal("muteReminder") }),
  Schema.Struct({ action: Schema.Literal("setReminder"), remindAt: IsoDateTime }),
  Schema.Struct({
    action: Schema.Literal("undo"),
    undoId: TrimmedNonEmptyString.check(wellFormedUnicode, Schema.isMaxLength(128)),
  }),
]);
export type SilanMemoryTemporalAction = typeof SilanMemoryTemporalAction.Type;

export const SilanMutateMemoryTemporalInput = Schema.Struct({
  commandId: CommandId.check(Schema.isMaxLength(128)),
  memoryId: SilanMemoryId,
  change: SilanMemoryTemporalAction,
});
export type SilanMutateMemoryTemporalInput = typeof SilanMutateMemoryTemporalInput.Type;

export const SilanMutateMemoryTemporalResult = Schema.Struct({
  item: SilanAgendaItem,
  undo: Schema.optionalKey(SilanMemoryTemporalUndo),
});
export type SilanMutateMemoryTemporalResult = typeof SilanMutateMemoryTemporalResult.Type;

export const SilanExportAgendaIcsInput = Schema.Struct({
  from: Schema.optionalKey(IsoDateTime),
  to: Schema.optionalKey(IsoDateTime),
  spaceId: Schema.optionalKey(Schema.NullOr(SilanSpaceId)),
  statuses: Schema.optionalKey(Schema.Array(SilanMemoryTimeStatus).check(Schema.isMinLength(1))),
  includeSensitive: Schema.optionalKey(Schema.Boolean),
  includeCommemorative: Schema.optionalKey(Schema.Boolean),
});
export type SilanExportAgendaIcsInput = typeof SilanExportAgendaIcsInput.Type;

export const SilanExportAgendaIcsResult = Schema.Struct({
  ics: Schema.String,
  eventCount: NonNegativeInt,
  excludedSensitiveCount: NonNegativeInt,
});
export type SilanExportAgendaIcsResult = typeof SilanExportAgendaIcsResult.Type;
