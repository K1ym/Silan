import { assert, it } from "@effect/vitest";
import { AuthSessionId, CommandId, EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import {
  SilanNoteBlockId,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import { SILAN_MEMORY_EVIDENCE_QUOTE_MAX_LENGTH } from "@t3tools/contracts/silan/memory";
import { SILAN_OWNER_CLIENT_SCOPES } from "@t3tools/contracts/silan/protocol";
import { SilanModelError, type SilanModelStreamEvent } from "@t3tools/contracts/silan/protocol";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as AuthSessions from "../../persistence/AuthSessions.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { SilanModelDriver } from "../model/SilanModelDriver.ts";
import * as SilanMemoryStore from "../memory/SilanMemoryStore.ts";
import * as SilanService from "../runtime/SilanService.ts";
import type { SilanOwner } from "../foundation/SilanStore.ts";
import * as Silan from "../layer.ts";
import { SilanNoteRewrite } from "./SilanNoteRewrite.ts";
import { SilanNotes } from "./SilanNotes.ts";

const environmentId = EnvironmentId.make("silan-note-rewrite-test");
// The store resolves every session back to this fixed owner.
const owner: SilanOwner = {
  environmentId,
  principalId: SilanPrincipalId.make("local-owner"),
  ownerScope: SilanScopeId.make("personal:local-owner"),
};
const authorize = Effect.succeed(owner);
const objectId = SilanWorkObjectId.make("rewrite-page");

const ownerSession: EnvironmentAuth.AuthenticatedSession = {
  sessionId: AuthSessionId.make("rewrite-owner-session"),
  subject: "test",
  method: "bearer-access-token",
  scopes: [...SILAN_OWNER_CLIENT_SCOPES],
};

const registerOwnerSession = Effect.gen(function* () {
  const sessions = yield* AuthSessions.AuthSessionRepository;
  const issuedAt = yield* DateTime.now;
  yield* sessions.create({
    ...ownerSession,
    issuedAt,
    expiresAt: DateTime.add(issuedAt, { hours: 1 }),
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

const identity = Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
  getEnvironmentId: Effect.succeed(environmentId),
});

const driverWith = (stream: Stream.Stream<SilanModelStreamEvent>) =>
  Layer.succeed(SilanModelDriver, {
    binding: Effect.succeed({
      selection: { instanceId: ProviderInstanceId.make("rewrite-test"), model: "test-model" },
      stream: () => stream,
    }),
  });

const driverUnconfigured = Layer.succeed(SilanModelDriver, {
  binding: Effect.fail(new SilanModelError({ reason: "unconfigured" })),
});

const layerWith = (modelLayer: Layer.Layer<SilanModelDriver, never, never>) =>
  Silan.layerServices.pipe(
    Layer.provide(modelLayer),
    Layer.provide(Layer.merge(identity, NodeCrypto.layer)),
    Layer.provideMerge(SqlitePersistence.layerMemory),
  );

const isModelError = Schema.is(SilanModelError);

const failureReason = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit)
    ? Option.map(Cause.findErrorOption(exit.cause), (error) =>
        isModelError(error) ? error.reason : String(error),
      )
    : Option.none<string>();

const makePage = Effect.gen(function* () {
  const notes = yield* SilanNotes;
  yield* notes.createPage(
    authorize,
    { commandId: CommandId.make("create-page"), objectId, title: "页" },
    "client",
  );
});

it.effect("folds the model stream into a cleaned rewrite", () =>
  Effect.gen(function* () {
    yield* registerOwnerSession;
    yield* makePage;
    const rewrite = yield* SilanNoteRewrite;
    const result = yield* rewrite.rewriteSelection(ownerSession, {
      objectId,
      selection: "a passage worth tightening",
      preset: "tighten",
    });
    assert.equal(result.text, "the tightened passage");
  }).pipe(
    Effect.provide(
      layerWith(
        driverWith(
          Stream.make(
            { type: "responseStarted", model: "test-model" },
            { type: "textDelta", text: "```\nthe tightened " },
            { type: "textDelta", text: "passage\n```" },
            { type: "completed", finishReason: "stop" },
          ) as Stream.Stream<SilanModelStreamEvent>,
        ),
      ),
    ),
  ),
);

it.effect("fails with prematureEof when the model returns nothing usable", () =>
  Effect.gen(function* () {
    yield* registerOwnerSession;
    yield* makePage;
    const rewrite = yield* SilanNoteRewrite;
    const exit = yield* Effect.exit(
      rewrite.rewriteSelection(ownerSession, {
        objectId,
        selection: "a passage worth tightening",
        preset: "tone",
      }),
    );
    assert.isTrue(Exit.isFailure(exit));
    assert.deepEqual(failureReason(exit), Option.some("prematureEof"));
  }).pipe(
    Effect.provide(
      layerWith(
        driverWith(
          Stream.make(
            { type: "responseStarted", model: "test-model" },
            { type: "completed", finishReason: "stop" },
          ) as Stream.Stream<SilanModelStreamEvent>,
        ),
      ),
    ),
  ),
);

it.effect("surfaces the driver's unconfigured error", () =>
  Effect.gen(function* () {
    yield* registerOwnerSession;
    yield* makePage;
    const rewrite = yield* SilanNoteRewrite;
    const exit = yield* Effect.exit(
      rewrite.rewriteSelection(ownerSession, {
        objectId,
        selection: "a passage worth tightening",
        preset: "custom",
        instruction: "be brief",
      }),
    );
    assert.isTrue(Exit.isFailure(exit));
    assert.deepEqual(failureReason(exit), Option.some("unconfigured"));
  }).pipe(Effect.provide(layerWith(driverUnconfigured))),
);

it.effect("distills a note selection into a candidate memory linked to the note block", () =>
  Effect.gen(function* () {
    yield* registerOwnerSession;
    const service = yield* SilanService.SilanService;
    const notes = yield* SilanNotes;
    const memoryStore = yield* SilanMemoryStore.SilanMemoryStore;
    const rewrite = yield* SilanNoteRewrite;

    const spaceId = (yield* service.mutateSpace(ownerSession, {
      commandId: CommandId.make("create-remember-space"),
      change: { action: "create", title: "Release Notes", goal: "Track release decisions" },
    })).space.id;

    const spaceNoteId = SilanWorkObjectId.make("space-note");
    yield* notes.createPage(
      authorize,
      {
        commandId: CommandId.make("create-space-note"),
        objectId: spaceNoteId,
        spaceId,
        title: "部署记录",
      },
      "client",
    );
    yield* makePage;

    const blockId = SilanNoteBlockId.make("blk-anchor-1");
    const longSelection = `偏好每次发布前先做灰度验证。${"x".repeat(SILAN_MEMORY_EVIDENCE_QUOTE_MAX_LENGTH + 50)}`;

    const spaceResult = yield* rewrite.rememberSelection(ownerSession, {
      objectId: spaceNoteId,
      blockIds: [blockId],
      selection: longSelection,
      revision: SilanRevision.make(1),
    });

    assert.equal(spaceResult.entry.status, "candidate");
    assert.equal(spaceResult.entry.confirmed, false);
    assert.equal(spaceResult.entry.origin, "silanInferred");
    assert.equal(spaceResult.entry.kind, "preference");
    assert.equal(spaceResult.entry.body, "每次发布前先做灰度验证");
    assert.deepEqual(spaceResult.entry.scope, { kind: "space", spaceId });
    assert.deepEqual(spaceResult.entry.source, {
      kind: "note",
      id: spaceNoteId,
      revision: SilanRevision.make(1),
      blockId,
    });
    assert.deepEqual(spaceResult.entry.reference, {
      kind: "note",
      id: spaceNoteId,
      revision: SilanRevision.make(1),
      blockId,
    });
    assert.isNotNull(spaceResult.entry.evidenceQuote);
    assert.isAtMost(
      spaceResult.entry.evidenceQuote!.length,
      SILAN_MEMORY_EVIDENCE_QUOTE_MAX_LENGTH,
    );

    const persisted = yield* memoryStore.get(owner, spaceResult.entry.id);
    assert.deepEqual(persisted?.source, spaceResult.entry.source);
    assert.deepEqual(persisted?.reference, spaceResult.entry.reference);

    const globalResult = yield* service.rememberNoteSelection(ownerSession, {
      objectId,
      selection: "Prefer short weekly recaps",
    });
    assert.deepEqual(globalResult.entry.scope, { kind: "global" });
    assert.equal(globalResult.entry.source?.kind, "note");
    assert.equal(globalResult.entry.source?.id, objectId);
    assert.isUndefined(globalResult.entry.source?.blockId);
  }).pipe(
    Effect.provide(
      layerWith(
        driverWith(
          Stream.make(
            { type: "responseStarted", model: "test-model" },
            {
              type: "textDelta",
              text: '```json\n{"kind":"preference","body":"每次发布前先做灰度验证"}\n```',
            },
            { type: "completed", finishReason: "stop" },
          ) as Stream.Stream<SilanModelStreamEvent>,
        ),
      ),
    ),
  ),
);

it.effect("surfaces protocolError when rememberSelection receives non-JSON model output", () =>
  Effect.gen(function* () {
    yield* registerOwnerSession;
    yield* makePage;
    const rewrite = yield* SilanNoteRewrite;
    const exit = yield* Effect.exit(
      rewrite.rememberSelection(ownerSession, {
        objectId,
        selection: "a fact to distill",
      }),
    );
    assert.isTrue(Exit.isFailure(exit));
    assert.deepEqual(failureReason(exit), Option.some("protocolError"));
  }).pipe(
    Effect.provide(
      layerWith(
        driverWith(
          Stream.make(
            { type: "responseStarted", model: "test-model" },
            { type: "textDelta", text: "not valid json" },
            { type: "completed", finishReason: "stop" },
          ) as Stream.Stream<SilanModelStreamEvent>,
        ),
      ),
    ),
  ),
);

it.effect("surfaces unconfigured when rememberSelection has no configured model", () =>
  Effect.gen(function* () {
    yield* registerOwnerSession;
    yield* makePage;
    const rewrite = yield* SilanNoteRewrite;
    const exit = yield* Effect.exit(
      rewrite.rememberSelection(ownerSession, {
        objectId,
        selection: "a fact to distill",
      }),
    );
    assert.isTrue(Exit.isFailure(exit));
    assert.deepEqual(failureReason(exit), Option.some("unconfigured"));
  }).pipe(Effect.provide(layerWith(driverUnconfigured))),
);
