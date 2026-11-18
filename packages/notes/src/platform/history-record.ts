import { normalizeVersion } from "../core/workspace-state.ts";
import type { HistoryPart, PageVersion } from "../core/types.ts";
import { historyId } from "./record-ids.ts";

/** A checkpoint may span several records. Its generation keeps a rewritten checkpoint from mixing with older parts. */

const CHUNK_CHARACTERS = 12 * 1024;

/** A short digest of a checkpoint's JSON: the same words, the same
 *  generation, wherever it is cut. */
function generationOf(payload: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let index = 0; index < payload.length; index += 1) {
    const code = payload.charCodeAt(index);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b ^ code, 0x5bd1e995);
  }
  return `${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}${payload.length.toString(36)}`;
}

const parted = new WeakMap<PageVersion, Array<{ id: string; value: HistoryPart }>>();

/** A checkpoint as the records that keep it. */
export function historyParts(version: PageVersion): Array<{ id: string; value: HistoryPart }> {
  const known = parted.get(version);
  if (known) return known;
  const payload = JSON.stringify(version);
  const pieces: string[] = [];
  for (let start = 0; start < payload.length;) {
    let end = Math.min(start + CHUNK_CHARACTERS, payload.length);
    // JSON.stringify leaves valid emoji as UTF-16 pairs. A record cannot
    // contain a lone surrogate, even when a later part would complete it.
    const last = payload.charCodeAt(end - 1);
    if (end < payload.length && last >= 0xd800 && last <= 0xdbff) end--;
    pieces.push(payload.slice(start, end));
    start = end;
  }
  const generation = generationOf(payload);
  const parts = pieces.map((piece, part) => ({
    id: historyId(version.page_id, version.id, part),
    value: {
      page: version.page_id,
      version: version.id,
      generation,
      created_at: version.created_at,
      part,
      parts: pieces.length,
      payload: piece,
    },
  }));
  parted.set(version, parts);
  return parts;
}

function isHistoryPart(value: unknown): value is HistoryPart {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.page === "string" &&
    typeof candidate.version === "string" &&
    typeof candidate.generation === "string" &&
    typeof candidate.created_at === "string" &&
    typeof candidate.part === "number" &&
    Number.isInteger(candidate.part) &&
    candidate.part >= 0 &&
    typeof candidate.parts === "number" &&
    Number.isInteger(candidate.parts) &&
    candidate.parts >= 1 &&
    typeof candidate.payload === "string"
  );
}

/** The checkpoint its parts make, when every part of one generation is
 *  there: never a partial or mixed-generation one. */
export function versionOfParts(
  parts: ReadonlyArray<readonly [string, unknown]>,
): PageVersion | null {
  const all = parts.flatMap(([, value]) => (isHistoryPart(value) ? [value] : []));
  const header = all.find((part) => part.part === 0);
  if (!header) return null;
  const matching = all
    .filter((part) => part.generation === header.generation)
    .toSorted((a, b) => a.part - b.part);
  if (matching.length !== header.parts || matching.some((part, index) => part.part !== index))
    return null;
  try {
    const version = normalizeVersion(JSON.parse(matching.map((part) => part.payload).join("")));
    return version && version.id === header.version && version.page_id === header.page
      ? version
      : null;
  } catch {
    // A payload that does not read as a checkpoint cannot affect the page.
    return null;
  }
}
