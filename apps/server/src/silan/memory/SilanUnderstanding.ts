import {
  SilanPrincipalId,
  SilanRevision,
  SilanSpaceId,
  SilanUnderstanding,
  SilanUnderstandingId,
  type SilanConversationId,
  type SilanExperienceRef,
  type SilanMatterId,
  type SilanMessageId,
} from "@t3tools/contracts/silan/domain";
import {
  isWorkingRuleValue,
  workingRuleParts,
  type SilanInferenceCategory,
  type SilanWorkingDefault,
  type SilanWorkingRuleKey,
} from "@t3tools/contracts/silan/domain";
import {
  type SilanAccessDeniedError,
  type SilanListUnderstandingInput,
  type SilanMutateUnderstandingInput,
  SilanUnderstandingError,
  SilanValidationError,
} from "@t3tools/contracts/silan/protocol";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SilanRunScope } from "../foundation/SilanRunStore.ts";
import { SilanStore, type SilanOwner } from "../foundation/SilanStore.ts";
import { understandingEligibility } from "./SilanContextEligibility.ts";
import { SilanExperiences } from "./SilanExperiences.ts";
import { SilanMemoryIndex } from "./SilanMemoryIndex.ts";
import * as UnifiedMemoryStore from "./SilanMemoryStore.ts";

const fromRow = Schema.decodeUnknownSync(SilanUnderstanding);
const silanPrincipal = SilanPrincipalId.make("silan");
const PAGE_SIZE = 20;

type Row = Omit<
  SilanUnderstanding,
  | "source"
  | "confirmed"
  | "spaceId"
  | "matterId"
  | "ruleKey"
  | "ruleValue"
  | "expiresAt"
  | "supportingSource"
> &
  SilanExperienceRef & {
    readonly spaceId: SilanUnderstanding["spaceId"] | null;
    readonly matterId: SilanUnderstanding["matterId"] | null;
    readonly confirmed: number;
    readonly position: number;
    readonly policyKey: string | null;
    readonly ruleValue: SilanUnderstanding["ruleValue"] | null;
    readonly expiresAt: string | null;
    readonly supportingExperienceId: SilanExperienceRef["experienceId"] | null;
    readonly supportingExperienceRevision: SilanExperienceRef["experienceRevision"] | null;
    readonly evidenceQuote: string | null;
    readonly blocked?: number;
  };

