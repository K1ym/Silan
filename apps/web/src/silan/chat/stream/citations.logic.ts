import type { SilanObjectRef } from "@t3tools/contracts/silan/domain";
import {
  type SilanConversationId,
  type SilanConversationMessage,
  type SilanMemory,
  type SilanSpaceId,
  type SilanUnderstanding,
  type SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import { type SilanRunSummary } from "@t3tools/contracts/silan/protocol";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import {
  formatShortSilanMonthDay,
  shortenSilanMemoryLabel,
} from "../../../components/silan/SilanConversation.logic";
import { type SilanCitationEntity, type SilanCitationSpaceScope } from "../stream/SilanEntityChip";

export function startsNewDay(previous: string | undefined, current: string) {
  return (
    previous === undefined || new Date(previous).toDateString() !== new Date(current).toDateString()
  );
}
export function resolveTurnCitations(input: {
  readonly message: SilanConversationMessage;
  readonly run: SilanRunSummary;
  readonly replyText: string;
  readonly notes: ReadonlyArray<SilanNotePage>;
  readonly memories: ReadonlyArray<SilanMemory>;
  readonly understandings: ReadonlyArray<SilanUnderstanding>;
  readonly bots: ReadonlyArray<import("@t3tools/contracts/silan/bots").SilanBotRosterEntry>;
  readonly turnWorks?: ReadonlyArray<Pick<SilanWork, "botId">> | undefined;
  readonly conversationTitles: ReadonlyMap<SilanConversationId, string>;
  readonly spacesById: ReadonlyMap<SilanSpaceId, { readonly title: string }>;
  readonly activeNoteReference: SilanObjectRef | null;
  readonly isLatest: boolean;
  readonly nextMessageCreatedAt?: string | undefined;
  readonly canPauseMemory: boolean;
  readonly canPauseUnderstanding: boolean;
  readonly retainedPausedEntityKeys?: ReadonlySet<string> | undefined;
}): ReadonlyArray<SilanCitationEntity> {
  const entities: SilanCitationEntity[] = [];
  const seen = new Set<string>();
  const combinedText = `${input.message.content}\n${input.replyText}`;

  const addNote = (
    objectId: SilanWorkObjectId,
    noteReason: NonNullable<Extract<SilanCitationEntity, { kind: "note" }>["noteReason"]>,
    canClear: boolean,
  ) => {
    const key = `note:${objectId}`;
    if (seen.has(key)) return;
    seen.add(key);
    const page = input.notes.find((item) => item.id === objectId);
    entities.push({
      kind: "note",
      key,
      objectId,
      label: page?.title?.trim() ?? "",
      noteReason,
      ...(page ? { dateLabel: formatShortSilanMonthDay(page.updatedAt) } : {}),
      canClearFromTurn: canClear,
    });
  };

  const pinnedNoteRef = input.message.clientMetadata?.noteReference;
  if (pinnedNoteRef) {
    addNote(
      pinnedNoteRef.objectId,
      pinnedNoteRef.blockIds?.length ? "pinnedBlocks" : "pinnedNote",
      input.isLatest && input.activeNoteReference?.objectId === pinnedNoteRef.objectId,
    );
  }

  for (const entry of input.run.activity ?? []) {
    if (entry.kind === "note") {
      addNote(entry.objectId, entry.tool === "createNote" ? "createdNote" : "updatedNote", false);
    } else if (entry.kind === "bot") {
      const key = `bot:${entry.botId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const bot = input.bots.find((item) => item.id === entry.botId);
      entities.push({
        kind: "bot",
        key,
        botId: entry.botId,
        label: bot?.name ?? entry.name,
        summary: bot?.summary,
        botReason: "draftedBot",
        avatar: {
          seed: bot?.avatar.seed,
          title: bot?.name ?? entry.name,
          summary: bot?.summary ?? entry.name,
          runnerInstanceId: bot?.defaultRunner.instanceId,
        },
      });
    }
  }

  for (const work of input.turnWorks ?? []) {
    if (!work.botId) continue;
    const key = `bot:${work.botId}`;
    if (seen.has(key)) continue;
    const bot = input.bots.find((item) => item.id === work.botId);
    if (!bot) continue;
    seen.add(key);
    entities.push({
      kind: "bot",
      key,
      botId: bot.id,
      label: bot.name,
      summary: bot.summary,
      botReason: "delegatedBot",
      avatar: {
        seed: bot.avatar.seed,
        title: bot.name,
        summary: bot.summary,
        runnerInstanceId: bot.defaultRunner.instanceId,
      },
    });
  }

  // Match explicit `《Note Title》` or `@NoteTitle` references against live notes.
  for (const page of input.notes) {
    const cleanTitle = page.title.trim();
    if (!cleanTitle) continue;
    if (combinedText.includes(`《${cleanTitle}》`) || combinedText.includes(`@${cleanTitle}`)) {
      addNote(
        page.id,
        "referencedNote",
        input.isLatest && input.activeNoteReference?.objectId === page.id,
      );
    }
  }

  // Match `@BotName` mentions against live Bots.
  for (const bot of input.bots) {
    if (!combinedText.includes(`@${bot.name}`)) continue;
    const key = `bot:${bot.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    entities.push({
      kind: "bot",
      key,
      botId: bot.id,
      label: bot.name,
      summary: bot.summary,
      botReason: "mentionedBot",
      avatar: {
        seed: bot.avatar.seed,
        title: bot.name,
        summary: bot.summary,
        runnerInstanceId: bot.defaultRunner.instanceId,
      },
    });
  }

  const withinTurnWindow = (updatedAt: string) =>
    updatedAt >= input.message.createdAt &&
    (input.nextMessageCreatedAt === undefined || updatedAt <= input.nextMessageCreatedAt);

  // Surface memories recorded/revised in this turn or explicitly `@`-referenced.
  const hasMemoryActivity = (input.run.activity ?? []).some((entry) => entry.kind === "memory");
  for (const memory of input.memories) {
    const key = `memory:${memory.id}`;
    const retainedPaused =
      memory.status === "paused" && input.retainedPausedEntityKeys?.has(key) === true;
    if (memory.status !== "active" && !retainedPaused) continue;
    const dateLabel = formatShortSilanMonthDay(memory.createdAt);
    const shortLabel = shortenSilanMemoryLabel(memory.text, dateLabel);
    const mentioned =
      combinedText.includes(`@${memory.text}`) ||
      combinedText.includes(shortLabel) ||
      (hasMemoryActivity &&
        memory.conversationId === input.message.conversationId &&
        withinTurnWindow(memory.updatedAt));
    if (!mentioned) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    const fromTopicTitle = memory.conversationId
      ? input.conversationTitles.get(memory.conversationId)
      : undefined;
    const spaceId = memory.reference?.kind === "space" ? memory.reference.id : null;
    const spaceTitle = spaceId ? input.spacesById.get(spaceId)?.title : undefined;
    const spaceScope: SilanCitationSpaceScope =
      spaceId === null
        ? { kind: "global" }
        : spaceTitle
          ? { kind: "space", spaceId, title: spaceTitle }
          : { kind: "global" };
    entities.push({
      kind: "memory",
      key,
      memoryId: memory.id,
      revision: memory.revision,
      label: shortLabel,
      origin: memory.origin,
      dateLabel,
      quote: memory.text,
      ...(fromTopicTitle ? { fromTopicTitle } : {}),
      spaceScope,
      canPause: input.canPauseMemory,
    });
  }

  // Surface understandings recorded/revised in this turn.
  const hasUnderstandingActivity = (input.run.activity ?? []).some(
    (entry) => entry.kind === "understanding",
  );
  if (hasUnderstandingActivity) {
    for (const item of input.understandings) {
      const key = `understanding:${item.id}`;
      const retainedPaused =
        item.status === "paused" && input.retainedPausedEntityKeys?.has(key) === true;
      if (
        (item.status !== "active" && !retainedPaused) ||
        item.conversationId !== input.message.conversationId ||
        !withinTurnWindow(item.updatedAt)
      ) {
        continue;
      }
      if (seen.has(key)) continue;
      seen.add(key);
      const dateLabel = formatShortSilanMonthDay(item.createdAt);
      const fromTopicTitle = input.conversationTitles.get(item.conversationId);
      const spaceId = item.spaceId ?? null;
      const spaceTitle = spaceId ? input.spacesById.get(spaceId)?.title : undefined;
      const spaceScope: SilanCitationSpaceScope =
        spaceId === null
          ? { kind: "global" }
          : spaceTitle
            ? { kind: "space", spaceId, title: spaceTitle }
            : { kind: "global" };
      entities.push({
        kind: "understanding",
        key,
        understandingId: item.id,
        revision: item.revision,
        label: shortenSilanMemoryLabel(item.text, dateLabel),
        origin: item.origin,
        dateLabel,
        quote: item.text,
        ...(fromTopicTitle ? { fromTopicTitle } : {}),
        spaceScope,
        canPause: input.canPauseUnderstanding,
      });
    }
  }

  return entities;
}
