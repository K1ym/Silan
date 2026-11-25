import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, expect, it } from "@effect/vitest";
import {
  AuthSessionId,
  AuthStandardClientScopes,
  CommandId,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  type Project,
} from "@t3tools/contracts";
import {
  SilanConversationId,
  SilanRevision,
  SilanSpaceId,
  SilanWorkObjectId,
} from "@t3tools/contracts/silan/domain";
import {
  SilanModelError,
  type SilanModelRequest,
  type SilanModelStreamEvent,
} from "@t3tools/contracts/silan/protocol";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import type { AuthenticatedSession } from "../../auth/EnvironmentAuth.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as AuthSessions from "../../persistence/AuthSessions.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import {
  ProjectConflictError,
  ProjectNotFoundError,
  ProjectService,
} from "../../project/ProjectService.ts";
import * as Silan from "../layer.ts";
import { SilanModelDriver } from "../model/SilanModelDriver.ts";
import { SilanRuntime } from "../runtime/SilanRuntime.ts";
import * as SilanService from "../runtime/SilanService.ts";
import { SilanSpaces } from "./SilanSpaces.ts";

const environmentId = EnvironmentId.make("silan-space-env");
const owner: AuthenticatedSession = {
  sessionId: AuthSessionId.make("space-owner-session"),
  subject: "one-time-token",
  method: "bearer-access-token",
  scopes: AuthStandardClientScopes,
};

const identityLayer = Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
  getEnvironmentId: Effect.succeed(environmentId),
});

const unconfiguredModelLayer = Layer.succeed(SilanModelDriver, {
  binding: Effect.fail(new SilanModelError({ reason: "unconfigured" })),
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

function makeProjectRecord(
  id: ProjectId,
  title: string,
  workspaceRoot: string,
  now: DateTime.Utc,
): Project {
  const iso = DateTime.formatIso(now);
  return {
    id,
    title,
    workspaceRoot,
    repositoryIdentity: null,
    faviconPath: null,
    defaultModelSelection: null,
    defaultThreadEnvMode: "local",
    autoPull: false,
    projectIcon: null,
    scripts: [],
    pinnedAt: null,
    archivedAt: null,
    createdAt: iso,
    updatedAt: iso,
    deletedAt: null,
  };
}

function makeStatefulProjectServiceLayer(
  initial: ReadonlyArray<{ id: string; title: string; workspaceRoot: string }>,
) {
  return Layer.effect(
    ProjectService,
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const store = new Map<ProjectId, Project>(
        initial.map((entry) => {
          const id = ProjectId.make(entry.id);
          return [id, makeProjectRecord(id, entry.title, entry.workspaceRoot, now)] as const;
        }),
      );

      const normalizeRoot = (root: string) => root.trim().replace(/\/+$/u, "");

      return ProjectService.of({
        create: (input) =>
          Effect.gen(function* () {
            const normalized = normalizeRoot(input.workspaceRoot);
            const conflict = [...store.values()].find(
              (project) => project.deletedAt === null && project.workspaceRoot === normalized,
            );
            if (conflict && conflict.id !== input.projectId) {
              return yield* new ProjectConflictError({
                projectId: input.projectId,
                workspaceRoot: normalized,
                conflictingProjectId: conflict.id,
              });
            }
            const createdAt = yield* DateTime.now;
            const record = makeProjectRecord(input.projectId, input.title, normalized, createdAt);
            store.set(record.id, record);
            return record;
          }),
        bootstrap: (input) =>
          Effect.gen(function* () {
            const normalized = normalizeRoot(input.workspaceRoot);
            const existing = [...store.values()].find(
              (project) => project.deletedAt === null && project.workspaceRoot === normalized,
            );
            if (existing) return { project: existing, created: false };
            const createdAt = yield* DateTime.now;
            const record = makeProjectRecord(input.projectId, input.title, normalized, createdAt);
            store.set(record.id, record);
            return { project: record, created: true };
          }),
        update: (input) =>
          Effect.gen(function* () {
            const current = store.get(input.projectId);
            if (!current || current.deletedAt !== null) {
              return yield* new ProjectNotFoundError({ projectId: input.projectId });
            }
            const updatedAt = DateTime.formatIso(yield* DateTime.now);
            const next: Project = {
              ...current,
              ...(input.title === undefined ? {} : { title: input.title }),
              ...(input.workspaceRoot === undefined
                ? {}
                : { workspaceRoot: normalizeRoot(input.workspaceRoot) }),
              updatedAt,
            };
            store.set(next.id, next);
            return next;
          }),
        delete: (input) =>
          Effect.gen(function* () {
            const current = store.get(input.projectId);
            if (!current) return yield* new ProjectNotFoundError({ projectId: input.projectId });
            const deletedAt = DateTime.formatIso(yield* DateTime.now);
            const deleted: Project = { ...current, deletedAt, updatedAt: deletedAt };
            store.set(deleted.id, deleted);
            return deleted;
          }),
        getById: (projectId, options) =>
          Effect.sync(() => {
            const found = store.get(projectId);
            if (!found) return Option.none();
            if (!options?.includeDeleted && found.deletedAt !== null) return Option.none();
            return Option.some(found);
          }),
        getByWorkspaceRoot: (workspaceRoot, options) =>
          Effect.sync(() => {
            const normalized = normalizeRoot(workspaceRoot);
            const found = [...store.values()].find(
              (project) =>
                project.workspaceRoot === normalized &&
                (options?.includeDeleted === true || project.deletedAt === null),
            );
            return Option.fromUndefinedOr(found);
          }),
        workspaceScanDirectory: (cwd) => Effect.succeed(cwd),
        snapshot: Effect.gen(function* () {
          return {
            projects: [...store.values()],
            updatedAt: DateTime.formatIso(yield* DateTime.now),
          };
        }),
        listPage: ({ cursor, limit }) =>
          Effect.sync(() => {
            const active = [...store.values()].filter((project) => project.deletedAt === null);
            return {
              projects: active.slice(cursor, cursor + limit),
              nextCursor: cursor + limit < active.length ? cursor + limit : null,
            };
          }),
        getShell: () => Effect.succeedNone,
        listShells: () => Effect.succeed([]),
      });
    }),
  );
}

