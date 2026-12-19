import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowsInSimple,
  ArrowsOutSimple,
  BookOpen,
  FileText,
  Pulse,
  X,
} from "@/ui/icons";
import type {
  DaemonEffectSummary,
  DaemonWorkstream,
  ProviderProbeOverview,
  SpendSummaryResponse,
} from "@/api/silanTypes";
import type { DaemonSectionErrors } from "@/hooks/daemonHydrate";
import { DocumentSurface } from "@/components/workbench/DocumentSurface";
import { ExecutionSurface } from "@/components/workbench/ExecutionSurface";
import { ContextSurface } from "@/components/workbench/ContextSurface";
import { IconButton } from "@/ui/IconButton";
import { OverlaySheet } from "@/ui/OverlaySheet";
import type {
  ActionOutcome,
  BotRecord,
  ConversationTurn,
  NoteBlock,
  Persona,
  SpaceItem,
  SpaceNote,
  WhiteBoxMemory,
  WorkbenchTab,
  WorkbenchTarget,
} from "@/types/domain";
import { cn } from "@/lib/cn";

function targetToTab(target: WorkbenchTarget): WorkbenchTab {
  if (target.kind === "document-index" || target.kind === "note" || target.kind === "file") {
    return "document";
  }
  if (target.kind === "execution") return "execution";
  return "context";
}

/**
 * Unified A + B + C Adaptive Right Workbench (`WorkbenchHost`):
 * - Inspector Gear (C narrow + B flat multi-surface): `360px` desktop / `320px` tablet floating sheet
 *   with card-free `文件 / 执行 / 语境` hairline surfaces.
 * - Artifact Stage Gear (A focused canvas + C wide): `580px` desktop / `88vw` tablet immersive canvas
 *   when opening a Living Note or Local File; header morphs into a serene `← 文件 / title` breadcrumb.
 * - Respects manual user drag or width toggle without layout jitter across tab switches.
 */
