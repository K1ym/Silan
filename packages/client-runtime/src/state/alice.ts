import { isUnknownUnionMember, type EnvironmentId, type ServerConfig } from "@t3tools/contracts";
import type {
  AliceConversation,
  AliceConversationId,
  AliceConversationMessage,
  AliceMessageId,
  AliceRunId,
} from "@t3tools/contracts/alice/domain";
import type { AliceWork, AliceWorkId, AliceWorkProgress } from "@t3tools/contracts/alice/work";
import {
  isAliceRunRetryable,
  AliceAppendUserMessageInput,
  AliceCreateConversationInput,
  type AliceRunEvent,
  type AliceRunSummary,
  type AliceRunProjection,
  AliceRunRequest,
  type AliceCreateConversationResult,
  type AliceGetConversationResult,
  type AliceListConversationsResult,
  type AliceListMessagesResult,
  type AliceStreamEvent,
} from "@t3tools/contracts/alice/protocol";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Atom, type AtomRegistry } from "effect/reactivity";

import type { EnvironmentConnectionPhase } from "../connection/presentation.ts";

type AliceReadinessStatus = "loading" | "offline" | "unsupported" | "access-denied" | "ready";
type AliceReadiness =
  | { readonly status: Exclude<AliceReadinessStatus, "ready"> }
  | { readonly status: "ready"; readonly modelConfigured: boolean };

export function resolveAliceReadiness(
  phase: EnvironmentConnectionPhase | undefined,
  config: Pick<ServerConfig, "aliceConversations"> | null,
  access: "loading" | "allowed" | "denied",
): AliceReadinessStatus {
  if (phase === "connecting") return "loading";
  if (phase === "unsupported") return "unsupported";
  if (phase !== "connected") return "offline";
  if (!config) return "loading";
  if (config.aliceConversations !== true) return "unsupported";
  if (access === "loading") return "loading";
  return access === "denied" ? "access-denied" : "ready";
}

export function aliceModelConfigured(config: Pick<ServerConfig, "aliceRuns">) {
  return config.aliceRuns?.modelConfigured === true;
}

export function isAliceAccessDenied(error: unknown): boolean {
  return (
    hasAliceErrorTag(error, "AliceAccessDeniedError") ||
    hasAliceErrorTag(error, "EnvironmentAuthorizationError")
  );
}

export function hasAliceErrorTag(error: unknown, tag: string): boolean {
  return typeof error === "object" && error !== null && "_tag" in error && error._tag === tag;
}

/** Whether a failed run offers the retry affordance, per the shared contract rule. */
export function aliceRunRetryable(run: AliceRunSummary): boolean {
  return isAliceRunRetryable(run);
}

export function resolveAliceEnvironment(input: {
  readonly explicit: EnvironmentId | undefined;
  readonly primary: EnvironmentId | null;
  readonly environments: ReadonlyMap<EnvironmentId, AliceReadiness>;
  readonly catalogReady: boolean;
}):
  | (AliceReadiness & { readonly environmentId: EnvironmentId | null })
  | {
      readonly status: "select-environment";
    } {
  const { explicit, primary, environments, catalogReady } = input;
  if (explicit !== undefined) {
    return {
      environmentId: explicit,
      ...(environments.get(explicit) ?? { status: catalogReady ? "offline" : "loading" }),
    };
  }
  const primaryReadiness = primary === null ? undefined : environments.get(primary);
  if (primaryReadiness?.status === "ready") return { environmentId: primary, ...primaryReadiness };
  const ready = [...environments].filter(([, readiness]) => readiness.status === "ready");
  if (ready.length > 1) return { status: "select-environment" };
  const sole = ready[0];
  if (sole) return { environmentId: sole[0], ...sole[1] };
  if (!catalogReady || primaryReadiness?.status === "loading") {
    return { status: "loading", environmentId: primary };
  }
  if (primaryReadiness) return { environmentId: primary, ...primaryReadiness };
  const candidates = [...environments];
  const first = candidates[0];
  if (first && candidates.length === 1) return { environmentId: first[0], ...first[1] };
  if (candidates.some(([, readiness]) => readiness.status === "loading")) {
    return { status: "loading", environmentId: null };
  }
  return candidates.length > 1
    ? { status: "select-environment" }
    : { status: "offline", environmentId: null };
}

interface AliceDetail {
  readonly conversation: AliceConversation | null;
  readonly messages: ReadonlyArray<AliceConversationMessage>;
  readonly cursor: AliceListMessagesResult["nextCursor"] | undefined;
}

