import { describe, expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { AppSidebarLayout, type AppSidebarShell } from "../AppSidebarLayout";
import { Button, InlineButton } from "./button";
import { CommandDialog, CommandDialogPopup } from "./command";
import { Dialog, DialogPopup, DialogTitle, DialogTrigger } from "./dialog";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "./menu";
import { Popover, PopoverPopup, PopoverTrigger } from "./popover";
import { SidebarInset, useSidebar } from "./sidebar";

async function waitForSettledSlot(slot: string): Promise<HTMLElement> {
  return vi.waitFor(() => {
    const element = document.querySelector<HTMLElement>(`[data-slot="${slot}"]`);
    expect(element).not.toBeNull();
    // Base UI sets inline `transition: none` while `data-starting-style` is active on mount.
    expect(element!.hasAttribute("data-starting-style")).toBe(false);
    return element!;
  });
}

function transitionDurationFor(element: HTMLElement, property: string): number {
  const style = getComputedStyle(element);
  const properties = style.transitionProperty.split(",").map((part) => part.trim());
  const durations = style.transitionDuration.split(",").map((part) => Number.parseFloat(part));
  const index = properties.indexOf(property);
  if (index === -1) return 0;
  return durations[index % durations.length] ?? 0;
}

function SilanTestRail() {
  const { toggleSidebar } = useSidebar();
  return (
    <nav data-silan-rail="" aria-label="Navigation">
      <button type="button" data-silan-rail-btn="" onClick={toggleSidebar}>
        Toggle rail sidebar
      </button>
    </nav>
  );
}

const silanTestShell: AppSidebarShell = {
  label: "Silan",
  rail: <SilanTestRail />,
  sidebar: <div>Sidebar body</div>,
  mobileMediaQuery: "(max-width: 959px)",
  defaultWidth: 244,
  widthStorageKey: "motion_foundation_test_sidebar_width",
};

describe("motion foundation", () => {
  it("applies standard 150ms origin transitions and unmounts closing popups", async () => {
    await using _screen = await render(
      <div>
        <Menu>
          <MenuTrigger>Open menu</MenuTrigger>
          <MenuPopup>
            <MenuItem>Rename</MenuItem>
          </MenuPopup>
        </Menu>
        <Popover>
          <PopoverTrigger>Open popover</PopoverTrigger>
          <PopoverPopup>Popover body</PopoverPopup>
        </Popover>
        <Dialog>
          <DialogTrigger>Open dialog</DialogTrigger>
          <DialogPopup>
            <DialogTitle>Confirm action</DialogTitle>
          </DialogPopup>
        </Dialog>
      </div>,
      { router: false /* no routes involved */ },
    );

    await userEvent.click(page.getByRole("button", { name: "Open menu" }));
    const menuPopup = await waitForSettledSlot("menu-popup");
    const menuStyle = getComputedStyle(menuPopup);
    expect(menuStyle.transitionDuration).toBe("0.15s");
    expect(menuStyle.transitionProperty).toContain("opacity");
    expect(menuStyle.transitionProperty).toContain("scale");
    expect(menuStyle.transitionProperty).toContain("translate");
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("menuitem", { name: "Rename" })).not.toBeInTheDocument();

    await userEvent.click(page.getByRole("button", { name: "Open popover" }));
    const popoverPopup = await waitForSettledSlot("popover-popup");
    const popoverStyle = getComputedStyle(popoverPopup);
    expect(popoverStyle.transitionDuration).toBe("0.15s");
    expect(popoverStyle.transitionProperty).toContain("scale");
    expect(popoverStyle.transitionProperty).toContain("translate");
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByText("Popover body")).not.toBeInTheDocument();

    await userEvent.click(page.getByRole("button", { name: "Open dialog" }));
    const dialogBackdrop = await waitForSettledSlot("dialog-backdrop");
    const dialogPopup = await waitForSettledSlot("dialog-popup");
    expect(getComputedStyle(dialogBackdrop).transitionProperty).toBe("opacity");
    expect(getComputedStyle(dialogBackdrop).transitionDuration).toBe("0.15s");
    expect(getComputedStyle(dialogPopup).transitionDuration).toBe("0.15s");
    expect(getComputedStyle(dialogPopup).transitionProperty).toContain("scale");
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  });

  it("keeps ⌘K command dialog instant at 0s", async () => {
    await using _screen = await render(
      <CommandDialog defaultOpen>
        <CommandDialogPopup aria-label="Command palette">Palette</CommandDialogPopup>
      </CommandDialog>,
      { router: false /* no routes involved */ },
    );

    const backdrop = await waitForSettledSlot("command-dialog-backdrop");
    const popup = await waitForSettledSlot("command-dialog-popup");
    expect(getComputedStyle(backdrop).transitionDuration).toBe("0s");
    expect(getComputedStyle(popup).transitionDuration).toBe("0s");
  });

  it("scales non-link buttons on press and keeps opacity/color feedback under prefers-reduced-motion", async () => {
    await using screen = await render(
      <div>
        <Button data-pressed="">Primary</Button>
        <Button variant="link" data-pressed="">
          Link action
        </Button>
        <InlineButton data-pressed="">Inline action</InlineButton>
        <button type="button" data-silan-rail-btn="" data-pressed="">
          Rail icon
        </button>
        <div className="silan-collapse-row" data-testid="collapse-row" data-collapsed="true">
          <div>Collapsible body</div>
        </div>
      </div>,
      { router: false /* no routes involved */ },
    );

    const primary = screen.getByRole("button", { name: "Primary" }).element() as HTMLElement;
    const link = screen.getByRole("button", { name: "Link action" }).element() as HTMLElement;
    const inline = screen.getByRole("button", { name: "Inline action" }).element() as HTMLElement;
    const railIcon = screen.getByRole("button", { name: "Rail icon" }).element() as HTMLElement;
    const collapseRow = screen.getByTestId("collapse-row").element() as HTMLElement;

    expect(getComputedStyle(primary).transitionDuration).toBe("0.12s");
    expect(getComputedStyle(primary).transitionProperty).toContain("scale");
    expect(getComputedStyle(primary).scale).toBe("0.97");
    expect(getComputedStyle(link).scale).toBe("none");
    expect(getComputedStyle(inline).scale).toBe("none");
    expect(transitionDurationFor(railIcon, "transform")).toBeCloseTo(0.12, 2);
    expect(new DOMMatrixReadOnly(getComputedStyle(railIcon).transform).a).toBeCloseTo(0.97, 2);
    expect(getComputedStyle(collapseRow).opacity).toBe("0");

    const session = cdp();
    await session.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    try {
      const rootStyle = getComputedStyle(document.documentElement);
      expect(rootStyle.getPropertyValue("--silan-dur-press").trim()).toBe("120ms");
      expect(rootStyle.getPropertyValue("--silan-dur-enter").trim()).toBe("120ms");
      expect(rootStyle.getPropertyValue("--silan-dur-exit").trim()).toBe("100ms");
      expect(rootStyle.getPropertyValue("--silan-dur-glide").trim()).toBe("0ms");
      expect(rootStyle.getPropertyValue("--silan-dur-drawer").trim()).toBe("0ms");
      expect(rootStyle.getPropertyValue("--silan-dur-collapse").trim()).toBe("0ms");
      expect(transitionDurationFor(primary, "transform")).toBe(0);
      expect(transitionDurationFor(primary, "scale")).toBe(0);
      expect(transitionDurationFor(primary, "background-color")).toBeCloseTo(0.12, 2);
      expect(getComputedStyle(primary).scale).toBe("1");
      expect(transitionDurationFor(railIcon, "transform")).toBe(0);
      expect(transitionDurationFor(railIcon, "background-color")).toBeCloseTo(0.12, 2);
      expect(getComputedStyle(railIcon).transform).toBe("none");
      expect(transitionDurationFor(collapseRow, "grid-template-rows")).toBe(0);
      expect(transitionDurationFor(collapseRow, "opacity")).toBeCloseTo(0.1, 2);
    } finally {
      await session.send("Emulation.setEmulatedMedia", { features: [] });
    }
  });

  it("animates Silan nested shell with transform/opacity by default and keeps opacity-only feedback under reduced motion", async () => {
    localStorage.removeItem("chat_thread_sidebar_open");
    await page.viewport(1280, 800);
    await using screen = await render(
      <AppSidebarLayout shell={silanTestShell}>
        <SidebarInset>
          <div>Main paper</div>
        </SidebarInset>
        <aside data-silan-right-paper="" data-open="true">
          <div data-preview-panel-mode="inline" />
        </aside>
      </AppSidebarLayout>,
    );

    const wrapper = screen.container.querySelector<HTMLElement>("[data-silan-nested-shell]")!;
    const sidebarContainer = wrapper.querySelector<HTMLElement>('[data-slot="sidebar-container"]')!;
    const sidebarGap = wrapper.querySelector<HTMLElement>('[data-slot="sidebar-gap"]')!;
    const sidebarInset = wrapper.querySelector<HTMLElement>('[data-slot="sidebar-inset"]')!;
    const rightPaper = wrapper.querySelector<HTMLElement>("[data-silan-right-paper]")!;
    const rightPanelInline = rightPaper.querySelector<HTMLElement>(
      '[data-preview-panel-mode="inline"]',
    )!;

    // Default settings leave T3's legacy panelAnimationDurationMs at 0 (data-panel-animations="false"),
    // yet Silan's nested shell animates via GPU transform/opacity without per-frame layout properties.
    expect(wrapper.getAttribute("data-panel-animations")).toBe("false");
    expect(transitionDurationFor(sidebarContainer, "transform")).toBeCloseTo(0.16, 2);
    expect(transitionDurationFor(sidebarInset, "transform")).toBeCloseTo(0.16, 2);
    expect(transitionDurationFor(rightPaper, "transform")).toBeCloseTo(0.16, 2);
    expect(transitionDurationFor(rightPaper, "opacity")).toBeCloseTo(0.16, 2);

    expect(transitionDurationFor(sidebarInset, "margin-inline-start")).toBe(0);
    expect(transitionDurationFor(sidebarInset, "margin-left")).toBe(0);
    expect(transitionDurationFor(rightPaper, "margin-inline-start")).toBe(0);
    expect(transitionDurationFor(rightPaper, "margin-left")).toBe(0);
    expect(transitionDurationFor(sidebarGap, "width")).toBe(0);
    expect(transitionDurationFor(rightPanelInline, "width")).toBe(0);

    // Toggling the sidebar keeps left fixed, FLIP-slides sidebar-inset via transform, and leaves no inline styles.
    const expandedLeft = getComputedStyle(sidebarContainer).left;
    await userEvent.click(screen.getByRole("button", { name: "Toggle rail sidebar" }));
    await expect
      .element(page.elementLocator(wrapper))
      .toHaveAttribute("data-sidebar-state", "collapsed");
    expect(getComputedStyle(sidebarContainer).left).toBe(expandedLeft);
    expect(sidebarInset.style.transform).toBe("");
    expect(sidebarInset.style.willChange).toBe("");

    const session = cdp();
    await session.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    try {
      expect(transitionDurationFor(sidebarContainer, "transform")).toBe(0);
      expect(transitionDurationFor(sidebarInset, "transform")).toBe(0);
      expect(transitionDurationFor(rightPaper, "transform")).toBe(0);
      expect(getComputedStyle(sidebarContainer).transform).toBe("none");

      expect(transitionDurationFor(sidebarContainer, "opacity")).toBeGreaterThanOrEqual(0.1);
      expect(transitionDurationFor(sidebarInset, "opacity")).toBeGreaterThanOrEqual(0.1);
      expect(transitionDurationFor(rightPaper, "opacity")).toBeGreaterThanOrEqual(0.1);
    } finally {
      await session.send("Emulation.setEmulatedMedia", { features: [] });
      localStorage.removeItem("chat_thread_sidebar_open");
    }
  });
});
