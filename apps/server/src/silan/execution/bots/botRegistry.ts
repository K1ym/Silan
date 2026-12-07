import { CommandId, type ThreadId } from "@t3tools/contracts";
import {
  SILAN_BOT_DEFAULT_MAX_FAILURES,
  SilanBotCategoryId,
  SilanBotId,
  SilanMutateBotCategoryResult,
  silanBotRunnerEqual,
  type SilanBot,
  type SilanBotError,
  type SilanBotGroupId,
  type SilanBotHold,
  type SilanBotProjectMembership,
  type SilanBotRunner,
  type SilanBotSpaceMembership,
  type SilanBotThreadAssignment,
  type SilanCodingCliBotRunner,
  type SilanMutateBotCategoryInput,
  type SilanMutateBotInput,
} from "@t3tools/contracts/silan/bots";
import {
  SilanRevision,
  type SilanConversationId,
  type SilanSpaceId,
  type SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanAccessDeniedError } from "@t3tools/contracts/silan/protocol";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { evaluateOrgChain, pickDefaultBotAvatarSeed } from "../SilanBotGovernance.ts";
import type { SilanBotPrompts } from "./botPrompts.ts";
import { makeSetBotRunnerOverride, type SilanBotShared } from "./botRunners.ts";
import {
  decodeAssignment,
  decodeBot,
  encodeAssignment,
  fail,
  mutateBotReceiptCodec,
  nextRevision,
  sqlFailed,
  type Authorize,
  type PublishBotEvent,
  type SilanBotDeps,
} from "./botShared.ts";

const mutateCategoryReceiptCodec = Schema.fromJsonString(SilanMutateBotCategoryResult);

