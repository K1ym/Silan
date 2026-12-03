import {
  SilanMemoryId,
  type SilanConversationId,
  type SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import {
  type SilanMemoryAccessDenialReason,
  type SilanMemoryEntry,
  type SilanMemoryGrant,
  type SilanMemoryGrantId,
} from "@t3tools/contracts/silan/memory";
import type { SilanBotMemoryTemporal } from "@t3tools/contracts/silan/temporal";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import type { SilanMemoryAccessDecision } from "./access.ts";
import type { SilanMemoryAccessLogInput } from "./audit.ts";
import type { SilanBotMemoryAccess, SilanResolveBotMemoryAccessInput } from "./grants.ts";
import { loadLiveNoteSections, type SilanNoteSectionDetail } from "./noteSections.ts";
import type { SilanMemoryStoreShared } from "./shared.ts";
import {
  entryFromRow,
  entrySpaceId,
  type EntryRow,
  type SilanMemoryOwner,
  type SilanMemorySearchHit,
  type SilanMemoryStoreDeps,
  type SilanSearchMemoryEntriesInput,
} from "./types.ts";

export interface SilanBotDisclosureBundle {
  readonly access: SilanBotMemoryAccess;
  readonly pinnedRules: ReadonlyArray<SilanMemoryEntry>;
  readonly spaceMemories: ReadonlyArray<SilanMemoryEntry>;
  readonly botMemories: ReadonlyArray<SilanMemoryEntry>;
  readonly grantedMemories: ReadonlyArray<{
    readonly entry: SilanMemoryEntry;
    readonly grant: SilanMemoryGrant;
  }>;
  readonly skillNoteSections: ReadonlyArray<SilanNoteSectionDetail>;
  readonly spaceRulesSections: ReadonlyArray<SilanNoteSectionDetail>;
}

export interface SilanBotMemorySearchResult {
  readonly memories: ReadonlyArray<{
    readonly id: SilanMemoryId;
    readonly revision: number;
    readonly scope: SilanMemoryEntry["scope"];
    readonly kind: SilanMemoryEntry["kind"];
    readonly summary: string;
    readonly updatedAt: string;
    readonly via: Extract<SilanMemoryAccessDecision, { allowed: true }>["via"];
    readonly grantId?: SilanMemoryGrantId | undefined;
  }>;
  readonly noteSections: ReadonlyArray<{
    readonly objectId: SilanWorkObjectId;
    readonly noteRole: SilanNoteSectionDetail["noteRole"];
    readonly sectionId: string;
    readonly heading: string;
    readonly preview: string;
    readonly byteLength: number;
  }>;
}

export interface SilanBotMemoryOpenResult {
  readonly entries: ReadonlyArray<{
    readonly entry: SilanMemoryEntry;
    readonly temporal?: SilanBotMemoryTemporal | undefined;
    readonly via: Extract<SilanMemoryAccessDecision, { allowed: true }>["via"];
    readonly grantId?: SilanMemoryGrantId | undefined;
  }>;
  readonly noteSection?: SilanNoteSectionDetail | undefined;
  readonly notFound: ReadonlyArray<string>;
  readonly denied: ReadonlyArray<{
    readonly id: string;
    readonly reason: SilanMemoryAccessDenialReason;
  }>;
}

function scoreTextMatch(query: string, text: string): number {
  const terms = query
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fff]+/u)
    .filter((term) => term.length > 0);
  if (terms.length === 0) return 0;
  const hay = text.toLowerCase();
  let hits = 0;
  for (const term of terms) {
    if (hay.includes(term)) hits += 1;
  }
  return hits / terms.length;
}

interface BotMemoryReadDeps {
  readonly resolveBotMemoryAccess: (
    owner: SilanMemoryOwner,
    input: SilanResolveBotMemoryAccessInput,
  ) => Effect.Effect<SilanBotMemoryAccess>;
  readonly searchDetailed: (
    owner: SilanMemoryOwner,
    input: SilanSearchMemoryEntriesInput,
  ) => Effect.Effect<ReadonlyArray<SilanMemorySearchHit>>;
  readonly touchUsed: (
    owner: SilanMemoryOwner,
    memoryIds: ReadonlyArray<SilanMemoryId>,
    nowIso?: string,
  ) => Effect.Effect<void>;
  readonly recordAccesses: (
    owner: SilanMemoryOwner,
    entries: ReadonlyArray<SilanMemoryAccessLogInput>,
  ) => Effect.Effect<number>;
}

