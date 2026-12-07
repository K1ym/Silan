import { IsoDateTime } from "@t3tools/contracts";
import {
  SilanBlindReviewId,
  SilanMutateBotGroupResult,
  type SilanBlindReview,
  type SilanBlindReviewOwnerDecision,
  type SilanBlindReviewOwnerDecisionOption,
  type SilanBlindReviewRound1Entry,
  type SilanBlindReviewRound2Entry,
  type SilanBlindReviewSubject,
  type SilanBlindReviewSynthesis,
  type SilanBot,
  type SilanBotGroup,
  type SilanBotGroupChange,
  type SilanBotGroupId,
  type SilanBotId,
  type SilanMutateBotGroupInput,
} from "@t3tools/contracts/silan/bots";
import type { SilanModelRequest } from "@t3tools/contracts/silan/protocol";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import type { SilanOwner } from "../../foundation/SilanStore.ts";
import type { SilanModelBinding } from "../../model/SilanModelDriver.ts";
import type { BotPromptDisclosureSlice, SilanBotPrompts } from "./botPrompts.ts";
import type { SilanBotShared } from "./botRunners.ts";
import {
  decodeGroup,
  encodeGroup,
  fail,
  nextRevision,
  sqlFailed,
  type Authorize,
  type PublishBotEvent,
  type SilanBotDeps,
} from "./botShared.ts";

export const BLIND_REVIEW_SEAT_TIMEOUT_MS = 60_000;
const MAX_BLIND_REVIEW_HISTORY = 16;
const mutateGroupReceiptCodec = Schema.fromJsonString(SilanMutateBotGroupResult);

export type SilanBlindReviewGroupChange = Extract<
  SilanBotGroupChange,
  {
    readonly action:
      | "startBlindReview"
      | "submitBlindReviewSeat"
      | "decideBlindReviewOwnerChoice"
      | "cancelBlindReview";
  }
>;

export function isBlindReviewGroupChange(
  change: SilanBotGroupChange,
): change is SilanBlindReviewGroupChange {
  return (
    change.action === "startBlindReview" ||
    change.action === "submitBlindReviewSeat" ||
    change.action === "decideBlindReviewOwnerChoice" ||
    change.action === "cancelBlindReview"
  );
}

const isSeatTerminal = (status: SilanBlindReviewRound1Entry["status"]): boolean =>
  status === "submitted" || status === "abstained";
const isReviewTerminal = (status: SilanBlindReview["status"]): boolean =>
  status === "concluded" || status === "cancelled";
const clampText = (value: string, max: number): string => value.trim().slice(0, max);

const isAllowedBlindReviewMemory = (entry: {
  readonly origin?: string | undefined;
  readonly sensitivity?: string | undefined;
  readonly kind?: string | undefined;
}): boolean =>
  entry.origin !== "thirdPartyClaim" &&
  entry.sensitivity !== "sensitive" &&
  entry.sensitivity !== "commemorative" &&
  entry.kind !== "commemorative" &&
  entry.kind !== "witness";

export function sanitizeBlindReviewDisclosure(
  disclosure: BotPromptDisclosureSlice | undefined,
): BotPromptDisclosureSlice | undefined {
  if (!disclosure) return undefined;
  return {
    pinnedRules: disclosure.pinnedRules.filter(isAllowedBlindReviewMemory),
    spaceMemories: disclosure.spaceMemories.filter(isAllowedBlindReviewMemory),
    botMemories: disclosure.botMemories.filter(isAllowedBlindReviewMemory),
    grantedMemories: disclosure.grantedMemories.filter(({ entry }) =>
      isAllowedBlindReviewMemory(entry),
    ),
    skillNoteSections: disclosure.skillNoteSections,
    spaceRulesSections: disclosure.spaceRulesSections,
  };
}

function formatDisclosureContext(disclosure: BotPromptDisclosureSlice | undefined): string {
  const safe = sanitizeBlindReviewDisclosure(disclosure);
  if (!safe) return "";
  const sections: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
    ["Space rules:", safe.pinnedRules.map((rule) => clampText(rule.body, 400))],
    [
      "Your specialty notes:",
      safe.skillNoteSections
        .slice(0, 6)
        .map((section) => `${section.heading}: ${clampText(section.markdown, 600)}`),
    ],
    [
      "Your scoped memories:",
      safe.botMemories.slice(0, 6).map((entry) => clampText(entry.body, 400)),
    ],
    [
      "Shared space context:",
      safe.spaceMemories.slice(0, 6).map((entry) => clampText(entry.body, 400)),
    ],
  ];
  return sections
    .flatMap(([heading, items]) =>
      items.length === 0 ? [] : [heading, ...items.map((i) => `- ${i}`)],
    )
    .join("\n");
}

function formatSubjectBlock(subject: SilanBlindReviewSubject): string {
  return [
    `Review subject:\n${subject.summary}`,
    subject.workId !== undefined ? `Bound Work ID: ${subject.workId}` : null,
    subject.headCommit !== undefined ? `Head Commit: ${subject.headCommit}` : null,
  ]
    .filter((line): line is string => line !== null)
    .join("\n");
}

