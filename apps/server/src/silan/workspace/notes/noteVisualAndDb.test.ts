import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  AuthSessionId,
  AuthStandardClientScopes,
  CommandId,
  EnvironmentId,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { SilanConversationId, SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import { silanNoteFileIdFromPath } from "@t3tools/contracts/silan/notes";
import type {
  SilanModelRequest,
  SilanModelStreamEvent,
  SilanModelToolCall,
} from "@t3tools/contracts/silan/protocol";
import { normalizeStoredFile } from "@t3tools/notes/core/files";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import { createPendingAttachmentId } from "../../../attachmentStore.ts";
import type { AuthenticatedSession } from "../../../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../../../config.ts";
import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as AuthSessions from "../../../persistence/AuthSessions.ts";
import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import * as DocumentText from "../../../provider/DocumentText.ts";
import * as Silan from "../../layer.ts";
import { type SilanModelBinding, SilanModelDriver } from "../../model/SilanModelDriver.ts";
import * as SilanStore from "../../foundation/SilanStore.ts";
import { SilanRuntime } from "../../runtime/SilanRuntime.ts";
import * as SilanService from "../../runtime/SilanService.ts";
import { isToolAllowedForActor, selectSilanTools } from "../../runtime/SilanTools.ts";
import { SilanNoteFiles } from "../SilanNoteFiles.ts";

const environmentId = EnvironmentId.make("env-notes-visual-db");
const identity = Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
  getEnvironmentId: Effect.succeed(environmentId),
});
const owner: AuthenticatedSession = {
  sessionId: AuthSessionId.make("owner-notes-visual-db"),
  subject: "one-time-token",
  method: "bearer-access-token",
  scopes: AuthStandardClientScopes,
};
const selection = {
  instanceId: ProviderInstanceId.make("silan-test"),
  model: "notes-visual-model",
};

const PNG_1X1 = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

const makeLayer = (stream: SilanModelBinding["stream"]) => {
  const modelLayer = Layer.succeed(SilanModelDriver, {
    binding: Effect.succeed({ selection, stream }),
  });
  const base = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
  const platform = Layer.mergeAll(
    ServerConfig.layerTest(process.cwd(), { prefix: "silan-notes-visual-test-" }),
    DocumentText.layer,
    identity,
    SqlitePersistence.layerMemory,
  ).pipe(Layer.provideMerge(base));
  return Silan.layerServices.pipe(Layer.provide(modelLayer), Layer.provideMerge(platform));
};

