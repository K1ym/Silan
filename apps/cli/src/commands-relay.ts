import path from "node:path";
import type {
  DaemonEvent,
  Deliberation,
  LedgerCommitment,
  Mandate,
  NoteDocument,
  NoteSection,
  SituationFrame,
  Space,
} from "../../../packages/contracts/src/index.ts";
import {
  CliUsageError,
  getMultiFlag,
  getStringFlag,
  hasBoolFlag,
  parseIntFlag,
} from "./argv.ts";
import { DaemonApiError, readStdinText } from "./client.ts";
import type { CommandContext, CommandOutput } from "./commands-core.ts";
import { resolveTargetSpace } from "./commands-sec-fs.ts";
import {
  collectBriefContractDrift,
  runBriefContractScan,
  summarizeContractChangedEvent,
} from "./commands-workstream-drift.ts";
import { readCursorFile, validateCursorFilePath, writeCursorFileAtomic } from "./cursor-store.ts";
import { formatKeyValues, formatTable } from "./format.ts";

const MAX_EVENT_PAGES = 20;
const MAX_RESOLVED_BRIEF_MEMORIES = 50;

function truncateBriefText(value: string, maxLen = 160): string {
  const compact = value.replace(/\s+/g, " ").trim();
  if (compact.length <= maxLen) return compact;
  return `${compact.slice(0, Math.max(0, maxLen - 3))}...`;
}

export interface BriefChangePointer {
  cursor: number;
  type: DaemonEvent["type"];
  kind: "deliberation" | "mandate" | "note" | "synthesis" | "commitment" | "memory" | "contract";
  id: string;
  summary: string;
  authorityEpoch: number;
  pullHint: string;
}

async function resolveBriefSpace(ctx: CommandContext, positional?: string): Promise<Space> {
  const spaceArg = positional ?? getStringFlag(ctx.parsed, "space");
  if (!spaceArg) return resolveTargetSpace(ctx);
  const client = ctx.getClient();
  try {
    return (await client.getSpace(spaceArg)).space;
  } catch (err) {
    if (err instanceof DaemonApiError && err.status === 404) {
      const { spaces } = await client.listSpaces();
      const matched = spaces.filter((s) => s.name === spaceArg);
      if (matched.length === 1) return matched[0];
    }
    throw err;
  }
}

function summarizeHighSignalEvent(ev: DaemonEvent): BriefChangePointer | null {
  const p = ev.payload ?? {};
  const id = ev.entityId ?? "";
  if (!id) return null;
  const str = (key: string) => (typeof p[key] === "string" && p[key].trim() ? p[key].trim() : "");

  switch (ev.type) {
    case "deliberation.created": {
      const q = str("question");
      const chosen = str("chosenOption");
      const summary = q && chosen ? `${q} -> ${chosen}` : chosen || q || "New deliberation";
      return { cursor: ev.cursor, type: ev.type, kind: "deliberation", id, summary, authorityEpoch: ev.authorityEpoch, pullHint: `silan get deliberation ${id}` };
    }
    case "deliberation.flipped": {
      const q = truncateBriefText(str("question"), 100);
      const evText = truncateBriefText(str("triggerEvidence"), 140);
      const summary = `FLIPPED${q ? ` (${q})` : ""}: ${evText || str("flipConditionId") || "overturned"}`;
      return { cursor: ev.cursor, type: ev.type, kind: "deliberation", id, summary, authorityEpoch: ev.authorityEpoch, pullHint: `silan get deliberation ${id}` };
    }
    case "mandate.created":
      return { cursor: ev.cursor, type: ev.type, kind: "mandate", id, summary: truncateBriefText(str("title"), 140) || "New mandate", authorityEpoch: ev.authorityEpoch, pullHint: `silan get mandate ${id}` };
    case "mandate.flipped": {
      const t = truncateBriefText(str("title"), 100);
      const r = truncateBriefText(str("reason"), 140);
      return { cursor: ev.cursor, type: ev.type, kind: "mandate", id, summary: `FLIPPED${t ? ` (${t})` : ""}: ${r || "overturned"}`, authorityEpoch: ev.authorityEpoch, pullHint: `silan get mandate ${id}` };
    }
    case "note.created":
    case "note.updated": {
      const rev = typeof p.revision === "number" ? ` (rev ${p.revision})` : "";
      const title = truncateBriefText(str("title") || id, 140);
      return { cursor: ev.cursor, type: ev.type, kind: "note", id, summary: `${title}${rev}`, authorityEpoch: ev.authorityEpoch, pullHint: `silan get note ${id}` };
    }
    case "synthesis.created":
    case "synthesis.revised": {
      const rev = typeof p.revision === "number" ? `rev ${p.revision}` : "updated";
      return { cursor: ev.cursor, type: ev.type, kind: "synthesis", id, summary: `Living Synthesis ${rev}`, authorityEpoch: ev.authorityEpoch, pullHint: `silan synthesis show --space ${ev.spaceId ?? "<spaceId>"}` };
    }
    case "commitment.created":
    case "commitment.updated": {
      const title = truncateBriefText(str("title") || id, 140);
      const status = str("status");
      return { cursor: ev.cursor, type: ev.type, kind: "commitment", id, summary: status ? `${title} [${status}]` : title, authorityEpoch: ev.authorityEpoch, pullHint: `silan get commitment ${id}` };
    }
    case "contract.changed":
      return summarizeContractChangedEvent(ev);
    default:
      return null;
  }
}