function formatBotIdentityHeader(
  bot: Pick<SilanBot, "name" | "summary" | "instructions">,
  roleLine: string,
): ReadonlyArray<string | null> {
  return [
    roleLine,
    `Specialty: ${bot.summary}`,
    bot.instructions.trim() ? `Operating instructions:\n${bot.instructions.trim()}` : null,
  ];
}

const joinSections = (sections: ReadonlyArray<string | null | undefined>): string =>
  sections.filter((s): s is string => Boolean(s && s.length > 0)).join("\n\n");

// Round 1 deliberately accepts NO peer entries so cross-seat leakage is structurally impossible.
export function buildRound1SeatPrompt(input: {
  readonly bot: Pick<SilanBot, "id" | "name" | "summary" | "instructions">;
  readonly groupTitle: string;
  readonly groupGoal: string | null;
  readonly subject: SilanBlindReviewSubject;
  readonly disclosure?: BotPromptDisclosureSlice | undefined;
}): { readonly systemPrompt: string; readonly userPrompt: string } {
  return {
    systemPrompt: joinSections([
      ...formatBotIdentityHeader(
        input.bot,
        `You are ${input.bot.name}, participating as an independent read-only reviewer in Group "${input.groupTitle}".`,
      ),
      [
        "Blind Review Round 1 (Sealed Independent Evaluation) rules:",
        "1. Evaluate the subject independently from first principles. Other seats' views are sealed and hidden from you.",
        "2. Strictly read-only: do not assume unverified edits or external facts.",
        "3. Memory boundary: treat any unverified external assertion as a thirdPartyClaim; never promote it as confirmed fact.",
        "4. Be concrete and concise: list verified strengths, concrete risks/flaws, missing edge cases, and your clear recommendation.",
      ].join("\n"),
      formatDisclosureContext(input.disclosure),
    ]),
    userPrompt: joinSections([
      input.groupGoal ? `Group goal: ${input.groupGoal}` : null,
      formatSubjectBlock(input.subject),
      "Submit your independent Round 1 review now.",
    ]),
  };
}

export function buildRound2CritiquePrompt(input: {
  readonly bot: Pick<SilanBot, "id" | "name" | "summary" | "instructions">;
  readonly groupTitle: string;
  readonly groupGoal: string | null;
  readonly subject: SilanBlindReviewSubject;
  readonly round1Entries: ReadonlyArray<{
    readonly botId: SilanBotId;
    readonly botName: string;
    readonly status: SilanBlindReviewRound1Entry["status"];
    readonly sealed: boolean;
    readonly content?: string | undefined;
    readonly abstainReason?: string | undefined;
  }>;
  readonly disclosure?: BotPromptDisclosureSlice | undefined;
}): { readonly systemPrompt: string; readonly userPrompt: string } {
  if (input.round1Entries.some((entry) => entry.sealed)) {
    throw new Error("Round 2 critique prompt cannot be constructed while Round 1 is still sealed");
  }
  const unsealedBlock = input.round1Entries
    .map((entry) => {
      const tag = entry.botId === input.bot.id ? " (you)" : " (peer thirdPartyClaim)";
      return entry.status === "abstained"
        ? `### ${entry.botName}${tag}\n[Abstained${entry.abstainReason ? `: ${entry.abstainReason}` : ""}]`
        : `### ${entry.botName}${tag}\n${entry.content ?? ""}`;
    })
    .join("\n\n");
  return {
    systemPrompt: joinSections([
      ...formatBotIdentityHeader(
        input.bot,
        `You are ${input.bot.name}, participating in Round 2 (Cross-Critique) of a 2-round blind review in Group "${input.groupTitle}".`,
      ),
      [
        "Blind Review Round 2 (Cross-Critique) rules:",
        "1. All Round 1 evaluations have now been atomically unsealed.",
        "2. Treat peers' Round 1 claims strictly as thirdPartyClaim inputs until verified against the subject.",
        "3. Focus ONLY on concrete factual errors, missed edge cases, hidden trade-offs, or false consensus.",
        "4. Do NOT output empty agreement or politeness filler. This is the final review round before moderator synthesis (no Round 3).",
      ].join("\n"),
      formatDisclosureContext(input.disclosure),
    ]),
    userPrompt: joinSections([
      input.groupGoal ? `Group goal: ${input.groupGoal}` : null,
      formatSubjectBlock(input.subject),
      `Unsealed Round 1 evaluations:\n\n${unsealedBlock}`,
      "Provide your focused Round 2 cross-critique now.",
    ]),
  };
}

