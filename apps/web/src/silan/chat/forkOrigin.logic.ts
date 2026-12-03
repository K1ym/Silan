import type {
  SilanConversation,
  SilanConversationForkOrigin,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";

type SilanForkOriginSpaceLabel =
  | { readonly kind: "otherTopics" }
  | { readonly kind: "space"; readonly spaceId: SilanSpaceId; readonly title: string };

type SilanForkOriginView =
  | {
      readonly kind: "deleted";
      readonly origin: SilanConversationForkOrigin;
      readonly clickable: false;
    }
  | {
      readonly kind: "inaccessible";
      readonly origin: SilanConversationForkOrigin;
      readonly clickable: false;
    }
  | {
      readonly kind: "fallback";
      readonly origin: SilanConversationForkOrigin;
      readonly clickable: true;
    }
  | {
      readonly kind: "active" | "archived";
      readonly origin: SilanConversationForkOrigin;
      readonly clickable: true;
      readonly title: string | null;
      readonly sameSpace: boolean;
      readonly sourceSpaceId: SilanSpaceId | null;
      readonly sourceSpaceLabel: SilanForkOriginSpaceLabel | null;
    };

interface ResolveSilanForkOriginInput {
  readonly conversation: Pick<
    SilanConversation,
    "spaceId" | "forkedFrom" | "forkOriginSummary"
  > | null;
  readonly cachedSourceConversation?:
    | Pick<SilanConversation, "id" | "title" | "spaceId" | "lifecycle">
    | null
    | undefined;
  readonly spacesById: ReadonlyMap<SilanSpaceId, { readonly title: string }>;
}

export function resolveSilanForkOriginState(
  input: ResolveSilanForkOriginInput,
): SilanForkOriginView | null {
  const { conversation, cachedSourceConversation, spacesById } = input;
  const origin = conversation?.forkedFrom;
  if (!conversation || !origin) return null;

  const summary = conversation.forkOriginSummary ?? null;
  if (summary?.status === "deleted") {
    return { kind: "deleted", origin, clickable: false };
  }
  if (summary?.status === "inaccessible") {
    return { kind: "inaccessible", origin, clickable: false };
  }

  const cached = cachedSourceConversation ?? null;
  if (summary === null && cached === null) {
    return { kind: "fallback", origin, clickable: true };
  }

  const status: "active" | "archived" =
    summary?.status === "archived" || cached?.lifecycle === "archived" ? "archived" : "active";
  const title = cached !== null ? cached.title : (summary?.title ?? null);
  const sourceSpaceId = cached !== null ? (cached.spaceId ?? null) : (summary?.spaceId ?? null);
  const currentSpaceId = conversation.spaceId ?? null;
  const sameSpace = sourceSpaceId === currentSpaceId;

  let sourceSpaceLabel: SilanForkOriginSpaceLabel | null = null;
  if (!sameSpace) {
    if (sourceSpaceId === null) {
      sourceSpaceLabel = { kind: "otherTopics" };
    } else {
      const space = spacesById.get(sourceSpaceId);
      if (space) {
        sourceSpaceLabel = { kind: "space", spaceId: sourceSpaceId, title: space.title };
      }
    }
  }

  return {
    kind: status,
    origin,
    clickable: true,
    title,
    sameSpace,
    sourceSpaceId,
    sourceSpaceLabel,
  };
}

type SilanForkSidebarHint =
  | { readonly kind: "deleted" }
  | { readonly kind: "inaccessible" }
  | { readonly kind: "title"; readonly title: string | null }
  | { readonly kind: "fallback" };

export function resolveSilanForkSidebarHint(
  conversation: Pick<SilanConversation, "forkedFrom" | "forkOriginSummary">,
  cachedSourceConversation?: Pick<SilanConversation, "title"> | null,
): SilanForkSidebarHint | null {
  if (!conversation.forkedFrom) return null;
  const summary = conversation.forkOriginSummary ?? null;
  if (summary?.status === "deleted") return { kind: "deleted" };
  if (summary?.status === "inaccessible") return { kind: "inaccessible" };
  if (cachedSourceConversation) {
    return { kind: "title", title: cachedSourceConversation.title };
  }
  if (summary) {
    return { kind: "title", title: summary.title };
  }
  return { kind: "fallback" };
}
