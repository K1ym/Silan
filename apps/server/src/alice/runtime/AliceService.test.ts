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
} from "@t3tools/contracts";
import { AliceConversationId, AliceRevision } from "@t3tools/contracts/alice/domain";
import {
  ALICE_OWNER_CLIENT_SCOPES,
  ALICE_PAGE_MAX_LIMIT,
  AliceAppendUserMessageInput,
  AliceListConversationsInput,
  AliceListMessagesInput,
  type AliceMutationError,
} from "@t3tools/contracts/alice/protocol";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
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
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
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

const aliceLayer = Layer.mergeAll(Alice.layer, AuthSessions.layer).pipe(
  Layer.provide(Layer.merge(identity, NodeCrypto.layer)),
);
const memoryLayer = aliceLayer.pipe(Layer.provide(SqlitePersistence.layerMemory));

it.effect("shares committed updates between owner devices and replays exact receipts once", () =>
  Effect.gen(function* () {
    const service = yield* AliceService.AliceService;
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

      assert.equal(BUILD_MIGRATION_HEAD, 99);
      const appended = yield* Effect.gen(function* () {
        const store = yield* AliceStore.AliceStore;
        const service = yield* AliceService.AliceService;
        assert.equal(yield* store.readScopeContextEpoch(owner), 0);
        yield* service.createConversation(owner, createInput);
        assert.equal(yield* store.bumpScopeContextEpoch(owner), 1);
        assert.equal(yield* store.bumpScopeContextEpoch(otherOwner), 2);
        return yield* service.appendUserMessage(owner, appendInput);
      }).pipe(Effect.provide(fromDisk()));

      assert.deepStrictEqual(recordedMigrations(db)?.at(-1), { id: 99, name: "AliceFoundation" });
      yield* Effect.gen(function* () {
        const store = yield* AliceStore.AliceStore;
        const service = yield* AliceService.AliceService;
        assert.equal(yield* store.readScopeContextEpoch(otherOwner), 2);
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
          .subscribe(otherOwner, { afterSequence: 1 })
          .pipe(Stream.take(1), Stream.runCollect);
        assert.deepStrictEqual(resumedAfterRestart[0], {
          type: "snapshot",
          environmentId,
          ownerScope: appended.conversation.ownerScope,
          sequence: 2,
          reset: true,
        });
      }).pipe(Effect.provide(fromDisk()));
    }).pipe(Effect.provide(NodeServices.layer)),
);