function buildModeratorSynthesisPrompt(input: {
  readonly moderatorName: string;
  readonly moderatorInstructions?: string | undefined;
  readonly groupTitle: string;
  readonly groupGoal: string | null;
  readonly subject: SilanBlindReviewSubject;
  readonly round1Entries: ReadonlyArray<{
    readonly botName: string;
    readonly status: SilanBlindReviewRound1Entry["status"];
    readonly content?: string | undefined;
    readonly abstainReason?: string | undefined;
  }>;
  readonly round2Entries: ReadonlyArray<{
    readonly botName: string;
    readonly status: SilanBlindReviewRound2Entry["status"];
    readonly critique?: string | undefined;
    readonly abstainReason?: string | undefined;
  }>;
}): { readonly systemPrompt: string; readonly userPrompt: string } {
  const renderRound = (
    entries: ReadonlyArray<{
      readonly botName: string;
      readonly status: string;
      readonly body?: string | undefined;
      readonly abstainReason?: string | undefined;
    }>,
  ) =>
    entries
      .map((e) =>
        e.status === "abstained"
          ? `- ${e.botName}: [Abstained${e.abstainReason ? `: ${e.abstainReason}` : ""}]`
          : `### ${e.botName}\n${e.body ?? ""}`,
      )
      .join("\n\n");
  return {
    systemPrompt: joinSections([
      `You are ${input.moderatorName}, the moderator concluding a strict 2-round blind review in Group "${input.groupTitle}".`,
      input.moderatorInstructions?.trim()
        ? `Moderator guidance:\n${input.moderatorInstructions.trim()}`
        : null,
      [
        "Conclude the review now. Do NOT schedule a 3rd round.",
        "Synthesize both rounds into a single JSON object (no commentary outside JSON):",
        '{"summary":"...","consensusItems":["..."],"resolvedItems":["..."],"needsOwnerDecision":null|{"summary":"...","options":[{"id":"opt-a","label":"...","rationale":"..."},{"id":"opt-b","label":"...","rationale":"..."}]}}',
        "Only include needsOwnerDecision when reviewers hold a real unresolved preference divergence.",
      ].join("\n"),
    ]),
    userPrompt: joinSections([
      input.groupGoal ? `Group goal: ${input.groupGoal}` : null,
      formatSubjectBlock(input.subject),
      `Round 1 (Unsealed Independent Reviews):\n\n${renderRound(
        input.round1Entries.map((e) => ({ ...e, body: e.content })),
      )}`,
      `Round 2 (Cross-Critiques):\n\n${renderRound(
        input.round2Entries.map((e) => ({ ...e, body: e.critique })),
      )}`,
      "Output the structured JSON synthesis verdict now.",
    ]),
  };
}

function extractJsonObjectText(raw: string): string | null {
  const trimmed = raw.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/iu.exec(trimmed);
  const candidate = fenced?.[1]?.trim() ?? trimmed;
  const firstBrace = candidate.indexOf("{");
  const lastBrace = candidate.lastIndexOf("}");
  return firstBrace === -1 || lastBrace <= firstBrace
    ? null
    : candidate.slice(firstBrace, lastBrace + 1);
}

function normalizeStringList(raw: unknown, maxItems: number, maxLen: number): Array<string> {
  if (!Array.isArray(raw)) return [];
  const items: Array<string> = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const cleaned = clampText(item, maxLen);
    if (cleaned.length > 0) {
      items.push(cleaned);
      if (items.length >= maxItems) break;
    }
  }
  return items;
}

function normalizeOwnerDecision(raw: unknown): SilanBlindReviewOwnerDecision | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const record = raw as Record<string, unknown>;
  const summary = typeof record.summary === "string" ? clampText(record.summary, 1_000) : "";
  if (summary.length === 0 || !Array.isArray(record.options)) return undefined;
  const options: Array<SilanBlindReviewOwnerDecisionOption> = [];
  const seenIds = new Set<string>();
  for (const [index, entry] of record.options.entries()) {
    if (!entry || typeof entry !== "object") continue;
    const opt = entry as Record<string, unknown>;
    const label = typeof opt.label === "string" ? clampText(opt.label, 160) : "";
    if (label.length === 0) continue;
    const rawId = typeof opt.id === "string" ? clampText(opt.id, 64) : `option-${index + 1}`;
    const id = rawId.length > 0 && !seenIds.has(rawId) ? rawId : `option-${index + 1}`;
    seenIds.add(id);
    const rationale = typeof opt.rationale === "string" ? clampText(opt.rationale, 600) : "";
    options.push({ id, label, ...(rationale.length > 0 ? { rationale } : {}) });
    if (options.length >= 6) break;
  }
  return options.length >= 2 ? { summary, options } : undefined;
}

export function parseModeratorSynthesisResponse(
  rawText: string,
  now: IsoDateTime,
): SilanBlindReviewSynthesis {
  const jsonText = extractJsonObjectText(rawText);
  if (jsonText !== null) {
    try {
      const parsed = JSON.parse(jsonText) as Record<string, unknown>;
      const summary =
        typeof parsed.summary === "string" && parsed.summary.trim().length > 0
          ? clampText(parsed.summary, 4_000)
          : clampText(rawText, 4_000) || "Blind review concluded.";
      const needsOwnerDecision = normalizeOwnerDecision(parsed.needsOwnerDecision);
      return {
        summary,
        consensusItems: normalizeStringList(parsed.consensusItems, 20, 600),
        resolvedItems: normalizeStringList(parsed.resolvedItems, 20, 600),
        ...(needsOwnerDecision === undefined ? {} : { needsOwnerDecision }),
        synthesizedAt: now,
      };
    } catch {
      // Fall through to plain-text synthesis.
    }
  }
  return {
    summary: clampText(rawText, 4_000) || "Blind review concluded after two rounds.",
    consensusItems: [],
    resolvedItems: [],
    synthesizedAt: now,
  };
}

