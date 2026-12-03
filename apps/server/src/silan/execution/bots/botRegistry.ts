import { CommandId, type ThreadId } from "@t3tools/contracts";
import {
  SILAN_BOT_DEFAULT_MAX_FAILURES,
  SilanBotCategoryId,
  SilanBotId,
  SilanMutateBotCategoryResult,
  SilanSetBotRunnerOverrideResult,
  type SilanBot,
  type SilanBotError,
  type SilanBotGroupId,
  type SilanBotHold,
  type SilanBotProjectMembership,
  type SilanBotRunner,
  type SilanBotRunnerOverride,
  type SilanBotSpaceMembership,
  type SilanBotThreadAssignment,
  type SilanMutateBotCategoryInput,
  type SilanMutateBotInput,
  type SilanSetBotRunnerOverrideInput,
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
import {
  decodeAssignment,
  decodeBot,
  decodeGroup,
  encodeAssignment,
  fail,
  mutateBotReceiptCodec,
  nextRevision,
  sqlFailed,
  type Authorize,
  type PublishBotEvent,
  type SilanBotDeps,
  type SilanBotShared,
} from "./botShared.ts";

const mutateCategoryReceiptCodec = Schema.fromJsonString(SilanMutateBotCategoryResult);
const setRunnerOverrideReceiptCodec = Schema.fromJsonString(SilanSetBotRunnerOverrideResult);

export function makeBotRegistry(
  deps: SilanBotDeps,
  shared: SilanBotShared,
  prompts: SilanBotPrompts,
) {
  const { store, notes, sql, random, lock, execution } = deps;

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
          const picked = yield* shared.selectDefaultBotRunner();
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
            (change.defaultRunner.instanceId !== currentRow.bot.defaultRunner.instanceId ||
              change.defaultRunner.model !== currentRow.bot.defaultRunner.model)
          ) {
            yield* shared.validateReadyRunner(change.defaultRunner);
          }
        }
        return { runner: undefined };
      });

      const switchedIdleThreads: Array<{
        readonly threadId: ThreadId;
        readonly runner: SilanBotRunner;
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
                  `${change.name} · 技能与笔记`,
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
              const bot: SilanBot = {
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
                    `${name} · 技能与笔记`,
                    instructions || summary,
                  );
                  skillNoteId = createdSkillNoteId;
                }
                const bot: SilanBot = {
                  ...current,
                  revision: nextRevision(current.revision),
                  name,
                  avatar: change.avatar ?? current.avatar,
                  summary,
                  instructions,
                  defaultRunner: change.defaultRunner ?? current.defaultRunner,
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
                    `${change.name ?? current.name} · 技能与笔记`,
                    change.instructions ?? current.instructions,
                  );
                  skillNoteId = createdSkillNoteId;
                }
                const bot: SilanBot = {
                  ...current,
                  revision: nextRevision(current.revision),
                  name: change.name ?? current.name,
                  avatar: change.avatar ?? current.avatar,
                  summary: change.summary ?? current.summary,
                  instructions: change.instructions ?? current.instructions,
                  defaultRunner: change.defaultRunner ?? current.defaultRunner,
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
                yield* shared.writeBotRow(bot, consecutiveFailures);
                const defaultRunnerChanged =
                  change.defaultRunner !== undefined &&
                  (change.defaultRunner.instanceId !== current.defaultRunner.instanceId ||
                    change.defaultRunner.model !== current.defaultRunner.model);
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
                      existingAssignment.runner?.instanceId === effectiveRunner.instanceId &&
                      existingAssignment.runner?.model === effectiveRunner.model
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
                    switchedIdleThreads.push({ threadId: row.threadId, runner: effectiveRunner });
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

  const setBotRunnerOverride = Effect.fn("SilanBotService.setBotRunnerOverride")(
    function* (
      authorize: Authorize,
      input: SilanSetBotRunnerOverrideInput,
      notify: PublishBotEvent,
    ) {
      type PreparedOverride = {
        readonly groupConversationId: SilanConversationId | null;
      };
      const prepare = Effect.gen(function* (): Effect.fn.Return<
        PreparedOverride,
        SilanBotError | SilanAccessDeniedError
      > {
        const owner = yield* authorize;
        const botRow = yield* shared
          .readBotRow(owner, input.botId)
          .pipe(Effect.catchTags({ SqlError: sqlFailed }));
        if (!botRow) return yield* fail("notFound");

        let groupConversationId: SilanConversationId | null = null;
        if (input.scope.kind === "group") {
          const [groupRow] = yield* sql<{ readonly json: string }>`
            SELECT group_json AS json FROM silan_bot_groups
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND group_id = ${input.scope.groupId}
              AND lifecycle = 'active'
            LIMIT 1
          `.pipe(Effect.catchTags({ SqlError: sqlFailed }));
          if (!groupRow) return yield* fail("groupNotFound");
          groupConversationId = decodeGroup(groupRow.json).conversationId;
        } else {
          const [convRow] = yield* sql<{ readonly conversationId: string }>`
            SELECT conversation_id AS conversationId FROM silan_conversations
            WHERE environment_id = ${owner.environmentId}
              AND owner_scope = ${owner.ownerScope}
              AND conversation_id = ${input.scope.conversationId}
              AND lifecycle = 'active'
            LIMIT 1
          `.pipe(Effect.catchTags({ SqlError: sqlFailed }));
          if (!convRow) return yield* fail("notFound");
        }

        if (input.runner !== null) {
          yield* shared.validateReadyRunner(input.runner);
        }
        return { groupConversationId };
      });

      const committed = yield* store.commitBotCommand({
        authorize,
        operation: "setBotRunnerOverride",
        commandId: input.commandId,
        fingerprint: [input.scope, input.botId, input.runner ?? null],
        codec: setRunnerOverrideReceiptCodec,
        revisionOf: () => SilanRevision.make(1),
        prepare,
        mutate: Effect.fn("SilanBotService.setBotRunnerOverride.apply")(
          function* (owner, now, preparedEffect) {
            const prepared = yield* preparedEffect;
            if (!prepared) return yield* fail("failed");
            yield* shared.ensureScopeState(owner, now);

            const botRow = yield* shared.readBotRow(owner, input.botId);
            if (!botRow) return yield* fail("notFound");
            const { bot } = botRow;

            const scopeKind = input.scope.kind;
            const scopeId =
              input.scope.kind === "group" ? input.scope.groupId : input.scope.conversationId;

            let override: SilanBotRunnerOverride | null = null;
            if (input.runner !== null) {
              yield* sql`
                INSERT INTO silan_bot_runner_overrides (
                  environment_id, owner_scope, scope_kind, scope_id, bot_id, instance_id, model, updated_at
                ) VALUES (
                  ${owner.environmentId}, ${owner.ownerScope}, ${scopeKind}, ${scopeId},
                  ${input.botId}, ${input.runner.instanceId}, ${input.runner.model}, ${now}
                )
                ON CONFLICT (environment_id, owner_scope, scope_kind, scope_id, bot_id) DO UPDATE SET
                  instance_id = excluded.instance_id,
                  model = excluded.model,
                  updated_at = excluded.updated_at
              `;
              override = {
                scope: input.scope,
                botId: input.botId,
                runner: input.runner,
                updatedAt: now,
              };
            } else {
              yield* sql`
                DELETE FROM silan_bot_runner_overrides
                WHERE environment_id = ${owner.environmentId}
                  AND owner_scope = ${owner.ownerScope}
                  AND scope_kind = ${scopeKind}
                  AND scope_id = ${scopeId}
                  AND bot_id = ${input.botId}
              `;
            }

            const effectiveRunner = yield* shared.resolveScopedBotRunner(owner, bot, {
              groupId: input.scope.kind === "group" ? input.scope.groupId : null,
              conversationId:
                input.scope.kind === "conversation"
                  ? input.scope.conversationId
                  : prepared.groupConversationId,
            });

            // Switch idle existing Bot threads in this scope on their existing worktree; never interrupt live runs.
            const idleRows =
              input.scope.kind === "group"
                ? yield* sql<{ readonly threadId: ThreadId; readonly json: string }>`
                    SELECT thread_id AS threadId, assignment_json AS json FROM silan_bot_threads
                    WHERE environment_id = ${owner.environmentId}
                      AND owner_scope = ${owner.ownerScope}
                      AND bot_id = ${input.botId}
                      AND group_id = ${input.scope.groupId}
                      AND work_id IS NULL
                      AND status NOT IN ('starting', 'running', 'needsYou')
                  `
                : yield* sql<{ readonly threadId: ThreadId; readonly json: string }>`
                    SELECT thread_id AS threadId, assignment_json AS json FROM silan_bot_threads
                    WHERE environment_id = ${owner.environmentId}
                      AND owner_scope = ${owner.ownerScope}
                      AND bot_id = ${input.botId}
                      AND conversation_id = ${input.scope.conversationId}
                      AND group_id IS NULL
                      AND work_id IS NULL
                      AND status NOT IN ('starting', 'running', 'needsYou')
                  `;

            const affectedThreadIds: ThreadId[] = [];
            for (const row of idleRows) {
              const updatedAssignment: SilanBotThreadAssignment = {
                ...decodeAssignment(row.json),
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
              affectedThreadIds.push(row.threadId);
            }

            return {
              override,
              effectiveRunner,
              affectedThreadIds,
            };
          },
        ),
      });

      if (!committed.replayed) {
        if (execution?.available.orchestration && committed.result.affectedThreadIds.length > 0) {
          for (const threadId of committed.result.affectedThreadIds) {
            yield* execution
              .dispatch({
                type: "thread.model-selection.set",
                commandId: CommandId.make(`silan-bot:runner:${input.commandId}:${threadId}`),
                threadId,
                modelSelection: {
                  instanceId: committed.result.effectiveRunner.instanceId,
                  model: committed.result.effectiveRunner.model,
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
          botIds: [input.botId],
        });
      }
      return committed.result;
    },
    (effect, _authorize, input) =>
      lock.withLock(
        `runner:${input.botId}`,
        Effect.uninterruptible(effect.pipe(Effect.catchTags({ SqlError: sqlFailed }))),
      ),
  );

  return {
    mutateBot,
    mutateCategory,
    setBotRunnerOverride,
  };
}

export type SilanBotRegistry = ReturnType<typeof makeBotRegistry>;
