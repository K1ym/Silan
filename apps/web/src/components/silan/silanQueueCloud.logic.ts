import type { ChatAttachment, SilanReasoningEffort } from "@t3tools/contracts";
import type { SilanObjectRef } from "@t3tools/contracts/silan/domain";
import { SILAN_QUEUE_MAX_ITEMS, type SilanRunStatus } from "@t3tools/contracts/silan/protocol";

export { SILAN_QUEUE_MAX_ITEMS };

export type SilanQueueErrorReason =
  | "itemNotFound"
  | "queueFull"
  | "cannotMerge"
  | "tooManyAttachments"
  | "tooManyMaterials"
  | "invalidChange";

export interface SilanQueueMaterialItem {
  readonly name: string;
  readonly text: string;
}

export interface SilanQueueTargetMention {
  readonly kind: "silan" | "bot";
  readonly label: string;
  readonly name: string;
  readonly botId?: string | undefined;
  readonly avatarSeed?: string | undefined;
}

export interface SilanQueueRunOverrides {
  readonly model?: string | undefined;
  readonly reasoningEffort?: SilanReasoningEffort | null | undefined;
}

export interface SilanQueuedMessage {
  readonly id: string;
  readonly position: number;
  readonly revision: number;
  readonly content: string;
  readonly createdAt: string;
  readonly updatedAt?: string | undefined;
  readonly status: "queued" | "sending" | "leaving";
  readonly source?: "server" | "local" | undefined;
  readonly target?: SilanQueueTargetMention | undefined;
  readonly attachments?: ReadonlyArray<ChatAttachment> | undefined;
  readonly materials?: ReadonlyArray<SilanQueueMaterialItem> | undefined;
  readonly materialNames?: ReadonlyArray<string> | undefined;
  readonly noteReference?: SilanObjectRef | null | undefined;
  readonly runOverrides?: SilanQueueRunOverrides | undefined;
}

export interface SilanServerQueuedMessageShape {
  readonly id: string;
  readonly position: number;
  readonly revision: number;
  readonly content: string;
  readonly attachments?: ReadonlyArray<ChatAttachment> | undefined;
  readonly clientMetadata?:
    | {
        readonly noteReference?: SilanObjectRef | undefined;
      }
    | undefined;
  readonly materialNames: ReadonlyArray<string>;
  readonly model?: string | undefined;
  readonly reasoningEffort?: SilanReasoningEffort | null | undefined;
  readonly createdAt: string;
  readonly updatedAt: string;
}

function normalizeQueuePositions(
  items: ReadonlyArray<SilanQueuedMessage>,
): ReadonlyArray<SilanQueuedMessage> {
  return items.map((item, idx) =>
    item.position === idx + 1 ? item : { ...item, position: idx + 1 },
  );
}

/**
 * Maps a server-authoritative `SilanQueuedMessage` record onto the cloud view model.
 */
export function fromServerQueuedMessage(
  msg: SilanServerQueuedMessageShape,
  target?: SilanQueueTargetMention,
): SilanQueuedMessage {
  const hasOverrides = msg.model !== undefined || msg.reasoningEffort !== undefined;
  const noteRef = msg.clientMetadata?.noteReference;
  const normalizedNoteRef: SilanObjectRef | undefined = noteRef
    ? {
        kind: noteRef.kind,
        objectId: noteRef.objectId,
        ...(noteRef.blockIds ? { blockIds: noteRef.blockIds } : {}),
      }
    : undefined;
  return {
    id: msg.id,
    position: msg.position,
    revision: msg.revision,
    content: msg.content,
    createdAt: msg.createdAt,
    updatedAt: msg.updatedAt,
    status: "queued",
    source: "server",
    ...(msg.attachments?.length ? { attachments: msg.attachments } : {}),
    ...(msg.materialNames.length > 0 ? { materialNames: msg.materialNames } : {}),
    ...(normalizedNoteRef ? { noteReference: normalizedNoteRef } : {}),
    ...(hasOverrides
      ? {
          runOverrides: {
            ...(msg.model !== undefined ? { model: msg.model } : {}),
            ...(msg.reasoningEffort !== undefined ? { reasoningEffort: msg.reasoningEffort } : {}),
          },
        }
      : {}),
    ...(target ? { target } : {}),
  };
}

/**
 * Maps a `SilanQueueError` reason to a localized user-facing message.
 */
