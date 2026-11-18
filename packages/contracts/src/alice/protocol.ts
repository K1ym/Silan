import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  AuthDiagnosticsReadScope,
  AuthEnvironmentMaintainScope,
  type AuthEnvironmentScope,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthPreviewOperateScope,
  AuthProvidersManageScope,
  AuthRelayReadScope,
  AuthSettingsWriteScope,
  AuthSourceControlWriteScope,
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
} from "../auth.ts";
import {
  CommandId,
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
} from "../baseSchemas.ts";
import {
  AliceConversation,
  AliceConversationId,
  AliceConversationMessage,
  AliceConversationTitle,
  AliceLifecycle,
  AliceMessageClientMetadata,
  AliceMessageContent,
  AliceMessageId,
  AlicePrincipalId,
  AliceRevision,
  AliceScopeId,
} from "./domain.ts";

export const ALICE_WS_METHODS = {
  aliceCreateConversation: "alice.createConversation",
  aliceAppendUserMessage: "alice.appendUserMessage",
  aliceGetConversation: "alice.getConversation",
  aliceListConversations: "alice.listConversations",
  aliceListMessages: "alice.listMessages",
  aliceSubscribe: "alice.subscribe",
} as const;

// Core owner client scopes present on both current and pre-19108aa7b4 standard pairing grants.
export const ALICE_OWNER_CLIENT_SCOPES = [
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  AuthProvidersManageScope,
  AuthEnvironmentMaintainScope,
  AuthPreviewOperateScope,
  AuthDiagnosticsReadScope,
  AuthTerminalReadScope,
  AuthTerminalOperateScope,
  AuthSourceControlWriteScope,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthRelayReadScope,
] as const satisfies ReadonlyArray<AuthEnvironmentScope>;

const userMessageFields = {
  content: AliceMessageContent,
  clientMetadata: Schema.optionalKey(AliceMessageClientMetadata),
};

const AliceCommandId = CommandId.check(Schema.isMaxLength(128));

export const AliceCreateConversationInput = Schema.Struct({
  commandId: AliceCommandId,
  conversationId: Schema.optionalKey(AliceConversationId),
  title: Schema.optionalKey(AliceConversationTitle),
  initialMessage: Schema.optionalKey(Schema.Struct(userMessageFields)),
});
export type AliceCreateConversationInput = typeof AliceCreateConversationInput.Type;

export const AliceAppendUserMessageInput = Schema.Struct({
  commandId: AliceCommandId,
  conversationId: AliceConversationId,
  expectedRevision: AliceRevision,
  ...userMessageFields,
});
export type AliceAppendUserMessageInput = typeof AliceAppendUserMessageInput.Type;

export const AliceOperation = Schema.Literals(["createConversation", "appendUserMessage"]);
export type AliceOperation = typeof AliceOperation.Type;

const AliceReceipt = Schema.Struct({
  commandId: AliceCommandId,
  environmentId: EnvironmentId,
  principalId: AlicePrincipalId,
  targetScope: AliceScopeId,
  operation: AliceOperation,
  committedAt: IsoDateTime,
  revision: AliceRevision,
});

const mutationResultFields = { conversation: AliceConversation, receipt: AliceReceipt };

export const AliceCreateConversationResult = Schema.Struct({
  ...mutationResultFields,
  message: Schema.optionalKey(AliceConversationMessage),
});
export type AliceCreateConversationResult = typeof AliceCreateConversationResult.Type;

export const AliceAppendUserMessageResult = Schema.Struct({
  ...mutationResultFields,
  message: AliceConversationMessage,
});
export type AliceAppendUserMessageResult = typeof AliceAppendUserMessageResult.Type;

export const ALICE_PAGE_MAX_LIMIT = 100;
const pageLimit = Schema.optionalKey(
  Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: ALICE_PAGE_MAX_LIMIT })),
);

const cursorIsoDateTime = IsoDateTime.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/),
  Schema.makeFilter(
    (value) => Option.isSome(DateTime.make(value)) || "Expected an ISO UTC timestamp",
  ),
);

const AliceConversationCursor = Schema.Struct({
  updatedAt: cursorIsoDateTime,
  conversationId: AliceConversationId,
  sequence: Schema.optionalKey(NonNegativeInt),
});

const AliceMessageCursor = Schema.Struct({
  ordinal: PositiveInt,
  messageId: AliceMessageId,
});

export const AliceListConversationsInput = Schema.Struct({
  lifecycle: Schema.optionalKey(AliceLifecycle),
  limit: pageLimit,
  cursor: Schema.optionalKey(AliceConversationCursor),
});
export type AliceListConversationsInput = typeof AliceListConversationsInput.Type;

