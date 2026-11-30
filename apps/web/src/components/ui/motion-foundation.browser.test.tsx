import { describe, expect, it } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { Button, InlineButton } from "./button";
import { CommandDialog, CommandDialogPopup } from "./command";
import { Dialog, DialogPopup, DialogTitle, DialogTrigger } from "./dialog";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "./menu";
import { Popover, PopoverPopup, PopoverTrigger } from "./popover";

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
    const menuPopup = document.querySelector<HTMLElement>('[data-slot="menu-popup"]');
    expect(menuPopup).not.toBeNull();
    const menuStyle = getComputedStyle(menuPopup!);
    expect(menuStyle.transitionDuration).toBe("0.15s");
    expect(menuStyle.transitionProperty).toContain("opacity");
    expect(menuStyle.transitionProperty).toContain("scale");
    expect(menuStyle.transitionProperty).toContain("translate");
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("menuitem", { name: "Rename" })).not.toBeInTheDocument();

    await userEvent.click(page.getByRole("button", { name: "Open popover" }));
    const popoverPopup = document.querySelector<HTMLElement>('[data-slot="popover-popup"]');
    expect(popoverPopup).not.toBeNull();
    const popoverStyle = getComputedStyle(popoverPopup!);
    expect(popoverStyle.transitionDuration).toBe("0.15s");
    expect(popoverStyle.transitionProperty).toContain("scale");
    expect(popoverStyle.transitionProperty).toContain("translate");
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByText("Popover body")).not.toBeInTheDocument();

    await userEvent.click(page.getByRole("button", { name: "Open dialog" }));
    const dialogBackdrop = document.querySelector<HTMLElement>('[data-slot="dialog-backdrop"]');
    const dialogPopup = document.querySelector<HTMLElement>('[data-slot="dialog-popup"]');
    expect(dialogBackdrop).not.toBeNull();
    expect(dialogPopup).not.toBeNull();
    expect(getComputedStyle(dialogBackdrop!).transitionProperty).toBe("opacity");
    expect(getComputedStyle(dialogBackdrop!).transitionDuration).toBe("0.15s");
    expect(getComputedStyle(dialogPopup!).transitionDuration).toBe("0.15s");
    expect(getComputedStyle(dialogPopup!).transitionProperty).toContain("scale");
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

    const backdrop = document.querySelector<HTMLElement>('[data-slot="command-dialog-backdrop"]');
    const popup = document.querySelector<HTMLElement>('[data-slot="command-dialog-popup"]');
    expect(backdrop).not.toBeNull();
    expect(popup).not.toBeNull();
    expect(getComputedStyle(backdrop!).transitionDuration).toBe("0s");
    expect(getComputedStyle(popup!).transitionDuration).toBe("0s");
  });

  it("scales non-link buttons on press and zeroes motion under prefers-reduced-motion", async () => {
    await using screen = await render(
      <div>
        <Button data-pressed="">Primary</Button>
        <Button variant="link" data-pressed="">
          Link action
        </Button>
        <InlineButton data-pressed="">Inline action</InlineButton>
        <div className="silan-collapse-row" data-testid="collapse-row" data-collapsed="true">
          <div>Collapsible body</div>
        </div>
      </div>,
      { router: false /* no routes involved */ },
    );

    const primary = screen.getByRole("button", { name: "Primary" }).element() as HTMLElement;
    const link = screen.getByRole("button", { name: "Link action" }).element() as HTMLElement;
    const inline = screen.getByRole("button", { name: "Inline action" }).element() as HTMLElement;
    const collapseRow = screen.getByTestId("collapse-row").element() as HTMLElement;

    expect(getComputedStyle(primary).transitionDuration).toBe("0.12s");
    expect(getComputedStyle(primary).transitionProperty).toContain("scale");
    expect(getComputedStyle(primary).scale).toBe("0.97");
    expect(getComputedStyle(link).scale).toBe("none");
    expect(getComputedStyle(inline).scale).toBe("none");
    expect(getComputedStyle(collapseRow).opacity).toBe("0");

    const session = cdp();
    await session.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    try {
      const rootStyle = getComputedStyle(document.documentElement);
      expect(rootStyle.getPropertyValue("--silan-dur-press").trim()).toBe("0ms");
      expect(rootStyle.getPropertyValue("--silan-dur-enter").trim()).toBe("0ms");
      expect(rootStyle.getPropertyValue("--silan-dur-exit").trim()).toBe("0ms");
      expect(rootStyle.getPropertyValue("--silan-dur-glide").trim()).toBe("0ms");
      expect(rootStyle.getPropertyValue("--silan-dur-drawer").trim()).toBe("0ms");
      expect(rootStyle.getPropertyValue("--silan-dur-collapse").trim()).toBe("0ms");
      expect(getComputedStyle(primary).transitionProperty).toBe("none");
      expect(getComputedStyle(primary).scale).toBe("1");
      expect(getComputedStyle(collapseRow).transitionProperty).toBe("none");
    } finally {
      await session.send("Emulation.setEmulatedMedia", { features: [] });
    }
  });
});
