import {
  CommandId,
  providerSupportsRuntimeCredentialsEnv,
  type ProjectId,
  type RunId,
  ThreadId,
} from "@t3tools/contracts";
import type {
  SilanCredentialApprovalDisclosure,
  SilanCredentialBinding,
} from "@t3tools/contracts/silan/credentials";
import {
  SILAN_BOT_MAX_DELEGATION_DEPTH,
  SilanBotGroupId,
  SilanLaunchBotThreadResult,
  SilanMutateBotGroupResult,
  SilanStopBotResult,
  type SilanBot,
  type SilanBotGroup,
  type SilanBotHold,
  type SilanBotProjectMembership,
  type SilanBotRunner,
  type SilanBotThreadAssignment,
  type SilanLaunchBotThreadInput,
  type SilanMutateBotGroupInput,
  type SilanStopBotInput,
} from "@t3tools/contracts/silan/bots";
import {
  SilanRevision,
  type SilanConversation,
  type SilanSpaceId,
  type SilanSpaceMountId,
  type SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanAccessDeniedError } from "@t3tools/contracts/silan/protocol";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import {
  isAllowedRuntimeCredentialEnvVar,
  type RuntimeCredentialLeaseEntry,
} from "../../../secrets/RuntimeCredentialLease.ts";
import type { SilanOwner } from "../../foundation/SilanStore.ts";
import {
  evaluateBotLaunch,
  intersectBotAccess,
  normalizeMembershipPatch,
  type ApprovedBotLaunchPlan,
  type BotLaunchCaller,
} from "../SilanBotGovernance.ts";
import { evaluateBotCredentialApproval } from "../SilanDelegationScope.ts";
import { isLiveWorkRun } from "../SilanRecovery.ts";
import type * as SilanExecutionPort from "../port/SilanExecutionPort.ts";
import type { SilanBotGovernance } from "./botGovernance.ts";
import {
  formatBotGuidancePrompt,
  type BotPromptDisclosureSlice,
  type SilanBotPrompts,
} from "./botPrompts.ts";
import {
  GROUP_DISCUSSION_PROJECT_TITLE,
  decodeAssignment,
  decodeGroup,
  encodeAssignment,
  encodeGroup,
  fail,
  nextRevision,
  sqlFailed,
  type Authorize,
  type PublishBotEvent,
  type SilanBotDeps,
  type SilanBotPublishEvent,
  type SilanBotShared,
  type ThreadStatus,
} from "./botShared.ts";
import type { SilanBotThreadSupervisor } from "./botThreadSupervisor.ts";

const mutateGroupReceiptCodec = Schema.fromJsonString(SilanMutateBotGroupResult);
const launchThreadReceiptCodec = Schema.fromJsonString(SilanLaunchBotThreadResult);
const stopBotReceiptCodec = Schema.fromJsonString(SilanStopBotResult);

const isCrossSpaceTemporaryBot = (bot: SilanBot, targetSpaceId: SilanSpaceId | null): boolean =>
  bot.tenancy === "temporary" && bot.spaceId != null && bot.spaceId !== targetSpaceId;

