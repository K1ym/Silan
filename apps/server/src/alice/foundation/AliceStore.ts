import {
  AliceDecideWorkResult,
  AliceWorkError,
  type AliceWorkRpcError,
} from "@t3tools/contracts/alice/work";
import { type AuthSessionId, type CommandId, type EnvironmentId } from "@t3tools/contracts";
import {
  AliceConversation,
  AliceConversationId,
  AliceConversationMessage,
  AliceMessageId,
  AliceObjectRef,
  type AlicePinnedNoteReference,
  type AliceWorkObjectId,
  AlicePrincipalId,
  AliceRevision,
  type AliceRunId,
  AliceScopeContextEpoch,
  AliceScopeId,
  isWellFormedUnicode,
} from "@t3tools/contracts/alice/domain";
import {
  ALICE_OWNER_CLIENT_SCOPES,
  ALICE_PAGE_MAX_LIMIT,
  AliceRunRequest,
  type AliceMutateMemoryInput,
  AliceMutateMemoryResult,
  type AliceMemoryError,
  type AliceMatterError,
  type AliceMutateMatterInput,
  AliceMutateMatterResult,
  AliceMutateUnderstandingInput,
  AliceMutateUnderstandingResult,
  AliceRunRequestError,
  AliceAccessDeniedError,
  AliceAppendUserMessageResult,
  AliceCommandConflictError,
  AliceConversationNotFoundError,
  AliceCreateConversationResult,
  AliceSetConversationTitleResult,
  AliceStopRunResult,
  type AliceSetConversationTitleInput,
  type AliceStopRunInput,
  AliceRevisionConflictError,
  AliceValidationError,
  type AliceAppendUserMessageInput,
  type AliceCreateConversationInput,
  type AliceForkConversationInput,
  type AliceGetConversationInput,
  type AliceGetConversationResult,
  type AliceListConversationsInput,
  type AliceListConversationsResult,
  type AliceListMessagesInput,
  type AliceListMessagesResult,
  type AliceMutationError,
  type AliceOperation,
  type AliceReadError,
  type AliceUnderstandingError,
} from "@t3tools/contracts/alice/protocol";
import {
  type AliceNoteActor,
  type AliceNoteMutationError,
  AliceMutateNotesResult,
  AliceNoteError,
} from "@t3tools/contracts/alice/notes";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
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

import { AliceJournalCommand, AliceOutbox } from "./AliceOutbox.ts";
import {
  AliceRunStore,
  type AliceCheckpoint,
  type AliceContextTurn,
  type AliceMaterial,
  type AliceRunScope,
} from "./AliceRunStore.ts";

type PrepareRun = (
  request: AliceRunRequest,
  references: ReadonlyArray<AliceMaterial>,
) => Effect.Effect<ReadonlyArray<AliceMaterial>, AliceRunRequestError>;

const principalId = AlicePrincipalId.make("local-owner");
const ownerScope = AliceScopeId.make("personal:local-owner");
const DEFAULT_PAGE_LIMIT = 30;
const CURSOR_ISO_UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

export type AliceCaller = AuthenticatedSession | undefined;

export type AliceOwner = {
  readonly environmentId: EnvironmentId;
  readonly principalId: AlicePrincipalId;
  readonly ownerScope: AliceScopeId;
};

export interface AliceConversationSearchCursor {
  readonly activityAt: string;
  readonly conversationId: AliceConversationId;
}

export interface AliceFindConversationsInput {
  readonly query?: string;
  readonly exclude?: AliceConversationId;
  readonly limit?: number;
  readonly cursor?: AliceConversationSearchCursor;
}

export interface AliceFoundTurn {
  readonly user: string;
  readonly reply?: {
    readonly runId: AliceRunId;
    readonly status: string;
    readonly failure: string | null;
    readonly text: string;
  };
}

export interface AliceFoundConversation {
  readonly id: AliceConversationId;
  readonly title: string | null;
  readonly lastMessageAt: string | null;
  readonly messageCount: number;
  readonly turns: ReadonlyArray<AliceFoundTurn>;
  readonly materials: ReadonlyArray<{ readonly materialId: string; readonly name: string }>;
}

export interface AliceFindConversationsResult {
  readonly conversations: ReadonlyArray<AliceFoundConversation>;
  readonly nextCursor: AliceConversationSearchCursor | null;
}

export type Committed<A> = {
  readonly result: A;
  readonly replayed: boolean;
  readonly sequence: number;
};
type UserMessage = NonNullable<AliceCreateConversationInput["initialMessage"]>;
type PinNote = (
  owner: AliceOwner,
  reference: AliceObjectRef,
) => Effect.Effect<AliceRevision | undefined>;
const decodeNoteReference = Schema.decodeUnknownOption(AliceObjectRef, {
  onExcessProperty: "error",
});
const decodeRunRequest = Schema.decodeUnknownOption(AliceRunRequest, { onExcessProperty: "error" });

const conversationFromRow = Schema.decodeUnknownSync(AliceConversation);
const messageFromRow = Schema.decodeUnknownSync(AliceConversationMessage);
const decodeRunMaterials = Schema.decodeSync(
  Schema.fromJsonString(
    Schema.Array(Schema.Struct({ materialId: Schema.String, name: Schema.String })),
  ),
);
type MessageRow = {
  readonly clientMetadataJson: string | null;
  readonly provenanceJson: string | null;
  readonly wasSteering: number;
};

function decodeMessageRow(row: MessageRow) {
  return messageFromRow({
    ...row,
    ...(row.clientMetadataJson === null
      ? {}
      : { clientMetadata: decodeClientMetadata(row.clientMetadataJson) }),
    ...(row.provenanceJson === null ? {} : { provenance: decodeProvenance(row.provenanceJson) }),
    ...(row.wasSteering ? { steering: true } : {}),
  });
}

const encodeFingerprint = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const workReceiptJson = Schema.fromJsonString(AliceDecideWorkResult);

type CommitWork = <P>(
  authorize: Effect.Effect<AliceOwner, AliceAccessDeniedError>,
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
    owner: AliceOwner,
    now: string,
    prepared: Effect.Effect<P | undefined, AliceWorkRpcError | SqlError.SqlError>,
  ) => Effect.Effect<Omit<AliceDecideWorkResult, "receipt">, AliceWorkRpcError | SqlError.SqlError>,
  prepare?: Effect.Effect<P, AliceWorkRpcError | SqlError.SqlError>,
) => Effect.Effect<Committed<AliceDecideWorkResult>, AliceWorkRpcError>;

type SynchronizeCommit = <A, E>(effect: Effect.Effect<A, E>) => Effect.Effect<A, E>;
const MAX_QUEUED_RUNS = 8;

