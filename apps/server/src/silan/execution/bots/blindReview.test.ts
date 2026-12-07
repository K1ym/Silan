import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  AuthSessionId,
  AuthStandardClientScopes,
  CommandId,
  EnvironmentId,
  IsoDateTime,
  ProviderInstanceId,
} from "@t3tools/contracts";
import {
  SilanBlindReviewId,
  SilanBotId,
  type SilanBlindReview,
} from "@t3tools/contracts/silan/bots";
import { SilanPrincipalId, SilanRevision } from "@t3tools/contracts/silan/domain";
import type { SilanModelRequest, SilanModelStreamEvent } from "@t3tools/contracts/silan/protocol";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vite-plus/test";

import type { AuthenticatedSession } from "../../../auth/EnvironmentAuth.ts";
import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as AuthSessions from "../../../persistence/AuthSessions.ts";
import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import * as Silan from "../../layer.ts";
import { SilanMemoryStore } from "../../memory/SilanMemoryStore.ts";
import { SilanModelDriver, type SilanModelBinding } from "../../model/SilanModelDriver.ts";
import * as SilanService from "../../runtime/SilanService.ts";
import {
  BLIND_REVIEW_SEAT_TIMEOUT_MS,
  applyCancelBlindReview,
  applyModeratorSynthesis,
  applyOwnerDecision,
  applyRound1Submission,
  applyRound2Submission,
  buildRound1SeatPrompt,
  buildRound2CritiquePrompt,
  parseModeratorSynthesisResponse,
  sanitizeBlindReviewDisclosure,
} from "./blindReview.ts";

const environmentId = EnvironmentId.make("silan-blind-review-env");
const owner: AuthenticatedSession = {
  sessionId: AuthSessionId.make("blind-review-owner-session"),
  subject: "one-time-token",
  method: "bearer-access-token",
  scopes: AuthStandardClientScopes,
};

const identityLayer = Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
  getEnvironmentId: Effect.succeed(environmentId),
});

const registerOwner = Effect.gen(function* () {
  const sessions = yield* AuthSessions.AuthSessionRepository;
  const issuedAt = yield* DateTime.now;
  yield* sessions.create({
    ...owner,
    scopes: [...owner.scopes],
    issuedAt,
    expiresAt: DateTime.add(issuedAt, { days: 7 }),
    client: {
      label: null,
      ipAddress: null,
      userAgent: null,
      deviceType: "desktop",
      os: null,
      browser: null,
    },
  });
});

function makeTestLayer(modelBinding: SilanModelBinding) {
  const base = Layer.mergeAll(
    SqlitePersistence.layerMemory,
    identityLayer,
    NodeServices.layer,
    NodeCrypto.layer,
  );
  const auth = AuthSessions.layer.pipe(Layer.provide(base));
  const modelLayer = Layer.succeed(SilanModelDriver, {
    binding: Effect.succeed(modelBinding),
  });
  return Silan.layerServices.pipe(
    Layer.provide(modelLayer),
    Layer.provideMerge(Layer.mergeAll(base, auth)),
  );
}

const makeTextStream = (text: string): Stream.Stream<SilanModelStreamEvent, never> =>
  Stream.fromIterable<SilanModelStreamEvent>([
    { type: "responseStarted", model: "test-model" },
    { type: "textDelta", text },
    { type: "completed", finishReason: "stop" },
  ]);

const promptTextOf = (req: SilanModelRequest): string =>
  req.messages
    .map((m) => ("content" in m && typeof m.content === "string" ? m.content : ""))
    .join("\n");

