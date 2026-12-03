import { EnvironmentId, IsoDateTime } from "@t3tools/contracts";
import {
  SilanMemoryId,
  SilanPrincipalId,
  SilanScopeId,
  type SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import {
  SILAN_TEMPORAL_FUZZY_WHEN_MAX_LENGTH,
  SILAN_TEMPORAL_NEXT_STEP_MAX_LENGTH,
  SILAN_TEMPORAL_UPCOMING_MAX_LIMIT,
  SilanMemoryTemporalError,
  type SilanAgendaItem,
  type SilanExportAgendaIcsInput,
  type SilanExportAgendaIcsResult,
  type SilanListAgendaInput,
  type SilanListAgendaResult,
  type SilanMemoryReminderPayload,
  type SilanMemoryReminderResolution,
  type SilanMemoryReminderState,
  type SilanMemoryTemporalAction,
  type SilanMemoryTemporalFacet,
  type SilanMemoryTemporalInput,
  type SilanMemoryTemporalUndo,
  type SilanMemoryTimeStatus,
  type SilanUpcomingItem,
} from "@t3tools/contracts/silan/temporal";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import { canAccessMemory, type SilanMemoryAccessActor } from "./store/access.ts";
import { entryFromRow, entrySpaceId, type EntryRow, type SilanMemoryOwner } from "./store/types.ts";
import {
  captureUndoSnapshot,
  decodeReminderPayload,
  decodeUndoSnapshotOption,
  encodeRecurrenceJson,
  encodeUndoSnapshot,
  facetFromRow,
  normalizeIsoToUtc,
  makeTemporalSqlColumns,
  normalizeOptionalTemporalText,
  temporalRowFromJoined,
  toBotMemoryTemporal,
  type JoinedAgendaRow,
  type TemporalRow,
} from "./temporalCodec.ts";
import {
  advanceTemporalOccurrence,
  computeNextRemindAt,
  computeSortAt,
  exportAgendaToIcs,
  isValidIanaTimeZone,
} from "./temporalRecurrence.ts";

export { toBotMemoryTemporal };

export interface ClaimedOwnerReminders {
  readonly owner: SilanMemoryOwner & { readonly principalId: SilanPrincipalId };
  readonly reminders: ReadonlyArray<SilanMemoryReminderPayload>;
}

const FOURTEEN_DAYS_MS = 14 * 24 * 60 * 60 * 1_000;
const SEVENTY_TWO_HOURS_MS = 72 * 60 * 60 * 1_000;

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const { entryColumns, temporalColumns, joinedTemporalColumns } = makeTemporalSqlColumns(sql);

  // Internal helpers share their caller's service span to avoid per-query tracing noise.
  const loadLatestEntryForMemory = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    memoryId: SilanMemoryId,
  ) {
    const [direct] = yield* sql<EntryRow>`
        SELECT ${entryColumns} FROM silan_memory_entries e
        WHERE e.environment_id = ${owner.environmentId}
          AND e.owner_scope = ${owner.ownerScope}
          AND e.memory_id = ${memoryId}
        LIMIT 1
      `;
    if (!direct) return undefined;
    if (direct.status !== "superseded") return direct;
    const [current] = yield* sql<EntryRow>`
        SELECT ${entryColumns} FROM silan_memory_entries e
        WHERE e.environment_id = ${owner.environmentId}
          AND e.owner_scope = ${owner.ownerScope}
          AND e.lineage_id = ${direct.lineageId}
          AND e.status <> 'superseded'
        ORDER BY e.revision DESC, e.position DESC
        LIMIT 1
      `;
    return current ?? direct;
  }, Effect.orDie);

  const loadTemporalRow = Effect.fnUntraced(function* (owner: SilanMemoryOwner, lineageId: string) {
    const [row] = yield* sql<TemporalRow>`
      SELECT ${temporalColumns} FROM silan_memory_temporal t
      WHERE t.environment_id = ${owner.environmentId}
        AND t.owner_scope = ${owner.ownerScope}
        AND t.lineage_id = ${lineageId}
      LIMIT 1
    `.pipe(Effect.orDie);
    return row;
  });

  const loadSpaceTitle = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    spaceId: SilanSpaceId | null,
  ) {
    if (spaceId === null) return null;
    const [row] = yield* sql<{ readonly title: string }>`
      SELECT title FROM silan_spaces
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND space_id = ${spaceId}
      LIMIT 1
    `.pipe(Effect.orDie);
    return row?.title ?? null;
  });

  const getByLineage = Effect.fn("SilanMemoryTemporal.getByLineage")(function* (
    owner: SilanMemoryOwner,
    lineageId: SilanMemoryId,
    nowIso?: string,
  ) {
    const now = nowIso ?? DateTime.formatIso(yield* DateTime.now);
    const row = yield* loadTemporalRow(owner, lineageId);
    return row ? facetFromRow(row, now) : null;
  });

  const getManyByLineages = Effect.fn("SilanMemoryTemporal.getManyByLineages")(function* (
    owner: SilanMemoryOwner,
    lineageIds: ReadonlyArray<SilanMemoryId>,
    nowIso?: string,
  ) {
    const unique = [...new Set(lineageIds)];
    if (unique.length === 0) return new Map<SilanMemoryId, SilanMemoryTemporalFacet>();
    const now = nowIso ?? DateTime.formatIso(yield* DateTime.now);
    const rows = yield* sql<TemporalRow>`
      SELECT ${temporalColumns} FROM silan_memory_temporal t
      WHERE t.environment_id = ${owner.environmentId}
        AND t.owner_scope = ${owner.ownerScope}
        AND t.lineage_id IN ${sql.in(unique)}
    `.pipe(Effect.orDie);
    return new Map(rows.map((row) => [SilanMemoryId.make(row.lineageId), facetFromRow(row, now)]));
  });

  const setTemporal = Effect.fn("SilanMemoryTemporal.setTemporal")(
    function* (
      owner: SilanMemoryOwner,
      input: {
        readonly memoryId: SilanMemoryId;
        readonly temporal: SilanMemoryTemporalInput | null;
        readonly now?: string | undefined;
      },
    ): Effect.fn.Return<
      {
        readonly item: SilanAgendaItem | null;
        readonly cleared: boolean;
        readonly lineageId: SilanMemoryId;
        readonly resolvedReminder?: SilanMemoryReminderResolution | undefined;
      },
      SilanMemoryTemporalError
    > {
      const entryRow = yield* loadLatestEntryForMemory(owner, input.memoryId);
      if (!entryRow) {
        return yield* new SilanMemoryTemporalError({ reason: "notFound" });
      }
      const lineageId = SilanMemoryId.make(entryRow.lineageId);
      const existing = yield* loadTemporalRow(owner, lineageId);
      const now = input.now ?? DateTime.formatIso(yield* DateTime.now);

      if (input.temporal === null) {
        if (!existing) {
          return { item: null, cleared: false, lineageId };
        }
        yield* sql`
          DELETE FROM silan_memory_temporal
          WHERE environment_id = ${owner.environmentId}
            AND owner_scope = ${owner.ownerScope}
            AND lineage_id = ${lineageId}
        `.pipe(Effect.orDie);
        const hadReminder =
          existing.reminderState === "fired" ||
          existing.reminderState === "snoozed" ||
          existing.reminderState === "armed";
        return {
          item: null,
          cleared: true,
          lineageId,
          ...(hadReminder ? { resolvedReminder: "cleared" as const } : {}),
        };
      }

      const patch = input.temporal;
      const rawStartAt = patch.startAt === undefined ? (existing?.startAt ?? null) : patch.startAt;
      const rawEndAt = patch.endAt === undefined ? (existing?.endAt ?? null) : patch.endAt;
      const rawDueAt = patch.dueAt === undefined ? (existing?.dueAt ?? null) : patch.dueAt;
      const startAt = rawStartAt === null ? null : normalizeIsoToUtc(rawStartAt);
      const endAt = rawEndAt === null ? null : normalizeIsoToUtc(rawEndAt);
      const dueAt = rawDueAt === null ? null : normalizeIsoToUtc(rawDueAt);
      if (
        (rawStartAt !== null && startAt === null) ||
        (rawEndAt !== null && endAt === null) ||
        (rawDueAt !== null && dueAt === null)
      ) {
        return yield* new SilanMemoryTemporalError({ reason: "invalidSchedule" });
      }
      if (startAt !== null && endAt !== null && Date.parse(endAt) < Date.parse(startAt)) {
        return yield* new SilanMemoryTemporalError({ reason: "invalidSchedule" });
      }
      const timezone = patch.timezone ?? existing?.timezone ?? "UTC";
      if (!isValidIanaTimeZone(timezone)) {
        return yield* new SilanMemoryTemporalError({ reason: "invalidSchedule" });
      }
      const allDay = patch.allDay === undefined ? (existing?.allDay ?? 0) : Number(patch.allDay);
      const fuzzyWhen =
        patch.fuzzyWhen === undefined
          ? (existing?.fuzzyWhen ?? null)
          : normalizeOptionalTemporalText(patch.fuzzyWhen, SILAN_TEMPORAL_FUZZY_WHEN_MAX_LENGTH);
      const nextStep =
        patch.nextStep === undefined
          ? (existing?.nextStep ?? null)
          : normalizeOptionalTemporalText(patch.nextStep, SILAN_TEMPORAL_NEXT_STEP_MAX_LENGTH);
      const recurrenceJson =
        patch.recurrence === undefined
          ? (existing?.recurrenceJson ?? null)
          : patch.recurrence === null
            ? null
            : encodeRecurrenceJson(patch.recurrence);

      const hasFixedDate = startAt !== null || dueAt !== null;
      const timeStatus: SilanMemoryTimeStatus =
        patch.timeStatus ?? existing?.timeStatus ?? (hasFixedDate ? "todo" : "in_progress");
      const completedAt =
        timeStatus === "done"
          ? (existing?.completedAt ?? now)
          : timeStatus === "todo" || timeStatus === "in_progress"
            ? null
            : (existing?.completedAt ?? null);

      const rawRemindAt =
        patch.remindAt === undefined ? (existing?.remindAt ?? null) : patch.remindAt;
      const remindAt = rawRemindAt === null ? null : normalizeIsoToUtc(rawRemindAt);
      if (rawRemindAt !== null && remindAt === null) {
        return yield* new SilanMemoryTemporalError({ reason: "invalidSchedule" });
      }

      // Candidates never arm alarms silently (D-06 / concept §1.4).
      let reminderState: SilanMemoryReminderState;
      let snoozedUntil: string | null = existing?.snoozedUntil ?? null;
      let lastFiredAt: string | null = existing?.lastFiredAt ?? null;
      if (timeStatus === "done" || timeStatus === "cancelled") {
        reminderState = "dismissed";
        snoozedUntil = null;
      } else if (patch.remindAt !== undefined) {
        if (remindAt === null || entryRow.status === "candidate") {
          reminderState = "none";
          snoozedUntil = null;
        } else {
          reminderState = "armed";
          snoozedUntil = null;
          lastFiredAt = null;
        }
      } else if (existing) {
        reminderState = entryRow.status === "candidate" ? "none" : existing.reminderState;
      } else {
        reminderState = "none";
      }

      const nextRemindAt = computeNextRemindAt({ remindAt, snoozedUntil, reminderState });
      const sortAt = computeSortAt({ startAt, dueAt });
      const occurrenceIndex = existing?.occurrenceIndex ?? 0;
      const migratedFromSpaceId = existing?.migratedFromSpaceId ?? null;

      yield* sql`
        INSERT INTO silan_memory_temporal (
          environment_id, owner_scope, lineage_id, time_status,
          start_at, end_at, due_at, all_day, timezone,
          fuzzy_when, recurrence_json, next_step,
          remind_at, snoozed_until, next_remind_at, reminder_state, last_fired_at,
          completed_at, occurrence_index, prev_snapshot_json, migrated_from_space_id,
          sort_at, updated_at
        ) VALUES (
          ${owner.environmentId}, ${owner.ownerScope}, ${lineageId}, ${timeStatus},
          ${startAt}, ${endAt}, ${dueAt}, ${allDay}, ${timezone},
          ${fuzzyWhen}, ${recurrenceJson}, ${nextStep},
          ${remindAt}, ${snoozedUntil}, ${nextRemindAt}, ${reminderState}, ${lastFiredAt},
          ${completedAt}, ${occurrenceIndex}, ${null}, ${migratedFromSpaceId},
          ${sortAt}, ${now}
        )
        ON CONFLICT (environment_id, owner_scope, lineage_id) DO UPDATE SET
          time_status = excluded.time_status,
          start_at = excluded.start_at,
          end_at = excluded.end_at,
          due_at = excluded.due_at,
          all_day = excluded.all_day,
          timezone = excluded.timezone,
          fuzzy_when = excluded.fuzzy_when,
          recurrence_json = excluded.recurrence_json,
          next_step = excluded.next_step,
          remind_at = excluded.remind_at,
          snoozed_until = excluded.snoozed_until,
          next_remind_at = excluded.next_remind_at,
          reminder_state = excluded.reminder_state,
          last_fired_at = excluded.last_fired_at,
          completed_at = excluded.completed_at,
          prev_snapshot_json = NULL,
          sort_at = excluded.sort_at,
          updated_at = excluded.updated_at
      `.pipe(Effect.orDie);

      const saved = yield* loadTemporalRow(owner, lineageId);
      if (!saved) return yield* Effect.die("Silan memory temporal upsert returned no row.");
      const entry = entryFromRow(entryRow);
      const spaceTitle = yield* loadSpaceTitle(owner, entrySpaceId(entry.scope));
      const resolvedReminder: SilanMemoryReminderResolution | undefined =
        existing?.reminderState === "fired" && reminderState !== "fired"
          ? timeStatus === "done"
            ? "done"
            : timeStatus === "cancelled"
              ? "cancelled"
              : reminderState === "none"
                ? "muted"
                : undefined
          : undefined;
      return {
        item: {
          entry,
          temporal: facetFromRow(saved, now),
          spaceTitle,
        },
        cleared: false,
        lineageId,
        ...(resolvedReminder ? { resolvedReminder } : {}),
      };
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const mutateTemporal = Effect.fn("SilanMemoryTemporal.mutateTemporal")(
    function* (
      owner: SilanMemoryOwner,
      input: {
        readonly memoryId: SilanMemoryId;
        readonly change: SilanMemoryTemporalAction;
        readonly now?: string | undefined;
      },
    ): Effect.fn.Return<
      {
        readonly item: SilanAgendaItem;
        readonly undo?: SilanMemoryTemporalUndo | undefined;
        readonly resolvedReminder?: SilanMemoryReminderResolution | undefined;
      },
      SilanMemoryTemporalError
    > {
      const entryRow = yield* loadLatestEntryForMemory(owner, input.memoryId);
      if (!entryRow) {
        return yield* new SilanMemoryTemporalError({ reason: "notFound" });
      }
      const lineageId = SilanMemoryId.make(entryRow.lineageId);
      const existing = yield* loadTemporalRow(owner, lineageId);
      if (!existing) {
        return yield* new SilanMemoryTemporalError({ reason: "temporalNotFound" });
      }
      const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
      const { change } = input;

      if (change.action === "undo") {
        if (existing.prevSnapshotJson === null) {
          return yield* new SilanMemoryTemporalError({ reason: "undoUnavailable" });
        }
        const decoded = decodeUndoSnapshotOption(existing.prevSnapshotJson);
        if (Option.isNone(decoded) || decoded.value.undoId !== change.undoId) {
          return yield* new SilanMemoryTemporalError({ reason: "undoUnavailable" });
        }
        if (Date.parse(now) > Date.parse(decoded.value.expiresAt)) {
          return yield* new SilanMemoryTemporalError({ reason: "undoExpired" });
        }
        const prev = decoded.value.previous;
        yield* sql`
          UPDATE silan_memory_temporal
          SET
            time_status = ${prev.timeStatus},
            start_at = ${prev.startAt},
            end_at = ${prev.endAt},
            due_at = ${prev.dueAt},
            all_day = ${prev.allDay},
            timezone = ${prev.timezone},
            fuzzy_when = ${prev.fuzzyWhen},
            recurrence_json = ${prev.recurrenceJson},
            next_step = ${prev.nextStep},
            remind_at = ${prev.remindAt},
            snoozed_until = ${prev.snoozedUntil},
            next_remind_at = ${prev.nextRemindAt},
            reminder_state = ${prev.reminderState},
            last_fired_at = ${prev.lastFiredAt},
            completed_at = ${prev.completedAt},
            occurrence_index = ${prev.occurrenceIndex},
            prev_snapshot_json = NULL,
            sort_at = ${prev.sortAt},
            updated_at = ${now}
          WHERE environment_id = ${owner.environmentId}
            AND owner_scope = ${owner.ownerScope}
            AND lineage_id = ${lineageId}
        `.pipe(Effect.orDie);
        const restored = yield* loadTemporalRow(owner, lineageId);
        if (!restored) return yield* Effect.die("Restored temporal row missing.");
        const entry = entryFromRow(entryRow);
        const spaceTitle = yield* loadSpaceTitle(owner, entrySpaceId(entry.scope));
        return {
          item: { entry, temporal: facetFromRow(restored, now), spaceTitle },
        };
      }

      const undoId = yield* random.uuidV4();
      const snapshot = captureUndoSnapshot(existing, undoId, now);
      const snapshotJson = encodeUndoSnapshot(snapshot);
      const currentFacet = facetFromRow(existing, now);

      let nextTimeStatus: SilanMemoryTimeStatus = existing.timeStatus;
      let nextStartAt: string | null = existing.startAt;
      let nextEndAt: string | null = existing.endAt;
      let nextDueAt: string | null = existing.dueAt;
      let nextRemindAtField: string | null = existing.remindAt;
      let nextSnoozedUntil: string | null = existing.snoozedUntil;
      let nextReminderState: SilanMemoryReminderState = existing.reminderState;
      let nextLastFiredAt: string | null = existing.lastFiredAt;
      let nextCompletedAt: string | null = existing.completedAt;
      let nextOccurrenceIndex = existing.occurrenceIndex;
      let resolvedReminder: SilanMemoryReminderResolution | undefined;

      switch (change.action) {
        case "complete": {
          if (existing.timeStatus === "done" || existing.timeStatus === "cancelled") {
            return yield* new SilanMemoryTemporalError({ reason: "invalidTransition" });
          }
          const advanced = advanceTemporalOccurrence(currentFacet);
          if (!advanced.exhausted) {
            nextStartAt = advanced.startAt;
            nextEndAt = advanced.endAt;
            nextDueAt = advanced.dueAt;
            nextRemindAtField = advanced.remindAt;
            nextSnoozedUntil = null;
            nextLastFiredAt = null;
            nextCompletedAt = now;
            nextOccurrenceIndex = existing.occurrenceIndex + 1;
            nextTimeStatus = existing.timeStatus === "in_progress" ? "in_progress" : "todo";
            nextReminderState =
              advanced.remindAt !== null && entryRow.status !== "candidate" ? "armed" : "none";
          } else {
            nextTimeStatus = "done";
            nextCompletedAt = now;
            nextSnoozedUntil = null;
            nextReminderState = "dismissed";
          }
          if (
            existing.reminderState === "fired" ||
            existing.reminderState === "snoozed" ||
            existing.reminderState === "armed"
          ) {
            resolvedReminder = "done";
          }
          break;
        }
        case "reopen": {
          if (existing.timeStatus !== "done" && existing.timeStatus !== "cancelled") {
            return yield* new SilanMemoryTemporalError({ reason: "invalidTransition" });
          }
          const hasDate = existing.startAt !== null || existing.dueAt !== null;
          nextTimeStatus = hasDate ? "todo" : "in_progress";
          nextCompletedAt = null;
          nextSnoozedUntil = null;
          if (
            existing.remindAt !== null &&
            Date.parse(existing.remindAt) > Date.parse(now) &&
            entryRow.status !== "candidate"
          ) {
            nextReminderState = "armed";
          } else {
            nextReminderState = "none";
          }
          break;
        }
        case "cancel": {
          if (existing.timeStatus === "cancelled") {
            return yield* new SilanMemoryTemporalError({ reason: "invalidTransition" });
          }
          nextTimeStatus = "cancelled";
          nextSnoozedUntil = null;
          nextReminderState = "dismissed";
          if (
            existing.reminderState === "fired" ||
            existing.reminderState === "snoozed" ||
            existing.reminderState === "armed"
          ) {
            resolvedReminder = "cancelled";
          }
          break;
        }
        case "snooze": {
          if (existing.timeStatus === "done" || existing.timeStatus === "cancelled") {
            return yield* new SilanMemoryTemporalError({ reason: "invalidTransition" });
          }
          const normalizedUntil = normalizeIsoToUtc(change.until);
          if (normalizedUntil === null || Date.parse(normalizedUntil) <= Date.parse(now)) {
            return yield* new SilanMemoryTemporalError({ reason: "invalidSchedule" });
          }
          if (entryRow.status === "candidate") {
            return yield* new SilanMemoryTemporalError({ reason: "invalidTransition" });
          }
          nextSnoozedUntil = normalizedUntil;
          nextReminderState = "snoozed";
          if (existing.reminderState === "fired" || existing.reminderState === "snoozed") {
            resolvedReminder = "snoozed";
          }
          break;
        }
        case "unsnooze": {
          if (existing.reminderState !== "snoozed" && existing.snoozedUntil === null) {
            return yield* new SilanMemoryTemporalError({ reason: "invalidTransition" });
          }
          nextSnoozedUntil = null;
          if (existing.remindAt === null || entryRow.status === "candidate") {
            nextReminderState = "none";
          } else if (Date.parse(existing.remindAt) > Date.parse(now)) {
            nextReminderState = "armed";
          } else {
            nextReminderState = "fired";
            nextLastFiredAt = existing.lastFiredAt ?? now;
          }
          break;
        }
        case "muteReminder": {
          nextRemindAtField = null;
          nextSnoozedUntil = null;
          nextReminderState = "none";
          if (
            existing.reminderState === "fired" ||
            existing.reminderState === "snoozed" ||
            existing.reminderState === "armed"
          ) {
            resolvedReminder = "muted";
          }
          break;
        }
        case "setReminder": {
          if (
            existing.timeStatus === "done" ||
            existing.timeStatus === "cancelled" ||
            entryRow.status === "candidate"
          ) {
            return yield* new SilanMemoryTemporalError({ reason: "invalidTransition" });
          }
          const normalizedRemindAt = normalizeIsoToUtc(change.remindAt);
          if (normalizedRemindAt === null) {
            return yield* new SilanMemoryTemporalError({ reason: "invalidSchedule" });
          }
          nextRemindAtField = normalizedRemindAt;
          nextSnoozedUntil = null;
          nextLastFiredAt = null;
          nextReminderState = "armed";
          break;
        }
      }

      const nextRemindAt = computeNextRemindAt({
        remindAt: nextRemindAtField,
        snoozedUntil: nextSnoozedUntil,
        reminderState: nextReminderState,
      });
      const nextSortAt = computeSortAt({ startAt: nextStartAt, dueAt: nextDueAt });

      yield* sql`
        UPDATE silan_memory_temporal
        SET
          time_status = ${nextTimeStatus},
          start_at = ${nextStartAt},
          end_at = ${nextEndAt},
          due_at = ${nextDueAt},
          remind_at = ${nextRemindAtField},
          snoozed_until = ${nextSnoozedUntil},
          next_remind_at = ${nextRemindAt},
          reminder_state = ${nextReminderState},
          last_fired_at = ${nextLastFiredAt},
          completed_at = ${nextCompletedAt},
          occurrence_index = ${nextOccurrenceIndex},
          prev_snapshot_json = ${snapshotJson},
          sort_at = ${nextSortAt},
          updated_at = ${now}
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND lineage_id = ${lineageId}
      `.pipe(Effect.orDie);

      const updated = yield* loadTemporalRow(owner, lineageId);
      if (!updated) return yield* Effect.die("Updated temporal row missing.");
      const entry = entryFromRow(entryRow);
      const spaceTitle = yield* loadSpaceTitle(owner, entrySpaceId(entry.scope));
      return {
        item: { entry, temporal: facetFromRow(updated, now), spaceTitle },
        undo: {
          undoId: snapshot.undoId,
          expiresAt: IsoDateTime.make(snapshot.expiresAt),
        },
        ...(resolvedReminder ? { resolvedReminder } : {}),
      };
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const listAgenda = Effect.fn("SilanMemoryTemporal.listAgenda")(function* (
    owner: SilanMemoryOwner,
    input: SilanListAgendaInput & {
      readonly actor?: SilanMemoryAccessActor | undefined;
      readonly includeInactiveForUser?: boolean | undefined;
      readonly defaultWindow?: boolean | undefined;
      readonly now?: string | undefined;
    } = {},
  ): Effect.fn.Return<SilanListAgendaResult> {
    const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
    const actor: SilanMemoryAccessActor = input.actor ?? { kind: "user" };
    const limit = Math.min(Math.max(1, input.limit ?? 100), 200);
    const includeUndated = input.includeUndated ?? true;
    const statuses = input.statuses;
    const normalizedFrom =
      input.from !== undefined ? (normalizeIsoToUtc(input.from) ?? input.from) : undefined;
    const normalizedTo =
      input.to !== undefined ? (normalizeIsoToUtc(input.to) ?? input.to) : undefined;
    const useDefaultWindow =
      (input.defaultWindow ?? actor.kind === "silan") &&
      normalizedFrom === undefined &&
      normalizedTo === undefined;
    const defaultWindowEnd = useDefaultWindow
      ? DateTime.formatIso(DateTime.add(DateTime.makeUnsafe(now), { days: 14 }))
      : undefined;

    const rows = yield* sql<JoinedAgendaRow>`
      SELECT ${entryColumns}, ${joinedTemporalColumns}
      FROM silan_memory_temporal t
      JOIN silan_memory_entries e
        ON e.environment_id = t.environment_id
        AND e.owner_scope = t.owner_scope
        AND e.lineage_id = t.lineage_id
        AND e.status <> 'superseded'
      LEFT JOIN silan_spaces sp
        ON sp.environment_id = e.environment_id
        AND sp.owner_scope = e.owner_scope
        AND sp.space_id = e.space_id
      WHERE t.environment_id = ${owner.environmentId}
        AND t.owner_scope = ${owner.ownerScope}
        ${statuses && statuses.length > 0 ? sql`AND t.time_status IN ${sql.in(statuses)}` : sql``}
        ${input.scopeKind !== undefined ? sql`AND e.scope_kind = ${input.scopeKind}` : sql``}
        ${
          input.spaceId === undefined
            ? sql``
            : input.spaceId === null
              ? sql`AND e.space_id IS NULL`
              : sql`AND e.space_id = ${input.spaceId}`
        }
        ${input.onlyDueReminders ? sql`AND t.reminder_state = 'fired'` : sql``}
        ${
          useDefaultWindow && defaultWindowEnd !== undefined
            ? includeUndated
              ? sql`AND (
                  (t.sort_at IS NOT NULL AND t.sort_at <= ${defaultWindowEnd})
                  OR (t.sort_at IS NULL AND t.time_status = 'in_progress')
                )`
              : sql`AND t.sort_at IS NOT NULL AND t.sort_at <= ${defaultWindowEnd}`
            : normalizedFrom !== undefined || normalizedTo !== undefined
              ? sql`AND (
                  ${includeUndated ? sql`t.sort_at IS NULL OR (` : sql`t.sort_at IS NOT NULL AND (`}
                  1 = 1
                  ${normalizedFrom !== undefined ? sql`AND t.sort_at >= ${normalizedFrom}` : sql``}
                  ${normalizedTo !== undefined ? sql`AND t.sort_at <= ${normalizedTo}` : sql``}
                  )
                )`
              : includeUndated
                ? sql``
                : sql`AND t.sort_at IS NOT NULL`
        }
      ORDER BY
        (t.reminder_state = 'fired') DESC,
        (t.sort_at IS NULL) ASC,
        t.sort_at ASC,
        t.updated_at DESC
    `.pipe(Effect.orDie);

    // Deduplicate by lineage in case a lineage ever has more than one non-superseded row, keeping highest revision.
    const bestByLineage = new Map<string, JoinedAgendaRow>();
    for (const row of rows) {
      const prev = bestByLineage.get(row.lineageId);
      if (!prev || row.revision > prev.revision) {
        bestByLineage.set(row.lineageId, row);
      }
    }

    const items: SilanAgendaItem[] = [];
    let firedRemindersCount = 0;
    let overdueCount = 0;

    for (const row of bestByLineage.values()) {
      const entry = entryFromRow(row);
      const decision = canAccessMemory(entry, actor, {
        now,
        includeInactiveForUser: input.includeInactiveForUser ?? false,
      });
      if (!decision.allowed) continue;
      const temporal = facetFromRow(temporalRowFromJoined(row), now);
      if (temporal.reminderState === "fired") firedRemindersCount += 1;
      if (temporal.overdue) overdueCount += 1;
      items.push({
        entry,
        temporal,
        spaceTitle: row.spaceTitle ?? null,
      });
    }

    items.sort((a, b) => {
      const aUrgent = a.temporal.reminderState === "fired" || a.temporal.overdue ? 0 : 1;
      const bUrgent = b.temporal.reminderState === "fired" || b.temporal.overdue ? 0 : 1;
      if (aUrgent !== bUrgent) return aUrgent - bUrgent;
      if (a.temporal.sortAt !== null && b.temporal.sortAt !== null) {
        const cmp = a.temporal.sortAt.localeCompare(b.temporal.sortAt);
        if (cmp !== 0) return cmp;
      } else if (a.temporal.sortAt !== null) {
        return -1;
      } else if (b.temporal.sortAt !== null) {
        return 1;
      }
      return b.temporal.updatedAt.localeCompare(a.temporal.updatedAt);
    });

    return {
      items: items.slice(0, limit),
      firedRemindersCount,
      overdueCount,
    };
  });

  const listUpcoming = Effect.fn("SilanMemoryTemporal.listUpcoming")(function* (
    owner: SilanMemoryOwner,
    input: {
      readonly actor: SilanMemoryAccessActor;
      readonly limit?: number | undefined;
      readonly now?: string | undefined;
    },
  ): Effect.fn.Return<ReadonlyArray<SilanUpcomingItem>> {
    const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
    const nowMs = Date.parse(now);
    const cap = Math.min(
      Math.max(1, input.limit ?? SILAN_TEMPORAL_UPCOMING_MAX_LIMIT),
      SILAN_TEMPORAL_UPCOMING_MAX_LIMIT,
    );

    const { items } = yield* listAgenda(owner, {
      actor: input.actor,
      statuses: ["todo", "in_progress"],
      includeUndated: true,
      includeInactiveForUser: false,
      limit: 100,
      now,
    });

    const urgent: SilanAgendaItem[] = [];
    const next72h: SilanAgendaItem[] = [];
    const inProgressNextStep: SilanAgendaItem[] = [];
    const seen = new Set<string>();

    for (const item of items) {
      const { temporal } = item;
      const refIso = temporal.dueAt ?? temporal.endAt ?? temporal.startAt;
      const refMs = refIso !== null ? Date.parse(refIso) : null;

      const isRecentOverdue =
        temporal.overdue && refMs !== null && nowMs - refMs <= FOURTEEN_DAYS_MS;
      if (temporal.reminderState === "fired" || isRecentOverdue) {
        urgent.push(item);
        seen.add(temporal.lineageId);
        continue;
      }
      if (
        temporal.sortAt !== null &&
        Date.parse(temporal.sortAt) >= nowMs &&
        Date.parse(temporal.sortAt) <= nowMs + SEVENTY_TWO_HOURS_MS
      ) {
        next72h.push(item);
        seen.add(temporal.lineageId);
        continue;
      }
    }

    for (const item of items) {
      if (seen.has(item.temporal.lineageId)) continue;
      if (item.temporal.timeStatus === "in_progress" && item.temporal.nextStep !== null) {
        inProgressNextStep.push(item);
      }
    }

    urgent.sort((a, b) => (a.temporal.sortAt ?? "").localeCompare(b.temporal.sortAt ?? ""));
    next72h.sort((a, b) => (a.temporal.sortAt ?? "").localeCompare(b.temporal.sortAt ?? ""));
    inProgressNextStep.sort((a, b) => b.temporal.updatedAt.localeCompare(a.temporal.updatedAt));

    const selected = [...urgent, ...next72h, ...inProgressNextStep.slice(0, 2)].slice(0, cap);

    return selected.map(({ entry, temporal, spaceTitle }) => ({
      memoryId: entry.id,
      lineageId: entry.lineageId,
      summary: entry.summary,
      timeStatus: temporal.timeStatus,
      startAt: temporal.startAt,
      endAt: temporal.endAt,
      dueAt: temporal.dueAt,
      allDay: temporal.allDay,
      timezone: temporal.timezone,
      fuzzyWhen: temporal.fuzzyWhen,
      nextStep: temporal.nextStep,
      reminderState: temporal.reminderState,
      overdue: temporal.overdue,
      scope: entry.scope,
      spaceTitle: spaceTitle ?? null,
    }));
  });

  const exportIcs = Effect.fn("SilanMemoryTemporal.exportIcs")(function* (
    owner: SilanMemoryOwner,
    input: SilanExportAgendaIcsInput & { readonly now?: string | undefined } = {},
  ): Effect.fn.Return<SilanExportAgendaIcsResult> {
    const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
    const { items } = yield* listAgenda(owner, {
      actor: { kind: "user" },
      ...(input.from !== undefined ? { from: input.from } : {}),
      ...(input.to !== undefined ? { to: input.to } : {}),
      ...(input.spaceId !== undefined ? { spaceId: input.spaceId } : {}),
      statuses: input.statuses ?? ["todo", "in_progress"],
      includeUndated: true,
      includeInactiveForUser: false,
      limit: 200,
      now,
    });
    return exportAgendaToIcs(items, {
      dtStampIso: now,
      includeSensitive: input.includeSensitive,
      includeCommemorative: input.includeCommemorative,
    });
  });

  const claimDueReminders = Effect.fn("SilanMemoryTemporal.claimDueReminders")(function* (
    nowIso?: string,
  ): Effect.fn.Return<ReadonlyArray<ClaimedOwnerReminders>> {
    const now = nowIso ?? DateTime.formatIso(yield* DateTime.now);
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const dueRows = yield* sql<JoinedAgendaRow & { readonly ownerPrincipalId: string }>`
            SELECT ${entryColumns}, ${joinedTemporalColumns}, st.owner_principal_id AS ownerPrincipalId
            FROM silan_memory_temporal t
            JOIN silan_scope_states st
              ON st.environment_id = t.environment_id
              AND st.owner_scope = t.owner_scope
            JOIN silan_memory_entries e
              ON e.environment_id = t.environment_id
              AND e.owner_scope = t.owner_scope
              AND e.lineage_id = t.lineage_id
              AND e.status = 'active'
              AND (e.expires_at IS NULL OR e.expires_at > ${now})
            LEFT JOIN silan_spaces sp
              ON sp.environment_id = e.environment_id
              AND sp.owner_scope = e.owner_scope
              AND sp.space_id = e.space_id
            WHERE t.reminder_state IN ('armed', 'snoozed')
              AND t.next_remind_at IS NOT NULL
              AND t.next_remind_at <= ${now}
              AND t.time_status IN ('todo', 'in_progress')
              AND (
                e.space_id IS NULL
                OR sp.space_id IS NULL
                OR (sp.adopted = 1 AND sp.status = 'active')
              )
            ORDER BY t.next_remind_at ASC, t.lineage_id ASC
          `;

          if (dueRows.length === 0) return [];

          const byOwner = new Map<
            string,
            {
              readonly owner: SilanMemoryOwner & { readonly principalId: SilanPrincipalId };
              readonly reminders: SilanMemoryReminderPayload[];
            }
          >();

          for (const row of dueRows) {
            const updated = yield* sql<{ readonly lineageId: string }>`
              UPDATE silan_memory_temporal
              SET
                reminder_state = 'fired',
                last_fired_at = ${now},
                next_remind_at = NULL,
                snoozed_until = NULL,
                updated_at = ${now}
              WHERE environment_id = ${row.environmentId}
                AND owner_scope = ${row.ownerScope}
                AND lineage_id = ${row.temporalLineageId}
                AND reminder_state IN ('armed', 'snoozed')
                AND next_remind_at IS NOT NULL
                AND next_remind_at <= ${now}
              RETURNING lineage_id AS lineageId
            `;
            if (updated.length === 0) continue;

            const entry = entryFromRow(row);
            const facet = facetFromRow(
              {
                ...temporalRowFromJoined(row),
                reminderState: "fired",
                lastFiredAt: now,
                nextRemindAt: null,
                snoozedUntil: null,
                updatedAt: now,
              },
              now,
            );
            const payload = decodeReminderPayload({
              memoryId: entry.id,
              lineageId: entry.lineageId,
              summary: entry.summary,
              body: entry.body,
              scope: entry.scope,
              spaceTitle: row.spaceTitle ?? null,
              conversationId: entry.conversationId ?? null,
              timeStatus: facet.timeStatus,
              startAt: facet.startAt,
              endAt: facet.endAt,
              dueAt: facet.dueAt,
              allDay: facet.allDay,
              timezone: facet.timezone,
              fuzzyWhen: facet.fuzzyWhen,
              nextStep: facet.nextStep,
              remindAt: facet.remindAt,
              snoozedUntil:
                row.temporalSnoozedUntil !== null
                  ? IsoDateTime.make(row.temporalSnoozedUntil)
                  : null,
              firedAt: IsoDateTime.make(now),
              overdue: facet.overdue,
              hasRecurrence: facet.recurrence !== null,
            });

            const key = `${row.environmentId}\0${row.ownerScope}`;
            let group = byOwner.get(key);
            if (!group) {
              group = {
                owner: {
                  environmentId: EnvironmentId.make(row.environmentId),
                  ownerScope: SilanScopeId.make(row.ownerScope),
                  principalId: SilanPrincipalId.make(row.ownerPrincipalId),
                },
                reminders: [],
              };
              byOwner.set(key, group);
            }
            group.reminders.push(payload);
          }

          return [...byOwner.values()];
        }),
      )
      .pipe(Effect.catchTags({ SqlError: Effect.die }));
  });

  return {
    getByLineage,
    getManyByLineages,
    setTemporal,
    mutateTemporal,
    listAgenda,
    listUpcoming,
    exportIcs,
    claimDueReminders,
  };
});

export class SilanMemoryTemporal extends Context.Service<
  SilanMemoryTemporal,
  Effect.Success<typeof make>
>()("t3/silan/memory/SilanMemoryTemporal") {}

export const layer = Layer.effect(SilanMemoryTemporal, make);
