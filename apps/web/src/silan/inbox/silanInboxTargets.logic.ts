import type { SilanBotGroupId, SilanBotId } from "@t3tools/contracts/silan/bots";
import type { SilanConversationId, SilanSpaceId } from "@t3tools/contracts/silan/domain";

import type {
  SilanInboxCardButton,
  SilanInboxSourceLink,
  SilanInboxSpaceBadge,
} from "./silanInbox.logic";

export function resolveInboxThreadSilanDestination(input: {
  readonly title: string;
  readonly conversationId: SilanConversationId | null;
  readonly conversationTitle: string | null | undefined;
  readonly group: { readonly id: SilanBotGroupId; readonly title: string } | undefined;
  readonly bot: { readonly id: SilanBotId; readonly name: string } | undefined;
  readonly spaceBadge: SilanInboxSpaceBadge | null;
}): {
  readonly sourceLink: SilanInboxSourceLink | null;
  readonly actions: ReadonlyArray<SilanInboxCardButton>;
} {
  if (input.conversationId) {
    return {
      sourceLink: {
        kind: "conversation",
        conversationId: input.conversationId,
        title: input.conversationTitle?.trim() || input.title,
        relation: "inTopic",
      },
      actions: [
        {
          id: "open-target",
          tone: "primary",
          labelKind: "replyInTopic",
          mutation: { kind: "openConversation", conversationId: input.conversationId },
        },
      ],
    };
  }
  if (input.group) {
    return {
      sourceLink: { kind: "group", groupId: input.group.id, title: input.group.title },
      actions: [
        {
          id: "open-target",
          tone: "primary",
          labelKind: "openGroup",
          mutation: { kind: "openGroup", groupId: input.group.id },
        },
      ],
    };
  }
  if (input.bot) {
    return {
      sourceLink: { kind: "bot", botId: input.bot.id, title: input.bot.name },
      actions: [
        {
          id: "open-target",
          tone: "primary",
          labelKind: "openBot",
          mutation: { kind: "openBot", botId: input.bot.id },
        },
      ],
    };
  }
  if (input.spaceBadge) {
    return {
      sourceLink: {
        kind: "space",
        spaceId: input.spaceBadge.spaceId,
        title: input.spaceBadge.title,
      },
      actions: [
        {
          id: "open-target",
          tone: "primary",
          labelKind: "openSpace",
          mutation: { kind: "openSpace", spaceId: input.spaceBadge.spaceId },
        },
      ],
    };
  }
  return { sourceLink: null, actions: [] };
}

export function resolveInboxDecisionFallbackLink(input: {
  readonly bot: { readonly id: SilanBotId; readonly name: string } | undefined;
  readonly spaceBadge: { readonly spaceId: SilanSpaceId; readonly title: string } | null;
}): SilanInboxSourceLink | null {
  if (input.bot) return { kind: "bot", botId: input.bot.id, title: input.bot.name };
  if (input.spaceBadge) {
    return { kind: "space", spaceId: input.spaceBadge.spaceId, title: input.spaceBadge.title };
  }
  return null;
}
