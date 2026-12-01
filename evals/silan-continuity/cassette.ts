import {
  SilanModelError,
  type SilanModelRequest,
  type SilanModelStreamEvent,
} from "@t3tools/contracts/silan/protocol";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Stream from "effect/Stream";

import type { SilanModelBinding } from "../../apps/server/src/silan/model/SilanModelDriver.ts";

// A cassette line is one model call: the normalized request fingerprint plus the
// events the real model streamed, or the error the call failed with.
export interface CassetteCall {
  readonly fingerprint: string;
  readonly events?: readonly SilanModelStreamEvent[];
  readonly error?: {
    readonly reason: SilanModelError["reason"];
    readonly status?: number;
    readonly toolIndex?: number;
    readonly providerMessage?: string;
  };
}

export interface CassetteMeta {
  readonly selection: SilanModelBinding["selection"];
  readonly reasoningEffort?: SilanModelBinding["reasoningEffort"];
  readonly contextWindowTokens?: number;
  readonly maxOutputTokens?: number;
  readonly firstOutputTimeoutMs?: number;
}

const TIMESTAMP_PATTERNS = [
  /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?/g,
  /\b1\d{12}(?:\d{0,6})\b/g,
];
const ID_PATTERNS = [
  /[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}/g,
  /\b[0-7][0-9A-HJKMNP-TV-Z]{25}\b/g,
  /\b(?:call|toolu|fc|resp|rs|msg|item|chatcmpl|cmpl)_[A-Za-z0-9][A-Za-z0-9_-]{3,}\b/g,
  /\b[0-9a-f]{24,}\b/g,
];
const OPAQUE_KEYS = new Set([
  "extraContent",
  "encrypted_content",
  "durationMs",
  "firstTokenMs",
  "startedAt",
  "firstTextAt",
  "latency",
  "modelMs",
  "thinkingMs",
  "firstTextMs",
]);

const excerpt = (value: unknown, other?: unknown) => {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  if (text === undefined) return "undefined";
  const otherText = typeof other === "string" ? other : undefined;
  if (otherText !== undefined && text.length > 160 && otherText.length > 160) {
    let offset = 0;
    while (offset < text.length && text[offset] === otherText[offset]) offset += 1;
    const start = Math.max(0, offset - 40);
    return `…${text.slice(start, start + 200)}…`;
  }
  return text.length > 160 ? `${text.slice(0, 157)}…` : text;
};

export interface CassetteNormalizer {
  readonly request: (request: SilanModelRequest) => string;
  readonly value: (value: unknown) => unknown;
}

/** IDs and wall-clock values become stable placeholders in first-appearance order. */
export function createCassetteNormalizer(): CassetteNormalizer {
  const shared = new Map<string, string>();
  const normalize =
    (placeholders: Map<string, string>) =>
    (input: unknown): unknown => {
      const placeholder = (raw: string) => {
        const seen = placeholders.get(raw);
        if (seen !== undefined) return seen;
        const next = `<id${placeholders.size + 1}>`;
        placeholders.set(raw, next);
        return next;
      };
      if (typeof input === "string") {
        let text = input;
        for (const pattern of TIMESTAMP_PATTERNS) text = text.replace(pattern, "<ts>");
        for (const pattern of ID_PATTERNS) {
          text = text.replace(pattern, (raw: string) => placeholder(raw));
        }
        return text;
      }
      if (Array.isArray(input)) return input.map(normalize(placeholders));
      if (input !== null && typeof input === "object") {
        const entries = Object.entries(input);
        const kept = entries.filter(([key]) => !OPAQUE_KEYS.has(key));
        // An object that held only wall-clock fields is absent on replay, not empty.
        if (kept.length === 0 && entries.length > 0) return undefined;
        return Object.fromEntries(
          kept.map(([key, entry]) => [key, normalize(placeholders)(entry)]),
        );
      }
      return input;
    };
  // Results comparison normalizes the whole document once, so it shares one
  // placeholder map; fingerprints normalize each request independently because
  // cross-channel call interleaving makes first-appearance order unstable.
  const value = normalize(shared);
  const sorted = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(sorted);
    if (input !== null && typeof input === "object") {
      return Object.fromEntries(
        Object.entries(input)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([key, entry]) => [key, sorted(entry)]),
      );
    }
    return input;
  };
  const request = (input: SilanModelRequest) =>
    JSON.stringify(
      sorted(
        normalize(new Map())({
          selection: input.selection,
          ...(input.temperature === undefined ? {} : { temperature: input.temperature }),
          ...(input.maxTokens === undefined ? {} : { maxTokens: input.maxTokens }),
          ...(input.reasoningEffort === undefined
            ? {}
            : { reasoningEffort: input.reasoningEffort }),
          ...(input.tools === undefined
            ? {}
            : {
                tools: Object.fromEntries(
                  input.tools.map((tool) => [
                    tool.name,
                    {
                      ...(tool.description === undefined ? {} : { description: tool.description }),
                      parameters: tool.parameters,
                    },
                  ]),
                ),
              }),
          messages: input.messages,
        }),
      ),
    );
  return { request, value };
}

