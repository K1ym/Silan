// @effect-diagnostics globalFetch:off globalFetchInEffect:off -- real HTTP streaming boundary tests.
import { assert, it } from "@effect/vitest";
import {
  AuthOrchestrationReadScope,
  AuthSessionId,
  CommandId,
  EnvironmentId,
  ProviderInstanceId,
} from "@t3tools/contracts";
import {
  SilanNoteBlockId,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import {
  MAX_SILAN_NOTE_FILE_BYTES,
  SilanNoteFileError,
  silanNoteFilePath,
} from "@t3tools/contracts/silan/notes";
import {
  SILAN_OWNER_CLIENT_SCOPES,
  SilanAccessDeniedError,
} from "@t3tools/contracts/silan/protocol";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { HttpRouter, HttpServer, type HttpServerRequest } from "effect/http";
import type * as NetAddress from "effect/net/NetAddress";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ServerHttp from "../../http.ts";
import * as AuthSessions from "../../persistence/AuthSessions.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { SilanModelDriver } from "../model/SilanModelDriver.ts";
import * as SilanStore from "../foundation/SilanStore.ts";
import type { SilanOwner } from "../foundation/SilanStore.ts";
import * as Silan from "../layer.ts";
import { SilanNoteFiles } from "./SilanNoteFiles.ts";
import { SilanNotes } from "./SilanNotes.ts";

const environmentId = EnvironmentId.make("silan-note-files-test");
const owner: SilanOwner = {
  environmentId,
  principalId: SilanPrincipalId.make("note-files-owner"),
  ownerScope: SilanScopeId.make("note-files-scope"),
};
const authorize = Effect.succeed(owner);
const objectId = SilanWorkObjectId.make("note-files-page");
const pageTwoId = SilanWorkObjectId.make("note-files-page-two");

const identity = Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
  getEnvironmentId: Effect.succeed(environmentId),
});
const modelLayer = Layer.succeed(SilanModelDriver, {
  binding: Effect.succeed({
    selection: { instanceId: ProviderInstanceId.make("note-files-test"), model: "test-model" },
    stream: () => Stream.empty,
  }),
});
const driver = Silan.layerServices.pipe(
  Layer.provide(modelLayer),
  Layer.provide(Layer.merge(identity, NodeCrypto.layer)),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "silan-note-files-" })),
  Layer.provideMerge(NodeServices.layer),
);

const PNG_1X1 = Uint8Array.fromBase64(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
);

let commandSequence = 0;
const nextCommandId = () => CommandId.make(`note-files-${commandSequence++}`);

const fileBlock = (blockId: string, filePath: string, order: number) => ({
  action: "put" as const,
  block: {
    id: SilanNoteBlockId.make(blockId),
    parent_id: null,
    order,
    kind: "file" as const,
    content: [],
    file: {
      path: filePath,
      owner: "local-owner",
      name: "a.png",
      size: PNG_1X1.byteLength,
      type: "image/png",
    },
  },
});

const fileRow = Effect.fn("SilanNoteFilesTest.fileRow")(function* (fileId: string) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ status: string }>`
    SELECT status FROM silan_note_files
    WHERE environment_id = ${owner.environmentId} AND owner_scope = ${owner.ownerScope}
      AND file_id = ${fileId}
  `.pipe(Effect.orDie);
  return row;
});

const storedFilePaths = Effect.fn("SilanNoteFilesTest.storedFilePaths")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const config = yield* ServerConfig.ServerConfig;
  const entries = yield* fs
    .readDirectory(`${config.stateDir}/silan-note-files`, { recursive: true })
    .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
  return entries.filter((entry) => !entry.includes(".parts"));
});

