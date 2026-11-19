import {
  AliceMcpError,
  type AliceConfigureMcpError,
  type AliceConfigureMcpInput,
  type AliceConfigureMcpResult,
} from "@t3tools/contracts/alice/mcp";
import type { AliceModelToolCall } from "@t3tools/contracts/alice/protocol";
import { AliceMcp } from "../execution/AliceMcp.ts";
import type {
  AliceCancelWorkInput,
  AliceDecideWorkInput,
  AliceDecideWorkResult,
  AliceListWorkInput,
  AliceReadWorkFile,
  AliceReadWorkFileResult,
  AliceRecordWorkJudgement,
  AliceWorkAttemptInput,
  AliceWorkResultTarget,
  AliceStartWorkInput,
  AliceWork,
  AliceWorkId,
  AliceWorkProposal,
  AliceWorkRpcError,
} from "@t3tools/contracts/alice/work";
import { AliceWorkPolicy } from "../execution/AliceWorkPolicy.ts";
import type { AliceWorkAction } from "@t3tools/contracts/alice/delegation";
import { AliceDelegationService } from "../execution/AliceDelegationService.ts";
import { AliceWorkError } from "@t3tools/contracts/alice/work";
import type { CommandId } from "@t3tools/contracts";
import { AliceWorkObjectId } from "@t3tools/contracts/alice/domain";
import {
  AliceNoteError,
  type AliceCreateNoteBlockInput,
  type AliceCreateNotePageInput,
  type AliceExportNoteMarkdownInput,
  type AliceFindNotePagesInput,
  type AliceImportNoteMarkdownInput,
  type AliceMutateNotesInput,
  type AliceMutateNotesResult,
  type AliceNoteActor,
  type AliceNoteMutationError,
  type AliceNoteReadError,
  type AliceFindNotePagesResult,
  type AliceExportNoteMarkdownResult,
} from "@t3tools/contracts/alice/notes";
import {
  AliceAccessDeniedError,
  type AliceInspectMemoryInput,
  type AliceInspectMemoryResult,
  type AliceListMemoriesInput,
  type AliceListMemoriesResult,
  type AliceMemoryError,
  type AliceListMattersInput,
  type AliceListMattersResult,
  type AliceMatterMutationError,
  type AliceMutateMatterInput,
  type AliceMutateMatterResult,
  type AliceMemoryMutationError,
  type AliceMutateMemoryInput,
  type AliceMutateMemoryResult,
  type AliceListUnderstandingInput,
  type AliceListUnderstandingResult,
  type AliceMutateUnderstandingInput,
  type AliceMutateUnderstandingResult,
  type AliceUnderstandingMutationError,
  type AliceStopRunInput,
  type AliceStopRunResult,
  type AliceSetConversationTitleInput,
  type AliceSetConversationTitleResult,
  type AliceRunRequest,
  type AliceReadError,
  type AliceRunEvent,
  type AliceRunActivity,
  type AliceMemoryChange,
  type AliceSubscribeRunsInput,
  type AliceAppendUserMessageInput,
  type AliceAppendUserMessageResult,
  type AliceCreateConversationInput,
  type AliceForkConversationInput,
  type AliceCreateConversationResult,
  type AliceGetConversationInput,
  type AliceListMessagesInput,
  type AliceMutationError,
  type AliceStreamEvent,
  type AliceSubscribeInput,
  type AliceRunProjection,
} from "@t3tools/contracts/alice/protocol";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Digest from "effect/crypto/Digest";
import * as Option from "effect/Option";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Result from "effect/Result";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import type * as SqlError from "effect/sql/SqlError";

import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { AliceMatters } from "../memory/AliceMatters.ts";
import { AliceMemoryIndex } from "../memory/AliceMemoryIndex.ts";
import { AliceMemoryStore } from "../memory/AliceMemory.ts";
import { AliceUnderstandingStore } from "../memory/AliceUnderstanding.ts";
import { AliceOutbox, WORKING_RULE_JOB_PREFIX } from "../foundation/AliceOutbox.ts";
import * as ServerConfig from "../../config.ts";
import { AliceRunStore, type AliceMaterial } from "../foundation/AliceRunStore.ts";
import { AliceModelDriver } from "../model/AliceModelDriver.ts";
import { snapshotWorkspaceFile } from "./AliceTools.ts";
import * as AliceActionGate from "../execution/AliceActionGate.ts";
import * as AliceRunControl from "./AliceRunControl.ts";
import type { AliceJob } from "../foundation/AliceOutbox.ts";
import * as AliceStore from "../foundation/AliceStore.ts";

import * as AliceNotes from "../workspace/AliceNotes.ts";

const REPLAY_BUFFER_CAPACITY = 256;
type RunMemoryChange = Extract<AliceMemoryChange, { kind: string }>;
type RunMemoryInput = Omit<AliceMutateMemoryInput, "conversationId" | "change"> & {
  readonly change: RunMemoryChange;
};

type NoteRun = AliceActionGate.AliceRunAuthority & { readonly id: AliceJob["runId"] };
type NoteRunRead<Input, A> = (
  job: AliceJob,
  run: NoteRun,
  input: Input,
) => Effect.Effect<A, AliceNoteReadError>;

type NoteOperation<Input> = (
  caller: AliceStore.AliceCaller,
  input: Input,
) => Effect.Effect<AliceMutateNotesResult, AliceNoteMutationError>;

