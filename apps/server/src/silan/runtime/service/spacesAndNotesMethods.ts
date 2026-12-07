import { SilanWorkObjectId, type SilanSpaceId } from "@t3tools/contracts/silan/domain";
import {
  SilanNoteError,
  type SilanCreateNoteBlockInput,
  type SilanCreateNoteDatabaseInput,
  type SilanCreateNotePageInput,
  type SilanDeleteNoteBlocksInput,
  type SilanExportNoteMarkdownInput,
  type SilanFindNotePagesInput,
  type SilanImportNoteMarkdownInput,
  type SilanInsertNoteMediaInput,
  type SilanMoveNoteBlocksInput,
  type SilanMoveNotePageInput,
  type SilanMutateNotesResult,
  type SilanNoteActor,
  type SilanNoteMutationError,
  type SilanReplaceNoteMarkdownInput,
  type SilanSetNotePageLifecycleInput,
  type SilanUpdateNoteBlocksInput,
  type SilanUpdateNotePageInput,
  type SilanUpsertNoteDatabaseRowsInput,
} from "@t3tools/contracts/silan/notes";
import { SilanAccessDeniedError } from "@t3tools/contracts/silan/protocol";
import {
  SilanSpaceError,
  type SilanGetSpaceInput,
  type SilanListMountableProjectsInput,
  type SilanListSpacesInput,
  type SilanMutateSpaceInput,
  type SilanMutateSpaceMountInput,
  type SilanMutateSpaceResult,
} from "@t3tools/contracts/silan/spaces";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type * as SilanActionGate from "../../execution/SilanActionGate.ts";
import type { CurrentSpaceContext } from "../../context/SilanContext.ts";
import type { SilanJob } from "../../foundation/SilanOutbox.ts";
import type * as SilanStore from "../../foundation/SilanStore.ts";
import type { VerifiedConversationAttachment } from "../../workspace/SilanNotes.ts";
import type { NoteRun, SilanLiveEvent, SilanServiceContext } from "./shared.ts";

