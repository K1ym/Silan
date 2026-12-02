import {
  SILAN_MEMORY_EVIDENCE_QUOTE_MAX_LENGTH,
  deriveSilanMemorySensitivity,
  summarizeSilanMemoryBody,
  type SilanMemoryEntryKind,
  type SilanMemoryEntryOrigin,
} from "@t3tools/contracts/silan/memory";
import type { SilanInferenceCategory } from "@t3tools/contracts/silan/domain";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

import { silanFtsTerms } from "../../silan/foundation/SilanFtsTerms.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

interface LegacyMemoryRow {
  readonly environment_id: string;
  readonly owner_scope: string;
  readonly memory_id: string;
  readonly lineage_id: string;
  readonly conversation_id: string | null;
  readonly author_principal_id: string;
  readonly revision: number;
  readonly text: string;
  readonly kind: "practical" | "commemorative" | "witness";
  readonly origin: "userStated" | "silanInferred";
  readonly status: "active" | "candidate" | "paused" | "superseded";
  readonly experience_id: string | null;
  readonly experience_revision: number | null;
  readonly reference_kind: "space" | "matter" | "object" | null;
  readonly reference_id: string | null;
  readonly reference_revision: number | null;
  readonly superseded_by: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface LegacyUnderstandingRow {
  readonly position: number;
  readonly environment_id: string;
  readonly owner_scope: string;
  readonly understanding_id: string;
  readonly conversation_id: string;
  readonly author_principal_id: string;
  readonly revision: number;
  readonly text: string;
  readonly scope: "conversation" | "owner";
  readonly origin: "userStated" | "silanInferred" | "thirdPartyClaim";
  readonly status: "active" | "candidate" | "superseded" | "retracted" | "paused";
  readonly confirmed: number;
  readonly experience_id: string;
  readonly experience_revision: number;
  readonly superseded_by: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly space_id: string | null;
  readonly matter_id: string | null;
  readonly rule_key: string | null;
  readonly rule_value: string | null;
  readonly inference_category: SilanInferenceCategory | null;
  readonly expires_at: string | null;
  readonly supporting_experience_id: string | null;
  readonly supporting_experience_revision: number | null;
  readonly evidence_quote: string | null;
  readonly context_use: "onRequest" | "privateDefault";
}

const ownerKey = (environmentId: string, ownerScope: string, id: string) =>
  `${environmentId}\0${ownerScope}\0${id}`;

const experienceKey = (
  environmentId: string,
  ownerScope: string,
  experienceId: string,
  revision: number,
) => `${environmentId}\0${ownerScope}\0${experienceId}\0${revision}`;

function truncateQuote(value: string, maxLength: number): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length <= maxLength) return trimmed;
  return summarizeSilanMemoryBody(trimmed, maxLength);
}

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const existingTableRows = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name IN (
      'silan_memories',
      'silan_understandings',
      'silan_understanding_suppressions',
      'silan_fork_understandings'
    )
  `;
  const existingTables = new Set(existingTableRows.map((row) => row.name));

  const missingMemories: ReadonlyArray<LegacyMemoryRow> = existingTables.has("silan_memories")
    ? yield* sql<LegacyMemoryRow>`
        SELECT
          m.environment_id, m.owner_scope, m.memory_id, m.lineage_id, m.conversation_id,
          m.author_principal_id, m.revision, m.text, m.kind, m.origin, m.status,
          m.experience_id, m.experience_revision, m.reference_kind, m.reference_id,
          m.reference_revision, m.superseded_by, m.created_at, m.updated_at
        FROM silan_memories m
        WHERE NOT EXISTS (
          SELECT 1 FROM silan_memory_entries e
          WHERE e.environment_id = m.environment_id
            AND e.owner_scope = m.owner_scope
            AND e.memory_id = m.memory_id
        )
        ORDER BY m.position ASC
      `
    : [];

  const missingUnderstandings: ReadonlyArray<LegacyUnderstandingRow> = existingTables.has(
    "silan_understandings",
  )
    ? yield* sql<LegacyUnderstandingRow>`
        SELECT
          u.position, u.environment_id, u.owner_scope, u.understanding_id, u.conversation_id,
          u.author_principal_id, u.revision, u.text, u.scope, u.origin, u.status, u.confirmed,
          u.experience_id, u.experience_revision, u.superseded_by, u.created_at, u.updated_at,
          u.space_id, u.matter_id, u.rule_key, u.rule_value, u.inference_category, u.expires_at,
          u.supporting_experience_id, u.supporting_experience_revision, u.evidence_quote,
          u.context_use
        FROM silan_understandings u
        WHERE NOT EXISTS (
          SELECT 1 FROM silan_memory_entries e
          WHERE e.environment_id = u.environment_id
            AND e.owner_scope = u.owner_scope
            AND e.memory_id = 'u:' || u.understanding_id
        )
        ORDER BY u.position ASC
      `
    : [];

  if (missingMemories.length > 0 || missingUnderstandings.length > 0) {
    const spaceRows = yield* sql<{
      readonly environment_id: string;
      readonly owner_scope: string;
      readonly space_id: string;
    }>`SELECT environment_id, owner_scope, space_id FROM silan_spaces`;
    const existingSpaces = new Set(
      spaceRows.map((row) => ownerKey(row.environment_id, row.owner_scope, row.space_id)),
    );

    const conversationSpaceRows = yield* sql<{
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
      conversationSpaceRows.map((row) => [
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
    const experienceContents = new Map<string, string>();
    for (const row of expRows) {
      experienceContents.set(
        experienceKey(row.environment_id, row.owner_scope, row.experience_id, row.revision),
        row.content,
      );
    }

    const indexFtsEntry = (
      position: number,
      entry: {
        readonly environmentId: string;
        readonly ownerScope: string;
        readonly memoryId: string;
        readonly scopeKind: string;
        readonly spaceId: string | null;
        readonly conversationId: string | null;
        readonly botId: string | null;
        readonly kind: SilanMemoryEntryKind;
        readonly origin: SilanMemoryEntryOrigin;
        readonly sensitivity: string;
        readonly summary: string;
        readonly body: string;
        readonly updatedAt: string;
      },
    ) =>
      sql`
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

    const supersededUpdates: Array<{
      readonly environmentId: string;
      readonly ownerScope: string;
      readonly memoryId: string;
      readonly supersededBy: string;
    }> = [];

    for (const row of missingMemories) {
      const kind: SilanMemoryEntryKind = row.kind === "practical" ? "fact" : row.kind;
      const sensitivity = deriveSilanMemorySensitivity({ kind, origin: row.origin });
      const authorKind = row.author_principal_id === "silan" ? "silan" : "user";
      const authorId = authorKind === "user" ? row.author_principal_id : null;
      const confirmed =
        row.origin === "userStated" || row.status === "active" || row.status === "paused" ? 1 : 0;

      const promotesToSpace =
        (row.reference_kind === "space" || row.reference_kind === "matter") &&
        row.reference_id !== null &&
        existingSpaces.has(ownerKey(row.environment_id, row.owner_scope, row.reference_id));

      const scopeKind = promotesToSpace ? "space" : "global";
      const spaceId = promotesToSpace ? row.reference_id : null;
      const referenceKind = promotesToSpace
        ? null
        : row.reference_kind !== null && row.reference_id !== null
          ? row.reference_kind
          : null;
      const referenceId = referenceKind !== null ? row.reference_id : null;
      const referenceRevision = referenceKind !== null ? (row.reference_revision ?? 1) : null;

      const summary = summarizeSilanMemoryBody(row.text);
      const hasSource = row.experience_id !== null && row.experience_revision !== null;
      const rawExperience = hasSource
        ? experienceContents.get(
            experienceKey(
              row.environment_id,
              row.owner_scope,
              row.experience_id!,
              row.experience_revision!,
            ),
          )
        : undefined;
      const evidenceQuote = rawExperience !== undefined ? truncateQuote(rawExperience, 240) : null;
      const validUntil = row.status === "superseded" ? row.updated_at : null;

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
          ${row.environment_id}, ${row.owner_scope}, ${row.memory_id}, ${row.lineage_id}, ${row.revision},
          ${scopeKind}, ${spaceId}, ${row.conversation_id}, ${null},
          ${kind}, ${row.origin}, ${authorKind}, ${authorId}, ${null},
          ${row.status}, ${sensitivity}, ${confirmed}, ${0},
          ${summary}, ${row.text}, ${null}, ${null}, ${null}, ${null}, ${null},
          ${hasSource ? "userMessage" : null}, ${hasSource ? row.experience_id : null},
          ${hasSource ? row.experience_revision : null}, ${null}, ${evidenceQuote},
          ${referenceKind}, ${referenceId}, ${referenceRevision},
          ${row.created_at}, ${validUntil}, ${null}, ${null},
          ${null}, ${null}, ${0}, ${null},
          ${row.created_at}, ${row.updated_at}
        ) RETURNING position
      `;

      if (row.superseded_by !== null) {
        supersededUpdates.push({
          environmentId: row.environment_id,
          ownerScope: row.owner_scope,
          memoryId: row.memory_id,
          supersededBy: row.superseded_by,
        });
      }

      if (inserted && row.status === "active") {
        yield* indexFtsEntry(inserted.position, {
          environmentId: row.environment_id,
          ownerScope: row.owner_scope,
          memoryId: row.memory_id,
          scopeKind,
          spaceId,
          conversationId: row.conversation_id,
          botId: null,
          kind,
          origin: row.origin,
          sensitivity,
          summary,
          body: row.text,
          updatedAt: row.updated_at,
        });
      }
    }

    if (missingUnderstandings.length > 0) {
      const chainRows = yield* sql<{
        readonly environment_id: string;
        readonly owner_scope: string;
        readonly understanding_id: string;
        readonly superseded_by: string | null;
      }>`
        SELECT environment_id, owner_scope, understanding_id, superseded_by
        FROM silan_understandings
      `;
      const predecessorByTarget = new Map<string, string>();
      for (const row of chainRows) {
        if (row.superseded_by !== null) {
          const targetKey = ownerKey(row.environment_id, row.owner_scope, row.superseded_by);
          if (!predecessorByTarget.has(targetKey)) {
            predecessorByTarget.set(targetKey, row.understanding_id);
          }
        }
      }
      const resolveUnderstandingRoot = (
        environmentId: string,
        ownerScope: string,
        understandingId: string,
      ): string => {
        let current = understandingId;
        const visited = new Set<string>([current]);
        while (true) {
          const prev = predecessorByTarget.get(ownerKey(environmentId, ownerScope, current));
          if (prev === undefined || visited.has(prev)) return current;
          visited.add(prev);
          current = prev;
        }
      };

      for (const row of missingUnderstandings) {
        const memoryId = `u:${row.understanding_id}`;
        const lineageId = `u:${resolveUnderstandingRoot(row.environment_id, row.owner_scope, row.understanding_id)}`;
        const isWorkingRule = row.rule_key !== null && row.rule_value !== null;
        const kind: SilanMemoryEntryKind = isWorkingRule ? "workingRule" : "preference";
        const sensitivity = deriveSilanMemorySensitivity({
          kind,
          origin: row.origin,
          inferenceCategory: row.inference_category,
        });
        const authorKind = row.author_principal_id === "silan" ? "silan" : "user";
        const authorId = authorKind === "user" ? row.author_principal_id : null;

        const linkedSpaceId = row.space_id ?? row.matter_id;
        const linkedSpaceExists =
          linkedSpaceId !== null &&
          existingSpaces.has(ownerKey(row.environment_id, row.owner_scope, linkedSpaceId));

        let scopeKind: "global" | "space" | "conversation";
        let spaceId: string | null = null;
        let referenceKind: "space" | "matter" | null = null;
        let referenceId: string | null = null;
        let referenceRevision: number | null = null;

        if (row.scope === "conversation") {
          scopeKind = "conversation";
          const convSpace =
            conversationSpaces.get(
              ownerKey(row.environment_id, row.owner_scope, row.conversation_id),
            ) ?? null;
          spaceId = linkedSpaceExists ? linkedSpaceId : convSpace;
          if (!linkedSpaceExists && row.matter_id !== null) {
            referenceKind = "matter";
            referenceId = row.matter_id;
            referenceRevision = 1;
          } else if (!linkedSpaceExists && row.space_id !== null) {
            referenceKind = "space";
            referenceId = row.space_id;
            referenceRevision = 1;
          }
        } else if (linkedSpaceExists && linkedSpaceId !== null) {
          scopeKind = "space";
          spaceId = linkedSpaceId;
        } else {
          scopeKind = "global";
          if (row.space_id !== null) {
            referenceKind = "space";
            referenceId = row.space_id;
            referenceRevision = 1;
          } else if (row.matter_id !== null) {
            referenceKind = "matter";
            referenceId = row.matter_id;
            referenceRevision = 1;
          }
        }

        const summary = summarizeSilanMemoryBody(row.text);
        const supportingSourceJson =
          row.supporting_experience_id !== null && row.supporting_experience_revision !== null
            ? encodeJson([
                {
                  kind: "userMessage",
                  id: row.supporting_experience_id,
                  revision: row.supporting_experience_revision,
                },
              ])
            : null;
        const rawExperience = experienceContents.get(
          experienceKey(
            row.environment_id,
            row.owner_scope,
            row.experience_id,
            row.experience_revision,
          ),
        );
        const evidenceQuote =
          row.evidence_quote !== null && row.evidence_quote.trim().length > 0
            ? truncateQuote(row.evidence_quote, SILAN_MEMORY_EVIDENCE_QUOTE_MAX_LENGTH)
            : rawExperience !== undefined
              ? truncateQuote(rawExperience, 240)
              : null;
        const validUntil =
          row.status === "superseded" || row.status === "retracted" ? row.updated_at : null;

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
            ${row.environment_id}, ${row.owner_scope}, ${memoryId}, ${lineageId}, ${row.revision},
            ${scopeKind}, ${spaceId}, ${row.conversation_id}, ${null},
            ${kind}, ${row.origin}, ${authorKind}, ${authorId}, ${null},
            ${row.status}, ${sensitivity}, ${row.confirmed}, ${0},
            ${summary}, ${row.text}, ${null},
            ${isWorkingRule ? row.rule_key : null}, ${isWorkingRule ? row.rule_value : null},
            ${row.context_use}, ${row.inference_category},
            ${"userMessage"}, ${row.experience_id}, ${row.experience_revision},
            ${supportingSourceJson}, ${evidenceQuote},
            ${referenceKind}, ${referenceId}, ${referenceRevision},
            ${row.created_at}, ${validUntil}, ${row.expires_at}, ${null},
            ${null}, ${null}, ${0}, ${null},
            ${row.created_at}, ${row.updated_at}
          ) RETURNING position
        `;

        if (row.superseded_by !== null) {
          supersededUpdates.push({
            environmentId: row.environment_id,
            ownerScope: row.owner_scope,
            memoryId,
            supersededBy: `u:${row.superseded_by}`,
          });
        }

        if (inserted && row.status === "active" && kind !== "workingRule") {
          yield* indexFtsEntry(inserted.position, {
            environmentId: row.environment_id,
            ownerScope: row.owner_scope,
            memoryId,
            scopeKind,
            spaceId,
            conversationId: row.conversation_id,
            botId: null,
            kind,
            origin: row.origin,
            sensitivity,
            summary,
            body: row.text,
            updatedAt: row.updated_at,
          });
        }
      }
    }

    for (const update of supersededUpdates) {
      yield* sql`
        UPDATE silan_memory_entries
        SET superseded_by = ${update.supersededBy}
        WHERE environment_id = ${update.environmentId}
          AND owner_scope = ${update.ownerScope}
          AND memory_id = ${update.memoryId}
          AND EXISTS (
            SELECT 1 FROM silan_memory_entries target
            WHERE target.environment_id = ${update.environmentId}
              AND target.owner_scope = ${update.ownerScope}
              AND target.memory_id = ${update.supersededBy}
          )
      `;
    }
  }

  if (existingTables.has("silan_understanding_suppressions")) {
    yield* sql`
      INSERT OR IGNORE INTO silan_memory_suppressions (
        environment_id, owner_scope, scope_kind, scope_id, rule_key,
        mode, evidence_cutoff_sequence, created_at, updated_at
      )
      SELECT
        s.environment_id,
        s.owner_scope,
        CASE WHEN s.scope_kind = 'owner' THEN 'global' ELSE 'conversation' END,
        s.scope_id,
        s.rule_key,
        s.mode,
        s.evidence_cutoff_sequence,
        st.updated_at,
        st.updated_at
      FROM silan_understanding_suppressions s
      JOIN silan_scope_states st
        ON st.environment_id = s.environment_id AND st.owner_scope = s.owner_scope
    `;
  }

  if (existingTables.has("silan_fork_understandings")) {
    yield* sql`
      INSERT OR IGNORE INTO silan_fork_memories (
        environment_id, owner_scope, conversation_id, memory_id, source_ordinal
      )
      SELECT
        environment_id, owner_scope, conversation_id, 'u:' || understanding_id, source_ordinal
      FROM silan_fork_understandings
    `;
  }

  if (existingTables.has("silan_memories")) {
    const [remainingMemories] = yield* sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count
      FROM silan_memories m
      WHERE NOT EXISTS (
        SELECT 1 FROM silan_memory_entries e
        WHERE e.environment_id = m.environment_id
          AND e.owner_scope = m.owner_scope
          AND e.memory_id = m.memory_id
      )
    `;
    if ((remainingMemories?.count ?? 0) > 0) {
      return yield* new Migrator.MigrationError({
        kind: "BadState",
        message: `Refusing to drop silan_memories: ${remainingMemories?.count} rows lack unified counterparts.`,
      });
    }
  }

  if (existingTables.has("silan_understandings")) {
    const [remainingUnderstandings] = yield* sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count
      FROM silan_understandings u
      WHERE NOT EXISTS (
        SELECT 1 FROM silan_memory_entries e
        WHERE e.environment_id = u.environment_id
          AND e.owner_scope = u.owner_scope
          AND e.memory_id = 'u:' || u.understanding_id
      )
    `;
    if ((remainingUnderstandings?.count ?? 0) > 0) {
      return yield* new Migrator.MigrationError({
        kind: "BadState",
        message: `Refusing to drop silan_understandings: ${remainingUnderstandings?.count} rows lack unified counterparts.`,
      });
    }
  }

  yield* sql`DROP TABLE IF EXISTS silan_memory_fts`;
  yield* sql`DROP TABLE IF EXISTS silan_memories`;
  yield* sql`DROP TABLE IF EXISTS silan_understanding_fts`;
  yield* sql`DROP TABLE IF EXISTS silan_understanding_space_links`;
  yield* sql`DROP TABLE IF EXISTS silan_understanding_recall_links`;
  yield* sql`DROP TABLE IF EXISTS silan_understanding_suppressions`;
  yield* sql`DROP TABLE IF EXISTS silan_fork_understandings`;
  yield* sql`DROP TABLE IF EXISTS silan_understandings`;
});
