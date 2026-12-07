import {
  formatSilanRunnerName,
  isSilanBotChildThreadConsumed,
  type SilanNowThreadInput,
} from "@t3tools/client-runtime/state/silan";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import type { ProjectId, ThreadId } from "@t3tools/contracts";
import type {
  SilanBotDecision,
  SilanBotGroup,
  SilanBotGroupId,
  SilanBotId,
  SilanBotRosterEntry,
  SilanBotThreadAssignment,
} from "@t3tools/contracts/silan/bots";
import type { SilanCredentialRequestRecord } from "@t3tools/contracts/silan/credentials";
import type {
  SilanConversation,
  SilanConversationId,
  SilanSpaceId,
} from "@t3tools/contracts/silan/domain";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import type { SilanWork, SilanWorkId } from "@t3tools/contracts/silan/work";

import type {
  SilanInboxCard,
  SilanInboxCardButton,
  SilanInboxCategory,
  SilanInboxSourceLink,
  SilanInboxSpaceBadge,
} from "./silanInbox.types";
import {
  resolveInboxDecisionFallbackLink,
  resolveInboxThreadSilanDestination,
} from "./silanInboxTargets.logic";

export interface InboxProjectionLookup {
  readonly nowMs: number;
  readonly nowIso: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly botsById: ReadonlyMap<SilanBotId, SilanBotRosterEntry>;
  readonly assignmentsByThreadId: ReadonlyMap<ThreadId, SilanBotThreadAssignment>;
  readonly groupsById: ReadonlyMap<SilanBotGroupId, SilanBotGroup>;
  readonly conversationsById: ReadonlyMap<
    SilanConversationId,
    Pick<SilanConversation, "id" | "title" | "spaceId">
  >;
  readonly worksById: ReadonlyMap<SilanWorkId, SilanWork>;
  readonly notes: ReadonlyArray<Pick<SilanNotePage, "id" | "title" | "spaceId">>;
  readonly resolveSpaceBadge: (
    candidates: {
      readonly spaceId?: SilanSpaceId | null | undefined;
      readonly projectId?: ProjectId | null | undefined;
      readonly conversationId?: SilanConversationId | null | undefined;
    },
    sealState: "idle" | "work" | "wait",
  ) => SilanInboxSpaceBadge | null;
}