export function WorkbenchHost({
  open,
  isDesktop,
  topModalOpen = false,
  target,
  width,
  isWide,
  onResizeWidth,
  onToggleWide,
  onSwitchTab,
  onSelectTarget,
  onClose,
  documentSpace,
  contextSpace,
  notes,
  persona,
  bots,
  inFlight,
  turns,
  memories,
  workstreams,
  effects = [],
  spendSummary,
  providerOverview,
  sectionErrors,
  onCreateNote,
  onUpdateNoteBlocks,
  onDeleteNote,
  onUpdateMountedFolders,
  onDecideEffect,
  onOpenSettings,
  onNotify,
}: {
  open: boolean;
  isDesktop: boolean;
  topModalOpen?: boolean;
  target: WorkbenchTarget;
  width: number;
  isWide: boolean;
  onResizeWidth: (next: number) => void;
  onToggleWide: () => void;
  onSwitchTab: (tab: WorkbenchTab) => void;
  onSelectTarget: (target: WorkbenchTarget) => void;
  onClose: () => void;
  documentSpace: SpaceItem | null;
  contextSpace: SpaceItem | null;
  notes: SpaceNote[];
  persona: Persona;
  bots: BotRecord[];
  inFlight: { prompt: string; speaker: Persona; spaceId: string | null; startedAtMs: number } | null;
  turns: ConversationTurn[];
  memories: WhiteBoxMemory[];
  workstreams: DaemonWorkstream[];
  effects?: DaemonEffectSummary[];
  spendSummary: SpendSummaryResponse | null;
  providerOverview: ProviderProbeOverview | null;
  sectionErrors: DaemonSectionErrors;
  onCreateNote: (spaceId: string) => Promise<ActionOutcome<SpaceNote>>;
  onUpdateNoteBlocks: (
    spaceId: string,
    noteId: string,
    blocks: NoteBlock[],
    expectedBaseRevision?: number,
  ) => Promise<ActionOutcome<{ revision: number }>>;
  onDeleteNote?: (spaceId: string, noteId: string) => Promise<ActionOutcome>;
  onUpdateMountedFolders: (spaceId: string, folders: string[]) => Promise<ActionOutcome>;
  onDecideEffect?: (effectId: string, action: "authorize" | "cancel") => Promise<ActionOutcome>;
  onOpenSettings: () => void;
  onNotify: (msg: string) => void;
}) {
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const draggingRef = useRef(false);
  const [dragging, setDragging] = useState(false);

  const activeTab = targetToTab(target);
  const isNoteStage = target.kind === "note";
  const isFileStage = target.kind === "file" && Boolean(target.path);
  const isArtifactStage = isNoteStage || isFileStage;

  const activeNote = isNoteStage ? notes.find((n) => n.id === target.noteId) ?? null : null;
  const stageTitle = isNoteStage
    ? activeNote?.title ?? "动态笔记"
    : isFileStage && target.path
      ? target.path.split("/").pop() ?? target.path
      : "";

  const activeAgentTurn = (() => {
    const requestedId =
      target.kind === "context" || target.kind === "execution" ? target.turnId : undefined;
    if (requestedId) {
      const exact = turns.find(
        (t): t is Extract<ConversationTurn, { role: "agent" }> =>
          t.role === "agent" && t.id === requestedId,
      );
      if (exact) return exact;
    }
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      const t = turns[i];
      if (t.role === "agent") return t;
    }
    return null;
  })();

  useEffect(() => {
    if (!open || isDesktop) return;
    const raf = window.requestAnimationFrame(() => closeBtnRef.current?.focus());
    return () => window.cancelAnimationFrame(raf);
  }, [open, isDesktop]);

  useEffect(() => {
    if (!open || topModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, topModalOpen, onClose]);

  const startResize = (e: React.PointerEvent) => {
    e.preventDefault();
    draggingRef.current = true;
    setDragging(true);
    const onMove = (ev: PointerEvent) => {
      if (!draggingRef.current) return;
      const maxAllowed = Math.max(400, Math.min(680, window.innerWidth - 480));
      const next = Math.max(320, Math.min(maxAllowed, window.innerWidth - ev.clientX));
      onResizeWidth(next);
    };
    const onUp = () => {
      draggingRef.current = false;
      setDragging(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const exitArtifactStage = () => {
    const spId =
      target.kind === "note" || target.kind === "file"
        ? target.spaceId
        : documentSpace?.id;
    onSelectTarget({
      kind: "document-index",
      spaceId: spId,
      subMode: isFileStage ? "files" : "notes",
    });
  };

  const tabs: { id: WorkbenchTab; label: string; icon: typeof FileText }[] = [
    { id: "document", label: "文件", icon: FileText },
    { id: "execution", label: "执行", icon: Pulse },
    { id: "context", label: "语境", icon: BookOpen },
  ];

  const sheetInner = (
    <div className="mat-sheet relative flex h-full w-full flex-col overflow-hidden rounded-sheet">
      {/* Adaptive Header: Morphs cleanly between 3-Tab Inspector & Focused Artifact Breadcrumb */}
      <div className="mat-sheet-header flex h-[52px] shrink-0 items-center justify-between gap-2 px-3">
        {isArtifactStage ? (
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <button
              type="button"
              onClick={exitArtifactStage}
              className="inline-flex h-7.5 shrink-0 items-center gap-1 rounded-full px-2 text-meta font-medium text-ink-3 transition-colors hover:bg-hover hover:text-ink"
            >
              <ArrowLeft size={13.5} />
              <span>{isFileStage ? "目录" : "文件"}</span>
            </button>
            <span className="text-line-strong">/</span>
            <span
              className={cn(
                "min-w-0 truncate text-ui font-medium text-ink",
                isFileStage && "font-mono text-meta",
              )}
              title={stageTitle}
            >
              {stageTitle}
            </span>
          </div>
        ) : (
          <div
            role="tablist"
            aria-label="右侧工作台视图"
            className="mat-segmented inline-flex items-center gap-0.5 rounded-full p-0.5"
          >
            {tabs.map((t) => {
              const Icon = t.icon;
              const active = activeTab === t.id;
              return (
                <button
                  key={t.id}
                  role="tab"
                  type="button"
                  aria-selected={active}
                  onClick={() => onSwitchTab(t.id)}
                  className={cn(
                    "inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-ui transition-[background-color,color,box-shadow] duration-fast",
                    active
                      ? "bg-surface font-medium text-ink shadow-pill"
                      : "text-ink-3 hover:text-ink",
                  )}
                >
                  <Icon size={13.5} weight={active ? "duotone" : "regular"} />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>
        )}

        <div className="flex shrink-0 items-center gap-0.5">
          <IconButton
            size="xs"
            aria-label={isWide ? "切回窄检视态" : "展开为沉浸宽舞台"}
            title={isWide ? "切回窄检视态" : "展开为沉浸宽舞台"}
            onClick={onToggleWide}
          >
            {isWide ? <ArrowsInSimple size={14} /> : <ArrowsOutSimple size={14} />}
          </IconButton>
          <IconButton
            ref={closeBtnRef}
            size="xs"
            aria-label="关闭右侧工作台"
            title="关闭工作台 (Esc)"
            onClick={onClose}
          >
            <X size={15} />
          </IconButton>
        </div>
      </div>

      {/* Active Flat / Stage Surface */}
      {activeTab === "document" && (
        <DocumentSurface
          space={documentSpace}
          notes={notes}
          target={target}
          onSelectTarget={onSelectTarget}
          onCreateNote={onCreateNote}
          onUpdateNoteBlocks={onUpdateNoteBlocks}
          onDeleteNote={onDeleteNote}
          onUpdateMountedFolders={onUpdateMountedFolders}
          onNotify={onNotify}
        />
      )}

      {activeTab === "execution" && (
        <ExecutionSurface
          inFlight={inFlight}
          activeTurn={activeAgentTurn}
          effects={effects}
          effectsError={sectionErrors.effects}
          onDecideEffect={onDecideEffect}
          onOpenSettings={onOpenSettings}
          onNotify={onNotify}
        />
      )}

      {activeTab === "context" && (
        <ContextSurface
          space={contextSpace}
          persona={persona}
          bots={bots}
          activeTurn={activeAgentTurn}
          memories={memories}
          workstreams={workstreams}
          spendSummary={spendSummary}
          providerOverview={providerOverview}
          sectionErrors={sectionErrors}
          onOpenSettings={onOpenSettings}
        />
      )}
    </div>
  );

  if (!open) return null;

  if (isDesktop) {
    return (
      <aside
        aria-label="Silan 右侧工作台"
        style={{ width: `${width}px` }}
        className={cn(
          "relative h-full shrink-0 py-2.5 pr-2.5 pl-1.5",
          !dragging && "transition-[width] duration-sheet ease-rail",
        )}
      >
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="调整右侧工作台宽度"
          onPointerDown={startResize}
          className="group/drag absolute inset-y-6 left-0 z-20 flex w-2.5 cursor-col-resize items-center justify-center"
        >
          <span className="h-10 w-[3px] rounded-full bg-transparent transition-colors group-hover/drag:bg-line-accent" />
        </div>
        {sheetInner}
      </aside>
    );
  }

  return (
    <OverlaySheet
      open={open}
      side="right"
      label="Silan 右侧工作台"
      className={cn(
        "transition-[width] duration-sheet ease-rail",
        isWide ? "w-[88vw] max-w-[700px]" : "w-[320px] max-w-[86vw]",
      )}
      onClose={onClose}
    >
      {sheetInner}
    </OverlaySheet>
  );
}
