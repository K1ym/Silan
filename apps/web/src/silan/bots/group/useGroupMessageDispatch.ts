import { useAtomValue } from "@effect/atom-react";
import { makeSilanPendingMessage } from "@t3tools/client-runtime/operations/silan";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { hasSilanErrorTag } from "@t3tools/client-runtime/state/silan";
import {
  CommandId,
  type EnvironmentId,
  type ServerConfig,
  type ServerProvider,
  type ThreadId,
} from "@t3tools/contracts";
import {
  silanBotRunnerInstanceId,
  type SilanBotGroup,
  SilanBotId,
  SilanBotRosterEntry,
  SilanBotRunner,
  SilanBotRunnerOverride,
  SilanBotThreadAssignment,
  SilanBotThreadRole,
} from "@t3tools/contracts/silan/bots";
import type { SilanConversation } from "@t3tools/contracts/silan/domain";
import { SilanCommandId } from "@t3tools/contracts/silan/protocol";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { useState } from "react";

import {
  INITIAL_SILAN_COMPOSER_OVERRIDE_STATE,
  applyComposerEffortSelection,
  applyComposerModelSelection,
  buildSilanComposerModelChoices,
  buildSilanModelSettingsWriteWithFavorites,
  buildSilanRunRequestOverrides,
  readRecentSilanModels,
  recordRecentSilanModel,
  resetOnceComposerOverrides,
  resolveEffectiveComposerSelection,
  toggleFavoriteSilanModel,
  type SilanComposerOverrideScope,
  type SilanComposerOverrideState,
} from "../../../components/silan/silanComposerPill.logic";
import { isElectron } from "../../../env";
import { randomUUID } from "../../../lib/utils";
import { serverEnvironment } from "../../../state/server";
import { silan } from "../../../state/silan";
import { useAtomCommand } from "../../../state/use-atom-command";
import { extractBotCommandErrorMessage, silanBots } from "../botOperations";
import { diagnoseBotRunnerAvailability, resolveEffectiveBotRunner } from "../botState.logic";
import {
  buildGroupSilanRunRequest,
  extractLeadingGroupMentionTarget,
  resolveGroupDispatchTarget,
} from "../groupState.logic";
import { type GroupInlineNotice } from "./GroupStreamEntries";

const emptyPermissionAtom = Atom.make(false);