export const AliceListConversationsResult = Schema.Struct({
  conversations: Schema.Array(AliceConversation),
  nextCursor: Schema.NullOr(AliceConversationCursor),
  sequence: NonNegativeInt,
});
export type AliceListConversationsResult = typeof AliceListConversationsResult.Type;

export const AliceListMessagesInput = Schema.Struct({
  conversationId: AliceConversationId,
  limit: pageLimit,
  cursor: Schema.optionalKey(AliceMessageCursor),
});
export type AliceListMessagesInput = typeof AliceListMessagesInput.Type;

export const AliceListMessagesResult = Schema.Struct({
  messages: Schema.Array(AliceConversationMessage),
  nextCursor: Schema.NullOr(AliceMessageCursor),
});
export type AliceListMessagesResult = typeof AliceListMessagesResult.Type;

export const AliceGetConversationInput = AliceListMessagesInput;
export type AliceGetConversationInput = typeof AliceGetConversationInput.Type;

export const AliceGetConversationResult = Schema.Struct({
  conversation: AliceConversation,
  ...AliceListMessagesResult.fields,
  sequence: NonNegativeInt,
});
export type AliceGetConversationResult = typeof AliceGetConversationResult.Type;

export const AliceSubscribeInput = Schema.Struct({
  afterSequence: Schema.optionalKey(NonNegativeInt),
});
export type AliceSubscribeInput = typeof AliceSubscribeInput.Type;

const streamPosition = {
  environmentId: EnvironmentId,
  ownerScope: AliceScopeId,
  // Monotonic scope sequence persisted across restarts; `reset: true` calls for a fresh paged read.
  sequence: NonNegativeInt,
};

export const AliceStreamEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("snapshot"),
    ...streamPosition,
    reset: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal("conversationCreated"),
    ...streamPosition,
    conversation: AliceConversation,
    message: Schema.optionalKey(AliceConversationMessage),
  }),
  Schema.Struct({
    type: Schema.Literal("messageAppended"),
    ...streamPosition,
    conversation: AliceConversation,
    message: AliceConversationMessage,
  }),
]);
export type AliceStreamEvent = typeof AliceStreamEvent.Type;

export class AliceAccessDeniedError extends Schema.TaggedError<AliceAccessDeniedError>()(
  "AliceAccessDeniedError",
  {},
) {
  override get message() {
    return "Alice conversations require an owner client session.";
  }
}

export class AliceConversationNotFoundError extends Schema.TaggedError<AliceConversationNotFoundError>()(
  "AliceConversationNotFoundError",
  { conversationId: AliceConversationId },
) {
  override get message() {
    return "Alice conversation was not found.";
  }
}

export class AliceRevisionConflictError extends Schema.TaggedError<AliceRevisionConflictError>()(
  "AliceRevisionConflictError",
  {
    conversationId: AliceConversationId,
    expectedRevision: AliceRevision,
    actualRevision: AliceRevision,
  },
) {
  override get message() {
    return "Alice conversation changed since the expected revision.";
  }
}

export class AliceCommandConflictError extends Schema.TaggedError<AliceCommandConflictError>()(
  "AliceCommandConflictError",
  { commandId: AliceCommandId },
) {
  override get message() {
    return "This Alice command ID was already used for a different request.";
  }
}

export class AliceValidationError extends Schema.TaggedError<AliceValidationError>()(
  "AliceValidationError",
  {
    reason: Schema.Literals([
      "conversationExists",
      "conversationArchived",
      "invalidPageLimit",
      "invalidUnicode",
      "invalidCursor",
    ]),
  },
) {
  override get message() {
    switch (this.reason) {
      case "conversationExists":
        return "The Alice conversation ID already exists.";
      case "conversationArchived":
        return "The Alice conversation is archived.";
      case "invalidPageLimit":
        return "The Alice page limit is outside the supported range.";
      case "invalidUnicode":
        return "The Alice input contains malformed Unicode.";
      case "invalidCursor":
        return "The Alice pagination cursor is invalid.";
    }
  }
}

export const AliceReadError = Schema.Union([
  AliceAccessDeniedError,
  AliceConversationNotFoundError,
  AliceValidationError,
]);
export type AliceReadError = typeof AliceReadError.Type;

export const AliceMutationError = Schema.Union([
  ...AliceReadError.members,
  AliceRevisionConflictError,
  AliceCommandConflictError,
]);
export type AliceMutationError = typeof AliceMutationError.Type;

