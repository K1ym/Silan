import type { CollaboratorPresence, SpaceRoster, SpaceSummary } from "../core/types.ts";

export const localSpaces: Record<string, SpaceSummary> = {};
export const localRosters: Record<string, SpaceRoster> = {};
export const localPresence: { presence: CollaboratorPresence[] } = { presence: [] };
