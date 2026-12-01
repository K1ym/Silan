import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";

interface ArchivedSpaceRow {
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

export function archivedSpaceKey(environmentId: EnvironmentId, spaceId: string): string {
  return `${environmentId}:${spaceId}`;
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

export function countVisibleArchivedItems(input: {
  readonly spaceKeys: ReadonlyArray<string>;
  readonly threadKeys: ReadonlyArray<string>;
  readonly collapsedKeys: ReadonlySet<string>;
}): {
  readonly visibleSpaceCount: number;
  readonly visibleThreadCount: number;
  readonly totalVisibleCount: number;
} {
  let visibleSpaceCount = 0;
  for (const key of input.spaceKeys) {
    if (!input.collapsedKeys.has(key)) visibleSpaceCount += 1;
  }
  let visibleThreadCount = 0;
  for (const key of input.threadKeys) {
    if (!input.collapsedKeys.has(key)) visibleThreadCount += 1;
  }
  return {
    visibleSpaceCount,
    visibleThreadCount,
    totalVisibleCount: visibleSpaceCount + visibleThreadCount,
  };
}
