import type {
  BotDisclosurePolicy,
  MemoryScope,
  ShredCompartmentResponse,
} from "@/api/silanTypes";
import {
  MAIN_BRAIN_PERSONA,
  type ActiveAppView,
  type BotRecord,
  type CompareDocInput,
  type ConversationTurn,
  type Persona,
  type SessionThreadSummary,
  type SpaceItem,
  type TurnSaveMeta,
} from "@/types/domain";

export function botRecordToPersona(bot: BotRecord): Persona {
  if (bot.isMainBrain) return MAIN_BRAIN_PERSONA;
  return {
    id: bot.id,
    botId: bot.id,
    handle: bot.handle,
    harness: bot.defaultHarness,
    name: bot.name,
    roleLabel: bot.disclosureLabel,
    monogram: bot.monogram ?? bot.name.slice(0, 1).toUpperCase(),
    isRole: true,
    blindReview: bot.blindReview,
    isolationNote: bot.specialty,
  };
}

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true
  );
}

export function readInitialQuery(): {
  view: ActiveAppView;
  spaceId: string | null;
  compare: boolean;
  onboarding: boolean;
  cmdk: boolean;
} {
  if (typeof window === "undefined") {
    return { view: "home", spaceId: null, compare: false, onboarding: false, cmdk: false };
  }
  const raw = window.location.search || window.location.hash.replace(/^#/, "?");
  const params = new URLSearchParams(raw);
  const rawView = params.get("view");
  const validViews: ActiveAppView[] = ["home", "space", "now", "knowledge", "bots", "settings"];
  const view = validViews.includes(rawView as ActiveAppView) ? (rawView as ActiveAppView) : "home";
  const rawSpace = params.get("space")?.trim() || null;
  return {
    view,
    spaceId: rawSpace,
    compare: params.get("compare") === "1",
    onboarding: params.get("onboarding") === "1",
    cmdk: params.get("cmdk") === "1",
  };
}

export function buildFullDisclosurePolicy(
  target: BotRecord,
  patch: {
    shareWithBrain?: boolean;
    shareOwnPrivateInSpaces?: boolean;
    allowCrossSpaceRecall?: boolean;
  },
): BotDisclosurePolicy {
  return {
    shareWithBrain: patch.shareWithBrain ?? target.discloseToBrain,
    shareOwnPrivateInSpaces: patch.shareOwnPrivateInSpaces ?? (target.shareOwnPrivateInSpaces ?? true),
    allowCrossSpaceRecall: patch.allowCrossSpaceRecall ?? target.crossSpaceFacts,
    maxDisclosureBits: target.maxDisclosureBits ?? 4096,
  };
}

export function applyPolicyToBot(bot: BotRecord, policy: BotDisclosurePolicy): BotRecord {
  const blind = !policy.shareOwnPrivateInSpaces && !policy.allowCrossSpaceRecall;
  return {
    ...bot,
    discloseToBrain: policy.shareWithBrain,
    shareOwnPrivateInSpaces: policy.shareOwnPrivateInSpaces,
    crossSpaceFacts: policy.allowCrossSpaceRecall,
    maxDisclosureBits: policy.maxDisclosureBits,
    blindReview: blind,
    disclosureLabel: `${policy.shareWithBrain ? "主脑可知" : "主脑不可见（隐私退出）"} · ${
      policy.allowCrossSpaceRecall ? "可跨空间引用" : "仅当前空间"
    }`,
  };
}

export function mergeHydratedBots(
  incoming: BotRecord[],
  writeMeta: Record<string, { epoch: number; policy: BotDisclosurePolicy }>,
  refreshStartEpoch: number,
  activeChains: Record<string, Promise<unknown>>,
): BotRecord[] {
  return incoming.map((bot) => {
    const meta = writeMeta[bot.id];
    if (meta && (meta.epoch > refreshStartEpoch || Boolean(activeChains[bot.id]))) {
      return applyPolicyToBot(bot, meta.policy);
    }
    return bot;
  });
}

export function interpretShredOutcome(res: ShredCompartmentResponse): { ok: boolean; message: string } {
  const heldCount = res.pendingHoldRecordIds?.length ?? 0;
  if (!res.kekDestroyed || res.pendingShredRecorded || heldCount > 0) {
    return {
      ok: false,
      message: `隔离舱 ${res.compartmentId} 存在 ${heldCount || "未解除"} 条冻结保全：密钥尚未销毁，已登记待碎队列（保全解除后自动完成）`,
    };
  }
  return {
    ok: true,
    message: `已执行 Ring-0 不可逆物理碎钥：${res.compartmentId}（密钥已销毁，关联投影已彻底清除）`,
  };
}

export function resolveChatMemoryTarget(
  persona: Persona,
  effectiveSpaceId: string | null,
  spaces: SpaceItem[],
  bots: BotRecord[],
  turnMeta?: TurnSaveMeta,
):
  | { ok: true; scope: MemoryScope; scopeLabel: string; spaceId: string | null; botId: string | null }
  | { ok: false; message: string } {
  const targetSpaceId =
    turnMeta && "spaceId" in turnMeta ? (turnMeta.spaceId ?? null) : effectiveSpaceId;
  const spaceName = targetSpaceId
    ? (spaces.find((s) => s.id === targetSpaceId)?.name ?? targetSpaceId)
    : undefined;

  if (turnMeta) {
    if (turnMeta.botId) {
      const bot = bots.find((b) => !b.isMainBrain && b.id === turnMeta.botId);
      if (!bot) {
        return { ok: false, message: "该回复所属 Bot 未注册，已阻止跨舱写入全局记忆" };
      }
      if (bot.lifecycleState === "archived") {
        return { ok: false, message: `「${bot.name}」已归档，请先唤醒后再写入其私有记忆舱` };
      }
      return targetSpaceId
        ? {
            ok: true,
            scope: "botInSpace",
            scopeLabel: `${bot.name} @ ${spaceName ?? targetSpaceId}`,
            spaceId: targetSpaceId,
            botId: bot.id,
          }
        : {
            ok: true,
            scope: "bot",
            scopeLabel: `Bot 私有舱 · ${bot.name}`,
            spaceId: null,
            botId: bot.id,
          };
    }
    if (turnMeta.isRole) {
      return { ok: false, message: "该回复所属角色未匹配已注册 Bot 私有舱，已阻止跨舱写入全局记忆" };
    }
    return targetSpaceId
      ? { ok: true, scope: "space", scopeLabel: spaceName ?? targetSpaceId, spaceId: targetSpaceId, botId: null }
      : { ok: true, scope: "global", scopeLabel: "全局原则", spaceId: null, botId: null };
  }

  const matchedBot = persona.isRole
    ? bots.find(
        (b) =>
          !b.isMainBrain &&
          b.lifecycleState !== "archived" &&
          (b.id === persona.botId || b.id === persona.id || b.personaId === persona.id),
      )
    : null;
  if (persona.isRole && !matchedBot) {
    return { ok: false, message: "当前角色未匹配已注册 Bot 私有舱，已阻止跨舱写入全局记忆" };
  }
  if (matchedBot) {
    return targetSpaceId
      ? {
          ok: true,
          scope: "botInSpace",
          scopeLabel: `${matchedBot.name} @ ${spaceName ?? targetSpaceId}`,
          spaceId: targetSpaceId,
          botId: matchedBot.id,
        }
      : {
          ok: true,
          scope: "bot",
          scopeLabel: `Bot 私有舱 · ${matchedBot.name}`,
          spaceId: null,
          botId: matchedBot.id,
        };
  }
  return targetSpaceId
    ? { ok: true, scope: "space", scopeLabel: spaceName ?? targetSpaceId, spaceId: targetSpaceId, botId: null }
    : { ok: true, scope: "global", scopeLabel: "全局原则", spaceId: null, botId: null };
}

export function slugifyIdentifier(raw: string, fallback: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  return cleaned || fallback;
}

export function mergeSessionThreads(
  persistedThreads: readonly SessionThreadSummary[],
  localThreads: readonly SessionThreadSummary[],
): SessionThreadSummary[] {
  const byConv = new Map<string, SessionThreadSummary>();
  for (const pt of persistedThreads) byConv.set(pt.conversationId ?? pt.id, pt);
  const merged: SessionThreadSummary[] = [...persistedThreads];
  for (const lt of localThreads) {
    if (!byConv.has(lt.conversationId ?? lt.id)) merged.push(lt);
  }
  merged.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  return merged.slice(0, 30);
}

export function upsertLocalThreadEntry(
  prev: readonly SessionThreadSummary[],
  params: { id: string; promptText: string; speaker: Persona; turns: ConversationTurn[] },
): SessionThreadSummary[] {
  const title = params.promptText.replace(/\s+/g, " ").trim().slice(0, 28) || "单次提问";
  const entry: SessionThreadSummary = {
    id: params.id,
    title: prev.find((x) => x.id === params.id)?.title ?? title,
    scopeKind: "local",
    spaceId: null,
    persona: params.speaker,
    turns: params.turns,
    persisted: false,
    turnsLoaded: true,
    updatedAtMs: Date.now(),
  };
  return [entry, ...prev.filter((x) => x.id !== params.id)].slice(0, 12);
}

export function buildCompareDocsPrompt(docs: [CompareDocInput, CompareDocInput]): string {
  return [
    "请对照以下两篇文档，找出核心共识、张力与可执行下一步：",
    `1. 《${docs[0].title}》（${docs[0].spaceName}）：${docs[0].excerpt}`,
    `2. 《${docs[1].title}》（${docs[1].spaceName}）：${docs[1].excerpt}`,
  ].join("\n");
}

export function extractTurnNoteDraft(
  turn: Extract<ConversationTurn, { role: "agent" }>,
): { title: string; bodyText: string } | null {
  const bodyText =
    turn.content.kind === "answer"
      ? turn.content.text
      : turn.citations.map((c) => `· ${c.title}：${c.evidenceQuote}`).join("\n");
  if (!bodyText.trim()) return null;
  const timeLabel = new Date(turn.createdAtMs).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
  });
  return { title: `对话摘录 · ${turn.speaker}（${timeLabel}）`, bodyText };
}
