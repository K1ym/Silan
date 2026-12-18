import type {
  Commitment,
  CommitmentPosture,
  Deliberation,
  Mandate,
  SituationFrame,
} from "../../contracts/src/index.ts";
import {
  measureUtf8Bytes,
  SITUATION_FRAME_MAX_BYTES,
  SituationFrameSchema,
} from "../../contracts/src/index.ts";

export type SituationFileChange = SituationFrame["recentFileChanges"][number];
export type SituationCommitmentRef = SituationFrame["openCommitments"][number];
export type SituationDeliberationRef = NonNullable<SituationFrame["latestDeliberation"]>;

/**
 * Injected read-only snapshot provider for mounted folders.
 * Keeps packages/cognition strictly decoupled from node:fs (Ring-0 E boundary).
 */
export interface FolderSnapshotProvider {
  getRecentChanges(
    mountedFolders: readonly string[],
    opts?: { sinceMs?: number; maxItems?: number },
  ): readonly SituationFileChange[];
}

export interface AsyncFolderSnapshotProvider {
  getRecentChanges(
    mountedFolders: readonly string[],
    opts?: { sinceMs?: number; maxItems?: number },
  ): Promise<readonly SituationFileChange[]> | readonly SituationFileChange[];
}

export interface BuildSituationFrameInput {
  spaceId: string;
  nowMs?: number;
  mountedFolders?: readonly string[];
  folderProvider?: FolderSnapshotProvider;
  recentFileChanges?: readonly SituationFileChange[];
  sinceMs?: number;
  mandates?: readonly Mandate[];
  commitments?: readonly Commitment[];
  deliberations?: readonly Deliberation[];
  activeBlockers?: readonly string[];
}

export interface SituationFrameDynamicSlot {
  frame: SituationFrame;
  dynamicTurnContext: string;
  jsonBytes: number;
  buildDurationMs: number;
}

const CLOSED_COMMITMENT_STATUSES = new Set<Commitment["status"]>(["fulfilled", "released", "cancelled"]);

const POSTURE_PRIORITY: Readonly<Record<CommitmentPosture, number>> = {
  drive: 0,
  prep_to_last_inch: 1,
  watch: 2,
  witness_only: 3,
};