export function formatSilanQueueErrorMessage(
  reason: SilanQueueErrorReason,
  gt: (text: string) => string,
): string {
  switch (reason) {
    case "queueFull":
      return gt("Up to 8 messages can wait in the queue.");
    case "itemNotFound":
      return gt("That queued message was already sent or withdrawn.");
    case "cannotMerge":
      return gt("Need at least 2 queued messages to merge.");
    case "tooManyAttachments":
      return gt("Too many attachments to combine into one message.");
    case "tooManyMaterials":
      return gt("Too many text attachments to combine into one message.");
    case "invalidChange":
      return gt("Could not update the queue. Try again.");
  }
}

const SILAN_QUEUE_ERROR_REASONS: ReadonlySet<string> = new Set<SilanQueueErrorReason>([
  "itemNotFound",
  "queueFull",
  "cannotMerge",
  "tooManyAttachments",
  "tooManyMaterials",
  "invalidChange",
]);

/**
 * Extracts a localized user-facing message from a `silan.mutateQueue` failure.
 */
export function extractSilanQueueFailureMessage(
  failure: unknown,
  gt: (text: string) => string,
): string | null {
  if (!failure || typeof failure !== "object") return null;
  const tag = "_tag" in failure ? failure._tag : undefined;
  if (
    tag === "SilanQueueError" &&
    "reason" in failure &&
    typeof failure.reason === "string" &&
    SILAN_QUEUE_ERROR_REASONS.has(failure.reason)
  ) {
    return formatSilanQueueErrorMessage(failure.reason as SilanQueueErrorReason, gt);
  }
  if (tag === "SilanRevisionConflictError") {
    return gt("That queued message changed. Refresh and try again.");
  }
  return null;
}

/**
 * Computes `beforeQueuedMessageId` (`null` = tail) matching `silan.mutateQueue({ change: { action: "reorder" } })`.
 */
export function computeReorderBeforeQueuedMessageId(
  items: ReadonlyArray<Pick<SilanQueuedMessage, "id">>,
  id: string,
  direction: "up" | "down",
): string | null | undefined {
  const index = items.findIndex((item) => item.id === id);
  if (index === -1) return undefined;
  if (direction === "up") {
    if (index === 0) return undefined;
    return items[index - 1]?.id;
  }
  if (index >= items.length - 1) return undefined;
  return items[index + 2]?.id ?? null;
}

export interface SilanQueueCloudState {
  readonly items: ReadonlyArray<SilanQueuedMessage>;
  readonly expanded: boolean;
  readonly selectedId: string | null;
  readonly editingId: string | null;
  readonly editDraft: string;
  readonly mergedUndoSnapshot: ReadonlyArray<SilanQueuedMessage> | null;
}

export const INITIAL_SILAN_QUEUE_CLOUD_STATE: SilanQueueCloudState = {
  items: [],
  expanded: false,
  selectedId: null,
  editingId: null,
  editDraft: "",
  mergedUndoSnapshot: null,
};

/**
 * Splits a leading `@Member` token from queued message text for group chat cloud chips.
 */
export function splitLeadingMentionForCloud(
  content: string,
  knownNames: ReadonlyArray<string>,
): {
  readonly mentionName: string | null;
  readonly body: string;
} {
  const trimmedStart = content.trimStart();
  if (!trimmedStart.startsWith("@") || knownNames.length === 0) {
    return { mentionName: null, body: content };
  }
  const sortedNames = [...knownNames]
    .filter((name) => name.trim().length > 0)
    .toSorted((a, b) => b.length - a.length);
  for (const name of sortedNames) {
    const token = `@${name}`;
    if (!trimmedStart.startsWith(token)) continue;
    const after = trimmedStart.slice(token.length);
    if (after.length === 0 || /^[\s,，:：;；!！?？]/u.test(after)) {
      return {
        mentionName: name,
        body: after.replace(/^\s+/u, ""),
      };
    }
  }
  return { mentionName: null, body: content };
}

export type SilanEnqueueInput = Omit<SilanQueuedMessage, "status" | "position" | "revision">;

