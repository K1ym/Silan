import {
  buildBotSystemFraming,
  buildSpeakerAttribution,
  resolveTurnSpeaker,
} from "../../../packages/cognition/src/index.ts";
import {
  attenuateBotDisclosurePolicy,
  type Bot,
  type BotDisclosurePolicy,
  type MemoryCallerMode,
  type Space,
  type SpaceBot,
  type SpeakerAttribution,
} from "../../../packages/contracts/src/index.ts";
import {
  getMemoryLifecycleTargetMetaInDb,
  type MemoryAccessContext,
} from "../../../packages/memory/src/index.ts";
import type { ModelStreamHandle, ModelTurnResult } from "../../../packages/ports/src/model/index.ts";
import { deriveActorId, isReservedCompartmentId, isUnrestrictedHuman, resolveAuthorizedSpaceId } from "./route-helpers.ts";
import type { DaemonRouterDeps } from "./routes.ts";
import { isBotCompartmentShredded, isSpaceCompartmentShredded } from "./runtime-basis.ts";
import { formatSseFrame, type buildTurnRedactor } from "./runtime-tools.ts";
import { collectDaemonExcludedState } from "./store-ext.ts";
import type { DaemonAuthContext } from "./types.ts";

export interface PreparedSpaceTurnSpeaker {
  kind: "silan" | "bot";
  bot: Bot | null;
  spaceBot: SpaceBot | null;
  autoAttached: boolean;
  matchedMention?: string;
  mentions: string[];
  speaker: SpeakerAttribution;
  memoryCtx: MemoryAccessContext;
  botFraming: string | null;
  effectiveProvider?: string;
  effectiveModelId?: string;
  effectiveDisclosure: BotDisclosurePolicy | null;
}

/**
 * Collects live memory exclusions across ALL callers:
 * - Always excludes every shredded & Hold-gated `ShredPending` compartment (Spaces, Bots, global)
 *   AND every shredded / `ShredPending` Bot ID (blocking `scope: "botInSpace"` rows inside Space compartments).
 * - When `callerMode === "silan_brain"`, also excludes `!shareWithBrain` Bot compartments.
 */
export function collectLiveMemoryExclusions(
  deps: DaemonRouterDeps,
  opts?: { callerMode?: MemoryCallerMode },
): { excludedCompartmentIds?: string[]; excludedBotIds?: string[] } {
  const excludedState = collectDaemonExcludedState(deps.store.getDatabase());
  const cmpSet = new Set<string>(excludedState.compartmentIds);
  const botSet = new Set<string>(excludedState.botIds);

  for (const p of deps.store.listPendingShredCompartments()) {
    cmpSet.add(p.compartmentId);
  }
  for (const sp of deps.store.listSpaces({ includeArchived: true })) {
    if (isSpaceCompartmentShredded(deps, sp)) {
      cmpSet.add(sp.compartmentId);
    }
  }
  for (const bot of deps.store.bots.listBots({ includeArchived: true })) {
    if (isBotCompartmentShredded(deps, bot)) {
      cmpSet.add(bot.compartmentId);
      botSet.add(bot.id);
    }
  }
  if (opts?.callerMode === "silan_brain") {
    for (const cmpId of deps.store.bots.getExcludedBotCompartmentIds()) {
      cmpSet.add(cmpId);
    }
  }
  return {
    excludedCompartmentIds: cmpSet.size > 0 ? [...cmpSet] : undefined,
    excludedBotIds: botSet.size > 0 ? [...botSet] : undefined,
  };
}

/**
 * Shared fail-closed authorization & disclosure builder for all memory read endpoints
 * (`GET/POST /api/memory/window`, `POST /api/memory/search`, `GET /api/memory/:id`, `/evidence`).
 */