export function useGroupModelSelection({
  environmentId,
  serverConfig,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly serverConfig: ServerConfig | null;
}) {
  const [composerOverrides, setComposerOverrides] = useState<SilanComposerOverrideState>(
    INITIAL_SILAN_COMPOSER_OVERRIDE_STATE,
  );
  const savedModel = serverConfig?.settings.silanModel ?? null;
  const canUpdateSilanModel = useAtomValue(
    environmentId !== null
      ? serverEnvironment.updateSilanModelSettings.permissionAtom(environmentId)
      : emptyPermissionAtom,
  );
  const updateSilanModelSettings = useAtomCommand(serverEnvironment.updateSilanModelSettings, {
    reportFailure: false,
  });
  const savedFavorites = savedModel?.favoriteModels ?? [];
  const savedFavoritesKey = savedFavorites.join("\0");
  const [optimisticFavorites, setOptimisticFavorites] = useState<{
    readonly baseKey: string;
    readonly items: ReadonlyArray<string>;
  } | null>(null);
  const effectiveFavorites =
    optimisticFavorites && optimisticFavorites.baseKey === savedFavoritesKey
      ? optimisticFavorites.items
      : savedFavorites;
  const envKey = environmentId !== null ? String(environmentId) : "";
  const [recentState, setRecentState] = useState<{
    readonly envId: string;
    readonly items: ReadonlyArray<string>;
  }>(() => ({
    envId: envKey,
    items: envKey ? readRecentSilanModels(envKey) : [],
  }));
  const recentModelIds =
    recentState.envId === envKey ? recentState.items : envKey ? readRecentSilanModels(envKey) : [];

  const handleToggleFavoriteModel = (modelId: string) => {
    if (!environmentId || !savedModel || !canUpdateSilanModel) return;
    const nextFavorites = toggleFavoriteSilanModel(effectiveFavorites, modelId);
    const payload = buildSilanModelSettingsWriteWithFavorites(savedModel, nextFavorites);
    if (!payload) return;
    setOptimisticFavorites({ baseKey: savedFavoritesKey, items: nextFavorites });
    void updateSilanModelSettings({ environmentId, input: { model: payload } });
  };

  const handleSelectModel = (modelId: string, scope: SilanComposerOverrideScope) => {
    if (envKey) {
      const nextRecent = recordRecentSilanModel(envKey, modelId);
      setRecentState({ envId: envKey, items: nextRecent });
    }
    setComposerOverrides((prev) => applyComposerModelSelection(prev, modelId, scope));
  };

  const handleSelectEffort = (
    effort: Parameters<typeof applyComposerEffortSelection>[1],
    scope: SilanComposerOverrideScope,
  ) => {
    setComposerOverrides((prev) => applyComposerEffortSelection(prev, effort, scope));
  };

  const modelChoices = buildSilanComposerModelChoices(savedModel);
  const resolvedComposerModel = resolveEffectiveComposerSelection({
    state: composerOverrides,
    savedModel,
    choices: modelChoices,
  });

  return {
    savedModel,
    canUpdateSilanModel,
    effectiveFavorites,
    recentModelIds,
    modelChoices,
    resolvedComposerModel,
    setComposerOverrides,
    handleToggleFavoriteModel,
    handleSelectModel,
    handleSelectEffort,
  };
}