export function enqueueCloudItem(
  state: SilanQueueCloudState,
  item: SilanEnqueueInput,
): SilanQueueCloudState {
  if (state.items.length >= SILAN_QUEUE_MAX_ITEMS) {
    return state;
  }
  const nextItem: SilanQueuedMessage = {
    ...item,
    position: state.items.length + 1,
    revision: 1,
    updatedAt: item.updatedAt ?? item.createdAt,
    status: "queued",
  };
  return {
    ...state,
    items: [...state.items, nextItem],
    mergedUndoSnapshot: null,
  };
}

export function toggleCloudExpanded(
  state: SilanQueueCloudState,
  nextExpanded?: boolean,
): SilanQueueCloudState {
  if (state.items.length < 2) {
    return { ...state, expanded: false };
  }
  const expanded = nextExpanded ?? !state.expanded;
  if (!expanded) {
    return {
      ...state,
      expanded: false,
      selectedId: null,
      editingId: null,
      editDraft: "",
    };
  }
  return {
    ...state,
    expanded: true,
    selectedId: state.selectedId ?? state.items[0]?.id ?? null,
  };
}

export function selectCloudItem(
  state: SilanQueueCloudState,
  id: string | null,
): SilanQueueCloudState {
  if (id === null) {
    return { ...state, selectedId: null };
  }
  if (!state.items.some((item) => item.id === id)) {
    return state;
  }
  if (state.editingId !== null && state.editingId !== id) {
    return state;
  }
  return {
    ...state,
    selectedId: state.selectedId === id ? null : id,
  };
}

export function beginEditCloudItem(state: SilanQueueCloudState, id: string): SilanQueueCloudState {
  const target = state.items.find((item) => item.id === id);
  if (!target || target.status !== "queued") return state;
  return {
    ...state,
    expanded: state.items.length >= 2 ? true : state.expanded,
    selectedId: id,
    editingId: id,
    editDraft: target.content,
  };
}

export function updateEditCloudDraft(
  state: SilanQueueCloudState,
  nextDraft: string,
): SilanQueueCloudState {
  if (state.editingId === null) return state;
  return {
    ...state,
    editDraft: nextDraft,
  };
}

export function cancelEditCloudItem(state: SilanQueueCloudState): SilanQueueCloudState {
  if (state.editingId === null) return state;
  return {
    ...state,
    editingId: null,
    editDraft: "",
  };
}

export function saveEditCloudItem(
  state: SilanQueueCloudState,
  resolveTarget?: (content: string) => SilanQueueTargetMention | undefined,
): SilanQueueCloudState {
  if (state.editingId === null) return state;
  const trimmed = state.editDraft.trim();
  if (trimmed.length === 0) return state;
  const nextItems = state.items.map((item) => {
    if (item.id !== state.editingId) return item;
    const nextTarget = resolveTarget ? resolveTarget(trimmed) : item.target;
    return {
      ...item,
      content: trimmed,
      revision: item.revision + 1,
      updatedAt: new Date().toISOString(),
      ...(nextTarget === undefined ? { target: undefined } : { target: nextTarget }),
    };
  });
  return {
    ...state,
    items: nextItems,
    editingId: null,
    editDraft: "",
    mergedUndoSnapshot: null,
  };
}

export function withdrawCloudItem(state: SilanQueueCloudState, id: string): SilanQueueCloudState {
  const nextItems = normalizeQueuePositions(state.items.filter((item) => item.id !== id));
  if (nextItems.length === state.items.length) return state;
  return {
    ...state,
    items: nextItems,
    expanded: nextItems.length >= 2 ? state.expanded : false,
    selectedId: state.selectedId === id ? null : state.selectedId,
    editingId: state.editingId === id ? null : state.editingId,
    editDraft: state.editingId === id ? "" : state.editDraft,
    mergedUndoSnapshot: null,
  };
}

export function reorderCloudItem(
  state: SilanQueueCloudState,
  id: string,
  direction: "up" | "down",
): SilanQueueCloudState {
  const index = state.items.findIndex((item) => item.id === id);
  if (index === -1) return state;
  const swapIndex = direction === "up" ? index - 1 : index + 1;
  if (swapIndex < 0 || swapIndex >= state.items.length) return state;
  const nextItems = [...state.items];
  const current = nextItems[index]!;
  const neighbor = nextItems[swapIndex]!;
  if (current.status !== "queued" || neighbor.status !== "queued") return state;
  nextItems[index] = neighbor;
  nextItems[swapIndex] = current;
  return {
    ...state,
    items: normalizeQueuePositions(nextItems),
    mergedUndoSnapshot: null,
  };
}

