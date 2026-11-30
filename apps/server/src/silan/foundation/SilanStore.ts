import {
  SilanDecideWorkResult,
  SilanWorkError,
  type SilanWorkRpcError,
} from "@t3tools/contracts/silan/work";
import {
  type AuthSessionId,
  type ChatAttachment,
  type CommandId,
  type EnvironmentId,
} from "@t3tools/contracts";
import {
  SilanConversation,
  SilanConversationId,
  SilanConversationMessage,
  SilanMessageAttachments,
  SilanMessageClientMetadata,
  SilanMessageId,
  SilanObjectRef,
  type SilanPinnedNoteReference,
  SilanQueuedMessageId,
  type SilanQueuedMessage,
  type SilanWorkObjectId,
  SilanPrincipalId,
  SilanRevision,
  type SilanRunId,
  SilanScopeContextEpoch,
  SilanScopeId,
  type SilanSpaceId,
  isWellFormedUnicode,
} from "@t3tools/contracts/silan/domain";
import {
  SILAN_OWNER_CLIENT_SCOPES,
  SILAN_PAGE_MAX_LIMIT,
  SILAN_QUEUE_MAX_ITEMS,
  SilanRunRequest,
  type SilanListQueueInput,
  type SilanListQueueResult,
  type SilanMutateQueueInput,
  SilanMutateQueueResult,
  type SilanQueueChange,
  SilanQueueError,
  type SilanQueueMutationError,
  type SilanMutateMemoryInput,
  SilanMutateMemoryResult,
  type SilanMemoryError,
  type SilanMatterError,
  type SilanMutateMatterInput,
  SilanMutateMatterResult,
  SilanMutateUnderstandingInput,
  SilanMutateUnderstandingResult,
  SilanRunRequestError,
  SilanAccessDeniedError,
  SilanAppendUserMessageResult,
  SilanCommandConflictError,
  SilanConversationNotFoundError,
  SilanCreateConversationResult,
  SilanSetConversationSpaceResult,
  SilanSetConversationTitleResult,
  SilanStopRunResult,
  type SilanSetConversationSpaceInput,
  type SilanSetConversationTitleInput,
  type SilanStopRunInput,
  SilanRevisionConflictError,
  SilanValidationError,
  type SilanAppendUserMessageInput,
  type SilanCreateConversationInput,
  type SilanForkConversationInput,
  type SilanGetConversationInput,
  type SilanGetConversationResult,
  type SilanListConversationsInput,
  type SilanListConversationsResult,
  type SilanListMessagesInput,
  type SilanListMessagesResult,
  type SilanMutationError,
  type SilanOperation,
  type SilanReadError,
  type SilanUnderstandingError,
} from "@t3tools/contracts/silan/protocol";
import {
  type SilanNoteActor,
  type SilanNoteMutationError,
  SilanMutateNotesResult,
  SilanNoteError,
} from "@t3tools/contracts/silan/notes";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import type { AuthenticatedSession } from "../../auth/EnvironmentAuth.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import {
  MCP_APPROVAL_SUBJECT_PREFIX,
  PEER_LINK_PAIRING_SUBJECT_PREFIX,
} from "../../persistence/AuthPairingLinks.ts";
import * as AuthSessions from "../../persistence/AuthSessions.ts";

import {
  captureSilanAttachmentServices,
  claimConversationAttachments,
  releaseConversationAttachments,
} from "./SilanAttachments.ts";
import { SilanJournalCommand, SilanOutbox } from "./SilanOutbox.ts";
import {
  allPreparedMaterials,
  deleteQueuedRows,
  findUnreferencedAttachmentPaths,
  insertQueuedRow,
  listQueuedRows,
  mergeQueuedRows,
  reorderQueuedRows,
  snapshotAttachmentMaterials,
  toSilanQueuedMessage,
  updateQueuedRow,
  writePositions,
  type StoredPreparedRun,
  type StoredQueuedRow,
} from "./SilanQueue.ts";
import {
  SilanRunStore,
  type SilanCheckpoint,
  type SilanContextTurn,
  type SilanMaterial,
  type SilanRunScope,
} from "./SilanRunStore.ts";

type PrepareRun = (
  request: SilanRunRequest,
  references: ReadonlyArray<SilanMaterial>,
  attachments?: ReadonlyArray<ChatAttachment>,
) => Effect.Effect<ReadonlyArray<SilanMaterial>, SilanRunRequestError>;

const principalId = SilanPrincipalId.make("local-owner");
const ownerScope = SilanScopeId.make("personal:local-owner");
const DEFAULT_PAGE_LIMIT = 30;
const CURSOR_ISO_UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

export type SilanCaller = AuthenticatedSession | undefined;

export type SilanOwner = {
  readonly environmentId: EnvironmentId;
  readonly principalId: SilanPrincipalId;
  readonly ownerScope: SilanScopeId;
};

export interface SilanConversationSearchCursor {
  readonly activityAt: string;
  readonly conversationId: SilanConversationId;
}

export interface SilanFindConversationsInput {
  readonly query?: string;
  readonly exclude?: SilanConversationId;
  readonly limit?: number;
  readonly cursor?: SilanConversationSearchCursor;
}

export interface SilanFoundTurn {
  readonly user: string;
  readonly reply?: {
    readonly runId: SilanRunId;
    readonly status: string;
    readonly failure: string | null;
    readonly text: string;
  };
}

export interface SilanFoundConversation {
  readonly id: SilanConversationId;
  readonly title: string | null;
  readonly lastMessageAt: string | null;
  readonly messageCount: number;
  readonly turns: ReadonlyArray<SilanFoundTurn>;
  readonly materials: ReadonlyArray<{ readonly materialId: string; readonly name: string }>;
}

export interface SilanFindConversationsResult {
  readonly conversations: ReadonlyArray<SilanFoundConversation>;
  readonly nextCursor: SilanConversationSearchCursor | null;
}

export type Committed<A> = {
  readonly result: A;
  readonly replayed: boolean;
  readonly sequence: number;
};
type UserMessage = NonNullable<SilanCreateConversationInput["initialMessage"]>;
type PinNote = (
  owner: SilanOwner,
  reference: SilanObjectRef,
) => Effect.Effect<SilanRevision | undefined>;
const decodeNoteReference = Schema.decodeUnknownOption(SilanObjectRef, {
  onExcessProperty: "error",
});
const decodeRunRequest = Schema.decodeUnknownOption(SilanRunRequest, { onExcessProperty: "error" });

const conversationFromRow = Schema.decodeUnknownSync(SilanConversation);
const messageFromRow = Schema.decodeUnknownSync(SilanConversationMessage);
const decodeRunMaterials = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Array(Schema.Struct({ materialId: Schema.String, name: Schema.String })),
  ),
);
type MessageRow = {
  readonly attachmentsJson: string | null;
  readonly clientMetadataJson: string | null;
  readonly provenanceJson: string | null;
  readonly wasSteering: number;
};

function decodeMessageRow(row: MessageRow) {
  return messageFromRow({
    ...row,
    ...(row.attachmentsJson === null
      ? {}
      : { attachments: decodeAttachments(row.attachmentsJson) }),
    ...(row.clientMetadataJson === null
      ? {}
      : { clientMetadata: decodeClientMetadata(row.clientMetadataJson) }),
    ...(row.provenanceJson === null ? {} : { provenance: decodeProvenance(row.provenanceJson) }),
    ...(row.wasSteering ? { steering: true } : {}),
  });
}

const encodeFingerprint = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const workReceiptJson = Schema.fromJsonString(SilanDecideWorkResult);

type CommitWork = <P>(
  authorize: Effect.Effect<SilanOwner, SilanAccessDeniedError>,
  operation:
    | "proposeWork"
    | "approveWork"
    | "revokeWork"
    | "startWork"
    | "cancelWork"
    | "verifyWork"
    | "recordJudgement"
    | "acceptWork"
    | "rejectWork",
  commandId: CommandId,
  fingerprint: ReadonlyArray<unknown>,
  mutate: (
    owner: SilanOwner,
    now: string,
    prepared: Effect.Effect<P | undefined, SilanWorkRpcError | SqlError.SqlError>,
  ) => Effect.Effect<Omit<SilanDecideWorkResult, "receipt">, SilanWorkRpcError | SqlError.SqlError>,
  prepare?: Effect.Effect<P, SilanWorkRpcError | SqlError.SqlError>,
) => Effect.Effect<Committed<SilanDecideWorkResult>, SilanWorkRpcError>;

type SynchronizeCommit = <A, E>(effect: Effect.Effect<A, E>) => Effect.Effect<A, E>;
export type SynchronizeQueueCommit = <E>(
  runCommit: (
    beforeStop: Effect.Effect<void, SqlError.SqlError>,
  ) => Effect.Effect<Committed<SilanMutateQueueResult>, E>,
  getStoppedRunIds: () => ReadonlyArray<SilanRunId>,
) => Effect.Effect<Committed<SilanMutateQueueResult>, E>;
export type CommittedQueueMutation = Committed<SilanMutateQueueResult> & {
  readonly messageSequence: number;
  readonly queueSequence: number;
};
export interface DispatchedQueuedMessage {
  readonly conversation: SilanConversation;
  readonly message: SilanConversationMessage;
  readonly queuedMessages: ReadonlyArray<SilanQueuedMessage>;
  readonly runId?: SilanRunId;
  readonly messageSequence: number;
  readonly queueSequence: number;
}
const MAX_QUEUED_RUNS = 8;

const notesReceiptJson = Schema.fromJsonString(SilanMutateNotesResult);
const createReceiptJson = Schema.fromJsonString(SilanCreateConversationResult);
const stopReceiptJson = Schema.fromJsonString(SilanStopRunResult);
const titleReceiptJson = Schema.fromJsonString(SilanSetConversationTitleResult);
const spaceReceiptJson = Schema.fromJsonString(SilanSetConversationSpaceResult);
const appendReceiptJson = Schema.fromJsonString(SilanAppendUserMessageResult);
const queueReceiptJson = Schema.fromJsonString(SilanMutateQueueResult);
const encodeClientMetadata = Schema.encodeSync(Schema.fromJsonString(SilanMessageClientMetadata));
const decodeClientMetadata = Schema.decodeSync(Schema.fromJsonString(SilanMessageClientMetadata));
const encodeAttachments = Schema.encodeSync(Schema.fromJsonString(SilanMessageAttachments));
const decodeAttachments = Schema.decodeSync(Schema.fromJsonString(SilanMessageAttachments));
const decodeProvenance = Schema.decodeSync(
  Schema.fromJsonString(SilanConversation.fields.provenance.schema),
);

function messageFingerprint(message: UserMessage) {
  const metadata = message.clientMetadata;
  const legacy = [
    message.content,
    metadata && [metadata.clientMessageId, metadata.surface],
    ...(message.noteReference
      ? [["note", message.noteReference.objectId, message.noteReference.blockIds]]
      : []),
    ...(message.attachments?.length
      ? [
          [
            "attachments",
            message.attachments.map(({ id, type, name, mimeType, sizeBytes }) => [
              id,
              type,
              name,
              mimeType,
              sizeBytes,
            ]),
          ],
        ]
      : []),
  ];
  if (!message.runRequest) return legacy;
  const { materials, workspaceFiles, materialReferences } = message.runRequest;
  const run = ["generate", materials.map(({ name, text }) => [name, text])];
  if (!workspaceFiles?.length && !materialReferences?.length) return [...legacy, run];
  return [
    ...legacy,
    [
      ...run,
      [
        workspaceFiles?.map(({ directory, relativePath }) => [directory, relativePath]) ?? [],
        materialReferences?.map(({ runId, materialId, revision }) => [
          runId,
          materialId,
          revision,
        ]) ?? [],
      ],
    ],
  ];
}

function queueChangeFingerprint(change: SilanQueueChange) {
  switch (change.action) {
    case "enqueue":
      return [
        "enqueue",
        change.mode ?? "queue",
        messageFingerprint(change),
        ...(change.runRequest?.model !== undefined ? [["model", change.runRequest.model]] : []),
        ...(change.runRequest?.reasoningEffort !== undefined
          ? [["reasoningEffort", change.runRequest.reasoningEffort]]
          : []),
      ];
    case "edit":
      return [
        "edit",
        change.queuedMessageId,
        change.expectedRevision,
        change.content,
        change.attachments === undefined
          ? null
          : change.attachments.map(({ id, type, name, mimeType, sizeBytes }) => [
              id,
              type,
              name,
              mimeType,
              sizeBytes,
            ]),
      ];
    case "cancel":
      return ["cancel", change.queuedMessageId, change.expectedRevision ?? null];
    case "reorder":
      return ["reorder", change.queuedMessageId, change.beforeQueuedMessageId];
    case "merge":
      return ["merge", change.queuedMessageIds ?? null, change.content ?? null];
    case "sendNow":
      return ["sendNow", change.queuedMessageId ?? null];
  }
}

function isRestrictedSubject(subject: string) {
  return (
    subject === "mcp-client" ||
    subject.startsWith(MCP_APPROVAL_SUBJECT_PREFIX) ||
    subject.startsWith(PEER_LINK_PAIRING_SUBJECT_PREFIX)
  );
}

function hasOwnerScopes(scopes: ReadonlyArray<string>) {
  return SILAN_OWNER_CLIENT_SCOPES.every((scope) => scopes.includes(scope));
}

