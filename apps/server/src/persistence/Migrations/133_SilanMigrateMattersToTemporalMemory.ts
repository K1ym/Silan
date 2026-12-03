import {
  SILAN_MEMORY_BODY_MAX_LENGTH,
  SILAN_MEMORY_EVIDENCE_QUOTE_MAX_LENGTH,
  summarizeSilanMemoryBody,
} from "@t3tools/contracts/silan/memory";
import { SILAN_TEMPORAL_NEXT_STEP_MAX_LENGTH } from "@t3tools/contracts/silan/temporal";
import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

import { silanFtsTerms } from "../../silan/foundation/SilanFtsTerms.ts";

interface SpaceMatterRow {
  readonly position: number;
  readonly environment_id: string;
  readonly owner_scope: string;
  readonly space_id: string;
  readonly author_principal_id: string;
  readonly title: string;
  readonly goal: string;
  readonly progress_summary: string | null;
  readonly blocker: string | null;
  readonly next_step: string | null;
  readonly origin: "userStated" | "silanInferred";
  readonly status: "candidate" | "active" | "paused" | "completed" | "abandoned";
  readonly adopted: number;
  readonly origin_conversation_id: string | null;
  readonly origin_experience_id: string;
  readonly origin_experience_revision: number;
  readonly created_at: string;
  readonly updated_at: string;
  readonly migrated_to_memory_id: string | null;
}

const ownerKey = (environmentId: string, ownerScope: string, id: string) =>
  `${environmentId}\0${ownerScope}\0${id}`;

const experienceKey = (
  environmentId: string,
  ownerScope: string,
  experienceId: string,
  revision: number,
) => `${environmentId}\0${ownerScope}\0${experienceId}\0${revision}`;

function truncateText(value: string | null, maxLength: number): string | null {
  if (value === null) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length <= maxLength) return trimmed;
  return summarizeSilanMemoryBody(trimmed, maxLength);
}

function buildMigratedBody(title: string, goal: string): string {
  const cleanTitle = title.trim();
  const cleanGoal = goal.trim();
  const combined =
    cleanGoal.length === 0 || cleanGoal === cleanTitle ? cleanTitle : `${cleanTitle}：${cleanGoal}`;
  return combined.length <= SILAN_MEMORY_BODY_MAX_LENGTH
    ? combined
    : summarizeSilanMemoryBody(combined, SILAN_MEMORY_BODY_MAX_LENGTH);
}

