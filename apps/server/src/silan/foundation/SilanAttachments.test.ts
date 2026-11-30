import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  AuthSessionId,
  AuthStandardClientScopes,
  ChatAttachmentId,
  CommandId,
  EnvironmentId,
  ProviderInstanceId,
  type ChatAttachment,
} from "@t3tools/contracts";
import {
  SilanConversationId,
  SilanMessageId,
  SilanRevision,
} from "@t3tools/contracts/silan/domain";
import {
  SilanModelError,
  type SilanModelRequest,
  type SilanModelStreamEvent,
} from "@t3tools/contracts/silan/protocol";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { assert, expect } from "vite-plus/test";

import {
  createPendingAttachmentId,
  resolveAttachmentPath,
  resolveAttachmentPathById,
} from "../../attachmentStore.ts";
import type { AuthenticatedSession } from "../../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as AuthSessions from "../../persistence/AuthSessions.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as DocumentText from "../../provider/DocumentText.ts";
import { compileSilanContext, planSilanSummary } from "../context/SilanContext.ts";
import { SilanExecutionPort } from "../execution/port/SilanExecutionPort.ts";
import * as Silan from "../layer.ts";
import { SilanModelDriver, type SilanModelBinding } from "../model/SilanModelDriver.ts";
import { SilanRuntime } from "../runtime/SilanRuntime.ts";
import * as SilanService from "../runtime/SilanService.ts";
import {
  captureSilanAttachmentServices,
  claimConversationAttachments,
  materializeContextImages,
  releaseConversationAttachments,
} from "./SilanAttachments.ts";
import { SilanRunStore } from "./SilanRunStore.ts";

const environmentId = EnvironmentId.make("env-silan-attachments");
const identity = Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
  getEnvironmentId: Effect.succeed(environmentId),
});

const owner: AuthenticatedSession = {
  sessionId: AuthSessionId.make("owner-attachments"),
  subject: "one-time-token",
  method: "bearer-access-token",
  scopes: AuthStandardClientScopes,
};

const selection = {
  instanceId: ProviderInstanceId.make("silan-test"),
  model: "vision-test-model",
};

const makeAttachmentLayer = (stream: SilanModelBinding["stream"]) => {
  const modelLayer = Layer.succeed(SilanModelDriver, {
    binding: Effect.succeed({ selection, stream }),
  });
  const base = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
  const platform = Layer.mergeAll(
    ServerConfig.layerTest(process.cwd(), { prefix: "silan-attachments-test-" }),
    DocumentText.layer,
    identity,
    SqlitePersistence.layerMemory,
  ).pipe(Layer.provideMerge(base));
  return Silan.layerServices.pipe(Layer.provide(modelLayer), Layer.provideMerge(platform));
};

