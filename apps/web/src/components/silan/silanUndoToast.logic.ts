export const SILAN_UNDO_TOAST_DEFAULT_MS = 5_000;

interface SilanUndoToastControllerOptions {
  readonly durationMs?: number | undefined;
  readonly onUndo?: (() => void | Promise<void>) | undefined;
  readonly onCommit?: (() => void | Promise<void>) | undefined;
  readonly onCloseToast: () => void;
  readonly onUndoError?: ((error: unknown) => void) | undefined;
  readonly onCommitError?: ((error: unknown) => void) | undefined;
  readonly scheduleTimeout?: ((callback: () => void, ms: number) => unknown) | undefined;
  readonly clearScheduledTimeout?: ((handle: unknown) => void) | undefined;
}

interface SilanUndoToastController {
  readonly undo: () => Promise<void>;
  readonly commit: () => Promise<void>;
  readonly isSettled: () => boolean;
}

export function normalizeUndoToastDurationMs(durationMs: number | undefined): number {
  if (typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs > 0) {
    return durationMs;
  }
  return SILAN_UNDO_TOAST_DEFAULT_MS;
}

export function createSilanUndoToastController(
  options: SilanUndoToastControllerOptions,
): SilanUndoToastController {
  const duration = normalizeUndoToastDurationMs(options.durationMs);
  const schedule = options.scheduleTimeout ?? ((cb, ms) => globalThis.setTimeout(cb, ms));
  const cancel =
    options.clearScheduledTimeout ??
    ((handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>));

  let settled = false;
  let timerHandle: unknown = null;

  const clearTimer = () => {
    if (timerHandle === null) return;
    cancel(timerHandle);
    timerHandle = null;
  };

  const commit = async () => {
    if (settled) return;
    settled = true;
    clearTimer();
    options.onCloseToast();
    if (!options.onCommit) return;
    try {
      await options.onCommit();
    } catch (error) {
      options.onCommitError?.(error);
    }
  };

  const undo = async () => {
    if (settled) return;
    settled = true;
    clearTimer();
    options.onCloseToast();
    if (!options.onUndo) return;
    try {
      await options.onUndo();
    } catch (error) {
      options.onUndoError?.(error);
    }
  };

  timerHandle = schedule(() => {
    timerHandle = null;
    void commit();
  }, duration);

  return {
    undo,
    commit,
    isSettled: () => settled,
  };
}