function mapTimeStatus(
  status: SpaceMatterRow["status"],
): "todo" | "in_progress" | "done" | "cancelled" {
  switch (status) {
    case "active":
      return "in_progress";
    case "paused":
    case "candidate":
      return "todo";
    case "completed":
      return "done";
    case "abandoned":
      return "cancelled";
  }
}

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Idempotently add migrated_to_memory_id reversible anchor on silan_spaces.
  const spaceCols = yield* sql<{ readonly name: string }>`PRAGMA table_info(silan_spaces)`;
  if (!spaceCols.some((col) => col.name === "migrated_to_memory_id")) {
    yield* sql`ALTER TABLE silan_spaces ADD COLUMN migrated_to_memory_id TEXT`;
  }

  const candidateSpaces = yield* sql<SpaceMatterRow>`
    SELECT
      position, environment_id, owner_scope, space_id, author_principal_id,
      title, goal, progress_summary, blocker, next_step,
      origin, status, adopted,
      origin_conversation_id, origin_experience_id, origin_experience_revision,
      created_at, updated_at, migrated_to_memory_id
    FROM silan_spaces
    WHERE origin_experience_id IS NOT NULL
    ORDER BY position ASC
  `;

  // Load counts and relationships needed to classify Types 1-5 deterministically.
  const allSpaceRows = yield* sql<{
    readonly environment_id: string;
    readonly owner_scope: string;
    readonly space_id: string;
    readonly status: string;
    readonly adopted: number;
    readonly origin_experience_id: string | null;
  }>`
    SELECT environment_id, owner_scope, space_id, status, adopted, origin_experience_id
    FROM silan_spaces
  `;

  const mountCountRows = yield* sql<{
    readonly environment_id: string;
    readonly owner_scope: string;
    readonly space_id: string;
    readonly count: number;
  }>`
    SELECT environment_id, owner_scope, space_id, COUNT(*) AS count
    FROM silan_space_mounts
    GROUP BY environment_id, owner_scope, space_id
  `;
  const mountCounts = new Map(
    mountCountRows.map((row) => [
      ownerKey(row.environment_id, row.owner_scope, row.space_id),
      row.count,
    ]),
  );

  const noteCountRows = yield* sql<{
    readonly environment_id: string;
    readonly owner_scope: string;
    readonly space_id: string;
    readonly count: number;
  }>`
    SELECT environment_id, owner_scope, space_id, COUNT(*) AS count
    FROM silan_work_objects
    WHERE space_id IS NOT NULL AND kind = 'note' AND lifecycle <> 'trashed'
    GROUP BY environment_id, owner_scope, space_id
  `;
  const noteCounts = new Map(
    noteCountRows.map((row) => [
      ownerKey(row.environment_id, row.owner_scope, row.space_id),
      row.count,
    ]),
  );

  const convCountRows = yield* sql<{
    readonly environment_id: string;
    readonly owner_scope: string;
    readonly space_id: string;
    readonly count: number;
  }>`
    SELECT environment_id, owner_scope, space_id, COUNT(*) AS count
    FROM silan_conversations
    WHERE space_id IS NOT NULL
    GROUP BY environment_id, owner_scope, space_id
  `;
  const convCounts = new Map(
    convCountRows.map((row) => [
      ownerKey(row.environment_id, row.owner_scope, row.space_id),
      row.count,
    ]),
  );

  const convSpaceRows = yield* sql<{
    readonly environment_id: string;
    readonly owner_scope: string;
    readonly conversation_id: string;
    readonly space_id: string;
  }>`
    SELECT environment_id, owner_scope, conversation_id, space_id
    FROM silan_conversations
    WHERE space_id IS NOT NULL
  `;
  const conversationSpaces = new Map(
    convSpaceRows.map((row) => [
      ownerKey(row.environment_id, row.owner_scope, row.conversation_id),
      row.space_id,
    ]),
  );

  const expRows = yield* sql<{
    readonly environment_id: string;
    readonly owner_scope: string;
    readonly experience_id: string;
    readonly revision: number;
    readonly content: string;
  }>`
    SELECT environment_id, owner_scope, experience_id, revision, content
    FROM silan_experiences
  `;
  const experienceContents = new Map(
    expRows.map((row) => [
      experienceKey(row.environment_id, row.owner_scope, row.experience_id, row.revision),
      row.content,
    ]),
  );

  // Determine which spaces remain first-class (non-matter spaces + Type 1 substantive spaces).
  const retainedSpaces = new Set<string>();
  for (const row of allSpaceRows) {
    if (row.origin_experience_id === null && row.status !== "abandoned") {
      retainedSpaces.add(ownerKey(row.environment_id, row.owner_scope, row.space_id));
    }
  }
  const isType1 = (row: SpaceMatterRow): boolean => {
    if (row.adopted !== 1 || row.status === "abandoned") return false;
    const key = ownerKey(row.environment_id, row.owner_scope, row.space_id);
    const mounts = mountCounts.get(key) ?? 0;
    const notes = noteCounts.get(key) ?? 0;
    const convs = convCounts.get(key) ?? 0;
    const hasProgressOrBlocker =
      (row.progress_summary !== null && row.progress_summary.trim().length > 0) ||
      (row.blocker !== null && row.blocker.trim().length > 0);
    return mounts > 0 || notes > 0 || convs >= 2 || hasProgressOrBlocker;
  };
  for (const row of candidateSpaces) {
    if (isType1(row)) {
      retainedSpaces.add(ownerKey(row.environment_id, row.owner_scope, row.space_id));
    }
  }

  interface MigrationPlan {
    readonly row: SpaceMatterRow;
    readonly memoryId: string;
    readonly category: "type2" | "type3" | "type4a" | "type4b";
    readonly scopeKind: "global" | "space";
    readonly targetSpaceId: string | null;
    readonly entryStatus: "active" | "candidate";
    readonly confirmed: number;
  }

  const plans: MigrationPlan[] = [];
  const spaceFate = new Map<
    string,
    { readonly scopeKind: "global" | "space"; readonly spaceId: string | null }
  >();

  for (const row of candidateSpaces) {
    const key = ownerKey(row.environment_id, row.owner_scope, row.space_id);
    // Type 5: already abandoned (and not previously migrated by us) -> keep silently in archive.
    if (row.status === "abandoned" && row.migrated_to_memory_id === null) {
      continue;
    }
    // Type 1: substantive space -> keep untouched.
    if (isType1(row)) {
      spaceFate.set(key, { scopeKind: "space", spaceId: row.space_id });
      continue;
    }
    const originSpace =
      row.origin_conversation_id !== null
        ? (conversationSpaces.get(
            ownerKey(row.environment_id, row.owner_scope, row.origin_conversation_id),
          ) ?? null)
        : null;
    const validTargetSpace =
      originSpace !== null &&
      originSpace !== row.space_id &&
      retainedSpaces.has(ownerKey(row.environment_id, row.owner_scope, originSpace))
        ? originSpace
        : null;

    const memoryId = row.migrated_to_memory_id ?? `m:${row.space_id}`;

    if (row.adopted === 0 || row.status === "candidate") {
      // Type 4: unadopted candidate -> candidate temporal memory (4a in target space, 4b global).
      const scopeKind = validTargetSpace !== null ? "space" : "global";
      plans.push({
        row,
        memoryId,
        category: validTargetSpace !== null ? "type4a" : "type4b",
        scopeKind,
        targetSpaceId: validTargetSpace,
        entryStatus: "candidate",
        confirmed: 0,
      });
      spaceFate.set(key, { scopeKind, spaceId: validTargetSpace });
    } else if (validTargetSpace !== null) {
      // Type 2: adopted lightweight shell whose origin conversation belongs to retained Space S2.
      plans.push({
        row,
        memoryId,
        category: "type2",
        scopeKind: "space",
        targetSpaceId: validTargetSpace,
        entryStatus: "active",
        confirmed: 1,
      });
      spaceFate.set(key, { scopeKind: "space", spaceId: validTargetSpace });
    } else {
      // Type 3: adopted standalone lightweight item -> global temporal memory.
      plans.push({
        row,
        memoryId,
        category: "type3",
        scopeKind: "global",
        targetSpaceId: null,
        entryStatus: "active",
        confirmed: 1,
      });
      spaceFate.set(key, { scopeKind: "global", spaceId: null });
    }
  }

  const refreshMemoryFts = Effect.fn("Migration133.refreshMemoryFts")(function* (
    position: number,
    entry: {
      readonly environmentId: string;
      readonly ownerScope: string;
      readonly memoryId: string;
      readonly scopeKind: string;
      readonly spaceId: string | null;
      readonly conversationId: string | null;
      readonly botId: string | null;
      readonly kind: string;
      readonly origin: string;
      readonly sensitivity: string;
      readonly summary: string;
      readonly body: string;
      readonly updatedAt: string;
      readonly status: string;
    },
  ) {
    yield* sql`DELETE FROM silan_memory_entry_fts WHERE rowid = ${position}`;
    if (entry.status !== "active" || entry.kind === "workingRule") return;
    yield* sql`
      INSERT INTO silan_memory_entry_fts (
        rowid, tokens, summary_tokens, environment_id, owner_scope, memory_id,
        scope_kind, space_id, conversation_id, bot_id, kind, origin, sensitivity, updated_at
      ) VALUES (
        ${position},
        ${silanFtsTerms(entry.body).join(" ")},
        ${silanFtsTerms(entry.summary).join(" ")},
        ${entry.environmentId},
        ${entry.ownerScope},
        ${entry.memoryId},
        ${entry.scopeKind},
        ${entry.spaceId},
        ${entry.conversationId},
        ${entry.botId},
        ${entry.kind},
        ${entry.origin},
        ${entry.sensitivity},
        ${entry.updatedAt}
      )
    `;
  });

  for (const plan of plans) {
    const { row, memoryId, scopeKind, targetSpaceId, entryStatus, confirmed } = plan;
    const summary = summarizeSilanMemoryBody(row.title);
    const body = buildMigratedBody(row.title, row.goal);
    const authorKind = row.author_principal_id === "silan" ? "silan" : "user";
    const authorId = authorKind === "user" ? row.author_principal_id : null;
    const rawExperience = experienceContents.get(
      experienceKey(
        row.environment_id,
        row.owner_scope,
        row.origin_experience_id,
        row.origin_experience_revision,
      ),
    );
    const evidenceQuote =
      rawExperience !== undefined
        ? truncateText(rawExperience, Math.min(240, SILAN_MEMORY_EVIDENCE_QUOTE_MAX_LENGTH))
        : null;
    const timeStatus = mapTimeStatus(row.status);
    const nextStep = truncateText(row.next_step, SILAN_TEMPORAL_NEXT_STEP_MAX_LENGTH);
    const completedAt = timeStatus === "done" ? row.updated_at : null;

    const [existingEntry] = yield* sql<{ readonly position: number }>`
      SELECT position FROM silan_memory_entries
      WHERE environment_id = ${row.environment_id}
        AND owner_scope = ${row.owner_scope}
        AND memory_id = ${memoryId}
      LIMIT 1
    `;

    if (!existingEntry) {
      const [inserted] = yield* sql<{ readonly position: number }>`
        INSERT INTO silan_memory_entries (
          environment_id, owner_scope, memory_id, lineage_id, revision,
          scope_kind, space_id, conversation_id, bot_id,
          kind, origin, author_kind, author_id, author_thread_id,
          status, sensitivity, confirmed, pinned,
          summary, body, tags_json, rule_key, rule_value, context_use, inference_category,
          source_kind, source_id, source_revision, supporting_source_json, evidence_quote,
          reference_kind, reference_id, reference_revision,
          valid_from, valid_until, expires_at, superseded_by,
          conflict_with_id, consolidation_batch_id, hit_count, last_used_at,
          created_at, updated_at
        ) VALUES (
          ${row.environment_id}, ${row.owner_scope}, ${memoryId}, ${memoryId}, ${1},
          ${scopeKind}, ${targetSpaceId}, ${row.origin_conversation_id}, ${null},
          ${"fact"}, ${row.origin}, ${authorKind}, ${authorId}, ${null},
          ${entryStatus}, ${"standard"}, ${confirmed}, ${0},
          ${summary}, ${body}, ${null}, ${null}, ${null}, ${null}, ${null},
          ${"userMessage"}, ${row.origin_experience_id}, ${row.origin_experience_revision},
          ${null}, ${evidenceQuote},
          ${null}, ${null}, ${null},
          ${row.created_at}, ${null}, ${null}, ${null},
          ${null}, ${null}, ${0}, ${null},
          ${row.created_at}, ${row.updated_at}
        ) RETURNING position
      `;
      if (inserted && entryStatus === "active") {
        yield* refreshMemoryFts(inserted.position, {
          environmentId: row.environment_id,
          ownerScope: row.owner_scope,
          memoryId,
          scopeKind,
          spaceId: targetSpaceId,
          conversationId: row.origin_conversation_id,
          botId: null,
          kind: "fact",
          origin: row.origin,
          sensitivity: "standard",
          summary,
          body,
          updatedAt: row.updated_at,
          status: entryStatus,
        });
      }
    }

    yield* sql`
      INSERT OR IGNORE INTO silan_memory_temporal (
        environment_id, owner_scope, lineage_id, time_status,
        start_at, end_at, due_at, all_day, timezone,
        fuzzy_when, recurrence_json, next_step,
        remind_at, snoozed_until, next_remind_at, reminder_state, last_fired_at,
        completed_at, occurrence_index, prev_snapshot_json, migrated_from_space_id,
        sort_at, updated_at
      ) VALUES (
        ${row.environment_id}, ${row.owner_scope}, ${memoryId}, ${timeStatus},
        ${null}, ${null}, ${null}, ${0}, ${"UTC"},
        ${null}, ${null}, ${nextStep},
        ${null}, ${null}, ${null}, ${"none"}, ${null},
        ${completedAt}, ${0}, ${null}, ${row.space_id},
        ${null}, ${row.updated_at}
      )
    `;

    // Unbind conversations still attached to a retired lightweight shell (Type 3 / Type 4).
    if (plan.category === "type3" || plan.category === "type4b") {
      yield* sql`
        UPDATE silan_conversations
        SET space_id = NULL
        WHERE environment_id = ${row.environment_id}
          AND owner_scope = ${row.owner_scope}
          AND space_id = ${row.space_id}
      `;
    } else if (plan.category === "type2" || plan.category === "type4a") {
      yield* sql`
        UPDATE silan_conversations
        SET space_id = ${targetSpaceId}
        WHERE environment_id = ${row.environment_id}
          AND owner_scope = ${row.owner_scope}
          AND space_id = ${row.space_id}
      `;
    }

    // Re-home any subsidiary memories previously scoped to the retired shell space.
    const subsidiaryMemories = yield* sql<{
      readonly position: number;
      readonly memory_id: string;
      readonly scope_kind: string;
      readonly conversation_id: string | null;
      readonly bot_id: string | null;
      readonly kind: string;
      readonly origin: string;
      readonly sensitivity: string;
      readonly summary: string;
      readonly body: string;
      readonly status: string;
      readonly updated_at: string;
    }>`
      SELECT
        position, memory_id, scope_kind, conversation_id, bot_id,
        kind, origin, sensitivity, summary, body, status, updated_at
      FROM silan_memory_entries
      WHERE environment_id = ${row.environment_id}
        AND owner_scope = ${row.owner_scope}
        AND space_id = ${row.space_id}
    `;
    for (const mem of subsidiaryMemories) {
      const nextScopeKind =
        mem.scope_kind === "space"
          ? targetSpaceId !== null
            ? "space"
            : "global"
          : mem.scope_kind === "botInSpace"
            ? targetSpaceId !== null
              ? "botInSpace"
              : "bot"
            : mem.scope_kind;
      yield* sql`
        UPDATE silan_memory_entries
        SET scope_kind = ${nextScopeKind}, space_id = ${targetSpaceId}
        WHERE position = ${mem.position}
      `;
      yield* refreshMemoryFts(mem.position, {
        environmentId: row.environment_id,
        ownerScope: row.owner_scope,
        memoryId: mem.memory_id,
        scopeKind: nextScopeKind,
        spaceId: targetSpaceId,
        conversationId: mem.conversation_id,
        botId: mem.bot_id,
        kind: mem.kind,
        origin: mem.origin,
        sensitivity: mem.sensitivity,
        summary: mem.summary,
        body: mem.body,
        updatedAt: mem.updated_at,
        status: mem.status,
      });
    }

    // Mark original shell silan_spaces row as abandoned with reversible pointer and drop from space FTS.
    yield* sql`
      UPDATE silan_spaces
      SET status = 'abandoned', migrated_to_memory_id = ${memoryId}
      WHERE position = ${row.position}
    `;
    yield* sql`DELETE FROM silan_space_fts WHERE rowid = ${row.position}`;
    yield* sql`
      DELETE FROM silan_space_recall_links
      WHERE environment_id = ${row.environment_id}
        AND owner_scope = ${row.owner_scope}
        AND space_id = ${row.space_id}
    `;
  }

  // Rewrite any remaining reference_kind = 'matter' rows per concept §5.2.
  const residualMatterRefs = yield* sql<{
    readonly position: number;
    readonly environment_id: string;
    readonly owner_scope: string;
    readonly memory_id: string;
    readonly scope_kind: string;
    readonly space_id: string | null;
    readonly conversation_id: string | null;
    readonly bot_id: string | null;
    readonly kind: string;
    readonly origin: string;
    readonly sensitivity: string;
    readonly summary: string;
    readonly body: string;
    readonly status: string;
    readonly updated_at: string;
    readonly reference_id: string | null;
  }>`
    SELECT
      position, environment_id, owner_scope, memory_id, scope_kind, space_id,
      conversation_id, bot_id, kind, origin, sensitivity, summary, body,
      status, updated_at, reference_id
    FROM silan_memory_entries
    WHERE reference_kind = 'matter'
  `;

  for (const mem of residualMatterRefs) {
    const refKey =
      mem.reference_id !== null
        ? ownerKey(mem.environment_id, mem.owner_scope, mem.reference_id)
        : null;
    const fate = refKey !== null ? spaceFate.get(refKey) : undefined;
    const nextSpaceId = fate !== undefined ? fate.spaceId : mem.space_id;
    const nextScopeKind =
      mem.scope_kind === "global" && fate?.scopeKind === "space" && fate.spaceId !== null
        ? "space"
        : mem.scope_kind === "space" && nextSpaceId === null
          ? "global"
          : mem.scope_kind;

    yield* sql`
      UPDATE silan_memory_entries
      SET
        scope_kind = ${nextScopeKind},
        space_id = ${nextSpaceId},
        reference_kind = NULL,
        reference_id = NULL,
        reference_revision = NULL
      WHERE position = ${mem.position}
    `;
    yield* refreshMemoryFts(mem.position, {
      environmentId: mem.environment_id,
      ownerScope: mem.owner_scope,
      memoryId: mem.memory_id,
      scopeKind: nextScopeKind,
      spaceId: nextSpaceId,
      conversationId: mem.conversation_id,
      botId: mem.bot_id,
      kind: mem.kind,
      origin: mem.origin,
      sensitivity: mem.sensitivity,
      summary: mem.summary,
      body: mem.body,
      updatedAt: mem.updated_at,
      status: mem.status,
    });
  }

  // Fail-closed guard: every planned migration row must have both entry + temporal + space anchor,
  // and zero residual reference_kind = 'matter' rows may remain.
  for (const plan of plans) {
    const [entryCheck] = yield* sql<{ readonly present: number }>`
      SELECT 1 AS present FROM silan_memory_entries
      WHERE environment_id = ${plan.row.environment_id}
        AND owner_scope = ${plan.row.owner_scope}
        AND memory_id = ${plan.memoryId}
      LIMIT 1
    `;
    const [temporalCheck] = yield* sql<{ readonly present: number }>`
      SELECT 1 AS present FROM silan_memory_temporal
      WHERE environment_id = ${plan.row.environment_id}
        AND owner_scope = ${plan.row.owner_scope}
        AND lineage_id = ${plan.memoryId}
        AND migrated_from_space_id = ${plan.row.space_id}
      LIMIT 1
    `;
    const [spaceCheck] = yield* sql<{ readonly present: number }>`
      SELECT 1 AS present FROM silan_spaces
      WHERE position = ${plan.row.position}
        AND status = 'abandoned'
        AND migrated_to_memory_id = ${plan.memoryId}
      LIMIT 1
    `;
    if (!entryCheck || !temporalCheck || !spaceCheck) {
      return yield* new Migrator.MigrationError({
        kind: "BadState",
        message: `Refusing to complete matters migration: space ${plan.row.space_id} (${plan.category}) did not reach a consistent migrated state.`,
      });
    }
  }

  const [remainingMatterRefs] = yield* sql<{ readonly count: number }>`
    SELECT COUNT(*) AS count
    FROM silan_memory_entries
    WHERE reference_kind = 'matter'
  `;
  if ((remainingMatterRefs?.count ?? 0) > 0) {
    return yield* new Migrator.MigrationError({
      kind: "BadState",
      message: `Refusing to complete matters migration: ${remainingMatterRefs?.count} memory entries still have reference_kind = 'matter'.`,
    });
  }

  // Legacy silan_matters* tables were already dropped in Migration 119; drop any stray copies only after the guard passes.
  yield* sql`DROP TABLE IF EXISTS silan_matter_recall_links`;
  yield* sql`DROP TABLE IF EXISTS silan_matter_fts`;
  yield* sql`DROP TABLE IF EXISTS silan_matters`;
});
