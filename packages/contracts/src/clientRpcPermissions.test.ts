import { expect, it } from "@effect/vitest";

import { SILAN_OWNER_CLIENT_SCOPES } from "./silan/protocol.ts";
import { clientRpcRequiredScopes } from "./clientRpcPermissions.ts";
import { WS_METHODS } from "./rpc.ts";

it.each([
  WS_METHODS.silanCreateConversation,
  WS_METHODS.silanForkConversation,
  WS_METHODS.silanConfigureMcp,
  WS_METHODS.silanAppendUserMessage,
  WS_METHODS.silanListQueue,
  WS_METHODS.silanMutateQueue,
  WS_METHODS.silanStopRun,
  WS_METHODS.silanSetConversationTitle,
  WS_METHODS.silanListUnderstanding,
  WS_METHODS.silanListMatters,
  WS_METHODS.silanListWork,
  WS_METHODS.silanApproveWork,
  WS_METHODS.silanRevokeWork,
  WS_METHODS.silanStartWork,
  WS_METHODS.silanCancelWork,
  WS_METHODS.silanAcceptWork,
  WS_METHODS.silanRejectWork,
  WS_METHODS.silanMutateMatter,
  WS_METHODS.silanListMemories,
  WS_METHODS.silanInspectMemory,
  WS_METHODS.silanMutateMemory,
  WS_METHODS.silanMutateNotes,
  WS_METHODS.silanMutateUnderstanding,
  WS_METHODS.silanGetBotRoster,
  WS_METHODS.silanMutateBot,
  WS_METHODS.silanMutateBotCategory,
  WS_METHODS.silanSetProjectGovernance,
  WS_METHODS.silanMutateBotGroup,
  WS_METHODS.silanLaunchBotThread,
  WS_METHODS.silanSetBotRunnerOverride,
  WS_METHODS.silanStopBot,
  WS_METHODS.silanDecideBotRequest,
  WS_METHODS.silanAppendBotSkillNote,
  WS_METHODS.silanSubscribeRuns,
])("guards Silan RPC %s with owner client scopes", (method) => {
  expect(clientRpcRequiredScopes(method, undefined)).toEqual(SILAN_OWNER_CLIENT_SCOPES);
});
