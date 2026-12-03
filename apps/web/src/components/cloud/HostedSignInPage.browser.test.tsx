import { userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { HostedSignInPage } from "./HostedSignInPage";

describe("HostedSignInPage", () => {
  it("renders the 1A cobalt cover with sign-in trigger, browse-first action, and no inline inputs", async () => {
    const onSignIn = vi.fn();
    const onBrowsePreview = vi.fn();

    await using screen = await render(
      <HostedSignInPage onSignIn={onSignIn} onBrowsePreview={onBrowsePreview} />,
      { router: "/" },
    );

    const cover = screen.container.querySelector('main[data-silan-onboarding="cover"]');
    expect(cover).not.toBeNull();
    expect(screen.container.querySelector("input")).toBeNull();
    await expect
      .element(screen.getByText("You can't connect a computer without signing in."))
      .toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Sign in to Silan Connect" }));
    expect(onSignIn).toHaveBeenCalledOnce();

    await userEvent.click(screen.getByRole("button", { name: "Explore first" }));
    expect(onBrowsePreview).toHaveBeenCalledOnce();
  });

  it("renders the in-place network error fallback with retry, browse-first, and pairing code entry", async () => {
    const onRetry = vi.fn();
    const onBrowsePreview = vi.fn();

    await using screen = await render(
      <HostedSignInPage loadFailed onRetry={onRetry} onBrowsePreview={onBrowsePreview} />,
      { router: "/" },
    );

    await expect
      .element(screen.getByRole("heading", { name: "Can't reach sign-in service" }))
      .toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledOnce();

    await userEvent.click(screen.getByRole("button", { name: "Explore first" }));
    expect(onBrowsePreview).toHaveBeenCalledOnce();

    await expect
      .element(screen.getByRole("button", { name: "Connect with pairing code" }))
      .toBeVisible();
  });
});