const makeTestLayer = (
  projectsLayer = makeStatefulProjectServiceLayer([]),
  modelLayer: Layer.Layer<SilanModelDriver> = unconfiguredModelLayer,
) =>
  Silan.layerServices.pipe(
    Layer.provideMerge(projectsLayer),
    Layer.provide(modelLayer),
    Layer.provide(Layer.merge(identityLayer, NodeCrypto.layer)),
    Layer.provide(SqlitePersistence.layerMemory),
  );

it.effect(
  "manages Space 5-state lifecycle, direct creation without conversation, candidate confirm + atomic conversation binding, and FTS5 recall",
  () =>
    Effect.gen(function* () {
      const silan = yield* SilanService.SilanService;
      const spaces = yield* SilanSpaces;
      yield* registerOwner;

      // 1. Direct sidebar creation requires no conversation or message.
      const directInput = {
        commandId: CommandId.make("space-direct-1"),
        change: {
          action: "create" as const,
          spaceId: SilanSpaceId.make("space-hardware"),
          title: "桌面硬件原型",
          goal: "打磨旋钮固件与外壳公差",
          nextStep: "核对编码器采样率",
        },
      };
      const direct = yield* silan.mutateSpace(owner, directInput);
      expect(direct.space.status).toBe("active");
      expect(direct.space.adopted).toBe(true);
      expect(direct.space.origin).toBe("userStated");
      expect(direct.space.originConversationId).toBeNull();
      expect(direct.space.source).toBeNull();
      expect(direct.mounts).toEqual([]);

      // Idempotent command replay + conflicting payload check.
      assert.deepStrictEqual(yield* silan.mutateSpace(owner, directInput), direct);
      const conflict = yield* silan
        .mutateSpace(owner, {
          ...directInput,
          change: { ...directInput.change, goal: "篡改目标" },
        })
        .pipe(Effect.flip);
      expect(conflict._tag).toBe("SilanCommandConflictError");

      // 2. Standalone chat -> candidate「开个空间？」proposal -> confirm atomically binds chat.
      const chat = yield* silan.createConversation(owner, {
        commandId: CommandId.make("conv-standalone-1"),
        conversationId: SilanConversationId.make("conv-standalone-1"),
        title: "聊聊墨水屏方案",
        initialMessage: { content: "我们把墨水屏驱动和刷新帧率系统梳理一下吧" },
      });
      expect(chat.conversation.spaceId).toBeNull();
      assert.ok(chat.message);

      const candidate = yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("space-candidate-1"),
        conversationId: chat.conversation.id,
        change: {
          action: "create",
          origin: "silanInferred",
          title: "墨水屏刷新优化",
          goal: "把局部刷新残影压到肉眼不可见",
          sourceMessageId: chat.message.id,
        },
      });
      expect(candidate.space.status).toBe("candidate");
      expect(candidate.space.adopted).toBe(false);
      expect(candidate.space.originConversationId).toBe(chat.conversation.id);
      expect(candidate.space.source).not.toBeNull();

      const ownerScope = {
        environmentId,
        ownerScope: chat.conversation.ownerScope,
        conversationId: chat.conversation.id,
      };
      // Unadopted candidate never enters active recall.
      expect(yield* spaces.isActive(ownerScope, candidate.space.id)).toBe(false);
      expect((yield* spaces.forContext(ownerScope, "墨水屏")).map((entry) => entry.id)).toEqual([]);

      const beforeConfirmPos = yield* silan
        .listConversations(owner, {})
        .pipe(Effect.map((res) => res.sequence));

      const confirmed = yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("space-confirm-1"),
        change: {
          action: "confirm",
          spaceId: candidate.space.id,
          expectedRevision: candidate.space.revision,
        },
      });
      expect(confirmed.space.status).toBe("active");
      expect(confirmed.space.adopted).toBe(true);
      expect(confirmed.boundConversation?.id).toBe(chat.conversation.id);
      expect(confirmed.boundConversation?.spaceId).toBe(confirmed.space.id);

      // Verify stream replay buffer preserves strict 1-sequence-per-event monotonicity.
      const streamEvents = yield* silan
        .subscribe(owner, { afterSequence: beforeConfirmPos, includeSpaces: true })
        .pipe(Stream.take(3), Stream.runCollect);
      expect(streamEvents.map((ev) => ev.type)).toEqual([
        "snapshot",
        "conversationUpdated",
        "spacesChanged",
      ]);
      expect(streamEvents[0]).toMatchObject({ type: "snapshot", reset: false });

      const reloadedChat = yield* silan.getConversation(owner, {
        conversationId: chat.conversation.id,
      });
      expect(reloadedChat.conversation.spaceId).toBe(confirmed.space.id);

      // 3. Revise progressSummary / blocker / nextStep + FTS5 recall + lifecycle transitions.
      const revised = yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("space-revise-1"),
        change: {
          action: "revise",
          spaceId: confirmed.space.id,
          expectedRevision: confirmed.space.revision,
          progressSummary: "已完成 LUT 波形初版测定",
          blocker: "低温下驱动电压偏低",
          nextStep: "补测 5°C 波形表",
        },
      });
      expect(revised.space.progressSummary).toBe("已完成 LUT 波形初版测定");
      expect(revised.space.blocker).toBe("低温下驱动电压偏低");

      const recalled = yield* spaces.forContext(
        { ...ownerScope, conversationId: SilanConversationId.make("unrelated-conv") },
        "波形",
      );
      expect(recalled.map((entry) => entry.id)).toContain(confirmed.space.id);

      const paused = yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("space-pause-1"),
        change: {
          action: "pause",
          spaceId: revised.space.id,
          expectedRevision: revised.space.revision,
        },
      });
      expect(paused.space.status).toBe("paused");
      expect(yield* spaces.isActive(ownerScope, paused.space.id)).toBe(false);

      const completed = yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("space-complete-1"),
        change: {
          action: "complete",
          spaceId: paused.space.id,
          expectedRevision: paused.space.revision,
        },
      });
      expect(completed.space.status).toBe("completed");

      const reopened = yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("space-reopen-1"),
        change: {
          action: "reopen",
          spaceId: completed.space.id,
          expectedRevision: completed.space.revision,
        },
      });
      expect(reopened.space.status).toBe("active");

      // Abandoned unadopted candidate cannot be reopened to bypass confirm.
      const candidate2 = yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("space-candidate-2"),
        conversationId: chat.conversation.id,
        change: {
          action: "create",
          origin: "silanInferred",
          title: "未采纳候选",
          goal: "测试不可绕过确认",
          sourceMessageId: chat.message.id,
        },
      });
      const dismissed = yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("space-dismiss-2"),
        change: {
          action: "abandon",
          spaceId: candidate2.space.id,
          expectedRevision: candidate2.space.revision,
        },
      });
      const illegalReopen = yield* silan
        .mutateSpace(owner, {
          commandId: CommandId.make("space-illegal-reopen-2"),
          change: {
            action: "reopen",
            spaceId: dismissed.space.id,
            expectedRevision: dismissed.space.revision,
          },
        })
        .pipe(Effect.flip);
      expect(illegalReopen).toMatchObject({ _tag: "SilanSpaceError", reason: "invalidChange" });
    }).pipe(Effect.provide(makeTestLayer())),
);