it("enforces Round 1 sealing, atomic unsealing, hard 2-round limit, and memory boundary in pure helpers", () => {
  const botA = SilanBotId.make("bot_alpha");
  const botB = SilanBotId.make("bot_beta");
  const now1 = IsoDateTime.make("2026-12-07T06:00:00.000Z");
  const now2 = IsoDateTime.make("2026-12-07T06:00:05.000Z");
  const now3 = IsoDateTime.make("2026-12-07T06:00:10.000Z");

  const initial: SilanBlindReview = {
    id: SilanBlindReviewId.make("brv_pure_1"),
    status: "round1_sealed",
    subject: { summary: "Evaluate migration strategy A vs B" },
    moderator: { kind: "silan" },
    seatBotIds: [botA, botB],
    round1: [
      { botId: botA, status: "pending", sealed: true },
      { botId: botB, status: "pending", sealed: true },
    ],
    round2: [],
    createdAt: now1,
    updatedAt: now1,
  };

  // Seat A submits first: review stays round1_sealed and sealed remains true.
  const step1 = applyRound1Submission(initial, {
    botId: botA,
    content: "SECRET_ROUND1_ALPHA_FINDING",
    now: now1,
  });
  expect(step1.ok).toBe(true);
  if (!step1.ok) return;
  expect(step1.transitionedToRound2).toBe(false);
  expect(step1.review.status).toBe("round1_sealed");
  expect(step1.review.unsealedAt).toBeUndefined();
  expect(step1.review.round1[0]?.sealed).toBe(true);

  // Round 2 prompt builder refuses to build while Round 1 is still sealed.
  expect(() =>
    buildRound2CritiquePrompt({
      bot: { id: botB, name: "Beta", summary: "Reviewer", instructions: "" },
      groupTitle: "Arch Review",
      groupGoal: null,
      subject: initial.subject,
      round1Entries: step1.review.round1.map((entry) => ({
        botId: entry.botId,
        botName: entry.botId === botA ? "Alpha" : "Beta",
        status: entry.status,
        sealed: entry.sealed,
        content: entry.content,
      })),
    }),
  ).toThrow(/still sealed/);

  // Seat B submits: atomic unsealing transitions to round2_critique.
  const step2 = applyRound1Submission(step1.review, {
    botId: botB,
    content: "SECRET_ROUND1_BETA_FINDING",
    now: now2,
  });
  expect(step2.ok).toBe(true);
  if (!step2.ok) return;
  expect(step2.transitionedToRound2).toBe(true);
  expect(step2.review.status).toBe("round2_critique");
  expect(step2.review.unsealedAt).toBe(now2);
  expect(step2.review.round1.every((e) => !e.sealed)).toBe(true);

  // Round 2 finishes -> hard cap at 2 rounds, directly transitions to synthesizing.
  const r2a = applyRound2Submission(step2.review, {
    botId: botA,
    critique: "Beta missed rollback latency",
    now: now2,
  });
  expect(r2a.ok).toBe(true);
  if (!r2a.ok) return;
  expect(r2a.transitionedToSynthesizing).toBe(false);

  const r2b = applyRound2Submission(r2a.review, {
    botId: botB,
    critique: "Alpha overestimated disk IO",
    now: now3,
  });
  expect(r2b.ok).toBe(true);
  if (!r2b.ok) return;
  expect(r2b.transitionedToSynthesizing).toBe(true);
  expect(r2b.review.status).toBe("synthesizing");

  // Extra submissions after Round 2 are strictly rejected (no Round 3 loop).
  expect(
    applyRound2Submission(r2b.review, {
      botId: botA,
      critique: "Attempt round 3",
      now: now3,
    }).ok,
  ).toBe(false);

  // Moderator synthesis + owner decision.
  const synthesis = parseModeratorSynthesisResponse(
    JSON.stringify({
      summary: "Both seats agree on dual-write validation; choose cutover window.",
      consensusItems: ["Add idempotency keys before cutover"],
      resolvedItems: ["Disk IO overhead is negligible at current QPS"],
      needsOwnerDecision: {
        summary: "Choose cutover strategy",
        options: [
          { id: "gradual", label: "Gradual shadow rollout", rationale: "Lowest blast radius" },
          { id: "bigbang", label: "Weekend maintenance cutover", rationale: "Fastest completion" },
        ],
      },
    }),
    now3,
  );
  const concluded = applyModeratorSynthesis(r2b.review, synthesis, now3);
  expect(concluded.ok).toBe(true);
  if (!concluded.ok) return;
  expect(concluded.review.status).toBe("concluded");
  expect(concluded.review.synthesis?.needsOwnerDecision?.options).toHaveLength(2);

  // Owner chooses a valid option; invalid options fail.
  expect(applyOwnerDecision(concluded.review, "nonexistent", now3).ok).toBe(false);
  const decided = applyOwnerDecision(concluded.review, "gradual", now3);
  expect(decided.ok).toBe(true);
  if (!decided.ok) return;
  expect(decided.review.synthesis?.needsOwnerDecision?.chosenOptionId).toBe("gradual");
  expect(applyCancelBlindReview(decided.review, now3).ok).toBe(false);

  // Memory boundary sanitizer strips thirdPartyClaim, sensitive, and commemorative entries.
  const sanitized = sanitizeBlindReviewDisclosure({
    pinnedRules: [],
    spaceMemories: [
      {
        id: "m1" as never,
        origin: "thirdPartyClaim",
        body: "LEAK_THIRD_PARTY",
      } as never,
      {
        id: "m2" as never,
        origin: "userStated",
        sensitivity: "sensitive",
        body: "LEAK_SENSITIVE",
      } as never,
      {
        id: "m3" as never,
        origin: "userStated",
        sensitivity: "standard",
        kind: "fact",
        body: "SAFE_SPACE_FACT",
      } as never,
    ],
    botMemories: [],
    grantedMemories: [],
    skillNoteSections: [],
    spaceRulesSections: [],
  });
  expect(sanitized?.spaceMemories.map((m) => m.body)).toEqual(["SAFE_SPACE_FACT"]);

  const r1Prompt = buildRound1SeatPrompt({
    bot: { id: botA, name: "Alpha", summary: "Architect", instructions: "" },
    groupTitle: "Review Group",
    groupGoal: "Decide safely",
    subject: initial.subject,
    disclosure: sanitized,
  });
  expect(r1Prompt.systemPrompt).toContain("SAFE_SPACE_FACT");
  expect(r1Prompt.systemPrompt).not.toContain("LEAK_THIRD_PARTY");
  expect(r1Prompt.systemPrompt).not.toContain("LEAK_SENSITIVE");
  expect(r1Prompt.userPrompt).not.toContain("SECRET_ROUND1_BETA_FINDING");
});