export function formatMergedQueueContent(
  items: ReadonlyArray<Pick<SilanQueuedMessage, "content" | "target">>,
): string {
  return items
    .map((item) => {
      const text = item.content.trim();
      if (item.target && !text.startsWith(item.target.label)) {
        return `${item.target.label} ${text}`;
      }
      return text;
    })
    .join("\n\n");
}

export function mergeCloudItems(
  state: SilanQueueCloudState,
  mergedId: string,
  mergedCreatedAt: string,
): SilanQueueCloudState {
  const mergeable = state.items.filter((item) => item.status === "queued");
  if (mergeable.length < 2) return state;

  const first = mergeable[0]!;
  const allSameTarget =
    first.target !== undefined &&
    mergeable.every(
      (item) =>
        item.target?.kind === first.target?.kind && item.target?.label === first.target?.label,
    );

  const mergedAttachments: ChatAttachment[] = [];
  const seenAttachmentIds = new Set<string>();
  const mergedMaterials: SilanQueueMaterialItem[] = [];
  for (const item of mergeable) {
    for (const att of item.attachments ?? []) {
      if (!seenAttachmentIds.has(att.id)) {
        seenAttachmentIds.add(att.id);
        mergedAttachments.push(att);
      }
    }
    for (const mat of item.materials ?? []) {
      mergedMaterials.push(mat);
    }
  }

  const untouched = state.items.filter((item) => item.status !== "queued");
  const mergedItem: SilanQueuedMessage = {
    id: mergedId,
    position: untouched.length + 1,
    revision: 1,
    content: formatMergedQueueContent(mergeable),
    createdAt: mergedCreatedAt,
    updatedAt: mergedCreatedAt,
    status: "queued",
    ...(allSameTarget && first.target ? { target: first.target } : {}),
    ...(mergedAttachments.length > 0 ? { attachments: mergedAttachments } : {}),
    ...(mergedMaterials.length > 0 ? { materials: mergedMaterials } : {}),
    ...(first.noteReference ? { noteReference: first.noteReference } : {}),
    ...(first.runOverrides ? { runOverrides: first.runOverrides } : {}),
  };

  return {
    ...state,
    items: normalizeQueuePositions([...untouched, mergedItem]),
    expanded: false,
    selectedId: mergedItem.id,
    editingId: null,
    editDraft: "",
    mergedUndoSnapshot: mergeable,
  };
}

export function undoMergeCloudItems(state: SilanQueueCloudState): SilanQueueCloudState {
  if (!state.mergedUndoSnapshot || state.mergedUndoSnapshot.length < 2) return state;
  const untouched = state.items.filter((item) => item.status !== "queued");
  return {
    ...state,
    items: normalizeQueuePositions([...untouched, ...state.mergedUndoSnapshot]),
    expanded: true,
    selectedId: state.mergedUndoSnapshot[0]?.id ?? null,
    editingId: null,
    editDraft: "",
    mergedUndoSnapshot: null,
  };
}

export function markCloudItemStatus(
  state: SilanQueueCloudState,
  id: string,
  status: SilanQueuedMessage["status"],
): SilanQueueCloudState {
  if (!state.items.some((item) => item.id === id)) return state;
  return {
    ...state,
    items: state.items.map((item) => (item.id === id ? { ...item, status } : item)),
    ...(status !== "queued" && state.selectedId === id ? { selectedId: null } : {}),
    ...(status !== "queued" && state.editingId === id ? { editingId: null, editDraft: "" } : {}),
  };
}

export function dequeueCloudItem(
  state: SilanQueueCloudState,
  id: string,
): { readonly nextState: SilanQueueCloudState; readonly removed: SilanQueuedMessage | null } {
  const removed = state.items.find((item) => item.id === id) ?? null;
  if (!removed) return { nextState: state, removed: null };
  const nextItems = normalizeQueuePositions(state.items.filter((item) => item.id !== id));
  return {
    removed,
    nextState: {
      ...state,
      items: nextItems,
      expanded: nextItems.length >= 2 ? state.expanded : false,
      selectedId: state.selectedId === id ? null : state.selectedId,
      editingId: state.editingId === id ? null : state.editingId,
      editDraft: state.editingId === id ? "" : state.editDraft,
      mergedUndoSnapshot: null,
    },
  };
}

