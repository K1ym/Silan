import { useCallback, useRef } from "react";
import { AppOverlays } from "@/components/AppOverlays";
import { AppTopbar } from "@/components/AppTopbar";
import { AuthGateScreen } from "@/components/AuthGateScreen";
import { ExpandedNavigation, NavigationRail, type SidebarSharedProps } from "@/components/Sidebar";
import { WorkspaceStage } from "@/components/WorkspaceStage";
import { WorkbenchHost } from "@/components/workbench/WorkbenchHost";
import { useSilanSession } from "@/hooks/useSilanSession";
import { useViewportAndShortcuts } from "@/hooks/useViewportAndShortcuts";
import { OverlaySheet } from "@/ui/OverlaySheet";
import type { ActiveAppView } from "@/types/domain";

export function App() {
  const s = useSilanSession();
  const streamScrollRef = useRef<HTMLDivElement>(null);
  const mobileMenuBtnRef = useRef<HTMLButtonElement>(null);
  const railExpandBtnRef = useRef<HTMLButtonElement>(null);
  const navSheetRef = useRef<HTMLDivElement>(null);
  const workbenchBtnRef = useRef<HTMLButtonElement>(null);

  const extraModalOpen = s.allSpacesOpen;
  const topModalOpen = extraModalOpen || s.commandOpen;

  const {
    tier,
    isDesktop,
    isOverlayWorkbench,
    dark,
    toggleDark,
    reducedTransparency,
    setReducedTransparency,
    closeNavSheet,
  } = useViewportAndShortcuts({
    navSheetOpen: s.navSheetOpen,
    setNavSheetOpen: s.setNavSheetOpen,
    workbenchOpen: s.workbenchOpen,
    toggleWorkbench: s.toggleWorkbench,
    extraModalOpen,
    commandOpen: s.commandOpen,
    setCommandOpen: s.setCommandOpen,
    setFocusTrigger: s.setFocusTrigger,
    mobileMenuBtnRef,
    railExpandBtnRef,
    navSheetRef,
  });

  const backgroundInert = s.navSheetOpen || isOverlayWorkbench || topModalOpen;

  const closeWorkbench = useCallback(() => {
    s.setWorkbenchOpen(false);
    if (!isDesktop) {
      window.requestAnimationFrame(() => workbenchBtnRef.current?.focus());
    }
  }, [isDesktop, s.setWorkbenchOpen]);

  const sharedNav: SidebarSharedProps = {
    activeView: s.activeView,
    spaces: s.store.sidebarSpaces,
    activeSpaceId: s.effectiveSpaceId,
    sessionThreads: s.sessionThreads,
    activeSessionId: s.activeSessionId,
    isFreshHome: s.isFreshHome,
    pendingCount: s.store.pendingNowCount,
    dark,
    onToggleDark: toggleDark,
    onNewChat: () => s.startFreshSession({ preserveSpace: true }),
    onNavigateView: (v: ActiveAppView) => s.navigateView(v),
    onSelectSpace: s.handleOpenSpaceStudio,
    onOpenAllSpaces: () => {
      s.setNavSheetOpen(false);
      s.setAllSpacesOpen(true);
    },
    onSelectSessionThread: (t) => void s.handleSelectSessionThread(t),
    onDeleteSessionThread: (t) => void s.handleDeleteSessionThread(t),
    onOpenCommand: () => {
      s.setNavSheetOpen(false);
      s.setCommandOpen(true);
    },
  };

  // Auto-collapse desktop sidebar to 72px rail when wide workbench leaves < 580px center
  const effectiveDesktopRail =
    s.desktopCollapsed || (isDesktop && s.workbenchOpen && s.workbenchWidth >= 480);

  const latestAgentCitations = (() => {
    for (let i = s.turns.length - 1; i >= 0; i -= 1) {
      const t = s.turns[i];
      if (t.role === "agent") return t.citations.length;
    }
    return 0;
  })();

  const documentSpaceId =
    s.workbenchTarget.kind === "note" || s.workbenchTarget.kind === "file"
      ? s.workbenchTarget.spaceId
      : s.workbenchTarget.kind === "document-index" && s.workbenchTarget.spaceId
        ? s.workbenchTarget.spaceId
        : s.effectiveSpaceId ?? s.store.activeSpaces[0]?.id ?? null;
  const documentSpace =
    s.store.spaces.find((sp) => sp.id === documentSpaceId) ?? null;

  // RT-3: Context surface strictly reflects active conversation compartment (null in Bot 1v1 / null-space ask)
  const contextSpace =
    s.effectiveSpaceId
      ? (s.store.spaces.find((sp) => sp.id === s.effectiveSpaceId) ?? null)
      : null;

  if (s.store.daemonState === "unauthenticated") {
    return (
      <AuthGateScreen
        daemonVersion={s.store.daemonVersion}
        onLogin={s.store.loginSession}
      />
    );
  }

  return (
    <div className="relative flex h-full w-full overflow-hidden bg-page text-ink">
      {/* Phone & Tablet Floating Overlay Navigation Sheet (Compact 228px <-> Expandable 308px) */}
      <OverlaySheet
        open={s.navSheetOpen && !isDesktop}
        side="left"
        label="Silan 主导航"
        containerRef={navSheetRef}
        onClose={closeNavSheet}
      >
        <ExpandedNavigation
          {...sharedNav}
          isOverlaySheet
          onCollapse={closeNavSheet}
        />
      </OverlaySheet>

      {/* Tablet (640–1099px): Always 72px Floating Glass Rail; Desktop (>=1100px): 240px or 72px Rail */}
      {tier !== "phone" && (
        <div className="shrink-0" inert={backgroundInert}>
          {tier === "tablet" || effectiveDesktopRail ? (
            <NavigationRail
              {...sharedNav}
              expandBtnRef={railExpandBtnRef}
              onExpand={() => {
                if (tier === "tablet") s.setNavSheetOpen(true);
                else s.setDesktopCollapsed(false);
              }}
            />
          ) : (
            <ExpandedNavigation
              {...sharedNav}
              onCollapse={() => s.setDesktopCollapsed(true)}
            />
          )}
        </div>
      )}

      {/* Center Stage + Always-Summonable Right Multi-Surface Workbench */}
      <div className="flex min-w-0 flex-1 bg-page">
        <main className="relative flex min-w-0 flex-1 flex-col bg-page" inert={backgroundInert}>
          <AppTopbar
            activeView={s.activeView}
            isFreshHome={s.isFreshHome}
            persona={s.persona}
            activeSpace={s.activeSpace}
            daemonState={s.store.daemonState}
            citationCount={latestAgentCitations}
            navSheetOpen={s.navSheetOpen}
            workbenchOpen={s.workbenchOpen}
            mobileMenuBtnRef={mobileMenuBtnRef}
            workbenchBtnRef={workbenchBtnRef}
            onOpenMobileMenu={() => s.setNavSheetOpen(true)}
            onOpenSpaceStudio={() => {
              if (s.activeSpace) s.handleOpenSpaceStudio(s.activeSpace.id);
            }}
            onOpenCitations={() => s.openWorkbench({ kind: "context" })}
            onToggleWorkbench={s.toggleWorkbench}
            onRetryDaemon={() => {
              void s.store.refreshFromDaemon().then((ok) =>
                s.setToast(ok ? "已重新连接本地宿主" : "仍无法连接本地宿主"),
              );
            }}
          />

          <WorkspaceStage
            store={s.store}
            activeView={s.activeView}
            isFreshHome={s.isFreshHome}
            sessionKey={s.sessionKey}
            persona={s.persona}
            activeSpaceId={s.activeSpaceId}
            effectiveSpaceId={s.effectiveSpaceId}
            activeSpace={s.activeSpace}
            turns={s.turns}
            inFlight={s.inFlight}
            isBusy={s.isBusy}
            flowerState={s.flowerMotionState}
            dark={dark}
            reducedTransparency={reducedTransparency}
            knowledgeJump={s.knowledgeJump}
            rulingJump={s.rulingJump}
            commitJump={s.commitJump}
            focusTrigger={s.focusTrigger}
            dismissOverlaySignal={s.dismissOverlaySignal}
            draftRestore={s.draftRestore}
            heroOverlayOpen={s.heroOverlayOpen}
            streamScrollRef={streamScrollRef}
            onSelectPersona={s.setPersona}
            onSelectSpaceFromChin={s.handleSelectSpaceFromChin}
            onOpenSpaceStudio={s.handleOpenSpaceStudio}
            onOpenAllSpaces={() => s.setAllSpacesOpen(true)}
            onOpenWorkbenchNote={(spId, noteId) => {
              const chosenId = noteId ?? (s.store.notesBySpace[spId] ?? [])[0]?.id;
              if (chosenId) s.openWorkbench({ kind: "note", spaceId: spId, noteId: chosenId });
              else s.openWorkbench({ kind: "file", spaceId: spId });
            }}
            onOpenWorkbenchFiles={(spId) => s.openWorkbench({ kind: "file", spaceId: spId })}
            onOpenWorkbenchCitations={(turnId) => s.openWorkbench({ kind: "context", turnId })}
            onOpenWorkbenchDefault={() => s.switchWorkbenchTab("document")}
            onOverlayChange={s.setHeroOverlayOpen}
            onSendPrompt={s.sendPrompt}
            onLaunchCompare={s.launchCompareSession}
            onStartFreshWithPersona={(p, spId) =>
              s.startFreshSession({
                nextPersona: p,
                ...(spId !== undefined ? { nextSpaceId: spId } : { preserveSpace: true }),
              })
            }
            onSaveTurnToNote={s.saveTurnToNote}
            onRecordRuling={s.recordChatRuling}
            onRecordMemory={s.recordChatMemory}
            onOpenSettings={() => s.navigateView("settings")}
            onToggleDark={toggleDark}
            onToggleReducedTransparency={setReducedTransparency}
            onNotify={s.setToast}
          />

          {s.toast && (
            <div
              role="status"
              aria-live="polite"
              className="anim-pop-in pointer-events-none fixed right-5 bottom-6 z-50 rounded-row bg-ink px-3 py-1.5 text-ui font-medium text-surface shadow-raised"
            >
              {s.toast}
            </div>
          )}
        </main>

        <WorkbenchHost
          open={s.workbenchOpen}
          isDesktop={isDesktop}
          topModalOpen={topModalOpen}
          target={s.workbenchTarget}
          width={s.workbenchWidth}
          isWide={s.workbenchWide}
          onResizeWidth={s.setWorkbenchWidth}
          onToggleWide={s.toggleWorkbenchWide}
          onSwitchTab={s.switchWorkbenchTab}
          onSelectTarget={s.openWorkbench}
          onClose={closeWorkbench}
          documentSpace={documentSpace}
          contextSpace={contextSpace}
          notes={documentSpace ? (s.store.notesBySpace[documentSpace.id] ?? []) : []}
          persona={s.persona}
          bots={s.store.bots}
          inFlight={s.inFlight}
          turns={s.turns}
          memories={s.store.memories}
          workstreams={contextSpace ? (s.store.workstreamsBySpace[contextSpace.id] ?? []) : []}
          effects={s.store.effects}
          spendSummary={s.store.spendSummary}
          providerOverview={s.store.providerOverview}
          sectionErrors={s.store.sectionErrors}
          onCreateNote={s.store.createSpaceNote}
          onUpdateNoteBlocks={s.store.updateNoteBlocks}
          onDeleteNote={s.store.deleteSpaceNote}
          onUpdateMountedFolders={s.store.updateSpaceMountedFolders}
          onDecideEffect={s.store.decideEffect}
          onOpenSettings={() => {
            s.navigateView("settings");
            if (!isDesktop) closeWorkbench();
          }}
          onNotify={s.setToast}
        />
      </div>

      <AppOverlays
        commandOpen={s.commandOpen}
        allSpacesOpen={s.allSpacesOpen}
        activeSpaceId={s.effectiveSpaceId}
        spaces={s.store.spaces}
        bots={s.store.bots}
        pinnedSpaceIds={s.store.pinnedSpaceIds}
        memories={s.store.memories}
        notesBySpace={s.store.notesBySpace}
        delibsBySpace={s.store.delibsBySpace}
        commitments={s.store.commitments}
        dark={dark}
        onCloseCommand={() => s.setCommandOpen(false)}
        onCloseAllSpaces={() => s.setAllSpacesOpen(false)}
        onSelectSpace={(id) => (id ? s.handleOpenSpaceStudio(id) : s.handleSelectSpaceFromChin(null))}
        onCreateSpace={s.store.createSpaceRecord}
        onTogglePinSpace={s.store.togglePinSpace}
        onArchiveOrWakeSpace={s.store.archiveOrWakeSpace}
        onSelectPersona={(p) => s.startFreshSession({ nextPersona: p, preserveSpace: true })}
        onJumpEntity={s.handleJumpEntity}
        onNewChat={() => s.startFreshSession({ preserveSpace: true })}
        onToggleDark={toggleDark}
        onNotify={s.setToast}
      />
    </div>
  );
}
