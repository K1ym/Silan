import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSessionId,
  AuthStandardClientScopes,
  CommandId,
  EnvironmentId,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { AliceConversationId, AliceRevision } from "@t3tools/contracts/alice/domain";
import {
  ALICE_OWNER_CLIENT_SCOPES,
  ALICE_PAGE_MAX_LIMIT,
  AliceAppendUserMessageInput,
  AliceModelError,
  type AliceModelStreamEvent,
  AliceListConversationsInput,
  AliceListMessagesInput,
  type AliceMutationError,
} from "@t3tools/contracts/alice/protocol";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Exit from "effect/Exit";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import type { AuthenticatedSession } from "../../auth/EnvironmentAuth.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import {
  MCP_APPROVAL_SUBJECT_PREFIX,
  PEER_LINK_PAIRING_SUBJECT_PREFIX,
} from "../../persistence/AuthPairingLinks.ts";
import * as AuthSessions from "../../persistence/AuthSessions.ts";
import {
  BUILD_MIGRATION_HEAD,
  recordedMigrations,
} from "../../persistence/databaseMigrationHead.ts";
import { runMigrations } from "../../persistence/Migrations.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { AliceOutbox } from "../foundation/AliceOutbox.ts";
import { AliceRunStore } from "../foundation/AliceRunStore.ts";
import { AliceModelDriver } from "../model/AliceModelDriver.ts";
import { AliceRuntime } from "./AliceRuntime.ts";
import * as AliceStore from "../foundation/AliceStore.ts";
import * as Alice from "../layer.ts";
import * as AliceService from "./AliceService.ts";

const isConversationsInput = Schema.is(AliceListConversationsInput);
const isMessagesInput = Schema.is(AliceListMessagesInput);
const isAppendInput = Schema.is(AliceAppendUserMessageInput);

const environmentId = EnvironmentId.make("alice-test");
const identity = Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
  getEnvironmentId: Effect.succeed(environmentId),
});
const owner: AuthenticatedSession = {
  sessionId: AuthSessionId.make("owner-one"),
  subject: "one-time-token",
  method: "bearer-access-token",
  scopes: AuthStandardClientScopes,
};
const otherOwner = {
  ...owner,
  sessionId: AuthSessionId.make("owner-two"),
  subject: "cloud-connect",
  scopes: ALICE_OWNER_CLIENT_SCOPES,
};
const createInput = {
  commandId: CommandId.make("create"),
  conversationId: AliceConversationId.make("alice-conversation"),
  title: "A conversation without a project",
  initialMessage: { content: "First message" },
};
const appendInput = {
  commandId: CommandId.make("append"),
  conversationId: createInput.conversationId,
  expectedRevision: AliceRevision.make(1),
  content: "  Save this with its whitespace.\n",
  clientMetadata: { clientMessageId: "mobile-1", surface: "mobile" },
} as const;

const binding = {
  selection: { instanceId: ProviderInstanceId.make("alice-test"), model: "test-model" },
  endpointDigest: "test-endpoint",
};
const started: AliceModelStreamEvent = { type: "responseStarted", model: binding.selection.model };
const completed: AliceModelStreamEvent = { type: "completed", finishReason: "stop" };
const reply = (text: string) =>
  Stream.fromIterable<AliceModelStreamEvent>([started, { type: "textDelta", text }, completed]);
const makeAliceLayer = (stream: AliceModelDriver["Service"]["stream"], configured = true) =>
  Alice.layerServices.pipe(
    Layer.provide(
      Layer.succeed(AliceModelDriver, {
        binding: configured
          ? Effect.succeed(binding)
          : Effect.fail(new AliceModelError({ reason: "unconfigured" })),
        stream,
      }),
    ),
    Layer.provide(Layer.merge(identity, NodeCrypto.layer)),
  );
const aliceLayer = makeAliceLayer(() => Stream.empty, false);
const memoryLayer = aliceLayer.pipe(Layer.provide(SqlitePersistence.layerMemory));

