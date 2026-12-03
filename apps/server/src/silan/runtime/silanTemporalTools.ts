import { IsoDateTime } from "@t3tools/contracts";
import {
  SILAN_TEMPORAL_FUZZY_WHEN_MAX_LENGTH,
  SILAN_TEMPORAL_NEXT_STEP_MAX_LENGTH,
  SILAN_TEMPORAL_TIMEZONE_MAX_LENGTH,
  SilanMemoryRecurrence,
  SilanMemoryTemporalInput,
  SilanMemoryTimeStatus,
  type SilanAgendaItem,
  type SilanMemoryTemporalFacet,
} from "@t3tools/contracts/silan/temporal";
import * as Schema from "effect/Schema";

import { formatMemoryScopeLabel } from "../memory/SilanMemoryStore.ts";

export const temporalParameterJsonSchema = {
  type: ["object", "null"],
  description:
    "Optional schedule/deadline/nextStep facet (null on revise clears it). Convert relative dates (e.g. 周五前, 月底前) using context clock.localDate and clock.timeZone into ISO timestamps with timezone/offset. Omit remindAt unless the user explicitly asks to be reminded.",
  properties: {
    timeStatus: { enum: SilanMemoryTimeStatus.literals },
    startAt: { type: ["string", "null"], maxLength: 64 },
    endAt: { type: ["string", "null"], maxLength: 64 },
    dueAt: { type: ["string", "null"], maxLength: 64 },
    allDay: { type: "boolean" },
    timezone: { type: "string", minLength: 1, maxLength: SILAN_TEMPORAL_TIMEZONE_MAX_LENGTH },
    fuzzyWhen: {
      type: ["string", "null"],
      maxLength: SILAN_TEMPORAL_FUZZY_WHEN_MAX_LENGTH,
    },
    recurrence: {
      type: ["object", "null"],
      properties: {
        freq: { enum: ["daily", "weekly", "monthly", "yearly"] },
        interval: { type: "integer", minimum: 1, maximum: 365 },
        weekdays: {
          type: "array",
          items: { type: "integer", minimum: 0, maximum: 6 },
          minItems: 1,
          maxItems: 7,
          uniqueItems: true,
        },
        dayOfMonth: { type: "integer", minimum: 1, maximum: 31 },
        until: { type: "string", maxLength: 64 },
      },
      required: ["freq", "interval"],
      additionalProperties: false,
    },
    nextStep: {
      type: ["string", "null"],
      maxLength: SILAN_TEMPORAL_NEXT_STEP_MAX_LENGTH,
    },
    remindAt: {
      type: ["string", "null"],
      maxLength: 64,
      description: "ISO timestamp with timezone/offset; set ONLY on explicit reminder request.",
    },
  },
  additionalProperties: false,
} as const;

export const listAgendaToolDefinition = {
  name: "listAgenda",
  access: "readOnly" as const,
  description:
    "List time-aware memories. With no from/to, defaults to overdue + next 14 days from today + undated in-progress items. When asked about a specific period, compute ISO from/to with timezone from context clock.localDate and clock.timeZone.",
  parameters: {
    type: "object",
    properties: {
      from: { type: "string", maxLength: 64 },
      to: { type: "string", maxLength: 64 },
      includeUndated: { type: "boolean" },
      statuses: {
        type: "array",
        items: { enum: SilanMemoryTimeStatus.literals },
        minItems: 1,
        maxItems: SilanMemoryTimeStatus.literals.length,
        uniqueItems: true,
      },
      scope: { enum: ["default", "global", "space", "allSpaces"] },
      limit: { type: "integer", minimum: 1, maximum: 30 },
    },
    additionalProperties: false,
  },
} as const;

export const ListAgendaArguments = Schema.Struct({
  from: Schema.optionalKey(IsoDateTime),
  to: Schema.optionalKey(IsoDateTime),
  includeUndated: Schema.optionalKey(Schema.Boolean),
  statuses: Schema.optionalKey(
    Schema.Array(SilanMemoryTimeStatus).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(SilanMemoryTimeStatus.literals.length),
    ),
  ),
  scope: Schema.optionalKey(Schema.Literals(["default", "global", "space", "allSpaces"])),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 30 }))),
});
export type ListAgendaArguments = typeof ListAgendaArguments.Type;

