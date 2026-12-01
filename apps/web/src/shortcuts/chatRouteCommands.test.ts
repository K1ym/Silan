import { DEFAULT_CLIENT_SETTINGS, EnvironmentId, ProjectId } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";

import * as commandPalette from "../commandPaletteBus";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import * as previewActions from "../components/preview/previewActionBus";
import * as mainAppLocation from "../components/sidebar/mainAppLocation";
import * as settings from "../hooks/useSettings";
import * as storage from "../hooks/useLocalStorage";
import * as threadActions from "../lib/chatThreadActions";
import * as entities from "../state/entities";
import * as projectsState from "../state/projects";
import * as session from "../state/session";
import { Atom } from "effect/reactivity";
import type { Project } from "../types";
import { installChatRouteCommands } from "./chatRouteCommands";
import * as dispatcher from "./dispatcher";

function project(id: string): Project {
  return {
    id: ProjectId.make(id),
    environmentId: EnvironmentId.make("local"),
    title: id,
    workspaceRoot: `/projects/${id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
  };
}

describe("new thread commands", () => {
  it.each([
    { mode: "normal", count: 2, command: "chat.new", picker: true },
    { mode: "boring", count: 2, command: "chat.new", picker: true },
    { mode: "boring", count: 1, command: "chat.new", picker: false },
    { mode: "boring", count: 2, command: "chat.newLocal", picker: false },
  ] as const)("$mode sidebar, $count projects, $command: picker=$picker", (scenario) => {
    using _settings = vi.spyOn(settings, "getClientSettings").mockReturnValue({
      ...DEFAULT_CLIENT_SETTINGS,
      boringSidebarEnabled: scenario.mode === "boring",
    });
    using _projects = vi
      .spyOn(entities, "readProjects")
      .mockReturnValue([project("active"), project("idle")].slice(0, scenario.count));
    using _ready = vi
      .spyOn(projectsState, "defaultProjectFallbackReadyAtom")
      .mockReturnValue(Atom.make(true));
    using storedProject = vi.spyOn(storage, "getLocalStorageItem").mockReturnValue("local:active");
    using openPicker = vi.spyOn(commandPalette, "openCommandPalette").mockImplementation(() => {});
    using startLocal = vi.spyOn(threadActions, "startNewThreadFromContext").mockResolvedValue(true);
    using register = vi.spyOn(dispatcher, "registerCommands").mockReturnValue(() => {});
    const router = {
      state: {
        matches: [
          {
            routeId: "/_chat/$environmentId/$threadId",
            params: { environmentId: "local", threadId: "thread-1" },
          },
        ],
        location: { pathname: "/local/thread-1", search: {} },
      },
    } as unknown as AnyRouter;
    using stack = new DisposableStack();
    stack.defer(installChatRouteCommands(router));
    const commands = register.mock.calls[0]![0];
    const event = {
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent;

    storedProject.mockReturnValue("local:idle");
    commands[scenario.command]!(event);

    if (scenario.picker) {
      expect(openPicker).toHaveBeenCalledWith({ open: "new-thread-in" });
      expect(startLocal).not.toHaveBeenCalled();
    } else {
      expect(openPicker).not.toHaveBeenCalled();
      expect(startLocal).toHaveBeenCalledOnce();
      expect(startLocal.mock.calls[0]![0].defaultProjectRef).toEqual({
        environmentId: "local",
        projectId: scenario.count === 1 ? "active" : "idle",
      });
    }
  });

  it("never opens T3 draft threads or new-thread-in on Silan routes and routes legacy Mod+N to a new Silan topic", () => {
    using _projects = vi
      .spyOn(entities, "readProjects")
      .mockReturnValue([project("active"), project("idle")]);
    using openPicker = vi.spyOn(commandPalette, "openCommandPalette").mockImplementation(() => {});
    using startLocal = vi.spyOn(threadActions, "startNewThreadFromContext").mockResolvedValue(true);
    using register = vi.spyOn(dispatcher, "registerCommands").mockReturnValue(() => {});
    const navigate = vi.fn(async () => {});
    const router = {
      navigate,
      state: {
        matches: [{ routeId: "/_chat/", pathname: "/", params: {} }],
        location: {
          pathname: "/",
          search: { environmentId: "remote-1", conversationId: "conv-1" },
        },
      },
    } as unknown as AnyRouter;
    using stack = new DisposableStack();
    stack.defer(installChatRouteCommands(router));
    const commands = register.mock.calls[0]![0];
    const scopeOptions = register.mock.calls[0]![1];
    expect(scopeOptions?.context?.()).toMatchObject({ silanSurface: true });

    const shiftO = {
      key: "o",
      shiftKey: true,
      altKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent;
    expect(commands["chat.new"]!(shiftO)).toBe(false);
    expect(commands["chat.newLocal"]!(shiftO)).toBe(false);
    expect(commands["chat.newWithoutProject"]!(shiftO)).toBe(false);
    expect(openPicker).not.toHaveBeenCalled();
    expect(startLocal).not.toHaveBeenCalled();

    const modN = {
      key: "n",
      shiftKey: false,
      altKey: false,
      repeat: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent;
    commands["chat.new"]!(modN);
    expect(openPicker).not.toHaveBeenCalled();
    expect(startLocal).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith({
      to: "/",
      search: { environmentId: "remote-1" },
    });
  });

  it.each([
    { label: "/new", pathname: "/new", routeId: "/_chat/new", returnThread: null },
    { label: "/issues", pathname: "/issues", routeId: "/_chat/issues", returnThread: null },
    {
      label: "/pull-requests",
      pathname: "/pull-requests",
      routeId: "/_chat/pull-requests",
      returnThread: null,
    },
    {
      label: "/projects/x",
      pathname: "/projects/x",
      routeId: "/projects/$projectKey",
      returnThread: null,
    },
    {
      label: "settings opened over a thread",
      pathname: "/settings/appearance",
      routeId: "/_chat/settings/appearance",
      returnThread: {
        kind: "server" as const,
        threadRef: {
          environmentId: EnvironmentId.make("local"),
          threadId: "thread-1" as never,
        },
      },
    },
  ])(
    "treats $label as a T3 surface so new-thread shortcuts stay live and Mod+N does not jump to Silan",
    ({ pathname, routeId, returnThread }) => {
      using _returnThread = vi
        .spyOn(mainAppLocation, "getAppModalReturnThreadTarget")
        .mockReturnValue(returnThread);
      using _projects = vi
        .spyOn(entities, "readProjects")
        .mockReturnValue([project("active"), project("idle")]);
      using _ready = vi
        .spyOn(projectsState, "defaultProjectFallbackReadyAtom")
        .mockReturnValue(Atom.make(true));
      using openPicker = vi
        .spyOn(commandPalette, "openCommandPalette")
        .mockImplementation(() => {});
      using startLocal = vi
        .spyOn(threadActions, "startNewThreadFromContext")
        .mockResolvedValue(true);
      using register = vi.spyOn(dispatcher, "registerCommands").mockReturnValue(() => {});
      const navigate = vi.fn(async () => {});
      const router = {
        navigate,
        state: {
          matches: [{ routeId, pathname, params: {} }],
          location: { pathname, search: {} },
        },
      } as unknown as AnyRouter;
      using stack = new DisposableStack();
      stack.defer(installChatRouteCommands(router));
      const commands = register.mock.calls[0]![0];
      const scopeOptions = register.mock.calls[0]![1];

      expect(scopeOptions?.context?.()).toMatchObject({ silanSurface: false });

      const modN = {
        key: "n",
        shiftKey: false,
        altKey: false,
        repeat: false,
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
      } as unknown as KeyboardEvent;
      expect(commands["chat.new"]!(modN)).not.toBe(false);
      expect(openPicker).toHaveBeenCalledWith({ open: "new-thread-in" });
      expect(navigate).not.toHaveBeenCalled();

      const shiftN = {
        key: "n",
        shiftKey: true,
        altKey: false,
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
      } as unknown as KeyboardEvent;
      expect(commands["chat.newLocal"]!(shiftN)).not.toBe(false);
      expect(startLocal).toHaveBeenCalledOnce();

      const altN = {
        key: "n",
        shiftKey: false,
        altKey: true,
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
      } as unknown as KeyboardEvent;
      expect(commands["chat.newWithoutProject"]!(altN)).not.toBe(false);
    },
  );

  it.each([
    "/",
    "/silan",
    "/notes",
    "/her",
    "/inbox",
    "/spaces/space-1",
    "/bots/bot-1",
    "/groups/group-1",
    "/settings/appearance",
  ])("classifies Silan route %s as silanSurface", (pathname) => {
    using _returnThread = vi
      .spyOn(mainAppLocation, "getAppModalReturnThreadTarget")
      .mockReturnValue(null);
    using register = vi.spyOn(dispatcher, "registerCommands").mockReturnValue(() => {});
    const router = {
      navigate: vi.fn(async () => {}),
      state: {
        matches: [{ routeId: "/_chat", pathname, params: {} }],
        location: { pathname, search: {} },
      },
    } as unknown as AnyRouter;
    using stack = new DisposableStack();
    stack.defer(installChatRouteCommands(router));
    expect(register.mock.calls[0]![1]?.context?.()).toMatchObject({ silanSurface: true });
  });
});

describe("preview commands", () => {
  it.each([
    { command: "preview.find", action: "find" },
    { command: "preview.refresh", action: "refresh" },
    { command: "preview.focusUrl", action: "focus-url" },
  ] as const)("$command reaches the right panel on a draft thread", ({ command, action }) => {
    const draftId = DraftId.make("draft-1");
    useComposerDraftStore
      .getState()
      .setProjectDraftThreadId(
        { environmentId: EnvironmentId.make("local"), projectId: ProjectId.make("active") },
        draftId,
      );
    using stack = new DisposableStack();
    stack.defer(() => useComposerDraftStore.getState().clearDraftThread(draftId));
    using _scope = vi.spyOn(session, "readEnvironmentScope").mockReturnValue(true);
    using dispatch = vi.spyOn(previewActions, "dispatchPreviewAction").mockImplementation(() => {});
    using register = vi.spyOn(dispatcher, "registerCommands").mockReturnValue(() => {});
    const router = {
      state: { matches: [{ routeId: "/_chat/draft/$draftId", params: { draftId } }] },
    } as unknown as AnyRouter;
    stack.defer(installChatRouteCommands(router));
    const event = { preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as KeyboardEvent;

    register.mock.calls[0]![0][command]!(event);

    expect(dispatch).toHaveBeenCalledWith(action);
  });
});
