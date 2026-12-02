import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, fakeTimers, render } from "../../../../test/render";
import { CopyMessageButton } from "./CopyMessageButton";

it("waits for clipboard write before showing Copied", async () => {
  let resolveWrite!: () => void;
  const writeText = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        resolveWrite = resolve;
      }),
  );
  using _clipboard = vi.spyOn(navigator, "clipboard", "get").mockReturnValue({
    writeText,
  } as unknown as Clipboard);

  await using screen = await render(<CopyMessageButton text="Hello Silan" />, {
    router: false, // standalone button has no router links
  });
  // The feedback label resets after a real-time delay; freeze it so slow runners still see it.
  using _timers = fakeTimers();

  const button = screen.getByRole("button", { name: "Copy" });
  await userEvent.click(button);

  expect(writeText).toHaveBeenCalledWith("Hello Silan");
  expect(screen.container.querySelector("[data-silan-copy-check]")).toBeNull();
  await expect.element(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();

  resolveWrite();

  await expect.element(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();
  expect(screen.container.querySelector("[data-silan-copy-check]")).not.toBeNull();
});

it("shows Couldn't copy instead of Copied when clipboard write rejects", async () => {
  using _errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
  using _clipboard = vi.spyOn(navigator, "clipboard", "get").mockReturnValue({
    writeText: vi.fn().mockRejectedValue(new DOMException("Not allowed", "NotAllowedError")),
  } as unknown as Clipboard);

  await using screen = await render(<CopyMessageButton text="Hello Silan" />, {
    router: false, // standalone button has no router links
  });
  // The feedback label resets after a real-time delay; freeze it so slow runners still see it.
  using _timers = fakeTimers();

  await userEvent.click(screen.getByRole("button", { name: "Copy" }));

  await expect.element(screen.getByRole("button", { name: "Couldn't copy" })).toBeInTheDocument();
  expect(screen.container.querySelector("[data-silan-copy-check]")).toBeNull();
  expect(screen.container.querySelector("[data-silan-copy-error]")).not.toBeNull();
  await expect.element(page.getByText("Couldn't copy")).toBeInTheDocument();

  await act(() => {
    vi.advanceTimersByTime(1_500);
  });
  await expect.element(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();
});

it("shows Couldn't copy when navigator.clipboard is unavailable and execCommand fails", async () => {
  using _errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
  using _clipboard = vi
    .spyOn(navigator, "clipboard", "get")
    .mockReturnValue(undefined as unknown as Clipboard);
  using _execCommand = vi.spyOn(document, "execCommand").mockReturnValue(false);

  await using screen = await render(<CopyMessageButton text="Hello Silan" />, {
    router: false, // standalone button has no router links
  });
  // The feedback label resets after a real-time delay; freeze it so slow runners still see it.
  using _timers = fakeTimers();

  await userEvent.click(screen.getByRole("button", { name: "Copy" }));

  await expect.element(screen.getByRole("button", { name: "Couldn't copy" })).toBeInTheDocument();
  expect(screen.container.querySelector("[data-silan-copy-check]")).toBeNull();
  expect(screen.container.querySelector("[data-silan-copy-error]")).not.toBeNull();
  await expect.element(page.getByText("Couldn't copy")).toBeInTheDocument();
});
