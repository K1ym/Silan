import {
  type AuthSessionId,
  type ChatAttachment,
  type EnvironmentId,
  IsoDateTime,
  SilanReasoningEffort,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import {
  SilanCredentialEnvVarName,
  SilanCredentialId,
  SilanCredentialRequestId,
  SilanCredentialRequestSaveMode,
  SilanCredentialRequestScope,
  SilanCredentialServiceKind,
  SilanCredentialSlug,
} from "@t3tools/contracts/silan/credentials";
import {
  SilanBotId,
  SilanConversationId,
  SilanMemoryId,
  SilanRevision,
  SilanRunId,
  SilanMessageId,
  SilanSpaceId,
  SilanWorkObjectId,
  type SilanActorBot,
  type SilanConversationMessage,
  type SilanScopeId,
} from "@t3tools/contracts/silan/domain";
import {
  SILAN_MEMORY_EVIDENCE_QUOTE_MAX_LENGTH,
  SilanMemoryGrantId,
  SilanRunMemoryUse,
  summarizeSilanMemoryBody,
  type SilanMemoryAccessKind,
  type SilanMemoryAccessLayer,
  type SilanMemoryEntryKind,
  type SilanMemoryEntryOrigin,
  type SilanMemoryScopeKind,
} from "@t3tools/contracts/silan/memory";
import {
  SILAN_RETRYABLE_FAILURES,
  SILAN_RETRY_SAFE_ACTIVITY_KINDS,
  SilanRunActivity,
  SilanRunEvent,
  SilanMaterialInput,
  SilanRunProjection,
  SilanRunUsage,
  type SilanMaterialReference,
  type SilanModelImage,
  type SilanRunBudget,
  type SilanRunFailure,
  type SilanRunRecovery,
  type SilanRunStatus,
  type SilanRunSummary,
} from "@t3tools/contracts/silan/protocol";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

const REPLAY_LIMIT = 256;
const MAX_STEERING_PER_RUN = 8;
const eventJson = Schema.fromJsonString(SilanRunEvent);
const decodeEvent = Schema.decodeUnknownSync(eventJson);
const encodeEvent = Schema.encodeSync(eventJson);
const offsetsJson = Schema.fromJsonString(Schema.Array(Schema.Int));
const encodeOffsets = Schema.encodeSync(offsetsJson);
const decodeOffsets = Schema.decodeSync(offsetsJson);
const Material = Schema.Struct({
  ...SilanMaterialInput.fields,
  materialId: Schema.String,
  digest: Schema.String,
  revision: Schema.Literal(1),
});
const materialsJson = Schema.fromJsonString(Schema.Array(Material));
const encodeMaterials = Schema.encodeSync(materialsJson);
const decodeMaterials = Schema.decodeEffect(materialsJson);
const decodeMaterialReferences = Schema.decodeOption(
  Schema.fromJsonString(SilanRunProjection.fields.materials.schema),
);
const activityJson = Schema.fromJsonString(SilanRunProjection.fields.activity.schema);
const encodeActivity = Schema.encodeSync(activityJson);
// Persisted activity_json may carry one internal `usage` entry that never reaches clients:
// it is folded into `SilanRunSummary.usage` when a run is read back.
const UsageActivity = Schema.Struct({ kind: Schema.Literal("usage"), ...SilanRunUsage.fields });
type UsageActivity = typeof UsageActivity.Type;
// Internal `found` entries record which material ids a run's findConversations call
// returned; like `usage` they never reach clients.
const FoundActivity = Schema.Struct({
  kind: Schema.Literal("found"),
  materialIds: Schema.Array(Schema.String),
});
// Internal `model` entry stores per-turn overrides (persisted while queued and
// across retries) and the resolved model/effort folded onto `SilanRunSummary`.
const ModelActivity = Schema.Struct({
  kind: Schema.Literal("model"),
  requestedModel: Schema.optionalKey(TrimmedNonEmptyString),
  requestedReasoningEffort: Schema.optionalKey(Schema.NullOr(SilanReasoningEffort)),
  model: Schema.optionalKey(TrimmedNonEmptyString),
  reasoningEffort: Schema.optionalKey(Schema.NullOr(SilanReasoningEffort)),
});
type ModelActivity = typeof ModelActivity.Type;
// Internal `credentialContinuation` entry carries the typed metadata-only result of
// resolved credential request(s) so a resumed run feeds it back to the model without
// storing any plaintext or fake user messages.
export const SilanCredentialContinuationItem = Schema.Struct({
  requestId: SilanCredentialRequestId,
  label: Schema.String,
  status: Schema.Literals(["answered", "declined", "expired"]),
  credential: Schema.optionalKey(
    Schema.Struct({
      credentialId: SilanCredentialId,
      name: Schema.String,
      slug: SilanCredentialSlug,
      serviceKind: SilanCredentialServiceKind,
      envVarName: Schema.NullOr(SilanCredentialEnvVarName),
      scope: SilanCredentialRequestScope,
      spaceId: Schema.NullOr(SilanSpaceId),
      previewHint: Schema.String,
      saveMode: SilanCredentialRequestSaveMode,
    }),
  ),
});
export type SilanCredentialContinuationItem = typeof SilanCredentialContinuationItem.Type;
const CredentialContinuationActivity = Schema.Struct({
  kind: Schema.Literal("credentialContinuation"),
  items: Schema.Array(SilanCredentialContinuationItem),
});
type CredentialContinuationActivity = typeof CredentialContinuationActivity.Type;
const storedActivityJson = Schema.fromJsonString(
  Schema.Array(
    Schema.Union([
      ...SilanRunActivity.members,
      UsageActivity,
      FoundActivity,
      ModelActivity,
      CredentialContinuationActivity,
    ]),
  ),
);
const decodeStoredActivity = Schema.decodeSync(storedActivityJson);
const encodeStoredActivity = Schema.encodeSync(storedActivityJson);
const isInternalStoredActivity = (
  entry: (typeof storedActivityJson.Type)[number],
): entry is
  | UsageActivity
  | typeof FoundActivity.Type
  | ModelActivity
  | CredentialContinuationActivity =>
  entry.kind === "usage" ||
  entry.kind === "found" ||
  entry.kind === "model" ||
  entry.kind === "credentialContinuation";
const usageFromEntry = ({ kind: _kind, ...usage }: UsageActivity): SilanRunUsage => usage;
const namesJson = Schema.fromJsonString(Schema.Array(Schema.String));
const encodeNames = Schema.encodeSync(namesJson);
const decodeNames = Schema.decodeSync(namesJson);
const Anchor = Schema.Struct({
  kind: Schema.Literals(["decision", "correction", "openQuestion"]),
  text: Schema.String,
  sources: Schema.Array(Schema.Struct({ messageId: SilanMessageId, revision: Schema.Number })),
});

const anchorsJson = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.Literal(2),
    anchors: Schema.Array(Anchor),
  }),
);
const encodeAnchors = Schema.encodeSync(anchorsJson);
const decodeAnchors = Schema.decodeEffect(anchorsJson);

export interface SilanRunScope {
  readonly environmentId: EnvironmentId;
  readonly ownerScope: SilanScopeId;
  readonly conversationId: SilanConversationId;
}

export type SilanMaterial = typeof Material.Type;
export type SilanAnchor = typeof Anchor.Type;

export interface SilanRunOutcome {
  readonly truncated?: boolean;
  readonly budgetLimit?: SilanRunBudget;
  readonly memoryUses?: ReadonlyArray<SilanRunMemoryUse>;
}

const MAX_RUN_MEMORY_USES = 32;
const decodeRunMemoryUse = Schema.decodeUnknownSync(SilanRunMemoryUse);

function memoryUsePriority(use: {
  readonly layer: SilanMemoryAccessLayer;
  readonly accessKind: SilanMemoryAccessKind;
  readonly crossSpace: number;
}): number {
  if (use.accessKind === "written") return 0;
  if (use.accessKind === "grantedToBot") return 1;
  if (use.layer === "L2" && use.crossSpace === 1) return 2;
  if (use.layer === "L2") return 3;
  if (use.crossSpace === 1) return 4;
  if (use.accessKind === "searched") return 5;
  if (use.layer === "L1") return 6;
  return 7;
}

interface RunRow
  extends
    SilanRunScope,
    Omit<SilanRunProjection, "materialNames" | "truncated" | "budgetLimited" | "actorBot"> {
  readonly sessionId: AuthSessionId;
  readonly epoch: number;
  readonly materialNamesJson: string;
  readonly activityJson: string;
  readonly lease: string | null;
  readonly truncated: number;
  readonly budgetLimited: number;
  readonly steeringRunId: SilanRunId | null;
  readonly actorBotId?: string | null;
  readonly actorBotName?: string | null;
}

