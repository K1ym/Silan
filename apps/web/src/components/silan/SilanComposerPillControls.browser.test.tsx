import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { SilanComposerModelEffortPills } from "./SilanComposerPillControls";
import {
  buildSilanComposerModelChoices,
  resolveSilanModelThinking,
} from "./silanComposerPill.logic";

const savedModel = {
  protocol: "chatCompletions" as const,
  baseUrl: "https://openrouter.ai/api/v1",
  model: "openai/gpt-6.2-sol",
  models: [
    "openai/gpt-6.2-sol",
    "anthropic/claude-sonnet-5-5",
    "anthropic/claude-haiku-5-5",
    "anthropic/claude-opus-5-5",
    "deepseek-r1-toggle",
  ],
  apiKey: "••••",
};

it("navigates the model search list with ArrowDown, ArrowUp, and Enter, scrolling the active row into view", async () => {
  await page.viewport(1280, 800);
  const choices = buildSilanComposerModelChoices(savedModel);
  const onSelectModel = vi.fn();
  const onOpenPopoverChange = vi.fn();

  await using screen = await render(
    <SilanComposerModelEffortPills
      choices={choices}
      activeModelId="openai/gpt-6.2-sol"
      activeModelLabel="gpt-6.2-sol"
      supportedEfforts={["low", "medium", "high", "xhigh"]}
      thinking={resolveSilanModelThinking("openai/gpt-6.2-sol")}
      activeEffort="default"
      openPopover="model"
      onOpenPopoverChange={onOpenPopoverChange}
      onSelectModel={onSelectModel}
      onSelectEffort={vi.fn()}
    />,
  );
  using scrollIntoViewSpy = vi.spyOn(HTMLElement.prototype, "scrollIntoView");

  const searchInput = screen.getByLabelText("Search models");
  await expect.element(searchInput).toHaveFocus();

  await userEvent.type(searchInput, "claude");
  const rows = () =>
    Array.from(screen.container.querySelectorAll<HTMLElement>("[data-silan-pop-row]"));
  expect(rows()).toHaveLength(3);
  expect(rows()[0]?.dataset.active).toBe("true");

  await userEvent.keyboard("{ArrowDown}");
  expect(rows()[1]?.dataset.active).toBe("true");
  expect(rows()[0]?.dataset.active).toBeUndefined();
  expect(scrollIntoViewSpy).toHaveBeenCalledWith({ block: "nearest" });

  await userEvent.keyboard("{ArrowDown}");
  expect(rows()[2]?.dataset.active).toBe("true");

  await userEvent.keyboard("{ArrowUp}");
  expect(rows()[1]?.dataset.active).toBe("true");

  await userEvent.keyboard("{Enter}");
  expect(onSelectModel).toHaveBeenCalledWith("anthropic/claude-haiku-5-5", "topic");
  expect(onOpenPopoverChange).toHaveBeenCalledWith(null);
});

it("allows the binary thinking toggle to reset back to model default", async () => {
  await page.viewport(1280, 800);
  const choices = buildSilanComposerModelChoices(savedModel);
  const onSelectEffort = vi.fn();

  await using screen = await render(
    <SilanComposerModelEffortPills
      choices={choices}
      activeModelId="deepseek-r1-toggle"
      activeModelLabel="deepseek-r1-toggle"
      supportedEfforts={["none", "high"]}
      thinking={resolveSilanModelThinking("deepseek-r1-toggle")}
      activeEffort="high"
      openPopover="model"
      onOpenPopoverChange={vi.fn()}
      onSelectModel={vi.fn()}
      onSelectEffort={onSelectEffort}
    />,
  );

  const defaultButton = screen.getByRole("button", { name: "Default" });
  await expect.element(defaultButton).toBeInTheDocument();
  await expect.element(defaultButton).toHaveAttribute("aria-pressed", "false");

  await userEvent.click(defaultButton);
  expect(onSelectEffort).toHaveBeenCalledWith("default", "topic");

  await screen.rerender(
    <SilanComposerModelEffortPills
      choices={choices}
      activeModelId="deepseek-r1-toggle"
      activeModelLabel="deepseek-r1-toggle"
      supportedEfforts={["none", "high"]}
      thinking={resolveSilanModelThinking("deepseek-r1-toggle")}
      activeEffort="default"
      openPopover="model"
      onOpenPopoverChange={vi.fn()}
      onSelectModel={vi.fn()}
      onSelectEffort={onSelectEffort}
    />,
  );

  await expect
    .element(screen.getByRole("button", { name: "Default" }))
    .toHaveAttribute("aria-pressed", "true");
  await expect
    .element(screen.getByRole("button", { name: "Off" }))
    .toHaveAttribute("aria-pressed", "false");
  await expect
    .element(screen.getByRole("button", { name: "On" }))
    .toHaveAttribute("aria-pressed", "false");
  expect(screen.container.querySelector("[data-silan-micro-rail]")).toBeNull();
});
