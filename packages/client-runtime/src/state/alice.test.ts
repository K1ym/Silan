import { EnvironmentId, UnknownUnionMember } from "@t3tools/contracts";
import {
  AliceConversationId,
  AliceMessageId,
  AliceRunId,
  AlicePrincipalId,
  AliceRevision,
  AliceWorkObjectId,
  AliceScopeId,
  type AliceConversation,
  type AliceConversationMessage,
} from "@t3tools/contracts/alice/domain";
import {
  AliceAccessDeniedError,
  type AliceRunEvent,
  type AliceRunSummary,
} from "@t3tools/contracts/alice/protocol";
import { AliceWorkId, type AliceWork } from "@t3tools/contracts/alice/work";
import { describe, expect, it } from "vite-plus/test";
import { AtomRegistry } from "effect/reactivity";
import { makeAlicePendingMessage } from "../operations/alice.ts";

import {
  aliceModelConfigured,
  aliceRunRetryable,
  applyAliceEvent as applyEvent,
  applyAliceMutation,
  applyAliceRunEvent,
  aliceSteeringStatus,
  aliceRunForStop,
  emptyAliceRuns,
  mergeAliceRunsPage,
  beginAliceDetail,
  createAliceDrafts,
  emptyAliceState,
  isAliceAccessDenied,
  mergeAliceConversationPage,
  mergeAliceDetail,
  mergeAliceMessagePage,
  resolveAliceEnvironment,
  resolveAliceReadiness,
  seedAliceWorkProgress,
} from "./alice.ts";

const environmentId = EnvironmentId.make("local");
const otherEnvironmentId = EnvironmentId.make("remote");
const ownerScope = AliceScopeId.make("owner");
const id = AliceConversationId.make("conversation");
const now = "2026-11-18T12:00:00.000Z";
const applyAliceEvent = (
  state: Parameters<typeof applyEvent>[0],
  event: Parameters<typeof applyEvent>[1],
  target = environmentId,
) => applyEvent(state, event, target);
const snapshot = { type: "snapshot", environmentId, ownerScope } as const;

function conversation(revision = 1): AliceConversation {
  return {
    id,
    environmentId,
    ownerScope,
    title: null,
    revision: AliceRevision.make(revision),
    messageCount: revision,
    lastMessageAt: now,
    createdAt: now,
    updatedAt: now,
    createdByPrincipalId: AlicePrincipalId.make("owner"),
    lifecycle: "active",
  };
}

function message(ordinal: number): AliceConversationMessage {
  return {
    id: AliceMessageId.make(`message-${ordinal}`),
    conversationId: id,
    environmentId,
    ownerScope,
    ordinal,
    revision: AliceRevision.make(1),
    kind: "user",
    content: `Message ${ordinal}`,
    createdAt: now,
    updatedAt: now,
    authorPrincipalId: AlicePrincipalId.make("owner"),
    lifecycle: "active",
  };
}

function append(sequence: number) {
  return {
    type: "messageAppended",
    sequence,
    environmentId,
    ownerScope,
    conversation: conversation(sequence),
    message: message(sequence),
  } as const;
}