export interface FingerprintDiff {
  readonly path: string;
  readonly recorded: string;
  readonly replayed: string;
}

const ID_TOKEN = /<id\d+>/g;

/**
 * Two normalized fingerprints are equivalent when they differ only by
 * placeholder renaming: literal segments must match and the <idN> tokens must
 * form a consistent bijection. Cassettes recorded with a shared placeholder map
 * (older runs) and a per-request map both satisfy this for identical requests.
 */
export function fingerprintsMatch(recorded: string, replayed: string) {
  const a = recorded.split(ID_TOKEN);
  const idsA = recorded.match(ID_TOKEN) ?? [];
  const b = replayed.split(ID_TOKEN);
  const idsB = replayed.match(ID_TOKEN) ?? [];
  if (a.length !== b.length || idsA.length !== idsB.length) return false;
  const forward = new Map<string, string>();
  const backward = new Map<string, string>();
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false;
    if (index >= idsA.length) break;
    const x = idsA[index]!;
    const y = idsB[index]!;
    if (forward.has(x)) {
      if (forward.get(x) !== y) return false;
    } else if (backward.has(y)) return false;
    else {
      forward.set(x, y);
      backward.set(y, x);
    }
  }
  return true;
}

const childPath = (path: string, key: string) => {
  if (path === "request" && (key === "tools" || key === "messages")) return key;
  if (path === "tools")
    return /^[A-Za-z_$][\w$]*$/.test(key) ? `tools[${key}]` : `tools[${JSON.stringify(key)}]`;
  return /^[A-Za-z_$][\w$]*$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;
};

function collectDiffs(
  recorded: unknown,
  replayed: unknown,
  path: string,
  out: FingerprintDiff[],
  limit: number,
) {
  if (out.length >= limit) return;
  if (recorded === replayed) return;
  const recordObject = recorded !== null && typeof recorded === "object";
  const replayObject = replayed !== null && typeof replayed === "object";
  if (!recordObject || !replayObject || Array.isArray(recorded) !== Array.isArray(replayed)) {
    out.push({
      path,
      recorded: excerpt(recorded, replayed),
      replayed: excerpt(replayed, recorded),
    });
    return;
  }
  if (Array.isArray(recorded) && Array.isArray(replayed)) {
    const length = Math.max(recorded.length, replayed.length);
    for (let index = 0; index < length && out.length < limit; index += 1) {
      collectDiffs(
        index < recorded.length ? recorded[index] : undefined,
        index < replayed.length ? replayed[index] : undefined,
        `${path}[${index}]`,
        out,
        limit,
      );
    }
    return;
  }
  const recordMap = new Map(Object.entries(recorded));
  const replayMap = new Map(Object.entries(replayed));
  const keys = [...new Set([...recordMap.keys(), ...replayMap.keys()])].sort();
  for (const key of keys) {
    collectDiffs(recordMap.get(key), replayMap.get(key), childPath(path, key), out, limit);
    if (out.length >= limit) return;
  }
}