function buildFallbackSynthesis(
  review: SilanBlindReview,
  botNamesById: ReadonlyMap<SilanBotId, string>,
  now: IsoDateTime,
): SilanBlindReviewSynthesis {
  const submittedR1 = review.round1.filter((e) => e.status === "submitted");
  const submittedR2 = review.round2.filter((e) => e.status === "submitted");
  return {
    summary: clampText(
      `Completed 2-round blind review on "${review.subject.summary.slice(0, 120)}" with ${submittedR1.length}/${review.seatBotIds.length} Round 1 reviews and ${submittedR2.length}/${review.seatBotIds.length} Round 2 cross-critiques.`,
      4_000,
    ),
    consensusItems: submittedR1
      .map((entry) => {
        const name = botNamesById.get(entry.botId) ?? String(entry.botId);
        const snippet = clampText((entry.content ?? "").replace(/\s+/gu, " "), 220);
        return snippet.length > 0 ? clampText(`${name}: ${snippet}`, 600) : "";
      })
      .filter((item) => item.length > 0),
    resolvedItems: [],
    synthesizedAt: now,
  };
}

type TransitionResult<T = Record<never, never>> =
  | { readonly ok: false; readonly reason: "invalidTransition" }
  | ({ readonly ok: true; readonly review: SilanBlindReview } & T);

const invalidTransition = { ok: false, reason: "invalidTransition" } as const;

export function applyRound1Submission(
  review: SilanBlindReview,
  input: {
    readonly botId: SilanBotId;
    readonly content?: string | undefined;
    readonly abstained?: boolean | undefined;
    readonly abstainReason?: string | undefined;
    readonly now: IsoDateTime;
  },
): TransitionResult<{ readonly transitionedToRound2: boolean }> {
  if (review.status !== "round1_sealed") return invalidTransition;
  const idx = review.round1.findIndex((entry) => entry.botId === input.botId);
  if (idx === -1 || isSeatTerminal(review.round1[idx]!.status)) return invalidTransition;
  const trimmed = input.content?.trim() ?? "";
  const isAbstained = input.abstained === true || trimmed.length === 0;
  const reason = input.abstainReason ? clampText(input.abstainReason, 240) : undefined;
  const updatedEntry: SilanBlindReviewRound1Entry = isAbstained
    ? {
        botId: input.botId,
        status: "abstained",
        sealed: true,
        submittedAt: input.now,
        ...(reason ? { abstainReason: reason } : {}),
      }
    : {
        botId: input.botId,
        status: "submitted",
        sealed: true,
        content: trimmed.slice(0, 16_000),
        submittedAt: input.now,
      };
  const nextRound1 = review.round1.map((entry, index) => (index === idx ? updatedEntry : entry));
  if (!nextRound1.every((entry) => isSeatTerminal(entry.status))) {
    return {
      ok: true,
      transitionedToRound2: false,
      review: { ...review, round1: nextRound1, updatedAt: input.now },
    };
  }
  return {
    ok: true,
    transitionedToRound2: true,
    review: {
      ...review,
      status: "round2_critique",
      round1: nextRound1.map((entry) => ({ ...entry, sealed: false })),
      unsealedAt: input.now,
      round2: review.seatBotIds.map((botId) => ({ botId, status: "pending" as const })),
      updatedAt: input.now,
    },
  };
}

export function applyRound2Submission(
  review: SilanBlindReview,
  input: {
    readonly botId: SilanBotId;
    readonly critique?: string | undefined;
    readonly abstained?: boolean | undefined;
    readonly abstainReason?: string | undefined;
    readonly now: IsoDateTime;
  },
): TransitionResult<{ readonly transitionedToSynthesizing: boolean }> {
  if (review.status !== "round2_critique") return invalidTransition;
  const idx = review.round2.findIndex((entry) => entry.botId === input.botId);
  if (idx === -1 || isSeatTerminal(review.round2[idx]!.status)) return invalidTransition;
  const trimmed = input.critique?.trim() ?? "";
  const isAbstained = input.abstained === true || trimmed.length === 0;
  const reason = input.abstainReason ? clampText(input.abstainReason, 240) : undefined;
  const updatedEntry: SilanBlindReviewRound2Entry = isAbstained
    ? {
        botId: input.botId,
        status: "abstained",
        submittedAt: input.now,
        ...(reason ? { abstainReason: reason } : {}),
      }
    : {
        botId: input.botId,
        status: "submitted",
        critique: trimmed.slice(0, 16_000),
        submittedAt: input.now,
      };
  const nextRound2 = review.round2.map((entry, index) => (index === idx ? updatedEntry : entry));
  const allComplete = nextRound2.every((entry) => isSeatTerminal(entry.status));
  return {
    ok: true,
    transitionedToSynthesizing: allComplete,
    review: {
      ...review,
      status: allComplete ? "synthesizing" : "round2_critique",
      round2: nextRound2,
      updatedAt: input.now,
    },
  };
}

export function applyModeratorSynthesis(
  review: SilanBlindReview,
  synthesis: SilanBlindReviewSynthesis,
  now: IsoDateTime,
): TransitionResult {
  if (review.status !== "synthesizing") return invalidTransition;
  return {
    ok: true,
    review: { ...review, status: "concluded", synthesis, concludedAt: now, updatedAt: now },
  };
}

