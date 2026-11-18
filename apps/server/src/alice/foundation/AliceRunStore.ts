import type { AuthSessionId, EnvironmentId } from "@t3tools/contracts";
import {
  AliceMatterId,
  AliceRevision,
  AliceRunId,
  AliceMessageId,
  type AliceConversationId,
  type AliceConversationMessage,
  type AliceScopeId,
} from "@t3tools/contracts/alice/domain";
import {
  AliceRunEvent,
  AliceMaterialInput,
  AliceModelSelection,
  AliceRunProjection,
  type AliceMaterialReference,
  type AliceRunActivity,
  type AliceRunFailure,
  type AliceRunStatus,
  type AliceRunSummary,
} from "@t3tools/contracts/alice/protocol";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

const REPLAY_LIMIT = 256;
const eventJson = Schema.fromJsonString(AliceRunEvent);
const decodeEvent = Schema.decodeUnknownSync(eventJson);
const encodeEvent = Schema.encodeSync(eventJson);
const Binding = Schema.Struct({
  selection: AliceModelSelection,
  endpointDigest: Schema.String,
  contextWindowTokens: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
});
const bindingJson = Schema.fromJsonString(Binding);
const encodeBinding = Schema.encodeSync(bindingJson);
const decodeBinding = Schema.decodeSync(bindingJson);
const Material = Schema.Struct({
  ...AliceMaterialInput.fields,
  materialId: Schema.String,
  digest: Schema.String,
  revision: Schema.Literal(1),
});
const materialsJson = Schema.fromJsonString(Schema.Array(Material));
const encodeMaterials = Schema.encodeSync(materialsJson);
const decodeMaterials = Schema.decodeEffect(materialsJson);
const decodeMaterialReferences = Schema.decodeOption(
  Schema.fromJsonString(AliceRunProjection.fields.materials.schema),
);
const activityJson = Schema.fromJsonString(AliceRunProjection.fields.activity.schema);
const decodeActivity = Schema.decodeSync(activityJson);
const encodeActivity = Schema.encodeSync(activityJson);
const namesJson = Schema.fromJsonString(Schema.Array(Schema.String));
const encodeNames = Schema.encodeSync(namesJson);
const decodeNames = Schema.decodeSync(namesJson);
const Anchor = Schema.Struct({
  kind: Schema.Literals(["decision", "correction", "openQuestion"]),
  text: Schema.String,
  sources: Schema.Array(Schema.Struct({ messageId: AliceMessageId, revision: Schema.Number })),
});
const MatterAnchor = Schema.Struct({ matterId: AliceMatterId, revision: AliceRevision });
export type AliceMatterAnchor = typeof MatterAnchor.Type;

const anchorsJson = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.Literal(2),
    anchors: Schema.Array(Anchor),
    matters: Schema.optionalKey(Schema.Array(MatterAnchor).check(Schema.isMaxLength(4))),
  }),
);
const encodeAnchors = Schema.encodeSync(anchorsJson);
const decodeAnchors = Schema.decodeEffect(anchorsJson);

export interface AliceRunScope {
  readonly environmentId: EnvironmentId;
  readonly ownerScope: AliceScopeId;
  readonly conversationId: AliceConversationId;
}

export type AliceModelBinding = typeof Binding.Type;
export type AliceMaterial = typeof Material.Type;
export type AliceAnchor = typeof Anchor.Type;

interface RunRow extends AliceRunScope, Omit<AliceRunProjection, "materialNames"> {
  readonly sessionId: AuthSessionId;
  readonly epoch: number;
  readonly bindingJson: string;
  readonly materialNamesJson: string;
  readonly activityJson: string;
  readonly lease: string | null;
}

export interface AliceContextTurn {
  readonly messageId: AliceMessageId;
  readonly revision: number;
  readonly ordinal: number;
  readonly input: string;
  readonly text: string | null;
  readonly interrupted?: boolean;
}

export interface AliceCheckpoint {
  readonly through: number;
  readonly anchors: ReadonlyArray<AliceAnchor>;
  readonly matters?: ReadonlyArray<AliceMatterAnchor>;
}

