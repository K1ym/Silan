import {
  silanBotRunnerInstanceId,
  type SilanBotId,
  type SilanBotRunner,
} from "@t3tools/contracts/silan/bots";
import { SILAN_MAX_BOT_MENTIONS } from "@t3tools/contracts/silan/domain";
import type { SilanMemoryEntry } from "@t3tools/contracts/silan/memory";
import type { SilanFindNotePagesResult, SilanNotePage } from "@t3tools/contracts/silan/notes";

import {
  formatShortSilanMonthDay,
  shortenSilanMemoryLabel,
} from "../../../components/silan/SilanConversation.logic";
import type { ComposerMenuOption, ComposerSelectedMention } from "../types";

type ComposerMentionGroupKind = "note" | "bot" | "memory";

export interface ComposerMentionGroup {
  readonly kind: ComposerMentionGroupKind;
  readonly heading: string;
  readonly options: ReadonlyArray<ComposerMenuOption>;
}

interface ComposerMentionMenuData {
  readonly groups: ReadonlyArray<ComposerMentionGroup>;
  readonly options: ReadonlyArray<ComposerMenuOption>;
}

const DEFAULT_PER_GROUP_LIMIT = 3;
const SEARCH_PER_GROUP_LIMIT = 5;

export function buildComposerMentionMenuData(input: {
  readonly query: string;
  readonly notes: ReadonlyArray<Pick<SilanNotePage, "id" | "title">>;
  readonly ftsNotes?: ReadonlyArray<SilanFindNotePagesResult["pages"][number]> | undefined;
  readonly bots: ReadonlyArray<{
    readonly id: SilanBotId;
    readonly lifecycle: string;
    readonly name: string;
    readonly summary: string;
    readonly avatar: { readonly seed: string };
    readonly defaultRunner: SilanBotRunner;
  }>;
  readonly memories: ReadonlyArray<Pick<SilanMemoryEntry, "id" | "status" | "body" | "createdAt">>;
  readonly labels: {
    readonly noteKind: string;
    readonly botKind: string;
    readonly memoryKind: string;
    readonly notesHeading: string;
    readonly botsHeading: string;
    readonly memoriesHeading: string;
  };
}): ComposerMentionMenuData {
  const q = input.query.trim().toLowerCase();
  const limit = q.length > 0 ? SEARCH_PER_GROUP_LIMIT : DEFAULT_PER_GROUP_LIMIT;

  const noteOptions: ComposerMenuOption[] = [];
  const seenNoteIds = new Set<string>();
  for (const page of input.notes) {
    const title = page.title.trim();
    if (!title) continue;
    if (q && !title.toLowerCase().includes(q)) continue;
    seenNoteIds.add(page.id);
    noteOptions.push({
      kind: "note",
      id: `note:${page.id}`,
      pageId: page.id,
      label: title,
      kindLabel: input.labels.noteKind,
    });
    if (noteOptions.length >= limit) break;
  }
  if (q && input.ftsNotes && noteOptions.length < limit) {
    for (const ftsPage of input.ftsNotes) {
      if (seenNoteIds.has(ftsPage.objectId)) continue;
      const title = ftsPage.title.trim();
      if (!title) continue;
      seenNoteIds.add(ftsPage.objectId);
      noteOptions.push({
        kind: "note",
        id: `note:${ftsPage.objectId}`,
        pageId: ftsPage.objectId,
        label: title,
        kindLabel: input.labels.noteKind,
      });
      if (noteOptions.length >= limit) break;
    }
  }

  const botOptions: ComposerMenuOption[] = [];
  for (const bot of input.bots) {
    if (bot.lifecycle !== "active") continue;
    if (q && !bot.name.toLowerCase().includes(q) && !bot.summary.toLowerCase().includes(q)) {
      continue;
    }
    botOptions.push({
      kind: "bot",
      id: `bot:${bot.id}`,
      botId: bot.id,
      label: bot.name,
      kindLabel: input.labels.botKind,
      avatar: {
        seed: bot.avatar.seed,
        title: bot.name,
        summary: bot.summary,
        ...(silanBotRunnerInstanceId(bot.defaultRunner)
          ? { runnerInstanceId: silanBotRunnerInstanceId(bot.defaultRunner) }
          : {}),
      },
    });
    if (botOptions.length >= limit) break;
  }

  const memoryOptions: ComposerMenuOption[] = [];
  for (const memory of input.memories) {
    if (memory.status !== "active") continue;
    if (q && !memory.body.toLowerCase().includes(q)) continue;
    const shortLabel = shortenSilanMemoryLabel(
      memory.body,
      formatShortSilanMonthDay(memory.createdAt),
    );
    memoryOptions.push({
      kind: "memory",
      id: `memory:${memory.id}`,
      label: shortLabel,
      kindLabel: input.labels.memoryKind,
    });
    if (memoryOptions.length >= limit) break;
  }

  const groups: ComposerMentionGroup[] = [];
  if (noteOptions.length > 0) {
    groups.push({ kind: "note", heading: input.labels.notesHeading, options: noteOptions });
  }
  if (botOptions.length > 0) {
    groups.push({ kind: "bot", heading: input.labels.botsHeading, options: botOptions });
  }
  if (memoryOptions.length > 0) {
    groups.push({ kind: "memory", heading: input.labels.memoriesHeading, options: memoryOptions });
  }

  return {
    groups,
    options: groups.flatMap((group) => group.options),
  };
}

export function extractMentionedBotIds(
  text: string,
  selectedMentions: ReadonlyArray<ComposerSelectedMention>,
): ReadonlyArray<SilanBotId> {
  const seen = new Set<SilanBotId>();
  const result: SilanBotId[] = [];
  for (const mention of selectedMentions) {
    if (!mention.botId) continue;
    if (!text.includes(mention.token)) continue;
    if (seen.has(mention.botId)) continue;
    seen.add(mention.botId);
    result.push(mention.botId);
    if (result.length >= SILAN_MAX_BOT_MENTIONS) break;
  }
  return result;
}
