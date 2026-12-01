import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import * as Schema from "effect/Schema";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { useLocation, useRouter, type AnyRouter } from "@tanstack/react-router";

import { moveWorkspaceFocus, workspaceAreaProps } from "../lib/workspaceFocus";
import { isCommandPaletteOpen } from "../commandPaletteBus";
import { isElectron } from "../env";
import {
  releaseThreadUndoShortcut,
  threadUndoClaimsShortcut,
  undoLatestThreadAction,
} from "../hooks/showThreadUndoNotice";
import { getLocalStorageItem, removeLocalStorageItem } from "../hooks/useLocalStorage";
import {
  isRichTextBoldShortcut,
  isSidebarToggleShortcut,
  resolveShortcutCommand,
  shortcutLabelForCommand,
} from "../keybindings";
import { isEditableFocused } from "../lib/editableFocus";
import { isPreviewFocused } from "../lib/previewFocus";
import { isTerminalFocused } from "../lib/terminalFocus";
import { isModelPickerOpen } from "../modelPickerVisibility";
import { selectActiveRightPanel, useRightPanelStore } from "../rightPanelStore";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";
import { cn, isMacPlatform } from "../lib/utils";
import { primaryServerKeybindingsAtom } from "../state/server";
import { useEnvironmentIdentificationMode } from "../hooks/useSettings";
import {
  PanelAnimationSuppressionProvider,
  usePanelAnimationSettings,
  usePanelNavigationSuppression,
  useSilanShellMotion,
} from "../panelAnimations";
import { observeResize } from "../lib/observeResize";
import { BackgroundThreadAnnouncer } from "./BackgroundThreadAnnouncer";
import { HistorySwipeNavigation } from "./HistorySwipeNavigation";
import ThreadSidebar from "./Sidebar";
import { SidebarBrandWidthProbe } from "./sidebar/SidebarChrome";
import { isAppModalPage } from "./sidebar/mainAppLocation";
import type { SidebarRouteReveal } from "./sidebar/routeReveal";
import { useSidebarStageBackdropVariant } from "./SidebarStageBackdrop";
import {
  clampThreadSidebarWidth,
  resolveInitialThreadSidebarWidth,
  resolveThreadSidebarMaximumWidth,
  resolveThreadSidebarMinimumWidth,
  THREAD_MAIN_CONTENT_MIN_WIDTH,
  THREAD_SIDEBAR_WIDTH_STORAGE_KEY,
} from "./threadSidebarWidth";
import {
  Sidebar,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
  useMobileSidebarSheetMounted,
  useSidebar,
  useSidebarVisibility,
} from "./ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { registerCommands, registerMenuAction } from "../shortcuts/dispatcher";
import { resolveThreadRouteRef } from "../threadRoutes";

const MACOS_TRAFFIC_LIGHTS_LEFT_INSET = "var(--desktop-window-controls-inset, 90px)";

function subscribeToViewportWidth(onChange: () => void): () => void {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
}

function readViewportWidth(): number {
  return window.innerWidth;
}

// Cache the synchronous fullscreen IPC read until subscription.
let windowFullscreenSnapshot: boolean | null = null;

function macosDesktopBridge() {
  if (!isElectron || !isMacPlatform(navigator.platform)) return null;
  return window.desktopBridge ?? null;
}

function subscribeToWindowFullscreen(onChange: () => void): () => void {
  const bridge = macosDesktopBridge();
  if (
    typeof bridge?.getWindowFullscreenState !== "function" ||
    typeof bridge.onWindowFullscreenStateChange !== "function"
  ) {
    return () => {};
  }
  const unsubscribe = bridge.onWindowFullscreenStateChange((fullscreen) => {
    windowFullscreenSnapshot = fullscreen;
    onChange();
  });
  // The window may have changed state between the first render and this subscription.
  windowFullscreenSnapshot = bridge.getWindowFullscreenState();
  return () => {
    unsubscribe();
    windowFullscreenSnapshot = null;
  };
}