it.effect(
  "isolates Round 1 seat prompts (zero leakage even when Seat A finishes before Seat B starts), unseals atomically into Round 2, concludes after strictly 2 rounds, and honors memory boundaries",
  () =>
    Effect.gen(function* () {
      const seatAFinished = yield* Deferred.make<void>();
      const allDone = yield* Deferred.make<void>();
      const capturedRequests: Array<{ readonly phase: string; readonly prompt: string }> = [];

      const modelBinding: SilanModelBinding = {
        selection: {
          instanceId: ProviderInstanceId.make("silan-model"),
          model: "test-model",
        },
        stream: (request) => {
          const fullPrompt = promptTextOf(request);
          const isRound1 = fullPrompt.includes("Round 1 (Sealed Independent Evaluation)");
          const isRound2 = fullPrompt.includes("Round 2 (Cross-Critique)");
          const isModerator = fullPrompt.includes("the moderator concluding a strict 2-round");

          if (isRound1 && fullPrompt.includes("You are Seat Alpha")) {
            capturedRequests.push({ phase: "r1-alpha", prompt: fullPrompt });
            return Stream.unwrap(
              Effect.gen(function* () {
                yield* Deferred.succeed(seatAFinished, undefined);
                return makeTextStream("ALPHA_UNIQUE_R1_TOKEN: prefer SQLite WAL mode");
              }),
            );
          }
          if (isRound1 && fullPrompt.includes("You are Seat Beta")) {
            return Stream.unwrap(
              Effect.gen(function* () {
                // Force Seat Beta to start AFTER Seat Alpha has finished Round 1.
                yield* Deferred.await(seatAFinished);
                capturedRequests.push({ phase: "r1-beta", prompt: fullPrompt });
                return makeTextStream("BETA_UNIQUE_R1_TOKEN: watch checkpoint lock contention");
              }),
            );
          }
          if (isRound2 && fullPrompt.includes("You are Seat Alpha")) {
            capturedRequests.push({ phase: "r2-alpha", prompt: fullPrompt });
            return makeTextStream("Alpha critique: Beta's lock contention point is valid.");
          }
          if (isRound2 && fullPrompt.includes("You are Seat Beta")) {
            capturedRequests.push({ phase: "r2-beta", prompt: fullPrompt });
            return makeTextStream("Beta critique: Alpha's WAL choice needs busy_timeout=5000.");
          }
          if (isModerator) {
            capturedRequests.push({ phase: "moderator", prompt: fullPrompt });
            return makeTextStream(
              JSON.stringify({
                summary: "Adopt WAL with busy_timeout=5000; choose sync mode.",
                consensusItems: ["Enable WAL mode", "Set busy_timeout=5000"],
                resolvedItems: ["No extra sharding required at current scale"],
                needsOwnerDecision: {
                  summary: "Pick synchronous durability level",
                  options: [
                    { id: "normal", label: "SYNCHRONOUS=NORMAL", rationale: "Faster commits" },
                    { id: "full", label: "SYNCHRONOUS=FULL", rationale: "Strictest durability" },
                  ],
                },
              }),
            );
          }
          return makeTextStream("unexpected-call");
        },
      };

      const layer = makeTestLayer(modelBinding);

      return yield* Effect.gen(function* () {
        yield* registerOwner;
        const silan = yield* SilanService.SilanService;
        const memoryStore = yield* SilanMemoryStore;

        const space = (yield* silan.mutateSpace(owner, {
          commandId: CommandId.make("cmd-br-space"),
          change: { action: "create", title: "SQLite 架构评审", goal: "评估并发写入方案" },
        })).space;

        const botA = (yield* silan.mutateBot(owner, {
          commandId: CommandId.make("cmd-br-bot-a"),
          change: {
            action: "create",
            name: "Seat Alpha",
            summary: "Storage engineer",
            tenancy: "permanent",
            defaultRunner: { kind: "silanModel" },
          },
        })).bot;
        const botB = (yield* silan.mutateBot(owner, {
          commandId: CommandId.make("cmd-br-bot-b"),
          change: {
            action: "create",
            name: "Seat Beta",
            summary: "Reliability reviewer",
            tenancy: "permanent",
            defaultRunner: { kind: "silanModel" },
          },
        })).bot;

        yield* silan.setSpaceGovernance(owner, {
          commandId: CommandId.make("cmd-br-space-gov"),
          spaceId: space.id,
          memberships: [
            { operation: "upsert", botId: botA.id, role: "reviewer", access: "readOnly" },
            { operation: "upsert", botId: botB.id, role: "reviewer", access: "readOnly" },
          ],
        });

        // Seed memory boundaries: one thirdPartyClaim, one Alpha-private bot memory, one Beta-private memory, one safe space fact.
        const ownerPrincipalId = SilanPrincipalId.make(owner.subject);
        const memOwner = {
          environmentId,
          ownerScope: space.ownerScope,
          principalId: ownerPrincipalId,
        };
        yield* memoryStore.record(memOwner, {
          kind: "fact",
          scope: { kind: "space", spaceId: space.id },
          origin: "thirdPartyClaim",
          author: { kind: "silan" },
          status: "active",
          summary: "Unverified gossip",
          body: "FORBIDDEN_THIRD_PARTY_CLAIM_SECRET",
        });
        yield* memoryStore.record(memOwner, {
          kind: "fact",
          scope: { kind: "bot", botId: botA.id },
          origin: "userStated",
          author: { kind: "user", principalId: ownerPrincipalId },
          status: "active",
          summary: "Alpha private note",
          body: "ALPHA_PRIVATE_BOT_MEMORY_SECRET",
        });
        yield* memoryStore.record(memOwner, {
          kind: "fact",
          scope: { kind: "bot", botId: botB.id },
          origin: "userStated",
          author: { kind: "user", principalId: ownerPrincipalId },
          status: "active",
          summary: "Beta private note",
          body: "BETA_PRIVATE_BOT_MEMORY_VISIBLE_TO_BETA",
        });
        yield* memoryStore.record(memOwner, {
          kind: "workingRule",
          ruleKey: "code.format",
          ruleValue: "bullets",
          scope: { kind: "space", spaceId: space.id },
          origin: "userStated",
          author: { kind: "user", principalId: ownerPrincipalId },
          status: "active",
          pinned: true,
          summary: "Pinned space rule",
          body: "PINNED_SPACE_RULE_VISIBLE_TO_SEATS",
        });

        const group = (yield* silan.mutateBotGroup(owner, {
          commandId: CommandId.make("cmd-br-group"),
          change: {
            action: "create",
            title: "数据库盲评小组",
            goal: "独立评审 SQLite 并发写方案",
            spaceId: space.id,
            members: [
              { botId: botA.id, role: "reviewer" },
              { botId: botB.id, role: "reviewer" },
            ],
          },
        })).group;

        // Subscribe to Silan stream and wait for the initial snapshot before starting so no botsChanged event is missed.
        const streamReady = yield* Deferred.make<void>();
        const streamQueue = yield* Queue.unbounded<void>();
        yield* silan.subscribe(owner, { includeBots: true }).pipe(
          Stream.runForEach((event) =>
            event.type === "snapshot"
              ? Deferred.succeed(streamReady, undefined).pipe(Effect.asVoid)
              : event.type === "botsChanged"
                ? Queue.offer(streamQueue, undefined).pipe(Effect.asVoid)
                : Effect.void,
          ),
          Effect.forkScoped,
        );
        yield* Deferred.await(streamReady);

        const started = yield* silan.mutateBotGroup(owner, {
          commandId: CommandId.make("cmd-br-start"),
          change: {
            action: "startBlindReview",
            groupId: group.id,
            expectedRevision: group.revision,
            subject: {
              summary: "Review SQLite WAL + checkpoint batching design",
              headCommit: "abc1234",
            },
          },
        });
        expect(started.group.activeBlindReview?.status).toBe("round1_sealed");
        const reviewId = started.group.activeBlindReview!.id;

        const refreshGroup = () =>
          silan
            .getBotRoster(owner, {})
            .pipe(Effect.map((roster) => roster.groups.find((g) => g.id === group.id)));
        let latestGroup = (yield* refreshGroup()) ?? started.group;
        while (latestGroup.activeBlindReview?.status !== "concluded") {
          yield* Queue.take(streamQueue);
          const found = yield* refreshGroup();
          if (found) latestGroup = found;
        }
        yield* Deferred.succeed(allDone, undefined);

        const review = latestGroup.activeBlindReview!;
        expect(review.status).toBe("concluded");
        expect(review.unsealedAt).toBeDefined();
        expect(review.concludedAt).toBeDefined();
        expect(review.round1.every((e) => e.status === "submitted" && e.sealed === false)).toBe(
          true,
        );
        expect(review.round2.every((e) => e.status === "submitted")).toBe(true);

        // Hard 2-round cap: exactly 2 (R1) + 2 (R2) + 1 (moderator) = 5 model calls.
        expect(capturedRequests).toHaveLength(5);

        const r1Alpha = capturedRequests.find((r) => r.phase === "r1-alpha")!;
        const r1Beta = capturedRequests.find((r) => r.phase === "r1-beta")!;
        const r2Alpha = capturedRequests.find((r) => r.phase === "r2-alpha")!;
        const r2Beta = capturedRequests.find((r) => r.phase === "r2-beta")!;

        // 100% Round 1 sealing: Seat Beta ran AFTER Seat Alpha finished, yet NEVER saw Alpha's Round 1 text!
        expect(r1Beta.prompt).not.toContain("ALPHA_UNIQUE_R1_TOKEN");
        expect(r1Alpha.prompt).not.toContain("BETA_UNIQUE_R1_TOKEN");

        // Round 2 cross-critique receives ALL unsealed Round 1 evaluations.
        expect(r2Alpha.prompt).toContain("ALPHA_UNIQUE_R1_TOKEN");
        expect(r2Alpha.prompt).toContain("BETA_UNIQUE_R1_TOKEN");
        expect(r2Beta.prompt).toContain("ALPHA_UNIQUE_R1_TOKEN");
        expect(r2Beta.prompt).toContain("BETA_UNIQUE_R1_TOKEN");

        // Memory boundary isolation: thirdPartyClaim & cross-bot private memories NEVER leak!
        expect(r1Beta.prompt).toContain("PINNED_SPACE_RULE_VISIBLE_TO_SEATS");
        expect(r1Beta.prompt).not.toContain("FORBIDDEN_THIRD_PARTY_CLAIM_SECRET");
        expect(r1Beta.prompt).not.toContain("ALPHA_PRIVATE_BOT_MEMORY_SECRET");
        expect(r1Alpha.prompt).toContain("PINNED_SPACE_RULE_VISIBLE_TO_SEATS");
        expect(r1Alpha.prompt).not.toContain("FORBIDDEN_THIRD_PARTY_CLAIM_SECRET");
        expect(r1Alpha.prompt).not.toContain("BETA_PRIVATE_BOT_MEMORY_VISIBLE_TO_BETA");

        // Structured moderator synthesis & owner one-click decision.
        expect(review.synthesis?.consensusItems).toEqual([
          "Enable WAL mode",
          "Set busy_timeout=5000",
        ]);
        expect(review.synthesis?.resolvedItems).toEqual([
          "No extra sharding required at current scale",
        ]);
        expect(review.synthesis?.needsOwnerDecision?.options.map((o) => o.id)).toEqual([
          "normal",
          "full",
        ]);

        const decided = yield* silan.mutateBotGroup(owner, {
          commandId: CommandId.make("cmd-br-decide"),
          change: {
            action: "decideBlindReviewOwnerChoice",
            groupId: group.id,
            expectedRevision: latestGroup.revision,
            reviewId,
            optionId: "normal",
          },
        });
        expect(decided.group.activeBlindReview?.synthesis?.needsOwnerDecision?.chosenOptionId).toBe(
          "normal",
        );
      }).pipe(Effect.provide(layer));
    }),
);

