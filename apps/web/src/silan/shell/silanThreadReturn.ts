import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import type {
  SilanBotGroupId,
  SilanBotId,
  SilanBotThreadAssignment,
} from "@t3tools/contracts/silan/bots";
import type { SilanConversationId } from "@t3tools/contracts/silan/domain";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../../rpc/atomRegistry";

export type SilanThreadReturnOrigin =
  | {
      readonly kind: "topic";
      readonly explicitEnvironmentId?: EnvironmentId | undefined;
      readonly conversationId?: SilanConversationId | undefined;
    }
  | {
      readonly kind: "group";
      readonly explicitEnvironmentId?: EnvironmentId | undefined;
      readonly groupId: SilanBotGroupId;
    }
  | {
      readonly kind: "bot";
      readonly explicitEnvironmentId?: EnvironmentId | undefined;
      readonly botId: SilanBotId;
    };

export interface SilanConversationScrollSnapshot {
  readonly scrollTop: number;
  readonly followBottom: boolean;
}

export function silanConversationScrollKey(
  environmentId: EnvironmentId,
  conversationId: SilanConversationId | null | undefined,
): string {
  return `${environmentId}:${conversationId ?? "__draft__"}`;
}

export const silanThreadReturnByThreadKeyAtom = Atom.make<
  ReadonlyMap<string, SilanThreadReturnOrigin>
>(new Map()).pipe(Atom.keepAlive, Atom.withLabel("silan-thread-return-by-key"));

const silanConversationScrollByKey = new Map<string, SilanConversationScrollSnapshot>();

export function rememberSilanThreadReturnOrigin(
  threadRef: ScopedThreadRef,
  origin: SilanThreadReturnOrigin,
): void {
  const key = scopedThreadKey(threadRef);
  const current = appAtomRegistry.get(silanThreadReturnByThreadKeyAtom);
  const next = new Map(current);
  next.set(key, origin);
  appAtomRegistry.set(silanThreadReturnByThreadKeyAtom, next);
}

export function saveSilanConversationScroll(
  environmentId: EnvironmentId,
  conversationId: SilanConversationId | null | undefined,
  snapshot: SilanConversationScrollSnapshot,
): void {
  silanConversationScrollByKey.set(
    silanConversationScrollKey(environmentId, conversationId),
    snapshot,
  );
}

export function readSilanConversationScroll(
  environmentId: EnvironmentId,
  conversationId: SilanConversationId | null | undefined,
): SilanConversationScrollSnapshot | undefined {
  return silanConversationScrollByKey.get(
    silanConversationScrollKey(environmentId, conversationId),
  );
}

function captureMountedSilanConversationScroll(
  environmentId: EnvironmentId,
  conversationId: SilanConversationId | null | undefined,
): void {
  if (typeof document === "undefined") return;
  const viewports = document.querySelectorAll<HTMLElement>("[data-silan-conversation-viewport]");
  const expectedConversationAttr = conversationId ?? "";
  for (const element of viewports) {
    if (
      element.dataset.silanConversationEnvironment === environmentId &&
      element.dataset.silanConversationViewport === expectedConversationAttr &&
      element.clientHeight > 0
    ) {
      const atBottom = element.scrollHeight - element.clientHeight - element.scrollTop < 48;
      saveSilanConversationScroll(environmentId, conversationId, {
        scrollTop: element.scrollTop,
        followBottom: atBottom,
      });
      return;
    }
  }
}

export function recordSilanExpandToThread(input: {
  readonly threadRef: ScopedThreadRef;
  readonly origin: SilanThreadReturnOrigin;
  readonly scrollEnvironmentId?: EnvironmentId | null | undefined;
}): void {
  const resolvedEnvId = input.scrollEnvironmentId ?? input.threadRef.environmentId;
  if (input.origin.kind === "topic") {
    captureMountedSilanConversationScroll(resolvedEnvId, input.origin.conversationId);
  }
  rememberSilanThreadReturnOrigin(input.threadRef, input.origin);
}

export function resetSilanThreadReturnStateForTests(): void {
  silanConversationScrollByKey.clear();
  appAtomRegistry.set(silanThreadReturnByThreadKeyAtom, new Map());
}

export function resolveSilanThreadReturnOrigin(input: {
  readonly threadRef: ScopedThreadRef;
  readonly rememberedByThreadKey: ReadonlyMap<string, SilanThreadReturnOrigin>;
  readonly works: ReadonlyArray<SilanWork>;
  readonly threadAssignments?: ReadonlyArray<SilanBotThreadAssignment> | undefined;
  readonly fallbackExplicitEnvironmentId?: EnvironmentId | undefined;
  readonly fallbackConversationId?: SilanConversationId | undefined;
}): SilanThreadReturnOrigin {
  const remembered = input.rememberedByThreadKey.get(scopedThreadKey(input.threadRef));
  if (remembered) {
    return remembered;
  }

  const envField =
    input.fallbackExplicitEnvironmentId === undefined
      ? {}
      : { explicitEnvironmentId: input.fallbackExplicitEnvironmentId };

  const matchingWork = input.works.find(
    (work) => work.delegation?.threadId === input.threadRef.threadId,
  );
  if (matchingWork) {
    return {
      kind: "topic",
      ...envField,
      conversationId: matchingWork.conversationId,
    };
  }

  const matchingAssignment = input.threadAssignments?.find(
    (assignment) => assignment.threadId === input.threadRef.threadId,
  );
  if (matchingAssignment) {
    if (matchingAssignment.groupId !== null) {
      return {
        kind: "group",
        ...envField,
        groupId: matchingAssignment.groupId,
      };
    }
    if (matchingAssignment.conversationId !== null) {
      return {
        kind: "topic",
        ...envField,
        conversationId: matchingAssignment.conversationId,
      };
    }
    return {
      kind: "bot",
      ...envField,
      botId: matchingAssignment.botId,
    };
  }

  return {
    kind: "topic",
    ...envField,
    ...(input.fallbackConversationId === undefined
      ? {}
      : { conversationId: input.fallbackConversationId }),
  };
}