export async function handleBriefCommand(ctx: CommandContext, rest: readonly string[]): Promise<CommandOutput> {
  const space = await resolveBriefSpace(ctx, rest[0]);
  const baseDir = ctx.deps.cwd ?? process.cwd();
  const explicitCursorFile = getStringFlag(ctx.parsed, "cursor-file");
  const saveDefaultCursor = hasBoolFlag(ctx.parsed, "save-cursor");
  const targetCursorFile = explicitCursorFile
    ? validateCursorFilePath(explicitCursorFile, baseDir)
    : saveDefaultCursor
      ? validateCursorFilePath(path.join(".silan", "cursor"), baseDir)
      : null;

  const prior = targetCursorFile
    ? readCursorFile(targetCursorFile, space.id)
    : { store: Object.create(null) as Record<string, number>, spaceCursor: 0 };
  const sinceFlag = parseIntFlag(ctx.parsed, "since");
  const sinceCursor = sinceFlag !== undefined ? sinceFlag : prior.spaceCursor;

  const client = ctx.getClient();
  const workstreamId = getStringFlag(ctx.parsed, "workstream");
  const scanResult = hasBoolFlag(ctx.parsed, "scan")
    ? await runBriefContractScan(client, space.id, getStringFlag(ctx.parsed, "verify-hint"))
    : undefined;

  let situationFrame: SituationFrame | null = null;
  let synthesisRevision: number | null = null;
  let l0Count = 0;

  try {
    const resumeRes = await client.requestJson<{
      resume: { revision: number; text: string };
      l0: { entries: unknown[] };
      situationFrame: SituationFrame | null;
    }>("GET", `/api/spaces/${encodeURIComponent(space.id)}/synthesis/resume`);
    situationFrame = resumeRes.situationFrame;
    synthesisRevision = resumeRes.resume.revision;
    l0Count = resumeRes.l0.entries.length;
  } catch (err) {
    if (!(err instanceof DaemonApiError && err.status === 404)) throw err;
  }

  if (!situationFrame) {
    const sitRes = await client.requestJson<{ frame: SituationFrame }>(
      "GET",
      `/api/spaces/${encodeURIComponent(space.id)}/situation`,
    );
    situationFrame = sitRes.frame;
  }

  let cursor = sinceCursor;
  let eventsTruncated = false;
  const allSpaceEvents: DaemonEvent[] = [];
  for (let page = 0; page < MAX_EVENT_PAGES; page++) {
    const batch = await client.getEvents(cursor, 500);
    for (const ev of batch.events) {
      if (ev.spaceId === space.id) allSpaceEvents.push(ev);
    }
    const prevCursor = cursor;
    cursor = Math.max(cursor, batch.cursor);
    if (!batch.hasMore || cursor === prevCursor) break;
    if (page === MAX_EVENT_PAGES - 1) {
      eventsTruncated = true;
    }
  }

  const contractDrift = await collectBriefContractDrift({
    client,
    spaceId: space.id,
    workstreamId,
    allSpaceEvents,
  });

  // 1. Non-truncatable overturn, revocation & unacked contract-drift alerts
  const alertSet = new Set<string>();
  for (const a of contractDrift.alertLines) alertSet.add(a);
  for (const a of situationFrame.flipAlerts ?? []) alertSet.add(truncateBriefText(a, 180));
  if (situationFrame.latestDeliberation?.flipWarning?.startsWith("FLIPPED:")) {
    alertSet.add(
      `FLIPPED Deliberation(${situationFrame.latestDeliberation.id}): ${truncateBriefText(situationFrame.latestDeliberation.flipWarning.slice(8), 140)}`,
    );
  }
  for (const ev of allSpaceEvents) {
    if (ev.type === "deliberation.flipped") {
      const reason = typeof ev.payload.triggerEvidence === "string" ? truncateBriefText(ev.payload.triggerEvidence, 140) : "overturned";
      alertSet.add(`FLIPPED Deliberation(${ev.entityId ?? "unknown"}): ${reason}`);
    } else if (ev.type === "mandate.flipped") {
      const reason = typeof ev.payload.reason === "string" ? truncateBriefText(ev.payload.reason, 140) : "overturned";
      alertSet.add(`FLIPPED Mandate(${ev.entityId ?? "unknown"}): ${reason}`);
    } else if (ev.type === "compartment.shredded") {
      alertSet.add(`SHREDDED Compartment(${ev.entityId ?? space.compartmentId}): prior context invalidated`);
    }
  }
  const alerts = [...alertSet];

  // 2. High-signal delta pointers (id + title/summary only; ZERO raw chat turns; memory titles resolved via suppression-enforced GET!)
  const latestMemoryEventById = new Map<string, DaemonEvent>();
  for (const ev of allSpaceEvents) {
    if (ev.type !== "memory.upserted" || !ev.entityId) continue;
    // Never surface conversation-private memories in space-level brief
    if (ev.payload?.scope === "conversation") continue;
    latestMemoryEventById.set(ev.entityId, ev);
  }
  const resolvedMemoryMap = new Map<string, { title: string; layer: string }>();
  const recentMemoryEntries = [...latestMemoryEventById.entries()].slice(-MAX_RESOLVED_BRIEF_MEMORIES);
  for (const [memId] of recentMemoryEntries) {
    try {
      const memRes = await client.requestJson<{ entry: { title: string; layer: string; scope: string } }>(
        "GET",
        `/api/memory/${encodeURIComponent(memId)}?spaceId=${encodeURIComponent(space.id)}`,
      );
      if (memRes.entry.scope !== "conversation") {
        resolvedMemoryMap.set(memId, { title: memRes.entry.title, layer: memRes.entry.layer });
      }
    } catch (err) {
      // Drop suppressed, expired, superseded, shredded, or unauthorized memories (404 / 403)
      if (err instanceof DaemonApiError && (err.status === 404 || err.status === 403)) continue;
      throw err;
    }
  }

  const changes: BriefChangePointer[] = [...contractDrift.changePointers];
  const emittedMemoryIds = new Set<string>();
  for (const ev of allSpaceEvents) {
    if (ev.type === "contract.changed") {
      if (workstreamId || contractDrift.seenDriftCursors.has(ev.cursor)) continue;
      const ptr = summarizeHighSignalEvent(ev);
      if (ptr) changes.push(ptr);
      continue;
    }
    if (ev.type === "memory.upserted") {
      const memId = ev.entityId ?? "";
      const latestEv = latestMemoryEventById.get(memId);
      if (!memId || !latestEv || latestEv.cursor !== ev.cursor || emittedMemoryIds.has(memId)) continue;
      const verified = resolvedMemoryMap.get(memId);
      if (!verified) continue;
      emittedMemoryIds.add(memId);
      changes.push({
        cursor: ev.cursor,
        type: ev.type,
        kind: "memory",
        id: memId,
        summary: `[${verified.layer}] ${truncateBriefText(verified.title, 140)}`,
        authorityEpoch: ev.authorityEpoch,
        pullHint: `silan get memory ${memId} --space ${space.id}`,
      });
      continue;
    }
    const ptr = summarizeHighSignalEvent(ev);
    if (ptr) changes.push(ptr);
  }

  // 3. Deterministic pull hints
  const hintSet = new Set<string>();
  for (const h of contractDrift.ackPullHints) hintSet.add(h);
  for (const ch of changes) hintSet.add(ch.pullHint);
  if (situationFrame.latestDeliberation) {
    hintSet.add(`silan get deliberation ${situationFrame.latestDeliberation.id}`);
  }
  const pullHints = [...hintSet];

  // 4. Atomically update cursor file ONLY after all daemon reads succeed
  let cursorSaved = false;
  if (targetCursorFile) {
    writeCursorFileAtomic(targetCursorFile, prior.store, space.id, cursor);
    cursorSaved = true;
  }

  const data = {
    spaceId: space.id,
    spaceName: space.name,
    alerts,
    driftAlerts: contractDrift.alerts,
    ...(scanResult ? { scanResult } : {}),
    situationFrame,
    synthesisRevision,
    l0Count,
    changes,
    pullHints,
    cursor: { since: sinceCursor, latest: cursor, file: targetCursorFile, saved: cursorSaved, truncated: eventsTruncated },
  };

  const lines: string[] = [
    `=== Silan Brief: ${space.name} (${space.id}) | cursor ${sinceCursor} -> ${cursor}${eventsTruncated ? " [TRUNCATED]" : ""} ===`,
  ];
  if (alerts.length > 0) {
    lines.push("\n[OVERTURN / REVOCATION ALERTS]");
    for (const a of alerts) lines.push(`  ! ${a}`);
  }
  lines.push("\n[SITUATION FRAME]");
  if (situationFrame.activeMandateSummary) lines.push(`  Mandate: ${situationFrame.activeMandateSummary}`);
  if (situationFrame.latestDeliberation) {
    const fw = situationFrame.latestDeliberation.flipWarning ? ` | ${situationFrame.latestDeliberation.flipWarning}` : "";
    lines.push(`  Deliberation(${situationFrame.latestDeliberation.id}): ${situationFrame.latestDeliberation.chosenOption}${fw}`);
  }
  if (situationFrame.openCommitments.length > 0) {
    lines.push(`  Open Commitments: ${situationFrame.openCommitments.map((c) => `${c.id}:${c.title}`).join("; ")}`);
  }
  if (synthesisRevision !== null) {
    lines.push(`  Living Synthesis: rev ${synthesisRevision} (L0 entries=${l0Count})`);
  }
  lines.push(`\n[HIGH-SIGNAL CHANGES (${changes.length})]`);
  if (changes.length === 0) {
    lines.push("  (no new high-signal changes since cursor)");
  } else {
    for (const ch of changes) {
      lines.push(`  - #${ch.cursor} [${ch.type}] ${ch.id}: ${ch.summary}`);
    }
  }
  if (pullHints.length > 0) {
    lines.push("\n[PULL HINTS]");
    for (const h of pullHints) lines.push(`  $ ${h}`);
  }
  return { data, text: `${lines.join("\n")}\n` };
}

