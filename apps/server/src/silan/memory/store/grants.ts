import { EnvironmentId, IsoDateTime, ThreadId } from "@t3tools/contracts";
import {
  SilanBotId,
  SilanMemoryId,
  SilanScopeId,
  SilanSpaceId,
  SilanWorkObjectId,
  type SilanBotTenancy,
  type SilanRunId,
} from "@t3tools/contracts/silan/domain";
import {
  SILAN_MEMORY_GRANT_REASON_MAX_LENGTH,
  SILAN_WORK_MAX_GRANTED_MEMORIES,
  SilanMemoryGrant,
  SilanMemoryGrantId,
  SilanMemoryGrantItem,
  summarizeSilanMemoryBody,
  type SilanMemoryAccessDenialReason,
  type SilanMemoryEntry,
  type SilanMemoryGrantScope,
  type SilanMemoryGrantedBy,
  type SilanMemoryRevokedBy,
} from "@t3tools/contracts/silan/memory";
import { SilanWorkId } from "@t3tools/contracts/silan/work";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  canAccessMemory,
  type SilanMemoryAccessActor,
  type SilanMemoryAccessDecision,
} from "./access.ts";
import type { SilanMemoryStoreShared } from "./shared.ts";
import {
  entryFromRow,
  type EntryRow,
  type SilanMemoryOwner,
  type SilanMemoryStoreDeps,
} from "./types.ts";

const decodeGrant = Schema.decodeUnknownSync(SilanMemoryGrant);
const decodeGrantItem = Schema.decodeUnknownSync(SilanMemoryGrantItem);

const TERMINAL_THREAD_STATUSES = new Set(["completed", "failed", "cancelled"]);
const TERMINAL_WORK_STATUSES = new Set(["completed", "revoked", "expired"]);

interface GrantRow {
  readonly grantId: string;
  readonly environmentId: string;
  readonly ownerScope: string;
  readonly memoryId: string;
  readonly lineageId: string;
  readonly botId: string;
  readonly grantScope: SilanMemoryGrantScope;
  readonly workId: string | null;
  readonly threadId: string | null;
  readonly grantedBy: SilanMemoryGrantedBy;
  readonly sourceRunId: string | null;
  readonly reason: string;
  readonly expiresAt: string | null;
  readonly revokedAt: string | null;
  readonly revokedBy: SilanMemoryRevokedBy | null;
  readonly createdAt: string;
}

export interface SilanResolveBotMemoryAccessInput {
  readonly botId: SilanBotId;
  readonly spaceId?: SilanSpaceId | null | undefined;
  readonly workId?: SilanWorkId | null | undefined;
  readonly threadId?: ThreadId | null | undefined;
  readonly now?: string | undefined;
}

export interface SilanBotMemoryAccess {
  readonly active: boolean;
  readonly botId: SilanBotId;
  readonly tenancy: SilanBotTenancy;
  readonly homeSpaceId: SilanSpaceId | null;
  readonly spaceId: SilanSpaceId | null;
  readonly workId: SilanWorkId | null;
  readonly threadId: ThreadId | null;
  readonly memberSpaceIds: ReadonlySet<SilanSpaceId>;
  readonly isCurrentSpaceMember: boolean;
  readonly actor: Extract<SilanMemoryAccessActor, { kind: "bot" }>;
  readonly activeGrants: ReadonlyArray<SilanMemoryGrant>;
  readonly grantedEntries: ReadonlyArray<SilanMemoryEntry>;
  readonly grantByMemoryId: ReadonlyMap<SilanMemoryId, SilanMemoryGrant>;
  readonly readableNoteIds: {
    readonly skillNoteId: SilanWorkObjectId | null;
    readonly spaceRulesNoteId: SilanWorkObjectId | null;
  };
  readonly canReadEntry: (entry: SilanMemoryEntry) =>
    | {
        readonly allowed: true;
        readonly via: Extract<SilanMemoryAccessDecision, { allowed: true }>["via"];
        readonly grantId?: SilanMemoryGrantId | undefined;
      }
    | { readonly allowed: false; readonly reason: SilanMemoryAccessDenialReason };
}

export interface SilanGrantMemoriesToBotInput {
  readonly botId: SilanBotId;
  readonly memoryIds: ReadonlyArray<SilanMemoryId>;
  readonly grantScope: SilanMemoryGrantScope;
  readonly workId?: SilanWorkId | null | undefined;
  readonly threadId?: ThreadId | null | undefined;
  readonly grantedBy: SilanMemoryGrantedBy;
  readonly sourceRunId?: SilanRunId | null | undefined;
  readonly reason: string;
  readonly expiresAt?: string | null | undefined;
  readonly now?: string | undefined;
}

