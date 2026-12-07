import { EnvironmentId, IsoDateTime, UnknownUnionMember } from "@t3tools/contracts";
import {
  SilanCredentialId,
  SilanCredentialRequestId,
  type SilanCredentialRequestRecord,
} from "@t3tools/contracts/silan/credentials";
import {
  SilanConversationId,
  SilanMemoryId,
  SilanMessageId,
  SilanQueuedMessageId,
  SilanRunId,
  SilanPrincipalId,
  SilanRevision,
  SilanSpaceId,
  SilanSpaceMountId,
  SilanWorkObjectId,
  SilanScopeId,
  type SilanConversation,
  type SilanConversationMessage,
  type SilanQueuedMessage,
} from "@t3tools/contracts/silan/domain";
import {
  SilanAccessDeniedError,
  type SilanRunEvent,
  type SilanRunSummary,
} from "@t3tools/contracts/silan/protocol";
import { SilanWorkId, type SilanWork } from "@t3tools/contracts/silan/work";
import { describe, expect, it } from "vite-plus/test";
import { AtomRegistry } from "effect/reactivity";
import {
  makeSilanPendingMessage,
  resolveSilanClientTimeZone,
  resolveSilanClientUiLocale,
} from "../operations/silan.ts";

import {
  silanModelConfigured,
  silanRunRetryable,
  applySilanEvent as applyEvent,
  applySilanMutation,
  applySilanQueueMutation,
  applySilanRunEvent,
  silanSteeringStatus,
  silanRunForStop,
  emptySilanRuns,
  mergeSilanRunsPage,
  beginSilanDetail,
  createSilanDrafts,
  emptySilanState,
  isSilanAccessDenied,
  mergeSilanAroundPage,
  mergeSilanConversationPage,
  mergeSilanCredentialRequests,
  mergeSilanDetail,
  mergeSilanMessagePage,
  resolveSilanEnvironment,
  resolveSilanReadiness,
  resolveSilanSurfaceGate,
  seedSilanWorkProgress,
  selectPendingSilanCredentialRequests,
  selectSilanCredentialRequestsForConversation,
  upsertSilanCredentialRequest,
} from "./silan.ts";

const environmentId = EnvironmentId.make("local");
const otherEnvironmentId = EnvironmentId.make("remote");
const ownerScope = SilanScopeId.make("owner");
const id = SilanConversationId.make("conversation");
const now = "2026-11-18T12:00:00.000Z";
const applySilanEvent = (
  state: Parameters<typeof applyEvent>[0],
  event: Parameters<typeof applyEvent>[1],
  target = environmentId,
) => applyEvent(state, event, target);
const snapshot = { type: "snapshot", environmentId, ownerScope } as const;

function conversation(revision = 1): SilanConversation {
  return {
    id,
    environmentId,
    ownerScope,
    title: null,
    revision: SilanRevision.make(revision),
    messageCount: revision,
    lastMessageAt: now,
    createdAt: now,
    updatedAt: now,
    createdByPrincipalId: SilanPrincipalId.make("owner"),
    lifecycle: "active",
  };
}

