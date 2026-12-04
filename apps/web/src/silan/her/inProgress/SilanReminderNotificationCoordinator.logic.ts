import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanMemoryId } from "@t3tools/contracts/silan/domain";
import type { ClientSettings } from "@t3tools/contracts/settings";
import type { SilanMemoryReminderPayload } from "@t3tools/contracts/silan/temporal";
import { msg } from "gt-react";

import type { MessageResolver } from "../../../i18n/messages";
import { hasDesktopNotifications } from "../../../threadNotifications";

const TAG_HASH_OFFSET_BASIS = 0xcbf29ce484222325n;
const TAG_HASH_PRIME = 0x100000001b3n;
const TAG_HASH_MASK = 0xffffffffffffffffn;

/** Keeps tags within the 16-char Windows toast tag ceiling, matching threadNotificationTag. */
export function silanReminderNotificationTag(
  environmentId: EnvironmentId,
  scopeKey: string,
): string {
  const key = `silan-rem:${environmentId}:${scopeKey}`;
  let hash = TAG_HASH_OFFSET_BASIS;
  for (let index = 0; index < key.length; index += 1) {
    hash ^= BigInt(key.charCodeAt(index));
    hash = (hash * TAG_HASH_PRIME) & TAG_HASH_MASK;
  }
  return hash.toString(16).padStart(16, "0");
}

export function shouldShowReminderDesktopNotification(input: {
  readonly mode: ClientSettings["notificationMode"];
  readonly notificationSupported: boolean;
  readonly permission: NotificationPermission | undefined;
  readonly isForeground: boolean;
}): boolean {
  if (!hasDesktopNotifications(input.mode)) return false;
  if (!input.notificationSupported || input.permission !== "granted") return false;
  if (input.isForeground) return false;
  return true;
}

export type ReminderDesktopNotificationPlan =
  | {
      readonly kind: "single";
      readonly key: string;
      readonly lineageId: SilanMemoryId;
      readonly memoryId: SilanMemoryId;
      readonly title: string;
      readonly body: string;
      readonly tag: string;
    }
  | {
      readonly kind: "aggregate";
      readonly key: string;
      readonly title: string;
      readonly body: string;
      readonly tag: string;
    };

export function buildReminderNotificationPlans(
  environmentId: EnvironmentId,
  reminders: ReadonlyArray<SilanMemoryReminderPayload>,
  resolve: MessageResolver,
): ReadonlyArray<ReminderDesktopNotificationPlan> {
  if (reminders.length === 0) return [];

  if (reminders.length > 2) {
    const first = reminders[0]!;
    const lead = first.nextStep ?? first.summary;
    return [
      {
        kind: "aggregate",
        key: `${environmentId}:batch`,
        title: resolve(
          msg("{count} reminders due", {
            count: reminders.length,
            $context: "silan reminder desktop notification aggregate title",
          }),
        ),
        body: resolve(
          msg("Latest: {summary}", {
            summary: lead,
            $context: "silan reminder desktop notification aggregate body",
          }),
        ),
        tag: silanReminderNotificationTag(environmentId, "batch"),
      },
    ];
  }

  return reminders.map((reminder) => {
    const title = reminder.nextStep ?? reminder.summary;
    const bodyParts: string[] = [];
    if (reminder.nextStep !== null) {
      bodyParts.push(reminder.summary);
    }
    if (reminder.spaceTitle) {
      bodyParts.push(reminder.spaceTitle);
    }
    if (bodyParts.length === 0) {
      bodyParts.push(
        resolve(
          msg("Scheduled reminder", { $context: "silan reminder desktop notification body" }),
        ),
      );
    }
    return {
      kind: "single",
      key: `${environmentId}:${reminder.lineageId}`,
      lineageId: reminder.lineageId,
      memoryId: reminder.memoryId,
      title,
      body: bodyParts.join(" · "),
      tag: silanReminderNotificationTag(environmentId, reminder.lineageId),
    };
  });
}
