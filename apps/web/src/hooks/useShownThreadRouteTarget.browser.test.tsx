import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, render } from "../../test/render";
import { startMainAppLocationTracking } from "../components/sidebar/mainAppLocation";
import { SidebarInset, SidebarInsetBackgroundContext } from "../components/ui/sidebar";
import { useShownThreadRouteTarget } from "./useShownThreadRouteTarget";

function StatefulSilanStub({ label }: { readonly label: string }) {
  return <input aria-label={`draft-${label}`} defaultValue="" />;
}

function ShownThread() {
  const { shownTarget, shownSilanTarget, modalOpen } = useShownThreadRouteTarget();
  const label =
    shownTarget === null
      ? "none"
      : shownTarget.kind === "server"
        ? shownTarget.threadRef.threadId
        : shownTarget.draftId;
  const silanKey =
    shownSilanTarget === null
      ? "none"
      : shownSilanTarget.kind === "bot"
        ? `bot:${shownSilanTarget.botId}`
        : shownSilanTarget.kind === "group"
          ? `group:${shownSilanTarget.groupId}`
          : `space:${shownSilanTarget.spaceId}`;
  // Mirrors routes/_chat.tsx: no wrapper between the shell and the kept page's inset.
  return (
    <div data-silan-nested-shell="">
      <output>{label}</output>
      <output aria-label="shown-silan">{silanKey}</output>
      {shownSilanTarget ? (
        <SidebarInsetBackgroundContext value={{ background: modalOpen, hidden: modalOpen }}>
          <SidebarInset data-testid="silan-keep-alive">
            <StatefulSilanStub key={silanKey} label={silanKey} />
          </SidebarInset>
        </SidebarInsetBackgroundContext>
      ) : null}
      {modalOpen || !shownSilanTarget ? <Outlet /> : null}
    </div>
  );
}

function createAppRouter(initialPath: string) {
  const rootRoute = createRootRoute({ component: ShownThread });
  const threadRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "$environmentId/$threadId",
  });
  const botRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "bots/$botId",
  });
  const groupRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "groups/$groupId",
  });
  const spaceRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "spaces/$spaceId",
  });
  const settingsRoute = createRoute({ getParentRoute: () => rootRoute, path: "settings" });
  const settingsGeneralRoute = createRoute({
    getParentRoute: () => settingsRoute,
    path: "general",
  });
  const usageRoute = createRoute({ getParentRoute: () => rootRoute, path: "usage" });
  const newRoute = createRoute({ getParentRoute: () => rootRoute, path: "new" });
  return createRouter({
    routeTree: rootRoute.addChildren([
      threadRoute,
      botRoute,
      groupRoute,
      spaceRoute,
      settingsRoute.addChildren([settingsGeneralRoute]),
      usageRoute,
      newRoute,
    ]),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  });
}

describe("useShownThreadRouteTarget", () => {
  it("keeps the thread that opened Settings or Usage shown until the user leaves for another page", async () => {
    const router = createAppRouter("/env-1/thread-a");
    await router.load();
    // The hook reads thread params and modal paths from real routes, which the default router lacks.
    await using screen = await render(<RouterProvider router={router} />, { router: false });
    const shown = screen.getByRole("status").first();
    await expect.element(shown).toHaveTextContent("thread-a");

    await act(() => router.navigate({ to: "/settings/general" }));
    await expect.element(shown).toHaveTextContent("thread-a");

    await act(() => router.navigate({ to: "/usage" }));
    await expect.element(shown).toHaveTextContent("thread-a");

    await act(() => router.navigate({ href: "/env-1/thread-b" }));
    await expect.element(shown).toHaveTextContent("thread-b");

    await act(() => router.navigate({ to: "/new" }));
    await expect.element(shown).toHaveTextContent("none");

    await act(() => router.navigate({ to: "/settings/general" }));
    await expect.element(shown).toHaveTextContent("none");
  });

  it("shows the thread behind Settings when it mounts while Settings is already open", async () => {
    const router = createAppRouter("/env-1/thread-a");
    await router.load();
    using _tracking = { [Symbol.dispose]: startMainAppLocationTracking(router) };
    await router.navigate({ to: "/settings/general" });

    // The hook reads thread params and modal paths from real routes, which the default router lacks.
    await using screen = await render(<RouterProvider router={router} />, { router: false });

    await expect.element(screen.getByRole("status").first()).toHaveTextContent("thread-a");
  });

  it("keeps Bot, Group, and Space pages mounted (hidden and inert) across Settings and clears them on navigation away", async () => {
    const router = createAppRouter("/bots/bot-1");
    await router.load();
    // The hook reads route params and modal paths from real routes, which the default router lacks.
    await using screen = await render(<RouterProvider router={router} />, { router: false });

    const shownSilan = screen.getByRole("status", { name: "shown-silan" });
    await expect.element(shownSilan).toHaveTextContent("bot:bot-1");
    const botInput = screen.getByRole("textbox", { name: "draft-bot:bot-1" });
    await userEvent.fill(botInput, "unsent bot message");

    await act(() => router.navigate({ to: "/settings/general" }));
    await expect.element(shownSilan).toHaveTextContent("bot:bot-1");
    const wrapper = screen.container.querySelector<HTMLElement>('[data-testid="silan-keep-alive"]');
    expect(wrapper).not.toBeNull();
    // Shell styles use `> [data-slot="sidebar-inset"]`, so the kept page's inset must stay a direct child.
    expect(wrapper?.getAttribute("data-slot")).toBe("sidebar-inset");
    expect(wrapper?.parentElement?.hasAttribute("data-silan-nested-shell")).toBe(true);
    expect(wrapper?.inert).toBe(true);
    expect(wrapper?.classList.contains("hidden!")).toBe(true);

    await act(() => router.navigate({ to: "/bots/$botId", params: { botId: "bot-1" } }));
    expect(wrapper?.inert).toBe(false);
    expect(wrapper?.classList.contains("hidden!")).toBe(false);
    await expect
      .element(screen.getByRole("textbox", { name: "draft-bot:bot-1" }))
      .toHaveValue("unsent bot message");

    await act(() => router.navigate({ to: "/spaces/$spaceId", params: { spaceId: "space-1" } }));
    await expect.element(shownSilan).toHaveTextContent("space:space-1");
    await userEvent.fill(screen.getByRole("textbox", { name: "draft-space:space-1" }), "new goal");
    await act(() => router.navigate({ to: "/settings/general" }));
    await act(() => router.navigate({ to: "/spaces/$spaceId", params: { spaceId: "space-1" } }));
    await expect
      .element(screen.getByRole("textbox", { name: "draft-space:space-1" }))
      .toHaveValue("new goal");

    await act(() => router.navigate({ to: "/settings/general" }));
    await act(() => router.navigate({ to: "/new" }));
    await expect.element(shownSilan).toHaveTextContent("none");
  });
});
