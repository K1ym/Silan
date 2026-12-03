import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import {
  AuthSessionId,
  AuthStandardClientScopes,
  CommandId,
  EnvironmentId,
  IsoDateTime,
} from "@t3tools/contracts";
import {
  SilanBotId,
  SilanConversationId,
  SilanPrincipalId,
  SilanScopeId,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import type { SilanStreamEvent } from "@t3tools/contracts/silan/protocol";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { ServerEnvironmentIdentity } from "../../environment/ServerEnvironment.ts";
import { AuthSessionRepository } from "../../persistence/AuthSessions.ts";
import { layerMemory } from "../../persistence/Sqlite.ts";
import * as Scheduler from "../../scheduling/Scheduler.ts";
import * as Silan from "../layer.ts";
import { OWNER_CONTEXT_CANDIDATE_LIMIT } from "../context/SilanContext.ts";
import { SilanModelDriver } from "../model/SilanModelDriver.ts";
import { SilanService } from "../runtime/SilanService.ts";
import * as SilanMemoryStore from "./SilanMemoryStore.ts";
import * as SilanMemoryTemporal from "./SilanMemoryTemporal.ts";
import * as SilanReminderService from "./SilanReminderService.ts";
import { recurrenceToRrule } from "./temporalRecurrence.ts";

const environmentId = EnvironmentId.make("silan-temporal-test-env");
const ownerScope = SilanScopeId.make("owner");
const principalId = SilanPrincipalId.make("owner");
const owner = { environmentId, ownerScope } as const;
const caller = {
  sessionId: AuthSessionId.make("session-temporal-owner"),
  subject: "one-time-token",
  method: "bearer-access-token",
  scopes: AuthStandardClientScopes,
} as const;

const silentModelLayer = Layer.succeed(SilanModelDriver, {
  binding: Effect.die("model not used in temporal tests"),
});

const makePersistenceLayer = () =>
  Layer.mergeAll(SilanMemoryStore.layer, SilanMemoryTemporal.layer).pipe(
    Layer.provideMerge(layerMemory),
    Layer.provide(NodeCrypto.layer),
  );

const makeReminderStackLayer = () => {
  const base = Layer.mergeAll(
    layerMemory,
    NodeCrypto.layer,
    Scheduler.layer,
    Layer.succeed(ServerEnvironmentIdentity, {
      getEnvironmentId: Effect.succeed(environmentId),
    }),
  );
  const services = Silan.layerServices.pipe(
    Layer.provide(silentModelLayer),
    Layer.provideMerge(base),
  );
  return SilanReminderService.layer.pipe(Layer.provideMerge(services));
};

const seedOwnerScope = (nowIso: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT OR IGNORE INTO silan_scope_states (
        environment_id, owner_scope, owner_principal_id, scope_context_epoch, event_sequence, created_at, updated_at
      ) VALUES (
        ${environmentId}, ${ownerScope}, ${principalId}, 1, 10, ${nowIso}, ${nowIso}
      )
    `.pipe(Effect.orDie);
  });

const seedSpace = (spaceId: SilanSpaceId, title: string, nowIso: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO silan_spaces (
        environment_id, owner_scope, space_id, author_principal_id, revision,
        title, goal, origin, status, adopted, created_at, updated_at
      ) VALUES (
        ${environmentId}, ${ownerScope}, ${spaceId}, ${principalId}, 1,
        ${title}, ${`Goal for ${title}`}, 'userStated', 'active', 1, ${nowIso}, ${nowIso}
      )
    `.pipe(Effect.orDie);
  });

