import "../../index.css";

import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ToastProvider } from "../ui/toast";
import { SilanConfirmDialog } from "./SilanConfirmDialog";
import { showSilanUndoToast } from "./silanUndoToast";

function ConfirmHarness({
  onConfirm,
  alternativeAction,
}: {
  readonly onConfirm: () => boolean | void | Promise<boolean | void>;
  readonly alternativeAction?:
    | {
        readonly label: string;
        readonly onAction: () => boolean | void | Promise<boolean | void>;
      }
    | undefined;
}) {
  const [open, setOpen] = useState(true);
  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>
        Open confirm
      </button>
      <SilanConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title='Delete "Migration Draft"?'
        consequence="This permanently removes the note and its history."
        confirmLabel="Delete permanently"
        pendingLabel="Deleting…"
        alternativeAction={alternativeAction}
        onConfirm={onConfirm}
      />
    </div>
  );
}

describe("SilanConfirmDialog and showSilanUndoToast", () => {
  it("focuses Cancel on open and dismisses on Escape when idle", async () => {
    const onConfirm = vi.fn();
    await using screen = await render(<ConfirmHarness onConfirm={onConfirm} />);

    const dialog = page.getByRole("dialog");
    await expect.element(dialog).toBeVisible();
    const cancelButton = dialog.getByRole("button", { name: "Cancel" });
    await expect.element(cancelButton).toHaveFocus();

    await userEvent.keyboard("{Escape}");
    await expect.element(dialog).not.toBeInTheDocument();
    expect(onConfirm).not.toHaveBeenCalled();

    await screen.getByRole("button", { name: "Open confirm" }).click();
    await expect.element(dialog).toBeVisible();
  });

  it("blocks Escape while pending, surfaces failures inside the dialog, and keeps Cancel beside alternative actions", async () => {
    let rejectPending!: (error: Error) => void;
    const onConfirm = vi.fn(
      () =>
        new Promise<void>((_, reject) => {
          rejectPending = reject;
        }),
    );
    const onAlternative = vi.fn();

    await using _screen = await render(
      <ConfirmHarness
        onConfirm={onConfirm}
        alternativeAction={{ label: "Archive instead", onAction: onAlternative }}
      />,
    );

    const dialog = page.getByRole("dialog");
    await expect.element(dialog.getByRole("button", { name: "Cancel" })).toBeVisible();
    await expect.element(dialog.getByRole("button", { name: "Archive instead" })).toBeVisible();

    await dialog.getByRole("button", { name: "Delete permanently" }).click();
    await expect.element(dialog.getByRole("button", { name: "Deleting…" })).toBeDisabled();
    await expect.element(dialog.getByRole("button", { name: "Cancel" })).toBeDisabled();

    // Escape must not close the dialog while the destructive request is in flight.
    await userEvent.keyboard("{Escape}");
    await expect.element(dialog).toBeVisible();

    rejectPending(new Error("Storage offline"));
    await expect.element(dialog.getByRole("alert")).toHaveTextContent("Storage offline");
    await expect.element(dialog.getByRole("button", { name: "Cancel" })).toBeEnabled();

    await dialog.getByRole("button", { name: "Archive instead" }).click();
    expect(onAlternative).toHaveBeenCalledTimes(1);
    await expect.element(dialog).not.toBeInTheDocument();
  });

  it("renders showSilanUndoToast with progress bar and runs onUndo when Undo is clicked", async () => {
    const onUndo = vi.fn();
    const onCommit = vi.fn();

    await using _screen = await render(<ToastProvider>{null}</ToastProvider>);

    showSilanUndoToast({
      message: "Archived note",
      durationMs: 5_000,
      onUndo,
      onCommit,
    });

    await expect.element(page.getByText("Archived note")).toBeVisible();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-slot="toast-progress"]')).not.toBeNull();
    });

    await page.getByRole("button", { name: "Undo" }).click();
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(onCommit).not.toHaveBeenCalled();
  });
});
