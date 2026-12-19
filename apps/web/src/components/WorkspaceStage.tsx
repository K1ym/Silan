import type { RefObject } from "react";
import { ConversationStream } from "@/components/ConversationStream";
import { HeroStage } from "@/components/HeroStage";
import { PromptBar } from "@/components/PromptBar";
import { BotStudioWorkspace } from "@/features/bots/BotStudioWorkspace";
import { KnowledgeWorkspace, type KnowledgeJump } from "@/features/knowledge/KnowledgeWorkspace";
import { NowWorkspace } from "@/features/now/NowWorkspace";
import { SettingsWorkspace } from "@/features/settings/SettingsWorkspace";
import { SpaceWorkspace } from "@/features/space/SpaceWorkspace";
import type { useSilanStore } from "@/hooks/useSilanStore";
import type {
  ActiveAppView,
  AttachedChip,
  CompareDocInput,
  ConversationTurn,
  Persona,
  SpaceItem,
  TurnSaveMeta,
} from "@/types/domain";
import type { SilanMotionState } from "@/ui/SilanLogo";

export function WorkspaceStage({
  store,
  activeView,
  isFreshHome,
  sessionKey,
  persona,
  activeSpaceId,
  effectiveSpaceId,
  activeSpace,
  turns,
  inFlight,
  isBusy,
  flowerState,
  dark,
  reducedTransparency,
  knowledgeJump,
  rulingJump,
  commitJump,
  focusTrigger,
  dismissOverlaySignal,
  draftRestore = null,
  heroOverlayOpen,
  streamScrollRef,
  onSelectPersona,
  onSelectSpaceFromChin,
  onOpenSpaceStudio,
  onOpenAllSpaces,
  onOpenWorkbenchNote,
  onOpenWorkbenchFiles,
  onOpenWorkbenchCitations,
  onOpenWorkbenchDefault,
  onOverlayChange,
  onSendPrompt,
  onLaunchCompare,
  onStartFreshWithPersona,
  onSaveTurnToNote,
  onRecordRuling,
  onRecordMemory,
  onOpenSettings,
  onToggleDark,
  onToggleReducedTransparency,
  onNotify,
}: {
  store: ReturnType<typeof useSilanStore>;
  activeView: ActiveAppView;
  isFreshHome: boolean;
  sessionKey: number;
  persona: Persona;
  activeSpaceId: string | null;
  effectiveSpaceId: string | null;
  activeSpace: SpaceItem | null;
  turns: ConversationTurn[];
  inFlight: { prompt: string; speaker: Persona; spaceId: string | null; startedAtMs: number } | null;
  isBusy: boolean;
  flowerState: SilanMotionState;
  dark: boolean;
  reducedTransparency: boolean;
  knowledgeJump: KnowledgeJump;
  rulingJump: { id: string; nonce: number } | null;
  commitJump: { id: string; nonce: number } | null;
  focusTrigger: number;
  dismissOverlaySignal: number;
  draftRestore?: { text: string; chips: AttachedChip[]; nonce: number } | null;
  heroOverlayOpen: boolean;
  streamScrollRef: RefObject<HTMLDivElement | null>;
  onSelectPersona: (p: Persona) => void;
  onSelectSpaceFromChin: (id: string | null) => void;
  onOpenSpaceStudio: (id: string) => void;
  onOpenAllSpaces: () => void;
  onOpenWorkbenchNote: (spaceId: string, noteId?: string) => void;
  onOpenWorkbenchFiles: (spaceId: string) => void;
  onOpenWorkbenchCitations: (turnId: string) => void;
  onOpenWorkbenchDefault: () => void;
  onOverlayChange: (open: boolean) => void;
  onSendPrompt: (
    text: string,
    chips?: AttachedChip[],
    opts?: { overridePersona?: Persona; restoreFocus?: boolean },
  ) => Promise<boolean> | boolean;
  onLaunchCompare: (docs: [CompareDocInput, CompareDocInput]) => void;
  onStartFreshWithPersona: (p: Persona, preferredSpaceId?: string | null) => void;
  onSaveTurnToNote: (turn: Extract<ConversationTurn, { role: "agent" }>) => Promise<boolean>;
  onRecordRuling: (chosen: string, flipCondition: string, meta?: TurnSaveMeta) => Promise<boolean>;
  onRecordMemory: (quote: string, meta?: TurnSaveMeta) => Promise<boolean>;
  onOpenSettings: () => void;
  onToggleDark: () => void;
  onToggleReducedTransparency: (reduced: boolean) => void;
  onNotify: (msg: string) => void;
}) {
  if (activeView === "now") {
    return (
      <NowWorkspace
        spaces={store.spaces}
        commitments={store.commitments}
        conflicts={store.conflicts}
        effects={store.effects}
        delibsBySpace={store.delibsBySpace}
        commitJump={commitJump}
        onToggleCommitment={store.toggleCommitmentDone}
        onResolveConflict={store.resolveConflict}
        onDecideEffect={store.decideEffect}
        onOpenSpace={onOpenSpaceStudio}
        onNotify={onNotify}
      />
    );
  }

  if (activeView === "knowledge") {
    return (
      <KnowledgeWorkspace
        spaces={store.spaces}
        notesBySpace={store.notesBySpace}
        memories={store.memories}
        conflicts={store.conflicts}
        memoriesError={store.sectionErrors.memories}
        jumpTarget={knowledgeJump}
        onSetMemoryStatus={store.setMemoryStatus}
        onUpdateMemory={store.updateMemoryEntry}
        onDeleteMemory={store.deleteMemoryEntry}
        onResolveConflict={store.resolveConflict}
        onOpenSpace={onOpenSpaceStudio}
        onOpenWorkbenchNote={(spId, noteId) => onOpenWorkbenchNote(spId, noteId)}
        onAskCompare={onLaunchCompare}
        onNotify={onNotify}
      />
    );
  }

  if (activeView === "bots") {
    return (
      <BotStudioWorkspace
        bots={store.bots}
        spaces={store.spaces}
        onCreateBot={store.createBotRecord}
        onUpdateBotPolicy={store.updateBotPolicy}
        onToggleSpaceMount={store.toggleBotSpaceMount}
        onArchiveOrWakeBot={store.archiveOrWakeBot}
        onStartChatWithPersona={onStartFreshWithPersona}
        onNotify={onNotify}
      />
    );
  }

  if (activeView === "settings") {
    return (
      <SettingsWorkspace
        dark={dark}
        reducedTransparency={reducedTransparency}
        daemonState={store.daemonState}
        daemonError={store.daemonError}
        daemonStatus={store.daemonStatus}
        daemonVersion={store.daemonVersion}
        authSession={store.authSession}
        spaces={store.spaces}
        privacyAudit={store.privacyAudit}
        spendSummary={store.spendSummary}
        providerOverview={store.providerOverview}
        modelSettings={store.modelSettings}
        sectionErrors={store.sectionErrors}
        vaultKeys={store.vaultKeys}
        pairedDevices={store.pairedDevices}
        onSaveModelSettings={store.saveModelSettings}
        onShredCompartment={store.shredCompartment}
        onRefreshDaemon={store.refreshFromDaemon}
        onLogout={store.logoutSession}
        onToggleDark={onToggleDark}
        onToggleReducedTransparency={onToggleReducedTransparency}
        onNotify={onNotify}
      />
    );
  }

  if (activeView === "space" && activeSpace) {
    const spaceCommits = store.commitments.filter((c) => c.spaceId === activeSpace.id);
    return (
      <SpaceWorkspace
        space={activeSpace}
        notes={store.notesBySpace[activeSpace.id] ?? []}
        deliberations={store.delibsBySpace[activeSpace.id] ?? []}
        commitments={spaceCommits}
        spaceBots={store.spaceBotsBySpace[activeSpace.id] ?? []}
        workstreams={store.workstreamsBySpace[activeSpace.id] ?? []}
        bots={store.bots}
        rulingJump={rulingJump}
        persona={persona}
        onSelectPersona={onSelectPersona}
        onCreateNote={store.createSpaceNote}
        onUpdateNoteBlocks={store.updateNoteBlocks}
        onDeleteNote={store.deleteSpaceNote}
        onAddDeliberation={store.addDeliberation}
        onToggleCommitment={store.toggleCommitmentDone}
        onOpenWorkbenchNote={(spId, noteId) => onOpenWorkbenchNote(spId, noteId)}
        onOpenWorkbenchFiles={onOpenWorkbenchFiles}
        onSubmitPrompt={(text) => onSendPrompt(text, [], { restoreFocus: true })}
        onNotify={onNotify}
      />
    );
  }

  const activeNotes = effectiveSpaceId ? (store.notesBySpace[effectiveSpaceId] ?? []) : [];

  if (isFreshHome) {
    return (
      <HeroStage
        sessionKey={sessionKey}
        persona={persona}
        spaces={store.activeSpaces}
        activeSpace={activeSpace}
        activeSpaceId={activeSpaceId}
        activeSpaceNotes={activeNotes}
        bots={store.bots}
        flowerState={flowerState}
        busy={isBusy}
        focusTrigger={focusTrigger}
        dismissOverlaySignal={dismissOverlaySignal}
        draftRestore={draftRestore}
        heroOverlayOpen={heroOverlayOpen}
        onSelectPersona={onSelectPersona}
        onSelectSpace={onSelectSpaceFromChin}
        onOpenDocuments={() => {
          if (activeSpaceId) onOpenWorkbenchNote(activeSpaceId);
          else onOpenWorkbenchDefault();
        }}
        onOpenFiles={() => {
          if (activeSpaceId) onOpenWorkbenchFiles(activeSpaceId);
        }}
        onOpenAllSpaces={onOpenAllSpaces}
        onOpenWorkbench={onOpenWorkbenchDefault}
        onOverlayChange={onOverlayChange}
        onNotify={onNotify}
        onSubmitPrompt={({ text, chips }) => onSendPrompt(text, chips, { restoreFocus: true })}
      />
    );
  }

  return (
    <>
      <div ref={streamScrollRef} className="min-h-0 flex-1 overflow-y-auto">
        <ConversationStream
          turns={turns}
          inFlight={inFlight}
          scrollContainerRef={streamScrollRef}
          onSaveToNote={onSaveTurnToNote}
          onRecordRuling={onRecordRuling}
          onRecordMemory={onRecordMemory}
          onInspectCitations={onOpenWorkbenchCitations}
          onOpenSettings={onOpenSettings}
          onNotify={onNotify}
        />
      </div>

      {/* Tablet / Android Gesture-Bar Safe Composer Dock */}
      <div className="composer-dock bg-page">
        <div className="mx-auto w-full max-w-[708px] px-4 md:px-6" style={{ viewTransitionName: "composer" }}>
          <PromptBar
            key={sessionKey}
            mode="docked"
            persona={persona}
            spaces={store.activeSpaces}
            activeSpaceId={effectiveSpaceId}
            activeSpaceNotes={activeNotes}
            bots={store.bots}
            busy={isBusy}
            focusTrigger={focusTrigger}
            dismissOverlaySignal={dismissOverlaySignal}
            draftRestore={draftRestore}
            onSelectPersona={onSelectPersona}
            onSelectSpace={onSelectSpaceFromChin}
            onOpenDocuments={() => {
              if (effectiveSpaceId) onOpenWorkbenchNote(effectiveSpaceId);
              else onOpenWorkbenchDefault();
            }}
            onNotify={onNotify}
            onSubmit={({ text, chips }) => onSendPrompt(text, chips, { restoreFocus: true })}
          />
        </div>
      </div>
    </>
  );
}
