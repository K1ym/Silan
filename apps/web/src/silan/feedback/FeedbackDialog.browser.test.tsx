import { ProviderDriverKind, type FeedbackDiagnostics } from "@t3tools/contracts";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { waitForSettledPopup } from "../../../test/popup";
import { render } from "../../../test/render";
import { FeedbackDialog } from "./FeedbackDialog";
import type { FeedbackTransport } from "./feedbackDialogStore";
import { FEEDBACK_GITHUB_ISSUES_URL, type FeedbackSubmitOutcome } from "./feedbackForm.logic";

const SAMPLE_DIAGNOSTICS: FeedbackDiagnostics = {
  appVersion: "1.0.0",
  channel: "stable",
  surface: "desktop",
  os: "Windows",
  platform: "win32",
  arch: "x64",
  language: "en",
  enabledProviders: [ProviderDriverKind.make("claudeAgent"), ProviderDriverKind.make("codex")],
  recentIssues: [
    {
      level: "error",
      timestamp: "2026-11-28T03:00:00.000Z",
      summary: "provider.codex timeout",
    },
    {
      level: "warning",
      timestamp: "2026-11-28T03:01:00.000Z",
      summary: "relay reconnect delayed",
    },
  ],
};

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function FeedbackHarness({
  transport,
  source = "about",
}: {
  readonly transport: FeedbackTransport;
  readonly source?: "about" | "palette" | "other";
}) {
  const [open, setOpen] = useState(false);
  const [trigger, setTrigger] = useState<HTMLElement | null>(null);

  return (
    <div>
      <button
        type="button"
        onClick={(event) => {
          setTrigger(event.currentTarget);
          setOpen(true);
        }}
      >
        Open feedback
      </button>
      {open ? (
        <FeedbackDialog
          open={open}
          source={source}
          returnFocusTo={trigger}
          transport={transport}
          onOpenChange={setOpen}
        />
      ) : null}
    </div>
  );
}

async function openFeedbackDialog(screen: Awaited<ReturnType<typeof render>>) {
  const triggerButton = screen.getByRole("button", { name: "Open feedback" });
  await userEvent.click(triggerButton);
  const dialog = page.getByRole("dialog", { name: "Send feedback" });
  await waitForSettledPopup(dialog);
  const detailsInput = dialog.getByLabelText("Details");
  await expect.element(detailsInput).toBeVisible();
  await expect.element(detailsInput).toHaveFocus();
  return { triggerButton, dialog, detailsInput };
}