export function useGroupMessageDispatch({
  environmentId,
  group,
  botsById,
  runnerOverrides,
  rawProviders,
  providerLabelsByInstanceId,
  groupAssignments,
  spaces,
  serverConfig,
  silanReadiness,
  currentConversation,
  savedModel,
  resolvedComposerModel,
  sending,
  onSetSending,
  onSetActionError,
  onSetComposerOverrides,
  onAppendNotice,
  onRefreshConversationDetail,
  onStartExistingAssignmentTurn,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly group: SilanBotGroup | null;
  readonly botsById: ReadonlyMap<SilanBotId, SilanBotRosterEntry>;
  readonly runnerOverrides: ReadonlyArray<SilanBotRunnerOverride> | undefined;
  readonly rawProviders: ReadonlyArray<ServerProvider>;
  readonly providerLabelsByInstanceId: ReadonlyMap<string, string>;
  readonly groupAssignments: ReadonlyArray<SilanBotThreadAssignment>;
  readonly spaces: ReadonlyArray<SilanSpaceEntry>;
  readonly serverConfig: ServerConfig | null;
  readonly silanReadiness: { readonly status: string; readonly modelConfigured?: boolean };
  readonly currentConversation: SilanConversation | null;
  readonly savedModel: Parameters<typeof buildSilanRunRequestOverrides>[0]["savedModel"];
  readonly resolvedComposerModel: Parameters<typeof buildSilanRunRequestOverrides>[0]["selection"];
  readonly sending: boolean;
  readonly onSetSending: (sending: boolean) => void;
  readonly onSetActionError: (error: string | null) => void;
  readonly onSetComposerOverrides: React.Dispatch<React.SetStateAction<SilanComposerOverrideState>>;
  readonly onAppendNotice: (
    notice: Omit<GroupInlineNotice, "id" | "groupId" | "createdAt" | "sortMs">,
  ) => void;
  readonly onRefreshConversationDetail: () => void;
  readonly onStartExistingAssignmentTurn: (input: {
    readonly threadId: ThreadId;
    readonly text: string;
    readonly effectiveRunner: SilanBotRunner | undefined;
    readonly readOnly: boolean;
  }) => Promise<string | null>;
}) {
  const gt = useGT();
  const launchBotThread = useAtomCommand(silanBots.launchBotThread, { reportFailure: false });
  const mutateBotGroup = useAtomCommand(silanBots.mutateBotGroup, { reportFailure: false });
  const createSilanConversation = useAtomCommand(silan.createConversation, {
    reportFailure: false,
  });
  const appendSilanMessage = useAtomCommand(silan.appendUserMessage, {
    reportFailure: false,
  });

  return async (trimmed: string): Promise<boolean> => {
    if (!group || !environmentId || trimmed.length === 0 || sending) return false;

    onSetSending(true);
    onSetActionError(null);

    const target = extractLeadingGroupMentionTarget(trimmed, group, botsById);
    if (target.kind === "bot") {
      const targetBotId = target.botId;
      const targetBot = botsById.get(targetBotId);
      const memberEntry = group.members.find((m) => m.botId === targetBotId);
      const roleInTask: SilanBotThreadRole =
        group.lead.kind === "bot" && group.lead.botId === targetBotId
          ? "lead"
          : memberEntry?.role === "reviewer"
            ? "reviewer"
            : "helper";
      const effectiveRunner = targetBot
        ? resolveEffectiveBotRunner({
            bot: targetBot,
            runnerOverrides,
            groupId: group.id,
            conversationId: group.conversationId,
          }).runner
        : undefined;
      const runnerAvailability = targetBot
        ? diagnoseBotRunnerAvailability(
            targetBot,
            rawProviders,
            providerLabelsByInstanceId,
            effectiveRunner,
          )
        : null;

      if (targetBot && runnerAvailability && runnerAvailability.kind !== "ready") {
        onAppendNotice({
          userText: trimmed,
          speakerKind: "bot",
          botName: targetBot.name,
          avatarSeed: targetBot.avatar.seed,
          role: roleInTask,
          reason: runnerAvailability.kind,
          providerLabel: runnerAvailability.providerLabel,
        });
        onSetSending(false);
        return true;
      }

      const existingAssignment = groupAssignments.find((a) => a.botId === targetBotId);
      if (existingAssignment) {
        const turnErr = await onStartExistingAssignmentTurn({
          threadId: existingAssignment.threadId,
          text: trimmed,
          effectiveRunner,
          readOnly: existingAssignment.effectiveAccess === "readOnly",
        });
        onSetSending(false);
        if (turnErr !== null) {
          onAppendNotice({
            userText: trimmed,
            speakerKind: "bot",
            botName: targetBot?.name ?? String(targetBotId),
            ...(targetBot ? { avatarSeed: targetBot.avatar.seed } : {}),
            role: roleInTask,
            reason: "failed",
            detail: turnErr,
          });
          return true;
        }
        return true;
      }

      const dispatchTarget = resolveGroupDispatchTarget({
        group,
        spaces,
      });

      const launchRes = await launchBotThread({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          botId: targetBotId,
          ...(dispatchTarget.kind === "spaceMount"
            ? {
                spaceId: dispatchTarget.spaceId,
                mountId: dispatchTarget.mountId,
                projectId: dispatchTarget.projectId,
              }
            : dispatchTarget.kind === "pureResearchSpace" ||
                dispatchTarget.kind === "spaceMountMissing"
              ? { spaceId: dispatchTarget.spaceId }
              : dispatchTarget.kind === "legacyProject"
                ? { projectId: dispatchTarget.projectId }
                : {}),
          groupId: group.id,
          roleInTask,
          autoJoinRole: roleInTask === "reviewer" ? "reviewer" : "member",
          title: `${group.title}: ${trimmed.slice(0, 64)}`,
          initialMessage: trimmed,
          ...(group.conversationId ? { conversationId: group.conversationId } : {}),
        },
      });
      onSetSending(false);
      const err = extractBotCommandErrorMessage(launchRes, gt);
      if (err !== null) {
        if (targetBot) {
          const failure = AsyncResult.isFailure(launchRes)
            ? squashAtomCommandFailure(launchRes)
            : null;
          const isProviderErr =
            failure !== null &&
            typeof failure === "object" &&
            "_tag" in failure &&
            failure._tag === "SilanBotError" &&
            "reason" in failure &&
            failure.reason === "providerUnavailable";
          onAppendNotice({
            userText: trimmed,
            speakerKind: "bot",
            botName: targetBot.name,
            avatarSeed: targetBot.avatar.seed,
            role: roleInTask,
            reason: isProviderErr ? "unavailable" : "failed",
            ...(isProviderErr
              ? (() => {
                  const runnerId = silanBotRunnerInstanceId(
                    effectiveRunner ?? targetBot.defaultRunner,
                  );
                  return {
                    providerLabel:
                      runnerAvailability?.providerLabel ??
                      (runnerId
                        ? (providerLabelsByInstanceId.get(String(runnerId)) ?? String(runnerId))
                        : "Silan"),
                  };
                })()
              : { detail: err }),
          });
          return true;
        }
        onSetActionError(err);
        return false;
      }
      return true;
    }

    const silanModelExplicitlyUnconfigured =
      (serverConfig !== null && serverConfig.silanRuns?.modelConfigured === false) ||
      (silanReadiness.status === "ready" && !silanReadiness.modelConfigured);
    if (silanModelExplicitlyUnconfigured) {
      onAppendNotice({
        userText: trimmed,
        speakerKind: "silan",
        ...(group.lead.kind === "silan" ? { role: "lead" as const } : {}),
        reason: "silanUnconfigured",
      });
      onSetSending(false);
      return true;
    }

    if (group.conversationId !== null && currentConversation === null) {
      onSetSending(false);
      onSetActionError(gt("Group conversation is still loading. Try again in a moment."));
      return false;
    }

    const runOverrides = buildSilanRunRequestOverrides({
      selection: resolvedComposerModel,
      savedModel,
    });
    const runRequest = buildGroupSilanRunRequest({
      modelConfigured: true,
      overrides: runOverrides,
    });
    const pending = makeSilanPendingMessage({
      conversation: currentConversation
        ? { id: currentConversation.id, revision: currentConversation.revision }
        : null,
      text: trimmed,
      surface: isElectron ? "desktop" : "web",
      commandId: CommandId.make(randomUUID()),
      ...(currentConversation === null && group.spaceId ? { spaceId: group.spaceId } : {}),
      ...(runRequest ? { runRequest } : {}),
    });
    if (!pending) {
      onSetSending(false);
      return false;
    }
    const sendResult =
      pending._tag === "Append"
        ? await appendSilanMessage({ environmentId, input: pending.input })
        : await createSilanConversation({ environmentId, input: pending.input });

    if (AsyncResult.isFailure(sendResult)) {
      const failure = squashAtomCommandFailure(sendResult);
      if (hasSilanErrorTag(failure, "SilanRevisionConflictError")) {
        onRefreshConversationDetail();
        onSetSending(false);
        onSetActionError(gt("The conversation changed. Try sending again."));
        return false;
      }
      const sendErr = extractBotCommandErrorMessage(sendResult, gt);
      onSetSending(false);
      onSetActionError(sendErr ?? gt("Couldn't send this message to Silan. Please try again."));
      return false;
    }

    if (pending._tag === "Create" && group.conversationId === null) {
      await mutateBotGroup({
        environmentId,
        input: {
          commandId: SilanCommandId.make(randomUUID()),
          change: {
            action: "update",
            groupId: group.id,
            expectedRevision: group.revision,
            conversationId: sendResult.value.conversation.id,
          },
        },
      });
    }

    onSetComposerOverrides((prev) => resetOnceComposerOverrides(prev));
    onSetSending(false);
    return true;
  };
}