it.effect("stages an upload on disk and serves it back to the owning scope", () =>
  Effect.gen(function* () {
    const notes = yield* SilanNotes;
    const noteFiles = yield* SilanNoteFiles;
    const fs = yield* FileSystem.FileSystem;
    yield* notes.createPage(
      authorize,
      { commandId: nextCommandId(), objectId, title: "文件页" },
      "client",
    );

    const uploaded = yield* noteFiles.upload(authorize, {
      objectId,
      fileName: "像素.png",
      mimeType: "image/png",
      body: PNG_1X1,
    });
    assert.equal(uploaded.file.status, "staged");
    assert.equal(uploaded.file.width, 1);
    assert.equal(uploaded.file.height, 1);
    assert.equal(uploaded.file.byteLength, PNG_1X1.byteLength);
    assert.equal(uploaded.file.path, silanNoteFilePath(uploaded.file.fileId));
    assert.match(uploaded.file.sha256, /^[0-9a-f]{64}$/);

    const opened = yield* noteFiles.open(authorize, uploaded.file.fileId);
    assert.equal(opened.fileName, "像素.png");
    assert.equal(opened.mimeType, "image/png");
    assert.deepEqual(yield* fs.readFile(opened.path), PNG_1X1);
    assert.equal((yield* fileRow(uploaded.file.fileId))?.status, "staged");
  }).pipe(Effect.provide(driver)),
);

it.effect("rejects oversize, foreign and corrupt uploads without disturbing note writes", () =>
  Effect.gen(function* () {
    const notes = yield* SilanNotes;
    const noteFiles = yield* SilanNoteFiles;
    yield* notes.createPage(
      authorize,
      { commandId: nextCommandId(), objectId, title: "文件页" },
      "client",
    );

    const oversized = yield* noteFiles
      .upload(authorize, {
        objectId,
        fileName: "big.bin",
        mimeType: "application/octet-stream",
        body: new Uint8Array(MAX_SILAN_NOTE_FILE_BYTES + 1),
      })
      .pipe(Effect.flip);
    assert.instanceOf(oversized, SilanNoteFileError);
    assert.equal(oversized.reason, "tooLarge");

    const corrupt = yield* noteFiles
      .upload(authorize, {
        objectId,
        fileName: "cut.bin",
        mimeType: "application/octet-stream",
        body: Stream.concat(
          Stream.make(new Uint8Array(16)),
          Stream.fail(new Error("client disappeared")),
        ),
      })
      .pipe(Effect.flip);
    assert.instanceOf(corrupt, SilanNoteFileError);
    assert.equal(corrupt.reason, "uploadFailed");

    const missing = yield* noteFiles
      .upload(authorize, {
        objectId: SilanWorkObjectId.make("note-files-missing"),
        fileName: "a.png",
        mimeType: "image/png",
        body: PNG_1X1,
      })
      .pipe(Effect.flip);
    assert.instanceOf(missing, SilanNoteFileError);
    assert.equal(missing.reason, "notFound");

    const denied = yield* noteFiles
      .upload(Effect.fail(new SilanAccessDeniedError({})), {
        objectId,
        fileName: "a.png",
        mimeType: "image/png",
        body: PNG_1X1,
      })
      .pipe(Effect.flip);
    assert.equal(denied._tag, "SilanAccessDeniedError");

    // A cancelled or failed upload leaves no rows and no bytes behind.
    assert.equal(yield* storedFilePaths().pipe(Effect.map((paths) => paths.length)), 0);
    const appended = yield* notes.createBlock(
      authorize,
      {
        commandId: nextCommandId(),
        objectId,
        expectedRevision: SilanRevision.make(1),
        text: "uploads do not block notes",
      },
      "client",
    );
    assert.equal(appended.result.changes[0]?.revision, 2);
  }).pipe(Effect.provide(driver)),
);