export async function handleGetCommand(ctx: CommandContext, rest: readonly string[]): Promise<CommandOutput> {
  const rawKind = (rest[0] ?? "").toLowerCase();
  const id = rest[1];
  if (!rawKind || !id) {
    throw new CliUsageError(
      "Usage: silan get <deliberation|memory|note|commitment|mandate> <id> [--space <id>] [--section <secId>] [--json]",
    );
  }
  const spaceId = getStringFlag(ctx.parsed, "space");
  const sectionId = getStringFlag(ctx.parsed, "section");
  const client = ctx.getClient();

  if (rawKind === "deliberation" || rawKind === "dlb" || rawKind === "decision") {
    const res = await client.requestJson<{ deliberation: Deliberation }>(
      "GET",
      `/api/deliberations/${encodeURIComponent(id)}`,
    );
    if (spaceId && res.deliberation.spaceId !== spaceId) {
      throw new DaemonApiError(404, `Deliberation '${id}' does not belong to space '${spaceId}'`);
    }
    const d = res.deliberation;
    return {
      data: { kind: "deliberation", ...res },
      text: formatKeyValues([
        ["Deliberation ID", d.id],
        ["Space ID", d.spaceId],
        ["Status", `${d.status} (epoch ${d.authorityEpoch})`],
        ["Question", d.question],
        ["Chosen Option", d.chosenOption],
        ["Rationale", d.rationale],
        ["Flip Conditions", d.flipConditions.map((f) => `${f.id}:${f.condition}${f.triggered ? " [TRIGGERED]" : ""}`).join(" | ")],
        ["Evidence Quotes", d.evidenceQuotes.length > 0 ? d.evidenceQuotes.join(" | ") : "-"],
      ]),
    };
  }

  if (rawKind === "memory" || rawKind === "mem") {
    const qsParams = new URLSearchParams();
    if (spaceId) qsParams.set("spaceId", spaceId);
    if (hasBoolFlag(ctx.parsed, "archived") || hasBoolFlag(ctx.parsed, "include-archived")) {
      qsParams.set("includeArchived", "true");
    }
    const qs = qsParams.size > 0 ? `?${qsParams.toString()}` : "";
    const res = await client.requestJson<{
      entry: { id: string; spaceId: string | null; scope: string; layer: string; revision: number; title: string; content: string; evidenceQuote: string };
    }>("GET", `/api/memory/${encodeURIComponent(id)}${qs}`);
    const e = res.entry;
    return {
      data: { kind: "memory", ...res },
      text: formatKeyValues([
        ["Memory ID", e.id],
        ["Space / Scope / Layer", `${e.spaceId ?? "(global)"} / ${e.scope} / ${e.layer} (rev ${e.revision})`],
        ["Title", e.title],
        ["Content", e.content],
        ["Evidence Quote", e.evidenceQuote],
      ]),
    };
  }

  if (rawKind === "note") {
    if (sectionId) {
      const pathname = spaceId
        ? `/api/spaces/${encodeURIComponent(spaceId)}/notes/${encodeURIComponent(id)}/sections/${encodeURIComponent(sectionId)}`
        : `/api/notes/${encodeURIComponent(id)}/sections/${encodeURIComponent(sectionId)}`;
      const res = await client.requestJson<{ noteId: string; spaceId: string; revision: number; section: NoteSection; markdown: string }>(
        "GET",
        pathname,
      );
      return { data: { kind: "note-section", ...res }, text: `${res.markdown}\n` };
    }
    const pathname = spaceId
      ? `/api/spaces/${encodeURIComponent(spaceId)}/notes/${encodeURIComponent(id)}`
      : `/api/notes/${encodeURIComponent(id)}`;
    const res = await client.requestJson<{ note: NoteDocument }>("GET", pathname);
    const n = res.note;
    const header = formatKeyValues([
      ["Note ID", n.id],
      ["Space ID", n.spaceId],
      ["Title", `${n.title} (rev ${n.revision})`],
      ["Sections", n.sections.map((s) => `${s.id}:${s.title}`).join(", ") || "-"],
    ]);
    const blocksTable = formatTable(
      ["BLOCK_ID", "KIND", "AUTHOR", "CONTENT"],
      n.blocks.map((b) => [b.id, b.kind, b.author, b.content.replace(/\s+/g, " ").slice(0, 100)]),
    );
    return { data: { kind: "note", ...res }, text: n.blocks.length > 0 ? `${header}\n${blocksTable}` : header };
  }

  if (rawKind === "commitment" || rawKind === "commit" || rawKind === "cmt") {
    const res = await client.requestJson<{ commitment: LedgerCommitment }>(
      "GET",
      `/api/commitments/${encodeURIComponent(id)}`,
    );
    if (spaceId && res.commitment.spaceId !== spaceId) {
      throw new DaemonApiError(404, `Commitment '${id}' does not belong to space '${spaceId}'`);
    }
    const c = res.commitment;
    return {
      data: { kind: "commitment", ...res },
      text: formatKeyValues([
        ["Commitment ID", c.id],
        ["Space ID", c.spaceId],
        ["Status / Posture", `${c.status} / ${c.posture} (${c.direction})`],
        ["Title", c.title],
        ["Counterparty", c.counterparty ?? "-"],
        ["Description", c.description ?? "-"],
      ]),
    };
  }

  if (rawKind === "mandate" || rawKind === "mnd") {
    const res = await client.requestJson<{ mandate: Mandate }>(
      "GET",
      `/api/mandates/${encodeURIComponent(id)}`,
    );
    if (spaceId && res.mandate.spaceId !== spaceId) {
      throw new DaemonApiError(404, `Mandate '${id}' does not belong to space '${spaceId}'`);
    }
    const m = res.mandate;
    return {
      data: { kind: "mandate", ...res },
      text: formatKeyValues([
        ["Mandate ID", m.id],
        ["Space ID", m.spaceId],
        ["Status", `${m.status} (epoch ${m.authorityEpoch})`],
        ["Title", m.title],
        ["Statement", m.statement],
        ["Constraints", m.constraints.join(" | ") || "-"],
      ]),
    };
  }

  throw new CliUsageError(
    `UnknownKind: '${rawKind}' (expected deliberation, memory, note, commitment, or mandate)`,
  );
}