export interface SilanGrantMemoriesToBotResult {
  readonly granted: ReadonlyArray<SilanMemoryGrant>;
  readonly denied: ReadonlyArray<{
    readonly memoryId: SilanMemoryId;
    readonly reason: SilanMemoryAccessDenialReason;
  }>;
  readonly notFound: ReadonlyArray<SilanMemoryId>;
}

function grantFromRow(row: GrantRow): SilanMemoryGrant {
  return decodeGrant({
    grantId: SilanMemoryGrantId.make(row.grantId),
    environmentId: EnvironmentId.make(row.environmentId),
    ownerScope: SilanScopeId.make(row.ownerScope),
    memoryId: SilanMemoryId.make(row.memoryId),
    lineageId: SilanMemoryId.make(row.lineageId),
    botId: SilanBotId.make(row.botId),
    grantScope: row.grantScope,
    workId: row.workId === null ? null : SilanWorkId.make(row.workId),
    threadId: row.threadId === null ? null : ThreadId.make(row.threadId),
    grantedBy: row.grantedBy,
    sourceRunId: row.sourceRunId === null ? null : (row.sourceRunId as SilanRunId),
    reason: row.reason,
    expiresAt: row.expiresAt === null ? null : IsoDateTime.make(row.expiresAt),
    revokedAt: row.revokedAt === null ? null : IsoDateTime.make(row.revokedAt),
    revokedBy: row.revokedBy,
    createdAt: IsoDateTime.make(row.createdAt),
  });
}