export function parseMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function splitPromptAndDetail(
  prompt: string,
  explicitReason: string | null | undefined,
): {
  readonly title: string;
  readonly detail: string | null;
  readonly extractedFiles: ReadonlyArray<string>;
  readonly extractedChoices: ReadonlyArray<string>;
} {
  const lines = prompt
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const title = lines[0] ?? prompt.trim();
  const bodyLines: string[] = [];
  const files: string[] = [];
  let choices: string[] = [];

  for (const line of lines.slice(1)) {
    const filesMatch = /^\[(?:files|文件):\s*(.+)\]$/iu.exec(line);
    if (filesMatch?.[1]) {
      for (const token of filesMatch[1].split(/[,，]/u)) {
        const clean = token.trim();
        if (clean.length > 0 && !files.includes(clean)) files.push(clean);
      }
      continue;
    }
    const choicesMatch = /^\[(?:choices|选项):\s*(.+)\]$/iu.exec(line);
    if (choicesMatch?.[1]) {
      choices = choicesMatch[1]
        .split(/\s*\|\s*/u)
        .map((item) => item.trim())
        .filter((item) => item.length > 0)
        .slice(0, 2);
      continue;
    }
    bodyLines.push(line);
  }

  if (files.length === 0) {
    const fullText = `${prompt}\n${explicitReason ?? ""}`;
    for (const match of fullText.matchAll(/`([^`\s]+\.[a-z0-9]{1,8})`/giu)) {
      const candidate = match[1]?.trim();
      if (candidate && !files.includes(candidate)) files.push(candidate);
    }
  }

  if (choices.length === 0) {
    const zhOrMatch =
      /(?:先适配|先做|用|选)\s*([A-Za-z0-9_.-]{2,24})\s*还是\s*([A-Za-z0-9_.-]{2,24})/u.exec(title);
    if (zhOrMatch?.[1] && zhOrMatch[2]) {
      choices = [`先做 ${zhOrMatch[2]}`, `先做 ${zhOrMatch[1]}`];
    } else {
      const enOrMatch = /\badapt\s+([A-Za-z0-9_.-]{2,24})\s+or\s+([A-Za-z0-9_.-]{2,24})\b/iu.exec(
        title,
      );
      if (enOrMatch?.[1] && enOrMatch[2]) {
        choices = [enOrMatch[2], enOrMatch[1]];
      }
    }
  }

  const combinedDetail =
    explicitReason && explicitReason.trim().length > 0
      ? bodyLines.length > 0
        ? `${explicitReason.trim()} ${bodyLines.join(" ")}`
        : explicitReason.trim()
      : bodyLines.length > 0
        ? bodyLines.join(" ")
        : null;

  return {
    title,
    detail: combinedDetail,
    extractedFiles: files.slice(0, 6),
    extractedChoices: choices,
  };
}

export function findReferencedNote(
  text: string,
  notes: ReadonlyArray<Pick<SilanNotePage, "id" | "title" | "spaceId">>,
  preferredSpaceId: SilanSpaceId | null,
): Pick<SilanNotePage, "id" | "title" | "spaceId"> | null {
  for (const match of text.matchAll(/《([^》]{1,120})》/gu)) {
    const mentioned = match[1]?.trim();
    if (!mentioned) continue;
    const exactInSpace = preferredSpaceId
      ? notes.find((note) => note.spaceId === preferredSpaceId && note.title === mentioned)
      : undefined;
    if (exactInSpace) return exactInSpace;
    const exactAny = notes.find((note) => note.title === mentioned);
    if (exactAny) return exactAny;
  }
  return null;
}

export function looksLikeDeletePrompt(text: string): boolean {
  return /删掉|删除|\bdelete\b|\bremove\b/iu.test(text);
}

export function extractDiffSummaryFromText(text: string | null | undefined): {
  readonly cleanText: string | null;
  readonly diffSummary: string | undefined;
} {
  if (!text) return { cleanText: null, diffSummary: undefined };
  const match = /\[diff:\s*([+−-]\d+(?:\s+[+−-]\d+)?)\]/iu.exec(text);
  if (!match?.[1]) {
    return { cleanText: text.trim() || null, diffSummary: undefined };
  }
  const clean = text.replace(match[0], "").trim();
  return {
    cleanText: clean.length > 0 ? clean : null,
    diffSummary: match[1].replace(/-/gu, "−"),
  };
}

export function projectCredentialRequestCards(
  requests: ReadonlyArray<SilanCredentialRequestRecord>,
  lookup: InboxProjectionLookup,
  coveredWorkIds: Set<SilanWorkId>,
  coveredThreadIds: Set<ThreadId>,
): ReadonlyArray<SilanInboxCard> {
  const cards: SilanInboxCard[] = [];
  for (const request of requests) {
    if (request.status !== "pending") continue;
    if (request.expiresAt !== null && parseMs(request.expiresAt) <= lookup.nowMs) continue;

    const botOrigin = request.origin?.kind === "botThread" ? request.origin : null;
    if (botOrigin?.workId) coveredWorkIds.add(botOrigin.workId);
    if (botOrigin?.threadId) coveredThreadIds.add(botOrigin.threadId);

    const bot = botOrigin?.botId ? lookup.botsById.get(botOrigin.botId) : undefined;
    const linkedWork = botOrigin?.workId ? lookup.worksById.get(botOrigin.workId) : undefined;
    const conversationId = request.conversationId ?? linkedWork?.conversationId ?? null;
    const convTitle = conversationId ? lookup.conversationsById.get(conversationId)?.title : null;
    const spaceBadge = lookup.resolveSpaceBadge(
      {
        spaceId: request.spaceId ?? linkedWork?.spaceId ?? bot?.spaceId ?? null,
        projectId: linkedWork?.projectId ?? null,
        conversationId,
      },
      "wait",
    );

    const sourceLink: SilanInboxSourceLink | null =
      conversationId && convTitle
        ? {
            kind: "conversation",
            conversationId,
            title: convTitle,
            relation: "inTopic",
          }
        : bot
          ? { kind: "bot", botId: bot.id, title: bot.name }
          : spaceBadge
            ? { kind: "space", spaceId: spaceBadge.spaceId, title: spaceBadge.title }
            : null;

    cards.push({
      key: `credential-request:${request.id}`,
      category: "credential",
      urgent: true,
      recordedAt: request.createdAt,
      recordedAtMs: parseMs(request.createdAt),
      actor: bot
        ? {
            kind: "bot",
            botId: bot.id,
            name: bot.name,
            avatarSeed: bot.avatar.seed,
            ringState: "needsYou",
          }
        : { kind: "silan" },
      space: spaceBadge,
      headerRightMeta: { kind: "timestamp", iso: request.createdAt },
      title: request.label,
      description: request.reason || null,
      credentialRequest: request,
      fileChips: [],
      sourceLink,
      actions: [],
    });
  }
  return cards;
}

export function projectBotDecisionCards(
  botDecisions: ReadonlyArray<SilanBotDecision>,
  lookup: InboxProjectionLookup,
  coveredWorkIds: Set<SilanWorkId>,
  coveredThreadIds: Set<ThreadId>,
): ReadonlyArray<SilanInboxCard> {
  const cards: SilanInboxCard[] = [];
  for (const decision of botDecisions) {
    if (decision.verdict !== "pendingUser") continue;
    if (decision.workId !== null) coveredWorkIds.add(decision.workId);
    coveredThreadIds.add(decision.threadId);

    const bot = lookup.botsById.get(decision.botId);
    const linkedWork = decision.workId === null ? undefined : lookup.worksById.get(decision.workId);
    const assignment = lookup.assignmentsByThreadId.get(decision.threadId);
    const conversationId = linkedWork?.conversationId ?? assignment?.conversationId ?? null;
    const spaceBadge = lookup.resolveSpaceBadge(
      {
        spaceId: linkedWork?.spaceId ?? assignment?.spaceId ?? bot?.spaceId ?? null,
        projectId: decision.projectId ?? assignment?.projectId ?? linkedWork?.projectId ?? null,
        conversationId,
      },
      "wait",
    );

    const parsed = splitPromptAndDetail(decision.prompt, decision.reason);
    const isAsk = decision.kind === "clarification";
    const referencedNote = findReferencedNote(
      `${decision.prompt}\n${decision.reason ?? ""}`,
      lookup.notes,
      spaceBadge?.spaceId ?? null,
    );

    const sourceLink: SilanInboxSourceLink | null =
      isAsk && referencedNote
        ? {
            kind: "note",
            pageId: referencedNote.id,
            title: referencedNote.title,
            style: "compareNote",
          }
        : conversationId && lookup.conversationsById.get(conversationId)?.title
          ? {
              kind: "conversation",
              conversationId,
              title: lookup.conversationsById.get(conversationId)!.title!,
              relation: "inTopic",
            }
          : assignment?.groupId && lookup.groupsById.get(assignment.groupId)
            ? {
                kind: "group",
                groupId: assignment.groupId,
                title: lookup.groupsById.get(assignment.groupId)!.title,
              }
            : resolveInboxDecisionFallbackLink({ bot, spaceBadge });

    const actions: ReadonlyArray<SilanInboxCardButton> = isAsk
      ? parsed.extractedChoices.length === 2
        ? [
            {
              id: "choice-secondary",
              tone: "secondary",
              labelKind: "customChoice",
              customLabel: parsed.extractedChoices[0],
              mutation: {
                kind: "botDecision",
                decisionId: decision.id,
                decision: "approve",
                reason: parsed.extractedChoices[0],
              },
            },
            {
              id: "choice-primary",
              tone: "primary",
              labelKind: "customChoice",
              customLabel: parsed.extractedChoices[1],
              mutation: {
                kind: "botDecision",
                decisionId: decision.id,
                decision: "approve",
                reason: parsed.extractedChoices[1],
              },
            },
          ]
        : [
            {
              id: "deny",
              tone: "secondary",
              labelKind: "deny",
              shortcutHint: "reject",
              mutation: { kind: "botDecision", decisionId: decision.id, decision: "deny" },
            },
            {
              id: "approve",
              tone: "primary",
              labelKind: "confirmContinue",
              shortcutHint: "enter",
              mutation: { kind: "botDecision", decisionId: decision.id, decision: "approve" },
            },
          ]
      : [
          {
            id: "deny",
            tone: "secondary",
            labelKind: "deny",
            shortcutHint: "reject",
            mutation: { kind: "botDecision", decisionId: decision.id, decision: "deny" },
          },
          {
            id: "approve",
            tone: "primary",
            labelKind: looksLikeDeletePrompt(parsed.title) ? "allowDelete" : "allow",
            shortcutHint: "enter",
            mutation: { kind: "botDecision", decisionId: decision.id, decision: "approve" },
          },
        ];

    const workFiles =
      linkedWork?.delegation?.result?.files.map((file) => file.path) ??
      linkedWork?.approval?.boundary?.writes ??
      [];
    const fileChips =
      parsed.extractedFiles.length > 0 ? parsed.extractedFiles : workFiles.slice(0, 6);

    cards.push({
      key: `bot-decision:${decision.id}`,
      category: isAsk ? "ask" : "approve",
      urgent: !isAsk,
      recordedAt: decision.createdAt,
      recordedAtMs: parseMs(decision.createdAt),
      actor: {
        kind: "bot",
        botId: decision.botId,
        name: bot?.name ?? String(decision.botId),
        avatarSeed: bot?.avatar.seed ?? "eng",
        ringState: "needsYou",
      },
      space: spaceBadge,
      headerRightMeta: { kind: "timestamp", iso: decision.createdAt },
      title: parsed.title,
      description: parsed.detail,
      fileChips,
      sourceLink,
      actions,
    });
  }
  return cards;
}

export function projectBotProposalCards(
  bots: ReadonlyArray<SilanBotRosterEntry>,
  lookup: InboxProjectionLookup,
): ReadonlyArray<SilanInboxCard> {
  const cards: SilanInboxCard[] = [];
  for (const bot of bots) {
    if (bot.lifecycle !== "proposed" || bot.proposal === null) continue;
    const firstSpaceSuggestion = bot.proposal.suggestedSpaceMemberships?.[0];
    const firstLegacySuggestion = bot.proposal.suggestedMemberships[0];
    const sourceConvId = bot.proposal.sourceConversationId ?? null;
    const spaceBadge = lookup.resolveSpaceBadge(
      {
        spaceId: firstSpaceSuggestion?.spaceId ?? bot.spaceId ?? null,
        projectId: firstLegacySuggestion?.projectId ?? null,
        conversationId: sourceConvId,
      },
      "idle",
    );

    const sourceTopicTitle = sourceConvId
      ? lookup.conversationsById.get(sourceConvId)?.title
      : null;
    const runner = bot.defaultRunner;
    const runnerId = runner.kind === "codingCli" ? runner.instanceId : "Silan";
    cards.push({
      key: `bot-proposal:${bot.id}`,
      category: "propose",
      urgent: false,
      recordedAt: bot.updatedAt,
      recordedAtMs: parseMs(bot.updatedAt),
      actor: {
        kind: "bot",
        botId: bot.id,
        name: bot.name,
        isDraftProposal: true,
        avatarSeed: bot.avatar.seed,
        ringState: "idle",
      },
      space: spaceBadge,
      headerRightMeta: { kind: "timestamp", iso: bot.updatedAt },
      title: bot.proposal.rationale,
      description: bot.summary,
      proposalMeta: {
        runnerLabel: formatSilanRunnerName(runnerId),
        model: runner.model ?? "Silan",
        targetSpaceTitle: spaceBadge?.title ?? null,
        role: firstSpaceSuggestion?.role ?? firstLegacySuggestion?.role ?? null,
        access: firstSpaceSuggestion?.access ?? firstLegacySuggestion?.access ?? null,
      },
      fileChips: [],
      sourceLink:
        sourceConvId && sourceTopicTitle
          ? {
              kind: "conversation",
              conversationId: sourceConvId,
              title: sourceTopicTitle,
              relation: "fromTopic",
            }
          : null,
      actions: [
        {
          id: "dismiss",
          tone: "mutedText",
          labelKind: "dismissProposal",
          shortcutHint: "reject",
          mutation: {
            kind: "botProposal",
            botId: bot.id,
            expectedRevision: bot.revision,
            accept: false,
          },
        },
        {
          id: "edit",
          tone: "secondary",
          labelKind: "editProposal",
          mutation: { kind: "openProposalEditor", botId: bot.id },
        },
        {
          id: "accept",
          tone: "primary",
          labelKind: "acceptProposal",
          shortcutHint: "enter",
          mutation: {
            kind: "botProposal",
            botId: bot.id,
            expectedRevision: bot.revision,
            accept: true,
          },
        },
      ],
    });
  }
  return cards;
}

export function projectThreadCards(
  threads: ReadonlyArray<SilanNowThreadInput>,
  delegatedUnderParentKeys: ReadonlySet<string> | undefined,
  lookup: InboxProjectionLookup,
  coveredThreadIds: Set<ThreadId>,
): { readonly cards: ReadonlyArray<SilanInboxCard>; readonly completedTodayCount: number } {
  const cards: SilanInboxCard[] = [];
  let completedTodayCount = 0;

  for (const thread of threads) {
    if (thread.deletedAt !== null || thread.archivedAt !== null) continue;
    if (thread.lineage.relationshipToParent === "subagent") continue;
    if (coveredThreadIds.has(thread.id)) continue;
    if (delegatedUnderParentKeys?.has(`${thread.environmentId}:${thread.id}`)) continue;
    if (effectiveSnoozed(thread, { now: lookup.nowIso })) continue;

    const assignment = lookup.assignmentsByThreadId.get(thread.id);
    const bot = assignment ? lookup.botsById.get(assignment.botId) : undefined;
    const title = (assignment?.headline ?? thread.title ?? "").trim();
    if (!title) continue;

    const settled =
      thread.settledOverride === "settled" ||
      (thread.settledOverride !== "active" && thread.settledAt !== null);
    const waitingOnPlan =
      !settled &&
      thread.interactionMode === "plan" &&
      thread.hasActionableProposedPlan &&
      !isThreadWorking(thread);

    if (
      thread.hasPendingApprovals ||
      thread.hasPendingUserInput ||
      thread.pendingSubagentRequest != null ||
      waitingOnPlan
    ) {
      const category: SilanInboxCategory = waitingOnPlan
        ? "accept"
        : thread.hasPendingUserInput
          ? "ask"
          : "approve";
      const recordedAt = thread.pendingUserInputAt ?? thread.latestUserMessageAt ?? lookup.nowIso;
      const spaceBadge = lookup.resolveSpaceBadge(
        {
          spaceId: assignment?.spaceId ?? bot?.spaceId ?? null,
          projectId: assignment?.projectId ?? null,
          conversationId: assignment?.conversationId ?? null,
        },
        category === "accept" ? "idle" : "wait",
      );

      const threadConvId = assignment?.conversationId ?? null;
      const { sourceLink, actions: threadActions } = resolveInboxThreadSilanDestination({
        title,
        conversationId: threadConvId,
        conversationTitle: threadConvId ? lookup.conversationsById.get(threadConvId)?.title : null,
        group: assignment?.groupId ? lookup.groupsById.get(assignment.groupId) : undefined,
        bot,
        spaceBadge,
      });

      cards.push({
        key: `thread:${thread.id}`,
        category,
        urgent: category === "approve",
        recordedAt,
        recordedAtMs: parseMs(recordedAt),
        actor: bot
          ? {
              kind: "bot",
              botId: bot.id,
              name: bot.name,
              avatarSeed: bot.avatar.seed,
              ringState: "needsYou",
            }
          : { kind: "silan" },
        space: spaceBadge,
        headerRightMeta: { kind: "timestamp", iso: recordedAt },
        title,
        description: null,
        fileChips: [],
        sourceLink,
        actions: threadActions,
      });
      continue;
    }

    if (thread.latestRun?.status === "completed" && !isSilanBotChildThreadConsumed(assignment)) {
      const completedAtMs = parseMs(thread.latestRun.completedAt);
      if (completedAtMs >= lookup.startMs && completedAtMs < lookup.endMs) {
        completedTodayCount += 1;
      }
    }
  }

  return { cards, completedTodayCount };
}

export function buildSpaceLookupMaps(spaces: ReadonlyArray<SilanSpaceEntry>) {
  const spacesById = new Map<SilanSpaceId, SilanSpaceEntry>();
  const spaceByProjectId = new Map<ProjectId, SilanSpaceEntry>();
  for (const space of spaces) {
    spacesById.set(space.id, space);
    for (const mount of space.mounts) {
      if (!spaceByProjectId.has(mount.projectId)) {
        spaceByProjectId.set(mount.projectId, space);
      }
    }
  }
  return { spacesById, spaceByProjectId };
}