export class SilanStore extends Context.Service<
  SilanStore,
  {
    readonly resolveOwnerPrincipal: (
      caller: SilanCaller,
    ) => Effect.Effect<SilanOwner, SilanAccessDeniedError>;
    readonly resolveRunOwner: (
      sessionId: AuthSessionId,
    ) => Effect.Effect<SilanOwner, SilanAccessDeniedError>;
    readonly nextScopeEventSequence: (
      owner: SilanOwner,
      now: string,
    ) => Effect.Effect<number, SqlError.SqlError>;
    readonly readEpoch: (owner: SilanOwner) => Effect.Effect<SilanScopeContextEpoch>;
    readonly advanceEpoch: (
      owner: SilanOwner,
      now: string,
    ) => Effect.Effect<SilanScopeContextEpoch>;
    readonly readMessageEvidence: (
      scope: SilanRunScope,
      messageId: SilanMessageId,
    ) => Effect.Effect<
      | (Pick<
          SilanConversationMessage,
          "authorPrincipalId" | "createdAt" | "revision" | "content"
        > & { readonly sequence: number; readonly ordinal: number })
      | undefined
    >;
    readonly readSnapshot: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
    readonly commitWork: CommitWork;
    readonly commitBotCommand: <
      A extends Pick<SilanCreateConversationResult, "receipt">,
      E,
      P = undefined,
      PE = never,
    >(options: {
      readonly authorize: Effect.Effect<SilanOwner, SilanAccessDeniedError>;
      readonly operation: SilanOperation;
      readonly commandId: CommandId;
      readonly fingerprint: ReadonlyArray<unknown>;
      readonly codec: Schema.Codec<A, string>;
      readonly revisionOf: (result: Omit<A, "receipt">) => SilanRevision;
      readonly prepare?: Effect.Effect<P, PE>;
      readonly mutate: (
        owner: SilanOwner,
        now: string,
        prepared: Effect.Effect<P | undefined, PE>,
      ) => Effect.Effect<Omit<A, "receipt"> & { readonly unchanged?: true }, E>;
    }) => Effect.Effect<
      Committed<A>,
      E | PE | SilanAccessDeniedError | SilanCommandConflictError | SqlError.SqlError
    >;
    readonly commitNotes: (
      authorize: Effect.Effect<SilanOwner, SilanAccessDeniedError>,
      command: {
        readonly commandId: CommandId;
        readonly objectId: SilanWorkObjectId;
        readonly fingerprint: ReadonlyArray<unknown>;
      },
      actor: SilanNoteActor,
      mutate: (
        owner: SilanOwner,
        now: string,
      ) => Effect.Effect<
        Omit<SilanMutateNotesResult, "receipt">,
        SilanNoteMutationError | SqlError.SqlError
      >,
    ) => Effect.Effect<Committed<SilanMutateNotesResult>, SilanNoteMutationError>;
    readonly commitMatter: (
      authorize: Effect.Effect<SilanOwner, SilanAccessDeniedError>,
      input: SilanMutateMatterInput,
      actor: "client" | "silan",
      mutate: (
        owner: SilanOwner,
        now: string,
      ) => Effect.Effect<
        Omit<SilanMutateMatterResult, "receipt"> & { readonly unchanged?: true },
        SilanMatterError | SilanReadError
      >,
    ) => Effect.Effect<
      Committed<SilanMutateMatterResult>,
      SilanMatterError | SilanReadError | SilanCommandConflictError
    >;
    readonly commitMemory: (
      authorize: Effect.Effect<SilanOwner, SilanAccessDeniedError>,
      input: SilanMutateMemoryInput,
      actor: "client" | "silan",
      mutate: (
        owner: SilanOwner,
        now: string,
      ) => Effect.Effect<
        Omit<SilanMutateMemoryResult, "receipt">,
        SilanMemoryError | SilanReadError
      >,
    ) => Effect.Effect<
      Committed<SilanMutateMemoryResult>,
      SilanMemoryError | SilanReadError | SilanCommandConflictError
    >;
    readonly commitUnderstanding: (
      authorize: Effect.Effect<SilanOwner, SilanAccessDeniedError>,
      input: SilanMutateUnderstandingInput,
      actor: "client" | "silan",
      mutate: (
        owner: SilanOwner,
        now: string,
        eventSequence: Effect.Effect<number, SqlError.SqlError>,
      ) => Effect.Effect<
        Omit<SilanMutateUnderstandingResult, "receipt"> & { readonly unchanged?: true },
        SilanUnderstandingError | SilanReadError | SqlError.SqlError
      >,
    ) => Effect.Effect<
      Committed<SilanMutateUnderstandingResult>,
      SilanUnderstandingError | SilanReadError | SilanCommandConflictError
    >;
    readonly readConversation: (
      owner: SilanOwner,
      id: SilanConversationId,
    ) => Effect.Effect<SilanConversation, SilanConversationNotFoundError>;
    readonly readRunInput: (
      scope: SilanRunScope,
      messageId: SilanMessageId,
    ) => Effect.Effect<
      | {
          readonly ordinal: number;
          readonly input: string;
          readonly attachments?: ReadonlyArray<ChatAttachment>;
          readonly noteReference?: SilanPinnedNoteReference;
          readonly timeZone?: string;
          readonly uiLocale?: string;
          readonly previousUserMessageAt?: string;
        }
      | undefined
    >;
    readonly hasNoteReference: (
      scope: SilanRunScope,
      objectId: SilanWorkObjectId,
    ) => Effect.Effect<boolean>;
    readonly hasNoteCreation: (
      scope: SilanRunScope,
      objectId: SilanWorkObjectId,
    ) => Effect.Effect<boolean>;
    readonly recentContextTurns: (
      scope: SilanRunScope,
      options: {
        readonly after: number;
        readonly before: number;
        readonly limit: number;
        readonly forSummary?: boolean;
        readonly minEpoch?: number;
      },
    ) => Effect.Effect<ReadonlyArray<SilanContextTurn>>;
    readonly saveContextCheckpoint: (
      scope: SilanRunScope,
      epoch: number,
      previous: number,
      sources: ReadonlyArray<SilanContextTurn>,
      next: SilanCheckpoint,
      minEpoch?: number,
    ) => Effect.Effect<boolean>;
    readonly forkConversation: (
      caller: SilanCaller,
      input: SilanForkConversationInput,
      copyReferences: (
        scope: SilanRunScope,
        forkId: SilanConversationId,
        ordinal: number,
      ) => Effect.Effect<void>,
    ) => Effect.Effect<Committed<SilanCreateConversationResult>, SilanMutationError>;
    readonly createConversation: (
      caller: SilanCaller,
      input: SilanCreateConversationInput,
      prepareRun: PrepareRun,
      pinNote: PinNote,
    ) => Effect.Effect<Committed<SilanCreateConversationResult>, SilanMutationError>;
    readonly appendUserMessage: (
      caller: SilanCaller,
      input: SilanAppendUserMessageInput,
      prepareRun: PrepareRun,
      pinNote: PinNote,
      synchronizeCommit: SynchronizeCommit,
    ) => Effect.Effect<Committed<SilanAppendUserMessageResult>, SilanMutationError>;
    readonly listQueue: (
      caller: SilanCaller,
      input: SilanListQueueInput,
    ) => Effect.Effect<SilanListQueueResult, SilanReadError>;
    readonly mutateQueue: (
      caller: SilanCaller,
      input: SilanMutateQueueInput,
      prepareRun: PrepareRun,
      pinNote: PinNote,
      synchronizeCommit: SynchronizeQueueCommit,
    ) => Effect.Effect<CommittedQueueMutation, SilanQueueMutationError>;
    readonly dispatchNextQueued: (
      scope: SilanRunScope,
    ) => Effect.Effect<DispatchedQueuedMessage | undefined>;
    readonly stopRun: (
      caller: SilanCaller,
      input: SilanStopRunInput,
      beforeStop: Effect.Effect<void, SqlError.SqlError>,
    ) => Effect.Effect<Committed<SilanStopRunResult>, SilanMutationError>;
    readonly setConversationTitle: (
      owner: SilanOwner,
      input: SilanSetConversationTitleInput,
      actor: "client" | "silan",
    ) => Effect.Effect<Committed<SilanSetConversationTitleResult>, SilanMutationError>;
    readonly shouldAutoTitle: (scope: SilanRunScope) => Effect.Effect<boolean>;
    readonly readSpaceTitle: (
      owner: SilanOwner,
      spaceId: SilanSpaceId,
    ) => Effect.Effect<string | undefined>;
    readonly setConversationSpace: (
      owner: SilanOwner,
      input: SilanSetConversationSpaceInput,
    ) => Effect.Effect<Committed<SilanSetConversationSpaceResult>, SilanMutationError>;
    readonly bindConversationSpaceInTx: (
      owner: SilanOwner,
      conversationId: SilanConversationId,
      spaceId: SilanSpaceId | null,
      now: string,
    ) => Effect.Effect<SilanConversation | undefined, SqlError.SqlError>;
    readonly getConversation: (
      caller: SilanCaller,
      input: SilanGetConversationInput,
    ) => Effect.Effect<SilanGetConversationResult, SilanReadError>;
    readonly listConversations: (
      caller: SilanCaller,
      input: SilanListConversationsInput,
    ) => Effect.Effect<SilanListConversationsResult, SilanReadError>;
    readonly listMessages: (
      caller: SilanCaller,
      input: SilanListMessagesInput,
    ) => Effect.Effect<SilanListMessagesResult, SilanReadError>;
    readonly findConversations: (
      owner: SilanOwner,
      input: SilanFindConversationsInput,
    ) => Effect.Effect<SilanFindConversationsResult>;
    readonly inspectFoundMaterial: (
      owner: SilanOwner,
      runId: SilanRunId,
      materialId: string,
    ) => Effect.Effect<
      | {
          readonly material: SilanMaterial;
          readonly fromConversationId: SilanConversationId;
        }
      | undefined
    >;
    readonly readScopeStreamPosition: (caller: SilanCaller) => Effect.Effect<
      {
        readonly environmentId: EnvironmentId;
        readonly ownerScope: SilanScopeId;
        readonly sequence: number;
      },
      SilanAccessDeniedError
    >;
    readonly readScopeContextEpoch: (
      caller: SilanCaller,
    ) => Effect.Effect<SilanScopeContextEpoch, SilanAccessDeniedError>;
    readonly bumpScopeContextEpoch: (
      caller: SilanCaller,
    ) => Effect.Effect<SilanScopeContextEpoch, SilanAccessDeniedError>;
  }
