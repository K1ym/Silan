import {
  DEFAULT_SILAN_MEMORY_CONSOLIDATION_SETTINGS,
  type SilanMemoryConsolidationSettings,
} from "@t3tools/contracts";
import { SilanMemoryId, type SilanConversationId } from "@t3tools/contracts/silan/domain";
import {
  SilanMemoryConsolidationBatchId,
  type SilanMemoryConsolidationBatch,
  type SilanMemoryConsolidationMode,
  type SilanMemoryConsolidationOperation,
  type SilanMemoryConsolidationScope,
  type SilanMemoryConsolidationStatus,
  type SilanMemoryConsolidationTrigger,
  type SilanMemoryEntry,
  type SilanMemoryRestorationId,
  type SilanMemoryRestorationRecord,
} from "@t3tools/contracts/silan/memory";
import {
  SilanMemoryConsolidationError,
  type SilanListConsolidationRunsInput,
  type SilanModelRequest,
  type SilanModelTokenUsage,
} from "@t3tools/contracts/silan/protocol";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as ServerSettings from "../../serverSettings.ts";
import { SilanPrompts } from "../context/SilanPrompts.ts";
import { SilanStore, type SilanOwner } from "../foundation/SilanStore.ts";
import { resolveLightweightReasoningEffort } from "../model/OpenAIResponsesDriver.ts";
import { SilanModelDriver } from "../model/SilanModelDriver.ts";
import { makeMemoryAntiDelete } from "./consolidation/antiDelete.ts";
import {
  batchFromRow,
  buildDeterministicSummary,
  buildLlmSummary,
  decodeDailyUsage,
  encodeOperations,
  encodeSnapshots,
  restorationFromRow,
  serializeRow,
  type BatchRow,
  type ConsolidationSnapshot,
  type IdleConsolidationEligibility,
  type RestorationRow,
  type RunMemoryGuard,
} from "./consolidation/shared.ts";
import { makeConsolidationUndoAndApply } from "./consolidation/undoAndApply.ts";
import {
  compareMemoryRetentionPriority,
  detectDeterministicConflict,
  memoryScopeBucketKey,
  normalizeMemoryBodyForDedupe,
  parseConsolidationDraftJson,
  protectedMemoryReasonForConsolidation,
  validateConsolidationDraft,
} from "./SilanMemoryGuard.ts";
import { SilanMemoryStore } from "./SilanMemoryStore.ts";
import { makeMemoryStoreShared } from "./store/shared.ts";
import {
  entryFromRow,
  formatMemoryScopeLabel,
  type EntryRow,
  type SilanMemoryOwner,
} from "./store/types.ts";

export type { RunMemoryGuard };

