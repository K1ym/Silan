import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { formatFilePathForClipboard } from "@t3tools/client-runtime/media-actions";
import {
  AuthPreviewOperateScope,
  AuthTerminalOperateScope,
  type EnvironmentId,
  type ProjectId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import type { SilanWorkObjectId } from "@t3tools/contracts/silan/domain";
import { resolvePathLinkTarget } from "@t3tools/shared/fileLinks";
import { projectScriptCwd } from "@t3tools/shared/projectScripts";
import { resolveTerminalSessionLabel } from "@t3tools/shared/terminalLabelsCopy";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import {
  ArrowUpRightIcon,
  ChevronLeftIcon,
  Maximize2Icon,
  Minimize2Icon,
  XIcon,
} from "lucide-react";
import {
  type CSSProperties,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { isElectron } from "../../env";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import type { PreviewPanelInlineSize } from "../../hooks/usePreviewPanelInlineSize";
import { useResizableWidth } from "../../hooks/useResizableWidth";
import { useRightPanelSurfaceClose } from "../../hooks/useRightPanelSurfaceClose";
import { useStableCallback } from "../../hooks/useStableCallback";
import { resolveShortcutCommand } from "../../keybindings";
import { isEditableFocused } from "../../lib/editableFocus";
import { observeResize } from "../../lib/observeResize";
import { isPreviewFocused } from "../../lib/previewFocus";
import {
  focusActivePanelTerminal,
  focusTerminal,
  isTerminalFocused,
} from "../../lib/terminalFocus";
import { requestWorkspaceFocus } from "../../lib/workspaceFocus";
import { setActivePreviewTab, useThreadPreviewState } from "../../previewStateStore";
import {
  selectActiveRightPanelSurface,
  selectThreadRightPanelState,
  useRightPanelStore,
  type RightPanelSurface,
} from "../../rightPanelStore";
import { useDeviceState } from "../../state/device";
import { previewEnvironment } from "../../state/preview";
import { primaryServerKeybindingsAtom, serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useKnownTerminalSessions } from "../../state/terminalSessions";
import { useAtomCommand } from "../../state/use-atom-command";
import { openDeviceSetupDialog } from "../chat/ChatOverlayHosts";
import { RightPanelSurfaceContent } from "../chat/RightPanelSurfaceContent";
import { addBrowserSurface } from "../preview/addBrowserSurface";
import { RightPanelTabs } from "../RightPanelTabs";
import { useThreadTerminalActions } from "../terminal/useThreadTerminalActions";
import { Button } from "../ui/button";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";
import { useSidebarInsetBackground } from "../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { resolveSilanRightPanelOpenAction } from "./SilanRightPanel.logic";
import { shouldCloseSilanRightPaperOnEscape } from "./SilanRightPanelHost.logic";
import {
  estimateInitialSilanAvailableMainWidth,
  resolveSilanRightPanelInlineBounds,
  SILAN_RIGHT_PANEL_PORTRAIT_MEDIA_QUERY,
} from "./silanRightPanelLayout.logic";
import { openSilanNote } from "../../silan/shell/silanNavigation";
import { silanHomeSearch } from "../../silan/shell/silanSearch";
import {
  recordSilanExpandToThread,
  resolveSilanRightPanelThreadReturnOrigin,
} from "../../silan/shell/silanThreadReturn";
import { validateSilanSearch } from "./SilanConversation.logic";

function restoreMainFocusAfterRightPanelClose(triggerElement: HTMLElement | null): void {
  requestAnimationFrame(() => {
    const composers = document.querySelectorAll<HTMLElement>("[data-silan-composer-input]");
    for (const composer of composers) {
      if (
        composer.closest("[data-silan-right-paper], [data-silan-side-peek]") === null &&
        !composer.hasAttribute("disabled") &&
        composer.getClientRects().length > 0
      ) {
        composer.focus();
        return;
      }
    }
    if (
      triggerElement !== null &&
      triggerElement.isConnected &&
      triggerElement.closest("[data-silan-right-paper], [data-silan-side-peek]") === null
    ) {
      triggerElement.focus();
    }
  });
}

function measureSilanAvailableMainWidth(shell: HTMLElement): number {
  const cs = getComputedStyle(shell);
  const padLeft = Number.parseFloat(cs.paddingLeft) || 0;
  const padRight = Number.parseFloat(cs.paddingRight) || 0;
  const gap = Number.parseFloat(cs.getPropertyValue("--silan-shell-gap")) || 0;
  const rail = shell.querySelector<HTMLElement>(":scope > [data-silan-rail]");
  const sidebar = shell.querySelector<HTMLElement>(":scope > [data-slot='sidebar']");
  const railWidth = rail ? rail.getBoundingClientRect().width : 0;
  const sidebarWidth = sidebar ? sidebar.getBoundingClientRect().width : 0;
  const sidebarGap = sidebarWidth > 0 ? gap : 0;
  const panelGap = gap;
  return Math.max(
    0,
    Math.floor(
      shell.clientWidth - padLeft - padRight - railWidth - sidebarWidth - sidebarGap - panelGap,
    ),
  );
}

function useSilanRightPanelInlineSize({
  enabled,
  widthStorageKey,
}: {
  readonly enabled: boolean;
  readonly widthStorageKey: string;
}): { readonly inlineSize: PreviewPanelInlineSize; readonly defaultWidth: number } {
  const [availableWidth, setAvailableWidth] = useState(() =>
    estimateInitialSilanAvailableMainWidth(
      typeof window === "undefined" ? 1440 : window.innerWidth,
    ),
  );
  const bounds = resolveSilanRightPanelInlineBounds(availableWidth);
  const { width, handlers } = useResizableWidth({
    storageKey: widthStorageKey,
    defaultWidth: bounds.defaultWidth,
    minWidth: bounds.minWidth,
    maxWidth: bounds.maxWidth,
    edge: "left",
  });

  const observeRow = (host: HTMLElement) => {
    const shell = host.closest<HTMLElement>("[data-silan-nested-shell]");
    const sidebar = shell?.querySelector<HTMLElement>(":scope > [data-slot='sidebar']") ?? null;
    const measure = () => {
      const next = shell
        ? measureSilanAvailableMainWidth(shell)
        : estimateInitialSilanAvailableMainWidth(window.innerWidth);
      setAvailableWidth((prev) => (prev === next ? prev : next));
    };
    measure();
    let frame = 0;
    const onResize = () => {
      if (frame !== 0) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    };
    window.addEventListener("resize", onResize);
    const stopShell = enabled && shell ? observeResize(shell, measure) : undefined;
    const stopSidebar = enabled && sidebar ? observeResize(sidebar, measure) : undefined;
    return () => {
      window.removeEventListener("resize", onResize);
      if (frame !== 0) window.cancelAnimationFrame(frame);
      stopShell?.();
      stopSidebar?.();
    };
  };

  return { inlineSize: { width, handlers, observeRow }, defaultWidth: bounds.defaultWidth };
}

export function SilanRightPanelHost({
  hostRef,
  environmentId,
  project,
  onAddSilanWork,
  silanWorkAvailable,
  onAddSilanNote,
  silanNoteAvailable,
  onAddSilanChat,
  silanChatAvailable,
  backLabel,
  defaultNotePageId,
}: {
  readonly hostRef: ScopedThreadRef;
  readonly environmentId: EnvironmentId;
  readonly project: {
    readonly id: ProjectId;
    readonly title: string;
    readonly workspaceRoot: string;
  } | null;
  readonly onAddSilanWork?: (() => void) | undefined;
  readonly silanWorkAvailable?: boolean | undefined;
  readonly onAddSilanNote?: (() => void) | undefined;
  readonly silanNoteAvailable?: boolean | undefined;
  readonly onAddSilanChat?: (() => void) | undefined;
  readonly silanChatAvailable?: boolean | undefined;
  readonly backLabel?: string | undefined;
  readonly defaultNotePageId?: SilanWorkObjectId | null | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const location = useLocation();
  const navigate = useNavigate();
  // Kept alive behind Settings: stay mounted but hidden, without shortcuts or portals.
  const { background } = useSidebarInsetBackground();
  const isPortrait = useMediaQuery(SILAN_RIGHT_PANEL_PORTRAIT_MEDIA_QUERY);
  const isUltraNarrow = useMediaQuery("(max-width: 639px)");
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const availableEditors = serverConfig?.availableEditors ?? [];

  const panelState = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, hostRef),
  );
  const activeSurface = useRightPanelStore((state) =>
    selectActiveRightPanelSurface(state.byThreadKey, hostRef),
  );
  const previewState = useThreadPreviewState(hostRef);
  const { state: deviceState } = useDeviceState(environmentId);
  const canOperatePreview = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const terminalActions = useThreadTerminalActions(hostRef);

  const widthStorageKey = `t3code:preview-panel-width:${scopedThreadKey(hostRef)}`;
  const maximized = panelState.maximized ?? false;
  const { inlineSize, defaultWidth } = useSilanRightPanelInlineSize({
    enabled: !isPortrait && !maximized,
    widthStorageKey,
  });

  // In portrait maximized mode, track the live main-content width (`[data-slot="sidebar-inset"]`)
  // so maximizing fills the main area while preserving the docked sidebar & icon rail when present.
  const [measuredPortraitMainWidth, setMeasuredPortraitMainWidth] = useState<number | null>(null);
  const portraitMainWidth =
    isPortrait && maximized && panelState.isOpen ? measuredPortraitMainWidth : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes ResizeObserver on sibling main-paper width while portrait SidePeek is maximized
  useLayoutEffect(() => {
    if (!isPortrait || !maximized || !panelState.isOpen) {
      return;
    }
    const mainPaper =
      [
        ...document.querySelectorAll<HTMLElement>(
          '[data-silan-nested-shell] > [data-slot="sidebar-inset"]',
        ),
      ].find((candidate) => !candidate.classList.contains("hidden!")) ?? null;
    if (!mainPaper) {
      return;
    }
    return observeResize(mainPaper, () => {
      const next = Math.round(mainPaper.getBoundingClientRect().width);
      setMeasuredPortraitMainWidth((prev) => (prev === next ? prev : next));
    });
  }, [isPortrait, maximized, panelState.isOpen]);

  const knownTerminalSessions = useKnownTerminalSessions({
    environmentId,
    threadId: hostRef.threadId,
  });
  const terminalLabelsById = new Map<string, string>();
  for (const session of knownTerminalSessions ?? []) {
    terminalLabelsById.set(
      session.target.terminalId,
      resolveTerminalSessionLabel(session.target.terminalId, session.state.summary, messages),
    );
  }

  const { closeSurface, closeOtherSurfaces, closeSurfacesToRight, closeAllSurfaces } =
    useRightPanelSurfaceClose({
      threadRef: hostRef,
      terminalLabelsById,
    });

  const [pendingFilePaths, setPendingFilePaths] = useState<ReadonlySet<string>>(() => new Set());
  const pendingSurfaceIds = new Set(
    [...pendingFilePaths].map((relativePath) => `file:${relativePath}`),
  );

  const getShortcutContext = useStableCallback(() => ({
    terminalFocus: isTerminalFocused(),
    terminalOpen: false,
    previewFocus: isPreviewFocused(),
    previewOpen: activeSurface?.kind === "preview",
    editableFocus: isEditableFocused(document.activeElement),
    modelPickerOpen: false,
    rightPanelOpen: panelState.isOpen,
    isWeb: !isElectron,
    isDesktop: isElectron,
  }));

  const lastTriggerElementRef = useRef<HTMLElement | null>(null);
  const wasPanelOpenRef = useRef(panelState.isOpen);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- captures the active trigger outside the right panel when it opens so closing can restore focus
  useLayoutEffect(() => {
    const opened = panelState.isOpen && !wasPanelOpenRef.current;
    wasPanelOpenRef.current = panelState.isOpen;
    if (!opened) return;
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      active !== document.body &&
      active.closest("[data-silan-right-paper], [data-silan-side-peek]") === null
    ) {
      lastTriggerElementRef.current = active;
    }
  }, [panelState.isOpen]);

  const handleClosePanel = useStableCallback((options?: { readonly restoreFocus?: boolean }) => {
    useRightPanelStore.getState().setMaximized(hostRef, false);
    useRightPanelStore.getState().close(hostRef);
    if (options?.restoreFocus !== false) {
      restoreMainFocusAfterRightPanelClose(lastTriggerElementRef.current);
    }
  });

  const onWindowKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return;
    const command = resolveShortcutCommand(event, keybindings, {
      context: getShortcutContext(),
    });
    if (command === "rightPanel.toggle") {
      event.preventDefault();
      event.stopPropagation();
      const store = useRightPanelStore.getState();
      if (panelState.isOpen) {
        handleClosePanel();
        return;
      }
      const action = resolveSilanRightPanelOpenAction({
        surfaceCount: panelState.surfaces.length,
        hasAssociatedWork: Boolean(onAddSilanWork && silanWorkAvailable),
      });
      if (action === "open-work") {
        onAddSilanWork?.();
      } else {
        store.show(hostRef);
        if (action === "restore") {
          focusActivePanelTerminal(hostRef);
        }
      }
      return;
    }
    if (command === "rightPanel.toggleMaximized" && panelState.isOpen) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) {
        useRightPanelStore.getState().setMaximized(hostRef, !(panelState.maximized ?? false));
      }
      return;
    }
    if (command === "rightPanel.close" && panelState.isOpen && activeSurface) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) closeSurface(activeSurface);
    }
  });

  const onWindowEscapeKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const target = event.target instanceof HTMLElement ? event.target : null;
    const insideOverlay =
      isCommandPaletteOpen() ||
      (target !== null &&
        target.closest(
          '[role="dialog"], [aria-modal="true"], [data-slot$="popup"], [role="menu"], [role="listbox"], [data-keybinding-capture]',
        ) !== null);
    if (
      !shouldCloseSilanRightPaperOnEscape({
        isOpen: panelState.isOpen,
        isPortrait,
        key: event.key,
        defaultPrevented: event.defaultPrevented,
        repeat: event.repeat,
        isComposing: event.isComposing,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        editableFocus: isEditableFocused(target) || isEditableFocused(document.activeElement),
        terminalFocus: isTerminalFocused(),
        insideOverlay,
      })
    ) {
      return;
    }
    event.preventDefault();
    handleClosePanel();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes right-panel keyboard shortcuts and wide-screen Escape close for Silan hosts
  useEffect(() => {
    if (background) return;
    window.addEventListener("keydown", onWindowKeyDown, true);
    window.addEventListener("keydown", onWindowEscapeKeyDown);
    return () => {
      window.removeEventListener("keydown", onWindowKeyDown, true);
      window.removeEventListener("keydown", onWindowEscapeKeyDown);
    };
  }, [background]);

  const activateSurface = useStableCallback((surface: RightPanelSurface) => {
    useRightPanelStore.getState().activateSurface(hostRef, surface.id);
    if (surface.kind === "preview" && surface.resourceId) {
      setActivePreviewTab(hostRef, surface.resourceId);
    }
    if (surface.kind === "terminal") {
      focusTerminal(hostRef, surface.activeTerminalId);
    }
  });

  const toggleMaximized = useStableCallback(() => {
    if (!panelState.maximized) requestWorkspaceFocus({ area: "panel" });
    useRightPanelStore.getState().setMaximized(hostRef, !(panelState.maximized ?? false));
  });

  const addBrowser = useStableCallback((profileId?: string) => {
    if (!canOperatePreview) return;
    void addBrowserSurface({
      threadRef: hostRef,
      openPreview,
      ...(profileId === undefined ? {} : { profileId }),
    });
  });

  const launchPanelTerminal = useStableCallback((place: (terminalId: string) => void) => {
    if (!project || !canOperateTerminal) return;
    const cwd = projectScriptCwd({
      project: { cwd: project.workspaceRoot },
      worktreePath: null,
    });
    const launched = terminalActions.launchTerminal({
      place,
      location: { cwd, worktreePath: null },
    });
    if (launched) {
      focusTerminal(hostRef, launched.terminalId);
      void launched.result;
    }
  });

  const addTerminal = useStableCallback(() => {
    launchPanelTerminal((terminalId) =>
      useRightPanelStore.getState().openTerminal(hostRef, terminalId),
    );
  });

  const addFiles = useStableCallback(() => {
    if (!project) return;
    useRightPanelStore.getState().open(hostRef, "files");
  });

  const addDevice = useStableCallback(() => {
    if (!deviceState.onboardingCompleted || deviceState.hostStatus === "disabled") {
      openDeviceSetupDialog(scopedThreadKey(hostRef));
      return;
    }
    useRightPanelStore.getState().open(hostRef, "device");
  });

  const copyFilePath = useStableCallback((relativePath: string) => {
    if (!navigator.clipboard?.writeText) return;
    const clipboardPath = formatFilePathForClipboard(
      relativePath,
      resolvePathLinkTarget(relativePath, project?.workspaceRoot ?? ""),
    );
    void navigator.clipboard.writeText(clipboardPath);
  });

  const browserAvailable =
    isElectron || serverConfig?.environment.capabilities.serverBrowser === true;
  const rightPanelPresent = panelState.isOpen || panelState.surfaces.length > 0;
  if (!rightPanelPresent) return null;

  const handleOpenNoteTab = onAddSilanNote
    ? onAddSilanNote
    : defaultNotePageId
      ? () => useRightPanelStore.getState().openSilanNote(hostRef, { pageId: defaultNotePageId })
      : undefined;

  const canOpenFullPage =
    activeSurface?.kind === "silan-note" ||
    activeSurface?.kind === "silan-chat" ||
    (activeSurface?.kind === "silan-work" && Boolean(activeSurface.threadId));

  const handleOpenFullPage = () => {
    if (!activeSurface) return;
    // Carry the machine only when the URL already names one, so the local default stays implicit.
    const explicitEnvironmentId = validateSilanSearch(
      location.search as Record<string, unknown>,
    ).environmentId;
    if (activeSurface.kind === "silan-note") {
      handleClosePanel({ restoreFocus: false });
      void openSilanNote(navigate, {
        environmentId,
        explicitEnvironmentId,
        pageId: activeSurface.pageId,
      });
      return;
    }
    if (activeSurface.kind === "silan-chat") {
      handleClosePanel({ restoreFocus: false });
      void navigate({
        to: "/",
        search: silanHomeSearch({
          explicitEnvironmentId,
          conversationId: activeSurface.conversationId ?? undefined,
        }),
      });
      return;
    }
    if (activeSurface.kind === "silan-work" && activeSurface.threadId) {
      const rawSearch = location.search as Record<string, unknown>;
      const urlSearch = validateSilanSearch(rawSearch);
      const inboxSpace =
        typeof rawSearch?.space === "string" && rawSearch.space.length > 0
          ? rawSearch.space
          : undefined;
      recordSilanExpandToThread({
        threadRef: scopeThreadRef(environmentId, activeSurface.threadId),
        origin: resolveSilanRightPanelThreadReturnOrigin({
          hostRef,
          pathname: location.pathname,
          explicitEnvironmentId: urlSearch.environmentId,
          inboxSpace,
          workConversationId: activeSurface.conversationId ?? undefined,
        }),
        scrollEnvironmentId: environmentId,
      });
      handleClosePanel({ restoreFocus: false });
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId: activeSurface.threadId },
      });
    }
  };

  const maximizeLabel = maximized ? gt("Restore panel size") : gt("Maximize panel");
  const maximizeControl = (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant={maximized ? "secondary" : "ghost-muted"}
            aria-label={maximizeLabel}
            aria-pressed={maximized}
            data-silan-right-panel-maximize=""
            onClick={toggleMaximized}
          >
            {maximized ? (
              <Minimize2Icon className="size-3.5" />
            ) : (
              <Maximize2Icon className="size-3.5" />
            )}
          </Button>
        }
      />
      <TooltipPopup side="bottom">{maximizeLabel}</TooltipPopup>
    </Tooltip>
  );

  const layoutControls = panelState.isOpen ? (
    <div className="mr-px flex items-center gap-0.5 [-webkit-app-region:no-drag]">
      {canOpenFullPage ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt("Open full page")}
                onClick={handleOpenFullPage}
              >
                <ArrowUpRightIcon className="size-3.5" />
              </Button>
            }
          />
          <TooltipPopup side="bottom">{gt("Open full page")}</TooltipPopup>
        </Tooltip>
      ) : null}
      {maximizeControl}
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt("Collapse panel")}
              onClick={() => handleClosePanel()}
            >
              <XIcon className="size-3.5" />
            </Button>
          }
        />
        <TooltipPopup side="bottom">{gt("Collapse panel")}</TooltipPopup>
      </Tooltip>
    </div>
  ) : null;

  const surfaceContent = (
    <RightPanelSurfaceContent
      surface={activeSurface}
      activeSurfaceId={activeSurface?.id ?? null}
      threadRef={hostRef}
      environmentId={environmentId}
      visible={panelState.isOpen}
      composerDraftTarget={hostRef}
      keybindings={keybindings}
      configuredPreviewUrls={[]}
      workspaceMutationId={null}
      getShortcutContext={getShortcutContext}
      onSendAnnotation={() => {}}
      onCloseSurface={closeSurface}
      terminal={{
        launchContext: project ? { cwd: project.workspaceRoot, worktreePath: null } : null,
        keybindings,
        onAddTerminalContext: () => {},
        onSplitTerminal: () => {
          if (!activeSurface || activeSurface.kind !== "terminal") return;
          launchPanelTerminal((terminalId) =>
            useRightPanelStore
              .getState()
              .splitTerminal(hostRef, activeSurface.id, terminalId, "horizontal"),
          );
        },
        onSplitTerminalVertical: () => {
          if (!activeSurface || activeSurface.kind !== "terminal") return;
          launchPanelTerminal((terminalId) =>
            useRightPanelStore
              .getState()
              .splitTerminal(hostRef, activeSurface.id, terminalId, "vertical"),
          );
        },
        onNewTerminal: addTerminal,
        onActiveTerminalChange: (terminalId) => {
          if (!activeSurface || activeSurface.kind !== "terminal") return;
          useRightPanelStore.getState().activateTerminal(hostRef, activeSurface.id, terminalId);
        },
        onCloseTerminal: (terminalId) => {
          if (!activeSurface || activeSurface.kind !== "terminal") return;
          terminalActions.closeTerminalSession(terminalId, hostRef);
          useRightPanelStore.getState().closeTerminal(hostRef, activeSurface.id, terminalId);
        },
      }}
      pullRequest={{
        capabilityKnown: true,
        supported: false,
        projectId: project?.id ?? null,
        pullRequests: [],
        linkedPullRequest: null,
        branchPullRequest: null,
        onBack: undefined,
      }}
      issuesSupported={false}
      files={{
        projectId: project?.id,
        projectName: project?.title ?? null,
        workspaceRoot: project?.workspaceRoot,
        availableEditors,
        pendingSurfaceIds,
        onOpenFile: (relativePath) => useRightPanelStore.getState().openFile(hostRef, relativePath),
        onPendingChange: (relativePath, pending) => {
          setPendingFilePaths((prev) => {
            const next = new Set(prev);
            if (pending) next.add(relativePath);
            else next.delete(relativePath);
            return next;
          });
        },
      }}
      sideChatParentPanel={{
        openToolDiff: () => {},
        runShellCommand: () => {},
      }}
    />
  );

  const sharedTabsProps = {
    open: panelState.isOpen,
    keybindings,
    getShortcutContext,
    widthStorageKey,
    defaultWidth,
    inlineSize,
    layoutControls: isPortrait && isUltraNarrow ? null : layoutControls,
    surfaces: panelState.surfaces,
    environmentId,
    activeSurfaceId: activeSurface?.id ?? null,
    pendingSurfaceIds,
    previewSessions: previewState.sessions,
    desktopByTabId: previewState.desktopByTabId,
    terminalLabelsById,
    onActivate: activateSurface,
    onCloseSurface: closeSurface,
    onRenameDevice: (surfaceId: string, title: string) =>
      useRightPanelStore.getState().renameDevice(hostRef, surfaceId, title),
    onCloseOtherSurfaces: closeOtherSurfaces,
    onCloseSurfacesToRight: closeSurfacesToRight,
    onCloseAllSurfaces: closeAllSurfaces,
    onMoveSurface: (surfaceId: string, toIndex: number) =>
      useRightPanelStore.getState().moveSurface(hostRef, surfaceId, toIndex),
    onCopyFilePath: copyFilePath,
    onAddBrowser: () => addBrowser(),
    onAddBrowserInProfile: addBrowser,
    onAddTerminal: addTerminal,
    onAddDiff: () => {
      if (onAddSilanWork && silanWorkAvailable) onAddSilanWork();
    },
    onAddFiles: addFiles,
    onAddPullRequest: () => {},
    onAddPullRequests: () => {},
    onAddDevice: addDevice,
    onAddSilanWork,
    silanWorkAvailable,
    silanWorkDisabledReason: silanWorkAvailable ? null : gt("No delegated tasks"),
    onAddSilanNote: handleOpenNoteTab,
    silanNoteAvailable,
    silanNoteDisabledReason: silanNoteAvailable ? null : gt("No notes yet"),
    onAddSilanChat,
    silanChatAvailable,
    browserAvailable: canOperatePreview && browserAvailable,
    terminalAvailable: project !== null && canOperateTerminal,
    diffAvailable: Boolean(onAddSilanWork && silanWorkAvailable),
    filesAvailable: project !== null,
    pullRequestAvailable: false,
    pullRequestsAvailable: false,
    deviceAvailable: true,
  };

  if (isPortrait) {
    const sidePeekStyle =
      maximized && portraitMainWidth !== null
        ? ({ "--silan-side-peek-max-w": `${portraitMainWidth}px` } as CSSProperties)
        : undefined;
    return (
      <Sheet
        open={panelState.isOpen && !background}
        onOpenChange={(open) => {
          if (!open) handleClosePanel();
        }}
      >
        <SheetPopup
          transitionDurationMs={180}
          side="right"
          showCloseButton={false}
          initialFocus={false}
          keepMounted
          data-silan-side-peek=""
          data-maximized={maximized ? "true" : "false"}
          style={sidePeekStyle}
        >
          <SheetHeader className="sr-only">
            <SheetTitle>
              <T>Workspace panel</T>
            </SheetTitle>
          </SheetHeader>
          {isUltraNarrow ? (
            <div data-silan-peek-mobile-bar="">
              <button type="button" data-silan-peek-back="" onClick={() => handleClosePanel()}>
                <ChevronLeftIcon aria-hidden="true" className="size-4 shrink-0" strokeWidth={1.7} />
                <span>{backLabel ?? gt("Back to chat")}</span>
              </button>
              <div className="flex items-center gap-1.5">
                {canOpenFullPage ? (
                  <button type="button" data-silan-peek-open-full="" onClick={handleOpenFullPage}>
                    <span>
                      {activeSurface?.kind === "silan-note"
                        ? gt("Open in Notes")
                        : gt("Open full page")}
                    </span>
                    <ArrowUpRightIcon aria-hidden="true" className="size-3.5 shrink-0" />
                  </button>
                ) : null}
                {maximizeControl}
              </div>
            </div>
          ) : null}
          <div className="min-h-0 flex-1 overflow-hidden">
            <RightPanelTabs {...sharedTabsProps} mode="sheet">
              {surfaceContent}
            </RightPanelTabs>
          </div>
        </SheetPopup>
      </Sheet>
    );
  }

  return (
    <aside
      data-silan-right-paper=""
      hidden={background || undefined}
      inert={background || undefined}
      data-open={panelState.isOpen ? "true" : "false"}
      data-maximized={maximized ? "true" : "false"}
      aria-label={gt("Workspace panel")}
    >
      <RightPanelTabs {...sharedTabsProps} mode="inline" maximized={maximized}>
        {surfaceContent}
      </RightPanelTabs>
    </aside>
  );
}
