import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import { type SilanConversationMessage } from "@t3tools/contracts/silan/domain";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { GitForkIcon } from "lucide-react";
import { useState } from "react";
import { randomUUID } from "../../../lib/utils";
import { silanHomeSearch } from "../../shell/silanSearch";
import { rememberSilanRouteSelection } from "../../shell/silanShellState";
import { silan } from "../../../state/silan";
import { useAtomCommand } from "../../../state/use-atom-command";
import { Button } from "../../../components/ui/button";
import { toastManager } from "../../../components/ui/toast";

export function ForkMessage({
  environmentId,
  explicitEnvironmentId,
  message,
  includeReply,
}: {
  readonly environmentId: EnvironmentId;
  readonly explicitEnvironmentId?: EnvironmentId | undefined;
  readonly message: SilanConversationMessage;
  readonly includeReply?: true;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const fork = useAtomCommand(silan.forkConversation);
  const [pending, setPending] = useState(false);
  const label = gt("Fork from here");
  const create = async () => {
    if (pending) return;
    setPending(true);
    const originalConversationId = message.conversationId;
    const result = await fork({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        conversationId: originalConversationId,
        messageId: message.id,
        ...(includeReply === undefined ? {} : { includeReply }),
      },
    });
    setPending(false);
    if (result._tag === "Success") {
      const forkedConversation = result.value.conversation;
      const forkedConversationId = forkedConversation.id;
      const focusMessageId = forkedConversation.forkedFrom?.messageId ?? message.id;
      const focusRunId = forkedConversation.forkedFrom?.runId;
      rememberSilanRouteSelection({
        explicitEnvironmentId,
        resolvedEnvironmentId: environmentId,
        conversationId: forkedConversationId,
      });
      await navigate({
        to: "/",
        search: silanHomeSearch({
          explicitEnvironmentId,
          conversationId: forkedConversationId,
        }),
      });
      toastManager.add({
        type: "info",
        title: gt("Created a new branch from this message", {
          $context: "silan fork created toast",
        }),
        data: { variant: "bar" },
        actionProps: {
          children: gt("Back to original topic", { $context: "silan fork toast action" }),
          onClick: () => {
            rememberSilanRouteSelection({
              explicitEnvironmentId,
              resolvedEnvironmentId: environmentId,
              conversationId: originalConversationId,
            });
            void navigate({
              to: "/",
              search: silanHomeSearch({
                explicitEnvironmentId,
                conversationId: originalConversationId,
                focusMessageId,
                focusRunId,
              }),
            });
          },
        },
      });
    }
  };
  return (
    <Button
      size="icon-sm"
      variant="ghost"
      aria-label={label}
      title={label}
      disabled={pending}
      onClick={() => void create()}
    >
      <GitForkIcon strokeWidth={1.5} />
    </Button>
  );
}
