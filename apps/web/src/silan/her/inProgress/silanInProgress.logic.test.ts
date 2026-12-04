// @effect-diagnostics globalDate:off -- Unit tests pass explicit local calendar Dates for deterministic grouping and calendar grids.
import { EnvironmentId, IsoDateTime } from "@t3tools/contracts";
import {
  SilanMemoryId,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import type { SilanAgendaItem } from "@t3tools/contracts/silan/temporal";
import { describe, expect, it } from "vite-plus/test";

import {
  buildAllDayDateIso,
  buildDefaultReminderIso,
  buildMonthCalendarGrid,
  computeSnoozePresets,
  filterAgendaItemsByScope,
  groupAgendaItems,
  indexAgendaItemsByDate,
  isAgendaItemOverdue,
  resolveAgendaItemDateKey,
  toLocalDateKey,
} from "./silanInProgress.logic";

const ENV_ID = EnvironmentId.make("env-1");
const OWNER_SCOPE = SilanScopeId.make("s".repeat(32));
const PRINCIPAL_ID = SilanPrincipalId.make("p".repeat(32));
const SPACE_A = SilanSpaceId.make("a".repeat(32));
const SPACE_B = SilanSpaceId.make("b".repeat(32));

function localEndOfDayIso(year: number, month: number, day: number): IsoDateTime {
  return IsoDateTime.make(new Date(year, month - 1, day, 23, 59, 59, 0).toISOString());
}

function makeAgendaItem(overrides: {
  readonly id: string;
  readonly summary: string;
  readonly spaceId?: SilanSpaceId | null;
  readonly timeStatus?: SilanAgendaItem["temporal"]["timeStatus"];
  readonly startAt?: IsoDateTime | null;
  readonly dueAt?: IsoDateTime | null;
  readonly allDay?: boolean;
  readonly reminderState?: SilanAgendaItem["temporal"]["reminderState"];
  readonly overdue?: boolean;
  readonly updatedAt?: IsoDateTime;
  readonly completedAt?: IsoDateTime | null;
  readonly nextStep?: string | null;
}): SilanAgendaItem {
  const memId = SilanMemoryId.make(overrides.id.padEnd(32, "0"));
  const sortAt = overrides.startAt ?? overrides.dueAt ?? null;
  return {
    entry: {
      id: memId,
      lineageId: memId,
      environmentId: ENV_ID,
      ownerScope: OWNER_SCOPE,
      revision: SilanRevision.make(1),
      scope:
        overrides.spaceId != null
          ? { kind: "space", spaceId: overrides.spaceId }
          : { kind: "global" },
      conversationId: null,
      kind: "fact",
      origin: "userStated",
      author: { kind: "user", principalId: PRINCIPAL_ID },
      status: "active",
      sensitivity: "standard",
      confirmed: true,
      pinned: false,
      summary: overrides.summary,
      body: overrides.summary,
      source: null,
      evidenceQuote: null,
      reference: null,
      validFrom: "2026-11-28T00:00:00.000Z",
      validUntil: null,
      expiresAt: null,
      supersededBy: null,
      conflictWithId: null,
      consolidationBatchId: null,
      hitCount: 0,
      lastUsedAt: null,
      createdAt: "2026-11-28T00:00:00.000Z",
      updatedAt: "2026-11-28T00:00:00.000Z",
    },
    temporal: {
      lineageId: memId,
      timeStatus: overrides.timeStatus ?? "todo",
      startAt: overrides.startAt ?? null,
      endAt: null,
      dueAt: overrides.dueAt ?? null,
      allDay: overrides.allDay ?? true,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
      fuzzyWhen: null,
      recurrence: null,
      nextStep: overrides.nextStep ?? null,
      remindAt: null,
      snoozedUntil: null,
      nextRemindAt: null,
      reminderState: overrides.reminderState ?? "none",
      lastFiredAt: null,
      completedAt: overrides.completedAt ?? null,
      occurrenceIndex: 0,
      migratedFromSpaceId: null,
      sortAt,
      updatedAt: overrides.updatedAt ?? IsoDateTime.make("2026-12-01T10:00:00.000Z"),
      overdue: overrides.overdue ?? false,
    },
    spaceTitle: overrides.spaceId === SPACE_A ? "Silan Dev" : null,
  };
}

describe("silanInProgress.logic", () => {
  it("groups items into needsAttention, today, next7Days, later, undated, and finished", () => {
    const now = new Date(2026, 11, 2, 14, 0, 0); // 2026-12-02 14:00 local

    const overdueItem = makeAgendaItem({
      id: "overdue",
      summary: "Renew passport",
      dueAt: localEndOfDayIso(2026, 12, 1),
      overdue: true,
    });
    const firedUndated = makeAgendaItem({
      id: "fired",
      summary: "Call moving company",
      timeStatus: "in_progress",
      reminderState: "fired",
    });
    const todayItem = makeAgendaItem({
      id: "today",
      summary: "Finish smoke tests",
      dueAt: localEndOfDayIso(2026, 12, 2),
    });
    const next7Item = makeAgendaItem({
      id: "next7",
      summary: "Dentist visit",
      startAt: IsoDateTime.make(new Date(2026, 11, 4, 14, 0, 0).toISOString()),
      allDay: false,
    });
    const laterItem = makeAgendaItem({
      id: "later",
      summary: "Kyoto hotel cancellation deadline",
      dueAt: localEndOfDayIso(2026, 12, 14),
    });
    const undatedItem = makeAgendaItem({
      id: "undated",
      summary: "Moving apartment",
      timeStatus: "in_progress",
      nextStep: "Compare movers",
    });
    const doneItem = makeAgendaItem({
      id: "done",
      summary: "Tax deduction",
      dueAt: localEndOfDayIso(2026, 11, 30),
      timeStatus: "done",
      completedAt: IsoDateTime.make("2026-11-30T12:00:00.000Z"),
    });
    const cancelledItem = makeAgendaItem({
      id: "cancelled",
      summary: "Old draft",
      timeStatus: "cancelled",
    });

    const grouped = groupAgendaItems(
      [
        laterItem,
        undatedItem,
        doneItem,
        overdueItem,
        todayItem,
        cancelledItem,
        firedUndated,
        next7Item,
      ],
      now,
    );

    expect(grouped.needsAttention.map((i) => i.entry.summary)).toEqual([
      "Call moving company",
      "Renew passport",
    ]);
    expect(grouped.today.map((i) => i.entry.summary)).toEqual(["Finish smoke tests"]);
    expect(grouped.next7Days.map((i) => i.entry.summary)).toEqual(["Dentist visit"]);
    expect(grouped.later.map((i) => i.entry.summary)).toEqual([
      "Kyoto hotel cancellation deadline",
    ]);
    expect(grouped.undated.map((i) => i.entry.summary)).toEqual(["Moving apartment"]);
    expect(grouped.finished).toHaveLength(2);
    expect(grouped.activeCount).toBe(6);
    expect(grouped.overdueCount).toBe(1);
    expect(grouped.firedCount).toBe(1);
    expect(grouped.doneCount).toBe(1);
    expect(grouped.cancelledCount).toBe(1);
  });

  it("derives client-side overdue when clock passes due time even if server flag was false", () => {
    const now = new Date(2026, 11, 4, 10, 0, 0);
    const pastDue = makeAgendaItem({
      id: "past",
      summary: "Past due",
      dueAt: localEndOfDayIso(2026, 12, 3),
      overdue: false,
    });
    const donePastDue = makeAgendaItem({
      id: "donepast",
      summary: "Already done",
      dueAt: localEndOfDayIso(2026, 12, 3),
      timeStatus: "done",
      overdue: false,
    });
    const dueToday = makeAgendaItem({
      id: "duetoday",
      summary: "Due today",
      dueAt: buildAllDayDateIso("2026-12-04"),
      overdue: false,
    });

    expect(isAgendaItemOverdue(pastDue.temporal, now)).toBe(true);
    expect(isAgendaItemOverdue(donePastDue.temporal, now)).toBe(false);
    expect(isAgendaItemOverdue(dueToday.temporal, now)).toBe(false);
    expect(resolveAgendaItemDateKey(dueToday.temporal)).toBe("2026-12-04");
  });

  it("builds a Monday-first calendar grid and indexes non-cancelled items by local date", () => {
    // December 2026 starts on Tuesday -> leading Monday is 2026-11-30, ends on Sunday 2027-01-03 (35 cells).
    const grid = buildMonthCalendarGrid(2026, 11, "2026-12-02");
    expect(grid).toHaveLength(35);
    expect(grid[0]).toEqual({
      dateKey: "2026-11-30",
      day: 30,
      inCurrentMonth: false,
      isToday: false,
    });
    expect(grid[1]).toEqual({
      dateKey: "2026-12-01",
      day: 1,
      inCurrentMonth: true,
      isToday: false,
    });
    expect(grid[2]).toEqual({
      dateKey: "2026-12-02",
      day: 2,
      inCurrentMonth: true,
      isToday: true,
    });
    expect(grid.at(-1)).toEqual({
      dateKey: "2027-01-03",
      day: 3,
      inCurrentMonth: false,
      isToday: false,
    });

    const active = makeAgendaItem({
      id: "active",
      summary: "Dentist",
      dueAt: localEndOfDayIso(2026, 12, 4),
    });
    const cancelled = makeAgendaItem({
      id: "cancel",
      summary: "Dropped",
      dueAt: localEndOfDayIso(2026, 12, 4),
      timeStatus: "cancelled",
    });
    const indexed = indexAgendaItemsByDate([active, cancelled]);
    expect(indexed.get("2026-12-04")?.map((item) => item.entry.summary)).toEqual(["Dentist"]);
  });

  it("computes snooze presets and filters by scope cleanly", () => {
    const morning = new Date(2026, 11, 2, 10, 0, 0); // Wed 10:00
    const morningPresets = computeSnoozePresets(morning);
    expect(morningPresets.map((p) => p.kind)).toEqual([
      "oneHour",
      "todayEvening",
      "tomorrowMorning",
      "nextMonday",
    ]);
    expect(toLocalDateKey(morningPresets[3]!.date)).toBe("2026-12-07");

    const evening = new Date(2026, 11, 2, 17, 45, 0);
    const eveningPresets = computeSnoozePresets(evening);
    expect(eveningPresets.map((p) => p.kind)).toEqual(["oneHour", "tomorrowMorning", "nextMonday"]);

    const defaultRem = buildDefaultReminderIso("2026-12-05", morning);
    expect(toLocalDateKey(new Date(defaultRem))).toBe("2026-12-05");

    const globalItem = makeAgendaItem({ id: "g", summary: "Global" });
    const spaceAItem = makeAgendaItem({ id: "a", summary: "Space A", spaceId: SPACE_A });
    const spaceBItem = makeAgendaItem({ id: "b", summary: "Space B", spaceId: SPACE_B });
    expect(
      filterAgendaItemsByScope([globalItem, spaceAItem, spaceBItem], { kind: "global" }),
    ).toHaveLength(1);
    expect(
      filterAgendaItemsByScope([globalItem, spaceAItem, spaceBItem], {
        kind: "space",
        spaceId: SPACE_A,
      }).map((item) => item.entry.summary),
    ).toEqual(["Space A"]);
  });
});