export class AliceService extends Context.Service<
  AliceService,
  Pick<
    AliceStore.AliceStore["Service"],
    "getConversation" | "listConversations" | "listMessages"
  > & {
    readonly recoverWork: Effect.Effect<void, SqlError.SqlError>;
    readonly listWork: (
      caller: AliceStore.AliceCaller,
      input: AliceListWorkInput,
    ) => Effect.Effect<{ readonly works: ReadonlyArray<AliceWork> }, AliceWorkRpcError>;
    readonly approveWork: (
      caller: AliceStore.AliceCaller,
      input: AliceDecideWorkInput,
    ) => Effect.Effect<AliceDecideWorkResult, AliceWorkRpcError>;
    readonly revokeWork: (
      caller: AliceStore.AliceCaller,
      input: AliceDecideWorkInput,
    ) => Effect.Effect<AliceDecideWorkResult, AliceWorkRpcError>;
    readonly startWork: (
      caller: AliceStore.AliceCaller,
      input: AliceStartWorkInput,
    ) => Effect.Effect<AliceDecideWorkResult, AliceWorkRpcError>;
    readonly cancelWork: (
      caller: AliceStore.AliceCaller,
      input: AliceCancelWorkInput,
    ) => Effect.Effect<AliceDecideWorkResult, AliceWorkRpcError>;
    readonly acceptWork: (
      caller: AliceStore.AliceCaller,
      input: AliceWorkAttemptInput,
    ) => Effect.Effect<AliceDecideWorkResult, AliceWorkRpcError>;
    readonly rejectWork: (
      caller: AliceStore.AliceCaller,
      input: AliceWorkAttemptInput,
    ) => Effect.Effect<AliceDecideWorkResult, AliceWorkRpcError>;
    readonly verifyRunWork: (
      job: AliceJob,
      run: NoteRun,
      commandId: CommandId,
      input: AliceWorkResultTarget,
    ) => Effect.Effect<AliceDecideWorkResult, AliceWorkRpcError>;
    readonly readRunWorkFile: (
      job: AliceJob,
      run: NoteRun,
      input: AliceReadWorkFile,
    ) => Effect.Effect<AliceReadWorkFileResult, AliceWorkRpcError>;
    readonly recordRunWorkJudgement: (
      job: AliceJob,
      run: NoteRun,
      commandId: CommandId,
      input: AliceRecordWorkJudgement,
    ) => Effect.Effect<AliceDecideWorkResult, AliceWorkRpcError>;
    readonly startRunWork: (
      job: AliceJob,
      run: NoteRun,
      commandId: CommandId,
      input: Omit<AliceStartWorkInput, "conversationId" | "commandId">,
    ) => Effect.Effect<AliceDecideWorkResult, AliceWorkRpcError>;
    readonly checkRunWork: (
      job: AliceJob,
      run: NoteRun,
      workId?: AliceWorkId,
    ) => Effect.Effect<ReadonlyArray<AliceWork>, AliceWorkRpcError>;
    readonly cancelRunWork: (
      job: AliceJob,
      run: NoteRun,
      commandId: CommandId,
      input: Pick<AliceCancelWorkInput, "workId" | "expectedRevision" | "attempt">,
    ) => Effect.Effect<AliceDecideWorkResult, AliceWorkRpcError>;
    readonly proposeRunWork: (
      job: AliceJob,
      run: NoteRun,
      commandId: CommandId,
      input: AliceWorkProposal,
    ) => Effect.Effect<AliceDecideWorkResult, AliceWorkRpcError>;
    readonly listNotes: AliceNotes.AliceNotes["Service"]["list"];
    readonly getNote: AliceNotes.AliceNotes["Service"]["get"];
    readonly listNoteHistory: AliceNotes.AliceNotes["Service"]["listHistory"];
    readonly getNoteHistory: AliceNotes.AliceNotes["Service"]["getHistory"];
    readonly findNotePages: (
      caller: AliceStore.AliceCaller,
      input: AliceFindNotePagesInput,
    ) => ReturnType<AliceNotes.AliceNotes["Service"]["findPages"]>;
    readonly exportNoteMarkdown: (
      caller: AliceStore.AliceCaller,
      input: AliceExportNoteMarkdownInput,
    ) => ReturnType<AliceNotes.AliceNotes["Service"]["exportMarkdown"]>;
    readonly createNotePage: NoteOperation<AliceCreateNotePageInput>;
    readonly createNoteBlock: NoteOperation<AliceCreateNoteBlockInput>;
    readonly importNoteMarkdown: NoteOperation<AliceImportNoteMarkdownInput>;
    readonly findRunNotePages: NoteRunRead<AliceFindNotePagesInput, AliceFindNotePagesResult>;
    readonly exportRunNoteMarkdown: NoteRunRead<
      AliceExportNoteMarkdownInput,
      AliceExportNoteMarkdownResult
    >;
    readonly createRunNote: (
      job: AliceJob,
      run: NoteRun,
      input: Omit<AliceCreateNotePageInput, "objectId">,
    ) => Effect.Effect<AliceMutateNotesResult, AliceNoteMutationError>;
    readonly appendRunNote: (
      job: AliceJob,
      run: NoteRun,
      input: AliceCreateNoteBlockInput | AliceImportNoteMarkdownInput,
      namedPage: boolean,
    ) => Effect.Effect<AliceMutateNotesResult, AliceNoteMutationError>;
    readonly mutateNotes: (
      caller: AliceStore.AliceCaller,
      input: AliceMutateNotesInput,
      actor?: AliceNoteActor,
    ) => Effect.Effect<AliceMutateNotesResult, AliceNoteMutationError>;
    readonly mcpAvailable?: true;
    readonly configureMcp: (
      caller: AliceStore.AliceCaller,
      input: AliceConfigureMcpInput,
    ) => Effect.Effect<AliceConfigureMcpResult, AliceConfigureMcpError>;
    readonly runMcpTools: (
      job: AliceJob,
      run: NoteRun,
    ) => ReturnType<AliceMcp["Service"]["available"]>;
    readonly proposeRunMcpWrite: (
      job: AliceJob,
      run: NoteRun,
      commandId: CommandId,
      input: {
        readonly server: string;
        readonly tool: string;
        readonly goal: string;
        readonly arguments: AliceModelToolCall["arguments"];
        readonly askUser: boolean;
        readonly approvalReason?: string;
        readonly actions?: ReadonlyArray<AliceWorkAction>;
      },
    ) => Effect.Effect<AliceDecideWorkResult, AliceWorkRpcError | AliceMcpError>;
    readonly invokeRunMcp: (
      job: AliceJob,
      run: NoteRun,
      call: AliceModelToolCall,
      category: "read" | "write",
      beforeWrite: Effect.Effect<void, SqlError.SqlError | AliceAccessDeniedError>,
    ) => ReturnType<AliceMcp["Service"]["invoke"]>;
    readonly forkConversation: (
      caller: AliceStore.AliceCaller,
      input: AliceForkConversationInput,
    ) => Effect.Effect<AliceCreateConversationResult, AliceMutationError>;
    readonly createConversation: (
      caller: AliceStore.AliceCaller,
      input: AliceCreateConversationInput,
    ) => Effect.Effect<AliceCreateConversationResult, AliceMutationError>;
    readonly appendUserMessage: (
      caller: AliceStore.AliceCaller,
      input: AliceAppendUserMessageInput,
    ) => Effect.Effect<AliceAppendUserMessageResult, AliceMutationError>;
    readonly stopRun: (
      caller: AliceStore.AliceCaller,
      input: AliceStopRunInput,
    ) => Effect.Effect<AliceStopRunResult, AliceMutationError>;
    readonly setConversationTitle: (
      caller: AliceStore.AliceCaller,
      input: AliceSetConversationTitleInput,
    ) => Effect.Effect<AliceSetConversationTitleResult, AliceMutationError>;
    readonly setRunConversationTitle: (
      job: AliceJob,
      run: AliceActionGate.AliceRunAuthority & { readonly id: AliceJob["runId"] },
      input: Omit<AliceSetConversationTitleInput, "conversationId">,
    ) => Effect.Effect<AliceSetConversationTitleResult, AliceMutationError>;
    readonly listMemories: (
      caller: AliceStore.AliceCaller,
      input: AliceListMemoriesInput,
    ) => Effect.Effect<AliceListMemoriesResult, AliceAccessDeniedError>;
    readonly listMatters: (
      caller: AliceStore.AliceCaller,
      input: AliceListMattersInput,
    ) => Effect.Effect<AliceListMattersResult, AliceAccessDeniedError>;
    readonly mutateMatter: (
      caller: AliceStore.AliceCaller,
      input: AliceMutateMatterInput,
    ) => Effect.Effect<AliceMutateMatterResult, AliceMatterMutationError>;
    readonly mutateRunMatter: (
      job: AliceJob,
      run: AliceActionGate.AliceRunAuthority & { readonly id: AliceJob["runId"] },
      input: Omit<AliceMutateMatterInput, "conversationId">,
    ) => Effect.Effect<AliceMutateMatterResult, AliceMatterMutationError>;
    readonly inspectMemory: (
      caller: AliceStore.AliceCaller,
      input: AliceInspectMemoryInput,
    ) => Effect.Effect<AliceInspectMemoryResult, AliceAccessDeniedError | AliceMemoryError>;
    readonly mutateMemory: (
      caller: AliceStore.AliceCaller,
      input: AliceMutateMemoryInput,
    ) => Effect.Effect<AliceMutateMemoryResult, AliceMemoryMutationError>;
    readonly mutateRunMemory: (
      job: AliceJob,
      run: AliceActionGate.AliceRunAuthority & { readonly id: AliceJob["runId"] },
      input: RunMemoryInput,
    ) => Effect.Effect<AliceMutateMemoryResult, AliceMemoryMutationError>;
    readonly listUnderstanding: (
      caller: AliceStore.AliceCaller,
      input: AliceListUnderstandingInput,
    ) => Effect.Effect<AliceListUnderstandingResult, AliceReadError>;
    readonly mutateUnderstanding: (
      caller: AliceStore.AliceCaller,
      input: AliceMutateUnderstandingInput,
    ) => Effect.Effect<AliceMutateUnderstandingResult, AliceUnderstandingMutationError>;
    readonly mutateRunUnderstanding: (
      job: AliceJob,
      run: AliceActionGate.AliceRunAuthority & Pick<AliceRunProjection, "id" | "inputMessageId">,
      input: Omit<AliceMutateUnderstandingInput, "conversationId">,
    ) => Effect.Effect<AliceMutateUnderstandingResult, AliceUnderstandingMutationError>;
    readonly mergeRunWorkingRule: (
      job: AliceJob,
      run: AliceActionGate.AliceRunAuthority & Pick<AliceRunProjection, "id">,
    ) => Effect.Effect<void>;
    readonly modelConfigured: Effect.Effect<boolean>;
    readonly subscribeRuns: (
      caller: AliceStore.AliceCaller,
      input: AliceSubscribeRunsInput,
    ) => Stream.Stream<AliceRunEvent, AliceReadError>;
    readonly subscribe: (
      caller: AliceStore.AliceCaller,
      input?: AliceSubscribeInput,
    ) => Stream.Stream<AliceStreamEvent, AliceAccessDeniedError>;
  }
