import type { SqlClient } from "effect/sql/SqlClient";
import type { Fragment } from "effect/sql/Statement";
import type { SilanRunScope } from "../foundation/SilanRunStore.ts";

export function spaceEligibility(sql: SqlClient, use: "context" | "list") {
  return sql`m.adopted = 1 AND ${use === "context" ? sql`m.status = 'active'` : sql`m.status <> 'candidate'`}`;
}

export function conversationSpaceEligibility(
  sql: SqlClient,
  scope: SilanRunScope,
  linkedSpaceId: Fragment,
) {
  return sql`EXISTS (
    SELECT 1 FROM silan_conversations c
    JOIN silan_spaces m ON m.environment_id = c.environment_id
      AND m.owner_scope = c.owner_scope
      AND m.space_id = c.space_id
    WHERE c.environment_id = ${scope.environmentId} AND c.owner_scope = ${scope.ownerScope}
      AND c.conversation_id = ${scope.conversationId}
      AND m.space_id = ${linkedSpaceId}
      AND ${spaceEligibility(sql, "context")}
  )`;
}

function forkUnderstandingReference(
  sql: SqlClient,
  conversationId: SilanRunScope["conversationId"],
) {
  return sql`EXISTS (
    SELECT 1 FROM silan_fork_understandings ref
    WHERE ref.environment_id = u.environment_id AND ref.owner_scope = u.owner_scope
      AND ref.conversation_id = ${conversationId} AND ref.understanding_id = u.understanding_id
  )`;
}

export function understandingEligibility(
  sql: SqlClient,
  scope: SilanRunScope,
  now: string,
  use: "context" | "workingRules" | "list",
) {
  const kind: Fragment =
    use === "workingRules"
      ? sql`u.rule_key IS NOT NULL AND u.rule_value IS NOT NULL AND (u.scope = 'conversation' OR u.context_use = 'privateDefault')`
      : use === "context"
        ? sql`u.rule_value IS NULL`
        : sql`1`;
  const validSource = (experienceId: Fragment, revision: Fragment) => sql`
    EXISTS (
      SELECT 1 FROM silan_experiences e
      JOIN silan_conversation_messages msg ON msg.environment_id = e.environment_id AND msg.owner_scope = e.owner_scope
        AND msg.conversation_id = e.conversation_id AND msg.message_id = e.message_id
        AND msg.revision = e.message_revision AND msg.lifecycle = 'active'
      WHERE e.environment_id = u.environment_id AND e.owner_scope = u.owner_scope
        AND e.experience_id = ${experienceId} AND e.revision = ${revision}
    )
  `;
  const linkedSpaceId = sql`coalesce(u.space_id, u.matter_id)`;
  return sql`
    u.environment_id = ${scope.environmentId} AND u.owner_scope = ${scope.ownerScope}
    AND (u.scope = 'owner' OR u.conversation_id = ${scope.conversationId}
      ${use !== "list" ? sql`OR ${forkUnderstandingReference(sql, scope.conversationId)}` : sql``})
    AND u.status = 'active' AND (u.expires_at IS NULL OR u.expires_at > ${now})
    AND ${kind}
    AND (u.rule_value IS NULL OR (
      ${validSource(sql`u.experience_id`, sql`u.experience_revision`)}
      AND (u.supporting_experience_id IS NULL OR
        ${validSource(sql`u.supporting_experience_id`, sql`u.supporting_experience_revision`)})
    ))
    AND (${linkedSpaceId} IS NULL OR ${conversationSpaceEligibility(sql, scope, linkedSpaceId)})
    AND ((u.rule_key IS NULL AND u.inference_category IS NULL) OR NOT EXISTS (
      SELECT 1 FROM silan_understanding_suppressions s
      WHERE s.environment_id = u.environment_id AND s.owner_scope = u.owner_scope
        AND s.rule_key = coalesce(u.rule_key, 'inference:' || u.inference_category)
        AND (s.scope_kind = 'owner' OR s.scope_id = ${scope.conversationId})
        AND (
          s.mode = 'block'
          OR (u.rule_value IS NOT NULL AND u.origin = 'silanInferred' AND u.confirmed = 0 AND EXISTS (
            SELECT 1 FROM silan_experiences e
            JOIN silan_conversation_messages msg USING (environment_id, owner_scope, conversation_id, message_id)
            WHERE e.environment_id = u.environment_id AND e.owner_scope = u.owner_scope
              AND ((e.experience_id = u.experience_id AND e.revision = u.experience_revision)
                OR (e.experience_id = u.supporting_experience_id AND e.revision = u.supporting_experience_revision))
              AND msg.sequence <= s.evidence_cutoff_sequence
          ))
        )
    ))
  `;
}
