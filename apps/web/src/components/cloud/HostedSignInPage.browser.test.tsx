import { userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { HostedSignInPage } from "./HostedSignInPage";

describe("HostedSignInPage", () => {
  it("renders the painting panel, inline sign-in slot, language toggle, and desktop download link", async () => {
    await using screen = await render(
      <HostedSignInPage
        renderSignIn={() => (
          <div data-testid="clerk-inline-signin">
            <button type="button">Continue with GitHub</button>
          </div>
        )}
      />,
      { router: "/" },
    );

    const img = screen.getByRole("img", { name: "Hands holding forget-me-not, oil on canvas" });
    await expect.element(img).toBeVisible();
    expect(img.element().getAttribute("src")).toBe("/hands.webp");
    await expect.element(screen.getByTestId("clerk-inline-signin")).toBeVisible();
    await expect.element(screen.getByRole("link", { name: "Download desktop app" })).toBeVisible();
    await expect
      .element(screen.getByText("Conversations and files stay only on your own computer"))
      .toBeVisible();
  });

  it("renders the in-place network error fallback with retry, download, and pairing code entry", async () => {
    const onRetry = vi.fn();

    await using screen = await render(<HostedSignInPage loadFailed onRetry={onRetry} />, {
      router: "/",
    });

    await expect
      .element(screen.getByRole("heading", { name: "Can't reach sign-in service" }))
      .toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledOnce();
    await expect.element(screen.getByRole("link", { name: "Download desktop app" })).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Connect with pairing code" }))
      .toBeVisible();
  });
});
