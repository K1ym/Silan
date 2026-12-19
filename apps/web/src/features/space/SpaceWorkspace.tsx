import { useEffect, useState } from "react";
import {
  ArrowUp,
  CaretDown,
  CaretRight,
  Code,
  Folder,
  Plus,
  Scales,
  SidebarSimple,
  Sparkle,
} from "@/ui/icons";
import type { DaemonSpaceBot, DaemonWorkstream } from "@/api/silanTypes";
import { SpaceNoteView } from "@/features/space/SpaceNoteView";
import { SpaceMandatePanel } from "@/features/space/SpacePanels";
import { botRecordToPersona } from "@/hooks/storeDefaults";
import { redactAllSecrets } from "@/lib/promptHelpers";
import {
  MAIN_BRAIN_PERSONA,
  type ActionOutcome,
  type BotRecord,
  type NoteBlock,
  type Persona,
  type SpaceCommitment,
  type SpaceDeliberation,
  type SpaceItem,
  type SpaceNote,
} from "@/types/domain";
import { cn } from "@/lib/cn";

/**
 * Calm Flagship Space Studio (100% Real Wave A Data — Zero Mock Fixtures):
 * - Centered 740px editorial column:
 *   1. Quiet Header (monogram + Outfit/CJK H1 + real description)
 *   2. Liquid Glass Rimmed Embedded Composer (isolated per-space drafts + secret guard)
 *   3. Two-Slot Hairline Strip: 本地文件与目录 (opens Right Workbench Files) | 空间裁决与约定
 *   4. Craft-style Miniature Living Note Gallery (click opens in-place or Right Workbench!)
 */
