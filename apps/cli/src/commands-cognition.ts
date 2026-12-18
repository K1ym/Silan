import path from "node:path";
import { LIVING_SYNTHESIS_SECTIONS, type LivingSynthesis } from "../../../packages/contracts/src/index.ts";
import {
  CliUsageError,
  getMultiFlag,
  getStringFlag,
  hasBoolFlag,
  parseIntFlag,
} from "./argv.ts";
import { readLocalRegularFileUtf8, readStdinText } from "./client.ts";
import type { CommandContext, CommandOutput } from "./commands-core.ts";
import { resolveTargetSpace } from "./commands-sec-fs.ts";
import { buildChatAttachmentsFromPaths } from "./commands-v03-extra.ts";
import {
  readConversationFile,
  validateCursorFilePath,
  writeConversationFileAtomic,
} from "./cursor-store.ts";
import { formatJson, formatKeyValues, formatTable } from "./format.ts";

function renderSynthesisHuman(syn: LivingSynthesis): string {
  const lines: string[] = [`Living Synthesis ${syn.id} (space=${syn.spaceId}, rev=${syn.revision})`];
  for (const sec of LIVING_SYNTHESIS_SECTIONS) {
    const arr = syn[sec];
    lines.push(`\n[${sec}] (${arr.length})`);
    if (arr.length === 0) {
      lines.push("  (empty)");
      continue;
    }
    for (const l of arr) {
      const badge = l.humanStated ? " [humanStated]" : "";
      lines.push(`  - ${l.id}@r${l.revision}#${l.lineHash}${badge}: ${l.text}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

export async function handleSynthesisCommand(ctx: CommandContext, rest: readonly string[]): Promise<CommandOutput> {
  const sub = rest[0] ?? "show";
  const client = ctx.getClient();
  const space = await resolveTargetSpace(ctx);

  if (sub === "show" || sub === "get") {
    const history = hasBoolFlag(ctx.parsed, "history");
    const qs = history ? "?history=true" : "";
    const res = await client.requestJson<{ synthesis: LivingSynthesis | null; history?: LivingSynthesis[] }>(
      "GET",
      `/api/spaces/${encodeURIComponent(space.id)}/synthesis${qs}`,
    );
    if (!res.synthesis) return { data: res, text: "(no Living Synthesis yet)\n" };
    return { data: res, text: renderSynthesisHuman(res.synthesis) };
  }

  if (sub === "resume") {
    const w = parseIntFlag(ctx.parsed, "context-window", 128_000) ?? 128_000;
    const res = await client.requestJson<{ resume: { text: string; revision: number } }>(
      "GET",
      `/api/spaces/${encodeURIComponent(space.id)}/synthesis/resume?contextWindowTokens=${w}`,
    );
    return { data: res, text: `${res.resume.text}\n` };
  }

  if (sub === "create") {
    const fromFile = getStringFlag(ctx.parsed, "from-file");
    let body: Record<string, unknown>;
    if (fromFile) {
      body = JSON.parse(readLocalRegularFileUtf8(fromFile)) as Record<string, unknown>;
    } else if (hasBoolFlag(ctx.parsed, "stdin") || ctx.deps.stdin !== undefined) {
      body = JSON.parse(await readStdinText(ctx.deps)) as Record<string, unknown>;
    } else {
      const quote = getStringFlag(ctx.parsed, "quote") ?? "Human stated via CLI";
      const toDrafts = (vals: string[]) => vals.map((text) => ({ text, evidenceQuote: quote }));
      body = {
        sections: {
          goalAndJudgment: toDrafts(getMultiFlag(ctx.parsed, "goal")),
          verifiedFacts: toDrafts(getMultiFlag(ctx.parsed, "fact")),
          openTensions: toDrafts(getMultiFlag(ctx.parsed, "tension")),
          rejectedOptions: toDrafts(getMultiFlag(ctx.parsed, "rejected")),
          blockersAndNextStep: toDrafts(getMultiFlag(ctx.parsed, "blocker")),
          knownGaps: toDrafts(getMultiFlag(ctx.parsed, "gap")),
        },
      };
    }
    const res = await client.requestJson<{ synthesis: LivingSynthesis }>(
      "POST",
      `/api/spaces/${encodeURIComponent(space.id)}/synthesis`,
      body,
    );
    return { data: res, text: renderSynthesisHuman(res.synthesis) };
  }

  if (sub === "add") {
    const section = getStringFlag(ctx.parsed, "section") ?? "goalAndJudgment";
    const text = getStringFlag(ctx.parsed, "text") ?? rest[1];
    const evidenceQuote = getStringFlag(ctx.parsed, "quote") ?? getStringFlag(ctx.parsed, "evidence");
    if (!text || !evidenceQuote) {
      throw new CliUsageError(
        "Usage: silan synthesis add --space <id> --section <sec> --text <t> --quote <q> [--id <lineId>]",
      );
    }
    const lineId = getStringFlag(ctx.parsed, "id");
    const existing = await client.requestJson<{ synthesis: LivingSynthesis | null }>(
      "GET",
      `/api/spaces/${encodeURIComponent(space.id)}/synthesis`,
    );
    if (!existing.synthesis) {
      const res = await client.requestJson<{ synthesis: LivingSynthesis }>(
        "POST",
        `/api/spaces/${encodeURIComponent(space.id)}/synthesis`,
        { sections: { [section]: [{ ...(lineId ? { id: lineId } : {}), text, evidenceQuote }] } },
      );
      return { data: res, text: renderSynthesisHuman(res.synthesis) };
    }
    const baseRev = parseIntFlag(ctx.parsed, "base-revision") ?? existing.synthesis.revision;
    const res = await client.requestJson<{ synthesis: LivingSynthesis; stats: Record<string, unknown> }>(
      "POST",
      `/api/spaces/${encodeURIComponent(space.id)}/synthesis/revise`,
      {
        expectedBaseRevision: baseRev,
        operations: [{ op: "add", section, ...(lineId ? { id: lineId } : {}), text, evidenceQuote }],
      },
    );
    return { data: res, text: renderSynthesisHuman(res.synthesis) };
  }

  if (sub === "revise") {
    const op = getStringFlag(ctx.parsed, "op");
    const section = getStringFlag(ctx.parsed, "section");
    const lineId = getStringFlag(ctx.parsed, "line");
    const expectedLineHash = getStringFlag(ctx.parsed, "hash");
    if (!op || !section || !lineId || !expectedLineHash || (op !== "update" && op !== "retire")) {
      throw new CliUsageError(
        "Usage: silan synthesis revise --space <id> --op <update|retire> --section <sec> --line <id> --hash <lineHash> [--text <t>] [--quote <q>] [--override]",
      );
    }
    const baseRev = parseIntFlag(ctx.parsed, "base-revision");
    const operation: Record<string, unknown> = { op, section, lineId, expectedLineHash };
    if (op === "update") {
      const text = getStringFlag(ctx.parsed, "text");
      if (!text) throw new CliUsageError("MissingText: --op update requires --text <newText>");
      operation.text = text;
      const quote = getStringFlag(ctx.parsed, "quote");
      if (quote) operation.evidenceQuote = quote;
    } else {
      const reason = getStringFlag(ctx.parsed, "reason");
      if (reason) operation.reason = reason;
    }
    const endpoint = hasBoolFlag(ctx.parsed, "override")
      ? `/api/spaces/${encodeURIComponent(space.id)}/synthesis/override`
      : `/api/spaces/${encodeURIComponent(space.id)}/synthesis/revise`;
    const res = await client.requestJson<{ synthesis: LivingSynthesis; stats: Record<string, unknown> }>(
      "POST",
      endpoint,
      { ...(baseRev !== undefined ? { expectedBaseRevision: baseRev } : {}), operations: [operation] },
    );
    return { data: res, text: renderSynthesisHuman(res.synthesis) };
  }

  throw new CliUsageError("Usage: silan synthesis <show|create|add|revise|resume> --space <id> ...");
}

export async function handleTensionCommand(ctx: CommandContext, rest: readonly string[]): Promise<CommandOutput> {
  const sub = rest[0] ?? "list";
  const client = ctx.getClient();

  if (sub === "list" || sub === "ls") {
    const space = await resolveTargetSpace(ctx);
    const pred = getStringFlag(ctx.parsed, "predicate");
    const qs = pred ? `?predicate=${encodeURIComponent(pred)}` : "";
    const res = await client.requestJson<{
      cards: Array<{ id: string; predicate: string; confidence: number; anchor: string; deNounedSkeleton: string }>;
    }>("GET", `/api/spaces/${encodeURIComponent(space.id)}/tensions${qs}`);
    return {
      data: res,
      text: formatTable(
        ["ID", "PREDICATE", "CONF", "ANCHOR", "SKELETON"],
        res.cards.map((c) => [c.id, c.predicate, c.confidence.toFixed(2), c.anchor, c.deNounedSkeleton]),
      ),
    };
  }

  if (sub === "extract") {
    const space = await resolveTargetSpace(ctx);
    const notes = getMultiFlag(ctx.parsed, "note");
    const anchor = getStringFlag(ctx.parsed, "anchor") ?? "cli-session";
    const quote = getStringFlag(ctx.parsed, "quote");
    const predicate = getStringFlag(ctx.parsed, "predicate");
    const skeleton = getStringFlag(ctx.parsed, "skeleton");
    const maxCards = parseIntFlag(ctx.parsed, "max", 3) ?? 3;

    const body: Record<string, unknown> = { maxCards };
    if (predicate) {
      if (!quote) throw new CliUsageError("MissingQuote: explicit --predicate requires --quote <evidenceQuote>");
      body.candidates = [{ predicate, anchor, evidenceQuote: quote, ...(skeleton ? { deNounedSkeleton: skeleton } : {}) }];
    }
    if (notes.length > 0) {
      body.sessionNotes = notes.map((text) => ({ anchor, text, ...(quote ? { evidenceQuote: quote } : {}) }));
    }
    const res = await client.requestJson<{
      cards: Array<{ id: string; predicate: string; confidence: number; deNounedSkeleton: string }>;
    }>("POST", `/api/spaces/${encodeURIComponent(space.id)}/tensions/extract`, body);
    return {
      data: res,
      text: formatTable(
        ["ID", "PREDICATE", "CONF", "SKELETON"],
        res.cards.map((c) => [c.id, c.predicate, c.confidence.toFixed(2), c.deNounedSkeleton]),
      ),
    };
  }

  if (sub === "search" || sub === "retrieve") {
    const text = rest[1] ?? getStringFlag(ctx.parsed, "query");
    const predicate = getStringFlag(ctx.parsed, "predicate");
    if (!text && !predicate) {
      throw new CliUsageError("Usage: silan tension search <query> [--space <id>] [--cross-space] [--disclose-anchors]");
    }
    const spaceId = getStringFlag(ctx.parsed, "space");
    const crossSpace = hasBoolFlag(ctx.parsed, "cross-space");
    const discloseSourceAnchors = hasBoolFlag(ctx.parsed, "disclose-anchors");
    const limit = parseIntFlag(ctx.parsed, "limit", 5) ?? 5;
    const pathname = spaceId
      ? `/api/spaces/${encodeURIComponent(spaceId)}/tensions/retrieve`
      : "/api/tensions/retrieve";
    const res = await client.requestJson<{
      silent: boolean;
      hits: Array<{
        score: number;
        crossSpace: boolean;
        sourceDisclosed: boolean;
        card: { id: string; predicate: string; spaceId: string; anchor: string; deNounedSkeleton: string };
      }>;
    }>("POST", pathname, {
      ...(text ? { text } : {}),
      ...(predicate ? { predicate } : {}),
      crossSpace,
      discloseSourceAnchors,
      limit,
    });
    if (res.silent || res.hits.length === 0) {
      return { data: res, text: "Silent: no structural analogy cleared silence threshold.\n" };
    }
    return {
      data: res,
      text: formatTable(
        ["SCORE", "PREDICATE", "SPACE", "ANCHOR", "SKELETON"],
        res.hits.map((h) => [h.score.toFixed(2), h.card.predicate, h.card.spaceId, h.card.anchor, h.card.deNounedSkeleton]),
      ),
    };
  }

  throw new CliUsageError("Usage: silan tension <list|extract|search> ...");
}

export async function handleSituationCommand(ctx: CommandContext): Promise<CommandOutput> {
  const space = await resolveTargetSpace(ctx);
  const res = await ctx.getClient().requestJson<{
    dynamicTurnContext: string;
    jsonBytes: number;
    buildDurationMs: number;
  }>("GET", `/api/spaces/${encodeURIComponent(space.id)}/situation`);
  return {
    data: res,
    text: `${res.dynamicTurnContext}\n(bytes=${res.jsonBytes} <= 1536, buildMs=${res.buildDurationMs}, llmCalls=0)\n`,
  };
}

export async function handleReflectCommand(ctx: CommandContext): Promise<CommandOutput> {
  const space = await resolveTargetSpace(ctx);
  const inlineEv = getMultiFlag(ctx.parsed, "evidence");
  const extraEv =
    inlineEv.length === 0 && (hasBoolFlag(ctx.parsed, "stdin") || ctx.deps.stdin !== undefined)
      ? [await readStdinText(ctx.deps)]
      : inlineEv;
  const res = await ctx.getClient().requestJson<{
    llmCalls: number;
    previousEpoch: number;
    authorityEpoch: number;
    overdueCommitments: unknown[];
    triggeredFlips: Array<{ deliberation: { id: string }; flipConditionId: string; newAuthorityEpoch?: number }>;
  }>("POST", "/api/runtime/reflect", {
    spaceId: space.id,
    ...(extraEv.length > 0 ? { evidence: extraEv.map((text) => ({ text })) } : {}),
  });
  return {
    data: res,
    text: formatKeyValues([
      ["Space ID", space.id],
      ["LLM Calls", res.llmCalls],
      ["Authority Epoch", `${res.previousEpoch} -> ${res.authorityEpoch}`],
      ["Overdue Commitments", res.overdueCommitments.length],
      ["Triggered Flips", res.triggeredFlips.length],
    ]),
  };
}

export async function handleDeliberationCommand(ctx: CommandContext, rest: readonly string[]): Promise<CommandOutput> {
  const sub = rest[0];
  const client = ctx.getClient();

  if (sub === "list" || sub === "ls") {
    const spaceId = getStringFlag(ctx.parsed, "space");
    const q = spaceId ? `?spaceId=${encodeURIComponent(spaceId)}` : "";
    const res = await client.requestJson<{
      deliberations: Array<{ id: string; spaceId: string; status: string; authorityEpoch: number; chosenOption: string }>;
    }>("GET", `/api/deliberations${q}`);
    return {
      data: res,
      text: formatTable(
        ["ID", "SPACE", "STATUS", "EPOCH", "CHOSEN"],
        res.deliberations.map((d) => [d.id, d.spaceId, d.status, d.authorityEpoch, d.chosenOption]),
      ),
    };
  }

  if (sub === "create") {
    const space = await resolveTargetSpace(ctx);
    const question = getStringFlag(ctx.parsed, "question");
    const chosenOption = getStringFlag(ctx.parsed, "chosen");
    const rationale = getStringFlag(ctx.parsed, "rationale");
    const flipCond = getStringFlag(ctx.parsed, "flip-condition");
    if (!question || !chosenOption || !rationale || !flipCond) {
      throw new CliUsageError(
        "Usage: silan deliberation create --space <id> --question <q> --chosen <opt> --rationale <r> --flip-condition <cond> [--flip-pattern <pat>] [--mandate <id>]",
      );
    }
    const pattern = getStringFlag(ctx.parsed, "flip-pattern");
    const body: Record<string, unknown> = {
      spaceId: space.id,
      question,
      chosenOption,
      rationale,
      flipConditions: [
        {
          id: getStringFlag(ctx.parsed, "flip-id") ?? "fc_1",
          condition: flipCond,
          ...(pattern ? { evidencePattern: pattern } : {}),
        },
      ],
    };
    const id = getStringFlag(ctx.parsed, "id");
    const mandateId = getStringFlag(ctx.parsed, "mandate");
    if (id) body.id = id;
    if (mandateId) body.mandateId = mandateId;
    const res = await client.requestJson<{ deliberation: { id: string; status: string; authorityEpoch: number } }>(
      "POST",
      "/api/deliberations",
      body,
    );
    return {
      data: res,
      text: formatKeyValues([
        ["Deliberation ID", res.deliberation.id],
        ["Status", res.deliberation.status],
        ["Epoch", res.deliberation.authorityEpoch],
      ]),
    };
  }

  if (sub === "flip") {
    const id = rest[1];
    const flipConditionId = getStringFlag(ctx.parsed, "condition") ?? "fc_1";
    const triggerEvidence = getStringFlag(ctx.parsed, "evidence") ?? rest[2];
    if (!id || !triggerEvidence) {
      throw new CliUsageError("Usage: silan deliberation flip <id> --condition <fcId> --evidence <text>");
    }
    const res = await client.requestJson<{ previousEpoch: number; authorityEpoch: number; deliberation: { id: string; status: string } }>(
      "POST",
      `/api/deliberations/${encodeURIComponent(id)}/flip`,
      { flipConditionId, triggerEvidence, flipLinkedMandate: true },
    );
    return {
      data: res,
      text: formatKeyValues([
        ["Deliberation ID", res.deliberation.id],
        ["Status", res.deliberation.status],
        ["Authority Epoch", `${res.previousEpoch} -> ${res.authorityEpoch}`],
      ]),
    };
  }

  throw new CliUsageError("Usage: silan deliberation <list|create|flip> ...");
}

export async function handleChatCommand(ctx: CommandContext, rest: readonly string[]): Promise<CommandOutput> {
  const space = await resolveTargetSpace(ctx);
  const inlinePrompt = rest.length > 0 ? rest.join(" ") : getStringFlag(ctx.parsed, "prompt");
  const prompt =
    inlinePrompt ??
    (hasBoolFlag(ctx.parsed, "stdin") || ctx.deps.stdin !== undefined || !process.stdin.isTTY
      ? await readStdinText(ctx.deps)
      : undefined);

  if (!prompt || !prompt.trim()) {
    throw new CliUsageError(
      "Usage: silan chat --space <id> <prompt> [--stream] [--weight lightweight|heavyweight] [--provider <p>] [--model <m>]",
    );
  }

  const stream = hasBoolFlag(ctx.parsed, "stream");
  const body: Record<string, unknown> = {
    spaceId: space.id,
    prompt: prompt.trim(),
    stream,
    runReflect: !hasBoolFlag(ctx.parsed, "no-reflect"),
  };
  const explicitConvId = getStringFlag(ctx.parsed, "conversation");
  const envConvId = (ctx.deps.env?.SILAN_CONVERSATION_ID ?? process.env.SILAN_CONVERSATION_ID)?.trim() || undefined;
  const newConversation = hasBoolFlag(ctx.parsed, "new-conversation");
  const explicitConvFile = getStringFlag(ctx.parsed, "conversation-file");
  const targetConvFile = explicitConvFile
    ? validateCursorFilePath(explicitConvFile, ctx.deps.cwd ?? process.cwd())
    : ctx.deps.cwd
      ? validateCursorFilePath(path.join(".silan", "conversation"), ctx.deps.cwd)
      : null;
  const priorConv = targetConvFile
    ? readConversationFile(targetConvFile, space.id)
    : { store: Object.create(null) as Record<string, string>, conversationId: null };

  const conversationId = explicitConvId ?? (newConversation ? undefined : envConvId ?? priorConv.conversationId ?? undefined);
  const explicitWeight = getStringFlag(ctx.parsed, "weight");
  const provider = getStringFlag(ctx.parsed, "provider");
  const modelId = getStringFlag(ctx.parsed, "model");
  const taskId = getStringFlag(ctx.parsed, "task");
  const targetBotId = getStringFlag(ctx.parsed, "bot");
  if (conversationId) body.conversationId = conversationId;
  if (explicitWeight) body.explicitWeight = explicitWeight;
  if (provider) body.provider = provider;
  if (modelId) body.modelId = modelId;
  if (taskId) body.taskId = taskId;
  if (targetBotId) body.targetBotId = targetBotId;
  if (hasBoolFlag(ctx.parsed, "cross-space")) body.allowCrossSpace = true;
  if (hasBoolFlag(ctx.parsed, "archived") || hasBoolFlag(ctx.parsed, "include-archived")) body.includeArchived = true;
  if (hasBoolFlag(ctx.parsed, "include-tensions")) body.includeTensions = true;
  const attachPaths = getMultiFlag(ctx.parsed, "attach");
  if (attachPaths.length > 0) {
    body.attachments = buildChatAttachmentsFromPaths(attachPaths);
  }

  const persistConvIfNeeded = (returnedConvId: unknown) => {
    if (!targetConvFile || typeof returnedConvId !== "string" || !returnedConvId.trim()) return;
    if ((explicitConvId || envConvId) && !explicitConvFile) return;
    writeConversationFileAtomic(targetConvFile, priorConv.store, space.id, returnedConvId.trim());
  };

  const client = ctx.getClient();

  if (stream) {
    let finalPayload: Record<string, unknown> | null = null;
    let metaConvId: string | undefined;
    let streamedText = "";
    await client.streamSse(
      "/api/runtime/turn",
      body,
      (eventName, data) => {
        if (eventName === "meta" && data && typeof data === "object" && "conversationId" in data) {
          const cid = (data as { conversationId: unknown }).conversationId;
          if (typeof cid === "string") metaConvId = cid;
        } else if (eventName === "text_delta" && data && typeof data === "object" && "delta" in data) {
          const delta = String((data as { delta: unknown }).delta);
          streamedText += delta;
          if (!ctx.globalOpts.json) ctx.emit(delta);
        } else if (eventName === "done" && data && typeof data === "object") {
          finalPayload = data as Record<string, unknown>;
        } else if (eventName === "error" && data && typeof data === "object" && "error" in data) {
          throw new Error(String((data as { error: unknown }).error));
        }
      },
      ctx.deps.signal,
    );
    const outData = finalPayload ?? { replyText: streamedText, streamed: true, ...(metaConvId ? { conversationId: metaConvId } : {}) };
    const resolvedConvId =
      typeof (outData as { conversationId?: unknown }).conversationId === "string"
        ? String((outData as { conversationId?: unknown }).conversationId)
        : metaConvId;
    persistConvIfNeeded(resolvedConvId);
    if (ctx.globalOpts.json) {
      ctx.emit(formatJson(outData));
    } else {
      if (!streamedText.endsWith("\n")) ctx.emit("\n");
      const doneObj = (finalPayload ?? {}) as {
        turnWeight?: string;
        mode?: string;
        memoryCitations?: unknown[];
        reflection?: { triggeredFlips: unknown[]; previousEpoch: number; authorityEpoch: number } | null;
      };
      const footerParts = [
        ...(resolvedConvId ? [`conv=${resolvedConvId}`] : []),
        ...(doneObj.turnWeight ? [`weight=${doneObj.turnWeight}`] : []),
        ...(doneObj.mode ? [`mode=${doneObj.mode}`] : []),
        ...(Array.isArray(doneObj.memoryCitations) ? [`citations=${doneObj.memoryCitations.length}`] : []),
      ];
      if (doneObj.reflection && doneObj.reflection.triggeredFlips.length > 0) {
        footerParts.push(
          `flips=${doneObj.reflection.triggeredFlips.length} (epoch ${doneObj.reflection.previousEpoch}->${doneObj.reflection.authorityEpoch})`,
        );
      }
      if (footerParts.length > 0) {
        ctx.emit(`[${footerParts.join(" | ")}]\n`);
      }
    }
    return { data: outData, text: streamedText, alreadyEmitted: true };
  }

  const res = await client.requestJson<{
    turnId: string;
    conversationId?: string;
    turnWeight: string;
    mode: string;
    replyText: string;
    reflection?: { triggeredFlips: unknown[]; previousEpoch: number; authorityEpoch: number } | null;
    memoryCitations: Array<{ id: string; title: string }>;
  }>("POST", "/api/runtime/turn", body);

  persistConvIfNeeded(res.conversationId);

  const footerParts = [
    ...(res.conversationId ? [`conv=${res.conversationId}`] : []),
    `weight=${res.turnWeight}`,
    `mode=${res.mode}`,
    `citations=${res.memoryCitations.length}`,
  ];
  if (res.reflection && res.reflection.triggeredFlips.length > 0) {
    footerParts.push(`flips=${res.reflection.triggeredFlips.length} (epoch ${res.reflection.previousEpoch}->${res.reflection.authorityEpoch})`);
  }
  const text = `${res.replyText}\n[${footerParts.join(" | ")}]\n`;
  return { data: res, text };
}
