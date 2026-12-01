// @effect-diagnostics globalDate:off -- Inbox local today bounds follow the user's device calendar.
import {
  formatSilanRunnerName,
  indexSilanConversationUpdatedAt,
  isSilanBotChildThreadConsumed,
  isSilanWorkResultConsumed,
  type SilanNowThreadInput,
} from "@t3tools/client-runtime/state/silan";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import { EnvironmentId, type ProjectId, type ThreadId } from "@t3tools/contracts";
import type {
  SilanBotAccessLevel,
  SilanBotDecision,
  SilanBotDecisionId,
  SilanBotGroup,
  SilanBotGroupId,
  SilanBotId,
  SilanBotProjectRole,
  SilanBotRosterEntry,
  SilanBotThreadAssignment,
} from "@t3tools/contracts/silan/bots";
import type {
  SilanConversation,
  SilanConversationId,
  SilanMemory,
  SilanRevision,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import type { SilanListUnderstandingResult } from "@t3tools/contracts/silan/protocol";
import type { SilanSpaceEntry } from "@t3tools/contracts/silan/spaces";
import type { SilanWork, SilanWorkId, SilanWorkProgress } from "@t3tools/contracts/silan/work";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { workAskKeyboardAction } from "../chat/thinking/WorkApproval.logic";

const environmentIdFromSearch = Schema.decodeUnknownOption(EnvironmentId);

export interface SilanInboxSearch {
  readonly environmentId?: EnvironmentId;
  readonly space?: string;
}

export function validateSilanInboxSearch(search: Record<string, unknown>): SilanInboxSearch {
  const environmentId = Option.getOrUndefined(environmentIdFromSearch(search.environmentId));
  const space =
    typeof search.space === "string" && search.space.trim().length > 0
      ? search.space.trim()
      : undefined;
  return {
    ...(environmentId === undefined ? {} : { environmentId }),
    ...(space === undefined ? {} : { space }),
  };
}

export type SilanInboxSpaceFilter =
  | { readonly kind: "all" }
  | { readonly kind: "other" }
  | { readonly kind: "space"; readonly spaceId: SilanSpaceId };

export function parseSilanInboxSpaceFilter(raw: string | undefined): SilanInboxSpaceFilter {
  if (!raw || raw === "all") return { kind: "all" };
  if (raw === "other") return { kind: "other" };
  return { kind: "space", spaceId: raw as SilanSpaceId };
}

export type SilanInboxCategory = "approve" | "propose" | "ask" | "accept";

const CATEGORY_URGENCY_RANK: Readonly<Record<SilanInboxCategory, number>> = {
  approve: 0,
  propose: 1,
  ask: 2,
  accept: 3,
};

export type SilanInboxSourceLink =
  | {
      readonly kind: "conversation";
      readonly conversationId: SilanConversationId;
      readonly title: string;
      readonly relation: "inTopic" | "fromTopic";
    }
  | {
      readonly kind: "note";
      readonly pageId: SilanWorkObjectId;
      readonly title: string;
      readonly style: "compareNote" | "openInNotes";
    }
  | {
      readonly kind: "group";
      readonly groupId: SilanBotGroupId;
      readonly title: string;
    }
  | {
      readonly kind: "thread";
      readonly threadId: ThreadId;
      readonly title: string;
    }
  | {
      readonly kind: "workDiff";
      readonly workId: SilanWorkId;
      readonly conversationId: SilanConversationId;
      readonly threadId?: ThreadId | undefined;
      readonly botId?: SilanBotId | undefined;
      readonly avatarSeed?: string | undefined;
      readonly title: string;
      readonly projectId?: ProjectId | undefined;
    };

export type SilanInboxActionMutation =
  | {
      readonly kind: "botDecision";
      readonly decisionId: SilanBotDecisionId;
      readonly decision: "approve" | "deny";
      readonly reason?: string | undefined;
    }
  | {
      readonly kind: "botProposal";
      readonly botId: SilanBotId;
      readonly expectedRevision: SilanRevision;
      readonly accept: boolean;
    }
  | {
      readonly kind: "openProposalEditor";
      readonly botId: SilanBotId;
    }
  | {
      readonly kind: "workDecision";
      readonly action: "approve" | "revoke" | "accept" | "reject";
      readonly conversationId: SilanConversationId;
      readonly workId: SilanWorkId;
      readonly expectedRevision: SilanRevision;
      readonly attempt?: number | undefined;
    }
  | {
      readonly kind: "openThread";
      readonly threadId: ThreadId;
      readonly conversationId?: SilanConversationId | undefined;
    }
  | {
      readonly kind: "openConversation";
      readonly conversationId: SilanConversationId;
    };

export interface SilanInboxCardButton {
  readonly id: string;
  readonly tone: "primary" | "secondary" | "mutedText";
  readonly labelKind:
    | "allow"
    | "allowDelete"
    | "deny"
    | "dismissProposal"
    | "editProposal"
    | "acceptProposal"
    | "customChoice"
    | "confirmContinue"
    | "replyInTopic"
    | "openThread"
    | "keepOnBranch"
    | "acceptMergeMain"
    | "returnForChanges"
    | "acceptKeep";
  readonly customLabel?: string | undefined;
  readonly shortcutHint?: "enter" | "reject" | undefined;
  readonly mutation: SilanInboxActionMutation;
}

export interface SilanInboxSpaceBadge {
  readonly spaceId: SilanSpaceId;
  readonly title: string;
  readonly sealState: "idle" | "work" | "wait";
}

export interface SilanInboxCard {
  readonly key: string;
  readonly category: SilanInboxCategory;
  readonly urgent: boolean;
  readonly recordedAt: string;
  readonly recordedAtMs: number;
  readonly actor:
    | {
        readonly kind: "bot";
        readonly botId: SilanBotId;
        readonly name: string;
        readonly isDraftProposal?: boolean | undefined;
        readonly avatarSeed: string;
        readonly ringState: "idle" | "needsYou" | "working";
      }
    | {
        readonly kind: "silan";
      };
  readonly space: SilanInboxSpaceBadge | null;
  readonly headerRightMeta:
    | { readonly kind: "timestamp"; readonly iso: string }
    | {
        readonly kind: "testSummary";
        readonly passed: number;
        readonly total: number;
        readonly diffSummary?: string | undefined;
      };
  readonly title: string;
  readonly description: string | null;
  readonly branchChip?: string | undefined;
  readonly proposalMeta?:
    | {
        readonly runnerLabel: string;
        readonly model: string;
        readonly targetSpaceTitle: string | null;
        readonly role: SilanBotProjectRole | null;
        readonly access: SilanBotAccessLevel | null;
      }
    | undefined;
  readonly fileChips: ReadonlyArray<string>;
  readonly sourceLink: SilanInboxSourceLink | null;
  readonly actions: ReadonlyArray<SilanInboxCardButton>;
}

export interface SilanInboxSpaceChip {
  readonly id: string;
  readonly filterValue: string;
  readonly kind: "all" | "space" | "other";
  readonly spaceId: SilanSpaceId | null;
  readonly title: string | null;
  readonly count: number;
}

export interface SilanInboxStats {
  readonly totalCount: number;
  readonly urgentApprovalCount: number;
  readonly proposalAndAskCount: number;
  readonly acceptanceCount: number;
}

export interface SilanInboxProjectedView {
  readonly allCards: ReadonlyArray<SilanInboxCard>;
  readonly visibleCards: ReadonlyArray<SilanInboxCard>;
  readonly stats: SilanInboxStats;
  readonly totalUnfilteredCount: number;
  readonly activeSpaceTitle: string | null;
  readonly topUrgentCard: SilanInboxCard | null;
  readonly spaceChips: ReadonlyArray<SilanInboxSpaceChip>;
  readonly completedTodayCount: number;
  readonly candidateGuessCount: number;
}

function parseMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

function localDayBounds(now: Date): { readonly startMs: number; readonly endMs: number } {
  const startMs = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const endMs = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
  return { startMs, endMs };
}

function splitPromptAndDetail(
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

  // Also extract inline backticked file names (`foo.ts`, `path/bar.sql`) when no explicit `[files: ...]` line was given.
  if (files.length === 0) {
    const fullText = `${prompt}\n${explicitReason ?? ""}`;
    for (const match of fullText.matchAll(/`([^`\s]+\.[a-z0-9]{1,8})`/giu)) {
      const candidate = match[1]?.trim();
      if (candidate && !files.includes(candidate)) {
        files.push(candidate);
      }
    }
  }

  // Extract natural binary A/B question choices when not explicitly bracketed (e.g. "要先适配 UC8151D 还是 SSD1680？").
  if (choices.length === 0) {
    const zhOrMatch =
      /(?:先适配|先做|用|选)\s*([A-Za-z0-9_.-]{2,24})\s*还是\s*([A-Za-z0-9_.-]{2,24})/u.exec(title);
    if (zhOrMatch?.[1] && zhOrMatch[2]) {
      // Secondary = second option, Primary = first option (matches prototype: secondary SSD1680, primary UC8151D).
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

function findReferencedNote(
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

function looksLikeDeletePrompt(text: string): boolean {
  return /删掉|删除|\bdelete\b|\bremove\b/iu.test(text);
}

function extractDiffSummaryFromText(text: string | null | undefined): {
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

function matchesSpaceFilter(card: SilanInboxCard, filter: SilanInboxSpaceFilter): boolean {
  if (filter.kind === "all") return true;
  if (filter.kind === "other") return card.space === null;
  return card.space?.spaceId === filter.spaceId;
}

function computeStats(cards: ReadonlyArray<SilanInboxCard>): SilanInboxStats {
  let urgentApprovalCount = 0;
  let proposalAndAskCount = 0;
  let acceptanceCount = 0;
  for (const card of cards) {
    if (card.category === "approve") urgentApprovalCount += 1;
    else if (card.category === "propose" || card.category === "ask") proposalAndAskCount += 1;
    else if (card.category === "accept") acceptanceCount += 1;
  }
  return {
    totalCount: cards.length,
    urgentApprovalCount,
    proposalAndAskCount,
    acceptanceCount,
  };
}

export function projectSilanInboxView(input: {
  readonly now: Date;
  readonly bots?: ReadonlyArray<SilanBotRosterEntry> | undefined;
  readonly botDecisions?: ReadonlyArray<SilanBotDecision> | undefined;
  readonly threadAssignments?: ReadonlyArray<SilanBotThreadAssignment> | undefined;
  readonly groups?: ReadonlyArray<SilanBotGroup> | undefined;
  readonly works?: ReadonlyArray<SilanWork> | undefined;
  readonly workProgressById?: ReadonlyMap<SilanWorkId, SilanWorkProgress> | undefined;
  readonly threads?: ReadonlyArray<SilanNowThreadInput> | undefined;
  readonly delegatedUnderParentKeys?: ReadonlySet<string> | undefined;
  readonly spaces?: ReadonlyArray<SilanSpaceEntry> | undefined;
  readonly conversations?:
    | ReadonlyArray<
        Pick<SilanConversation, "id" | "title" | "spaceId"> & {
          readonly updatedAt?: SilanConversation["updatedAt"] | undefined;
        }
      >
    | undefined;
  readonly notes?: ReadonlyArray<Pick<SilanNotePage, "id" | "title" | "spaceId">> | undefined;
  readonly memories?: ReadonlyArray<Pick<SilanMemory, "status">> | undefined;
  readonly understandings?:
    | ReadonlyArray<
        Pick<
          SilanListUnderstandingResult["entries"][number],
          "understanding" | "blocked" | "expired"
        >
      >
    | undefined;
  readonly spaceFilter: SilanInboxSpaceFilter;
}): SilanInboxProjectedView {
  const nowMs = input.now.getTime();
  const nowIso = input.now.toISOString();
  const { startMs, endMs } = localDayBounds(input.now);

  const spaces = input.spaces ?? [];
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

  const botsById = new Map<SilanBotId, SilanBotRosterEntry>();
  for (const bot of input.bots ?? []) {
    botsById.set(bot.id, bot);
  }

  const assignmentsByThreadId = new Map<ThreadId, SilanBotThreadAssignment>();
  for (const assignment of input.threadAssignments ?? []) {
    assignmentsByThreadId.set(assignment.threadId, assignment);
  }

  const groupsById = new Map<SilanBotGroupId, SilanBotGroup>();
  for (const group of input.groups ?? []) {
    groupsById.set(group.id, group);
  }

  const conversationsById = new Map<
    SilanConversationId,
    Pick<SilanConversation, "id" | "title" | "spaceId"> & {
      readonly updatedAt?: SilanConversation["updatedAt"] | undefined;
    }
  >();
  for (const conv of input.conversations ?? []) {
    conversationsById.set(conv.id, conv);
  }
  const conversationUpdatedAtMsById = indexSilanConversationUpdatedAt(input.conversations);

  const worksById = new Map<SilanWorkId, SilanWork>();
  for (const work of input.works ?? []) {
    if (!worksById.has(work.id)) {
      worksById.set(work.id, work);
    }
  }

  const notes = input.notes ?? [];

  const resolveSpaceBadge = (
    candidates: {
      readonly spaceId?: SilanSpaceId | null | undefined;
      readonly projectId?: ProjectId | null | undefined;
      readonly conversationId?: SilanConversationId | null | undefined;
    },
    sealState: "idle" | "work" | "wait",
  ): SilanInboxSpaceBadge | null => {
    const direct = candidates.spaceId ? spacesById.get(candidates.spaceId) : undefined;
    if (direct) {
      return { spaceId: direct.id, title: direct.title, sealState };
    }
    const convSpaceId = candidates.conversationId
      ? conversationsById.get(candidates.conversationId)?.spaceId
      : undefined;
    const fromConv = convSpaceId ? spacesById.get(convSpaceId) : undefined;
    if (fromConv) {
      return { spaceId: fromConv.id, title: fromConv.title, sealState };
    }
    const fromProject = candidates.projectId
      ? spaceByProjectId.get(candidates.projectId)
      : undefined;
    if (fromProject) {
      return { spaceId: fromProject.id, title: fromProject.title, sealState };
    }
    return null;
  };

  const coveredWorkIds = new Set<SilanWorkId>();
  const coveredThreadIds = new Set<ThreadId>();
  const allCards: SilanInboxCard[] = [];
  let completedTodayCount = 0;

  // 1. Pending Bot decisions (F5 source #1)
  for (const decision of input.botDecisions ?? []) {
    if (decision.verdict !== "pendingUser") continue;
    if (decision.workId !== null) coveredWorkIds.add(decision.workId);
    coveredThreadIds.add(decision.threadId);

    const bot = botsById.get(decision.botId);
    const linkedWork = decision.workId === null ? undefined : worksById.get(decision.workId);
    const assignment = assignmentsByThreadId.get(decision.threadId);
    const conversationId = linkedWork?.conversationId ?? assignment?.conversationId ?? null;
    const spaceBadge = resolveSpaceBadge(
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
      notes,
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
        : conversationId && conversationsById.get(conversationId)?.title
          ? {
              kind: "conversation",
              conversationId,
              title: conversationsById.get(conversationId)!.title!,
              relation: "inTopic",
            }
          : assignment?.groupId && groupsById.get(assignment.groupId)
            ? {
                kind: "group",
                groupId: assignment.groupId,
                title: groupsById.get(assignment.groupId)!.title,
              }
            : {
                kind: "thread",
                threadId: decision.threadId,
                title: assignment?.headline ?? parsed.title,
              };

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
              mutation: {
                kind: "botDecision",
                decisionId: decision.id,
                decision: "deny",
              },
            },
            {
              id: "approve",
              tone: "primary",
              labelKind: "confirmContinue",
              shortcutHint: "enter",
              mutation: {
                kind: "botDecision",
                decisionId: decision.id,
                decision: "approve",
              },
            },
          ]
      : [
          {
            id: "deny",
            tone: "secondary",
            labelKind: "deny",
            shortcutHint: "reject",
            mutation: {
              kind: "botDecision",
              decisionId: decision.id,
              decision: "deny",
            },
          },
          {
            id: "approve",
            tone: "primary",
            labelKind: looksLikeDeletePrompt(parsed.title) ? "allowDelete" : "allow",
            shortcutHint: "enter",
            mutation: {
              kind: "botDecision",
              decisionId: decision.id,
              decision: "approve",
            },
          },
        ];

    const workFiles =
      linkedWork?.delegation?.result?.files.map((file) => file.path) ??
      linkedWork?.approval?.boundary?.writes ??
      [];
    const fileChips =
      parsed.extractedFiles.length > 0 ? parsed.extractedFiles : workFiles.slice(0, 6);

    allCards.push({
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

  // 2. Proposed Bots awaiting creation / recruitment approval (F5 source #2)
  for (const bot of input.bots ?? []) {
    if (bot.lifecycle !== "proposed" || bot.proposal === null) continue;
    const firstSpaceSuggestion = bot.proposal.suggestedSpaceMemberships?.[0];
    const firstLegacySuggestion = bot.proposal.suggestedMemberships[0];
    const sourceConvId = bot.proposal.sourceConversationId ?? null;
    const spaceBadge = resolveSpaceBadge(
      {
        spaceId: firstSpaceSuggestion?.spaceId ?? bot.spaceId ?? null,
        projectId: firstLegacySuggestion?.projectId ?? null,
        conversationId: sourceConvId,
      },
      "idle",
    );

    const sourceTopicTitle = sourceConvId ? conversationsById.get(sourceConvId)?.title : null;

    allCards.push({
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
        runnerLabel: formatSilanRunnerName(bot.defaultRunner.instanceId),
        model: bot.defaultRunner.model,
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
          mutation: {
            kind: "openProposalEditor",
            botId: bot.id,
          },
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

  // 3. Silan Works (F5 source #3)
  for (const work of worksById.values()) {
    if (work.delegation?.threadId) {
      coveredThreadIds.add(work.delegation.threadId);
    }
    if (coveredWorkIds.has(work.id)) continue;

    const expired = work.status === "proposed" && parseMs(work.expiresAt) <= nowMs;
    const approval = expired ? "expired" : work.status;
    if (approval === "revoked") continue;

    const bot = work.botId ? botsById.get(work.botId) : undefined;
    const execution = work.delegation?.status;
    const result = work.delegation?.result;
    const resultStatus = result?.status === "awaitingVerification" ? "executed" : result?.status;

    const reviewable =
      (approval === "approved" || approval === "expired") &&
      (resultStatus === "verified" || resultStatus === "verificationFailed");
    const boundaryRejectable =
      Boolean(work.acceptance?.length) &&
      (approval === "approved" || approval === "expired") &&
      resultStatus === "boundaryViolation";
    const resultChanged = Boolean(
      result?.verification?.criteria.some(
        (criterion) => criterion.status === "fail" && criterion.reason === "resultChanged",
      ),
    );
    const canAccept = reviewable && !resultChanged;
    const canReject = reviewable || boundaryRejectable;

    const workProjectId =
      work.projectId ??
      (work.resource.kind === "projectWorktree" ? work.resource.projectId : undefined);
    const workBranch =
      work.resource.kind === "projectWorktree" && work.resource.branch
        ? work.resource.branch
        : null;

    const convTitle = conversationsById.get(work.conversationId)?.title ?? null;

    if (approval === "proposed") {
      const spaceBadge = resolveSpaceBadge(
        {
          spaceId:
            work.spaceId ??
            (work.resource.kind === "projectWorktree" ? work.resource.spaceId : null),
          projectId: workProjectId ?? null,
          conversationId: work.conversationId,
        },
        "wait",
      );
      const recordedAt = work.approval?.at ?? work.expiresAt;
      const parsed = splitPromptAndDetail(work.title, work.approval?.reason ?? work.goal);
      allCards.push({
        key: `work:${work.id}`,
        category: "approve",
        urgent: true,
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
        title: parsed.title,
        description: work.approval?.reason ?? work.goal,
        fileChips: parsed.extractedFiles,
        sourceLink: convTitle
          ? {
              kind: "conversation",
              conversationId: work.conversationId,
              title: convTitle,
              relation: "inTopic",
            }
          : null,
        actions: [
          {
            id: "revoke",
            tone: "secondary",
            labelKind: "deny",
            shortcutHint: "reject",
            mutation: {
              kind: "workDecision",
              action: "revoke",
              conversationId: work.conversationId,
              workId: work.id,
              expectedRevision: work.revision,
            },
          },
          {
            id: "approve",
            tone: "primary",
            labelKind: looksLikeDeletePrompt(work.title) ? "allowDelete" : "allow",
            shortcutHint: "enter",
            mutation: {
              kind: "workDecision",
              action: "approve",
              conversationId: work.conversationId,
              workId: work.id,
              expectedRevision: work.revision,
            },
          },
        ],
      });
      continue;
    }

    if (resultStatus === "boundaryViolation") {
      const spaceBadge = resolveSpaceBadge(
        {
          spaceId: work.spaceId ?? null,
          projectId: workProjectId ?? null,
          conversationId: work.conversationId,
        },
        "wait",
      );
      const recordedAt =
        work.approval?.boundary?.at ?? work.delegation?.finishedAt ?? work.expiresAt;
      allCards.push({
        key: `work:${work.id}`,
        category: "approve",
        urgent: true,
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
        title: work.title,
        description: work.approval?.boundary?.summary ?? null,
        fileChips: work.approval?.boundary?.writes ?? [],
        sourceLink: convTitle
          ? {
              kind: "conversation",
              conversationId: work.conversationId,
              title: convTitle,
              relation: "inTopic",
            }
          : null,
        actions: [
          ...(canReject && work.delegation
            ? ([
                {
                  id: "reject",
                  tone: "secondary" as const,
                  labelKind: "returnForChanges" as const,
                  shortcutHint: "reject" as const,
                  mutation: {
                    kind: "workDecision" as const,
                    action: "reject" as const,
                    conversationId: work.conversationId,
                    workId: work.id,
                    expectedRevision: work.revision,
                    attempt: work.delegation.attempt,
                  },
                },
              ] as const)
            : []),
          {
            id: "open-topic",
            tone: "primary",
            labelKind: "replyInTopic",
            mutation: {
              kind: "openConversation",
              conversationId: work.conversationId,
            },
          },
        ],
      });
      continue;
    }

    if (canAccept || canReject) {
      const hasCodeBranch = Boolean(workBranch);
      const spaceBadge = resolveSpaceBadge(
        {
          spaceId:
            work.spaceId ??
            (work.resource.kind === "projectWorktree" ? work.resource.spaceId : null),
          projectId: workProjectId ?? null,
          conversationId: work.conversationId,
        },
        hasCodeBranch ? "work" : "idle",
      );
      const recordedAt =
        result?.verification?.at ??
        work.delegation?.finishedAt ??
        work.approval?.at ??
        work.expiresAt;
      const progress = input.workProgressById?.get(work.id) ?? work.delegation?.progress;
      const { cleanText: cleanFinalMessage, diffSummary } = extractDiffSummaryFromText(
        result?.finalMessage,
      );

      const pinnedNoteInput = work.inputs.find((item) => item.source.kind === "note");
      const referencedNote = pinnedNoteInput
        ? (notes.find(
            (n) =>
              pinnedNoteInput.source.kind === "note" && n.id === pinnedNoteInput.source.objectId,
          ) ?? null)
        : findReferencedNote(
            `${work.title}\n${cleanFinalMessage ?? ""}`,
            notes,
            spaceBadge?.spaceId ?? null,
          );

      const isNoteAcceptance = !hasCodeBranch && referencedNote !== null;
      const testsMeta =
        progress?.tests && progress.tests.total > 0
          ? {
              kind: "testSummary" as const,
              passed: progress.tests.passed,
              total: progress.tests.total,
              ...(diffSummary ? { diffSummary } : {}),
            }
          : { kind: "timestamp" as const, iso: recordedAt };

      const sourceLink: SilanInboxSourceLink | null =
        isNoteAcceptance && referencedNote
          ? {
              kind: "note",
              pageId: referencedNote.id,
              title: referencedNote.title,
              style: "openInNotes",
            }
          : hasCodeBranch || work.delegation?.threadId
            ? {
                kind: "workDiff",
                workId: work.id,
                conversationId: work.conversationId,
                threadId: work.delegation?.threadId,
                botId: bot?.id,
                avatarSeed: bot?.avatar.seed,
                title: work.title,
                projectId: workProjectId,
              }
            : convTitle
              ? {
                  kind: "conversation",
                  conversationId: work.conversationId,
                  title: convTitle,
                  relation: "inTopic",
                }
              : null;

      const actions: SilanInboxCardButton[] = [];
      if (canReject && work.delegation) {
        actions.push({
          id: "reject",
          tone: "secondary",
          labelKind: hasCodeBranch ? "keepOnBranch" : "returnForChanges",
          ...(!hasCodeBranch ? { shortcutHint: "reject" as const } : {}),
          mutation:
            hasCodeBranch && work.delegation.threadId
              ? {
                  kind: "openThread",
                  threadId: work.delegation.threadId,
                  conversationId: work.conversationId,
                }
              : {
                  kind: "workDecision",
                  action: "reject",
                  conversationId: work.conversationId,
                  workId: work.id,
                  expectedRevision: work.revision,
                  attempt: work.delegation.attempt,
                },
        });
      }
      if (canAccept && work.delegation) {
        actions.push({
          id: "accept",
          tone: "primary",
          labelKind: hasCodeBranch ? "acceptMergeMain" : "acceptKeep",
          shortcutHint: "enter",
          mutation: {
            kind: "workDecision",
            action: "accept",
            conversationId: work.conversationId,
            workId: work.id,
            expectedRevision: work.revision,
            attempt: work.delegation.attempt,
          },
        });
      }

      allCards.push({
        key: `work:${work.id}`,
        category: "accept",
        urgent: false,
        recordedAt,
        recordedAtMs: parseMs(recordedAt),
        actor: bot
          ? {
              kind: "bot",
              botId: bot.id,
              name: bot.name,
              avatarSeed: bot.avatar.seed,
              ringState: "idle",
            }
          : { kind: "silan" },
        space: spaceBadge,
        headerRightMeta: testsMeta,
        title: work.title,
        description: isNoteAcceptance ? null : cleanFinalMessage,
        ...(workBranch ? { branchChip: workBranch } : {}),
        fileChips: [],
        sourceLink,
        actions,
      });
      continue;
    }

    if (execution === "clarification") {
      const latestClarification = work.delegation?.events.at(-1);
      const recordedAt = latestClarification?.at ?? work.delegation?.requestedAt ?? work.expiresAt;
      const spaceBadge = resolveSpaceBadge(
        {
          spaceId: work.spaceId ?? null,
          projectId: workProjectId ?? null,
          conversationId: work.conversationId,
        },
        "wait",
      );
      allCards.push({
        key: `work:${work.id}`,
        category: "ask",
        urgent: false,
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
        title: latestClarification?.text?.trim() || work.title,
        description: latestClarification?.text ? work.title : work.goal,
        fileChips: [],
        sourceLink: convTitle
          ? {
              kind: "conversation",
              conversationId: work.conversationId,
              title: convTitle,
              relation: "inTopic",
            }
          : null,
        actions: [
          {
            id: "reply",
            tone: "primary",
            labelKind: "replyInTopic",
            mutation: {
              kind: "openConversation",
              conversationId: work.conversationId,
            },
          },
        ],
      });
      continue;
    }

    if (
      (approval === "completed" ||
        resultStatus === "executed" ||
        resultStatus === "verified" ||
        resultStatus === "userAccepted") &&
      !isSilanWorkResultConsumed(work, conversationUpdatedAtMsById)
    ) {
      const finishedAtMs = parseMs(work.delegation?.finishedAt ?? work.approval?.at);
      if (finishedAtMs >= startMs && finishedAtMs < endMs) {
        completedTodayCount += 1;
      }
    }
  }

  // 4. Standalone coding threads waiting on user (F5 source #4)
  for (const thread of input.threads ?? []) {
    if (thread.deletedAt !== null || thread.archivedAt !== null) continue;
    if (thread.lineage.relationshipToParent === "subagent") continue;
    if (coveredThreadIds.has(thread.id)) continue;
    if (input.delegatedUnderParentKeys?.has(`${thread.environmentId}:${thread.id}`)) continue;
    if (effectiveSnoozed(thread, { now: nowIso })) continue;

    const assignment = assignmentsByThreadId.get(thread.id);
    const bot = assignment ? botsById.get(assignment.botId) : undefined;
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
      const recordedAt = thread.pendingUserInputAt ?? thread.latestUserMessageAt ?? nowIso;
      const spaceBadge = resolveSpaceBadge(
        {
          spaceId: assignment?.spaceId ?? bot?.spaceId ?? null,
          projectId: assignment?.projectId ?? null,
          conversationId: assignment?.conversationId ?? null,
        },
        category === "accept" ? "idle" : "wait",
      );

      allCards.push({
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
        sourceLink: {
          kind: "thread",
          threadId: thread.id,
          title,
        },
        actions: [
          {
            id: "open-thread",
            tone: "primary",
            labelKind: "openThread",
            mutation: {
              kind: "openThread",
              threadId: thread.id,
              ...(assignment?.conversationId ? { conversationId: assignment.conversationId } : {}),
            },
          },
        ],
      });
      continue;
    }

    if (thread.latestRun?.status === "completed" && !isSilanBotChildThreadConsumed(assignment)) {
      const completedAtMs = parseMs(thread.latestRun.completedAt);
      if (completedAtMs >= startMs && completedAtMs < endMs) {
        completedTodayCount += 1;
      }
    }
  }

  // Sort by urgency rank (`approve` > `propose` > `ask` > `accept`), then newest first.
  allCards.sort((left, right) => {
    const rankDiff = CATEGORY_URGENCY_RANK[left.category] - CATEGORY_URGENCY_RANK[right.category];
    if (rankDiff !== 0) return rankDiff;
    return right.recordedAtMs - left.recordedAtMs;
  });

  // Space counts across all cards
  const countBySpaceId = new Map<SilanSpaceId, number>();
  let otherCount = 0;
  for (const card of allCards) {
    if (card.space) {
      countBySpaceId.set(card.space.spaceId, (countBySpaceId.get(card.space.spaceId) ?? 0) + 1);
    } else {
      otherCount += 1;
    }
  }

  const spaceChips: SilanInboxSpaceChip[] = [
    {
      id: "all",
      filterValue: "all",
      kind: "all",
      spaceId: null,
      title: null,
      count: allCards.length,
    },
    ...spaces
      .filter((space) => space.status === "active" || (countBySpaceId.get(space.id) ?? 0) > 0)
      .map((space) => ({
        id: `space:${space.id}`,
        filterValue: space.id,
        kind: "space" as const,
        spaceId: space.id,
        title: space.title,
        count: countBySpaceId.get(space.id) ?? 0,
      })),
    {
      id: "other",
      filterValue: "other",
      kind: "other",
      spaceId: null,
      title: null,
      count: otherCount,
    },
  ];

  const effectiveFilter: SilanInboxSpaceFilter =
    input.spaceFilter.kind === "space" && !spacesById.has(input.spaceFilter.spaceId)
      ? { kind: "all" }
      : input.spaceFilter;

  const visibleCards = allCards.filter((card) => matchesSpaceFilter(card, effectiveFilter));
  const stats = computeStats(visibleCards);
  const topUrgentCard = visibleCards.find((card) => card.urgent) ?? null;

  const activeSpaceTitle =
    effectiveFilter.kind === "space"
      ? (spacesById.get(effectiveFilter.spaceId)?.title ?? null)
      : null;

  // Unconfirmed guesses in "What she remembers" (candidate memories + candidate understandings)
  let candidateGuessCount = 0;
  for (const memory of input.memories ?? []) {
    if (memory.status === "candidate") candidateGuessCount += 1;
  }
  for (const entry of input.understandings ?? []) {
    if (entry.understanding.status === "candidate" && !entry.blocked && !entry.expired) {
      candidateGuessCount += 1;
    }
  }

  return {
    allCards,
    visibleCards,
    stats,
    totalUnfilteredCount: allCards.length,
    activeSpaceTitle,
    topUrgentCard,
    spaceChips,
    completedTodayCount,
    candidateGuessCount,
  };
}

type SilanInboxKeyboardAction =
  | "selectNext"
  | "selectPrev"
  | "clearSelection"
  | "primary"
  | "reject"
  | null;

export function resolveSilanInboxCardShortcutButtons(card: Pick<SilanInboxCard, "actions">): {
  readonly primary: SilanInboxCardButton | null;
  readonly reject: SilanInboxCardButton | null;
} {
  const primary =
    card.actions.find((btn) => btn.shortcutHint === "enter") ??
    card.actions.find((btn) => btn.tone === "primary") ??
    null;
  const reject = card.actions.find((btn) => btn.shortcutHint === "reject") ?? null;
  return { primary, reject };
}

export function stepSilanInboxSelection(
  cardKeys: ReadonlyArray<string>,
  currentKey: string | null,
  direction: "next" | "prev",
): string | null {
  if (cardKeys.length === 0) return null;
  const currentIndex = currentKey === null ? -1 : cardKeys.indexOf(currentKey);
  if (currentIndex === -1) {
    return direction === "next" ? (cardKeys[0] ?? null) : (cardKeys.at(-1) ?? null);
  }
  const nextIndex =
    direction === "next"
      ? Math.min(cardKeys.length - 1, currentIndex + 1)
      : Math.max(0, currentIndex - 1);
  return cardKeys[nextIndex] ?? null;
}

export function resolveSilanInboxKeyboardAction(input: {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly isComposing: boolean;
  readonly defaultPrevented: boolean;
  readonly onTextInput: boolean;
  readonly onInteractiveChild: boolean;
  readonly hasSelectedCard: boolean;
  readonly canPrimary: boolean;
  readonly canReject: boolean;
  readonly cardCount: number;
}): SilanInboxKeyboardAction {
  if (input.defaultPrevented || input.onTextInput || input.onInteractiveChild) {
    return null;
  }
  // Reuse `workAskKeyboardAction` for IME and modifier guards instead of duplicating them.
  const plainKeyAllowed =
    workAskKeyboardAction({
      ...input,
      key: "Escape",
      canPrimary: false,
      canSecondary: true,
    }) === "secondary";
  if (!plainKeyAllowed) {
    return null;
  }

  if (input.key === "Escape") {
    return input.hasSelectedCard ? "clearSelection" : null;
  }

  const lowerKey = input.key.toLowerCase();
  if (lowerKey === "j" || input.key === "ArrowDown") {
    return input.cardCount > 0 ? "selectNext" : null;
  }
  if (lowerKey === "k" || input.key === "ArrowUp") {
    return input.cardCount > 0 ? "selectPrev" : null;
  }

  if (!input.hasSelectedCard) {
    return null;
  }

  if (input.key === "Enter") {
    return workAskKeyboardAction({
      ...input,
      canPrimary: input.canPrimary,
      canSecondary: false,
    }) === "primary"
      ? "primary"
      : null;
  }

  if (lowerKey === "d" || input.key === "Backspace") {
    return input.canReject ? "reject" : null;
  }

  return null;
}