export interface AliceState {
  readonly afterSequence: number | undefined;
  readonly generation: number;
  readonly workSequence: number | undefined;
  readonly matterSequence: number | undefined;
  readonly memorySequence: number | undefined;
  readonly understandingSequence: number | undefined;
  readonly conversations: ReadonlyArray<AliceConversation>;
  readonly conversationCursor: AliceListConversationsResult["nextCursor"] | undefined;
  readonly details: ReadonlyMap<AliceConversationId, AliceDetail>;
}

export const emptyAliceState: AliceState = {
  afterSequence: undefined,
  generation: 0,
  workSequence: undefined,
  matterSequence: undefined,
  memorySequence: undefined,
  understandingSequence: undefined,
  conversations: [],
  conversationCursor: undefined,
  details: new Map(),
};

const emptyDetail: AliceDetail = { conversation: null, messages: [], cursor: undefined };

function mergeByRevision<A extends { readonly id: string; readonly revision: number }>(
  current: ReadonlyArray<A>,
  incoming: ReadonlyArray<A>,
  order: (a: A, b: A) => number,
): ReadonlyArray<A> {
  const merged = new Map(current.map((entry) => [entry.id, entry]));
  let changed = false;
  for (const entry of incoming) {
    const previous = merged.get(entry.id);
    if (previous && previous.revision >= entry.revision) continue;
    merged.set(entry.id, entry);
    changed = true;
  }
  return changed ? [...merged.values()].sort(order) : current;
}

function descending(left: string, right: string) {
  return left === right ? 0 : left > right ? -1 : 1;
}

const conversationOrder = (left: AliceConversation, right: AliceConversation) =>
  descending(left.updatedAt, right.updatedAt) || descending(left.id, right.id);

const messageOrder = (left: AliceConversationMessage, right: AliceConversationMessage) =>
  left.ordinal - right.ordinal || descending(right.id, left.id);

function setDetail(state: AliceState, id: AliceConversationId, detail: AliceDetail): AliceState {
  return { ...state, details: new Map(state.details).set(id, detail) };
}

export function beginAliceDetail(state: AliceState, id: AliceConversationId): AliceState {
  return state.details.has(id) ? state : setDetail(state, id, emptyDetail);
}

export function mergeAliceConversationPage(
  state: AliceState,
  page: AliceListConversationsResult,
  first: boolean,
): AliceState {
  return {
    ...state,
    conversations: mergeByRevision(state.conversations, page.conversations, conversationOrder),
    conversationCursor:
      first && state.conversationCursor !== undefined ? state.conversationCursor : page.nextCursor,
  };
}

export type AlicePageResetMode = "backward" | "gap";

export function mergeAliceDetail(
  state: AliceState,
  result: AliceGetConversationResult,
  resetMode?: AlicePageResetMode,
): AliceState {
  const detail = state.details.get(result.conversation.id) ?? emptyDetail;
  if (resetMode === "backward") {
    return setDetail(state, result.conversation.id, {
      conversation: result.conversation,
      messages: [...result.messages].sort(messageOrder),
      cursor: result.nextCursor,
    });
  }
  const newestFromServer =
    resetMode === "gap" ? [...result.messages].sort(messageOrder).at(-1) : undefined;
  const baseMessages =
    resetMode === "gap"
      ? newestFromServer
        ? detail.messages.filter((message) => messageOrder(newestFromServer, message) < 0)
        : []
      : detail.messages;
  return setDetail(state, result.conversation.id, {
    conversation:
      detail.conversation && detail.conversation.revision >= result.conversation.revision
        ? detail.conversation
        : result.conversation,
    messages: mergeByRevision(baseMessages, result.messages, messageOrder),
    cursor: resetMode === "gap" || detail.cursor === undefined ? result.nextCursor : detail.cursor,
  });
}

export function mergeAliceMessagePage(
  state: AliceState,
  id: AliceConversationId,
  page: AliceListMessagesResult,
): AliceState {
  const detail = state.details.get(id) ?? emptyDetail;
  return setDetail(state, id, {
    ...detail,
    messages: mergeByRevision(detail.messages, page.messages, messageOrder),
    cursor: page.nextCursor,
  });
}

