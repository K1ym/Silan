import { describe, expect, it, vi } from "vite-plus/test";

import {
  createSilanUndoToastController,
  normalizeUndoToastDurationMs,
  SILAN_UNDO_TOAST_DEFAULT_MS,
} from "./silanUndoToast.logic";

function createManualClock() {
  let nextId = 1;
  const timers = new Map<number, { readonly callback: () => void; readonly ms: number }>();

  return {
    scheduleTimeout: (callback: () => void, ms: number) => {
      const id = nextId++;
      timers.set(id, { callback, ms });
      return id;
    },
    clearScheduledTimeout: (handle: unknown) => {
      timers.delete(handle as number);
    },
    fireAll: () => {
      const pending = [...timers.entries()];
      timers.clear();
      for (const [, entry] of pending) {
        entry.callback();
      }
    },
    pendingDurations: () => [...timers.values()].map((entry) => entry.ms),
    pendingCount: () => timers.size,
  };
}

describe("silanUndoToast.logic", () => {
  it("normalizes invalid or missing durations to the 5s default", () => {
    expect(normalizeUndoToastDurationMs(undefined)).toBe(SILAN_UNDO_TOAST_DEFAULT_MS);
    expect(normalizeUndoToastDurationMs(0)).toBe(SILAN_UNDO_TOAST_DEFAULT_MS);
    expect(normalizeUndoToastDurationMs(-500)).toBe(SILAN_UNDO_TOAST_DEFAULT_MS);
    expect(normalizeUndoToastDurationMs(Number.NaN)).toBe(SILAN_UNDO_TOAST_DEFAULT_MS);
    expect(normalizeUndoToastDurationMs(3_000)).toBe(3_000);
  });

  it("commits once when the timer expires and ignores subsequent undo calls", async () => {
    const clock = createManualClock();
    const onUndo = vi.fn();
    const onCommit = vi.fn();
    const onCloseToast = vi.fn();

    const controller = createSilanUndoToastController({
      durationMs: 5_000,
      onUndo,
      onCommit,
      onCloseToast,
      scheduleTimeout: clock.scheduleTimeout,
      clearScheduledTimeout: clock.clearScheduledTimeout,
    });

    expect(clock.pendingDurations()).toEqual([5_000]);
    expect(controller.isSettled()).toBe(false);

    clock.fireAll();
    await Promise.resolve();

    expect(controller.isSettled()).toBe(true);
    expect(onCloseToast).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onUndo).not.toHaveBeenCalled();

    await controller.undo();
    expect(onUndo).not.toHaveBeenCalled();
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it("runs onUndo once, cancels the timer, and never commits when undo is clicked", async () => {
    const clock = createManualClock();
    const onUndo = vi.fn();
    const onCommit = vi.fn();
    const onCloseToast = vi.fn();

    const controller = createSilanUndoToastController({
      onUndo,
      onCommit,
      onCloseToast,
      scheduleTimeout: clock.scheduleTimeout,
      clearScheduledTimeout: clock.clearScheduledTimeout,
    });

    await controller.undo();
    await controller.undo();
    await controller.commit();

    expect(controller.isSettled()).toBe(true);
    expect(clock.pendingCount()).toBe(0);
    expect(onCloseToast).toHaveBeenCalledTimes(1);
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("commits once on early dismiss and suppresses re-entrant close notifications", async () => {
    const clock = createManualClock();
    const onCommit = vi.fn();
    let controllerRef: ReturnType<typeof createSilanUndoToastController> | null = null;
    const onCloseToast = vi.fn(() => {
      void controllerRef?.commit();
    });

    controllerRef = createSilanUndoToastController({
      onCommit,
      onCloseToast,
      scheduleTimeout: clock.scheduleTimeout,
      clearScheduledTimeout: clock.clearScheduledTimeout,
    });

    await controllerRef.commit();

    expect(clock.pendingCount()).toBe(0);
    expect(onCloseToast).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it("forwards async failures from onUndo and onCommit to error handlers", async () => {
    const clock = createManualClock();
    const undoError = new Error("undo failed");
    const commitError = new Error("commit failed");
    const onUndoError = vi.fn();
    const onCommitError = vi.fn();

    const first = createSilanUndoToastController({
      onUndo: async () => {
        throw undoError;
      },
      onCloseToast: vi.fn(),
      onUndoError,
      scheduleTimeout: clock.scheduleTimeout,
      clearScheduledTimeout: clock.clearScheduledTimeout,
    });
    await first.undo();
    expect(onUndoError).toHaveBeenCalledWith(undoError);

    const second = createSilanUndoToastController({
      onCommit: async () => {
        throw commitError;
      },
      onCloseToast: vi.fn(),
      onCommitError,
      scheduleTimeout: clock.scheduleTimeout,
      clearScheduledTimeout: clock.clearScheduledTimeout,
    });
    await second.commit();
    expect(onCommitError).toHaveBeenCalledWith(commitError);
  });
});
