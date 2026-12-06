import {
  SilanMemoryEntryError,
  type SilanListMemoryAccessLogInput,
  type SilanListMemoryAccessLogResult,
  type SilanListMemoryEntriesInput,
  type SilanListMemoryEntriesResult,
  type SilanListMemoryGrantsInput,
  type SilanListMemoryGrantsResult,
  type SilanMutateMemoryEntryInput,
  type SilanMutateMemoryEntryResult,
  type SilanRevokeMemoryGrantInput,
  type SilanRevokeMemoryGrantResult,
  type SilanSearchMemoryEntriesInput,
  type SilanSearchMemoryEntriesResult,
} from "@t3tools/contracts/silan/memory";
import {
  SilanMemoryTemporalError,
  type SilanExportAgendaIcsInput,
  type SilanExportAgendaIcsResult,
  type SilanListAgendaInput,
  type SilanListAgendaResult,
  type SilanMemoryReminderPayload,
  type SilanMemoryReminderResolution,
  type SilanMutateMemoryTemporalInput,
  type SilanMutateMemoryTemporalResult,
  type SilanSetMemoryTemporalInput,
  type SilanSetMemoryTemporalResult,
} from "@t3tools/contracts/silan/temporal";
import {
  SilanMcpError,
  type SilanConfigureMcpError,
  type SilanConfigureMcpInput,
  type SilanConfigureMcpResult,
} from "@t3tools/contracts/silan/mcp";
import {
  SilanCredentialError,
  SilanCredentialRequestId,
  type SilanCredentialId,
  type SilanAnswerCredentialRequestInput,
  type SilanAnswerCredentialRequestOutcome,
  type SilanAnswerCredentialRequestResult,
  type SilanCreateCredentialInput,
  type SilanCreateCredentialResult,
  type SilanCredentialEnvVarName,
  type SilanCredentialRequestRecord,
  type SilanCredentialRequestSaveMode,
  type SilanCredentialRequestScope,
  type SilanCredentialRpcError,
  type SilanCredentialServiceKind,
  type SilanCredentialSummary,
  type SilanListCredentialAuditInput,
  type SilanListCredentialAuditResult,
  type SilanListCredentialRequestsInput,
  type SilanListCredentialRequestsResult,
  type SilanListCredentialsInput,
  type SilanListCredentialsResult,
  type SilanRevokeCredentialInput,
  type SilanRevokeCredentialResult,
  type SilanRotateCredentialInput,
  type SilanRotateCredentialResult,
  type SilanUpdateCredentialScopeInput,
  type SilanUpdateCredentialScopeResult,
} from "@t3tools/contracts/silan/credentials";
import { SilanCredentials } from "../foundation/SilanCredentials.ts";
import { SilanExecutionPort } from "../execution/port/SilanExecutionPort.ts";
import type {
  AuthSessionId,
  ChatAttachment,
  IsoDateTime,
  SecretRequestAnswerInput,
} from "@t3tools/contracts";
import type { SilanModelToolCall } from "@t3tools/contracts/silan/protocol";
import { SilanMcp } from "../execution/SilanMcp.ts";
import type {
  SilanCancelWorkInput,
  SilanDecideWorkInput,
  SilanDecideWorkResult,
  SilanListWorkInput,
  SilanReadWorkFile,
  SilanReadWorkFileResult,
  SilanRecordWorkJudgement,
  SilanWorkAttemptInput,
  SilanWorkResultTarget,
  SilanStartWorkInput,
  SilanWork,
  SilanWorkId,
  SilanWorkProposal,
  SilanWorkRpcError,
} from "@t3tools/contracts/silan/work";
import { SilanWorkPolicy } from "../execution/SilanWorkPolicy.ts";
import type {
  SilanAppendBotSkillNoteInput,
  SilanAppendBotSkillNoteResult,
  SilanBotProjectRole,
  SilanBotRpcError,
  SilanBotTemplateId,
  SilanBotTenancy,
  SilanCreateBotFromTemplateInput,
  SilanCreateBotFromTemplateResult,
  SilanDecideBotRequestInput,
  SilanDecideBotRequestResult,
  SilanGetBotRosterInput,
  SilanGetBotRosterResult,
  SilanLaunchBotThreadInput,
  SilanLaunchBotThreadResult,
  SilanListBotTemplatesResult,
  SilanMutateBotCategoryInput,
  SilanMutateBotCategoryResult,
  SilanMutateBotGroupInput,
  SilanMutateBotGroupResult,
  SilanMutateBotInput,
  SilanMutateBotResult,
  SilanSetBotRunnerOverrideInput,
  SilanSetBotRunnerOverrideResult,
  SilanSetProjectGovernanceInput,
  SilanSetProjectGovernanceResult,
  SilanSetSpaceGovernanceInput,
  SilanSetSpaceGovernanceResult,
  SilanStopBotInput,
  SilanStopBotResult,
} from "@t3tools/contracts/silan/bots";
import {
  SilanSpaceError,
  type SilanGetSpaceInput,
  type SilanGetSpaceResult,
  type SilanListMountableProjectsInput,
  type SilanListMountableProjectsResult,
  type SilanListSpacesInput,
  type SilanListSpacesResult,
  type SilanMutateSpaceInput,
  type SilanMutateSpaceMountInput,
  type SilanMutateSpaceMountResult,
  type SilanMutateSpaceResult,
  type SilanSpaceMutationError,
  type SilanSpaceReadError,
} from "@t3tools/contracts/silan/spaces";
import {
  SilanBotService,
  type SilanCreateFromTemplateRunResult,
  type SilanProposeFromRunResult,
} from "../execution/SilanBotService.ts";
import type { SilanWorkAction } from "@t3tools/contracts/silan/delegation";
import { SilanDelegationService } from "../execution/SilanDelegationService.ts";
import { SilanWorkError } from "@t3tools/contracts/silan/work";
import { CommandId, type EnvironmentId, type ProjectId, type ThreadId } from "@t3tools/contracts";
import {
  SilanMemoryId,
  SilanPrincipalId,
  SilanWorkObjectId,
  type SilanConversationId,
  type SilanRunId,
  type SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import type { SilanMemoryRestorationRecord } from "@t3tools/contracts/silan/memory";
import {
  SilanNoteError,
  type SilanCreateNoteBlockInput,
  type SilanCreateNotePageInput,
  type SilanDeleteNoteBlocksInput,
  type SilanExportNoteMarkdownInput,
  type SilanFindNotePagesInput,
  type SilanImportNoteMarkdownInput,
  type SilanMoveNoteBlocksInput,
  type SilanMoveNotePageInput,
  type SilanMutateNotesInput,
  type SilanMutateNotesResult,
  type SilanNoteActor,
  type SilanNoteMutationError,
  type SilanNoteReadError,
  type SilanNoteWriteInput,
  type SilanRememberNoteSelectionError,
  type SilanRememberNoteSelectionInput,
  type SilanRememberNoteSelectionResult,
  type SilanSetNotePageLifecycleInput,
  type SilanUpdateNoteBlocksInput,
  type SilanUpdateNotePageInput,
  type SilanFindNotePagesResult,
  type SilanExportNoteMarkdownResult,
} from "@t3tools/contracts/silan/notes";
import {
  SilanAccessDeniedError,
  type SilanMemoryEntryMutationError,
  type SilanMemoryTemporalRpcError,
  type SilanListConsolidationRunsInput,
  type SilanListConsolidationRunsResult,
  type SilanRunMemoryConsolidationInput,
  type SilanRunMemoryConsolidationResult,
  type SilanUndoConsolidationBatchInput,
  type SilanUndoConsolidationBatchResult,
  type SilanAcknowledgeMemoryRestorationInput,
  type SilanAcknowledgeMemoryRestorationResult,
  type SilanConsolidationMutationError,
  type SilanStopRunInput,
  type SilanStopRunResult,
  type SilanSetConversationSpaceInput,
  type SilanSetConversationSpaceResult,
  type SilanSetConversationTitleInput,
  type SilanSetConversationTitleResult,
  type SilanRunRequest,
  type SilanReadError,
  type SilanRunEvent,
  type SilanRunActivity,
  type SilanSubscribeRunsInput,
  type SilanAppendUserMessageInput,
  type SilanAppendUserMessageResult,
  type SilanEditAndResendLastMessageError,
  type SilanEditAndResendLastMessageInput,
  type SilanEditAndResendLastMessageResult,
  type SilanListQueueInput,
  type SilanListQueueResult,
  type SilanMutateQueueInput,
  type SilanMutateQueueResult,
  type SilanQueueMutationError,
  type SilanCreateConversationInput,
  type SilanForkConversationInput,
  type SilanCreateConversationResult,
  type SilanGetConversationInput,
  type SilanListMessagesInput,
  type SilanMutationError,
  type SilanStreamEvent,
  type SilanSubscribeInput,
  type SilanRunProjection,
  type SilanWorkingRuleProposal,
} from "@t3tools/contracts/silan/protocol";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Digest from "effect/crypto/Digest";
import * as Option from "effect/Option";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Result from "effect/Result";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import type * as SqlError from "effect/sql/SqlError";

import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import {
  captureSilanAttachmentServices,
  extractAttachmentMaterials,
} from "../foundation/SilanAttachments.ts";
import { SilanSpaces } from "../foundation/SilanSpaces.ts";
import { SilanExperiences } from "../memory/SilanExperiences.ts";
import { SilanMemoryIndex } from "../memory/SilanMemoryIndex.ts";
import { SilanMemoryConsolidator } from "../memory/SilanMemoryConsolidator.ts";
import {
  SilanMemoryStore as UnifiedMemoryStore,
  SilanMemoryStoreError,
  type SilanBotMemoryOpenResult,
  type SilanBotMemorySearchResult,
  type SilanGrantMemoriesToBotResult,
  type SilanProposeWorkingRuleResult,
} from "../memory/SilanMemoryStore.ts";
import { SilanMemoryTemporal, toBotMemoryTemporal } from "../memory/SilanMemoryTemporal.ts";
import { SilanOutbox, WORKING_RULE_JOB_PREFIX } from "../foundation/SilanOutbox.ts";
import * as ServerConfig from "../../config.ts";
import {
  SilanRunStore,
  type SilanCredentialContinuationItem,
  type SilanMaterial,
  type SilanRunScope,
} from "../foundation/SilanRunStore.ts";
import { SilanModelDriver } from "../model/SilanModelDriver.ts";
import type {
  AvailableBotContext,
  CurrentGroupContext,
  CurrentSpaceContext,
  SilanNowSurfaceContext,
} from "../context/SilanContext.ts";
import { snapshotWorkspaceFile } from "./SilanTools.ts";
import * as SilanActionGate from "../execution/SilanActionGate.ts";
import * as SilanRunControl from "./SilanRunControl.ts";
import type { SilanJob } from "../foundation/SilanOutbox.ts";
import * as SilanStore from "../foundation/SilanStore.ts";

import * as SilanNoteRewrite from "../workspace/SilanNoteRewrite.ts";
import * as SilanNotes from "../workspace/SilanNotes.ts";

const REPLAY_BUFFER_CAPACITY = 256;

type NoteRun = SilanActionGate.SilanRunAuthority & { readonly id: SilanJob["runId"] };
type NoteRunRead<Input, A> = (
  job: SilanJob,
  run: NoteRun,
  input: Input,
) => Effect.Effect<A, SilanNoteReadError>;

type NoteOperation<Input> = (
  caller: SilanStore.SilanCaller,
  input: Input,
) => Effect.Effect<SilanMutateNotesResult, SilanNoteMutationError>;

export class SilanService extends Context.Service<
  SilanService,
  Pick<
    SilanStore.SilanStore["Service"],
    "getConversation" | "listConversations" | "listMessages"
  > & {
    readonly recoverWork: Effect.Effect<void, SqlError.SqlError>;
    readonly listWork: (
      caller: SilanStore.SilanCaller,
      input: SilanListWorkInput,
    ) => Effect.Effect<{ readonly works: ReadonlyArray<SilanWork> }, SilanWorkRpcError>;
    readonly approveWork: (
      caller: SilanStore.SilanCaller,
      input: SilanDecideWorkInput,
    ) => Effect.Effect<SilanDecideWorkResult, SilanWorkRpcError>;
    readonly revokeWork: (
      caller: SilanStore.SilanCaller,
      input: SilanDecideWorkInput,
    ) => Effect.Effect<SilanDecideWorkResult, SilanWorkRpcError>;
    readonly startWork: (
      caller: SilanStore.SilanCaller,
      input: SilanStartWorkInput,
    ) => Effect.Effect<SilanDecideWorkResult, SilanWorkRpcError>;
    readonly cancelWork: (
      caller: SilanStore.SilanCaller,
      input: SilanCancelWorkInput,
    ) => Effect.Effect<SilanDecideWorkResult, SilanWorkRpcError>;
    readonly acceptWork: (
      caller: SilanStore.SilanCaller,
      input: SilanWorkAttemptInput,
    ) => Effect.Effect<SilanDecideWorkResult, SilanWorkRpcError>;
    readonly rejectWork: (
      caller: SilanStore.SilanCaller,
      input: SilanWorkAttemptInput,
    ) => Effect.Effect<SilanDecideWorkResult, SilanWorkRpcError>;
    readonly getBotRoster: (
      caller: SilanStore.SilanCaller,
      input?: SilanGetBotRosterInput,
    ) => Effect.Effect<SilanGetBotRosterResult, SilanAccessDeniedError>;
    readonly listBotTemplates: (
      caller: SilanStore.SilanCaller,
    ) => Effect.Effect<SilanListBotTemplatesResult, SilanAccessDeniedError>;
    readonly createBotFromTemplate: (
      caller: SilanStore.SilanCaller,
      input: SilanCreateBotFromTemplateInput,
    ) => Effect.Effect<SilanCreateBotFromTemplateResult, SilanBotRpcError>;
    readonly mutateBot: (
      caller: SilanStore.SilanCaller,
      input: SilanMutateBotInput,
    ) => Effect.Effect<SilanMutateBotResult, SilanBotRpcError>;
    readonly mutateBotCategory: (
      caller: SilanStore.SilanCaller,
      input: SilanMutateBotCategoryInput,
    ) => Effect.Effect<SilanMutateBotCategoryResult, SilanBotRpcError>;
    readonly setProjectGovernance: (
      caller: SilanStore.SilanCaller,
      input: SilanSetProjectGovernanceInput,
    ) => Effect.Effect<SilanSetProjectGovernanceResult, SilanBotRpcError>;
    readonly setSpaceGovernance: (
      caller: SilanStore.SilanCaller,
      input: SilanSetSpaceGovernanceInput,
    ) => Effect.Effect<SilanSetSpaceGovernanceResult, SilanBotRpcError>;
    readonly mutateBotGroup: (
      caller: SilanStore.SilanCaller,
      input: SilanMutateBotGroupInput,
    ) => Effect.Effect<SilanMutateBotGroupResult, SilanBotRpcError>;
    readonly launchBotThread: (
      caller: SilanStore.SilanCaller,
      input: SilanLaunchBotThreadInput,
    ) => Effect.Effect<SilanLaunchBotThreadResult, SilanBotRpcError>;
    readonly setBotRunnerOverride: (
      caller: SilanStore.SilanCaller,
      input: SilanSetBotRunnerOverrideInput,
    ) => Effect.Effect<SilanSetBotRunnerOverrideResult, SilanBotRpcError>;
    readonly stopBot: (
      caller: SilanStore.SilanCaller,
      input: SilanStopBotInput,
    ) => Effect.Effect<SilanStopBotResult, SilanBotRpcError>;
    readonly decideBotRequest: (
      caller: SilanStore.SilanCaller,
      input: SilanDecideBotRequestInput,
    ) => Effect.Effect<SilanDecideBotRequestResult, SilanBotRpcError>;
    readonly appendBotSkillNote: (
      caller: SilanStore.SilanCaller,
      input: SilanAppendBotSkillNoteInput,
    ) => Effect.Effect<SilanAppendBotSkillNoteResult, SilanBotRpcError>;
    readonly verifyRunWork: (
      job: SilanJob,
      run: NoteRun,
      commandId: CommandId,
      input: SilanWorkResultTarget,
    ) => Effect.Effect<SilanDecideWorkResult, SilanWorkRpcError>;
    readonly readRunWorkFile: (
      job: SilanJob,
      run: NoteRun,
      input: SilanReadWorkFile,
    ) => Effect.Effect<SilanReadWorkFileResult, SilanWorkRpcError>;
    readonly recordRunWorkJudgement: (
      job: SilanJob,
      run: NoteRun,
      commandId: CommandId,
      input: SilanRecordWorkJudgement,
    ) => Effect.Effect<SilanDecideWorkResult, SilanWorkRpcError>;
    readonly startRunWork: (
      job: SilanJob,
      run: NoteRun,
      commandId: CommandId,
      input: Omit<SilanStartWorkInput, "conversationId" | "commandId">,
    ) => Effect.Effect<SilanDecideWorkResult, SilanWorkRpcError>;
    readonly checkRunWork: (
      job: SilanJob,
      run: NoteRun,
      workId?: SilanWorkId,
    ) => Effect.Effect<ReadonlyArray<SilanWork>, SilanWorkRpcError>;
    readonly listAvailableWorkExecutors: () => Effect.Effect<
      ReadonlyArray<{
        readonly instanceId: string;
        readonly driver: string;
        readonly model: string;
      }>
    >;
    readonly cancelRunWork: (
      job: SilanJob,
      run: NoteRun,
      commandId: CommandId,
      input: Pick<SilanCancelWorkInput, "workId" | "expectedRevision" | "attempt">,
    ) => Effect.Effect<SilanDecideWorkResult, SilanWorkRpcError>;
    readonly proposeRunWork: (
      job: SilanJob,
      run: NoteRun,
      commandId: CommandId,
      input: SilanWorkProposal,
    ) => Effect.Effect<
      SilanDecideWorkResult & { readonly memoryGrants?: SilanGrantMemoriesToBotResult | undefined },
      SilanWorkRpcError
    >;
    readonly isBotThread: (
      environmentId: EnvironmentId,
      threadId: ThreadId,
    ) => Effect.Effect<boolean>;
    readonly searchBotMemoryForThread: (
      environmentId: EnvironmentId,
      threadId: ThreadId,
      input: { readonly query: string; readonly limit?: number | undefined },
    ) => Effect.Effect<SilanBotMemorySearchResult, SilanAccessDeniedError>;
    readonly openBotMemoryForThread: (
      environmentId: EnvironmentId,
      threadId: ThreadId,
      input: {
        readonly memoryIds?: ReadonlyArray<SilanMemoryId> | undefined;
        readonly noteObjectId?: SilanWorkObjectId | undefined;
        readonly noteSectionId?: string | undefined;
      },
    ) => Effect.Effect<SilanBotMemoryOpenResult, SilanAccessDeniedError>;
    readonly listRunBots: (
      job: SilanJob,
      run: NoteRun,
      spaceId?: SilanSpaceId | null,
      conversationId?: SilanConversationId,
    ) => Effect.Effect<
      {
        readonly availableBots: ReadonlyArray<AvailableBotContext>;
        readonly currentGroup: CurrentGroupContext | undefined;
      },
      SilanAccessDeniedError
    >;
    readonly readRunNowSurface: (
      job: SilanJob,
      run: NoteRun,
      options: {
        readonly nowMs: number;
        readonly previousUserMessageAt?: string;
        readonly timeZone?: string;
        readonly uiLocale?: string;
      },
    ) => Effect.Effect<SilanNowSurfaceContext | undefined, SilanAccessDeniedError>;
    readonly getRunSpace: (
      job: SilanJob,
      run: NoteRun,
      spaceId: SilanSpaceId,
    ) => Effect.Effect<CurrentSpaceContext | undefined, SilanAccessDeniedError>;
    readonly listRunMountableProjects: (
      job: SilanJob,
      run: NoteRun,
    ) => Effect.Effect<SilanListMountableProjectsResult, SilanAccessDeniedError>;
    readonly listRunBotTemplates: (
      job: SilanJob,
      run: NoteRun,
    ) => Effect.Effect<SilanListBotTemplatesResult, SilanAccessDeniedError>;
    readonly createRunBotFromTemplate: (
      job: SilanJob,
      run: NoteRun,
      commandId: CommandId,
      input: {
        readonly templateId: SilanBotTemplateId;
        readonly locale?: "en" | "zh" | undefined;
        readonly name?: string | undefined;
        readonly avatarPresetId?: string | undefined;
        readonly summary?: string | undefined;
        readonly instructions?: string | undefined;
        readonly tenancy?: SilanBotTenancy | undefined;
        readonly suggestedSpaces?:
          | ReadonlyArray<{
              readonly spaceId: SilanSpaceId;
              readonly role: SilanBotProjectRole;
            }>
          | undefined;
      },
    ) => Effect.Effect<SilanCreateFromTemplateRunResult, SilanBotRpcError>;
    readonly proposeRunBot: (
      job: SilanJob,
      run: NoteRun,
      commandId: CommandId,
      input: {
        readonly templateId?: SilanBotTemplateId | undefined;
        readonly avatarPresetId?: string | undefined;
        readonly name: string;
        readonly summary: string;
        readonly instructions?: string | undefined;
        readonly rationale: string;
        readonly tenancy: SilanBotTenancy;
        readonly suggestedProjects?:
          | ReadonlyArray<{
              readonly projectId: ProjectId;
              readonly role: SilanBotProjectRole;
            }>
          | undefined;
        readonly suggestedSpaces?:
          | ReadonlyArray<{
              readonly spaceId: SilanSpaceId;
              readonly role: SilanBotProjectRole;
            }>
          | undefined;
      },
    ) => Effect.Effect<SilanProposeFromRunResult, SilanBotRpcError>;
    readonly listNotes: SilanNotes.SilanNotes["Service"]["list"];
    readonly getNote: SilanNotes.SilanNotes["Service"]["get"];
    readonly listNoteBacklinks: SilanNotes.SilanNotes["Service"]["listBacklinks"];
    readonly listNoteHistory: SilanNotes.SilanNotes["Service"]["listHistory"];
    readonly getNoteHistory: SilanNotes.SilanNotes["Service"]["getHistory"];
    readonly findNotePages: (
      caller: SilanStore.SilanCaller,
      input: SilanFindNotePagesInput,
    ) => ReturnType<SilanNotes.SilanNotes["Service"]["findPages"]>;
    readonly exportNoteMarkdown: (
      caller: SilanStore.SilanCaller,
      input: SilanExportNoteMarkdownInput,
    ) => ReturnType<SilanNotes.SilanNotes["Service"]["exportMarkdown"]>;
    readonly createNotePage: NoteOperation<SilanCreateNotePageInput>;
    readonly createNoteBlock: NoteOperation<SilanCreateNoteBlockInput>;
    readonly importNoteMarkdown: NoteOperation<SilanImportNoteMarkdownInput>;
    readonly updateNotePage: NoteOperation<SilanUpdateNotePageInput>;
    readonly moveNotePage: NoteOperation<SilanMoveNotePageInput>;
    readonly setNotePageLifecycle: NoteOperation<SilanSetNotePageLifecycleInput>;
    readonly updateNoteBlocks: NoteOperation<SilanUpdateNoteBlocksInput>;
    readonly deleteNoteBlocks: NoteOperation<SilanDeleteNoteBlocksInput>;
    readonly moveNoteBlocks: NoteOperation<SilanMoveNoteBlocksInput>;
    readonly findRunNotePages: NoteRunRead<SilanFindNotePagesInput, SilanFindNotePagesResult>;
    readonly exportRunNoteMarkdown: NoteRunRead<
      SilanExportNoteMarkdownInput,
      SilanExportNoteMarkdownResult
    >;
    readonly createRunNote: (
      job: SilanJob,
      run: NoteRun,
      input: Omit<SilanCreateNotePageInput, "objectId">,
    ) => Effect.Effect<SilanMutateNotesResult, SilanNoteMutationError>;
    readonly appendRunNote: (
      job: SilanJob,
      run: NoteRun,
      input: SilanNoteWriteInput,
      namedPage: boolean,
    ) => Effect.Effect<SilanMutateNotesResult, SilanNoteMutationError>;
    readonly mutateNotes: (
      caller: SilanStore.SilanCaller,
      input: SilanMutateNotesInput,
      actor?: SilanNoteActor,
    ) => Effect.Effect<SilanMutateNotesResult, SilanNoteMutationError>;
    readonly mcpAvailable?: true;
    readonly configureMcp: (
      caller: SilanStore.SilanCaller,
      input: SilanConfigureMcpInput,
    ) => Effect.Effect<SilanConfigureMcpResult, SilanConfigureMcpError>;
    readonly listCredentials: (
      caller: SilanStore.SilanCaller,
      input: SilanListCredentialsInput,
    ) => Effect.Effect<SilanListCredentialsResult, SilanCredentialRpcError>;
    readonly listCredentialAudit: (
      caller: SilanStore.SilanCaller,
      input: SilanListCredentialAuditInput,
    ) => Effect.Effect<SilanListCredentialAuditResult, SilanCredentialRpcError>;
    readonly createCredential: (
      caller: SilanStore.SilanCaller,
      input: SilanCreateCredentialInput,
    ) => Effect.Effect<SilanCreateCredentialResult, SilanCredentialRpcError>;
    readonly rotateCredential: (
      caller: SilanStore.SilanCaller,
      input: SilanRotateCredentialInput,
    ) => Effect.Effect<SilanRotateCredentialResult, SilanCredentialRpcError>;
    readonly updateCredentialScope: (
      caller: SilanStore.SilanCaller,
      input: SilanUpdateCredentialScopeInput,
    ) => Effect.Effect<SilanUpdateCredentialScopeResult, SilanCredentialRpcError>;
    readonly revokeCredential: (
      caller: SilanStore.SilanCaller,
      input: SilanRevokeCredentialInput,
    ) => Effect.Effect<SilanRevokeCredentialResult, SilanCredentialRpcError>;
    readonly listCredentialRequests: (
      caller: SilanStore.SilanCaller,
      input: SilanListCredentialRequestsInput,
    ) => Effect.Effect<SilanListCredentialRequestsResult, SilanCredentialRpcError>;
    readonly answerCredentialRequest: (
      caller: SilanStore.SilanCaller,
      input: SilanAnswerCredentialRequestInput,
    ) => Effect.Effect<SilanAnswerCredentialRequestResult, SilanCredentialRpcError>;
    readonly reissueCredentialRequest: (
      caller: SilanStore.SilanCaller,
      requestId: SilanCredentialRequestId,
    ) => Effect.Effect<
      {
        readonly request: SilanCredentialRequestRecord;
        readonly deduplicated: boolean;
      },
      SilanCredentialRpcError
    >;
    readonly expirePendingCredentialRequests: (
      caller: SilanStore.SilanCaller,
      cutoff?: IsoDateTime,
    ) => Effect.Effect<
      {
        readonly expired: ReadonlyArray<SilanCredentialRequestRecord>;
        readonly resumedRunIds: ReadonlyArray<SilanRunId>;
      },
      SilanCredentialRpcError
    >;
    readonly listRunCredentials: (
      job: SilanJob,
      run: NoteRun,
      spaceId: SilanSpaceId | null,
      filter?: {
        readonly scope?: "eligible" | "space" | "global" | undefined;
        readonly serviceKind?: SilanCredentialServiceKind | undefined;
      },
    ) => Effect.Effect<
      ReadonlyArray<SilanCredentialSummary>,
      SilanAccessDeniedError | SilanCredentialError
    >;
    readonly requestRunCredential: (
      job: SilanJob,
      run: NoteRun,
      commandId: CommandId,
      input: {
        readonly label: string;
        readonly reason: string;
        readonly serviceKind?: SilanCredentialServiceKind | undefined;
        readonly suggestedName?: string | undefined;
        readonly suggestedEnvVar?: SilanCredentialEnvVarName | undefined;
        readonly scope: SilanCredentialRequestScope;
        readonly saveMode?: SilanCredentialRequestSaveMode | undefined;
        readonly url?: string | undefined;
      },
    ) => Effect.Effect<
      {
        readonly request: SilanCredentialRequestRecord;
        readonly deduplicated: boolean;
      },
      SilanCredentialRpcError
    >;
    readonly dispatchPendingCredentialContinuation: (
      run: SilanRunScope & { readonly id: SilanRunId; readonly sessionId: AuthSessionId },
    ) => Effect.Effect<boolean>;
    readonly runMcpTools: (
      job: SilanJob,
      run: NoteRun,
    ) => ReturnType<SilanMcp["Service"]["available"]>;
    readonly proposeRunMcpWrite: (
      job: SilanJob,
      run: NoteRun,
      commandId: CommandId,
      input: {
        readonly server: string;
        readonly tool: string;
        readonly goal: string;
        readonly arguments: SilanModelToolCall["arguments"];
        readonly askUser: boolean;
        readonly approvalReason?: string;
        readonly actions?: ReadonlyArray<SilanWorkAction>;
      },
    ) => Effect.Effect<SilanDecideWorkResult, SilanWorkRpcError | SilanMcpError>;
    readonly invokeRunMcp: (
      job: SilanJob,
      run: NoteRun,
      call: SilanModelToolCall,
      category: "read" | "write",
      beforeWrite: Effect.Effect<void, SqlError.SqlError | SilanAccessDeniedError>,
    ) => ReturnType<SilanMcp["Service"]["invoke"]>;
    readonly forkConversation: (
      caller: SilanStore.SilanCaller,
      input: SilanForkConversationInput,
    ) => Effect.Effect<SilanCreateConversationResult, SilanMutationError>;
    readonly createConversation: (
      caller: SilanStore.SilanCaller,
      input: SilanCreateConversationInput,
    ) => Effect.Effect<SilanCreateConversationResult, SilanMutationError>;
    readonly appendUserMessage: (
      caller: SilanStore.SilanCaller,
      input: SilanAppendUserMessageInput,
    ) => Effect.Effect<SilanAppendUserMessageResult, SilanMutationError>;
    readonly editAndResendLastMessage: (
      caller: SilanStore.SilanCaller,
      input: SilanEditAndResendLastMessageInput,
    ) => Effect.Effect<SilanEditAndResendLastMessageResult, SilanEditAndResendLastMessageError>;
    readonly listQueue: (
      caller: SilanStore.SilanCaller,
      input: SilanListQueueInput,
    ) => Effect.Effect<SilanListQueueResult, SilanReadError>;
    readonly mutateQueue: (
      caller: SilanStore.SilanCaller,
      input: SilanMutateQueueInput,
    ) => Effect.Effect<SilanMutateQueueResult, SilanQueueMutationError>;
    readonly dispatchNextQueued: (scope: SilanRunScope) => Effect.Effect<boolean>;
    readonly stopRun: (
      caller: SilanStore.SilanCaller,
      input: SilanStopRunInput,
    ) => Effect.Effect<SilanStopRunResult, SilanMutationError>;
    readonly setConversationTitle: (
      caller: SilanStore.SilanCaller,
      input: SilanSetConversationTitleInput,
    ) => Effect.Effect<SilanSetConversationTitleResult, SilanMutationError>;
    readonly setConversationSpace: (
      caller: SilanStore.SilanCaller,
      input: SilanSetConversationSpaceInput,
    ) => Effect.Effect<SilanSetConversationSpaceResult, SilanMutationError>;
    readonly setRunConversationTitle: (
      job: SilanJob,
      run: SilanActionGate.SilanRunAuthority & { readonly id: SilanJob["runId"] },
      input: Omit<SilanSetConversationTitleInput, "conversationId">,
    ) => Effect.Effect<SilanSetConversationTitleResult, SilanMutationError>;
    readonly setAutoConversationTitle: (
      run: SilanActionGate.SilanRunAuthority & { readonly id: SilanJob["runId"] },
      title: string,
    ) => Effect.Effect<SilanSetConversationTitleResult | undefined>;
    readonly listSpaces: (
      caller: SilanStore.SilanCaller,
      input: SilanListSpacesInput,
    ) => Effect.Effect<SilanListSpacesResult, SilanAccessDeniedError>;
    readonly getSpace: (
      caller: SilanStore.SilanCaller,
      input: SilanGetSpaceInput,
    ) => Effect.Effect<SilanGetSpaceResult, SilanSpaceReadError>;
    readonly mutateSpace: (
      caller: SilanStore.SilanCaller,
      input: SilanMutateSpaceInput,
    ) => Effect.Effect<SilanMutateSpaceResult, SilanSpaceMutationError>;
    readonly mutateRunSpace: (
      job: SilanJob,
      run: SilanActionGate.SilanRunAuthority & { readonly id: SilanJob["runId"] },
      input: Omit<SilanMutateSpaceInput, "conversationId">,
    ) => Effect.Effect<SilanMutateSpaceResult, SilanSpaceMutationError>;
    readonly listMountableProjects: (
      caller: SilanStore.SilanCaller,
      input: SilanListMountableProjectsInput,
    ) => Effect.Effect<SilanListMountableProjectsResult, SilanAccessDeniedError>;
    readonly mutateSpaceMount: (
      caller: SilanStore.SilanCaller,
      input: SilanMutateSpaceMountInput,
    ) => Effect.Effect<SilanMutateSpaceMountResult, SilanSpaceMutationError>;
    readonly listMemoryEntries: (
      caller: SilanStore.SilanCaller,
      input: SilanListMemoryEntriesInput,
    ) => Effect.Effect<SilanListMemoryEntriesResult, SilanAccessDeniedError>;
    readonly searchMemoryEntries: (
      caller: SilanStore.SilanCaller,
      input: SilanSearchMemoryEntriesInput,
    ) => Effect.Effect<SilanSearchMemoryEntriesResult, SilanAccessDeniedError>;
    readonly mutateMemoryEntry: (
      caller: SilanStore.SilanCaller,
      input: SilanMutateMemoryEntryInput,
    ) => Effect.Effect<SilanMutateMemoryEntryResult, SilanMemoryEntryMutationError>;
    readonly rememberNoteSelection: (
      caller: SilanStore.SilanCaller,
      input: SilanRememberNoteSelectionInput,
    ) => Effect.Effect<SilanRememberNoteSelectionResult, SilanRememberNoteSelectionError>;
    readonly listAgenda: (
      caller: SilanStore.SilanCaller,
      input: SilanListAgendaInput,
    ) => Effect.Effect<SilanListAgendaResult, SilanMemoryTemporalRpcError>;
    readonly setMemoryTemporal: (
      caller: SilanStore.SilanCaller,
      input: SilanSetMemoryTemporalInput,
    ) => Effect.Effect<SilanSetMemoryTemporalResult, SilanMemoryTemporalRpcError>;
    readonly mutateMemoryTemporal: (
      caller: SilanStore.SilanCaller,
      input: SilanMutateMemoryTemporalInput,
    ) => Effect.Effect<SilanMutateMemoryTemporalResult, SilanMemoryTemporalRpcError>;
    readonly exportAgendaIcs: (
      caller: SilanStore.SilanCaller,
      input: SilanExportAgendaIcsInput,
    ) => Effect.Effect<SilanExportAgendaIcsResult, SilanMemoryTemporalRpcError>;
    readonly publishMemoryRemindersFired: (
      owner: SilanStore.SilanOwner,
      reminders: ReadonlyArray<SilanMemoryReminderPayload>,
    ) => Effect.Effect<void>;
    readonly publishMemoryReminderResolved: (
      owner: SilanStore.SilanOwner,
      lineageId: SilanMemoryId,
      resolution: SilanMemoryReminderResolution,
      memoryId?: SilanMemoryId,
    ) => Effect.Effect<void>;
    readonly listMemoryAccessLog: (
      caller: SilanStore.SilanCaller,
      input: SilanListMemoryAccessLogInput,
    ) => Effect.Effect<SilanListMemoryAccessLogResult, SilanAccessDeniedError>;
    readonly listMemoryGrants: (
      caller: SilanStore.SilanCaller,
      input: SilanListMemoryGrantsInput,
    ) => Effect.Effect<SilanListMemoryGrantsResult, SilanAccessDeniedError>;
    readonly revokeMemoryGrant: (
      caller: SilanStore.SilanCaller,
      input: SilanRevokeMemoryGrantInput,
    ) => Effect.Effect<SilanRevokeMemoryGrantResult, SilanAccessDeniedError>;
    readonly listConsolidationRuns: (
      caller: SilanStore.SilanCaller,
      input: SilanListConsolidationRunsInput,
    ) => Effect.Effect<SilanListConsolidationRunsResult, SilanReadError>;
    readonly runMemoryConsolidation: (
      caller: SilanStore.SilanCaller,
      input: SilanRunMemoryConsolidationInput,
    ) => Effect.Effect<SilanRunMemoryConsolidationResult, SilanConsolidationMutationError>;
    readonly undoConsolidationBatch: (
      caller: SilanStore.SilanCaller,
      input: SilanUndoConsolidationBatchInput,
    ) => Effect.Effect<SilanUndoConsolidationBatchResult, SilanConsolidationMutationError>;
    readonly acknowledgeMemoryRestoration: (
      caller: SilanStore.SilanCaller,
      input: SilanAcknowledgeMemoryRestorationInput,
    ) => Effect.Effect<SilanAcknowledgeMemoryRestorationResult, SilanReadError>;
    readonly publishMemoryChanged: (owner: SilanStore.SilanOwner) => Effect.Effect<void>;
    readonly publishMemoryRestorations: (
      owner: SilanStore.SilanOwner,
      restorations: ReadonlyArray<SilanMemoryRestorationRecord>,
    ) => Effect.Effect<void>;
    readonly proposeRunWorkingRule: (
      job: SilanJob,
      run: SilanActionGate.SilanRunAuthority & Pick<SilanRunProjection, "id" | "inputMessageId">,
      input: { readonly proposal: SilanWorkingRuleProposal },
    ) => Effect.Effect<SilanProposeWorkingRuleResult, SilanMemoryEntryMutationError>;
    readonly mergeRunWorkingRule: (
      job: SilanJob,
      run: SilanActionGate.SilanRunAuthority & Pick<SilanRunProjection, "id">,
    ) => Effect.Effect<void>;
    readonly modelConfigured: Effect.Effect<boolean>;
    readonly subscribeRuns: (
      caller: SilanStore.SilanCaller,
      input: SilanSubscribeRunsInput,
    ) => Stream.Stream<SilanRunEvent, SilanReadError>;
    readonly subscribe: (
      caller: SilanStore.SilanCaller,
      input?: SilanSubscribeInput,
    ) => Stream.Stream<SilanStreamEvent, SilanAccessDeniedError>;
  }
>()("t3/silan/runtime/SilanService") {}

type SilanLiveEvent = Exclude<SilanStreamEvent, { readonly type: "snapshot" }>;

const make = Effect.gen(function* () {
  const store = yield* SilanStore.SilanStore;
  const notes = yield* SilanNotes.SilanNotes;
  const noteRewrite = Option.getOrUndefined(
    yield* Effect.serviceOption(SilanNoteRewrite.SilanNoteRewrite),
  );
  const work = yield* SilanWorkPolicy;
  const bots = yield* SilanBotService;
  const mcp = Option.getOrUndefined(yield* Effect.serviceOption(SilanMcp));
  const mcpUnavailable = Effect.fail(new SilanMcpError({ reason: "unavailable" }));
  const delegation = Option.getOrUndefined(yield* Effect.serviceOption(SilanDelegationService));
  const unavailable = Effect.fail(new SilanWorkError({ reason: "providerUnavailable" }));
  const runs = yield* SilanRunStore;
  const outbox = yield* SilanOutbox;
  const actions = yield* SilanActionGate.SilanActionGate;
  const control = yield* SilanRunControl.SilanRunControl;
  const model = yield* SilanModelDriver;
  const spaces = yield* SilanSpaces;
  const credentials = yield* SilanCredentials;
  const execution = Option.getOrUndefined(yield* Effect.serviceOption(SilanExecutionPort));
  const experiences = yield* SilanExperiences;
  const consolidator = yield* SilanMemoryConsolidator;
  const unifiedMemory = Option.getOrUndefined(yield* Effect.serviceOption(UnifiedMemoryStore));
  const memoryTemporal = Option.getOrUndefined(yield* Effect.serviceOption(SilanMemoryTemporal));
  const memoryIndex = yield* SilanMemoryIndex;
  const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig.ServerConfig));
  const attachmentServices = yield* captureSilanAttachmentServices;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const encoder = new TextEncoder();
  const prepareRun = Effect.fn("SilanService.prepareRun")(function* (
    request: SilanRunRequest,
    references: ReadonlyArray<SilanMaterial>,
    attachments?: ReadonlyArray<ChatAttachment>,
  ) {
    const files = yield* Effect.forEach(request.workspaceFiles ?? [], (grant) =>
      snapshotWorkspaceFile(grant, config),
    );
    const extracted = yield* extractAttachmentMaterials(attachmentServices, attachments);
    const snapshots = yield* Effect.forEach(
      [...request.materials, ...files, ...extracted],
      (snapshot) =>
        Effect.gen(function* () {
          return {
            ...snapshot,
            revision: 1 as const,
            materialId: yield* random.uuidV4(),
            digest: yield* digest.digestHex(Digest.sha256, encoder.encode(snapshot.text)),
          };
        }),
    );
    return [...snapshots, ...references];
  });
  // The store binds this service instance to one environment and its single owner scope.
  const events = yield* Effect.acquireRelease(
    PubSub.sliding<SilanLiveEvent>(REPLAY_BUFFER_CAPACITY),
    PubSub.shutdown,
  );
  const gate = yield* Semaphore.make(1);
  const replayBuffer: Array<SilanLiveEvent> = [];

  const publishLiveEvent = Effect.fn("SilanService.publishLiveEvent")(function* (
    event: SilanLiveEvent,
  ) {
    replayBuffer.push(event);
    if (replayBuffer.length > REPLAY_BUFFER_CAPACITY) {
      replayBuffer.shift();
    }
    yield* PubSub.publish<SilanLiveEvent>(events, event);
  });

  const forkConversation = Effect.fn("SilanService.forkConversation")(
    function* (caller: SilanStore.SilanCaller, input: SilanForkConversationInput) {
      const { result, replayed, sequence } = yield* store.forkConversation(
        caller,
        input,
        memoryIndex.copyForkMemories,
      );
      if (!replayed) {
        yield* publishLiveEvent({
          type: "conversationCreated",
          environmentId: result.conversation.environmentId,
          ownerScope: result.conversation.ownerScope,
          sequence,
          conversation: result.conversation,
        });
      }
      return result;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const createConversation = Effect.fn("SilanService.createConversation")(
    function* (caller: SilanStore.SilanCaller, input: SilanCreateConversationInput) {
      const { result, replayed, sequence } = yield* store.createConversation(
        caller,
        input,
        prepareRun,
        notes.pinReference,
      );
      if (!replayed) {
        yield* publishLiveEvent({
          type: "conversationCreated",
          environmentId: result.conversation.environmentId,
          ownerScope: result.conversation.ownerScope,
          sequence,
          conversation: result.conversation,
          ...(result.message ? { message: result.message } : {}),
        });
      }
      if (!replayed && result.runId) {
        yield* runs.publish(result.conversation.id);
        yield* outbox.wake("foreground");
      }
      return result;
    },
    // Keep commit and publication ordered even if the originating socket disconnects.
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const appendUserMessage = Effect.fn("SilanService.appendUserMessage")(
    function* (caller: SilanStore.SilanCaller, input: SilanAppendUserMessageInput) {
      const { result, replayed, sequence } = yield* store.appendUserMessage(
        caller,
        input,
        prepareRun,
        notes.pinReference,
        (commit) => control.synchronizeAppend(input.conversationId, commit),
      );
      if (!replayed) {
        yield* publishLiveEvent({
          ...("continueFromRunId" in input
            ? { type: "conversationUpdated" as const }
            : { type: "messageAppended" as const, message: result.message }),
          environmentId: result.conversation.environmentId,
          ownerScope: result.conversation.ownerScope,
          sequence,
          conversation: result.conversation,
        });
      }
      if (!replayed && result.runId) {
        yield* runs.publish(result.conversation.id);
        yield* outbox.wake("foreground");
      }
      return result;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const editAndResendLastMessage = Effect.fn("SilanService.editAndResendLastMessage")(
    function* (caller: SilanStore.SilanCaller, input: SilanEditAndResendLastMessageInput) {
      const { result, replayed, sequence, memorySequence } = yield* store.editAndResendLastMessage(
        caller,
        input,
        prepareRun,
        notes.pinReference,
        (commit) => control.synchronizeAppend(input.conversationId, commit),
      );
      if (!replayed) {
        yield* publishLiveEvent({
          type: "messageReplaced",
          environmentId: result.conversation.environmentId,
          ownerScope: result.conversation.ownerScope,
          sequence,
          conversation: result.conversation,
          replacedMessageId: result.replacedMessageId,
          message: result.message,
        });
        if (memorySequence > 0) {
          yield* publishLiveEvent({
            type: "memoryChanged",
            environmentId: result.conversation.environmentId,
            ownerScope: result.conversation.ownerScope,
            sequence: memorySequence,
          });
        }
        yield* runs.publish(result.conversation.id);
        yield* outbox.wake("foreground");
      }
      return result;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const listQueue = Effect.fn("SilanService.listQueue")(
    (caller: SilanStore.SilanCaller, input: SilanListQueueInput) => store.listQueue(caller, input),
  );

  const mutateQueue = Effect.fn("SilanService.mutateQueue")(
    function* (caller: SilanStore.SilanCaller, input: SilanMutateQueueInput) {
      const { result, replayed, messageSequence, queueSequence } = yield* store.mutateQueue(
        caller,
        input,
        prepareRun,
        notes.pinReference,
        (runCommit, getStoppedRunIds) =>
          control.synchronizeQueueMutation(input.conversationId, runCommit, getStoppedRunIds),
      );
      if (!replayed) {
        if (messageSequence > 0 && result.conversation && result.message) {
          yield* publishLiveEvent({
            type: "messageAppended",
            environmentId: result.conversation.environmentId,
            ownerScope: result.conversation.ownerScope,
            sequence: messageSequence,
            conversation: result.conversation,
            message: result.message,
          });
        }
        if (queueSequence > 0) {
          yield* publishLiveEvent({
            type: "queueUpdated",
            environmentId: result.receipt.environmentId,
            ownerScope: result.receipt.targetScope,
            sequence: queueSequence,
            conversationId: input.conversationId,
            queuedMessages: result.queuedMessages,
          });
        }
        if (result.runId) {
          yield* runs.publish(input.conversationId);
          yield* outbox.wake("foreground");
        }
      }
      return result;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const dispatchNextQueued = Effect.fn("SilanService.dispatchNextQueued")(
    function* (scope: SilanRunScope) {
      const dispatched = yield* store.dispatchNextQueued(scope);
      if (!dispatched) return false;
      yield* publishLiveEvent({
        type: "messageAppended",
        environmentId: dispatched.conversation.environmentId,
        ownerScope: dispatched.conversation.ownerScope,
        sequence: dispatched.messageSequence,
        conversation: dispatched.conversation,
        message: dispatched.message,
      });
      yield* publishLiveEvent({
        type: "queueUpdated",
        environmentId: dispatched.conversation.environmentId,
        ownerScope: dispatched.conversation.ownerScope,
        sequence: dispatched.queueSequence,
        conversationId: scope.conversationId,
        queuedMessages: dispatched.queuedMessages,
      });
      if (dispatched.runId) {
        yield* runs.publish(scope.conversationId);
        yield* outbox.wake("foreground");
      }
      return true;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const writeTitle = Effect.fn("SilanService.writeTitle")(
    function* (
      authorize: ReturnType<typeof control.fenceRunning>,
      input: SilanSetConversationTitleInput,
      job?: SilanJob,
    ) {
      const { result, replayed, sequence } = yield* outbox
        .transaction(
          Effect.gen(function* () {
            const owner = yield* authorize;
            const committed = yield* store.setConversationTitle(
              owner,
              input,
              job ? "silan" : "client",
            );
            const { title } = committed.result.conversation;
            if (job && !committed.replayed && title !== null) {
              if (!(yield* runs.recordActivity(job.runId, job.lease, { kind: "title", title }))) {
                return yield* new SilanAccessDeniedError({});
              }
            }
            return committed;
          }),
        )
        .pipe(Effect.catchTags({ SqlError: Effect.die }));
      if (!replayed) {
        if (job) yield* runs.publish(input.conversationId);
        const { conversation } = result;
        yield* publishLiveEvent({
          type: "conversationUpdated",
          environmentId: conversation.environmentId,
          ownerScope: conversation.ownerScope,
          sequence,
          conversation,
        });
      }
      return result;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const setConversationTitle = Effect.fn("SilanService.setConversationTitle")(
    (caller: SilanStore.SilanCaller, input: SilanSetConversationTitleInput) =>
      writeTitle(actions.authorizeClient(caller), input),
  );

  const setConversationSpace = Effect.fn("SilanService.setConversationSpace")(
    function* (caller: SilanStore.SilanCaller, input: SilanSetConversationSpaceInput) {
      const { result, replayed, sequence } = yield* outbox
        .transaction(
          Effect.gen(function* () {
            const owner = yield* actions.authorizeClient(caller);
            return yield* store.setConversationSpace(owner, input);
          }),
        )
        .pipe(Effect.catchTags({ SqlError: Effect.die }));
      if (!replayed && sequence > 0) {
        yield* publishLiveEvent({
          type: "conversationUpdated",
          environmentId: result.conversation.environmentId,
          ownerScope: result.conversation.ownerScope,
          sequence,
          conversation: result.conversation,
        });
      }
      return result;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const setRunConversationTitle = Effect.fn("SilanService.setRunConversationTitle")(function* (
    job: SilanJob,
    run: SilanActionGate.SilanRunAuthority & { readonly id: SilanJob["runId"] },
    input: Omit<SilanSetConversationTitleInput, "conversationId">,
  ) {
    return yield* writeTitle(
      control.fenceRunning(job, run),
      {
        ...input,
        conversationId: run.conversationId,
      },
      job,
    );
  });

  const setAutoConversationTitle = Effect.fn("SilanService.setAutoConversationTitle")(
    function* (
      run: SilanActionGate.SilanRunAuthority & { readonly id: SilanJob["runId"] },
      title: string,
    ) {
      const committed = yield* outbox
        .transaction(
          Effect.gen(function* () {
            const owner = yield* control.authorizeRun(run);
            const current = yield* store.readConversation(owner, run.conversationId);
            if (current.title !== null || current.lifecycle !== "active") {
              return undefined;
            }
            const written = yield* store.setConversationTitle(
              owner,
              {
                commandId: CommandId.make(`silan:auto-title:${run.id}`),
                conversationId: run.conversationId,
                expectedRevision: current.revision,
                title,
              },
              "silan",
            );
            const savedTitle = written.result.conversation.title;
            let recordedActivity = false;
            if (!written.replayed && savedTitle !== null) {
              recordedActivity = yield* runs.recordCompletedActivity(run.id, {
                kind: "title",
                title: savedTitle,
              });
            }
            return { ...written, recordedActivity };
          }),
        )
        .pipe(
          Effect.catchTags({
            SilanAccessDeniedError: () => Effect.undefined,
            SilanConversationNotFoundError: () => Effect.undefined,
            SilanRevisionConflictError: () => Effect.undefined,
            SilanCommandConflictError: () => Effect.undefined,
            SilanValidationError: () => Effect.undefined,
            SilanRunRequestError: () => Effect.undefined,
            SqlError: Effect.die,
          }),
        );
      if (!committed) return undefined;
      if (!committed.replayed) {
        if (committed.recordedActivity) yield* runs.publish(run.conversationId);
        const { conversation } = committed.result;
        yield* publishLiveEvent({
          type: "conversationUpdated",
          environmentId: conversation.environmentId,
          ownerScope: conversation.ownerScope,
          sequence: committed.sequence,
          conversation,
        });
      }
      return committed.result;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const listMemoryEntries = Effect.fn("SilanService.listMemoryEntries")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanListMemoryEntriesInput,
  ): Effect.fn.Return<SilanListMemoryEntriesResult, SilanAccessDeniedError> {
    const owner = yield* actions.authorizeClient(caller);
    if (!unifiedMemory) {
      return {
        entries: [],
        nextCursor: null,
        ...(input.includeSuppressed ? { suppressions: [] } : {}),
        stats: { activeCount: 0, pinnedCount: 0, waitingCount: 0 },
      };
    }
    const page = yield* unifiedMemory.list(owner, input);
    const stats = yield* unifiedMemory.getStats(owner);
    const suppressions = input.includeSuppressed
      ? yield* unifiedMemory.listSuppressions(owner, { mode: "block" })
      : undefined;
    return {
      entries: page.entries,
      nextCursor: page.nextCursor,
      ...(suppressions !== undefined ? { suppressions } : {}),
      stats,
    };
  });

  const searchMemoryEntries = Effect.fn("SilanService.searchMemoryEntries")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanSearchMemoryEntriesInput,
  ): Effect.fn.Return<SilanSearchMemoryEntriesResult, SilanAccessDeniedError> {
    const owner = yield* actions.authorizeClient(caller);
    if (!unifiedMemory) return { entries: [] };
    const entries = yield* unifiedMemory.searchConsole(owner, input);
    return { entries };
  });

  const listMemoryAccessLog = Effect.fn("SilanService.listMemoryAccessLog")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanListMemoryAccessLogInput,
  ): Effect.fn.Return<SilanListMemoryAccessLogResult, SilanAccessDeniedError> {
    const owner = yield* actions.authorizeClient(caller);
    if (!unifiedMemory) return { entries: [], nextCursor: null };
    return yield* unifiedMemory.listAccessLogDetailed(owner, input);
  });

  const listMemoryGrants = Effect.fn("SilanService.listMemoryGrants")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanListMemoryGrantsInput,
  ): Effect.fn.Return<SilanListMemoryGrantsResult, SilanAccessDeniedError> {
    const owner = yield* actions.authorizeClient(caller);
    if (!unifiedMemory) return { grants: [] };
    const grants = yield* unifiedMemory.listMemoryGrantsDetailed(owner, input);
    return { grants };
  });

  const publishUnifiedMemoryChange = Effect.fn("SilanService.publishUnifiedMemoryChange")(
    function* (owner: SilanStore.SilanOwner, advanceContextEpoch: boolean) {
      const now = DateTime.formatIso(yield* DateTime.now);
      const epoch = advanceContextEpoch ? yield* store.advanceEpoch(owner, now) : undefined;
      const sequence = yield* store.nextScopeEventSequence(owner, now);
      if (sequence > 0) {
        yield* publishLiveEvent({
          type: "memoryChanged",
          environmentId: owner.environmentId,
          ownerScope: owner.ownerScope,
          sequence,
        });
      }
      return { epoch, sequence, now };
    },
    Effect.orDie,
  );

  const revokeMemoryGrant = Effect.fn("SilanService.revokeMemoryGrant")(
    function* (
      caller: SilanStore.SilanCaller,
      input: SilanRevokeMemoryGrantInput,
    ): Effect.fn.Return<SilanRevokeMemoryGrantResult, SilanAccessDeniedError> {
      const owner = yield* actions.authorizeClient(caller);
      if (!unifiedMemory) return { revoked: false };
      const revoked = yield* unifiedMemory.revokeMemoryGrant(owner, {
        grantId: input.grantId,
        revokedBy: "user",
      });
      if (revoked) {
        yield* publishUnifiedMemoryChange(owner, false);
      }
      return { revoked };
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const mapMemoryStoreError = (err: { readonly reason: SilanMemoryEntryError["reason"] }) =>
    new SilanMemoryEntryError({ reason: err.reason });

  const mutateMemoryEntry = Effect.fn("SilanService.mutateMemoryEntry")(
    function* (
      caller: SilanStore.SilanCaller,
      input: SilanMutateMemoryEntryInput,
    ): Effect.fn.Return<SilanMutateMemoryEntryResult, SilanMemoryEntryMutationError> {
      const owner = yield* actions.authorizeClient(caller);
      if (!unifiedMemory) {
        return yield* new SilanMemoryEntryError({ reason: "invalidChange" });
      }
      const { change } = input;
      const existingBefore =
        "memoryId" in change ? yield* unifiedMemory.get(owner, change.memoryId) : null;
      const forgottenReminderLineage =
        change.action === "forget" && existingBefore !== null && memoryTemporal !== undefined
          ? yield* memoryTemporal
              .getByLineage(owner, existingBefore.lineageId)
              .pipe(
                Effect.map((facet) =>
                  facet !== null &&
                  (facet.reminderState === "fired" ||
                    facet.reminderState === "snoozed" ||
                    facet.reminderState === "armed")
                    ? existingBefore.lineageId
                    : null,
                ),
              )
          : null;
      if (
        change.action === "forget" ||
        change.action === "retract" ||
        change.action === "block" ||
        (change.action === "resolveConflict" && change.resolution === "keepExisting")
      ) {
        consolidator.recordClientIntentionalRemoval(owner, change.memoryId);
        if (existingBefore) {
          consolidator.recordClientIntentionalRemoval(owner, existingBefore.lineageId);
        }
      }
      let invalidatePolicyScopeId: string | undefined;
      const resolvePolicyScopeId = (entry: NonNullable<typeof existingBefore>) =>
        entry.scope.kind === "conversation" ? entry.scope.conversationId : "";
      const resolveSuppressionTarget = (entry: NonNullable<typeof existingBefore>) => {
        const ruleKey =
          entry.ruleKey ??
          (entry.inferenceCategory
            ? `inference:${entry.inferenceCategory}`
            : entry.origin === "userStated"
              ? null
              : "inference:personal");
        if (ruleKey === null) return null;
        const scopeKind =
          entry.scope.kind === "conversation"
            ? ("conversation" as const)
            : entry.scope.kind === "space"
              ? ("space" as const)
              : ("global" as const);
        const scopeId =
          entry.scope.kind === "conversation"
            ? entry.scope.conversationId
            : entry.scope.kind === "space"
              ? entry.scope.spaceId
              : "";
        return { ruleKey, scopeKind, scopeId };
      };
      const nextCutoffSequence = () =>
        DateTime.now.pipe(
          Effect.flatMap((now) => store.nextScopeEventSequence(owner, DateTime.formatIso(now))),
          Effect.orDie,
        );
      const runMutation = Effect.gen(function* () {
        switch (change.action) {
          case "record": {
            // The console can record before any conversation has created the owner's scope row.
            yield* store.ensureScopeState(owner, DateTime.formatIso(yield* DateTime.now));
            const entry = yield* unifiedMemory.record(owner, {
              scope: change.scope,
              kind: change.kind,
              body: change.body,
              ...(change.sensitivity !== undefined ? { sensitivity: change.sensitivity } : {}),
              ...(change.pinned !== undefined ? { pinned: change.pinned } : {}),
              ...(change.replacesMemoryId !== undefined
                ? { replacesMemoryId: change.replacesMemoryId }
                : {}),
              origin: "userStated",
              author: { kind: "user", principalId: owner.principalId },
              status: "active",
              confirmed: true,
            });
            return { entry, deleted: false } satisfies SilanMutateMemoryEntryResult;
          }
          case "revise": {
            const entry = yield* unifiedMemory.revise(owner, {
              memoryId: change.memoryId,
              expectedRevision: change.expectedRevision,
              body: change.body,
              origin: "userStated",
              author: { kind: "user", principalId: owner.principalId },
              confirmed: true,
            });
            if (existingBefore && (existingBefore.ruleKey || existingBefore.inferenceCategory)) {
              invalidatePolicyScopeId = resolvePolicyScopeId(existingBefore);
            }
            return { entry, deleted: false } satisfies SilanMutateMemoryEntryResult;
          }
          case "confirm": {
            const entry = yield* unifiedMemory.confirm(owner, {
              memoryId: change.memoryId,
              expectedRevision: change.expectedRevision,
            });
            if (existingBefore && (existingBefore.ruleKey || existingBefore.inferenceCategory)) {
              invalidatePolicyScopeId = resolvePolicyScopeId(existingBefore);
            }
            return { entry, deleted: false } satisfies SilanMutateMemoryEntryResult;
          }
          case "pause": {
            const entry = yield* unifiedMemory.pause(owner, {
              memoryId: change.memoryId,
              expectedRevision: change.expectedRevision,
            });
            if (existingBefore && (existingBefore.ruleKey || existingBefore.inferenceCategory)) {
              invalidatePolicyScopeId = resolvePolicyScopeId(existingBefore);
            }
            return { entry, deleted: false } satisfies SilanMutateMemoryEntryResult;
          }
          case "resume": {
            const entry = yield* unifiedMemory.resume(owner, {
              memoryId: change.memoryId,
              expectedRevision: change.expectedRevision,
            });
            if (existingBefore && (existingBefore.ruleKey || existingBefore.inferenceCategory)) {
              invalidatePolicyScopeId = resolvePolicyScopeId(existingBefore);
            }
            return { entry, deleted: false } satisfies SilanMutateMemoryEntryResult;
          }
          case "retract": {
            const entry = yield* unifiedMemory.retract(owner, {
              memoryId: change.memoryId,
              expectedRevision: change.expectedRevision,
            });
            if (existingBefore) {
              const target = resolveSuppressionTarget(existingBefore);
              if (target) {
                yield* unifiedMemory.upsertSuppression(owner, {
                  ...target,
                  mode: "ignoreEarlier",
                  evidenceCutoffSequence: yield* nextCutoffSequence(),
                });
                invalidatePolicyScopeId = resolvePolicyScopeId(existingBefore);
              }
            }
            return { entry, deleted: false } satisfies SilanMutateMemoryEntryResult;
          }
          case "setPinned": {
            const entry = yield* unifiedMemory.setPinned(owner, {
              memoryId: change.memoryId,
              expectedRevision: change.expectedRevision,
              pinned: change.pinned,
            });
            return { entry, deleted: false } satisfies SilanMutateMemoryEntryResult;
          }
          case "setScope": {
            const entry = yield* unifiedMemory.setScope(owner, {
              memoryId: change.memoryId,
              expectedRevision: change.expectedRevision,
              scope: change.scope,
            });
            if (existingBefore && (existingBefore.ruleKey || existingBefore.inferenceCategory)) {
              invalidatePolicyScopeId = resolvePolicyScopeId(existingBefore);
            }
            return { entry, deleted: false } satisfies SilanMutateMemoryEntryResult;
          }
          case "forget": {
            yield* unifiedMemory.forget(owner, {
              memoryId: change.memoryId,
              expectedRevision: change.expectedRevision,
            });
            if (existingBefore && (existingBefore.ruleKey || existingBefore.inferenceCategory)) {
              invalidatePolicyScopeId = resolvePolicyScopeId(existingBefore);
            }
            return { deleted: true } satisfies SilanMutateMemoryEntryResult;
          }
          case "block": {
            if (!existingBefore) {
              return yield* new SilanMemoryEntryError({ reason: "notFound" });
            }
            const entry = yield* unifiedMemory.retract(owner, {
              memoryId: change.memoryId,
              expectedRevision: change.expectedRevision,
            });
            const target = resolveSuppressionTarget(existingBefore);
            if (target !== null) {
              yield* unifiedMemory.upsertSuppression(owner, {
                ...target,
                mode: "block",
                evidenceCutoffSequence: yield* nextCutoffSequence(),
              });
              const retractedSiblings = yield* unifiedMemory.retractByRuleKey(owner, {
                scopeKind: target.scopeKind,
                scopeId: target.scopeId,
                ruleKey: target.ruleKey,
                excludeMemoryId: change.memoryId,
              });
              for (const sibling of retractedSiblings) {
                consolidator.recordClientIntentionalRemoval(owner, sibling.id);
                consolidator.recordClientIntentionalRemoval(owner, sibling.lineageId);
              }
              invalidatePolicyScopeId = resolvePolicyScopeId(existingBefore);
            }
            return { entry, deleted: false } satisfies SilanMutateMemoryEntryResult;
          }
          case "unblock": {
            yield* unifiedMemory.unblockSuppression(owner, {
              scopeKind: change.scopeKind,
              scopeId: change.scopeId,
              ruleKey: change.ruleKey,
              evidenceCutoffSequence: yield* nextCutoffSequence(),
            });
            invalidatePolicyScopeId = change.scopeKind === "conversation" ? change.scopeId : "";
            return { deleted: false } satisfies SilanMutateMemoryEntryResult;
          }
          case "blockSuppression": {
            yield* unifiedMemory.upsertSuppression(owner, {
              scopeKind: change.scopeKind,
              scopeId: change.scopeId,
              ruleKey: change.ruleKey,
              mode: "block",
              evidenceCutoffSequence: yield* nextCutoffSequence(),
            });
            const retractedEntries = yield* unifiedMemory.retractByRuleKey(owner, {
              scopeKind: change.scopeKind,
              scopeId: change.scopeId,
              ruleKey: change.ruleKey,
            });
            for (const entry of retractedEntries) {
              consolidator.recordClientIntentionalRemoval(owner, entry.id);
              consolidator.recordClientIntentionalRemoval(owner, entry.lineageId);
            }
            invalidatePolicyScopeId = change.scopeKind === "conversation" ? change.scopeId : "";
            return { deleted: false } satisfies SilanMutateMemoryEntryResult;
          }
          case "resolveConflict": {
            if (change.resolution === "keepExisting") {
              const entry = yield* unifiedMemory.retract(owner, {
                memoryId: change.memoryId,
                expectedRevision: change.expectedRevision,
              });
              return { entry, deleted: false } satisfies SilanMutateMemoryEntryResult;
            }
            const candidate = yield* unifiedMemory.get(owner, change.memoryId);
            const entry = yield* unifiedMemory.confirm(owner, {
              memoryId: change.memoryId,
              expectedRevision: change.expectedRevision,
            });
            if (change.resolution === "replaceWithCandidate" && candidate?.conflictWithId) {
              const conflicting = yield* unifiedMemory.get(owner, candidate.conflictWithId);
              if (conflicting && conflicting.status === "active") {
                yield* unifiedMemory
                  .pause(owner, {
                    memoryId: conflicting.id,
                    expectedRevision: conflicting.revision,
                  })
                  .pipe(Effect.ignore);
              }
            }
            return { entry, deleted: false } satisfies SilanMutateMemoryEntryResult;
          }
        }
      }).pipe(
        Effect.catchTags({
          SilanMemoryStoreError: (err) => Effect.fail(mapMemoryStoreError(err)),
        }),
      );

      const result = yield* runMutation;
      const published = yield* publishUnifiedMemoryChange(owner, true);
      if (forgottenReminderLineage !== null) {
        const sequence = yield* store
          .nextScopeEventSequence(owner, published.now)
          .pipe(Effect.catchTags({ SqlError: Effect.die }));
        yield* publishLiveEvent({
          type: "memoryReminderResolved",
          environmentId: owner.environmentId,
          ownerScope: owner.ownerScope,
          sequence,
          lineageId: forgottenReminderLineage,
          ...(existingBefore !== null ? { memoryId: existingBefore.id } : {}),
          resolution: "forgotten",
        });
      }
      if (invalidatePolicyScopeId !== undefined && published.epoch !== undefined) {
        yield* unifiedMemory.invalidateInference(owner, invalidatePolicyScopeId, published.epoch);
      }
      return result;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const rememberNoteSelection = Effect.fn("SilanService.rememberNoteSelection")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanRememberNoteSelectionInput,
  ): Effect.fn.Return<SilanRememberNoteSelectionResult, SilanRememberNoteSelectionError> {
    if (!noteRewrite) {
      return yield* Effect.die(new Error("SilanNoteRewrite is unavailable"));
    }
    const result = yield* noteRewrite.rememberSelection(caller, input);
    const owner = yield* actions.authorizeClient(caller);
    yield* publishUnifiedMemoryChange(owner, false);
    return result;
  });

  const commitRunContextChange = Effect.fn("SilanService.commitRunContextChange")(
    <C extends SilanStore.Committed<Pick<SilanMutateSpaceResult, "scopeContextEpoch">>, E>(
      job: SilanJob,
      run: SilanActionGate.SilanRunAuthority & { readonly id: SilanJob["runId"] },
      mutate: (
        authorize: Effect.Effect<SilanStore.SilanOwner, SilanAccessDeniedError>,
      ) => Effect.Effect<C, E>,
      activity: (result: C["result"]) => SilanRunActivity,
    ) =>
      outbox
        .transaction(
          Effect.gen(function* () {
            const committed = yield* mutate(
              control.fenceRunning(job, run).pipe(Effect.catchTags({ SqlError: Effect.die })),
            );
            const epoch = committed.result.scopeContextEpoch;
            if (
              committed.sequence > 0 &&
              epoch !== run.epoch &&
              !(yield* runs.advanceContextEpoch(run, job.lease, epoch))
            ) {
              return yield* new SilanAccessDeniedError({});
            }
            if (
              committed.sequence > 0 &&
              !(yield* runs.recordActivity(run.id, job.lease, activity(committed.result)))
            ) {
              return yield* new SilanAccessDeniedError({});
            }
            return committed;
          }),
        )
        .pipe(
          Effect.tap(({ sequence }) =>
            sequence > 0 ? runs.publish(run.conversationId) : Effect.void,
          ),
        ),
  );

  const captureSpaceSource = (
    scope: SilanActionGate.SilanRunAuthority extends infer _
      ? Parameters<typeof experiences.captureMessage>[0]
      : never,
    messageId: Parameters<typeof experiences.captureMessage>[1],
    now: string,
  ) =>
    experiences
      .captureMessage(scope, messageId, now)
      .pipe(Effect.mapError(() => new SilanSpaceError({ reason: "sourceNotFound" })));

  const publishSpaceMutation = Effect.fn("SilanService.publishSpaceMutation")(function* ({
    result,
    replayed,
    sequence,
    boundConversationSequence,
  }: SilanStore.Committed<SilanMutateSpaceResult> & {
    readonly boundConversationSequence?: number;
  }) {
    if (!replayed) {
      const pending: Array<SilanLiveEvent> = [];
      if (sequence > 0) {
        pending.push({
          type: "spacesChanged",
          environmentId: result.receipt.environmentId,
          ownerScope: result.receipt.targetScope,
          sequence,
          spaceIds: [result.space.id],
        });
      }
      if (
        result.boundConversation !== undefined &&
        boundConversationSequence !== undefined &&
        boundConversationSequence > 0
      ) {
        pending.push({
          type: "conversationUpdated",
          environmentId: result.boundConversation.environmentId,
          ownerScope: result.boundConversation.ownerScope,
          sequence: boundConversationSequence,
          conversation: result.boundConversation,
        });
      }
      pending.sort((left, right) => left.sequence - right.sequence);
      for (const event of pending) {
        yield* publishLiveEvent(event);
      }
    }
    return result;
  });

  const listSpaces = Effect.fn("SilanService.listSpaces")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanListSpacesInput,
  ) {
    return yield* spaces.list(yield* actions.authorizeClient(caller), input);
  });

  const getSpace = Effect.fn("SilanService.getSpace")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanGetSpaceInput,
  ) {
    return yield* spaces.get(yield* actions.authorizeClient(caller), input);
  });

  const mutateSpace = Effect.fn("SilanService.mutateSpace")(
    (caller: SilanStore.SilanCaller, input: SilanMutateSpaceInput) =>
      spaces
        .mutate(actions.authorizeClient(caller), input, "client", captureSpaceSource)
        .pipe(Effect.flatMap(publishSpaceMutation)),
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const mutateRunSpace = Effect.fn("SilanService.mutateRunSpace")(
    (
      job: SilanJob,
      run: SilanActionGate.SilanRunAuthority & { readonly id: SilanJob["runId"] },
      input: Omit<SilanMutateSpaceInput, "conversationId">,
    ) =>
      commitRunContextChange(
        job,
        run,
        (authorize) =>
          spaces.mutate(
            authorize,
            { ...input, conversationId: run.conversationId },
            "silan",
            captureSpaceSource,
          ),
        ({ space }) => ({
          kind: "space",
          action: input.change.action,
          title: space.title,
          status: space.status,
        }),
      ).pipe(Effect.catchTags({ SqlError: Effect.die }), Effect.flatMap(publishSpaceMutation)),
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const listMountableProjects = Effect.fn("SilanService.listMountableProjects")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanListMountableProjectsInput,
  ) {
    return yield* spaces.listMountableProjects(yield* actions.authorizeClient(caller), input);
  });

  const mutateSpaceMount = Effect.fn("SilanService.mutateSpaceMount")(
    function* (caller: SilanStore.SilanCaller, input: SilanMutateSpaceMountInput) {
      const { result, replayed, sequence } = yield* spaces.mutateMount(
        actions.authorizeClient(caller),
        input,
      );
      if (!replayed && sequence > 0) {
        yield* publishLiveEvent({
          type: "spacesChanged",
          environmentId: result.receipt.environmentId,
          ownerScope: result.receipt.targetScope,
          sequence,
          spaceIds: [result.spaceId],
        });
      }
      return result;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const listConsolidationRuns = Effect.fn("SilanService.listConsolidationRuns")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanListConsolidationRunsInput,
  ) {
    const owner = yield* store.resolveOwnerPrincipal(caller);
    return yield* consolidator.listConsolidationRuns(owner, input);
  });

  const publishMemoryChanged = Effect.fn("SilanService.publishMemoryChanged")(
    function* (owner: SilanStore.SilanOwner) {
      const now = DateTime.formatIso(yield* DateTime.now);
      const sequence = yield* store
        .nextScopeEventSequence(owner, now)
        .pipe(Effect.catchTags({ SqlError: Effect.die }));
      yield* publishLiveEvent({
        type: "memoryChanged",
        environmentId: owner.environmentId,
        ownerScope: owner.ownerScope,
        sequence,
      });
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const publishMemoryRestorations = Effect.fn("SilanService.publishMemoryRestorations")(
    function* (
      owner: SilanStore.SilanOwner,
      restorations: ReadonlyArray<SilanMemoryRestorationRecord>,
    ) {
      if (restorations.length === 0) return;
      const now = DateTime.formatIso(yield* DateTime.now);
      for (const restoration of restorations) {
        const sequence = yield* store
          .nextScopeEventSequence(owner, now)
          .pipe(Effect.catchTags({ SqlError: Effect.die }));
        yield* publishLiveEvent({
          type: "memoryRestored",
          environmentId: owner.environmentId,
          ownerScope: owner.ownerScope,
          sequence,
          restoration,
        });
      }
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const publishMemoryRemindersFired = Effect.fn("SilanService.publishMemoryRemindersFired")(
    function* (owner: SilanStore.SilanOwner, reminders: ReadonlyArray<SilanMemoryReminderPayload>) {
      if (reminders.length === 0) return;
      const now = DateTime.formatIso(yield* DateTime.now);
      const sequence = yield* store
        .nextScopeEventSequence(owner, now)
        .pipe(Effect.catchTags({ SqlError: Effect.die }));
      yield* publishLiveEvent({
        type: "memoryReminderFired",
        environmentId: owner.environmentId,
        ownerScope: owner.ownerScope,
        sequence,
        reminders: [...reminders],
      });
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const publishMemoryReminderResolved = Effect.fn("SilanService.publishMemoryReminderResolved")(
    function* (
      owner: SilanStore.SilanOwner,
      lineageId: SilanMemoryId,
      resolution: SilanMemoryReminderResolution,
      memoryId?: SilanMemoryId,
    ) {
      const now = DateTime.formatIso(yield* DateTime.now);
      const sequence = yield* store
        .nextScopeEventSequence(owner, now)
        .pipe(Effect.catchTags({ SqlError: Effect.die }));
      yield* publishLiveEvent({
        type: "memoryReminderResolved",
        environmentId: owner.environmentId,
        ownerScope: owner.ownerScope,
        sequence,
        lineageId,
        ...(memoryId !== undefined ? { memoryId } : {}),
        resolution,
      });
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const listAgenda = Effect.fn("SilanService.listAgenda")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanListAgendaInput,
  ): Effect.fn.Return<SilanListAgendaResult, SilanMemoryTemporalRpcError> {
    const owner = yield* actions.authorizeClient(caller);
    if (!memoryTemporal) return { items: [], firedRemindersCount: 0, overdueCount: 0 };
    return yield* memoryTemporal.listAgenda(owner, {
      ...input,
      actor: { kind: "user" },
      includeInactiveForUser: false,
    });
  });

  const setMemoryTemporal = Effect.fn("SilanService.setMemoryTemporal")(
    function* (
      caller: SilanStore.SilanCaller,
      input: SilanSetMemoryTemporalInput,
    ): Effect.fn.Return<SilanSetMemoryTemporalResult, SilanMemoryTemporalRpcError> {
      const owner = yield* actions.authorizeClient(caller);
      if (!memoryTemporal) {
        return yield* new SilanMemoryTemporalError({ reason: "temporalNotFound" });
      }
      const result = yield* memoryTemporal.setTemporal(owner, {
        memoryId: input.memoryId,
        temporal: input.temporal,
      });
      const published = yield* publishUnifiedMemoryChange(owner, true);
      if (result.resolvedReminder !== undefined) {
        const sequence = yield* store
          .nextScopeEventSequence(owner, published.now)
          .pipe(Effect.catchTags({ SqlError: Effect.die }));
        yield* publishLiveEvent({
          type: "memoryReminderResolved",
          environmentId: owner.environmentId,
          ownerScope: owner.ownerScope,
          sequence,
          lineageId: result.lineageId,
          memoryId: input.memoryId,
          resolution: result.resolvedReminder,
        });
      }
      return { item: result.item, cleared: result.cleared };
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const mutateMemoryTemporal = Effect.fn("SilanService.mutateMemoryTemporal")(
    function* (
      caller: SilanStore.SilanCaller,
      input: SilanMutateMemoryTemporalInput,
    ): Effect.fn.Return<SilanMutateMemoryTemporalResult, SilanMemoryTemporalRpcError> {
      const owner = yield* actions.authorizeClient(caller);
      if (!memoryTemporal) {
        return yield* new SilanMemoryTemporalError({ reason: "temporalNotFound" });
      }
      const result = yield* memoryTemporal.mutateTemporal(owner, {
        memoryId: input.memoryId,
        change: input.change,
      });
      const published = yield* publishUnifiedMemoryChange(owner, true);
      if (result.resolvedReminder !== undefined) {
        const sequence = yield* store
          .nextScopeEventSequence(owner, published.now)
          .pipe(Effect.catchTags({ SqlError: Effect.die }));
        yield* publishLiveEvent({
          type: "memoryReminderResolved",
          environmentId: owner.environmentId,
          ownerScope: owner.ownerScope,
          sequence,
          lineageId: result.item.temporal.lineageId,
          memoryId: result.item.entry.id,
          resolution: result.resolvedReminder,
        });
      }
      return {
        item: result.item,
        ...(result.undo !== undefined ? { undo: result.undo } : {}),
      };
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const exportAgendaIcs = Effect.fn("SilanService.exportAgendaIcs")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanExportAgendaIcsInput,
  ): Effect.fn.Return<SilanExportAgendaIcsResult, SilanMemoryTemporalRpcError> {
    const owner = yield* actions.authorizeClient(caller);
    if (!memoryTemporal) {
      return {
        ics: "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Silan//Time-Aware Memory//EN\r\nEND:VCALENDAR\r\n",
        eventCount: 0,
        excludedSensitiveCount: 0,
      };
    }
    return yield* memoryTemporal.exportIcs(owner, input);
  });

  const runMemoryConsolidation = Effect.fn("SilanService.runMemoryConsolidation")(
    function* (caller: SilanStore.SilanCaller, input: SilanRunMemoryConsolidationInput) {
      const owner = yield* store.resolveOwnerPrincipal(caller);
      const result = yield* consolidator.runManualConsolidation(owner, {
        scope: input.scope,
        mode: input.mode,
      });
      if (result.batch.status === "applied" || result.deterministicBatch?.status === "applied") {
        const now = DateTime.formatIso(yield* DateTime.now);
        const sequence = yield* store
          .nextScopeEventSequence(owner, now)
          .pipe(Effect.catchTags({ SqlError: Effect.die }));
        yield* publishLiveEvent({
          type: "memoryChanged",
          environmentId: owner.environmentId,
          ownerScope: owner.ownerScope,
          sequence,
        });
      }
      return result;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const undoConsolidationBatch = Effect.fn("SilanService.undoConsolidationBatch")(
    function* (caller: SilanStore.SilanCaller, input: SilanUndoConsolidationBatchInput) {
      const owner = yield* store.resolveOwnerPrincipal(caller);
      const result = yield* consolidator.undoConsolidationBatch(owner, {
        batchId: input.batchId,
      });
      const now = DateTime.formatIso(yield* DateTime.now);
      const sequence = yield* store
        .nextScopeEventSequence(owner, now)
        .pipe(Effect.catchTags({ SqlError: Effect.die }));
      yield* publishLiveEvent({
        type: "memoryChanged",
        environmentId: owner.environmentId,
        ownerScope: owner.ownerScope,
        sequence,
      });
      return result;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const acknowledgeMemoryRestoration = Effect.fn("SilanService.acknowledgeMemoryRestoration")(
    function* (caller: SilanStore.SilanCaller, input: SilanAcknowledgeMemoryRestorationInput) {
      const owner = yield* store.resolveOwnerPrincipal(caller);
      const result = yield* consolidator.acknowledgeRestoration(owner, {
        restorationId: input.restorationId,
      });
      if (result.newlyAcknowledged) {
        const now = DateTime.formatIso(yield* DateTime.now);
        const sequence = yield* store
          .nextScopeEventSequence(owner, now)
          .pipe(Effect.catchTags({ SqlError: Effect.die }));
        yield* publishLiveEvent({
          type: "memoryChanged",
          environmentId: owner.environmentId,
          ownerScope: owner.ownerScope,
          sequence,
        });
      }
      return {
        acknowledged: result.acknowledged,
        restoration: result.restoration,
      };
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const proposeRunWorkingRule = Effect.fn("SilanService.proposeRunWorkingRule")(
    function* (
      job: SilanJob,
      run: SilanActionGate.SilanRunAuthority & Pick<SilanRunProjection, "id" | "inputMessageId">,
      input: { readonly proposal: SilanWorkingRuleProposal },
    ): Effect.fn.Return<SilanProposeWorkingRuleResult, SilanMemoryEntryMutationError> {
      if (!unifiedMemory) {
        return yield* new SilanMemoryEntryError({ reason: "invalidChange" });
      }
      const { result, owner, sequence } = yield* outbox
        .transaction(
          Effect.gen(function* () {
            const owner = yield* control.fenceRunning(job, run);
            const conversation = yield* store.readConversation(owner, run.conversationId);
            if (conversation.lifecycle !== "active") {
              return yield* new SilanMemoryEntryError({ reason: "invalidChange" });
            }
            const proposed = yield* unifiedMemory
              .proposeWorkingRule(owner, {
                conversationId: run.conversationId,
                runInputId: run.inputMessageId,
                ruleKey: input.proposal.ruleKey,
                ruleValue: input.proposal.ruleValue,
                origin: input.proposal.origin,
                sourceMessageId: input.proposal.sourceMessageId,
                quote: input.proposal.quote,
                captureMessage: (scope, messageId, now) =>
                  experiences
                    .captureMessage(scope, messageId, now)
                    .pipe(Effect.mapError(() => new SilanMemoryStoreError({ reason: "notFound" }))),
              })
              .pipe(
                Effect.catchTags({
                  SilanMemoryStoreError: (err) => Effect.fail(mapMemoryStoreError(err)),
                }),
              );
            let sequence = 0;
            if (!proposed.reused) {
              if (
                proposed.scopeContextEpoch !== run.epoch &&
                !(yield* runs.advanceContextEpoch(run, job.lease, proposed.scopeContextEpoch))
              ) {
                return yield* new SilanAccessDeniedError({});
              }
              if (
                !(yield* runs.recordActivity(run.id, job.lease, {
                  kind: "understanding",
                  action: "proposeRule",
                }))
              ) {
                return yield* new SilanAccessDeniedError({});
              }
              if (input.proposal.origin === "silanInferred") {
                yield* outbox.enqueue(
                  "summary",
                  WORKING_RULE_JOB_PREFIX + proposed.entry.id,
                  run.id,
                );
              }
              sequence = yield* store.nextScopeEventSequence(owner, proposed.entry.updatedAt);
            }
            return { result: proposed, owner, sequence };
          }),
        )
        .pipe(
          Effect.catchTags({
            SqlError: Effect.die,
            SilanConversationNotFoundError: () =>
              Effect.fail(new SilanMemoryEntryError({ reason: "notFound" })),
          }),
        );
      if (sequence > 0) {
        yield* publishLiveEvent({
          type: "memoryChanged",
          environmentId: owner.environmentId,
          ownerScope: owner.ownerScope,
          sequence,
        });
        yield* runs.publish(run.conversationId);
        if (input.proposal.origin === "silanInferred") {
          yield* outbox.wake("summary");
        }
      }
      return result;
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const mergeRunWorkingRule = Effect.fn("SilanService.mergeRunWorkingRule")(
    function* (
      job: SilanJob,
      run: SilanActionGate.SilanRunAuthority & Pick<SilanRunProjection, "id">,
    ) {
      if (!unifiedMemory) {
        yield* outbox.transaction(outbox.finish(job)).pipe(Effect.orDie);
        return;
      }
      const event = yield* outbox
        .transaction(
          Effect.gen(function* () {
            const authorized = yield* Effect.result(control.fence(job, run));
            if (Result.isFailure(authorized)) {
              if (authorized.failure._tag === "SqlError") return yield* authorized.failure;
              yield* outbox.finish(job);
              return;
            }
            const owner = authorized.success;
            const now = DateTime.formatIso(yield* DateTime.now);
            const changed = yield* unifiedMemory.mergeWorkingRule(
              owner,
              run,
              job.key.slice(WORKING_RULE_JOB_PREFIX.length),
            );
            yield* outbox.finish(job);
            if (!changed) return;
            return {
              type: "memoryChanged" as const,
              environmentId: owner.environmentId,
              ownerScope: owner.ownerScope,
              sequence: yield* store.nextScopeEventSequence(owner, now),
            };
          }),
        )
        .pipe(Effect.orDie);
      if (event) yield* publishLiveEvent(event);
    },
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const openSubscription = Effect.fn("SilanService.subscribe")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanSubscribeInput = {},
  ) {
    return yield* gate.withPermit(
      Effect.gen(function* () {
        const { environmentId, ownerScope, sequence } =
          yield* store.readScopeStreamPosition(caller);
        const subscription = yield* PubSub.subscribe(events);
        const afterSequence = input.afterSequence;

        let reset = true;
        let replayedEvents: ReadonlyArray<SilanLiveEvent> = [];
        if (afterSequence !== undefined) {
          if (afterSequence === sequence) {
            reset = false;
          } else if (afterSequence < sequence) {
            const firstBuffered = replayBuffer[0]?.sequence;
            const lastBuffered = replayBuffer.at(-1)?.sequence;
            if (
              firstBuffered !== undefined &&
              lastBuffered === sequence &&
              afterSequence >= firstBuffered - 1
            ) {
              const candidates = replayBuffer.filter((event) => event.sequence > afterSequence);
              if (candidates.length === sequence - afterSequence) {
                reset = false;
                replayedEvents = candidates;
              }
            }
          }
        }

        const marker: SilanStreamEvent = {
          type: "snapshot",
          environmentId,
          ownerScope,
          sequence,
          reset,
        };
        const liveStream = Stream.fromSubscription(subscription).pipe(
          Stream.filter((event) => event.sequence > sequence),
          Stream.mapEffect((event) => store.resolveOwnerPrincipal(caller).pipe(Effect.as(event))),
        );
        return Stream.concat(Stream.fromIterable([marker, ...replayedEvents]), liveStream).pipe(
          Stream.map((event): SilanStreamEvent => {
            if (
              (event.type === "understandingChanged" && !input.includeUnderstanding) ||
              ((event.type === "memoryChanged" ||
                event.type === "memoryRestored" ||
                event.type === "memoryReminderFired" ||
                event.type === "memoryReminderResolved") &&
                !input.includeMemory) ||
              (event.type === "spacesChanged" && !input.includeSpaces) ||
              (event.type === "workChanged" && !input.includeWork) ||
              (event.type === "notesChanged" && !input.includeNotes) ||
              (event.type === "queueUpdated" && !input.includeQueue) ||
              ((event.type === "botsChanged" || event.type === "botActivityChanged") &&
                !input.includeBots)
            ) {
              return {
                type: "snapshot",
                environmentId: event.environmentId,
                ownerScope: event.ownerScope,
                sequence: event.sequence,
                reset: true,
              };
            }
            return event;
          }),
        );
      }),
    );
  });

  const openRunSubscription = Effect.fn("SilanService.subscribeRuns")(function* (
    caller: SilanStore.SilanCaller,
    input: SilanSubscribeRunsInput,
  ) {
    const { conversationId } = input;
    const owner = yield* store.resolveOwnerPrincipal(caller);
    yield* store.readConversation(owner, conversationId);
    const subscription = yield* runs.subscribe(conversationId);
    const scope = {
      environmentId: owner.environmentId,
      ownerScope: owner.ownerScope,
      conversationId,
    };
    let after = input.afterSequence;
    let transientVersion = control.transientCursor();
    const read = Effect.fnUntraced(function* (first: boolean) {
      if (!first && !subscription.durable && after !== undefined) {
        const text = control.liveText(conversationId, after);
        after = text.at(-1)?.sequence ?? after;
        const transient = control.liveTransient(conversationId, transientVersion, after);
        transientVersion = transient.version;
        return [...text, ...transient.events];
      }
      subscription.durable = false;
      return yield* NodeSqliteClient.readOnly(
        outbox.transaction(
          Effect.gen(function* () {
            yield* store.resolveOwnerPrincipal(caller);
            const durablePosition = yield* runs.position(scope);
            const replay =
              after === undefined || after >= durablePosition
                ? []
                : yield* runs.replay(scope, after);
            const tail = control.liveText(conversationId, Math.max(durablePosition, after ?? 0));
            const events = [...replay, ...tail];
            const sequence = control.livePosition(conversationId, durablePosition);
            const previous = after;
            let position = previous ?? sequence;
            let reset = previous === undefined;
            for (const event of events) {
              const start =
                event.type === "textDelta"
                  ? (event.fromSequence ?? event.sequence)
                  : event.sequence;
              if (start !== position + 1) reset = true;
              position = event.sequence;
            }
            reset ||= position !== sequence;
            after = sequence;
            const marker: SilanRunEvent = {
              type: "snapshot",
              ...scope,
              sequence: reset ? sequence : (previous ?? sequence),
              reset,
            };
            if (reset) {
              transientVersion = control.transientCursor();
              return [marker];
            }
            if (first) {
              const snapshot = control.liveTransientSnapshot(conversationId, sequence);
              transientVersion = snapshot.version;
              return [marker, ...events, ...snapshot.events];
            }
            const transient = control.liveTransient(conversationId, transientVersion, sequence);
            transientVersion = transient.version;
            return [...events, ...transient.events];
          }),
        ),
      ).pipe(Effect.catchTags({ SqlError: Effect.die }));
    }, control.synchronizeText);

    return Stream.concat(
      Stream.fromEffect(read(true)),
      Stream.fromQueue(subscription.queue).pipe(Stream.mapEffect(() => read(false))),
    ).pipe(Stream.flattenIterable);
  });

  const getConversation = Effect.fn("SilanService.getConversation")((
    caller: SilanStore.SilanCaller,
    input: SilanGetConversationInput,
  ) => {
    const page = store.getConversation(caller, input);
    return input.includeRuns
      ? control.synchronizeText(
          page.pipe(Effect.map((result) => control.overlayText(result, input.conversationId))),
        )
      : page;
  });

  const listMessages = Effect.fn("SilanService.listMessages")((
    caller: SilanStore.SilanCaller,
    input: SilanListMessagesInput,
  ) => {
    const page = store.listMessages(caller, input);
    return input.includeRuns
      ? control.synchronizeText(
          page.pipe(Effect.map((result) => control.overlayText(result, input.conversationId))),
        )
      : page;
  });

  const publishNotes = Effect.fn("SilanService.publishNotes")(function* ({
    result,
    replayed,
    sequence,
  }: SilanStore.Committed<SilanMutateNotesResult>) {
    if (!replayed) {
      yield* publishLiveEvent({
        type: "notesChanged",
        environmentId: result.receipt.environmentId,
        ownerScope: result.receipt.targetScope,
        sequence,
        changes: result.changes,
      });
    }
    return result;
  });

  const clientNotes =
    <Input>(
      write: (
        authorize: ReturnType<typeof actions.authorizeClient>,
        input: Input,
        actor: SilanNoteActor,
      ) => Effect.Effect<SilanStore.Committed<SilanMutateNotesResult>, SilanNoteMutationError>,
    ) =>
    (caller: SilanStore.SilanCaller, input: Input, actor: SilanNoteActor = "client") =>
      gate.withPermit(
        Effect.uninterruptible(
          write(actions.authorizeClient(caller), input, actor).pipe(Effect.flatMap(publishNotes)),
        ),
      );

  const authorizeNoteRun = (job: SilanJob, run: NoteRun) =>
    control.fenceRunning(job, run).pipe(Effect.catchTags({ SqlError: Effect.die }));

  const commitRunNote = Effect.fn("SilanService.commitRunNote")(
    (
      job: SilanJob,
      run: NoteRun,
      tool: "createNote" | "appendToNote",
      objectId: SilanWorkObjectId,
      write: (
        authorize: ReturnType<typeof authorizeNoteRun>,
      ) => Effect.Effect<SilanStore.Committed<SilanMutateNotesResult>, SilanNoteMutationError>,
      title?: string,
    ) =>
      commitRunContextChange(job, run, write, ({ changes }) => ({
        kind: "note",
        tool,
        objectId: changes[0]!.objectId,
        revision: changes[0]!.revision,
        ...(title === undefined ? {} : { title }),
      })).pipe(
        Effect.catchTags({
          SqlError: () => Effect.fail(new SilanNoteError({ objectId, reason: "saveFailed" })),
        }),
        Effect.flatMap(publishNotes),
      ),
    (effect) => gate.withPermit(Effect.uninterruptible(effect)),
  );

  const publishWorkChange = Effect.fn("SilanService.publishWorkChange")(function* (
    { environmentId, ownerScope, conversationId }: SilanWork,
    sequence: number,
  ) {
    yield* publishLiveEvent({
      type: "workChanged",
      environmentId,
      ownerScope,
      conversationId,
      sequence,
    });
  });

  const invokeRunMcp = Effect.fn("SilanService.invokeRunMcp")(
    function* (
      job: SilanJob,
      run: NoteRun,
      call: SilanModelToolCall,
      category: "read" | "write",
      beforeWrite: Effect.Effect<void, SqlError.SqlError | SilanAccessDeniedError>,
    ) {
      if (!mcp) return yield* mcpUnavailable;
      const authorize = control
        .fenceRunning(job, run)
        .pipe(Effect.catchTags({ SqlError: Effect.die }));
      const owner = yield* authorize;
      const conversation = yield* store.readConversation(owner, run.conversationId);
      const callSpaceId = conversation.spaceId ?? null;
      if (category === "read") {
        return yield* mcp.invoke(
          authorize,
          call.toolName,
          call.arguments,
          "read",
          undefined,
          callSpaceId,
        );
      }
      const { workId, claimId } = yield* Effect.acquireRelease(
        work.claimMcp(authorize, run, call),
        ({ workId, claimId }) => work.releaseClaim(workId, claimId).pipe(Effect.orDie),
      );
      const result = yield* mcp.invoke(
        authorize,
        call.toolName,
        call.arguments,
        "write",
        work
          .withClaim(authorize, workId, claimId, () => beforeWrite)
          .pipe(Effect.mapError(() => new SilanMcpError({ reason: "denied" }))),
        callSpaceId,
      );
      if (!result.isError) {
        const committed = yield* work.commitResult(authorize, workId, claimId, Effect.void);
        yield* publishWorkChange(committed.work, committed.sequence);
      }
      return result;
    },
    Effect.scoped,
    Effect.catchTags({
      SilanWorkError: () => Effect.fail(new SilanMcpError({ reason: "denied" })),
      SqlError: () => Effect.fail(new SilanMcpError({ reason: "failed" })),
      SilanConversationNotFoundError: () => Effect.fail(new SilanMcpError({ reason: "denied" })),
    }),
  );

  const publishWork = Effect.fn("SilanService.publishWork")(function* ({
    result,
    sequence,
    replayed,
  }: SilanStore.Committed<SilanDecideWorkResult>) {
    if (!replayed) yield* publishWorkChange(result.work, sequence);
    return result;
  });

  const publishCredentialRequestUpdated = Effect.fn("SilanService.publishCredentialRequestUpdated")(
    function* (owner: SilanStore.SilanOwner, request: SilanCredentialRequestRecord) {
      const now = DateTime.formatIso(yield* DateTime.now);
      const sequence = yield* store
        .nextScopeEventSequence(owner, now)
        .pipe(Effect.catchTags({ SqlError: Effect.die }));
      yield* publishLiveEvent({
        type: "credentialRequestUpdated",
        environmentId: owner.environmentId,
        ownerScope: owner.ownerScope,
        sequence,
        request,
      });
    },
  );

  const publishCredentialsChanged = Effect.fn("SilanService.publishCredentialsChanged")(function* (
    owner: SilanStore.SilanOwner,
    change?: {
      readonly credentialId?: SilanCredentialId | undefined;
      readonly action?: "created" | "updated" | "rotated" | "revoked" | "purged" | undefined;
    },
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    const sequence = yield* store
      .nextScopeEventSequence(owner, now)
      .pipe(Effect.catchTags({ SqlError: Effect.die }));
    yield* publishLiveEvent({
      type: "credentialsChanged",
      environmentId: owner.environmentId,
      ownerScope: owner.ownerScope,
      sequence,
      ...(change?.credentialId === undefined ? {} : { credentialId: change.credentialId }),
      ...(change?.action === undefined ? {} : { action: change.action }),
    });
  });

  const buildContinuationItem = (
    request: SilanCredentialRequestRecord,
    outcome: SilanAnswerCredentialRequestOutcome,
    credential?: SilanCredentialSummary,
  ): SilanCredentialContinuationItem => ({
    requestId: request.id,
    label: request.label,
    status: outcome,
    ...(outcome === "answered" && credential !== undefined
      ? {
          credential: {
            credentialId: credential.id,
            name: credential.name,
            slug: credential.slug,
            serviceKind: credential.serviceKind,
            envVarName: credential.envVarName,
            scope: credential.spaceId === null ? "global" : "space",
            spaceId: credential.spaceId,
            previewHint: credential.previewHint,
            saveMode: request.saveMode,
          },
        }
      : {}),
  });

  const scheduleCredentialContinuation = Effect.fn("SilanService.scheduleCredentialContinuation")(
    function* (
      owner: SilanStore.SilanOwner,
      conversationId: SilanConversationId,
      runId: SilanRunId,
      items: ReadonlyArray<SilanCredentialContinuationItem>,
      sessionId?: AuthSessionId,
    ) {
      if (items.length === 0) return undefined;
      const scope = {
        environmentId: owner.environmentId,
        ownerScope: owner.ownerScope,
        conversationId,
      };
      const continued = yield* outbox
        .transaction(
          Effect.gen(function* () {
            if (yield* runs.active(scope)) return undefined;
            const epoch = yield* store.readEpoch(owner);
            yield* outbox.retireRun(runId);
            const requeued = yield* runs.requeueForCredentialResult(
              scope,
              runId,
              sessionId,
              epoch,
              items,
            );
            if (!requeued) return undefined;
            yield* credentials
              .markContinuationsDispatched(
                owner,
                items.map((item) => item.requestId),
              )
              .pipe(Effect.orDie);
            yield* outbox.enqueue("foreground", requeued.runId, requeued.runId);
            return requeued.runId;
          }),
        )
        .pipe(Effect.catchTags({ SqlError: Effect.die }));
      if (continued !== undefined) {
        yield* runs.publish(conversationId);
        yield* outbox.wake("foreground");
      }
      return continued;
    },
  );

  const expirePendingCredentialRequestsUnlocked = Effect.fn(
    "SilanService.expirePendingCredentialRequestsUnlocked",
  )(function* (owner: SilanStore.SilanOwner, cutoff?: IsoDateTime) {
    const expired = yield* credentials.expirePendingRequests(owner, cutoff);
    const resumedRunIds: SilanRunId[] = [];
    for (const request of expired) {
      yield* publishCredentialRequestUpdated(owner, request);
      if (request.autoContinue && request.conversationId !== null && request.runId !== null) {
        const resumed = yield* scheduleCredentialContinuation(
          owner,
          request.conversationId,
          request.runId,
          [buildContinuationItem(request, "expired")],
        );
        if (resumed !== undefined) resumedRunIds.push(resumed);
      }
    }
    return { expired, resumedRunIds };
  });

  const decideWork = Effect.fn("SilanService.decideWork")((
    caller: SilanStore.SilanCaller,
    input: SilanDecideWorkInput,
    approve: boolean,
  ) => {
    const authorize = actions.authorizeClient(caller);
    if (!approve && delegation)
      return delegation.revoke(authorize, input).pipe(Effect.flatMap(publishWork));
    return gate.withPermit(
      work
        .decide(authorize, input, approve)
        .pipe(Effect.flatMap(publishWork), Effect.uninterruptible),
    );
  });

  return SilanService.of({
    recoverWork: Effect.all([
      delegation?.recover(publishWorkChange, publishLiveEvent) ?? Effect.void,
      bots.recover(publishLiveEvent),
      credentials.expireAllPendingRequests().pipe(
        Effect.flatMap((expired) =>
          Effect.forEach(expired, (request) =>
            publishCredentialRequestUpdated(
              {
                environmentId: request.environmentId,
                ownerScope: request.ownerScope,
                principalId: SilanPrincipalId.make(request.ownerScope),
              },
              request,
            ),
          ),
        ),
        Effect.ignore,
      ),
    ]).pipe(Effect.asVoid),
    listWork: Effect.fn("SilanService.listWork")((caller, input) =>
      (delegation ?? work).list(actions.authorizeClient(caller), input),
    ),
    approveWork: Effect.fn("SilanService.approveWork")((caller, input) =>
      decideWork(caller, input, true),
    ),
    revokeWork: Effect.fn("SilanService.revokeWork")((caller, input) =>
      decideWork(caller, input, false),
    ),
    startWork: Effect.fn("SilanService.startWork")(
      (caller, input) =>
        delegation
          ?.start(
            actions.authorizeClient(caller),
            input,
            publishWorkChange,
            undefined,
            publishLiveEvent,
          )
          .pipe(Effect.map(({ result }) => result)) ?? unavailable,
    ),
    cancelWork: Effect.fn("SilanService.cancelWork")(
      (caller, input) =>
        delegation
          ?.cancel(actions.authorizeClient(caller), input)
          .pipe(Effect.flatMap(publishWork)) ?? unavailable,
    ),
    acceptWork: Effect.fn("SilanService.acceptWork")(
      (caller, input) =>
        delegation
          ?.decideResult(actions.authorizeClient(caller), input, true)
          .pipe(Effect.flatMap(publishWork)) ?? unavailable,
    ),
    rejectWork: Effect.fn("SilanService.rejectWork")(
      (caller, input) =>
        delegation
          ?.decideResult(actions.authorizeClient(caller), input, false)
          .pipe(Effect.flatMap(publishWork)) ?? unavailable,
    ),
    getBotRoster: Effect.fn("SilanService.getBotRoster")((caller, input) =>
      bots.getRoster(actions.authorizeClient(caller), input),
    ),
    listBotTemplates: Effect.fn("SilanService.listBotTemplates")((caller) =>
      bots.listTemplates(actions.authorizeClient(caller)),
    ),
    createBotFromTemplate: Effect.fn("SilanService.createBotFromTemplate")(
      (caller, input) =>
        bots.createFromTemplate(actions.authorizeClient(caller), input, publishLiveEvent),
      (effect) => gate.withPermit(Effect.uninterruptible(effect)),
    ),
    mutateBot: Effect.fn("SilanService.mutateBot")(
      (caller, input) => bots.mutateBot(actions.authorizeClient(caller), input, publishLiveEvent),
      (effect) => gate.withPermit(Effect.uninterruptible(effect)),
    ),
    mutateBotCategory: Effect.fn("SilanService.mutateBotCategory")(
      (caller, input) =>
        bots.mutateCategory(actions.authorizeClient(caller), input, publishLiveEvent),
      (effect) => gate.withPermit(Effect.uninterruptible(effect)),
    ),
    setProjectGovernance: Effect.fn("SilanService.setProjectGovernance")(
      (caller, input) =>
        bots.setProjectGovernance(actions.authorizeClient(caller), input, publishLiveEvent),
      (effect) => gate.withPermit(Effect.uninterruptible(effect)),
    ),
    setSpaceGovernance: Effect.fn("SilanService.setSpaceGovernance")(
      (caller, input) =>
        bots.setSpaceGovernance(actions.authorizeClient(caller), input, publishLiveEvent),
      (effect) => gate.withPermit(Effect.uninterruptible(effect)),
    ),
    mutateBotGroup: Effect.fn("SilanService.mutateBotGroup")(
      (caller, input) => bots.mutateGroup(actions.authorizeClient(caller), input, publishLiveEvent),
      (effect) => gate.withPermit(Effect.uninterruptible(effect)),
    ),
    launchBotThread: Effect.fn("SilanService.launchBotThread")((caller, input) =>
      bots.launchBotThread(actions.authorizeClient(caller), input, publishLiveEvent),
    ),
    setBotRunnerOverride: Effect.fn("SilanService.setBotRunnerOverride")(
      (caller, input) =>
        bots.setBotRunnerOverride(actions.authorizeClient(caller), input, publishLiveEvent),
      (effect) => gate.withPermit(Effect.uninterruptible(effect)),
    ),
    stopBot: Effect.fn("SilanService.stopBot")(
      (caller, input) => bots.stopBot(actions.authorizeClient(caller), input, publishLiveEvent),
      (effect) => gate.withPermit(Effect.uninterruptible(effect)),
    ),
    decideBotRequest: Effect.fn("SilanService.decideBotRequest")(
      (caller, input) =>
        bots.decideBotRequest(actions.authorizeClient(caller), input, publishLiveEvent),
      (effect) => gate.withPermit(Effect.uninterruptible(effect)),
    ),
    appendBotSkillNote: Effect.fn("SilanService.appendBotSkillNote")(
      (caller, input) =>
        bots.appendBotSkillNote(actions.authorizeClient(caller), input, (event) =>
          publishLiveEvent({
            type: "notesChanged",
            environmentId: event.environmentId,
            ownerScope: event.ownerScope,
            sequence: event.sequence,
            changes: [event.change],
          }),
        ),
      (effect) => gate.withPermit(Effect.uninterruptible(effect)),
    ),
    verifyRunWork: Effect.fn("SilanService.verifyRunWork")(
      (job, run, commandId, input) =>
        delegation
          ?.verify(authorizeNoteRun(job, run), {
            ...input,
            conversationId: run.conversationId,
            commandId,
          })
          .pipe(Effect.flatMap(publishWork)) ?? unavailable,
    ),
    readRunWorkFile: Effect.fn("SilanService.readRunWorkFile")(function* (job, run, input) {
      if (!delegation) return yield* unavailable;
      const authorize = authorizeNoteRun(job, run);
      const file = yield* delegation.readFile(authorize, {
        ...input,
        conversationId: run.conversationId,
      });
      yield* delegation
        .markConsumed(
          authorize,
          { conversationId: run.conversationId, workIds: [input.workId] },
          publishWorkChange,
        )
        .pipe(Effect.ignore);
      return file;
    }),
    recordRunWorkJudgement: Effect.fn("SilanService.recordRunWorkJudgement")(
      (job, run, commandId, input) =>
        delegation
          ?.recordJudgement(authorizeNoteRun(job, run), {
            ...input,
            conversationId: run.conversationId,
            commandId,
          })
          .pipe(Effect.flatMap(publishWork)) ?? unavailable,
    ),
    ...(mcp ? { mcpAvailable: true as const } : {}),
    configureMcp: Effect.fn("SilanService.configureMcp")(
      (caller, input) => mcp?.configure(actions.authorizeClient(caller), input) ?? mcpUnavailable,
    ),
    listCredentials: Effect.fn("SilanService.listCredentials")(function* (caller, input) {
      const owner = yield* actions.authorizeClient(caller);
      return yield* credentials.list(owner, input);
    }),
    listCredentialAudit: Effect.fn("SilanService.listCredentialAudit")(function* (caller, input) {
      const owner = yield* actions.authorizeClient(caller);
      const entries = yield* credentials.listAudit(owner, input);
      return { entries };
    }),
    createCredential: Effect.fn("SilanService.createCredential")(function* (caller, input) {
      const owner = yield* actions.authorizeClient(caller);
      const result = yield* credentials.create(owner, input);
      yield* publishCredentialsChanged(owner, {
        credentialId: result.credential.id,
        action: "created",
      });
      return result;
    }),
    rotateCredential: Effect.fn("SilanService.rotateCredential")(function* (caller, input) {
      const owner = yield* actions.authorizeClient(caller);
      const result = yield* credentials.rotate(owner, input);
      yield* publishCredentialsChanged(owner, {
        credentialId: result.credential.id,
        action: "rotated",
      });
      return result;
    }),
    updateCredentialScope: Effect.fn("SilanService.updateCredentialScope")(
      function* (caller, input) {
        const owner = yield* actions.authorizeClient(caller);
        const result = yield* credentials.updateScope(owner, input);
        yield* publishCredentialsChanged(owner, {
          credentialId: result.credential.id,
          action: "updated",
        });
        return result;
      },
    ),
    revokeCredential: Effect.fn("SilanService.revokeCredential")(function* (caller, input) {
      const owner = yield* actions.authorizeClient(caller);
      const result = yield* credentials.revoke(owner, input);
      yield* publishCredentialsChanged(owner, {
        credentialId: result.credentialId,
        action: result.purged ? "purged" : "revoked",
      });
      return result;
    }),
    listCredentialRequests: Effect.fn("SilanService.listCredentialRequests")(
      function* (caller, input) {
        const owner = yield* actions.authorizeClient(caller);
        yield* expirePendingCredentialRequestsUnlocked(owner);
        const requests = yield* credentials.listCredentialRequests(owner, input);
        return { requests };
      },
      (effect) => gate.withPermit(Effect.uninterruptible(effect)),
    ),
    answerCredentialRequest: Effect.fn("SilanService.answerCredentialRequest")(
      function* (caller, input) {
        const owner = yield* actions.authorizeClient(caller);
        const answerBotSecret = (answerInput: SecretRequestAnswerInput) => {
          if (!execution?.answerSecretRequest) {
            return Effect.fail(new SilanCredentialError({ reason: "secretUnavailable" }));
          }
          return execution
            .answerSecretRequest(answerInput)
            .pipe(Effect.mapError(() => new SilanCredentialError({ reason: "secretUnavailable" })));
        };
        const resolved = yield* credentials.resolveCredentialRequest(owner, input, {
          answerBotSecret,
        });
        if (resolved.transitioned) {
          yield* publishCredentialRequestUpdated(owner, resolved.request);
          if (
            resolved.credential !== undefined &&
            (input.reply.action === "saveNew" || input.reply.action === "externalRef")
          ) {
            yield* publishCredentialsChanged(owner, {
              credentialId: resolved.credential.id,
              action: "created",
            });
          }
        }
        let resumedRunId: SilanRunId | undefined;
        if (
          resolved.transitioned &&
          resolved.request.autoContinue &&
          resolved.request.conversationId !== null &&
          resolved.request.runId !== null
        ) {
          resumedRunId = yield* scheduleCredentialContinuation(
            owner,
            resolved.request.conversationId,
            resolved.request.runId,
            [buildContinuationItem(resolved.request, resolved.outcome, resolved.credential)],
            caller?.sessionId,
          );
        }
        return {
          request: resolved.request,
          outcome: resolved.outcome,
          ...(resolved.credential === undefined ? {} : { credential: resolved.credential }),
          ...(resumedRunId === undefined ? {} : { resumedRunId }),
        };
      },
      (effect) => gate.withPermit(Effect.uninterruptible(effect)),
    ),
    reissueCredentialRequest: Effect.fn("SilanService.reissueCredentialRequest")(
      function* (caller, requestId) {
        const owner = yield* actions.authorizeClient(caller);
        const created = yield* credentials.reissueDeclinedRequest(owner, requestId);
        if (!created.deduplicated) {
          yield* publishCredentialRequestUpdated(owner, created.request);
        }
        return created;
      },
      (effect) => gate.withPermit(Effect.uninterruptible(effect)),
    ),
    expirePendingCredentialRequests: Effect.fn("SilanService.expirePendingCredentialRequests")(
      function* (caller, cutoff) {
        const owner = yield* actions.authorizeClient(caller);
        return yield* expirePendingCredentialRequestsUnlocked(owner, cutoff);
      },
      (effect) => gate.withPermit(Effect.uninterruptible(effect)),
    ),
    listRunCredentials: Effect.fn("SilanService.listRunCredentials")(
      function* (job, run, spaceId, filter) {
        const owner = yield* authorizeNoteRun(job, run);
        const scopeMode = filter?.scope ?? (spaceId === null ? "global" : "eligible");
        const listed = yield* credentials.list(owner, {
          spaceId,
          scopeMode,
          ...(filter?.serviceKind === undefined ? {} : { serviceKind: filter.serviceKind }),
          includeRevoked: false,
        });
        return listed.credentials;
      },
    ),
    requestRunCredential: Effect.fn("SilanService.requestRunCredential")(
      function* (job, run, commandId, input) {
        const owner = yield* authorizeNoteRun(job, run);
        const conversation = yield* store
          .readConversation(owner, run.conversationId)
          .pipe(Effect.mapError(() => new SilanAccessDeniedError({})));
        const hashHex = yield* digest.digestHex(
          Digest.sha256,
          encoder.encode(`silan-cred-req:${commandId}`),
        );
        const requestId = SilanCredentialRequestId.make(`req_${hashHex.slice(0, 20)}`);
        const created = yield* credentials.createCredentialRequest(owner, {
          requestId,
          conversationId: run.conversationId,
          runId: run.id,
          spaceId: conversation.spaceId ?? null,
          label: input.label,
          reason: input.reason,
          ...(input.serviceKind === undefined ? {} : { serviceKind: input.serviceKind }),
          ...(input.suggestedName === undefined ? {} : { suggestedName: input.suggestedName }),
          ...(input.suggestedEnvVar === undefined
            ? {}
            : { suggestedEnvVar: input.suggestedEnvVar }),
          suggestedScope: input.scope,
          ...(input.saveMode === undefined ? {} : { saveMode: input.saveMode }),
          ...(input.url === undefined ? {} : { url: input.url }),
          autoContinue: true,
        });
        if (!created.deduplicated) {
          yield* publishCredentialRequestUpdated(owner, created.request);
        }
        return created;
      },
      (effect) => gate.withPermit(Effect.uninterruptible(effect)),
    ),
    dispatchPendingCredentialContinuation: Effect.fn(
      "SilanService.dispatchPendingCredentialContinuation",
    )(
      function* (run) {
        const owner = yield* store.resolveRunOwner(run.sessionId).pipe(Effect.option);
        if (Option.isNone(owner)) return false;
        const pending = yield* credentials
          .listPendingContinuationsForRun(owner.value, run.id)
          .pipe(Effect.orElseSucceed(() => []));
        if (pending.length === 0) return false;
        const items = pending.map(({ request, outcome, credential }) =>
          buildContinuationItem(request, outcome, credential),
        );
        const resumed = yield* scheduleCredentialContinuation(
          owner.value,
          run.conversationId,
          run.id,
          items,
          run.sessionId,
        );
        return resumed !== undefined;
      },
      (effect) => gate.withPermit(Effect.uninterruptible(effect)),
    ),
    runMcpTools: Effect.fn("SilanService.runMcpTools")(function* (job, run) {
      if (!mcp) return { tools: [], proposableWrites: [], canProposeWrite: false };
      const authorize = control
        .fenceRunning(job, run)
        .pipe(Effect.catchTags({ SqlError: Effect.die }));
      const approved = yield* work
        .approvedMcp(authorize, run)
        .pipe(Effect.catchTags({ SilanWorkError: () => Effect.succeed([]) }));
      return yield* mcp.available(
        authorize,
        approved.map(({ operation }) => operation),
      );
    }),
    proposeRunMcpWrite: Effect.fn("SilanService.proposeRunMcpWrite")(
      function* (job, run, commandId, input) {
        if (!mcp) return yield* mcpUnavailable;
        const authorize = control
          .fenceRunning(job, run)
          .pipe(Effect.catchTags({ SqlError: Effect.die }));
        const operation = yield* mcp.resolveWrite(
          authorize,
          input.server,
          input.tool,
          input.arguments,
        );
        return yield* work
          .propose(
            authorize,
            run,
            commandId,
            {
              title: "MCP write",
              goal: input.goal,
              askUser: input.askUser,
              ...(input.approvalReason === undefined
                ? {}
                : { approvalReason: input.approvalReason }),
              ...(input.actions === undefined ? {} : { actions: input.actions }),
              categories: ["write"],
              budget: 1,
              expiresInMinutes: 30,
              mcpOperation: operation,
            },
            { server: input.server, tool: input.tool },
          )
          .pipe(Effect.flatMap(publishWork));
      },
    ),
    invokeRunMcp,
    startRunWork: Effect.fn("SilanService.startRunWork")(
      (job, run, commandId, input) =>
        delegation
          ?.start(
            authorizeNoteRun(job, run),
            { ...input, conversationId: run.conversationId, commandId },
            publishWorkChange,
            run.id,
            publishLiveEvent,
          )
          .pipe(Effect.map(({ result }) => result)) ?? unavailable,
    ),
    checkRunWork: Effect.fn("SilanService.checkRunWork")(function* (job, run, workId) {
      const authorize = authorizeNoteRun(job, run);
      const works =
        workId === undefined
          ? yield* (delegation ?? work)
              .list(authorize, { conversationId: run.conversationId })
              .pipe(Effect.map(({ works }) => works.slice(0, 8)))
          : [
              yield* (
                delegation?.check(authorize, {
                  conversationId: run.conversationId,
                  workId,
                }) ??
                  work
                    .get(authorize, { conversationId: run.conversationId, workId })
                    .pipe(Effect.map(({ work }) => work))
              ),
            ];
      if (!delegation) return works;
      const consumableIds = works
        .filter(
          (item) =>
            item.status === "completed" &&
            item.delegation?.status === "executed" &&
            item.delegation.consumedAt === undefined,
        )
        .map((item) => item.id);
      if (consumableIds.length === 0) return works;
      const stamped = yield* delegation
        .markConsumed(
          authorize,
          { conversationId: run.conversationId, workIds: consumableIds },
          publishWorkChange,
        )
        .pipe(Effect.orElseSucceed(() => new Map<SilanWork["id"], SilanWork>()));
      return works.map((item) => stamped.get(item.id) ?? item);
    }),
    listAvailableWorkExecutors: Effect.fn("SilanService.listAvailableWorkExecutors")(() =>
      work.listAvailableExecutors(),
    ),
    cancelRunWork: Effect.fn("SilanService.cancelRunWork")(
      (job, run, commandId, input) =>
        delegation
          ?.cancel(authorizeNoteRun(job, run), {
            ...input,
            conversationId: run.conversationId,
            commandId,
          })
          .pipe(Effect.flatMap(publishWork)) ?? unavailable,
    ),
    proposeRunWork: Effect.fn("SilanService.proposeRunWork")(
      function* (job, run, commandId, input) {
        const proposed = yield* work.propose(authorizeNoteRun(job, run), run, commandId, input);
        const published = yield* publishWork(proposed);
        return proposed.memoryGrants === undefined
          ? published
          : { ...published, memoryGrants: proposed.memoryGrants };
      },
      (effect) => gate.withPermit(Effect.uninterruptible(effect)),
    ),
    isBotThread: Effect.fn("SilanService.isBotThread")(function* (environmentId, threadId) {
      if (!unifiedMemory) return false;
      const identity = yield* bots.readBotThreadIdentity(environmentId, threadId);
      return identity !== undefined;
    }),
    searchBotMemoryForThread: Effect.fn("SilanService.searchBotMemoryForThread")(
      function* (environmentId, threadId, input) {
        if (!unifiedMemory) return yield* new SilanAccessDeniedError({});
        const identity = yield* bots.readBotThreadIdentity(environmentId, threadId);
        if (!identity) return yield* new SilanAccessDeniedError({});
        return yield* unifiedMemory.searchBotMemories(
          { environmentId: identity.environmentId, ownerScope: identity.ownerScope },
          {
            botId: identity.botId,
            spaceId: identity.spaceId,
            workId: identity.workId,
            threadId,
            conversationId: identity.conversationId,
            query: input.query,
            limit: input.limit,
          },
        );
      },
    ),
    openBotMemoryForThread: Effect.fn("SilanService.openBotMemoryForThread")(
      function* (environmentId, threadId, input) {
        if (!unifiedMemory) return yield* new SilanAccessDeniedError({});
        const identity = yield* bots.readBotThreadIdentity(environmentId, threadId);
        if (!identity) return yield* new SilanAccessDeniedError({});
        const memOwner = { environmentId: identity.environmentId, ownerScope: identity.ownerScope };
        const opened = yield* unifiedMemory.openBotMemories(memOwner, {
          botId: identity.botId,
          spaceId: identity.spaceId,
          workId: identity.workId,
          threadId,
          conversationId: identity.conversationId,
          memoryIds: input.memoryIds,
          noteObjectId: input.noteObjectId,
          noteSectionId: input.noteSectionId,
        });
        if (!memoryTemporal || opened.entries.length === 0) return opened;
        const temporals = yield* memoryTemporal.getManyByLineages(
          memOwner,
          opened.entries.map(({ entry }) => entry.lineageId),
        );
        if (temporals.size === 0) return opened;
        return {
          ...opened,
          entries: opened.entries.map((item) => {
            const facet = temporals.get(item.entry.lineageId);
            return facet ? { ...item, temporal: toBotMemoryTemporal(facet) } : item;
          }),
        };
      },
    ),
    listRunBots: Effect.fn("SilanService.listRunBots")((job, run, spaceId, conversationId) =>
      authorizeNoteRun(job, run).pipe(
        Effect.flatMap((owner) => bots.listActiveForContext(owner, spaceId, conversationId)),
      ),
    ),
    getRunSpace: Effect.fn("SilanService.getRunSpace")(function* (job, run, spaceId) {
      const owner = yield* authorizeNoteRun(job, run);
      const found = yield* spaces.get(owner, { spaceId }).pipe(Effect.option);
      if (Option.isNone(found)) return undefined;
      const { space, mounts } = found.value;
      return {
        spaceId: space.id,
        revision: space.revision,
        title: space.title,
        goal: space.goal,
        status: space.status,
        progressSummary: space.progressSummary,
        blocker: space.blocker,
        nextStep: space.nextStep,
        mounts: mounts.map((mount) => ({
          mountId: mount.id,
          projectId: mount.projectId,
          label: mount.label,
          repoTitle: mount.repoTitle,
          ...(mount.workspaceRoot === null ? {} : { workspaceRoot: mount.workspaceRoot }),
          ...(mount.repoRoot == null ? {} : { repoRoot: mount.repoRoot }),
          ...(mount.currentBranch == null ? {} : { currentBranch: mount.currentBranch }),
          ...(mount.defaultBranch == null ? {} : { defaultBranch: mount.defaultBranch }),
          isDefault: mount.isDefault,
          status: mount.status,
        })),
      } satisfies CurrentSpaceContext;
    }),
    listRunMountableProjects: Effect.fn("SilanService.listRunMountableProjects")(
      function* (job, run) {
        const owner = yield* authorizeNoteRun(job, run);
        return yield* spaces.listMountableProjects(owner, {});
      },
    ),
    readRunNowSurface: Effect.fn("SilanService.readRunNowSurface")((job, run, options) =>
      authorizeNoteRun(job, run).pipe(
        Effect.flatMap((owner) => bots.readNowSurface(owner, options)),
      ),
    ),
    listRunBotTemplates: Effect.fn("SilanService.listRunBotTemplates")((job, run) =>
      bots.listTemplates(authorizeNoteRun(job, run)),
    ),
    createRunBotFromTemplate: Effect.fn("SilanService.createRunBotFromTemplate")(
      function* (job, run, commandId, input) {
        const authorize = authorizeNoteRun(job, run);
        const owner = yield* authorize;
        const conversation = yield* store
          .readConversation(owner, run.conversationId)
          .pipe(Effect.mapError(() => new SilanAccessDeniedError({})));
        const boundSpaceId = input.tenancy === "temporary" ? (conversation.spaceId ?? null) : null;
        return yield* bots.createFromTemplateRun(
          authorize,
          {
            commandId,
            templateId: input.templateId,
            ...(input.locale === undefined ? {} : { locale: input.locale }),
            ...(input.name === undefined ? {} : { name: input.name }),
            ...(input.avatarPresetId === undefined
              ? {}
              : { avatar: { seed: input.avatarPresetId } }),
            ...(input.summary === undefined ? {} : { summary: input.summary }),
            ...(input.instructions === undefined ? {} : { instructions: input.instructions }),
            ...(input.tenancy === undefined ? {} : { tenancy: input.tenancy }),
            ...(boundSpaceId === null ? {} : { spaceId: boundSpaceId }),
            ...(input.suggestedSpaces === undefined
              ? {}
              : {
                  spaceMemberships: input.suggestedSpaces.map(({ spaceId, role }) => ({
                    spaceId,
                    role,
                    access:
                      role === "reviewer" ? ("readOnly" as const) : ("workspaceWrite" as const),
                    maxHelpers: role === "lead" ? 2 : 0,
                  })),
                }),
          },
          publishLiveEvent,
        );
      },
      (effect) => gate.withPermit(Effect.uninterruptible(effect)),
    ),
    proposeRunBot: Effect.fn("SilanService.proposeRunBot")(
      function* (job, run, commandId, input) {
        const authorize = authorizeNoteRun(job, run);
        const owner = yield* authorize;
        const conversation = yield* store
          .readConversation(owner, run.conversationId)
          .pipe(Effect.mapError(() => new SilanAccessDeniedError({})));
        return yield* bots.proposeFromRun(
          authorize,
          {
            ...input,
            commandId,
            conversationId: run.conversationId,
            runId: run.id,
            spaceId: conversation.spaceId ?? null,
          },
          publishLiveEvent,
        );
      },
      (effect) => gate.withPermit(Effect.uninterruptible(effect)),
    ),
    listNotes: notes.list,
    getNote: notes.get,
    listNoteBacklinks: notes.listBacklinks,
    listNoteHistory: notes.listHistory,
    getNoteHistory: notes.getHistory,
    findNotePages: Effect.fn("SilanService.findNotePages")((caller, input) =>
      notes.findPages(actions.authorizeClient(caller), input),
    ),
    exportNoteMarkdown: Effect.fn("SilanService.exportNoteMarkdown")((caller, input) =>
      notes.exportMarkdown(actions.authorizeClient(caller), input),
    ),
    createNotePage: Effect.fn("SilanService.createNotePage")(clientNotes(notes.createPage)),
    createNoteBlock: Effect.fn("SilanService.createNoteBlock")(clientNotes(notes.createBlock)),
    importNoteMarkdown: Effect.fn("SilanService.importNoteMarkdown")(
      clientNotes(notes.importMarkdown),
    ),
    updateNotePage: Effect.fn("SilanService.updateNotePage")(clientNotes(notes.updatePage)),
    moveNotePage: Effect.fn("SilanService.moveNotePage")(clientNotes(notes.movePage)),
    setNotePageLifecycle: Effect.fn("SilanService.setNotePageLifecycle")(
      clientNotes(notes.setPageLifecycle),
    ),
    updateNoteBlocks: Effect.fn("SilanService.updateNoteBlocks")(clientNotes(notes.updateBlocks)),
    deleteNoteBlocks: Effect.fn("SilanService.deleteNoteBlocks")(clientNotes(notes.deleteBlocks)),
    moveNoteBlocks: Effect.fn("SilanService.moveNoteBlocks")(clientNotes(notes.moveBlocks)),
    findRunNotePages: Effect.fn("SilanService.findRunNotePages")(function* (job, run, input) {
      const owner = yield* authorizeNoteRun(job, run);
      const conversation = yield* store
        .readConversation(owner, run.conversationId)
        .pipe(Effect.mapError(() => new SilanAccessDeniedError({})));
      const scopedSpaceId =
        input.spaceId !== undefined ? input.spaceId : (conversation.spaceId ?? null);
      return yield* notes.findPages(Effect.succeed(owner), {
        ...input,
        spaceId: scopedSpaceId,
      });
    }),
    exportRunNoteMarkdown: Effect.fn("SilanService.exportRunNoteMarkdown")((job, run, input) =>
      notes.exportMarkdown(authorizeNoteRun(job, run), input),
    ),
    createRunNote: Effect.fn("SilanService.createRunNote")(function* (job, run, input) {
      const hash = yield* digest.digestHex(Digest.sha256, encoder.encode(input.commandId));
      const objectId = SilanWorkObjectId.make(`note_${hash}`);
      return yield* commitRunNote(
        job,
        run,
        "createNote",
        objectId,
        (authorize) =>
          Effect.gen(function* () {
            const owner = yield* authorize;
            const conversation = yield* store
              .readConversation(owner, run.conversationId)
              .pipe(Effect.mapError(() => new SilanAccessDeniedError({})));
            const spaceId =
              input.spaceId !== undefined ? input.spaceId : (conversation.spaceId ?? null);
            return yield* notes.createPage(
              Effect.succeed(owner),
              { ...input, objectId, spaceId },
              "silan",
            );
          }),
        input.title,
      );
    }),
    appendRunNote: Effect.fn("SilanService.appendRunNote")((job, run, input, namedPage) =>
      commitRunNote(job, run, "appendToNote", input.objectId, (authorize) => {
        const allowed = Effect.gen(function* () {
          const owner = yield* actions.authorizeNoteAppend(
            authorize,
            run,
            input.objectId,
            namedPage,
          );
          if (!(yield* store.hasNoteReference(run, input.objectId))) {
            const conversation = yield* store
              .readConversation(owner, run.conversationId)
              .pipe(Effect.mapError(() => new SilanAccessDeniedError({})));
            const targetObj = yield* notes
              .readObject(owner, input.objectId)
              .pipe(Effect.orElseSucceed(() => undefined));
            if (targetObj && (targetObj.spaceId ?? null) !== (conversation.spaceId ?? null)) {
              return yield* new SilanAccessDeniedError({});
            }
          }
          return owner;
        });
        if ("markdown" in input) return notes.importMarkdown(allowed, input, "silan");
        if ("blocks" in input) return notes.updateBlocks(allowed, input, "silan");
        if ("blockIds" in input)
          return "parentBlockId" in input || "beforeBlockId" in input || "afterBlockId" in input
            ? notes.moveBlocks(allowed, input, "silan")
            : notes.deleteBlocks(allowed, input, "silan");
        if ("parentId" in input) return notes.movePage(allowed, input, "silan");
        if ("lifecycle" in input) return notes.setPageLifecycle(allowed, input, "silan");
        return "text" in input
          ? notes.createBlock(allowed, input, "silan")
          : notes.updatePage(allowed, input, "silan");
      }),
    ),
    mutateNotes: Effect.fn("SilanService.mutateNotes")(clientNotes(notes.mutate)),
    modelConfigured: Effect.isSuccess(model.binding),
    subscribeRuns: (caller, input) => Stream.unwrap(openRunSubscription(caller, input)),
    createConversation,
    forkConversation,
    appendUserMessage,
    editAndResendLastMessage,
    listQueue,
    mutateQueue,
    dispatchNextQueued,
    stopRun: Effect.fn("SilanService.stopRun")(control.stopRun, gate.withPermit),
    setConversationTitle,
    setConversationSpace,
    setRunConversationTitle,
    setAutoConversationTitle,
    listMemoryEntries,
    searchMemoryEntries,
    mutateMemoryEntry,
    rememberNoteSelection,
    listAgenda,
    setMemoryTemporal,
    mutateMemoryTemporal,
    exportAgendaIcs,
    publishMemoryRemindersFired,
    publishMemoryReminderResolved,
    listMemoryAccessLog,
    listMemoryGrants,
    revokeMemoryGrant,
    listSpaces,
    getSpace,
    mutateSpace,
    mutateRunSpace,
    listMountableProjects,
    mutateSpaceMount,
    listConsolidationRuns,
    runMemoryConsolidation,
    undoConsolidationBatch,
    acknowledgeMemoryRestoration,
    publishMemoryChanged,
    publishMemoryRestorations,
    proposeRunWorkingRule,
    mergeRunWorkingRule,
    getConversation,
    listConversations: Effect.fn("SilanService.listConversations")(store.listConversations),
    listMessages,
    subscribe: (caller, input) => Stream.unwrap(openSubscription(caller, input)),
  });
});

export const layer = Layer.effect(SilanService, make);