export function makeSpacesAndNotesMethods(ctx: SilanServiceContext) {
  const {
    store,
    notes,
    actions,
    spaces,
    experiences,
    digest,
    encoder,
    gate,
    publishLiveEvent,
    authorizeNoteRun,
    commitRunContextChange,
  } = ctx;

  const captureSpaceSource = (
    scope: SilanActionGate.SilanRunAuthority extends infer _
      ? Parameters<typeof experiences.captureMessage>[0]
      : never,
    messageId: Parameters<typeof experiences.captureMessage>[1],
    now: string,
  ) =>
    experiences
      .captureMessage(scope, messageId, now)
      .pipe(Effect.mapError(() => new SilanSpaceError({ reason: "sourceNotFound" })));

  const publishSpaceMutation = Effect.fn("SilanService.publishSpaceMutation")(function* ({
    result,
    replayed,
    sequence,
    boundConversationSequence,
  }: SilanStore.Committed<SilanMutateSpaceResult> & {
    readonly boundConversationSequence?: number;
  }) {
    if (!replayed) {
      const pending: Array<SilanLiveEvent> = [];
      if (sequence > 0) {
        pending.push({
          type: "spacesChanged",
          environmentId: result.receipt.environmentId,
          ownerScope: result.receipt.targetScope,
          sequence,
          spaceIds: [result.space.id],
        });
      }
      if (
        result.boundConversation !== undefined &&
        boundConversationSequence !== undefined &&
        boundConversationSequence > 0
      ) {
        pending.push({
          type: "conversationUpdated",
          environmentId: result.boundConversation.environmentId,
          ownerScope: result.boundConversation.ownerScope,
          sequence: boundConversationSequence,
          conversation: result.boundConversation,
        });
      }
      pending.sort((left, right) => left.sequence - right.sequence);
      for (const event of pending) {
        yield* publishLiveEvent(event);
      }
    }
    return result;
  });

  const listSpaces = Effect.fn("SilanService.listSpaces")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanListSpacesInput,
  ) {
    return yield* spaces.list(yield* actions.authorizeClient(caller), input);
  });

  const getSpace = Effect.fn("SilanService.getSpace")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanGetSpaceInput,
  ) {
    return yield* spaces.get(yield* actions.authorizeClient(caller), input);
  });

  const mutateSpace = Effect.fn("SilanService.mutateSpace")(
    (caller: SilanStore.SilanCaller, input: SilanMutateSpaceInput) =>
      spaces
        .mutate(actions.authorizeClient(caller), input, "client", captureSpaceSource)
        .pipe(Effect.flatMap(publishSpaceMutation)),
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const mutateRunSpace = Effect.fn("SilanService.mutateRunSpace")(
    (
      job: SilanJob,
      run: SilanActionGate.SilanRunAuthority & { readonly id: SilanJob["runId"] },
      input: Omit<SilanMutateSpaceInput, "conversationId">,
    ) =>
      commitRunContextChange(
        job,
        run,
        (authorize) =>
          spaces.mutate(
            authorize,
            { ...input, conversationId: run.conversationId },
            "silan",
            captureSpaceSource,
          ),
        ({ space }) => ({
          kind: "space",
          action: input.change.action,
          title: space.title,
          status: space.status,
        }),
      ).pipe(Effect.catchTags({ SqlError: Effect.die }), Effect.flatMap(publishSpaceMutation)),
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const listMountableProjects = Effect.fn("SilanService.listMountableProjects")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanListMountableProjectsInput,
  ) {
    return yield* spaces.listMountableProjects(yield* actions.authorizeClient(caller), input);
  });

  const mutateSpaceMount = Effect.fn("SilanService.mutateSpaceMount")(
    function* (caller: SilanStore.SilanCaller, input: SilanMutateSpaceMountInput) {
      const { result, replayed, sequence } = yield* spaces.mutateMount(
        actions.authorizeClient(caller),
        input,
      );
      if (!replayed && sequence > 0) {
        yield* publishLiveEvent({
          type: "spacesChanged",
          environmentId: result.receipt.environmentId,
          ownerScope: result.receipt.targetScope,
          sequence,
          spaceIds: [result.spaceId],
        });
      }
      return result;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const publishNotes = Effect.fn("SilanService.publishNotes")(function* ({
    result,
    replayed,
    sequence,
  }: SilanStore.Committed<SilanMutateNotesResult>) {
    if (!replayed) {
      yield* publishLiveEvent({
        type: "notesChanged",
        environmentId: result.receipt.environmentId,
        ownerScope: result.receipt.targetScope,
        sequence,
        changes: result.changes,
      });
    }
    return result;
  });

  const clientNotes =
    <Input>(
      write: (
        authorize: ReturnType<typeof actions.authorizeClient>,
        input: Input,
        actor: SilanNoteActor,
      ) => Effect.Effect<SilanStore.Committed<SilanMutateNotesResult>, SilanNoteMutationError>,
    ) =>
    (caller: SilanStore.SilanCaller, input: Input, actor: SilanNoteActor = "client") =>
      gate.withPermit(
        Effect.uninterruptible(
          write(actions.authorizeClient(caller), input, actor).pipe(Effect.flatMap(publishNotes)),
        ),
      );

  const commitRunNote = Effect.fn("SilanService.commitRunNote")(
    (
      job: SilanJob,
      run: NoteRun,
      tool: "createNote" | "appendToNote",
      objectId: SilanWorkObjectId,
      write: (
        authorize: ReturnType<typeof authorizeNoteRun>,
      ) => Effect.Effect<SilanStore.Committed<SilanMutateNotesResult>, SilanNoteMutationError>,
      title?: string,
    ) =>
      commitRunContextChange(job, run, write, ({ changes }) => ({
        kind: "note",
        tool,
        objectId: changes[0]!.objectId,
        revision: changes[0]!.revision,
        ...(title === undefined ? {} : { title }),
      })).pipe(
        Effect.catchTags({
          SqlError: () => Effect.fail(new SilanNoteError({ objectId, reason: "saveFailed" })),
        }),
        Effect.flatMap(publishNotes),
      ),
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const getRunSpace = Effect.fn("SilanService.getRunSpace")(function* (
    job: SilanJob,
    run: NoteRun,
    spaceId: SilanSpaceId,
  ) {
    const owner = yield* authorizeNoteRun(job, run);
    const found = yield* spaces.get(owner, { spaceId }).pipe(Effect.option);
    if (Option.isNone(found)) return undefined;
    const { space, mounts } = found.value;
    return {
      spaceId: space.id,
      revision: space.revision,
      title: space.title,
      goal: space.goal,
      status: space.status,
      progressSummary: space.progressSummary,
      blocker: space.blocker,
      nextStep: space.nextStep,
      mounts: mounts.map((mount) => ({
        mountId: mount.id,
        projectId: mount.projectId,
        label: mount.label,
        repoTitle: mount.repoTitle,
        ...(mount.workspaceRoot === null ? {} : { workspaceRoot: mount.workspaceRoot }),
        ...(mount.repoRoot == null ? {} : { repoRoot: mount.repoRoot }),
        ...(mount.currentBranch == null ? {} : { currentBranch: mount.currentBranch }),
        ...(mount.defaultBranch == null ? {} : { defaultBranch: mount.defaultBranch }),
        isDefault: mount.isDefault,
        status: mount.status,
      })),
    } satisfies CurrentSpaceContext;
  });

  const listRunMountableProjects = Effect.fn("SilanService.listRunMountableProjects")(function* (
    job: SilanJob,
    run: NoteRun,
  ) {
    const owner = yield* authorizeNoteRun(job, run);
    return yield* spaces.listMountableProjects(owner, {});
  });

  const findNotePages = Effect.fn("SilanService.findNotePages")(
    (caller: SilanStore.SilanCaller, input: SilanFindNotePagesInput) =>
      notes.findPages(actions.authorizeClient(caller), input),
  );
  const exportNoteMarkdown = Effect.fn("SilanService.exportNoteMarkdown")(
    (caller: SilanStore.SilanCaller, input: SilanExportNoteMarkdownInput) =>
      notes.exportMarkdown(actions.authorizeClient(caller), input),
  );
  const createNotePage = Effect.fn("SilanService.createNotePage")(clientNotes(notes.createPage));
  const createNoteBlock = Effect.fn("SilanService.createNoteBlock")(clientNotes(notes.createBlock));
  const importNoteMarkdown = Effect.fn("SilanService.importNoteMarkdown")(
    clientNotes(notes.importMarkdown),
  );
  const replaceNoteMarkdown = Effect.fn("SilanService.replaceNoteMarkdown")(
    clientNotes(notes.replaceMarkdown),
  );
  const updateNotePage = Effect.fn("SilanService.updateNotePage")(clientNotes(notes.updatePage));
  const insertNoteMedia = Effect.fn("SilanService.insertNoteMedia")(
    clientNotes((authorize, input: SilanInsertNoteMediaInput, actor) =>
      notes.insertMedia(authorize, input, actor),
    ),
  );
  const createNoteDatabase = Effect.fn("SilanService.createNoteDatabase")(
    clientNotes(notes.createDatabase),
  );
  const upsertNoteDatabaseRows = Effect.fn("SilanService.upsertNoteDatabaseRows")(
    clientNotes(notes.upsertDatabaseRows),
  );
  const moveNotePage = Effect.fn("SilanService.moveNotePage")(clientNotes(notes.movePage));
  const setNotePageLifecycle = Effect.fn("SilanService.setNotePageLifecycle")(
    clientNotes(notes.setPageLifecycle),
  );
  const updateNoteBlocks = Effect.fn("SilanService.updateNoteBlocks")(
    clientNotes(notes.updateBlocks),
  );
  const deleteNoteBlocks = Effect.fn("SilanService.deleteNoteBlocks")(
    clientNotes(notes.deleteBlocks),
  );
  const moveNoteBlocks = Effect.fn("SilanService.moveNoteBlocks")(clientNotes(notes.moveBlocks));

  const findRunNotePages = Effect.fn("SilanService.findRunNotePages")(function* (
    job: SilanJob,
    run: NoteRun,
    input: SilanFindNotePagesInput,
  ) {
    const owner = yield* authorizeNoteRun(job, run);
    const conversation = yield* store
      .readConversation(owner, run.conversationId)
      .pipe(Effect.mapError(() => new SilanAccessDeniedError({})));
    const scopedSpaceId =
      input.spaceId !== undefined ? input.spaceId : (conversation.spaceId ?? null);
    return yield* notes.findPages(Effect.succeed(owner), {
      ...input,
      spaceId: scopedSpaceId,
    });
  });
  const exportRunNoteMarkdown = Effect.fn("SilanService.exportRunNoteMarkdown")(
    (job: SilanJob, run: NoteRun, input: SilanExportNoteMarkdownInput) =>
      notes.exportMarkdown(authorizeNoteRun(job, run), input),
  );
  const createRunNote = Effect.fn("SilanService.createRunNote")(function* (
    job: SilanJob,
    run: NoteRun,
    input: Omit<SilanCreateNotePageInput, "objectId">,
  ) {
    const hash = yield* digest.digestHex(Digest.sha256, encoder.encode(input.commandId));
    const objectId = SilanWorkObjectId.make(`note_${hash}`);
    return yield* commitRunNote(
      job,
      run,
      "createNote",
      objectId,
      (authorize) =>
        Effect.gen(function* () {
          const owner = yield* authorize;
          const conversation = yield* store
            .readConversation(owner, run.conversationId)
            .pipe(Effect.mapError(() => new SilanAccessDeniedError({})));
          const spaceId =
            input.spaceId !== undefined ? input.spaceId : (conversation.spaceId ?? null);
          return yield* notes.createPage(
            Effect.succeed(owner),
            { ...input, objectId, spaceId },
            "silan",
          );
        }),
      input.title,
    );
  });
  const authorizeRunNoteWrite = Effect.fn("SilanService.authorizeRunNoteWrite")(function* (
    authorize: ReturnType<typeof authorizeNoteRun>,
    run: NoteRun,
    objectId: SilanWorkObjectId,
    namedPage: boolean,
  ) {
    const owner = yield* actions.authorizeNoteAppend(authorize, run, objectId, namedPage);
    if (!(yield* store.hasNoteReference(run, objectId))) {
      const conversation = yield* store
        .readConversation(owner, run.conversationId)
        .pipe(Effect.mapError(() => new SilanAccessDeniedError({})));
      const targetObj = yield* notes
        .readObject(owner, objectId)
        .pipe(Effect.orElseSucceed(() => undefined));
      if (targetObj && (targetObj.spaceId ?? null) !== (conversation.spaceId ?? null)) {
        return yield* new SilanAccessDeniedError({});
      }
    }
    return owner;
  });

  const appendRunNote = Effect.fn("SilanService.appendRunNote")(
    (
      job: SilanJob,
      run: NoteRun,
      input:
        | SilanCreateNoteBlockInput
        | SilanImportNoteMarkdownInput
        | SilanUpdateNotePageInput
        | SilanMoveNotePageInput
        | SilanSetNotePageLifecycleInput
        | SilanUpdateNoteBlocksInput
        | SilanDeleteNoteBlocksInput
        | SilanMoveNoteBlocksInput,
      namedPage: boolean,
    ) =>
      commitRunNote(job, run, "appendToNote", input.objectId, (authorize) => {
        const allowed = authorizeRunNoteWrite(authorize, run, input.objectId, namedPage);
        if ("markdown" in input) return notes.importMarkdown(allowed, input, "silan");
        if ("blocks" in input) return notes.updateBlocks(allowed, input, "silan");
        if ("blockIds" in input)
          return "parentBlockId" in input || "beforeBlockId" in input || "afterBlockId" in input
            ? notes.moveBlocks(allowed, input, "silan")
            : notes.deleteBlocks(allowed, input, "silan");
        if ("parentId" in input) return notes.movePage(allowed, input, "silan");
        if ("lifecycle" in input) return notes.setPageLifecycle(allowed, input, "silan");
        return "text" in input
          ? notes.createBlock(allowed, input, "silan")
          : notes.updatePage(allowed, input, "silan");
      }),
  );
  const replaceRunNote = Effect.fn("SilanService.replaceRunNote")(
    (job: SilanJob, run: NoteRun, input: SilanReplaceNoteMarkdownInput, namedPage: boolean) =>
      commitRunNote(job, run, "appendToNote", input.objectId, (authorize) =>
        notes.replaceMarkdown(
          authorizeRunNoteWrite(authorize, run, input.objectId, namedPage),
          input,
          "silan",
        ),
      ),
  );
  const insertRunNoteMedia = Effect.fn("SilanService.insertRunNoteMedia")(
    (
      job: SilanJob,
      run: NoteRun,
      input: SilanInsertNoteMediaInput,
      namedPage: boolean,
      resolvedAttachment?: VerifiedConversationAttachment,
    ) =>
      commitRunNote(job, run, "appendToNote", input.objectId, (authorize) =>
        notes.insertMedia(
          authorizeRunNoteWrite(authorize, run, input.objectId, namedPage),
          input,
          "silan",
          resolvedAttachment,
        ),
      ),
  );
  const createRunNoteDatabase = Effect.fn("SilanService.createRunNoteDatabase")(function* (
    job: SilanJob,
    run: NoteRun,
    input: Omit<SilanCreateNoteDatabaseInput, "objectId">,
    namedHostPage: boolean,
  ) {
    const hash = yield* digest.digestHex(Digest.sha256, encoder.encode(input.commandId));
    const objectId = SilanWorkObjectId.make(`note_${hash}`);
    return yield* commitRunNote(
      job,
      run,
      "createNote",
      objectId,
      (authorize) =>
        Effect.gen(function* () {
          const owner =
            input.inlineInObjectId !== undefined
              ? yield* authorizeRunNoteWrite(authorize, run, input.inlineInObjectId, namedHostPage)
              : yield* authorize;
          const conversation = yield* store
            .readConversation(owner, run.conversationId)
            .pipe(Effect.mapError(() => new SilanAccessDeniedError({})));
          if (input.parentNoteId !== undefined) {
            const parentObj = yield* notes
              .readObject(owner, input.parentNoteId)
              .pipe(Effect.orElseSucceed(() => undefined));
            if (parentObj && (parentObj.spaceId ?? null) !== (conversation.spaceId ?? null)) {
              return yield* new SilanAccessDeniedError({});
            }
          }
          const spaceId =
            input.inlineInObjectId !== undefined || input.parentNoteId !== undefined
              ? input.spaceId
              : input.spaceId !== undefined
                ? input.spaceId
                : (conversation.spaceId ?? null);
          return yield* notes.createDatabase(
            Effect.succeed(owner),
            { ...input, objectId, ...(spaceId === undefined ? {} : { spaceId }) },
            "silan",
          );
        }),
      input.title,
    );
  });
  const upsertRunNoteDatabaseRows = Effect.fn("SilanService.upsertRunNoteDatabaseRows")(
    (job: SilanJob, run: NoteRun, input: SilanUpsertNoteDatabaseRowsInput, namedPage: boolean) =>
      commitRunNote(job, run, "appendToNote", input.databaseObjectId, (authorize) =>
        notes.upsertDatabaseRows(
          authorizeRunNoteWrite(authorize, run, input.databaseObjectId, namedPage),
          input,
          "silan",
        ),
      ),
  );
  const mutateNotes = Effect.fn("SilanService.mutateNotes")(clientNotes(notes.mutate));

  return {
    listSpaces,
    getSpace,
    mutateSpace,
    mutateRunSpace,
    listMountableProjects,
    mutateSpaceMount,
    getRunSpace,
    listRunMountableProjects,
    listNotes: notes.list,
    getNote: notes.get,
    listNoteBacklinks: notes.listBacklinks,
    listNoteHistory: notes.listHistory,
    getNoteHistory: notes.getHistory,
    findNotePages,
    exportNoteMarkdown,
    createNotePage,
    createNoteBlock,
    importNoteMarkdown,
    replaceNoteMarkdown,
    updateNotePage,
    insertNoteMedia,
    createNoteDatabase,
    upsertNoteDatabaseRows,
    moveNotePage,
    setNotePageLifecycle,
    updateNoteBlocks,
    deleteNoteBlocks,
    moveNoteBlocks,
    findRunNotePages,
    exportRunNoteMarkdown,
    createRunNote,
    appendRunNote,
    replaceRunNote,
    insertRunNoteMedia,
    createRunNoteDatabase,
    upsertRunNoteDatabaseRows,
    mutateNotes,
  };
}