export async function handleDecideCommand(ctx: CommandContext): Promise<CommandOutput> {
  const space = await resolveTargetSpace(ctx);
  const question = getStringFlag(ctx.parsed, "question");
  const chosenOption = getStringFlag(ctx.parsed, "chosen");
  const rationale = getStringFlag(ctx.parsed, "rationale");
  const flips = [...getMultiFlag(ctx.parsed, "flip"), ...getMultiFlag(ctx.parsed, "flip-condition")];
  const patterns = getMultiFlag(ctx.parsed, "flip-pattern");

  if (!question || !chosenOption || !rationale || flips.length === 0) {
    throw new CliUsageError(
      "Usage: silan decide --space <id> --question <q> --chosen <opt> --rationale <r> --flip <cond> [--flip-pattern <pat>] [--evidence <quote>...] [--rejected <opt:reason>...] [--json]",
    );
  }

  const rejectedOptions = getMultiFlag(ctx.parsed, "rejected").map((raw) => {
    const sep = raw.indexOf(":");
    if (sep <= 0 || sep === raw.length - 1) {
      throw new CliUsageError(`InvalidRejectedOption: expected '<option>:<reason>', got '${raw}'`);
    }
    return { option: raw.slice(0, sep).trim(), reason: raw.slice(sep + 1).trim() };
  });

  const evidenceQuotes = getMultiFlag(ctx.parsed, "evidence");
  const assumptions = getMultiFlag(ctx.parsed, "assumption");
  const id = getStringFlag(ctx.parsed, "id");
  const mandateId = getStringFlag(ctx.parsed, "mandate");

  const body: Record<string, unknown> = {
    spaceId: space.id,
    question,
    chosenOption,
    rationale,
    flipConditions: flips.map((condition, idx) => ({
      id: `fc_${idx + 1}`,
      condition,
      ...(patterns[idx] ? { evidencePattern: patterns[idx] } : {}),
    })),
    ...(rejectedOptions.length > 0 ? { rejectedOptions } : {}),
    ...(evidenceQuotes.length > 0 ? { evidenceQuotes } : {}),
    ...(assumptions.length > 0 ? { assumptions } : {}),
    ...(id ? { id } : {}),
    ...(mandateId ? { mandateId } : {}),
  };

  const res = await ctx.getClient().requestJson<{ deliberation: Deliberation }>(
    "POST",
    "/api/deliberations",
    body,
  );
  const d = res.deliberation;
  return {
    data: res,
    text: formatKeyValues([
      ["Deliberation ID", d.id],
      ["Space ID", d.spaceId],
      ["Status", `${d.status} (epoch ${d.authorityEpoch})`],
      ["Chosen Option", d.chosenOption],
      ["Flip Conditions", d.flipConditions.length],
    ]),
  };
}