const registerOwner = Effect.fn("NoteVisualAndDbTest.registerOwner")(function* () {
  const sessions = yield* AuthSessions.AuthSessionRepository;
  const issuedAt = yield* DateTime.now;
  yield* sessions.create({
    ...owner,
    scopes: [...owner.scopes],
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

const toolCallStream = (
  toolName: string,
  args: SilanModelToolCall["arguments"],
  callId: string,
): Stream.Stream<SilanModelStreamEvent> =>
  Stream.fromIterable<SilanModelStreamEvent>([
    { type: "responseStarted", model: selection.model },
    { type: "toolCallCompleted", index: 0, toolCallId: callId, toolName, arguments: args },
    { type: "completed", finishReason: "tool_calls" },
  ]);

const textReplyStream = (text: string): Stream.Stream<SilanModelStreamEvent> =>
  Stream.fromIterable<SilanModelStreamEvent>([
    { type: "responseStarted", model: selection.model },
    { type: "textDelta", text },
    { type: "completed", finishReason: "stop" },
  ]);

it.effect(
  "supports page visual fields (cover/icon/font/fullWidth), safe SVG & conversation attachment media surviving GC, cross-conversation denial, and database creation/upserts/reads",
  () => {
    const requests: SilanModelRequest[] = [];
    let currentAttachmentId = "";
    let foreignAttachmentId = "";
    let createdPageId = "";
    let createdDbId = "";
    let createdRowId = "";
    const toolResponses: Record<string, Record<string, unknown>> = {};

    const layer = makeLayer((request) => {
      requests.push(request);
      const last = request.messages.at(-1);
      if (last?.role === "tool") {
        toolResponses[last.toolCallId] = JSON.parse(last.content) as Record<string, unknown>;
      }
      const step = requests.length - 1;
      switch (step) {
        case 0:
          return toolCallStream(
            "createNote",
            {
              title: "60 分钟力量训练手册",
              icon: "🏋️",
              cover: "dawn",
              font: "serif",
              fullWidth: true,
            },
            "c-create-note",
          );
        case 1: {
          createdPageId = String(toolResponses["c-create-note"]?.objectId ?? "");
          return toolCallStream(
            "insertNoteMedia",
            {
              objectId: createdPageId,
              expectedRevision: 1,
              svg: '<svg viewBox="0 0 600 120"><rect x="0" y="0" width="600" height="120" rx="12" fill="#f6d365"/><text x="24" y="68" font-size="20">60min 节奏图</text></svg>',
              caption: "训练节奏示意",
              width: 560,
            },
            "c-insert-svg",
          );
        }
        case 2:
          return toolCallStream(
            "insertNoteMedia",
            {
              objectId: createdPageId,
              expectedRevision: 2,
              attachmentId: currentAttachmentId,
              placement: "cover",
            },
            "c-insert-attach-cover",
          );
        case 3:
          // Cross-conversation attachment must be denied!
          return toolCallStream(
            "insertNoteMedia",
            {
              objectId: createdPageId,
              expectedRevision: 3,
              attachmentId: foreignAttachmentId,
              placement: "block",
            },
            "c-insert-foreign-attach",
          );
        case 4:
          // Inline database embedded inside the note
          return toolCallStream(
            "createNoteDatabase",
            {
              title: "本周训练看板",
              icon: "📊",
              inlineInObjectId: createdPageId,
              expectedRevision: 3,
              properties: [
                {
                  id: "status",
                  name: "状态",
                  type: "status",
                  options: [
                    { id: "todo", name: "待开始", color: "gray", group: "todo" },
                    { id: "doing", name: "进行中", color: "blue", group: "progress" },
                    { id: "done", name: "已完成", color: "green", group: "complete" },
                  ],
                },
                {
                  name: "部位",
                  type: "select",
                  options: [
                    { name: "胸背", color: "orange" },
                    { name: "下肢", color: "purple" },
                  ],
                },
                { name: "时长", type: "number" },
              ],
              views: [
                { name: "看板", kind: "board", groupBy: "状态" },
                { name: "画廊", kind: "gallery", cardPreview: "cover" },
              ],
            },
            "c-create-inline-db",
          );
        case 5: {
          createdDbId = String(toolResponses["c-create-inline-db"]?.objectId ?? "");
          return toolCallStream(
            "upsertNoteDatabaseRows",
            {
              databaseObjectId: createdDbId,
              rows: [
                {
                  title: "周一推力训练",
                  icon: "🔥",
                  properties: { 状态: "doing", 部位: "胸背", 时长: 60 },
                  markdown: "## 主项\n- 卧推 4x8",
                },
                {
                  title: "周三下肢训练",
                  properties: { 状态: "todo", 部位: "下肢", 时长: 55 },
                },
              ],
            },
            "c-upsert-rows-create",
          );
        }
        case 6: {
          const rows = toolResponses["c-upsert-rows-create"]?.rows as Array<{
            rowObjectId: string;
            revision: number;
          }>;
          createdRowId = rows[0]!.rowObjectId;
          return toolCallStream(
            "upsertNoteDatabaseRows",
            {
              databaseObjectId: createdDbId,
              rows: [
                {
                  rowObjectId: createdRowId,
                  expectedRevision: 1,
                  properties: { 状态: "done" },
                },
              ],
            },
            "c-upsert-rows-update",
          );
        }
        case 7:
          return toolCallStream("readNote", { objectId: createdDbId }, "c-read-db");
        default:
          return textReplyStream("全部完成。");
      }
    });

    return Effect.gen(function* () {
      yield* registerOwner();
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const store = yield* SilanStore.SilanStore;
      const noteFiles = yield* SilanNoteFiles;

      yield* fs.makeDirectory(config.attachmentsDir, { recursive: true });

      // Conversation B holds a foreign image attachment.
      const foreignPendingId = createPendingAttachmentId();
      yield* fs.writeFile(path.join(config.attachmentsDir, `${foreignPendingId}.png`), PNG_1X1);
      const convB = yield* service.createConversation(owner, {
        commandId: CommandId.make("cmd-conv-b"),
        conversationId: SilanConversationId.make("conv-foreign-b"),
        title: "Foreign conversation",
        initialMessage: {
          content: "Secret photo in conversation B",
          attachments: [
            {
              type: "image",
              id: foreignPendingId,
              name: "secret.png",
              mimeType: "image/png",
              sizeBytes: PNG_1X1.byteLength,
            },
          ],
          runRequest: { materials: [] },
        },
      });
      foreignAttachmentId = convB.message!.attachments![0]!.id;
      const ownPendingId = createPendingAttachmentId();
      yield* fs.writeFile(path.join(config.attachmentsDir, `${ownPendingId}.png`), PNG_1X1);
      const convA = yield* service.createConversation(owner, {
        commandId: CommandId.make("cmd-conv-a"),
        conversationId: SilanConversationId.make("conv-active-a"),
        title: "Workout notes",
        initialMessage: {
          content: "帮我建一份训练手册并把这张图设为封面",
          attachments: [
            {
              type: "image",
              id: ownPendingId,
              name: "gym-cover.png",
              mimeType: "image/png",
              sizeBytes: PNG_1X1.byteLength,
            },
          ],
          runRequest: { materials: [] },
        },
      });
      currentAttachmentId = convA.message!.attachments![0]!.id;

      // Stop convB's run so only convA executes against our deterministic step machine.
      yield* service.stopRun(owner, {
        commandId: CommandId.make("stop-conv-b-run"),
        conversationId: convB.conversation.id,
        runId: convB.runId!,
      });

      yield* runtime.drain("foreground");

      // Model saw the attachmentId hint in its prompt.
      const firstUserContent = requests[0]?.messages.findLast((m) => m.role === "user")?.content;
      expect(typeof firstUserContent === "string" ? firstUserContent : "").toContain(
        `attachmentId: ${currentAttachmentId}`,
      );

      // 1. Verify page visual fields & image block + cover_image persisted.
      const noteAfter = yield* service.getNote(owner, {
        objectId: SilanWorkObjectId.make(createdPageId),
      });
      expect(noteAfter.page.fields?.icon).toBe("🏋️");
      expect(noteAfter.page.fields?.font).toBe("serif");
      expect(noteAfter.page.fields?.full_width).toBe(true);
      expect(noteAfter.page.fields?.cover).toBeUndefined();
      const coverImage = normalizeStoredFile(noteAfter.page.fields?.cover_image);
      expect(coverImage).toBeDefined();
      expect(coverImage?.type).toBe("image/png");
      const coverFileId = silanNoteFileIdFromPath(coverImage!.path);
      expect(coverFileId).toBeDefined();

      // Verify SVG image block & inline expanded database block exist in blocks.
      const liveBlocks = noteAfter.blocks.flatMap((b) => (b.data ? [b.data] : []));
      const imageBlock = liveBlocks.find((b) =>
        b.content.some(
          (run) =>
            typeof run === "object" &&
            run !== null &&
            "mention" in run &&
            (run.mention as { kind?: string })?.kind === "image",
        ),
      );
      expect(imageBlock).toBeDefined();
      const svgStoredFile = normalizeStoredFile(
        (imageBlock!.content[0] as { mention?: { file?: unknown } }).mention?.file,
      );
      expect(svgStoredFile?.type).toBe("image/svg+xml");
      expect(svgStoredFile?.width).toBe(600);
      expect(svgStoredFile?.height).toBe(120);
      const svgFileId = silanNoteFileIdFromPath(svgStoredFile!.path);
      expect(svgFileId).toBeDefined();

      const inlineDbBlock = liveBlocks.find((b) =>
        b.content.some(
          (run) =>
            typeof run === "object" &&
            run !== null &&
            "mention" in run &&
            (run.mention as { kind?: string; page_id?: string; expanded?: boolean })?.kind ===
              "page" &&
            (run.mention as { page_id?: string }).page_id === createdDbId &&
            (run.mention as { expanded?: boolean }).expanded === true,
        ),
      );
      expect(inlineDbBlock).toBeDefined();

      // 2. Verify GC does NOT delete either the SVG file or the cover attachment file!
      const silanOwner = yield* store.resolveOwnerPrincipal(owner);
      const swept = yield* noteFiles.collectGarbage(silanOwner);
      expect(swept).toBe(0);
      const openedSvg = yield* noteFiles.open(Effect.succeed(silanOwner), svgFileId!);
      expect(openedSvg.mimeType).toBe("image/svg+xml");
      const openedCover = yield* noteFiles.open(Effect.succeed(silanOwner), coverFileId!);
      expect(openedCover.mimeType).toBe("image/png");

      // 3. Verify cross-conversation attachment was denied!
      expect(toolResponses["c-insert-foreign-attach"]).toEqual({
        error: "SilanAccessDeniedError",
      });

      // 4. Verify updateNote clearing cover: null also clears cover_image!
      yield* service.updateNotePage(owner, {
        commandId: CommandId.make("clear-cover-1"),
        objectId: SilanWorkObjectId.make(createdPageId),
        expectedRevision: noteAfter.page.revision,
        cover: null,
        font: "mono",
        fullWidth: false,
      });
      const cleared = yield* service.getNote(owner, {
        objectId: SilanWorkObjectId.make(createdPageId),
      });
      expect(cleared.page.fields?.cover).toBeUndefined();
      expect(cleared.page.fields?.cover_image).toBeUndefined();
      expect(cleared.page.fields?.font).toBe("mono");
      expect(cleared.page.fields?.full_width).toBe(false);

      // 5. Verify readNote on database returned full schema, views, and updated rows!
      const dbRead = toolResponses["c-read-db"] as {
        kind?: string;
        database?: {
          properties: Array<{ id: string; name: string; type: string }>;
          views: Array<{ name: string; kind: string; groupBy?: string }>;
          rows: Array<{
            rowId: string;
            revision: number;
            title: string;
            icon?: string;
            properties: Record<string, unknown>;
          }>;
          totalRowCount: number;
        };
      };
      expect(dbRead.kind).toBe("database");
      expect(dbRead.database?.properties.map((p) => p.name)).toEqual(["状态", "部位", "时长"]);
      expect(dbRead.database?.views.map((v) => v.kind)).toEqual(["board", "gallery"]);
      expect(dbRead.database?.views[0]?.groupBy).toBe("status");
      expect(dbRead.database?.totalRowCount).toBe(2);
      expect(dbRead.database?.rows[0]).toMatchObject({
        rowId: createdRowId,
        revision: 2,
        title: "周一推力训练",
        icon: "🔥",
        properties: { 状态: "已完成", 部位: "胸背", 时长: "60" },
      });

      // Verify row markdown body was saved on the child row page.
      const rowExport = yield* service.exportNoteMarkdown(owner, {
        objectId: SilanWorkObjectId.make(createdRowId),
      });
      expect(rowExport.markdown).toContain("卧推 4x8");
    }).pipe(Effect.provide(layer));
  },
);

it("gates new note visual & database tools by canWriteNotes for light partners", () => {
  expect(isToolAllowedForActor("createNoteDatabase", { kind: "bot", canWriteNotes: false })).toBe(
    false,
  );
  expect(isToolAllowedForActor("insertNoteMedia", { kind: "bot", canWriteNotes: false })).toBe(
    false,
  );
  expect(
    isToolAllowedForActor("upsertNoteDatabaseRows", { kind: "bot", canWriteNotes: false }),
  ).toBe(false);
  expect(isToolAllowedForActor("createNoteDatabase", { kind: "bot", canWriteNotes: true })).toBe(
    true,
  );
  expect(isToolAllowedForActor("insertNoteMedia", { kind: "bot", canWriteNotes: true })).toBe(true);
  expect(
    isToolAllowedForActor("upsertNoteDatabaseRows", { kind: "bot", canWriteNotes: true }),
  ).toBe(true);

  const withoutEditable = selectSilanTools({
    hasMaterials: false,
    hasCompactedResults: false,
    hasConversationWork: false,
    hasEditableNote: false,
    actorRole: { kind: "bot", canWriteNotes: true },
  }).map((t) => t.name);
  expect(withoutEditable).toContain("createNoteDatabase");
  expect(withoutEditable).not.toContain("insertNoteMedia");
  expect(withoutEditable).not.toContain("upsertNoteDatabaseRows");
});
