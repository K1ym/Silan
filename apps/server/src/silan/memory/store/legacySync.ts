import {
  SilanMemoryId,
  SilanRevision,
  SilanSpaceId,
  type SilanInferenceCategory,
  type SilanMemory,
  type SilanUnderstanding,
  type SilanUnderstandingId,
} from "@t3tools/contracts/silan/domain";
import {
  deriveSilanMemorySensitivity,
  summarizeSilanMemoryBody,
  type SilanMemoryEntryKind,
  type SilanMemoryEntryReference,
  type SilanMemoryScope,
  type SilanMemoryScopeKind,
  type SilanMemoryStatus,
  type SilanMemorySuppressionMode,
  type SilanMemorySuppressionScopeKind,
} from "@t3tools/contracts/silan/memory";
import * as Effect from "effect/Effect";

import type { SilanMemoryStoreShared } from "./shared.ts";
import {
  decodeEntry,
  entryFromRow,
  normalizeEvidenceQuote,
  type SilanMemoryOwner,
  type SilanMemoryStoreDeps,
  type SilanUpsertSuppressionInput,
} from "./types.ts";

interface SuppressionMutations {
  readonly upsertSuppression: (
    owner: SilanMemoryOwner,
    input: SilanUpsertSuppressionInput,
  ) => Effect.Effect<unknown>;
  readonly unblockSuppression: (
    owner: SilanMemoryOwner,
    input: {
      readonly scopeKind: SilanMemorySuppressionScopeKind;
      readonly scopeId: string;
      readonly ruleKey: string;
      readonly evidenceCutoffSequence: number;
      readonly now?: string | undefined;
    },
  ) => Effect.Effect<boolean>;
}

