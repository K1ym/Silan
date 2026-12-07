import { isSilanWorkResultConsumed } from "@t3tools/client-runtime/state/silan";
import type { ThreadId } from "@t3tools/contracts";
import type { SilanWork, SilanWorkId, SilanWorkProgress } from "@t3tools/contracts/silan/work";

import type {
  SilanInboxCard,
  SilanInboxCardButton,
  SilanInboxSourceLink,
} from "./silanInbox.types";
import {
  extractDiffSummaryFromText,
  findReferencedNote,
  looksLikeDeletePrompt,
  parseMs,
  splitPromptAndDetail,
  type InboxProjectionLookup,
} from "./silanInboxProjectors.logic";

export function projectWorkCards(
  worksById: ReadonlyMap<SilanWorkId, SilanWork>,
  workProgressById: ReadonlyMap<SilanWorkId, SilanWorkProgress> | undefined,
  lookup: InboxProjectionLookup,
  coveredWorkIds: Set<SilanWorkId>,
  coveredThreadIds: Set<ThreadId>,
): { readonly cards: ReadonlyArray<SilanInboxCard>; readonly completedTodayCount: number } {
  const cards: SilanInboxCard[] = [];
  let completedTodayCount = 0;

  for (const work of worksById.values()) {
    if (work.delegation?.threadId) coveredThreadIds.add(work.delegation.threadId);
    if (coveredWorkIds.has(work.id)) continue;

    const expired = work.status === "proposed" && parseMs(work.expiresAt) <= lookup.nowMs;
    const approval = expired ? "expired" : work.status;
    if (approval === "revoked") continue;

    const bot = work.botId ? lookup.botsById.get(work.botId) : undefined;
    const execution = work.delegation?.status;
    const result = work.delegation?.result;
    const resultStatus = result?.status === "awaitingVerification" ? "executed" : result?.status;

    const reviewable =
      result?.mergeReceipt === undefined &&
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
      result?.gitHandoff?.branch ??
      (work.resource.kind === "projectWorktree" && work.resource.branch
        ? work.resource.branch
        : null);
    const convTitle = lookup.conversationsById.get(work.conversationId)?.title ?? null;

    if (approval === "proposed") {
      const spaceBadge = lookup.resolveSpaceBadge(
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
      cards.push({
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
      const spaceBadge = lookup.resolveSpaceBadge(
        {
          spaceId: work.spaceId ?? null,
          projectId: workProjectId ?? null,
          conversationId: work.conversationId,
        },
        "wait",
      );
      const recordedAt =
        work.approval?.boundary?.at ?? work.delegation?.finishedAt ?? work.expiresAt;
      cards.push({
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
            mutation: { kind: "openConversation", conversationId: work.conversationId },
          },
        ],
      });
      continue;
    }

    if (canAccept || canReject) {
      const hasCodeBranch = Boolean(workBranch || result?.gitHandoff);
      const spaceBadge = lookup.resolveSpaceBadge(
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
      const progress = workProgressById?.get(work.id) ?? work.delegation?.progress;
      const { cleanText: cleanFinalMessage, diffSummary } = extractDiffSummaryFromText(
        result?.finalMessage,
      );

      const pinnedNoteInput = work.inputs.find((item) => item.source.kind === "note");
      const referencedNote = pinnedNoteInput
        ? (lookup.notes.find(
            (n) =>
              pinnedNoteInput.source.kind === "note" && n.id === pinnedNoteInput.source.objectId,
          ) ?? null)
        : findReferencedNote(
            `${work.title}\n${cleanFinalMessage ?? ""}`,
            lookup.notes,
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
          labelKind: "returnForChanges",
          shortcutHint: "reject",
          mutation: {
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
          labelKind: hasCodeBranch ? "acceptChanges" : "acceptKeep",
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

      cards.push({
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
        work,
        fileChips: [],
        sourceLink,
        actions,
      });
      continue;
    }

    if (execution === "clarification") {
      const latestClarification = work.delegation?.events.at(-1);
      const recordedAt = latestClarification?.at ?? work.delegation?.requestedAt ?? work.expiresAt;
      const spaceBadge = lookup.resolveSpaceBadge(
        {
          spaceId: work.spaceId ?? null,
          projectId: workProjectId ?? null,
          conversationId: work.conversationId,
        },
        "wait",
      );
      cards.push({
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
            mutation: { kind: "openConversation", conversationId: work.conversationId },
          },
        ],
      });
      continue;
    }

    if (
      (approval === "completed" ||
        resultStatus === "executed" ||
        resultStatus === "verified" ||
        resultStatus === "userAccepted" ||
        result?.mergeReceipt !== undefined) &&
      !isSilanWorkResultConsumed(work)
    ) {
      const finishedAtMs = parseMs(
        result?.mergeReceipt?.mergedAt ?? work.delegation?.finishedAt ?? work.approval?.at,
      );
      if (finishedAtMs >= lookup.startMs && finishedAtMs < lookup.endMs) {
        completedTodayCount += 1;
      }
    }
  }

  return { cards, completedTodayCount };
}