export function SpaceWorkspace({
  space,
  notes,
  deliberations,
  commitments,
  spaceBots = [],
  workstreams = [],
  bots,
  rulingJump = null,
  persona,
  onSelectPersona,
  onCreateNote,
  onUpdateNoteBlocks,
  onDeleteNote,
  onAddDeliberation,
  onToggleCommitment,
  onOpenWorkbenchNote,
  onOpenWorkbenchFiles,
  onSubmitPrompt,
  onNotify,
}: {
  space: SpaceItem;
  notes: SpaceNote[];
  deliberations: SpaceDeliberation[];
  commitments: SpaceCommitment[];
  spaceBots?: DaemonSpaceBot[];
  workstreams?: DaemonWorkstream[];
  bots: BotRecord[];
  rulingJump?: { id: string; nonce: number } | null;
  persona: Persona;
  onSelectPersona: (persona: Persona) => void;
  onCreateNote: (spaceId: string) => Promise<ActionOutcome<SpaceNote>>;
  onUpdateNoteBlocks: (
    spaceId: string,
    noteId: string,
    blocks: NoteBlock[],
    expectedBaseRevision?: number,
  ) => Promise<ActionOutcome<{ revision: number }>>;
  onDeleteNote?: (spaceId: string, noteId: string) => Promise<ActionOutcome>;
  onAddDeliberation: (
    spaceId: string,
    input: { chosen: string; flipCondition: string },
  ) => Promise<ActionOutcome>;
  onToggleCommitment: (id: string) => Promise<ActionOutcome>;
  onOpenWorkbenchNote: (spaceId: string, noteId: string) => void;
  onOpenWorkbenchFiles: (spaceId: string) => void;
  onSubmitPrompt: (text: string) => Promise<boolean> | boolean | void;
  onNotify: (msg: string) => void;
}) {
  const [openNoteId, setOpenNoteId] = useState<string | null>(null);
  const [mandateOpen, setMandateOpen] = useState(false);
  const [draftsBySpace, setDraftsBySpace] = useState<Record<string, string>>({});

  const draft = draftsBySpace[space.id] ?? "";
  const setDraft = (next: string) => setDraftsBySpace((cur) => ({ ...cur, [space.id]: next }));

  useEffect(() => {
    setOpenNoteId(null);
    setMandateOpen(false);
  }, [space.id]);

  useEffect(() => {
    if (rulingJump && rulingJump.nonce > 0) {
      setOpenNoteId(null);
      setMandateOpen(true);
    }
  }, [rulingJump]);

  const openNote = openNoteId ? notes.find((n) => n.id === openNoteId) ?? null : null;

  if (openNote) {
    return (
      <SpaceNoteView
        key={openNote.id}
        spaceName={space.name}
        note={openNote}
        onSaveBlocks={(blocks, expectedBaseRevision) =>
          onUpdateNoteBlocks(space.id, openNote.id, blocks, expectedBaseRevision)
        }
        onDeleteNote={onDeleteNote ? () => onDeleteNote(space.id, openNote.id) : undefined}
        onBack={() => setOpenNoteId(null)}
        onNotify={onNotify}
      />
    );
  }

  const openCommitCount = commitments.filter((c) => !c.done).length;
  const availablePersonas: Persona[] = [
    MAIN_BRAIN_PERSONA,
    ...bots
      .filter((b) => !b.isMainBrain && b.lifecycleState !== "archived" && b.activeSpaceIds.includes(space.id))
      .map(botRecordToPersona),
  ];

  const handleDraftChange = (val: string) => {
    const { cleaned, redactedCount } = redactAllSecrets(val);
    if (redactedCount > 0) {
      setDraft(cleaned);
      onNotify("已拦截明文凭据，请勿在对话输入框中粘贴密钥原文");
      return;
    }
    setDraft(val);
  };

  const submitSpacePrompt = async () => {
    if (!draft.trim()) return;
    const { cleaned, redactedCount } = redactAllSecrets(draft);
    if (redactedCount > 0) {
      setDraft(cleaned);
      onNotify("已拦截明文凭据，已自动替换为占位符");
      return;
    }
    const pendingText = draft;
    const accepted = await onSubmitPrompt(pendingText);
    if (accepted === false) return;
    setDraft("");
  };

  const handleCreateNote = async () => {
    const res = await onCreateNote(space.id);
    if (!res.ok || !res.data) {
      onNotify(res.message);
      return;
    }
    setOpenNoteId(res.data.id);
  };

  const cyclePersona = () => {
    if (availablePersonas.length <= 1) return;
    const idx = availablePersonas.findIndex((p) => p.id === persona.id);
    onSelectPersona(availablePersonas[(idx + 1) % availablePersonas.length]);
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-page">
      <div
        key={space.id}
        className="anim-fade-up mx-auto w-full max-w-[740px] px-5 pt-7 pb-20 md:px-8 md:pt-10"
      >
        {/* 1. Quiet Editorial Header */}
        <div className="mb-6 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <span className="flex size-6.5 shrink-0 items-center justify-center rounded-row bg-ink text-meta font-medium text-surface">
                {space.isCode ? <Code size={13} /> : space.monogram}
              </span>
              <h1 className="truncate font-display text-display font-title tracking-display leading-display text-ink md:text-display-lg">
                {space.name}
              </h1>
            </div>
            {space.description && (
              <p className="mt-1.5 text-ui text-ink-3">{space.description}</p>
            )}
          </div>
        </div>

        {/* 2. Liquid Glass Rimmed Embedded Space Composer */}
        <div className="mb-5">
          <div className="mat-glass-rim shadow-composer focus-within:shadow-composer-focus">
            <div className="flex flex-col rounded-composer-inner bg-composer px-4 pt-3.5 pb-2.5">
              <textarea
                rows={2}
                value={draft}
                onChange={(e) => handleDraftChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    submitSpacePrompt();
                  }
                }}
                placeholder={`在「${space.name}」里开启对话，输入 @Bot 自动挂载助手…`}
                aria-label={`在 ${space.name} 中发问`}
                className="composer-textarea min-h-[46px] w-full resize-none bg-transparent text-base leading-composer text-ink placeholder:text-ink-3 max-sm:text-subhead"
              />

              <div className="mt-1.5 flex items-center justify-between gap-2">
                <div className="-ml-1.5 flex items-center gap-1">
                  <button
                    type="button"
                    onClick={cyclePersona}
                    disabled={availablePersonas.length <= 1}
                    title={availablePersonas.length > 1 ? "切换本空间已挂载视角" : "当前仅 Silan 主脑"}
                    className="inline-flex h-7 items-center gap-1.5 rounded-full px-2 text-meta font-medium text-ink-2 transition-colors enabled:hover:bg-hover enabled:hover:text-ink disabled:cursor-default"
                  >
                    {persona.blindReview ? (
                      <span className="size-1.5 rounded-full bg-amber" />
                    ) : (
                      <Sparkle size={12.5} className="text-ink-3" />
                    )}
                    <span>{persona.name}</span>
                    {availablePersonas.length > 1 && (
                      <CaretDown size={11.5} className="text-ink-3" />
                    )}
                  </button>
                </div>

                <button
                  type="button"
                  aria-label="发送"
                  disabled={!draft.trim()}
                  onClick={submitSpacePrompt}
                  className={cn(
                    "flex size-8 items-center justify-center rounded-full transition-[background-color,color,transform] duration-fast enabled:active:scale-[0.94]",
                    draft.trim() ? "bg-ink text-surface shadow-send" : "bg-inset text-ink-3",
                  )}
                >
                  <ArrowUp size={15} weight="bold" />
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* 3. Two-Slot Hairline Strip: Mounted Local Files (opens Right Workbench) | Rulings & Team */}
        <div className="mb-7 grid overflow-hidden rounded-drawer border border-line bg-surface sm:grid-cols-2">
          <button
            type="button"
            onClick={() => onOpenWorkbenchFiles(space.id)}
            className="flex items-center justify-between gap-3 px-4 py-3.5 text-left transition-colors hover:bg-hover"
          >
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-ui font-medium text-ink">
                <Folder size={14} className="text-ink-3" />
                <span>本地文件与目录</span>
              </div>
              <div
                className="mt-0.5 truncate text-meta text-ink-3"
                title={space.mountedFolders.join(" · ") || undefined}
              >
                {space.mountedFolders.length > 0 ? (
                  <span className="font-mono">
                    {space.mountedFolders[0].split("/").filter(Boolean).slice(-2).join("/")}
                  </span>
                ) : (
                  <span>未挂载目录 · 点击在右侧工作台配置</span>
                )}
              </div>
            </div>
            <SidebarSimple size={14.5} className="shrink-0 scale-x-[-1] text-ink-4" />
          </button>

          <button
            type="button"
            aria-expanded={mandateOpen}
            onClick={() => setMandateOpen((v) => !v)}
            className={cn(
              "flex items-center justify-between gap-3 border-t border-line px-4 py-3.5 text-left transition-colors hover:bg-hover sm:border-t-0 sm:border-l",
              mandateOpen && "bg-hover-2",
            )}
          >
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-ui font-medium text-ink">
                <Scales size={14} className="text-ink-3" />
                <span>空间裁决与约定</span>
              </div>
              <div className="mt-0.5 truncate text-meta text-ink-3 tabular-nums">
                {deliberations.length} 条裁决 · {openCommitCount} 项承诺 · {spaceBots.length} 位 Bot
              </div>
            </div>
            <CaretRight
              size={14}
              className={cn(
                "shrink-0 text-ink-4 transition-transform duration-fast",
                mandateOpen && "rotate-90 text-ink",
              )}
            />
          </button>
        </div>

        {mandateOpen && (
          <SpaceMandatePanel
            deliberations={deliberations}
            commitments={commitments}
            spaceBots={spaceBots}
            workstreams={workstreams}
            rulingJump={rulingJump}
            onAddDeliberation={async (chosen, flipCondition) => {
              const res = await onAddDeliberation(space.id, { chosen, flipCondition });
              onNotify(res.message);
              return res;
            }}
            onToggleCommitment={(id) => {
              void onToggleCommitment(id).then((res) => {
                if (!res.ok) onNotify(res.message);
              });
            }}
            onNotify={onNotify}
            onClose={() => setMandateOpen(false)}
          />
        )}

        {/* 4. Craft-Grade Miniature Living Document Gallery */}
        <section>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-meta font-medium tracking-caps text-ink-3">动态笔记</h2>
            <button
              type="button"
              onClick={() => void handleCreateNote()}
              className="inline-flex items-center gap-1 rounded-control px-1.5 py-0.5 text-meta text-ink-3 transition-colors hover:bg-hover hover:text-ink"
            >
              <Plus size={12.5} />
              <span>新建</span>
            </button>
          </div>

          {notes.length === 0 ? (
            <div className="mat-card-dashed rounded-drawer px-5 py-8 text-center">
              <p className="text-ui font-medium text-ink">这里还没有动态笔记</p>
              <p className="mt-1 text-meta text-ink-3">
                新建一篇动态笔记沉淀空间思路，或直接在上方对话流中把结论存为笔记。
              </p>
            </div>
          ) : (
            <div className="grid gap-3.5 sm:grid-cols-3">
              {notes.map((note) => (
                <div
                  key={note.id}
                  className="group/paper relative flex h-[158px] flex-col justify-between overflow-hidden rounded-drawer bg-surface p-4 text-left shadow-card transition-[box-shadow,transform] duration-fast hover:-translate-y-0.5 hover:shadow-raised"
                >
                  <button
                    type="button"
                    onClick={() => setOpenNoteId(note.id)}
                    className="min-h-0 flex-1 overflow-hidden text-left"
                  >
                    <div className="line-clamp-1 text-base font-medium text-ink">
                      {note.title}
                    </div>
                    <p className="mt-2 line-clamp-3 text-ui leading-composer text-ink-3">
                      {note.blocks[0]?.body ?? note.summary}
                    </p>
                  </button>

                  <div className="mt-2 flex items-center justify-between text-meta text-ink-3 tabular-nums">
                    <span className="font-mono">v{note.revision} · {note.updatedAt}</span>
                    <button
                      type="button"
                      title="在右侧工作台打开"
                      aria-label={`在右侧工作台打开 ${note.title}`}
                      onClick={() => onOpenWorkbenchNote(space.id, note.id)}
                      className="rounded-control p-1 text-ink-3 opacity-80 transition-colors hover:bg-hover hover:text-ink"
                    >
                      <SidebarSimple size={13} className="scale-x-[-1]" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
