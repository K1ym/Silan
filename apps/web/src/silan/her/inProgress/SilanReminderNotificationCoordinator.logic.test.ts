import { EnvironmentId, IsoDateTime } from "@t3tools/contracts";
import { SilanMemoryId } from "@t3tools/contracts/silan/domain";
import type { SilanMemoryReminderPayload } from "@t3tools/contracts/silan/temporal";
import { describe, expect, it } from "vite-plus/test";

import {
  buildReminderNotificationPlans,
  shouldShowReminderDesktopNotification,
  silanReminderNotificationTag,
} from "./SilanReminderNotificationCoordinator.logic";

const ENV_ID = EnvironmentId.make("env-local");

function makeReminder(
  id: string,
  overrides: Partial<SilanMemoryReminderPayload> = {},
): SilanMemoryReminderPayload {
  const memId = SilanMemoryId.make(id.padEnd(32, "0"));
  return {
    memoryId: memId,
    lineageId: memId,
    summary: `Item ${id}`,
    body: `Body ${id}`,
    scope: { kind: "global" },
    spaceTitle: null,
    conversationId: null,
    timeStatus: "todo",
    startAt: null,
    endAt: null,
    dueAt: IsoDateTime.make("2026-12-04T23:59:59.000Z"),
    allDay: true,
    timezone: "UTC",
    fuzzyWhen: null,
    nextStep: null,
    remindAt: IsoDateTime.make("2026-12-04T09:00:00.000Z"),
    snoozedUntil: null,
    firedAt: IsoDateTime.make("2026-12-04T09:00:00.000Z"),
    overdue: false,
    hasRecurrence: false,
    ...overrides,
  };
}

const identityResolve = ((text: string, options?: Record<string, unknown>) =>
  text.replace(/\{(\w+)\}/g, (_, key: string) => String(options?.[key] ?? `{${key}}`))) as never;

describe("SilanReminderNotificationCoordinator.logic", () => {
  it("suppresses desktop notifications when permission is missing, mode disables them, or window is focused", () => {
    expect(
      shouldShowReminderDesktopNotification({
        mode: "notifications-and-sound",
        notificationSupported: true,
        permission: "default",
        isForeground: false,
      }),
    ).toBe(false);
    expect(
      shouldShowReminderDesktopNotification({
        mode: "sound",
        notificationSupported: true,
        permission: "granted",
        isForeground: false,
      }),
    ).toBe(false);
    expect(
      shouldShowReminderDesktopNotification({
        mode: "notifications",
        notificationSupported: true,
        permission: "granted",
        isForeground: true,
      }),
    ).toBe(false);
    expect(
      shouldShowReminderDesktopNotification({
        mode: "notifications",
        notificationSupported: true,
        permission: "granted",
        isForeground: false,
      }),
    ).toBe(true);
  });

  it("builds single plans for 1-2 reminders and aggregates bursts of 3+ reminders", () => {
    const r1 = makeReminder("a", {
      summary: "Renew passport",
      nextStep: "Book morning slot",
      spaceTitle: "Travel",
    });
    const r2 = makeReminder("b", { summary: "Pay rent" });
    const r3 = makeReminder("c", { summary: "Dentist visit" });

    const single = buildReminderNotificationPlans(ENV_ID, [r1], identityResolve);
    expect(single).toHaveLength(1);
    expect(single[0]).toMatchObject({
      kind: "single",
      title: "Book morning slot",
      body: "Renew passport · Travel",
      tag: silanReminderNotificationTag(ENV_ID, r1.lineageId),
    });

    const pair = buildReminderNotificationPlans(ENV_ID, [r1, r2], identityResolve);
    expect(pair).toHaveLength(2);
    expect(pair[1]).toMatchObject({
      kind: "single",
      title: "Pay rent",
      body: "Scheduled reminder",
    });

    const burst = buildReminderNotificationPlans(ENV_ID, [r1, r2, r3], identityResolve);
    expect(burst).toHaveLength(1);
    expect(burst[0]).toMatchObject({
      kind: "aggregate",
      title: "3 reminders due",
      body: "Latest: Book morning slot",
    });
  });
});