it.effect(
  "supports many-to-many ProjectService mounts, filters silan-work:* fallback project, reuses conflicting workspace roots, and returns missing when T3 project is deleted",
  () =>
    Effect.gen(function* () {
      const silan = yield* SilanService.SilanService;
      const projects = yield* ProjectService;
      yield* registerOwner;

      const spaceA = (yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("mount-space-a"),
        change: { action: "create", title: "空间 A", goal: "管理全栈版本" },
      })).space;
      const spaceB = (yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("mount-space-b"),
        change: { action: "create", title: "空间 B", goal: "专项性能优化" },
      })).space;

      // 1. listMountableProjects filters out silan-work:<envId> fallback sandbox project.
      const initialCandidates = yield* silan.listMountableProjects(owner, {});
      expect(initialCandidates.projects.map((p) => p.projectId)).toEqual(["proj-web", "proj-api"]);

      // Explicit attempt to mount silan-work:<envId> is rejected.
      const reservedErr = yield* silan
        .mutateSpaceMount(owner, {
          commandId: CommandId.make("mount-reserved"),
          change: {
            action: "attachProject",
            spaceId: spaceA.id,
            projectId: ProjectId.make(`silan-work:${environmentId}`),
          },
        })
        .pipe(Effect.flip);
      expect(reservedErr).toMatchObject({ _tag: "SilanSpaceError", reason: "reservedProject" });

      // 2. Many-to-many: proj-web mounted into BOTH Space A and Space B; proj-api also mounted into Space A.
      const mountWebA = yield* silan.mutateSpaceMount(owner, {
        commandId: CommandId.make("mount-web-a"),
        change: {
          action: "attachProject",
          spaceId: spaceA.id,
          projectId: ProjectId.make("proj-web"),
          label: "前端",
        },
      });
      expect(mountWebA.mount?.isDefault).toBe(true);
      expect(mountWebA.mount?.status).toBe("ready");
      expect(mountWebA.mount?.missing).toBe(false);
      expect(mountWebA.mount?.workspaceRoot).toBe("/workspace/web");

      const mountApiA = yield* silan.mutateSpaceMount(owner, {
        commandId: CommandId.make("mount-api-a"),
        change: {
          action: "attachProject",
          spaceId: spaceA.id,
          projectId: ProjectId.make("proj-api"),
          label: "后端",
          isDefault: true,
        },
      });
      expect(mountApiA.mounts).toHaveLength(2);
      expect(mountApiA.mounts.find((m) => m.projectId === "proj-web")?.isDefault).toBe(false);
      expect(mountApiA.mounts.find((m) => m.projectId === "proj-api")?.isDefault).toBe(true);

      const mountWebB = yield* silan.mutateSpaceMount(owner, {
        commandId: CommandId.make("mount-web-b"),
        change: {
          action: "attachProject",
          spaceId: spaceB.id,
          projectId: ProjectId.make("proj-web"),
          label: "共享前端仓",
        },
      });
      expect(mountWebB.mount?.projectId).toBe("proj-web");

      // Duplicate (space, kind, projectId) in the same space is rejected.
      const dupErr = yield* silan
        .mutateSpaceMount(owner, {
          commandId: CommandId.make("mount-web-a-dup"),
          change: {
            action: "attachProject",
            spaceId: spaceA.id,
            projectId: ProjectId.make("proj-web"),
          },
        })
        .pipe(Effect.flip);
      expect(dupErr).toMatchObject({ _tag: "SilanSpaceError", reason: "mountExists" });

      // 3. createAndAttachProject creates a new T3 project or reuses conflicting workspaceRoot.
      const createdAndMounted = yield* silan.mutateSpaceMount(owner, {
        commandId: CommandId.make("mount-create-docs"),
        change: {
          action: "createAndAttachProject",
          spaceId: spaceB.id,
          workspaceRoot: "/workspace/docs/",
          title: "Docs Repo",
          label: "文档",
        },
      });
      expect(createdAndMounted.mount?.repoTitle).toBe("Docs Repo");
      expect(createdAndMounted.mount?.workspaceRoot).toBe("/workspace/docs");

      const reusedConflict = yield* silan.mutateSpaceMount(owner, {
        commandId: CommandId.make("mount-reuse-api-b"),
        change: {
          action: "createAndAttachProject",
          spaceId: spaceB.id,
          workspaceRoot: "/workspace/api",
          label: "复用后端",
        },
      });
      expect(reusedConflict.mount?.projectId).toBe("proj-api");

      const candidatesAfter = yield* silan.listMountableProjects(owner, {});
      expect(
        new Set(candidatesAfter.projects.find((p) => p.projectId === "proj-web")?.mountedSpaceIds),
      ).toEqual(new Set([spaceA.id, spaceB.id]));

      // 4. Underlying T3 project deleted -> Space stays healthy and mount surfaces missing: true.
      yield* projects.delete({
        commandId: CommandId.make("del-proj-api"),
        projectId: ProjectId.make("proj-api"),
        force: true,
      });

      const spaceADetail = yield* silan.getSpace(owner, { spaceId: spaceA.id });
      const apiMountInA = spaceADetail.mounts.find((m) => m.projectId === "proj-api");
      const webMountInA = spaceADetail.mounts.find((m) => m.projectId === "proj-web");
      expect(apiMountInA).toMatchObject({
        projectId: "proj-api",
        label: "后端",
        status: "missing",
        missing: true,
        repoTitle: null,
        workspaceRoot: null,
      });
      expect(webMountInA).toMatchObject({
        projectId: "proj-web",
        status: "ready",
        missing: false,
        repoTitle: "Web App",
        workspaceRoot: "/workspace/web",
      });

      const listedSpaces = yield* silan.listSpaces(owner, {});
      const listedB = listedSpaces.entries.find((s) => s.id === spaceB.id);
      expect(listedB?.mounts.find((m) => m.projectId === "proj-api")?.missing).toBe(true);

      // Detaching the missing default mount cleanly removes it and promotes remaining mount to default.
      const detached = yield* silan.mutateSpaceMount(owner, {
        commandId: CommandId.make("detach-missing-api"),
        change: {
          action: "detachMount",
          spaceId: spaceA.id,
          mountId: apiMountInA!.id,
          expectedRevision: apiMountInA!.revision,
        },
      });
      expect(detached.mount).toBeNull();
      expect(detached.mounts).toHaveLength(1);
      expect(detached.mounts[0]?.projectId).toBe("proj-web");
      expect(detached.mounts[0]?.isDefault).toBe(true);
    }).pipe(
      Effect.provide(
        makeTestLayer(
          makeStatefulProjectServiceLayer([
            { id: "proj-web", title: "Web App", workspaceRoot: "/workspace/web" },
            { id: "proj-api", title: "API Server", workspaceRoot: "/workspace/api" },
            {
              id: `silan-work:${environmentId}`,
              title: "Silan Delegated Work",
              workspaceRoot: "/tmp/silan/work",
            },
          ]),
        ),
      ),
    ),
);