describe("Alice state", () => {
  it("replays from the last applied event and merges an older in-flight detail without duplicates", () => {
    let state = applyAliceEvent(emptyAliceState, { ...snapshot, reset: true, sequence: 1 });
    state = beginAliceDetail(state, id);
    state = applyAliceEvent(state, { ...snapshot, reset: false, sequence: 3 });
    expect(state.afterSequence).toBe(1);
    state = applyAliceEvent(state, append(2));
    state = applyAliceEvent(state, append(3));
    expect(applyAliceEvent(state, append(2))).toBe(state);
    expect(
      applyAliceEvent(state, { ...append(4), environmentId: otherEnvironmentId }, environmentId),
    ).toBe(state);
    state = mergeAliceDetail(state, {
      conversation: conversation(2),
      messages: [message(2), message(1)],
      nextCursor: null,
      sequence: 2,
    });
    expect(state.afterSequence).toBe(3);
    expect(state.details.get(id)?.conversation?.revision).toBe(3);
    expect(state.details.get(id)?.messages.map((entry) => entry.ordinal)).toEqual([1, 2, 3]);
  });

  it("adds the fork in history and loads its copied page independently", () => {
    const state = mergeAliceDetail(emptyAliceState, {
      conversation: conversation(),
      messages: [message(1)],
      nextCursor: null,
      sequence: 1,
    });
    const fork = { ...conversation(), id: AliceConversationId.make("fork") };
    const copied = { ...message(1), id: AliceMessageId.make("copied"), conversationId: fork.id };
    const created = applyAliceMutation(state, { conversation: fork });
    const loaded = mergeAliceDetail(beginAliceDetail(created, fork.id), {
      conversation: fork,
      messages: [copied],
      nextCursor: null,
      sequence: 2,
    });
    expect(loaded.conversations).toContainEqual(fork);
    expect(loaded.details.get(id)?.messages).toEqual([message(1)]);
    expect(loaded.details.get(fork.id)?.messages).toEqual([copied]);
  });

  it("discards stale pages on a reset, including when the server watermark moves backward", () => {
    const state = mergeAliceConversationPage(
      applyAliceEvent(emptyAliceState, { ...snapshot, reset: true, sequence: 9 }),
      { conversations: [conversation()], sequence: 9, nextCursor: null },
      true,
    );
    const reset = applyAliceEvent(state, { ...snapshot, reset: true, sequence: 2 });
    expect(reset).toMatchObject({ afterSequence: 2, generation: 2, conversations: [] });
    expect(reset.details.size).toBe(0);
    expect(reset.conversationCursor).toBeUndefined();
  });

  it("applies title updates to list and detail without replacing messages", () => {
    const state = mergeAliceDetail(
      applyAliceEvent(emptyAliceState, { ...snapshot, reset: true, sequence: 1 }),
      { conversation: conversation(1), messages: [message(1)], nextCursor: null, sequence: 1 },
    );
    const renamed = { ...conversation(2), title: "New title" };
    const event = {
      ...snapshot,
      type: "conversationUpdated" as const,
      sequence: 2,
      conversation: renamed,
    };
    const updated = applyAliceEvent(state, event);
    expect(updated.conversations).toEqual([renamed]);
    expect(updated.details.get(id)?.conversation).toBe(renamed);
    expect(updated.details.get(id)?.messages).toBe(state.details.get(id)?.messages);
    expect(applyAliceEvent(updated, event)).toBe(updated);
  });

  it("keeps message and conversation cursors independent of the live watermark", () => {
    let state = applyAliceEvent(emptyAliceState, { ...snapshot, reset: true, sequence: 2 });
    const cursor = { conversationId: id, updatedAt: now, sequence: 2 };
    state = mergeAliceConversationPage(
      state,
      {
        conversations: [conversation(3)],
        sequence: 3,
        nextCursor: cursor,
      },
      true,
    );
    state = mergeAliceDetail(state, {
      conversation: conversation(3),
      messages: [message(3)],
      nextCursor: { ordinal: 3, messageId: message(3).id },
      sequence: 3,
    });
    state = applyAliceEvent(state, append(3));
    state = mergeAliceMessagePage(state, id, {
      messages: [message(2)],
      nextCursor: { ordinal: 2, messageId: message(2).id },
    });
    expect(state.afterSequence).toBe(3);
    expect(state.conversationCursor).toEqual(cursor);
    expect(state.details.get(id)?.messages.map((entry) => entry.ordinal)).toEqual([2, 3]);
    expect(state.details.get(id)?.cursor?.ordinal).toBe(2);
    state = mergeAliceConversationPage(
      state,
      {
        conversations: [conversation(2)],
        sequence: 4,
        nextCursor: null,
      },
      false,
    );
    expect(state.conversations.map((entry) => entry.revision)).toEqual([3]);
    expect(state.afterSequence).toBe(3);
  });

  it("keeps a resumed stream dense after a gap by asking for fresh pages", () => {
    const initial = applyAliceEvent(emptyAliceState, { ...snapshot, reset: true, sequence: 1 });
    const state = applyAliceEvent(initial, append(4));
    expect(state).toMatchObject({ generation: 2, afterSequence: 4 });
    expect(state.conversationCursor).toBeUndefined();
  });
});

