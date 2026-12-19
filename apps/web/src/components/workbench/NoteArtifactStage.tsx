import { useEffect, useRef, useState } from "react";
import { Copy, Trash } from "@/ui/icons";
import { redactAllSecrets } from "@/lib/promptHelpers";
import type { ActionOutcome, NoteBlock, SpaceItem, SpaceNote } from "@/types/domain";

/**
 * Pure Edge-to-Edge Living Note Artifact Stage (Wide Workbench Gear):
 * - Zero outer card-in-card wrapper; writes directly onto the sheet canvas.
 * - Preserves RT-5 frozen `baseRevision` conflict safety across background WS refreshes.
 */
export function NoteArtifactStage({
  space,
  note,
  onUpdateNoteBlocks,
  onDeleteNote,
  onNotify,
}: {
  space: SpaceItem;
  note: SpaceNote;
  onUpdateNoteBlocks: (
    spaceId: string,
    noteId: string,
    blocks: NoteBlock[],
    expectedBaseRevision?: number,
  ) => Promise<ActionOutcome<{ revision: number }>>;
  onDeleteNote?: (spaceId: string, noteId: string) => Promise<ActionOutcome>;
  onNotify: (msg: string) => void;
}) {
  const [editingBlockId, setEditingBlockId] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState("");
  const [localBlocks, setLocalBlocks] = useState<NoteBlock[]>(note.blocks);
  const [localRevision, setLocalRevision] = useState(note.revision);
  const [conflictMsg, setConflictMsg] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const editingBaseRevRef = useRef<number | null>(null);
  const activeNoteIdRef = useRef<string | null>(note.id);
  const savingRef = useRef(false);

  // RT-5: Only reset editor when active note ID changes; never drop active draft on background refresh.
  useEffect(() => {
    const idChanged = activeNoteIdRef.current !== note.id;
    activeNoteIdRef.current = note.id;
    if (idChanged) {
      setLocalBlocks(note.blocks);
      setLocalRevision(note.revision);
      setEditingBlockId(null);
      setEditingDraft("");
      setConflictMsg(null);
      editingBaseRevRef.current = null;
      return;
    }
    if (!editingBlockId && !conflictMsg) {
      setLocalBlocks(note.blocks);
      setLocalRevision(note.revision);
    }
  }, [note.id, note.blocks, note.revision, editingBlockId, conflictMsg]);

  const startBlockEdit = (block: NoteBlock) => {
    setEditingBlockId(block.id);
    setEditingDraft(block.body);
    setConflictMsg(null);
    editingBaseRevRef.current = localRevision;
  };

  const commitBlock = async (blockId: string, nextBody: string) => {
    if (savingRef.current) return;
    const prev = localBlocks.find((b) => b.id === blockId);
    if (!prev || prev.body === nextBody) {
      setEditingBlockId(null);
      setEditingDraft("");
      editingBaseRevRef.current = null;
      return;
    }
    if (redactAllSecrets(nextBody).redactedCount > 0) {
      onNotify("检测到疑似明文凭据，已阻止写入动态笔记");
      return;
    }
    const baseRev = editingBaseRevRef.current ?? localRevision;
    const next = localBlocks.map((b) =>
      b.id === blockId ? { ...b, body: nextBody, author: "human" as const } : b,
    );
    savingRef.current = true;
    const res = await onUpdateNoteBlocks(space.id, note.id, next, baseRev);
    savingRef.current = false;
    if (!res.ok) {
      setConflictMsg(res.message);
      setEditingBlockId(blockId);
      setEditingDraft(nextBody);
      onNotify(res.message);
      return;
    }
    setLocalBlocks(next);
    setEditingBlockId(null);
    setEditingDraft("");
    setConflictMsg(null);
    editingBaseRevRef.current = null;
    if (res.data?.revision !== undefined) setLocalRevision(res.data.revision);
  };

  const copyNoteMarkdown = () => {
    const md = [
      `# ${note.title}`,
      "",
      ...localBlocks.flatMap((b) => (b.heading ? [`## ${b.heading}`, "", b.body, ""] : [b.body, ""])),
    ].join("\n");
    void navigator.clipboard
      ?.writeText(md)
      .then(() => onNotify(`已复制《${note.title}》Markdown`))
      .catch(() => onNotify("剪贴板写入被拒绝"));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-page">
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
        <div className="mx-auto max-w-[600px]">
          <div className="flex items-start justify-between gap-3 border-b border-line-soft pb-4">
            <div className="min-w-0">
              <h2 className="font-display text-heading font-title tracking-display leading-heading text-ink">
                {note.title}
              </h2>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-meta text-ink-3 tabular-nums">
                <span>{space.name}</span>
                <span>·</span>
                <span>{note.wordCount}</span>
                <span>·</span>
                <span className="font-mono">v{localRevision}</span>
                <span>·</span>
                <span>点击段落原位编辑</span>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                aria-label="复制 Markdown"
                title="复制 Markdown"
                onClick={copyNoteMarkdown}
                className="flex size-7.5 shrink-0 items-center justify-center rounded-control text-ink-3 transition-colors hover:bg-hover hover:text-ink"
              >
                <Copy size={14} />
              </button>
              {onDeleteNote &&
                (confirmDelete ? (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(false)}
                      className="rounded-control px-2 py-1 text-micro text-ink-3 hover:bg-hover hover:text-ink"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={() => {
                        setDeleting(true);
                        void onDeleteNote(space.id, note.id).then((res) => {
                          setDeleting(false);
                          setConfirmDelete(false);
                          onNotify(res.message);
                        });
                      }}
                      className="rounded-control bg-red-solid px-2 py-1 text-micro font-medium text-on-danger disabled:opacity-40"
                    >
                      {deleting ? "删除中…" : "确认删"}
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    aria-label="删除动态笔记"
                    title="删除动态笔记"
                    onClick={() => setConfirmDelete(true)}
                    className="flex size-7.5 shrink-0 items-center justify-center rounded-control text-ink-3 transition-colors hover:bg-hover hover:text-red"
                  >
                    <Trash size={14} />
                  </button>
                ))}
            </div>
          </div>

          {conflictMsg && (
            <div className="mt-4 flex items-center justify-between gap-2 rounded-popover border border-line-amber bg-amber-tint px-3 py-2 text-meta text-ink">
              <span>{conflictMsg}（草稿已保留）</span>
              <button
                type="button"
                onClick={() => {
                  setLocalBlocks(note.blocks);
                  setLocalRevision(note.revision);
                  setEditingBlockId(null);
                  setEditingDraft("");
                  setConflictMsg(null);
                  editingBaseRevRef.current = null;
                }}
                className="shrink-0 rounded-control bg-surface px-2 py-0.5 font-medium text-ink shadow-hairline"
              >
                加载 v{note.revision}
              </button>
            </div>
          )}

          <div className="mt-5 flex flex-col gap-5">
            {localBlocks.map((block) => {
              const editing = editingBlockId === block.id;
              return (
                <section key={block.id}>
                  {block.heading && (
                    <h3 className="mb-1.5 text-subhead font-medium text-ink">{block.heading}</h3>
                  )}
                  {editing ? (
                    <textarea
                      autoFocus
                      value={editingDraft}
                      onChange={(e) => setEditingDraft(e.target.value)}
                      rows={Math.max(3, Math.ceil(editingDraft.length / 40))}
                      aria-label={block.heading ?? "编辑工作台文档段落"}
                      onBlur={() => void commitBlock(block.id, editingDraft)}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                        if (e.key === "Escape") {
                          e.preventDefault();
                          e.stopPropagation();
                          setEditingBlockId(null);
                          setEditingDraft("");
                          setConflictMsg(null);
                          editingBaseRevRef.current = null;
                        } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                          e.preventDefault();
                          void commitBlock(block.id, editingDraft);
                        }
                      }}
                      className="w-full resize-none rounded-popover bg-canvas px-3 py-2.5 text-read leading-read text-ink outline-none ring-1 ring-line-strong"
                    />
                  ) : (
                    <p
                      role="button"
                      tabIndex={0}
                      onClick={() => startBlockEdit(block)}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          startBlockEdit(block);
                        }
                      }}
                      className="-mx-2.5 cursor-text whitespace-pre-wrap rounded-popover px-2.5 py-1.5 text-read leading-read text-ink-2 transition-colors hover:bg-hover"
                    >
                      {block.body || "（空段落，点击输入）"}
                    </p>
                  )}
                </section>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