export function resolveMemoryReadAccess(
  deps: DaemonRouterDeps,
  auth: DaemonAuthContext,
  params: {
    spaceId?: string | null;
    conversationId?: string | null;
    botId?: string | null;
    callerMode?: MemoryCallerMode;
    allowCrossSpace?: boolean;
    includeArchived?: boolean;
    targetSpaceIds?: readonly string[];
    disclosedMemoryIds?: readonly string[];
    disclosedCompartmentIds?: readonly string[];
    validAtMs?: number;
    asOfRecordedMs?: number;
  },
): { ok: true; ctx: MemoryAccessContext; effectiveBotDisclosure?: BotDisclosurePolicy | null } | { ok: false; status: 400 | 403 | 404 | 410; error: string } {
  if (params.disclosedCompartmentIds?.some((cmp) => isReservedCompartmentId(cmp))) {
    return { ok: false, status: 403, error: "ReservedCompartmentId: isolated/system compartments cannot be disclosed" };
  }
  const unrestricted = isUnrestrictedHuman(auth);
  const hasPrivilegedFlag = Boolean(
    params.allowCrossSpace ||
      params.callerMode === "silan_brain" ||
      (params.disclosedMemoryIds && params.disclosedMemoryIds.length > 0) ||
      (params.disclosedCompartmentIds && params.disclosedCompartmentIds.length > 0),
  );
  if (hasPrivilegedFlag && !unrestricted) {
    return {
      ok: false,
      status: 403,
      error: "CrossSpaceAccessDenied: privileged memory governance requires unrestricted human authority",
    };
  }
  if (params.callerMode === "bot" && !params.botId) {
    return { ok: false, status: 400, error: "BotIdRequired: callerMode 'bot' requires a botId" };
  }

  const scopeCheck = resolveAuthorizedSpaceId(auth, params.spaceId);
  if (!scopeCheck.ok) return scopeCheck;

  if (scopeCheck.spaceId) {
    const space = deps.store.getSpace(scopeCheck.spaceId);
    if (space && isSpaceCompartmentShredded(deps, space)) {
      return {
        ok: false,
        status: 410,
        error: `CompartmentShredded: space '${space.id}' was crypto-shredded`,
      };
    }
  }

  let shareOwnPrivateInSpaces = true;
  let effectiveBotDisclosure: BotDisclosurePolicy | null = null;
  if (params.botId) {
    const bot = deps.store.bots.getBot(params.botId);
    if (!unrestricted) {
      if (!scopeCheck.spaceId) {
        return { ok: false, status: 403, error: "BotAccessDenied: bot memory access requires a mounted space" };
      }
      const mounted = deps.store.bots
        .listSpaceBots(scopeCheck.spaceId)
        .find((sb) => sb.botId === params.botId && sb.status === "active");
      if (!mounted || !bot || isBotCompartmentShredded(deps, bot) || bot.lifecycleState === "archived") {
        return { ok: false, status: 403, error: "BotAccessDenied: bot is not actively mounted in authorized space" };
      }
      effectiveBotDisclosure = attenuateBotDisclosurePolicy(bot.disclosurePolicy, mounted.disclosureOverride);
      shareOwnPrivateInSpaces = effectiveBotDisclosure.shareOwnPrivateInSpaces;
    } else if (bot) {
      if (isBotCompartmentShredded(deps, bot)) {
        return { ok: false, status: 410, error: `CompartmentShredded: bot '${bot.id}' was crypto-shredded` };
      }
      const mounted = scopeCheck.spaceId
        ? deps.store.bots.listSpaceBots(scopeCheck.spaceId).find((sb) => sb.botId === bot.id)
        : undefined;
      effectiveBotDisclosure = attenuateBotDisclosurePolicy(bot.disclosurePolicy, mounted?.disclosureOverride);
      shareOwnPrivateInSpaces = effectiveBotDisclosure.shareOwnPrivateInSpaces;
    } else if (params.callerMode === "bot") {
      return { ok: false, status: 404, error: `BotNotFound: '${params.botId}'` };
    }
  }

  const explicitGrantCount =
    (unrestricted ? (params.disclosedMemoryIds?.length ?? 0) : 0) +
    (unrestricted ? (params.disclosedCompartmentIds?.length ?? 0) : 0);
  if (params.callerMode === "bot" && params.botId && effectiveBotDisclosure && explicitGrantCount > 0) {
    try {
      deps.kernel.chargeSourceDisclosure(
        `bot_disclosure:${params.botId}:${scopeCheck.spaceId ?? "direct"}`,
        explicitGrantCount * 64,
        effectiveBotDisclosure.maxDisclosureBits,
      );
    } catch (err) {
      return { ok: false, status: 403, error: err instanceof Error ? err.message : "DisclosureBudgetExceeded" };
    }
  }

  const exclusions = collectLiveMemoryExclusions(deps, { callerMode: params.callerMode });
  const ctx: MemoryAccessContext = {
    actorId: deriveActorId(auth),
    spaceId: scopeCheck.spaceId,
    conversationId: params.conversationId ?? null,
    botId: params.botId ?? null,
    callerMode: params.callerMode,
    allowCrossSpace: Boolean(
      params.allowCrossSpace &&
        unrestricted &&
        (params.callerMode !== "bot" || effectiveBotDisclosure?.allowCrossSpaceRecall === true),
    ),
    includeArchived: Boolean(params.includeArchived),
    targetSpaceIds: params.targetSpaceIds,
    shareOwnPrivateInSpaces,
    excludedCompartmentIds: exclusions.excludedCompartmentIds,
    excludedBotIds: exclusions.excludedBotIds,
    grantedMemoryIds: unrestricted ? params.disclosedMemoryIds : undefined,
    grantedCompartmentIds: unrestricted ? params.disclosedCompartmentIds : undefined,
    validAtMs: params.validAtMs,
    asOfRecordedMs: params.asOfRecordedMs,
  };
  return { ok: true, ctx, effectiveBotDisclosure };
}