export function makeMemoryStoreGrants(
  { sql, random }: SilanMemoryStoreDeps,
  shared: SilanMemoryStoreShared,
) {
  const { columns, scoped } = shared;

  const loadBotRecord = Effect.fnUntraced(function* (owner: SilanMemoryOwner, botId: SilanBotId) {
    const [row] = yield* sql<{
      readonly lifecycle: string;
      readonly tenancy: SilanBotTenancy;
      readonly spaceId: string | null;
      readonly skillNoteId: string | null;
    }>`
      SELECT
        lifecycle,
        tenancy,
        space_id AS spaceId,
        json_extract(bot_json, '$.skillNoteId') AS skillNoteId
      FROM silan_bots
      WHERE ${scoped(owner)} AND bot_id = ${botId}
      LIMIT 1
    `.pipe(Effect.orDie);
    return row;
  });

  const loadSpaceRulesNoteId = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    spaceId: SilanSpaceId,
  ) {
    const [row] = yield* sql<{ readonly rulesNoteId: string | null }>`
      SELECT rules_note_id AS rulesNoteId
      FROM silan_space_governance
      WHERE ${scoped(owner)} AND space_id = ${spaceId}
      LIMIT 1
    `.pipe(Effect.orDie);
    return row?.rulesNoteId ? SilanWorkObjectId.make(row.rulesNoteId) : null;
  });

  const loadCurrentLineageEntry = Effect.fnUntraced(function* (
    owner: SilanMemoryOwner,
    lineageId: string,
    fallbackMemoryId: string,
  ) {
    const [byLineage] = yield* sql<EntryRow>`
        SELECT ${columns} FROM silan_memory_entries e
        WHERE e.environment_id = ${owner.environmentId}
          AND e.owner_scope = ${owner.ownerScope}
          AND e.lineage_id = ${lineageId}
          AND e.status <> 'superseded'
        ORDER BY e.revision DESC, e.position DESC
        LIMIT 1
      `;
    if (byLineage) return entryFromRow(byLineage);
    const [byId] = yield* sql<EntryRow>`
        SELECT ${columns} FROM silan_memory_entries e
        WHERE e.environment_id = ${owner.environmentId}
          AND e.owner_scope = ${owner.ownerScope}
          AND e.memory_id = ${fallbackMemoryId}
        LIMIT 1
      `;
    return byId ? entryFromRow(byId) : undefined;
  }, Effect.orDie);

  const resolveBotMemoryAccess = Effect.fn("SilanMemoryStore.resolveBotMemoryAccess")(function* (
    owner: SilanMemoryOwner,
    input: SilanResolveBotMemoryAccessInput,
  ): Effect.fn.Return<SilanBotMemoryAccess> {
    const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
    const nowMs = Date.parse(now);
    const botRow = yield* loadBotRecord(owner, input.botId);
    const spaceId = input.spaceId ?? null;
    const workId = input.workId ?? null;
    const threadId = input.threadId ?? null;

    if (!botRow || botRow.lifecycle === "archived") {
      const emptyActor: Extract<SilanMemoryAccessActor, { kind: "bot" }> = {
        kind: "bot",
        botId: input.botId,
        spaceId,
        memberSpaceIds: new Set(),
        grantedMemoryIds: new Set(),
      };
      return {
        active: false,
        botId: input.botId,
        tenancy: botRow?.tenancy ?? "permanent",
        homeSpaceId: botRow?.spaceId ? SilanSpaceId.make(botRow.spaceId) : null,
        spaceId,
        workId,
        threadId,
        memberSpaceIds: new Set(),
        isCurrentSpaceMember: false,
        actor: emptyActor,
        activeGrants: [],
        grantedEntries: [],
        grantByMemoryId: new Map(),
        readableNoteIds: { skillNoteId: null, spaceRulesNoteId: null },
        canReadEntry: () => ({ allowed: false, reason: "scopeRestricted" }),
      };
    }

    const membershipRows = yield* sql<{ readonly spaceId: string }>`
      SELECT space_id AS spaceId
      FROM silan_space_bot_memberships
      WHERE ${scoped(owner)} AND bot_id = ${input.botId}
    `.pipe(Effect.orDie);
    const memberSpaceIds = new Set(membershipRows.map((row) => SilanSpaceId.make(row.spaceId)));
    const isCurrentSpaceMember = spaceId !== null && memberSpaceIds.has(spaceId);
    const homeSpaceId = botRow.spaceId ? SilanSpaceId.make(botRow.spaceId) : null;

    const grantRows = yield* sql<GrantRow>`
      SELECT
        grant_id AS grantId,
        environment_id AS environmentId,
        owner_scope AS ownerScope,
        memory_id AS memoryId,
        lineage_id AS lineageId,
        bot_id AS botId,
        grant_scope AS grantScope,
        work_id AS workId,
        thread_id AS threadId,
        granted_by AS grantedBy,
        source_run_id AS sourceRunId,
        reason,
        expires_at AS expiresAt,
        revoked_at AS revokedAt,
        revoked_by AS revokedBy,
        created_at AS createdAt
      FROM silan_memory_grants
      WHERE ${scoped(owner)}
        AND bot_id = ${input.botId}
        AND revoked_at IS NULL
        AND (expires_at IS NULL OR expires_at > ${now})
      ORDER BY created_at DESC
    `.pipe(Effect.orDie);

    const workIdsToCheck = [
      ...new Set(
        grantRows
          .filter((row) => row.grantScope === "work" && row.workId !== null)
          .map((row) => row.workId!),
      ),
    ];
    const workStateById = new Map<
      string,
      { readonly status: string; readonly expiresAtMs: number }
    >();
    if (workIdsToCheck.length > 0) {
      const workRows = yield* sql<{
        readonly id: string;
        readonly status: string;
        readonly expiresAtMs: number;
      }>`
        SELECT id, status, expires_at_ms AS expiresAtMs
        FROM silan_work
        WHERE ${scoped(owner)} AND id IN ${sql.in(workIdsToCheck)}
      `.pipe(Effect.orDie);
      for (const row of workRows) {
        workStateById.set(row.id, { status: row.status, expiresAtMs: row.expiresAtMs });
      }
    }

    const threadIdsToCheck = [
      ...new Set(
        grantRows
          .filter((row) => row.grantScope === "work" && row.threadId !== null)
          .map((row) => row.threadId!),
      ),
    ];
    const threadStatusById = new Map<string, string>();
    if (threadIdsToCheck.length > 0) {
      const threadRows = yield* sql<{ readonly threadId: string; readonly status: string }>`
        SELECT thread_id AS threadId, status
        FROM silan_bot_threads
        WHERE ${scoped(owner)} AND thread_id IN ${sql.in(threadIdsToCheck)}
      `.pipe(Effect.orDie);
      for (const row of threadRows) threadStatusById.set(row.threadId, row.status);
    }

    const activeGrants: SilanMemoryGrant[] = [];
    const grantedEntries: SilanMemoryEntry[] = [];
    const grantByMemoryId = new Map<SilanMemoryId, SilanMemoryGrant>();
    const grantedMemoryIds = new Set<SilanMemoryId>();

    for (const row of grantRows) {
      const grant = grantFromRow(row);
      if (grant.grantScope === "work") {
        if (grant.workId !== null) {
          if (workId === null || grant.workId !== workId) continue;
          const workState = workStateById.get(grant.workId);
          if (
            workState &&
            (TERMINAL_WORK_STATUSES.has(workState.status) ||
              (Number.isFinite(nowMs) && workState.expiresAtMs <= nowMs))
          ) {
            continue;
          }
        }
        if (grant.threadId !== null) {
          if (threadId === null || grant.threadId !== threadId) continue;
          const threadStatus = threadStatusById.get(grant.threadId);
          if (threadStatus !== undefined && TERMINAL_THREAD_STATUSES.has(threadStatus)) {
            continue;
          }
        }
      }
      const currentEntry = yield* loadCurrentLineageEntry(owner, grant.lineageId, grant.memoryId);
      if (!currentEntry) continue;
      // Sensitive and commemorative memories are always hard-blocked for external Bots.
      const decision = canAccessMemory(
        currentEntry,
        {
          kind: "bot",
          botId: input.botId,
          tenancy: botRow.tenancy,
          homeSpaceId,
          spaceId,
          memberSpaceIds,
          grantedMemoryIds: new Set([currentEntry.id]),
          userExplicitlyAuthorized: false,
        },
        { now },
      );
      if (!decision.allowed) continue;
      if (!grantByMemoryId.has(currentEntry.id)) {
        grantByMemoryId.set(currentEntry.id, grant);
        grantedMemoryIds.add(currentEntry.id);
        activeGrants.push(grant);
        grantedEntries.push(currentEntry);
      }
    }

    const actor: Extract<SilanMemoryAccessActor, { kind: "bot" }> = {
      kind: "bot",
      botId: input.botId,
      tenancy: botRow.tenancy,
      homeSpaceId,
      spaceId,
      memberSpaceIds,
      grantedMemoryIds,
      userExplicitlyAuthorized: false,
    };

    const skillNoteId = botRow.skillNoteId ? SilanWorkObjectId.make(botRow.skillNoteId) : null;
    const spaceRulesNoteId =
      isCurrentSpaceMember && spaceId !== null ? yield* loadSpaceRulesNoteId(owner, spaceId) : null;

    return {
      active: botRow.lifecycle === "active",
      botId: input.botId,
      tenancy: botRow.tenancy,
      homeSpaceId,
      spaceId,
      workId,
      threadId,
      memberSpaceIds,
      isCurrentSpaceMember,
      actor,
      activeGrants,
      grantedEntries,
      grantByMemoryId,
      readableNoteIds: {
        skillNoteId,
        spaceRulesNoteId,
      },
      canReadEntry: (entry) => {
        const decision = canAccessMemory(entry, actor, { now });
        if (!decision.allowed) return decision;
        const grant = grantByMemoryId.get(entry.id);
        return {
          allowed: true,
          via: decision.via,
          ...(grant ? { grantId: grant.grantId } : {}),
        };
      },
    };
  });

  const grantMemoriesToBot = Effect.fn("SilanMemoryStore.grantMemoriesToBot")(function* (
    owner: SilanMemoryOwner,
    input: SilanGrantMemoriesToBotInput,
  ): Effect.fn.Return<SilanGrantMemoriesToBotResult> {
    const requested = [...new Set(input.memoryIds)].slice(0, SILAN_WORK_MAX_GRANTED_MEMORIES);
    if (requested.length === 0) return { granted: [], denied: [], notFound: [] };
    const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
    const botRow = yield* loadBotRecord(owner, input.botId);
    const homeSpaceId = botRow?.spaceId ? SilanSpaceId.make(botRow.spaceId) : null;
    const tenancy: SilanBotTenancy = botRow?.tenancy ?? "permanent";
    const reason = summarizeSilanMemoryBody(
      input.reason.trim() || "Delegated task context",
      SILAN_MEMORY_GRANT_REASON_MAX_LENGTH,
    );

    const rows = yield* sql<EntryRow>`
      SELECT ${columns} FROM silan_memory_entries e
      WHERE e.environment_id = ${owner.environmentId}
        AND e.owner_scope = ${owner.ownerScope}
        AND e.memory_id IN ${sql.in(requested)}
    `.pipe(Effect.orDie);
    const byId = new Map(rows.map((row) => [SilanMemoryId.make(row.id), entryFromRow(row)]));

    const granted: SilanMemoryGrant[] = [];
    const denied: Array<{
      readonly memoryId: SilanMemoryId;
      readonly reason: SilanMemoryAccessDenialReason;
    }> = [];
    const notFound: SilanMemoryId[] = [];

    for (const memoryId of requested) {
      const entry = byId.get(memoryId);
      if (!entry) {
        notFound.push(memoryId);
        continue;
      }
      // Hard-block sensitive and commemorative memories regardless of caller intent.
      const decision = canAccessMemory(
        entry,
        {
          kind: "bot",
          botId: input.botId,
          tenancy,
          homeSpaceId,
          intent: "autoGrant",
          userExplicitlyAuthorized: false,
        },
        { now },
      );
      if (!decision.allowed) {
        denied.push({ memoryId, reason: decision.reason });
        continue;
      }

      const grantId = SilanMemoryGrantId.make(yield* random.uuidV4());
      const expiresAt = input.expiresAt ? IsoDateTime.make(input.expiresAt) : null;
      yield* sql`
        INSERT INTO silan_memory_grants (
          grant_id, environment_id, owner_scope, memory_id, lineage_id, bot_id,
          grant_scope, work_id, thread_id, granted_by, source_run_id, reason,
          expires_at, revoked_at, revoked_by, created_at
        ) VALUES (
          ${grantId}, ${owner.environmentId}, ${owner.ownerScope}, ${entry.id}, ${entry.lineageId},
          ${input.botId}, ${input.grantScope}, ${input.workId ?? null}, ${input.threadId ?? null},
          ${input.grantedBy}, ${input.sourceRunId ?? null}, ${reason},
          ${expiresAt}, NULL, NULL, ${now}
        )
      `.pipe(Effect.orDie);

      granted.push(
        decodeGrant({
          grantId,
          environmentId: owner.environmentId,
          ownerScope: owner.ownerScope,
          memoryId: entry.id,
          lineageId: entry.lineageId,
          botId: input.botId,
          grantScope: input.grantScope,
          workId: input.workId ?? null,
          threadId: input.threadId ?? null,
          grantedBy: input.grantedBy,
          sourceRunId: input.sourceRunId ?? null,
          reason,
          expiresAt,
          revokedAt: null,
          revokedBy: null,
          createdAt: IsoDateTime.make(now),
        }),
      );
    }

    return { granted, denied, notFound };
  });

  const revokeMemoryGrant = Effect.fn("SilanMemoryStore.revokeMemoryGrant")(function* (
    owner: SilanMemoryOwner,
    input: {
      readonly grantId: SilanMemoryGrantId;
      readonly revokedBy: SilanMemoryRevokedBy;
      readonly now?: string | undefined;
    },
  ) {
    const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
    const updated = yield* sql<{ readonly grantId: string }>`
      UPDATE silan_memory_grants
      SET revoked_at = ${now}, revoked_by = ${input.revokedBy}
      WHERE ${scoped(owner)} AND grant_id = ${input.grantId} AND revoked_at IS NULL
      RETURNING grant_id AS grantId
    `.pipe(Effect.orDie);
    return updated.length > 0;
  });

  const expireWorkGrants = Effect.fn("SilanMemoryStore.expireWorkGrants")(function* (
    owner: SilanMemoryOwner,
    input: { readonly workId: SilanWorkId; readonly now?: string | undefined },
  ) {
    const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
    const updated = yield* sql<{ readonly grantId: string }>`
      UPDATE silan_memory_grants
      SET revoked_at = ${now}, revoked_by = 'system'
      WHERE ${scoped(owner)}
        AND grant_scope = 'work'
        AND work_id = ${input.workId}
        AND revoked_at IS NULL
      RETURNING grant_id AS grantId
    `.pipe(Effect.orDie);
    return updated.length;
  });

  const expireThreadGrants = Effect.fn("SilanMemoryStore.expireThreadGrants")(function* (
    owner: SilanMemoryOwner,
    input: { readonly threadId: ThreadId; readonly now?: string | undefined },
  ) {
    const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
    const updated = yield* sql<{ readonly grantId: string }>`
      UPDATE silan_memory_grants
      SET revoked_at = ${now}, revoked_by = 'system'
      WHERE ${scoped(owner)}
        AND grant_scope = 'work'
        AND thread_id = ${input.threadId}
        AND revoked_at IS NULL
      RETURNING grant_id AS grantId
    `.pipe(Effect.orDie);
    return updated.length;
  });

  const listMemoryGrants = Effect.fn("SilanMemoryStore.listMemoryGrants")(function* (
    owner: SilanMemoryOwner,
    filter: {
      readonly botId?: SilanBotId | undefined;
      readonly memoryId?: SilanMemoryId | undefined;
      readonly workId?: SilanWorkId | undefined;
      readonly threadId?: ThreadId | undefined;
      readonly includeRevoked?: boolean | undefined;
    } = {},
  ) {
    const rows = yield* sql<GrantRow>`
      SELECT
        grant_id AS grantId,
        environment_id AS environmentId,
        owner_scope AS ownerScope,
        memory_id AS memoryId,
        lineage_id AS lineageId,
        bot_id AS botId,
        grant_scope AS grantScope,
        work_id AS workId,
        thread_id AS threadId,
        granted_by AS grantedBy,
        source_run_id AS sourceRunId,
        reason,
        expires_at AS expiresAt,
        revoked_at AS revokedAt,
        revoked_by AS revokedBy,
        created_at AS createdAt
      FROM silan_memory_grants
      WHERE ${scoped(owner)}
        ${filter.botId === undefined ? sql`` : sql`AND bot_id = ${filter.botId}`}
        ${filter.memoryId === undefined ? sql`` : sql`AND memory_id = ${filter.memoryId}`}
        ${filter.workId === undefined ? sql`` : sql`AND work_id = ${filter.workId}`}
        ${filter.threadId === undefined ? sql`` : sql`AND thread_id = ${filter.threadId}`}
        ${filter.includeRevoked === true ? sql`` : sql`AND revoked_at IS NULL`}
      ORDER BY created_at DESC
      LIMIT 100
    `.pipe(Effect.orDie);
    return rows.map(grantFromRow);
  });

  const listMemoryGrantsDetailed = Effect.fn("SilanMemoryStore.listMemoryGrantsDetailed")(
    function* (
      owner: SilanMemoryOwner,
      filter: {
        readonly botId?: SilanBotId | undefined;
        readonly memoryId?: SilanMemoryId | undefined;
        readonly workId?: SilanWorkId | undefined;
        readonly threadId?: ThreadId | undefined;
        readonly includeRevoked?: boolean | undefined;
      } = {},
    ) {
      const rows = yield* sql<
        GrantRow & {
          readonly botName: string | null;
          readonly workTitle: string | null;
        }
      >`
        SELECT
          g.grant_id AS grantId,
          g.environment_id AS environmentId,
          g.owner_scope AS ownerScope,
          g.memory_id AS memoryId,
          g.lineage_id AS lineageId,
          g.bot_id AS botId,
          g.grant_scope AS grantScope,
          g.work_id AS workId,
          g.thread_id AS threadId,
          g.granted_by AS grantedBy,
          g.source_run_id AS sourceRunId,
          g.reason,
          g.expires_at AS expiresAt,
          g.revoked_at AS revokedAt,
          g.revoked_by AS revokedBy,
          g.created_at AS createdAt,
          json_extract(b.bot_json, '$.name') AS botName,
          json_extract(w.work_json, '$.title') AS workTitle
        FROM silan_memory_grants g
        LEFT JOIN silan_bots b
          ON b.environment_id = g.environment_id
         AND b.owner_scope = g.owner_scope
         AND b.bot_id = g.bot_id
        LEFT JOIN silan_work w
          ON w.environment_id = g.environment_id
         AND w.owner_scope = g.owner_scope
         AND w.id = g.work_id
        WHERE g.environment_id = ${owner.environmentId} AND g.owner_scope = ${owner.ownerScope}
          ${filter.botId === undefined ? sql`` : sql`AND g.bot_id = ${filter.botId}`}
          ${filter.memoryId === undefined ? sql`` : sql`AND g.memory_id = ${filter.memoryId}`}
          ${filter.workId === undefined ? sql`` : sql`AND g.work_id = ${filter.workId}`}
          ${filter.threadId === undefined ? sql`` : sql`AND g.thread_id = ${filter.threadId}`}
          ${filter.includeRevoked === true ? sql`` : sql`AND g.revoked_at IS NULL`}
        ORDER BY g.created_at DESC
        LIMIT 100
      `.pipe(Effect.orDie);
      return rows.map((row) =>
        decodeGrantItem({
          ...grantFromRow(row),
          botName: row.botName,
          workTitle: row.workTitle,
        }),
      );
    },
  );

  return {
    resolveBotMemoryAccess,
    grantMemoriesToBot,
    revokeMemoryGrant,
    expireWorkGrants,
    expireThreadGrants,
    listMemoryGrants,
    listMemoryGrantsDetailed,
  };
}
