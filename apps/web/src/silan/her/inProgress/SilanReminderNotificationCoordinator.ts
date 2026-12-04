import type { AnyRouter } from "@tanstack/react-router";
import type { EnvironmentId } from "@t3tools/contracts";
import type { AtomRegistry } from "effect/reactivity";

import { getClientSettings } from "../../../hooks/useSettings";
import { m } from "../../../i18n/messages";
import { environmentSummaries } from "../../../state/presentation";
import { primaryEnvironmentIdAtom } from "../../../state/primaryEnvironment";
import { silan } from "../../../state/silan";
import { hasNotificationSound, playNotificationSound } from "../../../threadNotifications";
import {
  buildReminderNotificationPlans,
  shouldShowReminderDesktopNotification,
} from "./SilanReminderNotificationCoordinator.logic";

interface WatchedEnvironment {
  readonly unsubscribe: () => void;
  lastFiredSequence: number;
  lastResolvedSequence: number;
}

/**
 * Listens for `memoryReminderFired` and `memoryReminderResolved` stream events on connected
 * Silan environments and routes due reminders through the app's desktop notification channel.
 * Web browsers without Notification permission stay silent and rely on the sidebar Now card.
 */
export function startSilanReminderNotifications(
  registry: AtomRegistry.AtomRegistry,
  router: AnyRouter,
): () => void {
  const watched = new Map<EnvironmentId, WatchedEnvironment>();
  const openNotifications = new Map<string, Notification>();

  const closeNotificationsForEnvironment = (environmentId: EnvironmentId) => {
    const prefix = `${environmentId}:`;
    for (const [key, notification] of openNotifications) {
      if (!key.startsWith(prefix)) continue;
      notification.close();
      openNotifications.delete(key);
    }
  };

  const navigateToReminder = (environmentId: EnvironmentId, memoryId?: string) => {
    const primaryEnvironmentId = registry.get(primaryEnvironmentIdAtom);
    const explicitEnvironmentId =
      primaryEnvironmentId !== null && environmentId === primaryEnvironmentId
        ? undefined
        : environmentId;
    void router.navigate({
      to: "/her",
      search: {
        ...(explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId }),
        tab: "inProgress",
        ...(memoryId === undefined ? {} : { focus: `memory:${memoryId}` }),
      },
    });
  };

  const watchEnvironment = (environmentId: EnvironmentId): WatchedEnvironment => {
    const initial = registry.get(silan.stateAtom(environmentId));
    const entry: WatchedEnvironment = {
      unsubscribe: () => {},
      lastFiredSequence: initial.lastReminderFiredBatch?.sequence ?? 0,
      lastResolvedSequence: initial.lastReminderResolved?.sequence ?? 0,
    };

    const unsubSync = registry.subscribe(silan.memoryReminderSyncAtom(environmentId), () => {});
    const unsubState = registry.subscribe(silan.stateAtom(environmentId), (state) => {
      const resolved = state.lastReminderResolved;
      if (resolved !== null && resolved.sequence > entry.lastResolvedSequence) {
        entry.lastResolvedSequence = resolved.sequence;
        const key = `${environmentId}:${resolved.lineageId}`;
        const existing = openNotifications.get(key);
        if (existing) {
          existing.close();
          openNotifications.delete(key);
        }
      }

      const fired = state.lastReminderFiredBatch;
      if (fired === null || fired.sequence <= entry.lastFiredSequence) return;
      entry.lastFiredSequence = fired.sequence;
      if (fired.reminders.length === 0) return;

      const { notificationMode: mode } = getClientSettings();
      if (hasNotificationSound(mode)) {
        void playNotificationSound("input", () =>
          hasNotificationSound(getClientSettings().notificationMode),
        );
      }

      const notificationSupported = typeof Notification !== "undefined";
      const isForeground = document.visibilityState === "visible" && document.hasFocus();
      if (
        !shouldShowReminderDesktopNotification({
          mode,
          notificationSupported,
          permission: notificationSupported ? Notification.permission : undefined,
          isForeground,
        })
      ) {
        return;
      }

      const plans = buildReminderNotificationPlans(environmentId, fired.reminders, m);
      for (const plan of plans) {
        try {
          openNotifications.get(plan.key)?.close();
          const notification = new Notification(plan.title, {
            body: plan.body,
            tag: plan.tag,
            silent: true,
          });
          openNotifications.set(plan.key, notification);
          notification.addEventListener("close", () => {
            if (openNotifications.get(plan.key) === notification) {
              openNotifications.delete(plan.key);
            }
          });
          notification.addEventListener("click", () => {
            notification.close();
            window.focus();
            void window.desktopBridge?.revealWindow().catch(() => undefined);
            navigateToReminder(environmentId, plan.kind === "single" ? plan.memoryId : undefined);
          });
        } catch {
          // Some browsers expose Notification but reject desktop presentation.
        }
      }
    });

    return {
      ...entry,
      unsubscribe: () => {
        unsubState();
        unsubSync();
        closeNotificationsForEnvironment(environmentId);
      },
    };
  };

  const syncEnvironments = () => {
    const environmentIds = registry.get(environmentSummaries.environmentIdsAtom);
    const activeIds = new Set(environmentIds);
    for (const [environmentId, entry] of watched) {
      if (activeIds.has(environmentId)) continue;
      entry.unsubscribe();
      watched.delete(environmentId);
    }
    for (const environmentId of environmentIds) {
      if (!watched.has(environmentId)) {
        watched.set(environmentId, watchEnvironment(environmentId));
      }
    }
  };

  const unsubEnvs = registry.subscribe(environmentSummaries.environmentIdsAtom, syncEnvironments);
  syncEnvironments();

  return () => {
    unsubEnvs();
    for (const entry of watched.values()) {
      entry.unsubscribe();
    }
    watched.clear();
    for (const notification of openNotifications.values()) {
      notification.close();
    }
    openNotifications.clear();
  };
}