function fromUnderstandingRow({
  experienceId,
  experienceRevision,
  confirmed,
  spaceId,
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
  const resolvedSpaceId =
    spaceId ?? (matterId === null || matterId === undefined ? null : SilanSpaceId.make(matterId));
  return fromRow({
    ...row,
    ...(resolvedSpaceId === null ? {} : { spaceId: resolvedSpaceId }),
    ...(matterId === null || matterId === undefined ? {} : { matterId }),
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

const referenceKey = (ref: SilanExperienceRef) =>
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
  const store = yield* SilanStore;
  const experiences = yield* SilanExperiences;
  const index = yield* SilanMemoryIndex;
  const unifiedStore = yield* UnifiedMemoryStore.SilanMemoryStore;
  const random = yield* SecureRandom.SecureRandom;

  const columns = sql`
    u.position, u.understanding_id AS id, u.environment_id AS environmentId, u.owner_scope AS ownerScope,
    u.conversation_id AS conversationId, u.author_principal_id AS authorPrincipalId,
    u.revision, u.text, u.scope, u.origin, u.status, u.confirmed,
    u.space_id AS spaceId, u.matter_id AS matterId,
    u.experience_id AS experienceId, u.experience_revision AS experienceRevision,
    u.superseded_by AS supersededBy, u.created_at AS createdAt, u.updated_at AS updatedAt,
    coalesce(u.rule_key, 'inference:' || u.inference_category) AS policyKey,
    u.rule_value AS ruleValue, u.expires_at AS expiresAt,
    u.supporting_experience_id AS supportingExperienceId,
    u.supporting_experience_revision AS supportingExperienceRevision,
    u.context_use AS contextUse, u.evidence_quote AS evidenceQuote
  `;
  const owned = (owner: Pick<SilanOwner, "environmentId" | "ownerScope">) => sql`
    u.environment_id = ${owner.environmentId} AND u.owner_scope = ${owner.ownerScope}
  `;
  const visible = (owner: SilanOwner, conversationId: SilanConversationId) => sql`
    ${owned(owner)} AND (u.scope = 'owner' OR u.conversation_id = ${conversationId})
  `;

  const listRows = Effect.fn("SilanUnderstanding.listRows")(function* (
    owner: SilanOwner,
    input: SilanListUnderstandingInput,
    modelOnly: boolean,
  ) {
    if (input.conversationId !== undefined) {
      yield* store.readConversation(owner, input.conversationId);
    }
    const now = DateTime.formatIso(yield* DateTime.now);
    const limit = modelOnly ? 3 : PAGE_SIZE;
    const visibility =
      modelOnly && input.conversationId !== undefined
        ? understandingEligibility(
            sql,
            { ...owner, conversationId: input.conversationId },
            now,
            "list",
          )
        : input.conversationId !== undefined
          ? visible(owner, input.conversationId)
          : owned(owner);
    const spaceFilter =
      input.spaceId === undefined
        ? sql``
        : input.spaceId === null
          ? sql`AND coalesce(u.space_id, u.matter_id) IS NULL`
          : sql`AND coalesce(u.space_id, u.matter_id) = ${input.spaceId}`;
    const rows = yield* sql<Row>`
      SELECT ${columns}, ${
        modelOnly
          ? sql`0`
          : sql`EXISTS (
        SELECT 1 FROM silan_understanding_suppressions s
        WHERE s.environment_id = u.environment_id AND s.owner_scope = u.owner_scope
          AND s.rule_key = coalesce(u.rule_key, 'inference:' || u.inference_category) AND s.mode = 'block'
          AND s.scope_kind = u.scope
          AND s.scope_id = CASE WHEN u.scope = 'owner' THEN '' ELSE u.conversation_id END
          AND u.position = (
            SELECT max(representative.position) FROM silan_understandings representative
            WHERE representative.environment_id = u.environment_id AND representative.owner_scope = u.owner_scope
              AND coalesce(representative.rule_key, 'inference:' || representative.inference_category)
                = coalesce(u.rule_key, 'inference:' || u.inference_category) AND representative.scope = u.scope
              AND (u.scope = 'owner' OR representative.conversation_id = u.conversation_id)
          )
      )`
      } AS blocked
      FROM silan_understandings u
      WHERE ${visibility}
        ${spaceFilter}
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

  const list = Effect.fn("SilanUnderstanding.list")(function* (
    owner: SilanOwner,
    input: SilanListUnderstandingInput,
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
      if (!experience) throw new Error("Missing Silan experience for understanding");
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

  const listForRun = Effect.fn("SilanUnderstanding.listForRun")(function* (
    owner: SilanOwner,
    input: { readonly conversationId: SilanConversationId; readonly before?: number },
  ) {
    const { page, nextCursor } = yield* listRows(owner, input, true);
    return { understandings: page.map(fromUnderstandingRow), nextCursor };
  });

  const workingDefaults = Effect.fn("SilanUnderstanding.workingDefaults")(function* (
    scope: SilanRunScope,
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const rows = yield* sql<Row>`
      SELECT ${columns} FROM silan_understandings u
      WHERE ${understandingEligibility(sql, scope, now, "workingRules")}
      ORDER BY (u.origin = 'userStated') DESC, u.confirmed DESC, (u.scope = 'conversation') DESC, u.position DESC
    `.pipe(Effect.orDie);
    const byKey = new Map<SilanWorkingRuleKey, SilanWorkingDefault>();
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

  const policyEvidenceMessages = Effect.fn("SilanUnderstanding.policyEvidenceMessages")(function* (
    scope: SilanRunScope,
    ids: readonly SilanMessageId[],
  ) {
    if (!ids.length) return new Set<SilanMessageId>();
    const rows = yield* sql<{ messageId: SilanMessageId }>`
      SELECT DISTINCT e.message_id AS messageId FROM silan_experiences e
      JOIN silan_understandings u ON u.environment_id = e.environment_id AND u.owner_scope = e.owner_scope
        AND u.experience_id = e.experience_id AND u.experience_revision = e.revision
      WHERE e.environment_id = ${scope.environmentId} AND e.owner_scope = ${scope.ownerScope}
        AND e.conversation_id = ${scope.conversationId} AND e.message_id IN ${sql.in(ids)}
        AND (u.rule_key IS NOT NULL OR u.inference_category IS NOT NULL)
    `.pipe(Effect.orDie);
    return new Set(rows.map(({ messageId }) => messageId));
  });

  const inferenceEpoch = Effect.fn("SilanUnderstanding.inferenceEpoch")(function* (
    scope: SilanRunScope,
  ) {
    const [row] = yield* sql<{ epoch: number }>`
      SELECT coalesce(max(epoch), 0) AS epoch FROM silan_inference_context_epochs
      WHERE environment_id = ${scope.environmentId} AND owner_scope = ${scope.ownerScope}
        AND scope_id IN ('', ${scope.conversationId})
    `.pipe(Effect.orDie);
    return row?.epoch ?? 0;
  });

  const invalidateInference = Effect.fn("SilanUnderstanding.invalidateInference")(function* (
    owner: SilanOwner,
    scopeId: string,
    epoch: number,
  ) {
    yield* sql`
      INSERT INTO silan_inference_context_epochs (environment_id, owner_scope, scope_id, epoch)
      VALUES (${owner.environmentId}, ${owner.ownerScope}, ${scopeId}, ${epoch})
      ON CONFLICT DO UPDATE SET epoch = excluded.epoch
    `.pipe(Effect.orDie);
  });

  const expireRules = Effect.fn("SilanUnderstanding.expireRules")(function* (owner: SilanOwner) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const changed = yield* sql<{
      understandingId: SilanUnderstandingId;
      conversationId: string;
      scope: string;
      revision: number;
    }>`
      UPDATE silan_understandings AS u SET status = 'paused', revision = revision + 1, updated_at = ${now}
      WHERE ${owned(owner)} AND status = 'active' AND expires_at <= ${now}
      RETURNING understanding_id AS understandingId, conversation_id AS conversationId, scope, revision
    `.pipe(Effect.orDie);
    if (!changed.length) return yield* store.readEpoch(owner);
    for (const row of changed) {
      yield* unifiedStore.syncLegacyUnderstandingStatus(owner, row.understandingId, {
        status: "paused",
        revision: SilanRevision.make(row.revision),
        updatedAt: now,
      });
    }
    const epoch = yield* store.advanceEpoch(owner, now);
    for (const scopeId of new Set(
      changed.map((row) => (row.scope === "owner" ? "" : row.conversationId)),
    )) {
      yield* invalidateInference(owner, scopeId, epoch);
    }
    return epoch;
  });

  const insert = Effect.fn("SilanUnderstanding.insert")(function* (
    entry: SilanUnderstanding,
    evidenceQuote: string | null = null,
    previousUnderstandingId?: SilanUnderstandingId,
  ) {
    const [row] = yield* sql<{ readonly position: number }>`
      INSERT INTO silan_understandings (
        environment_id, owner_scope, understanding_id, conversation_id, author_principal_id,
        revision, text, scope, origin, status, confirmed, experience_id, experience_revision,
        space_id, matter_id, created_at, updated_at, rule_key, rule_value, inference_category, expires_at,
        supporting_experience_id, supporting_experience_revision, context_use, evidence_quote
      ) VALUES (
        ${entry.environmentId}, ${entry.ownerScope}, ${entry.id}, ${entry.conversationId},
        ${entry.authorPrincipalId}, ${entry.revision}, ${entry.text}, ${entry.scope}, ${entry.origin},
        ${entry.status}, ${Number(entry.confirmed)}, ${entry.source.experienceId},
        ${entry.source.experienceRevision}, ${entry.spaceId ?? entry.matterId ?? null}, ${entry.matterId ?? null}, ${entry.createdAt}, ${entry.updatedAt},
        ${entry.ruleKey ?? null}, ${entry.ruleValue ?? null}, ${entry.inferenceCategory ?? null}, ${entry.expiresAt ?? null}, ${entry.supportingSource?.experienceId ?? null},
        ${entry.supportingSource?.experienceRevision ?? null}, ${entry.contextUse ?? "onRequest"}, ${evidenceQuote}
      ) RETURNING position
    `.pipe(Effect.orDie);
    if (!row) return yield* Effect.die("Silan understanding insert returned no position.");
    yield* index.add(row.position, entry);
    yield* unifiedStore.syncLegacyUnderstandingInsert(entry, {
      evidenceQuote,
      previousUnderstandingId,
    });
  });

  const supersede = Effect.fn("SilanUnderstanding.supersede")(function* (
    previous: Row,
    understanding: SilanUnderstanding,
    now: string,
  ) {
    yield* sql`
      UPDATE silan_understandings
      SET status = 'superseded', superseded_by = ${understanding.id}, updated_at = ${now}
      WHERE position = ${previous.position}
    `.pipe(Effect.orDie);
    if (previous.status === "active") yield* index.remove(previous.position);
    yield* unifiedStore.syncLegacyUnderstandingSupersede(
      { environmentId: previous.environmentId, ownerScope: previous.ownerScope },
      previous.id,
      understanding.id,
      now,
    );
  });

  const suppression = Effect.fn("SilanUnderstanding.suppression")(function* (
    owner: SilanOwner,
    conversationId: SilanConversationId,
    key: string,
    ownerOnly = false,
  ) {
    const [row] = yield* sql<{ blocked: number; cutoff: number }>`
      SELECT coalesce(max(mode = 'block'), 0) AS blocked, coalesce(max(evidence_cutoff_sequence), 0) AS cutoff
      FROM silan_understanding_suppressions
      WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope} AND rule_key = ${key}
        AND (scope_kind = 'owner' OR (${!ownerOnly} AND scope_kind = 'conversation' AND scope_id = ${conversationId}))
    `.pipe(Effect.orDie);
    return row ?? { blocked: 0, cutoff: 0 };
  });

  const suppress = Effect.fn("SilanUnderstanding.suppress")(function* (
    owner: SilanOwner,
    previous: Row,
    key: string,
    mode: "block" | "ignoreEarlier",
    sequence: number,
    unblock: boolean,
    now: string,
  ) {
    const scopeId = previous.scope === "owner" ? "" : previous.conversationId;
    if (unblock) {
      const changed = yield* sql`
        UPDATE silan_understanding_suppressions SET mode = 'ignoreEarlier', evidence_cutoff_sequence = ${sequence}
        WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
          AND scope_kind = ${previous.scope} AND scope_id = ${scopeId} AND rule_key = ${key} AND mode = 'block'
        RETURNING rule_key
      `;
      if (changed.length > 0) {
        yield* unifiedStore.syncLegacyUnderstandingSuppression(owner, {
          scopeKind: previous.scope,
          scopeId,
          ruleKey: key,
          mode,
          evidenceCutoffSequence: sequence,
          unblock: true,
          now,
        });
      }
      return changed.length > 0;
    }
    yield* sql`
      INSERT INTO silan_understanding_suppressions (
        environment_id, owner_scope, scope_kind, scope_id, rule_key, mode, evidence_cutoff_sequence
      ) VALUES (${owner.environmentId}, ${owner.ownerScope}, ${previous.scope}, ${scopeId}, ${key}, ${mode}, ${sequence})
      ON CONFLICT DO UPDATE SET
        mode = CASE WHEN mode = 'block' THEN mode ELSE excluded.mode END,
        evidence_cutoff_sequence = max(evidence_cutoff_sequence, excluded.evidence_cutoff_sequence)
    `;
    yield* unifiedStore.syncLegacyUnderstandingSuppression(owner, {
      scopeKind: previous.scope,
      scopeId,
      ruleKey: key,
      mode,
      evidenceCutoffSequence: sequence,
      unblock: false,
      now,
    });
    return true;
  }, Effect.orDie);

  const captureQuoted = Effect.fn("SilanUnderstanding.captureQuoted")(function* (
    owner: SilanOwner,
    scope: SilanRunScope,
    id: SilanMessageId,
    quote: string,
    now: string,
  ) {
    const message = yield* store.readMessageEvidence(scope, id);
    if (
      !message ||
      message.authorPrincipalId !== owner.principalId ||
      !message.content.includes(quote)
    ) {
      return yield* new SilanUnderstandingError({ reason: "sourceNotFound" });
    }
    return { message, source: yield* experiences.captureMessage(scope, id, now) };
  });

  const latestRule = Effect.fn("SilanUnderstanding.latestRule")(function* (
    owner: SilanOwner,
    conversationId: SilanConversationId,
    key: string,
    scope: "conversation" | "owner",
  ) {
    const [row] = yield* sql<Row>`
      SELECT ${columns} FROM silan_understandings u WHERE ${owned(owner)}
        AND u.scope = ${scope} AND (${scope === "owner"} OR u.conversation_id = ${conversationId})
        AND u.rule_key = ${key} AND u.status IN ('active', 'paused')
      ORDER BY u.position DESC LIMIT 1
    `.pipe(Effect.orDie);
    return row;
  });

  const propose = Effect.fn("SilanUnderstanding.propose")(function* (
    owner: SilanOwner,
    scope: SilanRunScope,
    change: Extract<SilanMutateUnderstandingInput["change"], { action: "proposeRule" }>,
    now: string,
    runInputId: SilanMessageId,
  ) {
    if (
      !isWorkingRuleValue(change.ruleKey, change.ruleValue) ||
      (change.origin === "userStated" && change.sourceMessageId !== runInputId)
    ) {
      return yield* new SilanUnderstandingError({ reason: "invalidChange" });
    }
    const { source, message } = yield* captureQuoted(
      owner,
      scope,
      change.sourceMessageId,
      change.quote,
      now,
    );
    if (oneTimeChoice.test(message.content)) {
      return yield* new SilanUnderstandingError({ reason: "invalidChange" });
    }
    const runInput = yield* store.readMessageEvidence(scope, runInputId);
    if (!runInput || message.ordinal > runInput.ordinal) {
      return yield* new SilanUnderstandingError({ reason: "sourceNotFound" });
    }
    const ruleScope = change.origin === "userStated" ? "owner" : "conversation";
    const policy = yield* suppression(owner, scope.conversationId, change.ruleKey);
    if (policy.blocked || message.sequence <= policy.cutoff) {
      return yield* new SilanUnderstandingError({ reason: "invalidChange" });
    }
    const previous = yield* latestRule(owner, scope.conversationId, change.ruleKey, ruleScope);
    if (previous?.confirmed && change.origin === "silanInferred") {
      return yield* new SilanUnderstandingError({ reason: "invalidChange" });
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
        return yield* new SilanUnderstandingError({ reason: "invalidChange" });
      }
    }
    if (previous?.experienceId === source.experienceId) {
      if (previous.ruleValue !== change.ruleValue || previous.origin !== change.origin) {
        return yield* new SilanUnderstandingError({ reason: "invalidChange" });
      }
      return {
        understanding: fromUnderstandingRow(previous),
        scopeContextEpoch: yield* store.readEpoch(owner),
      };
    }
    const understanding: SilanUnderstanding = {
      id: SilanUnderstandingId.make(yield* random.uuidV4()),
      environmentId: owner.environmentId,
      ownerScope: owner.ownerScope,
      conversationId: scope.conversationId,
      authorPrincipalId: silanPrincipal,
      revision: SilanRevision.make((previous?.revision ?? 0) + 1),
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
    yield* insert(understanding, change.quote, previous?.id);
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

  const mergeWorkingRule = Effect.fn("SilanUnderstanding.mergeWorkingRule")(function* (
    owner: SilanOwner,
    scope: SilanRunScope,
    id: string,
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const [local] = yield* sql<Row>`
      SELECT ${columns} FROM silan_understandings u WHERE ${owned(owner)}
        AND u.conversation_id = ${scope.conversationId} AND u.understanding_id = ${id}
        AND u.scope = 'conversation' AND u.status = 'active' AND u.origin = 'silanInferred'
    `.pipe(Effect.orDie);
    if (!local?.policyKey || !local.ruleValue || !local.evidenceQuote || local.confirmed) return;
    const readEvidence = Effect.fn("SilanUnderstanding.readCurrentEvidence")(function* (row: Row) {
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
      SELECT ${columns} FROM silan_understandings u
      JOIN silan_experiences e ON e.environment_id = u.environment_id AND e.owner_scope = u.owner_scope
        AND e.experience_id = u.experience_id AND e.revision = u.experience_revision
      WHERE ${owned(owner)} AND u.rule_key = ${local.policyKey} AND u.rule_value IS NOT NULL
        AND u.conversation_id <> ${local.conversationId} AND u.scope = 'conversation'
        AND u.status = 'active' AND u.origin = 'silanInferred' AND u.evidence_quote IS NOT NULL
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
    const understanding: SilanUnderstanding = {
      ...fromUnderstandingRow(latest),
      id: SilanUnderstandingId.make(yield* random.uuidV4()),
      revision: SilanRevision.make((previous?.revision ?? 0) + 1),
      scope: "owner",
      contextUse: "privateDefault",
      expiresAt,
      supportingSource: fromUnderstandingRow(earlier).source,
      createdAt: now,
      updatedAt: now,
    };
    yield* insert(understanding, latest.evidenceQuote, previous?.id);
    if (previous) yield* supersede(previous, understanding, now);
    const epoch = yield* store.advanceEpoch(owner, now);
    if (previous) yield* invalidateInference(owner, "", epoch);
    return true;
  });

  const mutate = Effect.fn("SilanUnderstanding.mutate")(
    (
      authorize: Effect.Effect<SilanOwner, SilanAccessDeniedError>,
      input: SilanMutateUnderstandingInput,
      actor: "client" | "silan",
      runInputId?: SilanMessageId,
    ) =>
      store.commitUnderstanding(
        authorize,
        input,
        actor,
        Effect.fn("SilanUnderstanding.applyChange")(function* (owner, now, eventSequence) {
          const { conversationId, change } = input;
          if (conversationId !== undefined) {
            const conversation = yield* store.readConversation(owner, conversationId);
            if (conversation.lifecycle !== "active") {
              return yield* new SilanValidationError({ reason: "conversationArchived" });
            }
          }
          if (change.action === "proposeRule") {
            if (actor !== "silan" || !runInputId || conversationId === undefined)
              return yield* new SilanUnderstandingError({ reason: "invalidChange" });
            return yield* propose(owner, { ...owner, conversationId }, change, now, runInputId);
          }
          if (actor === "silan" && conversationId === undefined) {
            return yield* new SilanUnderstandingError({ reason: "invalidChange" });
          }

          let previous: Row | undefined;
          if ("understandingId" in change) {
            const targetFilter =
              actor === "silan" && conversationId !== undefined
                ? understandingEligibility(sql, { ...owner, conversationId }, now, "list")
                : conversationId !== undefined
                  ? visible(owner, conversationId)
                  : owned(owner);
            [previous] = yield* sql<Row>`
              SELECT ${columns} FROM silan_understandings u WHERE ${targetFilter}
                AND u.understanding_id = ${change.understandingId}
            `.pipe(Effect.orDie);
            if (!previous) return yield* new SilanUnderstandingError({ reason: "notFound" });
            if (
              previous.revision !== change.expectedRevision ||
              (change.action !== "unblock" &&
                (previous.status === "superseded" || previous.status === "retracted"))
            ) {
              return yield* new SilanUnderstandingError({ reason: "revisionConflict" });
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
              return yield* new SilanUnderstandingError({ reason: "invalidChange" });
            }
            const revision = SilanRevision.make(previous.revision + 1);
            if (
              key &&
              !(yield* suppress(
                owner,
                previous,
                key,
                change.action === "block" ? "block" : "ignoreEarlier",
                yield* eventSequence,
                change.action === "unblock",
                now,
              ))
            ) {
              return yield* new SilanUnderstandingError({ reason: "invalidChange" });
            }
            const status = change.action === "unblock" ? previous.status : "retracted";
            const nextInferenceCategory = key?.startsWith("inference:")
              ? (key.slice(10) as SilanInferenceCategory)
              : null;
            const [row] = yield* sql<Row>`
              UPDATE silan_understandings SET status = ${status}, revision = ${revision}, updated_at = ${now},
                inference_category = ${nextInferenceCategory}
              WHERE position = ${previous.position}
              RETURNING position
            `.pipe(Effect.orDie);
            if (row && previous.status === "active") yield* index.remove(previous.position);
            yield* unifiedStore.syncLegacyUnderstandingStatus(owner, previous.id, {
              status,
              revision,
              updatedAt: now,
              inferenceCategory: nextInferenceCategory,
            });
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

          if (previous && (change.action === "pause" || change.action === "resume")) {
            if (actor !== "client") {
              return yield* new SilanUnderstandingError({ reason: "invalidChange" });
            }
            const expectedStatus = change.action === "pause" ? "active" : "paused";
            if (previous.status !== expectedStatus) {
              return yield* new SilanUnderstandingError({ reason: "invalidChange" });
            }
            if (change.action === "resume") {
              if (previous.expiresAt !== null && previous.expiresAt <= now) {
                return yield* new SilanUnderstandingError({ reason: "invalidChange" });
              }
              if (previous.policyKey) {
                const policy = yield* suppression(
                  owner,
                  previous.conversationId,
                  previous.policyKey,
                  previous.scope === "owner",
                );
                if (policy.blocked) {
                  return yield* new SilanUnderstandingError({ reason: "invalidChange" });
                }
              }
            }
            const revision = SilanRevision.make(previous.revision + 1);
            const status = change.action === "pause" ? "paused" : "active";
            yield* sql`
              UPDATE silan_understandings
              SET status = ${status}, revision = ${revision}, updated_at = ${now}
              WHERE position = ${previous.position}
            `.pipe(Effect.orDie);
            yield* unifiedStore.syncLegacyUnderstandingStatus(owner, previous.id, {
              status,
              revision,
              updatedAt: now,
            });
            const understanding = fromUnderstandingRow({
              ...previous,
              status,
              revision,
              updatedAt: now,
            });
            yield* index.remove(previous.position);
            if (status === "active") {
              yield* index.add(previous.position, understanding);
            }
            const scopeContextEpoch = yield* store.advanceEpoch(owner, now);
            if (previous.policyKey) {
              yield* invalidateInference(
                owner,
                previous.scope === "owner" ? "" : previous.conversationId,
                scopeContextEpoch,
              );
            }
            return { understanding, scopeContextEpoch };
          }

          if (previous && change.action === "setSpace") {
            if (
              actor !== "client" ||
              (previous.status !== "active" && previous.status !== "paused")
            ) {
              return yield* new SilanUnderstandingError({ reason: "invalidChange" });
            }
            if (change.spaceId !== null) {
              const [space] = yield* sql<{ readonly present: number }>`
                SELECT 1 AS present FROM silan_spaces
                WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
                  AND space_id = ${change.spaceId} AND status <> 'candidate'
                LIMIT 1
              `.pipe(Effect.orDie);
              if (!space) return yield* new SilanValidationError({ reason: "spaceNotFound" });
            }
            const revision = SilanRevision.make(previous.revision + 1);
            yield* sql`
              UPDATE silan_understandings
              SET space_id = ${change.spaceId}, matter_id = NULL, revision = ${revision}, updated_at = ${now}
              WHERE position = ${previous.position}
            `.pipe(Effect.orDie);
            yield* unifiedStore.syncLegacyUnderstandingSpace(owner, previous.id, {
              spaceId: change.spaceId,
              revision,
              updatedAt: now,
            });
            const understanding = fromUnderstandingRow({
              ...previous,
              spaceId: change.spaceId,
              matterId: null,
              revision,
              updatedAt: now,
            });
            if (previous.status === "active") {
              yield* index.remove(previous.position);
              yield* index.add(previous.position, understanding);
            }
            const scopeContextEpoch =
              previous.status === "active"
                ? yield* store.advanceEpoch(owner, now)
                : yield* store.readEpoch(owner);
            if (previous.policyKey && previous.status === "active") {
              yield* invalidateInference(
                owner,
                previous.scope === "owner" ? "" : previous.conversationId,
                scopeContextEpoch,
              );
            }
            return { understanding, scopeContextEpoch };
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
                  previous.origin === "silanInferred" &&
                  !previous.confirmed &&
                  (!previous.expiresAt || previous.expiresAt > now)
                )))
          ) {
            return yield* new SilanUnderstandingError({ reason: "invalidChange" });
          }
          if (!confirming && (!("sourceMessageId" in change) || previous?.ruleValue)) {
            return yield* new SilanUnderstandingError({ reason: "invalidChange" });
          }
          const targetConversationId =
            confirming && previous ? previous.conversationId : conversationId;
          if (targetConversationId === undefined) {
            return yield* new SilanUnderstandingError({ reason: "sourceNotFound" });
          }
          const scope = { ...owner, conversationId: targetConversationId };
          const details = "sourceMessageId" in change ? change : previous;
          if (!details) return yield* new SilanUnderstandingError({ reason: "invalidChange" });
          const { origin, text } = details;
          const status = confirming || origin === "userStated" ? "active" : "candidate";
          const entryScope =
            actor === "silan" && status === "candidate" ? "conversation" : details.scope;
          if (actor === "silan" && previous?.scope === "conversation" && entryScope === "owner") {
            return yield* new SilanUnderstandingError({ reason: "invalidChange" });
          }
          if (status === "candidate" && previous?.status === "active") {
            return yield* new SilanUnderstandingError({ reason: "invalidChange" });
          }
          const prior = previous && fromUnderstandingRow(previous);
          const category: SilanInferenceCategory | undefined =
            origin === "userStated"
              ? undefined
              : origin === "thirdPartyClaim"
                ? "thirdParty"
                : (details.inferenceCategory ?? prior?.inferenceCategory ?? "personal");
          const spaceId: SilanSpaceId | null =
            actor === "silan" && status === "candidate"
              ? null
              : (details.spaceId ??
                previous?.spaceId ??
                (details.matterId
                  ? SilanSpaceId.make(details.matterId)
                  : previous?.matterId
                    ? SilanSpaceId.make(previous.matterId)
                    : null));
          const matterId: SilanMatterId | null =
            actor === "silan" && status === "candidate"
              ? null
              : (details.matterId ?? previous?.matterId ?? null);
          const draftSource =
            "sourceMessageId" in change
              ? yield* store.readMessageEvidence(scope, change.sourceMessageId)
              : undefined;
          if (
            actor === "silan" &&
            "sourceMessageId" in change &&
            (!draftSource ||
              draftSource.authorPrincipalId !== owner.principalId ||
              change.sourceMessageId !== runInputId ||
              !change.quote ||
              !draftSource.content.includes(change.quote))
          ) {
            return yield* new SilanUnderstandingError({ reason: "sourceNotFound" });
          }
          if (category && !confirming && draftSource) {
            const policy = yield* suppression(
              owner,
              targetConversationId,
              `inference:${category}`,
              entryScope === "owner",
            );
            const general =
              category === "personal"
                ? policy
                : yield* suppression(
                    owner,
                    targetConversationId,
                    "inference:personal",
                    entryScope === "owner",
                  );
            if (
              policy.blocked ||
              general.blocked ||
              draftSource.sequence <= Math.max(policy.cutoff, general.cutoff)
            ) {
              return yield* new SilanUnderstandingError({ reason: "invalidChange" });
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
              SELECT ${columns} FROM silan_understandings u
              JOIN silan_experiences e ON e.environment_id = u.environment_id AND e.owner_scope = u.owner_scope
                AND e.experience_id = u.experience_id AND e.revision = u.experience_revision
              WHERE ${owned(owner)} AND u.conversation_id = ${targetConversationId}
                AND u.inference_category = ${category}
                AND u.status IN ('candidate', 'superseded', 'retracted')
                AND u.confirmed = 0 AND u.origin <> 'userStated'
                AND e.conversation_id = ${targetConversationId} AND e.message_id = ${change.sourceMessageId}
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
          if (!source) return yield* new SilanUnderstandingError({ reason: "sourceNotFound" });
          if (confirming && previous?.policyKey) {
            const policy = yield* suppression(
              owner,
              previous.conversationId,
              previous.policyKey,
              previous.scope === "owner",
            );
            if (policy.blocked)
              return yield* new SilanUnderstandingError({ reason: "invalidChange" });
          }
          if (status === "candidate" && change.action === "record" && !sensitiveRecord) {
            const [duplicate] = yield* sql<Row>`
              SELECT ${columns} FROM silan_understandings u WHERE ${visible(owner, targetConversationId)}
                AND u.scope = ${entryScope} AND u.text = ${text} AND u.status = 'candidate'
              ORDER BY u.position DESC LIMIT 1
            `.pipe(Effect.orDie);
            if (duplicate)
              return {
                understanding: fromUnderstandingRow(duplicate),
                scopeContextEpoch: yield* store.readEpoch(owner),
              };
          }

          const understanding: SilanUnderstanding = {
            id: SilanUnderstandingId.make(yield* random.uuidV4()),
            environmentId: owner.environmentId,
            ownerScope: owner.ownerScope,
            conversationId: targetConversationId,
            authorPrincipalId: actor === "silan" ? silanPrincipal : owner.principalId,
            revision: SilanRevision.make((previous?.revision ?? 0) + 1),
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
            ...(spaceId === null ? {} : { spaceId }),
            ...(matterId === null ? {} : { matterId }),
            supersededBy: null,
            createdAt: now,
            updatedAt: now,
          };
          yield* insert(
            understanding,
            confirming ? previous?.evidenceQuote : "quote" in change ? change.quote : null,
            previous?.id,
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

export class SilanUnderstandingStore extends Context.Service<
  SilanUnderstandingStore,
  Effect.Success<typeof make>
>()("t3/silan/memory/SilanUnderstanding/SilanUnderstandingStore") {}

export const layer = Layer.effect(SilanUnderstandingStore, make);
