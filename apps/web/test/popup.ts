import { expect, vi } from "vite-plus/test";
import { userEvent, type Locator } from "vite-plus/test/browser";

const POPUP_SELECTOR = '[data-slot="menu-popup"], [data-slot="select-popup"]';

/** Finishes finite running CSS transitions so Playwright clicks do not stall on slow frames. */
export function finishRunningAnimations(element: Element): void {
  for (const animation of element.getAnimations({ subtree: true })) {
    if (animation.playState !== "running") continue;
    const timing = animation.effect?.getComputedTiming();
    if (timing && !Number.isFinite(timing.activeDuration)) continue;
    try {
      animation.finish();
    } catch {
      // Ignore animations that already finished between inspection and finish().
    }
  }
}

export async function waitForSettledPopup(locator: Locator): Promise<void> {
  await expect.element(locator).toBeVisible();
  await vi.waitFor(() => {
    const element = locator.element();
    expect(element.hasAttribute("data-starting-style")).toBe(false);
    expect(element.hasAttribute("data-ending-style")).toBe(false);
  });
  finishRunningAnimations(locator.element());
}

export async function clickPopupItem(item: Locator): Promise<void> {
  await expect.element(item).toBeVisible();
  await vi.waitFor(() => {
    const popup = item.element().closest(POPUP_SELECTOR);
    expect(popup?.hasAttribute("data-starting-style") ?? false).toBe(false);
    expect(popup?.hasAttribute("data-ending-style") ?? false).toBe(false);
  });
  const popup = item.element().closest(POPUP_SELECTOR);
  if (popup) finishRunningAnimations(popup);
  await userEvent.click(item);
}