describe("Alice environment readiness", () => {
  it("distinguishes config loading, disconnects, unsupported servers, and denied access", () => {
    expect(resolveAliceReadiness("connected", null, "allowed")).toBe("loading");
    expect(resolveAliceReadiness("reconnecting", { aliceConversations: true }, "allowed")).toBe(
      "offline",
    );
    expect(resolveAliceReadiness("connected", {}, "allowed")).toBe("unsupported");
    expect(resolveAliceReadiness("connected", { aliceConversations: true }, "loading")).toBe(
      "loading",
    );
    expect(resolveAliceReadiness("connected", { aliceConversations: true }, "denied")).toBe(
      "access-denied",
    );
    expect(resolveAliceReadiness("connected", { aliceConversations: true }, "allowed")).toBe(
      "ready",
    );
    expect(isAliceAccessDenied(new AliceAccessDeniedError())).toBe(true);
    expect(isAliceAccessDenied({ _tag: "EnvironmentAuthorizationError" })).toBe(true);
  });

  it("prefers explicit selections, then an eligible primary or the sole eligible remote", () => {
    const third = EnvironmentId.make("remote-2");
    const ready = { status: "ready", modelConfigured: false } as const;
    const offline = { status: "offline" } as const;
    const environments = new Map<EnvironmentId, typeof ready | typeof offline>([
      [environmentId, ready],
      [otherEnvironmentId, offline],
      [third, ready],
    ]);
    const resolve = (explicit: EnvironmentId | undefined, primary: EnvironmentId | null) =>
      resolveAliceEnvironment({ explicit, primary, environments, catalogReady: true });
    expect(resolve(otherEnvironmentId, environmentId)).toEqual({
      environmentId: otherEnvironmentId,
      ...offline,
    });
    expect(resolve(undefined, environmentId)).toEqual({ environmentId, ...ready });
    expect(resolve(undefined, otherEnvironmentId)).toEqual({ status: "select-environment" });
    environments.delete(third);
    expect(resolve(undefined, otherEnvironmentId)).toEqual({ environmentId, ...ready });
    environments.clear();
    expect(resolve(undefined, null)).toEqual({ status: "offline", environmentId: null });
  });

  it("uses the server's Alice model readiness", () => {
    expect(aliceModelConfigured({})).toBe(false);
    expect(aliceModelConfigured({ aliceRuns: { modelConfigured: false } })).toBe(false);
    expect(aliceModelConfigured({ aliceRuns: { modelConfigured: true } })).toBe(true);
  });
});

it.each(["Create", "Append"] as const)("settles %s drafts across tabs", (kind) => {
  const draftId = kind === "Create" ? null : id;
  const values = new Map<string, string>();
  const storage = () => ({
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  });
  const drafts = createAliceDrafts(storage);
  const registry = AtomRegistry.make();
  drafts.setText(registry, environmentId, id, "local");
  drafts.setText(registry, otherEnvironmentId, id, "remote");
  drafts.setText(registry, environmentId, draftId, "new conversation");
  const noteReference = {
    kind: "note",
    objectId: AliceWorkObjectId.make("fixture-note"),
    blockIds: ["opening"],
  } as const;
  const pending = makeAlicePendingMessage({
    conversation: kind === "Create" ? null : conversation(),
    text: "new conversation",
    surface: "web",
    commandId: "retry",
    noteReference,
    runRequest: { materials: [{ name: "agenda.md", text: "Saved facts" }] },
  });
  expect(pending?._tag).toBe(kind);
  if (!pending) throw new Error("expected pending");
  expect(pending._tag === "Create" ? pending.input.initialMessage : pending.input).toMatchObject({
    noteReference,
  });
  const otherTab = createAliceDrafts(storage);
  const otherRegistry = AtomRegistry.make();
  otherRegistry.get(otherTab.atom(environmentId, draftId));
  drafts.update(registry, environmentId, draftId, (draft) => ({ ...draft, pending }));
  otherTab.setText(otherRegistry, environmentId, draftId, "edited in another tab");
  otherTab.editMaterials(otherRegistry, environmentId, draftId, (materials) => [
    ...materials,
    { name: "second.txt", text: "Added from stale tab" },
  ]);
  const restored = createAliceDrafts(storage);
  expect(AtomRegistry.make().get(restored.atom(environmentId, draftId)).pending).toEqual(pending);
  drafts.settlePending(registry, environmentId, draftId, {
    commandId: pending.input.commandId,
    saved: true,
    sentContent: "new conversation",
    sentMaterials: [{ name: "agenda.md", text: "Saved facts" }],
    ...(kind === "Create" ? { createdConversationId: id, canMoveLocalFollowUp: true } : {}),
  });
  const next = AtomRegistry.make();
  if (kind === "Create") expect(next.get(restored.atom(environmentId, id)).text).toBe("local");
  expect(next.get(restored.atom(otherEnvironmentId, id)).text).toBe("remote");
  expect(next.get(restored.atom(environmentId, draftId))).toEqual({
    text: "edited in another tab",
    materials: [{ name: "second.txt", text: "Added from stale tab" }],
    pending: null,
  });
  otherTab.setText(otherRegistry, environmentId, draftId, "edited again after settlement");
  const reopened = AtomRegistry.make();
  expect(reopened.get(restored.atom(environmentId, draftId))).toEqual({
    text: "edited again after settlement",
    materials: [{ name: "second.txt", text: "Added from stale tab" }],
    pending: null,
  });
});