it.effect("keeps a shared file until its last block reference drops, then collects it", () =>
  Effect.gen(function* () {
    const notes = yield* SilanNotes;
    const noteFiles = yield* SilanNoteFiles;
    const fs = yield* FileSystem.FileSystem;
    yield* notes.createPage(
      authorize,
      { commandId: nextCommandId(), objectId, title: "文件页" },
      "client",
    );
    const uploaded = yield* noteFiles.upload(authorize, {
      objectId,
      fileName: "shared.png",
      mimeType: "image/png",
      body: PNG_1X1,
    });
    const filePath = uploaded.file.path;
    const opened = yield* noteFiles.open(authorize, uploaded.file.fileId);

    const referenced = yield* notes.mutate(
      authorize,
      {
        commandId: nextCommandId(),
        mutations: [
          {
            action: "edit",
            objectId,
            expectedRevision: SilanRevision.make(1),
            blocks: [fileBlock("shared-a", filePath, 0), fileBlock("shared-b", filePath, 1)],
          },
        ],
      },
      "client",
    );
    assert.equal(referenced.result.changes[0]?.revision, 2);
    assert.equal((yield* fileRow(uploaded.file.fileId))?.status, "ready");

    // Dropping one of two blocks sharing the file keeps the bytes.
    yield* notes.deleteBlocks(
      authorize,
      {
        commandId: nextCommandId(),
        objectId,
        expectedRevision: SilanRevision.make(2),
        blockIds: [SilanNoteBlockId.make("shared-a")],
      },
      "client",
    );
    const stillOpen = yield* noteFiles.open(authorize, uploaded.file.fileId);
    assert.equal(yield* fs.exists(stillOpen.path), true);

    // The last reference drops: the row and the file are collected.
    yield* notes.deleteBlocks(
      authorize,
      {
        commandId: nextCommandId(),
        objectId,
        expectedRevision: SilanRevision.make(3),
        blockIds: [SilanNoteBlockId.make("shared-b")],
      },
      "client",
    );
    const gone = yield* noteFiles.open(authorize, uploaded.file.fileId).pipe(Effect.flip);
    assert.instanceOf(gone, SilanNoteFileError);
    assert.equal(gone.reason, "notFound");
    assert.equal(yield* fs.exists(opened.path), false);
    assert.equal(yield* fileRow(uploaded.file.fileId), undefined);
  }).pipe(Effect.provide(driver)),
);

it.effect("collects files dropped from covers and permanently deleted pages", () =>
  Effect.gen(function* () {
    const notes = yield* SilanNotes;
    const noteFiles = yield* SilanNoteFiles;
    const fs = yield* FileSystem.FileSystem;
    yield* notes.createPage(
      authorize,
      { commandId: nextCommandId(), objectId, title: "文件页" },
      "client",
    );
    const cover = yield* noteFiles.upload(authorize, {
      objectId,
      fileName: "cover.png",
      mimeType: "image/png",
      body: PNG_1X1,
    });
    yield* notes.mutate(
      authorize,
      {
        commandId: nextCommandId(),
        mutations: [
          {
            action: "edit",
            objectId,
            expectedRevision: SilanRevision.make(1),
            fields: { cover: cover.file.path },
          },
        ],
      },
      "client",
    );
    assert.equal((yield* fileRow(cover.file.fileId))?.status, "ready");

    const coverOpened = yield* noteFiles.open(authorize, cover.file.fileId);
    // Removing the cover releases the file on the same commit's sweep.
    yield* notes.mutate(
      authorize,
      {
        commandId: nextCommandId(),
        mutations: [
          {
            action: "edit",
            objectId,
            expectedRevision: SilanRevision.make(2),
            fields: { cover: null },
          },
        ],
      },
      "client",
    );
    assert.equal(yield* fileRow(cover.file.fileId), undefined);
    assert.equal(yield* fs.exists(coverOpened.path), false);

    // Permanent deletion releases every file the page referenced.
    yield* notes.createPage(
      authorize,
      { commandId: nextCommandId(), objectId: pageTwoId, title: "第二页" },
      "client",
    );
    const doomed = yield* noteFiles.upload(authorize, {
      objectId: pageTwoId,
      fileName: "doomed.png",
      mimeType: "image/png",
      body: PNG_1X1,
    });
    yield* notes.mutate(
      authorize,
      {
        commandId: nextCommandId(),
        mutations: [
          {
            action: "edit",
            objectId: pageTwoId,
            expectedRevision: SilanRevision.make(1),
            blocks: [fileBlock("doomed-block", doomed.file.path, 0)],
          },
        ],
      },
      "client",
    );
    const doomedOpened = yield* noteFiles.open(authorize, doomed.file.fileId);
    yield* notes.mutate(
      authorize,
      {
        commandId: nextCommandId(),
        mutations: [
          {
            action: "permanentlyDelete",
            objectId: pageTwoId,
            expectedRevision: SilanRevision.make(2),
          },
        ],
      },
      "client",
    );
    assert.equal(yield* fileRow(doomed.file.fileId), undefined);
    assert.equal(yield* fs.exists(doomedOpened.path), false);
  }).pipe(Effect.provide(driver)),
);

