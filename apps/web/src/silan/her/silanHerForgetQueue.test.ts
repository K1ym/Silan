import { EnvironmentId } from "@t3tools/contracts";
import { SilanMemoryId, SilanRevision } from "@t3tools/contracts/silan/domain";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  createSilanHerForgetQueue,
  memoryEntryKey,
  type SilanHerForgetPayload,
  type SilanHerForgetTarget,
} from "./silanHer.logic";

const ENV_A = EnvironmentId.make("env-a");
const ENV_B = EnvironmentId.make("env-b");

function makeTargets(): {
  readonly memA: SilanHerForgetTarget;
  readonly memB: SilanHerForgetTarget;
} {
  return {
    memA: {
      memoryId: SilanMemoryId.make("mem-forget-a".padEnd(32, "0").slice(0, 32)),
      revision: SilanRevision.make(4),
    },
    memB: {
      memoryId: SilanMemoryId.make("mem-forget-b".padEnd(32, "1").slice(0, 32)),
      revision: SilanRevision.make(7),
    },
  };
}

function createFakeUnloadTarget() {
  const listeners = {
    pagehide: new Set<() => void>(),
    beforeunload: new Set<() => void>(),
  };
  return {
    addEventListener: (type: "pagehide" | "beforeunload", listener: () => void) => {
      listeners[type].add(listener);
    },
    removeEventListener: (type: "pagehide" | "beforeunload", listener: () => void) => {
      listeners[type].delete(listener);
    },
    dispatch: (type: "pagehide" | "beforeunload") => {
      for (const listener of Array.from(listeners[type])) {
        listener();
      }
    },
    count: (type: "pagehide" | "beforeunload") => listeners[type].size,
  };
}

