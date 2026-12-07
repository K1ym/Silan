import type {
  SilanBotProjectRole,
  SilanBotRosterEntry,
  SilanBotRunner,
  SilanBotSpaceMembershipPatch,
  SilanBotTenancy,
} from "@t3tools/contracts/silan/bots";
import type { SilanSpaceId } from "@t3tools/contracts/silan/domain";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";

import { type ProviderInstanceEntry } from "../../providerInstances";
import { resolveProposalSuggestedSpaces } from "./BotProposalAndKeepDialogs";
import { type DraftSpaceMembershipRow } from "./CreateBotFormFields";
import { buildRunnerOptions, type SilanModelRunnerOptionConfig } from "./SilanBotAvatar";

export function pickDefaultBotRunner(
  entries: ReadonlyArray<ProviderInstanceEntry>,
  silanModel?: SilanModelRunnerOptionConfig,
): SilanBotRunner | null {
  const options = buildRunnerOptions(entries, silanModel);
  const first = options[0];
  return first ? first.runner : null;
}

export function buildInitialBotSpaceRows(input: {
  readonly proposalBot: SilanBotRosterEntry | null | undefined;
  readonly spaces: ReadonlyArray<SilanSpaceEntry>;
  readonly initialSpaceId: SilanSpaceId | null | undefined;
  readonly defaultRole: SilanBotProjectRole;
}): ReadonlyArray<DraftSpaceMembershipRow> {
  if (input.proposalBot) {
    const resolved = resolveProposalSuggestedSpaces(input.proposalBot, input.spaces);
    if (resolved.length > 0) {
      return resolved.map((item) => ({
        rowKey: `suggested:${item.spaceId}`,
        spaceId: item.spaceId,
        role: item.role,
      }));
    }
    if (input.proposalBot.spaceId) {
      return [
        {
          rowKey: `bound:${input.proposalBot.spaceId}`,
          spaceId: input.proposalBot.spaceId,
          role: "member",
        },
      ];
    }
    return [];
  }
  if (input.initialSpaceId) {
    const matched = input.spaces.find((s) => s.id === input.initialSpaceId);
    if (matched) {
      return [
        {
          rowKey: `initial:${matched.id}`,
          spaceId: matched.id,
          role: input.defaultRole,
        },
      ];
    }
  }
  return [];
}

export function buildSpaceMembershipPatches(
  visibleSpaceRows: ReadonlyArray<DraftSpaceMembershipRow>,
  tenancy: SilanBotTenancy,
): {
  readonly spaceMembershipPatches: ReadonlyArray<SilanBotSpaceMembershipPatch>;
  readonly boundSpaceId: SilanSpaceId | null;
} {
  const dedupedBySpace = new Map<SilanSpaceId, SilanBotSpaceMembershipPatch>();
  for (const row of visibleSpaceRows) {
    dedupedBySpace.set(row.spaceId, {
      spaceId: row.spaceId,
      role: row.role,
      access: row.role === "reviewer" ? "readOnly" : "workspaceWrite",
    });
  }
  const spaceMembershipPatches = [...dedupedBySpace.values()];
  const boundSpaceId: SilanSpaceId | null =
    tenancy === "temporary" ? (spaceMembershipPatches[0]?.spaceId ?? null) : null;
  return { spaceMembershipPatches, boundSpaceId };
}
