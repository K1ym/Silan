import { Folder, Plus, SidebarSimple } from "@/ui/icons";
import { PromptBar } from "@/components/PromptBar";
import { SilanLogo, type SilanMotionState } from "@/ui/SilanLogo";
import { SilanUiIcon } from "@/ui/SilanUiIcon";
import type {
  AttachedChip,
  BotRecord,
  Persona,
  SpaceItem,
  SpaceNote,
} from "@/types/domain";
import { cn } from "@/lib/cn";

/**
 * Serene Zero-Mock Home Stage:
 * - Official Canon C-B Frameless Liquid Glass Quarter Forget-Me-Not (52px)
 * - Clean Outfit / CJK editorial heading strictly reflecting real Space/Bot state
 * - Optical Liquid Glass rimmed composer + sculpted chin
 * - Real contextual entry chips (zero fake demo quick-actions!)
 */
export function HeroStage({
  sessionKey,
  persona,
  spaces,
  activeSpace,
  activeSpaceId,
  activeSpaceNotes,
  bots,
  flowerState,
  busy,
  focusTrigger,
  dismissOverlaySignal,
  draftRestore = null,
  heroOverlayOpen,
  onSelectPersona,
  onSelectSpace,
  onOpenDocuments,
  onOpenFiles,
  onOpenAllSpaces,
  onOpenWorkbench,
  onOverlayChange,
  onNotify,
  onSubmitPrompt,
}: {
  sessionKey: number;
  persona: Persona;
  spaces: SpaceItem[];
  activeSpace: SpaceItem | null;
  activeSpaceId: string | null;
  activeSpaceNotes: SpaceNote[];
  bots: BotRecord[];
  flowerState: SilanMotionState;
  busy: boolean;
  focusTrigger: number;
  dismissOverlaySignal?: number;
  draftRestore?: { text: string; chips: AttachedChip[]; nonce: number } | null;
  heroOverlayOpen: boolean;
  onSelectPersona: (persona: Persona) => void;
  onSelectSpace: (spaceId: string | null) => void;
  onOpenDocuments: () => void;
  onOpenFiles: () => void;
  onOpenAllSpaces: () => void;
  onOpenWorkbench: () => void;
  onOverlayChange: (open: boolean) => void;
  onNotify: (msg: string) => void;
  onSubmitPrompt: (payload: { text: string; chips: AttachedChip[] }) => Promise<boolean> | boolean | void;
}) {
  const heading = persona.isRole
    ? `与 ${persona.name} 开始对话`
    : activeSpace
      ? `${activeSpace.name}`
      : "此刻想理清什么？";

  const subtext = persona.isRole
    ? persona.isolationNote ?? persona.roleLabel
    : activeSpace?.description || (activeSpace ? "所有笔记、裁决与本地语境已就绪" : "选择空间沉淀长期记忆，或直接发起单次提问");

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5">
      <div className="anim-fade-up mx-auto my-auto flex w-full max-w-[660px] flex-col items-center py-8 pb-16 md:pb-24">
        {/* Official Canon C-B Frameless Liquid Glass Quarter Forget-Me-Not */}
        <div className="mb-7 flex flex-col items-center text-center">
          <div className="mb-3.5 flex items-center justify-center">
            {persona.isRole && persona.monogram ? (
              <div className="flex size-11 items-center justify-center rounded-drawer bg-surface font-display text-title font-heading text-ink shadow-card">
                {persona.monogram}
              </div>
            ) : (
              <SilanLogo size={52} variant="quarter-glass" state={flowerState} />
            )}
          </div>

          <h1
            key={heading}
            className="anim-fade-up font-display text-display font-title tracking-display leading-display text-ink md:text-display-lg"
          >
            {heading}
          </h1>
          <p className="mt-1.5 max-w-[480px] text-ui text-ink-3">{subtext}</p>
        </div>

        {/* Liquid Glass Rimmed Composer + Real Scope Chin */}
        <div className="w-full" style={{ viewTransitionName: "composer" }}>
          <PromptBar
            key={sessionKey}
            mode="hero"
            persona={persona}
            spaces={spaces}
            activeSpaceId={activeSpaceId}
            activeSpaceNotes={activeSpaceNotes}
            bots={bots}
            busy={busy}
            focusTrigger={focusTrigger}
            dismissOverlaySignal={dismissOverlaySignal}
            draftRestore={draftRestore}
            onSelectPersona={onSelectPersona}
            onSelectSpace={onSelectSpace}
            onOpenDocuments={onOpenDocuments}
            onOverlayChange={onOverlayChange}
            onNotify={onNotify}
            onSubmit={onSubmitPrompt}
          />
        </div>

        {/* Quiet Real Utility Triggers (Zero mock prompt theater) */}
        <div
          aria-hidden={heroOverlayOpen}
          className={cn(
            "mt-5 flex flex-wrap items-center justify-center gap-1.5 transition-opacity duration-fast",
            heroOverlayOpen && "pointer-events-none opacity-0",
          )}
        >
          {spaces.length === 0 ? (
            <button
              type="button"
              tabIndex={heroOverlayOpen ? -1 : 0}
              onClick={onOpenAllSpaces}
              className="inline-flex h-8.5 items-center gap-1.5 rounded-full px-3 text-ui text-ink-2 transition-colors hover:bg-hover hover:text-ink"
            >
              <Plus size={14} />
              <span>新建空间</span>
            </button>
          ) : (
            <>
              {activeSpace && (
                <button
                  type="button"
                  tabIndex={heroOverlayOpen ? -1 : 0}
                  onClick={onOpenDocuments}
                  className="inline-flex h-8.5 items-center gap-1.5 rounded-full px-3 text-ui text-ink-3 transition-colors hover:bg-hover hover:text-ink"
                >
                  <SilanUiIcon name="dynamic-note" size={14} />
                  <span>动态笔记 ({activeSpaceNotes.length})</span>
                </button>
              )}
              {activeSpace && (
                <button
                  type="button"
                  tabIndex={heroOverlayOpen ? -1 : 0}
                  onClick={onOpenFiles}
                  className="inline-flex h-8.5 items-center gap-1.5 rounded-full px-3 text-ui text-ink-3 transition-colors hover:bg-hover hover:text-ink"
                >
                  <Folder size={13.5} />
                  <span>本地文件 ({activeSpace.mountedFolders.length})</span>
                </button>
              )}
              <button
                type="button"
                tabIndex={heroOverlayOpen ? -1 : 0}
                onClick={onOpenWorkbench}
                className="inline-flex h-8.5 items-center gap-1.5 rounded-full px-3 text-ui text-ink-3 transition-colors hover:bg-hover hover:text-ink"
              >
                <SidebarSimple size={13.5} className="scale-x-[-1]" />
                <span>打开工作台</span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