describe("silanHerForgetQueue", () => {
  it("scopes pending forgets by environmentId and survives subscriber unmount/remount", async () => {
    const { memA } = makeTargets();
    const keyA = memoryEntryKey(memA.memoryId);
    const unloadTarget = createFakeUnloadTarget();
    const committed: Array<{
      readonly environmentId: EnvironmentId;
      readonly payload: SilanHerForgetPayload;
    }> = [];
    const toasts: Array<{
      readonly onUndo: () => void;
      readonly onCommit: () => Promise<void>;
    }> = [];

    const queue = createSilanHerForgetQueue({
      commitForget: async (environmentId, payload) => {
        committed.push({ environmentId, payload });
      },
      openUndoToast: (args) => {
        toasts.push(args);
        return { dismiss: () => {} };
      },
      unloadTarget,
    });

    const firstListener = vi.fn();
    const unsubFirst = queue.subscribe(ENV_A, firstListener);

    expect(queue.schedule(ENV_A, memA)).toBe(true);
    expect(queue.schedule(ENV_A, memA)).toBe(false);
    expect(firstListener).toHaveBeenCalledTimes(1);
    expect(queue.isHidden(ENV_A, keyA)).toBe(true);
    expect(queue.isHidden(ENV_B, keyA)).toBe(false);
    expect(committed).toHaveLength(0);

    // Simulate leaving /her and returning within the 5s undo window.
    unsubFirst();
    const remountListener = vi.fn();
    const unsubRemount = queue.subscribe(ENV_A, remountListener);
    expect(queue.getHiddenKeys(ENV_A).has(keyA)).toBe(true);
    expect(queue.schedule(ENV_A, memA)).toBe(false);

    // Leave again before the timer fires; commit still runs and stays hidden until pruned.
    unsubRemount();
    await toasts[0]!.onCommit();
    expect(committed).toEqual([
      {
        environmentId: ENV_A,
        payload: {
          key: keyA,
          memoryId: memA.memoryId,
          expectedRevision: SilanRevision.make(4),
        },
      },
    ]);
    expect(queue.isHidden(ENV_A, keyA)).toBe(true);
    expect(unloadTarget.count("pagehide")).toBe(0);

    queue.pruneRemoved(ENV_A, new Set());
    expect(queue.isHidden(ENV_A, keyA)).toBe(false);
  });

  it("supports batch undo across remount with zero server commits", async () => {
    const { memA, memB } = makeTargets();
    const keyA = memoryEntryKey(memA.memoryId);
    const keyB = memoryEntryKey(memB.memoryId);
    const unloadTarget = createFakeUnloadTarget();
    const commitForget = vi.fn(async () => {});
    const toasts: Array<{
      readonly count: number;
      readonly onUndo: () => void;
      readonly onCommit: () => Promise<void>;
    }> = [];

    const queue = createSilanHerForgetQueue({
      commitForget,
      openUndoToast: (args) => {
        toasts.push(args);
        return { dismiss: () => {} };
      },
      unloadTarget,
    });

    const unsubFirst = queue.subscribe(ENV_A, () => {});
    expect(queue.scheduleBatch(ENV_A, [memA, memB])).toBe(true);
    expect(toasts[0]?.count).toBe(2);
    expect(queue.isHidden(ENV_A, keyA)).toBe(true);
    expect(queue.isHidden(ENV_A, keyB)).toBe(true);
    expect(unloadTarget.count("pagehide")).toBe(1);
    expect(unloadTarget.count("beforeunload")).toBe(1);

    unsubFirst();
    const remountListener = vi.fn();
    const unsubRemount = queue.subscribe(ENV_A, remountListener);

    toasts[0]!.onUndo();
    expect(remountListener).toHaveBeenCalledTimes(1);
    expect(queue.isHidden(ENV_A, keyA)).toBe(false);
    expect(queue.isHidden(ENV_A, keyB)).toBe(false);
    expect(unloadTarget.count("pagehide")).toBe(0);
    expect(unloadTarget.count("beforeunload")).toBe(0);

    await toasts[0]!.onCommit();
    unloadTarget.dispatch("beforeunload");
    unloadTarget.dispatch("pagehide");
    expect(commitForget).not.toHaveBeenCalled();

    unsubRemount();
  });

  it("flushes all pending batches once on pagehide or beforeunload and dismisses open toasts", async () => {
    const { memA, memB } = makeTargets();
    const keyA = memoryEntryKey(memA.memoryId);
    const keyB = memoryEntryKey(memB.memoryId);
    const unloadTarget = createFakeUnloadTarget();
    const committed: Array<{
      readonly environmentId: EnvironmentId;
      readonly payload: SilanHerForgetPayload;
    }> = [];
    const dismissed: string[] = [];

    const queue = createSilanHerForgetQueue({
      commitForget: async (environmentId, payload) => {
        committed.push({ environmentId, payload });
      },
      openUndoToast: ({ keys, onCommit }) => ({
        dismiss: () => {
          dismissed.push(...keys);
          void onCommit();
        },
      }),
      unloadTarget,
    });

    expect(queue.scheduleBatch(ENV_A, [memA, memB])).toBe(true);
    expect(committed).toHaveLength(0);

    unloadTarget.dispatch("beforeunload");
    unloadTarget.dispatch("pagehide");
    await Promise.resolve();
    await Promise.resolve();

    expect(committed).toEqual([
      {
        environmentId: ENV_A,
        payload: {
          key: keyA,
          memoryId: memA.memoryId,
          expectedRevision: SilanRevision.make(4),
        },
      },
      {
        environmentId: ENV_A,
        payload: {
          key: keyB,
          memoryId: memB.memoryId,
          expectedRevision: SilanRevision.make(7),
        },
      },
    ]);
    expect(dismissed).toEqual([keyA, keyB]);
    expect(unloadTarget.count("pagehide")).toBe(0);
    expect(unloadTarget.count("beforeunload")).toBe(0);
  });

  it("restores only failed keys on partial batch failure and never prunes in-flight commits", async () => {
    const { memA, memB } = makeTargets();
    const keyA = memoryEntryKey(memA.memoryId);
    const keyB = memoryEntryKey(memB.memoryId);
    const unloadTarget = createFakeUnloadTarget();
    let resolveFirst!: () => void;

    const toasts: Array<{ readonly onCommit: () => Promise<void> }> = [];
    const queue = createSilanHerForgetQueue({
      commitForget: async (_env, payload) => {
        if (payload.memoryId === memA.memoryId) {
          await new Promise<void>((resolve) => {
            resolveFirst = resolve;
          });
          return;
        }
        throw new Error("Server unreachable");
      },
      openUndoToast: (args) => {
        toasts.push(args);
        return { dismiss: () => {} };
      },
      unloadTarget,
    });

    expect(queue.scheduleBatch(ENV_A, [memA, memB])).toBe(true);
    const commitPromise = toasts[0]!.onCommit();

    // While in flight, pruneRemoved must leave keys hidden.
    queue.pruneRemoved(ENV_A, new Set());
    expect(queue.isHidden(ENV_A, keyA)).toBe(true);
    expect(queue.isHidden(ENV_A, keyB)).toBe(true);

    resolveFirst();
    await expect(commitPromise).rejects.toThrow("Server unreachable");

    // memA committed and stays hidden until pruned; memB failed and is restored immediately.
    expect(queue.isHidden(ENV_A, keyA)).toBe(true);
    expect(queue.isHidden(ENV_A, keyB)).toBe(false);

    queue.pruneRemoved(ENV_A, new Set());
    expect(queue.isHidden(ENV_A, keyA)).toBe(false);
  });
});