function readWindowFullscreen(): boolean {
  if (windowFullscreenSnapshot === null) {
    const getWindowFullscreenState = macosDesktopBridge()?.getWindowFullscreenState;
    windowFullscreenSnapshot =
      typeof getWindowFullscreenState === "function" ? getWindowFullscreenState() : false;
  }
  return windowFullscreenSnapshot;
}

/** A replacement for the thread sidebar: an always-visible rail beside a collapsible panel. */
export interface AppSidebarShell {
  readonly label: string;
  readonly rail: ReactNode;
  readonly sidebar: ReactNode;
  readonly triggerBadge?: ReactNode;
  readonly mobileMediaQuery?: string;
  readonly resolveDefaultWidth?: (viewportWidth: number) => number;
  readonly defaultWidth: number;
  readonly widthStorageKey: string;
}

function resolveInitialSidebarWidth(stored: number | null, shell: AppSidebarShell | undefined) {
  return stored === null && shell ? shell.defaultWidth : resolveInitialThreadSidebarWidth(stored);
}

function readInitialThreadSidebarWidth(shell: AppSidebarShell | undefined): number {
  try {
    return resolveInitialSidebarWidth(
      getLocalStorageItem(
        shell?.widthStorageKey ?? THREAD_SIDEBAR_WIDTH_STORAGE_KEY,
        Schema.Finite,
      ),
      shell,
    );
  } catch (error) {
    console.error("Could not read persisted thread sidebar width.", error);
    return resolveInitialSidebarWidth(null, shell);
  }
}

function readUsagePageOpen(router: AnyRouter) {
  return (
    router.state.location.pathname === "/settings/usage" ||
    router.state.location.pathname === "/usage"
  );
}

function isKeybindingCaptureTarget(event: KeyboardEvent) {
  return event.target instanceof HTMLElement && event.target.closest("[data-keybinding-capture]");
}

function readRoutePanelsOpen(router: AnyRouter) {
  const routeThreadRef = resolveThreadRouteRef(router.state.matches.at(-1)?.params ?? {});
  if (!routeThreadRef) return { terminalOpen: false, previewOpen: false };
  return {
    terminalOpen: selectThreadTerminalUiState(
      useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
      routeThreadRef,
    ).terminalOpen,
    previewOpen:
      selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, routeThreadRef) ===
      "preview",
  };
}

export function registerNavigationHistoryCommands(router: AnyRouter): () => void {
  return registerCommands(
    {
      "navigation.back": (event) => {
        event.preventDefault();
        event.stopPropagation();
        window.history.back();
      },
      "navigation.forward": (event) => {
        event.preventDefault();
        event.stopPropagation();
        window.history.forward();
      },
    },
    {
      when: (event) => !isKeybindingCaptureTarget(event),
      context: () => ({
        ...readRoutePanelsOpen(router),
        usagePageOpen: readUsagePageOpen(router),
      }),
    },
  );
}

// Capture phase, so F6 also leaves widgets that swallow keys, such as the terminal.
function registerWorkspaceFocusCommands(router: AnyRouter): () => void {
  const move = (direction: 1 | -1) => (event: KeyboardEvent) => {
    if (event.isComposing) return false;
    // Inside a dialog the move is refused, but the key is still consumed.
    event.preventDefault();
    event.stopPropagation();
    moveWorkspaceFocus(direction);
  };
  const disposers = [
    registerCommands(
      { "workspace.focusNext": move(1), "workspace.focusPrevious": move(-1) },
      {
        capture: true,
        when: (event) => !isKeybindingCaptureTarget(event),
        context: () => readRoutePanelsOpen(router),
      },
    ),
    // A focused desktop browser forwards the keys; its renderer focus is stale.
    registerMenuAction("workspace.focusNext", () => moveWorkspaceFocus(1, "panel")),
    registerMenuAction("workspace.focusPrevious", () => moveWorkspaceFocus(-1, "panel")),
  ];
  return () => {
    for (const dispose of disposers) dispose();
  };
}