const SILAN_CONSOLIDATION_IDLE_DELAY_MS = 10 * 60_000;
const SILAN_CONSOLIDATION_MAX_OUTPUT_TOKENS = 1_024;
const SILAN_CONSOLIDATION_MAX_INPUT_CHARS = 36_000;
const DEFAULT_LIST_LIMIT = 20;
const MAX_LIST_LIMIT = 100;
const encodeUnknownJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const prompts = yield* SilanPrompts;
  const store = yield* SilanStore;
  const model = yield* SilanModelDriver;
  const settingsService = Option.getOrUndefined(
    yield* Effect.serviceOption(ServerSettings.ServerSettingsService),
  );
  const memoryStore = Option.getOrUndefined(yield* Effect.serviceOption(SilanMemoryStore));
  const shared = makeMemoryStoreShared({ sql, random });
  const antiDelete = makeMemoryAntiDelete({ sql, random, store, shared });
  if (memoryStore) {
    yield* Effect.acquireRelease(
      Effect.sync(() => memoryStore.observePreRemovals(antiDelete.handlePreRemovalEvent)),
      (unsubscribe) => Effect.sync(unsubscribe),
    );
  }
  const undoAndApply = makeConsolidationUndoAndApply({ sql, random, store, shared });

  const readConsolidationSettings = Effect.fn("SilanMemoryConsolidator.readSettings")(function* () {
    if (!settingsService) return DEFAULT_SILAN_MEMORY_CONSOLIDATION_SETTINGS;
    return yield* settingsService.getSettings.pipe(
      Effect.map((settings) => settings.silanMemoryConsolidation),
      Effect.orElseSucceed(() => DEFAULT_SILAN_MEMORY_CONSOLIDATION_SETTINGS),
    );
  });

  const nowIsoString = (explicit?: string) =>
    explicit !== undefined
      ? Effect.succeed(explicit)
      : DateTime.now.pipe(Effect.map((now) => DateTime.formatIso(now)));

  const scopeFilterSql = (scope: SilanMemoryConsolidationScope | undefined) => {
    if (!scope) return sql``;
    if (scope.kind === "global") return sql`AND e.scope_kind = 'global'`;
    return sql`AND e.scope_kind IN ('space', 'botInSpace') AND e.space_id = ${scope.spaceId}`;
  };

  // Internal SQL helpers share the caller's span to avoid per-query tracing churn.
  const loadActiveRowsInScope = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    scope?: SilanMemoryConsolidationScope,
  ) {
    return yield* sql<EntryRow>`
      SELECT ${shared.columns}
      FROM silan_memory_entries e
      WHERE e.environment_id = ${owner.environmentId}
        AND e.owner_scope = ${owner.ownerScope}
        AND e.status = 'active'
        ${scopeFilterSql(scope)}
      ORDER BY e.position ASC
    `.pipe(Effect.orDie);
  });

  const upsertWatermark = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    input: {
      readonly conversationId: string;
      readonly lastConsolidatedOrdinal: number;
      readonly now: string;
      readonly ftsSynced?: boolean | undefined;
    },
  ) {
    const ftsAt = input.ftsSynced ? input.now : null;
    yield* sql`
      INSERT INTO silan_memory_consolidation_watermarks (
        environment_id, owner_scope, conversation_id,
        last_consolidated_ordinal, last_consolidated_at, last_fts_sync_at, updated_at
      ) VALUES (
        ${owner.environmentId}, ${owner.ownerScope}, ${input.conversationId},
        ${input.lastConsolidatedOrdinal}, ${input.now}, ${ftsAt}, ${input.now}
      )
      ON CONFLICT (environment_id, owner_scope, conversation_id) DO UPDATE SET
        last_consolidated_ordinal = max(last_consolidated_ordinal, excluded.last_consolidated_ordinal),
        last_consolidated_at = excluded.last_consolidated_at,
        last_fts_sync_at = coalesce(excluded.last_fts_sync_at, last_fts_sync_at),
        updated_at = excluded.updated_at
    `.pipe(Effect.orDie);
  });

  const insertBatchRow = Effect.fnUntraced(function* (input: {
    readonly batchId: SilanMemoryConsolidationBatchId;
    readonly owner: SilanMemoryOwner;
    readonly trigger: SilanMemoryConsolidationTrigger;
    readonly mode: SilanMemoryConsolidationMode;
    readonly status: SilanMemoryConsolidationStatus;
    readonly scope: SilanMemoryConsolidationScope | null;
    readonly conversationId: SilanConversationId | null;
    readonly summary: string;
    readonly operations: ReadonlyArray<SilanMemoryConsolidationOperation>;
    readonly snapshots: ReadonlyArray<ConsolidationSnapshot>;
    readonly model: string | null;
    readonly usageDay: string;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly costUsd: number;
    readonly createdAt: string;
  }) {
    const operationsJson = encodeOperations(input.operations);
    const snapshotsJson = encodeSnapshots(input.snapshots);
    const [inserted] = yield* sql<{ readonly position: number }>`
      INSERT INTO silan_memory_consolidation_batches (
        batch_id, environment_id, owner_scope, trigger, mode, status,
        scope_kind, space_id, conversation_id, summary, operations_json, snapshots_json,
        model, usage_day, input_tokens, output_tokens, cost_usd, created_at, undone_at
      ) VALUES (
        ${input.batchId}, ${input.owner.environmentId}, ${input.owner.ownerScope},
        ${input.trigger}, ${input.mode}, ${input.status},
        ${input.scope?.kind ?? null},
        ${input.scope?.kind === "space" ? input.scope.spaceId : null},
        ${input.conversationId},
        ${input.summary},
        ${operationsJson},
        ${snapshotsJson},
        ${input.model},
        ${input.usageDay},
        ${input.inputTokens},
        ${input.outputTokens},
        ${input.costUsd},
        ${input.createdAt},
        ${null}
      ) RETURNING position
    `.pipe(Effect.orDie);
    if (!inserted) return yield* Effect.die("Consolidation batch insert returned no position.");
    return batchFromRow({
      position: inserted.position,
      batchId: input.batchId,
      environmentId: input.owner.environmentId,
      ownerScope: input.owner.ownerScope,
      trigger: input.trigger,
      mode: input.mode,
      status: input.status,
      scopeKind: input.scope?.kind ?? null,
      spaceId: input.scope?.kind === "space" ? input.scope.spaceId : null,
      conversationId: input.conversationId,
      summary: input.summary,
      operationsJson,
      snapshotsJson,
      model: input.model,
      usageDay: input.usageDay,
      inputTokens: input.inputTokens,
      outputTokens: input.outputTokens,
      costUsd: input.costUsd,
      createdAt: input.createdAt,
      undoneAt: null,
    });
  });

  const syncFtsIndexInTx = Effect.fnUntraced(function* (owner: SilanMemoryOwner) {
    const activeRows = yield* sql<EntryRow>`
      SELECT ${shared.columns}
      FROM silan_memory_entries e
      WHERE e.environment_id = ${owner.environmentId}
        AND e.owner_scope = ${owner.ownerScope}
        AND e.status = 'active'
        AND e.kind <> 'workingRule'
    `.pipe(Effect.orDie);

    const existingFts = yield* sql<{
      readonly rowid: number;
      readonly memoryId: string;
      readonly updatedAt: string;
    }>`
      SELECT rowid, memory_id AS memoryId, updated_at AS updatedAt
      FROM silan_memory_entry_fts
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
    `.pipe(Effect.orDie);

    const ftsByRowId = new Map(existingFts.map((row) => [row.rowid, row]));
    const activeRowIds = new Set<number>();
    let repairedCount = 0;

    for (const row of activeRows) {
      activeRowIds.add(row.position);
      const indexed = ftsByRowId.get(row.position);
      if (!indexed || indexed.memoryId !== row.id || indexed.updatedAt !== row.updatedAt) {
        yield* shared.upsertFts(row.position, entryFromRow(row));
        repairedCount += 1;
      }
    }

    let removedCount = 0;
    for (const indexed of existingFts) {
      if (!activeRowIds.has(indexed.rowid)) {
        yield* shared.removeFts(indexed.rowid);
        removedCount += 1;
      }
    }
    return { repairedCount, removedCount };
  });

  const syncFtsIndex = Effect.fn("SilanMemoryConsolidator.syncFtsIndex")(
    (owner: SilanMemoryOwner) => syncFtsIndexInTx(owner),
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const getDailyBudgetUsage = Effect.fn("SilanMemoryConsolidator.getDailyBudgetUsage")(function* (
    owner: SilanMemoryOwner,
    now?: string,
    overrideSettings?: SilanMemoryConsolidationSettings,
  ) {
    const iso = yield* nowIsoString(now);
    const usageDay = iso.slice(0, 10);
    const config = overrideSettings ?? (yield* readConsolidationSettings());
    const [row] = yield* sql<{
      readonly calls: number;
      readonly tokens: number;
      readonly costUsd: number;
    }>`
      SELECT
        count(*) AS calls,
        coalesce(sum(input_tokens + output_tokens), 0) AS tokens,
        coalesce(sum(cost_usd), 0) AS costUsd
      FROM silan_memory_consolidation_batches
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND mode = 'llm'
        AND usage_day = ${usageDay}
        AND status IN ('applied', 'noop', 'undone', 'failed')
    `.pipe(Effect.orDie);
    const calls = row?.calls ?? 0;
    const tokens = row?.tokens ?? 0;
    const costUsd = Number((row?.costUsd ?? 0).toFixed(6));
    const budgetExceeded =
      calls >= config.dailyMaxCalls ||
      tokens >= config.dailyMaxTokens ||
      costUsd >= config.dailyMaxCostUsd;
    return decodeDailyUsage({
      usageDay,
      calls,
      tokens,
      costUsd,
      maxCalls: config.dailyMaxCalls,
      maxTokens: config.dailyMaxTokens,
      maxCostUsd: config.dailyMaxCostUsd,
      budgetExceeded,
    });
  });

  const runDeterministicPass = Effect.fn("SilanMemoryConsolidator.runDeterministicPass")(
    function* (
      owner: SilanOwner,
      options: {
        readonly trigger: SilanMemoryConsolidationTrigger;
        readonly scope?: SilanMemoryConsolidationScope | undefined;
        readonly conversationId?: SilanConversationId | undefined;
        readonly latestOrdinal?: number | undefined;
        readonly now?: string | undefined;
      },
    ) {
      const now = yield* nowIsoString(options.now);
      const usageDay = now.slice(0, 10);
      if (options.scope?.kind === "space") {
        const exists = yield* shared.spaceExists(owner, options.scope.spaceId);
        if (!exists) {
          return yield* new SilanMemoryConsolidationError({ reason: "spaceNotFound" });
        }
      }

      const batchId = SilanMemoryConsolidationBatchId.make(yield* random.uuidV4());
      const operations: SilanMemoryConsolidationOperation[] = [];
      const snapshots: ConsolidationSnapshot[] = [];

      const activeRows = yield* loadActiveRowsInScope(owner, options.scope);
      const rowById = new Map<string, EntryRow>(activeRows.map((row) => [row.id, row]));
      const touchedIds = new Set<string>();

      // 1. Auto-pause expired active entries.
      for (const row of activeRows) {
        if (row.expiresAt !== null && row.expiresAt <= now) {
          const before = serializeRow(row);
          const nextRevision = row.revision + 1;
          yield* sql`
            UPDATE silan_memory_entries
            SET status = 'paused',
                revision = ${nextRevision},
                consolidation_batch_id = ${batchId},
                updated_at = ${now}
            WHERE position = ${row.position}
          `.pipe(Effect.orDie);
          yield* shared.removeFts(row.position);
          snapshots.push({
            memoryId: row.id,
            before,
            after: serializeRow({
              ...row,
              status: "paused",
              revision: nextRevision,
              consolidationBatchId: batchId,
              updatedAt: now,
            }),
          });
          operations.push({ op: "pauseExpired", memoryId: SilanMemoryId.make(row.id) });
          touchedIds.add(row.id);
        }
      }

      // 2. Deterministic exact/normalized duplicate dedupe within the same scope & kind.
      const remainingActiveEntries = activeRows
        .filter((row) => !touchedIds.has(row.id))
        .map((row) => entryFromRow(row));
      const dedupeGroups = new Map<string, SilanMemoryEntry[]>();
      for (const entry of remainingActiveEntries) {
        const key = `${memoryScopeBucketKey(entry.scope)}\0${entry.kind}\0${entry.ruleKey ?? ""}\0${entry.ruleValue ?? ""}\0${normalizeMemoryBodyForDedupe(entry.body)}`;
        const group = dedupeGroups.get(key) ?? [];
        group.push(entry);
        dedupeGroups.set(key, group);
      }

      for (const group of dedupeGroups.values()) {
        if (group.length < 2) continue;
        const sorted = [...group].toSorted(compareMemoryRetentionPriority);
        const keep = sorted[0]!;
        const supersededIds: SilanMemoryId[] = [];
        for (const dup of sorted.slice(1)) {
          if (protectedMemoryReasonForConsolidation(dup) !== null) continue;
          const dupRow = rowById.get(dup.id);
          if (!dupRow) continue;
          const before = serializeRow(dupRow);
          yield* sql`
            UPDATE silan_memory_entries
            SET status = 'superseded',
                superseded_by = ${keep.id},
                valid_until = ${now},
                pinned = 0,
                consolidation_batch_id = ${batchId},
                updated_at = ${now}
            WHERE position = ${dupRow.position}
          `.pipe(Effect.orDie);
          yield* shared.removeFts(dupRow.position);
          snapshots.push({
            memoryId: dupRow.id,
            before,
            after: serializeRow({
              ...dupRow,
              status: "superseded",
              supersededBy: keep.id,
              validUntil: now,
              pinned: 0,
              consolidationBatchId: batchId,
              updatedAt: now,
            }),
          });
          supersededIds.push(dup.id);
          touchedIds.add(dup.id);
        }
        if (supersededIds.length > 0) {
          operations.push({ op: "dedupe", keepId: keep.id, supersededIds, body: keep.body });
        }
      }

      // 3. Deterministic conflict detection: move conflicting entry to pending review (`candidate`).
      const survivors = remainingActiveEntries
        .filter((entry) => !touchedIds.has(entry.id))
        .toSorted(compareMemoryRetentionPriority);
      for (let i = 0; i < survivors.length; i += 1) {
        const anchor = survivors[i]!;
        if (touchedIds.has(anchor.id)) continue;
        for (let j = i + 1; j < survivors.length; j += 1) {
          const challenger = survivors[j]!;
          if (touchedIds.has(challenger.id)) continue;
          const conflictReason = detectDeterministicConflict(anchor, challenger);
          if (conflictReason === null) continue;
          if (protectedMemoryReasonForConsolidation(challenger) !== null) continue;
          const challengerRow = rowById.get(challenger.id);
          if (!challengerRow) continue;
          const before = serializeRow(challengerRow);
          const nextRevision = challengerRow.revision + 1;
          yield* sql`
            UPDATE silan_memory_entries
            SET status = 'candidate',
                conflict_with_id = ${anchor.id},
                revision = ${nextRevision},
                consolidation_batch_id = ${batchId},
                updated_at = ${now}
            WHERE position = ${challengerRow.position}
          `.pipe(Effect.orDie);
          yield* shared.removeFts(challengerRow.position);
          snapshots.push({
            memoryId: challengerRow.id,
            before,
            after: serializeRow({
              ...challengerRow,
              status: "candidate",
              conflictWithId: anchor.id,
              revision: nextRevision,
              consolidationBatchId: batchId,
              updatedAt: now,
            }),
          });
          operations.push({
            op: "flagConflict",
            memoryId: challenger.id,
            conflictWithId: anchor.id,
            reason: conflictReason,
          });
          touchedIds.add(challenger.id);
        }
      }

      // 4. Local FTS5 index sync.
      const ftsSync = yield* syncFtsIndexInTx(owner);
      if (ftsSync.repairedCount > 0 || ftsSync.removedCount > 0) {
        operations.push({
          op: "syncFts",
          repairedCount: ftsSync.repairedCount,
          removedCount: ftsSync.removedCount,
        });
      }

      const mutatedEntries = snapshots.length > 0;
      const batch =
        mutatedEntries || options.trigger === "manual"
          ? yield* insertBatchRow({
              batchId,
              owner,
              trigger: options.trigger,
              mode: "deterministic",
              status: mutatedEntries ? "applied" : "noop",
              scope: options.scope ?? null,
              conversationId: options.conversationId ?? null,
              summary: buildDeterministicSummary(operations),
              operations,
              snapshots,
              model: null,
              usageDay,
              inputTokens: 0,
              outputTokens: 0,
              costUsd: 0,
              createdAt: now,
            })
          : null;

      yield* upsertWatermark(owner, {
        conversationId: options.conversationId ?? "",
        lastConsolidatedOrdinal: options.latestOrdinal ?? 0,
        now,
        ftsSynced: true,
      });

      const scopeContextEpoch = mutatedEntries
        ? yield* store.advanceEpoch(owner, now)
        : yield* store.readEpoch(owner);

      return { batch, ftsSync, mutatedEntries, scopeContextEpoch };
    },
    (effect) => sql.withTransaction(effect).pipe(Effect.catchTags({ SqlError: Effect.die })),
  );

  const callConsolidationModel = Effect.fn("SilanMemoryConsolidator.callModel")(
    function* (entries: ReadonlyArray<SilanMemoryEntry>) {
      const binding = yield* model.binding;
      const items: Array<Record<string, unknown>> = [];
      let chars = 0;
      for (const entry of entries) {
        const item = {
          id: entry.id,
          scope: formatMemoryScopeLabel(entry.scope),
          ...(entry.scope.kind === "space" || entry.scope.kind === "botInSpace"
            ? { spaceId: entry.scope.spaceId }
            : {}),
          kind: entry.kind,
          summary: entry.summary,
          body: entry.body,
          updatedAt: entry.updatedAt,
        };
        const serialized = encodeUnknownJson(item);
        if (chars + serialized.length > SILAN_CONSOLIDATION_MAX_INPUT_CHARS && items.length > 0) {
          break;
        }
        chars += serialized.length;
        items.push(item);
      }
      const reasoningEffort = resolveLightweightReasoningEffort(
        binding.selection.model,
        binding.reasoningEffort,
      );
      const request: SilanModelRequest = {
        selection: binding.selection,
        messages: [
          prompts.consolidation,
          { role: "user", content: encodeUnknownJson({ memories: items }) },
        ],
        // Reply-only: no tools are exposed during consolidation.
        maxTokens: SILAN_CONSOLIDATION_MAX_OUTPUT_TOKENS,
        ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
      };

      let rawText = "";
      let usage: SilanModelTokenUsage | undefined;
      let sawToolCall = false;
      yield* binding.stream(request).pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => {
            if (event.type === "textDelta") rawText += event.text;
            else if (event.type === "toolCallCompleted" || event.type === "toolCallDelta") {
              sawToolCall = true;
            } else if (event.type === "completed") usage = event.usage;
          }),
        ),
      );

      return {
        model: binding.selection.model,
        rawText,
        sawToolCall,
        inputTokens: usage?.inputTokens ?? 0,
        outputTokens: usage?.outputTokens ?? 0,
        costUsd: usage?.costUsd ?? 0,
      };
    },
    Effect.mapError(() => new SilanMemoryConsolidationError({ reason: "modelUnavailable" })),
  );

  const runLlmConsolidation = Effect.fn("SilanMemoryConsolidator.runLlmConsolidation")(function* (
    owner: SilanOwner,
    options: {
      readonly trigger: SilanMemoryConsolidationTrigger;
      readonly scope?: SilanMemoryConsolidationScope | undefined;
      readonly conversationId?: SilanConversationId | undefined;
      readonly latestOrdinal?: number | undefined;
      readonly now?: string | undefined;
    },
  ) {
    const now = yield* nowIsoString(options.now);
    const usageDay = now.slice(0, 10);
    if (options.scope?.kind === "space") {
      const exists = yield* shared.spaceExists(owner, options.scope.spaceId);
      if (!exists) {
        return yield* new SilanMemoryConsolidationError({ reason: "spaceNotFound" });
      }
    }

    const config = yield* readConsolidationSettings();
    const dailyUsage = yield* getDailyBudgetUsage(owner, now, config);
    if (dailyUsage.budgetExceeded) {
      return yield* new SilanMemoryConsolidationError({ reason: "budgetExceeded" });
    }

    const activeRows = yield* loadActiveRowsInScope(owner, options.scope);
    const allEntries = activeRows.map((row) => entryFromRow(row));
    const eligibleEntries = allEntries.filter(
      (entry) => protectedMemoryReasonForConsolidation(entry) === null,
    );

    if (eligibleEntries.length === 0) {
      const batchId = SilanMemoryConsolidationBatchId.make(yield* random.uuidV4());
      const committed = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const batch = yield* insertBatchRow({
              batchId,
              owner,
              trigger: options.trigger,
              mode: "llm",
              status: "noop",
              scope: options.scope ?? null,
              conversationId: options.conversationId ?? null,
              summary: "No eligible memories to consolidate.",
              operations: [],
              snapshots: [],
              model: null,
              usageDay,
              inputTokens: 0,
              outputTokens: 0,
              costUsd: 0,
              createdAt: now,
            });
            yield* upsertWatermark(owner, {
              conversationId: options.conversationId ?? "",
              lastConsolidatedOrdinal: options.latestOrdinal ?? 0,
              now,
            });
            return { batch, scopeContextEpoch: yield* store.readEpoch(owner) };
          }),
        )
        .pipe(Effect.catchTags({ SqlError: Effect.die }));
      return { batch: committed.batch, dailyUsage, scopeContextEpoch: committed.scopeContextEpoch };
    }

    const expectedRevisions = new Map<SilanMemoryId, number>(
      allEntries.map((entry) => [entry.id, entry.revision]),
    );
    const modelResult = yield* callConsolidationModel(eligibleEntries);
    const batchId = SilanMemoryConsolidationBatchId.make(yield* random.uuidV4());

    const recordRejectedDraft = (detail: string) =>
      sql
        .withTransaction(
          insertBatchRow({
            batchId,
            owner,
            trigger: options.trigger,
            mode: "llm",
            status: "failed",
            scope: options.scope ?? null,
            conversationId: options.conversationId ?? null,
            summary: `Rejected draft: ${detail}`.slice(0, 400),
            operations: [],
            snapshots: [],
            model: modelResult.model,
            usageDay,
            inputTokens: modelResult.inputTokens,
            outputTokens: modelResult.outputTokens,
            costUsd: modelResult.costUsd,
            createdAt: now,
          }),
        )
        .pipe(Effect.catchTags({ SqlError: Effect.die }));

    if (modelResult.sawToolCall) {
      const detail = "Consolidation model attempted to invoke a tool in reply-only mode.";
      yield* recordRejectedDraft(detail);
      return yield* new SilanMemoryConsolidationError({ reason: "invalidDraft", detail });
    }

    const parsed = parseConsolidationDraftJson(modelResult.rawText);
    const validated = parsed.ok
      ? validateConsolidationDraft(parsed.value, allEntries)
      : ({
          valid: false as const,
          issues: [{ code: "invalidJson" as const, message: parsed.message }],
        } as const);

    if (!validated.valid) {
      const detail = validated.issues
        .map((issue) => issue.message)
        .join("; ")
        .slice(0, 360);
      yield* recordRejectedDraft(detail);
      return yield* new SilanMemoryConsolidationError({ reason: "invalidDraft", detail });
    }

    const committed = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const { appliedOps, snapshots } =
            validated.operations.length > 0
              ? yield* undoAndApply.applyValidatedDraftInTx(owner, {
                  batchId,
                  expectedRevisions,
                  operations: validated.operations,
                  now,
                })
              : { appliedOps: [] as SilanMemoryConsolidationOperation[], snapshots: [] };
          const status: SilanMemoryConsolidationStatus = snapshots.length > 0 ? "applied" : "noop";
          const batch = yield* insertBatchRow({
            batchId,
            owner,
            trigger: options.trigger,
            mode: "llm",
            status,
            scope: options.scope ?? null,
            conversationId: options.conversationId ?? null,
            summary: buildLlmSummary(validated.summary, appliedOps),
            operations: appliedOps,
            snapshots,
            model: modelResult.model,
            usageDay,
            inputTokens: modelResult.inputTokens,
            outputTokens: modelResult.outputTokens,
            costUsd: modelResult.costUsd,
            createdAt: now,
          });
          yield* upsertWatermark(owner, {
            conversationId: options.conversationId ?? "",
            lastConsolidatedOrdinal: options.latestOrdinal ?? 0,
            now,
          });
          const scopeContextEpoch =
            snapshots.length > 0
              ? yield* store.advanceEpoch(owner, now)
              : yield* store.readEpoch(owner);
          return { batch, scopeContextEpoch };
        }),
      )
      .pipe(Effect.catchTags({ SqlError: Effect.die }));

    const updatedUsage = yield* getDailyBudgetUsage(owner, now, config);
    return {
      batch: committed.batch,
      dailyUsage: updatedUsage,
      scopeContextEpoch: committed.scopeContextEpoch,
    };
  });

  const runManualConsolidation = Effect.fn("SilanMemoryConsolidator.runManualConsolidation")(
    function* (
      owner: SilanOwner,
      input: {
        readonly scope?: SilanMemoryConsolidationScope | undefined;
        readonly mode?: SilanMemoryConsolidationMode | undefined;
        readonly now?: string | undefined;
      } = {},
    ) {
      const now = yield* nowIsoString(input.now);
      const requestedMode = input.mode ?? "llm";

      if (requestedMode === "llm") {
        const usage = yield* getDailyBudgetUsage(owner, now);
        if (usage.budgetExceeded) {
          return yield* new SilanMemoryConsolidationError({ reason: "budgetExceeded" });
        }
      }

      const deterministic = yield* runDeterministicPass(owner, {
        trigger: "manual",
        scope: input.scope,
        now,
      });

      if (requestedMode === "deterministic") {
        return {
          batch: deterministic.batch!,
          dailyUsage: yield* getDailyBudgetUsage(owner, now),
          scopeContextEpoch: deterministic.scopeContextEpoch,
        };
      }

      const llm = yield* runLlmConsolidation(owner, {
        trigger: "manual",
        scope: input.scope,
        now,
      });

      return {
        batch: llm.batch,
        ...(deterministic.mutatedEntries && deterministic.batch
          ? { deterministicBatch: deterministic.batch }
          : {}),
        dailyUsage: llm.dailyUsage,
        scopeContextEpoch: llm.scopeContextEpoch,
      };
    },
  );

  const checkIdleEligibility = Effect.fn("SilanMemoryConsolidator.checkIdleEligibility")(function* (
    owner: SilanMemoryOwner,
    conversationId: SilanConversationId,
    now?: string,
  ): Effect.fn.Return<IdleConsolidationEligibility> {
    const nowIso = yield* nowIsoString(now);
    const nowMs = Date.parse(nowIso);

    const [msgRow] = yield* sql<{
      readonly latestOrdinal: number | null;
      readonly latestMessageAt: string | null;
    }>`
      SELECT max(ordinal) AS latestOrdinal, max(created_at) AS latestMessageAt
      FROM silan_conversation_messages
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND conversation_id = ${conversationId}
    `.pipe(Effect.orDie);

    const [runRow] = yield* sql<{ readonly latestRunAt: string | null }>`
      SELECT max(created_at) AS latestRunAt
      FROM silan_runs
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND conversation_id = ${conversationId}
    `.pipe(Effect.orDie);

    const lastActivityAt =
      runRow?.latestRunAt &&
      (!msgRow?.latestMessageAt || runRow.latestRunAt > msgRow.latestMessageAt)
        ? runRow.latestRunAt
        : (msgRow?.latestMessageAt ?? runRow?.latestRunAt ?? null);

    if (lastActivityAt !== null) {
      const elapsedMs = nowMs - Date.parse(lastActivityAt);
      if (elapsedMs < SILAN_CONSOLIDATION_IDLE_DELAY_MS) {
        return {
          eligible: false,
          retryAfterMs: Math.max(1, SILAN_CONSOLIDATION_IDLE_DELAY_MS - elapsedMs),
        };
      }
    }

    const latestOrdinal = msgRow?.latestOrdinal ?? 0;
    const [watermark] = yield* sql<{ readonly lastConsolidatedOrdinal: number }>`
      SELECT last_consolidated_ordinal AS lastConsolidatedOrdinal
      FROM silan_memory_consolidation_watermarks
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND conversation_id = ${conversationId}
      LIMIT 1
    `.pipe(Effect.orDie);

    if (watermark && latestOrdinal <= watermark.lastConsolidatedOrdinal) {
      return { eligible: false, retryAfterMs: 0, skip: true };
    }
    return { eligible: true, latestOrdinal };
  });

  const runIdleConsolidation = Effect.fn("SilanMemoryConsolidator.runIdleConsolidation")(function* (
    owner: SilanOwner,
    input: {
      readonly conversationId: SilanConversationId;
      readonly now?: string | undefined;
    },
  ) {
    const now = yield* nowIsoString(input.now);
    const eligibility = yield* checkIdleEligibility(owner, input.conversationId, now);
    if (!eligibility.eligible) {
      return {
        ran: false as const,
        retryAfterMs: eligibility.retryAfterMs,
        skip: eligibility.skip ?? false,
        mutated: false,
      };
    }

    const deterministic = yield* runDeterministicPass(owner, {
      trigger: "idle",
      conversationId: input.conversationId,
      latestOrdinal: eligibility.latestOrdinal,
      now,
    });

    let llmBatch: SilanMemoryConsolidationBatch | null = null;
    let mutated = deterministic.mutatedEntries;
    const config = yield* readConsolidationSettings();
    if (config.llmEnabled) {
      const llmOutcome = yield* runLlmConsolidation(owner, {
        trigger: "idle",
        conversationId: input.conversationId,
        latestOrdinal: eligibility.latestOrdinal,
        now,
      }).pipe(
        Effect.catchTags({
          SilanMemoryConsolidationError: (error) =>
            Effect.logWarning("Silan idle LLM consolidation skipped", {
              reason: error.reason,
              conversationId: input.conversationId,
            }).pipe(Effect.as(null)),
        }),
      );
      if (llmOutcome) {
        llmBatch = llmOutcome.batch;
        if (llmOutcome.batch.status === "applied") mutated = true;
      }
    }

    return { ran: true as const, deterministicBatch: deterministic.batch, llmBatch, mutated };
  });

  const listConsolidationRuns = Effect.fn("SilanMemoryConsolidator.listConsolidationRuns")(
    function* (owner: SilanMemoryOwner, input: SilanListConsolidationRunsInput = {}) {
      const limit = Math.min(Math.max(input.limit ?? DEFAULT_LIST_LIMIT, 1), MAX_LIST_LIMIT);
      const batchRows = yield* sql<BatchRow>`
        SELECT
          position,
          batch_id AS batchId,
          environment_id AS environmentId,
          owner_scope AS ownerScope,
          trigger,
          mode,
          status,
          scope_kind AS scopeKind,
          space_id AS spaceId,
          conversation_id AS conversationId,
          summary,
          operations_json AS operationsJson,
          snapshots_json AS snapshotsJson,
          model,
          usage_day AS usageDay,
          input_tokens AS inputTokens,
          output_tokens AS outputTokens,
          cost_usd AS costUsd,
          created_at AS createdAt,
          undone_at AS undoneAt
        FROM silan_memory_consolidation_batches
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          ${input.before === undefined ? sql`` : sql`AND position < ${input.before}`}
        ORDER BY position DESC
        LIMIT ${limit + 1}
      `.pipe(Effect.orDie);
      const batchPage = batchRows.slice(0, limit);
      const nextCursor = batchRows.length > limit ? (batchPage.at(-1)?.position ?? null) : null;

      let restorations: SilanMemoryRestorationRecord[] = [];
      let restorationsNextCursor: number | null = null;
      if (input.includeRestorations !== false) {
        const restRows = yield* sql<RestorationRow>`
          SELECT
            position,
            restoration_id AS restorationId,
            environment_id AS environmentId,
            owner_scope AS ownerScope,
            conversation_id AS conversationId,
            run_id AS runId,
            memory_id AS memoryId,
            lineage_id AS lineageId,
            restored_revision AS restoredRevision,
            previous_status AS previousStatus,
            attempted_action AS attemptedAction,
            reason,
            memory_summary AS memorySummary,
            memory_body AS memoryBody,
            acknowledged_at AS acknowledgedAt,
            created_at AS createdAt
          FROM silan_memory_restorations
          WHERE environment_id = ${owner.environmentId}
            AND owner_scope = ${owner.ownerScope}
            ${input.restorationsBefore === undefined ? sql`` : sql`AND position < ${input.restorationsBefore}`}
          ORDER BY position DESC
          LIMIT ${limit + 1}
        `.pipe(Effect.orDie);
        const restPage = restRows.slice(0, limit);
        restorations = restPage.map(restorationFromRow);
        restorationsNextCursor =
          restRows.length > limit ? (restPage.at(-1)?.position ?? null) : null;
      }

      return {
        batches: batchPage.map(batchFromRow),
        nextCursor,
        restorations,
        restorationsNextCursor,
        dailyUsage: yield* getDailyBudgetUsage(owner),
      };
    },
  );

  const acknowledgeRestoration = Effect.fn("SilanMemoryConsolidator.acknowledgeRestoration")(
    function* (
      owner: SilanMemoryOwner,
      input: {
        readonly restorationId: SilanMemoryRestorationId;
        readonly now?: string | undefined;
      },
    ) {
      const now = yield* nowIsoString(input.now);
      return yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const [existing] = yield* sql<RestorationRow>`
              SELECT
                position,
                restoration_id AS restorationId,
                environment_id AS environmentId,
                owner_scope AS ownerScope,
                conversation_id AS conversationId,
                run_id AS runId,
                memory_id AS memoryId,
                lineage_id AS lineageId,
                restored_revision AS restoredRevision,
                previous_status AS previousStatus,
                attempted_action AS attemptedAction,
                reason,
                memory_summary AS memorySummary,
                memory_body AS memoryBody,
                acknowledged_at AS acknowledgedAt,
                created_at AS createdAt
              FROM silan_memory_restorations
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND restoration_id = ${input.restorationId}
              LIMIT 1
            `;
            if (!existing) {
              return { acknowledged: false, newlyAcknowledged: false, restoration: null };
            }
            if (existing.acknowledgedAt !== null) {
              return {
                acknowledged: true,
                newlyAcknowledged: false,
                restoration: restorationFromRow(existing),
              };
            }
            yield* sql`
              UPDATE silan_memory_restorations
              SET acknowledged_at = ${now}
              WHERE position = ${existing.position}
            `;
            return {
              acknowledged: true,
              newlyAcknowledged: true,
              restoration: restorationFromRow({ ...existing, acknowledgedAt: now }),
            };
          }),
        )
        .pipe(Effect.catchTags({ SqlError: Effect.die }));
    },
  );

  const hasFtsEntry = Effect.fn("SilanMemoryConsolidator.hasFtsEntry")(function* (
    owner: SilanMemoryOwner,
    memoryId: SilanMemoryId,
  ) {
    const [row] = yield* sql<{ readonly present: number }>`
      SELECT 1 AS present
      FROM silan_memory_entry_fts
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND memory_id = ${memoryId}
      LIMIT 1
    `.pipe(Effect.orDie);
    return row !== undefined;
  });

  return {
    syncFtsIndex,
    getDailyBudgetUsage,
    runDeterministicPass,
    runLlmConsolidation,
    runManualConsolidation,
    checkIdleEligibility,
    runIdleConsolidation,
    undoConsolidationBatch: undoAndApply.undoConsolidationBatch,
    listConsolidationRuns,
    acknowledgeRestoration,
    beginRunMemoryGuard: antiDelete.beginRunMemoryGuard,
    reconcilePostRun: antiDelete.reconcilePostRun,
    recordClientIntentionalRemoval: antiDelete.recordClientIntentionalRemoval,
    hasFtsEntry,
  };
});

export class SilanMemoryConsolidator extends Context.Service<
  SilanMemoryConsolidator,
  Effect.Success<typeof make>
>()("t3/silan/memory/SilanMemoryConsolidator") {}

export const layer = Layer.effect(SilanMemoryConsolidator, make);
