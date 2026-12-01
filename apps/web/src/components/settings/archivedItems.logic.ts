import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanBotGroup, SilanBotId, SilanBotRosterEntry } from "@t3tools/contracts/silan/bots";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";

export interface ArchivedSpaceRow {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly space: SilanSpaceEntry;
}

interface ArchivedSpaceSource {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly entries: ReadonlyArray<SilanSpaceEntry>;
}

export type ArchivedCompanionRow =
  | {
      readonly kind: "bot";
      readonly key: string;
      readonly environmentId: EnvironmentId;
      readonly environmentLabel: string;
      readonly updatedAt: string;
      readonly id: string;
      readonly bot: SilanBotRosterEntry;
    }
  | {
      readonly kind: "group";
      readonly key: string;
      readonly environmentId: EnvironmentId;
      readonly environmentLabel: string;
      readonly updatedAt: string;
      readonly id: string;
      readonly group: SilanBotGroup;
      readonly botsById: ReadonlyMap<SilanBotId, SilanBotRosterEntry>;
    };

interface ArchivedCompanionSource {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly bots: ReadonlyArray<SilanBotRosterEntry>;
  readonly groups: ReadonlyArray<SilanBotGroup>;
}

export function archivedSpaceKey(environmentId: EnvironmentId, spaceId: string): string {
  return `${environmentId}:${spaceId}`;
}

export function archivedBotKey(environmentId: EnvironmentId, botId: string): string {
  return `${environmentId}:bot:${botId}`;
}

export function archivedGroupKey(environmentId: EnvironmentId, groupId: string): string {
  return `${environmentId}:group:${groupId}`;
}

export function selectSetAsideSpaces(
  sources: ReadonlyArray<ArchivedSpaceSource>,
): ReadonlyArray<ArchivedSpaceRow> {
  const rows: ArchivedSpaceRow[] = [];
  for (const source of sources) {
    for (const space of source.entries) {
      // Unadopted abandoned entries are dismissed space proposals, not user spaces.
      if (space.status !== "abandoned" || !space.adopted) continue;
      rows.push({
        key: archivedSpaceKey(source.environmentId, space.id),
        environmentId: source.environmentId,
        environmentLabel: source.environmentLabel,
        space,
      });
    }
  }
  return rows.toSorted(
    (left, right) =>
      right.space.updatedAt.localeCompare(left.space.updatedAt) ||
      right.space.id.localeCompare(left.space.id),
  );
}

export function selectArchivedCompanions(
  sources: ReadonlyArray<ArchivedCompanionSource>,
): ReadonlyArray<ArchivedCompanionRow> {
  const rows: ArchivedCompanionRow[] = [];
  for (const source of sources) {
    const botsById = new Map(source.bots.map((bot) => [bot.id, bot] as const));
    for (const bot of source.bots) {
      if (bot.lifecycle !== "archived") continue;
      // Rejected or undecided proposals were never accepted active Bots.
      if (bot.proposal !== null && bot.proposal.decision !== "accepted") continue;
      rows.push({
        kind: "bot",
        key: archivedBotKey(source.environmentId, bot.id),
        environmentId: source.environmentId,
        environmentLabel: source.environmentLabel,
        updatedAt: bot.updatedAt,
        id: bot.id,
        bot,
      });
    }
    for (const group of source.groups) {
      if (group.lifecycle !== "archived") continue;
      rows.push({
        kind: "group",
        key: archivedGroupKey(source.environmentId, group.id),
        environmentId: source.environmentId,
        environmentLabel: source.environmentLabel,
        updatedAt: group.updatedAt,
        id: group.id,
        group,
        botsById,
      });
    }
  }
  return rows.toSorted(
    (left, right) =>
      right.updatedAt.localeCompare(left.updatedAt) || right.id.localeCompare(left.id),
  );
}

export function countVisibleArchivedItems(input: {
  readonly spaceKeys: ReadonlyArray<string>;
  readonly companionKeys: ReadonlyArray<string>;
  readonly threadKeys: ReadonlyArray<string>;
  readonly collapsedKeys: ReadonlySet<string>;
}): {
  readonly visibleSpaceCount: number;
  readonly visibleCompanionCount: number;
  readonly visibleThreadCount: number;
  readonly totalVisibleCount: number;
} {
  let visibleSpaceCount = 0;
  for (const key of input.spaceKeys) {
    if (!input.collapsedKeys.has(key)) visibleSpaceCount += 1;
  }
  let visibleCompanionCount = 0;
  for (const key of input.companionKeys) {
    if (!input.collapsedKeys.has(key)) visibleCompanionCount += 1;
  }
  let visibleThreadCount = 0;
  for (const key of input.threadKeys) {
    if (!input.collapsedKeys.has(key)) visibleThreadCount += 1;
  }
  return {
    visibleSpaceCount,
    visibleCompanionCount,
    visibleThreadCount,
    totalVisibleCount: visibleSpaceCount + visibleCompanionCount + visibleThreadCount,
  };
}

export function summarizeQuietSetAsideSpaces(input: {
  readonly spaceKeys: ReadonlyArray<string>;
  readonly collapsedKeys: ReadonlySet<string>;
  readonly retainedCount: number;
}): {
  readonly visibleCount: number;
  readonly showRow: boolean;
} {
  let visibleCount = 0;
  for (const key of input.spaceKeys) {
    if (!input.collapsedKeys.has(key)) visibleCount += 1;
  }
  return {
    visibleCount,
    showRow: visibleCount > 0 || input.retainedCount > 0,
  };
}

export function summarizeQuietArchivedCompanions(input: {
  readonly rows: ReadonlyArray<Pick<ArchivedCompanionRow, "kind" | "key">>;
  readonly collapsedKeys: ReadonlySet<string>;
  readonly retainedCount: number;
}): {
  readonly visibleBotCount: number;
  readonly visibleGroupCount: number;
  readonly totalVisibleCount: number;
  readonly showRow: boolean;
} {
  let visibleBotCount = 0;
  let visibleGroupCount = 0;
  for (const row of input.rows) {
    if (input.collapsedKeys.has(row.key)) continue;
    if (row.kind === "bot") visibleBotCount += 1;
    else visibleGroupCount += 1;
  }
  const totalVisibleCount = visibleBotCount + visibleGroupCount;
  return {
    visibleBotCount,
    visibleGroupCount,
    totalVisibleCount,
    showRow: totalVisibleCount > 0 || input.retainedCount > 0,
  };
}
