import { observeResize } from "./observeResize";

export type HorizontalScrollFadeState = "none" | "left" | "right" | "both";

const DEFAULT_OVERFLOW_THRESHOLD_PX = 1;

/** Derives which horizontal edges have hidden overflow content to fade. */
export function resolveHorizontalScrollFade(input: {
  readonly scrollLeft: number;
  readonly clientWidth: number;
  readonly scrollWidth: number;
  readonly thresholdPx?: number;
}): HorizontalScrollFadeState {
  const threshold = input.thresholdPx ?? DEFAULT_OVERFLOW_THRESHOLD_PX;
  const maxScroll = input.scrollWidth - input.clientWidth;
  if (input.clientWidth <= 0 || maxScroll <= threshold) {
    return "none";
  }
  const offset = Math.min(maxScroll, Math.max(0, Math.abs(input.scrollLeft)));
  const hasLeft = offset > threshold;
  const hasRight = offset < maxScroll - threshold;
  if (hasLeft && hasRight) return "both";
  if (hasLeft) return "left";
  if (hasRight) return "right";
  return "none";
}

/** Selectors for horizontally scrollable containers that display static edge fade masks. */
const HORIZONTAL_SCROLL_FADE_SELECTOR = [
  "[data-h-scroll-fade]",
  ".chat-markdown pre",
  "[data-silan-thought-prose] pre",
  ".chat-markdown-mermaid",
  '[data-slot="table-container"]',
  ".stbl__scroll",
  ".db__table-wrap",
  ".db__views",
  ".board",
  "pre.block__editable",
].join(", ");

const SHADOW_HOST_SELECTOR = "diffs-container, [data-diff-preview-host]";
const SHADOW_CODE_SELECTOR = "[data-code]";

interface HorizontalScrollFadeBinding {
  readonly update: () => void;
  readonly cleanup: () => void;
}

function createHorizontalScrollFadeBinding(element: HTMLElement): HorizontalScrollFadeBinding {
  let lastState: HorizontalScrollFadeState | null = null;
  let observedChild: Element | null = null;
  let unobserveChild: (() => void) | null = null;

  const update = () => {
    const nextChild = element.firstElementChild;
    if (nextChild !== observedChild) {
      unobserveChild?.();
      observedChild = nextChild;
      unobserveChild = observedChild ? observeResize(observedChild, update) : null;
    }
    const next = resolveHorizontalScrollFade({
      scrollLeft: element.scrollLeft,
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
    });
    if (next === lastState) return;
    lastState = next;
    if (next === "none") {
      delete element.dataset.scrollFade;
    } else {
      element.dataset.scrollFade = next;
    }
  };

  const unobserveSelf = observeResize(element, update);
  update();

  const onScroll = () => update();
  element.addEventListener("scroll", onScroll, { passive: true });

  return {
    update,
    cleanup: () => {
      element.removeEventListener("scroll", onScroll);
      unobserveSelf();
      unobserveChild?.();
      if (lastState !== null && lastState !== "none") {
        delete element.dataset.scrollFade;
      }
    },
  };
}

/**
 * Watches a root document/container for matching horizontal scroll regions (including open
 * `@pierre/diffs` Shadow DOM `[data-code]` blocks) and binds static edge-fade masks automatically.
 */
export function observeHorizontalScrollFades(root: Document | HTMLElement = document): () => void {
  const bindings = new Map<HTMLElement, HorizontalScrollFadeBinding>();
  const shadowObservers = new Map<ShadowRoot, MutationObserver>();
  const pendingHostChecks = new Set<HTMLElement>();
  let disposed = false;

  const attachElement = (el: HTMLElement) => {
    const existing = bindings.get(el);
    if (existing) {
      existing.update();
      return;
    }
    bindings.set(el, createHorizontalScrollFadeBinding(el));
  };

  const attachShadowRoot = (shadow: ShadowRoot) => {
    if (shadowObservers.has(shadow)) return;
    const scanShadow = () => {
      for (const el of shadow.querySelectorAll<HTMLElement>(SHADOW_CODE_SELECTOR)) {
        attachElement(el);
      }
    };
    scanShadow();
    const observer = new MutationObserver(scanShadow);
    observer.observe(shadow, { childList: true, subtree: true });
    shadowObservers.set(shadow, observer);
  };

  const inspectShadowHost = (host: HTMLElement) => {
    if (host.shadowRoot) {
      attachShadowRoot(host.shadowRoot);
      return;
    }
    if (pendingHostChecks.has(host)) return;
    pendingHostChecks.add(host);
    // React ref callbacks and custom-element upgrades may attach shadowRoot right after insertion.
    queueMicrotask(() => {
      pendingHostChecks.delete(host);
      if (disposed || !host.isConnected) return;
      if (host.shadowRoot) {
        attachShadowRoot(host.shadowRoot);
      } else if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => {
          if (!disposed && host.isConnected && host.shadowRoot) {
            attachShadowRoot(host.shadowRoot);
          }
        });
      }
    });
  };

  const scanNode = (node: Node) => {
    if (!(node instanceof HTMLElement)) return;
    if (node.matches(HORIZONTAL_SCROLL_FADE_SELECTOR)) {
      attachElement(node);
    }
    if (node.shadowRoot) {
      attachShadowRoot(node.shadowRoot);
    } else if (node.matches(SHADOW_HOST_SELECTOR)) {
      inspectShadowHost(node);
    }
    for (const match of node.querySelectorAll<HTMLElement>(HORIZONTAL_SCROLL_FADE_SELECTOR)) {
      attachElement(match);
    }
    for (const host of node.querySelectorAll<HTMLElement>(SHADOW_HOST_SELECTOR)) {
      inspectShadowHost(host);
    }
  };

  const refreshNearestBound = (node: Node) => {
    const el = node instanceof HTMLElement ? node : node.parentElement;
    if (!el) return;
    const match = el.closest<HTMLElement>(HORIZONTAL_SCROLL_FADE_SELECTOR);
    if (match) {
      bindings.get(match)?.update();
    }
  };

  const pruneDisconnected = () => {
    for (const [el, binding] of bindings) {
      if (!el.isConnected) {
        binding.cleanup();
        bindings.delete(el);
      }
    }
    for (const [shadow, observer] of shadowObservers) {
      if (!shadow.host.isConnected) {
        observer.disconnect();
        shadowObservers.delete(shadow);
      }
    }
  };

  const target = root instanceof Document ? root.body : root;
  if (!target) return () => {};

  scanNode(target);

  const observer = new MutationObserver((mutations) => {
    let hadRemovals = false;
    for (const mutation of mutations) {
      for (const added of mutation.addedNodes) {
        scanNode(added);
      }
      if (mutation.removedNodes.length > 0) {
        hadRemovals = true;
      }
      refreshNearestBound(mutation.target);
    }
    if (hadRemovals) {
      pruneDisconnected();
    }
  });
  observer.observe(target, { childList: true, subtree: true });

  return () => {
    disposed = true;
    observer.disconnect();
    pendingHostChecks.clear();
    for (const shadowObserver of shadowObservers.values()) {
      shadowObserver.disconnect();
    }
    shadowObservers.clear();
    for (const binding of bindings.values()) {
      binding.cleanup();
    }
    bindings.clear();
  };
}