const registerOwner = Effect.fn("SilanAttachmentsTest.registerOwner")(function* () {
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

it.effect(
  "claims pending attachments under silan-<conversationId>, rolls back failed commits, mounts .txt sidecars as materials, and propagates visionUnsupported",
  () => {
    const requests: SilanModelRequest[] = [];
    let failWithVisionUnsupported = false;
    const layer = makeAttachmentLayer((request) => {
      requests.push(request);
      if (failWithVisionUnsupported) {
        return Stream.fail(
          new SilanModelError({
            reason: "visionUnsupported",
            status: 400,
            providerMessage: "Model does not support image_url",
          }),
        );
      }
      return Stream.fromIterable<SilanModelStreamEvent>([
        { type: "responseStarted", model: selection.model },
        { type: "textDelta", text: "Saw the image and mounted doc." },
        { type: "completed", finishReason: "stop" },
      ]);
    });

    return Effect.gen(function* () {
      yield* registerOwner();
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const service = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      const runs = yield* SilanRunStore;

      yield* fs.makeDirectory(config.attachmentsDir, { recursive: true });
      const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const pendingImageId = ChatAttachmentId.make(createPendingAttachmentId());
      const pendingImage: ChatAttachment = {
        type: "image",
        id: pendingImageId,
        name: "diagram.png",
        mimeType: "image/png",
        sizeBytes: pngBytes.byteLength,
      };
      const pendingImagePath = path.join(config.attachmentsDir, `${pendingImageId}.png`);
      yield* fs.writeFile(pendingImagePath, pngBytes);

      const docBytes = new TextEncoder().encode("PK-fake-docx-binary");
      const pendingDocId = ChatAttachmentId.make(createPendingAttachmentId(".docx"));
      const pendingDoc: ChatAttachment = {
        type: "file",
        id: pendingDocId,
        name: "spec.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        sizeBytes: docBytes.byteLength,
      };
      const pendingDocPath = path.join(config.attachmentsDir, `${pendingDocId}.docx`);
      yield* fs.writeFile(pendingDocPath, docBytes);
      yield* fs.writeFileString(`${pendingDocPath}.txt`, "Extracted DOCX requirements section.");

      const conversationId = SilanConversationId.make("conv-attach-1");
      const created = yield* service.createConversation(owner, {
        commandId: CommandId.make("create-conv-attach"),
        conversationId,
        title: "Attachments",
      });
      assert.equal(created.conversation.revision, 1);

      // Stale expectedRevision fails commit and must roll back all claimed copies while preserving pending sources.
      const conflict = yield* service
        .appendUserMessage(owner, {
          commandId: CommandId.make("append-stale"),
          conversationId,
          expectedRevision: SilanRevision.make(99),
          content: "Should fail",
          attachments: [pendingImage, pendingDoc],
        })
        .pipe(Effect.flip);
      assert.equal(conflict._tag, "SilanRevisionConflictError");
      const afterRollback = yield* fs.readDirectory(config.attachmentsDir);
      expect(afterRollback.filter((name) => name.startsWith("silan-"))).toEqual([]);
      expect(afterRollback).toContain(`${pendingImageId}.png`);
      expect(afterRollback).toContain(`${pendingDocId}.docx`);

      // Valid commit claims both files under silan-<conversationId>-*, persists them, and mounts the .txt sidecar.
      const appended = yield* service.appendUserMessage(owner, {
        commandId: CommandId.make("append-valid"),
        conversationId,
        expectedRevision: SilanRevision.make(1),
        content: "",
        attachments: [pendingImage, pendingDoc],
        runRequest: { materials: [] },
      });
      assert.ok(appended.runId);
      const claimed = appended.message.attachments ?? [];
      assert.equal(claimed.length, 2);
      const claimedImage = claimed[0]!;
      const claimedDoc = claimed[1]!;
      expect(claimedImage.id).toMatch(/^silan-conv-attach-1-/);
      expect(claimedDoc.id).toMatch(/^silan-conv-attach-1-/);
      assert.ok(
        resolveAttachmentPathById({
          attachmentsDir: config.attachmentsDir,
          attachmentId: claimedImage.id,
        }),
      );
      const claimedDocPath = resolveAttachmentPath({
        attachmentsDir: config.attachmentsDir,
        attachment: claimedDoc,
      });
      assert.ok(claimedDocPath);
      assert.isTrue(yield* fs.exists(`${claimedDocPath}.txt`));

      // Persisted messages return the claimed attachments verbatim.
      const detail = yield* service.getConversation(owner, { conversationId, includeRuns: true });
      expect(detail.messages[0]?.attachments).toEqual(claimed);
      expect(detail.runs?.[0]?.materialNames).toEqual(["spec.docx"]);

      // Executing the run sends the PNG as an inline data URL and mounts the extracted .txt as a material.
      yield* runtime.drain("foreground");
      assert.equal(requests.length, 1);
      const userMsg = requests[0]?.messages.at(-1);
      assert.equal(userMsg?.role, "user");
      if (userMsg?.role === "user") {
        expect(userMsg.images).toEqual([
          {
            url: `data:image/png;base64,${Buffer.from(pngBytes).toString("base64")}`,
            mimeType: "image/png",
            name: "diagram.png",
            sizeBytes: pngBytes.byteLength,
          },
        ]);
      }
      const dynamicSystem = JSON.parse(requests[0]?.messages[1]?.content ?? "{}") as {
        attachedTextSnapshots?: ReadonlyArray<{ name: string }>;
      };
      expect(dynamicSystem.attachedTextSnapshots?.map(({ name }) => name)).toEqual(["spec.docx"]);

      // A model rejecting images settles the run with failure = "visionUnsupported".
      failWithVisionUnsupported = true;
      const visionFail = yield* service.appendUserMessage(owner, {
        commandId: CommandId.make("append-vision-fail"),
        conversationId,
        expectedRevision: appended.conversation.revision,
        content: "Look again",
        attachments: [claimedImage],
        runRequest: { materials: [] },
      });
      assert.ok(visionFail.runId);
      yield* runtime.drain("foreground");
      const failedRun = yield* runs.get(visionFail.runId);
      assert.equal(failedRun?.status, "failed");
      assert.equal(failedRun?.failure, "visionUnsupported");
    }).pipe(Effect.provide(layer));
  },
);

it.effect(
  "inlines current and recent uncompacted images within the byte cap and degrades over-budget or older turns to placeholders",
  () => {
    const base = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
    const platform = Layer.mergeAll(
      ServerConfig.layerTest(process.cwd(), { prefix: "silan-img-budget-" }),
      DocumentText.layer,
    ).pipe(Layer.provideMerge(base));

    return Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const services = yield* captureSilanAttachmentServices;
      yield* fs.makeDirectory(config.attachmentsDir, { recursive: true });

      const makeImage = (idSuffix: string, name: string, byteLength: number) =>
        Effect.gen(function* () {
          const id = ChatAttachmentId.make(
            `silan-budget-00000000-0000-4000-8000-${idSuffix.padStart(12, "0")}`,
          );
          const bytes = new Uint8Array(byteLength).fill(0x41);
          yield* fs.writeFile(path.join(config.attachmentsDir, `${id}.png`), bytes);
          return {
            type: "image" as const,
            id,
            name,
            mimeType: "image/png",
            sizeBytes: byteLength,
          } satisfies ChatAttachment;
        });

      const currentImg = yield* makeImage("1", "current.png", 60);
      const recent1Img = yield* makeImage("2", "recent1.png", 50);
      const recent2Img = yield* makeImage("3", "recent2-over-budget.png", 50);
      const oldImg = yield* makeImage("4", "older-turn.png", 10);

      // Total budget 120 bytes: fits current (60) + recent[0] (50) = 110; recent[1] (50) exceeds cap;
      // recent[2] is beyond maxRecentTurns=2 even though its 10 bytes would fit.
      const recent = [
        {
          messageId: SilanMessageId.make("m3"),
          revision: 1,
          ordinal: 3,
          input: "Turn 3",
          attachments: [recent1Img],
          text: "Reply 3",
        },
        {
          messageId: SilanMessageId.make("m2"),
          revision: 1,
          ordinal: 2,
          input: "Turn 2",
          attachments: [recent2Img],
          text: "Reply 2",
        },
        {
          messageId: SilanMessageId.make("m1"),
          revision: 1,
          ordinal: 1,
          input: "Turn 1",
          attachments: [oldImg],
          text: "Reply 1",
        },
      ] as const;

      const materialized = yield* materializeContextImages(
        services,
        {
          currentText: "Current question",
          currentAttachments: [currentImg],
          recent,
        },
        { maxTotalBytes: 120, maxRecentTurns: 2 },
      );

      expect(materialized.inputImages.map((img) => img.name)).toEqual(["current.png"]);
      expect(materialized.recent[0]?.images?.map((img) => img.name)).toEqual(["recent1.png"]);
      expect(materialized.recent[1]?.images).toBeUndefined();
      expect(materialized.recent[1]?.input).toContain("[Attached image: recent2-over-budget.png]");
      expect(materialized.recent[2]?.images).toBeUndefined();
      expect(materialized.recent[2]?.input).toContain("[Attached image: older-turn.png]");

      const compiled = compileSilanContext({
        input: materialized.input,
        inputImages: materialized.inputImages,
        materials: [],
        tools: [],
        checkpoint: undefined,
        recent: materialized.recent,
        exchange: [],
      });
      assert.ok(compiled);
      const userMessages = compiled.messages.filter((message) => message.role === "user");
      expect(userMessages.map((message) => message.images?.length ?? 0)).toEqual([0, 0, 1, 1]);

      // Compaction summary never includes base64 data URLs, only text placeholders.
      const summaryPlan = planSilanSummary(undefined, [recent[2]]);
      assert.ok(summaryPlan);
      const summaryBody = JSON.stringify(summaryPlan.messages);
      expect(summaryBody).toContain("[Attached image: older-turn.png]");
      expect(summaryBody).not.toContain("data:image/");
    }).pipe(Effect.provide(platform));
  },
);

