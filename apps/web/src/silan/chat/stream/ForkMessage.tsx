import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import { type SilanConversationMessage } from "@t3tools/contracts/silan/domain";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { GitForkIcon } from "lucide-react";
import { useState } from "react";
import { randomUUID } from "../../../lib/utils";
import { silanHomeSearch } from "../../shell/silanNavigation";
import { silan } from "../../../state/silan";
import { useAtomCommand } from "../../../state/use-atom-command";
import { Button } from "../../../components/ui/button";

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
    const result = await fork({
      environmentId,
      input: {
        commandId: CommandId.make(randomUUID()),
        conversationId: message.conversationId,
        messageId: message.id,
        ...(includeReply === undefined ? {} : { includeReply }),
      },
    });
    setPending(false);
    if (result._tag === "Success") {
      await navigate({
        to: "/",
        search: silanHomeSearch({
          explicitEnvironmentId,
          conversationId: result.value.conversation.id,
        }),
      });
    }
  };
  return (
    <Button
      size="icon-xs"
      variant="ghost"
      aria-label={label}
      title={label}
      disabled={pending}
      onClick={() => void create()}
    >
      <GitForkIcon />
    </Button>
  );
}