it.effect("keeps fresh staged uploads through other commits until the grace window ends", () =>
  Effect.gen(function* () {
    const notes = yield* SilanNotes;
    const noteFiles = yield* SilanNoteFiles;
    const fs = yield* FileSystem.FileSystem;
    yield* notes.createPage(
      authorize,
      { commandId: nextCommandId(), objectId, title: "文件页" },
      "client",
    );
    const staged = yield* noteFiles.upload(authorize, {
      objectId,
      fileName: "pending.png",
      mimeType: "image/png",
      body: PNG_1X1,
    });
    // Unrelated commits inside the grace window must not reap a pending upload.
    yield* notes.createBlock(
      authorize,
      {
        commandId: nextCommandId(),
        objectId,
        expectedRevision: SilanRevision.make(1),
        text: "unrelated",
      },
      "client",
    );
    const pending = yield* noteFiles.open(authorize, staged.file.fileId);
    assert.equal(yield* fs.exists(pending.path), true);

    // Past the grace window the sweep removes the abandoned upload.
    yield* TestClock.adjust(Duration.minutes(16));
    const removed = yield* noteFiles.collectGarbage(owner);
    assert.equal(removed, 1);
    assert.equal(yield* fs.exists(pending.path), false);
    assert.equal(yield* fileRow(staged.file.fileId), undefined);
  }).pipe(Effect.provide(driver)),
);

const ownerSession = {
  sessionId: AuthSessionId.make("note-files-owner-session"),
  subject: "test",
  method: "bearer-access-token" as const,
  scopes: [...SILAN_OWNER_CLIENT_SCOPES],
};
const readOnlySession = {
  sessionId: AuthSessionId.make("note-files-readonly-session"),
  subject: "test",
  method: "bearer-access-token" as const,
  scopes: [AuthOrchestrationReadScope],
};
const ghostSession = {
  sessionId: AuthSessionId.make("note-files-ghost-session"),
  subject: "test",
  method: "bearer-access-token" as const,
  scopes: [...SILAN_OWNER_CLIENT_SCOPES],
};

