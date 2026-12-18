import type { Bot, SpaceBot, SpeakerAttribution } from "../../contracts/src/index.ts";

const MENTION_RX =
  /(?:^|[\s([{"'（【《「，。！？；：、,:;!?])@([^\s@()[\]{}"'<>（）【】《》「」“”‘’，。！？；：、,:;!?]{1,64})/gu;

/**
 * Extracts deduplicated `@handle` / `@name` bot mentions from a user message while
 * ignoring email addresses (requires start-of-string or whitespace/punctuation before `@`,
 * and strips trailing sentence periods/ellipses while preserving internal dots).
 */
export function extractBotMentions(message: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const match of message.matchAll(MENTION_RX)) {
    const raw = (match[1] ?? "").trim().replace(/[.…]+$/u, "");
    if (!raw) continue;
    const key = raw.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(raw);
    }
  }
  return out;
}

export type ResolvedTurnSpeaker =
  | {
      kind: "silan";
      mentions: string[];
    }
  | {
      kind: "bot";
      bot: Bot;
      spaceBot: SpaceBot | null;
      needsAutoAttach: boolean;
      matchedMention?: string;
      mentions: string[];
    };

/**
 * Resolves who should answer a Space turn:
 *  - Explicit `targetBotId` wins when supplied;
 *  - Otherwise scans `@mention` tokens in order, preferring already-mounted active Space Bots
 *    and falling back to any active global Bot (marking `needsAutoAttach: true` for zero-friction summoning);
 *  - Falls back to All-Knowing Silan Brain (`kind: "silan"`).
 */
export function resolveTurnSpeaker(params: {
  message: string;
  explicitBotId?: string;
  allBots: readonly Bot[];
  mountedSpaceBots?: readonly SpaceBot[];
}): { ok: true; resolved: ResolvedTurnSpeaker } | { ok: false; error: string; status: 404 | 409 } {
  const mentions = extractBotMentions(params.message);
  const mountedByBotId = new Map<string, SpaceBot>();
  for (const sb of params.mountedSpaceBots ?? []) {
    mountedByBotId.set(sb.botId, sb);
  }

  if (params.explicitBotId) {
    const bot = params.allBots.find((b) => b.id === params.explicitBotId);
    if (!bot) return { ok: false, error: `BotNotFound: '${params.explicitBotId}'`, status: 404 };
    if (bot.lifecycleState === "archived") {
      return { ok: false, error: `BotArchived: wake bot '${bot.id}' before invoking`, status: 409 };
    }
    const mounted = mountedByBotId.get(bot.id) ?? null;
    if (mounted && mounted.status === "muted") {
      return { ok: false, error: `SpaceBotMuted: bot '${bot.id}' is muted in this space`, status: 409 };
    }
    return {
      ok: true,
      resolved: {
        kind: "bot",
        bot,
        spaceBot: mounted,
        needsAutoAttach: mounted === null,
        mentions,
      },
    };
  }

  if (mentions.length === 0) {
    return { ok: true, resolved: { kind: "silan", mentions } };
  }

  const activeBots = params.allBots.filter((b) => b.lifecycleState === "active");
  const matchBot = (token: string, candidates: readonly Bot[]): Bot | undefined => {
    const lower = token.toLowerCase();
    return (
      candidates.find((b) => b.handle.toLowerCase() === lower) ??
      candidates.find((b) => b.name.toLowerCase() === lower) ??
      candidates.find((b) => b.id === token)
    );
  };

  const mountedActiveBots = activeBots.filter((b) => {
    const sb = mountedByBotId.get(b.id);
    return sb !== undefined && sb.status === "active";
  });

  for (const mention of mentions) {
    const mountedHit = matchBot(mention, mountedActiveBots);
    if (mountedHit) {
      return {
        ok: true,
        resolved: {
          kind: "bot",
          bot: mountedHit,
          spaceBot: mountedByBotId.get(mountedHit.id) ?? null,
          needsAutoAttach: false,
          matchedMention: mention,
          mentions,
        },
      };
    }
    const globalHit = matchBot(mention, activeBots);
    if (globalHit) {
      const existing = mountedByBotId.get(globalHit.id) ?? null;
      if (existing && existing.status === "muted") {
        continue;
      }
      return {
        ok: true,
        resolved: {
          kind: "bot",
          bot: globalHit,
          spaceBot: existing,
          needsAutoAttach: existing === null,
          matchedMention: mention,
          mentions,
        },
      };
    }
  }

  return { ok: true, resolved: { kind: "silan", mentions } };
}

/**
 * Dynamic per-turn Bot identity & disclosure framing appended AFTER the static Silan cache prefix.
 */
export function buildBotSystemFraming(params: {
  bot: Bot;
  spaceBot?: SpaceBot | null;
  spaceName?: string;
  disclosureNote?: string;
}): string {
  const lines: string[] = [
    `Active Bot Persona: ${params.bot.name} (@${params.bot.handle}, id=${params.bot.id})`,
  ];
  if (params.bot.discipline) lines.push(`Discipline: ${params.bot.discipline}`);
  if (params.spaceBot?.roleLabel) lines.push(`Role in Space: ${params.spaceBot.roleLabel}`);
  if (params.spaceName) lines.push(`Mounted Space: ${params.spaceName}`);
  lines.push(`Persona Instructions:\n${params.bot.personaPrompt}`);
  lines.push(
    params.disclosureNote ??
      "Disclosure Boundary: You operate under Silan Brain governance. Rely only on your own private compartment, the active Space truth, and explicitly disclosed context; never claim unseen cross-space facts.",
  );
  return lines.join("\n");
}

export function buildSpeakerAttribution(params: {
  bot?: Bot | null;
  spaceBot?: SpaceBot | null;
  provider?: string;
  model?: string;
}): SpeakerAttribution {
  if (!params.bot) {
    return {
      kind: "silan",
      provider: params.provider,
      model: params.model,
      harness: "model",
    };
  }
  return {
    kind: "bot",
    botId: params.bot.id,
    botName: params.bot.name,
    botHandle: params.bot.handle,
    provider: params.provider ?? params.spaceBot?.providerOverride ?? params.bot.defaultProvider,
    model: params.model ?? params.spaceBot?.modelOverride ?? params.bot.defaultModel,
    harness: params.spaceBot?.harnessOverride ?? params.bot.defaultHarness,
  };
}