/**
 * Decides whether the queue head should automatically drain onto the timeline when a run transitions.
 * Matches server contract: auto-drains on normal completion; pauses on manual stop or failure.
 */
export function shouldAutoDrainQueueOnRunTransition(input: {
  readonly previousActive: boolean;
  readonly nextActive: boolean;
  readonly latestRunStatus: SilanRunStatus | null;
  readonly queuedCount: number;
  readonly isEditing: boolean;
  readonly isSending: boolean;
}): boolean {
  if (!input.previousActive || input.nextActive) return false;
  if (input.queuedCount === 0 || input.isEditing || input.isSending) return false;
  return input.latestRunStatus === "completed";
}

export function mergeWithdrawnQueueItemIntoDraft(input: {
  readonly draftText: string;
  readonly draftAttachments: ReadonlyArray<ChatAttachment>;
  readonly draftMaterials: ReadonlyArray<SilanQueueMaterialItem>;
  readonly draftNoteReference: SilanObjectRef | null;
  readonly item: SilanQueuedMessage;
}): {
  readonly nextText: string;
  readonly nextAttachments: ReadonlyArray<ChatAttachment>;
  readonly nextMaterials: ReadonlyArray<SilanQueueMaterialItem>;
  readonly nextNoteReference: SilanObjectRef | null;
} {
  const trimmedDraft = input.draftText.trimEnd();
  const withdrawnContent = input.item.content;
  const nextText =
    trimmedDraft.trim().length === 0
      ? withdrawnContent
      : withdrawnContent.trim().length === 0
        ? input.draftText
        : `${trimmedDraft}\n\n${withdrawnContent}`;
  const seenIds = new Set(input.draftAttachments.map((att) => att.id));
  const nextAttachments = [
    ...input.draftAttachments,
    ...(input.item.attachments ?? []).filter((att) => !seenIds.has(att.id)),
  ];
  const nextMaterials = [...input.draftMaterials, ...(input.item.materials ?? [])];
  const nextNoteReference = input.draftNoteReference ?? input.item.noteReference ?? null;
  return { nextText, nextAttachments, nextMaterials, nextNoteReference };
}

export function buildServerUndoMergeChanges(input: {
  readonly mergedHead: { readonly id: string; readonly revision: number };
  readonly snapshot: ReadonlyArray<SilanQueuedMessage>;
  readonly modelConfigured: boolean;
  readonly surface: "web" | "desktop";
  readonly timeZone: string | undefined;
}): {
  readonly editHead: {
    readonly action: "edit";
    readonly queuedMessageId: string;
    readonly expectedRevision: number;
    readonly content: string;
    readonly attachments: ReadonlyArray<ChatAttachment>;
  };
  readonly enqueueTail: ReadonlyArray<{
    readonly action: "enqueue";
    readonly content: string;
    readonly attachments?: ReadonlyArray<ChatAttachment>;
    readonly clientMetadata: {
      readonly surface: "web" | "desktop";
      readonly timeZone?: string;
    };
    readonly noteReference?: SilanObjectRef;
    readonly runRequest?: {
      readonly materials: ReadonlyArray<SilanQueueMaterialItem>;
      readonly model?: string;
      readonly reasoningEffort?: SilanReasoningEffort | null;
    };
    readonly mode: "queue";
  }>;
} {
  const first = input.snapshot[0]!;
  return {
    editHead: {
      action: "edit",
      queuedMessageId: input.mergedHead.id,
      expectedRevision: input.mergedHead.revision,
      content: first.content,
      attachments: first.attachments ?? [],
    },
    enqueueTail: input.snapshot.slice(1).map((item) => ({
      action: "enqueue" as const,
      content: item.content,
      ...(item.attachments?.length ? { attachments: item.attachments } : {}),
      clientMetadata: {
        surface: input.surface,
        ...(input.timeZone === undefined ? {} : { timeZone: input.timeZone }),
      },
      ...(item.noteReference ? { noteReference: item.noteReference } : {}),
      ...(input.modelConfigured
        ? {
            runRequest: {
              materials: item.materials ?? [],
              ...(item.runOverrides?.model !== undefined ? { model: item.runOverrides.model } : {}),
              ...(item.runOverrides?.reasoningEffort !== undefined
                ? { reasoningEffort: item.runOverrides.reasoningEffort }
                : {}),
            },
          }
        : {}),
      mode: "queue" as const,
    })),
  };
}
