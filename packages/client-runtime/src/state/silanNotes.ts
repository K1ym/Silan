import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanRevision, SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import type {
  SilanGetNoteInput,
  SilanGetNoteResult,
  SilanMutateNotesResult,
  SilanNoteBlock,
  SilanNotePage,
} from "@t3tools/contracts/silan/notes";
import type { SilanRevisionConflictError } from "@t3tools/contracts/silan/protocol";
import { Atom } from "effect/reactivity";

type Cursor = NonNullable<SilanGetNoteResult["nextCursor"]>;
type LiveBlock = Exclude<SilanNoteBlock, { readonly data: null }>;
type Change = SilanMutateNotesResult["changes"][number];

export interface SilanNoteState {
  readonly page: SilanNotePage | null;
  readonly blocks: ReadonlyMap<string, LiveBlock>;
  readonly completeRevision: SilanRevision | null;
  readonly observedRevision: number;
  readonly nextCursor: Cursor | null;
  readonly conflict: Pick<SilanRevisionConflictError, "expectedRevision" | "actualRevision"> | null;
  readonly deleted: boolean;
}

const emptySilanNote: SilanNoteState = {
  page: null,
  blocks: new Map(),
  completeRevision: null,
  observedRevision: 0,
  nextCursor: null,
  conflict: null,
  deleted: false,
};

const noteFamily = Atom.family((_key: string) =>
  Atom.make(emptySilanNote).pipe(Atom.setIdleTTL(5 * 60_000)),
);

export const silanNoteAtom = (environmentId: EnvironmentId, objectId: SilanWorkObjectId) =>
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

export function mergeSilanNotePage(
  state: SilanNoteState,
  request: SilanGetNoteInput,
  result: SilanGetNoteResult,
): SilanNoteState {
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

export function observeSilanNoteChange(state: SilanNoteState, change: Change): SilanNoteState {
  if (state.deleted || change.revision <= state.observedRevision) return state;
  if (change.lifecycle === null) {
    return { ...emptySilanNote, observedRevision: change.revision, deleted: true };
  }
  return { ...state, observedRevision: change.revision, nextCursor: null, conflict: null };
}

export function observeSilanNoteConflict(
  state: SilanNoteState,
  { expectedRevision, actualRevision }: NonNullable<SilanNoteState["conflict"]>,
): SilanNoteState {
  if (state.deleted || actualRevision < state.observedRevision) return state;
  return {
    ...state,
    observedRevision: actualRevision,
    nextCursor: actualRevision === state.observedRevision ? state.nextCursor : null,
    conflict: { expectedRevision, actualRevision },
  };
}

export function silanNoteRefreshInput(
  objectId: SilanWorkObjectId,
  state: SilanNoteState,
): SilanGetNoteInput {
  return {
    objectId,
    ...(state.completeRevision === null ? {} : { sinceRevision: state.completeRevision }),
  };
}

export type SilanNotesSaveStatus = "saved" | "dirty" | "saving" | "error" | "conflict" | "invalid";
export type SilanNoteLiveBlock = LiveBlock;
export { SilanNotesEditor, type SilanNotesEditorTransport } from "./silanNotesEditor.ts";
