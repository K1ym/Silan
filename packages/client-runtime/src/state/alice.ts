import { type EnvironmentId, type ServerConfig } from "@t3tools/contracts";
import type {
  AliceConversation,
  AliceConversationId,
  AliceConversationMessage,
  AliceMessageId,
  AliceRunId,
} from "@t3tools/contracts/alice/domain";
import {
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
  readonly conversations: ReadonlyArray<AliceConversation>;
  readonly conversationCursor: AliceListConversationsResult["nextCursor"] | undefined;
  readonly details: ReadonlyMap<AliceConversationId, AliceDetail>;
}

export const emptyAliceState: AliceState = {
  afterSequence: undefined,
  generation: 0,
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

export function mergeAliceDetail(
  state: AliceState,
  result: AliceGetConversationResult,
): AliceState {
  const detail = state.details.get(result.conversation.id) ?? emptyDetail;
  return setDetail(state, result.conversation.id, {
    conversation:
      detail.conversation && detail.conversation.revision >= result.conversation.revision
        ? detail.conversation
        : result.conversation,
    messages: mergeByRevision(detail.messages, result.messages, messageOrder),
    cursor: detail.cursor === undefined ? result.nextCursor : detail.cursor,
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
  return { ...applyAliceMutation(next, event), afterSequence: event.sequence };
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
}

export const emptyAliceRuns: AliceRunsState = {
  generation: 0,
  afterSequence: undefined,
  runs: new Map(),
  text: new Map(),
};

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
    const previous = text.get(run.id);
    if (previous && previous.sequence >= sequence) continue;
    changed = true;
    runs.set(run.inputMessageId, run);
    text.set(run.id, { text: content, sequence });
  }
  const afterSequence = state.afterSequence ?? (baseline ? page.runSequence : undefined);
  if (!changed && afterSequence === state.afterSequence) return state;
  return {
    ...state,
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
  const reset = {
    ...(event.sequence < after ? emptyAliceRuns : state),
    afterSequence: undefined,
    generation: state.generation + 1,
  };
  if (event.type === "snapshot") return event.reset ? reset : state;
  if (event.sequence <= after) return state;
  if (event.sequence !== after + 1) return reset;

  const next = { ...state, afterSequence: event.sequence };
  const id = event.type === "runUpdated" ? event.run.id : event.runId;
  const previous = state.text.get(id);
  if (previous && previous.sequence >= event.sequence) return next;
  if (event.type === "textDelta") {
    if (!previous) return reset;
    return {
      ...next,
      text: new Map(state.text).set(id, {
        text: previous.text + event.text,
        sequence: event.sequence,
      }),
    };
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
      if (next.text === "" && next.pending === null && !next.materials?.length)
        storage()?.removeItem(key);
      else storage()?.setItem(key, JSON.stringify(next));
    } catch {
      // The current window can keep editing when browser storage is unavailable.
    }
  }

  function editWithPersistedPending(
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    id: AliceConversationId | null,
    change: (draft: typeof AliceDraft.Type) => typeof AliceDraft.Type,
  ) {
    update(registry, environmentId, id, (draft) => {
      let persisted = draft;
      try {
        persisted = Option.getOrElse(
          decodeStoredDraft(storage()?.getItem(keyFor(environmentId, id))),
          () => draft,
        );
      } catch {
        // Preserve this window's unresolved command when storage cannot be read.
      }
      return change({ ...draft, pending: persisted.pending ?? draft.pending });
    });
  }

  return {
    atom,
    update,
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
