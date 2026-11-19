import {
  AliceExperience,
  AliceExperienceId,
  AliceRevision,
  type AliceExperienceRef,
  type AliceMessageId,
} from "@t3tools/contracts/alice/domain";
import {
  AliceWorkResult,
  AliceWorkVerificationRecord,
  type AliceWork,
} from "@t3tools/contracts/alice/work";
import { AliceUnderstandingError } from "@t3tools/contracts/alice/protocol";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { AliceRunScope } from "../foundation/AliceRunStore.ts";
import { AliceStore, type AliceOwner } from "../foundation/AliceStore.ts";

const encodeWorkResult = Schema.encodeSync(Schema.fromJsonString(AliceWorkResult));
const encodeVerification = Schema.encodeSync(Schema.fromJsonString(AliceWorkVerificationRecord));
const fromRow = Schema.decodeUnknownSync(AliceExperience);

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const store = yield* AliceStore;
  const random = yield* SecureRandom.SecureRandom;

  const captureMessage = Effect.fn("AliceExperiences.captureMessage")(function* (
    scope: AliceRunScope,
    messageId: AliceMessageId,
    now: string,
  ) {
    const message = yield* store.readMessageEvidence(scope, messageId);
    if (!message) return yield* new AliceUnderstandingError({ reason: "sourceNotFound" });
    const [row] = yield* sql<AliceExperienceRef>`
      SELECT experience_id AS experienceId, revision AS experienceRevision FROM alice_experiences
      WHERE environment_id = ${scope.environmentId} AND owner_scope = ${scope.ownerScope}
        AND conversation_id = ${scope.conversationId} AND message_id = ${messageId}
        AND message_revision = ${message.revision}
    `.pipe(Effect.orDie);
    if (row) return row;
    const experienceId = AliceExperienceId.make(yield* random.uuidV4());
    const experienceRevision = AliceRevision.make(1);
    yield* sql`
      INSERT INTO alice_experiences (
        environment_id, owner_scope, experience_id, revision, conversation_id, message_id,
        message_revision, author_principal_id, occurred_at, created_at, content
      ) VALUES (
        ${scope.environmentId}, ${scope.ownerScope}, ${experienceId}, ${experienceRevision},
        ${scope.conversationId}, ${messageId}, ${message.revision}, ${message.authorPrincipalId},
        ${message.createdAt}, ${now}, ${message.content}
      )
    `.pipe(Effect.orDie);
    return { experienceId, experienceRevision };
  });

  const read = Effect.fn("AliceExperiences.read")(function* (
    owner: AliceOwner,
    refs: ReadonlyArray<AliceExperienceRef>,
  ) {
    if (refs.length === 0) return [];
    const requested = sql.join(
      " OR ",
      false,
    )(
      refs.map(
        (ref) => sql`(
      experience_id = ${ref.experienceId} AND revision = ${ref.experienceRevision}
    )`,
      ),
    );
    const rows = yield* sql`
      SELECT experience_id AS id, revision, environment_id AS environmentId, owner_scope AS ownerScope,
        conversation_id AS conversationId, message_id AS messageId, message_revision AS messageRevision,
        author_principal_id AS authorPrincipalId, occurred_at AS occurredAt, created_at AS createdAt,
        CASE WHEN length(content) > 400 THEN substr(content, 1, 400) || '…' ELSE content END AS excerpt
      FROM alice_experiences
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope} AND (${requested})
    `.pipe(Effect.orDie);
    return rows.map((row) =>
      fromRow({ ...row, lifecycle: "active", kind: "userMessage", updatedAt: row.createdAt }),
    );
  });

  const captureWorkResult = Effect.fn("AliceExperiences.captureWorkResult")(function* (
    work: AliceWork,
    attempt: number,
    now: string,
    result: AliceWorkResult,
  ) {
    const experienceId = AliceExperienceId.make(yield* random.uuidV4());
    yield* sql`
      INSERT INTO alice_work_experiences (
        experience_id, work_id, attempt, environment_id, owner_scope, conversation_id,
        matter_id, occurred_at, result_json
      ) VALUES (
        ${experienceId}, ${work.id}, ${attempt}, ${work.environmentId}, ${work.ownerScope},
        ${work.conversationId}, ${work.matterId ?? null}, ${now}, ${encodeWorkResult(result)}
      )
    `;
    return { experienceId, experienceRevision: AliceRevision.make(1) };
  });

  const captureWorkVerification = Effect.fn("AliceExperiences.captureWorkVerification")(function* (
    work: AliceWork,
    attempt: number,
    record: AliceWorkVerificationRecord,
  ) {
    const experienceId = AliceExperienceId.make(yield* random.uuidV4());
    yield* sql`
      INSERT INTO alice_work_verification_experiences (
        experience_id, work_id, attempt, environment_id, owner_scope, conversation_id,
        matter_id, occurred_at, verification_json
      ) VALUES (
        ${experienceId}, ${work.id}, ${attempt}, ${work.environmentId}, ${work.ownerScope},
        ${work.conversationId}, ${work.matterId ?? null}, ${record.at}, ${encodeVerification(record)}
      )
    `;
    return { experienceId, experienceRevision: AliceRevision.make(1) };
  });

  return { captureMessage, captureWorkResult, captureWorkVerification, read };
});

export class AliceExperiences extends Context.Service<
  AliceExperiences,
  Effect.Success<typeof make>
>()("t3/alice/memory/AliceExperiences") {}

export const layer = Layer.effect(AliceExperiences, make);