export function applyAliceMutation(
  state: AliceState,
  result: Pick<AliceCreateConversationResult, "conversation" | "message">,
): AliceState {
  const { conversation, message } = result;
  const conversations = mergeByRevision(state.conversations, [conversation], conversationOrder);
  const detail = state.details.get(conversation.id);
  if (!detail) return conversations === state.conversations ? state : { ...state, conversations };
  const current = detail.conversation;
  return setDetail({ ...state, conversations }, conversation.id, {
    ...detail,
    conversation: current && current.revision >= conversation.revision ? current : conversation,
    messages: message ? mergeByRevision(detail.messages, [message], messageOrder) : detail.messages,
  });
}

export function applyAliceEvent(
  state: AliceState,
  event: AliceStreamEvent,
  environmentId: EnvironmentId,
): AliceState {
  if (event.environmentId !== environmentId) return state;
  const reset = () => ({
    ...emptyAliceState,
    generation: state.generation + 1,
    afterSequence: event.sequence,
  });
  // The resume marker arrives before replay. Only a fresh paged baseline can skip to its sequence.
  if (event.type === "snapshot") return event.reset ? reset() : state;
  if (state.afterSequence !== undefined && event.sequence <= state.afterSequence) return state;
  // The server's bounded subscriber can drop events if the reader falls behind.
  const next = event.sequence === (state.afterSequence ?? -1) + 1 ? state : reset();
  if (event.type === "notesChanged") return { ...next, afterSequence: event.sequence };
  if (event.type === "workChanged") {
    return { ...next, afterSequence: event.sequence, workSequence: event.sequence };
  }
  if (event.type === "matterChanged") {
    return { ...next, afterSequence: event.sequence, matterSequence: event.sequence };
  }
  if (event.type === "memoryChanged") {
    return { ...next, afterSequence: event.sequence, memorySequence: event.sequence };
  }
  if (event.type === "understandingChanged") {
    return { ...next, afterSequence: event.sequence, understandingSequence: event.sequence };
  }
  const updated = applyAliceMutation(next, {
    conversation: event.conversation,
    ...(event.type !== "conversationUpdated" && event.message ? { message: event.message } : {}),
  });
  return { ...updated, afterSequence: event.sequence };
}

interface RunText {
  readonly text: string;
  readonly sequence: number;
}

export interface AliceRunsState {
  readonly generation: number;
  readonly afterSequence: number | undefined;
  readonly runs: ReadonlyMap<AliceMessageId, AliceRunSummary>;
  readonly text: ReadonlyMap<AliceRunId, RunText>;
  readonly workProgress: ReadonlyMap<
    AliceWorkId,
    { readonly attempt: number; readonly progress: AliceWorkProgress }
  >;
  /** Bumped whenever progress entries were dropped and listWork must re-base them. */
  readonly workProgressRefetch: number;
  readonly needsPageReset?: AlicePageResetMode;
}

export const emptyAliceRuns: AliceRunsState = {
  generation: 0,
  afterSequence: undefined,
  runs: new Map(),
  text: new Map(),
  workProgress: new Map(),
  workProgressRefetch: 0,
};

/**
 * Merge delegation progress carried by a `listWork` page into the stream-fed
 * map: only fill entries that are missing or older; live events win.
 */
export function seedAliceWorkProgress(
  state: AliceRunsState,
  works: ReadonlyArray<AliceWork>,
): AliceRunsState {
  let next:
    | Map<AliceWorkId, { readonly attempt: number; readonly progress: AliceWorkProgress }>
    | undefined;
  for (const work of works) {
    const delegation = work.delegation;
    const progress = delegation?.progress;
    if (delegation === undefined || progress === undefined) continue;
    const entry = state.workProgress.get(work.id);
    if (
      entry !== undefined &&
      (entry.attempt > delegation.attempt ||
        (entry.attempt === delegation.attempt && entry.progress.revision >= progress.revision))
    )
      continue;
    (next ??= new Map(state.workProgress)).set(work.id, {
      attempt: delegation.attempt,
      progress,
    });
  }
  return next === undefined ? state : { ...state, workProgress: next };
}

export function aliceSteeringStatus(
  message: AliceConversationMessage,
  run: AliceRunSummary | undefined,
) {
  return run ? run.steering : message.steering ? "pending" : undefined;
}

export function aliceRunForStop(runs: AliceRunsState["runs"]) {
  let queued: AliceRunSummary | undefined;
  for (const run of runs.values()) {
    if (run.status === "running") return run;
    if (run.status === "queued" && run.steering !== "pending") queued ??= run;
  }
  return queued;
}

