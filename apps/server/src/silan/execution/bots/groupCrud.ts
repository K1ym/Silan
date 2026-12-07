import { CommandId, type RunId, type ThreadId } from "@t3tools/contracts";
import {
  SilanBotGroupId,
  SilanMutateBotGroupResult,
  SilanStopBotResult,
  type SilanBot,
  type SilanBotGroup,
  type SilanBotHold,
  type SilanMutateBotGroupInput,
  type SilanStopBotInput,
} from "@t3tools/contracts/silan/bots";
import {
  SilanRevision,
  type SilanConversation,
  type SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { SilanOwner } from "../../foundation/SilanStore.ts";
import { isLiveWorkRun } from "../SilanRecovery.ts";
import { releaseBotThreadLease } from "./botCredentials.ts";
import type { SilanBotShared } from "./botRunners.ts";
import {
  decodeGroup,
  encodeGroup,
  fail,
  nextRevision,
  sqlFailed,
  type Authorize,
  type PublishBotEvent,
  type SilanBotDeps,
  type SilanBotPublishEvent,
} from "./botShared.ts";

const mutateGroupReceiptCodec = Schema.fromJsonString(SilanMutateBotGroupResult);
const stopBotReceiptCodec = Schema.fromJsonString(SilanStopBotResult);

const isCrossSpaceTemporaryBot = (bot: SilanBot, targetSpaceId: SilanSpaceId | null): boolean =>
  bot.tenancy === "temporary" && bot.spaceId != null && bot.spaceId !== targetSpaceId;

export function makeGroupCrud(deps: SilanBotDeps, shared: SilanBotShared) {
  const { store, sql, random, execution } = deps;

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
    function* (
      authorize: Authorize,
      input: SilanMutateBotGroupInput & {
        readonly change: Extract<
          SilanMutateBotGroupInput["change"],
          { readonly action: "create" | "update" | "archive" | "unarchive" }
        >;
      },
      notify: PublishBotEvent,
    ) {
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
          yield* releaseBotThreadLease(execution, threadId);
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
    readActiveGroup,
    mutateGroup,
    stopBot,
  };
}
