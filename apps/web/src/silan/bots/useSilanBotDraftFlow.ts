import { useAtomValue } from "@effect/atom-react";
import { makeSilanPendingMessage } from "@t3tools/client-runtime/operations/silan";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { hasSilanErrorTag } from "@t3tools/client-runtime/state/silan";
import { CommandId, type EnvironmentId } from "@t3tools/contracts";
import type { SilanBotId, SilanBotRosterEntry } from "@t3tools/contracts/silan/bots";
import type {
  SilanConversation,
  SilanConversationId,
  SilanMessageId,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import type { SilanRunSummary } from "@t3tools/contracts/silan/protocol";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { isElectron } from "../../env";
import { randomUUID } from "../../lib/utils";
import { silan } from "../../state/silan";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  SILAN_BOT_DRAFT_RUN_REQUEST,
  SILAN_BOT_DRAFT_TIMEOUT_MS,
  evaluateBotDraftRunOutcome,
} from "./botState.logic";

const emptyDraftRunsAtom = Atom.make<ReadonlyMap<SilanMessageId, SilanRunSummary>>(new Map());
const emptyDraftStreamErrorAtom = Atom.make<string | null>(null);

export function useSilanBotDraftFlow({
  environmentId,
  rosterBots,
  spaces,
  initialSpaceId,
  activeConversation,
  hasReadyRunner,
  submitting,
  onOpenChange,
  onSetError,
}: {
  readonly environmentId: EnvironmentId;
  readonly rosterBots: ReadonlyArray<SilanBotRosterEntry>;
  readonly spaces: ReadonlyArray<SilanSpaceEntry>;
  readonly initialSpaceId: SilanSpaceId | null | undefined;
  readonly activeConversation: SilanConversation | null | undefined;
  readonly hasReadyRunner: boolean;
  readonly submitting: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSetError: (message: string | null) => void;
}) {
  const gt = useGT();
  const createSilanConversation = useAtomCommand(silan.createConversation, {
    reportFailure: false,
  });
  const appendUserMessage = useAtomCommand(silan.appendUserMessage, {
    reportFailure: false,
  });

  const [silanDraftNeed, setSilanDraftNeed] = useState<string>("");
  const [pendingDraftConversationId, setPendingDraftConversationId] =
    useState<SilanConversationId | null>(null);
  const [draftTimedOutConversationId, setDraftTimedOutConversationId] =
    useState<SilanConversationId | null>(null);
  const [seenDraftProposal, setSeenDraftProposal] = useState<{
    readonly conversationId: SilanConversationId;
    readonly botId: SilanBotId;
  } | null>(null);
  const [drafting, setDrafting] = useState<boolean>(false);

  const matchedDraftBot = pendingDraftConversationId
    ? (rosterBots.find(
        (bot) => bot.proposal?.sourceConversationId === pendingDraftConversationId,
      ) ?? null)
    : null;
  const generatedProposalBot =
    matchedDraftBot && matchedDraftBot.lifecycle === "proposed" ? matchedDraftBot : null;

  if (pendingDraftConversationId !== null && generatedProposalBot !== null) {
    if (
      seenDraftProposal?.conversationId !== pendingDraftConversationId ||
      seenDraftProposal.botId !== generatedProposalBot.id
    ) {
      setSeenDraftProposal({
        conversationId: pendingDraftConversationId,
        botId: generatedProposalBot.id,
      });
    }
  } else if (
    pendingDraftConversationId !== null &&
    generatedProposalBot === null &&
    (seenDraftProposal?.conversationId === pendingDraftConversationId || matchedDraftBot !== null)
  ) {
    setPendingDraftConversationId(null);
    setDraftTimedOutConversationId(null);
    setSeenDraftProposal(null);
  }

  const draftRuns = useAtomValue(
    pendingDraftConversationId !== null
      ? silan.runs(environmentId)(pendingDraftConversationId)
      : emptyDraftRunsAtom,
  );
  const draftRunStreamError = useAtomValue(
    pendingDraftConversationId !== null
      ? silan.runStreamError(environmentId)(pendingDraftConversationId)
      : emptyDraftStreamErrorAtom,
  );
  const draftRunOutcome =
    pendingDraftConversationId !== null
      ? evaluateBotDraftRunOutcome(draftRuns)
      : ({ status: "pending" } as const);
  const draftFailed = draftRunOutcome.status === "failed" || Boolean(draftRunStreamError);
  const draftCompletedWithoutProposal =
    pendingDraftConversationId !== null &&
    generatedProposalBot === null &&
    draftRunOutcome.status === "completed" &&
    !draftRunStreamError;
  const draftTimedOut =
    pendingDraftConversationId !== null &&
    draftTimedOutConversationId === pendingDraftConversationId;
  const waitingForDraft =
    pendingDraftConversationId !== null &&
    generatedProposalBot === null &&
    !draftFailed &&
    !draftCompletedWithoutProposal &&
    !draftTimedOut;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bounds the waiting state for Silan's draft run with a timeout so the dialog never stays permanently disabled
  useEffect(() => {
    if (!waitingForDraft || pendingDraftConversationId === null) return;
    const targetConversationId = pendingDraftConversationId;
    const timer = setTimeout(() => {
      setDraftTimedOutConversationId(targetConversationId);
    }, SILAN_BOT_DRAFT_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [pendingDraftConversationId, waitingForDraft]);

  const draftOutcomeError = draftFailed
    ? draftRunOutcome.status === "failed" && draftRunOutcome.failure === "interrupted"
      ? gt("Silan stopped before finishing this reply.")
      : draftRunOutcome.status === "failed" && draftRunOutcome.failure === "modelTimeout"
        ? gt("Silan's model timed out before replying. Check your model settings or try again.")
        : gt("Could not start a draft request with Silan.")
    : draftTimedOut
      ? gt("Silan's model timed out before replying. Check your model settings or try again.")
      : null;

  const handleAskSilanDraft = async () => {
    if (drafting || submitting) return;
    if (!hasReadyRunner) {
      onSetError(gt("Install and sign in to a coding provider first."));
      return;
    }
    const trimmed = silanDraftNeed.trim();
    if (trimmed.length === 0) {
      onSetError(gt("Describe what you want this Bot to handle."));
      return;
    }

    const spaceHint = initialSpaceId
      ? (spaces.find((s) => s.id === initialSpaceId)?.title ?? null)
      : null;
    const promptText = spaceHint
      ? gt('Please draft a Silan Bot proposal for "{space}": {need}', {
          space: spaceHint,
          need: trimmed,
        })
      : gt("Please draft a Silan Bot proposal for: {need}", { need: trimmed });

    setDrafting(true);
    onSetError(null);
    setPendingDraftConversationId(null);
    setDraftTimedOutConversationId(null);
    setSeenDraftProposal(null);

    if (activeConversation) {
      const pending = makeSilanPendingMessage({
        conversation: activeConversation,
        text: promptText,
        surface: isElectron ? "desktop" : "web",
        commandId: CommandId.make(randomUUID()),
        runRequest: SILAN_BOT_DRAFT_RUN_REQUEST,
      });
      if (!pending || pending._tag !== "Append") {
        setDrafting(false);
        return;
      }
      const res = await appendUserMessage({
        environmentId,
        input: pending.input,
      });
      setDrafting(false);
      if (AsyncResult.isSuccess(res)) {
        onOpenChange(false);
      } else {
        const failure = squashAtomCommandFailure(res);
        onSetError(
          hasSilanErrorTag(failure, "SilanRunRequestError") &&
            typeof failure === "object" &&
            failure !== null &&
            "reason" in failure &&
            failure.reason === "unconfigured"
            ? gt("The selected model is unavailable.")
            : gt("Could not send the draft request to Silan."),
        );
      }
      return;
    }

    const pending = makeSilanPendingMessage({
      conversation: null,
      text: promptText,
      surface: isElectron ? "desktop" : "web",
      commandId: CommandId.make(randomUUID()),
      runRequest: SILAN_BOT_DRAFT_RUN_REQUEST,
    });
    if (!pending || pending._tag !== "Create") {
      setDrafting(false);
      return;
    }
    const result = await createSilanConversation({
      environmentId,
      input: pending.input,
    });
    setDrafting(false);
    if (AsyncResult.isSuccess(result)) {
      setPendingDraftConversationId(result.value.conversation.id);
    } else {
      const failure = squashAtomCommandFailure(result);
      onSetError(
        hasSilanErrorTag(failure, "SilanRunRequestError") &&
          typeof failure === "object" &&
          failure !== null &&
          "reason" in failure &&
          failure.reason === "unconfigured"
          ? gt("The selected model is unavailable.")
          : gt("Could not start a draft request with Silan."),
      );
    }
  };

  return {
    silanDraftNeed,
    setSilanDraftNeed,
    generatedProposalBot,
    pendingDraftConversationId,
    waitingForDraft,
    draftCompletedWithoutProposal,
    drafting,
    draftOutcomeError,
    handleAskSilanDraft,
  };
}