it.effect(
  "marks a timed-out Round 1 seat as abstained via TestClock and completes Round 2 + synthesis cleanly",
  () =>
    Effect.gen(function* () {
      const seatBStalled = yield* Deferred.make<void>();
      const modelBinding: SilanModelBinding = {
        selection: {
          instanceId: ProviderInstanceId.make("silan-model"),
          model: "test-model",
        },
        stream: (request) => {
          const fullPrompt = promptTextOf(request);
          if (
            fullPrompt.includes("Round 1 (Sealed Independent Evaluation)") &&
            fullPrompt.includes("You are Slow Seat")
          ) {
            return Stream.unwrap(
              Deferred.succeed(seatBStalled, undefined).pipe(Effect.andThen(Effect.never)),
            );
          }
          if (fullPrompt.includes("the moderator concluding a strict 2-round")) {
            return makeTextStream(
              JSON.stringify({
                summary: "Concluded with one seat abstained on timeout.",
                consensusItems: ["Proceed with Fast Seat recommendation"],
                resolvedItems: [],
              }),
            );
          }
          return makeTextStream("Fast Seat analysis");
        },
      };

      const layer = makeTestLayer(modelBinding);

      return yield* Effect.gen(function* () {
        yield* registerOwner;
        const silan = yield* SilanService.SilanService;
        const botFast = (yield* silan.mutateBot(owner, {
          commandId: CommandId.make("cmd-to-bot-1"),
          change: {
            action: "create",
            name: "Fast Seat",
            summary: "Fast reviewer",
            tenancy: "permanent",
            defaultRunner: { kind: "silanModel" },
          },
        })).bot;
        const botSlow = (yield* silan.mutateBot(owner, {
          commandId: CommandId.make("cmd-to-bot-2"),
          change: {
            action: "create",
            name: "Slow Seat",
            summary: "Slow reviewer",
            tenancy: "permanent",
            defaultRunner: { kind: "silanModel" },
          },
        })).bot;
        const group = (yield* silan.mutateBotGroup(owner, {
          commandId: CommandId.make("cmd-to-group"),
          change: {
            action: "create",
            title: "超时容错测试群",
            goal: "验证单席超时自动弃权",
            members: [
              { botId: botFast.id, role: "reviewer" },
              { botId: botSlow.id, role: "reviewer" },
            ],
          },
        })).group;

        const streamReady = yield* Deferred.make<void>();
        const streamQueue = yield* Queue.unbounded<void>();
        yield* silan.subscribe(owner, { includeBots: true }).pipe(
          Stream.runForEach((event) =>
            event.type === "snapshot"
              ? Deferred.succeed(streamReady, undefined).pipe(Effect.asVoid)
              : event.type === "botsChanged"
                ? Queue.offer(streamQueue, undefined).pipe(Effect.asVoid)
                : Effect.void,
          ),
          Effect.forkScoped,
        );
        yield* Deferred.await(streamReady);

        const started = yield* silan.mutateBotGroup(owner, {
          commandId: CommandId.make("cmd-to-start"),
          change: {
            action: "startBlindReview",
            groupId: group.id,
            expectedRevision: group.revision,
            subject: { summary: "Review timeout resilience" },
          },
        });
        expect(started.group.activeBlindReview?.status).toBe("round1_sealed");

        yield* Deferred.await(seatBStalled);
        yield* TestClock.adjust(Duration.millis(BLIND_REVIEW_SEAT_TIMEOUT_MS + 1_000));

        const refreshGroup = () =>
          silan
            .getBotRoster(owner, {})
            .pipe(Effect.map((roster) => roster.groups.find((g) => g.id === group.id)));
        let latestGroup = (yield* refreshGroup()) ?? started.group;
        while (latestGroup.activeBlindReview?.status !== "concluded") {
          yield* Queue.take(streamQueue);
          const found = yield* refreshGroup();
          if (found) latestGroup = found;
        }

        const review = latestGroup.activeBlindReview!;
        expect(review.status).toBe("concluded");
        const slowR1 = review.round1.find((e) => e.botId === botSlow.id);
        expect(slowR1?.status).toBe("abstained");
        expect(slowR1?.abstainReason).toBe("timeout");
        expect(slowR1?.sealed).toBe(false);
        expect(review.synthesis?.summary).toContain("Concluded");
      }).pipe(Effect.provide(layer));
    }),
);