export function makeMemoryStoreBotRead(
  { sql }: SilanMemoryStoreDeps,
  shared: SilanMemoryStoreShared,
  deps: BotMemoryReadDeps,
) {
  const { columns } = shared;

  const loadBotDisclosureBundle = Effect.fn("SilanMemoryStore.loadBotDisclosureBundle")(function* (
    owner: SilanMemoryOwner,
    input: SilanResolveBotMemoryAccessInput & {
      readonly query?: string | undefined;
      readonly projectRulesNoteId?: SilanWorkObjectId | null | undefined;
    },
  ): Effect.fn.Return<SilanBotDisclosureBundle> {
    const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
    const access = yield* deps.resolveBotMemoryAccess(owner, { ...input, now });
    const spaceId = access.spaceId;

    const pinnedRules: SilanMemoryEntry[] = [];
    const spaceMemories: SilanMemoryEntry[] = [];
    const botMemories: SilanMemoryEntry[] = [];
    const seenSpaceIds = new Set<SilanMemoryId>();
    const seenBotIds = new Set<SilanMemoryId>();

    if (access.isCurrentSpaceMember && spaceId !== null) {
      const pinnedRows = yield* sql<EntryRow>`
        SELECT ${columns} FROM silan_memory_entries e
        WHERE e.environment_id = ${owner.environmentId}
          AND e.owner_scope = ${owner.ownerScope}
          AND e.status = 'active'
          AND e.pinned = 1
          AND e.scope_kind = 'space'
          AND e.space_id = ${spaceId}
          AND (e.expires_at IS NULL OR e.expires_at > ${now})
        ORDER BY e.updated_at DESC, e.position DESC
        LIMIT 8
      `.pipe(Effect.orDie);
      for (const row of pinnedRows) {
        const entry = entryFromRow(row);
        if (!access.canReadEntry(entry).allowed) continue;
        pinnedRules.push(entry);
        seenSpaceIds.add(entry.id);
      }

      if (input.query && input.query.trim().length > 0) {
        const ftsHits = yield* deps.searchDetailed(owner, {
          query: input.query,
          actor: access.actor,
          scopeKind: "space",
          spaceId,
          limit: 15,
          now,
        });
        for (const hit of ftsHits) {
          if (seenSpaceIds.has(hit.entry.id)) continue;
          seenSpaceIds.add(hit.entry.id);
          spaceMemories.push(hit.entry);
        }
      }
      if (spaceMemories.length < 15) {
        const recentSpaceRows = yield* sql<EntryRow>`
          SELECT ${columns} FROM silan_memory_entries e
          WHERE e.environment_id = ${owner.environmentId}
            AND e.owner_scope = ${owner.ownerScope}
            AND e.status = 'active'
            AND e.pinned = 0
            AND e.scope_kind = 'space'
            AND e.space_id = ${spaceId}
            AND (e.expires_at IS NULL OR e.expires_at > ${now})
          ORDER BY e.hit_count DESC, e.updated_at DESC, e.position DESC
          LIMIT 24
        `.pipe(Effect.orDie);
        for (const row of recentSpaceRows) {
          if (spaceMemories.length >= 15) break;
          const entry = entryFromRow(row);
          if (seenSpaceIds.has(entry.id) || !access.canReadEntry(entry).allowed) continue;
          seenSpaceIds.add(entry.id);
          spaceMemories.push(entry);
        }
      }
    }

    const botRows = yield* sql<EntryRow>`
      SELECT ${columns} FROM silan_memory_entries e
      WHERE e.environment_id = ${owner.environmentId}
        AND e.owner_scope = ${owner.ownerScope}
        AND e.status = 'active'
        AND e.bot_id = ${access.botId}
        AND (
          e.scope_kind = 'bot'
          ${
            access.isCurrentSpaceMember && spaceId !== null
              ? sql`OR (e.scope_kind = 'botInSpace' AND e.space_id = ${spaceId})`
              : sql``
          }
        )
        AND (e.expires_at IS NULL OR e.expires_at > ${now})
      ORDER BY (e.scope_kind = 'botInSpace') DESC, e.hit_count DESC, e.updated_at DESC, e.position DESC
      LIMIT 16
    `.pipe(Effect.orDie);
    for (const row of botRows) {
      if (botMemories.length >= 10) break;
      const entry = entryFromRow(row);
      if (seenBotIds.has(entry.id) || !access.canReadEntry(entry).allowed) continue;
      seenBotIds.add(entry.id);
      botMemories.push(entry);
    }

    const skillNoteSections = access.readableNoteIds.skillNoteId
      ? yield* loadLiveNoteSections(sql, owner, {
          objectId: access.readableNoteIds.skillNoteId,
          noteRole: "botSkill",
          botId: access.botId,
          syncIndex: true,
        })
      : [];

    const effectiveRulesNoteId =
      access.readableNoteIds.spaceRulesNoteId ??
      (spaceId === null ? (input.projectRulesNoteId ?? null) : null);
    const spaceRulesSections = effectiveRulesNoteId
      ? yield* loadLiveNoteSections(sql, owner, {
          objectId: effectiveRulesNoteId,
          noteRole: "spaceRules",
          spaceId: access.isCurrentSpaceMember ? spaceId : null,
          syncIndex: access.isCurrentSpaceMember && spaceId !== null,
        })
      : [];

    const grantedMemories = access.grantedEntries.flatMap((entry) => {
      const grant = access.grantByMemoryId.get(entry.id);
      return grant ? [{ entry, grant }] : [];
    });

    return {
      access,
      pinnedRules,
      spaceMemories,
      botMemories,
      grantedMemories,
      skillNoteSections,
      spaceRulesSections,
    };
  });

  const searchBotMemories = Effect.fn("SilanMemoryStore.searchBotMemories")(function* (
    owner: SilanMemoryOwner,
    input: SilanResolveBotMemoryAccessInput & {
      readonly conversationId?: SilanConversationId | null | undefined;
      readonly query: string;
      readonly limit?: number | undefined;
    },
  ): Effect.fn.Return<SilanBotMemorySearchResult> {
    const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
    const limit = Math.min(Math.max(1, input.limit ?? 12), 25);
    const access = yield* deps.resolveBotMemoryAccess(owner, { ...input, now });
    if (!access.active) return { memories: [], noteSections: [] };

    const hits = yield* deps.searchDetailed(owner, {
      query: input.query,
      actor: access.actor,
      limit,
      now,
    });
    const memories: Array<SilanBotMemorySearchResult["memories"][number]> = [];
    const seenIds = new Set<SilanMemoryId>();
    const accessLogs: SilanMemoryAccessLogInput[] = [];

    for (const hit of hits) {
      const decision = access.canReadEntry(hit.entry);
      if (!decision.allowed) continue;
      seenIds.add(hit.entry.id);
      memories.push({
        id: hit.entry.id,
        revision: hit.entry.revision,
        scope: hit.entry.scope,
        kind: hit.entry.kind,
        summary: hit.entry.summary,
        updatedAt: hit.entry.updatedAt,
        via: decision.via,
        ...(decision.grantId ? { grantId: decision.grantId } : {}),
      });
      accessLogs.push({
        actorKind: "bot",
        botId: access.botId,
        conversationId: input.conversationId ?? null,
        workId: access.workId,
        threadId: access.threadId,
        memoryId: hit.entry.id,
        memoryRevision: hit.entry.revision,
        layer: "L1",
        accessKind: "searched",
        grantId: decision.grantId ?? null,
        sourceSpaceId: entrySpaceId(hit.entry.scope),
        targetSpaceId: access.spaceId,
        createdAt: now,
      });
    }

    for (const entry of access.grantedEntries) {
      if (memories.length >= limit || seenIds.has(entry.id)) continue;
      if (scoreTextMatch(input.query, `${entry.summary} ${entry.body}`) <= 0) continue;
      const decision = access.canReadEntry(entry);
      if (!decision.allowed) continue;
      seenIds.add(entry.id);
      memories.push({
        id: entry.id,
        revision: entry.revision,
        scope: entry.scope,
        kind: entry.kind,
        summary: entry.summary,
        updatedAt: entry.updatedAt,
        via: decision.via,
        ...(decision.grantId ? { grantId: decision.grantId } : {}),
      });
      accessLogs.push({
        actorKind: "bot",
        botId: access.botId,
        conversationId: input.conversationId ?? null,
        workId: access.workId,
        threadId: access.threadId,
        memoryId: entry.id,
        memoryRevision: entry.revision,
        layer: "L1",
        accessKind: "searched",
        grantId: decision.grantId ?? null,
        sourceSpaceId: entrySpaceId(entry.scope),
        targetSpaceId: access.spaceId,
        createdAt: now,
      });
    }

    const allNoteSections: SilanNoteSectionDetail[] = [];
    if (access.readableNoteIds.skillNoteId) {
      allNoteSections.push(
        ...(yield* loadLiveNoteSections(sql, owner, {
          objectId: access.readableNoteIds.skillNoteId,
          noteRole: "botSkill",
          botId: access.botId,
        })),
      );
    }
    if (access.readableNoteIds.spaceRulesNoteId && access.isCurrentSpaceMember) {
      allNoteSections.push(
        ...(yield* loadLiveNoteSections(sql, owner, {
          objectId: access.readableNoteIds.spaceRulesNoteId,
          noteRole: "spaceRules",
          spaceId: access.spaceId,
        })),
      );
    }
    const matchedSections = allNoteSections
      .map((section) => ({
        section,
        score: scoreTextMatch(
          input.query,
          `${section.heading} ${section.preview} ${section.markdown}`,
        ),
      }))
      .filter((item) => item.score > 0)
      .toSorted((a, b) => b.score - a.score)
      .slice(0, 8)
      .map(({ section }) => section);

    for (const section of matchedSections) {
      accessLogs.push({
        actorKind: "bot",
        botId: access.botId,
        conversationId: input.conversationId ?? null,
        workId: access.workId,
        threadId: access.threadId,
        noteObjectId: section.objectId,
        noteSectionId: section.sectionId,
        layer: "L1",
        accessKind: "searched",
        sourceSpaceId: section.spaceId,
        targetSpaceId: access.spaceId,
        createdAt: now,
      });
    }

    if (accessLogs.length > 0) {
      yield* deps.recordAccesses(owner, accessLogs);
    }

    return {
      memories,
      noteSections: matchedSections.map((section) => ({
        objectId: section.objectId,
        noteRole: section.noteRole,
        sectionId: section.sectionId,
        heading: section.heading,
        preview: section.preview,
        byteLength: section.byteLength,
      })),
    };
  });

  const openBotMemories = Effect.fn("SilanMemoryStore.openBotMemories")(function* (
    owner: SilanMemoryOwner,
    input: SilanResolveBotMemoryAccessInput & {
      readonly conversationId?: SilanConversationId | null | undefined;
      readonly memoryIds?: ReadonlyArray<SilanMemoryId> | undefined;
      readonly noteObjectId?: SilanWorkObjectId | undefined;
      readonly noteSectionId?: string | undefined;
    },
  ): Effect.fn.Return<SilanBotMemoryOpenResult> {
    const now = input.now ?? DateTime.formatIso(yield* DateTime.now);
    const access = yield* deps.resolveBotMemoryAccess(owner, { ...input, now });
    const requestedIds = [...new Set(input.memoryIds ?? [])].slice(0, 8);
    const entries: Array<SilanBotMemoryOpenResult["entries"][number]> = [];
    const notFound: string[] = [];
    const denied: Array<{ readonly id: string; readonly reason: SilanMemoryAccessDenialReason }> =
      [];
    const accessLogs: SilanMemoryAccessLogInput[] = [];

    if (!access.active) {
      for (const id of requestedIds) denied.push({ id, reason: "scopeRestricted" });
      if (input.noteObjectId !== undefined) {
        denied.push({ id: input.noteObjectId, reason: "scopeRestricted" });
      }
      return { entries, notFound, denied };
    }

    if (requestedIds.length > 0) {
      const rows = yield* sql<EntryRow>`
        SELECT ${columns} FROM silan_memory_entries e
        WHERE e.environment_id = ${owner.environmentId}
          AND e.owner_scope = ${owner.ownerScope}
          AND e.memory_id IN ${sql.in(requestedIds)}
      `.pipe(Effect.orDie);
      const byId = new Map(rows.map((row) => [SilanMemoryId.make(row.id), entryFromRow(row)]));
      for (const id of requestedIds) {
        const entry = byId.get(id);
        if (!entry) {
          notFound.push(id);
          continue;
        }
        const decision = access.canReadEntry(entry);
        if (!decision.allowed) {
          denied.push({ id, reason: decision.reason });
          continue;
        }
        entries.push({
          entry,
          via: decision.via,
          ...(decision.grantId ? { grantId: decision.grantId } : {}),
        });
        accessLogs.push({
          actorKind: "bot",
          botId: access.botId,
          conversationId: input.conversationId ?? null,
          workId: access.workId,
          threadId: access.threadId,
          memoryId: entry.id,
          memoryRevision: entry.revision,
          layer: "L2",
          accessKind: "opened",
          grantId: decision.grantId ?? null,
          sourceSpaceId: entrySpaceId(entry.scope),
          targetSpaceId: access.spaceId,
          createdAt: now,
        });
      }
      if (entries.length > 0) {
        yield* deps.touchUsed(
          owner,
          entries.map(({ entry }) => entry.id),
          now,
        );
      }
    }

    let noteSection: SilanNoteSectionDetail | undefined;
    if (input.noteObjectId !== undefined) {
      const isSkillNote =
        access.readableNoteIds.skillNoteId !== null &&
        input.noteObjectId === access.readableNoteIds.skillNoteId;
      const isSpaceRulesNote =
        access.isCurrentSpaceMember &&
        access.readableNoteIds.spaceRulesNoteId !== null &&
        input.noteObjectId === access.readableNoteIds.spaceRulesNoteId;
      if (!isSkillNote && !isSpaceRulesNote) {
        denied.push({
          id: input.noteObjectId,
          reason: access.isCurrentSpaceMember ? "scopeRestricted" : "notSpaceMember",
        });
      } else {
        const sections = yield* loadLiveNoteSections(sql, owner, {
          objectId: input.noteObjectId,
          noteRole: isSkillNote ? "botSkill" : "spaceRules",
          botId: isSkillNote ? access.botId : null,
          spaceId: isSpaceRulesNote ? access.spaceId : null,
        });
        const targetId = input.noteSectionId ?? "root";
        const matched =
          sections.find((s) => s.sectionId === targetId) ??
          (input.noteSectionId === undefined ? sections[0] : undefined);
        if (!matched) {
          notFound.push(`${input.noteObjectId}#${targetId}`);
        } else {
          noteSection = matched;
          accessLogs.push({
            actorKind: "bot",
            botId: access.botId,
            conversationId: input.conversationId ?? null,
            workId: access.workId,
            threadId: access.threadId,
            noteObjectId: matched.objectId,
            noteSectionId: matched.sectionId,
            layer: "L2",
            accessKind: "opened",
            sourceSpaceId: matched.spaceId,
            targetSpaceId: access.spaceId,
            createdAt: now,
          });
        }
      }
    }

    if (accessLogs.length > 0) {
      yield* deps.recordAccesses(owner, accessLogs);
    }

    return {
      entries,
      ...(noteSection ? { noteSection } : {}),
      notFound,
      denied,
    };
  });

  return {
    loadBotDisclosureBundle,
    searchBotMemories,
    openBotMemories,
  };
}