export function mergeAliceRunsPage(
  state: AliceRunsState,
  page: { readonly runs?: ReadonlyArray<AliceRunProjection>; readonly runSequence?: number },
  generation: number,
  baseline: boolean,
): AliceRunsState {
  if (page.runSequence === undefined || state.generation !== generation) return state;
  const runs = new Map(state.runs);
  const text = new Map(state.text);
  let changed = false;
  for (const { text: content, sequence, ...run } of page.runs ?? []) {
    const previousRun = runs.get(run.inputMessageId);
    const previous = previousRun && text.get(previousRun.id);
    if (previous && previous.sequence >= sequence) continue;
    changed = true;
    runs.set(run.inputMessageId, run);
    text.set(run.id, { text: content, sequence });
  }
  const afterSequence = state.afterSequence ?? (baseline ? page.runSequence : undefined);
  const nextReset = baseline ? undefined : state.needsPageReset;
  if (!changed && afterSequence === state.afterSequence && nextReset === state.needsPageReset) {
    return state;
  }
  const { needsPageReset: _cleared, ...rest } = state;
  return {
    ...rest,
    ...(nextReset ? { needsPageReset: nextReset } : {}),
    afterSequence,
    runs: changed ? runs : state.runs,
    text: changed ? text : state.text,
  };
}

export function applyAliceRunEvent(
  state: AliceRunsState,
  event: AliceRunEvent,
  environmentId: EnvironmentId,
  conversationId: AliceConversationId,
): AliceRunsState {
  const after = state.afterSequence;
  if (
    event.environmentId !== environmentId ||
    event.conversationId !== conversationId ||
    after === undefined
  ) {
    return state;
  }
  const backward = event.sequence < after;
  const reset: AliceRunsState = {
    ...(backward ? emptyAliceRuns : state),
    afterSequence: undefined,
    generation: state.generation + 1,
    needsPageReset: backward ? "backward" : "gap",
    // Stream-fed progress entries can no longer be trusted; listWork re-bases them.
    workProgress: new Map(),
    workProgressRefetch: state.workProgressRefetch + 1,
  };
  if (event.type === "snapshot") return event.reset ? reset : state;
  if (event.sequence <= after) return state;
  const first =
    event.type === "textDelta" ? (event.fromSequence ?? event.sequence) : event.sequence;
  if (first !== after + 1) return reset;

  const next = { ...state, afterSequence: event.sequence };
  // A type this build doesn't know decodes to `ignored`: drop the payload but
  // keep the sequence so the stream stays continuous.
  if (event.type === "ignored") return next;
  if (event.type === "workProgress") {
    const entry = state.workProgress.get(event.workId);
    // The delta applies only as the next revision of the same attempt; a fresh
    // attempt's revision 1 re-bases from empty. Anything else is a gap — drop
    // the entry and let listWork re-base it.
    const applies =
      entry === undefined || entry.attempt < event.attempt
        ? event.revision === 1
        : entry.attempt === event.attempt &&
          entry.progress.revision === event.revision - 1 &&
          (event.filesAdded === undefined || entry.progress.files.length === event.filesAdded.from);
    if (!applies) {
      const workProgress = new Map(state.workProgress);
      workProgress.delete(event.workId);
      return {
        ...next,
        workProgress,
        workProgressRefetch: state.workProgressRefetch + 1,
      };
    }
    const previous = entry?.attempt === event.attempt ? entry.progress : undefined;
    const { stepsBefore, stepsAfter, ...rest } = previous ?? { revision: 0, files: [] };
    const progress: AliceWorkProgress = {
      ...rest,
      // `steps` replaces the window and its counters as a group; absent
      // counters mean 0.
      ...(event.steps !== undefined
        ? {
            steps: [...event.steps],
            ...(event.stepsBefore !== undefined ? { stepsBefore: event.stepsBefore } : {}),
            ...(event.stepsAfter !== undefined ? { stepsAfter: event.stepsAfter } : {}),
          }
        : stepsBefore !== undefined || stepsAfter !== undefined
          ? {
              ...(stepsBefore !== undefined ? { stepsBefore } : {}),
              ...(stepsAfter !== undefined ? { stepsAfter } : {}),
            }
          : {}),
      revision: event.revision,
      ...(event.tests !== undefined ? { tests: event.tests } : {}),
      files: [...rest.files, ...(event.filesAdded?.paths ?? [])],
      ...(event.filesTruncated === true ? { filesTruncated: true as const } : {}),
      ...(event.filesOutside !== undefined ? { filesOutside: event.filesOutside } : {}),
    };
    return {
      ...next,
      workProgress: new Map(state.workProgress).set(event.workId, {
        attempt: event.attempt,
        progress,
      }),
    };
  }
  const id = event.type === "runUpdated" ? event.run.id : event.runId;
  const previous = state.text.get(id);
  if (previous && previous.sequence >= event.sequence) return next;
  if (event.type === "textDelta") {
    if (!previous || previous.sequence >= first) return reset;
    return {
      ...next,
      text: new Map(state.text).set(id, {
        text: previous.text + event.text,
        sequence: event.sequence,
      }),
    };
  }
  if (event.type === "activityAppended") {
    const activity = event.activity;
    // A kind a newer server added decodes as unknown; drop just this entry.
    if (isUnknownUnionMember(activity)) return next;
    for (const [messageId, run] of state.runs) {
      if (run.id !== event.runId) continue;
      const entries = run.activity ?? [];
      // The entry must be the next client-visible index; anything else means a
      // gap, a duplicate, or a replaced entry — take the gap path and refetch.
      if (event.index !== entries.length) return reset;
      return {
        ...next,
        runs: new Map(state.runs).set(messageId, {
          ...run,
          activity: [...entries, activity],
        }),
        text: new Map(state.text).set(id, {
          text: previous?.text ?? "",
          sequence: event.sequence,
        }),
      };
    }
    return reset;
  }

  const previousRun = state.runs.get(event.run.inputMessageId);
  if (previousRun && previousRun.id !== id) {
    const previousText = state.text.get(previousRun.id);
    if (previousText && previousText.sequence >= event.sequence) return next;
    // The replacement run's saved text is only in the page projection.
    return reset;
  }

  return {
    ...next,
    runs: new Map(state.runs).set(event.run.inputMessageId, event.run),
    text: new Map(state.text).set(id, { text: previous?.text ?? "", sequence: event.sequence }),
  };
}