// Escape leaves the pull requests page when no scope (a selection, a dialog,
// a drag) claimed it, so it observes after every other scope.
function registerPullRequestsEscapeCommand(router: AnyRouter): () => void {
  return registerCommands(
    {},
    {
      observe: (event, consumed) => {
        if (consumed || event.repeat || event.isComposing || event.key !== "Escape") return;
        if (router.state.location.pathname !== "/pull-requests") return;
        event.preventDefault();
        const activeElement = document.activeElement;
        if (activeElement instanceof HTMLElement) activeElement.blur();
        if (router.state.location.state.__TSR_index !== 0) {
          window.history.back();
          return;
        }
        void router.navigate({ to: "/" });
      },
    },
  );
}

const MODIFIER_KEYS = new Set(["Alt", "Control", "Meta", "Shift"]);

// A held key undoes once. Module state: undoing an archive navigates, and the
// hold must survive whatever that re-renders.
let heldUndoKey: string | null = null;

// Undoes the thread actions in the sidebar's notice. Settings and Usage own
// mod+z while open. Captured so mod+z reaches it before the composer's own
// undo handler consumes the key.
function registerThreadUndoCommands(
  router: AnyRouter,
  readSidebarVisible: () => boolean,
): () => void {
  const threadSidebarShown = () => !isAppModalPage(router.state.location.pathname);
  const unregister = registerCommands(
    {},
    {
      capture: true,
      when: threadSidebarShown,
      onKeyDown: (event) => {
        // Cancel a held key's repeats so they cannot fall through to the
        // editor's own undo, even after the last notice is gone.
        if (event.repeat) {
          if (event.code !== heldUndoKey) return false;
          event.preventDefault();
          event.stopPropagation();
          return true;
        }
        // A modifier tapped mid-hold leaves the held key repeating.
        if (!MODIFIER_KEYS.has(event.key)) heldUndoKey = null;
        const command = resolveShortcutCommand(
          event,
          appAtomRegistry.get(primaryServerKeybindingsAtom),
          {
            context: {
              terminalFocus: isTerminalFocused(),
              previewFocus: isPreviewFocused(),
              ...readRoutePanelsOpen(router),
              // A collapsed sidebar hides the notice, so text fields keep their own undo.
              editableFocus:
                isEditableFocused(event.target) &&
                !(readSidebarVisible() && threadUndoClaimsShortcut()),
              modelPickerOpen: isModelPickerOpen(),
            },
          },
        );
        if (command !== "thread.undo") {
          if (!MODIFIER_KEYS.has(event.key)) releaseThreadUndoShortcut();
          return false;
        }
        if (isCommandPaletteOpen() || isModelPickerOpen()) return false;
        if (!undoLatestThreadAction()) return false;
        heldUndoKey = event.code;
        event.preventDefault();
        event.stopPropagation();
        return true;
      },
    },
  );
  // Pastes from a menu, dictation and drops edit text without a keypress.
  const onInput = () => {
    if (threadSidebarShown()) releaseThreadUndoShortcut();
  };
  window.addEventListener("input", onInput, true);
  return () => {
    unregister();
    window.removeEventListener("input", onInput, true);
  };
}

/** Keyboard and menu commands that live as long as the app shell. */
function registerAppShellCommands(router: AnyRouter, shellElement: Element): () => void {
  // The provider mirrors the visibility it renders onto its wrapper, so the
  // committed state is readable when a key arrives.
  const readSidebarVisible = () =>
    shellElement.closest('[data-slot="sidebar-wrapper"]')?.getAttribute("data-sidebar-state") ===
    "expanded";
  const disposers = [
    registerThreadUndoCommands(router, readSidebarVisible),
    registerNavigationHistoryCommands(router),
    registerWorkspaceFocusCommands(router),
    registerPullRequestsEscapeCommand(router),
    registerMenuAction("open-settings", () => {
      if (!/^\/settings(\/|$)/.test(router.state.location.pathname))
        void router.navigate({ to: "/settings" });
    }),
  ];
  return () => {
    for (const dispose of disposers) dispose();
  };
}