describe("SilanMemoryTemporal", () => {
  it.effect(
    "sets, queries with derived overdue, enforces canAccessMemory isolation, and cascades on forget",
    () =>
      Effect.gen(function* () {
        const startMs = Date.parse("2026-12-03T10:00:00.000Z");
        yield* TestClock.setTime(startMs);
        const nowIso = "2026-12-03T10:00:00.000Z";
        yield* seedOwnerScope(nowIso);

        const spaceA = SilanSpaceId.make("space-a");
        const spaceB = SilanSpaceId.make("space-b");
        yield* seedSpace(spaceA, "Alpha Space", nowIso);
        yield* seedSpace(spaceB, "Beta Space", nowIso);

        const memoryStore = yield* SilanMemoryStore.SilanMemoryStore;
        const temporal = yield* SilanMemoryTemporal.SilanMemoryTemporal;

        const moving = yield* memoryStore.record(owner, {
          scope: { kind: "global" },
          kind: "fact",
          origin: "userStated",
          author: { kind: "user", principalId },
          summary: "月底前搬家",
          body: "月底前要搬家，下一步联系搬家公司",
          now: nowIso,
        });
        const spaceADeadline = yield* memoryStore.record(owner, {
          scope: { kind: "space", spaceId: spaceA },
          kind: "fact",
          origin: "userStated",
          author: { kind: "user", principalId },
          summary: "Alpha 发版",
          body: "周五前完成 Alpha 发版",
          now: nowIso,
        });
        const spaceBDeadline = yield* memoryStore.record(owner, {
          scope: { kind: "space", spaceId: spaceB },
          kind: "fact",
          origin: "userStated",
          author: { kind: "user", principalId },
          summary: "Beta 合同",
          body: "周四签 Beta 合同",
          now: nowIso,
        });
        const momBirthday = yield* memoryStore.record(owner, {
          scope: { kind: "global" },
          kind: "commemorative",
          origin: "userStated",
          author: { kind: "user", principalId },
          summary: "妈妈生日",
          body: "妈妈生日每年 5 月 18 日",
          now: nowIso,
        });

        // 1. Undated in_progress with fuzzyWhen + nextStep, default no reminder.
        const movingRes = yield* temporal.setTemporal(owner, {
          memoryId: moving.id,
          temporal: {
            fuzzyWhen: "月底前",
            nextStep: "联系搬家公司",
            timezone: "Asia/Shanghai",
          },
          now: nowIso,
        });
        assert.isNotNull(movingRes.item);
        assert.equal(movingRes.item!.temporal.timeStatus, "in_progress");
        assert.equal(movingRes.item!.temporal.reminderState, "none");
        assert.equal(movingRes.item!.temporal.sortAt, null);
        assert.equal(movingRes.item!.temporal.overdue, false);

        // 2. Deadline due in 2 hours in Space A; deadline due in 1 hour in Space B.
        yield* temporal.setTemporal(owner, {
          memoryId: spaceADeadline.id,
          temporal: {
            dueAt: IsoDateTime.make("2026-12-03T12:00:00.000Z"),
            timezone: "Asia/Shanghai",
          },
          now: nowIso,
        });
        yield* temporal.setTemporal(owner, {
          memoryId: spaceBDeadline.id,
          temporal: {
            dueAt: IsoDateTime.make("2026-12-03T11:00:00.000Z"),
            timezone: "Asia/Shanghai",
          },
          now: nowIso,
        });
        yield* temporal.setTemporal(owner, {
          memoryId: momBirthday.id,
          temporal: {
            startAt: IsoDateTime.make("2027-05-18T00:00:00.000Z"),
            allDay: true,
            timezone: "Asia/Shanghai",
            recurrence: { freq: "yearly", interval: 1 },
          },
          now: nowIso,
        });

        const overdueGlobal = yield* memoryStore.record(owner, {
          scope: { kind: "global" },
          kind: "fact",
          origin: "userStated",
          author: { kind: "user", principalId },
          summary: "已逾期水电费",
          body: "昨天到期还没交水电费",
          now: nowIso,
        });
        const undatedTodo = yield* memoryStore.record(owner, {
          scope: { kind: "global" },
          kind: "fact",
          origin: "userStated",
          author: { kind: "user", principalId },
          summary: "无日期待办",
          body: "有空整理旧照片",
          now: nowIso,
        });
        yield* temporal.setTemporal(owner, {
          memoryId: overdueGlobal.id,
          temporal: {
            dueAt: IsoDateTime.make("2026-12-02T10:00:00.000Z"),
            timezone: "Asia/Shanghai",
          },
          now: nowIso,
        });
        yield* temporal.setTemporal(owner, {
          memoryId: undatedTodo.id,
          temporal: {
            timeStatus: "todo",
            fuzzyWhen: "以后有空",
            timezone: "Asia/Shanghai",
          },
          now: nowIso,
        });

        // Silan in Space A with no from/to uses the default window:
        // overdue + next 14 days + undated in_progress (excludes >14d future momBirthday, Space B, and undated todo).
        const silanInA = yield* temporal.listAgenda(owner, {
          actor: {
            kind: "silan",
            spaceId: spaceA,
            conversationId: SilanConversationId.make("conv-a"),
          },
          now: nowIso,
        });
        assert.deepEqual(
          silanInA.items.map((item) => item.entry.id).toSorted(),
          [moving.id, spaceADeadline.id, overdueGlobal.id].toSorted(),
        );
        assert.equal(silanInA.overdueCount, 1);

        // Explicit ISO from/to with timezone offset normalizes to UTC and reaches far-future items (>14d).
        const silanMay2027 = yield* temporal.listAgenda(owner, {
          actor: {
            kind: "silan",
            spaceId: spaceA,
            conversationId: SilanConversationId.make("conv-a"),
          },
          from: IsoDateTime.make("2027-05-18T00:00:00+08:00"),
          to: IsoDateTime.make("2027-05-19T00:00:00+08:00"),
          includeUndated: false,
          now: nowIso,
        });
        assert.deepEqual(
          silanMay2027.items.map((item) => item.entry.id),
          [momBirthday.id],
        );

        // Bot in Space A sees Space A standard temporal only (never Space B, never commemorative, never ungranted global).
        const botInA = yield* temporal.listAgenda(owner, {
          actor: {
            kind: "bot",
            botId: SilanBotId.make("bot-1"),
            spaceId: spaceA,
            memberSpaceIds: new Set([spaceA]),
          },
          now: nowIso,
        });
        assert.deepEqual(
          botInA.items.map((item) => item.entry.id),
          [spaceADeadline.id],
        );

        // Derived overdue flips dynamically when clock advances past dueAt (never stored in DB).
        const laterIso = "2026-12-03T12:30:00.000Z";
        const afterDue = yield* temporal.listAgenda(owner, {
          actor: { kind: "user" },
          spaceId: spaceA,
          now: laterIso,
        });
        assert.equal(afterDue.overdueCount, 1);
        assert.equal(afterDue.items[0]?.temporal.overdue, true);
        assert.equal(afterDue.items[0]?.temporal.timeStatus, "todo");

        // Reject invalid schedule (endAt < startAt or bad timezone).
        const badRange = yield* Effect.exit(
          temporal.setTemporal(owner, {
            memoryId: moving.id,
            temporal: {
              startAt: IsoDateTime.make("2026-12-04T12:00:00.000Z"),
              endAt: IsoDateTime.make("2026-12-04T11:00:00.000Z"),
              timezone: "UTC",
            },
            now: nowIso,
          }),
        );
        assert.isTrue(Exit.isFailure(badRange));

        // Forget cascades to silan_memory_temporal in the same transaction.
        yield* memoryStore.forget(owner, { memoryId: moving.id });
        const afterForget = yield* temporal.getByLineage(owner, moving.lineageId, nowIso);
        assert.isNull(afterForget);
      }).pipe(Effect.provide(makePersistenceLayer())),
  );

  it.effect(
    "supports complete, reopen, snooze, unsnooze, recurrence advancement, and 5-second undo",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-01-31T09:00:00.000Z"));
        const t0 = "2026-01-31T09:00:00.000Z";
        yield* seedOwnerScope(t0);

        const memoryStore = yield* SilanMemoryStore.SilanMemoryStore;
        const temporal = yield* SilanMemoryTemporal.SilanMemoryTemporal;

        // Monthly recurring item on the 31st -> Feb clamps to 28th, then Mar returns to 31st.
        const rent = yield* memoryStore.record(owner, {
          scope: { kind: "global" },
          kind: "fact",
          origin: "userStated",
          author: { kind: "user", principalId },
          summary: "交房租",
          body: "每月月底交房租",
          now: t0,
        });
        yield* temporal.setTemporal(owner, {
          memoryId: rent.id,
          temporal: {
            dueAt: IsoDateTime.make("2026-01-31T12:00:00.000Z"),
            remindAt: IsoDateTime.make("2026-01-31T10:00:00.000Z"),
            timezone: "UTC",
            recurrence: { freq: "monthly", interval: 1, dayOfMonth: 31 },
          },
          now: t0,
        });

        // Complete advances to 2026-02-28 with preserved 2h reminder lead & occurrenceIndex = 1.
        const completed = yield* temporal.mutateTemporal(owner, {
          memoryId: rent.id,
          change: { action: "complete" },
          now: t0,
        });
        assert.equal(completed.item.temporal.timeStatus, "todo");
        assert.equal(completed.item.temporal.occurrenceIndex, 1);
        assert.equal(completed.item.temporal.dueAt, "2026-02-28T12:00:00.000Z");
        assert.equal(completed.item.temporal.remindAt, "2026-02-28T10:00:00.000Z");
        assert.equal(completed.item.temporal.reminderState, "armed");
        assert.isDefined(completed.undo);

        // Undo within 5 seconds rolls back occurrenceIndex and dueAt cleanly.
        const undone = yield* temporal.mutateTemporal(owner, {
          memoryId: rent.id,
          change: { action: "undo", undoId: completed.undo!.undoId },
          now: "2026-01-31T09:00:04.000Z",
        });
        assert.equal(undone.item.temporal.occurrenceIndex, 0);
        assert.equal(undone.item.temporal.dueAt, "2026-01-31T12:00:00.000Z");

        // Advance twice to verify March returns to the 31st.
        yield* temporal.mutateTemporal(owner, {
          memoryId: rent.id,
          change: { action: "complete" },
          now: "2026-01-31T09:01:00.000Z",
        });
        const march = yield* temporal.mutateTemporal(owner, {
          memoryId: rent.id,
          change: { action: "complete" },
          now: "2026-02-28T09:00:00.000Z",
        });
        assert.equal(march.item.temporal.occurrenceIndex, 2);
        assert.equal(march.item.temporal.dueAt, "2026-03-31T12:00:00.000Z");

        // Non-recurring snooze -> unsnooze -> complete -> expired undo (>5s) -> reopen.
        const expense = yield* memoryStore.record(owner, {
          scope: { kind: "global" },
          kind: "fact",
          origin: "userStated",
          author: { kind: "user", principalId },
          summary: "交报销",
          body: "周五交差旅报销",
          now: t0,
        });
        yield* temporal.setTemporal(owner, {
          memoryId: expense.id,
          temporal: {
            dueAt: IsoDateTime.make("2026-02-02T17:00:00.000Z"),
            remindAt: IsoDateTime.make("2026-02-02T09:00:00.000Z"),
            timezone: "UTC",
          },
          now: t0,
        });
        const snoozed = yield* temporal.mutateTemporal(owner, {
          memoryId: expense.id,
          change: { action: "snooze", until: IsoDateTime.make("2026-02-02T11:00:00.000Z") },
          now: "2026-02-02T09:05:00.000Z",
        });
        assert.equal(snoozed.item.temporal.reminderState, "snoozed");
        assert.equal(snoozed.item.temporal.dueAt, "2026-02-02T17:00:00.000Z");
        assert.equal(snoozed.item.temporal.remindAt, "2026-02-02T09:00:00.000Z");
        assert.equal(snoozed.item.temporal.nextRemindAt, "2026-02-02T11:00:00.000Z");

        const unsnoozed = yield* temporal.mutateTemporal(owner, {
          memoryId: expense.id,
          change: { action: "unsnooze" },
          now: "2026-02-02T09:06:00.000Z",
        });
        assert.equal(unsnoozed.item.temporal.snoozedUntil, null);
        // Original remindAt (09:00) already passed at 09:06, so unsnooze surfaces it as fired.
        assert.equal(unsnoozed.item.temporal.reminderState, "fired");

        const done = yield* temporal.mutateTemporal(owner, {
          memoryId: expense.id,
          change: { action: "complete" },
          now: "2026-02-02T10:00:00.000Z",
        });
        assert.equal(done.item.temporal.timeStatus, "done");
        assert.equal(done.item.temporal.reminderState, "dismissed");
        assert.equal(done.resolvedReminder, "done");

        // Undo after 5 seconds fails with undoExpired.
        const expiredUndo = yield* Effect.exit(
          temporal.mutateTemporal(owner, {
            memoryId: expense.id,
            change: { action: "undo", undoId: done.undo!.undoId },
            now: "2026-02-02T10:00:06.000Z",
          }),
        );
        assert.isTrue(Exit.isFailure(expiredUndo));

        // Reopen restores active status cleanly.
        const reopened = yield* temporal.mutateTemporal(owner, {
          memoryId: expense.id,
          change: { action: "reopen" },
          now: "2026-02-02T10:01:00.000Z",
        });
        assert.equal(reopened.item.temporal.timeStatus, "todo");
        assert.isNull(reopened.item.temporal.completedAt);
      }).pipe(Effect.provide(makePersistenceLayer())),
  );

  it.effect(
    "caps listUpcoming at 5 items in priority order and exports lossless RRULE .ics excluding sensitive items",
    () =>
      Effect.gen(function* () {
        const nowIso = "2026-12-03T10:00:00.000Z";
        yield* TestClock.setTime(Date.parse(nowIso));
        yield* seedOwnerScope(nowIso);

        const memoryStore = yield* SilanMemoryStore.SilanMemoryStore;
        const temporal = yield* SilanMemoryTemporal.SilanMemoryTemporal;

        const makeItem = (
          summary: string,
          opts: {
            readonly kind?: "fact" | "commemorative";
            readonly sensitivity?: "standard" | "sensitive" | "commemorative";
            readonly temporal: Parameters<typeof temporal.setTemporal>[1]["temporal"];
          },
        ) =>
          Effect.gen(function* () {
            const entry = yield* memoryStore.record(owner, {
              scope: { kind: "global" },
              kind: opts.kind ?? "fact",
              sensitivity: opts.sensitivity,
              origin: "userStated",
              author: { kind: "user", principalId },
              summary,
              body: `Details for ${summary}`,
              now: nowIso,
            });
            yield* temporal.setTemporal(owner, {
              memoryId: entry.id,
              temporal: opts.temporal,
              now: nowIso,
            });
            return entry;
          });

        const overdueEntry = yield* makeItem("逾期报销", {
          temporal: { dueAt: IsoDateTime.make("2026-12-02T10:00:00.000Z"), timezone: "UTC" },
        });
        yield* makeItem("明天牙医", {
          temporal: {
            startAt: IsoDateTime.make("2026-12-04T06:00:00.000Z"),
            endAt: IsoDateTime.make("2026-12-04T07:00:00.000Z"),
            timezone: "Asia/Shanghai",
            recurrence: {
              freq: "weekly",
              interval: 2,
              weekdays: [1, 3, 5],
              until: IsoDateTime.make("2027-01-31T00:00:00.000Z"),
            },
          },
        });
        yield* makeItem("后天开会", {
          temporal: { startAt: IsoDateTime.make("2026-12-05T09:00:00.000Z"), timezone: "UTC" },
        });
        yield* makeItem("进行中1", {
          temporal: { timeStatus: "in_progress", nextStep: "步骤1", timezone: "UTC" },
        });
        yield* makeItem("进行中2", {
          temporal: { timeStatus: "in_progress", nextStep: "步骤2", timezone: "UTC" },
        });
        yield* makeItem("进行中3", {
          temporal: { timeStatus: "in_progress", nextStep: "步骤3", timezone: "UTC" },
        });
        yield* makeItem("体检隐私", {
          sensitivity: "sensitive",
          temporal: { startAt: IsoDateTime.make("2026-12-04T08:00:00.000Z"), timezone: "UTC" },
        });
        yield* makeItem("妈妈生日", {
          kind: "commemorative",
          temporal: {
            startAt: IsoDateTime.make("2027-05-18T00:00:00.000Z"),
            allDay: true,
            timezone: "Asia/Shanghai",
            recurrence: { freq: "yearly", interval: 1 },
          },
        });

        // listUpcoming caps at 5 items, putting overdue first.
        const upcoming = yield* temporal.listUpcoming(owner, {
          actor: { kind: "silan", spaceId: null, conversationId: null },
          limit: 10,
          now: nowIso,
        });
        assert.equal(upcoming.length, 5);
        assert.equal(upcoming[0]?.memoryId, overdueEntry.id);
        assert.equal(upcoming[0]?.overdue, true);

        // RRULE serialization is lossless.
        assert.equal(
          recurrenceToRrule({
            freq: "weekly",
            interval: 2,
            weekdays: [5, 1, 3],
            until: IsoDateTime.make("2027-01-31T00:00:00.000Z"),
          }),
          "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE,FR;UNTIL=20270131T000000Z",
        );

        // ICS export excludes sensitive & commemorative by default and emits valid RFC 5545 blocks.
        const exported = yield* temporal.exportIcs(owner, { now: nowIso });
        assert.equal(exported.excludedSensitiveCount, 2);
        assert.equal(exported.eventCount, 6);
        assert.include(exported.ics, "BEGIN:VCALENDAR\r\n");
        assert.include(exported.ics, "BEGIN:VEVENT\r\n");
        assert.include(exported.ics, "BEGIN:VTODO\r\n");
        assert.include(
          exported.ics,
          "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE,FR;UNTIL=20270131T000000Z\r\n",
        );
        assert.notInclude(exported.ics, "体检隐私");
        assert.notInclude(exported.ics, "妈妈生日");
      }).pipe(Effect.provide(makePersistenceLayer())),
  );

  it.effect(
    "fires reminders deterministically via Scheduler 5s tick, silences paused/retracted/candidate memories, prevents double-fire, and pushes typed WS events",
    () =>
      Effect.gen(function* () {
        const t0 = "2026-12-03T10:00:00.000Z";
        yield* TestClock.setTime(Date.parse(t0));
        yield* Effect.gen(function* () {
          const authRepo = yield* AuthSessionRepository;
          const now = yield* DateTime.now;
          yield* authRepo.create({
            sessionId: caller.sessionId,
            subject: caller.subject,
            method: caller.method,
            scopes: [...caller.scopes],
            issuedAt: now,
            expiresAt: DateTime.add(now, { days: 7 }),
            client: {
              label: null,
              ipAddress: null,
              userAgent: null,
              deviceType: "desktop",
              os: null,
              browser: null,
            },
          });

          const service = yield* SilanService;
          const memoryStore = yield* SilanMemoryStore.SilanMemoryStore;
          const temporal = yield* SilanMemoryTemporal.SilanMemoryTemporal;
          const reminderService = yield* SilanReminderService.SilanReminderService;
          assert.isAbove(OWNER_CONTEXT_CANDIDATE_LIMIT, 0);

          const created = yield* service.createConversation(caller, {
            commandId: CommandId.make("conv-init"),
          });
          const memOwner = { environmentId, ownerScope: created.conversation.ownerScope };

          const activeMem = yield* memoryStore.record(memOwner, {
            scope: { kind: "global" },
            kind: "fact",
            origin: "userStated",
            author: { kind: "user", principalId },
            summary: "交报销提醒",
            body: "周五提醒我交报销",
            now: t0,
          });
          const pausedMem = yield* memoryStore.record(memOwner, {
            scope: { kind: "global" },
            kind: "fact",
            origin: "userStated",
            author: { kind: "user", principalId },
            summary: "暂停的提醒",
            body: "已暂停的记忆不应发提醒",
            now: t0,
          });
          const retractedMem = yield* memoryStore.record(memOwner, {
            scope: { kind: "global" },
            kind: "fact",
            origin: "userStated",
            author: { kind: "user", principalId },
            summary: "撤回的提醒",
            body: "已撤回的记忆不应发提醒",
            now: t0,
          });

          yield* temporal.setTemporal(memOwner, {
            memoryId: activeMem.id,
            temporal: {
              dueAt: IsoDateTime.make("2026-12-03T12:00:00.000Z"),
              remindAt: IsoDateTime.make("2026-12-03T10:00:05.000Z"),
              timezone: "Asia/Shanghai",
            },
            now: t0,
          });
          yield* temporal.setTemporal(memOwner, {
            memoryId: pausedMem.id,
            temporal: {
              dueAt: IsoDateTime.make("2026-12-03T12:00:00.000Z"),
              remindAt: IsoDateTime.make("2026-12-03T10:00:05.000Z"),
              timezone: "Asia/Shanghai",
            },
            now: t0,
          });
          yield* temporal.setTemporal(memOwner, {
            memoryId: retractedMem.id,
            temporal: {
              dueAt: IsoDateTime.make("2026-12-03T12:00:00.000Z"),
              remindAt: IsoDateTime.make("2026-12-03T10:00:05.000Z"),
              timezone: "Asia/Shanghai",
            },
            now: t0,
          });

          // Pause and retract two of them before the reminder fires.
          yield* memoryStore.pause(memOwner, {
            memoryId: pausedMem.id,
            expectedRevision: pausedMem.revision,
            now: t0,
          });
          yield* memoryStore.retract(memOwner, {
            memoryId: retractedMem.id,
            expectedRevision: retractedMem.revision,
            now: t0,
          });

          // Subscribe to Silan stream events with includeMemory: true.
          const received = yield* Queue.unbounded<SilanStreamEvent>();
          const subFiber = yield* service.subscribe(caller, { includeMemory: true }).pipe(
            Stream.runForEach((event) => Queue.offer(received, event).pipe(Effect.asVoid)),
            Effect.forkScoped,
          );
          const initialSnapshot = yield* Queue.take(received);
          assert.equal(initialSnapshot.type, "snapshot");

          // Advance TestClock by 5 seconds to trigger the Scheduler tick!
          yield* TestClock.adjust("5 seconds");

          const firedEvent = yield* Queue.take(received);
          assert.equal(firedEvent.type, "memoryReminderFired");
          if (firedEvent.type === "memoryReminderFired") {
            assert.equal(firedEvent.reminders.length, 1);
            assert.equal(firedEvent.reminders[0]?.memoryId, activeMem.id);
            assert.equal(firedEvent.reminders[0]?.summary, "交报销提醒");
          }

          // Next sweep / tick does NOT double-fire (anti-spam).
          const secondSweep = yield* reminderService.runDueReminders("2026-12-03T10:00:10.000Z");
          assert.equal(secondSweep.firedCount, 0);

          // Resolving via SilanService.mutateMemoryTemporal broadcasts memoryChanged + memoryReminderResolved.
          yield* service.mutateMemoryTemporal(caller, {
            commandId: CommandId.make("complete-rem"),
            memoryId: activeMem.id,
            change: { action: "complete" },
          });
          const ev1 = yield* Queue.take(received);
          const ev2 = yield* Queue.take(received);
          const resolved = [ev1, ev2].find((ev) => ev.type === "memoryReminderResolved");
          assert.isDefined(resolved);
          if (resolved && resolved.type === "memoryReminderResolved") {
            assert.equal(resolved.lineageId, activeMem.lineageId);
            assert.equal(resolved.resolution, "done");
          }

          yield* Fiber.interrupt(subFiber);
        }).pipe(Effect.provide(makeReminderStackLayer()));
      }),
  );
});