const generatingInput = {
  ...appendInput,
  runRequest: { materials: [{ name: "plan.md", text: "Mira 🎉 chairs the meeting." }] },
};
const registerOwner = Effect.fn("AliceTest.registerOwner")(function* (
  caller: AuthenticatedSession = owner,
) {
  const sessions = yield* AuthSessions.AuthSessionRepository;
  const issuedAt = yield* DateTime.now;
  yield* sessions.create({
    ...caller,
    scopes: [...caller.scopes],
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

it.effect("shares committed updates between owner devices and replays exact receipts once", () =>
  Effect.gen(function* () {
    const service = yield* AliceService.AliceService;
    yield* registerOwner();
    yield* registerOwner(otherOwner);
    const ready = yield* Deferred.make<void>();
    const subscription = yield* service.subscribe(otherOwner).pipe(
      Stream.tap((event) =>
        event.type === "snapshot" ? Deferred.succeed(ready, undefined) : Effect.void,
      ),
      Stream.take(3),
      Stream.runCollect,
      Effect.forkScoped,
    );
    yield* Deferred.await(ready);
    const created = yield* service.createConversation(owner, createInput);
    assert.equal(created.conversation.createdByPrincipalId, "local-owner");
    assert.equal(created.conversation.ownerScope, "personal:local-owner");
    assert.ok(created.message);
    assert.equal(created.message.ordinal, 1);
    assert.deepStrictEqual(
      yield* service.getConversation(otherOwner, { conversationId: created.conversation.id }),
      {
        conversation: created.conversation,
        messages: [created.message],
        nextCursor: null,
        sequence: 1,
      },
    );

    const [appended, replay] = yield* Effect.all(
      [
        service.appendUserMessage(otherOwner, appendInput),
        service.appendUserMessage(owner, appendInput),
      ],
      { concurrency: 2 },
    );
    assert.deepStrictEqual(replay, appended);
    assert.deepStrictEqual(yield* service.createConversation(otherOwner, createInput), created);
    assert.equal(appended.conversation.revision, 2);
    assert.equal(appended.message.ordinal, 2);
    assert.equal(appended.message.authorPrincipalId, "local-owner");
    assert.equal(appended.message.content, appendInput.content);
    assert.deepStrictEqual(appended.message.clientMetadata, appendInput.clientMetadata);
    const events = yield* Fiber.join(subscription);
    assert.deepStrictEqual(
      events.map((event) => [
        event.type,
        event.sequence,
        event.type === "snapshot" ? event.reset : null,
      ]),
      [
        ["snapshot", 0, true],
        ["conversationCreated", 1, null],
        ["messageAppended", 2, null],
      ],
    );
    assert.deepStrictEqual(
      events[2]?.type === "messageAppended" && events[2].message,
      appended.message,
    );
    assert.deepStrictEqual(
      yield* service.subscribe(owner, { afterSequence: 1 }).pipe(
        Stream.take(2),
        Stream.runCollect,
        Effect.map((resumed) =>
          resumed.map((event) => [
            event.type,
            event.sequence,
            event.type === "snapshot" ? event.reset : null,
          ]),
        ),
      ),
      [
        ["snapshot", 2, false],
        ["messageAppended", 2, null],
      ],
    );

    const crossOperation = yield* service
      .appendUserMessage(owner, {
        ...appendInput,
        commandId: createInput.commandId,
      })
      .pipe(Effect.flip);
    assert.strictEqual(crossOperation._tag, "AliceCommandConflictError");

    for (const changed of [
      { ...appendInput, content: "different" },
      { ...appendInput, expectedRevision: AliceRevision.make(2) },
      {
        ...appendInput,
        clientMetadata: { ...appendInput.clientMetadata, surface: "web" as const },
      },
    ]) {
      assert.strictEqual(
        (yield* service.appendUserMessage(owner, changed).pipe(Effect.flip))._tag,
        "AliceCommandConflictError",
      );
    }

    const stale = yield* service
      .appendUserMessage(owner, {
        ...appendInput,
        commandId: CommandId.make("competing append"),
      })
      .pipe(Effect.flip);
    expect(stale).toMatchObject({
      _tag: "AliceRevisionConflictError",
      conversationId: createInput.conversationId,
      expectedRevision: 1,
      actualRevision: 2,
    });
    assert.deepStrictEqual(
      yield* service.getConversation(owner, { conversationId: created.conversation.id }),
      {
        conversation: appended.conversation,
        messages: [appended.message, created.message],
        nextCursor: null,
        sequence: 2,
      },
    );
  }).pipe(Effect.provide(memoryLayer)),
);

it.effect(
  "denies Alice access and receipt replay to restricted or externally revoked sessions",
  () =>
    Effect.gen(function* () {
      const service = yield* AliceService.AliceService;
      yield* registerOwner();
      yield* registerOwner(otherOwner);
      const authSessions = yield* AuthSessions.AuthSessionRepository;
      yield* service.createConversation(owner, createInput);
      yield* service.appendUserMessage(owner, appendInput);

      const issuedAt = yield* DateTime.now;
      const expiresAt = DateTime.add(issuedAt, { hours: 1 });
      const revocableOwner: AuthenticatedSession = {
        ...owner,
        sessionId: AuthSessionId.make("owner-revocable"),
      };
      yield* authSessions.create({
        sessionId: revocableOwner.sessionId,
        subject: revocableOwner.subject,
        method: revocableOwner.method,
        scopes: [...revocableOwner.scopes],
        client: {
          label: null,
          ipAddress: null,
          userAgent: null,
          deviceType: "desktop",
          os: null,
          browser: null,
        },
        issuedAt,
        expiresAt,
      });

      const liveReady = yield* Deferred.make<void>();
      const liveStream = yield* service.subscribe(revocableOwner, { afterSequence: 2 }).pipe(
        Stream.tap((event) =>
          event.type === "snapshot" ? Deferred.succeed(liveReady, undefined) : Effect.void,
        ),
        Stream.take(2),
        Stream.runCollect,
        Effect.flip,
        Effect.forkScoped,
      );
      yield* Deferred.await(liveReady);
      yield* authSessions.revoke({
        sessionId: revocableOwner.sessionId,
        revokedAt: issuedAt,
      });
      yield* service.createConversation(owner, {
        commandId: CommandId.make("post-revoke"),
        conversationId: AliceConversationId.make("post-revoke"),
      });
      assert.strictEqual((yield* Fiber.join(liveStream))._tag, "AliceAccessDeniedError");

      const restrictedCallers: ReadonlyArray<AuthenticatedSession | undefined> = [
        undefined,
        revocableOwner,
        { ...owner, sessionId: AuthSessionId.make("guest"), subject: "guest", scopes: [] },
        { ...otherOwner, scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope] },
        { ...otherOwner, peerLink: true },
        { ...otherOwner, subject: `${PEER_LINK_PAIRING_SUBJECT_PREFIX}auto` },
        { ...otherOwner, subject: "mcp-client" },
        { ...otherOwner, subject: `${MCP_APPROVAL_SUBJECT_PREFIX}auto` },
      ];
      for (const caller of restrictedCallers) {
        const requests: ReadonlyArray<Effect.Effect<unknown, AliceMutationError>> = [
          service.getConversation(caller, { conversationId: createInput.conversationId }),
          service.listConversations(caller, {}),
          service.listMessages(caller, { conversationId: createInput.conversationId }),
          service.subscribe(caller).pipe(Stream.take(1), Stream.runCollect),
          service
            .subscribeRuns(caller, { conversationId: createInput.conversationId })
            .pipe(Stream.take(1), Stream.runCollect),
          service.createConversation(caller, createInput),
          service.createConversation(caller, { commandId: CommandId.make("new") }),
          service.appendUserMessage(caller, appendInput),
          service.appendUserMessage(caller, {
            ...appendInput,
            commandId: CommandId.make("new append"),
            expectedRevision: AliceRevision.make(2),
          }),
        ];
        const results = yield* Effect.forEach(requests, (request) =>
          request.pipe(Effect.asVoid, Effect.flip),
        );
        assert.ok(results.every((error) => error._tag === "AliceAccessDeniedError"));
      }
    }).pipe(Effect.provide(memoryLayer)),
);

it.effect(
  "pages conversations across concurrent appends and rejects malformed cursors or lone surrogates",
  () =>
    Effect.gen(function* () {
      const service = yield* AliceService.AliceService;
      yield* registerOwner();
      yield* registerOwner(otherOwner);
      for (const id of ["a", "b", "c"]) {
        yield* service.createConversation(owner, {
          commandId: CommandId.make(id),
          conversationId: AliceConversationId.make(id),
        });
      }
      const first = yield* service.listConversations(owner, { limit: 2 });
      assert.deepStrictEqual(
        first.conversations.map(({ id }) => id),
        ["c", "b"],
      );
      assert.equal(first.conversations[0]?.updatedAt, first.conversations[1]?.updatedAt);
      assert.ok(first.nextCursor);

      yield* TestClock.adjust("1 second");
      yield* service.appendUserMessage(owner, {
        commandId: CommandId.make("append-a"),
        conversationId: AliceConversationId.make("a"),
        expectedRevision: AliceRevision.make(1),
        content: "Moves a to the top of live list without dropping it from the open cursor",
      });

      const last = yield* service.listConversations(owner, {
        cursor: first.nextCursor,
        limit: 2,
      });
      assert.deepStrictEqual(
        last.conversations.map(({ id }) => id),
        ["a"],
      );
      assert.equal(last.conversations[0]?.revision, 2);
      assert.equal(last.nextCursor, null);

      const { conversation } = yield* service.createConversation(owner, createInput);
      const second = yield* service.appendUserMessage(owner, appendInput);
      yield* service.appendUserMessage(owner, {
        ...appendInput,
        expectedRevision: second.conversation.revision,
        commandId: CommandId.make("third"),
      });
      const firstMessages = yield* service.getConversation(owner, {
        conversationId: conversation.id,
        limit: 2,
      });
      assert.deepStrictEqual(
        firstMessages.messages.map(({ ordinal }) => ordinal),
        [3, 2],
      );
      assert.ok(firstMessages.nextCursor);
      const lastMessages = yield* service.listMessages(owner, {
        conversationId: conversation.id,
        limit: 2,
        cursor: firstMessages.nextCursor,
      });
      assert.deepStrictEqual(
        lastMessages.messages.map(({ ordinal }) => ordinal),
        [1],
      );
      assert.equal(lastMessages.nextCursor, null);

      const loneSurrogate = "a\uD800b";
      assert.isFalse(isAppendInput({ ...appendInput, content: loneSurrogate }));
      assert.strictEqual(
        (yield* service
          .appendUserMessage(owner, {
            ...appendInput,
            commandId: CommandId.make("surrogate"),
            content: loneSurrogate,
          })
          .pipe(Effect.flip))._tag,
        "AliceValidationError",
      );

      const invalidCursor = {
        updatedAt: "",
        conversationId: AliceConversationId.make("a"),
      };
      assert.isFalse(isConversationsInput({ cursor: invalidCursor }));
      assert.strictEqual(
        (yield* service.listConversations(owner, { cursor: invalidCursor }).pipe(Effect.flip))._tag,
        "AliceValidationError",
      );

      const tooLarge = ALICE_PAGE_MAX_LIMIT + 1;
      for (const limit of [0, 1.5, tooLarge]) {
        assert.strictEqual(
          (yield* service.listConversations(owner, { limit }).pipe(Effect.flip))._tag,
          "AliceValidationError",
        );
        assert.strictEqual(
          (yield* service
            .listMessages(owner, { conversationId: conversation.id, limit })
            .pipe(Effect.flip))._tag,
          "AliceValidationError",
        );
        assert.isFalse(isConversationsInput({ limit }));
        assert.isFalse(isMessagesInput({ conversationId: conversation.id, limit }));
      }
    }).pipe(Effect.provide(memoryLayer)),
);

it.effect(
  "persists results, receipts, stream sequence and the scope epoch across SQLite reopen",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "alice-reopen-" });
      const db = path.join(directory, "alice.sqlite");
      const fromDisk = () => aliceLayer.pipe(Layer.provide(SqlitePersistence.layerFromPath(db)));

      assert.equal(BUILD_MIGRATION_HEAD, 100);
      const at99 = aliceLayer.pipe(
        Layer.provide(
          Layer.effectDiscard(runMigrations({ toMigrationInclusive: 99 })).pipe(
            Layer.provideMerge(NodeSqliteClient.layer({ filename: db })),
          ),
        ),
      );
      const created = yield* Effect.gen(function* () {
        const store = yield* AliceStore.AliceStore;
        const service = yield* AliceService.AliceService;
        yield* registerOwner();
        yield* registerOwner(otherOwner);
        assert.equal(yield* store.readScopeContextEpoch(owner), 0);
        const created = yield* service.createConversation(owner, createInput);
        assert.equal(yield* store.bumpScopeContextEpoch(owner), 1);
        assert.equal(yield* store.bumpScopeContextEpoch(otherOwner), 2);
        return created;
      }).pipe(Effect.provide(at99));

      assert.deepStrictEqual(recordedMigrations(db)?.at(-1), { id: 99, name: "AliceFoundation" });
      yield* Effect.gen(function* () {
        const store = yield* AliceStore.AliceStore;
        const service = yield* AliceService.AliceService;
        assert.equal(yield* store.readScopeContextEpoch(otherOwner), 2);
        assert.deepStrictEqual(yield* service.createConversation(otherOwner, createInput), created);
        const appended = yield* service.appendUserMessage(owner, appendInput);
        assert.deepStrictEqual(yield* service.appendUserMessage(otherOwner, appendInput), appended);
        const detail = yield* service.getConversation(otherOwner, {
          conversationId: createInput.conversationId,
        });
        assert.equal(detail.sequence, 2);
        assert.deepStrictEqual(detail.conversation, appended.conversation);
        assert.deepStrictEqual(
          detail.messages.map(({ content }) => content),
          [appendInput.content, createInput.initialMessage.content],
        );
        const resumedAfterRestart = yield* service
          .subscribe(otherOwner, { afterSequence: 0 })
          .pipe(Stream.take(1), Stream.runCollect);
        assert.deepStrictEqual(resumedAfterRestart[0], {
          type: "snapshot",
          environmentId,
          ownerScope: appended.conversation.ownerScope,
          sequence: 2,
          reset: true,
        });
      }).pipe(Effect.provide(fromDisk()));
      assert.deepStrictEqual(recordedMigrations(db)?.at(-1), { id: 100, name: "AliceRuns" });
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("commits one generating receipt and rolls back an enqueue failure", () =>
  Effect.gen(function* () {
    const service = yield* AliceService.AliceService;
    const runtime = yield* AliceRuntime;
    const sql = yield* SqlClient.SqlClient;
    const sessions = yield* AuthSessions.AuthSessionRepository;
    yield* registerOwner();
    yield* service.createConversation(owner, createInput);
    yield* sql`
      CREATE TEMP TRIGGER reject_alice_job BEFORE INSERT ON alice_outbox
      BEGIN SELECT RAISE(ABORT, 'test enqueue failure'); END
    `;
    assert.isTrue(
      Exit.isFailure(yield* Effect.exit(service.appendUserMessage(owner, generatingInput))),
    );
    const read = () =>
      service.getConversation(owner, {
        conversationId: createInput.conversationId,
        includeRuns: true,
      });
    const before = yield* read();
    assert.equal(before.conversation.revision, 1);
    assert.equal(before.messages.length, 1);
    assert.deepEqual(before.runs, []);
    assert.equal(before.runSequence, 0);
    assert.isFalse(yield* runtime.executeOne("foreground"));
    yield* sql`DROP TRIGGER reject_alice_job`;

    const [first, retry] = yield* Effect.all(
      [
        service.appendUserMessage(owner, generatingInput),
        service.appendUserMessage(owner, generatingInput),
      ],
      { concurrency: 2 },
    );
    assert.ok(first.runId);
    assert.deepEqual(first, retry);
    const after = yield* read();
    assert.equal(after.messages.length, 2);
    assert.equal(after.runSequence, 1);
    assert.deepEqual(
      after.runs?.map(({ id, status }) => [id, status]),
      [[first.runId, "queued"]],
    );

    const busy = yield* service
      .appendUserMessage(owner, {
        ...generatingInput,
        commandId: CommandId.make("try again later"),
        expectedRevision: after.conversation.revision,
      })
      .pipe(Effect.flip);
    assert.equal(busy._tag, "AliceRunRequestError");
    if (busy._tag === "AliceRunRequestError") assert.equal(busy.reason, "busy");
    for (const changed of [
      appendInput,
      { ...generatingInput, runRequest: { materials: [{ name: "plan.md", text: "Changed" }] } },
    ]) {
      assert.equal(
        (yield* service.appendUserMessage(owner, changed).pipe(Effect.flip))._tag,
        "AliceCommandConflictError",
      );
    }
    assert.isTrue(yield* runtime.executeOne("foreground"));
    assert.isFalse(yield* runtime.executeOne("foreground"));
    yield* sessions.revoke({ sessionId: owner.sessionId, revokedAt: yield* DateTime.now });
    assert.equal(
      (yield* service.appendUserMessage(owner, generatingInput).pipe(Effect.flip))._tag,
      "AliceAccessDeniedError",
    );
  }).pipe(
    Effect.provide(
      makeAliceLayer(() => reply("Acknowledged.")).pipe(
        Layer.provideMerge(SqlitePersistence.layerMemory),
      ),
    ),
  ),
);

it.effect(
  "persists a partial delta before completion and performs two correlated inspection rounds",
  () =>
    Effect.gen(function* () {
      const continueStream = yield* Deferred.make<void>();
      let rounds = 0;
      let foreignMaterialId = "";
      const call = (
        toolCallId: string,
        toolName: string,
        args: Record<string, string | number>,
        index: number,
      ) => ({
        type: "toolCallCompleted" as const,
        index,
        toolCallId,
        toolName,
        arguments: args,
      });
      const driver = makeAliceLayer((request) =>
        Stream.suspend(() => {
          rounds += 1;
          const dynamic = request.messages[1]?.content ?? "";
          const materialId = /"materialId":"([^"]+)"/u.exec(dynamic)?.[1] ?? "";
          assert.notEqual(materialId, "");
          if (rounds === 1) {
            return Stream.concat(
              Stream.fromIterable<AliceModelStreamEvent>([
                started,
                { type: "textDelta", text: "I’ll check. " },
              ]),
              Stream.fromEffect(Deferred.await(continueStream)).pipe(
                Stream.flatMap(() =>
                  Stream.fromIterable<AliceModelStreamEvent>([
                    call("inspect", "inspectMaterial", { materialId, offset: 0, limit: 8 }, 0),
                    call("unknown", "unknown", {}, 1),
                    call("invalid", "inspectMaterial", { materialId, offset: -1 }, 2),
                    call("other", "inspectMaterial", { materialId: foreignMaterialId }, 3),
                    { type: "completed", finishReason: "tool_calls" },
                  ]),
                ),
              ),
            );
          }
          const results = request.messages.flatMap((message) =>
            message.role === "tool" ? [[message.toolCallId, message.content]] : [],
          );
          assert.include(results[0]?.[1], '"text":"Mira "');
          assert.deepEqual(results.slice(1, 4), [
            ["unknown", '{"error":"unknownTool"}'],
            ["invalid", '{"error":"invalidArguments"}'],
            ["other", '{"error":"materialNotFound"}'],
          ]);
          if (rounds === 2) {
            return Stream.fromIterable<AliceModelStreamEvent>([
              started,
              call("next", "inspectMaterial", { materialId, offset: 5, limit: 32 }, 0),
              { type: "completed", finishReason: "tool_calls" },
            ]);
          }
          assert.include(results[4]?.[1], "🎉 chairs the meeting.");
          return reply("Mira chairs the meeting.");
        }),
      );
      yield* Effect.gen(function* () {
        const service = yield* AliceService.AliceService;
        const runtime = yield* AliceRuntime;
        yield* registerOwner();
        yield* service.createConversation(owner, createInput);
        yield* service.appendUserMessage(owner, generatingInput);
        const runStore = yield* AliceRunStore;
        const different = yield* service.createConversation(owner, {
          commandId: CommandId.make("unrelated"),
          initialMessage: {
            content: "Unrelated",
            runRequest: {
              materials: [{ name: "private.md", text: "Another conversation's file." }],
            },
          },
        });
        assert.ok(different.runId);
        foreignMaterialId = (yield* runStore.materials(different.runId))[0]?.materialId ?? "";
        assert.notEqual(foreignMaterialId, "");
        yield* registerOwner(otherOwner);
        const worker = yield* runtime.executeOne("foreground").pipe(Effect.forkScoped);
        const events = yield* service
          .subscribeRuns(otherOwner, {
            conversationId: createInput.conversationId,
            afterSequence: 0,
          })
          .pipe(Stream.take(4), Stream.runCollect);
        assert.equal(events[0]?.type, "snapshot");
        assert.deepEqual(
          events.slice(1).map(({ type, sequence }) => [type, sequence]),
          [
            ["runUpdated", 1],
            ["runUpdated", 2],
            ["textDelta", 3],
          ],
        );
        const detail = () =>
          service.getConversation(owner, {
            conversationId: createInput.conversationId,
            includeRuns: true,
          });
        assert.equal((yield* detail()).runs?.[0]?.text, "I’ll check. ");
        assert.equal((yield* detail()).runs?.[0]?.status, "running");
        yield* Deferred.succeed(continueStream, undefined);
        assert.isTrue(yield* Fiber.join(worker));
        const final = yield* detail();
        assert.equal(final.runs?.[0]?.status, "completed");
        assert.equal(final.runs?.[0]?.text, "I’ll check. Mira chairs the meeting.");
        assert.equal(final.runSequence, 5);
        assert.equal(rounds, 3);
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect("reopens queued work and fences a claimed run after its partial reply", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "alice-runs-reopen-" });
    const db = path.join(directory, "alice.sqlite");
    const storage = () =>
      makeAliceLayer(() => reply("Done")).pipe(Layer.provide(SqlitePersistence.layerFromPath(db)));
    const { job, queuedRunId } = yield* Effect.gen(function* () {
      const service = yield* AliceService.AliceService;
      const outbox = yield* AliceOutbox;
      const runs = yield* AliceRunStore;
      yield* registerOwner();
      yield* service.createConversation(owner, createInput);
      yield* registerOwner(otherOwner);
      const first = yield* service.appendUserMessage(owner, generatingInput);
      const queued = yield* service.createConversation(owner, {
        commandId: CommandId.make("queued retry"),
        initialMessage: { content: "A separate conversation", runRequest: { materials: [] } },
      });
      const job = yield* outbox.transaction(
        Effect.gen(function* () {
          const job = yield* outbox.claim("foreground");
          assert.ok(job);
          assert.equal(job.runId, first.runId);
          assert.isTrue(yield* runs.start(job.runId, job.lease));
          assert.isTrue(yield* runs.append(job.runId, job.lease, "Kept partial text"));
          return job;
        }),
      );
      return { job, queuedRunId: queued.runId };
    }).pipe(Effect.provide(storage()));

    yield* Effect.gen(function* () {
      const service = yield* AliceService.AliceService;
      const runtime = yield* AliceRuntime;
      const runs = yield* AliceRunStore;
      const outbox = yield* AliceOutbox;
      yield* runtime.recover;
      yield* runtime.recover;
      assert.isFalse(yield* outbox.owns(job));
      assert.isFalse(yield* runs.append(job.runId, job.lease, "Late"));
      assert.isFalse(yield* runs.settle(job.runId, job.lease, "completed", null));
      const reopened = yield* service.getConversation(otherOwner, {
        conversationId: createInput.conversationId,
        includeRuns: true,
      });
      assert.equal(reopened.runs?.[0]?.text, "Kept partial text");
      assert.equal(reopened.runs?.[0]?.status, "interrupted");
      assert.equal(reopened.runSequence, 4);
      const events = yield* service
        .subscribeRuns(otherOwner, {
          conversationId: createInput.conversationId,
          afterSequence: 2,
        })
        .pipe(Stream.take(3), Stream.runCollect);
      assert.deepEqual(
        events.map(({ type, sequence }) => [type, sequence]),
        [
          ["snapshot", 4],
          ["textDelta", 3],
          ["runUpdated", 4],
        ],
      );
      assert.isTrue(yield* runtime.executeOne("foreground"));
      const reset = yield* service
        .subscribeRuns(otherOwner, {
          conversationId: createInput.conversationId,
          afterSequence: 90,
        })
        .pipe(Stream.take(1), Stream.runCollect);
      assert.equal(reset[0]?.type, "snapshot");
      assert.isTrue(reset[0]?.type === "snapshot" && reset[0].reset);
      assert.ok(queuedRunId);
      assert.equal((yield* runs.get(queuedRunId))?.status, "completed");
      assert.isFalse(yield* runtime.executeOne("foreground"));
    }).pipe(Effect.provide(storage()));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.each(["timeout", "epoch"] as const)(
  "keeps foreground progress independent of summary work under %s",
  (scenario) =>
    Effect.gen(function* () {
      const summaryStarted = yield* Deferred.make<void>();
      const finishSummary = yield* Deferred.make<void>();
      const driver = makeAliceLayer((request) =>
        request.tools
          ? reply("Here is my response.")
          : Stream.fromEffect(
              Deferred.succeed(summaryStarted, undefined).pipe(
                Effect.andThen(Deferred.await(finishSummary)),
                Effect.as(started),
              ),
            ).pipe(Stream.concat(Stream.make(completed))),
      );
      yield* Effect.gen(function* () {
        const service = yield* AliceService.AliceService;
        const store = yield* AliceStore.AliceStore;
        const runs = yield* AliceRunStore;
        const runtime = yield* AliceRuntime;
        yield* registerOwner();
        const first = yield* service.createConversation(owner, {
          ...createInput,
          initialMessage: { content: "A".repeat(2_900) },
        });
        const second = yield* service.appendUserMessage(owner, {
          ...appendInput,
          content: "B".repeat(2_900),
        });
        const generate = (revision: AliceRevision, command: string) =>
          service.appendUserMessage(owner, {
            ...generatingInput,
            expectedRevision: revision,
            commandId: CommandId.make(command),
          });
        const third = yield* generate(second.conversation.revision, "trigger summary");
        assert.isTrue(yield* runtime.executeOne("foreground"));
        const summarizing = yield* runtime.executeOne("summary").pipe(Effect.forkScoped);
        yield* Deferred.await(summaryStarted);
        const fourth = yield* generate(third.conversation.revision, "while summary is blocked");
        assert.isTrue(yield* runtime.executeOne("foreground"));
        assert.ok(fourth.runId);
        assert.equal((yield* runs.get(fourth.runId))?.status, "completed");
        const scope = { ...fourth.conversation, conversationId: fourth.conversation.id };

        if (scenario === "timeout") yield* TestClock.adjust("15 seconds");
        else {
          yield* store.bumpScopeContextEpoch(owner);
          yield* Deferred.succeed(finishSummary, undefined);
        }
        assert.isTrue(yield* Fiber.join(summarizing));
        assert.isFalse(yield* runtime.executeOne("summary"));
        const oldCheckpoint = yield* runs.checkpoint(scope, 0);
        if (scenario === "epoch") {
          assert.isUndefined(oldCheckpoint);
          assert.isUndefined(yield* runs.checkpoint(scope, 1));
        } else {
          assert.equal(oldCheckpoint?.through, 2);
          assert.equal(oldCheckpoint?.anchors.at(-1)?.sources[0]?.messageId, first.message?.id);
          assert.equal(oldCheckpoint?.anchors[0]?.sources[0]?.messageId, second.message.id);
        }
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);

it.effect.each(["budget", "malformed"] as const)(
  "retains partial text on a %s model response",
  (failure) =>
    Effect.gen(function* () {
      let requests = 0;
      const driver = makeAliceLayer(() =>
        Stream.suspend(() => {
          requests += 1;
          return Stream.fromIterable<AliceModelStreamEvent>([
            started,
            { type: "textDelta", text: "Partial answer" },
            ...(failure === "budget"
              ? [{ type: "textDelta" as const, text: "x".repeat(13_000) }, completed]
              : [
                  {
                    type: "toolCallCompleted" as const,
                    index: 0,
                    toolCallId: "a",
                    toolName: "inspectMaterial",
                    arguments: { materialId: "unavailable" },
                  },
                  completed,
                ]),
          ]);
        }),
      );
      yield* Effect.gen(function* () {
        yield* registerOwner();
        const service = yield* AliceService.AliceService;
        const runtime = yield* AliceRuntime;
        yield* service.createConversation(owner, createInput);
        yield* service.appendUserMessage(owner, generatingInput);
        yield* runtime.drain("foreground");
        const detail = yield* service.getConversation(owner, {
          conversationId: createInput.conversationId,
          includeRuns: true,
        });
        assert.equal(detail.runs?.[0]?.text, "Partial answer");
        assert.equal(detail.runs?.[0]?.status, "failed");
        assert.equal(
          detail.runs?.[0]?.failure,
          failure === "budget" ? "budgetExceeded" : "invalidResponse",
        );
        assert.equal(requests, 1);
      }).pipe(Effect.provide(driver.pipe(Layer.provide(SqlitePersistence.layerMemory))));
    }),
);