import { TrimmedNonEmptyString } from "../baseSchemas.ts";
import { ProviderInstanceId } from "../providerInstance.ts";

export const AliceModelSelection = Schema.Struct({
  instanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString,
});
export type AliceModelSelection = typeof AliceModelSelection.Type;

const modelToolIdentity = {
  toolCallId: TrimmedNonEmptyString,
  toolName: TrimmedNonEmptyString,
};

export const AliceModelToolCall = Schema.Struct({
  index: NonNegativeInt,
  ...modelToolIdentity,
  arguments: Schema.JsonObject,
});
export type AliceModelToolCall = typeof AliceModelToolCall.Type;

export const AliceModelToolCallFragment = Schema.Struct({
  index: NonNegativeInt,
  ...modelToolIdentity,
  argumentsDelta: Schema.String,
});
export type AliceModelToolCallFragment = typeof AliceModelToolCallFragment.Type;

export const AliceModelMessage = Schema.Union([
  Schema.Struct({
    role: Schema.Literals(["system", "user"]),
    content: Schema.String,
  }),
  Schema.Struct({
    role: Schema.Literal("assistant"),
    content: Schema.NullOr(Schema.String),
    toolCalls: Schema.optionalKey(Schema.Array(AliceModelToolCall)),
  }),
  Schema.Struct({
    role: Schema.Literal("tool"),
    toolCallId: TrimmedNonEmptyString,
    content: Schema.String,
  }),
]);
export type AliceModelMessage = typeof AliceModelMessage.Type;

export const AliceModelToolDefinition = Schema.Struct({
  name: TrimmedNonEmptyString,
  description: Schema.optionalKey(Schema.String),
  parameters: Schema.JsonObject,
});
export type AliceModelToolDefinition = typeof AliceModelToolDefinition.Type;

export const AliceModelRequest = Schema.Struct({
  selection: AliceModelSelection,
  messages: Schema.Array(AliceModelMessage).check(Schema.isMinLength(1)),
  tools: Schema.optionalKey(Schema.Array(AliceModelToolDefinition)),
  temperature: Schema.optionalKey(
    Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 2 })),
  ),
  maxTokens: Schema.optionalKey(PositiveInt),
});
export type AliceModelRequest = typeof AliceModelRequest.Type;

export const AliceModelTokenUsage = Schema.Struct({
  inputTokens: NonNegativeInt,
  outputTokens: NonNegativeInt,
  totalTokens: NonNegativeInt,
});
export type AliceModelTokenUsage = typeof AliceModelTokenUsage.Type;

export const AliceModelStreamEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("responseStarted"),
    model: TrimmedNonEmptyString,
    responseId: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  Schema.Struct({
    type: Schema.Literal("textDelta"),
    text: Schema.NonEmptyString,
  }),
  Schema.Struct({
    type: Schema.Literal("toolCallDelta"),
    ...AliceModelToolCallFragment.fields,
  }),
  Schema.Struct({
    type: Schema.Literal("toolCallCompleted"),
    ...AliceModelToolCall.fields,
  }),
  Schema.Struct({
    type: Schema.Literal("completed"),
    finishReason: TrimmedNonEmptyString,
    usage: Schema.optionalKey(AliceModelTokenUsage),
  }),
]);
export type AliceModelStreamEvent = typeof AliceModelStreamEvent.Type;

export class AliceModelError extends Schema.TaggedError<AliceModelError>()("AliceModelError", {
  reason: Schema.Literals([
    "unconfigured",
    "authenticationFailed",
    "modelNotFound",
    "rateLimited",
    "protocolError",
    "invalidToolCallArguments",
    "prematureEof",
    "aborted",
    "transportError",
  ]),
  status: Schema.optionalKey(PositiveInt),
  toolIndex: Schema.optionalKey(NonNegativeInt),
}) {
  override get message(): string {
    switch (this.reason) {
      case "unconfigured":
        return "The selected Alice model requires an enabled OpenAI-compatible generator and API key.";
      case "authenticationFailed":
        return "The model API rejected the credentials.";
      case "modelNotFound":
        return "The requested model or endpoint was not found.";
      case "rateLimited":
        return "The model API is rate-limiting requests.";
      case "protocolError":
        return "The model API returned an invalid streaming response.";
      case "invalidToolCallArguments":
        return "The model returned invalid or incomplete JSON object arguments for a tool call.";
      case "prematureEof":
        return "The model stream ended before reporting a finish reason.";
      case "aborted":
        return "The model request was aborted.";
      case "transportError":
        return "The model API request failed.";
    }
  }
}
