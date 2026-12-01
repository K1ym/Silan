import { EnvironmentId } from "@t3tools/contracts";
import {
  SilanConversationId,
  SilanExperienceId,
  SilanMemoryId,
  SilanMessageId,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  SilanSpaceId,
  SilanUnderstandingId,
  type SilanMemory,
} from "@t3tools/contracts/silan/domain";
import type { SilanListUnderstandingResult } from "@t3tools/contracts/silan/protocol";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  createSilanHerForgetQueue,
  parseSilanHerSpaceFilter,
  projectSilanHerAboutView,
  type SilanHerAboutItem,
  type SilanHerForgetPayload,
} from "./silanHer.logic";

const ENV_A = EnvironmentId.make("env-a");
const ENV_B = EnvironmentId.make("env-b");
const OWNER_SCOPE = SilanScopeId.make("s".repeat(32));
const PRINCIPAL_ID = SilanPrincipalId.make("p".repeat(32));
const CONV_A = SilanConversationId.make("c".repeat(32));
const SPACE_RELEASE = SilanSpaceId.make("a".repeat(32));

function makeAboutItems(): {
  readonly memItem: SilanHerAboutItem;
  readonly undItem: SilanHerAboutItem;
  readonly memoryId: SilanMemoryId;
  readonly understandingId: SilanUnderstandingId;
} {
  const memoryId = SilanMemoryId.make("mem-forget".padEnd(32, "0").slice(0, 32));
  const understandingId = SilanUnderstandingId.make("und-forget".padEnd(32, "1").slice(0, 32));
  const expId = SilanExperienceId.make("e".repeat(32));

  const memory: SilanMemory = {
    id: memoryId,
    environmentId: ENV_A,
    ownerScope: OWNER_SCOPE,
    conversationId: CONV_A,
    authorPrincipalId: PRINCIPAL_ID,
    revision: SilanRevision.make(4),
    kind: "practical",
    origin: "userStated",
    status: "active",
    text: "Weekly digest bullets only, max 5 items",
    source: null,
    reference: null,
    supersededBy: null,
    createdAt: "2026-11-18T10:00:00.000Z",
    updatedAt: "2026-11-18T10:00:00.000Z",
  };

  const understandingEntry: SilanListUnderstandingResult["entries"][number] = {
    understanding: {
      id: understandingId,
      environmentId: ENV_A,
      ownerScope: OWNER_SCOPE,
      conversationId: CONV_A,
      authorPrincipalId: PRINCIPAL_ID,
      revision: SilanRevision.make(7),
      text: "Prefers dark mode screenshots side-by-side",
      scope: "owner",
      origin: "silanInferred",
      status: "active",
      confirmed: false,
      spaceId: SPACE_RELEASE,
      source: { experienceId: expId, experienceRevision: SilanRevision.make(1) },
      supersededBy: null,
      createdAt: "2026-11-20T12:00:00.000Z",
      updatedAt: "2026-11-20T12:00:00.000Z",
    },
    experience: {
      id: expId,
      environmentId: ENV_A,
      ownerScope: OWNER_SCOPE,
      revision: SilanRevision.make(1),
      lifecycle: "active",
      kind: "userMessage",
      conversationId: CONV_A,
      messageId: SilanMessageId.make("m".repeat(32)),
      messageRevision: SilanRevision.make(1),
      authorPrincipalId: PRINCIPAL_ID,
      occurredAt: "2026-11-20T11:59:00.000Z",
      excerpt: "Prefers dark mode screenshots side-by-side",
      createdAt: "2026-11-20T11:59:00.000Z",
      updatedAt: "2026-11-20T11:59:00.000Z",
    },
    blocked: false,
    expired: false,
  };

  const view = projectSilanHerAboutView({
    memories: [memory],
    understandings: [understandingEntry],
    matters: [],
    works: [],
    spaces: [{ id: SPACE_RELEASE, title: "Silan 1 Release" }],
    conversationTitles: new Map([[CONV_A, "Release Retro"]]),
    spaceFilter: parseSilanHerSpaceFilter("all"),
    searchQuery: "",
  });

  return {
    memItem: view.listItems.find((item) => item.itemKind === "memory")!,
    undItem: view.listItems.find((item) => item.itemKind === "understanding")!,
    memoryId,
    understandingId,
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
    const { memItem, memoryId } = makeAboutItems();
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

    expect(queue.schedule(ENV_A, memItem)).toBe(true);
    expect(queue.schedule(ENV_A, memItem)).toBe(false);
    expect(firstListener).toHaveBeenCalledTimes(1);
    expect(queue.isHidden(ENV_A, memItem.key)).toBe(true);
    expect(queue.isHidden(ENV_B, memItem.key)).toBe(false);
    expect(committed).toHaveLength(0);

    // Simulate leaving /her and returning within the 5s undo window.
    unsubFirst();
    const remountListener = vi.fn();
    const unsubRemount = queue.subscribe(ENV_A, remountListener);
    expect(queue.getHiddenKeys(ENV_A).has(memItem.key)).toBe(true);
    expect(queue.schedule(ENV_A, memItem)).toBe(false);

    // Leave again before the timer fires; commit still runs and stays hidden until pruned.
    unsubRemount();
    await toasts[0]!.onCommit();
    expect(committed).toEqual([
      {
        environmentId: ENV_A,
        payload: {
          kind: "memory",
          key: memItem.key,
          change: {
            action: "forget",
            memoryId,
            expectedRevision: SilanRevision.make(4),
          },
        },
      },
    ]);
    expect(queue.isHidden(ENV_A, memItem.key)).toBe(true);
    expect(unloadTarget.count("pagehide")).toBe(0);

    // Pruning the other kind must not clear a committed memory key.
    queue.pruneRemoved(ENV_A, new Set(), "understanding");
    expect(queue.isHidden(ENV_A, memItem.key)).toBe(true);

    queue.pruneRemoved(ENV_A, new Set(), "memory");
    expect(queue.isHidden(ENV_A, memItem.key)).toBe(false);
  });

  it("cancels cleanly on undo across remount and prevents commit or unload flush", async () => {
    const { memItem } = makeAboutItems();
    const unloadTarget = createFakeUnloadTarget();
    const commitForget = vi.fn(async () => {});
    const toasts: Array<{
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
    expect(queue.schedule(ENV_A, memItem)).toBe(true);
    expect(unloadTarget.count("pagehide")).toBe(1);
    expect(unloadTarget.count("beforeunload")).toBe(1);

    // Unmount and remount before clicking Undo.
    unsubFirst();
    const remountListener = vi.fn();
    const unsubRemount = queue.subscribe(ENV_A, remountListener);

    toasts[0]!.onUndo();
    expect(remountListener).toHaveBeenCalledTimes(1);
    expect(queue.isHidden(ENV_A, memItem.key)).toBe(false);
    expect(unloadTarget.count("pagehide")).toBe(0);
    expect(unloadTarget.count("beforeunload")).toBe(0);

    await toasts[0]!.onCommit();
    unloadTarget.dispatch("beforeunload");
    unloadTarget.dispatch("pagehide");
    expect(commitForget).not.toHaveBeenCalled();

    unsubRemount();
  });

  it("flushes all pending forgets once on pagehide or beforeunload and dismisses open toasts", async () => {
    const { memItem, undItem, memoryId, understandingId } = makeAboutItems();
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
      openUndoToast: ({ key, onCommit }) => ({
        dismiss: () => {
          dismissed.push(key);
          // Mirror real showSilanUndoToast.dismiss(), which calls onCommit().
          void onCommit();
        },
      }),
      unloadTarget,
    });

    expect(queue.schedule(ENV_A, memItem)).toBe(true);
    expect(queue.schedule(ENV_B, undItem)).toBe(true);
    expect(committed).toHaveLength(0);

    // Standard unload fires beforeunload then pagehide; each forget must be sent exactly once.
    unloadTarget.dispatch("beforeunload");
    unloadTarget.dispatch("pagehide");

    expect(committed).toEqual([
      {
        environmentId: ENV_A,
        payload: {
          kind: "memory",
          key: memItem.key,
          change: {
            action: "forget",
            memoryId,
            expectedRevision: SilanRevision.make(4),
          },
        },
      },
      {
        environmentId: ENV_B,
        payload: {
          kind: "understanding",
          key: undItem.key,
          change: {
            action: "retract",
            understandingId,
            expectedRevision: SilanRevision.make(7),
          },
        },
      },
    ]);
    expect(dismissed).toEqual([memItem.key, undItem.key]);
    expect(unloadTarget.count("pagehide")).toBe(0);
    expect(unloadTarget.count("beforeunload")).toBe(0);

    // Direct pagehide without beforeunload also flushes once prior commits settle.
    await Promise.resolve();
    queue.pruneRemoved(ENV_A, new Set(), "memory");
    expect(queue.schedule(ENV_A, memItem)).toBe(true);
    unloadTarget.dispatch("pagehide");
    expect(committed).toHaveLength(3);
  });

  it("restores hidden state on commit failure and never prunes in-flight commits", async () => {
    const { undItem } = makeAboutItems();
    const unloadTarget = createFakeUnloadTarget();
    let resolveInFlight!: () => void;
    let shouldFail = false;

    const toasts: Array<{ readonly onCommit: () => Promise<void> }> = [];
    const queue = createSilanHerForgetQueue({
      commitForget: async () => {
        if (shouldFail) {
          throw new Error("Server unreachable");
        }
        await new Promise<void>((resolve) => {
          resolveInFlight = resolve;
        });
      },
      openUndoToast: (args) => {
        toasts.push(args);
        return { dismiss: () => {} };
      },
      unloadTarget,
    });

    expect(queue.schedule(ENV_A, undItem)).toBe(true);
    const commitPromise = toasts[0]!.onCommit();
    // While the RPC is in flight, pruneRemoved must leave the key hidden.
    queue.pruneRemoved(ENV_A, new Set(), "understanding");
    expect(queue.isHidden(ENV_A, undItem.key)).toBe(true);

    resolveInFlight();
    await commitPromise;
    queue.pruneRemoved(ENV_A, new Set(), "understanding");
    expect(queue.isHidden(ENV_A, undItem.key)).toBe(false);

    // Failed normal commit restores the row and rethrows for the error toast.
    shouldFail = true;
    expect(queue.schedule(ENV_A, undItem)).toBe(true);
    expect(queue.isHidden(ENV_A, undItem.key)).toBe(true);
    await expect(toasts[1]!.onCommit()).rejects.toThrow("Server unreachable");
    expect(queue.isHidden(ENV_A, undItem.key)).toBe(false);

    // Failed unload flush restores the row without an unhandled rejection.
    expect(queue.schedule(ENV_A, undItem)).toBe(true);
    unloadTarget.dispatch("pagehide");
    await Promise.resolve();
    expect(queue.isHidden(ENV_A, undItem.key)).toBe(false);
  });
});