function collapseSpaces(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function truncateChars(value: string, maxCodeUnits: number): string {
  const cleaned = collapseSpaces(value);
  if (cleaned.length <= maxCodeUnits) return cleaned;
  if (maxCodeUnits <= 1) return Array.from(cleaned).slice(0, 1).join("").slice(0, maxCodeUnits);
  let out = "";
  for (const ch of Array.from(cleaned)) {
    if (out.length + ch.length + 1 > maxCodeUnits) break;
    out += ch;
  }
  return `${out}…`;
}

function truncatePathTail(filePath: string, maxCodeUnits: number): string {
  const cleaned = collapseSpaces(filePath);
  if (cleaned.length <= maxCodeUnits) return cleaned;
  if (maxCodeUnits <= 2) return Array.from(cleaned).slice(-1).join("").slice(0, maxCodeUnits);
  const chars = Array.from(cleaned);
  let tail = "";
  for (let i = chars.length - 1; i >= 0; i--) {
    const ch = chars[i];
    if (tail.length + ch.length + 1 > maxCodeUnits) break;
    tail = ch + tail;
  }
  return `…${tail}`;
}

function selectActiveMandateSummary(spaceId: string, mandates: readonly Mandate[]): string | undefined {
  const active = mandates
    .filter((m) => m.spaceId === spaceId && m.status === "active")
    .sort((a, b) => b.authorityEpoch - a.authorityEpoch || b.updatedAtMs - a.updatedAtMs);
  const top = active[0];
  if (!top) return undefined;
  const constraintsText =
    top.constraints.length > 0 ? ` [${top.constraints.slice(0, 3).map(collapseSpaces).join("; ")}]` : "";
  const raw = `${collapseSpaces(top.title)}: ${collapseSpaces(top.statement)}${constraintsText}`;
  return truncateChars(raw, 300);
}

function selectRecentFileChanges(changes: readonly SituationFileChange[]): SituationFileChange[] {
  const dedup = new Map<string, SituationFileChange>();
  for (const ch of changes) {
    const cleanPath = truncatePathTail(ch.path, 256);
    if (!cleanPath) continue;
    const prev = dedup.get(cleanPath);
    if (!prev || ch.atMs > prev.atMs) {
      dedup.set(cleanPath, { path: cleanPath, kind: ch.kind, atMs: ch.atMs });
    }
  }
  return [...dedup.values()]
    .sort((a, b) => b.atMs - a.atMs || a.path.localeCompare(b.path))
    .slice(0, 12);
}

function selectOpenCommitments(spaceId: string, commitments: readonly Commitment[]): SituationCommitmentRef[] {
  const open = commitments
    .filter((c) => c.spaceId === spaceId && !CLOSED_COMMITMENT_STATUSES.has(c.status))
    .sort((a, b) => {
      const aHasDue = a.dueAtMs !== undefined;
      const bHasDue = b.dueAtMs !== undefined;
      if (aHasDue && bHasDue && a.dueAtMs !== b.dueAtMs) return a.dueAtMs! - b.dueAtMs!;
      if (aHasDue !== bHasDue) return aHasDue ? -1 : 1;
      const pDiff = POSTURE_PRIORITY[a.posture] - POSTURE_PRIORITY[b.posture];
      if (pDiff !== 0) return pDiff;
      return b.updatedAtMs - a.updatedAtMs;
    })
    .slice(0, 8);

  return open.map((c) => ({
    id: c.id,
    title: truncateChars(c.title, 160),
    posture: c.posture,
    ...(c.dueAtMs !== undefined ? { dueAtMs: c.dueAtMs } : {}),
  }));
}

function selectLatestDeliberation(
  spaceId: string,
  deliberations: readonly Deliberation[],
): SituationDeliberationRef | undefined {
  const matching = deliberations
    .filter((d) => d.spaceId === spaceId && (d.status === "active" || d.status === "flipped"))
    .sort((a, b) => b.updatedAtMs - a.updatedAtMs || b.authorityEpoch - a.authorityEpoch);
  const latest = matching[0];
  if (!latest) return undefined;

  const triggered = latest.flipConditions.find((fc) => fc.triggered);
  const isFlipped = latest.status === "flipped" || Boolean(triggered);
  const flipWarning = isFlipped
    ? truncateChars(
        `FLIPPED: ${triggered?.condition ?? latest.flipConditions[0]?.condition ?? "Overturned judgment"}`,
        200,
      )
    : latest.flipConditions[0]
      ? truncateChars(`Flip if: ${latest.flipConditions[0].condition}`, 200)
      : undefined;

  return {
    id: latest.id,
    chosenOption: truncateChars(latest.chosenOption, 200),
    ...(flipWarning ? { flipWarning } : {}),
  };
}

function selectFlipAlerts(
  spaceId: string,
  deliberations: readonly Deliberation[],
  mandates: readonly Mandate[],
): string[] {
  const alerts: Array<{ atMs: number; text: string }> = [];

  for (const d of deliberations) {
    if (d.spaceId !== spaceId) continue;
    const triggered = d.flipConditions.find((fc) => fc.triggered);
    if (d.status !== "flipped" && !triggered) continue;
    const reason = triggered?.triggerEvidence ?? triggered?.condition ?? d.flipConditions[0]?.condition ?? "Overturned";
    alerts.push({
      atMs: Math.max(d.updatedAtMs, triggered?.triggeredAtMs ?? 0),
      text: truncateChars(`FLIPPED Deliberation(${d.id}): ${reason}`, 160),
    });
  }

  for (const m of mandates) {
    if (m.spaceId !== spaceId) continue;
    if (m.status !== "flipped" && m.status !== "revoked") continue;
    const label = m.status === "revoked" ? "REVOKED" : "FLIPPED";
    const reason = m.flippedReason ?? m.title;
    alerts.push({
      atMs: Math.max(m.updatedAtMs, m.flippedAtMs ?? 0),
      text: truncateChars(`${label} Mandate(${m.id}): ${reason}`, 160),
    });
  }

  return alerts
    .sort((a, b) => b.atMs - a.atMs || a.text.localeCompare(b.text))
    .slice(0, 4)
    .map((a) => a.text);
}

function selectActiveBlockers(blockers: readonly string[] | undefined): string[] {
  if (!blockers || blockers.length === 0) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of blockers) {
    const clean = truncateChars(raw, 160);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= 6) break;
  }
  return out;
}