function message(ordinal: number): SilanConversationMessage {
  return {
    id: SilanMessageId.make(`message-${ordinal}`),
    conversationId: id,
    environmentId,
    ownerScope,
    ordinal,
    revision: SilanRevision.make(1),
    kind: "user",
    content: `Message ${ordinal}`,
    createdAt: now,
    updatedAt: now,
    authorPrincipalId: SilanPrincipalId.make("owner"),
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

describe("Silan state", () => {
  it("replays from the last applied event and merges an older in-flight detail without duplicates", () => {
    let state = applySilanEvent(emptySilanState, { ...snapshot, reset: true, sequence: 1 });
    state = beginSilanDetail(state, id);
    state = applySilanEvent(state, { ...snapshot, reset: false, sequence: 3 });
    expect(state.afterSequence).toBe(1);
    state = applySilanEvent(state, append(2));
    state = applySilanEvent(state, append(3));
    expect(applySilanEvent(state, append(2))).toBe(state);
    expect(
      applySilanEvent(state, { ...append(4), environmentId: otherEnvironmentId }, environmentId),
    ).toBe(state);
    state = mergeSilanDetail(state, {
      conversation: conversation(2),
      messages: [message(2), message(1)],
      nextCursor: null,
      sequence: 2,
    });
    expect(state.afterSequence).toBe(3);
    expect(state.details.get(id)?.conversation?.revision).toBe(3);
    expect(state.details.get(id)?.messages.map((entry) => entry.ordinal)).toEqual([1, 2, 3]);
    const replacement = { ...message(4), content: "Edited 3" };
    state = applySilanEvent(
      state,
      {
        type: "messageReplaced",
        sequence: 4,
        environmentId,
        ownerScope,
        conversation: conversation(4),
        replacedMessageId: message(3).id,
        message: replacement,
      },
      environmentId,
    );
    expect(state.afterSequence).toBe(4);
    expect(state.details.get(id)?.conversation?.revision).toBe(4);
    expect(state.details.get(id)?.messages.map((entry) => entry.id)).toEqual([
      message(1).id,
      message(2).id,
      replacement.id,
    ]);
  });

  it("adds the fork in history and loads its copied page independently", () => {
    const state = mergeSilanDetail(emptySilanState, {
      conversation: conversation(),
      messages: [message(1)],
      nextCursor: null,
      sequence: 1,
    });
    const fork = { ...conversation(), id: SilanConversationId.make("fork") };
    const copied = { ...message(1), id: SilanMessageId.make("copied"), conversationId: fork.id };
    const created = applySilanMutation(state, { conversation: fork });
    const loaded = mergeSilanDetail(beginSilanDetail(created, fork.id), {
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
    const state = mergeSilanConversationPage(
      applySilanEvent(emptySilanState, { ...snapshot, reset: true, sequence: 9 }),
      { conversations: [conversation()], sequence: 9, nextCursor: null },
      true,
    );
    expect(
      mergeSilanConversationPage(
        state,
        { conversations: [conversation()], sequence: 9, nextCursor: null },
        true,
      ),
    ).toBe(state);
    const reset = applySilanEvent(state, { ...snapshot, reset: true, sequence: 2 });
    expect(reset).toMatchObject({ afterSequence: 2, generation: 2, conversations: [] });
    expect(reset.details.size).toBe(0);
    expect(reset.conversationCursor).toBeUndefined();
  });

  it("applies title updates to list and detail without replacing messages", () => {
    const state = mergeSilanDetail(
      applySilanEvent(emptySilanState, { ...snapshot, reset: true, sequence: 1 }),
      { conversation: conversation(1), messages: [message(1)], nextCursor: null, sequence: 1 },
    );
    const renamed = { ...conversation(2), title: "New title" };
    const event = {
      ...snapshot,
      type: "conversationUpdated" as const,
      sequence: 2,
      conversation: renamed,
    };
    const updated = applySilanEvent(state, event);
    expect(updated.conversations).toEqual([renamed]);
    expect(updated.details.get(id)?.conversation).toBe(renamed);
    expect(updated.details.get(id)?.messages).toBe(state.details.get(id)?.messages);
    expect(applySilanEvent(updated, event)).toBe(updated);
  });

  it("keeps message and conversation cursors independent of the live watermark", () => {
    let state = applySilanEvent(emptySilanState, { ...snapshot, reset: true, sequence: 2 });
    const cursor = { conversationId: id, updatedAt: now, sequence: 2 };
    state = mergeSilanConversationPage(
      state,
      {
        conversations: [conversation(3)],
        sequence: 3,
        nextCursor: cursor,
      },
      true,
    );
    state = mergeSilanDetail(state, {
      conversation: conversation(3),
      messages: [message(3)],
      nextCursor: { ordinal: 3, messageId: message(3).id },
      sequence: 3,
    });
    state = applySilanEvent(state, append(3));
    state = mergeSilanMessagePage(state, id, {
      messages: [message(2)],
      nextCursor: { ordinal: 2, messageId: message(2).id },
    });
    expect(state.afterSequence).toBe(3);
    expect(state.conversationCursor).toEqual(cursor);
    expect(state.details.get(id)?.messages.map((entry) => entry.ordinal)).toEqual([2, 3]);
    expect(state.details.get(id)?.cursor?.ordinal).toBe(2);
    state = mergeSilanConversationPage(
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
    const initial = applySilanEvent(emptySilanState, { ...snapshot, reset: true, sequence: 1 });
    const state = applySilanEvent(initial, append(4));
    expect(state).toMatchObject({ generation: 2, afterSequence: 4 });
    expect(state.conversationCursor).toBeUndefined();
  });

  it("tracks queued messages across detail hydration, queueUpdated events, and dispatch mutations", () => {
    const queued = (position: number, content: string): SilanQueuedMessage => ({
      id: SilanQueuedMessageId.make(`queued-${position}`),
      environmentId,
      ownerScope,
      conversationId: id,
      authorPrincipalId: SilanPrincipalId.make("owner"),
      position,
      revision: SilanRevision.make(1),
      content,
      materialNames: [],
      createdAt: now,
      updatedAt: now,
    });
    let state = applySilanEvent(emptySilanState, { ...snapshot, reset: true, sequence: 1 });
    state = mergeSilanDetail(state, {
      conversation: conversation(1),
      messages: [message(1)],
      queuedMessages: [queued(1, "First queued")],
      nextCursor: null,
      sequence: 1,
    });
    expect(state.details.get(id)?.queuedMessages.map((item) => item.content)).toEqual([
      "First queued",
    ]);

    state = applySilanEvent(state, {
      ...snapshot,
      type: "queueUpdated",
      sequence: 2,
      conversationId: id,
      queuedMessages: [queued(1, "First queued"), queued(2, "Second queued")],
    });
    expect(state.afterSequence).toBe(2);
    expect(state.details.get(id)?.queuedMessages.map((item) => item.content)).toEqual([
      "First queued",
      "Second queued",
    ]);

    state = applySilanQueueMutation(state, id, {
      conversation: conversation(2),
      message: message(2),
      queuedMessages: [queued(1, "Second queued")],
    });
    expect(state.details.get(id)?.messages.map((entry) => entry.ordinal)).toEqual([1, 2]);
    expect(state.details.get(id)?.queuedMessages.map((item) => item.content)).toEqual([
      "Second queued",
    ]);
  });
});

describe("Silan environment readiness", () => {
  it("distinguishes config loading, disconnects, unsupported servers, and denied access", () => {
    expect(resolveSilanReadiness("connected", null, "allowed")).toBe("loading");
    expect(resolveSilanReadiness("reconnecting", { silanConversations: true }, "allowed")).toBe(
      "offline",
    );
    expect(resolveSilanReadiness("connected", {}, "allowed")).toBe("unsupported");
    expect(resolveSilanReadiness("connected", { silanConversations: true }, "loading")).toBe(
      "loading",
    );
    expect(resolveSilanReadiness("connected", { silanConversations: true }, "denied")).toBe(
      "access-denied",
    );
    expect(resolveSilanReadiness("connected", { silanConversations: true }, "allowed")).toBe(
      "ready",
    );
    expect(isSilanAccessDenied(new SilanAccessDeniedError())).toBe(true);
    expect(isSilanAccessDenied({ _tag: "EnvironmentAuthorizationError" })).toBe(true);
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
      resolveSilanEnvironment({ explicit, primary, environments, catalogReady: true });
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

  it("gates Silan surfaces on the computer connection", () => {
    const gate = (selection: Parameters<typeof resolveSilanSurfaceGate>[0], supported = true) =>
      resolveSilanSurfaceGate(selection, supported);
    expect(gate({ status: "offline", environmentId: null })).toBe("no-computer");
    expect(gate({ status: "loading", environmentId })).toBe("connecting");
    expect(gate({ status: "loading", environmentId: null })).toBe("connecting");
    expect(gate({ status: "select-environment" })).toBe("select-environment");
    expect(gate({ status: "unsupported", environmentId })).toBe("unavailable");
    expect(gate({ status: "ready", environmentId, modelConfigured: true }, false)).toBe(
      "unavailable",
    );
    expect(gate({ status: "offline", environmentId })).toBe("open");
  });

  it("uses the server's Silan model readiness", () => {
    expect(silanModelConfigured({})).toBe(false);
    expect(silanModelConfigured({ silanRuns: { modelConfigured: false } })).toBe(false);
    expect(silanModelConfigured({ silanRuns: { modelConfigured: true } })).toBe(true);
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
  const drafts = createSilanDrafts(storage);
  const registry = AtomRegistry.make();
  drafts.setText(registry, environmentId, id, "local");
  drafts.setText(registry, otherEnvironmentId, id, "remote");
  drafts.setText(registry, environmentId, draftId, "new conversation");
  const noteReference = {
    kind: "note",
    objectId: SilanWorkObjectId.make("fixture-note"),
    blockIds: ["opening"],
  } as const;
  const pending = makeSilanPendingMessage({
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
  const otherTab = createSilanDrafts(storage);
  const otherRegistry = AtomRegistry.make();
  otherRegistry.get(otherTab.atom(environmentId, draftId));
  drafts.update(registry, environmentId, draftId, (draft) => ({ ...draft, pending }));
  otherTab.setText(otherRegistry, environmentId, draftId, "edited in another tab");
  otherTab.editMaterials(otherRegistry, environmentId, draftId, (materials) => [
    ...materials,
    { name: "second.txt", text: "Added from stale tab" },
  ]);
  const restored = createSilanDrafts(storage);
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

  // Optimistically cleared text is restored when a non-retryable failure settles pending=false.
  const failedPending = makeSilanPendingMessage({
    conversation: kind === "Create" ? null : conversation(),
    text: "needs restore",
    surface: "web",
    commandId: "failed-restore",
  });
  if (!failedPending) throw new Error("expected failedPending");
  drafts.update(registry, environmentId, draftId, (draft) => ({
    ...draft,
    text: "",
    pending: failedPending,
  }));
  drafts.settlePending(registry, environmentId, draftId, {
    commandId: failedPending.input.commandId,
    saved: false,
    sentContent: "needs restore",
    sentMaterials: undefined,
  });
  expect(registry.get(drafts.atom(environmentId, draftId))).toMatchObject({
    text: "needs restore",
    pending: null,
  });

  // B07: discarding a stuck pending message clears pending and restores old text for editing,
  // while preserving newer composer text if the user already started typing.
  const stuckPending = makeSilanPendingMessage({
    conversation: kind === "Create" ? null : conversation(),
    text: "stuck message",
    surface: "web",
    commandId: "stuck-pending",
  });
  if (!stuckPending) throw new Error("expected stuckPending");
  drafts.update(registry, environmentId, draftId, (draft) => ({
    ...draft,
    text: "",
    pending: stuckPending,
  }));
  drafts.discardPending(registry, environmentId, draftId);
  expect(registry.get(drafts.atom(environmentId, draftId))).toMatchObject({
    text: "stuck message",
    pending: null,
  });
  expect(
    AtomRegistry.make().get(createSilanDrafts(storage).atom(environmentId, draftId)),
  ).toMatchObject({
    text: "stuck message",
    pending: null,
  });

  drafts.update(registry, environmentId, draftId, (draft) => ({
    ...draft,
    text: "fresh edit",
    pending: stuckPending,
  }));
  drafts.discardPending(registry, environmentId, draftId);
  expect(registry.get(drafts.atom(environmentId, draftId))).toMatchObject({
    text: "fresh edit",
    pending: null,
  });

  // B18: uploaded attachment metadata persists in silanDrafts across topic switches / remounts
  // and settles alongside pending sends.
  const uploadedAttachment = {
    type: "file" as const,
    id: "att-1",
    name: "spec.pdf",
    mimeType: "application/pdf",
    sizeBytes: 2048,
  };
  drafts.setText(registry, environmentId, draftId, "");
  drafts.editAttachments(registry, environmentId, draftId, () => [uploadedAttachment]);
  expect(
    AtomRegistry.make().get(createSilanDrafts(storage).atom(environmentId, draftId)).attachments,
  ).toEqual([uploadedAttachment]);

  const pendingWithAtt = makeSilanPendingMessage({
    conversation: kind === "Create" ? null : conversation(),
    text: "see attached",
    attachments: [uploadedAttachment],
    surface: "web",
    commandId: "att-send",
  });
  if (!pendingWithAtt) throw new Error("expected pendingWithAtt");
  drafts.update(registry, environmentId, draftId, (draft) => ({
    ...draft,
    text: "",
    pending: pendingWithAtt,
  }));
  drafts.settlePending(registry, environmentId, draftId, {
    commandId: pendingWithAtt.input.commandId,
    saved: true,
    sentContent: "see attached",
    sentMaterials: undefined,
    sentAttachments: [uploadedAttachment],
  });
  expect(registry.get(drafts.atom(environmentId, draftId))).toMatchObject({
    text: "",
    pending: null,
  });
  expect(registry.get(drafts.atom(environmentId, draftId)).attachments).toBeUndefined();
});

it("attaches valid client timeZone to pending Silan messages and omits invalid values", () => {
  expect(resolveSilanClientTimeZone("Asia/Shanghai")).toBe("Asia/Shanghai");
  expect(resolveSilanClientTimeZone("  America/Los_Angeles  ")).toBe("America/Los_Angeles");
  expect(resolveSilanClientTimeZone("")).toBeUndefined();
  expect(resolveSilanClientTimeZone("   ")).toBeUndefined();
  expect(resolveSilanClientTimeZone("A".repeat(65))).toBeUndefined();
  expect(resolveSilanClientTimeZone(null)).toBeUndefined();
  expect(resolveSilanClientUiLocale("zh-CN")).toBe("zh-CN");
  expect(resolveSilanClientUiLocale("  en  ")).toBe("en");
  expect(resolveSilanClientUiLocale("")).toBeUndefined();
  expect(resolveSilanClientUiLocale("A".repeat(33))).toBeUndefined();
  expect(resolveSilanClientUiLocale(null)).toBeUndefined();

  const withZone = makeSilanPendingMessage({
    conversation: null,
    text: "hello",
    surface: "web",
    commandId: "tz-1",
    timeZone: "Asia/Shanghai",
    uiLocale: "zh-CN",
  });
  expect(withZone?._tag).toBe("Create");
  if (withZone?._tag === "Create") {
    expect(withZone.input.initialMessage?.clientMetadata).toEqual({
      surface: "web",
      timeZone: "Asia/Shanghai",
      uiLocale: "zh-CN",
    });
  }

  const withoutZone = makeSilanPendingMessage({
    conversation: conversation(),
    text: "follow up",
    surface: "desktop",
    commandId: "tz-2",
    timeZone: "X".repeat(65),
    uiLocale: "X".repeat(33),
  });
  expect(withoutZone?._tag).toBe("Append");
  if (withoutZone?._tag === "Append" && "clientMetadata" in withoutZone.input) {
    expect(withoutZone.input.clientMetadata).toEqual({ surface: "desktop" });
    expect("timeZone" in (withoutZone.input.clientMetadata ?? {})).toBe(false);
    expect("uiLocale" in (withoutZone.input.clientMetadata ?? {})).toBe(false);
  }

  const imageOnly = makeSilanPendingMessage({
    conversation: null,
    text: "",
    attachments: [
      {
        type: "image",
        id: "att-1",
        name: "whiteboard.png",
        mimeType: "image/png",
        sizeBytes: 4096,
      },
    ],
    surface: "web",
    commandId: "img-only-1",
    timeZone: "UTC",
  });
  expect(imageOnly?._tag).toBe("Create");

  const withMount = makeSilanPendingMessage({
    conversation: null,
    text: "Start in chosen mount",
    surface: "web",
    commandId: "with-mount",
    spaceId: SilanSpaceId.make("space-1"),
    mountId: SilanSpaceMountId.make("mount-api"),
  });
  expect(withMount?._tag).toBe("Create");
  if (withMount?._tag === "Create") {
    expect(withMount.input.spaceId).toBe("space-1");
    expect(withMount.input.mountId).toBe("mount-api");
  }
  if (imageOnly?._tag === "Create") {
    expect(imageOnly.input.title).toBeUndefined();
    expect(imageOnly.input.initialMessage?.content).toBe("");
    expect(imageOnly.input.initialMessage?.attachments).toHaveLength(1);
  }
});

it("merges run deltas without replacing the structure and resets gaps with a new baseline", () => {
  const conversationId = SilanConversationId.make("run-conversation");
  const runId = SilanRunId.make("run-1");
  const run = {
    id: runId,
    inputMessageId: SilanMessageId.make("run-input"),
    status: "running" as const,
    failure: null,
    materialNames: ["notes.md"],
    activity: [{ kind: "inspection", name: "notes.md", range: { start: 0, end: 10 } }] as const,
    sequence: 2,
    text: "First",
  };
  const completedRun = {
    ...run,
    id: SilanRunId.make("previous-run"),
    inputMessageId: SilanMessageId.make("previous-input"),
    status: "completed" as const,
    text: "Previous reply",
    sequence: 1,
  };
  const page = { runSequence: 2, runs: [completedRun, run] };
  const state = mergeSilanRunsPage(emptySilanRuns, page, 0, true);
  const delta = {
    environmentId,
    ownerScope: SilanScopeId.make("personal:local-owner"),
    conversationId,
    type: "textDelta" as const,
    sequence: 3,
    runId,
    text: " word",
  };
  const next = applySilanRunEvent(state, delta, environmentId, conversationId);
  expect(next.runs).toBe(state.runs);
  expect(next.runs.get(run.inputMessageId)?.activity).toBe(
    state.runs.get(run.inputMessageId)?.activity,
  );
  expect(next.text.get(runId)?.text).toBe("First word");
  expect(next.text.get(completedRun.id)).toBe(state.text.get(completedRun.id));
  expect(applySilanRunEvent(next, delta, environmentId, conversationId)).toBe(next);
  expect(
    applySilanRunEvent(
      next,
      { ...delta, environmentId: otherEnvironmentId },
      environmentId,
      conversationId,
    ),
  ).toBe(next);
  expect(mergeSilanRunsPage(next, page, 0, false)).toBe(next);

  const batch = { ...delta, fromSequence: 4, sequence: 6, text: " in a batch" };
  const replayed = applySilanRunEvent(next, batch, environmentId, conversationId);
  expect(replayed.afterSequence).toBe(6);
  expect(replayed.text.get(runId)?.text).toBe("First word in a batch");
  expect(applySilanRunEvent(replayed, batch, environmentId, conversationId)).toBe(replayed);

  const gap = applySilanRunEvent(next, { ...delta, sequence: 5 }, environmentId, conversationId);
  expect(gap.generation).toBe(1);
  expect(gap.afterSequence).toBeUndefined();
  expect(mergeSilanRunsPage(gap, page, 0, true)).toBe(gap);
  const fresh = mergeSilanRunsPage(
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
    applySilanRunEvent(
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
  const detailWithOlderPage = applySilanMutation(
    mergeSilanMessagePage(
      mergeSilanDetail(emptySilanState, {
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

  const gapRebaselined = mergeSilanDetail(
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

  const backwardRebaselined = mergeSilanDetail(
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
  const runId = SilanRunId.make("interrupted");
  const run = {
    id: runId,
    inputMessageId: message(1).id,
    status: "running" as const,
    failure: null,
    materialNames: [],
    text: "Saved partial",
    sequence: 3,
  };
  const state = mergeSilanRunsPage(emptySilanRuns, { runSequence: 3, runs: [run] }, 0, true);
  const stop = { ...run, status: "interrupted" as const, sequence: 4 };
  const stopped = mergeSilanRunsPage(state, { runSequence: 4, runs: [stop] }, 0, false);
  const event = { environmentId, ownerScope, conversationId: id, type: "runUpdated" as const };
  const streamed = applySilanRunEvent(
    stopped,
    { ...event, sequence: 4, run: stop },
    environmentId,
    id,
  );
  const continuation = {
    ...run,
    id: SilanRunId.make("continuation"),
    status: "queued" as const,
    inputMessageId: message(2).id,
  };
  const continued = applySilanRunEvent(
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
  const replaced = applySilanRunEvent(
    streamed,
    { ...event, sequence: 5, run: replacement },
    environmentId,
    id,
  );
  expect(replaced.needsPageReset).toBe("gap");
  expect(replaced.text.get(runId)?.text).toBe("Saved partial");
  const page = { runSequence: 5, runs: [{ ...replacement, sequence: 5, text: run.text }] };
  const refreshed = mergeSilanRunsPage(replaced, page, replaced.generation, true);
  expect(refreshed.runs.get(run.inputMessageId)?.id).toBe(replacement.id);
  expect(refreshed.text.get(replacement.id)?.text).toBe("Saved partial");
  expect(mergeSilanRunsPage(refreshed, { runSequence: 4, runs: [stop] }, 1, false)).toBe(refreshed);
});

it("applies appended activity incrementally and rebases on gaps, duplicates and terminal updates", () => {
  const conversationId = SilanConversationId.make("run-conversation");
  const runId = SilanRunId.make("run-1");
  const inputMessageId = SilanMessageId.make("run-input");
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
  const state = mergeSilanRunsPage(emptySilanRuns, { runSequence: 2, runs: [baseRun] }, 0, true);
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

  const first = applySilanRunEvent(state, append(1, "beta", 3), environmentId, conversationId);
  expect(first.afterSequence).toBe(3);
  expect(first.runs.get(inputMessageId)?.activity).toEqual([
    { kind: "tool", tool: "alpha" },
    { kind: "tool", tool: "beta" },
  ]);
  expect(first.text.get(runId)?.text).toBe("First");

  const second = applySilanRunEvent(first, append(2, "gamma", 4), environmentId, conversationId);
  expect(second.runs.get(inputMessageId)?.activity).toHaveLength(3);
  expect(second.text.get(runId)?.sequence).toBe(4);

  for (const bad of [
    append(4, "delta", 5),
    append(1, "beta", 5),
    { ...append(0, "delta", 5), runId: SilanRunId.make("other") },
  ]) {
    const next = applySilanRunEvent(second, bad, environmentId, conversationId);
    expect(next.needsPageReset).toBe("gap");
    expect(next.generation).toBe(second.generation + 1);
  }

  const unknownKind = {
    ...append(3, "delta", 5),
    activity: new UnknownUnionMember("kind", "futureKind"),
  };
  const skipped = applySilanRunEvent(second, unknownKind, environmentId, conversationId);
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
  const settled = applySilanRunEvent(
    skipped,
    { environmentId, ownerScope, conversationId, type: "runUpdated", sequence: 6, run: terminal },
    environmentId,
    conversationId,
  );
  expect(settled.runs.get(inputMessageId)).toBe(terminal);
});

it("applies work progress deltas in order and rebases from listWork on gaps", () => {
  const conversationId = SilanConversationId.make("work-conversation");
  const workId = SilanWorkId.make("f".repeat(32));
  const seeded = mergeSilanRunsPage(emptySilanRuns, { runSequence: 0, runs: [] }, 0, true);
  const event = (
    sequence: number,
    fields: Partial<Extract<SilanRunEvent, { type: "workProgress" }>>,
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
    }) as Extract<SilanRunEvent, { type: "workProgress" }>;
  const apply = (
    state: Parameters<typeof applySilanRunEvent>[0],
    runEvent: Parameters<typeof applySilanRunEvent>[1],
  ) => applySilanRunEvent(state, runEvent, environmentId, conversationId);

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
  const workId = SilanWorkId.make("e".repeat(32));
  const progress = (revision: number) => ({ revision, files: [`rev-${revision}.ts`] });
  const work = (attempt: number, revision: number) =>
    ({ id: workId, delegation: { attempt, progress: progress(revision) } }) as unknown as SilanWork;

  const empty = seedSilanWorkProgress(emptySilanRuns, []);
  expect(empty).toBe(emptySilanRuns);

  const seeded = seedSilanWorkProgress(emptySilanRuns, [work(1, 3)]);
  expect(seeded.workProgress.get(workId)).toEqual({ attempt: 1, progress: progress(3) });

  // Live stream entries win over an equal-or-older seed.
  const live = {
    ...seeded,
    workProgress: new Map([[workId, { attempt: 1, progress: progress(5) }]]),
  };
  expect(seedSilanWorkProgress(live, [work(1, 3)])).toBe(live);
  expect(seedSilanWorkProgress(live, [work(1, 5)])).toBe(live);

  // A newer attempt or a higher revision does replace the entry.
  const nextAttempt = seedSilanWorkProgress(live, [work(2, 1)]);
  expect(nextAttempt.workProgress.get(workId)).toEqual({ attempt: 2, progress: progress(1) });
  const higher = seedSilanWorkProgress(live, [work(1, 7)]);
  expect(higher.workProgress.get(workId)).toEqual({ attempt: 1, progress: progress(7) });
});

it("skips run events it cannot read without breaking the stream", () => {
  const conversationId = SilanConversationId.make("run-conversation");
  const runId = SilanRunId.make("run-1");
  const run = {
    id: runId,
    inputMessageId: SilanMessageId.make("run-input"),
    status: "running" as const,
    failure: null,
    materialNames: [],
    sequence: 2,
    text: "First",
  };
  const state = mergeSilanRunsPage(emptySilanRuns, { runSequence: 2, runs: [run] }, 0, true);
  const ignored = applySilanRunEvent(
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
  const next = applySilanRunEvent(ignored, delta, environmentId, conversationId);
  expect(next.text.get(runId)?.text).toBe("First word");

  const gap = applySilanRunEvent(
    ignored,
    { environmentId, ownerScope, conversationId, type: "ignored", sequence: 9 },
    environmentId,
    conversationId,
  );
  expect(gap.needsPageReset).toBe("gap");
});

it("keeps a steering message in place from append through consumption", () => {
  const first = {
    id: SilanRunId.make("active"),
    inputMessageId: message(1).id,
    status: "running" as const,
    failure: null,
    materialNames: [],
  };
  const sent = { ...message(2), steering: true as const };
  const pending = {
    ...first,
    id: SilanRunId.make("steering"),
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
  const state = mergeSilanRunsPage(emptySilanRuns, page, 0, true);
  expect(silanSteeringStatus(sent, undefined)).toBe("pending");
  expect(silanSteeringStatus(sent, state.runs.get(sent.id))).toBe("pending");
  expect(silanRunForStop(state.runs)?.id).toBe(first.id);
  expect(silanRunForStop(new Map([[sent.id, pending]]))).toBeUndefined();
  const consumed = applySilanRunEvent(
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
  expect(silanSteeringStatus(sent, consumed.runs.get(sent.id))).toBe("consumed");
  expect(mergeSilanRunsPage(consumed, page, 0, false)).toBe(consumed);
  expect([...consumed.runs.keys()]).toEqual([...state.runs.keys()]);
  expect(consumed.text.get(first.id)).toBe(state.text.get(first.id));
});

it("exposes the shared run retryability rule for the retry affordance", () => {
  const failedRun = {
    id: SilanRunId.make("run-1"),
    inputMessageId: SilanMessageId.make("run-input"),
    status: "failed",
    failure: "modelTimeout",
    materialNames: [],
  } satisfies SilanRunSummary;
  expect(silanRunRetryable(failedRun)).toBe(true);
  expect(
    silanRunRetryable({
      ...failedRun,
      failure: "invalidResponse",
      activity: [
        {
          kind: "note",
          tool: "createNote",
          objectId: SilanWorkObjectId.make("note-1"),
          revision: SilanRevision.make(1),
        },
      ],
    }),
  ).toBe(false);
  expect(
    silanRunRetryable({
      ...failedRun,
      activity: [
        { kind: "reasoning", round: 1, text: "Checked the plan.", durationMs: 250 },
        { kind: "tool", tool: "checkWork", target: "Draft report", durationMs: 12 },
      ],
    }),
  ).toBe(true);
  expect(
    silanRunRetryable({
      ...failedRun,
      activity: [
        {
          kind: "tool",
          tool: "proposeWork",
          target: "Draft report",
          durationMs: 15,
          mutating: true,
        },
      ],
    }),
  ).toBe(false);
});

it("tracks transient live reasoning and active tools without advancing afterSequence", () => {
  const conversationId = SilanConversationId.make("live-disclosure");
  const runId = SilanRunId.make("run-live");
  const inputMessageId = SilanMessageId.make("msg-live");
  const run = {
    id: runId,
    inputMessageId,
    status: "running" as const,
    failure: null,
    materialNames: [],
    sequence: 2,
    text: "",
  };
  let state = mergeSilanRunsPage(emptySilanRuns, { runSequence: 2, runs: [run] }, 0, true);
  state = applySilanRunEvent(
    state,
    {
      environmentId,
      ownerScope,
      conversationId,
      sequence: 2,
      type: "reasoningDelta",
      runId,
      round: 1,
      text: "Checking ",
    },
    environmentId,
    conversationId,
  );
  state = applySilanRunEvent(
    state,
    {
      environmentId,
      ownerScope,
      conversationId,
      sequence: 2,
      type: "reasoningDelta",
      runId,
      round: 1,
      text: "notes.",
    },
    environmentId,
    conversationId,
  );
  expect(state.afterSequence).toBe(2);
  expect(state.liveReasoning.get(runId)).toEqual({ round: 1, text: "Checking notes." });

  // Persisted reasoning clears liveReasoning and advances sequence.
  state = applySilanRunEvent(
    state,
    {
      environmentId,
      ownerScope,
      conversationId,
      sequence: 3,
      type: "activityAppended",
      runId,
      index: 0,
      activity: { kind: "reasoning", round: 1, text: "Checking notes.", durationMs: 120 },
    },
    environmentId,
    conversationId,
  );
  expect(state.afterSequence).toBe(3);
  expect(state.liveReasoning.has(runId)).toBe(false);
  expect(state.runs.get(inputMessageId)?.activity).toEqual([
    { kind: "reasoning", round: 1, text: "Checking notes.", durationMs: 120 },
  ]);

  // toolStarted rides sequence 3 without advancing afterSequence and clears on tool completion.
  state = applySilanRunEvent(
    state,
    {
      environmentId,
      ownerScope,
      conversationId,
      sequence: 3,
      type: "toolStarted",
      runId,
      toolCallId: "call-1",
      tool: "findNotes",
      target: "Roadmap",
    },
    environmentId,
    conversationId,
  );
  expect(state.afterSequence).toBe(3);
  expect(state.activeTools.get(runId)).toEqual([
    { toolCallId: "call-1", tool: "findNotes", target: "Roadmap" },
  ]);

  state = applySilanRunEvent(
    state,
    {
      environmentId,
      ownerScope,
      conversationId,
      sequence: 4,
      type: "activityAppended",
      runId,
      index: 1,
      activity: { kind: "tool", tool: "findNotes", target: "Roadmap", durationMs: 35 },
    },
    environmentId,
    conversationId,
  );
  expect(state.afterSequence).toBe(4);
  expect(state.activeTools.has(runId)).toBe(false);

  // Stale transient events behind afterSequence are ignored.
  const stale = applySilanRunEvent(
    state,
    {
      environmentId,
      ownerScope,
      conversationId,
      sequence: 2,
      type: "reasoningDelta",
      runId,
      round: 1,
      text: "stale",
    },
    environmentId,
    conversationId,
  );
  expect(stale).toBe(state);

  // Interleaved round 2 locks its initial textOffset across reasoningDelta chunks and preserves toolStarted textOffset.
  state = applySilanRunEvent(
    state,
    {
      environmentId,
      ownerScope,
      conversationId,
      sequence: 5,
      type: "textDelta",
      runId,
      text: "First paragraph.",
    },
    environmentId,
    conversationId,
  );
  state = applySilanRunEvent(
    state,
    {
      environmentId,
      ownerScope,
      conversationId,
      sequence: 5,
      type: "reasoningDelta",
      runId,
      round: 2,
      text: "Second ",
      textOffset: 16,
    },
    environmentId,
    conversationId,
  );
  state = applySilanRunEvent(
    state,
    {
      environmentId,
      ownerScope,
      conversationId,
      sequence: 5,
      type: "reasoningDelta",
      runId,
      round: 2,
      text: "thought.",
      textOffset: 99,
    },
    environmentId,
    conversationId,
  );
  expect(state.liveReasoning.get(runId)).toEqual({
    round: 2,
    text: "Second thought.",
    textOffset: 16,
  });
  state = applySilanRunEvent(
    state,
    {
      environmentId,
      ownerScope,
      conversationId,
      sequence: 5,
      type: "toolStarted",
      runId,
      toolCallId: "call-2",
      tool: "webSearch",
      target: "weather",
      textOffset: 16,
    },
    environmentId,
    conversationId,
  );
  expect(state.activeTools.get(runId)).toEqual([
    {
      toolCallId: "call-2",
      tool: "webSearch",
      target: "weather",
      textOffset: 16,
    },
  ]);
});

it("tracks spacesChanged sequence without resetting conversations and forwards spaceId on create", () => {
  const baseline = mergeSilanConversationPage(
    applySilanEvent(emptySilanState, { ...snapshot, reset: true, sequence: 1 }),
    { conversations: [conversation(1)], sequence: 1, nextCursor: null },
    true,
  );
  const afterSpaces = applySilanEvent(baseline, {
    type: "spacesChanged",
    sequence: 2,
    environmentId,
    ownerScope,
  });
  expect(afterSpaces.afterSequence).toBe(2);
  expect(afterSpaces.spaceSequence).toBe(2);
  expect(afterSpaces.generation).toBe(baseline.generation);
  expect(afterSpaces.conversations).toEqual(baseline.conversations);

  const spaceId = SilanSpaceId.make("space-1");
  const pending = makeSilanPendingMessage({
    conversation: null,
    text: "梳理第一版发布走查清单",
    surface: "web",
    commandId: "cmd-space-1",
    spaceId,
  });
  expect(pending).toMatchObject({
    _tag: "Create",
    input: {
      spaceId,
    },
  });
  if (pending?._tag === "Create") {
    expect(pending.input.title).toBeUndefined();
  }
});

it("consumes credentialRequestUpdated events into state and selects pending requests", () => {
  const baseline = applySilanEvent(emptySilanState, { ...snapshot, reset: true, sequence: 1 });
  const pendingReq: SilanCredentialRequestRecord = {
    id: SilanCredentialRequestId.make("req-1"),
    environmentId,
    ownerScope,
    conversationId: id,
    runId: SilanRunId.make("run-1"),
    spaceId: null,
    status: "pending",
    label: "Cloudflare Deploy Token",
    reason: "Deploy worker",
    serviceKind: "cloudflare",
    suggestedName: "Cloudflare Deploy",
    suggestedEnvVar: "CLOUDFLARE_API_TOKEN",
    suggestedScope: "global",
    saveMode: "vault",
    url: null,
    credentialId: null,
    autoContinue: true,
    expiresAt: "2026-11-19T12:00:00.000Z",
    createdAt: now,
    resolvedAt: null,
  };
  const afterPending = applySilanEvent(baseline, {
    type: "credentialRequestUpdated",
    sequence: 2,
    environmentId,
    ownerScope,
    request: pendingReq,
  });
  expect(afterPending.afterSequence).toBe(2);
  expect(afterPending.credentialRequestSequence).toBe(2);
  expect(selectPendingSilanCredentialRequests(afterPending, "2026-11-18T13:00:00.000Z")).toEqual([
    pendingReq,
  ]);
  expect(selectPendingSilanCredentialRequests(afterPending, "2026-11-19T12:00:00.000Z")).toEqual(
    [],
  );
  expect(selectSilanCredentialRequestsForConversation(afterPending, id)).toEqual([pendingReq]);

  const savedReq: SilanCredentialRequestRecord = {
    ...pendingReq,
    status: "saved",
    credentialId: SilanCredentialId.make("cred-1"),
    resolvedAt: "2026-11-18T12:05:00.000Z",
  };
  const afterSaved = applySilanEvent(afterPending, {
    type: "credentialRequestUpdated",
    sequence: 3,
    environmentId,
    ownerScope,
    request: savedReq,
  });
  expect(selectPendingSilanCredentialRequests(afterSaved)).toEqual([]);
  // Stale pending upsert cannot regress a terminal request.
  expect(upsertSilanCredentialRequest(afterSaved, pendingReq)).toBe(afterSaved);
  expect(mergeSilanCredentialRequests(afterSaved, [pendingReq])).toBe(afterSaved);
  expect(mergeSilanCredentialRequests(baseline, [], true)).toBe(baseline);
  const merged = mergeSilanCredentialRequests(afterSaved, [pendingReq], true);
  expect(merged.credentialRequests.get(pendingReq.id)?.status).toBe("saved");

  // credentialsChanged bumps credentialSequence for matching env and ignores stale sequences.
  const afterCredChanged = applySilanEvent(afterSaved, {
    type: "credentialsChanged",
    sequence: 4,
    environmentId,
    ownerScope,
    credentialId: SilanCredentialId.make("cred-1"),
    action: "rotated",
  });
  expect(afterCredChanged.afterSequence).toBe(4);
  expect(afterCredChanged.credentialSequence).toBe(4);
  expect(
    applySilanEvent(afterCredChanged, {
      type: "credentialsChanged",
      sequence: 4,
      environmentId,
      ownerScope,
      action: "revoked",
    }),
  ).toBe(afterCredChanged);
  // Reconnect reset when already connected (generation > 0) bumps credentialSequence so atoms refresh.
  const afterReset = applySilanEvent(afterCredChanged, {
    type: "snapshot",
    sequence: 10,
    environmentId,
    ownerScope,
    reset: true,
  });
  expect(afterReset.generation).toBe(2);
  expect(afterReset.credentialSequence).toBe(10);
});

it("refreshes forkOriginSummary at equal revision and merges aroundMessageId pages cleanly", () => {
  const sourceId = SilanConversationId.make("source-conv");
  const spaceId = SilanSpaceId.make("space-1");
  const initialFork: SilanConversation = {
    ...conversation(1),
    forkedFrom: { conversationId: sourceId, messageId: message(2).id },
    forkOriginSummary: { status: "active", title: "Original Title", spaceId },
  };
  const listed = mergeSilanConversationPage(
    emptySilanState,
    { conversations: [initialFork], nextCursor: null, sequence: 1 },
    true,
  );
  const renamedFork: SilanConversation = {
    ...initialFork,
    forkOriginSummary: { status: "archived", title: "Renamed Source", spaceId },
  };
  const refreshedList = mergeSilanConversationPage(
    listed,
    { conversations: [renamedFork], nextCursor: null, sequence: 2 },
    true,
  );
  expect(refreshedList.conversations[0]?.forkOriginSummary).toEqual({
    status: "archived",
    title: "Renamed Source",
    spaceId,
  });

  // Initial latest page: messages 8..10 with cursor at 8.
  const withLatest = mergeSilanDetail(refreshedList, {
    conversation: initialFork,
    messages: [message(10), message(9), message(8)],
    nextCursor: { ordinal: 8, messageId: message(8).id },
    sequence: 3,
  });
  // Refreshing forkOriginSummary via getConversation at the same revision updates detail.
  const withRefreshedDetail = mergeSilanDetail(withLatest, {
    conversation: {
      ...initialFork,
      forkOriginSummary: { status: "deleted", title: null, spaceId: null },
    },
    messages: [message(10), message(9), message(8)],
    nextCursor: { ordinal: 8, messageId: message(8).id },
    sequence: 4,
  });
  expect(withRefreshedDetail.details.get(id)?.conversation?.forkOriginSummary).toEqual({
    status: "deleted",
    title: null,
    spaceId: null,
  });

  // Disjoint deep-history around page (1..3) merges messages while preserving cursor at 8.
  const withDeepAround = mergeSilanAroundPage(withLatest, {
    conversation: renamedFork,
    messages: [message(3), message(2), message(1)],
    nextCursor: null,
    sequence: 5,
  });
  expect(withDeepAround.details.get(id)?.messages.map((m) => m.ordinal)).toEqual([
    1, 2, 3, 8, 9, 10,
  ]);
  expect(withDeepAround.details.get(id)?.cursor).toEqual({
    ordinal: 8,
    messageId: message(8).id,
  });

  // Overlapping around page (6..8) advances cursor to the older boundary.
  const withOverlapAround = mergeSilanAroundPage(withLatest, {
    conversation: renamedFork,
    messages: [message(8), message(7), message(6)],
    nextCursor: { ordinal: 6, messageId: message(6).id },
    sequence: 6,
  });
  expect(withOverlapAround.details.get(id)?.messages.map((m) => m.ordinal)).toEqual([
    6, 7, 8, 9, 10,
  ]);
  expect(withOverlapAround.details.get(id)?.cursor).toEqual({
    ordinal: 6,
    messageId: message(6).id,
  });
});

it("records memoryReminderFired batches and memoryReminderResolved events while bumping memorySequence", () => {
  const memId = SilanMemoryId.make("a".repeat(32));
  const ownerScope = SilanScopeId.make("s".repeat(32));
  const baseline = applyEvent(
    emptySilanState,
    { ...snapshot, reset: true, sequence: 1 },
    environmentId,
  );
  const afterFired = applyEvent(
    baseline,
    {
      type: "memoryReminderFired",
      environmentId,
      ownerScope,
      sequence: 2,
      reminders: [
        {
          memoryId: memId,
          lineageId: memId,
          summary: "Renew passport",
          body: "Renew passport before trip",
          scope: { kind: "global" },
          spaceTitle: null,
          conversationId: null,
          timeStatus: "todo",
          startAt: null,
          endAt: null,
          dueAt: IsoDateTime.make("2026-12-01T23:59:59.000Z"),
          allDay: true,
          timezone: "UTC",
          fuzzyWhen: null,
          nextStep: "Book morning slot",
          remindAt: IsoDateTime.make("2026-12-01T09:00:00.000Z"),
          snoozedUntil: null,
          firedAt: IsoDateTime.make("2026-12-02T09:00:00.000Z"),
          overdue: true,
          hasRecurrence: false,
        },
      ],
    },
    environmentId,
  );
  expect(afterFired.memorySequence).toBe(2);
  expect(afterFired.lastReminderFiredBatch?.sequence).toBe(2);
  expect(afterFired.lastReminderFiredBatch?.reminders).toHaveLength(1);
  expect(afterFired.lastReminderFiredBatch?.reminders[0]?.lineageId).toBe(memId);

  const afterResolved = applyEvent(
    afterFired,
    {
      type: "memoryReminderResolved",
      environmentId,
      ownerScope,
      sequence: 3,
      lineageId: memId,
      memoryId: memId,
      resolution: "done",
    },
    environmentId,
  );
  expect(afterResolved.memorySequence).toBe(3);
  expect(afterResolved.lastReminderResolved).toEqual({
    sequence: 3,
    lineageId: memId,
    memoryId: memId,
    resolution: "done",
  });
});