>()("t3/silan/foundation/SilanStore") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const runs = yield* SilanRunStore;
  const outbox = yield* SilanOutbox;
  const authSessions = yield* AuthSessions.AuthSessionRepository;
  const identity = yield* ServerEnvironment.ServerEnvironmentIdentity;
  const environmentId = yield* identity.getEnvironmentId;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const attachmentServices = yield* captureSilanAttachmentServices;
  const encoder = new TextEncoder();

  const resolveOwnerPrincipal = Effect.fn("SilanStore.resolveOwnerPrincipal")(function* (
    caller: SilanCaller,
  ) {
    if (
      !caller ||
      caller.peerLink === true ||
      isRestrictedSubject(caller.subject) ||
      !hasOwnerScopes(caller.scopes)
    ) {
      return yield* new SilanAccessDeniedError({});
    }
    return yield* resolveRunOwner(caller.sessionId);
  });

  const checkSession = Effect.fn("SilanStore.checkSession")(function* (
    session: AuthSessions.AuthSessionRecord,
  ) {
    const now = yield* DateTime.now;
    if (
      session.revokedAt !== null ||
      DateTime.toEpochMillis(session.expiresAt) <= DateTime.toEpochMillis(now) ||
      isRestrictedSubject(session.subject) ||
      !hasOwnerScopes(session.scopes)
    )
      return yield* new SilanAccessDeniedError({});
  });

  const resolveRunOwner = Effect.fn("SilanStore.resolveRunOwner")(function* (
    sessionId: AuthSessionId,
  ) {
    const persisted = yield* authSessions.getById({ sessionId }).pipe(Effect.orDie);
    if (Option.isNone(persisted)) return yield* new SilanAccessDeniedError({});
    yield* checkSession(persisted.value);
    return { environmentId, principalId, ownerScope };
  });

  const readEpoch = Effect.fn("SilanStore.readEpoch")(function* (
    owner: Pick<SilanOwner, "environmentId" | "ownerScope">,
  ) {
    const [row] = yield* sql<{ readonly epoch: number }>`
      SELECT scope_context_epoch AS epoch FROM silan_scope_states
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
    `.pipe(Effect.orDie);
    return SilanScopeContextEpoch.make(row?.epoch ?? 0);
  });

  const readMessageEvidence = Effect.fn("SilanStore.readMessageEvidence")(function* (
    scope: SilanRunScope,
    messageId: SilanMessageId,
  ) {
    const [row] = yield* sql<
      Pick<SilanConversationMessage, "authorPrincipalId" | "createdAt" | "revision" | "content"> & {
        readonly sequence: number;
        readonly ordinal: number;
      }
    >`
      SELECT author_principal_id AS authorPrincipalId, created_at AS createdAt, revision, content, sequence, ordinal
      FROM silan_conversation_messages
      WHERE environment_id = ${scope.environmentId} AND owner_scope = ${scope.ownerScope}
        AND conversation_id = ${scope.conversationId} AND message_id = ${messageId}
        AND lifecycle = 'active'
    `.pipe(Effect.orDie);
    return row;
  });

  const readRunInput = Effect.fn("SilanStore.readRunInput")(function* (
    scope: SilanRunScope,
    messageId: SilanMessageId,
  ) {
    const [row] = yield* sql<{
      ordinal: number;
      input: string;
      attachmentsJson: string | null;
      clientMetadataJson: string | null;
      previousUserMessageAt: string | null;
    }>`
      SELECT m.ordinal, m.content AS input, m.attachments_json AS attachmentsJson,
        m.client_metadata_json AS clientMetadataJson,
        (
          SELECT prev.created_at FROM silan_conversation_messages prev
          WHERE prev.environment_id = m.environment_id AND prev.owner_scope = m.owner_scope
            AND prev.conversation_id = m.conversation_id AND prev.lifecycle = 'active'
            AND prev.ordinal < m.ordinal
          ORDER BY prev.ordinal DESC LIMIT 1
        ) AS previousUserMessageAt
      FROM silan_conversation_messages m
      WHERE m.environment_id = ${scope.environmentId} AND m.owner_scope = ${scope.ownerScope}
        AND m.conversation_id = ${scope.conversationId} AND m.message_id = ${messageId}
        AND m.lifecycle = 'active'
    `;
    if (!row) return undefined;
    const metadata = row.clientMetadataJson
      ? decodeClientMetadata(row.clientMetadataJson)
      : undefined;
    const attachments = row.attachmentsJson ? decodeAttachments(row.attachmentsJson) : undefined;
    return {
      ordinal: row.ordinal,
      input: row.input,
      ...(attachments && attachments.length > 0 ? { attachments } : {}),
      ...(metadata?.noteReference ? { noteReference: metadata.noteReference } : {}),
      ...(metadata?.timeZone ? { timeZone: metadata.timeZone } : {}),
      ...(metadata?.uiLocale ? { uiLocale: metadata.uiLocale } : {}),
      ...(row.previousUserMessageAt ? { previousUserMessageAt: row.previousUserMessageAt } : {}),
    };
  });

  const hasNoteReference = Effect.fn("SilanStore.hasNoteReference")(function* (
    scope: SilanRunScope,
    objectId: SilanWorkObjectId,
  ) {
    const [row] = yield* sql`
      SELECT 1 FROM silan_conversation_messages
      WHERE environment_id = ${scope.environmentId} AND owner_scope = ${scope.ownerScope}
        AND conversation_id = ${scope.conversationId} AND lifecycle = 'active'
        AND json_extract(client_metadata_json, '$.noteReference.objectId') = ${objectId}
      LIMIT 1
    `.pipe(Effect.orDie);
    return row !== undefined;
  });

  const hasNoteCreation = Effect.fn("SilanStore.hasNoteCreation")(function* (
    scope: SilanRunScope,
    objectId: SilanWorkObjectId,
  ) {
    const [row] = yield* sql`
      SELECT 1 FROM silan_runs r, json_each(r.activity_json)
      WHERE r.environment_id = ${scope.environmentId} AND r.owner_scope = ${scope.ownerScope}
        AND r.conversation_id = ${scope.conversationId}
        AND json_extract(value, '$.kind') = 'note'
        AND json_extract(value, '$.tool') = 'createNote'
        AND json_extract(value, '$.objectId') = ${objectId}
      LIMIT 1
    `.pipe(Effect.orDie);
    return row !== undefined;
  });

  const recentContextTurns = Effect.fn("SilanStore.recentContextTurns")(function* (
    scope: SilanRunScope,
    options: {
      readonly after: number;
      readonly before: number;
      readonly limit: number;
      readonly forSummary?: boolean;
      readonly minEpoch?: number;
    },
  ) {
    const messages = yield* sql<
      Omit<SilanContextTurn, "text" | "attachments" | "images"> & {
        readonly attachmentsJson: string | null;
      }
    >`
      SELECT message_id AS messageId, ordinal, revision, content AS input,
        attachments_json AS attachmentsJson
      FROM silan_conversation_messages
      WHERE environment_id = ${scope.environmentId} AND owner_scope = ${scope.ownerScope}
        AND conversation_id = ${scope.conversationId} AND lifecycle = 'active'
        AND ordinal > ${options.after} AND ordinal < ${options.before}
      ORDER BY ordinal ${options.forSummary ? sql`ASC` : sql`DESC`} LIMIT ${options.limit}
    `;
    const outputs = yield* runs.contextOutputs(
      scope,
      messages.map(({ messageId }) => messageId),
      options.forSummary,
      options.minEpoch,
    );
    return messages.map(({ attachmentsJson, ...message }): SilanContextTurn => {
      const attachments = attachmentsJson ? decodeAttachments(attachmentsJson) : undefined;
      return {
        ...message,
        ...(attachments && attachments.length > 0 ? { attachments } : {}),
        ...(outputs.get(message.messageId) ?? { text: null }),
      };
    });
  });

  const saveContextCheckpoint = Effect.fn("SilanStore.saveContextCheckpoint")(function* (
    scope: SilanRunScope,
    epoch: number,
    previous: number,
    sources: ReadonlyArray<SilanContextTurn>,
    next: SilanCheckpoint,
    minEpoch?: number,
  ) {
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        if ((yield* readEpoch(scope)) !== epoch) return false;
        const existing = yield* recentContextTurns(scope, {
          after: previous,
          before: next.through + 1,
          limit: sources.length + 1,
          forSummary: true,
          ...(minEpoch === undefined ? {} : { minEpoch }),
        });
        return yield* runs.saveCheckpoint(scope, epoch, previous, sources, existing, next);
      }),
    );
  });

  const prepare = Effect.fn("SilanStore.prepare")(function* (
    owner: SilanOwner,
    conversationId: SilanConversationId,
    existingConversationId: SilanConversationId | undefined,
    message: UserMessage | undefined,
    prepareRun: PrepareRun,
  ) {
    if (!message) return undefined;
    const hasAttachments = (message.attachments?.length ?? 0) > 0;
    if (!message.runRequest && !hasAttachments) return undefined;
    const claimed = yield* claimConversationAttachments(
      attachmentServices,
      conversationId,
      message.attachments,
    );
    if (!message.runRequest) {
      return {
        attachments: claimed.attachments,
        claimedPaths: claimed.claimedPaths,
        run: undefined,
      };
    }
    const preparedRun = yield* Effect.gen(function* () {
      const request = decodeRunRequest(message.runRequest);
      if (Option.isNone(request)) {
        return yield* new SilanRunRequestError({ reason: "invalidMaterials" });
      }
      const epoch = yield* readEpoch(owner);
      const references: SilanMaterial[] = [];
      for (const reference of request.value.materialReferences ?? []) {
        if (!existingConversationId) {
          return yield* new SilanRunRequestError({ reason: "invalidMaterials" });
        }
        const runScope = { ...owner, conversationId: existingConversationId };
        const found = yield* runs
          .referenceMaterial(runScope, epoch, reference)
          .pipe(Effect.mapError(() => new SilanRunRequestError({ reason: "invalidMaterials" })));
        if (
          !found ||
          !(yield* readRunInput(runScope, found.inputMessageId)) ||
          references.some(({ materialId }) => materialId === found.material.materialId)
        ) {
          return yield* new SilanRunRequestError({ reason: "invalidMaterials" });
        }
        references.push(found.material);
      }
      return {
        materials: yield* prepareRun(request.value, references, claimed.attachments),
        referenceEpoch: references.length > 0 ? epoch : undefined,
        ...(request.value.model === undefined ? {} : { model: request.value.model }),
        ...(request.value.reasoningEffort === undefined
          ? {}
          : { reasoningEffort: request.value.reasoningEffort }),
      };
    }).pipe(
      Effect.onError(() =>
        releaseConversationAttachments(attachmentServices, claimed.claimedPaths),
      ),
    );
    return {
      attachments: claimed.attachments,
      claimedPaths: claimed.claimedPaths,
      run: preparedRun,
    };
  });

  const queueRun = Effect.fn("SilanStore.queueRun")(function* (
    owner: SilanOwner,
    caller: SilanCaller,
    message: SilanConversationMessage,
    prepared: NonNullable<Effect.Success<ReturnType<typeof prepare>>>["run"] | undefined,
    steeringRunId?: SilanRunId,
  ) {
    if (!prepared) return {};
    if (!caller) return yield* new SilanAccessDeniedError({});
    yield* resolveRunOwner(caller.sessionId);
    const epoch = yield* readEpoch(owner);
    if (prepared.referenceEpoch !== undefined && prepared.referenceEpoch !== epoch) {
      return yield* new SilanRunRequestError({ reason: "invalidMaterials" });
    }
    const overrides =
      prepared.model !== undefined || prepared.reasoningEffort !== undefined
        ? {
            ...(prepared.model === undefined ? {} : { model: prepared.model }),
            ...(prepared.reasoningEffort === undefined
              ? {}
              : { reasoningEffort: prepared.reasoningEffort }),
          }
        : undefined;
    const id = yield* runs.insert(
      message,
      caller.sessionId,
      epoch,
      prepared.materials,
      steeringRunId,
      overrides,
    );
    yield* outbox.enqueue("foreground", id, id);
    return { runId: id };
  });

  const validateWellFormed = Effect.fn("SilanStore.validateWellFormed")(function* (
    values: ReadonlyArray<string | undefined>,
  ) {
    if (values.some((value) => value !== undefined && !isWellFormedUnicode(value))) {
      return yield* new SilanValidationError({ reason: "invalidUnicode" });
    }
  });

  const conversationColumns = sql`
    c.environment_id AS environmentId, c.owner_scope AS ownerScope, c.conversation_id AS id,
    c.space_id AS spaceId, c.created_by_principal_id AS createdByPrincipalId, c.title AS title,
    c.lifecycle AS lifecycle, c.revision AS revision, c.message_count AS messageCount,
    c.last_message_at AS lastMessageAt, c.created_at AS createdAt, c.updated_at AS updatedAt,
    c.provenance_json AS provenanceJson
  `;
  const messageColumns = sql`
    environment_id AS environmentId, owner_scope AS ownerScope, conversation_id AS conversationId,
    message_id AS id, author_principal_id AS authorPrincipalId, kind, ordinal, content, lifecycle,
    revision, created_at AS createdAt, updated_at AS updatedAt,
    attachments_json AS attachmentsJson,
    client_metadata_json AS clientMetadataJson, provenance_json AS provenanceJson,
    EXISTS (
      SELECT 1 FROM silan_runs r
      WHERE r.environment_id = silan_conversation_messages.environment_id
        AND r.conversation_id = silan_conversation_messages.conversation_id
        AND r.input_message_id = silan_conversation_messages.message_id
        AND r.steering_run_id IS NOT NULL
    ) AS wasSteering
  `;

  const readSequence = Effect.fn("SilanStore.readSequence")(function* (owner: SilanOwner) {
    const [row] = yield* sql<{ readonly sequence: number }>`
      SELECT event_sequence AS sequence FROM silan_scope_states
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
    `;
    return row?.sequence ?? 0;
  });

  const nextScopeEventSequence = Effect.fn("SilanStore.nextScopeEventSequence")(function* (
    owner: SilanOwner,
    now: string,
  ) {
    const [row] = yield* sql<{ readonly sequence: number }>`
      INSERT INTO silan_scope_states (
        environment_id, owner_scope, owner_principal_id, scope_context_epoch, event_sequence, created_at, updated_at
      ) VALUES (${owner.environmentId}, ${owner.ownerScope}, ${owner.principalId}, 0, 1, ${now}, ${now})
      ON CONFLICT (environment_id, owner_scope) DO UPDATE
      SET event_sequence = event_sequence + 1, updated_at = max(updated_at, excluded.updated_at)
      RETURNING event_sequence AS sequence
    `;
    if (!row) return yield* Effect.die(new Error("Silan scope sequence update returned no row."));
    return row.sequence;
  });

  const readConversation = Effect.fn("SilanStore.readConversation")(function* (
    owner: SilanOwner,
    conversationId: SilanConversationId,
  ) {
    const [row] = yield* sql<{ readonly provenanceJson: string | null }>`
      SELECT ${conversationColumns} FROM silan_conversations c
      WHERE c.environment_id = ${owner.environmentId} AND c.owner_scope = ${owner.ownerScope}
        AND c.conversation_id = ${conversationId}
    `;
    if (!row) return yield* new SilanConversationNotFoundError({ conversationId });
    return conversationFromRow({
      ...row,
      ...(row.provenanceJson === null ? {} : { provenance: decodeProvenance(row.provenanceJson) }),
    });
  });

  const insertCommittedMessage = Effect.fn("SilanStore.insertCommittedMessage")(function* (
    owner: SilanOwner,
    conversation: SilanConversation,
    content: string,
    attachments: ReadonlyArray<ChatAttachment> | undefined,
    clientMetadata: typeof SilanMessageClientMetadata.Type | undefined,
    now: string,
    sequence: number,
  ) {
    const message: SilanConversationMessage = {
      content,
      ...(attachments && attachments.length > 0 ? { attachments } : {}),
      ...(clientMetadata ? { clientMetadata } : {}),
      id: SilanMessageId.make(yield* random.uuidV4()),
      conversationId: conversation.id,
      environmentId: owner.environmentId,
      ownerScope: owner.ownerScope,
      authorPrincipalId: owner.principalId,
      kind: "user",
      ordinal: conversation.messageCount,
      lifecycle: "active",
      revision: SilanRevision.make(1),
      createdAt: now,
      updatedAt: now,
    };
    if (message.attachments && message.attachments.length > 0) {
      yield* sql`
        INSERT INTO silan_conversation_messages (
          environment_id, owner_scope, conversation_id, message_id, author_principal_id,
          kind, ordinal, sequence, content, attachments_json, client_metadata_json, lifecycle,
          revision, created_at, updated_at
        ) VALUES (
          ${message.environmentId}, ${message.ownerScope}, ${message.conversationId}, ${message.id},
          ${message.authorPrincipalId}, ${message.kind}, ${message.ordinal}, ${sequence}, ${message.content},
          ${encodeAttachments(message.attachments)},
          ${message.clientMetadata ? encodeClientMetadata(message.clientMetadata) : null},
          ${message.lifecycle}, ${message.revision}, ${now}, ${now}
        )
      `;
    } else {
      yield* sql`
        INSERT INTO silan_conversation_messages (
          environment_id, owner_scope, conversation_id, message_id, author_principal_id,
          kind, ordinal, sequence, content, client_metadata_json, lifecycle, revision, created_at, updated_at
        ) VALUES (
          ${message.environmentId}, ${message.ownerScope}, ${message.conversationId}, ${message.id},
          ${message.authorPrincipalId}, ${message.kind}, ${message.ordinal}, ${sequence}, ${message.content},
          ${message.clientMetadata ? encodeClientMetadata(message.clientMetadata) : null},
          ${message.lifecycle}, ${message.revision}, ${now}, ${now}
        )
      `;
    }
    return message;
  });

  const pinMessageClientMetadata = Effect.fn("SilanStore.pinMessageClientMetadata")(function* (
    owner: SilanOwner,
    input: Pick<UserMessage, "clientMetadata" | "noteReference">,
    pinNote: PinNote,
  ) {
    const reference = input.noteReference;
    const revision =
      reference && Option.isSome(decodeNoteReference(reference))
        ? yield* pinNote(owner, reference)
        : undefined;
    if (reference && !revision) {
      return yield* new SilanValidationError({ reason: "invalidNoteReference" });
    }
    return input.clientMetadata || revision
      ? {
          ...(input.clientMetadata?.clientMessageId
            ? { clientMessageId: input.clientMetadata.clientMessageId }
            : {}),
          ...(input.clientMetadata?.surface ? { surface: input.clientMetadata.surface } : {}),
          ...(input.clientMetadata?.timeZone ? { timeZone: input.clientMetadata.timeZone } : {}),
          ...(input.clientMetadata?.uiLocale ? { uiLocale: input.clientMetadata.uiLocale } : {}),
          ...(reference && revision ? { noteReference: { ...reference, revision } } : {}),
        }
      : undefined;
  });

  const insertMessage = Effect.fn("SilanStore.insertMessage")(function* (
    owner: SilanOwner,
    conversation: SilanConversation,
    input: UserMessage,
    attachments: ReadonlyArray<ChatAttachment> | undefined,
    pinNote: PinNote,
    now: string,
    sequence: number,
  ) {
    const clientMetadata = yield* pinMessageClientMetadata(owner, input, pinNote);
    return yield* insertCommittedMessage(
      owner,
      conversation,
      input.content,
      attachments,
      clientMetadata,
      now,
      sequence,
    );
  });

  const withReceipt = Effect.fn("SilanStore.withReceipt")(function* <
    A extends Pick<SilanCreateConversationResult, "receipt">,
    E,
    P,
    PE,
  >(
    owner: SilanOwner,
    authorize: Effect.Effect<unknown, SilanAccessDeniedError>,
    operation: SilanOperation,
    commandId: CommandId,
    fingerprint: ReadonlyArray<unknown>,
    codec: Schema.Codec<A, string>,
    revisionOf: (result: Omit<A, "receipt">) => SilanRevision,
    prepareMutation: Effect.Effect<P, PE> | undefined,
    mutate: (
      now: string,
      eventSequence: Effect.Effect<number, SqlError.SqlError>,
      prepared: Effect.Effect<P | undefined, PE>,
    ) => Effect.Effect<Omit<A, "receipt"> & { readonly unchanged?: true }, E>,
    synchronizeCommit?: <E2>(
      effect: Effect.Effect<Committed<A>, E2>,
    ) => Effect.Effect<Committed<A>, E2>,
    onPrepareAbandoned?: (prepared: P) => Effect.Effect<void>,
  ) {
    const payload = yield* encodeFingerprint(fingerprint).pipe(Effect.orDie);
    const payloadDigest = yield* digest.digestHex(Digest.sha256, encoder.encode(payload));

    const readReceipt = Effect.gen(function* () {
      const [existing] = yield* sql<{
        readonly operation: string;
        readonly payloadDigest: string;
        readonly result: string;
      }>`
        SELECT operation, payload_digest AS payloadDigest, result_json AS result
        FROM silan_command_receipts
        WHERE environment_id = ${owner.environmentId} AND principal_id = ${owner.principalId}
          AND target_scope = ${owner.ownerScope} AND command_id = ${commandId}
      `;
      if (!existing) return undefined;
      if (existing.operation !== operation || existing.payloadDigest !== payloadDigest) {
        return yield* new SilanCommandConflictError({ commandId });
      }
      const result = yield* Schema.decodeEffect(codec)(existing.result).pipe(Effect.orDie);
      return { result, replayed: true, sequence: 0 };
    });
    let prepared: Effect.Effect<P | undefined, PE> = Effect.undefined;
    let preparedValue: P | undefined;
    if (prepareMutation) {
      const existing = yield* NodeSqliteClient.readOnly(
        sql.withTransaction(authorize.pipe(Effect.andThen(readReceipt))),
      );
      if (existing) return existing;
      const outcome = yield* Effect.result(prepareMutation);
      if (Result.isSuccess(outcome)) preparedValue = outcome.success;
      prepared = Effect.fromResult(outcome);
    }

    const commit = sql.withTransaction(
      Effect.gen(function* () {
        yield* authorize;
        const replay = yield* readReceipt;
        if (replay) return replay;
        const now = DateTime.formatIso(yield* DateTime.now);
        let reservedSequence = operation === "stopRun" ? 0 : undefined;
        const eventSequence = Effect.gen(function* () {
          return (reservedSequence ??= yield* nextScopeEventSequence(owner, now));
        });
        // Notes can be written before a conversation creates the scope state.
        if (
          operation !== "mutateUnderstanding" &&
          operation !== "mutateMatter" &&
          operation !== "mutateSpace" &&
          operation !== "mutateQueue"
        ) {
          yield* eventSequence;
        }
        const result = yield* mutate(now, eventSequence, prepared);
        const { unchanged, ...data } = result;
        const sequence = unchanged ? 0 : yield* eventSequence;
        const committed = {
          ...data,
          receipt: {
            commandId,
            environmentId: owner.environmentId,
            principalId: owner.principalId,
            targetScope: owner.ownerScope,
            operation,
            committedAt: now,
            revision: revisionOf(result),
          },
        };
        const encoded = yield* Schema.encodeUnknownEffect(codec)(committed).pipe(Effect.orDie);
        yield* sql`
          INSERT INTO silan_command_receipts (
            environment_id, principal_id, target_scope, command_id, operation, payload_digest, result_json
          ) VALUES (
            ${owner.environmentId}, ${owner.principalId}, ${owner.ownerScope}, ${commandId},
            ${operation}, ${payloadDigest}, ${encoded}
          )
        `;
        const action = yield* SilanJournalCommand;
        if (action?.commandId === commandId) {
          const [updated] = yield* sql`
            UPDATE silan_action_journal SET state = 'committed'
            WHERE command_id = ${commandId} AND principal_id = ${owner.principalId} AND state = 'executing'
              AND run_id = ${action.job.runId} AND lease = ${action.job.lease}
              AND EXISTS (SELECT 1 FROM silan_runs WHERE run_id = ${action.job.runId}
                AND environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
                AND status = 'running' AND lease = ${action.job.lease})
            RETURNING command_id
          `;
          if (!updated) return yield* new SilanAccessDeniedError({});
        }
        return {
          result: yield* Schema.decodeEffect(codec)(encoded).pipe(Effect.orDie),
          replayed: false,
          sequence,
        };
      }),
    );
    const committed = yield* (synchronizeCommit?.(commit) ?? commit).pipe(
      Effect.onError(() =>
        preparedValue !== undefined && onPrepareAbandoned
          ? onPrepareAbandoned(preparedValue)
          : Effect.void,
      ),
    );
    if (committed.replayed && preparedValue !== undefined && onPrepareAbandoned) {
      yield* onPrepareAbandoned(preparedValue);
    }
    return committed;
  });

  const readSnapshot = Effect.fn("SilanStore.readSnapshot")(
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      NodeSqliteClient.readOnly(sql.withTransaction(effect)).pipe(
        Effect.catchTags({ SqlError: Effect.die }),
      ),
  );

  const commitWork: CommitWork = Effect.fn("SilanStore.commitWork")(
    function* (authorize, operation, commandId, fingerprint, mutate, prepare) {
      const owner = yield* authorize;
      return yield* withReceipt(
        owner,
        authorize,
        operation,
        commandId,
        fingerprint,
        workReceiptJson,
        ({ work }) => work.revision,
        prepare,
        (now, _sequence, prepared) => mutate(owner, now, prepared),
      );
    },
    Effect.catchTags({ SqlError: () => Effect.fail(new SilanWorkError({ reason: "failed" })) }),
  );

  const commitBotCommand: SilanStore["Service"]["commitBotCommand"] = Effect.fn(
    "SilanStore.commitBotCommand",
  )(function* (options) {
    const owner = yield* options.authorize;
    return yield* withReceipt(
      owner,
      options.authorize,
      options.operation,
      options.commandId,
      options.fingerprint,
      options.codec,
      options.revisionOf,
      options.prepare,
      (now, _sequence, prepared) => options.mutate(owner, now, prepared),
    );
  });

  const commitNotes = Effect.fn("SilanStore.commitNotes")(
    function* (
      authorize: Effect.Effect<SilanOwner, SilanAccessDeniedError>,
      command: {
        readonly commandId: CommandId;
        readonly objectId: SilanWorkObjectId;
        readonly fingerprint: ReadonlyArray<unknown>;
      },
      actor: SilanNoteActor,
      mutate: (
        owner: SilanOwner,
        now: string,
      ) => Effect.Effect<
        Omit<SilanMutateNotesResult, "receipt">,
        SilanNoteMutationError | SqlError.SqlError
      >,
    ) {
      const owner = yield* authorize;
      return yield* withReceipt(
        owner,
        authorize,
        "mutateNotes",
        command.commandId,
        [actor, ...command.fingerprint],
        notesReceiptJson,
        (result) =>
          SilanRevision.make(Math.max(...result.changes.map((change) => change.revision))),
        undefined,
        (now) => mutate(owner, now),
      );
    },
    (effect, _authorize, { objectId }) =>
      effect.pipe(
        Effect.catchTags({
          SqlError: () => Effect.fail(new SilanNoteError({ objectId, reason: "saveFailed" })),
        }),
      ),
  );

  const commitUnderstanding = Effect.fn("SilanStore.commitUnderstanding")(
    function* (
      authorize: Effect.Effect<SilanOwner, SilanAccessDeniedError>,
      input: SilanMutateUnderstandingInput,
      actor: "client" | "silan",
      mutate: (
        owner: SilanOwner,
        now: string,
        eventSequence: Effect.Effect<number, SqlError.SqlError>,
      ) => Effect.Effect<
        Omit<SilanMutateUnderstandingResult, "receipt"> & { readonly unchanged?: true },
        SilanUnderstandingError | SilanReadError | SqlError.SqlError
      >,
    ) {
      const owner = yield* authorize;
      const { change } = input;
      return yield* withReceipt(
        owner,
        authorize,
        "mutateUnderstanding",
        input.commandId,
        [
          input.conversationId,
          actor,
          change.action,
          "understandingId" in change ? [change.understandingId, change.expectedRevision] : null,
          change.action === "proposeRule"
            ? [
                change.sourceMessageId,
                change.ruleKey,
                change.ruleValue,
                change.origin,
                change.quote,
              ]
            : "sourceMessageId" in change
              ? [change.sourceMessageId, change.text, change.scope, change.origin]
              : null,
          "confirm" in change,
          ...("spaceId" in change ? [["space", change.spaceId]] : []),
          ...("matterId" in change ? [change.matterId] : []),
          ...("inferenceCategory" in change ? [change.inferenceCategory] : []),
          ...(change.action !== "proposeRule" && "quote" in change ? [change.quote] : []),
        ],
        Schema.fromJsonString(SilanMutateUnderstandingResult),
        (result) => result.understanding.revision,
        undefined,
        (now, eventSequence) => mutate(owner, now, eventSequence),
      );
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const commitMatter = Effect.fn("SilanStore.commitMatter")(
    function* (
      authorize: Effect.Effect<SilanOwner, SilanAccessDeniedError>,
      { change, conversationId, commandId }: SilanMutateMatterInput,
      actor: "client" | "silan",
      mutate: (
        owner: SilanOwner,
        now: string,
      ) => Effect.Effect<
        Omit<SilanMutateMatterResult, "receipt"> & { readonly unchanged?: true },
        SilanMatterError | SilanReadError
      >,
    ) {
      const owner = yield* authorize;
      return yield* withReceipt(
        owner,
        authorize,
        "mutateMatter",
        commandId,
        [
          conversationId,
          actor,
          change.action,
          "matterId" in change ? [change.matterId, change.expectedRevision] : null,
          "title" in change ? [change.title, change.summary, change.openQuestion] : null,
          "sourceMessageId" in change ? change.sourceMessageId : null,
          change.action === "create" ? [change.origin, change.linkConversation ?? true] : null,
        ],
        Schema.fromJsonString(SilanMutateMatterResult),
        (result) => result.matter.revision,
        undefined,
        (now) => mutate(owner, now),
      );
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const commitMemory = Effect.fn("SilanStore.commitMemory")(
    function* (
      authorize: Effect.Effect<SilanOwner, SilanAccessDeniedError>,
      input: SilanMutateMemoryInput,
      actor: "client" | "silan",
      mutate: (
        owner: SilanOwner,
        now: string,
      ) => Effect.Effect<
        Omit<SilanMutateMemoryResult, "receipt">,
        SilanMemoryError | SilanReadError
      >,
    ) {
      const owner = yield* authorize;
      const { change } = input;
      const reference = "reference" in change ? change.reference : undefined;
      const spaceId = "spaceId" in change ? change.spaceId : undefined;
      return yield* withReceipt(
        owner,
        authorize,
        "mutateMemory",
        input.commandId,
        [
          input.conversationId,
          actor,
          change.action,
          "memoryId" in change ? [change.memoryId, change.expectedRevision] : null,
          "text" in change ? [change.text, change.kind, change.sourceMessageId] : null,
          "origin" in change ? change.origin : null,
          reference ? [reference.kind, reference.id, reference.revision] : null,
          ...(reference === null ? [["clearReference"]] : []),
          ...(spaceId !== undefined ? [["space", spaceId]] : []),
        ],
        Schema.fromJsonString(SilanMutateMemoryResult),
        (result) => result.revision,
        undefined,
        (now) => mutate(owner, now),
      );
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const forkConversation = Effect.fn("SilanStore.forkConversation")(
    function* (
      caller: SilanCaller,
      input: SilanForkConversationInput,
      copyReferences: (
        scope: SilanRunScope,
        forkId: SilanConversationId,
        ordinal: number,
      ) => Effect.Effect<void>,
    ) {
      const owner = yield* resolveOwnerPrincipal(caller);
      yield* validateWellFormed([input.commandId, input.conversationId, input.messageId]);
      return yield* withReceipt(
        owner,
        resolveOwnerPrincipal(caller),
        "forkConversation",
        input.commandId,
        [input.conversationId, input.messageId, input.includeReply ?? false],
        createReceiptJson,
        (result) => result.conversation.revision,
        undefined,
        (now, eventSequence) =>
          Effect.gen(function* () {
            const source = yield* readConversation(owner, input.conversationId);
            const scope = { ...owner, conversationId: source.id };
            const anchor = yield* readMessageEvidence(scope, input.messageId);
            if (!anchor) return yield* new SilanValidationError({ reason: "messageNotFound" });
            const boundary = yield* runs.forkBoundary(scope, input.messageId);
            if (input.includeReply && !boundary) {
              return yield* new SilanValidationError({ reason: "runNotFound" });
            }
            const ordinal = input.includeReply ? boundary!.ordinal : anchor.ordinal;
            const sequence = yield* eventSequence;
            const id = SilanConversationId.make(yield* random.uuidV4());
            const [page] = yield* sql<{ count: number; last: string }>`
            SELECT count(*) AS count, max(created_at) AS last FROM silan_conversation_messages
            WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
              AND conversation_id = ${source.id} AND lifecycle = 'active' AND ordinal <= ${ordinal}
          `;
            const conversation: SilanConversation = {
              environmentId: owner.environmentId,
              ownerScope: owner.ownerScope,
              id,
              spaceId: source.spaceId ?? null,
              createdByPrincipalId: owner.principalId,
              title: source.title,
              lifecycle: "active",
              revision: SilanRevision.make(1),
              messageCount: page!.count,
              lastMessageAt: page!.last,
              createdAt: now,
              updatedAt: now,
            };
            yield* sql`
            INSERT INTO silan_conversations (
              environment_id, owner_scope, conversation_id, space_id, created_by_principal_id, title, lifecycle,
              revision, message_count, last_message_at, created_sequence, created_at, updated_at
            ) VALUES (${owner.environmentId}, ${owner.ownerScope}, ${id}, ${conversation.spaceId ?? null}, ${owner.principalId},
              ${conversation.title}, 'active', 1, ${conversation.messageCount},
              ${conversation.lastMessageAt}, ${sequence}, ${now}, ${now})
          `;
            yield* sql`
            INSERT INTO silan_conversation_messages (
              environment_id, owner_scope, conversation_id, message_id, author_principal_id,
              kind, ordinal, sequence, content, attachments_json, lifecycle, revision, created_at, updated_at
            ) SELECT environment_id, owner_scope, ${id}, lower(hex(randomblob(16))), author_principal_id,
              kind, row_number() OVER (ORDER BY ordinal), ${sequence}, content, attachments_json, 'active', 1, created_at, ${now}
            FROM silan_conversation_messages
            WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
              AND conversation_id = ${source.id} AND lifecycle = 'active' AND ordinal <= ${ordinal}
          `;
            yield* runs.copyForkDialogue(scope, id, ordinal, input.includeReply ?? false);
            yield* copyReferences(scope, id, ordinal);
            return { conversation };
          }),
      );
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const ensureSpaceExists = Effect.fn("SilanStore.ensureSpaceExists")(function* (
    owner: SilanOwner,
    spaceId: SilanSpaceId | null | undefined,
  ) {
    if (spaceId === undefined || spaceId === null) return;
    const [row] = yield* sql`
      SELECT 1 FROM silan_spaces
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
        AND space_id = ${spaceId} AND status <> 'candidate'
      LIMIT 1
    `;
    if (!row) return yield* new SilanValidationError({ reason: "spaceNotFound" });
  });

  const createConversation = Effect.fn("SilanStore.createConversation")(
    function* (
      caller: SilanCaller,
      input: SilanCreateConversationInput,
      prepareRun: PrepareRun,
      pinNote: PinNote,
    ) {
      const owner = yield* resolveOwnerPrincipal(caller);
      yield* validateWellFormed([
        input.commandId,
        input.conversationId,
        input.spaceId ?? undefined,
        input.title,
        input.initialMessage?.content,
        input.initialMessage?.clientMetadata?.clientMessageId,
      ]);
      if (
        input.initialMessage &&
        !/\S/u.test(input.initialMessage.content) &&
        !(input.initialMessage.attachments && input.initialMessage.attachments.length > 0)
      ) {
        return yield* new SilanValidationError({ reason: "invalidAttachments" });
      }
      const conversationId =
        input.conversationId ?? SilanConversationId.make(yield* random.uuidV4());
      return yield* withReceipt(
        owner,
        resolveOwnerPrincipal(caller),
        "createConversation",
        input.commandId,
        [
          input.conversationId,
          input.title,
          input.initialMessage && messageFingerprint(input.initialMessage),
          ...(input.spaceId === undefined ? [] : [["space", input.spaceId]]),
        ],
        createReceiptJson,
        (result) => result.conversation.revision,
        prepare(owner, conversationId, undefined, input.initialMessage, prepareRun),
        (now, eventSequence, prepared) =>
          Effect.gen(function* () {
            yield* ensureSpaceExists(owner, input.spaceId);
            const sequence = yield* eventSequence;
            const conversation: SilanConversation = {
              id: conversationId,
              environmentId: owner.environmentId,
              ownerScope: owner.ownerScope,
              spaceId: input.spaceId ?? null,
              createdByPrincipalId: owner.principalId,
              title: input.title ?? null,
              lifecycle: "active",
              revision: SilanRevision.make(1),
              messageCount: input.initialMessage ? 1 : 0,
              lastMessageAt: input.initialMessage ? now : null,
              createdAt: now,
              updatedAt: now,
            };
            const [inserted] =
              conversation.spaceId !== null && conversation.spaceId !== undefined
                ? yield* sql`
          INSERT INTO silan_conversations (
            environment_id, owner_scope, conversation_id, space_id, created_by_principal_id, title, lifecycle,
            revision, message_count, last_message_at, created_sequence, created_at, updated_at
          ) VALUES (
            ${conversation.environmentId}, ${conversation.ownerScope}, ${conversation.id},
            ${conversation.spaceId}, ${conversation.createdByPrincipalId}, ${conversation.title}, ${conversation.lifecycle},
            ${conversation.revision}, ${conversation.messageCount}, ${conversation.lastMessageAt},
            ${sequence}, ${now}, ${now}
          )
          ON CONFLICT (environment_id, conversation_id) DO NOTHING
          RETURNING conversation_id
        `
                : yield* sql`
          INSERT INTO silan_conversations (
            environment_id, owner_scope, conversation_id, created_by_principal_id, title, lifecycle,
            revision, message_count, last_message_at, created_sequence, created_at, updated_at
          ) VALUES (
            ${conversation.environmentId}, ${conversation.ownerScope}, ${conversation.id},
            ${conversation.createdByPrincipalId}, ${conversation.title}, ${conversation.lifecycle},
            ${conversation.revision}, ${conversation.messageCount}, ${conversation.lastMessageAt},
            ${sequence}, ${now}, ${now}
          )
          ON CONFLICT (environment_id, conversation_id) DO NOTHING
          RETURNING conversation_id
        `;
            if (!inserted) return yield* new SilanValidationError({ reason: "conversationExists" });
            if (!input.initialMessage) return { conversation };
            const preparedMessage = yield* prepared;
            const message = yield* insertMessage(
              owner,
              conversation,
              input.initialMessage,
              preparedMessage?.attachments,
              pinNote,
              now,
              sequence,
            );
            return {
              conversation,
              message,
              ...(yield* queueRun(owner, caller, message, preparedMessage?.run)),
            };
          }),
        undefined,
        (prepared) =>
          prepared
            ? releaseConversationAttachments(attachmentServices, prepared.claimedPaths)
            : Effect.void,
      );
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const appendUserMessage = Effect.fn("SilanStore.appendUserMessage")(
    function* (
      caller: SilanCaller,
      input: SilanAppendUserMessageInput,
      prepareRun: PrepareRun,
      pinNote: PinNote,
      synchronizeCommit: SynchronizeCommit,
    ) {
      const owner = yield* resolveOwnerPrincipal(caller);
      const continuation = "continueFromRunId" in input ? input.continueFromRunId : undefined;
      const userMessage = "content" in input ? input : undefined;
      yield* validateWellFormed([
        input.commandId,
        input.conversationId,
        continuation,
        userMessage?.content,
        userMessage?.clientMetadata?.clientMessageId,
      ]);
      if (
        userMessage &&
        !/\S/u.test(userMessage.content) &&
        !(userMessage.attachments && userMessage.attachments.length > 0)
      ) {
        return yield* new SilanValidationError({ reason: "invalidAttachments" });
      }
      return yield* withReceipt(
        owner,
        resolveOwnerPrincipal(caller),
        "appendUserMessage",
        input.commandId,
        [
          input.conversationId,
          input.expectedRevision,
          userMessage ? messageFingerprint(userMessage) : ["continue", continuation],
        ],
        appendReceiptJson,
        (result) => result.conversation.revision,
        userMessage
          ? prepare(owner, input.conversationId, input.conversationId, userMessage, prepareRun)
          : undefined,
        (now, eventSequence, prepared) =>
          Effect.gen(function* () {
            const sequence = yield* eventSequence;
            const current = yield* readConversation(owner, input.conversationId);
            if (current.revision !== input.expectedRevision) {
              return yield* new SilanRevisionConflictError({
                conversationId: current.id,
                expectedRevision: input.expectedRevision,
                actualRevision: current.revision,
              });
            }
            if (current.lifecycle === "archived") {
              return yield* new SilanValidationError({ reason: "conversationArchived" });
            }
            const scope = { ...owner, conversationId: current.id };
            if (continuation !== undefined && (yield* runs.active(scope))) {
              return yield* new SilanRunRequestError({ reason: "busy" });
            }
            const preparedMessage = yield* prepared;
            const runnable = preparedMessage?.run;
            const queue = runnable ? yield* runs.queueState(scope) : undefined;
            if (queue && queue.count >= MAX_QUEUED_RUNS) {
              return yield* new SilanRunRequestError({ reason: "busy" });
            }
            const updatedAt = now < current.updatedAt ? current.updatedAt : now;
            const conversation: SilanConversation = {
              ...current,
              revision: SilanRevision.make(current.revision + 1),
              messageCount: current.messageCount + (userMessage ? 1 : 0),
              lastMessageAt: userMessage ? updatedAt : current.lastMessageAt,
              updatedAt,
            };
            yield* sql`
          UPDATE silan_conversations
          SET revision = ${conversation.revision}, message_count = ${conversation.messageCount},
            last_message_at = ${conversation.lastMessageAt}, updated_at = ${updatedAt}
          WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
            AND conversation_id = ${conversation.id}
        `;
            if (continuation !== undefined) {
              if (!caller) return yield* new SilanAccessDeniedError({});
              yield* resolveRunOwner(caller.sessionId);
              const epoch = yield* readEpoch(owner);
              // Pending summary jobs reference the run ID that is about to change.
              yield* outbox.retireRun(continuation);
              const continued = yield* runs.requeue(scope, continuation, caller.sessionId, epoch);
              if (!continued) {
                return yield* new SilanRunRequestError({ reason: "invalidContinuation" });
              }
              const [row] = yield* sql<MessageRow>`
                SELECT ${messageColumns} FROM silan_conversation_messages
                WHERE environment_id = ${scope.environmentId} AND owner_scope = ${scope.ownerScope}
                  AND conversation_id = ${scope.conversationId}
                  AND message_id = ${continued.inputMessageId} AND ordinal = ${current.messageCount}
                  AND lifecycle = 'active'
              `;
              if (!row) return yield* new SilanRunRequestError({ reason: "invalidContinuation" });
              yield* outbox.enqueue("foreground", continued.runId, continued.runId);
              return { conversation, message: decodeMessageRow(row), runId: continued.runId };
            }
            if (!userMessage) return yield* Effect.die("Missing Silan user message.");
            const inserted = yield* insertMessage(
              owner,
              conversation,
              userMessage,
              preparedMessage?.attachments,
              pinNote,
              updatedAt,
              sequence,
            );
            const steeringRunId = queue?.steeringRunId;
            const message = steeringRunId ? { ...inserted, steering: true as const } : inserted;
            return {
              conversation,
              message,
              ...(yield* queueRun(owner, caller, message, runnable, steeringRunId)),
            };
          }),
        synchronizeCommit,
        (prepared) =>
          prepared
            ? releaseConversationAttachments(attachmentServices, prepared.claimedPaths)
            : Effect.void,
      );
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const stopRun = Effect.fn("SilanStore.stopRun")(
    function* (
      caller: SilanCaller,
      input: SilanStopRunInput,
      beforeStop: Effect.Effect<void, SqlError.SqlError>,
    ) {
      const authorize = resolveOwnerPrincipal(caller);
      const owner = yield* authorize;
      yield* validateWellFormed([input.commandId, input.conversationId, input.runId]);
      return yield* withReceipt(
        owner,
        authorize,
        "stopRun",
        input.commandId,
        [input.conversationId, input.runId],
        stopReceiptJson,
        (result) => result.conversation.revision,
        undefined,
        () =>
          Effect.gen(function* () {
            const conversation = yield* readConversation(owner, input.conversationId);
            const scope = { ...owner, conversationId: conversation.id };
            yield* beforeStop;
            const stopped = yield* runs.stop(scope, input.runId);
            if (!stopped) return yield* new SilanValidationError({ reason: "runNotFound" });
            if (stopped.changed) yield* outbox.retireRun(input.runId);
            return { conversation, run: stopped.run };
          }),
      );
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const enqueuePreparedRun = Effect.fn("SilanStore.enqueuePreparedRun")(function* (
    owner: SilanOwner,
    sessionId: AuthSessionId,
    message: SilanConversationMessage,
    preparedRun: StoredPreparedRun | undefined,
  ) {
    if (!preparedRun) return {};
    const epoch = yield* readEpoch(owner);
    const overrides =
      preparedRun.model !== undefined || preparedRun.reasoningEffort !== undefined
        ? {
            ...(preparedRun.model === undefined ? {} : { model: preparedRun.model }),
            ...(preparedRun.reasoningEffort === undefined
              ? {}
              : { reasoningEffort: preparedRun.reasoningEffort }),
          }
        : undefined;
    const id = yield* runs.insert(
      message,
      sessionId,
      epoch,
      allPreparedMaterials(preparedRun),
      undefined,
      overrides,
    );
    yield* outbox.enqueue("foreground", id, id);
    return { runId: id };
  });

  const landMessageInConversation = Effect.fn("SilanStore.landMessageInConversation")(function* (
    owner: SilanOwner,
    current: SilanConversation,
    sessionId: AuthSessionId,
    payload: {
      readonly content: string;
      readonly attachments?: ReadonlyArray<ChatAttachment>;
      readonly clientMetadata?: typeof SilanMessageClientMetadata.Type;
      readonly preparedRun?: StoredPreparedRun;
    },
    now: string,
    sequence: number,
  ) {
    const updatedAt = now < current.updatedAt ? current.updatedAt : now;
    const conversation: SilanConversation = {
      ...current,
      revision: SilanRevision.make(current.revision + 1),
      messageCount: current.messageCount + 1,
      lastMessageAt: updatedAt,
      updatedAt,
    };
    yield* sql`
      UPDATE silan_conversations
      SET revision = ${conversation.revision}, message_count = ${conversation.messageCount},
        last_message_at = ${conversation.lastMessageAt}, updated_at = ${updatedAt}
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
        AND conversation_id = ${conversation.id}
    `;
    const message = yield* insertCommittedMessage(
      owner,
      conversation,
      payload.content,
      payload.attachments,
      payload.clientMetadata,
      updatedAt,
      sequence,
    );
    const { runId } = yield* enqueuePreparedRun(owner, sessionId, message, payload.preparedRun);
    return { conversation, message, ...(runId === undefined ? {} : { runId }) };
  });

  const listQueue = Effect.fn("SilanStore.listQueue")(
    function* (caller: SilanCaller, input: SilanListQueueInput) {
      const owner = yield* resolveOwnerPrincipal(caller);
      yield* validateWellFormed([input.conversationId]);
      return yield* NodeSqliteClient.readOnly(
        sql.withTransaction(
          Effect.gen(function* () {
            yield* resolveOwnerPrincipal(caller);
            const conversation = yield* readConversation(owner, input.conversationId);
            const rows = yield* listQueuedRows(sql, { ...owner, conversationId: conversation.id });
            return { queuedMessages: rows.map(toSilanQueuedMessage) };
          }),
        ),
      );
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const prepareQueueMutation = Effect.fn("SilanStore.prepareQueueMutation")(function* (
    owner: SilanOwner,
    conversationId: SilanConversationId,
    change: SilanQueueChange,
    prepareRun: PrepareRun,
  ) {
    if (change.action === "enqueue") {
      const hasAttachments = (change.attachments?.length ?? 0) > 0;
      if (!change.runRequest && !hasAttachments) return undefined;
      const claimed = yield* claimConversationAttachments(
        attachmentServices,
        conversationId,
        change.attachments,
      );
      if (!change.runRequest) {
        return {
          kind: "enqueue" as const,
          attachments: claimed.attachments,
          claimedPaths: claimed.claimedPaths,
          preparedRun: undefined,
          referenceEpoch: undefined,
        };
      }
      const preparedRun = yield* Effect.gen(function* () {
        const request = decodeRunRequest(change.runRequest);
        if (Option.isNone(request)) {
          return yield* new SilanRunRequestError({ reason: "invalidMaterials" });
        }
        const epoch = yield* readEpoch(owner);
        const references: SilanMaterial[] = [];
        for (const reference of request.value.materialReferences ?? []) {
          const runScope = { ...owner, conversationId };
          const found = yield* runs
            .referenceMaterial(runScope, epoch, reference)
            .pipe(Effect.mapError(() => new SilanRunRequestError({ reason: "invalidMaterials" })));
          if (
            !found ||
            !(yield* readRunInput(runScope, found.inputMessageId)) ||
            references.some(({ materialId }) => materialId === found.material.materialId)
          ) {
            return yield* new SilanRunRequestError({ reason: "invalidMaterials" });
          }
          references.push(found.material);
        }
        const materials = yield* prepareRun(request.value, references, undefined);
        const attachmentMaterials = yield* snapshotAttachmentMaterials(
          attachmentServices,
          claimed.attachments,
          random,
          digest,
        );
        return {
          preparedRun: {
            materials,
            ...(attachmentMaterials.length > 0 ? { attachmentMaterials } : {}),
            ...(request.value.model === undefined ? {} : { model: request.value.model }),
            ...(request.value.reasoningEffort === undefined
              ? {}
              : { reasoningEffort: request.value.reasoningEffort }),
          } satisfies StoredPreparedRun,
          referenceEpoch: references.length > 0 ? epoch : undefined,
        };
      }).pipe(
        Effect.onError(() =>
          releaseConversationAttachments(attachmentServices, claimed.claimedPaths),
        ),
      );
      return {
        kind: "enqueue" as const,
        attachments: claimed.attachments,
        claimedPaths: claimed.claimedPaths,
        preparedRun: preparedRun.preparedRun,
        referenceEpoch: preparedRun.referenceEpoch,
      };
    }
    if (change.action === "edit" && change.attachments !== undefined) {
      const claimed = yield* claimConversationAttachments(
        attachmentServices,
        conversationId,
        change.attachments,
      );
      const attachmentMaterials = yield* snapshotAttachmentMaterials(
        attachmentServices,
        claimed.attachments,
        random,
        digest,
      ).pipe(
        Effect.onError(() =>
          releaseConversationAttachments(attachmentServices, claimed.claimedPaths),
        ),
      );
      return {
        kind: "edit" as const,
        attachments: claimed.attachments ?? [],
        claimedPaths: claimed.claimedPaths,
        attachmentMaterials,
      };
    }
    return undefined;
  });

  const mutateQueue = Effect.fn("SilanStore.mutateQueue")(
    function* (
      caller: SilanCaller,
      input: SilanMutateQueueInput,
      prepareRun: PrepareRun,
      pinNote: PinNote,
      synchronizeCommit: SynchronizeQueueCommit,
    ) {
      const authorize = resolveOwnerPrincipal(caller);
      const owner = yield* authorize;
      const { change } = input;
      const unicodeValues: Array<string | undefined> = [input.commandId, input.conversationId];
      if (change.action === "enqueue") {
        unicodeValues.push(
          change.content,
          change.clientMetadata?.clientMessageId,
          change.clientMetadata?.timeZone,
          change.clientMetadata?.uiLocale,
        );
      } else if (change.action === "edit") {
        unicodeValues.push(change.queuedMessageId, change.content);
      } else if (change.action === "cancel") {
        unicodeValues.push(change.queuedMessageId);
      } else if (change.action === "reorder") {
        unicodeValues.push(change.queuedMessageId, change.beforeQueuedMessageId ?? undefined);
      } else if (change.action === "merge") {
        unicodeValues.push(...(change.queuedMessageIds ?? []), change.content);
      } else if (change.action === "sendNow") {
        unicodeValues.push(change.queuedMessageId);
      }
      yield* validateWellFormed(unicodeValues);
      if (
        change.action === "enqueue" &&
        !/\S/u.test(change.content) &&
        !(change.attachments && change.attachments.length > 0)
      ) {
        return yield* new SilanValidationError({ reason: "invalidAttachments" });
      }

      let messageSequence = 0;
      let queueSequence = 0;
      let stoppedRunIds: ReadonlyArray<SilanRunId> = [];
      let pathsToReleaseAfterCommit: ReadonlyArray<string> = [];
      let beforeStop: Effect.Effect<void, SqlError.SqlError> = Effect.void;
      const needsRunSync = change.action === "enqueue" || change.action === "sendNow";
      const needsPrepare =
        change.action === "enqueue" ||
        (change.action === "edit" && change.attachments !== undefined);

      const committed = yield* withReceipt(
        owner,
        authorize,
        "mutateQueue",
        input.commandId,
        [input.conversationId, queueChangeFingerprint(change)],
        queueReceiptJson,
        (result) =>
          result.conversation?.revision ?? result.queuedMessage?.revision ?? SilanRevision.make(1),
        needsPrepare
          ? prepareQueueMutation(owner, input.conversationId, change, prepareRun)
          : undefined,
        (now, eventSequence, prepared) =>
          Effect.gen(function* () {
            messageSequence = 0;
            queueSequence = 0;
            stoppedRunIds = [];
            pathsToReleaseAfterCommit = [];

            const current = yield* readConversation(owner, input.conversationId);
            if (current.lifecycle === "archived") {
              return yield* new SilanValidationError({ reason: "conversationArchived" });
            }
            const scope: SilanRunScope = { ...owner, conversationId: current.id };

            if (change.action === "enqueue") {
              if (!caller) return yield* new SilanAccessDeniedError({});
              yield* resolveRunOwner(caller.sessionId);
              const preparedData = yield* prepared;
              const preparedEnqueue = preparedData?.kind === "enqueue" ? preparedData : undefined;
              if (preparedEnqueue?.referenceEpoch !== undefined) {
                const epoch = yield* readEpoch(owner);
                if (preparedEnqueue.referenceEpoch !== epoch) {
                  return yield* new SilanRunRequestError({ reason: "invalidMaterials" });
                }
              }
              const clientMetadata = yield* pinMessageClientMetadata(owner, change, pinNote);
              const existing = yield* listQueuedRows(sql, scope);
              const mode = change.mode ?? "queue";
              if (mode === "interrupt") {
                yield* beforeStop;
                const stopped = yield* runs.stopActive(scope);
                for (const stoppedId of stopped.stoppedRunIds) {
                  yield* outbox.retireRun(stoppedId);
                }
                stoppedRunIds = stopped.stoppedRunIds;
                messageSequence = yield* eventSequence;
                const landed = yield* landMessageInConversation(
                  owner,
                  current,
                  caller.sessionId,
                  {
                    content: change.content,
                    ...(preparedEnqueue?.attachments
                      ? { attachments: preparedEnqueue.attachments }
                      : {}),
                    ...(clientMetadata ? { clientMetadata } : {}),
                    ...(preparedEnqueue?.preparedRun
                      ? { preparedRun: preparedEnqueue.preparedRun }
                      : {}),
                  },
                  now,
                  messageSequence,
                );
                return {
                  status: "dispatched" as const,
                  queuedMessages: existing.map(toSilanQueuedMessage),
                  conversation: landed.conversation,
                  message: landed.message,
                  ...(landed.runId === undefined ? {} : { runId: landed.runId }),
                  ...(stopped.interruptedRun === undefined
                    ? {}
                    : { interruptedRun: stopped.interruptedRun }),
                };
              }

              const hasActive = yield* runs.active(scope);
              if (!hasActive && existing.length === 0) {
                messageSequence = yield* eventSequence;
                const landed = yield* landMessageInConversation(
                  owner,
                  current,
                  caller.sessionId,
                  {
                    content: change.content,
                    ...(preparedEnqueue?.attachments
                      ? { attachments: preparedEnqueue.attachments }
                      : {}),
                    ...(clientMetadata ? { clientMetadata } : {}),
                    ...(preparedEnqueue?.preparedRun
                      ? { preparedRun: preparedEnqueue.preparedRun }
                      : {}),
                  },
                  now,
                  messageSequence,
                );
                return {
                  status: "dispatched" as const,
                  queuedMessages: [],
                  conversation: landed.conversation,
                  message: landed.message,
                  ...(landed.runId === undefined ? {} : { runId: landed.runId }),
                };
              }

              if (existing.length >= SILAN_QUEUE_MAX_ITEMS) {
                return yield* new SilanQueueError({ reason: "queueFull" });
              }
              const row: StoredQueuedRow = {
                id: SilanQueuedMessageId.make(yield* random.uuidV4()),
                environmentId: owner.environmentId,
                ownerScope: owner.ownerScope,
                conversationId: current.id,
                authorPrincipalId: owner.principalId,
                sessionId: caller.sessionId,
                position: existing.length + 1,
                revision: SilanRevision.make(1),
                content: change.content,
                ...(preparedEnqueue?.attachments && preparedEnqueue.attachments.length > 0
                  ? { attachments: preparedEnqueue.attachments }
                  : {}),
                ...(clientMetadata ? { clientMetadata } : {}),
                ...(preparedEnqueue?.preparedRun
                  ? { preparedRun: preparedEnqueue.preparedRun }
                  : {}),
                createdAt: now,
                updatedAt: now,
              };
              yield* insertQueuedRow(sql, row);
              queueSequence = yield* eventSequence;
              const queuedMessage = toSilanQueuedMessage(row);
              return {
                status: "queued" as const,
                queuedMessages: [...existing.map(toSilanQueuedMessage), queuedMessage],
                queuedMessage,
              };
            }

            if (change.action === "edit") {
              const rows = yield* listQueuedRows(sql, scope);
              const existing = rows.find((row) => row.id === change.queuedMessageId);
              if (!existing) {
                return yield* new SilanQueueError({ reason: "itemNotFound" });
              }
              if (existing.revision !== change.expectedRevision) {
                return yield* new SilanRevisionConflictError({
                  conversationId: current.id,
                  expectedRevision: change.expectedRevision,
                  actualRevision: existing.revision,
                });
              }
              const preparedData = yield* prepared;
              const preparedEdit = preparedData?.kind === "edit" ? preparedData : undefined;
              const nextAttachments =
                change.attachments !== undefined
                  ? (preparedEdit?.attachments ?? [])
                  : existing.attachments;
              if (!/\S/u.test(change.content) && !(nextAttachments && nextAttachments.length > 0)) {
                return yield* new SilanQueueError({ reason: "invalidChange" });
              }
              const nextPreparedRun: StoredPreparedRun | undefined =
                existing.preparedRun && change.attachments !== undefined
                  ? {
                      materials: existing.preparedRun.materials,
                      ...(preparedEdit && preparedEdit.attachmentMaterials.length > 0
                        ? { attachmentMaterials: preparedEdit.attachmentMaterials }
                        : {}),
                      ...(existing.preparedRun.model === undefined
                        ? {}
                        : { model: existing.preparedRun.model }),
                      ...(existing.preparedRun.reasoningEffort === undefined
                        ? {}
                        : { reasoningEffort: existing.preparedRun.reasoningEffort }),
                    }
                  : existing.preparedRun;
              const updatedRow: StoredQueuedRow = {
                id: existing.id,
                environmentId: existing.environmentId,
                ownerScope: existing.ownerScope,
                conversationId: existing.conversationId,
                authorPrincipalId: existing.authorPrincipalId,
                sessionId: existing.sessionId,
                position: existing.position,
                revision: SilanRevision.make(existing.revision + 1),
                content: change.content,
                ...(nextAttachments && nextAttachments.length > 0
                  ? { attachments: nextAttachments }
                  : {}),
                ...(existing.clientMetadata ? { clientMetadata: existing.clientMetadata } : {}),
                ...(nextPreparedRun ? { preparedRun: nextPreparedRun } : {}),
                createdAt: existing.createdAt,
                updatedAt: now < existing.updatedAt ? existing.updatedAt : now,
              };
              yield* updateQueuedRow(sql, updatedRow);
              if (change.attachments !== undefined && existing.attachments?.length) {
                const nextIds = new Set((nextAttachments ?? []).map((item) => item.id));
                const removed = existing.attachments.filter((item) => !nextIds.has(item.id));
                pathsToReleaseAfterCommit = yield* findUnreferencedAttachmentPaths(
                  sql,
                  attachmentServices,
                  scope,
                  removed,
                );
              }
              queueSequence = yield* eventSequence;
              const queuedMessage = toSilanQueuedMessage(updatedRow);
              return {
                status: "updated" as const,
                queuedMessages: rows.map((row) =>
                  row.id === updatedRow.id ? queuedMessage : toSilanQueuedMessage(row),
                ),
                queuedMessage,
              };
            }

            if (change.action === "cancel") {
              const rows = yield* listQueuedRows(sql, scope);
              const target = rows.find((row) => row.id === change.queuedMessageId);
              if (!target) {
                return yield* new SilanQueueError({ reason: "itemNotFound" });
              }
              if (
                change.expectedRevision !== undefined &&
                target.revision !== change.expectedRevision
              ) {
                return yield* new SilanRevisionConflictError({
                  conversationId: current.id,
                  expectedRevision: change.expectedRevision,
                  actualRevision: target.revision,
                });
              }
              yield* deleteQueuedRows(sql, scope, [target.id]);
              const remaining = yield* writePositions(
                sql,
                scope,
                rows.filter((row) => row.id !== target.id),
              );
              pathsToReleaseAfterCommit = yield* findUnreferencedAttachmentPaths(
                sql,
                attachmentServices,
                scope,
                target.attachments,
              );
              queueSequence = yield* eventSequence;
              return {
                status: "updated" as const,
                queuedMessages: remaining.map(toSilanQueuedMessage),
              };
            }

            if (change.action === "reorder") {
              const rows = yield* listQueuedRows(sql, scope);
              const reordered = yield* reorderQueuedRows(
                rows,
                change.queuedMessageId,
                change.beforeQueuedMessageId,
              );
              if (!reordered.changed) {
                return {
                  status: "updated" as const,
                  queuedMessages: rows.map(toSilanQueuedMessage),
                  queuedMessage: toSilanQueuedMessage(reordered.moved),
                  unchanged: true as const,
                };
              }
              const updated = yield* writePositions(sql, scope, reordered.ordered);
              queueSequence = yield* eventSequence;
              const movedRow =
                updated.find((row) => row.id === change.queuedMessageId) ?? reordered.moved;
              return {
                status: "updated" as const,
                queuedMessages: updated.map(toSilanQueuedMessage),
                queuedMessage: toSilanQueuedMessage(movedRow),
              };
            }

            if (change.action === "merge") {
              const rows = yield* listQueuedRows(sql, scope);
              const merged = yield* mergeQueuedRows(
                rows,
                change.queuedMessageIds,
                change.content,
                now,
              );
              yield* updateQueuedRow(sql, merged.anchor);
              yield* deleteQueuedRows(sql, scope, merged.removedIds);
              const compacted = yield* writePositions(sql, scope, merged.remaining);
              queueSequence = yield* eventSequence;
              const anchorRow =
                compacted.find((row) => row.id === merged.anchor.id) ?? merged.anchor;
              return {
                status: "updated" as const,
                queuedMessages: compacted.map(toSilanQueuedMessage),
                queuedMessage: toSilanQueuedMessage(anchorRow),
              };
            }

            // sendNow
            if (!caller) return yield* new SilanAccessDeniedError({});
            yield* resolveRunOwner(caller.sessionId);
            const rows = yield* listQueuedRows(sql, scope);
            const target =
              change.queuedMessageId !== undefined
                ? rows.find((row) => row.id === change.queuedMessageId)
                : rows[0];
            if (!target) {
              return yield* new SilanQueueError({ reason: "itemNotFound" });
            }
            yield* beforeStop;
            const stopped = yield* runs.stopActive(scope);
            for (const stoppedId of stopped.stoppedRunIds) {
              yield* outbox.retireRun(stoppedId);
            }
            stoppedRunIds = stopped.stoppedRunIds;
            yield* deleteQueuedRows(sql, scope, [target.id]);
            const remaining = yield* writePositions(
              sql,
              scope,
              rows.filter((row) => row.id !== target.id),
            );
            messageSequence = yield* eventSequence;
            const landed = yield* landMessageInConversation(
              owner,
              current,
              caller.sessionId,
              {
                content: target.content,
                ...(target.attachments ? { attachments: target.attachments } : {}),
                ...(target.clientMetadata ? { clientMetadata: target.clientMetadata } : {}),
                ...(target.preparedRun ? { preparedRun: target.preparedRun } : {}),
              },
              now,
              messageSequence,
            );
            queueSequence = yield* nextScopeEventSequence(owner, landed.conversation.updatedAt);
            return {
              status: "dispatched" as const,
              queuedMessages: remaining.map(toSilanQueuedMessage),
              conversation: landed.conversation,
              message: landed.message,
              ...(landed.runId === undefined ? {} : { runId: landed.runId }),
              ...(stopped.interruptedRun === undefined
                ? {}
                : { interruptedRun: stopped.interruptedRun }),
            };
          }),
        needsRunSync
          ? (commit) =>
              synchronizeCommit(
                (flush) => {
                  beforeStop = flush;
                  return commit;
                },
                () => stoppedRunIds,
              )
          : undefined,
        (prepared) =>
          prepared && prepared.claimedPaths.length > 0
            ? releaseConversationAttachments(attachmentServices, prepared.claimedPaths)
            : Effect.void,
      );

      if (!committed.replayed && pathsToReleaseAfterCommit.length > 0) {
        yield* releaseConversationAttachments(attachmentServices, pathsToReleaseAfterCommit);
      }

      return {
        ...committed,
        messageSequence: committed.replayed ? 0 : messageSequence,
        queueSequence: committed.replayed ? 0 : queueSequence,
      };
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const dispatchNextQueued = Effect.fn("SilanStore.dispatchNextQueued")(function* (
    scope: SilanRunScope,
  ) {
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          if (yield* runs.active(scope)) return undefined;
          const rows = yield* listQueuedRows(sql, scope);
          const head = rows[0];
          if (!head) return undefined;
          const authorized = yield* Effect.result(resolveRunOwner(head.sessionId));
          if (Result.isFailure(authorized)) return undefined;
          const owner = authorized.success;
          if (
            owner.environmentId !== scope.environmentId ||
            owner.ownerScope !== scope.ownerScope
          ) {
            return undefined;
          }
          const current = yield* readConversation(owner, scope.conversationId).pipe(
            Effect.catchTags({ SilanConversationNotFoundError: () => Effect.undefined }),
          );
          if (!current || current.lifecycle === "archived") return undefined;
          const now = DateTime.formatIso(yield* DateTime.now);
          yield* deleteQueuedRows(sql, scope, [head.id]);
          const remaining = yield* writePositions(sql, scope, rows.slice(1));
          const messageSequence = yield* nextScopeEventSequence(owner, now);
          const landed = yield* landMessageInConversation(
            owner,
            current,
            head.sessionId,
            {
              content: head.content,
              ...(head.attachments ? { attachments: head.attachments } : {}),
              ...(head.clientMetadata ? { clientMetadata: head.clientMetadata } : {}),
              ...(head.preparedRun ? { preparedRun: head.preparedRun } : {}),
            },
            now,
            messageSequence,
          );
          const queueSequence = yield* nextScopeEventSequence(owner, landed.conversation.updatedAt);
          return {
            conversation: landed.conversation,
            message: landed.message,
            queuedMessages: remaining.map(toSilanQueuedMessage),
            ...(landed.runId === undefined ? {} : { runId: landed.runId }),
            messageSequence,
            queueSequence,
          };
        }),
      )
      .pipe(Effect.catchTags({ SqlError: Effect.die }));
  });

  const setConversationTitle = Effect.fn("SilanStore.setConversationTitle")(
    function* (
      owner: SilanOwner,
      input: SilanSetConversationTitleInput,
      actor: "client" | "silan",
    ) {
      yield* validateWellFormed([input.commandId, input.conversationId, input.title]);
      return yield* withReceipt(
        owner,
        Effect.void,
        "setConversationTitle",
        input.commandId,
        [
          input.conversationId,
          input.expectedRevision,
          input.title,
          ...(actor === "silan" ? [actor] : []),
        ],
        titleReceiptJson,
        (result) => result.conversation.revision,
        undefined,
        (now) =>
          Effect.gen(function* () {
            const current = yield* readConversation(owner, input.conversationId);
            if (current.revision !== input.expectedRevision) {
              return yield* new SilanRevisionConflictError({
                conversationId: current.id,
                expectedRevision: input.expectedRevision,
                actualRevision: current.revision,
              });
            }
            if (current.lifecycle === "archived") {
              return yield* new SilanValidationError({ reason: "conversationArchived" });
            }
            if (actor === "silan") {
              const [custom] = yield* sql`
                SELECT 1 FROM silan_conversations
                WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
                  AND conversation_id = ${current.id} AND custom_title = 1
              `;
              if (custom) return yield* new SilanValidationError({ reason: "customTitle" });
            }
            const conversation = {
              ...current,
              title: input.title,
              revision: SilanRevision.make(current.revision + 1),
              updatedAt: now < current.updatedAt ? current.updatedAt : now,
            };
            yield* sql`
              UPDATE silan_conversations
              SET title = ${conversation.title}, custom_title = ${actor === "client" ? 1 : 0},
                revision = ${conversation.revision},
                updated_at = ${conversation.updatedAt}
              WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
                AND conversation_id = ${conversation.id}
            `;
            return { conversation };
          }),
      );
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const shouldAutoTitle = Effect.fn("SilanStore.shouldAutoTitle")(function* (scope: SilanRunScope) {
    const [row] = yield* sql<{ readonly eligible: number }>`
      SELECT (
        EXISTS (
          SELECT 1 FROM silan_conversations
          WHERE environment_id = ${scope.environmentId}
            AND owner_scope = ${scope.ownerScope}
            AND conversation_id = ${scope.conversationId}
            AND lifecycle = 'active'
            AND title IS NULL
            AND custom_title = 0
        )
        AND (
          SELECT count(*) FROM silan_runs
          WHERE environment_id = ${scope.environmentId}
            AND owner_scope = ${scope.ownerScope}
            AND conversation_id = ${scope.conversationId}
            AND status = 'completed'
            AND steering_run_id IS NULL
        ) = 1
      ) AS eligible
    `.pipe(Effect.orDie);
    return row?.eligible === 1;
  });

  const readSpaceTitle = Effect.fn("SilanStore.readSpaceTitle")(function* (
    owner: SilanOwner,
    spaceId: SilanSpaceId,
  ) {
    const [row] = yield* sql<{ readonly title: string }>`
      SELECT title FROM silan_spaces
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND space_id = ${spaceId}
        AND status <> 'candidate'
      LIMIT 1
    `.pipe(Effect.orDie);
    return row?.title;
  });

  const bindConversationSpaceInTx = Effect.fn("SilanStore.bindConversationSpaceInTx")(function* (
    owner: SilanOwner,
    conversationId: SilanConversationId,
    spaceId: SilanSpaceId | null,
    now: string,
  ) {
    const [row] = yield* sql<{ readonly provenanceJson: string | null }>`
      SELECT ${conversationColumns} FROM silan_conversations c
      WHERE c.environment_id = ${owner.environmentId} AND c.owner_scope = ${owner.ownerScope}
        AND c.conversation_id = ${conversationId}
    `;
    if (!row) return undefined;
    const current = conversationFromRow({
      ...row,
      ...(row.provenanceJson === null ? {} : { provenance: decodeProvenance(row.provenanceJson) }),
    });
    if (current.lifecycle === "archived") return undefined;
    if ((current.spaceId ?? null) === spaceId) return current;
    const updated: SilanConversation = {
      ...current,
      spaceId,
      revision: SilanRevision.make(current.revision + 1),
      updatedAt: now < current.updatedAt ? current.updatedAt : now,
    };
    yield* sql`
      UPDATE silan_conversations
      SET space_id = ${spaceId}, revision = ${updated.revision}, updated_at = ${updated.updatedAt}
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
        AND conversation_id = ${current.id}
    `;
    return updated;
  });

  const setConversationSpace = Effect.fn("SilanStore.setConversationSpace")(
    function* (owner: SilanOwner, input: SilanSetConversationSpaceInput) {
      yield* validateWellFormed([
        input.commandId,
        input.conversationId,
        input.spaceId ?? undefined,
      ]);
      return yield* withReceipt(
        owner,
        Effect.void,
        "setConversationSpace",
        input.commandId,
        [input.conversationId, input.expectedRevision, input.spaceId],
        spaceReceiptJson,
        (result) => result.conversation.revision,
        undefined,
        (now) =>
          Effect.gen(function* () {
            const current = yield* readConversation(owner, input.conversationId);
            if (current.revision !== input.expectedRevision) {
              return yield* new SilanRevisionConflictError({
                conversationId: current.id,
                expectedRevision: input.expectedRevision,
                actualRevision: current.revision,
              });
            }
            if (current.lifecycle === "archived") {
              return yield* new SilanValidationError({ reason: "conversationArchived" });
            }
            yield* ensureSpaceExists(owner, input.spaceId);
            if ((current.spaceId ?? null) === input.spaceId) {
              return { conversation: current, unchanged: true as const };
            }
            const conversation: SilanConversation = {
              ...current,
              spaceId: input.spaceId,
              revision: SilanRevision.make(current.revision + 1),
              updatedAt: now < current.updatedAt ? current.updatedAt : now,
            };
            yield* sql`
              UPDATE silan_conversations
              SET space_id = ${input.spaceId}, revision = ${conversation.revision},
                updated_at = ${conversation.updatedAt}
              WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
                AND conversation_id = ${current.id}
            `;
            return { conversation };
          }),
      );
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const pageLimit = Effect.fn("SilanStore.pageLimit")(function* (limit = DEFAULT_PAGE_LIMIT) {
    if (!Number.isInteger(limit) || limit < 1 || limit > SILAN_PAGE_MAX_LIMIT) {
      return yield* new SilanValidationError({ reason: "invalidPageLimit" });
    }
    return limit;
  });

  const listConversations = Effect.fn("SilanStore.listConversations")(
    function* (caller: SilanCaller, input: SilanListConversationsInput) {
      const owner = yield* resolveOwnerPrincipal(caller);
      const limit = yield* pageLimit(input.limit);
      const lifecycle = input.lifecycle ?? "active";
      const cursor = input.cursor;
      yield* validateWellFormed([input.spaceId ?? undefined]);
      if (cursor) {
        if (
          !isWellFormedUnicode(cursor.updatedAt) ||
          !isWellFormedUnicode(cursor.conversationId) ||
          !CURSOR_ISO_UTC_PATTERN.test(cursor.updatedAt) ||
          Option.isNone(DateTime.make(cursor.updatedAt)) ||
          (cursor.sequence !== undefined &&
            (!Number.isInteger(cursor.sequence) || cursor.sequence < 0))
        ) {
          return yield* new SilanValidationError({ reason: "invalidCursor" });
        }
      }
      return yield* NodeSqliteClient.readOnly(
        sql.withTransaction(
          Effect.gen(function* () {
            yield* resolveOwnerPrincipal(caller);
            const sequence = yield* readSequence(owner);
            const snapshotSequence = cursor?.sequence ?? sequence;
            const snapshotUpdatedAt = sql`COALESCE((
              SELECT MAX(m.created_at) FROM silan_conversation_messages m
              WHERE m.environment_id = c.environment_id
                AND m.owner_scope = c.owner_scope
                AND m.conversation_id = c.conversation_id
                AND m.sequence <= ${snapshotSequence}
            ), c.created_at)`;
            const spaceFilter =
              input.spaceId === undefined
                ? sql``
                : input.spaceId === null
                  ? sql`AND c.space_id IS NULL`
                  : sql`AND c.space_id = ${input.spaceId}`;
            const rows = yield* sql<{
              readonly id: SilanConversationId;
              readonly provenanceJson: string | null;
              readonly snapshotUpdatedAt: string;
            }>`
              SELECT ${conversationColumns}, ${snapshotUpdatedAt} AS snapshotUpdatedAt
              FROM silan_conversations c
              WHERE c.environment_id = ${owner.environmentId} AND c.owner_scope = ${owner.ownerScope}
                AND c.lifecycle = ${lifecycle}
                ${spaceFilter}
                AND c.created_sequence <= ${snapshotSequence}
                ${cursor ? sql`AND (${snapshotUpdatedAt}, c.conversation_id) < (${cursor.updatedAt}, ${cursor.conversationId})` : sql``}
              ORDER BY snapshotUpdatedAt DESC, c.conversation_id DESC LIMIT ${limit + 1}
            `;
            const pageRows = rows.slice(0, limit);
            const conversations = pageRows.map(({ snapshotUpdatedAt: _ignored, ...row }) =>
              conversationFromRow({
                ...row,
                ...(row.provenanceJson === null
                  ? {}
                  : { provenance: decodeProvenance(row.provenanceJson) }),
              }),
            );
            const lastRow = pageRows.at(-1);
            return {
              conversations,
              nextCursor:
                rows.length > limit && lastRow
                  ? {
                      updatedAt: lastRow.snapshotUpdatedAt,
                      conversationId: lastRow.id,
                      sequence: snapshotSequence,
                    }
                  : null,
              sequence,
            };
          }),
        ),
      );
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const getConversation = Effect.fn("SilanStore.getConversation")(
    function* (caller: SilanCaller, input: SilanGetConversationInput) {
      const owner = yield* resolveOwnerPrincipal(caller);
      const limit = yield* pageLimit(input.limit);
      const cursor = input.cursor;
      return yield* NodeSqliteClient.readOnly(
        sql.withTransaction(
          Effect.gen(function* () {
            yield* resolveOwnerPrincipal(caller);
            const sequence = yield* readSequence(owner);
            const conversation = yield* readConversation(owner, input.conversationId);
            const rows = yield* sql<MessageRow>`
        SELECT ${messageColumns} FROM silan_conversation_messages
        WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
          AND conversation_id = ${conversation.id}
          ${cursor ? sql`AND (ordinal, message_id) < (${cursor.ordinal}, ${cursor.messageId})` : sql``}
        ORDER BY ordinal DESC, message_id DESC LIMIT ${limit + 1}
      `;
            const messages = rows.slice(0, limit).map(decodeMessageRow);
            const last = messages.at(-1);
            const runScope = { ...owner, conversationId: conversation.id };
            const runPage = input.includeRuns
              ? {
                  runs: yield* runs.page(
                    runScope,
                    messages,
                    input.includeMaterialReferences ?? false,
                  ),
                  runSequence: yield* runs.position(runScope),
                }
              : {};
            const queuedMessages = input.includeQueue
              ? (yield* listQueuedRows(sql, runScope)).map(toSilanQueuedMessage)
              : undefined;
            return {
              conversation,
              messages,
              ...runPage,
              ...(queuedMessages === undefined ? {} : { queuedMessages }),
              nextCursor:
                rows.length > limit && last ? { ordinal: last.ordinal, messageId: last.id } : null,
              sequence,
            };
          }),
        ),
      );
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const listMessages = Effect.fn("SilanStore.listMessages")(function* (
    caller: SilanCaller,
    input: SilanListMessagesInput,
  ) {
    const {
      conversation: _conversation,
      sequence: _sequence,
      queuedMessages: _queuedMessages,
      ...page
    } = yield* getConversation(caller, input);
    return page;
  });

  // Model-facing "earlier conversations" lookup. Returns raw user messages,
  // run metadata and attachment names only: understandings, matters, memories
  // and rules never leave this boundary, so nothing a user has not adopted or
  // has retracted can surface (see SilanContextEligibility for those objects).
  const findConversations = Effect.fn("SilanStore.findConversations")(
    function* (owner: SilanOwner, input: SilanFindConversationsInput) {
      const limit = Math.max(1, Math.min(8, input.limit ?? 4));
      const terms = (input.query ?? "")
        .toLowerCase()
        .split(/\s+/u)
        .filter((term) => term.length > 0)
        .slice(0, 8);
      let termsMatch = sql``;
      for (const term of terms) {
        termsMatch = sql`${termsMatch} AND (
          instr(lower(COALESCE(c.title, '')), ${term}) > 0
          OR EXISTS (
            SELECT 1 FROM silan_conversation_messages sm
            WHERE sm.environment_id = c.environment_id AND sm.owner_scope = c.owner_scope
              AND sm.conversation_id = c.conversation_id AND sm.lifecycle = 'active'
              AND instr(lower(sm.content), ${term}) > 0
          )
          OR EXISTS (
            SELECT 1 FROM silan_runs sr
            WHERE sr.environment_id = c.environment_id AND sr.owner_scope = c.owner_scope
              AND sr.conversation_id = c.conversation_id
              AND instr(lower(sr.material_names_json), ${term}) > 0
          )
        )`;
      }
      const activityAt = sql`COALESCE(c.last_message_at, c.updated_at)`;
      const cursor = input.cursor;
      const rows = yield* sql<{
        readonly id: SilanConversationId;
        readonly title: string | null;
        readonly lastMessageAt: string | null;
        readonly messageCount: number;
        readonly activityAt: string;
      }>`
        SELECT c.conversation_id AS id, c.title AS title, c.last_message_at AS lastMessageAt,
          c.message_count AS messageCount, ${activityAt} AS activityAt
        FROM silan_conversations c
        WHERE c.environment_id = ${owner.environmentId} AND c.owner_scope = ${owner.ownerScope}
          AND c.lifecycle = 'active'
          ${input.exclude === undefined ? sql`` : sql`AND c.conversation_id <> ${input.exclude}`}
          ${termsMatch}
          ${cursor === undefined ? sql`` : sql`AND (${activityAt}, c.conversation_id) < (${cursor.activityAt}, ${cursor.conversationId})`}
        ORDER BY activityAt DESC, c.conversation_id DESC
        LIMIT ${limit + 1}
      `;
      const page = rows.slice(0, limit);
      const conversations: SilanFoundConversation[] = [];
      for (const row of page) {
        const turnRows = yield* sql<{
          readonly input: string;
          readonly runId: SilanRunId | null;
          readonly status: string | null;
          readonly failure: string | null;
          readonly output: string | null;
        }>`
          SELECT substr(m.content, 1, 384) AS input,
            r.run_id AS runId, r.status AS status, r.failure AS failure,
            substr(r.text, 1, 384) AS output
          FROM silan_conversation_messages m
          LEFT JOIN silan_runs r
            ON r.environment_id = m.environment_id AND r.owner_scope = m.owner_scope
            AND r.conversation_id = m.conversation_id AND r.input_message_id = m.message_id
          WHERE m.environment_id = ${owner.environmentId}
            AND m.owner_scope = ${owner.ownerScope}
            AND m.conversation_id = ${row.id}
            AND m.lifecycle = 'active'
          ORDER BY m.ordinal DESC
          LIMIT 3
        `;
        const materialRows = yield* sql<{ readonly materialsJson: string }>`
          SELECT r.materials_json AS materialsJson FROM silan_runs r
          WHERE r.environment_id = ${owner.environmentId}
            AND r.owner_scope = ${owner.ownerScope}
            AND r.conversation_id = ${row.id}
          ORDER BY r.created_at DESC
        `;
        const seen = new Set<string>();
        const materials: { materialId: string; name: string }[] = [];
        for (const { materialsJson } of materialRows) {
          for (const material of decodeRunMaterials(materialsJson)) {
            if (!seen.has(material.materialId) && materials.length < 8) {
              seen.add(material.materialId);
              materials.push(material);
            }
          }
        }
        conversations.push({
          id: row.id,
          title: row.title,
          lastMessageAt: row.lastMessageAt,
          messageCount: row.messageCount,
          turns: turnRows.toReversed().map(({ input: user, runId, status, failure, output }) => ({
            user,
            ...(runId === null || status === null
              ? {}
              : { reply: { runId, status, failure, text: output ?? "" } }),
          })),
          materials,
        });
      }
      const last = page.at(-1);
      return {
        conversations,
        nextCursor:
          rows.length > limit && last !== undefined
            ? { activityAt: last.activityAt, conversationId: last.id }
            : null,
      };
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.orDie),
  );

  // Read an earlier conversation's attachment for inspectMaterial. The id must have
  // been returned to this run by findConversations (SilanRunStore.materialFound), and
  // the carrying message and its conversation must still be active — the same gate
  // findConversations itself applies.
  const inspectFoundMaterial = Effect.fn("SilanStore.inspectFoundMaterial")(
    function* (owner: SilanOwner, runId: SilanRunId, materialId: string) {
      if (!(yield* runs.materialFound(owner, runId, materialId))) return undefined;
      const [row] = yield* sql<{
        readonly conversationId: SilanConversationId;
        readonly runId: SilanRunId;
      }>`
        SELECT r.conversation_id AS conversationId, r.run_id AS runId
        FROM silan_runs r
        JOIN silan_conversations c ON c.environment_id = r.environment_id
          AND c.owner_scope = r.owner_scope AND c.conversation_id = r.conversation_id
          AND c.lifecycle = 'active'
        JOIN silan_conversation_messages m ON m.environment_id = r.environment_id
          AND m.owner_scope = r.owner_scope AND m.conversation_id = r.conversation_id
          AND m.message_id = r.input_message_id AND m.lifecycle = 'active'
        WHERE r.environment_id = ${owner.environmentId} AND r.owner_scope = ${owner.ownerScope}
          AND r.steering_run_id IS NULL
          AND EXISTS (
            SELECT 1 FROM json_each(r.materials_json) j
            WHERE json_extract(j.value, '$.materialId') = ${materialId}
          )
        ORDER BY r.created_at DESC
        LIMIT 1
      `;
      if (!row) return undefined;
      const material = (yield* runs.materials(row.runId)).find(
        (material) => material.materialId === materialId,
      );
      return material === undefined
        ? undefined
        : { material, fromConversationId: row.conversationId };
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.orDie),
  );

  const readScopeStreamPosition = Effect.fn("SilanStore.readScopeStreamPosition")(
    function* (caller: SilanCaller) {
      const owner = yield* resolveOwnerPrincipal(caller);
      const sequence = yield* NodeSqliteClient.readOnly(sql.withTransaction(readSequence(owner)));
      return {
        environmentId: owner.environmentId,
        ownerScope: owner.ownerScope,
        sequence,
      };
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const readScopeContextEpoch = Effect.fn("SilanStore.readScopeContextEpoch")(function* (
    caller: SilanCaller,
  ) {
    return yield* readEpoch(yield* resolveOwnerPrincipal(caller));
  });

  const advanceEpoch = Effect.fn("SilanStore.advanceEpoch")(
    function* (owner: SilanOwner, now: string) {
      const [row] = yield* sql<{ readonly epoch: number }>`
      INSERT INTO silan_scope_states (
        environment_id, owner_scope, owner_principal_id, scope_context_epoch, event_sequence, created_at, updated_at
      ) VALUES (${owner.environmentId}, ${owner.ownerScope}, ${owner.principalId}, 1, 0, ${now}, ${now})
      ON CONFLICT (environment_id, owner_scope) DO UPDATE
      SET scope_context_epoch = scope_context_epoch + 1, updated_at = max(updated_at, excluded.updated_at)
      RETURNING scope_context_epoch AS epoch
    `;
      if (!row) return yield* Effect.die(new Error("Silan scope epoch update returned no row."));
      return SilanScopeContextEpoch.make(row.epoch);
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const bumpScopeContextEpoch = Effect.fn("SilanStore.bumpScopeContextEpoch")(function* (
    caller: SilanCaller,
  ) {
    const owner = yield* resolveOwnerPrincipal(caller);
    const now = DateTime.formatIso(yield* DateTime.now);
    return yield* sql.withTransaction(advanceEpoch(owner, now)).pipe(Effect.orDie);
  });

  return SilanStore.of({
    resolveOwnerPrincipal,
    resolveRunOwner,
    readEpoch,
    nextScopeEventSequence,
    advanceEpoch,
    readMessageEvidence,
    commitMemory,
    readSnapshot,
    commitWork,
    commitBotCommand,
    commitNotes,
    commitMatter,
    commitUnderstanding,
    readConversation: Effect.fn("SilanStore.requireConversation")(
      readConversation,
      Effect.catchTags({ SqlError: Effect.die }),
    ),
    hasNoteReference,
    hasNoteCreation,
    readRunInput: Effect.fn("SilanStore.readRunInputPublic")(
      readRunInput,
      Effect.catchTags({ SqlError: Effect.die }),
    ),
    recentContextTurns: Effect.fn("SilanStore.recentContextTurnsPublic")(
      recentContextTurns,
      Effect.catchTags({ SqlError: Effect.die }),
    ),
    saveContextCheckpoint: Effect.fn("SilanStore.saveContextCheckpointPublic")(
      saveContextCheckpoint,
      Effect.catchTags({ SqlError: Effect.die }),
    ),
    createConversation,
    forkConversation,
    appendUserMessage,
    listQueue,
    mutateQueue,
    dispatchNextQueued,
    stopRun,
    setConversationTitle,
    shouldAutoTitle,
    readSpaceTitle,
    setConversationSpace,
    bindConversationSpaceInTx,
    getConversation,
    listConversations,
    listMessages,
    findConversations,
    inspectFoundMaterial,
    readScopeStreamPosition,
    readScopeContextEpoch,
    bumpScopeContextEpoch,
  });
});

export const layer = Layer.effect(SilanStore, make);