const AlicePendingMessage = Schema.Union([
  Schema.TaggedStruct("Create", { input: AliceCreateConversationInput }),
  Schema.TaggedStruct("Append", { input: AliceAppendUserMessageInput }),
]);
export type AlicePendingMessage = typeof AlicePendingMessage.Type;

const AliceDraft = Schema.Struct({
  text: Schema.String,
  pending: Schema.NullOr(AlicePendingMessage),
  materials: Schema.optionalKey(AliceRunRequest.fields.materials),
});
const decodeStoredDraft = Schema.decodeUnknownOption(Schema.fromJsonString(AliceDraft));
const emptyDraft: typeof AliceDraft.Type = { text: "", pending: null };

interface AliceDraftStorage {
  readonly getItem: (key: string) => string | null;
  readonly setItem: (key: string, value: string) => void;
  readonly removeItem: (key: string) => void;
}

export function createAliceDrafts(storage: () => AliceDraftStorage | null) {
  const unpersisted = new Set<string>();
  const family = Atom.family((key: string) =>
    Atom.writable(
      () => {
        try {
          return Option.getOrElse(decodeStoredDraft(storage()?.getItem(key)), () => emptyDraft);
        } catch {
          return emptyDraft;
        }
      },
      (context, value: typeof AliceDraft.Type) => context.setSelf(value),
    ).pipe(Atom.keepAlive),
  );
  const keyFor = (environmentId: EnvironmentId, id: AliceConversationId | null) =>
    `alice-draft:${JSON.stringify([environmentId, id])}`;
  const atom = (environmentId: EnvironmentId, id: AliceConversationId | null) =>
    family(keyFor(environmentId, id));

  function update(
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    id: AliceConversationId | null,
    change: (previous: typeof AliceDraft.Type) => typeof AliceDraft.Type,
  ) {
    const key = keyFor(environmentId, id);
    const target = family(key);
    const previous = registry.get(target);
    const next = change(previous);
    if (next === previous) return;
    registry.set(target, next);
    try {
      const store = storage();
      if (store === null) {
        unpersisted.add(key);
        return;
      }
      if (next.text === "" && next.pending === null && !next.materials?.length)
        store.removeItem(key);
      else store.setItem(key, JSON.stringify(next));
      unpersisted.delete(key);
    } catch {
      unpersisted.add(key);
    }
  }

  function readStored(key: string, fallback: typeof AliceDraft.Type) {
    if (unpersisted.has(key)) return fallback;
    try {
      const store = storage();
      if (store === null) return fallback;
      const stored = store.getItem(key);
      return stored === null
        ? emptyDraft
        : Option.getOrElse(decodeStoredDraft(stored), () => fallback);
    } catch {
      return fallback;
    }
  }

  function sameMaterials(
    left: typeof AliceDraft.Type.materials,
    right: typeof AliceDraft.Type.materials,
  ) {
    const a = left ?? [];
    const b = right ?? [];
    return (
      a.length === b.length &&
      a.every((item, index) => item.name === b[index]?.name && item.text === b[index]?.text)
    );
  }

  function editWithPersistedPending(
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    id: AliceConversationId | null,
    change: (draft: typeof AliceDraft.Type) => typeof AliceDraft.Type,
  ) {
    update(registry, environmentId, id, (draft) => {
      const persisted = readStored(keyFor(environmentId, id), draft);
      return change({ ...draft, pending: persisted.pending });
    });
  }

  function settlePending(
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    id: AliceConversationId | null,
    options: {
      readonly commandId: string;
      readonly saved: boolean;
      readonly sentContent: string | undefined;
      readonly sentMaterials: typeof AliceDraft.Type.materials;
      readonly createdConversationId?: AliceConversationId;
      readonly canMoveLocalFollowUp?: boolean;
    },
  ) {
    const key = keyFor(environmentId, id);
    const localDraft = registry.get(family(key));
    const persisted = readStored(key, localDraft);
    const matchesPersisted = persisted.pending?.input.commandId === options.commandId;
    const matchesLocal = localDraft.pending?.input.commandId === options.commandId;
    if (!matchesPersisted && !matchesLocal) return;

    const sentText = options.sentContent ?? "";
    const localEditedText = options.saved && localDraft.text !== sentText ? localDraft.text : "";
    const localEditedMaterials =
      options.saved && !sameMaterials(localDraft.materials, options.sentMaterials)
        ? (localDraft.materials ?? [])
        : [];
    const moveLocal = Boolean(
      options.saved &&
      options.createdConversationId &&
      options.canMoveLocalFollowUp &&
      (localEditedText !== "" || localEditedMaterials.length > 0),
    );
    if (moveLocal && options.createdConversationId) {
      const targetKey = keyFor(environmentId, options.createdConversationId);
      update(registry, environmentId, options.createdConversationId, (target) => {
        const storedTarget = readStored(targetKey, target);
        const nextMaterials =
          localEditedMaterials.length > 0
            ? localEditedMaterials
            : (storedTarget.materials ?? target.materials ?? []);
        return {
          ...storedTarget,
          text: localEditedText || storedTarget.text || target.text,
          ...(nextMaterials.length > 0 ? { materials: nextMaterials } : {}),
        };
      });
    }

    update(registry, environmentId, id, (current) => {
      const base = readStored(key, current);
      if (base.pending && base.pending.input.commandId !== options.commandId) return base;
      const clearText =
        options.saved && (base.text === sentText || (moveLocal && base.text === localDraft.text));
      const clearMaterials =
        options.saved &&
        (sameMaterials(base.materials, options.sentMaterials) ||
          (moveLocal && sameMaterials(base.materials, localDraft.materials)));
      const nextMaterials = clearMaterials ? [] : (base.materials ?? []);
      const { materials: _prevMaterials, ...rest } = base;
      return {
        ...rest,
        text: clearText ? "" : base.text,
        ...(nextMaterials.length > 0 ? { materials: nextMaterials } : {}),
        pending: null,
      };
    });
  }

  return {
    atom,
    update,
    settlePending,
    setText: (
      registry: AtomRegistry.AtomRegistry,
      environmentId: EnvironmentId,
      id: AliceConversationId | null,
      text: string,
    ) => editWithPersistedPending(registry, environmentId, id, (draft) => ({ ...draft, text })),
    editMaterials: (
      registry: AtomRegistry.AtomRegistry,
      environmentId: EnvironmentId,
      id: AliceConversationId | null,
      change: (
        materials: NonNullable<typeof AliceDraft.Type.materials>,
      ) => NonNullable<typeof AliceDraft.Type.materials>,
    ) =>
      editWithPersistedPending(registry, environmentId, id, (draft) => ({
        ...draft,
        materials: change(draft.materials ?? []),
      })),
  };
}
