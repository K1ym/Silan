import { EnvironmentId } from "@t3tools/contracts";
import {
  SilanConversationId,
  SilanMemoryId,
  SilanPrincipalId,
  SilanRevision,
  SilanScopeId,
} from "@t3tools/contracts/silan/domain";
import { SilanWorkId, type SilanWork } from "@t3tools/contracts/silan/work";
import { userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../../test/render";
import { SilanEntityChip } from "../stream/SilanEntityChip";
import { SilanRecoveryCard, WorkAskBlock } from "./WorkApproval";

const sampleProposal: SilanWork = {
  id: SilanWorkId.make("a".repeat(32)),
  conversationId: SilanConversationId.make("conv-1"),
  environmentId: EnvironmentId.make("env-1"),
  principalId: SilanPrincipalId.make("owner-1"),
  ownerScope: SilanScopeId.make("scope-1"),
  title: "Delete 3 unused migration files",
  goal: "Remove 115, 116, and 117 from silan migrations after recording them in the note.",
  categories: ["read", "write"],
  budget: 2,
  inputs: [],
  executor: { kind: "t3Provider" },
  resource: { kind: "sandboxDirectory", directory: "silan/work" },
  expiresAt: "2026-11-24T12:00:00.000Z",
  status: "proposed",
  revision: SilanRevision.make(1),
  approval: {
    by: "silan",
    decision: "asked",
    at: "2026-11-24T02:00:00.000Z",
    parameterHash: "b".repeat(64),
    scope: {
      approval: "silan",
      askBefore: [],
      maxAttempts: 4,
      maxMinutes: 30,
      maxConcurrent: 2,
    },
    pendingReasons: ["userRequested"],
    reason: "Deleting files cannot be undone from the workspace",
  },
};

it("approves on Enter, denies on Escape, and ignores Cmd+Enter or focused child buttons", async () => {
  const onPrimary = vi.fn();
  const onSecondary = vi.fn();
  await using screen = await render(
    <WorkAskBlock
      environmentId={EnvironmentId.make("env-1")}
      work={sampleProposal}
      askKind="proposal"
      resultLabel="proposed"
      pending={false}
      failure={false}
      onPrimary={onPrimary}
      onSecondary={onSecondary}
    />,
  );

  const card = screen.container.querySelector<HTMLElement>("[data-silan-ask]");
  expect(card).not.toBeNull();
  card!.focus();
  expect(document.activeElement).toBe(card);

  // Cmd+Enter is reserved for composer send and must not trigger the approval card.
  await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
  expect(onPrimary).not.toHaveBeenCalled();

  await userEvent.keyboard("{Enter}");
  expect(onPrimary).toHaveBeenCalledTimes(1);
  expect(onSecondary).not.toHaveBeenCalled();

  await userEvent.keyboard("{Escape}");
  expect(onSecondary).toHaveBeenCalledTimes(1);

  // When focus moves onto the secondary button, Enter activates that button rather than Allow.
  const noButton = screen.getByRole("button", { name: "No" });
  (await noButton.element()).focus();
  await userEvent.keyboard("{Enter}");
  expect(onSecondary).toHaveBeenCalledTimes(2);
  expect(onPrimary).toHaveBeenCalledTimes(1);
});

it("renders the 492px 3-part recovery card and opens the 2-layer citation source hover card", async () => {
  const onOpenEntity = vi.fn();
  const onPauseEntity = vi.fn();
  await using screen = await render(
    <div className="space-y-4 p-4">
      <SilanRecoveryCard
        ariaLabel="Didn't work · Migration check"
        headline="Didn’t work"
        timestampLabel="14:21"
        reason="OpenCode sign-in expired before tests started."
        errorDetail="401 auth_session_expired"
      />
      <SilanEntityChip
        entity={{
          kind: "memory",
          key: "memory:1",
          memoryId: SilanMemoryId.make("m".repeat(32)),
          revision: SilanRevision.make(1),
          label: "11·18 Run tests freely",
          origin: "userStated",
          dateLabel: "11·18",
          quote: "Run unit and empty-DB migration tests anytime without asking.",
          fromTopicTitle: "Auth check",
          canPause: true,
        }}
        onOpenEntity={onOpenEntity}
        onPauseEntity={onPauseEntity}
      />
    </div>,
  );

  expect(screen.container.querySelector('[data-silan-card="err"]')).not.toBeNull();
  await expect.element(screen.getByText("401 auth_session_expired")).toBeVisible();

  const chip = screen.getByRole("button", { name: "11·18 Run tests freely" });
  await userEvent.hover(chip);
  await expect.element(screen.getByText("What you said on 11·18")).toBeVisible();
  await expect
    .element(screen.getByText("Run unit and empty-DB migration tests anytime without asking."))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /Don't use this time/i }))
    .not.toBeInTheDocument();

  await userEvent.click(screen.getByRole("button", { name: /Pause this/i }));
  expect(onPauseEntity).toHaveBeenCalledTimes(1);
});