export interface SilanContextTurn {
  readonly messageId: SilanMessageId;
  readonly revision: number;
  readonly ordinal: number;
  readonly input: string;
  readonly attachments?: ReadonlyArray<ChatAttachment>;
  readonly images?: ReadonlyArray<SilanModelImage>;
  readonly text: string | null;
  readonly interrupted?: boolean;
  readonly truncated?: boolean;
  readonly actionSummary?: string;
}

export interface SilanCheckpoint {
  readonly through: number;
  readonly anchors: ReadonlyArray<SilanAnchor>;
}

type RunChange =
  | { readonly type: "runUpdated"; readonly run: SilanRunSummary }
  | {
      readonly type: "activityAppended";
      readonly runId: SilanRunId;
      readonly index: number;
      readonly activity: SilanRunActivity;
    }
  // Progress events have no run row: `record` skips the silan_runs sequence
  // update and only journals them for the conversation scope.
  | Omit<Extract<SilanRunEvent, { type: "workProgress" }>, keyof SilanRunScope | "sequence">
  | { readonly type: "textDelta"; readonly runId: SilanRunId; readonly text: string };

const actorBotFromRow = (
  row: Pick<RunRow, "actorBotId" | "actorBotName">,
): SilanActorBot | undefined =>
  row.actorBotId && row.actorBotName
    ? { botId: SilanBotId.make(row.actorBotId), name: row.actorBotName }
    : undefined;