it("merges run deltas without replacing the structure and resets gaps with a new baseline", () => {
  const conversationId = AliceConversationId.make("run-conversation");
  const runId = AliceRunId.make("run-1");
  const run = {
    id: runId,
    inputMessageId: AliceMessageId.make("run-input"),
    status: "running" as const,
    failure: null,
    materialNames: ["notes.md"],
    activity: [{ kind: "inspection", name: "notes.md", range: { start: 0, end: 10 } }] as const,
    sequence: 2,
    text: "First",
  };
  const completedRun = {
    ...run,
    id: AliceRunId.make("previous-run"),
    inputMessageId: AliceMessageId.make("previous-input"),
    status: "completed" as const,
    text: "Previous reply",
    sequence: 1,
  };
  const page = { runSequence: 2, runs: [completedRun, run] };
  const state = mergeAliceRunsPage(emptyAliceRuns, page, 0, true);
  const delta = {
    environmentId,
    ownerScope: AliceScopeId.make("personal:local-owner"),
    conversationId,
    type: "textDelta" as const,
    sequence: 3,
    runId,
    text: " word",
  };
  const next = applyAliceRunEvent(state, delta, environmentId, conversationId);
  expect(next.runs).toBe(state.runs);
  expect(next.runs.get(run.inputMessageId)?.activity).toBe(
    state.runs.get(run.inputMessageId)?.activity,
  );
  expect(next.text.get(runId)?.text).toBe("First word");
  expect(next.text.get(completedRun.id)).toBe(state.text.get(completedRun.id));
  expect(applyAliceRunEvent(next, delta, environmentId, conversationId)).toBe(next);
  expect(
    applyAliceRunEvent(
      next,
      { ...delta, environmentId: otherEnvironmentId },
      environmentId,
      conversationId,
    ),
  ).toBe(next);
  expect(mergeAliceRunsPage(next, page, 0, false)).toBe(next);

  const batch = { ...delta, fromSequence: 4, sequence: 6, text: " in a batch" };
  const replayed = applyAliceRunEvent(next, batch, environmentId, conversationId);
  expect(replayed.afterSequence).toBe(6);
  expect(replayed.text.get(runId)?.text).toBe("First word in a batch");
  expect(applyAliceRunEvent(replayed, batch, environmentId, conversationId)).toBe(replayed);

  const gap = applyAliceRunEvent(next, { ...delta, sequence: 5 }, environmentId, conversationId);
  expect(gap.generation).toBe(1);
  expect(gap.afterSequence).toBeUndefined();
  expect(mergeAliceRunsPage(gap, page, 0, true)).toBe(gap);
  const fresh = mergeAliceRunsPage(
    gap,
    {
      runSequence: 6,
      runs: [{ ...run, text: "Recovered", sequence: 6, status: "completed" }],
    },
    1,
    true,
  );
  expect(fresh.text.get(runId)?.text).toBe("Recovered");
  expect(fresh.runs.get(run.inputMessageId)?.status).toBe("completed");
  expect(
    applyAliceRunEvent(
      fresh,
      { ...delta, type: "snapshot", reset: true, sequence: 1 },
      environmentId,
      conversationId,
    ),
  ).toMatchObject({
    runs: new Map(),
    needsPageReset: "backward",
  });

  const olderMsg = message(1);
  const newerMsg = message(2);
  const liveMsg = message(3);
  const detailWithOlderPage = applyAliceMutation(
    mergeAliceMessagePage(
      mergeAliceDetail(emptyAliceState, {
        conversation: conversation(2),
        messages: [newerMsg],
        nextCursor: { ordinal: 2, messageId: newerMsg.id },
        sequence: 4,
      }),
      id,
      { messages: [olderMsg], nextCursor: null },
    ),
    { conversation: conversation(3), message: liveMsg },
  );
  expect(detailWithOlderPage.details.get(id)?.messages).toEqual([olderMsg, newerMsg, liveMsg]);
  expect(detailWithOlderPage.details.get(id)?.cursor).toBeNull();

  const gapRebaselined = mergeAliceDetail(
    detailWithOlderPage,
    {
      conversation: conversation(2),
      messages: [newerMsg],
      nextCursor: { ordinal: 2, messageId: newerMsg.id },
      sequence: 4,
    },
    "gap",
  );
  expect(gapRebaselined.details.get(id)?.messages).toEqual([newerMsg, liveMsg]);
  expect(gapRebaselined.details.get(id)?.cursor).toEqual({
    ordinal: 2,
    messageId: newerMsg.id,
  });

  const backwardRebaselined = mergeAliceDetail(
    detailWithOlderPage,
    {
      conversation: conversation(1),
      messages: [newerMsg],
      nextCursor: { ordinal: 2, messageId: newerMsg.id },
      sequence: 2,
    },
    "backward",
  );
  expect(backwardRebaselined.details.get(id)?.conversation?.revision).toBe(1);
  expect(backwardRebaselined.details.get(id)?.messages).toEqual([newerMsg]);
  expect(backwardRebaselined.details.get(id)?.cursor).toEqual({
    ordinal: 2,
    messageId: newerMsg.id,
  });
});

