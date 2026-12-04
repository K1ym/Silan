import { IsoDateTime } from "@t3tools/contracts";
import { SilanConversationId, SilanMemoryId, SilanRevision } from "@t3tools/contracts/silan/domain";
import {
  SILAN_MEMORY_BODY_MAX_LENGTH,
  SILAN_MEMORY_PINNED_LIMIT,
  deriveSilanMemorySensitivity,
  summarizeSilanMemoryBody,
  type SilanMemoryEntry,
  type SilanMemoryScope,
  type SilanMemoryStatus,
  type SilanMemorySuppressionScopeKind,
} from "@t3tools/contracts/silan/memory";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { SilanMemoryStoreShared } from "./shared.ts";
import {
  SilanMemoryStoreError,
  decodeEntry,
  decodeSuppression,
  decodeTransition,
  decomposeScope,
  entryFromRow,
  normalizeEvidenceQuote,
  normalizeTransitionUserSaid,
  sameScope,
  scopeFromRow,
  validateKindAndRule,
  type EntryRow,
  type SilanMemoryOwner,
  type SilanMemoryPreRemovalListener,
  type SilanMemoryStoreDeps,
  type SilanRecordMemoryEntryInput,
  type SilanReviseMemoryEntryInput,
  type SilanUpsertSuppressionInput,
  type SuppressionRow,
} from "./types.ts";