/**
 * Resolves Space turn speaker (`silan` Brain vs. `@Bot` / explicit `targetBotId`),
 * enforces strict non-escalation for non-unrestricted callers, performs zero-friction `@Bot`
 * auto-attachment only for unrestricted humans, and builds the disclosure-governed `MemoryAccessContext`.
 */
export function prepareSpaceTurnSpeaker(
  deps: DaemonRouterDeps,
  params: {
    space: Space;
    prompt: string;
    conversationId: string;
    actorId: string;
    auth: DaemonAuthContext;
    authorityEpoch: number;
    targetBotId?: string;
    requestedProvider?: string;
    requestedModelId?: string;
    allowCrossSpace?: boolean;
    includeArchived?: boolean;
    disclosedMemoryIds?: readonly string[];
    disclosedCompartmentIds?: readonly string[];
  },
): { ok: true; prepared: PreparedSpaceTurnSpeaker } | { ok: false; error: string; status: 403 | 404 | 409 | 410 } {
  if (params.disclosedCompartmentIds?.some((cmp) => isReservedCompartmentId(cmp))) {
    return { ok: false, status: 403, error: "ReservedCompartmentId: isolated/system compartments cannot be disclosed" };
  }
  const unrestricted = isUnrestrictedHuman(params.auth);
  if (
    (params.allowCrossSpace ||
      (params.disclosedMemoryIds && params.disclosedMemoryIds.length > 0) ||
      (params.disclosedCompartmentIds && params.disclosedCompartmentIds.length > 0)) &&
    !unrestricted
  ) {
    return {
      ok: false,
      status: 403,
      error: "CrossSpaceDisclosureDenied: explicit cross-space/compartment disclosure requires unrestricted human authority",
    };
  }

  const mountedSpaceBots = deps.store.bots.listSpaceBots(params.space.id);
  const mountedIds = new Set(mountedSpaceBots.map((sb) => sb.botId));

  // If explicit targetBotId is given for a shredded Bot, fail closed 410 (for unrestricted) or 403 (for scoped).
  if (params.targetBotId) {
    const rawBot = deps.store.bots.getBot(params.targetBotId);
    if (!unrestricted && (!rawBot || !mountedIds.has(rawBot.id))) {
      return { ok: false, status: 403, error: "BotAccessDenied: bot is not mounted in this space" };
    }
    if (rawBot && isBotCompartmentShredded(deps, rawBot)) {
      return { ok: false, status: 410, error: `CompartmentShredded: bot '${rawBot.id}' was crypto-shredded` };
    }
  }

  // Non-unrestricted callers can ONLY invoke already-mounted active non-shredded SpaceBots (never global bots!).
  const candidateBots = deps.store.bots
    .listBots({ includeArchived: true })
    .filter((b) => !isBotCompartmentShredded(deps, b))
    .filter((b) => (unrestricted ? true : mountedIds.has(b.id)));

  const resolvedRes = resolveTurnSpeaker({
    message: params.prompt,
    explicitBotId: params.targetBotId,
    allBots: candidateBots,
    mountedSpaceBots,
  });
  if (!resolvedRes.ok) return resolvedRes;

  const resolved = resolvedRes.resolved;
  if (resolved.kind === "silan") {
    const provider = params.requestedProvider ?? deps.defaultModel?.provider;
    const modelId = params.requestedModelId ?? deps.defaultModel?.modelId;
    const exclusions = collectLiveMemoryExclusions(deps, {
      callerMode: unrestricted ? "silan_brain" : undefined,
    });
    const memoryCtx: MemoryAccessContext = {
      actorId: params.actorId,
      spaceId: params.space.id,
      conversationId: params.conversationId,
      botId: null,
      // Only unrestricted human authority invokes All-Knowing Silan Brain across Bot compartments.
      callerMode: unrestricted ? "silan_brain" : undefined,
      includeAllBots: unrestricted,
      allowCrossSpace: Boolean(params.allowCrossSpace && unrestricted),
      includeArchived: Boolean(params.includeArchived),
      excludedCompartmentIds: exclusions.excludedCompartmentIds,
      excludedBotIds: exclusions.excludedBotIds,
      grantedMemoryIds: unrestricted ? params.disclosedMemoryIds : undefined,
      grantedCompartmentIds: unrestricted ? params.disclosedCompartmentIds : undefined,
    };
    return {
      ok: true,
      prepared: {
        kind: "silan",
        bot: null,
        spaceBot: null,
        autoAttached: false,
        mentions: resolved.mentions,
        speaker: buildSpeakerAttribution({ provider, model: modelId }),
        memoryCtx,
        botFraming: null,
        effectiveProvider: provider,
        effectiveModelId: modelId,
        effectiveDisclosure: null,
      },
    };
  }

  let spaceBot = resolved.spaceBot;
  if (resolved.needsAutoAttach && !unrestricted) {
    return {
      ok: false,
      status: 403,
      error: "SovereignGateDenied: auto-attaching global bots requires unrestricted human authority",
    };
  }

  const effectiveDisclosure = attenuateBotDisclosurePolicy(
    resolved.bot.disclosurePolicy,
    spaceBot?.disclosureOverride,
  );
  const grantedMemoryIds = unrestricted ? params.disclosedMemoryIds : undefined;
  const grantedCompartmentIds = unrestricted ? params.disclosedCompartmentIds : undefined;

  // Charge UN-CLAMPED Ring-0 disclosure budget BEFORE mutating space_bots on auto-attach!
  const explicitGrantCount = (grantedMemoryIds?.length ?? 0) + (grantedCompartmentIds?.length ?? 0);
  if (explicitGrantCount > 0) {
    try {
      deps.kernel.chargeSourceDisclosure(
        `bot_disclosure:${resolved.bot.id}:${params.space.id}`,
        explicitGrantCount * 64,
        effectiveDisclosure.maxDisclosureBits,
      );
    } catch (err) {
      return {
        ok: false,
        status: 403,
        error: err instanceof Error ? err.message : "DisclosureBudgetExceeded",
      };
    }
  }

  let autoAttached = false;
  if (resolved.needsAutoAttach) {
    spaceBot = deps.store.bots.attachBotToSpace(
      params.space.id,
      { botId: resolved.bot.id, status: "active", autoAttached: true },
      params.authorityEpoch,
    );
    autoAttached = true;
  }

  const provider =
    params.requestedProvider ?? spaceBot?.providerOverride ?? resolved.bot.defaultProvider ?? deps.defaultModel?.provider;
  const modelId =
    params.requestedModelId ?? spaceBot?.modelOverride ?? resolved.bot.defaultModel ?? deps.defaultModel?.modelId;
  const allowBotCrossSpace = Boolean(
    effectiveDisclosure.allowCrossSpaceRecall && params.allowCrossSpace && unrestricted,
  );

  const botExclusions = collectLiveMemoryExclusions(deps, { callerMode: "bot" });
  const memoryCtx: MemoryAccessContext = {
    actorId: params.actorId,
    spaceId: params.space.id,
    conversationId: params.conversationId,
    botId: resolved.bot.id,
    callerMode: "bot",
    includeAllBots: false,
    shareOwnPrivateInSpaces: effectiveDisclosure.shareOwnPrivateInSpaces,
    allowCrossSpace: allowBotCrossSpace,
    includeArchived: Boolean(params.includeArchived),
    excludedCompartmentIds: botExclusions.excludedCompartmentIds,
    excludedBotIds: botExclusions.excludedBotIds,
    grantedMemoryIds,
    grantedCompartmentIds,
  };

  return {
    ok: true,
    prepared: {
      kind: "bot",
      bot: resolved.bot,
      spaceBot,
      autoAttached,
      matchedMention: resolved.matchedMention,
      mentions: resolved.mentions,
      speaker: buildSpeakerAttribution({ bot: resolved.bot, spaceBot, provider, model: modelId }),
      memoryCtx,
      botFraming: buildBotSystemFraming({ bot: resolved.bot, spaceBot, spaceName: params.space.name }),
      effectiveProvider: provider,
      effectiveModelId: modelId,
      effectiveDisclosure,
    },
  };
}