export async function handleRememberCommand(ctx: CommandContext): Promise<CommandOutput> {
  const scope = getStringFlag(ctx.parsed, "scope") ?? "space";
  const botId = getStringFlag(ctx.parsed, "bot");
  if ((scope === "bot" || scope === "botInSpace") && !botId) {
    throw new CliUsageError(`BotIdRequired: scope '${scope}' requires --bot <botId>`);
  }
  const layer = getStringFlag(ctx.parsed, "layer") ?? "L1";
  if (layer !== "L0" && layer !== "L1" && layer !== "L2") {
    throw new CliUsageError(`InvalidLayer: '${layer}' (expected L0, L1, or L2)`);
  }

  const spaceId =
    (scope === "global" || scope === "bot") && !getStringFlag(ctx.parsed, "space")
      ? null
      : (getStringFlag(ctx.parsed, "space") ?? (await resolveTargetSpace(ctx)).id);
  const title = getStringFlag(ctx.parsed, "title");
  const inlineContent = getStringFlag(ctx.parsed, "content");
  const content =
    inlineContent ??
    (hasBoolFlag(ctx.parsed, "stdin") || ctx.deps.stdin !== undefined ? await readStdinText(ctx.deps) : undefined);
  const evidenceQuote = getStringFlag(ctx.parsed, "evidence") ?? getStringFlag(ctx.parsed, "quote");

  if (!title || !content || !evidenceQuote) {
    throw new CliUsageError(
      "Usage: silan remember [--space <id>] [--bot <id>] --title <t> --content <c> --evidence <quote> [--layer L0|L1|L2] [--scope space|conversation|global|bot|botInSpace] [--pinned] [--json]",
    );
  }

  const body: Record<string, unknown> = {
    scope,
    spaceId,
    layer,
    title,
    content,
    evidenceQuote,
    pinned: hasBoolFlag(ctx.parsed, "pinned"),
    tags: getMultiFlag(ctx.parsed, "tag"),
  };
  const id = getStringFlag(ctx.parsed, "id");
  const conversationId = getStringFlag(ctx.parsed, "conversation");
  const sourceRef = getStringFlag(ctx.parsed, "source");
  if (id) body.id = id;
  if (botId) body.botId = botId;
  if (conversationId) body.conversationId = conversationId;
  if (sourceRef) body.sourceRef = sourceRef;

  const res = await ctx.getClient().requestJson<{
    entry: { id: string; lineageId: string; revision: number; scope: string; layer: string; title: string };
  }>("POST", "/api/memory", body);
  const e = res.entry;
  return {
    data: res,
    text: formatKeyValues([
      ["Memory ID", e.id],
      ["Lineage", `${e.lineageId} (rev ${e.revision})`],
      ["Scope / Layer", `${e.scope} / ${e.layer}`],
      ["Title", e.title],
    ]),
  };
}
