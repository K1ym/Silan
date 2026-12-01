import type { AnyRouter } from "@tanstack/react-router";
import { msg } from "gt-react";

import {
  dispatchCommandPalette,
  isCommandPaletteMounted,
  useCommandPaletteStore,
} from "../commandPaletteStore";
import { overlayModeForCommand } from "../components/CommandPalette.logic";
import { APPEARANCE_OPTIONS, notifyThemeSaveFailure } from "../components/CommandPaletteThemeItems";
import {
  getAppModalReturnThreadTarget,
  isAppModalPage,
} from "../components/sidebar/mainAppLocation";
import { toastManager } from "../components/ui/toast";
import { getThemeSnapshot, setAppearanceMode } from "../hooks/useTheme";
import { m } from "../i18n/messages";
import { isTerminalFocused } from "../lib/terminalFocus";
import { isMacPlatform } from "../lib/utils";
import { selectActiveRightPanel, useRightPanelStore } from "../rightPanelStore";
import { type CommandHandler, type CommandScopeOptions, registerCommands } from "./dispatcher";
import {
  canToggleSilanInbox,
  isSilanSurfaceRoute,
  openSilanHome,
  startNewSilanTopic,
  toggleSilanInbox,
} from "./silanShortcutNavigation";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";
import { resolveThreadRouteTarget } from "../threadRoutes";

function consume(event: KeyboardEvent): void {
  event.preventDefault();
  event.stopPropagation();
}

const toggleOverlay =
  (command: Parameters<typeof overlayModeForCommand>[0]): CommandHandler =>
  (event) => {
    const mode = overlayModeForCommand(command);
    if (mode === null) return false;
    consume(event);
    dispatchCommandPalette({ _tag: "ToggleMode", mode });
  };

/**
 * Palette, theme and usage shortcuts. They read the route, panels and theme
 * when the key is pressed, and are live only while the palette is mounted.
 */
export function installCommandPaletteCommands(
  router: AnyRouter,
  options: Pick<CommandScopeOptions, "keybindings"> = {},
): () => void {
  const readRouteTarget = () => {
    const pathname = router.state.location?.pathname ?? router.state.matches.at(-1)?.pathname ?? "";
    return isAppModalPage(pathname)
      ? getAppModalReturnThreadTarget()
      : resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
  };
  const isSilanSurface = () => isSilanSurfaceRoute(router);
  const readRouteThreadRef = () => {
    const target = readRouteTarget();
    return target?.kind === "server" ? target.threadRef : null;
  };
  const toggleThreadOverlay =
    (command: Parameters<typeof overlayModeForCommand>[0]): CommandHandler =>
    (event) => {
      if (isSilanSurface()) return false;
      return toggleOverlay(command)(event);
    };

  // A child search (files, contents) goes back to the palette on Escape before
  // its own widgets or the dialog can treat the key as a close.
  const disposeEscape = registerCommands(
    {},
    {
      capture: true,
      when: isCommandPaletteMounted,
      onKeyDown: (event) => {
        if (event.isComposing || event.keyCode === 229 || event.key !== "Escape") return false;
        const { open, mode } = useCommandPaletteStore.getState();
        if (!open || mode === "command") return false;
        consume(event);
        dispatchCommandPalette({ _tag: "BackToCommand" });
      },
    },
  );

  const openSilan =
    (action: "open" | "new"): CommandHandler =>
    (event) => {
      consume(event);
      if (event.repeat) return;
      if (action === "new") {
        startNewSilanTopic(router);
        return;
      }
      openSilanHome(router);
    };

  const disposeCommands = registerCommands(
    {
      "appearance.cycle": (event) => {
        consume(event);
        if (event.repeat) return;
        const { appearanceMode } = getThemeSnapshot();
        const index = APPEARANCE_OPTIONS.findIndex((option) => option.mode === appearanceMode);
        const nextMode = APPEARANCE_OPTIONS[(index + 1) % APPEARANCE_OPTIONS.length]!.mode;
        if (!setAppearanceMode(nextMode)) {
          notifyThemeSaveFailure();
          return;
        }
        toastManager.add({
          id: "appearance-cycle",
          title: m(
            msg(
              "{mode, select, system {Appearance: System} light {Appearance: Light} other {Appearance: Dark}}",
            ),
            { mode: nextMode },
          ),
          timeout: 1500,
        });
      },
      "silan.open": openSilan("open"),
      "silan.new": openSilan("new"),
      "usage.open": (event) => {
        consume(event);
        dispatchCommandPalette({ _tag: "SetOpen", open: false });
        void router.navigate({ to: "/settings/usage" });
      },
      "commandPalette.toggle": toggleOverlay("commandPalette.toggle"),
      "filePicker.toggle": toggleThreadOverlay("filePicker.toggle"),
      "projectSearch.toggle": toggleThreadOverlay("projectSearch.toggle"),
    },
    {
      ...options,
      when: isCommandPaletteMounted,
      onKeyDown: (event) => {
        if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return false;
        if (isTerminalFocused()) return false;
        const mac = isMacPlatform(navigator.platform);
        const mod = mac ? event.metaKey : event.ctrlKey;
        const otherMod = mac ? event.ctrlKey : event.metaKey;
        if (!mod || otherMod || event.altKey || !event.shiftKey) return false;
        if (event.key.toLowerCase() !== "i") return false;
        if (!canToggleSilanInbox(router)) return false;
        consume(event);
        if (!event.repeat) toggleSilanInbox(router);
      },
      context: () => {
        const threadRef = readRouteThreadRef();
        return {
          silanSurface: isSilanSurface(),
          terminalOpen: threadRef
            ? selectThreadTerminalUiState(
                useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
                threadRef,
              ).terminalOpen
            : false,
          previewOpen: threadRef
            ? selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, threadRef) ===
              "preview"
            : false,
          usagePageOpen:
            router.state.location.pathname === "/settings/usage" ||
            router.state.location.pathname === "/usage",
        };
      },
    },
  );

  return () => {
    disposeEscape();
    disposeCommands();
  };
}