it("retains the interrupted reply when a fresh continuation run is queued", () => {
  const runId = AliceRunId.make("interrupted");
  const run = {
    id: runId,
    inputMessageId: message(1).id,
    status: "running" as const,
    failure: null,
    materialNames: [],
    text: "Saved partial",
    sequence: 3,
  };
  const state = mergeAliceRunsPage(emptyAliceRuns, { runSequence: 3, runs: [run] }, 0, true);
  const stop = { ...run, status: "interrupted" as const, sequence: 4 };
  const stopped = mergeAliceRunsPage(state, { runSequence: 4, runs: [stop] }, 0, false);
  const event = { environmentId, ownerScope, conversationId: id, type: "runUpdated" as const };
  const streamed = applyAliceRunEvent(
    stopped,
    { ...event, sequence: 4, run: stop },
    environmentId,
    id,
  );
  const continuation = {
    ...run,
    id: AliceRunId.make("continuation"),
    status: "queued" as const,
    inputMessageId: message(2).id,
  };
  const continued = applyAliceRunEvent(
    streamed,
    { ...event, sequence: 5, run: continuation },
    environmentId,
    id,
  );
  expect(continued.runs.get(run.inputMessageId)?.status).toBe("interrupted");
  expect(continued.text.get(runId)?.text).toBe("Saved partial");
  expect(continued.runs.get(continuation.inputMessageId)?.status).toBe("queued");
  expect(continued.text.get(continuation.id)?.text).toBe("");

  const replacement = { ...continuation, inputMessageId: run.inputMessageId };
  const replaced = applyAliceRunEvent(
    streamed,
    { ...event, sequence: 5, run: replacement },
    environmentId,
    id,
  );
  expect(replaced.needsPageReset).toBe("gap");
  expect(replaced.text.get(runId)?.text).toBe("Saved partial");
  const page = { runSequence: 5, runs: [{ ...replacement, sequence: 5, text: run.text }] };
  const refreshed = mergeAliceRunsPage(replaced, page, replaced.generation, true);
  expect(refreshed.runs.get(run.inputMessageId)?.id).toBe(replacement.id);
  expect(refreshed.text.get(replacement.id)?.text).toBe("Saved partial");
  expect(mergeAliceRunsPage(refreshed, { runSequence: 4, runs: [stop] }, 1, false)).toBe(refreshed);
});

