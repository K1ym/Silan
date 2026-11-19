import {
  AlicePrincipalId,
  AliceRevision,
  AliceUnderstanding,
  AliceUnderstandingId,
  type AliceConversationId,
  type AliceExperienceRef,
  type AliceMessageId,
} from "@t3tools/contracts/alice/domain";
import {
  isWorkingRuleValue,
  workingRuleParts,
  type AliceInferenceCategory,
  type AliceWorkingDefault,
  type AliceWorkingRuleKey,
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
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { AliceRunScope } from "../foundation/AliceRunStore.ts";
import { AliceStore, type AliceOwner } from "../foundation/AliceStore.ts";
import { understandingEligibility } from "./AliceContextEligibility.ts";
import { AliceExperiences } from "./AliceExperiences.ts";
import { AliceMemoryIndex } from "./AliceMemoryIndex.ts";

const fromRow = Schema.decodeUnknownSync(AliceUnderstanding);
const alicePrincipal = AlicePrincipalId.make("alice");
const PAGE_SIZE = 20;

type Row = Omit<
  AliceUnderstanding,
  "source" | "confirmed" | "matterId" | "ruleKey" | "ruleValue" | "expiresAt" | "supportingSource"
> &
  AliceExperienceRef & {
    readonly matterId: AliceUnderstanding["matterId"] | null;
    readonly confirmed: number;
    readonly position: number;
    readonly policyKey: string | null;
    readonly ruleValue: AliceUnderstanding["ruleValue"] | null;
    readonly expiresAt: string | null;
    readonly supportingExperienceId: AliceExperienceRef["experienceId"] | null;
    readonly supportingExperienceRevision: AliceExperienceRef["experienceRevision"] | null;
    readonly evidenceQuote: string | null;
    readonly blocked?: number;
  };

function fromUnderstandingRow({
  experienceId,
  experienceRevision,
  confirmed,
  matterId,
  policyKey,
  ruleValue,
  expiresAt,
  supportingExperienceId,
  supportingExperienceRevision,
  evidenceQuote: _quote,
  blocked: _blocked,
  ...row
}: Row) {
  return fromRow({
    ...row,
    ...(matterId === null ? {} : { matterId }),
    ...(ruleValue === null ? {} : { ruleKey: policyKey, ruleValue }),
    ...(policyKey?.startsWith("inference:") ? { inferenceCategory: policyKey.slice(10) } : {}),
    ...(expiresAt === null ? {} : { expiresAt }),
    ...(supportingExperienceId && supportingExperienceRevision
      ? {
          supportingSource: {
            experienceId: supportingExperienceId,
            experienceRevision: supportingExperienceRevision,
          },
        }
      : {}),
    confirmed: confirmed === 1,
    source: { experienceId, experienceRevision },
  });
}

const referenceKey = (ref: AliceExperienceRef) =>
  JSON.stringify([ref.experienceId, ref.experienceRevision]);

const oneTimeChoice =
  /\b(?:only this time|just this once|for this (?:one|draft) only|one[- ]time exception|solo esta vez|juste cette fois|nur dieses mal|só desta vez|только в этот раз)\b|这次例外|這次例外|仅这次|僅這次|이번만|今回だけ/i;

const normalizeEvidence = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");

const expiryFrom = (occurredAt: string) =>
  DateTime.formatIso(DateTime.add(DateTime.makeUnsafe(occurredAt), { days: 30 }));

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const store = yield* AliceStore;
  const experiences = yield* AliceExperiences;
  const index = yield* AliceMemoryIndex;
  const random = yield* SecureRandom.SecureRandom;

  const columns = sql`
    u.position, u.understanding_id AS id, u.environment_id AS environmentId, u.owner_scope AS ownerScope,
    u.conversation_id AS conversationId, u.author_principal_id AS authorPrincipalId,
    u.revision, u.text, u.scope, u.origin, u.status, u.confirmed,
    u.matter_id AS matterId, u.experience_id AS experienceId, u.experience_revision AS experienceRevision,
    u.superseded_by AS supersededBy, u.created_at AS createdAt, u.updated_at AS updatedAt,
    coalesce(u.rule_key, 'inference:' || u.inference_category) AS policyKey,
    u.rule_value AS ruleValue, u.expires_at AS expiresAt,
    u.supporting_experience_id AS supportingExperienceId,
    u.supporting_experience_revision AS supportingExperienceRevision,
    u.context_use AS contextUse, u.evidence_quote AS evidenceQuote
  `;
  const owned = (owner: Pick<AliceOwner, "environmentId" | "ownerScope">) => sql`
    u.environment_id = ${owner.environmentId} AND u.owner_scope = ${owner.ownerScope}
  `;
  const visible = (owner: AliceOwner, conversationId: AliceConversationId) => sql`
    ${owned(owner)} AND (u.scope = 'owner' OR u.conversation_id = ${conversationId})
  `;

  const listRows = Effect.fn("AliceUnderstanding.listRows")(function* (
    owner: AliceOwner,
    input: AliceListUnderstandingInput,
    modelOnly: boolean,
  ) {
    yield* store.readConversation(owner, input.conversationId);
    const now = DateTime.formatIso(yield* DateTime.now);
    const limit = modelOnly ? 3 : PAGE_SIZE;
    const rows = yield* sql<Row>`
      SELECT ${columns}, ${
        modelOnly
          ? sql`0`
          : sql`EXISTS (
        SELECT 1 FROM alice_understanding_suppressions s
        WHERE s.environment_id = u.environment_id AND s.owner_scope = u.owner_scope
          AND s.rule_key = coalesce(u.rule_key, 'inference:' || u.inference_category) AND s.mode = 'block'
          AND s.scope_kind = u.scope
          AND s.scope_id = CASE WHEN u.scope = 'owner' THEN '' ELSE u.conversation_id END
          AND u.position = (
            SELECT max(representative.position) FROM alice_understandings representative
            WHERE representative.environment_id = u.environment_id AND representative.owner_scope = u.owner_scope
              AND coalesce(representative.rule_key, 'inference:' || representative.inference_category)
                = coalesce(u.rule_key, 'inference:' || u.inference_category) AND representative.scope = u.scope
              AND (u.scope = 'owner' OR representative.conversation_id = u.conversation_id)
          )
      )`
      } AS blocked
      FROM alice_understandings u
      WHERE ${
        modelOnly
          ? understandingEligibility(
              sql,
              { ...owner, conversationId: input.conversationId },
              now,
              "list",
            )
          : visible(owner, input.conversationId)
      }
        ${input.before === undefined ? sql`` : sql`AND u.position < ${input.before}`}
      ORDER BY u.position DESC LIMIT ${limit + 1}
    `.pipe(Effect.orDie);
    const page = rows.slice(0, limit);
    return {
      now,
      page,
      nextCursor: rows.length > limit ? (page.at(-1)?.position ?? null) : null,
    };
  });

  const list = Effect.fn("AliceUnderstanding.list")(function* (
    owner: AliceOwner,
    input: AliceListUnderstandingInput,
  ) {
    const { page, nextCursor, now } = yield* listRows(owner, input, false);
    const understandings = page.map(fromUnderstandingRow);
    const sources = yield* experiences.read(
      owner,
      understandings.flatMap(({ source, supportingSource }) =>
        supportingSource ? [source, supportingSource] : [source],
      ),
    );
    const byReference = new Map(
      sources.map((source) => [
        referenceKey({ experienceId: source.id, experienceRevision: source.revision }),
        source,
      ]),
    );
    const entries = understandings.map((understanding, index) => {
      const experience = byReference.get(referenceKey(understanding.source));
      if (!experience) throw new Error("Missing Alice experience for understanding");
      const supportingExperience =
        understanding.supportingSource &&
        byReference.get(referenceKey(understanding.supportingSource));
      return {
        understanding,
        experience,
        ...(supportingExperience ? { supportingExperience } : {}),
        ...(page[index]?.blocked ? { blocked: true } : {}),
        ...(understanding.expiresAt && understanding.expiresAt <= now ? { expired: true } : {}),
      };
    });
    return { entries, nextCursor };
  });

  const listForRun = Effect.fn("AliceUnderstanding.listForRun")(function* (
    owner: AliceOwner,
    input: AliceListUnderstandingInput,
  ) {
    const { page, nextCursor } = yield* listRows(owner, input, true);
    return { understandings: page.map(fromUnderstandingRow), nextCursor };
  });

  const workingDefaults = Effect.fn("AliceUnderstanding.workingDefaults")(function* (
    scope: AliceRunScope,
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const rows = yield* sql<Row>`
      SELECT ${columns} FROM alice_understandings u
      WHERE ${understandingEligibility(sql, scope, now, "workingRules")}
      ORDER BY (u.origin = 'userStated') DESC, u.confirmed DESC, (u.scope = 'conversation') DESC, u.position DESC
    `.pipe(Effect.orDie);
    const byKey = new Map<AliceWorkingRuleKey, AliceWorkingDefault>();
    for (const row of rows) {
      const { ruleKey, ruleValue, origin, confirmed } = fromUnderstandingRow(row);
      if (ruleKey && ruleValue && !byKey.has(ruleKey)) {
        byKey.set(ruleKey, {
          ...workingRuleParts(ruleKey),
          value: ruleValue,
          basis: origin === "userStated" || confirmed ? ("stated" as const) : ("inferred" as const),
        });
      }
    }
    return [...byKey.values()];
  });

  const policyEvidenceMessages = Effect.fn("AliceUnderstanding.policyEvidenceMessages")(function* (
    scope: AliceRunScope,
    ids: readonly AliceMessageId[],
  ) {
    if (!ids.length) return new Set<AliceMessageId>();
    const rows = yield* sql<{ messageId: AliceMessageId }>`
      SELECT DISTINCT e.message_id AS messageId FROM alice_experiences e
      JOIN alice_understandings u ON u.environment_id = e.environment_id AND u.owner_scope = e.owner_scope
        AND u.experience_id = e.experience_id AND u.experience_revision = e.revision
      WHERE e.environment_id = ${scope.environmentId} AND e.owner_scope = ${scope.ownerScope}
        AND e.conversation_id = ${scope.conversationId} AND e.message_id IN ${sql.in(ids)}
        AND (u.rule_key IS NOT NULL OR u.inference_category IS NOT NULL)
    `.pipe(Effect.orDie);
    return new Set(rows.map(({ messageId }) => messageId));
  });

  const inferenceEpoch = Effect.fn("AliceUnderstanding.inferenceEpoch")(function* (
    scope: AliceRunScope,
  ) {
    const [row] = yield* sql<{ epoch: number }>`
      SELECT coalesce(max(epoch), 0) AS epoch FROM alice_inference_context_epochs
      WHERE environment_id = ${scope.environmentId} AND owner_scope = ${scope.ownerScope}
        AND scope_id IN ('', ${scope.conversationId})
    `.pipe(Effect.orDie);
    return row?.epoch ?? 0;
  });

  const invalidateInference = Effect.fn("AliceUnderstanding.invalidateInference")(function* (
    owner: AliceOwner,
    scopeId: string,
    epoch: number,
  ) {
    yield* sql`
      INSERT INTO alice_inference_context_epochs (environment_id, owner_scope, scope_id, epoch)
      VALUES (${owner.environmentId}, ${owner.ownerScope}, ${scopeId}, ${epoch})
      ON CONFLICT DO UPDATE SET epoch = excluded.epoch
    `.pipe(Effect.orDie);
  });

  const expireRules = Effect.fn("AliceUnderstanding.expireRules")(function* (owner: AliceOwner) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const changed = yield* sql<{ conversationId: string; scope: string }>`
      UPDATE alice_understandings AS u SET status = 'paused', revision = revision + 1, updated_at = ${now}
      WHERE ${owned(owner)} AND status = 'active' AND expires_at <= ${now}
      RETURNING conversation_id AS conversationId, scope
    `.pipe(Effect.orDie);
    if (!changed.length) return yield* store.readEpoch(owner);
    const epoch = yield* store.advanceEpoch(owner, now);
    for (const scopeId of new Set(
      changed.map((row) => (row.scope === "owner" ? "" : row.conversationId)),
    )) {
      yield* invalidateInference(owner, scopeId, epoch);
    }
    return epoch;
  });

  const insert = Effect.fn("AliceUnderstanding.insert")(function* (
    entry: AliceUnderstanding,
    evidenceQuote: string | null = null,
  ) {
    const [row] = yield* sql<{ readonly position: number }>`
      INSERT INTO alice_understandings (
        environment_id, owner_scope, understanding_id, conversation_id, author_principal_id,
        revision, text, scope, origin, status, confirmed, experience_id, experience_revision,
        matter_id, created_at, updated_at, rule_key, rule_value, inference_category, expires_at,
        supporting_experience_id, supporting_experience_revision, context_use, evidence_quote
      ) VALUES (
        ${entry.environmentId}, ${entry.ownerScope}, ${entry.id}, ${entry.conversationId},
        ${entry.authorPrincipalId}, ${entry.revision}, ${entry.text}, ${entry.scope}, ${entry.origin},
        ${entry.status}, ${Number(entry.confirmed)}, ${entry.source.experienceId},
        ${entry.source.experienceRevision}, ${entry.matterId ?? null}, ${entry.createdAt}, ${entry.updatedAt},
        ${entry.ruleKey ?? null}, ${entry.ruleValue ?? null}, ${entry.inferenceCategory ?? null}, ${entry.expiresAt ?? null}, ${entry.supportingSource?.experienceId ?? null},
        ${entry.supportingSource?.experienceRevision ?? null}, ${entry.contextUse ?? "onRequest"}, ${evidenceQuote}
      ) RETURNING position
    `.pipe(Effect.orDie);
    if (!row) return yield* Effect.die("Alice understanding insert returned no position.");
    yield* index.add(row.position, entry);
  });

  const supersede = Effect.fn("AliceUnderstanding.supersede")(function* (
    previous: Row,
    understanding: AliceUnderstanding,
    now: string,
  ) {
    yield* sql`
      UPDATE alice_understandings
      SET status = 'superseded', superseded_by = ${understanding.id}, updated_at = ${now}
      WHERE position = ${previous.position}
    `.pipe(Effect.orDie);
    if (previous.status === "active") yield* index.remove(previous.position);
  });

  const suppression = Effect.fn("AliceUnderstanding.suppression")(function* (
    owner: AliceOwner,
    conversationId: AliceConversationId,
    key: string,
    ownerOnly = false,
  ) {
    const [row] = yield* sql<{ blocked: number; cutoff: number }>`
      SELECT coalesce(max(mode = 'block'), 0) AS blocked, coalesce(max(evidence_cutoff_sequence), 0) AS cutoff
      FROM alice_understanding_suppressions
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope} AND rule_key = ${key}
        AND (scope_kind = 'owner' OR (${!ownerOnly} AND scope_kind = 'conversation' AND scope_id = ${conversationId}))
    `.pipe(Effect.orDie);
    return row ?? { blocked: 0, cutoff: 0 };
  });

  const suppress = Effect.fn("AliceUnderstanding.suppress")(function* (
    owner: AliceOwner,
    previous: Row,
    key: string,
    mode: "block" | "ignoreEarlier",
    sequence: number,
    unblock: boolean,
  ) {
    const scopeId = previous.scope === "owner" ? "" : previous.conversationId;
    if (unblock) {
      const changed = yield* sql`
        UPDATE alice_understanding_suppressions SET mode = 'ignoreEarlier', evidence_cutoff_sequence = ${sequence}
        WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
          AND scope_kind = ${previous.scope} AND scope_id = ${scopeId} AND rule_key = ${key} AND mode = 'block'
        RETURNING rule_key
      `;
      return changed.length > 0;
    }
    yield* sql`
      INSERT INTO alice_understanding_suppressions (
        environment_id, owner_scope, scope_kind, scope_id, rule_key, mode, evidence_cutoff_sequence
      ) VALUES (${owner.environmentId}, ${owner.ownerScope}, ${previous.scope}, ${scopeId}, ${key}, ${mode}, ${sequence})
      ON CONFLICT DO UPDATE SET
        mode = CASE WHEN mode = 'block' THEN mode ELSE excluded.mode END,
        evidence_cutoff_sequence = max(evidence_cutoff_sequence, excluded.evidence_cutoff_sequence)
    `;
    return true;
  }, Effect.orDie);

  const captureQuoted = Effect.fn("AliceUnderstanding.captureQuoted")(function* (
    owner: AliceOwner,
    scope: AliceRunScope,
    id: AliceMessageId,
    quote: string,
    now: string,
  ) {
    const message = yield* store.readMessageEvidence(scope, id);
    if (
      !message ||
      message.authorPrincipalId !== owner.principalId ||
      !message.content.includes(quote)
    ) {
      return yield* new AliceUnderstandingError({ reason: "sourceNotFound" });
    }
    return { message, source: yield* experiences.captureMessage(scope, id, now) };
  });

  const latestRule = Effect.fn("AliceUnderstanding.latestRule")(function* (
    owner: AliceOwner,
    conversationId: AliceConversationId,
    key: string,
    scope: "conversation" | "owner",
  ) {
    const [row] = yield* sql<Row>`
      SELECT ${columns} FROM alice_understandings u WHERE ${owned(owner)}
        AND u.scope = ${scope} AND (${scope === "owner"} OR u.conversation_id = ${conversationId})
        AND u.rule_key = ${key} AND u.status IN ('active', 'paused')
      ORDER BY u.position DESC LIMIT 1
    `.pipe(Effect.orDie);
    return row;
  });

  const propose = Effect.fn("AliceUnderstanding.propose")(function* (
    owner: AliceOwner,
    scope: AliceRunScope,
    change: Extract<AliceMutateUnderstandingInput["change"], { action: "proposeRule" }>,
    now: string,
    runInputId: AliceMessageId,
  ) {
    if (
      !isWorkingRuleValue(change.ruleKey, change.ruleValue) ||
      (change.origin === "userStated" && change.sourceMessageId !== runInputId)
    ) {
      return yield* new AliceUnderstandingError({ reason: "invalidChange" });
    }
    const { source, message } = yield* captureQuoted(
      owner,
      scope,
      change.sourceMessageId,
      change.quote,
      now,
    );
    if (oneTimeChoice.test(message.content)) {
      return yield* new AliceUnderstandingError({ reason: "invalidChange" });
    }
    const runInput = yield* store.readMessageEvidence(scope, runInputId);
    if (!runInput || message.ordinal > runInput.ordinal) {
      return yield* new AliceUnderstandingError({ reason: "sourceNotFound" });
    }
    const ruleScope = change.origin === "userStated" ? "owner" : "conversation";
    const policy = yield* suppression(owner, scope.conversationId, change.ruleKey);
    if (policy.blocked || message.sequence <= policy.cutoff) {
      return yield* new AliceUnderstandingError({ reason: "invalidChange" });
    }
    const previous = yield* latestRule(owner, scope.conversationId, change.ruleKey, ruleScope);
    if (previous?.confirmed && change.origin === "aliceInferred") {
      return yield* new AliceUnderstandingError({ reason: "invalidChange" });
    }
    if (previous) {
      const [priorSource] = yield* experiences.read(owner, [previous]);
      const priorMessage =
        priorSource &&
        (yield* store.readMessageEvidence(
          { ...scope, conversationId: priorSource.conversationId },
          priorSource.messageId,
        ));
      if (priorMessage && priorMessage.sequence > message.sequence) {
        return yield* new AliceUnderstandingError({ reason: "invalidChange" });
      }
    }
    if (previous?.experienceId === source.experienceId) {
      if (previous.ruleValue !== change.ruleValue || previous.origin !== change.origin) {
        return yield* new AliceUnderstandingError({ reason: "invalidChange" });
      }
      return {
        understanding: fromUnderstandingRow(previous),
        scopeContextEpoch: yield* store.readEpoch(owner),
      };
    }
    const understanding: AliceUnderstanding = {
      id: AliceUnderstandingId.make(yield* random.uuidV4()),
      environmentId: owner.environmentId,
      ownerScope: owner.ownerScope,
      conversationId: scope.conversationId,
      authorPrincipalId: alicePrincipal,
      revision: AliceRevision.make((previous?.revision ?? 0) + 1),
      text: `${change.ruleKey} = ${change.ruleValue}`,
      ruleKey: change.ruleKey,
      ruleValue: change.ruleValue,
      scope: ruleScope,
      origin: change.origin,
      status: "active",
      confirmed: false,
      contextUse: ruleScope === "owner" ? "privateDefault" : "onRequest",
      source,
      supersededBy: null,
      createdAt: now,
      updatedAt: now,
    };
    yield* insert(understanding, change.quote);
    if (previous) yield* supersede(previous, understanding, now);
    const scopeContextEpoch = yield* store.advanceEpoch(owner, now);
    if (previous)
      yield* invalidateInference(
        owner,
        ruleScope === "owner" ? "" : scope.conversationId,
        scopeContextEpoch,
      );
    return { understanding, scopeContextEpoch };
  });

  const mergeWorkingRule = Effect.fn("AliceUnderstanding.mergeWorkingRule")(function* (
    owner: AliceOwner,
    scope: AliceRunScope,
    id: string,
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const [local] = yield* sql<Row>`
      SELECT ${columns} FROM alice_understandings u WHERE ${owned(owner)}
        AND u.conversation_id = ${scope.conversationId} AND u.understanding_id = ${id}
        AND u.scope = 'conversation' AND u.status = 'active' AND u.origin = 'aliceInferred'
    `.pipe(Effect.orDie);
    if (!local?.policyKey || !local.ruleValue || !local.evidenceQuote || local.confirmed) return;
    const readEvidence = Effect.fn("AliceUnderstanding.readCurrentEvidence")(function* (row: Row) {
      const [source] = yield* experiences.read(owner, [row]);
      if (!source) return;
      const message = yield* store.readMessageEvidence(
        { ...scope, conversationId: row.conversationId },
        source.messageId,
      );
      if (
        !message ||
        message.revision !== source.messageRevision ||
        message.authorPrincipalId !== owner.principalId ||
        !row.evidenceQuote ||
        !message.content.includes(row.evidenceQuote)
      )
        return;
      return message;
    });
    const evidence = yield* readEvidence(local);
    const policy = yield* suppression(owner, local.conversationId, local.policyKey);
    if (
      !evidence ||
      policy.blocked ||
      evidence.sequence <= policy.cutoff ||
      expiryFrom(evidence.createdAt) <= now
    )
      return;
    const [other] = yield* sql<Row>`
      SELECT ${columns} FROM alice_understandings u
      JOIN alice_experiences e ON e.environment_id = u.environment_id AND e.owner_scope = u.owner_scope
        AND e.experience_id = u.experience_id AND e.revision = u.experience_revision
      WHERE ${owned(owner)} AND u.rule_key = ${local.policyKey} AND u.rule_value IS NOT NULL
        AND u.conversation_id <> ${local.conversationId} AND u.scope = 'conversation'
        AND u.status = 'active' AND u.origin = 'aliceInferred' AND u.evidence_quote IS NOT NULL
      ORDER BY e.occurred_at DESC, u.position DESC LIMIT 1
    `.pipe(Effect.orDie);
    if (!other || other.ruleValue !== local.ruleValue) return;
    const supportingEvidence = yield* readEvidence(other);
    const supportingPolicy = yield* suppression(owner, other.conversationId, local.policyKey);
    if (
      !supportingEvidence ||
      supportingPolicy.blocked ||
      supportingEvidence.sequence <= supportingPolicy.cutoff ||
      normalizeEvidence(evidence.content) === normalizeEvidence(supportingEvidence.content)
    )
      return;

    const [latest, earlier] =
      evidence.sequence > supportingEvidence.sequence ? [local, other] : [other, local];
    const expiresAt = expiryFrom(
      evidence.sequence > supportingEvidence.sequence
        ? evidence.createdAt
        : supportingEvidence.createdAt,
    );
    const previous = yield* latestRule(owner, local.conversationId, local.policyKey, "owner");
    if (previous) {
      if (previous.confirmed || previous.origin === "userStated") return;
      const priorEvidence = yield* readEvidence(previous);
      if (
        priorEvidence &&
        priorEvidence.sequence >= Math.max(evidence.sequence, supportingEvidence.sequence)
      )
        return;
    }
    const understanding: AliceUnderstanding = {
      ...fromUnderstandingRow(latest),
      id: AliceUnderstandingId.make(yield* random.uuidV4()),
      revision: AliceRevision.make((previous?.revision ?? 0) + 1),
      scope: "owner",
      contextUse: "privateDefault",
      expiresAt,
      supportingSource: fromUnderstandingRow(earlier).source,
      createdAt: now,
      updatedAt: now,
    };
    yield* insert(understanding, latest.evidenceQuote);
    if (previous) yield* supersede(previous, understanding, now);
    const epoch = yield* store.advanceEpoch(owner, now);
    if (previous) yield* invalidateInference(owner, "", epoch);
    return true;
  });

  const mutate = Effect.fn("AliceUnderstanding.mutate")(
    (
      authorize: Effect.Effect<AliceOwner, AliceAccessDeniedError>,
      { conversationId, change, commandId }: AliceMutateUnderstandingInput,
      actor: "client" | "alice",
      runInputId?: AliceMessageId,
    ) =>
      store.commitUnderstanding(
        authorize,
        { conversationId, change, commandId },
        actor,
        Effect.fn("AliceUnderstanding.applyChange")(function* (owner, now, eventSequence) {
          const conversation = yield* store.readConversation(owner, conversationId);
          if (conversation.lifecycle !== "active") {
            return yield* new AliceValidationError({ reason: "conversationArchived" });
          }
          const scope = { ...owner, conversationId };
          if (change.action === "proposeRule") {
            if (actor !== "alice" || !runInputId)
              return yield* new AliceUnderstandingError({ reason: "invalidChange" });
            return yield* propose(owner, scope, change, now, runInputId);
          }

          let previous: Row | undefined;
          if ("understandingId" in change) {
            [previous] = yield* sql<Row>`
              SELECT ${columns} FROM alice_understandings u WHERE ${
                actor === "alice"
                  ? understandingEligibility(sql, scope, now, "list")
                  : visible(owner, conversationId)
              }
                AND u.understanding_id = ${change.understandingId}
            `.pipe(Effect.orDie);
            if (!previous) return yield* new AliceUnderstandingError({ reason: "notFound" });
            if (
              previous.revision !== change.expectedRevision ||
              (change.action !== "unblock" &&
                (previous.status === "superseded" || previous.status === "retracted"))
            ) {
              return yield* new AliceUnderstandingError({ reason: "revisionConflict" });
            }
          }

          if (
            previous &&
            (change.action === "retract" ||
              change.action === "block" ||
              change.action === "unblock")
          ) {
            const key =
              previous.policyKey ??
              (previous.origin === "userStated" ? null : "inference:personal");
            if (
              (change.action === "unblock" && actor !== "client") ||
              (change.action !== "retract" && !key)
            ) {
              return yield* new AliceUnderstandingError({ reason: "invalidChange" });
            }
            const revision = AliceRevision.make(previous.revision + 1);
            if (
              key &&
              !(yield* suppress(
                owner,
                previous,
                key,
                change.action === "block" ? "block" : "ignoreEarlier",
                yield* eventSequence,
                change.action === "unblock",
              ))
            ) {
              return yield* new AliceUnderstandingError({ reason: "invalidChange" });
            }
            const status = change.action === "unblock" ? previous.status : "retracted";
            const [row] = yield* sql<Row>`
              UPDATE alice_understandings SET status = ${status}, revision = ${revision}, updated_at = ${now},
                inference_category = ${key?.startsWith("inference:") ? key.slice(10) : null}
              WHERE position = ${previous.position}
              RETURNING position
            `.pipe(Effect.orDie);
            if (row && previous.status === "active") yield* index.remove(previous.position);
            const scopeContextEpoch = yield* store.advanceEpoch(owner, now);
            if (key)
              yield* invalidateInference(
                owner,
                previous.scope === "owner" ? "" : previous.conversationId,
                scopeContextEpoch,
              );
            return {
              understanding: fromUnderstandingRow({
                ...previous,
                policyKey: key,
                status,
                revision,
                updatedAt: now,
              }),
              scopeContextEpoch,
            };
          }

          const confirming = "confirm" in change;
          if (
            confirming &&
            (actor !== "client" ||
              !previous ||
              (previous.status !== "candidate" &&
                !(
                  previous.ruleValue &&
                  previous.status === "active" &&
                  previous.origin === "aliceInferred" &&
                  !previous.confirmed &&
                  (!previous.expiresAt || previous.expiresAt > now)
                )))
          ) {
            return yield* new AliceUnderstandingError({ reason: "invalidChange" });
          }
          if (!confirming && (!("sourceMessageId" in change) || previous?.ruleValue)) {
            return yield* new AliceUnderstandingError({ reason: "invalidChange" });
          }
          const details = "sourceMessageId" in change ? change : previous;
          if (!details) return yield* new AliceUnderstandingError({ reason: "invalidChange" });
          const { origin, text } = details;
          const status = confirming || origin === "userStated" ? "active" : "candidate";
          const entryScope =
            actor === "alice" && status === "candidate" ? "conversation" : details.scope;
          if (actor === "alice" && previous?.scope === "conversation" && entryScope === "owner") {
            return yield* new AliceUnderstandingError({ reason: "invalidChange" });
          }
          if (status === "candidate" && previous?.status === "active") {
            return yield* new AliceUnderstandingError({ reason: "invalidChange" });
          }
          const prior = previous && fromUnderstandingRow(previous);
          const category: AliceInferenceCategory | undefined =
            origin === "userStated"
              ? undefined
              : origin === "thirdPartyClaim"
                ? "thirdParty"
                : (details.inferenceCategory ?? prior?.inferenceCategory ?? "personal");
          const matterId =
            actor === "alice" && status === "candidate"
              ? null
              : (details.matterId ?? previous?.matterId ?? null);
          const draftSource =
            "sourceMessageId" in change
              ? yield* store.readMessageEvidence(scope, change.sourceMessageId)
              : undefined;
          if (
            actor === "alice" &&
            "sourceMessageId" in change &&
            (!draftSource ||
              draftSource.authorPrincipalId !== owner.principalId ||
              change.sourceMessageId !== runInputId ||
              !change.quote ||
              !draftSource.content.includes(change.quote))
          ) {
            return yield* new AliceUnderstandingError({ reason: "sourceNotFound" });
          }
          if (category && !confirming && draftSource) {
            const policy = yield* suppression(
              owner,
              conversationId,
              `inference:${category}`,
              entryScope === "owner",
            );
            const general =
              category === "personal"
                ? policy
                : yield* suppression(
                    owner,
                    conversationId,
                    "inference:personal",
                    entryScope === "owner",
                  );
            if (
              policy.blocked ||
              general.blocked ||
              draftSource.sequence <= Math.max(policy.cutoff, general.cutoff)
            ) {
              return yield* new AliceUnderstandingError({ reason: "invalidChange" });
            }
          }
          const sensitiveRecord =
            change.action === "record" &&
            status === "candidate" &&
            category !== undefined &&
            category !== "personal";
          if (sensitiveRecord && draftSource) {
            // Continuations share a source message. Previously reviewed candidates still count as saves.
            const [existing] = yield* sql<Row>`
              SELECT ${columns} FROM alice_understandings u
              JOIN alice_experiences e ON e.environment_id = u.environment_id AND e.owner_scope = u.owner_scope
                AND e.experience_id = u.experience_id AND e.revision = u.experience_revision
              WHERE ${owned(owner)} AND u.conversation_id = ${conversationId}
                AND u.inference_category = ${category}
                AND u.status IN ('candidate', 'superseded', 'retracted')
                AND u.confirmed = 0 AND u.origin <> 'userStated'
                AND e.conversation_id = ${conversationId} AND e.message_id = ${change.sourceMessageId}
              ORDER BY (u.status = 'candidate') DESC, u.position LIMIT 1
            `.pipe(Effect.orDie);
            if (existing)
              return {
                understanding: fromUnderstandingRow(existing),
                scopeContextEpoch: yield* store.readEpoch(owner),
                unchanged: true as const,
              };
          }
          const source = confirming
            ? prior?.source
            : "sourceMessageId" in change
              ? yield* experiences.captureMessage(scope, change.sourceMessageId, now)
              : undefined;
          if (!source) return yield* new AliceUnderstandingError({ reason: "sourceNotFound" });
          if (confirming && previous?.policyKey) {
            const policy = yield* suppression(
              owner,
              previous.conversationId,
              previous.policyKey,
              previous.scope === "owner",
            );
            if (policy.blocked)
              return yield* new AliceUnderstandingError({ reason: "invalidChange" });
          }
          if (status === "candidate" && change.action === "record" && !sensitiveRecord) {
            const [duplicate] = yield* sql<Row>`
              SELECT ${columns} FROM alice_understandings u WHERE ${visible(owner, conversationId)}
                AND u.scope = ${entryScope} AND u.text = ${text} AND u.status = 'candidate'
              ORDER BY u.position DESC LIMIT 1
            `.pipe(Effect.orDie);
            if (duplicate)
              return {
                understanding: fromUnderstandingRow(duplicate),
                scopeContextEpoch: yield* store.readEpoch(owner),
              };
          }

          const understanding: AliceUnderstanding = {
            id: AliceUnderstandingId.make(yield* random.uuidV4()),
            environmentId: owner.environmentId,
            ownerScope: owner.ownerScope,
            conversationId: confirming && previous ? previous.conversationId : conversationId,
            authorPrincipalId: actor === "alice" ? alicePrincipal : owner.principalId,
            revision: AliceRevision.make((previous?.revision ?? 0) + 1),
            text,
            scope: entryScope,
            origin,
            source,
            status,
            confirmed: confirming,
            ...(category && !prior?.ruleValue ? { inferenceCategory: category } : {}),
            ...(sensitiveRecord ? { contextUse: "onRequest" as const } : {}),
            ...(confirming && prior?.ruleKey && prior.ruleValue
              ? {
                  ruleKey: prior.ruleKey,
                  ruleValue: prior.ruleValue,
                  contextUse: "privateDefault" as const,
                }
              : {}),
            ...(confirming && prior?.supportingSource
              ? { supportingSource: prior.supportingSource }
              : {}),
            ...(matterId === null ? {} : { matterId }),
            supersededBy: null,
            createdAt: now,
            updatedAt: now,
          };
          yield* insert(
            understanding,
            confirming ? previous?.evidenceQuote : "quote" in change ? change.quote : null,
          );
          if (previous) yield* supersede(previous, understanding, now);
          const scopeContextEpoch =
            previous && status === "active"
              ? yield* store.advanceEpoch(owner, now)
              : yield* store.readEpoch(owner);
          if (previous?.policyKey && previous.status === "active") {
            yield* invalidateInference(
              owner,
              previous.scope === "owner" ? "" : previous.conversationId,
              scopeContextEpoch,
            );
          }
          return { understanding, scopeContextEpoch };
        }),
      ),
  );

  return {
    list,
    listForRun,
    mutate,
    workingDefaults,
    expireRules,
    mergeWorkingRule,
    inferenceEpoch,
    policyEvidenceMessages,
  };
});

export class AliceUnderstandingStore extends Context.Service<
  AliceUnderstandingStore,
  Effect.Success<typeof make>
>()("t3/alice/memory/AliceUnderstanding/AliceUnderstandingStore") {}

export const layer = Layer.effect(AliceUnderstandingStore, make);
