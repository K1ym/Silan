import type { EnvironmentId } from "@t3tools/contracts";
import type { SilanConversationId } from "@t3tools/contracts/silan/domain";
import {
  INITIAL_SILAN_COMPOSER_OVERRIDE_STATE,
  type SilanComposerOverrideState,
} from "../../../components/silan/silanComposerPill.logic";

const composerOverridesByScope = new Map<string, SilanComposerOverrideState>();

export function composerOverrideScopeKey(
  environmentId: EnvironmentId,
  conversationId: SilanConversationId | null,
): string {
  return `${environmentId}:${conversationId ?? "__draft__"}`;
}

export function readComposerOverrideState(scopeKey: string): SilanComposerOverrideState {
  return composerOverridesByScope.get(scopeKey) ?? INITIAL_SILAN_COMPOSER_OVERRIDE_STATE;
}

export function writeComposerOverrideState(
  scopeKey: string,
  state: SilanComposerOverrideState,
): void {
  composerOverridesByScope.set(scopeKey, state);
}

export function deleteComposerOverrideState(scopeKey: string): void {
  composerOverridesByScope.delete(scopeKey);
}
