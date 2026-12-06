import { SilanBotDecisionId } from "@t3tools/contracts/silan/domain";
import { userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { BotDecisionCardView } from "./BotDecisionCard";

it("gates keyboard hints on focus, handles Enter safely, and never denies on Esc", async () => {
  const onApprove = vi.fn();
  const onDeny = vi.fn();
  await using screen = await render(
    <BotDecisionCardView
      decision={{ id: SilanBotDecisionId.make("d1"), prompt: "Push to main", reason: null }}
      botName="Ada"
      timestamp={null}
      pending={false}
      onApprove={onApprove}
      onDeny={onDeny}
    />,
  );

  const card = screen.getByTestId("bot-decision-card-d1").element() as HTMLElement;
  expect(card.querySelectorAll("kbd").length).toBe(0);

  await userEvent.tab();
  await expect.element(screen.getByTestId("bot-decision-card-d1")).toHaveFocus();
  await vi.waitFor(() => {
    expect(card.querySelectorAll("kbd").length).toBe(1);
    expect(card.querySelector("kbd")?.textContent).toBe("⏎");
  });

  await userEvent.tab();
  await expect.element(screen.getByRole("button", { name: /Deny/ })).toHaveFocus();
  await vi.waitFor(() => {
    expect(card.querySelectorAll("kbd").length).toBe(0);
  });
  await userEvent.keyboard("{Enter}");
  expect(onDeny).toHaveBeenCalledTimes(1);
  expect(onApprove).not.toHaveBeenCalled();

  card.focus();
  await vi.waitFor(() => {
    expect(card.querySelectorAll("kbd").length).toBe(1);
  });
  await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
  expect(onApprove).not.toHaveBeenCalled();
  await userEvent.keyboard("{Enter}");
  expect(onApprove).toHaveBeenCalledTimes(1);

  await userEvent.keyboard("{Escape}");
  expect(onDeny).toHaveBeenCalledTimes(1);

  card.blur();
  await vi.waitFor(() => {
    expect(card.querySelectorAll("kbd").length).toBe(0);
  });
});
