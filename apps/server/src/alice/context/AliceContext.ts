import type {
  AliceConversation,
  AliceMatter,
  AliceMemory,
  AliceUnderstanding,
} from "@t3tools/contracts/alice/domain";
import { AliceMessageId } from "@t3tools/contracts/alice/domain";
import {
  ALICE_MATERIAL_MAX_BYTES,
  type AliceModelMessage,
  type AliceModelToolDefinition,
} from "@t3tools/contracts/alice/protocol";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type {
  AliceAnchor,
  AliceCheckpoint,
  AliceContextTurn,
  AliceMaterial,
  AliceMatterAnchor,
} from "../foundation/AliceRunStore.ts";

import { defaultAlicePrompts } from "./AlicePrompts.ts";

const utf8 = new TextEncoder();
export const bytes = (value: string) => utf8.encode(value).byteLength;

export function utf8Prefix(text: string, maxBytes: number) {
  const buffer = utf8.encode(text);
  if (buffer.length <= maxBytes) return text;
  let end = maxBytes;
  while (end > 0 && ((buffer[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(buffer.subarray(0, end));
}

export const ALICE_DEFAULT_WINDOW = 12_288;
export const ALICE_OUTPUT_TOKENS = 1_024;
export const ALICE_MAX_TOOL_CALLS = 8;
// A JSON control-character escape takes six bytes. Allow for metadata on each page.
export const ALICE_TOOL_RESULT_BUDGET = 6 * ALICE_MATERIAL_MAX_BYTES + ALICE_MAX_TOOL_CALLS * 2_048;
const ALICE_EXCHANGE_RESERVE = 6_144;
export const aliceBaseBudget = (window = ALICE_DEFAULT_WINDOW) =>
  window - ALICE_OUTPUT_TOKENS - ALICE_EXCHANGE_RESERVE;
const ANCHOR_BUDGET = 1_400;
export const SUMMARY_OUTPUT_TOKENS = 512;
export const SUMMARY_SOURCE_LIMIT = 12;
export const RECENT_TURN_LIMIT = 32;

export function estimateAliceInput(
  messages: ReadonlyArray<AliceModelMessage>,
  tools: ReadonlyArray<AliceModelToolDefinition> = [],
) {
  return 64 + messages.length * 16 + bytes(JSON.stringify(messages)) + bytes(JSON.stringify(tools));
}

export type MaterialMetadata = Pick<
  AliceMaterial,
  "materialId" | "name" | "revision" | "digest"
> & {
  readonly sizeBytes: number;
};

type ConversationContext = Pick<AliceConversation, "title" | "revision"> & {
  readonly conversationId: AliceConversation["id"];
};

export type AliceRecall = Pick<
  AliceUnderstanding,
  "id" | "revision" | "text" | "origin" | "scope" | "source" | "confirmed" | "matterId"
>;

type MemoryRecall = Pick<
  AliceMemory,
  "id" | "revision" | "text" | "kind" | "origin" | "source" | "reference"
>;

function matterContext({ id, revision, title, summary, openQuestion, source }: AliceMatter) {
  return { matterId: id, revision, title, summary, openQuestion, source };
}

function dynamicMessage(
  materials: ReadonlyArray<MaterialMetadata>,
  conversation?: ConversationContext,
  recalled?: ReadonlyArray<AliceRecall>,
  continuingPartialReply?: true,
  memories?: ReadonlyArray<MemoryRecall>,
  matters?: ReadonlyArray<ReturnType<typeof matterContext>>,
) {
  return {
    role: "system",
    content: JSON.stringify({
      conversation,
      attachedTextSnapshots: materials,
      recalledUnderstanding: recalled,
      recalledMemories: memories,
      activeMatters: matters,
      continuingPartialReply,
    }),
  } as const;
}

export function fitsAliceInput(
  input: string,
  materials: ReadonlyArray<MaterialMetadata>,
  tools: ReadonlyArray<AliceModelToolDefinition>,
  window: number,
  conversation: ConversationContext,
  system = defaultAlicePrompts.system,
) {
  const dynamic = dynamicMessage(materials, conversation);
  return (
    estimateAliceInput([system, dynamic, { role: "user", content: input }], tools) <=
    aliceBaseBudget(window)
  );
}

export function estimateAliceExchange(exchange: ReadonlyArray<AliceModelMessage>) {
  // An appended message includes its separator from the preceding base message.
  return exchange.length === 0 ? 0 : estimateAliceInput(exchange) - estimateAliceInput([]) + 1;
}

function contextReply({ text, interrupted }: AliceContextTurn) {
  return interrupted && text !== null ? `[Interrupted response]\n${text}` : text;
}

function turnMessages(turn: AliceContextTurn): ReadonlyArray<AliceModelMessage> {
  const user = { role: "user", content: turn.input } as const;
  const content = contextReply(turn);
  return content === null ? [user] : [user, { role: "assistant", content }];
}

export function compileAliceContext(options: {
  readonly input: string;
  readonly conversation?: ConversationContext;
  readonly materials: ReadonlyArray<MaterialMetadata>;
  readonly tools: ReadonlyArray<AliceModelToolDefinition>;
  readonly checkpoint: AliceCheckpoint | undefined;
  readonly recent: ReadonlyArray<AliceContextTurn>;
  readonly exchange: ReadonlyArray<AliceModelMessage>;
  readonly partialReply?: string;
  readonly window?: number;
  readonly system?: typeof defaultAlicePrompts.system;
  readonly recalled?: ReadonlyArray<AliceRecall>;
  readonly recalledMemories?: ReadonlyArray<MemoryRecall>;
  readonly matters?: ReadonlyArray<AliceMatter>;
}) {
  const tail = [{ role: "user", content: options.input }, ...options.exchange] as const;
  let continuingPartialReply: true | undefined;
  const matters: Array<ReturnType<typeof matterContext>> = [];
  const dynamic = (recalled?: ReadonlyArray<AliceRecall>, memories?: ReadonlyArray<MemoryRecall>) =>
    dynamicMessage(
      options.materials,
      options.conversation,
      recalled,
      continuingPartialReply,
      memories,
      matters.length ? matters : undefined,
    );
  const window = options.window ?? ALICE_DEFAULT_WINDOW;
  const base = aliceBaseBudget(window);
  const exchangeSize = estimateAliceExchange(options.exchange);
  const continuationRoom = options.partialReply ? ALICE_OUTPUT_TOKENS : 0;
  const budget = Math.min(window - ALICE_OUTPUT_TOKENS, base + exchangeSize + continuationRoom);

  const prefix: AliceModelMessage[] = [options.system ?? defaultAlicePrompts.system, dynamic()];
  let active: ReadonlyArray<AliceModelMessage> = tail;
  const estimate = (history: ReadonlyArray<AliceModelMessage>) =>
    estimateAliceInput([...prefix, ...history, ...active], options.tools);
  if (estimate([]) > budget) return undefined;

  if (options.partialReply) {
    continuingPartialReply = true;
    prefix[1] = dynamic();
    const withReply = (content: string) =>
      [tail[0], { role: "assistant", content }, ...options.exchange] as const;
    active = withReply(options.partialReply);
    if (estimate([]) > budget) {
      const excerpt = fitSuffix(
        options.partialReply,
        budget,
        (messages) => estimateAliceInput([...prefix, ...messages], options.tools),
        withReply,
      );
      if (excerpt.length > 0) active = excerpt;
      else {
        continuingPartialReply = undefined;
        prefix[1] = dynamic();
        active = tail;
      }
    }
  }

  const anchors: AliceAnchor[] = [];
  const anchorMessage = (values: ReadonlyArray<AliceAnchor>) =>
    ({
      role: "system",
      content: JSON.stringify({ conversationAnchors: values }),
    }) as const;
  for (const anchor of options.checkpoint?.anchors ?? []) {
    if (estimate([anchorMessage([...anchors, anchor])]) <= budget) anchors.push(anchor);
  }
  if (anchors.length > 0) prefix.push(anchorMessage(anchors));

  const recallBudget = Math.min(budget, estimate([]) + 1_600);
  const recalled: AliceRecall[] = [];
  const memories: MemoryRecall[] = [];
  const refreshRecall = () =>
    dynamic(recalled.length ? recalled : undefined, memories.length ? memories : undefined);
  for (const matter of options.matters ?? []) {
    if (matter.status !== "active") continue;
    matters.push(matterContext(matter));
    prefix[1] = refreshRecall();
    if (estimate([]) > recallBudget) matters.pop();
  }
  const memoryCandidates = options.recalledMemories ?? [];
  const understandingCandidates = options.recalled ?? [];
  for (let i = 0; i < Math.max(memoryCandidates.length, understandingCandidates.length); i += 1) {
    const understanding = understandingCandidates[i];
    if (understanding) {
      recalled.push(understanding);
      prefix[1] = refreshRecall();
      if (estimate([]) > recallBudget) recalled.pop();
    }
    const memory = memoryCandidates[i];
    if (memory) {
      memories.push(memory);
      prefix[1] = refreshRecall();
      if (estimate([]) > recallBudget) memories.pop();
    }
  }
  prefix[1] = refreshRecall();

  let history: ReadonlyArray<AliceModelMessage> = [];
  const candidates = options.recent.filter(
    ({ ordinal }) => ordinal > (options.checkpoint?.through ?? 0),
  );
  let compact = candidates.length === RECENT_TURN_LIMIT;
  for (const turn of candidates) {
    const next = [...turnMessages(turn), ...history];
    const size = estimate(next);
    compact ||= size - exchangeSize >= base * 0.75;
    if (size > budget) {
      if (history.length === 0) history = latestRawTurn(turn, budget, estimate);
      break;
    }
    history = next;
  }

  return {
    messages: [...prefix, ...history, ...active],
    estimatedInput: estimate(history),
    compact,
  };
}

function latestRawTurn(
  turn: AliceContextTurn,
  budget: number,
  estimate: (messages: ReadonlyArray<AliceModelMessage>) => number,
): ReadonlyArray<AliceModelMessage> {
  if (turn.interrupted && turn.text) {
    const excerpt = fitSuffix(turn.text, budget, estimate, (suffix) =>
      turnMessages({ ...turn, text: suffix }),
    );
    if (excerpt.length > 0) return excerpt;
  }
  const user = (content: string): AliceModelMessage => ({ role: "user", content });
  const full = [user(turn.input)];
  return estimate(full) <= budget
    ? full
    : fitSuffix(turn.input, budget, estimate, (suffix) => [user(suffix)]);
}

function fitSuffix(
  input: string,
  budget: number,
  estimate: (messages: ReadonlyArray<AliceModelMessage>) => number,
  render: (suffix: string) => ReadonlyArray<AliceModelMessage>,
) {
  const buffer = utf8.encode(input);
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  let low = 1;
  let high = Math.min(buffer.length, budget);
  let best: ReadonlyArray<AliceModelMessage> = [];
  while (low <= high) {
    const length = Math.floor((low + high) / 2);
    let start = buffer.length - length;
    while (((buffer[start] ?? 0) & 0xc0) === 0x80) start += 1;
    const suffix = decoder.decode(buffer.subarray(start));
    const candidate = render(`[… earlier text omitted …]\n${suffix}`);
    if (estimate(candidate) <= budget) {
      if (suffix.length > 0) best = candidate;
      low = length + 1;
    } else high = length - 1;
  }
  return best;
}

const Summary = Schema.fromJsonString(
  Schema.Struct({
    anchors: Schema.Array(
      Schema.Struct({
        kind: Schema.Literals(["decision", "correction", "openQuestion"]),
        text: Schema.NonEmptyString.check(Schema.isMaxLength(280)),
        messageIds: Schema.Array(AliceMessageId).check(
          Schema.isMinLength(1),
          Schema.isMaxLength(4),
        ),
      }),
    ).check(Schema.isMaxLength(10)),
  }),
);
const decodeSummary = Schema.decodeUnknownOption(Summary);

function boundedAnchors(anchors: ReadonlyArray<AliceAnchor>) {
  const kept: AliceAnchor[] = [];
  for (const anchor of anchors) {
    if (bytes(JSON.stringify([...kept, anchor])) <= ANCHOR_BUDGET) kept.push(anchor);
  }
  return kept;
}

function utf8Suffix(text: string, maxBytes: number) {
  const buffer = utf8.encode(text);
  if (buffer.length <= maxBytes) return text;
  let start = buffer.length - maxBytes;
  while (start < buffer.length && ((buffer[start] ?? 0) & 0xc0) === 0x80) start += 1;
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(buffer.subarray(start));
}

function fitFirstSummaryEvidence<
  E extends { readonly input: string; readonly reply: string | null },
>(evidence: E, allowInputExcerpt: boolean, fits: (candidate: E) => boolean): E | undefined {
  if (fits(evidence)) return evidence;
  if (evidence.reply !== null && fits({ ...evidence, reply: null })) {
    const marker = "\n[… assistant reply truncated …]";
    let low = 0;
    let high = bytes(evidence.reply);
    let best: E = { ...evidence, reply: null };
    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      const prefix = utf8Prefix(evidence.reply, mid);
      const candidate = {
        ...evidence,
        reply: prefix.length > 0 ? `${prefix}${marker}` : null,
      };
      if (fits(candidate)) {
        best = candidate;
        low = mid + 1;
      } else high = mid - 1;
    }
    return best;
  }
  if (!allowInputExcerpt) return undefined;
  const separator = "\n[… middle text omitted …]\n";
  const totalBytes = bytes(evidence.input);
  let low = 2;
  let high = totalBytes;
  let best: E | undefined;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const half = Math.floor(mid / 2);
    const head = utf8Prefix(evidence.input, half);
    const tail = utf8Suffix(evidence.input, mid - half);
    const candidate = { ...evidence, input: `${head}${separator}${tail}`, reply: null };
    if (fits(candidate)) {
      if (head.length > 0 || tail.length > 0) best = candidate;
      low = mid + 1;
    } else high = mid - 1;
  }
  return best;
}

export function planAliceSummary(
  checkpoint: AliceCheckpoint | undefined,
  candidates: ReadonlyArray<AliceContextTurn>,
  window = ALICE_DEFAULT_WINDOW,
  compaction = defaultAlicePrompts.compaction,
  matters: ReadonlyArray<AliceMatter> = [],
) {
  const previous = checkpoint?.anchors ?? [];
  const sources: AliceContextTurn[] = [];
  const dialogue: Array<{
    messageId: AliceMessageId;
    revision: number;
    input: string;
    reply: string | null;
  }> = [];
  const messages = (turns: typeof dialogue) => [
    compaction,
    { role: "user", content: JSON.stringify({ previous, turns }) } as const,
  ];
  const base = aliceBaseBudget(window);
  const summaryBudget = window - SUMMARY_OUTPUT_TOKENS;
  // Compact the oldest complete prefix, aiming to free the 75% to 50% gap and anchor space.
  const target = base * (0.75 - 0.5) + ANCHOR_BUDGET;
  let sourceSize = 0;
  for (const turn of candidates) {
    const { messageId, revision, input } = turn;
    const rawEvidence = { messageId, revision, input, reply: contextReply(turn) };
    const evidence =
      dialogue.length === 0
        ? fitFirstSummaryEvidence(
            rawEvidence,
            candidates.length > 1,
            (candidate) => estimateAliceInput(messages([candidate])) <= summaryBudget,
          )
        : estimateAliceInput(messages([...dialogue, rawEvidence])) <= summaryBudget
          ? rawEvidence
          : undefined;
    if (!evidence) break;
    sources.push(turn);
    dialogue.push(evidence);
    sourceSize += estimateAliceExchange(turnMessages(turn));
    if (sourceSize >= target) break;
  }

  const last = sources.at(-1);
  if (!last) return undefined;

  const knownSources = new Map(
    [...previous.flatMap((anchor) => anchor.sources), ...sources].map((source) => [
      source.messageId,
      { messageId: source.messageId, revision: source.revision },
    ]),
  );
  const positions = new Map(sources.map(({ messageId, ordinal }) => [messageId, ordinal]));
  const matterAnchors = matters
    .flatMap(({ id, revision, status }): AliceMatterAnchor[] =>
      status === "active" ? [{ matterId: id, revision }] : [],
    )
    .slice(0, 4);
  return {
    messages: messages(dialogue),
    previous: checkpoint?.through ?? 0,
    through: last.ordinal,
    sources,
    matterAnchors,
    anchors: (output: string) => {
      const parsed = decodeSummary(output);
      if (Option.isNone(parsed)) return undefined;
      const fresh: Array<{ anchor: AliceAnchor; ordinal: number }> = [];
      for (const { kind, text, messageIds } of parsed.value.anchors) {
        const references = messageIds.flatMap((id) => {
          const found = knownSources.get(id);
          return found ? [found] : [];
        });
        if (references.length !== messageIds.length) return undefined;
        const ordinal = Math.max(0, ...messageIds.map((id) => positions.get(id) ?? 0));
        if (ordinal > 0) fresh.push({ anchor: { kind, text, sources: references }, ordinal });
      }
      if (fresh.length === 0) {
        return parsed.value.anchors.length === 0 && matterAnchors.length > 0 ? previous : undefined;
      }
      const newest = fresh.sort((a, b) => b.ordinal - a.ordinal).map(({ anchor }) => anchor);
      const ordered = [
        ...newest.filter(({ kind }) => kind === "correction"),
        ...previous,
        ...newest.filter(({ kind }) => kind !== "correction"),
      ];
      const seen = new Set<string>();
      const anchors = boundedAnchors(
        ordered.filter((anchor) => {
          const key = JSON.stringify(anchor);
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        }),
      );
      return anchors.some((anchor) => newest.includes(anchor)) ? anchors : undefined;
    },
  };
}