export function makeMemoryStoreLegacySync(
  { sql }: SilanMemoryStoreDeps,
  shared: SilanMemoryStoreShared,
  suppressions: SuppressionMutations,
) {
  const {
    scoped,
    upsertFts,
    removeFts,
    insertEntryRow,
    loadCurrentRow,
    deleteLineageRows,
    spaceExists,
    readExperienceExcerpt,
  } = shared;

  const syncLegacyMemoryInsert = Effect.fn("SilanMemoryStore.syncLegacyMemoryInsert")(function* (
    entry: SilanMemory,
    lineageId: SilanMemoryId,
    options?: { readonly previousMemoryId?: SilanMemoryId | undefined },
  ) {
    const owner: SilanMemoryOwner = {
      environmentId: entry.environmentId,
      ownerScope: entry.ownerScope,
    };
    const kind: SilanMemoryEntryKind = entry.kind === "practical" ? "fact" : entry.kind;
    const promotesToSpace =
      (entry.reference?.kind === "space" || entry.reference?.kind === "matter") &&
      (yield* spaceExists(owner, entry.reference.id));
    const scope: SilanMemoryScope = promotesToSpace
      ? { kind: "space", spaceId: SilanSpaceId.make(entry.reference!.id) }
      : { kind: "global" };
    const reference: SilanMemoryEntryReference | null = promotesToSpace
      ? null
      : entry.reference === null
        ? null
        : {
            kind: entry.reference.kind,
            id: entry.reference.id,
            revision: entry.reference.revision,
          };
    const evidenceQuote = entry.source
      ? yield* readExperienceExcerpt(
          owner,
          entry.source.experienceId,
          entry.source.experienceRevision,
        )
      : null;
    const unified = decodeEntry({
      id: entry.id,
      lineageId,
      environmentId: entry.environmentId,
      ownerScope: entry.ownerScope,
      revision: entry.revision,
      scope,
      conversationId: entry.conversationId,
      kind,
      origin: entry.origin,
      author:
        entry.authorPrincipalId === "silan"
          ? { kind: "silan" }
          : { kind: "user", principalId: entry.authorPrincipalId },
      status: entry.status,
      sensitivity: deriveSilanMemorySensitivity({ kind, origin: entry.origin }),
      confirmed:
        entry.origin === "userStated" || entry.status === "active" || entry.status === "paused",
      pinned: false,
      summary: summarizeSilanMemoryBody(entry.text),
      body: entry.text,
      source: entry.source
        ? {
            kind: "userMessage",
            id: entry.source.experienceId,
            revision: entry.source.experienceRevision,
          }
        : null,
      evidenceQuote,
      reference,
      validFrom: entry.createdAt,
      validUntil: entry.status === "superseded" ? entry.updatedAt : null,
      expiresAt: null,
      supersededBy: entry.supersededBy,
      conflictWithId: null,
      consolidationBatchId: null,
      hitCount: 0,
      lastUsedAt: null,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
    });
    yield* insertEntryRow(unified);
    if (options?.previousMemoryId !== undefined) {
      const previousRow = yield* loadCurrentRow(owner, options.previousMemoryId);
      if (previousRow) {
        yield* sql`
          UPDATE silan_memory_entries
          SET status = 'superseded', superseded_by = ${entry.id}, valid_until = ${entry.updatedAt}, updated_at = ${entry.updatedAt}, pinned = 0
          WHERE position = ${previousRow.position}
        `.pipe(Effect.orDie);
        if (previousRow.status === "active") yield* removeFts(previousRow.position);
      }
    }
  });

  const syncLegacyMemoryStatus = Effect.fn("SilanMemoryStore.syncLegacyMemoryStatus")(function* (
    owner: SilanMemoryOwner,
    memoryId: SilanMemoryId,
    update: {
      readonly status: "active" | "paused";
      readonly revision: SilanRevision;
      readonly updatedAt: string;
    },
  ) {
    const row = yield* loadCurrentRow(owner, memoryId);
    if (!row) return;
    const confirmed = update.status === "active" ? 1 : row.confirmed;
    yield* sql`
      UPDATE silan_memory_entries
      SET status = ${update.status}, confirmed = ${confirmed}, revision = ${update.revision}, updated_at = ${update.updatedAt}
      WHERE position = ${row.position}
    `.pipe(Effect.orDie);
    const updated = entryFromRow({
      ...row,
      status: update.status,
      confirmed,
      revision: update.revision,
      updatedAt: update.updatedAt,
    });
    yield* upsertFts(row.position, updated);
  });

  const eraseLegacyLineage = Effect.fn("SilanMemoryStore.eraseLegacyLineage")(function* (
    owner: SilanMemoryOwner,
    lineageId: SilanMemoryId,
    extraConversationIds: ReadonlyArray<string> = [],
  ) {
    yield* deleteLineageRows(owner, lineageId, extraConversationIds);
  });

  const syncLegacyUnderstandingInsert = Effect.fn("SilanMemoryStore.syncLegacyUnderstandingInsert")(
    function* (
      entry: SilanUnderstanding,
      options?: {
        readonly evidenceQuote?: string | null | undefined;
        readonly previousUnderstandingId?: SilanUnderstandingId | undefined;
      },
    ) {
      const owner: SilanMemoryOwner = {
        environmentId: entry.environmentId,
        ownerScope: entry.ownerScope,
      };
      const memoryId = SilanMemoryId.make(`u:${entry.id}`);
      const previousRow =
        options?.previousUnderstandingId !== undefined
          ? yield* loadCurrentRow(owner, SilanMemoryId.make(`u:${options.previousUnderstandingId}`))
          : undefined;
      const lineageId = previousRow ? SilanMemoryId.make(previousRow.lineageId) : memoryId;
      const isWorkingRule = entry.ruleKey !== undefined && entry.ruleValue !== undefined;
      const kind: SilanMemoryEntryKind = isWorkingRule ? "workingRule" : "preference";

      const linkedSpaceId =
        entry.spaceId ?? (entry.matterId ? SilanSpaceId.make(entry.matterId) : undefined);
      const linkedSpaceExists =
        linkedSpaceId !== undefined && (yield* spaceExists(owner, linkedSpaceId));

      let scope: SilanMemoryScope;
      let reference: SilanMemoryEntryReference | null = null;
      if (entry.scope === "conversation") {
        const [conv] = yield* sql<{ readonly spaceId: string | null }>`
          SELECT space_id AS spaceId FROM silan_conversations
          WHERE ${scoped(owner)} AND conversation_id = ${entry.conversationId}
          LIMIT 1
        `.pipe(Effect.orDie);
        const convSpaceId =
          linkedSpaceExists && linkedSpaceId
            ? linkedSpaceId
            : conv?.spaceId
              ? SilanSpaceId.make(conv.spaceId)
              : undefined;
        scope = {
          kind: "conversation",
          conversationId: entry.conversationId,
          ...(convSpaceId !== undefined ? { spaceId: convSpaceId } : {}),
        };
        if (!linkedSpaceExists && entry.matterId !== undefined) {
          reference = { kind: "matter", id: entry.matterId, revision: SilanRevision.make(1) };
        } else if (!linkedSpaceExists && entry.spaceId !== undefined) {
          reference = { kind: "space", id: entry.spaceId, revision: SilanRevision.make(1) };
        }
      } else if (linkedSpaceExists && linkedSpaceId !== undefined) {
        scope = { kind: "space", spaceId: linkedSpaceId };
      } else {
        scope = { kind: "global" };
        if (entry.spaceId !== undefined) {
          reference = { kind: "space", id: entry.spaceId, revision: SilanRevision.make(1) };
        } else if (entry.matterId !== undefined) {
          reference = { kind: "matter", id: entry.matterId, revision: SilanRevision.make(1) };
        }
      }

      const quote =
        normalizeEvidenceQuote(options?.evidenceQuote) ??
        (yield* readExperienceExcerpt(
          owner,
          entry.source.experienceId,
          entry.source.experienceRevision,
        ));

      const unified = decodeEntry({
        id: memoryId,
        lineageId,
        environmentId: entry.environmentId,
        ownerScope: entry.ownerScope,
        revision: entry.revision,
        scope,
        conversationId: entry.conversationId,
        kind,
        origin: entry.origin,
        author:
          entry.authorPrincipalId === "silan"
            ? { kind: "silan" }
            : { kind: "user", principalId: entry.authorPrincipalId },
        status: entry.status,
        sensitivity: deriveSilanMemorySensitivity({
          kind,
          origin: entry.origin,
          inferenceCategory: entry.inferenceCategory,
        }),
        confirmed: entry.confirmed,
        pinned: false,
        summary: summarizeSilanMemoryBody(entry.text),
        body: entry.text,
        ...(isWorkingRule && entry.ruleKey !== undefined ? { ruleKey: entry.ruleKey } : {}),
        ...(isWorkingRule && entry.ruleValue !== undefined ? { ruleValue: entry.ruleValue } : {}),
        ...(entry.contextUse !== undefined ? { contextUse: entry.contextUse } : {}),
        ...(entry.inferenceCategory !== undefined
          ? { inferenceCategory: entry.inferenceCategory }
          : {}),
        source: {
          kind: "userMessage",
          id: entry.source.experienceId,
          revision: entry.source.experienceRevision,
        },
        ...(entry.supportingSource
          ? {
              supportingSources: [
                {
                  kind: "userMessage" as const,
                  id: entry.supportingSource.experienceId,
                  revision: entry.supportingSource.experienceRevision,
                },
              ],
            }
          : {}),
        evidenceQuote: quote,
        reference,
        validFrom: entry.createdAt,
        validUntil:
          entry.status === "superseded" || entry.status === "retracted" ? entry.updatedAt : null,
        expiresAt: entry.expiresAt ?? null,
        supersededBy: entry.supersededBy ? SilanMemoryId.make(`u:${entry.supersededBy}`) : null,
        conflictWithId: null,
        consolidationBatchId: null,
        hitCount: 0,
        lastUsedAt: null,
        createdAt: entry.createdAt,
        updatedAt: entry.updatedAt,
      });
      yield* insertEntryRow(unified);
    },
  );

  const syncLegacyUnderstandingSupersede = Effect.fn(
    "SilanMemoryStore.syncLegacyUnderstandingSupersede",
  )(function* (
    owner: SilanMemoryOwner,
    previousUnderstandingId: SilanUnderstandingId,
    nextUnderstandingId: SilanUnderstandingId,
    now: string,
  ) {
    const previousRow = yield* loadCurrentRow(
      owner,
      SilanMemoryId.make(`u:${previousUnderstandingId}`),
    );
    if (!previousRow) return;
    const nextMemoryId = SilanMemoryId.make(`u:${nextUnderstandingId}`);
    yield* sql`
      UPDATE silan_memory_entries
      SET status = 'superseded', superseded_by = ${nextMemoryId}, valid_until = ${now}, updated_at = ${now}, pinned = 0
      WHERE position = ${previousRow.position}
    `.pipe(Effect.orDie);
    if (previousRow.status === "active") yield* removeFts(previousRow.position);
  });

  const syncLegacyUnderstandingStatus = Effect.fn("SilanMemoryStore.syncLegacyUnderstandingStatus")(
    function* (
      owner: SilanMemoryOwner,
      understandingId: SilanUnderstandingId,
      update: {
        readonly status: SilanMemoryStatus;
        readonly revision: SilanRevision;
        readonly updatedAt: string;
        readonly inferenceCategory?: SilanInferenceCategory | null | undefined;
      },
    ) {
      const row = yield* loadCurrentRow(owner, SilanMemoryId.make(`u:${understandingId}`));
      if (!row) return;
      const nextInferenceCategory =
        update.inferenceCategory === undefined ? row.inferenceCategory : update.inferenceCategory;
      const nextSensitivity = deriveSilanMemorySensitivity({
        kind: row.kind,
        origin: row.origin,
        inferenceCategory: nextInferenceCategory,
        sensitivity: row.sensitivity,
      });
      const validUntil = update.status === "retracted" ? update.updatedAt : row.validUntil;
      yield* sql`
        UPDATE silan_memory_entries
        SET
          status = ${update.status},
          revision = ${update.revision},
          inference_category = ${nextInferenceCategory},
          sensitivity = ${nextSensitivity},
          valid_until = ${validUntil},
          updated_at = ${update.updatedAt}
        WHERE position = ${row.position}
      `.pipe(Effect.orDie);
      const updated = entryFromRow({
        ...row,
        status: update.status,
        revision: update.revision,
        inferenceCategory: nextInferenceCategory,
        sensitivity: nextSensitivity,
        validUntil,
        updatedAt: update.updatedAt,
      });
      yield* upsertFts(row.position, updated);
    },
  );

  const syncLegacyUnderstandingSpace = Effect.fn("SilanMemoryStore.syncLegacyUnderstandingSpace")(
    function* (
      owner: SilanMemoryOwner,
      understandingId: SilanUnderstandingId,
      update: {
        readonly spaceId: SilanSpaceId | null;
        readonly revision: SilanRevision;
        readonly updatedAt: string;
      },
    ) {
      const row = yield* loadCurrentRow(owner, SilanMemoryId.make(`u:${understandingId}`));
      if (!row) return;
      const nextScopeKind: SilanMemoryScopeKind =
        row.scopeKind === "conversation"
          ? "conversation"
          : update.spaceId === null
            ? "global"
            : "space";
      yield* sql`
        UPDATE silan_memory_entries
        SET
          scope_kind = ${nextScopeKind},
          space_id = ${update.spaceId},
          reference_kind = NULL,
          reference_id = NULL,
          reference_revision = NULL,
          revision = ${update.revision},
          updated_at = ${update.updatedAt}
        WHERE position = ${row.position}
      `.pipe(Effect.orDie);
      const updated = entryFromRow({
        ...row,
        scopeKind: nextScopeKind,
        spaceId: update.spaceId,
        referenceKind: null,
        referenceId: null,
        referenceRevision: null,
        revision: update.revision,
        updatedAt: update.updatedAt,
      });
      yield* upsertFts(row.position, updated);
    },
  );

  const syncLegacyUnderstandingSuppression = Effect.fn(
    "SilanMemoryStore.syncLegacyUnderstandingSuppression",
  )(function* (
    owner: SilanMemoryOwner,
    update: {
      readonly scopeKind: "owner" | "conversation";
      readonly scopeId: string;
      readonly ruleKey: string;
      readonly mode: SilanMemorySuppressionMode;
      readonly evidenceCutoffSequence: number;
      readonly unblock: boolean;
      readonly now: string;
    },
  ) {
    const scopeKind: SilanMemorySuppressionScopeKind =
      update.scopeKind === "owner" ? "global" : "conversation";
    if (update.unblock) {
      yield* suppressions.unblockSuppression(owner, {
        scopeKind,
        scopeId: update.scopeId,
        ruleKey: update.ruleKey,
        evidenceCutoffSequence: update.evidenceCutoffSequence,
        now: update.now,
      });
      return;
    }
    yield* suppressions.upsertSuppression(owner, {
      scopeKind,
      scopeId: update.scopeId,
      ruleKey: update.ruleKey,
      mode: update.mode,
      evidenceCutoffSequence: update.evidenceCutoffSequence,
      now: update.now,
    });
  });

  return {
    syncLegacyMemoryInsert,
    syncLegacyMemoryStatus,
    eraseLegacyLineage,
    syncLegacyUnderstandingInsert,
    syncLegacyUnderstandingSupersede,
    syncLegacyUnderstandingStatus,
    syncLegacyUnderstandingSpace,
    syncLegacyUnderstandingSuppression,
  };
}
