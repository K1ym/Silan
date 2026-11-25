import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";

vi.mock(import("../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig } = await import("@t3tools/shared/keybindings");
  const keybindings = compileResolvedKeybindingsConfig([
    { key: "mod+b", command: "sidebar.toggle", when: "!terminalFocus" },
  ]);
  return { ...actual, primaryServerKeybindingsAtom: Atom.make(keybindings) };
});
// The thread list needs live environments; the shortcut lives in the shell around it.
vi.mock(import("./Sidebar"), () => ({ default: (() => null) as never }));

import { AppSidebarLayout } from "./AppSidebarLayout";
import { silanAppShell } from "../silan/shell/SilanShell";

describe("sidebar toggle shortcut", () => {
  it("leaves the key to a focused terminal when its rule excludes terminalFocus", async () => {
    await page.viewport(1280, 800);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await using screen = await render(
      <AppSidebarLayout>
        <div data-terminal-owner="drawer">
          <textarea aria-label="Terminal input" />
        </div>
        <button type="button">Outside</button>
      </AppSidebarLayout>,
    );
    const wrapper = screen.container.querySelector('[data-slot="sidebar-wrapper"]')!;

    await userEvent.click(screen.getByRole("textbox", { name: "Terminal input" }));
    await userEvent.keyboard("{Control>}b{/Control}");
    expect(wrapper.getAttribute("data-sidebar-state")).toBe("expanded");

    await userEvent.click(screen.getByRole("button", { name: "Outside" }));
    await userEvent.keyboard("{Control>}b{/Control}");
    await vi.waitFor(() => expect(wrapper.getAttribute("data-sidebar-state")).toBe("collapsed"));
  });
});

describe("Silan shell", () => {
  it("keeps the rail when the panel collapses and marks the open page", async () => {
    await page.viewport(1280, 800);
    await using screen = await render(
      <AppSidebarLayout shell={silanAppShell}>
        <main />
      </AppSidebarLayout>,
      { router: "/notes" },
    );
    const wrapper = screen.container.querySelector('[data-slot="sidebar-wrapper"]')!;
    const rail = screen.getByRole("navigation", { name: "Navigation" });
    const toggle = rail.getByRole("button", { name: "Toggle main sidebar" });
    const silanItem = () => {
      const collapsed = wrapper.getAttribute("data-sidebar-state") === "collapsed";
      return rail.getByRole(collapsed ? "button" : "link", { name: "Silan" });
    };

    await expect
      .element(rail.getByRole("link", { name: "Notes" }))
      .toHaveAttribute("aria-current", "page");
    await expect.element(silanItem()).not.toHaveAttribute("aria-current");

    // The open state persists across tests, so assert each flip rather than a start state.
    for (const _ of [0, 1]) {
      const before = wrapper.getAttribute("data-sidebar-state");
      await userEvent.click(toggle);
      await vi.waitFor(() => expect(wrapper.getAttribute("data-sidebar-state")).not.toBe(before));
      const collapsed = wrapper.getAttribute("data-sidebar-state") === "collapsed";
      await expect.element(rail).toBeVisible();
      await expect.element(toggle).toHaveAttribute("aria-expanded", String(!collapsed));
      // Collapsed, the rail's first item becomes her status mark popover trigger.
      expect(silanItem().element().querySelector("img") !== null).toBe(collapsed);
    }
  });

  it("renders settings navigation inside the shared nested shell and marks the Settings rail item active", async () => {
    await page.viewport(1280, 800);
    await using screen = await render(
      <AppSidebarLayout shell={silanAppShell}>
        <main />
      </AppSidebarLayout>,
      { router: "/settings/silan-model" },
    );
    const rail = screen.getByRole("navigation", { name: "Navigation" });
    await expect
      .element(rail.getByRole("link", { name: "Settings" }))
      .toHaveAttribute("aria-current", "page");
    await expect
      .element(screen.getByRole("navigation", { name: "Settings sections" }))
      .toBeVisible();
  });
});
