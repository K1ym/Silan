import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanConversationId } from "@t3tools/contracts/silan/domain";

/**
 * Every in-app Silan navigation carries the machine the user chose. Pass the explicit
 * (URL) environment, not the resolved one, so the local default stays implicit.
 */
export function silanEnvironmentSearch(explicitEnvironmentId: EnvironmentId | undefined): {
  readonly environmentId?: EnvironmentId;
} {
  return explicitEnvironmentId === undefined ? {} : { environmentId: explicitEnvironmentId };
}

/** Settings routes use `machine` to scope to a specific environment. */
export function silanSettingsSearch(explicitEnvironmentId: EnvironmentId | undefined): {
  readonly machine?: string;
} {
  return explicitEnvironmentId === undefined ? {} : { machine: explicitEnvironmentId };
}

/** `/` is the canonical chat entry; `/silan` only stays as an alias for old links. */
export function silanHomeSearch(input: {
  readonly explicitEnvironmentId: EnvironmentId | undefined;
  readonly conversationId?: SilanConversationId | undefined;
}): { readonly environmentId?: EnvironmentId; readonly conversationId?: SilanConversationId } {
  return {
    ...silanEnvironmentSearch(input.explicitEnvironmentId),
    ...(input.conversationId === undefined ? {} : { conversationId: input.conversationId }),
  };
}