it.effect("cancels an in-flight blind review cleanly via cancelBlindReview", () =>
  Effect.gen(function* () {
    const modelBinding: SilanModelBinding = {
      selection: {
        instanceId: ProviderInstanceId.make("silan-model"),
        model: "test-model",
      },
      stream: () => Stream.unwrap(Effect.never),
    };
    const layer = makeTestLayer(modelBinding);

    return yield* Effect.gen(function* () {
      yield* registerOwner;
      const silan = yield* SilanService.SilanService;
      const botA = (yield* silan.mutateBot(owner, {
        commandId: CommandId.make("cmd-cn-bot-a"),
        change: {
          action: "create",
          name: "Seat A",
          summary: "Reviewer A",
          tenancy: "permanent",
          defaultRunner: { kind: "silanModel" },
        },
      })).bot;
      const botB = (yield* silan.mutateBot(owner, {
        commandId: CommandId.make("cmd-cn-bot-b"),
        change: {
          action: "create",
          name: "Seat B",
          summary: "Reviewer B",
          tenancy: "permanent",
          defaultRunner: { kind: "silanModel" },
        },
      })).bot;
      const group = (yield* silan.mutateBotGroup(owner, {
        commandId: CommandId.make("cmd-cn-group"),
        change: {
          action: "create",
          title: "取消测试群",
          goal: "测试取消盲评",
          members: [
            { botId: botA.id, role: "reviewer" },
            { botId: botB.id, role: "reviewer" },
          ],
        },
      })).group;

      const started = yield* silan.mutateBotGroup(owner, {
        commandId: CommandId.make("cmd-cn-start"),
        change: {
          action: "startBlindReview",
          groupId: group.id,
          expectedRevision: group.revision,
          subject: { summary: "Cancelable review" },
          autoRun: false,
        },
      });
      const reviewId = started.group.activeBlindReview!.id;

      const cancelled = yield* silan.mutateBotGroup(owner, {
        commandId: CommandId.make("cmd-cn-cancel"),
        change: {
          action: "cancelBlindReview",
          groupId: group.id,
          expectedRevision: started.group.revision,
          reviewId,
        },
      });
      expect(cancelled.group.activeBlindReview?.status).toBe("cancelled");
      expect(cancelled.group.revision).toBe(SilanRevision.make(3));
    }).pipe(Effect.provide(layer));
  }),
);