function SidebarControl({
  showSidebar,
  hasRail,
  triggerBadge,
}: {
  readonly showSidebar: boolean;
  readonly hasRail: boolean;
  readonly triggerBadge?: ReactNode;
}) {
  const gt = useGT();
  const router = useRouter();
  const usagePageOpen = useLocation({
    select: (location) => location.pathname === "/settings/usage" || location.pathname === "/usage",
  });
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const { toggleSidebar } = useSidebar();
  const mobileSidebarSheetMounted = useMobileSidebarSheetMounted();
  const isSidebarVisible = useSidebarVisibility();
  const environmentIdentificationMode = useEnvironmentIdentificationMode();
  const stageBackdropVariant = useSidebarStageBackdropVariant(environmentIdentificationMode);
  const shortcutLabel = shortcutLabelForCommand(keybindings, "sidebar.toggle", {
    context: { usagePageOpen },
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window keydown listener that toggles the sidebar on its shortcut
  useEffect(() => {
    // A hidden sidebar would still save the toggle, so the shortcut does nothing without one.
    if (!showSidebar) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (
        event.target instanceof HTMLElement &&
        event.target.closest("[data-keybinding-capture]")
      ) {
        return;
      }
      if (
        isRichTextBoldShortcut(event, window.getSelection()) &&
        event.target instanceof HTMLElement &&
        event.target.closest('[data-composer-rich-text="true"]')
      ) {
        // The rich-text composer claims Mod+B only to bold selected text;
        // the toggle stays available everywhere else.
        return;
      }
      if (
        !isSidebarToggleShortcut(event, keybindings, {
          context: {
            terminalFocus: isTerminalFocused(),
            previewFocus: isPreviewFocused(),
            ...readRoutePanelsOpen(router),
            usagePageOpen,
          },
        })
      )
        return;

      event.preventDefault();
      event.stopPropagation();
      toggleSidebar();
    };

    window.addEventListener("keydown", onKeyDown, true);
    const unsubscribe = window.desktopBridge?.onMenuAction((action) => {
      if (action === "sidebar.toggle") toggleSidebar();
    });
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      unsubscribe?.();
    };
  }, [keybindings, router, showSidebar, toggleSidebar, usagePageOpen]);

  // The control lives as long as the shell, so it carries the shell's commands. Created
  // once so re-renders never re-register them.
  const [appShellCommandsRef] = useState(
    () => (node: HTMLDivElement | null) =>
      node === null ? undefined : registerAppShellCommands(router, node),
  );

  return (
    <div
      ref={appShellCommandsRef}
      className={cn(
        "pointer-events-none fixed left-[var(--workspace-controls-left)] top-[var(--workspace-controls-top)] z-50 ml-px flex h-[var(--workspace-topbar-height)] items-center",
        mobileSidebarSheetMounted && "hidden",
      )}
      data-sidebar-control=""
    >
      {showSidebar ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <SidebarTrigger
                variant={isSidebarVisible && stageBackdropVariant ? "media-navigation" : "ghost"}
                badge={triggerBadge}
                className={cn(
                  "pointer-events-auto",
                  isSidebarVisible && stageBackdropVariant && "relative top-auto translate-y-0",
                  hasRail && "md:hidden",
                )}
                aria-label={gt("Toggle main sidebar")}
              />
            }
          />
          <TooltipPopup side="bottom">
            {shortcutLabel
              ? gt("Toggle main sidebar ({shortcut})", { shortcut: shortcutLabel })
              : gt("Toggle main sidebar")}
          </TooltipPopup>
        </Tooltip>
      ) : null}
    </div>
  );
}

function readTranslateX(element: HTMLElement): number {
  const transform = getComputedStyle(element).transform;
  if (!transform || transform === "none") return 0;
  return new DOMMatrixReadOnly(transform).m41;
}

/**
 * FLIP-slides Silan's main paper on desktop sidebar toggles so layout commits once and only
 * transform animates. The paper is already in its new place when the state effect runs, so its
 * resting left edge is tracked continuously and the slide starts from its resize callback.
 */