/** Filters turn tools against Bot toolWhitelist and attenuated capCeiling/capPreset allowFileWrite. */
export function filterToolsForBot<T extends { name: string; requiresFileWrite?: boolean }>(
  baseTools: readonly T[],
  bot: Bot,
  spaceBot?: SpaceBot | null,
): T[] {
  const allowWrite = spaceBot ? spaceBot.capCeiling.allowFileWrite : bot.capPreset.allowFileWrite;
  let out = allowWrite ? [...baseTools] : baseTools.filter((t) => !t.requiresFileWrite);
  if (bot.toolWhitelist.length > 0) {
    const wl = new Set(bot.toolWhitelist);
    out = out.filter((t) => wl.has(t.name));
  }
  return out;
}

/** Filters Space turn tools against Bot toolWhitelist and attenuated capCeiling.allowFileWrite. */
export function filterToolsForPreparedSpeaker<T extends { name: string; requiresFileWrite?: boolean }>(
  baseTools: readonly T[],
  prepared: PreparedSpaceTurnSpeaker,
): T[] {
  if (prepared.kind !== "bot" || !prepared.bot) return [...baseTools];
  return filterToolsForBot(baseTools, prepared.bot, prepared.spaceBot);
}

/** Collects all compartment IDs referenced by explicit disclosure grants AND implicitly assembled L0/L1 context. */
export function collectDisclosedCompartmentIds(
  deps: DaemonRouterDeps,
  disclosedCompartmentIds?: readonly string[],
  disclosedMemoryIds?: readonly string[],
  l0Entries?: readonly { compartmentId: string }[],
  l1Items?: readonly { id: string }[],
): string[] {
  const cmps = new Set<string>(disclosedCompartmentIds ?? []);
  for (const e of l0Entries ?? []) cmps.add(e.compartmentId);
  const idsToLookup = new Set<string>(disclosedMemoryIds ?? []);
  for (const item of l1Items ?? []) idsToLookup.add(item.id);
  if (idsToLookup.size > 0) {
    const db = deps.memoryStore.getDatabase();
    for (const mid of idsToLookup) {
      const meta = getMemoryLifecycleTargetMetaInDb(db, mid);
      if (meta) cmps.add(meta.compartmentId);
    }
  }
  return [...cmps];
}