>()("t3/alice/runtime/AliceService") {}

type AliceLiveEvent = Exclude<AliceStreamEvent, { readonly type: "snapshot" }>;

const make = Effect.gen(function* () {
  const store = yield* AliceStore.AliceStore;
  const notes = yield* AliceNotes.AliceNotes;
  const work = yield* AliceWorkPolicy;
  const mcp = Option.getOrUndefined(yield* Effect.serviceOption(AliceMcp));
  const mcpUnavailable = Effect.fail(new AliceMcpError({ reason: "unavailable" }));
  const delegation = Option.getOrUndefined(yield* Effect.serviceOption(AliceDelegationService));
  const unavailable = Effect.fail(new AliceWorkError({ reason: "providerUnavailable" }));
  const runs = yield* AliceRunStore;
  const outbox = yield* AliceOutbox;
  const actions = yield* AliceActionGate.AliceActionGate;
  const control = yield* AliceRunControl.AliceRunControl;
  const model = yield* AliceModelDriver;
  const matters = yield* AliceMatters;
  const memory = yield* AliceMemoryStore;
  const memoryIndex = yield* AliceMemoryIndex;
  const understanding = yield* AliceUnderstandingStore;
  const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig.ServerConfig));
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const encoder = new TextEncoder();
  const prepareRun = Effect.fn("AliceService.prepareRun")(function* (
    request: AliceRunRequest,
    references: ReadonlyArray<AliceMaterial>,
  ) {
    const files = yield* Effect.forEach(request.workspaceFiles ?? [], (grant) =>
      snapshotWorkspaceFile(grant, config),
    );
    const snapshots = yield* Effect.forEach([...request.materials, ...files], (snapshot) =>
      Effect.gen(function* () {
        return {
          ...snapshot,
          revision: 1 as const,
          materialId: yield* random.uuidV4(),
          digest: yield* digest.digestHex(Digest.sha256, encoder.encode(snapshot.text)),
        };
      }),
    );
    return [...snapshots, ...references];
  });
  // The store binds this service instance to one environment and its single owner scope.
  const events = yield* Effect.acquireRelease(
    PubSub.sliding<AliceLiveEvent>(REPLAY_BUFFER_CAPACITY),
    PubSub.shutdown,
  );
  const gate = yield* Semaphore.make(1);
  const replayBuffer: Array<AliceLiveEvent> = [];

  const publishLiveEvent = Effect.fn("AliceService.publishLiveEvent")(function* (
    event: AliceLiveEvent,
  ) {
    replayBuffer.push(event);
    if (replayBuffer.length > REPLAY_BUFFER_CAPACITY) {
      replayBuffer.shift();
    }
    yield* PubSub.publish<AliceLiveEvent>(events, event);
  });

  const forkConversation = Effect.fn("AliceService.forkConversation")(
    function* (caller: AliceStore.AliceCaller, input: AliceForkConversationInput) {
      const { result, replayed, sequence } = yield* store.forkConversation(
        caller,
        input,
        memoryIndex.copyForkUnderstanding,
      );
      if (!replayed) {
        yield* publishLiveEvent({
          type: "conversationCreated",
          environmentId: result.conversation.environmentId,
          ownerScope: result.conversation.ownerScope,
          sequence,
          conversation: result.conversation,
        });
      }
      return result;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const createConversation = Effect.fn("AliceService.createConversation")(
    function* (caller: AliceStore.AliceCaller, input: AliceCreateConversationInput) {
      const { result, replayed, sequence } = yield* store.createConversation(
        caller,
        input,
        prepareRun,
        notes.pinReference,
      );
      if (!replayed) {
        yield* publishLiveEvent({
          type: "conversationCreated",
          environmentId: result.conversation.environmentId,
          ownerScope: result.conversation.ownerScope,
          sequence,
          conversation: result.conversation,
          ...(result.message ? { message: result.message } : {}),
        });
      }
      if (!replayed && result.runId) {
        yield* runs.publish(result.conversation.id);
        yield* outbox.wake("foreground");
      }
      return result;
    },
    // Keep commit and publication ordered even if the originating socket disconnects.
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const appendUserMessage = Effect.fn("AliceService.appendUserMessage")(
    function* (caller: AliceStore.AliceCaller, input: AliceAppendUserMessageInput) {
      const { result, replayed, sequence } = yield* store.appendUserMessage(
        caller,
        input,
        prepareRun,
        notes.pinReference,
        (commit) => control.synchronizeAppend(input.conversationId, commit),
      );
      if (!replayed) {
        yield* publishLiveEvent({
          ...("continueFromRunId" in input
            ? { type: "conversationUpdated" as const }
            : { type: "messageAppended" as const, message: result.message }),
          environmentId: result.conversation.environmentId,
          ownerScope: result.conversation.ownerScope,
          sequence,
          conversation: result.conversation,
        });
      }
      if (!replayed && result.runId) {
        yield* runs.publish(result.conversation.id);
        yield* outbox.wake("foreground");
      }
      return result;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const writeTitle = Effect.fn("AliceService.writeTitle")(
    function* (
      authorize: ReturnType<typeof control.fenceRunning>,
      input: AliceSetConversationTitleInput,
      job?: AliceJob,
    ) {
      const { result, replayed, sequence } = yield* outbox
        .transaction(
          Effect.gen(function* () {
            const owner = yield* authorize;
            const committed = yield* store.setConversationTitle(
              owner,
              input,
              job ? "alice" : "client",
            );
            const { title } = committed.result.conversation;
            if (job && !committed.replayed && title !== null) {
              if (!(yield* runs.recordActivity(job.runId, job.lease, { kind: "title", title }))) {
                return yield* new AliceAccessDeniedError({});
              }
            }
            return committed;
          }),
        )
        .pipe(Effect.catchTags({ SqlError: Effect.die }));
      if (!replayed) {
        if (job) yield* runs.publish(input.conversationId);
        const { conversation } = result;
        yield* publishLiveEvent({
          type: "conversationUpdated",
          environmentId: conversation.environmentId,
          ownerScope: conversation.ownerScope,
          sequence,
          conversation,
        });
      }
      return result;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const setConversationTitle = Effect.fn("AliceService.setConversationTitle")(
    (caller: AliceStore.AliceCaller, input: AliceSetConversationTitleInput) =>
      writeTitle(actions.authorizeClient(caller), input),
  );

  const setRunConversationTitle = Effect.fn("AliceService.setRunConversationTitle")(function* (
    job: AliceJob,
    run: AliceActionGate.AliceRunAuthority & { readonly id: AliceJob["runId"] },
    input: Omit<AliceSetConversationTitleInput, "conversationId">,
  ) {
    return yield* writeTitle(
      control.fenceRunning(job, run),
      {
        ...input,
        conversationId: run.conversationId,
      },
      job,
    );
  });

  const listUnderstanding = Effect.fn("AliceService.listUnderstanding")(function* (
    caller: AliceStore.AliceCaller,
    input: AliceListUnderstandingInput,
  ) {
    const owner = yield* store.resolveOwnerPrincipal(caller);
    return yield* understanding.list(owner, input);
  });

  const listMemories = Effect.fn("AliceService.listMemories")(function* (
    caller: AliceStore.AliceCaller,
    input: AliceListMemoriesInput,
  ) {
    return yield* memory.list(yield* actions.authorizeClient(caller), input);
  });

  const inspectMemory = Effect.fn("AliceService.inspectMemory")(function* (
    caller: AliceStore.AliceCaller,
    input: AliceInspectMemoryInput,
  ) {
    return yield* memory.inspect(yield* actions.authorizeClient(caller), input);
  });

  const publishContextChange = Effect.fn("AliceService.publishContextChange")(function* <
    A extends Pick<AliceMutateMemoryResult, "receipt">,
  >(
    type: "understandingChanged" | "memoryChanged" | "matterChanged",
    { result, sequence }: AliceStore.Committed<A>,
  ) {
    if (sequence > 0) {
      yield* publishLiveEvent({
        type,
        environmentId: result.receipt.environmentId,
        ownerScope: result.receipt.targetScope,
        sequence,
      });
    }
    return result;
  });

  const commitRunContextChange = Effect.fn("AliceService.commitRunContextChange")(
    <C extends AliceStore.Committed<Pick<AliceMutateMemoryResult, "scopeContextEpoch">>, E>(
      job: AliceJob,
      run: AliceActionGate.AliceRunAuthority & { readonly id: AliceJob["runId"] },
      mutate: (
        authorize: Effect.Effect<AliceStore.AliceOwner, AliceAccessDeniedError>,
      ) => Effect.Effect<C, E>,
      activity: (result: C["result"]) => AliceRunActivity,
    ) =>
      outbox
        .transaction(
          Effect.gen(function* () {
            const committed = yield* mutate(
              control.fenceRunning(job, run).pipe(Effect.catchTags({ SqlError: Effect.die })),
            );
            const epoch = committed.result.scopeContextEpoch;
            if (
              committed.sequence > 0 &&
              epoch !== run.epoch &&
              !(yield* runs.advanceContextEpoch(run, job.lease, epoch))
            ) {
              return yield* new AliceAccessDeniedError({});
            }
            if (
              committed.sequence > 0 &&
              !(yield* runs.recordActivity(run.id, job.lease, activity(committed.result)))
            ) {
              return yield* new AliceAccessDeniedError({});
            }
            return committed;
          }),
        )
        .pipe(
          Effect.tap(({ sequence }) =>
            sequence > 0 ? runs.publish(run.conversationId) : Effect.void,
          ),
        ),
  );

  const listMatters = Effect.fn("AliceService.listMatters")(function* (
    caller: AliceStore.AliceCaller,
    input: AliceListMattersInput,
  ) {
    return yield* matters.list(yield* actions.authorizeClient(caller), input);
  });

  const mutateMatter = Effect.fn("AliceService.mutateMatter")(
    (caller: AliceStore.AliceCaller, input: AliceMutateMatterInput) =>
      matters
        .mutate(actions.authorizeClient(caller), input, "client")
        .pipe(Effect.flatMap((committed) => publishContextChange("matterChanged", committed))),
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const mutateRunMatter = Effect.fn("AliceService.mutateRunMatter")(
    (
      job: AliceJob,
      run: AliceActionGate.AliceRunAuthority & { readonly id: AliceJob["runId"] },
      input: Omit<AliceMutateMatterInput, "conversationId">,
    ) =>
      commitRunContextChange(
        job,
        run,
        (authorize) =>
          matters.mutate(authorize, { ...input, conversationId: run.conversationId }, "alice"),
        ({ matter }) => ({
          kind: "matter",
          action: input.change.action,
          title: matter.title,
          status: matter.status,
        }),
      ).pipe(
        Effect.catchTags({ SqlError: Effect.die }),
        Effect.flatMap((committed) => publishContextChange("matterChanged", committed)),
      ),
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const mutateMemory = Effect.fn("AliceService.mutateMemory")(
    (caller: AliceStore.AliceCaller, input: AliceMutateMemoryInput) =>
      memory
        .mutate(actions.authorizeClient(caller), input, "client")
        .pipe(Effect.flatMap((committed) => publishContextChange("memoryChanged", committed))),
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const mutateRunMemory = Effect.fn("AliceService.mutateRunMemory")(
    (
      job: AliceJob,
      run: AliceActionGate.AliceRunAuthority & { readonly id: AliceJob["runId"] },
      input: RunMemoryInput,
    ) =>
      commitRunContextChange(
        job,
        run,
        (authorize) =>
          memory.mutate(authorize, { ...input, conversationId: run.conversationId }, "alice"),
        () => ({ kind: "memory", action: input.change.action, memoryKind: input.change.kind }),
      ).pipe(
        Effect.catchTags({ SqlError: Effect.die }),
        Effect.flatMap((committed) => publishContextChange("memoryChanged", committed)),
      ),
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const mutateUnderstanding = Effect.fn("AliceService.mutateUnderstanding")(
    (caller: AliceStore.AliceCaller, input: AliceMutateUnderstandingInput) =>
      understanding
        .mutate(actions.authorizeClient(caller), input, "client")
        .pipe(
          Effect.flatMap((committed) => publishContextChange("understandingChanged", committed)),
        ),
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const mutateRunUnderstanding = Effect.fn("AliceService.mutateRunUnderstanding")(
    (
      job: AliceJob,
      run: AliceActionGate.AliceRunAuthority & Pick<AliceRunProjection, "id" | "inputMessageId">,
      input: Omit<AliceMutateUnderstandingInput, "conversationId">,
    ) =>
      commitRunContextChange(
        job,
        run,
        (authorize) =>
          understanding
            .mutate(
              authorize,
              { ...input, conversationId: run.conversationId },
              "alice",
              run.inputMessageId,
            )
            .pipe(
              Effect.tap(({ result, replayed }) =>
                !replayed &&
                input.change.action === "proposeRule" &&
                input.change.origin === "aliceInferred"
                  ? outbox.enqueue(
                      "summary",
                      WORKING_RULE_JOB_PREFIX + result.understanding.id,
                      run.id,
                    )
                  : Effect.void,
              ),
            ),
        () => ({ kind: "understanding", action: input.change.action }),
      ).pipe(
        Effect.catchTags({ SqlError: Effect.die }),
        Effect.flatMap((committed) => publishContextChange("understandingChanged", committed)),
        Effect.tap(() =>
          input.change.action === "proposeRule" && input.change.origin === "aliceInferred"
            ? outbox.wake("summary")
            : Effect.void,
        ),
      ),
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const mergeRunWorkingRule = Effect.fn("AliceService.mergeRunWorkingRule")(
    function* (
      job: AliceJob,
      run: AliceActionGate.AliceRunAuthority & Pick<AliceRunProjection, "id">,
    ) {
      const event = yield* outbox
        .transaction(
          Effect.gen(function* () {
            const authorized = yield* Effect.result(control.fence(job, run));
            if (Result.isFailure(authorized)) {
              if (authorized.failure._tag === "SqlError") return yield* authorized.failure;
              yield* outbox.finish(job);
              return;
            }
            const owner = authorized.success;
            const now = DateTime.formatIso(yield* DateTime.now);
            const changed = yield* understanding.mergeWorkingRule(
              owner,
              run,
              job.key.slice(WORKING_RULE_JOB_PREFIX.length),
            );
            yield* outbox.finish(job);
            if (!changed) return;
            return {
              type: "understandingChanged" as const,
              environmentId: owner.environmentId,
              ownerScope: owner.ownerScope,
              sequence: yield* store.nextScopeEventSequence(owner, now),
            };
          }),
        )
        .pipe(Effect.orDie);
      if (event) yield* publishLiveEvent(event);
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const openSubscription = Effect.fn("AliceService.subscribe")(function* (
    caller: AliceStore.AliceCaller,
    input: AliceSubscribeInput = {},
  ) {
    return yield* gate.withPermit(
      Effect.gen(function* () {
        const { environmentId, ownerScope, sequence } =
          yield* store.readScopeStreamPosition(caller);
        const subscription = yield* PubSub.subscribe(events);
        const afterSequence = input.afterSequence;

        let reset = true;
        let replayedEvents: ReadonlyArray<AliceLiveEvent> = [];
        if (afterSequence !== undefined) {
          if (afterSequence === sequence) {
            reset = false;
          } else if (afterSequence < sequence) {
            const firstBuffered = replayBuffer[0]?.sequence;
            const lastBuffered = replayBuffer.at(-1)?.sequence;
            if (
              firstBuffered !== undefined &&
              lastBuffered === sequence &&
              afterSequence >= firstBuffered - 1
            ) {
              const candidates = replayBuffer.filter((event) => event.sequence > afterSequence);
              if (candidates.length === sequence - afterSequence) {
                reset = false;
                replayedEvents = candidates;
              }
            }
          }
        }

        const marker: AliceStreamEvent = {
          type: "snapshot",
          environmentId,
          ownerScope,
          sequence,
          reset,
        };
        const liveStream = Stream.fromSubscription(subscription).pipe(
          Stream.filter((event) => event.sequence > sequence),
          Stream.mapEffect((event) => store.resolveOwnerPrincipal(caller).pipe(Effect.as(event))),
        );
        return Stream.concat(Stream.fromIterable([marker, ...replayedEvents]), liveStream).pipe(
          Stream.map((event): AliceStreamEvent => {
            if (
              (event.type === "understandingChanged" && !input.includeUnderstanding) ||
              (event.type === "memoryChanged" && !input.includeMemory) ||
              (event.type === "matterChanged" && !input.includeMatters) ||
              (event.type === "workChanged" && !input.includeWork) ||
              (event.type === "notesChanged" && !input.includeNotes)
            ) {
              return {
                type: "snapshot",
                environmentId: event.environmentId,
                ownerScope: event.ownerScope,
                sequence: event.sequence,
                reset: true,
              };
            }
            return event;
          }),
        );
      }),
    );
  });

  const openRunSubscription = Effect.fn("AliceService.subscribeRuns")(function* (
    caller: AliceStore.AliceCaller,
    input: AliceSubscribeRunsInput,
  ) {
    const { conversationId } = input;
    const owner = yield* store.resolveOwnerPrincipal(caller);
    yield* store.readConversation(owner, conversationId);
    const subscription = yield* runs.subscribe(conversationId);
    const scope = {
      environmentId: owner.environmentId,
      ownerScope: owner.ownerScope,
      conversationId,
    };
    let after = input.afterSequence;
    const read = Effect.fnUntraced(function* (first: boolean) {
      if (!first && !subscription.durable && after !== undefined) {
        const text = control.liveText(conversationId, after);
        after = text.at(-1)?.sequence ?? after;
        return text;
      }
      subscription.durable = false;
      return yield* NodeSqliteClient.readOnly(
        outbox.transaction(
          Effect.gen(function* () {
            yield* store.resolveOwnerPrincipal(caller);
            const durablePosition = yield* runs.position(scope);
            const replay =
              after === undefined || after >= durablePosition
                ? []
                : yield* runs.replay(scope, after);
            const tail = control.liveText(conversationId, Math.max(durablePosition, after ?? 0));
            const events = [...replay, ...tail];
            const sequence = control.livePosition(conversationId, durablePosition);
            const previous = after;
            let position = previous ?? sequence;
            let reset = previous === undefined;
            for (const event of events) {
              const start =
                event.type === "textDelta"
                  ? (event.fromSequence ?? event.sequence)
                  : event.sequence;
              if (start !== position + 1) reset = true;
              position = event.sequence;
            }
            reset ||= position !== sequence;
            after = sequence;
            const marker: AliceRunEvent = {
              type: "snapshot",
              ...scope,
              sequence: reset ? sequence : (previous ?? sequence),
              reset,
            };
            return reset ? [marker] : first ? [marker, ...events] : events;
          }),
        ),
      ).pipe(Effect.catchTags({ SqlError: Effect.die }));
    }, control.synchronizeText);

    return Stream.concat(
      Stream.fromEffect(read(true)),
      Stream.fromQueue(subscription.queue).pipe(Stream.mapEffect(() => read(false))),
    ).pipe(Stream.flattenIterable);
  });

  const getConversation = Effect.fn("AliceService.getConversation")((
    caller: AliceStore.AliceCaller,
    input: AliceGetConversationInput,
  ) => {
    const page = store.getConversation(caller, input);
    return input.includeRuns
      ? control.synchronizeText(
          page.pipe(Effect.map((result) => control.overlayText(result, input.conversationId))),
        )
      : page;
  });

  const listMessages = Effect.fn("AliceService.listMessages")((
    caller: AliceStore.AliceCaller,
    input: AliceListMessagesInput,
  ) => {
    const page = store.listMessages(caller, input);
    return input.includeRuns
      ? control.synchronizeText(
          page.pipe(Effect.map((result) => control.overlayText(result, input.conversationId))),
        )
      : page;
  });

  const publishNotes = Effect.fn("AliceService.publishNotes")(function* ({
    result,
    replayed,
    sequence,
  }: AliceStore.Committed<AliceMutateNotesResult>) {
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
        actor: AliceNoteActor,
      ) => Effect.Effect<AliceStore.Committed<AliceMutateNotesResult>, AliceNoteMutationError>,
    ) =>
    (caller: AliceStore.AliceCaller, input: Input, actor: AliceNoteActor = "client") =>
      gate.withPermit(
        Effect.uninterruptible(
          write(actions.authorizeClient(caller), input, actor).pipe(Effect.flatMap(publishNotes)),
        ),
      );

  const authorizeNoteRun = (job: AliceJob, run: NoteRun) =>
    control.fenceRunning(job, run).pipe(Effect.catchTags({ SqlError: Effect.die }));

  const commitRunNote = Effect.fn("AliceService.commitRunNote")(
    (
      job: AliceJob,
      run: NoteRun,
      tool: "createNote" | "appendToNote",
      objectId: AliceWorkObjectId,
      write: (
        authorize: ReturnType<typeof authorizeNoteRun>,
      ) => Effect.Effect<AliceStore.Committed<AliceMutateNotesResult>, AliceNoteMutationError>,
    ) =>
      commitRunContextChange(job, run, write, ({ changes }) => ({
        kind: "note",
        tool,
        objectId: changes[0]!.objectId,
        revision: changes[0]!.revision,
      })).pipe(
        Effect.catchTags({
          SqlError: () => Effect.fail(new AliceNoteError({ objectId, reason: "saveFailed" })),
        }),
        Effect.flatMap(publishNotes),
      ),
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const publishWorkChange = Effect.fn("AliceService.publishWorkChange")(function* (
    { environmentId, ownerScope, conversationId }: AliceWork,
    sequence: number,
  ) {
    yield* publishLiveEvent({
      type: "workChanged",
      environmentId,
      ownerScope,
      conversationId,
      sequence,
    });
  });

  const invokeRunMcp = Effect.fn("AliceService.invokeRunMcp")(
    function* (
      job: AliceJob,
      run: NoteRun,
      call: AliceModelToolCall,
      category: "read" | "write",
      beforeWrite: Effect.Effect<void, SqlError.SqlError | AliceAccessDeniedError>,
    ) {
      if (!mcp) return yield* mcpUnavailable;
      const authorize = control
        .fenceRunning(job, run)
        .pipe(Effect.catchTags({ SqlError: Effect.die }));
      if (category === "read") return yield* mcp.invoke(authorize, call.toolName, call.arguments);
      const { workId, claimId } = yield* Effect.acquireRelease(
        work.claimMcp(authorize, run, call),
        ({ workId, claimId }) => work.releaseClaim(workId, claimId).pipe(Effect.orDie),
      );
      const result = yield* mcp.invoke(
        authorize,
        call.toolName,
        call.arguments,
        "write",
        work
          .withClaim(authorize, workId, claimId, () => beforeWrite)
          .pipe(Effect.mapError(() => new AliceMcpError({ reason: "denied" }))),
      );
      if (!result.isError) {
        const committed = yield* work.commitResult(authorize, workId, claimId, Effect.void);
        yield* publishWorkChange(committed.work, committed.sequence);
      }
      return result;
    },
    Effect.scoped,
    Effect.catchTags({
      AliceWorkError: () => Effect.fail(new AliceMcpError({ reason: "denied" })),
      SqlError: () => Effect.fail(new AliceMcpError({ reason: "failed" })),
      AliceConversationNotFoundError: () => Effect.fail(new AliceMcpError({ reason: "denied" })),
    }),
  );

  const publishWork = Effect.fn("AliceService.publishWork")(function* ({
    result,
    sequence,
    replayed,
  }: AliceStore.Committed<AliceDecideWorkResult>) {
    if (!replayed) yield* publishWorkChange(result.work, sequence);
    return result;
  });

  const decideWork = Effect.fn("AliceService.decideWork")((
    caller: AliceStore.AliceCaller,
    input: AliceDecideWorkInput,
    approve: boolean,
  ) => {
    const authorize = actions.authorizeClient(caller);
    if (!approve && delegation)
      return delegation.revoke(authorize, input).pipe(Effect.flatMap(publishWork));
    return gate.withPermit(
      work
        .decide(authorize, input, approve)
        .pipe(Effect.flatMap(publishWork), Effect.uninterruptible),
    );
  });

  return AliceService.of({
    recoverWork: delegation?.recover(publishWorkChange) ?? Effect.void,
    listWork: Effect.fn("AliceService.listWork")((caller, input) =>
      (delegation ?? work).list(actions.authorizeClient(caller), input),
    ),
    approveWork: Effect.fn("AliceService.approveWork")((caller, input) =>
      decideWork(caller, input, true),
    ),
    revokeWork: Effect.fn("AliceService.revokeWork")((caller, input) =>
      decideWork(caller, input, false),
    ),
    startWork: Effect.fn("AliceService.startWork")(
      (caller, input) =>
        delegation
          ?.start(actions.authorizeClient(caller), input, publishWorkChange)
          .pipe(Effect.map(({ result }) => result)) ?? unavailable,
    ),
    cancelWork: Effect.fn("AliceService.cancelWork")(
      (caller, input) =>
        delegation
          ?.cancel(actions.authorizeClient(caller), input)
          .pipe(Effect.flatMap(publishWork)) ?? unavailable,
    ),
    acceptWork: Effect.fn("AliceService.acceptWork")(
      (caller, input) =>
        delegation
          ?.decideResult(actions.authorizeClient(caller), input, true)
          .pipe(Effect.flatMap(publishWork)) ?? unavailable,
    ),
    rejectWork: Effect.fn("AliceService.rejectWork")(
      (caller, input) =>
        delegation
          ?.decideResult(actions.authorizeClient(caller), input, false)
          .pipe(Effect.flatMap(publishWork)) ?? unavailable,
    ),
    verifyRunWork: Effect.fn("AliceService.verifyRunWork")(
      (job, run, commandId, input) =>
        delegation
          ?.verify(authorizeNoteRun(job, run), {
            ...input,
            conversationId: run.conversationId,
            commandId,
          })
          .pipe(Effect.flatMap(publishWork)) ?? unavailable,
    ),
    readRunWorkFile: Effect.fn("AliceService.readRunWorkFile")(
      (job, run, input) =>
        delegation?.readFile(authorizeNoteRun(job, run), {
          ...input,
          conversationId: run.conversationId,
        }) ?? unavailable,
    ),
    recordRunWorkJudgement: Effect.fn("AliceService.recordRunWorkJudgement")(
      (job, run, commandId, input) =>
        delegation
          ?.recordJudgement(authorizeNoteRun(job, run), {
            ...input,
            conversationId: run.conversationId,
            commandId,
          })
          .pipe(Effect.flatMap(publishWork)) ?? unavailable,
    ),
    ...(mcp ? { mcpAvailable: true as const } : {}),
    configureMcp: Effect.fn("AliceService.configureMcp")(
      (caller, input) => mcp?.configure(actions.authorizeClient(caller), input) ?? mcpUnavailable,
    ),
    runMcpTools: Effect.fn("AliceService.runMcpTools")(function* (job, run) {
      if (!mcp) return { tools: [], canProposeWrite: false };
      const authorize = control
        .fenceRunning(job, run)
        .pipe(Effect.catchTags({ SqlError: Effect.die }));
      const approved = yield* work
        .approvedMcp(authorize, run)
        .pipe(Effect.catchTags({ AliceWorkError: () => Effect.succeed([]) }));
      return yield* mcp.available(
        authorize,
        approved.map(({ operation }) => operation),
      );
    }),
    proposeRunMcpWrite: Effect.fn("AliceService.proposeRunMcpWrite")(
      function* (job, run, commandId, input) {
        if (!mcp) return yield* mcpUnavailable;
        const authorize = control
          .fenceRunning(job, run)
          .pipe(Effect.catchTags({ SqlError: Effect.die }));
        const operation = yield* mcp.resolveWrite(
          authorize,
          input.server,
          input.tool,
          input.arguments,
        );
        return yield* work
          .propose(
            authorize,
            run,
            commandId,
            {
              title: "MCP write",
              goal: input.goal,
              askUser: input.askUser,
              ...(input.approvalReason === undefined
                ? {}
                : { approvalReason: input.approvalReason }),
              ...(input.actions === undefined ? {} : { actions: input.actions }),
              categories: ["write"],
              budget: 1,
              expiresInMinutes: 30,
              mcpOperation: operation,
            },
            { server: input.server, tool: input.tool },
          )
          .pipe(Effect.flatMap(publishWork));
      },
    ),
    invokeRunMcp,
    startRunWork: Effect.fn("AliceService.startRunWork")(
      (job, run, commandId, input) =>
        delegation
          ?.start(
            authorizeNoteRun(job, run),
            { ...input, conversationId: run.conversationId, commandId },
            publishWorkChange,
            run.id,
          )
          .pipe(Effect.map(({ result }) => result)) ?? unavailable,
    ),
    checkRunWork: Effect.fn("AliceService.checkRunWork")((job, run, workId) => {
      const authorize = authorizeNoteRun(job, run);
      if (workId === undefined) {
        return (delegation ?? work)
          .list(authorize, { conversationId: run.conversationId })
          .pipe(Effect.map(({ works }) => works.slice(0, 8)));
      }
      const input = { conversationId: run.conversationId, workId };
      return (
        delegation?.check(authorize, input) ??
        work.get(authorize, input).pipe(Effect.map(({ work }) => work))
      ).pipe(Effect.map((work) => [work]));
    }),
    cancelRunWork: Effect.fn("AliceService.cancelRunWork")(
      (job, run, commandId, input) =>
        delegation
          ?.cancel(authorizeNoteRun(job, run), {
            ...input,
            conversationId: run.conversationId,
            commandId,
          })
          .pipe(Effect.flatMap(publishWork)) ?? unavailable,
    ),
    proposeRunWork: Effect.fn("AliceService.proposeRunWork")(
      (job, run, commandId, input) =>
        work
          .propose(authorizeNoteRun(job, run), run, commandId, input)
          .pipe(Effect.flatMap(publishWork)),
      (effect) => gate.withPermit(Effect.uninterruptible(effect)),
    ),
    listNotes: notes.list,
    getNote: notes.get,
    listNoteHistory: notes.listHistory,
    getNoteHistory: notes.getHistory,
    findNotePages: Effect.fn("AliceService.findNotePages")((caller, input) =>
      notes.findPages(actions.authorizeClient(caller), input),
    ),
    exportNoteMarkdown: Effect.fn("AliceService.exportNoteMarkdown")((caller, input) =>
      notes.exportMarkdown(actions.authorizeClient(caller), input),
    ),
    createNotePage: Effect.fn("AliceService.createNotePage")(clientNotes(notes.createPage)),
    createNoteBlock: Effect.fn("AliceService.createNoteBlock")(clientNotes(notes.createBlock)),
    importNoteMarkdown: Effect.fn("AliceService.importNoteMarkdown")(
      clientNotes(notes.importMarkdown),
    ),
    findRunNotePages: Effect.fn("AliceService.findRunNotePages")((job, run, input) =>
      notes.findPages(authorizeNoteRun(job, run), input),
    ),
    exportRunNoteMarkdown: Effect.fn("AliceService.exportRunNoteMarkdown")((job, run, input) =>
      notes.exportMarkdown(authorizeNoteRun(job, run), input),
    ),
    createRunNote: Effect.fn("AliceService.createRunNote")(function* (job, run, input) {
      const hash = yield* digest.digestHex(Digest.sha256, encoder.encode(input.commandId));
      const objectId = AliceWorkObjectId.make(`note_${hash}`);
      return yield* commitRunNote(job, run, "createNote", objectId, (authorize) =>
        notes.createPage(authorize, { ...input, objectId }, "alice"),
      );
    }),
    appendRunNote: Effect.fn("AliceService.appendRunNote")((job, run, input, namedPage) =>
      commitRunNote(job, run, "appendToNote", input.objectId, (authorize) => {
        const allowed = actions.authorizeNoteAppend(authorize, run, input.objectId, namedPage);
        return "markdown" in input
          ? notes.importMarkdown(allowed, input, "alice")
          : notes.createBlock(allowed, input, "alice");
      }),
    ),
    mutateNotes: Effect.fn("AliceService.mutateNotes")(clientNotes(notes.mutate)),
    modelConfigured: Effect.isSuccess(model.binding),
    subscribeRuns: (caller, input) => Stream.unwrap(openRunSubscription(caller, input)),
    createConversation,
    forkConversation,
    appendUserMessage,
    stopRun: Effect.fn("AliceService.stopRun")(control.stopRun, gate.withPermit),
    setConversationTitle,
    setRunConversationTitle,
    listMemories,
    listMatters,
    mutateMatter,
    mutateRunMatter,
    inspectMemory,
    mutateMemory,
    mutateRunMemory,
    listUnderstanding,
    mutateUnderstanding,
    mutateRunUnderstanding,
    mergeRunWorkingRule,
    getConversation,
    listConversations: Effect.fn("AliceService.listConversations")(store.listConversations),
    listMessages,
    subscribe: (caller, input) => Stream.unwrap(openSubscription(caller, input)),
  });
});

export const layer = Layer.effect(AliceService, make);