function SilanShellFlipMotion({
  wrapperRef,
}: {
  readonly wrapperRef: RefObject<HTMLDivElement | null>;
}) {
  const { state, isMobile } = useSidebar();
  const { active } = useSilanShellMotion();
  const lastStateRef = useRef<typeof state | null>(null);
  const toggleAtRef = useRef<number | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- marks a pending sidebar toggle so only toggles (not drag-resizes) slide the paper
  useLayoutEffect(() => {
    if (lastStateRef.current !== null && lastStateRef.current !== state) {
      toggleAtRef.current = performance.now();
    }
    lastStateRef.current = state;
  }, [state]);

  // Passive on purpose: this is a child of the wrapper, so the wrapper ref is unset during layout effects.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks the routed paper's resting left edge and starts the pre-paint FLIP slide
  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper || isMobile) return;
    let inset: HTMLElement | null = null;
    let restingLeft = 0;
    let unsubscribe: (() => void) | null = null;
    const attach = () => {
      // A page kept alive behind Settings leaves a hidden inset beside the visible one.
      const insets = wrapper.querySelectorAll<HTMLElement>(":scope > [data-slot='sidebar-inset']");
      for (const candidate of insets) {
        children.observe(candidate, { attributes: true, attributeFilter: ["class"] });
      }
      const next =
        [...insets].find((candidate) => !candidate.classList.contains("hidden!")) ?? null;
      if (next === inset) return;
      unsubscribe?.();
      unsubscribe = null;
      inset = next;
      if (!next) return;
      restingLeft = next.getBoundingClientRect().left - readTranslateX(next);
      unsubscribe = observeResize(next, () => {
        const translateX = readTranslateX(next);
        const nextLeft = next.getBoundingClientRect().left - translateX;
        const deltaX = restingLeft + translateX - nextLeft;
        restingLeft = nextLeft;
        const toggleAt = toggleAtRef.current;
        if (toggleAt === null || performance.now() - toggleAt > 500) return;
        toggleAtRef.current = null;
        if (!active || Math.abs(deltaX) < 0.5) return;
        const root = getComputedStyle(document.documentElement);
        next.animate([{ transform: `translateX(${deltaX}px)` }, { transform: "none" }], {
          duration: Number.parseFloat(root.getPropertyValue("--silan-dur-drawer")) || 160,
          easing: root.getPropertyValue("--silan-ease-drawer").trim() || "ease-out",
        });
      });
    };
    const children = new MutationObserver(attach);
    children.observe(wrapper, { childList: true });
    attach();
    return () => {
      children.disconnect();
      unsubscribe?.();
    };
  }, [active, isMobile, wrapperRef]);

  return null;
}