export function createLinkedTurnAbort(parentSignal?: AbortSignal): { controller: AbortController; cleanup: () => void } {
  const controller = new AbortController();
  if (!parentSignal) return { controller, cleanup: () => {} };
  if (parentSignal.aborted) {
    controller.abort(parentSignal.reason);
    return { controller, cleanup: () => {} };
  }
  const onAbort = () => controller.abort(parentSignal.reason);
  parentSignal.addEventListener("abort", onAbort, { once: true });
  return { controller, cleanup: () => parentSignal.removeEventListener("abort", onAbort) };
}

/**
 * Shared SSE stream pipe enforcing mid-stream RunBasis/crypto-shred checks BEFORE emitting deltas
 * or flushing tails, allowlist filtering of model-emitted tool calls, and split-chunk secret redaction.
 */
export function createGuardedTurnSseResponse(params: {
  handle: ModelStreamHandle;
  safeMeta: Record<string, unknown>;
  turnRedactor: ReturnType<typeof buildTurnRedactor>;
  allowedToolNames: ReadonlySet<string>;
  checkBasis: () => { ok: true } | { ok: false; status: number; payload: Record<string, unknown> };
  commit: (replyText: string) => { ok: true } | { ok: false; status: number; payload: Record<string, unknown> };
  onInvalidate: () => void;
  onFinally: () => void;
  formatError: (err: unknown, rawMessage: string) => Record<string, unknown>;
  buildDonePayload: (safeResult: ModelTurnResult) => Record<string, unknown>;
}): Response {
  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        controller.enqueue(enc.encode(formatSseFrame("meta", params.safeMeta)));
        for await (const ev of params.handle.events) {
          if (ev.type === "text_delta" || ev.type === "thinking_delta" || ev.type === "tool_call") {
            const basis = params.checkBasis();
            if (!basis.ok) {
              params.onInvalidate();
              controller.enqueue(enc.encode(formatSseFrame("error", { ...basis.payload, status: basis.status })));
              break;
            }
            if (ev.type === "text_delta") {
              const safeDelta = params.turnRedactor.pushText(ev.delta);
              if (safeDelta) controller.enqueue(enc.encode(formatSseFrame("text_delta", { delta: safeDelta })));
            } else if (ev.type === "thinking_delta") {
              const safeThink = params.turnRedactor.pushThinking(ev.delta);
              if (safeThink) controller.enqueue(enc.encode(formatSseFrame("thinking_delta", { delta: safeThink })));
            } else if (params.allowedToolNames.has(ev.toolCall.name)) {
              controller.enqueue(
                enc.encode(formatSseFrame("tool_call", { toolCall: params.turnRedactor.redactUnknown(ev.toolCall) })),
              );
            }
          } else if (ev.type === "done") {
            const rawSafeResult = params.turnRedactor.redactUnknown(ev.result);
            const safeResult: ModelTurnResult = {
              ...rawSafeResult,
              toolCalls: rawSafeResult.toolCalls.filter((tc) => params.allowedToolNames.has(tc.name)),
            };
            const committed = params.commit(safeResult.text);
            if (!committed.ok) {
              params.onInvalidate();
              controller.enqueue(enc.encode(formatSseFrame("error", { ...committed.payload, status: committed.status })));
              break;
            }
            const tailThink = params.turnRedactor.flushThinking();
            if (tailThink) controller.enqueue(enc.encode(formatSseFrame("thinking_delta", { delta: tailThink })));
            const tailText = params.turnRedactor.flushText();
            if (tailText) controller.enqueue(enc.encode(formatSseFrame("text_delta", { delta: tailText })));
            controller.enqueue(enc.encode(formatSseFrame("done", params.buildDonePayload(safeResult))));
          } else if (ev.type === "error") {
            const basis = params.checkBasis();
            if (!basis.ok) {
              params.onInvalidate();
              controller.enqueue(enc.encode(formatSseFrame("error", { ...basis.payload, status: basis.status })));
              break;
            }
            const tailText = params.turnRedactor.flushText();
            if (tailText) controller.enqueue(enc.encode(formatSseFrame("text_delta", { delta: tailText })));
            controller.enqueue(
              enc.encode(formatSseFrame("error", params.formatError(new Error(ev.errorMessage), ev.errorMessage))),
            );
          }
        }
      } catch (err) {
        const basis = params.checkBasis();
        if (!basis.ok) {
          controller.enqueue(enc.encode(formatSseFrame("error", { ...basis.payload, status: basis.status })));
        } else {
          const rawMsg = err instanceof Error ? err.message : "StreamFailed";
          controller.enqueue(enc.encode(formatSseFrame("error", params.formatError(err, rawMsg))));
        }
      } finally {
        params.turnRedactor.clear();
        params.onFinally();
        controller.close();
      }
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" },
  });
}