export const decodeListAgendaArguments = Schema.decodeUnknownResult(ListAgendaArguments, {
  onExcessProperty: "error",
});

export const SaveMemoryTemporalSchema = Schema.NullOr(
  Schema.Struct({
    timeStatus: Schema.optionalKey(SilanMemoryTimeStatus),
    startAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
    endAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
    dueAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
    allDay: Schema.optionalKey(Schema.Boolean),
    timezone: Schema.optionalKey(
      Schema.NonEmptyString.check(Schema.isMaxLength(SILAN_TEMPORAL_TIMEZONE_MAX_LENGTH)),
    ),
    fuzzyWhen: Schema.optionalKey(
      Schema.NullOr(
        Schema.NonEmptyString.check(Schema.isMaxLength(SILAN_TEMPORAL_FUZZY_WHEN_MAX_LENGTH)),
      ),
    ),
    recurrence: Schema.optionalKey(Schema.NullOr(SilanMemoryRecurrence)),
    nextStep: Schema.optionalKey(
      Schema.NullOr(
        Schema.NonEmptyString.check(Schema.isMaxLength(SILAN_TEMPORAL_NEXT_STEP_MAX_LENGTH)),
      ),
    ),
    remindAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
  }),
);
export type SaveMemoryTemporalArg = typeof SaveMemoryTemporalSchema.Type;

export function toTemporalInput(
  arg: Exclude<SaveMemoryTemporalArg, null>,
  fallbackTimezone: string,
): SilanMemoryTemporalInput {
  return {
    ...(arg.timeStatus !== undefined ? { timeStatus: arg.timeStatus } : {}),
    ...(arg.startAt !== undefined ? { startAt: arg.startAt } : {}),
    ...(arg.endAt !== undefined ? { endAt: arg.endAt } : {}),
    ...(arg.dueAt !== undefined ? { dueAt: arg.dueAt } : {}),
    ...(arg.allDay !== undefined ? { allDay: arg.allDay } : {}),
    timezone: arg.timezone?.trim() || fallbackTimezone,
    ...(arg.fuzzyWhen !== undefined ? { fuzzyWhen: arg.fuzzyWhen } : {}),
    ...(arg.recurrence !== undefined ? { recurrence: arg.recurrence } : {}),
    ...(arg.nextStep !== undefined ? { nextStep: arg.nextStep } : {}),
    ...(arg.remindAt !== undefined ? { remindAt: arg.remindAt } : {}),
  };
}

export function formatTemporalForModel(facet: SilanMemoryTemporalFacet) {
  return {
    timeStatus: facet.timeStatus,
    overdue: facet.overdue,
    ...(facet.startAt !== null ? { startAt: facet.startAt } : {}),
    ...(facet.endAt !== null ? { endAt: facet.endAt } : {}),
    ...(facet.dueAt !== null ? { dueAt: facet.dueAt } : {}),
    ...(facet.allDay ? { allDay: true } : {}),
    timezone: facet.timezone,
    ...(facet.fuzzyWhen !== null ? { fuzzyWhen: facet.fuzzyWhen } : {}),
    ...(facet.recurrence !== null ? { recurrence: facet.recurrence } : {}),
    ...(facet.nextStep !== null ? { nextStep: facet.nextStep } : {}),
    reminderState: facet.reminderState,
    ...(facet.remindAt !== null ? { remindAt: facet.remindAt } : {}),
    ...(facet.snoozedUntil !== null ? { snoozedUntil: facet.snoozedUntil } : {}),
  };
}

export function formatAgendaItemForModel({ entry, temporal, spaceTitle }: SilanAgendaItem) {
  return {
    memoryId: entry.id,
    revision: entry.revision,
    scope: formatMemoryScopeLabel(entry.scope),
    ...(spaceTitle ? { spaceTitle } : {}),
    kind: entry.kind,
    summary: entry.summary,
    body: entry.body,
    temporal: formatTemporalForModel(temporal),
  };
}
