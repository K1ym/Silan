import { expect, it } from "@effect/vitest";

import { ALICE_OWNER_CLIENT_SCOPES } from "./alice/protocol.ts";
import { clientRpcRequiredScopes } from "./clientRpcPermissions.ts";
import { WS_METHODS } from "./rpc.ts";

it.each([
  WS_METHODS.aliceCreateConversation,
  WS_METHODS.aliceAppendUserMessage,
  WS_METHODS.aliceStopRun,
  WS_METHODS.aliceSetConversationTitle,
  WS_METHODS.aliceSubscribeRuns,
])("guards Alice mutation %s with owner client scopes", (method) => {
  expect(clientRpcRequiredScopes(method, undefined)).toEqual(ALICE_OWNER_CLIENT_SCOPES);
});