/** Renumbers replayed placeholders to the recorded scheme for readable diffs. */
const alignPlaceholders = (recorded: string, replayed: string) => {
  const distinct = (json: string) => {
    const seen: string[] = [];
    for (const token of json.match(ID_TOKEN) ?? []) {
      if (!seen.includes(token)) seen.push(token);
    }
    return seen;
  };
  const recordedIds = distinct(recorded);
  const order = new Map(distinct(replayed).map((token, index) => [token, recordedIds[index]]));
  return replayed.replace(ID_TOKEN, (token) => order.get(token) ?? token);
};

/** Human-readable divergence between a recorded fingerprint and a replay request. */
export function diffFingerprints(
  recordedJson: string,
  replayedJson: string,
  callIndex: number,
): string {
  const diffs: FingerprintDiff[] = [];
  try {
    collectDiffs(
      JSON.parse(recordedJson),
      JSON.parse(alignPlaceholders(recordedJson, replayedJson)),
      "request",
      diffs,
      5,
    );
  } catch {
    return `call ${callIndex} · fingerprint strings differ`;
  }
  if (diffs.length === 0) return `call ${callIndex} · fingerprints match`;
  return diffs
    .map(
      ({ path, recorded, replayed }) =>
        `call ${callIndex} · ${path}\n  recorded: ${recorded}\n  replayed: ${replayed}`,
    )
    .join("\n");
}

export interface Cassette {
  // The live binding arrives as an Effect so replay never has to resolve it.
  readonly binding: (
    live: Effect.Effect<SilanModelBinding, SilanModelError>,
  ) => Effect.Effect<SilanModelBinding, SilanModelError>;
  readonly lines: string[];
  readonly divergences: string[];
  readonly leftover: () => number;
  readonly meta: CassetteMeta;
}

const appendEventsLine = (
  lines: string[],
  fingerprint: string,
  events: readonly SilanModelStreamEvent[],
) => void lines.push(JSON.stringify({ fingerprint, events } satisfies CassetteCall));

const appendErrorLine = (
  lines: string[],
  fingerprint: string,
  failure: SilanModelError,
  events: readonly SilanModelStreamEvent[],
) =>
  void lines.push(
    JSON.stringify({
      fingerprint,
      ...(events.length === 0 ? {} : { events }),
      error: {
        reason: failure.reason,
        ...(failure.status === undefined ? {} : { status: failure.status }),
        ...(failure.toolIndex === undefined ? {} : { toolIndex: failure.toolIndex }),
        ...(failure.providerMessage === undefined
          ? {}
          : { providerMessage: failure.providerMessage }),
      },
    } satisfies CassetteCall),
  );

// Records without buffering: events tap through as they arrive, then one line
// is appended on exit — events on success, error on failure, aborted with the
// partial events on interruption.
export function recordCassette(): Cassette {
  const normalizer = createCassetteNormalizer();
  const lines: string[] = [];
  const meta: {
    -readonly [K in keyof CassetteMeta]: CassetteMeta[K] | undefined;
  } = {
    selection: undefined,
    reasoningEffort: undefined,
    contextWindowTokens: undefined,
    maxOutputTokens: undefined,
    firstOutputTimeoutMs: undefined,
  };
  return {
    lines,
    divergences: [],
    leftover: () => 0,
    meta: meta as CassetteMeta,
    binding: (live) =>
      Effect.map(live, (binding) => {
        meta.selection ??= binding.selection;
        meta.reasoningEffort ??= binding.reasoningEffort;
        meta.contextWindowTokens ??= binding.contextWindowTokens;
        meta.maxOutputTokens ??= binding.maxOutputTokens;
        meta.firstOutputTimeoutMs ??= binding.firstOutputTimeoutMs;
        return {
          ...binding,
          stream: (request, signal) => {
            const fingerprint = normalizer.request(request);
            const events: SilanModelStreamEvent[] = [];
            let wroteError = false;
            return binding.stream(request, signal).pipe(
              Stream.tap((event) => Effect.sync(() => void events.push(event))),
              Stream.tapError((error) =>
                Effect.sync(() => {
                  wroteError = true;
                  appendErrorLine(lines, fingerprint, error, events);
                }),
              ),
              Stream.onExit((exit) =>
                Effect.sync(() => {
                  if (wroteError) return;
                  if (Exit.isSuccess(exit)) {
                    appendEventsLine(lines, fingerprint, events);
                    return;
                  }
                  const reason: SilanModelError["reason"] =
                    Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause)
                      ? "aborted"
                      : "protocolError";
                  appendErrorLine(lines, fingerprint, new SilanModelError({ reason }), events);
                }),
              ),
            );
          },
        };
      }),
  };
}

