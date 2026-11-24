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
import { useGT, useMessages } from "gt-react";
import { useEffect, useEffectEvent, useState } from "react";

import { isElectron } from "../../env";
import { useMediaQuery } from "../../hooks/useMediaQuery";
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
import { RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY } from "../../rightPanelLayout";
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
import { ChatRightPanel } from "../chat/ChatRightPanel";
import { openDeviceSetupDialog } from "../chat/ChatOverlayHosts";
import { RightPanelMaximizeControl } from "../chat/PanelLayoutControls";
import { RightPanelSurfaceContent } from "../chat/RightPanelSurfaceContent";
import { addBrowserSurface } from "../preview/addBrowserSurface";
import { useThreadTerminalActions } from "../terminal/useThreadTerminalActions";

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
  readonly workspaceLayoutElement: HTMLElement | null;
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
  const sheet = useMediaQuery(RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY);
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
    if (command === "rightPanel.toggleMaximized" && panelState.isOpen && !sheet) {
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

  const maximized = !sheet && (panelState.maximized ?? false);

  const handleOpenNoteTab = onAddSilanNote
    ? onAddSilanNote
    : defaultNotePageId
      ? () => useRightPanelStore.getState().openSilanNote(hostRef, { pageId: defaultNotePageId })
      : undefined;

  return (
    <ChatRightPanel
      sheet={sheet}
      workspaceLayoutElement={workspaceLayoutElement}
      widthStorageKey={`t3code:preview-panel-width:${scopedThreadKey(hostRef)}`}
      sheetAnimationDurationMs={180}
      onCloseSheet={handleClosePanel}
      open={panelState.isOpen}
      keybindings={keybindings}
      getShortcutContext={getShortcutContext}
      maximized={maximized}
      layoutControls={
        panelState.isOpen ? (
          <div className="mr-px flex items-center gap-1">
            {!sheet ? (
              <RightPanelMaximizeControl maximized={maximized} onToggle={toggleMaximized} />
            ) : null}
          </div>
        ) : null
      }
      surfaces={panelState.surfaces}
      environmentId={environmentId}
      activeSurfaceId={activeSurface?.id ?? null}
      pendingSurfaceIds={pendingSurfaceIds}
      previewSessions={previewState.sessions}
      desktopByTabId={previewState.desktopByTabId}
      terminalLabelsById={terminalLabelsById}
      onActivate={activateSurface}
      onCloseSurface={closeSurface}
      onRenameDevice={(surfaceId, title) =>
        useRightPanelStore.getState().renameDevice(hostRef, surfaceId, title)
      }
      onCloseOtherSurfaces={closeOtherSurfaces}
      onCloseSurfacesToRight={closeSurfacesToRight}
      onCloseAllSurfaces={closeAllSurfaces}
      onMoveSurface={(surfaceId, toIndex) =>
        useRightPanelStore.getState().moveSurface(hostRef, surfaceId, toIndex)
      }
      onCopyFilePath={copyFilePath}
      onAddBrowser={() => addBrowser()}
      onAddBrowserInProfile={addBrowser}
      onAddTerminal={addTerminal}
      onAddDiff={() => {
        if (onAddSilanWork && silanWorkAvailable) onAddSilanWork();
      }}
      onAddFiles={addFiles}
      onAddPullRequest={() => {}}
      onAddPullRequests={() => {}}
      onAddDevice={addDevice}
      onAddSilanWork={onAddSilanWork}
      silanWorkAvailable={silanWorkAvailable}
      silanWorkDisabledReason={
        silanWorkAvailable ? null : gt("No delegated tasks in this topic yet.")
      }
      onAddSilanNote={handleOpenNoteTab}
      silanNoteAvailable={silanNoteAvailable}
      silanNoteDisabledReason={
        silanNoteAvailable ? null : gt("Create a note first or enable Notes.")
      }
      browserAvailable={canOperatePreview && browserAvailable}
      terminalAvailable={project !== null && canOperateTerminal}
      diffAvailable={Boolean(onAddSilanWork && silanWorkAvailable)}
      filesAvailable={project !== null}
      pullRequestAvailable={false}
      pullRequestsAvailable={false}
      deviceAvailable
    >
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
          onOpenFile: (relativePath) =>
            useRightPanelStore.getState().openFile(hostRef, relativePath),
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
    </ChatRightPanel>
  );
}