it.effect(
  "isolates conversations and notes across spaces, inherits parent spaceId on subpages, and blocks unpinned cross-space run note access",
  () => {
    let nextTool:
      | { readonly name: string; readonly arguments: Record<string, unknown> }
      | undefined;
    const toolOutputs: Array<string> = [];

    const scriptedModelLayer = Layer.succeed(SilanModelDriver, {
      binding: Effect.succeed({
        selection: { instanceId: "openai" as never, model: "gpt-test" },
        stream: (request: SilanModelRequest) => {
          const lastTool = [...request.messages].reverse().find((msg) => msg.role === "tool");
          if (lastTool && lastTool.role === "tool") {
            toolOutputs.push(lastTool.content);
            return Stream.fromIterable<SilanModelStreamEvent>([
              { type: "responseStarted", model: "gpt-test" },
              { type: "textDelta", text: "Done." },
              { type: "completed", finishReason: "stop" },
            ]);
          }
          if (nextTool) {
            const call = nextTool;
            nextTool = undefined;
            return Stream.fromIterable<SilanModelStreamEvent>([
              { type: "responseStarted", model: "gpt-test" },
              {
                type: "toolCallCompleted",
                index: 0,
                toolCallId: "call-1",
                toolName: call.name,
                arguments: call.arguments as never,
              },
              { type: "completed", finishReason: "tool_calls" },
            ]);
          }
          return Stream.fromIterable<SilanModelStreamEvent>([
            { type: "responseStarted", model: "gpt-test" },
            { type: "textDelta", text: "OK" },
            { type: "completed", finishReason: "stop" },
          ]);
        },
      }),
    });

    return Effect.gen(function* () {
      const silan = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      yield* registerOwner;

      const spaceA = (yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("iso-space-a"),
        change: { action: "create", title: "空间 Alpha", goal: "研发 Alpha" },
      })).space;
      const spaceB = (yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("iso-space-b"),
        change: { action: "create", title: "空间 Beta", goal: "研发 Beta" },
      })).space;

      // 1. Conversation spaceId creation, filtering, fork inheritance, and move.
      const convFree = yield* silan.createConversation(owner, {
        commandId: CommandId.make("conv-free"),
        title: "闲聊话题",
        initialMessage: { content: "随便聊聊" },
      });
      const convA = yield* silan.createConversation(owner, {
        commandId: CommandId.make("conv-a"),
        spaceId: spaceA.id,
        title: "Alpha 话题",
        initialMessage: { content: "记录 Alpha 架构方案" },
      });
      const convB = yield* silan.createConversation(owner, {
        commandId: CommandId.make("conv-b"),
        spaceId: spaceB.id,
        title: "Beta 话题",
      });

      expect(convFree.conversation.spaceId).toBeNull();
      expect(convA.conversation.spaceId).toBe(spaceA.id);
      expect(convB.conversation.spaceId).toBe(spaceB.id);

      assert.ok(convA.message);
      const forkedA = yield* silan.forkConversation(owner, {
        commandId: CommandId.make("fork-conv-a"),
        conversationId: convA.conversation.id,
        messageId: convA.message.id,
      });
      expect(forkedA.conversation.spaceId).toBe(spaceA.id);

      expect(
        (yield* silan.listConversations(owner, { spaceId: null })).conversations.map((c) => c.id),
      ).toEqual([convFree.conversation.id]);
      expect(
        new Set(
          (yield* silan.listConversations(owner, { spaceId: spaceA.id })).conversations.map(
            (c) => c.id,
          ),
        ),
      ).toEqual(new Set([forkedA.conversation.id, convA.conversation.id]));
      expect(
        (yield* silan.listConversations(owner, { spaceId: spaceB.id })).conversations.map(
          (c) => c.id,
        ),
      ).toEqual([convB.conversation.id]);

      const movedFree = yield* silan.setConversationSpace(owner, {
        commandId: CommandId.make("move-free-to-b"),
        conversationId: convFree.conversation.id,
        expectedRevision: convFree.conversation.revision,
        spaceId: spaceB.id,
      });
      expect(movedFree.conversation.spaceId).toBe(spaceB.id);
      const movedBack = yield* silan.setConversationSpace(owner, {
        commandId: CommandId.make("move-free-back"),
        conversationId: convFree.conversation.id,
        expectedRevision: movedFree.conversation.revision,
        spaceId: null,
      });
      expect(movedBack.conversation.spaceId).toBeNull();

      // 2. Note spaceId isolation + subpage inheritance + subtree propagation.
      const noteARootId = SilanWorkObjectId.make("note_a_root");
      const noteAChildId = SilanWorkObjectId.make("note_a_child");
      const noteBRootId = SilanWorkObjectId.make("note_b_root");
      const noteGlobalId = SilanWorkObjectId.make("note_global_root");

      yield* silan.mutateNotes(owner, {
        commandId: CommandId.make("notes-seed"),
        mutations: [
          { action: "create", objectId: noteARootId, spaceId: spaceA.id, title: "共享规范" },
          {
            action: "create",
            objectId: noteBRootId,
            spaceId: spaceB.id,
            title: "共享规范",
          },
          { action: "create", objectId: noteGlobalId, spaceId: null, title: "共享规范" },
        ],
      });

      // Creating a child page under noteARootId without specifying spaceId inherits spaceA.id.
      yield* silan.mutateNotes(owner, {
        commandId: CommandId.make("note-a-child-create"),
        mutations: [
          {
            action: "create",
            objectId: noteAChildId,
            title: "Alpha 子页面",
            fields: { parent_id: noteARootId },
          },
        ],
      });
      const childPage = yield* silan.getNote(owner, { objectId: noteAChildId });
      expect(childPage.page.spaceId).toBe(spaceA.id);

      // Explicitly passing a conflicting spaceId for a subpage is rejected.
      const mismatchSubpage = yield* silan
        .mutateNotes(owner, {
          commandId: CommandId.make("note-mismatch-subpage"),
          mutations: [
            {
              action: "create",
              objectId: SilanWorkObjectId.make("note_bad_child"),
              spaceId: spaceB.id,
              title: "越界子页",
              fields: { parent_id: noteARootId },
            },
          ],
        })
        .pipe(Effect.flip);
      expect(mismatchSubpage).toMatchObject({ _tag: "SilanNoteError", reason: "invalidChange" });

      // Strict per-space listing & findNotePages isolation (all 3 have identical title "共享规范"!).
      expect(
        new Set((yield* silan.listNotes(owner, { spaceId: spaceA.id })).pages.map((p) => p.id)),
      ).toEqual(new Set([noteAChildId, noteARootId]));
      expect(
        (yield* silan.listNotes(owner, { spaceId: spaceB.id })).pages.map((p) => p.id),
      ).toEqual([noteBRootId]);
      expect((yield* silan.listNotes(owner, { spaceId: null })).pages.map((p) => p.id)).toEqual([
        noteGlobalId,
      ]);

      expect(
        (yield* silan.findNotePages(owner, { spaceId: spaceA.id, query: "共享规范" })).pages.map(
          (p) => p.objectId,
        ),
      ).toEqual([noteARootId]);
      expect(
        (yield* silan.findNotePages(owner, { spaceId: spaceB.id, query: "共享规范" })).pages.map(
          (p) => p.objectId,
        ),
      ).toEqual([noteBRootId]);

      // 3. Run-level isolation: findNotes & createNote in Space A stay strictly inside Space A;
      //    cross-space appendToNote targeting Space B's note is denied.
      nextTool = { name: "findNotes", arguments: { query: "共享规范" } };
      const turn1 = yield* silan.appendUserMessage(owner, {
        commandId: CommandId.make("run-find-a"),
        conversationId: convA.conversation.id,
        expectedRevision: convA.conversation.revision,
        content: "帮我查一下共享规范",
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");
      const findPayloadA = JSON.parse(toolOutputs.at(-1) ?? "{}") as {
        pages?: Array<{ objectId: string }>;
      };
      expect(findPayloadA.pages?.map((p) => p.objectId)).toEqual([noteARootId]);

      // Run in standalone conversation only sees standalone notes (spaceId === null).
      nextTool = { name: "findNotes", arguments: { query: "共享规范" } };
      yield* silan.appendUserMessage(owner, {
        commandId: CommandId.make("run-find-free"),
        conversationId: convFree.conversation.id,
        expectedRevision: movedBack.conversation.revision,
        content: "查一下随手写的共享规范",
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");
      const findPayloadFree = JSON.parse(toolOutputs.at(-1) ?? "{}") as {
        pages?: Array<{ objectId: string }>;
      };
      expect(findPayloadFree.pages?.map((p) => p.objectId)).toEqual([noteGlobalId]);

      // Run createNote inside Space A automatically stamps spaceId = spaceA.id.
      nextTool = {
        name: "createNote",
        arguments: { title: "Alpha 运行沉淀" },
      };
      const turn2 = yield* silan.appendUserMessage(owner, {
        commandId: CommandId.make("run-create-note-a"),
        conversationId: convA.conversation.id,
        expectedRevision: turn1.conversation.revision,
        content: "新建一篇 Alpha 运行沉淀笔记",
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");
      const createdInA = (yield* silan.listNotes(owner, { spaceId: spaceA.id })).pages.find(
        (p) => p.title === "Alpha 运行沉淀",
      );
      expect(createdInA?.spaceId).toBe(spaceA.id);
      expect(
        (yield* silan.listNotes(owner, { spaceId: spaceB.id })).pages.some(
          (p) => p.title === "Alpha 运行沉淀",
        ),
      ).toBe(false);

      // Run in Space A attempting appendToNote on Space B's noteBRootId is denied.
      nextTool = {
        name: "appendToNote",
        arguments: {
          objectId: noteBRootId,
          expectedRevision: SilanRevision.make(1),
          markdown: "试图跨空间写入",
        },
      };
      yield* silan.appendUserMessage(owner, {
        commandId: CommandId.make("run-cross-space-append"),
        conversationId: convA.conversation.id,
        expectedRevision: turn2.conversation.revision,
        content: "往共享规范里补一句",
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");
      const crossSpaceResult = JSON.parse(toolOutputs.at(-1) ?? "{}") as { error?: string };
      expect(crossSpaceResult.error).toBeDefined();
      const untouchedB = yield* silan.getNote(owner, { objectId: noteBRootId });
      expect(untouchedB.page.revision).toBe(1);

      // Moving noteARootId into Space B propagates spaceB.id to its child page noteAChildId!
      const currentARoot = yield* silan.getNote(owner, { objectId: noteARootId });
      yield* silan.mutateNotes(owner, {
        commandId: CommandId.make("move-tree-to-b"),
        mutations: [
          {
            action: "edit",
            objectId: noteARootId,
            expectedRevision: currentARoot.page.revision,
            spaceId: spaceB.id,
          },
        ],
      });
      expect((yield* silan.getNote(owner, { objectId: noteARootId })).page.spaceId).toBe(spaceB.id);
      expect((yield* silan.getNote(owner, { objectId: noteAChildId })).page.spaceId).toBe(
        spaceB.id,
      );
    }).pipe(Effect.provide(makeTestLayer(undefined, scriptedModelLayer)));
  },
);

it.effect(
  "injects currentSpace and mounts into SilanContext and handles proposeWork 0 / 1 / multiple mount selection",
  () => {
    let nextTool:
      | { readonly name: string; readonly arguments: Record<string, unknown> }
      | undefined;
    const toolOutputs: Array<string> = [];
    const seenContexts: Array<Record<string, unknown>> = [];

    const scriptedModelLayer = Layer.succeed(SilanModelDriver, {
      binding: Effect.succeed({
        selection: { instanceId: "openai" as never, model: "gpt-test" },
        stream: (request: SilanModelRequest) => {
          const dynamicMsg = request.messages.find(
            (msg, index) => index > 0 && msg.role === "system",
          );
          if (dynamicMsg && typeof dynamicMsg.content === "string") {
            try {
              seenContexts.push(JSON.parse(dynamicMsg.content) as Record<string, unknown>);
            } catch {
              // ignore non-json system messages
            }
          }
          const lastTool = [...request.messages].reverse().find((msg) => msg.role === "tool");
          if (lastTool && lastTool.role === "tool") {
            toolOutputs.push(lastTool.content);
            return Stream.fromIterable<SilanModelStreamEvent>([
              { type: "responseStarted", model: "gpt-test" },
              { type: "textDelta", text: "Done." },
              { type: "completed", finishReason: "stop" },
            ]);
          }
          if (nextTool) {
            const call = nextTool;
            nextTool = undefined;
            return Stream.fromIterable<SilanModelStreamEvent>([
              { type: "responseStarted", model: "gpt-test" },
              {
                type: "toolCallCompleted",
                index: 0,
                toolCallId: "call-work",
                toolName: call.name,
                arguments: call.arguments as never,
              },
              { type: "completed", finishReason: "tool_calls" },
            ]);
          }
          return Stream.fromIterable<SilanModelStreamEvent>([
            { type: "responseStarted", model: "gpt-test" },
            { type: "textDelta", text: "OK" },
            { type: "completed", finishReason: "stop" },
          ]);
        },
      }),
    });

    const baseProposal = {
      title: "修复导出脚本",
      goal: "检查并更新导出逻辑",
      askUser: true,
      approvalReason: "需要用户确认改动",
      categories: ["read", "write"],
      budget: 1,
      expiresInMinutes: 30,
      acceptance: [
        {
          description: "README 存在",
          check: { kind: "fileExists", path: "README.md" },
        },
      ],
    };

    return Effect.gen(function* () {
      const silan = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      yield* registerOwner;

      const space = (yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("sel-space-1"),
        change: { action: "create", title: "空间选位", goal: "验证 0/1/多挂载选位" },
      })).space;
      const conv = yield* silan.createConversation(owner, {
        commandId: CommandId.make("sel-conv-1"),
        spaceId: space.id,
        title: "选位测试话题",
      });

      // Branch 1: 0 mounts -> structured mountRequired + mountableProjects; target="sandbox" still works.
      nextTool = { name: "proposeWork", arguments: baseProposal };
      const t1 = yield* silan.appendUserMessage(owner, {
        commandId: CommandId.make("sel-turn-0"),
        conversationId: conv.conversation.id,
        expectedRevision: conv.conversation.revision,
        content: "帮我改一下导出脚本",
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");
      expect(seenContexts.at(-1)?.currentSpace).toMatchObject({
        spaceId: space.id,
        title: "空间选位",
        mounts: [],
      });
      const zeroRes = JSON.parse(toolOutputs.at(-1) ?? "{}") as {
        error?: string;
        spaceId?: string;
        mountableProjects?: Array<{ projectId: string }>;
      };
      expect(zeroRes.error).toBe("mountRequired");
      expect(zeroRes.spaceId).toBe(space.id);
      expect(zeroRes.mountableProjects?.map((p) => p.projectId)).toEqual(["proj-web", "proj-api"]);

      // Pure research / 0-mount Space can explicitly pass target: "sandbox".
      nextTool = { name: "proposeWork", arguments: { ...baseProposal, target: "sandbox" } };
      const t1b = yield* silan.appendUserMessage(owner, {
        commandId: CommandId.make("sel-turn-0-sandbox"),
        conversationId: conv.conversation.id,
        expectedRevision: t1.conversation.revision,
        content: "在临时目录生成一份报告即可",
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");
      const sandboxRes = JSON.parse(toolOutputs.at(-1) ?? "{}") as {
        workId?: string;
        spaceId?: string;
        mountId?: string;
        projectId?: string;
      };
      expect(sandboxRes.workId).toBeDefined();
      expect(sandboxRes.spaceId).toBe(space.id);
      expect(sandboxRes.mountId).toBeUndefined();
      expect(sandboxRes.projectId).toBeUndefined();

      // Branch 2: 1 mount -> auto-selected without passing mountId.
      const mountWeb = (yield* silan.mutateSpaceMount(owner, {
        commandId: CommandId.make("sel-mount-web"),
        change: {
          action: "attachProject",
          spaceId: space.id,
          projectId: ProjectId.make("proj-web"),
          label: "前端",
        },
      })).mount!;

      nextTool = { name: "proposeWork", arguments: baseProposal };
      const t2 = yield* silan.appendUserMessage(owner, {
        commandId: CommandId.make("sel-turn-1"),
        conversationId: conv.conversation.id,
        expectedRevision: t1b.conversation.revision,
        content: "现在挂好了，开始提议吧",
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");
      expect(seenContexts.at(-1)?.currentSpace).toMatchObject({
        spaceId: space.id,
        mounts: [
          expect.objectContaining({
            mountId: mountWeb.id,
            projectId: "proj-web",
            label: "前端",
            status: "ready",
          }),
        ],
      });
      const oneRes = JSON.parse(toolOutputs.at(-1) ?? "{}") as {
        workId?: string;
        spaceId?: string;
        mountId?: string;
        projectId?: string;
      };
      expect(oneRes).toMatchObject({
        spaceId: space.id,
        mountId: mountWeb.id,
        projectId: "proj-web",
      });

      // Branch 3: >=2 mounts -> omitted mountId returns ambiguousMount; explicit mountId succeeds.
      const mountApi = (yield* silan.mutateSpaceMount(owner, {
        commandId: CommandId.make("sel-mount-api"),
        change: {
          action: "attachProject",
          spaceId: space.id,
          projectId: ProjectId.make("proj-api"),
          label: "后端",
        },
      })).mount!;

      nextTool = { name: "proposeWork", arguments: baseProposal };
      const t3 = yield* silan.appendUserMessage(owner, {
        commandId: CommandId.make("sel-turn-multi-omit"),
        conversationId: conv.conversation.id,
        expectedRevision: t2.conversation.revision,
        content: "帮我改下接口",
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");
      const multiOmitRes = JSON.parse(toolOutputs.at(-1) ?? "{}") as {
        error?: string;
        mounts?: Array<{ mountId: string }>;
      };
      expect(multiOmitRes.error).toBe("ambiguousMount");
      expect(new Set(multiOmitRes.mounts?.map((m) => m.mountId))).toEqual(
        new Set([mountWeb.id, mountApi.id]),
      );

      nextTool = { name: "proposeWork", arguments: { ...baseProposal, mountId: mountApi.id } };
      yield* silan.appendUserMessage(owner, {
        commandId: CommandId.make("sel-turn-multi-explicit"),
        conversationId: conv.conversation.id,
        expectedRevision: t3.conversation.revision,
        content: "改后端那个仓库",
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");
      const multiPickRes = JSON.parse(toolOutputs.at(-1) ?? "{}") as {
        workId?: string;
        spaceId?: string;
        mountId?: string;
        projectId?: string;
      };
      expect(multiPickRes).toMatchObject({
        spaceId: space.id,
        mountId: mountApi.id,
        projectId: "proj-api",
      });
    }).pipe(
      Effect.provide(
        makeTestLayer(
          makeStatefulProjectServiceLayer([
            { id: "proj-web", title: "Web App", workspaceRoot: "/workspace/web" },
            { id: "proj-api", title: "API Server", workspaceRoot: "/workspace/api" },
          ]),
          scriptedModelLayer,
        ),
      ),
    );
  },
);

it.effect(
  "governs permanent and space-scoped temporary Bots by spaceId and rejects cross-space mounts and Bots",
  () => {
    let nextTool:
      | { readonly name: string; readonly arguments: Record<string, unknown> }
      | undefined;
    const toolOutputs: Array<string> = [];
    const seenAvailableBots: Array<Array<{ botId: string }>> = [];

    const scriptedModelLayer = Layer.succeed(SilanModelDriver, {
      binding: Effect.succeed({
        selection: { instanceId: "openai" as never, model: "gpt-test" },
        stream: (request: SilanModelRequest) => {
          const dynamicMsg = request.messages.find(
            (msg, index) => index > 0 && msg.role === "system",
          );
          if (dynamicMsg && typeof dynamicMsg.content === "string") {
            try {
              const parsed = JSON.parse(dynamicMsg.content) as {
                availableBots?: Array<{ botId: string }>;
              };
              seenAvailableBots.push(parsed.availableBots ?? []);
            } catch {
              // ignore
            }
          }
          const lastTool = [...request.messages].reverse().find((msg) => msg.role === "tool");
          if (lastTool && lastTool.role === "tool") {
            toolOutputs.push(lastTool.content);
            return Stream.fromIterable<SilanModelStreamEvent>([
              { type: "responseStarted", model: "gpt-test" },
              { type: "textDelta", text: "Done." },
              { type: "completed", finishReason: "stop" },
            ]);
          }
          if (nextTool) {
            const call = nextTool;
            nextTool = undefined;
            return Stream.fromIterable<SilanModelStreamEvent>([
              { type: "responseStarted", model: "gpt-test" },
              {
                type: "toolCallCompleted",
                index: 0,
                toolCallId: "call-cross",
                toolName: call.name,
                arguments: call.arguments as never,
              },
              { type: "completed", finishReason: "tool_calls" },
            ]);
          }
          return Stream.fromIterable<SilanModelStreamEvent>([
            { type: "responseStarted", model: "gpt-test" },
            { type: "textDelta", text: "OK" },
            { type: "completed", finishReason: "stop" },
          ]);
        },
      }),
    });

    const baseProposal = {
      title: "跨空间校验任务",
      goal: "验证越权拦截",
      askUser: true,
      approvalReason: "校验",
      categories: ["read", "write"],
      budget: 1,
      expiresInMinutes: 30,
      acceptance: [
        {
          description: "文件存在",
          check: { kind: "fileExists", path: "README.md" },
        },
      ],
    };

    return Effect.gen(function* () {
      const silan = yield* SilanService.SilanService;
      const runtime = yield* SilanRuntime;
      yield* registerOwner;

      const spaceA = (yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("xs-space-a"),
        change: { action: "create", title: "空间 A", goal: "前端空间" },
      })).space;
      const spaceB = (yield* silan.mutateSpace(owner, {
        commandId: CommandId.make("xs-space-b"),
        change: { action: "create", title: "空间 B", goal: "后端空间" },
      })).space;

      const mountA = (yield* silan.mutateSpaceMount(owner, {
        commandId: CommandId.make("xs-mount-a"),
        change: {
          action: "attachProject",
          spaceId: spaceA.id,
          projectId: ProjectId.make("proj-web"),
        },
      })).mount!;
      const mountB = (yield* silan.mutateSpaceMount(owner, {
        commandId: CommandId.make("xs-mount-b"),
        change: {
          action: "attachProject",
          spaceId: spaceB.id,
          projectId: ProjectId.make("proj-api"),
        },
      })).mount!;

      // Permanent Bot joins Space A + Space B; Space governance creates Space-scoped rules note.
      const permanentBot = yield* silan.mutateBot(owner, {
        commandId: CommandId.make("xs-bot-perm"),
        change: {
          action: "create",
          name: "常驻研发",
          summary: "负责多个空间的前后端研发",
          tenancy: "permanent",
          defaultRunner: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
          spaceMemberships: [{ spaceId: spaceA.id, role: "member" }],
        },
      });
      expect(permanentBot.bot.spaceId).toBeNull();
      expect(permanentBot.spaceMemberships?.map((m) => m.spaceId)).toEqual([spaceA.id]);

      const govB = yield* silan.setSpaceGovernance(owner, {
        commandId: CommandId.make("xs-gov-b"),
        spaceId: spaceB.id,
        lead: { kind: "bot", botId: permanentBot.bot.id },
        ensureRulesNote: true,
      });
      expect(govB.governance.lead).toEqual({ kind: "bot", botId: permanentBot.bot.id });
      assert.ok(govB.createdRulesNoteId);
      const rulesNote = yield* silan.getNote(owner, { objectId: govB.createdRulesNoteId });
      expect(rulesNote.page.spaceId).toBe(spaceB.id);

      // Space-exclusive temporary Bot bound to Space B cannot be added to Space A.
      const tempBotB = yield* silan.mutateBot(owner, {
        commandId: CommandId.make("xs-bot-temp-b"),
        change: {
          action: "create",
          name: "空间 B 临时帮手",
          summary: "只在空间 B 协助排查",
          tenancy: "temporary",
          spaceId: spaceB.id,
          defaultRunner: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
        },
      });
      expect(tempBotB.bot.spaceId).toBe(spaceB.id);
      expect(tempBotB.spaceMemberships?.map((m) => m.spaceId)).toEqual([spaceB.id]);

      const illegalJoin = yield* silan
        .setSpaceGovernance(owner, {
          commandId: CommandId.make("xs-temp-join-a"),
          spaceId: spaceA.id,
          memberships: [{ operation: "upsert", botId: tempBotB.bot.id, role: "member" }],
        })
        .pipe(Effect.flip);
      expect(illegalJoin).toMatchObject({ _tag: "SilanBotError", reason: "crossSpaceForbidden" });

      const roster = yield* silan.getBotRoster(owner, {});
      expect(
        roster.bots
          .find((b) => b.id === permanentBot.bot.id)
          ?.spaceMemberships?.map((m) => m.spaceId),
      ).toEqual([spaceA.id, spaceB.id].toSorted());
      expect(roster.spaceGovernance?.map((g) => g.spaceId)).toEqual(
        [spaceA.id, spaceB.id].toSorted(),
      );

      // Cross-space mount, unmounted project, and non-member temporary Bot are all rejected in Space A.
      const convA = yield* silan.createConversation(owner, {
        commandId: CommandId.make("xs-conv-a"),
        spaceId: spaceA.id,
        title: "空间 A 越权验证",
      });

      nextTool = { name: "proposeWork", arguments: { ...baseProposal, mountId: mountB.id } };
      const t1 = yield* silan.appendUserMessage(owner, {
        commandId: CommandId.make("xs-turn-mount-b"),
        conversationId: convA.conversation.id,
        expectedRevision: convA.conversation.revision,
        content: "试图用空间 B 的挂载",
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");
      expect(JSON.parse(toolOutputs.at(-1) ?? "{}")).toMatchObject({
        error: "crossSpaceForbidden",
      });
      // Space B's temporary Bot is hidden from Space A's availableBots context.
      expect(seenAvailableBots.at(-1)?.map((b) => b.botId)).toEqual([permanentBot.bot.id]);

      nextTool = { name: "proposeWork", arguments: { ...baseProposal, projectId: "proj-api" } };
      const t2 = yield* silan.appendUserMessage(owner, {
        commandId: CommandId.make("xs-turn-proj-b"),
        conversationId: convA.conversation.id,
        expectedRevision: t1.conversation.revision,
        content: "试图绕过挂载直接传 proj-api",
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");
      expect(JSON.parse(toolOutputs.at(-1) ?? "{}")).toMatchObject({
        error: "crossSpaceForbidden",
      });

      nextTool = {
        name: "proposeWork",
        arguments: { ...baseProposal, botId: tempBotB.bot.id },
      };
      yield* silan.appendUserMessage(owner, {
        commandId: CommandId.make("xs-turn-bot-b"),
        conversationId: convA.conversation.id,
        expectedRevision: t2.conversation.revision,
        content: "试图指派空间 B 的临时 Bot",
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");
      expect(JSON.parse(toolOutputs.at(-1) ?? "{}")).toMatchObject({
        error: "crossSpaceForbidden",
      });

      // Standalone conversation cannot reference Space A's mountId.
      const convFree = yield* silan.createConversation(owner, {
        commandId: CommandId.make("xs-conv-free"),
        title: "无空间零散话题",
      });
      nextTool = { name: "proposeWork", arguments: { ...baseProposal, mountId: mountA.id } };
      yield* silan.appendUserMessage(owner, {
        commandId: CommandId.make("xs-turn-free-mount-a"),
        conversationId: convFree.conversation.id,
        expectedRevision: convFree.conversation.revision,
        content: "试图在零散话题里借用空间 A 挂载",
        runRequest: { materials: [] },
      });
      yield* runtime.drain("foreground");
      expect(JSON.parse(toolOutputs.at(-1) ?? "{}")).toMatchObject({
        error: "crossSpaceForbidden",
      });

      // Keeping temporary Bot as permanent clears spaceId lock and lets it join Space A too.
      const promoted = yield* silan.mutateBot(owner, {
        commandId: CommandId.make("xs-keep-temp-b"),
        change: {
          action: "keepTemporary",
          botId: tempBotB.bot.id,
          expectedRevision: tempBotB.bot.revision,
        },
      });
      expect(promoted.bot.tenancy).toBe("permanent");
      expect(promoted.bot.spaceId).toBeNull();
      const joinedA = yield* silan.setSpaceGovernance(owner, {
        commandId: CommandId.make("xs-promoted-join-a"),
        spaceId: spaceA.id,
        memberships: [{ operation: "upsert", botId: promoted.bot.id, role: "member" }],
      });
      expect(joinedA.governance.memberships.map((m) => m.botId)).toContain(promoted.bot.id);
    }).pipe(
      Effect.provide(
        makeTestLayer(
          makeStatefulProjectServiceLayer([
            { id: "proj-web", title: "Web App", workspaceRoot: "/workspace/web" },
            { id: "proj-api", title: "API Server", workspaceRoot: "/workspace/api" },
          ]),
          scriptedModelLayer,
        ),
      ),
    );
  },
);