const registerSession = Effect.fn("SilanNoteFilesTest.registerSession")(function* (
  session: EnvironmentAuth.AuthenticatedSession,
) {
  const sessions = yield* AuthSessions.AuthSessionRepository;
  const issuedAt = yield* DateTime.now;
  yield* sessions.create({
    ...session,
    scopes: [...session.scopes],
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

const testSessionAuth = Layer.mock(EnvironmentAuth.EnvironmentAuth)({
  authenticateWebSocketUpgrade: (request: HttpServerRequest.HttpServerRequest) => {
    switch (request.headers["x-test-session"]) {
      case "owner":
        return Effect.succeed(ownerSession);
      case "read-only":
        return Effect.succeed(readOnlySession);
      case "ghost":
        return Effect.succeed(ghostSession);
      default:
        return Effect.fail(new EnvironmentAuth.ServerAuthMissingCredentialError({}));
    }
  },
});

it.live("serves same-origin uploads and reads only to authorized owner sessions", () =>
  Effect.gen(function* () {
    yield* registerSession(ownerSession);
    yield* registerSession(readOnlySession);
    const notes = yield* SilanNotes;
    const store = yield* SilanStore.SilanStore;
    // The route resolves its owner from the session: seed the page under that same scope.
    const routeOwner = store.resolveOwnerPrincipal(ownerSession);
    yield* notes.createPage(
      routeOwner,
      { commandId: nextCommandId(), objectId, title: "文件页" },
      "client",
    );
    yield* Layer.build(
      HttpRouter.serve(ServerHttp.layerSilanNoteFileRoutes, {
        disableLogger: true,
        disableListenLog: true,
      }),
    );
    const server = yield* HttpServer.HttpServer;
    const address = server.address as NetAddress.InetAddress;
    const host = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
    const base = `http://${host}:${address.port}${ServerHttp.SILAN_NOTE_FILES_ROUTE_PREFIX}`;
    const sessionHeader = (session: string) => ({ "x-test-session": session });

    const upload = yield* Effect.promise(() =>
      fetch(
        `${base}?objectId=${objectId}&name=${encodeURIComponent("像素.png")}&mimeType=image/png`,
        {
          method: "POST",
          headers: { ...sessionHeader("owner"), "content-type": "image/png" },
          body: PNG_1X1,
        },
      ),
    );
    assert.equal(upload.status, 201);
    const { file } = (yield* Effect.promise(() => upload.json())) as {
      file: { fileId: string; sha256: string; status: string; path: string };
    };
    assert.equal(file.status, "staged");
    assert.equal(file.path, `files/${file.fileId}`);

    const read = yield* Effect.promise(() =>
      fetch(`${base}/${file.fileId}`, { headers: sessionHeader("owner") }),
    );
    assert.equal(read.status, 200);
    assert.equal(read.headers.get("content-type"), "image/png");
    assert.equal(read.headers.get("cache-control"), "private, max-age=31536000, immutable");
    assert.equal(read.headers.get("etag"), `"${file.sha256}"`);
    assert.equal(read.headers.get("x-content-type-options"), "nosniff");
    assert.deepEqual(new Uint8Array(yield* Effect.promise(() => read.arrayBuffer())), PNG_1X1);

    const cached = yield* Effect.promise(() =>
      fetch(`${base}/${file.fileId}`, {
        headers: { ...sessionHeader("owner"), "if-none-match": `"${file.sha256}"` },
      }),
    );
    assert.equal(cached.status, 304);

    const download = yield* Effect.promise(() =>
      fetch(`${base}/${file.fileId}?download=1`, { headers: sessionHeader("owner") }),
    );
    assert.equal(download.status, 200);
    assert.match(download.headers.get("content-disposition") ?? "", /^attachment/);

    // SVG and HTML payloads never render same-origin: forced sandboxed download.
    const svgBytes = new TextEncoder().encode(
      `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`,
    );
    const svgUpload = yield* Effect.promise(() =>
      fetch(`${base}?objectId=${objectId}&name=bad.svg&mimeType=image/svg%2Bxml`, {
        method: "POST",
        headers: { ...sessionHeader("owner"), "content-type": "image/svg+xml" },
        body: svgBytes,
      }),
    );
    assert.equal(svgUpload.status, 201);
    const svg = (yield* Effect.promise(() => svgUpload.json())) as {
      file: { fileId: string };
    };
    const svgRead = yield* Effect.promise(() =>
      fetch(`${base}/${svg.file.fileId}`, { headers: sessionHeader("owner") }),
    );
    assert.equal(svgRead.status, 200);
    assert.match(svgRead.headers.get("content-disposition") ?? "", /^attachment/);
    assert.match(svgRead.headers.get("content-security-policy") ?? "", /sandbox/);
    assert.equal(svgRead.headers.get("x-content-type-options"), "nosniff");

    const oversized = yield* Effect.promise(() =>
      fetch(`${base}?objectId=${objectId}&name=big.bin`, {
        method: "POST",
        headers: sessionHeader("owner"),
        body: new Uint8Array(MAX_SILAN_NOTE_FILE_BYTES + 1),
      }),
    );
    assert.equal(oversized.status, 413);

    const anonymousUpload = yield* Effect.promise(() =>
      fetch(`${base}?objectId=${objectId}&name=a.png`, {
        method: "POST",
        body: PNG_1X1,
      }),
    );
    assert.equal(anonymousUpload.status, 401);
    const anonymousRead = yield* Effect.promise(() => fetch(`${base}/${file.fileId}`));
    assert.equal(anonymousRead.status, 401);

    const guestUpload = yield* Effect.promise(() =>
      fetch(`${base}?objectId=${objectId}&name=a.png`, {
        method: "POST",
        headers: sessionHeader("read-only"),
        body: PNG_1X1,
      }),
    );
    assert.equal(guestUpload.status, 403);
    const guestRead = yield* Effect.promise(() =>
      fetch(`${base}/${file.fileId}`, { headers: sessionHeader("read-only") }),
    );
    assert.equal(guestRead.status, 403);
    const ghostRead = yield* Effect.promise(() =>
      fetch(`${base}/${file.fileId}`, { headers: sessionHeader("ghost") }),
    );
    assert.equal(ghostRead.status, 403);

    const missing = yield* Effect.promise(() =>
      fetch(`${base}/nf00000000000000000000000000000000`, {
        headers: sessionHeader("owner"),
      }),
    );
    assert.equal(missing.status, 404);
    const malformed = yield* Effect.promise(() =>
      fetch(`${base}/../statev2.sqlite`, { headers: sessionHeader("owner") }),
    );
    assert.equal(malformed.status, 404);
  }).pipe(
    Effect.scoped,
    Effect.provide(Layer.mergeAll(driver, testSessionAuth, NodeHttpServer.layerTest)),
  ),
);

it.effect("persists page cover_image and keeps it referenced across garbage collection", () =>
  Effect.gen(function* () {
    yield* registerSession(ownerSession);
    const notes = yield* SilanNotes;
    const noteFiles = yield* SilanNoteFiles;
    const store = yield* SilanStore.SilanStore;
    const fs = yield* FileSystem.FileSystem;
    const routeOwner = store.resolveOwnerPrincipal(ownerSession);
    const resolvedOwner = yield* routeOwner;

    yield* notes.createPage(
      routeOwner,
      { commandId: nextCommandId(), objectId, title: "封面页" },
      "client",
    );
    const uploaded = yield* noteFiles.upload(routeOwner, {
      objectId,
      fileName: "cover.png",
      mimeType: "image/png",
      body: PNG_1X1,
      width: 640,
      height: 360,
    });
    const coverImage = {
      path: uploaded.file.path,
      owner: "owner",
      name: "cover.png",
      size: PNG_1X1.byteLength,
      type: "image/png",
      width: 640,
      height: 360,
    };

    yield* notes.mutate(
      routeOwner,
      {
        commandId: nextCommandId(),
        mutations: [
          {
            action: "edit",
            objectId,
            expectedRevision: SilanRevision.make(1),
            fields: { cover_image: coverImage },
          },
        ],
      },
      "client",
    );

    const loaded = yield* notes.get(ownerSession, { objectId });
    assert.deepEqual(loaded.page.fields?.cover_image, coverImage);

    yield* TestClock.adjust(Duration.minutes(16));
    assert.equal(yield* noteFiles.collectGarbage(resolvedOwner), 0);

    const opened = yield* noteFiles.open(routeOwner, uploaded.file.fileId);
    assert.isTrue(yield* fs.exists(opened.path));
  }).pipe(Effect.provide(driver)),
);
