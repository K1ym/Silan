import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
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
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { ArrowUpRightIcon, ChevronLeftIcon, XIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { isElectron } from "../../env";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { usePreviewPanelInlineSize } from "../../hooks/usePreviewPanelInlineSize";
import { useRightPanelSurfaceClose } from "../../hooks/useRightPanelSurfaceClose";
import { useStableCallback } from "../../hooks/useStableCallback";
import { resolveShortcutCommand } from "../../keybindings";
import { isEditableFocused } from "../../lib/editableFocus";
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
import { RightPanelMaximizeControl } from "../chat/PanelLayoutControls";
import { RightPanelSurfaceContent } from "../chat/RightPanelSurfaceContent";
import { addBrowserSurface } from "../preview/addBrowserSurface";
import { RightPanelTabs } from "../RightPanelTabs";
import { useThreadTerminalActions } from "../terminal/useThreadTerminalActions";
import { Button } from "../ui/button";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

/**
 * Below 1680px (including 1440×900 desktop and narrow viewports), Silan's right
 * panel renders as an isomorphic SidePeek rounded overlay so the main chat column
 * never gets squeezed; on 1680px+ (1920 / 2560) it sits inline on `--silan-tray`
 * as its own standalone rounded paper card (`ui-right-panel-nested`).
 */
const SILAN_RIGHT_PANEL_SIDE_PEEK_MEDIA_QUERY = "(max-width: 1679px)";
const SILAN_RIGHT_PANEL_DEFAULT_WIDTH = 490;

export function SilanRightPanelHost({
  hostRef,
  environmentId,
  workspaceLayoutElement,
  project,
  onAddSilanWork,
  silanWorkAvailable,
  onAddSilanNote,
  silanNoteAvailable,
  defaultNotePageId,
}: {
  readonly hostRef: ScopedThreadRef;
  readonly environmentId: EnvironmentId;
  readonly workspaceLayoutElement?: HTMLElement | null | undefined;
  readonly project: {
    readonly id: ProjectId;
    readonly title: string;
    readonly workspaceRoot: string;
  } | null;
  readonly onAddSilanWork?: (() => void) | undefined;
  readonly silanWorkAvailable?: boolean | undefined;
  readonly onAddSilanNote?: (() => void) | undefined;
  readonly silanNoteAvailable?: boolean | undefined;
  readonly defaultNotePageId?: SilanWorkObjectId | null | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const sidePeek = useMediaQuery(SILAN_RIGHT_PANEL_SIDE_PEEK_MEDIA_QUERY);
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
  const maximized = !sidePeek && (panelState.maximized ?? false);
  const inlineSize = usePreviewPanelInlineSize({
    enabled: !sidePeek && !maximized,
    container: workspaceLayoutElement,
    widthStorageKey,
    defaultWidth: SILAN_RIGHT_PANEL_DEFAULT_WIDTH,
  });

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
        store.setMaximized(hostRef, false);
        store.close(hostRef);
      } else if (panelState.surfaces.length === 0 && onAddSilanNote && silanNoteAvailable) {
        onAddSilanNote();
      } else if (panelState.surfaces.length === 0 && onAddSilanWork && silanWorkAvailable) {
        onAddSilanWork();
      } else {
        store.toggleVisibility(hostRef);
        focusActivePanelTerminal(hostRef);
      }
      return;
    }
    if (command === "rightPanel.toggleMaximized" && panelState.isOpen && !sidePeek) {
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes right-panel keyboard shortcuts for Silan topic and group hosts
  useEffect(() => {
    window.addEventListener("keydown", onWindowKeyDown, true);
    return () => window.removeEventListener("keydown", onWindowKeyDown, true);
  }, []);

  const activateSurface = useStableCallback((surface: RightPanelSurface) => {
    useRightPanelStore.getState().activateSurface(hostRef, surface.id);
    if (surface.kind === "preview" && surface.resourceId) {
      setActivePreviewTab(hostRef, surface.resourceId);
    }
    if (surface.kind === "terminal") {
      focusTerminal(hostRef, surface.activeTerminalId);
    }
  });

  const handleClosePanel = useStableCallback(() => {
    useRightPanelStore.getState().setMaximized(hostRef, false);
    useRightPanelStore.getState().close(hostRef);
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
    (activeSurface?.kind === "silan-work" && Boolean(activeSurface.threadId));

  const handleOpenFullPage = () => {
    if (!activeSurface) return;
    if (activeSurface.kind === "silan-note") {
      handleClosePanel();
      void navigate({
        to: "/notes",
        search: { environmentId },
      });
      return;
    }
    if (activeSurface.kind === "silan-work" && activeSurface.threadId) {
      handleClosePanel();
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId: activeSurface.threadId },
      });
    }
  };

  const layoutControls = panelState.isOpen ? (
    <div className="mr-px flex items-center gap-0.5">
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
      {!sidePeek ? (
        <RightPanelMaximizeControl maximized={maximized} onToggle={toggleMaximized} />
      ) : null}
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt("Collapse panel")}
              onClick={handleClosePanel}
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
    defaultWidth: SILAN_RIGHT_PANEL_DEFAULT_WIDTH,
    inlineSize,
    layoutControls: sidePeek && isUltraNarrow ? null : layoutControls,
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
    silanWorkDisabledReason: silanWorkAvailable
      ? null
      : gt("No delegated tasks in this topic yet."),
    onAddSilanNote: handleOpenNoteTab,
    silanNoteAvailable,
    silanNoteDisabledReason: silanNoteAvailable ? null : gt("Create a note first or enable Notes."),
    browserAvailable: canOperatePreview && browserAvailable,
    terminalAvailable: project !== null && canOperateTerminal,
    diffAvailable: Boolean(onAddSilanWork && silanWorkAvailable),
    filesAvailable: project !== null,
    pullRequestAvailable: false,
    pullRequestsAvailable: false,
    deviceAvailable: true,
  };

  if (sidePeek) {
    return (
      <Sheet
        open={panelState.isOpen}
        onOpenChange={(open) => {
          if (!open) handleClosePanel();
        }}
      >
        <SheetPopup
          transitionDurationMs={180}
          side="right"
          showCloseButton={false}
          keepMounted
          data-silan-side-peek=""
        >
          <SheetHeader className="sr-only">
            <SheetTitle>
              <T>Workspace panel</T>
            </SheetTitle>
          </SheetHeader>
          {isUltraNarrow ? (
            <div data-silan-peek-mobile-bar="">
              <button type="button" data-silan-peek-back="" onClick={handleClosePanel}>
                <ChevronLeftIcon aria-hidden="true" className="size-4 shrink-0" strokeWidth={1.7} />
                <span>{gt("Back to chat")}</span>
              </button>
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
