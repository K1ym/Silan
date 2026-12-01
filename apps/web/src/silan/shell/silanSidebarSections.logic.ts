import type {
  SilanSidebarBotRow,
  SilanSidebarGroupRow,
  SilanSidebarHelpingItem,
} from "@t3tools/client-runtime/state/silan";

interface PartitionedSilanSidebarCompanions {
  readonly spaceGroupsBySpaceId: ReadonlyMap<string, ReadonlyArray<SilanSidebarGroupRow>>;
  readonly standaloneGroups: ReadonlyArray<SilanSidebarGroupRow>;
  readonly temporaryBots: ReadonlyArray<SilanSidebarBotRow>;
}

export function partitionSilanSidebarCompanions(input: {
  readonly helpingItems: ReadonlyArray<SilanSidebarHelpingItem>;
  readonly groupSpaceIdById: ReadonlyMap<string, string | null>;
  readonly visibleSpaceIds: ReadonlySet<string>;
}): PartitionedSilanSidebarCompanions {
  const spaceGroupsBySpaceId = new Map<string, SilanSidebarGroupRow[]>();
  const standaloneGroups: SilanSidebarGroupRow[] = [];
  const temporaryBots: SilanSidebarBotRow[] = [];

  for (const item of input.helpingItems) {
    if (item.kind === "temporaryBot") {
      temporaryBots.push(item.bot);
      continue;
    }
    const boundSpaceId = input.groupSpaceIdById.get(item.group.id) ?? null;
    if (boundSpaceId !== null && input.visibleSpaceIds.has(boundSpaceId)) {
      const existing = spaceGroupsBySpaceId.get(boundSpaceId);
      if (existing) existing.push(item.group);
      else spaceGroupsBySpaceId.set(boundSpaceId, [item.group]);
    } else {
      standaloneGroups.push(item.group);
    }
  }

  return {
    spaceGroupsBySpaceId,
    standaloneGroups,
    temporaryBots,
  };
}

type FirstCompanionSection = "groups" | "helpingOut" | "categories" | "empty";

export function resolveFirstCompanionSection(input: {
  readonly hasStandaloneGroups: boolean;
  readonly hasTemporaryBots: boolean;
  readonly hasCategories: boolean;
}): FirstCompanionSection {
  if (input.hasStandaloneGroups) return "groups";
  if (input.hasTemporaryBots) return "helpingOut";
  if (input.hasCategories) return "categories";
  return "empty";
}