export function makeBotGroups(
  deps: SilanBotDeps,
  shared: SilanBotShared,
  prompts: SilanBotPrompts,
  governance: SilanBotGovernance,
  supervisor: SilanBotThreadSupervisor,
) {
  const { store, sql, random, digest, lock, execution, spaces, credentials, encoder } = deps;

  const releaseThreadLease = (threadId: ThreadId) =>
    execution?.releaseRuntimeCredentials
      ? execution.releaseRuntimeCredentials(threadId).pipe(Effect.ignore)
      : Effect.void;

  const readActiveGroup = Effect.fn("SilanBotService.readActiveGroup")(function* (
    owner: SilanOwner,
    groupId: SilanBotGroupId,
  ) {
    const [row] = yield* sql<{ readonly json: string }>`
      SELECT group_json AS json FROM silan_bot_groups
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND group_id = ${groupId}
        AND lifecycle = 'active'
      LIMIT 1
    `;
    return row ? decodeGroup(row.json) : undefined;
  });

  const mutateGroup = Effect.fn("SilanBotService.mutateGroup")(
    function* (authorize: Authorize, input: SilanMutateBotGroupInput, notify: PublishBotEvent) {
      let syncedConversation: SilanConversation | undefined;
      let syncedConversationSequence: number | undefined;
      const committed = yield* store.commitBotCommand({
        authorize,
        operation: "mutateBotGroup",
        commandId: input.commandId,
        fingerprint: [stableStringify(input.change)],
        codec: mutateGroupReceiptCodec,
        revisionOf: ({ group }) => group.revision,
        mutate: Effect.fn("SilanBotService.mutateGroup.apply")(function* (owner, now) {
          yield* shared.ensureScopeState(owner, now);
          const { change } = input;
          const botsMap = yield* shared.readBotsMap(owner);

          if (change.action === "create") {
            const targetSpaceId = change.spaceId ?? null;
            if (targetSpaceId !== null) {
              yield* shared.requireSpaceExists(owner, targetSpaceId);
            }
            for (const member of change.members) {
              const found = botsMap.get(member.botId);
              if (!found) return yield* fail("notFound");
              if (isCrossSpaceTemporaryBot(found, targetSpaceId)) {
                return yield* fail("crossSpaceForbidden");
              }
            }
            const lead = change.lead ?? { kind: "silan" as const };
            if (lead.kind === "bot") {
              const foundLead = botsMap.get(lead.botId);
              if (!foundLead) return yield* fail("notFound");
              if (isCrossSpaceTemporaryBot(foundLead, targetSpaceId)) {
                return yield* fail("crossSpaceForbidden");
              }
            }
            const id =
              change.groupId ??
              SilanBotGroupId.make(
                `grp_${(yield* random.uuidV4()).replaceAll("-", "").slice(0, 16)}`,
              );
            const group: SilanBotGroup = {
              id,
              environmentId: owner.environmentId,
              ownerScope: owner.ownerScope,
              revision: SilanRevision.make(1),
              title: change.title,
              goal: change.goal ?? null,
              spaceId: targetSpaceId,
              projectId: change.projectId ?? null,
              conversationId: change.conversationId ?? null,
              lead,
              members: change.members,
              lifecycle: "active",
              createdAt: now,
              updatedAt: now,
            };
            yield* sql`
                INSERT INTO silan_bot_groups (
                  environment_id, owner_scope, group_id, revision, lifecycle, space_id, project_id,
                  conversation_id, group_json, created_at, updated_at
                ) VALUES (
                  ${owner.environmentId}, ${owner.ownerScope}, ${group.id}, ${group.revision},
                  ${group.lifecycle}, ${targetSpaceId}, ${group.projectId}, ${group.conversationId},
                  ${encodeGroup(group)}, ${now}, ${now}
                )
              `;
            return { group };
          }

          const [existingRow] = yield* sql<{ readonly json: string }>`
              SELECT group_json AS json FROM silan_bot_groups
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND group_id = ${change.groupId}
            `;
          if (!existingRow) return yield* fail("groupNotFound");
          const current = decodeGroup(existingRow.json);
          if (current.revision !== change.expectedRevision) {
            return yield* fail("revisionConflict");
          }

          if (change.action === "archive") {
            const group: SilanBotGroup = {
              ...current,
              revision: nextRevision(current.revision),
              lifecycle: "archived",
              updatedAt: now,
            };
            yield* sql`
                UPDATE silan_bot_groups
                SET revision = ${group.revision}, lifecycle = ${group.lifecycle},
                  group_json = ${encodeGroup(group)}, updated_at = ${now}
                WHERE environment_id = ${owner.environmentId}
                  AND owner_scope = ${owner.ownerScope}
                  AND group_id = ${group.id}
              `;
            return { group };
          }

          if (change.action === "unarchive") {
            if (current.lifecycle !== "archived") return yield* fail("invalidTransition");
            const group: SilanBotGroup = {
              ...current,
              revision: nextRevision(current.revision),
              lifecycle: "active",
              updatedAt: now,
            };
            yield* sql`
                UPDATE silan_bot_groups
                SET revision = ${group.revision}, lifecycle = ${group.lifecycle},
                  group_json = ${encodeGroup(group)}, updated_at = ${now}
                WHERE environment_id = ${owner.environmentId}
                  AND owner_scope = ${owner.ownerScope}
                  AND group_id = ${group.id}
              `;
            return { group };
          }

          const nextSpaceId =
            change.spaceId !== undefined ? change.spaceId : (current.spaceId ?? null);
          if (change.spaceId !== undefined && change.spaceId !== null) {
            yield* shared.requireSpaceExists(owner, change.spaceId);
          }
          if (change.conversationId !== undefined) {
            if (
              current.conversationId !== null &&
              current.conversationId !== change.conversationId
            ) {
              return yield* fail("invalidTransition");
            }
            yield* store
              .readConversation(owner, change.conversationId)
              .pipe(Effect.mapError(() => fail("notFound")));
          }
          const nextConversationId = change.conversationId ?? current.conversationId;
          if (change.members) {
            for (const member of change.members) {
              if (!botsMap.has(member.botId)) return yield* fail("notFound");
            }
          }
          if (change.lead?.kind === "bot" && !botsMap.has(change.lead.botId)) {
            return yield* fail("notFound");
          }
          const nextMembers = change.members ?? current.members;
          const nextLead = change.lead ?? current.lead;
          for (const member of nextMembers) {
            const found = botsMap.get(member.botId);
            if (found && isCrossSpaceTemporaryBot(found, nextSpaceId)) {
              return yield* fail("crossSpaceForbidden");
            }
          }
          if (nextLead.kind === "bot") {
            const foundLead = botsMap.get(nextLead.botId);
            if (foundLead && isCrossSpaceTemporaryBot(foundLead, nextSpaceId)) {
              return yield* fail("crossSpaceForbidden");
            }
          }
          const group: SilanBotGroup = {
            ...current,
            revision: nextRevision(current.revision),
            title: change.title ?? current.title,
            goal: change.goal !== undefined ? change.goal : current.goal,
            spaceId: nextSpaceId,
            conversationId: nextConversationId,
            lead: nextLead,
            members: nextMembers,
            updatedAt: now,
          };
          yield* sql`
              UPDATE silan_bot_groups
              SET revision = ${group.revision}, space_id = ${nextSpaceId},
                conversation_id = ${nextConversationId},
                group_json = ${encodeGroup(group)}, updated_at = ${now}
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND group_id = ${group.id}
            `;
          if (
            nextConversationId !== null &&
            (change.spaceId !== undefined || change.conversationId !== undefined)
          ) {
            const previousConv = yield* store
              .readConversation(owner, nextConversationId)
              .pipe(Effect.orElseSucceed(() => undefined));
            const updatedConv = yield* store.bindConversationSpaceInTx(
              owner,
              nextConversationId,
              nextSpaceId,
              now,
            );
            if (
              updatedConv !== undefined &&
              previousConv !== undefined &&
              (previousConv.spaceId ?? null) !== nextSpaceId
            ) {
              syncedConversation = updatedConv;
              syncedConversationSequence = yield* store.nextScopeEventSequence(owner, now);
            }
          }
          return { group };
        }),
      });
      if (!committed.replayed) {
        const pending: Array<SilanBotPublishEvent> = [
          {
            type: "botsChanged",
            environmentId: committed.result.receipt.environmentId,
            ownerScope: committed.result.receipt.targetScope,
            sequence: committed.sequence,
          },
        ];
        if (
          syncedConversation !== undefined &&
          syncedConversationSequence !== undefined &&
          syncedConversationSequence > 0
        ) {
          pending.push({
            type: "conversationUpdated",
            environmentId: syncedConversation.environmentId,
            ownerScope: syncedConversation.ownerScope,
            sequence: syncedConversationSequence,
            conversation: syncedConversation,
          });
        }
        pending.sort((left, right) => left.sequence - right.sequence);
        for (const event of pending) {
          yield* notify(event);
        }
      }
      return committed.result;
    },
    Effect.catchTags({ SqlError: sqlFailed }),
  );

  const launchBotThread = Effect.fn("SilanBotService.launchBotThread")(
    function* (authorize: Authorize, input: SilanLaunchBotThreadInput, notify: PublishBotEvent) {
      if (!execution?.available.threadLaunch) {
        return yield* fail("providerUnavailable");
      }
      type PreparedLaunch = {
        readonly bot: SilanBot;
        readonly effectiveRunner: SilanBotRunner;
        readonly resolvedProjectId: ProjectId;
        readonly resolvedSpaceId: SilanSpaceId | null;
        readonly resolvedMountId: SilanSpaceMountId | null;
        readonly resolvedWorkspaceRoot: string | undefined;
        readonly resolvedProjectTitle: string;
        readonly discussionOnly: boolean;
        readonly discussionGroup: SilanBotGroup | undefined;
        readonly plan: ApprovedBotLaunchPlan;
        readonly workspaceStrategy: SilanExecutionPort.SilanThreadWorkspaceStrategy;
        readonly rulesNoteId: SilanWorkObjectId | null;
        readonly supportsMcpTools: boolean;
        readonly threadTitle: string;
        readonly credentialBindings: ReadonlyArray<SilanCredentialBinding> | undefined;
        readonly credentialDisclosures:
          | ReadonlyArray<SilanCredentialApprovalDisclosure>
          | undefined;
      };

      const prepare = Effect.gen(function* (): Effect.fn.Return<
        PreparedLaunch,
        ReturnType<typeof fail> | SilanAccessDeniedError
      > {
        const owner = yield* authorize;
        const botRow = yield* shared
          .readBotRow(owner, input.botId)
          .pipe(Effect.catchTags({ SqlError: sqlFailed }));
        if (!botRow) return yield* fail("notFound");
        const { bot } = botRow;

        const targetSpaceId = input.spaceId ?? null;
        let resolvedProjectId: ProjectId | undefined;
        let resolvedMountId: SilanSpaceMountId | null = null;
        let resolvedMountWorkspaceRoot: string | undefined;
        let resolvedMountTitle: string | undefined;
        let resolvedMountRepoRoot: string | null | undefined;
        let discussionOnly = false;

        if (targetSpaceId !== null) {
          yield* shared
            .requireSpaceExists(owner, targetSpaceId)
            .pipe(Effect.catchTags({ SqlError: sqlFailed }));
          if (
            bot.tenancy === "temporary" &&
            bot.spaceId !== undefined &&
            bot.spaceId !== null &&
            bot.spaceId !== targetSpaceId
          ) {
            return yield* fail("crossSpaceForbidden");
          }
          if (!spaces) return yield* fail("failed");
          const resolved = yield* spaces.resolveSpaceMount(owner, {
            spaceId: targetSpaceId,
            mountId: input.mountId,
            projectId: input.projectId,
          });
          if (!resolved.ok) {
            if (
              resolved.reason === "mountRequired" &&
              input.groupId !== undefined &&
              input.mountId === undefined &&
              input.projectId === undefined
            ) {
              discussionOnly = true;
            } else {
              switch (resolved.reason) {
                case "mountRequired":
                  return yield* fail("mountRequired");
                case "ambiguousMount":
                  return yield* fail("ambiguousMount");
                case "mountMissing":
                  return yield* fail("mountMissing");
                case "crossSpaceForbidden":
                  return yield* fail("crossSpaceForbidden");
                default:
                  return yield* fail("projectNotFound");
              }
            }
          } else {
            if (resolved.mount.workspaceRoot === null) {
              return yield* fail("mountMissing");
            }
            resolvedProjectId = resolved.mount.projectId;
            resolvedMountId = resolved.mount.id;
            resolvedMountWorkspaceRoot = resolved.mount.workspaceRoot;
            resolvedMountTitle =
              resolved.mount.label ?? resolved.mount.repoTitle ?? resolved.mount.workspaceRoot;
            resolvedMountRepoRoot = resolved.mount.repoRoot;
          }
        } else {
          if (input.mountId !== undefined) return yield* fail("crossSpaceForbidden");
          if (bot.tenancy === "temporary" && bot.spaceId !== undefined && bot.spaceId !== null) {
            return yield* fail("crossSpaceForbidden");
          }
          if (input.projectId === undefined) {
            if (input.groupId !== undefined) {
              discussionOnly = true;
            } else {
              return yield* fail("projectNotFound");
            }
          } else {
            resolvedProjectId = input.projectId;
          }
        }

        let discussionGroup: SilanBotGroup | undefined;
        let discussionGroupMemberRole: "lead" | "member" | "reviewer" | undefined;
        if (discussionOnly) {
          if (input.groupId === undefined) return yield* fail("groupNotFound");
          discussionGroup = yield* readActiveGroup(owner, input.groupId).pipe(
            Effect.catchTags({ SqlError: sqlFailed }),
          );
          if (!discussionGroup) return yield* fail("groupNotFound");
          if ((discussionGroup.spaceId ?? null) !== targetSpaceId) {
            return yield* fail("crossSpaceForbidden");
          }
          const isGroupLead =
            discussionGroup.lead.kind === "bot" && discussionGroup.lead.botId === bot.id;
          const groupMember = discussionGroup.members.find((m) => m.botId === bot.id);
          if (!isGroupLead && !groupMember) {
            return yield* fail(targetSpaceId !== null ? "notSpaceMember" : "notProjectMember");
          }
          discussionGroupMemberRole = isGroupLead
            ? "lead"
            : groupMember?.role === "reviewer"
              ? "reviewer"
              : "member";
        }

        let projectTitle = discussionGroup?.title ?? GROUP_DISCUSSION_PROJECT_TITLE;
        let projectWorkspaceRoot: string | undefined;
        if (!discussionOnly) {
          if (targetSpaceId !== null) {
            if (resolvedProjectId === undefined || resolvedMountWorkspaceRoot === undefined) {
              return yield* fail("mountMissing");
            }
            projectTitle = resolvedMountTitle ?? projectTitle;
            projectWorkspaceRoot = resolvedMountWorkspaceRoot;
          } else {
            if (!execution.available.projects) return yield* fail("providerUnavailable");
            if (resolvedProjectId === undefined) return yield* fail("projectNotFound");
            const projectOption = yield* execution
              .getProject(resolvedProjectId)
              .pipe(Effect.mapError(() => fail("projectNotFound")));
            const project = Option.getOrUndefined(projectOption);
            if (!project || project.deletedAt !== null) return yield* fail("projectNotFound");
            projectTitle = project.title;
            projectWorkspaceRoot = project.workspaceRoot;
          }
        }

        const effectiveRunner = yield* shared
          .resolveScopedBotRunner(owner, bot, {
            explicitRunner: input.runner,
            groupId: input.groupId,
            conversationId: input.conversationId,
          })
          .pipe(Effect.catchTags({ SqlError: sqlFailed }));
        const driver = yield* shared.validateReadyRunner(effectiveRunner, {
          requireRegistry: true,
        });

        const repoRoot =
          !discussionOnly && projectWorkspaceRoot !== undefined
            ? (resolvedMountRepoRoot ??
              (execution.available.gitWorkflow
                ? yield* execution
                    .getRepositoryRoot(projectWorkspaceRoot)
                    .pipe(Effect.orElseSucceed(() => null))
                : null))
            : null;
        const isGitRepository = !discussionOnly && repoRoot !== null;

        const botsMap = yield* shared
          .readBotsMap(owner)
          .pipe(Effect.catchTags({ SqlError: sqlFailed }));
        let membership:
          | Pick<
              SilanBotProjectMembership,
              "role" | "access" | "whoCanAssign" | "maxHelpers" | "allowedActions"
            >
          | undefined =
          targetSpaceId !== null
            ? yield* shared
                .readSpaceMembership(owner, targetSpaceId, bot.id)
                .pipe(Effect.catchTags({ SqlError: sqlFailed }))
            : discussionOnly
              ? normalizeMembershipPatch({
                  role: discussionGroupMemberRole ?? "member",
                  access: "readOnly",
                })
              : yield* shared
                  .readMembership(owner, resolvedProjectId!, bot.id)
                  .pipe(Effect.catchTags({ SqlError: sqlFailed }));
        if (!membership && input.autoJoinRole && input.parentThreadId === undefined) {
          membership = normalizeMembershipPatch({
            role: input.autoJoinRole,
            ...(targetSpaceId !== null && input.autoJoinRole !== "lead"
              ? { whoCanAssign: "spaceLead" as const }
              : {}),
          });
        }

        let caller: BotLaunchCaller = { kind: "owner" };
        if (input.parentThreadId !== undefined) {
          const [parentRow] = yield* sql<{
            readonly parentThreadId: ThreadId | null;
            readonly delegationDepth: number;
            readonly json: string;
          }>`
            SELECT parent_thread_id AS parentThreadId, delegation_depth AS delegationDepth,
              assignment_json AS json
            FROM silan_bot_threads
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND thread_id = ${input.parentThreadId}
          `.pipe(Effect.catchTags({ SqlError: sqlFailed }));
          if (!parentRow) return yield* fail("notFound");
          const parent = yield* Effect.try({
            try: () => decodeAssignment(parentRow.json),
            catch: () => fail("failed"),
          });
          const parentBot = botsMap.get(parent.botId);
          if (!parentBot) return yield* fail("notFound");
          if (parentBot.lifecycle === "paused" || parentBot.holds.length > 0) {
            return yield* fail("botPaused");
          }
          if (parentBot.lifecycle !== "active") return yield* fail("botNotActive");
          if (targetSpaceId !== null && (parent.spaceId ?? null) !== targetSpaceId) {
            return yield* fail("crossSpaceForbidden");
          }
          if (targetSpaceId === null && !discussionOnly && parent.projectId !== resolvedProjectId) {
            return yield* fail("crossSpaceForbidden");
          }
          if (discussionOnly && parent.groupId !== input.groupId) {
            return yield* fail("crossSpaceForbidden");
          }
          if (
            parentRow.parentThreadId !== parent.parentThreadId ||
            !Number.isInteger(parentRow.delegationDepth) ||
            parentRow.delegationDepth < 0 ||
            !Number.isInteger(parent.delegationDepth) ||
            parent.delegationDepth < 0
          ) {
            return yield* fail("delegationDepthExceeded");
          }
          // Walk the host ancestor chain so tampered/stale delegation_depth values cannot bypass the fence.
          let walkedDepth = 0;
          const visitedAncestors = new Set<ThreadId>([input.parentThreadId]);
          let ancestorId: ThreadId | null = parentRow.parentThreadId;
          while (ancestorId !== null) {
            if (visitedAncestors.has(ancestorId)) {
              return yield* fail("delegationDepthExceeded");
            }
            visitedAncestors.add(ancestorId);
            walkedDepth += 1;
            if (walkedDepth >= SILAN_BOT_MAX_DELEGATION_DEPTH) {
              return yield* fail("delegationDepthExceeded");
            }
            const [ancestorRow] = yield* sql<{ readonly parentThreadId: ThreadId | null }>`
              SELECT parent_thread_id AS parentThreadId FROM silan_bot_threads
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND thread_id = ${ancestorId}
            `.pipe(Effect.catchTags({ SqlError: sqlFailed }));
            if (!ancestorRow) {
              return yield* fail("delegationDepthExceeded");
            }
            ancestorId = ancestorRow.parentThreadId;
          }
          const hostParentDepth = Math.max(
            parentRow.delegationDepth,
            parent.delegationDepth,
            walkedDepth,
          );
          const parentMembership =
            targetSpaceId !== null
              ? yield* shared
                  .readSpaceMembership(owner, targetSpaceId, parent.botId)
                  .pipe(Effect.catchTags({ SqlError: sqlFailed }))
              : discussionOnly
                ? discussionGroup &&
                  ((discussionGroup.lead.kind === "bot" &&
                    discussionGroup.lead.botId === parent.botId) ||
                    discussionGroup.members.some((m) => m.botId === parent.botId))
                  ? normalizeMembershipPatch({
                      role:
                        discussionGroup.lead.kind === "bot" &&
                        discussionGroup.lead.botId === parent.botId
                          ? "lead"
                          : "member",
                      access: "readOnly",
                    })
                  : undefined
                : yield* shared
                    .readMembership(owner, resolvedProjectId!, parent.botId)
                    .pipe(Effect.catchTags({ SqlError: sqlFailed }));
          if (!parentMembership) {
            return yield* fail(targetSpaceId !== null ? "notSpaceMember" : "notProjectMember");
          }
          const [helperCountRow] = yield* sql<{ readonly count: number }>`
            SELECT COUNT(*) AS count FROM silan_bot_threads
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND parent_thread_id = ${input.parentThreadId}
              AND status IN ('starting', 'running', 'needsYou')
          `.pipe(Effect.catchTags({ SqlError: sqlFailed }));
          if (
            !helperCountRow ||
            !Number.isInteger(helperCountRow.count) ||
            helperCountRow.count < 0
          ) {
            return yield* fail("failed");
          }
          caller = {
            kind: "parentBot",
            parentBotId: parent.botId,
            parentRoleInProject: parentMembership.role,
            parentDepth: hostParentDepth,
            parentEffectiveAccess: intersectBotAccess(
              parent.effectiveAccess,
              parentMembership.access,
            ),
            parentAllowedActions: parentMembership.allowedActions,
            activeHelpersCount: helperCountRow.count,
            parentMaxHelpers: parentMembership.maxHelpers,
          };
        }

        const settings = yield* shared.delegationSettings();
        const verdict = evaluateBotLaunch({
          bot,
          botsById: botsMap,
          membership,
          missingMembershipReason: targetSpaceId !== null ? "notSpaceMember" : "notProjectMember",
          requestedRole: input.roleInTask,
          caller,
          driver,
          isGitRepository,
          discussionOnly,
          delegationSettings: settings,
        });
        if (!verdict.ok) return yield* verdict.error;

        const credentialBindings =
          input.credentialBindings !== undefined && input.credentialBindings.length > 0
            ? input.credentialBindings
            : undefined;
        let credentialDisclosures: Array<SilanCredentialApprovalDisclosure> | undefined;
        if (credentialBindings !== undefined) {
          const approvalCheck = yield* evaluateBotCredentialApproval(digest, {
            botId: bot.id,
            spaceId: targetSpaceId,
            projectId: resolvedProjectId ?? null,
            credentialBindings,
            callerKind: caller.kind,
            ...(input.credentialApproval === undefined
              ? {}
              : { approval: input.credentialApproval }),
          });
          if (!approvalCheck.ok) {
            return yield* fail("credentialNotApproved");
          }
          const capabilities = yield* execution
            .getProviderCapabilities(effectiveRunner.instanceId)
            .pipe(Effect.mapError(() => fail("providerUnavailable")));
          if (!providerSupportsRuntimeCredentialsEnv(capabilities)) {
            return yield* fail("credentialUnsupported");
          }
          if (credentials === undefined) {
            return yield* fail("credentialDenied");
          }
          credentialDisclosures = [];
          for (const binding of credentialBindings) {
            if (!isAllowedRuntimeCredentialEnvVar(binding.envVar)) {
              return yield* fail("credentialDenied");
            }
            const summary = yield* credentials
              .validateBinding(owner, {
                credentialId: binding.credentialId,
                spaceId: targetSpaceId,
                target: "bot",
              })
              .pipe(
                Effect.mapError((err) =>
                  err.reason === "revoked"
                    ? fail("credentialRevoked")
                    : fail("credentialDenied"),
                ),
              );
            credentialDisclosures.push({
              credentialId: binding.credentialId,
              credentialName: summary.name,
              envVar: binding.envVar,
              targetKind: "bot",
              targetId: bot.id,
              targetLabel: bot.name,
            });
          }
        }

        let workspaceStrategy: SilanExecutionPort.SilanThreadWorkspaceStrategy = { type: "root" };
        if (discussionOnly) {
          const workspace = yield* governance.ensureGroupDiscussionWorkspace(owner, input.groupId!);
          resolvedProjectId = workspace.projectId;
          workspaceStrategy = { type: "existing_worktree", worktreePath: workspace.directory };
        } else if (
          verdict.plan.requiresIsolatedWorktree &&
          execution.available.gitWorkflow &&
          projectWorkspaceRoot
        ) {
          const currentBranch = yield* execution
            .getCurrentBranch(projectWorkspaceRoot)
            .pipe(Effect.orElseSucceed(() => null));
          const baseRef = input.baseRef ?? currentBranch ?? "HEAD";
          workspaceStrategy = {
            type: "worktree",
            baseRef,
            ...(input.branch === undefined ? {} : { branch: input.branch }),
            startFromOrigin: false,
          };
        }

        const [govRow] =
          targetSpaceId !== null
            ? yield* sql<{ readonly rulesNoteId: SilanWorkObjectId | null }>`
                SELECT rules_note_id AS rulesNoteId FROM silan_space_governance
                WHERE environment_id = ${owner.environmentId}
                  AND owner_scope = ${owner.ownerScope}
                  AND space_id = ${targetSpaceId}
              `.pipe(Effect.catchTags({ SqlError: sqlFailed }))
            : discussionOnly
              ? [undefined]
              : yield* sql<{ readonly rulesNoteId: SilanWorkObjectId | null }>`
                  SELECT rules_note_id AS rulesNoteId FROM silan_project_governance
                  WHERE environment_id = ${owner.environmentId}
                    AND owner_scope = ${owner.ownerScope}
                    AND project_id = ${resolvedProjectId!}
                `.pipe(Effect.catchTags({ SqlError: sqlFailed }));

        const supportsMcpTools = yield* prompts.resolveExecutorSupportsMcp(
          effectiveRunner.instanceId,
        );
        const threadTitle = input.title ?? `${bot.name} · ${projectTitle}`;
        return {
          bot,
          effectiveRunner,
          resolvedProjectId: resolvedProjectId!,
          resolvedSpaceId: targetSpaceId,
          resolvedMountId,
          resolvedWorkspaceRoot: projectWorkspaceRoot,
          resolvedProjectTitle: projectTitle,
          discussionOnly,
          discussionGroup,
          plan: verdict.plan,
          workspaceStrategy,
          rulesNoteId: govRow?.rulesNoteId ?? null,
          supportsMcpTools,
          threadTitle,
          credentialBindings,
          credentialDisclosures,
        };
      });

      let launchInput: PreparedLaunch | undefined;
      let guidanceText: string | undefined;
      let allocatedThreadId: ThreadId | undefined;
      const committed = yield* store.commitBotCommand({
        authorize,
        operation: "launchBotThread",
        commandId: input.commandId,
        fingerprint: [
          input.botId,
          input.spaceId ?? null,
          input.mountId ?? null,
          input.projectId ?? null,
          input.runner ?? null,
          input.title ?? null,
          input.initialMessage ?? null,
          input.roleInTask ?? null,
          input.parentThreadId ?? null,
          input.groupId ?? null,
          input.conversationId ?? null,
          input.autoJoinRole ?? null,
          input.baseRef ?? null,
          input.branch ?? null,
          input.credentialBindings ?? null,
          input.credentialApproval ?? null,
        ],
        codec: launchThreadReceiptCodec,
        revisionOf: () => SilanRevision.make(1),
        prepare,
        mutate: Effect.fn("SilanBotService.launchBotThread.apply")(
          function* (owner, now, preparedEffect) {
            const prepared = yield* preparedEffect;
            if (!prepared) return yield* fail("failed");
            launchInput = prepared;
            yield* shared.ensureScopeState(owner, now);

            if (prepared.resolvedSpaceId !== null) {
              const existingMembership = yield* shared.readSpaceMembership(
                owner,
                prepared.resolvedSpaceId,
                input.botId,
              );
              if (!existingMembership) {
                if (!input.autoJoinRole || input.parentThreadId !== undefined) {
                  return yield* fail("notSpaceMember");
                }
                yield* shared.upsertSpaceMembershipRow(
                  owner,
                  prepared.resolvedSpaceId,
                  input.botId,
                  { role: input.autoJoinRole },
                  "user",
                  now,
                );
              }
            } else if (!prepared.discussionOnly) {
              const existingMembership = yield* shared.readMembership(
                owner,
                prepared.resolvedProjectId,
                input.botId,
              );
              if (!existingMembership) {
                if (!input.autoJoinRole || input.parentThreadId !== undefined) {
                  return yield* fail("notProjectMember");
                }
                yield* shared.upsertMembershipRow(
                  owner,
                  prepared.resolvedProjectId,
                  input.botId,
                  { role: input.autoJoinRole },
                  "user",
                  now,
                );
              }
            }

            const threadHash = yield* digest.digestHex(
              Digest.sha256,
              encoder.encode(`silan-bot-thread:${owner.environmentId}:${input.commandId}`),
            );
            const threadId = ThreadId.make(`silan-bot:${threadHash.slice(0, 24)}`);
            allocatedThreadId = threadId;
            const headline = (input.title ?? input.initialMessage ?? prepared.threadTitle)
              .trim()
              .slice(0, 240);
            const assignment: SilanBotThreadAssignment = {
              threadId,
              botId: input.botId,
              spaceId: prepared.resolvedSpaceId,
              mountId: prepared.resolvedMountId,
              projectId: prepared.resolvedProjectId,
              runner: prepared.effectiveRunner,
              roleInTask: prepared.plan.roleInTask,
              parentThreadId: input.parentThreadId ?? null,
              delegationDepth: prepared.plan.delegationDepth,
              effectiveAccess: prepared.plan.effectiveAccess,
              workId: null,
              groupId: input.groupId ?? null,
              conversationId: input.conversationId ?? null,
              headline: headline.length > 0 ? headline : null,
              ...(prepared.credentialBindings === undefined
                ? {}
                : { credentialBindings: prepared.credentialBindings }),
              ...(prepared.credentialDisclosures === undefined
                ? {}
                : { credentialDisclosures: prepared.credentialDisclosures }),
              createdAt: now,
              updatedAt: now,
            };
            const disclosure: BotPromptDisclosureSlice | undefined =
              input.initialMessage === undefined
                ? undefined
                : yield* prompts.loadBotPromptDisclosure(owner, {
                    bot: prepared.bot,
                    spaceId: prepared.resolvedSpaceId,
                    threadId,
                    query: input.initialMessage,
                    projectRulesNoteId: prepared.rulesNoteId,
                  });
            guidanceText =
              input.initialMessage === undefined
                ? undefined
                : formatBotGuidancePrompt({
                    bot: prepared.bot,
                    roleInTask: prepared.plan.roleInTask,
                    discussionOnly: prepared.discussionOnly,
                    groupTitle: prepared.discussionGroup?.title,
                    groupGoal: prepared.discussionGroup?.goal,
                    disclosure,
                    supportsMcpTools: prepared.supportsMcpTools,
                    taskQuery: input.initialMessage,
                    userText: input.initialMessage,
                  });
            const initialStatus: ThreadStatus =
              guidanceText !== undefined ? "starting" : "completed";
            yield* sql`
              INSERT INTO silan_bot_threads (
                environment_id, owner_scope, thread_id, bot_id, space_id, mount_id, project_id, role_in_task,
                parent_thread_id, delegation_depth, effective_access, work_id, group_id,
                conversation_id, status, provider_sequence, run_id, headline, assignment_json,
                created_at, updated_at
              ) VALUES (
                ${owner.environmentId}, ${owner.ownerScope}, ${threadId}, ${assignment.botId},
                ${prepared.resolvedSpaceId}, ${prepared.resolvedMountId},
                ${assignment.projectId}, ${assignment.roleInTask}, ${assignment.parentThreadId},
                ${assignment.delegationDepth}, ${assignment.effectiveAccess}, NULL,
                ${assignment.groupId}, ${assignment.conversationId}, ${initialStatus}, 0, NULL,
                ${assignment.headline}, ${encodeAssignment(assignment)}, ${now}, ${now}
              )
            `;
            if (disclosure) {
              yield* prompts.recordPromptDisclosureAccesses(owner, disclosure, {
                botId: assignment.botId,
                spaceId: prepared.resolvedSpaceId,
                threadId,
                conversationId: assignment.conversationId,
              });
            }
            return {
              threadId,
              assignment,
              escalationTarget: prepared.plan.escalationTarget,
              escalationWarning: prepared.plan.escalationWarning,
            };
          },
        ),
      });

      if (committed.replayed) return committed.result;
      const owner = yield* authorize;

      if (launchInput && allocatedThreadId) {
        const launch = launchInput;
        const threadId = allocatedThreadId;
        const launched = yield* Effect.result(
          Effect.gen(function* () {
            const targetProjectId =
              !launch.discussionOnly &&
              launch.resolvedSpaceId !== null &&
              launch.resolvedWorkspaceRoot !== undefined &&
              execution.available.projects &&
              Object.hasOwn(execution, "ensureExecutionProject") &&
              execution.ensureExecutionProject
                ? yield* execution.ensureExecutionProject({
                    commandId: CommandId.make(`silan-bot:mount-project:${threadId}`),
                    projectId: launch.resolvedProjectId,
                    workspaceRoot: launch.resolvedWorkspaceRoot,
                    title: launch.resolvedProjectTitle,
                  })
                : launch.resolvedProjectId;
            let runtimeCredentials: Array<RuntimeCredentialLeaseEntry> | undefined;
            if (launch.credentialBindings !== undefined && launch.credentialBindings.length > 0) {
              if (credentials === undefined) {
                return yield* fail("credentialDenied");
              }
              runtimeCredentials = [];
              for (const binding of launch.credentialBindings) {
                const resolved = yield* credentials
                  .resolveForExecution(owner, {
                    credentialId: binding.credentialId,
                    spaceId: launch.resolvedSpaceId,
                    target: "bot",
                    actorKind: "bot",
                    actorRef: `bot:${launch.bot.id}:thread:${threadId}`,
                  })
                  .pipe(
                    Effect.mapError((err) =>
                      err.reason === "revoked"
                        ? fail("credentialRevoked")
                        : fail("credentialDenied"),
                    ),
                  );
                runtimeCredentials.push({
                  credentialId: binding.credentialId,
                  credentialName: resolved.credential.name,
                  envVar: binding.envVar,
                  value: resolved.value,
                });
              }
            }
            return yield* execution
              .launchThread({
                commandId: CommandId.make(`silan-bot:launch:${threadId}`),
                threadId,
                projectId: targetProjectId,
                title: launch.threadTitle,
                modelSelection: {
                  instanceId: launch.effectiveRunner.instanceId,
                  model: launch.effectiveRunner.model,
                },
                runtimeMode: launch.plan.runtimeMode,
                interactionMode: launch.plan.interactionMode,
                workspaceStrategy: launch.workspaceStrategy,
                ...(guidanceText === undefined
                  ? {}
                  : { initialMessage: { text: guidanceText, attachments: [] } }),
                createdBy: "user",
                creationSource: "server",
                ...(runtimeCredentials === undefined ? {} : { runtimeCredentials }),
              })
              .pipe(
                Effect.mapError((err) =>
                  err._tag === "SilanExecutionError" &&
                  err.reason === "runtimeCredentialsUnsupported"
                    ? fail("credentialUnsupported")
                    : err,
                ),
              );
          }),
        );

        if (Result.isFailure(launched)) {
          yield* releaseThreadLease(allocatedThreadId);
          const at = DateTime.formatIso(yield* DateTime.now);
          yield* sql`
            UPDATE silan_bot_threads SET status = 'failed', updated_at = ${at}
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND thread_id = ${allocatedThreadId}
          `;
          yield* shared.recordBotOutcome(
            owner,
            input.botId,
            "failed",
            { threadId: allocatedThreadId },
            notify,
          );
          if (launched.failure._tag === "SilanBotError") {
            return yield* launched.failure;
          }
          return yield* fail("launchFailed");
        }

        if (guidanceText !== undefined) {
          yield* supervisor.followPathBThread(owner, allocatedThreadId, 0, notify);
        }
      }

      yield* shared.publishActivityForBot(owner, input.botId, notify);
      return committed.result;
    },
    (effect, _authorize, input) =>
      lock.withLock(
        `launch:${input.botId}`,
        Effect.uninterruptible(effect.pipe(Effect.catchTags({ SqlError: sqlFailed }))),
      ),
  );

  const stopBot = Effect.fn("SilanBotService.stopBot")(
    function* (authorize: Authorize, input: SilanStopBotInput, notify: PublishBotEvent) {
      let runsToInterrupt: Array<{ readonly threadId: ThreadId; readonly runId: RunId }> = [];
      const committed = yield* store.commitBotCommand({
        authorize,
        operation: "stopBot",
        commandId: input.commandId,
        fingerprint: [input.botId, input.hold ?? false, input.detail ?? null],
        codec: stopBotReceiptCodec,
        revisionOf: ({ bot }) => bot.revision,
        mutate: Effect.fn("SilanBotService.stopBot.apply")(function* (owner, now) {
          const currentRow = yield* shared.readBotRow(owner, input.botId);
          if (!currentRow) return yield* fail("notFound");
          const { bot: current, consecutiveFailures } = currentRow;

          const activeRows = yield* sql<{
            readonly threadId: ThreadId;
            readonly runId: RunId | null;
          }>`
              SELECT thread_id AS threadId, run_id AS runId
              FROM silan_bot_threads
              WHERE environment_id = ${owner.environmentId}
                AND owner_scope = ${owner.ownerScope}
                AND bot_id = ${input.botId}
                AND status IN ('starting', 'running', 'needsYou')
            `;
          const interruptedThreadIds = activeRows.map(({ threadId }) => threadId);
          runsToInterrupt = activeRows.flatMap(({ threadId, runId }) =>
            runId === null ? [] : [{ threadId, runId }],
          );

          if (interruptedThreadIds.length > 0) {
            yield* sql`
                UPDATE silan_bot_threads
                SET status = 'cancelled', updated_at = ${now}
                WHERE environment_id = ${owner.environmentId}
                  AND owner_scope = ${owner.ownerScope}
                  AND bot_id = ${input.botId}
                  AND status IN ('starting', 'running', 'needsYou')
              `;
          }

          let bot = current;
          if (input.hold) {
            const hold: SilanBotHold = {
              reason: "manual",
              at: now,
              ...(input.detail === undefined ? {} : { detail: input.detail }),
            };
            bot = {
              ...current,
              revision: nextRevision(current.revision),
              lifecycle: "paused",
              holds: [...current.holds.filter((item) => item.reason !== "manual"), hold].slice(-8),
              updatedAt: now,
            };
            yield* shared.writeBotRow(bot, consecutiveFailures);
          }
          return { bot, interruptedThreadIds };
        }),
      });

      if (!committed.replayed) {
        for (const threadId of committed.result.interruptedThreadIds) {
          yield* releaseThreadLease(threadId);
        }
        if (execution?.available.orchestration) {
          for (const target of runsToInterrupt) {
            yield* execution
              .interruptRun({
                commandId: CommandId.make(`silan-bot:stop:${target.threadId}:${target.runId}`),
                threadId: target.threadId,
                runId: target.runId,
              })
              .pipe(Effect.ignore);
          }
          // For threads whose runId was not cached yet, inspect projection runs.
          for (const threadId of committed.result.interruptedThreadIds) {
            if (runsToInterrupt.some((entry) => entry.threadId === threadId)) continue;
            const projection = Option.getOrUndefined(
              yield* execution.getThreadRecords(threadId, ["runs"]).pipe(Effect.option),
            );
            const liveRun = projection?.runs.find((run) => isLiveWorkRun(run.status));
            if (liveRun) {
              yield* execution
                .interruptRun({
                  commandId: CommandId.make(`silan-bot:stop:${threadId}:${liveRun.id}`),
                  threadId,
                  runId: liveRun.id,
                })
                .pipe(Effect.ignore);
            }
          }
        }
        yield* notify({
          type: "botsChanged",
          environmentId: committed.result.receipt.environmentId,
          ownerScope: committed.result.receipt.targetScope,
          sequence: committed.sequence,
          botIds: [input.botId],
        });
      }
      return committed.result;
    },
    Effect.catchTags({ SqlError: sqlFailed }),
  );

  return {
    mutateGroup,
    launchBotThread,
    stopBot,
  };
}