/**
 * Plays back recorded calls and never touches the network. Foreground and
 * summary-channel calls are claimed concurrently, so their relative order in
 * the cassette is not stable across runs; requests therefore match the first
 * pending call with the same fingerprint rather than the strict sequence.
 */
export function replayCassette(calls: readonly CassetteCall[], meta: CassetteMeta): Cassette {
  const normalizer = createCassetteNormalizer();
  const divergences: string[] = [];
  const pending = [...calls];
  let cursor = 0;
  return {
    lines: [],
    divergences,
    meta,
    leftover: () => pending.length,
    binding: () =>
      Effect.succeed({
        selection: meta.selection,
        ...(meta.reasoningEffort === undefined ? {} : { reasoningEffort: meta.reasoningEffort }),
        ...(meta.contextWindowTokens === undefined
          ? {}
          : { contextWindowTokens: meta.contextWindowTokens }),
        ...(meta.maxOutputTokens === undefined ? {} : { maxOutputTokens: meta.maxOutputTokens }),
        ...(meta.firstOutputTimeoutMs === undefined
          ? {}
          : { firstOutputTimeoutMs: meta.firstOutputTimeoutMs }),
        stream: (request) => {
          cursor += 1;
          const fingerprint = normalizer.request(request);
          const index = pending.findIndex((call) =>
            fingerprintsMatch(call.fingerprint, fingerprint),
          );
          if (index === -1) {
            // Report the closest still-pending call so the diff names the section
            // that actually changed rather than whatever happens to be first.
            const common = (fingerprintJson: string) => {
              let end = 0;
              while (end < fingerprintJson.length && fingerprintJson[end] === fingerprint[end])
                end += 1;
              return end;
            };
            const expected = pending.reduce<CassetteCall | undefined>(
              (best, call) =>
                best === undefined || common(call.fingerprint) > common(best.fingerprint)
                  ? call
                  : best,
              undefined,
            );
            const detail = expected
              ? diffFingerprints(expected.fingerprint, fingerprint, cursor)
              : `replay call ${cursor} exceeds the ${calls.length} recorded calls`;
            divergences.push(detail);
            return Stream.fail(
              new SilanModelError({ reason: "protocolError", providerMessage: detail }),
            );
          }
          const [call] = pending.splice(index, 1);
          const events = Stream.fromIterable(call?.events ?? []);
          if (call?.error) {
            return Stream.concat(events, Stream.fail(new SilanModelError(call.error)));
          }
          return events;
        },
      }),
  };
}

export interface ReplayDifference {
  readonly path: string;
  readonly recorded: string;
  readonly replayed: string;
}

/** Compares recorded results.json rows against replayed rows after normalization. */
export function diffReplayResults(
  recorded: readonly unknown[],
  replayed: readonly unknown[],
  limit = 50,
): ReplayDifference[] {
  const recordedNorm = createCassetteNormalizer();
  const replayedNorm = createCassetteNormalizer();
  const diffs: FingerprintDiff[] = [];
  collectDiffs(
    recorded.map((row) => recordedNorm.value(row)),
    replayed.map((row) => replayedNorm.value(row)),
    "results",
    diffs,
    limit,
  );
  return diffs;
}