it("applies appended activity incrementally and rebases on gaps, duplicates and terminal updates", () => {
  const conversationId = AliceConversationId.make("run-conversation");
  const runId = AliceRunId.make("run-1");
  const inputMessageId = AliceMessageId.make("run-input");
  const baseRun = {
    id: runId,
    inputMessageId,
    status: "running" as const,
    failure: null,
    materialNames: [],
    activity: [{ kind: "tool" as const, tool: "alpha" }],
    sequence: 2,
    text: "First",
  };
  const state = mergeAliceRunsPage(emptyAliceRuns, { runSequence: 2, runs: [baseRun] }, 0, true);
  const append = (index: number, tool: string, sequence: number) =>
    ({
      environmentId,
      ownerScope,
      conversationId,
      type: "activityAppended",
      runId,
      index,
      activity: { kind: "tool", tool },
      sequence,
    }) as const;

  const first = applyAliceRunEvent(state, append(1, "beta", 3), environmentId, conversationId);
  expect(first.afterSequence).toBe(3);
  expect(first.runs.get(inputMessageId)?.activity).toEqual([
    { kind: "tool", tool: "alpha" },
    { kind: "tool", tool: "beta" },
  ]);
  expect(first.text.get(runId)?.text).toBe("First");

  const second = applyAliceRunEvent(first, append(2, "gamma", 4), environmentId, conversationId);
  expect(second.runs.get(inputMessageId)?.activity).toHaveLength(3);
  expect(second.text.get(runId)?.sequence).toBe(4);

  for (const bad of [
    append(4, "delta", 5),
    append(1, "beta", 5),
    { ...append(0, "delta", 5), runId: AliceRunId.make("other") },
  ]) {
    const next = applyAliceRunEvent(second, bad, environmentId, conversationId);
    expect(next.needsPageReset).toBe("gap");
    expect(next.generation).toBe(second.generation + 1);
  }

  const unknownKind = {
    ...append(3, "delta", 5),
    activity: new UnknownUnionMember("kind", "futureKind"),
  };
  const skipped = applyAliceRunEvent(second, unknownKind, environmentId, conversationId);
  expect(skipped.afterSequence).toBe(5);
  expect(skipped.runs).toBe(second.runs);

  const terminal = {
    ...baseRun,
    status: "completed" as const,
    activity: [
      { kind: "tool" as const, tool: "alpha" },
      { kind: "tool" as const, tool: "beta" },
      { kind: "budget" as const, limit: "toolRounds" as const },
    ],
    sequence: 6,
  };
  const settled = applyAliceRunEvent(
    skipped,
    { environmentId, ownerScope, conversationId, type: "runUpdated", sequence: 6, run: terminal },
    environmentId,
    conversationId,
  );
  expect(settled.runs.get(inputMessageId)).toBe(terminal);
});