function shrinkFieldToFit(
  current: string,
  apply: (candidate: string) => void,
  measure: () => number,
  minChars: number,
): boolean {
  const chars = Array.from(current);
  let lo = minChars;
  let hi = chars.length;
  let best: string | null = null;

  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const trial = mid < chars.length ? `${chars.slice(0, Math.max(1, mid - 1)).join("")}…` : current;
    apply(trial);
    if (measure() <= SITUATION_FRAME_MAX_BYTES) {
      best = trial;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (best !== null) {
    apply(best);
    return true;
  }
  apply(current);
  return false;
}

/**
 * Deterministically trims a candidate SituationFrame until JSON UTF-8 size <= 1536 bytes.
 * Sheds file changes, blockers, commitments, and long Mandates BEFORE ever touching overturned
 * flip warnings or flipAlerts — and NEVER deletes a FLIPPED warning while leaving a stale chosenOption.
 */
function enforceSituationByteCap(candidate: SituationFrame): SituationFrame {
  const frame: SituationFrame = {
    spaceId: candidate.spaceId,
    generatedAtMs: candidate.generatedAtMs,
    ...(candidate.activeMandateSummary ? { activeMandateSummary: candidate.activeMandateSummary } : {}),
    recentFileChanges: candidate.recentFileChanges.map((f) => ({ ...f })),
    openCommitments: candidate.openCommitments.map((c) => ({ ...c })),
    ...(candidate.latestDeliberation ? { latestDeliberation: { ...candidate.latestDeliberation } } : {}),
    ...(candidate.flipAlerts && candidate.flipAlerts.length > 0 ? { flipAlerts: [...candidate.flipAlerts] } : {}),
    activeBlockers: [...candidate.activeBlockers],
  };

  const size = () => measureUtf8Bytes(frame);
  if (size() <= SITUATION_FRAME_MAX_BYTES) return frame;

  const hasOverturnedWarning = Boolean(frame.latestDeliberation?.flipWarning?.startsWith("FLIPPED:"));

  // Stage 1: Compact file paths, then drop oldest/tail file changes.
  for (const ch of frame.recentFileChanges) {
    ch.path = truncatePathTail(ch.path, 64);
  }
  while (size() > SITUATION_FRAME_MAX_BYTES && frame.recentFileChanges.length > 0) {
    frame.recentFileChanges.pop();
  }
  if (size() <= SITUATION_FRAME_MAX_BYTES) return frame;

  // Stage 2: Compact & shed tail blockers.
  frame.activeBlockers = frame.activeBlockers.map((b) => truncateChars(b, 80));
  while (size() > SITUATION_FRAME_MAX_BYTES && frame.activeBlockers.length > 0) {
    frame.activeBlockers.pop();
  }
  if (size() <= SITUATION_FRAME_MAX_BYTES) return frame;

  // Stage 3: Compact commitment titles, then shed lower-priority tail commitments.
  for (const c of frame.openCommitments) {
    c.title = truncateChars(c.title, 72);
  }
  while (size() > SITUATION_FRAME_MAX_BYTES && frame.openCommitments.length > 1) {
    frame.openCommitments.pop();
  }
  if (size() <= SITUATION_FRAME_MAX_BYTES) return frame;

  // Stage 4: Trim activeMandateSummary BEFORE touching any overturned flip warning or flipAlerts.
  if (frame.activeMandateSummary) {
    shrinkFieldToFit(
      frame.activeMandateSummary,
      (v) => {
        frame.activeMandateSummary = v;
      },
      size,
      20,
    );
  }
  if (size() <= SITUATION_FRAME_MAX_BYTES) return frame;

  // Stage 5: Shed remaining optional commitment & long mandate to protect overturned warnings/alerts.
  while (size() > SITUATION_FRAME_MAX_BYTES && frame.openCommitments.length > 0) {
    frame.openCommitments.pop();
  }
  if (size() <= SITUATION_FRAME_MAX_BYTES) return frame;

  if (size() > SITUATION_FRAME_MAX_BYTES && frame.activeMandateSummary && (hasOverturnedWarning || frame.flipAlerts)) {
    delete frame.activeMandateSummary;
  }
  if (size() <= SITUATION_FRAME_MAX_BYTES) return frame;

  // Stage 6: Compact latestDeliberation — NEVER drop an overturned "FLIPPED:" warning while keeping stale chosenOption.
  if (frame.latestDeliberation) {
    if (size() > SITUATION_FRAME_MAX_BYTES) {
      shrinkFieldToFit(
        frame.latestDeliberation.chosenOption,
        (v) => {
          frame.latestDeliberation!.chosenOption = v;
        },
        size,
        16,
      );
    }
    if (size() > SITUATION_FRAME_MAX_BYTES && frame.latestDeliberation.flipWarning) {
      if (hasOverturnedWarning) {
        shrinkFieldToFit(
          frame.latestDeliberation.flipWarning,
          (v) => {
            frame.latestDeliberation!.flipWarning = v;
          },
          size,
          24,
        );
      } else {
        frame.latestDeliberation.flipWarning = truncateChars(frame.latestDeliberation.flipWarning, 80);
        if (size() > SITUATION_FRAME_MAX_BYTES) {
          delete frame.latestDeliberation.flipWarning;
        }
      }
    }
  }
  if (size() <= SITUATION_FRAME_MAX_BYTES) return frame;

  // Stage 7: Compact/shed secondary flipAlerts while always preserving top alert slot #1.
  if (frame.flipAlerts && frame.flipAlerts.length > 0) {
    frame.flipAlerts = frame.flipAlerts.map((a) => truncateChars(a, 96));
    while (size() > SITUATION_FRAME_MAX_BYTES && frame.flipAlerts.length > 1) {
      frame.flipAlerts.pop();
    }
    if (size() > SITUATION_FRAME_MAX_BYTES && frame.flipAlerts.length === 1) {
      shrinkFieldToFit(
        frame.flipAlerts[0],
        (v) => {
          frame.flipAlerts![0] = v;
        },
        size,
        24,
      );
    }
  }
  if (size() <= SITUATION_FRAME_MAX_BYTES) return frame;

  // Stage 8: Absolute last resort — drop activeMandateSummary or entire latestDeliberation (never strip FLIPPED warning alone).
  if (size() > SITUATION_FRAME_MAX_BYTES && frame.activeMandateSummary) {
    delete frame.activeMandateSummary;
  }
  if (size() > SITUATION_FRAME_MAX_BYTES && frame.latestDeliberation) {
    delete frame.latestDeliberation;
  }

  return frame;
}

/**
 * Pure deterministic zero-LLM SituationFrame builder (UTF-8 <= 1536 bytes, < 50ms).
 */
export function buildSituationFrame(input: BuildSituationFrameInput): SituationFrame {
  const generatedAtMs = input.nowMs ?? Date.now();
  const providerChanges =
    input.folderProvider && input.mountedFolders && input.mountedFolders.length > 0
      ? input.folderProvider.getRecentChanges(input.mountedFolders, {
          sinceMs: input.sinceMs,
          maxItems: 12,
        })
      : [];
  const combinedChanges = [...providerChanges, ...(input.recentFileChanges ?? [])];
  const flipAlerts = selectFlipAlerts(input.spaceId, input.deliberations ?? [], input.mandates ?? []);

  const raw: SituationFrame = {
    spaceId: input.spaceId,
    generatedAtMs,
    activeMandateSummary: selectActiveMandateSummary(input.spaceId, input.mandates ?? []),
    recentFileChanges: selectRecentFileChanges(combinedChanges),
    openCommitments: selectOpenCommitments(input.spaceId, input.commitments ?? []),
    latestDeliberation: selectLatestDeliberation(input.spaceId, input.deliberations ?? []),
    ...(flipAlerts.length > 0 ? { flipAlerts } : {}),
    activeBlockers: selectActiveBlockers(input.activeBlockers),
  };

  const fitted = enforceSituationByteCap(raw);
  return SituationFrameSchema.parse(fitted);
}

/**
 * Async variant accepting an AsyncFolderSnapshotProvider (still 0 LLM calls, 0 direct node:fs).
 */
export async function collectSituationFrame(
  input: Omit<BuildSituationFrameInput, "folderProvider"> & { folderProvider?: AsyncFolderSnapshotProvider },
): Promise<SituationFrame> {
  const providerChanges =
    input.folderProvider && input.mountedFolders && input.mountedFolders.length > 0
      ? await input.folderProvider.getRecentChanges(input.mountedFolders, {
          sinceMs: input.sinceMs,
          maxItems: 12,
        })
      : [];
  return buildSituationFrame({
    ...input,
    folderProvider: undefined,
    recentFileChanges: [...providerChanges, ...(input.recentFileChanges ?? [])],
  });
}

/**
 * Formats SituationFrame for injection strictly into the dynamic turn context slot
 * (never into the static prompt prefix, preserving provider prompt-cache hits).
 */
export function renderSituationFrameDynamicSlot(frame: SituationFrame, buildDurationMs = 0): SituationFrameDynamicSlot {
  const validated = SituationFrameSchema.parse(frame);
  const lines: string[] = [`[SituationFrame space=${validated.spaceId}]`];
  if (validated.flipAlerts && validated.flipAlerts.length > 0) {
    lines.push(`FlipAlerts: ${validated.flipAlerts.join(" | ")}`);
  }
  if (validated.activeMandateSummary) {
    lines.push(`Mandate: ${validated.activeMandateSummary}`);
  }
  if (validated.latestDeliberation) {
    const warn = validated.latestDeliberation.flipWarning ? ` | ${validated.latestDeliberation.flipWarning}` : "";
    lines.push(`Deliberation(${validated.latestDeliberation.id}): ${validated.latestDeliberation.chosenOption}${warn}`);
  }
  if (validated.openCommitments.length > 0) {
    const list = validated.openCommitments
      .map((c) => `${c.title}(${c.posture}${c.dueAtMs !== undefined ? `,due=${c.dueAtMs}` : ""})`)
      .join("; ");
    lines.push(`Commitments: ${list}`);
  }
  if (validated.recentFileChanges.length > 0) {
    const list = validated.recentFileChanges.map((f) => `${f.kind}:${f.path}`).join(", ");
    lines.push(`Files: ${list}`);
  }
  if (validated.activeBlockers.length > 0) {
    lines.push(`Blockers: ${validated.activeBlockers.join("; ")}`);
  }

  return {
    frame: validated,
    dynamicTurnContext: lines.join("\n"),
    jsonBytes: measureUtf8Bytes(validated),
    buildDurationMs,
  };
}
