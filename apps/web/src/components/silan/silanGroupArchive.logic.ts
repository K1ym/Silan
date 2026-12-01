import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanBotGroupId } from "@t3tools/contracts/silan/bots";

interface DeferredGroupArchiveRegistry {
  readonly isPending: (environmentId: EnvironmentId, groupId: SilanBotGroupId) => boolean;
  readonly begin: (environmentId: EnvironmentId, groupId: SilanBotGroupId) => boolean;
  readonly finish: (environmentId: EnvironmentId, groupId: SilanBotGroupId) => void;
}

function groupArchiveKey(environmentId: EnvironmentId, groupId: SilanBotGroupId): string {
  return `${environmentId}:${groupId}`;
}

export function createDeferredGroupArchiveRegistry(): DeferredGroupArchiveRegistry {
  const pending = new Set<string>();
  return {
    isPending: (environmentId, groupId) => pending.has(groupArchiveKey(environmentId, groupId)),
    begin: (environmentId, groupId) => {
      const key = groupArchiveKey(environmentId, groupId);
      if (pending.has(key)) return false;
      pending.add(key);
      return true;
    },
    finish: (environmentId, groupId) => {
      pending.delete(groupArchiveKey(environmentId, groupId));
    },
  };
}

export const deferredGroupArchiveRegistry = createDeferredGroupArchiveRegistry();
