import {
  SilanExperience,
  SilanExperienceId,
  SilanRevision,
  type SilanExperienceRef,
  type SilanMessageId,
} from "@t3tools/contracts/silan/domain";
import {
  SilanWorkResult,
  SilanWorkVerificationRecord,
  type SilanWork,
} from "@t3tools/contracts/silan/work";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SilanRunScope } from "../foundation/SilanRunStore.ts";
import { SilanStore, type SilanOwner } from "../foundation/SilanStore.ts";

export class SilanExperienceSourceNotFoundError extends Schema.TaggedError<SilanExperienceSourceNotFoundError>()(
  "SilanExperienceSourceNotFoundError",
  {},
) {
  override get message(): string {
    return "Source message was not found.";
  }
}

const encodeWorkResult = Schema.encodeSync(Schema.fromJsonString(SilanWorkResult));
const encodeVerification = Schema.encodeSync(Schema.fromJsonString(SilanWorkVerificationRecord));
const fromRow = Schema.decodeUnknownSync(SilanExperience);

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const store = yield* SilanStore;
  const random = yield* SecureRandom.SecureRandom;

  const captureMessage = Effect.fn("SilanExperiences.captureMessage")(function* (
    scope: SilanRunScope,
    messageId: SilanMessageId,
    now: string,
  ) {
    const message = yield* store.readMessageEvidence(scope, messageId);
    if (!message) return yield* new SilanExperienceSourceNotFoundError({});
    const [row] = yield* sql<SilanExperienceRef>`
      SELECT experience_id AS experienceId, revision AS experienceRevision FROM silan_experiences
      WHERE environment_id = ${scope.environmentId} AND owner_scope = ${scope.ownerScope}
        AND conversation_id = ${scope.conversationId} AND message_id = ${messageId}
        AND message_revision = ${message.revision}
    `.pipe(Effect.orDie);
    if (row) return row;
    const experienceId = SilanExperienceId.make(yield* random.uuidV4());
    const experienceRevision = SilanRevision.make(1);
    yield* sql`
      INSERT INTO silan_experiences (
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

  const read = Effect.fn("SilanExperiences.read")(function* (
    owner: SilanOwner,
    refs: ReadonlyArray<SilanExperienceRef>,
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
      FROM silan_experiences
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope} AND (${requested})
    `.pipe(Effect.orDie);
    return rows.map((row) =>
      fromRow({ ...row, lifecycle: "active", kind: "userMessage", updatedAt: row.createdAt }),
    );
  });

  const captureWorkResult = Effect.fn("SilanExperiences.captureWorkResult")(function* (
    work: SilanWork,
    attempt: number,
    now: string,
    result: SilanWorkResult,
  ) {
    const experienceId = SilanExperienceId.make(yield* random.uuidV4());
    yield* sql`
      INSERT INTO silan_work_experiences (
        experience_id, work_id, attempt, environment_id, owner_scope, conversation_id,
        matter_id, occurred_at, result_json
      ) VALUES (
        ${experienceId}, ${work.id}, ${attempt}, ${work.environmentId}, ${work.ownerScope},
        ${work.conversationId}, ${work.matterId ?? null}, ${now}, ${encodeWorkResult(result)}
      )
    `;
    return { experienceId, experienceRevision: SilanRevision.make(1) };
  });

  const captureWorkVerification = Effect.fn("SilanExperiences.captureWorkVerification")(function* (
    work: SilanWork,
    attempt: number,
    record: SilanWorkVerificationRecord,
  ) {
    const experienceId = SilanExperienceId.make(yield* random.uuidV4());
    yield* sql`
      INSERT INTO silan_work_verification_experiences (
        experience_id, work_id, attempt, environment_id, owner_scope, conversation_id,
        matter_id, occurred_at, verification_json
      ) VALUES (
        ${experienceId}, ${work.id}, ${attempt}, ${work.environmentId}, ${work.ownerScope},
        ${work.conversationId}, ${work.matterId ?? null}, ${record.at}, ${encodeVerification(record)}
      )
    `;
    return { experienceId, experienceRevision: SilanRevision.make(1) };
  });

  return { captureMessage, captureWorkResult, captureWorkVerification, read };
});

export class SilanExperiences extends Context.Service<
  SilanExperiences,
  Effect.Success<typeof make>
>()("t3/silan/memory/SilanExperiences") {}

export const layer = Layer.effect(SilanExperiences, make);