it("applies work progress deltas in order and rebases from listWork on gaps", () => {
  const conversationId = AliceConversationId.make("work-conversation");
  const workId = AliceWorkId.make("f".repeat(32));
  const seeded = mergeAliceRunsPage(emptyAliceRuns, { runSequence: 0, runs: [] }, 0, true);
  const event = (
    sequence: number,
    fields: Partial<Extract<AliceRunEvent, { type: "workProgress" }>>,
  ) =>
    ({
      environmentId,
      ownerScope,
      conversationId,
      sequence,
      type: "workProgress" as const,
      workId,
      attempt: 1,
      ...fields,
    }) as Extract<AliceRunEvent, { type: "workProgress" }>;
  const apply = (
    state: Parameters<typeof applyAliceRunEvent>[0],
    runEvent: Parameters<typeof applyAliceRunEvent>[1],
  ) => applyAliceRunEvent(state, runEvent, environmentId, conversationId);

  // In order: steps replace wholesale with their window counters, tests
  // replace, files append at the recorded offset.
  const first = apply(
    seeded,
    event(1, {
      revision: 1,
      steps: [{ text: "draft", status: "running" }],
      stepsBefore: 2,
      stepsAfter: 4,
    }),
  );
  expect(first.workProgress.get(workId)).toEqual({
    attempt: 1,
    progress: {
      revision: 1,
      steps: [{ text: "draft", status: "running" }],
      stepsBefore: 2,
      stepsAfter: 4,
      files: [],
    },
  });

  const second = apply(
    first,
    event(2, {
      revision: 2,
      steps: [
        { text: "draft", status: "completed" },
        { text: "test", status: "running" },
      ],
      tests: { passed: 3, failed: 1, total: 4 },
      filesAdded: { from: 0, paths: ["src/a.ts"] },
    }),
  );
  const secondEntry = second.workProgress.get(workId)?.progress;
  expect(secondEntry).toMatchObject({
    revision: 2,
    tests: { passed: 3, failed: 1, total: 4 },
    files: ["src/a.ts"],
  });
  // `steps` present means before/after absent reset to 0.
  expect(secondEntry?.stepsBefore).toBeUndefined();
  expect(secondEntry?.stepsAfter).toBeUndefined();

  // A revision that is not the next one drops the entry and asks for a rebase.
  const gapped = apply(
    second,
    event(3, { revision: 4, tests: { passed: 4, failed: 0, total: 4 } }),
  );
  expect(gapped.workProgress.has(workId)).toBe(false);
  expect(gapped.workProgressRefetch).toBe(second.workProgressRefetch + 1);
  expect(gapped.afterSequence).toBe(3);

  // The same drop happens when filesAdded does not continue the file list.
  const badFiles = apply(second, event(3, { revision: 3, filesAdded: { from: 5, paths: ["x"] } }));
  expect(badFiles.workProgress.has(workId)).toBe(false);
  expect(badFiles.workProgressRefetch).toBe(second.workProgressRefetch + 1);

  // A new attempt rebases from empty at revision 1.
  const attempt = apply(
    second,
    event(3, { revision: 1, attempt: 2, filesAdded: { from: 0, paths: ["b.ts"] } }),
  );
  expect(attempt.workProgress.get(workId)).toEqual({
    attempt: 2,
    progress: { revision: 1, files: ["b.ts"] },
  });
  expect(attempt.workProgress.get(workId)?.progress.tests).toBeUndefined();
  expect(attempt.workProgress.get(workId)?.progress.steps).toBeUndefined();

  // A stream gap clears every entry and bumps the refetch counter.
  const reset = apply(attempt, event(5, { revision: 2 }));
  expect(reset.needsPageReset).toBe("gap");
  expect(reset.workProgress.size).toBe(0);
  expect(reset.workProgressRefetch).toBe(attempt.workProgressRefetch + 1);

  // Unknown newer event types still decode to `ignored` and only advance the sequence.
  const ignored = apply(second, {
    environmentId,
    ownerScope,
    conversationId,
    sequence: 3,
    type: "ignored" as const,
  });
  expect(ignored.workProgress).toBe(second.workProgress);
  expect(ignored.afterSequence).toBe(3);
});

it("seeds work progress from listWork without overwriting fresher live entries", () => {
  const workId = AliceWorkId.make("e".repeat(32));
  const progress = (revision: number) => ({ revision, files: [`rev-${revision}.ts`] });
  const work = (attempt: number, revision: number) =>
    ({ id: workId, delegation: { attempt, progress: progress(revision) } }) as unknown as AliceWork;

  const empty = seedAliceWorkProgress(emptyAliceRuns, []);
  expect(empty).toBe(emptyAliceRuns);

  const seeded = seedAliceWorkProgress(emptyAliceRuns, [work(1, 3)]);
  expect(seeded.workProgress.get(workId)).toEqual({ attempt: 1, progress: progress(3) });

  // Live stream entries win over an equal-or-older seed.
  const live = {
    ...seeded,
    workProgress: new Map([[workId, { attempt: 1, progress: progress(5) }]]),
  };
  expect(seedAliceWorkProgress(live, [work(1, 3)])).toBe(live);
  expect(seedAliceWorkProgress(live, [work(1, 5)])).toBe(live);

  // A newer attempt or a higher revision does replace the entry.
  const nextAttempt = seedAliceWorkProgress(live, [work(2, 1)]);
  expect(nextAttempt.workProgress.get(workId)).toEqual({ attempt: 2, progress: progress(1) });
  const higher = seedAliceWorkProgress(live, [work(1, 7)]);
  expect(higher.workProgress.get(workId)).toEqual({ attempt: 1, progress: progress(7) });
});