export function AppSidebarLayout({
  children,
  showSidebar = true,
  shell,
}: {
  children: ReactNode;
  showSidebar?: boolean;
  shell?: AppSidebarShell;
}) {
  const gt = useGT();
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const sidebarLabel = shell?.label ?? gt("Threads");
  const sidebarArea = workspaceAreaProps("sidebar", 0, sidebarLabel);
  const [sidebarRouteReveal] = useState<SidebarRouteReveal>(() => ({
    observedKey: null,
    pendingKey: null,
  }));
  const { active: panelAnimationsActive, durationMs: panelAnimationDurationMs } =
    usePanelAnimationSettings();
  const pathname = useLocation({ select: (location) => location.pathname });
  const panelAnimationsSuppressed = usePanelNavigationSuppression(pathname);
  const routePanelAnimationsActive = panelAnimationsActive && !panelAnimationsSuppressed;
  const isMacosDesktop = isElectron && isMacPlatform(navigator.platform);
  const widthStorageKey = shell?.widthStorageKey ?? THREAD_SIDEBAR_WIDTH_STORAGE_KEY;
  const [hasCustomSidebarWidth, setHasCustomSidebarWidth] = useState(() => {
    try {
      return getLocalStorageItem(widthStorageKey, Schema.Finite) !== null;
    } catch {
      return false;
    }
  });
  const [sidebarWidth, setSidebarWidth] = useState(() => readInitialThreadSidebarWidth(shell));
  // A clamped drag may not change width, so viewport changes need a separate subscription.
  const viewportWidth = useSyncExternalStore(subscribeToViewportWidth, readViewportWidth);
  const [brandWidth, setBrandWidth] = useState(0);
  const sidebarMinimumWidth = resolveThreadSidebarMinimumWidth(brandWidth);
  const sidebarMaximumWidth = resolveThreadSidebarMaximumWidth(viewportWidth, sidebarMinimumWidth);
  const effectiveDesiredWidth =
    !hasCustomSidebarWidth && shell?.resolveDefaultWidth !== undefined
      ? shell.resolveDefaultWidth(viewportWidth)
      : sidebarWidth;
  const resetSidebarWidth = () => {
    try {
      removeLocalStorageItem(widthStorageKey);
    } catch (error) {
      console.error("Could not clear persisted thread sidebar width.", error);
    }
    setHasCustomSidebarWidth(false);
    setSidebarWidth(resolveInitialSidebarWidth(null, shell));
  };
  const isWindowFullscreen = useSyncExternalStore(
    subscribeToWindowFullscreen,
    readWindowFullscreen,
  );
  const windowControlsInsetStyle = (
    isMacosDesktop && !isWindowFullscreen
      ? { "--workspace-controls-left": MACOS_TRAFFIC_LIGHTS_LEFT_INSET }
      : {}
  ) as CSSProperties;
  const sidebarProviderStyle = {
    "--sidebar-width": `${clampThreadSidebarWidth(effectiveDesiredWidth, sidebarMinimumWidth, sidebarMaximumWidth)}px`,
    "--panel-animation-duration": `${panelAnimationDurationMs}ms`,
    ...windowControlsInsetStyle,
  } as CSSProperties;

  return (
    <PanelAnimationSuppressionProvider value={panelAnimationsSuppressed}>
      <SidebarProvider
        ref={wrapperRef}
        className={cn(
          "h-dvh! min-h-0!",
          // On >= 960px, tokens.css sets --workspace-titlebar-content-left to --workspace-gutter-start.
          !shell && "md:[--workspace-titlebar-content-left:var(--workspace-gutter-start)]!",
        )}
        mobileMediaQuery={shell?.mobileMediaQuery}
        data-silan-nested-shell={shell && showSidebar ? "" : undefined}
        data-panel-animations={routePanelAnimationsActive ? "true" : "false"}
        storageKey="chat_thread_sidebar_open"
        style={sidebarProviderStyle}
      >
        {shell && showSidebar ? <SilanShellFlipMotion wrapperRef={wrapperRef} /> : null}
        {showSidebar ? (
          <>
            {shell ? (
              shell.rail
            ) : (
              <SidebarBrandWidthProbe isElectron={isElectron} onWidthChange={setBrandWidth} />
            )}
            <Sidebar
              side="left"
              collapsible="offcanvas"
              data-app-sidebar=""
              data-silan-sidebar={shell ? "" : undefined}
              {...sidebarArea}
              role="navigation"
              aria-label={sidebarLabel}
              resizable={{
                maxWidth: sidebarMaximumWidth,
                minWidth: sidebarMinimumWidth,
                shouldAcceptWidth: ({ currentWidth, nextWidth, wrapper }) =>
                  nextWidth <= currentWidth ||
                  wrapper.clientWidth - nextWidth >= THREAD_MAIN_CONTENT_MIN_WIDTH,
                storageKey: widthStorageKey,
                onResize: (width) => {
                  setHasCustomSidebarWidth(true);
                  setSidebarWidth(width);
                },
              }}
              // The rail sits on the outer tray; the fixed sidebar starts right past its width.
              className={shell ? "md:left-(--silan-rail-width)" : undefined}
              style={windowControlsInsetStyle}
            >
              {shell ? shell.sidebar : <ThreadSidebar routeReveal={sidebarRouteReveal} />}
              <SidebarRail onDoubleClick={resetSidebarWidth} />
            </Sidebar>
          </>
        ) : null}
        {children}
        <BackgroundThreadAnnouncer />
        <SidebarControl
          showSidebar={showSidebar}
          hasRail={shell !== undefined}
          triggerBadge={shell?.triggerBadge}
        />
        {isElectron ? <HistorySwipeNavigation /> : null}
      </SidebarProvider>
    </PanelAnimationSuppressionProvider>
  );
}