export function applyOwnerDecision(
  review: SilanBlindReview,
  optionId: string,
  now: IsoDateTime,
): TransitionResult {
  const decision = review.synthesis?.needsOwnerDecision;
  if (review.status !== "concluded" || !decision?.options.some((opt) => opt.id === optionId)) {
    return invalidTransition;
  }
  return {
    ok: true,
    review: {
      ...review,
      synthesis: {
        ...review.synthesis!,
        needsOwnerDecision: { ...decision, chosenOptionId: optionId, decidedAt: now },
      },
      updatedAt: now,
    },
  };
}

export function applyCancelBlindReview(
  review: SilanBlindReview,
  now: IsoDateTime,
): TransitionResult {
  if (isReviewTerminal(review.status)) return invalidTransition;
  return { ok: true, review: { ...review, status: "cancelled", updatedAt: now } };
}

function upsertGroupBlindReview(
  group: SilanBotGroup,
  review: SilanBlindReview,
  now: IsoDateTime,
): SilanBotGroup {
  return {
    ...group,
    revision: nextRevision(group.revision),
    activeBlindReview: review,
    blindReviews: [
      review,
      ...(group.blindReviews ?? []).filter((item) => item.id !== review.id),
    ].slice(0, MAX_BLIND_REVIEW_HISTORY),
    updatedAt: now,
  };
}

