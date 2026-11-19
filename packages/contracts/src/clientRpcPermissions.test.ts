import { expect, it } from "@effect/vitest";

import { ALICE_OWNER_CLIENT_SCOPES } from "./alice/protocol.ts";
import { clientRpcRequiredScopes } from "./clientRpcPermissions.ts";
import { WS_METHODS } from "./rpc.ts";

it.each([
  WS_METHODS.aliceCreateConversation,
  WS_METHODS.aliceForkConversation,
  WS_METHODS.aliceConfigureMcp,
  WS_METHODS.aliceAppendUserMessage,
  WS_METHODS.aliceStopRun,
  WS_METHODS.aliceSetConversationTitle,
  WS_METHODS.aliceListUnderstanding,
  WS_METHODS.aliceListMatters,
  WS_METHODS.aliceListWork,
  WS_METHODS.aliceApproveWork,
  WS_METHODS.aliceRevokeWork,
  WS_METHODS.aliceStartWork,
  WS_METHODS.aliceCancelWork,
  WS_METHODS.aliceAcceptWork,
  WS_METHODS.aliceRejectWork,
  WS_METHODS.aliceMutateMatter,
  WS_METHODS.aliceListMemories,
  WS_METHODS.aliceInspectMemory,
  WS_METHODS.aliceMutateMemory,
  WS_METHODS.aliceMutateNotes,
  WS_METHODS.aliceMutateUnderstanding,
  WS_METHODS.aliceSubscribeRuns,
])("guards Alice RPC %s with owner client scopes", (method) => {
  expect(clientRpcRequiredScopes(method, undefined)).toEqual(ALICE_OWNER_CLIENT_SCOPES);
});
