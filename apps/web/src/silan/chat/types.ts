import { type ChatAttachment, type EnvironmentId } from "@t3tools/contracts";
import {
  resolveSilanEnvironment,
  type SilanCompanionAvatarInput,
} from "@t3tools/client-runtime/state/silan";
import type { SilanBotId } from "@t3tools/contracts/silan/bots";
import { type SilanConversationId, type SilanWorkObjectId } from "@t3tools/contracts/silan/domain";

export type Selection = ReturnType<typeof resolveSilanEnvironment>;
export type EnvironmentSelection = Extract<Selection, { environmentId: EnvironmentId | null }>;
export interface SilanOptimisticUserMessage {
  readonly commandId: string;
  readonly environmentId: EnvironmentId;
  readonly conversationId: SilanConversationId | null;
  readonly baseMessageCount: number;
  readonly content: string;
  readonly attachments?: ReadonlyArray<ChatAttachment>;
}

export type ComposerSlashAction = "new" | "draft-bot" | "remembers" | "needs-you" | "notes";

export type ComposerMenuOption =
  | {
      readonly kind: "slash";
      readonly id: string;
      readonly action: ComposerSlashAction;
      readonly label: string;
      readonly kindLabel: string;
    }
  | {
      readonly kind: "note";
      readonly id: string;
      readonly pageId: SilanWorkObjectId;
      readonly label: string;
      readonly kindLabel: string;
    }
  | {
      readonly kind: "bot";
      readonly id: string;
      readonly botId: SilanBotId;
      readonly label: string;
      readonly kindLabel: string;
      readonly avatar: SilanCompanionAvatarInput;
    }
  | {
      readonly kind: "memory";
      readonly id: string;
      readonly label: string;
      readonly kindLabel: string;
    };

export interface ComposerSelectedMention {
  readonly key: string;
  readonly label: string;
  readonly token: string;
  readonly noteId?: SilanWorkObjectId;
  readonly botId?: SilanBotId;
}