const notesReceiptJson = Schema.fromJsonString(AliceMutateNotesResult);
const createReceiptJson = Schema.fromJsonString(AliceCreateConversationResult);
const stopReceiptJson = Schema.fromJsonString(AliceStopRunResult);
const titleReceiptJson = Schema.fromJsonString(AliceSetConversationTitleResult);
const appendReceiptJson = Schema.fromJsonString(AliceAppendUserMessageResult);
const encodeClientMetadata = Schema.encodeSync(
  Schema.fromJsonString(AliceConversationMessage.fields.clientMetadata.schema),
);
const decodeClientMetadata = Schema.decodeSync(
  Schema.fromJsonString(AliceConversationMessage.fields.clientMetadata.schema),
);
const decodeProvenance = Schema.decodeSync(
  Schema.fromJsonString(AliceConversation.fields.provenance.schema),
);

function messageFingerprint(message: UserMessage) {
  const metadata = message.clientMetadata;
  const legacy = [
    message.content,
    metadata && [metadata.clientMessageId, metadata.surface],
    ...(message.noteReference
      ? [["note", message.noteReference.objectId, message.noteReference.blockIds]]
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

function isRestrictedSubject(subject: string) {
  return (
    subject === "mcp-client" ||
    subject.startsWith(MCP_APPROVAL_SUBJECT_PREFIX) ||
    subject.startsWith(PEER_LINK_PAIRING_SUBJECT_PREFIX)
  );
}

function hasOwnerScopes(scopes: ReadonlyArray<string>) {
  return ALICE_OWNER_CLIENT_SCOPES.every((scope) => scopes.includes(scope));
}

export class AliceStore extends Context.Service<
  AliceStore,
  {
    readonly resolveOwnerPrincipal: (
      caller: AliceCaller,
    ) => Effect.Effect<AliceOwner, AliceAccessDeniedError>;
    readonly resolveRunOwner: (
      sessionId: AuthSessionId,
    ) => Effect.Effect<AliceOwner, AliceAccessDeniedError>;
    readonly nextScopeEventSequence: (
      owner: AliceOwner,
      now: string,
    ) => Effect.Effect<number, SqlError.SqlError>;
    readonly readEpoch: (owner: AliceOwner) => Effect.Effect<AliceScopeContextEpoch>;
    readonly advanceEpoch: (
      owner: AliceOwner,
      now: string,
    ) => Effect.Effect<AliceScopeContextEpoch>;
    readonly readMessageEvidence: (
      scope: AliceRunScope,
      messageId: AliceMessageId,
    ) => Effect.Effect<
      | (Pick<
          AliceConversationMessage,
          "authorPrincipalId" | "createdAt" | "revision" | "content"
        > & { readonly sequence: number; readonly ordinal: number })
      | undefined
    >;
    readonly readSnapshot: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
    readonly commitWork: CommitWork;
    readonly commitNotes: (
      authorize: Effect.Effect<AliceOwner, AliceAccessDeniedError>,
      command: {
        readonly commandId: CommandId;
        readonly objectId: AliceWorkObjectId;
        readonly fingerprint: ReadonlyArray<unknown>;
      },
      actor: AliceNoteActor,
      mutate: (
        owner: AliceOwner,
        now: string,
      ) => Effect.Effect<
        Omit<AliceMutateNotesResult, "receipt">,
        AliceNoteMutationError | SqlError.SqlError
      >,
    ) => Effect.Effect<Committed<AliceMutateNotesResult>, AliceNoteMutationError>;
    readonly commitMatter: (
      authorize: Effect.Effect<AliceOwner, AliceAccessDeniedError>,
      input: AliceMutateMatterInput,
      actor: "client" | "alice",
      mutate: (
        owner: AliceOwner,
        now: string,
      ) => Effect.Effect<
        Omit<AliceMutateMatterResult, "receipt"> & { readonly unchanged?: true },
        AliceMatterError | AliceReadError
      >,
    ) => Effect.Effect<
      Committed<AliceMutateMatterResult>,
      AliceMatterError | AliceReadError | AliceCommandConflictError
    >;
    readonly commitMemory: (
      authorize: Effect.Effect<AliceOwner, AliceAccessDeniedError>,
      input: AliceMutateMemoryInput,
      actor: "client" | "alice",
      mutate: (
        owner: AliceOwner,
        now: string,
      ) => Effect.Effect<
        Omit<AliceMutateMemoryResult, "receipt">,
        AliceMemoryError | AliceReadError
      >,
    ) => Effect.Effect<
      Committed<AliceMutateMemoryResult>,
      AliceMemoryError | AliceReadError | AliceCommandConflictError
    >;
    readonly commitUnderstanding: (
      authorize: Effect.Effect<AliceOwner, AliceAccessDeniedError>,
      input: AliceMutateUnderstandingInput,
      actor: "client" | "alice",
      mutate: (
        owner: AliceOwner,
        now: string,
        eventSequence: Effect.Effect<number, SqlError.SqlError>,
      ) => Effect.Effect<
        Omit<AliceMutateUnderstandingResult, "receipt"> & { readonly unchanged?: true },
        AliceUnderstandingError | AliceReadError | SqlError.SqlError
      >,
    ) => Effect.Effect<
      Committed<AliceMutateUnderstandingResult>,
      AliceUnderstandingError | AliceReadError | AliceCommandConflictError
    >;
    readonly readConversation: (
      owner: AliceOwner,
      id: AliceConversationId,
    ) => Effect.Effect<AliceConversation, AliceConversationNotFoundError>;
    readonly readRunInput: (
      scope: AliceRunScope,
      messageId: AliceMessageId,
    ) => Effect.Effect<
      | {
          readonly ordinal: number;
          readonly input: string;
          readonly noteReference?: AlicePinnedNoteReference;
        }
      | undefined
    >;
    readonly hasNoteReference: (
      scope: AliceRunScope,
      objectId: AliceWorkObjectId,
    ) => Effect.Effect<boolean>;
    readonly hasNoteCreation: (
      scope: AliceRunScope,
      objectId: AliceWorkObjectId,
    ) => Effect.Effect<boolean>;
    readonly recentContextTurns: (
      scope: AliceRunScope,
      options: {
        readonly after: number;
        readonly before: number;
        readonly limit: number;
        readonly forSummary?: boolean;
        readonly minEpoch?: number;
      },
    ) => Effect.Effect<ReadonlyArray<AliceContextTurn>>;
    readonly saveContextCheckpoint: (
      scope: AliceRunScope,
      epoch: number,
      previous: number,
      sources: ReadonlyArray<AliceContextTurn>,
      next: AliceCheckpoint,
      minEpoch?: number,
    ) => Effect.Effect<boolean>;
    readonly forkConversation: (
      caller: AliceCaller,
      input: AliceForkConversationInput,
      copyReferences: (
        scope: AliceRunScope,
        forkId: AliceConversationId,
        ordinal: number,
      ) => Effect.Effect<void>,
    ) => Effect.Effect<Committed<AliceCreateConversationResult>, AliceMutationError>;
    readonly createConversation: (
      caller: AliceCaller,
      input: AliceCreateConversationInput,
      prepareRun: PrepareRun,
      pinNote: PinNote,
    ) => Effect.Effect<Committed<AliceCreateConversationResult>, AliceMutationError>;
    readonly appendUserMessage: (
      caller: AliceCaller,
      input: AliceAppendUserMessageInput,
      prepareRun: PrepareRun,
      pinNote: PinNote,
      synchronizeCommit: SynchronizeCommit,
    ) => Effect.Effect<Committed<AliceAppendUserMessageResult>, AliceMutationError>;
    readonly stopRun: (
      caller: AliceCaller,
      input: AliceStopRunInput,
      beforeStop: Effect.Effect<void, SqlError.SqlError>,
    ) => Effect.Effect<Committed<AliceStopRunResult>, AliceMutationError>;
    readonly setConversationTitle: (
      owner: AliceOwner,
      input: AliceSetConversationTitleInput,
      actor: "client" | "alice",
    ) => Effect.Effect<Committed<AliceSetConversationTitleResult>, AliceMutationError>;
    readonly getConversation: (
      caller: AliceCaller,
      input: AliceGetConversationInput,
    ) => Effect.Effect<AliceGetConversationResult, AliceReadError>;
    readonly listConversations: (
      caller: AliceCaller,
      input: AliceListConversationsInput,
    ) => Effect.Effect<AliceListConversationsResult, AliceReadError>;
    readonly listMessages: (
      caller: AliceCaller,
      input: AliceListMessagesInput,
    ) => Effect.Effect<AliceListMessagesResult, AliceReadError>;
    readonly findConversations: (
      owner: AliceOwner,
      input: AliceFindConversationsInput,
    ) => Effect.Effect<AliceFindConversationsResult>;
    readonly inspectFoundMaterial: (
      owner: AliceOwner,
      runId: AliceRunId,
      materialId: string,
    ) => Effect.Effect<
      | {
          readonly material: AliceMaterial;
          readonly fromConversationId: AliceConversationId;
        }
      | undefined
    >;
    readonly readScopeStreamPosition: (caller: AliceCaller) => Effect.Effect<
      {
        readonly environmentId: EnvironmentId;
        readonly ownerScope: AliceScopeId;
        readonly sequence: number;
      },
      AliceAccessDeniedError
    >;
    readonly readScopeContextEpoch: (
      caller: AliceCaller,
    ) => Effect.Effect<AliceScopeContextEpoch, AliceAccessDeniedError>;
    readonly bumpScopeContextEpoch: (
      caller: AliceCaller,
    ) => Effect.Effect<AliceScopeContextEpoch, AliceAccessDeniedError>;
  }
>()("t3/alice/foundation/AliceStore") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const runs = yield* AliceRunStore;
  const outbox = yield* AliceOutbox;
  const authSessions = yield* AuthSessions.AuthSessionRepository;
  const identity = yield* ServerEnvironment.ServerEnvironmentIdentity;
  const environmentId = yield* identity.getEnvironmentId;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const encoder = new TextEncoder();

  const resolveOwnerPrincipal = Effect.fn("AliceStore.resolveOwnerPrincipal")(function* (
    caller: AliceCaller,
  ) {
    if (
      !caller ||
      caller.peerLink === true ||
      isRestrictedSubject(caller.subject) ||
      !hasOwnerScopes(caller.scopes)
    ) {
      return yield* new AliceAccessDeniedError({});
    }
    return yield* resolveRunOwner(caller.sessionId);
  });

  const checkSession = Effect.fn("AliceStore.checkSession")(function* (
    session: AuthSessions.AuthSessionRecord,
  ) {
    const now = yield* DateTime.now;
    if (
      session.revokedAt !== null ||
      DateTime.toEpochMillis(session.expiresAt) <= DateTime.toEpochMillis(now) ||
      isRestrictedSubject(session.subject) ||
      !hasOwnerScopes(session.scopes)
    )
      return yield* new AliceAccessDeniedError({});
  });

  const resolveRunOwner = Effect.fn("AliceStore.resolveRunOwner")(function* (
    sessionId: AuthSessionId,
  ) {
    const persisted = yield* authSessions.getById({ sessionId }).pipe(Effect.orDie);
    if (Option.isNone(persisted)) return yield* new AliceAccessDeniedError({});
    yield* checkSession(persisted.value);
    return { environmentId, principalId, ownerScope };
  });

  const readEpoch = Effect.fn("AliceStore.readEpoch")(function* (
    owner: Pick<AliceOwner, "environmentId" | "ownerScope">,
  ) {
    const [row] = yield* sql<{ readonly epoch: number }>`
      SELECT scope_context_epoch AS epoch FROM alice_scope_states
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
    `.pipe(Effect.orDie);
    return AliceScopeContextEpoch.make(row?.epoch ?? 0);
  });

  const readMessageEvidence = Effect.fn("AliceStore.readMessageEvidence")(function* (
    scope: AliceRunScope,
    messageId: AliceMessageId,
  ) {
    const [row] = yield* sql<
      Pick<AliceConversationMessage, "authorPrincipalId" | "createdAt" | "revision" | "content"> & {
        readonly sequence: number;
        readonly ordinal: number;
      }
    >`
      SELECT author_principal_id AS authorPrincipalId, created_at AS createdAt, revision, content, sequence, ordinal
      FROM alice_conversation_messages
      WHERE environment_id = ${scope.environmentId} AND owner_scope = ${scope.ownerScope}
        AND conversation_id = ${scope.conversationId} AND message_id = ${messageId}
        AND lifecycle = 'active'
    `.pipe(Effect.orDie);
    return row;
  });

  const readRunInput = Effect.fn("AliceStore.readRunInput")(function* (
    scope: AliceRunScope,
    messageId: AliceMessageId,
  ) {
    const [row] = yield* sql<{ ordinal: number; input: string; clientMetadataJson: string | null }>`
      SELECT ordinal, content AS input, client_metadata_json AS clientMetadataJson
      FROM alice_conversation_messages
      WHERE environment_id = ${scope.environmentId} AND owner_scope = ${scope.ownerScope}
        AND conversation_id = ${scope.conversationId} AND message_id = ${messageId}
        AND lifecycle = 'active'
    `;
    if (!row) return undefined;
    const noteReference = row.clientMetadataJson
      ? decodeClientMetadata(row.clientMetadataJson).noteReference
      : undefined;
    return { ordinal: row.ordinal, input: row.input, ...(noteReference ? { noteReference } : {}) };
  });

  const hasNoteReference = Effect.fn("AliceStore.hasNoteReference")(function* (
    scope: AliceRunScope,
    objectId: AliceWorkObjectId,
  ) {
    const [row] = yield* sql`
      SELECT 1 FROM alice_conversation_messages
      WHERE environment_id = ${scope.environmentId} AND owner_scope = ${scope.ownerScope}
        AND conversation_id = ${scope.conversationId} AND lifecycle = 'active'
        AND json_extract(client_metadata_json, '$.noteReference.objectId') = ${objectId}
      LIMIT 1
    `.pipe(Effect.orDie);
    return row !== undefined;
  });

  const hasNoteCreation = Effect.fn("AliceStore.hasNoteCreation")(function* (
    scope: AliceRunScope,
    objectId: AliceWorkObjectId,
  ) {
    const [row] = yield* sql`
      SELECT 1 FROM alice_runs r, json_each(r.activity_json)
      WHERE r.environment_id = ${scope.environmentId} AND r.owner_scope = ${scope.ownerScope}
        AND r.conversation_id = ${scope.conversationId}
        AND json_extract(value, '$.kind') = 'note'
        AND json_extract(value, '$.tool') = 'createNote'
        AND json_extract(value, '$.objectId') = ${objectId}
      LIMIT 1
    `.pipe(Effect.orDie);
    return row !== undefined;
  });

  const recentContextTurns = Effect.fn("AliceStore.recentContextTurns")(function* (
    scope: AliceRunScope,
    options: {
      readonly after: number;
      readonly before: number;
      readonly limit: number;
      readonly forSummary?: boolean;
      readonly minEpoch?: number;
    },
  ) {
    const messages = yield* sql<Omit<AliceContextTurn, "text">>`
      SELECT message_id AS messageId, ordinal, revision, content AS input
      FROM alice_conversation_messages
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
    return messages.map((message): AliceContextTurn => ({
      ...message,
      ...(outputs.get(message.messageId) ?? { text: null }),
    }));
  });

  const saveContextCheckpoint = Effect.fn("AliceStore.saveContextCheckpoint")(function* (
    scope: AliceRunScope,
    epoch: number,
    previous: number,
    sources: ReadonlyArray<AliceContextTurn>,
    next: AliceCheckpoint,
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

  const prepare = Effect.fn("AliceStore.prepare")(function* (
    owner: AliceOwner,
    conversationId: AliceConversationId | undefined,
    message: UserMessage | undefined,
    prepareRun: PrepareRun,
  ) {
    if (!message?.runRequest) return undefined;
    const request = decodeRunRequest(message.runRequest);
    if (Option.isNone(request))
      return yield* new AliceRunRequestError({ reason: "invalidMaterials" });
    const epoch = yield* readEpoch(owner);
    const references: AliceMaterial[] = [];
    for (const reference of request.value.materialReferences ?? []) {
      if (!conversationId) return yield* new AliceRunRequestError({ reason: "invalidMaterials" });
      const runScope = { ...owner, conversationId };
      const found = yield* runs
        .referenceMaterial(runScope, epoch, reference)
        .pipe(Effect.mapError(() => new AliceRunRequestError({ reason: "invalidMaterials" })));
      if (
        !found ||
        !(yield* readRunInput(runScope, found.inputMessageId)) ||
        references.some(({ materialId }) => materialId === found.material.materialId)
      ) {
        return yield* new AliceRunRequestError({ reason: "invalidMaterials" });
      }
      references.push(found.material);
    }
    return {
      materials: yield* prepareRun(request.value, references),
      referenceEpoch: references.length > 0 ? epoch : undefined,
    };
  });

  const queueRun = Effect.fn("AliceStore.queueRun")(function* (
    owner: AliceOwner,
    caller: AliceCaller,
    message: AliceConversationMessage,
    prepared: Effect.Success<ReturnType<typeof prepare>>,
    steeringRunId?: AliceRunId,
  ) {
    if (!prepared) return {};
    if (!caller) return yield* new AliceAccessDeniedError({});
    yield* resolveRunOwner(caller.sessionId);
    const epoch = yield* readEpoch(owner);
    if (prepared.referenceEpoch !== undefined && prepared.referenceEpoch !== epoch) {
      return yield* new AliceRunRequestError({ reason: "invalidMaterials" });
    }
    const id = yield* runs.insert(
      message,
      caller.sessionId,
      epoch,
      prepared.materials,
      steeringRunId,
    );
    yield* outbox.enqueue("foreground", id, id);
    return { runId: id };
  });

  const validateWellFormed = Effect.fn("AliceStore.validateWellFormed")(function* (
    values: ReadonlyArray<string | undefined>,
  ) {
    if (values.some((value) => value !== undefined && !isWellFormedUnicode(value))) {
      return yield* new AliceValidationError({ reason: "invalidUnicode" });
    }
  });

  const conversationColumns = sql`
    c.environment_id AS environmentId, c.owner_scope AS ownerScope, c.conversation_id AS id,
    c.created_by_principal_id AS createdByPrincipalId, c.title AS title, c.lifecycle AS lifecycle,
    c.revision AS revision, c.message_count AS messageCount, c.last_message_at AS lastMessageAt,
    c.created_at AS createdAt, c.updated_at AS updatedAt, c.provenance_json AS provenanceJson
  `;
  const messageColumns = sql`
    environment_id AS environmentId, owner_scope AS ownerScope, conversation_id AS conversationId,
    message_id AS id, author_principal_id AS authorPrincipalId, kind, ordinal, content, lifecycle,
    revision, created_at AS createdAt, updated_at AS updatedAt,
    client_metadata_json AS clientMetadataJson, provenance_json AS provenanceJson,
    EXISTS (
      SELECT 1 FROM alice_runs r
      WHERE r.environment_id = alice_conversation_messages.environment_id
        AND r.conversation_id = alice_conversation_messages.conversation_id
        AND r.input_message_id = alice_conversation_messages.message_id
        AND r.steering_run_id IS NOT NULL
    ) AS wasSteering
  `;

  const readSequence = Effect.fn("AliceStore.readSequence")(function* (owner: AliceOwner) {
    const [row] = yield* sql<{ readonly sequence: number }>`
      SELECT event_sequence AS sequence FROM alice_scope_states
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
    `;
    return row?.sequence ?? 0;
  });

  const nextScopeEventSequence = Effect.fn("AliceStore.nextScopeEventSequence")(function* (
    owner: AliceOwner,
    now: string,
  ) {
    const [row] = yield* sql<{ readonly sequence: number }>`
      INSERT INTO alice_scope_states (
        environment_id, owner_scope, owner_principal_id, scope_context_epoch, event_sequence, created_at, updated_at
      ) VALUES (${owner.environmentId}, ${owner.ownerScope}, ${owner.principalId}, 0, 1, ${now}, ${now})
      ON CONFLICT (environment_id, owner_scope) DO UPDATE
      SET event_sequence = event_sequence + 1, updated_at = max(updated_at, excluded.updated_at)
      RETURNING event_sequence AS sequence
    `;
    if (!row) return yield* Effect.die(new Error("Alice scope sequence update returned no row."));
    return row.sequence;
  });

  const readConversation = Effect.fn("AliceStore.readConversation")(function* (
    owner: AliceOwner,
    conversationId: AliceConversationId,
  ) {
    const [row] = yield* sql<{ readonly provenanceJson: string | null }>`
      SELECT ${conversationColumns} FROM alice_conversations c
      WHERE c.environment_id = ${owner.environmentId} AND c.owner_scope = ${owner.ownerScope}
        AND c.conversation_id = ${conversationId}
    `;
    if (!row) return yield* new AliceConversationNotFoundError({ conversationId });
    return conversationFromRow({
      ...row,
      ...(row.provenanceJson === null ? {} : { provenance: decodeProvenance(row.provenanceJson) }),
    });
  });

  const insertMessage = Effect.fn("AliceStore.insertMessage")(function* (
    owner: AliceOwner,
    conversation: AliceConversation,
    input: UserMessage,
    pinNote: PinNote,
    now: string,
    sequence: number,
  ) {
    const reference = input.noteReference;
    const revision =
      reference && Option.isSome(decodeNoteReference(reference))
        ? yield* pinNote(owner, reference)
        : undefined;
    if (reference && !revision)
      return yield* new AliceValidationError({ reason: "invalidNoteReference" });
    const clientMetadata =
      input.clientMetadata || revision
        ? {
            ...(input.clientMetadata?.clientMessageId
              ? { clientMessageId: input.clientMetadata.clientMessageId }
              : {}),
            ...(input.clientMetadata?.surface ? { surface: input.clientMetadata.surface } : {}),
            ...(reference && revision ? { noteReference: { ...reference, revision } } : {}),
          }
        : undefined;
    const message: AliceConversationMessage = {
      content: input.content,
      ...(clientMetadata ? { clientMetadata } : {}),
      id: AliceMessageId.make(yield* random.uuidV4()),
      conversationId: conversation.id,
      environmentId: owner.environmentId,
      ownerScope: owner.ownerScope,
      authorPrincipalId: owner.principalId,
      kind: "user",
      ordinal: conversation.messageCount,
      lifecycle: "active",
      revision: AliceRevision.make(1),
      createdAt: now,
      updatedAt: now,
    };
    yield* sql`
      INSERT INTO alice_conversation_messages (
        environment_id, owner_scope, conversation_id, message_id, author_principal_id,
        kind, ordinal, sequence, content, client_metadata_json, lifecycle, revision, created_at, updated_at
      ) VALUES (
        ${message.environmentId}, ${message.ownerScope}, ${message.conversationId}, ${message.id},
        ${message.authorPrincipalId}, ${message.kind}, ${message.ordinal}, ${sequence}, ${message.content},
        ${message.clientMetadata ? encodeClientMetadata(message.clientMetadata) : null},
        ${message.lifecycle}, ${message.revision}, ${now}, ${now}
      )
    `;
    return message;
  });

  const withReceipt = Effect.fn("AliceStore.withReceipt")(function* <
    A extends Pick<AliceCreateConversationResult, "receipt">,
    E,
    P,
    PE,
  >(
    owner: AliceOwner,
    authorize: Effect.Effect<unknown, AliceAccessDeniedError>,
    operation: AliceOperation,
    commandId: CommandId,
    fingerprint: ReadonlyArray<unknown>,
    codec: Schema.Codec<A, string>,
    revisionOf: (result: Omit<A, "receipt">) => AliceRevision,
    prepareMutation: Effect.Effect<P, PE> | undefined,
    mutate: (
      now: string,
      eventSequence: Effect.Effect<number, SqlError.SqlError>,
      prepared: Effect.Effect<P | undefined, PE>,
    ) => Effect.Effect<Omit<A, "receipt"> & { readonly unchanged?: true }, E>,
    synchronizeCommit?: SynchronizeCommit,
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
        FROM alice_command_receipts
        WHERE environment_id = ${owner.environmentId} AND principal_id = ${owner.principalId}
          AND target_scope = ${owner.ownerScope} AND command_id = ${commandId}
      `;
      if (!existing) return undefined;
      if (existing.operation !== operation || existing.payloadDigest !== payloadDigest) {
        return yield* new AliceCommandConflictError({ commandId });
      }
      const result = yield* Schema.decodeEffect(codec)(existing.result).pipe(Effect.orDie);
      return { result, replayed: true, sequence: 0 };
    });
    let prepared: Effect.Effect<P | undefined, PE> = Effect.undefined;
    if (prepareMutation) {
      const existing = yield* NodeSqliteClient.readOnly(
        sql.withTransaction(authorize.pipe(Effect.andThen(readReceipt))),
      );
      if (existing) return existing;
      prepared = Effect.fromResult(yield* Effect.result(prepareMutation));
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
        if (operation !== "mutateUnderstanding" && operation !== "mutateMatter") {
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
          INSERT INTO alice_command_receipts (
            environment_id, principal_id, target_scope, command_id, operation, payload_digest, result_json
          ) VALUES (
            ${owner.environmentId}, ${owner.principalId}, ${owner.ownerScope}, ${commandId},
            ${operation}, ${payloadDigest}, ${encoded}
          )
        `;
        const action = yield* AliceJournalCommand;
        if (action?.commandId === commandId) {
          const [updated] = yield* sql`
            UPDATE alice_action_journal SET state = 'committed'
            WHERE command_id = ${commandId} AND principal_id = ${owner.principalId} AND state = 'executing'
              AND run_id = ${action.job.runId} AND lease = ${action.job.lease}
              AND EXISTS (SELECT 1 FROM alice_runs WHERE run_id = ${action.job.runId}
                AND environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
                AND status = 'running' AND lease = ${action.job.lease})
            RETURNING command_id
          `;
          if (!updated) return yield* new AliceAccessDeniedError({});
        }
        return {
          result: yield* Schema.decodeEffect(codec)(encoded).pipe(Effect.orDie),
          replayed: false,
          sequence,
        };
      }),
    );
    return yield* synchronizeCommit?.(commit) ?? commit;
  });

  const readSnapshot = Effect.fn("AliceStore.readSnapshot")(
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      NodeSqliteClient.readOnly(sql.withTransaction(effect)).pipe(
        Effect.catchTags({ SqlError: Effect.die }),
      ),
  );

  const commitWork: CommitWork = Effect.fn("AliceStore.commitWork")(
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
    Effect.catchTags({ SqlError: () => Effect.fail(new AliceWorkError({ reason: "failed" })) }),
  );

  const commitNotes = Effect.fn("AliceStore.commitNotes")(
    function* (
      authorize: Effect.Effect<AliceOwner, AliceAccessDeniedError>,
      command: {
        readonly commandId: CommandId;
        readonly objectId: AliceWorkObjectId;
        readonly fingerprint: ReadonlyArray<unknown>;
      },
      actor: AliceNoteActor,
      mutate: (
        owner: AliceOwner,
        now: string,
      ) => Effect.Effect<
        Omit<AliceMutateNotesResult, "receipt">,
        AliceNoteMutationError | SqlError.SqlError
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
          AliceRevision.make(Math.max(...result.changes.map((change) => change.revision))),
        undefined,
        (now) => mutate(owner, now),
      );
    },
    (effect, _authorize, { objectId }) =>
      effect.pipe(
        Effect.catchTags({
          SqlError: () => Effect.fail(new AliceNoteError({ objectId, reason: "saveFailed" })),
        }),
      ),
  );

  const commitUnderstanding = Effect.fn("AliceStore.commitUnderstanding")(
    function* (
      authorize: Effect.Effect<AliceOwner, AliceAccessDeniedError>,
      input: AliceMutateUnderstandingInput,
      actor: "client" | "alice",
      mutate: (
        owner: AliceOwner,
        now: string,
        eventSequence: Effect.Effect<number, SqlError.SqlError>,
      ) => Effect.Effect<
        Omit<AliceMutateUnderstandingResult, "receipt"> & { readonly unchanged?: true },
        AliceUnderstandingError | AliceReadError | SqlError.SqlError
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
          ...("matterId" in change ? [change.matterId] : []),
          ...("inferenceCategory" in change ? [change.inferenceCategory] : []),
          ...(change.action !== "proposeRule" && "quote" in change ? [change.quote] : []),
        ],
        Schema.fromJsonString(AliceMutateUnderstandingResult),
        (result) => result.understanding.revision,
        undefined,
        (now, eventSequence) => mutate(owner, now, eventSequence),
      );
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const commitMatter = Effect.fn("AliceStore.commitMatter")(
    function* (
      authorize: Effect.Effect<AliceOwner, AliceAccessDeniedError>,
      { change, conversationId, commandId }: AliceMutateMatterInput,
      actor: "client" | "alice",
      mutate: (
        owner: AliceOwner,
        now: string,
      ) => Effect.Effect<
        Omit<AliceMutateMatterResult, "receipt"> & { readonly unchanged?: true },
        AliceMatterError | AliceReadError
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
        Schema.fromJsonString(AliceMutateMatterResult),
        (result) => result.matter.revision,
        undefined,
        (now) => mutate(owner, now),
      );
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const commitMemory = Effect.fn("AliceStore.commitMemory")(
    function* (
      authorize: Effect.Effect<AliceOwner, AliceAccessDeniedError>,
      input: AliceMutateMemoryInput,
      actor: "client" | "alice",
      mutate: (
        owner: AliceOwner,
        now: string,
      ) => Effect.Effect<
        Omit<AliceMutateMemoryResult, "receipt">,
        AliceMemoryError | AliceReadError
      >,
    ) {
      const owner = yield* authorize;
      const { change } = input;
      const reference = "reference" in change ? change.reference : undefined;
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
        ],
        Schema.fromJsonString(AliceMutateMemoryResult),
        (result) => result.revision,
        undefined,
        (now) => mutate(owner, now),
      );
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const forkConversation = Effect.fn("AliceStore.forkConversation")(
    function* (
      caller: AliceCaller,
      input: AliceForkConversationInput,
      copyReferences: (
        scope: AliceRunScope,
        forkId: AliceConversationId,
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
            if (!anchor) return yield* new AliceValidationError({ reason: "messageNotFound" });
            const boundary = yield* runs.forkBoundary(scope, input.messageId);
            if (input.includeReply && !boundary) {
              return yield* new AliceValidationError({ reason: "runNotFound" });
            }
            const ordinal = input.includeReply ? boundary!.ordinal : anchor.ordinal;
            const sequence = yield* eventSequence;
            const id = AliceConversationId.make(yield* random.uuidV4());
            const [page] = yield* sql<{ count: number; last: string }>`
            SELECT count(*) AS count, max(created_at) AS last FROM alice_conversation_messages
            WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
              AND conversation_id = ${source.id} AND lifecycle = 'active' AND ordinal <= ${ordinal}
          `;
            const conversation: AliceConversation = {
              environmentId: owner.environmentId,
              ownerScope: owner.ownerScope,
              id,
              createdByPrincipalId: owner.principalId,
              title: source.title,
              lifecycle: "active",
              revision: AliceRevision.make(1),
              messageCount: page!.count,
              lastMessageAt: page!.last,
              createdAt: now,
              updatedAt: now,
            };
            yield* sql`
            INSERT INTO alice_conversations (
              environment_id, owner_scope, conversation_id, created_by_principal_id, title, lifecycle,
              revision, message_count, last_message_at, created_sequence, created_at, updated_at
            ) VALUES (${owner.environmentId}, ${owner.ownerScope}, ${id}, ${owner.principalId},
              ${conversation.title}, 'active', 1, ${conversation.messageCount},
              ${conversation.lastMessageAt}, ${sequence}, ${now}, ${now})
          `;
            yield* sql`
            INSERT INTO alice_conversation_messages (
              environment_id, owner_scope, conversation_id, message_id, author_principal_id,
              kind, ordinal, sequence, content, lifecycle, revision, created_at, updated_at
            ) SELECT environment_id, owner_scope, ${id}, lower(hex(randomblob(16))), author_principal_id,
              kind, row_number() OVER (ORDER BY ordinal), ${sequence}, content, 'active', 1, created_at, ${now}
            FROM alice_conversation_messages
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

  const createConversation = Effect.fn("AliceStore.createConversation")(
    function* (
      caller: AliceCaller,
      input: AliceCreateConversationInput,
      prepareRun: PrepareRun,
      pinNote: PinNote,
    ) {
      const owner = yield* resolveOwnerPrincipal(caller);
      yield* validateWellFormed([
        input.commandId,
        input.conversationId,
        input.title,
        input.initialMessage?.content,
        input.initialMessage?.clientMetadata?.clientMessageId,
      ]);
      return yield* withReceipt(
        owner,
        resolveOwnerPrincipal(caller),
        "createConversation",
        input.commandId,
        [
          input.conversationId,
          input.title,
          input.initialMessage && messageFingerprint(input.initialMessage),
        ],
        createReceiptJson,
        (result) => result.conversation.revision,
        prepare(owner, undefined, input.initialMessage, prepareRun),
        (now, eventSequence, prepared) =>
          Effect.gen(function* () {
            const sequence = yield* eventSequence;
            const conversation: AliceConversation = {
              id: input.conversationId ?? AliceConversationId.make(yield* random.uuidV4()),
              environmentId: owner.environmentId,
              ownerScope: owner.ownerScope,
              createdByPrincipalId: owner.principalId,
              title: input.title ?? null,
              lifecycle: "active",
              revision: AliceRevision.make(1),
              messageCount: input.initialMessage ? 1 : 0,
              lastMessageAt: input.initialMessage ? now : null,
              createdAt: now,
              updatedAt: now,
            };
            const [inserted] = yield* sql`
          INSERT INTO alice_conversations (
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
            if (!inserted) return yield* new AliceValidationError({ reason: "conversationExists" });
            if (!input.initialMessage) return { conversation };
            const message = yield* insertMessage(
              owner,
              conversation,
              input.initialMessage,
              pinNote,
              now,
              sequence,
            );
            return {
              conversation,
              message,
              ...(yield* queueRun(owner, caller, message, yield* prepared)),
            };
          }),
      );
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const appendUserMessage = Effect.fn("AliceStore.appendUserMessage")(
    function* (
      caller: AliceCaller,
      input: AliceAppendUserMessageInput,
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
        userMessage ? prepare(owner, input.conversationId, userMessage, prepareRun) : undefined,
        (now, eventSequence, prepared) =>
          Effect.gen(function* () {
            const sequence = yield* eventSequence;
            const current = yield* readConversation(owner, input.conversationId);
            if (current.revision !== input.expectedRevision) {
              return yield* new AliceRevisionConflictError({
                conversationId: current.id,
                expectedRevision: input.expectedRevision,
                actualRevision: current.revision,
              });
            }
            if (current.lifecycle === "archived") {
              return yield* new AliceValidationError({ reason: "conversationArchived" });
            }
            const scope = { ...owner, conversationId: current.id };
            if (continuation !== undefined && (yield* runs.active(scope))) {
              return yield* new AliceRunRequestError({ reason: "busy" });
            }
            const runnable = yield* prepared;
            const queue = runnable ? yield* runs.queueState(scope) : undefined;
            if (queue && queue.count >= MAX_QUEUED_RUNS) {
              return yield* new AliceRunRequestError({ reason: "busy" });
            }
            const updatedAt = now < current.updatedAt ? current.updatedAt : now;
            const conversation: AliceConversation = {
              ...current,
              revision: AliceRevision.make(current.revision + 1),
              messageCount: current.messageCount + (userMessage ? 1 : 0),
              lastMessageAt: userMessage ? updatedAt : current.lastMessageAt,
              updatedAt,
            };
            yield* sql`
          UPDATE alice_conversations
          SET revision = ${conversation.revision}, message_count = ${conversation.messageCount},
            last_message_at = ${conversation.lastMessageAt}, updated_at = ${updatedAt}
          WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
            AND conversation_id = ${conversation.id}
        `;
            if (continuation !== undefined) {
              if (!caller) return yield* new AliceAccessDeniedError({});
              yield* resolveRunOwner(caller.sessionId);
              const epoch = yield* readEpoch(owner);
              // Pending summary jobs reference the run ID that is about to change.
              yield* outbox.retireRun(continuation);
              const continued = yield* runs.requeue(scope, continuation, caller.sessionId, epoch);
              if (!continued) {
                return yield* new AliceRunRequestError({ reason: "invalidContinuation" });
              }
              const [row] = yield* sql<MessageRow>`
                SELECT ${messageColumns} FROM alice_conversation_messages
                WHERE environment_id = ${scope.environmentId} AND owner_scope = ${scope.ownerScope}
                  AND conversation_id = ${scope.conversationId}
                  AND message_id = ${continued.inputMessageId} AND ordinal = ${current.messageCount}
                  AND lifecycle = 'active'
              `;
              if (!row) return yield* new AliceRunRequestError({ reason: "invalidContinuation" });
              yield* outbox.enqueue("foreground", continued.runId, continued.runId);
              return { conversation, message: decodeMessageRow(row), runId: continued.runId };
            }
            if (!userMessage) return yield* Effect.die("Missing Alice user message.");
            const inserted = yield* insertMessage(
              owner,
              conversation,
              userMessage,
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
      );
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const stopRun = Effect.fn("AliceStore.stopRun")(
    function* (
      caller: AliceCaller,
      input: AliceStopRunInput,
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
            if (!stopped) return yield* new AliceValidationError({ reason: "runNotFound" });
            if (stopped.changed) yield* outbox.retireRun(input.runId);
            return { conversation, run: stopped.run };
          }),
      );
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const setConversationTitle = Effect.fn("AliceStore.setConversationTitle")(
    function* (
      owner: AliceOwner,
      input: AliceSetConversationTitleInput,
      actor: "client" | "alice",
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
          ...(actor === "alice" ? [actor] : []),
        ],
        titleReceiptJson,
        (result) => result.conversation.revision,
        undefined,
        (now) =>
          Effect.gen(function* () {
            const current = yield* readConversation(owner, input.conversationId);
            if (current.revision !== input.expectedRevision) {
              return yield* new AliceRevisionConflictError({
                conversationId: current.id,
                expectedRevision: input.expectedRevision,
                actualRevision: current.revision,
              });
            }
            if (current.lifecycle === "archived") {
              return yield* new AliceValidationError({ reason: "conversationArchived" });
            }
            if (actor === "alice") {
              const [custom] = yield* sql`
                SELECT 1 FROM alice_conversations
                WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
                  AND conversation_id = ${current.id} AND custom_title = 1
              `;
              if (custom) return yield* new AliceValidationError({ reason: "customTitle" });
            }
            const conversation = {
              ...current,
              title: input.title,
              revision: AliceRevision.make(current.revision + 1),
              updatedAt: now < current.updatedAt ? current.updatedAt : now,
            };
            yield* sql`
              UPDATE alice_conversations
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

  const pageLimit = Effect.fn("AliceStore.pageLimit")(function* (limit = DEFAULT_PAGE_LIMIT) {
    if (!Number.isInteger(limit) || limit < 1 || limit > ALICE_PAGE_MAX_LIMIT) {
      return yield* new AliceValidationError({ reason: "invalidPageLimit" });
    }
    return limit;
  });

  const listConversations = Effect.fn("AliceStore.listConversations")(
    function* (caller: AliceCaller, input: AliceListConversationsInput) {
      const owner = yield* resolveOwnerPrincipal(caller);
      const limit = yield* pageLimit(input.limit);
      const lifecycle = input.lifecycle ?? "active";
      const cursor = input.cursor;
      if (cursor) {
        if (
          !isWellFormedUnicode(cursor.updatedAt) ||
          !isWellFormedUnicode(cursor.conversationId) ||
          !CURSOR_ISO_UTC_PATTERN.test(cursor.updatedAt) ||
          Option.isNone(DateTime.make(cursor.updatedAt)) ||
          (cursor.sequence !== undefined &&
            (!Number.isInteger(cursor.sequence) || cursor.sequence < 0))
        ) {
          return yield* new AliceValidationError({ reason: "invalidCursor" });
        }
      }
      return yield* NodeSqliteClient.readOnly(
        sql.withTransaction(
          Effect.gen(function* () {
            yield* resolveOwnerPrincipal(caller);
            const sequence = yield* readSequence(owner);
            const snapshotSequence = cursor?.sequence ?? sequence;
            const snapshotUpdatedAt = sql`COALESCE((
              SELECT MAX(m.created_at) FROM alice_conversation_messages m
              WHERE m.environment_id = c.environment_id
                AND m.owner_scope = c.owner_scope
                AND m.conversation_id = c.conversation_id
                AND m.sequence <= ${snapshotSequence}
            ), c.created_at)`;
            const rows = yield* sql<{
              readonly id: AliceConversationId;
              readonly provenanceJson: string | null;
              readonly snapshotUpdatedAt: string;
            }>`
              SELECT ${conversationColumns}, ${snapshotUpdatedAt} AS snapshotUpdatedAt
              FROM alice_conversations c
              WHERE c.environment_id = ${owner.environmentId} AND c.owner_scope = ${owner.ownerScope}
                AND c.lifecycle = ${lifecycle}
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

  const getConversation = Effect.fn("AliceStore.getConversation")(
    function* (caller: AliceCaller, input: AliceGetConversationInput) {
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
        SELECT ${messageColumns} FROM alice_conversation_messages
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
            return {
              conversation,
              messages,
              ...runPage,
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

  const listMessages = Effect.fn("AliceStore.listMessages")(function* (
    caller: AliceCaller,
    input: AliceListMessagesInput,
  ) {
    const {
      conversation: _conversation,
      sequence: _sequence,
      ...page
    } = yield* getConversation(caller, input);
    return page;
  });

  // Model-facing "earlier conversations" lookup. Returns raw user messages,
  // run metadata and attachment names only: understandings, matters, memories
  // and rules never leave this boundary, so nothing a user has not adopted or
  // has retracted can surface (see AliceContextEligibility for those objects).
  const findConversations = Effect.fn("AliceStore.findConversations")(
    function* (owner: AliceOwner, input: AliceFindConversationsInput) {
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
            SELECT 1 FROM alice_conversation_messages sm
            WHERE sm.environment_id = c.environment_id AND sm.owner_scope = c.owner_scope
              AND sm.conversation_id = c.conversation_id AND sm.lifecycle = 'active'
              AND instr(lower(sm.content), ${term}) > 0
          )
          OR EXISTS (
            SELECT 1 FROM alice_runs sr
            WHERE sr.environment_id = c.environment_id AND sr.owner_scope = c.owner_scope
              AND sr.conversation_id = c.conversation_id
              AND instr(lower(sr.material_names_json), ${term}) > 0
          )
        )`;
      }
      const activityAt = sql`COALESCE(c.last_message_at, c.updated_at)`;
      const cursor = input.cursor;
      const rows = yield* sql<{
        readonly id: AliceConversationId;
        readonly title: string | null;
        readonly lastMessageAt: string | null;
        readonly messageCount: number;
        readonly activityAt: string;
      }>`
        SELECT c.conversation_id AS id, c.title AS title, c.last_message_at AS lastMessageAt,
          c.message_count AS messageCount, ${activityAt} AS activityAt
        FROM alice_conversations c
        WHERE c.environment_id = ${owner.environmentId} AND c.owner_scope = ${owner.ownerScope}
          AND c.lifecycle = 'active'
          ${input.exclude === undefined ? sql`` : sql`AND c.conversation_id <> ${input.exclude}`}
          ${termsMatch}
          ${cursor === undefined ? sql`` : sql`AND (${activityAt}, c.conversation_id) < (${cursor.activityAt}, ${cursor.conversationId})`}
        ORDER BY activityAt DESC, c.conversation_id DESC
        LIMIT ${limit + 1}
      `;
      const page = rows.slice(0, limit);
      const conversations: AliceFoundConversation[] = [];
      for (const row of page) {
        const turnRows = yield* sql<{
          readonly input: string;
          readonly runId: AliceRunId | null;
          readonly status: string | null;
          readonly failure: string | null;
          readonly output: string | null;
        }>`
          SELECT substr(m.content, 1, 384) AS input,
            r.run_id AS runId, r.status AS status, r.failure AS failure,
            substr(r.text, 1, 384) AS output
          FROM alice_conversation_messages m
          LEFT JOIN alice_runs r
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
          SELECT r.materials_json AS materialsJson FROM alice_runs r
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
  // been returned to this run by findConversations (AliceRunStore.materialFound), and
  // the carrying message and its conversation must still be active — the same gate
  // findConversations itself applies.
  const inspectFoundMaterial = Effect.fn("AliceStore.inspectFoundMaterial")(
    function* (owner: AliceOwner, runId: AliceRunId, materialId: string) {
      if (!(yield* runs.materialFound(owner, runId, materialId))) return undefined;
      const [row] = yield* sql<{
        readonly conversationId: AliceConversationId;
        readonly runId: AliceRunId;
      }>`
        SELECT r.conversation_id AS conversationId, r.run_id AS runId
        FROM alice_runs r
        JOIN alice_conversations c ON c.environment_id = r.environment_id
          AND c.owner_scope = r.owner_scope AND c.conversation_id = r.conversation_id
          AND c.lifecycle = 'active'
        JOIN alice_conversation_messages m ON m.environment_id = r.environment_id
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

  const readScopeStreamPosition = Effect.fn("AliceStore.readScopeStreamPosition")(
    function* (caller: AliceCaller) {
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

  const readScopeContextEpoch = Effect.fn("AliceStore.readScopeContextEpoch")(function* (
    caller: AliceCaller,
  ) {
    return yield* readEpoch(yield* resolveOwnerPrincipal(caller));
  });

  const advanceEpoch = Effect.fn("AliceStore.advanceEpoch")(
    function* (owner: AliceOwner, now: string) {
      const [row] = yield* sql<{ readonly epoch: number }>`
      INSERT INTO alice_scope_states (
        environment_id, owner_scope, owner_principal_id, scope_context_epoch, event_sequence, created_at, updated_at
      ) VALUES (${owner.environmentId}, ${owner.ownerScope}, ${owner.principalId}, 1, 0, ${now}, ${now})
      ON CONFLICT (environment_id, owner_scope) DO UPDATE
      SET scope_context_epoch = scope_context_epoch + 1, updated_at = max(updated_at, excluded.updated_at)
      RETURNING scope_context_epoch AS epoch
    `;
      if (!row) return yield* Effect.die(new Error("Alice scope epoch update returned no row."));
      return AliceScopeContextEpoch.make(row.epoch);
    },
    Effect.catchTags({ SqlError: Effect.die }),
  );

  const bumpScopeContextEpoch = Effect.fn("AliceStore.bumpScopeContextEpoch")(function* (
    caller: AliceCaller,
  ) {
    const owner = yield* resolveOwnerPrincipal(caller);
    const now = DateTime.formatIso(yield* DateTime.now);
    return yield* sql.withTransaction(advanceEpoch(owner, now)).pipe(Effect.orDie);
  });

  return AliceStore.of({
    resolveOwnerPrincipal,
    resolveRunOwner,
    readEpoch,
    nextScopeEventSequence,
    advanceEpoch,
    readMessageEvidence,
    commitMemory,
    readSnapshot,
    commitWork,
    commitNotes,
    commitMatter,
    commitUnderstanding,
    readConversation: Effect.fn("AliceStore.requireConversation")(
      readConversation,
      Effect.catchTags({ SqlError: Effect.die }),
    ),
    hasNoteReference,
    hasNoteCreation,
    readRunInput: Effect.fn("AliceStore.readRunInputPublic")(
      readRunInput,
      Effect.catchTags({ SqlError: Effect.die }),
    ),
    recentContextTurns: Effect.fn("AliceStore.recentContextTurnsPublic")(
      recentContextTurns,
      Effect.catchTags({ SqlError: Effect.die }),
    ),
    saveContextCheckpoint: Effect.fn("AliceStore.saveContextCheckpointPublic")(
      saveContextCheckpoint,
      Effect.catchTags({ SqlError: Effect.die }),
    ),
    createConversation,
    forkConversation,
    appendUserMessage,
    stopRun,
    setConversationTitle,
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

export const layer = Layer.effect(AliceStore, make);