type RunChange =
  | { readonly type: "runUpdated"; readonly run: AliceRunSummary }
  | { readonly type: "textDelta"; readonly runId: AliceRunId; readonly text: string };

const summaryFromRow = (row: RunRow): AliceRunSummary => {
  const activity = decodeActivity(row.activityJson);
  return {
    id: row.id,
    inputMessageId: row.inputMessageId,
    status: row.status,
    failure: row.failure,
    materialNames: decodeNames(row.materialNamesJson),
    ...(activity.length > 0 ? { activity } : {}),
  };
};

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const listeners = new Map<AliceConversationId, Set<Queue.Queue<void>>>();
  const subscribe = Effect.fn("AliceRunStore.subscribe")(function* (id: AliceConversationId) {
    const queue = yield* Queue.sliding<void>(1);
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const existing = listeners.get(id);
        if (existing) existing.add(queue);
        else listeners.set(id, new Set([queue]));
      }),
      () =>
        Effect.sync(() => {
          const existing = listeners.get(id);
          existing?.delete(queue);
          if (existing?.size === 0) listeners.delete(id);
        }).pipe(Effect.andThen(Queue.shutdown(queue))),
    );
    return queue;
  });
  const columns = sql`
    r.run_id AS id, r.environment_id AS environmentId, r.owner_scope AS ownerScope,
    r.conversation_id AS conversationId, r.input_message_id AS inputMessageId,
    r.session_id AS sessionId, r.scope_context_epoch AS epoch, r.binding_json AS bindingJson,
    r.material_names_json AS materialNamesJson, r.activity_json AS activityJson,
    r.status, r.text, r.failure, r.sequence, r.lease
  `;
  const scoped = (scope: AliceRunScope) => sql`
    environment_id = ${scope.environmentId} AND owner_scope = ${scope.ownerScope}
    AND conversation_id = ${scope.conversationId}
  `;

  const record = Effect.fn("AliceRunStore.record")(function* (
    scope: AliceRunScope,
    runId: AliceRunId,
    change: RunChange,
  ) {
    const [position] = yield* sql<{ readonly sequence: number }>`
      INSERT INTO alice_run_sequences (environment_id, owner_scope, conversation_id, sequence)
      VALUES (${scope.environmentId}, ${scope.ownerScope}, ${scope.conversationId}, 1)
      ON CONFLICT (environment_id, owner_scope, conversation_id) DO UPDATE SET sequence = sequence + 1
      RETURNING sequence
    `;
    if (!position) return yield* Effect.die("Missing Alice run sequence");
    const { sequence } = position;
    const event = {
      environmentId: scope.environmentId,
      ownerScope: scope.ownerScope,
      conversationId: scope.conversationId,
      sequence,
      ...change,
    };
    yield* sql`
      UPDATE alice_runs SET sequence = ${sequence} WHERE run_id = ${runId}
    `;
    yield* sql`
      INSERT INTO alice_run_events (environment_id, owner_scope, conversation_id, sequence, event_json)
      VALUES (${scope.environmentId}, ${scope.ownerScope}, ${scope.conversationId}, ${sequence}, ${encodeEvent(event)})
    `;
    yield* sql`DELETE FROM alice_run_events WHERE ${scoped(scope)} AND sequence <= ${sequence - REPLAY_LIMIT}`;
  });

  const active = Effect.fn("AliceRunStore.active")(function* (scope: AliceRunScope) {
    const [row] = yield* sql`
      SELECT 1 FROM alice_runs WHERE ${scoped(scope)} AND status IN ('queued', 'running')
    `;
    return row !== undefined;
  });

  const insert = Effect.fn("AliceRunStore.insert")(function* (
    message: AliceConversationMessage,
    sessionId: AuthSessionId,
    epoch: number,
    binding: AliceModelBinding,
    materials: ReadonlyArray<AliceMaterial>,
  ) {
    const id = AliceRunId.make(yield* random.uuidV4());
    const materialNames = materials.map(({ name }) => name);
    yield* sql`
      INSERT INTO alice_runs (
        run_id, environment_id, owner_scope, conversation_id, input_message_id, session_id,
        scope_context_epoch, binding_json, materials_json, material_names_json, status, created_at
      ) VALUES (
        ${id}, ${message.environmentId}, ${message.ownerScope}, ${message.conversationId}, ${message.id},
        ${sessionId}, ${epoch}, ${encodeBinding(binding)}, ${encodeMaterials(materials)},
        ${encodeNames(materialNames)}, 'queued', ${message.createdAt}
      )
    `;
    yield* record(message, id, {
      type: "runUpdated",
      run: { id, inputMessageId: message.id, status: "queued", failure: null, materialNames },
    });
    return id;
  });

  const get = Effect.fn("AliceRunStore.get")(function* (id: AliceRunId) {
    const [row] = yield* sql<RunRow & { readonly contextText: string }>`
      SELECT ${columns}, CAST(substr(CAST(r.text AS BLOB), r.context_text_offset + 1) AS TEXT) AS contextText
      FROM alice_runs r WHERE r.run_id = ${id}
    `;
    if (!row) return undefined;
    const {
      bindingJson,
      materialNamesJson: _materialNamesJson,
      activityJson: _activityJson,
      ...fields
    } = row;
    return { ...fields, binding: decodeBinding(bindingJson) };
  });

  const requeue = Effect.fn("AliceRunStore.requeue")(function* (
    scope: AliceRunScope,
    id: AliceRunId,
    sessionId: AuthSessionId,
    epoch: number,
  ) {
    const newRunId = AliceRunId.make(yield* random.uuidV4());
    const [row] = yield* sql<RunRow>`
      UPDATE alice_runs SET run_id = ${newRunId}, status = 'queued', session_id = ${sessionId}, failure = NULL
      WHERE ${scoped(scope)} AND run_id = ${id} AND scope_context_epoch = ${epoch}
        AND (
          status = 'interrupted' OR (
            status = 'failed' AND failure IN ('modelFailed', 'modelUnavailable', 'invalidResponse')
            AND NOT EXISTS (
              SELECT 1 FROM json_each(activity_json)
              WHERE json_extract(value, '$.kind') NOT IN ('inspection', 'tool')
            )
          )
        )
      RETURNING run_id AS id, input_message_id AS inputMessageId, status, failure,
        material_names_json AS materialNamesJson, activity_json AS activityJson
    `;
    if (!row) return undefined;
    yield* record(scope, newRunId, { type: "runUpdated", run: summaryFromRow(row) });
    return { runId: newRunId, inputMessageId: row.inputMessageId };
  });

  const start = Effect.fn("AliceRunStore.start")(function* (id: AliceRunId, lease: string) {
    const [row] = yield* sql<RunRow>`
      UPDATE alice_runs AS r SET status = 'running', lease = ${lease}
      WHERE run_id = ${id} AND status = 'queued'
      RETURNING run_id AS id, environment_id AS environmentId, owner_scope AS ownerScope,
        conversation_id AS conversationId, input_message_id AS inputMessageId, status, failure,
        material_names_json AS materialNamesJson, activity_json AS activityJson
    `;
    if (row) yield* record(row, id, { type: "runUpdated", run: summaryFromRow(row) });
    return row !== undefined;
  });

  const append = Effect.fn("AliceRunStore.append")(function* (
    id: AliceRunId,
    lease: string,
    text: string,
  ) {
    const [row] = yield* sql<AliceRunScope>`
      UPDATE alice_runs SET text = text || ${text}
      WHERE run_id = ${id} AND status = 'running' AND lease = ${lease}
      RETURNING environment_id AS environmentId, owner_scope AS ownerScope, conversation_id AS conversationId
    `;
    if (row) yield* record(row, id, { type: "textDelta", runId: id, text });
    return row !== undefined;
  });

  const recordActivity = Effect.fn("AliceRunStore.recordActivity")(function* (
    id: AliceRunId,
    lease: string,
    activity: AliceRunActivity,
  ) {
    const [row] = yield* sql<RunRow>`
      UPDATE alice_runs SET activity_json = json_insert(activity_json, '$[#]', json_extract(${encodeActivity([activity])}, '$[0]'))
      WHERE run_id = ${id} AND status = 'running' AND lease = ${lease}
      RETURNING run_id AS id, environment_id AS environmentId, owner_scope AS ownerScope,
        conversation_id AS conversationId, input_message_id AS inputMessageId, status, failure,
        material_names_json AS materialNamesJson, activity_json AS activityJson
    `;
    if (row) yield* record(row, id, { type: "runUpdated", run: summaryFromRow(row) });
    return row !== undefined;
  });

  const settle = Effect.fn("AliceRunStore.settle")(function* (
    id: AliceRunId,
    lease: string,
    status: Exclude<AliceRunStatus, "queued" | "running">,
    failure: AliceRunFailure | null,
  ) {
    const [row] = yield* sql<RunRow>`
      UPDATE alice_runs SET status = ${status}, failure = ${failure}, lease = NULL
      WHERE run_id = ${id} AND status = 'running' AND lease = ${lease}
      RETURNING run_id AS id, environment_id AS environmentId, owner_scope AS ownerScope,
        conversation_id AS conversationId, input_message_id AS inputMessageId, status, failure,
        material_names_json AS materialNamesJson, activity_json AS activityJson
    `;
    if (row) yield* record(row, id, { type: "runUpdated", run: summaryFromRow(row) });
    return row !== undefined;
  });

  const isRunning = Effect.fn("AliceRunStore.isRunning")(function* (
    run: AliceRunScope & {
      readonly id: AliceRunId;
      readonly epoch: number;
      readonly sessionId: AuthSessionId;
    },
    lease: string,
  ) {
    const [row] = yield* sql`
      SELECT 1 FROM alice_runs WHERE ${scoped(run)} AND run_id = ${run.id}
        AND scope_context_epoch = ${run.epoch} AND session_id = ${run.sessionId}
        AND status = 'running' AND lease = ${lease}
    `;
    return row !== undefined;
  });

  const advanceContextEpoch = Effect.fn("AliceRunStore.advanceContextEpoch")(function* (
    run: AliceRunScope & { readonly id: AliceRunId },
    lease: string,
    epoch: number,
  ) {
    const rows = yield* sql`
      UPDATE alice_runs
      SET scope_context_epoch = ${epoch}, context_text_offset = length(CAST(text AS BLOB))
      WHERE ${scoped(run)} AND run_id = ${run.id} AND status = 'running' AND lease = ${lease}
      RETURNING run_id
    `;
    return rows.length === 1;
  });

  const recordInterruptions = Effect.fn("AliceRunStore.recordInterruptions")(function* (
    rows: ReadonlyArray<RunRow>,
  ) {
    for (const row of rows) {
      yield* record(row, row.id, { type: "runUpdated", run: summaryFromRow(row) });
    }
  });

  const stop = Effect.fn("AliceRunStore.stop")(function* (scope: AliceRunScope, id: AliceRunId) {
    const changed = yield* sql<RunRow>`
      UPDATE alice_runs SET status = 'interrupted', failure = NULL, lease = NULL
      WHERE ${scoped(scope)} AND run_id = ${id} AND status IN ('queued', 'running')
      RETURNING run_id AS id, environment_id AS environmentId, owner_scope AS ownerScope,
        conversation_id AS conversationId, input_message_id AS inputMessageId,
        status, failure, material_names_json AS materialNamesJson, activity_json AS activityJson
    `;
    yield* recordInterruptions(changed);
    const [row] = yield* sql<RunRow>`
      SELECT ${columns} FROM alice_runs r WHERE ${scoped(scope)} AND run_id = ${id}
    `;
    return (
      row && {
        changed: changed.length > 0,
        run: { ...summaryFromRow(row), text: row.text, sequence: row.sequence },
      }
    );
  });

  const recover = Effect.fn("AliceRunStore.recover")(function* () {
    const rows = yield* sql<RunRow>`
      UPDATE alice_runs SET status = 'interrupted', failure = NULL, lease = NULL
      WHERE status IN ('queued', 'running')
      RETURNING run_id AS id, environment_id AS environmentId, owner_scope AS ownerScope,
        conversation_id AS conversationId, input_message_id AS inputMessageId,
        status, failure, material_names_json AS materialNamesJson, activity_json AS activityJson
    `;
    yield* recordInterruptions(rows);
  });

  const position = Effect.fn("AliceRunStore.position")(function* (scope: AliceRunScope) {
    const [row] = yield* sql<{ readonly sequence: number }>`
      SELECT sequence FROM alice_run_sequences WHERE ${scoped(scope)}
    `;
    return row?.sequence ?? 0;
  });

  const replay = Effect.fn("AliceRunStore.replay")(function* (scope: AliceRunScope, after: number) {
    const rows = yield* sql<{ readonly eventJson: string }>`
      SELECT event_json AS eventJson FROM alice_run_events WHERE ${scoped(scope)} AND sequence > ${after}
      ORDER BY sequence LIMIT ${REPLAY_LIMIT}
    `;
    return rows.map(({ eventJson }) => decodeEvent(eventJson));
  });

  const page = Effect.fn("AliceRunStore.page")(function* (
    scope: AliceRunScope,
    messages: ReadonlyArray<AliceConversationMessage>,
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
      SELECT ${columns}, ${references} AS materialReferencesJson FROM alice_runs r
      WHERE r.environment_id = ${scope.environmentId} AND r.owner_scope = ${scope.ownerScope}
      AND r.conversation_id = ${scope.conversationId}
      AND r.input_message_id IN ${sql.in(messages.map(({ id }) => id))}
    `;
    return rows.map((row): AliceRunProjection => {
      const materials =
        row.materialReferencesJson === null
          ? undefined
          : decodeMaterialReferences(row.materialReferencesJson);
      return {
        ...summaryFromRow(row),
        ...(materials?._tag === "Some" && materials.value.length > 0
          ? { materials: materials.value }
          : {}),
        sequence: row.sequence,
        text: row.text,
      };
    });
  });

  const materials = Effect.fn("AliceRunStore.materials")(function* (id: AliceRunId) {
    const [row] = yield* sql<{ readonly materialJson: string }>`
      SELECT materials_json AS materialJson FROM alice_runs WHERE run_id = ${id}
    `;
    return row ? yield* decodeMaterials(row.materialJson) : [];
  });

  const referenceMaterial = Effect.fn("AliceRunStore.referenceMaterial")(function* (
    scope: AliceRunScope,
    epoch: number,
    reference: AliceMaterialReference,
  ) {
    const [row] = yield* sql<{
      readonly inputMessageId: AliceMessageId;
      readonly materialJson: string;
    }>`
      SELECT r.input_message_id AS inputMessageId, r.materials_json AS materialJson
      FROM alice_runs r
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

  const otherEpochInputMessageIds = Effect.fn("AliceRunStore.otherEpochInputMessageIds")(function* (
    scope: AliceRunScope,
    epoch: number,
  ) {
    const rows = yield* sql<{ readonly messageId: AliceMessageId }>`
      SELECT input_message_id AS messageId FROM alice_runs
      WHERE environment_id = ${scope.environmentId} AND owner_scope = ${scope.ownerScope}
        AND conversation_id = ${scope.conversationId} AND scope_context_epoch != ${epoch}
    `;
    return rows.map(({ messageId }) => messageId);
  });

  const contextOutputs = Effect.fn("AliceRunStore.contextOutputs")(function* (
    scope: AliceRunScope,
    epoch: number,
    messageIds: ReadonlyArray<AliceMessageId>,
  ) {
    if (messageIds.length === 0)
      return new Map<AliceMessageId, { readonly text: string; readonly interrupted: boolean }>();
    const rows = yield* sql<{
      readonly messageId: AliceMessageId;
      readonly text: string;
      readonly status: AliceRunStatus;
    }>`
      SELECT input_message_id AS messageId, CAST(substr(CAST(text AS BLOB), context_text_offset + 1) AS TEXT) AS text, status FROM alice_runs
      WHERE environment_id = ${scope.environmentId} AND owner_scope = ${scope.ownerScope}
        AND conversation_id = ${scope.conversationId} AND scope_context_epoch = ${epoch}
        AND status IN ('completed', 'interrupted') AND length(CAST(text AS BLOB)) > context_text_offset AND input_message_id IN ${sql.in(messageIds)}
    `;
    return new Map(
      rows.map(({ messageId, text, status }) => [
        messageId,
        { text, interrupted: status === "interrupted" },
      ]),
    );
  });

  const checkpoint = Effect.fn("AliceRunStore.checkpoint")(function* (
    scope: AliceRunScope,
    epoch: number,
  ) {
    const [row] = yield* sql<{ readonly through: number; readonly anchors: string }>`
      SELECT through_ordinal AS "through", anchors_json AS anchors FROM alice_context_checkpoints
      WHERE ${scoped(scope)} AND scope_context_epoch = ${epoch}
    `;
    if (!row) return undefined;
    // Legacy checkpoints could advance over excerpts. Rebuild them from the durable dialogue.
    const decoded = yield* decodeAnchors(row.anchors).pipe(Effect.option);
    return decoded._tag === "Some"
      ? {
          through: row.through,
          anchors: decoded.value.anchors,
          ...(decoded.value.matters ? { matters: decoded.value.matters } : {}),
        }
      : undefined;
  });

  const clearScopeCheckpoints = Effect.fn("AliceRunStore.clearScopeCheckpoints")(
    (scope: Pick<AliceRunScope, "environmentId" | "ownerScope">) =>
      sql`
        DELETE FROM alice_context_checkpoints
        WHERE environment_id = ${scope.environmentId} AND owner_scope = ${scope.ownerScope}
      `.pipe(Effect.orDie),
  );

  const saveCheckpoint = Effect.fn("AliceRunStore.saveCheckpoint")(function* (
    scope: AliceRunScope,
    epoch: number,
    previous: number,
    sources: ReadonlyArray<AliceContextTurn>,
    existing: ReadonlyArray<AliceContextTurn>,
    next: AliceCheckpoint,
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
          source.interrupted !== sources[index]?.interrupted,
      )
    )
      return false;
    yield* sql`
      INSERT INTO alice_context_checkpoints (environment_id, owner_scope, conversation_id,
        scope_context_epoch, through_ordinal, anchors_json)
      VALUES (${scope.environmentId}, ${scope.ownerScope}, ${scope.conversationId}, ${epoch}, ${next.through},
        ${encodeAnchors({ version: 2, anchors: next.anchors, ...(next.matters ? { matters: next.matters } : {}) })})
      ON CONFLICT (environment_id, owner_scope, conversation_id) DO UPDATE SET
        scope_context_epoch = excluded.scope_context_epoch, through_ordinal = excluded.through_ordinal,
        anchors_json = excluded.anchors_json
    `;
    return true;
  });

  return {
    active,
    insert,
    get,
    start,
    requeue,
    append,
    recordActivity,
    settle,
    isRunning,
    advanceContextEpoch,
    stop,
    recover,
    position,
    replay,
    page,
    materials,
    referenceMaterial,
    otherEpochInputMessageIds,
    contextOutputs,
    checkpoint,
    saveCheckpoint,
    clearScopeCheckpoints,
    subscribe,
    publish: (id: AliceConversationId) =>
      Effect.suspend(() =>
        Effect.forEach(listeners.get(id) ?? [], (queue) => Queue.offer(queue, undefined), {
          discard: true,
        }),
      ),
  };
});

export class AliceRunStore extends Context.Service<AliceRunStore, Effect.Success<typeof make>>()(
  "t3/alice/foundation/AliceRunStore",
) {}

export const layer = Layer.effect(AliceRunStore, make);
