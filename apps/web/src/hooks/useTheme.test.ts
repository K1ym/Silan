import { describe, expect, it, vi } from "vite-plus/test";

vi.mock(import("../themeBackground"), () => ({
  applyThemeBackground: vi.fn(),
  startThemeBackground: () => () => {},
}));

import {
  getThemeSnapshot,
  readAppearanceModePreference,
  refreshTheme,
  setAppearanceMode,
  startThemeSync,
} from "./useTheme";

function setup(
  options: {
    prefersDark?: boolean;
    storage?: Record<string, string>;
  } = {},
) {
  const storage = new Map<string, string>(Object.entries(options.storage ?? {}));
  let prefersDark = options.prefersDark ?? false;
  let visibilityState: DocumentVisibilityState = "visible";
  const mqListeners = new Set<() => void>();
  const classes = new Set<string>();
  const rootProps = new Map<string, string>();
  const setDesktopTheme = vi.fn(async () => {});

  const mediaQueryList = {
    media: "(prefers-color-scheme: dark)",
    get matches() {
      return prefersDark;
    },
    addEventListener: (_type: string, listener: () => void) => {
      mqListeners.add(listener);
    },
    removeEventListener: (_type: string, listener: () => void) => {
      mqListeners.delete(listener);
    },
  };

  const docTarget = new EventTarget();
  const documentElement = {
    dataset: {} as Record<string, string | undefined>,
    classList: {
      add: (name: string) => void classes.add(name),
      remove: (name: string) => void classes.delete(name),
      toggle: (name: string, force?: boolean) => {
        const next = force ?? !classes.has(name);
        if (next) classes.add(name);
        else classes.delete(name);
        return next;
      },
      contains: (name: string) => classes.has(name),
    },
    style: {
      backgroundColor: "",
      setProperty: (name: string, value: string) => {
        rootProps.set(name, value);
      },
      removeProperty: (name: string) => {
        rootProps.delete(name);
      },
    },
    offsetHeight: 0,
  };
  const body = { style: { backgroundColor: "#ffffff" } };
  const meta = {
    content: "#ffffff",
    setAttribute(_name: string, value: string) {
      this.content = value;
    },
  };

  const fakeDocument = Object.assign(docTarget, {
    get visibilityState() {
      return visibilityState;
    },
    documentElement,
    body,
    head: { append: () => {} },
    createElement: () => meta,
    querySelector: () => null,
    querySelectorAll: (selector: string) => (selector === 'meta[name="theme-color"]' ? [meta] : []),
  });

  const fakeWindow = Object.assign(new EventTarget(), {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
      removeItem: (key: string) => {
        storage.delete(key);
      },
    },
    matchMedia: () => mediaQueryList,
    desktopBridge: { setTheme: setDesktopTheme },
    requestAnimationFrame: (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    },
  });

  vi.stubGlobal("window", fakeWindow);
  vi.stubGlobal("document", fakeDocument);
  vi.stubGlobal("requestAnimationFrame", fakeWindow.requestAnimationFrame);
  vi.stubGlobal("getComputedStyle", (el: unknown) => ({
    backgroundColor:
      el === body ? body.style.backgroundColor : documentElement.style.backgroundColor,
    getPropertyValue: (name: string) => rootProps.get(name) ?? "",
  }));

  refreshTheme();

  return {
    classes,
    rootProps,
    meta,
    setDesktopTheme,
    setSystemDark(next: boolean, notify = true) {
      prefersDark = next;
      if (notify) {
        for (const listener of mqListeners) listener();
      }
    },
    setVisibility(next: DocumentVisibilityState) {
      visibilityState = next;
      fakeDocument.dispatchEvent(new Event("visibilitychange"));
    },
    [Symbol.dispose]() {
      vi.unstubAllGlobals();
    },
  };
}

describe("useTheme system appearance sync", () => {
  it("switches light and dark automatically when no React component subscribes to useTheme", () => {
    using env = setup({ prefersDark: false });
    const stop = startThemeSync();
    using _stop = { [Symbol.dispose]: stop };

    expect(env.classes.has("dark")).toBe(false);
    expect(getThemeSnapshot().resolvedTheme).toBe("light");
    expect(env.setDesktopTheme).toHaveBeenCalledWith("system");

    env.setSystemDark(true);
    expect(env.classes.has("dark")).toBe(true);
    expect(getThemeSnapshot().resolvedTheme).toBe("dark");

    env.setSystemDark(false);
    expect(env.classes.has("dark")).toBe(false);
    expect(getThemeSnapshot().resolvedTheme).toBe("light");
  });

  it("catches up on visibilitychange when a backgrounded tab missed a system theme change", () => {
    using env = setup({ prefersDark: false });
    const stop = startThemeSync();
    using _stop = { [Symbol.dispose]: stop };

    env.setVisibility("hidden");
    env.setSystemDark(true, false);
    expect(env.classes.has("dark")).toBe(false);

    env.setVisibility("visible");
    expect(env.classes.has("dark")).toBe(true);
    expect(getThemeSnapshot().resolvedTheme).toBe("dark");
  });

  it("keeps system mode for stale non-Silan theme ids while respecting explicit light and dark", () => {
    using env = setup({
      prefersDark: true,
      storage: { "t3code:theme": "t3-chat" },
    });
    const stop = startThemeSync();
    using _stop = { [Symbol.dispose]: stop };

    expect(readAppearanceModePreference("t3-chat")).toBe("system");
    expect(env.classes.has("dark")).toBe(true);

    expect(setAppearanceMode("light")).toBe(true);
    expect(env.classes.has("dark")).toBe(false);
    expect(env.setDesktopTheme).toHaveBeenLastCalledWith("light");

    expect(setAppearanceMode("system")).toBe(true);
    expect(env.classes.has("dark")).toBe(true);
    expect(env.setDesktopTheme).toHaveBeenLastCalledWith("system");
  });
});
