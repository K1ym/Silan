import type {
  BotDirectTurnResponse,
  DaemonBot,
  DaemonCommitment,
  DaemonDeliberation,
  DaemonMemoryEntry,
  DaemonNote,
  DaemonNoteBlockKind,
  DaemonSpace,
  DaemonSpaceBot,
  PersistedBotTurn,
  PersistedSpaceTurn,
  QuickSummonResponse,
  RuntimeTurnResponse,
} from "@/api/silanTypes";
import type {
  BotRecord,
  ConversationTurn,
  NoteBlock,
  SpaceCommitment,
  SpaceDeliberation,
  SpaceItem,
  SpaceNote,
  WhiteBoxMemory,
} from "@/types/domain";

export function formatRelativeTime(ms?: number | null): string {
  if (!ms) return "刚刚";
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return "刚刚";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)} 小时前`;
  return `${Math.floor(diffSec / 86_400)} 天前`;
}

export function mapDaemonSpace(ds: DaemonSpace): SpaceItem {
  return {
    id: ds.id,
    name: ds.name,
    monogram: ds.name.trim().slice(0, 1).toUpperCase() || "S",
    mountedFolders: ds.mountedFolders ?? [],
    description: ds.description,
    compartmentId: ds.compartmentId,
    lifecycleState: ds.lifecycleState,
    isCode: ds.isCodeSpace,
    updatedAtMs: ds.updatedAtMs,
  };
}

export function mapDaemonBot(
  db: DaemonBot,
  mountedSpacesByBot: Record<string, string[]>,
): BotRecord {
  const isBlind = db.tags.includes("blind-review") || db.handle === "redteam";
  const disclosureParts: string[] = [];
  if (isBlind) {
    disclosureParts.push("独立盲审舱");
  } else {
    disclosureParts.push(db.disclosurePolicy.shareWithBrain ? "主脑可知" : "主脑隐私隔离");
    disclosureParts.push(
      db.disclosurePolicy.allowCrossSpaceRecall ? "允许跨空间召回" : "仅当前空间",
    );
  }
  return {
    id: db.id,
    name: db.name,
    handle: db.handle.startsWith("@") ? db.handle : `@${db.handle}`,
    monogram: db.name.trim().slice(0, 1).toUpperCase() || "B",
    specialty: db.description || db.discipline || db.personaPrompt.slice(0, 96),
    personaPrompt: db.personaPrompt,
    disclosureLabel: disclosureParts.join(" · "),
    blindReview: isBlind,
    activeSpaceIds: mountedSpacesByBot[db.id] ?? [],
    personaId: db.id,
    discloseToBrain: db.disclosurePolicy.shareWithBrain,
    shareOwnPrivateInSpaces: db.disclosurePolicy.shareOwnPrivateInSpaces,
    crossSpaceFacts: db.disclosurePolicy.allowCrossSpaceRecall,
    maxDisclosureBits: db.disclosurePolicy.maxDisclosureBits,
    lifecycleState: db.lifecycleState,
    compartmentId: db.compartmentId,
    defaultHarness: db.defaultHarness,
    capPreset: db.capPreset,
  };
}

export function mapDaemonNote(dn: DaemonNote): SpaceNote {
  const blocks: NoteBlock[] = [];
  let pendingHeading: { id: string; content: string; author: "human" | "silan" } | null = null;

  for (const b of dn.blocks) {
    const author: "human" | "silan" = b.author === "user" ? "human" : "silan";
    if (b.kind === "heading") {
      if (pendingHeading) {
        blocks.push({
          id: pendingHeading.id,
          heading: pendingHeading.content,
          headingBlockId: pendingHeading.id,
          daemonKind: "heading",
          body: "",
          author: pendingHeading.author,
        });
      }
      pendingHeading = { id: b.id, content: b.content, author };
    } else {
      blocks.push({
        id: b.id,
        heading: pendingHeading?.content,
        headingBlockId: pendingHeading?.id,
        daemonKind: b.kind,
        body: b.content,
        author,
      });
      pendingHeading = null;
    }
  }
  if (pendingHeading) {
    blocks.push({
      id: pendingHeading.id,
      heading: pendingHeading.content,
      headingBlockId: pendingHeading.id,
      daemonKind: "heading",
      body: "",
      author: pendingHeading.author,
    });
  }
  const totalChars = blocks.reduce((acc, b) => acc + b.body.length + (b.heading?.length ?? 0), 0);
  return {
    id: dn.id,
    spaceId: dn.spaceId,
    title: dn.title,
    summary: blocks.find((b) => b.body.trim())?.body.slice(0, 84) || blocks[0]?.heading || "空白文档",
    revision: dn.revision,
    updatedAt: formatRelativeTime(dn.updatedAtMs),
    wordCount: `${totalChars} 字`,
    blocks,
  };
}

export type DaemonNoteEditOp =
  | { op: "update"; blockId: string; content: string }
  | {
      op: "insert";
      id?: string;
      afterBlockId?: string | null;
      kind: DaemonNoteBlockKind;
      headingLevel?: number;
      content: string;
    }
  | { op: "delete"; blockId: string };

export function buildDaemonNoteEditOps(
  prevBlocks: NoteBlock[],
  nextBlocks: NoteBlock[],
): DaemonNoteEditOp[] {
  const prevById = new Map(prevBlocks.map((b) => [b.id, b]));
  const nextIds = new Set(nextBlocks.map((b) => b.id));
  const ops: DaemonNoteEditOp[] = [];
  let lastRealId: string | null = null;

  for (const prev of prevBlocks) {
    if (!nextIds.has(prev.id)) {
      ops.push({ op: "delete", blockId: prev.id });
    }
  }

  for (const b of nextBlocks) {
    const prev = prevById.get(b.id);
    if (prev) {
      if (prev.daemonKind === "heading") {
        if (b.heading && b.heading !== prev.heading) {
          ops.push({ op: "update", blockId: prev.id, content: b.heading });
        }
        if (b.body.trim() && b.body !== prev.body) {
          ops.push({ op: "insert", afterBlockId: prev.id, kind: "paragraph", content: b.body });
        }
      } else {
        if (prev.headingBlockId && b.heading !== undefined && b.heading !== prev.heading && b.heading.trim()) {
          ops.push({ op: "update", blockId: prev.headingBlockId, content: b.heading });
        }
        if (b.body !== prev.body) {
          ops.push({ op: "update", blockId: prev.id, content: b.body });
        }
      }
      lastRealId = prev.id;
    } else {
      let anchor: string | null = lastRealId;
      if (b.heading?.trim()) {
        const newHeadId = `bh-${Date.now()}-${ops.length}`;
        ops.push({
          op: "insert",
          id: newHeadId,
          afterBlockId: anchor,
          kind: "heading",
          headingLevel: 2,
          content: b.heading,
        });
        anchor = newHeadId;
      }
      if (b.body.trim()) {
        const newBodyId = `bp-${Date.now()}-${ops.length}`;
        ops.push({
          op: "insert",
          id: newBodyId,
          afterBlockId: anchor,
          kind: b.daemonKind ?? "paragraph",
          content: b.body,
        });
        anchor = newBodyId;
      }
      lastRealId = anchor;
    }
  }
  return ops;
}

export function mapDaemonDeliberation(dd: DaemonDeliberation): SpaceDeliberation {
  return {
    id: dd.id,
    spaceId: dd.spaceId,
    question: dd.question,
    chosen: dd.chosenOption,
    rejected:
      dd.rejectedOptions.length > 0
        ? dd.rejectedOptions.map((r) => `${r.option}（${r.reason}）`).join("；")
        : dd.rationale,
    flipCondition: dd.flipConditions[0]?.condition ?? "出现推翻当前核心前提的新证据时复审",
    status: dd.status,
    attribution: `显式裁决 · Epoch ${dd.authorityEpoch}`,
    dateLabel: formatRelativeTime(dd.updatedAtMs),
  };
}

export function mapDaemonCommitment(dc: DaemonCommitment): SpaceCommitment {
  return {
    id: dc.id,
    spaceId: dc.spaceId,
    title: dc.title,
    counterparty: dc.counterparty,
    description: dc.description,
    direction: dc.direction,
    posture: dc.posture,
    status: dc.status,
    dueAtMs: dc.dueAtMs,
    done: dc.status === "fulfilled" || dc.status === "released" || dc.status === "cancelled",
  };
}

export function mapDaemonMemory(
  dm: DaemonMemoryEntry,
  spaceNames: Record<string, string>,
  botNames: Record<string, string>,
): WhiteBoxMemory {
  const spaceName = dm.spaceId ? (spaceNames[dm.spaceId] ?? dm.spaceId) : null;
  const botName = dm.botId ? (botNames[dm.botId] ?? dm.botId) : null;
  let scopeLabel = "全局原则";
  if (dm.scope === "space") scopeLabel = spaceName ?? "空间记忆";
  else if (dm.scope === "bot") scopeLabel = `Bot 私有舱 · ${botName ?? "助手"}`;
  else if (dm.scope === "botInSpace") {
    scopeLabel = `Bot 空间舱 · ${botName ?? "助手"} @ ${spaceName ?? "空间"}`;
  } else if (dm.scope === "conversation") {
    scopeLabel = "会话记忆";
  }

  return {
    id: dm.id,
    lineageId: dm.lineageId,
    revision: dm.revision,
    layer: dm.layer,
    group: dm.scope,
    scopeLabel,
    spaceId: dm.spaceId ?? null,
    botId: dm.botId ?? null,
    compartmentId: dm.compartmentId,
    title: dm.title,
    statement: dm.content,
    evidence: dm.evidenceQuote,
    updatedAt: formatRelativeTime(dm.recordedAtMs),
    status: dm.lifecycleState === "archived" ? "archived" : "active",
  };
}

/**
 * Authoritative live turn mapper — zero mock fallback:
 * - Reads real usage strictly from `res.modelResult?.usage` (matches `ModelTurnResult`).
 * - Zero citations stays zero citations.
 */
export function buildLiveAgentTurn(
  res: RuntimeTurnResponse | BotDirectTurnResponse,
): Extract<ConversationTurn, { role: "agent" }> {
  const isBotSpeaker = res.speaker.kind === "bot";
  const speakerTitle = isBotSpeaker ? (res.speaker.botName ?? "Bot") : "Silan";
  const autoAttached = "autoAttachedBot" in res && res.autoAttachedBot;
  const matchedMention = "matchedMention" in res ? res.matchedMention : null;
  const citations = Array.isArray(res.memoryCitations) ? res.memoryCitations : [];
  const usage = res.modelResult?.usage;

  return {
    id: res.turnId,
    role: "agent",
    speaker: speakerTitle,
    speakerHandle: isBotSpeaker && res.speaker.botHandle ? `@${res.speaker.botHandle}` : undefined,
    speakerBotId: isBotSpeaker ? (res.speaker.botId ?? ("botId" in res ? res.botId : null)) : null,
    turnSpaceId: "spaceId" in res ? res.spaceId : null,
    speakerHarness: res.speaker.harness,
    autoAttachedBot: autoAttached,
    matchedMention,
    liveMode: res.mode,
    isRole: isBotSpeaker,
    content:
      res.mode === "local_context_only"
        ? {
            kind: "local-context",
            citationCount: citations.length,
            catalogCount: res.l1Count ?? 0,
          }
        : {
            kind: "answer",
            text: res.replyText,
          },
    citations,
    l1Count: res.l1Count ?? 0,
    turnWeight: res.turnWeight,
    cachedRatio: usage?.cachedRatio ?? null,
    inputTokens: usage?.inputTokens ?? null,
    outputTokens: usage?.outputTokens ?? null,
    costUsd: usage?.costUsd ?? null,
    createdAtMs: Date.now(),
  };
}

/**
 * Reconstructs persisted Space or Bot 1v1 chat turns loaded from `GET /api/(spaces|bots)/:id/turns`.
 */
export function mapPersistedTurnsToConversation(
  rows: readonly (PersistedSpaceTurn | PersistedBotTurn)[],
  ctx: { spaceId: string | null; bot?: BotRecord | null },
): ConversationTurn[] {
  const out: ConversationTurn[] = [];
  for (const row of rows) {
    out.push({
      id: `u-${row.id}`,
      role: "user",
      text: row.userPrompt,
      createdAtMs: row.createdAtMs,
    });
    const isBotSpeaker = row.speaker?.kind === "bot" || Boolean(ctx.bot && !ctx.bot.isMainBrain);
    const speakerName =
      row.speaker?.kind === "bot"
        ? (row.speaker.botName ?? ctx.bot?.name ?? "Bot")
        : isBotSpeaker
          ? (ctx.bot?.name ?? "Bot")
          : "Silan";
    const rawHandle = row.speaker?.botHandle ?? ctx.bot?.handle;
    const speakerHandle =
      isBotSpeaker && rawHandle
        ? rawHandle.startsWith("@")
          ? rawHandle
          : `@${rawHandle}`
        : undefined;
    const mode: "model" | "local_context_only" =
      row.mode ?? (row.provider && row.modelId ? "model" : "local_context_only");
    const citations = Array.isArray(row.citations) ? row.citations : [];

    out.push({
      id: row.id,
      role: "agent",
      speaker: speakerName,
      speakerHandle,
      speakerBotId: isBotSpeaker ? (row.speaker?.botId ?? ctx.bot?.id ?? null) : null,
      turnSpaceId: ctx.spaceId,
      speakerHarness: row.speaker?.harness ?? ("harness" in row ? row.harness : undefined),
      liveMode: mode,
      isRole: isBotSpeaker,
      content:
        mode === "local_context_only"
          ? {
              kind: "local-context",
              citationCount: citations.length,
              catalogCount: 0,
            }
          : {
              kind: "answer",
              text: row.assistantReply,
            },
      citations,
      l1Count: 0,
      turnWeight: row.turnWeight,
      createdAtMs: row.createdAtMs,
    });
  }
  return out;
}

export function buildQuickSummonTurn(
  res: QuickSummonResponse,
): Extract<ConversationTurn, { role: "agent" }> {
  const citations = (res.citations ?? []).map((c) => ({
    id: c.id,
    title: c.title,
    scope: "global" as const,
    evidenceQuote: c.excerpt,
  }));
  const isLocal = res.status !== "model";
  return {
    id: `qs-${Date.now()}`,
    role: "agent",
    speaker: "Silan",
    speakerBotId: null,
    turnSpaceId: null,
    liveMode: isLocal ? "local_context_only" : "model",
    isRole: false,
    content: isLocal
      ? {
          kind: "local-context",
          citationCount: citations.length,
          catalogCount: 0,
          isOneShotAsk: true,
        }
      : {
          kind: "answer",
          text: res.replyText ?? "",
        },
    citations,
    l1Count: 0,
    createdAtMs: Date.now(),
  };
}

export function buildMountedSpacesIndex(
  spaceBotsBySpace: Record<string, DaemonSpaceBot[]>,
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [spaceId, list] of Object.entries(spaceBotsBySpace)) {
    for (const sb of list) {
      if (sb.status === "muted") continue;
      if (!out[sb.botId]) out[sb.botId] = [];
      if (!out[sb.botId].includes(spaceId)) out[sb.botId].push(spaceId);
    }
  }
  return out;
}
