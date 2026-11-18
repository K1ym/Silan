import type { EnvironmentId } from "@t3tools/contracts";
import type { AliceRevision, AliceWorkObjectId } from "@t3tools/contracts/alice/domain";
import type {
  AliceGetNoteInput,
  AliceGetNoteResult,
  AliceMutateNotesResult,
  AliceNoteBlock,
  AliceNotePage,
} from "@t3tools/contracts/alice/notes";
import type { AliceRevisionConflictError } from "@t3tools/contracts/alice/protocol";
import { Atom } from "effect/reactivity";

type Cursor = NonNullable<AliceGetNoteResult["nextCursor"]>;
type LiveBlock = Exclude<AliceNoteBlock, { readonly data: null }>;
type Change = AliceMutateNotesResult["changes"][number];

export interface AliceNoteState {
  readonly page: AliceNotePage | null;
  readonly blocks: ReadonlyMap<string, LiveBlock>;
  readonly completeRevision: AliceRevision | null;
  readonly observedRevision: number;
  readonly nextCursor: Cursor | null;
  readonly conflict: Pick<AliceRevisionConflictError, "expectedRevision" | "actualRevision"> | null;
  readonly deleted: boolean;
}

const emptyAliceNote: AliceNoteState = {
  page: null,
  blocks: new Map(),
  completeRevision: null,
  observedRevision: 0,
  nextCursor: null,
  conflict: null,
  deleted: false,
};

const noteFamily = Atom.family((_key: string) =>
  Atom.make(emptyAliceNote).pipe(Atom.setIdleTTL(5 * 60_000)),
);

export const aliceNoteAtom = (environmentId: EnvironmentId, objectId: AliceWorkObjectId) =>
  noteFamily(JSON.stringify([environmentId, objectId]));

function sameCursor(left: Cursor, right: Cursor) {
  return (
    left.objectId === right.objectId &&
    left.pageRevision === right.pageRevision &&
    left.sinceRevision === right.sinceRevision &&
    left.after.id === right.after.id &&
    left.after.revision === right.after.revision
  );
}

export function mergeAliceNotePage(
  state: AliceNoteState,
  request: AliceGetNoteInput,
  result: AliceGetNoteResult,
): AliceNoteState {
  const { page, nextCursor, sinceRevision } = result;
  const { revision } = page;
  if (state.deleted || revision < state.observedRevision || page.id !== request.objectId)
    return state;
  if (request.cursor) {
    if (!state.nextCursor || !sameCursor(request.cursor, state.nextCursor)) return state;
  } else {
    if (sinceRevision !== null && sinceRevision !== state.completeRevision) return state;
    if (state.page?.revision === revision && state.completeRevision === revision) {
      return state.conflict ? { ...state, conflict: null } : state;
    }
    if (state.page?.revision === revision && state.nextCursor) return state;
  }

  const blocks = new Map(request.cursor || sinceRevision !== null ? state.blocks : undefined);
  for (const block of result.blocks) {
    if (block.data === null) blocks.delete(block.id);
    else blocks.set(block.id, block);
  }
  return {
    page,
    blocks,
    observedRevision: revision,
    completeRevision: nextCursor
      ? sinceRevision === null
        ? null
        : state.completeRevision
      : revision,
    nextCursor,
    conflict: nextCursor ? state.conflict : null,
    deleted: false,
  };
}

export function observeAliceNoteChange(state: AliceNoteState, change: Change): AliceNoteState {
  if (state.deleted || change.revision <= state.observedRevision) return state;
  if (change.lifecycle === null) {
    return { ...emptyAliceNote, observedRevision: change.revision, deleted: true };
  }
  return { ...state, observedRevision: change.revision, nextCursor: null, conflict: null };
}

export function observeAliceNoteConflict(
  state: AliceNoteState,
  { expectedRevision, actualRevision }: NonNullable<AliceNoteState["conflict"]>,
): AliceNoteState {
  if (state.deleted || actualRevision < state.observedRevision) return state;
  return {
    ...state,
    observedRevision: actualRevision,
    nextCursor: actualRevision === state.observedRevision ? state.nextCursor : null,
    conflict: { expectedRevision, actualRevision },
  };
}

export function aliceNoteRefreshInput(
  objectId: AliceWorkObjectId,
  state: AliceNoteState,
): AliceGetNoteInput {
  return {
    objectId,
    ...(state.completeRevision === null ? {} : { sinceRevision: state.completeRevision }),
  };
}

export type AliceNotesSaveStatus = "saved" | "dirty" | "saving" | "error" | "conflict" | "invalid";