export function makeMemoryStoreMutations(
  { sql, random }: SilanMemoryStoreDeps,
  shared: SilanMemoryStoreShared,
  hooks: { readonly onPreRemoval?: SilanMemoryPreRemovalListener } = {},
) {
  const { onPreRemoval } = hooks;
  const isLivingStatus = (status: SilanMemoryStatus) =>
    status === "active" || status === "paused" || status === "candidate";
  const {
    columns,
    scoped,
    upsertFts,
    removeFts,
    countPinnedInBucket,
    insertEntryRow,
    insertTransitionRow,
    loadCurrentRow,
    requireMutableRow,
    deleteLineageRows,
  } = shared;

  const record = Effect.fn("SilanMemoryStore.record")(
    function* (owner: SilanMemoryOwner, input: SilanRecordMemoryEntryInput) {
      const body = input.body.trim();
      if (body.length === 0 || body.length > SILAN_MEMORY_BODY_MAX_LENGTH) {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
      }
      if (!validateKindAndRule(input.kind, input.ruleKey, input.ruleValue)) {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
      }
      const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
      const id = input.id ?? SilanMemoryId.make(yield* random.uuidV4());
      const effectiveInferenceCategory =
        input.inferenceCategory ?? (input.origin === "thirdPartyClaim" ? "thirdParty" : undefined);
      const sensitivity = deriveSilanMemorySensitivity({
        kind: input.kind,
        origin: input.origin,
        inferenceCategory: effectiveInferenceCategory,
        sensitivity: input.sensitivity,
      });

      const existing = yield* loadCurrentRow(owner, id);
      if (existing) {
        const current = entryFromRow(existing);
        const matches =
          current.body === body &&
          current.kind === input.kind &&
          current.origin === input.origin &&
          current.sensitivity === sensitivity &&
          current.ruleKey === input.ruleKey &&
          current.ruleValue === input.ruleValue &&
          current.inferenceCategory === effectiveInferenceCategory &&
          sameScope(current.scope, input.scope);
        if (matches) return current;
        return yield* new SilanMemoryStoreError({ reason: "conflict" });
      }

      const status: SilanMemoryStatus =
        input.status ??
        (input.origin === "userStated" || input.origin === "consolidated" ? "active" : "candidate");
      const conversationId =
        input.scope.kind === "conversation"
          ? input.scope.conversationId
          : (input.conversationId ?? null);
      if (
        status === "candidate" &&
        effectiveInferenceCategory !== undefined &&
        conversationId !== null &&
        input.source?.kind === "userMessage"
      ) {
        const [duplicateCandidate] = yield* sql<EntryRow>`
          SELECT ${columns}
          FROM silan_memory_entries AS e
          WHERE e.environment_id = ${owner.environmentId}
            AND e.owner_scope = ${owner.ownerScope}
            AND e.conversation_id = ${conversationId}
            AND e.status = 'candidate'
            AND e.inference_category = ${effectiveInferenceCategory}
            AND e.source_kind = 'userMessage'
            AND e.source_id = ${input.source.id}
            AND e.source_revision = ${input.source.revision}
          ORDER BY e.position ASC
          LIMIT 1
        `.pipe(Effect.orDie);
        if (duplicateCandidate) {
          return entryFromRow(duplicateCandidate);
        }
      }
      const pinned = Boolean(input.pinned);
      if (pinned) {
        if (status !== "active") {
          return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
        }
        const pinnedCount = yield* countPinnedInBucket(owner, input.scope);
        if (pinnedCount >= SILAN_MEMORY_PINNED_LIMIT) {
          return yield* new SilanMemoryStoreError({ reason: "pinnedLimitReached" });
        }
      }

      let replacedRow: EntryRow | undefined;
      if (input.replacesMemoryId !== undefined) {
        replacedRow = yield* loadCurrentRow(owner, input.replacesMemoryId);
        if (!replacedRow || replacedRow.status !== "retracted") {
          return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
        }
      }

      const summary = summarizeSilanMemoryBody(input.summary ?? body);
      const entry = decodeEntry({
        id,
        lineageId: id,
        environmentId: owner.environmentId,
        ownerScope: owner.ownerScope,
        revision: SilanRevision.make(1),
        scope: input.scope,
        conversationId,
        kind: input.kind,
        origin: input.origin,
        author: input.author,
        status,
        sensitivity,
        confirmed: input.confirmed ?? input.origin === "userStated",
        pinned,
        summary,
        body,
        ...(input.tags && input.tags.length > 0 ? { tags: [...input.tags] } : {}),
        ...(input.ruleKey !== undefined ? { ruleKey: input.ruleKey } : {}),
        ...(input.ruleValue !== undefined ? { ruleValue: input.ruleValue } : {}),
        ...(input.contextUse !== undefined ? { contextUse: input.contextUse } : {}),
        ...(effectiveInferenceCategory !== undefined
          ? { inferenceCategory: effectiveInferenceCategory }
          : {}),
        source: input.source ?? null,
        ...(input.supportingSources && input.supportingSources.length > 0
          ? { supportingSources: [...input.supportingSources] }
          : {}),
        evidenceQuote: normalizeEvidenceQuote(input.evidenceQuote),
        reference: input.reference ?? null,
        validFrom: IsoDateTime.make(now),
        validUntil: status === "retracted" ? IsoDateTime.make(now) : null,
        expiresAt: input.expiresAt ? IsoDateTime.make(input.expiresAt) : null,
        supersededBy: null,
        conflictWithId: input.conflictWithId ?? null,
        consolidationBatchId: input.consolidationBatchId ?? null,
        hitCount: 0,
        lastUsedAt: null,
        createdAt: IsoDateTime.make(now),
        updatedAt: IsoDateTime.make(now),
      });

      yield* insertEntryRow(entry);
      if (replacedRow !== undefined) {
        const userSaid = normalizeTransitionUserSaid(input.transitionUserSaid);
        yield* insertTransitionRow(
          owner,
          decodeTransition({
            memoryId: entry.id,
            lineageId: entry.lineageId,
            fromMemoryId: SilanMemoryId.make(replacedRow.id),
            fromSummary: replacedRow.summary,
            userSaid,
            changedAt: IsoDateTime.make(now),
          }),
        );
      }
      return entry;
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const revise = Effect.fn("SilanMemoryStore.revise")(
    function* (owner: SilanMemoryOwner, input: SilanReviseMemoryEntryInput) {
      const previousRow = yield* requireMutableRow(owner, input.memoryId, input.expectedRevision);
      if (previousRow.status === "retracted") {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
      }
      const previous = entryFromRow(previousRow);
      const body = input.body.trim();
      if (body.length === 0 || body.length > SILAN_MEMORY_BODY_MAX_LENGTH) {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
      }
      const nextKind = input.kind ?? previous.kind;
      const nextRuleKey =
        input.ruleKey === undefined ? previous.ruleKey : (input.ruleKey ?? undefined);
      const nextRuleValue =
        input.ruleValue === undefined ? previous.ruleValue : (input.ruleValue ?? undefined);
      if (!validateKindAndRule(nextKind, nextRuleKey, nextRuleValue)) {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
      }

      const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
      const nextId = input.nextId ?? SilanMemoryId.make(yield* random.uuidV4());
      const nextScope = input.scope ?? previous.scope;
      const nextOrigin = input.origin ?? previous.origin;
      const nextInferenceCategory =
        input.inferenceCategory === undefined
          ? previous.inferenceCategory
          : (input.inferenceCategory ?? undefined);
      const nextSensitivity = deriveSilanMemorySensitivity({
        kind: nextKind,
        origin: nextOrigin,
        inferenceCategory: nextInferenceCategory,
        sensitivity: input.sensitivity ?? previous.sensitivity,
      });
      const nextStatus: SilanMemoryStatus =
        input.status ?? (previous.status === "paused" ? "paused" : "active");
      const nextPinned = input.pinned ?? (nextStatus === "active" ? previous.pinned : false);
      if (nextPinned) {
        if (nextStatus !== "active") {
          return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
        }
        const pinnedCount = yield* countPinnedInBucket(owner, nextScope, previous.id);
        if (pinnedCount >= SILAN_MEMORY_PINNED_LIMIT) {
          return yield* new SilanMemoryStoreError({ reason: "pinnedLimitReached" });
        }
      }

      const nextTags =
        input.tags === undefined
          ? previous.tags
          : input.tags === null
            ? undefined
            : [...input.tags];
      const nextSupportingSources =
        input.supportingSources === undefined
          ? previous.supportingSources
          : input.supportingSources === null
            ? undefined
            : [...input.supportingSources];
      const nextContextUse =
        input.contextUse === undefined ? previous.contextUse : (input.contextUse ?? undefined);
      const nextEntry = decodeEntry({
        id: nextId,
        lineageId: previous.lineageId,
        environmentId: owner.environmentId,
        ownerScope: owner.ownerScope,
        revision: SilanRevision.make(previous.revision + 1),
        scope: nextScope,
        conversationId:
          nextScope.kind === "conversation" ? nextScope.conversationId : previous.conversationId,
        kind: nextKind,
        origin: nextOrigin,
        author: input.author ?? previous.author,
        status: nextStatus,
        sensitivity: nextSensitivity,
        confirmed: input.confirmed ?? previous.confirmed,
        pinned: nextPinned,
        summary: summarizeSilanMemoryBody(input.summary ?? body),
        body,
        ...(nextTags && nextTags.length > 0 ? { tags: nextTags } : {}),
        ...(nextRuleKey !== undefined ? { ruleKey: nextRuleKey } : {}),
        ...(nextRuleValue !== undefined ? { ruleValue: nextRuleValue } : {}),
        ...(nextContextUse !== undefined ? { contextUse: nextContextUse } : {}),
        ...(nextInferenceCategory !== undefined
          ? { inferenceCategory: nextInferenceCategory }
          : {}),
        source: input.source === undefined ? previous.source : input.source,
        ...(nextSupportingSources && nextSupportingSources.length > 0
          ? { supportingSources: nextSupportingSources }
          : {}),
        evidenceQuote:
          input.evidenceQuote === undefined
            ? previous.evidenceQuote
            : normalizeEvidenceQuote(input.evidenceQuote),
        reference: input.reference === undefined ? previous.reference : input.reference,
        validFrom: IsoDateTime.make(now),
        validUntil: null,
        expiresAt:
          input.expiresAt === undefined
            ? previous.expiresAt
            : input.expiresAt === null
              ? null
              : IsoDateTime.make(input.expiresAt),
        supersededBy: null,
        conflictWithId: null,
        consolidationBatchId: previous.consolidationBatchId,
        hitCount: previous.hitCount,
        lastUsedAt: previous.lastUsedAt,
        createdAt: IsoDateTime.make(now),
        updatedAt: IsoDateTime.make(now),
      });

      if (isLivingStatus(previousRow.status)) {
        onPreRemoval?.({ kind: "entry", owner, action: "supersede", row: previousRow });
      }
      yield* insertEntryRow(nextEntry);
      const userSaid = normalizeTransitionUserSaid(input.transitionUserSaid);
      yield* insertTransitionRow(
        owner,
        decodeTransition({
          memoryId: nextEntry.id,
          lineageId: nextEntry.lineageId,
          fromMemoryId: previous.id,
          fromSummary: previous.summary,
          userSaid,
          changedAt: IsoDateTime.make(now),
        }),
      );
      yield* sql`
        UPDATE silan_memory_entries
        SET status = 'superseded', superseded_by = ${nextId}, valid_until = ${now}, updated_at = ${now}, pinned = 0
        WHERE position = ${previousRow.position}
      `.pipe(Effect.orDie);
      if (previousRow.status === "active") {
        yield* removeFts(previousRow.position);
      }
      return nextEntry;
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const confirm = Effect.fn("SilanMemoryStore.confirm")(
    function* (
      owner: SilanMemoryOwner,
      input: {
        readonly memoryId: SilanMemoryId;
        readonly expectedRevision: SilanRevision;
        readonly now?: string | undefined;
      },
    ) {
      const row = yield* requireMutableRow(owner, input.memoryId, input.expectedRevision);
      const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
      const confirmableWorkingRule =
        row.kind === "workingRule" &&
        row.status === "active" &&
        row.origin === "silanInferred" &&
        row.confirmed === 0 &&
        (row.expiresAt === null || row.expiresAt > now);
      if (row.status !== "candidate" && !confirmableWorkingRule) {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
      }
      const nextRevision = SilanRevision.make(row.revision + 1);
      const nextContextUse = confirmableWorkingRule ? "privateDefault" : row.contextUse;
      const nextExpiresAt = confirmableWorkingRule ? null : row.expiresAt;
      yield* sql`
        UPDATE silan_memory_entries
        SET status = 'active', confirmed = 1, context_use = ${nextContextUse},
          expires_at = ${nextExpiresAt}, revision = ${nextRevision}, updated_at = ${now}
        WHERE position = ${row.position}
      `.pipe(Effect.orDie);
      const updated = entryFromRow({
        ...row,
        status: "active",
        confirmed: 1,
        contextUse: nextContextUse,
        expiresAt: nextExpiresAt,
        revision: nextRevision,
        updatedAt: now,
      });
      yield* upsertFts(row.position, updated);
      return updated;
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const pause = Effect.fn("SilanMemoryStore.pause")(
    function* (
      owner: SilanMemoryOwner,
      input: {
        readonly memoryId: SilanMemoryId;
        readonly expectedRevision: SilanRevision;
        readonly now?: string | undefined;
      },
    ) {
      const row = yield* requireMutableRow(owner, input.memoryId, input.expectedRevision);
      if (row.status !== "active") {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
      }
      const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
      const nextRevision = SilanRevision.make(row.revision + 1);
      yield* sql`
        UPDATE silan_memory_entries
        SET status = 'paused', revision = ${nextRevision}, updated_at = ${now}
        WHERE position = ${row.position}
      `.pipe(Effect.orDie);
      yield* removeFts(row.position);
      return entryFromRow({
        ...row,
        status: "paused",
        revision: nextRevision,
        updatedAt: now,
      });
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const resume = Effect.fn("SilanMemoryStore.resume")(
    function* (
      owner: SilanMemoryOwner,
      input: {
        readonly memoryId: SilanMemoryId;
        readonly expectedRevision: SilanRevision;
        readonly now?: string | undefined;
      },
    ) {
      const row = yield* requireMutableRow(owner, input.memoryId, input.expectedRevision);
      const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
      if (row.status !== "paused" || (row.expiresAt !== null && row.expiresAt <= now)) {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
      }
      const nextRevision = SilanRevision.make(row.revision + 1);
      yield* sql`
        UPDATE silan_memory_entries
        SET status = 'active', revision = ${nextRevision}, updated_at = ${now}
        WHERE position = ${row.position}
      `.pipe(Effect.orDie);
      const updated = entryFromRow({
        ...row,
        status: "active",
        revision: nextRevision,
        updatedAt: now,
      });
      yield* upsertFts(row.position, updated);
      return updated;
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const retract = Effect.fn("SilanMemoryStore.retract")(
    function* (
      owner: SilanMemoryOwner,
      input: {
        readonly memoryId: SilanMemoryId;
        readonly expectedRevision: SilanRevision;
        readonly now?: string | undefined;
      },
    ) {
      const row = yield* requireMutableRow(owner, input.memoryId, input.expectedRevision);
      if (row.status === "retracted") {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
      }
      if (isLivingStatus(row.status)) {
        onPreRemoval?.({ kind: "entry", owner, action: "retract", row });
      }
      const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
      const nextRevision = SilanRevision.make(row.revision + 1);
      yield* sql`
        UPDATE silan_memory_entries
        SET status = 'retracted', pinned = 0, valid_until = ${now}, revision = ${nextRevision}, updated_at = ${now}
        WHERE position = ${row.position}
      `.pipe(Effect.orDie);
      yield* removeFts(row.position);
      return entryFromRow({
        ...row,
        status: "retracted",
        pinned: 0,
        validUntil: now,
        revision: nextRevision,
        updatedAt: now,
      });
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const retractByRuleKey = Effect.fn("SilanMemoryStore.retractByRuleKey")(
    function* (
      owner: SilanMemoryOwner,
      input: {
        readonly scopeKind: SilanMemorySuppressionScopeKind;
        readonly scopeId: string;
        readonly ruleKey: string;
        readonly excludeMemoryId?: SilanMemoryId | undefined;
        readonly now?: string | undefined;
      },
    ) {
      const scopeFilter =
        input.scopeKind === "global"
          ? sql``
          : input.scopeKind === "space"
            ? sql`AND e.space_id = ${input.scopeId}`
            : sql`AND e.scope_kind = 'conversation' AND e.conversation_id = ${input.scopeId}`;
      const rows = yield* sql<EntryRow>`
        SELECT ${columns}
        FROM silan_memory_entries AS e
        WHERE e.environment_id = ${owner.environmentId}
          AND e.owner_scope = ${owner.ownerScope}
          AND e.status IN ('active', 'paused', 'candidate')
          AND coalesce(e.rule_key, 'inference:' || e.inference_category) = ${input.ruleKey}
          ${input.excludeMemoryId === undefined ? sql`` : sql`AND e.memory_id <> ${input.excludeMemoryId}`}
          ${scopeFilter}
        ORDER BY e.position ASC
      `.pipe(Effect.orDie);
      if (rows.length === 0) return [] as ReadonlyArray<SilanMemoryEntry>;
      const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
      const retracted: Array<SilanMemoryEntry> = [];
      for (const row of rows) {
        onPreRemoval?.({ kind: "entry", owner, action: "retract", row });
        const nextRevision = SilanRevision.make(row.revision + 1);
        yield* sql`
          UPDATE silan_memory_entries
          SET status = 'retracted', pinned = 0, valid_until = ${now}, revision = ${nextRevision}, updated_at = ${now}
          WHERE position = ${row.position}
        `.pipe(Effect.orDie);
        yield* removeFts(row.position);
        retracted.push(
          entryFromRow({
            ...row,
            status: "retracted",
            pinned: 0,
            validUntil: now,
            revision: nextRevision,
            updatedAt: now,
          }),
        );
      }
      return retracted as ReadonlyArray<SilanMemoryEntry>;
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const setPinned = Effect.fn("SilanMemoryStore.setPinned")(
    function* (
      owner: SilanMemoryOwner,
      input: {
        readonly memoryId: SilanMemoryId;
        readonly expectedRevision: SilanRevision;
        readonly pinned: boolean;
        readonly now?: string | undefined;
      },
    ) {
      const row = yield* requireMutableRow(owner, input.memoryId, input.expectedRevision);
      if (row.status !== "active") {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
      }
      if (input.pinned && row.pinned === 0) {
        const pinnedCount = yield* countPinnedInBucket(
          owner,
          scopeFromRow(row),
          SilanMemoryId.make(row.id),
        );
        if (pinnedCount >= SILAN_MEMORY_PINNED_LIMIT) {
          return yield* new SilanMemoryStoreError({ reason: "pinnedLimitReached" });
        }
      }
      const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
      const nextRevision = SilanRevision.make(row.revision + 1);
      const pinnedInt = Number(input.pinned);
      yield* sql`
        UPDATE silan_memory_entries
        SET pinned = ${pinnedInt}, revision = ${nextRevision}, updated_at = ${now}
        WHERE position = ${row.position}
      `.pipe(Effect.orDie);
      return entryFromRow({
        ...row,
        pinned: pinnedInt,
        revision: nextRevision,
        updatedAt: now,
      });
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const setScope = Effect.fn("SilanMemoryStore.setScope")(
    function* (
      owner: SilanMemoryOwner,
      input: {
        readonly memoryId: SilanMemoryId;
        readonly expectedRevision: SilanRevision;
        readonly scope: SilanMemoryScope;
        readonly now?: string | undefined;
      },
    ) {
      const row = yield* requireMutableRow(owner, input.memoryId, input.expectedRevision);
      if (row.status !== "active" && row.status !== "paused") {
        return yield* new SilanMemoryStoreError({ reason: "invalidChange" });
      }
      const scopeCols = decomposeScope(
        input.scope,
        row.conversationId === null ? null : SilanConversationId.make(row.conversationId),
      );
      if (row.pinned === 1) {
        const pinnedCount = yield* countPinnedInBucket(
          owner,
          input.scope,
          SilanMemoryId.make(row.id),
        );
        if (pinnedCount >= SILAN_MEMORY_PINNED_LIMIT) {
          return yield* new SilanMemoryStoreError({ reason: "pinnedLimitReached" });
        }
      }
      const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
      const nextRevision = SilanRevision.make(row.revision + 1);
      yield* sql`
        UPDATE silan_memory_entries
        SET
          scope_kind = ${scopeCols.scopeKind},
          space_id = ${scopeCols.spaceId},
          conversation_id = ${scopeCols.conversationId},
          bot_id = ${scopeCols.botId},
          revision = ${nextRevision},
          updated_at = ${now}
        WHERE position = ${row.position}
      `.pipe(Effect.orDie);
      const updated = entryFromRow({
        ...row,
        scopeKind: scopeCols.scopeKind,
        spaceId: scopeCols.spaceId,
        conversationId: scopeCols.conversationId,
        botId: scopeCols.botId,
        revision: nextRevision,
        updatedAt: now,
      });
      yield* upsertFts(row.position, updated);
      return updated;
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const forget = Effect.fn("SilanMemoryStore.forget")(
    function* (
      owner: SilanMemoryOwner,
      input: {
        readonly memoryId: SilanMemoryId;
        readonly expectedRevision?: SilanRevision | undefined;
      },
    ) {
      const row =
        input.expectedRevision !== undefined
          ? yield* requireMutableRow(owner, input.memoryId, input.expectedRevision)
          : yield* loadCurrentRow(owner, input.memoryId);
      if (!row) return yield* new SilanMemoryStoreError({ reason: "notFound" });
      if (isLivingStatus(row.status)) {
        onPreRemoval?.({ kind: "entry", owner, action: "delete", row });
      }
      const lineageId = SilanMemoryId.make(row.lineageId);
      const [pragma] = yield* sql<{ secure_delete: number }>`PRAGMA secure_delete`.pipe(
        Effect.orDie,
      );
      const deletedCount = yield* Effect.acquireUseRelease(
        sql`PRAGMA secure_delete = ON`.pipe(Effect.orDie),
        () => deleteLineageRows(owner, lineageId),
        () =>
          pragma?.secure_delete === 1
            ? Effect.void
            : (pragma?.secure_delete === 2
                ? sql`PRAGMA secure_delete = FAST`
                : sql`PRAGMA secure_delete = OFF`
              ).pipe(Effect.orDie),
      );
      return { lineageId, deletedCount };
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const upsertSuppression = Effect.fn("SilanMemoryStore.upsertSuppression")(function* (
    owner: SilanMemoryOwner,
    input: SilanUpsertSuppressionInput,
  ) {
    const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
    if (input.mode === "block") {
      onPreRemoval?.({
        kind: "blockSuppression",
        owner,
        scopeKind: input.scopeKind,
        scopeId: input.scopeId,
        ruleKey: input.ruleKey,
      });
    }
    yield* sql`
      INSERT INTO silan_memory_suppressions (
        environment_id, owner_scope, scope_kind, scope_id, rule_key,
        mode, evidence_cutoff_sequence, created_at, updated_at
      ) VALUES (
        ${owner.environmentId}, ${owner.ownerScope}, ${input.scopeKind}, ${input.scopeId},
        ${input.ruleKey}, ${input.mode}, ${input.evidenceCutoffSequence}, ${now}, ${now}
      )
      ON CONFLICT DO UPDATE SET
        mode = CASE WHEN mode = 'block' THEN mode ELSE excluded.mode END,
        evidence_cutoff_sequence = max(evidence_cutoff_sequence, excluded.evidence_cutoff_sequence),
        updated_at = excluded.updated_at
    `.pipe(Effect.orDie);
    const [row] = yield* sql<SuppressionRow>`
      SELECT
        environment_id AS environmentId,
        owner_scope AS ownerScope,
        scope_kind AS scopeKind,
        scope_id AS scopeId,
        rule_key AS ruleKey,
        mode,
        evidence_cutoff_sequence AS evidenceCutoffSequence,
        created_at AS createdAt,
        updated_at AS updatedAt
      FROM silan_memory_suppressions
      WHERE ${scoped(owner)}
        AND scope_kind = ${input.scopeKind}
        AND scope_id = ${input.scopeId}
        AND rule_key = ${input.ruleKey}
    `.pipe(Effect.orDie);
    if (!row) return yield* Effect.die("Silan memory suppression upsert returned no row.");
    return decodeSuppression(row);
  });

  const unblockSuppression = Effect.fn("SilanMemoryStore.unblockSuppression")(function* (
    owner: SilanMemoryOwner,
    input: {
      readonly scopeKind: SilanMemorySuppressionScopeKind;
      readonly scopeId: string;
      readonly ruleKey: string;
      readonly evidenceCutoffSequence: number;
      readonly now?: string | undefined;
    },
  ) {
    const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
    const changed = yield* sql`
      UPDATE silan_memory_suppressions
      SET mode = 'ignoreEarlier', evidence_cutoff_sequence = ${input.evidenceCutoffSequence}, updated_at = ${now}
      WHERE ${scoped(owner)}
        AND scope_kind = ${input.scopeKind}
        AND scope_id = ${input.scopeId}
        AND rule_key = ${input.ruleKey}
        AND mode = 'block'
      RETURNING rule_key
    `.pipe(Effect.orDie);
    return changed.length > 0;
  });

  return {
    record,
    revise,
    confirm,
    pause,
    resume,
    retract,
    retractByRuleKey,
    setPinned,
    setScope,
    forget,
    upsertSuppression,
    unblockSuppression,
  };
}
