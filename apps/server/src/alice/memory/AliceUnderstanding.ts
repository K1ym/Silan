import {
  AlicePrincipalId,
  AliceRevision,
  type AliceMatterId,
  AliceUnderstanding,
  AliceUnderstandingId,
  type AliceConversationId,
  type AliceExperienceRef,
} from "@t3tools/contracts/alice/domain";
import {
  type AliceAccessDeniedError,
  type AliceListUnderstandingInput,
  type AliceMutateUnderstandingInput,
  AliceUnderstandingError,
  AliceValidationError,
} from "@t3tools/contracts/alice/protocol";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { AliceStore, type AliceOwner } from "../foundation/AliceStore.ts";
import { AliceExperiences } from "./AliceExperiences.ts";
import { AliceMemoryIndex } from "./AliceMemoryIndex.ts";

const fromRow = Schema.decodeUnknownSync(AliceUnderstanding);
const alicePrincipal = AlicePrincipalId.make("alice");
const PAGE_SIZE = 20;

type Row = Omit<AliceUnderstanding, "source" | "confirmed" | "matterId"> &
  AliceExperienceRef & {
    readonly matterId: AliceMatterId | null;
    readonly confirmed: number;
    readonly position: number;
  };

function fromUnderstandingRow({
  experienceId,
  experienceRevision,
  confirmed,
  matterId,
  ...row
}: Row) {
  return fromRow({
    ...row,
    ...(matterId === null ? {} : { matterId }),
    confirmed: confirmed === 1,
    source: { experienceId, experienceRevision },
  });
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const store = yield* AliceStore;
  const experiences = yield* AliceExperiences;
  const index = yield* AliceMemoryIndex;
  const random = yield* SecureRandom.SecureRandom;

  const columns = sql`
    position, understanding_id AS id, environment_id AS environmentId, owner_scope AS ownerScope,
    conversation_id AS conversationId, author_principal_id AS authorPrincipalId,
    revision, text, scope, origin, status, confirmed,
    matter_id AS matterId, experience_id AS experienceId, experience_revision AS experienceRevision,
    superseded_by AS supersededBy, created_at AS createdAt, updated_at AS updatedAt
  `;
  const visible = (owner: AliceOwner, conversationId: AliceConversationId) => sql`
    environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
    AND (scope = 'owner' OR conversation_id = ${conversationId})
  `;

  const listRows = Effect.fn("AliceUnderstanding.listRows")(function* (
    owner: AliceOwner,
    input: AliceListUnderstandingInput,
    liveOnly: boolean,
  ) {
    yield* store.readConversation(owner, input.conversationId);
    const limit = liveOnly ? 3 : PAGE_SIZE;
    const rows = yield* sql<Row>`
      SELECT ${columns} FROM alice_understandings WHERE ${visible(owner, input.conversationId)}
        ${liveOnly ? sql`AND status IN ('active', 'candidate')` : sql``}
        ${input.before === undefined ? sql`` : sql`AND position < ${input.before}`}
      ORDER BY position DESC LIMIT ${limit + 1}
    `.pipe(Effect.orDie);
    const page = rows.slice(0, limit);
    return {
      understandings: page.map(fromUnderstandingRow),
      nextCursor: rows.length > limit ? (page.at(-1)?.position ?? null) : null,
    };
  });

  const list = Effect.fn("AliceUnderstanding.list")(function* (
    owner: AliceOwner,
    input: AliceListUnderstandingInput,
  ) {
    const { understandings, nextCursor } = yield* listRows(owner, input, false);
    const sources = yield* experiences.read(
      owner,
      understandings.map(({ source }) => source),
    );
    const byReference = new Map(
      sources.map((source) => [JSON.stringify([source.id, source.revision]), source]),
    );
    const entries = understandings.map((understanding) => {
      const { experienceId, experienceRevision } = understanding.source;
      const experience = byReference.get(JSON.stringify([experienceId, experienceRevision]));
      if (!experience) throw new Error("Missing Alice experience for understanding");
      return { understanding, experience };
    });
    return { entries, nextCursor };
  });

  const listForRun = Effect.fn("AliceUnderstanding.listForRun")(function* (
    owner: AliceOwner,
    input: AliceListUnderstandingInput,
  ) {
    const page = yield* listRows(owner, input, true);
    const active = yield* index.activeMatterIds(
      { ...owner, conversationId: input.conversationId },
      page.understandings.flatMap(({ matterId }) => (matterId ? [matterId] : [])),
    );
    return {
      ...page,
      understandings: page.understandings.filter(
        ({ matterId }) => !matterId || active.has(matterId),
      ),
    };
  });

  const insert = Effect.fn("AliceUnderstanding.insert")(function* (entry: AliceUnderstanding) {
    const [row] = yield* sql<{ readonly position: number }>`
      INSERT INTO alice_understandings (
        environment_id, owner_scope, understanding_id, conversation_id, author_principal_id,
        revision, text, scope, origin, status, confirmed, experience_id, experience_revision,
        matter_id, created_at, updated_at
      ) VALUES (
        ${entry.environmentId}, ${entry.ownerScope}, ${entry.id}, ${entry.conversationId},
        ${entry.authorPrincipalId}, ${entry.revision}, ${entry.text}, ${entry.scope}, ${entry.origin},
        ${entry.status}, ${Number(entry.confirmed)}, ${entry.source.experienceId},
        ${entry.source.experienceRevision}, ${entry.matterId ?? null}, ${entry.createdAt}, ${entry.updatedAt}
      ) RETURNING position
    `.pipe(Effect.orDie);
    if (!row) return yield* Effect.die("Alice understanding insert returned no position.");
    yield* index.add(row.position, entry);
  });

  const mutate = Effect.fn("AliceUnderstanding.mutate")(
    (
      authorize: Effect.Effect<AliceOwner, AliceAccessDeniedError>,
      { conversationId, change, commandId }: AliceMutateUnderstandingInput,
      actor: "client" | "alice",
    ) =>
      store.commitUnderstanding(
        authorize,
        { conversationId, change, commandId },
        actor,
        Effect.fn("AliceUnderstanding.applyChange")(function* (owner, now) {
          const conversation = yield* store.readConversation(owner, conversationId);
          if (conversation.lifecycle !== "active") {
            return yield* new AliceValidationError({ reason: "conversationArchived" });
          }

          let previous: Row | undefined;
          if ("understandingId" in change) {
            [previous] = yield* sql<Row>`
            SELECT ${columns} FROM alice_understandings WHERE ${visible(owner, conversationId)}
              AND understanding_id = ${change.understandingId}
          `.pipe(Effect.orDie);
            if (!previous) return yield* new AliceUnderstandingError({ reason: "notFound" });
            if (
              previous.revision !== change.expectedRevision ||
              previous.status === "superseded" ||
              previous.status === "retracted"
            ) {
              return yield* new AliceUnderstandingError({ reason: "revisionConflict" });
            }
          }

          if (change.action === "retract" && previous) {
            const revision = AliceRevision.make(previous.revision + 1);
            yield* sql`
            UPDATE alice_understandings SET status = 'retracted', revision = ${revision}, updated_at = ${now}
            WHERE position = ${previous.position}
          `.pipe(Effect.orDie);
            if (previous.status === "active") yield* index.remove(previous.position);
            return {
              understanding: {
                ...fromUnderstandingRow(previous),
                revision,
                status: "retracted",
                updatedAt: now,
              },
              scopeContextEpoch: yield* store.advanceEpoch(owner, now),
            };
          }

          const confirming = "confirm" in change;
          if (confirming && (actor !== "client" || previous?.status !== "candidate")) {
            return yield* new AliceUnderstandingError({ reason: "invalidChange" });
          }
          if (!confirming && !("sourceMessageId" in change)) {
            return yield* new AliceUnderstandingError({ reason: "invalidChange" });
          }
          const source =
            confirming && previous
              ? fromUnderstandingRow(previous).source
              : "sourceMessageId" in change
                ? yield* experiences.captureMessage(
                    { ...owner, conversationId },
                    change.sourceMessageId,
                    now,
                  )
                : undefined;
          if (!source) return yield* new AliceUnderstandingError({ reason: "sourceNotFound" });
          const details = "sourceMessageId" in change ? change : previous;
          if (!details) return yield* new AliceUnderstandingError({ reason: "invalidChange" });
          const { scope, origin, text } = details;
          const matterId = details.matterId ?? previous?.matterId ?? null;
          const status = confirming || origin === "userStated" ? "active" : "candidate";
          if (status === "candidate" && previous?.status === "active") {
            return yield* new AliceUnderstandingError({ reason: "invalidChange" });
          }
          if (status === "candidate" && change.action === "record") {
            const [duplicate] = yield* sql<Row>`
            SELECT ${columns} FROM alice_understandings WHERE ${visible(owner, conversationId)}
              AND scope = ${scope} AND origin = ${origin} AND text = ${text} AND status = 'candidate'
              AND matter_id IS ${matterId}
            ORDER BY position DESC LIMIT 1
          `.pipe(Effect.orDie);
            if (duplicate) {
              return {
                understanding: fromUnderstandingRow(duplicate),
                scopeContextEpoch: yield* store.readEpoch(owner),
              };
            }
          }

          const understanding: AliceUnderstanding = {
            id: AliceUnderstandingId.make(yield* random.uuidV4()),
            environmentId: owner.environmentId,
            ownerScope: owner.ownerScope,
            conversationId: confirming && previous ? previous.conversationId : conversationId,
            authorPrincipalId: actor === "alice" ? alicePrincipal : owner.principalId,
            revision: AliceRevision.make((previous?.revision ?? 0) + 1),
            text,
            scope,
            origin,
            source,
            status,
            confirmed: confirming,
            ...(matterId === null ? {} : { matterId }),
            supersededBy: null,
            createdAt: now,
            updatedAt: now,
          };
          yield* insert(understanding);
          if (previous) {
            yield* sql`
            UPDATE alice_understandings
            SET status = 'superseded', superseded_by = ${understanding.id}, updated_at = ${now}
            WHERE position = ${previous.position}
          `.pipe(Effect.orDie);
            if (previous.status === "active") yield* index.remove(previous.position);
          }
          const scopeContextEpoch = previous
            ? yield* store.advanceEpoch(owner, now)
            : yield* store.readEpoch(owner);
          return { understanding, scopeContextEpoch };
        }),
      ),
  );

  return { list, listForRun, mutate };
});

export class AliceUnderstandingStore extends Context.Service<
  AliceUnderstandingStore,
  Effect.Success<typeof make>
>()("t3/alice/memory/AliceUnderstanding/AliceUnderstandingStore") {}

export const layer = Layer.effect(AliceUnderstandingStore, make);