it("skips run events it cannot read without breaking the stream", () => {
  const conversationId = AliceConversationId.make("run-conversation");
  const runId = AliceRunId.make("run-1");
  const run = {
    id: runId,
    inputMessageId: AliceMessageId.make("run-input"),
    status: "running" as const,
    failure: null,
    materialNames: [],
    sequence: 2,
    text: "First",
  };
  const state = mergeAliceRunsPage(emptyAliceRuns, { runSequence: 2, runs: [run] }, 0, true);
  const ignored = applyAliceRunEvent(
    state,
    { environmentId, ownerScope, conversationId, type: "ignored", sequence: 3 },
    environmentId,
    conversationId,
  );
  expect(ignored.afterSequence).toBe(3);
  expect(ignored.runs).toBe(state.runs);
  expect(ignored.text).toBe(state.text);

  const delta = {
    environmentId,
    ownerScope,
    conversationId,
    type: "textDelta" as const,
    sequence: 4,
    runId,
    text: " word",
  };
  const next = applyAliceRunEvent(ignored, delta, environmentId, conversationId);
  expect(next.text.get(runId)?.text).toBe("First word");

  const gap = applyAliceRunEvent(
    ignored,
    { environmentId, ownerScope, conversationId, type: "ignored", sequence: 9 },
    environmentId,
    conversationId,
  );
  expect(gap.needsPageReset).toBe("gap");
});

it("keeps a steering message in place from append through consumption", () => {
  const first = {
    id: AliceRunId.make("active"),
    inputMessageId: message(1).id,
    status: "running" as const,
    failure: null,
    materialNames: [],
  };
  const sent = { ...message(2), steering: true as const };
  const pending = {
    ...first,
    id: AliceRunId.make("steering"),
    inputMessageId: sent.id,
    status: "queued" as const,
    steering: "pending" as const,
  };
  const page = {
    runSequence: 3,
    runs: [
      { ...pending, text: "", sequence: 3 },
      { ...first, text: "First", sequence: 2 },
    ],
  };
  const state = mergeAliceRunsPage(emptyAliceRuns, page, 0, true);
  expect(aliceSteeringStatus(sent, undefined)).toBe("pending");
  expect(aliceSteeringStatus(sent, state.runs.get(sent.id))).toBe("pending");
  expect(aliceRunForStop(state.runs)?.id).toBe(first.id);
  expect(aliceRunForStop(new Map([[sent.id, pending]]))).toBeUndefined();
  const consumed = applyAliceRunEvent(
    state,
    {
      environmentId,
      ownerScope,
      conversationId: id,
      type: "runUpdated",
      sequence: 4,
      run: { ...pending, status: "completed", steering: "consumed" },
    },
    environmentId,
    id,
  );
  expect(aliceSteeringStatus(sent, consumed.runs.get(sent.id))).toBe("consumed");
  expect(mergeAliceRunsPage(consumed, page, 0, false)).toBe(consumed);
  expect([...consumed.runs.keys()]).toEqual([...state.runs.keys()]);
  expect(consumed.text.get(first.id)).toBe(state.text.get(first.id));
});

it("exposes the shared run retryability rule for the retry affordance", () => {
  const failedRun = {
    id: AliceRunId.make("run-1"),
    inputMessageId: AliceMessageId.make("run-input"),
    status: "failed",
    failure: "modelTimeout",
    materialNames: [],
  } satisfies AliceRunSummary;
  expect(aliceRunRetryable(failedRun)).toBe(true);
  expect(
    aliceRunRetryable({
      ...failedRun,
      failure: "invalidResponse",
      activity: [
        {
          kind: "note",
          tool: "createNote",
          objectId: AliceWorkObjectId.make("note-1"),
          revision: AliceRevision.make(1),
        },
      ],
    }),
  ).toBe(false);
});