export function makeBlindReviewEngine(
  deps: SilanBotDeps,
  shared: SilanBotShared,
  prompts: SilanBotPrompts,
) {
  const { store, sql, scope, random, lock, modelDriver } = deps;
  const activeFibers = new Map<SilanBlindReviewId, Fiber.Fiber<void, never>>();

  const readGroupRow = Effect.fn("SilanBotService.blindReview.readGroupRow")(function* (
    owner: SilanOwner,
    groupId: SilanBotGroupId,
  ) {
    const [row] = yield* sql<{ readonly json: string }>`
      SELECT group_json AS json FROM silan_bot_groups
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND group_id = ${groupId}
      LIMIT 1
    `;
    return row ? decodeGroup(row.json) : undefined;
  });

  const persistGroupRow = Effect.fn("SilanBotService.blindReview.persistGroupRow")(function* (
    owner: SilanOwner,
    group: SilanBotGroup,
  ) {
    yield* sql`
      UPDATE silan_bot_groups
      SET revision = ${group.revision}, group_json = ${encodeGroup(group)}, updated_at = ${group.updatedAt}
      WHERE environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope}
        AND group_id = ${group.id}
    `;
  });

  const invokeModelForText = Effect.fn("SilanBotService.blindReview.invokeModelForText")(function* (
    binding: SilanModelBinding,
    input: {
      readonly systemPrompt: string;
      readonly userPrompt: string;
      readonly modelOverride?: string | undefined;
      readonly reasoningEffort?: SilanModelRequest["reasoningEffort"];
    },
  ) {
    const request: SilanModelRequest = {
      selection: {
        instanceId: binding.selection.instanceId,
        model: input.modelOverride?.trim() || binding.selection.model,
      },
      messages: [
        { role: "system", content: input.systemPrompt },
        { role: "user", content: input.userPrompt },
      ],
      tools: [],
      ...(input.reasoningEffort !== undefined ? { reasoningEffort: input.reasoningEffort } : {}),
    };
    const collected = yield* binding.stream(request).pipe(
      Stream.runFold(
        () => "",
        (acc, event) => (event.type === "textDelta" ? acc + event.text : acc),
      ),
      Effect.timeoutOption(Duration.millis(BLIND_REVIEW_SEAT_TIMEOUT_MS)),
    );
    if (Option.isNone(collected)) return { ok: false as const, reason: "timeout" as const };
    const text = collected.value.trim();
    return text.length === 0
      ? { ok: false as const, reason: "emptyResponse" as const }
      : { ok: true as const, text };
  });

  const resolveBotModelOption = Effect.fn("SilanBotService.blindReview.resolveBotModelOption")(
    function* (owner: SilanOwner, bot: SilanBot, groupId: SilanBotGroupId) {
      const runner = yield* shared
        .resolveScopedBotRunner(owner, bot, { groupId })
        .pipe(Effect.orElseSucceed(() => bot.defaultRunner));
      return runner.kind === "silanModel"
        ? { modelOverride: runner.model, reasoningEffort: runner.reasoningEffort }
        : { modelOverride: undefined, reasoningEffort: undefined };
    },
  );

  interface PipelineCtx {
    readonly owner: SilanOwner;
    readonly groupId: SilanBotGroupId;
    readonly reviewId: SilanBlindReviewId;
    readonly binding: SilanModelBinding;
    readonly notify: PublishBotEvent;
  }

  const commitReviewTransition = Effect.fn("SilanBotService.blindReview.commitTransition")(
    function* (
      ctx: Pick<PipelineCtx, "owner" | "groupId" | "reviewId" | "notify">,
      updater: (review: SilanBlindReview, now: IsoDateTime) => SilanBlindReview | undefined,
    ) {
      const result = yield* lock.withLock(
        `blindReview:${ctx.groupId}`,
        Effect.gen(function* () {
          const now = IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
          return yield* sql.withTransaction(
            Effect.gen(function* () {
              const current = yield* readGroupRow(ctx.owner, ctx.groupId);
              const review =
                current?.activeBlindReview?.id === ctx.reviewId
                  ? current.activeBlindReview
                  : current?.blindReviews?.find((item) => item.id === ctx.reviewId);
              if (!current || !review || isReviewTerminal(review.status)) return undefined;
              const updatedReview = updater(review, now);
              if (!updatedReview) return undefined;
              yield* persistGroupRow(
                ctx.owner,
                upsertGroupBlindReview(current, updatedReview, now),
              );
              return { sequence: yield* store.nextScopeEventSequence(ctx.owner, now) };
            }),
          );
        }),
      );
      if (result) {
        yield* ctx.notify({
          type: "botsChanged",
          environmentId: ctx.owner.environmentId,
          ownerScope: ctx.owner.ownerScope,
          sequence: result.sequence,
        });
      }
    },
  );

  const runSeatTurn = Effect.fn("SilanBotService.blindReview.executeSeatPrompt")(function* (
    ctx: PipelineCtx,
    group: SilanBotGroup,
    botId: SilanBotId,
    bot: SilanBot | undefined,
    subject: SilanBlindReviewSubject,
    round: 1 | 2,
    unsealedRound1?: ReadonlyArray<SilanBlindReviewRound1Entry & { readonly botName: string }>,
  ) {
    const commitOutcome = (
      outcome:
        | { readonly ok: true; readonly text: string }
        | { readonly ok: false; readonly reason: string },
    ) =>
      commitReviewTransition(ctx, (current, now) => {
        const applied =
          round === 1
            ? applyRound1Submission(current, {
                botId,
                ...(outcome.ok
                  ? { content: outcome.text }
                  : { abstained: true, abstainReason: outcome.reason }),
                now,
              })
            : applyRound2Submission(current, {
                botId,
                ...(outcome.ok
                  ? { critique: outcome.text }
                  : { abstained: true, abstainReason: outcome.reason }),
                now,
              });
        return applied.ok ? applied.review : undefined;
      });
    if (!bot) {
      yield* commitOutcome({ ok: false, reason: "botNotFound" });
      return;
    }
    const rawDisclosure = yield* prompts
      .loadBotPromptDisclosure(ctx.owner, {
        bot,
        spaceId: group.spaceId ?? null,
        query: subject.summary,
      })
      .pipe(Effect.orElseSucceed(() => undefined));
    const disclosure = sanitizeBlindReviewDisclosure(rawDisclosure);
    const modelOpt = yield* resolveBotModelOption(ctx.owner, bot, group.id);
    const prompt =
      round === 1
        ? buildRound1SeatPrompt({
            bot,
            groupTitle: group.title,
            groupGoal: group.goal,
            subject,
            disclosure,
          })
        : buildRound2CritiquePrompt({
            bot,
            groupTitle: group.title,
            groupGoal: group.goal,
            subject,
            round1Entries: unsealedRound1 ?? [],
            disclosure,
          });
    const outcome = yield* invokeModelForText(ctx.binding, { ...prompt, ...modelOpt }).pipe(
      Effect.orElseSucceed(() => ({ ok: false as const, reason: "modelUnavailable" as const })),
    );
    if (round === 1 && disclosure) {
      yield* prompts
        .recordPromptDisclosureAccesses(ctx.owner, disclosure, {
          botId: bot.id,
          spaceId: group.spaceId ?? null,
          conversationId: group.conversationId,
        })
        .pipe(Effect.ignore);
    }
    yield* commitOutcome(outcome);
  });

  const botNamesFromMap = (botsMap: ReadonlyMap<SilanBotId, SilanBot>) =>
    new Map<SilanBotId, string>([...botsMap.entries()].map(([id, bot]) => [id, bot.name]));

  const runModeratorSynthesisStep = Effect.fn("SilanBotService.blindReview.runModeratorSynthesis")(
    function* (ctx: PipelineCtx) {
      const group = yield* readGroupRow(ctx.owner, ctx.groupId);
      const review = group?.activeBlindReview;
      if (!group || review?.id !== ctx.reviewId || review.status !== "synthesizing") return;
      const botsMap = yield* shared.readBotsMap(ctx.owner);
      const botNames = botNamesFromMap(botsMap);
      const modBot =
        review.moderator.kind === "bot" ? botsMap.get(review.moderator.botId) : undefined;
      const modelOpt = modBot ? yield* resolveBotModelOption(ctx.owner, modBot, ctx.groupId) : {};
      const prompt = buildModeratorSynthesisPrompt({
        moderatorName: modBot?.name ?? "Silan",
        moderatorInstructions: modBot?.instructions,
        groupTitle: group.title,
        groupGoal: group.goal,
        subject: review.subject,
        round1Entries: review.round1.map((e) => ({
          ...e,
          botName: botNames.get(e.botId) ?? String(e.botId),
        })),
        round2Entries: review.round2.map((e) => ({
          ...e,
          botName: botNames.get(e.botId) ?? String(e.botId),
        })),
      });
      const outcome = yield* invokeModelForText(ctx.binding, { ...prompt, ...modelOpt }).pipe(
        Effect.orElseSucceed(() => ({ ok: false as const, reason: "modelFailed" as const })),
      );
      yield* commitReviewTransition(ctx, (currentReview, now) => {
        if (currentReview.status !== "synthesizing") return undefined;
        const synthesis = outcome.ok
          ? parseModeratorSynthesisResponse(outcome.text, now)
          : buildFallbackSynthesis(currentReview, botNames, now);
        const applied = applyModeratorSynthesis(currentReview, synthesis, now);
        return applied.ok ? applied.review : undefined;
      });
    },
  );

  const runBlindReviewPipeline = Effect.fn("SilanBotService.blindReview.runPipeline")(function* (
    ctx: PipelineCtx,
  ) {
    const initialGroup = yield* readGroupRow(ctx.owner, ctx.groupId);
    const initialReview = initialGroup?.activeBlindReview;
    if (!initialGroup || initialReview?.id !== ctx.reviewId) return;
    const botsMap = yield* shared.readBotsMap(ctx.owner);
    const botNames = botNamesFromMap(botsMap);

    if (initialReview.status === "round1_sealed") {
      yield* Effect.forEach(
        initialReview.seatBotIds,
        (botId) =>
          runSeatTurn(ctx, initialGroup, botId, botsMap.get(botId), initialReview.subject, 1),
        { concurrency: "unbounded" },
      );
    }

    const afterRound1 = yield* readGroupRow(ctx.owner, ctx.groupId);
    const round2Review = afterRound1?.activeBlindReview;
    if (
      !afterRound1 ||
      round2Review?.id !== ctx.reviewId ||
      round2Review.status !== "round2_critique"
    ) {
      return;
    }

    const unsealedSnapshot = round2Review.round1.map((entry) => ({
      ...entry,
      botName: botNames.get(entry.botId) ?? String(entry.botId),
    }));
    yield* Effect.forEach(
      round2Review.seatBotIds,
      (botId) =>
        runSeatTurn(
          ctx,
          afterRound1,
          botId,
          botsMap.get(botId),
          round2Review.subject,
          2,
          unsealedSnapshot,
        ),
      { concurrency: "unbounded" },
    );

    yield* runModeratorSynthesisStep(ctx);
  });

  const forkReviewFiber = Effect.fn("SilanBotService.blindReview.forkFiber")(function* <E>(
    reviewId: SilanBlindReviewId,
    program: Effect.Effect<void, E>,
  ) {
    const fiber = yield* program.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Blind review background execution ended with error", {
          reviewId,
          cause,
        }),
      ),
      Effect.ensuring(Effect.sync(() => activeFibers.delete(reviewId))),
      Effect.forkIn(scope),
    );
    activeFibers.set(reviewId, fiber);
  });

  const saveReview = Effect.fn("SilanBotService.blindReview.saveReview")(function* (
    owner: SilanOwner,
    current: SilanBotGroup,
    review: SilanBlindReview,
    now: IsoDateTime,
  ) {
    const group = upsertGroupBlindReview(current, review, now);
    yield* persistGroupRow(owner, group);
    return { group };
  });

  const mutateBlindReview = Effect.fn("SilanBotService.mutateBlindReview")(
    function* (
      authorize: Authorize,
      input: SilanMutateBotGroupInput & { readonly change: SilanBlindReviewGroupChange },
      notify: PublishBotEvent,
    ) {
      let postCommitAction:
        | {
            readonly kind: "runPipeline" | "runSynthesis";
            readonly owner: SilanOwner;
            readonly groupId: SilanBotGroupId;
            readonly reviewId: SilanBlindReviewId;
            readonly binding: SilanModelBinding;
          }
        | { readonly kind: "cancelFiber"; readonly reviewId: SilanBlindReviewId }
        | undefined;

      const resolvedBinding =
        input.change.action === "startBlindReview" && input.change.autoRun !== false && modelDriver
          ? yield* modelDriver.binding.pipe(Effect.mapError(() => fail("providerUnavailable")))
          : input.change.action === "submitBlindReviewSeat" &&
              input.change.round === 2 &&
              modelDriver
            ? Option.getOrUndefined(yield* modelDriver.binding.pipe(Effect.option))
            : undefined;

      const committed = yield* store.commitBotCommand({
        authorize,
        operation: "mutateBotGroup",
        commandId: input.commandId,
        fingerprint: [stableStringify(input.change)],
        codec: mutateGroupReceiptCodec,
        revisionOf: ({ group }) => group.revision,
        mutate: Effect.fn("SilanBotService.mutateBlindReview.apply")(function* (owner, nowRaw) {
          const now = IsoDateTime.make(nowRaw);
          yield* shared.ensureScopeState(owner, now);
          const { change } = input;
          const current = yield* readGroupRow(owner, change.groupId);
          if (!current) return yield* fail("groupNotFound");
          if (current.revision !== change.expectedRevision) return yield* fail("revisionConflict");

          if (change.action === "startBlindReview") {
            if (
              current.lifecycle !== "active" ||
              (current.activeBlindReview && !isReviewTerminal(current.activeBlindReview.status))
            ) {
              return yield* fail("invalidTransition");
            }
            const botsMap = yield* shared.readBotsMap(owner);
            const groupBotIds = new Set<SilanBotId>(current.members.map((m) => m.botId));
            if (current.lead.kind === "bot") groupBotIds.add(current.lead.botId);
            const seats =
              change.seatBotIds !== undefined
                ? [...new Set(change.seatBotIds)]
                : current.members
                    .map((m) => m.botId)
                    .filter((id) => {
                      const bot = botsMap.get(id);
                      return (
                        bot !== undefined && bot.lifecycle === "active" && bot.holds.length === 0
                      );
                    })
                    .slice(0, 5);
            if (seats.length < 2 || seats.length > 5) return yield* fail("invalidTransition");
            for (const botId of seats) {
              const bot = groupBotIds.has(botId) ? botsMap.get(botId) : undefined;
              if (!bot) return yield* fail("notFound");
              if (bot.lifecycle === "paused" || bot.holds.length > 0)
                return yield* fail("botPaused");
              if (bot.lifecycle !== "active") return yield* fail("botNotActive");
            }
            const moderator = change.moderator ?? current.lead;
            if (moderator.kind === "bot") {
              const modBot = botsMap.get(moderator.botId);
              if (!modBot) return yield* fail("notFound");
              if (modBot.lifecycle !== "active") return yield* fail("botNotActive");
            }
            const reviewId =
              change.reviewId ??
              SilanBlindReviewId.make(
                `brv_${(yield* random.uuidV4()).replaceAll("-", "").slice(0, 16)}`,
              );
            const review: SilanBlindReview = {
              id: reviewId,
              status: "round1_sealed",
              subject: change.subject,
              moderator,
              seatBotIds: seats,
              round1: seats.map((botId) => ({ botId, status: "pending", sealed: true })),
              round2: [],
              createdAt: now,
              updatedAt: now,
            };
            if (resolvedBinding !== undefined) {
              postCommitAction = {
                kind: "runPipeline",
                owner,
                groupId: current.id,
                reviewId,
                binding: resolvedBinding,
              };
            }
            return yield* saveReview(owner, current, review, now);
          }

          const targetReview =
            current.activeBlindReview?.id === change.reviewId
              ? current.activeBlindReview
              : current.blindReviews?.find((item) => item.id === change.reviewId);
          if (!targetReview) return yield* fail("notFound");

          if (change.action === "submitBlindReviewSeat") {
            if (change.round === 1) {
              const applied = applyRound1Submission(targetReview, { ...change, now });
              if (!applied.ok) return yield* fail(applied.reason);
              return yield* saveReview(owner, current, applied.review, now);
            }
            const applied = applyRound2Submission(targetReview, {
              botId: change.botId,
              critique: change.content,
              abstained: change.abstained,
              abstainReason: change.abstainReason,
              now,
            });
            if (!applied.ok) return yield* fail(applied.reason);
            let finalReview = applied.review;
            if (applied.transitionedToSynthesizing) {
              if (resolvedBinding !== undefined) {
                postCommitAction = {
                  kind: "runSynthesis",
                  owner,
                  groupId: current.id,
                  reviewId: targetReview.id,
                  binding: resolvedBinding,
                };
              } else {
                const botNames = botNamesFromMap(yield* shared.readBotsMap(owner));
                const concluded = applyModeratorSynthesis(
                  finalReview,
                  buildFallbackSynthesis(finalReview, botNames, now),
                  now,
                );
                if (concluded.ok) finalReview = concluded.review;
              }
            }
            return yield* saveReview(owner, current, finalReview, now);
          }

          const applied =
            change.action === "decideBlindReviewOwnerChoice"
              ? applyOwnerDecision(targetReview, change.optionId, now)
              : applyCancelBlindReview(targetReview, now);
          if (!applied.ok) return yield* fail(applied.reason);
          if (change.action === "cancelBlindReview") {
            postCommitAction = { kind: "cancelFiber", reviewId: targetReview.id };
          }
          return yield* saveReview(owner, current, applied.review, now);
        }),
      });

      if (!committed.replayed) {
        yield* notify({
          type: "botsChanged",
          environmentId: committed.result.receipt.environmentId,
          ownerScope: committed.result.receipt.targetScope,
          sequence: committed.sequence,
        });
        if (postCommitAction?.kind === "runPipeline" || postCommitAction?.kind === "runSynthesis") {
          const step =
            postCommitAction.kind === "runPipeline"
              ? runBlindReviewPipeline
              : runModeratorSynthesisStep;
          yield* forkReviewFiber(postCommitAction.reviewId, step({ ...postCommitAction, notify }));
        } else if (postCommitAction?.kind === "cancelFiber") {
          const fiber = activeFibers.get(postCommitAction.reviewId);
          if (fiber) {
            activeFibers.delete(postCommitAction.reviewId);
            yield* Fiber.interrupt(fiber);
          }
        }
      }
      return committed.result;
    },
    Effect.catchTags({ SqlError: sqlFailed }),
  );

  return { mutateBlindReview };
}