const summaryFromRow = (row: RunRow): SilanRunSummary => {
  const entries = decodeStoredActivity(row.activityJson);
  const usage = entries.find((entry) => entry.kind === "usage");
  const modelEntry = entries.find((entry) => entry.kind === "model");
  const activity = entries.flatMap((entry) => (isInternalStoredActivity(entry) ? [] : [entry]));
  const recovery = activity.find((entry) => entry.kind === "recovery");
  const effectiveModel = modelEntry?.model ?? modelEntry?.requestedModel;
  const effectiveReasoningEffort =
    modelEntry?.reasoningEffort !== undefined
      ? modelEntry.reasoningEffort
      : modelEntry?.requestedReasoningEffort;
  const actorBot = actorBotFromRow(row);
  return {
    id: row.id,
    inputMessageId: row.inputMessageId,
    status: row.status,
    failure: row.failure,
    materialNames: decodeNames(row.materialNamesJson),
    ...(row.truncated === 1 ? { truncated: true } : {}),
    ...(row.budgetLimited === 1 ? { budgetLimited: true } : {}),
    ...(row.steeringRunId && row.status === "queued" ? { steering: "pending" } : {}),
    ...(row.steeringRunId && row.status === "completed" ? { steering: "consumed" } : {}),
    ...(activity.length > 0 ? { activity } : {}),
    ...(usage === undefined ? {} : { usage: usageFromEntry(usage) }),
    ...(effectiveModel === undefined ? {} : { model: effectiveModel }),
    ...(effectiveReasoningEffort === undefined
      ? {}
      : { reasoningEffort: effectiveReasoningEffort }),
    ...(actorBot === undefined ? {} : { actorBot }),
    ...(recovery ? { recovered: recovery.recovered } : {}),
  };
};

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  type Listener = { readonly queue: Queue.Queue<void>; durable: boolean };
  const listeners = new Map<SilanConversationId, Set<Listener>>();
  const subscribe = Effect.fn("SilanRunStore.subscribe")(function* (id: SilanConversationId) {
    const queue = yield* Queue.sliding<void>(1);
    const listener = { queue, durable: false };
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const existing = listeners.get(id);
        if (existing) existing.add(listener);
        else listeners.set(id, new Set([listener]));
      }),
      () =>
        Effect.sync(() => {
          const existing = listeners.get(id);
          existing?.delete(listener);
          if (existing?.size === 0) listeners.delete(id);
        }).pipe(Effect.andThen(Queue.shutdown(queue))),
    );
    return listener;
  });

  function notify(id: SilanConversationId, durable: boolean) {
    for (const listener of listeners.get(id) ?? []) {
      if (durable) listener.durable = true;
      Queue.offerUnsafe(listener.queue, undefined);
    }
  }

  const columns = sql`
    r.run_id AS id, r.environment_id AS environmentId, r.owner_scope AS ownerScope,
    r.conversation_id AS conversationId, r.input_message_id AS inputMessageId,
    r.session_id AS sessionId, r.scope_context_epoch AS epoch,
    r.material_names_json AS materialNamesJson, r.activity_json AS activityJson,
    r.status, r.text, r.failure, r.sequence, r.lease, r.truncated, r.budget_limited AS budgetLimited,
    r.steering_run_id AS steeringRunId,
    r.actor_bot_id AS actorBotId, r.actor_bot_name AS actorBotName
  `;
  const scoped = (scope: SilanRunScope) => sql`
    environment_id = ${scope.environmentId} AND owner_scope = ${scope.ownerScope}
    AND conversation_id = ${scope.conversationId}
  `;

  const record = Effect.fn("SilanRunStore.record")(function* (
    scope: SilanRunScope,
    runId: SilanRunId | undefined,
    change: RunChange,
    offsets: readonly number[] = [],
  ) {
    const count = offsets.length + 1;
    const terminal =
      change.type === "runUpdated" &&
      change.run.status !== "queued" &&
      change.run.status !== "running" &&
      change.run.steering !== "consumed";
    const [position] = yield* sql<{ readonly sequence: number }>`
      INSERT INTO silan_run_sequences (environment_id, owner_scope, conversation_id, sequence)
      VALUES (${scope.environmentId}, ${scope.ownerScope}, ${scope.conversationId}, ${count})
      ON CONFLICT (environment_id, owner_scope, conversation_id) DO UPDATE SET
        sequence = sequence + ${count},
        reserved_sequence = CASE WHEN ${Number(terminal)} AND NOT EXISTS (
          SELECT 1 FROM silan_runs WHERE ${scoped(scope)} AND status = 'running'
        ) THEN 0 ELSE reserved_sequence END
      RETURNING sequence
    `;
    if (!position) return yield* Effect.die("Missing Silan run sequence");
    const { sequence } = position;
    const event = {
      environmentId: scope.environmentId,
      ownerScope: scope.ownerScope,
      conversationId: scope.conversationId,
      sequence,
      ...change,
    };
    if (runId !== undefined) {
      yield* sql`
        UPDATE silan_runs SET sequence = ${sequence} WHERE run_id = ${runId}
      `;
    }
    yield* sql`
      INSERT INTO silan_run_events (environment_id, owner_scope, conversation_id, sequence, event_json, text_offsets)
      VALUES (${scope.environmentId}, ${scope.ownerScope}, ${scope.conversationId}, ${sequence}, ${encodeEvent(event)},
        ${offsets.length ? encodeOffsets(offsets) : null})
    `;
    yield* sql`DELETE FROM silan_run_events WHERE ${scoped(scope)} AND sequence <= ${sequence - REPLAY_LIMIT}`;
  });

  const recordWorkProgress = Effect.fn("SilanRunStore.recordWorkProgress")(function* (
    scope: SilanRunScope,
    change: Extract<RunChange, { type: "workProgress" }>,
  ) {
    yield* record(scope, undefined, change);
  });

  const active = Effect.fn("SilanRunStore.active")(function* (scope: SilanRunScope) {
    const [row] = yield* sql`
      SELECT 1 FROM silan_runs WHERE ${scoped(scope)} AND status IN ('queued', 'running')
    `;
    return row !== undefined;
  });

  const queueState = Effect.fn("SilanRunStore.queueState")(function* (scope: SilanRunScope) {
    const [running] = yield* sql<{ readonly id: SilanRunId }>`
      SELECT run_id AS id FROM silan_runs WHERE ${scoped(scope)} AND status = 'running'
    `;
    const [queue] = yield* sql<{ readonly count: number; readonly ahead: number }>`
      SELECT count(*) AS count,
        count(*) FILTER (WHERE steering_run_id IS NOT ${running?.id ?? null}) AS ahead
      FROM silan_runs WHERE ${scoped(scope)} AND status = 'queued'
    `;
    if (!running || queue?.ahead) return { count: queue?.count ?? 0 };
    const [steering] = yield* sql<{ readonly count: number }>`
      SELECT count(*) AS count FROM silan_runs WHERE steering_run_id = ${running.id}
    `;
    return {
      count: queue?.count ?? 0,
      steeringRunId: (steering?.count ?? 0) < MAX_STEERING_PER_RUN ? running.id : undefined,
    };
  });

  const insert = Effect.fn("SilanRunStore.insert")(function* (
    message: SilanConversationMessage,
    sessionId: AuthSessionId,
    epoch: number,
    materials: ReadonlyArray<SilanMaterial>,
    steeringRunId?: SilanRunId,
    overrides?: {
      readonly model?: string;
      readonly reasoningEffort?: SilanReasoningEffort | null;
    },
    actorBot?: SilanActorBot,
  ) {
    const id = SilanRunId.make(yield* random.uuidV4());
    const materialNames = materials.map(({ name }) => name);
    const hasOverrides = overrides?.model !== undefined || overrides?.reasoningEffort !== undefined;
    const initialActivity = hasOverrides
      ? encodeStoredActivity([
          {
            kind: "model",
            ...(overrides?.model === undefined ? {} : { requestedModel: overrides.model }),
            ...(overrides?.reasoningEffort === undefined
              ? {}
              : { requestedReasoningEffort: overrides.reasoningEffort }),
          },
        ])
      : "[]";
    yield* sql`
      INSERT INTO silan_runs (
        run_id, environment_id, owner_scope, conversation_id, input_message_id, session_id,
        scope_context_epoch, materials_json, material_names_json, activity_json, status, created_at,
        steering_run_id, actor_bot_id, actor_bot_name
      ) VALUES (
        ${id}, ${message.environmentId}, ${message.ownerScope}, ${message.conversationId}, ${message.id},
        ${sessionId}, ${epoch}, ${encodeMaterials(materials)},
        ${encodeNames(materialNames)}, ${initialActivity}, 'queued', ${message.createdAt},
        ${steeringRunId ?? null}, ${actorBot?.botId ?? null}, ${actorBot?.name ?? null}
      )
    `;
    yield* record(message, id, {
      type: "runUpdated",
      run: {
        id,
        inputMessageId: message.id,
        status: "queued",
        failure: null,
        materialNames,
        ...(steeringRunId ? { steering: "pending" } : {}),
        ...(overrides?.model === undefined ? {} : { model: overrides.model }),
        ...(overrides?.reasoningEffort === undefined
          ? {}
          : { reasoningEffort: overrides.reasoningEffort }),
        ...(actorBot === undefined ? {} : { actorBot }),
      },
    });
    return id;
  });

  const steering = Effect.fn("SilanRunStore.steering")(function* (
    runId: SilanRunId,
    status: "queued" | "completed",
  ) {
    return yield* sql<Pick<RunRow, "id" | "inputMessageId" | "sessionId">>`
      SELECT run_id AS id, input_message_id AS inputMessageId, session_id AS sessionId
      FROM silan_runs WHERE steering_run_id = ${runId} AND status = ${status}
      ORDER BY rowid LIMIT ${MAX_STEERING_PER_RUN}
    `;
  });

  const consumeSteering = Effect.fn("SilanRunStore.consumeSteering")(function* (
    run: SilanRunScope & { readonly id: SilanRunId },
    id: SilanRunId,
  ) {
    const [row] = yield* sql<RunRow>`
      UPDATE silan_runs SET status = 'completed'
      WHERE run_id = ${id} AND steering_run_id = ${run.id} AND status = 'queued'
      RETURNING run_id AS id, input_message_id AS inputMessageId, status, failure,
        material_names_json AS materialNamesJson, activity_json AS activityJson,
        steering_run_id AS steeringRunId,
        actor_bot_id AS actorBotId, actor_bot_name AS actorBotName
    `;
    if (!row) return yield* Effect.die("Missing queued Silan steering message");
    yield* record(run, id, { type: "runUpdated", run: summaryFromRow(row) });
  });

  const get = Effect.fn("SilanRunStore.get")(function* (id: SilanRunId) {
    const [row] = yield* sql<RunRow>`
      SELECT ${columns} FROM silan_runs r WHERE r.run_id = ${id}
    `;
    if (!row) return undefined;
    const {
      materialNamesJson: _materialNamesJson,
      activityJson: _activityJson,
      actorBotId: _actorBotId,
      actorBotName: _actorBotName,
      ...fields
    } = row;
    const actorBot = actorBotFromRow(row);
    const entries = decodeStoredActivity(row.activityJson);
    const recovery = entries.find((entry) => entry.kind === "recovery");
    const modelEntry = entries.find((entry) => entry.kind === "model");
    const continuationEntry = entries.find((entry) => entry.kind === "credentialContinuation");
    const effectiveModel = modelEntry?.model ?? modelEntry?.requestedModel;
    return {
      ...fields,
      truncated: row.truncated === 1,
      budgetLimited: row.budgetLimited === 1,
      ...(actorBot === undefined ? {} : { actorBot }),
      ...(recovery ? { recovered: recovery.recovered } : {}),
      ...(continuationEntry && continuationEntry.items.length > 0
        ? { credentialContinuations: continuationEntry.items }
        : {}),
      ...(effectiveModel === undefined ? {} : { model: effectiveModel }),
      ...(modelEntry?.requestedModel === undefined
        ? {}
        : { requestedModel: modelEntry.requestedModel }),
      ...(modelEntry?.requestedReasoningEffort === undefined
        ? {}
        : { requestedReasoningEffort: modelEntry.requestedReasoningEffort }),
    };
  });

  const requeue = Effect.fn("SilanRunStore.requeue")(function* (
    scope: SilanRunScope,
    id: SilanRunId,
    sessionId: AuthSessionId,
    epoch: number,
  ) {
    const newRunId = SilanRunId.make(yield* random.uuidV4());
    yield* sql`PRAGMA defer_foreign_keys = ON`;
    const [row] = yield* sql<RunRow>`
      UPDATE silan_runs SET run_id = ${newRunId}, status = 'queued', session_id = ${sessionId},
        failure = NULL, scope_context_epoch = ${epoch}
      WHERE ${scoped(scope)} AND run_id = ${id}
        AND (
          status = 'interrupted' OR (
            status = 'failed' AND failure IN ${sql.in([...SILAN_RETRYABLE_FAILURES])}
            AND NOT EXISTS (
              SELECT 1 FROM json_each(activity_json)
              WHERE json_extract(value, '$.kind') NOT IN ${sql.in([...SILAN_RETRY_SAFE_ACTIVITY_KINDS, "usage", "found", "model", "credentialContinuation"])}
                OR (json_extract(value, '$.kind') = 'tool' AND json_extract(value, '$.mutating') = 1)
            )
          )
        )
      RETURNING run_id AS id, input_message_id AS inputMessageId, status, failure,
        material_names_json AS materialNamesJson, activity_json AS activityJson,
        actor_bot_id AS actorBotId, actor_bot_name AS actorBotName
    `;
    if (!row) return undefined;
    yield* sql`UPDATE silan_work SET source_run_id = ${newRunId} WHERE source_run_id = ${id}`;
    yield* sql`UPDATE silan_runs SET steering_run_id = ${newRunId} WHERE steering_run_id = ${id}`;
    yield* sql`UPDATE silan_memory_access_log SET run_id = ${newRunId} WHERE run_id = ${id}`;
    yield* sql`UPDATE silan_memory_grants SET source_run_id = ${newRunId} WHERE source_run_id = ${id}`;
    yield* sql`UPDATE silan_credential_requests SET run_id = ${newRunId} WHERE run_id = ${id}`;
    yield* record(scope, newRunId, { type: "runUpdated", run: summaryFromRow(row) });
    return { runId: newRunId, inputMessageId: row.inputMessageId };
  });

  const requeueForCredentialResult = Effect.fn("SilanRunStore.requeueForCredentialResult")(
    function* (
      scope: SilanRunScope,
      id: SilanRunId,
      sessionId: AuthSessionId | undefined,
      epoch: number,
      items: ReadonlyArray<SilanCredentialContinuationItem>,
    ) {
      if (items.length === 0) return undefined;
      const [existing] = yield* sql<RunRow>`
        SELECT ${columns} FROM silan_runs r
        WHERE r.environment_id = ${scope.environmentId}
          AND r.owner_scope = ${scope.ownerScope}
          AND r.conversation_id = ${scope.conversationId}
          AND r.run_id = ${id}
          AND r.status IN ('completed', 'interrupted')
          AND r.steering_run_id IS NULL
      `;
      if (!existing) return undefined;
      const entries = decodeStoredActivity(existing.activityJson).filter(
        (entry) => entry.kind !== "credentialContinuation",
      );
      const nextActivity = encodeStoredActivity([
        ...entries,
        { kind: "credentialContinuation", items: [...items] },
      ]);
      const nextSessionId = sessionId ?? existing.sessionId;
      const newRunId = SilanRunId.make(yield* random.uuidV4());
      yield* sql`PRAGMA defer_foreign_keys = ON`;
      const [row] = yield* sql<RunRow>`
        UPDATE silan_runs
        SET run_id = ${newRunId},
            status = 'queued',
            session_id = ${nextSessionId},
            failure = NULL,
            lease = NULL,
            scope_context_epoch = ${epoch},
            activity_json = ${nextActivity}
        WHERE ${scoped(scope)}
          AND run_id = ${id}
          AND status IN ('completed', 'interrupted')
          AND steering_run_id IS NULL
        RETURNING run_id AS id, input_message_id AS inputMessageId, status, failure,
          material_names_json AS materialNamesJson, activity_json AS activityJson,
          actor_bot_id AS actorBotId, actor_bot_name AS actorBotName
      `;
      if (!row) return undefined;
      yield* sql`UPDATE silan_work SET source_run_id = ${newRunId} WHERE source_run_id = ${id}`;
      yield* sql`UPDATE silan_runs SET steering_run_id = ${newRunId} WHERE steering_run_id = ${id}`;
      yield* sql`UPDATE silan_memory_access_log SET run_id = ${newRunId} WHERE run_id = ${id}`;
      yield* sql`UPDATE silan_memory_grants SET source_run_id = ${newRunId} WHERE source_run_id = ${id}`;
      yield* sql`UPDATE silan_credential_requests SET run_id = ${newRunId} WHERE run_id = ${id}`;
      yield* record(scope, newRunId, { type: "runUpdated", run: summaryFromRow(row) });
      return { runId: newRunId, inputMessageId: row.inputMessageId };
    },
  );

  const start = Effect.fn("SilanRunStore.start")(function* (id: SilanRunId, lease: string) {
    const [row] = yield* sql<RunRow>`
      UPDATE silan_runs AS r SET status = 'running', lease = ${lease}, steering_run_id = NULL
      WHERE run_id = ${id} AND status = 'queued'
      RETURNING run_id AS id, environment_id AS environmentId, owner_scope AS ownerScope,
        conversation_id AS conversationId, input_message_id AS inputMessageId, status, failure,
        material_names_json AS materialNamesJson, activity_json AS activityJson,
        actor_bot_id AS actorBotId, actor_bot_name AS actorBotName
    `;
    if (row) yield* record(row, id, { type: "runUpdated", run: summaryFromRow(row) });
    return row !== undefined;
  });

  const append = Effect.fn("SilanRunStore.append")(function* (
    id: SilanRunId,
    lease: string,
    text: string,
    offsets?: readonly number[],
  ) {
    const [row] = yield* sql<SilanRunScope>`
      UPDATE silan_runs SET text = text || ${text}
      WHERE run_id = ${id} AND status = 'running' AND lease = ${lease}
      RETURNING environment_id AS environmentId, owner_scope AS ownerScope, conversation_id AS conversationId
    `;
    if (row) yield* record(row, id, { type: "textDelta", runId: id, text }, offsets);
    return row !== undefined;
  });

  function appendActivity(activity: SilanRunActivity) {
    const encoded = encodeActivity([activity]);
    const previous =
      activity.kind === "plan" || activity.kind === "recovery"
        ? sql`json_remove(activity_json, coalesce(
          (SELECT '$[' || key || ']' FROM json_each(activity_json)
            WHERE json_extract(value, '$.kind') = ${activity.kind}), '$[#]'
        ))`
        : sql`activity_json`;
    return sql`json_insert(${previous}, '$[#]', json_extract(${encoded}, '$[0]'))`;
  }

  const recordActivity = Effect.fn("SilanRunStore.recordActivity")(function* (
    id: SilanRunId,
    lease: string,
    activity: SilanRunActivity,
  ) {
    const [row] = yield* sql<RunRow>`
      UPDATE silan_runs SET activity_json = ${appendActivity(activity)}
      WHERE run_id = ${id} AND status = 'running' AND lease = ${lease}
      RETURNING run_id AS id, environment_id AS environmentId, owner_scope AS ownerScope,
        conversation_id AS conversationId, input_message_id AS inputMessageId, status, failure,
        material_names_json AS materialNamesJson, activity_json AS activityJson,
        actor_bot_id AS actorBotId, actor_bot_name AS actorBotName
    `;
    if (row) {
      // The appended entry is always the last client-visible one; internal
      // `usage`/`found`/`model` entries share the array but are never pushed or counted.
      const index =
        decodeStoredActivity(row.activityJson).filter((entry) => !isInternalStoredActivity(entry))
          .length - 1;
      yield* record(row, id, { type: "activityAppended", runId: id, index, activity });
    }
    return row !== undefined;
  });

  const recordCompletedActivity = Effect.fn("SilanRunStore.recordCompletedActivity")(function* (
    id: SilanRunId,
    activity: SilanRunActivity,
  ) {
    const [row] = yield* sql<RunRow>`
      UPDATE silan_runs SET activity_json = ${appendActivity(activity)}
      WHERE run_id = ${id} AND status = 'completed'
      RETURNING run_id AS id, environment_id AS environmentId, owner_scope AS ownerScope,
        conversation_id AS conversationId, input_message_id AS inputMessageId, status, failure,
        material_names_json AS materialNamesJson, activity_json AS activityJson,
        actor_bot_id AS actorBotId, actor_bot_name AS actorBotName
    `;
    if (row) {
      const index =
        decodeStoredActivity(row.activityJson).filter((entry) => !isInternalStoredActivity(entry))
          .length - 1;
      yield* record(row, id, { type: "activityAppended", runId: id, index, activity });
    }
    return row !== undefined;
  });

  // Grant inspectMaterial the material ids this run's findConversations returned.
  // The grant lives only on the fenced run's row, so later runs cannot reuse it.
  const recordFoundMaterials = Effect.fn("SilanRunStore.recordFoundMaterials")(function* (
    run: SilanRunScope & { readonly id: SilanRunId },
    lease: string,
    materialIds: ReadonlyArray<string>,
  ) {
    if (materialIds.length === 0) return false;
    const encoded = encodeStoredActivity([
      { kind: "found", materialIds: [...new Set(materialIds)] },
    ]);
    const [row] = yield* sql`
      UPDATE silan_runs SET activity_json = json_insert(activity_json, '$[#]', json_extract(${encoded}, '$[0]'))
      WHERE ${scoped(run)} AND run_id = ${run.id} AND status = 'running' AND lease = ${lease}
      RETURNING run_id AS id
    `;
    return row !== undefined;
  });

  const recoveryForRun = Effect.fn("SilanRunStore.recoveryForRun")(function* (id: SilanRunId) {
    const [recovered] = yield* sql<SilanRunRecovery>`
      SELECT count(*) FILTER (WHERE recovered = 1 AND state = 'committed') AS committed,
        count(*) FILTER (WHERE retried = 1) AS retried,
        count(*) FILTER (WHERE state = 'unknown') AS unknown
      FROM silan_action_journal WHERE run_id = ${id} AND (recovered = 1 OR retried = 1)
      HAVING count(*) > 0
    `;
    return recovered;
  });

  const settle = Effect.fn("SilanRunStore.settle")(function* (
    id: SilanRunId,
    lease: string,
    status: Exclude<SilanRunStatus, "queued" | "running">,
    failure: SilanRunFailure | null,
    outcome?: SilanRunOutcome,
  ) {
    const limit = outcome?.budgetLimit;
    const activity = limit
      ? sql`json_insert(activity_json, '$[#]', json_extract(${encodeActivity([{ kind: "budget", limit }])}, '$[0]'))`
      : sql`activity_json`;
    const [row] = yield* sql<RunRow>`
      UPDATE silan_runs SET status = ${status}, failure = ${failure}, lease = NULL,
        truncated = ${Number(outcome?.truncated === true)},
        budget_limited = ${Number(limit !== undefined)}, activity_json = ${activity}
      WHERE run_id = ${id} AND status = 'running' AND lease = ${lease}
      RETURNING run_id AS id, environment_id AS environmentId, owner_scope AS ownerScope,
        conversation_id AS conversationId, input_message_id AS inputMessageId, status, failure,
        material_names_json AS materialNamesJson, activity_json AS activityJson,
        actor_bot_id AS actorBotId, actor_bot_name AS actorBotName,
        truncated, budget_limited AS budgetLimited
    `;
    if (row) {
      const summary = summaryFromRow(row);
      const memoryUses = outcome?.memoryUses;
      yield* record(row, id, {
        type: "runUpdated",
        run: memoryUses && memoryUses.length > 0 ? { ...summary, memoryUses } : summary,
      });
    }
    return row !== undefined;
  });

  const mergeUsage = Effect.fn("SilanRunStore.mergeUsage")(function* (
    id: SilanRunId,
    usage: SilanRunUsage,
  ) {
    const [existing] = yield* sql<RunRow>`
      SELECT ${columns} FROM silan_runs r WHERE r.run_id = ${id}
    `;
    if (!existing) return false;
    const entries = decodeStoredActivity(existing.activityJson);
    const index = entries.findIndex((entry) => entry.kind === "usage");
    const base = index === -1 ? undefined : usageFromEntry(entries[index] as UsageActivity);
    const merged: UsageActivity = {
      kind: "usage",
      modelCalls: (base?.modelCalls ?? 0) + usage.modelCalls,
      inputTokens: (base?.inputTokens ?? 0) + usage.inputTokens,
      outputTokens: (base?.outputTokens ?? 0) + usage.outputTokens,
      ...((base?.cachedInputTokens ?? usage.cachedInputTokens) === undefined
        ? {}
        : {
            cachedInputTokens: (base?.cachedInputTokens ?? 0) + (usage.cachedInputTokens ?? 0),
          }),
      ...((base?.reasoningTokens ?? usage.reasoningTokens) === undefined
        ? {}
        : {
            reasoningTokens: (base?.reasoningTokens ?? 0) + (usage.reasoningTokens ?? 0),
          }),
      ...((base?.costUsd ?? usage.costUsd) === undefined
        ? {}
        : { costUsd: (base?.costUsd ?? 0) + (usage.costUsd ?? 0) }),
      durationMs: (base?.durationMs ?? 0) + usage.durationMs,
      ...(base?.firstTokenMs !== undefined
        ? { firstTokenMs: base.firstTokenMs }
        : usage.firstTokenMs === undefined
          ? {}
          : { firstTokenMs: usage.firstTokenMs }),
      ...(base?.wallClockBudgetMs !== undefined
        ? { wallClockBudgetMs: base.wallClockBudgetMs }
        : usage.wallClockBudgetMs === undefined
          ? {}
          : { wallClockBudgetMs: usage.wallClockBudgetMs }),
    };
    const [row] = yield* sql<RunRow>`
      UPDATE silan_runs SET activity_json = ${encodeStoredActivity(
        index === -1
          ? [...entries, merged]
          : entries.map((entry, i) => (i === index ? merged : entry)),
      )}
      WHERE run_id = ${id}
      RETURNING run_id AS id, environment_id AS environmentId, owner_scope AS ownerScope,
        conversation_id AS conversationId, input_message_id AS inputMessageId, status, failure,
        material_names_json AS materialNamesJson, activity_json AS activityJson,
        actor_bot_id AS actorBotId, actor_bot_name AS actorBotName,
        steering_run_id AS steeringRunId, truncated, budget_limited AS budgetLimited
    `;
    if (!row) return false;
    // A run already at rest gains no other event carrying this merge, so publish it now;
    // in-flight merges ride the terminal runUpdated that settle emits.
    if (row.status !== "queued" && row.status !== "running") {
      yield* record(row, id, { type: "runUpdated", run: summaryFromRow(row) });
    }
    return true;
  });

  const setRunModel = Effect.fn("SilanRunStore.setRunModel")(function* (
    id: SilanRunId,
    lease: string,
    actual: {
      readonly model: string;
      readonly reasoningEffort?: SilanReasoningEffort | null;
    },
  ) {
    const [existing] = yield* sql<RunRow>`
      SELECT ${columns} FROM silan_runs r WHERE r.run_id = ${id} AND r.status = 'running' AND r.lease = ${lease}
    `;
    if (!existing) return false;
    const entries = decodeStoredActivity(existing.activityJson);
    const index = entries.findIndex((entry) => entry.kind === "model");
    const prev = index === -1 ? undefined : (entries[index] as ModelActivity);
    const merged: ModelActivity = {
      kind: "model",
      ...(prev?.requestedModel === undefined ? {} : { requestedModel: prev.requestedModel }),
      ...(prev?.requestedReasoningEffort === undefined
        ? {}
        : { requestedReasoningEffort: prev.requestedReasoningEffort }),
      model: actual.model,
      ...(actual.reasoningEffort === undefined ? {} : { reasoningEffort: actual.reasoningEffort }),
    };
    const [row] = yield* sql`
      UPDATE silan_runs SET activity_json = ${encodeStoredActivity(
        index === -1
          ? [...entries, merged]
          : entries.map((entry, i) => (i === index ? merged : entry)),
      )}
      WHERE run_id = ${id} AND status = 'running' AND lease = ${lease}
      RETURNING run_id AS id
    `;
    return row !== undefined;
  });

  const isRunning = Effect.fn("SilanRunStore.isRunning")(function* (
    run: SilanRunScope & {
      readonly id: SilanRunId;
      readonly sessionId: AuthSessionId;
    },
    lease: string,
  ) {
    const [row] = yield* sql`
      SELECT 1 FROM silan_runs WHERE ${scoped(run)} AND run_id = ${run.id}
        AND session_id = ${run.sessionId}
        AND status = 'running' AND lease = ${lease}
    `;
    return row !== undefined;
  });

  const advanceContextEpoch = Effect.fn("SilanRunStore.advanceContextEpoch")(function* (
    run: SilanRunScope & { readonly id: SilanRunId },
    lease: string,
    epoch: number,
  ) {
    const rows = yield* sql`
      UPDATE silan_runs
      SET scope_context_epoch = ${epoch}, context_text_offset = length(CAST(text AS BLOB))
      WHERE ${scoped(run)} AND run_id = ${run.id} AND status = 'running' AND lease = ${lease}
      RETURNING run_id
    `;
    return rows.length === 1;
  });

  const recordInterruptions = Effect.fn("SilanRunStore.recordInterruptions")(function* (
    rows: ReadonlyArray<RunRow>,
  ) {
    for (const row of rows) {
      yield* record(row, row.id, { type: "runUpdated", run: summaryFromRow(row) });
    }
  });

  const stop = Effect.fn("SilanRunStore.stop")(function* (scope: SilanRunScope, id: SilanRunId) {
    yield* sql`
      UPDATE silan_action_journal SET state = 'unknown', recovered = 1
      WHERE run_id = ${id} AND tool GLOB 'mcp_*' AND state = 'executing'
        AND EXISTS (SELECT 1 FROM silan_runs WHERE ${scoped(scope)} AND run_id = ${id} AND status = 'running')
    `;
    const recovered = yield* recoveryForRun(id);
    const activity = recovered?.unknown
      ? appendActivity({ kind: "recovery", recovered })
      : sql`activity_json`;
    const changed = yield* sql<RunRow>`
      UPDATE silan_runs SET status = 'interrupted', failure = NULL, lease = NULL, steering_run_id = NULL, activity_json = ${activity}
      WHERE ${scoped(scope)} AND run_id = ${id} AND status IN ('queued', 'running')
        AND steering_run_id IS NULL
      RETURNING run_id AS id, environment_id AS environmentId, owner_scope AS ownerScope,
        conversation_id AS conversationId, input_message_id AS inputMessageId,
        status, failure, material_names_json AS materialNamesJson, activity_json AS activityJson,
        actor_bot_id AS actorBotId, actor_bot_name AS actorBotName
    `;
    yield* recordInterruptions(changed);
    const [row] = yield* sql<RunRow>`
      SELECT ${columns} FROM silan_runs r WHERE ${scoped(scope)} AND run_id = ${id}
    `;
    return (
      row && {
        changed: changed.length > 0,
        run: { ...summaryFromRow(row), text: row.text, sequence: row.sequence },
      }
    );
  });

  const stopActive = Effect.fn("SilanRunStore.stopActive")(function* (scope: SilanRunScope) {
    const activeRows = yield* sql<{
      readonly id: SilanRunId;
      readonly status: SilanRunStatus;
    }>`
      SELECT run_id AS id, status FROM silan_runs
      WHERE ${scoped(scope)} AND status IN ('running', 'queued') AND steering_run_id IS NULL
      ORDER BY CASE status WHEN 'running' THEN 0 ELSE 1 END, created_at ASC, rowid ASC
    `;
    if (activeRows.length === 0) {
      return {
        stoppedRunIds: [] as ReadonlyArray<SilanRunId>,
        interruptedRun: undefined as SilanRunProjection | undefined,
      };
    }
    const stoppedRunIds: SilanRunId[] = [];
    let interruptedRun: SilanRunProjection | undefined;
    for (const candidate of activeRows) {
      const stopped = yield* stop(scope, candidate.id);
      if (!stopped || !stopped.changed) continue;
      stoppedRunIds.push(candidate.id);
      if (interruptedRun === undefined) {
        interruptedRun = stopped.run;
      }
    }
    return { stoppedRunIds, interruptedRun };
  });

  const reserveTextSequence = Effect.fn("SilanRunStore.reserveTextSequence")(function* (
    scope: SilanRunScope,
    budget: number,
  ) {
    const [row] = yield* sql<{ readonly sequence: number }>`
      UPDATE silan_run_sequences SET reserved_sequence = sequence + ${budget}
      WHERE ${scoped(scope)} RETURNING sequence
    `;
    if (!row) return yield* Effect.die("Missing Silan run sequence");
    return row.sequence;
  });

  const skipText = Effect.fn("SilanRunStore.skipText")(function* (
    scope: SilanRunScope,
    sequence: number,
  ) {
    yield* sql`UPDATE silan_run_sequences SET sequence = max(sequence, ${sequence}) WHERE ${scoped(scope)}`;
  });

  const recover = Effect.fn("SilanRunStore.recover")(function* (
    classified: ReadonlySet<SilanRunId>,
  ) {
    // A crash can lose live text, so resume beyond every position its stream could have sent.
    yield* sql`
      UPDATE silan_run_sequences SET sequence = reserved_sequence
      WHERE reserved_sequence > sequence AND (environment_id, owner_scope, conversation_id) IN (
        SELECT environment_id, owner_scope, conversation_id FROM silan_runs
        WHERE status IN ('queued', 'running') AND status = 'running'
      )
    `;
    for (const id of classified) {
      const recovered = yield* recoveryForRun(id);
      if (!recovered) continue;
      const [row] = yield* sql<RunRow>`
        UPDATE silan_runs SET activity_json = ${appendActivity({ kind: "recovery", recovered })}
        WHERE run_id = ${id}
        RETURNING run_id AS id, environment_id AS environmentId, owner_scope AS ownerScope,
          conversation_id AS conversationId, input_message_id AS inputMessageId, status, failure,
          material_names_json AS materialNamesJson, activity_json AS activityJson,
          actor_bot_id AS actorBotId, actor_bot_name AS actorBotName
      `;
      if (row?.status === "interrupted") {
        yield* record(row, row.id, { type: "runUpdated", run: summaryFromRow(row) });
      }
    }
    const rows = yield* sql<RunRow>`
      UPDATE silan_runs SET status = 'interrupted', failure = NULL, lease = NULL
      WHERE status = 'running'
      RETURNING run_id AS id, environment_id AS environmentId, owner_scope AS ownerScope,
        conversation_id AS conversationId, input_message_id AS inputMessageId,
        status, failure, material_names_json AS materialNamesJson, activity_json AS activityJson,
        actor_bot_id AS actorBotId, actor_bot_name AS actorBotName
    `;
    yield* recordInterruptions(rows);
  });

  const position = Effect.fn("SilanRunStore.position")(function* (scope: SilanRunScope) {
    const [row] = yield* sql<{ readonly sequence: number }>`
      SELECT sequence FROM silan_run_sequences WHERE ${scoped(scope)}
    `;
    return row?.sequence ?? 0;
  });

  const replay = Effect.fn("SilanRunStore.replay")(function* (scope: SilanRunScope, after: number) {
    const rows = yield* sql<{ readonly eventJson: string; readonly textOffsets: string | null }>`
      SELECT event_json AS eventJson, text_offsets AS textOffsets FROM silan_run_events
      WHERE ${scoped(scope)} AND sequence > ${after}
      ORDER BY sequence LIMIT ${REPLAY_LIMIT}
    `;
    return rows.flatMap(({ eventJson, textOffsets }): SilanRunEvent[] => {
      const event = decodeEvent(eventJson);
      // A newer build may have written events this build cannot read back. Skip
      // them here; the client's sequence gap handling then rebases from a page.
      if (event.type === "ignored") return [];
      if (event.type !== "textDelta" || textOffsets === null) return [event];
      // Keep the original chunk boundaries so a cursor inside the batch can resume at its suffix.
      const offsets = decodeOffsets(textOffsets);
      const first = event.sequence - offsets.length;
      const fromSequence = Math.max(first, after + 1);
      const offset = offsets[fromSequence - first - 1] ?? 0;
      return [{ ...event, fromSequence, text: event.text.slice(offset) }];
    });
  });

  const loadRunMemoryUses = Effect.fn("SilanRunStore.loadRunMemoryUses")(function* (
    scope: Pick<SilanRunScope, "environmentId" | "ownerScope">,
    runIds: ReadonlyArray<SilanRunId>,
  ) {
    const uniqueRunIds = [...new Set(runIds)];
    const result = new Map<SilanRunId, ReadonlyArray<SilanRunMemoryUse>>();
    if (uniqueRunIds.length === 0) return result;
    const rows = yield* sql<{
      readonly runId: string;
      readonly memoryId: string | null;
      readonly memoryRevision: number | null;
      readonly noteObjectId: string | null;
      readonly noteSectionId: string | null;
      readonly layer: SilanMemoryAccessLayer;
      readonly accessKind: SilanMemoryAccessKind;
      readonly botId: string | null;
      readonly grantId: string | null;
      readonly crossSpace: number;
      readonly sourceSpaceId: string | null;
      readonly createdAt: string;
      readonly entryStatus: string | null;
      readonly entrySummary: string | null;
      readonly entryBody: string | null;
      readonly entryEvidenceQuote: string | null;
      readonly entryScopeKind: SilanMemoryScopeKind | null;
      readonly entryOrigin: SilanMemoryEntryOrigin | null;
      readonly entryKind: SilanMemoryEntryKind | null;
      readonly entryConversationId: string | null;
      readonly entryCreatedAt: string | null;
      readonly sourceSpaceTitle: string | null;
    }>`
      SELECT
        l.run_id AS runId,
        l.memory_id AS memoryId,
        l.memory_revision AS memoryRevision,
        l.note_object_id AS noteObjectId,
        l.note_section_id AS noteSectionId,
        l.layer,
        l.access_kind AS accessKind,
        l.bot_id AS botId,
        l.grant_id AS grantId,
        l.cross_space AS crossSpace,
        l.source_space_id AS sourceSpaceId,
        l.created_at AS createdAt,
        e.status AS entryStatus,
        e.summary AS entrySummary,
        e.body AS entryBody,
        e.evidence_quote AS entryEvidenceQuote,
        e.scope_kind AS entryScopeKind,
        e.origin AS entryOrigin,
        e.kind AS entryKind,
        e.conversation_id AS entryConversationId,
        e.created_at AS entryCreatedAt,
        sp.title AS sourceSpaceTitle
      FROM silan_memory_access_log l
      LEFT JOIN silan_memory_entries e
        ON e.environment_id = l.environment_id
       AND e.owner_scope = l.owner_scope
       AND e.memory_id = l.memory_id
      LEFT JOIN silan_spaces sp
        ON sp.environment_id = l.environment_id
       AND sp.owner_scope = l.owner_scope
       AND sp.space_id = l.source_space_id
      WHERE l.environment_id = ${scope.environmentId}
        AND l.owner_scope = ${scope.ownerScope}
        AND l.run_id IN ${sql.in(uniqueRunIds)}
      ORDER BY l.id ASC
    `;

    const grouped = new Map<SilanRunId, Array<(typeof rows)[number]>>();
    for (const row of rows) {
      if (row.entryStatus === "candidate") continue;
      const runId = SilanRunId.make(row.runId);
      const list = grouped.get(runId);
      if (list) list.push(row);
      else grouped.set(runId, [row]);
    }

    for (const [runId, runRows] of grouped) {
      const sorted = runRows.toSorted((a, b) => memoryUsePriority(a) - memoryUsePriority(b));
      const uses: SilanRunMemoryUse[] = [];
      const seen = new Set<string>();
      for (const row of sorted) {
        if (uses.length >= MAX_RUN_MEMORY_USES) break;
        const key = `${row.memoryId ?? ""}\0${row.noteObjectId ?? ""}\0${row.noteSectionId ?? ""}\0${row.layer}\0${row.accessKind}\0${row.grantId ?? ""}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const highSignal =
          row.layer === "L2" ||
          row.accessKind === "written" ||
          row.accessKind === "grantedToBot" ||
          row.crossSpace === 1;
        const rawQuote = highSignal ? (row.entryEvidenceQuote ?? row.entryBody) : null;
        const quote =
          rawQuote !== null && rawQuote.trim().length > 0
            ? summarizeSilanMemoryBody(rawQuote, SILAN_MEMORY_EVIDENCE_QUOTE_MAX_LENGTH)
            : undefined;
        const summary =
          row.entrySummary !== null && row.entrySummary.trim().length > 0
            ? summarizeSilanMemoryBody(row.entrySummary)
            : undefined;
        const sourceSpaceTitle =
          row.sourceSpaceTitle !== null && row.sourceSpaceTitle.trim().length > 0
            ? summarizeSilanMemoryBody(row.sourceSpaceTitle)
            : undefined;
        uses.push(
          decodeRunMemoryUse({
            ...(row.memoryId !== null ? { memoryId: SilanMemoryId.make(row.memoryId) } : {}),
            ...(row.memoryRevision !== null
              ? { memoryRevision: SilanRevision.make(row.memoryRevision) }
              : {}),
            ...(row.noteObjectId !== null
              ? { noteObjectId: SilanWorkObjectId.make(row.noteObjectId) }
              : {}),
            ...(row.noteSectionId !== null ? { noteSectionId: row.noteSectionId } : {}),
            layer: row.layer,
            accessKind: row.accessKind,
            ...(summary !== undefined ? { summary } : {}),
            ...(quote !== undefined ? { quote } : {}),
            ...(row.entryScopeKind !== null ? { scopeKind: row.entryScopeKind } : {}),
            ...(row.entryOrigin !== null ? { origin: row.entryOrigin } : {}),
            ...(row.entryKind !== null ? { kind: row.entryKind } : {}),
            ...(row.crossSpace === 1 ? { crossSpace: true as const } : {}),
            ...(row.sourceSpaceId !== null
              ? { sourceSpaceId: SilanSpaceId.make(row.sourceSpaceId) }
              : {}),
            ...(sourceSpaceTitle !== undefined ? { sourceSpaceTitle } : {}),
            ...(row.entryConversationId !== null
              ? { sourceConversationId: SilanConversationId.make(row.entryConversationId) }
              : {}),
            ...(row.botId !== null ? { botId: SilanBotId.make(row.botId) } : {}),
            ...(row.grantId !== null ? { grantId: SilanMemoryGrantId.make(row.grantId) } : {}),
            createdAt: IsoDateTime.make(row.entryCreatedAt ?? row.createdAt),
          }),
        );
      }
      if (uses.length > 0) result.set(runId, uses);
    }
    return result;
  });

  const page = Effect.fn("SilanRunStore.page")(function* (
    scope: SilanRunScope,
    messages: ReadonlyArray<SilanConversationMessage>,
    includeMaterialReferences: boolean,
  ) {
    if (messages.length === 0) return [];
    const references = includeMaterialReferences
      ? sql`(
      SELECT json_group_array(json_object(
        'materialId', json_extract(value, '$.materialId'),
        'name', json_extract(value, '$.name'),
        'revision', json_extract(value, '$.revision')
      )) FROM json_each(CASE WHEN json_valid(r.materials_json) THEN r.materials_json ELSE '[]' END)
      WHERE type = 'object'
    )`
      : sql`NULL`;
    const rows = yield* sql<RunRow & { readonly materialReferencesJson: string | null }>`
      SELECT ${columns}, ${references} AS materialReferencesJson FROM silan_runs r
      WHERE r.environment_id = ${scope.environmentId} AND r.owner_scope = ${scope.ownerScope}
      AND r.conversation_id = ${scope.conversationId}
      AND r.input_message_id IN ${sql.in(messages.map(({ id }) => id))}
    `;
    const memoryUsesByRun = yield* loadRunMemoryUses(
      scope,
      rows.map((row) => row.id),
    );
    return rows.map((row): SilanRunProjection => {
      const materials =
        row.materialReferencesJson === null
          ? undefined
          : decodeMaterialReferences(row.materialReferencesJson);
      const memoryUses = memoryUsesByRun.get(row.id);
      return {
        ...summaryFromRow(row),
        ...(memoryUses !== undefined && memoryUses.length > 0 ? { memoryUses } : {}),
        ...(materials?._tag === "Some" && materials.value.length > 0
          ? { materials: materials.value }
          : {}),
        sequence: row.sequence,
        text: row.text,
      };
    });
  });

  const materials = Effect.fn("SilanRunStore.materials")(function* (
    id: SilanRunId,
    includeSteering = false,
  ) {
    const rows = yield* sql<{ readonly materialJson: string }>`
      SELECT materials_json AS materialJson FROM silan_runs WHERE run_id = ${id}
      ${includeSteering ? sql`OR (steering_run_id = ${id} AND status = 'completed')` : sql``}
    `;
    const snapshots: SilanMaterial[] = [];
    for (const row of rows) snapshots.push(...(yield* decodeMaterials(row.materialJson)));
    return snapshots;
  });

  // Whether findConversations granted `materialId` to this exact run.
  const materialFound = Effect.fn("SilanRunStore.materialFound")(function* (
    scope: Pick<SilanRunScope, "environmentId" | "ownerScope">,
    id: SilanRunId,
    materialId: string,
  ) {
    const [row] = yield* sql`
      SELECT 1 AS found FROM silan_runs r, json_each(r.activity_json) entry
      WHERE r.environment_id = ${scope.environmentId} AND r.owner_scope = ${scope.ownerScope}
        AND r.run_id = ${id} AND json_extract(entry.value, '$.kind') = 'found'
        AND EXISTS (
          SELECT 1 FROM json_each(json_extract(entry.value, '$.materialIds')) m
          WHERE m.value = ${materialId}
        )
    `;
    return row !== undefined;
  });

  const referenceMaterial = Effect.fn("SilanRunStore.referenceMaterial")(function* (
    scope: SilanRunScope,
    epoch: number,
    reference: SilanMaterialReference,
  ) {
    const [row] = yield* sql<{
      readonly inputMessageId: SilanMessageId;
      readonly materialJson: string;
    }>`
      SELECT r.input_message_id AS inputMessageId, r.materials_json AS materialJson
      FROM silan_runs r
      WHERE r.run_id = ${reference.runId} AND r.environment_id = ${scope.environmentId}
        AND r.owner_scope = ${scope.ownerScope} AND r.conversation_id = ${scope.conversationId}
        AND r.scope_context_epoch = ${epoch}
    `;
    if (!row) return undefined;
    const materials = yield* decodeMaterials(row.materialJson);
    const material = materials.find(
      ({ materialId, revision }) =>
        materialId === reference.materialId && revision === reference.revision,
    );
    return material ? { inputMessageId: row.inputMessageId, material } : undefined;
  });

  const forkBoundary = Effect.fn("SilanRunStore.forkBoundary")(function* (
    scope: SilanRunScope,
    messageId: SilanMessageId,
  ) {
    const [row] = yield* sql<{ readonly ordinal: number; readonly runId: SilanRunId }>`
      SELECT max(m.ordinal) AS ordinal, r.run_id AS runId FROM silan_runs AS r
      JOIN silan_conversation_messages AS m ON m.environment_id = r.environment_id
        AND m.conversation_id = r.conversation_id AND m.lifecycle = 'active'
      LEFT JOIN silan_runs AS s ON s.input_message_id = m.message_id AND s.steering_run_id = r.run_id
      WHERE r.environment_id = ${scope.environmentId} AND r.owner_scope = ${scope.ownerScope}
        AND r.conversation_id = ${scope.conversationId} AND r.input_message_id = ${messageId} AND r.text != ''
        AND (m.message_id = ${messageId} OR s.status = 'completed')
      GROUP BY r.run_id
      HAVING count(*) > 0
    `;
    return row;
  });

  const copyForkDialogue = Effect.fn("SilanRunStore.copyForkDialogue")(function* (
    scope: SilanRunScope,
    conversationId: SilanConversationId,
    ordinal: number,
    includeReply: boolean,
  ) {
    yield* sql`
      WITH source AS (
        SELECT message_id, ordinal, row_number() OVER (ORDER BY ordinal) AS fork_ordinal
        FROM silan_conversation_messages WHERE ${scoped(scope)} AND lifecycle = 'active'
          AND ordinal <= ${ordinal}
      ), replies AS (
        SELECT r.*, COALESCE((SELECT s.input_message_id FROM silan_runs AS s
          WHERE s.steering_run_id = r.run_id AND s.status = 'completed' ORDER BY s.rowid DESC LIMIT 1),
          r.input_message_id) AS after_message_id
        FROM silan_runs AS r JOIN source ON source.message_id = r.input_message_id
        WHERE r.environment_id = ${scope.environmentId} AND r.owner_scope = ${scope.ownerScope}
        AND r.conversation_id = ${scope.conversationId} AND r.steering_run_id IS NULL AND r.text != ''
      )
      INSERT INTO silan_runs (run_id, environment_id, owner_scope, conversation_id, input_message_id,
        session_id, scope_context_epoch, materials_json, material_names_json, status,
        text, sequence, created_at, truncated, context_text_offset, actor_bot_id, actor_bot_name)
      SELECT lower(hex(randomblob(16))), r.environment_id, r.owner_scope, ${conversationId},
        m.message_id, r.session_id, r.scope_context_epoch, '[]', '[]',
        CASE WHEN r.status = 'completed' THEN 'completed' ELSE 'interrupted' END,
        r.text, 0, r.created_at, r.truncated, r.context_text_offset, r.actor_bot_id, r.actor_bot_name
      FROM replies AS r JOIN source ON source.message_id = r.after_message_id
      JOIN silan_conversation_messages AS m ON m.environment_id = r.environment_id
        AND m.conversation_id = ${conversationId} AND m.ordinal = source.fork_ordinal
      WHERE (${includeReply} OR source.ordinal < ${ordinal})
    `;
  });

  const ACTION_SUMMARY_MAX_BYTES = 240;
  const utf8Encoder = new TextEncoder();
  const utf8Decoder = new TextDecoder("utf-8", { ignoreBOM: true });

  function clipUtf8(text: string, maxBytes: number): string {
    const buffer = utf8Encoder.encode(text);
    if (buffer.length <= maxBytes) return text;
    let end = Math.max(0, maxBytes - 3);
    while (end > 0 && ((buffer[end] ?? 0) & 0xc0) === 0x80) end -= 1;
    return `${utf8Decoder.decode(buffer.subarray(0, end)).trimEnd()}…`;
  }

  function summarizeTurnActions(activityJson: string): string | undefined {
    let entries: ReadonlyArray<(typeof storedActivityJson.Type)[number]>;
    try {
      entries = decodeStoredActivity(activityJson);
    } catch {
      return undefined;
    }
    const phrases: string[] = [];
    const seen = new Set<string>();
    const push = (phrase: string) => {
      const trimmed = phrase.trim();
      if (!trimmed || seen.has(trimmed)) return;
      seen.add(trimmed);
      phrases.push(trimmed);
    };
    for (const entry of entries) {
      switch (entry.kind) {
        case "bot":
          if (entry.action === "propose") push(`拟了 Bot 草案「${entry.name}」`);
          break;
        case "providerSetup":
          push("提示先准备编程执行器");
          break;
        case "credentialRequest":
          push(`请求了凭据「${entry.label}」`);
          break;
        case "note":
          if (entry.tool === "createNote") {
            push(entry.title ? `创建了笔记《${entry.title}》` : "创建了笔记");
          } else {
            push("追加了笔记");
          }
          break;
        case "title":
          push(`将话题标题设为「${entry.title}」`);
          break;
        case "matter":
          if (entry.status === "candidate") break;
          switch (entry.action) {
            case "create":
              push(`记录了事项「${entry.title}」`);
              break;
            case "confirm":
              push(`确认了事项「${entry.title}」`);
              break;
            case "complete":
              push(`完成了事项「${entry.title}」`);
              break;
            case "pause":
              push(`暂停了事项「${entry.title}」`);
              break;
            case "reopen":
              push(`重开了事项「${entry.title}」`);
              break;
            case "abandon":
              push(`放弃了事项「${entry.title}」`);
              break;
            case "revise":
              push(`更新了事项「${entry.title}」`);
              break;
          }
          break;
        case "subtask":
          if (entry.status === "completed") {
            push(entry.target ? `完成了子任务「${entry.target}」` : "完成了子任务");
          } else {
            push(entry.target ? `子任务失败「${entry.target}」` : "子任务失败");
          }
          break;
        case "tool":
          if (entry.error !== undefined || entry.mutating !== true) break;
          switch (entry.tool) {
            case "proposeWork":
              push(entry.target ? `发起了任务提案「${entry.target}」` : "发起了任务提案");
              break;
            case "startWork":
              push(entry.target ? `启动了任务「${entry.target}」` : "启动了任务");
              break;
            case "cancelWork":
              push(entry.target ? `取消了任务「${entry.target}」` : "取消了任务");
              break;
            case "verifyWork":
              push(entry.target ? `核查了任务「${entry.target}」` : "核查了任务");
              break;
            case "recordJudgement":
              push(entry.target ? `记录了任务评审结论「${entry.target}」` : "记录了任务评审结论");
              break;
            case "proposeMcpWrite":
              push(entry.target ? `提议了外部写入操作（${entry.target}）` : "提议了外部写入操作");
              break;
            default:
              push(
                entry.target
                  ? `执行了外部工具 ${entry.tool}（${entry.target}）`
                  : `执行了外部工具 ${entry.tool}`,
              );
              break;
          }
          break;
        case "reasoning":
        case "inspection":
        case "plan":
        case "budget":
        case "recovery":
        case "understanding":
        case "memory":
        case "usage":
        case "found":
        case "model":
        case "credentialContinuation":
          break;
      }
    }
    if (phrases.length === 0) return undefined;
    return clipUtf8(phrases.join("；"), ACTION_SUMMARY_MAX_BYTES);
  }

  const contextOutputs = Effect.fn("SilanRunStore.contextOutputs")(function* (
    scope: SilanRunScope,
    messageIds: ReadonlyArray<SilanMessageId>,
    forSummary = false,
    minEpoch?: number,
  ) {
    const output =
      forSummary || (minEpoch !== undefined && minEpoch > 0)
        ? sql`CAST(substr(CAST(text AS BLOB), context_text_offset + 1) AS TEXT)`
        : sql`text`;
    if (messageIds.length === 0)
      return new Map<
        SilanMessageId,
        { text: string; interrupted: boolean; truncated: boolean; actionSummary?: string }
      >();
    const rows = yield* sql<{
      readonly messageId: SilanMessageId;
      readonly text: string;
      readonly status: SilanRunStatus;
      readonly truncated: number;
      readonly activityJson: string;
    }>`
      WITH requested AS (
        SELECT COALESCE(steering_run_id, run_id) AS runId
        FROM silan_runs WHERE ${scoped(scope)} AND input_message_id IN ${sql.in(messageIds)}
      ), replies AS (
        SELECT COALESCE((
          SELECT s.input_message_id FROM silan_runs s
          WHERE s.steering_run_id = r.run_id AND s.status = 'completed' ORDER BY s.rowid DESC LIMIT 1
        ), r.input_message_id) AS messageId, ${output} AS text, status, truncated,
        activity_json AS activityJson
        FROM silan_runs r WHERE r.run_id IN (SELECT runId FROM requested)
          ${minEpoch ? sql`AND scope_context_epoch >= ${minEpoch}` : sql``}
          AND status IN ('completed', 'interrupted') AND ${output} != ''
      )
      SELECT * FROM replies WHERE messageId IN ${sql.in(messageIds)}
    `;
    return new Map(
      rows.map(({ messageId, text, status, truncated, activityJson }) => {
        const actionSummary = summarizeTurnActions(activityJson);
        return [
          messageId,
          {
            text,
            interrupted: status === "interrupted",
            truncated: truncated === 1,
            ...(actionSummary === undefined ? {} : { actionSummary }),
          },
        ];
      }),
    );
  });

  const checkpoint = Effect.fn("SilanRunStore.checkpoint")(function* (
    scope: SilanRunScope,
    epoch: number,
  ) {
    const [row] = yield* sql<{ readonly through: number; readonly anchors: string }>`
      SELECT through_ordinal AS "through", anchors_json AS anchors FROM silan_context_checkpoints
      WHERE ${scoped(scope)} AND scope_context_epoch = ${epoch}
    `;
    if (!row) return undefined;
    // Legacy checkpoints could advance over excerpts. Rebuild them from the durable dialogue.
    const decoded = yield* decodeAnchors(row.anchors).pipe(Effect.option);
    return decoded._tag === "Some"
      ? {
          through: row.through,
          anchors: decoded.value.anchors,
        }
      : undefined;
  });

  const clearScopeCheckpoints = Effect.fn("SilanRunStore.clearScopeCheckpoints")(
    (scope: Pick<SilanRunScope, "environmentId" | "ownerScope">) =>
      sql`
        DELETE FROM silan_context_checkpoints
        WHERE environment_id = ${scope.environmentId} AND owner_scope = ${scope.ownerScope}
      `.pipe(Effect.orDie),
  );

  const saveCheckpoint = Effect.fn("SilanRunStore.saveCheckpoint")(function* (
    scope: SilanRunScope,
    epoch: number,
    previous: number,
    sources: ReadonlyArray<SilanContextTurn>,
    existing: ReadonlyArray<SilanContextTurn>,
    next: SilanCheckpoint,
  ) {
    const current = yield* checkpoint(scope, epoch);
    if ((current?.through ?? 0) !== previous || next.through <= previous) return false;
    if (
      existing.length !== sources.length ||
      existing.some(
        (source, index) =>
          source.messageId !== sources[index]?.messageId ||
          source.revision !== sources[index]?.revision ||
          source.input !== sources[index]?.input ||
          source.text !== sources[index]?.text ||
          source.interrupted !== sources[index]?.interrupted ||
          source.truncated !== sources[index]?.truncated,
      )
    )
      return false;
    yield* sql`
      INSERT INTO silan_context_checkpoints (environment_id, owner_scope, conversation_id,
        scope_context_epoch, through_ordinal, anchors_json)
      VALUES (${scope.environmentId}, ${scope.ownerScope}, ${scope.conversationId}, ${epoch}, ${next.through},
        ${encodeAnchors({ version: 2, anchors: next.anchors })})
      ON CONFLICT (environment_id, owner_scope, conversation_id) DO UPDATE SET
        scope_context_epoch = excluded.scope_context_epoch, through_ordinal = excluded.through_ordinal,
        anchors_json = excluded.anchors_json
    `;
    return true;
  });

  return {
    active,
    queueState,
    insert,
    steering,
    consumeSteering,
    get,
    start,
    requeue,
    requeueForCredentialResult,
    append,
    recordActivity,
    recordCompletedActivity,
    recordFoundMaterials,
    recordWorkProgress,
    recoveryForRun,
    settle,
    mergeUsage,
    setRunModel,
    isRunning,
    advanceContextEpoch,
    stop,
    stopActive,
    recover,
    reserveTextSequence,
    skipText,
    position,
    replay,
    loadRunMemoryUses,
    page,
    materials,
    materialFound,
    referenceMaterial,
    contextOutputs,
    forkBoundary,
    copyForkDialogue,
    checkpoint,
    saveCheckpoint,
    clearScopeCheckpoints,
    subscribe,
    notifyText: (id: SilanConversationId) => notify(id, false),
    publish: (id: SilanConversationId) => Effect.sync(() => notify(id, true)),
  };
});

export class SilanRunStore extends Context.Service<SilanRunStore, Effect.Success<typeof make>>()(
  "t3/silan/foundation/SilanRunStore",
) {}

export const layer = Layer.effect(SilanRunStore, make);
