import type { SilanObjectRef } from "@t3tools/contracts/silan/domain";
import {
  SilanRevision,
  type SilanConversationId,
  type SilanConversationMessage,
  type SilanMemory,
  type SilanSpaceId,
  type SilanUnderstanding,
  type SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import type { SilanRunMemoryUse } from "@t3tools/contracts/silan/memory";
import type { SilanNotePage } from "@t3tools/contracts/silan/notes";
import { type SilanRunSummary } from "@t3tools/contracts/silan/protocol";
import type { SilanWork } from "@t3tools/contracts/silan/work";
import {
  formatShortSilanMonthDay,
  shortenSilanMemoryLabel,
} from "../../../components/silan/SilanConversation.logic";
import { type SilanCitationEntity, type SilanCitationSpaceScope } from "../stream/SilanEntityChip";

export function isHighSignalMemoryUse(use: SilanRunMemoryUse): boolean {
  return (
    use.layer === "L2" ||
    use.accessKind === "written" ||
    use.accessKind === "grantedToBot" ||
    use.crossSpace === true
  );
}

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

  // Server-recorded memory & note accesses replace guessed text matching;
  // legacy runs without `memoryUses` degrade gracefully without fabricating citations.
  const memoryUses = input.run.memoryUses;
  if (memoryUses !== undefined && memoryUses.length > 0) {
    const memoriesById = new Map(input.memories.map((memory) => [memory.id, memory] as const));
    for (const use of memoryUses) {
      if (!isHighSignalMemoryUse(use)) continue;
      if (use.noteObjectId !== undefined && use.memoryId === undefined) {
        addNote(
          use.noteObjectId,
          "referencedNote",
          input.isLatest && input.activeNoteReference?.objectId === use.noteObjectId,
        );
        continue;
      }
      if (use.memoryId === undefined) continue;
      const key = `memory:${use.memoryId}`;
      if (seen.has(key)) continue;
      const liveMemory = memoriesById.get(use.memoryId);
      if (liveMemory) {
        const retainedPaused =
          liveMemory.status === "paused" && input.retainedPausedEntityKeys?.has(key) === true;
        if (liveMemory.status !== "active" && !retainedPaused) continue;
      }
      const dateLabel = formatShortSilanMonthDay(
        liveMemory?.createdAt ?? use.createdAt ?? input.message.createdAt,
      );
      const labelSource = use.summary ?? liveMemory?.text ?? use.quote ?? "";
      const quote = use.quote ?? liveMemory?.text ?? use.summary ?? "";
      if (!labelSource && !quote) continue;
      seen.add(key);
      const fromConversationId = liveMemory?.conversationId ?? use.sourceConversationId ?? null;
      const fromTopicTitle = fromConversationId
        ? input.conversationTitles.get(fromConversationId)
        : undefined;
      const spaceId =
        use.sourceSpaceId ??
        (liveMemory?.reference?.kind === "space" ? liveMemory.reference.id : null);
      const spaceTitle =
        use.sourceSpaceTitle ?? (spaceId ? input.spacesById.get(spaceId)?.title : undefined);
      const spaceScope: SilanCitationSpaceScope =
        spaceId !== null && spaceTitle
          ? { kind: "space", spaceId, title: spaceTitle }
          : { kind: "global" };
      const origin: "userStated" | "silanInferred" =
        liveMemory?.origin ?? (use.origin === "userStated" ? "userStated" : "silanInferred");
      entities.push({
        kind: "memory",
        key,
        memoryId: use.memoryId,
        revision: liveMemory?.revision ?? use.memoryRevision ?? SilanRevision.make(1),
        label: shortenSilanMemoryLabel(labelSource || quote, dateLabel),
        origin,
        dateLabel,
        quote: quote || labelSource,
        ...(fromTopicTitle ? { fromTopicTitle } : {}),
        spaceScope,
        canPause: input.canPauseMemory && liveMemory !== undefined,
      });
    }
  }

  return entities;
}
