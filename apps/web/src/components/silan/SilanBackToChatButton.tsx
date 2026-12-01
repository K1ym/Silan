import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { T } from "gt-react";
import { ArrowLeftIcon } from "lucide-react";

import { navigateToSilanCompanion } from "../../silan/shell/silanCompanionNavigation";
import { silanEnvironmentSearch, silanHomeSearch } from "../../silan/shell/silanNavigation";
import {
  setSilanActivePanel,
  useSilanShellEnvironmentState,
} from "../../silan/shell/silanShellState";
import {
  resolveSilanThreadReturnOrigin,
  silanThreadReturnByThreadKeyAtom,
} from "../../silan/shell/silanThreadReturn";
import { Button } from "../ui/button";

export function SilanBackToChatButton({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const navigate = useNavigate();
  const router = useRouter();
  const rememberedByThreadKey = useAtomValue(silanThreadReturnByThreadKeyAtom);
  const { explicitEnvironmentId, activeConversationId, works, botRoster } =
    useSilanShellEnvironmentState();

  const origin = resolveSilanThreadReturnOrigin({
    threadRef: scopeThreadRef(environmentId, threadId),
    rememberedByThreadKey,
    works,
    threadAssignments: botRoster?.threadAssignments,
    fallbackExplicitEnvironmentId: explicitEnvironmentId,
    fallbackConversationId: activeConversationId,
  });

  const handleBack = () => {
    setSilanActivePanel(null);
    if (origin.kind === "group") {
      navigateToSilanCompanion(
        router,
        { kind: "group", groupId: origin.groupId },
        origin.explicitEnvironmentId,
      );
      return;
    }
    if (origin.kind === "bot") {
      navigateToSilanCompanion(
        router,
        { kind: "bot", botId: origin.botId },
        origin.explicitEnvironmentId,
      );
      return;
    }
    if (origin.kind === "inbox") {
      const search = {
        ...silanEnvironmentSearch(origin.explicitEnvironmentId),
        ...(origin.space === undefined ? {} : { space: origin.space }),
      };
      void navigate({
        to: "/inbox",
        ...(Object.keys(search).length > 0 ? { search } : {}),
      });
      return;
    }
    if (origin.kind === "space") {
      const search = silanEnvironmentSearch(origin.explicitEnvironmentId);
      void navigate({
        to: "/spaces/$spaceId",
        params: { spaceId: origin.spaceId },
        ...(Object.keys(search).length > 0 ? { search } : {}),
      });
      return;
    }
    const search = silanHomeSearch({
      explicitEnvironmentId: origin.explicitEnvironmentId,
      conversationId: origin.conversationId,
    });
    void navigate({
      to: "/silan",
      ...(Object.keys(search).length > 0 ? { search } : {}),
    });
  };

  return (
    <Button
      size="compact"
      variant="ghost-muted"
      data-testid="silan-back-to-chat"
      onClick={handleBack}
    >
      <ArrowLeftIcon aria-hidden="true" />
      <T>Back to chat</T>
    </Button>
  );
}