describe("FeedbackDialog", () => {
  it("keeps diagnostics unchecked by default and expands real FeedbackDiagnostics including recentIssues", async () => {
    const loadDiagnosticsPreview = vi.fn().mockResolvedValue(SAMPLE_DIAGNOSTICS);
    const submit = vi.fn().mockResolvedValue({ ok: true });

    await using screen = await render(
      <FeedbackHarness transport={{ loadDiagnosticsPreview, submit }} />,
      { router: false /* FeedbackDialog does not use router hooks */ },
    );

    const { dialog } = await openFeedbackDialog(screen);

    // Send disabled while body is empty; diagnostics unchecked by default.
    await expect.element(dialog.getByRole("button", { name: "Send" })).toBeDisabled();
    const diagCheckbox = dialog.getByRole("checkbox", { name: "Attach diagnostic info" });
    await expect.element(diagCheckbox).not.toBeChecked();

    // Expand diagnostics preview inline without checking the box.
    await dialog.getByRole("button", { name: "View details" }).click();
    await expect.element(dialog.getByText("Silan 1.0.0 (desktop · stable)")).toBeVisible();
    await expect.element(dialog.getByText("Windows x64 · en")).toBeVisible();
    await expect.element(dialog.getByText("claudeAgent, codex")).toBeVisible();
    await expect.element(dialog.getByText("2 recent issues")).toBeVisible();
    await expect.element(dialog.getByText("[error] provider.codex timeout")).toBeVisible();
    await expect.element(dialog.getByText("[warning] relay reconnect delayed")).toBeVisible();
    await expect.element(dialog.getByText("Never includes chats, notes, or keys.")).toBeVisible();
    expect(loadDiagnosticsPreview).toHaveBeenCalledTimes(1);
    await expect.element(diagCheckbox).not.toBeChecked();
  });

  it("locks form controls while sending, submits full payload, transitions to sent, and restores focus on Done", async () => {
    const deferred = createDeferred<FeedbackSubmitOutcome>();
    const loadDiagnosticsPreview = vi.fn().mockResolvedValue(SAMPLE_DIAGNOSTICS);
    const submit = vi.fn().mockReturnValue(deferred.promise);

    await using screen = await render(
      <FeedbackHarness transport={{ loadDiagnosticsPreview, submit }} />,
      { router: false /* FeedbackDialog does not use router hooks */ },
    );

    const { triggerButton, dialog, detailsInput } = await openFeedbackDialog(screen);
    const sendButton = dialog.getByRole("button", { name: "Send" });
    const diagCheckbox = dialog.getByRole("checkbox", { name: "Attach diagnostic info" });
    const suggestionRadio = dialog.getByRole("radio", { name: "Suggestion" });
    const contactInput = dialog.getByLabelText("Contact (optional)");

    await userEvent.click(diagCheckbox);
    await expect.element(diagCheckbox).toBeChecked();
    await userEvent.click(suggestionRadio);
    await expect.element(suggestionRadio).toBeChecked();
    await userEvent.fill(detailsInput, "Please support keyboard navigation.");
    await expect.element(detailsInput).toHaveValue("Please support keyboard navigation.");
    await userEvent.fill(contactInput, "user@example.com");
    await expect.element(contactInput).toHaveValue("user@example.com");
    await expect.element(sendButton).toBeEnabled();

    await userEvent.click(sendButton);

    // Submitting state locks form controls and shows Sending…
    await expect.element(dialog.getByRole("button", { name: "Sending…" })).toBeDisabled();
    await expect.element(detailsInput).toBeDisabled();
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledWith({
      category: "suggestion",
      message: "Please support keyboard navigation.",
      contact: "user@example.com",
      includeDiagnostics: true,
    });

    deferred.resolve({ ok: true });
    await expect.element(dialog.getByText("Feedback received")).toBeVisible();

    // Clicking Done closes the dialog and restores focus to the triggering button.
    const doneButton = dialog.getByRole("button", { name: "Done" });
    await expect.element(doneButton).toBeEnabled();
    await userEvent.click(doneButton);
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(triggerButton).toHaveFocus();
  });

  it("shows honest empty state for zero recentIssues, preserves draft on network failure, hides Retry when unconfigured, and closes on Escape", async () => {
    const emptyIssuesDiagnostics: FeedbackDiagnostics = {
      ...SAMPLE_DIAGNOSTICS,
      enabledProviders: [],
      recentIssues: [],
    };
    const submit = vi
      .fn<FeedbackTransport["submit"]>()
      .mockResolvedValueOnce({ ok: false, kind: "network", detail: "network timeout" })
      .mockResolvedValueOnce({ ok: false, kind: "unconfigured" });

    await using screen = await render(
      <FeedbackHarness
        transport={{
          loadDiagnosticsPreview: vi.fn().mockResolvedValue(emptyIssuesDiagnostics),
          submit,
        }}
      />,
      { router: false /* FeedbackDialog does not use router hooks */ },
    );

    const { triggerButton, dialog, detailsInput } = await openFeedbackDialog(screen);

    await dialog.getByRole("button", { name: "View details" }).click();
    await expect.element(dialog.getByText("No recent warnings or errors")).toBeVisible();

    await userEvent.fill(detailsInput, "Dark mode flickers on Windows.");
    await expect.element(detailsInput).toHaveValue("Dark mode flickers on Windows.");
    const sendButton = dialog.getByRole("button", { name: "Send" });
    await expect.element(sendButton).toBeEnabled();
    await sendButton.click();

    await expect
      .element(dialog.getByText("Could not send right now (network timeout). Your draft is kept."))
      .toBeVisible();
    await expect.element(detailsInput).toHaveValue("Dark mode flickers on Windows.");
    await expect.element(detailsInput).toBeEnabled();
    const ghLink = dialog.getByRole("link", { name: "Open a GitHub issue" });
    await expect.element(ghLink).toHaveAttribute("href", FEEDBACK_GITHUB_ISSUES_URL);

    // Retry triggers second submit which returns unconfigured -> hides Retry button, keeps GitHub link.
    const retryButton = dialog.getByRole("button", { name: "Retry" });
    await expect.element(retryButton).toBeEnabled();
    await retryButton.click();
    await expect
      .element(
        dialog.getByText(
          "Feedback submission is not configured in this build. Your draft is kept. Please open a GitHub issue instead.",
        ),
      )
      .toBeVisible();
    await expect.element(retryButton).not.toBeInTheDocument();
    await expect.element(detailsInput).toBeEnabled();
    await expect.element(ghLink).toBeVisible();

    // Escape closes the dialog and returns focus to the trigger button.
    await userEvent.keyboard("{Escape}");
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(triggerButton).toHaveFocus();
  });
});