it.effect(
  "routes claim and release through SilanExecutionPort and rejects when unavailable",
  () => {
    const released: string[] = [];
    const claimedCalls: Array<{ readonly threadId: string; readonly count: number }> = [];
    const base = ServerConfig.layerTest(process.cwd(), { prefix: "silan-attach-port-" }).pipe(
      Layer.provideMerge(NodeServices.layer),
    );
    const pending: ChatAttachment = {
      type: "image",
      id: ChatAttachmentId.make(createPendingAttachmentId()),
      name: "clip.png",
      mimeType: "image/png",
      sizeBytes: 12,
    };
    const conversationId = SilanConversationId.make("conv-port-1");

    const withPort = (attachmentsAvailable: boolean) =>
      Layer.mergeAll(
        base,
        Layer.mock(SilanExecutionPort)({
          available: {
            providerAdapters: false,
            providerRegistry: false,
            attachments: attachmentsAvailable,
            projects: false,
            gitWorktrees: false,
            gitWorkflow: false,
            threadLaunch: false,
            orchestration: false,
          },
          claimAttachments: (input) => {
            claimedCalls.push({ threadId: input.threadId, count: input.attachments.length });
            return Effect.succeed({
              attachments: input.attachments,
              claimedPaths: ["/claimed/clip.png"],
            });
          },
          releaseAttachments: (paths) =>
            Effect.sync(() => {
              released.push(...paths);
            }),
        }),
      );

    return Effect.gen(function* () {
      const unavailableError = yield* Effect.gen(function* () {
        const services = yield* captureSilanAttachmentServices;
        return yield* Effect.flip(
          claimConversationAttachments(services, conversationId, [pending]),
        );
      }).pipe(Effect.provide(withPort(false)));
      assert.equal(unavailableError._tag, "SilanValidationError");
      assert.equal(unavailableError.reason, "invalidAttachments");

      yield* Effect.gen(function* () {
        const services = yield* captureSilanAttachmentServices;
        const result = yield* claimConversationAttachments(services, conversationId, [pending]);
        expect(claimedCalls).toEqual([{ threadId: "silan-conv-port-1", count: 1 }]);
        expect(result.claimedPaths).toEqual(["/claimed/clip.png"]);
        yield* releaseConversationAttachments(services, result.claimedPaths);
        expect(released).toEqual(["/claimed/clip.png"]);
      }).pipe(Effect.provide(withPort(true)));
    });
  },
);
