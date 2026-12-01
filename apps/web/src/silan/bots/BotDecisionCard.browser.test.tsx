import { SilanBotDecisionId } from "@t3tools/contracts/silan/domain";
import { userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { BotDecisionCardView } from "./BotDecisionCard";

it("Enter on a focused Deny button denies instead of approving", async () => {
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

  await userEvent.tab();
  await userEvent.tab();
  await expect.element(screen.getByRole("button", { name: /Deny/ })).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  expect(onDeny).toHaveBeenCalledTimes(1);
  expect(onApprove).not.toHaveBeenCalled();

  screen.getByTestId("bot-decision-card-d1").element().focus();
  await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
  expect(onApprove).not.toHaveBeenCalled();
  await userEvent.keyboard("{Enter}");
  expect(onApprove).toHaveBeenCalledTimes(1);
});
