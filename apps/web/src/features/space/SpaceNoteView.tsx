import { useEffect, useRef, useState } from "react";
import { ArrowLeft, DownloadSimple, Trash } from "@/ui/icons";
import { redactAllSecrets } from "@/lib/promptHelpers";
import type { ActionOutcome, NoteBlock, SpaceNote } from "@/types/domain";

/**
 * Craft-Grade Living Note Canvas (`packages/notes` View Adapter — 100% Real Data):
 * - Ultra-thin 44px chrome bar with breadcrumb, authoritative server revision & Markdown export.
 * - Pure centered 660px porcelain/obsidian paper sheet (100% solid, zero glass blur on reading text).
 * - Freezes `baseRevision` when editing begins so background refreshes never defeat optimistic
 *   conflict detection or discard unsaved prose on HTTP 409.
 */
export function SpaceNoteView({
  spaceName,
  note,
  onSaveBlocks,
  onDeleteNote,
  onBack,
  onNotify,
}: {
  spaceName: string;
  note: SpaceNote;
  onSaveBlocks: (
    blocks: NoteBlock[],
    expectedBaseRevision: number,
  ) => Promise<ActionOutcome<{ revision: number }>>;
  onDeleteNote?: () => Promise<ActionOutcome>;
  onBack: () => void;
  onNotify: (msg: string) => void;
}) {
  const [blocks, setBlocks] = useState<NoteBlock[]>(note.blocks);
  const [revision, setRevision] = useState(note.revision);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState("");
  const [conflictMsg, setConflictMsg] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const editingBaseRevRef = useRef<number | null>(null);
  const noteIdRef = useRef(note.id);
  const savingRef = useRef(false);

  useEffect(() => {
    const idChanged = noteIdRef.current !== note.id;
    noteIdRef.current = note.id;
    if (idChanged) {
      setBlocks(note.blocks);
      setRevision(note.revision);
      setEditingId(null);
      setEditingDraft("");
      setConflictMsg(null);
      editingBaseRevRef.current = null;
      return;
    }
    if (!editingId && !conflictMsg) {
      setBlocks(note.blocks);
      setRevision(note.revision);
    }
  }, [note.id, note.blocks, note.revision, editingId, conflictMsg]);

  const startEditing = (block: NoteBlock) => {
    setEditingId(block.id);
    setEditingDraft(block.body);
    setConflictMsg(null);
    editingBaseRevRef.current = revision;
  };

  const commitBlockEdit = async (id: string, nextBody: string) => {
    if (savingRef.current) return;
    const prevBlock = blocks.find((b) => b.id === id);
    if (!prevBlock || prevBlock.body === nextBody) {
      setEditingId(null);
      setEditingDraft("");
      editingBaseRevRef.current = null;
      return;
    }
    if (redactAllSecrets(nextBody).redactedCount > 0) {
      onNotify("检测到疑似明文凭据，已阻止写入动态笔记");
      return;
    }
    const baseRev = editingBaseRevRef.current ?? revision;
    const next = blocks.map((b) =>
      b.id === id ? { ...b, body: nextBody, author: "human" as const } : b,
    );
    savingRef.current = true;
    const outcome = await onSaveBlocks(next, baseRev);
    savingRef.current = false;
    if (!outcome.ok) {
      setConflictMsg(outcome.message);
      setEditingId(id);
      setEditingDraft(nextBody);
      onNotify(outcome.message);
      return;
    }
    setBlocks(next);
    setEditingId(null);
    setEditingDraft("");
    setConflictMsg(null);
    editingBaseRevRef.current = null;
    if (outcome.data?.revision !== undefined) {
      setRevision(outcome.data.revision);
    }
  };

  const exportMarkdown = () => {
    const md = [
      `# ${note.title}`,
      "",
      ...blocks.flatMap((b) => (b.heading ? [`## ${b.heading}`, "", b.body, ""] : [b.body, ""])),
    ].join("\n");
    if (!navigator.clipboard?.writeText) {
      onNotify("当前浏览器环境不支持自动写入剪贴板");
      return;
    }
    void navigator.clipboard
      .writeText(md)
      .then(() => onNotify(`已复制《${note.title}》Markdown（v${revision}）`))
      .catch(() => onNotify("剪贴板写入被浏览器拒绝，请手动选中正文复制"));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-page">
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-line-soft px-4 md:px-6">
        <div className="flex min-w-0 items-center gap-2 text-ui">
          <button
            type="button"
            onClick={onBack}
            className="-ml-2 inline-flex h-7 items-center gap-1.5 rounded-control px-2 text-ink-3 transition-colors hover:bg-hover hover:text-ink"
          >
            <ArrowLeft size={14} />
            <span className="truncate">{spaceName}</span>
          </button>
          <span className="text-line-strong">/</span>
          <span className="truncate font-medium text-ink">{note.title}</span>
          <span className="shrink-0 font-mono text-meta text-ink-4 tabular-nums">v{revision}</span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={exportMarkdown}
            aria-label="复制 Markdown"
            title="复制 Markdown"
            className="inline-flex h-7 items-center gap-1.5 rounded-control px-2 text-meta text-ink-3 transition-colors hover:bg-hover hover:text-ink"
          >
            <DownloadSimple size={13.5} />
            <span>复制 Markdown</span>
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
                    void onDeleteNote().then((res) => {
                      setDeleting(false);
                      setConfirmDelete(false);
                      onNotify(res.message);
                      if (res.ok) onBack();
                    });
                  }}
                  className="rounded-control bg-red-solid px-2 py-1 text-micro font-medium text-on-danger disabled:opacity-40"
                >
                  {deleting ? "删除中…" : "确认删除"}
                </button>
              </div>
            ) : (
              <button
                type="button"
                aria-label="删除动态笔记"
                title="删除动态笔记"
                onClick={() => setConfirmDelete(true)}
                className="inline-flex h-7 items-center gap-1 rounded-control px-2 text-meta text-ink-3 transition-colors hover:bg-hover hover:text-red"
              >
                <Trash size={13.5} />
              </button>
            ))}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-10 md:px-12">
        <div className="anim-fade-up mx-auto w-full max-w-[660px]">
          <h1 className="font-display text-display font-title tracking-display leading-display text-ink md:text-display-lg">
            {note.title}
          </h1>
          <div className="mt-2 flex items-center gap-2 text-meta text-ink-3 tabular-nums">
            <span>{note.wordCount}</span>
            <span className="text-line-strong">·</span>
            <span>更新于 {note.updatedAt}</span>
            <span className="text-line-strong">·</span>
            <span>点击任意段落原位编辑（⌘/Ctrl+Enter 保存）</span>
          </div>

          {conflictMsg && (
            <div className="mt-4 flex items-center justify-between gap-3 rounded-popover border border-line-amber bg-amber-tint px-3.5 py-2.5 text-ui text-ink">
              <span>{conflictMsg}（草稿已保留，未覆盖你的输入）</span>
              <button
                type="button"
                onClick={() => {
                  setBlocks(note.blocks);
                  setRevision(note.revision);
                  setEditingId(null);
                  setEditingDraft("");
                  setConflictMsg(null);
                  editingBaseRevRef.current = null;
                }}
                className="shrink-0 rounded-control bg-surface px-2.5 py-1 text-meta font-medium text-ink shadow-hairline hover:bg-hover"
              >
                加载最新 v{note.revision}
              </button>
            </div>
          )}

          <article className="mt-8 flex flex-col gap-6">
            {blocks.map((block) => {
              const isEditing = editingId === block.id;
              return (
                <section key={block.id} className="group/blk relative">
                  <span
                    aria-hidden
                    className="pointer-events-none hidden select-none text-micro text-ink-4 opacity-0 transition-opacity duration-fast group-hover/blk:opacity-100 lg:absolute lg:top-1 lg:-left-11 lg:block lg:w-8 lg:text-right"
                  >
                    {block.author === "human" ? "你" : "Silan"}
                  </span>

                  {block.heading && (
                    <h2 className="mb-2 text-subhead font-heading tracking-heading text-ink">
                      {block.heading}
                    </h2>
                  )}

                  {isEditing ? (
                    <textarea
                      autoFocus
                      value={editingDraft}
                      onChange={(e) => setEditingDraft(e.target.value)}
                      rows={Math.max(3, Math.ceil(editingDraft.length / 40))}
                      aria-label={block.heading ?? "编辑段落"}
                      onBlur={() => void commitBlockEdit(block.id, editingDraft)}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                        if (e.key === "Escape") {
                          e.preventDefault();
                          setEditingId(null);
                          setEditingDraft("");
                          setConflictMsg(null);
                          editingBaseRevRef.current = null;
                        } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                          e.preventDefault();
                          void commitBlockEdit(block.id, editingDraft);
                        }
                      }}
                      className="w-full resize-none rounded-popover bg-canvas px-3 py-2.5 text-read leading-read text-ink outline-none ring-1 ring-line-strong"
                    />
                  ) : (
                    <p
                      role="button"
                      tabIndex={0}
                      onClick={() => startEditing(block)}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          startEditing(block);
                        }
                      }}
                      className="-mx-2.5 cursor-text whitespace-pre-wrap rounded-popover px-2.5 py-1.5 text-read leading-read text-ink-2 transition-colors hover:bg-hover"
                    >
                      {block.body || "（空段落，点击输入正文）"}
                    </p>
                  )}
                </section>
              );
            })}
          </article>
        </div>
      </div>
    </div>
  );
}