export function makeBotRegistry(
  deps: SilanBotDeps,
  shared: SilanBotShared,
  prompts: SilanBotPrompts,
) {
  const { store, notes, sql, random, execution } = deps;
  const setBotRunnerOverride = makeSetBotRunnerOverride(deps, shared);

  const mutateBot = Effect.fn("SilanBotService.mutateBot")(
    function* (authorize: Authorize, input: SilanMutateBotInput, notify: PublishBotEvent) {
      const prepare = Effect.gen(function* (): Effect.fn.Return<
        { readonly runner: SilanBotRunner | undefined },
        SilanBotError | SilanAccessDeniedError
      > {
        const owner = yield* authorize;
        const { change } = input;
        if (change.action === "create") {
          if (change.defaultRunner !== undefined) {
            yield* shared.validateReadyRunner(change.defaultRunner);
            return { runner: change.defaultRunner };
          }
          const picked = yield* shared.selectDefaultBotRunner(undefined, {
            allowSilanModelFallback: true,
          });
          if (!picked) return yield* fail("providerUnavailable");
          return { runner: picked };
        } else if (change.action === "acceptProposal") {
          const currentRow = yield* shared
            .readBotRow(owner, change.botId)
            .pipe(Effect.catchTags({ SqlError: sqlFailed }));
          if (currentRow) {
            yield* shared.validateReadyRunner(change.defaultRunner ?? currentRow.bot.defaultRunner);
          }
        } else if (change.action === "update" && change.defaultRunner !== undefined) {
          const currentRow = yield* shared
            .readBotRow(owner, change.botId)
            .pipe(Effect.catchTags({ SqlError: sqlFailed }));
          if (
            currentRow &&
            !silanBotRunnerEqual(change.defaultRunner, currentRow.bot.defaultRunner)
          ) {
            yield* shared.validateReadyRunner(change.defaultRunner);
          }
        }
        return { runner: undefined };
      });

      const switchedIdleThreads: Array<{
        readonly threadId: ThreadId;
        readonly runner: SilanCodingCliBotRunner;
      }> = [];

      const committed = yield* store.commitBotCommand({
        authorize,
        operation: "mutateBot",
        commandId: input.commandId,
        fingerprint: [stableStringify(input.change)],
        codec: mutateBotReceiptCodec,
        revisionOf: ({ bot }) => bot.revision,
        prepare,
        mutate: Effect.fn("SilanBotService.mutateBot.apply")(
          function* (owner, now, preparedEffect) {
            const prepared = yield* preparedEffect;
            const preparedRunner = prepared?.runner;
            yield* shared.ensureScopeState(owner, now);
            const { change } = input;

            if (change.action === "create" || change.action === "propose") {
              const id =
                change.botId ??
                SilanBotId.make(`bot_${(yield* random.uuidV4()).replaceAll("-", "").slice(0, 16)}`);
              const existing = yield* shared.readBotRow(owner, id);
              if (existing) return yield* fail("invalidTransition");
              const tenancy = change.tenancy ?? "permanent";
              const boundSpaceId = change.spaceId ?? null;
              if (tenancy === "permanent" && boundSpaceId !== null) {
                return yield* fail("invalidTransition");
              }
              if (boundSpaceId !== null) {
                yield* shared.requireSpaceExists(owner, boundSpaceId);
              }
              if (tenancy !== "temporary" && change.categoryId) {
                const cats = yield* shared.readCategories(owner);
                if (!cats.some((cat) => cat.id === change.categoryId)) {
                  return yield* fail("categoryNotFound");
                }
              }
              const resolvedRunner =
                change.action === "create"
                  ? (change.defaultRunner ?? preparedRunner)
                  : change.defaultRunner;
              if (!resolvedRunner) return yield* fail("providerUnavailable");
              const botsMap = yield* shared.readBotsMap(owner);
              const reportsTo = change.reportsTo ?? { kind: "silan" as const };
              if (!evaluateOrgChain({ id, reportsTo }, botsMap).healthy) {
                return yield* fail("invalidOrgChain");
              }

              let createdSkillNoteId: SilanWorkObjectId | undefined;
              let skillNoteId = change.skillNoteId ?? null;
              if (
                change.action === "create" &&
                skillNoteId === null &&
                change.createSkillNote !== false
              ) {
                createdSkillNoteId = yield* prompts.createLinkedNote(
                  owner,
                  `${input.commandId}:${id}:skill`,
                  `${change.name} · 专长与笔记`,
                  change.instructions || change.summary,
                );
                skillNoteId = createdSkillNoteId;
              } else if (skillNoteId !== null) {
                const pinned = yield* notes.pinReference(owner, {
                  kind: "note",
                  objectId: skillNoteId,
                });
                if (pinned === undefined) return yield* fail("noteNotFound");
              }

              const defaultSeed = pickDefaultBotAvatarSeed({
                name: change.name,
                summary: change.summary,
                existingBots: botsMap.values(),
              });
              const baseBot: SilanBot = {
                id,
                environmentId: owner.environmentId,
                ownerScope: owner.ownerScope,
                revision: SilanRevision.make(1),
                name: change.name,
                avatar: change.avatar ?? { seed: defaultSeed },
                summary: change.summary,
                instructions: change.instructions ?? "",
                source: change.action === "propose" ? "silanRecruited" : "ownerCreated",
                tenancy,
                spaceId: boundSpaceId,
                ...(change.templateId === undefined ? {} : { templateId: change.templateId }),
                originText: change.originText ?? null,
                leaveAt: null,
                lifecycle: change.action === "propose" ? "proposed" : "active",
                holds: [],
                reportsTo,
                defaultRunner: resolvedRunner,
                budgetPolicy: change.budgetPolicy ?? {
                  maxConsecutiveFailures: SILAN_BOT_DEFAULT_MAX_FAILURES,
                },
                skillNoteId,
                categoryId: tenancy === "temporary" ? null : (change.categoryId ?? null),
                pinnedAt: null,
                sortOrder: Date.parse(now),
                proposal: change.action === "propose" ? change.proposal : null,
                createdAt: now,
                updatedAt: now,
              };
              const directConversationId =
                baseBot.lifecycle === "active" && resolvedRunner.kind === "silanModel"
                  ? yield* shared.ensureDirectConversationInTx(owner, baseBot, now)
                  : undefined;
              const bot: SilanBot =
                directConversationId === undefined ? baseBot : { ...baseBot, directConversationId };
              yield* shared.writeBotRow(bot, 0);

              const memberships: SilanBotProjectMembership[] = [];
              const spaceMemberships: SilanBotSpaceMembership[] = [];
              if (change.action === "create") {
                for (const patch of change.memberships ?? []) {
                  memberships.push(
                    yield* shared.upsertMembershipRow(
                      owner,
                      patch.projectId,
                      bot.id,
                      patch,
                      "user",
                      now,
                    ),
                  );
                }
                const grantedSpaces = new Set<SilanSpaceId>();
                for (const patch of change.spaceMemberships ?? []) {
                  if (grantedSpaces.has(patch.spaceId)) {
                    return yield* fail("duplicateSpaceMembership");
                  }
                  if (boundSpaceId !== null && patch.spaceId !== boundSpaceId) {
                    return yield* fail("crossSpaceForbidden");
                  }
                  yield* shared.requireSpaceExists(owner, patch.spaceId);
                  spaceMemberships.push(
                    yield* shared.upsertSpaceMembershipRow(
                      owner,
                      patch.spaceId,
                      bot.id,
                      patch,
                      "user",
                      now,
                    ),
                  );
                  grantedSpaces.add(patch.spaceId);
                }
                if (boundSpaceId !== null && !grantedSpaces.has(boundSpaceId)) {
                  spaceMemberships.push(
                    yield* shared.upsertSpaceMembershipRow(
                      owner,
                      boundSpaceId,
                      bot.id,
                      { role: "member" },
                      "user",
                      now,
                    ),
                  );
                }
              }
              return {
                bot,
                memberships,
                spaceMemberships,
                ...(createdSkillNoteId === undefined ? {} : { createdSkillNoteId }),
              };
            }

            const currentRow = yield* shared.readBotRow(owner, change.botId);
            if (!currentRow) return yield* fail("notFound");
            const { bot: current, consecutiveFailures } = currentRow;
            if (current.revision !== change.expectedRevision) {
              return yield* fail("revisionConflict");
            }

            switch (change.action) {
              case "acceptProposal": {
                if (current.lifecycle !== "proposed") return yield* fail("invalidTransition");
                const tenancy = change.tenancy ?? current.tenancy;
                const boundSpaceId =
                  tenancy === "permanent"
                    ? null
                    : change.spaceId !== undefined
                      ? change.spaceId
                      : (current.spaceId ?? null);
                if (boundSpaceId !== null) {
                  yield* shared.requireSpaceExists(owner, boundSpaceId);
                }
                if (tenancy !== "temporary" && change.categoryId) {
                  const cats = yield* shared.readCategories(owner);
                  if (!cats.some((cat) => cat.id === change.categoryId)) {
                    return yield* fail("categoryNotFound");
                  }
                }
                const name = change.name ?? current.name;
                const summary = change.summary ?? current.summary;
                const instructions = change.instructions ?? current.instructions;
                let createdSkillNoteId: SilanWorkObjectId | undefined;
                let skillNoteId = current.skillNoteId;
                if (skillNoteId === null) {
                  createdSkillNoteId = yield* prompts.createLinkedNote(
                    owner,
                    `${input.commandId}:${current.id}:skill`,
                    `${name} · 专长与笔记`,
                    instructions || summary,
                  );
                  skillNoteId = createdSkillNoteId;
                }
                const nextRunner = change.defaultRunner ?? current.defaultRunner;
                const acceptedBase: SilanBot = {
                  ...current,
                  revision: nextRevision(current.revision),
                  name,
                  avatar: change.avatar ?? current.avatar,
                  summary,
                  instructions,
                  defaultRunner: nextRunner,
                  tenancy,
                  spaceId: boundSpaceId,
                  categoryId:
                    tenancy === "temporary"
                      ? null
                      : change.categoryId !== undefined
                        ? change.categoryId
                        : current.categoryId,
                  skillNoteId,
                  lifecycle: "active",
                  holds: [],
                  proposal:
                    current.proposal === null
                      ? null
                      : { ...current.proposal, decidedAt: now, decision: "accepted" },
                  updatedAt: now,
                };
                const directConversationId =
                  nextRunner.kind === "silanModel"
                    ? yield* shared.ensureDirectConversationInTx(owner, acceptedBase, now)
                    : acceptedBase.directConversationId;
                const bot: SilanBot =
                  directConversationId === undefined
                    ? acceptedBase
                    : { ...acceptedBase, directConversationId };
                yield* shared.writeBotRow(bot, 0);
                const patches =
                  change.memberships ??
                  (current.proposal?.suggestedMemberships ?? []).map((suggested) => ({
                    projectId: suggested.projectId,
                    role: suggested.role,
                    access: suggested.access,
                    maxHelpers: suggested.maxHelpers,
                  }));
                const memberships: SilanBotProjectMembership[] = [];
                for (const patch of patches) {
                  memberships.push(
                    yield* shared.upsertMembershipRow(
                      owner,
                      patch.projectId,
                      bot.id,
                      patch,
                      "user",
                      now,
                    ),
                  );
                }
                const spacePatches =
                  change.spaceMemberships ??
                  (current.proposal?.suggestedSpaceMemberships ?? []).map((suggested) => ({
                    spaceId: suggested.spaceId,
                    role: suggested.role,
                    access: suggested.access,
                    maxHelpers: suggested.maxHelpers,
                  }));
                const spaceMemberships: SilanBotSpaceMembership[] = [];
                const grantedSpaces = new Set<SilanSpaceId>();
                for (const patch of spacePatches) {
                  if (grantedSpaces.has(patch.spaceId)) {
                    return yield* fail("duplicateSpaceMembership");
                  }
                  if (boundSpaceId !== null && patch.spaceId !== boundSpaceId) {
                    return yield* fail("crossSpaceForbidden");
                  }
                  yield* shared.requireSpaceExists(owner, patch.spaceId);
                  spaceMemberships.push(
                    yield* shared.upsertSpaceMembershipRow(
                      owner,
                      patch.spaceId,
                      bot.id,
                      patch,
                      "user",
                      now,
                    ),
                  );
                  grantedSpaces.add(patch.spaceId);
                }
                if (boundSpaceId !== null && !grantedSpaces.has(boundSpaceId)) {
                  spaceMemberships.push(
                    yield* shared.upsertSpaceMembershipRow(
                      owner,
                      boundSpaceId,
                      bot.id,
                      { role: "member" },
                      "user",
                      now,
                    ),
                  );
                }
                return {
                  bot,
                  memberships,
                  spaceMemberships,
                  ...(createdSkillNoteId === undefined ? {} : { createdSkillNoteId }),
                };
              }
              case "rejectProposal": {
                if (current.lifecycle !== "proposed") return yield* fail("invalidTransition");
                const bot: SilanBot = {
                  ...current,
                  revision: nextRevision(current.revision),
                  lifecycle: "archived",
                  proposal:
                    current.proposal === null
                      ? null
                      : { ...current.proposal, decidedAt: now, decision: "rejected" },
                  updatedAt: now,
                };
                yield* shared.writeBotRow(bot, consecutiveFailures);
                return {
                  bot,
                  memberships: yield* shared.readMembershipsForBot(owner, bot.id),
                  spaceMemberships: yield* shared.readSpaceMembershipsForBot(owner, bot.id),
                };
              }
              case "update": {
                const reportsTo = change.reportsTo ?? current.reportsTo;
                if (change.reportsTo !== undefined) {
                  const botsMap = yield* shared.readBotsMap(owner);
                  botsMap.set(current.id, { ...current, reportsTo });
                  if (!evaluateOrgChain({ id: current.id, reportsTo }, botsMap).healthy) {
                    return yield* fail("invalidOrgChain");
                  }
                }
                let createdSkillNoteId: SilanWorkObjectId | undefined;
                let skillNoteId =
                  change.skillNoteId !== undefined ? change.skillNoteId : current.skillNoteId;
                if (skillNoteId !== null && change.skillNoteId !== undefined) {
                  const pinned = yield* notes.pinReference(owner, {
                    kind: "note",
                    objectId: skillNoteId,
                  });
                  if (pinned === undefined) return yield* fail("noteNotFound");
                }
                if (change.ensureSkillNote && skillNoteId === null) {
                  createdSkillNoteId = yield* prompts.createLinkedNote(
                    owner,
                    `${input.commandId}:${current.id}:skill`,
                    `${change.name ?? current.name} · 专长与笔记`,
                    change.instructions ?? current.instructions,
                  );
                  skillNoteId = createdSkillNoteId;
                }
                const nextRunner = change.defaultRunner ?? current.defaultRunner;
                const updatedBase: SilanBot = {
                  ...current,
                  revision: nextRevision(current.revision),
                  name: change.name ?? current.name,
                  avatar: change.avatar ?? current.avatar,
                  summary: change.summary ?? current.summary,
                  instructions: change.instructions ?? current.instructions,
                  defaultRunner: nextRunner,
                  budgetPolicy: change.budgetPolicy ?? current.budgetPolicy,
                  reportsTo,
                  skillNoteId,
                  pinnedAt:
                    change.pinned === undefined
                      ? current.pinnedAt
                      : change.pinned
                        ? (current.pinnedAt ?? now)
                        : null,
                  updatedAt: now,
                };
                const directConversationId =
                  updatedBase.lifecycle === "active" &&
                  nextRunner.kind === "silanModel" &&
                  !updatedBase.directConversationId
                    ? yield* shared.ensureDirectConversationInTx(owner, updatedBase, now)
                    : updatedBase.directConversationId;
                const bot: SilanBot =
                  directConversationId === undefined
                    ? updatedBase
                    : { ...updatedBase, directConversationId };
                yield* shared.writeBotRow(bot, consecutiveFailures);
                const defaultRunnerChanged =
                  change.defaultRunner !== undefined &&
                  !silanBotRunnerEqual(change.defaultRunner, current.defaultRunner);
                if (defaultRunnerChanged) {
                  const idleRows = yield* sql<{
                    readonly threadId: ThreadId;
                    readonly groupId: SilanBotGroupId | null;
                    readonly conversationId: SilanConversationId | null;
                    readonly json: string;
                  }>`
                  SELECT thread_id AS threadId, group_id AS groupId,
                    conversation_id AS conversationId, assignment_json AS json
                  FROM silan_bot_threads
                  WHERE environment_id = ${owner.environmentId}
                    AND owner_scope = ${owner.ownerScope}
                    AND bot_id = ${bot.id}
                    AND work_id IS NULL
                    AND status NOT IN ('starting', 'running', 'needsYou')
                `;
                  for (const row of idleRows) {
                    const effectiveRunner = yield* shared.resolveScopedBotRunner(owner, bot, {
                      groupId: row.groupId,
                      conversationId: row.conversationId,
                    });
                    const existingAssignment = decodeAssignment(row.json);
                    if (
                      existingAssignment.runner !== undefined &&
                      silanBotRunnerEqual(existingAssignment.runner, effectiveRunner)
                    ) {
                      continue;
                    }
                    const updatedAssignment: SilanBotThreadAssignment = {
                      ...existingAssignment,
                      runner: effectiveRunner,
                      updatedAt: now,
                    };
                    yield* sql`
                    UPDATE silan_bot_threads
                    SET assignment_json = ${encodeAssignment(updatedAssignment)}, updated_at = ${now}
                    WHERE environment_id = ${owner.environmentId}
                      AND owner_scope = ${owner.ownerScope}
                      AND thread_id = ${row.threadId}
                  `;
                    if (effectiveRunner.kind === "codingCli") {
                      switchedIdleThreads.push({ threadId: row.threadId, runner: effectiveRunner });
                    }
                  }
                }
                return {
                  bot,
                  memberships: yield* shared.readMembershipsForBot(owner, bot.id),
                  spaceMemberships: yield* shared.readSpaceMembershipsForBot(owner, bot.id),
                  ...(createdSkillNoteId === undefined ? {} : { createdSkillNoteId }),
                };
              }
              case "keepTemporary": {
                if (current.lifecycle === "archived") return yield* fail("invalidTransition");
                if (change.categoryId) {
                  const cats = yield* shared.readCategories(owner);
                  if (!cats.some((cat) => cat.id === change.categoryId)) {
                    return yield* fail("categoryNotFound");
                  }
                }
                const bot: SilanBot = {
                  ...current,
                  revision: nextRevision(current.revision),
                  name: change.name ?? current.name,
                  summary: change.summary ?? current.summary,
                  tenancy: "permanent",
                  spaceId: null,
                  leaveAt: null,
                  categoryId:
                    change.categoryId !== undefined ? change.categoryId : current.categoryId,
                  updatedAt: now,
                };
                yield* shared.writeBotRow(bot, consecutiveFailures);
                return {
                  bot,
                  memberships: yield* shared.readMembershipsForBot(owner, bot.id),
                  spaceMemberships: yield* shared.readSpaceMembershipsForBot(owner, bot.id),
                };
              }
              case "pause": {
                if (current.lifecycle !== "active" && current.lifecycle !== "paused") {
                  return yield* fail("invalidTransition");
                }
                const hold: SilanBotHold = {
                  reason: "manual",
                  at: now,
                  ...(change.detail === undefined ? {} : { detail: change.detail }),
                };
                const holds = [
                  ...current.holds.filter((existing) => existing.reason !== "manual"),
                  hold,
                ].slice(-8);
                const bot: SilanBot = {
                  ...current,
                  revision: nextRevision(current.revision),
                  lifecycle: "paused",
                  holds,
                  updatedAt: now,
                };
                yield* shared.writeBotRow(bot, consecutiveFailures);
                return {
                  bot,
                  memberships: yield* shared.readMembershipsForBot(owner, bot.id),
                  spaceMemberships: yield* shared.readSpaceMembershipsForBot(owner, bot.id),
                };
              }
              case "resume": {
                if (current.lifecycle !== "paused") return yield* fail("invalidTransition");
                const bot: SilanBot = {
                  ...current,
                  revision: nextRevision(current.revision),
                  lifecycle: "active",
                  holds: [],
                  updatedAt: now,
                };
                yield* shared.writeBotRow(bot, 0);
                return {
                  bot,
                  memberships: yield* shared.readMembershipsForBot(owner, bot.id),
                  spaceMemberships: yield* shared.readSpaceMembershipsForBot(owner, bot.id),
                };
              }
              case "archive": {
                const bot: SilanBot = {
                  ...current,
                  revision: nextRevision(current.revision),
                  lifecycle: "archived",
                  updatedAt: now,
                };
                yield* shared.writeBotRow(bot, consecutiveFailures);
                yield* sql`
                DELETE FROM silan_bot_runner_overrides
                WHERE environment_id = ${owner.environmentId}
                  AND owner_scope = ${owner.ownerScope}
                  AND bot_id = ${current.id}
              `;
                return {
                  bot,
                  memberships: yield* shared.readMembershipsForBot(owner, bot.id),
                  spaceMemberships: yield* shared.readSpaceMembershipsForBot(owner, bot.id),
                };
              }
              case "unarchive": {
                // A rejected proposal is also stored archived; it must never become active.
                if (current.lifecycle !== "archived" || current.proposal?.decision === "rejected") {
                  return yield* fail("invalidTransition");
                }
                // Archiving drops silan_bot_runner_overrides rows; unarchive does not recreate them.
                const bot: SilanBot = {
                  ...current,
                  revision: nextRevision(current.revision),
                  lifecycle: "active",
                  leaveAt: null,
                  holds: [],
                  updatedAt: now,
                };
                yield* shared.writeBotRow(bot, 0);
                return {
                  bot,
                  memberships: yield* shared.readMembershipsForBot(owner, bot.id),
                  spaceMemberships: yield* shared.readSpaceMembershipsForBot(owner, bot.id),
                };
              }
              case "reorder": {
                if (change.categoryId !== null) {
                  const cats = yield* shared.readCategories(owner);
                  if (!cats.some((cat) => cat.id === change.categoryId)) {
                    return yield* fail("categoryNotFound");
                  }
                }
                const bot: SilanBot = {
                  ...current,
                  revision: nextRevision(current.revision),
                  categoryId: current.tenancy === "temporary" ? null : change.categoryId,
                  sortOrder: change.sortOrder,
                  pinnedAt:
                    change.pinned === undefined
                      ? current.pinnedAt
                      : change.pinned
                        ? (current.pinnedAt ?? now)
                        : null,
                  updatedAt: now,
                };
                yield* shared.writeBotRow(bot, consecutiveFailures);
                return {
                  bot,
                  memberships: yield* shared.readMembershipsForBot(owner, bot.id),
                  spaceMemberships: yield* shared.readSpaceMembershipsForBot(owner, bot.id),
                };
              }
              case "ensureDirectConversation": {
                if (
                  current.lifecycle === "archived" ||
                  current.defaultRunner.kind !== "silanModel"
                ) {
                  return yield* fail("invalidTransition");
                }
                const directConversationId = yield* shared.ensureDirectConversationInTx(
                  owner,
                  current,
                  now,
                );
                const bot: SilanBot =
                  current.directConversationId === directConversationId
                    ? current
                    : {
                        ...current,
                        revision: nextRevision(current.revision),
                        directConversationId,
                        updatedAt: now,
                      };
                if (bot !== current) {
                  yield* shared.writeBotRow(bot, consecutiveFailures);
                }
                return {
                  bot,
                  memberships: yield* shared.readMembershipsForBot(owner, bot.id),
                  spaceMemberships: yield* shared.readSpaceMembershipsForBot(owner, bot.id),
                };
              }
            }
          },
        ),
      });
      if (!committed.replayed) {
        if (execution?.available.orchestration && switchedIdleThreads.length > 0) {
          for (const { threadId, runner } of switchedIdleThreads) {
            yield* execution
              .dispatch({
                type: "thread.model-selection.set",
                commandId: CommandId.make(
                  `silan-bot:default-runner:${input.commandId}:${threadId}`,
                ),
                threadId,
                modelSelection: {
                  instanceId: runner.instanceId,
                  model: runner.model,
                },
              })
              .pipe(Effect.ignore);
          }
        }
        yield* notify({
          type: "botsChanged",
          environmentId: committed.result.receipt.environmentId,
          ownerScope: committed.result.receipt.targetScope,
          sequence: committed.sequence,
          botIds: [committed.result.bot.id],
        });
      }
      return committed.result;
    },
    Effect.catchTags({ SqlError: sqlFailed }),
  );

  const mutateCategory = Effect.fn("SilanBotService.mutateCategory")(
    function* (authorize: Authorize, input: SilanMutateBotCategoryInput, notify: PublishBotEvent) {
      const committed = yield* store.commitBotCommand({
        authorize,
        operation: "mutateBotCategory",
        commandId: input.commandId,
        fingerprint: [stableStringify(input.change)],
        codec: mutateCategoryReceiptCodec,
        revisionOf: ({ categories }) => categories[0]?.revision ?? SilanRevision.make(1),
        mutate: Effect.fn("SilanBotService.mutateCategory.apply")(function* (owner, now) {
          yield* shared.ensureScopeState(owner, now);
          const { change } = input;
          if (change.action === "create") {
            const id =
              change.categoryId ??
              SilanBotCategoryId.make(
                `cat_${(yield* random.uuidV4()).replaceAll("-", "").slice(0, 16)}`,
              );
            const existing = yield* shared.readCategories(owner);
            if (existing.some((cat) => cat.id === id)) return yield* fail("invalidTransition");
            const sortOrder = change.sortOrder ?? (existing.at(-1)?.sortOrder ?? 0) + 100;
            yield* sql`
                INSERT INTO silan_bot_categories (
                  environment_id, owner_scope, category_id, revision, name, sort_order, collapsed,
                  created_at, updated_at
                ) VALUES (
                  ${owner.environmentId}, ${owner.ownerScope}, ${id}, 1, ${change.name},
                  ${sortOrder}, 0, ${now}, ${now}
                )
              `;
            return { categories: yield* shared.readCategories(owner) };
          }
          const existing = (yield* shared.readCategories(owner)).find(
            (cat) => cat.id === change.categoryId,
          );
          if (!existing) return yield* fail("categoryNotFound");
          if (existing.revision !== change.expectedRevision) {
            return yield* fail("revisionConflict");
          }
          const rev = nextRevision(existing.revision);
          switch (change.action) {
            case "rename":
              yield* sql`
                  UPDATE silan_bot_categories
                  SET revision = ${rev}, name = ${change.name}, updated_at = ${now}
                  WHERE environment_id = ${owner.environmentId}
                    AND owner_scope = ${owner.ownerScope}
                    AND category_id = ${change.categoryId}
                `;
              break;
            case "reorder":
              yield* sql`
                  UPDATE silan_bot_categories
                  SET revision = ${rev}, sort_order = ${change.sortOrder}, updated_at = ${now}
                  WHERE environment_id = ${owner.environmentId}
                    AND owner_scope = ${owner.ownerScope}
                    AND category_id = ${change.categoryId}
                `;
              break;
            case "setCollapsed":
              yield* sql`
                  UPDATE silan_bot_categories
                  SET revision = ${rev}, collapsed = ${change.collapsed ? 1 : 0}, updated_at = ${now}
                  WHERE environment_id = ${owner.environmentId}
                    AND owner_scope = ${owner.ownerScope}
                    AND category_id = ${change.categoryId}
                `;
              break;
            case "delete": {
              const affectedBots = yield* sql<{
                readonly json: string;
                readonly consecutiveFailures: number;
              }>`
                  SELECT bot_json AS json, consecutive_failures AS consecutiveFailures
                  FROM silan_bots
                  WHERE environment_id = ${owner.environmentId}
                    AND owner_scope = ${owner.ownerScope}
                    AND category_id = ${change.categoryId}
                `;
              for (const row of affectedBots) {
                const bot = decodeBot(row.json);
                yield* shared.writeBotRow(
                  {
                    ...bot,
                    categoryId: null,
                    revision: nextRevision(bot.revision),
                    updatedAt: now,
                  },
                  row.consecutiveFailures,
                );
              }
              yield* sql`
                  DELETE FROM silan_bot_categories
                  WHERE environment_id = ${owner.environmentId}
                    AND owner_scope = ${owner.ownerScope}
                    AND category_id = ${change.categoryId}
                `;
              break;
            }
          }
          return { categories: yield* shared.readCategories(owner) };
        }),
      });
      if (!committed.replayed) {
        yield* notify({
          type: "botsChanged",
          environmentId: committed.result.receipt.environmentId,
          ownerScope: committed.result.receipt.targetScope,
          sequence: committed.sequence,
        });
      }
      return committed.result;
    },
    Effect.catchTags({ SqlError: sqlFailed }),
  );

  return {
    mutateBot,
    mutateCategory,
    setBotRunnerOverride,
  };
}

export type SilanBotRegistry = ReturnType<typeof makeBotRegistry>;
